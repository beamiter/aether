import test from 'node:test';
import assert from 'node:assert/strict';
import {installWorkspaceChat} from '../web/workspace-chat.js';
import {workspaceView} from '../web/workspace-views.js';

const identity={conversation:'jterm:api:one',generation:1};
const second={conversation:'jterm:api:two',generation:2};
const chat={
  identity,title:'One',archived:false,background_supported:true,terminal_context:false,
  revision:'1',draft_revision:'1',draft:'',turns:[],has_older:false,job:null,
};
const reply=patch=>({kind:'chat',chat:{...chat,...patch}});
const turns=text=>[{role:'user',text},{role:'assistant',text:'Answer to '+text}];
const settle=()=>new Promise(setImmediate);

async function fixture(t,onRequest,initial={},options={}){
  const timers=new Map(),pollers=new Map();
  let tick=0;
  t.mock.method(globalThis,'setTimeout',(run,delay)=>{
    timers.set(++tick,{run,delay});
    return tick;
  });
  t.mock.method(globalThis,'clearTimeout',id=>timers.delete(id));
  t.mock.method(globalThis,'setInterval',run=>{pollers.set(++tick,run);return tick;});
  t.mock.method(globalThis,'clearInterval',id=>pollers.delete(id));
  const later=async()=>{
    assert.equal(timers.size,1);
    const [id,{run}]=[...timers][0];
    timers.delete(id);run();
    await settle();
  };
  const poll=async()=>{
    assert.equal(pollers.size,1);
    [...pollers.values()][0]();
    await settle();
  };
  function element(tag=''){
    const listeners=new Map(),attrs=new Map(),classes=new Set();
    return {tag,value:'',children:[],hidden:false,
      classList:{add:name=>classes.add(name),remove:name=>classes.delete(name),contains:name=>classes.has(name)},
      get textContent(){return this.children.map(item=>item.textContent??item).join('');},
      set textContent(value){this.children=[value];},
      get options(){return this.children;},
      setAttribute(name,value){attrs.set(name,value);},
      getAttribute(name){return attrs.get(name);},
      addEventListener(name,fn){listeners.set(name,fn);},
      fire(name,patch={}){return listeners.get(name)({preventDefault(){},...patch});},
      dispatchEvent(event){this.fire(event.type,event);},
      click(){if(!this.disabled)return this.fire('click');},
      replaceChildren(...children){
        this.children=children;
        if(this.tag==='select')this.value=children[0]?.value??'';
      },
      append(...children){this.children.push(...children);},
      focus(){document.activeElement=this;},select(){this.selected=true;},
    };
  }
  const elements=new Map(),actions=[],copies=[];
  const get=id=>{
    if(!elements.has(id))elements.set(id,element(id==='chat-select'?'select':''));
    return elements.get(id);
  };
  const document={getElementById:get,createElement:element,defaultView:{localStorage:options.storage,addEventListener(){}}};
  get('chat-draft').ownerDocument=element('document');
  installWorkspaceChat(document,async(command,{request,action,text})=>{
    if(command==='copy_terminal_text'){copies.push(text);return options.copy?.(text);}
    assert.equal(command,'workspace_chat');
    actions.push(action);
    return {request,value:action.operation==='create'&&!action.block?reply(initial):await onRequest(action)};
  });
  await get(options.browse?'chat-refresh':'chat-new').click();
  const draft=get('chat-draft');
  const edit=(text,patch)=>{draft.value=text;draft.fire('input',patch);};
  const api=workspaceView(document,'Api');
  return {get,draft,actions,timers,later,poll,pollers,api,edit,copies,document,
    status:()=>get('chat-status').textContent,
    history:()=>get('chat-history').children.map(article=>article.children[1].textContent)};
}

test('changing modifiers or confirming an IME candidate cannot trigger a second Ctrl+Enter',async t=>{
  const h=await fixture(t,()=>assert.fail('unexpected host call'));
  h.edit('草稿');
  let sends=0;
  h.get('chat-send').addEventListener('click',()=>sends++);
  const press=(code,extra={})=>h.draft.fire('keydown',{key:'Enter',code,ctrlKey:true,...extra});
  const up=code=>h.draft.ownerDocument.fire('keyup',{key:'Enter',code});
  for(const code of ['Enter','NumpadEnter']){
    for(const lead of [{shiftKey:true},{ctrlKey:false},{key:'Process',keyCode:229},{isComposing:true},{defaultPrevented:true}]){
      press(code,lead);
      press(code);
      assert.equal(sends,0);
      up(code);
    }
  }
  press('Enter');
  press('Enter',{repeat:true});
  press('Enter');
  assert.equal(sends,1);
  up('Enter');
  press('NumpadEnter');
  assert.equal(sends,2);
});

test('IME preedit cannot be saved, sent or detached before the Chinese commit',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,draft_revision:'2',revision:'2'}));
  h.edit('草稿');
  h.draft.fire('compositionstart');
  h.edit('草稿 hao',{isComposing:true});
  for(const id of ['chat-send','chat-save','chat-detach']){
    assert.equal(h.get(id).disabled,true);
    let prevented=false;
    h.get(id).fire('pointerdown',{preventDefault(){prevented=true;}});
    assert.ok(prevented);
  }
  h.draft.fire('compositionend',{data:''});
  h.get('chat-form').fire('submit');
  await h.api.open(second.conversation);
  await settle();
  assert.deepEqual(h.actions.map(a=>a.operation),['create']);
  assert.equal(h.draft.value,'草稿 hao');
  h.edit('草稿 好',{isComposing:true,data:'好'});
  h.draft.fire('compositionend',{data:'好'});
  assert.equal(h.get('chat-send').disabled,false);
  await h.later();
  assert.deepEqual(h.actions,[{operation:'create'},{operation:'save',identity,revision:'1',text:'草稿 好'}]);
});

test('a first unmarked input after compositionstart needs confirmation before autosave',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,draft_revision:'2',revision:'2'}));
  h.draft.fire('compositionstart');
  h.edit('xue',{isComposing:false,inputType:'insertText',data:'xue'});
  h.draft.fire('blur');
  h.get('chat-form').fire('submit');
  assert.equal(h.get('chat-send').disabled,true);
  assert.equal(h.timers.size,0);
  assert.deepEqual(h.actions,[{operation:'create'}]);
  h.edit('雪',{inputType:'insertFromComposition',data:'雪'});
  await h.later();
  assert.deepEqual(h.actions.map(a=>a.text),[undefined,'雪']);
});

test('input-only composition keeps preedit out of the host and saves the final edit once',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,draft_revision:'2',revision:'2'}));
  h.edit('ni',{isComposing:true});
  assert.equal(h.get('chat-save').disabled,true);
  assert.equal(h.get('chat-send').disabled,true);
  h.get('chat-form').fire('submit');
  assert.equal(h.timers.size,0);
  assert.deepEqual(h.actions.map(a=>a.operation),['create']);
  h.edit('你');
  await h.later();
  assert.deepEqual(h.actions,[{operation:'create'},{operation:'save',identity,revision:'1',text:'你'}]);
});

