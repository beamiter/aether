import test from 'node:test';
import assert from 'node:assert/strict';
import {installWorkspaceQueue,validateQueueSnapshot} from '../web/workspace-queue.js';
import {registerWorkspaceView} from '../web/workspace-views.js';

const taskId=name=>'jterm:task:v1:'+JSON.stringify(['machine','fixture',name]);
const identity={task:taskId('one'),incarnation:'first',generation:1};
const active={identity,title:'Current',controlled:true,draft_goal:'Selected work'};
const task=(id,title,patch={})=>({id:taskId(id),title,provider:'Codex',directory:'/work/project',available:true,...patch});
const row=(id,status,patch={})=>({
  id:taskId(id),title:id,state:status,status,ready:status==='ready',reason:null,location:'Local',
  waiting:0,dependencies:[],...patch,
});
const snapshot=(patch={})=>({
  revision:'7',
  tasks:[task('one','Build'),task('two','Build'),task('three','Beta'),task('four','等待验收',{directory:'/work/crafts'})],
  rows:[
    row('one','ready',{state:'Ready to start explicitly'}),
    row('two','waiting',{state:'Waiting for accepted dependencies',dependencies:[taskId('four')],waiting:1}),
    row('three','review',{state:'Ready to review',reason:'Review the upstream branch'}),
    row('missing','unavailable',{title:'Unavailable task'}),
  ],...patch,
});
const flush=()=>new Promise(setImmediate);

async function fixture({selected=null,data=snapshot(),call,open}={}){
  const elements=new Map(),requests=[],opened=[],launches=[];
  let owner=selected;
  const document={
    activeElement:null,
    getElementById(id){
      if(!elements.has(id))elements.set(id,new Element(id));
      return elements.get(id);
    },
    createElement(tag){return new Element('',tag);},
    dispatchEvent(event){
      assert.equal(event.type,'aether-open-tool');
      assert.equal(event.detail,'workspace-native');
      document.getElementById('terminal-tools').dataset.center=event.detail;
      document.getElementById('center-heading').focus();
    },
  };
  class Element {
    constructor(id,tag=''){
      Object.assign(this,{id,tag,children:[],dataset:{},attrs:{},listeners:{},hidden:false,disabled:false,
        checked:false,selected:false,value:'',content:''});
    }
    get textContent(){return this.content+this.children.map(child=>child.textContent).join('');}
    set textContent(value){this.content=value;this.children=[];}
    get selectedOptions(){return this.children.filter(option=>option.selected);}
    setAttribute(key,value){this.attrs[key]=String(value);}
    getAttribute(key){return this.attrs[key]??null;}
    removeAttribute(key){delete this.attrs[key];}
    append(...children){this.children.push(...children);}
    replaceChildren(...children){this.children=children;}
    focus(){if(!this.disabled)document.activeElement=this;}
    addEventListener(name,fn){this.listeners[name]=fn;}
    fire(name,event={}){return this.listeners[name]?.(event);}
    click(){if(!this.disabled)return this.fire('click');}
    input(value,event){this.value=value;this.fire('input',event);}
    key(key,extra={}){
      const event={key,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...extra};
      this.fire('keydown',event);
      return event.defaultPrevented;
    }
  }
  const get=id=>document.getElementById('queue-'+id);
  const items=()=>get('entries').children;
  const visible=()=>items().filter(entry=>!entry.hidden).map(entry=>entry.dataset.task);
  const state=status=>get('filters').children.find(button=>button.dataset.state===status);
  const source=()=>owner;
  const controller=installWorkspaceQueue(document,{
    source,
    async invoke(command,{request,choice}){
      assert.equal(command,'workspace_queue');
      requests.push(choice);
      const value=call?await call(choice,requests.length):data;
      return {request,value};
    },
    async launch(...args){launches.push(args);},
  });
  const choose=task=>{owner=task;controller.controls();};
  registerWorkspaceView(document,'Task',{
    current:()=>owner?.identity.task,
    open(id){
      opened.push(id);
      if(open)return open(id,choose);
      choose({...active,identity:{...identity,task:id}});
    },
  });
  const root=document.getElementById('workspace-queue');
  root.open=true;
  root.fire('toggle');
  await flush();
  return {get,items,visible,state,choose,setSource:task=>{owner=task;},document,controller,requests,opened,launches,
    query:get('query'),options:()=>get('dependencies').children,selectedIds:()=>get('dependencies').selectedOptions.map(opt=>opt.value)};
}

