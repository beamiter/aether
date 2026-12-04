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
      if (event.status === 'exported') {
        if (!exact(event, ['type', 'status', 'code']) || typeof event.code !== 'string' ||
            !/^[0-9a-f]{32}$/.test(event.code)) break;
        return;
      }
      if (!exact(event, ['type', 'status']) || !['imported', 'moved', 'revoked', 'transfer_busy',
        'transfer_destination_has_history', 'transfer_unavailable', 'transfer_no_conversation'].includes(event.status)) break;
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

export const EVA_RESUME_KEY = 'aether.browser.eva-resume.v1';

export function installBrowserEva(document, {grant, request, unauthorized, discard, storage}) {
  if (!token(grant)) throw Error('Eva access is unavailable.');
  try { storage ??= document.defaultView?.sessionStorage; } catch {}
  let recovery = null;
  try { const saved = storage?.getItem(EVA_RESUME_KEY); if (token(saved)) recovery = saved; else storage?.removeItem(EVA_RESUME_KEY); } catch {}
  function remember(value) { recovery = value; try { if (value) storage?.setItem(EVA_RESUME_KEY, value); else storage?.removeItem(EVA_RESUME_KEY); } catch {} }
  const get = id => document.getElementById('browser-eva-' + id);
  const panel = get('panel'), attach = get('attach'), detach = get('detach'), status = get('status');
  const form = get('form'), input = get('question'), ask = get('ask'), cancel = get('cancel');
  const history = get('history'), more = get('more'), historyRows = get('history-rows'), exchanges = get('exchanges');
  const importCode = get('import-code'), importButton = get('import');
  const exportButton = get('export'), revokeTransfer = get('revoke-transfer');
  const exportCode = get('export-code'), exportResult = get('export-result'), copyExport = get('copy-export');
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
  function clearExport() { exportCode.textContent = ''; exportResult.hidden = true; }
  function hasExport() { return /^[0-9a-f]{32}$/.test(exportCode.textContent); }
  function clear() {
    clearExport();
    clearTimeout(timer); timer = null;
    input.value = ''; importCode.value = '';
    exchanges.replaceChildren(); historyRows.replaceChildren();
    get('mission').textContent = ''; get('revision').textContent = ''; get('context').textContent = '';
  }
  function controls() {
    attach.disabled = !enabled || opening || closing || !!active;
    detach.disabled = (!active && !recovery) || opening || closing;
    const pending = !active || active.commandPending;
    input.disabled = !active;
    ask.disabled = pending || active.working || active.importing || active.exporting || !question(input.value);
    cancel.disabled = pending || !active.working || active.cancelRequested;
    history.disabled = pending || active.historyPending || active.importing || active.exporting;
    more.disabled = history.disabled || !active.nextBefore || active.historyEntries >= 32;
    importCode.disabled = pending || active.working || active.importing || active.exporting || active.historyPending;
    importButton.disabled = importCode.disabled || !/^[0-9a-f]{32}$/.test(importCode.value);
    exportButton.disabled = pending || active.working || active.importing || active.exporting || active.historyPending;
    revokeTransfer.disabled = exportButton.disabled || !hasExport();
    copyExport.disabled = pending || !hasExport();
  }
  async function post(path, body) {
    const response = await request(path, {method: 'POST', headers: {'Content-Type': 'application/json',
      'X-Aether-Eva-Grant': grant}, body: JSON.stringify(body)});
    if (response.status === 401) { reset(); unauthorized(); throw Error('Session expired.'); }
    if (response.status === 403) { reset(); discard(); throw Error('Eva access expired.'); }
    if (!response.ok) { const error = Error('Eva did not confirm the request.'); error.status = response.status; throw error; }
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
    active = null; generation++; clear(); controls(); say(message);
  }
  function dialogue(view, event) {
    if (!view.working) return;
    if (view.turnId !== null && view.turnId !== event.turn_id) return;
    view.turnId = event.turn_id;
    if (event.status === 'pending') { say('Eva is working…'); return; }
    view.working = false; view.cancelRequested = false;
    if (event.status === 'complete') {
      if (event.reply !== null && view.replyNode) view.replyNode.textContent = event.reply;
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
        view.importing = false; view.exporting = false;
        if (event.status === 'exported') {
          clearExport(); exportCode.textContent = event.code; exportResult.hidden = false;
        } else if (['imported', 'moved', 'revoked'].includes(event.status)) clearExport();
        if (event.status === 'imported' || event.status === 'moved') {
          historyRows.replaceChildren(); exchanges.replaceChildren();
          view.historyEntries = 0; view.historyIds.clear(); view.nextBefore = null;
        }
        const messages = {imported: 'Desktop conversation imported.', moved: 'Conversation moved to another view.',
          exported: 'One-use code ready. Import it in the same Mission on your desktop.',
          revoked: 'Conversation transfer code revoked.',
          transfer_no_conversation: 'Ask Eva a question before exporting this conversation.',
          transfer_busy: 'Finish the current Eva turn before moving the conversation.',
          transfer_destination_has_history: 'This conversation already contains exchanges.',
          transfer_unavailable: 'The conversation code is unavailable for this Mission.'};
        say(messages[event.status]);
      } else if (event.type === 'operation_error') throw Error('Eva operation is unavailable.');
    }
    controls();
    if (view.recoveryHistory && !view.importing && !view.exporting) {
      view.recoveryHistory = false;
      setTimeout(() => { if (active === view) loadHistory(null); }, 0);
    }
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
  async function connectResult(resuming) {
    for (let attempt = 0; ; attempt++) {
      try { return await post(resuming ? '/api/eva/resume' : '/api/eva/attach', resuming ? {resume: recovery} : {}); }
      catch (error) {
        if (!resuming || error.status !== 409 || attempt >= 2 || !enabled) throw error;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
  }
  function recoveredView(result, resuming) {
    const keys = resuming ? ['view', 'resume', 'conversation', 'next_sequence', 'working', 'importing', 'exporting'] : ['view', 'resume', 'conversation'];
    if (!exact(result, keys) || !token(result.view) || !token(result.resume) ||
        resuming && (!Number.isInteger(result.next_sequence) || result.next_sequence < 1 || result.next_sequence > 0xffffffff || typeof result.working !== 'boolean' || typeof result.importing !== 'boolean' || typeof result.exporting !== 'boolean')) throw Error('Invalid Eva recovery.');
    validateEvaConversation(result.conversation);
    return {id: result.view, sequence: resuming ? result.next_sequence - 1 : 0, chain: Promise.resolve(), pending: 0,
      commandPending: false, working: resuming && result.working, turnId: null, cancelRequested: false,
      importing: resuming && result.importing, exporting: resuming && result.exporting, recoveryHistory: resuming, replyNode: null, historyPending: false, historyEntries: 0, historyIds: new Set(), nextBefore: null};
  }
  async function open() {
    if (!enabled || opening || closing || active || document.hidden) return;
    clearExport(); opening = true; const attempt = ++generation, resuming = recovery !== null; controls();
    say(resuming ? 'Recovering the existing Eva conversation…' : 'Connecting Eva to the host-selected Mission…');
    try {
      const result = await connectResult(resuming);
      const view = recoveredView(result, resuming);
      if (!enabled || attempt !== generation) return;
      remember(result.resume); active = view;
      if (view.working) {
        const article = node('article'); view.replyNode = node('pre');
        article.append(node('h4', 'Eva — recovered turn'), view.replyNode); exchanges.append(article);
      }
      get('mission').textContent = result.conversation.mission_id; get('revision').textContent = result.conversation.revision;
      say(view.working ? 'Eva is still working on the previous request.' : view.importing ? 'Eva is finishing the previous import.' : view.exporting ? 'Eva is finishing the previous transfer request.' : 'Eva is connected. Ask or move a desktop conversation.');
      if (resuming && !view.importing && !view.exporting) {
        // Only inspect history after the server restored this exact scoped lease.
        view.recoveryHistory = false; loadHistory(null);
      }
      timer = setTimeout(() => void poll(view), 750);
    } catch {
      if (enabled && attempt === generation) { clear(); say(resuming ? 'The existing conversation is unavailable or busy. Connect again to retry recovery.' : 'Could not connect Eva. Try connecting again.'); }
    } finally { opening = false; controls(); }
  }
  async function close() {
    if (closing || opening || (!active && !recovery)) return;
    let view = active;
    if (!view && recovery) {
      opening = true; controls();
      try { view = recoveredView(await connectResult(true), true); }
      catch { remember(null); clear(); say('Eva recovery discarded. Host access will expire.'); return; }
      finally { opening = false; controls(); }
    }
    remember(null); active = null; generation++; closing = true; clear(); controls();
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
    remember(null); enabled = false; generation++; const view = active; active = null; clear(); panel.hidden = true;
    for (const remove of listeners.splice(0)) remove();
    controls(); if (view) release(view);
  }
  listen(attach, 'click', open); listen(detach, 'click', close);
  listen(get('discard'), 'click', () => { reset(); discard(); });
  listen(input, 'input', controls); listen(importCode, 'input', controls);
  listen(form, 'submit', event => {
    event.preventDefault();
    if (ask.disabled || !active || !question(input.value)) return;
    clearExport();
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
    clearExport();
    const code = importCode.value; importCode.value = ''; active.importing = true;
    void command({operation: 'import', code});
  });
  listen(exportButton, 'click', () => {
    if (exportButton.disabled || !active) return;
    clearExport(); active.exporting = true;
    void command({operation: 'export'});
  });
  listen(revokeTransfer, 'click', () => {
    if (revokeTransfer.disabled || !active || !hasExport()) return;
    clearExport(); active.exporting = true;
    void command({operation: 'revoke_transfer'});
  });
  listen(copyExport, 'click', async () => {
    if (copyExport.disabled || !active || !hasExport()) return;
    const view = active;
    try {
      const clipboard = document.defaultView?.navigator?.clipboard;
      if (!clipboard?.writeText) throw Error('Clipboard unavailable');
      await clipboard.writeText(exportCode.textContent);
      if (active === view) say('Transfer code copied.');
    } catch { if (active === view) say('Select the transfer code and copy it manually.'); }
  });
  listen(document, 'visibilitychange', () => {
    clearTimeout(timer); timer = null;
    if (document.hidden) { clearExport(); controls(); }
    // Tab switching preserves the entitled conversation; polling resumes on return.
    if (!document.hidden && active) timer = setTimeout(() => void poll(active), 750);
  });
  function suspend() {
    generation++; active = null; clear(); controls();
    say('Connect to recover the existing Eva conversation.');
  }
  listen(document.defaultView, 'pagehide', suspend);
  clear(); panel.hidden = false; controls(); say('Connect Eva to the Mission selected by the host.');
  return {reset, suspend, isEnabled: () => enabled, isAttached: () => active !== null || opening || closing};
}
