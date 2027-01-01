import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {installRemoteHosts, launchReview, matchingHosts, splitSshArgs} from '../web/remote-hosts.js';

const tick = () => new Promise(setImmediate);
const shell = {name:'Build',host:'work',user:'dev',connection:'jsh',docker:false,
  remote_shell:'jsh',session:'main',ssh_args:['-p2222'],deploy:'off',deploy_artifact:null};
const row = {index:0,profile:shell,files:'ssh://dev@work:2222',issue:null};
const container = {index:1,profile:{...shell,name:'Lab',host:'box',user:null,docker:true,ssh_args:[]},
  files:'box',issue:null};
const library = (entries=[row,container],revision='v1') => ({
  entries,total:entries.length,revision,limit:128,path:'/test/hosts.toml',
});

test('port extraction keeps malformed, repeated and non-port arguments for validation', () => {
  assert.deepEqual(splitSshArgs(['-i','/keys/work key','-p','22','-C']),
    {port:'22',extra:['-i','/keys/work key','-C']});
  assert.deepEqual(splitSshArgs(['-p2222','-p','23']),{port:'2222',extra:['-p','23']});
  assert.deepEqual(splitSshArgs(['-p','-C','-p']),{port:'',extra:['-p','-C','-p']});
});

test('host search combines case-insensitive terms without changing saved indices', () => {
  const rows = [row,container,{index:2,profile:null,issue:'Invalid'}];
  assert.deepEqual(matchingHosts(rows,'  2222  BUILD dev@work SSH '),[row]);
  assert.deepEqual(matchingHosts(rows,'Docker box MAIN'),[container]);
  assert.deepEqual(matchingHosts(rows,'unknown'),[]);
  assert.deepEqual(matchingHosts(rows,''),rows);
});

test('review shows the exact endpoint, session, argument boundaries and deployment source', () => {
  const review = launchReview({...shell,host:'::1',ssh_args:['-i','/keys/my key','-p','2200'],
    deploy:'incognito',deploy_artifact:'/tmp/local jsh'});
  for (const value of ['SSH','dev@[::1]:2200','main','["-i","/keys/my key"]','incognito','/tmp/local jsh']) {
    assert.ok(review.includes(value),value);
  }
  assert.match(launchReview(container.profile),/Docker.*box/);
  assert.doesNotMatch(launchReview(shell),/Deploy|Artifact/);
});

