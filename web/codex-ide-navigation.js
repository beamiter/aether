// Message heights vary with Markdown, previews and expanded activity. Locate
// the reading position without measuring every message on every scroll.
function firstIndex(rows, matches) {
  let low = 0, high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (matches(rows[middle])) high = middle;
    else low = middle + 1;
  }
  return low;
}

export function readingPosition(items, rows) {
  const top = items.scrollTop;
  if (!items.getBoundingClientRect) return {top};
  const edge = items.getBoundingClientRect().top;
  const row = rows[firstIndex(rows, item => item.node.getBoundingClientRect().bottom > edge)];
  return row ? {top, key:row.key, offset:row.node.getBoundingClientRect().top - edge} : {top};
}

export function readingTop(items, position, entryCache) {
  const row = entryCache.get(position.key);
  if (!row) return position.top;
  return items.scrollTop + row.node.getBoundingClientRect().top -
    items.getBoundingClientRect().top - position.offset;
}

export function installConversationNavigation(get, search, entryCache) {
  const items = get('entries'), previous = get('question-prev'), next = get('question-next');
  const count = get('question-status'), latest = get('latest');
  let rows = [], questions = [], selected = null, observedTop = 0, unread = false;
  let hiddenPosition = null;
  const atEnd = () => items.scrollHeight - items.scrollTop - items.clientHeight <= 2;
  const offset = row => row.node.getBoundingClientRect().top - items.getBoundingClientRect().top;

  function select(row) {
    if (row === selected) return;
    if (selected) delete selected.node.dataset.questionCurrent;
    selected = row;
    if (row) row.node.dataset.questionCurrent = 'true';
  }
  function releaseMovedSelection() {
    // The native snapshot can arrive before the browser dispatches scroll.
    if (selected && (search.active || Math.abs(items.scrollTop - observedTop) > 2)) select(null);
  }
  function targets() {
    releaseMovedSelection();
    if (selected) {
      // Several short questions can share the same clamped scroll position.
      const index = questions.indexOf(selected);
      return {before:index - 1, after:index + 1};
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
    previous.disabled = before < 0;
    next.disabled = after >= questions.length;
    const label = selected ? `Question ${after} / ${questions.length}` : 'Questions';
    if (count.textContent !== label) count.textContent = label;
    latest.disabled = !rows.length || (!search.active && !selected && atEnd());
    if (latest.disabled) unread = false;
    const text = unread ? 'New ↓' : 'Latest ↓';
    if (latest.textContent !== text) latest.textContent = text;
    if (unread) latest.dataset.unread = 'true';
    else delete latest.dataset.unread;
  }
  function jump(direction) {
    const row = questions[targets()[direction]];
    if (!row) return;
    if (search.active) search.reset(true);
    select(row);
    items.scrollTop += offset(row);
    observedTop = items.scrollTop;
    update();
  }
  function follow() {
    if (search.active) search.reset(true);
    select(null);
    items.scrollTop = items.scrollHeight;
    update();
  }
  function capture() {
    if (hiddenPosition) return hiddenPosition;
    releaseMovedSelection();
    const follow = !selected && !search.active && atEnd();
    const position = follow ? {top:items.scrollTop} : readingPosition(items, rows);
    return {...position, height:items.scrollHeight, follow};
  }
  function restore(entries, position, prepended, newOutput) {
    if (entries !== rows) {
      rows = entries;
      questions = rows.filter(row => row.kind === 'user' && row.key.startsWith('id:'));
      select(position && selected ? questions.find(row => row.key === selected.key) : null);
    }
    if (!position) unread = false;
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
    }
    observedTop = items.scrollTop;
    update();
  }

  previous.addEventListener('click', () => jump('before'));
  next.addEventListener('click', () => jump('after'));
  latest.addEventListener('click', follow);
  items.addEventListener('scroll', update);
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
    capture, restore, update,
    // WebKit can defer scroll events until the next composited frame.
    syncScroll() { if (!hiddenPosition && Math.abs(observedTop - items.scrollTop) > 2) update(); },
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
