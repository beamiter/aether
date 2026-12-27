import assert from 'node:assert/strict';
import test from 'node:test';
import {pumpCrossProjectTransfer} from '../web/ssh-file-transfer.js';

const chunk = 64 * 1024;
const archive = 544 * 1024 * 1024;
const owner = {view: 'destination', id: 'job'};
const step = {operation: 'cross_project_step', ...owner};
const cancel = {operation: 'cross_project_cancel', ...owner};
const active = () => false;
function receipt(update = {}, count = 1) {
  const progress = {...owner, name: 'tree', direction: 'copy', bytes: 0, total: 0,
    changed: 0, failures: [], state: 'running', ...update};
  return {kind: 'cross_transfer', progress, clipboard_count: count};
}
function run(call, first = receipt(), cancelled = active, show = () => {}) {
  return pumpCrossProjectTransfer(call, first, owner.view, cancelled, show);
}

test('full archive paste checks every chunk and reports both ends even at a fixed clock', async t => {
  t.mock.method(performance, 'now', () => 0);
  const shown = [];
  let steps = 0;
  const result = await run(action => {
    assert.deepEqual(action, step);
    const bytes = steps++ * chunk;
    if (bytes <= archive) return receipt({bytes, total: archive});
    return receipt({bytes: archive, total: archive, state: 'complete', changed: 1});
  }, receipt(), active, progress => shown.push([progress.bytes, progress.total]));
  assert.equal(result.progress.changed, 1);
  assert.equal(steps, archive / chunk + 2);
  assert.deepEqual(shown.slice(0, 2), [[0, 0], [0, archive]]);
  assert.deepEqual(shown.at(-1), [archive, archive]);
  assert.ok(shown.length <= 102);
});

test('cancel between paints stops before the next copy step and uses the original owner', async t => {
  t.mock.method(performance, 'now', () => 0);
  const actions = [], paints = [];
  const result = await run(action => {
    actions.push(action);
    if (actions.length === 1) return receipt({total: archive});
    if (actions.length < 4) return receipt({bytes: (actions.length - 1) * chunk, total: archive});
    return receipt({bytes: 2 * chunk, total: archive, state: 'cancelled'});
  }, receipt(), () => actions.length === 3, progress => {
    paints.push(progress.bytes);
    progress.id = 'another job';
  });
  assert.deepEqual(paints, [0, 0]);
  assert.equal(result.progress.bytes, 2 * chunk);
  assert.deepEqual(actions, [step, step, step, cancel]);
});

test('cancel requires one matching cancelled receipt and never retries a failed cancellation', async () => {
  for (const update of [{}, {state: 'complete', changed: 1}, {state: 'cancelled', total: chunk},
    {state: 'cancelled', name: 'other'}, {state: 'cancelled', changed: 1}]) {
    const actions = [];
    await assert.rejects(run(action => {
      actions.push(action);
      if (actions.length > 1) throw Error('repeated cancellation');
      return receipt(update);
    }, receipt(), () => true, () => assert.fail('retired view painted')), /cancellation/);
    assert.deepEqual(actions, [cancel]);
  }
});

test('a move may initialize, read and publish an empty file before deletion confirms progress', async () => {
  const move = {direction: 'move'};
  let steps = 0;
  const result = await run(action => {
    assert.deepEqual(action, step);
    if (++steps <= 3) return receipt(move);
    return receipt({...move, state: 'complete', changed: 1}, 0);
  }, receipt(move), () => steps === 4);
  assert.equal(result.clipboard_count, 0);
  assert.equal(steps, 4);
});

test('a stalled or oversized transfer retires only the original job', async () => {
  for (const [badStep, expectedSteps] of [[{}, 4], [{total: archive + 1}, 1],
    [{total: archive, bytes: chunk + 1}, 1], [{total: 1.5}, 1]]) {
    const actions = [];
    await assert.rejects(run(action => {
      actions.push(action);
      if (actions.length > expectedSteps) throw Error('native job already retired');
      return receipt(badStep);
    }), /cross-project/);
    assert.deepEqual(actions, [...Array(expectedSteps).fill(step), cancel]);
  }
});

test('an entry failure and connection warning can arrive together, but earlier warnings cannot vanish', async () => {
  const failures = ['one: source unavailable'];
  for (const preserve of [true, false]) {
    const actions = [];
    const job = run(action => {
      actions.push(action);
      if (actions.length === 1) return receipt({failures}, 3);
      return receipt({name: 'two', state: 'complete', failures: [
        preserve ? failures[0] : 'different warning', 'two: disconnected', 'one remaining entry skipped',
      ]}, 3);
    }, receipt({}, 3));
    if (preserve) {
      assert.equal((await job).progress.failures.length, 3);
      assert.deepEqual(actions, [step, step]);
    } else {
      await assert.rejects(job, /diagnostics/);
      assert.deepEqual(actions, [step, step, cancel]);
    }
  }
});
