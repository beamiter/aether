import test from 'node:test';
import assert from 'node:assert/strict';
import {initializeStartup} from '../web/startup.js';

test('explicit launch modes use the ordinary shell opener and preserve saved layout on no-restore', async () => {
  const events = [];
  await initializeStartup({
    invoke: async command => { assert.equal(command, 'claim_startup_options'); return {apply:true,start:true,noRestore:true,execute:false,mode:'chat'}; },
    canOpen: () => true, noRestore: () => events.push('preserve'),
    open: async configuration => events.push(configuration), report: message => assert.fail(message),
  });
  assert.deepEqual(events, ['preserve', {shell:'jsh',presentation:'chat'}]);
});

test('a claimed startup command and an existing session never open another terminal', async () => {
  let opens = 0;
  for (const [apply, canOpen] of [[false, true], [true, false]]) {
    await initializeStartup({
      invoke: async () => ({apply,start:true,noRestore:true,execute:true,mode:null}),
      canOpen: () => canOpen, noRestore() {}, open: () => { opens++; }, report() {},
    });
  }
  assert.equal(opens, 0);
});

test('default startup retains the chooser and invalid launch options cannot trigger a shell', async () => {
  const errors = [];
  for (const mode of [null, 'invalid']) {
    await initializeStartup({
      invoke: async () => ({apply:true,start:false,noRestore:false,execute:false,mode}),
      canOpen: () => true, noRestore: () => assert.fail('unexpected layout change'),
      open: () => assert.fail('unexpected shell'), report: message => errors.push(message),
    });
  }
  assert.equal(errors.length, 1);
  assert.match(errors[0], /Invalid native startup options/);
});

test('block startup reveals the existing command reader after the shell opens', async () => {
  const events = [];
  await initializeStartup({
    invoke: async () => ({apply:true,start:true,noRestore:false,execute:false,mode:'block'}),
    canOpen: () => true, noRestore: () => assert.fail('unexpected layout change'),
    open: async configuration => { events.push(configuration); return true; },
    showBlocks: () => events.push('browse'), report: message => assert.fail(message),
  });
  assert.deepEqual(events, [{shell:'jsh',presentation:'terminal'}, 'browse']);
});