test('starting preedit while a save is pending cancels the earlier Send gesture',async t=>{
  let finish;
  const h=await fixture(t,()=>new Promise(resolve=>{finish=resolve;}));
  h.edit('old');
  h.get('chat-form').fire('submit');
  h.draft.fire('compositionstart');
  finish(reply({draft:'old',draft_revision:'2',revision:'2'}));
  await settle();
  assert.deepEqual(h.actions.map(a=>a.operation),['create','save']);
  h.edit('old 拼',{isComposing:true,data:'拼'});
  h.draft.fire('compositionend',{data:'拼'});
  assert.equal(h.draft.value,'old 拼');
  assert.equal(h.get('chat-save').disabled,false);
});

test('an incomplete preedit survives focus loss or an empty end without saving phonetic input',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,draft_revision:'2',revision:'2'}));
  h.edit('草稿');
  h.draft.fire('compositionstart');
  h.edit('草稿 zhong',{isComposing:true});
  h.draft.fire('compositionend',{data:''});
  h.draft.fire('blur');
  h.draft.fire('keyup',{key:'Enter'});
  assert.equal(h.timers.size,0);
  assert.ok(h.get('chat-send').disabled);
  h.edit('草稿 中',{isComposing:true});
  h.draft.fire('keyup',{key:'Enter'});
  await h.later();
  assert.deepEqual(h.actions.map(a=>a.text),[undefined,'草稿 中']);
});

test('cancelling composition restores the pending save of the previous edit',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,revision:'2',draft_revision:'2'}));
  h.edit('草稿');
  h.draft.fire('compositionstart');
  h.edit('草稿 zhong',{isComposing:true});
  h.edit('草稿',{isComposing:true});
  h.draft.fire('compositionend',{data:''});
  assert.equal(h.get('chat-send').disabled,false);
  await h.later();
  assert.deepEqual(h.actions.map(a=>a.text),[undefined,'草稿']);
});

test('editing or undoing after a lost IME end restores saving',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,revision:'2',draft_revision:'2'}));
  h.edit('草稿');
  h.draft.fire('compositionstart');
  h.edit('草稿 zhong',{isComposing:true});
  h.draft.fire('blur');
  assert.match(h.status(),/edit the draft/);
  assert.equal(h.timers.size,0);
  h.edit('草稿',{inputType:'historyUndo'});
  assert.equal(h.get('chat-send').disabled,false);
  assert.match(h.status(),/unsaved/);
  await h.later();
  assert.deepEqual(h.actions.map(a=>a.text),[undefined,'草稿']);
  h.draft.fire('compositionstart');
  h.edit('草稿 wo',{isComposing:true});
  h.edit('',{inputType:'deleteContentBackward'});
  assert.equal(h.get('chat-save').disabled,false);
  assert.equal(h.get('chat-send').disabled,true);
});

test('a shared draft matching preedit is still a conflict after the local edit commits',async t=>{
  const h=await fixture(t,()=>reply({draft:'zh',draft_revision:'2',revision:'2'}));
  h.draft.fire('compositionstart');
  h.edit('zh',{isComposing:true});
  h.api.renamed(identity.conversation);
  await h.poll();
  assert.equal(h.get('chat-conflict').hidden,false);
  assert.equal(h.get('chat-use-shared').disabled,true);
  h.edit('中',{isComposing:true});
  h.draft.fire('compositionend',{data:'中'});
  assert.equal(h.get('chat-send').disabled,true);
  assert.equal(h.timers.size,0);
  assert.equal(h.draft.value,'中');
  h.get('chat-use-shared').click();
  assert.equal(h.draft.value,'zh');
  assert.equal(h.get('chat-save').disabled,true);
});

test('a send receipt does not clear the next composition',async t=>{
  let finish;
  const h=await fixture(t,()=>new Promise(resolve=>{finish=resolve;}),{draft:'old'});
  h.get('chat-form').fire('submit');
  h.draft.fire('compositionstart');
  h.edit('xin',{isComposing:true});
  finish({kind:'job',identity,job:{
    epoch:'1',sequence:'2',state:'Running',user_text:'old',preview:'in progress',can_cancel:true,
  }});
  await settle();
  assert.deepEqual(h.actions.map(a=>a.operation),['create','send']);
  assert.equal(h.draft.value,'xin');
  assert.equal(h.timers.size,0);
  h.edit('新',{isComposing:true});
  h.draft.fire('compositionend',{data:'新'});
  assert.equal(h.get('chat-save').disabled,false);
});

test('an existing suffix cannot confirm preedit in the middle of a selection',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,revision:'2',draft_revision:'2'}));
  h.edit('原文…你');
  h.draft.selectionStart=0;
  h.draft.selectionEnd=2;
  h.draft.fire('compositionstart');
  h.edit('ni…你',{isComposing:true,data:'ni'});
  h.draft.fire('compositionend',{data:'你'});
  assert.equal(h.get('chat-send').disabled,true);
  assert.equal(h.timers.size,0);
  h.edit('你…你');
  await h.later();
  assert.deepEqual(h.actions.map(a=>a.text),[undefined,'你…你']);
  h.draft.selectionStart=1;
  h.draft.selectionEnd=2;
  h.draft.fire('compositionstart');
  h.edit('你和你',{isComposing:true,data:'和'});
  h.draft.fire('compositionend',{data:'和'});
  assert.equal(h.get('chat-send').disabled,false);
});

test('input-only composition ignores an unchanged early input and accepts the actual edit',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,revision:'2',draft_revision:'2'}));
  h.draft.selectionStart=4;
  h.edit('ni…你',{isComposing:true});
  h.draft.fire('compositionend',{data:'你'});
  assert.equal(h.get('chat-send').disabled,true);
  h.draft.selectionStart=2;
  h.edit('ni…你',{isComposing:true,data:'ni'});
  h.edit('ni…你',{isComposing:false,data:'ni'});
  assert.equal(h.get('chat-send').disabled,true);
  h.draft.fire('compositionend',{data:'你'});
  assert.equal(h.get('chat-send').disabled,true);
  assert.equal(h.timers.size,0);
  h.edit('你…你');
  await h.later();
  assert.deepEqual(h.actions.map(a=>a.text),[undefined,'你…你']);
});

test('a late save receipt keeps pending IME feedback and cannot detach the next edit',async t=>{
  let finish;
  const h=await fixture(t,()=>new Promise(resolve=>{finish=resolve;}));
  h.edit('old');
  await h.later();
  const detached=h.get('chat-detach').click();
  h.draft.fire('compositionstart');
  h.edit('oldni',{isComposing:true});
  h.draft.fire('compositionend',{data:''});
  finish(reply({draft:'old',draft_revision:'2',revision:'2'}));
  await detached;
  assert.match(h.status(),/resume saving/);
  assert.equal(h.draft.value,'oldni');
  assert.equal(h.draft.disabled,false);
  assert.equal(h.timers.size,0);
  assert.deepEqual(h.actions.map(a=>a.operation),['create','save']);
  h.edit('old',{inputType:'historyUndo'});
  assert.equal(h.status(),'Draft saved.');
  assert.equal(h.timers.size,0);
});

