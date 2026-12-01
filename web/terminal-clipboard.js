const storageKey = 'aether.osc52-write.v1';
const readStorageKey = 'aether.osc52-read.v1';

export function installTerminalClipboard(document, {
  invoke,
  getOwner,
  canWrite,
  storage,
  interval = globalThis.setInterval,
  windowEvents = globalThis,
}) {
  const dialog = document.querySelector('#terminal-clipboard-settings');
  const enabled = document.querySelector('#terminal-clipboard-enabled');
  const status = document.querySelector('#terminal-clipboard-status');
  const read = document.querySelector('#terminal-clipboard-read');
  let allowed = false;
  let readAllowed = false;
  let scope = null;
  let sequence = 0;
  let pending = 0;
  let lastBoundary = '';
  let persistenceWarning = '';
  try {
    storage ??= globalThis.localStorage;
    allowed = storage?.getItem(storageKey) === 'true';
    readAllowed = storage?.getItem(readStorageKey) === 'true';
  } catch {}

  function ownerIdentity(owner) {
    return owner ? `${owner.session}:${owner.epoch}:${owner.generation}` : '';
  }

  async function tick(refresh = false) {
    if (!scope) return;
    const owner = getOwner();
    const active = canWrite() && !document.hidden && document.hasFocus();
    const writable = allowed && active;
    const readable = readAllowed && active;
    const boundary = `${ownerIdentity(owner)}:${writable}:${readable}`;
    refresh ||= boundary !== lastBoundary;
    // A newly hidden view or retired owner supersedes an in-flight grant.
    if (pending && !refresh) return;
    lastBoundary = boundary;
    const serial = ++sequence;
    pending++;
    try {
      await invoke('tick_terminal_clipboard', {
        scope, sequence: serial, owner, enabled: writable, readEnabled: readable, refresh,
      });
      if (serial === sequence && (refresh || !status.textContent)) {
        status.textContent = (allowed
          ? 'Terminal clipboard writes enabled.'
          : 'Terminal clipboard writes disabled.') + (readAllowed ? ' Reads enabled.' : ' Reads disabled.') + persistenceWarning;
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
    if (!dialog.open) dialog.showModal();
  });
  document.querySelector('#terminal-clipboard-close').addEventListener('click', () => dialog.close());
  document.querySelector('#terminal-clipboard-form').addEventListener('submit', event => {
    event.preventDefault();
    allowed = enabled.checked;
    readAllowed = read.checked;
    persistenceWarning = '';
    try {
      if (!storage) throw Error('Preferences unavailable.');
      storage.setItem(storageKey, String(allowed));
      storage.setItem(readStorageKey, String(readAllowed));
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
