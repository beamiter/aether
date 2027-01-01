import {captureHeldKeys} from './shortcut-settings.js';
import {indexSourceText, nextSourceMatch, parseSourcePosition, sourceMatchStatus} from './file-preview-source.js';
import {bindFilterInput} from './filter-input.js';
import {plainTextRange, revealTextRange, setPreText} from './preformatted-text.js';

// Each reader owns just its displayed text. Find and Go to never fetch a
// new file or replace a document's version, revision or download pin.
export function installSnapshotSearch(document, {
  prefix = 'files', sectionId = 'snapshot', textId = 'text', onExit, held: sharedKeys,
} = {}) {
  const held = captureHeldKeys(document, sharedKeys);
  const get = id => document.getElementById(prefix + '-' + id);
  const section = get(sectionId), text = get(textId), status = get('find-status');
  const query = get('find'), sensitive = get('match-case'), word = get('whole-word');
  const previous = get('find-previous'), next = get('find-next');
  const position = get('goto-line'), go = get('goto');
  const win = document.defaultView, highlight = 'aether-' + prefix + '-hit';
  const findInput = bindFilterInput(query, search, controls);
  const gotoInput = bindFilterInput(position, controls, controls);
  let source = null, anchor = null, target = null, options = null;
  let hits = [], index = -1, truncated = false;
  const resize = win?.ResizeObserver && new win.ResizeObserver(reveal);

  function controls() {
    previous.disabled = next.disabled = !hits.length || findInput.composing || gotoInput.composing;
    go.disabled = !source || !position.value.trim() || findInput.composing || gotoInput.composing;
  }
  function unmark() {
    if (!target) return;
    if (target.nodeType === 1) setPreText(text, source.text);
    else win.CSS.highlights.delete(highlight);
    target = null;
  }
  function reveal() {
    if (target) revealTextRange(text, target);
  }
  function mark({start, end}, message) {
    unmark();
    // Reuse the original text nodes, including for very dense logs. Empty
    // lines need a visible caret without adding a character to the source.
    if (start !== end && win?.CSS?.highlights && win.Highlight) {
      target = plainTextRange(document, text, start, end);
      win.CSS.highlights.set(highlight, new win.Highlight(target));
    } else {
      target = document.createElement('mark');
      target.textContent = source.text.slice(start, end);
      text.replaceChildren(source.text.slice(0, start), target, source.text.slice(end));
    }
    status.textContent = message;
    reveal();
  }
  // The reader can fit inside a taller, separately scrolling tools panel.
  // Move that panel only for explicit navigation, never while typing.
  function revealInPanel() {
    const panel = section.closest?.('.panel-content');
    if (!panel) return;
    const hit = target.getBoundingClientRect();
    const offset = hit.top - panel.getBoundingClientRect().top - panel.clientTop;
    const last = Math.max(0, panel.clientHeight - hit.height);
    if (offset < 0) panel.scrollTop += Math.floor(offset);
    else if (offset > last) panel.scrollTop += Math.ceil(offset - last);
  }
  function step(backwards, {automatic = false} = {}) {
    if (!source || previous.disabled) return;
    const offset = anchor?.column != null ? anchor.range.start : null;
    index = nextSourceMatch(hits, index, anchor?.line ?? null, backwards, offset);
    const hit = hits[index];
    mark(hit, sourceMatchStatus(hits, index, truncated) + ' · Line ' + hit.line);
    if (!automatic) revealInPanel();
  }
  function search() {
    if (!source || findInput.composing) return;
    if (options?.term === query.value && options.sensitive === sensitive.checked && options.word === word.checked) {
      controls();
      return;
    }
    options = {term: query.value, sensitive: sensitive.checked, word: word.checked};
    ({hits, truncated} = source.find(options.term, options.sensitive, options.word));
    index = -1;
    controls();
    if (hits.length) return step(false, {automatic: true});
    unmark();
    if (query.value) status.textContent = 'No matches';
    else if (anchor) mark(anchor.range, anchor.message);
    else status.textContent = source.lineCount + (source.lineCount === 1 ? ' line' : ' lines');
  }
  function jump() {
    if (!source || go.disabled) return;
    const parsed = parseSourcePosition(position.value);
    if (!parsed) {
      status.textContent = 'Use line or line:column.';
      return;
    }
    const {line, column} = parsed;
    const range = column === null ? source.lineRange(line) : source.columnRange(line, column);
    if (!range) {
      status.textContent = source.lineRange(line)
        ? `No column ${column} on line ${line}.` : `Choose line 1–${source.lineCount}.`;
      return;
    }
    const message = column === null ? `Line ${line} of ${source.lineCount}` : `Line ${line}, column ${column}`;
    anchor = {line, column, range, message};
    index = -1;
    mark(range, message);
    revealInPanel();
  }
  function focus(field) {
    // WebKit can leave half of a focused field behind the title bar.
    field.focus({preventScroll: true});
    field.select();
    field.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
  }

  section.addEventListener('keydown', event => {
    if (!source || event.defaultPrevented) return;
    const {key, ctrlKey, shiftKey} = event;
    const shortcut = ctrlKey && !shiftKey && !event.altKey && !event.metaKey && key.toLowerCase();
    const field = shortcut === 'f' ? query : shortcut === 'g' ? position : null;
    if (event.isComposing || event.keyCode === 229 || key === 'Process' || findInput.composing || gotoInput.composing) {
      held.holdComposition(event);
      // Keep the surrounding Files filter from taking over a pending commit.
      if (field) {
        event.stopPropagation();
        if (!event.isComposing && event.keyCode !== 229) event.preventDefault();
      }
      return;
    }
    if (event.altKey || event.metaKey || event.getModifierState?.('AltGraph')) return;
    const find = !ctrlKey && (key === 'F3' || (key === 'Enter' && event.target === query));
    const goto = !ctrlKey && !shiftKey && key === 'Enter' && event.target === position;
    const escape = !ctrlKey && !shiftKey && key === 'Escape' && (event.target === query || onExit);
    if (!field && !find && !goto && !escape) return;
    event.preventDefault();
    event.stopPropagation();
    if (key !== 'F3') {
      if (event.repeat) return;
      held.hold(event);
    }
    if (field) return focus(field);
    if (find) return query.value ? step(shiftKey) : focus(query);
    if (goto) return jump();
    if (event.target !== query) return onExit();
    query.value = '';
    search();
    text.focus({preventScroll: true});
    text.scrollIntoView?.({block: 'nearest', inline: 'nearest'});
  });
  for (const field of [sensitive, word]) field.addEventListener('change', search);
  previous.addEventListener('click', () => step(true));
  next.addEventListener('click', () => step(false));
  go.addEventListener('click', jump);

  function clear() {
    resize?.disconnect();
    unmark();
    findInput.reset();
    gotoInput.reset();
    source = anchor = options = null;
    hits = [];
    index = -1;
    query.value = position.value = text.textContent = status.textContent = '';
    sensitive.checked = word.checked = false;
    controls();
  }
  function show(value) {
    clear();
    source = indexSourceText(value);
    setPreText(text, value);
    text.scrollTop = text.scrollLeft = 0;
    search();
    resize?.observe(text);
  }
  return {show, clear};
}
