import {randomBytes} from 'node:crypto';
import {basename, isAbsolute, relative, sep} from 'node:path';
import {browserTerminal} from './browser-workspace-terminal.mjs';
import {browserNative} from './browser-workspace-native.mjs';
import {exactKeys, RelayRequestError} from './browser-workspace-relay.mjs';

const REVISION = /^[0-9a-f]{64}$/;
const EPOCH = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const MISSION_ID = /^mission:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const U64_MAX = 18446744073709551615n;
const MAX_ENTRIES = 64;
const TASK_STATES = new Set(['running', 'busy', 'saved', 'interrupted']);
const FIELDS = ['conversation', 'kind', 'title', 'state', 'epoch', 'cwd', 'worktree'];
const text = (value, max) => typeof value === 'string' && Buffer.byteLength(value) <= max &&
  !/[\p{Cc}\p{Cf}]/u.test(value);
const issueToken = () => randomBytes(32).toString('base64url');
export const isMissionId = value => typeof value === 'string' && MISSION_ID.test(value);

function isMissionRevision(value) {
  return typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value) && BigInt(value) <= U64_MAX;
}

function isRepositoryName(value) {
  return text(value, 256) && /^[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/.test(value) &&
    value.split('/').every(part => part !== '.' && part !== '..');
}

function relativeDirectory(root, cwd) {
  if (!text(cwd, 4096) || !isAbsolute(cwd)) throw new Error('Invalid terminal directory');
  const directory = relative(root, cwd);
  if (directory === '..' || directory.startsWith('..' + sep) || isAbsolute(directory)) {
    throw new Error('Terminal is outside the shared project');
  }
  return directory || '.';
}

function reviewedRows(snapshot, root, nativeGranted) {
  if (!exactKeys(snapshot, ['host_id', 'root', 'revision', 'entries', 'truncated']) ||
      !text(snapshot.host_id, 128) || !snapshot.host_id || snapshot.root !== root ||
      typeof snapshot.revision !== 'string' || !REVISION.test(snapshot.revision) ||
      typeof snapshot.truncated !== 'boolean' ||
      !Array.isArray(snapshot.entries) || snapshot.entries.length > MAX_ENTRIES) {
    throw new Error('Invalid project working set');
  }
  const identities = new Set();
  return snapshot.entries.map(entry => {
    if (!exactKeys(entry, FIELDS) || !text(entry.title, 256) || !text(entry.conversation, 8192) ||
        identities.has(entry.conversation)) throw new Error('Invalid project working-set entry');
    identities.add(entry.conversation);
    const {kind, state, title, conversation, epoch, cwd, worktree} = entry;
    const live = state === 'running';
    if (live ? typeof epoch !== 'string' || !EPOCH.test(epoch) : epoch !== null) {
      throw new Error('Invalid project working-set epoch');
    }
    const target = {root, revision: snapshot.revision, conversation, epoch};
    if (kind === 'Task' && conversation.startsWith('jterm:task:v1:') && TASK_STATES.has(state) &&
        cwd === null && text(worktree, 4096) && isAbsolute(worktree)) {
      return {view: {kind: 'task', state, title, directory: null},
        conversation, target: live && nativeGranted ? target : null};
    }
    if (kind !== 'Cli' || !conversation.startsWith('jterm:cli:v1:') || worktree !== null ||
        (!live && (state !== 'unconfirmed' || cwd !== null))) {
      throw new Error('Invalid project working-set terminal');
    }
    const directory = live ? relativeDirectory(root, cwd) : null;
    return {view: {kind: 'terminal', state, title, directory}, conversation, target: live ? target : null};
  });
}

function issuedReview(view, rows) {
  const targets = new Map();
  const entries = rows.map(row => {
    const selector = row.target ? issueToken() : null;
    if (selector) targets.set(selector, {kind: row.view.kind, target: row.target});
    return {...row.view, selector};
  });
  const review = issueToken();
  return {targets, view: {...view, review, entries}};
}

function reviewedMission(snapshot, missionId, nativeGranted) {
  if (!exactKeys(snapshot, ['id', 'revision', 'title', 'repositories']) || snapshot.id !== missionId ||
      !isMissionRevision(snapshot.revision) || !text(snapshot.title, 256) || !snapshot.title.trim() ||
      !Array.isArray(snapshot.repositories) || snapshot.repositories.length > 16) {
    throw new Error('Invalid Mission working set');
  }
  const mission = {id: missionId, revision: snapshot.revision};
  const names = new Set();
  const roots = new Set();
  const activity = new Map();
  let truncated = false;
  const repositories = snapshot.repositories.map(repo => {
    if (!exactKeys(repo, ['name', 'working_set']) || !isRepositoryName(repo.name) ||
        names.has(repo.name.toLowerCase())) throw new Error('Invalid Mission repository');
    names.add(repo.name.toLowerCase());
    if (repo.working_set === null) return {name: repo.name, available: false};
    const root = repo.working_set?.root;
    if (!text(root, 4096) || !isAbsolute(root) || root === '/' || roots.has(root)) {
      throw new Error('Invalid Mission repository root');
    }
    roots.add(root);
    const rows = reviewedRows(repo.working_set, root, nativeGranted);
    truncated ||= repo.working_set.truncated;
    for (const row of rows) {
      // An item in overlapping registered directories uses its most
      // specific reviewed repository.
      const previous = activity.get(row.conversation);
      if (!previous || root.length > previous.root.length) {
        activity.set(row.conversation, {
          root,
          view: {...row.view, repository: repo.name},
          target: row.target ? {...row.target, mission} : null,
        });
      }
    }
    return {name: repo.name, available: true};
  });
  truncated ||= activity.size > MAX_ENTRIES;
  return issuedReview({project: snapshot.title, mission: {...mission, repositories}, truncated},
    [...activity.values()].slice(0, MAX_ENTRIES));
}

export function browserProject({root, missionId, read, open, openNative}) {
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
        const snapshot = await read(signal);
        if (pending !== request || signal.aborted) throw new Error('Project review expired');
        const allowNative = native !== null && nativeGranted;
        const reviewed = missionId === undefined
          ? issuedReview({project: basename(root), truncated: snapshot?.truncated},
            reviewedRows(snapshot, root, allowNative))
          : reviewedMission(snapshot, missionId, allowNative);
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
