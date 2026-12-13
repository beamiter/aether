const namedKeys = new Map([
  ['ISOLeftTab', 'tab'], ['Enter', 'return'], [' ', 'space'], ['\\', 'backslash'],
  ['ArrowUp', 'up'], ['ArrowDown', 'down'], ['ArrowLeft', 'left'], ['ArrowRight', 'right'],
]);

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
    else if (['ctrl+v', 'ctrl+shift+v', 'super+v', 'shift+insert'].includes(key)) {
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
  const path = document.querySelector('#shortcut-settings-path');
  const status = document.querySelector('#shortcut-settings-status');
  let busy = false, revision = '';

  function render() {
    const terms = (filter?.value ?? '').trim().toLowerCase().split(/\s+/);
    const matches = commandPalette.shortcuts().filter(({id,label,keys}) => {
      const row = [id,label,...keys].join(' ').toLowerCase();
      return terms.every(term => row.includes(term));
    });
    list.replaceChildren(...matches.map(({id, label, keys}) => {
      const row = document.createElement('li');
      const name = document.createElement('span');
      const action = document.createElement('code');
      name.textContent = keys.length ? `${label} (${keys.join(', ')})` : label;
      action.textContent = id;
      row.append(name, action);
      return row;
    }));
  }

  async function reload() {
    if (!invoke || busy) return;
    busy = true;
    try {
      const settings = await invoke('read_shortcut_settings');
      const next = JSON.stringify(settings);
      if (revision === next) return;
      const diagnostics = settings.bindings === null ? [] : commandPalette.setShortcuts(settings.bindings);
      revision = next;
      if (settings.path) path.textContent = settings.path;
      status.textContent = [...settings.diagnostics, ...diagnostics].join(' ');
      open.dataset.error = status.textContent ? 'true' : 'false';
      if (dialog.open) render();
    } catch {
      revision = '';
      status.textContent = 'Shortcut settings could not be read. The current shortcuts are still active.';
      open.dataset.error = 'true';
    } finally {
      busy = false;
    }
  }

  filter?.addEventListener('input',render);
  open.addEventListener('click', () => {
    if(filter)filter.value = '';
    render();
    dialog.showModal();
    void reload();
  });
  if (invoke) {
    void reload();
    const timer = setInterval(() => {
      if (!document.hidden) void reload();
    }, 5000);
    window.addEventListener('focus', reload);
    window.addEventListener('pagehide', () => clearInterval(timer), {once: true});
  }
  return {reload};
}
