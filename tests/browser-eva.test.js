import test from 'node:test';
import assert from 'node:assert/strict';
import {startBrowserWorkspace} from '../scripts/serve-browser-workspace.mjs';
import {browserEva} from '../scripts/browser-workspace-eva.mjs';

const missionId = 'mission:12345678-1234-4567-8567-123456789abc';
const signal = () => new AbortController().signal;
const project = () => ({missionId, read() { throw new Error('No browser-selected catalog reads'); },
  open() { throw new Error('No terminal attachment'); }});
function backend() {
  const calls = {opens: [], operations: [], closes: 0};
  const relay = {ready: Promise.resolve({status: 'ready'}),
    async operate(value) { calls.operations.push(value); return {status: 'transfer_unavailable'}; },
    close() { calls.closes++; }};
  return {calls, relay, open(value) { calls.opens.push(value); return relay; }};
}
async function request(app, path, {cookie, headers, json = {}, method = 'POST', origin = app.origin} = {}) {
  const response = await fetch(app.origin + path, {method, headers: {
    Origin: origin, ...(cookie ? {Cookie: cookie} : {}), ...headers,
    ...(method === 'POST' ? {'Content-Type': 'application/json'} : {}),
  }, ...(method === 'POST' ? {body: JSON.stringify(json)} : {})});
  return {status: response.status, headers: response.headers, body: await response.text()};
}
async function pair(app) {
  const response = await request(app, '/api/pair', {json: {code: app.pairingCode}});
  assert.equal(response.status, 204);
  return {cookie: response.headers.get('set-cookie').split(';')[0],
    headers: {'X-Aether-Eva-Grant': response.headers.get('x-aether-eva-grant')}, response};
}
async function appFixture(t, source = backend(), options = {}) {
  const app = await startBrowserWorkspace({project: project(), openEva: source.open, ...options});
  t.after(() => app.close());
  return {app, source};
}

test('Eva is explicit and requires a configured saved Mission', async t => {
  const source = backend();
  await assert.rejects(startBrowserWorkspace({readWorkspace() {}, openEva: source.open}), /saved Mission/);
  await assert.rejects(startBrowserWorkspace({project: {...project(), missionId: undefined, root: '/srv/project'},
    openEva: source.open}), /saved Mission/);
  const app = await startBrowserWorkspace({project: project()});
  t.after(() => app.close());
  const paired = await pair(app);
  assert.equal(paired.response.headers.get('x-aether-eva-grant'), null);
  assert.equal((await request(app, '/api/eva/attach', paired)).status, 404);
  assert.equal((await request(app, '/browser-eva.js', {method: 'GET'})).status, 404);
  assert.equal(source.calls.opens.length, 0);
});

test('Eva HTTP requires its own purpose grant and pins the configured Mission', async t => {
  const {app, source} = await appFixture(t);
  const module = await request(app, '/browser-eva.js', {method: 'GET'});
  assert.equal(module.status, 200);
  assert.match(module.headers.get('content-type'), /text\/javascript/);
  assert.equal((await request(app, '/api/eva/attach')).status, 401);
  const paired = await pair(app);
  assert.match(paired.headers['X-Aether-Eva-Grant'], /^[A-Za-z0-9_-]{43}$/);
  const terminalGrant = paired.response.headers.get('x-aether-terminal-grant');
  assert.notEqual(terminalGrant, paired.headers['X-Aether-Eva-Grant']);
  for (const headers of [{}, {'X-Aether-Terminal-Grant': terminalGrant}, {'X-Aether-Eva-Grant': terminalGrant}]) {
    assert.equal((await request(app, '/api/eva/attach', {cookie: paired.cookie, headers})).status, 403);
  }
  assert.equal((await request(app, '/api/eva/attach', {...paired, origin: 'https://foreign.invalid'})).status, 403);
  assert.equal((await request(app, '/api/eva/attach', {...paired, json: {missionId: 'mission:other'}})).status, 400);
  assert.equal(source.calls.opens.length, 0);
  const attached = await request(app, '/api/eva/attach', paired);
  assert.equal(attached.status, 200);
  assert.equal(attached.headers.get('cache-control'), 'no-store');
  assert.deepEqual(source.calls.opens, [{missionId}]);
  const view = JSON.parse(attached.body).view;
  const imported = await request(app, '/api/eva/operation', {...paired,
    json: {view, sequence: 1, operation: 'import', code: 'a'.repeat(32)}});
  assert.equal(imported.status, 200);
  assert.deepEqual(JSON.parse(imported.body), {status: 'transfer_unavailable'}, 'preserve coordinator denial');
  assert.deepEqual(source.calls.operations, [{operation: 'import', code: 'a'.repeat(32)}]);
  assert.equal((await request(app, '/api/eva/operation', {...paired,
    json: {view, sequence: 1, operation: 'ask', text: 'replay'}})).status, 409);
  assert.equal(source.calls.operations.length, 1);
  assert.equal((await request(app, '/api/logout', {cookie: paired.cookie})).status, 204);
  assert.equal(source.calls.closes, 1, 'Mission-mode logout also revokes independent Eva relay');
  assert.equal((await request(app, '/api/eva/operation', {...paired,
    json: {view, sequence: 2, operation: 'poll'}})).status, 401);
});

