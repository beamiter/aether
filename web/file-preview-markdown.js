// A deliberately small, inert reading view. Never interpret HTML, link
// destinations, image references or fenced languages as active DOM or attributes.
import {markdownHeading} from './file-preview-syntax.js';

const BLOCK_LIMIT = 512;
const bullet = /^ {0,3}[-+*][ \t]+([^\n]+)$/;
const taskPrefix = /^\[([ xX])\][ \t]+([^\n]*)$/;
const ordered = /^ {0,3}(\d{1,9})[.)][ \t]+([^\n]+)$/;
const quote = /^ {0,3}>[ \t]?([^\n]*)$/;
const rule = /^ {0,3}(?:[-*_][ \t]*){3,}$/;
const openingFence = /^ {0,3}(\x60{3,}|~{3,})([^\n]*)$/;
const closingFence = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/;
const blank = /^[ \t]*$/;
const inlineToken = /\x60[^\x60\n]+\x60|\*\*[^*\n]+?\*\*|__[^_\n]+?__|~~[^~\n]+?~~|\*[^*\n]+?\*/g;

// Tables and inline styles share one scan. An unmatched opener keeps
// the rest of its line literal, without rescanning long nested prefixes.
function* inlineBoundaries(text) {
 const marker = /\\[\\|\x60\]]|\]\(|\x60+|\|/g;
 let match;
 while ((match = marker.exec(text))) {
  const start = match.index, token = match[0];
  if (token[0] === '\\') continue;
  if (token === '|') { yield {start, pipe:true}; continue; }
  let end = marker.lastIndex, ticks = 0;
  if (token[0] === '\x60') {
   while (end < text.length && text[end] !== '\n') {
    if (text[end] !== '\x60') { end++; continue; }
    const run = end;
    while (text[end] === '\x60') end++;
    if (end - run === token.length) { ticks = token.length; break; }
   }
  } else {
   let depth = 1;
   while (end < text.length && text[end] !== '\n' && depth) {
    const ch = text[end++];
    if (ch === '\\' && end < text.length && text[end] !== '\n') end++;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
   }
  }
  marker.lastIndex = end;
  yield {start, end, ticks};
 }
}

// Keep UTF-16 offsets intact so emphasis may surround a link without
// consuming punctuation inside its destination. Leave one pair of code
// delimiters for the matcher. Display text always comes from the source.
function inlineMarkup(text) {
 let mask;
 for (const token of inlineBoundaries(text)) {
  if (token.pipe) continue;
  mask ??= text.split('');
  const edge = token.ticks ? 1 : 0;
  mask.fill(' ', token.start + edge, token.end - edge);
 }
 return mask ? mask.join('') : text;
}

function splitTableRow(line) {
 // Skip escaped pairs and inline code before considering a pipe a boundary.
 // Stop on an over-wide row without allocating a cell per delimiter.
 const text = line.trim(), cells = [];
 let start = 0;
 const cell = end => text.slice(start, end).trim().replaceAll('\\|', '|');
 for (const token of inlineBoundaries(text)) {
  if (!token.pipe) continue;
  if (token.start) cells.push(cell(token.start));
  if (cells.length >= BLOCK_LIMIT) return null;
  start = token.start + 1;
 }
 if (!start) return null;
 if (start < text.length) cells.push(cell(text.length));
 return cells;
}

function tableHeaders(lines, index) {
 const divider = lines[index + 1];
 if (!divider || !lines[index].includes('|') || !divider.includes('|') || !divider.includes('---')) return null;
 const columns = splitTableRow(divider);
 if (!columns || columns.length < 2 || !columns.every(cell => /^:?-{3,}:?$/.test(cell))) return null;
 const headers = splitTableRow(lines[index]);
 return headers?.length === columns.length ? headers : null;
}

function startsBlock(line) {
 return blank.test(line) || markdownHeading(line) || bullet.test(line) || ordered.test(line) ||
  quote.test(line) || rule.test(line) || openingFence.test(line);
}

