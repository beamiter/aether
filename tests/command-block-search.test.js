import test from 'node:test';
import assert from 'node:assert/strict';
import {installBlockSearch} from '../web/command-block-search.js';

function fixture() {
  const el = () => ({
    value: '', disabled: true, children: [], events: {},
    addEventListener(name, fn) { this.events[name] = fn; },
    replaceChildren() { this.children = []; },
    append(item) { this.children.push(item); },
    contains(item) { return item === this || this.children.some(child => child.contains(item)); },
    click() { return this.events.click?.(); },
    focus() {},
    setSelectionRange(start, end) { this.selection = [start, end]; },
    scrollIntoView() {},
  });
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, el());
    return elements.get(id);
  };
  const status = get('#command-block-search-status');
  const form = get('#command-block-search'), input = get('#command-block-query');
  form.append(input);
  const panel = get('#command-block-panel');
  const prev = get('#command-block-match-previous'), next = get('#command-block-match-next');
  const textareas = [null, el(), el()];
  textareas[1].value = '😀 word'; textareas[2].value = 'word twice';
  const hits = [1, 2].map((sequence, index) => ({
    record: {sequence}, surface: 'output', start: index ? 0 : 3,
    end: index ? 4 : 7, label: 'word',
  }));
  let owner = {}, scans = 0;
  installBlockSearch({querySelector: get, createElement: el}, {
    getOwner: () => owner,
    scan: async () => { scans++; return {hits, scanIncomplete: true}; },
    cardFor: ({sequence}) => ({querySelector: () => textareas[sequence]}),
  });
  const search = async () => {
    input.value = 'word';
    await form.events.submit({preventDefault() {}});
  };
  const press = (target, changes = {}) => {
    const event = {target, key: 'F3', defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, ...changes};
    panel.events.keydown(event);
    return event.defaultPrevented;
  };
  return {status, search, press, form, scans: () => scans, input, textareas, prev, next, changeOwner: () => owner = {},
    results: get('#command-block-matches')};
}

test('walk available command block hits without replaying search or wrapping', async () => {
  const f = fixture();
  await f.search();
  assert.equal(f.prev.disabled, true);
  assert.equal(f.next.disabled, false);
  f.next.click();
  assert.deepEqual(f.textareas[1].selection, [3, 7]);
  assert.match(f.status.textContent, /Match 1 of 2.*scan limit/);
  f.next.click();
  assert.deepEqual(f.textareas[2].selection, [0, 4]);
  assert.equal(f.next.disabled, true);
  assert.equal(f.prev.disabled, false);
  f.prev.click();
  assert.match(f.status.textContent, /Match 1 of 2/);
  assert.equal(f.scans(), 1);
});

test('direct hit click updates navigation, and a changed query or owner retires selection', async () => {
  const f = fixture();
  await f.search();
  f.results.children[1].children[0].click();
  assert.equal(f.next.disabled, true);
  assert.equal(f.prev.disabled, false);
  f.changeOwner();
  f.prev.click();
  assert.equal(f.textareas[1].selection, undefined);
  f.input.events.input();
  assert.equal(f.next.disabled, true);
  assert.equal(f.prev.disabled, true);
});

test('a stale rendered hit keeps navigation without selecting unrelated text', async () => {
  const f = fixture();
  await f.search();
  f.textareas[1].value = 'unrelated';
  f.next.click();
  assert.equal(f.textareas[1].selection, undefined);
  assert.match(f.status.textContent, /Refresh blocks/);
  f.next.click();
  assert.deepEqual(f.textareas[2].selection, [0, 4]);
});

test('F3 and Shift+F3 walk the owned hits from both query and selected output without wrapping', async () => {
  const f = fixture();
  assert.equal(f.press(f.input), false);
  await f.search();
  assert.equal(f.press(f.input), true);
  assert.deepEqual(f.textareas[1].selection, [3, 7]);
  assert.equal(f.press(f.textareas[1]), true);
  assert.deepEqual(f.textareas[2].selection, [0, 4]);
  assert.equal(f.press(f.textareas[2]), true);
  assert.match(f.status.textContent, /Match 2 of 2/);
  assert.equal(f.press(f.textareas[2], {shiftKey: true}), true);
  assert.match(f.status.textContent, /Match 1 of 2/);
  assert.equal(f.press(f.textareas[1], {shiftKey: true}), true);
  assert.match(f.status.textContent, /Match 1 of 2/);
  assert.equal(f.scans(), 1);
});

test('result shortcuts ignore IME, unrelated controls, modified keys, hidden search and retired owners', async () => {
  const f = fixture();
  await f.search();
  for (const changes of [{isComposing: true}, {keyCode: 229}, {ctrlKey: true}, {altKey: true},
    {metaKey: true}, {key: 'F4'}]) {
    assert.equal(f.press(f.input, changes), false);
  }
  assert.equal(f.press(f.textareas[1]), false);
  assert.equal(f.textareas[1].selection, undefined);
  f.form.hidden = true;
  assert.equal(f.press(f.input), false);
  f.form.hidden = false;
  f.changeOwner();
  assert.equal(f.press(f.input), false);
});
