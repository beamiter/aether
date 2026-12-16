// A deliberately small, inert reading view. Never interpret HTML, link
// destinations, image references or fenced languages as active DOM or attributes.
const BLOCK_LIMIT = 512;
const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/;
const bullet = /^ {0,3}[-+*][ \t]+(.+)$/;
const taskPrefix = /^\[([ xX])\][ \t]+(.*)$/;
const ordered = /^ {0,3}\d+[.)][ \t]+(.+)$/;
const quote = /^ {0,3}>[ \t]?(.*)$/;
const rule = /^ {0,3}(?:[-*_][ \t]*){3,}$/;
const openingFence = /^ {0,3}(\x60{3,}|~{3,})([^\n]*)$/;
const closingFence = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/;
const tableDivider = /^ {0,3}\|?(?:[ \t]*:?-{3,}:?[ \t]*\|)+[ \t]*:?-{3,}:?[ \t]*\|?[ \t]*$/;
const blank = /^[ \t]*$/;
const inlineToken = /(`[^`\n]+`|\*\*[^*\n]+?\*\*|__[^_\n]+?__|~~[^~\n]+?~~|\*[^*\n]+?\*)/g;

function splitTableRow(line) {
 const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
 return trimmed.split('|').map(cell => cell.trim());
}

function isTableStart(lines, index) {
 if (index + 1 >= lines.length) return false;
 if (!lines[index].includes('|')) return false;
 return tableDivider.test(lines[index + 1]);
}

export function renderMarkdownPreview(document, root, source) {
 const lines = source.split('\n'), nodes = [];
 let index = 0, budget = BLOCK_LIMIT;
 function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
 }
 function populateInline(node, text) {
  // Fast path: preserve exact textContent and create zero extra elements when
  // no inert inline styling markers are present (e.g. plain text or [Link](url)).
  inlineToken.lastIndex = 0;
  if (!inlineToken.test(text) || budget <= 1) {
   node.textContent = text;
   return;
  }
  inlineToken.lastIndex = 0;
  let last = 0;
  let match;
  let hasRich = false;
  const parts = [];
  while ((match = inlineToken.exec(text)) !== null) {
   if (budget <= 1) break;
   const raw = match[0];
   if (match.index > last) parts.push(text.slice(last, match.index));
   let tag = null;
   let inner = '';
   if (raw.startsWith('`') && raw.endsWith('`') && raw.length > 2) {
    tag = 'code'; inner = raw.slice(1, -1);
   } else if ((raw.startsWith('**') && raw.endsWith('**')) || (raw.startsWith('__') && raw.endsWith('__'))) {
    tag = 'strong'; inner = raw.slice(2, -2);
   } else if (raw.startsWith('~~') && raw.endsWith('~~')) {
    tag = 'del'; inner = raw.slice(2, -2);
   } else if (raw.startsWith('*') && raw.endsWith('*') && raw.length > 2) {
    tag = 'em'; inner = raw.slice(1, -1);
   }
   if (tag && inner) {
    parts.push(element(tag, inner));
    budget--;
    hasRich = true;
   } else {
    parts.push(raw);
   }
   last = match.index + raw.length;
  }
  if (!hasRich) {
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
 while (index < lines.length && budget > 0) {
  const line = lines[index];
  if (blank.test(line)) { index++; continue; }
  const fence = openingFence.exec(line);
  const title = heading.exec(line);
  if (fence) {
   const info = (fence[2] || '').trim().split(/\s+/)[0] || '';
   const start = ++index;
   while (index < lines.length) {
    const end = closingFence.exec(lines[index]);
    if (end && end[1][0] === fence[1][0] && end[1].length >= fence[1].length) break;
    index++;
   }
   const pre = element('pre');
   if (info && pre.dataset) pre.dataset.lang = info.slice(0, 24);
   pre.append(element('code', lines.slice(start, index).join('\n')));
   nodes.push(pre);
   if (index < lines.length) index++;
   budget--;
  } else if (title) {
   const h = element('h' + Math.min(title[1].length + 1, 6));
   if (h.dataset) h.dataset.line = String(index + 1);
   populateInline(h, title[2]);
   nodes.push(h);
   index++;
   budget--;
  } else if (rule.test(line)) {
   nodes.push(element('hr'));
   index++;
   budget--;
  } else if (isTableStart(lines, index)) {
   const headers = splitTableRow(line);
   if (budget < headers.length + 3) break;
   const table = element('table');
   const thead = element('thead');
   const headRow = element('tr');
   budget -= 3;
   for (const cell of headers) {
    if (budget <= 0) break;
    const th = element('th');
    budget--;
    populateInline(th, cell);
    headRow.append(th);
   }
   thead.append(headRow);
   table.append(thead);
   const tbody = element('tbody');
   index += 2;
   while (index < lines.length && budget > 2 && !blank.test(lines[index]) && lines[index].includes('|')) {
    const cells = splitTableRow(lines[index]);
    const tr = element('tr');
    budget--;
    for (let c = 0; c < headers.length && budget > 0; c++) {
     const td = element('td');
     budget--;
     populateInline(td, cells[c] ?? '');
     tr.append(td);
    }
    tbody.append(tr);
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
   const list = element('ol');
   nodes.push(list);
   budget--;
   while (index < lines.length && budget > 0) {
    const item = ordered.exec(lines[index]);
    if (!item) break;
    const li = element('li');
    populateInline(li, item[1]);
    list.append(li);
    index++;
    budget--;
   }
  } else {
   const start = index++;
   while (index < lines.length && !blank.test(lines[index]) && !heading.test(lines[index]) &&
          !bullet.test(lines[index]) && !ordered.test(lines[index]) && !quote.test(lines[index]) &&
          !rule.test(lines[index]) && !openingFence.test(lines[index]) && !isTableStart(lines, index)) index++;
   const p = element('p');
   populateInline(p, lines.slice(start, index).join('\n'));
   nodes.push(p);
   budget--;
  }
 }
 if (index < lines.length) nodes.push(element('pre', lines.slice(index).join('\n')));
 root.replaceChildren(...nodes);
}
