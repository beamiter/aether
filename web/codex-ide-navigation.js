// Message heights vary with Markdown, previews and expanded activity. Locate
// the reading position without measuring every message on every scroll.
export function firstIndex(rows, matches) {
  let low = 0, high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (matches(rows[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}

// Find and Changes by question share the same first-word selector. Keep
// ordinary whitespace literal and let ## escape an issue number or range.
export function parseQuestionQuery(value) {
  const prefix = value.match(/^\s*#(#?)(\d+|last)(?:\.\.(\d+|last))?(?:\s+|$)/iu);
  if (!prefix) return {needle:value};
  if (prefix[1]) return {needle:value.trimStart().slice(1)};
  const first = prefix[2].toLowerCase(), last = prefix[3]?.toLowerCase() ?? first;
  return {
    needle:value.slice(prefix[0].length).trimEnd(),
    // Re-evaluate both endpoints when older history loads or a new question
    // arrives. Never silently narrow a range to a partial history page.
    bounds(count) {
      const from = first === 'last' ? count : Number(first);
      const to = last === 'last' ? count : Number(last);
      return from > 0 && from <= to && to <= count ? {from, to} : null;
    },
  };
}

export function readingPosition(items, rows) {
  const top = items.scrollTop;
  if (!items.getBoundingClientRect) return {top};
  const edge = items.getBoundingClientRect().top;
  const row = rows[firstIndex(rows, item => item.node.getBoundingClientRect().bottom > edge)];
  if (!row) return {top};
  const rect = row.node.getBoundingClientRect();
  return {top, key:row.key, offset:rect.top - edge, rowHeight:rect.height, width:items.clientWidth};
}

export function readingTop(items, position, entryCache) {
  const row = entryCache.get(position.key);
  if (!row) return position.top;
  const rect = row.node.getBoundingClientRect();
  // A wrapped paragraph can become several screens taller in a narrow pane.
  // Preserve the fraction already read when the line width changes.
  const offset = position.offset < 0 && position.rowHeight && rect.height && position.width !== items.clientWidth
    ? position.offset * rect.height / position.rowHeight : position.offset;
  return items.scrollTop + rect.top - items.getBoundingClientRect().top - offset;
}

export function questionPreview(text) {
  let preview = '', length = 0;
  for (const char of text) {
    if (/\s/u.test(char)) {
      if (!preview || preview.endsWith(' ')) continue;
      preview += ' ';
    } else {
      if (length >= 64) return preview.trimEnd() + '…';
      preview += /[\p{Cc}\p{Bidi_Control}]/u.test(char) ? '�' : char;
    }
    length++;
  }
  return preview.trimEnd() || 'Untitled question';
}

export function installConversationNavigation(document, get, search, entryCache, leaveReview) {
  const items = get('entries'), previous = get('question-prev'), next = get('question-next');
  const count = get('question-status'), menu = get('questions'), latest = get('latest');
  let rows = [], questions = [], selected = null, observedTop = 0, unread = false;
  let questionTexts = [];
  let hiddenPosition = null, beforeSearch = null;
  const Observer = document.defaultView?.ResizeObserver;
  let frame = null;
  const atEnd = () => items.scrollHeight - items.scrollTop - items.clientHeight <= 2;
  const offset = row => row.node.getBoundingClientRect().top - items.getBoundingClientRect().top;

  function refreshQuestions(entries) {
    // Keep an open native menu intact when only a reply or tool changes.
    const updated = entries === rows ? questions :
      entries.filter(row => row.kind === 'user' && row.key.startsWith('id:'));
    if (updated.length === questions.length &&
        updated.every((row, i) => row === questions[i] && row.text === questionTexts[i])) return;
    questions = updated;
    questionTexts = questions.map(row => row.text);
    const title = document.createElement('option');
    title.value = '';
    title.disabled = true;
    title.textContent = questions.length ? `Questions (${questions.length})` : 'Questions';
    menu.replaceChildren(title, ...questions.map((row, index) => {
      const option = document.createElement('option');
      option.value = row.key;
      option.textContent = `${index + 1} / ${questions.length} · ${questionPreview(row.text)}`;
      return option;
    }));
    menu.disabled = !questions.length;
  }
  function select(row) {
    if (row === selected) return;
    if (selected) {
      delete selected.node.dataset.questionCurrent;
      delete selected.node.dataset.contextCurrent;
    }
    selected = row;
    if (row) row.node.dataset[row.kind === 'user' ? 'questionCurrent' : 'contextCurrent'] = 'true';
  }
  function searchChanged(target) {
    if (search.active) {
      if (selected) beforeSearch = selected.key;
      select(null);
    } else {
      // The exact result can be a reply or activity even when the viewport
      // is clamped at the bottom. Keep it paused until a real scroll.
      select(target ?? entryCache.get(beforeSearch) ?? null);
      beforeSearch = null;
    }
    observedTop = items.scrollTop;
    update();
  }
  function releaseMovedSelection() {
    // The native snapshot can arrive before the browser dispatches scroll.
    if (selected && (search.active || Math.abs(items.scrollTop - observedTop) > 2)) select(null);
  }
  function targets() {
    releaseMovedSelection();
    if (selected?.kind === 'user') {
      // Several short questions can share the same clamped scroll position.
      const index = questions.indexOf(selected);
      return {before:index - 1, after:index + 1};
    }
    if (selected) {
      let after = 0;
      for (const row of rows) {
        if (row === selected) break;
        if (row === questions[after]) after++;
      }
      return {before:after - 1, after};
    }
    if (atEnd() || !items.getBoundingClientRect) return {before:questions.length - 1, after:questions.length};
    const top = items.getBoundingClientRect().top;
    const i = firstIndex(questions, row => row.node.getBoundingClientRect().top >= top - 2);
    return {before:i - 1, after:questions[i] && offset(questions[i]) <= 2 ? i + 1 : i};
  }
  function update() {
    if (hiddenPosition) return;
    const {before, after} = targets();
    // Keep the selected row's original baseline for slow touchpad scrolling.
    if (!selected) observedTop = items.scrollTop;
    const first = before < 0, last = after >= questions.length;
    if (previous.disabled !== first) previous.disabled = first;
    if (next.disabled !== last) next.disabled = last;
    const key = selected?.kind === 'user' ? selected.key : '';
    if (menu.value !== key) menu.value = key;
    const label = key ? `Question ${after} / ${questions.length}` : `Questions (${questions.length})`;
    if (count.textContent !== label) count.textContent = label;
    const disableLatest = !rows.length || (!search.active && !selected && atEnd());
    if (latest.disabled !== disableLatest) latest.disabled = disableLatest;
    if (latest.disabled) unread = false;
    const text = unread ? 'New ↓' : 'Latest ↓';
    if (latest.textContent !== text) latest.textContent = text;
    if (unread && latest.dataset.unread !== 'true') latest.dataset.unread = 'true';
    else if (!unread && latest.dataset.unread !== undefined) delete latest.dataset.unread;
    if (Observer) frame = rows.length && items.clientWidth ? measure() : null;
  }
  function jumpTo(row, anchor) {
    if (!row) return;
    if (search.active) search.reset(true);
    if (row.isActivity) row.node.open = true;
    select(row);
    const target = anchor?.getBoundingClientRect();
    items.scrollTop += target?.height ? target.top - items.getBoundingClientRect().top - 4 : offset(row);
    observedTop = items.scrollTop;
    update();
  }
  function jump(direction) {
    leaveReview();
    jumpTo(questions[targets()[direction]]);
  }
  function follow() {
    leaveReview();
    if (search.active) search.reset(true);
    select(null);
    items.scrollTop = items.scrollHeight;
    update();
  }
  function measure() {
    releaseMovedSelection();
    const follow = !selected && !search.active && atEnd();
    const position = follow ? {top:items.scrollTop} : readingPosition(items, rows);
    return {...position, width:items.clientWidth, viewport:items.clientHeight,
      height:items.scrollHeight, follow, hit:search.visibleHit()};
  }
  function resized() {
    return frame && (frame.width !== items.clientWidth || frame.viewport !== items.clientHeight);
  }
  function capture() {
    return hiddenPosition ?? (resized() ? frame : measure());
  }
  function restore(entries, position, prepended, newOutput) {
    refreshQuestions(entries);
    if (entries !== rows) {
      rows = entries;
      select(position && selected ? entryCache.get(selected.key) : null);
    }
    if (!position) { unread = false; beforeSearch = null; }
    else if (!position.follow && newOutput) unread = true;
    if (hiddenPosition) {
      if (!position) hiddenPosition = {follow:true};
      return;
    }
    if (!position || (position.follow && !prepended)) {
      items.scrollTop = items.scrollHeight;
    } else {
      // A page and a streaming reply can arrive together. Anchor on the same
      // visible row so the reply's growth is never counted as prepended text.
      const top = prepended && !entryCache.has(position.key)
        ? position.top + items.scrollHeight - position.height
        : readingTop(items, position, entryCache);
      items.scrollTop = top;
      if (prepended) search.shift(top - position.top);
      search.keepVisible(position.hit);
    }
    observedTop = items.scrollTop;
    update();
  }

  menu.addEventListener('change', () => {
    leaveReview();
    jumpTo(questions.find(row => row.key === menu.value));
  });
  previous.addEventListener('click', () => jump('before'));
  next.addEventListener('click', () => jump('after'));
  latest.addEventListener('click', follow);
  // Unlike an explicit preview toggle, a window resize is observed after
  // reflow. A scroll event or a new snapshot can arrive before that observer.
  function resize() {
    if (hiddenPosition || !resized()) return false;
    restore(rows, frame);
    return true;
  }
  if (Observer) new Observer(resize).observe(items);
  items.addEventListener('scroll', () => { if (!resize()) update(); });
  items.addEventListener('keydown', event => {
    if (event.target !== items || event.defaultPrevented || !event.altKey || event.ctrlKey ||
        event.metaKey || event.shiftKey || event.isComposing || event.keyCode === 229) return;
    if (event.key === 'ArrowUp') jump('before');
    else if (event.key === 'ArrowDown') jump('after');
    else if (event.key === 'End') follow();
    else return;
    event.preventDefault();
  });
  update();
  return {
    capture, restore, searchChanged,
    locate(row, anchor) {
      jumpTo(row, anchor);
      items.focus({preventScroll:true});
    },
    // WebKit can defer scroll events until the next composited frame.
    syncScroll() { if (!hiddenPosition && !resize() && Math.abs(observedTop - items.scrollTop) > 2) update(); },
    hide() { hiddenPosition = capture(); },
    show() {
      if (!hiddenPosition) return;
      const position = hiddenPosition;
      hiddenPosition = null;
      restore(rows, position);
    },
    reset() { hiddenPosition = null; restore([], null); },
  };
}
