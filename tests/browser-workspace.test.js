import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {installBrowserProject, validateProject} from '../web/browser-workspace/browser-project.js';
import {installWorkspace, validateWorkspace, TERMINAL_GRANT_KEY, NATIVE_GRANT_KEY, EVA_GRANT_KEY} from '../web/browser-workspace/workspace.js';

const row = {title: 'Build project', kind: 'Native', provider: 'Codex', state: 'Running', updated_at_ms: 1};
const snapshot = (rows = [row], has_more = false) => ({schema: 'jterm-workspace-browser/v1', rows, has_more});
const response = (status, value) => ({status, ok: status >= 200 && status < 300, json: async () => value});
class Element {
  constructor() { this.children = []; this.dataset = {}; this.hidden = false; this.disabled = false; this.value = ''; this.textContent = ''; this.listeners = {}; }
  set innerHTML(_) { throw Error('HTML insertion is forbidden'); }
  append(child) { this.children.push(child); }
  replaceChildren() { this.children = []; }
  setAttribute() {}
  addEventListener(kind, listener) { this.listeners[kind] = listener; }
  removeEventListener(kind, listener) { if (this.listeners[kind] === listener) delete this.listeners[kind]; }
  async emit(kind) { return this.listeners[kind]?.({preventDefault() {}}); }
}
function fixture(replies, options = {}) {
  const nodes = new Map();
  const document = {getElementById(id) { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); }, createElement() { return new Element(); }};
  const calls = [];
  const fetcher = async (url, options) => { calls.push({url, options}); const next = replies.shift(); if (next instanceof Error) throw next; if (typeof next === 'function') return next(); assert.ok(next, 'unexpected request'); return next; };
  const controller = installWorkspace(document, fetcher, options);
  return {nodes, calls, controller, get: id => document.getElementById(id)};
}

test('catalog contract enforces UTF-8 bounds, row count and exact field types', () => {
  assert.equal(validateWorkspace(snapshot()).rows[0], row);
  assert.doesNotThrow(() => validateWorkspace(snapshot([{...row, provider: ''}])));
  assert.doesNotThrow(() => validateWorkspace(snapshot([{...row, title: '界'.repeat(85)}])));
  for (const value of [snapshot(Array(51).fill(row)), snapshot([{...row, title: '界'.repeat(86)}]),
    snapshot([{...row, kind: 'x'.repeat(17)}]), snapshot([{...row, provider: null}]),
    snapshot([{...row, state: 'x'.repeat(65)}]), snapshot([{...row, updated_at_ms: -1}]),
    snapshot([{...row, updated_at_ms: Number.MAX_SAFE_INTEGER + 1}]), {...snapshot(), has_more: 1},
    {...snapshot(), schema: 'other'}]) assert.throws(() => validateWorkspace(value), /invalid workspace/);
});

test('401 pairs through JSON and cookie fetch, clears code before awaiting and re-fetches catalog', async () => {
  let finish;
  const f = fixture([response(401), () => new Promise(resolve => { finish = resolve; }), response(200, snapshot())]);
  await f.controller.ready;
  assert.equal(f.get('pair-panel').hidden, false);
  assert.equal(f.get('catalog-panel').hidden, true);
  f.get('pair-code').value = 'private pairing code';
  const pending = f.get('pair-form').emit('submit');
  assert.equal(f.get('pair-code').value, '');
  assert.equal(f.get('pair-button').disabled, true);
  await f.controller.refresh();
  assert.equal(f.calls.length, 2, 'no request races during pairing');
  assert.equal(f.calls[1].url, '/api/pair');
  assert.deepEqual(JSON.parse(f.calls[1].options.body), {code: 'private pairing code'});
  finish(response(204));
  await pending;
  assert.equal(f.get('catalog-panel').hidden, false);
  assert.equal(f.get('pair-panel').hidden, true);
  for (const call of f.calls) {
    assert.equal(call.options.credentials, 'same-origin');
    assert.equal(call.options.cache, 'no-store');
    assert.ok(!call.url.includes('private'));
  }
  assert.deepEqual(f.calls.map(c => c.url), ['/api/workspace', '/api/pair', '/api/workspace']);
});

