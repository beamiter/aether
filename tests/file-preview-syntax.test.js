import test from 'node:test';
import assert from 'node:assert/strict';
import {detectLanguage, extractOutline, formatByteSize, isMarkdownPath, renderHighlightedSource, tokenizeSource} from '../web/file-preview-syntax.js';
import {renderMarkdownPreview} from '../web/file-preview-markdown.js';
import {sourceDocument} from '../web/file-preview-source.js';
import {createFilePreview} from '../web/file-preview.js';

test('detectLanguage identifies common code, config, and special filenames', () => {
  assert.equal(detectLanguage('src/main.rs').label, 'Rust');
  assert.equal(detectLanguage('src/main.rs:42:3').label, 'Rust');
  assert.equal(detectLanguage('web/app.tsx').label, 'TSX');
  assert.equal(detectLanguage('Cargo.toml').label, 'TOML');
  assert.equal(detectLanguage('Dockerfile').label, 'Dockerfile');
  assert.equal(detectLanguage('Makefile').label, 'Makefile');
  assert.equal(detectLanguage('Main.java').label, 'Java');
  assert.equal(detectLanguage('app.kt').label, 'Kotlin');
  assert.equal(detectLanguage('notes.txt').label, 'Plain Text');
  assert.equal(isMarkdownPath('README.md:12:3'), true);
  assert.equal(isMarkdownPath('docs/guide.mdx'), true);
});

test('dense source uses bounded DOM calls and keeps hits across batch boundaries', () => {
  const text = ('1;'.repeat(30) + '1\n').repeat(300), parts = [];
  const fragment = {append(...batch) {
    assert.ok(batch.length <= 16384);
    parts.push(...batch);
  }};
  const document = {createElement: () => ({}), createDocumentFragment: () => fragment};
  let swaps = 0;
  const container = {replaceChildren(node) { swaps++; assert.equal(node, fragment); }};
  const activate = renderHighlightedSource(document, container, text, detectLanguage('sample.ts'),
    [{start: 16383, end: 16385}]);
  activate(0);
  assert.equal(swaps, 1);
  assert.equal(parts.map(part => part.textContent ?? part).join(''), text);
  assert.deepEqual(parts.filter(part => part.className === 'preview-hit preview-hit-active')
    .map(part => part.textContent), [';', '1']);
});

test('dense single lines use plain text without losing surrounding syntax or search offsets', () => {
  const lang = detectLanguage('sample.ts'), dense = '1;'.repeat(65536);
  assert.deepEqual(tokenizeSource(dense, lang), [{kind: null, text: dense}]);
  const prefix = 'const x = 1; /* comment\nend */', suffix = '\nconst y = 2;';
  const text = prefix + dense + suffix, tokens = tokenizeSource(text, lang);
  assert.equal(tokens.map(token => token.text).join(''), text);
  assert.deepEqual(tokens.filter(token => token.kind === 'keyword').map(token => token.text), ['const', 'const']);
  assert.ok(tokens.some(token => token.kind === 'comment' && token.text === '/* comment\nend */'));
  const start = prefix.length + dense.length - 4;
  const container = {replaceChildren(...nodes) { this.nodes = nodes; }};
  const activate = renderHighlightedSource({createElement: () => ({})}, container, text, lang,
    [{start, end: start + 2}], -1, tokens);
  activate(0);
  assert.ok(container.nodes.length < 32);
  const active = container.nodes.findIndex(node => node.className === 'preview-hit preview-hit-active');
  assert.equal(container.nodes[active].textContent, '1;');
  assert.equal(container.nodes.slice(0, active).map(node => node.textContent ?? node).join(''), text.slice(0, start));
});

