// The sidebar can request an existing view. Only its controller can acquire a
// lease, save a draft or send input. Never infer identity from display text.
const documents = new WeakMap();

export function registerWorkspaceView(document, kind, controller) {
  let views = documents.get(document);
  if (!views) documents.set(document, views = new Map());
  views.set(kind, controller);
}

export function workspaceView(document, kind) {
  return documents.get(document)?.get(kind);
}

export function notifyWorkspaceChange(document) {
  document.dispatchEvent?.(new Event('aether-workspace-catalog-changed'));
}

export function installSendShortcut(editor, button) {
  editor.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !event.ctrlKey || event.shiftKey || event.altKey || event.metaKey ||
        event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.getModifierState?.('AltGraph')) return;
    event.preventDefault();
    // Go through the ordinary form submission and all existing consent gates.
    if (!event.repeat && !button.disabled) button.click();
  });
}
