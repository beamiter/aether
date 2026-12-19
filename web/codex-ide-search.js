import {readingPosition, readingTop} from './codex-ide-navigation.js';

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
  let count = 0;
  for (const block of searchableBlocks(row)) {
    const text = block.textContent;
    const starts = [];
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) starts.push(match.index);
    if (starts.length) blocks.push({block, starts});
    count += starts.length;
  }
  return {pattern, blocks, count};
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

export function installConversationSearch(document, get, entryCache, onNavigate) {
  const items = get('entries'), query = get('find'), status = get('find-status');
  const previous = get('find-prev'), next = get('find-next'), clear = get('find-clear');
  const win = document.defaultView;
  const highlights = win?.CSS?.highlights;
  const name = 'codex-conversation-hit';
  let rows = [], term = '', pattern = null, total = 0, index = 0;
  let selected = null, autoOpened = null, origin = null, composing = false;

  function updateControls() {
    const label = !term ? '' : total ? `${index + 1} / ${total}` : 'No matches';
    if (status.textContent !== label) status.textContent = label;
    previous.disabled = next.disabled = !total;
    clear.disabled = !term;
  }
  function release() {
    if (selected) delete selected.row.node.dataset.findCurrent;
    selected = null;
    highlights?.delete(name);
    if (autoOpened) autoOpened.open = false;
    autoOpened = null;
  }
  function show(reveal, moved = false) {
    updateControls();
    if (!total) { release(); return; }
    let ordinal = index;
    for (const row of rows) {
      if (ordinal >= row.matches.count) { ordinal -= row.matches.count; continue; }
      // Reattaching nodes invalidates a live Range even if their text is unchanged.
      if (!reveal && !moved && selected?.matches === row.matches && selected.ordinal === ordinal) return;
      const hit = {row, matches: row.matches, ordinal};
      for (const {block, starts} of row.matches.blocks) {
        if (ordinal >= starts.length) { ordinal -= starts.length; continue; }
        release();
        selected = hit;
        row.node.dataset.findCurrent = 'true';
        if (row.isActivity && block !== row.heading && !row.node.open) {
          autoOpened = row.node;
          autoOpened.open = true;
        }
        const start = starts[ordinal];
        const range = matchRange(document, block, start, start + term.length);
        if (range && highlights && win.Highlight) highlights.set(name, new win.Highlight(range));
        if (reveal) {
          const rect = range?.getBoundingClientRect() ?? block.getBoundingClientRect?.();
          if (rect) items.scrollTop += rect.top - items.getBoundingClientRect().top -
            Math.max(0, (items.clientHeight - rect.height) / 2);
        }
        return;
      }
    }
  }
  function refresh(entries, moved = false, reveal = false) {
    rows = entries;
    if (!term) return;
    total = 0;
    for (const row of rows) {
      if (row.matches?.pattern !== pattern) row.matches = scan(row, pattern);
      // Older turns can be prepended and the server can evict old messages.
      if (row.key === selected?.row.key && selected.ordinal < row.matches.count)
        index = total + selected.ordinal;
      total += row.matches.count;
    }
    index = Math.max(0, Math.min(index, total - 1));
    show(reveal, moved);
  }
  function reset(restore = false) {
    release();
    for (const row of rows) row.matches = null;
    if (origin && restore) items.scrollTop = readingTop(items, origin, entryCache);
    origin = null;
    if (!restore) rows = [];
    pattern = null; term = query.value = ''; total = index = 0;
    composing = false;
    updateControls();
    if (restore) onNavigate();
  }
  function find() {
    if (composing || query.value === term) return;
    if (!query.value) { reset(true); return; }
    // The match and the place the reader left may move independently when
    // older messages load, activities expand or the oldest rows are evicted.
    if (!term) origin = readingPosition(items, rows);
    release();
    term = query.value;
    pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    index = 0;
    refresh(rows, false, true);
    if (!total) items.scrollTop = readingTop(items, origin, entryCache);
    onNavigate();
  }
  function move(step) {
    if (!total || composing) return;
    index = (index + total + step) % total;
    show(true);
    onNavigate();
  }
  function keydown(event) {
    if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229 || event.altKey) return false;
    if (event.ctrlKey || event.metaKey) {
      if (query.disabled || event.shiftKey || event.key.toLowerCase() !== 'f') return false;
      event.preventDefault();
      query.focus(); query.select();
    } else if ((event.key === 'Enter' && event.target === query) || (event.key === 'F3' && term)) {
      event.preventDefault();
      move(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape' && term) {
      event.preventDefault();
      reset(true);
    } else return false;
    return true;
  }
  query.addEventListener('compositionstart', () => { composing = true; });
  query.addEventListener('compositionend', () => { composing = false; find(); });
  query.addEventListener('input', event => { if (!event?.isComposing) find(); });
  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  clear.addEventListener('click', () => { reset(true); query.focus(); });
  updateControls();
  return {refresh, reset, keydown, get active() { return !!term; },
    autoExpanded(node) { return autoOpened === node; },
    shift(delta) { if (origin) origin.top += delta; }};
}
