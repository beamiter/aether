import {bindFilterInput} from './filter-input.js';
import {firstIndex} from './codex-ide-navigation.js';
import {excerpt, label, PAGE} from './codex-ide-results.js';
import {setLabel} from './codex-ide-render.js';

// Adjacent rows use their summary only. Never open a disclosure, read
// tool details or walk the transcript to find the start of a long turn.
function neighbors(rows, {source, prompt}) {
  const result = {before:'', after:''};
  const selected = rows[source];
  if (!(selected.id > 0) || selected.itemType === 'unconfirmedInput') return result;
  function summary(row) {
    if (!row || !(row.id > 0) || row.itemType === 'unconfirmedInput') return '';
    const text = row.text;
    const end = /[\udc00-\udfff]/u.test(text[96]) ? 95 : 96;
    const sample = text.slice(0, end).replace(/[\p{Bidi_Control}\p{Cc}\s]+/gu, ' ').trim();
    return sample && label(row) + ' · ' + sample + (text.length > end ? '…' : '');
  }
  if (selected.kind !== 'user') {
    const question = prompt >= 0 ? summary(rows[prompt]) : '';
    const previous = source - 1 !== prompt ? summary(rows[source - 1]) : '';
    result.before = [question, previous && 'Previous · ' + previous].filter(Boolean).join('\n');
  }
  const next = rows[source + 1];
  const following = next?.kind !== 'user' && summary(next);
  if (following) result.after = 'Next · ' + following;
  return result;
}