test('reload keeps later preedit and a confirmed edit made while the request is pending',async t=>{
  let finish;
  const h=await fixture(t,()=>new Promise(resolve=>{finish=resolve;}),{draft:'old'});
  const loaded=h.get('chat-reload').click();
  h.draft.fire('compositionstart');
  h.edit('oldni',{isComposing:true});
  h.draft.fire('compositionend',{data:''});
  finish(reply({draft:'old'}));
  await loaded;
  assert.match(h.status(),/resume saving/);
  assert.equal(h.draft.value,'oldni');
  assert.equal(h.timers.size,0);
  h.edit('old你');
  const again=h.get('chat-reload').click();
  h.edit('final');
  finish(reply({draft:'old'}));
  await again;
  assert.equal(h.draft.value,'final');
  assert.match(h.status(),/unsaved/);
  assert.equal(h.timers.size,1);
});

test('a nonempty composition end can arrive before its final text',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,revision:'2',draft_revision:'2'}));
  h.draft.fire('compositionstart');
  h.edit('zhong',{isComposing:true});
  h.draft.fire('compositionend',{data:'中'});
  assert.equal(h.get('chat-send').disabled,true);
  assert.equal(h.timers.size,0);
  h.edit('中');
  await h.later();
  assert.deepEqual(h.actions.map(a=>a.text),[undefined,'中']);
});

test('autosave coalesces IME edits and never submits a draft, even with no API provider',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,draft_revision:'2',revision:'2'}),{provider_configured:false});
  h.draft.fire('compositionstart');
  h.edit('zh',{isComposing:true});
  assert.equal(h.timers.size,0);
  h.draft.fire('compositionend');
  h.edit('中文');
  h.edit('中文\n草稿');
  assert.equal(h.get('chat-send').disabled,true);
  assert.match(h.get('chat-provider').textContent,/AETHER_AI_PROVIDER/);
  await h.later();
  assert.deepEqual(h.actions,[{operation:'create'},{operation:'save',identity,revision:'1',text:'中文\n草稿'}]);
  assert.equal(h.status(),'Draft saved.');
  assert.equal(h.get('chat-save').disabled,true);
});

test('a sidebar switch waits for autosave, then saves any newer edit under the original identity',async t=>{
  let finish;
  const h=await fixture(t,action=>{
    if(action.operation==='save'&&action.revision==='1')return new Promise(resolve=>{finish=resolve;});
    if(action.operation==='save')return reply({draft:action.text,revision:'3',draft_revision:'3'});
    if(action.operation==='detach')return {kind:'ack'};
    if(action.operation==='open')return reply({identity:second,title:'Two',draft:'other draft'});
    assert.fail(action.operation);
  });
  h.edit('in flight');
  await h.later();
  h.edit('updated while saving');
  const changed=h.api.open(second.conversation);
  assert.equal(h.actions.length,2);
  finish(reply({draft:'in flight',revision:'2',draft_revision:'2'}));
  await changed;
  assert.deepEqual(h.actions.slice(2),[
    {operation:'save',identity,revision:'2',text:'updated while saving'},
    {operation:'detach',identity},{operation:'open',conversation:second.conversation},
  ]);
  assert.equal(h.draft.value,'other draft');
  assert.equal(h.api.current(),second.conversation);
  assert.equal(h.timers.size,0);
});

test('a delayed Send cannot submit edits made since the original gesture',async t=>{
  let finish;
  const h=await fixture(t,()=>new Promise(resolve=>{finish=resolve;}));
  h.edit('first');
  await h.later();
  h.get('chat-form').fire('submit');
  h.edit('replacement');
  finish(reply({draft:'first',revision:'2',draft_revision:'2'}));
  await settle();
  assert.deepEqual(h.actions.map(a=>a.operation),['create','save']);
  assert.match(h.status(),/draft changed/i);
  assert.equal(h.draft.value,'replacement');
  assert.equal(h.get('chat-send').disabled,false);
});

test('a rejected or mismatched durable receipt keeps local text and never detaches',async t=>{
  const h=await fixture(t,()=>reply({draft:'different',draft_revision:'2',revision:'2'}));
  h.edit('keep me');
  await h.later();
  assert.match(h.status(),/did not confirm/);
  assert.equal(h.timers.size,0);
  await h.api.open(second.conversation);
  assert.equal(h.draft.value,'keep me');
  assert.equal(h.get('chat-save').disabled,false);
  assert.equal(h.api.current(),identity.conversation);
  assert.deepEqual(h.actions.map(a=>a.operation),['create','save','save']);
});

test('a sidebar rename refreshes the active title and blocks automatic overwrites on conflicting edits',async t=>{
  const h=await fixture(t,()=>reply({draft:'shared edit',title:'Renamed',draft_revision:'2',revision:'3'}));
  h.edit('local edit');
  h.api.renamed(second.conversation);
  assert.equal(h.pollers.size,0);
  h.api.renamed(identity.conversation);
  await h.poll();
  assert.equal(h.pollers.size,0);
  assert.equal(h.get('chat-title').textContent,'Renamed');
  assert.equal(h.draft.value,'local edit');
  assert.equal(h.get('chat-conflict').hidden,false);
  assert.equal(h.get('chat-send').disabled,true);
  assert.equal(h.timers.size,0);
  await h.api.open(second.conversation);
  assert.deepEqual(h.actions.map(a=>a.operation),['create','reload']);
  h.get('chat-use-shared').click();
  assert.equal(h.draft.value,'shared edit');
  assert.equal(h.get('chat-save').disabled,true);
});

test('browsing exclusive history cursors preserves the live draft and returns to the latest messages',async t=>{
  const h=await fixture(t,({before})=>({
    kind:'history',identity,
    turns:turns(before===null?'latest':before==='75'?'middle':'oldest'),
    next_before:before===null?'75':before==='75'?'35':null,
  }),{turns:turns('latest'),has_older:true});
  h.edit('unsaved draft');
  await h.get('chat-older').click();
  assert.deepEqual(h.history(),['middle','Answer to middle']);
  await h.get('chat-older').click();
  assert.equal(h.get('chat-older').disabled,true);
  assert.deepEqual(h.history(),['oldest','Answer to oldest']);
  await h.get('chat-newer').click();
  assert.deepEqual(h.history(),['middle','Answer to middle']);
  h.get('chat-latest').click();
  assert.deepEqual(h.history(),['latest','Answer to latest']);
  assert.deepEqual(h.actions.slice(1).map(a=>a.before),[null,'75','35','75']);
  assert.equal(h.draft.value,'unsaved draft');
  assert.equal(h.timers.size,1);
});

test('foreign views, moved history heads, partial exchanges and repeated cursors cannot replace the transcript',async t=>{
  const latest={identity,kind:'history',turns:turns('latest'),next_before:'10'};
  const replies=[{...latest,identity:second},{...latest,turns:turns('other')},
    {...latest,turns:turns('partial').slice(0,1)},latest,{...latest,turns:turns('earlier')}];
  const h=await fixture(t,()=>replies.shift(),{turns:turns('latest'),has_older:true});
  for(let i=0;i<4;i++){
    await h.get('chat-older').click();
    assert.match(h.status(),/history/i);
    assert.deepEqual(h.history(),['latest','Answer to latest']);
  }
  assert.equal(replies.length,0);
});

