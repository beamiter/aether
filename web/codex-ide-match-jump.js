import {bindFilterInput} from './filter-input.js';
import {excerpt, label} from './codex-ide-results.js';
import {setLabel} from './codex-ide-render.js';

// Numbers refer to occurrences in the current filtered conversation. Preview
// one destination only. A snapshot may change its ordinal while editing.
export function installMatchJump(document, get, lookup, jump) {
  const toggle = get('find-jump'), query = get('find'), dialog = get('match-dialog');
  const number = get('match-number'), hint = get('match-hint'), preview = get('match-preview');
  const first = get('match-first'), last = get('match-last'), accept = get('match-accept');
  const input = bindFilterInput(number, render, render);
  let total = 0, index = 0, current = null, pressed = null;

  function target() {
    const value = number.value.trim().replace(/[０-９]/g, c => String(c.charCodeAt(0) - 0xff10));
    const position = /^\d+$/.test(value) ? Number(value) : 0;
    return position > 0 && position <= total ? position - 1 : -1;
  }
  function render() {
    if (!dialog.open) return;
    const at = input.composing ? -1 : target();
    const invalid = at < 0 && !input.composing;
    setLabel(hint, (invalid ? 'Enter a number from 1 to ' : 'Current search · 1–') + total);
    if (number.getAttribute('aria-invalid') !== String(invalid))
      number.setAttribute('aria-invalid', String(invalid));
    if (accept.disabled !== (at < 0)) accept.disabled = at < 0;
    if (first.disabled !== input.composing) first.disabled = last.disabled = input.composing;
    if (at < 0) {
      if (current) preview.replaceChildren();
      current = null;
      return;
    }
    const {row, offset, question, saved} = lookup(at);
    const ordinal = at - offset, matches = row.matches;
    if (at === current?.at && current.matches === matches && current.question === question &&
        current.ordinal === ordinal) return;
    current = {at, matches, ordinal, question};
    const title = document.createElement('small');
    title.textContent = (saved ? '★ ' : '') + (question ? '#' + question + ' · ' : '') + label(row) +
      ' · ' + (ordinal + 1) + '/' + matches.count;
    preview.replaceChildren(title, excerpt(document, matches, ordinal));
  }
  function open() {
    if (!total || toggle.disabled || input.composing) return;
    if (!dialog.open) {
      number.value = String(index + 1);
      dialog.showModal();
      render();
    }
    number.focus();
    number.select();
  }
  function close(restore = true) {
    if (!dialog.open) return;
    dialog.close();
    input.reset();
    current = pressed = null;
    preview.replaceChildren();
    number.value = hint.textContent = '';
    if (restore) query.focus({preventScroll:true});
  }
  function choose(at) {
    if (!dialog.open || input.composing || at < 0 || at >= total) return;
    close();
    jump(at);
  }
  function submit() {
    if (current && target() === current.at) choose(current.at);
  }
  function keydown(event) {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    const {key} = event;
    if (key === 'Escape') {
      event.preventDefault();
      if (!input.composing && !event.repeat) close();
      return;
    }
    if (input.composing || event.shiftKey || event.altKey) return;
    if (event.ctrlKey || event.metaKey) {
      if (key.toLowerCase() !== 'g') return;
      event.preventDefault();
      if (!event.repeat) open();
    } else if (key === 'Enter' && event.target === number) {
      event.preventDefault();
      if (!event.repeat) submit();
    } else if (key === 'F3') event.preventDefault();
  }
  toggle.addEventListener('click', open);
  first.addEventListener('click', () => choose(0));
  last.addEventListener('click', () => choose(total - 1));
  // Do not activate a replacement preview under a pending pointer press.
  accept.addEventListener('pointerdown', () => { pressed = current; });
  accept.addEventListener('pointercancel', () => { pressed = null; });
  accept.addEventListener('click', event => {
    const same = !event?.detail || pressed === current;
    pressed = null;
    if (same) submit();
  });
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
