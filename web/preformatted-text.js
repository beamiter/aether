import {needsHorizontalScroll} from './file-preview-source.js';

const TEXT_CHUNK = 16384;

// Reveal a mark or DOM Range without scrolling its dialog, changing the
// current selection or moving focus. Keep the start of oversized hits visible.
export function revealTextRange(container, range) {
  if (!range?.getBoundingClientRect) return;
  const box = container.getBoundingClientRect(), rect = range.getBoundingClientRect();
  const x = rect.left - box.left, y = rect.top - box.top;
  if (y < 0 || y + rect.height > container.clientHeight) {
    container.scrollTop += y - Math.max(0, (container.clientHeight - rect.height) / 3);
  }
  if (x < 0 || x + rect.width > container.clientWidth) {
    container.scrollLeft += x - Math.max(0, (container.clientWidth - rect.width) / 2);
  }
}

export function setPreText(pre, text, long = needsHorizontalScroll(text)) {
  pre.toggleAttribute?.('data-long-line', long);
  if (!long) {
    pre.textContent = text;
    return;
  }
  // WebKit can return zero-width ranges near the end of a very long
  // text node. Keep adjacent text nodes without changing the source.
  const chunks = [];
  for (let start = 0; start < text.length;) {
    let end = start + TEXT_CHUNK;
    if (/[\udc00-\udfff]/.test(text[end])) end--;
    chunks.push(text.slice(start, end));
    start = end;
  }
  pre.replaceChildren(...chunks);
}

// [start, end) must be inside the same unmodified text supplied to setPreText.
export function plainTextRange(document, pre, start, end) {
  const range = document.createRange();
  let node = pre.firstChild, offset = 0;
  while (offset + node.length <= start) {
    offset += node.length;
    node = node.nextSibling;
  }
  range.setStart(node, start - offset);
  while (offset + node.length < end) {
    offset += node.length;
    node = node.nextSibling;
  }
  range.setEnd(node, end - offset);
  return range;
}
