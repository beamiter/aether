import {codexReferences} from './codex-reader.js';
import {conversationFileFilter} from './codex-ide-file-filter.js';
import {parseQuestionQuery, questionPreview} from './codex-ide-navigation.js';
import {copyText, setLabel, syncElements} from './codex-ide-render.js';
import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';

// This only identifies references for the UI. Opening a file still goes
// through the native, lease-checked directory descriptor on every preview.
export function projectReference(root, raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 4096 || raw.trim() !== raw ||
      /[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\\]/u.test(raw) || /[^\S ]/u.test(raw) ||
      raw.startsWith('//') || raw.startsWith('#') || raw.startsWith('?') ||
      new TextEncoder().encode(raw).length > 4096) return null;
  const suffix = raw.match(/:(\d+)(?::(\d+))?$/);
  if (suffix && suffix.slice(1).some(n => n !== undefined &&
      (!Number.isSafeInteger(Number(n)) || Number(n) <= 0))) return null;
  const location = suffix?.[0] ?? '';
  let path = raw.slice(0, raw.length - location.length);
  if (path.startsWith('/')) {
    if (!root || !path.startsWith(root + '/')) return null;
    path = path.slice(root.length + 1);
  }
  if (path.endsWith('/') || path.includes(':')) return null;
  const parts = path.split('/').filter(p => p && p !== '.');
  if (!parts.length || parts.length > 64 || parts.some(p => p === '..' || p === '.git') ||
      /^[~?#]/.test(parts[0])) return null;
  path = parts.join('/');
  if (path.trim() !== path) return null;
  return {path, raw, location};
}

// Consume the entire destination, even when it is rejected. Otherwise a
// second pass over bare names could turn a malformed link into a valid
// prefix, e.g. [source](file.rs:invalid) into a button for file.rs.
function extractLinks(text, add) {
  const start = /!?\[[^\[\]\n]*\]\(/g;
  const pieces = [];
  let last = 0, match;
  while ((match = start.exec(text))) {
    let depth = 1, end = start.lastIndex;
    for (; end < text.length && text[end] !== '\n'; end++) {
      if (text[end] === '(') depth++;
      if (text[end] === ')' && --depth === 0) break;
    }
    if (!depth) {
      let raw = text.slice(start.lastIndex, end);
      if (raw.startsWith('<') && raw.endsWith('>')) raw = raw.slice(1, -1);
      if (!/[?#]/.test(raw)) add(raw);
    }
    pieces.push(text.slice(last, match.index));
    last = start.lastIndex = end + 1;
  }
  if (!pieces.length) return text;
  pieces.push(text.slice(last));
  return pieces.join(' ');
}

export function entryReferences(root, entry) {
  const refs = new Map();
  function add(raw, change = false) {
    if (refs.size >= 24) return;
    const ref = projectReference(root, raw);
    if (!ref) return;
    const old = refs.get(ref.path);
    if (!old || (!old.location && ref.location)) {
      refs.set(ref.path, {...ref, change:change || !!old?.change});
    }
  }
  for (const raw of entry.paths ?? []) add(raw, entry.item_type === 'fileChange');
  // Diff lines can contain unrelated source text and synthetic a/ or b/
  // prefixes. For unconfirmed messages show only the actual attachments.
  if (refs.size < 24 && entry.item_type !== 'fileChange' && entry.item_type !== 'unconfirmedInput') {
    const text = extractLinks((entry.text || '') + '\n' + (entry.details || ''), add);
    for (const {path, at} of codexReferences(text)) {
      const after = text.slice(at + path.length);
      const location = after.match(/^:\d+(?::\d+)?/)?.[0] ?? '';
      if (!/^(?:$|[\s\x60"'<>)\]},;。！，、）]|\.(?:\s|$))/u.test(after.slice(location.length))) continue;
      add(path + location);
    }
  }
  return [...refs.values()];
}

function indexFiles(rows) {
  const files = new Map(), seen = new Set();
  // The transcript order, not the numeric ID, defines recency after paging.
  const question = rows.findLastIndex(row => row.kind === 'user' && row.id > 0);
  for (let i = rows.length - 1; i >= 0; --i) {
    const row = rows[i];
    if (!(row.id > 0) || seen.has(row.id)) continue;
    seen.add(row.id);
    // entryReferences already collapses repeated paths within one message.
    for (const ref of row.refs) {
      let file = files.get(ref.path);
      if (!file) {
        file = {path:ref.path, change:null, reviewed:false, latest:false, mentions:[], selected:null};
        files.set(ref.path, file);
      }
      if (ref.change && !file.change) {
        // Keep the newest structured change independent of the mention
        // cursor. Keep only immutable fields since cached rows mutate in place.
        file.change = {key:row.key, path:ref.path, raw:ref.raw, status:row.status,
          text:row.text, details:row.details, paths:row.paths};
        file.latest = question >= 0 && i > question;
      }
      file.mentions.push({...ref, key:row.key});
    }
  }
  return files;
}

// Walking backwards keeps the last change to each path *within* a question.
// A partial page can start halfway through a turn. Only emit a group when
// we actually reach the confirmed question that owns it.
function changesByQuestion(rows) {
  const groups = [], changes = new Map(), seen = new Set();
  let questions = 0;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (!(row.id > 0) || seen.has(row.id)) continue;
    seen.add(row.id);
    if (row.kind === 'user') {
      questions++;
      if (changes.size) {
        groups.push({key:row.key, number:questions, summary:questionPreview(row.text),
          search:row.text.replace(/\s+/gu, ' ').toLowerCase(), files:[...changes.values()]});
        changes.clear();
      }
    } else if (row.isActivity && row.itemType === 'fileChange') {
      for (const {path, raw} of row.changeRefs) {
        if (!changes.has(path)) changes.set(path, {path, raw, key:row.key});
      }
    }
  }
  for (const group of groups) group.number = questions + 1 - group.number;
  return {groups, questions};
}

function sameRevision(a, b) {
  return !!(a && b && a.raw === b.raw && a.status === b.status &&
    a.text === b.text && a.details === b.details &&
    a.paths.length === b.paths.length && a.paths.every((path, i) => path === b.paths[i]));
}

function sameChange(a, b) {
  return a === b || !!(a && b && a.key === b.key && sameRevision(a, b));
}

const MAX_PARKED = 8, MAX_EVIDENCE = 2 * 1024 * 1024;
const PARTIAL = /差异预览已达上限|仅统计前 24 项|仅索引前 24 个路径/u;
const EMPTY_SECTION = /(?:^|\n\n)--- [^\n]*(?:\n[ \t]*)*(?=\n\n--- |$)/u;

function completeRevision({status, text, details, paths}) {
  if (status !== 'completed' || !text || PARTIAL.test(text) || details === text ||
      paths.some(path => typeof path !== 'string')) return false;
  // Native activity details include the title. A header without a patch
  // is insufficient, even if another file in the same group has a diff.
  const patch = details.startsWith(text + '\n') ? details.slice(text.length + 1) : details;
  // Removing CRs after clipping can leave only the ellipsis, even when
  // the preview ends up below the native limit.
  return patch.length < 24 * 1024 && !!patch.trim() &&
    !patch.includes('…') && !EMPTY_SECTION.test(patch);
}

// Entry IDs are local to the loaded transcript. Retain exact evidence for
// reviewed or annotated changes only. Share the immutable strings and charge
// each multi-file row once, in UTF-16 code units. Never retain transcript nodes.
function captureReview(files, notes) {
  const versions = new Map(), counted = new Set();
  let remaining = MAX_EVIDENCE;
  for (const [path, {change, reviewed}] of files) {
    const note = notes.get(path);
    if (!change || (!reviewed && (!note || note.stale))) continue;
    if (!counted.has(change.key)) {
      if (!completeRevision(change)) continue;
      const size = change.text.length + change.details.length +
        change.paths.reduce((sum, path) => sum + path.length, 0);
      if (size > remaining) continue;
      remaining -= size;
      counted.add(change.key);
    }
    versions.set(path, {change, reviewed});
  }
  return versions.size || notes.size ? {notes:new Map(notes), versions} : null;
}

// A single change can describe several files. The native formatter separates
// its headers with a blank line. Use a unique exact match only for scrolling.
// Never derive paths or review marks from the contents of a diff.
export function changeHeaderOffset(details, raw) {
  let offset = null;
  for (const match of details.matchAll(/(?:^|\n\n)(--- [^\n]+)/g)) {
    const name = match[1].slice(4).replace(/ \(\+\d+ -\d+\)$/, '')
      .replace(/ \[(?:add|delete|update)\]$/, '');
    if (name !== raw && !name.startsWith(raw + ' → ') && !name.endsWith(' → ' + raw)) continue;
    if (offset !== null) return null;
    offset = match.index + match[0].length - match[1].length;
  }
  return offset;
}

// Null follows the newest mention. An explicit choice, even of that same
// newest mention, stays with its message through paging and streaming.
function current(file) {
  return file.mentions[file.selected ?? 0];
}

// Keep arbitrary paths in inline code and every note in an indented
// fenced block under its list item. A longer delimiter also protects
// literal fences, task markers, links, HTML and images in untrusted text.
function delimiter(text, minimum) {
  let length = minimum;
  for (const [run] of text.matchAll(/`+/g)) length = Math.max(length, run.length + 1);
  return '`'.repeat(length);
}

function inlinePath(path) {
  const ticks = delimiter(path, 1);
  const pad = path.startsWith('`') || path.endsWith('`') ? ' ' : '';
  return ticks + pad + path + pad + ticks;
}

function reviewChecklist(files, notes) {
  const lines = [];
  let done = 0, included = 0;
  for (const file of files.values()) {
    if (!file.change) continue;
    if (file.reviewed) done++;
    let item = (file.reviewed ? '- [x] ' : '- [ ] ') + inlinePath(file.path);
    const note = notes.get(file.path);
    if (note && !note.stale) {
      const text = note.text.replace(/\r\n?/g, '\n');
      const fence = '  ' + delimiter(text, 3);
      item += '\n' + fence + '\n  ' + text.replaceAll('\n', '\n  ') + '\n' + fence;
      included++;
    }
    lines.push(item);
  }
  const skipped = notes.size - included;
  const summary = '## File review · ' + done + ' / ' + lines.length + ' reviewed';
  return summary + '\n\n' + lines.join('\n') +
    (skipped ? '\n\nSkipped notes pending review: ' + skipped : '');
}

const PAGE = 40, MAX_SELECTED = 32, MAX_NOTES = 32, NOTE_LIMIT = 2000;
const REVIEW = 'Review the following files without editing them. Check correctness, regressions and missing tests. ' +
  'Prioritize findings by severity and cite file:line evidence for each. If you find no issues, state what remains unverified.';

function questionReview({number, files}) {
  const title = 'Question ' + number + ' · ' + files.length + (files.length === 1 ? ' changed file' : ' changed files');
  return title + '\n\n' + REVIEW + '\n\n' + files.map(ref => '- ' + inlinePath(ref.path)).join('\n');
}

// A filter can hide an updated path even when the header and count look
// identical. Keep a live button only while its entire group still matches.
function sameQuestionFiles(a, b) {
  return a === b || (a.length === b.length &&
    a.every((file, i) => file.key === b[i].key && file.raw === b[i].raw));
}

function sameQuestionReview(a, b) {
  return a && a.number === b.number && a.summary === b.summary && a.search === b.search &&
    sameQuestionFiles(a.files, b.files);
}

export function installConversationFiles(document, get, actions) {
  const pane = get('files-pane'), toggle = get('files-toggle'), filter = get('files-filter');
  const list = get('files-list'), status = get('files-status'), scope = get('files-scope');
  const more = get('files-more'), progress = get('files-progress');
  const copy = get('files-copy');
  const nextFile = get('files-next'), review = get('file-review');
  const currentPath = get('file-review-path'), reviewCount = get('file-review-count');
  const markCurrent = get('file-review-mark'), advance = get('file-review-next');
  const markNext = get('file-review-mark-next');
  const annotateCurrent = get('file-review-note');
  let reviewing = null, lastPath = null;
  let copyId = 0;
  const select = get('files-select'), selected = get('files-selected'), clear = get('files-clear');
  // Keep the reference itself, independent of the live mention cursor. Map
  // insertion order is also the order in the review draft.
  const picks = new Map();
  // The panel owns a single project and lease. Neither parked reviews nor
  // the one waiting for its first ready snapshot are written to storage.
  const notes = new Map(), parked = new Map();
  let restoring = null;
  const editor = get('files-editor'), input = get('files-note-input');
  const save = get('files-note-save'), remove = get('files-note-remove');
  const followup = get('files-followup'), noteCount = get('files-note-count');
  let editing = null, composing = false;
  let inspecting = false, revision = 0, browseTop = 0;
  let rows = null, files = new Map(), shown = new Map(), limit = PAGE;
  let timeline = new Map(), changeHistory = null, returning = null;
  let searchingQuestions = false, otherFilter = '';
  let committed = '', compiled = null;
  const search = bindFilterInput(filter, () => render(true), () => { revision++; });
  filter.title = 'Filter paths with glob:src/**/*.rs,!**/vendor/** or 路径：*.md，!old.md. Use ↑ or ↓ to browse.';
  const byQuestion = () => !inspecting && scope.value === 'questions';
  function updateToggle() {
    setLabel(toggle, returning ? '← Files' : files.size ? 'Files (' + files.size + ')' : 'Files');
    toggle.title = returning ? 'Back to Changes by question (Esc)' : 'Project files mentioned in this conversation';
  }
  function guardedClick(button, action, mode = 'files') {
    const valid = actions.bindPress(button, () => revision);
    button.addEventListener('click', event => {
      if (valid(event) && !search.composing && !pane.hidden && !toggle.disabled && !get('panel').hidden &&
          mode === (editing ? 'editor' : byQuestion() ? 'questions' : 'files')) action();
    });
  }
  function reviewTotals() {
    let total = 0, done = 0;
    for (const file of files.values()) {
      if (file.change) total++;
      if (file.reviewed) done++;
    }
    return {total, done};
  }
  function updateReview() {
    revision++;
    const active = document.activeElement;
    const {path, change} = reviewing;
    const file = files.get(path);
    // Once superseded, even a diff loaded again needs an explicit visit.
    if (!sameChange(change, file?.change)) reviewing.stale = true;
    const {total, done} = reviewTotals();
    const checked = !reviewing.stale && file.reviewed;
    setLabel(currentPath, path);
    currentPath.title = file?.change ? 'Open latest change for ' + path : path;
    currentPath.disabled = !file?.change;
    setLabel(reviewCount, !file?.change ? 'Change no longer loaded' :
      reviewing.stale ? 'Updated · reopen path' : done + ' / ' + total + ' reviewed');
    reviewCount.dataset.warning = String(reviewing.stale);
    setLabel(markCurrent, checked ? '✓ Reviewed' : 'Mark reviewed');
    markCurrent.title = 'Mark ' + path + (checked ? ' unreviewed' : ' reviewed');
    markCurrent.setAttribute('aria-label', markCurrent.title);
    markCurrent.setAttribute('aria-pressed', String(checked));
    markCurrent.disabled = reviewing.stale;
    markNext.hidden = markNext.disabled = reviewing.stale || checked || total - done < 2;
    markNext.title = 'Mark ' + path + ' reviewed and open the next unreviewed change';
    markNext.setAttribute('aria-label', markNext.title);
    const note = notes.get(path);
    const label = note?.stale ? 'Check note' : note ? 'Edit note' : 'Add note';
    setLabel(annotateCurrent, label);
    annotateCurrent.dataset.warning = String(!!note?.stale);
    annotateCurrent.disabled = reviewing.stale || (!note && notes.size >= MAX_NOTES);
    annotateCurrent.title = !file?.change ? 'Change no longer loaded' :
      reviewing.stale ? 'Reopen the latest change before editing notes' :
      annotateCurrent.disabled ? 'Delete a note first. Limit of 32 files.' : label + ' for ' + path;
    annotateCurrent.setAttribute('aria-label', annotateCurrent.title);
    advance.disabled = done === total;
    review.hidden = false;
    if (active?.disabled && review.contains?.(active)) review.focus({preventScroll:true});
  }
  function visit(file) {
    if (!file?.change) return;
    lastPath = file.path;
    reviewing = {path:file.path, change:file.change, stale:false, top:reviewing?.top ?? list.scrollTop};
    updateReview();
    actions.locate(file.change, true);
  }
  function nextUnreviewed() {
    // The full index is in latest-mention order. A later ordinary mention
    // must not replace the actual change or move the user's mention cursor.
    const paths = [...files.values()];
    const index = paths.findIndex(file => file.path === lastPath);
    for (let step = 1; step <= paths.length; step++) {
      const file = paths[(index + step) % paths.length];
      if (file.change && !file.reviewed) { visit(file); return; }
    }
  }
  function reviewClick(button, action) {
    const valid = actions.bindPress(button, () => revision);
    button.addEventListener('click', event => {
      if (valid(event) && reviewing && !review.hidden && !toggle.disabled && !get('panel').hidden) action();
    });
  }
  guardedClick(nextFile, nextUnreviewed);
  reviewClick(advance, nextUnreviewed);
  reviewClick(currentPath, () => visit(files.get(reviewing.path)));
  reviewClick(annotateCurrent, () => {
    const target = reviewing;
    if (target.stale || !sameChange(target.change, files.get(target.path)?.change)) return;
    // Suspend this exact review while the existing Files editor is open.
    // Keep both scroll positions independent of the filtered list.
    target.position = actions.resize(() => {
      endReview();
      editNote(target.path, target);
      show(true);
    });
  });
  reviewClick(markCurrent, () => {
    const file = files.get(reviewing.path);
    if (reviewing.stale || !sameChange(reviewing.change, file?.change)) return;
    file.reviewed = !file.reviewed;
    updateReview();
  });
  reviewClick(markNext, () => {
    const file = files.get(reviewing.path);
    if (reviewing.stale || !sameChange(reviewing.change, file?.change) || file.reviewed) return;
    file.reviewed = true;
    nextUnreviewed();
  });
  reviewClick(get('file-review-end'), () => actions.toggle(true));
  function endReview() {
    if (returning) { returning = null; updateToggle(); }
    // A deliberate jump elsewhere supersedes the editor's return address.
    if (editing?.review) editing.review.retired = true;
    if (!reviewing && review.hidden) return;
    revision++;
    reviewing = null;
    review.hidden = true;
    currentPath.title = currentPath.textContent = reviewCount.textContent = '';
    markCurrent.title = markNext.title = annotateCurrent.title = '';
    markCurrent.setAttribute('aria-label', 'Mark reviewed');
    markNext.setAttribute('aria-label', 'Mark reviewed and open next unreviewed change');
    annotateCurrent.setAttribute('aria-label', 'Add note');
  }
  guardedClick(copy, async () => {
    const at = revision, id = ++copyId, label = copy.dataset.label;
    const ok = await copyText(reviewChecklist(files, notes));
    // A completion from an earlier click or another thread cannot report
    // success on a new review. Never move focus to perform a fallback copy.
    if (copyId !== id || revision !== at || pane.hidden || get('panel').hidden) return;
    copy.textContent = ok ? 'Review copied' : 'Copy failed';
    copy.dataset.warning = String(!ok);
    setTimeout(() => {
      if (copyId !== id) return;
      copy.textContent = label;
      copy.dataset.warning = 'false';
    }, 2000);
  });
  function updateEditor() {
    if (!editing) return;
    const available = !!files.get(editing.path)?.change;
    const state = get('files-note-state'), counter = get('files-note-length');
    state.textContent = !available ? 'Change no longer loaded. This note will stay out of drafts.' :
      editing.review?.stale ? 'Change updated. Reopen the change and confirm this note before using it in drafts.' :
      editing.stale ? 'Change updated. Confirm only after checking the new diff.' :
      'Saved in memory for this conversation and up to 8 others. Closing the workspace clears notes.';
    state.dataset.warning = String(editing.stale);
    // Count Unicode scalar values, including supplementary characters.
    const length = input.value.length > 2 * NOTE_LIMIT ? null : Array.from(input.value).length;
    const invalid = length === null || length > NOTE_LIMIT || /\p{Cs}/u.test(input.value);
    counter.textContent = invalid ? 'Use at most 2,000 Unicode characters.' : length + ' / 2,000';
    counter.dataset.warning = String(invalid);
    remove.hidden = !notes.has(editing.path);
    save.disabled = invalid || composing || !input.value.trim();
    save.textContent = editing.stale && available && !editing.review?.stale ? 'Confirm note' : 'Save note';
  }
  function editNote(path, review = null) {
    const saved = notes.get(path);
    if (!saved && (notes.size >= MAX_NOTES || !files.get(path)?.change)) return;
    editing = {path, review, stale:!!saved?.stale, top:review?.top ?? list.scrollTop};
    revision++;
    get('files-note-path').textContent = path;
    input.value = saved?.text ?? '';
    editor.hidden = false;
    updateEditor();
    if (!review) input.focus();
  }
  function clearEditor() {
    editing = null;
    composing = false;
    editor.hidden = true;
    input.value = '';
    get('files-note-path').textContent = '';
  }
  function closeEditor() {
    const {path, top, review:target} = editing;
    if (target && !target.retired) {
      actions.resize(() => {
        clearEditor();
        show(false);
        // A deleted or replaced note must not linger in the hidden list.
        render();
        reviewing = target;
        updateReview();
      }, target.position);
      (annotateCurrent.disabled ? review : annotateCurrent).focus({preventScroll:true});
      return;
    }
    clearEditor();
    render();
    list.scrollTop = top;
    const row = shown.get(files.get(path) ?? notes.get(path)?.missing);
    (row?.annotate ?? scope).focus({preventScroll:true});
  }
  input.addEventListener('compositionstart', () => { composing = true; updateEditor(); });
  input.addEventListener('compositionend', () => { composing = false; updateEditor(); });
  input.addEventListener('input', () => { revision++; updateEditor(); });
  guardedClick(save, () => {
    updateEditor();
    if (save.disabled) return;
    const {path} = editing;
    if (!notes.has(path) && notes.size >= MAX_NOTES) return;
    const stale = !files.get(path)?.change || !!editing.review?.stale;
    notes.set(path, {text:input.value, stale, missing:{path, missing:true}});
    closeEditor();
  }, 'editor');
  guardedClick(remove, () => {
    if (!notes.delete(editing.path)) return;
    // A later plain mention no longer needs controls for a removed change.
    if (!files.get(editing.path)?.change) shown.delete(files.get(editing.path));
    closeEditor();
  }, 'editor');
  guardedClick(get('files-note-cancel'), closeEditor, 'editor');
  guardedClick(followup, () => {
    const lines = [];
    for (const [path, note] of notes) {
      if (!note.stale && files.get(path)?.change) {
        lines.push('- ' + path + '\n  ' + note.text.replaceAll('\n', '\n  '));
      }
    }
    if (lines.length) actions.append('Please address these review notes and explain your findings for each file.\n\n' +
      lines.join('\n\n'));
  });
  function showSelected(value) {
    if (value) browseTop = list.scrollTop;
    inspecting = value;
    shown.clear();
    render();
    list.scrollTop = value ? 0 : browseTop;
  }
  function selectionChanged() {
    if (inspecting && !picks.size) {
      showSelected(false);
      filter.focus({preventScroll:true});
    } else render();
  }
  function append(review) {
    if (!picks.size) return;
    const references = Array.from(picks.values(), ref => '- ' + ref.path + ref.location).join('\n');
    if (actions.append(review ? REVIEW + '\n\n' + references : references)) {
      picks.clear();
      if (inspecting) showSelected(false);
      else render();
    }
  }
  guardedClick(select, () => {
    for (const file of shown.keys()) {
      if (picks.size >= MAX_SELECTED) break;
      if (file.missing) continue;
      if (!picks.has(file.path)) picks.set(file.path, current(file));
    }
    selectionChanged();
  });
  guardedClick(selected, () => showSelected(!inspecting));
  guardedClick(clear, () => { picks.clear(); selectionChanged(); });
  guardedClick(get('files-insert'), () => append(false));
  guardedClick(get('files-review'), () => append(true));
  function button(label, action, title) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.title = title;
    button.setAttribute('aria-label', title);
    button.addEventListener('click', action);
    return button;
  }
  function item(file) {
    const frozen = inspecting ? picks.get(file.path) : null;
    const mention = () => frozen ?? current(file);
    const node = document.createElement('li'), controls = document.createElement('div');
    const note = document.createElement('span');
    if (file.change) note.dataset.change = 'true';
    const run = fn => () => {
      if (editing || pane.hidden || toggle.disabled || shown.get(file)?.node !== node ||
          files.get(file.path) !== file) return;
      fn(mention());
    };
    let annotate, excerpt, noteState;
    function updateNote() {
      if (!annotate) return;
      const saved = notes.get(file.path);
      const disabled = !saved && notes.size >= MAX_NOTES;
      // Edits replace a note, but a new diff marks it stale in place.
      if (noteState && noteState.saved === saved && noteState.stale === saved?.stale &&
          noteState.disabled === disabled) return;
      noteState = {saved, stale:saved?.stale, disabled};
      annotate.disabled = disabled;
      const label = saved?.stale ? 'Check note' : saved ? 'Edit note' : 'Add note';
      annotate.title = annotate.disabled ? 'Delete a note first. Limit of 32 files.' : label + ' for ' + file.path;
      annotate.setAttribute('aria-label', annotate.title);
      annotate.dataset.warning = String(!!saved?.stale);
      if (annotate.textContent !== label) annotate.textContent = label;
      excerpt.hidden = !saved;
      const text = saved?.text ?? '';
      if (excerpt.textContent !== text) excerpt.textContent = text;
    }
    function addNoteControls() {
      annotate = document.createElement('button');
      annotate.type = 'button';
      annotate.className = 'codex-ide-file-annotate';
      annotate.setAttribute('aria-controls', editor.id);
      guardedClick(annotate, () => {
        if (shown.get(file)?.node === node) editNote(file.path);
      });
      excerpt = document.createElement('span');
      excerpt.className = 'codex-ide-file-note';
      controls.append(annotate, excerpt);
    }
    controls.className = 'codex-ide-file-actions';
    if (file.missing) {
      const label = document.createElement('span');
      label.className = 'codex-ide-file-missing';
      label.textContent = file.path;
      note.textContent = 'Change no longer loaded';
      controls.append(note);
      addNoteControls();
      node.append(label, controls);
      return {node, update:updateNote, annotate};
    }
    const preview = button('', run(actions.preview), '');
    preview.className = 'codex-ide-file-name';
    node.append(preview);
    let previous, position, next;
    if (!frozen && file.mentions.length > 1) {
      const picker = document.createElement('div');
      picker.className = 'codex-ide-file-mentions';
      const step = delta => run(() => {
        const target = (file.selected ?? 0) + delta;
        if (!file.mentions[target]) return;
        file.selected = target;
        revision++;
        update();
      });
      previous = button('←', step(1), 'Previous mention of ' + file.path);
      next = button('→', step(-1), 'Next mention of ' + file.path);
      position = document.createElement('output');
      position.setAttribute('aria-label', 'Selected mention of ' + file.path);
      picker.append(previous, position, next);
      node.append(picker);
    }
    const pick = document.createElement('button');
    pick.type = 'button';
    guardedClick(pick, run(ref => {
      if (!picks.delete(file.path) && picks.size < MAX_SELECTED) picks.set(file.path, ref);
      selectionChanged();
    }));
    controls.append(note, pick,
      button('Insert path', run(actions.insert), 'Append only the path to your draft: ' + file.path),
      button('Go to message', run(actions.locate), 'Go to the selected mention of ' + file.path));
    let mark, view;
    if (file.change) {
      const pair = document.createElement('div');
      view = document.createElement('button');
      pair.className = 'codex-ide-file-review';
      mark = document.createElement('button');
      mark.type = view.type = 'button';
      view.textContent = 'View change';
      view.title = 'Open the latest recorded change for ' + file.path;
      view.setAttribute('aria-label', view.title);
      guardedClick(view, run(() => actions.locate(file.change, true)));
      guardedClick(mark, run(() => {
        const leaves = !inspecting && scope.value === 'unreviewed';
        const index = leaves ? [...shown.keys()].indexOf(file) : -1;
        file.reviewed = !file.reviewed;
        render();
        if (leaves) {
          // Removing the focused row should leave the next change reachable.
          const rows = [...shown.values()];
          (rows[index]?.view ?? rows.at(-1)?.view ?? scope).focus();
        }
      }));
      pair.append(view, mark);
      controls.append(pair);
    }
    if (file.change || notes.has(file.path)) addNoteControls();
    node.append(controls);
    let shownCount, shownIndex, shownPick, shownReviewed;
    function update() {
      updateNote();
      if (mark && shownReviewed !== file.reviewed) {
        shownReviewed = file.reviewed;
        mark.textContent = file.reviewed ? '✓ Reviewed' : 'Mark reviewed';
        mark.title = 'Mark ' + file.path + (file.reviewed ? ' unreviewed' : ' reviewed') + ' in this conversation';
        mark.setAttribute('aria-label', mark.title);
        mark.setAttribute('aria-pressed', String(file.reviewed));
      }
      const count = file.mentions.length, index = file.selected ?? 0;
      const saved = picks.get(file.path);
      const disabled = !saved && picks.size >= MAX_SELECTED;
      if (pick.disabled !== disabled) pick.disabled = disabled;
      if (shownCount === count && shownIndex === index && shownPick === saved) return;
      shownPick = saved;
      pick.textContent = !saved ? 'Select' : saved.location === mention().location ? 'Selected' :
        'Selected ' + (saved.location || 'path only');
      pick.setAttribute('aria-pressed', String(!!saved));
      pick.title = (saved ? 'Deselect ' : 'Select ') + file.path + (saved ?? mention()).location;
      pick.setAttribute('aria-label', pick.title);
      // Don't re-announce every visible counter when another path changes.
      if (shownCount === count && shownIndex === index) return;
      shownCount = count;
      shownIndex = index;
      const name = file.path + mention().location;
      preview.textContent = name;
      preview.title = 'Preview ' + name;
      preview.setAttribute('aria-label', preview.title);
      note.textContent = (file.change ? 'Change · ' : '') + (count === 1 ? '1 message' : count + ' messages');
      if (position) {
        position.textContent = (count - index) + ' / ' + count;
        previous.disabled = index === count - 1;
        next.disabled = index === 0;
      }
    }
    return {node, update, view, annotate, preview};
  }
  // Historical changes deliberately have no preview, selection, mark or note
  // actions. Those controls always describe the current file or latest diff.
  function changeRow(key, question, ref) {
    const node = document.createElement('li'), heading = document.createElement('header');
    const number = document.createElement('button'), count = document.createElement('span');
    const summary = document.createElement('p'), jump = document.createElement('button');
    node.className = 'codex-ide-question-change';
    heading.append(number, count, summary);
    jump.textContent = ref.path;
    for (const target of [number, jump]) {
      target.type = 'button';
      target.setAttribute('aria-controls', 'codex-ide-entries');
      guardedClick(target, () => {
        if (timeline.get(key)?.node !== node || (target === number && heading.hidden)) return;
        returning = {key, top:list.scrollTop, question:target === number ? question : null,
          offset:target.getBoundingClientRect?.().top - list.getBoundingClientRect?.().top};
        updateToggle();
        if (target === number) actions.locateQuestion(question);
        else actions.locate(ref, true);
      }, 'questions');
    }
    node.append(heading, jump);
    let displayed;
    return {node, number, question, jump, update(group, first, matches) {
      // A new tool entry can refresh the index without changing any visible
      // groups. Keep the live buttons and their accessibility labels intact.
      if (displayed?.number === group.number && (first ?
          sameQuestionReview(displayed.group, group) && sameQuestionFiles(displayed.matches, matches) :
          !displayed.group)) return;
      for (const button of displayed?.buttons ?? []) heading.removeChild(button);
      displayed = {number:group.number, matches:first ? matches : null, group:first ? group : null, buttons:[]};
      heading.hidden = !first;
      if (first) {
        const total = group.files.length + (group.files.length === 1 ? ' file' : ' files');
        setLabel(number, 'Question ' + group.number);
        number.title = 'Go to question ' + group.number;
        number.setAttribute('aria-label', number.title);
        setLabel(count, (matches.length === group.files.length ? '' : matches.length + ' of ') + total);
        setLabel(summary, group.summary);
        summary.title = group.summary;
        function addReview(files, label, title) {
          const draft = document.createElement('button');
          draft.type = 'button';
          draft.textContent = label;
          draft.title = title;
          draft.setAttribute('aria-label', title);
          draft.setAttribute('aria-controls', 'codex-ide-input');
          guardedClick(draft, () => {
            if (timeline.get(key)?.node !== node || !displayed.buttons.includes(draft) || heading.hidden) return;
            // Keep any composer warnings visible when a review is rejected.
            const body = questionReview({number:group.number, files});
            if (actions.append(body, {once:true, feedback:status})) render();
          }, 'questions');
          displayed.buttons.push(draft);
          heading.append(draft);
        }
        addReview(group.files, 'Review all ' + group.files.length,
          'Add all ' + total + ' from question ' + group.number +
          ' to a read-only review draft, including filtered paths and other pages. Nothing is sent.');
        if (matches.length < group.files.length) {
          addReview(matches, 'Review ' + matches.length + (matches.length === 1 ? ' match' : ' matches'),
            'Add only matching files from question ' + group.number +
            ' to a read-only review draft, across all pages. Nothing is sent.');
        }
      }
      jump.title = 'Open recorded change for ' + ref.path + ' after question ' + group.number;
      jump.setAttribute('aria-label', jump.title);
    }};
  }
  function pathQuery(query) {
    if (compiled?.query !== query) {
      const {term, accepts, error} = conversationFileFilter(query);
      filter.setAttribute('aria-invalid', String(!!error));
      compiled = {query, term, accepts, error, matches(path, textMatch = false) {
        const folded = path.toLowerCase();
        return (textMatch || folded.includes(term)) && (!accepts || accepts(folded));
      }};
    }
    return compiled;
  }
  function questionRows(query) {
    shown.clear();
    get('files-review-bar').hidden = get('files-draft').hidden = get('files-notes').hidden = true;
    filter.placeholder = 'Question, path or #2..last src/…';
    filter.setAttribute('aria-label', 'Filter questions or paths. Use #3, #last or #2..5, then optionally type a path.');
    changeHistory ??= changesByQuestion(rows);
    // Count even questions without changes so #last always identifies the
    // same turn as Find. After a selector match only paths, never prompts.
    const {bounds, needle} = parseQuestionQuery(query);
    const match = pathQuery(needle), {term} = match;
    const range = bounds?.(changeHistory.questions);
    const prompt = term.replace(/\s+/gu, ' ');
    let questions = 0, paths = 0;
    const next = new Map();
    for (const group of changeHistory.groups) {
      if (bounds && (!range || group.number < range.from || group.number > range.to)) continue;
      const all = !term || (!bounds && group.search.includes(prompt));
      const matches = all && !match.accepts ? group.files :
        group.files.filter(ref => match.matches(ref.path, all));
      if (!matches.length) continue;
      questions++;
      paths += matches.length;
      for (const ref of matches) {
        if (next.size >= limit) break;
        const key = group.key + '\0' + ref.key + '\0' + ref.raw;
        const item = timeline.get(key) ?? changeRow(key, group.key, ref);
        item.update(group, ref === matches[0], matches);
        next.set(key, item);
      }
    }
    timeline = next;
    more.hidden = next.size >= paths;
    setLabel(status, match.error ?? (questions ? questions + (questions === 1 ? ' question' : ' questions') +
      ' · Newest first' : query ? 'No matching questions or paths.' :
      'No file changes after a confirmed question in loaded messages.'));
    return Array.from(next.values(), item => item.node);
  }
  function fileRows(query) {
    timeline.clear();
    const {total, done} = reviewTotals();
    nextFile.disabled = done === total;
    progress.hidden = copy.disabled = get('files-review-bar').hidden = !total;
    copyId++;
    copy.dataset.label = 'Copy review · all ' + total;
    if (copy.textContent !== copy.dataset.label) copy.textContent = copy.dataset.label;
    copy.dataset.warning = 'false';
    const count = total ? done + ' / ' + total + ' reviewed' : '';
    if (progress.textContent !== count) progress.textContent = count;
    const stale = [...notes.values()].filter(note => note.stale).length;
    get('files-notes').hidden = !notes.size;
    const summary = notes.size + ' / ' + MAX_NOTES + ' notes' + (stale ? ' · ' + stale + ' to check' : '');
    if (noteCount.textContent !== summary) noteCount.textContent = summary;
    noteCount.dataset.warning = String(!!stale);
    followup.disabled = notes.size === stale;
    setLabel(followup, 'Draft from notes (' + (notes.size - stale) + ')');
    const noted = scope.value === 'notes';
    filter.placeholder = noted ? 'Filter paths or notes…' : 'Path or glob:*.rs…';
    filter.setAttribute('aria-label', noted ? 'Filter paths or note text' : 'Filter referenced project files');
    const match = pathQuery(inspecting ? '' : query);
    const visible = inspecting ? Array.from(picks.keys(), path => files.get(path)) :
      noted ? Array.from(notes, ([path, note]) => files.get(path) ?? note.missing)
        .filter(file => match.matches(file.path, notes.get(file.path).text.toLowerCase().includes(match.term))) :
      [...files.values()].filter(file =>
      (scope.value !== 'changes' || file.change) && (scope.value !== 'latest' || file.latest) &&
      (scope.value !== 'unreviewed' || (file.change && !file.reviewed)) &&
      match.matches(file.path));
    setLabel(status, match.error ?? (inspecting ? 'Saved locations · In selection order' :
      noted ? (!notes.size ? 'No review notes yet.' : !visible.length ? 'No matching notes.' :
        visible.length + ' of ' + notes.size + ' · In note order') :
      scope.value === 'unreviewed' && !total ? 'No changes in loaded messages.' :
      scope.value === 'unreviewed' && done === total ? 'All changed files reviewed.' :
      scope.value === 'latest' && !visible.length && !query ? 'No file changes after a confirmed question in loaded messages.' :
      !files.size ? 'No project files mentioned in loaded messages.' :
      !visible.length ? 'No matching paths.' :
      visible.length + ' of ' + files.size + ' · Latest mention first'));
    shown = new Map(visible.slice(0, limit).map(file => [file, shown.get(file) ?? item(file)]));
    select.disabled = inspecting || picks.size >= MAX_SELECTED || ![...shown.keys()].some(file => !file.missing && !picks.has(file.path));
    setLabel(selected, 'Selected ' + picks.size + ' / ' + MAX_SELECTED);
    selected.title = inspecting ? 'Return to all matching files' : 'Show selected locations in selection order';
    selected.setAttribute('aria-pressed', String(inspecting));
    selected.disabled = clear.disabled = get('files-draft').hidden = !picks.size;
    more.hidden = limit >= visible.length;
    return [...shown.values()].map(view => {
      view.update();
      return view.node;
    });
  }
  function render(reset = false) {
    revision++;
    if (reset) { limit = PAGE; list.scrollTop = 0; }
    if (editing) { updateEditor(); return; }
    const active = !reset && list.contains?.(document.activeElement) ? document.activeElement : null;
    const row = active?.closest('li');
    const index = row ? Array.from(list.children).indexOf(row) : -1;
    const rowTop = row?.getBoundingClientRect().top;
    const buttonTop = active?.getBoundingClientRect().top;
    const offset = list.scrollTop;
    if (!search.composing) committed = filter.value;
    const query = committed.trim().toLowerCase();
    get('files-filters').hidden = select.hidden = inspecting;
    get('files-batch').hidden = byQuestion();
    syncElements(list, byQuestion() ? questionRows(query) : fileRows(query));
    if (!row) { list.scrollTop = offset; return; }
    // A revised diff or a new mention invalidates old controls. Restore
    // focus to a neutral list item at the old position, never to another
    // action that a pending keystroke could trigger.
    const retained = list.contains(active) && !active.disabled && !active.parentElement?.hidden;
    const anchor = retained ? active : list.children[Math.min(index, list.children.length - 1)];
    if (!anchor) { filter.focus({preventScroll:true}); return; }
    if (!retained) anchor.tabIndex = -1;
    if (document.activeElement !== anchor) anchor.focus({preventScroll:true});
    // Native scroll anchoring can already have compensated for a prepend.
    const shifted = anchor.getBoundingClientRect().top - (retained ? buttonTop : rowTop);
    if (shifted) list.scrollTop += shifted;
  }
  function refresh(entries, refsChanged = false, ready = true) {
    if (restoring && !ready) return;
    if (!restoring && !refsChanged && entries === rows) return;
    rows = entries;
    changeHistory = null;
    const next = indexFiles(entries);
    const old = files.values();
    let unchanged = next.size === files.size;
    for (const [path, file] of next) {
      const prev = files.get(path);
      if (prev && prev.selected !== null) {
        const key = current(prev).key;
        const index = file.mentions.findIndex(mention => mention.key === key);
        if (index >= 0) file.selected = index;
      }
      // Keep focused controls when the action still targets the exact same
      // reference. Retire old handlers if the target changed or disappeared.
      const unchangedChange = prev && sameChange(prev.change, file.change);
      if (unchangedChange) file.reviewed = prev.reviewed;
      if (unchangedChange && current(prev).key === current(file).key && current(prev).raw === current(file).raw &&
          (prev.mentions.length === 1) === (file.mentions.length === 1)) {
        if (prev.latest !== file.latest || prev.selected !== file.selected ||
            prev.mentions.length !== file.mentions.length) unchanged = false;
        Object.assign(prev, file);
        next.set(path, prev);
        if (unchanged && old.next().value !== prev) unchanged = false;
      } else unchanged = false;
    }
    // Even when the displayed mention and total are unchanged, streaming
    // can revise or evict a different mention pinned for review.
    for (const [path, saved] of picks) {
      if (!next.get(path)?.mentions.some(ref =>
        ref.key === saved.key && ref.raw === saved.raw && ref.change === saved.change)) {
        picks.delete(path);
        unchanged = false;
      }
    }
    if (unchanged && !restoring) {
      // Question text, boundaries and older changes can move without
      // changing the latest reference or path count.
      if (byQuestion() && !pane.hidden) render();
      return;
    }
    // An evicted note stays accessible in With notes, but never silently
    // re-enters a draft if the old record later reappears in history.
    for (const [path, note] of notes) {
      if (!sameChange(files.get(path)?.change, next.get(path)?.change)) note.stale = true;
    }
    if (editing && !sameChange(files.get(editing.path)?.change, next.get(editing.path)?.change)) {
      editing.stale = true;
      if (editing.review) editing.review.stale = true;
    }
    if (restoring) {
      // Consume once, even when the initial page is empty. Older pages
      // must never silently confirm a previously missing note.
      for (const [path, note] of restoring.notes) {
        if (!sameRevision(restoring.versions.get(path)?.change, next.get(path)?.change)) note.stale = true;
        notes.set(path, note);
      }
      for (const [path, {change, reviewed}] of restoring.versions) {
        const file = next.get(path);
        if (reviewed && sameRevision(change, file?.change)) file.reviewed = true;
      }
      restoring = null;
    }
    files = next;
    updateToggle();
    if (reviewing) updateReview();
    if (inspecting && !picks.size) showSelected(false);
    else if (!pane.hidden) render();
  }
  function show(visible) {
    revision++;
    pane.hidden = !visible;
    toggle.setAttribute('aria-expanded', String(visible));
    if (visible) {
      const top = reviewing?.top ?? returning?.top, back = returning;
      if (reviewing || returning) endReview();
      render();
      if (top !== undefined) list.scrollTop = top;
      // Streaming can insert a new first file while the question or diff
      // is open. Restore its visual offset and only focus the original target.
      const target = back?.question ? [...timeline.values()].find(row => row.question === back.question)?.number :
        timeline.get(back?.key)?.jump;
      if (target && Number.isFinite(back.offset)) {
        list.scrollTop += target.getBoundingClientRect().top - list.getBoundingClientRect().top - back.offset;
      }
      (editing ? input : inspecting ? selected : target ?? filter).focus({preventScroll:true});
    }
  }
  function clearActive() {
    restoring = null;
    endReview();
    lastPath = null;
    show(false);
    notes.clear();
    clearEditor();
    picks.clear();
    inspecting = false;
    shown.clear();
    search.reset();
    filter.value = otherFilter = '';
    searchingQuestions = false;
    scope.value = 'all';
    refresh([]);
    render(true);
  }
  function reset() {
    parked.clear();
    clearActive();
  }
  function switchThread(previous, thread, projectChanged, archived) {
    if (projectChanged) return reset();
    // Take the target out before evicting, even when it is currently oldest.
    const incoming = parked.get(thread);
    parked.delete(thread);
    if (!archived && typeof previous === 'string' && previous.trim()) {
      const outgoing = restoring ?? captureReview(files, notes);
      if (outgoing) parked.set(previous, outgoing);
      if (parked.size > MAX_PARKED) parked.delete(parked.keys().next().value);
    }
    clearActive();
    restoring = incoming ?? null;
  }
  // Move focus only. Enter still activates the specific live button, with
  // its usual review guards. Leave the other controls in each row to Tab.
  function browseRows() {
    return Array.from(byQuestion() ? timeline.values() : shown.values());
  }
  function browseTarget(row) {
    return row.jump ?? row.preview ?? row.annotate;
  }
  pane.addEventListener('keydown', event => {
    if (event.defaultPrevented || pane.hidden || editing || toggle.disabled || search.composing ||
        event.isComposing || event.keyCode === 229 || event.altKey || event.metaKey || event.shiftKey) return;
    const {key, target} = event;
    const edge = key === 'Home' || key === 'End';
    if (edge ? target === filter : event.ctrlKey || !['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp'].includes(key)) return;
    let items = browseRows();
    const index = items.findIndex(row => browseTarget(row) === target);
    if (!items.length || (index < 0 && target !== filter)) return;
    event.preventDefault();
    const down = key === 'ArrowDown' || key === 'PageDown';
    if (down && index === items.length - 1 && !more.hidden) {
      limit += PAGE;
      render();
      items = browseRows();
    }
    if (index === 0 && key === 'ArrowUp' && !inspecting) return filter.focus();
    let at;
    if (edge) at = key === 'Home' ? 0 : items.length - 1;
    else if (index < 0) at = down ? 0 : items.length - 1;
    else if (key.startsWith('Page'))
      at = pageIndex(items, index, down ? 1 : -1, list.clientHeight, row => row.node);
    else at = Math.min(items.length - 1, Math.max(0, index + (down ? 1 : -1)));
    browseTarget(items[at]).focus();
  });
  scope.addEventListener('change', () => {
    // Returning to ordinary file scopes restores their exact path query.
    // Search text about a prompt should never silently filter those files.
    const questions = scope.value === 'questions';
    if (searchingQuestions !== questions) {
      if (search.composing) { search.reset(); filter.value = committed; }
      [filter.value, otherFilter] = [otherFilter, filter.value];
      searchingQuestions = questions;
    }
    render(true);
  });
  more.addEventListener('click', () => { limit += PAGE; render(); });
  toggle.addEventListener('click', () => { if (!toggle.disabled) actions.toggle(pane.hidden); });
  get('files-close').addEventListener('click', () => actions.toggle(false));
  reset();
  return {refresh, reset, switchThread, show, endReview,
    hasReview(thread) { return parked.has(thread); },
    get visible() { return !pane.hidden; },
    get hasNotes() {
      return !!(notes.size || (editing && input.value) || restoring?.notes.size ||
        [...parked.values()].some(review => review.notes.size));
    },
    composing(target) { return (composing && target === input) || (search.composing && target === filter); },
    escape() {
      if (reviewing || returning) { actions.toggle(true); return true; }
      if (pane.hidden) return false;
      if (editing) closeEditor();
      else if (inspecting) { showSelected(false); selected.focus(); }
      else if (filter.value) { filter.value = ''; render(true); filter.focus(); }
      else actions.toggle(false);
      return true;
    }};
}
