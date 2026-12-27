import test from 'node:test';
import assert from 'node:assert/strict';
import {installWorkspaceMissions} from '../web/workspace-missions.js';

const task=id=>({title:'Build',worktree:'/work/'+id,identity:{task:'task-'+id,incarnation:'run-'+id,generation:1}});
const head='a'.repeat(40);
const rows=['A','B'].map(id=>({id,title:'Plan '+id}));
function receipt(id='A',revision=1,generation=1,current=false){
  const {identity:owner,worktree:path}=task(id);
  const identity={full_name:'team/repo'},candidate=null;
  const repo={identity,path,target_ref:'refs/heads/master',candidate,baseline:'b'.repeat(40),
    tasks:[{conversation:owner.task,run_id:owner.incarnation,task_id:id}]};
  const evidence={identity,path,candidate,observed:{head,dirty:false},committed:false,pushed:false,
    integrated:false,checks:[],errors:[]};
  return {rows,view:{identity:{id,revision:String(revision),generation},title:'Plan '+id,goal:'Deliver '+id,
    environment:'local',repositories:[repo],current_inspection:current,can_freeze:current,
    report:current?{id,revision,state:'in_progress',repositories:[evidence],errors:[]}:null}};
}
const settle=()=>new Promise(setImmediate);
function fixture(...replies){
  let current=task('A');
  const fields=new Map(),calls=[],events=[];
  const node=tag=>({tag,textContent:'',value:'',defaultValue:'',children:[],dataset:{},handlers:new Map(),
    addEventListener(name,fn){this.handlers.set(name,fn);},
    fire(name='click',event={}){this.handlers.get(name)?.({target:this,preventDefault(){},...event});},
    append(...children){this.children.push(...children);},
    replaceChildren(...children){this.children=children;if(this.tag==='select')this.value=children[0]?.value??'';},
    get options(){return this.children;},
    reset(){for(const key of ['title','goal','target','repository'])get(key).value=get(key).defaultValue;}
  });
  const getElementById=id=>{
    if(!fields.has(id))fields.set(id,node(id==='mission-select'?'select':''));
    return fields.get(id);
  };
  const get=key=>getElementById('mission-'+key);
  get('target').defaultValue=get('target').value='refs/heads/master';
  const document={createElement:node,getElementById,dispatchEvent:event=>events.push(event.type)};
  const panel=installWorkspaceMissions(document,{source:()=>current,async invoke(name,{request,choice}){
    assert.equal(name,'workspace_mission');
    calls.push(choice);
    const reply=replies.shift();
    return {request,value:typeof reply==='function'?await reply():reply};
  }});
  const change=(key,value)=>{get(key).value=value;get(key).fire(key==='select'?'change':'input');};
  const draft=()=>{change('title','Plan A');change('goal','Deliver A');change('repository','team/repo');};
  return {get,calls,events,panel,change,draft,
    task(next){current=next;panel.controls();},
    async action(key){get(key).fire(key==='create'||key==='edit'?'submit':'click');await settle();},
    async open(){get('refresh').fire();await settle();get('open').fire();await settle();}
  };
}

test('changing the catalog choice revokes the old inspection without losing the open plan',async()=>{
  const h=fixture({rows},receipt(),receipt('A',1,1,true),receipt('B',1,2));
  await h.open();await h.action('inspect');
  assert.equal(h.get('freeze').disabled,false);
  h.change('select','B');
  assert.equal(h.get('freeze').disabled,true);
  assert.equal(h.get('inspect').disabled,true);
  assert.equal(h.get('report').hidden,true);
  assert.equal(h.get('evidence-state').textContent,'');
  assert.equal(h.get('selected-title').textContent,'Plan A');
  h.get('freeze').fire();h.get('inspect').fire();
  assert.equal(h.calls.length,3);
  h.change('select','A');
  assert.equal(h.get('freeze').disabled,true);
  h.change('edit-goal','Keep my edits');
  h.change('select','B');await h.action('edit');
  assert.equal(h.calls.length,3);
  assert.equal(h.get('edit-goal').value,'Keep my edits');
  assert.equal(h.get('open').textContent,'Discard edits and open selected');
  await h.action('open');
  assert.deepEqual(h.calls.at(-1),{operation:'open',id:'B'});
  assert.equal(h.get('selected-title').textContent,'Plan B');
});

