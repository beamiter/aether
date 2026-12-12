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
  const calls = [], connections = [], files = [];
  function element() {
    const listeners = {};
    return {dataset:{},children:[],value:'',classList:{toggle(){}},
      addEventListener(type,fn){ listeners[type] = fn; },
      emit(type,overrides={}){ return listeners[type]({target:this,preventDefault(){},...overrides}); },
      click(){ if (!this.disabled) this.emit('click'); },
      append(...nodes){ this.children.push(...nodes); },replaceChildren(...nodes){ this.children = nodes; },
      setAttribute(k,v){ this[k] = v; },focus(){ document.activeElement = this; },reset(){},
      showModal(){ this.open = true; },close(){ this.open = false; },
    };
  }
  const ids = new Map();
  function querySelector(id) {
    assert.ok(idsInMarkup.has(id),id);
    if (!ids.has(id)) ids.set(id,element());
    return ids.get(id);
  }
  const document = {querySelector,createElement:element};
  const get = key => querySelector('#remote-host-'+key);
  const dialog = querySelector('#remote-hosts'), list = get('list'), search = get('search');
  const buttons = item => item.children.flatMap(group => group.children).filter(el => el.dataset.action);
  list.querySelector = selector => {
    const item = list.children.find(el => selector.includes('"'+el.dataset.index+'"'));
    return item && buttons(item).find(b => !b.disabled);
  };
  list.querySelectorAll = selector => list.children.flatMap(buttons)
    .filter(b => !b.disabled && selector.includes('"'+b.dataset.action+'"'));
  const hosts = installRemoteHosts(document,async (name,{action}) => {
    assert.equal(name,'remote_hosts');
    calls.push(action);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply;
  },{connect:(target,selection) => connections.push({target,selection}),files:target => files.push(target)});
  return {hosts,get,ids,dialog,document,list,search,calls,connections,files,
    action:name => buttons(list.children[0]).find(b => b.dataset.action === name),
    key:(key,extras) => dialog.emit('keydown',{key,target:search,...extras}),
  };
}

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
  await h.get('form').emit('submit');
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

test('shortcut review cannot connect a stale selection and Back returns to the list',async () => {
  const h = fixture(library(),Error('Remote hosts changed. Reload the list.'));
  await h.hosts.open({index:1});
  assert.equal(h.get('confirm').hidden,false);
  assert.deepEqual(h.connections,[]);
  h.get('launch-confirm').click();
  await tick();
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
