import {firstIndex, readingPosition, readingTop} from './codex-ide-navigation.js';
import {conversationQuery} from './codex-ide-find-query.js';
import {installConversationResults} from './codex-ide-results.js';
import {installResultCopy} from './codex-ide-copy-results.js';
import {installRecentSearches} from './codex-ide-recent.js';
import {installMatchJump} from './codex-ide-match-jump.js';
import {setLabel} from './codex-ide-render.js';
import {bindFilterInput} from './filter-input.js';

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

function scan(row, {pattern, rewind, kinds, phrases}) {
  if (!kinds.every(test => test(row))) return {pattern, count:0};
  const nodes = searchableBlocks(row);
  // Read each rendered block once. Different requirements can match
  // different blocks, but a single phrase cannot cross a block boundary.
  const texts = phrases.length ? nodes.map(node => node.textContent) : null;
  if (texts && !phrases.every(test => test(texts))) return {pattern, count:0};
  const blocks = [];
  let count = 0, length = 0;
  for (let i = 0; i < nodes.length; i++) {
    const block = nodes[i], text = texts ? texts[i] : block.textContent;
    const starts = [];
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      const delimiter = match[1]?.length ?? 0;
      starts.push(match.index + delimiter);
      length = match[0].length - delimiter;
      if (rewind) pattern.lastIndex -= rewind;
      if (!pattern.global) break;
    }
    if (starts.length) blocks.push({block, starts, offset:count});
    count += starts.length;
    // A bare selector gives one short anchor per nonempty message.
    if (!pattern.global && count) break;
  }
  return {pattern, blocks, count, length};
}

// Only nonempty rows and blocks are indexed. The first starts at zero,
// so an occurrence belongs to the last offset at or below its index.
function containing(parts, index) {
  return parts[firstIndex(parts, part => part.offset > index) - 1];
}

