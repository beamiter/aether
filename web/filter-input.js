// WebKitGTK can clear preedit before the final input event. Filtering the
// intermediate text can drop a selection or act on a stale list. Wait for
// key release, with a fallback when focus moves and no more events arrive.
export function bindFilterInput(field, onInput, onStart) {
  let composing = false, timer = null;

  function reset() {
    clearTimeout(timer);
    timer = null;
    composing = false;
  }
  function begin() {
    clearTimeout(timer);
    timer = null;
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
  field.addEventListener('compositionstart', begin);
  field.addEventListener('input', event => {
    if (event?.isComposing) {
      // A final insert after an empty end can still be marked as composing.
      // Only a new compositionstart should cancel a pending fallback.
      if (!composing) begin();
    } else if (!composing) return onInput();
  });
  field.addEventListener('compositionend', event => event?.data === '' ? defer() : finish());
  field.addEventListener('blur', defer);
  field.addEventListener('keyup', event => {
    if (timer !== null && !event.isComposing) return finish();
  });
  return {reset, get composing() { return composing; }};
}
