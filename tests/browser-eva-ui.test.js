import test from 'node:test';
import assert from 'node:assert/strict';
import {EVA_RESUME_KEY, installBrowserEva, validateEvaConversation, validateEvaSnapshot} from '../web/browser-workspace/browser-eva.js';

const grant = 'e'.repeat(43), view = 'v'.repeat(43), resume = 'r'.repeat(43);
const scope = {mission_id: 'mission:11111111-1111-4111-8111-111111111111', revision: '7'};
const reply = events => ({kind: 'snapshot', events});
const response = (status, value) => ({status, ok: status >= 200 && status < 300, json: async () => value});
const turn = () => new Promise(resolve => setImmediate(resolve));
class Element {
  constructor() { this.children = []; this.events = new Map(); this.value = ''; this.disabled = false; this.hidden = false; this.textContent = ''; this.parent = null; }
  set innerHTML(_) { throw Error('HTML sink'); }
  append(...children) { for (const child of children) { child.parent = this; this.children.push(child); } }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  remove() { this.parent.children = this.parent.children.filter(child => child !== this); }
  addEventListener(type, handler) { const values = this.events.get(type) ?? []; values.push(handler); this.events.set(type, values); }
  removeEventListener(type, handler) { this.events.set(type, (this.events.get(type) ?? []).filter(value => value !== handler)); }
  async emit(type) { for (const handler of [...(this.events.get(type) ?? [])]) await handler({preventDefault() {}}); }
}
function fixture(override, saved = new Map()) {
  const nodes = new Map(), calls = [];
  const storage = {getItem:key => saved.get(key) ?? null, setItem:(key,value) => saved.set(key,value), removeItem:key => saved.delete(key)};
  const document = new Element(); document.defaultView = new Element(); document.hidden = false;
  document.getElementById = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
  document.createElement = () => new Element();
  let expired = 0, discarded = 0;
  const controller = installBrowserEva(document, {grant, storage, unauthorized() {expired++;}, discard() {discarded++;},
    async request(url, options) {
      const body = JSON.parse(options.body); calls.push({url, options, body});
      const overridden = await override?.(url, body);
      return overridden ?? response(200, url.endsWith('/attach') ? {view, resume, conversation: scope}
        : body.operation === 'detach' ? {kind: 'receipt'} : reply([]));
    }});
  return {document, calls, controller, saved, get: id => document.getElementById('browser-eva-' + id),
    get expired() {return expired;}, get discarded() {return discarded;}};
}

const exchange = (id, extra = {}) => ({turn_id: id, input: 'Earlier question', reply: 'Earlier answer',
  text: 'shown', interrupted: false, finished: true, ...extra});

test('Eva metadata and events validate bounded sanitized shapes and exact history cursors', () => {
  assert.equal(validateEvaConversation(scope), scope);
  assert.doesNotThrow(() => validateEvaConversation({...scope, revision: '18446744073709551615'}));
  for (const value of [{...scope, revision: '0'}, {...scope, revision: '07'}, {...scope, revision: '18446744073709551616'},
    {...scope, mission_id: 'outside-project'}, {...scope, context: {}}]) assert.throws(() => validateEvaConversation(value));
  const history = {type: 'dialogue_history', status: 'ok', entries: [exchange('old-1')], next_before: 'a'.repeat(64)};
  assert.equal(validateEvaSnapshot(reply([history])).events[0], history);
  for (const value of [reply(Array(129).fill({type: 'operation_error', status: 'unavailable'})),
    reply([{...history, next_before: 'foreign-cursor'}]), reply([{...history, entries: Array(9).fill(exchange('old-1'))}]),
    reply([{...history, entries: [exchange('old-1', {text: 'earlier_session'})]}]),
    reply([{type: 'dialogue', turn_id: 'turn-1', status: 'unavailable', reply: 'private error'}]),
    reply([{type: 'conversation_context', paused: false, context: {}}]), reply([{type: 'native_task', state: 'running'}])]) {
    assert.throws(() => validateEvaSnapshot(value));
  }
});

