import {bindFilterInput} from './filter-input.js';
import {pageIndex} from './list-page.js';
import {installShortcutDraft} from './shortcut-draft.js';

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

// A picker can return focus to the PTY before its action key comes up.
// GTK may restart auto-repeat with repeat=false after a modifier changes.
// Track the physical key across that change, including a modifier released
// and pressed again between repeats. Each surface owns its own keys.
export function createHeldKeys({trackSoftKeys = false} = {}) {
  const held = new Map();
  const physical = event => event.code && event.code !== 'Unidentified';
  const keyOf = event => physical(event) ? event.code : 'soft:' + event.key.toLowerCase();
  function hold(event, options) {
    // Ctrl+N/P navigation may repeat while the original control owns it.
    // A focus transfer or modifier release must still stop that press.
    const allowRepeat = options?.allowRepeat === true;
    held.set(keyOf(event), {chord:keyboardChord(event), changed:false, allowRepeat,
      scope:allowRepeat && event.currentTarget});
  }
  function holdComposition(event) {
    // The IME owns the first key. Its release can arrive after preedit ends
    // and the highlighted action becomes available again.
    if (!event.repeat && ['Enter', 'NumpadEnter', 'Escape'].includes(physical(event) ? event.code : event.key))
      hold(event);
  }
  function release(event) {
    if (!held.size) return;
    held.delete(keyOf(event));
    if (['Shift', 'Control', 'Alt', 'Meta'].includes(event.key))
      for (const press of held.values()) press.changed = true;
  }
  function blocks(event, untilRelease = false) {
    if (!held.size) return false;
    const key = keyOf(event), press = held.get(key);
    if (!press) return false;
    if (press.chord !== keyboardChord(event)) press.changed = true;
    if (untilRelease || ((physical(event) || trackSoftKeys) && press.changed)) return true;
    if (event.repeat) return !press.allowRepeat || press.changed || press.scope?.contains?.(event.target) === false;
    // A fresh press of the same chord can recover a missed release.
    held.delete(key);
    return false;
  }
  return {hold, holdComposition, blocks, release, clear:() => held.clear()};
}

// Native buttons activate on Enter down and Escape can close the dialog
// immediately. Keep that first action native, then shield the next prompt.
export function holdReviewKey(event, holdKey) {
  if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
      (event.key !== 'Enter' && event.key !== 'Escape')) return;
  if (event.repeat) event.preventDefault();
  else holdKey?.(event);
}

