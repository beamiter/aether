import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {startBrowserWorkspace} from '../scripts/serve-browser-workspace.mjs';
import {openBrowserNative} from '../scripts/browser-workspace-native.mjs';

const SCHEMA = 'jterm-workspace-browser/v1';
const MINUTE = 60_000;
const row = () => ({title: 'Reviewed task', kind: 'native', provider: 'codex',
  state: 'ready', updated_at_ms: 123});
const catalog = () => ({schema: SCHEMA, rows: [row()], has_more: false});

async function fixture(t, readWorkspace = () => catalog(), now, openTerminal) {
  const app = await startBrowserWorkspace({readWorkspace, openTerminal, port: 0, ...(now ? {now} : {})});
  t.after(() => app.close());
  const url = new URL(app.origin);
  assert.equal(url.protocol, 'http:');
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(Number(url.port) > 0, 'factory must bind an ephemeral loopback port');
  assert.ok(typeof app.pairingCode === 'string' && app.pairingCode.length > 0,
    'factory must return a nonempty operator pairing code');
  return app;
}

function request(app, path, options = {}) {
  const url = new URL(app.origin);
  const method = options.method ?? 'GET';
  const body = options.json === undefined ? options.body : JSON.stringify(options.json);
  const headers = {Host: url.host, Connection: 'close', ...options.headers};
  if (options.json !== undefined && !Object.hasOwn(headers, 'Content-Type')) {
    headers['Content-Type'] = 'application/json';
  }
  if (body !== undefined && !Object.hasOwn(headers, 'Content-Length') &&
      !Object.hasOwn(headers, 'Transfer-Encoding')) {
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  const origin = options.origin === undefined && method === 'POST' ? app.origin : options.origin;
  if (origin !== undefined && origin !== null) headers.Origin = origin;
  if (options.cookie) headers.Cookie = options.cookie;
  // Never use the requested Host header to choose the socket destination.
  return new Promise((resolve, reject) => {
    const req = http.request({hostname: '127.0.0.1', port: url.port, path, method,
      headers, timeout: 5000}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({status: res.statusCode, headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8')}));
    });
    req.on('timeout', () => req.destroy(new Error('loopback HTTP request timed out')));
    req.on('error', reject);
    req.end(body);
  });
}

function privateResponse(response, code) {
  assert.ok(!response.body.includes(code), 'HTTP must not reflect the pairing code');
  assert.ok(!Object.values(response.headers).flat().some(value => String(value).includes(code)),
    'HTTP headers must not reflect the pairing code');
  assert.equal(response.headers['cache-control'], 'no-store');
  for (const name of Object.keys(response.headers)) {
    assert.ok(!name.startsWith('access-control-'), 'HTTP must not enable CORS');
  }
}

async function pair(app) {
  const response = await request(app, '/api/pair', {method: 'POST', json: {code: app.pairingCode}});
  assert.equal(response.status, 204);
  privateResponse(response, app.pairingCode);
  const values = response.headers['set-cookie'] ?? [];
  assert.equal(values.length, 1, 'pairing must issue exactly one session cookie');
  const header = values[0];
  // Boolean assertions intentionally avoid putting token values in failures.
  assert.ok(/;\s*HttpOnly(?:;|$)/i.test(header), 'cookie must be HttpOnly');
  assert.ok(/;\s*SameSite=Strict(?:;|$)/i.test(header), 'cookie must use SameSite=Strict');
  assert.ok(/;\s*Path=\/api\/(?:;|$)/i.test(header), 'cookie must be limited to /api/');
  assert.ok(!/;\s*Domain=/i.test(header), 'cookie must remain host-only');
  assert.ok(/;\s*Max-Age=3600(?:;|$)/i.test(header), 'cookie lifetime must be one hour');
  return header.split(';', 1)[0];
}

test('authentication, wrong-code retry, single use and logout preserve session boundaries', async t => {
  let reads = 0;
  const app = await fixture(t, (...args) => {
    assert.equal(args.length, 0, 'backend reader must receive no browser input');
    reads++;
    return catalog();
  });
  for (const [path, method] of [['/api/workspace', 'GET'], ['/api/logout', 'POST']]) {
    const response = await request(app, path, {method});
    assert.equal(response.status, 401);
    privateResponse(response, app.pairingCode);
  }
  assert.equal(reads, 0);
  const wrong = (app.pairingCode[0] === '0' ? '1' : '0') + app.pairingCode.slice(1);
  const denied = await request(app, '/api/pair', {method: 'POST', json: {code: wrong}});
  assert.equal(denied.status, 401);
  assert.ok(!denied.body.includes(wrong), 'incorrect code must not be reflected either');
  privateResponse(denied, app.pairingCode);
  const cookie = await pair(app);
  const response = await request(app, '/api/workspace', {cookie});
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), catalog());
  assert.equal(reads, 1);
  const reused = await request(app, '/api/pair', {method: 'POST', json: {code: app.pairingCode}});
  assert.equal(reused.status, 409);
  assert.equal(reused.headers['set-cookie'], undefined);
  privateResponse(reused, app.pairingCode);
  const logout = await request(app, '/api/logout', {method: 'POST', cookie});
  assert.equal(logout.status, 204);
  const cleared = logout.headers['set-cookie'] ?? [];
  assert.equal(cleared.length, 1);
  assert.ok(/;\s*Path=\/api\/(?:;|$)/i.test(cleared[0]), 'logout must clear the same cookie path');
  assert.ok(/;\s*Max-Age=0(?:;|$)/i.test(cleared[0]), 'logout must expire the cookie');
  assert.equal((await request(app, '/api/workspace', {cookie})).status, 401);
  assert.equal(reads, 1);
  assert.equal((await request(app, '/api/pair', {method: 'POST', json: {code: app.pairingCode}})).status, 409);
});

async function pairTerminal(app, header = 'X-Aether-Terminal-Grant') {
  const response = await request(app, '/api/pair', {method: 'POST', json: {code: app.pairingCode}});
  assert.equal(response.status, 204);
  privateResponse(response, app.pairingCode);
  const cookie = response.headers['set-cookie'][0].split(';', 1)[0];
  const grant = response.headers[header.toLowerCase()];
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(grant) && !cookie.endsWith(grant));
  return {cookie, headers: {[header]: grant}};
}

