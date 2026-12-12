import test from 'node:test';
import assert from 'node:assert/strict';
import {installWorkspaceChat,validateChatJob,validateChatView} from '../web/workspace-chat.js';

const identity={conversation:'jterm:api:fixture',generation:3};
const job={epoch:'2',sequence:'3',state:'Running',user_text:'multi\nline',preview:'first',can_cancel:true};
const view={
  identity,title:'Fixture conversation',archived:false,background_supported:true,terminal_context:false,
  revision:'5',draft_revision:'4',draft:'newer',turns:[],has_older:false,job,
};

test('API drafts and jobs remain scoped to the exact conversation view',()=>{
  assert.equal(validateChatView(view,identity),view);
  assert.throws(()=>validateChatView(view,{...identity,generation:2}),/Invalid API conversation view/);
  assert.throws(()=>validateChatView(view,{...identity,conversation:'jterm:api:other'}),/Invalid API conversation view/);
  assert.throws(()=>validateChatView({...view,draft_revision:4}),/Invalid API conversation view/);
});

test('an old streaming snapshot cannot replace a later preview or a different execution',()=>{
  assert.equal(validateChatJob(job,job),job);
  assert.throws(()=>validateChatJob({...job,sequence:'2'},job),/Stale API request snapshot/);
  assert.throws(()=>validateChatJob({...job,epoch:'1',sequence:'600'},job),/Stale API request snapshot/);
  assert.throws(()=>validateChatJob({...job,state:'Completed'},job),/Invalid API request snapshot/);
  assert.throws(()=>validateChatJob({...job,epoch:'02'}),/Invalid API request snapshot/);
  assert.throws(()=>validateChatJob({...job,sequence:'18446744073709551616'}),/Invalid API request snapshot/);
  assert.throws(()=>validateChatJob({...job,user_text:'another question',sequence:'4'},job),/Stale API/);
  assert.throws(()=>validateChatJob({...job,preview:'different preview'},job),/Stale API/);
  const failed={...job,state:'Failed',can_cancel:false};
  assert.throws(()=>validateChatJob({...job,sequence:'4'},failed),/Stale API/);
});

test('Workspace API polling follows live jobs, refresh retries, and the attached view',async t=>{
  const timers=new Map();
  let timerId=0;
  t.mock.method(globalThis,'setInterval',(callback,delay)=>{
    assert.equal(delay,200);
    timers.set(++timerId,callback);
    return timerId;
  });
  t.mock.method(globalThis,'clearInterval',id=>{
    assert.equal(timers.delete(id),true);
  });

  function node(){
    const listeners=new Map();
    return {value:'',options:[],textContent:'',replaceChildren(){},append(){},
      addEventListener(event,handler){listeners.set(event,handler);},
      fire(event){return listeners.get(event)({preventDefault(){}});}};
  }
  const elements=new Map();
  function get(id){
    if(!elements.has(id))elements.set(id,node());
    return elements.get(id);
  }
  const actions=[];
  const completed={...job,sequence:'4',state:'Completed',can_cancel:false};
  let submissions=0,reloads=0,finishObservation;
  installWorkspaceChat({getElementById:get,createElement:node},async(command,{request,action})=>{
    assert.equal(command,'workspace_chat');
    actions.push(action.operation);
    let value;
    switch(action.operation){
      case 'create': value={kind:'chat',chat:{...view,job:null,draft:job.user_text}};break;
      case 'send': value={kind:'job',identity,job:{...job,user_text:action.text,epoch:String(++submissions+1)}};break;
      case 'observe':
        value=submissions===1?{kind:'job',identity,job:completed}:
          await new Promise(resolve=>{finishObservation=resolve;});
        break;
      case 'reload':
        if(++reloads===1)throw new Error('Temporary reload failure');
        value={kind:'chat',chat:{...view,job:completed}};
        break;
      case 'detach': value={kind:'ack'};break;
      case 'list': value={kind:'catalog',rows:[],next_before:null};break;
      default: assert.fail(`Unexpected operation ${action.operation}`);
    }
    return {request,value};
  });
  const flush=()=>new Promise(setImmediate);
  const submit=async()=>{
    get('chat-form').fire('submit');
    await flush();
    assert.equal(timers.size,1);
    return [...timers.values()][0];
  };

  await get('chat-new').fire('click');
  assert.equal(timers.size,0);
  const firstPoll=await submit();
  firstPoll();
  await flush();
  assert.deepEqual(actions.slice(-2),['observe','reload']);
  assert.equal(timers.size,1);
  assert.match(get('chat-status').textContent,/Temporary reload failure/);
  firstPoll();
  await flush();
  assert.equal(reloads,2);
  assert.equal(timers.size,0);

  const secondPoll=await submit();
  secondPoll();
  await flush();
  await get('chat-detach').fire('click');
  assert.equal(timers.size,0);
  finishObservation({kind:'job',identity,job:{...completed,epoch:'3'}});
  await flush();
  assert.equal(reloads,2);
  assert.equal(timers.size,0);
  assert.equal(timerId,2);
  assert.equal(get('chat-view').hidden,true);
});
