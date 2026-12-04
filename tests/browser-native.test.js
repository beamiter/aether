import test from 'node:test';
import assert from 'node:assert/strict';
import {installBrowserNative, validateBrowserNative} from '../web/browser-workspace/browser-native.js';

const epoch = '11111111-1111-4111-8111-111111111111';
const approval = {id: '22222222-2222-4222-8222-222222222222', kind: 'Command', summary: '<command request>'};
const snapshot = extra => ({runtime_epoch: epoch, revision: '7', title: 'Running task', provider: 'Codex',
  status: 'Ready', project: 'project', branch: 'work', output: 'Agent output', truncated: false,
  can_prompt: true, approvals: [], approvals_truncated: false, ...extra});
const result = (status, body) => ({status, ok: status >= 200 && status < 300, json: async () => body});
const turn = () => new Promise(resolve => setImmediate(resolve));
class Element {
  constructor() { this.events = new Map(); this.children = []; this.value = ''; this.checked = false; this.disabled = false; this.hidden = false; this.textContent = ''; this.dataset = {}; }
  set innerHTML(_) { throw Error('HTML sink'); }
  addEventListener(type, callback) { const list = this.events.get(type) ?? []; list.push(callback); this.events.set(type, list); }
  removeEventListener(type, callback) { this.events.set(type, (this.events.get(type) ?? []).filter(x => x !== callback)); }
  async emit(type) { for (const fn of [...(this.events.get(type) ?? [])]) await fn({}); }
  append(...children) { this.children.push(...children); }
  replaceChildren() { this.children = []; }
}
function fixture(override, initial = snapshot(), options = {}) {
  const document = new Element(); document.hidden = false; document.defaultView = new Element();
  const nodes = new Map(); document.getElementById = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
  document.createElement = () => new Element();
  const get = id => document.getElementById('browser-native-' + id);
  const calls = []; let expired = 0, discarded = 0;
  const request = async (url, options) => {
    const body = JSON.parse(options.body); calls.push({url, options, body});
    const reply = await override?.(url, body);
    if (reply) return reply;
    return result(200, url.endsWith('/attach') ? {view: 'native-view', task: initial}
      : body.operation === 'detach' ? {kind: 'receipt'} : {kind: 'snapshot', task: initial});
  };
  const controller = installBrowserNative(document, {grant: 'n'.repeat(43), request,
    unauthorized: () => expired++, discard: () => discarded++, ...options});
  return {controller, document, calls, get, get expired() { return expired; }, get discarded() { return discarded; }};
}

test('native projection checks epoch, canonical u64 revision, UTF-8 limits and approvals', () => {
  assert.doesNotThrow(() => validateBrowserNative(snapshot({revision: '18446744073709551615'})));
  for (const value of [snapshot({revision: '01'}), snapshot({revision: '18446744073709551616'}),
    snapshot({title: '界'.repeat(86)}), snapshot({approvals: Array(17).fill(approval)}),
    snapshot({approvals: [approval, approval]}), snapshot({can_prompt: 1})]) assert.throws(() => validateBrowserNative(value));
  assert.throws(() => validateBrowserNative(snapshot({revision: '6'}), snapshot()), /Stale/);
  assert.throws(() => validateBrowserNative(snapshot({runtime_epoch: approval.id}), snapshot()), /foreign/);
});

test('attach is explicit, displays literal structured approvals and declines exact observed revision', async t => {
  const f = fixture(null, snapshot({can_prompt: false, approvals: [approval], approvals_truncated: true}));
  t.after(() => f.controller.reset());
  assert.equal(f.calls.length, 0); await f.get('attach').emit('click');
  assert.equal(f.get('approvals').children[0].children[1].textContent, '<command request>');
  assert.match(f.get('truncation').textContent, /approval information is truncated/);
  assert.equal(f.get('send').disabled, true);
  await f.get('approvals').children[0].children[2].emit('click'); await turn();
  assert.deepEqual(f.calls[1].body, {view: 'native-view', sequence: 1, operation: 'decline', revision: '7', approval_id: approval.id});
  assert.equal(f.calls[1].options.headers['X-Aether-Native-Grant'], 'n'.repeat(43));
  assert.equal(f.calls[1].options.headers['X-Aether-Terminal-Grant'], undefined);
  f.controller.reset(); await turn();
});

test('follow-up requires reviewed consent and sends once; lost receipt suppresses subsequent queued action', async () => {
  let followups = 0;
  const f = fixture((_url, body) => { if (body.operation === 'follow_up') { followups++; throw Error('lost native receipt'); } return null; });
  await f.get('attach').emit('click');
  f.get('follow-up').value = 'Continue the same Agent';
  await f.get('send').emit('click'); assert.equal(f.calls.length, 1);
  await f.get('follow-up').emit('input'); f.get('consent').checked = true; await f.get('consent').emit('change');
  await f.get('send').emit('click'); await turn(); await turn();
  assert.equal(followups, 1); assert.equal(f.calls[1].body.revision, '7');
  assert.equal(f.calls[1].body.consent, true); assert.equal(f.get('follow-up').value, '');
  assert.equal(f.get('send').disabled, true); assert.equal(f.get('output').textContent, '');
  assert.equal(f.calls.filter(c => c.body.operation === 'detach').length, 1);
  f.controller.reset();
});

