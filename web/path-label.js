// Display only. Keep ordinary spaces but expose those collapsed by <option>
// and any invisible formatting. JSON escapes distinguish literal backslashes.
export function safeLabel(value) {
  return JSON.stringify(value).slice(1, -1).replace(/[\p{Z}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu,
    (ch, i, path) => {
      if (ch === ' ' && i > 0 && i + 1 < path.length && !' /'.includes(path[i - 1]) && !' /'.includes(path[i + 1])) return ch;
      return ch.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join('');
    });
}