const html = readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
const idsInMarkup = new Set([...html.matchAll(/ id="([^"]+)"/g)].map(([,id]) => '#'+id));
function fixture(...replies) {
  return hostFixture({},...replies);
}
function hostFixture(actions,...replies) {
  const calls = [], connections = [], files = [], held = [];
  function element() {
    const listeners = {};
    return {dataset:{},children:[],value:'',classList:{toggle(){}},
      addEventListener(type,fn){ listeners[type] = fn; },
      emit(type,overrides={}){ return listeners[type]({target:this,preventDefault(){},...overrides}); },
      click(){ if (!this.disabled) this.emit('click'); },
      append(...nodes){ this.children.push(...nodes); },replaceChildren(...nodes){ this.children = nodes; },
      setAttribute(k,v){ this[k] = v; },focus(){ document.activeElement = this; },reset(){},
      scrollIntoView(options){ this.scrolled = options; },
      select(){ this.selected = true; },
      showModal(){ this.open = true; },close(){ this.open = false; },
    };
  }
  const ids = new Map();
  function querySelector(id) {
    assert.ok(idsInMarkup.has(id),id);
    if (!ids.has(id)) ids.set(id,element());
    return ids.get(id);
  }
  const document = {...element(),querySelector,createElement:element,body:element(),defaultView:element()};
  const get = key => querySelector('#remote-host-'+key);
  const dialog = querySelector('#remote-hosts'), list = get('list'), search = get('search');
  const buttons = item => item.children.flatMap(group => group.children).filter(el => el.dataset.action);
  list.querySelector = selector => {
    const item = list.children.find(el => selector.includes('"'+el.dataset.index+'"'));
    return item && buttons(item).find(b => !b.disabled);
  };
  const hosts = installRemoteHosts(document,async (name,{action}) => {
    assert.equal(name,'remote_hosts');
    calls.push(action);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  },{connect:(target,selection) => connections.push({target,selection}),files:target => files.push(target),
    holdKey:event => held.push(event.code),...actions});
  return {hosts,get,ids,dialog,document,list,search,calls,connections,files,held,
    action:(name,index=0) => buttons(list.children[index]).find(b => b.dataset.action === name),
    filter:value => { search.value = value; search.emit('input'); },
    kind:value => { get('kind').value = value; get('kind').emit('change'); },
    indices:() => list.children.map(item => item.dataset.index),
    key:(key,extras) => dialog.emit('keydown',{key,target:search,...extras}),
  };
}

test('Remote hosts leaves Settings open on cancellation, failed resolution and refused connections',async () => {
  const host = {...row,profile:{...shell,connection:'aether',session:null}};
  const h = hostFixture({connect(){throw Error('Cannot open a tab.');}},library([host]),Error('Unavailable'),host);
  const parent = h.document.querySelector('#appearance');
  parent.showModal();
  h.document.querySelector('#settings-hosts').click();
  await tick();
  for (const error of ['Unavailable','Cannot open a tab.']) {
    h.action('connect').click();
    await tick();
    assert.equal(h.get('status').textContent,error);
    assert.equal(h.dialog.open,true);
    assert.equal(parent.open,true);
  }
  h.dialog.emit('cancel');
  assert.equal(h.dialog.open,false);
  assert.equal(parent.open,true);
});

test('only an accepted terminal or Files handoff leaves both settings dialogs',async () => {
  for (const action of ['connect','files','manual']) {
    let handedOff = false;
    const handoff = dismiss => { dismiss?.(); handedOff = !h.dialog.open && !parent.open; };
    const h = hostFixture({connect:(_row,_selection,dismiss) => handoff(dismiss),
      files:(_row,dismiss) => handoff(dismiss),manual:() => handoff()},library(),row,row);
    const parent = h.document.querySelector('#appearance');
    parent.showModal();
    await h.hosts.open();
    assert.equal(parent.open,true);
    if (action === 'manual') h.get('manual').click();
    else {
      h.action(action).click();
      await tick();
      if (action === 'connect') {
        assert.equal(parent.open,true);
        assert.equal(h.get('confirm').hidden,false);
        h.get('launch-confirm').click();
        await tick();
      }
    }
    assert.ok(handedOff,action);
  }
});

test('failed loading permits retry and safe mode blocks all library entrances',async () => {
  const h = fixture(Error('Cannot open file'),library());
  await h.hosts.open();
  assert.match(h.get('status').textContent,/Cannot open file/);
  assert.equal(h.get('add').disabled,true);
  h.get('reload').click();
  await tick();
  assert.equal(h.list.children.length,2);
  assert.equal(h.get('add').disabled,false);
  h.get('close').click();
  h.hosts.setSafeMode(true);
  for (const id of ['#settings-hosts','#ssh-hosts-open','#files-hosts-open']) {
    assert.equal(h.ids.get(id).disabled,true);
  }
  await h.hosts.open({index:0});
  assert.equal(h.dialog.open,false);
  assert.equal(h.calls.length,2);
});

test('search and Enter choose the first eligible saved index for Files and respect IME',async () => {
  const h = fixture(library([{...row,files:null},container]),container);
  await h.hosts.open({forFiles:true});
  h.search.value = 'missing';
  h.search.emit('input');
  assert.equal(h.get('empty').hidden,false);
  h.search.value = 'main';
  h.search.emit('input');
  h.key('Enter',{isComposing:true});
  h.key('Enter',{repeat:true});
  assert.equal(h.calls.length,1);
  h.key('Enter');
  await tick();
  assert.deepEqual(h.calls[1],{operation:'resolve',selection:{revision:'v1',index:1}});
  assert.deepEqual(h.files,[container]);
  assert.deepEqual(h.connections,[]);
});

test('host filters reuse rows, combine terms and keep the saved index through review and deletion',async () => {
  const invalid = {index:2,profile:null,issue:'Invalid',files:null};
  const ssh = {...row,files:null,profile:{...shell,name:'Café 生产',deploy:'persist'}};
  const h = fixture(library([ssh,container,invalid]),library([ssh,{...invalid,index:1}],'v2'));
  await h.hosts.open();
  const [build,box] = h.list.children;
  const staleDelete = h.action('delete'), staleConnect = h.action('connect');
  h.kind('ssh');
  h.filter('cafe\u0301 生产 PERSIST main');
  assert.deepEqual(h.indices(),['0']);
  assert.equal(h.list.children[0],build);
  h.kind('docker');
  assert.deepEqual(h.indices(),[]);
  assert.equal(h.get('empty').hidden,false);
  h.filter('');
  assert.equal(h.list.children[0],box);
  const same = h.list.children;
  h.filter('box');
  assert.equal(h.list.children,same);
  staleDelete.click();
  staleConnect.click();
  assert.equal(h.get('confirm').hidden,true);
  h.filter('');
  h.kind('issues');
  assert.deepEqual(h.indices(),['2']);
  h.key('Enter');
  h.kind('files');
  assert.equal(h.get('count').textContent,'1 / 3');
  assert.deepEqual(h.indices(),['1']);
  const deleted = h.action('delete'), removed = h.action('connect');
  deleted.click();
  assert.equal(h.get('confirm-name').textContent,'Lab');
  h.get('launch-confirm').click();
  assert.deepEqual(h.calls,[{operation:'list'}]);
  h.get('delete-confirm').click();
  await tick();
  assert.deepEqual(h.calls[1],{operation:'delete',index:1,revision:'v1'});
  assert.deepEqual(h.indices(),[]);
  h.kind('all');
  removed.click();
  deleted.click();
  assert.equal(h.calls.length,2);
  assert.equal(h.get('browse').hidden,false);
});

test('navigation jumps among enabled results in a full library without invoking an action',async () => {
  const entries = Array.from({length:256},(_,index) => ({...row,index,
    profile:{...shell,name:'Build '+index},issue:index%2 || index>=128 ? 'Unavailable' : null}));
  const h = fixture({...library(entries),total:300});
  await h.hosts.open();
  assert.equal(h.get('count').textContent,'256 / 300');
  assert.match(h.get('status').textContent,/first 256/);
  assert.equal(h.get('add').disabled,true);
  const press = (key,ctrlKey=false) => h.key(key,{target:h.document.activeElement,ctrlKey});
  const focused = index => assert.equal(h.document.activeElement,h.action('connect',index));
  h.list.clientHeight = 200;
  h.list.children.forEach((item,index) => { item.offsetTop = index*20 + (index > 3 ? 70 : 0); });
  press('Home');
  press('End');
  assert.equal(h.document.activeElement,h.search);
  press('ArrowDown'); focused(0);
  press('PageDown'); focused(6);
  assert.deepEqual(h.list.children[6].scrolled,{block:'nearest'});
  press('ArrowDown'); focused(8);
  press('PageUp'); focused(2);
  press('PageUp'); focused(0);
  h.list.clientHeight = 30;
  h.list.children[2].offsetHeight = 60;
  press('PageDown'); focused(2);
  assert.deepEqual(h.action('connect',2).scrolled,{block:'nearest'});
  press('End'); focused(126);
  press('PageDown'); focused(126);
  press('Home'); focused(0);
  press('ArrowUp');
  assert.equal(h.document.activeElement,h.search);
  press('ArrowUp'); focused(126);
  h.key('f',{target:h.document.activeElement,ctrlKey:true});
  assert.equal(h.document.activeElement,h.search);
  assert.equal(h.search.selected,true);
  press('PageUp'); focused(126);
  press('n',true);
  assert.equal(h.document.activeElement,h.search);
  press('PageDown'); focused(2);
  press('P',true); focused(0);
  press('p',true);
  assert.equal(h.document.activeElement,h.search);
  press('End',true); focused(126);
  press('f',true);
  press('Home',true); focused(0);
  press('N',true); focused(2);
  for (const flags of [{isComposing:true},{keyCode:229},{getModifierState:() => true},{shiftKey:true},{altKey:true}]) {
    h.key('n',{target:h.document.activeElement,ctrlKey:true,...flags});
    focused(2);
  }
  for (const flags of [{isComposing:true},{keyCode:229},{defaultPrevented:true},{repeat:true},{shiftKey:true}]) {
    h.key('Enter',flags);
  }
  assert.deepEqual(h.calls,[{operation:'list'}]);
});

test('remote host review reserves the keys that can return focus to Files or a terminal',async () => {
  const h = fixture(library());
  await h.hosts.open();
  const press = (key, flags = {}) => {
    const code = flags.code ?? key;
    h.key(key,{code,...flags});
    h.document.emit('keyup',{key,code});
  };
  for(const flags of [{isComposing:true},{keyCode:229},{defaultPrevented:true},
      {target:{tagName:'TEXTAREA'}},{target:{tagName:'SELECT'}}]) press('Enter',flags);
  assert.deepEqual(h.held,[]);
  press('Escape',{target:{tagName:'TEXTAREA'}});
  press('Enter',{target:h.get('close'),shiftKey:true});
  press('Enter',{target:h.get('launch-confirm'),code:'NumpadEnter'});
  assert.deepEqual(h.held,['Escape','Enter','NumpadEnter']);
});

test('Escape clears only the remote search before returning to Settings without a native cancel',async () => {
  const h = fixture(library()), parent = h.document.querySelector('#appearance');
  parent.showModal();
  await h.hosts.open();
  h.kind('docker');
  h.filter('absent');
  const escape = flags => {
    let prevented = false;
    h.key('Escape',{code:'Escape',preventDefault(){ prevented = true; },...flags});
    assert.equal(prevented,true);
  };
  escape();
  assert.equal(h.search.value,'');
  assert.equal(h.get('kind').value,'docker');
  assert.deepEqual(h.indices(),['1']);
  escape({repeat:true});
  h.document.emit('keyup',{code:'ShiftLeft'});
  escape({repeat:false});
  assert.equal(h.dialog.open,true);
  h.document.emit('keyup',{code:'Escape'});
  escape();
  assert.equal(h.dialog.open,false);
  assert.equal(parent.open,true);
  assert.deepEqual(h.held,['Escape','Escape']);
});

test('busy, modified and composing Escape cannot clear or dismiss a host search',async () => {
  const h = fixture(library());
  const opening = h.hosts.open({forFiles:true});
  h.key('Escape');
  await opening;
  h.filter('Lab');
  for (const flags of [{ctrlKey:true},{shiftKey:true},{metaKey:true},{altKey:true},{getModifierState:() => true},
    {isComposing:true},{keyCode:229},{defaultPrevented:true},{repeat:true}]) h.key('Escape',flags);
  h.search.emit('compositionstart');
  h.key('Escape');
  assert.equal(h.search.value,'Lab');
  assert.equal(h.dialog.open,true);
  assert.deepEqual(h.held,[]);
});

test('a held Enter cannot approve, cancel, save or activate a new row when focus moves',async () => {
  const h = fixture(library(),row);
  await h.hosts.open();
  function blocked(target,flags={}) {
    let prevented = false;
    h.key('Enter',{target,repeat:true,preventDefault(){ prevented = true; },...flags});
    return prevented;
  }
  for (const target of [h.search,h.action('connect'),h.action('edit'),h.action('files'),h.action('delete')]) {
    assert.ok(blocked(target));
  }
  h.key('Enter');
  await tick();
  assert.ok(blocked(h.document.activeElement));
  assert.ok(blocked(h.get('launch-confirm')));
  assert.equal(blocked(h.get('launch-confirm'),{repeat:false}),false);
  h.get('back').click();
  h.action('delete').click();
  assert.ok(blocked(h.get('delete-confirm')));
  h.get('back').click();
  h.action('edit').click();
  assert.ok(blocked(h.get('name')));
  assert.equal(blocked(h.get('name'),{isComposing:true}),false);
  assert.equal(blocked({tagName:'TEXTAREA'}),false);
  assert.equal(blocked({tagName:'SELECT'}),false);
  h.get('name').value = 'Revised';
  h.get('cancel').click();
  assert.ok(blocked(h.get('discard')));
  await h.get('form').emit('submit');
  assert.equal(h.get('confirm').hidden,false);
  assert.deepEqual(h.calls.map(c => c.operation),['list','resolve']);
  assert.deepEqual(h.connections,[]);
});

test('releasing Shift with Enter held cannot dismiss review or approve a connection on GTK',async () => {
  const h = fixture(library(),row,row);
  await h.hosts.open();
  function press(target,shiftKey=false) {
    let prevented = false;
    h.key('Enter',{target,code:'Enter',shiftKey,repeat:false,preventDefault(){ prevented = true; }});
    if (!prevented) target.click();
  }
  press(h.action('connect'),true);
  await tick();
  assert.equal(h.document.activeElement,h.get('back'));
  h.document.emit('keyup',{key:'Shift',code:'ShiftLeft'});
  press(h.get('back'));
  assert.equal(h.get('confirm').hidden,false);
  h.document.emit('keyup',{key:'Enter',code:'NumpadEnter'});
  press(h.get('launch-confirm'));
  await tick();
  assert.deepEqual(h.connections,[]);
  h.document.emit('keyup',{key:'Enter',code:'Enter'});
  press(h.get('launch-confirm'));
  await tick();
  assert.deepEqual(h.connections,[{target:row,selection:{index:0,revision:'v1'}}]);
});

test('a held keypad Enter cannot choose a host after modifiers change and blur releases the key',async () => {
  const helper = {...row,profile:{...shell,connection:'aether',session:null}};
  for (const forFiles of [false,true]) {
    const h = fixture(library([helper]),helper);
    await h.hosts.open({forFiles});
    h.key('Enter',{code:'NumpadEnter',shiftKey:true});
    h.document.emit('keyup',{key:'Shift',code:'ShiftRight'});
    h.key('Enter',{code:'NumpadEnter',repeat:false});
    await tick();
    assert.deepEqual(h.calls,[{operation:'list'}]);
    h.document.defaultView.emit('blur');
    h.key('Enter',{code:'NumpadEnter'});
    await tick();
    assert.equal(forFiles ? h.files[0] : h.connections[0].target,helper);
  }
});

test('preedit and delayed GTK commits keep stale host actions inert, including clicks and Enter',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const helper = {...row,profile:{...shell,name:'生产',connection:'aether'}};
  const h = fixture(library([helper,container]),helper);
  await h.hosts.open();
  h.search.emit('compositionstart');
  h.filter('preedit');
  h.search.emit('compositionend',{data:''});
  h.filter('absent');
  assert.equal(h.list.inert,true);
  assert.equal(h.search.readOnly,false);
  assert.equal(h.get('kind').disabled,true);
  h.key('ArrowDown');
  h.key('Enter');
  for (const action of ['edit','delete','files','connect']) h.action(action).click();
  assert.equal(h.get('browse').hidden,false);
  assert.deepEqual(h.indices(),['0','1']);
  assert.equal(h.document.activeElement,h.search);
  h.search.emit('keyup',{isComposing:false});
  assert.deepEqual(h.indices(),[]);
  assert.equal(h.list.inert,false);
  h.key('Enter');
  h.search.emit('input',{isComposing:true});
  h.filter('生产');
  h.search.emit('blur');
  t.mock.timers.tick(180);
  assert.deepEqual(h.indices(),['0']);
  assert.deepEqual(h.calls,[{operation:'list'}]);
  h.key('Enter');
  await tick();
  assert.deepEqual(h.connections,[{target:helper,selection:{revision:'v1',index:0}}]);
});

