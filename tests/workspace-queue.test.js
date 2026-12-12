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
  return {get,items,visible,state,choose,document,controller,requests,opened,launches,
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
  assert.deepEqual(h.options().filter(opt=>!opt.hidden).map(opt=>opt.value),[taskId('two'),taskId('four')]);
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