test('queue receipts bind readiness, identities, counters and bounded dependency records',()=>{
  const base=snapshot();
  assert.equal(validateQueueSnapshot(base),base);
  for(const bad of [
    {...base,revision:'18446744073709551616'},
    {...base,rows:[...base.rows,base.rows[0]]},
    {...base,tasks:[...base.tasks,base.tasks[0]]},
    {...base,rows:[row('a','accepted',{ready:true})]},
    {...base,rows:[row('a','ready',{dependencies:[taskId('a')]})]},
    {...base,rows:[row('a','unknown')]},
    {...base,rows:[row('a','waiting',{waiting:2,dependencies:[taskId('b')]})]},
    {...base,rows:[row('a','waiting',{waiting:2,dependencies:[taskId('b'),taskId('b')]})]},
    {...base,rows:[row('a','blocked',{dependencies:Array.from({length:33},(_,i)=>taskId(i))})]},
    {...base,tasks:[task('a','A',{directory:'x'.repeat(513)})]},
    {...base,rows:Array(257).fill(base.rows[0])},
    {...base,tasks:Array(4097).fill(base.tasks[0])},
  ])assert.throws(()=>validateQueueSnapshot(bad),/Invalid shared/);
});

test('queue counts and search share one snapshot and never reveal identifiers',async()=>{
  const h=await fixture();
  assert.equal(h.get('count').textContent,'4 of 4 queued tasks');
  assert.equal(h.state('review').textContent,'Review · 1');
  assert.equal(h.state('blocked').hidden,true);
  assert.match(h.items()[1].textContent,/1 awaiting acceptance/);
  assert.notEqual(h.items()[0].children[0].children[0].textContent,h.items()[1].children[0].children[0].textContent);
  h.query.input('ＢＵＩＬＤ   codex');
  assert.deepEqual(h.visible(),[taskId('one'),taskId('two')]);
  assert.equal(h.state('all').textContent,'All · 2');
  h.state('waiting').click();
  assert.deepEqual(h.visible(),[taskId('two')]);
  assert.equal(h.state('waiting').getAttribute('aria-pressed'),'true');
  h.query.input('等待验收');
  assert.deepEqual(h.visible(),[taskId('two')]);
  h.query.input('jterm:task:v1:');
  assert.deepEqual(h.visible(),[]);
  assert.match(h.get('empty').textContent,/No tasks match/);
  h.get('clear').click();
  assert.equal(h.document.activeElement,h.query);
  assert.equal(h.visible().length,4);
  h.query.input('upstream project');
  assert.deepEqual(h.visible(),[taskId('three')]);
  assert(h.query.key('Escape'));
  assert.equal(h.requests.length,1);
});

test('Enter opens only a matching native view, respecting IME, key repeats, foreground ownership and focus',async()=>{
  const h=await fixture();
  h.query.fire('compositionstart');
  h.query.input('等待验收');
  assert.equal(h.query.key('Enter'),false);
  assert.equal(h.visible().length,4);
  h.query.fire('compositionend');
  assert.deepEqual(h.visible(),[taskId('two')]);
  for(const event of [{ctrlKey:true},{metaKey:true},{altKey:true},{shiftKey:true},{keyCode:229},{isComposing:true},{repeat:true}]){
    h.query.key('Enter',event);
  }
  assert.equal(h.opened.length,0);
  h.query.key('ArrowDown');
  assert.equal(h.document.activeElement,h.items()[1].children[0]);
  assert(h.query.key('Enter'));
  await flush();
  assert.deepEqual(h.opened,[taskId('two')]);
  assert.equal(h.document.activeElement.id,'native-task-title');
  h.query.input('Beta');
  h.query.key('Enter');
  assert.match(h.get('status').textContent,/Detach the current/);
  assert.equal(h.opened.length,1);
  h.query.input('unavailable');
  h.query.key('Enter');
  assert.match(h.get('status').textContent,/No matching task controls/);
  assert.equal(h.opened.length,1);
  assert.deepEqual(h.launches,[]);
});

