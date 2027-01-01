import {workspaceView} from './workspace-views.js';
import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';

const pageSize = 32;
const panels = new Map([['Api','workspace-api'], ['Cli','agent-workspace'], ['Task','workspace-native']]);
const kinds = {Api:'API', Cli:'CLI', Task:'Task'};
const prefix = {Api:'jterm:api:', Cli:'jterm:cli:v1:', Task:'jterm:task:'};
const idLimits = {Api:4096, Cli:32768, Task:16384};
const text = (value, limit) => typeof value === 'string' && value.length <= limit;
const label = (value, limit) => text(value,limit) && !/[\p{Cc}\p{Bidi_Control}]/u.test(value);
const count = n => Number.isInteger(n) && n >= 0 && n <= 4096;
const sameSource = (a,b) => a.id === b.id && a.kind === b.kind && a.provider === b.provider;

export function navigationPage(page) {
  const ids = new Set();
  if (!Number.isInteger(page?.generation) || page.generation < 1 || page.generation > 0xffffffff ||
      !count(page.total) || !count(page.offset) || page.offset % pageSize ||
      (page.offset && page.offset >= page.total) || !count(page.running) || !count(page.attention) ||
      !Array.isArray(page.projects) || page.projects.length > 256 ||
      page.projects.some(path => !label(path,8192) || !path.length) ||
      new Set(page.projects).size !== page.projects.length ||
      !Array.isArray(page.rows) || page.rows.length !== Math.min(pageSize,page.total-page.offset)) {
    throw new Error('Invalid Workspace page.');
  }
  for (const row of page.rows) {
    if (!panels.has(row?.kind) || !text(row.id,32768) || !row.id || ids.has(row.id) ||
        (row.live_epoch !== undefined && (row.kind !== 'Cli' || typeof row.live_epoch !== 'string' ||
          !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(row.live_epoch))) ||
        (row.available && (!row.id.startsWith(prefix[row.kind]) || row.id.length <= prefix[row.kind].length ||
          row.id.length > idLimits[row.kind] || row.archived)) ||
        !label(row.title,512) || !label(row.directory,512) || !label(row.provider,128) || !label(row.status,160) ||
        ['attention','running','archived','pinned','available'].some(key => typeof row[key] !== 'boolean')) {
      throw new Error('Invalid Workspace entry.');
    }
    ids.add(row.id);
  }
  return page;
}

// Serialize host calls. A later filter can supersede an earlier result, but it
// must use the generation produced by any intervening refresh or mutation.
export function navigationClient(invoke) {
  let generation = null, newest = 0, serial = 0, pending = false;
  return async (action, filters) => {
    if (pending) throw new Error('Workspace request already in progress.');
    if (action.operation === 'filter') {
      action = generation === null ? {operation:'refresh'} : {...action,generation};
    }
    if (action.operation === 'organize' && (!generation || action.generation !== generation)) {
      throw new Error('The conversation list has changed. Refresh and try again.');
    }
    if (serial >= 0xffffffff) throw new Error('Workspace request counter exhausted.');
    if (action.operation !== 'filter') generation = null;
    const request = ++serial;
    pending = true;
    try {
      const result = await invoke('workspace_navigation', {request,action,filters});
      // An invalid receipt retires the previous generation. A rejected filter
      // (e.g. a half-typed query) can still reuse the current snapshot.
      const expected = generation;
      generation = null;
      if (result?.request !== request) throw new Error('Stale Workspace response.');
      const page = navigationPage(result.value);
      if (expected ? page.generation !== expected : page.generation <= newest) {
        throw new Error('Stale Workspace response.');
      }
      newest = generation = page.generation;
      return page;
    } finally { pending = false; }
  };
}

