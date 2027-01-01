import {createHeldKeys} from '../web/shortcut-settings.js';
import {installWelcomeThemes, installWorkbench} from '../web/workbench.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {installGrip, installWorkbenchLayout, savedWidth, workbenchWidths} from '../web/workbench-layout.js';
import {installWorkspaceNavigation, navigationClient, navigationPage} from '../web/workspace-navigation.js';
import {installSendShortcut, registerWorkspaceView, workspaceView} from '../web/workspace-views.js';

const tick = () => new Promise(setImmediate);
const row = (suffix,fields={}) => ({kind:'Api',id:'jterm:api:'+suffix,title:'Plan',provider:'API',
  directory:'/work',status:'Ready',attention:false,running:false,archived:false,pinned:false,available:true,...fields});
const page = (rows=[],generation=1) => ({generation,projects:['/work'],total:rows.length,
  attention:0,running:0,offset:0,rows});

test('sidebar pages reject duplicate identities, malformed display data and out-of-bounds pages', () => {
  const valid = page([row('a'),row('b')]);
  assert.equal(navigationPage(valid),valid);
  for (const receipt of [
    {...valid,generation:0}, {...valid,total:1}, {...valid,offset:1}, {...valid,offset:32},
    {...valid,running:4097}, {...valid,projects:['/work','/work']}, {...valid,projects:['/wo\u202erk']},
    page([row('a'),row('a')]), page(Array.from({length:33},(_,i) => row(i))),
    ...[{id:'',available:false},{id:'jterm:api:'},{id:'jterm:cli:v1:bad'},{kind:'Other'},
      {title:'spoof\nname'},{status:'\u202e'},{pinned:0},{archived:true}].map(fields => page([row('a',fields)])),
  ]) assert.throws(() => navigationPage(receipt),/Invalid Workspace/);
  const old = page([row('legacy',{available:false,id:'legacy-only',archived:true})]);
  assert.equal(navigationPage(old),old);
});

test('navigation serializes calls and binds every filter and mutation to the last accepted generation',async () => {
  let complete;
  const calls = [];
  const call = navigationClient((name,args) => {
    assert.equal(name,'workspace_navigation');
    calls.push(args);
    return new Promise(resolve => { complete = value => resolve({request:args.request,value}); });
  });
  const first = call({operation:'filter'},{query:'a'});
  assert.deepEqual(calls[0],{request:1,action:{operation:'refresh'},filters:{query:'a'}});
  await assert.rejects(call({operation:'sync'}),/in progress/);
  complete(page([],12));
  await first;
  const second = call({operation:'filter',generation:9},{query:'b'});
  assert.deepEqual(calls[1].action,{operation:'filter',generation:12});
  complete(page([],12));
  await second;
  await assert.rejects(call({operation:'organize',generation:11}),/list has changed/);
  const stale = call({operation:'sync'});
  complete(page([],11));
  await assert.rejects(stale,/Stale Workspace/);
  const fresh = call({operation:'filter'});
  assert.equal(calls.at(-1).action.operation,'refresh');
  complete(page([],13));
  await fresh;
  const mutation = call({operation:'organize',generation:13});
  complete(page([],14));
  await mutation;
  await assert.rejects(call({operation:'organize',generation:13}),/list has changed/);
});

test('unverified receipts retire mutation authority, while invalid queries can reuse the index',async () => {
  const replies = [page(),Error('Invalid query'),page(),{...page(),rows:null},page([],2),page([],3),page([],4)];
  const calls = [];
  const call = navigationClient(async (_,args) => {
    calls.push(args.action.operation);
    const value = replies.shift();
    if (value instanceof Error) throw value;
    return {request:args.request === 7 ? 6 : args.request,value};
  });
  const filter = () => call({operation:'filter'});
  await filter();
  await assert.rejects(filter(),/Invalid query/);
  await filter();
  await assert.rejects(filter(),/Invalid Workspace/);
  await filter();
  await assert.rejects(filter(),/Stale Workspace/);
  await assert.rejects(filter(),/Stale Workspace/);
  assert.deepEqual(calls,['refresh','filter','filter','filter','refresh','filter','refresh']);
});

function events() {
  const listeners = new Map();
  return {
    addEventListener(type,fn) {
      if (!listeners.has(type)) listeners.set(type,[]);
      listeners.get(type).push(fn);
    },
    emit(type,args={}) {
      const event = {type,target:this,preventDefault(){ this.defaultPrevented = true; },
        stopImmediatePropagation(){this.stopped=true;},...args};
      for (const fn of listeners.get(type) ?? []) fn(event);
      return event;
    },
  };
}

function fixture() {
  const fields = new Map(), timers = new Map();
  let nextTimer = 0;
  const document = {...events(),getElementById:get,createElement:element,defaultView:{
    ...events(),ResizeObserver:class {observe() {}},
    setTimeout(fn) { timers.set(++nextTimer,fn); return nextTimer; },
    clearTimeout(id) { timers.delete(id); },
  }};
  function element() {
    const attributes = new Map();
    return {...events(),ownerDocument:document,style:{setProperty(k,v){this[k] = v;}},
      dataset:{},classList:{toggle(){}},children:[],textContent:'',value:'',scrollTop:0,
      setAttribute(k,v){ attributes.set(k,v); },removeAttribute(k){ attributes.delete(k); },
      hasAttribute:k => attributes.has(k),getAttribute:k => attributes.get(k),
      append(...nodes){ this.children.push(...nodes); },replaceChildren(...nodes){ this.children = nodes; },
      contains(node){ return this === node || this.children.some(child => child.contains(node)); },
      querySelectorAll(){ return []; },select(){ this.selected = true; },focus(){ document.activeElement = this; },
      showModal(){ this.open = true; },close(){ this.open = false; queueMicrotask(() => this.emit('close')); },
      click(){ if (!this.disabled) this.emit('click'); },
    };
  }
  function get(id) {
    if (!fields.has(id)) fields.set(id,element());
    return fields.get(id);
  }
  function flush() {
    for (const [id,fn] of timers) { timers.delete(id); fn(); }
  }
  return {document,get,flush};
}

function sidebar(allowed=true,options) {
  const {document,get,flush} = fixture();
  const calls = [], opens = [], renamed = [];
  const library = get('workspace-library'), search = get('library-query');
  const list = get('library-rows');
  library.querySelectorAll = selector => selector === '[data-activity]' ? ['all','running','attention'].map(activity => {
    const button = get('activity-'+activity);
    button.dataset.activity = activity;
    return button;
  }) : [];
  get('library-archive').value = 'active';
  const navigation = installWorkspaceNavigation(document,{
    read:() => '', write:() => {},
    invoke:(_,args) => new Promise((resolve,reject) => {
      calls.push({...args,reply(value){ resolve({request:args.request,value}); return tick(); },reject});
    }),
    showTool(id) {
      get('terminal-tools').dataset.center = id;
      get('center').focus();
      return get('center');
    },
  });
  for (const kind of ['Cli','Api','Task']) {
    let current;
    registerWorkspaceView(document,kind,{
      current:() => current, renamed:id => renamed.push(id),
      open(id,generation) { current = id; opens.push({kind,id,generation}); },
    });
  }
  navigation.start(allowed,options);
  function input(value,isComposing=false) {
    search.focus();
    search.value = value;
    search.emit('input',{isComposing});
  }
  return {document,get,flush,navigation,search,calls,opens,renamed,list,input,
    key:(key,extra={}) => library.emit('keydown',{target:search,key,...extra}),
    entry:(index=0) => list.children[index].children[0],
    more:(index=0) => list.children[index].children[1],
  };
}

test('new chat only focuses the draft when the controller acquires a new conversation',async () => {
  const h = sidebar();
  await h.calls[0].reply(page([row('old')]));
  let current = 'old';
  const api = {current:() => current, open() {}};
  registerWorkspaceView(h.document,'Api',api);
  await h.navigation.open('Api');
  assert.equal(h.document.activeElement,h.get('center'));
  api.open = () => { current = 'new'; };
  await h.navigation.open('Api');
  assert.equal(h.document.activeElement,h.get('chat-draft'));
});