test('untrusted catalog strings use text nodes, empty provider and truncation are explicit', async () => {
  const literal = '<img src=x onerror=alert(1)>';
  const f = fixture([response(200, snapshot([{...row, title: literal, provider: ''}], true))]);
  await f.controller.ready;
  const cells = f.get('catalog-rows').children[0].children;
  assert.equal(cells[0].textContent, literal);
  assert.equal(cells[2].textContent, '—');
  assert.match(f.get('catalog-summary').textContent, /More items/);
});

test('expired session or invalid snapshot clears previous catalog', async () => {
  const f = fixture([response(200, snapshot()), response(200, snapshot([{...row, state: null}])), response(401)]);
  await f.controller.ready;
  await f.controller.refresh();
  assert.equal(f.get('catalog-rows').children.length, 0);
  assert.equal(f.get('status').dataset.error, 'true');
  await f.controller.refresh();
  assert.equal(f.get('pair-panel').hidden, false);
  assert.equal(f.get('catalog-panel').hidden, true);
});

test('used or expired pairing code gives host restart recovery and remains cleared', async () => {
  const f = fixture([response(401), response(409)]);
  await f.controller.ready;
  f.get('pair-code').value = 'expired';
  await f.get('pair-form').emit('submit');
  assert.match(f.get('status').textContent, /restart.*fresh code/);
  assert.equal(f.get('pair-code').value, '');
  assert.equal(f.get('pair-button').disabled, false);
  assert.equal(f.get('pair-panel').hidden, false);
});

test('logout is honest on failure, clears data, allows retry and confirms 204', async () => {
  const f = fixture([response(200, snapshot()), new Error('network'), response(204)]);
  await f.controller.ready;
  await f.get('logout').emit('click');
  assert.equal(f.get('catalog-rows').children.length, 0);
  assert.match(f.get('status').textContent, /not confirmed/);
  assert.equal(f.get('logout').disabled, false);
  await f.get('logout').emit('click');
  assert.equal(f.get('catalog-panel').hidden, true);
  assert.equal(f.get('pair-panel').hidden, false);
  assert.match(f.get('status').textContent, /Signed out/);
  assert.equal(f.calls[2].options.method, 'POST');
});

test('initial network failure is recoverable without exposing backend errors', async () => {
  const f = fixture([new Error('secret backend detail'), response(200, snapshot([]))]);
  await f.controller.ready;
  assert.equal(f.get('retry').hidden, false);
  assert.ok(!f.get('status').textContent.includes('secret'));
  await f.get('retry').emit('click');
  assert.match(f.get('catalog-summary').textContent, /No workspace items/);
  assert.equal(f.get('retry').hidden, true);
});

