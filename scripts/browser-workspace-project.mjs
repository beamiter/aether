import {randomBytes} from 'node:crypto';
import {basename, isAbsolute, relative, sep} from 'node:path';
import {browserTerminal} from './browser-workspace-terminal.mjs';
import {browserNative} from './browser-workspace-native.mjs';
import {exactKeys, RelayRequestError} from './browser-workspace-relay.mjs';

const REVISION = /^[0-9a-f]{64}$/;
const EPOCH = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const TASK_STATES = new Set(['running', 'busy', 'saved', 'interrupted']);
const FIELDS = ['conversation', 'kind', 'title', 'state', 'epoch', 'cwd', 'worktree'];
const text = (value, max) => typeof value === 'string' && Buffer.byteLength(value) <= max &&
  !/[\p{Cc}\p{Cf}]/u.test(value);
const issueToken = () => randomBytes(32).toString('base64url');

function relativeDirectory(root, cwd) {
  if (!text(cwd, 4096) || !isAbsolute(cwd)) throw new Error('Invalid terminal directory');
  const directory = relative(root, cwd);
  if (directory === '..' || directory.startsWith('..' + sep) || isAbsolute(directory)) {
    throw new Error('Terminal is outside the shared project');
  }
  return directory || '.';
}

function reviewedProject(snapshot, root, nativeGranted) {
  if (!exactKeys(snapshot, ['host_id', 'root', 'revision', 'entries', 'truncated']) ||
      !text(snapshot.host_id, 128) || !snapshot.host_id || snapshot.root !== root ||
      typeof snapshot.revision !== 'string' || !REVISION.test(snapshot.revision) ||
      typeof snapshot.truncated !== 'boolean' ||
      !Array.isArray(snapshot.entries) || snapshot.entries.length > 64) {
    throw new Error('Invalid project working set');
  }
  const targets = new Map();
  function register(kind, conversation, epoch) {
    const selector = issueToken();
    targets.set(selector, {kind, target: {root, revision: snapshot.revision, conversation, epoch}});
    return selector;
  }
  const identities = new Set();
  const entries = snapshot.entries.map(entry => {
    if (!exactKeys(entry, FIELDS) || !text(entry.title, 256) || !text(entry.conversation, 8192) ||
        identities.has(entry.conversation)) throw new Error('Invalid project working-set entry');
    identities.add(entry.conversation);
    const {kind, state, title, conversation, epoch, cwd, worktree} = entry;
    const live = state === 'running';
    if (live ? typeof epoch !== 'string' || !EPOCH.test(epoch) : epoch !== null) {
      throw new Error('Invalid project working-set epoch');
    }
    if (kind === 'Task' && conversation.startsWith('jterm:task:v1:') && TASK_STATES.has(state) &&
        cwd === null && text(worktree, 4096) && isAbsolute(worktree)) {
      const selector = live && nativeGranted ? register('task', conversation, epoch) : null;
      return {kind: 'task', state, title, directory: null, selector};
    }
    if (kind !== 'Cli' || !conversation.startsWith('jterm:cli:v1:') || worktree !== null ||
        (!live && (state !== 'unconfirmed' || cwd !== null))) {
      throw new Error('Invalid project working-set terminal');
    }
    if (!live) return {kind: 'terminal', state, title, directory: null, selector: null};
    const directory = relativeDirectory(root, cwd);
    const selector = register('terminal', conversation, epoch);
    return {kind: 'terminal', state, title, directory, selector};
  });
  const review = issueToken();
  return {targets, view: {project: basename(root), review, truncated: snapshot.truncated, entries}};
}

export function browserProject({root, read, open, openNative}) {
  let current = null;
  let pending = null;

  function select(review, selector, kind) {
    const entry = current?.view.review === review ? current.targets.get(selector) : null;
    if (entry?.kind !== kind) throw new RelayRequestError(409, 'Review the project and select an available item.');
    return entry.target;
  }

  const terminal = browserTerminal(({review, selector, rows, cols}) => {
    if (native?.isActive()) throw new RelayRequestError(409, 'Detach the active Agent before continuing a terminal.');
    return open({rows, cols, target: select(review, selector, 'terminal')});
  }, true);
  const native = openNative ? browserNative(({review, selector}) => {
    if (terminal.isActive()) throw new RelayRequestError(409, 'Detach the active terminal before continuing an Agent.');
    return openNative({target: select(review, selector, 'task')});
  }, true) : null;

  return {
    terminal,
    native,
    revoke() {
      current = null;
      pending = null;
      terminal.revoke();
      native?.revoke();
    },
    async review(input, signal, nativeGranted) {
      if (!exactKeys(input, [])) throw new RelayRequestError(400, 'Invalid project review request.');
      if (pending || signal.aborted) throw new RelayRequestError(409, 'A project review is already running.');
      if (native?.isActive()) throw new RelayRequestError(409, 'Detach the active Agent before reviewing the project.');
      terminal.revoke();
      current = null;
      const request = {};
      pending = request;
      try {
        const reviewed = reviewedProject(await read(signal), root, native !== null && nativeGranted);
        if (pending !== request || signal.aborted) throw new Error('Project review expired');
        current = reviewed;
        return reviewed.view;
      } catch {
        throw new RelayRequestError(503, 'The shared project is unavailable. Review the project again.');
      } finally {
        if (pending === request) pending = null;
      }
    },
  };
}