test('task arrows and Ctrl+N/P cycle available results and open the focused identity only',async()=>{
  const h=await fixture();
  const [first,second]=h.items().map(item=>item.children[0]);
  h.query.input('Build');
  assert(h.query.key('ArrowUp'));
  assert.equal(h.document.activeElement,second);
  assert(second.key('n',{ctrlKey:true}));
  assert.equal(h.document.activeElement,first);
  assert(first.key('P',{ctrlKey:true}));
  assert.equal(h.document.activeElement,second);
  assert(second.key('ArrowDown',{repeat:true}));
  assert.equal(h.document.activeElement,first);
  first.key('ArrowDown');
  for(const event of [{repeat:true},{ctrlKey:true},{metaKey:true},{shiftKey:true},{altKey:true},
    {keyCode:229},{isComposing:true},{getModifierState:key=>key==='AltGraph'}]){
    assert(second.key('Enter',event),'prevent native button activation');
  }
  assert.deepEqual(h.opened,[]);
  assert(second.key('Enter'));
  await flush();
  assert.deepEqual(h.opened,[taskId('two')]);
  assert.equal(h.document.activeElement.id,'native-task-title');
  assert.deepEqual(h.requests,[{operation:'read'}]);
  assert.deepEqual(h.launches,[]);
});

test('task edge keys preserve editing, and Escape returns to the query before clearing it',async()=>{
  const h=await fixture({selected:active});
  const [first,,third]=h.items().map(item=>item.children[0]);
  h.query.input('Ready');
  h.query.focus();
  for(const key of ['Home','End','p','n'])assert.equal(h.query.key(key),false);
  for(const extra of [{altKey:true},{shiftKey:true},{metaKey:true},{isComposing:true},{keyCode:229}]){
    assert.equal(h.query.key('n',{ctrlKey:true,...extra}),false);
  }
  assert.equal(h.document.activeElement,h.query);
  h.query.key('End',{ctrlKey:true});
  assert.equal(h.document.activeElement,third);
  assert.equal(first.getAttribute('aria-current'),'true');
  assert.equal(third.getAttribute('aria-current'),null);
  third.key('Home');
  assert.equal(h.document.activeElement,first);
  first.key('End');
  assert.equal(h.document.activeElement,third);
  assert(third.key('Escape'));
  assert.equal(h.document.activeElement,h.query);
  h.query.key('Escape',{repeat:true});
  assert.equal(h.query.value,'Ready');
  h.query.key('Home',{ctrlKey:true});
  assert.equal(h.document.activeElement,first);
  first.key('Escape');
  h.query.key('Escape');
  assert.equal(h.query.value,'');
  assert.deepEqual(h.opened,[]);
  assert.deepEqual(h.launches,[]);
  assert.deepEqual(h.requests,[{operation:'read'}]);
});

test('queue pages measure wrapped rows and unavailable gaps and advance past oversized entries',async()=>{
  const ids=['one','two','three','four','five','six','seven'];
  const h=await fixture({data:snapshot({
    tasks:ids.map(id=>task(id,id,{available:id!=='two'})),rows:ids.map(id=>row(id,'ready')),
  })});
  const buttons=h.items().map(item=>item.children[0]),list=h.get('entries');
  list.clientHeight=160;
  buttons.forEach((button,i)=>{
    button.offsetTop=[0,40,130,177,580,630,680][i];
    button.offsetHeight=i===3?398:35;
    button.scrollIntoView=options=>{button.alignment=options.block;};
  });
  h.query.key('PageDown');
  assert.equal(h.document.activeElement,buttons[2]);
  buttons[2].key('PageUp');
  assert.equal(h.document.activeElement,buttons[0]);
  list.clientHeight=190;
  buttons[0].key('PageDown');
  assert.equal(h.document.activeElement,buttons[3]);
  assert.equal(buttons[3].alignment,'start');
  buttons[3].key('PageDown');
  assert.equal(h.document.activeElement,buttons[4]);
  buttons[4].key('PageDown');
  assert.equal(h.document.activeElement,buttons[6]);
  assert.equal(buttons[6].alignment,'nearest');
  buttons[6].key('PageDown');
  assert.equal(h.document.activeElement,buttons[6]);
  buttons[6].key('ArrowDown');
  assert.equal(h.document.activeElement,buttons[0]);
  buttons[0].key('ArrowDown');
  assert.equal(h.document.activeElement,buttons[2]);
  assert.deepEqual(h.opened,[]);
});

