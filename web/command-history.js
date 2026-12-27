import {commandOutcome} from './command-outcome.js';
import {pageIndex} from './list-page.js';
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

const outcomeLabels = {success:'Succeeded', failure:'Failed', interrupted:'Interrupted', suspended:'Suspended'};
const outcomeOrder = ['all', ...Object.keys(outcomeLabels)];
const outcomes = new Map([
  ['success','success'], ['succeeded','success'], ['成功','success'],
  ['failure','failure'], ['failed','failure'], ['失败','failure'],
  ['interrupted','interrupted'], ['中断','interrupted'],
  ['suspended','suspended'], ['挂起','suspended'],
]);
const fields = new Map([
  ['cmd','cmd'], ['命令','cmd'], ['dir','dir'], ['目录','dir'],
  ['exit','exit'], ['退出码','exit'], ['is','is'], ['状态','is'],
]);
const quoteEnds = new Map([['"','"'], ["'","'"], ['“','”'], ['「','」'], ['『','』']]);

// Parse once per edit. Only recognized field prefixes have special meaning,
// so plain commands keep their whitespace, flags and fuzzy ranking.
function historyQuery(text) {
  if (text.length > 4096) return {error: 'Search is limited to 4,096 characters.'};
  const tests = [], words = [], tokens = /\S+/gu;
  if (text.startsWith('-- ')) return {needle: text.slice(3).toLocaleLowerCase(), tests};
  let match;
  while ((match = tokens.exec(text))) {
    const token = match[0], prefix = /^(-?)([^:：]+)[:：]/u.exec(token);
    const field = prefix && fields.get(prefix[2].toLowerCase());
    if (!field) {
      words.push(token);
      continue;
    }
    if (tests.length >= 16) return {error: 'Use at most 16 command history filters.'};
    const exclude = Boolean(prefix[1]);
    let value = token.slice(prefix[0].length);
    const close = quoteEnds.get(value[0]);
    if (close) {
      const start = tokens.lastIndex - value.length + 1, end = text.indexOf(close, start);
      if (end < 0 || end + 1 < text.length && !/\s/u.test(text[end + 1]))
        return {error: 'Use paired quotes around a filter value, e.g. dir:"/work/Client A".'};
      value = text.slice(start, end);
      tokens.lastIndex = end + 1;
    }
    if (!value.trim()) return {error: 'Enter a value for the ' + field + ' filter.'};
    if (field === 'cmd') {
      const needle = value.toLocaleLowerCase();
      tests.push(row => row.commandSearch.includes(needle) !== exclude);
    } else if (field === 'dir') {
      // Linux paths differing only by case are distinct.
      tests.push(row => (row.cwd ?? '').includes(value) !== exclude);
    } else {
      const choices = value.toLowerCase().split(/[,，、]/u);
      if (field === 'exit') {
        if (choices.some(code => !/^[+-]?\d{1,10}$/.test(code) || Number(code) < -2147483648 || Number(code) > 2147483647))
          return {error: 'Use signed integer exit codes, e.g. exit:1,2,-9.'};
        const codes = new Set(choices.map(Number));
        tests.push(row => codes.has(row.exitCode) !== exclude);
      } else {
        const kinds = new Set(choices.map(choice => outcomes.get(choice)));
        if (kinds.has(undefined)) return {error: 'Use is:succeeded, failed, interrupted or suspended.'};
        tests.push(row => kinds.has(row.outcome) !== exclude);
      }
    }
  }
  return {needle: (tests.length ? words.join(' ') : text).toLocaleLowerCase(), tests};
}

// Both recall surfaces use native buttons. Leave normal text editing, select
// controls, IME candidate selection and focused button activation to WebKit.
function eligibleKey(event) {
  return !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.getModifierState?.('AltGraph') && !event.metaKey && !event.shiftKey;
}

export function recallKey(event) {
  return eligibleKey(event) && !event.altKey;
}

