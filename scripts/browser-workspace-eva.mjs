import {browserLease, exactKeys, openBrowserPipe, RelayRequestError} from './browser-workspace-relay.mjs';

const SCHEMA = 'jterm-workspace-eva/v1';
const MAX_REPLY_BYTES = 512 * 1024;
const CURSOR = /^[0-9a-f]{64}$/;
const IDENTIFIER = /^[A-Za-z0-9_.:-]{1,128}$/;
const U64 = 18446744073709551615n;

function unavailable() {
  return new RelayRequestError(409, 'The Eva conversation is unavailable. Attach again.');
}

// This is a purpose-specific HTTP lease, not a coordinator protocol proxy.
// The injected opener must admit a taskless host for the configured saved
// Mission and validate authoritative Mission state before provider operations.
export function browserEva(open) {
  return browserLease(open, {
    field: 'conversation',
    invalidAttach: 'Invalid Eva attachment.',
    invalidOperation: 'Invalid Eva operation.',
    acceptsAttach: value => exactKeys(value, []),
    acceptsOperation,
    unavailable,
  });
}

function acceptsOperation(value) {
  switch (value.operation) {
    case 'poll':
    case 'cancel':
    case 'detach':
      return exactKeys(value, ['operation']);
    case 'history':
      return exactKeys(value, ['operation', 'before']) &&
        (value.before === null || (typeof value.before === 'string' &&
          CURSOR.test(value.before)));
    case 'import':
      return exactKeys(value, ['operation', 'code']) &&
        typeof value.code === 'string' && /^[0-9a-f]{32}$/.test(value.code);
    case 'ask':
      return exactKeys(value, ['operation', 'text']) && typeof value.text === 'string' &&
        value.text.trim().length > 0 && Buffer.byteLength(value.text) <= 8192 &&
        !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(value.text);
    default:
      return false;
  }
}

function identifier(value) {
  return typeof value === 'string' && IDENTIFIER.test(value);
}

function text(value) {
  return value === null || (typeof value === 'string' && Buffer.byteLength(value) <= 8192);
}

function entry(value) {
  return exactKeys(value, ['turn_id', 'input', 'reply', 'text', 'interrupted', 'finished']) &&
    identifier(value.turn_id) && text(value.input) && text(value.reply) &&
    ['shown', 'earlier_session', 'not_recorded', 'withheld_outside_origin', 'too_large'].includes(value.text) &&
    (value.text === 'shown' || (value.input === null && value.reply === null)) &&
    typeof value.interrupted === 'boolean' && typeof value.finished === 'boolean';
}

function event(value) {
  switch (value?.type) {
    case 'conversation_context':
      return exactKeys(value, ['type', 'paused']) && typeof value.paused === 'boolean';
    case 'conversation_transfer':
      return exactKeys(value, ['type', 'status']) &&
        ['imported', 'moved', 'transfer_busy', 'transfer_destination_has_history', 'transfer_unavailable'].includes(value.status);
    case 'dialogue':
      return exactKeys(value, ['type', 'turn_id', 'status', 'reply']) && identifier(value.turn_id) &&
        ['pending', 'complete', 'cancelled', 'unavailable'].includes(value.status) &&
        text(value.reply) && (value.status === 'complete' || value.reply === null);
    case 'dialogue_progress':
      return exactKeys(value, ['type', 'turn_id', 'status']) && identifier(value.turn_id) && value.status === 'pending';
    case 'dialogue_history':
      return exactKeys(value, ['type', 'status', 'entries', 'next_before']) &&
        ['ok', 'unavailable'].includes(value.status) && Array.isArray(value.entries) &&
        value.entries.length <= 8 && value.entries.every(entry) &&
        (value.next_before === null || (typeof value.next_before === 'string' && CURSOR.test(value.next_before))) &&
        (value.status === 'ok' || (value.entries.length === 0 && value.next_before === null));
    case 'operation_error':
      return exactKeys(value, ['type', 'status']) && value.status === 'unavailable';
    default:
      return false;
  }
}

export function openBrowserEva({binary, stateDir, missionId, env}) {
  return openBrowserPipe({binary, args: ['--browser-eva-rpc', stateDir, missionId], env}, {
    schema: SCHEMA, field: 'conversation', maxReplyBytes: MAX_REPLY_BYTES, unavailable,
    initial(conversation) {
      if (!exactKeys(conversation, ['mission_id', 'revision']) || conversation.mission_id !== missionId ||
          typeof conversation.revision !== 'string' || !/^(0|[1-9][0-9]{0,19})$/.test(conversation.revision) ||
          BigInt(conversation.revision) > U64) throw unavailable();
      return conversation;
    },
    result(value, operation) {
      if (operation === 'detach') {
        if (!exactKeys(value, ['kind']) || value.kind !== 'receipt') throw unavailable();
      } else if (!exactKeys(value, ['kind', 'events']) || value.kind !== 'snapshot' ||
          !Array.isArray(value.events) || value.events.length > 128 || !value.events.every(event)) {
        throw unavailable();
      }
      return value;
    },
  });
}
