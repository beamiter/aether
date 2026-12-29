import {copyText, setLabel} from './codex-ide-render.js';
import {PAGE} from './codex-ide-results.js';
import {installExcerptChoices, partAt, samePart} from './codex-ide-excerpt-choices.js';

const MAX_RESULTS = 100, MAX_BYTES = 64 * 1024;

export function installResultCopy(document, get, source) {
  const query = get('find'), toggle = get('find-copy'), dialog = get('excerpts');
  const preview = get('excerpts-preview'), summary = get('excerpts-summary'), status = get('excerpts-status');
  const current = get('excerpts-current'), page = get('excerpts-page'), all = get('excerpts-all');
  const refresh = get('excerpts-refresh'), copy = get('excerpts-copy');
  const choose = get('excerpts-choose'), scopes = [current, page, all, choose];
  const choices = installExcerptChoices(document, get, source, {
    limit:MAX_RESULTS, change:updatePreview, warn:text => feedback(text, true),
  });
  let chosenTop = 0;
  let mode = current, snapshot = null, pressed = null, revision = 0, copying = false;

  function range({hits, message}) {
    if (mode === all) return [0, hits.length];
    if (mode === current) return [message, message + 1];
    const start = Math.floor(message / PAGE) * PAGE;
    return [start, Math.min(hits.length, start + PAGE)];
  }
  function feedback(text, warning = false) {
    setLabel(status, text);
    status.dataset.warning = String(warning);
  }
  function resetPreview() {
    revision++;
    snapshot = null;
    preview.value = '';
    preview.rows = 4;
    copy.disabled = true;
    copying = false;
    copy.setAttribute('aria-disabled', 'true');
    refresh.hidden = true;
    setLabel(summary, '');
    feedback('');
  }
  function render(button) {
    if (!dialog.open || toggle.disabled) return;
    if (mode === choose && snapshot) {
      if (button === choose) return;
      chosenTop = snapshot.parts.length ? preview.scrollTop : 0;
      choices.pause();
    }
    mode = button;
    for (const option of scopes) option.setAttribute('aria-pressed', String(mode === option));
    const data = source();
    if (mode === choose) {
      updatePreview(choices.open(data));
      preview.scrollTop = chosenTop;
      return;
    }
    const [start, end] = range(data);
    if (end - start > MAX_RESULTS) {
      resetPreview();
      snapshot = {overflow:end - start};
      setLabel(summary, 'Over 100 results. Choose messages or narrow your search.');
      return;
    }
    updatePreview(Array.from({length:end - start}, (_, i) => partAt(data, start + i)));
  }
  function updatePreview(parts) {
    resetPreview();
    snapshot = {parts};
    const lines = parts.filter(part => part.title).map(part => part.title + '\n> ' + part.body.join(''));
    if (!lines.length) {
      setLabel(summary, mode === choose ? '0 selected · Check up to 100 messages across pages.' :
        'Only confirmed messages can be copied.');
      return;
    }
    const text = lines.join('\n\n');
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > MAX_BYTES) {
      setLabel(summary, lines.length + ' excerpts · Over 64 KiB. Choose fewer results.');
      return;
    }
    const omitted = parts.length - lines.length;
    const count = mode === choose ? ' selected' : lines.length === 1 ? ' excerpt' : ' excerpts';
    setLabel(summary, lines.length + count +
      ' · ' + bytes + ' bytes' + (omitted ? ' · ' + omitted + ' unconfirmed omitted' : ''));
    preview.rows = Math.max(4, Math.min(18, lines.length * 3));
    preview.value = snapshot.text = text;
    preview.scrollTop = 0;
    copy.disabled = false;
    copy.setAttribute('aria-disabled', 'false');
  }
  // Verify both the displayed preview and any retained manual choices.
  // A stable snapshot never re-reads transcript text.
  function unchanged() {
    const data = source();
    if (!choices.unchanged(data)) return false;
    if (mode !== choose) {
      const [start, end] = range(data);
      if (snapshot.overflow) return snapshot.overflow === end - start;
      if (snapshot.parts[0]?.at !== start || snapshot.parts.length !== end - start) return false;
    }
    return snapshot.parts.every(part => samePart(data, part));
  }
  function clear() {
    chosenTop = 0;
    choices.close();
    resetPreview();
  }
  function invalidate() {
    const refocus = document.activeElement === copy || document.activeElement === preview ||
      get('excerpts-choices').contains?.(document.activeElement);
    clear();
    setLabel(summary, 'Results changed. Refresh and review before copying.');
    refresh.hidden = false;
    if (refocus) refresh.focus({preventScroll:true});
  }
  function open() {
    if (toggle.disabled || get('panel').hidden || dialog.open || get('match-dialog').open ||
        get('review').open || get('discard').open) return;
    choices.close();
    dialog.showModal();
    render(current);
    current.focus({preventScroll:true});
  }
  function close(restore = true) {
    if (!dialog.open) return;
    dialog.close();
    clear();
    if (restore) query.focus({preventScroll:true});
  }
  function keydown(event) {
    if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!event.repeat) close();
    } else if (event.key === 'F3' || (event.repeat && event.key === 'Enter') ||
        ((event.ctrlKey || event.metaKey) && ['f','g'].includes(event.key.toLowerCase()))) {
      event.preventDefault();
    }
  }
  toggle.addEventListener('click', open);
  for (const button of scopes) button.addEventListener('click', () => {
    render(button);
    if (dialog.open && button !== choose) button.focus({preventScroll:true});
  });
  refresh.addEventListener('click', () => {
    if (refresh.hidden) return;
    render(mode);
    if (mode !== choose) mode.focus({preventScroll:true});
  });
  get('excerpts-cancel').addEventListener('click', () => close());
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  copy.addEventListener('pointerdown', () => { pressed = revision; });
  copy.addEventListener('pointercancel', () => { pressed = null; });
  copy.addEventListener('keydown', event => {
    if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) pressed = revision;
  });
  copy.addEventListener('click', async event => {
    const armed = pressed;
    pressed = null;
    if (armed === null ? event?.detail > 0 : armed !== revision) return;
    if (!dialog.open || get('panel').hidden || toggle.disabled || copy.disabled || copying || !snapshot?.text) return;
    if (!unchanged() || preview.value !== snapshot.text) { invalidate(); return; }
    const ticket = revision;
    copying = true;
    copy.setAttribute('aria-disabled', 'true');
    feedback('Copying…');
    const ok = await copyText(preview.value);
    if (!dialog.open || revision !== ticket) return;
    copying = false;
    copy.setAttribute('aria-disabled', 'false');
    feedback(ok ? 'Copied' : 'Copy failed. Select and copy the preview manually.', !ok);
  });
  return {open, close, keydown, get visible() { return dialog.open; },
    update(enabled) {
      if (toggle.disabled !== !enabled) toggle.disabled = !enabled;
      if (!dialog.open) return;
      if (!enabled) close();
      else if (snapshot && !unchanged()) invalidate();
    }};
}