test('sending from an older page uses only the acknowledged draft and the active server revision',async t=>{
  const h=await fixture(t,action=>{
    if(action.operation==='history')return {kind:'history',identity,
      turns:turns(action.before?'prior':'latest'),next_before:action.before?null:'15'};
    if(action.operation==='save')return reply({draft:action.text,draft_revision:'9',revision:'15',
      has_older:true,turns:turns('latest')});
    if(action.operation==='send')return {kind:'job',identity,job:{
      epoch:'10',sequence:'2',state:'Running',user_text:action.text,preview:'in progress',can_cancel:true,
    }};
    assert.fail(action.operation);
  },{turns:turns('latest'),has_older:true});
  await h.get('chat-older').click();
  h.edit('Here is my new question.');
  h.get('chat-form').fire('submit');
  await settle();
  assert.deepEqual(h.actions.at(-1),{operation:'send',identity,text:'Here is my new question.',revision:'15',draft_revision:'9'});
  assert.deepEqual(h.history(),['latest','Answer to latest']);
  assert.equal(h.get('chat-preview').textContent,'in progress');
  assert.equal(h.get('chat-send').disabled,true);
  assert.equal(h.draft.value,'');
});

test('a provider change during draft acknowledgement requires a fresh Send with that destination',async t=>{
  const h=await fixture(t,action=>{
    if(action.operation==='save')return reply({draft:action.text,draft_revision:'2',revision:'2',
      provider:'Ollama (local)',provider_version:'new'});
    if(action.operation==='send')return {kind:'job',identity,job:{
      epoch:'10',sequence:'2',state:'Running',user_text:action.text,preview:'in progress',can_cancel:true,
    }};
    assert.fail(action.operation);
  },{provider:'Other provider',provider_version:'old'});
  h.edit('keep this draft');
  h.get('chat-form').fire('submit');
  await settle();
  assert.equal(h.actions.at(-1).operation,'save');
  assert.match(h.status(),/settings changed/);
  assert.equal(h.draft.value,'keep this draft');
  assert.equal(h.get('chat-provider').textContent,'Send to Ollama (local)');
  h.get('chat-form').fire('submit');
  await settle();
  assert.equal(h.actions.at(-1).operation,'send');
  assert.equal(h.actions.at(-1).provider_version,'new');
});

test('direct detach refreshes the API catalog after opening from the sidebar and preserves the exact draft',async t=>{
  const h=await fixture(t,action=>{
    switch(action.operation){
      case 'save':return reply({draft:action.text,draft_revision:'2',revision:'2'});
      case 'detach':return {kind:'ack'};
      case 'list':return {kind:'catalog',rows:[{id:identity.conversation,title:'One'}],next_before:null};
      default:assert.fail(action.operation);
    }
  });
  h.edit('Current draft');
  await h.get('chat-detach').click();
  assert.deepEqual(h.actions.slice(1),[
    {operation:'save',revision:'1',identity,text:'Current draft'},
    {operation:'detach',identity},{operation:'list',before:null},
  ]);
  assert.equal(h.get('chat-select').children[0].value,identity.conversation);
  assert.equal(h.get('chat-catalog').hidden,false);
  assert.equal(h.status(),'Conversation detached.');
  assert.equal(h.timers.size,0);
});

test('detach never exposes an empty workspace while the next catalog is still loading',async t=>{
  let finish;
  const h=await fixture(t,action=>action.operation==='detach'
    ?{kind:'ack'}:new Promise(resolve=>{finish=resolve;}));
  const detached=h.get('chat-detach').click();
  await settle();
  assert.equal(h.get('chat-view').hidden,false);
  assert.equal(h.get('chat-draft').disabled,true);
  finish({kind:'catalog',rows:[{id:identity.conversation,title:'One'}],next_before:null});
  await detached;
  assert.equal(h.get('chat-view').hidden,true);
  assert.equal(h.get('chat-catalog').hidden,false);
  assert.equal(h.get('chat-refresh').disabled,false);
});

test('direct catalog actions focus enabled controls without stealing subsequent terminal input',async t=>{
  let finish;
  const h=await fixture(t,action=>{
    if(action.operation==='detach')return {kind:'ack'};
    if(action.operation==='list')return {kind:'catalog',rows:[{id:identity.conversation,title:'One'}],next_before:null};
    if(action.operation==='open')return new Promise(resolve=>{finish=resolve;});
    assert.fail(action.operation);
  });
  const revealed=[];
  for(const node of [h.draft,h.get('chat-select')]){
    const focus=node.focus;
    node.focus=options=>{
      assert.ok(!options?.preventScroll,'let the browser reveal the caret in a restored draft');
      focus.call(node);
    };
    node.scrollIntoView=options=>{
      assert.equal(options.block,'nearest');
      revealed.push(node);
    };
  }
  h.get('workspace-api').open=true;
  h.get('chat-detach').focus();
  await h.get('chat-detach').click();
  assert.equal(h.document.activeElement,h.get('chat-select'));
  h.get('chat-open').focus();
  const opening=h.get('chat-open').click();
  await settle();
  h.get('ime-input').focus();
  finish(reply({}));
  await opening;
  assert.equal(h.document.activeElement,h.get('ime-input'));
  assert.deepEqual(revealed,[h.get('chat-select')],'a delayed response must not scroll another surface');
  h.get('chat-detach').focus();
  await h.get('chat-detach').click();
  h.get('chat-new').focus();
  await h.get('chat-new').click();
  assert.equal(h.document.activeElement,h.draft);
  assert.equal(h.draft.disabled,false);
  assert.deepEqual(revealed,[h.get('chat-select'),h.get('chat-select'),h.draft]);
});

test('hiding the API section admits the local save immediately and never sends',async t=>{
  const h=await fixture(t,action=>reply({draft:action.text,draft_revision:'2',revision:'2'}));
  h.edit('keep on hide');
  h.get('workspace-api').open=false;
  h.get('workspace-api').fire('toggle');
  assert.equal(h.actions.at(-1).operation,'save');
  assert.equal(h.timers.size,0);
  await settle();
  assert.equal(h.status(),'Draft saved.');
  assert.equal(h.actions.length,2);
});

const source={owner:{session:'a'.repeat(32),epoch:3,generation:2},selection:{sequence:'4',revision:'a'.repeat(64)}};
const preview={review_id:'d94892c6-539a-4c38-8500-601b0198e372',command:'test -f file',exit:1,
  output:'<private>',truncated:false,redacted:false};

