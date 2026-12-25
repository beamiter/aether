import {readingPosition, readingTop} from './codex-ide-navigation.js';

// A selector must occupy the first word. Keep literal whitespace in ordinary
// searches and let ##3 or ##last escape a literal issue or tag.
function parseTurn(value) {
  const prefix = value.match(/^\s*#(#?)(\d+|last)(?:\s+|$)/iu);
  if (!prefix) return {turn:null, needle:value};
  if (prefix[1]) return {turn:null, needle:value.trimStart().slice(1)};
  const turn = prefix[2].toLowerCase() === 'last' ? 'last' : Number(prefix[2]);
  return {turn, needle:value.slice(prefix[0].length).trimEnd()};
}

function turnRows(rows, turn) {
  if (turn === null) return rows;
  // Resuming a thread can assign fresh IDs to every entry. Use the same
  // document order as Questions, excluding the provisional local echo.
  const confirmed = rows.filter(row => row.id > 0);
  const starts = [];
  confirmed.forEach((row, i) => { if (row.kind === 'user') starts.push(i); });
  const index = turn === 'last' ? starts.length - 1 : turn - 1;
  if (!(index >= 0 && index < starts.length)) return [];
  return confirmed.slice(starts[index], starts[index + 1]);
}

// Search displayed text, including syntax tokens and inline Markdown, without
// rewriting message nodes or disturbing a selection, copy button or approval.
function searchableBlocks(row) {
  if (row.isActivity) {
    // The server prefixes single-command details with the summary.
    if (!row.details || row.details === row.text) return [row.heading];
    if (row.details.startsWith(row.text + '\n')) return [row.content];
    return [row.heading, row.content];
  }
  if (row.content) return [row.content];
  return Array.from(row.bodyBox.querySelectorAll('p, h2, h3, h4, h5, h6, li, td, th, blockquote, pre, .codex-ide-code-body'));
}

function scan(row, pattern) {
  const blocks = [];
  let count = 0, length = 0;
  for (const block of searchableBlocks(row)) {
    const text = block.textContent;
    const starts = [];
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      starts.push(match.index);
      length = match[0].length;
      if (!pattern.global) break;
    }
    if (starts.length) blocks.push({block, starts});
    count += starts.length;
    // A bare selector gives one short anchor per nonempty message.
    if (!pattern.global && count) break;
  }
  return {pattern, blocks, count, length};
}

// One range for the selected occurrence, even across multiple syntax spans.
// A frequent one-character query need not create a DOM node per occurrence.
function matchRange(document, block, start, end) {
  if (!document.createTreeWalker) return null;
  const walker = document.createTreeWalker(block, 4 /* SHOW_TEXT */);
  const range = document.createRange();
  let offset = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const next = offset + node.length;
    if (start >= offset && start < next) range.setStart(node, start - offset);
    if (end <= next) {
      range.setEnd(node, end - offset);
      return range;
    }
    offset = next;
  }
  return null;
}

