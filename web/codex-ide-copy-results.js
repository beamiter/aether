import {copyText, setLabel} from './codex-ide-render.js';
import {excerptParts, label, PAGE} from './codex-ide-results.js';

const MAX_RESULTS = 100, MAX_BYTES = 64 * 1024;

// Use the result list's rendering boundaries. Never copy the underlying
// Markdown, tool details outside the excerpt, draft, query or project metadata.
function quote({row, question}, ordinal) {
  const position = row.matches.count > 1 ? ' · ' + (ordinal + 1) + '/' + row.matches.count : '';
  const title = (question ? '#' + question + ' · ' : '') + label(row) + position;
  return title + '\n> ' + excerptParts(row.matches, ordinal).join('');
}

export function installResultCopy(document, get, source) {
  const query = get('find'), toggle = get('find-copy'), dialog = get('excerpts');
  const preview = get('excerpts-preview'), summary = get('excerpts-summary'), status = get('excerpts-status');
  const current = get('excerpts-current'), page = get('excerpts-page'), all = get('excerpts-all');
  const refresh = get('excerpts-refresh'), copy = get('excerpts-copy');
  const scopes = [current, page, all];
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
  function clear() {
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
    clear();
    mode = button;
    for (const option of scopes) option.setAttribute('aria-pressed', String(mode === option));
    const data = source(), [start, end] = range(data);
    const parts = [], lines = [];
    snapshot = {start, end, parts};
    if (end - start > MAX_RESULTS) {
      setLabel(summary, 'Over 100 results. Choose This page or narrow your search.');
      return;
    }
    for (let i = start; i < end; i++) {
      const hit = data.hits[i], {row, question} = hit;
      const ordinal = i === data.message ? data.index - hit.offset : 0;
      parts.push({matches:row.matches, ordinal, question});
      if (row.id > 0 && row.itemType !== 'unconfirmedInput') lines.push(quote(hit, ordinal));
    }
    if (!lines.length) {
      setLabel(summary, 'Only confirmed messages can be copied.');
      return;
    }
    const text = lines.join('\n\n');
    const bytes = new TextEncoder().encode(text).length;
    if (bytes > MAX_BYTES) {
      setLabel(summary, 'Over 64 KiB. Choose fewer results.');
      return;
    }
    const omitted = parts.length - lines.length;
    setLabel(summary, lines.length + (lines.length === 1 ? ' excerpt' : ' excerpts') +
      ' · ' + bytes + ' bytes' + (omitted ? ' · ' + omitted + ' unconfirmed omitted' : ''));
    preview.rows = Math.max(4, Math.min(18, lines.length * 3));
    preview.value = snapshot.text = text;
    preview.scrollTop = 0;
    copy.disabled = false;
    copy.setAttribute('aria-disabled', 'false');
  }
  // A stable snapshot costs at most 100 identity checks, with no additional
  // transcript text reads. A changed preview must be explicitly requested.
  function unchanged() {
    const data = source(), [start, end] = range(data);
    if (!snapshot || snapshot.start !== start || snapshot.end !== end) return false;
    return snapshot.parts.every((part, offset) => {
      const i = start + offset, hit = data.hits[i];
      return hit?.row.matches === part.matches && hit.question === part.question &&
        (i === data.message ? data.index - hit.offset : 0) === part.ordinal;
    });
  }
  function invalidate() {
    const refocus = document.activeElement === copy || document.activeElement === preview;
    clear();
    setLabel(summary, 'Results changed. Refresh and review before copying.');
    refresh.hidden = false;
    if (refocus) refresh.focus({preventScroll:true});
  }
  function open() {
    if (toggle.disabled || get('panel').hidden || dialog.open || get('match-dialog').open ||
        get('review').open || get('discard').open) return;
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
    if (dialog.open) button.focus({preventScroll:true});
  });
  refresh.addEventListener('click', () => {
    if (refresh.hidden) return;
    render(mode);
    mode.focus({preventScroll:true});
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