test('a command review sends only its ticket, keeps evidence out of autosave and clears after admission',async t=>{
  const h=await fixture(t,action=>{
    if(action.operation==='detach')return {kind:'ack'};
    if(action.operation==='create')return reply({identity:second,block_preview:preview});
    if(action.operation==='save')return reply({identity:second,draft:action.text,draft_revision:'2',revision:'2'});
    if(action.operation==='send')return {kind:'job',identity:second,job:{
      epoch:'10',sequence:'2',state:'Running',user_text:action.text,preview:'in progress',can_cancel:true,
    }};
    assert.fail(action.operation);
  });
  await h.api.open(null,null,null,source);
  assert.deepEqual(h.actions.at(-1),{operation:'create',block:source});
  assert.equal(h.get('chat-block-output').textContent,preview.output);
  const include=h.get('chat-block-include');
  assert.equal(include.checked,false);
  h.get('chat-block-suggest').click();
  const text='Why did this command fail?';
  assert.equal(h.draft.value,text);
  await h.later();
  assert.deepEqual(h.actions.at(-1),{operation:'save',identity:second,revision:'1',text});
  include.checked=true;include.fire('change');
  h.get('chat-form').fire('submit');
  await settle();
  assert.deepEqual(h.actions.at(-1),{operation:'send',identity:second,revision:'2',draft_revision:'2',
    text,block:{review_id:preview.review_id,include_output:true}});
  assert.equal(h.get('chat-block').hidden,true);
  assert.equal(h.get('chat-block-command').textContent,'');
  assert.equal(h.get('chat-block-output').textContent,'');
  assert.equal(include.checked,false);
});

test('removing a command or switching conversations discards the review but preserves the question',async t=>{
  const h=await fixture(t,action=>{
    if(action.operation==='detach')return {kind:'ack'};
    if(action.operation==='create')return reply({identity:second,block_preview:preview});
    if(action.operation==='open')return reply({});
    if(action.operation==='save')return reply({identity:second,draft:action.text,draft_revision:'2',revision:'2'});
    assert.fail(action.operation);
  });
  await h.api.open(null,null,null,source);
  h.edit('My question');
  h.get('chat-block-remove').click();
  assert.equal(h.get('chat-block').hidden,true);
  assert.equal(h.draft.value,'My question');
  assert.equal(h.get('chat-send').textContent,'Send message');
  await h.api.open(null,null,null,source);
  h.get('chat-block-include').checked=true;
  await h.api.open(identity.conversation);
  assert.equal(h.get('chat-block-output').textContent,'');
  assert.equal(h.get('chat-block-include').checked,false);
  assert.equal(h.actions.some(action=>action.operation==='send'),false);
});

test('Send pauses if a concurrent host update replaces terminal context during autosave',async t=>{
  const initial={cmd:'make',exit_code:1,cwd:'/local',output:'before',truncated:false};
  const next={...initial,output:'changed outside this view'};
  let finish;
  const h=await fixture(t,action=>{
    if(action.operation==='save')return new Promise(resolve=>{finish=resolve;});
    if(action.operation==='send')return {kind:'job',identity,job:{
      epoch:'10',sequence:'2',state:'Running',user_text:action.text,preview:'in progress',can_cancel:true,
    }};
    assert.fail(action.operation);
  },{terminal_context:true,shared_context:initial});
  assert.equal(h.get('chat-context').open,false);
  h.edit('Why did this fail?');
  await h.later();
  h.get('chat-form').fire('submit');
  finish(reply({draft:h.draft.value,draft_revision:'2',revision:'3',terminal_context:true,shared_context:next}));
  await settle();
  assert.deepEqual(h.actions.map(a=>a.operation),['create','save']);
  assert.match(h.status(),/context changed/i);
  assert.equal(h.get('chat-context').open,true);
  assert.match(h.get('chat-shared-block').textContent,/changed outside this view/);
  h.get('chat-form').fire('submit');
  await settle();
  assert.equal(h.actions.at(-1).operation,'send');
  assert.equal(h.actions.at(-1).revision,'3');
});

const previousJob={epoch:'4',sequence:'2',state:'Failed',user_text:'Original\nquestion',
  preview:'Partial <answer>',can_cancel:false};

test('growing a live response appends to the selected text, while a revision replaces it',async t=>{
  const job={...previousJob,state:'Running',can_cancel:true};
  const chunks=['Partial <answer> 中文','revised'];
  let sequence=Number(job.sequence);
  const h=await fixture(t,()=>({kind:'job',identity,
    job:{...job,sequence:String(++sequence),preview:chunks.shift()}}),{job});
  const preview=h.get('chat-preview'),node={
    nodeType:3,data:job.preview,get length(){return this.data.length;},
    appendData(value){this.data+=value;},
  };
  preview.firstChild=preview.lastChild=node;
  Object.defineProperty(preview,'textContent',{
    get(){return node.data;},
    set(value){this.firstChild=this.lastChild=null;node.data=value;},
  });
  await h.poll();
  assert.equal(preview.firstChild,node);
  assert.equal(node.data,job.preview+' 中文');
  await h.poll();
  assert.equal(preview.firstChild,null);
  assert.equal(preview.textContent,'revised');
});

test('a direct cancellation receipt updates the sidebar after the final snapshot',async t=>{
  const job={...previousJob,state:'Cancelled'};
  const h=await fixture(t,action=>{
    if(action.operation==='cancel')return {kind:'job',identity,job};
    if(action.operation==='reload')return reply({job,draft:job.user_text,revision:'2',draft_revision:'2'});
    assert.fail(action.operation);
  },{job:{...job,state:'Running',sequence:'1',can_cancel:true}});
  const events=[];
  h.document.dispatchEvent=event=>events.push(event.type);
  await h.get('chat-cancel').click();
  await h.poll();
  assert.deepEqual(events,['aether-workspace-catalog-changed']);
  assert.equal(h.pollers.size,0);
  assert.equal(h.draft.value,job.user_text);
});

test('a failed request can be reviewed and retried only through the usual saved draft and Send gesture',async t=>{
  const initial={job:previousJob,terminal_context:true,
    shared_context:{cmd:'build',cwd:'/project',output:'Saved evidence',truncated:false,exit_code:1}};
  const h=await fixture(t,action=>{
    if(action.operation==='reload')return reply(initial);
    if(action.operation==='save')return reply({...initial,revision:'2',draft_revision:'2',draft:action.text});
    if(action.operation==='send')return {kind:'job',identity,job:{
      ...previousJob,epoch:'6',sequence:'0',state:'Starting',preview:'',can_cancel:true,
    }};
    assert.fail(action.operation);
  },initial);
  const retry=h.get('chat-retry');
  assert.equal(retry.disabled,true,'wait for the final host snapshot');
  await h.poll();
  assert.equal(h.get('chat-recovery').hidden,false);
  assert.equal(h.get('chat-recovery-prompt').textContent,previousJob.user_text);
  assert.equal(h.get('chat-partial-preview').textContent,previousJob.preview);
  assert.deepEqual(h.history(),[]);
  assert.equal(h.get('chat-context').open,false);
  retry.click();
  assert.equal(h.draft.value,previousJob.user_text);
  assert.equal(h.document.activeElement,h.draft);
  assert.equal(h.get('chat-context').open,true);
  assert.equal(h.get('chat-send').textContent,'Retry message');
  assert.deepEqual(h.actions.map(a=>a.operation),['create','reload']);
  await h.later();
  assert.deepEqual(h.actions.at(-1),{operation:'save',identity,text:previousJob.user_text,revision:'1'});
  h.get('chat-form').fire('submit');
  await settle();
  assert.deepEqual(h.actions.at(-1),{operation:'send',identity,text:previousJob.user_text,revision:'2',draft_revision:'2'});
  assert.equal(h.get('chat-recovery').hidden,true);
  assert.equal(h.get('chat-partial-preview').textContent,'');
  assert.equal(h.draft.value,'');
  assert.deepEqual(h.history(),[]);
});

