import {renderMarkdownPreview} from './file-preview-markdown.js';
import {detectLanguage, detectLanguageByFence, renderHighlightedSource, tokenizeSource} from './file-preview-syntax.js';

// Replacing even an identical text node can force layout of the transcript
// before the next scroll measurement and re-announce a live region.
export function setLabel(element, text) {
  if (element.textContent !== text) element.textContent = text;
}

// Do not detach existing elements just to prepend history, update file links
// or append a new block. WebKit drops focus and text selections on removal.
export function syncElements(parent, nodes) {
  if (!parent.children.length) { parent.replaceChildren(...nodes); return; }
  const keep = new Set(nodes);
  for (const child of Array.from(parent.children)) {
    if (!keep.has(child)) parent.removeChild(child);
  }
  for (let i = 0; i < nodes.length; i++) {
    const current = parent.children[i];
    if (!current) { parent.append(...nodes.slice(i)); break; }
    if (current !== nodes[i]) parent.insertBefore(nodes[i], current);
  }
}

function highlight(document, container, text, lang, hits = [], active = 0) {
  // Dense source can exceed WebKit's argument limit for replaceChildren and
  // stall typing on every delta. Keep the complete text and line marker.
  const tokens = tokenizeSource(text, lang);
  const bounded = tokens.length > 12000 ? [{kind:null, text}] : tokens;
  renderHighlightedSource(document, container, text, lang, hits, active, bounded);
}

function sourceLocation(text, line, column) {
  if (!Number.isSafeInteger(line) || line < 1) return [];
  let start = 0;
  for (let n = 1; n < line; n++) {
    start = text.indexOf('\n', start) + 1;
    if (!start) return [];
  }
  const newline = text.indexOf('\n', start);
  let end = newline < 0 ? text.length : newline;
  if (text[end - 1] === '\r') end--;
  // Source columns are one-based characters. Never split a surrogate pair.
  if (Number.isSafeInteger(column) && column > 0 && column <= end - start) {
    let index = 1;
    for (let at = start; at < end;) {
      const next = at + (text.codePointAt(at) > 0xffff ? 2 : 1);
      if (index++ === column) {
        return [{start, end:at}, {start:at, end:next, point:true}, {start:next, end}]
          .filter(hit => hit.start < hit.end);
      }
      at = next;
    }
  }
  return start < text.length ? [{start, end:Math.max(start + 1, end)}] : [];
}

export function renderFileSource(document, body, {text, path, line, column}) {
  const pre = document.createElement('pre');
  const lang = path && text.length <= 256 * 1024 ? detectLanguage(path) : null;
  const hits = sourceLocation(text, line, column);
  if (hits.length || (lang && lang.id !== 'plain')) {
    highlight(document, pre, text, lang, hits, Math.max(0, hits.findIndex(hit => hit.point)));
  } else pre.textContent = text;
  body.append(pre);
  // Only scroll the preview, never the outer panel or the conversation.
  const mark = pre.querySelector?.('.preview-hit-active');
  if (mark) body.scrollTop += mark.getBoundingClientRect().top -
    body.getBoundingClientRect().top - body.clientHeight / 3;
}

export async function copyText(text, button) {
  try {
    const clipboard = globalThis.navigator?.clipboard;
    if (!clipboard?.writeText) return false;
    await clipboard.writeText(text);
  } catch {
    return false;
  }
  if (button && button.textContent !== 'Copied') {
    const prev = button.textContent;
    button.textContent = 'Copied';
    setTimeout(() => { if (button.textContent === 'Copied') button.textContent = prev; }, 1200);
  }
  return true;
}

const codeBlocks = new WeakMap();

function codeCard(document, pre, raw, language, onQuote, editable) {
  const card = document.createElement('div'), head = document.createElement('div');
  card.className = 'codex-ide-code-card';
  head.className = 'codex-ide-code-head';
  const badge = document.createElement('span');
  badge.textContent = language || 'code';
  head.append(badge);
  if (onQuote && raw.trim()) {
    const quote = document.createElement('button');
    quote.type = 'button';
    quote.className = 'codex-ide-quote-code';
    quote.textContent = 'Quote code';
    quote.title = 'Append only this code block to the draft';
    quote.setAttribute('aria-controls', 'codex-ide-input');
    quote.disabled = !editable;
    quote.addEventListener('click', () => onQuote(card, raw, language));
    head.append(quote);
  }
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'codex-ide-copy';
  copy.textContent = 'Copy code';
  copy.addEventListener('click', () => copyText(raw, copy));
  head.append(copy);
  card.append(head);
  const lang = language && detectLanguageByFence(language);
  if (lang && lang.id !== 'plain') {
    const body = document.createElement('div');
    body.className = 'codex-ide-code-body';
    highlight(document, body, raw, lang);
    card.append(body);
  } else card.append(pre);
  codeBlocks.set(card, {raw, language});
  return card;
}

export function renderReply(document, target, text, editable, onQuote) {
  const md = document.createElement('div'), existing = target.children[0];
  md.className = 'codex-ide-markdown';
  renderMarkdownPreview(document, md, text);
  // Fences can grow or be reinterpreted while streaming. Keep only unchanged
  // blocks at the same position, including their syntax nodes and selection.
  const blocks = Array.from(md.children).map((child, i) => {
    const previous = existing?.children[i];
    if (child.tag !== 'pre' && child.tagName !== 'PRE') {
      return child.isEqualNode?.(previous ?? null) ? previous : child;
    }
    const raw = child.textContent, language = child.dataset?.lang || '';
    const cached = codeBlocks.get(previous);
    if (cached?.raw === raw && cached.language === language) return previous;
    const quote = onQuote && ((card, code, lang) => {
      if (target.children[0]?.children[i] === card) onQuote(code, lang);
    });
    return codeCard(document, child, raw, language, quote, editable);
  });
  if (existing) syncElements(existing, blocks);
  else {
    md.replaceChildren(...blocks);
    target.replaceChildren(md);
  }
}
