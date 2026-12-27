import test from 'node:test';
import assert from 'node:assert/strict';
import {installRemoteWorkspace} from '../web/remote-workspace.js';

const source = {view:'11111111-1111-4111-8111-111111111111', alias:'work', host_id:'host'};
const anchor = {conversation:'conversation', event_id:'event', revision:'r1'};
function snapshot(changes = {}) {
  return {kind:'state', state:{
    source, revision:1, busy:false, connected:true, query:'term', conversation:'conversation',
    rows:[{id:'conversation',title:'Private title',provider:'client',kind:'Cli',directory:'/private',status:'saved'}],
    total:1, more_rows:false, hits:[{title:'A',source:'CLI',snippet:'Private snippet',anchor}],
    more_hits:true, coverage:'Partial', document:{anchor,source:'CLI',text:'Private text'},
    ...changes
  }};
}
const settle = () => new Promise(setImmediate);
async function fixture(...responses) {
  const calls = [], nodes = new Map();
  const element = tag => ({
    tag,nodeType:1,value:'',textContent:'',hidden:false,disabled:false,children:[],events:new Map(),
    addEventListener(name,fn) { this.events.set(name,fn); },
    fire(name,opts={}) { this.events.get(name)?.({preventDefault(){},...opts}); },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    querySelectorAll(tag) { return this.children.flatMap(child=>child.tag===tag?[child]:child.querySelectorAll(tag)); }
  });
  function getElementById(id) {
    if (!nodes.has(id)) nodes.set(id,element());
    return nodes.get(id);
  }
  const get = key => getElementById('rws-'+key);
  installRemoteWorkspace({getElementById,createElement:element}, async (name,{request,action}) => {
    calls.push(action);
    assert.equal(name,'workspace_remote');
    const reply = responses.shift();
    return {request,value:typeof reply==='function'?await reply():reply};
  });
  await settle();
  return {get,calls,hit:()=>get('hits').querySelectorAll('button')[0],remote:getElementById('pws-remote-option')};
}

function connect(get, alias = source.alias, host = source.host_id) {
  get('alias').value = alias;
  get('host-id').value = host;
  get('executable').value = '/bin/fixture';
  get('connect').fire('submit');
}

test('lost initial inspection offers one explicit retry and keeps Connect available when closed', async () => {
  let finish;
  const {get,calls} = await fixture(()=>{throw Error('No initial reply');},
    ()=>new Promise(resolve=>{finish=resolve;}),snapshot());
  assert.equal(get('browser').hidden,true);
  assert.equal(get('retry').hidden,false);
  assert.equal(get('open').disabled,false);
  get('retry').fire('click');
  assert.equal(get('retry').disabled,true);
  assert.equal(get('open').disabled,true);
  get('retry').fire('click');
  get('connect').fire('submit');
  finish({kind:'closed'});
  await settle();
  assert.deepEqual(calls,[{operation:'inspect'},{operation:'inspect'}]);
  assert.equal(get('connect').hidden,false);
  assert.equal(get('retry').hidden,true);
  assert.equal(get('open').disabled,false);
  connect(get);
  await settle();
  assert.equal(get('text').textContent,'Private text');
});

test('lost Connect can recover only the submitted host without replaying Connect', async () => {
  const {get,calls,remote} = await fixture({kind:'closed'},()=>{throw Error('Lost reply');},
    snapshot({source:{...source,alias:'other'}}),snapshot({source:{...source,host_id:'other-id'}}),snapshot());
  connect(get,' work ',' host ');
  await settle();
  assert.equal(get('retry').hidden,false);
  assert.equal(get('open').disabled,false);
  for (const [alias,id] of [['other','host'],['work','other-id']]) {
    get('alias').value = alias;
    get('host-id').value = id;
    get('retry').fire('click');
    await settle();
    assert.match(get('status').textContent,/source or revision changed/);
    assert.equal(get('browser').hidden,true);
    assert.equal(get('source').textContent,'');
    assert.equal(get('text').textContent,'');
    assert.equal(remote.disabled,true);
    assert.equal(get('retry').disabled,false);
  }
  get('retry').fire('click');
  await settle();
  assert.equal(get('connect').hidden,true);
  assert.equal(get('retry').hidden,true);
  assert.equal(get('status').textContent,'1 remote conversation.');
  assert.equal(get('text').textContent,'Private text');
  assert.equal(remote.disabled,false);
  get('retry').fire('click');
  assert.deepEqual(calls.map(a=>a.operation),['inspect','connect','inspect','inspect','inspect']);
});

