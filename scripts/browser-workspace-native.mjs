import {browserLease, exactKeys, openBrowserPipe, RelayRequestError, relayToken} from './browser-workspace-relay.mjs';

const SCHEMA = 'jterm-workspace-native/v1';
const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const U64 = 18446744073709551615n;
const FOLLOW_UP_BYTES = 16 * 1024;
const MAX_REPLY_BYTES = 512 * 1024;
const LABEL_BYTES = {title: 256, provider: 64, status: 64, project: 256, branch: 256, output: 32768};

function revision(value) {
  return typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) <= U64;
}

function bounded(value, limit) {
  return typeof value === 'string' && Buffer.byteLength(value) <= limit;
}

function acceptsOperation(value) {
  const fields = ['operation'];
  switch (value.operation) {
    case 'poll':
    case 'detach':
      return exactKeys(value, fields);
    case 'decline':
      return exactKeys(value, [...fields, 'revision', 'approval_id']) && revision(value.revision) &&
        typeof value.approval_id === 'string' && UUID.test(value.approval_id);
    case 'follow_up':
      return exactKeys(value, [...fields, 'revision', 'text', 'consent']) && revision(value.revision) &&
        bounded(value.text, FOLLOW_UP_BYTES) && value.text.trim() !== '' && value.consent === true;
    default:
      return false;
  }
}

function unavailable() {
  return new RelayRequestError(409, 'The selected native task is unavailable or its review changed. Attach again to review the current task.');
}

export function browserNative(open, project = false) {
  return browserLease(open, {
    field: 'task',
    invalidAttach: 'Invalid native task attachment.',
    invalidOperation: 'Invalid native task operation.',
    acceptsAttach: value => project
      ? exactKeys(value, ['review', 'selector']) && relayToken(value.review) && relayToken(value.selector)
      : exactKeys(value, []),
    acceptsOperation,
    unavailable,
  });
}

function checkedTask(task, epoch) {
  if (!exactKeys(task, ['runtime_epoch', 'revision', ...Object.keys(LABEL_BYTES),
    'truncated', 'can_prompt', 'approvals', 'approvals_truncated']) || task.runtime_epoch !== epoch || !revision(task.revision) ||
    Object.entries(LABEL_BYTES).some(([key, bytes]) => !bounded(task[key], bytes)) ||
    ['truncated', 'can_prompt', 'approvals_truncated'].some(key => typeof task[key] !== 'boolean') ||
    !Array.isArray(task.approvals) || task.approvals.length > 16) throw unavailable();
  const ids = new Set();
  for (const approval of task.approvals) {
    if (!exactKeys(approval, ['id', 'kind', 'summary']) || typeof approval.id !== 'string' ||
        !UUID.test(approval.id) || ids.has(approval.id) || !bounded(approval.kind, 64) || !bounded(approval.summary, 2048)) {
      throw unavailable();
    }
    ids.add(approval.id);
  }
  return task;
}

export function openBrowserNative({binary, stateDir, epoch, env}, {target} = {}) {
  const args = target
    ? ['--jterm-browser-project-native', stateDir]
    : ['--jterm-browser-native', stateDir, epoch];
  const selectedEpoch = target?.epoch ?? epoch;
  let lastRevision = 0n;
  function taskAtRevision(task) {
    checkedTask(task, selectedEpoch);
    const received = BigInt(task.revision);
    if (received < lastRevision) throw unavailable();
    lastRevision = received;
    return task;
  }
  return openBrowserPipe({binary, args, env}, {
    schema: SCHEMA, field: 'task', maxReplyBytes: MAX_REPLY_BYTES, unavailable, initialRequest: target,
    initial: taskAtRevision,
    result(result, operation) {
      if (operation === 'detach') {
        if (!exactKeys(result, ['kind']) || result.kind !== 'receipt') throw unavailable();
      } else {
        if (!exactKeys(result, ['kind', 'task']) || result.kind !== 'snapshot') throw unavailable();
        taskAtRevision(result.task);
      }
      return result;
    },
  });
}
