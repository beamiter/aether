import {commandOutcome} from './command-outcome.js';
// History records stay owned by the native catalog. Only its opaque row ID is
// sent back for insertion, and the original attachment/prompt must still match.
function matchRank(text, needle) {
  if (!needle || text.startsWith(needle)) return 3;
  if (text.includes(needle)) return 2;
  let cursor = 0;
  for (const character of needle) {
    cursor = text.indexOf(character, cursor);
    if (cursor < 0) return 0;
    cursor += character.length;
  }
  return 1;
}

export function fuzzyHistoryMatch(text, query) {
  return matchRank(text.toLocaleLowerCase(), query.toLocaleLowerCase()) > 0;
}

// Both recall surfaces use native buttons. Leave normal text editing, select
// controls, IME candidate selection and focused button activation to WebKit.
export function recallKey(event) {
  return !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.getModifierState?.('AltGraph') && !event.altKey && !event.metaKey && !event.shiftKey;
}

export function moveRecallFocus(event, input, buttons, selected) {
  const index = buttons.indexOf(event.target);
  if (!buttons.length || (index < 0 && event.target !== input)) return;
  const from = index < 0 ? Math.max(0, buttons.indexOf(selected)) : index;
  let next;
  switch ((event.ctrlKey ? 'ctrl+' : '') + event.key.toLowerCase()) {
    case 'ctrl+home': next = 0; break;
    case 'ctrl+end': next = buttons.length - 1; break;
    case 'pageup': next = Math.max(0, from - 6); break;
    case 'pagedown': next = from + 6; break;
    case 'ctrl+p': next = index < 0 ? buttons.length - 1 : index - 1; break;
    case 'arrowup':
      if (index < 0) return;
      next = index - 1;
      break;
    case 'ctrl+n':
    case 'arrowdown': next = index < 0 ? from : index + 1; break;
    default: return;
  }
  event.preventDefault();
  (buttons[Math.min(next, buttons.length - 1)] ?? input).focus();
}

function preview(text, limit) {
  if (text.length <= limit) return text;
  const end = /[\uD800-\uDBFF]/.test(text[limit - 1]) ? limit - 1 : limit;
  return text.slice(0, end) + '…';
}

