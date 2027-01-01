// WebKitGTK can clear preedit before the final input event. Filtering the
// intermediate text can drop a selection or act on a stale list. Wait for
// key release, with a fallback when focus moves and no more events arrive.
export function bindFilterInput(field, onInput, onStart) {
  let composing = false, implicit = false, timer = null;

  function reset() {
    clearTimeout(timer);
    timer = null;
    composing = false;
    implicit = false;
  }
  function begin(inferred = false) {
    clearTimeout(timer);
    timer = null;
    implicit = inferred;
    if (composing) return;
    composing = true;
    onStart?.();
  }
  function finish() {
    if (!composing) return;
    reset();
    return onInput();
  }
  function defer() {
    if (!composing || timer !== null) return;
    timer = setTimeout(finish, 180);
  }
  // Native search controls can clear the whole field on the same Escape
  // that dismisses an IME candidate, even just after an empty GTK end.
  if (field.type === 'search') field.addEventListener('keydown', event => {
    if (composing && event.key === 'Escape') event.preventDefault();
  });
  field.addEventListener('compositionstart', () => begin());
  field.addEventListener('input', event => {
    if (event?.isComposing) {
      // A final insert after an empty end can still be marked as composing.
      // Only a new compositionstart should cancel a pending fallback.
      if (!composing) begin(true);
    } else if (!composing) return onInput();
    // Some input methods deliver just a pair of input events. Only the
    // implicit sequence can finish here. GTK may still send a second end.
    else if (implicit && timer === null) return finish();
  });
  field.addEventListener('compositionend', event => event?.data === '' ? defer() : finish());
  field.addEventListener('blur', defer);
  field.addEventListener('keyup', event => {
    if (timer !== null && !event.isComposing) return finish();
  });
  return {reset, get composing() { return composing; }, get implicit() { return implicit; }};
}

// A matching letter elsewhere in the draft does not confirm the edit.
// Input-only sequences have no original selection to compare against.
export function compositionVisible(field, {before, start, end, data}, commit) {
  if (!commit) return field.value === before;
  if (before !== undefined && Number.isInteger(start)) {
    return field.value === before.slice(0, start) + commit + before.slice(end);
  }
  return (data ?? field.value) === commit;
}

// Saving requires a confirmed edit. The filter's blur and timer fallback can
// run while GTK still displays phonetic input in the original selection.
export function bindEditorInput(field, onInput, onStart, onUnconfirmed) {
  let draft = null;
  field.addEventListener('compositionstart', () => {
    draft = {before:field.value, start:field.selectionStart, end:field.selectionEnd};
  });
  field.addEventListener('input', event => {
    if (event?.isComposing || draft && event?.inputType === 'insertCompositionText') {
      draft ??= {};
      draft.data = event.data;
      if (!draft.waiting || (draft.commit && !compositionVisible(field, draft, draft.commit))) draft.value = field.value;
    } else if (draft) {
      // Some input methods omit compositionend entirely.
      if (event?.inputType === 'insertFromComposition' ||
          !draft.waiting && draft.value !== undefined && field.value !== draft.value) {
        draft = null;
        input.reset();
      } else if (!draft.waiting) draft.value = field.value;
    }
  });
  field.addEventListener('compositionend', event => {
    if (!draft) return;
    if (field.value === draft.before || compositionVisible(field, draft, event?.data)) {
      draft = null;
      if (!input.composing) onInput();
    } else {
      draft.value = field.value;
      draft.waiting = true;
      draft.commit = event?.data;
    }
  });
  const input = bindFilterInput(field, () => {
    if (draft && field.value === draft.value && field.value !== draft.before) {
      onUnconfirmed();
      return;
    }
    draft = null;
    onInput();
  }, onStart);
  return {
    get active() { return input.composing; },
    get composing() { return !!draft || input.composing; },
    reset() { draft = null; input.reset(); },
  };
}