test('cancellation never replaces a different draft and allows exact copying of only the reviewed text',async t=>{
  const initial={job:{...previousJob,state:'Cancelled'},draft:'A different draft'};
  const h=await fixture(t,()=>reply(initial),initial);
  await h.poll();
  assert.equal(h.get('chat-job-status').textContent,'Request cancelled.');
  const retry=h.get('chat-retry');
  assert.equal(retry.disabled,true);
  retry.fire('click');
  assert.equal(h.draft.value,initial.draft);
  assert.match(h.get('chat-retry-note').textContent,/current draft/);
  await h.get('chat-copy-question').click();
  await h.get('chat-copy-partial').click();
  assert.deepEqual(h.copies,[previousJob.user_text,previousJob.preview]);
  h.edit('  ');
  assert.equal(retry.disabled,true);
  h.edit('');
  h.draft.fire('compositionstart');
  assert.equal(retry.disabled,true);
  h.draft.fire('compositionend');
  retry.click();
  assert.equal(h.draft.value,previousJob.user_text);
  h.edit('My revised question');
  assert.equal(h.get('chat-send').textContent,'Send message');
  assert.equal(retry.disabled,true);
  assert.deepEqual(h.actions.map(a=>a.operation),['create','reload']);
});

test('an interrupted request warns about duplicates and cancels retry if ownership changes while saving',async t=>{
  const initial={job:{...previousJob,state:'Interrupted'}};
  const h=await fixture(t,action=>{
    if(action.operation==='reload')return reply(initial);
    if(action.operation==='save')return reply({revision:'2',draft_revision:'2',draft:action.text,
      job:{...initial.job,state:'Cancelled',epoch:'6',user_text:'A different request'}});
    assert.fail(action.operation);
  },initial);
  await h.poll();
  assert.match(h.get('chat-retry-note').textContent,/provider may have received/);
  h.get('chat-retry').click();
  h.get('chat-form').fire('submit');
  await settle();
  assert.deepEqual(h.actions.map(a=>a.operation),['create','reload','save']);
  assert.match(h.status(),/request changed/);
  assert.equal(h.draft.value,previousJob.user_text);
  assert.equal(h.get('chat-retry').disabled,true);
  assert.equal(h.get('chat-send').textContent,'Send message');
});

test('a restored draft does not need another save, and an unrelated admission cannot clear it',async t=>{
  const initial={job:previousJob,draft:previousJob.user_text};
  const h=await fixture(t,action=>{
    if(action.operation==='reload')return reply(initial);
    return {kind:'job',identity,job:{...previousJob,epoch:'7',user_text:'Other'}};
  },initial);
  await h.poll();
  h.get('chat-retry').click();
  assert.equal(h.timers.size,0);
  assert.equal(h.get('chat-save').disabled,true);
  h.get('chat-form').fire('submit');
  await settle();
  assert.deepEqual(h.actions.map(a=>a.operation),['create','reload','send']);
  assert.equal(h.draft.value,previousJob.user_text);
  assert.match(h.status(),/did not confirm/);
  assert.equal(h.get('chat-send').disabled,true);
  h.get('chat-form').fire('submit');
  await h.poll();
  assert.deepEqual(h.actions.map(a=>a.operation),['create','reload','send','reload']);
  assert.equal(h.get('chat-send').disabled,false);
});

test('archived conversations cannot prepare or send a retry',async t=>{
  const initial={job:previousJob,archived:true};
  const h=await fixture(t,()=>reply(initial),initial);
  await h.poll();
  assert.equal(h.get('chat-retry').disabled,true);
  h.get('chat-retry').fire('click');
  assert.equal(h.draft.value,'');
  assert.equal(h.get('chat-send').disabled,true);
});

test('draft conflict blocks review even when the editor contains the exact previous question',async t=>{
  const initial={job:previousJob};
  let latest=reply(initial);
  const h=await fixture(t,()=>latest,initial);
  await h.poll();
  h.edit(previousJob.user_text);
  latest=reply({...initial,draft:'A shared edit',draft_revision:'2',revision:'2'});
  h.api.renamed(identity.conversation);
  await h.poll();
  h.get('chat-retry').fire('click');
  assert.equal(h.draft.value,previousJob.user_text);
  assert.equal(h.get('chat-retry').disabled,true);
  assert.equal(h.get('chat-send').disabled,true);
  assert.equal(h.timers.size,0);
  assert.equal(h.get('chat-conflict').hidden,false);
  h.get('chat-use-shared').click();
  assert.equal(h.draft.value,'A shared edit');
  assert.equal(h.get('chat-retry').disabled,true);
  assert.deepEqual(h.actions.map(a=>a.operation),['create','reload','reload']);
});

test('a command attachment and its output never carry over to a retry after cancellation',async t=>{
  const job={...previousJob,state:'Cancelled'};
  const h=await fixture(t,action=>{
    if(action.operation==='detach')return {kind:'ack'};
    if(action.operation==='create')return reply({identity:second,block_preview:preview});
    if(action.operation==='save')return reply({identity:second,draft:action.text,draft_revision:'2',revision:'2'});
    if(action.operation==='send')return {kind:'job',identity:second,
      job:action.block?job:{...job,epoch:'6',sequence:'0',state:'Starting',preview:'',can_cancel:true}};
    if(action.operation==='reload')return reply({identity:second,draft:job.user_text,draft_revision:'3',revision:'4',job});
    assert.fail(action.operation);
  });
  await h.api.open(null,null,null,source);
  h.get('chat-block-include').checked=true;
  h.edit(job.user_text);
  h.get('chat-form').fire('submit');
  await settle();
  assert.deepEqual(h.actions.at(-1).block,{review_id:preview.review_id,include_output:true});
  await h.poll();
  assert.equal(h.get('chat-block').hidden,true);
  assert.equal(h.get('chat-block-output').textContent,'');
  h.get('chat-retry').click();
  assert.equal(h.draft.value,job.user_text);
  h.get('chat-form').fire('submit');
  await settle();
  assert.deepEqual(h.actions.at(-1),{operation:'send',identity:second,text:job.user_text,revision:'4',draft_revision:'3'});
});

