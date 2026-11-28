import test from 'node:test';
import assert from 'node:assert/strict';
import {installBlockSearch} from '../web/command-block-search.js';

function fixture() {
  const el = () => ({
    value: '', disabled: true, children: [], events: {},
    addEventListener(name, fn) { this.events[name] = fn; },
    replaceChildren() { this.children = []; },
    append(item) { this.children.push(item); },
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
  return {status, search, scans: () => scans, input, textareas, prev, next, changeOwner: () => owner = {},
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
