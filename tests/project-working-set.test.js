import test from 'node:test';
import assert from 'node:assert/strict';
import {installProjectWorkingSet,validateProjectWorkingSet,validateProjectTerminal} from '../web/project-working-set.js';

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
function fixture(respond=async args=>({request:args.request,value:value(args.source,args.root)}),terminalRespond=async args=>({request:args.request,value:terminalValue(args)}),handoff){
  const nodes=new Map(),calls=[];
  const element=(tag='')=>({tag,value:'',textContent:'',disabled:false,hidden:false,children:[],events:new Map(),
    addEventListener(name,handler){this.events.set(name,handler);},fire(name){this.events.get(name)?.({preventDefault(){}});},
    append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;}});
  const get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  let remote=null;
  const panel=installProjectWorkingSet({getElementById:get,createElement:element},async(command,args)=>{
    calls.push({...args,...(command==='workspace_project_terminal'?{command}:{})});
    return command==='workspace_project_terminal'?terminalRespond(args):respond(args);
  },()=>remote,{clearPaint(){},acceptFull(_previous,frame,owner){assert.equal(frame.session,owner.session);return frame;},paint(_canvas,frame){get('painted').value=frame;}},handoff);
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
  assert.equal(h.get('pws-entries').children[0].children.filter(node=>node.tag==='button').length,1);
  assert.equal(h.get('pws-terminal').hidden,true);
});

test('remote review uses only the existing verified host identity and host-side root',async()=>{
  const h=fixture();h.get('pws-source').value='remote';h.get('pws-source').fire('change');await h.query();
  assert.deepEqual(h.calls,[]);
  h.setRemote({view,host_id:'host-remote',alias:'workstation'});h.setRoot('/remote/project');await h.query();
  assert.deepEqual(h.calls,[{request:1,source:{kind:'remote',view,host_id:'host-remote'},root:'/remote/project'}]);
  assert.equal(h.get('pws-host').textContent,'Owning host: host-remote');
  assert.match(h.get('pws-remote-option').textContent,/workstation/);
});

test('a continued terminal uses the reviewed host and row and is retired when the host is replaced',async()=>{
  const actions=[];
  const h=fixture(undefined,undefined,{openProject:selection=>actions.push(selection),closeProject:()=>actions.push('close')});
  const remote={view,host_id:'host-remote',alias:'workstation'};
  h.setRemote(remote);
  h.get('pws-source').value='remote';
  h.get('pws-source').fire('change');
  await h.query();
  assert.equal(actions.every(action=>action==='close'),true);
  const button=h.get('pws-entries').children[0].children.find(node=>node.className==='pws-terminal-continue');
  button.fire('click');
  assert.deepEqual(actions.at(-1),{source:{kind:'remote',view,host_id:'host-remote'},root:'/project',
    revision:'a'.repeat(64),conversation:entry().conversation,epoch});
  h.setRemote({...remote,view:epoch});
  assert.equal(actions.at(-1),'close');
  const count=actions.length;
  button.fire('click');
  assert.equal(actions.length,count);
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

function terminalValue(args){return {source:args.source,expected_host_id:'host-local',snapshot:{
  host_id:'host-local',root:args.root,revision:args.revision,conversation:args.conversation,epoch:args.epoch,
  frame:{session:args.epoch.replaceAll('-',''),epoch:1}}};}
const previewButton=h=>h.get('pws-entries').children[0].children.find(node=>node.className==='pws-terminal-view');
test('terminal preview is explicit, scoped and painted once without polling or input',async()=>{
  const h=fixture();await h.query();assert.equal(h.calls.length,1);
  previewButton(h).fire('click');await settle();
  assert.deepEqual(h.calls[1],{command:'workspace_project_terminal',request:2,source:local,root:'/project',
    revision:'a'.repeat(64),conversation:entry().conversation,epoch});
  assert.equal(h.get('pws-terminal-canvas').hidden,false);assert.match(h.get('pws-terminal-status').textContent,/read only/);
  await settle();assert.equal(h.calls.length,2);
  assert.deepEqual([...h.get('pws-terminal-canvas').events.keys()],[]);
});
test('only running CLI entries offer terminal screen observation',async()=>{
  const h=fixture(async args=>{const v=value();v.snapshot.entries=[entry('Cli','saved'),entry('Task','running')];return {request:args.request,value:v};});
  await h.query();assert.equal(h.get('pws-entries').children.flatMap(n=>n.children).some(n=>n.tag==='button'),false);
});
test('terminal evidence rejects every changed binding',()=>{
  const working=value().snapshot,args={source:local,root:'/project',revision:working.revision,conversation:entry().conversation,epoch};
  for(const change of [v=>v.source=null,v=>v.expected_host_id='other',v=>v.snapshot.host_id='other',
    v=>v.snapshot.root='/other',v=>v.snapshot.revision='b'.repeat(64),v=>v.snapshot.conversation='other',
    v=>v.snapshot.epoch=view,v=>v.snapshot.frame.session='other',v=>v.snapshot.frame.epoch=2]){
    const v=terminalValue(args);change(v);assert.throws(()=>validateProjectTerminal(v,local,working,entry()),/Invalid terminal/);
  }
});
test('late terminal replies cannot repaint after scope or refreshed working set changes',async()=>{
  for(const invalidate of [h=>h.setRoot('/other'),h=>h.get('pws-query').fire('submit')]){
    let finish;const h=fixture(undefined,args=>new Promise(resolve=>{finish=()=>resolve({request:args.request,value:terminalValue(args)});}));
    await h.query();previewButton(h).fire('click');await settle();invalidate(h);finish();await settle();
    assert.equal(h.get('pws-terminal').hidden,true);assert.equal(h.get('pws-terminal-canvas').hidden,true);
    assert.equal(h.get('painted').value,'');
  }
});
test('terminal transport failures do not retry or retain a prior frame',async()=>{
  const h=fixture(undefined,async()=>{throw new Error('Epoch is no longer live');});await h.query();previewButton(h).fire('click');await settle();
  assert.equal(h.get('pws-terminal-canvas').hidden,true);assert.match(h.get('pws-terminal-status').textContent,/no longer live/);
  assert.equal(h.calls.length,2);
});

test('choosing another row retires an earlier terminal reply',async()=>{
  const finishes=[];
  const h=fixture(async args=>{const v=value();v.snapshot.entries.push({...entry(),conversation:'jterm:cli:second'});return {request:args.request,value:v};},
    args=>new Promise(resolve=>finishes.push(()=>resolve({request:args.request,value:terminalValue(args)}))));
  await h.query();
  const buttons=h.get('pws-entries').children.map(n=>n.children.find(n=>n.className==='pws-terminal-view'));
  buttons[0].fire('click');buttons[1].fire('click');await settle();
  finishes[0]();await settle();assert.equal(h.get('pws-terminal-canvas').hidden,true);
  finishes[1]();await settle();assert.equal(h.get('pws-terminal-canvas').hidden,false);
});
