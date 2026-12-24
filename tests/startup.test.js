import test from 'node:test';
import assert from 'node:assert/strict';
import {initializeStartup,newTabConfiguration} from '../web/startup.js';

test('explicit Vim9 launch preserves layouts and only inspects the editor on reload',async()=>{
  const events=[];
  for(const apply of [true,false]){
    await initializeStartup({
      invoke: async()=>({apply,ide:true,start:false,noRestore:true,execute:false,mode:null,defaultView:'block'}),
      noRestore:()=>events.push('protect layout'),
      hasLayout:()=>true,
      openIde:async shouldLaunch=>events.push(shouldLaunch?'launch':'inspect'),
      open:()=>assert.fail('unexpected shell'),report:message=>assert.fail(message)
    });
  }
  assert.deepEqual(events,['protect layout','launch','protect layout','inspect']);
});

test('Vim9 launch rejects combinations that could also start a command',async()=>{
  for(const fields of [{ide:'file'},{noRestore:false},{start:true},{execute:true},{mode:'block'},{safeMode:true}]){
    const errors=[];
    await initializeStartup({
      invoke: async()=>({apply:true,ide:true,start:false,noRestore:true,execute:false,mode:null,...fields}),
      openIde:()=>assert.fail('unexpected editor'),open:()=>assert.fail('unexpected shell'),
      report:message=>errors.push(message)
    });
    assert.match(errors[0],/Invalid native startup options/);
  }
});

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
      defaultView:'unified', jshAvailable:true, workspaceEnabled:true, ...options}),
    configure: value => { settings = value; },
    preference: () => saved, hasLayout: () => layout, canOpen: () => available,
    noRestore: () => events.push('protect layout'),
    open: async shell => { events.push(shell); return true; },
    report: message => messages.push(message),
  });
  return {events, messages, settings};
}

const block = {shell:'jsh',presentation:'block'};
const unified = {shell:'jsh',presentation:'unified'};
const chat = {shell:'jsh',presentation:'chat'};
const plain = {shell:'plain',presentation:'terminal'};

test('an explicit Shell launch bypasses integrated preferences for the first tab only', async () => {
  for (const jshAvailable of [true, false]) {
    const {events, settings, messages} = await startup({
      saved:'chat', start:true, mode:'terminal', layout:true, jshAvailable,
    });
    assert.deepEqual(events, [plain]);
    assert.equal(settings.preference, 'chat');
    assert.deepEqual(messages, []);
  }
});

test('--terminal protects the layout across reloads and keeps default local tabs plain for this launch',async()=>{
  const options={terminalOnly:true,mode:'terminal',start:true,noRestore:true,workspaceEnabled:false,
    layout:true,saved:'chat',startupOverride:'block'};
  const first=await startup(options);
  assert.deepEqual(first.events,['protect layout',plain]);
  assert.equal(first.settings.preference,'chat');
  assert.equal(first.settings.safeMode,false);
  assert.equal(first.settings.workspace,false);
  const reload=await startup({...options,apply:false});
  assert.deepEqual(reload.events,['protect layout']);
  assert.deepEqual(newTabConfiguration('unified','chat',reload.settings),plain);
  for(const fields of [{noRestore:false},{start:false},{mode:'block'},{workspaceEnabled:true},
      {safeMode:true},{execute:true},{terminalOnly:'true'}]){
    const invalid=await startup({...options,...fields});
    assert.deepEqual(invalid.events,[]);
    assert.match(invalid.messages[0],/Invalid native startup options/);
  }
});

test('continuous history follows explicit CLI choice, preferences, restore and missing jsh',async()=>{
  const unified={shell:'jsh',presentation:'unified'};
  assert.deepEqual((await startup({saved:'unified'})).events,[unified]);
  assert.deepEqual((await startup({layout:true,start:true,mode:'unified'})).events,[unified]);
  assert.deepEqual((await startup({layout:true,saved:'unified'})).events,[]);
  assert.deepEqual((await startup({startupOverride:'unified',jshAvailable:false})).events,[plain]);
});

test('a fresh launch follows jsh detection, configured shell and user preferences',async () => {
  const fresh = await startup();
  assert.deepEqual(fresh.events, [unified]);
  assert.deepEqual(newTabConfiguration('inherit', 'auto', fresh.settings), unified);
  assert.deepEqual(newTabConfiguration('block', 'auto', fresh.settings), block);
  assert.deepEqual((await startup({saved:'block'})).events, [block]);
  assert.deepEqual((await startup({jshAvailable:false})).events, [plain]);
  assert.deepEqual((await startup({defaultView:'terminal'})).events, [plain]);
  assert.deepEqual((await startup({saved:'unknown'})).events, [unified]);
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
  assert.deepEqual((await startup({layout:true,noRestore:true})).events,['protect layout',unified]);
  assert.deepEqual((await startup({layout:true,start:true,mode:'chat',startupOverride:'welcome'})).events,[chat]);
  assert.deepEqual((await startup({layout:true,start:true,noRestore:true,execute:true,saved:'chat'})).events,
    ['protect layout',plain]);
});

test('reload still configures the sidebar and future tabs without replaying startup',async () => {
  const result = await startup({apply:false,start:true,execute:true,noRestore:true,saved:'terminal'});
  assert.deepEqual(result.events,[]);
  assert.deepEqual(result.messages,[]);
  assert.deepEqual(result.settings,{defaultView:'unified',startupOverride:undefined,jshAvailable:true,
    workspace:true,safeMode:false,terminalOnly:false,preference:'terminal'});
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

test('an explicit new tab profile is independent of startup and respects shell availability',()=>{
  const launch={startupOverride:'welcome',defaultView:'block',jshAvailable:true};
  for(const mode of ['terminal','block','unified','chat']){
    const tab=newTabConfiguration(mode,'chat',launch);
    assert.deepEqual(tab,{shell:mode==='terminal'?'plain':'jsh',presentation:mode});
    assert.deepEqual(newTabConfiguration(mode,'auto',{...launch,jshAvailable:false}),plain);
    assert.deepEqual(newTabConfiguration(mode,'auto',{...launch,safeMode:true}),plain);
  }
  assert.deepEqual(newTabConfiguration('inherit','chat',launch),plain);
  assert.deepEqual(newTabConfiguration(null,'chat',{defaultView:'block'}),chat);
  assert.deepEqual(newTabConfiguration('invalid','auto',{defaultView:'block'}),block);
});
