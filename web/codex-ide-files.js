import {codexReferences} from './codex-reader.js';
import {syncElements} from './codex-ide-render.js';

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
  // prefixes. Only the structured file list identifies change records.
  if (refs.size < 24 && entry.item_type !== 'fileChange') {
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
  const files = new Map();
  // The transcript order, not the numeric ID, defines recency after paging.
  for (let i = rows.length - 1; i >= 0; --i) {
    const row = rows[i];
    if (!(row.id > 0)) continue;
    for (const ref of row.refs) {
      const existing = files.get(ref.path);
      if (existing) {
        existing.count++;
        if (ref.change) existing.change = true;
        if (!existing.location && ref.location) {
          existing.location = ref.location;
          existing.raw = ref.raw;
        }
      } else {
        files.set(ref.path, {...ref, key:row.key, count:1});
      }
    }
  }
  return files;
}

const PAGE = 40;
export function installConversationFiles(document, get, actions) {
  const pane = get('files-pane'), toggle = get('files-toggle'), filter = get('files-filter');
  const list = get('files-list'), status = get('files-status'), scope = get('files-scope');
  const more = get('files-more');
  let rows = null, files = new Map(), shown = new Map(), limit = PAGE;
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
    const node = document.createElement('li'), controls = document.createElement('div');
    const note = document.createElement('span');
    const count = file.count === 1 ? '1 message' : file.count + ' messages';
    note.textContent = (file.change ? 'Change · ' : '') + count;
    if (file.change) note.dataset.change = 'true';
    const run = fn => () => {
      if (pane.hidden || toggle.disabled || shown.get(file) !== node || files.get(file.path) !== file) return;
      fn(file);
    };
    const name = file.path + file.location;
    const preview = button(name, run(actions.preview), 'Preview ' + name);
    preview.className = 'codex-ide-file-name';
    controls.append(note,
      button('Insert path', run(actions.insert), 'Append only the path to your draft: ' + file.path),
      button('Go to message', run(actions.locate), 'Go to the latest mention of ' + file.path));
    node.append(preview, controls);
    return node;
  }
  function render(reset = false) {
    if (reset) { limit = PAGE; list.scrollTop = 0; }
    const query = filter.value.trim().toLowerCase();
    const visible = [...files.values()].filter(file =>
      (scope.value !== 'changes' || file.change) && file.path.toLowerCase().includes(query));
    status.textContent = !files.size ? 'No project files mentioned in loaded messages.' :
      !visible.length ? 'No matching paths.' :
      visible.length + ' of ' + files.size + ' · Latest mention first';
    const offset = list.scrollTop;
    const active = list.contains?.(document.activeElement) ? document.activeElement : null;
    const top = active?.getBoundingClientRect().top;
    shown = new Map(visible.slice(0, limit).map(file => [file, shown.get(file) ?? item(file)]));
    syncElements(list, [...shown.values()]);
    list.scrollTop = active && list.contains(active)
      ? offset + active.getBoundingClientRect().top - top : offset;
    more.hidden = limit >= visible.length;
  }
  function refresh(entries, refsChanged = false) {
    if (!refsChanged && entries === rows) return;
    rows = entries;
    const next = indexFiles(entries);
    const old = files.values();
    let unchanged = next.size === files.size;
    for (const [path, file] of next) {
      const prev = files.get(path);
      if (prev?.key === file.key && prev.raw === file.raw &&
          prev.change === file.change && prev.count === file.count) {
        next.set(path, prev);
        if (unchanged && old.next().value !== prev) unchanged = false;
      } else unchanged = false;
    }
    if (unchanged) return;
    files = next;
    toggle.textContent = files.size ? 'Files (' + files.size + ')' : 'Files';
    if (!pane.hidden) render();
  }
  function show(visible) {
    pane.hidden = !visible;
    toggle.setAttribute('aria-expanded', String(visible));
    if (visible) {
      render();
      filter.focus({preventScroll:true});
    }
  }
  function reset() {
    show(false);
    shown.clear();
    filter.value = '';
    scope.value = 'all';
    limit = PAGE;
    list.scrollTop = 0;
    list.replaceChildren();
    status.textContent = '';
    refresh([]);
  }
  filter.addEventListener('input', () => render(true));
  scope.addEventListener('change', () => render(true));
  more.addEventListener('click', () => { limit += PAGE; render(); });
  toggle.addEventListener('click', () => { if (!toggle.disabled) actions.toggle(pane.hidden); });
  get('files-close').addEventListener('click', () => actions.toggle(false));
  reset();
  return {refresh, reset, show, get visible() { return !pane.hidden; },
    escape() {
      if (pane.hidden) return false;
      if (filter.value) { filter.value = ''; render(true); filter.focus(); }
      else actions.toggle(false);
      return true;
    }};
}
