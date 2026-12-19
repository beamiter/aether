import test from 'node:test';
import assert from 'node:assert/strict';
import {installCodexIde} from '../web/codex-ide.js';
const settle=()=>new Promise(r=>setImmediate(r));
 class Element {
 constructor(){this.ownerDocument={};this.children=[];this.handlers={};this.attributes={};this.dataset={};this.hidden=false;this.value='';this.disabled=false;this.scrollHeight=500;this.scrollTop=0;this.clientHeight=500;}
 append(...nodes){this.children.push(...nodes);}
 replaceChildren(...nodes){this.children=nodes;}
 addEventListener(name,fn){this.handlers[name]=fn;}
 setAttribute(k,v){this.attributes[k]=v;}
 focus(){this.focused=true;}
 click(){return this.handlers.click?.();}
}
function harness(invoke) {
 const nodes=new Map();const get=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
 get('panel').hidden=true;get('preview').hidden=true;
 const document={hidden:false,querySelector:s=>get(s.replace('#codex-ide-','')),createElement:tag=>Object.assign(new Element(),{tag}),createTextNode:text=>({tag:'#text',textContent:text})};
 const api=installCodexIde(document,invoke);
 return {get,api};
}
function view(extra={}) {
 return {lease:1,snapshot:{revision:1,root:'/work/project',ready:true,running:false,status:'Ready',threads:[],
  entries:[],approval:null,...extra}};
}
test('workspace launch has no free path input and send, interrupt, new thread and approval use current lease',async()=>{
 const calls=[];let latest=view();
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='codex_ide_open')return latest;
  if(name==='codex_ide_action')return latest;
  if(name==='codex_ide_close')return null;
  if(name==='codex_ide_snapshot')return null;
  throw Error(name);
 });
 h.get('open').click();assert.equal(h.get('panel').hidden,false);
 await h.get('choose').click();
 assert.deepEqual(calls[0],['codex_ide_open',{}]);
 h.get('input').value='Inspect files';
 await h.get('form').handlers.submit({preventDefault(){}});
 assert.deepEqual(calls[1],['codex_ide_action',{lease:1,operation:{action:'send',text:'Inspect files'}}]);
 assert.equal(h.get('input').value,'');
 latest=view({revision:2,running:true,approval:{token:9,kind:'command',text:'Execute actual command?'}});
 h.api.render(latest);
 assert.equal(h.get('send').disabled,true);assert.equal(h.get('interrupt').disabled,false);
 assert.equal(h.get('approval').hidden,false);assert.ok(h.get('approval-text').textContent.includes('actual command'));
 h.get('deny').click();await settle();
 assert.deepEqual(calls.at(-1),['codex_ide_action',{lease:1,operation:{action:'decide',token:9,allow:false}}]);
 h.get('interrupt').click();await settle();
 assert.equal(calls.at(-1)[1].operation.action,'interrupt');
 await h.get('close').click();
 assert.deepEqual(calls.at(-1),['codex_ide_close',{lease:1}]);
 assert.equal(h.get('panel').hidden,true);
});
test('tool details default closed, response HTML remains text and file previews require an explicit click',async()=>{
 let reads=0;
 const h=harness(async(name,args)=>{
  if(name==='codex_ide_preview'){reads++;assert.equal(args.path,'/work/project/plot.png');return {mime:'text/plain',text:'<script>safe text</script>',bytes:[]};}
  if(name==='codex_ide_close')return null;
  if(name==='codex_ide_snapshot')return null;
  throw Error(name);
 });
 h.get('open').click();
 h.api.render(view({entries:[
  {id:1,kind:'activity',text:'Read project',details:'cat main.rs',paths:['/work/project/plot.png']},
  {id:2,kind:'assistant',text:'<img src=x onerror=bad>',details:'',paths:[]},
 ]}));
 const rows=h.get('entries').children;
 assert.equal(rows[0].tag,'details');assert.equal(rows[0].open,false);assert.equal(reads,0);
 assert.equal(rows[1].children.find(n=>n.tag==='pre').textContent,'<img src=x onerror=bad>');
 rows[0].children.find(n=>n.tag==='button').click();await settle();
 assert.equal(reads,1);
 assert.equal(h.get('preview-body').children[0].textContent,'<script>safe text</script>');
 await h.get('close').click();
});
test('late workspace selection and preview results cannot revive a closed session',async()=>{
 let resolveOpen,resolvePreview;
 const h=harness((name)=>{
  if(name==='codex_ide_open')return new Promise(r=>resolveOpen=r);
  if(name==='codex_ide_preview')return new Promise(r=>resolvePreview=r);
  return Promise.resolve(null);
 });
 h.get('open').click();const pending=h.get('choose').click();
 await h.get('close').click();resolveOpen(view());await pending;
 assert.equal(h.get('panel').hidden,true);assert.equal(h.get('entries').children.length,0);
 h.get('open').click();h.api.render(view({entries:[{id:1,kind:'assistant',text:'![chart](/work/project/plot.png)',details:'',paths:[]}]}));
 h.get('entries').children[0].children.find(n=>n.tag==='button').click();
 await h.get('close').click();
 resolvePreview({mime:'text/plain',text:'stale file',bytes:[]});await settle();
 assert.equal(h.get('preview').hidden,true);assert.equal(h.get('preview-body').children.length,0);
});
test('failed send preserves user text and stale snapshot cannot replace newer conversation',async()=>{
 const h=harness(async(name)=>{
  if(name==='codex_ide_action')throw Error('offline');
  return null;
 });
 h.get('open').click();h.api.render(view({revision:5,status:'Latest'}));
 h.api.render(view({revision:4,status:'Stale'}));
 assert.equal(h.get('status').textContent,'Latest');
 h.get('input').value='Keep my draft';
 await h.get('form').handlers.submit({preventDefault(){}});
 assert.equal(h.get('input').value,'Keep my draft');assert.equal(h.get('status').textContent,'offline');
 await h.get('close').click();
});
test('closing a session blocks reopening until native shutdown has been admitted',async()=>{
 let finishClose;
 const h=harness(name=>name==='codex_ide_close'?new Promise(r=>finishClose=r):Promise.resolve(null));
 h.get('open').click();h.api.render(view());
 const closing=h.get('close').click();
 h.get('open').click();assert.equal(h.get('choose').disabled,true);
 finishClose(null);await closing;
 assert.equal(h.get('choose').disabled,false);
});
test('streaming updates reuse DOM nodes in place and close clears stale workspace metadata',async()=>{
 const calls=[];
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='codex_ide_close')return null;
  if(name==='codex_ide_action')return view({revision:4,has_more_turns:false});
  return null;
 });
 h.get('open').click();
 h.api.render(view({revision:1,root:'/work/project',token_summary:'上下文 12.0k / 200.0k (6%)',active_plan:'✓ Step 1',has_more_turns:true,
  entries:[{id:10,kind:'user',text:'Hi',details:'',paths:[]},{id:11,kind:'assistant',text:'Hel',details:'',paths:[]}]}));
 const firstUserNode=h.get('entries').children[0];
 const firstAssistantNode=h.get('entries').children[1];
 h.api.render(view({revision:2,root:'/work/project',entries:[{id:10,kind:'user',text:'Hi',details:'',paths:[]},{id:11,kind:'assistant',text:'Hello world',details:'',paths:[]}]}));
 assert.equal(h.get('entries').children[0],firstUserNode);
 assert.equal(h.get('entries').children[1],firstAssistantNode);
 assert.equal(firstAssistantNode.children.find(n=>n.tag==='pre').textContent,'Hello world');
 await h.get('older').click();
 assert.deepEqual(calls[0],['codex_ide_action',{lease:1,operation:{action:'older'}}]);
 await h.get('close').click();
 assert.equal(h.get('root').textContent,'No workspace selected');
 assert.equal(h.get('threads').children.length,0);
 assert.equal(h.get('meta').hidden,true);
 assert.equal(h.get('plan').hidden,true);
});
test('markdown replies render code cards, model/effort configure and thread filter/archive work',async()=>{
 const calls=[];
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='codex_ide_action')return view({revision:5,thread_id:'t2',threads:[{id:'t2',title:'Beta'}],models:[{id:'gpt-5.4',label:'GPT-5.4',efforts:['low','high'],default_effort:'high'}],selected_model:'gpt-5.4',selected_effort:'low'});
  return null;
 });
 h.get('open').click();
 h.api.render(view({
  revision:1,
  thread_id:'t1',
  threads:[{id:'t1',title:'Alpha bug'},{id:'t2',title:'Beta feature'}],
  models:[{id:'gpt-5.4',label:'GPT-5.4',efforts:['low','high'],default_effort:'high'}],
  selected_model:'gpt-5.4',
  selected_effort:'high',
  reasoning_summary:'Checking parser',
  entries:[{id:20,kind:'assistant',text:'## Summary\n\n```rust\nfn main() {}\n```',details:'',paths:[]}],
 }));
 assert.equal(h.get('reasoning').hidden,false);
 assert.ok(h.get('reasoning').textContent.includes('Checking parser'));
 const article=h.get('entries').children[0];
 const md=article.children.find(n=>n.tag==='div'&&n.children.some(c=>c.className==='codex-ide-markdown'));
 assert.ok(md,'expected markdown container');
 h.get('thread-filter').value='beta';
 h.get('thread-filter').handlers.input();
 assert.equal(h.get('threads').children.length,2);
 h.get('effort').value='low';
 await h.get('effort').handlers.change();
 assert.deepEqual(calls[0],['codex_ide_action',{lease:1,operation:{action:'configure',model:'gpt-5.4',effort:'low'}}]);
 await h.get('archive').click();
 assert.deepEqual(calls[1],['codex_ide_action',{lease:1,operation:{action:'archive',thread:'t2'}}]);
 await h.get('close').click();
});
