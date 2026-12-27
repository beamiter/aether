import {bindFilterInput} from './filter-input.js';

const normalize = text => text.normalize('NFKC').toLowerCase();
const identifier = value => typeof value === 'string' && value.length > 0 && value.length <= 64;
function validCatalog(next) {
  if (!Number.isInteger(next?.capacity) || next.capacity < 1 || next.capacity > 8 ||
      !Array.isArray(next.saved) || next.saved.length > next.capacity ||
      !Number.isInteger(next.unavailable) || next.unavailable < 0 || next.unavailable > 64) return false;
  const slots = new Set();
  for (const item of next.saved) {
    if (!identifier(item?.record?.slot) || !identifier(item.record.revision) || slots.has(item.record.slot) ||
        typeof item.title !== 'string' || item.title.length > 160 ||
        !Number.isSafeInteger(item.modified) || item.modified < 0 ||
        !Number.isInteger(item.limit) || item.limit < 1 || item.limit > 100 ||
        !Number.isInteger(item.used) || item.used < 0 || item.used > item.limit ||
        (item.shortened !== undefined && typeof item.shortened !== 'boolean')) return false;
    slots.add(item.record.slot);
  }
  return true;
}

// Only the native catalog can supply a slot and content revision. Neither
// identifier participates in search or appears in the document.
export function installSavedTasks(document, get, run) {
  const toggle = get('saved-toggle'), panel = get('saved'), list = get('saved-items');
  const save = get('shelve'), refresh = get('saved-refresh'), hint = get('saved-hint');
  const filters = get('saved-filters'), query = get('saved-query'), kind = get('saved-state');
  const clear = get('saved-clear'), count = get('saved-count');
  let catalog = null, entries = [], selected = null, state = {locked:true};
  let dismissed = false, focusNext = false;
  const input = bindFilterInput(query, applyFilters, () => update(state));

  function clearFilters() {
    input.reset();
    query.value = '';
    kind.value = 'all';
  }
  function reset() {
    catalog = selected = null;
    entries = [];
    focusNext = false;
    clearFilters();
    list.replaceChildren();
    count.textContent = hint.textContent = '';
    toggle.setAttribute?.('aria-expanded','false');
    filters.hidden = panel.hidden = true;
    update(state);
  }
  function chooseRemoval(target) {
    selected = target;
    for (const entry of entries) {
      const active = entry === selected;
      entry.resume.hidden = entry.remove.hidden = active;
      entry.confirm.hidden = entry.cancel.hidden = !active;
    }
    if (target) target.cancel.focus();
  }
  function update(next) {
    state = next;
    const {hasTurns,edited} = state;
    const locked = state.locked || input.composing;
    toggle.disabled = locked;
    if (!catalog) return;
    if (locked && selected) chooseRemoval(null);
    const full = entries.length >= catalog.capacity;
    save.disabled = locked || !hasTurns || edited || full;
    refresh.disabled = kind.disabled = clear.disabled = locked;
    query.disabled = state.locked;
    for (const {row,resume,remove,cancel,confirm} of entries) {
      resume.disabled = locked || row.hidden || edited || hasTurns;
      remove.disabled = cancel.disabled = confirm.disabled = locked || row.hidden;
    }
    const message = edited ? 'Keep or clear unsent edits before switching tasks.' :
      full ? 'Saved tasks full. Resume or remove one to make space.' :
      hasTurns ? 'Save this conversation to start an empty task.' :
      entries.length ? 'Resuming moves one task into this shell.' : 'No saved tasks.';
    const text = [entries.length + ' / ' + catalog.capacity, message,
      catalog.unavailable ? 'Some files could not be verified and were skipped.' : ''].filter(Boolean).join(' · ');
    if (hint.textContent !== text) hint.textContent = text;
    if (focusNext && !locked) {
      focusNext = false;
      if (document.activeElement === document.body || document.activeElement === toggle ||
          document.activeElement === refresh) (entries.length ? query : refresh).focus();
    }
  }

  function applyFilters() {
    if (!catalog || input.composing) return;
    chooseRemoval(null);
    const terms = normalize(query.value.slice(0,160)).split(/\s+/u).filter(Boolean);
    let visible = 0;
    for (const {row,title,partial,limit} of entries) {
      const match = kind.value === 'all' || kind.value === 'partial' && partial ||
        kind.value === 'limit' && limit || kind.value === 'remaining' && !limit;
      row.hidden = !match || !terms.every(term => title.includes(term));
      if (!row.hidden) visible++;
    }
    list.scrollTop = 0;
    clear.hidden = !query.value && kind.value === 'all';
    count.textContent = !entries.length ? '' : !visible ? 'No saved tasks match these filters.' :
      visible + ' of ' + entries.length + ' · Enter to focus a result, then Tab for actions.';
    update(state);
  }
  function clearAndFocus() {
    clearFilters();
    applyFilters();
    query.focus();
  }
  function navigate(event, entry) {
    if (!catalog || state.locked || input.composing || event.defaultPrevented || event.isComposing ||
        event.keyCode === 229 || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const key = event.key;
    if (!(key === 'ArrowUp' || key === 'ArrowDown' ||
          (entry ? key === 'Home' || key === 'End' : key === 'Enter'))) return;
    event.preventDefault();
    if (event.repeat && key === 'Enter') return;
    const visible = entries.filter(item => !item.row.hidden);
    if (entry && !visible.includes(entry)) return;
    const index = visible.indexOf(entry);
    const target = key === 'Home' ? visible[0] : key === 'End' ? visible.at(-1) :
      key === 'ArrowUp' ? (entry ? visible[index-1] : visible.at(-1)) : visible[index+1];
    // Never move a held Enter onto a Resume or Delete button.
    chooseRemoval(null);
    (target?.row ?? query).focus();
  }
  function button(label,click,description) {
    const item = document.createElement('button');
    item.textContent = label;
    item.type = 'button';
    item.setAttribute?.('aria-describedby',description);
    item.addEventListener('click',click);
    return item;
  }
  function makeEntry(item,index) {
    const record = {slot:item.record.slot,revision:item.record.revision};
    const row = document.createElement('li'), body = document.createElement('div');
    const label = document.createElement('bdi'), meta = document.createElement('small');
    const limit = item.used === item.limit;
    row.tabIndex = -1;
    body.id = 'shell-agent-saved-summary-' + index;
    label.textContent = item.title.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,'\ufffd') || 'Saved task';
    meta.textContent = [item.modified ? new Date(item.modified*1000).toLocaleString() : '',
      item.used+' / '+item.limit+' turns',limit ? 'Turn limit reached' : '',
      item.shortened ? 'Partial history' : ''].filter(Boolean).join(' · ');
    body.append(label,meta);
    const active = button => entries.includes(entry) && !row.hidden && !button.hidden && !button.disabled &&
      !state.locked && !input.composing;
    const resume = button('Resume',() => active(resume) && run('resume',{record}),body.id);
    const remove = button('Remove…',() => { if (active(remove)) chooseRemoval(entry); },body.id);
    const cancel = button('Cancel',() => {
      if (active(cancel)) { chooseRemoval(null); remove.focus(); }
    },body.id);
    const confirm = button('Delete saved task',() => {
      if (!active(confirm) || selected !== entry) return;
      chooseRemoval(null);
      return run('delete',{record});
    },body.id);
    confirm.className = 'saved-delete';
    const entry = {row,resume,remove,cancel,confirm,title:normalize(label.textContent),partial:item.shortened,limit};
    row.addEventListener('keydown',event => navigate(event,entry));
    row.append(body,resume,remove,cancel,confirm);
    return entry;
  }
  function show(next) {
    if (dismissed) return;
    if (!validCatalog(next)) {
      reset();
      throw Error('Invalid saved task list.');
    }
    catalog = {capacity:next.capacity,unavailable:next.unavailable};
    entries = next.saved.map(makeEntry);
    list.replaceChildren(...entries.map(entry => entry.row));
    if (!entries.length) clearFilters();
    filters.hidden = !entries.length;
    toggle.setAttribute?.('aria-expanded','true');
    panel.hidden = false;
    focusNext = true;
    applyFilters();
  }
  // Keep the dialog's composer IME lock separate from local title search.
  // A missing compositionend on blur is handled by bindFilterInput.
  for (const event of ['compositionstart','compositionend']) {
    panel.addEventListener(event, e => e.stopPropagation());
  }
  query.addEventListener('keydown', event => navigate(event));
  kind.addEventListener('change',applyFilters);
  clear.addEventListener('click',() => { if (catalog && !clear.disabled) clearAndFocus(); });
  save.addEventListener('click',() => catalog && !save.disabled && run('shelve'));
  refresh.addEventListener('click',() => catalog && !refresh.disabled && run('saved'));
  toggle.addEventListener('click',() => {
    if (toggle.disabled) return;
    if (catalog) reset();
    else { dismissed = false; return run('saved'); }
  });
  reset();
  return {show,update,reset,close(){
    if (!catalog) return false;
    if (input.composing) return true;
    if (selected) {
      const {remove} = selected;
      chooseRemoval(null);
      remove.focus();
    } else if (!clear.hidden && !state.locked) clearAndFocus();
    else {
      // Ignore a refresh that completes after Escape dismissed this list.
      dismissed = true;
      reset();
      toggle.focus();
    }
    return true;
  }};
}