test('Mission creation drafts follow a task run only after explicit reassignment',async()=>{
  for(const next of [task('B'),{...task('A'),identity:{...task('A').identity,generation:2}}]){
    const result=receipt();
    result.view.repositories[0].path=next.worktree;
    Object.assign(result.view.repositories[0].tasks[0],{conversation:next.identity.task,run_id:next.identity.incarnation});
    const h=fixture(result);
    h.draft();h.task(null);h.task(next);
    assert.ok(h.get('new').disabled);
    await h.action('create');assert.deepEqual(h.calls,[]);
    assert.equal(h.get('use-task').hidden,false);
    h.get('use-task').fire();
    assert.equal(h.get('new').disabled,false);
    await h.action('create');
    assert.deepEqual(h.calls[0].source,next.identity);
    assert.equal(h.get('title').value,'');
    assert.deepEqual(h.events,['aether-workspace-attention-changed']);
  }
});

test('empty composition end never submits a partial draft, saves a preedit or retires a cancelled inspection',async()=>{
  const h=fixture({rows},receipt(),receipt('A',1,1,true),receipt('A',2));
  await h.open();await h.action('inspect');
  const title=h.get('edit-title');
  title.fire('compositionstart');h.change('edit-title','拼');
  title.fire('compositionend',{data:''});
  h.get('edit').fire('submit');h.get('freeze').fire();
  assert.equal(h.calls.length,3);
  title.value='Plan A';title.fire('keyup');
  assert.equal(h.get('freeze').disabled,false);
  h.draft();
  h.get('goal').fire('compositionstart');h.change('goal','拼');
  h.get('create').fire('submit');
  assert.equal(h.calls.length,3);
  h.get('goal').fire('compositionend',{data:'拼'});
  h.get('create').fire('submit',{isComposing:true});
  assert.equal(h.calls.length,3);
  h.change('edit-goal','拼音');
  assert.equal(h.get('freeze').disabled,true);
  h.change('edit-goal','Deliver A');
  assert.equal(h.get('freeze').disabled,true);
});

test('failed write preserves authored edits and requires review before another mutation',async()=>{
  const h=fixture({rows},receipt(),()=>{throw Error('Changed in another view');},receipt('A',2,2));
  await h.open();h.change('edit-goal','Keep this attempted edit.');await h.action('edit');
  assert.match(h.get('status').textContent,/Changed in another view/);
  assert.equal(h.get('edit-goal').value,'Keep this attempted edit.');
  assert.equal(h.get('save').disabled,true);
  h.get('edit').fire('submit');
  assert.equal(h.calls.length,3);
  await h.action('open');
  assert.equal(h.get('edit-goal').value,'Deliver A');
  assert.equal(h.get('inspect').disabled,false);
  assert.deepEqual(h.events,[]);
});

test('a lost creation receipt cannot silently duplicate the plan and a refresh preserves the draft',async()=>{
  const h=fixture(()=>{throw Error('Lost receipt');},{rows});
  h.draft();await h.action('create');
  assert.ok(h.get('new').disabled);
  await h.action('create');
  assert.equal(h.calls.length,1);
  assert.equal(h.get('title').value,'Plan A');
  await h.action('refresh');
  assert.equal(h.get('new').disabled,false);
  assert.equal(h.get('goal').value,'Deliver A');
});

test('invalid or unrelated inspection never exposes freeze, even if the host advertises it',async()=>{
  for(const change of [
    v=>v.report=null,v=>v.report.revision=2,v=>v.report.repositories[0].path='/foreign',
    v=>v.report.repositories[0].observed.dirty=true,v=>v.report.repositories[0].observed=null,
    v=>v.report.repositories[0].checks=[null],v=>v.repositories[0].tasks=[null]
  ]){
    const bad=receipt('A',1,1,true);change(bad.view);
    const h=fixture({rows},receipt(),bad);
    await h.open();await h.action('inspect');
    assert.equal(h.get('selected-title').textContent,'Plan A');
    assert.equal(h.get('freeze').disabled,true);
    assert.equal(h.get('report').hidden,true);
    assert.match(h.get('status').textContent,/Invalid/);
  }
});