test('fast Enter flushes debounce and opens only the newest results after an in-flight filter',async () => {
  const h = sidebar();
  await h.calls[0].reply(page([row('old')]));
  h.input('h');
  h.flush();
  h.input('hi');
  assert.equal(h.key('Enter').defaultPrevented,true);
  assert.equal(h.calls.length,2);
  await h.calls[1].reply(page([row('wrong')]));
  assert.deepEqual(h.opens,[]);
  assert.equal(h.calls[2].filters.query,'hi');
  await h.calls[2].reply(page([row('archived',{available:false,archived:true}),row('hi')]));
  assert.deepEqual(h.opens,[{kind:'Api',id:'jterm:api:hi',generation:1}]);
  assert.equal(h.entry(1).getAttribute('aria-current'),'page');
  assert.equal(h.document.activeElement,h.get('chat-draft'));
  h.flush();
  assert.equal(h.calls.length,3);
});

test('IME, subsequent typing, blur, focus changes and a hidden sidebar cancel delayed selection',async () => {
  const h = sidebar();
  await h.calls[0].reply(page([row('old')]));
  h.input('中',true);
  h.key('Enter',{isComposing:true});
  h.key('Enter',{keyCode:229});
  h.flush();
  assert.equal(h.calls.length,1);
  h.search.emit('compositionend');
  h.key('Enter');
  h.input('中文');
  await h.calls[1].reply(page([row('a')]));
  h.flush();
  await h.calls[2].reply(page([row('b')]));
  h.input('second');
  h.key('Enter');
  h.document.defaultView.emit('blur');
  await h.calls[3].reply(page([row('c')]));
  h.input('third');
  h.key('Enter');
  h.get('outside').focus();
  await h.calls[4].reply(page([row('d')]));
  h.input('last');
  h.key('Enter');
  h.get('toggle-agent').click();
  await h.calls[5].reply(page([row('e')]));
  assert.deepEqual(h.opens,[]);
  assert.deepEqual(h.list.children,[]);
});

test('queued sidebar filters and catalog sync only send committed text while the IME owns input',async () => {
  const h = sidebar();
  await h.calls[0].reply(page([row('initial')]));
  h.input('title:');
  h.search.emit('compositionstart');
  h.input('title:zhong',true);
  h.flush();
  assert.equal(h.calls[1].filters.query,'title:');
  await h.calls[1].reply(page([row('old')]));
  h.document.emit('aether-workspace-catalog-changed');
  h.flush();
  assert.equal(h.calls[2].filters.query,'title:');
  await h.calls[2].reply(page([row('sync')],2));
  h.key('ArrowDown');
  h.key('Enter');
  h.entry().click();
  h.more().click();
  assert.ok(h.document.activeElement === h.search);
  assert.ok(!h.get('conversation-actions').open);
  assert.deepEqual(h.opens,[]);
  h.search.value = 'title:中';
  h.search.emit('compositionend',{data:'中'});
  h.key('Enter');
  h.input('title:中'); // duplicate final input must not cancel a fresh selection
  assert.equal(h.calls[3].filters.query,'title:中');
  await h.calls[3].reply(page([row('target')],2));
  h.flush();
  assert.equal(h.calls.length,4);
  assert.equal(h.opens[0].id,'jterm:api:target');
});

test('empty GTK preedit end defers selection and filtering until release or blur fallback',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const h = sidebar();
  await h.calls[0].reply(page([row('old')]));
  h.search.emit('compositionstart');
  h.input('n',true);
  h.search.value = '';
  h.search.emit('compositionend',{data:''});
  h.key('Enter');
  h.input('你',true);
  h.flush();
  assert.equal(h.calls.length,1);
  assert.deepEqual(h.opens,[]);
  h.search.emit('keyup',{key:'Enter'});
  h.flush();
  assert.equal(h.calls[1].filters.query,'你');
  await h.calls[1].reply(page([row('match')]));
  assert.deepEqual(h.opens,[]);
  h.input('你好',true); // implicit composition without start or end
  h.search.emit('blur');
  t.mock.timers.tick(179);
  h.flush();
  assert.equal(h.calls.length,2);
  t.mock.timers.tick(1);
  h.flush();
  assert.equal(h.calls[2].filters.query,'你好');
  await h.calls[2].reply(page([row('new')]));
  h.key('Enter');
  assert.equal(h.opens[0].id,'jterm:api:new');
});

test('hidden or replaced sidebar searches retire incomplete preedit and delayed choices',async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const h = sidebar();
  await h.calls[0].reply(page([row('old')]));
  h.input('committed');
  h.key('Enter');
  h.input('pending',true);
  h.input('committed');
  await h.calls[1].reply(page([row('ignored')]));
  assert.deepEqual(h.opens,[]);
  h.search.emit('compositionstart');
  h.input('uncommitted',true);
  h.search.emit('blur');
  h.get('toggle-agent').click();
  h.input('late input while hidden');
  h.get('toggle-agent').click();
  assert.equal(h.calls[2].filters.query,'committed');
  assert.equal(h.search.value,'committed');
  await h.calls[2].reply(page([row('restored')],2));
  h.search.emit('compositionstart');
  h.input('pending',true);
  h.search.emit('blur');
  h.navigation.find('kind:api');
  assert.equal(h.calls[3].filters.query,'kind:api');
  await h.calls[3].reply(page([row('wanted')],2));
  t.mock.timers.tick(250);
  h.flush();
  assert.equal(h.calls.length,4);
  h.key('Enter');
  assert.equal(h.opens[0].id,'jterm:api:wanted');
});

test('a sidebar click before the next input event cannot open a stale match after sync',async () => {
  const h = sidebar();
  await h.calls[0].reply(page([row('old')]));
  h.document.emit('aether-workspace-catalog-changed');
  h.entry().click();
  h.search.value = 'new';
  await h.calls[1].reply(page([row('old')],2));
  h.entry().click();
  assert.deepEqual(h.opens,[]);
  h.input('new');
  h.key('Enter');
  await h.calls[2].reply(page([row('wanted')],2));
  assert.equal(h.opens[0].id,'jterm:api:wanted');
});

test('a sidebar sync keeps a visible focused conversation in place but respects manual scrolling',async () => {
  const h = sidebar();
  const rows = Array.from({length:32},(_,i) => row(i));
  h.list.clientHeight = 140;
  h.list.replaceChildren = (...items) => {
    h.list.children = items;
    items.forEach((item,i) => { item.offsetTop = 220+i*40; item.offsetHeight = 38; });
  };
  await h.calls[0].reply(page(rows));
  h.list.scrollTop = 108;
  h.more(4).focus();
  h.document.emit('aether-workspace-catalog-changed');
  h.flush();
  await h.calls[1].reply(page([...rows].reverse(),2));
  assert.ok(h.document.activeElement === h.more(27));
  assert.equal(h.list.scrollTop,27*40-52);
  h.list.scrollTop = 12;
  h.document.emit('aether-workspace-catalog-changed');
  h.flush();
  await h.calls[2].reply(page(rows,3));
  assert.ok(h.document.activeElement === h.more(4));
  assert.equal(h.list.scrollTop,12);
  assert.deepEqual(h.opens,[]);
});

test('keyboard movement follows visible conversations through scheduled and in-flight background sync',async () => {
  for (const pending of [false,true]) {
    const h = sidebar(), first = row('first'), second = row('second');
    await h.calls[0].reply(page([first,second]));
    h.search.focus();
    h.document.emit('aether-workspace-attention-changed');
    if (pending) h.flush();
    h.key('ArrowDown');
    assert.ok(h.document.activeElement === h.entry());
    h.key('ArrowDown',{target:h.entry()});
    assert.ok(h.document.activeElement === h.entry(1));
    h.entry(1).click(); // Enter on the focused button
    assert.deepEqual(h.opens,[]);
    await h.calls[1].reply(page([row('new'),first,second],2));
    assert.deepEqual(h.opens,[{kind:'Api',id:second.id,generation:2}]);
  }
});

