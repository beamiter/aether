import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';
import {holdReviewKey} from './shortcut-settings.js';

// Display stored targets without testing connections or staging a deployment.
// The native side always resolves a revision + index again before launching.
export function splitSshArgs(args) {
  const extra = [];
  let port = '';
  for (let i = 0; i < args.length; i++) {
    if (!port && args[i] === '-p' && /^\d+$/.test(args[i + 1])) port = args[++i];
    else if (!port && /^-p\d+$/.test(args[i])) port = args[i].slice(2);
    else extra.push(args[i]);
  }
  return {port, extra};
}

function address(p) {
  if (!p) return '';
  const {port} = splitSshArgs(p.ssh_args);
  const host = port && p.host.includes(':') ? '[' + p.host + ']' : p.host;
  return (p.user ? p.user + '@' : '') + host + (port ? ':' + port : '');
}

const protocol = p => p?.docker ? 'Docker' : 'SSH';
const nameOf = row => row.profile?.name || row.profile?.host || 'Host ' + (row.index + 1);

function hostText(row) {
  const p = row.profile;
  return [nameOf(row), p ? protocol(p) : 'Invalid', address(p), p?.session, p?.connection,
    p?.remote_shell, p?.connection === 'aether' ? 'helper' : '', p?.deploy !== 'off' ? p?.deploy : '']
    .join(' ').normalize().toLowerCase();
}

export function matchingHosts(rows, query, kind = 'all', textOf = hostText) {
  const terms = query.normalize().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(row => {
    if (kind === 'ssh' && (!row.profile || row.profile.docker)) return false;
    if (kind === 'docker' && !row.profile?.docker) return false;
    if (kind === 'files' && (!row.files || row.issue)) return false;
    if (kind === 'issues' && !row.issue) return false;
    if (!terms.length) return true;
    const text = textOf(row);
    return terms.every(t => text.includes(t));
  });
}

export function launchReview(p) {
  const lines = [protocol(p) + ' · ' + address(p), 'Shell     ' + p.remote_shell];
  if (p.session) lines.push('Session   ' + p.session);
  const {extra} = splitSshArgs(p.ssh_args);
  if (extra.length) lines.push('Options   ' + JSON.stringify(extra));
  if (p.deploy !== 'off') {
    lines.push('Deploy    ' + p.deploy, 'Artifact  ' + (p.deploy_artifact || 'Automatic'));
  }
  return lines.join('\n');
}