const attachPath = '/api/terminal/attach';
const operationPath = '/api/terminal/operation';
const terminalSize = {rows: 20, cols: 80};
const terminalFrame = {version: 3, epoch: 1, revision: 1};

function terminalFixture() {
  const calls = {opens: [], operations: [], closes: 0};
  return {calls, open(size) {
    calls.opens.push(size);
    return {ready: Promise.resolve(terminalFrame),
      async operate(operation) {
        calls.operations.push(operation);
        return {kind: 'receipt'};
      },
      close() { calls.closes++; },
    };
  }};
}

const projectPath = '/api/terminal/project';
const projectRoot = '/srv/private/project';
const projectTerminal = (name, epoch) => ({
  conversation: 'jterm:cli:v1:private-profile-' + name,
  kind: 'Cli', title: name, state: 'running', epoch,
  cwd: projectRoot + '/' + name, worktree: null,
});
const projectSnapshot = () => ({
  host_id: 'private-machine-id', root: projectRoot, revision: 'a'.repeat(64), truncated: false,
  entries: [
    projectTerminal('first', '11111111-1111-4111-8111-111111111111'),
    projectTerminal('second', '22222222-2222-4222-8222-222222222222'),
    {conversation: 'jterm:task:v1:saved-private-task', kind: 'Task', title: '<Saved task>',
      state: 'saved', epoch: null, cwd: null, worktree: '/private/managed-worktree'},
  ],
});

test('project mode scopes the paired grant to the reviewed rows without exposing the global catalog', async t => {
  let reads = 0;
  const terminal = terminalFixture();
  const app = await startBrowserWorkspace({
    readWorkspace() { assert.fail('project gateway cannot read the global catalog'); },
    project: {root: projectRoot, read(signal) {
      assert.equal(signal.aborted, false);
      reads++;
      return projectSnapshot();
    }, open: terminal.open},
  });
  t.after(() => app.close());
  const unauthenticated = await request(app, projectPath, {method: 'POST', json: {}});
  assert.equal(unauthenticated.status, 401);
  const auth = await pairTerminal(app);
  const post = (path, json, options = {}) => request(app, path, {...auth, method: 'POST', json, ...options});
  const workspace = await request(app, '/api/workspace', {cookie: auth.cookie});
  assert.equal(workspace.status, 200);
  assert.equal(workspace.headers['x-aether-workspace-scope'], 'project');
  assert.deepEqual(JSON.parse(workspace.body), {schema: SCHEMA, rows: [], has_more: false});
  assert.equal((await post(projectPath, {}, {headers: {}})).status, 403);
  assert.equal((await post(projectPath, {}, {origin: 'http://127.0.0.1:9'})).status, 403);
  assert.equal((await post(projectPath, {root: '/srv/private'})).status, 400);
  assert.equal(reads, 0);
  const reviewed = await post(projectPath, {});
  assert.equal(reviewed.status, 200);
  assert.equal(reads, 1);
  for (const privateText of [projectRoot, 'private-machine-id', 'private-profile',
    'managed-worktree', projectSnapshot().revision, projectSnapshot().entries[0].epoch]) {
    assert.ok(!reviewed.body.includes(privateText));
  }
  const {project, review, truncated, entries} = JSON.parse(reviewed.body);
  const [first, second, saved] = entries;
  assert.equal(project, 'project');
  assert.equal(truncated, false);
  assert.notEqual(first.selector, second.selector);
  assert.equal(second.directory, 'second');
  assert.deepEqual(saved, {title: '<Saved task>', state: 'saved', kind: 'task', directory: null, selector: null});
  assert.equal((await post(attachPath, {...terminalSize, review, selector: null})).status, 400);
  assert.equal((await post(attachPath, {...terminalSize, review, selector: second.selector, epoch: 'other'})).status, 400);
  assert.equal((await post(attachPath, {...terminalSize, review, selector: '0'.repeat(43)})).status, 409);
  assert.deepEqual(terminal.calls.opens, []);
  const attached = await post(attachPath, {...terminalSize, review, selector: second.selector});
  assert.equal(attached.status, 200);
  assert.deepEqual(terminal.calls.opens, [{...terminalSize, target: {
    root: projectRoot, revision: 'a'.repeat(64),
    conversation: projectSnapshot().entries[1].conversation, epoch: projectSnapshot().entries[1].epoch,
  }}]);

  const updated = JSON.parse((await post(projectPath, {})).body);
  assert.notEqual(updated.review, review);
  assert.equal(terminal.calls.closes, 1);
  assert.equal((await post(operationPath, {view: JSON.parse(attached.body).view, sequence: 1, operation: 'poll'})).status, 409);
  assert.equal((await post(attachPath, {...terminalSize, review, selector: second.selector})).status, 409);
  assert.equal((await post(attachPath, {...terminalSize, review: updated.review, selector: second.selector})).status, 409);
  assert.equal((await post(attachPath,
    {...terminalSize, review: updated.review, selector: updated.entries[0].selector})).status, 200);
  assert.equal(terminal.calls.opens[1].target.conversation, projectSnapshot().entries[0].conversation);
  assert.equal((await request(app, '/browser-project.js')).status, 200);
  const browse = await fixture(t);
  assert.equal((await request(browse, '/browser-project.js')).status, 404);
  assert.equal((await request(browse, projectPath, {method: 'POST', json: {}})).status, 404);
});

test('a wrong project receipt or logout during a read cannot create reusable project selectors', async t => {
  let reply;
  let started;
  const startedRead = new Promise(resolve => { started = resolve; });
  let reads = 0;
  const app = await startBrowserWorkspace({project: {
    root: projectRoot, open() { assert.fail('invalid review must not open a terminal'); },
    read() {
      if (++reads === 1) {
        const snapshot = projectSnapshot();
        snapshot.entries[0].cwd = projectRoot + '-sibling';
        return snapshot;
      }
      started();
      return new Promise(resolve => { reply = resolve; });
    },
  }});
  t.after(() => app.close());
  const auth = await pairTerminal(app);
  const post = (path, json) => request(app, path, {...auth, method: 'POST', json});
  assert.equal((await post(projectPath, {})).status, 503);
  const pending = post(projectPath, {});
  await startedRead;
  assert.equal((await post(projectPath, {})).status, 409);
  assert.equal((await post('/api/logout', {})).status, 204);
  reply(projectSnapshot());
  assert.equal((await pending).status, 401);
  assert.equal((await post(attachPath, {...terminalSize, review: '0'.repeat(43), selector: '1'.repeat(43)})).status, 401);
});

