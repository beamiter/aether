#!/usr/bin/env node
// Local browser entry for the existing Workspace host.
import {execFile} from 'node:child_process';
import {randomBytes, timingSafeEqual} from 'node:crypto';
import {constants} from 'node:fs';
import {access, readFile, realpath, stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {parseArgs, promisify} from 'node:util';
import {browserTerminal, openBrowserTerminal} from './browser-workspace-terminal.mjs';
import {browserNative, openBrowserNative} from './browser-workspace-native.mjs';
import {browserEva, openBrowserEva} from './browser-workspace-eva.mjs';
import {browserProject, isMissionId} from './browser-workspace-project.mjs';
import {exactKeys, RelayRequestError} from './browser-workspace-relay.mjs';

const COOKIE = 'aether_workspace';
const PAIRING_MS = 10 * 60 * 1000;
const SESSION_MS = 60 * 60 * 1000;
const BODY_LIMIT = 1024;
const TERMINAL_BODY_LIMIT = 32 * 1024;
const NATIVE_BODY_LIMIT = 128 * 1024;
const SCHEMA = 'jterm-workspace-browser/v1';
const JS = 'text/javascript; charset=utf-8';
const EPOCH = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const ASSETS = [
  ['/', 'browser-workspace/index.html', 'text/html; charset=utf-8'],
  ['/workspace.css', 'browser-workspace/workspace.css', 'text/css; charset=utf-8'],
  ['/workspace.js', 'browser-workspace/workspace.js', JS],
];
const TERMINAL_ASSETS = [
  ['/browser-terminal.js', 'browser-workspace/browser-terminal.js', JS],
  ...['frames.js', 'channel-rows.js', 'cell-colors.js', 'raster-canvas-cache.js', 'frames-v4.js',
    'palette-raster.js', 'truecolor-raster.js', 'raster-bands.js', 'ime.js']
    .map(name => [`/${name}`, name, JS]),
];
const NATIVE_ASSETS = [['/browser-native.js', 'browser-workspace/browser-native.js', JS]];
const HEADERS = {
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

function checkedCatalog(value) {
  if (!exactKeys(value, ['schema', 'rows', 'has_more']) || value.schema !== SCHEMA ||
      typeof value.has_more !== 'boolean' || !Array.isArray(value.rows) || value.rows.length > 50) {
    throw new Error('Invalid Workspace catalog');
  }
  const limits = {title: 256, kind: 16, provider: 64, state: 64};
  for (const row of value.rows) {
    if (!exactKeys(row, ['title', 'kind', 'provider', 'state', 'updated_at_ms']) ||
        !Number.isSafeInteger(row.updated_at_ms) || row.updated_at_ms < 0 ||
        Object.entries(limits).some(([key, limit]) => typeof row[key] !== 'string' || Buffer.byteLength(row[key]) > limit)) {
      throw new Error('Invalid Workspace row');
    }
  }
  return value;
}

function equalToken(value, expected) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value) || value.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(value, 'ascii'), Buffer.from(expected, 'ascii'));
}

function sessionCookie(request) {
  const values = (request.headers.cookie ?? '').split(';').map(value => value.trim())
    .filter(value => value.startsWith(`${COOKIE}=`));
  return values.length === 1 ? values[0].slice(COOKIE.length + 1) : undefined;
}

function cookie(value, seconds) {
  return `${COOKIE}=${value}; Path=/api/; Max-Age=${seconds}; HttpOnly; SameSite=Strict`;
}

function reply(response, status, headers = {}, body = undefined) {
  response.writeHead(status, {...HEADERS, ...headers});
  response.end(body);
}

function error(response, status, message, close = false) {
  const headers = {'Content-Type': 'application/json; charset=utf-8'};
  if (close) headers.Connection = 'close';
  reply(response, status, headers, JSON.stringify({error: message}));
}

async function jsonInput(request, limit, subject) {
  const type = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (type !== 'application/json') return {status: 415, message: 'Use JSON for this request.'};
  if (Number(request.headers['content-length']) > limit) return {status: 413, message: `${subject} request too large.`};
  const chunks = [];
  let size = 0;
  for await (const chunk of request.iterator({destroyOnReturn: false})) {
    size += chunk.length;
    if (size > limit) return {status: 413, message: `${subject} request too large.`};
    chunks.push(chunk);
  }
  try {
    return {value: JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)))};
  } catch {
    // Malformed request text shares the same public response as invalid fields.
  }
  return {status: 400, message: `Invalid ${subject.toLowerCase()} request.`};
}