test('navigation cannot open retired, hidden or pending rows or operate through native activity',async()=>{
  let respond;
  const h=await fixture({call:(_,attempt)=>attempt===1?snapshot():new Promise(resolve=>{respond=resolve;})});
  const previous=h.items()[0].children[0];
  h.query.focus();
  const pending=h.get('refresh').click();
  h.query.key('End',{ctrlKey:true});
  previous.key('Enter');
  assert.equal(h.document.activeElement,h.query);
  respond(snapshot({revision:'8',rows:snapshot().rows.reverse()}));
  await pending;
  previous.key('ArrowDown');
  previous.key('Enter');
  previous.fire('click');
  assert.equal(h.document.activeElement,h.query);
  const hidden=h.items().at(-1).children[0];
  h.query.input('Beta');
  hidden.key('Enter');
  hidden.key('ArrowUp');
  h.controller.controls(true);
  h.query.key('p',{ctrlKey:true});
  h.query.key('Enter');
  assert.equal(h.document.activeElement,h.query);
  assert.deepEqual(h.opened,[]);
  h.controller.controls(false);
  h.query.key('n',{ctrlKey:true});
  assert.equal(h.document.activeElement,h.items()[1].children[0]);
  assert.deepEqual(h.requests,[{operation:'read'},{operation:'read'}]);
});

test('a queue refresh and a status change ignore preedit until the search commits',async()=>{
  const h=await fixture();
  h.query.input('Build');
  h.query.fire('compositionstart');
  h.query.input('Beta',{isComposing:true});
  await h.get('refresh').click();
  assert.deepEqual(h.visible(),[taskId('one'),taskId('two')]);
  h.state('waiting').click();
  assert.deepEqual(h.visible(),[taskId('two')]);
  assert.equal(h.query.key('PageDown'),false);
  h.state('all').click();
  h.query.fire('compositionend',{data:'Beta'});
  assert.deepEqual(h.visible(),[taskId('three')]);
  const list=h.get('entries');
  list.scrollTop=70;
  h.query.input('Beta');
  assert.equal(list.scrollTop,70);
  h.query.value='Build';
  h.query.key('Enter');
  h.items()[2].children[0].click();
  assert.deepEqual(h.opened,[]);
  h.query.fire('input');
  h.query.key('Enter');
  assert.deepEqual(h.opened,[taskId('one')]);
  assert.deepEqual(h.requests,[{operation:'read'},{operation:'read'}]);
});

test('a late native opening cannot take focus back from a new destination',async()=>{
  let finish;
  const h=await fixture({open:(id,choose)=>new Promise(resolve=>{finish=()=>{choose(active);resolve();};})});
  h.query.key('Enter');
  h.document.getElementById('terminal-tools').dataset.center='workspace-queue';
  h.query.focus();
  finish();
  await flush();
  assert.equal(h.document.activeElement,h.query);
  assert.equal(h.items()[0].children[0].getAttribute('aria-current'),'true');
});

test('filtering out the current task suspends editing and never preserves stale launch consent',async()=>{
  const h=await fixture({selected:active});
  const confirm=h.get('confirm'),launch=h.get('launch');
  assert.equal(confirm.disabled,false);
  confirm.checked=true;confirm.fire('change');
  assert.equal(launch.disabled,false);
  h.state('waiting').click();
  assert.equal(h.get('current').hidden,false);
  assert.equal(h.get('selected').hidden,true);
  assert.equal(confirm.checked,false);
  assert.equal(launch.disabled,true);
  h.get('current').click();
  assert.equal(h.document.activeElement,h.items()[0].children[0]);
  assert.equal(h.get('selected').hidden,false);
  assert.equal(h.get('current').hidden,true);
  assert.equal(launch.disabled,true);
  confirm.checked=true;confirm.fire('change');
  h.choose({...active,identity:{...identity,generation:2}});
  assert.equal(confirm.checked,false);
  assert.equal(launch.disabled,true);
  assert.equal(h.launches.length,0);
});

