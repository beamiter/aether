// Keep the frequent actions and the paged guide first in narrow readers.
const labels = [
  'o open', 'h help', 'e edit', 'f folder', 'x quote', 'r code', 'y link',
  'a add', 'w copy all', '^x z zoom', '^x c chat', 'l links', 'i check',
  '0 copy merged', '1–8 copy one', '9 merge', 'n relocate', 'g drop stale',
  'u drop last', 'z clear', 'v actions', 't tree', 's files', 'b blame', 'd diff',
];

// Each character returned by line represents one physical column. Preserve the
// CLI's hit targets and use only the empty separator and trailing white space.
export function codexHints(cols, rows, line) {
  if (rows < 3 || cols < 20) return [];
  const first = Math.max(1, rows - 5);
  const lines = Array.from({length: rows - first}, (_, i) => line(first + i));
  const copy = lines.slice(-4).findLast(s => s.includes('c copy path'));
  if (!copy) return [];
  const split = copy.lastIndexOf('│');
  const panel = s => split >= 0 && s[split] !== '│' ? null
    : s.slice(split + 1).replace(/^ /, '').replace(/ +$/, '');
  const header = panel(line(0));
  if (!header?.includes('×')) return [];
  const bottom = lines.map(panel);
  const gap = bottom.lastIndexOf('');
  if (gap < 0 || bottom.some(s => s === null || s.includes('File changed. Reopen preview.'))) return [];
  const footer = bottom.slice(gap + 1);
  const native = footer.join(' ');
  const compact = split < 0 && cols <= 24 && header.endsWith(' +  ›') &&
    footer.length === 2 && footer[0] === 'esc close' && footer[1] === 'c copy path …';
  if (!native.includes('c copy path') || !(compact || native.includes('p show path')) ||
      /focus sidebar|hide path|esc cancel|enter\/q close/.test(native) ||
      !(/^(esc close|esc clear highlight|f show in folder)/.test(native) ||
        (native.startsWith('c copy path') && native.includes('f show in folder')))) return [];

  const existing = footer.flatMap(s => s.split(' · '));
  const pending = labels.filter(label => {
    const key = label.slice(0, label.startsWith('^x ') ? 5 : label.indexOf(' ') + 1);
    return !existing.some(s => s.startsWith(key));
  });
  const result = [];
  for (let i = gap; i < lines.length; i++) {
    const col = i === gap ? split + 2 : lines[i].replace(/ +$/, '').length + 1;
    const prefix = i === gap ? '' : '· ';
    let text = '';
    for (let j = 0; j < pending.length;) {
      const next = (text ? ' · ' : prefix) + pending[j];
      if (col + text.length + next.length < cols) {
        text += next;
        pending.splice(j, 1);
      } else {
        j++;
      }
    }
    if (text) result.push({row: first + i, col, text});
  }
  return result;
}
