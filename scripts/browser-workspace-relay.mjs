import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';

const IDLE_MS = 8_000;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
export const relayToken = value => typeof value === 'string' && TOKEN.test(value);

export class RelayRequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function exactKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

export function uint(value) {
  return Number.isInteger(value) && value >= 1 && value <= 0xffffffff;
}

export function browserLease(open, {field, invalidAttach, invalidOperation, acceptsAttach, acceptsOperation, unavailable}, idleMs = IDLE_MS) {
  let active = null;

  function revoke(view = active) {
    if (!view || active !== view) return;
    active = null;
    clearTimeout(view.timer);
    view.relay?.close();
  }

  function keepAlive(view) {
    clearTimeout(view.timer);
    view.timer = setTimeout(() => revoke(view), idleMs);
    view.timer.unref();
  }

  return {
    revoke,
    isActive: () => active !== null,
    async attach(input, signal) {
      if (!acceptsAttach(input)) throw new RelayRequestError(400, invalidAttach);
      if (active || signal.aborted) throw unavailable();
      const view = {id: randomBytes(32).toString('base64url'), relay: null, busy: true, nextSequence: 1};
      active = view;
      const disconnect = () => revoke(view);
      signal.addEventListener('abort', disconnect, {once: true});
      try {
        view.relay = open(input);
        const payload = await view.relay.ready;
        if (active !== view || signal.aborted) throw unavailable();
        view.busy = false;
        keepAlive(view);
        return {view: view.id, [field]: payload};
      } catch {
        revoke(view);
        throw unavailable();
      } finally {
        signal.removeEventListener('abort', disconnect);
      }
    },
    async operate(input, signal) {
      if (!relayToken(input?.view) || !uint(input.sequence)) {
        throw new RelayRequestError(400, invalidOperation);
      }
      const {view: id, sequence, ...operation} = input;
      if (!acceptsOperation(operation)) throw new RelayRequestError(400, invalidOperation);
      const view = active;
      if (!view || id !== view.id || sequence !== view.nextSequence || view.busy || signal.aborted) throw unavailable();
      view.nextSequence = sequence + 1;
      view.busy = true;
      keepAlive(view);
      const disconnect = () => revoke(view);
      signal.addEventListener('abort', disconnect, {once: true});
      try {
        const reply = await view.relay.operate(operation);
        if (active !== view || signal.aborted) throw unavailable();
        if (operation.operation === 'detach' || reply.update?.finished) revoke(view);
        else keepAlive(view);
        return reply;
      } catch {
        revoke(view);
        throw unavailable();
      } finally {
        view.busy = false;
        signal.removeEventListener('abort', disconnect);
      }
    },
  };
}

export function openBrowserPipe({binary, args, env}, {schema, field, maxReplyBytes, initialRequest, initial, result, unavailable}) {
  const child = spawn(binary, args, {env, stdio: ['pipe', 'pipe', 'ignore']});
  let closed = false;
  let waiting = null;
  let requestId = 0;

  function close() {
    if (closed) return;
    closed = true;
    if (waiting) {
      clearTimeout(waiting.timer);
      waiting.reject(unavailable());
      waiting = null;
    }
    // EOF lets the child release its host lease, including when the browser
    // disconnects. The kill deadline covers a child that cannot finish cleanly.
    child.stdin.end();
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 1000).unref();
    }
  }

  function exchange(command, timeout) {
    if (closed || waiting) return Promise.reject(unavailable());
    const response = new Promise((resolve, reject) => {
      waiting = {resolve, reject, chunks: [], size: 0, timer: setTimeout(close, timeout)};
    });
    if (command !== undefined) child.stdin.write(`${JSON.stringify(command)}\n`);
    return response;
  }

  child.stdin.on('error', close);
  child.stdout.on('error', close);
  child.on('error', close);
  child.on('close', close);
  child.stdout.on('data', chunk => {
    const line = waiting;
    if (!line || line.size + chunk.length > maxReplyBytes) return close();
    const newline = chunk.indexOf(10);
    if (newline < 0) {
      line.chunks.push(chunk);
      line.size += chunk.length;
      return;
    }
    if (newline !== chunk.length - 1) return close();
    line.chunks.push(chunk.subarray(0, newline));
    try {
      const bytes = Buffer.concat(line.chunks, line.size + newline);
      const message = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes));
      clearTimeout(line.timer);
      waiting = null;
      line.resolve(message);
    } catch {
      close();
    }
  });

  const ready = exchange(initialRequest, 8000).then(message => {
    if (!exactKeys(message, ['schema', 'kind', field]) || message.schema !== schema || message.kind !== 'attached') throw unavailable();
    return initial(message[field]);
  });
  return {
    ready, close,
    async operate(operation) {
      requestId += 1;
      if (!uint(requestId)) throw unavailable();
      const message = await exchange({request_id: requestId, ...operation}, 4000);
      if (!exactKeys(message, ['schema', 'request_id', 'result']) || message.schema !== schema || message.request_id !== requestId) {
        throw unavailable();
      }
      return result(message.result, operation.operation, operation);
    },
  };
}
