import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {renderMarkdownPreview} from '../web/file-preview-markdown.js';
import {detectLanguage, extractOutline} from '../web/file-preview-syntax.js';

function preview(){
 const doc = {
  createElement(tag){
   return {
    tag, dataset:{}, children:[],
    append(...items){ this.children.push(...items); },
    replaceChildren(...items){ this.children = items; },
    get textContent(){ return this.children.map(item => typeof item === 'string' ? item : item.textContent).join(''); },
    set textContent(text){ this.children = [text]; },
   };
  },
 };
 const root = doc.createElement('div');
 return input => {
  renderMarkdownPreview(doc, root, input);
  const nodes = [];
  function collect(parent){
   for(const child of parent.children){
    if(typeof child === 'string') continue;
    nodes.push(child);
    collect(child);
   }
  }
  collect(root);
  return {root, nodes, tags:tag => nodes.filter(n => n.tag === tag)};
 };
}

test('Markdown tables keep escaped pipes, shell pipelines and the entire last cell', () => {
 const render = preview();
 const source = [
  '| Tool \\| Name | Result |', '|:---|---:|',
  '| A\\|B | 完成 |', '| \x60echo hi | wc -c\x60 | **success** |',
  '| \x60echo hi \\| wc -c\x60 | \x60last\\|\x60 |',
  '| [doc](a(1)|b__c__d) | saved |',
  'slashes\\\\| final', 'last | escaped\\|',
 ].join('\n');
 const {tags} = render(source);
 assert.deepEqual(tags('th').map(x => x.textContent), ['Tool | Name', 'Result']);
 assert.deepEqual(tags('td').map(x => x.textContent),
  ['A|B', '完成', 'echo hi | wc -c', 'success', 'echo hi | wc -c', 'last|',
   '[doc](a(1)|b__c__d)', 'saved', 'slashes\\\\', 'final', 'last', 'escaped|']);
 assert.equal(tags('strong').length, 1);
 assert.equal(tags('code').length, 3);
});

