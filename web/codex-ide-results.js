import {firstIndex} from './codex-ide-navigation.js';
import {setLabel, syncElements} from './codex-ide-render.js';

export const PAGE = 20;

export function label(row) {
  if (!(row.id > 0)) return 'Pending';
  if (row.kind === 'user') return 'Question';
  if (row.kind === 'assistant') return row.itemType === 'plan' ? 'Plan' : 'Reply';
  if (!row.isActivity) return 'Notice';
  if (row.itemType === 'commandExecution') return 'Command';
  if (row.itemType === 'fileChange') return 'Change';
  return 'Activity';
}

// Keep snippets independent from the source DOM, including selections and
// syntax tokens. Slice before normalizing even when the block is very large.
export function excerptParts(matches, ordinal, expanded = false) {
  const block = matches.blocks[firstIndex(matches.blocks, part => part.offset > ordinal) - 1];
  const text = block.block.textContent;
  const start = block.starts[ordinal - block.offset], end = start + matches.length;
  const clean = value => value.replace(/[\p{Bidi_Control}\p{Cc}\s]+/gu, ' ');
  const cut = offset => /[\udc00-\udfff]/u.test(text[offset]) ? offset - 1 : offset;
  const left = cut(Math.max(0, start - (expanded ? 96 : 18)));
  const right = cut(Math.min(text.length, end + (expanded ? 144 : 44)));
  const before = (left ? '…' : '') + clean(text.slice(left, start)).trimStart();
  const after = clean(text.slice(end, right)).trimEnd() + (right < text.length ? '…' : '');
  return [before, clean(text.slice(start, end)), after];
}

export function excerpt(document, matches, ordinal, expanded = false) {
  const [before, match, after] = excerptParts(matches, ordinal, expanded);
  const mark = document.createElement('mark'), snippet = document.createElement('span');
  mark.textContent = match;
  snippet.append(before, mark, after);
  return snippet;
}

// One button per matching message in the current page. Page numbers follow
// the selected occurrence. A dense one-character search stays bounded.
export function installConversationResults(document, get, {jump, toggle}) {
  const button = get('find-results-toggle'), pane = get('find-results');
  const list = get('find-list'), count = get('find-page');
  const earlier = get('find-earlier'), later = get('find-later');
  let views = new Map(), current = 0, length = 0, active = null;
  pane.hidden = true;

  function display(visible) {
    if (!visible && pane.contains?.(document.activeElement)) get('find').focus({preventScroll:true});
    pane.hidden = !visible;
    button.setAttribute('aria-expanded', String(visible));
    if (!visible) {
      views.clear();
      list.replaceChildren();
      count.textContent = '';
      active = null;
      current = length = 0;
    }
  }
  function create(matches, ordinal) {
    const node = document.createElement('button'), title = document.createElement('small');
    node.type = 'button';
    node.setAttribute('aria-controls', 'codex-ide-entries');
    node.append(title, excerpt(document, matches, ordinal));
    const view = {node, title, ordinal};
    node.addEventListener('click', () => {
      // A replacement snapshot or a changed occurrence retires this button.
      if (!button.disabled && views.get(matches) === view) jump(view.index, true);
    });
    return view;
  }
  function render(hits, index, ordinal, reveal) {
    if (pane.hidden) return;
    const first = Math.floor(index / PAGE) * PAGE;
    const end = Math.min(first + PAGE, hits.length);
    const next = new Map(), previous = active;
    current = index;
    length = hits.length;
    setLabel(count, (first + 1) + '–' + end + ' of ' + length + (length === 1 ? ' message' : ' messages'));
    if (earlier.disabled !== !first) earlier.disabled = !first;
    if (later.disabled !== (end === length)) later.disabled = end === length;
    for (let i = first; i < end; i++) {
      const {row, question, saved} = hits[i], {matches} = row;
      const selected = i === index, at = selected ? ordinal : 0;
      let view = views.get(matches);
      if (view?.ordinal !== at) view = create(matches, at);
      view.index = i;
      const position = matches.count > 1 ? ' · ' + (at + 1) + '/' + matches.count : '';
      setLabel(view.title, (saved ? '★ ' : '') + (question ? '#' + question + ' · ' : '') + label(row) + position);
      if (view.selected !== selected) {
        view.selected = selected;
        view.node.setAttribute('aria-current', String(selected));
        view.node.tabIndex = selected ? 0 : -1;
      }
      if (selected) active = view.node;
      next.set(matches, view);
    }
    const focused = list.contains?.(document.activeElement);
    views = next;
    syncElements(list, Array.from(views.values(), view => view.node));
    if (focused && previous !== active) {
      // Never put focus under a pending Enter after eviction or streaming.
      (reveal ? active : get('find')).focus({preventScroll:true});
    }
    if (reveal && active.getBoundingClientRect) {
      const box = list.getBoundingClientRect(), rect = active.getBoundingClientRect();
      if (rect.top < box.top || rect.bottom > box.bottom)
        list.scrollTop += rect.top - box.top - Math.max(0, (list.clientHeight - rect.height) / 2);
    }
  }
  function keydown(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || button.disabled) return false;
    const {key, target} = event;
    if (target !== get('find') && target !== active) return false;
    const arrow = key === 'ArrowDown' || key === 'ArrowUp';
    if (!arrow && (pane.hidden || !['PageDown','PageUp','Home','End'].includes(key))) return false;
    if (target === get('find') && (key === 'Home' || key === 'End')) return false;
    event.preventDefault();
    if (pane.hidden) toggle(true);
    else if (arrow) jump((current + length + (key === 'ArrowDown' ? 1 : -1)) % length);
    else if (key === 'PageDown') jump(Math.min(current + PAGE, length - 1));
    else if (key === 'PageUp') jump(Math.max(current - PAGE, 0));
    else jump(key === 'Home' ? 0 : length - 1);
    return true;
  }
  button.addEventListener('click', () => toggle(pane.hidden));
  get('find-back').addEventListener('click', () => toggle(false));
  function page(step) {
    // Paging can disable the initiating button at either end of the list.
    if (button.disabled) return;
    get('find').focus({preventScroll:true});
    jump((Math.floor(current / PAGE) + step) * PAGE);
  }
  earlier.addEventListener('click', () => { if (!earlier.disabled) page(-1); });
  later.addEventListener('click', () => { if (!later.disabled) page(1); });
  return {display, render, keydown,
    get visible() { return !pane.hidden; },
    isCurrent(node) { return !!active && node === active; },
    controls(enabled) { if (button.disabled !== !enabled) button.disabled = !enabled; }};
}
