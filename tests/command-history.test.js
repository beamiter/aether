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
  const document = {createElement: element, querySelector(id) { if (!controls.has(id)) controls.set(id, element()); return controls.get(id); }, addEventListener() {}};
  const owner = {session: 'source', epoch: 1, generation: 1};
  let current = {owner, prompt: '5'};
  const insertions = [];
  const picker = installCommandHistory(document, {context: () => current, invoke,
    insert: async (selection, target, receipt) => { insertions.push({selection, target}); receipt(null); },
    returnToTerminal() {}, announce() {},
  });
  return {control: name => document.querySelector(`#command-history-${name}`), insertions,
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