export function installWorkspaceNavigation(document, {invoke, showTool, read, write, chatVisible = () => false}) {
  const get = id => document.getElementById(id);
  const win = document.defaultView;
  const call = navigationClient(invoke);
  const library = get('workspace-library'), toggle = get('toggle-agent'), refresh = get('library-refresh');
  const query = get('library-query'), pinned = get('library-pinned'), project = get('library-project');
  const kind = get('library-kind'), archive = get('library-archive'), reset = get('library-reset');
  const codex = get('library-codex');
  const activities = [...library.querySelectorAll('[data-activity]')];
  const list = get('library-rows'), status = get('library-status'), enabled = get('agent-enabled');
  const dialog = get('conversation-actions'), name = get('conversation-name'), note = get('conversation-note');
  const pin = get('conversation-pin'), move = get('conversation-archive');
  const revert = get('conversation-revert'), draftNote = get('conversation-draft');
  let activity = 'all', offset = 0, onlyPinned = false, page = null;
  // The empty string is a real scope ("All types"). Only null means off.
  let kindBeforeCodex = null;
  let projectOptions = null;
  let operation = null, busy = false, selection = null, timer = null, ready = false, lastSync = 0;
  let items = [], filtering = false, loadFailed = false, afterResults = null, opening = null;
  const entries = new Map();
  const nameDrafts = new Map();
  let entryNumber = 0;
  const visible = () => ready && !library.hidden;
  const active = row => workspaceView(document,row.kind)?.current() === row.id;
  // A debounced filter or catalog sync can run in the middle of preedit.
  // Only a completed input can change the text sent to the shared host.
  let committedQuery = query.value;
  const input = bindFilterInput(query,() => {
    if (!visible() || query.value === committedQuery) return;
    committedQuery = query.value;
    filter(140);
  },cancelChoice);
  const canChoose = () => visible() && !input.composing && query.value === committedQuery;
  const filters = () => ({query:committedQuery, project:project.value || null, kind:kind.value || null,
    ...(kindBeforeCodex !== null && {codex_cli:true}),
    library:archive.value, pinned:onlyPinned, activity, offset});
  const filtered = () => !!(committedQuery || project.value || kind.value || onlyPinned ||
    archive.value !== 'active' || activity !== 'all');

  function updateButtons() {
    pinned.setAttribute('aria-pressed',String(onlyPinned));
    codex.setAttribute('aria-pressed',String(kindBeforeCodex !== null));
    codex.title = kindBeforeCodex === null ? 'Show Codex CLI conversations' : 'Restore previous conversation type';
    for (const button of activities) button.setAttribute('aria-pressed',String(button.dataset.activity === activity));
    reset.hidden = !filtered();
    library.setAttribute('aria-busy',String(busy || !!operation));
    refresh.disabled = !ready || busy;
    get('library-previous').disabled = busy || !!operation || !page?.offset;
    get('library-next').disabled = busy || !!operation || !page || page.offset+pageSize >= page.total;
  }

  function markActive() {
    const center = get('terminal-tools').dataset.center ?? (chatVisible() ? 'workspace-api' : undefined);
    for (const {button,row} of items) {
      if (center === panels.get(row.kind) && active(row)) button.setAttribute('aria-current','page');
      else button.removeAttribute('aria-current');
    }
  }

  async function open(kind, row = null, block = null) {
    const view = workspaceView(document, kind);
    if (!view || (row && (!row.available || !page?.rows.includes(row) || busy || operation))) return;
    const target = panels.get(kind);
    const origin = showTool(target);
    if (!origin) return;
    const request = {};
    const previous = view.current();
    opening = request;
    try {
      const context = kind === 'Api' ? block : row && items.find(item => item.row === row)?.context;
      await view.open(row?.id ?? null, page?.generation, origin, context);
      markActive();
      const displayed = get('terminal-tools').dataset.center === target || (kind === 'Api' && chatVisible());
      if (opening !== request || document.activeElement !== origin || !displayed) return;
      if (row && !active(row)) return;
      // Creation can stop at an unsaved draft or a busy controller. Never
      // move the user's keyboard into the conversation they tried to leave.
      if (!row && (kind === 'Api' ? !view.current() || view.current() === previous : !!view.current())) return;
      const focus = {Api:'chat-draft',Cli:'workspace-input',Task:row?'native-task-title':'native-repository'};
      get(focus[kind])?.focus();
    } catch {
      if (opening === request) status.textContent = 'Could not open this conversation. Refresh and try again.';
    }
  }

  // Enter can arrive before the debounce timer or an in-flight filter ends.
  // A click during a sync follows its exact ID even if the host reorders rows.
  function whenSettled(callback) {
    if (!canChoose()) return;
    if (!busy && !operation) { callback(); return; }
    afterResults = callback;
    win.clearTimeout(timer);
    timer = null;
    void drain();
  }
  function cancelChoice() { afterResults = null; }
  document.addEventListener('pointerdown',cancelChoice,true);
  document.addEventListener('keydown',event => { if (!event.repeat) cancelChoice(); },true);
  win.addEventListener('blur',cancelChoice);
  function choose(row, manage, origin) {
    if (!page?.rows.includes(row)) return;
    whenSettled(() => {
      if (origin && document.activeElement !== origin) return;
      const current = items.find(item => sameSource(item.row,row));
      if (!current) return;
      if (!manage && row.kind === 'Cli' && (row.live_epoch !== current.row.live_epoch || row.running !== current.row.running)) {
        status.textContent = 'This CLI runtime changed. Select it again to open the current session.';
        return;
      }
      if (manage) details(current.row,current.label);
      else void open(current.row.kind,current.row);
    });
  }

  // A rename belongs to a canonical source. Keep a bounded, local draft
  // across a sync, a failed receipt or a different organization operation.
  function showDraft(row) {
    const saved = nameDrafts.get(row.id);
    const draft = saved && sameSource(saved,row) && saved.value !== row.title ? saved : null;
    if (!draft) nameDrafts.delete(row.id);
    revert.hidden = !draft;
    draftNote.textContent = !draft ? '' : draft.base !== row.title
      ? 'This name changed elsewhere. Review your draft or use the current name.'
      : 'Unsaved name · kept for this conversation in this window.';
    return draft?.value ?? row.title;
  }
  function rememberDraft() {
    if (!selection || !dialog.open) return;
    const {row} = selection;
    const previous = nameDrafts.get(row.id);
    nameDrafts.delete(row.id);
    if (name.value !== row.title) {
      nameDrafts.set(row.id,{id:row.id,kind:row.kind,provider:row.provider,
        base:previous?.base ?? row.title,value:name.value});
      if (nameDrafts.size > 64) nameDrafts.delete(nameDrafts.keys().next().value);
    }
    showDraft(row);
  }
  name.addEventListener('input',rememberDraft);
  revert.addEventListener('click',() => {
    if (!selection || !dialog.open) return;
    name.value = selection.row.title;
    rememberDraft();
    name.focus();
  });
  function details(row, label) {
    if (!page?.rows.includes(row) || busy || operation || dialog.open) return;
    selection = {row,generation:page.generation};
    name.value = showDraft(row);
    pin.textContent = row.pinned ? 'Unpin' : 'Pin';
    move.textContent = row.archived ? 'Restore' : 'Archive';
    move.disabled = row.running || active(row);
    note.textContent = move.disabled ? 'Detach this view and finish running work before archiving.' : '';
    get('conversation-description').textContent = [label, row.directory].filter(Boolean).join(' · ');
    dialog.showModal();
  }

  function render() {
    filtering = loadFailed = false;
    const focused = document.activeElement;
    const previouslyFocused = items.find(({item}) => item.contains(focused));
    const previousOffset = list.scrollTop;
    // Sync can move a focused conversation between distant positions. Keep
    // its visible row anchored, unless the user already scrolled away.
    const rowTop = entry => entry.item.offsetTop - items[0].item.offsetTop;
    const anchor = previouslyFocused && rowTop(previouslyFocused) - previousOffset;
    const anchored = previouslyFocused && anchor < list.clientHeight && anchor + previouslyFocused.item.offsetHeight > 0;
    const projects = page.projects.slice();
    if (project.value && !projects.includes(project.value)) projects.unshift(project.value);
    // A search or scope change normally leaves all project choices intact.
    // Keep the existing select and its options across those filter receipts.
    if (projects.length !== projectOptions?.length || projects.some((path,i) => path !== projectOptions[i])) {
      const path = project.value;
      project.replaceChildren(...['',...projects].map(path => {
        const option = document.createElement('option');
        option.value = path;
        option.textContent = path || 'All projects';
        return option;
      }));
      project.value = path;
      projectOptions = projects;
    }
    get('library-running').textContent = page.running || '';
    get('library-attention').textContent = page.attention || '';
    offset = page.offset;
    get('library-pages').hidden = page.total <= pageSize;
    get('library-count').textContent = `${offset+1}–${offset+page.rows.length} of ${page.total}`;
    status.textContent = page.total ? '' : filtered() ? 'No matching conversations.' : 'No conversations yet.';
    const labels = page.rows.map(row => [row.provider || kinds[row.kind], row.title || 'Untitled'].join(' · '));
    items = page.rows.map((row,index) => {
      const item = document.createElement('li');
      const button = document.createElement('button'), more = document.createElement('button');
      button.type = more.type = 'button';
      button.className = 'library-open';
      more.className = 'library-more';
      const title = document.createElement('strong'), detail = document.createElement('small');
      // Disambiguate equal titles without showing source IDs or profile paths.
      // Keep these labels through filtering, pinning and nearby page changes.
      if (entries.has(row.id)) {
        const number = entries.get(row.id);
        entries.delete(row.id);
        entries.set(row.id,number);
      } else if (labels.indexOf(labels[index]) !== labels.lastIndexOf(labels[index])) {
        entries.set(row.id,++entryNumber);
      }
      const position = entries.has(row.id) ? `Entry ${entries.get(row.id)} · ` : '';
      const state = row.archived ? 'Archived' : row.attention ? 'Needs you' : row.status;
      title.textContent = (row.pinned ? '★ ' : '') + position + (row.title || 'Untitled');
      detail.textContent = [row.provider || kinds[row.kind],state].filter(Boolean).join(' · ');
      const label = `${title.textContent} · ${detail.textContent}`;
      button.title = [label,row.directory, row.archived ? 'Restore to open' :
        row.available ? '' : 'Unavailable on this host'].filter(Boolean).join('\n');
      button.disabled = !row.available;
      item.dataset.state = row.attention ? 'attention' : row.running ? 'running' : 'idle';
      button.append(title,detail);
      more.textContent = '…';
      more.title = `Manage ${label}`;
      more.setAttribute('aria-label',more.title);
      more.setAttribute('aria-haspopup','dialog');
      button.addEventListener('click',() => choose(row,false));
      more.addEventListener('click',() => choose(row,true));
      item.addEventListener('contextmenu', event => { event.preventDefault(); choose(row,true); });
      item.append(button,more);
      const context = [position + (row.title || 'Untitled'), row.provider, row.directory].filter(Boolean).join(' · ');
      if (row.kind === 'Cli' && active(row)) workspaceView(document,'Cli').updateContext?.(row.id,context);
      return {row,item,button,more,label,context};
    });
    while (entries.size > pageSize*4) entries.delete(entries.keys().next().value);
    list.replaceChildren(...items.map(entry => entry.item));
    const next = previouslyFocused && items.find(({row}) => sameSource(row,previouslyFocused.row));
    list.scrollTop = anchored && next ? rowTop(next) - anchor : previousOffset;
    markActive();
    if (previouslyFocused) {
      const manage = previouslyFocused.more === focused;
      // Returning to search here would make a following Enter open an
      // unrelated first result if the focused conversation disappeared.
      let target = items.length ? list : query;
      if (next) target = manage || next.button.disabled ? next.more : next.button;
      else if (items.length) list.tabIndex = -1;
      target.focus({preventScroll:true});
    }
  }

  async function drain() {
    if (!visible() || busy || !operation || timer !== null || dialog.open) return;
    const action = operation;
    const rename = action.change?.field === 'rename' && page?.rows.find(row => row.id === action.id);
    operation = null;
    busy = true;
    if (!page) status.textContent = 'Loading conversations…';
    updateButtons();
    try {
      const result = await call(action,filters());
      if (action.operation !== 'filter') lastSync = Date.now();
      if (!operation && visible()) { page = result; render(); }
      if (rename) {
        const draft = nameDrafts.get(rename.id);
        const updated = result.rows.find(row=>sameSource(row,rename));
        if (draft && sameSource(draft,rename) && draft.value.trim() === action.change.value &&
            (!updated || updated.title === action.change.value)) nameDrafts.delete(rename.id);
        workspaceView(document,rename.kind)?.renamed?.(rename.id);
      }
    } catch (error) {
      if (operation || !visible()) return;
      cancelChoice();
      loadFailed = true;
      page = null;
      items = [];
      if (list.contains(document.activeElement)) query.focus();
      list.replaceChildren();
      get('library-pages').hidden = true;
      get('library-running').textContent = get('library-attention').textContent = '';
      const message = String(error?.message ?? error).slice(0,320);
      status.textContent = [message,'Press Enter in search to refresh the list.'].filter(Boolean).join(' · ');
    } finally {
      busy = false;
      updateButtons();
      if (operation) void drain();
      else if (afterResults) {
        const choice = afterResults;
        cancelChoice();
        if (canChoose()) choice();
      }
    }
  }

  function schedule(next, delay = 0) {
    if (!visible()) return;
    const priority = {filter:1,sync:2,refresh:3,organize:4};
    if (!operation || priority[next.operation] > priority[operation.operation]) operation = next;
    win.clearTimeout(timer);
    timer = null;
    if (delay && !afterResults) timer = win.setTimeout(() => { timer = null; void drain(); },delay);
    updateButtons();
    void drain();
  }

  function setVisible(on, save = false, deferRefresh = false) {
    // Discard preedit and any final input delivered while hidden.
    if (!on || library.hidden) setQuery(committedQuery);
    library.hidden = !on;
    toggle.setAttribute('aria-expanded',String(on));
    enabled.checked = on;
    if (save) write('aether.agent-workspace',on ? '1' : '0');
    if (on) {
      // Discovery can spawn a session host. Give PTY startup the same
      // head start as a background sync, keeping the pending action in
      // the normal queue so search, refresh or hiding can supersede it.
      if (deferRefresh) status.textContent = 'Loading conversations…';
      schedule({operation:'refresh'},deferRefresh ? 180 : 0);
    } else {
      win.clearTimeout(timer);
      cancelChoice();
      loadFailed = false;
      timer = operation = page = null;
      items = [];
      entries.clear();
      entryNumber = 0;
      list.replaceChildren();
      get('library-pages').hidden = true;
      get('library-running').textContent = get('library-attention').textContent = '';
      status.textContent = '';
    }
    updateButtons();
  }

  function filter(delay = 0, start = 0) {
    cancelChoice();
    loadFailed = false;
    filtering = true;
    offset = start;
    list.scrollTop = 0;
    schedule({operation:'filter'},delay);
  }
  function organize(field,value) {
    if (!dialog.open || !selection || busy) return;
    const {row,generation} = selection;
    if (field === 'archive' && (row.running || active(row))) return;
    if (field === 'rename' && (!value || new TextEncoder().encode(value).length > 256)) {
      note.textContent = 'Choose a visible name of up to 256 bytes.';
      name.focus();
      return;
    }
    rememberDraft();
    dialog.close();
    schedule({operation:'organize',id:row.id,generation,change:{field,value}});
  }
  pin.addEventListener('click', () => organize('pin',!selection?.row.pinned));
  move.addEventListener('click', () => organize('archive',!selection?.row.archived));
  get('conversation-rename').addEventListener('submit', event => {
    event.preventDefault();
    organize('rename',name.value.trim());
  });
  get('conversation-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { if (!dialog.open) { selection = null; void drain(); } });
  function flushDiscovery() {
    if (timer !== null && operation?.operation === 'refresh') {
      win.clearTimeout(timer);
      timer = null;
      void drain();
    }
  }
  library.addEventListener('focusin',flushDiscovery);
  toggle.addEventListener('click', () => setVisible(library.hidden,true));
  enabled.addEventListener('change', () => setVisible(enabled.checked,true));
  refresh.addEventListener('click', () => {
    const focused = document.activeElement === refresh;
    setVisible(true);
    if (focused) query.focus();
  });
  for (const field of [project,archive]) field.addEventListener('change', () => filter());
  kind.addEventListener('change',() => { kindBeforeCodex = null; filter(); });
  function setCodexScope(on) {
    if (on === (kindBeforeCodex !== null)) return;
    const previous = kind.value;
    kind.value = on ? 'Cli' : kindBeforeCodex;
    kindBeforeCodex = on ? previous : null;
    filter();
  }
  codex.addEventListener('click',() => setCodexScope(kindBeforeCodex === null));
  pinned.addEventListener('click',() => {onlyPinned = !onlyPinned; filter();});
  for (const button of activities) button.addEventListener('click',() => {
    activity = button.dataset.activity;
    filter();
  });
  get('library-previous').addEventListener('click',() => filter(0,offset-pageSize));
  get('library-next').addEventListener('click',() => filter(0,offset+pageSize));
  function setQuery(value) {
    input.reset();
    query.value = value;
    committedQuery = query.value;
  }
  function resetFilters(search) {
    project.value = kind.value = '';
    kindBeforeCodex = null;
    setQuery(search);
    activity = 'all';
    archive.value = 'active';
    onlyPinned = false;
    offset = list.scrollTop = 0;
  }
  reset.addEventListener('click',() => {
    resetFilters('');
    filter();
    query.focus();
  });
  library.addEventListener('keydown',event => {
    if (!canChoose() || event.isComposing || event.keyCode === 229 || event.defaultPrevented ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const search = event.target === query;
    if (search && event.key === 'Escape' && query.value) {
      event.preventDefault();
      setQuery('');
      filter();
      return;
    }
    if (search && (event.key === 'Enter' || event.key === 'ArrowDown')) {
      event.preventDefault();
      if (event.repeat) return;
      const value = query.value, openFirst = event.key === 'Enter';
      // Retrying a failed list must not replay a mutation or open the
      // first conversation, even if Enter arrives twice before recovery.
      if (loadFailed && openFirst) {
        if (!busy && !operation) schedule({operation:'refresh'});
        return;
      }
      const select = () => {
        if (document.activeElement !== query || value !== query.value) return;
        if (openFirst) {
          const first = items.find(({button}) => !button.disabled);
          if (first) choose(first.row,false,query);
        } else if (items.length) (items[0].button.disabled ? items[0].more : items[0].button).focus();
      };
      // A background sync leaves the displayed results navigable. Only
      // activation waits for the updated source and generation in choose().
      if (page && !filtering) select();
      else whenSettled(select);
      return;
    }
    if (filtering || !list.contains(event.target)) return;
    const index = items.findIndex(({item}) => item.contains(event.target));
    if (event.key === 'ContextMenu' && index >= 0) {
      event.preventDefault();
      choose(items[index].row,true);
    } else if (['ArrowDown','ArrowUp','Home','End','PageUp','PageDown'].includes(event.key)) {
      event.preventDefault();
      const target = event.key === 'PageUp' || event.key === 'PageDown'
        ? pageIndex(items,index,event.key === 'PageDown' ? 1 : -1,list.clientHeight,entry => entry.item)
        : {Home:0,End:items.length-1,ArrowDown:index+1,ArrowUp:index-1}[event.key];
      const entry = items[target];
      if (entry) (entry.button.disabled ? entry.more : entry.button).focus();
      else if (event.key === 'ArrowUp') query.focus();
    }
  });
  for (const event of ['aether-workspace-catalog-changed','aether-workspace-attention-changed']) {
    document.addEventListener(event,() => {markActive(); schedule({operation:'sync'},180);});
  }
  win.addEventListener('focus',() => {
    if (lastSync && Date.now()-lastSync > 15000) schedule({operation:'sync'},180);
  });
  enabled.disabled = toggle.disabled = refresh.disabled = true;
  return {
    start(allowed, {deferRefresh = false} = {}) {
      ready = !!invoke && allowed;
      enabled.disabled = toggle.disabled = !ready;
      setVisible(ready && read('aether.agent-workspace') !== '0',false,deferRefresh);
      if (!ready) toggle.title = 'Agent Workspace sidebar is off for this launch';
    },
    open, markActive,
    find(search, {codexOnly = false} = {}) {
      if (!ready) return;
      cancelChoice();
      const supplied = typeof search === 'string';
      if (supplied) resetFilters(search);
      if (codexOnly) setCodexScope(true);
      if (library.hidden) setVisible(true,true);
      else if (supplied && !codexOnly) filter();
      flushDiscovery();
      query.focus();
      query.select();
    },
  };
}
