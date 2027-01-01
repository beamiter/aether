import {safeLabel} from './path-label.js';
import {commandOutcome} from './command-outcome.js';
import {pageIndex} from './list-page.js';
import {bindFilterInput} from './filter-input.js';
import {createHeldKeys} from './shortcut-settings.js';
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
  ['within','within'], ['近','within'], ['older','older'], ['早于','older'],
]);
const quoteEnds = new Map([['"','"'], ["'","'"], ['“','”'], ['「','」'], ['『','』']]);

// Parse once per edit. Only recognized field prefixes have special meaning,
// so plain commands keep their whitespace, flags and fuzzy ranking.
function historyQuery(text, openedAt) {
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
    if (field === 'within' || field === 'older') {
      if (exclude) return {error: 'Time filters do not accept a leading minus. Use within:24h or older:7d.'};
      const duration = /^([0-9]+)(m|h|d|分钟|小时|天)$/iu.exec(value);
      const factors = {m:60000, h:3600000, d:86400000, 分钟:60000, 小时:3600000, 天:86400000};
      const amount = duration && Number(duration[1]);
      const limit = amount * factors[duration?.[2].toLowerCase()];
      if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(limit))
        return {error: 'Use a positive age such as within:24h or older:7d (m, h, d / 分钟、小时、天).'};
      tests.push(row => {
        const ended = row.endTimeMs;
        if (!Number.isSafeInteger(ended) || ended < 0 || ended > openedAt) return false;
        const age = openedAt - ended;
        return field === 'within' ? age <= limit : age > limit;
      });
    } else if (field === 'cmd') {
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
function eligibleKey(event, shift = false) {
  return !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 &&
    !event.getModifierState?.('AltGraph') && !event.metaKey && Boolean(event.shiftKey) === shift;
}

export function recallKey(event) {
  return eligibleKey(event) && !event.altKey;
}

const nextRow = (index, from) => index < 0 ? from : index + 1;
const motions = new Map([
  ['ctrl+home', () => 0],
  ['ctrl+end', (index, from, last) => last],
  ['pageup', (index, from, last, page) => page?.(from, -1) ?? Math.max(0, from - 6)],
  ['pagedown', (index, from, last, page) => page?.(from, 1) ?? from + 6],
  ['ctrl+p', (index, from, last) => index < 0 ? last : index - 1],
  ['arrowup', index => index < 0 ? undefined : index - 1],
  ['ctrl+n', nextRow],
  ['arrowdown', nextRow],
]);
const shortcut = event => (event.ctrlKey ? 'ctrl+' : '') + event.key.toLowerCase();

export function moveRecallFocus(event, input, buttons, selected, page) {
  const index = buttons.indexOf(event.target);
  if (!buttons.length || (index < 0 && event.target !== input)) return;
  const from = index < 0 ? Math.max(0, buttons.indexOf(selected)) : index;
  const next = motions.get(shortcut(event))?.(index, from, buttons.length - 1, page);
  if (next === undefined) return;
  event.preventDefault();
  const target = buttons[Math.min(next, buttons.length - 1)] ?? input;
  target.focus();
  return target;
}

function preview(text, limit) {
  if (text.length <= limit) return text;
  const end = /[\uD800-\uDBFF]/.test(text[limit - 1]) ? limit - 1 : limit;
  return text.slice(0, end) + '…';
}

export function installCommandHistory(document, {context, invoke, copy, insert, returnToTerminal, announce}) {
  const toggle = document.querySelector('#command-history-open');
  const dialog = document.querySelector('#command-history');
  const form = document.querySelector('#command-history-form');
  const query = document.querySelector('#command-history-query');
  const help = document.querySelector('#command-history-help');
  const cwd = document.querySelector('#command-history-cwd');
  const outcome = document.querySelector('#command-history-outcome');
  const here = document.querySelector('#command-history-here');
  const unique = document.querySelector('#command-history-unique');
  const reset = document.querySelector('#command-history-reset');
  const submit = document.querySelector('#command-history-form button[type="submit"]');
  const results = document.querySelector('#command-history-results');
  const panel = document.querySelector('#command-history-preview');
  const detail = document.querySelector('#command-history-detail');
  const command = document.querySelector('#command-history-text');
  const location = document.querySelector('#command-history-location');
  const back = document.querySelector('#command-history-back');
  const copyButton = document.querySelector('#command-history-copy');
  const copyDirectoryButton = document.querySelector('#command-history-copy-directory');
  const retry = document.querySelector('#command-history-retry');
  const dismiss = document.querySelector('#command-history-close');
  const previousPage = document.querySelector('#command-history-prev');
  const nextPage = document.querySelector('#command-history-next');
  const status = document.querySelector('#command-history-status');
  const date = new Intl.DateTimeFormat(undefined, {dateStyle: 'short', timeStyle: 'medium'});
  const heldActions = createHeldKeys({trackSoftKeys:true});
  const heldDirectory = new Set();
  const physicalKey = event => event.code && event.code !== 'Unidentified' ? event.code : event.key.toLowerCase();
  const win = document.defaultView;
  let revealFrame = null;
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
    cancelReveal();
    input.reset();
    hidePreview();
    active = null;
    query.value = '';
    cwd.replaceChildren();
    results.replaceChildren();
    copyDirectoryButton.disabled = true;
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
    // WebKit rechecks all existing options on each append to a live select.
    // Build the history group off-screen. Keep the current and previously
    // selected directories at the front, even after a truncated reload.
    const pinned = [], history = document.createElement('optgroup');
    history.label = 'Recorded directories';
    for (const directory of values) {
      const option = document.createElement('option');
      option.value = directory;
      option.textContent = directory ? safeLabel(directory) : 'All directories';
      if (!directory || directory === view.cwd || directory === selected) pinned.push(option);
      else history.append(option);
    }
    if (history.children.length) pinned.push(history);
    cwd.replaceChildren(...pinned);
    cwd.value = selected;
  }

  const pageSize = 100;
  function filtered(view) {
    if (input.composing) return view.matches?.rows ?? [];
    const text = query.value;
    const directory = cwd.value, result = outcome.value;
    const cached = view.matches;
    if (cached && cached.text === text && cached.directory === directory &&
        cached.result === result && cached.unique === view.unique) return cached.rows;
    const {needle, tests, error} = historyQuery(text, view.openedAt);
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

  // Entering the list by Tab must preserve the command the user chose.
  // Both actions stay reachable, with ↑/↓ moving in the same column.
  function markCurrent(entry, selected) {
    if (!entry) return;
    entry.button.tabIndex = entry.inspect.tabIndex = selected ? 0 : -1;
    entry.button.setAttribute('aria-current', String(selected));
  }

  function select(view, entry) {
    if (view.selected === entry) return;
    markCurrent(view.selected, false);
    view.selected = entry;
    copyDirectoryButton.disabled = Boolean(view.copying) || !directoryText(view, view.preview ?? entry);
    markCurrent(entry, true);
  }

  function cancelReveal() {
    if (revealFrame !== null) win.cancelAnimationFrame(revealFrame);
    revealFrame = null;
  }

  // Rows above a keyboard jump can grow when WebKit lays out their wrapped
  // text for the first time. Correct the list after that paint, provided the
  // same selection is still current and the reader hasn't scrolled away.
  function settleSelection(view) {
    cancelReveal();
    const entry = view.selected;
    if (!entry || !win?.requestAnimationFrame) return;
    revealFrame = win.requestAnimationFrame(() => {
      const top = results.scrollTop;
      revealFrame = win.requestAnimationFrame(() => {
        revealFrame = null;
        if (!available(view, entry) || view.preview || view.selected !== entry || results.scrollTop !== top) return;
        const target = document.activeElement === entry.inspect ? entry.inspect : entry.button;
        const row = target.getBoundingClientRect(), box = results.getBoundingClientRect();
        if (row.top <= box.top && row.bottom >= box.bottom) return;
        if (row.top < box.top || row.height > box.height) results.scrollTop += row.top - box.top;
        else if (row.bottom > box.bottom) results.scrollTop += row.bottom - box.bottom;
      });
    });
  }

  // The rows above a focused command rewrap as the window narrows.
  // Preserve a reader's manual scroll when they left the command behind.
  const Observe = win?.ResizeObserver;
  if (Observe) {
    let width, height;
    const focusedAction = () => {
      const entry = active?.selected;
      if (entry && (document.activeElement === entry.button || document.activeElement === entry.inspect))
        return document.activeElement;
    };
    results.addEventListener('scroll', () => {
      const action = focusedAction();
      if (!action || width !== results.clientWidth || height !== results.clientHeight) return;
      const row = action.getBoundingClientRect(), box = results.getBoundingClientRect();
      active.follow = row.top < box.bottom && row.bottom > box.top;
    });
    new Observe(() => {
      width = results.clientWidth;
      height = results.clientHeight;
      const action = focusedAction();
      if (!action || !active.follow || active.preview || !available(active, active.selected)) return;
      action.scrollIntoView({block:'nearest'});
      settleSelection(active);
    }).observe(results);
  }

  function hidePreview() {
    if (active) active.preview = null;
    status.style.minHeight = '';
    panel.hidden = true;
    results.hidden = false;
    command.textContent = location.textContent = '';
    copyButton.disabled = true;
  }

  function available(view, entry) {
    return view && entry && current(view) && view.catalogId && !view.loading &&
      !input.composing && !view.inserting && view.entries.includes(entry) &&
      view.matches.text === query.value && view.matches.directory === cwd.value &&
      view.matches.result === outcome.value && view.matches.unique === view.unique;
  }

  function showPreview(view, entry, trigger = document.activeElement) {
    if (!available(view, entry)) return;
    // A pointer click need not focus its button in WebKit. Keep the action
    // across preview navigation so the next Enter cannot silently insert.
    if (!view.preview) {
      view.previewAction = trigger === entry.inspect ? 'inspect' : 'button';
      // A shorter status can move Insert under the pointer between clicks.
      if (trigger === entry.inspect) status.style.minHeight = status.offsetHeight + 'px';
    }
    select(view, entry);
    view.preferred = entry.row.id;
    view.preview = entry;
    panel.hidden = false;
    results.hidden = true;
    command.textContent = entry.row.command;
    location.textContent = entry.row.cwd ?? 'Directory unavailable';
    detail.scrollTop = 0;
    render(view);
    detail.focus();
  }

  function returnToList() {
    if (!active?.preview || !current(active)) return;
    hidePreview();
    render(active);
    const button = active.selected?.[active.previewAction];
    (button && !button.disabled ? button : query).focus();
  }

  function dismissLayer() {
    if (active?.preview) return returnToList();
    if (help.contains(document.activeElement)) help.querySelector('summary').focus();
    help.open = false;
  }

  function directoryText(view, entry) {
    if (!available(view, entry) || context()?.privateTitle) return null;
    const value = entry.row.cwd;
    return typeof value === 'string' && value.startsWith('/') &&
      new TextEncoder().encode(value).length <= 4096 &&
      // Match the family's terminal_visual_spoofing character policy, including
      // non-format invisible marks, reserved specials and non-ASCII spaces.
      !/[\p{Cc}\p{Cf}\u0085\u00a0\u034f\u115f-\u1160\u1680\u17b4-\u17b5\u180b-\u180f\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufe00-\ufe0f\uffa0\ufff0-\ufffb\ufffd\ud800-\udfff\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/u.test(value) ? value : null;
  }

  // Both copy actions share the native clipboard. The user may close the
  // preview, move to another row or start a composition before it responds.
  async function copyText(kind) {
    const view = active, directory = kind === 'directory';
    const entry = directory ? view?.selected : view?.preview;
    if (!available(view, entry) || view.copying || view.selected !== entry) return;
    const value = directory ? directoryText(view, entry) : entry.row.command;
    if (value == null) return;
    view.copying = true;
    if (document.activeElement === copyButton || document.activeElement === copyDirectoryButton)
      (view.preview ? detail : query).focus();
    copyDirectoryButton.disabled = copyButton.disabled = true;
    status.textContent = 'Copying ' + kind + '…';
    let message = directory ? 'Directory copied.' : 'Command copied.';
    try {
      await copy(value);
    } catch (error) {
      message = 'Copy failed. ' + String(error?.message ?? error);
    } finally {
      view.copying = false;
      if (current(view) && !view.inserting) {
        copyDirectoryButton.disabled = !directoryText(view, view.selected);
        copyButton.disabled = !available(view, view.preview);
        if ((directory ? view.selected : view.preview) === entry && available(view, entry))
          status.textContent = message;
      }
    }
  }
  const copyCommand = () => copyText('command');
  const copyDirectory = () => copyText('directory');

  function createEntry(view, row) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const inspect = document.createElement('button');
    const entry = {item, button, row, inspect};
    markCurrent(entry, false);
    button.type = 'button';
    button.textContent = preview(row.command, 1024);
    const highlight = () => {
      if (view.preview || !available(view, entry)) return;
      // Clear the previous row's copy notice without announcing the same
      // result count to screen readers on every arrow press.
      if (entry !== view.selected && status.textContent !== view.listStatus)
        status.textContent = view.listStatus;
      view.preferred = row.id;
      view.follow = true;
      select(view, entry);
      settleSelection(view);
    };
    button.addEventListener('focus', highlight);
    button.addEventListener('click', () => !view.preview && recall(view, entry));
    inspect.type = 'button';
    inspect.className = 'history-preview';
    inspect.textContent = 'Preview';
    inspect.title = 'Preview the full command and directory (F4)';
    inspect.setAttribute('aria-keyshortcuts', 'F4');
    inspect.setAttribute('aria-controls', panel.id);
    inspect.addEventListener('focus', highlight);
    inspect.addEventListener('click', () => { if (!view.preview) showPreview(view, entry, inspect); });
    const metadata = document.createElement('span');
    metadata.id = 'command-history-meta-' + row.id;
    const kind = row.outcome;
    metadata.className = kind === 'success' ? 'succeeded' : kind === 'failure' ? 'failed' : kind;
    // The immutable row keeps its summary across page changes. Nodes are
    // still retired when they leave the displayed page or catalog.
    if (row.summary === undefined) {
      const time = row.endTimeMs == null ? null : new Date(row.endTimeMs);
      row.summary = [
        outcomeLabels[kind] + ' · exit ' + row.exitCode,
        time && Number.isFinite(time.getTime()) ? date.format(time) : '',
      ].filter(Boolean).join(' · ');
    }
    entry.summary = row.summary;
    metadata.textContent = entry.summary + (row.cwd ? ' · ' + preview(safeLabel(row.cwd), 512) : '');
    button.setAttribute('aria-describedby', metadata.id);
    button.id = 'command-history-command-' + row.id;
    inspect.setAttribute('aria-describedby', button.id + ' ' + metadata.id);
    item.append(button, metadata, inspect);
    return entry;
  }

  function render(view) {
    if (!current(view)) return;
    // Restoring focus to a different action can turn the next Enter from
    // preview into insertion, even if the same record survived filtering.
    const action = document.activeElement;
    const focused = view.entries.find(entry => entry.button === action || entry.inspect === action);
    const control = focused?.inspect === action ? 'inspect' : 'button';
    const matches = filtered(view), count = matches.length;
    const start = view.page * pageSize, rows = matches.slice(start, start + pageSize);
    const busy = view.inserting || view.loading || input.composing;
    previousPage.hidden = nextPage.hidden = count <= pageSize;
    previousPage.disabled = busy || !start;
    nextPage.disabled = busy || start + pageSize >= count;
    retry.disabled = busy;
    const insertDisabled = busy || !!view.inserted;
    submit.disabled = insertDisabled || !count;
    here.disabled = !view.cwd;
    here.title = view.cwd ? 'This directory (Ctrl+D)' : 'Current directory unavailable';
    here.setAttribute('aria-pressed', String(Boolean(view.cwd && cwd.value === view.cwd)));
    unique.setAttribute('aria-pressed', String(view.unique));
    results.setAttribute('aria-busy', String(busy));
    query.setAttribute('aria-invalid', String(Boolean(view.matches?.error)));
    // Reuse only continuously visible rows from this catalog. Native row
    // IDs can repeat after a reload, so compare the record objects themselves.
    const changed = view.loading || rows.length !== view.entries.length ||
      rows.some((row, index) => row !== view.entries[index].row);
    if (changed) {
      const visible = new Map(view.entries.map(entry => [entry.row, entry]));
      view.entries = rows.map(row => visible.get(row) ?? createEntry(view, row));
      results.replaceChildren(...view.entries.map(entry => entry.item));
    }
    for (const {button, inspect} of view.entries) {
      if (button.disabled !== insertDisabled) button.disabled = insertDisabled;
      if (inspect.disabled !== busy) inspect.disabled = busy;
    }
    const preferred = view.entries.find(entry => entry.row.id === view.preferred);
    if (!preferred) view.preferred = null;
    select(view, preferred ?? view.entries[0]);
    copyDirectoryButton.disabled = busy || Boolean(view.copying) || !directoryText(view, view.preview ?? view.selected);
    // Filtering can hide a page button or disable the focused footer action.
    if (!busy && [previousPage, nextPage, copyDirectoryButton, submit].includes(action) &&
        (action.disabled || action.hidden)) (view.preview ? detail : query).focus();
    const notice = view.inserted ? 'Command inserted at the prompt. Reload history to insert another.' : view.error;
    if (view.preview) {
      copyButton.disabled = busy || Boolean(view.copying);
      if (!busy) status.textContent = [
        ...(notice ? [notice] : []),
        'Command ' + (start + view.entries.indexOf(view.preview) + 1) + ' of ' + count,
        view.preview.summary,
      ].join(' · ');
      return;
    }
    if (focused && !busy) (view.selected?.[control] ?? query).focus();
    else if (!busy) view.selected?.button.scrollIntoView?.({block: 'nearest'});
    if (changed && !busy) settleSelection(view);
    if (input.composing) status.textContent = 'Finish typing to update command history.';
    else if (view.loading) status.textContent = 'Loading command history…';
    else if (view.matches?.error) status.textContent = view.matches.error;
    else if (notice) status.textContent = notice;
    else if (!busy) status.textContent = [
      count + ' matching commands.',
      ...(count > pageSize ? [
        start ? `Showing ${start + 1}–${start + rows.length}.` : `Showing the first ${pageSize}.`,
        `Page ${view.page + 1} of ${Math.ceil(count / pageSize)}.`,
      ] : []),
      ...view.diagnostics,
    ].join(' ');
    view.listStatus = status.textContent;
  }

  function turnPage(step) {
    const view = active;
    if (!view || !current(view) || view.loading || view.inserting || input.composing) return;
    const page = view.page + step;
    if (page < 0 || page * pageSize >= view.matches.rows.length) return;
    if (view.preview) { hidePreview(); query.focus(); }
    view.page = page;
    view.preferred = null;
    // A paging button can disable itself at the boundary. Move focus before
    // that happens so WebKit cannot strand focus on the document body.
    if (document.activeElement === previousPage || document.activeElement === nextPage) query.focus();
    render(view);
  }

  async function recall(view, entry) {
    if (view.inserted || !available(view, entry)) return;
    if (document.activeElement === submit || document.activeElement === entry.button)
      (view.preview ? detail : query).focus();
    view.inserting = true;
    view.keepSearch = false;
    view.preferred = entry.row.id;
    view.error = null;
    status.textContent = 'Inserting at the shell cursor…';
    render(view);
    try {
      // A reopened picker must not replace the native catalog before this
      // insertion finishes, even if its original dialog has already closed.
      openChain = Promise.resolve(insert({catalogId: view.catalogId, recordId: entry.row.id}, view.owner, reason => {
        if (!current(view)) return;
        if (reason) view.error = reason;
        else {
          // A successful insertion consumes the catalog. Keep a newer
          // search visible without letting its next Enter insert again.
          if (view.keepSearch || input.composing || document.hasFocus?.() === false) view.inserted = true;
          else close(true);
          announce('History command inserted at the original prompt for review.');
        }
      }));
      await openChain;
      if (current(view) && !view.inserted && !view.error) view.error = 'Insertion unconfirmed. Check the shell before trying again.';
    } catch (error) {
      view.error = String(error?.message ?? error);
    } finally {
      view.inserting = false;
      render(view);
    }
  }

  function pageMove(from, step) {
    if (results.clientHeight > 0) return pageIndex(active.entries, from, step, results.clientHeight, entry => entry.item);
  }

  function noteInteraction() {
    if (active?.moves) active.moves.length = 0;
    if (active?.inserting) active.keepSearch = true;
  }

  // Resolve only in-page navigation against the rows actually returned by
  // this read. Never retain input events or replay clicks, Enter or copying.
  function finishMoves(view) {
    const moves = view.moves;
    view.moves = null;
    if (!moves.length || view.error || document.activeElement !== query ||
        document.hasFocus?.() === false || !available(view, view.selected)) return;
    const last = view.entries.length - 1;
    let index = -1, preview = false;
    for (const key of moves) {
      if (key === 'f4') {
        index = Math.max(0, index);
        preview = !preview;
      } else if (preview) {
        if (key === 'ctrl+n' && index < last) index++;
        if (key === 'ctrl+p' && index > 0) index--;
      } else {
        const next = motions.get(key)(index, Math.max(0, index), last, pageMove);
        if (next !== undefined) index = Math.min(next, last);
      }
    }
    if (preview) showPreview(view, view.entries[index]);
    else view.entries[index]?.button.focus();
  }

  function load(view) {
    if (document.activeElement === retry) query.focus();
    hidePreview();
    view.loading = true;
    view.inserted = false;
    view.moves = [];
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
        finishMoves(view);
      }
    });
  }

  function open(initialQuery = '') {
    const next = context();
    if (!next || active?.inserting) return;
    const directory = typeof next.cwd === 'string' && next.cwd.startsWith('/') ? next.cwd : '';
    cancelReveal();
    input.reset();
    active = {...next, openedAt:Date.now(), cwd: directory, rows: [], entries: [], diagnostics: [], unique: false};
    help.open = false;
    query.value = initialQuery; cwd.value = ''; outcome.value = 'all';
    directories(active);
    if (!dialog.open) dialog.showModal();
    query.focus();
    load(active);
  }

  function changeFilter(action) {
    if (!active || !current(active)) return;
    noteInteraction();
    if (active.preview) {
      if ([detail, copyButton, back].includes(document.activeElement)) query.focus();
      hidePreview();
    }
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
  dismiss.addEventListener('click', () => close(true));
  dialog.addEventListener('close', () => { if (!dialog.open) retire(); });
  dialog.addEventListener('cancel', event => {
    if (input.composing) return event.preventDefault();
    if (!active?.preview && !help.open) return retire();
    event.preventDefault();
    dismissLayer();
  });
  back.addEventListener('click', returnToList);
  copyButton.addEventListener('click', copyCommand);
  copyDirectoryButton.addEventListener('click', copyDirectory);
  previousPage.addEventListener('click', () => turnPage(-1));
  nextPage.addEventListener('click', () => turnPage(1));
  retry.addEventListener('click', () => { if (active && !active.loading && !active.inserting && !input.composing) load(active); });
  here.addEventListener('click', () => changeFilter('d'));
  unique.addEventListener('click', () => changeFilter('u'));
  reset.addEventListener('click', () => changeFilter('reset'));
  for (const control of [cwd, outcome]) control.addEventListener('change', () => changeFilter());
  const input = bindFilterInput(query, () => changeFilter(), () => {
    if (!active) return;
    noteInteraction();
    if (active.preview) hidePreview();
    render(active);
  });
  query.addEventListener('blur', noteInteraction);
  win?.addEventListener?.('resize', () => {
    if (active?.preview) status.style.minHeight = '';
  });
  win?.addEventListener?.('blur', () => {
    noteInteraction();
    // The physical release can belong to another window.
    heldActions.clear();
    heldDirectory.clear();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (active) recall(active, active.selected);
  });

  // Releasing a modifier first can turn the held key into text in the
  // search field or a different shortcut in the newly focused terminal.
  function reserveShortcut(event, allowRepeat = false) {
    event.preventDefault();
    if (!event.repeat) heldActions.hold(event, {allowRepeat});
  }
  dialog.addEventListener('keydown', event => {
    if (!active || !current(active)) return;
    if (active.inserting && event.target === query && !event.repeat) active.keepSearch = true;
    if (input.composing || event.isComposing || event.keyCode === 229 || event.key === 'Process') {
      heldActions.holdComposition(event);
      return;
    }
    if (event.defaultPrevented) return;
    if (event.key === 'Enter' || event.key === 'Escape') {
      heldActions.hold(event);
      // An IME can consume the initial keydown. A repeat delivered after
      // preedit settles must not activate the now-enabled form or dismiss it.
      if (event.repeat) return event.preventDefault();
    } else if (!event.repeat) {
      // Editing and navigation can repeat here, never in the returned PTY.
      heldActions.hold(event, {allowRepeat:true});
    }
    const reverseTab = event.key === 'ISO_Left_Tab' || event.key === 'ISOLeftTab';
    if ((event.key === 'Tab' || event.code === 'Tab' || reverseTab) && !event.ctrlKey && !event.altKey &&
        eligibleKey(event, !!event.shiftKey)) {
      // The last enabled stop can still be Copy, paging, or Preview
      // when the current catalog no longer allows another insertion.
      const first = active.preview ? back : retry.disabled ? dismiss : retry;
      const last = [submit, copyDirectoryButton, active.preview && copyButton, nextPage, previousPage,
        active.preview ? detail : active.selected?.inspect, reset].find(node => node && !node.hidden && !node.disabled);
      const reverse = event.shiftKey || reverseTab;
      if (event.target === (reverse ? first : last)) {
        event.preventDefault();
        (reverse ? last : first).focus();
      }
      return;
    }
    // An input-source switch can reach the page as Ctrl+(Shift+)Space.
    // Browsers otherwise activate the focused button on Space release.
    if (event.ctrlKey && !event.altKey && (event.key === ' ' || event.code === 'Space') &&
        eligibleKey(event, !!event.shiftKey) &&
        (event.target === query || ['BUTTON', 'SELECT', 'SUMMARY'].includes(event.target?.tagName)))
      return reserveShortcut(event);
    if (eligibleKey(event) && event.altKey && !event.ctrlKey && event.key.toLowerCase() === 'd') {
      event.preventDefault();
      if (!event.repeat && !heldDirectory.has(physicalKey(event))) {
        heldDirectory.add(physicalKey(event));
        void copyDirectory();
      }
      return;
    }
    if (active.preview && eligibleKey(event, true) && event.ctrlKey && !event.altKey && event.key.toLowerCase() === 'c') {
      reserveShortcut(event);
      if (!event.repeat) copyCommand();
      return;
    }
    if (!eligibleKey(event)) return;
    if (event.altKey) {
      if (event.ctrlKey || (event.key !== 'PageUp' && event.key !== 'PageDown')) return;
      reserveShortcut(event);
      noteInteraction();
      if (!event.repeat) turnPage(event.key === 'PageUp' ? -1 : 1);
      return;
    }
    const key = event.key.toLowerCase();
    if (event.ctrlKey && ['d', 'o', 'u'].includes(key)) {
      reserveShortcut(event);
      if (!event.repeat && (key !== 'd' || active.cwd)) changeFilter(key);
      return;
    }
    // Some search controls always consume Escape and others cancel the
    // dialog immediately. Unwind one layer per press on every platform.
    if (!event.ctrlKey && key === 'escape' && (active.preview || help.open || event.target === query)) {
      event.preventDefault();
      if (active.preview || help.open) dismissLayer();
      else if (query.value) {
        query.value = '';
        changeFilter();
      } else close(true);
      return;
    }
    if (active.inserting) return;
    const browse = event.ctrlKey && (key === 'n' || key === 'p');
    if (active.loading && event.target === query) {
      const step = shortcut(event);
      if (step === 'enter') {
        event.preventDefault();
        noteInteraction();
        return;
      }
      if (step === 'f4' || motions.has(step)) {
        reserveShortcut(event, step !== 'f4');
        if (active.moves.length < pageSize && !(step === 'f4' && event.repeat)) active.moves.push(step);
        return;
      }
    }
    if (!event.ctrlKey && key === 'f4') {
      reserveShortcut(event);
      if (!event.repeat) {
        if (active.preview) returnToList();
        else showPreview(active, active.selected);
      }
      return;
    }
    if (event.ctrlKey && key === 'f') {
      reserveShortcut(event);
      noteInteraction();
      if (!event.repeat) {
        if (active.preview) { hidePreview(); render(active); }
        query.focus(); query.select();
      }
      return;
    }
    if (active.preview) {
      if (browse) {
        reserveShortcut(event, true);
        const index = active.entries.indexOf(active.preview);
        showPreview(active, active.entries[index + (key === 'n' ? 1 : -1)]);
      } else if (event.target === detail && !event.ctrlKey && key === 'enter') {
        event.preventDefault();
        if (!event.repeat) recall(active, active.preview);
      }
      return;
    }
    const control = active.inserted || event.target === active.selected?.inspect ? 'inspect' : 'button';
    if (browse && event.target === query && !active.entries.length) return reserveShortcut(event, true);
    const target = moveRecallFocus(event, query, active.entries.map(entry => entry[control]), active.selected?.[control], pageMove);
    // A second Ctrl+End after scrolling away doesn't fire another focus event.
    if (target && target === event.target && !event.repeat) {
      target.scrollIntoView?.({block:'nearest'});
      settleSelection(active);
    }
    if (event.ctrlKey && event.defaultPrevented && !event.repeat) heldActions.hold(event, {allowRepeat:browse});
  });
  document.addEventListener('keydown', event => {
    if (heldActions.blocks(event, !dialog.open) ||
        (heldDirectory.size && heldDirectory.has(physicalKey(event)) && (!dialog.open || event.repeat || !event.altKey))) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  }, true);
  document.addEventListener('keyup', event => {
    heldActions.release(event);
    if (heldDirectory.size) heldDirectory.delete(physicalKey(event));
  }, true);

  return {
    open,
    updateOwner() {
      if (active && (!current(active) || (active.cwd && !context()?.cwd))) close();
      if (active) copyDirectoryButton.disabled = Boolean(active.copying) || !directoryText(active, active.preview ?? active.selected);
      const disabled = !context();
      if (toggle.disabled !== disabled) toggle.disabled = disabled;
    },
  };
}