test('Mission review exposes only configured repository names and binds attachments to the saved revision', async t => {
  const terminal = terminalFixture();
  const native = terminalFixture();
  const id = 'mission:12345678-1234-4567-8567-123456789abc';
  const snapshot = projectSnapshot();
  const task = {...snapshot.entries[2], state: 'running', epoch: '33333333-3333-4333-8333-333333333333'};
  snapshot.entries = [snapshot.entries[0], task];
  let revision = '9007199254740993';
  const app = await startBrowserWorkspace({
    readWorkspace() { assert.fail('Mission mode must not read the global catalog'); },
    project: {missionId: id, open: terminal.open, openNative: native.open,
      read: () => ({id, revision, title: 'Release <review>', repositories: [
        {name: 'team/first', working_set: snapshot},
        {name: 'team/offline', working_set: null},
      ]})},
  });
  t.after(() => app.close());
  const pair = await request(app, '/api/pair', {method: 'POST', json: {code: app.pairingCode}});
  assert.equal(pair.status, 204);
  const cookie = pair.headers['set-cookie'][0].split(';', 1)[0];
  const terminalGrant = {'X-Aether-Terminal-Grant': pair.headers['x-aether-terminal-grant']};
  const nativeGrant = {'X-Aether-Native-Grant': pair.headers['x-aether-native-grant']};
  const both = {...terminalGrant, ...nativeGrant};
  const post = (path, json, headers = both) => request(app, path, {method: 'POST', cookie, headers, json});
  const workspace = await request(app, '/api/workspace', {cookie});
  assert.equal(workspace.headers['x-aether-workspace-scope'], 'mission');
  assert.deepEqual(JSON.parse(workspace.body).rows, []);
  assert.equal((await post(projectPath, {}, {})).status, 403);
  assert.equal((await post(projectPath, {mission: 'mission:unrelated'})).status, 400);
  const terminalOnly = JSON.parse((await post(projectPath, {}, terminalGrant)).body);
  assert.equal(terminalOnly.entries[1].selector, null);
  const response = await post(projectPath, {});
  assert.equal(response.status, 200);
  for (const value of [projectRoot, snapshot.host_id, task.conversation, task.epoch, task.worktree, snapshot.revision]) {
    assert.ok(!response.body.includes(value));
  }
  const reviewed = JSON.parse(response.body);
  assert.deepEqual(reviewed.mission, {id, revision, repositories: [
    {name: 'team/first', available: true}, {name: 'team/offline', available: false},
  ]});
  assert.equal(reviewed.project, 'Release <review>');
  assert.ok(reviewed.entries.every(entry => entry.repository === 'team/first'));
  const attach = {review: reviewed.review, selector: reviewed.entries[0].selector};
  assert.equal((await post(attachPath, {...terminalSize, ...attach}, nativeGrant)).status, 403);
  assert.equal((await post(attachPath, {...terminalSize, ...attach})).status, 200);
  assert.deepEqual(terminal.calls.opens[0].target.mission, {id, revision});
  revision = '9007199254740994';
  const refreshed = JSON.parse((await post(projectPath, {})).body);
  assert.equal(refreshed.mission.revision, revision);
  assert.equal((await post(attachPath, {...terminalSize, ...attach})).status, 409);
  const agent = {review: refreshed.review, selector: refreshed.entries[1].selector};
  assert.equal((await post('/api/native/attach', agent, terminalGrant)).status, 403);
  assert.equal((await post('/api/native/attach', agent)).status, 200);
  assert.deepEqual(native.calls.opens[0].target, {
    root: projectRoot, revision: snapshot.revision, conversation: task.conversation, epoch: task.epoch,
    mission: {id, revision},
  });
});

test('Mission review refuses wrong IDs, noncanonical revisions and malformed repository observations', async t => {
  const id = 'mission:12345678-1234-4567-8567-123456789abc';
  const fixture = () => ({id, revision: '1', title: 'Release', repositories: [
    {name: 'team/first', working_set: projectSnapshot()},
  ]});
  let response;
  const app = await startBrowserWorkspace({project: {
    missionId: id, open() { assert.fail('invalid review must never attach'); }, read: () => response,
  }});
  t.after(() => app.close());
  const auth = await pairTerminal(app);
  for (const corrupt of [
    value => { value.id = 'mission:00000000-0000-0000-0000-000000000000'; },
    value => { value.revision = '01'; },
    value => { value.revision = '18446744073709551616'; },
    value => { value.repositories[0].name = 'team/..'; },
    value => { value.repositories.push({...value.repositories[0], name: 'TEAM/FIRST'}); },
    value => { value.repositories[0].working_set.entries[0].cwd = '/foreign'; },
  ]) {
    response = fixture();
    corrupt(response);
    const reviewed = await request(app, projectPath, {...auth, method: 'POST', json: {}});
    assert.equal(reviewed.status, 503);
    assert.ok(!reviewed.body.includes(projectRoot));
  }
});