export function moveRecallFocus(event, input, buttons, selected, page) {
  const index = buttons.indexOf(event.target);
  if (!buttons.length || (index < 0 && event.target !== input)) return;
  const from = index < 0 ? Math.max(0, buttons.indexOf(selected)) : index;
  let next;
  switch ((event.ctrlKey ? 'ctrl+' : '') + event.key.toLowerCase()) {
    case 'ctrl+home': next = 0; break;
    case 'ctrl+end': next = buttons.length - 1; break;
    case 'pageup': next = page?.(from, -1) ?? Math.max(0, from - 6); break;
    case 'pagedown': next = page?.(from, 1) ?? from + 6; break;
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
  const previousPage = document.querySelector('#command-history-prev');
  const nextPage = document.querySelector('#command-history-next');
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
    clearTimeout(active?.compositionTimer);
    active = null;
    query.value = '';
    cwd.replaceChildren();
    results.replaceChildren();
    previousPage.hidden = nextPage.hidden = true;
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

  const pageSize = 100;
  function filtered(view) {
    if (view.composing) return view.matches?.rows ?? [];
    const text = query.value;
    const directory = cwd.value, result = outcome.value;
    const cached = view.matches;
    if (cached && cached.text === text && cached.directory === directory &&
        cached.result === result && cached.unique === view.unique) return cached.rows;
    const {needle, tests, error} = historyQuery(text);
    view.page = 0;
    view.matches = {text, directory, result, unique: view.unique, rows: [], error};
    if (error) return view.matches.rows;
    // Keep at most one ordering of the bounded native catalog (2,000 row
    // references). Paging and busy-state transitions need no new search.
    const seen = new Map(), ranked = [[], [], []];
    for (const row of view.rows) {
      if (directory && row.cwd !== directory) continue;
      if (result !== 'all' && result !== row.outcome) continue;
      if (!tests.every(test => test(row))) continue;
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
      if (rank) ranked[3 - rank].push(row);
    }
    view.matches.rows = ranked[0].concat(ranked[1], ranked[2]);
    return view.matches.rows;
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
    const kind = row.outcome;
    metadata.className = kind === 'success' ? 'succeeded' : kind === 'failure' ? 'failed' : kind;
    const time = row.endTimeMs == null ? null : new Date(row.endTimeMs);
    metadata.textContent = [
      outcomeLabels[kind] + ' · exit ' + row.exitCode,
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
    const matches = filtered(view), count = matches.length;
    const start = view.page * pageSize, rows = matches.slice(start, start + pageSize);
    const busy = view.inserting || view.loading || view.composing;
    previousPage.hidden = nextPage.hidden = count <= pageSize;
    previousPage.disabled = busy || !start;
    nextPage.disabled = busy || start + pageSize >= count;
    retry.disabled = busy;
    submit.disabled = busy || !count;
    here.disabled = !view.cwd;
    here.title = view.cwd ? 'This directory (Ctrl+D)' : 'Current directory unavailable';
    here.setAttribute('aria-pressed', String(Boolean(view.cwd && cwd.value === view.cwd)));
    unique.setAttribute('aria-pressed', String(view.unique));
    results.setAttribute('aria-busy', String(busy));
    query.setAttribute('aria-invalid', String(Boolean(view.matches?.error)));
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
    if (view.composing) status.textContent = 'Finish typing to update command history.';
    else if (view.loading) status.textContent = 'Loading command history…';
    else if (view.matches?.error) status.textContent = view.matches.error;
    else if (view.error) status.textContent = view.error;
    else if (!busy) status.textContent = [
      count + ' matching commands.',
      ...(count > pageSize ? [
        start ? `Showing ${start + 1}–${start + rows.length}.` : `Showing the first ${pageSize}.`,
        `Page ${view.page + 1} of ${Math.ceil(count / pageSize)}.`,
      ] : []),
      ...(count ? ['↑ ↓ to browse · Enter to insert for review.'] : []),
      ...view.diagnostics,
    ].join(' ');
  }

  function turnPage(step) {
    const view = active;
    if (!view || !current(view) || view.loading || view.inserting || view.composing) return;
    const page = view.page + step;
    if (page < 0 || page * pageSize >= view.matches.rows.length) return;
    view.page = page;
    view.preferred = null;
    // A paging button can disable itself at the boundary. Move focus before
    // that happens so WebKit cannot strand focus on the document body.
    if (document.activeElement === previousPage || document.activeElement === nextPage) query.focus();
    render(view);
  }

  async function recall(view, entry) {
    if (!entry || !view.entries.includes(entry) || !current(view) ||
        view.loading || view.inserting || view.composing || !view.catalogId) return;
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
    view.error = view.catalogId = view.preferred = view.matches = null;
    view.page = 0;
    view.rows = [];
    render(view);
    // A new dialog waits for an older read to retire before replacing its
    // native catalog. Search/filter edits remain usable during loading.
    openChain = openChain.catch(() => {}).then(async () => {
      if (!current(view)) return;
      try {
        const response = await invoke({owner: view.owner, prompt: view.prompt});
        if (!current(view)) return;
        view.matches = null;
        view.catalogId = response.catalogId;
        view.rows = response.rows.map(row => ({
          ...row, outcome: commandOutcome(row.exitCode),
          commandSearch: row.command.toLocaleLowerCase(), directorySearch: (row.cwd ?? '').toLocaleLowerCase(),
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
    clearTimeout(active?.compositionTimer);
    active = {...next, cwd: directory, rows: [], entries: [], diagnostics: [], unique: false, composing: false};
    query.value = initialQuery; cwd.value = ''; outcome.value = 'all';
    directories(active);
    if (!dialog.open) dialog.showModal();
    query.focus();
    load(active);
  }

  function changeFilter(action) {
    if (!active || !current(active)) return;
    if (action === 'd' && active.cwd) cwd.value = cwd.value === active.cwd ? '' : active.cwd;
    if (action === 'o') outcome.value = outcomeOrder[(outcomeOrder.indexOf(outcome.value) + 1) % outcomeOrder.length];
    if (action === 'u') active.unique = !active.unique;
    if (action === 'reset') {
      active.page = 0;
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
  previousPage.addEventListener('click', () => turnPage(-1));
  nextPage.addEventListener('click', () => turnPage(1));
  retry.addEventListener('click', () => { if (active && !active.loading && !active.inserting && !active.composing) load(active); });
  here.addEventListener('click', () => changeFilter('d'));
  unique.addEventListener('click', () => changeFilter('u'));
  reset.addEventListener('click', () => changeFilter('reset'));
  for (const control of [cwd, outcome]) control.addEventListener('change', () => changeFilter());
  function beginComposition() {
    if (!active) return;
    clearTimeout(active.compositionTimer);
    active.compositionTimer = null;
    if (active.composing) return;
    active.composing = true;
    render(active);
  }
  function finishComposition(view) {
    if (active !== view || !view?.composing) return;
    clearTimeout(view.compositionTimer);
    view.compositionTimer = null;
    view.composing = false;
    render(view);
  }
  query.addEventListener('compositionstart', beginComposition);
  query.addEventListener('input', event => {
    if (event?.isComposing) beginComposition();
    else if (!active?.composing) changeFilter();
  });
  query.addEventListener('compositionend', event => {
    if (!active?.composing) return;
    // GTK can delete preedit text before delivering the actual commit.
    // Keep the old rows inert through that gap, including pointer clicks.
    if (event?.data !== '') return finishComposition(active);
    clearTimeout(active.compositionTimer);
    active.compositionTimer = setTimeout(finishComposition, 180, active);
  });
  query.addEventListener('keyup', event => {
    if (active?.compositionTimer != null && !event.isComposing) finishComposition(active);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (active) recall(active, active.selected);
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing && event.keyCode !== 229) heldEnter.add(event.code);
    if (!eligibleKey(event) || !active || active.composing || !current(active)) return;
    if (event.altKey) {
      if (event.ctrlKey || (event.key !== 'PageUp' && event.key !== 'PageDown')) return;
      event.preventDefault();
      if (!event.repeat) turnPage(event.key === 'PageUp' ? -1 : 1);
      return;
    }
    const key = event.key.toLowerCase();
    if (event.ctrlKey && ['d', 'o', 'u'].includes(key)) {
      event.preventDefault();
      if (!event.repeat && (key !== 'd' || active.cwd)) changeFilter(key);
      return;
    }
    if (active.inserting) return;
    if (event.ctrlKey && key === 'f') {
      event.preventDefault();
      if (!event.repeat) { query.focus(); query.select(); }
      return;
    }
    moveRecallFocus(event, query, active.entries.map(entry => entry.button), active.selected?.button,
      (from, step) => results.clientHeight > 0
        ? pageIndex(active.entries, from, step, results.clientHeight, entry => entry.item)
        : undefined);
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
