import {plainTextRange, setPreText} from './preformatted-text.js';
import {indexSourceText, literalRanges} from './file-preview-source.js';
import {bindFilterInput} from './filter-input.js';

const MAX_SOURCE = 1024 * 1024;
const POLL_DELAY = 160;
const MATCH_LIMIT = 4096;
const isRunning = run => run?.outcome.kind === 'running';

export async function readNotebookFile(file) {
  if (!file?.name.toLowerCase().endsWith('.jtnb.md')) throw Error('Select a local .jtnb.md notebook.');
  if (file.size > MAX_SOURCE) throw Error('Notebook exceeds 1 MiB.');
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength > MAX_SOURCE) throw Error('Notebook exceeds 1 MiB.');
  try {
    return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
  } catch {
    throw Error('Notebook source must be UTF-8.');
  }
}

export function acceptsRun(snapshot, documentId, previous, cell = previous?.cell) {
  return snapshot?.documentId === documentId && snapshot.cell === cell &&
    typeof snapshot.runId === 'string' && Number.isSafeInteger(snapshot.revision) &&
    snapshot.revision >= 0 &&
    (!previous || (snapshot.runId === previous.runId && snapshot.revision > previous.revision));
}

export async function copyNotebookStream(snapshot, lane, invoke) {
  if (!snapshot || !['stdout', 'stderr'].includes(lane) || typeof snapshot[lane] !== 'string') {
    throw Error('No captured notebook stream to copy.');
  }
  await invoke('copy_terminal_text', {text: snapshot[lane]});
}

function outcomeLabel(outcome) {
  if (outcome.kind === 'running') return 'Running';
  if (outcome.kind === 'failed') return `Failed (${outcome.reason})`;
  const receipt = outcome.code === null ? `signal ${outcome.signal}` : `exit ${outcome.code}`;
  return `${outcome.kind === 'stopped' ? 'Stopped' : 'Exited'} (${receipt})`;
}

// Offsets belong to one displayed source part. Never search generated
// headings, interpreter labels, run output, or across a fence boundary.
export function notebookMatches(parts, query, scope = 'all', {matchCase, wholeWord} = {}) {
  const hits = [];
  for (const [part, block] of parts.entries()) {
    const prose = block.kind === 'text';
    if (prose && (scope !== 'all' || !query)) continue;
    if (scope === 'runnable' && !block.interpreter) continue;
    // With no query the arrows visit each code cell once, including empty ones.
    if (!query) {
      hits.push({part});
      continue;
    }
    const text = prose ? block.text : block.source;
    for (const {start, end} of literalRanges(text, query, matchCase, wholeWord)) {
      if (hits.length === MATCH_LIMIT) return {hits, truncated: true};
      hits.push({part, start, end});
    }
  }
  return {hits, truncated: false};
}

