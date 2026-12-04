import test from 'node:test';
import assert from 'node:assert/strict';
import {installProjectWorkingSet,validateProjectWorkingSet} from '../web/project-working-set.js';

const view='11111111-1111-4111-8111-111111111111',epoch='22222222-2222-4222-8222-222222222222';
const local={kind:'local'};
const entry=(kind='Cli',state='running')=>({conversation:`jterm:${kind==='Cli'?'cli':'task'}:fixture-${state}`,
  kind,title:'Fixture',state,epoch:state==='running'?epoch:null,cwd:state==='running'?'/project':null,
  worktree:kind==='Task'?'/project/managed':null});
const value=(source=local,queryRoot='/project')=>({source,query_root:queryRoot,
  expected_host_id:source.kind==='remote'?source.host_id:'host-local',snapshot:{
    host_id:source.kind==='remote'?source.host_id:'host-local',root:queryRoot,revision:'a'.repeat(64),
    truncated:false,entries:[entry()]}});
const settle=()=>new Promise(setImmediate);
function fixture(respond=async args=>({request:args.request,value:value(args.source,args.root)})){
  const nodes=new Map(),calls=[];
  const element=(tag='')=>({tag,value:'',textContent:'',disabled:false,hidden:false,children:[],events:new Map(),
    addEventListener(name,handler){this.events.set(name,handler);},fire(name){this.events.get(name)?.({preventDefault(){}});},
    append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;}});
  const get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  let remote=null;
  const panel=installProjectWorkingSet({getElementById:get,createElement:element},async(command,args)=>{
    assert.equal(command,'workspace_project_working_set');calls.push(args);return respond(args);
  },()=>remote);
  const setRoot=root=>{get('pws-root').value=root;get('pws-root').fire('input');};setRoot('/project');
  return {get,panel,calls,setRoot,setRemote:next=>{remote=next;panel.controls();},
    async query(){get('pws-query').fire('submit');await settle();}};
}
function strings(node){return [node.textContent,...node.children.flatMap(strings)].filter(Boolean).join('\n');}

test('local review is explicit and renders host activity without activation controls',async()=>{
  const h=fixture();assert.deepEqual(h.calls,[]);await h.query();
  assert.deepEqual(h.calls,[{request:1,source:local,root:'/project'}]);
  assert.equal(h.get('pws-snapshot').hidden,false);
  assert.equal(h.get('pws-host').textContent,'Owning host: host-local');
  assert.match(strings(h.get('pws-entries')),new RegExp(`Live epoch: ${epoch}`));
  assert.match(strings(h.get('pws-entries')),/CWD: \/project/);
  assert.equal(h.get('pws-bounds').hidden,true);
  assert.equal(h.get('pws-entries').children[0].children.some(node=>node.tag==='button'),false);
});

test('remote review uses only the existing verified host identity and host-side root',async()=>{
  const h=fixture();h.get('pws-source').value='remote';h.get('pws-source').fire('change');await h.query();
  assert.deepEqual(h.calls,[]);
  h.setRemote({view,host_id:'host-remote',alias:'workstation'});h.setRoot('/remote/project');await h.query();
  assert.deepEqual(h.calls,[{request:1,source:{kind:'remote',view,host_id:'host-remote'},root:'/remote/project'}]);
  assert.equal(h.get('pws-host').textContent,'Owning host: host-remote');
  assert.match(h.get('pws-remote-option').textContent,/workstation/);
});

