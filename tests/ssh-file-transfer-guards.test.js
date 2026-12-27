import assert from 'node:assert/strict';
import test from 'node:test';
import {
  encodeFile, pumpDirectoryTransfer, pumpSshTransfer, SSH_FILE_LIMIT, SSH_TRANSFER_DEADLINE_MS,
} from '../web/ssh-file-transfer.js';

const chunk = 64 * 1024;
const archiveLimit = 544 * 1024 * 1024;
const never = () => assert.fail('unexpected transfer action');
const noop = () => {};
const active = () => false;

// Only progress receipts cross the bridge on downloads. Even the maximum
// archive fixture needs no file allocation, SSH service or local writes.
function download(directory, total, {onCall, stepSize = chunk} = {}) {
  const owner = {view: 'project', id: 'transfer-owner'};
  const request = {selection: {view: owner.view, page_id: 'page'}, direction: 'download', name: 'report'};
  const begin = directory ? 'directory_begin_download' : 'transfer_begin_download';
  const step = directory ? 'directory_step' : 'transfer_download_chunk';
  const finish = directory ? 'directory_finish' : 'transfer_finish_download';
  const cancel = directory ? 'directory_cancel' : 'transfer_cancel';
  const pump = directory ? pumpDirectoryTransfer : pumpSshTransfer;
  let bytes = 0, last;
  const actions = [];
  async function call(action) {
    const {operation} = action;
    actions.push(operation);
    last = action;
    if (operation !== begin) {
      assert.equal(action.id, owner.id);
      assert.equal(action.view, owner.view);
    }
    if (operation === step) bytes = Math.min(total, bytes + stepSize);
    const progress = {...owner, name: 'report', direction: 'download', total, bytes, state: 'running'};
    if (operation === finish) Object.assign(progress, {state: 'complete', saved_path: '/Downloads/report'});
    if (operation === cancel) progress.state = 'cancelled';
    onCall?.(operation, progress);
    return {kind: directory ? 'directory_transfer' : 'transfer', progress};
  }
  return {request, actions, begin, step, finish, cancel, get last() { return last; },
    run: (show = noop, commit = never, cancelled = active) => pump(call, request, cancelled, show, commit)};
}

test('a retired view or pre-aborted signal never opens a stage or native folder chooser', async () => {
  for (const pump of [pumpSshTransfer, pumpDirectoryTransfer]) {
    for (const direction of ['upload', 'download']) {
      const request = {direction, selection: {view: 'closed'}};
      assert.equal(await pump(never, request, () => true, never, never), null);
      assert.equal(await pump(never, {...request, signal: AbortSignal.abort()}, active, never, never), null);
    }
    await assert.rejects(pump(never, {direction: 'invalid'}, active, never, never), /direction/);
  }
});

test('directory cancellation from a progress callback sends no extra step, even at the publication boundary', async () => {
  for (const stop of [0, chunk, chunk + 1]) {
    const h = download(true, chunk + 1);
    let cancelling = false;
    const result = await h.run(({bytes}) => { cancelling = bytes === stop; }, never, () => cancelling);
    assert.equal(result, null);
    assert.deepEqual(h.actions, [h.begin, ...Array(Math.ceil(stop / chunk)).fill(h.step), h.cancel]);
  }
});

test('a timeout while choosing a local folder waits for the owned stage before cancellation', async () => {
  const controller = new AbortController();
  const actions = [];
  let opened;
  const progress = {view: 'project', id: 'owned', direction: 'upload', name: 'selected',
    bytes: 0, total: chunk, state: 'running'};
  const transfer = pumpDirectoryTransfer(action => {
    actions.push(action);
    if (action.operation === 'directory_begin_upload') return new Promise(resolve => { opened = resolve; });
    return {kind: 'directory_transfer', progress: {...progress, state: 'cancelled'}};
  }, {direction: 'upload', selection: {view: 'project'}, signal: controller.signal}, active, never, never);
  controller.abort();
  assert.equal(actions.length, 1);
  opened({kind: 'directory_transfer', progress});
  assert.equal(await transfer, null);
  assert.deepEqual(actions[1], {operation: 'directory_cancel', view: 'project', id: 'owned'});
  assert.equal(actions.length, 2);
});

test('the watchdog still cancels a step between paints, and a late abort cannot cancel publication', async t => {
  t.mock.method(performance, 'now', () => 0);
  t.mock.timers.enable({apis: ['setTimeout']});
  for (const directory of [false, true]) {
    const controller = new AbortController();
    const h = download(directory, SSH_FILE_LIMIT, {onCall(operation) {
      if (operation === h.step) t.mock.timers.tick(SSH_TRANSFER_DEADLINE_MS);
    }});
    h.request.signal = controller.signal;
    setTimeout(() => controller.abort(), SSH_TRANSFER_DEADLINE_MS);
    const shown = [];
    assert.equal(await h.run(({bytes}) => shown.push(bytes)), null);
    assert.deepEqual(shown, [0]);
    assert.deepEqual(h.actions, [h.begin, h.step, h.cancel]);

    const late = new AbortController();
    const tail = download(directory, chunk + 1);
    tail.request.signal = late.signal;
    const outcome = await tail.run(noop, () => late.abort());
    assert.equal(outcome.saved_path, '/Downloads/report');
    assert.deepEqual(tail.actions, [tail.begin, tail.step, tail.step, tail.finish]);
  }
});