function notebookNavigation(document, root) {
  const get = id => document.getElementById('notebook-' + id);
  const query = get('query'), scope = get('scope'), count = get('matches');
  const sensitive = get('match-case'), word = get('whole-word'), location = get('location');
  const previous = get('prev'), next = get('next');
  const win = document.defaultView, highlights = win?.CSS?.highlights;
  const highlight = 'notebook-current';
  let blocks = [], entries = [], hits = [], groups = [], index = -1, truncated = false;
  let term, filter, matchCase, wholeWord;
  const input = bindFilterInput(query, () => {
    // A final native input can arrive after Close has retired its snapshot.
    if (get('document').hidden) query.value = '';
    else search();
  }, () => { previous.disabled = next.disabled = true; });

  function clearMark() {
    if (index < 0) return;
    const {part, start} = hits[index];
    const entry = entries[part];
    if (start === undefined) delete entry.section.dataset.current;
    else if (!highlights?.delete(highlight)) setPreText(entry.pre, entry.text);
    index = -1;
  }

  // Editing even one text node can reflow a whole 1 MiB section. Use a
  // range on the original text for large sources. Reveal it in both the
  // independently scrolling code block and the enclosing workbench.
  function revealRange(pre, start, end) {
    const range = plainTextRange(document, pre, start, end);
    highlights.set(highlight, new win.Highlight(range));
    const hit = range.getBoundingClientRect(), box = pre.getBoundingClientRect();
    pre.scrollTop += hit.top - box.top - (pre.clientHeight - hit.height) / 2;
    pre.scrollLeft += hit.left - box.left - Math.max(0, (pre.clientWidth - hit.width) / 2);
    pre.scrollIntoView({block: 'center', inline: 'nearest'});
    const panel = root.closest('.panel-content');
    const top = get('find').getBoundingClientRect().bottom;
    const bottom = panel.getBoundingClientRect().bottom;
    panel.scrollTop += range.getBoundingClientRect().top - (top + bottom - hit.height) / 2;
  }

  function describe() {
    if (index >= 0) count.textContent = (index + 1) + ' / ' + hits.length + (truncated ? '+' : '');
    else if (query.value) count.textContent = 'No matches';
    else count.textContent = hits.length === 1 ? '1 cell' : hits.length + ' cells';
    previous.disabled = next.disabled = input.composing || !hits.length;
    if (index < 0) {
      location.textContent = '';
      return;
    }
    const {part, start} = hits[index], entry = entries[part];
    const label = entry.number ? 'Cell ' + entry.number : 'Text';
    // Index only visited parts. The snapshot is immutable across queries.
    if (start !== undefined) entry.lineAt ??= indexSourceText(entry.text).lineAt;
    location.textContent = start === undefined ? label : label + ' · Line ' + entry.lineAt(start);
  }

  function visit(target) {
    if (input.composing || query.value !== term || !hits[target]) return;
    if (hits[target].part !== hits[index]?.part) clearMark();
    index = target;
    const {part, start, end} = hits[index];
    const {section, pre, title, text} = entries[part];
    describe();
    if (start === undefined) {
      section.dataset.current = 'true';
      title.scrollIntoView({block: 'center'});
    } else if (text.length > 32768 && highlights && win.Highlight) {
      revealRange(pre, start, end);
    } else {
      // Keep only the current mark in the DOM, even in dense captures.
      const marker = document.createElement('mark');
      marker.textContent = text.slice(start, end);
      pre.replaceChildren(text.slice(0, start), marker, text.slice(end));
      marker.scrollIntoView({block: 'center', inline: 'nearest'});
    }
  }

  function step(direction, byPart = false) {
    const stops = byPart ? groups : hits;
    if (!stops.length) return;
    const current = byPart ? groups.findLastIndex(start => start <= index) : index;
    const target = current < 0 ? (direction > 0 ? 0 : stops.length - 1) :
      (current + direction + stops.length) % stops.length;
    visit(byPart ? groups[target] : target);
  }

  function search() {
    if (input.composing) return;
    if (term === query.value && filter === scope.value &&
        matchCase === sensitive.checked && wholeWord === word.checked) return describe();
    term = query.value;
    filter = scope.value;
    matchCase = sensitive.checked;
    wholeWord = word.checked;
    clearMark();
    ({hits, truncated} = notebookMatches(blocks, term, filter, {matchCase, wholeWord}));
    groups = [];
    hits.forEach(({part}, i) => { if (part !== hits[i - 1]?.part) groups.push(i); });
    if (query.value && hits.length) step(1);
    else describe();
  }

  previous.addEventListener('click', () => step(-1));
  next.addEventListener('click', () => step(1));
  for (const control of [scope, sensitive, word]) control.addEventListener('change', search);
  function keydown(event) {
    if (!root.open || get('document').hidden || input.composing || event.isComposing || event.keyCode === 229 ||
        event.defaultPrevented || event.altKey || event.metaKey) return;
    if (event.ctrlKey && !event.shiftKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      query.focus();
      query.select();
    } else if (!event.ctrlKey && (event.key === 'F3' || (event.target === query && event.key === 'Enter'))) {
      event.preventDefault();
      // A jump can scroll a focused Run button out of view. The next
      // Enter must stay in Find even if the previous cell is still live.
      if (event.target !== query) query.focus({preventScroll: true});
      if (!event.repeat) step(event.shiftKey ? -1 : 1);
    } else if (event.target === query && !event.shiftKey) {
      if (event.ctrlKey && (event.key === 'Home' || event.key === 'End')) {
        event.preventDefault();
        visit(event.key === 'Home' ? 0 : hits.length - 1);
      } else if (!event.ctrlKey && (event.key === 'PageUp' || event.key === 'PageDown')) {
        event.preventDefault();
        step(event.key === 'PageUp' ? -1 : 1, true);
      } else if (!event.ctrlKey && event.key === 'Escape' && query.value) {
        event.preventDefault();
        query.value = '';
        search();
      }
    }
  }
  root.addEventListener('keydown', keydown);
  document.getElementById('center-heading').addEventListener('keydown', event => {
    if (document.getElementById('terminal-tools').dataset.center === 'local-notebook') keydown(event);
  });
  return (source, items) => {
    highlights?.delete(highlight);
    blocks = source;
    entries = items;
    term = null;
    index = -1;
    input.reset();
    sensitive.checked = word.checked = false;
    query.value = '';
    scope.value = 'all';
    search();
  };
}