test('a removed keyboard target cannot redirect Enter to the first conversation',async () => {
  const h = sidebar(), first = row('first'), second = row('second');
  await h.calls[0].reply(page([first,second]));
  h.entry().focus();
  h.document.emit('aether-workspace-catalog-changed');
  h.flush();
  h.key('End',{target:h.entry()});
  assert.ok(h.document.activeElement === h.entry(1));
  await h.calls[1].reply(page([first],2));
  assert.ok(h.document.activeElement === h.list);
  h.key('Enter',{target:h.document.activeElement});
  assert.deepEqual(h.opens,[]);
  h.key('ArrowDown',{target:h.list});
  assert.ok(h.document.activeElement === h.entry());
});

test('search Enter during sync keeps the displayed match only while search retains focus',async () => {
  for (const action of ['reorder','remove','blur']) {
    const h = sidebar(), first = row('first'), second = row('second');
    await h.calls[0].reply(page([first,second]));
    h.search.focus();
    h.document.emit('aether-workspace-catalog-changed');
    h.key('Enter');
    if (action === 'blur') h.get('outside').focus();
    await h.calls[1].reply(page(action === 'remove' ? [second] : [second,first],2));
    assert.deepEqual(h.opens,action === 'reorder' ? [{kind:'Api',id:first.id,generation:2}] : []);
  }
});

test('failed sidebar sync returns a lost row to search and retry never opens a replacement',async () => {
  const h = sidebar();
  await h.calls[0].reply(page([row('target')]));
  h.entry().focus();
  h.document.emit('aether-workspace-attention-changed');
  h.entry().click();
  h.calls[1].reject(Error('List unavailable'));
  await tick();
  assert.ok(h.document.activeElement === h.search);
  assert.match(h.get('library-status').textContent,/List unavailable.*Enter/);
  h.key('Enter');
  h.key('Enter');
  assert.equal(h.calls.length,3);
  assert.equal(h.calls[2].action.operation,'refresh');
  await h.calls[2].reply(page([row('other')],2));
  assert.deepEqual(h.opens,[]);
  assert.ok(h.document.activeElement === h.search);
  h.key('ArrowDown');
  assert.ok(h.document.activeElement === h.entry());
});

test('failed sync respects other focus and keyboard refresh keeps search usable',async () => {
  const h = sidebar(), refresh = h.get('library-refresh'), outside = h.get('outside');
  await h.calls[0].reply(page([row('old')]));
  h.more().focus();
  h.document.emit('aether-workspace-catalog-changed');
  h.flush();
  outside.focus();
  h.calls[1].reject(Error('List unavailable'));
  await tick();
  assert.ok(h.document.activeElement === outside);
  refresh.focus();
  refresh.click();
  assert.ok(h.document.activeElement === h.search);
  h.input('new');
  h.key('Enter');
  await h.calls[2].reply(page([row('other')],2));
  assert.deepEqual(h.opens,[]);
  await h.calls[3].reply(page([row('new')],2));
  assert.deepEqual(h.opens,[{kind:'Api',id:'jterm:api:new',generation:2}]);
});

test('a sync during a click preserves exact CLI identity, duplicate labels and source privacy',async () => {
  const h = sidebar();
  const source = home => row('',{kind:'Cli',provider:'Codex',id:'jterm:cli:v1:'+JSON.stringify(['Codex','host',home,'same-id'])});
  const first = source('/private/alpha'), second = source('/private/beta');
  await h.calls[0].reply(page([first,second]));
  assert.match(h.entry(1).title,/Entry 2/);
  assert.doesNotMatch(h.entry(1).title,/private|same-id|jterm/);
  h.document.emit('aether-workspace-catalog-changed');
  h.entry(1).click();
  assert.equal(h.calls[1].action.operation,'sync');
  await h.calls[1].reply(page([{...second,pinned:true},first],2));
  assert.deepEqual(h.opens,[{kind:'Cli',id:second.id,generation:2}]);
  assert.match(h.entry().title,/Entry 2/);
  assert.equal(h.document.activeElement,h.get('workspace-input'));
  h.input('one');
  h.key('ArrowDown');
  await h.calls[2].reply(page([second],2));
  assert.match(h.entry().title,/Entry 2/);
  assert.equal(h.document.activeElement,h.entry());
});

test('a pending CLI click cannot follow a different runtime under the same source ID',async()=>{
  const h=sidebar();
  const cli=row('',{kind:'Cli',provider:'Codex',id:'jterm:cli:v1:fixture',running:true,
    live_epoch:'11111111-2222-4333-8444-555555555555'});
  await h.calls[0].reply(page([cli]));
  h.document.emit('aether-workspace-catalog-changed');
  h.entry().click();
  await h.calls[1].reply(page([{...cli,live_epoch:'21111111-2222-4333-8444-555555555555'}],2));
  assert.deepEqual(h.opens,[]);
  assert.match(h.get('library-status').textContent,/runtime changed/);
  h.entry().click();await tick();
  assert.equal(h.opens[0].id,cli.id);
});

test('failed rename drafts stay with their source through sync, reordering and external edits',async()=>{
  const h=sidebar(),first=row('first'),other=row('other');
  const name=h.get('conversation-name');
  await h.calls[0].reply(page([first,other]));
  h.more().click();
  name.value='Local draft';name.emit('input');
  h.get('conversation-rename').emit('submit');
  h.calls[1].reject(Error('receipt unavailable'));await tick();
  h.get('library-refresh').click();
  await h.calls[2].reply(page([other,{...first,title:'Remote name'}],2));
  h.more().click();
  assert.equal(name.value,other.title);
  assert.equal(h.get('conversation-revert').hidden,true);
  h.get('conversation-close').click();await tick();
  h.more(1).click();
  assert.equal(name.value,'Local draft');
  assert.match(h.get('conversation-draft').textContent,/changed elsewhere/);
  h.get('conversation-revert').click();
  assert.equal(name.value,'Remote name');
  assert.equal(h.get('conversation-draft').textContent,'');
  assert.equal(h.calls.length,3);
});

test('workspace supports keyboard navigation to first, last and the exact row menu',async()=>{
  const h=sidebar();
  await h.calls[0].reply(page([row('1'),row('2'),row('3',{title:'Last'})]));
  h.key('End',{target:h.entry()});
  assert.equal(h.document.activeElement,h.entry(2));
  h.key('Home',{target:h.entry(2)});
  assert.equal(h.document.activeElement,h.entry());
  h.key('ContextMenu',{target:h.entry(2)});
  assert.equal(h.get('conversation-name').value,'Last');
  assert.equal(h.get('conversation-actions').open,true);
});

test('sidebar paging measures the current list and includes unavailable rows without activating them',async () => {
  const h = sidebar();
  const offsets = [0,47,99,154,324,389,442,500,563,610,677,740];
  await h.calls[0].reply(page(offsets.map((_,i) => row(i,{available:i!==2}))));
  h.list.children.forEach((item,index) => { item.offsetTop = offsets[index]; });
  h.list.clientHeight = 111;
  const step = (key,target,expected) => {
    assert.equal(h.key(key,{target}).defaultPrevented,true);
    assert.ok(h.document.activeElement === expected);
  };
  step('PageDown',h.entry(),h.more(2));
  step('PageDown',h.more(2),h.entry(3));
  step('PageDown',h.entry(3),h.entry(4));
  h.list.clientHeight = 230;
  step('PageDown',h.entry(4),h.entry(7));
  step('PageUp',h.entry(7),h.entry(4));
  step('PageUp',h.entry(4),h.more(2));
  step('PageUp',h.more(2),h.entry());
  assert.equal(h.calls.length,1);
  assert.deepEqual(h.opens,[]);
});