test('Eva connects explicitly with its purpose grant and asks a text-only question once', async t => {
  const f = fixture((_url, body) => body.operation === 'ask' ? response(200, reply([
    {type: 'dialogue', turn_id: 'turn-1', status: 'pending', reply: null},
    {type: 'dialogue', turn_id: 'turn-1', status: 'complete', reply: '<img src=x onerror=bad()>'},
  ])) : null);
  t.after(() => f.controller.reset());
  assert.equal(f.calls.length, 0); assert.equal(f.get('question').disabled, true);
  await f.get('attach').emit('click');
  assert.deepEqual(f.calls[0].body, {});
  assert.equal(f.get('mission').textContent, scope.mission_id); assert.equal(f.get('revision').textContent, '7');
  f.get('question').value = 'Question <script>literal</script>'; await f.get('question').emit('input');
  await f.get('form').emit('submit'); await turn(); await turn();
  assert.deepEqual(f.calls[1].body, {view, sequence: 1, operation: 'ask', text: 'Question <script>literal</script>'});
  assert.equal(f.calls[1].options.headers['X-Aether-Eva-Grant'], grant);
  assert.equal(f.calls[1].options.headers['X-Aether-Terminal-Grant'], undefined);
  assert.equal(f.calls[1].options.headers['X-Aether-Native-Grant'], undefined);
  assert.equal(f.get('question').value, '');
  assert.equal(f.get('exchanges').children[0].children.at(-1).textContent, '<img src=x onerror=bad()>');
  assert.equal(f.calls.some(call => !call.url.startsWith('/api/eva/')), false);
});

test('cancel refers only to the server-owned turn and suppresses duplicate requests', async t => {
  let finish;
  const f = fixture((_url, body) => body.operation === 'ask' ? response(200, reply([
    {type: 'dialogue', turn_id: 'server-turn', status: 'pending', reply: null},
  ])) : body.operation === 'cancel' ? new Promise(resolve => {finish = resolve;}) : null);
  t.after(() => f.controller.reset());
  await f.get('attach').emit('click');
  f.get('question').value = 'Run this conversation turn'; await f.get('question').emit('input');
  await f.get('form').emit('submit'); await turn();
  assert.equal(f.get('cancel').disabled, false);
  await f.get('cancel').emit('click'); await turn(); await f.get('cancel').emit('click');
  assert.equal(f.calls.filter(call => call.body.operation === 'cancel').length, 1);
  assert.deepEqual(f.calls.at(-1).body, {view, sequence: 2, operation: 'cancel'});
  finish(response(200, reply([{type: 'dialogue', turn_id: 'server-turn', status: 'cancelled', reply: null}])));
  await turn(); await turn(); assert.equal(f.get('cancel').disabled, true);
});

test('history paging and desktop import are explicit and do not submit a model question', async t => {
  const f = fixture((_url, body) => body.operation === 'history' ? response(200, reply([
    {type: 'dialogue_history', status: 'ok', entries: [exchange(body.before === null ? 'old-1' : 'old-2')],
      next_before: body.before === null ? 'a'.repeat(64) : null},
  ])) : body.operation === 'import' ? response(200, reply([{type: 'conversation_transfer', status: 'imported'}])) : null);
  t.after(() => f.controller.reset());
  await f.get('attach').emit('click'); assert.equal(f.calls.length, 1);
  await f.get('history').emit('click'); await turn(); await turn();
  await f.get('more').emit('click'); await turn(); await turn();
  assert.equal(f.get('history-rows').children.length, 2);
  assert.deepEqual(f.calls.slice(1).map(call => call.body), [
    {view, sequence: 1, operation: 'history', before: null},
    {view, sequence: 2, operation: 'history', before: 'a'.repeat(64)},
  ]);
  f.get('import-code').value = 'A'.repeat(32); await f.get('import-code').emit('input');
  await f.get('import').emit('click'); assert.equal(f.calls.length, 3);
  f.get('import-code').value = 'b'.repeat(32); await f.get('import-code').emit('input');
  await f.get('import').emit('click'); assert.equal(f.get('import-code').value, '');
  await turn(); await turn();
  assert.deepEqual(f.calls.at(-1).body, {view, sequence: 3, operation: 'import', code: 'b'.repeat(32)});
  assert.equal(f.get('history-rows').children.length, 0);
  assert.equal(f.calls.some(call => call.body.operation === 'ask'), false);
});

