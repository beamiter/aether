import test from 'node:test';
import assert from 'node:assert/strict';
import {installBrowserNative, validateBrowserNative, validateBrowserApprovalReview} from '../web/browser-workspace/browser-native.js';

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
  replaceChildren(...children) { this.children = children; }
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

const approvalReview = extra => ({id: approval.id, revision: '7', kind: 'Command',
  command: 'printf <literal-command>', cwd: '/task/worktree', reason: null, files: [],
  complete: true, digest: 'a'.repeat(64), ...extra});
const reviewRequest = {operation: 'review_approval', revision: '7', approval_id: approval.id};

test('approval review verifies current identity revision complete digest and bounded detail fields', () => {
  const current = snapshot({approvals: [approval]});
  assert.equal(validateBrowserApprovalReview(approvalReview(), current, reviewRequest).digest, 'a'.repeat(64));
  const file = {path: 'p'.repeat(2048), kind: 'k'.repeat(64), diff: 'd'.repeat(8192), move_path: 'm'.repeat(2048)};
  assert.doesNotThrow(() => validateBrowserApprovalReview(approvalReview({command: 'c'.repeat(8192),
    cwd: 'w'.repeat(4096), reason: 'r'.repeat(4096), files: Array.from({length: 16}, () => ({...file}))}), current, reviewRequest));
  for (const change of [
    value => { value.id = epoch; }, value => { value.revision = '8'; },
    value => { value.kind = 'Unknown'; }, value => { value.command = '界'.repeat(2731); },
    value => { value.cwd = 'x'.repeat(4097); }, value => { value.reason = 'x'.repeat(4097); },
    value => { value.files = Array(17).fill(file); }, value => { value.files = [{...file, path: 'x'.repeat(2049)}]; },
    value => { value.files = [{...file, kind: 'x'.repeat(65)}]; },
    value => { value.files = [{...file, diff: 'x'.repeat(8193)}]; },
    value => { value.files = [{...file, move_path: 'x'.repeat(2049)}]; },
    value => { value.files = [{...file, decision: 'accept'}]; },
    value => { value.complete = false; }, value => { value.complete = 'true'; },
    value => { value.digest = null; }, value => { value.digest = 'A'.repeat(64); },
    value => { value.decision = 'accept'; },
  ]) {
    const value = approvalReview(); change(value);
    assert.throws(() => validateBrowserApprovalReview(value, current, reviewRequest), /approval/);
  }
  assert.throws(() => validateBrowserApprovalReview(approvalReview(), snapshot({approvals: []}), reviewRequest));
  assert.throws(() => validateBrowserApprovalReview(approvalReview(), current, {...reviewRequest, operation: 'approve'}));
});

test('Review request sends only the exact observed identity and renders file changes as literal data', async t => {
  const pending = {...approval, kind: 'File change'};
  const details = approvalReview({kind: 'File change', command: null, reason: '<script>literal reason</script>',
    files: [{path: '<source-path>', kind: 'Update', diff: '+ <img src=x onerror=bad()>', move_path: '<rename-target>'}]});
  const f = fixture((_url, body) => body.operation === 'review_approval'
    ? result(200, {kind: 'approval_review', approval: details}) : null,
    snapshot({can_prompt: false, approvals: [pending]}));
  t.after(() => f.controller.reset());
  await f.get('attach').emit('click');
  const card = f.get('approvals').children[0], review = card.children[3], body = card.children[4];
  assert.equal(review.textContent, 'Review request');
  assert.equal(review.dataset.reviewApprovalId, approval.id);
  assert.equal(body.hidden, true); assert.equal(f.calls.length, 1);
  await review.emit('click'); await turn(); await turn();
  assert.deepEqual(f.calls[1].body, {view: 'native-view', sequence: 1, ...reviewRequest});
  assert.equal(body.hidden, false);
  const text = body.children.map(node => node.textContent);
  for (const literal of ['/task/worktree', '<script>literal reason</script>', '<source-path>',
    '+ <img src=x onerror=bad()>', 'Rename target <rename-target>', `Review SHA-256 ${'a'.repeat(64)}`]) {
    assert.ok(text.includes(literal), literal);
  }
  assert.equal(f.calls.some(call => call.body.operation === 'approve'), false);
  assert.equal(f.calls[1].body.command, undefined);
  assert.equal(f.calls[1].body.cwd, undefined);
  assert.equal(card.children[2].textContent, 'Decline request');
});

test('sanitized approval review is marked incomplete and carries no displayed digest', async t => {
  const details = approvalReview({command: 'sanitized command details', complete: false, digest: null});
  const f = fixture((_url, body) => body.operation === 'review_approval'
    ? result(200, {kind: 'approval_review', approval: details}) : null, snapshot({approvals: [approval]}));
  t.after(() => f.controller.reset());
  await f.get('attach').emit('click');
  await f.get('approvals').children[0].children[3].emit('click'); await turn(); await turn();
  const text = f.get('approvals').children[0].children[4].children.map(node => node.textContent);
  assert.ok(text.includes('Request details are incomplete or sanitized.'));
  assert.equal(text.some(value => value.startsWith('Review SHA-256')), false);
});

test('a stale review snapshot refreshes current state and retires the old review callback', async t => {
  const f = fixture((_url, body) => body.operation === 'review_approval'
    ? result(200, {kind: 'snapshot', task: snapshot({revision: '8', approvals: []})}) : null,
    snapshot({approvals: [approval]}));
  t.after(() => f.controller.reset());
  await f.get('attach').emit('click');
  const old = f.get('approvals').children[0].children[3];
  await old.emit('click'); await turn(); await turn();
  assert.equal(f.controller.isAttached(), true);
  assert.equal(f.get('approvals').children.length, 0);
  await old.emit('click'); await turn();
  assert.equal(f.calls.filter(call => call.body.operation === 'review_approval').length, 1);
});

test('malformed or foreign review replies retire the lease and are never automatically replayed', async () => {
  const f = fixture((_url, body) => body.operation === 'review_approval'
    ? result(200, {kind: 'approval_review', approval: approvalReview({revision: '8'})}) : null,
    snapshot({approvals: [approval]}));
  await f.get('attach').emit('click');
  await f.get('approvals').children[0].children[3].emit('click'); await turn(); await turn();
  assert.equal(f.controller.isAttached(), false);
  assert.equal(f.get('approvals').children.length, 0);
  assert.equal(f.calls.filter(call => call.body.operation === 'review_approval').length, 1);
  assert.equal(f.calls.filter(call => call.body.operation === 'detach').length, 1);
  f.controller.reset();
});

test('pending review suppresses duplicate requests and a hidden page cannot render its late details', async () => {
  let finish;
  const f = fixture((_url, body) => body.operation === 'review_approval'
    ? new Promise(resolve => { finish = resolve; }) : null, snapshot({approvals: [approval]}));
  await f.get('attach').emit('click');
  const review = f.get('approvals').children[0].children[3];
  await review.emit('click'); await turn();
  assert.equal(review.disabled, true);
  await review.emit('click'); assert.equal(f.calls.filter(call => call.body.operation === 'review_approval').length, 1);
  f.document.hidden = true; await f.document.emit('visibilitychange');
  f.document.hidden = false; await f.document.emit('visibilitychange');
  finish(result(200, {kind: 'approval_review', approval: approvalReview()}));
  await turn(); await turn();
  assert.equal(f.get('approvals').children.length, 0);
  assert.equal(f.get('output').textContent, '');
  assert.equal(f.controller.isAttached(), false);
  assert.equal(f.calls.filter(call => call.body.operation === 'detach').length, 1);
  f.controller.reset();
});