test('closing during composition resets filters and cancels stale work in a new Files picker',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const h = fixture(library(),library([row,container],'v2'),container);
  await h.hosts.open();
  h.kind('docker');
  const old = h.action('connect');
  h.search.emit('compositionstart');
  h.search.emit('blur');
  h.get('close').click();
  await h.hosts.open({forFiles:true,index:0});
  assert.equal(h.get('kind').value,'all');
  assert.equal(h.action('connect'),undefined);
  old.click();
  h.search.emit('compositionstart');
  h.filter('docker');
  t.mock.timers.tick(180);
  assert.equal(h.list.inert,true);
  assert.deepEqual(h.indices(),['0','1']);
  h.search.emit('compositionend',{data:'docker'});
  assert.deepEqual(h.indices(),['1']);
  h.key('ArrowDown');
  assert.equal(h.document.activeElement,h.action('files'));
  assert.deepEqual(h.calls,[{operation:'list'},{operation:'list'}]);
  h.document.activeElement.click();
  await tick();
  assert.deepEqual(h.calls.at(-1),{operation:'resolve',selection:{index:1,revision:'v2'}});
  assert.deepEqual(h.files,[container]);
  assert.deepEqual(h.connections,[]);
});

test('mismatched resolution cannot launch, switch the reviewed deployment or stage a different host',async () => {
  const h = fixture(library(),container,row,{...row,profile:{...shell,deploy:'persist'}},{...row,files:'elsewhere'});
  await h.hosts.open();
  h.action('connect').click();
  await tick();
  assert.match(h.get('status').textContent,/Reload/);
  h.action('connect').click();
  await tick();
  h.get('launch-confirm').click();
  await tick();
  assert.match(h.get('status').textContent,/Reload/);
  h.get('back').click();
  h.action('files').click();
  await tick();
  assert.match(h.get('status').textContent,/Reload/);
  assert.deepEqual(h.connections,[]);
  assert.deepEqual(h.files,[]);
});

