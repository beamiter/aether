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