test('dependency filtering keeps selected choices, preserves edits on conflicts and saves only the current revision',async()=>{
  const h=await fixture({selected:active,call:(choice,attempt)=>{
    if(attempt===1)return snapshot();
    if(attempt===2)throw new Error('Queue changed in another view.');
    if(attempt===3)return snapshot({revision:'8'});
    return snapshot({revision:'9',rows:[row('one','waiting',{dependencies:choice.dependencies,waiting:1})]});
  }});
  const deps=h.get('dependencies'),filter=h.get('dependency-query');
  assert.equal(h.options().length,3);
  assert.equal(h.options().some(opt=>opt.value===identity.task),false);
  h.options()[0].selected=true;deps.fire('change');
  filter.input('crafts');
  assert.deepEqual(h.options().map(opt=>opt.value),[taskId('two'),taskId('four')]);
  assert.match(h.get('plan-note').textContent,/Unsaved/);
  await h.get('save').click();
  assert.equal(h.get('save').disabled,true);
  assert.equal(h.get('remove').disabled,true);
  assert.equal(h.get('confirm').disabled,true);
  assert.match(h.get('status').textContent,/changed in another view/);
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  await h.get('refresh').click();
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  assert.equal(h.get('save').disabled,false);
  await h.get('save').click();
  assert.deepEqual(h.requests.at(-1),{operation:'save',source:identity,revision:'8',dependencies:[taskId('two')]});
  assert.equal(h.get('save').disabled,true);
  assert.match(h.get('status').textContent,/Queue plan saved/);
  assert.equal(h.get('confirm').disabled,true);
  assert.equal(h.launches.length,0);
});

test('a new or empty task queue offers an explicit plan and restricts over-limit dependency lists',async()=>{
  const tasks=Array.from({length:35},(_,i)=>task(String(i),'Task '+i));
  const h=await fixture({selected:active,data:snapshot({rows:[],tasks})});
  assert.match(h.get('empty').textContent,/queue is empty/);
  assert.equal(h.get('save').disabled,false);
  assert.equal(h.get('remove').disabled,true);
  for(const option of h.options())option.selected=true;
  h.get('dependencies').fire('change');
  assert.equal(h.get('save').disabled,true);
  assert.match(h.get('plan-note').textContent,/at most 32/);
  assert.equal(h.get('confirm').disabled,true);
});

test('launch still requires explicit confirmation, exact identity and a verified ready revision',async()=>{
  const h=await fixture({selected:active});
  const confirm=h.get('confirm'),launch=h.get('launch');
  await launch.click();
  assert.equal(h.launches.length,0);
  confirm.checked=true;confirm.fire('change');
  await launch.click();
  assert.deepEqual(h.launches,[[identity,'7']]);
  assert.equal(confirm.checked,false);
  assert.equal(launch.disabled,true);
  h.controller.controls(true);
  assert.equal(confirm.disabled,true);
  assert.equal(h.get('save').disabled,true);
});

test('returning from task controls rereads readiness without swapping ambiguous titles or losing edited dependencies',async()=>{
  const h=await fixture({selected:active,call:(_,attempt)=>attempt===1?snapshot():snapshot({
    revision:'8',tasks:snapshot().tasks.reverse(),rows:[
      row('two','accepted'),row('one','blocked',{reason:'Another execution owns this worktree'}),
    ],
  })});
  const center=h.document.getElementById('terminal-tools');
  const label=h.items()[0].children[0].children[0].textContent;
  h.get('confirm').checked=true;h.get('confirm').fire('change');
  center.dataset.center='workspace-native';
  center.fire('aether-center-change');
  assert.equal(h.get('confirm').checked,false);
  h.options()[0].selected=true;h.get('dependencies').fire('change');
  center.dataset.center='workspace-queue';
  center.fire('aether-center-change');
  await flush();
  assert.equal(h.requests.length,2);
  assert.equal(h.items()[1].children[0].children[0].textContent,label);
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  assert.match(h.items()[1].textContent,/owns this worktree/);
  assert.equal(h.get('confirm').disabled,true);
  assert.equal(h.get('save').disabled,false);
});

test('wrong save results and older refreshes cannot replace the last confirmed queue',async()=>{
  const h=await fixture({selected:active,call:(_,attempt)=>snapshot({revision:['7','8','6'][attempt-1]})});
  h.options()[0].selected=true;
  h.get('dependencies').fire('change');
  await h.get('save').click();
  assert.match(h.get('status').textContent,/not confirmed/);
  await h.get('refresh').click();
  assert.match(h.get('status').textContent,/Stale/);
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  assert.equal(h.get('launch').disabled,true);
  assert.equal(h.get('remove').disabled,true);
});