test('a late resolution for a host no longer visible cannot launch a connection',async () => {
  let finish;
  const helper = {...row,profile:{...shell,connection:'aether',session:null}};
  const h = fixture(library([helper,container]),new Promise(resolve => { finish = resolve; }));
  await h.hosts.open();
  h.action('connect').click();
  assert.equal(h.search.readOnly,true);
  assert.equal(h.get('kind').disabled,true);
  h.filter('Lab');
  finish(helper);
  await tick();
  assert.deepEqual(h.indices(),['1']);
  assert.equal(h.search.readOnly,false);
  assert.equal(h.list.inert,false);
  assert.deepEqual(h.connections,[]);
});

test('a committed filter edit invalidates a pending action even if the same host is visible again',async () => {
  const helper = {...row,profile:{...shell,connection:'aether',session:null}};
  for (const forFiles of [false,true]) {
    let finish;
    const h = fixture(library([helper,container]),new Promise(resolve => { finish = resolve; }),helper);
    await h.hosts.open({forFiles});
    h.key('Enter');
    if (forFiles) {
      h.kind('docker');
      h.kind('all');
    } else {
      h.search.emit('compositionstart');
      h.filter('生产');
      h.search.emit('compositionend',{data:'生产'});
      h.filter('');
    }
    finish(helper);
    await tick();
    assert.deepEqual(h.indices(),['0','1']);
    assert.deepEqual(h.connections,[]);
    assert.deepEqual(h.files,[]);
    h.key('Enter');
    await tick();
    assert.equal(forFiles ? h.files[0] : h.connections[0].target,helper);
  }
});