test('find navigates saved messages by literal text on the current page and respects IME',async t=>{
  const current=turns('中文 [A].*');
  const h=await fixture(t,({before})=>({kind:'history',identity,
    turns:before?turns('old text'):current,next_before:before?null:'9',
  }),{turns:current,has_older:true});
  const bar=h.get('chat-find-bar'),query=h.get('chat-find-query'),count=h.get('chat-find-count');
  const key=(key,extra={})=>{
    let taken=false;
    h.get('chat-view').fire('keydown',{key,target:query,preventDefault(){taken=true;},...extra});
    return taken;
  };
  assert.equal(key('f',{ctrlKey:true,isComposing:true}),false);
  assert.equal(key('f',{ctrlKey:true}),true);
  assert.equal(h.document.activeElement,query);
  assert.equal(bar.hidden,false);
  query.fire('compositionstart');
  query.value='中文 [a].*';query.fire('input');
  assert.equal(key('Enter'),false);
  assert.equal(count.textContent,'');
  query.fire('compositionend');
  assert.equal(count.textContent,'1 / 2');
  assert.equal(key('Enter',{keyCode:229}),false);
  assert.equal(key('Enter'),true);
  assert.equal(count.textContent,'2 / 2');
  assert.equal(h.get('chat-history').children[1].classList.contains('chat-match-current'),true);
  assert.equal(key('Enter',{shiftKey:true}),true);
  assert.equal(count.textContent,'1 / 2');
  h.get('chat-find-prev').click();
  assert.equal(count.textContent,'2 / 2');
  assert.deepEqual(h.history(),current.map(turn=>turn.text));
  await h.get('chat-older').click();
  assert.equal(count.textContent,'No matches');
  assert.equal(h.get('chat-find-next').disabled,true);
  h.get('chat-latest').click();
  assert.equal(count.textContent,'1 / 2');
  assert.equal(key('Escape'),true);
  assert.equal(h.document.activeElement,h.get('chat-find'));
  assert.equal(query.value,'');
  assert.equal(bar.hidden,true);
  assert.deepEqual(h.actions.map(action=>action.operation),['create','history','history']);
});

test('Chat Find reveals explicit steps in a short panel without scrolling the panel on input',async t=>{
  const h=await fixture(t,()=>assert.fail('unexpected request'),{turns:turns('needle')});
  const thread=h.get('chat-thread'),query=h.get('chat-find-query'),seen=[];
  const create=h.document.createElement;
  Object.assign(thread,{clientHeight:76,scrollTop:0,getBoundingClientRect:()=>({top:100})});
  h.document.createElement=tag=>{
    const el=create(tag);
    if(tag==='mark'){
      el.getBoundingClientRect=()=>({top:200,height:20});
      el.scrollIntoView=()=>seen.push('mark');
    }
    return el;
  };
  query.scrollIntoView=()=>seen.push('query');
  const key=(key,extra={})=>h.get('chat-view').fire('keydown',{key,target:query,...extra});
  key('f',{ctrlKey:true});
  query.value='needle';query.fire('input');
  key('F3',{isComposing:true});
  assert.deepEqual(seen,['query']);
  key('F3');
  key('Home',{ctrlKey:true});
  h.get('chat-find-next').click();
  key('f',{ctrlKey:true});
  assert.deepEqual(seen,['query','mark','mark','mark','query']);
  assert.equal(h.document.activeElement,query);
});

test('copy preserves message and fenced code verbatim, including CRLF, without rendering markup',async t=>{
  const fence=String.fromCharCode(96).repeat(3);
  const code='  <b>literal</b>\r\n'+fence+'\r\n';
  const text='Before\r\n'+fence+'\u0060html\r\n'+code+fence+'\u0060\r\n~~~\nsecond\n~~~\n'+fence+'\nopen';
  const h=await fixture(t,()=>assert.fail(),{turns:[{role:'user',text:'Question'},{role:'assistant',text}]});
  const [heading,body]=h.get('chat-history').children[1].children;
  assert.equal(heading.children.length,4);
  assert.equal(body.children.filter(item=>item.tag==='code').length,2);
  h.get('chat-find').click();
  const search=h.get('chat-find-query');
  search.value='literal';search.fire('input');
  assert.equal(body.textContent,text);
  const blocks=body.children.filter(item=>item.tag==='code');
  assert.equal(blocks.length,2);
  assert.equal(blocks[0].children.some(item=>item.tag==='mark'),true);
  for(const button of heading.children.slice(1))await button.click();
  assert.deepEqual(h.copies,[text,code,'second\n']);
  assert.equal(h.status(),'Code copied.');
  assert.equal(h.actions.length,1);
});

test('a clipboard reply cannot change another chat, and stale copy buttons do nothing',async t=>{
  let finish;
  const h=await fixture(t,action=>action.operation==='detach'?{kind:'ack'}:reply({identity:second}),
    {turns:turns('first')},{copy:()=>new Promise(resolve=>{finish=resolve;})});
  h.get('chat-find').click();
  const query=h.get('chat-find-query');
  query.value='first';query.fire('input');
  const button=h.get('chat-history').children[0].children[0].children[1];
  const pending=button.click();
  await h.api.open(second.conversation);
  finish();
  await pending;
  await button.click();
  assert.deepEqual(h.copies,['first']);
  assert.equal(h.status(),'');
  assert.equal(query.value,'');
  assert.equal(h.get('chat-find-bar').hidden,true);
});

test('only an exact remembered id on the first catalog page is preselected, without opening it',async t=>{
  const rows=[{id:identity.conversation,title:'Same'},{id:second.conversation,title:'Same'}];
  let reads=0;
  const h=await fixture(t,({before})=>({kind:'catalog',rows:before?[rows[1],rows[0]]:rows,next_before:before?null:'8'}),
    {},{browse:true,storage:{getItem:key=>{assert.equal(key,'aether.chat-last-id');reads++;return rows[1].id;}}});
  const select=h.get('chat-select');
  assert.equal(select.value,rows[1].id);
  select.value=rows[0].id;
  select.fire('change');
  await h.get('chat-refresh').click();
  assert.equal(select.value,rows[0].id);
  await h.get('chat-more').click();
  assert.equal(select.value,rows[0].id);
  assert.equal(reads,1);
  assert.deepEqual(h.actions.map(action=>action.operation),['list','list','list']);
  assert.equal(h.api.current(),undefined);
});

test('find walks repeated occurrences, including code in a single intact fence, without changing copies',async t=>{
  const answer='Outer match\n~~~sh\nmatch MATCH match\r\n~~~\nend';
  const h=await fixture(t,()=>assert.fail(),{turns:[{role:'user',text:'Q'},{role:'assistant',text:answer}]});
  const query=h.get('chat-find-query'),count=h.get('chat-find-count');
  const [heading,body]=h.get('chat-history').children[1].children;
  const key=(key,opts={})=>h.get('chat-view').fire('keydown',{target:query,key,...opts});
  key('F3');
  assert.equal(h.document.activeElement,query);
  query.value='match';query.fire('input');
  assert.equal(count.textContent,'1 / 4');
  key('Enter');key('F3');
  assert.equal(count.textContent,'3 / 4');
  const blocks=body.children.filter(el=>el.tag==='code');
  assert.equal(blocks.length,1);
  assert.equal(blocks[0].textContent,'match MATCH match\r\n');
  assert.equal(blocks[0].children.find(el=>el.tag==='mark').textContent,'MATCH');
  key('F3',{target:h.draft,shiftKey:true});
  assert.equal(count.textContent,'2 / 4');
  key('End',{ctrlKey:true});
  assert.equal(count.textContent,'4 / 4');
  key('Home',{target:h.draft,ctrlKey:true});
  assert.equal(count.textContent,'4 / 4');
  key('Home',{ctrlKey:true});
  assert.equal(count.textContent,'1 / 4');
  key('F3',{shiftKey:true});
  assert.equal(count.textContent,'4 / 4');
  assert.equal(body.textContent,answer);
  await heading.children[2].click();
  assert.deepEqual(h.copies,['match MATCH match\r\n']);
  assert.equal(h.actions.length,1);
});

