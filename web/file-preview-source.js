const MATCH_LIMIT = 4096;
const MAX_FIND_LENGTH = 4096;
const MAX_WRAPPED_LINE = 32768;

// Even plain text can stall WebKit when it reflows a very long marked line.
export function needsHorizontalScroll(text) {
  for (let start = 0; start + MAX_WRAPPED_LINE < text.length;) {
    const end = text.indexOf('\n', start);
    if (end < 0 || end - start > MAX_WRAPPED_LINE) return true;
    start = end + 1;
  }
  return false;
}

const WORD = /[\p{L}\p{M}\p{N}_]/u;
function lastCharacterStart(text) {
  return text.length - (/[\udc00-\udfff]/.test(text.at(-1)) && text.length > 1 ? 2 : 1);
}

// Compile a nonempty query once across many independent lines or messages.
// Capture 1, when present, is a leading delimiter outside the match. Rewind
// after a global hit to reuse trailing punctuation, e.g. "x." in "x.x.".
export function compileLiteral(query, {matchCase = false, wholeWord = false, global = true} = {}) {
  if (!query) throw new RangeError('Empty literal');
  const literal = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // WebKit can split astral letters in Unicode lookbehind. Consume
  // the leading delimiter in the forward direction and omit it from
  // the hit. Test the boundary before matching a long literal.
  const last = wholeWord && lastCharacterStart(query);
  const left = wholeWord && WORD.test(String.fromCodePoint(query.codePointAt(0)));
  const right = wholeWord && WORD.test(query.slice(last));
  const prefix = left ? '(^|[^\\p{L}\\p{M}\\p{N}_])' : '';
  const suffix = right ? '(?![\\p{L}\\p{M}\\p{N}_])' : '';
  const pattern = new RegExp(prefix + literal + suffix, (global ? 'g' : '') + (matchCase ? 'u' : 'iu'));
  return {pattern, rewind:left && !right && global ? query.length - last : 0};
}

// Yield offsets in the exact displayed text. Callers can stop at their
// own result limit, including a single budget shared by many notebook cells.
export function* literalRanges(text, query, matchCase = false, wholeWord = false) {
  if (!query || query.length > text.length) return;
  const {pattern, rewind} = compileLiteral(query, {matchCase, wholeWord});
  let match;
  while ((match = pattern.exec(text))) {
    const start = match.index + (match[1]?.length ?? 0);
    yield {start, end: pattern.lastIndex};
    if (rewind) pattern.lastIndex -= rewind;
  }
}

export function sourceDocument(raw) {
  const text = raw.replaceAll('\r\n', '\n').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, character => {
    if (character === '\n' || character === '\t') return character;
    return '\\u{' + character.codePointAt(0).toString(16) + '}';
  });
  return indexSourceText(text);
}

export function parseSourcePosition(value) {
  const position = /^(\d{1,10})(?:[:：](\d{1,10}))?$/u.exec(value.trim());
  return position ? {line: Number(position[1]), column: position[2] ? Number(position[2]) : null} : null;
}

// Files displays the exact snapshot, while the local source panel displays
// escaped control characters. All offsets refer to the text in that view.
export function indexSourceText(text) {
  const starts = [0];
  for (let offset = text.indexOf('\n'); offset !== -1; offset = text.indexOf('\n', offset + 1)) {
    starts.push(offset + 1);
  }
  function lineRange(line) {
    if (!Number.isSafeInteger(line) || line < 1 || line > starts.length) return null;
    let end = line < starts.length ? starts[line] - 1 : text.length;
    if (line < starts.length && text[end - 1] === '\r') end--;
    return {start: starts[line - 1], end};
  }
  function lineAt(offset) {
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > text.length) return null;
    let low = 0, high = starts.length;
    while (low + 1 < high) {
      const middle = (low + high) >>> 1;
      if (starts[middle] <= offset) low = middle;
      else high = middle;
    }
    return low + 1;
  }
  return {
    text,
    lineCount: starts.length,
    line(line) {
      const range = lineRange(line);
      return range ? text.slice(range.start, range.end) : null;
    },
    lineRange,
    lineAt,
    // Go to uses code points in the displayed text. Terminal references
    // retain their independent byte columns for verified Vim handoff.
    columnRange(line, column) {
      const range = lineRange(line);
      if (!range || !Number.isSafeInteger(column) || column < 1 || column > range.end - range.start) return null;
      for (let start = range.start, index = 1; start < range.end; index++) {
        const end = start + (text.codePointAt(start) > 0xffff ? 2 : 1);
        if (index === column) return {start, end};
        start = end;
      }
      return null;
    },
    find(query, matchCase, wholeWord = false) {
      const hits = [];
      if (!query || query.length > MAX_FIND_LENGTH || query.includes('\n')) {
        return {hits, truncated: false};
      }
      let line = 1;
      for (const {start, end} of literalRanges(text, query, matchCase, wholeWord)) {
        if (hits.length === MATCH_LIMIT) return {hits, truncated: true};
        // Adjacent hits are cheap. Skip directly across long runs of unmatched lines.
        if (starts[line] <= start) line = starts[line + 1] <= start ? lineAt(start) : line + 1;
        hits.push({line, start, end});
      }
      return {hits, truncated: false};
    }
  };
}

export function nextSourceMatch(hits, active, line, backwards, offset = null) {
  if (!hits.length) return -1;
  if (active !== -1) return (active + (backwards ? -1 : 1) + hits.length) % hits.length;
  if (line === null) return backwards ? hits.length - 1 : 0;
  // From a specific column, include a match spanning that column in either
  // direction. From a line, start at its first or last match.
  let low = 0, high = hits.length;
  while (low < high) {
    const middle = (low + high) >>> 1, hit = hits[middle];
    const before = offset === null
      ? (backwards ? hit.line <= line : hit.line < line)
      : (backwards ? hit.start <= offset : hit.end <= offset);
    if (before) low = middle + 1;
    else high = middle;
  }
  return backwards ? (low || hits.length) - 1 : low % hits.length;
}

export function sourceMatchStatus(hits, active, truncated) {
  if (!hits.length) return 'No matches';
  const count = hits.length + (truncated ? '+' : '');
  if (active !== -1) return `Match ${active + 1} of ${count}`;
  return hits.length === 1 ? '1 match' : `${count} matches`;
}