test('opt-in project Agents use an independent grant and exact native row selector', async t => {
  const terminal = terminalFixture();
  const native = terminalFixture();
  const snapshot = projectSnapshot();
  const task = {...snapshot.entries[2], state: 'running', epoch: '33333333-3333-4333-8333-333333333333'};
  snapshot.entries[2] = task;
  const app = await startBrowserWorkspace({project: {
    root: projectRoot, read: () => snapshot, open: terminal.open, openNative: native.open,
  }});
  t.after(() => app.close());
  const pair = await request(app, '/api/pair', {method: 'POST', json: {code: app.pairingCode}});
  assert.equal(pair.status, 204);
  const cookie = pair.headers['set-cookie'][0].split(';', 1)[0];
  const terminalGrant = pair.headers['x-aether-terminal-grant'];
  const nativeGrant = pair.headers['x-aether-native-grant'];
  assert.match(terminalGrant, /^[A-Za-z0-9_-]{43}$/);
  assert.match(nativeGrant, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(terminalGrant, nativeGrant);
  const terminalHeaders = {'X-Aether-Terminal-Grant': terminalGrant};
  const nativeHeaders = {'X-Aether-Native-Grant': nativeGrant};
  const both = {...terminalHeaders, ...nativeHeaders};
  const post = (path, json, headers) => request(app, path, {method: 'POST', cookie, headers, json});
  const nativeAttach = '/api/native/attach';
  const nativeOperation = '/api/native/operation';

  const withoutGrant = JSON.parse((await post(projectPath, {}, terminalHeaders)).body);
  assert.equal(withoutGrant.entries[2].selector, null);
  const reviewed = JSON.parse((await post(projectPath, {}, both)).body);
  const target = {review: reviewed.review, selector: reviewed.entries[2].selector};
  const terminalTarget = {...terminalSize, review: reviewed.review, selector: reviewed.entries[0].selector};
  assert.match(target.selector, /^[A-Za-z0-9_-]{43}$/);
  assert.equal((await post(nativeAttach, target, terminalHeaders)).status, 403);
  assert.equal((await post(nativeAttach, {...target, root: '/another'}, nativeHeaders)).status, 400);
  assert.equal((await post(nativeAttach, {review: withoutGrant.review, selector: target.selector}, nativeHeaders)).status, 409);
  assert.equal((await post(nativeAttach, {review: reviewed.review, selector: terminalTarget.selector}, nativeHeaders)).status, 409);
  assert.equal((await post(attachPath, {...terminalSize, ...target}, terminalHeaders)).status, 409);
  assert.deepEqual(native.calls.opens, []);
  assert.deepEqual(terminal.calls.opens, []);

  const attached = await post(nativeAttach, target, nativeHeaders);
  assert.equal(attached.status, 200);
  assert.deepEqual(native.calls.opens, [{target: {root: projectRoot, revision: snapshot.revision,
    conversation: task.conversation, epoch: task.epoch}}]);
  const view = JSON.parse(attached.body).view;
  assert.equal((await post(attachPath, terminalTarget, terminalHeaders)).status, 409);
  assert.equal((await post(projectPath, {}, terminalHeaders)).status, 409);
  assert.equal(native.calls.closes, 0);
  assert.equal((await post(nativeOperation, {view, sequence: 1, operation: 'approve'}, nativeHeaders)).status, 400);
  assert.equal((await post(nativeOperation, {view, sequence: 1, operation: 'detach'}, terminalHeaders)).status, 403);
  assert.equal((await post(nativeOperation, {view, sequence: 1, operation: 'detach'}, nativeHeaders)).status, 200);
  assert.equal((await post(attachPath, terminalTarget, terminalHeaders)).status, 200);
  assert.equal((await post(nativeAttach, target, nativeHeaders)).status, 409);
  assert.equal((await post('/api/logout', {}, both)).status, 204);
  assert.equal((await post(nativeAttach, target, nativeHeaders)).status, 401);
});

test('the terminal-only project mode leaves running Agents informational', async t => {
  const snapshot = projectSnapshot();
  snapshot.entries[2] = {...snapshot.entries[2], state: 'running', epoch: '33333333-3333-4333-8333-333333333333'};
  const app = await startBrowserWorkspace({project: {
    root: projectRoot, read: () => snapshot, open: terminalFixture().open,
  }});
  t.after(() => app.close());
  const paired = await request(app, '/api/pair', {method: 'POST', json: {code: app.pairingCode}});
  const cookie = paired.headers['set-cookie'][0].split(';', 1)[0];
  const headers = {'X-Aether-Terminal-Grant': paired.headers['x-aether-terminal-grant']};
  assert.equal(paired.headers['x-aether-native-grant'], undefined);
  const reviewed = await request(app, projectPath, {method: 'POST', cookie, headers, json: {}});
  assert.equal(reviewed.status, 200);
  assert.deepEqual(JSON.parse(reviewed.body).entries[2], {
    kind: 'task', state: 'running', title: '<Saved task>', directory: null, selector: null,
  });
  assert.equal((await request(app, '/api/native/attach', {method: 'POST', cookie, headers, json: {}})).status, 404);
  assert.equal((await request(app, '/browser-native.js')).status, 404);
});

test('terminal routes require an opted-in gateway, session, exact origin, and independent grant', async t => {
  const disabled = await fixture(t);
  const readOnly = await request(disabled, '/api/pair', {method: 'POST', json: {code: disabled.pairingCode}});
  assert.equal(readOnly.headers['x-aether-terminal-grant'], undefined);
  for (const path of [attachPath, operationPath]) {
    assert.equal((await request(disabled, path, {method: 'POST', json: terminalSize})).status, 404);
  }
  assert.equal((await request(disabled, '/browser-terminal.js')).status, 404);

  const terminal = terminalFixture();
  const app = await fixture(t, undefined, undefined, terminal.open);
  const {cookie, headers} = await pairTerminal(app);
  const post = options => request(app, attachPath, {method: 'POST', json: terminalSize, ...options});
  assert.equal((await post({headers})).status, 401);
  assert.equal((await post({cookie})).status, 403);
  assert.equal((await post({cookie, headers, origin: 'http://127.0.0.1:9'})).status, 403);
  assert.equal((await post({cookie, headers, json: {...terminalSize, epoch: 'another'}})).status, 400);
  assert.equal((await post({cookie, headers, json: {rows: 0, cols: 40}})).status, 400);
  assert.deepEqual(terminal.calls.opens, []);
  const result = await post({cookie, headers});
  assert.equal(result.status, 200);
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(JSON.parse(result.body).view));
  assert.deepEqual(JSON.parse(result.body).frame, terminalFrame);
  assert.deepEqual(terminal.calls.opens, [terminalSize]);
  assert.equal((await request(app, '/frames.js')).status, 200);
  assert.equal((await request(app, '/agent-workspace.js')).status, 404);
});