test('pin and rename use exact IDs and archive is blocked while a session is attached',async () => {
  const h = sidebar();
  const active = row('a'), peer = row('b');
  await h.calls[0].reply(page([active,peer]));
  h.entry().click();
  await tick();
  h.more().click();
  assert.equal(h.get('conversation-archive').disabled,true);
  h.get('conversation-name').value = '  Name  ';
  h.get('conversation-rename').emit('submit');
  assert.deepEqual(h.calls[1].action,{operation:'organize',id:active.id,generation:1,change:{field:'rename',value:'Name'}});
  assert.deepEqual(h.renamed,[]);
  await h.calls[1].reply(page([peer,{...active,title:'Name'}],2));
  assert.deepEqual(h.renamed,[active.id]);
  h.more().click();
  h.get('conversation-pin').click();
  assert.deepEqual(h.calls[2].action,{operation:'organize',id:peer.id,generation:2,change:{field:'pin',value:true}});
  await h.calls[2].reply(page([{...peer,pinned:true},active],3));
  h.more().click();
  h.get('conversation-archive').click();
  assert.deepEqual(h.calls[3].action,{operation:'organize',id:peer.id,generation:3,change:{field:'archive',value:true}});
  await h.calls[3].reply(page([active],4));
  assert.equal(h.list.children.length,1);
});

test('Codex scope preserves other filters and restores the previous type without opening a session',async () => {
  const h = sidebar();
  await h.calls[0].reply(page());
  const project = h.get('library-project'), option = project.children[1];
  const kind = h.get('library-kind'), button = h.get('library-codex');
  project.value = '/work';
  kind.value = 'Task';
  h.get('library-archive').value = 'all';
  h.get('activity-running').click();
  await h.calls[1].reply(page());
  h.input('title:"修改 UI"');
  button.click();
  const filters = {query:'title:"修改 UI"',kind:'Cli',project:'/work',codex_cli:true,
    library:'all',activity:'running',pinned:false,offset:0};
  assert.deepEqual(h.calls[2].filters,filters);
  assert.deepEqual(h.calls[2].action,{operation:'filter',generation:1});
  assert.equal(button.getAttribute('aria-pressed'),'true');
  assert.equal(kind.value,'Cli');
  await h.calls[2].reply(page());
  assert.equal(project.children[1],option);
  h.navigation.find(undefined,{codexOnly:true});
  h.flush();
  assert.equal(h.document.activeElement,h.search);
  assert.equal(h.calls.length,3);
  button.click();
  assert.equal(button.getAttribute('aria-pressed'),'false');
  assert.equal(kind.value,'Task');
  delete filters.codex_cli;
  assert.deepEqual(h.calls[3].filters,{...filters,kind:'Task'});
  await h.calls[3].reply({...page(),projects:['/work','/new']});
  assert.equal(project.children[2].value,'/new');
  assert.equal(project.value,'/work');
  assert.deepEqual(h.opens,[]);
});

test('Codex palette entry reveals the sidebar, respects disabled mode and yields to manual filters',async () => {
  const h = sidebar();
  await h.calls[0].reply(page());
  const button = h.get('library-codex'), kind = h.get('library-kind');
  h.get('toggle-agent').click();
  h.navigation.find(undefined,{codexOnly:true});
  assert.equal(h.document.activeElement,h.search);
  assert.equal(h.calls[1].action.operation,'refresh');
  assert.equal(h.calls[1].filters.codex_cli,true);
  assert.equal(h.calls[1].filters.kind,'Cli');
  await h.calls[1].reply(page([],2));
  assert.equal(h.calls.length,2);
  kind.value = 'Api';
  kind.emit('change');
  assert.equal(button.getAttribute('aria-pressed'),'false');
  assert.equal(h.calls[2].filters.codex_cli,undefined);
  await h.calls[2].reply(page([],2));
  button.click();
  h.get('library-reset').click();
  await h.calls[3].reply(page([],2));
  assert.equal(h.calls[4].filters.kind,null);
  assert.equal(h.calls[4].filters.codex_cli,undefined);
  assert.equal(button.getAttribute('aria-pressed'),'false');
  await h.calls[4].reply(page([],2));
  assert.deepEqual(h.opens,[]);
  const off = sidebar(false);
  off.navigation.find(undefined,{codexOnly:true});
  assert.deepEqual(off.calls,[]);
  assert.equal(off.get('workspace-library').hidden,true);
});

test('palette search resets stale filters and disabled sidebar performs no discovery',async () => {
  const h = sidebar();
  await h.calls[0].reply(page());
  h.get('library-kind').value = 'Task';
  h.get('library-project').value = '/work';
  h.get('library-archive').value = 'archived';
  h.get('library-pinned').click();
  await h.calls[1].reply(page());
  h.navigation.find('provider:codex');
  assert.equal(h.document.activeElement,h.search);
  assert.deepEqual(h.calls[2].filters,{query:'provider:codex',project:null,kind:null,library:'active',
    pinned:false,activity:'all',offset:0});
  await h.calls[2].reply(page());
  h.navigation.find();
  assert.equal(h.search.value,'provider:codex');
  assert.equal(h.calls.length,3);
  const off = sidebar(false);
  off.navigation.find('anything');
  off.document.emit('aether-workspace-attention-changed');
  off.flush();
  assert.deepEqual(off.calls,[]);
  assert.equal(off.get('workspace-library').hidden,true);
});

test('view controllers belong to their document and Ctrl+Enter uses the enabled form button once', () => {
  const left = {}, right = {}, controller = {};
  registerWorkspaceView(left,'Api',controller);
  assert.equal(workspaceView(left,'Api'),controller);
  assert.equal(workspaceView(right,'Api'),undefined);
  assert.equal(workspaceView(left,'Task'),undefined);
  let presses = 0;
  const editor = events(), button = {click:() => presses++};
  installSendShortcut(editor,button);
  const send = extra => editor.emit('keydown',{key:'Enter',ctrlKey:true,...extra});
  for (const extra of [{isComposing:true},{keyCode:229},{ctrlKey:false},{key:'Process'},
    {shiftKey:true},{metaKey:true},{altKey:true},{getModifierState:() => true},{defaultPrevented:true}]) send(extra);
  assert.equal(presses,0);
  assert.equal(send().defaultPrevented,true);
  assert.equal(send({repeat:true}).defaultPrevented,true);
  button.disabled = true;
  send();
  assert.equal(presses,1);
});

test('stored widths are strict and temporary constraints leave usable space for the terminal', () => {
  for (const value of ['179','481',' 240','24px','-210','0380','240.0',null,260]) {
    assert.equal(savedWidth(value,'sidebar'),null);
  }
  assert.equal(savedWidth('180','sidebar'),180);
  assert.equal(savedWidth('520','session'),520);
  assert.equal(savedWidth('255','session'),null);
  for (const inspector of [false,true]) for (const collapsed of [false,true]) {
    for (let width=240; width<=1600; width++) {
      const w = workbenchWidths(width,{inspector,collapsed,sidebar:480,session:520});
      const available = width - (w.drawer ? 0 : w.navigation) - (w.overlay ? 0 : w.detail);
      assert.ok(available >= Math.min(width,w.drawer && inspector ? 420 : 480));
      assert.ok(w.navigation >= 0 && w.navigation <= w.sidebarMax);
      assert.ok(w.detail >= 0 && w.detail <= w.sessionMax);
      if (collapsed) assert.equal(w.navigation,0);
      if (!inspector) assert.equal(w.detail,0);
    }
  }
});