// Only the preview changes until the user commits. Message numbers refer to
// the same filtered rows as Results. Search navigation always uses occurrences.
export function installMatchJump(document, get, getHits, getRows, jump) {
  const toggle = get('find-jump'), query = get('find'), dialog = get('match-dialog');
  const number = get('match-number'), hint = get('match-hint'), preview = get('match-preview');
  const first = get('match-first'), last = get('match-last'), accept = get('match-accept');
  const unit = get('match-unit'), input = bindFilterInput(number, render, render);
  let total = 0, index = 0, current = null, byMessage = false;
  const pressed = new Map();
  const context = get('match-context'), pane = get('match-pane');
  const before = get('match-before'), after = get('match-after');
  let expanded = false, followMark = true;

  function setContext(enabled) {
    expanded = enabled;
    context.setAttribute('aria-pressed', String(enabled));
    pane.dataset.context = String(enabled);
  }
  function toggleContext() {
    if (!dialog.open || input.composing || !current) return;
    setContext(!expanded);
    render(true);
    number.focus({preventScroll:true});
    number.select();
  }
  context.addEventListener('click', toggleContext);

  // Keep a tombstone until the corresponding click arrives. A held Space
  // can outlive the dialog, but must not retain a closed conversation.
  function retire() {
    for (const resolve of pressed.keys()) pressed.set(resolve, null);
  }

  function limit() {
    return byMessage ? getHits().length : total;
  }
  function target() {
    const value = number.value.trim().replace(/[０-９]/g, c => String(c.charCodeAt(0) - 0xff10));
    const position = /^\d+$/.test(value) ? Number(value) : 0;
    return position > 0 && position <= limit() ? position - 1 : -1;
  }
  function messageAt(at) {
    return firstIndex(getHits(), hit => hit.offset > at) - 1;
  }
  function destination(position) {
    if (position < 0 || position >= limit()) return null;
    const message = byMessage ? position : messageAt(position);
    const {row, offset, question, saved} = getHits()[message];
    const at = byMessage ? offset : position;
    return {at, message, matches:row.matches, ordinal:at - offset, question, saved, row};
  }
  function same(a, b) {
    return a && b && a.at === b.at && a.message === b.message && a.matches === b.matches &&
      a.question === b.question && a.saved === b.saved && a.ordinal === b.ordinal;
  }
  // Keep scrolling confined to the preview pane. A changed neighbor
  // should not pull the reader back if they scrolled away from the hit.
  function markPosition() {
    if (!pane.getBoundingClientRect) return null;
    const box = pane.getBoundingClientRect(), mark = preview.querySelector('mark').getBoundingClientRect();
    return {visible:mark.bottom > box.top && mark.top < box.bottom,
      delta:mark.top - box.top - Math.max(0, (box.height - mark.height) / 2)};
  }
  function revealMark() {
    const position = markPosition();
    if (position && !position.visible) pane.scrollTop += position.delta;
  }
  pane.addEventListener('scroll', () => {
    if (expanded && current) followMark = markPosition()?.visible;
  });
  function resize() {
    if (expanded && current && followMark) revealMark();
  }
  function render(force = false) {
    if (!dialog.open) return;
    const next = input.composing ? null : destination(target());
    const invalid = !next && !input.composing;
    setLabel(hint, next ? 'Message ' + (next.message + 1) + '/' + getHits().length +
      ' · Match ' + (next.at + 1) + '/' + total : (invalid ? 'Enter a number from 1 to ' : '1–') + limit());
    if (number.getAttribute('aria-invalid') !== String(invalid))
      number.setAttribute('aria-invalid', String(invalid));
    if (accept.disabled !== !next) accept.disabled = context.disabled = !next;
    if (unit.disabled !== input.composing) unit.disabled = first.disabled = last.disabled = input.composing;
    const previous = current;
    current = next;
    // First and Last have independent destinations. Check them even when
    // the preview stays put, so a replaced endpoint cannot become live again.
    for (const [resolve, start] of pressed) {
      if (start && (input.composing || !same(start, resolve()))) pressed.set(resolve, null);
    }
    const surroundings = next && expanded ? neighbors(getRows(), getHits()[next.message]) : null;
    const stable = !force && same(previous, next);
    const keepVisible = stable && surroundings &&
      (before.textContent !== surroundings.before || after.textContent !== surroundings.after) &&
      markPosition()?.visible;
    setLabel(before, surroundings?.before ?? '');
    setLabel(after, surroundings?.after ?? '');
    if (!next) {
      if (previous) preview.replaceChildren();
      return;
    }
    if (stable) {
      if (keepVisible) revealMark();
      return;
    }
    const {row, matches, question, saved, ordinal} = next;
    const title = document.createElement('small');
    title.textContent = (saved ? '★ ' : '') + (question ? '#' + question + ' · ' : '') + label(row) +
      ' · ' + (ordinal + 1) + '/' + matches.count;
    preview.replaceChildren(title, excerpt(document, matches, ordinal, expanded));
    followMark = true;
    pane.scrollTop = 0;
    if (expanded) revealMark();
  }
  function edit(position) {
    number.value = String(position + 1);
    render();
    number.focus();
    number.select();
  }
  function setUnit(messages) {
    retire();
    byMessage = messages;
    unit.value = messages ? 'message' : 'match';
    number.setAttribute('aria-label', messages ? 'Message number' : 'Match number');
    first.title = messages ? 'Jump to first matching message' : 'Jump to first match';
    last.title = messages ? 'Jump to last matching message' : 'Jump to last match';
  }
  unit.addEventListener('change', () => {
    if (!dialog.open || input.composing) return;
    const at = current?.at ?? index;
    setUnit(unit.value === 'message');
    edit(byMessage ? messageAt(at) : at);
  });
  function open() {
    if (!total || toggle.disabled || input.composing) return;
    if (!dialog.open) {
      setUnit(false);
      document.defaultView?.addEventListener?.('resize', resize);
      dialog.showModal();
      edit(index);
    } else {
      number.focus();
      number.select();
    }
  }
  function close(restore = true) {
    if (!dialog.open) return;
    document.defaultView?.removeEventListener?.('resize', resize);
    dialog.close();
    input.reset();
    retire();
    current = null;
    setContext(false);
    before.textContent = after.textContent = '';
    preview.replaceChildren();
    number.value = hint.textContent = '';
    if (restore) query.focus({preventScroll:true});
  }
  function choose(next) {
    if (!dialog.open || input.composing || !next) return;
    close();
    jump(next.at);
  }
  function reviewed() {
    return current && target() === (byMessage ? current.message : current.at) ? current : null;
  }
  function keydown(event) {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    const {key} = event;
    if (key === 'Escape') {
      event.preventDefault();
      if (!input.composing && !event.repeat) close();
      return;
    }
    if (input.composing || event.shiftKey) return;
    if (event.altKey) {
      if (!event.ctrlKey && !event.metaKey && key.toLowerCase() === 'x') {
        event.preventDefault();
        if (!event.repeat) toggleContext();
      }
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      if (key.toLowerCase() !== 'g') return;
      event.preventDefault();
      if (!event.repeat) open();
    } else if (key === 'Enter' && event.target === number) {
      event.preventDefault();
      if (!event.repeat) choose(reviewed());
    } else if (key === 'F3') event.preventDefault();
    else if (event.target === number && ['ArrowUp','ArrowDown','PageUp','PageDown'].includes(key)) {
      event.preventDefault();
      const step = key.startsWith('Page') ? PAGE : 1;
      const at = target();
      if (at >= 0) edit(Math.max(0, Math.min(limit() - 1, at + (key.endsWith('Up') ? -step : step))));
    }
  }
  toggle.addEventListener('click', open);
  // Space and pointer presses may span a unit change or a streamed result.
  function bindJump(button, resolve) {
    function arm() { pressed.set(resolve, resolve()); }
    button.addEventListener('pointerdown', arm);
    button.addEventListener('pointercancel', () => pressed.delete(resolve));
    button.addEventListener('keydown', event => {
      if (!event.repeat && (event.key === ' ' || event.key === 'Enter')) arm();
    });
    button.addEventListener('click', event => {
      const start = pressed.get(resolve);
      pressed.delete(resolve);
      if (!dialog.open || button.disabled || input.composing) return;
      const next = resolve();
      if (start === undefined ? event?.detail > 0 : !same(start, next)) return;
      choose(next);
    });
  }
  bindJump(first, () => destination(0));
  bindJump(last, () => destination(limit() - 1));
  bindJump(accept, reviewed);
  get('match-cancel').addEventListener('click', () => close());
  dialog.addEventListener('cancel', event => {
    event.preventDefault();
    if (!input.composing) close();
  });
  return {open, close, keydown, get visible() { return dialog.open; },
    refresh(position, count, enabled, empty) {
      index = position;
      total = count;
      if (toggle.disabled !== !enabled) toggle.disabled = !enabled;
      if (toggle.hidden !== empty) toggle.hidden = empty;
      if (!enabled) close();
      else if (dialog.open) render();
    }};
}