// Focus can move across tools before keyup. Catch the held key before
// document-level shortcuts or the newly focused terminal can use it.
export function captureHeldKeys(document, held = createHeldKeys()) {
  const win = document.defaultView;
  const capture = win?.addEventListener ? win : document;
  capture.addEventListener?.('keydown', event => {
    if (held.blocks(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  capture.addEventListener?.('keyup', held.release, true);
  win?.addEventListener?.('blur', held.clear);
  return held;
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
  const dismiss = document.querySelector('#shortcut-settings form button');
  const list = document.querySelector('#shortcut-settings-list');
  const filter = document.querySelector('#shortcut-filter');
  const scope = document.querySelector('#shortcut-scope');
  const lookup = document.querySelector('#shortcut-lookup');
  const results = document.querySelector('#shortcut-results');
  const path = document.querySelector('#shortcut-settings-path');
  const status = document.querySelector('#shortcut-settings-status');
  const win = document.defaultView;
  let pending = null, revision = '', rows = [], matches = [], term = '', exact = '';
  const draft = installShortcutDraft(document, invoke, {capture, reserved:clipboardChords, onBack:focusAction});
  const input = bindFilterInput(filter, () => {
    if (!dialog.open || draft.active) return;
    exact = '';
    term = filter.value;
    render();
  }, () => { lookup.disabled = list.inert = true; });
  const finder = capture(lookup, chord => {
    filter.value = term = exact = chord;
    scope.value = 'all';
    render();
  }, describe);

  function focusAction(id) {
    const item = matches.find(match => match.row.id === id);
    (item?.button ?? filter).focus();
  }

  let currentButton;
  function tabStop(button) {
    if (currentButton === button) return;
    if (currentButton) currentButton.tabIndex = -1;
    currentButton = button;
    if (button) button.tabIndex = 0;
  }

  // Reuse controls while filtering. A settings reload supplies fresh rows,
  // retiring both the old labels and the handlers tied to their bindings.
  const controls = new WeakMap();
  function resultFor(row) {
    if (controls.has(row)) return controls.get(row);
    const entry = document.createElement('li'), name = document.createElement('span');
    name.textContent = row.label + ' (' + (row.keys.join(', ') || 'Unbound') + ')';
    if (row.changed) {
      const original = document.createElement('small');
      original.textContent = 'Default · ' + (row.defaults.join(', ') || 'Unbound');
      name.append(original);
    }
    const action = document.createElement('code');
    action.textContent = row.id;
    const button = document.createElement('button');
    button.type = 'button';
    button.tabIndex = -1;
    button.textContent = 'Configure';
    button.setAttribute('aria-label', 'Configure ' + row.label);
    button.addEventListener('focus', () => tabStop(button));
    button.addEventListener('click', () => {
      if (dialog.open && !draft.active && !input.composing && matches.some(item => item.button === button)) {
        draft.show(row, rows);
      }
    });
    entry.append(name, action, button);
    const item = {entry, button, row};
    controls.set(row, item);
    return item;
  }

  function render(refresh = false) {
    const focused = matches.find(item => item.button === document.activeElement);
    const selected = refresh && matches.find(item => item.button === currentButton);
    const scroll = list.scrollTop;
    if (refresh) {
      rows = commandPalette.shortcuts({details:true});
      for (const row of rows) {
        row.search = [row.id, row.label, ...row.keys, ...row.chords, ...row.defaults, ...row.defaultChords]
          .join(' ').normalize('NFC').toLowerCase();
      }
    }
    lookup.disabled = list.inert = input.composing;
    const terms = term.normalize('NFC').trim().toLowerCase().split(/\s+/);
    matches = rows.filter(({keys, chords, changed, search}) => {
      if (scope.value === 'bound' && !keys.length || scope.value === 'unbound' && keys.length ||
          scope.value === 'changed' && !changed) return false;
      if (exact) return chords.includes(exact);
      return terms.every(word => search.includes(word));
    }).map(resultFor);
    // A background reload may arrive between Shift+Tab to Find by key and
    // Tab back to Configure. Only a new search should reset the list stop.
    const retained = selected && matches.find(item => item.row.id === selected.row.id);
    tabStop((retained || matches[0])?.button);
    list.replaceChildren(...matches.map(item => item.entry));
    list.scrollTop = refresh ? scroll : 0;
    if (focused) focusAction(focused.row.id);
    if (refresh) draft.refresh(rows);
    describe();
  }

  function describe() {
    const count = matches.length;
    if (finder.active) results.textContent = 'Press a shortcut · Esc to cancel';
    else if (clipboardChords.has(exact)) results.textContent = exact + ' belongs to the terminal clipboard.';
    else if (exact && scope.value === 'all' && !count) results.textContent = 'No action is bound to ' + exact + '.';
    else if (exact && count) results.textContent = 'Exact key match · Edit to search by text.';
    else results.textContent = count ? count + ' of ' + rows.length + ' actions' : 'No matching actions.';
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

  const reverseTab = event => event.key === 'ISOLeftTab' || event.key === 'ISO_Left_Tab';
  const plainTab = event => !event.ctrlKey && !event.altKey && !event.metaKey &&
    (event.code === 'Tab' || event.key === 'Tab' || reverseTab(event));

  // Capture only on the focused, explicitly armed button. GTK may reset
  // repeat before the last modifier and the main key have both gone up.
  function capture(button, accept, describe) {
    let armed = false, held = null;
    function listen(value) {
      if (armed === value) return;
      armed = value;
      button.setAttribute('aria-pressed', String(value));
      if (dialog.open) describe();
    }
    function cancel() {
      held = null;
      listen(false);
    }
    button.addEventListener('click', () => {
      if (!dialog.open || button.disabled || input.composing) return;
      button.focus();
      if (document.activeElement === button) listen(!armed);
    });
    button.addEventListener('blur', cancel);
    button.addEventListener('compositionstart', cancel);
    button.addEventListener('keyup', event => {
      if ((event.code || event.key) === held) held = null;
    });
    button.addEventListener('keydown', event => {
      if (!dialog.open || document.activeElement !== button) return;
      const physical = event.code || event.key;
      if (held === physical && (event.repeat || event.code)) return event.preventDefault();
      if (!armed) return;
      if (event.isComposing || event.keyCode === 229 ||
          event.getModifierState?.('AltGraph') || (event.key === 'Unidentified' && event.code !== 'Tab') ||
          ['Dead', 'Process', 'AltGraph'].includes(event.key)) return cancel();
      if (event.defaultPrevented) {
        // Enter may still be repeating after activating the button.
        if (event.key === 'Enter' && (event.repeat || event.code === activation)) return;
        return cancel();
      }
      if (['Control', 'Meta', 'Alt', 'Shift'].includes(event.key)) return;
      if (plainTab(event)) return cancel();
      event.preventDefault();
      if (event.repeat) return;
      held = physical;
      listen(false);
      if (event.key !== 'Escape') accept(keyboardChord(event));
    });
    return {cancel, get active() { return armed; }};
  }

  scope.addEventListener('change', () => render());
  // Activating Configure may focus Record. Keep one physical Return from
  // both opening an editor and recording a new shortcut on a repeat.
  let activation = '';
  dialog.addEventListener('keyup', event => {
    if (event.code === activation) activation = '';
  });
  function cancelCapture() {
    activation = '';
    finder.cancel();
    draft.cancelRecording();
  }
  win.addEventListener('blur', cancelCapture);
  document.addEventListener('visibilitychange', () => { if (document.hidden) cancelCapture(); });
  dialog.addEventListener('keydown', event => {
    // A native dialog can hand focus back to the PTY before keyup.
    // Track the first press even if the IME consumed it as Process.
    if (event.key === 'Escape' || event.key === 'Enter' ||
        ['Escape', 'Enter', 'NumpadEnter'].includes(event.code)) {
      if (event.repeat) return event.preventDefault();
      commandPalette.holdKey(event);
    }
    if (event.defaultPrevented) return;
    if (event.key === 'Enter' && event.code) {
      if (activation === event.code) return event.preventDefault();
      activation = event.code;
    }
    if (event.isComposing || event.keyCode === 229 || input.composing) return;
    if (plainTab(event)) {
      // Preserve native traversal between controls, wrapping only the edges.
      const last = draft.active ? draft.lastControl : currentButton ?? lookup;
      const reverse = event.shiftKey || reverseTab(event);
      if (event.target === (reverse ? dismiss : last)) {
        event.preventDefault();
        (reverse ? last : dismiss).focus();
      }
      return;
    }
    if (draft.active || event.altKey || event.metaKey || event.shiftKey || finder.active) return;
    const {key, ctrlKey, target} = event;
    // WebKitGTK consumes Escape in an empty search field without sending
    // a cancel event to its dialog. Keep clearing and closing separate.
    if (key === 'Escape' && target === filter && !ctrlKey && !event.getModifierState?.('AltGraph')) {
      event.preventDefault();
      if (!filter.value) return dialog.close();
      filter.value = term = exact = '';
      render();
      return;
    }
    if (ctrlKey && key.toLowerCase() === 'f') {
      event.preventDefault();
      filter.focus();
      filter.select();
      return;
    }
    const index = matches.findIndex(row => row.button === target), last = matches.length - 1;
    if (last < 0 || (index < 0 && target !== filter)) return;
    let next;
    if (ctrlKey ? key.toLowerCase() === 'n' : key === 'ArrowDown') next = Math.min(index + 1, last);
    else if (ctrlKey ? key.toLowerCase() === 'p' : key === 'ArrowUp') next = index < 0 ? last : index - 1;
    else if ((ctrlKey || index >= 0) && (key === 'Home' || key === 'End')) next = key === 'Home' ? 0 : last;
    else if (!ctrlKey && (key === 'PageUp' || key === 'PageDown')) {
      next = index < 0 ? (key === 'PageUp' ? last : 0) :
        pageIndex(matches, index, key === 'PageUp' ? -1 : 1, list.clientHeight, item => item.entry);
    } else if (!ctrlKey && key === 'Enter' && target === filter) {
      event.preventDefault();
      if (!event.repeat) matches[0].button.click();
      return;
    } else return;
    event.preventDefault();
    if (next < 0) return filter.focus();
    const {button, entry} = matches[next];
    button.focus({preventScroll:true});
    (entry.offsetHeight > list.clientHeight ? button : entry).scrollIntoView?.({block:'nearest'});
  }, true);
  function reset() {
    activation = '';
    finder.cancel();
    draft.close(false);
    input.reset();
    tabStop(null);
    rows = matches = [];
    filter.value = term = exact = '';
    scope.value = 'all';
    results.textContent = '';
    list.replaceChildren();
  }
  dialog.addEventListener('cancel', event => {
    if (input.composing) return event.preventDefault();
    if (draft.active) {
      event.preventDefault();
      draft.close();
    }
  });
  dialog.addEventListener('close', () => { if (!dialog.open) reset(); });
  open.addEventListener('click', () => {
    if (dialog.open) return;
    reset();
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