test('returning during a read coalesces refreshes and keeps stale readiness locked until the newest plan arrives',async()=>{
  const replies=[];
  const h=await fixture({selected:active,call:(_,attempt)=>attempt===1?snapshot():
    new Promise(resolve=>replies.push(resolve))});
  const center=h.document.getElementById('terminal-tools');
  const show=id=>{center.dataset.center=id;center.fire('aether-center-change');};
  h.options()[0].selected=true;
  h.get('dependencies').fire('change');
  const refreshing=h.get('refresh').click();
  for(let i=0;i<2;i++){
    show('workspace-native');
    show('workspace-queue');
  }
  assert.equal(h.requests.length,2,'the previous native read must retire first');
  replies.shift()(snapshot({revision:'8'}));
  await flush();
  assert.equal(h.requests.length,3);
  assert.equal(h.get('entries').getAttribute('aria-busy'),'true');
  for(const id of ['confirm','launch','save','reset','remove','dependencies'])assert.equal(h.get(id).disabled,true,id);
  replies.shift()(snapshot({revision:'9',rows:[row('one','waiting',{dependencies:[taskId('four')],waiting:1})]}));
  await refreshing;
  assert.deepEqual(h.selectedIds(),[taskId('two'),taskId('four')]);
  assert.equal(h.get('entries').getAttribute('aria-busy'),'false');
  h.get('reset').click();
  assert.deepEqual(h.selectedIds(),[taskId('four')]);
  assert.equal(h.get('confirm').disabled,true);
  assert.equal(h.get('launch').disabled,true);
  assert.deepEqual(h.requests.map(choice=>choice.operation),['read','read','read']);
  assert.deepEqual(h.launches,[]);
});

test('leaving the queue before a queued refresh cancels the extra read and never replays a save',async()=>{
  let reply;
  const h=await fixture({selected:active,call:(_,attempt)=>attempt===1?snapshot():
    new Promise(resolve=>{reply=resolve;})});
  const center=h.document.getElementById('terminal-tools');
  h.options()[0].selected=true;
  h.get('dependencies').fire('change');
  const pending=h.get('save').click();
  for(const id of ['workspace-native','workspace-queue','workspace-native']){
    center.dataset.center=id;
    center.fire('aether-center-change');
  }
  reply(snapshot({revision:'8',rows:[row('one','ready',{dependencies:[taskId('two')]})]}));
  await flush();
  assert.deepEqual(h.requests.map(choice=>choice.operation),['read','save']);
  await pending;
  assert.equal(h.get('confirm').checked,false);
  assert.deepEqual(h.launches,[]);
});

test('removing a plan requires the exact confirmed task and a receipt without that row',async()=>{
  const h=await fixture({selected:active,call:(_,attempt)=>attempt===1?snapshot():
    snapshot({revision:'8',rows:snapshot().rows.slice(1)})});
  await h.get('remove').click();
  assert.deepEqual(h.requests.at(-1),{operation:'remove',source:identity,revision:'7'});
  assert.match(h.get('status').textContent,/removed from queue/);
  assert.equal(h.get('remove').disabled,true);
  assert.equal(h.get('save').disabled,false);
  assert.equal(h.get('confirm').disabled,true);
  assert.equal(h.visible().includes(identity.task),false);
});

test('plan rows remove and restore individual dependencies without sending edits or renewing launch consent',async()=>{
  const h=await fixture({selected:active,data:snapshot({rows:[
    row('one','ready',{dependencies:[taskId('two')]}),
  ]})});
  const plan=h.get('plan'),filter=h.get('dependency-query'),reset=h.get('reset'),confirm=h.get('confirm');
  const changes=()=>plan.children.map(item=>item.dataset.change);
  const first=()=>plan.children[0].children.at(-1);
  assert.deepEqual(changes(),['saved']);
  assert.equal(reset.disabled,true);
  assert.match(plan.textContent,/Build · Entry 2/);
  assert(!plan.textContent.includes('jterm:task:'));
  confirm.checked=true;confirm.fire('change');
  assert.equal(h.get('launch').disabled,false);
  filter.input('无匹配');
  const original=first();
  original.focus();original.click();
  assert.deepEqual(h.selectedIds(),[]);
  assert.equal(confirm.checked,false);
  assert.equal(confirm.disabled,true);
  assert.equal(h.document.activeElement,first());
  assert.deepEqual(changes(),['removed']);
  assert.equal(first().textContent,'Restore');
  first().click();
  assert.deepEqual(changes(),['saved']);
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  assert.equal(h.get('launch').disabled,true);
  original.click();
  assert.deepEqual(h.selectedIds(),[taskId('two')],'retired control cannot edit a fresh row');
  filter.input('Beta');
  h.options()[1].selected=true;
  h.get('dependencies').fire('change');
  assert.deepEqual(changes(),['saved','added']);
  assert.equal(reset.disabled,false);
  reset.click();
  assert.equal(h.document.activeElement,h.get('dependencies'));
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  assert.equal(filter.value,'Beta');
  assert.equal(h.get('save').disabled,true);
  assert.equal(h.get('launch').disabled,true);
  assert.deepEqual(h.requests,[{operation:'read'}]);
  assert.deepEqual(h.launches,[]);
});

