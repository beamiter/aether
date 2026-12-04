const encoder = new TextEncoder();
const token = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const text = (value, limit) => typeof value === 'string' && encoder.encode(value).length <= limit;
const optionalText = (value, limit) => value === null || text(value, limit);
const identifier = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
const cursor = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const question = value => text(value, 8192) && value.trim().length > 0 &&
  !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(value);
const historyKinds = ['shown', 'earlier_session', 'not_recorded', 'withheld_outside_origin', 'too_large'];

export function validateEvaConversation(value) {
  if (!exact(value, ['mission_id', 'revision']) || typeof value.mission_id !== 'string' ||
      !/^mission:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value.mission_id) ||
      typeof value.revision !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value.revision) ||
      BigInt(value.revision) > 18446744073709551615n) throw Error('Invalid Eva Mission scope.');
  return value;
}

function validateEvent(event) {
  switch (event?.type) {
    case 'dialogue':
      if (!exact(event, ['type', 'turn_id', 'status', 'reply']) || !identifier(event.turn_id) ||
          !['pending', 'complete', 'cancelled', 'unavailable'].includes(event.status) ||
          !optionalText(event.reply, 16384) || event.status !== 'complete' && event.reply !== null) break;
      return;
    case 'dialogue_progress':
      if (!exact(event, ['type', 'turn_id', 'status']) || !identifier(event.turn_id) || event.status !== 'pending') break;
      return;
    case 'conversation_context':
      if (!exact(event, ['type', 'paused']) || typeof event.paused !== 'boolean') break;
      return;
    case 'conversation_transfer':
      if (!exact(event, ['type', 'status']) || !['imported', 'moved', 'transfer_busy',
        'transfer_destination_has_history', 'transfer_unavailable'].includes(event.status)) break;
      return;
    case 'dialogue_history':
      if (!exact(event, ['type', 'status', 'entries', 'next_before']) || !['ok', 'unavailable'].includes(event.status) ||
          !Array.isArray(event.entries) || event.entries.length > 8 ||
          !(event.next_before === null || cursor(event.next_before)) ||
          event.status !== 'ok' && (event.entries.length > 0 || event.next_before !== null)) break;
      for (const entry of event.entries) {
        if (!exact(entry, ['turn_id', 'input', 'reply', 'text', 'interrupted', 'finished']) ||
            !identifier(entry.turn_id) || !optionalText(entry.input, 8192) || !optionalText(entry.reply, 8192) ||
            !historyKinds.includes(entry.text) || typeof entry.interrupted !== 'boolean' || typeof entry.finished !== 'boolean' ||
            entry.text !== 'shown' && (entry.input !== null || entry.reply !== null)) {
          throw Error('Invalid Eva history entry.');
        }
      }
      return;
    case 'operation_error':
      if (!exact(event, ['type', 'status']) || event.status !== 'unavailable') break;
      return;
    default:
      break;
  }
  throw Error('Invalid Eva event.');
}

export function validateEvaSnapshot(value) {
  if (!exact(value, ['kind', 'events']) || value.kind !== 'snapshot' ||
      !Array.isArray(value.events) || value.events.length > 128) throw Error('Invalid Eva conversation update.');
  value.events.forEach(validateEvent);
  if (encoder.encode(JSON.stringify(value)).length > 512 * 1024) throw Error('Eva update is too large.');
  return value;
}