test('only the current view and next sequence can forward a bounded typed terminal operation', async t => {
  const terminal = terminalFixture();
  const app = await fixture(t, undefined, undefined, terminal.open);
  const auth = await pairTerminal(app);
  const post = (path, json) => request(app, path, {...auth, method: 'POST', json});
  const attached = await post(attachPath, terminalSize);
  assert.equal(attached.status, 200);
  const {view} = JSON.parse(attached.body);
  assert.equal((await post(attachPath, terminalSize)).status, 409);
  const operation = (sequence, fields) => post(operationPath, {view, sequence, ...fields});
  assert.equal((await operation(1, {operation: 'command', command: 'unknown'})).status, 400);
  assert.equal((await operation(1, {operation: 'text', text: '界'.repeat(1366)})).status, 400);
  assert.equal((await operation(1, {operation: 'text', text: 'ok', path: '/other'})).status, 400);
  assert.equal((await operation(2, {operation: 'text', text: 'early'})).status, 409);
  assert.equal((await operation(1, {operation: 'ack', revision: 1})).status, 200);
  assert.equal((await operation(2, {operation: 'text', text: 'typed'})).status, 200);
  assert.equal((await operation(2, {operation: 'text', text: 'typed'})).status, 409);
  assert.equal((await operation(3, {operation: 'resize', rows: 40, cols: 132})).status, 200);
  assert.equal((await operation(4, {operation: 'detach'})).status, 200);
  assert.equal((await operation(5, {operation: 'poll'})).status, 409);
  assert.deepEqual(terminal.calls.operations, [
    {operation: 'ack', revision: 1}, {operation: 'text', text: 'typed'},
    {operation: 'resize', rows: 40, cols: 132}, {operation: 'detach'},
  ]);
  assert.equal(terminal.calls.closes, 1);
  const reattached = await post(attachPath, terminalSize);
  assert.equal(reattached.status, 200);
  assert.ok(JSON.parse(reattached.body).view !== view);
  assert.equal((await operation(1, {operation: 'ack', revision: 1})).status, 409);
});

test('sign-out revokes a terminal while its first frame is still pending', async t => {
  let confirmOpened, confirmFrame;
  const opened = new Promise(resolve => { confirmOpened = resolve; });
  const ready = new Promise(resolve => { confirmFrame = resolve; });
  let closed = 0;
  const app = await fixture(t, undefined, undefined, () => {
    confirmOpened();
    return {ready, close() { closed++; }};
  });
  const auth = await pairTerminal(app);
  const pending = request(app, attachPath, {...auth, method: 'POST', json: terminalSize});
  await opened;
  const logout = await request(app, '/api/logout', {method: 'POST', cookie: auth.cookie});
  assert.equal(logout.status, 204);
  assert.equal(closed, 1);
  confirmFrame(terminalFrame);
  const denied = await pending;
  assert.equal(denied.status, 401);
  assert.ok(!Object.hasOwn(JSON.parse(denied.body), 'frame'));
});

const nativeAttach = '/api/native/attach';
const nativeOperation = '/api/native/operation';
const approvalId = 'd836eb43-a117-4f30-9563-62a1f34d1280';
const nativeEpoch = '358c2150-00cd-4221-8bf6-d59ca6bb4d6d';

function nativeTask() {
  return {runtime_epoch: nativeEpoch, revision: '9007199254740993', title: 'Private task', provider: 'Codex',
    status: 'Waiting for approval', project: 'fixture', branch: 'work', output: 'Fixture output', truncated: false,
    can_prompt: false, approvals: [{id: approvalId, kind: 'Command', summary: 'Synthetic approval'}],
    approvals_truncated: false};
}

function approvalReview() {
  return {id: approvalId, revision: nativeTask().revision, kind: 'Command',
    command: 'printf fixture-only', cwd: '/private/worktree', reason: 'Review the request',
    files: [], complete: true, digest: 'a'.repeat(64)};
}

test('native control has an independently paired mode, exact routes and no caller-selected task', async t => {
  await assert.rejects(startBrowserWorkspace({readWorkspace: catalog, openTerminal() {}, openNative() {}}),
    /Select one browser control mode/);
  const disabled = await fixture(t);
  assert.equal((await request(disabled, nativeAttach, {method: 'POST', json: {}})).status, 404);
  assert.equal((await request(disabled, '/browser-native.js')).status, 404);
  const opens = [];
  const app = await startBrowserWorkspace({readWorkspace: catalog, openNative(input) {
    opens.push(input);
    return {ready: Promise.resolve(nativeTask()), close() {}};
  }});
  t.after(() => app.close());
  const auth = await pairTerminal(app, 'X-Aether-Native-Grant');
  const attach = override => request(app, nativeAttach, {method: 'POST', json: {}, ...auth, ...override});
  assert.equal((await attach({cookie: undefined})).status, 401);
  assert.equal((await attach({headers: {'X-Aether-Terminal-Grant': Object.values(auth.headers)[0]}})).status, 403);
  assert.equal((await attach({origin: 'http://127.0.0.1:25'})).status, 403);
  assert.equal((await attach({json: {runtime_epoch: nativeEpoch}})).status, 400);
  assert.equal((await request(app, attachPath, {method: 'POST', json: terminalSize, ...auth})).status, 404);
  assert.equal((await request(app, '/browser-native.js')).status, 200);
  assert.equal((await request(app, '/frames.js')).status, 404);
  assert.deepEqual(opens, []);
  const result = await attach();
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(result.body).task, nativeTask());
  assert.deepEqual(opens, [{}]);
});

