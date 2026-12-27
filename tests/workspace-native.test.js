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
    contains(node){return this===node||this.children.some(child=>child.contains(node));},
    fire(name,fields={}){return this.events.get(name)?.({preventDefault(){},...fields});}});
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

const settle=()=>new Promise(setImmediate);
const ready={...task,status:'Ready for review',can_stop:false,can_inspect:true,approvals:[],follow_up_ready:null};
const turn={...task,approvals:[],status:'Running',follow_up_ready:true,can_finish:true};
async function openedTask(t,first,respond){
  let observe;
  t.mock.method(globalThis,'setInterval',callback=>{observe=callback;});
  const h=authoringHarness(action=>action.operation==='open'?{kind:'task',task:first}:respond(action));
  h.get('native-select').value=first.identity.task;
  h.get('native-open').fire('click');
  await settle();
  return {...h,observe};
}

test('task decisions queued during polling never target a different sequence',async t=>{
  for(const [first,button] of [
    [turn,'native-stop'],[turn,'native-finish'],[task,'decline'],
    [{...ready,verification:{...ready.verification,recipe:'test',shell:'/bin/sh',can_start:true}},'native-verify'],
  ]){
    let finish;
    const h=await openedTask(t,first,action=>{
      if(action.operation==='observe')return new Promise(resolve=>{finish=()=>resolve({kind:'task',task:{...first,sequence:'7'}});});
      throw new Error('Stale action reached the host');
    });
    const target=button==='decline'?h.get('native-approvals').querySelectorAll('button')[0]:h.get(button);
    assert.equal(target.disabled,false);
    h.observe();target.fire('click');finish();
    await settle();
    assert.deepEqual(h.actions.map(action=>action.operation),['open','observe'],button);
    assert.match(h.get('native-status').textContent,/changed/i);
    assert.equal(target.disabled,false);
  }
});

test('a poll of the same sequence keeps a queued button decision valid exactly once',async t=>{
  const h=await openedTask(t,task,action=>({kind:'task',task:action.operation==='observe'?
    structuredClone(task):{...turn,sequence:'7'}}));
  h.observe();
  const button=h.get('native-approvals').querySelectorAll('button')[0];
  button.fire('click');button.fire('click');
  await settle();
  assert.deepEqual(h.actions.map(action=>action.operation),['open','observe','decide']);
  assert.deepEqual(h.actions.at(-1).decision,{kind:'decline',approval:approval.id});
  assert.equal(h.actions.at(-1).sequence,'6');
});

test('a changed inspection sequence cannot inherit either acceptance decision',async t=>{
  for(const manual of [true,false]){
    const h=await openedTask(t,ready,action=>{
      if(action.operation==='result')return {kind:'result',result:{
        identity:ready.identity,sequence:ready.sequence,status:'',diff:'Reviewed change',
        truncated:false,validation:'Passed',can_accept:!manual,can_accept_review:manual,detail:null,
      }};
      if(action.operation==='observe')return {kind:'task',task:{...ready,sequence:'7'}};
      throw Error('Unexpected decision');
    });
    await h.get('native-inspect').fire('click');
    const accept=h.get(manual?'native-accept-reviewed':'native-accept-verified');
    assert.equal(accept.disabled,false);
    h.observe();await accept.fire('click');
    assert.deepEqual(h.actions.map(action=>action.operation),['open','result','observe']);
    assert.ok(accept.disabled&&h.get('native-result').hidden);
    assert.equal(h.get('native-diff').textContent,'');
  }
});

test('a changed turn keeps unsent follow-up text but withdraws its sharing consent',async t=>{
  const h=await openedTask(t,turn,()=>({kind:'task',task:{...turn,sequence:'7'}}));
  const field=h.get('native-followup-input'),consent=h.get('native-followup-consent');
  field.value='Retained prompt';field.fire('input');
  consent.checked=true;consent.fire('change');
  h.observe();h.get('native-follow-up').fire('submit');
  await settle();
  assert.deepEqual(h.actions.map(action=>action.operation),['open','observe']);
  assert.equal(field.value,'Retained prompt');
  assert.ok(!field.readOnly&&!consent.checked&&h.get('native-followup-send').disabled);
});