test('a native close and immediate reopen for Files cannot revive an old connection request',async () => {
  let finish;
  const helper = {...row,profile:{...shell,connection:'aether',session:null}};
  const h = fixture(library([helper]),new Promise(resolve => { finish = resolve; }),library([row,container],'v2'),container);
  await h.hosts.open();
  const old = h.action('connect');
  old.click();
  h.dialog.close();
  await h.hosts.open({forFiles:true});
  old.click();
  finish(helper);
  await tick();
  assert.deepEqual(h.connections,[]);
  assert.deepEqual(h.files,[]);
  assert.deepEqual(h.indices(),['0','1']);
  h.key('End',{ctrlKey:true});
  assert.equal(h.document.activeElement,h.action('files',1));
  h.document.activeElement.click();
  await tick();
  assert.deepEqual(h.calls.at(-1),{operation:'resolve',selection:{index:1,revision:'v2'}});
  assert.deepEqual(h.files,[container]);
});

test('a failed keyboard resolve restores lost focus without overriding a new focus target',async () => {
  for (const moved of [false,true]) {
    let fail;
    const h = fixture(library(),new Promise((_,reject) => { fail = reject; }));
    await h.hosts.open();
    h.filter('Lab');
    h.key('ArrowDown');
    assert.equal(h.document.activeElement,h.action('connect'));
    h.document.activeElement.click();
    assert.equal(h.list.inert,true);
    // Native inert removes focus from the result while the request is pending.
    h.document.body.focus();
    if (moved) h.get('close').focus();
    fail(Error('Reload hosts'));
    await tick();
    assert.equal(h.document.activeElement,moved ? h.get('close') : h.search);
    assert.equal(h.search.value,'Lab');
    assert.equal(h.list.inert,false);
    assert.deepEqual(h.connections,[]);
  }
});

