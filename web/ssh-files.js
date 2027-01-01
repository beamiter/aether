import {safeLabel} from './path-label.js';
import {bindEntryName, entryNameIssue, installFileDialogControls} from './file-entry-dialog.js';
import {createHeldKeys} from './shortcut-settings.js';
import {bindFilterInput} from './filter-input.js';
import {installSnapshotSearch} from './file-snapshot-search.js';
import {
  encodeFile, FILE_SELECTION_LIMIT, pumpCrossProjectTransfer, pumpDirectoryTransfer, pumpSshTransfer,
  SSH_TRANSFER_DEADLINE_MS,
} from './ssh-file-transfer.js';

const MAX_PREVIEW = 256 * 1024;
const MAX_TRANSFER = 1024 * 1024;
const NAVIGATION_LIMIT = 32;
const FOLLOW_INTERVAL = 1250;
const byName = new Intl.Collator(undefined, {numeric: true, sensitivity: 'accent'});
const navigationKeys = {ArrowLeft: 'back', ArrowRight: 'forward', ArrowUp: 'parent', Home: 'home'};
const sameProject = (a, b) => a && b && a.view === b.view && a.host === b.host && a.root === b.root;
const join = (dir, name) => dir ? dir + '/' + name : name;
const absolute = (project, path) => path ? project.root.replace(/\/$/, '') + '/' + path : project.root;

const fileLabel = (project, path) => safeLabel(project.host) + ' · ' + safeLabel(absolute(project, path));

const sourceLabel = (location, host, includeSsh = false) => location === 'local' ? 'Local'
  : location === 'docker' ? `Docker ${safeLabel(host)}` : `${includeSsh ? 'SSH ' : ''}${safeLabel(host)}`;
const projectLabel = ({location, project, terminal_follow}, includeSsh = false) => terminal_follow
  ? location === 'ssh' ? `SSH terminal · ${safeLabel(project.host)}` : 'Terminal directory'
  : sourceLabel(location, project.host, includeSsh);

export function projectRelative(root, path) {
  const prefix = root === '/' ? '/' : root + '/';
  if (path === root) return '';
  if (!path.startsWith(prefix)) throw Error('Choose an absolute path inside the project.');
  const suffix = path.slice(prefix.length);
  if (suffix === '/') throw Error('Choose a path without empty components.');
  const relative = suffix.replace(/\/$/, '');
  if (relative && relative.split('/').some(part => !part || part === '.' || part === '..' || /[\p{Cc}\p{Bidi_Control}]/u.test(part))) {
    throw Error('Choose a path without empty, dot or control components.');
  }
  return relative;
}

export function matchesFile(reference, project, path, expected = null) {
  const version = reference?.version;
  return reference?.source === 'ssh_project' && sameProject(reference.project, project) &&
    reference.path === path && Number.isSafeInteger(version?.bytes) &&
    version.bytes >= 0 && version.bytes <= MAX_TRANSFER &&
    typeof version.sha256 === 'string' && /^[0-9a-f]{64}$/.test(version.sha256) &&
    (!expected || (version.bytes === expected.bytes && version.sha256 === expected.sha256));
}

