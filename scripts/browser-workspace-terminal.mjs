import {browserLease, exactKeys, openBrowserPipe, RelayRequestError, relayToken, uint} from './browser-workspace-relay.mjs';

const SCHEMA = 'jterm-workspace-terminal/v1';
const MAX_REPLY_BYTES = 12 * 1024 * 1024 + 1024;

function dimensions(value) {
  return Number.isInteger(value?.rows) && value.rows >= 1 && value.rows <= 120 &&
    Number.isInteger(value.cols) && value.cols >= 1 && value.cols <= 256;
}

function acceptsOperation(value) {
  const fields = ['operation'];
  switch (value.operation) {
    case 'poll':
    case 'detach':
      return exactKeys(value, fields);
    case 'ack':
      return exactKeys(value, [...fields, 'revision']) && uint(value.revision);
    case 'key':
      return exactKeys(value, [...fields, 'name', 'shift', 'alt', 'ctrl']) &&
        typeof value.name === 'string' && value.name.length > 0 && Buffer.byteLength(value.name) <= 64 &&
        !/[\x00-\x1f\x7f-\x9f]/.test(value.name) &&
        ['shift', 'alt', 'ctrl'].every(key => typeof value[key] === 'boolean');
    case 'text':
    case 'paste':
      return exactKeys(value, [...fields, 'text']) && typeof value.text === 'string' &&
        value.text.length > 0 && Buffer.byteLength(value.text) <= 4096;
    case 'resize':
      return exactKeys(value, [...fields, 'rows', 'cols']) && dimensions(value);
    default:
      return false;
  }
}

function unavailable() {
  return new RelayRequestError(409, 'The selected terminal is unavailable or the input lease has changed.');
}

export function browserTerminal(open, project = false) {
  return browserLease(open, {
    field: 'frame',
    invalidAttach: project ? 'Select a terminal from the reviewed project.' : 'Invalid terminal dimensions.',
    invalidOperation: 'Invalid terminal operation.',
    acceptsAttach: value => project
      ? exactKeys(value, ['rows', 'cols', 'review', 'selector']) && dimensions(value) &&
        relayToken(value.review) && relayToken(value.selector)
      : exactKeys(value, ['rows', 'cols']) && dimensions(value),
    acceptsOperation,
    unavailable,
  });
}

function validFrame(frame, session, generation) {
  return frame?.version === 3 && frame.session === session && uint(frame.epoch) &&
    (generation === undefined || frame.epoch === generation) && uint(frame.revision);
}

function checkedReply(result, operation, session, generation) {
  if (operation !== 'poll' && exactKeys(result, ['kind']) && result.kind === 'receipt') return result;
  const update = result?.update;
  if (operation !== 'poll' || !exactKeys(result, ['kind', 'update']) || result.kind !== 'polled' ||
      !exactKeys(update, ['frame', 'writable', 'status', 'finished']) ||
      typeof update.writable !== 'boolean' || typeof update.finished !== 'boolean' ||
      typeof update.status !== 'string' || Buffer.byteLength(update.status) > 512 ||
      (update.frame !== null && (!exactKeys(update.frame, ['kind', 'frame']) ||
        !['snapshot', 'delta'].includes(update.frame.kind) ||
        !validFrame(update.frame.frame, session, generation)))) throw unavailable();
  return result;
}

export function openBrowserTerminal({binary, stateDir, epoch, env}, {rows, cols, target}) {
  const args = target
    ? ['--jterm-browser-project-terminal', stateDir, String(rows), String(cols)]
    : ['--jterm-browser-terminal', stateDir, epoch, String(rows), String(cols)];
  const session = (target?.epoch ?? epoch).replaceAll('-', '');
  let generation;
  return openBrowserPipe({binary, args, env}, {
    schema: SCHEMA, field: 'frame', maxReplyBytes: MAX_REPLY_BYTES, unavailable, initialRequest: target,
    initial(frame) {
      if (!validFrame(frame, session)) throw unavailable();
      generation = frame.epoch;
      return frame;
    },
    result: (result, operation) => checkedReply(result, operation, session, generation),
  });
}
