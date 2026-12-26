// Keep UTF-16 offsets for the browser and physical cell offsets for the grid.
// Match the terminal engine's path/URL alphabet, including line numbers.
const token = /[\p{L}\p{N}\p{M}_\/\\.:~?&=#%+@-]+|[^\S\r\n]+|([^\r\n])\1*/gu;
const word = /[\p{L}\p{N}]/u;
const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined,{granularity:'grapheme'}) : null;

function symbolSpan(text, first, offset) {
  const next = text.indexOf('\n',offset);
  const line = text.slice(first,next<0 ? text.length : next);
  const parts = graphemes.segment(line);
  const hit = parts.containing(offset-first);
  let start = hit.index, end = start + hit.segment.length;
  // Find a possible run first, then check only that suffix. Its first
  // occurrence can be part of a flag or a longer joined emoji.
  while (line.endsWith(hit.segment,start)) start -= hit.segment.length;
  if (start !== hit.index || line.startsWith(hit.segment,end)) {
    const base = start === 0 || start === hit.index ? start : parts.containing(start).index;
    for (const {index,segment} of base ? graphemes.segment(line.slice(base)) : parts) {
      if (base + index < hit.index) {
        if (segment !== hit.segment) start = base + index + segment.length;
      } else if (segment === hit.segment) end = base + index + segment.length;
      else break;
    }
  }
  return {start:first+start,end:first+end};
}

export function terminalWordSpan(text, offset) {
  if (!Number.isInteger(offset) || offset < 0 || offset >= text.length || /[\r\n]/.test(text[offset])) return null;
  // Search only the logical line under the pointer. Soft wraps have no LF.
  const first = text.lastIndexOf('\n',offset) + 1;
  token.lastIndex = first;
  for (let hit; (hit = token.exec(text));) {
    let start = hit.index, end = token.lastIndex;
    if (offset >= end) continue;
    if (hit[1]) {
      // An ASCII run with ASCII neighbors cannot include a joined glyph.
      if (!graphemes || !/[^\x00-\x7f]/.test(text.slice(Math.max(0,start-1),end+1))) return {start,end};
      return symbolSpan(text,first,offset);
    }
    // A variation selector after an icon belongs to that icon. Keycap
    // bases and the letter ℹ can also appear inside a path-like run.
    start += /^\p{M}+/u.exec(hit[0])?.[0].length ?? 0;
    if (/[\u20e3ℹ]/u.test(hit[0])) {
      for (const icon of hit[0].matchAll(/(?:[#0-9]\ufe0f?\u20e3|ℹ\ufe0f)\p{M}*/gu)) {
        const at = hit.index + icon.index;
        if (offset < at) { end = at; break; }
        start = at + icon[0].length;
        if (offset < start) return graphemes ? symbolSpan(text,first,offset) : {start:at,end:start};
      }
    }
    if (offset < start) return graphemes ? symbolSpan(text,first,offset) : {start:hit.index,end:start};
    const value = text.slice(start,end);
    if (word.test(value)) {
      let trimmed = end;
      if (!/^[A-Za-z]:$/.test(value)) while (trimmed>start && '.:?'.includes(text[trimmed-1])) trimmed--;
      if (offset < trimmed) return {start,end:trimmed};
    } else if (/^\s+$/u.test(value)) return {start,end};
    // A click directly on punctuation selects only that repeated glyph.
    let left = offset, right = offset + 1;
    while (left > start && text[left - 1] === text[offset]) left--;
    while (right < end && text[right] === text[offset]) right++;
    return {start:left,end:right};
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