// Legacy downloads arrive as Base64. Bound the input before decoding
// and match Rust's canonical STANDARD format.
function decodeDownload(base64, size) {
  if (typeof base64 !== 'string' || base64.length !== 4 * Math.ceil(size / 3)) {
    throw Error('Invalid SSH download length.');
  }
  const binary = atob(base64);
  // atob also accepts whitespace, missing padding and nonzero trailing bits.
  if (binary.length !== size || btoa(binary) !== base64) throw Error('Invalid SSH download contents.');
  const bytes = new Uint8Array(size);
  for (let i = 0; i < size; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function installSshFiles(document, invoke, {getTerminal = () => null, canLaunchFolder = () => true} = {}) {
  const el = name => document.getElementById('files-' + name);
  const entries = el('entries'), picker = el('local'), status = el('status');
  const query = el('filter'), hidden = el('hidden'), type = el('kind'), sort = el('sort'), count = el('count');
  const panel = document.getElementById('ssh-files'), tools = document.getElementById('terminal-tools');
  const followControl = el('follow-terminal'), heading = document.getElementById('center-heading');
  let folder = null, snapshot = null, intent = 0, busy = false, closing = false;
  let destination = 0, pickerDestination = null;
  let history = [], historyIndex = -1, clipboardCount = 0, edit = null, transfer = null, adding = false;
  let followTimer = null, lastOwner = null, syncingDirectory = null, folderAllowed = true;
  let page = [], ordered = [], order = null, term = '', filterTicket = null, browsing = false;
  const input = bindFilterInput(query, filterEntries, controls);
  const createName = el('name');
  const creationControls = [createName, el('mkdir'), el('new-file')];
  const destinationControls = [...creationControls, el('path'), el('go-button')];
  const createInput = bindEntryName(createName, creationControls.slice(1), controls);
  const held = createHeldKeys();
  const previewSearch = installSnapshotSearch(document, {held, onExit: backFromSnapshot});
  const navigationByView = new Map();
  const navigationControls = new Set([
    ...['back', 'forward', 'home', 'parent', 'refresh', 'next', 'enter', 'rename', 'delete'].map(el),
    ...destinationControls,
  ]);
  const names = () => Array.from(entries.selectedOptions, option => option.value);

  let retiredFocus = null;
  function clearSnapshot() {
    if (snapshot && el('snapshot').contains?.(document.activeElement)) retiredFocus = document.activeElement;
    snapshot = null;
    el('snapshot').hidden = true;
    previewSearch.clear();
    el('version').textContent = '';
  }
  function selected(selection = names()) {
    return selection.length === 1 ? folder?.directory.entries.find(item => item.name === selection[0]) : null;
  }
  function controls() {
    const locked = busy || !folder;
    const browsingLocked = !folder || (busy && syncingDirectory !== 'follow');
    // During IME preedit the list still represents the last committed filter.
    const selectionLocked = locked || input.composing;
    const chosen = names(), entry = selected(chosen);
    el('connect').hidden = !!folder && !adding;
    el('add-cancel').hidden = !folder || !adding;
    el('project-controls').hidden = !folder;
    el('terminal-directory').disabled = busy || adding || !getTerminal();
    followControl.disabled = !getTerminal() || adding;
    const local = el('location').value === 'local';
    const editing = busy || (!!folder && !adding);
    el('open').disabled = el('location').disabled = editing;
    el('host').disabled = el('root').disabled = editing || local;
    el('host-field').hidden = el('root-field').hidden = local;
    el('add').disabled = busy || !folder || adding;
    el('add-cancel').disabled = busy;
    el('projects').disabled = busy || !folder || !folder.projects || folder.projects.length < 2;
    if (folder) el('projects').value = folder.project.view;
    entries.disabled = browsingLocked || input.composing || !entries.options.length;
    el('refresh').disabled = locked;
    el('parent').disabled = locked || !folder.directory.path;
    el('next').disabled = locked || !folder.directory.next;
    el('home').disabled = locked || !folder.directory.path;
    el('back').disabled = locked || historyIndex <= 0;
    el('forward').disabled = locked || historyIndex >= history.length - 1;
    el('path').disabled = el('go-button').disabled = locked;
    query.disabled = browsingLocked && !browsing;
    hidden.disabled = type.disabled = sort.disabled = browsingLocked;
    el('enter').disabled = selectionLocked || entry?.kind !== 'directory';
    el('preview').disabled = el('download').disabled = selectionLocked || entry?.kind !== 'file';
    el('download-folder').disabled = selectionLocked || !folder?.directory_transfers || entry?.kind !== 'directory';
    el('upload-folder').disabled = locked || !folder?.directory_transfers;
    createName.disabled = picker.disabled = locked;
    const issue = !createName.value || createInput.composing ? '' : entryNameIssue(createName.value);
    if (el('name-error').textContent !== issue) el('name-error').textContent = issue;
    el('mkdir').disabled = locked || !createName.value || createInput.composing || !!issue;
    el('upload').disabled = locked || picker.files?.length !== 1;
    el('close').disabled = !folder || closing || !!transfer || !!syncingDirectory;
    el('terminal-here').hidden = folder?.location !== 'local';
    el('terminal-here').disabled = locked || !folder?.directory.folder_stamp || !canLaunchFolder();
    const size = chosen.length;
    const summary = folder ? entries.options.length + ' of ' + page.length + ' on this page · ' +
      size + ' selected' + (folder.directory.next ? ' · More available' : '') : '';
    if (count.textContent !== summary) count.textContent = summary;
    const managed = !!folder?.directory.folder_stamp;
    el('copy-path').disabled = selectionLocked || size === 0 || size > FILE_SELECTION_LIMIT;
    el('copy').disabled = el('cut').disabled = el('delete').disabled = !managed || el('copy-path').disabled;
    el('rename').disabled = selectionLocked || !managed || !entry;
    el('paste').disabled = locked || !managed || clipboardCount === 0;
    el('new-file').disabled = !managed || el('mkdir').disabled;
    // Hide the reader while closing, but keep its version pinned if Close fails.
    if (snapshot && el('snapshot').hidden !== closing) el('snapshot').hidden = closing;
    if (!busy && retiredFocus) {
      const opener = retiredFocus;
      retiredFocus = null;
      if (folder && !snapshot && canRestoreFocus(opener)) focusFilter();
    }
  }
  // Only sort the displayed page. Keep the host's order and continuation
  // token intact and reuse the option nodes as the name filter changes.
  function renderEntries(keep, chooseFirst) {
    if (order !== sort.value) {
      order = sort.value;
      ordered = order === 'original' ? page : page.slice().sort(({entry: a}, {entry: b}) => {
        if (order === 'folders' && a.kind !== b.kind) return a.kind === 'directory' ? -1 : 1;
        return (order === 'descending' ? -1 : 1) * byName.compare(a.name, b.name);
      });
    }
    const needle = term.toLowerCase();
    const visible = ordered.filter(({entry, search}) => (type.value === 'all' || entry.kind === type.value) &&
      (hidden.checked || !entry.name.startsWith('.')) && search.includes(needle));
    if (visible.length === entries.options.length && visible.every((item, i) => entries.options[i] === item.option)) return;
    for (const {entry, option} of visible) option.selected = keep.has(entry.name);
    entries.replaceChildren(...visible.map(item => item.option));
    if (chooseFirst && !entries.selectedOptions.length && entries.options.length) entries.selectedIndex = 0;
  }
  function display(next) {
    const sameView = folder && next && folder.location === next.location && sameProject(folder.project, next.project);
    const sameFolder = sameView && folder.directory.path === next.directory.path;
    // Preselect on first open or explicit navigation within a project.
    // A terminal update can land while the user is selecting the old page.
    const chooseFirst = syncingDirectory !== 'follow' && (!folder || (sameView && !sameFolder));
    const keep = new Set();
    // Both the selected entries and the destination of a staged upload or
    // creation must still be identifiable. Legacy pages lack these stamps.
    if (sameFolder && next.directory.folder_stamp && folder.directory.folder_stamp === next.directory.folder_stamp) {
      const fresh = new Map(next.directory.entries.map(entry => [entry.name, entry]));
      const chosen = new Set(names());
      for (const {entry} of page) {
        const item = fresh.get(entry.name);
        if (chosen.has(entry.name) && entry.stamp && item?.kind === entry.kind && item.stamp === entry.stamp) keep.add(entry.name);
      }
    } else {
      destination++;
      createInput.reset();
      picker.value = createName.value = '';
    }
    if (folder && !sameView) navigationByView.set(folder.project.view, {
      project: folder.project, history, historyIndex, filter: term, hidden: hidden.checked,
      kind: type.value, sort: sort.value,
    });
    folder = next;
    // Preserve the visible snapshot and its download version together.
    if (!snapshot || keep.size !== 1 || !keep.has(snapshot.path.split('/').at(-1))) clearSnapshot();
    if (!sameView) input.reset();
    order = null;
    page = (folder?.directory.entries ?? []).map(entry => {
      const option = document.createElement('option');
      option.title = option.textContent = safeLabel(entry.name) + (entry.kind === 'directory' ? '/' : '');
      option.value = entry.name;
      return {entry, option, search: entry.name.toLowerCase()};
    });
    el('browser').hidden = !folder;
    el('source').textContent = '';
    el('projects').replaceChildren();
    if (!folder) {
      term = query.value = el('path').value = '';
      type.value = 'all';
      sort.value = 'original';
      hidden.checked = true;
      clipboardCount = 0;
      history = [];
      historyIndex = -1;
      adding = false;
      navigationByView.clear();
      renderEntries(keep, false);
      return;
    }
    const {project, directory} = folder;
    for (const item of folder.projects ?? []) {
      const option = document.createElement('option');
      option.value = item.project.view;
      option.title = option.textContent = projectLabel(item, true) + ' · ' + safeLabel(item.project.root);
      option.selected = sameProject(item.project, project);
      el('projects').append(option);
    }
    if (folder.projects) {
      const live = new Set(folder.projects.map(item => item.project.view));
      for (const view of navigationByView.keys()) if (!live.has(view)) navigationByView.delete(view);
    }
    if (!sameView) {
      const previous = navigationByView.get(project.view);
      const saved = sameProject(previous?.project, project) ? previous : null;
      history = saved?.history ?? [];
      historyIndex = saved?.historyIndex ?? -1;
      term = query.value = saved?.filter ?? '';
      hidden.checked = saved?.hidden ?? true;
      type.value = saved?.kind ?? 'all';
      sort.value = saved?.sort ?? 'original';
    }
    clipboardCount = folder.clipboard_count ?? 0;
    el('transfer-limit').textContent = folder.streamed_transfers === true ? '512 MiB' : '1 MiB';
    if (!history.length) {
      history = [directory.path];
      historyIndex = 0;
    }
    el('path').value = absolute(project, directory.path);
    el('source').textContent = projectLabel(folder) + ' · ' + safeLabel(el('path').value);
    renderEntries(keep, chooseFirst);
  }
  const call = action => invoke('ssh_files', {action});
  const selection = () => ({view: folder.project.view, page_id: folder.page_id});
  function run(operation, {interrupt = false, quiet = false, allowFilter = false} = {}) {
    if (busy && !interrupt) return;
    const ticket = ++intent;
    const opener = document.activeElement;
    const restore = !syncingDirectory && (opener === entries || (opener === query && !allowFilter) || navigationControls.has(opener));
    // A disabled list or toolbar loses focus. While browsing, its existing
    // heading still owns F5 and Alt+Left, even on a fresh physical press.
    if (restore && tools.dataset?.center === 'ssh-files' && canRestoreFocus(opener)) heading.focus({preventScroll: true});
    const owner = document.activeElement;
    let failed = false;
    busy = true; closing = interrupt; browsing = allowFilter; controls();
    if (!quiet) status.textContent = '';
    const current = () => ticket === intent;
    return operation(current).catch(error => {
      failed = true;
      const message = String(error?.message ?? error);
      if (current() && status.textContent !== message) status.textContent = message;
    }).finally(() => {
      if (!current()) return;
      busy = closing = browsing = false;
      controls();
      if (restore && folder && canRestoreFocus(owner)) {
        if (filterTicket === ticket) {
          focusFilter();
          query.select();
        } else if (creationControls.includes(opener)) createName.focus();
        else if (failed && (opener === el('path') || opener === el('go-button'))) el('path').focus();
        else if (opener === query || entries.disabled) focusFilter();
        else entries.focus();
      }
    });
  }
  function setFolder(reply, project, path) {
    const next = reply?.folder;
    if (reply?.kind !== 'folder' || !next?.page_id || !next.project?.view ||
        (project && !sameProject(next.project, project)) || next.directory?.path !== path ||
        !Array.isArray(next.directory.entries) || next.directory.entries.length > 256) {
      throw Error('Files returned a different folder.');
    }
    display(next);
    status.textContent = next.directory.entries.length || next.directory.next ? '' : 'Folder is empty.';
  }
  async function browse(current, navigation, targetIndex = null) {
    const {directory, project} = folder;
    let path = directory.path;
    if (navigation.kind === 'enter') path = join(path, navigation.name);
    if (navigation.kind === 'parent') path = path.split('/').slice(0, -1).join('/');
    if (navigation.kind === 'go') path = navigation.path;
    const reply = await call({operation: 'browse', selection: selection(), navigation});
    if (!current()) return;
    setFolder(reply, project, path);
    if (targetIndex !== null) historyIndex = targetIndex;
    else if (path !== history[historyIndex]) {
      history = [...history.slice(0, historyIndex + 1), path].slice(-NAVIGATION_LIMIT);
      historyIndex = history.length - 1;
    }
  }

  function visible() {
    const center = tools.dataset?.center;
    return panel.open && tools.open && !tools.hidden && !document.hidden &&
      (!center || center === 'all' || center === 'ssh-files');
  }
  // Disabling a busy list can move keyboard focus to the document.
  // Never pull it back from another control or a different tool.
  function canRestoreFocus(opener) {
    return visible() && document.hasFocus?.() !== false &&
      (document.activeElement === opener || opener !== heading && document.activeElement === document.body);
  }
  function scheduleFollow(delay = FOLLOW_INTERVAL) {
    if (followTimer !== null) clearTimeout(followTimer);
    followTimer = null;
    if (!followControl.checked || !getTerminal() || !visible()) return;
    followTimer = setTimeout(async () => {
      followTimer = null;
      await syncTerminalDirectory(false);
      if (followTimer === null) scheduleFollow();
    }, delay);
  }
  function pauseFollow() {
    if (!followControl.checked) return;
    followControl.checked = false;
    scheduleFollow();
  }
  function browseManually(readNavigation, targetIndex = null) {
    // A manual browse stays in the same project. Let Ctrl+F accept input
    // immediately, keeping the old entries locked until the new page arrives.
    return run(async current => {
      const navigation = readNavigation();
      if (navigation.kind !== 'refresh') pauseFollow();
      return browse(current, navigation, targetIndex);
    }, {allowFilter: true});
  }
  function syncTerminalDirectory(force) {
    const terminal = getTerminal();
    if (!terminal || busy || adding || edit) return;
    // A poll disables these controls. Don't split a draft across two
    // folders or lose focus while tabbing to its submit button.
    if (!force && destinationControls.includes(document.activeElement)) return;
    // Passive follow serializes native actions, while the current page can
    // still be filtered and selected locally during the directory lookup.
    syncingDirectory = force ? 'manual' : 'follow';
    return run(async current => {
      try {
        const reply = await call({operation: 'terminal_directory', terminal: terminal.owner, selection: folder ? selection() : null, force});
        if (!current() || reply?.kind === 'terminal_directory_unchanged') return;
        if (reply?.folder?.location !== terminal.location) throw Error('Files returned a different terminal location.');
        const path = reply.folder.directory?.path;
        // A successful native change replaces the page token. Adopt it even
        // when focus moved during IPC so the next action uses that exact page.
        setFolder(reply, null, path);
        if (history[historyIndex] !== path) {
          if (force) {
            history = [...history.slice(0, historyIndex + 1), path].slice(-NAVIGATION_LIMIT);
            historyIndex = history.length - 1;
          } else history[historyIndex] = path;
        }
      } finally {
        syncingDirectory = null;
      }
    }, {quiet: !force});
  }
  function updateOwner() {
    const owner = getTerminal()?.owner ?? null;
    if (owner !== lastOwner || folderAllowed !== canLaunchFolder()) {
      folderAllowed = canLaunchFolder();
      lastOwner = owner;
      controls();
      scheduleFollow(0);
    }
  }
  for (const section of [panel, tools]) section.addEventListener('toggle', () => scheduleFollow(0));
  tools.addEventListener('aether-center-change', () => scheduleFollow(0));
  document.addEventListener('visibilitychange', () => scheduleFollow(0));
  el('terminal-directory').addEventListener('click', () => syncTerminalDirectory(true));
  followControl.addEventListener('change', () => scheduleFollow(0));
  function focusFilter() {
    query.focus({preventScroll: true});
    // Keep both the query and the top of the list in view on short screens.
    el('filters').scrollIntoView({block: 'start', inline: 'nearest'});
  }
  function backFromSnapshot() {
    const section = el('snapshot'), text = el('text');
    if (!snapshot || section.hidden || !visible() || !section.contains(document.activeElement)) return;
    // Escape changes focus only. Keep the preview and its download version pinned.
    if (document.activeElement === text) {
      if (!entries.disabled && selected()) entries.focus();
    } else {
      text.focus({preventScroll: true});
      text.scrollIntoView({block: 'nearest', inline: 'nearest'});
    }
  }
  // The close event can arrive a frame after Escape returned focus.
  function editing() {
    return !!edit && el(edit.kind + '-dialog').open;
  }
  function keydown(event) {
    if (!panel.open || editing()) return;
    if (event.isComposing || event.keyCode === 229 || event.key === 'Process' || input.composing ||
        (event.target === createName && createInput.composing)) {
      held.holdComposition(event);
      return;
    }
    if (event.defaultPrevented || event.metaKey || event.shiftKey || event.getModifierState?.('AltGraph')) return;
    const target = event.target;
    if (event.ctrlKey) {
      if (!event.altKey && !adding && folder && event.key.toLowerCase() === 'f') {
        event.preventDefault();
        event.stopPropagation();
        if (event.repeat) return;
        held.hold(event);
        if (query.disabled) {
          if (target === heading) filterTicket = intent;
          return;
        }
        focusFilter();
        query.select();
      }
      return;
    }
    if (target === entries && event.key === 'Escape' && !event.altKey && !adding &&
        tools.dataset?.center === 'ssh-files' && visible() && document.activeElement === entries) {
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      held.hold(event);
      document.getElementById('center-back').click();
      return;
    }
    if (target === query && !event.altKey && (event.key === 'ArrowDown' || event.key === 'ArrowUp') && !entries.disabled) {
      event.preventDefault();
      if (!entries.selectedOptions.length) {
        entries.selectedIndex = event.key === 'ArrowUp' ? entries.options.length - 1 : 0;
        controls();
      }
      entries.focus();
      return;
    }
    if (event.key === 'Enter' && !event.altKey && navigationControls.has(target)) {
      if (event.repeat) event.preventDefault();
      else held.hold(event);
      return;
    }
    const inField = target?.isContentEditable || target?.matches?.('input, textarea:not([readonly])');
    const control = event.altKey ? !inField && navigationKeys[event.key] : event.key === 'F5' && 'refresh';
    if (!control) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.repeat) return;
    held.hold(event);
    if (!el(control).disabled) el(control).click();
  }
  panel.addEventListener('keydown', keydown);
  heading.addEventListener('keydown', event => {
    if (tools.dataset.center === 'ssh-files') keydown(event);
  });

  el('connect').addEventListener('submit', event => {
    event.preventDefault();
    void run(async current => {
      pauseFollow();
      const host = el('host').value.trim(), root = el('root').value;
      const location = el('location').value;
      const owner = folder?.project.view;
      const action = location === 'local' ? {operation: 'open_local', owner}
        : location === 'docker' ? {operation: 'open_docker', container: host, root, owner}
          : {operation: 'open', host, root, owner};
      const reply = await call(action);
      if (!current()) return;
      if (location === 'local' && reply?.kind === 'directory_selection_cancelled') return;
      const project = reply?.folder?.project;
      if (!project || (location === 'local'
        ? project.host !== 'Local' || !project.root?.startsWith('/')
        : project.host !== host || project.root !== (root.replace(/\/+$/, '') || '/'))) {
        throw Error('File project identity changed.');
      }
      if (reply.folder.location !== undefined && reply.folder.location !== location) throw Error('File project type changed.');
      adding = false;
      setFolder(reply, null, reply.folder.directory?.path);
    });
  });
  el('location').addEventListener('change', () => {
    const location = el('location').value;
    el('host-label').textContent = location === 'docker' ? 'Docker container' : 'SSH host';
    el('open').textContent = {local: 'Choose local folder', docker: 'Open Docker project', ssh: 'Open SSH project'}[location];
    controls();
  });
  el('add').addEventListener('click', () => {
    if (!folder || busy) return;
    pauseFollow();
    adding = true;
    el('host').value = el('root').value = '';
    controls();
    el(el('location').value === 'local' ? 'open' : 'host').focus();
  });
  el('add-cancel').addEventListener('click', () => {
    adding = false;
    controls();
    el('add').focus();
  });
  el('projects').addEventListener('change', () => {
    const owner = folder?.project.view;
    const chosen = folder?.projects?.find(item => item.project.view === el('projects').value);
    if (!chosen || !owner) return;
    void run(async current => {
      pauseFollow();
      const reply = await call({operation: 'select_project', owner, view: chosen.project.view});
      if (current()) {
        adding = false;
        setFolder(reply, chosen.project, reply?.folder?.directory?.path);
      }
    });
  });
  el('close').addEventListener('click', () => {
    if (!folder || closing || transfer || syncingDirectory) return;
    pauseFollow();
    const view = folder.project.view, opener = document.activeElement;
    void run(async current => {
      const reply = await call({operation: 'close', view});
      if (!current()) return;
      adding = false;
      if (reply.kind === 'closed') display(null);
      else setFolder(reply, null, reply?.folder?.directory?.path);
      status.textContent = 'File project closed.';
    }, {interrupt: true}).then(() => {
      if (opener === el('close') && folder?.project.view === view && canRestoreFocus(opener)) opener.focus();
    });
  });
  el('terminal-here').addEventListener('click', () => run(async current => {
    const reply = await call({operation: 'prepare_terminal_directory', selection: selection()});
    if (!current()) return;
    if (reply.kind !== 'terminal_directory' || typeof reply.token !== 'string' || !reply.token) {
      throw Error('Files did not confirm the current folder.');
    }
    const request = {token: reply.token, started: false, operation: null};
    document.dispatchEvent(new CustomEvent('aether-files-terminal', {detail: request}));
    if (!request.started) {
      await call({operation: 'release_terminal_directory', token: reply.token});
      throw Error('Return to a local terminal view and try again.');
    }
    await request.operation;
  }));
  for (const kind of ['refresh', 'parent', 'next', 'enter']) {
    el(kind).addEventListener('click', () => browseManually(() =>
      kind === 'enter' ? {kind, name: selected()?.name} : {kind}));
  }
  for (const [button, step] of [['back', -1], ['forward', 1]]) {
    el(button).addEventListener('click', () => {
      const index = historyIndex + step;
      return browseManually(() => ({kind: 'go', path: history[index]}), index);
    });
  }
  el('home').addEventListener('click', () => browseManually(() => ({kind: 'go', path: ''})));
  el('go').addEventListener('submit', event => {
    event.preventDefault();
    void browseManually(() => ({kind: 'go', path: projectRelative(folder.project.root, el('path').value)}));
  });
  function filterEntries() {
    if (!input.composing) term = query.value;
    renderEntries(new Set(names()), false);
    if (snapshot && !names().includes(snapshot.path.split('/').at(-1))) clearSnapshot();
    controls();
  }
  for (const control of [type, sort, hidden]) control.addEventListener('change', filterEntries);
  entries.addEventListener('change', () => { clearSnapshot(); status.textContent = ''; controls(); });
  function activateEntry(event) {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || event.repeat) return;
    const entry = selected();
    if (!entry || busy || adding || edit) return;
    const button = el(entry.kind === 'directory' ? 'enter' : 'preview');
    if (button.disabled) return;
    event.preventDefault();
    if (event.key === 'Enter') held.hold(event);
    button.click();
  }
  entries.addEventListener('dblclick', activateEntry);
  entries.addEventListener('keydown', event => { if (event.key === 'Enter') activateEntry(event); });

  async function read(current, preview) {
    const {project, directory} = folder;
    const opener = document.activeElement;
    const entry = selected();
    if (entry?.kind !== 'file') return;
    const {name} = entry;
    const path = join(directory.path, name);
    // A failed refresh of this file must not release the last preview's
    // download guard. Replace the snapshot only after a valid receipt.
    if (snapshot && snapshot.path !== path) clearSnapshot();
    const expected = preview ? null : snapshot?.version ?? null;
    if (!preview && folder.streamed_transfers === true) {
      const outcome = await stream(current, {direction: 'download', name, expected, selection: selection()});
      if (current() && outcome) status.textContent = 'Downloaded to ' + safeLabel(outcome.saved_path);
      return;
    }
    const reply = await call({operation: 'read', selection: selection(), name, preview, expected});
    if (!current() || selected() !== entry) return;
    if (reply?.kind !== (preview ? 'preview' : 'download')) throw Error('Unexpected SSH file receipt.');
    const ref = preview ? reply.preview?.reference : reply.reference;
    if (!matchesFile(ref, project, path, expected)) throw Error('SSH file source or version changed.');
    if (preview) {
      const {text} = reply.preview;
      // Rust verifies the digest. Check the UTF-8 text delivered by IPC
      // before publishing it or pinning a version for future downloads.
      if (typeof text !== 'string' || ref.version.bytes > MAX_PREVIEW || text.length > ref.version.bytes ||
          /[\0\ud800-\udfff]/u.test(text) || new TextEncoder().encode(text).length !== ref.version.bytes) {
        throw Error('Invalid UTF-8 file preview.');
      }
      // A refresh can finish while the reader is searching or scrolling.
      const unchanged = snapshot && matchesFile(ref, project, path, snapshot.version) && el('text').textContent === text;
      snapshot = ref;
      el('version').textContent = fileLabel(project, path) + ' · SHA-256 ' + ref.version.sha256;
      el('snapshot').hidden = false;
      if (!unchanged) previewSearch.show(text);
      if (canRestoreFocus(opener)) {
        el('text').focus({preventScroll: true});
        el('text').scrollIntoView({block: 'nearest', inline: 'nearest'});
      }
    } else {
      const bytes = decodeDownload(reply.base64, ref.version.bytes);
      const link = document.createElement('a');
      const url = URL.createObjectURL(new Blob([bytes], {type: 'application/octet-stream'}));
      link.href = url; link.download = name;
      try { document.body.append(link); link.click(); }
      finally { link.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000); }
      status.textContent = 'Download requested · SHA-256 ' + ref.version.sha256;
    }
  }
  el('preview').addEventListener('click', () => run(current => read(current, true)));
  el('download').addEventListener('click', () => run(current => read(current, false)));
  // Follow can change the destination while the system chooser is open,
  // before there is a file in the input for display() to clear.
  picker.addEventListener('click', () => { pickerDestination = destination; });
  picker.addEventListener('cancel', () => { pickerDestination = null; });
  picker.addEventListener('change', () => {
    const warning = 'The folder changed. Choose the local file again.';
    if (pickerDestination !== null && pickerDestination !== destination) {
      picker.value = '';
      status.textContent = warning;
    } else if (status.textContent === warning) status.textContent = '';
    pickerDestination = null;
    controls();
  });
  function showTransfer() {
    const panel = el('transfer');
    panel.hidden = !transfer;
    if (!transfer) return;
    const {direction, name, progress, cancelling, committing} = transfer;
    const caption = {upload: 'Uploading', download: 'Downloading', copy: 'Copying', move: 'Moving'}[direction];
    const label = el('transfer-message');
    const bar = el('transfer-progress');
    if (committing) label.textContent = 'Saving · ' + safeLabel(name);
    else if (cancelling) label.textContent = 'Canceling · ' + safeLabel(name);
    else label.textContent = `${caption} · ${safeLabel(name)}${progress
      ? ` · ${progress.bytes.toLocaleString()} of ${progress.total.toLocaleString()} bytes` : ''}`;
    if (progress) {
      bar.max = progress.total || 1;
      bar.value = progress.total ? progress.bytes : 1;
    } else bar.removeAttribute('value');
    el('transfer-cancel').disabled = cancelling || committing;
  }
  el('transfer-cancel').addEventListener('click', () => {
    if (!transfer || transfer.committing) return;
    transfer.cancelling = true;
    transfer.controller.abort();
    showTransfer();
  });
  async function stream(current, request) {
    const job = {direction: request.direction, name: request.name, controller: new AbortController()};
    transfer = job;
    showTransfer();
    controls();
    const watchdog = setTimeout(() => {
      if (transfer !== job || job.committing || job.cancelling) return;
      job.expired = job.cancelling = true;
      job.controller.abort();
      showTransfer();
    }, SSH_TRANSFER_DEADLINE_MS);
    try {
      const pump = request.directory ? pumpDirectoryTransfer : pumpSshTransfer;
      const outcome = await pump(call, {...request, signal: job.controller.signal},
        () => !current() || job.cancelling === true,
        progress => { job.progress = progress; job.name = progress.name; if (current()) showTransfer(); },
        () => { job.committing = true; if (current()) showTransfer(); });
      if (current() && !outcome) status.textContent = job.expired
        ? 'Transfer canceled after reaching the 15-minute limit.' : 'Transfer canceled.';
      return outcome;
    } finally {
      clearTimeout(watchdog);
      if (transfer === job) {
        transfer = null;
        showTransfer();
      }
    }
  }

  el('upload-folder').addEventListener('click', () => run(async current => {
    const {project, directory} = folder;
    const completed = await stream(current, {direction: 'upload', name: 'Local folder', directory: true, selection: selection()});
    if (current() && completed) {
      const path = join(directory.path, completed.name);
      await refreshAfterCreate(current, true, 'Created ' + fileLabel(project, path));
    }
  }));

  el('download-folder').addEventListener('click', () => run(async current => {
    const name = selected()?.name;
    if (!name) return;
    const completed = await stream(current, {direction: 'download', name, directory: true, selection: selection()});
    if (current() && completed) status.textContent = 'Downloaded to ' + safeLabel(completed.saved_path);
  }));

  async function create(current, upload) {
    const {project, directory} = folder, target = selection();
    const file = picker.files?.[0];
    if (upload && !file) throw Error('Choose a local file.');
    const name = upload ? file?.name : createName.value;
    const path = join(directory.path, name);
    const confirmed = 'Created ' + fileLabel(project, path);
    if (upload && folder.streamed_transfers === true) {
      const outcome = await stream(current, {direction: 'upload', name, file, selection: target});
      if (current() && outcome) await refreshAfterCreate(current, true, confirmed);
      return;
    }
    let action = {operation: 'create_directory', selection: target, name};
    if (upload) {
      if (!file || file.size > MAX_TRANSFER) throw Error('Choose a file up to 1 MiB.');
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!current()) return;
      if (bytes.length !== file.size) throw Error('Local file size changed.');
      action = {operation: 'upload', selection: target, name, base64: encodeFile(bytes)};
    }
    const reply = await call(action);
    if (!current()) return;
    if (upload ? reply.kind !== 'uploaded' || !matchesFile(reply.reference, project, path) :
        reply.kind !== 'created_directory' || !sameProject(reply.project, project) || reply.path !== path) {
      throw Error('SSH creation was not confirmed. Refresh the folder.');
    }
    await refreshAfterCreate(current, upload, confirmed);
  }
  async function refreshAfterCreate(current, upload, confirmed) {
    if (upload) picker.value = ''; else createName.value = '';
    try { await browse(current, {kind: 'refresh'}); }
    catch (error) { if (current()) status.textContent = confirmed + '. Refresh failed: ' + error; return; }
    if (current()) status.textContent = confirmed;
  }
  for (const [form, upload] of [['upload-form', true], ['new-directory', false]]) {
    el(form).addEventListener('submit', event => {
      event.preventDefault();
      if (!upload && (createInput.composing || el('mkdir').disabled || entryNameIssue(createName.value))) return;
      void run(current => create(current, upload));
    });
  }
  async function manage(current, management, label, fixedSelection = selection()) {
    const project = folder.project;
    const reply = await call({operation: 'manage', selection: fixedSelection, management});
    // A superseded paste can still return a live job. Retire it by its
    // original identity without displaying it in the replacement view.
    if (reply?.kind === 'cross_transfer' && management.kind === 'paste') {
      await crossTransfer(current, reply, project);
      return;
    }
    if (!current()) return;
    if (reply.kind !== 'managed' || !sameProject(reply.project, project) ||
        !Number.isInteger(reply.clipboard_count) || !Array.isArray(reply.failures)) {
      throw Error('Files did not confirm the operation. Refresh the folder.');
    }
    clipboardCount = reply.clipboard_count;
    if (management.kind === 'capture') {
      status.textContent = `${label} ${clipboardCount} ${clipboardCount === 1 ? 'entry' : 'entries'}.`;
      return;
    }
    // A name collision is correctable. Retain the draft unless the host
    // confirmed creation or the refreshed folder has another identity.
    if (management.kind === 'new_file' && reply.changed === 1 && createName.value === management.name)
      createName.value = '';
    const message = `${label} ${reply.changed} ${reply.changed === 1 ? 'entry' : 'entries'}.`;
    const failures = reply.failures.length ? ` ${reply.failures.length} failed. ${reply.failures.slice(0, 5).map(safeLabel).join(' · ')}` : '';
    try { await browse(current, {kind: 'refresh'}); }
    catch (error) { if (current()) status.textContent = `${message}${failures} Refresh failed: ${error}`; return; }
    if (current()) status.textContent = message + failures;
  }
  async function crossTransfer(current, first, project) {
    const job = {controller: new AbortController()};
    let receipt;
    try {
      receipt = await pumpCrossProjectTransfer(call, first, project.view,
        () => !current() || job.cancelling === true,
        progress => {
          if (transfer !== job) {
            transfer = job;
            controls();
          }
          job.progress = progress.total ? progress : null;
          job.direction = progress.direction;
          job.name = progress.name;
          showTransfer();
        });
    } finally {
      if (transfer === job) { transfer = null; showTransfer(); }
    }
    if (!current()) return;
    const {progress} = receipt;
    clipboardCount = receipt.clipboard_count;
    // Native appends the warning about an already published copy last.
    const issues = progress.failures;
    const failures = issues.length
      ? ` ${issues.length} ${issues.length === 1 ? 'issue' : 'issues'}. ${issues.slice(-5).map(safeLabel).join(' · ')}` : '';
    const message = (progress.state === 'cancelled' ? 'Transfer canceled. ' : '') +
      `Pasted ${progress.changed} ${progress.changed === 1 ? 'entry' : 'entries'}.` + failures;
    if (progress.changed || issues.length) {
      try { await browse(current, {kind: 'refresh'}); }
      catch (error) { if (current()) { status.textContent = `${message} Refresh failed: ${error}`; } return; }
    }
    if (current()) status.textContent = message;
  }
  el('copy-path').addEventListener('click', () => run(async current => {
    const {project, directory} = folder;
    const chosen = names();
    await invoke('copy_terminal_text', {text: chosen.map(name => absolute(project, join(directory.path, name))).join('\n')});
    if (current()) status.textContent = `Copied ${chosen.length} ${chosen.length === 1 ? 'path' : 'paths'}.`;
  }));
  for (const [button, cut] of [['copy', false], ['cut', true]]) {
    el(button).addEventListener('click', () => run(current => manage(current, {kind: 'capture', names: names(), cut}, cut ? 'Cut' : 'Copied')));
  }
  el('paste').addEventListener('click', () => run(current => manage(current, {kind: 'paste'}, 'Pasted')));
  el('new-file').addEventListener('click', () => {
    if (createInput.composing || el('new-file').disabled || entryNameIssue(createName.value)) return;
    return run(current => manage(current, {kind: 'new_file', name: createName.value}, 'Created'));
  });
  const nameField = el('rename-name');
  const renameInput = bindEntryName(nameField, [el('rename-confirm')], validateRename);
  el('rename-dialog').addEventListener('cancel', event => {
    if (renameInput.composing) event.preventDefault();
  });
  function validateRename() {
    const issue = renameInput.composing ? '' : entryNameIssue(nameField.value);
    el('rename-error').textContent = issue;
    el('rename-confirm').disabled = renameInput.composing || !!issue || nameField.value === edit?.chosen[0];
    return !el('rename-confirm').disabled;
  }
  for (const kind of ['rename', 'delete']) {
    const dialog = el(kind + '-dialog');
    installFileDialogControls(el, kind, held);
    el(kind).addEventListener('click', () => {
      const chosen = names();
      edit = {kind, view: folder, chosen, selection: selection()};
      if (kind === 'rename') {
        renameInput.reset();
        nameField.value = chosen[0];
        validateRename();
      } else {
        const description = chosen.length === 1 ? '1 entry' : chosen.length + ' entries';
        const recursive = folder.directory.entries.some(item => item.kind === 'directory' && chosen.includes(item.name));
        el('delete-title').textContent = 'Delete ' + description + '?';
        el('delete-description').textContent = [
          fileLabel(folder.project, folder.directory.path),
          ...(recursive ? ['Selected folders and all their contents will be deleted.'] : []),
          ...chosen.map(name => '"' + safeLabel(name) + '"'),
        ].join('\n');
      }
      dialog.showModal();
      if (kind === 'delete') el('delete-description').scrollTop = 0;
      if (kind === 'rename') el('rename-name').select();
    });
    el(kind + '-cancel').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      if (edit?.kind !== kind || dialog.open) return;
      if (kind === 'rename') renameInput.reset();
      edit = null;
    });
    el(kind + '-form').addEventListener('submit', event => {
      event.preventDefault();
      const fixed = edit;
      if (fixed?.view !== folder || fixed?.kind !== kind) { dialog.close(); return; }
      if (!dialog.open || (kind === 'rename' && !validateRename())) return;
      const action = kind === 'rename' ? {kind, name: fixed.chosen[0], new_name: el('rename-name').value} : {kind, names: fixed.chosen};
      dialog.close();
      // The opener will be disabled during the refresh. WebKit may have
      // already sent focus to the document instead of the toolbar.
      if (document.body && document.activeElement === document.body && visible())
        el(kind).focus({preventScroll: true});
      void run(current => manage(current, action, kind === 'rename' ? 'Renamed' : 'Deleted', fixed.selection));
    });
  }
  panel.hidden = false;
  void run(async current => {
    const reply = await call({operation: 'inspect'});
    if (current()) display(reply.kind === 'folder' ? reply.folder : null);
  });
  function canFilter() {
    return !!folder && !busy && !adding && !edit && !input.composing;
  }
  function filter(value) {
    if (!canFilter() || !visible()) return;
    query.value = value;
    filterEntries();
    focusFilter();
  }
  // Opening the Files rail explicitly requests the local terminal's folder.
  // Never connect a remote host, discard an edit or replace a chosen project.
  function openLocalDirectory() {
    if (visible() && !folder && !busy && !adding && !edit && !el('host').value && !el('root').value &&
        getTerminal()?.location === 'local') return syncTerminalDirectory(true);
  }
  // The host picker only stages the address. The user chooses the project
  // directory before Open can start a connection or change the current view.
  function prepareHost(location, host) {
    if (busy || edit || closing || !host || !['ssh', 'docker'].includes(location)) return false;
    pauseFollow();
    adding = !!folder;
    el('location').value = location;
    el('host').value = host;
    el('root').value = '';
    el('location').dispatchEvent(new Event('change'));
    return true;
  }
  return {updateOwner,canFilter,filter,openLocalDirectory,prepareHost,editing};
}
