import {codexReferences} from './codex-reader.js';

export function installCodexIde(document, invoke) {
  const panel = document.querySelector('#codex-ide-panel');
  if (!panel?.ownerDocument) return;
  const get = id => document.querySelector('#codex-ide-' + id);
  const open = document.querySelector('#codex-ide-open');
  const choose = get('choose'), close = get('close'), hide = get('hide'), send = get('send'), input = get('input');
  const status = get('status'), root = get('root'), meta = get('meta'), plan = get('plan');
  const items = get('entries'), approval = get('approval'), approvalTitle = get('approval-title'), approvalText = get('approval-text');
  const allow = get('allow'), deny = get('deny'), interrupt = get('interrupt'), fresh = get('new');
  const refresh = get('refresh'), older = get('older');
  const threads = get('threads'), preview = get('preview'), previewBody = get('preview-body');
  let lease = null, snapshot = null, busy = false, ticket = 0, timer = null, polling = false, previewTicket = 0;
  let pollFailures = 0, threadSignature = '';
  const expanded = new Set();
  const entryCache = new Map();
  let renderedOrder = [];

  function schedule() {
    if (timer !== null || lease === null || panel.hidden || polling) return;
    timer = setTimeout(poll, document.hidden ? 1000 : 100);
  }
  function controls() {
    const ready = !!snapshot?.ready && !snapshot?.running && !busy;
    choose.disabled = busy || lease !== null;
    send.disabled = !ready; input.disabled = !ready;
    fresh.disabled = !ready; threads.disabled = !ready;
    if (refresh) refresh.disabled = !ready;
    if (older) {
      older.hidden = !snapshot?.has_more_turns;
      older.disabled = !ready || !snapshot?.has_more_turns;
    }
    interrupt.disabled = busy || !snapshot?.running;
    allow.disabled = deny.disabled = busy || !snapshot?.approval;
    open.setAttribute('aria-expanded', String(!panel.hidden));
  }
  function setStatus(message, isError = false) {
    status.textContent = message;
    status.dataset && (status.dataset.error = isError ? 'true' : 'false');
  }
  function error(e) { setStatus(String(e?.message ?? e), true); }
  function clearPreview() {
    previewTicket++;
    preview.hidden = true;
    previewBody.replaceChildren();
  }
  async function poll() {
    timer = null;
    if (lease === null || panel.hidden || polling) return;
    const at = ticket, active = lease;
    polling = true;
    try {
      const next = await invoke('codex_ide_snapshot', {lease:active, revision:snapshot?.revision ?? null});
      pollFailures = 0;
      if (at === ticket && active === lease && next) render(next);
    } catch (e) {
      if (at === ticket) {
        pollFailures++;
        error(e);
        const msg = String(e?.message ?? e);
        if (msg.includes('workspace changed') || msg.includes('Select a Codex workspace') || pollFailures >= 5) {
          polling = false;
          return;
        }
      }
    } finally {
      polling = false;
      if (at === ticket && pollFailures < 5) schedule();
    }
  }
  function paths(entry) {
    const text = (entry.text || '') + '\n' + (entry.details || '');
    const explicit = [...text.matchAll(/!?\[[^\]\n]*\]\(([^)\s]+)\)/g)]
      .map(match => match[1]).filter(path => !/^[a-z][a-z0-9+.-]*:/i.test(path) && !path.includes('\0'));
    return [...new Set([
      ...explicit,
      ...(Array.isArray(entry.paths) ? entry.paths.filter(p => typeof p === 'string') : []),
      ...codexReferences(text).map(r => r.path),
    ])].slice(0, 24);
  }
  function formatApproval(req, pendingCount) {
    if (!req) return '';
    const parts = [];
    if (req.summary) parts.push(req.summary);
    else parts.push(req.kind);
    if (req.cwd) parts.push('cwd: ' + req.cwd);
    if (req.command) parts.push('$ ' + req.command);
    if (req.diff) parts.push(req.diff);
    if (req.text && (!req.diff && !req.command || !req.text.includes(req.command || req.diff))) {
      parts.push(req.text);
    }
    if (pendingCount > 1) parts.unshift(`[1 / ${pendingCount} pending approvals]`);
    return parts.join('\n\n');
  }
  async function showFile(path) {
    if (lease === null) return;
    const at = ++previewTicket, session = lease;
    preview.hidden = false; previewBody.replaceChildren(); get('preview-title').textContent = path;
    const pending = document.createElement('p'); pending.textContent = 'Loading workspace file…'; previewBody.append(pending);
    try {
      const file = await invoke('codex_ide_preview', {lease:session, path});
      if (at !== previewTicket || session !== lease) return;
      previewBody.replaceChildren();
      get('preview-title').textContent = file.line ? `${file.path || path}:${file.line}` : (file.path || path);
      if (file.mime === 'text/plain' && typeof file.text === 'string') {
        const pre = document.createElement('pre');
        pre.textContent = file.text;
        previewBody.append(pre);
      } else if (['image/png','image/jpeg','image/gif','image/webp'].includes(file.mime) &&
                 typeof file.base64 === 'string' && file.base64.length > 0) {
        const img = document.createElement('img'); img.alt = path;
        img.src = 'data:' + file.mime + ';base64,' + file.base64;
        previewBody.append(img);
      } else if (['image/png','image/jpeg','image/gif','image/webp'].includes(file.mime) &&
                 Array.isArray(file.bytes) && file.bytes.length <= 8 * 1024 * 1024 &&
                 file.bytes.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) {
        const chunks = [];
        for (let i = 0; i < file.bytes.length; i += 16384)
          chunks.push(String.fromCharCode(...file.bytes.slice(i, i + 16384)));
        const img = document.createElement('img'); img.alt = path;
        img.src = 'data:' + file.mime + ';base64,' + btoa(chunks.join(''));
        previewBody.append(img);
      } else throw Error('Unsupported workspace preview.');
    } catch (e) {
      if (at !== previewTicket || session !== lease) return;
      const message = document.createElement('p'); message.textContent = String(e?.message ?? e);
      previewBody.replaceChildren(message);
    }
  }
  function buildEntryNode(entry, session) {
    const isActivity = entry.kind === 'activity';
    const container = document.createElement(isActivity ? 'details' : 'article');
    container.className = 'codex-ide-entry codex-ide-' +
      (['user','assistant','activity','notice'].includes(entry.kind) ? entry.kind : 'notice');
    let heading = null;
    if (isActivity) {
      container.open = expanded.has(entry.id);
      heading = document.createElement('summary');
      heading.textContent = entry.text || 'Tool activity';
      container.append(heading);
      container.addEventListener('toggle', () => container.open ? expanded.add(entry.id) : expanded.delete(entry.id));
    } else {
      heading = document.createElement('strong');
      heading.textContent = entry.kind === 'user'
        ? 'You'
        : entry.item_type === 'plan'
          ? 'Codex · Plan'
          : entry.kind === 'assistant'
            ? 'Codex'
            : 'Session';
      container.append(heading);
    }
    const content = document.createElement('pre');
    const bodyText = isActivity ? (entry.details || entry.text || '') : (entry.text || '');
    content.textContent = bodyText;
    container.append(content);
    const refPaths = paths(entry);
    for (const path of refPaths) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'codex-ide-path';
      button.textContent = 'Preview ' + path;
      button.addEventListener('click', () => { if (lease === session) void showFile(path); });
      container.append(button);
    }
    return {
      node: container,
      heading,
      content,
      isActivity,
      text: entry.text || '',
      details: entry.details || '',
      itemType: entry.item_type || '',
      pathSig: refPaths.join('\0'),
    };
  }
  function render(view) {
    if (!view || !Number.isInteger(view.lease) || !view.snapshot) throw Error('Invalid Codex session response.');
    if (lease !== null && lease !== view.lease) return;
    if (snapshot && snapshot.revision > view.snapshot.revision) return;
    const prevThread = snapshot?.thread_id ?? null;
    lease = view.lease; snapshot = view.snapshot;
    if (prevThread !== (snapshot.thread_id ?? null)) clearPreview();
    root.textContent = snapshot.root;
    setStatus(snapshot.error ?? snapshot.status, Boolean(snapshot.error));
    if (meta) {
      meta.hidden = !snapshot.token_summary;
      meta.textContent = snapshot.token_summary || '';
    }
    if (plan) {
      plan.hidden = !snapshot.active_plan;
      plan.textContent = snapshot.active_plan || '';
    }
    const wasBottom = items.scrollHeight - items.scrollTop - items.clientHeight < 60, top = items.scrollTop;
    const retained = new Set();
    const nextOrder = [];
    const nextNodes = [];
    let structureChanged = false;
    for (let idx = 0; idx < snapshot.entries.length; idx++) {
      const entry = snapshot.entries[idx];
      const key = entry.id > 0 ? `id:${entry.id}` : `pending:${idx}:${entry.kind}`;
      if (entry.kind === 'activity') retained.add(entry.id);
      nextOrder.push(key);
      const refPaths = paths(entry);
      const pathSig = refPaths.join('\0');
      const cached = entryCache.get(key);
      if (cached && cached.isActivity === (entry.kind === 'activity') && cached.pathSig === pathSig && cached.itemType === (entry.item_type || '')) {
        // Update text/details in place so text selection and focus in earlier entries survive streaming.
        if (cached.isActivity && cached.text !== (entry.text || '')) {
          cached.heading.textContent = entry.text || 'Tool activity';
          cached.text = entry.text || '';
        }
        const nextBody = cached.isActivity ? (entry.details || entry.text || '') : (entry.text || '');
        if (cached.content.textContent !== nextBody) {
          cached.content.textContent = nextBody;
          cached.text = entry.text || '';
          cached.details = entry.details || '';
        }
        if (cached.isActivity) cached.node.open = expanded.has(entry.id);
        nextNodes.push(cached.node);
      } else {
        const built = buildEntryNode(entry, lease);
        entryCache.set(key, built);
        nextNodes.push(built.node);
        structureChanged = true;
      }
    }
    if (!structureChanged && nextOrder.length === renderedOrder.length) {
      for (let i = 0; i < nextOrder.length; i++) {
        if (nextOrder[i] !== renderedOrder[i]) { structureChanged = true; break; }
      }
    } else {
      structureChanged = true;
    }
    if (structureChanged) {
      items.replaceChildren(...nextNodes);
      renderedOrder = nextOrder;
      const keepKeys = new Set(nextOrder);
      for (const k of entryCache.keys()) if (!keepKeys.has(k)) entryCache.delete(k);
    }
    for (const id of expanded) if (!retained.has(id)) expanded.delete(id);
    const nextThreadSig = snapshot.threads.map(t => `${t.id}\0${t.title || t.id}`).join('\n');
    if (nextThreadSig !== threadSignature || threads.children.length === 0) {
      threadSignature = nextThreadSig;
      threads.replaceChildren();
      const placeholder = document.createElement('option');
      placeholder.value = ''; placeholder.textContent = 'Project conversations';
      threads.append(placeholder);
      for (const thread of snapshot.threads) {
        const option = document.createElement('option');
        option.value = thread.id; option.textContent = thread.title || thread.id;
        threads.append(option);
      }
    }
    threads.value = snapshot.thread_id ?? '';
    approval.hidden = !snapshot.approval;
    const pendingCount = snapshot.approvals_pending || (snapshot.approval ? 1 : 0);
    if (approvalTitle) {
      approvalTitle.textContent = pendingCount > 1
        ? `Approval required (1 / ${pendingCount})`
        : 'Approval required';
    }
    approvalText.textContent = formatApproval(snapshot.approval, pendingCount);
    if (wasBottom) items.scrollTop = items.scrollHeight; else items.scrollTop = top;
    controls(); schedule();
  }
  async function act(action, extra = {}) {
    if (lease === null || busy) return false;
    const at = ticket, session = lease;
    busy = true; controls();
    try {
      const next = await invoke('codex_ide_action', {lease:session, operation:{action, ...extra}});
      if (at !== ticket || session !== lease) return false;
      pollFailures = 0;
      render(next);
      return true;
    } catch (e) { if (at === ticket) error(e); return false; }
    finally { if (at === ticket) { busy = false; controls(); schedule(); } }
  }
  function hidePanel() {
    panel.hidden = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    controls();
    open.focus();
  }
  open.addEventListener('click', () => {
    if (!panel.hidden && lease !== null) {
      hidePanel();
      return;
    }
    panel.hidden = false;
    controls();
    if (lease !== null && !input.disabled) input.focus();
    else choose.focus();
    schedule();
  });
  hide?.addEventListener('click', hidePanel);
  panel.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !event.isComposing) {
      if (!preview.hidden) {
        event.preventDefault();
        clearPreview();
      } else {
        event.preventDefault();
        hidePanel();
      }
    }
  });
  document.addEventListener?.('visibilitychange', () => {
    if (!document.hidden && lease !== null && !panel.hidden && !polling) {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      void poll();
    }
  });
  choose.addEventListener('click', async () => {
    if (busy || lease !== null) return;
    const at = ++ticket; busy = true; controls(); setStatus('Choose the local project to authorize.');
    try {
      const next = await invoke('codex_ide_open', {});
      if (at === ticket) { pollFailures = 0; render(next); }
    } catch (e) { if (at === ticket) error(e); }
    finally { if (at === ticket) { busy = false; controls(); schedule(); } }
  });
  close.addEventListener('click', async () => {
    const active = lease;
    const closing = ++ticket; previewTicket++; lease = snapshot = null; busy = true;
    pollFailures = 0; threadSignature = ''; renderedOrder = []; entryCache.clear();
    if (timer !== null) clearTimeout(timer);
    timer = null; panel.hidden = true; items.replaceChildren(); previewBody.replaceChildren(); preview.hidden = true;
    threads.replaceChildren(); threads.value = '';
    root.textContent = 'No workspace selected';
    setStatus('Choose a workspace to connect.');
    if (meta) { meta.hidden = true; meta.textContent = ''; }
    if (plan) { plan.hidden = true; plan.textContent = ''; }
    approval.hidden = true; approvalText.textContent = '';
    input.value = ''; expanded.clear(); controls(); open.focus();
    try { await invoke('codex_ide_close', {lease:active}); } catch (e) { error(e); }
    finally { if (ticket === closing) { busy = false; controls(); } }
  });
  get('preview-close').addEventListener('click', clearPreview);
  get('form').addEventListener('submit', async event => {
    event.preventDefault();
    const text = input.value;
    if (!text.trim() || send.disabled) return;
    if (await act('send', {text})) { if (input.value === text) input.value = ''; }
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault(); get('form').requestSubmit();
    }
  });
  fresh.addEventListener('click', () => { clearPreview(); void act('new'); });
  refresh?.addEventListener('click', () => { void act('refresh'); });
  older?.addEventListener('click', () => { void act('older'); });
  threads.addEventListener('change', async () => {
    if (!threads.value) return;
    clearPreview();
    const ok = await act('resume', {thread:threads.value});
    if (!ok) threads.value = snapshot?.thread_id ?? '';
  });
  interrupt.addEventListener('click', () => { void act('interrupt'); });
  for (const [button, allowed] of [[allow,true],[deny,false]]) button.addEventListener('click', () => {
    if (snapshot?.approval) void act('decide', {token:snapshot.approval.token, allow:allowed});
  });
  controls();
  return {render};
}