// Changing modes can remove or add hits before the active one. Track the
// displayed block and UTF-16 offset, not its old rank within this message.
function reselect(matches, selected) {
  const part = matches.blocks.find(part => part.block === selected.block);
  if (!part) return 0;
  const inBlock = firstIndex(part.starts, start => start >= selected.start);
  return Math.min(part.offset + inBlock, matches.count - 1);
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
  const items = get('entries'), status = get('find-status');
  let edited = false, pendingClear = null;
  let query = get('find'), input = bindQuery(query);
  const previous = get('find-prev'), next = get('find-next'), clear = get('find-clear');
  const scope = get('find-scope'), go = get('find-go');
  const sensitive = get('find-case'), word = get('find-word'), optionsStatus = get('find-options-status');
  const bookmark = get('find-bookmark'), saved = get('find-saved');
  // Store only stable identities. A streaming reply may switch to Markdown,
  // replacing its DOM and match index without changing its identity.
  const bookmarks = new Map();
  // A single reversible removal, including a confirmed batch. As for
  // bookmarks, hold only identities, never message text or detached nodes.
  const removed = new Map(), restoreButton = get('find-restore');
  let restoreRevision = 0, restorePress = null;
  let savedOnly = false;
  const bar = get('find-bar'), toggle = get('find-toggle');
  const win = document.defaultView;
  const highlights = win?.CSS?.highlights;
  const name = 'codex-conversation-hit';
  let rows = [], term = '', compiled = null, total = 0, index = 0;
  let questionStarts = null, hits = [];
  let selected = null, autoOpened = null, origin = null, pressed = null;
  let message = 0;
  let matchCase = false, wholeWord = false, justJumped = false;
  const recent = installRecentSearches(document, get,
    () => ({term, scope:scope.value, matchCase, wholeWord, savedOnly}), recall);
  const results = installConversationResults(document, get, {jump:jumpMessage, toggle:toggleResults});
  const excerpts = installResultCopy(document, get, () => ({hits, message, index, savedOnly}),
    bookmarkChoices, removeBookmarks);
  const picker = installMatchJump(document, get, () => hits, () => rows, at => {
    justJumped = true;
    remember();
    index = at;
    show(true);
    onNavigate();
  });
  function bindQuery(field) {
    edited = false;
    return bindFilterInput(field, () => {
      if (field === query) find();
    }, () => {
      if (field !== query) return;
      pressed = null;
      restoreRevision++;
      updateControls();
    });
  }
  query.title = (query.title ? query.title + '\n' : '') +
    'Try #2..last in:command,change has:"src/" -has:retry error or 类型：命令，变更 含：编译 -含：重试 错误. ' +
    'Types include question, reply, plan, activity, command, group, change and notice.\n' +
    'Alt+↑ and Alt+↓ recall recent searches and their options. ' +
    'Ctrl+G jumps by match or message number. Alt+C matches case. Alt+W matches whole words. ' +
    'Alt+B bookmarks a message. Alt+S filters bookmarks. Alt+U restores the last removal. ' +
    'Alt+Y opens excerpt copying and batch bookmarks. Use ↑ or ↓ to browse matching messages. Enter moves between occurrences.';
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
  function hideResults() {
    if (results.visible) results.display(false);
  }
  function toggleResults(visible) {
    if (visible && (!total || input.composing)) return;
    resize(() => results.display(visible), visible);
    if (visible) results.render(hits, message, selected.ordinal, true);
    query.focus({preventScroll:true});
  }
  function jumpMessage(target, back = false) {
    if (!results.visible || !hits[target] || input.composing) return;
    remember();
    if (back) toggleResults(false);
    if (target !== message) index = hits[target].offset;
    show(true);
    onNavigate();
  }

  function inScope(row) {
    if (savedOnly && !bookmarks.has(row.key)) return false;
    if (scope.value === 'changes') return row.kind === 'activity' && row.itemType === 'fileChange';
    return scope.value === 'all' ||
      (row.kind === scope.value && (row.kind !== 'user' || row.id > 0));
  }
  function updateControls() {
    const label = compiled?.error ?? (!compiled ? '' : total ? `${index + 1} / ${total}` :
      savedOnly && !bookmarks.size ? 'No bookmarks' : 'No matches');
    if (status.textContent !== label) status.textContent = label;
    previous.disabled = next.disabled = !total || input.composing;
    recent.controls(input.composing);
    results.controls(!!total && !input.composing);
    excerpts.update(!!total && !input.composing);
    picker.refresh(index, total, !!total && !input.composing, !label);
    const current = hits[message];
    const marked = !!current?.saved;
    go.disabled = bookmark.disabled = input.composing || !(current?.row.id > 0);
    if (bookmark.getAttribute('aria-pressed') !== String(marked)) {
      bookmark.setAttribute('aria-pressed', String(marked));
      setLabel(bookmark, marked ? '★' : '☆');
    }
    saved.disabled = input.composing || (!savedOnly && !bookmarks.size);
    if (saved.getAttribute('aria-pressed') !== String(savedOnly))
      saved.setAttribute('aria-pressed', String(savedOnly));
    setLabel(saved, 'Saved ' + bookmarks.size);
    if (restoreButton.hidden !== !removed.size) restoreButton.hidden = !removed.size;
    const unavailable = !removed.size || input.composing;
    if (restoreButton.disabled !== unavailable) restoreButton.disabled = unavailable;
    setLabel(restoreButton, removed.size ? 'Restore ' + removed.size : '');
    clear.disabled = !compiled && scope.value === 'all' && !matchCase && !wholeWord;
    if (sensitive.disabled !== input.composing) sensitive.disabled = word.disabled = input.composing;
  }
  function saveHit(hit) {
    const {row} = hit;
    if (removed.delete(row.key)) restoreRevision++;
    bookmarks.set(row.key, {kind:row.kind, itemType:row.itemType});
    hit.saved = true;
  }
  function bookmarkChoices(parts) {
    const before = bookmarks.size;
    for (const {at} of parts) if (!hits[at].saved) saveHit(hits[at]);
    const added = bookmarks.size - before;
    // Adding bookmarks cannot remove a result, even under the Saved filter.
    if (added) {
      updateControls();
      results.render(hits, message, selected.ordinal, false);
    }
    return added ? 'Added ' + added + ' · Saved ' + bookmarks.size : 'Already saved';
  }
  function clearRemoved() {
    removed.clear();
    restoreRevision++;
  }
  function forget(key) {
    removed.set(key, bookmarks.get(key));
    bookmarks.delete(key);
  }
  function restoreBookmarks() {
    if (restoreButton.disabled || bar.hidden || input.composing || !removed.size) return;
    const count = removed.size;
    for (const [key, identity] of removed) bookmarks.set(key, identity);
    clearRemoved();
    // A surviving selection keeps its exact occurrence. Restoring the
    // last bookmark can also make an empty Saved search navigable again.
    if (savedOnly) rescan();
    else if (compiled) refresh(rows);
    else updateControls();
    optionsStatus.textContent = 'Restored ' + count + ' to Saved. ' + bookmarks.size + ' saved.';
    query.focus({preventScroll:true});
  }
  function removeBookmarks(parts) {
    if (!savedOnly || input.composing || !selected || !parts.every(part => hits[part.at]?.saved)) return;
    // If the current message goes away, land at the start of its next
    // surviving neighbor. Earlier removals can each span many occurrences.
    clearRemoved();
    let fallback = hits[message].offset;
    for (const {at} of parts) {
      const {row} = hits[at];
      if (at < message) fallback -= row.matches.count;
      forget(row.key);
    }
    rescan(fallback);
    optionsStatus.textContent = 'Removed ' + parts.length + ' from Saved. ' + bookmarks.size + ' remaining. Alt+U to restore.';
    query.focus({preventScroll:true});
  }
  function toggleBookmark() {
    if (bookmark.disabled || !selected || input.composing) return;
    const hit = hits[message], {row} = hit;
    if (hit.saved) {
      clearRemoved();
      forget(row.key);
      hit.saved = false;
    } else saveHit(hit);
    optionsStatus.textContent = (hit.saved ? 'Message bookmarked. ' : 'Bookmark removed. Alt+U to restore. ') +
      bookmarks.size + ' saved in this conversation.';
    if (savedOnly) {
      // Removing the selected message advances to the next one. Never skip
      // a message just because the previous one contained many occurrences.
      rescan(hit.offset);
    } else {
      updateControls();
      results.render(hits, message, selected.ordinal, false);
    }
    query.focus({preventScroll:true});
  }
  function toggleSaved() {
    if (saved.disabled || input.composing) return;
    pressed = null;
    recent.reset();
    savedOnly = !savedOnly;
    if (!savedOnly && !term) {
      clearQuery(true);
      restorePosition();
    } else {
      if (!compiled) {
        origin = readingPosition(items, rows);
        compiled = conversationQuery('');
      }
      rescan();
    }
    optionsStatus.textContent = savedOnly ? 'Only bookmarked messages' : 'Bookmark filter off';
    query.focus({preventScroll:true});
  }
  function setOptions(nextCase, nextWord, announce = false) {
    matchCase = nextCase;
    wholeWord = nextWord;
    sensitive.setAttribute('aria-pressed', String(matchCase));
    word.setAttribute('aria-pressed', String(wholeWord));
    optionsStatus.textContent = announce ?
      'Match case ' + (matchCase ? 'on' : 'off') + ', whole word ' + (wholeWord ? 'on' : 'off') : '';
  }
  function toggleOption(button) {
    if (input.composing || query.disabled) return;
    pressed = null;
    recent.reset();
    setOptions(button === sensitive ? !matchCase : matchCase, button === word ? !wholeWord : wholeWord, true);
    if (compiled) {
      compiled = conversationQuery(term, {matchCase, wholeWord});
      rescan();
    } else updateControls();
    query.focus({preventScroll:true});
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
    // Binary search both levels without walking all preceding messages.
    message = total ? firstIndex(hits, hit => hit.offset > index) - 1 : 0;
    updateControls();
    if (!total) { release(); hideResults(); return; }
    const {row, offset} = hits[message];
    const matches = row.matches, ordinal = index - offset;
    results.render(hits, message, ordinal, reveal);
    // Reattaching nodes invalidates a live Range even if their text is unchanged.
    if (!reveal && !moved && selected?.matches === matches && selected.ordinal === ordinal) return;
    const {block, starts, offset:blockOffset} = containing(matches.blocks, ordinal);
    release();
    go.disabled = input.composing || !(row.id > 0);
    row.node.dataset.findCurrent = 'true';
    if (row.isActivity && block !== row.heading && !row.node.open) {
      autoOpened = row.node;
      autoOpened.open = true;
    }
    const start = starts[ordinal - blockOffset];
    const range = matchRange(document, block, start, start + matches.length);
    selected = {row, matches, ordinal, range, block, start};
    if (range && highlights && win.Highlight) highlights.set(name, new win.Highlight(range));
    if (reveal) revealHit(selected);
  }
  function sameIdentity(key, identity) {
    const row = entryCache.get(key);
    return row?.kind === identity.kind && row.itemType === identity.itemType;
  }
  function refresh(entries, moved = false, reveal = false) {
    if (entries !== rows) {
      questionStarts = null;
      // A pending Space release sends click(detail=0), just like assistive
      // activation. Retain the invalid press until that click is consumed.
      if (pressed && !sameIdentity(pressed.key, pressed)) pressed.retired = true;
      const count = bookmarks.size, pending = removed.size;
      for (const group of [bookmarks, removed]) {
        for (const [key, identity] of group) {
          if (!sameIdentity(key, identity)) group.delete(key);
        }
      }
      if (pending !== removed.size) restoreRevision++;
      if (!compiled && (count !== bookmarks.size || pending !== removed.size)) updateControls();
    }
    rows = entries;
    if (!compiled) return;
    hits.length = total = 0;
    const {bounds, pattern, error} = compiled;
    let start = 0, end = error ? 0 : rows.length, question = 0;
    if (bounds) {
      // Use loaded document order, just like Questions. Streaming changes
      // text in place but replaces the row array when the order or kind changes.
      if (!questionStarts) {
        questionStarts = [];
        rows.forEach((row, i) => {
          if (row.id > 0 && row.kind === 'user') questionStarts.push(i);
        });
      }
      const range = bounds(questionStarts.length);
      if (!range) end = 0;
      else {
        start = questionStarts[range.from - 1];
        question = range.from - 1;
        end = questionStarts[range.to] ?? rows.length;
      }
    }
    let prompt = -1;
    for (let i = start; i < end; i++) {
      const row = rows[i];
      // Track the turn before applying the filters. A reply can match
      // without its question, even when browsing only saved messages.
      if (row.kind === 'user') {
        prompt = row.id > 0 ? i : -1;
        if (prompt >= 0) question++;
      }
      if ((bounds && !(row.id > 0)) || !inScope(row)) continue;
      if (row.matches?.pattern !== pattern) row.matches = scan(row, compiled);
      if (!row.matches.count) continue;
      // Older turns can be prepended and the server can evict old messages.
      if (row.key === selected?.row.key) {
        if (selected.matches.pattern !== pattern) index = total + reselect(row.matches, selected);
        else if (selected.ordinal < row.matches.count) index = total + selected.ordinal;
      }
      hits.push({row, offset:total, question, prompt, source:i, saved:bookmarks.has(row.key)});
      total += row.matches.count;
    }
    index = Math.max(0, Math.min(index, total - 1));
    show(reveal, moved);
  }
  function clearQuery(keepOptions = false) {
    recent.reset();
    picker.close(false);
    excerpts.close(false);
    justJumped = savedOnly = false;
    restoreRevision++;
    pressed = null;
    hideResults();
    release();
    for (const row of rows) row.matches = null;
    if (!keepOptions) {
      setOptions(false, false);
      scope.value = 'all';
    }
    compiled = null; questionStarts = null; hits = [];
    term = query.value = ''; total = index = 0;
    input.reset();
    query.setAttribute('aria-invalid', 'false');
    updateControls();
  }
  function restorePosition() {
    // Choosing a scope without typing never left the selected question.
    if (origin) {
      items.scrollTop = readingTop(items, origin, entryCache);
      onNavigate();
      origin = null;
    }
  }
  function reset(restore = false, hide = true) {
    pendingClear?.(false);
    const retire = !restore || input.composing;
    if (!restore) {
      recent.clear();
      bookmarks.clear();
      removed.clear();
    }
    if (hide) display(false);
    clearQuery();
    if (restore) restorePosition();
    else {
      origin = null;
      rows = [];
    }
    // Retire native undo across conversations and pending IME commits on
    // explicit cancellation. Removal itself can dispatch blur/input.
    if (retire && query.parentNode) {
      const old = query;
      query = old.cloneNode(false);
      input = bindQuery(query);
      old.replaceWith(query);
    }
  }
  function switchConversation() {
    const ownsFocus = () => [bar, get('find-results'), get('recent-dialog'), get('match-dialog'), get('excerpts')]
      .some(node => node.contains?.(document.activeElement));
    const restore = ownsFocus();
    reset();
    // Keep Ctrl+F in the panel without sending the next key to a draft
    // or an action button. Respect focus moved elsewhere during teardown.
    if (restore && !get('panel').hidden && !document.hidden && document.hasFocus?.() !== false &&
        (document.activeElement === document.body || ownsFocus())) items.focus({preventScroll:true});
  }
  function locate() {
    const hit = selected;
    if (!hit || input.composing || go.disabled || entryCache.get(hit.row.key) !== hit.row) return;
    remember();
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
  function rescan(fallback = 0) {
    // refresh retains the current occurrence by ID if it is still in scope.
    index = fallback;
    refresh(rows, false, true);
    if (!total && origin) items.scrollTop = readingTop(items, origin, entryCache);
    onNavigate();
  }
  function remember() {
    if (compiled && !compiled.error && !input.composing) recent.remember();
  }
  function recall(entry) {
    if (pressed) pressed.retired = true;
    justJumped = true;
    scope.value = entry.scope;
    setOptions(entry.matchCase, entry.wholeWord);
    savedOnly = entry.savedOnly;
    query.focus({preventScroll:true});
    query.value = entry.term;
    if (!entry.term && !savedOnly) {
      clearQuery(true);
      restorePosition();
    } else runQuery();
    if (entry.start != null) query.setSelectionRange(entry.start, entry.end, entry.direction);
    else query.select();
  }
  function find() {
    if (query.value === term) { updateControls(); return; }
    edited = true;
    if (!query.value && !savedOnly) { reset(true, false); return; }
    recent.reset();
    runQuery();
  }
  function runQuery() {
    // The match and the place the reader left may move independently when
    // older messages load, activities expand or the oldest rows are evicted.
    if (!compiled) origin = readingPosition(items, rows);
    release();
    term = query.value;
    compiled = conversationQuery(term, {matchCase, wholeWord});
    query.setAttribute('aria-invalid', String(!!compiled.error));
    rescan();
  }
  function move(step) {
    if (!total || input.composing) return;
    remember();
    index = (index + total + step) % total;
    show(true);
    onNavigate();
  }
  function keydown(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return false;
    // A held Enter that chose a number or search must not advance
    // again when focus returns to the search field.
    if (!event.repeat) justJumped = false;
    if (justJumped && event.target === query && event.key === 'Enter') {
      event.preventDefault();
      return true;
    }
    if (input.composing) {
      // An unmarked Escape can arrive after GTK's empty compositionend.
      // Keep it from clearing the field or closing the entire panel.
      if (event.target !== query || event.key !== 'Escape') return false;
      event.preventDefault();
      return true;
    }
    // WebKitGTK can expose native history without binding the accelerators.
    // Its undo manager is page-wide, so veto edits targeting another host.
    if (event.target === query && document.activeElement === query && !bar.hidden &&
        event.ctrlKey && !event.altKey && !event.metaKey && document.execCommand) {
      const key = event.key.toLowerCase();
      if (key === 'z' || (key === 'y' && !event.shiftKey)) {
        event.preventDefault();
        if (!edited) return true;
        const guard = edit => {
          if (edit.target !== query && (edit.inputType === 'historyUndo' || edit.inputType === 'historyRedo'))
            edit.preventDefault();
        };
        document.addEventListener('beforeinput', guard, true);
        try { document.execCommand(key === 'y' || event.shiftKey ? 'redo' : 'undo'); }
        finally { document.removeEventListener('beforeinput', guard, true); }
        return true;
      }
    }
    if (results.keydown(event)) return true;
    if (event.altKey) {
      if ((event.target !== query && !results.isCurrent(event.target)) || event.ctrlKey || event.metaKey ||
          event.shiftKey) return false;
      const key = event.key.toLowerCase();
      if (!bar.hidden && event.target === query && (key === 'arrowup' || key === 'arrowdown')) {
        if (!recent.step(key === 'arrowup' ? 1 : -1)) return false;
        event.preventDefault();
        return true;
      }
      if (!bar.hidden && key === 'u' && removed.size) {
        event.preventDefault();
        if (!event.repeat) restoreBookmarks();
        return true;
      }
      if (!bar.hidden && key === 'y' && total) {
        event.preventDefault();
        if (!event.repeat) excerpts.open();
        return true;
      }
      if (!bar.hidden && (key === 'b' || key === 's')) {
        event.preventDefault();
        if (!event.repeat) {
          if (key === 'b') toggleBookmark();
          else toggleSaved();
        }
        return true;
      }
      if (!bar.hidden && (key === 'c' || key === 'w')) {
        event.preventDefault();
        if (!event.repeat) toggleOption(key === 'c' ? sensitive : word);
        return true;
      }
      if (event.key !== 'Enter' || go.disabled) return false;
      event.preventDefault();
      if (!event.repeat) locate();
    } else if (event.ctrlKey || event.metaKey) {
      if (query.disabled || event.shiftKey) return false;
      if (event.key.toLowerCase() === 'g' && !bar.hidden && total &&
          (event.target === query || results.isCurrent(event.target))) {
        event.preventDefault();
        if (!event.repeat) picker.open();
        return true;
      }
      if (event.key.toLowerCase() !== 'f') return false;
      event.preventDefault();
      open();
    } else if ((event.key === 'Enter' && event.target === query) || (event.key === 'F3' && compiled)) {
      event.preventDefault();
      move(event.shiftKey ? -1 : 1);
    } else if (event.key === 'Escape' && (!bar.hidden || compiled || scope.value !== 'all')) {
      event.preventDefault();
      if (results.visible) toggleResults(false);
      else close();
    } else return false;
    return true;
  }
  scope.addEventListener('change', () => {
    recent.reset();
    if (compiled) rescan();
    else updateControls();
    query.focus();
  });
  // Keep the same occurrence through streaming updates, but never activate
  // a replacement hit after eviction, a scope change or a thread switch.
  function bindCurrent(button, action) {
    function arm() {
      if (!selected) return;
      const {key, kind, itemType} = selected.row;
      pressed = {button, key, kind, itemType, ordinal:selected.ordinal, compiled, scope:scope.value,
        saved:bookmarks.has(key)};
    }
    button.addEventListener('pointerdown', arm);
    button.addEventListener('pointercancel', () => { pressed = null; });
    button.addEventListener('keydown', event => {
      // Enter activates on keydown. Space waits for release, so its repeats
      // must preserve the initial target even if that message was evicted.
      if (event.key === 'Enter' || (event.key === ' ' && !event.repeat)) arm();
    });
    button.addEventListener('click', event => {
      const target = pressed;
      pressed = null;
      if (!target && event?.detail > 0) return;
      if (target && (target.retired || target.button !== button || target.key !== selected?.row.key ||
          target.ordinal !== selected?.ordinal || target.compiled !== compiled || target.scope !== scope.value)) return;
      // A shortcut can save or restore the same hit while the star is held.
      // Do not turn a pending save into a removal (or vice versa).
      if (target && button === bookmark && target.saved !== bookmarks.has(target.key)) return;
      action();
    });
  }
  bindCurrent(go, locate);
  bindCurrent(bookmark, toggleBookmark);
  // A press may span eviction, a different removal or a thread switch.
  restoreButton.addEventListener('pointerdown', () => { restorePress = restoreRevision; });
  restoreButton.addEventListener('pointercancel', () => { restorePress = null; });
  restoreButton.addEventListener('keydown', event => {
    if (!event.repeat && (event.key === ' ' || event.key === 'Enter')) restorePress = restoreRevision;
  });
  restoreButton.addEventListener('click', event => {
    const prior = restorePress;
    restorePress = null;
    if (prior === null ? event?.detail > 0 : prior !== restoreRevision) return;
    restoreBookmarks();
  });
  saved.addEventListener('click', toggleSaved);
  previous.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => move(1));
  sensitive.addEventListener('click', () => toggleOption(sensitive));
  word.addEventListener('click', () => toggleOption(word));
  clear.addEventListener('click', () => {
    if (!input.composing || (document.activeElement !== query && document.activeElement !== clear)) {
      reset(true, false);
      query.focus();
      return;
    }
    // WebKitGTK finishes a preedit asynchronously on blur. Refocusing a
    // replacement immediately can leave the next preedit without a target.
    const old = query, fresh = old.cloneNode(false);
    input.reset();
    query = fresh;
    input = bindQuery(query);
    old.removeAttribute('id');
    old.classList.add('sr-only');
    old.tabIndex = -1;
    old.after(fresh);
    reset(true, false);
    old.addEventListener('keydown', event => event.stopPropagation());
    const finish = (restore = true) => {
      if (pendingClear !== finish) return;
      pendingClear = null;
      clearTimeout(fallback);
      const focused = document.activeElement;
      old.remove();
      if (restore && query === fresh && [old, clear, document.body].includes(focused) &&
          !bar.hidden && !get('panel').hidden && document.hasFocus()) fresh.focus({preventScroll:true});
    };
    pendingClear = finish;
    const fallback = setTimeout(finish, 180);
    old.addEventListener('compositionend', () => queueMicrotask(finish), {once:true});
    old.blur();
  });
  toggle.addEventListener('click', () => bar.hidden ? open() : close());
  get('find-close').addEventListener('click', close);
  setOptions(false, false);
  updateControls();
  return {refresh, reset, switchConversation, keydown, picker, excerpts, recent, visibleHit, keepVisible, hideResults, get active() { return !!compiled; },
    autoExpanded(node) { return autoOpened === node; },
    shift(delta) { if (origin) origin.top += delta; }};
}