test('grips own only a captured primary drag and clamp the release position', () => {
  const {document,get} = fixture();
  const grip = get('sidebar-resize'), changes = [];
  let captured;
  grip.setPointerCapture = id => { captured = id; };
  grip.hasPointerCapture = id => captured === id;
  grip.releasePointerCapture = () => { captured = null; };
  installGrip(grip,{measure:() => ({width:255,preferred:null,min:180,max:480}),
    apply:(value,save) => changes.push([value,save])});
  const pointer = {button:0,pointerId:22,buttons:1,clientX:300,isPrimary:true};
  grip.emit('pointerdown',{...pointer,isPrimary:false});
  assert.equal(captured,undefined);
  assert.ok(grip.emit('pointerdown',pointer).defaultPrevented);
  grip.emit('pointermove',{...pointer,pointerId:99,clientX:320});
  grip.emit('pointerup',{...pointer,pointerId:99});
  assert.deepEqual(changes,[]);
  grip.emit('pointermove',{...pointer,clientX:350});
  grip.emit('pointerup',{...pointer,clientX:600});
  assert.deepEqual(changes,[[305,false],[480,true]]);
  assert.equal(captured,null);
  assert.equal(grip.dataset.dragging,undefined);
  grip.emit('pointerdown',pointer);
  grip.emit('pointermove',{...pointer,clientX:50});
  assert.equal(document.emit('keydown',{key:'Escape'}).defaultPrevented,true);
  grip.emit('pointerup',pointer);
  assert.deepEqual(changes.slice(-2),[[180,false],[null,false]]);
  grip.emit('pointerdown',pointer);
  grip.emit('pointercancel',pointer);
  assert.deepEqual(changes.at(-1),[null,false]);
  grip.emit('pointerdown',pointer);
  grip.emit('pointermove',{...pointer,clientX:350});
  document.defaultView.emit('blur');
  assert.deepEqual(changes.at(-1),[305,true]);
  grip.setPointerCapture = () => { throw Error('pointer lost'); };
  grip.emit('pointerdown',pointer);
  assert.equal(grip.dataset.dragging,undefined);
});

test('keyboard resizing mirrors the inspector edge, respects IME and supports reset', () => {
  const {get} = fixture();
  const grip = get('session-resize'), saves = [];
  installGrip(grip,{reversed:true,measure:() => ({width:360,min:260,max:460}),
    apply:(value,save) => { if (save) saves.push(value); }});
  for (const extra of [{isComposing:true},{keyCode:229},{altKey:true},{metaKey:true},{ctrlKey:true}]) {
    grip.emit('keydown',{key:'ArrowRight',...extra});
  }
  grip.emit('keydown',{key:'ArrowRight'});
  grip.emit('keydown',{key:'ArrowLeft',shiftKey:true});
  for (const key of ['Home','End','Enter']) grip.emit('keydown',{key});
  grip.emit('dblclick');
  assert.deepEqual(saves,[352,392,260,460,null,null]);
});

test('narrow drawers dismiss via Escape without overwriting the desktop width and visibility', () => {
  const {document,get} = fixture();
  const root = get('terminal-content'), sidebar = get('terminal-sidebar'), inspector = get('session-tools');
  root.clientWidth = 1160;
  let restored = false;
  const writes = [], held = [];
  const layout = installWorkbenchLayout(document,{read:key => key === 'aether.sidebar-width' ? '305' : '',
    write:(key,value) => writes.push([key,value]),requestFit(){},focusTerminal(){ restored = true; },
    holdKey:event => held.push(event.key)});
  assert.equal(root.style['--sidebar-size'],'305px');
  root.clientWidth = 840;
  inspector.setAttribute('data-docked','');
  inspector.open = true;
  inspector.emit('toggle');
  assert.equal(sidebar.hidden,true);
  assert.equal(root.style['--session-size'],'360px');
  get('terminal-sidebar-toggle').click();
  assert.equal(sidebar.hidden,false);
  assert.equal(document.activeElement,sidebar);
  document.emit('keydown',{target:sidebar,key:'Escape',defaultPrevented:true});
  assert.equal(sidebar.hidden,false);
  document.emit('keydown',{target:sidebar,key:'Escape'});
  assert.equal(sidebar.hidden,true);
  assert.equal(restored,true);
  assert.deepEqual(held,['Escape']);
  root.clientWidth = 500;
  layout.layout();
  assert.equal(root.style['--session-inset'],'0px');
  layout.hideOverlay();
  assert.equal(inspector.open,false);
  root.clientWidth = 1160;
  layout.layout();
  assert.equal(root.style['--sidebar-size'],'305px');
  assert.equal(sidebar.hidden,false);
  assert.deepEqual(writes,[]);
  layout.show(false);
  assert.deepEqual(writes,[['aether.sidebar-hidden','1']]);
});

test('chat has an independent width and gives the inspector priority without squeezing the PTY',async()=>{
  const {useChatDock}=await import('../web/chat-dock.js');
  assert.ok(useChatDock(null,1100));
  assert.equal(useChatDock(null,650),false);
  assert.ok(useChatDock('hidden',650));
  assert.equal(useChatDock('center',1600),false);
  assert.equal(savedWidth('319','chat'),null);
  assert.equal(savedWidth('720','chat'),720);
  for(const collapsed of [true,false])for(let width=240;width<=1920;width++){
    const w=workbenchWidths(width,{collapsed,chatOpen:true,chat:720,sidebar:480});
    const room=width-(w.drawer?0:w.navigation)-(w.overlay?0:w.detail);
    assert.ok(room>=Math.min(width,w.drawer?420:480));
    assert.ok(w.detail<=w.chatMax && w.detail<=width-10);
    assert.equal(w.overlay,width<740);
  }
  const {document,get}=fixture();
  const content=get('terminal-content'), dock=get('api-dock'), inspector=get('session-tools');
  content.clientWidth=1380;
  dock.setAttribute('data-docked','');
  const writes=[];
  const layout=installWorkbenchLayout(document,{read:key=>key==='aether.chat-width'?'428':null,
    write:(...value)=>writes.push(value),focusTerminal(){},requestFit(){}});
  assert.equal(content.style['--chat-size'],'428px');
  get('chat-resize').emit('keydown',{key:'ArrowLeft',shiftKey:true});
  assert.deepEqual(writes,[['aether.chat-width','460']]);
  inspector.setAttribute('data-docked','');inspector.open=true;inspector.emit('toggle');
  assert.equal(dock.hidden,true);
  assert.equal(content.style['--session-size'],'360px');
  inspector.open=false;inspector.emit('toggle');
  assert.equal(dock.hidden,false);
  content.clientWidth=600;layout.layout();
  assert.equal(content.style['--session-inset'],'0px');
  assert.ok(layout.chatOverlay());
  content.clientWidth=1380;layout.layout();
  assert.equal(content.style['--session-inset'],'460px');
  assert.equal(writes.length,1);
});