test('refresh reapplies only local changes and reset restores the latest plan including unavailable tasks',async()=>{
  const missing=taskId('gone'),prior=taskId('two'),added=taskId('three'),remote=taskId('four');
  const h=await fixture({selected:active,call:(_,attempt)=>snapshot({revision:String(6+attempt),
    rows:[row('one','waiting',{waiting:1,dependencies:attempt===1?[prior,missing]:[prior,missing,remote]})],
  })});
  for(const option of h.options())option.selected=option.value===added;
  h.get('dependencies').fire('change');
  const plan=h.get('plan');
  const retired=plan.children[0].children.at(-1);
  await h.get('refresh').click();
  assert.deepEqual(h.selectedIds(),[added,remote]);
  assert.deepEqual(plan.children.map(item=>item.dataset.change),['removed','added','saved','removed']);
  assert.match(plan.textContent,/Unavailable task/);
  assert(!plan.textContent.includes(missing));
  retired.click();
  assert.deepEqual(h.selectedIds(),[added,remote]);
  h.get('reset').click();
  assert.deepEqual(h.selectedIds(),[prior,remote,missing]);
  assert.equal(h.get('reset').disabled,true);
  assert.equal(h.get('save').disabled,true);
  assert.equal(h.requests.length,2);
});

test('dependency controls are inert during IME composition and while awaiting a fresh queue receipt',async()=>{
  let reply;
  const h=await fixture({selected:active,call:(_,attempt)=>attempt===1?snapshot():
    new Promise(resolve=>{reply=resolve;})});
  h.options()[0].selected=true;
  h.get('dependencies').fire('change');
  const button=h.get('plan').children[0].children.at(-1),filter=h.get('dependency-query');
  filter.fire('compositionstart');
  filter.input('等待',{isComposing:true});
  for(const node of [button,h.get('reset'),h.get('save'),h.get('remove'),h.get('launch')]){
    assert.equal(node.disabled,true);
    node.fire('click');
  }
  assert.equal(filter.disabled,false);
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  assert.equal(h.requests.length,1);
  filter.fire('compositionend');
  assert.equal(button.disabled,false);
  const pending=h.get('refresh').click();
  button.fire('click');
  h.get('reset').fire('click');
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  reply(snapshot({revision:'8'}));await pending;
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  assert.equal(h.get('launch').disabled,true);
  h.get('plan').children[0].children.at(-1).click();
  assert.equal(h.get('plan').hidden,true);
  assert.deepEqual(h.selectedIds(),[]);
});

test('late source changes cannot redirect editing, removal or explicit launch to a replacement task',async()=>{
  const replacement={...active,identity:{...identity,generation:2}};
  for(const action of ['save','remove','launch']){
    const h=await fixture({selected:active});
    if(action==='save'){
      h.options()[0].selected=true;
      h.get('dependencies').fire('change');
    }else if(action==='launch'){
      h.get('confirm').checked=true;
      h.get('confirm').fire('change');
    }
    assert.equal(h.get(action).disabled,false);
    h.setSource(replacement);
    await h.get(action).click();
    assert.deepEqual(h.requests,[{operation:'read'}]);
    assert.deepEqual(h.launches,[]);
    assert.equal(h.get('confirm').checked,false);
    assert.deepEqual(h.selectedIds(),[]);
  }
});

test('empty GTK composition end cannot open a task or commit a plan before the final text arrives',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=await fixture();
  h.query.fire('compositionstart');
  h.query.fire('compositionend',{data:''});
  h.query.key('Enter');
  h.items()[0].children[0].click();
  assert.deepEqual(h.opened,[]);
  h.query.input('Beta');
  h.query.fire('keyup');
  assert.deepEqual(h.visible(),[taskId('three')]);
  h.query.key('Escape');
  h.choose(active);
  h.options()[0].selected=true;
  h.get('dependencies').fire('change');
  const filter=h.get('dependency-query');
  filter.fire('compositionstart');
  filter.fire('compositionend',{data:''});
  filter.input('等待');
  h.get('save').click();
  assert.deepEqual(h.requests,[{operation:'read'}]);
  t.mock.timers.tick(180);
  assert.deepEqual(h.options().map(option=>option.value),[taskId('two'),taskId('four')]);
  assert.equal(h.get('save').disabled,false);
});

