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

test('block startup opens one integrated shell with a docked transcript', async () => {
  const events = [];
  await initializeStartup({
    invoke: async () => ({apply:true,start:true,noRestore:false,execute:false,mode:'block'}),
    canOpen: () => true, noRestore: () => assert.fail('unexpected layout change'),
    open: async configuration => { events.push(configuration); return true; },
    report: message => assert.fail(message),
  });
  assert.deepEqual(events, [{shell:'jsh',presentation:'block'}]);
});

async function startup({saved='auto', layout=false, available=true, ...options}={}) {
  const events = [], messages = [];
  let settings;
  await initializeStartup({
    invoke: async () => ({apply:true, start:false, noRestore:false, execute:false, mode:null,
      defaultView:'block', jshAvailable:true, workspaceEnabled:true, ...options}),
    configure: value => { settings = value; },
    preference: () => saved, hasLayout: () => layout, canOpen: () => available,
    noRestore: () => events.push('protect layout'),
    open: async shell => { events.push(shell); return true; },
    report: message => messages.push(message),
  });
  return {events, messages, settings};
}

const block = {shell:'jsh',presentation:'block'};
const chat = {shell:'jsh',presentation:'chat'};
const plain = {shell:'plain',presentation:'terminal'};

test('a fresh launch follows jsh detection, configured shell and user preferences',async () => {
  assert.deepEqual((await startup()).events, [block]);
  assert.deepEqual((await startup({defaultView:'terminal'})).events, [plain]);
  assert.deepEqual((await startup({saved:'unknown'})).events, [block]);
  assert.deepEqual((await startup({saved:'chat', defaultView:'terminal'})).events, [chat]);
  assert.deepEqual((await startup({saved:'welcome'})).events, []);
  assert.deepEqual((await startup({saved:'chat', startupOverride:'welcome'})).events, []);
  assert.deepEqual((await startup({saved:'welcome', startupOverride:'block'})).events, [block]);
});

test('missing jsh falls back for implicit profiles and preserves explicit mode requests',async () => {
  const result = await startup({saved:'chat',defaultView:'terminal',jshAvailable:false});
  assert.deepEqual(result.events,[plain]);
  assert.match(result.messages[0],/jsh is unavailable/);
  assert.equal(result.settings.preference,'chat');
  assert.deepEqual((await startup({startupOverride:'block',jshAvailable:false})).events,[plain]);
  assert.deepEqual((await startup({start:true,mode:'chat',jshAvailable:false})).events,[chat]);
});

test('saved layouts and active connections win over implicit opens while skipped layouts stay protected',async () => {
  assert.deepEqual((await startup({layout:true})).events,[]);
  assert.deepEqual((await startup({available:false})).events,[]);
  assert.deepEqual((await startup({layout:true,noRestore:true})).events,['protect layout',block]);
  assert.deepEqual((await startup({layout:true,start:true,mode:'chat',startupOverride:'welcome'})).events,[chat]);
  assert.deepEqual((await startup({layout:true,start:true,noRestore:true,execute:true,saved:'chat'})).events,
    ['protect layout',plain]);
});

test('reload still configures the sidebar and future tabs without replaying startup',async () => {
  const result = await startup({apply:false,start:true,execute:true,noRestore:true,saved:'terminal'});
  assert.deepEqual(result.events,[]);
  assert.deepEqual(result.messages,[]);
  assert.deepEqual(result.settings,{defaultView:'block',startupOverride:undefined,jshAvailable:true,
    workspace:true,safeMode:false,preference:'terminal'});
});

test('the isolated safe-mode receipt wins over saved preferences',async () => {
  const result = await startup({start:true,noRestore:true,defaultView:'terminal',startupOverride:'terminal',
    jshAvailable:false,workspaceEnabled:false,safeMode:true,saved:'chat'});
  assert.deepEqual(result.events,['protect layout',plain]);
  assert.equal(result.settings.workspace,false);
  assert.equal(result.settings.safeMode,true);
  assert.deepEqual(result.messages,[]);
});

test('malformed startup fields never configure a shell or the sidebar',async () => {
  for (const options of [{defaultView:'junk'}, {startupOverride:'auto'}, {workspaceEnabled:0}, {jshAvailable:'true'},{safeMode:'false'}]) {
    const result = await startup(options);
    assert.deepEqual(result.events,[]);
    assert.equal(result.settings,undefined);
    assert.match(result.messages[0],/Invalid native startup options/);
  }
});