test('a failed Connect allows correction or returning to an idle form via Inspect', async () => {
  const fail = () => { throw Error('Invalid configuration'); };
  const {get,calls} = await fixture({kind:'closed'},fail,{kind:'closed'},fail,{kind:'closed'},snapshot());
  connect(get,'wrong');
  await settle();
  assert.equal(get('status').textContent,'Invalid configuration');
  get('retry').fire('click');
  await settle();
  assert.equal(get('retry').hidden,true);
  assert.equal(get('alias').value,'wrong');
  assert.equal(get('open').disabled,false);
  connect(get,'wrong');
  await settle();
  assert.equal(get('alias').disabled,false);
  connect(get);
  await settle();
  assert.equal(get('text').textContent,'Private text');
  assert.deepEqual(calls.map(a=>a.operation),['inspect','connect','inspect','connect','inspect','connect']);
  assert.equal(calls.at(-1).alias,source.alias);
});

test('submitting another host after a lost Connect restores the original connection before replacing it', async () => {
  const {get,calls} = await fixture({kind:'closed'},()=>{throw Error('Lost Connect');},snapshot());
  connect(get);
  await settle();
  connect(get,'another','another-id');
  await settle();
  assert.deepEqual(calls.map(a=>a.operation),['inspect','connect','inspect']);
  assert.match(get('source').textContent,/work · host/);
  assert.match(get('status').textContent,/Disconnect it before connecting/);
  assert.equal(get('disconnect').disabled,false);
  assert.equal(get('connect').hidden,true);
});

test('an unknown active host discovered before Connect requires a separate explicit inspection', async () => {
  const {get,calls,remote} = await fixture(()=>{throw Error('Lost initial inspection');},snapshot(),snapshot({revision:2}));
  connect(get,'another','another-id');
  await settle();
  assert.deepEqual(calls,[{operation:'inspect'},{operation:'inspect'}]);
  assert.match(get('status').textContent,/different Workspace/);
  assert.equal(get('browser').hidden,true);
  assert.equal(get('source').textContent,'');
  assert.equal(get('text').textContent,'');
  assert.equal(remote.disabled,true);
  get('retry').fire('click');
  await settle();
  assert.equal(calls.length,3);
  assert.equal(calls[2].operation,'inspect');
  assert.match(get('source').textContent,/work · host/);
  assert.equal(get('disconnect').disabled,false);
});

test('composition never sends preedit or advances a previous remote search', async () => {
  const {get,calls,hit} = await fixture(snapshot(),snapshot({revision:2,query:'证据'}));
  const query = get('query'), old = hit();
  query.fire('compositionstart');
  query.value = 'zheng';
  query.fire('input',{isComposing:true});
  query.fire('compositionend',{data:''});
  assert.equal(get('submit').disabled,true);
  assert.equal(get('more').disabled,true);
  assert.equal(hit(),old);
  assert.equal(old.disabled,true);
  get('search').fire('submit');
  get('more').fire('click');
  old.fire('click');
  query.value = '证据';
  query.fire('input');
  get('search').fire('submit');
  assert.deepEqual(calls,[{operation:'inspect'}]);
  query.fire('keyup');
  assert.equal(get('document').hidden,true);
  assert.equal(hit(),undefined);
  get('search').fire('submit');
  await settle();
  assert.deepEqual(calls[1],{operation:'command',view:source.view,revision:1,
    command:{kind:'search',query:'证据',conversation:'conversation'}});
  assert.equal(hit().disabled,false);
});

test('retired hits and stale pagination stay inert even when a query is restored', async () => {
  const {get,calls,hit} = await fixture(snapshot(),snapshot({revision:2,more_hits:false}));
  const old = hit();
  get('query').value = 'changed';
  get('query').fire('input');
  get('more').fire('click');
  get('query').value = 'term';
  get('query').fire('input');
  old.fire('click');
  get('next').fire('click');
  get('connect').fire('submit');
  assert.equal(calls.length,1);
  hit().fire('click');
  await settle();
  assert.deepEqual(calls[1].command,{kind:'read',anchor});
  get('more').fire('click');
  assert.equal(calls.length,2);
});

test('disconnect retires all evidence before the receipt and a late read cannot restore it', async () => {
  let resolveRead, rejectClose;
  const {get,calls,hit,remote} = await fixture(snapshot(),()=>new Promise(resolve=>{resolveRead=resolve;}),
    ()=>new Promise((_,reject)=>{rejectClose=reject;}),{kind:'closed'});
  const old = hit();
  old.fire('click');
  get('disconnect').fire('click');
  function retired() {
    assert.equal(remote.disabled,true);
    for (const field of ['source','anchor','text','coverage','row']) assert.equal(get(field).textContent,'');
    assert.equal(get('query').value,'');
    assert.equal(get('conversation').children.length,1);
    assert.equal(get('document').hidden,true);
    assert.equal(hit(),undefined);
  }
  retired();
  rejectClose(Error('Lost close reply'));
  resolveRead(snapshot({revision:2}));
  await settle();
  retired();
  assert.equal(get('disconnect').disabled,false);
  assert.equal(get('refresh').disabled,true);
  assert.equal(get('connect').hidden,true);
  old.fire('click');
  get('search').fire('submit');
  get('disconnect').fire('click');
  await settle();
  assert.equal(get('connect').hidden,false);
  assert.deepEqual(calls.map(a=>a.operation),['inspect','command','disconnect','inspect']);
});

