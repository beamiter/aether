import {focusListItem} from './list-page.js';

// Keep only user-entered criteria, never result text or message nodes.
// Navigation commits a search. Typing, cancelling and streaming do not.
const scopes = {all:'All', user:'Questions', assistant:'Replies', activity:'Activities', changes:'Changes'};
function same(a, b) {
  return a.term === b.term && a.scope === b.scope && a.matchCase === b.matchCase &&
    a.wholeWord === b.wholeWord && a.savedOnly === b.savedOnly;
}

export function installRecentSearches(document, get, capture, apply) {
  const toggle = get('find-recent'), dialog = get('recent-dialog');
  const list = get('recent-list'), status = get('find-options-status');
  const entries = [];
  let revision = 0, pressed = null;
  let draft = null, position = -1;

  function close(restore = true) {
    if (!dialog.open) return;
    dialog.close();
    list.replaceChildren();
    if (restore) get('find').focus({preventScroll:true});
  }
  function reset() {
    draft = null;
    position = -1;
    close(false);
  }
  function clear() {
    reset();
    entries.length = 0;
    toggle.disabled = true;
  }
  function remember() {
    const entry = capture();
    if (!entry.term.trim()) return;
    reset();
    const at = entries.findIndex(item => same(item, entry));
    if (at === 0) return;
    if (at > 0) entries.splice(at, 1);
    entries.unshift(entry);
    if (entries.length > 10) entries.pop();
    if (toggle.disabled) toggle.disabled = false;
  }
  function choose(at) {
    if (toggle.disabled || get('find').disabled) return;
    close();
    if (at < 0) {
      const original = draft;
      reset();
      apply(original);
      status.textContent = 'Back to your search';
      return;
    }
    const query = get('find');
    draft ??= {...capture(), start:query.selectionStart, end:query.selectionEnd, direction:query.selectionDirection};
    position = at;
    apply(entries[at]);
    status.textContent = 'Recent search ' + (at + 1) + ' of ' + entries.length;
  }
  function step(direction) {
    if (toggle.disabled || get('find').disabled || (direction < 0 && !draft)) return false;
    const original = draft ?? capture();
    let next = position + direction;
    // Skip the search already in the field. Going forward past the
    // newest entry returns to the original, including its text selection.
    if (entries[next] && same(original, entries[next])) next += direction;
    if (next < entries.length) choose(next);
    return true;
  }
  function open() {
    if (toggle.disabled || get('find').disabled || dialog.open) return;
    const buttons = entries.map((entry, i) => {
      const button = document.createElement('button'), text = document.createElement('bdi');
      const modes = document.createElement('small');
      button.type = 'button';
      text.textContent = entry.term.replace(/[\p{Bidi_Control}\p{Cc}]/gu, ' ');
      modes.textContent = [scopes[entry.scope], entry.matchCase && 'Match case',
        entry.wholeWord && 'Whole word', entry.savedOnly && 'Saved'].filter(Boolean).join(' · ');
      button.append(text, modes);
      button.addEventListener('click', () => {
        if (dialog.open && list.children[i] === button) choose(i);
      });
      return button;
    });
    revision++;
    list.replaceChildren(...buttons);
    dialog.showModal();
    buttons[Math.max(0, position)].focus();
  }
  function keydown(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
    const {key} = event;
    if (key === 'Escape') {
      event.preventDefault();
      if (!event.repeat) close();
    } else if (key === 'F3' || (key === 'Enter' && event.repeat)) event.preventDefault();
    else if (!event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
      const at = Array.prototype.indexOf.call(list.children, event.target);
      if (at < 0 || !['ArrowUp','ArrowDown','Home','End'].includes(key)) return;
      event.preventDefault();
      const last = entries.length - 1;
      const next = key === 'Home' ? 0 : key === 'End' ? last : at + (key === 'ArrowDown' ? 1 : -1);
      focusListItem(event, list.children[Math.max(0, Math.min(last, next))]);
    }
  }
  toggle.addEventListener('click', open);
  // The permanent Clear button can outlive a dialog and a conversation.
  const forget = get('recent-clear');
  forget.addEventListener('pointerdown', () => { pressed = revision; });
  forget.addEventListener('pointercancel', () => { pressed = null; });
  forget.addEventListener('keydown', event => {
    if (!event.repeat && (event.key === ' ' || event.key === 'Enter')) pressed = revision;
  });
  forget.addEventListener('click', event => {
    const start = pressed;
    pressed = null;
    if (!dialog.open || (start === null ? event?.detail > 0 : start !== revision)) return;
    close();
    clear();
    status.textContent = 'Recent searches cleared';
  });
  get('recent-cancel').addEventListener('click', () => close());
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  return {clear, reset, close, keydown, remember, step, get visible() { return dialog.open; },
    controls(composing) {
      const disabled = composing || !entries.length;
      if (toggle.disabled !== disabled) toggle.disabled = disabled;
    }};
}