test('switching tabs preserves the same conversation and never replays an in-flight ask', async () => {
  let finish;
  const f = fixture((_url, body) => body.operation === 'ask' ? new Promise(resolve => {finish = resolve;}) : null);
  await f.get('attach').emit('click');
  f.get('question').value = 'Do not replay this'; await f.get('question').emit('input');
  await f.get('form').emit('submit'); await turn();
  f.document.hidden = true; await f.document.emit('visibilitychange');
  f.document.hidden = false; await f.document.emit('visibilitychange');
  finish(response(200, reply([{type: 'dialogue', turn_id: 'turn-1', status: 'complete', reply: 'late private reply'}])));
  await turn(); await turn();
  assert.equal(f.get('mission').textContent, scope.mission_id);
  assert.equal(f.get('exchanges').children.length, 1);
  assert.equal(f.controller.isAttached(), true);
  assert.deepEqual(f.calls.map(call => call.body.operation).filter(Boolean), ['ask']);
  f.controller.reset();
});

test('uncertain ask outcome preserves recovery without detaching or retrying the model call', async () => {
  const f = fixture((_url, body) => {if (body.operation === 'ask') throw Error('lost acknowledgement');});
  await f.get('attach').emit('click');
  f.get('question').value = 'Only one attempt'; await f.get('question').emit('input');
  await f.get('form').emit('submit'); await turn(); await turn();
  assert.equal(f.controller.isAttached(), false);
  assert.equal(f.calls.filter(call => call.body.operation === 'ask').length, 1);
  assert.equal(f.calls.filter(call => call.body.operation === 'detach').length, 0);
  assert.equal(f.saved.get(EVA_RESUME_KEY), resume);
  assert.equal(f.get('question').value, ''); f.controller.reset();
});

test('session expiry and purpose revocation clear Eva data using their separate handlers', async () => {
  for (const status of [401, 403]) {
    const f = fixture(url => url.endsWith('/attach') ? response(status) : null);
    await f.get('attach').emit('click');
    assert.equal(f.get('panel').hidden, true); assert.equal(f.get('mission').textContent, '');
    assert.equal(f.expired, Number(status === 401)); assert.equal(f.discarded, Number(status === 403));
    f.controller.reset();
  }
});

test('page reload keeps only a recovery key and resumes the same pending turn without replay', async () => {
  const first = fixture();
  await first.get('attach').emit('click');
  await first.document.defaultView.emit('pagehide');
  assert.equal(first.controller.isAttached(), false);
  assert.equal(first.calls.filter(c => c.body.operation === 'detach').length, 0);
  assert.deepEqual([...first.saved], [[EVA_RESUME_KEY, resume]]);
  const restored = fixture(url => url.endsWith('/resume') ? response(200, {
    view: 'x'.repeat(43), resume, conversation: scope, next_sequence: 9, working: true, importing: false,
  }) : null, first.saved);
  assert.equal(restored.calls.length, 0);
  await restored.get('attach').emit('click'); await turn(); await turn();
  assert.deepEqual(restored.calls[0].body, {resume});
  assert.deepEqual(restored.calls[1].body, {view: 'x'.repeat(43), sequence: 9, operation: 'history', before: null});
  assert.equal(restored.get('ask').disabled, true);
  assert.equal(restored.get('import').disabled, true);
  assert.equal(restored.get('cancel').disabled, false);
  assert.equal(restored.calls.some(c => ['ask', 'import'].includes(c.body.operation)), false);
  restored.controller.reset(); first.controller.reset();
});