export function installNotebook(document, invoke) {
  const byId = id => document.getElementById(id);
  const root = byId('local-notebook');
  const picker = byId('notebook-file');
  const open = byId('notebook-open');
  const close = byId('notebook-close');
  const status = byId('notebook-status');
  const content = byId('notebook-document');
  const parts = byId('notebook-parts');
  const result = byId('notebook-run-result');
  const resetNavigation = notebookNavigation(document, root);
  const showOutput = byId('notebook-show-output');
  const cells = new Map();
  let current = null, run = null, busy = false, stopPending = false, timer = null;
  const lanes = ['stdout', 'stderr'];
  let copying = null, warning = null;
  const request = (action, fields = {}) => invoke('local_notebook', {request: {action, ...fields}});
  function notice(message, source = null) {
    warning = source;
    if (status.textContent !== message) status.textContent = message;
  }

  function copyControls() {
    for (const lane of lanes) {
      const button = byId('notebook-copy-' + lane);
      const text = run?.[lane];
      // Native GTK clipboard writes reject empty text and embedded NUL.
      const reason = !text ? 'No captured ' + lane + ' yet.' :
        text.includes('\0') ? 'Cannot copy text containing NUL.' : '';
      const disabled = !!(reason || busy || copying);
      if (button.disabled !== disabled) button.disabled = disabled;
      if (button.title !== reason) button.title = reason;
    }
  }

  function controls() {
    const locked = busy || isRunning(run);
    picker.disabled = locked;
    open.disabled = locked || picker.files.length !== 1;
    close.disabled = locked || !current;
    copyControls();
    for (const [cell, {start, stop}] of cells) {
      if (!start) continue;
      start.disabled = locked;
      stop.disabled = busy || stopPending || !isRunning(run) || cell !== run.cell;
    }
  }

  function element(tag, value) {
    const node = document.createElement(tag);
    node.textContent = value;
    return node;
  }

  function cellButton(label, action, cell, number, handler) {
    const button = element('button', label);
    button.type = 'button';
    button.dataset[action] = String(cell);
    button.setAttribute('aria-label', `${label} ${number}`);
    button.addEventListener('click', handler);
    return button;
  }

  function showDocument(value, active = null) {
    current = value;
    content.hidden = !value;
    parts.replaceChildren();
    cells.clear();
    const entries = [];
    byId('notebook-title').textContent = value?.name ?? '';
    byId('notebook-source-id').textContent = value ? 'Local snapshot · SHA-256 ' + value.sha256 : '';
    if (value) {
      let cellNumber = 0;
      for (const part of value.parts) {
        const pre = document.createElement('pre');
        const text = part.kind === 'text' ? part.text : part.source;
        setPreText(pre, text);
        if (part.kind === 'text') {
          parts.append(pre);
          entries.push({text, pre});
          continue;
        }
        const number = ++cellNumber;
        const section = document.createElement('section');
        section.dataset.notebookCell = String(part.index);
        const label = part.info || part.interpreter || 'Read-only code';
        const title = element('h3', 'Cell ' + number + ' · ' + label);
        title.tabIndex = -1;
        const entry = {text, section, title, pre, number};
        entries.push(entry);
        cells.set(part.index, entry);
        section.append(title, entry.pre);
        if (part.interpreter) {
          entry.start = cellButton('Run cell', 'notebookRun', part.index, number,
            () => { if (current === value) void startCell(part.index); });
          entry.stop = cellButton('Stop cell', 'notebookStop', part.index, number,
            () => { if (current === value) void stopCell(part.index); });
          section.append(entry.start, entry.stop);
          const interpreter = element('span', part.interpreter);
          interpreter.className = 'note';
          section.append(interpreter);
        }
        parts.append(section);
      }
    }
    resetNavigation(value?.parts ?? [], entries);
    showRun(active);
  }

  function reveal(title) {
    if (!title) return;
    title.focus({preventScroll: true});
    title.scrollIntoView({block: 'center'});
  }
  showOutput.addEventListener('click', () => { if (run) reveal(byId('notebook-run-title')); });
  byId('notebook-show-cell').addEventListener('click', () => { if (run) reveal(cells.get(run.cell)?.title); });

  function showRun(value) {
    clearTimeout(timer);
    // Incremental polls only change output. Keep an untouched lane's
    // selection and skip writes to every cell's controls on each tick.
    const streaming = isRunning(run) && isRunning(value) && value.runId === run.runId;
    if (!streaming) {
      showOutput.hidden = result.hidden = !value;
      const title = cells.get(value?.cell)?.title.textContent ?? 'Cell';
      byId('notebook-run-title').textContent = value ? title + ' · ' + outcomeLabel(value.outcome) : '';
    }
    for (const lane of lanes) {
      if (run?.[lane] !== value?.[lane]) setPreText(byId('notebook-' + lane), value?.[lane] ?? '');
    }
    if (run?.runId !== value?.runId || run?.documentId !== value?.documentId) copying = null;
    run = value;
    byId('notebook-output-limit').hidden = !value?.truncated;
    if (!isRunning(value)) stopPending = false;
    if (streaming) copyControls();
    else controls();
    if (isRunning(value)) timer = setTimeout(() => void poll(value), POLL_DELAY);
  }

  async function poll(previous) {
    try {
      const response = await request('poll', {documentId: previous.documentId, runId: previous.runId, after: previous.revision});
      if (run !== previous) return;
      if (response.kind !== 'run') throw Error('Invalid notebook status receipt.');
      if (response.value && !acceptsRun(response.value, current?.documentId, previous)) throw Error('Stale notebook status receipt.');
      if (warning === 'poll') notice('');
      if (response.value) {
        showRun(response.value);
        return;
      }
    } catch (error) {
      if (run !== previous) return;
      notice(String(error), 'poll');
    }
    if (run === previous) timer = setTimeout(() => void poll(previous), POLL_DELAY);
  }

  async function perform(action, source) {
    if (busy) return;
    busy = true;
    controls();
    try { await action(); }
    catch (error) { notice(String(error), source); }
    finally { busy = false; controls(); }
  }

  async function startCell(cell) {
    if (!current || isRunning(run)) return;
    await perform(async () => {
      const response = await request('run', {documentId: current.documentId, cell});
      if (response.kind !== 'run' || !acceptsRun(response.value, current.documentId, null, cell)) throw Error('Invalid notebook run receipt.');
      showRun(response.value);
      notice('');
    });
  }

  async function stopCell(cell) {
    if (stopPending || !isRunning(run) || run.cell !== cell) return;
    await perform(async () => {
      const response = await request('stop', {documentId: run.documentId, runId: run.runId});
      if (response.kind !== 'stopping') throw Error('Invalid notebook stop receipt.');
      stopPending = isRunning(run);
      if (warning === 'stop') notice('');
    }, 'stop');
  }

  for (const lane of lanes) {
    const button = byId('notebook-copy-' + lane);
    button.addEventListener('click', async () => {
      if (!run || button.disabled) return;
      // Both lanes share the clipboard. Polls can replace the displayed
      // snapshot while the native write still belongs to this same run.
      const captured = run;
      copying = captured;
      copyControls();
      try {
        await copyNotebookStream(captured, lane, invoke);
        if (copying === captured) notice('Captured ' + lane + ' copied.' +
          (run[lane] === captured[lane] ? '' : ' Newer output is available.'));
      } catch (error) {
        if (copying === captured) notice('Could not copy ' + lane + ': ' + String(error));
      } finally {
        if (copying === captured) {
          copying = null;
          copyControls();
        }
      }
    });
  }
  picker.addEventListener('change', controls);
  byId('notebook-open-form').addEventListener('submit', event => {
    event.preventDefault();
    if (picker.files.length !== 1 || isRunning(run)) return;
    void perform(async () => {
      const file = picker.files[0];
      const source = await readNotebookFile(file);
      const response = await request('open', {replacing: current?.documentId ?? null, name: file.name, source});
      if (response.kind !== 'document') throw Error('Invalid notebook open receipt.');
      showDocument(response.value);
      picker.value = '';
      notice('');
    });
  });
  close.addEventListener('click', () => {
    if (!current || isRunning(run)) return;
    void perform(async () => {
      const response = await request('close', {documentId: current.documentId});
      if (response.kind !== 'closed') throw Error('Invalid notebook close receipt.');
      showDocument(null);
      notice('Notebook closed.');
      picker.focus();
    });
  });
  root.hidden = false;
  void perform(async () => {
    const response = await request('inspect');
    if (response.kind !== 'state') throw Error('Invalid notebook state receipt.');
    showDocument(response.value.document, response.value.run);
  });
}

const invoke = globalThis.window?.__TAURI__?.core?.invoke;
if (invoke) installNotebook(document, invoke);