test('welcome backgrounds switch both heroes and restore independently of shell preferences', () => {
  function open(saved, keep, motion) {
    const heroes = ['terminal-empty', 'startup-welcome'].map(id => ({
      id, dataset: {}, prepend(nodes) { if (nodes.length) this.buttons = nodes; },
      querySelectorAll() { return this.buttons; },
    }));
    const wallpaper = {dataset:{}, prepend(nodes) { assert.deepEqual(nodes, []); }};
    const toggles = [events(), events(), events()], motionToggles = [events()], settings = events();
    Object.defineProperty(settings,'selectedOptions',{get:()=>[{textContent:settings.value}]});
    const template = {content: {cloneNode: () => ['aura', 'winter', 'christmas', 'rain', 'aurora', 'sakura', 'ocean', 'meteors', 'daylight', 'dunes', 'fireflies', 'orbit'].map(theme => ({
      dataset: {theme},
      setAttribute(name, value) { this[name] = value; },
      addEventListener(event, cb) { this[event] = cb; },
    }))}};
    const writes = [];
    const fields = {'workspace-wallpaper': wallpaper, 'workspace-theme': settings,
      'welcome-decoration': {content:{cloneNode:()=>[]}}, 'welcome-theme-picker': template};
    let document;
    const pickers = heroes.map(hero => {
      const summary = {...events(),setAttribute(){},focus(){document.activeElement=this;}};
      return {...events(),open:false,contains:node=>node===summary||hero.buttons?.includes(node),
        querySelector:selector=>selector==='summary'?summary:{textContent:''},
        querySelectorAll:()=>hero.buttons};
    });
    document={...events(),querySelector:()=>document.modal??null,querySelectorAll: selector => selector === '.welcome-hero' ? heroes :
      selector === '.keep-wallpaper' ? toggles : selector === '.animate-wallpaper' ? motionToggles : selector==='details.welcome-themes'?pickers:[],
      getElementById: id => fields[id]};
    const controller = installWelcomeThemes(document, {
      read(key) {
        if (key === 'aether.workspace-wallpaper') return keep;
        if (key === 'aether.wallpaper-animation') return motion;
        assert.equal(key, 'aether.welcome-theme');
        return saved;
      },
      write(key, value) { writes.push([key, value]); },
    });
    const check = (theme,enabled=true) => {
      assert.equal(wallpaper.dataset.theme, theme);
      assert.equal(settings.value, theme);
      assert.equal(wallpaper.hidden, !enabled);
      assert.ok(toggles.every(toggle => toggle.checked === enabled));
      for (const hero of heroes) {
        assert.equal(hero.dataset.theme, theme);
        assert.deepEqual(hero.buttons.filter(b => b['aria-pressed'] === 'true').map(b => b.dataset.theme), [theme]);
      }
    };
    return {check, heroes, writes, toggles, motionToggles, settings, pickers, document, controller};
  }
  const paused = open('winter', '0', '0');
  assert.equal(paused.motionToggles[0].checked, false);
  paused.settings.value = 'rain';
  paused.settings.emit('change');
  paused.check('rain', false);
  assert.equal(paused.controller.terminalPaper(), 0x111820);
  paused.controller([238,235,224]);
  assert.equal(paused.controller.terminalPaper(), 0xeeebe0);
  paused.check('rain', false);
  assert.equal(paused.motionToggles[0].checked, false);
  assert.equal(paused.controller.toggleWallpaperMotion(), true);
  paused.check('rain', false);
  assert.deepEqual(paused.writes, [['aether.welcome-theme','rain'],['aether.wallpaper-animation','1']]);
  paused.motionToggles[0].checked = false;
  paused.motionToggles[0].emit('change');
  assert.deepEqual(paused.writes.at(-1), ['aether.wallpaper-animation','0']);
  assert.equal(open('winter').motionToggles[0].checked, true);
  const named = open('winter', '0', '0');
  assert.deepEqual(named.controller.wallpaperState(),{theme:'winter',visible:false});
  assert.equal(named.controller.selectWallpaper('not-a-scene'),null);
  assert.deepEqual(named.writes,[]);
  named.controller.setWallpaperVisible(true);
  named.controller.setWallpaperVisible(true);
  named.check('winter');
  assert.equal(named.motionToggles[0].checked,false);
  assert.deepEqual(named.writes,[['aether.workspace-wallpaper','1'],['aether.workspace-wallpaper','1']]);
  assert.equal(named.controller.selectWallpaper('aurora'),'aurora');
  named.check('aurora');
  named.controller.setWallpaperVisible(false);
  named.controller.setWallpaperVisible(false);
  named.check('aurora',false);
  assert.equal(named.motionToggles[0].checked,false);
  assert.deepEqual(named.writes.slice(2),[['aether.welcome-theme','aurora'],['aether.workspace-wallpaper','1'],
    ['aether.workspace-wallpaper','0'],['aether.workspace-wallpaper','0']]);
  const restored = open('aurora','0','0');
  assert.deepEqual(restored.controller.wallpaperState(),named.controller.wallpaperState());
  assert.equal(restored.motionToggles[0].checked,false);
  const cycling = open('orbit','0');
  cycling.controller.cycleWallpaper(1);
  cycling.check('aura');
  assert.deepEqual(cycling.writes,[['aether.welcome-theme','aura'],['aether.workspace-wallpaper','1']]);
  cycling.controller.cycleWallpaper(-1);
  cycling.check('orbit');
  assert.equal(cycling.controller.toggleWallpaper(),false);
  cycling.check('orbit',false);
  assert.equal(cycling.controller.toggleWallpaper(),true);
  cycling.check('orbit');
  const handoff = open('winter');
  handoff.document.activeElement={id:'terminal-ime'};
  const ime=handoff.document.activeElement;
  handoff.pickers[0].open=true;
  handoff.heroes[0].buttons[10].pointerenter();
  assert.equal(handoff.heroes[0].dataset.theme,'fireflies');
  const composingKey=handoff.document.emit('keydown',{key:'ArrowRight',isComposing:true});
  assert.equal(composingKey.defaultPrevented,undefined);
  assert.equal(handoff.heroes[0].dataset.theme,'fireflies');
  handoff.document.emit('compositionstart');
  assert.equal(handoff.document.emit('keydown',{key:'Enter'}).defaultPrevented,undefined);
  assert.deepEqual(handoff.writes,[]);
  handoff.document.emit('compositionend');
  handoff.document.modal={};
  assert.equal(handoff.document.emit('keydown',{key:'ArrowRight'}).defaultPrevented,undefined);
  delete handoff.document.modal;
  const right=handoff.document.emit('keydown',{key:'ArrowRight'});
  assert.ok(right.defaultPrevented&&right.stopped,'gallery consumes movement before terminal input');
  assert.equal(handoff.heroes[0].dataset.theme,'orbit');
  assert.equal(handoff.document.activeElement,ime,'mixed input keeps terminal focus');
  const enter=handoff.document.emit('keydown',{key:'Enter'});
  assert.ok(enter.defaultPrevented&&enter.stopped);
  assert.ok(handoff.document.emit('keydown',{key:'Enter',repeat:true}).stopped);
  handoff.document.emit('keyup',{key:'Enter'});
  assert.equal(handoff.document.emit('keydown',{key:'Enter'}).stopped,undefined);
  handoff.check('orbit');
  assert.deepEqual(handoff.writes,[['aether.welcome-theme','orbit']]);
  assert.equal(handoff.document.activeElement,ime);
  handoff.pickers[0].open=true;
  handoff.document.emit('keydown',{key:'ArrowLeft'});
  assert.equal(handoff.heroes[0].dataset.theme,'fireflies','summary-open arrows start from saved scene');
  const escape=handoff.document.emit('keydown',{key:'Escape'});
  assert.ok(escape.defaultPrevented&&escape.stopped);
  handoff.check('orbit');
  const gallery = open('winter'), galleryMenu = gallery.pickers[0];
  const orbit = gallery.heroes[0].buttons.at(-1);
  const key = (key, flags) => gallery.document.emit('keydown',{key,code:key,...flags});
  const up = key => gallery.document.emit('keyup',{key,code:key});
  gallery.document.activeElement = ime;
  galleryMenu.open = true;
  key('ArrowDown');
  key('ArrowDown',{repeat:true});
  assert.equal(gallery.heroes[0].dataset.theme,'dunes');
  key('Escape');
  assert.ok(key('Escape',{repeat:true}).stopped);
  up('Escape');
  assert.ok(key('ArrowDown',{repeat:true}).stopped);
  up('ArrowDown');
  assert.equal(key('ArrowDown').stopped,undefined);
  galleryMenu.open = true;
  gallery.document.activeElement = orbit;
  orbit.focus();
  gallery.heroes[0].buttons[3].pointerenter();
  galleryMenu.emit('pointerleave');
  assert.equal(gallery.heroes[0].dataset.theme,'orbit','mouse leave returns to the focused option');
  key('Enter',{shiftKey:true});
  up('Shift');
  assert.ok(key('Enter').stopped,'GTK can restart Enter after Shift comes up');
  up('Enter');
  gallery.check('orbit');
  galleryMenu.open = true;
  gallery.heroes[0].buttons[3].focus();
  gallery.document.emit('focusin',{target:gallery.heroes[0].buttons[3]});
  assert.equal(galleryMenu.open,true);
  gallery.document.emit('focusin',{target:ime});
  assert.equal(galleryMenu.open,false);
  assert.equal(key('Enter').stopped,undefined,'the next focused control receives Enter');
  assert.deepEqual(gallery.writes,[['aether.welcome-theme','orbit']]);
  gallery.check('orbit');
  for (const saved of [null, 'old-theme']) open(saved).check('winter');
  const hidden = open('winter');
  hidden.pickers[0].open=true;
  hidden.heroes[0].buttons[10].pointerenter();
  hidden.pickers[0].getClientRects=()=>[];
  assert.equal(hidden.document.emit('keydown',{key:'Enter'}).stopped,undefined);
  assert.equal(hidden.pickers[0].open,false);
  hidden.check('winter');
  assert.deepEqual(hidden.writes,[]);
  const {check, heroes, writes, toggles, settings, pickers, document} = open('aura');
  check('aura');
  assert.deepEqual(writes, []);
  let keptFocus = false;
  heroes[1].buttons[2].mousedown({preventDefault: () => { keptFocus = true; }});
  assert.ok(keptFocus);
  heroes[1].buttons[2].pointerenter();
  assert.equal(heroes[0].dataset.theme,'christmas');
  assert.equal(settings.value,'aura','preview keeps the confirmed setting');
  assert.deepEqual(writes,[],'hover does not persist a choice');
  pickers[1].open=true;
  document.emit('keydown',{key:'Escape'});
  check('aura');
  assert.deepEqual(writes,[],'cancel restores without writing');
  heroes[1].buttons[2].focus();
  assert.equal(heroes[0].dataset.theme,'christmas');
  pickers[1].emit('pointerleave');
  check('aura');
  heroes[1].buttons[2].click();
  check('christmas');
  assert.deepEqual(writes, [['aether.welcome-theme', 'christmas']]);
  open(writes[0][1]).check('christmas');
  heroes[0].buttons[0].click();
  check('aura');
  toggles[1].checked = false;
  toggles[1].emit('change');
  check('aura',false);
  assert.deepEqual(writes.at(-1),['aether.workspace-wallpaper','0']);
  settings.value = 'winter';
  settings.emit('change');
  check('winter',false);
  assert.deepEqual(writes.at(-1),['aether.welcome-theme','winter']);
  open('winter','0').check('winter',false);
  toggles[2].checked = true;
  toggles[2].emit('change');
  check('winter');
  assert.deepEqual(writes.at(-1),['aether.workspace-wallpaper','1']);
  for (const theme of ['rain','aurora','sakura','ocean','meteors','daylight','dunes','fireflies','orbit']) {
    settings.value = theme;
    settings.emit('change');
    check(theme);
    assert.deepEqual(writes.at(-1),['aether.welcome-theme',theme]);
    open(theme).check(theme);
  }
});

