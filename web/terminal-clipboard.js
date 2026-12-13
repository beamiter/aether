const storageKey = 'aether.osc52-write.v1';
const readStorageKey = 'aether.osc52-read.v1';
const sshStorageKey = 'aether.osc52-ssh-write.v1';
const sshReadStorageKey = 'aether.osc52-ssh-read.v1';

export function installTerminalClipboard(document, {
  invoke,
  getOwner,
  getSshView = () => null,
  canWrite,
  storage,
  interval = globalThis.setInterval,
  windowEvents = globalThis,
}) {
  const dialog = document.querySelector('#terminal-clipboard-settings');
  const enabled = document.querySelector('#terminal-clipboard-enabled');
  const status = document.querySelector('#terminal-clipboard-status');
  const read = document.querySelector('#terminal-clipboard-read');
  const sshWrite = document.querySelector('#terminal-clipboard-ssh-write');
  const sshRead = document.querySelector('#terminal-clipboard-ssh-read');
  let allowed = false;
  let readAllowed = false;
  let sshWriteAllowed = false;
  let sshReadAllowed = false;
  let scope = null;
  let sequence = 0;
  let pending = 0;
  let lastBoundary = '';
  let persistenceWarning = '';
  try {
    storage ??= globalThis.localStorage;
    allowed = storage?.getItem(storageKey) === 'true';
    readAllowed = storage?.getItem(readStorageKey) === 'true';
    sshWriteAllowed = storage?.getItem(sshStorageKey) === 'true';
    sshReadAllowed = storage?.getItem(sshReadStorageKey) === 'true';
  } catch {}

  function ownerIdentity(owner) {
    return owner ? `${owner.session}:${owner.epoch}:${owner.generation}` : '';
  }

  async function tick(refresh = false) {
    if (!scope) return;
    const owner = getOwner();
    const sshView = owner ? getSshView() : null;
    const active = !!owner && canWrite() && !document.hidden && document.hasFocus();
    const writePermission = sshView ? sshWriteAllowed : allowed;
    const readPermission = sshView ? sshReadAllowed : readAllowed;
    const writable = writePermission && active;
    const readable = readPermission && active;
    const boundary = `${sshView ?? 'local'}:${ownerIdentity(owner)}:${writable}:${readable}`;
    refresh ||= boundary !== lastBoundary;
    // Skip periodic IPC when clipboard access is disabled and the boundary has not changed.
    if (!writable && !readable && !refresh) return;
    // A newly hidden view or retired owner supersedes an in-flight grant.
    if (pending && !refresh) return;
    lastBoundary = boundary;
    const serial = ++sequence;
    pending++;
    try {
      await invoke('tick_terminal_clipboard', {
        scope, sequence: serial, owner, enabled: writable, readEnabled: readable, refresh,
        ...(sshView ? {sshView} : {}),
      });
      if (serial === sequence && (refresh || !status.textContent)) {
        const label = sshView ? 'SSH' : 'Terminal';
        const writes = writePermission ? 'enabled' : 'disabled';
        const reads = readPermission ? 'enabled' : 'disabled';
        status.textContent = `${label} clipboard writes ${writes}. Reads ${reads}.` + persistenceWarning;
      }
    } catch (error) {
      if (serial === sequence) {
        status.textContent = `Terminal clipboard unavailable: ${String(error?.message ?? error)}`;
      }
    } finally {
      pending--;
    }
  }

  async function begin() {
    try {
      scope = await invoke('begin_terminal_clipboard_scope');
      if (typeof scope !== 'string' || !/^[a-f0-9]{32}$/.test(scope)) {
        throw Error('Invalid clipboard authorization.');
      }
      await tick(true);
    } catch (error) {
      scope = null;
      status.textContent = String(error?.message ?? error);
    }
  }

  document.querySelector('#terminal-clipboard-open').addEventListener('click', () => {
    enabled.checked = allowed;
    read.checked = readAllowed;
    sshWrite.checked = sshWriteAllowed;
    sshRead.checked = sshReadAllowed;
    if (!dialog.open) dialog.showModal();
  });
  document.querySelector('#terminal-clipboard-close').addEventListener('click', () => dialog.close());
  document.querySelector('#terminal-clipboard-form').addEventListener('submit', event => {
    event.preventDefault();
    allowed = enabled.checked;
    readAllowed = read.checked;
    sshWriteAllowed = sshWrite.checked;
    sshReadAllowed = sshRead.checked;
    persistenceWarning = '';
    try {
      if (!storage) throw Error('Preferences unavailable.');
      storage.setItem(storageKey, String(allowed));
      storage.setItem(readStorageKey, String(readAllowed));
      storage.setItem(sshStorageKey, String(sshWriteAllowed));
      storage.setItem(sshReadStorageKey, String(sshReadAllowed));
    } catch {
      persistenceWarning = ' Applied for this window. Preferences could not be saved.';
    }
    void tick(true);
  });

  document.addEventListener('visibilitychange', () => void tick(true));
  for (const event of ['focusin', 'focusout', 'click']) {
    document.addEventListener(event, () => void tick());
  }
  windowEvents.addEventListener?.('focus', () => void tick(true));
  windowEvents.addEventListener?.('blur', () => void tick(true));
  interval(() => void tick(), 250);
  void begin();
  return {updateOwner: () => void tick()};
}