export async function startBrowserWorkspace({readWorkspace, openTerminal, openNative, openEva, project, port = 0, now = () => performance.now()}) {
  if (!project && typeof readWorkspace !== 'function') throw new TypeError('A Workspace reader is required.');
  if (openTerminal !== undefined && typeof openTerminal !== 'function') throw new TypeError('Invalid terminal opener.');
  if (openNative !== undefined && typeof openNative !== 'function') throw new TypeError('Invalid native task opener.');
  const configuredMissionId = project?.missionId;
  const missionMode = configuredMissionId !== undefined;
  if (project && ((missionMode
      ? !isMissionId(project.missionId) || project.root !== undefined
      : typeof project.root !== 'string' || !isAbsolute(project.root) || project.root === '/') ||
      typeof project.read !== 'function' || typeof project.open !== 'function' ||
      (project.openNative !== undefined && typeof project.openNative !== 'function'))) {
    throw new TypeError('Invalid browser project configuration.');
  }
  if (openEva !== undefined && (typeof openEva !== 'function' || !missionMode)) {
    throw new TypeError('Eva requires a configured saved Mission and an opener.');
  }
  if ([project, openTerminal, openNative].filter(Boolean).length > 1) throw new TypeError('Select one browser control mode.');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new RangeError('Invalid loopback port.');

  const projectService = project ? browserProject(project) : null;
  const terminalAccess = project || openTerminal ? {
    service: projectService?.terminal ?? browserTerminal(openTerminal),
    prefix: '/api/terminal', grant: 'X-Aether-Terminal-Grant',
    assets: TERMINAL_ASSETS, cap: TERMINAL_BODY_LIMIT, subject: 'Terminal',
  } : null;
  const nativeAccess = projectService?.native || openNative ? {
    service: projectService?.native ?? browserNative(openNative),
    prefix: '/api/native', grant: 'X-Aether-Native-Grant',
    assets: NATIVE_ASSETS, cap: NATIVE_BODY_LIMIT, subject: 'Native task',
  } : null;
  const evaAccess = openEva ? {
    service: browserEva(() => openEva({missionId: configuredMissionId})),
    prefix: '/api/eva', grant: 'X-Aether-Eva-Grant',
    assets: [['/browser-eva.js', 'browser-workspace/browser-eva.js', JS]], cap: 16 * 1024, subject: 'Eva',
  } : null;
  const accessModes = [terminalAccess, nativeAccess, evaAccess].filter(Boolean);
  const files = [...ASSETS, ...accessModes.flatMap(access => access.assets)];
  if (project) files.push(['/browser-project.js', 'browser-workspace/browser-project.js', JS]);
  const assets = new Map(await Promise.all(files.map(async ([route, name, type]) => [route, {
    type, content: await readFile(new URL(`../web/${name}`, import.meta.url)),
  }])));
  const pairingCode = randomBytes(24).toString('base64url');
  const pairingExpires = now() + PAIRING_MS;
  let pairingUsed = false;
  let session = null;
  let sessionTimer;
  let reading = false;
  let authority;
  let origin;

  function revokeSession() {
    clearTimeout(sessionTimer);
    session = null;
    if (projectService) {
      projectService.revoke();
      evaAccess?.service.revoke();
    } else for (const access of accessModes) access.service.revoke();
  }

  function authenticated(request) {
    if (session && now() >= session.expires) revokeSession();
    return session !== null && equalToken(sessionCookie(request), session.token);
  }

  function hasGrant(request, access) {
    const expected = session?.grants[access.grant];
    return typeof expected === 'string' && equalToken(request.headers[access.grant.toLowerCase()], expected);
  }

  async function controlRequest(request, response, access, action) {
    if (!authenticated(request)) return error(response, 401, 'Pair this browser to view Workspace.', true);
    if (!hasGrant(request, access)) {
      return error(response, 403, `This page is missing the paired ${access.subject.toLowerCase()} grant.`, true);
    }
    const controller = new AbortController();
    const disconnect = () => controller.abort();
    response.once('close', disconnect);
    try {
      const input = await jsonInput(request, access.cap, access.subject);
      if (input.status) return error(response, input.status, input.message, true);
      if (!authenticated(request)) return error(response, 401, 'Pair this browser to view Workspace.', true);
      if (response.destroyed) return;
      const result = action === 'review'
        ? await projectService.review(input.value, controller.signal, !!nativeAccess && hasGrant(request, nativeAccess))
        : await access.service[action](input.value, controller.signal);
      if (!authenticated(request)) return error(response, 401, 'Pair this browser to view Workspace.');
      if (!response.destroyed) reply(response, 200, {'Content-Type': 'application/json; charset=utf-8'}, JSON.stringify(result));
    } catch (failure) {
      if (response.destroyed) return;
      if (!authenticated(request)) return error(response, 401, 'Pair this browser to view Workspace.');
      if (failure instanceof RelayRequestError) return error(response, failure.status, failure.message);
      throw failure;
    } finally {
      response.removeListener('close', disconnect);
    }
  }

  async function handle(request, response) {
    if (request.headers.host !== authority) return error(response, 421, 'Use the printed loopback address.', true);
    const method = request.method;
    const route = request.url;
    const requestOrigin = request.headers.origin;
    if ((method === 'POST' || requestOrigin !== undefined) && requestOrigin !== origin) {
      return error(response, 403, 'The request must come from this Workspace page.', true);
    }

    const asset = assets.get(route);
    if (method === 'GET' && asset) return reply(response, 200, {'Content-Type': asset.type}, asset.content);

    if (project && route === '/api/terminal/project') {
      if (method !== 'POST') return error(response, 405, 'Unsupported request method.', true);
      return controlRequest(request, response, terminalAccess, 'review');
    }
    const access = accessModes.find(mode => [`${mode.prefix}/attach`, `${mode.prefix}/operation`, ...(mode === evaAccess ? [`${mode.prefix}/resume`] : [])].includes(route));
    if (access) {
      if (method !== 'POST') return error(response, 405, 'Unsupported request method.', true);
      return controlRequest(request, response, access, route.endsWith('/attach') ? 'attach' : route.endsWith('/resume') ? 'resume' : 'operate');
    }

    if (method === 'POST' && route === '/api/pair') {
      const input = await jsonInput(request, BODY_LIMIT, 'Pairing');
      if (input.status) return error(response, input.status, input.message, true);
      if (!exactKeys(input.value, ['code']) || typeof input.value.code !== 'string') {
        return error(response, 400, 'Invalid pairing request.', true);
      }
      if (pairingUsed || now() >= pairingExpires) return error(response, 409, 'Start the gateway again for a fresh pairing code.');
      if (!equalToken(input.value.code, pairingCode)) return error(response, 401, 'Incorrect pairing code.');
      pairingUsed = true;
      session = {token: randomBytes(32).toString('base64url'), expires: now() + SESSION_MS, grants: {}};
      sessionTimer = setTimeout(revokeSession, SESSION_MS);
      sessionTimer.unref();
      const headers = {'Set-Cookie': cookie(session.token, SESSION_MS / 1000)};
      for (const mode of accessModes) headers[mode.grant] = session.grants[mode.grant] = randomBytes(32).toString('base64url');
      return reply(response, 204, headers);
    }

    if (method === 'POST' && route === '/api/logout') {
      if (!authenticated(request)) return error(response, 401, 'Pair this browser to view Workspace.');
      revokeSession();
      return reply(response, 204, {'Set-Cookie': cookie('', 0)});
    }

    if (method === 'GET' && route === '/api/workspace') {
      if (!authenticated(request)) return error(response, 401, 'Pair this browser to view Workspace.');
      if (project) {
        return reply(response, 200, {'Content-Type': 'application/json; charset=utf-8',
          'X-Aether-Workspace-Scope': missionMode ? 'mission' : 'project'},
          JSON.stringify({schema: SCHEMA, rows: [], has_more: false}));
      }
      if (reading) return error(response, 503, 'A Workspace refresh is already running.');
      reading = true;
      try {
        const catalog = checkedCatalog(await readWorkspace());
        if (!authenticated(request)) return error(response, 401, 'Pair this browser to view Workspace.');
        return reply(response, 200, {'Content-Type': 'application/json; charset=utf-8'}, JSON.stringify(catalog));
      } catch {
        return error(response, 503, 'Workspace is unavailable. Check that the local host is running.');
      } finally {
        reading = false;
      }
    }

    if (asset || ['/api/pair', '/api/logout', '/api/workspace'].includes(route)) {
      return error(response, 405, 'Unsupported request method.', true);
    }
    error(response, 404, 'Not found.', true);
  }

  const server = createServer({maxHeaderSize: 8192, headersTimeout: 5000,
    requestTimeout: 8000, keepAliveTimeout: 2000}, (request, response) => {
    handle(request, response).catch(() => {
      if (!response.destroyed && !response.headersSent) error(response, 400, 'Invalid request.', true);
    });
  });
  server.maxConnections = 16;
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  authority = `127.0.0.1:${server.address().port}`;
  origin = `http://${authority}`;
  return {
    origin, pairingCode,
    close() {
      revokeSession();
      pairingUsed = true;
      return new Promise((resolve, reject) => server.close(error => {
        if (error && error.code !== 'ERR_SERVER_NOT_RUNNING') reject(error);
        else resolve();
      }));
    },
  };
}