test('snapshot identity, kind, bounds and epoch constraints reject malformed evidence',()=>{
  for(const change of [
    v=>{v.expected_host_id='foreign';},v=>{v.query_root='/other';},v=>{v.source={kind:'remote',view,host_id:'other'};},
    v=>{v.snapshot.revision='sha256:'+'a'.repeat(64);},v=>{v.snapshot.entries[0].kind='cli';},
    v=>{v.snapshot.entries[0].epoch=null;},v=>{v.snapshot.entries[0].state='unknown';},
    v=>{v.snapshot.entries.push({...v.snapshot.entries[0]});},v=>{v.snapshot.entries=Array.from({length:65},()=>entry());},
    v=>{v.snapshot.entries[0].title='x'.repeat(257);},v=>{v.snapshot.entries[0].cwd='relative';},
  ]){const v=value();change(v);assert.throws(()=>validateProjectWorkingSet(v,local,'/project'),/Invalid/);}
  for(const state of ['interrupted','saved','busy','unconfirmed']){
    const v=value();v.snapshot.entries=[entry('Task',state)];assert.equal(validateProjectWorkingSet(v,local,'/project'),v.snapshot);
    v.snapshot.entries[0].epoch=epoch;assert.throws(()=>validateProjectWorkingSet(v,local,'/project'),/Invalid/);
  }
});

test('incomplete and uncertain activity is explicit while saved records avoid unavailable filler',async()=>{
  const h=fixture(async args=>{
    const v=value();v.snapshot.truncated=true;
    v.snapshot.entries=[entry('Task','saved'),entry('Cli','unconfirmed'),entry('Task','busy')];
    v.snapshot.entries[0].title='<script>Saved</script>';
    return {request:args.request,value:v};
  });await h.query();assert.equal(h.get('pws-bounds').hidden,false);assert.match(h.get('pws-bounds').textContent,/Incomplete/);
  const [saved,uncertain,busy]=h.get('pws-entries').children;
  assert.match(strings(saved),/<script>Saved<\/script>/);assert.doesNotMatch(strings(saved),/unavailable|No live epoch/);
  assert.match(strings(saved),/Registered worktree/);
  assert.match(strings(uncertain),/Unconfirmed.*CWD unavailable/);assert.match(strings(busy),/Busy/);
  assert.match(strings(busy),/CWD unavailable/);
});

test('edited root and replaced remote source discard late replies without another query',async()=>{
  for(const replace of [h=>h.setRoot('/other'),h=>h.setRemote({view:epoch,host_id:'host-remote',alias:'workstation'})]){
    let finish;const h=fixture(args=>new Promise(resolve=>{finish=()=>resolve({request:args.request,value:value(args.source,args.root)});}));
    h.setRemote({view,host_id:'host-remote',alias:'workstation'});h.get('pws-source').value='remote';h.get('pws-source').fire('change');
    h.get('pws-query').fire('submit');await settle();assert.equal(h.get('pws-review').disabled,true);
    replace(h);finish();await settle();assert.equal(h.get('pws-snapshot').hidden,true);assert.equal(h.calls.length,1);
  }
});

test('request mismatch and transport error hide stale results and do not retry',async()=>{
  let mismatch=false;
  const h=fixture(async args=>({request:args.request+(mismatch?1:0),value:value()}));await h.query();
  mismatch=true;await h.query();assert.equal(h.get('pws-snapshot').hidden,true);assert.match(h.get('pws-status').textContent,/Stale/);
  const broken=fixture(async()=>{throw new Error('Owning host unavailable');});await broken.query();
  assert.match(broken.get('pws-status').textContent,/Owning host unavailable/);assert.equal(broken.calls.length,1);
});

test('invalid project root sends no query',async()=>{
  const h=fixture();for(const path of ['relative','/bad\0root','/'+String.fromCharCode(0xd800)]){
    h.setRoot(path);await h.query();assert.deepEqual(h.calls,[]);
  }
});

test('project path component bytes including trailing spaces are preserved exactly',async()=>{
  const h=fixture();h.setRoot('/project ');await h.query();
  assert.equal(h.calls[0].root,'/project ');
  assert.equal(h.get('pws-project').textContent,'Host-side project root: /project ');
  assert.throws(()=>validateProjectWorkingSet({...value(),source:null},local,'/project'),/Invalid project/);
});