test('back protects a draft, failed save keeps edits and retry uses the original revision',async () => {
  const updated = {...shell,name:'Revised',ssh_args:['-p','2200','-i','/keys/work key']};
  const h = fixture(library(),Error('Save failed'),library([{...row,profile:updated}],'v2'));
  await h.hosts.open();
  h.action('edit').click();
  assert.equal(h.get('port').value,'2222');
  h.get('name').value = updated.name;
  h.get('port').value = '2200';
  h.get('args').value = '-i\n/keys/work key';
  h.dialog.emit('cancel');
  assert.equal(h.get('discard').hidden,false);
  h.get('back').click();
  assert.equal(h.get('name').value,updated.name);
  const saving = h.get('form').emit('submit');
  h.document.body.focus();
  await saving;
  assert.equal(h.document.activeElement,h.get('name'));
  assert.match(h.get('status').textContent,/Save failed/);
  assert.equal(h.get('form').hidden,false);
  await h.get('form').emit('submit');
  assert.deepEqual(h.calls[1],{operation:'save',revision:'v1',index:0,profile:updated});
  assert.deepEqual(h.calls[2],h.calls[1]);
  assert.equal(h.get('browse').hidden,false);
  assert.deepEqual(h.connections,[]);
});

test('review requires explicit approval and a second resolution before connecting',async () => {
  const target = {...row,profile:{...shell,deploy:'incognito'}};
  const h = fixture(library([target]),target,target);
  await h.hosts.open();
  h.action('connect').click();
  await tick();
  assert.equal(h.get('confirm').hidden,false);
  assert.equal(h.get('details').textContent,launchReview(target.profile));
  assert.equal(h.document.activeElement,h.get('back'));
  assert.deepEqual(h.connections,[]);
  h.get('launch-confirm').click();
  h.get('launch-confirm').click();
  await tick();
  const selection = {index:0,revision:'v1'};
  assert.deepEqual(h.calls,[{operation:'list'},{operation:'resolve',selection},{operation:'resolve',selection}]);
  assert.deepEqual(h.connections,[{target,selection}]);
});

