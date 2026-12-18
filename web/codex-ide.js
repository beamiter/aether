import {codexReferences} from './codex-reader.js';

export function installCodexIde(document, invoke) {
  const panel = document.querySelector('#codex-ide-panel');
  if (!panel?.ownerDocument) return;
  const get = id => document.querySelector('#codex-ide-' + id);
  const open = document.querySelector('#codex-ide-open');
  const choose = get('choose'), close = get('close'), send = get('send'), input = get('input');
  const status = get('status'), root = get('root'), items = get('entries'), approval = get('approval');
  const allow = get('allow'), deny = get('deny'), interrupt = get('interrupt'), fresh = get('new');
  const threads = get('threads'), preview = get('preview'), previewBody = get('preview-body');
  let lease = null, snapshot = null, busy = false, ticket = 0, timer = null, polling = false, previewTicket = 0;
  const expanded = new Set();
  function schedule() {
    if (timer !== null || lease === null || panel.hidden || polling) return;
    timer = setTimeout(poll, document.hidden ? 1000 : 100);
  }
  function controls() {
    const ready = !!snapshot?.ready && !snapshot?.running && !busy;
    choose.disabled = busy || lease !== null;
    send.disabled = !ready;input.disabled = !ready;
    fresh.disabled = !ready;threads.disabled = !ready;
    interrupt.disabled = busy || !snapshot?.running;
    allow.disabled = deny.disabled = busy || !snapshot?.approval;
    open.setAttribute('aria-expanded', String(!panel.hidden));
  }
  function error(e) {status.textContent = String(e?.message ?? e);}
  async function poll() {
    timer = null;
    if (lease === null || panel.hidden || polling) return;
    const at = ticket, active = lease;
    polling = true;
    try {
      const next = await invoke('codex_ide_snapshot', {lease:active, revision:snapshot?.revision ?? null});
      if (at === ticket && active === lease && next) render(next);
    } catch (e) {if (at === ticket) error(e);}
    finally {polling = false;if (at === ticket) schedule();}
  }
  function paths(entry) {
    const text = entry.text + '\n' + entry.details;
    const explicit = [...text.matchAll(/!?\[[^\]\n]*\]\(([^)\s]+)\)/g)]
      .map(match => match[1]).filter(path => !/^[a-z][a-z0-9+.-]*:/i.test(path) && !path.includes('\0'));
    return [...new Set([...explicit, ...(Array.isArray(entry.paths) ? entry.paths.filter(p => typeof p === 'string') : []),
      ...codexReferences(entry.text + '\n' + entry.details).map(r => r.path)])].slice(0, 32);
  }
  async function showFile(path) {
    if (lease === null) return;
    const at = ++previewTicket, session = lease;
    preview.hidden = false;previewBody.replaceChildren();get('preview-title').textContent = path;
    const pending = document.createElement('p');pending.textContent = 'Loading workspace file…';previewBody.append(pending);
    try {
      const file = await invoke('codex_ide_preview', {lease:session, path});
      if (at !== previewTicket || session !== lease) return;
      previewBody.replaceChildren();
      if (file.mime === 'text/plain' && typeof file.text === 'string') {
        const pre = document.createElement('pre');pre.textContent = file.text;previewBody.append(pre);
      } else if (['image/png','image/jpeg','image/gif','image/webp'].includes(file.mime) &&
                 Array.isArray(file.bytes) && file.bytes.length <= 8 * 1024 * 1024 &&
                 file.bytes.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) {
        const chunks = [];
        for (let i = 0; i < file.bytes.length; i += 16384)
          chunks.push(String.fromCharCode(...file.bytes.slice(i, i + 16384)));
        const img = document.createElement('img');img.alt = path;
        img.src = 'data:' + file.mime + ';base64,' + btoa(chunks.join(''));
        previewBody.append(img);
      } else throw Error('Unsupported workspace preview.');
    } catch (e) {
      if (at !== previewTicket || session !== lease) return;
      const message = document.createElement('p');message.textContent = String(e?.message ?? e);
      previewBody.replaceChildren(message);
    }
  }
  function render(view) {
    if (!view || !Number.isInteger(view.lease) || !view.snapshot) throw Error('Invalid Codex session response.');
    if (lease !== null && lease !== view.lease) return;
    if (snapshot && snapshot.revision > view.snapshot.revision) return;
    lease = view.lease;snapshot = view.snapshot;
    root.textContent = snapshot.root;
    status.textContent = snapshot.error ?? snapshot.status;
    const wasBottom = items.scrollHeight - items.scrollTop - items.clientHeight < 60, top = items.scrollTop;
    items.replaceChildren();
    const retained = new Set();
    for (const entry of snapshot.entries) {
      let container = document.createElement('article');
      container.className = 'codex-ide-entry codex-ide-' + (['user','assistant','activity','notice'].includes(entry.kind) ? entry.kind : 'notice');
      if (entry.kind === 'activity') {
        container = document.createElement('details');container.className = 'codex-ide-entry codex-ide-activity';
        retained.add(entry.id);container.open = expanded.has(entry.id);
        const summary = document.createElement('summary');summary.textContent = entry.text || 'Tool activity';
        container.append(summary);
        container.addEventListener('toggle', () => container.open ? expanded.add(entry.id) : expanded.delete(entry.id));
      } else {
        const author = document.createElement('strong');author.textContent = entry.kind === 'user' ? 'You' : entry.kind === 'assistant' ? 'Codex' : 'Session';
        container.append(author);
      }
      const content = document.createElement('pre');
      content.textContent = entry.kind === 'activity' ? entry.details || entry.text : entry.text;
      container.append(content);
      for (const path of paths(entry)) {
        const button = document.createElement('button');button.type = 'button';button.textContent = 'Preview ' + path;
        const session = lease;
        button.addEventListener('click', () => {if (lease === session) void showFile(path);});
        container.append(button);
      }
      items.append(container);
    }
    for (const id of expanded) if (!retained.has(id)) expanded.delete(id);
    threads.replaceChildren();
    const placeholder = document.createElement('option');placeholder.value = '';placeholder.textContent = 'Project conversations';
    threads.append(placeholder);
    for (const thread of snapshot.threads) {
      const option = document.createElement('option');option.value = thread.id;option.textContent = thread.title || thread.id;
      threads.append(option);
    }
    threads.value = snapshot.thread_id ?? '';
    approval.hidden = !snapshot.approval;
    get('approval-text').textContent = snapshot.approval ? snapshot.approval.kind + '\n' + snapshot.approval.text : '';
    if (wasBottom) items.scrollTop = items.scrollHeight;else items.scrollTop = top;
    controls();schedule();
  }
  async function act(action, extra = {}) {
    if (lease === null || busy) return;
    const at = ticket, session = lease;
    busy = true;controls();
    try {
      const next = await invoke('codex_ide_action', {lease:session,operation:{action,...extra}});
      if (at !== ticket || session !== lease) return;
      render(next);
      return true;
    } catch (e) {if (at === ticket) error(e);return false;}
    finally {if (at === ticket) {busy = false;controls();schedule();}}
  }
  open.addEventListener('click', () => {panel.hidden = false;controls();choose.focus();schedule();});
  choose.addEventListener('click', async () => {
    if (busy || lease !== null) return;
    const at = ++ticket;busy = true;controls();status.textContent = 'Choose the local project to authorize.';
    try {
      const next = await invoke('codex_ide_open', {});
      if (at === ticket) render(next);
    } catch (e) {if (at === ticket) error(e);}
    finally {if (at === ticket) {busy = false;controls();schedule();}}
  });
  close.addEventListener('click', async () => {
    const active = lease;
    const closing = ++ticket;previewTicket++;lease = snapshot = null;busy = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;panel.hidden = true;items.replaceChildren();previewBody.replaceChildren();preview.hidden = true;
    approval.hidden = true;input.value = '';expanded.clear();controls();open.focus();
    try {await invoke('codex_ide_close', {lease:active});} catch (e) {error(e);}
    finally {if (ticket === closing) {busy = false;controls();}}
  });
  get('preview-close').addEventListener('click', () => {previewTicket++;preview.hidden = true;previewBody.replaceChildren();});
  get('form').addEventListener('submit', async event => {
    event.preventDefault();
    const text = input.value;
    if (!text.trim() || send.disabled) return;
    if (await act('send', {text})) {if (input.value === text) input.value = '';}
  });
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && !event.isComposing) {
      event.preventDefault();get('form').requestSubmit();
    }
  });
  fresh.addEventListener('click', () => {void act('new');});
  threads.addEventListener('change', () => {if (threads.value) void act('resume', {thread:threads.value});});
  interrupt.addEventListener('click', () => {void act('interrupt');});
  for (const [button, allowed] of [[allow,true],[deny,false]]) button.addEventListener('click', () => {
    if (snapshot?.approval) void act('decide', {token:snapshot.approval.token,allow:allowed});
  });
  controls();
  return {render};
}