test('an unconfirmed close retries only for the original remote view', async () => {
  for (const view of [source.view,'22222222-2222-4222-8222-222222222222']) {
    const {get,calls,remote} = await fixture(snapshot(),snapshot({revision:2}),
      snapshot({source:{...source,view},revision:3}),{kind:'closed'});
    get('disconnect').fire('click');
    await settle();
    assert.equal(get('text').textContent,'');
    assert.equal(remote.disabled,true);
    get('disconnect').fire('click');
    await settle();
    assert.equal(calls.filter(a=>a.operation==='disconnect').length,view===source.view?2:1);
    assert.equal(get('text').textContent,'');
    assert.equal(remote.disabled,true);
  }
});

test('recover a lost poll by explicit inspection without repeating a remote command', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const {get,calls} = await fixture(snapshot({busy:true}),{kind:'unchanged'},()=>{throw Error('Lost reply');},
    snapshot({revision:1,busy:true}),snapshot({revision:3,busy:true}),snapshot({revision:4}));
  t.mock.timers.tick(160);
  await settle();
  t.mock.timers.tick(160);
  await settle();
  assert.equal(get('refresh').disabled,false);
  assert.equal(get('refresh').textContent,'Retry status');
  assert.equal(get('submit').disabled,true);
  t.mock.timers.tick(3000);
  assert.equal(calls.length,3);
  get('refresh').fire('click');
  await settle();
  assert.equal(get('submit').disabled,true);
  assert.match(get('status').textContent,/revision changed/);
  get('refresh').fire('click');
  await settle();
  assert.equal(get('refresh').textContent,'Refresh catalog');
  assert.equal(get('refresh').disabled,true);
  t.mock.timers.tick(160);
  await settle();
  assert.equal(get('submit').disabled,false);
  assert.deepEqual(calls.map(a=>a.operation),['inspect','poll','poll','inspect','inspect','poll']);
});

test('malformed evidence cannot replace the active view, and a lost command can be resynced', async () => {
  const {get,calls,hit} = await fixture(snapshot({document:null}),snapshot({revision:2,
    document:{anchor:{...anchor,revision:'wrong'},text:'Wrong document'}}),
    snapshot({source:{...source,host_id:'replacement'},revision:3}),snapshot({revision:4}));
  hit().fire('click');
  await settle();
  assert.match(get('status').textContent,/Invalid remote Workspace snapshot/);
  assert.equal(get('text').textContent,'');
  get('refresh').fire('click');
  await settle();
  assert.match(get('status').textContent,/source or revision changed/);
  assert.equal(get('text').textContent,'');
  get('refresh').fire('click');
  await settle();
  assert.equal(get('text').textContent,'Private text');
  assert.deepEqual(calls.map(a=>a.operation),['inspect','command','inspect','inspect']);
});

test('unverified views expose no conversation or evidence but retain refresh and disconnect', async () => {
  const {get,calls,hit,remote} = await fixture(snapshot({connected:false}));
  assert.equal(get('query').value,'');
  assert.equal(get('conversation').children.length,1);
  assert.equal(get('row').textContent,'');
  assert.equal(get('document').hidden,true);
  assert.equal(hit(),undefined);
  assert.equal(remote.disabled,true);
  assert.equal(get('refresh').disabled,false);
  assert.equal(get('disconnect').disabled,false);
  get('search').fire('submit');
  get('more').fire('click');
  assert.equal(calls.length,1);
});

test('remote evidence find stays local and disconnect clears its document, match and position', async () => {
  const {get,calls} = await fixture(snapshot(),{kind:'closed'});
  get('find').value='private';
  get('find').fire('input');
  assert.match(get('find-status').textContent,/1 of 1/);
  get('goto-line').value='1:2';
  get('goto-line').fire('input');
  get('goto').fire('click');
  assert.equal(get('find-status').textContent,'Line 1, column 2');
  assert.deepEqual(calls,[{operation:'inspect'}]);
  get('disconnect').fire('click');
  assert.equal(get('find-status').textContent,'');
  assert.equal(get('find').value,'');
  assert.equal(get('goto-line').value,'');
  assert.equal(get('text').textContent,'');
  await settle();
});

test('an exact read must return the requested anchor even if the other record is on the same page',async()=>{
  const other={...anchor,event_id:'different'};
  const hits=[anchor,other].map(anchor=>({anchor,title:'Test',source:'CLI',snippet:'Same'}));
  const {hit,get}=await fixture(snapshot({hits,document:null}),
    snapshot({hits,revision:2,document:{anchor:other,text:'Not requested',source:'CLI'}}));
  hit().fire('click');
  await settle();
  assert.match(get('status').textContent,/Invalid remote Workspace snapshot/);
  assert.equal(get('text').textContent,'');
  assert.equal(get('document').hidden,true);
});