test('Eva parser admits bounded dialogue operations and rejects raw authority fields', async () => {
  const source = backend();
  source.relay.operate = async value => {
    source.calls.operations.push(value);
    return {kind: 'snapshot', events: value.operation === 'ask'
      ? [{type: 'dialogue', turn_id: 'parser-turn', status: 'complete', reply: null}]
      : ['import', 'export', 'revoke_transfer'].includes(value.operation)
        ? [{type: 'conversation_transfer', status: 'transfer_no_conversation'}] : []};
  };
  const service = browserEva(source.open);
  const {view} = await service.attach({}, signal());
  try {
    const denied = [
      {operation: 'ask', text: 'hello', context: {}},
      {operation: 'ask', text: 'hello', approved_selection: {}},
      {operation: 'ask', text: 'hello', provider: 'other'},
      {operation: 'ask', text: '界'.repeat(2731)},
      {operation: 'ask', text: '\u0000hello'},
      {operation: 'ask', text: '   '},
      {operation: 'import', code: 'A'.repeat(32)},
      {operation: 'import', code: 'a'.repeat(31)},
      {operation: 'history'}, {operation: 'history', before: 'opaque-cursor'},
      {operation: 'cancel', turn_id: 'foreign'}, {operation: 'provider_set_mode'},
    ];
    for (const value of denied) {
      await assert.rejects(service.operate({view, sequence: 1, ...value}, signal()), error => error.status === 400);
    }
    assert.equal(source.calls.operations.length, 0);
    const allowed = [{operation: 'history', before: null}, {operation: 'history', before: 'b'.repeat(64)},
      {operation: 'ask', text: 'Continue\nwith this Mission.'}, {operation: 'cancel'}, {operation: 'poll'},
      {operation: 'import', code: 'b'.repeat(32)}, {operation: 'export'}, {operation: 'revoke_transfer'}, {operation: 'detach'}];
    for (const [index, value] of allowed.entries()) {
      await service.operate({view, sequence: index + 1, ...value}, signal());
    }
    assert.deepEqual(source.calls.operations, allowed);
    assert.equal(source.calls.closes, 1);
  } finally { service.revoke(); }
});

test('Eva lease closes when an in-flight browser request disconnects', async () => {
  const source = backend();
  let ready;
  source.relay.ready = new Promise(resolve => { ready = resolve; });
  const service = browserEva(source.open);
  const controller = new AbortController();
  const waiting = service.attach({}, controller.signal);
  controller.abort();
  assert.equal(source.calls.closes, 1);
  ready({status: 'ready'});
  await assert.rejects(waiting, error => error.status === 409);
  service.revoke();
});

test('Eva HTTP limits input, method and lifetime before invoking the backend', async t => {
  let now = 0;
  const {app, source} = await appFixture(t, backend(), {now: () => now});
  const paired = await pair(app);
  assert.equal((await request(app, '/api/eva/attach', {...paired, method: 'GET'})).status, 405);
  assert.equal((await request(app, '/api/eva/attach', {...paired, json: {text: 'x'.repeat(17 * 1024)}})).status, 413);
  assert.equal(source.calls.opens.length, 0);
  assert.equal((await request(app, '/api/eva/attach', paired)).status, 200);
  now = 60 * 60 * 1000;
  assert.equal((await request(app, '/api/eva/attach', paired)).status, 401);
  assert.equal(source.calls.closes, 1);
});

