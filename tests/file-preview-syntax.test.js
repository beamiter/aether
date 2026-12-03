import test from 'node:test';
import assert from 'node:assert/strict';
import {detectLanguage, formatByteSize, tokenizeSource} from '../web/file-preview-syntax.js';
import {renderMarkdownPreview} from '../web/file-preview-markdown.js';

test('detectLanguage identifies common code, config, and special filenames', () => {
  assert.equal(detectLanguage('src/main.rs').label, 'Rust');
  assert.equal(detectLanguage('web/app.tsx').label, 'TSX');
  assert.equal(detectLanguage('Cargo.toml').label, 'TOML');
  assert.equal(detectLanguage('Dockerfile').label, 'Dockerfile');
  assert.equal(detectLanguage('Makefile').label, 'Makefile');
  assert.equal(detectLanguage('notes.txt').label, 'Plain Text');
});

test('tokenizeSource preserves exact source text verbatim across languages', () => {
  const samples = [
    ['src/lib.rs', '#[derive(Debug)]\npub fn add(a: usize, b: usize) -> usize { // sum\n    let s = "hi";\n    a + b + 42\n}\n'],
    ['config.json', '{"name": "aether", "count": 3, "ok": true}\n'],
    ['patch.diff', '--- a/x\n+++ b/x\n@@ -1 +1 @@\n-old\n+new\n'],
    ['index.html', '<!-- comment --><div class="box">ok</div>'],
  ];
  for (const [path, src] of samples) {
    const lang = detectLanguage(path);
    const tokens = tokenizeSource(src, lang);
    assert.equal(tokens.map(t => t.text).join(''), src, `roundtrip failed for ${path}`);
    assert.ok(tokens.some(t => t.kind !== null), `expected non-plain tokens for ${path}`);
  }
});

test('formatByteSize formats B, KiB, and MiB clearly', () => {
  assert.equal(formatByteSize(512), '512 B');
  assert.equal(formatByteSize(2048), '2.0 KiB');
  assert.equal(formatByteSize(2 * 1024 * 1024), '2.00 MiB');
});

test('renderMarkdownPreview handles ordered lists, blockquotes, and rules inertly', () => {
  const made = [];
  const doc = {
    createElement(tag) {
      made.push(tag);
      return { tag, children: [], append(child) { this.children.push(child); } };
    }
  };
  const root = { replaceChildren(...children) { this.children = children; } };
  renderMarkdownPreview(doc, root, '> quoted line\n\n---\n\n1. first\n2. second\n');
  assert.deepEqual(made, ['blockquote', 'hr', 'ol', 'li', 'li']);
  assert.equal(root.children[0].textContent, 'quoted line');
  assert.equal(root.children[2].children[1].textContent, 'second');
});
