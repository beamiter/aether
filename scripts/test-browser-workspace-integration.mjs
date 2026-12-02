#!/usr/bin/env node
// End-to-end smoke for a private Workspace host, HTTP gateway and browser.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, readdir, rm, stat} from 'node:fs/promises';
import {createConnection} from 'node:net';
import {tmpdir} from 'node:os';
import {isAbsolute, join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';

const {values} = parseArgs({options: {
  sessiond: {type: 'string'}, chrome: {type: 'string', default: '/usr/bin/google-chrome'},
  'long-state': {type: 'boolean'},
}});
assert(values.sessiond && isAbsolute(values.sessiond) && isAbsolute(values.chrome),
  'Pass absolute paths to --sessiond and, optionally, --chrome.');

const root = await mkdtemp(join(tmpdir(), 'aether-browser-'));
const state = join(root, values['long-state'] ? 'workspace-state-directory-'.repeat(3) : 'workspace');
const title = 'Browser smoke <b>literal text</b>';
const children = [];

function launch(program, args, options = {}) {
  const child = spawn(program, args, options);
  child.on('error', () => {}); // The readiness checks below report a missing child.
  children.push(child);
  return child;
}

async function until(check, label) {
  const deadline = performance.now() + 12_000;
  while (performance.now() < deadline) {
    const value = await check();
    if (value) return value;
    await delay(50);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function stop(child) {
  if (!child.pid || child.exitCode !== null || child.signalCode !== null) return;
  const exit = once(child, 'exit');
  child.kill('SIGTERM');
  await Promise.race([exit, delay(1500, undefined, {ref: false})]);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
    await exit;
  }
}

function seedCatalog(path) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    socket.setEncoding('utf8');
    socket.setTimeout(3000, () => socket.destroy(new Error('Fixture Workspace did not answer.')));
    socket.once('error', reject);
    socket.once('end', () => reject(new Error('Fixture Workspace closed before replying.')));
    socket.once('connect', () => socket.write(JSON.stringify({
      Command: {version: 2, command: {CreateChat: {title}}},
    }) + '\n'));
    let buffer = '';
    socket.on('data', chunk => {
      buffer += chunk;
      const boundary = buffer.indexOf('\n');
      if (boundary === -1) return;
      socket.destroy();
      try {
        assert(JSON.parse(buffer.slice(0, boundary)).Reply.Ok.Chat, 'Fixture catalog write failed.');
        resolve();
      } catch (error) {
        reject(error);
      }
    });
  });
}

function browserPipe(chrome) {
  const pending = new Map();
  let input = '';
  let sequence = 0;
  chrome.stdio[4].setEncoding('utf8');
  chrome.stdio[4].on('data', chunk => {
    input += chunk;
    const messages = input.split('\0');
    input = messages.pop();
    for (const frame of messages) {
      const message = JSON.parse(frame);
      pending.get(message.id)?.(message);
    }
  });
  chrome.stdio[3].on('error', () => {});
  return (method, params = {}, sessionId) => new Promise((resolve, reject) => {
    const id = ++sequence;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Browser did not answer ${method}.`));
    }, 8000);
    pending.set(id, message => {
      clearTimeout(timer);
      pending.delete(id);
      if (message.error) reject(new Error(`Browser rejected ${method}.`));
      else resolve(message.result);
    });
    chrome.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0');
  });
}

try {
  const runtime = join(root, 'runtime');
  const hostTemp = join(root, 'host-tmp');
  await mkdir(runtime, {mode: 0o700});
  await mkdir(hostTemp, {mode: 0o700});
  const env = {HOME: root, XDG_RUNTIME_DIR: runtime, XDG_STATE_HOME: root,
    JTERM_WORKSPACE_STATE_DIR: state, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TMPDIR: hostTemp};
  launch(values.sessiond, ['--jterm-session-host'], {env, stdio: 'ignore'});
  const socket = await until(async () => {
    let dir = join(state, 'run');
    if (Buffer.byteLength(state) >= 70) {
      const entry = (await readdir(hostTemp, {withFileTypes: true}))
        .find(candidate => candidate.isDirectory() && candidate.name.startsWith('jterm-session-'));
      if (!entry) return null;
      dir = join(hostTemp, entry.name);
    }
    const path = join(dir, 'host.sock');
    return (await stat(path).catch(() => null))?.isSocket() ? path : null;
  }, 'the private Workspace host');
  await seedCatalog(socket);

  const gateway = launch(process.execPath, [fileURLToPath(new URL('./serve-browser-workspace.mjs', import.meta.url)),
    '--sessiond', values.sessiond, '--state-dir', state], {env, stdio: ['ignore', 'pipe', 'ignore']});
  let startup = '';
  gateway.stdout.on('data', chunk => { startup += chunk.toString('utf8'); });
  const [origin, code] = await until(() => {
    const url = /^Workspace URL: (http:\/\/127\.0\.0\.1:\d+\/)$/m.exec(startup);
    const pair = /^One-time pairing code: ([A-Za-z0-9_-]{32})$/m.exec(startup);
    return url && pair && [url[1], pair[1]];
  }, 'the private browser gateway');
  startup = '';

  const chrome = launch(values.chrome, ['--headless=new', '--remote-debugging-pipe',
    `--user-data-dir=${join(root, 'browser')}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'],
  {env, stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe']});
  const send = browserPipe(chrome);
  const {targetId} = await send('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await send('Target.attachToTarget', {targetId, flatten: true});
  await send('Emulation.setDeviceMetricsOverride', {
    width: 390, height: 844, deviceScaleFactor: 1, mobile: true,
  }, sessionId);
  const evaluate = async expression => {
    const result = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true}, sessionId);
    assert(!result.exceptionDetails, 'The test page failed to execute.');
    return result.result.value;
  };
  await send('Page.navigate', {url: origin}, sessionId);
  await until(() => evaluate(`document.querySelector('#pair-panel')?.hidden === false`), 'the browser pairing form');
  await evaluate(`document.querySelector('#pair-code').value = ${JSON.stringify(code)};
    document.querySelector('#pair-form').requestSubmit()`);
  const catalogReady = `document.querySelector('#catalog-rows')?.textContent.includes(${JSON.stringify(title)}) === true`;
  await until(() => evaluate(catalogReady), 'a real Workspace row in the browser');
  assert(await evaluate(`document.querySelector('#catalog-rows b') === null &&
    document.querySelector('#pair-code').value === '' && !document.cookie.includes('aether_workspace')`));
  assert(await evaluate(`document.documentElement.clientWidth === 390 &&
    document.documentElement.scrollWidth === document.documentElement.clientWidth`),
  'The catalog should stay within the narrow viewport.');
  await send('Page.reload', {}, sessionId);
  await until(() => evaluate(catalogReady), 'the catalog after a same-origin reload');
  await evaluate(`document.querySelector('#logout').click()`);
  await until(() => evaluate(`document.querySelector('#pair-panel')?.hidden === false &&
    document.querySelector('#catalog-rows').children.length === 0`), 'catalog removal after sign-out');
  assert.equal(await evaluate(`fetch('/api/workspace').then(response => response.status)`), 401);
  console.log(JSON.stringify({passed: true, real_workspace_host: true, real_headless_browser: true,
    paired_catalog: true, mobile_viewport_width: 390, session_survived_reload: true,
    sign_out_cleared_catalog: true, signed_out_reads_rejected: true, loopback_only: true,
    workspace_socket_in_custom_tmpdir: Buffer.byteLength(state) >= 70}));
} finally {
  for (const child of children.reverse()) await stop(child);
  await rm(root, {recursive: true, force: true});
}