test('logout fences an in-flight Eva reply without returning its contents', async t => {
  const source = backend();
  let resolveReply;
  let entered;
  const started = new Promise(resolve => { entered = resolve; });
  source.relay.operate = () => {
    entered();
    return new Promise(resolve => { resolveReply = resolve; });
  };
  const {app} = await appFixture(t, source);
  const paired = await pair(app);
  const attached = await request(app, '/api/eva/attach', paired);
  const {view} = JSON.parse(attached.body);
  const pending = request(app, '/api/eva/operation', {...paired,
    json: {view, sequence: 1, operation: 'poll'}});
  await started;
  assert.equal((await request(app, '/api/logout', {cookie: paired.cookie})).status, 204);
  assert.equal(source.calls.closes, 1);
  resolveReply({private: 'reply-after-logout'});
  const result = await pending;
  assert.equal(result.status, 401);
  assert.ok(!result.body.includes('reply-after-logout'));
});

test('Eva snapshots its configured Mission before caller-side mutation', async t => {
  const configured = project();
  const {app, source} = await appFixture(t, backend(), {project: configured});
  configured.missionId = 'mission:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const paired = await pair(app);
  assert.equal((await request(app, '/api/eva/attach', paired)).status, 200);
  assert.deepEqual(source.calls.opens, [{missionId}]);
});


test('accepted import and ask survive response loss; recovery rotates only view and never replays', async () => {
  const source = backend(); let finish;
  source.relay.operate = operation => {
    source.calls.operations.push(operation);
    if (operation.operation === 'import') return new Promise(resolve => { finish = resolve; });
    return Promise.resolve({kind: 'snapshot', events: []});
  };
  const service = browserEva(source.open);
  try {
    const attached = await service.attach({}, signal());
    const aborted = new AbortController();
    const pending = service.operate({view: attached.view, sequence: 1, operation: 'import', code: 'a'.repeat(32)}, aborted.signal);
    aborted.abort();
    await assert.rejects(service.resume({resume: attached.resume}, signal()), error => error.status === 409);
    assert.equal(source.calls.closes, 0);
    finish({kind: 'snapshot', events: [{type: 'conversation_transfer', status: 'imported'}]});
    await pending;
    const recovered = await service.resume({resume: attached.resume}, signal());
    assert.equal(recovered.next_sequence, 2); assert.equal(recovered.importing, false);
    assert.equal(recovered.resume, attached.resume); assert.notEqual(recovered.view, attached.view);
    await assert.rejects(service.operate({view: attached.view, sequence: 2, operation: 'poll'}, signal()));
    await service.operate({view: recovered.view, sequence: 2, operation: 'ask', text: 'once'}, signal());
    const lost = await service.resume({resume: attached.resume}, signal());
    const retry = await service.resume({resume: attached.resume}, signal());
    assert.notEqual(retry.view, lost.view); assert.equal(retry.working, true); assert.equal(retry.next_sequence, 3);
    assert.equal(source.calls.operations.filter(op => op.operation === 'ask').length, 1);
    assert.equal(source.calls.operations.filter(op => op.operation === 'import').length, 1);
    assert.equal(source.calls.opens.length, 1);
    await assert.rejects(service.resume({resume: 'z'.repeat(43)}, signal()));
    source.relay.operate = async () => {throw Error('Mission changed');};
    await assert.rejects(service.resume({resume: attached.resume}, signal()));
    assert.equal(source.calls.closes, 1);
  } finally { service.revoke(); }
});

test('resume HTTP requires the same authenticated cookie and independent Eva grant', async t => {
  const {app, source} = await appFixture(t);
  const paired = await pair(app);
  const attached = JSON.parse((await request(app, '/api/eva/attach', paired)).body);
  const json = {resume: attached.resume};
  assert.equal((await request(app, '/api/eva/resume', {json, headers: paired.headers})).status, 401);
  assert.equal((await request(app, '/api/eva/resume', {json, cookie: paired.cookie, headers: {'X-Aether-Eva-Grant': 'z'.repeat(43)}})).status, 403);
  assert.equal((await request(app, '/api/eva/resume', {...paired, json: {...json, context: {}}})).status, 400);
  assert.equal((await request(app, '/api/eva/resume', {...paired, json})).status, 200);
  assert.equal(source.calls.opens.length, 1);
});