test('entry has external assets only and never uses code storage or HTML sinks', () => {
  const html = fs.readFileSync(new URL('../web/browser-workspace/index.html', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../web/browser-workspace/workspace.js', import.meta.url), 'utf8');
  assert.match(html, /type="password"/);
  assert.match(html, /<form[^>]+method="post"[^>]+action="\/api\/pair"/);
  assert.match(html, /src="\/workspace.js"/);
  assert.match(html, /href="\/workspace.css"/);
  assert.doesNotMatch(html, /<style|\sstyle=|\son\w+=/);
  assert.doesNotMatch(js, /localStorage|innerHTML|location\./);
});

function terminalStorage(value = null) {
  const saved = new Map(value ? [[TERMINAL_GRANT_KEY, value]] : []);
  return {saved, getItem: key => saved.get(key), setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key)};
}
const grant = 'a'.repeat(43);
const turn = () => new Promise(resolve => setImmediate(resolve));

test('only a terminal grant response header persists per-tab; pairing code is not stored', async () => {
  const storage = terminalStorage(); let enabled = 0;
  const paired = response(204); paired.headers = {get: name => name === 'X-Aether-Terminal-Grant' ? grant : null};
  const f = fixture([response(401), paired, response(200, snapshot()), response(204)], {
    storage, loadTerminal: async () => ({installBrowserTerminal(_document, options) {
      assert.equal(options.grant, grant); enabled++; return {reset() {}};
    }}),
  });
  await f.controller.ready;
  f.get('pair-code').value = 'never-store-this-code'; await f.get('pair-form').emit('submit'); await turn();
  assert.deepEqual([...storage.saved], [[TERMINAL_GRANT_KEY, grant]]);
  assert.equal(f.get('pair-code').value, ''); assert.equal(enabled, 1);
  assert.ok(!f.get('status').textContent.includes(grant));
  await f.get('logout').emit('click'); assert.equal(storage.saved.size, 0);
});

test('catalog-only pairing never loads terminal renderer; saved grant reload does', async () => {
  let loaded = 0;
  const loadTerminal = async () => { loaded++; return {installBrowserTerminal: () => ({reset() {}})}; };
  const empty = fixture([response(200, snapshot())], {storage: terminalStorage(), loadTerminal});
  await empty.controller.ready; await turn(); assert.equal(loaded, 0);
  const stored = fixture([response(200, snapshot()), response(401)], {storage: terminalStorage(grant), loadTerminal});
  await stored.controller.ready; await turn(); assert.equal(loaded, 1);
  await stored.controller.refresh();
  assert.equal(stored.get('pair-panel').hidden, false);
});

test('lost session invalidates pending module import; storage errors keep current pairing operational', async () => {
  let finish, enabled = 0;
  const storage = terminalStorage(grant);
  const f = fixture([response(200, snapshot()), response(401)], {storage,
    loadTerminal: () => new Promise(resolve => { finish = resolve; })});
  await f.controller.ready; await f.controller.refresh();
  finish({installBrowserTerminal() { enabled++; return {reset() {}}; }}); await turn();
  assert.equal(enabled, 0); assert.equal(storage.saved.size, 0);
  const broken = {getItem() { throw Error('disabled'); }, setItem() { throw Error('disabled'); }, removeItem() { throw Error('disabled'); }};
  const paired = response(204); paired.headers = {get: () => grant};
  const memory = fixture([response(401), paired, response(200, snapshot())], {storage: broken,
    loadTerminal: async () => ({installBrowserTerminal() { enabled++; return {reset() {}}; }})});
  await memory.controller.ready; memory.get('pair-code').value = 'ephemeral'; await memory.get('pair-form').emit('submit'); await turn();
  assert.equal(enabled, 1); assert.equal(memory.get('catalog-panel').hidden, false);
});

test('native grant pairing and reload enable only the separately authorized native module', async () => {
  const storage = terminalStorage(); let native = 0, terminal = 0;
  const paired = response(204); paired.headers = {get: name => name === 'X-Aether-Native-Grant' ? grant : null};
  const options = {storage,
    loadTerminal: async () => { terminal++; return {installBrowserTerminal: () => ({reset() {}})}; },
    loadNative: async () => ({installBrowserNative(_document, config) { native++; assert.equal(config.grant, grant); return {reset() {}}; }}),
  };
  const f = fixture([response(401), paired, response(200, snapshot()), response(204)], options);
  await f.controller.ready; f.get('pair-code').value = 'native-pair-code'; await f.get('pair-form').emit('submit'); await turn();
  assert.deepEqual([...storage.saved], [[NATIVE_GRANT_KEY, grant]]); assert.equal(native, 1); assert.equal(terminal, 0);
  const reload = fixture([response(200, snapshot()), response(401)], options);
  await reload.controller.ready; await turn(); assert.equal(native, 2); assert.equal(terminal, 0);
  await reload.controller.refresh(); assert.equal(storage.saved.size, 0);
  await f.get('logout').emit('click'); assert.equal(storage.saved.size, 0);
});


const projectSnapshot = () => ({project: 'Project', review: 'r'.repeat(43), truncated: false, entries: [
  {selector: 'a'.repeat(43), title: '<script>literal</script>', kind: 'terminal', state: 'running', directory: 'one'},
  {selector: 'b'.repeat(43), title: 'Second terminal', kind: 'terminal', state: 'running', directory: 'two'},
  {selector: null, title: 'Saved task', kind: 'task', state: 'saved', directory: 'task'},
]});

test('reviewed project rows choose exact opaque selectors and invalidate late observations after hiding', async () => {
  const nodes = new Map();
  const document = new Element(); document.defaultView = new Element(); document.hidden = false;
  document.getElementById = id => {if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id);};
  document.createElement = () => new Element();
  const calls = []; let attached = false, resolve;
  const terminal = {isAttached: () => attached, async continueProject(selection, label) { calls.push({selection, label}); attached = true; }};
  let defer = false;
  const controller = installBrowserProject(document, {grant, terminal, unauthorized() {}, discard() {},
    request: async (path, options) => {
      assert.equal(path, '/api/terminal/project'); assert.equal(options.body, '{}');
      assert.equal(options.headers['X-Aether-Terminal-Grant'], grant);
      if (defer) return new Promise(done => { resolve = done; });
      return response(200, projectSnapshot());
    }});
  const get = id => document.getElementById('browser-project-' + id);
  assert.equal(get('entries').children.length, 0);
  await controller.refresh();
  assert.equal(get('entries').children.length, 3);
  const first = get('entries').children[0];
  assert.equal(first.children[0].textContent, '<script>literal</script>');
  const firstButton = first.children.at(-1), secondButton = get('entries').children[1].children.at(-1);
  await firstButton.emit('click');
  assert.deepEqual(calls[0].selection, {review: 'r'.repeat(43), selector: 'a'.repeat(43)});
  assert.equal(secondButton.disabled, true);
  await secondButton.emit('click'); assert.equal(calls.length, 1);
  attached = false; controller.controls();
  await secondButton.emit('click');
  assert.deepEqual(calls[1].selection, {review: 'r'.repeat(43), selector: 'b'.repeat(43)});
  attached = false; defer = true;
  const pending = controller.refresh(); await turn();
  document.hidden = true; await document.emit('visibilitychange');
  resolve(response(200, projectSnapshot())); await pending;
  assert.equal(get('entries').children.length, 0);
  assert.throws(() => validateProject({...projectSnapshot(), entries: [projectSnapshot().entries[0], projectSnapshot().entries[0]]}), /invalid project/);
});

