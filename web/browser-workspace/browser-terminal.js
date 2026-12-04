import {acceptFull, acceptUpdate, clearPaint, paint} from '../frames.js';
import {installIme} from '../ime.js';

const bytes = new TextEncoder();
const specialKeys = /^(Arrow(Up|Down|Left|Right)|Home|End|Insert|Delete|PageUp|PageDown|F([1-9]|1[0-2])|Enter|Escape|Backspace|Tab)$/;
const uint = value => Number.isInteger(value) && value > 0 && value <= 0xffffffff;
export function terminalOwner(frame) {
  if (!frame || typeof frame.session !== 'string' || !/^[0-9a-f]{32}$/.test(frame.session) || !uint(frame.epoch))
    throw Error('Invalid terminal identity.');
  return {session: frame.session, epoch: frame.epoch};
}
export function validTerminalText(text) { return typeof text === 'string' && text.length > 0 && bytes.encode(text).length <= 4096; }

export function installBrowserTerminal(document, {grant, request, unauthorized, discard, projectMode = false, changed = () => {}}, renderer = {acceptFull, acceptUpdate, clearPaint, paint}) {
  const get = id => document.getElementById(`browser-terminal-${id}`);
  const panel = get('panel'), attach = get('attach'), detach = get('detach'), canvas = get('canvas');
  const input = get('input'), status = get('status'), rows = get('rows'), cols = get('cols');
  const review = get('paste-review'), preview = get('paste-preview'), confirm = get('paste-confirm'), cancel = get('paste-cancel');
  let selection = null;
  let active = null, opening = false, closing = false, enabled = true, version = 0, timer = null, paste = null;
  const listeners = [];
  function listen(target, type, callback) {
    if (!target?.addEventListener) return;
    target.addEventListener(type, callback); listeners.push(() => target.removeEventListener(type, callback));
  }
  panel.hidden = false;
  function say(text) { status.textContent = text; }
  function controls(force = false) {
    if (!enabled && !force) return;
    attach.disabled = !enabled || opening || closing || !!active || projectMode && !selection;
    detach.disabled = !active;
    rows.disabled = cols.disabled = !enabled || opening || closing;
    get('resize').disabled = !active?.writable;
    input.disabled = !active?.writable;
    confirm.disabled = !active?.writable;
    changed();
  }
  function clear() {
    clearTimeout(timer); timer = null;
    paste = null; review.hidden = true; preview.value = ''; input.value = '';
    ime.reset();
    renderer.clearPaint(canvas);
    const context = canvas.getContext('2d');
    context?.clearRect(0, 0, canvas.width, canvas.height);
    canvas.hidden = true;
    if (projectMode) {
      selection = null;
      get('selection').textContent = ''; get('selection').hidden = true;
    }
  }
  async function post(path, body) {
    const response = await request(path, {method: 'POST', headers: {
      'Content-Type': 'application/json', 'X-Aether-Terminal-Grant': grant,
    }, body: JSON.stringify(body)});
    if (response.status === 401) { reset(); unauthorized(); throw Error('Pair this browser again.'); }
    if (response.status === 403) { reset(); discard(); throw Error('Terminal access is no longer authorized. Pair again with the host.'); }
    if (response.status === 409) throw Error('Terminal unavailable or its lease changed. Release control on the host, then attach again.');
    if (!response.ok) throw Error('Terminal request failed. Attach again when the connection is available.');
    return response.json();
  }
  function operate(view, operation) {
    if (!uint(view.sequence + 1)) throw Error('Terminal operation sequence exhausted.');
    return post('/api/terminal/operation', {view: view.id, sequence: ++view.sequence, ...operation});
  }
  function releaseView(view) {
    if (view.releasing) return;
    view.releasing = true;
    void view.chain.then(() => operate(view, {operation: 'detach'})).catch(() => {});
  }
  function receipt(reply) { if (reply?.kind !== 'receipt') throw Error('Invalid terminal acknowledgement.'); }
  function retire(view, message, release = true) {
    if (active !== view) return;
    active = null; version++; clear(); controls(); say(message);
    if (release) releaseView(view);
  }
  function queue(view, operation, consume) {
    if (active !== view || view.pending >= 16) {
      if (active === view) retire(view, 'Terminal input queue is full. Attach again before continuing.');
      return Promise.resolve();
    }
    view.pending++;
    const next = view.chain.then(async () => {
      if (active !== view) return;
      const reply = await operate(view, operation);
      if (active === view && consume) await consume(reply);
      return reply;
    });
    view.chain = next.catch(() => {
      // Fail-stop before this chain releases any later queued operation. An
      // HTTP response can be lost after the host has already accepted input.
      retire(view, 'Terminal request was not confirmed. It will not be resent. Attach to inspect the current screen.');
    });
    return next.finally(() => { view.pending--; });
  }
  async function send(operation) {
    const view = active;
    if (!view?.writable) return;
    try { const reply = await queue(view, operation); if (active === view) receipt(reply); }
    catch { retire(view, 'Input was not confirmed. It will not be sent again. Attach to inspect the terminal.'); }
  }
  const imeInput = {get value() { return input.value; }, set value(value) { input.value = value; },
    addEventListener: (type, callback) => listen(input, type, callback)};
  const ime = installIme(imeInput, {getEpoch: () => active?.writable ? active : null,
    commit(text) {
      if (validTerminalText(text)) void send({operation: 'text', text});
      else say('Input must fit within 4096 UTF-8 bytes.');
    }});
  async function poll(view) {
    if (active !== view || document.hidden) return;
    try {
      await queue(view, {operation: 'poll'}, async reply => {
        const update = reply?.update;
        if (reply?.kind !== 'polled' || !update || typeof update.writable !== 'boolean' ||
            typeof update.finished !== 'boolean' || typeof update.status !== 'string' || bytes.encode(update.status).length > 8192)
          throw Error('Invalid terminal update.');
        if (update.frame !== null) {
          const next = renderer.acceptUpdate(view.frame, update.frame, view.owner);
          renderer.paint(canvas, next);
          view.frame = next;
          // The ACK is inside this serialized transaction, before queued input.
          receipt(await operate(view, {operation: 'ack', revision: next.revision}));
          if (active !== view) return;
        }
        if (update.finished || !update.writable) { retire(view, 'Terminal view ended or is no longer writable.'); return; }
        view.writable = true; controls(); say(update.status || 'Terminal attached.');
      });
      if (active !== view) return;
      timer = setTimeout(() => void poll(view), 150);
    } catch { retire(view, 'Terminal connection ended. Attach again to recover its current screen.'); }
  }
  async function open() {
    if (!enabled || opening || closing || active || document.hidden || projectMode && !selection) return;
    const dimensions = {rows: Number(rows.value), cols: Number(cols.value)};
    if (!Number.isInteger(dimensions.rows) || dimensions.rows < 1 || dimensions.rows > 120 ||
        !Number.isInteger(dimensions.cols) || dimensions.cols < 1 || dimensions.cols > 256) {
      say('Choose 1–120 rows and 1–256 columns.'); return;
    }
    opening = true; const attempt = ++version; controls(); say('Requesting the host terminal lease…');
    let view = null;
    try {
      const result = await post('/api/terminal/attach', {...dimensions, ...(selection ?? {})});
      if (typeof result?.view !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(result.view)) throw Error('Invalid terminal lease.');
      view = {id: result.view, owner: null, frame: null, writable: false, chain: Promise.resolve(), pending: 0, sequence: 0};
      if (attempt !== version || !enabled || document.hidden) { releaseView(view); clear(); return; }
      view.owner = terminalOwner(result.frame);
      view.frame = renderer.acceptFull(null, result.frame, view.owner);
      renderer.paint(canvas, view.frame); canvas.hidden = false; active = view;
      receipt(await queue(view, {operation: 'ack', revision: view.frame.revision}));
      if (active !== view) return;
      await poll(view);
      if (active === view && view.writable) { ime.beginLease(view); input.focus(); }
    } catch (error) {
      if (!enabled || attempt !== version) return;
      if (active && active === view) retire(view, 'Terminal attachment could not be confirmed.');
      else if (view) releaseView(view);
      clear(); say(error?.message?.startsWith('Terminal unavailable') ? error.message : 'Could not attach the configured terminal. Release control on the host and try again.');
    } finally { opening = false; controls(); }
  }
  async function close() {
    const view = active; if (!view) return;
    closing = true; view.releasing = true; active = null; version++; clear(); controls(); say('Releasing terminal control…');
    try { receipt(await view.chain.then(() => operate(view, {operation: 'detach'}))); if (enabled) say('Detached. The terminal continues on the host.'); }
    catch { if (enabled) say('Detach was not confirmed. Control expires on the host after the lease timeout.'); }
    finally { closing = false; controls(); }
  }
  function reset() {
    if (!enabled) return;
    enabled = false; version++; const view = active; active = null; clear(); controls(true); panel.hidden = true;
    for (const remove of listeners.splice(0)) remove();
    if (view) releaseView(view);
  }
  listen(attach, 'click', open);
  listen(detach, 'click', close);
  listen(get('resize'), 'click', () => {
    const height = Number(rows.value), width = Number(cols.value);
    if (!Number.isInteger(height) || height < 1 || height > 120 || !Number.isInteger(width) || width < 1 || width > 256) {
      say('Choose 1–120 rows and 1–256 columns.'); return;
    }
    void send({operation: 'resize', rows: height, cols: width});
  });
  listen(get('discard'), 'click', () => { reset(); discard(); });
  listen(canvas, 'click', () => { if (active?.writable) input.focus(); });
  listen(input, 'focus', () => { if (active?.writable) ime.resumeLeaseFocus(active); });
  listen(input, 'keydown', event => {
    if (input.disabled || event.defaultPrevented || event.metaKey || ime.isComposing() || event.isComposing || event.keyCode === 229) return;
    if (specialKeys.test(event.key) || ((event.ctrlKey || event.altKey) && bytes.encode(event.key).length <= 64 && !/[\x00-\x1f\x7f]/.test(event.key))) {
      event.preventDefault();
      void send({operation: 'key', name: event.key, shift: !!event.shiftKey, alt: !!event.altKey, ctrl: !!event.ctrlKey});
    }
  });
  listen(input, 'paste', event => {
    event.preventDefault(); if (!active?.writable) return;
    const text = event.clipboardData?.getData('text/plain');
    if (!validTerminalText(text)) { say('Paste must contain 1–4096 UTF-8 bytes.'); return; }
    paste = {view: active, text}; preview.value = text; review.hidden = false;
  });
  listen(confirm, 'click', () => {
    const candidate = paste; paste = null; review.hidden = true; preview.value = '';
    if (candidate?.view === active) void send({operation: 'paste', text: candidate.text});
  });
  listen(cancel, 'click', () => { paste = null; review.hidden = true; preview.value = ''; });
  listen(document, 'visibilitychange', () => {
    if (!document.hidden) return;
    if (active) retire(active, 'Terminal detached when this tab became inactive. Attach again to continue.');
    else if (opening) {
      version++;
      clear(); controls();
      say('Terminal attachment cancelled when this tab became inactive.');
    }
  });
  listen(document.defaultView, 'pagehide', reset);
  clear(); controls();
  attach.hidden = projectMode;
  get('title').textContent = projectMode ? 'Selected terminal' : 'Authorized terminal';
  get('help').textContent = projectMode
    ? 'Select a running terminal from the reviewed project.'
    : 'Continue the one running terminal selected by the host. Detach before using another device. Leaving this tab releases control.';
  say(projectMode ? 'Review the project and choose a running terminal.' : 'Attach to the one running terminal authorized by the host.');
  return {
    reset, isEnabled: () => enabled,
    detach: close,
    async continueProject(target, label) {
      if (!projectMode || !enabled || opening || closing || active || document.hidden) return false;
      selection = target;
      get('selection').textContent = label;
      get('selection').hidden = false;
      await open();
      return active !== null;
    },
    isAttached: () => active !== null || opening || closing,
  };
}