export function installCommandHistory(document, {context, invoke, insert, returnToTerminal, announce}) {
  const toggle = document.querySelector('#command-history-open');
  const dialog = document.querySelector('#command-history');
  const form = document.querySelector('#command-history-form');
  const query = document.querySelector('#command-history-query');
  const cwd = document.querySelector('#command-history-cwd');
  const outcome = document.querySelector('#command-history-outcome');
  const here = document.querySelector('#command-history-here');
  const unique = document.querySelector('#command-history-unique');
  const reset = document.querySelector('#command-history-reset');
  const submit = document.querySelector('#command-history-form button[type="submit"]');
  const results = document.querySelector('#command-history-results');
  const retry = document.querySelector('#command-history-retry');
  const status = document.querySelector('#command-history-status');
  const date = new Intl.DateTimeFormat(undefined, {dateStyle: 'short', timeStyle: 'medium'});
  const heldEnter = new Set();
  let active = null, openChain = Promise.resolve();

  query.setAttribute('aria-controls', results.id);
  query.setAttribute('aria-describedby', status.id);
  outcome.setAttribute('aria-keyshortcuts', 'Control+O');
  outcome.title = 'Cycle outcome (Ctrl+O)';
  unique.title = 'Newest matching execution per command and directory (Ctrl+U)';

  function current(view) {
    const next = context();
    return active === view && dialog.open && next?.owner === view.owner && next.prompt === view.prompt;
  }

  function retire() {
    active = null;
    query.value = '';
    cwd.replaceChildren();
    results.replaceChildren();
    status.textContent = '';
  }

  function close(focus = false) {
    retire();
    dialog.close();
    if (focus) returnToTerminal();
  }

  function directories(view) {
    const selected = cwd.value;
    const values = new Set(['', view.cwd, selected, ...view.rows.map(row => row.cwd).filter(Boolean)]);
    cwd.replaceChildren();
    for (const directory of values) {
      const option = document.createElement('option');
      option.value = directory;
      option.textContent = directory || 'All directories';
      cwd.append(option);
    }
    cwd.value = selected;
  }

  const resultLimit = 100;
  function filtered(view) {
    const needle = query.value.toLocaleLowerCase();
    const directory = cwd.value, result = outcome.value;
    // Within each rank the catalog is already newest first. Keep only the
    // rows that can reach the visible page, but count every matching command.
    const seen = new Map(), ranked = [[], [], []];
    let count = 0;
    for (const row of view.rows) {
      if (directory && row.cwd !== directory) continue;
      if (result !== 'all' && result !== commandOutcome(row.exitCode)) continue;
      // The newest success must not hide an older failure in Failed mode.
      if (view.unique) {
        if (!seen.has(row.command)) seen.set(row.command, new Set());
        const directories = seen.get(row.command);
        if (directories.has(row.cwd)) continue;
        directories.add(row.cwd);
      }
      // Do not complete a partial command match with unrelated path bytes.
      let rank = matchRank(row.commandSearch, needle);
      if (rank < 3) rank = Math.max(rank, matchRank(row.directorySearch, needle));
      if (!rank) continue;
      count++;
      const group = ranked[3 - rank];
      if (group.length < resultLimit) group.push(row);
    }
    return {count, rows: ranked.flat().slice(0, resultLimit)};
  }

  function select(view, entry) {
    if (view.selected === entry) return;
    view.selected?.button.setAttribute('aria-current', 'false');
    view.selected = entry;
    entry?.button.setAttribute('aria-current', 'true');
  }

  function createEntry(view, row) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const entry = {item, button, row};
    button.type = 'button';
    button.textContent = preview(row.command, 1024);
    button.addEventListener('focus', () => {
      if (!view.entries.includes(entry)) return;
      view.preferred = row.id;
      select(view, entry);
    });
    button.addEventListener('click', () => recall(view, entry));
    const metadata = document.createElement('span');
    metadata.id = 'command-history-meta-' + row.id;
    const kind = commandOutcome(row.exitCode);
    metadata.className = kind === 'success' ? 'succeeded' : kind === 'failure' ? 'failed' : kind;
    const time = row.endTimeMs == null ? null : new Date(row.endTimeMs);
    metadata.textContent = [
      ({success:'Succeeded',failure:'Failed',interrupted:'Interrupted',suspended:'Suspended'})[kind] + ' · exit ' + row.exitCode,
      time && Number.isFinite(time.getTime()) ? date.format(time) : '',
      row.cwd ? preview(row.cwd, 512) : '',
    ].filter(Boolean).join(' · ');
    button.setAttribute('aria-describedby', metadata.id);
    item.append(button, metadata);
    return entry;
  }

  function render(view) {
    if (!current(view)) return;
    const focused = view.entries.some(entry => entry.button === document.activeElement);
    const {count, rows} = filtered(view);
    const busy = view.inserting || view.loading;
    retry.disabled = busy;
    submit.disabled = busy || !count;
    here.disabled = !view.cwd;
    here.title = view.cwd ? 'This directory (Ctrl+D)' : 'Current directory unavailable';
    here.setAttribute('aria-pressed', String(Boolean(view.cwd && cwd.value === view.cwd)));
    unique.setAttribute('aria-pressed', String(view.unique));
    results.setAttribute('aria-busy', String(busy));
    // Reuse only continuously visible rows from this catalog. Native row
    // IDs can repeat after a reload, so compare the record objects themselves.
    if (view.loading || rows.length !== view.entries.length ||
        rows.some((row, index) => row !== view.entries[index].row)) {
      const visible = new Map(view.entries.map(entry => [entry.row, entry]));
      view.entries = rows.map(row => visible.get(row) ?? createEntry(view, row));
      results.replaceChildren(...view.entries.map(entry => entry.item));
    }
    for (const {button} of view.entries) {
      if (button.disabled !== busy) button.disabled = busy;
    }
    const preferred = view.entries.find(entry => entry.row.id === view.preferred);
    if (!preferred) view.preferred = null;
    select(view, preferred ?? view.entries[0]);
    if (focused && !busy) (view.selected?.button ?? query).focus();
    else if (!busy) view.selected?.button.scrollIntoView?.({block: 'nearest'});
    if (view.error) status.textContent = view.error;
    else if (!busy) status.textContent = [
      count + ' matching commands.' + (count > resultLimit ? ' Showing the first ' + resultLimit + '.' : ''),
      ...(count ? ['↑ ↓ to browse · Enter to insert for review.'] : []),
      ...view.diagnostics,
    ].join(' ');
  }

  async function recall(view, entry) {
    if (!entry || !view.entries.includes(entry) || !current(view) || view.loading || view.inserting || !view.catalogId) return;
    view.inserting = true;
    view.preferred = entry.row.id;
    view.error = null;
    status.textContent = 'Inserting at the shell cursor…';
    render(view);
    try {
      await insert({catalogId: view.catalogId, recordId: entry.row.id}, view.owner, reason => {
        if (!current(view)) return;
        if (reason) view.error = reason;
        else {
          close(true);
          announce('History command inserted at the original prompt for review.');
        }
      });
      if (current(view) && !view.error) view.error = 'Insertion unconfirmed. Check the shell before trying again.';
    } catch (error) {
      view.error = String(error?.message ?? error);
    } finally {
      view.inserting = false;
      render(view);
    }
  }

  function load(view) {
    view.loading = true;
    view.error = view.catalogId = view.preferred = null;
    view.rows = [];
    status.textContent = 'Loading command history…';
    render(view);
    // A new dialog waits for an older read to retire before replacing its
    // native catalog. Search/filter edits remain usable during loading.
    openChain = openChain.catch(() => {}).then(async () => {
      if (!current(view)) return;
      try {
        const response = await invoke({owner: view.owner, prompt: view.prompt});
        if (!current(view)) return;
        view.catalogId = response.catalogId;
        view.rows = response.rows.map(row => ({
          ...row, commandSearch: row.command.toLocaleLowerCase(), directorySearch: (row.cwd ?? '').toLocaleLowerCase(),
        }));
        view.diagnostics = response.diagnostics;
        directories(view);
      } catch (error) {
        view.error = String(error?.message ?? error);
      } finally {
        view.loading = false;
        render(view);
      }
    });
  }

  function open(initialQuery = '') {
    const next = context();
    if (!next || active?.inserting) return;
    const directory = typeof next.cwd === 'string' && next.cwd.startsWith('/') ? next.cwd : '';
    active = {...next, cwd: directory, rows: [], entries: [], diagnostics: [], unique: false};
    query.value = initialQuery; cwd.value = ''; outcome.value = 'all';
    directories(active);
    if (!dialog.open) dialog.showModal();
    query.focus();
    load(active);
  }

  function changeFilter(action) {
    if (!active || !current(active)) return;
    if (action === 'd' && active.cwd) cwd.value = cwd.value === active.cwd ? '' : active.cwd;
    if (action === 'o') outcome.value = {all: 'success', success: 'failure', failure: 'all'}[outcome.value];
    if (action === 'u') active.unique = !active.unique;
    if (action === 'reset') {
      query.value = cwd.value = '';
      outcome.value = 'all';
      active.unique = false;
      active.preferred = null;
      query.focus();
    }
    render(active);
  }

  toggle.addEventListener('click', () => open());
  document.querySelector('#command-history-close').addEventListener('click', () => close(true));
  dialog.addEventListener('close', () => { if (!dialog.open) retire(); });
  dialog.addEventListener('cancel', retire);
  retry.addEventListener('click', () => { if (active && !active.loading && !active.inserting) load(active); });
  here.addEventListener('click', () => changeFilter('d'));
  unique.addEventListener('click', () => changeFilter('u'));
  reset.addEventListener('click', () => changeFilter('reset'));
  for (const control of [query, cwd, outcome]) {
    control.addEventListener(control === query ? 'input' : 'change', () => changeFilter());
  }
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (active) recall(active, active.selected);
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) heldEnter.add(event.code);
    if (!recallKey(event) || !active || !current(active)) return;
    const key = event.key.toLowerCase();
    if (event.ctrlKey && ['d', 'o', 'u'].includes(key)) {
      event.preventDefault();
      if (!event.repeat && (key !== 'd' || active.cwd)) changeFilter(key);
      return;
    }
    if (active.inserting) return;
    moveRecallFocus(event, query, active.entries.map(entry => entry.button), active.selected?.button);
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Enter' && heldEnter.has(event.code) && (!dialog.open || event.repeat)) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  }, true);
  document.addEventListener('keyup', event => { if (event.key === 'Enter') heldEnter.delete(event.code); }, true);

  return {
    open,
    updateOwner() {
      if (active && (!current(active) || (active.cwd && !context()?.cwd))) close();
      const disabled = !context();
      if (toggle.disabled !== disabled) toggle.disabled = disabled;
    },
  };
}
