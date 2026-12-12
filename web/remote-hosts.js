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

export function matchingHosts(rows, query) {
  const terms = query.toLowerCase().trim().split(/\s+/);
  return rows.filter(row => {
    const p = row.profile;
    const text = [nameOf(row), protocol(p), address(p), p?.session, p?.connection, p?.remote_shell].join(' ').toLowerCase();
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

export function installRemoteHosts(document, invoke, {connect, files, manual}) {
  const get = key => document.querySelector('#remote-host-' + key);
  const dialog = document.querySelector('#remote-hosts');
  const list = get('list'), search = get('search'), form = get('form'), status = get('status');
  const call = (operation, fields = {}) => invoke('remote_hosts', {action:{operation, ...fields}});
  const value = key => get(key).value.trim();
  let library = null, page = 'browse', current = null, confirmation = '', initial = '';
  let safeMode = false, busy = false, choosingFiles = false, ticket = 0;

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
    dialog.setAttribute('aria-busy', String(busy));
    get('add').disabled = busy || !library || library.total >= library.limit;
    get('reload').disabled = get('save').disabled = get('manual').disabled = busy;
    for (const name of ['delete-confirm','launch-confirm','discard','back','cancel']) get(name).disabled = busy;
    list.inert = busy;
  }
  async function perform(task) {
    if (busy) return;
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
        pendingFocus?.focus();
        pendingFocus = null;
      }
    }
  }

  function render() {
    const rows = matchingHosts(library.entries, search.value);
    const total = library.total;
    get('count').textContent = rows.length === total ? String(total) : rows.length + ' / ' + total;
    get('path').title = get('path').textContent = library.path;
    get('empty').hidden = !!rows.length;
    get('empty-title').textContent = total ? 'No matching hosts' : 'No saved hosts yet';
    get('empty-help').textContent = total ? 'Try another name, address or user.' : 'Add an SSH host or a Docker container to open it again from here.';
    if (total >= library.limit) message('Only the first ' + library.limit + ' hosts can connect. Remove entries to add more.');
    list.replaceChildren(...rows.map(row => {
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
        b.addEventListener('click', () => { if (!busy) callback(); });
        actions.append(b);
      }
      button('edit', 'Edit', false, () => edit(row));
      button('delete', 'Delete', false, () => review('delete',row));
      button('files', choosingFiles ? 'Use host' : 'Files', !row.files, () => resolve(row,true));
      if (!choosingFiles) button('connect', 'Connect', !!row.issue, () => resolve(row,false));
      item.append(tag, info, actions);
      return item;
    }));
  }
  function browse(snapshot, index = null) {
    library = snapshot;
    current = null;
    changePage('browse', choosingFiles ? 'Choose a host for Files' : 'Remote hosts');
    render();
    const focus = index == null ? null : list.querySelector('[data-index="' + index + '"] button:enabled');
    focusAfterUpdate(focus || search);
  }
  function close() {
    ++ticket;
    busy = false;
    pendingFocus = null;
    dialog.close();
    library = current = null;
    list.replaceChildren();
    form.reset();
    get('details').textContent = get('confirm-name').textContent = get('path').textContent = '';
    get('path').title = '';
  }
  function reload(index) {
    return perform(async active => {
      message('Loading remote hosts…');
      const snapshot = await call('list');
      if (!active()) return;
      browse(snapshot);
      if (index == null) return;
      const row = snapshot.entries[index];
      if (!row || row.issue) message(row?.issue || 'Add a host at position ' + (index + 1) + ' to use this shortcut.', true);
      else if (row.profile.connection === 'jsh') review('launch',row);
      else launch(row);
    });
  }
  function open({forFiles = false, index} = {}) {
    if (safeMode || !invoke || dialog.open) return;
    const settings = document.querySelector('#appearance');
    if (settings.open) settings.close();
    choosingFiles = forFiles;
    search.value = '';
    get('empty').hidden = true;
    get('count').textContent = '';
    get('manual').hidden = forFiles;
    changePage('browse', forFiles ? 'Choose a host for Files' : 'Remote hosts');
    dialog.showModal();
    search.focus();
    return reload(index);
  }
  function launch(row) {
    connect(row, {index:row.index, revision:library.revision}, close);
  }
  function resolve(row, forFiles, reviewed = false) {
    return perform(async active => {
      const target = await call('resolve', {selection:{revision:library.revision,index:row.index}});
      if (!active()) return;
      if (forFiles) files(target, close);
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
  dialog.addEventListener('cancel', e => { e.preventDefault(); back(); });
  get('manual').addEventListener('click', () => { close(); manual(); });
  get('type').addEventListener('change', options);
  get('deploy').addEventListener('change', options);
  get('add').addEventListener('click', () => edit(null));
  get('cancel').addEventListener('click', back);
  get('back').addEventListener('click', back);
  get('discard').addEventListener('click', () => browse(library, current?.index));
  get('delete-confirm').addEventListener('click', () => perform(async active => {
    const index = current.index;
    const snapshot = await call('delete',{revision:library.revision,index});
    if (active()) browse(snapshot, Math.min(index, snapshot.entries.length - 1));
  }));
  get('launch-confirm').addEventListener('click', () => resolve(current,false,true));
  form.addEventListener('submit', event => {
    event.preventDefault();
    return perform(async active => {
      const index = current?.index ?? null;
      const snapshot = await call('save',{revision:library.revision,index,profile:profile()});
      if (!active()) return;
      search.value = '';
      browse(snapshot, index ?? snapshot.total - 1);
    });
  });
  search.addEventListener('input', () => { if (library) render(); });
  dialog.addEventListener('keydown', event => {
    if (event.isComposing || busy || page !== 'browse' || !library || event.altKey || event.ctrlKey || event.metaKey) return;
    const action = choosingFiles ? 'files' : 'connect';
    const choices = [...list.querySelectorAll('button[data-action="' + action + '"]:enabled')];
    const index = choices.indexOf(event.target);
    if (event.target !== search && index < 0) return;
    if (event.key === 'Enter' && index < 0) {
      event.preventDefault();
      if (!event.repeat) choices[0]?.click();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      (event.key === 'ArrowUp' ? choices[index - 1] || search : choices[index + 1] || search).focus();
    }
  });
  return {open,setSafeMode};
}