test('editing search while loading cancels a helper shortcut even if the query is cleared',async () => {
  const helper = {...row,profile:{...shell,connection:'aether',session:null}};
  for (const clear of [false,true]) {
    let finish;
    const h = fixture(new Promise(resolve => { finish = resolve; }),library([helper,container],'v2'));
    const opening = h.hosts.open({index:0});
    h.filter('Lab');
    if (clear) h.filter('');
    finish(library([helper,container]));
    await opening;
    assert.deepEqual(h.indices(),clear ? ['0','1'] : ['1']);
    assert.deepEqual(h.calls,[{operation:'list'}]);
    assert.deepEqual(h.connections,[]);
    h.get('close').click();
    await h.hosts.open({index:0});
    assert.deepEqual(h.connections,[{target:helper,selection:{index:0,revision:'v2'}}]);
  }
});

test('an unfinished search composition cancels a late shortcut review and unlocks after commit',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let finish;
  const h = fixture(new Promise(resolve => { finish = resolve; }));
  const opening = h.hosts.open({index:0});
  h.search.emit('compositionstart');
  h.search.emit('compositionend',{data:''});
  h.filter('Lab');
  finish(library());
  await opening;
  assert.equal(h.get('confirm').hidden,true);
  assert.equal(h.document.activeElement,h.search);
  assert.equal(h.list.inert,true);
  t.mock.timers.tick(180);
  assert.equal(h.list.inert,false);
  assert.equal(h.get('kind').disabled,false);
  assert.deepEqual(h.indices(),['1']);
  assert.deepEqual(h.calls,[{operation:'list'}]);
  assert.deepEqual(h.connections,[]);
});