export function installRemoteHosts(document, invoke, {connect, files, manual, holdKey}) {
  const get = key => document.querySelector('#remote-host-' + key);
  const dialog = document.querySelector('#remote-hosts');
  const settings = document.querySelector('#appearance');
  const list = get('list'), search = get('search'), kind = get('kind'), form = get('form'), status = get('status');
  const call = (operation, fields = {}) => invoke('remote_hosts', {action:{operation, ...fields}});
  const value = key => get(key).value.trim();
  let library = null, page = 'browse', current = null, confirmation = '', initial = '';
  let safeMode = false, busy = false, choosingFiles = false, ticket = 0;
  const items = new Map();
  let visible = [], choices = [], term = '', filter = 'all', filterEdits = 0;
  const input = bindFilterInput(search, applyFilter, controls);

  let pendingFocus = null;
  function focusAfterUpdate(control) {
    if (busy) pendingFocus = control;
    else control.focus();
  }
  function message(text = '', error = false) {
    status.textContent = text;
    status.classList.toggle('host-error', error);
  }
  function changePage(next, title) {
    page = next;
    for (const id of ['browse','form','confirm']) get(id).hidden = next !== id;
    get('title').textContent = title;
    get('count').hidden = next !== 'browse';
    dialog.scrollTop = 0;
    message();
  }
  function controls() {
    const locked = busy || input.composing;
    dialog.setAttribute('aria-busy', String(busy));
    get('add').disabled = locked || !library || library.total >= library.limit;
    get('reload').disabled = get('manual').disabled = locked;
    get('save').disabled = busy;
    search.readOnly = busy && !!library;
    kind.disabled = locked || !library;
    for (const name of ['delete-confirm','launch-confirm','discard','back','cancel']) get(name).disabled = busy;
    list.inert = locked;
  }
  async function perform(task) {
    if (busy || !dialog.open) return;
    const request = ++ticket;
    busy = true;
    controls();
    message();
    try {
      await task(() => request === ticket && dialog.open);
    } catch (error) {
      if (request === ticket) message(String(error?.message ?? error), true);
    } finally {
      if (request === ticket) {
        busy = false;
        controls();
        // Disabling the active button or making its list inert can move
        // focus to the document body while a native request is pending.
        if (pendingFocus) pendingFocus.focus();
        else if (dialog.open && document.activeElement === document.body) {
          const fallback = page === 'browse' ? search : get(page === 'confirm' ? 'back' : 'name');
          fallback.focus();
        }
        pendingFocus = null;
      }
    }
  }

  function filterReady() {
    return dialog.open && page === 'browse' && library && !input.composing &&
      term === search.value && filter === kind.value;
  }
  function applyFilter() {
    if (page !== 'browse' || !dialog.open || input.composing) return;
    filterEdits++;
    term = search.value;
    filter = kind.value;
    if (library) render();
    if (list.inert) controls();
  }
  function resetFilter() {
    input.reset();
    filterEdits = 0;
    term = search.value = '';
    filter = kind.value = 'all';
  }
  function createItem(row) {
    const item = document.createElement('li'), info = document.createElement('div'), actions = document.createElement('div');
    item.dataset.index = String(row.index);
    const p = row.profile;
    const name = document.createElement('strong'), detail = document.createElement('span');
    name.textContent = nameOf(row);
    detail.textContent = p ? [address(p), p.connection === 'aether' ? 'Aether helper' : p.remote_shell,
      p.session, p.deploy !== 'off' ? p.deploy : ''].filter(Boolean).join(' · ') : '';
    const tag = document.createElement('span');
    tag.className = 'host-protocol';
    tag.textContent = p ? protocol(p) : 'Invalid';
    info.className = 'host-info';
    info.append(name, detail);
    if (row.issue) {
      const warning = document.createElement('span');
      warning.className = 'host-error';
      warning.textContent = row.issue;
      info.append(warning);
    }
    actions.className = 'host-actions';
    function button(action, label, disabled, callback) {
      const b = document.createElement('button');
      b.type = 'button';
      b.dataset.action = action;
      b.textContent = label;
      b.disabled = disabled;
      b.setAttribute('aria-label', label + ' ' + nameOf(row));
      if (disabled) b.title = row.issue || 'Files cannot use custom SSH options or a Docker user override.';
      b.addEventListener('click', () => {
        if (!busy && !b.disabled && filterReady() && visible.includes(row) && items.get(row)?.item === item) callback();
      });
      actions.append(b);
      return b;
    }
    button('edit', 'Edit', false, () => edit(row));
    button('delete', 'Delete', false, () => review('delete',row));
    const use = button('files', choosingFiles ? 'Use host' : 'Files', !row.files || !!row.issue, () => resolve(row,true));
    const primary = choosingFiles ? use : button('connect', 'Connect', !!row.issue || !p, () => resolve(row,false));
    item.append(tag, info, actions);
    return {item, primary, text:hostText(row)};
  }

  // A filtered position is never a native index. Reuse rows and their button
  // handlers only within a single library snapshot.
  function render() {
    const rows = matchingHosts(library.entries, term, filter, row => items.get(row).text);
    const total = library.total;
    const count = rows.length === total ? String(total) : rows.length + ' / ' + total;
    if (get('count').textContent !== count) get('count').textContent = count;
    get('empty').hidden = !!rows.length;
    if (rows.length === visible.length && rows.every((row,i) => row === visible[i])) return;
    visible = rows;
    const results = rows.map(row => items.get(row));
    choices = results.filter(result => !result.primary.disabled);
    list.replaceChildren(...results.map(result => result.item));
    list.scrollTop = 0;
  }
  function clearItems() {
    items.clear();
    visible = [];
    choices = [];
    list.replaceChildren();
  }
  function browse(snapshot, index = null) {
    if (library !== snapshot) {
      clearItems();
      library = snapshot;
      for (const row of library.entries) items.set(row, createItem(row));
    }
    current = null;
    changePage('browse', choosingFiles ? 'Choose a host for Files' : 'Remote hosts');
    get('path').title = get('path').textContent = library.path;
    get('empty-title').textContent = library.total ? 'No matching hosts' : 'No saved hosts yet';
    get('empty-help').textContent = library.total ? 'Try another search or filter.' : 'Add an SSH host or a Docker container to open it again from here.';
    if (library.total > library.entries.length) {
      message('Search covers the first ' + library.entries.length + ' hosts. Only the first ' + library.limit + ' can connect.');
    } else if (library.total >= library.limit) {
      message('Only the first ' + library.limit + ' hosts can connect. Remove entries to add more.');
    }
    render();
    const focus = index == null ? null : list.querySelector('[data-index="' + index + '"] button:enabled');
    focusAfterUpdate(focus || search);
  }
  function clear() {
    ++ticket;
    busy = false;
    pendingFocus = null;
    library = current = null;
    resetFilter();
    clearItems();
    form.reset();
    get('details').textContent = get('confirm-name').textContent = get('path').textContent = '';
    get('path').title = '';
  }
  function close() {
    clear();
    dialog.close();
  }
  // Only an accepted handoff leaves Settings. Cancelling a review or
  // failing to open a tab must leave the underlying edits intact.
  function leaveSettings() {
    close();
    if (settings.open) settings.close();
  }
  function reload(index) {
    return perform(async active => {
      message('Loading remote hosts…');
      const snapshot = await call('list');
      if (!active()) return;
      browse(snapshot);
      // An edit during the initial read supersedes a shortcut, even if
      // the user clears the search before the library arrives.
      if (index == null || choosingFiles || filterEdits || !filterReady()) return;
      const row = snapshot.entries[index];
      if (!row?.profile || row.index !== index || row.issue) message(row?.issue || 'Add a host at position ' + (index + 1) + ' to use this shortcut.', true);
      else if (row.profile.connection === 'jsh') review('launch',row);
      else launch(row);
    });
  }
  function open({forFiles = false, index} = {}) {
    if (safeMode || !invoke || dialog.open) return;
    if (settings.open) document.querySelector('#settings-hosts').focus({preventScroll:true});
    // A native dialog.close() can be followed by a new open before its
    // close event runs. Never reuse an earlier picker or pending request.
    clear();
    choosingFiles = forFiles;
    get('empty').hidden = true;
    get('count').textContent = '';
    get('manual').hidden = forFiles;
    changePage('browse', forFiles ? 'Choose a host for Files' : 'Remote hosts');
    dialog.showModal();
    search.focus();
    return reload(index);
  }
  function launch(row) {
    connect(row, {index:row.index, revision:library.revision}, leaveSettings);
  }
  function resolve(row, forFiles, reviewed = false) {
    return perform(async active => {
      const edits = filterEdits;
      const target = await call('resolve', {selection:{revision:library.revision,index:row.index}});
      if (!active()) return;
      if (!reviewed && (edits !== filterEdits || !filterReady() || !visible.includes(row))) return;
      // Both replies come from the same native Profile serializer. Reject a
      // different endpoint or deployment even if the index still matches.
      if (target?.index !== row.index || target.issue || target.files !== row.files ||
          JSON.stringify(target.profile) !== JSON.stringify(row.profile)) {
        throw Error('Remote host changed. Reload the list and choose the host again.');
      }
      if (forFiles) files(target, leaveSettings);
      else if (!reviewed && target.profile.connection === 'jsh') review('launch',target);
      else launch(target);
    });
  }
  function review(kind, row) {
    confirmation = kind;
    current = row;
    const p = row?.profile;
    const deploy = kind === 'launch' && p.deploy !== 'off';
    changePage('confirm', {delete:'Delete host?', launch:'Review connection', discard:'Discard unsaved changes?'}[kind]);
    get('confirm-name').textContent = row ? nameOf(row) : '';
    get('details').textContent = kind === 'launch' ? launchReview(p) : address(p);
    get('note').textContent = {
      delete:'This removes the host profile only. Running tabs and saved SSH shells stay available.',
      discard:'Your edits have not been saved.',
      launch:deploy ? 'Aether may download and upload a jsh binary. ' + (p.deploy === 'persist' ? 'The remote account keeps its configuration and can cache the binary.' : 'jsh starts without startup files. Its temporary home is removed after exit.') :
        'Starts an interactive terminal in a new tab. Remote shell tabs cannot reconnect through Saved SSH shells.',
    }[kind];
    get('launch-confirm').textContent = deploy ? 'Deploy and connect' : 'Connect';
    get('launch-confirm').hidden = kind !== 'launch';
    get('delete-confirm').hidden = kind !== 'delete';
    get('discard').hidden = kind !== 'discard';
    focusAfterUpdate(get('back'));
  }
  function options() {
    const type = value('type'), docker = type === 'docker', helper = type === 'aether';
    get('port-field').hidden = docker;
    get('address-label').textContent = docker ? 'Container name or ID' : 'Host or alias';
    get('address').placeholder = docker ? 'dev-container' : 'build.example.org';
    get('options').hidden = helper;
    get('args-field').hidden = docker;
    get('artifact-field').hidden = value('deploy') === 'off';
    get('shell').disabled = value('deploy') !== 'off';
    if (get('shell').disabled) get('shell').value = 'jsh';
    get('port').disabled = docker;
    get('help').textContent = helper
      ? 'Requires aether-terminal-host and key-based SSH access. Reconnect from Saved SSH shells.'
      : (docker ? 'Uses docker exec in a running container.' : 'Uses interactive SSH with your OpenSSH configuration.') + ' Choose an installed shell or deploy jsh.';
  }
  function edit(row) {
    current = row;
    const p = row?.profile;
    const {port, extra} = splitSshArgs(p?.ssh_args ?? []);
    const fields = {name:p?.name, type:p?.docker ? 'docker' : p?.connection ?? 'aether', address:p?.host,
      user:p?.user, port, args:extra.join('\n'), shell:p?.remote_shell ?? 'jsh',
      deploy:p?.deploy ?? 'off', session:p?.session, artifact:p?.deploy_artifact};
    for (const [key,text] of Object.entries(fields)) get(key).value = text ?? '';
    changePage('form', row ? 'Edit host' : 'Add host');
    if (row?.issue) message(row.issue,true);
    options();
    initial = JSON.stringify(profile());
    get('name').focus();
  }
  function profile() {
    const type = value('type'), docker = type === 'docker', helper = type === 'aether';
    const deploy = helper ? 'off' : value('deploy');
    const args = docker || helper ? [] : get('args').value.split('\n').filter(Boolean);
    const original = current?.profile?.ssh_args ?? [];
    const stored = splitSshArgs(original);
    const unchanged = !docker && stored.port === value('port') && stored.extra.join('\n') === args.join('\n');
    return {
      name:value('name'), host:value('address'), user:value('user') || null, docker,
      connection:docker ? 'jsh' : type,
      remote_shell:helper || deploy !== 'off' ? 'jsh' : value('shell') || 'jsh',
      session:helper ? null : value('session') || null,
      ssh_args:unchanged ? original : !docker && value('port') ? ['-p',value('port'),...args] : args,
      deploy, deploy_artifact:deploy === 'off' ? null : value('artifact') || null,
    };
  }
  function back() {
    if (busy) return;
    if (page === 'browse') return close();
    if (page === 'form' && initial !== JSON.stringify(profile())) return review('discard', current);
    if (page === 'confirm' && confirmation === 'discard') {
      changePage('form', current ? 'Edit host' : 'Add host');
      get('name').focus();
    } else browse(library, current?.index);
  }

  const entryPoints = ['settings-hosts','ssh-hosts-open','files-hosts-open'];
  function setSafeMode(disabled) {
    safeMode = disabled;
    if (safeMode && dialog.open) close();
    for (const id of entryPoints) document.querySelector('#' + id).disabled = !invoke || safeMode;
  }
  for (const id of entryPoints) {
    const button = document.querySelector('#' + id);
    button.disabled = !invoke;
    button.addEventListener('click', () => open({forFiles:id === 'files-hosts-open'}));
  }
  get('reload').addEventListener('click', () => reload());
  get('close').addEventListener('click', back);
  dialog.addEventListener('cancel', e => { e.preventDefault(); if (!input.composing) back(); });
  get('manual').addEventListener('click', () => { leaveSettings(); manual(); });
  get('type').addEventListener('change', options);
  get('deploy').addEventListener('change', options);
  get('add').addEventListener('click', () => edit(null));
  get('cancel').addEventListener('click', back);
  get('back').addEventListener('click', back);
  get('discard').addEventListener('click', () => browse(library, current?.index));
  get('delete-confirm').addEventListener('click', () => perform(async active => {
    if (page !== 'confirm' || confirmation !== 'delete') return;
    const index = current.index;
    const snapshot = await call('delete',{revision:library.revision,index});
    if (active()) browse(snapshot, Math.min(index, snapshot.entries.length - 1));
  }));
  get('launch-confirm').addEventListener('click', () => {
    if (page === 'confirm' && confirmation === 'launch') return resolve(current,false,true);
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (page !== 'form') return;
    return perform(async active => {
      const index = current?.index ?? null;
      const snapshot = await call('save',{revision:library.revision,index,profile:profile()});
      if (!active()) return;
      resetFilter();
      browse(snapshot, index ?? snapshot.total - 1);
    });
  });
  kind.addEventListener('change', applyFilter);
  // GTK may reset repeat when a modifier is released. Focus can leave the
  // dialog during a native request, so listen for keyup on the document.
  const heldKeys = new Set();
  document.addEventListener('keyup', event => heldKeys.delete(event.code), true);
  document.defaultView?.addEventListener('blur', () => heldKeys.clear());
  dialog.addEventListener('keydown', event => {
    const escapeSearch = event.key === 'Escape' && event.target === search && page === 'browse';
    const tracked = event.key === 'Enter' || escapeSearch;
    const held = tracked && (event.repeat || heldKeys.has(event.code));
    if (tracked && event.code) heldKeys.add(event.code);
    if (event.defaultPrevented) return;
    const composing = event.isComposing || event.keyCode === 229 || event.getModifierState?.('AltGraph');
    // WebKitGTK can consume Escape in an empty search field without
    // cancelling its dialog. Clear just the query before leaving the list.
    if (escapeSearch) {
      event.preventDefault();
      if (held || composing || input.composing || busy || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
      holdKey?.(event);
      if (search.value) {
        search.value = '';
        applyFilter();
      } else back();
      return;
    }
    if (composing) return;
    // A held Enter can follow focus from a row into review, or from a
    // confirmation into the next row. Keep native multiline editing.
    const editing = event.target.tagName === 'TEXTAREA' || event.target.tagName === 'SELECT';
    if (held && !editing) {
      event.preventDefault();
      return;
    }
    // Enter or Escape can return focus to the PTY or the Files form
    // before keyup. Keep the same press out of that new destination.
    if (!input.composing && (!editing || event.key === 'Escape')) holdReviewKey(event, holdKey);
    if (busy || !filterReady() || event.altKey || event.metaKey || event.shiftKey) return;
    let key = event.key;
    if (event.ctrlKey) {
      if (key.toLowerCase() === 'f') {
        event.preventDefault();
        search.focus();
        search.select();
        return;
      }
      if (key.toLowerCase() === 'n') key = 'ArrowDown';
      else if (key.toLowerCase() === 'p') key = 'ArrowUp';
      else if (key !== 'Home' && key !== 'End') return;
    }
    const index = choices.findIndex(result => result.primary === event.target);
    if (event.target !== search && index < 0) return;
    if (key === 'Enter' && index < 0) {
      event.preventDefault();
      choices[0]?.primary.click();
      return;
    }
    const last = choices.length - 1;
    let next;
    if (key === 'ArrowDown') next = index + 1;
    else if (index < 0 && (key === 'ArrowUp' || key === 'PageUp')) next = last;
    else if (key === 'ArrowUp') next = index - 1;
    else if (key === 'PageUp' || key === 'PageDown') {
      next = pageIndex(choices, Math.max(index,0), key === 'PageDown' ? 1 : -1, list.clientHeight, result => result.item);
    } else if ((index >= 0 || event.ctrlKey) && key === 'Home') next = 0;
    else if ((index >= 0 || event.ctrlKey) && key === 'End') next = last;
    else return;
    event.preventDefault();
    if (!choices[next]) return search.focus();
    const {primary,item} = choices[next];
    primary.focus({preventScroll:true});
    (item.offsetHeight > list.clientHeight ? primary : item).scrollIntoView?.({block:'nearest'});
  });
  return {open,setSafeMode};
}
