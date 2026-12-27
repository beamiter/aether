import {installSnapshotSearch} from './file-snapshot-search.js';
import {pageIndex} from './list-page.js';

// The local index and the SSH catalog retain their own access and paging
// rules. This reader only sees a record after its owner validates it.
export function installEvidenceReader(document, {prefix, rootId, resultsId, textId, composing, dismiss}) {
  const get = id => document.getElementById(prefix + '-' + id);
  const root = document.getElementById(rootId), query = get('query'), list = get(resultsId);
  const section = get('document'), text = get(textId);
  const search = installSnapshotSearch(document, {prefix, sectionId:'document', textId, onExit:back});
  let displayed = null, origin = null, restoreQuery = false;

  // Disabling a field for an asynchronous search can move keyboard focus
  // to the document. Leave any other tool or newly focused control alone.
  function canFocus(target, opener) {
    return root.open && !document.hidden && document.hasFocus?.() !== false &&
      (!document.activeElement || document.activeElement === opener || document.activeElement === document.body) &&
      target.getClientRects?.().length !== 0;
  }
  function beginSearch() {
    restoreQuery = document.activeElement === query;
  }
  function endSearch() {
    if (restoreQuery && !query.disabled && canFocus(query, query)) query.focus();
    restoreQuery = false;
  }

  function clear() {
    displayed = origin = null;
    section.hidden = true;
    search.clear();
  }
  function show(record, button, opener) {
    origin = button;
    if (record !== displayed) {
      search.show(record.text);
      displayed = record;
    }
    section.hidden = false;
    if (!opener || !canFocus(text, opener)) return;
    text.focus({preventScroll:true});
    section.scrollIntoView({block:'start', inline:'nearest'});
    text.scrollIntoView({block:'nearest', inline:'nearest'});
  }
  function back() {
    if (!displayed) return;
    const button = origin;
    dismiss();
    (button && !button.disabled ? button : query).focus();
  }
  get('back').addEventListener('click', back);

  // Back returns focus to a button that reads from the host. GTK can reset
  // repeat when a modifier is released before the physical Enter key.
  const held = new Set();
  document.addEventListener?.('keyup', event => held.delete(event.code), true);
  document.defaultView?.addEventListener('blur', () => held.clear());
  function navigate(event) {
    const {target, key, ctrlKey} = event;
    if (key === 'Enter' && (target === get('back') || list.contains?.(target))) {
      if (event.repeat || held.has(event.code)) event.preventDefault();
      if (event.code) held.add(event.code);
    }
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || event.altKey ||
        event.metaKey || event.shiftKey || composing() || query.disabled || section.contains?.(target)) return;
    if (ctrlKey && key.toLowerCase() === 'f') {
      event.preventDefault();
      query.focus();
      query.select();
      return;
    }
    if (target !== query && target.tagName !== 'BUTTON') return;
    const buttons = Array.from(list.querySelectorAll('button')).filter(row => !row.disabled);
    const index = buttons.indexOf(target), last = buttons.length - 1;
    if (last < 0 || (index < 0 && target !== query)) return;
    const down = ctrlKey ? key.toLowerCase() === 'n' : key === 'ArrowDown';
    const up = ctrlKey ? key.toLowerCase() === 'p' : key === 'ArrowUp';
    let next;
    if (down) next = Math.min(last, index + 1);
    else if (up) next = index < 0 ? last : Math.max(0, index - 1);
    else if ((ctrlKey || index >= 0) && (key === 'Home' || key === 'End')) next = key === 'Home' ? 0 : last;
    else if (!ctrlKey && index >= 0 && (key === 'PageDown' || key === 'PageUp')) {
      next = pageIndex(buttons, index, key === 'PageDown' ? 1 : -1, list.clientHeight, row => row.parentElement);
    } else if (!ctrlKey && index >= 0 && key === 'Escape') {
      event.preventDefault();
      query.focus();
      return;
    } else return;
    event.preventDefault();
    buttons[next].focus();
  }
  root.addEventListener('keydown', navigate);
  document.getElementById('center-heading').addEventListener('keydown', event => {
    if (document.getElementById('terminal-tools').dataset.center === rootId) navigate(event);
  });
  return {show, clear, beginSearch, endSearch};
}
