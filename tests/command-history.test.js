import test from 'node:test';
import assert from 'node:assert/strict';
import {fuzzyHistoryMatch, installCommandHistory} from '../web/command-history.js';

test('history fuzzy matching scans the full command and handles Unicode case folding', () => {
  assert.equal(fuzzyHistoryMatch('printf Café history', 'pCAFÉhi'), true);
  assert.equal(fuzzyHistoryMatch('printf Café history', 'not found'), false);
  assert.equal(fuzzyHistoryMatch('x'.repeat(2000) + 'needle', 'needle'), true);
});
function element() {
  return {handlers: {}, children: [], value: '', options: [], textContent: '',
    addEventListener(name, fn) { this.handlers[name] = fn; },
    replaceChildren() { this.children = []; this.options = []; },
    append(...children) { this.children.push(...children); this.options.push(...children); },
    focus() {}, showModal() { this.open = true; }, close() { this.open = false; },
  };
}
function setup(invoke) {
  const controls = new Map();
  let focused = null;
  function createElement() {
    const node = element();
    node.focus = () => { focused = node; };
    return node;
  }
  const document = {createElement, querySelector(id) { if (!controls.has(id)) controls.set(id, createElement()); return controls.get(id); }, addEventListener() {}};
  const control = name => document.querySelector(name ? `#command-history-${name}` : '#command-history');
  const results = control('results');
  results.querySelectorAll = () => results.children.map(item => item.children[0]).filter(button => !button.disabled);
  const owner = {session: 'source', epoch: 1, generation: 1};
  let current = {owner, prompt: '5'};
  const insertions = [];
  const picker = installCommandHistory(document, {context: () => current, invoke,
    insert: async (selection, target, receipt) => { insertions.push({selection, target}); receipt(null); },
    returnToTerminal() {}, announce() {},
  });
  return {control, insertions, focused: () => focused,
    key(key, extra = {}) {
      const event = {key, target: focused, preventDefault() { this.defaultPrevented = true; }, ...extra};
      control('').handlers.keydown(event);
      return event.defaultPrevented === true;
    },
    rotate() { current = {owner: {...owner, generation: 2}, prompt: '6'}; picker.updateOwner(); }};
}
const row = {id: 7, command: 'printf Café', cwd: '/project', exitCode: 0, endTimeMs: 10};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('history loading preserves edited query and insertion sends the exact native record identity', async () => {
  let resolve;
  const h = setup(() => new Promise(done => { resolve = done; }));
  h.control('open').handlers.click(); await tick();
  h.control('query').value = 'pCAF'; h.control('query').handlers.input();
  assert.equal(h.control('results').children.length, 0);
  resolve({catalogId: 'catalog', rows: [row], diagnostics: []}); await tick();
  assert.equal(h.control('query').value, 'pCAF');
  assert.equal(h.control('results').children.length, 1);
  await h.control('results').children[0].children[0].handlers.click();
  assert.deepEqual(h.insertions[0].selection, {catalogId: 'catalog', recordId: 7});
  assert.equal(h.insertions[0].target.session, 'source');
});

test('late loading and stale row clicks cannot cross to a new source prompt', async () => {
  let resolve;
  const h = setup(() => new Promise(done => { resolve = done; }));
  h.control('open').handlers.click(); await tick();
  h.rotate();
  resolve({catalogId: 'catalog', rows: [row], diagnostics: []}); await tick();
  assert.equal(h.control('results').children.length, 0);
  assert.equal(h.insertions.length, 0);
});


test('a stale row from an older catalog cannot recall a different record after reload', async () => {
  let request = 0;
  const h = setup(async () => ({catalogId: `catalog-${++request}`, rows: [{...row, command: request === 1 ? 'old command' : 'new command'}], diagnostics: []}));
  h.control('open').handlers.click(); await tick();
  const oldButton = h.control('results').children[0].children[0];
  h.control('retry').handlers.click(); await tick();
  assert.equal(h.control('results').children[0].children[0].textContent, 'new command');
  await oldButton.handlers.click();
  assert.equal(h.insertions.length, 0);
});

test('history arrows browse enabled results and Enter keeps the focused result’s native activation', async () => {
  const h = setup(async () => ({catalogId: 'catalog', rows: [row, {...row, id: 8, command: 'printf second'}], diagnostics: []}));
  const query = h.control('query');
  h.control('open').handlers.click();
  assert.equal(h.key('ArrowDown'), false);
  await tick();
  const [first, second] = h.control('results').querySelectorAll();
  assert.equal(h.key('ArrowDown', {isComposing: true}), false);
  assert.equal(h.key('ArrowDown', {shiftKey: true}), false);
  assert.equal(h.focused(), query);
  assert(h.key('ArrowDown'));
  assert.equal(h.focused(), first);
  assert(h.key('ArrowDown'));
  assert.equal(h.focused(), second);
  assert(h.key('ArrowDown'));
  assert.equal(h.focused(), second);
  assert(h.key('ArrowUp'));
  assert.equal(h.focused(), first);
  assert(h.key('ArrowUp'));
  assert.equal(h.focused(), query);
  const outcome = h.control('outcome');
  outcome.focus();
  assert.equal(h.key('ArrowDown'), false);
  assert.equal(h.focused(), outcome);
  query.focus();
  h.key('ArrowDown'); h.key('ArrowDown');
  assert.equal(h.key('Enter'), false);
  await h.focused().handlers.click();
  assert.deepEqual(h.insertions[0].selection, {catalogId: 'catalog', recordId: 8});
});