test('project scope enables the project picker and fences it when the session expires', async () => {
  const scoped = response(200, snapshot([]));
  scoped.headers = {get: name => name === 'X-Aether-Workspace-Scope' ? 'project' : null};
  let reset = 0, installed = 0;
  const f = fixture([scoped, response(401)], {storage: terminalStorage(grant),
    loadTerminal: async () => ({installBrowserTerminal(_document, options) {
      assert.equal(options.projectMode, true); return {reset() {reset++;}};
    }}),
    loadProject: async () => ({installBrowserProject(_document, options) {
      assert.equal(options.grant, grant); installed++; return {reset() {reset++;}};
    }}),
  });
  await f.controller.ready; await turn();
  assert.equal(installed, 1); assert.equal(f.get('catalog-table').hidden, true);
  await f.controller.refresh();
  assert.equal(reset, 2); assert.equal(f.get('pair-panel').hidden, false);
});

test('project Agent rows need their native grant and share the active-view lock with terminal rows', async () => {
  const nodes = new Map();
  const document = new Element(); document.defaultView = new Element(); document.hidden = false;
  document.getElementById = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
  document.createElement = () => new Element();
  const nativeGrant = 'n'.repeat(43);
  const value = projectSnapshot();
  value.entries.push({selector: 'c'.repeat(43), title: '<Agent>', kind: 'task', state: 'running', directory: null});
  assert.throws(() => validateProject(value), /invalid project/);
  assert.equal(validateProject(value, true), value);
  const invalid = structuredClone(value); invalid.entries[3].state = 'saved';
  assert.throws(() => validateProject(invalid, true), /invalid project/);
  let nativeAttached = false, terminalAttached = false;
  const nativeCalls = [], terminalCalls = [], requests = [];
  const native = {isAttached: () => nativeAttached, async continueProject(target, label) { nativeCalls.push({target,label}); nativeAttached = true; }};
  const terminal = {isAttached: () => terminalAttached, async continueProject(target) { terminalCalls.push(target); terminalAttached = true; }};
  const controller = installBrowserProject(document, {grant, nativeGrant, terminal, getNative: () => native,
    unauthorized() {}, discard() {}, async request(path, options) {
      requests.push({path,options}); return response(200, value);
    }});
  const get = id => document.getElementById('browser-project-' + id);
  await controller.refresh();
  assert.equal(requests[0].options.headers['X-Aether-Terminal-Grant'], grant);
  assert.equal(requests[0].options.headers['X-Aether-Native-Grant'], nativeGrant);
  const rows = get('entries').children;
  const cli = rows[0].children.at(-1), agent = rows[3].children.at(-1);
  assert.equal(agent.textContent, 'Continue Agent');
  assert.equal(rows[3].children[0].textContent, '<Agent>');
  await agent.emit('click');
  assert.deepEqual(nativeCalls, [{target:{review: value.review, selector:'c'.repeat(43)},label:'<Agent>'}]);
  assert.equal(get('review').disabled, true);
  assert.equal(cli.disabled, true);
  await cli.emit('click'); await controller.refresh();
  assert.equal(terminalCalls.length, 0);
  assert.equal(requests.length, 1);
  nativeAttached = false; controller.controls();
  await cli.emit('click');
  assert.equal(agent.disabled, true);
  await agent.emit('click');
  assert.equal(nativeCalls.length, 1);
  controller.reset();
});

