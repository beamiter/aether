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

function authoringHarness(){
  const fields=new Map(),actions=[];
  const element=()=>({value:'',checked:false,disabled:false,options:[],dataset:{},events:new Map(),
    textContent:'',children:[],hidden:false,
    addEventListener(name,handler){this.events.set(name,handler);},
    querySelectorAll(){return [];},replaceChildren(...children){this.children=children;},
    reportValidity(){return true;},setCustomValidity(){},scrollIntoView(){},focus(){},reset(){},
    fire(name){return this.events.get(name)?.({preventDefault(){}});}});
  const get=id=>{if(!fields.has(id))fields.set(id,element());return fields.get(id);};
  const document={getElementById:get,createElement:element};
  get('native-verification-shell-choice').value='posix';
  installNativeTasks(document,async(command,args)=>{
    assert.equal(command,'workspace_native');
    actions.push(args.action);
    throw new Error('Stop at the real authoring request boundary');
  });
  return {get,actions,async save(){get('native-save-draft').fire('click');await new Promise(setImmediate);}};
}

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