test('native requests preserve exact review revisions and consent and fence duplicate or stale actions', async t => {
  let current = nativeTask();
  const sent = [];
  let closed = 0;
  const app = await startBrowserWorkspace({readWorkspace: catalog, openNative() {
    return {ready: Promise.resolve(current), async operate(op) {
      sent.push(op);
      if (op.revision && op.revision !== current.revision) throw Error('Host revision stale');
      if (op.operation === 'decline') {
        current = {...current, revision: '9007199254740994', can_prompt: true, approvals: []};
      }
      if (op.operation === 'follow_up') current = {...current, revision: '9007199254740995', can_prompt: false};
      return {kind: 'snapshot', task: current};
    }, close() { closed++; }};
  }});
  t.after(() => app.close());
  const auth = await pairTerminal(app, 'X-Aether-Native-Grant');
  const post = (path, json) => request(app, path, {method: 'POST', json, ...auth});
  const attached = await post(nativeAttach, {});
  assert.equal(attached.status, 200);
  let {view} = JSON.parse(attached.body);
  const operation = (sequence, body) => post(nativeOperation, {view, sequence, ...body});
  const first = {operation: 'decline', approval_id: approvalId, revision: current.revision};
  assert.equal((await operation(1, {...first, operation: 'approve'})).status, 400);
  assert.equal((await operation(1, {...first, revision: 9007199254740992})).status, 400);
  assert.equal((await operation(1, {...first, revision: '18446744073709551616'})).status, 400);
  assert.equal((await operation(1, {...first, control: 'caller value'})).status, 400);
  assert.equal((await operation(2, first)).status, 409);
  assert.deepEqual(sent, []);
  const declined = await operation(1, first);
  assert.equal(declined.status, 200);
  assert.deepEqual(JSON.parse(declined.body).task.approvals, []);
  assert.equal((await operation(1, first)).status, 409);
  const followUp = {operation: 'follow_up', text: 'Continue fixture', revision: current.revision, consent: true};
  assert.equal((await operation(2, {...followUp, consent: false})).status, 400);
  assert.equal((await operation(2, {...followUp, text: '界'.repeat(5462)})).status, 400);
  assert.equal((await operation(2, {...followUp, revision: first.revision})).status, 409);
  assert.equal(closed, 1);
  assert.equal((await operation(3, followUp)).status, 409);
  const reattached = await post(nativeAttach, {});
  assert.equal(reattached.status, 200);
  ({view} = JSON.parse(reattached.body));
  assert.equal((await operation(1, followUp)).status, 200);
  assert.deepEqual(sent, [first, {...followUp, revision: first.revision}, followUp]);
});

test('approval detail is read through the current native grant and view without authorizing a decision', async t => {
  const sent = [];
  const task = nativeTask();
  const app = await startBrowserWorkspace({readWorkspace: catalog, openNative() {
    return {ready: Promise.resolve(task), async operate(op) {
      sent.push(op);
      if (op.revision !== task.revision || op.approval_id !== approvalId) return {kind: 'snapshot', task};
      return {kind: 'approval_review', approval: approvalReview()};
    }, close() {}};
  }});
  t.after(() => app.close());
  const auth = await pairTerminal(app, 'X-Aether-Native-Grant');
  const attached = await request(app, nativeAttach, {method: 'POST', json: {}, ...auth});
  assert.equal(attached.status, 200);
  const {view} = JSON.parse(attached.body);
  const review = {operation: 'review_approval', revision: task.revision, approval_id: approvalId};
  const post = (sequence, op, options = {}) =>
    request(app, nativeOperation, {method: 'POST', json: {view, sequence, ...op}, ...auth, ...options});
  assert.equal((await post(1, review, {headers: {}})).status, 403);
  assert.equal((await post(1, {...review, consent: true})).status, 400);
  assert.deepEqual(sent, []);
  const result = await post(1, review);
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(result.body), {kind: 'approval_review', approval: approvalReview()});
  assert.equal((await post(1, review)).status, 409);
  assert.equal((await post(2, {...review, operation: 'approve'})).status, 400);
  const stale = await post(2, {...review, revision: '9'});
  assert.equal(stale.status, 200);
  assert.deepEqual(JSON.parse(stale.body), {kind: 'snapshot', task});
  assert.deepEqual(sent, [review, {...review, revision: '9'}]);
});

test('native pipe admits only the configured epoch and exact projection and rejects backward revisions', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'browser-native-contract-'));
  t.after(() => rm(stateDir, {recursive: true, force: true}));
  const schema = 'jterm-workspace-native/v1';
  const responses = [
    {name: 'foreign epoch', first: {...nativeTask(), runtime_epoch: approvalId}},
    {name: 'unprojected private field', first: {...nativeTask(), control: 'synthetic lease'}},
    {name: 'backward revision', first: nativeTask(), next: {...nativeTask(), revision: '7'}},
  ];
  for (let index = 0; index < responses.length; index++) {
    const entry = responses[index];
    await t.test(entry.name, async testCase => {
      const binary = join(stateDir, `fixture-${index}`);
      const initial = JSON.stringify({schema, kind: 'attached', task: entry.first});
      await writeFile(binary, `#!${process.execPath}\nconst assert = require('node:assert/strict');
assert.deepEqual(process.argv.slice(2), ${JSON.stringify(['--jterm-browser-native', stateDir, nativeEpoch])});
console.log(${JSON.stringify(initial)});
require('node:readline').createInterface({input: process.stdin}).on('line', line => {
  const input = JSON.parse(line);
  assert.deepEqual(input, {request_id: 1, operation: 'poll'});
  console.log(JSON.stringify({schema: ${JSON.stringify(schema)}, request_id: 1,
    result: {kind: 'snapshot', task: ${JSON.stringify(entry.next ?? null)}}}));
});\n`, {mode: 0o700});
      const relay = openBrowserNative({binary, stateDir, epoch: nativeEpoch, env: {LANG: 'C.UTF-8'}});
      testCase.after(() => relay.close());
      if (!entry.next) {
        await assert.rejects(relay.ready, {status: 409});
        return;
      }
      assert.deepEqual(await relay.ready, entry.first);
      await assert.rejects(relay.operate({operation: 'poll'}), {status: 409});
    });
  }
});

