const namedKeys = new Map([
  ['ISOLeftTab', 'tab'], ['Enter', 'return'], [' ', 'space'], ['\\', 'backslash'],
  ['ArrowUp', 'up'], ['ArrowDown', 'down'], ['ArrowLeft', 'left'], ['ArrowRight', 'right'],
]);
const clipboardChords = new Set(['ctrl+v', 'ctrl+shift+v', 'super+v', 'shift+insert']);

export function keyboardChord(event) {
  const key = event.code === 'Tab' ? 'tab' : namedKeys.get(event.key) ?? event.key.toLowerCase();
  return `${event.ctrlKey ? 'ctrl+' : ''}${event.shiftKey ? 'shift+' : ''}` +
    `${event.altKey ? 'alt+' : ''}${event.metaKey ? 'super+' : ''}${key}`;
}

export function shortcutBindings(actions, overrides = []) {
  const byId = new Map(actions.filter(action => action.id).map(action => [action.id, action]));
  const bindings = new Map();
  for (const action of actions) {
    for (const [key, display] of action.shortcuts ?? []) bindings.set(key, {action, display});
  }
  const diagnostics = [];
  for (const {key, display, action: id} of overrides) {
    if (id === null) bindings.delete(key);
    else if (clipboardChords.has(key)) {
      diagnostics.push(`${display} belongs to the terminal clipboard.`);
    } else if (byId.has(id)) bindings.set(key, {action: byId.get(id), display});
    else diagnostics.push(`${display} has an unknown action. Use an action listed below.`);
  }
  return {bindings, diagnostics};
}

export function installShortcutSettings(document, invoke, commandPalette) {
  const dialog = document.querySelector('#shortcut-settings');
  const open = document.querySelector('#shortcut-settings-open');
  const list = document.querySelector('#shortcut-settings-list');
  const filter = document.querySelector('#shortcut-filter');
  const scope = document.querySelector('#shortcut-scope');
  const lookup = document.querySelector('#shortcut-lookup');
  const results = document.querySelector('#shortcut-results');
  const path = document.querySelector('#shortcut-settings-path');
  const status = document.querySelector('#shortcut-settings-status');
  const win = document.defaultView;
  let pending = null, revision = '', rows = [], exact = '', listening = false, held = null;

  function render(refresh = false) {
    if (refresh) {
      rows = commandPalette.shortcuts({details: true});
      for (const row of rows) {
        row.search = [row.id, row.label, ...row.keys, ...row.chords, ...row.defaults].join(' ').toLowerCase();
      }
    }
    const terms = filter.value.trim().toLowerCase().split(/\s+/);
    const matches = rows.filter(({keys, chords, changed, search}) => {
      if (scope.value === 'bound' && !keys.length || scope.value === 'unbound' && keys.length ||
          scope.value === 'changed' && !changed) return false;
      if (exact) return chords.includes(exact);
      return terms.every(term => search.includes(term));
    });
    list.replaceChildren(...matches.map(({id, label, keys, defaults, changed}) => {
      const row = document.createElement('li');
      const name = document.createElement('span');
      const action = document.createElement('code');
      name.textContent = `${label} (${keys.join(', ') || 'Unbound'})`;
      if (changed) {
        const original = document.createElement('small');
        original.textContent = 'Default · ' + (defaults.join(', ') || 'Unbound');
        name.append(original);
      }
      action.textContent = id;
      row.append(name, action);
      return row;
    }));
    list.scrollTop = 0;
    describe();
  }

  function describe() {
    const count = list.children.length;
    if (listening) results.textContent = 'Press a shortcut · Esc to cancel';
    else if (clipboardChords.has(exact)) results.textContent = exact + ' belongs to the terminal clipboard.';
    else if (exact && scope.value === 'all' && !count) results.textContent = 'No action is bound to ' + exact + '.';
    else if (exact && count) results.textContent = 'Exact key match · Edit to search by text.';
    else results.textContent = count ? `${count} of ${rows.length} actions` : 'No matching actions.';
  }

  async function readSettings() {
    try {
      const settings = await invoke('read_shortcut_settings');
      const next = JSON.stringify(settings);
      if (revision === next) return;
      const diagnostics = settings.bindings === null ? [] : commandPalette.setShortcuts(settings.bindings);
      revision = next;
      if (settings.path) path.textContent = settings.path;
      status.textContent = [...settings.diagnostics, ...diagnostics].join(' ');
      open.dataset.error = status.textContent ? 'true' : 'false';
      if (dialog.open) render(true);
    } catch {
      revision = '';
      status.textContent = 'Shortcut settings could not be read. The current shortcuts are still active.';
      open.dataset.error = 'true';
    }
  }

  function reload() {
    if (invoke) return pending ??= readSettings().finally(() => { pending = null; });
  }

  // Only the explicitly armed, focused button sees the next chord. No
  // document-wide key capture, clipboard access or configuration writes.
  function listen(value) {
    if (listening === value) return;
    listening = value;
    lookup.setAttribute('aria-pressed', String(value));
    if (dialog.open) describe();
  }
  function cancel() {
    held = null;
    listen(false);
  }
  const physical = event => event.code || event.key;
  lookup.addEventListener('click', () => {
    if (!dialog.open) return;
    lookup.focus();
    if (document.activeElement === lookup) listen(!listening);
  });
  lookup.addEventListener('blur', cancel);
  lookup.addEventListener('compositionstart', cancel);
  win.addEventListener('blur', cancel);
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancel(); });
  lookup.addEventListener('keyup', event => {
    if (physical(event) === held) held = null;
  });
  lookup.addEventListener('keydown', event => {
    if (!dialog.open || document.activeElement !== lookup) return;
    if (!listening && !(event.repeat && held === physical(event))) return;
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.getModifierState?.('AltGraph') || ['Dead', 'Process', 'Unidentified', 'AltGraph'].includes(event.key)) return cancel();
    if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) return;
    if ((event.code === 'Tab' || event.key === 'Tab' || event.key === 'ISOLeftTab') &&
        !event.ctrlKey && !event.altKey && !event.metaKey) return cancel();
    event.preventDefault();
    if (event.repeat) return;
    held = physical(event);
    listen(false);
    if (event.key === 'Escape') return;
    filter.value = exact = keyboardChord(event);
    scope.value = 'all';
    render();
  });
  filter.addEventListener('input', () => { exact = ''; render(); });
  scope.addEventListener('change', () => render());
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    cancel();
    rows = [];
    filter.value = exact = '';
    results.textContent = '';
    list.replaceChildren();
  });
  open.addEventListener('click', () => {
    cancel();
    scope.value = 'all';
    filter.value = exact = '';
    render(true);
    dialog.showModal();
    void reload();
  });
  if (invoke) {
    void reload();
    const timer = win.setInterval(() => {
      if (!document.hidden) void reload();
    }, 5000);
    win.addEventListener('focus', reload);
    win.addEventListener('pagehide', () => win.clearInterval(timer), {once: true});
  }
  return {reload};
}
