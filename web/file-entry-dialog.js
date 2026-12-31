import {bindFilterInput} from './filter-input.js';

export function bindEntryName(field, buttons, refresh) {
  const input = bindFilterInput(field, refresh, refresh);
  // Pressing a disabled button can blur the field and end composition.
  // Don't let that same press activate the newly enabled confirmation.
  for (const button of buttons) button.addEventListener('pointerdown', event => {
    if (input.composing) event.preventDefault();
  });
  return input;
}

// The same physical Enter that opened a modal can repeat on the focused
// field, or activate the toolbar again after the modal closes.
export function installFileDialogControls(el, kind, held) {
  const opener = el(kind), dialog = el(kind + '-dialog');
  const first = el(kind === 'delete' ? 'delete-description' : 'rename-name');
  const cancel = el(kind + '-cancel');
  const protect = event => {
    if (event.defaultPrevented) return;
    if (event.isComposing || event.keyCode === 229 || event.key === 'Process') {
      held.holdComposition(event);
      return;
    }
    if (dialog.open && event.key === 'F5') {
      event.preventDefault();
      held.hold(event);
      return;
    }
    if (event.key === 'Enter' || event.key === 'Escape' ||
        (event.key === ' ' && event.target !== first)) {
      if (event.repeat) event.preventDefault();
      else held.hold(event);
      return;
    }
    if (!dialog.open || event.altKey || event.ctrlKey || event.metaKey) return;
    const back = event.key === 'ISOLeftTab' || event.key === 'ISO_Left_Tab';
    if (!back && event.key !== 'Tab' && event.code !== 'Tab') return;
    const reverse = event.shiftKey || back;
    if (event.target === (reverse ? first : cancel)) {
      event.preventDefault();
      (reverse ? cancel : first).focus();
    }
  };
  opener.addEventListener('keydown', protect);
  dialog.addEventListener('keydown', protect);
}

// Match valid_name in the SSH file bridge. Leading and trailing spaces
// are part of the name, and the length limit is in UTF-8 bytes.
export function entryNameIssue(name) {
  if (!name) return 'Enter a new name.';
  if (name.length > 255 || new TextEncoder().encode(name).length > 255)
    return 'Choose a name of at most 255 UTF-8 bytes.';
  if (name === '.' || name === '..' || name.includes('/') || /\p{Cc}/u.test(name))
    return 'Choose a single name without slashes or control characters.';
  return '';
}
