import {compileLiteral} from './file-preview-source.js';
import {bindFilterInput} from './filter-input.js';

// Match against the full command, but only render a short, single-line
// excerpt. Pick UTF-16 boundaries outside surrogate pairs.
function describe(document, option, pattern) {
  const {record, text, available} = option;
  const command = record.command.replace(/\r\n|[\r\n\t]/g, ' ');
  const match = pattern?.exec(command);
  const offset = match?.index ?? 0, end = offset + (match?.[0].length ?? 0);
  let left = end <= 130 ? 0 : Math.max(0, offset - 40);
  let right = Math.min(command.length, Math.max(left + 130, end + 30));
  if (left && /[\uDC00-\uDFFF]/.test(command[left])) left--;
  if (right < command.length && /[\uDC00-\uDFFF]/.test(command[right])) right++;
  const prefix = '#' + record.sequence + ' · ' + (left ? '…' : '');
  const suffix = (right < command.length ? '…' : '') + (available ? '' : ' · no longer retained');
  if (match) {
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    text.replaceChildren(prefix + command.slice(left, offset), mark, command.slice(end, right) + suffix);
  } else text.textContent = prefix + command.slice(left, right) + suffix;
  return !!match;
}

// The record picker narrows the existing transcript filter. It never
// changes a batch or conceals a checked (including retired) revision.
export function installRecordFilter(document, options) {
  const input = document.querySelector('#command-record-filter');
  const clear = document.querySelector('#command-record-filter-clear');
  const status = document.querySelector('#command-record-count');
  let query = '', pattern = null;

  function refresh() {
    let hits = 0, checked = 0, outside = 0;
    for (const row of options()) {
      if (row.query !== query) {
        row.matches = describe(document, row, pattern);
        row.query = query;
      }
      const hit = !row.excluded && row.available && (!query || row.matches);
      row.label.hidden = !hit && !row.checkbox.checked;
      if (hit) hits++;
      if (row.checkbox.checked) {
        checked++;
        if (!hit) outside++;
      }
    }
    clear.hidden = !query;
    const count = hits + (query ? (hits === 1 ? ' match' : ' matches') : (hits === 1 ? ' command' : ' commands'));
    const summary = count + ' · ' + checked + ' selected' + (outside ? ' · ' + outside + ' selected outside results' : '');
    if (status.textContent !== summary) status.textContent = summary;
  }
  function focusResult(allowChecked = true) {
    const rows = options().filter(row => !row.label.hidden && !row.checkbox.disabled);
    const target = rows.find(row => row.available && (!query || row.matches)) ?? (allowChecked && rows[0]);
    (target?.checkbox ?? input).focus();
  }
  function update() {
    query = input.value.trim();
    pattern = query ? compileLiteral(query, {global:false}).pattern : null;
    refresh();
  }
  const field = bindFilterInput(input, update);
  function reset() {
    field.reset();
    input.value = '';
    update();
  }
  clear.addEventListener('click', () => { reset(); input.focus(); });
  input.addEventListener('keydown', event => {
    if (event.isComposing || field.composing || event.keyCode === 229 || event.defaultPrevented ||
        event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Escape' && input.value) {
      event.preventDefault();
      event.stopPropagation();
      reset();
    } else if (event.key === 'Enter' || event.key === 'ArrowDown') {
      event.preventDefault();
      if (!event.repeat) focusResult(false);
    }
  });
  return {refresh, reset, focusResult};
}