export function renderMarkdownPreview(document, root, source) {
 const rawLines = source.split('\n'), nodes = [];
 // The local panel normalizes CRLF. Direct callers may still pass raw
 // snapshots, whose fenced text and unformatted tail must remain copyable.
 const lines = source.includes('\r\n') ? rawLines.map(line => line.replace(/\r$/, '')) : rawLines;
 let index = 0, budget = BLOCK_LIMIT;
 function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
 }
 function populateInline(node, text) {
  if (budget <= 1 || !/[\x60*_~]/.test(text)) {
   node.textContent = text;
   return;
  }
  let last = 0;
  const parts = [];
  for (const match of inlineMarkup(text).matchAll(inlineToken)) {
   const start = match.index, end = start + match[0].length;
   const tag = match[0][0] === '\x60' ? 'code' : match[0].startsWith('~~') ? 'del' :
    match[0].startsWith('**') || match[0].startsWith('__') ? 'strong' : 'em';
   let trim = tag === 'em' || tag === 'code' ? 1 : 2;
   if (tag === 'code') while (text[start + trim] === '\x60') trim++;
   if (start > last) parts.push(text.slice(last, start));
   parts.push(element(tag, text.slice(start + trim, end - trim)));
   budget--;
   last = end;
   if (budget <= 1) break;
  }
  if (!parts.length) {
   node.textContent = text;
   return;
  }
  if (last < text.length) parts.push(text.slice(last));
  for (const part of parts) {
   if (typeof part === 'string') {
    const textNode = document.createTextNode ? document.createTextNode(part) : part;
    node.append(textNode);
   } else {
    node.append(part);
   }
  }
 }
 function tableRow(tag, cells, width) {
  // Reserve the entire row before spending any remaining budget on styling.
  budget -= width + 1;
  const row = element('tr');
  for (let i = 0; i < width; i++) {
   const cell = element(tag);
   populateInline(cell, cells[i] ?? '');
   row.append(cell);
  }
  return row;
 }
 while (index < lines.length && budget > 0) {
  const line = lines[index];
  if (blank.test(line)) { index++; continue; }
  const fence = openingFence.exec(line);
  const title = markdownHeading(line);
  const headers = tableHeaders(lines, index);
  if (fence) {
   if (budget < 2) break;
   const info = (fence[2] || '').trim().split(/\s+/)[0] || '';
   const start = ++index;
   while (index < lines.length) {
    const end = closingFence.exec(lines[index]);
    if (end && end[1][0] === fence[1][0] && end[1].length >= fence[1].length) break;
    index++;
   }
   const pre = element('pre');
   if (info && pre.dataset) pre.dataset.lang = info.slice(0, 24);
   const code = rawLines.slice(start, index).join('\n');
   pre.append(element('code', index < lines.length ? code.replace(/\r$/, '') : code));
   nodes.push(pre);
   if (index < lines.length) index++;
   budget -= 2;
  } else if (title) {
   const h = element('h' + Math.min(title.level + 1, 6));
   if (h.dataset) h.dataset.line = String(index + 1);
   populateInline(h, title.label);
   nodes.push(h);
   index++;
   budget--;
  } else if (rule.test(line)) {
   nodes.push(element('hr'));
   index++;
   budget--;
  } else if (headers) {
   if (budget < headers.length + 4) break;
   const table = element('table');
   const thead = element('thead');
   const tbody = element('tbody');
   budget -= 3;
   thead.append(tableRow('th', headers, headers.length));
   table.append(thead);
   index += 2;
   while (index < lines.length && lines[index].includes('|') && !startsBlock(lines[index])) {
    if (budget < headers.length + 1) { budget = 0; break; }
    const cells = splitTableRow(lines[index]);
    // Leave a malformed row in the text instead of dropping extra fields.
    if (!cells || cells.length > headers.length) break;
    tbody.append(tableRow('td', cells, headers.length));
    index++;
   }
   table.append(tbody);
   nodes.push(table);
  } else if (quote.test(line)) {
   const quoted = [];
   while (index < lines.length) {
    const m = quote.exec(lines[index]);
    if (!m) break;
    quoted.push(m[1]);
    index++;
   }
   const bq = element('blockquote');
   populateInline(bq, quoted.join('\n'));
   nodes.push(bq);
   budget--;
  } else if (bullet.test(line)) {
   if (budget < 2) break;
   const list = element('ul');
   nodes.push(list);
   budget--;
   while (index < lines.length && budget > 0) {
    const item = bullet.exec(lines[index]);
    if (!item) break;
    const li = element('li');
    const task = taskPrefix.exec(item[1]);
    if (task) {
     const done = task[1].toLowerCase() === 'x';
     if (li.classList) li.classList.add('md-task', done ? 'md-task-done' : 'md-task-open');
     populateInline(li, `${done ? '☑' : '☐'} ${task[2]}`);
    } else {
     populateInline(li, item[1]);
    }
    list.append(li);
    index++;
    budget--;
   }
  } else if (ordered.test(line)) {
   if (budget < 2) break;
   const list = element('ol'), start = index;
   nodes.push(list);
   budget--;
   while (index < lines.length && budget > 0) {
    const item = ordered.exec(lines[index]);
    if (!item) break;
    if (index === start) list.start = Number(item[1]);
    const li = element('li');
    populateInline(li, item[2]);
    list.append(li);
    index++;
    budget--;
   }
  } else {
   const start = index++;
   while (index < lines.length && !startsBlock(lines[index]) && !tableHeaders(lines, index)) index++;
   const p = element('p');
   populateInline(p, lines.slice(start, index).join('\n'));
   nodes.push(p);
   budget--;
  }
 }
 if (index < lines.length) nodes.push(element('pre', rawLines.slice(index).join('\n')));
 root.replaceChildren(...nodes);
}