test('native pipe fences approval review receipts by the exact ID, revision and display bounds', async t => {
  const stateDir = await mkdtemp(join(tmpdir(), 'browser-approval-review-contract-'));
  t.after(() => rm(stateDir, {recursive: true, force: true}));
  const schema = 'jterm-workspace-native/v1';
  const review = {operation: 'review_approval', revision: nativeTask().revision, approval_id: approvalId};
  const cases = [
    {name: 'valid review', approval: approvalReview(), valid: true},
    {name: 'foreign approval', approval: {...approvalReview(), id: nativeEpoch}},
    {name: 'stale revision', approval: {...approvalReview(), revision: '9'}},
    {name: 'oversized command', approval: {...approvalReview(), command: 'x'.repeat(8193)}},
    {name: 'digest on partial details', approval: {...approvalReview(), complete: false}},
    {name: 'private provider authority field', approval: {...approvalReview(), rpc_id: 'fixture'}},
  ];
  for (const [index, item] of cases.entries()) {
    await t.test(item.name, async st => {
      const binary = join(stateDir, `fixture-${index}`);
      await writeFile(binary, `#!${process.execPath}\nconst assert = require('node:assert/strict');
console.log(${JSON.stringify(JSON.stringify({schema, kind: 'attached', task: nativeTask()}))});
require('node:readline').createInterface({input: process.stdin}).on('line', line => {
  assert.deepEqual(JSON.parse(line), ${JSON.stringify({request_id: 1, ...review})});
  console.log(${JSON.stringify(JSON.stringify({schema, request_id: 1,
    result: {kind: 'approval_review', approval: item.approval}}))});
});\n`, {mode: 0o700});
      const relay = openBrowserNative({binary, stateDir, epoch: nativeEpoch, env: {LANG: 'C.UTF-8'}});
      st.after(() => relay.close());
      await relay.ready;
      if (item.valid) {
        assert.deepEqual(await relay.operate(review), {kind: 'approval_review', approval: item.approval});
      } else {
        await assert.rejects(relay.operate(review), {status: 409});
      }
    });
  }
});

test('pairing accepts the last live millisecond and rejects the ten-minute boundary', async t => {
  for (const [elapsed, expected] of [[10 * MINUTE - 1, 204], [10 * MINUTE, 409]]) {
    await t.test(String(elapsed), async st => {
      let now = 1000;
      const app = await fixture(st, undefined, () => now);
      now += elapsed;
      const response = await request(app, '/api/pair', {method: 'POST', json: {code: app.pairingCode}});
      assert.equal(response.status, expected);
      privateResponse(response, app.pairingCode);
    });
  }
});

test('sessions expire at one hour and ambiguous or altered cookies cannot authenticate', async t => {
  let now = 1000;
  const app = await fixture(t, undefined, () => now);
  const cookie = await pair(app);
  assert.equal((await request(app, '/api/workspace', {cookie: cookie + 'x'})).status, 401);
  assert.equal((await request(app, '/api/workspace', {cookie: cookie + '; ' + cookie})).status, 401);
  now += 60 * MINUTE - 1;
  assert.equal((await request(app, '/api/workspace', {cookie})).status, 200);
  now++;
  assert.equal((await request(app, '/api/workspace', {cookie})).status, 401);
});

test('Host and Origin checks apply to assets, pairing and authenticated reads', async t => {
  const app = await fixture(t);
  const authority = new URL(app.origin).host;
  const port = new URL(app.origin).port;
  for (const host of [`localhost:${port}`, '127.0.0.1', `127.0.0.1:${Number(port) + 1}`,
    `${authority}.example`, `${authority},evil.example`]) {
    for (const [path, method] of [['/', 'GET'], ['/api/pair', 'POST']]) {
      const response = await request(app, path, {method, headers: {Host: host}, json: method === 'POST' ? {code: app.pairingCode} : undefined});
      assert.equal(response.status, 421);
      privateResponse(response, app.pairingCode);
    }
  }
  for (const origin of [null, 'null', 'http://evil.example', app.origin + '/', `http://localhost:${port}`]) {
    const response = await request(app, '/api/pair', {method: 'POST', origin, json: {code: app.pairingCode}});
    assert.equal(response.status, 403);
    privateResponse(response, app.pairingCode);
  }
  const cookie = await pair(app);
  for (const [path, method] of [['/api/workspace', 'GET'], ['/api/logout', 'POST']]) {
    const response = await request(app, path, {method, cookie, origin: 'http://evil.example'});
    assert.equal(response.status, 403);
    privateResponse(response, app.pairingCode);
  }
  assert.equal((await request(app, '/api/workspace', {cookie, origin: app.origin})).status, 200);
});

test('pairing rejects invalid fields, JSON, encoding and media types without consuming the code', async t => {
  const app = await fixture(t);
  const invalid = ['{', 'null', '[]', '"code"', '{}', '{"code":null}', '{"code":7}',
    JSON.stringify({code: app.pairingCode, action: 'NativeLaunch'}), Buffer.from([0xff])];
  for (const body of invalid) {
    const response = await request(app, '/api/pair', {method: 'POST', body,
      headers: {'Content-Type': 'application/json'}});
    assert.equal(response.status, 400);
    privateResponse(response, app.pairingCode);
  }
  for (const type of [undefined, 'text/plain', 'application/x-www-form-urlencoded']) {
    const response = await request(app, '/api/pair', {method: 'POST', body: JSON.stringify({code: app.pairingCode}),
      headers: type ? {'Content-Type': type} : {}});
    assert.equal(response.status, 415);
    privateResponse(response, app.pairingCode);
  }
  const accepted = await request(app, '/api/pair', {method: 'POST', json: {code: app.pairingCode},
    headers: {'Content-Type': 'application/json; charset=utf-8'}});
  assert.equal(accepted.status, 204);
});

test('pairing body limit is measured in raw bytes at 1024, including chunked input', async t => {
  await t.test('exact boundary', async st => {
    const app = await fixture(st);
    const json = JSON.stringify({code: app.pairingCode});
    const body = json + ' '.repeat(1024 - Buffer.byteLength(json));
    assert.equal((await request(app, '/api/pair', {method: 'POST', body,
      headers: {'Content-Type': 'application/json'}})).status, 204);
  });
  for (const chunked of [false, true]) {
    await t.test(chunked ? 'chunked overflow' : 'declared overflow', async st => {
      const app = await fixture(st);
      const body = Buffer.from('é'.repeat(513));
      const headers = {'Content-Type': 'application/json'};
      if (chunked) headers['Transfer-Encoding'] = 'chunked';
      const response = await request(app, '/api/pair', {method: 'POST', body,
        headers});
      assert.equal(response.status, 413);
      privateResponse(response, app.pairingCode);
    });
  }
});