test('find handles Unicode boundaries, case, literal whitespace and a page-wide match limit',async t=>{
  const h=await fixture(t,()=>assert.fail(),{turns:[
    {role:'user',text:'  É é é_ É\u0301 xé 𐐀É É𐐀'},
    {role:'assistant',text:'É\n'+'x'.repeat(4097)},
  ]});
  const query=h.get('chat-find-query'),count=h.get('chat-find-count');
  const word=h.get('chat-find-word'),matchCase=h.get('chat-find-case');
  h.get('chat-find').click();
  query.value='É';query.fire('input');
  assert.equal(count.textContent,'1 / 8');
  word.checked=true;word.fire('change');
  assert.equal(count.textContent,'1 / 3');
  matchCase.checked=true;matchCase.fire('change');
  assert.equal(count.textContent,'1 / 2');
  query.value='  É';query.fire('input');
  assert.equal(count.textContent,'1 / 1');
  word.checked=false;word.fire('change');
  query.value='x';query.fire('input');
  assert.equal(count.textContent,'1 / 4096+');
  h.get('chat-find-prev').click();
  assert.equal(count.textContent,'4096 / 4096+');
  assert.ok(h.get('chat-history').children.every(el=>el.children[1].children.length<=3));
  h.get('chat-find-close').click();
  assert.equal(matchCase.checked,false);
  assert.equal(count.textContent,'');
});

test('preedit freezes search actions across page changes until the actual GTK commit',async t=>{
  const initial=turns('term');
  const h=await fixture(t,({before})=>({kind:'history',identity,
    turns:before?turns('term 中文 中文'):initial,next_before:before?null:'4',
  }),{turns:initial,has_older:true});
  const query=h.get('chat-find-query'),count=h.get('chat-find-count');
  const next=h.get('chat-find-next');
  h.get('chat-find').click();
  query.value='term';query.fire('input');next.click();
  query.fire('compositionstart');
  query.value='zh';query.fire('input',{isComposing:true});
  assert.equal(next.disabled,true);
  next.fire('click');
  assert.equal(count.textContent,'2 / 2');
  query.value='';query.fire('compositionend',{data:''});
  await h.get('chat-older').click();
  assert.equal(count.textContent,'1 / 2');
  query.value='中文';query.fire('input',{isComposing:true});
  assert.equal(count.textContent,'1 / 2');
  query.fire('keyup');
  assert.equal(count.textContent,'1 / 4');
  assert.equal(next.disabled,false);
  query.value='im';query.fire('input',{isComposing:true});
  assert.equal(next.disabled,true);
  query.fire('blur');
  h.get('chat-find-close').click();
  assert.equal(h.timers.size,0);
  assert.equal(count.textContent,'');
  assert.deepEqual(h.actions.map(action=>action.operation),['create','history','history']);
});

test('an older clipboard result cannot overwrite newer copies or draft feedback',async t=>{
  const copies=[];
  const h=await fixture(t,()=>assert.fail(),{turns:turns('Hi')},{copy:()=>new Promise((resolve,reject)=>copies.push({resolve,reject}))});
  const [user,answer]=h.get('chat-history').children.map(el=>el.children[0].children[1]);
  const first=user.click(), secondCopy=answer.click();
  copies[1].resolve();await secondCopy;
  copies[0].reject(Error('old clipboard failure'));await first;
  assert.equal(h.status(),'Message copied.');
  const third=user.click();
  h.edit('new text');
  copies[2].resolve();await third;
  assert.equal(h.status(),'Draft has unsaved edits.');
  assert.deepEqual(h.copies,['Hi','Answer to Hi','Hi']);
});

test('find retains the occurrence across cancelled preedit and appended turns, but resets on replacement',async t=>{
  const initial=turns('match');
  const pages=[[...initial,...turns('match again')],turns('new match')];
  const h=await fixture(t,()=>reply({turns:pages.shift()}),{turns:initial});
  h.get('chat-find').click();
  const query=h.get('chat-find-query'),count=h.get('chat-find-count');
  query.value='match';query.fire('input');h.get('chat-find-next').click();
  query.fire('compositionstart');
  query.value='matchx';query.fire('input',{isComposing:true});
  query.value='match';query.fire('compositionend',{data:''});
  query.fire('keyup');
  assert.equal(count.textContent,'2 / 2');
  assert.equal(h.get('chat-find-next').disabled,false);
  const history=h.get('chat-history'),article=history.children[1];
  const mark=article.children[1].children.find(item=>item.tag==='mark');
  assert.ok(mark);
  await h.get('chat-reload').click();
  assert.equal(count.textContent,'2 / 4');
  assert.equal(history.children[1],article);
  assert.ok(article.children[1].children.includes(mark),'the selected mark stays in place');
  h.get('chat-find-next').click();
  assert.ok(history.children[2].classList.contains('chat-match-current'));
  await h.get('chat-reload').click();
  assert.equal(count.textContent,'1 / 2');
  assert.notEqual(history.children[1],article);
});

test('finishing a streamed reply preserves earlier code and its focused copy action',async t=>{
  const initial=turns('~~~js\nconst n=1;\n~~~');
  const job={...previousJob,state:'Completed'};
  const completed=[...initial,...turns(job.user_text)];
  const h=await fixture(t,action=>{
    if(action.operation==='observe')return {kind:'job',identity,job};
    if(action.operation==='reload')return reply({job,turns:completed,revision:'2'});
    assert.fail(action.operation);
  },{turns:initial,job:{...job,state:'Running',sequence:'1',can_cancel:true}});
  const history=h.get('chat-history'),article=history.children[0];
  const copy=article.children[0].children[2],code=article.children[1].children.find(item=>item.tag==='code');
  assert.ok(code);
  copy.focus();
  await h.poll();
  assert.equal(h.pollers.size,0);
  assert.deepEqual(h.history(),completed.map(turn=>turn.text));
  assert.ok(history.children[0].children[1].children.includes(code),'keep the original text selection');
  assert.equal(history.children[0].children[0].children[2],h.document.activeElement);
  await copy.click();
  assert.deepEqual(h.copies,['const n=1;\n']);
});

test('an appended turn can supply the first search hit and reach the page limit',async t=>{
  const initial=turns('unrelated');
  const h=await fixture(t,()=>reply({turns:[...initial,...turns('x'.repeat(2050))]}),{turns:initial});
  h.get('chat-find').click();
  const query=h.get('chat-find-query'),count=h.get('chat-find-count');
  query.value='x';query.fire('input');
  assert.equal(count.textContent,'No matches');
  await h.get('chat-reload').click();
  assert.equal(count.textContent,'1 / 4096+');
  assert.ok(h.get('chat-history').children[2].classList.contains('chat-match-current'));
  h.get('chat-find-prev').click();
  assert.equal(count.textContent,'4096 / 4096+');
});
