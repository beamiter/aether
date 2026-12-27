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
  let active;
  const element=(tag='')=>({tag,value:'',textContent:'',disabled:false,hidden:false,children:[],events:new Map(),
    dataset:{},focus(){active=this;},select(){},
    addEventListener(name,handler){this.events.set(name,handler);},
    fire(name,fields={}){this.events.get(name)?.({target:this,preventDefault(){},...fields});},
    append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;}});
  const get=id=>{if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);};
  let remote=null;
  const document={...element(),getElementById:get,createElement:element,defaultView:element()};
  const panel=installProjectWorkingSet(document,async(command,args)=>{
    calls.push({...args,...(command==='workspace_project_terminal'?{command}:{})});
    return command==='workspace_project_terminal'?terminalRespond(args):respond(args);
  },()=>remote,{clearPaint(){},acceptFull(_previous,frame,owner){assert.equal(frame.session,owner.session);return frame;},paint(_canvas,frame){get('painted').value=frame;}},handoff);
  const setRoot=root=>{get('pws-root').value=root;get('pws-root').fire('input');};setRoot('/project');
  return {get,panel,document,calls,setRoot,get active(){return active;},setRemote:next=>{remote=next;panel.controls();},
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

const resumeButton=h=>h.get('pws-entries').children[0].children.find(node=>node.className==='pws-terminal-continue');

test('held Enter cannot close a preview or type into a newly writable terminal',async()=>{
  const h=fixture();await h.query();
  const panel=h.get('project-working-set'),tools=h.get('terminal-tools');
  const enter={key:'Enter',code:'Enter'};
  const blocked=(target,repeat,code='Enter')=>{
    let prevented=false;
    tools.fire('keydown',{target,key:'Enter',code,repeat,preventDefault(){prevented=true;}});
    return prevented;
  };
  for(const target of [h.get('pws-close'),h.get('workspace-input')]){
    panel.fire('keydown',{...enter,target:{tagName:'BUTTON'}});
    assert.equal(blocked(target,true),true);
    assert.equal(blocked(target,false),true);
    assert.equal(blocked(target,false,'NumpadEnter'),false);
    h.document.fire('keyup',enter);
    assert.equal(blocked(target,false),false);
    assert.equal(blocked(target,true),false);
  }
  panel.fire('keydown',{...enter,target:{tagName:'BUTTON'}});
  h.document.defaultView.fire('blur');
  assert.equal(blocked(h.get('workspace-input'),false),false);
});

test('dedicated project tool reveals the CLI controls before acquiring a writer',async()=>{
  for(const switched of [true,false]){
    const actions=[];
    const h=fixture(undefined,undefined,{openProject(_selection,_label,origin){actions.push(origin);},closeProject(){}});
    const tools=h.get('terminal-tools');
    tools.dataset.center='project-working-set';
    h.document.dispatchEvent=event=>{
      assert.equal(event.type,'aether-open-tool');
      actions.push(event.detail);
      if(switched)tools.dataset.center=event.detail;
    };
    await h.query();
    resumeButton(h).fire('click');
    assert.deepEqual(actions,switched?['agent-workspace',h.get('center-heading')]:['agent-workspace']);
  }
});

test('terminal actions recheck the actual project and host before either change event',async()=>{
  for(const [id,next] of [['pws-source','remote'],['pws-source',''],['pws-root','/elsewhere']]){
    const opens=[];
    const h=fixture(undefined,undefined,{openProject:selection=>opens.push(selection),closeProject(){}});
    h.setRemote({view,host_id:'host-remote',alias:'workstation'});
    await h.query();
    const preview=previewButton(h),resume=resumeButton(h);
    h.get(id).value=next;
    preview.fire('click');resume.fire('click');await settle();
    assert.equal(h.calls.length,1);
    assert.deepEqual(opens,[]);
  }
});

test('preedit cannot detach or act on a project, committed edits retire all its evidence',async()=>{
  const actions=[];
  const h=fixture(undefined,undefined,{openProject:()=>actions.push('open'),closeProject:()=>actions.push('close')});
  await h.query();
  const path=h.get('pws-root'),preview=previewButton(h),resume=resumeButton(h);
  resume.fire('click');actions.length=0;
  path.fire('compositionstart');h.setRoot('/project/zh');path.fire('change');
  assert.ok(preview.disabled&&resume.disabled&&h.get('pws-review').disabled);
  preview.fire('click');resume.fire('click');await h.query();
  assert.deepEqual(actions,[]);
  assert.equal(h.calls.length,1);
  path.value='/project';path.fire('compositionend',{data:''});
  h.panel.controls();
  assert.ok(resume.disabled);
  path.fire('keyup');
  assert.deepEqual(actions,[]);
  assert.equal(resume.disabled,false);
  path.fire('input',{isComposing:true});path.value='/project/中';path.fire('input');
  assert.deepEqual(actions,['close']);
  assert.ok(h.get('pws-snapshot').hidden);
  for(const field of ['host','project','revision','bounds','count','terminal-title'])assert.equal(h.get('pws-'+field).textContent,'');
  assert.deepEqual(h.get('pws-entries').children,[]);
});

test('activity filters intersect literal words, kind and state within the reviewed page only',async()=>{
  const h=fixture(async({request})=>{
    const v=value();v.snapshot.truncated=true;
    v.snapshot.entries=[
      {...entry(),title:'Build [a]'}, {...entry('Task','saved'),title:'Build [a] café'},
      {...entry('Task','running'),title:'Build [b] café'}, {...entry('Cli','saved'),title:'Tests'}
    ];
    return {request,value:v};
  });
  await h.query();
  const rows=h.get('pws-entries').children;
  const visible=()=>rows.map(r=>!r.hidden);
  const set=(name,v)=>{const field=h.get('pws-'+name);field.value=v;field.fire(name==='filter'?'input':'change');};
  set('filter','   MANAGED cafe\u0301 [A] ');
  assert.deepEqual(visible(),[false,true,false,false]);
  assert.match(h.get('pws-count').textContent,/1 of 4/);
  set('filter','build');set('kind','Task');set('state','running');
  assert.deepEqual(visible(),[false,false,true,false]);
  set('filter','fixture-running');
  assert.ok(rows.every(r=>r.hidden));
  assert.match(h.get('pws-count').textContent,/No match/i);
  assert.ok(!h.get('pws-bounds').hidden);
  h.get('pws-reset').fire('click');
  assert.ok(rows.every(r=>!r.hidden));
  assert.equal(h.active,h.get('pws-filter'));
  assert.equal(h.calls.length,1);
});

test('filter preedit retains the reviewed list but cannot activate an old match or navigate',async()=>{
  const h=fixture();await h.query();
  const filter=h.get('pws-filter'),button=previewButton(h);
  filter.fire('compositionstart');filter.value='none';filter.fire('input');
  assert.equal(h.get('pws-entries').children[0].hidden,false);
  button.fire('click');filter.fire('keydown',{key:'Enter'});
  assert.equal(h.active,undefined);assert.equal(h.calls.length,1);
  filter.fire('compositionend',{data:'none'});
  assert.ok(h.get('pws-entries').children[0].hidden);
  button.fire('click');
  assert.equal(h.calls.length,1);
  filter.fire('keydown',{key:'Escape'});
  assert.equal(filter.value,'');
  assert.equal(button.disabled,false);
});

test('hiding or closing a preview invalidates reads even if the same row is reopened',async()=>{
  const reads=[];
  const h=fixture(undefined,args=>new Promise((resolve,reject)=>reads.push({ok:()=>resolve({request:args.request,value:terminalValue(args)}),reject})));
  await h.query();const preview=previewButton(h),filter=h.get('pws-filter');
  preview.fire('click');preview.fire('click');
  assert.equal(reads.length,1);
  filter.value='none';filter.fire('input');
  assert.ok(h.get('pws-terminal').hidden);
  filter.value='';filter.fire('input');
  preview.fire('click');reads[0].ok();await settle();
  assert.ok(preview.disabled);assert.equal(h.get('painted').value,'');
  h.get('pws-close').fire('click');assert.equal(h.active,preview);
  preview.fire('click');reads[1].reject(Error('late'));await settle();
  assert.match(h.get('pws-terminal-status').textContent,/Reading/);assert.ok(preview.disabled);
  reads[2].ok();await settle();
  assert.equal(h.get('pws-terminal-canvas').hidden,false);
  assert.match(h.get('pws-terminal-title').textContent,/Fixture/);
  h.get('pws-terminal').fire('keydown',{key:'Escape'});
  assert.ok(h.get('pws-terminal').hidden);
  assert.equal(h.get('pws-terminal-title').textContent,'');
});

test('keyboard navigation skips hidden rows and pages by rendered height without activating anything',async()=>{
  const h=fixture(async({request})=>{
    const v=value();v.snapshot.entries=Array.from({length:6},(_,i)=>({...entry(),title:i===1?'Skip':'Yes',conversation:'jterm:cli:'+i}));
    return {request,value:v};
  });
  await h.query();
  const filter=h.get('pws-filter'),rows=h.get('pws-entries').children;
  h.get('terminal-tools').dataset.center='project-working-set';
  h.get('center-heading').fire('keydown',{key:'f',ctrlKey:true});
  assert.equal(h.active,filter);
  filter.value='yes';filter.fire('input');
  h.get('pws-entries').closest=()=>({clientHeight:130});
  rows.forEach((row,i)=>row.offsetTop=[0,0,45,120,200,300][i]);
  const key=(key,ctrlKey=false)=>h.active.fire('keydown',{key,ctrlKey});
  key('Enter');assert.equal(h.active,rows[0]);
  key('PageDown');assert.equal(h.active,rows[3]);
  key('PageUp');assert.equal(h.active,rows[0]);
  key('n',true);assert.equal(h.active,rows[2]);
  key('End');assert.equal(h.active,rows[5]);
  key('Escape');assert.equal(h.active,filter);
  key('ArrowUp');assert.equal(h.active,rows[5]);
  assert.equal(h.calls.length,1);
});