test('freezing confirms the exact observed commit and a historical read cannot re-enable it',async()=>{
  for(const matches of [true,false]){
    const frozen=receipt('A',2),reopened=receipt('A',2,2,true);
    frozen.view.repositories[0].candidate=matches?head:'c'.repeat(40);
    reopened.view.current_inspection=false;reopened.view.can_freeze=false;
    const h=fixture({rows},receipt(),receipt('A',1,1,true),frozen,reopened);
    await h.open();await h.action('inspect');await h.action('freeze');
    assert.deepEqual(h.calls.at(-1),{operation:'freeze',identity:{id:'A',revision:'1',generation:1}});
    assert.equal(h.events.length,matches?1:0);
    assert.equal(h.get('freeze').disabled,true);
    await h.action('open');
    assert.match(h.get('evidence-state').textContent,/Saved observation/);
    assert.equal(h.get('freeze').disabled,true);
  }
});

test('failed or delayed open cannot revive the old inspection and rows with duplicate identities are refused',async()=>{
  let complete;
  const h=fixture({rows},receipt(),receipt('A',1,1,true),()=>new Promise(resolve=>{complete=resolve;}),{rows:[rows[0],rows[0]]});
  await h.open();await h.action('inspect');
  h.get('open').fire();
  assert.equal(h.get('report').hidden,true);
  h.get('select').value='B';complete(receipt('A',1,2));await settle();
  assert.equal(h.get('select').value,'B');
  assert.equal(h.get('freeze').disabled,true);
  await h.action('refresh');
  assert.match(h.get('status').textContent,/Invalid Mission catalog/);
});

test('a save receipt must describe the authored edit, and a stale response cannot clear it',async()=>{
  for(const valid of [true,false]){
    const changed=receipt('A',2);
    changed.view.goal=valid?'Deliver the reviewed update':'Other plan text';
    const h=fixture({rows},receipt(),changed);
    await h.open();
    h.change('edit-goal','Deliver the reviewed update');
    await h.action('edit');
    assert.equal(h.get('edit-goal').value,'Deliver the reviewed update');
    assert.equal(h.get('inspect').disabled,!valid);
    assert.equal(h.events.length,valid?1:0);
    assert.deepEqual(h.calls.at(-1),{operation:'save',identity:{id:'A',revision:'1',generation:1},
      title:'Plan A',goal:'Deliver the reviewed update'});
  }
});

test('create rejects a different worktree or target and keeps the draft for recovery',async()=>{
  for(const mismatch of [{path:'/another/worktree'},{target_ref:'refs/heads/other'}]){
    const wrong=receipt();
    Object.assign(wrong.view.repositories[0],mismatch);
    const h=fixture(wrong);
    h.draft();await h.action('create');
    assert.equal(h.get('title').value,'Plan A');
    assert.equal(h.get('selected-title').textContent,'');
    assert.match(h.get('status').textContent,/Refresh Missions/);
    assert.deepEqual(h.events,[]);
  }
});

test('a draft written without a task binds to the first available task until reset',async()=>{
  const h=fixture(receipt());
  h.task(null);h.draft();
  h.task(task('A'));
  assert.equal(h.get('new').disabled,false);
  h.task(null);h.task(task('B'));
  await h.action('create');
  assert.deepEqual(h.calls,[]);
  assert.equal(h.get('use-task').hidden,false);
  h.task(task('A'));
  await h.action('create');
  assert.equal(h.calls.length,1);
  assert.deepEqual(h.calls[0].source,task('A').identity);
  h.task(task('B'));
  assert.equal(h.get('title').value,'');
  assert.equal(h.get('use-task').hidden,true);
  assert.equal(h.get('new').disabled,false);
});
