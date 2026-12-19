// Drafts live only for the authorized workspace lease. The null key is the
// unsent new conversation. No image bytes or paths go to persistent storage.
export function installCodexDrafts(document, get, showFile) {
  const input = get('input'), images = get('images'), add = get('image-add');
  const form = get('image-form'), path = get('image-path'), open = get('image-open');
  const drafts = new Map();
  let current, preview = null, ready = false, pending = null;

  function controls(enabled = ready) {
    ready = enabled;
    open.disabled = path.disabled = get('image-preview').disabled = !ready;
    const duplicate = preview && current?.images.some(i => i.path === preview.path || i.digest === preview.digest);
    const full = current?.images.length >= 8;
    add.hidden = !preview;
    add.disabled = !ready || !preview || duplicate || full;
    const label = duplicate ? 'Image already attached' : full ? '8 images attached' : 'Add image to draft';
    if (add.textContent !== label) add.textContent = label;
    for (const item of images.children) item.children[0].disabled = !ready;
  }
  function renderImages() {
    images.replaceChildren();
    images.hidden = !current.images.length;
    for (const image of current.images) {
      const item = document.createElement('li'), remove = document.createElement('button');
      remove.type = 'button';
      remove.title = image.path;
      remove.textContent = image.path + ' ×';
      remove.setAttribute('aria-label', 'Remove ' + image.path);
      remove.addEventListener('click', () => {
        if (!ready || !current.images.includes(image)) return;
        current.images = current.images.filter(i => i !== image);
        renderImages();
        input.focus();
      });
      item.append(remove);
      images.append(item);
    }
    controls();
  }
  function imagePath(visible) {
    form.hidden = !visible;
    open.setAttribute('aria-expanded', String(visible));
    if (visible) path.focus();
    else path.value = '';
  }
  function switchTo(thread, clear = false) {
    if (clear) { drafts.clear(); pending = null; }
    else if (current) {
      current.text = input.value;
      if (current.text || current.images.length) drafts.set(current.thread, current);
    }
    current = drafts.get(thread) ?? {thread, text:'', images:[]};
    drafts.delete(thread);
    input.value = current.text;
    preview = null;
    imagePath(false);
    renderImages();
  }
  function capture(snapshot) {
    const {thread, images} = current;
    const text = input.value;
    const previous = new Set(snapshot.entries.filter(entry => entry.kind === 'user').map(entry => entry.id));
    return {
      action: images.length ? 'sendimages' : 'send',
      payload: images.length ? {text, thread, images} : thread ? {text, thread} : {text},
      sent() {
        // A new thread can acquire its ID before the action response arrives.
        // Never clear a different conversation just because its text matches.
        if (current.thread !== thread) {
          const prior = drafts.get(thread);
          if (prior?.text === text && prior.images === images) drafts.delete(thread);
        } else if (input.value === text && current.images === images) {
          input.value = current.text = '';
          current.images = [];
          renderImages();
        }
        pending = {text, images, thread, previous, revision:snapshot.revision};
      },
    };
  }
  function reconcile(snapshot) {
    if (!pending || snapshot.revision <= pending.revision) return;
    // Acknowledging the IPC queue is not a successful turn/start. Only an
    // actual user item is a receipt. ID zero is the server's temporary echo.
    if (pending.thread === null) pending.thread = current.thread;
    if (current.thread !== pending.thread ||
        snapshot.entries.some(entry => entry.kind === 'user' && entry.id > 0 && !pending.previous.has(entry.id))) {
      pending = null;
      return;
    }
    if (snapshot.running || (!snapshot.ready && !snapshot.error)) return;
    // Interrupting thread/start can return to idle without an error or a
    // committed user item. That message is still an editable draft.
    input.value = pending.text;
    current.images = pending.images;
    renderImages();
    pending = null;
  }
  function setPreview(file) {
    preview = /\.(?:png|jpe?g|webp|gif)$/i.test(file?.path) && /^[0-9a-f]{64}$/.test(file.digest)
      ? {path:file.path, digest:file.digest} : null;
    controls();
  }
  open.addEventListener('click', () => { if (ready) imagePath(form.hidden); });
  get('image-cancel').addEventListener('click', () => { imagePath(false); open.focus(); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (ready && !form.hidden && path.value.trim()) void showFile(path.value);
  });
  add.addEventListener('click', () => {
    if (!preview || add.disabled || !ready) return;
    current.images = [...current.images, preview];
    imagePath(false);
    renderImages();
    input.focus();
  });
  return {controls, switchTo, capture, setPreview, reconcile,
    get awaitingTurn() { return !!pending; },
    get activeDraft() { return !!(input.value || current?.images.length); },
    get unsent() { return !!(input.value || current?.images.length || drafts.size || pending); }};
}