test('project mode restores independent controls and forgetting Agent access preserves the terminal', async () => {
  const nativeGrant = 'n'.repeat(43), stored = new Map([
    [TERMINAL_GRANT_KEY, grant], [NATIVE_GRANT_KEY, nativeGrant],
  ]);
  const storage = {getItem: key => stored.get(key), setItem: (key,value) => stored.set(key,value), removeItem: key => stored.delete(key)};
  const scoped = response(200, snapshot([]));
  scoped.headers = {get: name => name === 'X-Aether-Workspace-Scope' ? 'project' : null};
  let nativeOptions, projectOptions, terminalReset = 0, nativeReset = 0, projectReset = 0;
  const nativeController = {reset() { nativeReset++; }, isAttached: () => false};
  const f = fixture([scoped, response(401)], {storage,
    loadTerminal: async () => ({installBrowserTerminal(_document, options) {
      assert.equal(options.projectMode, true);
      assert.equal(options.grant, grant);
      return {reset() { terminalReset++; }, isAttached: () => false};
    }}),
    loadNative: async () => ({installBrowserNative(_document, options) {
      nativeOptions = options; return nativeController;
    }}),
    loadProject: async () => ({installBrowserProject(_document, options) {
      projectOptions = options; return {reset() { projectReset++; }, controls() {}};
    }}),
  });
  await f.controller.ready; await turn();
  assert.equal(nativeOptions.projectMode, true);
  assert.equal(nativeOptions.grant, nativeGrant);
  assert.equal(projectOptions.getNativeGrant(), nativeGrant);
  assert.equal(projectOptions.getNative(), nativeController);
  assert.equal(projectOptions.grant, grant);
  nativeOptions.discard();
  assert.equal(projectOptions.getNativeGrant(), null);
  assert.equal(projectOptions.getNative(), null);
  assert.equal(stored.get(TERMINAL_GRANT_KEY), grant);
  assert.equal(terminalReset, 0); assert.equal(projectReset, 0);
  await f.controller.refresh();
  assert.equal(stored.size, 0);
  assert.equal(nativeReset, 1); assert.equal(terminalReset, 1); assert.equal(projectReset, 1);
  assert.equal(f.get('pair-panel').hidden, false);
});

const missionSnapshot = () => ({...projectSnapshot(), project: '<Mission title>',
  mission: {id: 'mission:12345678-1234-4234-8234-123456789abc', revision: '9', repositories: [
    {name: 'beamiter/aether', available: true}, {name: 'beamiter/forge', available: false},
  ]}, entries: projectSnapshot().entries.map((entry, index) => ({...entry,
    repository: index === 2 ? 'beamiter/forge' : 'beamiter/aether'})),
});