test('tokenizeSource preserves exact source text verbatim across languages', () => {
  const samples = [
    ['src/lib.rs', '#[derive(Debug)]\n/* outer /* inner */ */\npub fn add(a: usize, b: usize) -> usize { // sum\n    let s = r#"raw "hi""#;\n    a + b + 42\n}\n'],
    ['script.py', '"""\nmulti-line\ndocstring\n"""\n@dec\ndef run():\n    return 1\n'],
    ['app.js', 'const re = /https?:\\/\\//g; // real comment\nconst tpl = `a\nb`;\n'],
    ['style.css', ':root { --accent-color: #fff; color: red; }\n'],
    ['config.json', '{"name": "aether", "count": 3, "ok": true}\n'],
    ['patch.diff', '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n'],
    ['index.html', '<!-- comment --><div title="a > b" class="box">ok</div>'],
    ['README.md', '# Title\n\n```rust\npub fn hi() {}\n```\n'],
  ];
  for (const [path, src] of samples) {
    const lang = detectLanguage(path);
    const tokens = tokenizeSource(src, lang);
    assert.equal(tokens.map(t => t.text).join(''), src, `roundtrip failed for ${path}`);
    assert.ok(tokens.some(t => t.kind !== null), `expected non-plain tokens for ${path}`);
  }
  // Ensure JS regex literal does not swallow the rest of the line as a comment.
  const jsTokens = tokenizeSource('const re = /https?:\\/\\//g; // end', detectLanguage('a.js'));
  assert.ok(jsTokens.some(t => t.kind === 'string' && t.text.includes('/https?')));
  assert.ok(jsTokens.some(t => t.kind === 'comment' && t.text === '// end'));
  // Ensure fenced Rust inside Markdown highlights keywords.
  const mdTokens = tokenizeSource('```rust\npub fn hi() {}\n```', detectLanguage('README.md'));
  assert.ok(mdTokens.some(t => t.kind === 'keyword' && t.text === 'pub'));
});

test('extractOutline finds Markdown headings and code symbols accurately', () => {
  const mdOutline = extractOutline('# Intro\n```sh\n# not a heading\n```\n## Details\n### Deep', detectLanguage('README.md'));
  assert.deepEqual(mdOutline.map(x => [x.line, x.level, x.label]), [
    [1, 1, 'Intro'],
    [5, 2, 'Details'],
    [6, 3, 'Deep'],
  ]);
  const rsOutline = extractOutline('pub struct App {}\npub async fn start() {}\nimpl App {\n  fn helper() {}\n}', detectLanguage('main.rs'));
  assert.deepEqual(rsOutline.map(x => [x.line, x.label]), [
    [1, 'struct App'],
    [2, 'fn start'],
    [3, 'impl App'],
    [4, 'fn helper'],
  ]);
});

test('sourceDocument wholeWord find respects Unicode word boundaries', () => {
  const doc = sourceDocument('cat catalog _cat cat-1');
  const all = doc.find('cat', true, false);
  const exact = doc.find('cat', true, true);
  assert.equal(all.hits.length, 4);
  assert.equal(exact.hits.length, 2);
});

test('file-preview admits expanded text/source extensions and Makefiles', () => {
  const errors = [];
  const api = createFilePreview({render() {}, onError: e => errors.push(e)});
  const list = [
    {webkitRelativePath: 'proj/main.go', size: 10},
    {webkitRelativePath: 'proj/query.sql', size: 10},
    {webkitRelativePath: 'proj/Makefile', size: 10},
    {webkitRelativePath: 'proj/Dockerfile', size: 10},
    {webkitRelativePath: 'proj/photo.gif', size: 10},
  ];
  assert.deepEqual(api.select(list), ['Dockerfile', 'Makefile', 'main.go', 'query.sql']);
  assert.equal(errors.length, 0);
});

test('formatByteSize formats B, KiB, and MiB clearly', () => {
  assert.equal(formatByteSize(512), '512 B');
  assert.equal(formatByteSize(2048), '2.0 KiB');
  assert.equal(formatByteSize(2 * 1024 * 1024), '2.00 MiB');
});

test('renderMarkdownPreview handles ordered lists, blockquotes, rules, tables, tasks, and inline styles inertly', () => {
  const made = [];
  const doc = {
    createElement(tag) {
      made.push(tag);
      return { tag, children: [], dataset: {}, append(child) { this.children.push(child); } };
    }
  };
  const root = { replaceChildren(...children) { this.children = children; } };
  renderMarkdownPreview(doc, root, '> quoted line\n\n---\n\n1. first\n2. second\n');
  assert.deepEqual(made, ['blockquote', 'hr', 'ol', 'li', 'li']);
  assert.equal(root.children[0].textContent, 'quoted line');
  assert.equal(root.children[2].children[1].textContent, 'second');

  made.length = 0;
  renderMarkdownPreview(doc, root, '| Key | Val |\n|---|---|\n| **a** | `b` |\n\n- [x] done\n- [ ] todo\n');
  assert.ok(made.includes('table'));
  assert.ok(made.includes('strong'));
  assert.ok(made.includes('code'));
  assert.ok(!made.includes('a') && !made.includes('img'));
});