test('Eva recovery expiry is bounded and explicit detach closes immediately', async () => {
  const source = backend(); const service = browserEva(source.open, {idleMs: 15});
  const attached = await service.attach({}, signal());
  await new Promise(resolve => setTimeout(resolve, 30));
  await assert.rejects(service.resume({resume: attached.resume}, signal()));
  assert.equal(source.calls.closes, 1);
});


test('bounded in-flight helper work survives idle ticks, but revoke fences late completion', async () => {
  const source = backend(); let finish;
  source.relay.operate = () => new Promise(resolve => {finish = resolve;});
  const service = browserEva(source.open, {idleMs: 10});
  const attached = await service.attach({}, signal());
  const pending = service.operate({view: attached.view, sequence: 1, operation: 'ask', text: 'once'}, signal());
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(source.calls.closes, 0);
  service.revoke(); finish({kind: 'snapshot', events: []});
  await assert.rejects(pending); assert.equal(service.isActive(), false);
  await assert.rejects(service.resume({resume: attached.resume}, signal()));
  assert.equal(source.calls.closes, 1);
});

test('recovery consumes terminal events to expose authoritative idle flags', async () => {
  const source = backend(); let terminal = false;
  source.relay.operate = async operation => ({kind: 'snapshot', events: operation.operation === 'poll' && terminal
    ? [{type: 'dialogue', turn_id: 'turn', status: 'complete', reply: 'done'}] : []});
  const service = browserEva(source.open);
  try {
    const attached = await service.attach({}, signal());
    await service.operate({view: attached.view, sequence: 1, operation: 'ask', text: 'once'}, signal());
    assert.equal((await service.resume({resume: attached.resume}, signal())).working, true);
    terminal = true;
    assert.equal((await service.resume({resume: attached.resume}, signal())).working, false);
  } finally { service.revoke(); }
});

test('export and revoke are explicit scoped operations and recovery retains only pending state', async () => {
  const source = backend(); let next = [], finish;
  source.relay.operate = async operation => {
    source.calls.operations.push(operation);
    if (operation.operation === 'export') return new Promise(resolve => {finish = resolve;});
    const events = next; next = [];
    return {kind: 'snapshot', events};
  };
  const service = browserEva(source.open);
  try {
    const attached = await service.attach({}, signal());
    for (const operation of [{operation: 'export', context: {}}, {operation: 'export', code: 'a'.repeat(32)},
      {operation: 'revoke_transfer', code: 'a'.repeat(32)}]) {
      await assert.rejects(service.operate({view: attached.view, sequence: 1, ...operation}, signal()), error => error.status === 400);
    }
    const aborted = new AbortController();
    const pending = service.operate({view: attached.view, sequence: 1, operation: 'export'}, aborted.signal);
    aborted.abort();
    await assert.rejects(service.resume({resume: attached.resume}, signal()), error => error.status === 409);
    finish({kind: 'snapshot', events: []}); await pending;
    let recovered = await service.resume({resume: attached.resume}, signal());
    assert.equal(recovered.exporting, true);
    for (const operation of [{operation: 'ask', text: 'must wait'}, {operation: 'import', code: 'c'.repeat(32)},
      {operation: 'export'}, {operation: 'revoke_transfer'}]) {
      await assert.rejects(service.operate({view: recovered.view, sequence: recovered.next_sequence, ...operation}, signal()), error => error.status === 409);
    }
    assert.equal((await service.resume({resume: attached.resume}, signal())).next_sequence, recovered.next_sequence);
    assert.equal(source.calls.operations.filter(o => o.operation === 'export').length, 1);
    next = [{type: 'conversation_transfer', status: 'exported', code: 'b'.repeat(32)}];
    recovered = await service.resume({resume: attached.resume}, signal());
    assert.equal(recovered.exporting, false);
    assert.equal(JSON.stringify(recovered).includes('b'.repeat(32)), false, 'recovery never caches the code');
    await service.operate({view: recovered.view, sequence: recovered.next_sequence, operation: 'revoke_transfer'}, signal());
    recovered = await service.resume({resume: attached.resume}, signal());
    assert.equal(recovered.exporting, true);
    next = [{type: 'conversation_transfer', status: 'revoked'}];
    recovered = await service.resume({resume: attached.resume}, signal());
    assert.equal(recovered.exporting, false);
    assert.equal(source.calls.operations.filter(o => o.operation === 'revoke_transfer').length, 1);
    assert.equal(source.calls.opens.length, 1);
  } finally {service.revoke();}
});