function missionFixture(replies, options = {}) {
  const nodes = new Map(), calls = [], attachments = [];
  const document = new Element(); document.defaultView = new Element(); document.hidden = false;
  document.getElementById = id => { if (!nodes.has(id)) nodes.set(id, new Element()); return nodes.get(id); };
  document.createElement = () => new Element();
  const terminal = {isAttached: () => false, async continueProject(target, label) { attachments.push({target, label}); }};
  const controller = installBrowserProject(document, {grant, terminal, missionMode: true,
    unauthorized() {}, discard() {}, ...options, async request(path, value) {
      calls.push({path, value});
      const next = replies.shift();
      return typeof next === 'function' ? next() : next;
    }});
  return {document, controller, calls, attachments, get: id => document.getElementById('browser-project-' + id)};
}

test('Mission metadata validates canonical identity revision repositories and activity scope', () => {
  assert.equal(validateProject(missionSnapshot(), false, true).mission.revision, '9');
  const maximum = missionSnapshot(); maximum.mission.revision = '18446744073709551615';
  assert.equal(validateProject(maximum, false, true), maximum);
  assert.throws(() => validateProject(missionSnapshot()), /Mission scope/);
  assert.throws(() => validateProject(projectSnapshot(), false, true), /Mission metadata/);
  for (const change of [
    value => { value.mission.id = 'mission:12345678-1234-4234-8234-123456789ABC'; },
    value => { value.mission.id = 'another-mission'; },
    value => { value.mission.revision = '0'; },
    value => { value.mission.revision = '09'; },
    value => { value.mission.revision = 9; },
    value => { value.mission.revision = '18446744073709551616'; },
    value => { value.mission.repositories[0].available = 'true'; },
    value => { value.mission.repositories[0].name = 'missing-owner'; },
    value => { value.mission.repositories.push(value.mission.repositories[0]); },
    value => { value.mission.repositories = Array.from({length: 17}, (_, n) => ({name: `owner/repo${n}`, available: true})); },
    value => { value.entries[0].repository = 'outside/repository'; },
    value => { value.entries[0].repository = 'beamiter/forge'; },
    value => { delete value.entries[0].repository; },
  ]) {
    const value = missionSnapshot(); change(value);
    assert.throws(() => validateProject(value, false, true), /invalid Mission/);
  }
});

test('reviewed Mission metadata uses text and exact selectors before explicit attachment', async () => {
  const value = missionSnapshot();
  const f = missionFixture([response(200, value)]);
  assert.equal(f.calls.length, 0);
  assert.equal(f.get('mission').hidden, true);
  assert.equal(f.get('review').textContent, 'Review Mission');
  await f.controller.refresh();
  assert.equal(f.get('name').textContent, '<Mission title>');
  assert.equal(f.get('mission-id').textContent, value.mission.id);
  assert.equal(f.get('mission-revision').textContent, '9');
  assert.deepEqual(f.get('repositories').children.map(row => row.textContent),
    ['beamiter/aether · Available', 'beamiter/forge · Unavailable']);
  assert.equal(f.attachments.length, 0);
  const first = f.get('entries').children[0];
  assert.equal(first.children[0].textContent, '<script>literal</script>');
  assert.match(first.children[1].textContent, /^beamiter\/aether · Terminal/);
  await first.children.at(-1).emit('click');
  assert.deepEqual(f.attachments, [{target: {review: value.review, selector: value.entries[0].selector},
    label: 'beamiter/aether · <script>literal</script> · one'}]);
  assert.equal(f.calls[0].path, '/api/terminal/project');
  assert.equal(f.calls[0].value.body, '{}');
  f.controller.reset();
  assert.equal(f.get('mission-id').textContent, '');
  assert.equal(f.get('mission-revision').textContent, '');
  assert.equal(f.get('repositories').children.length, 0);
});

