import test from 'node:test';
import assert from 'node:assert/strict';
import {installNativeTasks,openEvaTaskComposer,validateNativeTask} from '../web/workspace-native.js';

const incarnation='11111111-1111-4111-8111-111111111111';
const approval={id:'22222222-2222-4222-8222-222222222222',kind:'Command',
  command:'printf fixture-only',cwd:'/tmp/managed',reason:null,file_changes:[]};
const task={
  identity:{task:'jterm:task:fixture',incarnation,generation:4},sequence:'6',
  title:'Native task',status:'Waiting for approval',worktree:'/tmp/managed',branch:'aether/fixture',
  detail:null,output:'Pending',truncated:false,controlled:true,can_stop:true,can_finish:false,
  can_inspect:false,follow_up_ready:false,draft_goal:null,approvals:[approval],
  verification:{recipe:null,shell:null,status:'Not run',output:'',truncated:false,can_start:false},
};

test('optional pending repair projection grants only a protected read-only history view',()=>{
  assert.equal(validateNativeTask(task),task);
  const protectedTask={...task,controlled:false,can_stop:false,can_finish:false,can_inspect:false,
    follow_up_ready:null,approvals:[],pending_repair_operation:approval.id};
  assert.equal(validateNativeTask(protectedTask),protectedTask);
  for(const change of [{controlled:true},{can_stop:true},{can_inspect:true},
    {approvals:[approval]},{pending_repair_operation:'invalid'}]){
    assert.throws(()=>validateNativeTask({...protectedTask,...change}),/Invalid/);
  }
});

test('native approval snapshots are scoped to the current task, incarnation and generation',()=>{
  assert.equal(validateNativeTask(task),task);
  assert.throws(()=>validateNativeTask({...task,sequence:'5'},task),/Stale or foreign/);
  assert.throws(()=>validateNativeTask({...task,identity:{...task.identity,generation:3}},task),/Stale or foreign/);
  assert.throws(()=>validateNativeTask({...task,identity:{...task.identity,incarnation:approval.id}},task),/Stale or foreign/);
  assert.throws(()=>validateNativeTask({...task,approvals:[approval,approval]}),/Invalid native approval evidence/);
});

test('follow-up readiness is reported only for a controlled running task',()=>{
  assert.equal(validateNativeTask({...task,follow_up_ready:true}).follow_up_ready,true);
  assert.equal(validateNativeTask({...task,controlled:false,follow_up_ready:null}).follow_up_ready,null);
  assert.throws(()=>validateNativeTask({...task,controlled:false}),/Invalid native task/);
  assert.throws(()=>validateNativeTask({...task,follow_up_ready:'true'}),/Invalid native task/);
});

test('verification snapshots must include bounded output and owned recipe admission',()=>{
  const ready={recipe:'cargo test',shell:'/bin/sh',status:'Not run',output:'',truncated:false,can_start:true};
  assert.equal(validateNativeTask({...task,verification:ready}).verification,ready);
  assert.throws(()=>validateNativeTask({...task,verification:undefined}),/Invalid native task/);
  assert.throws(()=>validateNativeTask({...task,controlled:false,verification:ready}),/Invalid native task/);
  assert.throws(()=>validateNativeTask({...task,verification:{...ready,recipe:null}}),/Invalid native task/);
  assert.throws(()=>validateNativeTask({...task,verification:{...ready,shell:null}}),/Invalid native task/);
  assert.throws(()=>validateNativeTask({...task,verification:{...ready,output:'x'.repeat(65537)}}),/Invalid native task/);
});

function authoringHarness(respond){
  const fields=new Map(),actions=[];
  const element=(tag='')=>({tag,value:'',checked:false,disabled:false,options:[],dataset:{},events:new Map(),
    textContent:'',children:[],hidden:false,attributes:new Map(),
    setAttribute(name,value){this.attributes.set(name,String(value));},
    getAttribute(name){return this.attributes.get(name)??null;},
    removeAttribute(name){this.attributes.delete(name);},
    get selectedOptions(){return this.children.filter(option=>option.selected);},
    addEventListener(name,handler){this.events.set(name,handler);},
    querySelectorAll(tag){return this.children.flatMap(child=>[
      ...(child.tag===tag?[child]:[]),...child.querySelectorAll(tag),
    ]);},
    append(...children){this.children.push(...children);},
    replaceChildren(...children){this.children=children;},
    reportValidity(){return true;},setCustomValidity(){},scrollIntoView(){},focus(){},reset(){},
    fire(name){return this.events.get(name)?.({preventDefault(){}});}});
  const get=id=>{if(!fields.has(id))fields.set(id,Object.assign(element(),{id}));return fields.get(id);};
  const document={getElementById:get,createElement:element,dispatchEvent(){}};
  get('native-verification-shell-choice').value='posix';
  installNativeTasks(document,async(command,args)=>{
    assert.equal(command,'workspace_native');
    actions.push(args.action);
    if(respond)return {request:args.request,value:await respond(args.action)};
    throw new Error('Stop at the real authoring request boundary');
  });
  return {get,actions,async save(){get('native-save-draft').fire('click');await new Promise(setImmediate);}};
}

