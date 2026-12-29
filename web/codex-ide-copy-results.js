import {copyText, setLabel} from './codex-ide-render.js';
import {PAGE} from './codex-ide-results.js';
import {installExcerptChoices, partAt, samePart} from './codex-ide-excerpt-choices.js';

const MAX_RESULTS = 100, MAX_BYTES = 64 * 1024;

export function installResultCopy(document, get, source, bookmarkChoices, removeBookmarks) {
  const query = get('find'), toggle = get('find-copy'), dialog = get('excerpts');
  const preview = get('excerpts-preview'), summary = get('excerpts-summary'), status = get('excerpts-status');
  const current = get('excerpts-current'), page = get('excerpts-page'), all = get('excerpts-all');
  const refresh = get('excerpts-refresh'), copy = get('excerpts-copy');
  const choose = get('excerpts-choose'), scopes = [current, page, all, choose];
  const choices = installExcerptChoices(document, get, source, {
    limit:MAX_RESULTS, change:updatePreview,
    warn(text) {
      if (!unsave.hidden) confirmRemoval(false);
      feedback(text, true);
    },
  });
  const bookmark = get('excerpts-bookmark');
  const cancel = get('excerpts-cancel'), keep = get('excerpts-keep'), unsave = get('excerpts-unsave');
  let chosenTop = 0, savedOnly = false;
  let mode = current, snapshot = null, revision = 0, copying = false;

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
  function confirmRemoval(show) {
    revision++;
    keep.hidden = unsave.hidden = !show;
    cancel.hidden = copy.hidden = show;
    bookmark.disabled = show;
    if (show) {
      const count = snapshot.parts.length;
      feedback('Remove ' + count + (count === 1 ? ' bookmark?' : ' bookmarks?'));
      keep.focus();
    } else feedback('');
  }
  function dismiss() {
    if (unsave.hidden) return close();
    confirmRemoval(false);
    bookmark.focus();
  }
  function resetPreview() {
    confirmRemoval(false);
    snapshot = null;
    preview.value = '';
    preview.rows = 4;
    copy.disabled = bookmark.disabled = true;
    copying = false;
    copy.setAttribute('aria-disabled', 'true');
    refresh.hidden = true;
    setLabel(summary, '');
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
    bookmark.disabled = mode !== choose || !parts.length;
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
    if (savedOnly !== data.savedOnly || !choices.unchanged(data)) return false;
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
    const refocus = [copy, preview, keep, unsave].includes(document.activeElement) ||
      get('excerpts-choices').contains?.(document.activeElement);
    clear();
    setLabel(summary, 'Results changed. Refresh and review before copying.');
    refresh.hidden = false;
    if (refocus) refresh.focus({preventScroll:true});
  }
  function open() {
    if (toggle.disabled || get('panel').hidden || dialog.open || get('match-dialog').open ||
        get('review').open || get('discard').open) return;
    savedOnly = source().savedOnly;
    setLabel(bookmark, savedOnly ? 'Unsave…' : 'Bookmark');
    bookmark.title = savedOnly ? 'Unsave checked messages across all pages' :
      'Bookmark checked messages across all pages';
    bookmark.setAttribute('aria-label', bookmark.title);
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
      if (!event.repeat) dismiss();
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
  cancel.addEventListener('click', () => close());
  keep.addEventListener('click', () => { if (!keep.hidden) dismiss(); });
  dialog.addEventListener('cancel', event => { event.preventDefault(); dismiss(); });
  // A held key or pointer must only act on the reviewed selection.
  function bindAction(button, action) {
    let pressed = null;
    button.addEventListener('pointerdown', () => { pressed = revision; });
    button.addEventListener('pointercancel', () => { pressed = null; });
    button.addEventListener('keydown', event => {
      if (!event.repeat && (event.key === 'Enter' || event.key === ' ')) pressed = revision;
    });
    button.addEventListener('click', event => {
      const armed = pressed;
      pressed = null;
      if (armed === null ? event?.detail > 0 : armed !== revision) return;
      if (!dialog.open || get('panel').hidden || toggle.disabled || button.hidden ||
          button.disabled || copying || !snapshot) return;
      if (!unchanged()) { invalidate(); return; }
      return action();
    });
  }
  bindAction(bookmark, () => {
    if (mode !== choose || !snapshot.parts.length) return;
    if (savedOnly) confirmRemoval(true);
    else feedback(bookmarkChoices(snapshot.parts));
  });
  bindAction(unsave, () => {
    if (!savedOnly || mode !== choose || !snapshot.parts.length) return;
    const parts = snapshot.parts;
    close(false);
    removeBookmarks(parts);
  });
  bindAction(copy, async () => {
    if (!snapshot.text || preview.value !== snapshot.text) { invalidate(); return; }
    const ticket = revision;
    copying = true;
    bookmark.disabled = true;
    copy.setAttribute('aria-disabled', 'true');
    feedback('Copying…');
    const ok = await copyText(preview.value);
    if (!dialog.open || revision !== ticket) return;
    copying = false;
    bookmark.disabled = mode !== choose;
    copy.setAttribute('aria-disabled', 'false');
    feedback(ok ? 'Copied' : 'Copy failed. Select and copy the preview manually.', !ok);
  });
  return {open, close, keydown, get visible() { return dialog.open; },
    update(enabled) {
      setLabel(toggle, source().savedOnly ? 'Manage…' : 'Copy…');
      if (toggle.disabled !== !enabled) toggle.disabled = !enabled;
      if (!dialog.open) return;
      if (!enabled) close();
      else if (snapshot && !unchanged()) invalidate();
    }};
}