test('no HTTP route forwards raw actions or body/query arguments to the backend', async t => {
  const calls = [];
  const app = await fixture(t, (...args) => { calls.push(args); return catalog(); });
  const cookie = await pair(app);
  for (const path of ['/api/workspace', '/api/actions', '/api/workspace/start', '/api/terminal']) {
    const response = await request(app, path, {method: 'POST', cookie,
      json: {action: 'NativeLaunch', command: 'PRIVATE_RAW_COMMAND', task_id: 'anything'}});
    assert.ok([404, 405].includes(response.status), 'action routes must not exist');
    assert.ok(!response.body.includes('PRIVATE_RAW_COMMAND'));
  }
  assert.equal(calls.length, 0);
  assert.equal((await request(app, '/api/workspace', {cookie})).status, 200);
  assert.deepEqual(calls, [[]]);
});

test('typed projection accepts its exact UTF-8, row-count and integer boundaries', async t => {
  const bounded = {schema: SCHEMA, has_more: true, rows: Array.from({length: 50}, () => ({
    title: 'é'.repeat(128), kind: 'é'.repeat(8), provider: 'é'.repeat(32),
    state: 'é'.repeat(32), updated_at_ms: Number.MAX_SAFE_INTEGER}))};
  const app = await fixture(t, () => bounded);
  const cookie = await pair(app);
  const response = await request(app, '/api/workspace', {cookie});
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), bounded);
  privateResponse(response, app.pairingCode);
});

test('invalid backend projections fail closed without exposing rejected data', async t => {
  const invalid = [null, [], {}, {...catalog(), schema: 'unknown'}, {...catalog(), has_more: 1},
    {...catalog(), rows: Array.from({length: 51}, row)}, {...catalog(), extra: 'PRIVATE_BACKEND_DATA'},
    {...catalog(), rows: [null]}, {...catalog(), rows: [{...row(), raw_command: 'PRIVATE_BACKEND_DATA'}]},
    ...['title', 'kind', 'provider', 'state'].flatMap(key => [
      {...catalog(), rows: [{...row(), [key]: null}]},
      {...catalog(), rows: [{...row(), [key]: 'é'.repeat(({title: 256, kind: 16, provider: 64, state: 64}[key] / 2) + 1)}]},
    ]),
    ...[-1, 0.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN, '1'].map(updated_at_ms => (
      {...catalog(), rows: [{...row(), updated_at_ms}]})),
    {...catalog(), rows: [{title: 'missing provider', kind: 'native', state: 'ready', updated_at_ms: 0}]},
  ];
  let value;
  const app = await fixture(t, () => value);
  const cookie = await pair(app);
  for (value of invalid) {
    const response = await request(app, '/api/workspace', {cookie});
    assert.equal(response.status, 503);
    assert.ok(!response.body.includes('PRIVATE_BACKEND_DATA'));
    privateResponse(response, app.pairingCode);
  }
  value = {schema: SCHEMA, rows: [{...row(), provider: '', updated_at_ms: 0}], has_more: false};
  assert.equal((await request(app, '/api/workspace', {cookie})).status, 200);
});

test('backend errors are generic and a later successful read still works', async t => {
  let fail = true;
  const app = await fixture(t, () => {
    if (fail) throw new Error('PRIVATE_BACKEND_EXCEPTION');
    return catalog();
  });
  const cookie = await pair(app);
  const denied = await request(app, '/api/workspace', {cookie});
  assert.equal(denied.status, 503);
  assert.ok(!denied.body.includes('PRIVATE_BACKEND_EXCEPTION'));
  fail = false;
  assert.equal((await request(app, '/api/workspace', {cookie})).status, 200);
});

test('logout or expiry during a pending read prevents late projection disclosure', async t => {
  for (const revoke of ['logout', 'expiry']) {
    await t.test(revoke, async st => {
      let now = 1000;
      let finish;
      let entered;
      const started = new Promise(resolve => { entered = resolve; });
      const app = await fixture(st, () => { entered(); return new Promise(resolve => { finish = resolve; }); }, () => now);
      const cookie = await pair(app);
      const pending = request(app, '/api/workspace', {cookie});
      await started;
      if (revoke === 'logout') assert.equal((await request(app, '/api/logout', {method: 'POST', cookie})).status, 204);
      else now += 60 * MINUTE;
      finish({...catalog(), rows: [{...row(), title: 'PRIVATE_LATE_PROJECTION'}]});
      const response = await pending;
      assert.equal(response.status, 401);
      assert.ok(!response.body.includes('PRIVATE_LATE_PROJECTION'));
    });
  }
});

test('actual HTTP page and assets wire the authenticated projection without publishing secrets', async t => {
  const actual = {schema: SCHEMA, rows: [{...row(), title: '<img src=x onerror=alert(1)>'}], has_more: false};
  const app = await fixture(t, () => actual);
  const page = await request(app, '/');
  assert.equal(page.status, 200);
  assert.ok(page.headers['content-type'].startsWith('text/html'));
  assert.ok(page.body.includes('/workspace.css') && page.body.includes('/workspace.js'));
  assert.ok(!page.body.includes(actual.rows[0].title), 'unauthenticated HTML must not embed Workspace data');
  for (const path of ['/workspace.css', '/workspace.js']) {
    const response = await request(app, path);
    assert.equal(response.status, 200);
    assert.ok(response.body.length > 0);
    privateResponse(response, app.pairingCode);
    if (path.endsWith('.js')) for (const endpoint of ['/api/pair', '/api/workspace', '/api/logout']) {
      assert.ok(response.body.includes(endpoint), 'served UI module must target the actual local API');
    }
  }
  privateResponse(page, app.pairingCode);
  const cookie = await pair(app);
  const response = await request(app, '/api/workspace', {cookie});
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body), actual);
  for (const path of ['/scripts/serve-browser-workspace.mjs', '/../../package.json', '/api/workspace?command=StartTask']) {
    assert.equal((await request(app, path, {cookie})).status, 404);
  }
});