test('host loss withdraws queued approval and permits only fresh exact task evidence',async t=>{
  let observe,rejectPoll,respond;
  t.mock.method(globalThis,'setInterval',callback=>{observe=callback;});
  const settle=()=>new Promise(setImmediate);
  const h=authoringHarness(action=>{
    if(action.operation==='open')return {kind:'task',task};
    if(action.operation==='observe')return respond();
    assert.fail(`Unexpected request ${action.operation}`);
  });
  h.get('native-select').value=task.identity.task;
  h.get('native-open').fire('click');
  await settle();
  const panel=h.get('native-approvals'),draft=h.get('native-followup-input');
  const button=panel.querySelectorAll('button')[0];
  assert.equal(button.disabled,false);
  draft.value='My unsent follow-up';
  respond=()=>new Promise((_,reject)=>{rejectPoll=reject;});
  observe();
  button.fire('click');
  rejectPoll(new Error('Workspace connection closed'));
  await settle();
  assert.deepEqual(h.actions.map(action=>action.operation),['open','observe']);
  assert.ok(panel.hidden&&button.disabled&&draft.readOnly);
  assert.equal(draft.value,'My unsent follow-up');
  assert.equal(h.get('native-output').textContent,'Pending');
  assert.match(h.get('native-connection').textContent,/runtime state is unconfirmed/);
  assert.equal(h.get('native-connection').hidden,false);

  const replacement={...task,
    identity:{...task.identity,generation:5,incarnation:approval.id},sequence:'1',
    status:'Interrupted',can_stop:false,can_inspect:false,approvals:[],
  };
  respond=()=>({kind:'task',task:replacement});
  observe();
  await settle();
  assert.ok(panel.hidden,'An unexpected controllable incarnation cannot be installed');
  respond=()=>({kind:'task',task});
  observe();
  await settle();
  assert.ok(!panel.hidden&&!button.disabled,'A fresh same-incarnation receipt restores control');
  assert.equal(h.get('native-connection').hidden,true);

  respond=()=>({kind:'task',task:{...replacement,controlled:false,follow_up_ready:null}});
  observe();
  await settle();
  assert.equal(h.get('native-lifecycle').textContent,'Interrupted');
  assert.equal(panel.querySelectorAll('button').length,0);
  assert.equal(draft.value,'My unsent follow-up');
  assert.ok(draft.readOnly&&h.get('native-followup-send').disabled);
});

test('manual inspection refreshes authority without waiting for the next poll after rejection',async t=>{
  t.mock.method(globalThis,'setInterval',()=>{});
  const settle=()=>new Promise(setImmediate);
  const ready={...task,status:'Ready for review',can_inspect:true,approvals:[]};
  const h=authoringHarness(action=>{
    if(action.operation==='open'||action.operation==='observe')return {kind:'task',task:ready};
    if(action.operation==='result')return {kind:'result',result:{
      identity:ready.identity,sequence:ready.sequence,status:'',diff:'Reviewed change',
      truncated:false,validation:'Not run',can_accept:false,can_accept_review:true,detail:null,
    }};
    if(action.operation==='decide')throw new Error('Worktree changed after inspection. Inspect the current diff before accepting.');
    assert.fail(`Unexpected request ${action.operation}`);
  });
  const click=async id=>{h.get(id).fire('click');await settle();};
  h.get('native-select').value=ready.identity.task;
  await click('native-open');
  await click('native-inspect');
  assert.equal(h.get('native-accept-reviewed').disabled,false);
  await click('native-accept-reviewed');
  assert.match(h.get('native-status').textContent,/^Worktree changed after inspection/);
  assert.equal(h.get('native-connection').hidden,false);
  assert.equal(h.get('native-accept-reviewed').disabled,true);
  assert.equal(h.get('native-inspect').disabled,false);
  await click('native-inspect');
  assert.deepEqual(h.actions.map(action=>action.operation),['open','result','decide','observe','result']);
  assert.ok(h.get('native-connection').hidden&&!h.get('native-accept-reviewed').disabled);
});

test('ordinary native authoring defaults to POSIX and sends an explicitly selected jsh choice',async()=>{
  const h=authoringHarness();
  for(const [id,value] of [['native-repository','/tmp/project'],['native-title','Authored task'],
                          ['native-goal','Review the work'],['native-verification-recipe','printf authored']])h.get(id).value=value;
  await h.save();
  assert.equal(h.actions[0].operation,'save_draft');
  assert.equal(h.actions[0].verification_shell,'posix');
  h.get('native-verification-shell-choice').value='jsh';
  await h.save();
  assert.equal(h.actions[1].verification_shell,'jsh');
  assert.equal(h.actions[1].verification,'printf authored');
  h.get('native-consent').checked=true;
  h.get('native-consent').fire('change');
  h.get('native-create').fire('submit');
  await new Promise(setImmediate);
  assert.equal(h.actions[2].operation,'start');
  assert.equal(h.actions[2].verification_shell,'jsh');
});

test('Eva authoring preserves its operation while the user explicitly chooses jsh',async()=>{
  const h=authoringHarness();
  await openEvaTaskComposer({id:'op-reviewed',title:'Eva draft',goal:'Review the proposed work'},async()=>true,async()=>{});
  h.get('native-repository').value='/tmp/project';
  h.get('native-verification-recipe').value='printf authored';
  h.get('native-verification-shell-choice').value='jsh';
  await h.save();
  assert.equal(h.actions[0].operation,'save_eva_draft');
  assert.equal(h.actions[0].operation_id,'op-reviewed');
  assert.equal(h.actions[0].verification_shell,'jsh');
  assert.equal(h.actions[0].verification,'printf authored');
});
