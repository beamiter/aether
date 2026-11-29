// A deliberately small, inert reading view. Never interpret HTML, link
// destinations, image references or fenced languages as DOM or attributes.
const BLOCK_LIMIT = 512;
const heading = /^ {0,3}(#{1,6})[ \t]+(.+)$/;
const bullet = /^ {0,3}[-+*][ \t]+(.+)$/;
const openingFence = /^ {0,3}(\x60{3,}|~{3,})(?:[^\n]*)$/;
const closingFence = /^ {0,3}(\x60{3,}|~{3,})[ \t]*$/;
const blank = /^[ \t]*$/;

export function renderMarkdownPreview(document, root, source) {
 const lines = source.split('\n'), nodes = [];
 let index = 0, budget = BLOCK_LIMIT;
 function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
 }
 while (index < lines.length && budget > 0) {
  const line = lines[index];
  if (blank.test(line)) { index++; continue; }
  const fence = openingFence.exec(line);
  const title = heading.exec(line);
  if (fence) {
   const start = ++index;
   while (index < lines.length) {
    const end = closingFence.exec(lines[index]);
    if (end && end[1][0] === fence[1][0] && end[1].length >= fence[1].length) break;
    index++;
   }
   const pre = element('pre');
   pre.append(element('code', lines.slice(start, index).join('\n')));
   nodes.push(pre);
   if (index < lines.length) index++;
   budget--;
  } else if (title) {
   nodes.push(element('h' + Math.min(title[1].length + 1, 6), title[2]));
   index++;
   budget--;
  } else if (bullet.test(line)) {
   if (budget < 2) break;
   const list = element('ul');
   nodes.push(list);
   budget--;
   while (index < lines.length && budget > 0) {
    const item = bullet.exec(lines[index]);
    if (!item) break;
    list.append(element('li', item[1]));
    index++;
    budget--;
   }
  } else {
   const start = index++;
   while (index < lines.length && !blank.test(lines[index]) && !heading.test(lines[index]) &&
          !bullet.test(lines[index]) && !openingFence.test(lines[index])) index++;
   nodes.push(element('p', lines.slice(start, index).join('\n')));
   budget--;
  }
 }
 if (index < lines.length) nodes.push(element('pre', lines.slice(index).join('\n')));
 root.replaceChildren(...nodes);
}