test('fast maximum-size transfers bound UI updates without skipping a receipt or the final progress', async t => {
  t.mock.method(performance, 'now', () => 0);
  for (const directory of [false, true]) {
    const total = directory ? archiveLimit : SSH_FILE_LIMIT;
    const h = download(directory, total);
    const shown = [];
    const result = await h.run(progress => shown.push(progress.bytes), () => assert.equal(shown.at(-1), total));
    assert.equal(result.bytes, total);
    assert.equal(h.actions.filter(action => action === h.step).length, total / chunk);
    assert.equal(shown[0], 0);
    assert.ok(shown.length > 1 && shown.length <= 101);
    assert.ok(shown.every((bytes, i) => !i || shown[i - 1] < bytes));
  }
});

test('a slow archive still reports small changes and checks cancellation on a suppressed update', async t => {
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  const h = download(true, archiveLimit, {onCall(operation) { if (operation === h.step) time += 50; }});
  const shown = [];
  assert.equal(await h.run(({bytes}) => shown.push(bytes), never, () => time >= 150), null);
  assert.deepEqual(shown, [0, 2 * chunk]);
  assert.deepEqual(h.actions, [h.begin, h.step, h.step, h.step, h.cancel]);
});

test('stalled, oversized or foreign steps cannot publish, including steps between progress updates', async () => {
  for (const directory of [false, true]) {
    for (const patch of [{bytes: 0}, {bytes: chunk + 1}, {id: 'different'}, {view: 'other'}, {total: 12}, {state: 'complete'}]) {
      const h = download(directory, SSH_FILE_LIMIT, {onCall(operation, progress) {
        if (operation === h.step) Object.assign(progress, patch);
      }});
      await assert.rejects(h.run(), /receipt|advance|byte range/);
      assert.deepEqual(h.actions, [h.begin, h.step, h.cancel]);
      assert.deepEqual(h.last, {operation: h.cancel, view: 'project', id: 'transfer-owner'});
    }
  }
});

test('a changed preview is stopped before downloading, and a foreign opening receipt is never canceled', async () => {
  const h = download(false, 123);
  h.request.expected = {bytes: 122, sha256: 'a'.repeat(64)};
  await assert.rejects(h.run(never), /changed since preview/);
  assert.deepEqual(h.actions, [h.begin, h.cancel]);
  for (const directory of [false, true]) {
    for (const patch of [{view: 'other'}, {id: 'x'.repeat(129)}, {state: 'complete'}, {bytes: 1},
      {total: (directory ? archiveLimit : SSH_FILE_LIMIT) + 1}]) {
      const other = download(directory, 42, {onCall(_, progress) { Object.assign(progress, patch); }});
      await assert.rejects(other.run(never), /did not match|byte zero/);
      assert.deepEqual(other.actions, [other.begin]);
    }
  }
});

test('cleanup keeps the original operation error and the view that owns the transfer', async () => {
  for (const directory of [false, true]) {
    const h = download(directory, 200, {onCall(operation) {
      if (operation === h.cancel) throw Error('already retired');
    }});
    await assert.rejects(h.run(progress => {
      h.request.selection.view = progress.view = 'other';
      progress.id = 'different';
      throw Error('first failure');
    }), /first failure/);
    assert.deepEqual(h.actions, [h.begin, h.cancel]);
    assert.deepEqual(h.last, {operation: h.cancel, view: 'project', id: 'transfer-owner'});
  }
});

test('a native cleanup warning is surfaced once even when the stage was retired', async () => {
  const h = download(false, 42, {onCall(operation, progress) {
    if (operation === h.cancel) progress.error = 'The connection closed before remote cleanup was confirmed.';
  }});
  let cancelled = false;
  await assert.rejects(h.run(() => { cancelled = true; }, never, () => cancelled), /cleanup was confirmed/);
  assert.deepEqual(h.actions, [h.begin, h.cancel]);
});

test('direct and fallback base64 encoders use only the selected bytes and standard padding', () => {
  const bytes = Uint8Array.of(42, 255, 238, 13).subarray(1, 3);
  bytes.toBase64 = undefined;
  assert.equal(encodeFile(bytes), '/+4=');
  let called = false;
  bytes.toBase64 = function () {
    called = true;
    return Buffer.from(this).toString('base64');
  };
  assert.equal(encodeFile(bytes), '/+4=');
  assert.ok(called);
});
