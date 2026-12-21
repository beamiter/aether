import { rowCell } from './channel-rows.js';

const prefix = 'sandbox:/mnt/data/';

// This cache describes visible ink only. Native code revalidates the path,
// session and physical press/release before opening a local file.
export function createArtifactHitTest() {
  const cache = new WeakMap();
  return (row, columns, column) => {
    if (!row || column < 0 || column >= columns) return null;
    let entry = cache.get(row);
    if (!entry || entry.columns !== columns) {
      let line = '';
      const offsets = [];
      for (let x = 0; x < columns; x++) {
        const cell = rowCell(row, x);
        if (!cell || (cell.style & 256)) {
          cache.set(row, { columns, ranges:[] });
          return null;
        }
        if (cell.width === 0) continue;
        for (const ch of cell.text) {
          // String offsets locate URI delimiters. Physical ranges keep both
          // cells of a CJK/emoji glyph in the hit region.
          for (let unit = 0; unit < ch.length; unit++) offsets.push(x);
          line += ch;
        }
      }
      offsets.push(columns);
      const ranges = [];
      for (let start = line.indexOf(prefix); start >= 0; start = line.indexOf(prefix, start + prefix.length)) {
        const previous = line[start - 1] ?? '';
        if (previous && /[a-z0-9/:._=%-]/i.test(previous)) continue;
        const wrapped = ['(', '（', '<'].includes(previous);
        let end = start + prefix.length, depth = 0;
        for (; end < line.length; end++) {
          const ch = line[end];
          if (ch === '(') depth++;
          else if (ch === ')' && depth > 0) depth--;
          else if (/[)）>\]】"”'’↵│┃`]/u.test(ch) ||
              /[\x00-\x1f\x7f]/.test(ch) ||
              (!wrapped && /[\s，；。！？、]/u.test(ch))) break;
        }
        while (end > start && /[.,;:]/.test(line[end - 1])) end--;
        if (end <= start + prefix.length) continue;
        const uri = line.slice(start, end);
        if (uri.includes('?')) continue;
        const last = offsets[end - 1];
        const width = rowCell(row, last)?.width ?? 1;
        ranges.push({ start:offsets[start], end:last + Math.max(1, width), uri });
      }
      entry = { columns, ranges };
      cache.set(row, entry);
    }
    return entry.ranges.find((range) => column >= range.start && column < range.end) ?? null;
  };
}