test('recovered import polls until confirmed before loading transcript and never reuses its code', async () => {
  const f = fixture(url => url.endsWith('/resume') ? response(200, {
    view, resume, conversation: scope, next_sequence: 4, working: false, importing: true,
  }) : null, new Map([[EVA_RESUME_KEY, resume]]));
  await f.get('attach').emit('click'); await turn();
  assert.equal(f.calls.length, 1);
  assert.equal(f.get('history').disabled, true); assert.equal(f.get('import').disabled, true);
  assert.equal(f.get('ask').disabled, true);
  assert.equal(f.get('import-code').value, '');
  assert.equal(f.calls.some(c => c.body.operation === 'import'), false);
  f.controller.reset();
});

test('busy or expired recovery retries only resume and leaves the conversation blank', async () => {
  const f = fixture(url => url.endsWith('/resume') ? response(409) : null, new Map([[EVA_RESUME_KEY, resume]]));
  await f.get('attach').emit('click');
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls.every(c => c.url === '/api/eva/resume'), true);
  assert.equal(f.saved.get(EVA_RESUME_KEY), resume);
  assert.equal(f.get('mission').textContent, ''); assert.equal(f.get('exchanges').children.length, 0);
  assert.equal(f.get('question').disabled, true);
  f.controller.reset();
});

test('invalid recovered scope is never rendered and session expiry clears its opaque key', async () => {
  for (const invalid of [response(200, {view, resume, conversation: {...scope, revision: '0'}, next_sequence: 1, working: false, importing: false}), response(401)]) {
    const f = fixture(url => url.endsWith('/resume') ? invalid : null, new Map([[EVA_RESUME_KEY, resume]]));
    await f.get('attach').emit('click');
    assert.equal(f.controller.isAttached(), false); assert.equal(f.get('mission').textContent, '');
    assert.equal(f.calls.some(c => c.body.operation === 'history'), false);
    if (invalid.status === 401) assert.equal(f.saved.has(EVA_RESUME_KEY), false);
    f.controller.reset();
  }
});

test('explicit disconnect after a transport loss resumes then detaches with the server sequence', async () => {
  const f = fixture(url => url.endsWith('/resume') ? response(200, {
    view, resume, conversation: scope, next_sequence: 17, working: false, importing: false,
  }) : null, new Map([[EVA_RESUME_KEY, resume]]));
  await f.get('detach').emit('click');
  assert.equal(f.saved.has(EVA_RESUME_KEY), false);
  assert.deepEqual(f.calls.map(c => c.body), [{resume}, {view, sequence: 17, operation: 'detach'}]);
  f.controller.reset();
});

test('lost import acknowledgement survives reload without storing or replaying its one-use code', async () => {
  const first = fixture((_url, body) => { if (body.operation === 'import') throw Error('lost import response'); });
  await first.get('attach').emit('click');
  first.get('import-code').value = 'b'.repeat(32); await first.get('import-code').emit('input');
  await first.get('import').emit('click'); await turn(); await turn();
  assert.equal(first.controller.isAttached(), false);
  assert.deepEqual([...first.saved], [[EVA_RESUME_KEY, resume]]);
  assert.equal(first.calls.filter(c => c.body.operation === 'import').length, 1);
  assert.equal(first.calls.some(c => c.body.operation === 'detach'), false);
  const next = fixture(url => url.endsWith('/resume') ? response(200, {
    view, resume, conversation: scope, next_sequence: 2, working: false, importing: true,
  }) : null, first.saved);
  await next.get('attach').emit('click');
  assert.equal(next.calls.length, 1); assert.equal(next.calls[0].url, '/api/eva/resume');
  assert.equal(next.get('import-code').value, ''); assert.equal(next.get('ask').disabled, true);
  next.controller.reset(); first.controller.reset();
});