test('file-change approvals show the operation and move target, and retired cards cannot decline',async t=>{
  const move={...approval,kind:'FileChange',command:null,file_changes:[
    {kind:'Update',path:'old.txt',move_path:'new <name>.txt',diff:'-old\n+new'},
  ]};
  const h=await openedTask(t,{...task,approvals:[move]},()=>({kind:'task',task:{...turn,sequence:'7'}}));
  const panel=h.get('native-approvals'),decline=panel.querySelectorAll('button')[0];
  const content=panel.children[0].children.map(node=>node.textContent).join('\n');
  assert.match(content,/Update/);assert.match(content,/old\.txt/);assert.match(content,/new <name>\.txt/);
  assert.match(content,/-old\n\+new/);
  h.observe();await settle();
  decline.fire('click');await settle();
  assert.deepEqual(h.actions.map(action=>action.operation),['open','observe']);
});

test('task sharing is bound to the reviewed fields and blocked during preedit',async()=>{
  const h=authoringHarness();
  const confirm=h.get('native-consent'),start=h.get('native-start'),create=h.get('native-create');
  const approve=()=>{confirm.checked=true;confirm.fire('change');};
  for(const name of ['repository','title','goal','verification-recipe','verification-shell-choice']){
    const field=h.get('native-'+name);
    approve();assert.equal(start.disabled,false);
    field.value+='edited';field.fire(name==='verification-shell-choice'?'change':'input');
    assert.ok(!confirm.checked&&start.disabled,name);
    create.fire('submit');
  }
  approve();
  h.get('native-goal').value='changed without an input event';
  create.fire('submit');
  const goal=h.get('native-goal');
  approve();goal.fire('compositionstart');
  goal.value='zh';goal.fire('input',{isComposing:true});goal.fire('compositionend',{data:''});
  assert.ok(confirm.disabled&&start.disabled&&h.get('native-save-draft').disabled);
  await h.save();create.fire('submit');
  goal.value='中';goal.fire('input');assert.ok(start.disabled);
  goal.fire('keyup');assert.ok(!confirm.disabled&&!confirm.checked);
  await settle();assert.deepEqual(h.actions,[]);
  approve();create.fire('submit');await settle();
  assert.equal(h.actions.length,1);assert.equal(h.actions[0].goal,'中');
  assert.equal(goal.value,'中','keep the draft if admission fails');
});

test('follow-up composition blocks sharing until commit and edits require a fresh confirmation',async t=>{
  const h=await openedTask(t,turn,()=>({kind:'task',task:{...turn,sequence:'7'}}));
  const field=h.get('native-followup-input'),consent=h.get('native-followup-consent'),send=h.get('native-followup-send');
  const confirm=()=>{consent.checked=true;consent.fire('change');};
  const submit=()=>h.get('native-follow-up').fire('submit');
  field.value='hello';field.fire('input');confirm();assert.equal(send.disabled,false);
  field.fire('compositionstart');
  assert.ok(send.disabled&&consent.disabled&&!consent.checked);
  field.value='zh';field.fire('input',{isComposing:true});submit();
  field.fire('compositionend',{data:''});field.value='中';field.fire('input');
  assert.ok(send.disabled&&consent.disabled);
  field.fire('keyup');
  assert.ok(send.disabled&&!consent.disabled&&!consent.checked);
  confirm();
  field.value='another message';
  submit();await settle();
  assert.equal(h.actions.length,1);
  assert.ok(!consent.checked);
  confirm();submit();await settle();
  assert.deepEqual(h.actions[1].decision,{kind:'follow_up',text:'another message',consent:true});
});

test('a failed reinspection retires the old diff and detach clears task evidence',async t=>{
  let attempts=0;
  const h=await openedTask(t,{...ready,detail:'Private task detail'},action=>{
    if(action.operation==='detach')return {kind:'ack'};
    if(attempts++)throw Error('Inspect failed');
    return {kind:'result',result:{identity:ready.identity,sequence:ready.sequence,status:'',diff:'Reviewed change',
      truncated:false,validation:'Not run',can_accept:false,can_accept_review:true,detail:null}};
  });
  const click=async id=>{h.get('native-'+id).fire('click');await settle();};
  await click('inspect');
  assert.equal(h.get('native-diff').textContent,'Reviewed change');
  await click('inspect');
  assert.ok(h.get('native-result').hidden);assert.equal(h.get('native-diff').textContent,'');
  assert.ok(h.get('native-accept-reviewed').disabled);
  await click('detach');
  for(const id of ['task-title','lifecycle','draft-goal','worktree','detail','output','verification-status','diff','validation']){
    assert.equal(h.get('native-'+id).textContent,'',id);
  }
});