test('native detach keeps attach disabled until receipt, and 401 clears visible native state', async () => {
  let finish;
  const f = fixture((_url, body) => body.operation === 'detach' ? new Promise(resolve => { finish = resolve; }) : null);
  await f.get('attach').emit('click'); const pending = f.get('detach').emit('click'); await turn();
  assert.equal(f.get('attach').disabled, true); finish(result(200, {kind: 'receipt'})); await pending;
  assert.equal(f.get('attach').disabled, false); f.controller.reset();
  const expired = fixture(url => url.endsWith('/attach') ? result(401) : null);
  await expired.get('attach').emit('click'); assert.equal(expired.expired, 1);
  assert.equal(expired.get('panel').hidden, true); assert.equal(expired.get('output').textContent, ''); expired.controller.reset();
});

test('uncertain first follow-up prevents a second already queued message from dispatching', async () => {
  let rejectFirst, started, messages = 0;
  const firstStarted = new Promise(resolve => { started = resolve; });
  const f = fixture((_url, body) => {
    if (body.operation === 'follow_up') {
      messages++; started(); return new Promise((_resolve, reject) => { rejectFirst = reject; });
    }
    return null;
  });
  await f.get('attach').emit('click');
  f.get('follow-up').value = 'first'; f.get('consent').checked = true; await f.get('send').emit('click'); await firstStarted;
  f.get('follow-up').value = 'second'; f.get('consent').checked = true; await f.get('send').emit('click');
  rejectFirst(Error('receipt lost')); await turn(); await turn();
  assert.equal(messages, 1); assert.equal(f.calls.filter(c => c.body.operation === 'detach').length, 1);
  assert.equal(f.get('output').textContent, ''); f.controller.reset();
});

test('one pending mutation disables controls and suppresses rapid repeated decline', async () => {
  let finish, started, declines = 0;
  const waiting = new Promise(resolve => { started = resolve; });
  const f = fixture((_url, body) => {
    if (body.operation === 'decline') {
      declines++; started(); return new Promise(resolve => { finish = resolve; });
    }
    return null;
  }, snapshot({approvals: [approval]}));
  await f.get('attach').emit('click');
  const button = f.get('approvals').children[0].children[2];
  await button.emit('click'); await waiting;
  assert.equal(button.disabled, true); assert.equal(f.get('send').disabled, true);
  assert.equal(f.get('follow-up').disabled, true);
  await button.emit('click'); await turn(); assert.equal(declines, 1);
  finish(result(200, {kind: 'snapshot', task: snapshot({revision: '8', approvals: []})}));
  await turn(); await turn();
  assert.equal(f.get('follow-up').disabled, false); assert.equal(f.get('approvals').children.length, 0);
  assert.equal(f.calls.some(c => c.body.operation === 'detach'), false);
  f.controller.reset(); await turn();
});

test('unchanged revision polling preserves approval card and button DOM identity', async () => {
  let observed;
  const polled = new Promise(resolve => { observed = resolve; });
  const f = fixture((_url, body) => { if (body.operation === 'poll') observed(); return null; }, snapshot({approvals: [approval]}));
  await f.get('attach').emit('click');
  const card = f.get('approvals').children[0], button = card.children[2];
  await polled; await turn();
  assert.equal(f.get('approvals').children[0], card);
  assert.equal(f.get('approvals').children[0].children[2], button);
  f.controller.reset(); await turn();
});

test('project Agent continuation requires its reviewed selector and only sends the independent native grant', async () => {
  const f = fixture(null, snapshot({approvals: [approval]}), {projectMode: true});
  const target = {review: 'r'.repeat(43), selector: 's'.repeat(43)};
  assert.equal(f.get('attach').hidden, true);
  await f.get('attach').emit('click');
  assert.equal(f.calls.length, 0);
  assert.equal(await f.controller.continueProject({...target, selector: 'bad'}, 'Selected Agent'), false);
  assert.equal(await f.controller.continueProject(target, 'Selected Agent'), true);
  assert.deepEqual(f.calls[0].body, target);
  assert.equal(f.calls[0].options.headers['X-Aether-Native-Grant'], 'n'.repeat(43));
  assert.equal(f.calls[0].options.headers['X-Aether-Terminal-Grant'], undefined);
  assert.equal(f.get('selection').textContent, 'Selected Agent');
  assert.equal(f.controller.isAttached(), true);
  assert.equal(await f.controller.continueProject({review: target.review, selector: 'x'.repeat(43)}, 'Other'), false);
  await f.get('approvals').children[0].children[2].emit('click');
  await turn();
  assert.deepEqual(f.calls[1].body, {view: 'native-view', sequence: 1, operation: 'decline', revision: '7', approval_id: approval.id});
  await f.controller.detach();
  assert.equal(f.controller.isAttached(), false);
  assert.equal(f.get('selection').hidden, true);
  f.controller.reset();
});

test('a pending project Agent attach is retired when the page hides even if it becomes visible before the response', async () => {
  let finish;
  const f = fixture(url => url.endsWith('/attach') ? new Promise(resolve => { finish = resolve; }) : null,
    snapshot(), {projectMode: true});
  const opening = f.controller.continueProject({review: 'r'.repeat(43), selector: 's'.repeat(43)}, 'Selected');
  await turn();
  f.document.hidden = true;
  await f.document.emit('visibilitychange');
  f.document.hidden = false;
  await f.document.emit('visibilitychange');
  finish(result(200, {view: 'late-native', task: snapshot()}));
  assert.equal(await opening, false);
  await turn();
  assert.equal(f.get('output').textContent, '');
  assert.equal(f.get('selection').hidden, true);
  assert.equal(f.get('send').disabled, true);
  assert.deepEqual(f.calls.slice(1).map(call => call.body), [{view: 'late-native', sequence: 1, operation: 'detach'}]);
  f.controller.reset();
});