test('leaving the task search cannot end an overlapping dependency composition',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=await fixture({selected:active}),filter=h.get('dependency-query');
  h.get('confirm').checked=true;
  h.get('confirm').fire('change');
  h.query.fire('compositionstart');
  h.query.input('Ready');
  h.query.fire('blur');
  filter.fire('compositionstart');
  filter.input('等待',{isComposing:true});
  t.mock.timers.tick(180);
  assert.deepEqual(h.visible(),[taskId('one'),taskId('three')]);
  assert.equal(h.get('dependencies').disabled,true);
  h.get('launch').click();
  assert.deepEqual(h.launches,[]);
  filter.fire('compositionend',{data:'等待'});
  assert.deepEqual(h.options().map(option=>option.value),[taskId('four')]);
  assert.equal(h.get('dependencies').disabled,false);
  assert.equal(h.get('confirm').checked,false);
  assert.equal(h.get('launch').disabled,true);
});

test('a refresh keeps the committed dependency filter and local edits through pending preedit',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=await fixture({selected:active}),filter=h.get('dependency-query');
  const visible=()=>h.options().map(option=>option.value);
  h.options()[0].selected=true;
  h.get('dependencies').fire('change');
  filter.input('Beta');
  filter.fire('compositionstart');
  filter.input('等待',{isComposing:true});
  filter.fire('compositionend',{data:''});
  await h.get('refresh').click();
  assert.deepEqual(visible(),[taskId('two'),taskId('three')]);
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  assert.equal(h.get('dependencies').disabled,true);
  assert.equal(h.get('save').disabled,true);
  filter.fire('keyup',{key:'Enter'});
  assert.deepEqual(visible(),[taskId('two'),taskId('four')]);
  assert.equal(h.get('dependencies').disabled,false);
  filter.key('Escape');
  await h.get('refresh').click();
  t.mock.timers.tick(180);
  assert.equal(filter.value,'');
  assert.deepEqual(visible(),[taskId('two'),taskId('three'),taskId('four')]);
  assert.deepEqual(h.selectedIds(),[taskId('two')]);
  assert.deepEqual(h.requests.map(request=>request.operation),['read','read','read']);
  assert.deepEqual(h.launches,[]);
});

test('changing the active task retires an unfinished dependency filter and its lock',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const h=await fixture({selected:active}),filter=h.get('dependency-query');
  filter.input('Beta');
  filter.input('等待',{isComposing:true});
  filter.fire('blur');
  assert.equal(h.get('dependencies').disabled,true);
  h.choose({...active,identity:{...identity,task:taskId('three')}});
  t.mock.timers.tick(180);
  assert.equal(filter.value,'');
  assert.equal(h.get('dependencies').disabled,false);
  assert.equal(h.options().length,3);
  filter.input('等待');
  assert.deepEqual(h.options().map(option=>option.value),[taskId('four')]);
  assert.deepEqual(h.requests,[{operation:'read'}]);
});

test('the queue plan stays bounded for a select-all operation and stale edits remain locked after error',async()=>{
  const tasks=Array.from({length:4096},(_,i)=>task(String(i),'Task '+i));
  const h=await fixture({selected:active,call:(_,attempt)=>{
    if(attempt===1)return snapshot({tasks,rows:[]});
    throw Error('Host disconnected.');
  }});
  for(const option of h.options())option.selected=true;
  h.get('dependencies').fire('change');
  const plan=h.get('plan');
  assert.equal(plan.children.length,33);
  assert.match(plan.textContent,/4064 more/);
  assert.equal(h.get('save').disabled,true);
  h.get('reset').click();
  assert.equal(plan.hidden,true);
  assert.deepEqual(h.selectedIds(),[]);
  h.options()[0].selected=true;
  h.get('dependencies').fire('change');
  await h.get('refresh').click();
  const button=plan.children[0].children.at(-1);
  assert.equal(button.disabled,true);
  assert.equal(h.get('reset').disabled,true);
  button.fire('click');
  assert.deepEqual(h.selectedIds(),[taskId('0')]);
});