test('an alternate screen can borrow a narrow sidebar without changing desktop preferences', () => {
  const {document,get} = fixture();
  const root=get('terminal-content'), sidebar=get('terminal-sidebar'), writes=[];
  let fits=0;
  root.clientWidth=775;
  const layout=installWorkbenchLayout(document,{read:()=>'', write:(...args)=>writes.push(args),
    requestFit(){fits++;},focusTerminal(){}});
  const original=root.style['--sidebar-size'];
  assert.equal(sidebar.hidden,false);
  layout.setAlternateScreen(true);
  assert.equal(sidebar.hidden,true);
  assert.equal(root.style['--sidebar-size'],'0px');
  layout.setAlternateScreen(true);
  assert.equal(fits,1);
  get('terminal-sidebar-toggle').click();
  assert.equal(sidebar.hidden,false);
  layout.dismissDrawer();
  assert.equal(sidebar.hidden,true);
  layout.setAlternateScreen(false);
  assert.equal(sidebar.hidden,false);
  assert.equal(root.style['--sidebar-size'],original);
  sidebar.focus();
  layout.setAlternateScreen(true);
  assert.equal(sidebar.hidden,false);
  root.clientWidth=1100;
  layout.layout();
  assert.equal(sidebar.hidden,false);
  assert.deepEqual(writes,[]);
});

test('the fullscreen sidebar breakpoint leaves primary screens and docked tools unchanged',()=>{
  for(const width of [699,700,775,959,960,1160]){
    const widths=opts=>workbenchWidths(width,{collapsed:false,...opts});
    assert.equal(widths({alternate:true}).drawer,width<960);
    assert.equal(widths({alternate:false}).drawer,width<700);
    for (const docked of [{inspector:true},{chatOpen:true}]){
      assert.deepEqual(widths({...docked,alternate:true}),widths(docked));
    }
  }
});

test('startup discovery stays visible and a direct action or timeout sends one refresh',async () => {
  for (const action of ['timeout','focus','find','refresh','enter','hide','off']) {
    const h=sidebar(action!=='off',{deferRefresh:true});
    assert.equal(h.get('workspace-library').hidden,action==='off',action);
    assert.equal(h.calls.length,0,action);
    if(action==='focus')h.get('workspace-library').emit('focusin');
    if(action==='find')h.navigation.find('focus');
    if(action==='refresh')h.get('library-refresh').click();
    if(action==='hide')h.get('toggle-agent').click();
    if(action==='enter'){h.input('focus');h.key('Enter');}
    const cancelled=action==='hide'||action==='off';
    assert.equal(h.calls.length,cancelled||action==='timeout'?0:1,action);
    h.flush();
    assert.equal(h.calls.length,cancelled?0:1,action);
    if(cancelled)continue;
    assert.equal(h.calls[0].action.operation,'refresh');
    if(action==='find'||action==='enter')assert.equal(h.calls[0].filters.query,'focus');
    await h.calls[0].reply(page([row('focus')]));
    if(action==='enter')assert.equal(h.opens[0].id,'jterm:api:focus');
    h.flush();
    assert.equal(h.calls.length,1,action);
  }
});

test('resizing into a drawer preserves active sidebar controls until explicit dismissal',()=>{
  const {document,get}=fixture();
  const root=get('terminal-content'),sidebar=get('terminal-sidebar'),field=get('terminal-filter');
  sidebar.append(field);
  root.clientWidth=1030;
  const writes=[];
  const layout=installWorkbenchLayout(document,{read:()=>'',write:(...args)=>writes.push(args),
    requestFit(){},focusTerminal(){get('ime-input').focus();}});
  field.focus();
  root.clientWidth=520;layout.layout();
  assert.equal(sidebar.hidden,false);
  assert.equal(document.activeElement,field);
  layout.dismissDrawer();
  assert.equal(sidebar.hidden,true);
  assert.equal(document.activeElement,get('ime-input'));
  root.clientWidth=1030;layout.layout();
  root.clientWidth=520;layout.layout();
  assert.equal(sidebar.hidden,true);
  assert.deepEqual(writes,[]);
});

test('a search in a temporary drawer survives widening with a hidden desktop sidebar', () => {
  const {document,get}=fixture();
  const root=get('terminal-content'),sidebar=get('terminal-sidebar'),field=get('library-query');
  const writes=[];
  root.clientWidth=440;
  sidebar.append(field);
  const layout=installWorkbenchLayout(document,{read:key=>key==='aether.sidebar-hidden'?'1':'',
    write:(...args)=>writes.push(args),requestFit(){},focusTerminal(){get('ime-input').focus();}});
  get('terminal-sidebar-toggle').click();
  field.focus();
  root.clientWidth=1240;
  layout.layout();
  assert.equal(sidebar.hidden,false);
  assert.equal(document.activeElement,field);
  document.emit('keydown',{key:'Escape',target:field});
  assert.equal(document.activeElement,get('ime-input'));
  layout.layout();
  assert.equal(sidebar.hidden,true);
  assert.deepEqual(writes,[]);
});

function mountWorkbench(document,get,options) {
  document.defaultView.MutationObserver = class { observe() {} };
  document.documentElement = get('html');
  document.querySelectorAll = () => [];
  document.querySelector = selector => selector === 'dialog:modal' ? (get('conversation-actions').open ? get('conversation-actions') : null) : get(selector);
  get('.terminal-workbench').getBoundingClientRect = () => ({left:0,top:0,width:360,bottom:740});
  get('terminal-tools').querySelector = get;
  get('chat-draft').scrollIntoView = () => {};
  get('chat-already-docked').after = () => {};
  return installWorkbench(document,{read:() => '',write(){},composing:() => false,requestFit(){},
    focusTerminal:() => get('ime-input').focus(),...options});
}

