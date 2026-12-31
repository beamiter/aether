// The shared keybindings parser accepts named keys, F1–F24 and individual
// printable characters. A captured DOM key such as "CapsLock" is not a chord.
const supported = /^(?:ctrl\+)?(?:shift\+)?(?:alt\+)?(?:super\+)?(?:tab|escape|return|space|backspace|backslash|delete|home|end|insert|pageup|pagedown|up|down|left|right|f(?:[1-9]|1\d|2[0-4])|[^\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\s])$/u;

// The preview is deliberately separate from the live bindings. Only the
// existing settings reader can apply changes after the user saves the file.
export function installShortcutDraft(document, invoke, {capture, reserved, onBack}) {
  const get = id => document.querySelector('#shortcut-' + id);
  const editor = get('editor'), browser = get('browser'), key = get('key');
  const unbind = get('unbind'), record = get('record'), preview = get('preview');
  const conflict = get('conflict'), copy = get('copy'), feedback = get('feedback');
  let row = null, rows = [], chord = '', ticket = 0, copying = false;
  const recording = capture(record, value => {
    chord = value;
    unbind.checked = false;
    render();
  }, describe);
  editor.hidden = true;

  function describe() {
    ++ticket;
    copying = false;
    copy.removeAttribute('aria-busy');
    feedback.textContent = '';
    preview.textContent = '';
    copy.disabled = unbind.disabled = true;
    conflict.dataset.warning = 'false';
    if (!row) return;
    const owner = rows.find(item => item.chords.includes(chord));
    let warning = false;
    if (recording.active) {
      conflict.textContent = 'Press a shortcut · Esc to cancel';
    } else if (chord === null) {
      conflict.textContent = 'The binding changed. Select or record a key again.';
      warning = true;
    } else if (!chord) {
      conflict.textContent = 'Record a shortcut to preview your entry.';
    } else if (reserved.has(chord)) {
      conflict.textContent = 'This key belongs to the terminal clipboard.';
      warning = true;
    } else if (!supported.test(chord)) {
      conflict.textContent = 'This key is not supported in the configuration file.';
      warning = true;
    } else {
      unbind.disabled = owner !== row;
      if (unbind.disabled) unbind.checked = false;
      if (owner && owner !== row) {
        conflict.textContent = 'Already used by ' + owner.label + '. This entry would replace that binding.';
        warning = true;
      } else if (owner) {
        conflict.textContent = unbind.checked ? 'This entry would remove the binding.' : 'This shortcut is already active for this action.';
      } else {
        conflict.textContent = 'No current Aether binding for this key.';
      }
      if (!unbind.checked && owner !== row && /^(?:shift\+)?(?:.|return|space|backslash|backspace|tab)$/u.test(chord)) {
        conflict.textContent += ' This key may intercept typing in the terminal.';
        warning = true;
      }
      // Both strings come from validated key names and palette action IDs.
      preview.textContent = JSON.stringify(chord) + ' = ' + JSON.stringify(unbind.checked ? 'none' : row.id);
      copy.disabled = !invoke;
    }
    conflict.dataset.warning = String(warning);
  }

  function render() {
    get('action').textContent = row.label;
    get('bindings').textContent = 'Active · ' + (row.keys.join(', ') || 'Unbound') +
      '   /   Default · ' + (row.defaults.join(', ') || 'Unbound');
    const choices = new Map();
    row.chords.forEach((value, i) => choices.set(value, row.keys[i]));
    row.defaultChords.forEach((value, i) => {
      if (!choices.has(value)) choices.set(value, row.defaults[i] + ' · Default');
    });
    if (chord && !choices.has(chord)) {
      choices.set(chord, supported.test(chord) ? chord + ' · Preview' : 'Unsupported key');
    }
    key.disabled = !choices.size;
    if (!chord) choices.set('', choices.size ? 'Choose a shortcut' : 'No shortcut');
    key.replaceChildren(...Array.from(choices, ([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.disabled = !value;
      option.textContent = label;
      return option;
    }));
    key.value = chord ?? '';
    describe();
  }

  function show(action, all) {
    rows = all;
    row = action;
    chord = row.chords[0] ?? row.defaultChords[0] ?? '';
    unbind.checked = false;
    browser.hidden = true;
    editor.hidden = false;
    render();
    editor.scrollTop = 0;
    (chord ? key : record).focus();
  }
  function refresh(all) {
    if (!row) return;
    const action = all.find(item => item.id === row.id);
    if (!action) return close();
    // A disappearing binding must never silently reverse an unbind draft.
    if (unbind.checked && !action.chords.includes(chord)) {
      chord = null;
      unbind.checked = false;
    }
    rows = all;
    row = action;
    const focused = document.activeElement;
    render();
    // A live edit can disable the focused Unbind, Copy or key selector.
    // Keep keyboard input in the draft, on an available way to recover.
    if ([unbind, copy, key].includes(focused) && focused.disabled) (key.disabled ? record : key).focus();
  }
  function close(restore = true) {
    const id = row?.id;
    row = null;
    rows = [];
    chord = '';
    recording.cancel();
    editor.hidden = true;
    browser.hidden = false;
    unbind.checked = false;
    key.replaceChildren();
    get('action').textContent = get('bindings').textContent = conflict.textContent = '';
    describe();
    if (restore && id) onBack(id);
  }
  get('back').addEventListener('click', () => close());
  key.addEventListener('change', () => {
    if (!row) return;
    chord = key.value;
    unbind.checked = false;
    describe();
  });
  unbind.addEventListener('change', describe);
  copy.addEventListener('click', async () => {
    if (!row || copying || copy.disabled || !get('settings').open) return;
    const current = ++ticket;
    copying = true;
    copy.setAttribute('aria-busy', 'true');
    feedback.textContent = 'Copying…';
    try {
      await invoke('copy_terminal_text', {text:preview.textContent});
      if (current === ticket) feedback.textContent = 'Entry copied.';
    } catch {
      if (current === ticket) feedback.textContent = 'Copy failed. Select the entry to copy it manually.';
    } finally {
      if (current === ticket) {
        copying = false;
        copy.removeAttribute('aria-busy');
      }
    }
  });
  return {show, refresh, close, cancelRecording:recording.cancel,
    get active() { return !!row; },
    get lastControl() { return !copy.disabled ? copy : !unbind.disabled ? unbind : record; },
  };
}