test('Mission metadata and selectors clear together after hiding and late responses or expiry', async () => {
  let finish;
  const f = missionFixture([response(200, missionSnapshot()), () => new Promise(resolve => { finish = resolve; }), response(401)]);
  await f.controller.refresh();
  const old = f.get('entries').children[0].children.at(-1);
  const pending = f.controller.refresh(); await turn();
  f.document.hidden = true; await f.document.emit('visibilitychange');
  finish(response(200, missionSnapshot())); await pending;
  assert.equal(f.get('mission-id').textContent, '');
  assert.equal(f.get('repositories').children.length, 0);
  await old.emit('click'); assert.equal(f.attachments.length, 0);
  f.document.hidden = false;
  await f.controller.refresh();
  assert.equal(f.get('panel').hidden, true);
  assert.equal(f.get('mission-id').textContent, '');
  assert.equal(f.get('repositories').children.length, 0);
});

test('a restored Mission browser reuses only independent grants and waits for activity selection', async () => {
  const nativeGrant = 'n'.repeat(43), stored = new Map([[TERMINAL_GRANT_KEY, grant], [NATIVE_GRANT_KEY, nativeGrant]]);
  const storage = {getItem: key => stored.get(key), setItem: (key, value) => stored.set(key, value), removeItem: key => stored.delete(key)};
  const scoped = response(200, snapshot([]));
  scoped.headers = {get: key => key === 'X-Aether-Workspace-Scope' ? 'mission' : null};
  let projectOptions, attachments = 0;
  const f = fixture([scoped], {storage,
    loadTerminal: async () => ({installBrowserTerminal(_document, options) {
      assert.equal(options.projectMode, true);
      return {reset() {}, isAttached: () => false, async continueProject() { attachments++; }};
    }}),
    loadNative: async () => ({installBrowserNative(_document, options) {
      assert.equal(options.projectMode, true);
      return {reset() {}, isAttached: () => false, async continueProject() { attachments++; }};
    }}),
    loadProject: async () => ({installBrowserProject(_document, options) {
      projectOptions = options; return {reset() {}, controls() {}};
    }}),
  });
  await f.controller.ready; await turn();
  assert.equal(f.get('catalog-title').textContent, 'Mission workspace');
  assert.equal(f.get('catalog-table').hidden, true);
  assert.equal(projectOptions.missionMode, true);
  assert.equal(projectOptions.getNativeGrant(), nativeGrant);
  assert.equal(attachments, 0);
  assert.deepEqual([...stored.keys()], [TERMINAL_GRANT_KEY, NATIVE_GRANT_KEY]);
  assert.deepEqual(f.calls.map(row => row.url), ['/api/workspace']);
});

test('Mission Agent continuation uses only its reviewed selector and the independent native grant', async () => {
  const value = missionSnapshot();
  value.entries.push({repository: 'beamiter/aether', selector: 'c'.repeat(43), title: 'Existing Agent',
    kind: 'task', state: 'running', directory: null});
  assert.throws(() => validateProject(value, false, true), /invalid project activity/);
  let attached = false;
  const nativeCalls = [];
  const native = {isAttached: () => attached, async continueProject(target, label) {
    nativeCalls.push({target, label}); attached = true;
  }};
  const f = missionFixture([response(200, value)], {nativeGrant: 'n'.repeat(43), getNative: () => native});
  await f.controller.refresh();
  assert.equal(nativeCalls.length, 0);
  const rows = f.get('entries').children;
  await rows.at(-1).children.at(-1).emit('click');
  assert.deepEqual(nativeCalls, [{target: {review: value.review, selector: 'c'.repeat(43)},
    label: 'beamiter/aether · Existing Agent'}]);
  assert.equal(rows[0].children.at(-1).disabled, true);
  assert.equal(f.calls[0].value.headers['X-Aether-Native-Grant'], 'n'.repeat(43));
});

test('changing root scope to Mission resets old scoped controls before installing new ones', async () => {
  const scoped = kind => ({...response(200, snapshot([])), headers: {get: key => key === 'X-Aether-Workspace-Scope' ? kind : null}});
  const modes = []; let resets = 0;
  const f = fixture([scoped('project'), scoped('mission')], {storage: terminalStorage(grant),
    loadTerminal: async () => ({installBrowserTerminal() { return {reset() {resets++;}}; }}),
    loadProject: async () => ({installBrowserProject(_document, options) {
      modes.push(options.missionMode); return {reset() {resets++;}};
    }}),
  });
  await f.controller.ready; await turn();
  await f.controller.refresh(); await turn();
  assert.deepEqual(modes, [false, true]);
  assert.equal(resets, 2);
  assert.equal(f.get('catalog-title').textContent, 'Mission workspace');
});