test('Save settings waits for a click before leaving the interface size field', () => {
  const {document,get}=fixture();
  const size=get('ui-font-size'), save=get('terminal-preferences-apply'), writes=[];
  let composing=false;
  mountWorkbench(document,get,{composing:()=>composing,write:(...entry)=>writes.push(entry)});
  assert.ok(!save.emit('pointerdown',{button:0}).defaultPrevented);
  size.focus();
  size.value='19';
  assert.ok(!save.emit('pointerdown',{button:2}).defaultPrevented);
  composing=true;
  save.click();
  assert.equal(document.activeElement,size);
  composing=false;
  assert.ok(save.emit('pointerdown',{button:0}).defaultPrevented);
  save.emit('pointercancel');
  assert.equal(document.activeElement,size);
  assert.deepEqual(writes,[]);
  save.focus=()=>{ size.emit('change'); document.activeElement=save; };
  assert.ok(save.emit('pointerdown',{button:0}).defaultPrevented);
  assert.ok(!save.emit('click').defaultPrevented);
  assert.equal(document.activeElement,save);
  assert.deepEqual(writes,[['aether.ui-font-size','19']]);
});

test('toggling the terminal list back to the workspace closes a temporary drawer only', () => {
  for (const width of [440,1240]) {
    const {document,get}=fixture();
    const sidebar=get('terminal-sidebar'),section=get('sidebar-terminals'),input=get('ime-input');
    get('terminal-content').clientWidth=width;
    section.scrollIntoView=()=>{};
    const workbench=mountWorkbench(document,get);
    input.focus();
    workbench.toggleTabs();
    assert.equal(sidebar.hidden,false);
    assert.equal(document.activeElement,width===440?sidebar:input);
    workbench.toggleTabs();
    assert.equal(sidebar.hidden,width===440);
    assert.equal(document.activeElement,input);
  }
});

test('dismissing the sidebar returns focus to the visible workspace above the terminal', () => {
  for (const mode of ['overlay','docked','terminal','center','modal']) {
    const {document,get} = fixture();
    const sidebar = get('terminal-sidebar'), field = get('library-query'), panel = get('terminal-tools');
    const modal = get('conversation-actions'), dock = get('api-dock');
    get('terminal-content').clientWidth = mode === 'docked' ? 800 : 320;
    if (mode !== 'terminal') dock.setAttribute('data-docked','');
    sidebar.append(field);
    mountWorkbench(document,get,{
      requestFit() {
        if (mode === 'modal' && sidebar.hidden) { modal.showModal(); modal.focus(); }
      },
    });
    get('terminal-sidebar-toggle').click();
    field.focus();
    if (mode === 'center') { panel.dataset.center = 'all'; panel.open = true; }
    const escape = extra => document.emit('keydown',{key:'Escape',target:field,...extra});
    for (const guard of [{isComposing:true},{keyCode:229},{repeat:true},{defaultPrevented:true}]) {
      escape(guard);
      assert.equal(sidebar.hidden,false);
      assert.equal(document.activeElement,field);
    }
    escape();
    assert.equal(sidebar.hidden,true);
    const expected = {overlay:'chat-draft',docked:'ime-input',terminal:'ime-input',center:'center-heading',modal:'conversation-actions'};
    assert.equal(document.activeElement,get(expected[mode]),mode);
    if (mode === 'overlay') {
      const toggle=get('terminal-sidebar-toggle');
      toggle.click();
      assert.equal(document.activeElement,sidebar);
      toggle.focus();
      toggle.click();
      assert.equal(document.activeElement,get('chat-draft'));
      dock.emit('keydown',{key:'Escape',target:{closest:() => null}});
      assert.equal(dock.hidden,true);
      assert.equal(document.activeElement,get('ime-input'));
    }
  }
});

test('Settings keeps the parent form and return button in place while opening child dialogs', () => {
  const {document,get} = fixture();
  mountWorkbench(document,get);
  const parent = get('appearance');
  parent.showModal();
  for (const [name,destination] of [['clipboard','terminal-clipboard-open'],['notifications','notification-settings-open'],
    ['shortcuts','shortcut-settings-open']]) {
    const source = get('settings-'+name);
    let origin;
    get(destination).addEventListener('click',() => { origin = document.activeElement; });
    get('terminal-font-family').focus();
    source.click();
    assert.equal(origin,source);
    assert.equal(parent.open,true);
  }
});

test('the Terminal and tool toggles keep their physical Enter press out of the restored prompt', () => {
  const {document,get} = fixture(), held = createHeldKeys();
  mountWorkbench(document,get,{holdKey:held.hold});
  for (const id of ['terminal-tab','terminal-sidebar-toggle','workspace-chat-open','rail-notebook','rail-files','rail-vim']) {
    for (const code of ['Enter','NumpadEnter']) {
      const key = {key:'Enter',code};
      const press = extra => get(id).emit('keydown',{...key,...extra});
      for (const guard of [{isComposing:true},{keyCode:229},{defaultPrevented:true}]) press(guard);
      get('rail-search').emit('keydown',key);
      assert.equal(held.blocks({...key,repeat:true}),false);
      assert.equal(press({shiftKey:true}).defaultPrevented,undefined);
      held.release({key:'Shift',code:'ShiftLeft'});
      assert.equal(held.blocks(key),true);
      assert.equal(held.blocks({...key,repeat:true}),true);
      held.release(key);
      assert.equal(held.blocks(key),false);
    }
    for (const key of [' ','Escape']) {
      get(id).emit('keydown',{key});
      assert.equal(held.blocks({key,repeat:true}),false);
    }
  }
});

test('returning from Files by keyboard keeps Enter and Escape out of the shell until release', () => {
  const {document,get} = fixture(), held = createHeldKeys();
  const panel = get('terminal-tools'), back = get('center-back'), heading = get('center-heading');
  heading.closest = () => null;
  let closed = 0;
  mountWorkbench(document,get,{holdKey:held.hold,toolPanelFocus:{close(){ closed++; }}});
  for (const code of ['Enter','NumpadEnter','Escape']) {
    panel.dataset.center = 'ssh-files';
    const escape = code === 'Escape', before = closed;
    const key = {code,key:escape?'Escape':'Enter'};
    const press = extra => (escape?panel:back).emit('keydown',{target:escape?heading:back,...key,...extra});
    for (const guard of [{isComposing:true},{keyCode:229},{defaultPrevented:true}]) {
      press(guard);
      assert.equal(held.blocks({...key,repeat:true}),false);
    }
    panel.emit('keydown',{target:{closest:() => get('files-filter')},...key});
    assert.equal(held.blocks({...key,repeat:true}),false);
    assert.equal(press({repeat:true}).defaultPrevented,true);
    assert.equal(closed,before);
    const initial = press();
    if (!escape && !initial.defaultPrevented) back.click();
    assert.equal(closed,before+1);
    assert.equal(held.blocks({...key,repeat:true}),true);
    held.release(key);
    assert.equal(held.blocks(key),false);
    assert.equal(held.blocks({...key,repeat:true}),false);
  }
});

test('settings dialogs keep Enter and Escape out of the next surface without consuming the first press', () => {
  const {document,get} = fixture(), held = [];
  mountWorkbench(document,get,{holdKey:event => held.push(event.code)});
  for (const id of ['appearance','terminal-clipboard-settings','notification-settings']) {
    for (const code of ['Enter','NumpadEnter','Escape']) {
      const key = code === 'Escape' ? code : 'Enter';
      const press = extra => get(id).emit('keydown',{key,code,...extra});
      for (const guard of [{isComposing:true},{keyCode:229},{defaultPrevented:true}]) press(guard);
      assert.equal(held.length,0);
      assert.equal(press().defaultPrevented,undefined);
      assert.equal(press({repeat:true}).defaultPrevented,true);
      assert.deepEqual(held.splice(0),[code]);
    }
  }
});