export function installConversationSearch(document, get, entryCache, onNavigate, resize) {
  const items = get('entries'), query = get('find'), status = get('find-status');
  const previous = get('find-prev'), next = get('find-next'), clear = get('find-clear');
  const scope = get('find-scope'), go = get('find-go');
  const bar = get('find-bar'), toggle = get('find-toggle');
  const win = document.defaultView;
  const highlights = win?.CSS?.highlights;
  const name = 'codex-conversation-hit';
  let rows = [], term = '', pattern = null, total = 0, index = 0;
  let turn = null, candidates = [];
  let selected = null, autoOpened = null, origin = null, composing = false;
  scope.value = 'all';
  go.disabled = true;
  bar.hidden = true;

  function display(visible) {
    bar.hidden = !visible;
    toggle.setAttribute('aria-expanded', String(visible));
  }
  function open() {
    if (query.disabled) return;
    if (bar.hidden) resize(() => display(true));
    query.focus(); query.select();
  }
  function close() {
    reset(true);
    toggle.focus();
  }

  function inScope(row) {
    if (scope.value === 'changes') return row.kind === 'activity' && row.itemType === 'fileChange';
    return scope.value === 'all' ||
      (row.kind === scope.value && (row.kind !== 'user' || row.id > 0));
  }
  function updateControls() {
    const label = !term ? '' : total ? `${index + 1} / ${total}` : 'No matches';
    if (status.textContent !== label) status.textContent = label;
    previous.disabled = next.disabled = !total;
    clear.disabled = !term && scope.value === 'all';
  }
  function release() {
    if (selected) delete selected.row.node.dataset.findCurrent;
    selected = null;
    go.disabled = true;
    highlights?.delete(name);
    if (autoOpened) autoOpened.open = false;
    autoOpened = null;
  }
  function revealHit({row, range, block}) {
    const rect = range?.getBoundingClientRect() ?? block.getBoundingClientRect?.() ??
      row.node.getBoundingClientRect?.();
    if (rect) items.scrollTop += rect.top - items.getBoundingClientRect().top -
      Math.max(0, (items.clientHeight - (rect.height ?? 0)) / 2);
  }
  // An approval or side pane can shrink the transcript while its top row
  // stays put. Keep a visible hit in view without undoing a manual scroll.
  function visibleHit() {
    if (!selected?.range) return null;
    const rect = selected.range.getBoundingClientRect(), box = items.getBoundingClientRect();
    if (!rect.height || rect.bottom <= box.top || rect.top >= box.bottom) return null;
    return {key:selected.row.key, ordinal:selected.ordinal, width:items.clientWidth, height:items.clientHeight};
  }
  function keepVisible(hit) {
    if (!hit || !selected?.range || selected.row.key !== hit.key || selected.ordinal !== hit.ordinal ||
        (items.clientWidth === hit.width && items.clientHeight === hit.height)) return;
    const rect = selected.range.getBoundingClientRect(), box = items.getBoundingClientRect();
    if (rect.top < box.top || rect.bottom > box.bottom) revealHit(selected);
  }
  function show(reveal, moved = false) {
    updateControls();
    if (!total) { release(); return; }
    let ordinal = index;
    for (const row of candidates) {
      if (!inScope(row)) continue;
      if (ordinal >= row.matches.count) { ordinal -= row.matches.count; continue; }
      // Reattaching nodes invalidates a live Range even if their text is unchanged.
      if (!reveal && !moved && selected?.matches === row.matches && selected.ordinal === ordinal) return;
      const hit = {row, matches: row.matches, ordinal};
      for (const {block, starts} of row.matches.blocks) {
        if (ordinal >= starts.length) { ordinal -= starts.length; continue; }
        release();
        go.disabled = !(row.id > 0);
        row.node.dataset.findCurrent = 'true';
        if (row.isActivity && block !== row.heading && !row.node.open) {
          autoOpened = row.node;
          autoOpened.open = true;
        }
        const start = starts[ordinal];
        const range = matchRange(document, block, start, start + row.matches.length);
        selected = {...hit, range, block};
        if (range && highlights && win.Highlight) highlights.set(name, new win.Highlight(range));
        if (reveal) revealHit(selected);
        return;
      }
    }
  }
  function refresh(entries, moved = false, reveal = false) {
    rows = entries;
    if (!term) return;
    total = 0;
    candidates = turnRows(rows, turn);
    for (const row of candidates) {
      if (!inScope(row)) continue;
      if (row.matches?.pattern !== pattern) row.matches = scan(row, pattern);
      // Older turns can be prepended and the server can evict old messages.
      if (row.key === selected?.row.key && selected.ordinal < row.matches.count)
        index = total + selected.ordinal;
      total += row.matches.count;
    }
    index = Math.max(0, Math.min(index, total - 1));
    show(reveal, moved);
  }
  function clearQuery() {
    release();
    for (const row of rows) row.matches = null;
    scope.value = 'all';
    turn = null; candidates = [];
    pattern = null; term = query.value = ''; total = index = 0;
    composing = false;
    updateControls();
  }
  function reset(restore = false, hide = true) {
    if (hide) display(false);
    clearQuery();
    // Choosing a scope without typing never left the selected question.
    if (origin && restore) {
      items.scrollTop = readingTop(items, origin, entryCache);
      onNavigate();
    }
    origin = null;
    if (!restore) rows = [];
  }
  function locate() {
    const hit = selected;
    if (!hit || composing || go.disabled || entryCache.get(hit.row.key) !== hit.row) return;
    // Keep an explicitly chosen activity open. Ordinary search navigation
    // and cancellation still restore the user's previous disclosure state.
    if (hit.row.isActivity) {
      autoOpened = null;
      hit.row.node.open = true;
    }
    clearQuery();
    origin = null;
    display(false);
    revealHit(hit);
    onNavigate(hit.row);
    items.focus({preventScroll:true});
  }
  function rescan() {
    // refresh retains the current occurrence by ID if it is still in scope.
    index = 0;
    refresh(rows, false, true);
    if (!total && origin) items.scrollTop = readingTop(items, origin, entryCache);
    onNavigate();
  }
  function find() {
    if (composing || query.value === term) return;
    if (!query.value) { reset(true, false); return; }
    // The match and the place the reader left may move independently when
    // older messages load, activities expand or the oldest rows are evicted.
    if (!term) origin = readingPosition(items, rows);
    release();
    term = query.value;
    const parsed = parseTurn(term);
    turn = parsed.turn;
    pattern = parsed.needle ?
      new RegExp(parsed.needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu') : /\S{1,24}/u;
    rescan();
  }
  function move(step) {
    if (!total || composing) return;
    index = (index + total + step) % total;
    show(true);
    onNavigate();
  }
  function keydown(event) {
    if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229) return false;
    if (event.altKey) {
      if (event.target !== query || event.key !== 'Enter' || event.ctrlKey || event.metaKey ||
          event.shiftKey || go.disabled) return false;
      event.preventDefault();
      if (!event.repeat) locate();
    } else if (event.ctrlKey || event.metaKey) {
      if (query.disabled || event.shiftKey || event.key.toLowerCase() !== 'f') return false;
      event.preventDefault();
      open();
    } else if ((event.key === 'Enter' && event.target === query) || (event.key === 'F3' && term)) {
      event.preventDefault();
      move(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape' && (!bar.hidden || term || scope.value !== 'all')) {
      event.preventDefault();
      close();
    } else return false;
    return true;
  }
  query.addEventListener('compositionstart', () => { composing = true; });
  query.addEventListener('compositionend', () => { composing = false; find(); });
  query.addEventListener('input', event => { if (!event?.isComposing) find(); });
  scope.addEventListener('change', () => {
    if (term) rescan();
    else updateControls();
    query.focus();
  });
  // Keep the same occurrence through streaming updates, but never activate
  // a replacement hit after eviction, a scope change or a thread switch.
  let pressed = null;
  function arm() {
    pressed = selected && {key:selected.row.key, ordinal:selected.ordinal, pattern, scope:scope.value};
  }
  go.addEventListener('pointerdown', arm);
  go.addEventListener('pointercancel', () => { pressed = null; });
  go.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.key === ' ') arm();
  });
  go.addEventListener('click', event => {
    const target = pressed;
    pressed = null;
    if (!target && event?.detail > 0) return;
    if (target && (target.key !== selected?.row.key || target.ordinal !== selected?.ordinal ||
        target.pattern !== pattern || target.scope !== scope.value)) return;
    locate();
  });
  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  clear.addEventListener('click', () => { reset(true, false); query.focus(); });
  toggle.addEventListener('click', () => bar.hidden ? open() : close());
  get('find-close').addEventListener('click', close);
  updateControls();
  return {refresh, reset, keydown, visibleHit, keepVisible, get active() { return !!term; },
    autoExpanded(node) { return autoOpened === node; },
    shift(delta) { if (origin) origin.top += delta; }};
}
