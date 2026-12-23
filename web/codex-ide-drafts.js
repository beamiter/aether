// Drafts live only for the authorized workspace lease. The null key is the
// unsent new conversation. No image bytes or paths go to persistent storage.
export function installCodexDrafts(document, get, showFile) {
  const input = get('input'), images = get('images'), add = get('image-add');
  const warning = get('draft-warning'), swap = get('draft-swap');
  const form = get('image-form'), path = get('image-path'), open = get('image-open');
  const drafts = new Map(), steer = get('steer');
  let steering = null, steerAllowed = false;
  let current, preview = null, ready = false, pending = null, composing = false;
  let draftEpoch = 0, pasting = false;
  let generation = 0, recovery = null, recoveryIndex = 0;
  const hasContent = draft => !!(draft?.text || draft?.images.length);
  const hasDraft = thread => {
    const state = drafts.get(thread);
    return !!(state?.saved.length || hasContent(state?.draft));
  };
  const fits = text => text.length <= 16384 || new TextEncoder().encode(text).length <= 65536;

  function steerControls(enabled = steerAllowed) {
    steerAllowed = enabled;
    const attached = !!current?.images.length;
    const disabled = !enabled || !ready || !!pending || !!steering || composing || pasting || attached ||
      !input.value.trim();
    if (steer.disabled !== disabled) steer.disabled = disabled;
    const title = attached ? 'Remove attachments before steering this turn' :
      'Send this text to the current turn';
    if (steer.title !== title) steer.title = title;
  }
  function controls(enabled = ready) {
    ready = enabled;
    steerControls();
    open.disabled = path.disabled = get('image-preview').disabled = !ready;
    const duplicate = preview && current?.images.some(i => i.path === preview.path || i.digest === preview.digest);
    const full = current?.images.length >= 8;
    add.hidden = !preview;
    add.disabled = !ready || !preview || duplicate || full;
    const label = duplicate ? 'Image already attached' : full ? '8 images attached' : 'Add image to draft';
    if (add.textContent !== label) add.textContent = label;
    for (const item of images.children) item.children[0].disabled = !ready;
    const saved = current?.saved.length ?? 0;
    if (recovery) {
      swap.hidden = swap.disabled = recovery.length < 2;
      swap.textContent = 'Next draft';
      return;
    }
    swap.hidden = !saved;
    swap.disabled = !saved || !ready || composing;
    if (saved) {
      const label = input.value || current.images.length ? 'Switch drafts' : 'Restore draft';
      const title = saved > 1 ? `${label} (${saved})` : label;
      if (swap.textContent !== title) swap.textContent = title;
    }
  }
  function renderImages() {
    generation++;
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
  function read() {
    return {text:input.value, images:current.images, start:input.selectionStart, end:input.selectionEnd,
      top:input.scrollTop, unconfirmed:current.unconfirmed};
  }
  function write(draft) {
    draftEpoch++;
    pasting = false;
    current.unconfirmed = !!draft?.unconfirmed;
    warning.textContent = current.unconfirmed ? 'Unconfirmed. Check the conversation before resending.' : '';
    current.images = draft?.images ?? [];
    input.value = draft?.text ?? '';
    if (draft) {
      input.setSelectionRange(draft.start ?? draft.text.length, draft.end ?? draft.text.length);
      input.scrollTop = draft.top;
    }
    renderImages();
  }
  function switchTo(thread, clear = false) {
    steering = null;
    if (clear) { drafts.clear(); pending = recovery = null; }
    else if (pending && pending.owner === current && current.thread === null &&
             thread !== null && !drafts.has(thread)) {
      // thread/start assigns an ID to the conversation being composed in.
      // Do not touch the live editor, its IME preedit or its new images.
      current.thread = thread;
      return;
    } else if (current) {
      current.draft = read();
      if (hasContent(current.draft) || current.saved.length) drafts.set(current.thread, current);
    }
    current = drafts.get(thread) ?? {thread, saved:[]};
    drafts.delete(thread);
    composing = false;
    preview = null;
    imagePath(false);
    write(current.draft);
    current.draft = null;
  }
  function appendMessage(text, quote, {once = false} = {}) {
    if (!ready || !current || input.disabled || input.readOnly || composing || !text.trim()) return;
    const body = text.replace(/\r\n?/g, '\n');
    const addition = quote ? '> ' + body.replaceAll('\n', '\n> ') + '\n\n' : body;
    const before = input.value;
    // A review can already be in the middle of a longer draft. Match only
    // complete paragraphs, never a shorter list at the start of another.
    if (once && ('\n\n' + before + '\n\n').includes('\n\n' + addition + '\n\n')) {
      if (!current.unconfirmed) warning.textContent = 'This review is already in your draft.';
      return;
    }
    const gap = !before || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
    const next = before + gap + addition;
    // Match check_message in the native bridge. maxlength counts UTF-16 units.
    if (!fits(next)) {
      warning.textContent = 'This would exceed 64 KiB. Your draft is unchanged.';
      return;
    }
    current.unconfirmed = false;
    warning.textContent = '';
    generation++;
    input.value = next;
    input.focus();
    input.setSelectionRange(next.length, next.length);
    input.scrollTop = input.scrollHeight;
    controls();
    return true;
  }
  function appendCode(code, language) {
    if (!code.trim()) return;
    const tag = /^[a-z0-9][a-z0-9_.+#-]{0,23}$/i.test(language) ? language : '';
    // Code can be Markdown itself. Never let a nested fence end the quote.
    let length = 3;
    for (const [run] of code.matchAll(/`{3,}/g)) length = Math.max(length, run.length + 1);
    const fence = '`'.repeat(length);
    appendMessage(fence + tag + '\n' + code + '\n' + fence + '\n\n', false);
  }
  function captureSteer(snapshot) {
    steerControls();
    if (steer.disabled || !current || current.thread !== snapshot.thread_id) return;
    const text = input.value;
    if (!fits(text)) {
      warning.textContent = 'This message exceeds 64 KiB. Shorten it before sending.';
      return;
    }
    // Keep the live editor in place until the *server* accepts this token.
    // A queue acknowledgement or unrelated user message is not a receipt.
    const token = snapshot.steer_token;
    const request = {generation, text, token, revision:snapshot.revision};
    steering = request;
    return {
      payload:{thread:current.thread, token, text},
      finish(queued) {
        if (!queued && steering === request) cancelSteer();
      },
    };
  }
  function cancelSteer() {
    if (steering?.generation === generation) {
      warning.textContent = 'Instruction unconfirmed. Check the conversation before resending.';
    }
    steering = null;
  }
  function capture(snapshot) {
    if (!ready || !current || composing || pending || pasting || (!input.value.trim() && !current.images.some(i => i.paste))) return;
    const draft = read(), {thread} = current, {text, images} = draft;
    if (!fits(text)) {
      warning.textContent = 'This message exceeds 64 KiB. Shorten it before sending.';
      return;
    }
    const previous = new Set(snapshot.entries.filter(entry => entry.kind === 'user').map(entry => entry.id));
    const submission = {owner:current, draft, previous, revision:snapshot.revision, admitted:false};
    pending = submission;
    // Transfer ownership synchronously. A slow image check or IPC response
    // must not erase the next message, even when both texts are identical.
    write(null);
    return {
      action: images.length ? 'sendimages' : 'send',
      payload: images.length ? {text, thread, images:images.map(i => i.paste ? {paste:i.paste} : i)} : thread ? {text, thread} : {text},
      finish(accepted, latest) {
        if (pending !== submission) return;
        if (!accepted) { recover(); return; }
        submission.admitted = true;
        reconcile(latest);
      },
    };
  }
  function recover() {
    const {owner, draft} = pending;
    pending = null;
    draft.unconfirmed = true;
    if (owner !== current) {
      owner.saved.unshift(draft);
      drafts.set(owner.thread, owner);
    } else if (!composing && !input.value && !current.images.length) {
      write(draft);
    } else {
      current.saved.unshift(draft);
      warning.textContent = 'Message unconfirmed. Drafts kept.';
      controls();
    }
  }
  function reconcile(snapshot) {
    if (steering && snapshot.revision > steering.revision) {
      if (snapshot.steer_accepted === steering.token) {
        const untouched = steering.generation === generation && input.value === steering.text &&
          !composing && !pasting && !current.images.length;
        steering = null;
        if (untouched) write(null);
      } else if (!snapshot.running || (snapshot.steer_token && snapshot.steer_token !== steering.token) ||
                 (!snapshot.steer_token && snapshot.error)) {
        cancelSteer();
      }
    }
    if (!pending || snapshot.revision <= pending.revision) return;
    // Acknowledging the IPC queue is not a successful turn/start. Only an
    // actual user item is a receipt. ID zero is the server's temporary echo.
    if (pending.owner !== current) {
      if (pending.admitted) recover();
      return;
    }
    if (snapshot.entries.some(entry => entry.kind === 'user' && entry.id > 0 && !pending.previous.has(entry.id))) {
      pending = null;
      return;
    }
    if (!pending.admitted || snapshot.running || (!snapshot.ready && !snapshot.error)) return;
    // Interrupting thread/start can return to idle without an error or a
    // committed user item. That message is still an editable draft.
    recover();
  }
  function showRecovery(index) {
    recoveryIndex = index;
    const {draft, title} = recovery[index];
    write(draft);
    warning.textContent = 'Read only · ' + (index + 1) + ' / ' + recovery.length + ' · ' + title;
  }
  function retire(threads) {
    // A changed workspace invalidates every RPC. Keep *all* in-memory drafts
    // available for manual copying, including an unacknowledged submission.
    ready = false;
    steering = null;
    if (pending) recover();
    composing = false;
    recovery = [];
    for (const owner of [current, ...drafts.values()]) {
      const thread = threads.find(thread => thread.id === owner.thread);
      const title = (thread?.title || owner.thread || 'New conversation').slice(0, 60);
      const active = owner === current ? read() : owner.draft;
      for (const draft of [active, ...owner.saved]) {
        if (hasContent(draft)) recovery.push({draft, title});
      }
    }
    if (recovery.length) showRecovery(0);
    else controls();
  }
  function setPreview(file) {
    preview = /\.(?:png|jpe?g|webp|gif)$/i.test(file?.path) && /^[0-9a-f]{64}$/.test(file.digest)
      ? {path:file.path, digest:file.digest} : null;
    controls();
  }
  input.addEventListener('paste', async event => {
    if (!ready || !current || composing) return;
    const clipboard = event.clipboardData;
    const offered = clipboard?.files?.length ? Array.from(clipboard.files) :
      Array.from(clipboard?.items ?? []).filter(item => item.kind === 'file').map(item => item.getAsFile());
    const files = offered.filter(file => file && ['image/png','image/jpeg','image/webp','image/gif'].includes(file.type));
    if (!files.length) return; // Leave native text paste and undo intact.
    event.preventDefault();
    if (pasting) return;
    const owner = current, epoch = draftEpoch;
    const bytes = list => list.reduce((sum, item) => sum + (item.size || 0), 0);
    const tooLarge = () => owner.images.length + files.length > 8 ||
      bytes(owner.images) + bytes(files) > 8 * 1024 * 1024;
    pasting = true;
    steerControls();
    try {
      if (tooLarge()) throw Error('Limit of 8 images and 8 MiB of pasted data per message.');
      const added = await Promise.all(files.map(async file => {
        const paste = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result);
          reader.onerror = reader.onabort = () => reject(Error('Could not read clipboard image.'));
          reader.readAsDataURL(file);
        });
        return {paste, size:file.size, path:'Clipboard · ' + file.type.slice(6).toUpperCase() +
          ' · ' + Math.ceil(file.size / 1024) + ' KiB'};
      }));
      if (owner !== current || epoch !== draftEpoch || !ready) return;
      if (tooLarge()) throw Error('Attachment limit reached.');
      for (const item of added) {
        if (!owner.images.some(i => i.paste === item.paste)) owner.images.push(item);
      }
      renderImages();
    } catch (error) {
      if (owner === current && epoch === draftEpoch) warning.textContent = error.message;
    } finally {
      if (epoch === draftEpoch) {
        pasting = false;
        steerControls();
      }
    }
  });
  input.addEventListener('compositionstart', () => { composing = true; controls(); });
  input.addEventListener('compositionend', () => { composing = false; controls(); });
  input.addEventListener('input', () => {
    generation++;
    if (current) current.unconfirmed = false;
    warning.textContent = fits(input.value) ? '' : 'This message exceeds 64 KiB. Shorten it before sending.';
    if (current?.saved.length) controls();
    else steerControls();
  });
  swap.addEventListener('click', () => {
    if (recovery && !swap.disabled) {
      showRecovery((recoveryIndex + 1) % recovery.length);
      input.focus();
      return;
    }
    if (swap.disabled || !ready || !current?.saved.length || composing) return;
    const active = read(), next = current.saved.shift();
    if (hasContent(active)) current.saved.push(active);
    write(next);
    input.focus();
  });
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
  return {controls, switchTo, appendMessage, appendCode, capture, setPreview, reconcile, hasDraft, retire,
    steerControls, captureSteer, cancelSteer,
    get steering() { return !!steering; },
    get composing() { return composing; },
    get generation() { return generation; },
    get editable() { return ready; },
    get awaitingTurn() { return !!pending; },
    get activeDraft() { return !!(input.value || current?.images.length || current?.saved.length); },
    get unsent() { return !!(this.activeDraft || drafts.size || pending); }};
}