async function main() {
  const {values} = parseArgs({options: {
    sessiond: {type: 'string'}, 'state-dir': {type: 'string'}, port: {type: 'string', default: '0'},
    'terminal-epoch': {type: 'string'}, 'native-epoch': {type: 'string'}, 'project-root': {type: 'string'},
    'mission-id': {type: 'string'}, 'project-native': {type: 'boolean'}, 'eva': {type: 'string'},
  }});
  const sessiond = values.sessiond;
  const stateDir = values['state-dir'];
  const terminalEpoch = values['terminal-epoch']?.toLowerCase();
  const nativeEpoch = values['native-epoch']?.toLowerCase();
  const projectRoot = values['project-root'];
  const missionId = values['mission-id'];
  const evaBinary = values.eva;
  if (!sessiond || !stateDir || !isAbsolute(sessiond) || !isAbsolute(stateDir) ||
      !/^[0-9]{1,5}$/.test(values.port) || [terminalEpoch, nativeEpoch].some(epoch => epoch !== undefined && !EPOCH.test(epoch)) ||
      (projectRoot !== undefined && (!isAbsolute(projectRoot) || Buffer.byteLength(projectRoot) > 4096)) ||
      (missionId !== undefined && !isMissionId(missionId)) ||
      (evaBinary !== undefined && (missionId === undefined || !isAbsolute(evaBinary))) ||
      (values['project-native'] && projectRoot === undefined && missionId === undefined) ||
      [terminalEpoch, nativeEpoch, projectRoot, missionId].filter(value => value !== undefined).length > 1) {
    throw new Error('Usage: node scripts/serve-browser-workspace.mjs --sessiond ABSOLUTE_BINARY --state-dir ABSOLUTE_WORKSPACE_DIR [--port PORT] [--terminal-epoch UUID | --native-epoch UUID | --project-root ABSOLUTE_ROOT [--project-native] | --mission-id mission:UUID [--project-native] [--eva ABSOLUTE_AETHER_BINARY]]');
  }
  await access(sessiond, constants.X_OK);
  if (!(await stat(sessiond)).isFile() || !(await stat(stateDir)).isDirectory()) {
    throw new Error('Supply an executable file and the existing Workspace state directory.');
  }
  const env = {LANG: 'C.UTF-8'};
  // Workspace may place its socket under TMPDIR when the state path is long.
  if (process.env.TMPDIR !== undefined) env.TMPDIR = process.env.TMPDIR;
  const run = promisify(execFile);
  const root = projectRoot === undefined ? undefined : await realpath(projectRoot);
  if (root !== undefined && (root === '/' || !(await stat(root)).isDirectory())) {
    throw new Error('Choose a shared project directory below the filesystem root.');
  }
  let openEva;
  if (evaBinary !== undefined) {
    await access(evaBinary, constants.X_OK);
    if (!(await stat(evaBinary)).isFile()) throw new Error('Supply the executable Aether binary.');
    const evaState = await realpath(stateDir);
    const evaEnv = {...env};
    for (const key of ['EVA_COMPANION_SOCKET', 'XDG_RUNTIME_DIR', 'XDG_SESSION_ID']) {
      if (process.env[key] !== undefined) evaEnv[key] = process.env[key];
    }
    openEva = ({missionId}) => openBrowserEva({binary: evaBinary, stateDir: evaState, missionId, env: evaEnv});
  }
  const app = await startBrowserWorkspace({
    port: Number(values.port),
    openEva,
    openTerminal: terminalEpoch === undefined ? undefined : size => openBrowserTerminal({binary: sessiond, stateDir, epoch: terminalEpoch, env}, size),
    openNative: nativeEpoch === undefined ? undefined : () => openBrowserNative({binary: sessiond, stateDir, epoch: nativeEpoch, env}),
    project: root === undefined && missionId === undefined ? undefined : {
      ...(missionId === undefined ? {root} : {missionId}),
      async read(signal) {
        const {stdout} = await run(sessiond, [missionId === undefined
          ? '--jterm-browser-project' : '--jterm-browser-mission', stateDir, missionId ?? root], {
          encoding: 'utf8', timeout: 8000, maxBuffer: (missionId === undefined ? 2 : 8) * 1024 * 1024, env, signal,
        });
        return JSON.parse(stdout);
      },
      open: selection => openBrowserTerminal({binary: sessiond, stateDir, env}, selection),
      openNative: values['project-native']
        ? selection => openBrowserNative({binary: sessiond, stateDir, env}, selection)
        : undefined,
    },
    async readWorkspace() {
      const {stdout} = await run(sessiond, ['--jterm-browser-catalog', stateDir], {
        encoding: 'utf8', timeout: 8000, maxBuffer: 128 * 1024, env,
      });
      return JSON.parse(stdout);
    },
  });
  console.log(`Workspace URL: ${app.origin}/`);
  console.log(`One-time pairing code: ${app.pairingCode}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close().catch(() => { process.exitCode = 1; }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
