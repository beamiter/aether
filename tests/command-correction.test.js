import test from 'node:test';
import assert from 'node:assert/strict';
import {installCommandCorrection} from '../web/command-correction.js';

function fixture(invoke) {
  const elements = new Map();
  const document = {querySelector(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      handlers: {}, value: '', textContent: '', checked: false, disabled: false, open: false,
      addEventListener(name, callback) { this.handlers[name] = callback; },
      showModal() { this.open = true; }, close() { this.open = false; },
    });
    return elements.get(selector);
  }};
  let owner = {session: 'one', epoch: 1, generation: 1};
  const ui = installCommandCorrection(document, {invoke, getOwner: () => owner}, {getItem: () => null, setItem() {}});
  return {ui, document, owner, setOwner: next => { owner = next; }, el: selector => document.querySelector(selector)};
}
const block = {sequence: '1', revision: 'a'.repeat(64), command: 'git statsu'};
const proposal = {id: 'proposal', command: 'git status', title: 'Target suggestion', evidence: 'target output', message: 'Check the spelling.', risk: null};
const tick = () => new Promise(resolve => setImmediate(resolve));

async function enable(h) {
  h.el('#command-correction-enabled').checked = true;
  h.el('#command-correction-enabled').handlers.change();
  await tick();
}

test('corrections require opt-in, bind to source, and only insert after explicit review', async () => {
  const calls = [];
  const h = fixture(async (name, args) => {
    calls.push({name, args});
    if (name === 'request_command_correction') return proposal;
    if (name === 'inspect_correction_draft') return {risk: null};
  });
  h.ui.offer(block, h.owner);
  assert.equal(h.el('#command-correction-request').disabled, true);
  await enable(h);
  await h.el('#command-correction-request').handlers.click();
  await tick();
  assert.equal(h.el('#command-correction-draft').value, 'git status');
  assert.equal(calls.filter(call => call.name === 'insert_command_correction').length, 0);
  await h.el('#command-correction-form').handlers.submit({preventDefault() {}});
  const inserted = calls.filter(call => call.name === 'insert_command_correction');
  assert.equal(inserted.length, 1);
  assert.deepEqual(inserted[0].args, {owner: h.owner, id: 'proposal', draft: 'git status'});
  await h.el('#command-correction-form').handlers.submit({preventDefault() {}});
  assert.equal(calls.filter(call => call.name === 'insert_command_correction').length, 1);
  assert.ok(calls.every(call => !['write_shell', 'key_shell', 'paste_shell'].includes(call.name)));
});

test('late results from a previous pane cannot supply a draft or insert into the next pane', async () => {
  let complete;
  const calls = [];
  const h = fixture(async name => {
    calls.push(name);
    if (name === 'request_command_correction') return new Promise(resolve => { complete = resolve; });
  });
  await enable(h);
  h.ui.offer({...block, command: 'git \u202estatus'}, h.owner);
  assert.equal(h.el('#command-correction-original').textContent, 'git \ufffdstatus');
  const pending = h.el('#command-correction-request').handlers.click();
  await tick();
  h.setOwner({session: 'two', epoch: 2, generation: 1});
  complete(proposal);
  await pending;
  assert.equal(h.el('#command-correction-draft').value, '');
  assert.equal(h.el('#command-correction-insert').disabled, true);
  await h.el('#command-correction-form').handlers.submit({preventDefault() {}});
  assert.ok(!calls.includes('insert_command_correction'));
});

test('edited drafts receive shared validation and refreshed destructive warnings', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const h = fixture(async name => {
    if (name === 'request_command_correction') return proposal;
    if (name === 'inspect_correction_draft') return {risk: 'recursive deletion'};
  });
  await enable(h);
  h.ui.offer(block, h.owner);
  await h.el('#command-correction-request').handlers.click();
  await tick();
  h.el('#command-correction-draft').value = 'rm -rf /tmp/example';
  h.el('#command-correction-draft').handlers.input();
  assert.equal(h.el('#command-correction-insert').disabled, true);
  t.mock.timers.tick(200);
  await tick();
  assert.match(h.el('#command-correction-risk').textContent, /destructive: recursive deletion/);
  assert.equal(h.el('#command-correction-insert').disabled, false);
});