export function installBrowserEva(document, {grant, request, unauthorized, discard}) {
  if (!token(grant)) throw Error('Eva access is unavailable.');
  const get = id => document.getElementById('browser-eva-' + id);
  const panel = get('panel'), attach = get('attach'), detach = get('detach'), status = get('status');
  const form = get('form'), input = get('question'), ask = get('ask'), cancel = get('cancel');
  const history = get('history'), more = get('more'), historyRows = get('history-rows'), exchanges = get('exchanges');
  const importCode = get('import-code'), importButton = get('import');
  let enabled = true, active = null, opening = false, closing = false, generation = 0, timer = null;
  const listeners = [];
  function listen(target, type, handler) {
    if (!target?.addEventListener) return;
    target.addEventListener(type, handler); listeners.push(() => target.removeEventListener(type, handler));
  }
  function say(message) { status.textContent = message; }
  function node(tag, value) {
    const item = document.createElement(tag); if (value !== undefined) item.textContent = value; return item;
  }
  function clear() {
    clearTimeout(timer); timer = null;
    input.value = ''; importCode.value = '';
    exchanges.replaceChildren(); historyRows.replaceChildren();
    get('mission').textContent = ''; get('revision').textContent = ''; get('context').textContent = '';
  }
  function controls() {
    attach.disabled = !enabled || opening || closing || !!active;
    detach.disabled = !active || closing;
    const pending = !active || active.commandPending;
    input.disabled = !active;
    ask.disabled = pending || active.working || active.importing || !question(input.value);
    cancel.disabled = pending || !active.working || active.cancelRequested;
    history.disabled = pending || active.historyPending || active.importing;
    more.disabled = history.disabled || !active.nextBefore || active.historyEntries >= 32;
    importCode.disabled = pending || active.working || active.importing || active.historyPending;
    importButton.disabled = importCode.disabled || !/^[0-9a-f]{32}$/.test(importCode.value);
  }
  async function post(path, body) {
    const response = await request(path, {method: 'POST', headers: {'Content-Type': 'application/json',
      'X-Aether-Eva-Grant': grant}, body: JSON.stringify(body)});
    if (response.status === 401) { reset(); unauthorized(); throw Error('Session expired.'); }
    if (response.status === 403) { reset(); discard(); throw Error('Eva access expired.'); }
    if (!response.ok) throw Error('Eva did not confirm the request.');
    return response.json();
  }
  function operate(view, operation) {
    if (!Number.isInteger(view.sequence + 1) || view.sequence >= 0xffffffff) throw Error('Eva view sequence exhausted.');
    return post('/api/eva/operation', {view: view.id, sequence: ++view.sequence, ...operation});
  }
  function release(view) {
    if (view.releasing) return;
    view.releasing = true;
    void view.chain.then(() => operate(view, {operation: 'detach'})).catch(() => {});
  }
  function retire(view, message) {
    if (active !== view) return;
    active = null; generation++; clear(); controls(); say(message); release(view);
  }
  function dialogue(view, event) {
    if (!view.working) return;
    if (view.turnId !== null && view.turnId !== event.turn_id) return;
    view.turnId = event.turn_id;
    if (event.status === 'pending') { say('Eva is working…'); return; }
    view.working = false; view.cancelRequested = false;
    if (event.status === 'complete') {
      if (event.reply !== null) view.replyNode.textContent = event.reply;
      say('Eva completed this turn.');
    } else {
      say(event.status === 'cancelled' ? 'Eva turn cancelled.' : 'Eva could not complete this turn.');
    }
  }
  function renderHistory(view, event) {
    if (!view.historyPending) return;
    view.historyPending = false;
    if (event.status !== 'ok') { say('Conversation history is unavailable.'); return; }
    for (const entry of event.entries) {
      if (view.historyEntries >= 32) break;
      if (view.historyIds.has(entry.turn_id)) throw Error('Eva history page repeated an exchange.');
      view.historyIds.add(entry.turn_id); view.historyEntries++;
      const article = node('article');
      if (entry.input !== null) article.append(node('h4', 'You'), node('pre', entry.input));
      if (entry.reply !== null) article.append(node('h4', 'Eva'), node('pre', entry.reply));
      if (entry.text !== 'shown') article.append(node('p', 'Text is unavailable for this earlier exchange.'));
      if (entry.interrupted) article.append(node('p', 'Interrupted exchange'));
      else if (!entry.finished) article.append(node('p', 'Unfinished exchange'));
      historyRows.append(article);
    }
    if (event.next_before !== null && event.next_before === view.requestedBefore) throw Error('Eva history cursor did not advance.');
    view.nextBefore = event.next_before;
    say(view.historyEntries ? 'Conversation history loaded.' : 'No exchanges are available in this conversation.');
  }
  function apply(view, snapshot) {
    for (const event of validateEvaSnapshot(snapshot).events) {
      if (event.type === 'dialogue' || event.type === 'dialogue_progress') dialogue(view, event);
      else if (event.type === 'dialogue_history') renderHistory(view, event);
      else if (event.type === 'conversation_context') get('context').textContent = event.paused ? 'Conversation context paused.' : 'Conversation context ready.';
      else if (event.type === 'conversation_transfer') {
        view.importing = false;
        if (event.status === 'imported' || event.status === 'moved') {
          historyRows.replaceChildren(); exchanges.replaceChildren();
          view.historyEntries = 0; view.historyIds.clear(); view.nextBefore = null;
        }
        const messages = {imported: 'Desktop conversation imported.', moved: 'Conversation moved to another view.',
          transfer_busy: 'Finish the current Eva turn before importing.',
          transfer_destination_has_history: 'This conversation already contains exchanges.',
          transfer_unavailable: 'The conversation code is unavailable for this Mission.'};
        say(messages[event.status]);
      } else if (event.type === 'operation_error') throw Error('Eva operation is unavailable.');
    }
    controls();
  }
  function enqueue(view, operation) {
    if (active !== view) return Promise.resolve();
    if (view.pending >= 8) { retire(view, 'Eva request queue is full. Connect again to inspect the conversation.'); return Promise.resolve(); }
    view.pending++;
    const next = view.chain.then(async () => {
      if (active !== view) return;
      const result = await operate(view, operation);
      if (active !== view) return;
      apply(view, result);
    });
    view.chain = next.catch(() => retire(view, 'Request outcome is unconfirmed. Connect again to inspect the conversation.'));
    return next.finally(() => { view.pending--; });
  }
  async function command(operation) {
    const view = active;
    if (!view || view.commandPending) return;
    view.commandPending = true; controls();
    try { await enqueue(view, operation); } catch { /* A failed chain releases the view and never replays the request. */ }
    finally { view.commandPending = false; if (active === view) controls(); }
  }
  async function poll(view) {
    if (active !== view || document.hidden) return;
    try { await enqueue(view, {operation: 'poll'}); } catch { /* The view is retired by its chain. */ }
    if (active === view) timer = setTimeout(() => void poll(view), 750);
  }
  async function open() {
    if (!enabled || opening || closing || active || document.hidden) return;
    opening = true; const attempt = ++generation; controls(); say('Connecting Eva to the host-selected Mission…');
    let view;
    try {
      const result = await post('/api/eva/attach', {});
      if (!token(result?.view)) throw Error('Invalid Eva view.');
      view = {id: result.view, sequence: 0, chain: Promise.resolve(), pending: 0,
        commandPending: false, working: false, turnId: null, cancelRequested: false,
        importing: false, historyPending: false, historyEntries: 0, historyIds: new Set(), nextBefore: null};
      const conversation = validateEvaConversation(result.conversation);
      if (!enabled || attempt !== generation) { release(view); return; }
      active = view;
      get('mission').textContent = conversation.mission_id; get('revision').textContent = conversation.revision;
      say('Eva is connected. Ask or import a desktop conversation.');
      timer = setTimeout(() => void poll(view), 750);
    } catch {
      if (view) release(view);
      if (enabled && attempt === generation) { clear(); say('Could not connect Eva. Try connecting again.'); }
    } finally { opening = false; controls(); }
  }
  async function close() {
    const view = active;
    if (!view || closing) return;
    active = null; generation++; closing = true; clear(); controls();
    try {
      await view.chain; const result = await operate(view, {operation: 'detach'});
      if (result?.kind !== 'receipt') throw Error('Invalid Eva disconnect receipt.');
      if (enabled) say('Eva disconnected.');
    }
    catch { if (enabled) say('Disconnect was not confirmed. Eva access will expire on the host.'); }
    finally { closing = false; controls(); }
  }
  function reset() {
    if (!enabled) return;
    enabled = false; generation++; const view = active; active = null; clear(); panel.hidden = true;
    for (const remove of listeners.splice(0)) remove();
    controls(); if (view) release(view);
  }
  listen(attach, 'click', open); listen(detach, 'click', close);
  listen(get('discard'), 'click', () => { reset(); discard(); });
  listen(input, 'input', controls); listen(importCode, 'input', controls);
  listen(form, 'submit', event => {
    event.preventDefault();
    if (ask.disabled || !active || !question(input.value)) return;
    const view = active, value = input.value;
    input.value = ''; view.working = true; view.turnId = null; view.cancelRequested = false;
    const article = node('article'), reply = node('pre');
    article.append(node('h4', 'You'), node('pre', value), node('h4', 'Eva'), reply); exchanges.append(article);
    while (exchanges.children.length > 16) exchanges.children[0].remove();
    view.replyNode = reply;
    void command({operation: 'ask', text: value});
  });
  listen(cancel, 'click', () => {
    if (cancel.disabled || !active) return;
    active.cancelRequested = true;
    void command({operation: 'cancel'});
  });
  function loadHistory(before) {
    if (!active || active.historyPending) return;
    const view = active;
    if (before === null) { historyRows.replaceChildren(); view.historyEntries = 0; view.historyIds.clear(); }
    view.historyPending = true; view.requestedBefore = before;
    void command({operation: 'history', before});
  }
  listen(history, 'click', () => { if (!history.disabled) loadHistory(null); });
  listen(more, 'click', () => { if (!more.disabled) loadHistory(active.nextBefore); });
  listen(importButton, 'click', () => {
    if (importButton.disabled || !active || !/^[0-9a-f]{32}$/.test(importCode.value)) return;
    const code = importCode.value; importCode.value = ''; active.importing = true;
    void command({operation: 'import', code});
  });
  listen(document, 'visibilitychange', () => {
    clearTimeout(timer); timer = null;
    // Tab switching preserves the entitled conversation; polling resumes on return.
    if (!document.hidden && active) timer = setTimeout(() => void poll(active), 750);
  });
  listen(document.defaultView, 'pagehide', reset);
  clear(); panel.hidden = false; controls(); say('Connect Eva to the Mission selected by the host.');
  return {reset, isEnabled: () => enabled, isAttached: () => active !== null || opening || closing};
}
