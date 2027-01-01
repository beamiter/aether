import test from 'node:test';
import assert from 'node:assert/strict';
import {installCommandCorrection} from '../web/command-correction.js';

function fixture(invoke, storage = {getItem: () => null, setItem() {}}, holdKey) {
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
  const ui = installCommandCorrection(document, {invoke, getOwner: () => owner, holdKey}, storage);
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

test('closing the correction review cannot send a held Enter to an inserted draft',async()=>{
  const held=[];
  const h=fixture(async name=>{
    if(name==='request_command_correction')return proposal;
    if(name==='inspect_correction_draft')return {risk:null};
  },undefined,event=>held.push(event.code));
  await enable(h);
  h.ui.offer(block,h.owner);
  await h.el('#command-correction-request').handlers.click();
  await tick();
  const dialog=h.el('#command-correction'),draft=h.el('#command-correction-draft');
  const close=h.el('#command-correction-close');
  const press=(target,key,code=key)=>dialog.handlers.keydown({target,key,code,
    preventDefault(){assert.fail('the first key must keep its native action');}});
  press(draft,'Enter');
  press(h.el('#command-correction-insert'),'Enter');
  assert.deepEqual(held,[]);
  await h.el('#command-correction-form').handlers.submit({preventDefault(){}});
  assert.match(h.el('#command-correction-status').textContent,/inserted/);
  press(close,'Enter','NumpadEnter');
  close.handlers.click();
  assert.equal(dialog.open,false);
  assert.deepEqual(held,['NumpadEnter']);
});

test('permission to share a failure is scoped to the current review and displayed provider',async()=>{
  const calls=[],writes=[];
  const storage={
    getItem:()=>JSON.stringify({enabled:true,share:true}),
    setItem:(_key,value)=>writes.push(JSON.parse(value)),
  };
  const h=fixture(async(name,args)=>{
    assert.equal(name,'configure_command_corrections');
    calls.push(args);
    return {provider:'Ollama (local)',provider_version:'a-unique-provider'};
  },storage);
  h.ui.offer(block,h.owner);
  await tick();
  const share=h.el('#command-correction-share');
  assert.equal(share.checked,false);
  assert.equal(share.disabled,false);
  assert.equal(h.el('#command-correction-provider').textContent,'Ollama (local)');
  share.checked=true;
  share.handlers.change();
  await tick();
  assert.deepEqual(calls.at(-1),{enabled:true,share:true,providerVersion:'a-unique-provider'});
  h.el('#command-correction-close').handlers.click();
  h.ui.offer(block,h.owner);
  await tick();
  assert.equal(share.checked,false);
  assert.deepEqual(calls.at(-1),{enabled:true,share:false});
  assert.ok(writes.length && writes.every(write=>Object.keys(write).join()==='enabled'));
});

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

test('a cancelled native correction keeps the inspected edit and another review submits once', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const requests=[];
  let answer;
  const h=fixture(async(name,args)=>{
    if(name==='request_command_correction')return proposal;
    if(name==='inspect_correction_draft')return {risk:null};
    if(name==='review_command_correction'){
      requests.push(args);
      return new Promise(resolve=>{answer=resolve;});
    }
    assert.equal(name,'configure_command_corrections');
  });
  await enable(h);
  h.ui.offer(block,h.owner);
  await h.el('#command-correction-request').handlers.click();
  await tick();
  const draft=h.el('#command-correction-draft'),confirm=h.el('#command-correction-confirm');
  draft.value='git --version';draft.handlers.input();
  assert.ok(confirm.disabled);
  await confirm.handlers.click();
  assert.equal(requests.length,0);
  t.mock.timers.tick(200);await tick();
  const first=confirm.handlers.click();await confirm.handlers.click();
  assert.equal(requests.length,1);
  assert.ok(confirm.disabled&&draft.disabled&&h.el('#command-correction-insert').disabled);
  answer(false);await first;
  assert.match(h.el('#command-correction-status').textContent,/Cancelled/);
  assert.equal(draft.value,'git --version');
  const second=confirm.handlers.click();
  answer(true);await second;await confirm.handlers.click();
  assert.equal(requests.length,2);
  for(const args of requests)assert.deepEqual(args,{owner:h.owner,id:proposal.id,draft:'git --version'});
  assert.equal(draft.value,'');
  assert.ok(confirm.disabled);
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