test('shortcut review cannot connect a stale selection and Back returns to the list',async () => {
  const h = fixture(library(),Error('Remote hosts changed. Reload the list.'));
  await h.hosts.open({index:1});
  assert.equal(h.get('confirm').hidden,false);
  assert.deepEqual(h.connections,[]);
  h.get('launch-confirm').click();
  h.document.body.focus();
  await tick();
  assert.equal(h.document.activeElement,h.get('back'));
  assert.deepEqual(h.calls.at(-1),{operation:'resolve',selection:{index:1,revision:'v1'}});
  assert.match(h.get('status').textContent,/Reload/);
  assert.deepEqual(h.connections,[]);
  h.get('back').click();
  assert.equal(h.get('browse').hidden,false);
});

test('switching to safe mode cancels an approved connection still being resolved',async () => {
  let finish;
  const h = fixture(library(),new Promise(resolve => { finish = resolve; }));
  await h.hosts.open({index:0});
  h.get('launch-confirm').click();
  assert.equal(h.calls.at(-1).operation,'resolve');
  h.hosts.setSafeMode(true);
  finish(row);
  await tick();
  assert.equal(h.dialog.open,false);
  assert.equal(h.list.children.length,0);
  assert.equal(h.get('details').textContent,'');
  assert.deepEqual(h.connections,[]);
});

test('invalid rows can be removed after confirmation but cannot connect',async () => {
  const invalid = {index:0,profile:null,files:null,issue:'Invalid host'};
  const h = fixture(library([invalid]),library([],'v2'));
  await h.hosts.open();
  assert.equal(h.action('connect').disabled,true);
  assert.equal(h.action('files').disabled,true);
  h.action('delete').click();
  assert.equal(h.calls.length,1);
  assert.equal(h.get('delete-confirm').hidden,false);
  h.get('delete-confirm').click();
  await tick();
  assert.deepEqual(h.calls[1],{operation:'delete',index:0,revision:'v1'});
  assert.equal(h.list.children.length,0);
});
