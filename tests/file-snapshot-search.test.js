import assert from 'node:assert/strict';
import test from 'node:test';
import {installSnapshotSearch} from '../web/file-snapshot-search.js';
import {indexSourceText} from '../web/file-preview-source.js';

function snapshot(value) {
  const fields = new Map();
  function element() {
    const handlers = new Map();
    return {
      nodeType: 1, value: '', checked: false, children: [],
      addEventListener(type, fn) { handlers.set(type, fn); },
      fire(type, event = {}) { handlers.get(type)?.(event); },
      focus() { document.activeElement = this; },
      select() { this.selected = true; },
      replaceChildren(...nodes) { this.children = nodes; },
      set textContent(text) { this.children = [text]; },
      get textContent() { return this.children.map(child => child.textContent ?? child).join(''); },
    };
  }
  const document = {
    createElement: element,
    getElementById(id) {
      if (!fields.has(id)) fields.set(id, element());
      return fields.get(id);
    },
  };
  const get = id => document.getElementById('files-' + id);
  const search = installSnapshotSearch(document);
  search.show(value);
  function type(id, text) {
    get(id).value = text;
    get(id).fire('input');
  }
  function key(id, key, modifiers = {}) {
    let prevented = false;
    get('snapshot').fire('keydown', {target: get(id), key, ...modifiers,
      preventDefault() { prevented = true; }, stopPropagation() {}});
    return prevented;
  }
  const mark = () => get('text').children.find(child => child.nodeType === 1);
  return {get, search, document, type, key, mark, status: () => get('find-status').textContent};
}

test('Files uses raw snapshot offsets with CRLF, trailing empty lines and Unicode columns', () => {
  const raw = 'a🙂\r\n\r\n文\u200dX\n';
  const source = indexSourceText(raw);
  assert.equal(source.text, raw);
  assert.equal(source.lineCount, 4);
  assert.equal(source.line(1), 'a🙂');
  assert.equal(source.line(2), '');
  assert.equal(source.line(3), '文\u200dX');
  assert.equal(source.line(4), '');
  assert.equal(source.columnRange(1, 3), null);
  assert.deepEqual(source.find('文', false).hits, [{line: 3, start: 7, end: 8}]);
  const {get, key, type, mark} = snapshot(raw);
  for (const [where, text] of [['1：2', '🙂'], ['2', ''], ['3:3', 'X'], ['4', '']]) {
    type('goto-line', where);
    assert.ok(key('goto-line', 'Enter'));
    assert.equal(mark().textContent, text);
    assert.equal(get('text').textContent, raw);
  }
});

test('Find wraps in both directions and clearing a search returns to the explicit column', () => {
  const {document, key, type, get, mark, status} = snapshot('Hit\nhit myhit Hit');
  assert.ok(key('text', 'g', {ctrlKey: true}));
  assert.equal(document.activeElement, get('goto-line'));
  type('goto-line', '2:2');
  get('goto').fire('click');
  assert.equal(mark().textContent, 'i');
  key('text', 'f', {ctrlKey: true});
  assert.equal(document.activeElement, get('find'));
  type('find', 'hit');
  assert.equal(status(), 'Match 2 of 4 · Line 2');
  key('find', 'F3', {shiftKey: true});
  assert.equal(status(), 'Match 1 of 4 · Line 1');
  key('find', 'Enter', {shiftKey: true});
  assert.equal(status(), 'Match 4 of 4 · Line 2');
  get('find-next').fire('click');
  assert.equal(status(), 'Match 1 of 4 · Line 1');
  for (const id of ['whole-word', 'match-case']) {
    get(id).checked = true;
    get(id).fire('change');
  }
  assert.equal(status(), 'Match 1 of 1 · Line 2');
  key('find', 'Escape');
  assert.equal(mark().textContent, 'i');
  assert.equal(status(), 'Line 2, column 2');
  assert.equal(document.activeElement, get('text'));
  assert.equal(get('find-next').disabled, true);
});

test('invalid jumps leave the visible hit intact and no matches leave no actionable result', () => {
  const {get, type, mark, status} = snapshot('file.txt\n');
  type('find', '.');
  const original = mark();
  assert.equal(original.textContent, '.');
  for (const loc of ['2:1', '3', '0', '-1', '1:0', '1e2', '1:3:2']) {
    type('goto-line', loc);
    get('goto').fire('click');
    assert.match(status(), /Use line|No column|Choose line/);
    assert.equal(mark(), original);
  }
  type('find', '.*');
  get('find-next').fire('click');
  assert.equal(status(), 'No matches');
  assert.equal(mark(), undefined);
  assert.equal(get('text').textContent, 'file.txt\n');
});

test('preedit, delayed blur and duplicate commits cannot step a stale match or affect another snapshot', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {get, search, type, mark, key, status} = snapshot('中文\n中文');
  type('find', '中文');
  key('find', 'F3');
  const active = mark();
  const field = get('find');
  field.fire('compositionstart');
  type('find', 'zhong');
  field.fire('compositionend', {data: ''});
  assert.equal(key('find', 'F3'), false);
  assert.ok(get('find-next').disabled);
  type('find', '中文');
  t.mock.timers.tick(180);
  field.fire('input');
  assert.equal(mark(), active);
  assert.equal(status(), 'Match 2 of 2 · Line 2');
  field.fire('compositionstart');
  type('find', 'new');
  field.fire('blur');
  search.show('new');
  t.mock.timers.tick(200);
  assert.equal(field.value, '');
  assert.equal(mark(), undefined);
  assert.equal(status(), '1 line');
  assert.equal(get('text').textContent, 'new');
  search.clear();
  assert.equal(status(), '');
  assert.equal(get('text').textContent, '');
});

test('dense previews bound matches, keep a single mark and reset scroll for the next file', () => {
  const raw = 'x'.repeat(262144);
  const {get, search, type, mark, key, status} = snapshot(raw);
  type('find', 'x');
  key('find', 'F3', {shiftKey: true});
  assert.equal(status(), 'Match 4096 of 4096+ · Line 1');
  assert.equal(mark().textContent, 'x');
  assert.equal(get('text').children.length, 3);
  assert.equal(get('text').textContent, raw);
  get('text').scrollLeft = get('text').scrollTop = 100;
  search.show('');
  assert.equal(get('text').scrollLeft, 0);
  assert.equal(get('text').scrollTop, 0);
  assert.equal(get('find').value, '');
  assert.equal(mark(), undefined);
});