test('repeated Markdown previews keep native table headers and limit the resize fix to screens', () => {
 const render = preview();
 const source = 'Name | Status\n---|---\nTest | Ready\n\n'.repeat(43);
 for (let i = 0; i < 3; i++) {
  const {tags} = render(source);
  assert.equal(tags('table').length, 43);
  for (const table of tags('table')) {
   const [head, body] = table.children;
   assert.equal(head.tag, 'thead');
   assert.equal(body.tag, 'tbody');
   assert.deepEqual(head.children[0].children.map(cell => [cell.tag, cell.textContent]),
    [['th', 'Name'], ['th', 'Status']]);
  }
  assert.equal(render('Next file').tags('table').length, 0);
 }
 // Chromium computes "auto" on screen with or without this override.
 // Check that the explicit declaration survives without timing the engine in CI.
 const style = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
 assert.match(style, /@media\s+screen\s*\{\s*#preview-markdown\s+thead\s*\{[^}]*\bbreak-inside:\s*auto\b/);
});

test('fenced Markdown preserves ASCII columns and inherits the preview code font', () => {
 const columns = '| iiiiii |\n| WWWWWW |';
 const {tags} = preview()('~~~text\n' + columns + '\n~~~');
 const [code] = tags('pre')[0].children;
 assert.equal(code.tag, 'code');
 assert.equal(code.textContent, columns);
 const style = readFileSync(new URL('../web/style.css', import.meta.url), 'utf8');
 const pre = style.match(/#preview-markdown pre\s*\{([^}]+)\}/)?.[1];
 const child = style.match(/#preview-markdown pre > code\s*\{([^}]+)\}/)?.[1];
 assert.match(pre, /var\(--terminal-font-family,\s*monospace\)/);
 assert.match(child, /font-family:\s*inherit;/);
});

test('a malformed table cannot discard extra fields or consume a new Markdown block', () => {
 const render = preview();
 const prefix = '| Key | Value |\n|---|---|\n| name | A |\n';
 const overflow = '| unexpected | extra | KEEP_ME |';
 assert.ok(render(prefix + overflow).root.textContent.includes(overflow));
 const mismatch = '| a | b | c |\n|---|---|\n| x | y | z |';
 assert.equal(render(mismatch).tags('table').length, 0);
 for(const [line, tag] of [
  ['> left | right', 'blockquote'], ['- left | right', 'ul'], ['7. left | right', 'ol'],
  ['Use \x60left | right\x60 here.', 'p'],
  ['~~~ text | sample\nleft | right\n~~~', 'pre'],
 ]){
  const {root, tags} = render(prefix + line);
  assert.equal(tags('tr').length, 2);
  assert.equal(root.children.at(-1).tag, tag);
 }
});

test('table-adjacent headings stay addressable by the exact source lines used by Outline', () => {
 const render = preview(), lang = detectLanguage('readme.md');
 const lines = [
  '# Intro ###', '| A | B |', '|---|---|', '| x | y |', '## 第二节 | Summary  ###  ',
  '~~~', '# not a title', '~~~', '### C#', '#### Ticket #42',
 ];
 const source = lines.join('\n');
 const {nodes} = render(source);
 assert.deepEqual(nodes.filter(n => n.dataset.line).map(n => [Number(n.dataset.line), n.textContent]),
  extractOutline(source, lang).map(({line, label}) => [line, label]));
 assert.deepEqual(nodes.filter(n => n.dataset.line).map(n => n.textContent),
  ['Intro', '第二节 | Summary', 'C#', 'Ticket #42']);
 const padded = '# Title' + ' '.repeat(16384) + 'end ##';
 assert.equal(extractOutline(padded, lang)[0].label, padded.slice(2, -3));
 assert.equal(render(padded).tags('h2')[0].textContent, padded.slice(2, -3));
});

test('ordered lists start at the written number and long numbers stay text', () => {
 const render = preview();
 for(const start of [0, 7, 312]){
  const {tags} = render(start + '. first\n' + (start + 1) + '. second');
  assert.equal(tags('ol')[0].start, start);
  assert.deepEqual(tags('li').map(x => x.textContent), ['first', 'second']);
 }
 const literal = '12345678901234567890. account';
 assert.equal(render(literal).root.textContent, literal);
});

test('raw CRLF input keeps fence boundaries and the original line breaks inside code', () => {
 const source = ['# Windows', '', '~~~js', 'const x = 1;', '# literal', '~~~', '', '## End ##'].join('\r\n');
 const {nodes, tags} = preview()(source);
 assert.deepEqual(nodes.filter(n => n.dataset.line).map(n => [n.dataset.line, n.textContent]),
  [['1', 'Windows'], ['8', 'End']]);
 assert.equal(tags('code')[0].textContent, 'const x = 1;\r\n# literal');
});

test('links and images retain literal destinations without active DOM or styling inside URLs', () => {
 const render = preview();
 const literal = '[Doc](https://example.invalid/a__b__c.png) ![img](./pic(1)_**photo**.png) <img src="bad">';
 const {root, nodes} = render('**Read** ' + literal + ' ~~later~~');
 assert.equal(root.textContent, 'Read ' + literal + ' later');
 assert.deepEqual(nodes.map(n => n.tag), ['p', 'strong', 'del']);
 const incomplete = '[x]('.repeat(64000);
 assert.equal(render(incomplete).root.textContent, incomplete);
});

test('balanced and escaped link destinations keep their punctuation and cannot close outer emphasis', () => {
 const render = preview();
 const deep = '[lib](doc(foo(bar))__init__.py)';
 const escaped = '[lib](https://example.invalid/foo\\)__init__.py)';
 const {root, nodes} = render('**Read** ' + deep + ' and ' + escaped + ' ~~later~~');
 assert.equal(root.textContent, 'Read ' + deep + ' and ' + escaped + ' later');
 assert.deepEqual(nodes.map(node => node.tag), ['p', 'strong', 'del']);
 const glob = '[lib](https://example.invalid/file*.txt)';
 assert.equal(render('*Check ' + glob + ' now*').root.textContent, 'Check ' + glob + ' now');
 const linked = render('**' + deep + '** then **fine**');
 assert.deepEqual(linked.tags('strong').map(node => node.textContent), [deep, 'fine']);
 const nested = '[lib](' + '('.repeat(110000) + '__init__' + ')'.repeat(110001);
 assert.equal(render(nested).root.textContent, nested);
});

test('table and inline rendering agree on double backticks and nested destinations containing pipes', () => {
 const render = preview(), ticks = '\x60\x60';
 const code = 'render \x60a | b\x60 **literally**';
 const url = '[lib](doc(foo(bar))|__init__.py)';
 const row = ticks + code + ticks + ' | ' + url;
 const {tags} = render('Input | Link\n---|---\n' + row);
 assert.deepEqual(tags('td').map(cell => cell.textContent), [code, url]);
 assert.deepEqual(tags('code').map(node => node.textContent), [code]);
 assert.equal(tags('strong').length, 0);
 assert.equal(render('Run ' + ticks + code + ticks + ' **now**').root.textContent, 'Run ' + code + ' now');
});

test('a table row is complete or remains in the text tail when formatting hits its bound', () => {
 const render = preview();
 for(const width of [2, 3, 6, 7, 10]){
  const rows = Array.from({length:180}, (_, i) => '| A '.repeat(width - 1) + '| END_' + i + '! |');
  const source = ['| Name '.repeat(width) + '|', '|---'.repeat(width) + '|', ...rows].join('\n');
  const {root, nodes, tags} = render(source);
  assert.ok(nodes.length <= 513);
  assert.ok(tags('tr').every(row => row.children.length === width));
  assert.deepEqual(root.textContent.match(/END_\d+!/g), rows.map((_, i) => 'END_' + i + '!'));
 }
 const dense = ' **mark**'.repeat(520);
 for(const row of [dense + ' | B | END!', 'A | B | END!']){
  const header = row.startsWith('A') ? dense : 'Head';
  const {nodes, tags, root} = render(header + ' | B | C\n---|---|---\n' + row + '\n\n## Tail');
  assert.ok(nodes.length <= 513);
  assert.equal(tags('th').length, 3);
  assert.ok(root.textContent.includes('END!'));
  assert.ok(root.textContent.endsWith('Tail'));
 }
});

test('repeated dense previews keep the element bound and restore a fresh document', () => {
 const render = preview();
 const fenced = '~~~js\nconst n = 1;\n~~~\n'.repeat(600) + 'LAST';
 const wide = '|A'.repeat(120000) + '|\n|---|---|\nLAST';
 for(const source of [fenced, wide, fenced]){
  const {nodes, root} = render(source);
  assert.ok(nodes.length <= 513);
  assert.ok(root.textContent.endsWith('LAST'));
  const reset = render('## Clean\n\n**ok**');
  assert.deepEqual(reset.nodes.map(n => n.tag), ['h3', 'p', 'strong']);
  assert.equal(reset.root.textContent, 'Cleanok');
 }
});