test('Eva pairing persists only its purpose grant and never loads terminal or Agent controls', async () => {
  const storage = terminalStorage(); let config; let installs = 0;
  const paired = response(204); paired.headers = {get: name => name === 'X-Aether-Eva-Grant' ? grant : null};
  const f = fixture([response(401), paired, response(200, snapshot())], {
    storage, loadTerminal: async () => { throw Error('unrequested terminal'); },
    loadNative: async () => { throw Error('unrequested Agent'); },
    loadEva: async () => ({installBrowserEva(_document, options) { config = options; installs++; return {reset() {}}; }}),
  });
  await f.controller.ready;
  f.get('pair-code').value = 'private'; await f.get('pair-form').emit('submit'); await turn();
  assert.equal(installs, 1); assert.equal(config.grant, grant);
  assert.deepEqual([...storage.saved], [[EVA_GRANT_KEY, grant]]);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/workspace', '/api/pair', '/api/workspace']);
  config.discard(); assert.equal(storage.saved.size, 0);
});

test('restored Eva access remains independent and late module load cannot survive session expiry', async () => {
  const storage = terminalStorage(grant); storage.setItem(EVA_GRANT_KEY, grant); storage.setItem(NATIVE_GRANT_KEY, grant);
  let finish; let installed = 0;
  const f = fixture([response(200, snapshot()), response(401)], {
    storage, loadTerminal: async () => ({installBrowserTerminal() { return {reset() {}}; }}),
    loadNative: async () => ({installBrowserNative() { return {reset() {}}; }}),
    loadEva: () => new Promise(resolve => { finish = resolve; }),
  });
  await f.controller.ready; await f.controller.refresh();
  finish({installBrowserEva() { installed++; return {reset() {}}; }}); await turn();
  assert.equal(installed, 0); assert.equal(storage.saved.size, 0);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/workspace', '/api/workspace']);
});

test('a Mission reload preserves the Eva recovery key until the session expires', async () => {
  const resumeKey = 'aether.browser.eva-resume.v1';
  const resume = 'r'.repeat(43);
  const storage = terminalStorage();
  storage.setItem(EVA_GRANT_KEY, grant);
  storage.setItem(resumeKey, resume);
  const scoped = response(200, snapshot([]));
  scoped.headers = {get: key => key === 'X-Aether-Workspace-Scope' ? 'mission' : null};
  let observed;
  const browser = fixture([scoped, response(401)], {
    storage,
    loadEva: async () => ({installBrowserEva(_document, config) {
      observed = config.storage.getItem(resumeKey);
      return {reset() {}};
    }}),
  });
  await browser.controller.ready;
  await turn();
  assert.equal(observed, resume);
  await browser.controller.refresh();
  assert.equal(storage.getItem(resumeKey), undefined);
});

test('forgetting restored Eva access preserves independently granted terminal and Agent access', async () => {
  const storage = terminalStorage(grant); storage.setItem(EVA_GRANT_KEY, grant); storage.setItem(NATIVE_GRANT_KEY, grant);
  let config; let loads = 0;
  const f = fixture([response(200, snapshot())], {
    storage, loadTerminal: async () => ({installBrowserTerminal() { return {reset() {}}; }}),
    loadNative: async () => ({installBrowserNative() { return {reset() {}}; }}),
    loadEva: async () => ({installBrowserEva(_document, options) { config = options; loads++; return {reset() {}}; }}),
  });
  await f.controller.ready; await turn(); config.discard();
  assert.equal(loads, 1); assert.equal(storage.getItem(EVA_GRANT_KEY), undefined);
  assert.equal(storage.getItem(TERMINAL_GRANT_KEY), grant); assert.equal(storage.getItem(NATIVE_GRANT_KEY), grant);
  assert.deepEqual(f.calls.map(call => call.url), ['/api/workspace']);
});
