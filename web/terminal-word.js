// Keep UTF-16 offsets for the browser and physical cell offsets for the grid.
// Match the terminal engine's path/URL alphabet, including line numbers.
const token = /[\p{L}\p{N}\p{M}_\/\\.:~?&=#%+@-]+|[^\S\r\n]+|([^\r\n])\1*/gu;
const word = /[\p{L}\p{N}]/u;
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined,{granularity:'grapheme'}) : null;

export function terminalWordSpan(text, offset) {
  if (!Number.isInteger(offset) || offset < 0 || offset >= text.length || /[\r\n]/.test(text[offset])) return null;
  token.lastIndex = 0;
  for (let hit; (hit = token.exec(text));) {
    const start = hit.index, end = token.lastIndex;
    if (offset >= end) continue;
    const value = hit[0];
    if (word.test(value)) {
      let trimmed = end;
      if (!/^[A-Za-z]:$/.test(value)) while (trimmed>start && '.:?'.includes(text[trimmed-1])) trimmed--;
      if (offset < trimmed) return {start, end: trimmed};
    } else if (hit[1] && graphemes) {
      // A text widget may place the caret on a modifier, flag half or ZWJ.
      const parts=graphemes.segment(text);
      const first=parts.containing(start), last=parts.containing(end-1);
      return {start:first.index,end:last.index+last.segment.length};
    } else if (/^\s+$/u.test(value) || hit[1]) return {start, end};
    // A click directly on punctuation selects only that repeated glyph.
    let left = offset, right = offset + 1;
    while (left > start && text[left - 1] === text[offset]) left--;
    while (right < end && text[right] === text[offset]) right++;
    return {start: left, end: right};
  }
  return null;
}

// Pointer events do not reliably expose MouseEvent.detail. Recognize the
// second press before dragging, without delaying the first press or Ctrl-click.
export function wordClickTracker() {
  let previous;
  return {
    reset() { previous = null; },
    press(event, surface, point) {
      const old = previous;
      previous = null;
      if (event.altKey || event.ctrlKey || event.metaKey || event.getModifierState?.('AltGraph') ||
          event.pointerType && event.pointerType !== 'mouse') return false;
      if (event.detail === 2 || old && old.surface === surface && old.point === point &&
          event.timeStamp >= old.time && event.timeStamp - old.time <= 450 &&
          Math.hypot(event.clientX - old.x, event.clientY - old.y) <= 5) return true;
      previous = {surface, point, x:event.clientX, y:event.clientY, time:event.timeStamp};
      return false;
    },
  };
}
