import test from 'node:test';
import assert from 'node:assert/strict';
import {installCodexIde} from '../web/codex-ide.js';
import {changeHeaderOffset, entryReferences, projectReference} from '../web/codex-ide-files.js';
const settle=()=>new Promise(r=>setImmediate(r));
// The panel polls every 100 ms. Drive that clock explicitly so a slow frame
// cannot slip a poll between a user action and its receipt assertion.
test.beforeEach(t=>t.mock.timers.enable({apis:['setTimeout']}));
class Element {
 constructor(){this.ownerDocument={};this.children=[];this.handlers={};this.attributes={};this.dataset={};this.hidden=false;this.value='';this.disabled=false;this.scrollHeight=500;this.scrollTop=0;this.clientHeight=500;}
 append(...nodes){this.children.push(...nodes);}
 replaceChildren(...nodes){this.children=nodes;}
 removeChild(child){this.children.splice(this.children.indexOf(child),1);}
 insertBefore(node,child){
  if(this.children.includes(node))this.removeChild(node);
  this.children.splice(this.children.indexOf(child),0,node);
 }
 addEventListener(name,fn){this.handlers[name]=fn;}
 setAttribute(k,v){this.attributes[k]=v;}
 getAttribute(k){return this.attributes[k]??null;}
 focus(){this.focused=true;}
 setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;}
 select(){this.selected=true;}
 showModal(){this.open=true;}
 close(){this.open=false;}
 get textContent(){return this.children.length ? this.children.map(n=>n.textContent??n).join('') : this.text??'';}
 set textContent(value){this.text=value;this.children=[];}
 querySelectorAll(selector){
  const matches=selector.split(', ');
  return this.children.flatMap(n=>matches.includes(n.tag)||matches.includes('.'+n.className)?[n]:n.querySelectorAll?.(selector)??[]);
 }
 click(){return this.handlers.click?.();}
}
function harness(invoke,defaultView) {
 const nodes=new Map();const get=id=>{if(!nodes.has(id))nodes.set(id,new Element());return nodes.get(id);};
 get('panel').hidden=true;get('preview').hidden=true;
 const document={hidden:false,defaultView,querySelector:s=>get(s.replace('#codex-ide-','')),createElement:tag=>Object.assign(new Element(),{tag}),createTextNode:text=>({tag:'#text',textContent:text})};
 document.handlers={};
 document.addEventListener=(name,fn)=>{document.handlers[name]=fn;};
 const api=installCodexIde(document,invoke);
 return {get,api,document};
}
test('show command reveals the chooser and preserves an active draft on repeated activation',async()=>{
 const calls=[];
 const {api,get}=harness(async name=>{calls.push(name);return view();});
 api.show();
 assert.equal(get('panel').hidden,false);
 assert.equal(get('choose').focused,true);
 assert.deepEqual(calls,[]);
 await get('choose').click();
 get('input').value='Do not send';
 get('input').handlers.input();
 api.show();
 assert.equal(get('panel').hidden,false);
 get('open').click();
 assert.equal(get('panel').hidden,true);
 api.show();
 assert.equal(get('panel').hidden,false);
 assert.equal(get('input').value,'Do not send');
 assert.equal(get('input').focused,true);
 assert.deepEqual(calls,['codex_ide_open']);
});

function view(extra={}) {
 return {lease:1,snapshot:{revision:1,root:'/work/project',ready:true,running:false,status:'Ready',threads:[],
  entries:[],approval:null,...extra}};
}
test('workspace launch has no free path input and send, interrupt, new thread and approval use current lease',async t=>{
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
 latest=view({revision:2,running:true,entries:[{id:1,kind:'user',text:'Inspect files'}],approval:{token:9,kind:'command',text:'Execute actual command?'}});
 h.api.render(latest);
 assert.equal(h.get('send').disabled,true);assert.equal(h.get('interrupt').disabled,false);
 assert.equal(h.get('approval').hidden,false);assert.ok(h.get('approval-text').textContent.includes('actual command'));
 h.get('deny').click();await settle();
 assert.deepEqual(calls.at(-1),['codex_ide_action',{lease:1,operation:{action:'decide',token:9,allow:false}}]);
 h.get('interrupt').click();await settle();
 assert.equal(calls.at(-1)[1].operation.action,'interrupt');
 t.mock.timers.tick(100);await settle();
 assert.deepEqual(calls.at(-1),['codex_ide_snapshot',{lease:1,revision:2}]);
 await h.get('close').click();
 t.mock.timers.tick(1000);await settle();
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
test('project authorization restores the editable composer only while the chooser still owns focus',async()=>{
 for(const scenario of ['body','chooser','connecting','other','already moved','removed','hide','background',
                        'hidden document','closed','cancelled','read only','disabled']){
  let resolve,reject;
  const {document,get}=harness(name=>{
   if(name==='codex_ide_open')return new Promise((yes,no)=>{resolve=yes;reject=no;});
   if(name==='codex_ide_close')return null;
   assert.fail(name);
  });
  const input=get('input'),choose=get('choose'),other=get('hide');
  let listener,focused=0;
  document.body=new Element();
  document.hasFocus=()=>scenario!=='background';
  document.addEventListener=(name,fn)=>{if(name==='focusin')listener=fn;};
  document.removeEventListener=(name,fn)=>{if(name==='focusin'&&fn===listener)listener=null;};
  input.focus=()=>{focused++;document.activeElement=input;};
  get('open').click();
  document.activeElement=scenario==='already moved'?other:choose;
  const pending=choose.click();
  assert(choose.disabled);assert.equal(focused,0);
  document.activeElement=scenario==='chooser'?choose:document.body;
  if(scenario==='other')document.activeElement=other;
  if(scenario==='removed')listener({target:other});
  if(scenario==='hide')other.click();
  if(scenario==='hidden document')document.hidden=true;
  if(scenario==='closed')await get('close').click();
  if(scenario==='read only'||scenario==='disabled'){
   const field=scenario==='disabled'?'disabled':'readOnly';
   Object.defineProperty(input,field,{get:()=>true,set(){}});
  }
  if(scenario==='cancelled')reject(Error('Cancelled'));
  else resolve(view({ready:scenario!=='connecting'}));
  await pending;
  assert.equal(focused,['body','chooser','connecting'].includes(scenario)?1:0,scenario);
  assert.equal(listener,null,scenario);
 }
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
 h.get('close').click();assert(h.get('discard').open);await h.get('discard-close').click();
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
test('streaming keeps unchanged header text nodes intact, including approval and context labels',()=>{
 const {get,api}=harness();
 const data={token_summary:'500 tokens',approval:{token:2,kind:'command',text:'Confirm?'},approvals_pending:2};
 api.render(view(data));
 const writes=[];
 for(const id of ['root','status','meta','approval-title']){
  const element=get(id);
  let text=element.textContent;
  Object.defineProperty(element,'textContent',{get:()=>text,set:value=>{writes.push(id);text=value;}});
 }
 api.render(view({...data,revision:2,entries:[message(3,'still working')]}));
 assert.deepEqual(writes,[]);
 api.render(view({...data,revision:3,token_summary:'702 tokens',approvals_pending:1,status:'Waiting'}));
 assert.deepEqual(writes,['status','meta','approval-title']);
 assert.equal(get('meta').textContent,'702 tokens');
 assert.equal(get('approval-title').textContent,'Approval required');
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

const key=(h,value,target=h.get('find'),extra={})=>{
 const event={target,key:value,preventDefault(){this.defaultPrevented=true;},...extra};
 h.get('panel').handlers.keydown(event);
 return !!event.defaultPrevented;
};
const find=(h,value)=>{h.get('find').value=value;h.get('find').handlers.input({});};
const scope=(h,value)=>{h.get('find-scope').value=value;h.get('find-scope').handlers.change();};
const submit=h=>h.get('form').handlers.submit({preventDefault(){}});
const message=(id,text,kind='assistant')=>({id,kind,text,paths:[]});
const readImage=async(h,path)=>{
 h.get('image-open').click();
 h.get('image-path').value=path;
 h.get('image-form').handlers.submit({preventDefault(){}});
 await settle();
 return h.get('preview-body').children[0];
};

test('conversation search counts literal Unicode occurrences and restores scroll and manual activity state',()=>{
 const h=harness(()=>assert.fail('search must stay local'));
 const items=h.get('entries');
 h.api.render(view({threads:[{id:'t',title:'[字]'}],entries:[
  message(1,'🙂[字] and [字]','user'),
  {...message(2,'Run','activity'),details:'Run\n[字] result'},
  {...message(3,'Read','activity'),details:'[字] file'},
 ]}));
 const [first,second,third]=items.children;
 third.open=true;third.handlers.toggle();
 items.scrollHeight=1100;items.scrollTop=137;
 h.get('thread-filter').value='[字]';h.get('thread-filter').handlers.input();
 assert(key(h,'f',h.get('input'),{ctrlKey:true}));
 assert(h.get('find').focused && h.get('find').selected);
 find(h,'[字]');
 assert.equal(h.get('find-status').textContent,'1 / 4');
 assert.equal(first.dataset.findCurrent,'true');
 assert(key(h,'Enter'));assert.equal(h.get('find-status').textContent,'2 / 4');
 assert(key(h,'F3',h.get('input')));assert.equal(second.open,true);
 assert.equal(second.dataset.findCurrent,'true');
 second.handlers.toggle();
 h.get('find-next').click();assert.equal(second.open,false);assert.equal(third.open,true);
 h.get('find-next').click();assert.equal(first.dataset.findCurrent,'true');
 assert(key(h,'Enter',h.get('find'),{shiftKey:true}));assert.equal(h.get('find-status').textContent,'4 / 4');
 h.get('find-prev').click();assert.equal(second.open,true);
 items.scrollTop=811;
 assert(key(h,'Escape'));assert.equal(items.scrollTop,137);
 assert.equal(second.open,false);assert.equal(third.open,true);
 assert.equal(h.get('thread-filter').value,'[字]');
 assert.equal(h.get('find-status').textContent,'');assert(h.get('find-next').disabled);
 assert.equal(second.dataset.findCurrent,undefined);
 find(h,'run');assert.equal(h.get('find-status').textContent,'1 / 1');
 h.get('find-clear').click();assert.equal(second.open,false);
});

test('search preserves current match, scroll and approval across streaming, paging and evictions',async()=>{
 const calls=[];
 const h=harness(async(name,args)=>{calls.push(args.operation);return latest;});
 const first=message(1,'Café','user'),reply=message(2,'CAFÉ café');
 let latest=view({thread_id:'a',entries:[first,reply],has_more_turns:true});
 h.api.render(latest);
 const items=h.get('entries');
 items.scrollHeight=1100;items.scrollTop=220;
 find(h,'café');h.get('find-next').click();
 const current=items.children[1];
 items.scrollTop=600; // At the end, but a search must suspend auto-follow.
 latest=view({thread_id:'a',revision:2,running:true,approval:{token:45,kind:'command',command:'café'},
  entries:[first,message(2,'CAFÉ café café')]});
 h.api.render(latest);
 assert.equal(items.scrollTop,600);
 assert.equal(items.children[1],current);assert.equal(current.dataset.findCurrent,'true');
 assert.equal(h.get('find-status').textContent,'2 / 4');
 assert.equal(h.get('approval').hidden,false);assert.equal(h.get('allow').disabled,false);
 assert.equal(h.get('find').disabled,false);
 assert.deepEqual(calls,[]);
 h.get('deny').click();await settle();assert.deepEqual(calls,[{action:'decide',token:45,allow:false}]);
 items.scrollTop=151;
 const original=items.insertBefore.bind(items);
 items.insertBefore=(...rows)=>{items.scrollHeight+=200;original(...rows);};
 latest=view({thread_id:'a',revision:3,entries:[message(8,'café'),...latest.snapshot.entries]});
 h.api.render(latest);
 assert.equal(items.children[2],current);assert.equal(h.get('find-status').textContent,'3 / 5');
 assert.equal(items.scrollTop,351);
 h.get('find-clear').click();assert.equal(items.scrollTop,420);
 find(h,'missing');assert.equal(h.get('find-status').textContent,'No matches');
 h.api.render(view({thread_id:'a',revision:4,entries:[message(10,'missing')]}));
 assert.equal(h.get('find-status').textContent,'1 / 1');
 h.api.render(view({thread_id:'a',revision:5,entries:[]}));
 assert.equal(h.get('find-status').textContent,'No matches');assert(h.get('find-prev').disabled);
});

test('search uses rendered Markdown across inline styles and syntax tokens, skips UI text and respects IME',()=>{
 const h=harness(()=>assert.fail());
 const field=h.get('find');
 h.api.render(view({entries:[message(1,'## Alpha **beta**\n\n```js\nconst value = 42;\n```\n\n```\nplain text\n```\n\nFinal paragraph')]}));
 find(h,'alpha beta');assert.equal(h.get('find-status').textContent,'1 / 1');
 find(h,'const value');assert.equal(h.get('find-status').textContent,'1 / 1');
 find(h,'final paragraph');assert.equal(h.get('find-status').textContent,'1 / 1');
 field.handlers.compositionstart();find(h,'copy');assert.equal(h.get('find-status').textContent,'1 / 1');
 assert(!key(h,'Escape',field,{keyCode:229}));assert(!key(h,'Enter',field,{isComposing:true}));
 field.handlers.compositionend();assert.equal(h.get('find-status').textContent,'No matches');
 find(h,'plain text');assert.equal(h.get('find-status').textContent,'1 / 1');
});

test('queued resume blocks sending until a new snapshot confirms the thread, then restores only its draft',async()=>{
 const calls=[];
 const all=[{id:'a',title:'Alpha'},{id:'b',title:'Beta'}];
 const snap=(thread_id,revision,root='/work/project')=>view({thread_id,revision,root,threads:all,entries:[message(1,thread_id??'new')]});
 let latest=snap('a',1);
 const h=harness(async(name,args)=>{if(name==='codex_ide_action')calls.push(args.operation);return latest;});
 h.get('open').click();
 h.api.render(latest);h.get('input').value='  first draft 中文  ';find(h,'a');
 const quote=draftButton(h.get('entries').children[0]);
 h.get('threads').value='b';await h.get('threads').handlers.change();
 assert(quote.disabled);quote.click();
 assert(h.get('send').disabled);await submit(h);assert.deepEqual(calls,[{action:'resume',thread:'b'}]);
 h.api.render({...latest,snapshot:{...latest.snapshot,revision:2,ready:false}});
 assert.equal(h.get('input').value,'  first draft 中文  ');
 h.api.render(snap('b',3));
 assert.equal(h.get('input').value,'');assert.equal(h.get('find').value,'');
 assert.equal(h.get('entries').children.length,1);assert(!h.get('send').disabled);
 h.get('input').value='second draft';
 h.api.render(snap('a',4));assert.equal(h.get('input').value,'  first draft 中文  ');
 h.api.render(view({revision:5}));assert.equal(h.get('input').value,'');assert.equal(h.get('entries').children.length,0);
 h.get('input').value='brand new';h.api.render(snap('b',6));assert.equal(h.get('input').value,'second draft');
 h.api.render(snap(null,7));assert.equal(h.get('input').value,'brand new');
 h.api.render(snap('b',8,'/work/other'));assert.equal(h.get('input').value,'');
 h.get('input').value='discard on close';h.get('close').click();await h.get('discard-close').click();
 h.api.render({...snap('b',1,'/work/other'),lease:2});assert.equal(h.get('input').value,'');
});

test('failed queued switch unlocks the original draft and a late send never clears matching text on another thread',async()=>{
 let resolve;
 const h=harness((name,args)=>args.operation.action==='resume'?Promise.resolve(view({thread_id:'a'})):new Promise(r=>resolve=r));
 h.api.render(view({thread_id:'a'}));h.get('input').value='same';
 h.get('threads').value='b';await h.get('threads').handlers.change();
 h.api.render(view({thread_id:'a',revision:2,error:'could not resume'}));
 assert(!h.get('send').disabled);assert.equal(h.get('input').value,'same');
 h.api.render(view({thread_id:'b',revision:3}));h.get('input').value='same';
 const pending=submit(h);
 h.api.render(view({thread_id:'a',revision:4}));resolve(view({thread_id:'b',revision:3}));await pending;
 assert.equal(h.get('input').value,'same');
 h.api.render(view({thread_id:'b',revision:5}));assert.equal(h.get('input').value,'');
});

function previewFile(path,n=1) {
 return {path,mime:'image/png',base64:'mock',digest:n.toString(16).padStart(64,'0')};
}
test('image drafts require an explicit current preview, successful decode, digest and Add click',async()=>{
 const calls=[];
 let file;
 const h=harness(async(name,args)=>{
  calls.push([name,args]);assert.equal(name,'codex_ide_preview');return file;
 });
 h.api.render(view({thread_id:'a',entries:[{...message(1,'Read','activity'),paths:['photo.png']}]}));
 h.get('image-open').click();h.get('image-path').value='image.png';assert.deepEqual(calls,[]);
 h.get('image-cancel').click();
 file=previewFile('photo.png');
 h.get('entries').children[0].children.find(n=>n.tag==='button').click();
 await settle();
 assert.deepEqual(calls,[['codex_ide_preview',{lease:1,path:'photo.png'}]]);
 const first=h.get('preview-body').children[0];
 assert(h.get('image-add').hidden);h.get('image-add').click();assert(h.get('images').hidden);
 h.get('preview-close').click();first.handlers.load();assert(h.get('image-add').hidden);
 file={...previewFile('old.png'),digest:undefined};
 (await readImage(h,'old.png')).handlers.load();assert(h.get('image-add').hidden);
 h.get('image-cancel').click();
 file=previewFile('corrupt.png');(await readImage(h,'corrupt.png')).handlers.error();
 assert(h.get('image-add').hidden);
 h.get('image-cancel').click();
 file=previewFile('photo.png');const target=await readImage(h,'photo.png');
 target.handlers.load();assert(!h.get('image-add').hidden);assert(h.get('images').hidden);
 h.get('image-add').click();h.get('image-add').click();assert.equal(h.get('images').children.length,1);
 const staleRemoval=h.get('images').children[0].children[0];
 h.api.render(view({thread_id:'b',revision:2}));
 target.handlers.load();assert(h.get('image-add').hidden);assert(h.get('images').hidden);
 staleRemoval.click();h.api.render(view({thread_id:'a',revision:3}));
 assert.equal(h.get('images').children.length,1);
 h.get('images').children[0].children[0].click();assert(h.get('images').hidden);
});

test('image sends cap unique previews at eight, keep receipts on rejection and clear after success',async()=>{
 let attempt=0,n=1;
 const sends=[];
 const h=harness(async(name,args)=>{
  if(name==='codex_ide_preview')return previewFile(args.path,n);
  sends.push(args.operation);
  if(++attempt===1)throw Error('An attached image changed.');
  return view({thread_id:'a',revision:2,running:true});
 });
 h.api.render(view({thread_id:'a'}));
 const attach=async path=>{(await readImage(h,path)).handlers.load();h.get('image-add').click();};
 await attach('1.png');
 await attach('copy.png');assert(h.get('image-add').disabled);h.get('image-cancel').click();
 n=2;await attach('1.png');assert(h.get('image-add').disabled);h.get('image-cancel').click();
 for(n=2;n<=9;n++)await attach(n+'.png');
 assert(h.get('image-add').disabled);assert.equal(h.get('images').children.length,8);
 await submit(h);assert.deepEqual(sends,[]);
 h.get('input').value='inspect';await submit(h);
 const expected=Array.from({length:8},(_,i)=>({path:(i+1)+'.png',digest:previewFile('',i+1).digest}));
 assert.deepEqual(sends,[{action:'sendimages',text:'inspect',thread:'a',images:expected}]);
 assert.equal(h.get('input').value,'inspect');assert.equal(h.get('images').children.length,8);
 h.get('images').children[0].children[0].click();await submit(h);
 assert.deepEqual(sends[1].images,expected.slice(1));assert(h.get('images').hidden);
 assert.equal(h.get('input').value,'');
});

test('queued image failures recover the exact draft even when a new thread ID arrives first',async()=>{
 let request;
 const h=harness(async(name,args)=>{
  if(name==='codex_ide_preview')return previewFile('figure.png');
  request=args.operation;return view();
 });
 h.api.render(view());
 (await readImage(h,'figure.png')).handlers.load();h.get('image-add').click();
 h.get('input').value='Explain';await submit(h);
 assert.deepEqual(request,{action:'sendimages',thread:null,text:'Explain',images:[{path:'figure.png',digest:previewFile('').digest}]});
 assert(h.get('images').hidden);
 h.api.render(view({revision:2,running:true,thread_id:'created',entries:[message(0,'Explain','user')]}));
 h.api.render(view({revision:3,thread_id:'created',error:'turn/start failed'}));
 assert.equal(h.get('input').value,'Explain');assert.equal(h.get('images').children.length,1);
 assert(!h.get('send').disabled);
 h.api.render(view({revision:4,thread_id:null}));assert.equal(h.get('input').value,'');assert(h.get('images').hidden);
});

test('send carries the active thread and only unacknowledged user messages return on delayed failures',async()=>{
 const calls=[];
 const h=harness(async(name,args)=>{calls.push(args.operation);return view({revision:1,thread_id:'a'});});
 h.api.render(view({thread_id:'a'}));h.get('input').value='correct target';await submit(h);
 assert.deepEqual(calls[0],{action:'send',thread:'a',text:'correct target'});
 h.api.render(view({revision:2,thread_id:'a',error:'turn failed'}));assert.equal(h.get('input').value,'correct target');
 await submit(h);
 h.api.render(view({revision:3,thread_id:'a',running:true,entries:[message(1,'correct target','user')]}));
 h.api.render(view({revision:4,thread_id:'a',error:'later tool failure'}));assert.equal(h.get('input').value,'');
});

test('closing prompts for a parked draft, Keep editing and Hide preserve it, explicit discard clears it',async()=>{
 let closes=0;
 const h=harness(async name=>{if(name==='codex_ide_close')closes++;return null;});
 const modal=h.get('discard');
 h.get('open').click();h.api.render(view({thread_id:'a'}));h.get('input').value='parked';
 h.api.render(view({thread_id:'b',revision:2}));h.get('close').click();
 assert(modal.open);assert.equal(closes,0);
 h.get('keep').click();h.get('hide').click();assert.equal(closes,0);h.get('open').click();
 h.api.render(view({thread_id:'a',revision:3}));assert.equal(h.get('input').value,'parked');
 h.get('close').click();await h.get('discard-close').click();assert.equal(closes,1);
 h.api.render({...view({thread_id:'a'}),lease:2});assert.equal(h.get('input').value,'');
});

test('interrupting a new thread before its user item appears restores both text and images',async()=>{
 const h=harness(async(name,args)=>name==='codex_ide_preview'?previewFile('plot.PNG'):view());
 h.api.render(view());
 (await readImage(h,'plot.PNG')).handlers.load();h.get('image-add').click();
 h.get('input').value='Describe this graph';await submit(h);
 h.api.render(view({revision:2,running:true,entries:[message(0,'Describe this graph','user')]}));
 h.get('interrupt').click();await settle();
 h.api.render(view({revision:3,running:false,thread_id:null}));
 assert.equal(h.get('input').value,'Describe this graph');
 assert.equal(h.get('images').children.length,1);
 assert(!h.get('send').disabled);
});
test('an incompatible image extension stays preview-only and archive cannot strand an unsent draft',async()=>{
 const h=harness(async(name,args)=>{
  assert.equal(name,'codex_ide_preview');return previewFile(args.path);
 });
 h.api.render(view({thread_id:'t'}));
 (await readImage(h,'picture.bin')).handlers.load();
 assert(h.get('image-add').hidden);h.get('image-cancel').click();
 h.get('input').value='Draft';h.get('archive').click();
 assert.match(h.get('status').textContent,/before archiving/);
 h.get('input').value='';
 (await readImage(h,'photo.webp')).handlers.load();h.get('image-add').click();h.get('archive').click();
 assert.equal(h.get('images').children.length,1);assert(!h.get('preview').hidden);
});

test('approval presses cannot cross requests, repeat into a new decision or block direct accessible activation',async()=>{
 const decisions=[];
 let latest;
 const h=harness(async(name,args)=>{decisions.push(args.operation);return latest;});
 const request=token=>{
  latest=view({revision:token,running:true,approval:{token,kind:'command',command:'inspect '+token}});
  h.api.render(latest);
 };
 const yes=h.get('allow'),no=h.get('deny');
 request(1);yes.handlers.pointerdown({button:0});request(2);yes.handlers.click({detail:1});
 no.handlers.keydown({key:' '});request(3);no.handlers.click({detail:0});
 let blocked=false;
 yes.handlers.keydown({key:'Enter',repeat:true,preventDefault(){blocked=true;}});
 assert(blocked);assert.deepEqual(decisions,[]);
 yes.handlers.pointerdown({button:0});yes.handlers.click({detail:1});await settle();
 request(4);yes.handlers.pointerdown({button:0});yes.handlers.click({detail:2});
 no.handlers.click({detail:0});await settle();
 request(5);yes.handlers.keydown({key:' '});yes.handlers.click({detail:0});await settle();
 assert.deepEqual(decisions,[
  {action:'decide',token:3,allow:true},{action:'decide',token:4,allow:false},{action:'decide',token:5,allow:true},
 ]);
});

test('an expired workspace retires polling and actions but leaves the draft available to copy',async t=>{
 const calls=[];
 const h=harness(async name=>{
  calls.push(name);
  if(name==='codex_ide_snapshot')throw Error('The Codex workspace changed.');
  throw Error(name);
 });
 h.get('open').click();
 h.api.render(view({entries:[message(1,'old reply')]}));
 h.get('input').value='Recover this draft';
 t.mock.timers.tick(100);await settle();
 const quote=draftButton(h.get('entries').children[0]);
 assert(quote.disabled);quote.click();
 assert.equal(h.get('input').value,'Recover this draft');
 assert.equal(h.get('input').readOnly,true);
 assert.equal(h.get('input').disabled,false);
 assert.equal(h.get('send').disabled,true);
 h.get('hide').click();h.get('open').click();
 t.mock.timers.tick(1000);await settle();
 await h.get('form').handlers.submit({preventDefault(){}});
 h.get('close').click();
 assert.equal(h.get('discard').open,true);
 await h.get('discard-close').click();
 assert.deepEqual(calls,['codex_ide_snapshot']);
 assert.equal(h.get('choose').disabled,false);
});

// Give the transcript browser-like clamping and variable row geometry.
function transcriptHarness(invoke=()=>assert.fail('conversation navigation must stay local'),defaultView) {
 const h=harness(invoke,defaultView);
 const items=h.get('entries');
 let scroll=0;
 const height=node=>node.testHeight??(node.textContent.endsWith('long reply')?450:100);
 const total=nodes=>nodes.reduce((sum,node)=>sum+height(node),0);
 items.clientHeight=200;
 Object.defineProperties(items,{
  scrollHeight:{get(){return total(this.children);}},
  scrollTop:{get(){return scroll;},set(value){scroll=Math.max(0,Math.min(value,this.scrollHeight-this.clientHeight));}},
 });
 items.getBoundingClientRect=()=>({top:50});
 for(const operation of ['append','replaceChildren','insertBefore']){
  const original=items[operation].bind(items);
  items[operation]=(...nodes)=>{
   original(...nodes);
   for(const node of nodes)node.getBoundingClientRect=()=>{
    const top=50+total(items.children.slice(0,items.children.indexOf(node)))-items.scrollTop;
    return {top,bottom:top+height(node),height:height(node)};
   };
  };
 }
 const scrollTo=value=>{items.scrollTop=value;items.handlers.scroll();};
 const shortcut=(key,options={})=>{
  const event={target:items,altKey:true,key,...options,preventDefault(){this.defaultPrevented=true;}};
  items.handlers.keydown(event);
  return !!event.defaultPrevented;
 };
 return {...h,items,scrollTo,shortcut};
}

test('find scopes count literal occurrences, keep the current hit and exclude unconfirmed questions',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const entries=[message(1,'[字] [字]','user'),message(2,'[字]'),
  {...message(3,'[字]','assistant'),item_type:'plan'},
  {...message(4,'Read','activity'),details:'Read\n[字]'},
  message(5,'[字]','notice'),message(0,'[字]','user')];
 api.render(view({thread_id:'a',entries}));
 const status=()=>get('find-status').textContent;
 assert.equal(get('find-scope').value,'all');
 find(h,'[字]');assert.equal(status(),'1 / 7');
 get('find-next').click();
 scope(h,'user');assert.equal(status(),'2 / 2');assert(get('find').focused);
 scope(h,'assistant');assert.equal(status(),'1 / 2');
 get('find-next').click();scope(h,'all');assert.equal(status(),'4 / 7');
 scope(h,'activity');assert.equal(status(),'1 / 1');assert(items.children[3].open);
 scope(h,'all');assert.equal(status(),'5 / 7');
 get('find-next').click();get('find-next').click();assert.equal(status(),'7 / 7');
 assert(!items.children[3].open);assert(get('find-go').disabled);
 assert(!key(h,'Enter',get('find'),{altKey:true}));
 get('find-go').click();assert.equal(status(),'7 / 7');
 scope(h,'user');get('find-go').click();
 assert.equal(get('questions').value,'id:1');assert.equal(get('find').value,'');
 scope(h,'activity');assert(!get('find-clear').disabled);
 assert(key(h,'Escape'));assert.equal(get('find-scope').value,'all');
 assert.equal(get('questions').value,'id:1');
 scope(h,'user');find(h,'[字]');
 api.render(view({thread_id:'b',revision:2,entries}));
 assert.equal(status(),'');assert.equal(get('find-scope').value,'all');
 assert(get('find-go').disabled);assert.equal(get('questions').value,'');
});

test('find limits literal matches to a numbered or latest confirmed question across scopes',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const entries=[message(60,'src/a.rs'),message(19,'first #3','user'),message(20,'src/a.rs'),
  message(2,'second #last','user'),message(3,'src/a.rs src/a.rs'),
  {...message(4,'Patch','activity'),item_type:'fileChange',details:'--- src/a.rs\n+字'},
  message(0,'src/a.rs','user')];
 api.render(view({thread_id:'a',entries}));
 const status=()=>get('find-status').textContent;
 get('input').value='keep draft';
 find(h,'#2');assert.equal(status(),'1 / 3');assert.equal(items.children[3].dataset.findCurrent,'true');
 find(h,' #002\t SRC/A.RS ');assert.equal(status(),'1 / 3');
 scope(h,'assistant');assert.equal(status(),'1 / 2');
 scope(h,'changes');assert.equal(status(),'1 / 1');assert(items.children[5].open);
 find(h,'#1 src/a.rs');assert.equal(status(),'No matches');assert(!items.children[5].open);
 scope(h,'all');assert.equal(status(),'1 / 1');assert.equal(items.children[2].dataset.findCurrent,'true');
 for(const query of ['#0','#3','#999999999999999999999','#last src/axrs']) {
  find(h,query);assert.equal(status(),'No matches');
 }
 for(const query of ['##3','##last','#LAST 字']) {
  find(h,query);assert.equal(status(),'1 / 1');
 }
 assert.equal(get('input').value,'keep draft');
});

test('Find steps through inclusive question ranges and resolves the last confirmed turn after paging',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const entries=[message(99,'hit'),message(98,'#2..3 and #3..4th','user'),message(97,'hit'),
  message(42,'two','user'),message(43,'Hit hit'),message(0,'hit','user'),
  message(4,'three','user'),{...message(5,'Patch','activity'),item_type:'fileChange',details:'+hit'},
  message(6,'four','user'),message(7,'hit')];
 const render=revision=>api.render(view({thread_id:'a',revision,entries:entries.slice()}));
 const status=()=>get('find-status').textContent;
 render(1);
 find(h,'#2..3');assert.equal(status(),'1 / 4');assert(items.children[3].dataset.findCurrent);
 find(h,' #02..03\t HIT ');assert.equal(status(),'1 / 3');assert(items.children[4].dataset.findCurrent);
 get('find-prev').click();assert(items.children[7].open);assert.equal(status(),'3 / 3');
 scope(h,'changes');assert.equal(status(),'1 / 1');
 scope(h,'all');assert.equal(status(),'3 / 3');
 for(const query of ['#3..2','#0..3','#2..5','#2..99999999999999999999']) {
  find(h,query);assert.equal(status(),'No matches');
 }
 for(const query of ['##2..3','#3..4th']) {
  find(h,query);assert.equal(status(),'1 / 1');assert(items.children[1].dataset.findCurrent);
 }
 find(h,'#3..LAST hit');assert.equal(status(),'1 / 2');
 entries.push(message(8,'five','user'),message(9,'hit'),message(0,'hit','user'));render(2);
 assert.equal(status(),'1 / 3');
 entries.unshift(message(102,'earlier','user'));render(3);
 assert.equal(status(),'3 / 5');assert(items.children[8].dataset.findCurrent);
 find(h,'#2..3 hit');get('find-go').handlers.pointerdown();
 entries.shift();render(4);get('find-go').handlers.click({detail:1});
 assert.equal(get('find').value,'#2..3 hit');assert(items.children[4].dataset.findCurrent);
});

test('Find highlights the exact occurrence across Markdown blocks, empty rows and wrapped navigation',()=>{
 const h=harness(()=>assert.fail()),{api,get,document}=h;
 let active;
 document.createTreeWalker=block=>{
  const node={text:block.textContent,length:block.textContent.length};
  let done=false;
  return {nextNode(){if(!done){done=true;return node;}}};
 };
 document.createRange=()=>({
  setStart(node,offset){active=[node.text,offset];},
  setEnd(node,offset){assert.equal(node.text,active[0]);active.push(offset);},
  getBoundingClientRect(){return null;},
 });
 api.render(view({entries:[message(1,'hit','user'),message(2,'empty'),message(3,'# HiT\n\n🙂hit hit\n\nlast hit')]}));
 find(h,'#1..last hit');
 assert.deepEqual(active,['hit',0,3]);
 get('find-prev').click();assert.deepEqual(active,['last hit',5,8]);
 get('find-prev').click();assert.deepEqual(active,['🙂hit hit',6,9]);
 get('find-prev').click();assert.deepEqual(active,['🙂hit hit',2,5]);
 get('find-prev').click();assert.deepEqual(active,['HiT',0,3]);
 get('find-next').click();assert.deepEqual(active,['🙂hit hit',2,5]);
});

test('a prepended turn or new prompt cannot retarget a pending numbered search jump',()=>{
 const h=transcriptHarness(),{api,get,items}=h,go=get('find-go');
 const entries=[message(6,'one','user'),message(7,'reply'),message(12,'two','user'),message(13,'reply')];
 const render=revision=>api.render(view({thread_id:'a',revision,entries:entries.slice()}));
 render(1);find(h,'#2 reply');go.handlers.pointerdown({});
 entries.unshift(message(18,'earlier','user'));render(2);go.handlers.click({detail:1});
 assert.equal(get('find').value,'#2 reply');assert.equal(items.children[2].dataset.findCurrent,'true');
 find(h,'#last');scope(h,'assistant');go.handlers.pointerdown({});
 entries.push(message(14,'next','user'),message(15,''));render(3);
 assert.equal(get('find-status').textContent,'No matches');
 entries[6]=message(15,'new reply');render(4);go.handlers.click({detail:1});
 assert.equal(get('find').value,'#last');assert.equal(items.children[6].dataset.findCurrent,'true');
 assert(key(h,'Enter',get('find'),{altKey:true}));
 assert.equal(items.children[6].dataset.contextCurrent,'true');
});

test('Changes finds only recorded patches, tracks revisions and opens the matched diff',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const entries=[message(1,'same.rs'),
  {...message(2,'Build','activity'),item_type:'commandExecution',details:'same.rs'},
  {...message(3,'Patch','activity'),item_type:'fileChange',details:'--- same.rs\n+字'},
  {...message(4,'Patch','activity'),item_type:'fileChange',details:'--- next.rs'}];
 api.render(view({thread_id:'a',entries}));
 scope(h,'changes');find(h,'same.rs');
 assert.equal(get('find-status').textContent,'1 / 1');
 assert(!items.children[1].open);assert(items.children[2].open);
 entries[2]={...entries[2],details:'--- moved.rs'};
 api.render(view({thread_id:'a',revision:2,entries}));
 assert.equal(get('find-status').textContent,'No matches');
 entries[3]={...entries[3],details:'--- same.rs'};
 api.render(view({thread_id:'a',revision:3,entries}));
 assert.equal(get('find-status').textContent,'1 / 1');
 get('find-go').click();assert(items.children[3].open);
 assert.equal(get('find-scope').value,'all');
});

test('scoped search restores the previous question on cancel and pins a streamed reply on Alt+Enter',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const entries=[message(2,'hello','user'),message(3,'reply'),message(4,'more','user'),message(5,'reply')];
 const render=(revision,entries)=>api.render(view({thread_id:'a',revision,entries,
  approval:{token:5,kind:'command',text:'Run this?'}}));
 render(1,entries);
 get('input').value='Keep my draft';
 get('question-prev').click();assert.equal(get('questions').value,'id:4');
 scope(h,'assistant');find(h,'REPLY');get('find-next').click();
 const page=[message(1,'reply'),...entries];
 render(2,page);assert.equal(get('find-status').textContent,'3 / 3');
 scope(h,'activity');assert.equal(get('find-status').textContent,'No matches');
 assert(get('find-go').disabled);assert.equal(items.scrollTop,300);
 assert(key(h,'Escape'));assert.equal(get('questions').value,'id:4');
 assert.equal(get('find-scope').value,'all');assert.equal(items.scrollTop,300);
 scope(h,'assistant');find(h,'reply');get('find-prev').click();
 for(const extra of [{isComposing:true},{keyCode:229},{ctrlKey:true},{shiftKey:true},{metaKey:true}])
  assert(!key(h,'Enter',get('find'),{altKey:true,...extra}));
 assert(!key(h,'Enter',get('input'),{altKey:true}));
 key(h,'Enter',get('find'),{altKey:true,repeat:true});
 assert.equal(get('find').value,'reply');
 assert(key(h,'Enter',get('find'),{altKey:true}));
 assert.equal(get('find').value,'');assert.equal(get('find-scope').value,'all');
 assert.equal(items.children.at(-1).dataset.contextCurrent,'true');assert(items.focused);
 assert.equal(items.scrollTop,300);assert(!get('latest').disabled);
 render(3,[...page.slice(0,-1),message(5,'long reply')]);
 assert.equal(items.scrollTop,300);assert.equal(get('latest').dataset.unread,'true');
 get('question-prev').click();assert.equal(get('questions').value,'id:4');
 assert.equal(items.children.at(-1).dataset.contextCurrent,undefined);
 assert.equal(get('input').value,'Keep my draft');assert(!get('approval').hidden);
});

test('Go to match keeps the chosen tool open across rebuilds and leaves other folds alone',()=>{
 const h=transcriptHarness(),{api,get,items,scrollTo}=h;
 const entries=[message(1,'begin','user'),{...message(2,'A','activity'),details:'hit'},
  {...message(3,'B','activity'),details:'hit'},message(4,'C','activity'),message(5,'end','user')];
 api.render(view({thread_id:'a',entries}));
 const [,a,b,c]=items.children;
 c.open=true;c.handlers.toggle();
 scope(h,'activity');find(h,'hit');assert(a.open);
 get('find-next').click();assert(!a.open);assert(b.open);
 scrollTo(300);get('find-go').click();
 // Center a 100px activity at offset 200 in the 200px viewport.
 assert.equal(items.scrollTop,150);assert.equal(b.dataset.contextCurrent,'true');
 assert(b.open && c.open && !a.open);
 entries[2]={...entries[2],paths:['/work/project/new.rs']};
 api.render(view({thread_id:'a',revision:2,entries}));
 assert.equal(items.children[2],b);assert(b.open);
 assert.equal(b.querySelectorAll('.codex-ide-path')[0].textContent,'Preview new.rs');
 entries[2]={...entries[2],item_type:'activityGroup'};
 api.render(view({thread_id:'a',revision:3,entries}));
 assert.notEqual(items.children[2],b);assert(items.children[2].open);
 assert.equal(items.children[2].dataset.contextCurrent,'true');
 get('question-next').click();assert.equal(get('questions').value,'id:5');
});

test('Go to match accepts live updates to the same hit but never follows a retargeted press',()=>{
 const h=transcriptHarness(),{api,get,items}=h,go=get('find-go');
 const render=(revision,entries)=>api.render(view({thread_id:'a',revision,entries}));
 const press=()=>go.handlers.pointerdown({}),release=()=>go.handlers.click({detail:1});
 render(1,[message(1,'alpha'),message(2,'alpha')]);find(h,'alpha');
 press();render(2,[message(2,'alpha')]);release();
 assert.equal(get('find').value,'alpha');
 press();scope(h,'assistant');release();assert.equal(get('find').value,'alpha');
 press();render(3,[message(2,'**alpha** extended')]);release();
 assert.equal(get('find').value,'');assert.equal(items.children[0].dataset.contextCurrent,'true');
});

test('questions use accepted user messages, even when several share the final viewport',()=>{
 const {api,get,items,shortcut}=transcriptHarness();
 const entries=[message(1,'one','user'),message(2,'answer'),message(3,'tool','activity'),
  message(4,'two','user'),message(5,'three','user'),message(0,'pending','user')];
 api.render(view({entries}));
 assert.equal(items.scrollTop,400);
 assert(get('latest').disabled);assert(get('question-next').disabled);
 assert(!shortcut('ArrowUp',{isComposing:true}));assert(!shortcut('ArrowUp',{keyCode:229}));
 assert(!shortcut('ArrowUp',{target:get('input')}));assert(!shortcut('ArrowUp',{ctrlKey:true}));
 assert(shortcut('ArrowUp'));
 assert.equal(get('question-status').textContent,'Question 3 / 3');
 assert.equal(items.children[4].dataset.questionCurrent,'true');
 get('question-prev').click();assert.equal(items.scrollTop,300);
 assert.equal(items.children[4].dataset.questionCurrent,undefined);
 get('question-prev').click();assert.equal(items.scrollTop,0);assert(get('question-prev').disabled);
 get('question-next').click();assert.equal(items.scrollTop,300);
 assert(shortcut('ArrowDown'));assert.equal(items.scrollTop,400);
 api.render(view({revision:2,entries:[...entries.slice(0,-1),message(6,'long reply')]}));
 assert.equal(items.scrollTop,400);assert.equal(get('latest').dataset.unread,'true');
 assert(shortcut('End'));assert.equal(items.scrollTop,750);
 assert.equal(get('latest').dataset.unread,undefined);assert(get('latest').disabled);
});

test('question menu follows transcript order, retains the selected ID through paging and ignores provisional echoes',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const menu=get('questions'), input=get('input');
 const entries=[message(9,'  第一问\n  with\tspaces  ','user'),message(2,'reply'),
  message(3,'🙂'.repeat(90),'user'),message(4,'hidden match','activity'),message(0,'pending','user')];
 const render=(revision,entries,thread_id='a')=>api.render(view({revision,entries,thread_id}));
 render(1,entries);
 assert(!menu.disabled);
 assert.deepEqual(menu.children.map(o=>o.value),['','id:9','id:3']);
 assert.equal(menu.children[0].textContent,'Questions (2)');
 assert.equal(menu.children[1].textContent,'1 / 2 · 第一问 with spaces');
 assert.match(menu.children[2].textContent,/^2 \/ 2 · 🙂{1,64}…$/u);
 const firstOption=menu.children[1];
 input.value='draft';
 find(h,'hidden match');
 menu.value='id:9';menu.handlers.change();
 assert.equal(get('find').value,'');
 assert.equal(items.scrollTop,0);assert.equal(items.children[0].dataset.questionCurrent,'true');
 assert.equal(input.value,'draft');assert(get('question-prev').disabled);
 render(2,[...entries,message(10,'new reply')]);
 assert.equal(menu.children[1],firstOption);assert.equal(menu.value,'id:9');
 assert.equal(get('latest').dataset.unread,'true');
 render(3,[message(20,'older','user'),...entries]);
 assert.equal(menu.value,'id:9');assert.match(menu.children[2].textContent,/^2 \/ 3/);
 assert.equal(items.scrollTop,100);
 get('question-next').click();assert.equal(menu.value,'id:3');
 render(4,[message(3,'renamed','user'),message(4,'answer')]);
 assert.equal(menu.value,'id:3');
 render(5,[message(3,'corrected\u202e','user'),message(4,'updated')]);
 assert.equal(menu.children[1].textContent,'1 / 1 · corrected�');
 get('latest').click();assert.equal(menu.value,'');
 render(6,[message(0,'pending','user')],'b');
 assert(menu.disabled);assert.equal(menu.children.length,1);
});

function draftButton(row){return row.querySelectorAll('.codex-ide-insert')[0];}

test('reuse and quote append raw text to the active draft without copying attachments or sending',async()=>{
 const calls=[];
 const {api,get}=harness(async(name,args)=>{
  calls.push([name,args]);return previewFile(args.path);
 });
 get('open').click();
 const entries=[{...message(9,'  我的提问\n第二行 ','user'),paths:['original.png']},
  message(4,'**answer**\r\n\rline\n'),message(0,'pending','user'),message(11,'notice','notice'),message(5,'command','activity')];
 api.render(view({entries,thread_id:'a'}));
 const input=get('input'),[user,assistant,...others]=get('entries').children;
 for(const row of others) assert(!draftButton(row));
 (await readImage({get},'kept.png')).handlers.load();get('image-add').click();
 input.value='existing  ';input.setSelectionRange(0,8);
 draftButton(user).click();
 assert.equal(input.value,'existing  \n\n'+entries[0].text);
 draftButton(assistant).click();
 const expected='existing  \n\n'+entries[0].text+'\n\n> **answer**\n> \n> line\n> \n\n';
 assert.equal(input.value,expected);
 assert(input.focused);assert.equal(input.selectionStart,expected.length);
 assert.equal(input.selectionEnd,expected.length);
 assert.equal(get('images').children.length,1);assert.equal(get('images').children[0].children[0].title,'kept.png');
 api.render(view({revision:2,thread_id:'b',entries:[message(9,'other','user')]}));
 draftButton(user).click();assert.equal(input.value,'');
 api.render(view({revision:3,thread_id:'a',entries}));
 assert.equal(input.value,expected);assert.equal(get('images').children.length,1);
 assert.deepEqual(calls,[['codex_ide_preview',{lease:1,path:'kept.png'}]]);
});

test('successive quotes and file paths add only missing blank lines and respect the exact UTF-8 boundary',()=>{
 const {get,api}=harness(()=>assert.fail('append must remain local'));
 get('open').click();api.render(view({entries:[message(1,'~~~rust\nlet a=1;\n~~~\nsrc/a.rs')]}));
 const input=get('input');
 get('files-toggle').click();
 const path='src/a.rs',insert=fileAt(get).insert;
 for(const [suffix,spacing] of [['','\n\n'],['\n','\n\n'],['\n\n','\n\n'],['\n\n\n','\n\n\n']]){
  input.value='Keep  '+suffix;insert.click();assert.equal(input.value,'Keep  '+spacing+path);
 }
 input.value='';
 get('entries').children[0].querySelectorAll('.codex-ide-quote-code')[0].click();
 const quoted=input.value;assert(quoted.endsWith('\n\n'));
 insert.click();assert.equal(input.value,quoted+path);
 const limit='a'.repeat(65536-path.length-2)+'\n\n';
 input.value=limit;insert.click();assert.equal(input.value,limit+path);
 input.value='x'+limit;insert.click();assert.equal(input.value,'x'+limit);
 assert.match(get('draft-warning').textContent,/64 KiB/);
});

test('draft actions track streamed text and reject oversized UTF-8 without truncation',()=>{
 const {api,get}=harness(()=>assert.fail('draft actions must stay local'));
 get('open').click();
 const render=(revision,text,running=false)=>api.render(view({revision,running,entries:[message(1,text)]}));
 render(1,'   ');
 const input=get('input'), quote=draftButton(get('entries').children[0]);
 assert(quote.hidden);
 render(2,'partial',true);assert(!quote.hidden);assert(!quote.disabled);
 quote.click();assert.equal(input.value,'> partial\n\n');
 render(3,'界');assert(!quote.disabled);
 input.value='a'.repeat(65528);quote.click();
 assert.equal(input.value,'a'.repeat(65528));assert.match(get('draft-warning').textContent,/64 KiB/);
 input.value='a'.repeat(65527);quote.click();
 assert.equal(get('draft-warning').textContent,'');
 assert.equal(input.value,'a'.repeat(65527)+'\n\n> 界\n\n');
 render(4,'**new format**');
 input.value='';quote.click();assert.equal(input.value,'');
 draftButton(get('entries').children[0]).click();assert.equal(input.value,'> **new format**\n\n');
});

test('next message stays editable through slow IPC, a first thread ID, approval and streaming without queuing a send',async()=>{
 let resolveSend;
 const calls=[];
 const h=harness((name,args)=>{
  if(name==='codex_ide_preview')return previewFile(args.path,args.path==='first.png'?1:2);
  calls.push(args.operation);
  return new Promise(resolve=>resolveSend=resolve);
 });
 const {api,get}=h,input=get('input');
 get('open').click();api.render(view());
 (await readImage(h,'first.png')).handlers.load();get('image-add').click();
 input.value='Identical';const response=submit(h);
 assert(!input.disabled);assert.equal(input.value,'');assert(get('images').hidden);
 assert(get('send').disabled);assert.match(get('compose-hint').textContent,/won’t send/);
 input.value='Identical';input.setSelectionRange(2,4);
 api.render(view({revision:2,thread_id:'created',running:true,entries:[message(0,'Identical','user')]}));
 assert.equal(input.value,'Identical');assert.equal(input.selectionEnd,4);
 (await readImage(h,'next.png')).handlers.load();get('image-add').click();
 resolveSend(view());await response;
 assert.equal(input.value,'Identical');assert.equal(get('images').children[0].children[0].title,'next.png');
 const entries=[message(1,'Identical','user'),message(2,'partial')];
 api.render(view({revision:3,thread_id:'created',running:true,entries,
  approval:{token:5,kind:'command',text:'tool'}}));
 assert(!input.disabled);assert(!get('allow').disabled);assert(get('send').disabled);
 draftButton(get('entries').children[1]).click();
 input.requestSubmit=()=>assert.fail();
 get('form').requestSubmit=()=>assert.fail('never queue a draft');
 input.handlers.keydown({key:'Enter',ctrlKey:true,preventDefault(){}});
 await submit(h);
 api.render(view({revision:4,thread_id:'created',entries:[entries[0],message(2,'partial done')]}));
 assert.equal(input.value,'Identical\n\n> partial\n\n');
 assert.equal(get('images').children[0].children[0].title,'next.png');
 assert(!get('send').disabled);assert(!get('compose-hint').textContent.includes('automatically'));
 assert.deepEqual(calls,[{action:'sendimages',text:'Identical',thread:null,
  images:[{path:'first.png',digest:previewFile('').digest}]}]);
 api.render(view({revision:5,thread_id:null}));
 assert.equal(input.value,'');assert(get('images').hidden);
});

test('a late rejection retains both image drafts, their carets and the draft indicator across conversations',async()=>{
 let reject;
 const h=harness((name,args)=>name==='codex_ide_preview'?previewFile(args.path,args.path==='one.png'?1:2):
  new Promise((_,fail)=>reject=fail));
 const {get,api}=h,input=get('input'),swap=get('draft-swap');
 const render=(revision,thread_id)=>api.render(view({revision,thread_id,threads:[{id:'a',title:'Review'}]}));
 render(1,'a');
 (await readImage(h,'one.png')).handlers.load();get('image-add').click();
 input.value='One';input.setSelectionRange(1,2);
 const response=submit(h);
 (await readImage(h,'two.png')).handlers.load();get('image-add').click();
 input.value='Two';input.setSelectionRange(2,3);
 reject(Error('changed file'));await response;
 assert.equal(input.value,'Two');assert(!swap.hidden);assert.match(get('draft-warning').textContent,/unconfirmed/);
 assert.equal(get('images').children[0].children[0].title,'two.png');
 render(2,'b');assert(swap.hidden);assert.equal(input.value,'');
 assert.match(get('threads').children[1].textContent,/Draft.*Review/);
 render(3,'a');swap.click();assert.equal(input.value,'One');assert.equal(input.selectionStart,1);
 assert.match(get('draft-warning').textContent,/before resending/);
 assert.equal(get('images').children[0].children[0].title,'one.png');
 swap.click();assert.equal(input.value,'Two');assert.equal(input.selectionEnd,3);
 assert.equal(get('draft-warning').textContent,'');
 get('images').children[0].children[0].click();input.value='';input.handlers.input();
 assert.match(swap.textContent,/Restore/);
 get('archive').click();assert.match(get('status').textContent,/before archiving/);
 get('close').click();assert(get('discard').open);get('keep').click();
 swap.click();assert.equal(input.value,'One');assert(swap.hidden);
});

test('several unconfirmed turns preserve each later draft, including a composing IME',async()=>{
 let latest=view();
 const h=harness(async()=>latest),{api,get}=h,input=get('input'),swap=get('draft-swap');
 api.render(latest);input.value='first';await submit(h);
 input.value='second';
 latest=view({revision:2,thread_id:'created',error:'turn never started'});
 api.render(latest);assert(!swap.hidden);assert.equal(input.value,'second');
 await submit(h);
 input.handlers.compositionstart();
 latest=view({revision:3,thread_id:'created',error:'interrupted'});
 api.render(latest);assert.equal(input.value,'');assert(swap.disabled);
 input.value='第三';input.handlers.compositionend();
 assert(!swap.disabled);assert.match(swap.textContent,/2/);
 swap.click();assert.equal(input.value,'second');
 swap.click();assert.equal(input.value,'first');
 swap.click();assert.equal(input.value,'第三');
});

test('lease retirement lets the user copy the active, unconfirmed and parked drafts without any more RPCs',async t=>{
 const calls=[];
 const latest=view({revision:2,thread_id:'b',threads:[{id:'a',title:'Review A'},{id:'b',title:'Review B'}]});
 const h=harness(async name=>{
  calls.push(name);
  if(name==='codex_ide_action')return latest;
  throw Error('The Codex workspace changed.');
 });
 const {get,api}=h,input=get('input'),swap=get('draft-swap');
 get('open').click();api.render(view({thread_id:'a'}));
 input.value='Parked';
 api.render(latest);input.value='Unconfirmed';
 await submit(h);input.value='Next draft';
 t.mock.timers.tick(100);await settle();
 assert(input.readOnly&&!input.disabled);assert(!swap.hidden&&!swap.disabled);
 for(const [text,title] of [['Next draft','Review B'],['Unconfirmed','Review B'],['Parked','Review A']]){
  assert.equal(input.value,text);
  assert(get('draft-warning').textContent.endsWith(title));
  assert(get('image-open').disabled&&get('send').disabled&&get('archive').disabled);
  await submit(h);swap.click();
 }
 assert.equal(input.value,'Next draft');
 get('close').click();assert(get('discard').open);await get('discard-close').click();
 assert.equal(input.value,'');assert(swap.hidden);
 assert.deepEqual(calls,['codex_ide_action','codex_ide_snapshot']);
});

test('expired workspace recovers a sole pending message even before a late IPC rejection',async t=>{
 let reject;
 const h=harness(name=>{
  if(name==='codex_ide_action')return new Promise((_,fail)=>reject=fail);
  throw Error('Select a Codex workspace');
 });
 const {get,api}=h;
 get('open').click();api.render(view());
 get('input').value='Copy me';const submitted=submit(h);
 t.mock.timers.tick(100);await settle();
 assert(get('input').readOnly);assert(get('draft-swap').hidden);
 assert.equal(get('input').value,'Copy me');
 reject(Error('Late error'));await submitted;
 assert.equal(get('input').value,'Copy me');assert(get('send').disabled);
 assert.match(get('status').textContent,/workspace/);
});

test('only an exact send shortcut submits, and a held button cannot act on a different draft or thread',async()=>{
 const h=harness(()=>assert.fail('stale activation')), {get,api,document}=h;
 const input=get('input'),send=get('send'),archive=get('archive');
 api.render(view({thread_id:'a'}));input.value='Typing';
 let submissions=0;
 get('form').requestSubmit=()=>submissions++;
 for(const extra of [{shiftKey:true},{metaKey:true},{altKey:true},{isComposing:true},{keyCode:229},{repeat:true}]){
  input.handlers.keydown({key:'Enter',ctrlKey:true,...extra,preventDefault(){}});
  document.handlers.keyup({key:'Enter'});
 }
 assert.equal(submissions,0);
 for(const modifier of ['ctrlKey','metaKey']){
  input.handlers.keydown({key:'Enter',[modifier]:true,preventDefault(){}});
  document.handlers.keyup({key:'Enter'});
 }
 assert.equal(submissions,2);
 send.handlers.pointerdown();input.value+=' more';input.handlers.input();
 let blocked=false;
 send.handlers.click({detail:1,preventDefault(){blocked=true;}});assert(blocked);
 for(const b of [send,archive,get('allow'),get('deny')]){
  blocked=false;
  b.handlers.keydown({key:'Enter',shiftKey:true,preventDefault(){blocked=true;}});assert(blocked);
 }
 archive.handlers.keydown({key:' '});api.render(view({revision:2,thread_id:'b'}));
 archive.handlers.click({detail:0});await settle();
 assert.equal(get('status').textContent,'Ready');
});

test('code quotation uses just the selected fence and cannot reuse a detached or stale block',()=>{
 const {get,api}=harness(()=>assert.fail('no send'));
 const render=(revision,text)=>api.render(view({revision,entries:[message(1,text)],running:true}));
 const buttons=()=>get('entries').children[0].querySelectorAll('.codex-ide-quote-code');
 const ticks='\x60'.repeat(3),body='fn main() { print!("'+ticks+'"); }';
 const source='Before\n~~~rust\n'+body+'\n~~~\nAfter\n~~~bad<lang>\n中文\n~~~';
 get('open').click();render(1,source);
 const input=get('input'),[first,second]=buttons();
 input.value='Keep';first.click();
 const fence=ticks+'\x60';
 const next='Keep\n\n'+fence+'rust\n'+body+'\n'+fence+'\n\n';
 assert.equal(input.value,next);assert.equal(input.selectionEnd,next.length);
 render(2,source.replace('中文','更新'));second.click();assert.equal(input.value,next);
 assert.equal(buttons()[0],first);
 input.value='';buttons()[1].click();assert.equal(input.value,ticks+'\n更新\n'+ticks+'\n\n');
 input.value='a'.repeat(65534);buttons()[0].click();assert.equal(input.value.length,65534);
 assert.match(get('draft-warning').textContent,/64 KiB/);
 render(3,'~~~\n  \n~~~');assert.equal(buttons().length,0);
});

test('unchanged snapshots reconcile live controls without reassigning disabled, text or ARIA state',()=>{
 const {get,api}=harness(()=>assert.fail('no native operation'));
 const input=get('input'),steer=get('steer'),progress=get('progress-toggle');
 const render=(revision,extra={})=>api.render(view({revision,thread_id:'a',running:true,
  active_plan:'▸ Check',steer_token:23,threads:[{id:'a'}],...extra}));
 get('open').click();render(1);
 input.focus();input.value='retain this';input.handlers.input();input.setSelectionRange(3,7);
 const writes=[];
 function watch(target,key){
  let value=target[key];
  Object.defineProperty(target,key,{get(){return value;},set(next){writes.push(key);value=next;}});
 }
 for(const control of [input,steer,get('send'),get('allow'),get('deny'),get('new')])watch(control,'disabled');
 for(const control of [get('approval'),progress,get('plan'),get('reasoning')])watch(control,'hidden');
 watch(progress.attributes,'aria-expanded');
 watch(get('panel').dataset,'working');watch(get('status').dataset,'error');
 watch(steer,'title');watch(get('permission'),'value');watch(get('threads'),'value');
 render(2);assert.deepEqual(writes,[]);
 assert(!steer.hidden&&!steer.disabled);assert.equal(progress.attributes['aria-expanded'],'false');
 const waiting={approval:{token:7,kind:'command',text:'read'},approvals_pending:2};
 progress.click();render(3,waiting);
 assert.equal(progress.attributes['aria-expanded'],'true');assert(!get('progress').hidden);
 assert(steer.hidden&&steer.disabled);assert(!get('allow').disabled&&!get('deny').disabled);
 assert.match(get('approval-title').textContent,/1 \/ 2/);
 writes.length=0;render(4,waiting);assert.deepEqual(writes,[]);
 // Correct a live control even if the snapshot inputs themselves did not change.
 get('send').disabled=false;get('allow').disabled=true;
 render(5,waiting);assert(get('send').disabled);assert(!get('allow').disabled);
 render(6,{running:false,active_plan:null,error:'Check the connection'});
 assert(!get('send').disabled&&get('allow').disabled&&get('deny').disabled);
 assert(get('approval').hidden&&get('progress').hidden);
 assert.equal(progress.attributes['aria-expanded'],'false');assert.equal(get('status').dataset.error,'true');
 assert.equal(input.value,'retain this');assert.equal(input.selectionStart,3);assert.equal(input.selectionEnd,7);
});

test('progress and full approval details stay independently readable across streamed updates',()=>{
 const h=transcriptHarness(),{get,api}=h;
 const toggle=get('progress-toggle'),progress=get('progress'),approval=get('approval-text');
 const render=(revision,token)=>api.render(view({revision,running:true,
  active_plan:'✓ setup\n▸ build\n○ finish…',reasoning_summary:'Summary',
  approval:{token,summary:'Review command',command:'Short',text:'x'.repeat(6000)+' LAST '+token}}));
 get('open').click();render(1,1);
 assert(progress.hidden);assert.match(toggle.textContent,/Plan 1 \/ 3\+ · build/);
 toggle.click();assert(!progress.hidden);assert.equal(get('reasoning').textContent,'Summary');
 assert(approval.textContent.endsWith('LAST 1'));approval.scrollTop=334;
 render(2,1);assert.equal(approval.scrollTop,334);assert(!progress.hidden);
 assert(key(h,'Escape',progress));assert(progress.hidden);assert(!get('panel').hidden);
 render(3,2);assert.equal(approval.scrollTop,0);assert(approval.textContent.endsWith('LAST 2'));
 approval.handlers.keydown({key:'End',preventDefault(){}});assert.equal(approval.scrollTop,approval.scrollHeight);
 approval.handlers.keydown({key:'Home',preventDefault(){}});assert.equal(approval.scrollTop,0);
 toggle.click();assert(key(h,'f',get('input'),{ctrlKey:true}));assert(progress.hidden);
 assert(!get('find-bar').hidden);assert(get('find').focused);assert(key(h,'Escape'));
 assert(get('find-bar').hidden);assert(!get('approval').hidden);
});

test('expanded request stays read-only and cannot carry a decision or interrupt into the next turn',async()=>{
 const calls=[];
 let latest;
 const {get,api}=harness(async(name,args)=>{calls.push(args.operation);return latest;});
 const render=(revision,token,running=true)=>{
  latest=view({revision,thread_id:'a',running,approval:token?{token,kind:'command',text:'full '.repeat(1300)+token}:null});
  api.render(latest);
 };
 get('open').click();render(1,11);
 const dialog=get('review'),text=get('review-text'),expand=get('review-open'),interrupt=get('interrupt');
 expand.click();assert(dialog.open&&text.focused);assert(text.textContent.endsWith('11'));
 text.scrollTop=245;render(2,11);assert.equal(text.scrollTop,245);
 get('allow').click();interrupt.click();assert.deepEqual(calls,[]);
 render(3,12);assert(!dialog.open);assert.equal(text.textContent,'');
 expand.handlers.pointerdown();render(4,13);expand.handlers.click({detail:1});assert(!dialog.open);
 expand.click();assert(text.textContent.endsWith('13'));assert.equal(text.scrollTop,0);
 get('review-close').click();assert(!dialog.open);assert.equal(text.textContent,'');
 interrupt.handlers.keydown({key:' '});render(5,null,false);render(6,null);
 interrupt.handlers.click({detail:0});assert.deepEqual(calls,[]);
 interrupt.click();await settle();assert.deepEqual(calls,[{action:'interrupt'}]);
});

test('a late conversation ID can never replace a different parked draft for that ID',async()=>{
 let latest;
 const h=harness(async()=>latest),{api,get}=h,input=get('input');
 api.render(view({thread_id:'old'}));input.value='Keep this separately';
 latest=view({revision:2});api.render(latest);
 input.value='Waiting';await submit(h);input.value='New follow-up';
 api.render(view({revision:3,thread_id:'old'}));
 assert.equal(input.value,'Keep this separately');assert(get('draft-swap').hidden);
 api.render(view({revision:4}));assert.equal(input.value,'New follow-up');
 get('draft-swap').click();assert.equal(input.value,'Waiting');
 assert.match(get('draft-warning').textContent,/Unconfirmed/);
});

test('a manual over-limit draft cannot be sent even by keyboard',async()=>{
 const h=harness(()=>assert.fail('oversize draft must stay local'));
 h.api.render(view());const input=h.get('input');
 input.value='界'.repeat(22000);input.handlers.input();
 assert.match(h.get('draft-warning').textContent,/64 KiB/);
 await submit(h);assert.equal(input.value.length,22000);
 input.value='fine';input.handlers.input();assert.equal(h.get('draft-warning').textContent,'');
});

test('conversation files normalize only local project paths and never infer changes from prose or a group',()=>{
 const ref=raw=>projectReference('/work/project',raw);
 assert.deepEqual(ref('/work/project/src/./源码.rs:27:3'),
  {path:'src/源码.rs',location:':27:3',raw:'/work/project/src/./源码.rs:27:3'});
 assert.equal(ref('./a file.rs').path,'a file.rs');
 for(const raw of ['../other','a/../b','/work/project-a/src/main.rs','/work/project','/root/private',
  'https://ex.org/file.txt','file:abc','//server','~/.ssh/id','x\\y','.git/config','src/.git/config',
  'scope\nsend','a\u202eb.txt','\0','.',' ','a:0','a:1:0','界'.repeat(1400),'a/'.repeat(64)+'b',
  'a\u034fb.txt','a\u3164b.txt','a\ufe0fb.txt','a\ufff9b.txt','a\u2028b.txt'])
  assert.equal(ref(raw),null,raw);
 const refs=entry=>entryReferences('/work/project',entry);
 const changed=refs({item_type:'fileChange',paths:['./x.rs','/work/project/x.rs'],details:'+++ b/other.rs\n+hello'});
 assert.deepEqual(changed,[{path:'x.rs',raw:'./x.rs',location:'',change:true}]);
 const group=refs({item_type:'activityGroup',paths:['a.rs'],text:'Read [a](a.rs:2:7) or b.py:42'});
 assert.deepEqual(group.map(r=>[r.path,r.location,r.change]),[['a.rs',':2:7',false],['b.py',':42',false]]);
 const links=refs(message(1,'[doc](#section) [test](src/a.rs:bad) [x](name.rs\u202e.env) [ok](src/Test(1).rs:5)'));
 assert.deepEqual(links.map(r=>r.raw),['src/Test(1).rs:5']);
});

const fileAt=(get,index=0)=>{
 const children=get('files-list').children[index].children;
 const preview=children[0],actions=children.at(-1);
 const [previous,position,next]=children.length===3 ? children[1].children : [];
 const [note,pick,insert,locate,pair]=actions.children;
 const [viewChange,mark]=pair?.children??[];
 return {preview,note,pick,insert,locate,previous,position,next,viewChange,mark};
};
test('View change opens the newest structured diff independently of the selected or pinned mention',()=>{
 const {api,get,items}=transcriptHarness();
 const edits=(id,details)=>({...message(id,'Edit','activity'),item_type:'fileChange',paths:['src/a.rs'],details});
 const entries=[edits(91,'+ old'),message(85,'src/a.rs:2','user'),edits(6,'+ current'),
   message(3,'src/a.rs:31'),message(0,'unsent','user')];
 get('open').click();api.render(view({entries,thread_id:'first',running:true,
   approval:{token:6,kind:'command',text:'Some pending command'}}));
 get('input').value='keep';get('files-toggle').click();
 let file=fileAt(get);
 file.previous.click();file.previous.click();
 assert.equal(file.preview.textContent,'src/a.rs:2');
 file.pick.click();
 get('files-selected').click();
 file=fileAt(get);
 file.viewChange.click();
 assert(get('files-pane').hidden && items.children[2].open);
 assert(!items.children[0].open);
 assert.equal(items.children[2].dataset.contextCurrent,'true');
 get('files-toggle').click();
 assert.equal(get('files-progress').textContent,'0 / 1 reviewed');
 assert.equal(fileAt(get).preview.textContent,'src/a.rs:2');
 assert.equal(get('input').value,'keep');
 assert(!get('approval').hidden);
 fileAt(get).mark.click();
 assert.equal(get('files-progress').textContent,'1 / 1 reviewed');
 assert.equal(get('files-selected').textContent,'Selected 1 / 32');
 get('files-selected').click();
 fileAt(get).locate.click();
 assert.equal(items.children[1].dataset.questionCurrent,'true');
});

test('unreviewed files span questions, retain marks across filters and paging, and support batch insertion',()=>{
 const {api,get}=transcriptHarness();
 const edited=(id,path)=>({...message(id,'Edit','activity'),item_type:'fileChange',paths:[path],details:'+ changed'});
 const entries=[message(81,'Old','user'),edited(77,'old.rs'),message(51,'New','user'),edited(4,'new.rs'),
  {...message(3,'Read','activity'),item_type:'activityGroup',paths:['read.rs']},message(2,'old.rs:9')];
 const render=(revision,rows)=>api.render(view({revision,entries:rows,thread_id:'a'}));
 get('open').click();render(1,entries);get('files-toggle').click();
 const list=get('files-list'),scope=get('files-scope'),filter=get('files-filter'),progress=get('files-progress');
 assert.equal(progress.textContent,'0 / 2 reviewed');
 assert.equal(fileAt(get,1).mark,undefined);
 scope.value='unreviewed';scope.handlers.change();
 assert.equal(list.children.length,2);
 fileAt(get).mark.click();
 assert.equal(progress.textContent,'1 / 2 reviewed');
 assert.equal(list.children.length,1);
 assert(fileAt(get).viewChange.focused);
 assert.equal(fileAt(get).preview.textContent,'new.rs');
 filter.value='NEW';filter.handlers.input();get('files-select').click();
 get('files-insert').click();assert.equal(get('input').value,'- new.rs');
 get('files-close').click();
 render(2,[edited(900,'old.rs'),...entries,message(44,'old.rs:10')]);
 get('files-toggle').click();
 filter.value='';filter.handlers.input();
 assert.equal(list.children.length,1);
 fileAt(get).mark.click();assert.equal(list.children.length,0);
 assert.equal(progress.textContent,'2 / 2 reviewed');
 assert.match(get('files-status').textContent,/All changed files reviewed/);
 assert(scope.focused);
 scope.value='changes';scope.handlers.change();
 assert.equal(fileAt(get).mark.attributes['aria-pressed'],'true');
 fileAt(get).mark.click();
 assert.equal(progress.textContent,'1 / 2 reviewed');
 assert.equal(get('input').value,'- new.rs');
});

test('review status follows the change identity, diff and status even under an unchanged later mention',()=>{
 const {api,get}=transcriptHarness();
 const changed=(id,path)=>({...message(id,'Edit','activity'),item_type:'fileChange',paths:[path],status:'inProgress',details:'+ a'});
 const original=changed(7,'a.rs'), other=changed(6,'b.rs'), reply=message(3,'a.rs:5 b.rs:6');
 const render=(revision,a,tail=[],thread_id='a',root='/work/project')=>
   api.render(view({revision,thread_id,root,entries:[a,other,reply,...tail]}));
 get('open').click();render(1,original);get('files-toggle').click();
 const progress=get('files-progress');
 const stale=fileAt(get);
 stale.mark.click();fileAt(get,1).mark.click();
 assert.equal(progress.textContent,'2 / 2 reviewed');
 const replacement={...original,details:'+ updated'};
 render(2,replacement);
 assert.equal(progress.textContent,'1 / 2 reviewed');
 assert.equal(fileAt(get).mark.attributes['aria-pressed'],'false');
 stale.mark.click();stale.viewChange.click();
 assert(!get('files-pane').hidden);
 assert.equal(progress.textContent,'1 / 2 reviewed');
 fileAt(get).mark.click();
 const finished={...replacement,status:'completed'};
 render(3,finished);assert.equal(progress.textContent,'1 / 2 reviewed');
 fileAt(get).mark.click();
 render(4,finished,[changed(1,'a.rs'),message(4,'a.rs:5')]);
 assert.equal(progress.textContent,'1 / 2 reviewed');
 fileAt(get).mark.click();assert.equal(progress.textContent,'2 / 2 reviewed');
 render(5,finished);assert.equal(progress.textContent,'1 / 2 reviewed');
 fileAt(get).mark.click();
 const old=fileAt(get,1);
 render(6,finished,[],'b');get('files-toggle').click();
 old.mark.click();old.viewChange.click();
 assert.equal(progress.textContent,'0 / 2 reviewed');assert(!get('files-pane').hidden);
 fileAt(get).mark.click();
 render(7,finished,[],'b','/work/elsewhere');get('files-toggle').click();
 assert.equal(progress.textContent,'0 / 2 reviewed');
});

test('a retired file action leaves keyboard focus on a neutral row or an empty filter, without activating a replacement',()=>{
 const {get,api,document}=transcriptHarness();
 const list=get('files-list'),filter=get('files-filter');
 const create=document.createElement;
 document.createElement=tag=>{
  const element=create(tag);
  if(tag==='li'){
   element.closest=()=>element;
   element.getBoundingClientRect=()=>({top:100*list.children.indexOf(element)-list.scrollTop});
   element.focus=()=>{document.activeElement=element;};
  }
  return element;
 };
 list.contains=el=>list.children.includes(el?.closest?.('li'));
 filter.focus=()=>{document.activeElement=filter;};
 const render=(revision,entries)=>api.render(view({revision,entries}));
 const entry={...message(1,'Edit','activity'),item_type:'fileChange',paths:['src/a.rs'],details:'+ before'};
 get('open').click();render(1,[entry]);get('files-toggle').click();
 const first=list.children[0],{mark}=fileAt(get);
 mark.closest=()=>first;
 mark.getBoundingClientRect=first.getBoundingClientRect;
 document.activeElement=mark;
 mark.handlers.keydown({key:' '});
 render(2,[{...entry,details:'+ after'}]);
 const updated=list.children[0];
 assert.notEqual(first,updated);
 assert.equal(document.activeElement,updated);assert.equal(updated.tabIndex,-1);
 mark.click();assert.equal(get('files-progress').textContent,'0 / 1 reviewed');
 render(3,[]);assert.equal(document.activeElement,filter);
});

test('review buttons reject delayed activations across file filters and closes',()=>{
 const {api,get}=transcriptHarness();
 const activity={...message(2,'Edit','activity'),item_type:'fileChange',paths:['a.rs']};
 get('open').click();api.render(view({entries:[activity]}));get('files-toggle').click();
 const {mark,viewChange}=fileAt(get),scope=get('files-scope');
 mark.handlers.pointerdown();
 scope.value='changes';scope.handlers.change();
 mark.handlers.click({detail:1});
 assert.equal(get('files-progress').textContent,'0 / 1 reviewed');
 viewChange.handlers.keydown({key:' '});
 get('files-close').click();get('files-toggle').click();viewChange.click();
 assert(!get('files-pane').hidden);
});

test('latest changes filters structured changes by question order and preserves earlier locations and selections',()=>{
 const {api,get}=transcriptHarness();
 const render=(revision,entries)=>api.render(view({revision,entries,thread_id:'a',running:true}));
 const changed=(id,...paths)=>({...message(id,'Changed','activity'),item_type:'fileChange',paths});
 const entries=[message(91,'Earlier','user'),changed(90,'a.rs:2:7','old.rs'),
  message(55,'Review','user'),changed(12,'a.rs:7'),message(11,'a.rs:9 old.rs:9'),
  {...message(10,'Grouped','activity'),item_type:'activityGroup',paths:['group.rs']},
  message(0,'Pending','user'),changed(0,'pending.rs')];
 get('open').click();render(1,entries);get('files-toggle').click();
 const scope=get('files-scope'), list=get('files-list'), selected=get('files-selected');
 scope.value='latest';scope.handlers.change();
 assert.equal(list.children.length,1);
 const a=fileAt(get);
 assert.equal(a.preview.textContent,'a.rs:9');assert.equal(a.position.textContent,'3 / 3');
 a.previous.click();a.previous.click();
 assert.equal(a.preview.textContent,'a.rs:2:7');
 a.pick.click();
 const earlier=[message(999,'Old question','user'),changed(998,'a.rs:1','padded.rs')];
 render(2,[...earlier,...entries]);
 assert.equal(fileAt(get).preview,a.preview);assert.equal(a.position.textContent,'2 / 4');
 const question=message(3,'Next','user');
 render(3,[...earlier,...entries,question]);
 assert.equal(list.children.length,0);assert(get('files-select').disabled);
 assert.equal(selected.textContent,'Selected 1 / 32');
 selected.click();assert.equal(fileAt(get).preview.textContent,'a.rs:2:7');selected.click();
 render(4,[...earlier,...entries,question,changed(2,'/work/project/b.rs:3')]);
 assert.equal(list.children.length,1);assert.equal(fileAt(get).preview.textContent,'b.rs:3');
 get('files-select').click();get('files-insert').click();
 assert.equal(get('input').value,'- a.rs:2:7\n- b.rs:3');
});

test('latest changes waits for a loaded question and refreshes when paging only the boundary',()=>{
 const {api,get}=transcriptHarness();
 const change={...message(4,'Changed','activity'),item_type:'fileChange',paths:['dir/lib.rs']};
 const render=(revision,...entries)=>api.render(view({revision,entries}));
 get('open').click();render(1,change);get('files-toggle').click();
 const scope=get('files-scope'),list=get('files-list'),filter=get('files-filter');
 scope.value='latest';scope.handlers.change();
 assert.equal(list.children.length,0);
 render(2,message(0,'Pending','user'),change);assert.equal(list.children.length,0);
 render(3,message(82,'Loaded','user'),change);assert.equal(list.children.length,1);
 filter.value='other';filter.handlers.input();assert.equal(list.children.length,0);
 filter.value='LIB';filter.handlers.input();assert.equal(fileAt(get).preview.textContent,'dir/lib.rs');
 render(4,change);assert.equal(list.children.length,0);
 scope.value='changes';scope.handlers.change();assert.equal(list.children.length,1);
});

test('file review keeps the chosen message and column across filters, streams and preview navigation',async()=>{
 const calls=[];
 const {api,get,items}=transcriptHarness(async(name,args)=>{
  calls.push([name,args]);return previewFile(args.path);
 });
 const a=message(55,'src/a.rs:2:7','user'), b=message(44,'src/b.rs:9');
 const c={...message(20,'Changed','activity'),item_type:'fileChange',paths:['/work/project/src/a.rs:5','lib.rs']};
 const render=(revision,entries)=>api.render(view({revision,entries,thread_id:'a',running:true}));
 get('open').click();render(1,[a,b,c]);
 (await readImage({get},'kept.png')).handlers.load();get('image-add').click();
 const input=get('input'), selected=get('files-selected'), scope=get('files-scope');
 input.value='Keep this';get('files-toggle').click();
 const first=fileAt(get);
 first.previous.click();first.pick.click();first.next.click();
 assert.equal(first.preview.textContent,'src/a.rs:5');
 assert.match(first.pick.title,/src\/a.rs:2:7/);
 scope.value='changes';scope.handlers.change();get('files-select').click();
 get('files-close').click();
 render(2,[message(77,'src/a.rs:3'),a,b,c,message(5,'src/a.rs:18')]);
 get('files-toggle').click();
 assert.equal(selected.textContent,'Selected 2 / 32');
 selected.click();
 assert.equal(fileAt(get).preview.textContent,'src/a.rs:2:7');
 assert.equal(fileAt(get).next,undefined);
 assert.equal(fileAt(get,1).preview.textContent,'lib.rs');
 fileAt(get).locate.click();
 assert.equal(items.children[1].dataset.questionCurrent,'true');
 get('files-toggle').click();
 assert.equal(selected.attributes['aria-pressed'],'true');
 get('files-review').click();
 assert(input.value.startsWith('Keep this\n\nReview'));
 assert.match(input.value,/without editing.*correctness.*regressions.*missing tests.*severity.*file:line/);
 assert(input.value.endsWith('\n\n- src/a.rs:2:7\n- lib.rs'));
 assert.equal(get('images').children[0].children[0].title,'kept.png');
 assert.equal(get('images').children.length,1);
 assert.equal(selected.textContent,'Selected 0 / 32');
 assert(get('files-draft').hidden);
 assert.equal(scope.value,'changes');
 assert.deepEqual(calls,[['codex_ide_preview',{lease:1,path:'kept.png'}]]);
});

test('visible selection respects the page, filter and 32-file limit, preserving earlier picks first',()=>{
 const h=transcriptHarness(),{api,get}=h;
 const entries=Array.from({length:64},(_,i)=>message(80-i,'src/file'+i+'.rs:'+ (i+1)));
 get('open').click();api.render(view({entries}));get('files-toggle').click();
 const filter=get('files-filter'), selected=get('files-selected');
 filter.value='FILE0';filter.handlers.input();
 get('files-select').click();
 filter.value='';filter.handlers.input();
 get('files-select').click();
 assert.equal(selected.textContent,'Selected 32 / 32');
 assert(get('files-select').disabled && fileAt(get,31).pick.disabled);
 fileAt(get,31).pick.click();
 selected.click();assert.equal(get('files-list').children.length,32);
 assert.equal(fileAt(get).preview.textContent,'src/file0.rs:1');
 assert.equal(fileAt(get,31).preview.textContent,'src/file33.rs:34');
 fileAt(get,1).pick.click();
 assert.equal(get('files-list').children.length,31);
 assert(key(h,'Escape',selected));assert(!get('files-filters').hidden);
 fileAt(get,31).pick.click();
 get('files-insert').click();
 const paths=[0,...Array.from({length:31},(_,i)=>62-i)];
 assert.equal(get('input').value,paths.map(n=>'- src/file'+n+'.rs:'+(n+1)).join('\n'));
 assert(selected.disabled);
});

test('file batch rejects stale presses, evicted or changed references and other projects and threads',()=>{
 const {api,get}=transcriptHarness();
 const a=message(7,'a.rs:1'), b=message(6,'b.rs:2'), tail=message(5,'a.rs:3');
 const render=(revision,entries,extra)=>api.render(view({thread_id:'a',revision,entries,...extra}));
 get('open').click();render(1,[a,b]);get('files-toggle').click();
 const insert=get('files-insert'), selected=get('files-selected'), select=get('files-select');
 const stale=fileAt(get).pick;
 select.handlers.pointerdown();render(2,[a,b,tail]);select.click();
 assert(selected.disabled);
 fileAt(get).previous.click();select.click();fileAt(get).next.click();
 assert.equal(selected.textContent,'Selected 2 / 32');
 insert.handlers.pointerdown();
 render(3,[message(7,'a.rs:77'),b,tail]);
 insert.click();assert.equal(get('input').value,'');
 assert.equal(selected.textContent,'Selected 1 / 32');
 selected.click();assert.equal(fileAt(get).preview.textContent,'b.rs:2');
 render(4,[a,message(9,'b.rs:2'),tail]);
 assert(selected.disabled && !get('files-filters').hidden);
 select.click();insert.handlers.pointerdown();
 render(5,[a,b],{thread_id:'b'});get('files-toggle').click();
 assert(selected.disabled);stale.click();assert(selected.disabled);
 select.click();insert.click();assert.equal(get('input').value,'');
 render(6,[a,b],{thread_id:'b',root:'/other'});get('files-toggle').click();
 assert(selected.disabled);
 select.click();insert.handlers.pointerdown();
 get('input').value='Different draft';get('input').handlers.input();insert.click();
 assert.equal(get('input').value,'Different draft');
 get('files-clear').click();assert(selected.disabled);
});

test('batch insertion is atomic at the UTF-8 limit and preserves selection during composition or overflow',()=>{
 const {api,get}=transcriptHarness();
 get('open').click();
 api.render(view({entries:[{...message(5,'Sources'),paths:['a.rs','目录/b.rs:9']}]}));
 get('files-toggle').click();get('files-select').click();
 const input=get('input'), insert=get('files-insert'), refs='\n\n- a.rs\n- 目录/b.rs:9';
 const fits='x'.repeat(65536-new TextEncoder().encode(refs).length);
 input.value='x'+fits;insert.click();
 assert.equal(input.value,'x'+fits);assert.match(get('draft-warning').textContent,/64 KiB/);
 input.value=fits;input.handlers.compositionstart();insert.click();
 assert.equal(input.value,fits);input.handlers.compositionend();
 assert.equal(get('files-selected').textContent,'Selected 2 / 32');
 insert.click();assert.equal(input.value,fits+refs);
 assert(get('files-selected').disabled);
});
test('file index deduplicates messages, filters, previews the latest line explicitly and inserts only a path',async()=>{
 const calls=[];
 const h=transcriptHarness(async(name,args)=>{
  calls.push([name,args]);assert.equal(name,'codex_ide_preview');
  return {path:'src/test.txt',line:2,mime:'text/plain',text:'intro\nsecret body\ntail'};
 });
 const {api,get,items}=h;
 const entries=[{...message(40,'changed','activity'),paths:['src/test.txt','src/main.rs'],item_type:'fileChange'},
  message(9,'See [example](/work/project/src/test.txt:2:3) and src/test.txt'),message(7,'third','user'),
  {...message(0,'tool.png','user'),paths:['pending.png']}];
 api.render(view({thread_id:'a',entries,running:true}));get('input').value='keep';
 get('files-toggle').click();
 const filter=get('files-filter'),list=get('files-list');
 assert.equal(list.children.length,2);assert(filter.focused);
 assert.equal(fileAt(get).preview.textContent,'src/test.txt:2:3');
 assert.match(fileAt(get).note.textContent,/Change.*2 messages/);
 filter.value='TEST';filter.handlers.input();assert.equal(list.children.length,1);
 fileAt(get).insert.click();assert.equal(get('input').value,'keep\n\nsrc/test.txt');
 assert(get('images').hidden);assert.deepEqual(calls,[]);
 fileAt(get).preview.click();await settle();
 assert.deepEqual(calls,[['codex_ide_preview',{lease:1,path:'/work/project/src/test.txt:2:3'}]]);
 const source=get('preview-body').children[0];
 assert.equal(source.textContent,'intro\nsecret body\ntail');
 assert.equal(source.children[1].textContent,'secret body');
 assert(get('files-pane').hidden);assert(!get('preview').hidden);
 get('preview-close').click();assert(!get('files-pane').hidden);assert.equal(filter.value,'TEST');
 fileAt(get).locate.click();assert(get('files-pane').hidden);
 assert.equal(items.children[1].dataset.contextCurrent,'true');
 assert(!get('latest').disabled);assert.equal(get('input').value,'keep\n\nsrc/test.txt');
 assert.equal(calls.length,1);
});

test('file mentions use distinct loaded messages in transcript order and preview only the chosen location',async()=>{
 const calls=[];
 const {api,get,items}=transcriptHarness(async(name,args)=>{
  calls.push([name,args]);
  return {path:'src/a.txt',mime:'text/plain',text:'first\n中😊last',line:2,column:2};
 });
 const earlier=message(95,'src/a.txt:1 and src/a.txt:2','user');
 const activity={...message(44,'Edited','activity'),item_type:'fileChange',
  paths:['./src/a.txt','/work/project/src/a.txt:2:2']};
 const latest=message(7,'Read src/a.txt');
 api.render(view({entries:[earlier,activity,activity,latest,message(0,'src/a.txt:8','user')]}));
 get('files-toggle').click();
 const f=fileAt(get);
 assert.equal(f.note.textContent,'Change · 3 messages');
 assert.equal(f.preview.textContent,'src/a.txt');
 assert.equal(f.position.textContent,'3 / 3');
 assert(f.next.disabled && !f.previous.disabled);
 f.next.click();assert.equal(f.position.textContent,'3 / 3');
 f.previous.click();
 assert.equal(f.position.textContent,'2 / 3');
 assert.equal(f.preview.textContent,'src/a.txt:2:2');
 assert.equal(f.preview.attributes['aria-label'],'Preview src/a.txt:2:2');
 assert(!f.previous.disabled && !f.next.disabled);
 assert(!items.children[1].open && !get('files-pane').hidden);
 f.insert.click();
 assert.equal(get('input').value,'src/a.txt');assert.deepEqual(calls,[]);
 f.preview.click();await settle();
 assert.deepEqual(calls,[['codex_ide_preview',{lease:1,path:'/work/project/src/a.txt:2:2'}]]);
 assert.equal(get('preview-body').children[0].children.find(n=>n.className?.endsWith('hit-active')).textContent,'😊');
 get('preview-close').click();
 assert.equal(fileAt(get).position.textContent,'2 / 3');
 fileAt(get).locate.click();
 assert(items.children[1].open);assert.equal(items.children[1].dataset.contextCurrent,'true');
 get('files-toggle').click();
 fileAt(get).previous.click();fileAt(get).previous.click();
 assert(fileAt(get).previous.disabled && !fileAt(get).next.disabled);
 assert.equal(fileAt(get).position.textContent,'1 / 3');
 fileAt(get).locate.click();
 assert.equal(items.children[0].dataset.questionCurrent,'true');
 assert.equal(get('input').value,'src/a.txt');assert.equal(calls.length,1);
});

test('file selection follows new messages until chosen, survives filtering and paging, and resets on eviction',()=>{
 const {get,api,items}=transcriptHarness();
 const render=(revision,entries,thread_id='a')=>api.render(view({revision,thread_id,entries,running:true}));
 const a=message(90,'src/a.rs:1'), b=message(20,'src/a.rs:2'), c=message(10,'src/a.rs:3');
 const earlier=message(99,'src/a.rs:9'),d=message(2,'src/a.rs:4');
 render(1,[a]);get('files-toggle').click();
 assert.equal(fileAt(get).previous,undefined);assert.equal(fileAt(get).note.textContent,'1 message');
 render(2,[a,b]);render(3,[a,b,c]);
 const f=fileAt(get);
 assert.equal(f.preview.textContent,'src/a.rs:3');
 f.previous.click();assert.equal(f.preview.textContent,'src/a.rs:2');
 render(4,[earlier,a,b,c,d]);
 assert.equal(fileAt(get).previous,f.previous);
 assert.equal(f.position.textContent,'3 / 5');
 assert.equal(f.preview.textContent,'src/a.rs:2');
 const filter=get('files-filter');
 filter.value='missing';filter.handlers.input();
 f.next.click();f.preview.click();f.insert.click();f.locate.click();
 assert(!get('files-pane').hidden);assert.equal(get('input').value,'');
 render(5,[earlier,a,message(b.id,'src/a.rs:22:5'),c,d]);
 filter.value='';filter.handlers.input();
 assert.equal(fileAt(get).preview.textContent,'src/a.rs:22:5');
 fileAt(get).locate.click();assert.equal(items.children[2].dataset.contextCurrent,'true');
 get('files-toggle').click();
 const stale=fileAt(get);
 render(6,[a,c,d]);
 assert.equal(fileAt(get).position.textContent,'3 / 3');assert.equal(fileAt(get).preview.textContent,'src/a.rs:4');
 stale.previous.click();stale.insert.click();stale.preview.click();stale.locate.click();
 assert(!get('files-pane').hidden);assert.equal(get('input').value,'');
 fileAt(get).previous.click();fileAt(get).next.click();
 render(7,[a,c,d,earlier]);
 assert.equal(fileAt(get).position.textContent,'3 / 4');
 assert.equal(fileAt(get).preview.textContent,'src/a.rs:4');
 render(8,[a,c,d,earlier],'other');get('files-toggle').click();
 assert.equal(fileAt(get).position.textContent,'4 / 4');
});

test('each file keeps its own mention and an unchanged count never hides a revised reference',()=>{
 const {get,api,items}=transcriptHarness();
 const first={...message(12,'Changed','activity'),item_type:'fileChange',paths:['a.rs:1']};
 const latest=message(2,'a.rs:3 b.rs:4');
 const render=(revision,other)=>api.render(view({revision,entries:[first,other,latest]}));
 render(1,message(4,'b.rs:2'));get('files-toggle').click();
 const a=fileAt(get),b=fileAt(get,1);
 a.previous.click();
 assert.equal(a.preview.textContent,'a.rs:1');assert.equal(b.preview.textContent,'b.rs:4');
 render(2,message(4,'b.rs:7'));
 b.previous.click();assert.equal(b.preview.textContent,'b.rs:7');
 const scope=get('files-scope');
 scope.value='changes';scope.handlers.change();
 assert.equal(get('files-list').children.length,1);
 assert.equal(fileAt(get).preview.textContent,'a.rs:1');
 scope.value='all';scope.handlers.change();
 assert.equal(fileAt(get,1).preview.textContent,'b.rs:7');
 render(3,message(5,'b.rs:7'));
 assert.equal(fileAt(get,1).preview.textContent,'b.rs:4');
 fileAt(get,1).locate.click();assert.equal(items.children[2].dataset.contextCurrent,'true');
});

test('source columns highlight one Unicode character and fall back to the full line if missing',async()=>{
 let column=2;
 const text='first\r\n中😊a\r\nlast';
 const {api,get}=harness(async()=>({path:'test.txt',mime:'text/plain',text,line:2,column}));
 api.render(view({entries:[message(1,'test.txt:2:2')]}));
 const button=get('entries').children[0].querySelectorAll('.codex-ide-path')[0];
 for(const [target,expected] of [[2,'😊'],[3,'a'],[1,'中'],[4,'中😊a'],[null,'中😊a']]){
  column=target;button.click();await settle();
  const source=get('preview-body').children[0];
  assert.equal(source.textContent,text);
  assert.equal(source.children.find(n=>n.className?.endsWith('hit-active'))?.textContent,expected);
  assert.equal(get('preview-title').textContent,'test.txt:2'+(column?':'+column:''));
 }
});

test('file actions survive irrelevant streaming, reject stale references and open only the requested activity',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const entries=[{...message(1,'file','activity'),paths:['src/first.rs'],item_type:'fileChange'},
  {...message(2,'browse','activity'),paths:['src/second.rs']},message(3,'reply')];
 const render=(revision,entries,thread_id='a')=>api.render(view({thread_id,revision,entries}));
 render(1,entries);find(h,'browse');
 get('files-toggle').click();const stale=fileAt(get);
 render(2,[...entries.slice(0,2),message(3,'reply grew')]);
 assert.equal(fileAt(get).insert,stale.insert);
 render(3,[entries[0],entries[2]]);
 stale.insert.click();stale.locate.click();stale.preview.click();assert.equal(get('input').value,'');
 assert(!get('files-pane').hidden);
 const filter=get('files-filter');
 filter.value='missing';filter.handlers.input();assert.match(get('files-status').textContent,/No matching/);
 assert(key(h,'Escape',filter));assert.equal(filter.value,'');
 assert.equal(get('find').value,'browse');
 fileAt(get).locate.click();
 assert(items.children[0].open);assert.equal(items.children[0].dataset.contextCurrent,'true');
 assert.equal(get('find').value,'');
 get('files-toggle').click();const first=fileAt(get);
 filter.value='first';filter.handlers.input();
 render(4,entries,'b');
 assert(get('files-pane').hidden);assert(!filter.value);
 get('files-toggle').click();first.insert.click();first.preview.click();
 assert.equal(get('input').value,'');
 get('files-scope').value='changes';get('files-scope').handlers.change();
 assert.equal(get('files-list').children.length,1);
 assert.equal(fileAt(get).preview.textContent,'src/first.rs');
});

test('large file indexes page the DOM without limiting case-insensitive filtering or leaking into other threads',()=>{
 const {get,api}=transcriptHarness();
 const entries=Array.from({length:64},(_,i)=>message(70-i,'src/file'+i+'.rs'));
 api.render(view({thread_id:'a',entries}));get('files-toggle').click();
 assert.equal(get('files-list').children.length,40);assert(!get('files-more').hidden);
 assert.equal(fileAt(get).preview.textContent,'src/file63.rs');
 get('files-more').click();assert.equal(get('files-list').children.length,64);
 assert(get('files-more').hidden);
 const filter=get('files-filter');filter.value='FILE0';filter.handlers.input();
 assert.equal(get('files-list').children.length,1);assert.equal(fileAt(get).preview.textContent,'src/file0.rs');
 api.render(view({thread_id:'b',entries:[],revision:2}));get('files-toggle').click();
 assert(!filter.value);assert.equal(get('files-list').children.length,0);
 assert.match(get('files-status').textContent,/No project files/);
});

test('changing paths leaves unrelated history, visible file actions and completed code in place',()=>{
 const {get,api,items}=transcriptHarness();
 const entries=Array.from({length:160},(_,i)=>message(i+1,'read src/file'+i+'.rs'));
 const render=(revision,tail)=>api.render(view({revision,entries:[...entries,message(161,'~~~rust\nlet n=0;\n~~~\n'+tail)]}));
 get('open').click();render(1,'src/one.rs');get('files-toggle').click();
 const old=fileAt(get,1),row=items.children[160],code=row.querySelectorAll('.codex-ide-quote-code')[0];
 const first=row.querySelectorAll('.codex-ide-path')[0];
 items.replaceChildren=()=>assert.fail('must not drop the selection in unrelated rows');
 render(2,'src/one.rs src/two.rs');
 assert.equal(row,items.children[160]);assert.equal(first,row.querySelectorAll('.codex-ide-path')[0]);
 assert.equal(old.insert,fileAt(get,2).insert);assert.equal(code,row.querySelectorAll('.codex-ide-quote-code')[0]);
 assert.equal(get('files-toggle').textContent,'Files (162)');
 const filter=get('files-filter');filter.value='two.rs';filter.handlers.input();
 old.insert.click();assert.equal(get('input').value,'');
 render(3,'src/two.rs');first.click();assert(get('preview').hidden);
 code.click();assert.match(get('input').value,/let n=0/);
});

test('after reflow follow the tail or keep the same place in a wrapped message, even before a resize callback',()=>{
 let resize;
 class ResizeObserver {constructor(cb){resize=cb;}observe(){}}
 const {api,items,get,scrollTo}=transcriptHarness(undefined,{ResizeObserver});
 const entries=Array.from({length:6},(_,i)=>message(i+1,'Message '+i));
 items.clientWidth=1000;api.render(view({entries}));assert.equal(items.scrollTop,400);
 items.clientWidth=650;items.children[1].testHeight=600;
 resize();assert.equal(items.scrollTop,900);assert(get('latest').disabled);
 scrollTo(400);assert(!get('latest').disabled);
 items.clientWidth=1000;items.children[1].testHeight=200;
 items.handlers.scroll();resize();assert.equal(items.scrollTop,200);
 items.clientWidth=650;items.children[1].testHeight=600;
 api.render(view({revision:2,entries}));resize();assert.equal(items.scrollTop,400);
 get('latest').click();items.clientHeight=100;resize();
 assert.equal(items.scrollTop,1000);assert(get('latest').disabled);
});

test('preserve the visible row through paging, live growth, eviction and hidden snapshots',()=>{
 const {api,get,items,scrollTo}=transcriptHarness();
 const entries=[message(1,'one','user'),message(2,'answer'),message(3,'two','user'),message(4,'text')];
 api.render(view({entries}));
 scrollTo(130);assert(!get('latest').disabled);
 api.render(view({revision:2,entries,approval:{token:9,kind:'command',command:'help'}}));
 assert(!get('deny').disabled);assert.equal(get('latest').dataset.unread,undefined);
 const page=[message(9,'earlier','user'),...entries];
 api.render(view({revision:3,entries:page}));
 assert.equal(items.scrollTop,230);assert.equal(get('latest').dataset.unread,undefined);
 const stream=[message(8,'earlier still','user'),...page.slice(0,-1),message(4,'long reply')];
 api.render(view({revision:4,entries:stream}));
 assert.equal(items.scrollTop,330);assert.equal(get('latest').dataset.unread,'true');
 api.render(view({revision:5,entries:stream.slice(2)}));
 assert.equal(items.scrollTop,130);
 get('question-next').click();assert.equal(items.scrollTop,200);
 scrollTo(172);assert.equal(items.children[2].dataset.questionCurrent,undefined);
 get('hide').click();items.scrollTop=0;
 api.render(view({revision:6,entries:stream}));
 get('open').click();assert.equal(items.scrollTop,372);
 get('latest').click();assert.equal(items.scrollTop,750);assert(get('latest').disabled);
 api.render(view({revision:7,entries:[...stream,message(5,'more')]}));
 assert.equal(items.scrollTop,850);assert.equal(get('latest').dataset.unread,undefined);
 scrollTo(601);scrollTo(850);assert(get('latest').disabled);
});

test('explicit navigation leaves find mode, protects drafts and clears indicators on thread changes',()=>{
 const h=transcriptHarness(),{api,get,items,scrollTo}=h;
 const entries=[message(1,'one','user'),message(2,'answer'),message(3,'two','user'),
  {...message(4,'tool','activity'),details:'hidden match'}];
 api.render(view({thread_id:'a',entries}));
 get('input').value='unsent';
 get('question-prev').click();find(h,'match');
 assert(items.children[3].open);assert.equal(items.children[2].dataset.questionCurrent,undefined);
 get('question-prev').click();assert.equal(get('find').value,'');assert(!items.children[3].open);
 assert.equal(get('input').value,'unsent');
 find(h,'one');scrollTo(0);
 api.render(view({thread_id:'a',revision:2,entries:[...entries,message(5,'new')]}));
 assert.equal(items.scrollTop,0);assert.equal(get('latest').dataset.unread,'true');
 get('latest').click();assert.equal(get('find').value,'');assert.equal(items.scrollTop,300);
 find(h,'one');assert.equal(get('find-status').textContent,'1 / 1');
 scrollTo(52);api.render(view({thread_id:'a',revision:3,entries:[...entries,message(5,'newer')]}));
 assert.equal(get('latest').dataset.unread,'true');
 api.render(view({thread_id:'b',revision:4,entries:[message(1,'other')]}));
 assert.equal(get('find').value,'');assert.equal(get('latest').dataset.unread,undefined);
 assert(get('question-prev').disabled&&get('question-next').disabled&&get('latest').disabled);
});

test('a late scroll event cannot keep a stale question selected during a live update',()=>{
 const {api,get,items}=transcriptHarness();
 const entries=[message(1,'one','user'),message(2,'answer'),message(3,'two','user'),
  message(4,'work','activity'),message(5,'notice','notice')];
 api.render(view({entries}));
 get('question-prev').click();assert.equal(items.scrollTop,200);
 items.scrollTop=145;
 api.render(view({revision:2,entries:entries.map(row=>row.id===4?{...row,details:'output'}:row)}));
 assert.equal(get('latest').dataset.unread,'true');
 assert.equal(items.scrollTop,145);assert.equal(items.children[2].dataset.questionCurrent,undefined);
 get('question-next').click();assert.equal(items.scrollTop,200);
 for(let i=0;i<5;i++){items.scrollTop++;items.handlers.scroll();}
 assert.equal(items.children[2].dataset.questionCurrent,undefined);
 get('question-prev').click();assert.equal(items.scrollTop,200);
 items.scrollTop=300;
 api.render(view({revision:3,entries:[...entries,message(6,'more')]}));
 assert.equal(items.scrollTop,400);assert(get('latest').disabled);
});

test('when WebKit defers scroll events, an unchanged visible poll updates navigation without extra calls',async t=>{
 const calls=[];
 const {api,get,items}=transcriptHarness(async name=>{calls.push(name);return null;});
 get('open').click();
 api.render(view({entries:[message(1,'one','user'),message(2,'text'),message(3,'two','user'),message(4,'reply')]}));
 get('question-prev').click();assert.equal(items.children[2].dataset.questionCurrent,'true');
 items.scrollTop=25;
 t.mock.timers.tick(100);await settle();
 assert.deepEqual(calls,['codex_ide_snapshot']);
 assert.equal(items.children[2].dataset.questionCurrent,undefined);
 assert(!get('question-next').disabled);
 items.scrollTop=200;
 t.mock.timers.tick(100);await settle();
 assert(get('latest').disabled);
});

test('clearing search returns to its own reading anchor across eviction and simultaneous paging',()=>{
 const h=transcriptHarness(),{api,get,items,scrollTo}=h;
 const entries=[message(1,'one','user'),message(2,'needle'),message(3,'two','user'),
  message(4,'reply'),message(5,'three','user')];
 api.render(view({entries}));
 scrollTo(222);find(h,'needle');scrollTo(100);
 const trimmed=[...entries.slice(1),message(6,'streaming')];
 api.render(view({revision:2,entries:trimmed}));
 assert.equal(items.scrollTop,0);
 get('find-clear').click();assert.equal(items.scrollTop,122);
 find(h,'needle');scrollTo(0);
 const changed=[entries[0],trimmed[0],message(7,'long reply'),...trimmed.slice(1,-1),message(6,'long reply')];
 api.render(view({revision:3,entries:changed}));
 assert.equal(items.scrollTop,100);
 find(h,'missing');assert.equal(items.scrollTop,672);
 get('find-clear').click();assert.equal(items.scrollTop,672);
});

test('Ctrl+V attaches clipboard bytes to this draft, preserves text paste and requires explicit send',async t=>{
 const url='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
 const original=globalThis.FileReader;
 t.after(()=>{globalThis.FileReader=original;});
 globalThis.FileReader=class { readAsDataURL(file){this.result=file.url;this.onload();} };
 const sent=[];
 const h=harness(async(name,args)=>{sent.push(args.operation);return view({revision:2,thread_id:'a',running:true});});
 h.api.render(view({thread_id:'a'}));
 const paste=h.get('input').handlers.paste;
 await paste({clipboardData:{files:[]},preventDefault(){assert.fail('text paste intercepted');}});
 let prevented=0;
 const event={clipboardData:{files:[{url,type:'image/png',size:68}]},preventDefault(){prevented++;}};
 await paste(event);
 await paste({clipboardData:{items:[{kind:'file',getAsFile:()=>event.clipboardData.files[0]}]},preventDefault(){prevented++;}});
 assert.equal(prevented,2);assert.equal(h.get('images').children.length,1);
 assert.equal(sent.length,0);
 h.get('images').children[0].children[0].click();
 assert(h.get('images').hidden);
 await paste(event);await submit(h);
 assert.deepEqual(sent,[{action:'sendimages',thread:'a',images:[{paste:url}],text:''}]);
});

test('a late paste cannot cross threads and permission requests carry the displayed revision',async t=>{
 const original=globalThis.FileReader;
 t.after(()=>{globalThis.FileReader=original;});
 let finish;
 globalThis.FileReader=class {readAsDataURL(){finish=()=>{this.result='data:image/png;base64,test';this.onload();};}};
 const actions=[];
 const h=harness(async(name,args)=>{actions.push(args.operation);return view({revision:3,thread_id:'b',permission:'readOnly'});});
 h.api.render(view({thread_id:'a'}));
 const pending=h.get('input').handlers.paste({clipboardData:{files:[{size:32,type:'image/png'}]},preventDefault(){}});
 h.api.render(view({revision:2,thread_id:'b'}));
 finish();await pending;
 assert(h.get('images').hidden);
 h.get('permission').value='readOnly';
 h.get('permission').handlers.change();await settle();
 assert.deepEqual(actions,[{action:'permission',mode:'readOnly',revision:2}]);
 assert.equal(h.get('permission').value,'readOnly');
});

function noteHarness(invoke) {
 const h=transcriptHarness(invoke),{api,get}=h;
 const change=(id,path,details='+ current')=>({...message(id,'Edit','activity'),status:'completed',
   item_type:'fileChange',paths:[path],details});
 const render=(revision,entries,extra={})=>api.render(view({revision,entries,thread_id:'review',running:true,
   approval:{token:12,kind:'file',text:'File approval'},...extra}));
 const annotate=(index=0)=>get('files-list').children[index].querySelectorAll('.codex-ide-file-annotate')[0];
 const type=text=>{get('files-note-input').value=text;get('files-note-input').handlers.input();};
 const filterNotes=()=>{get('files-scope').value='notes';get('files-scope').handlers.change();};
 const save=(text,index=0)=>{annotate(index).click();type(text);get('files-note-save').click();};
 get('open').click();
 return {...h,change,render,annotate,type,filterNotes,save};
}

test('conversation filters combine parked status with a literal title or ID without exposing draft or note text',()=>{
 const calls=[];
 const {get,render,change,save}=noteHarness(async name=>calls.push(name));
 const threads=[
  {id:'a-101',title:'[API] @draft orders'},
  {id:'b-102',title:'Review only'},
  {id:'c-103',title:'@review 字段'},
  {id:'d-104',title:'@reviewed'},
  {id:'e-105',title:'@drafts and @review+ @work @both'}
 ];
 const dropdown=get('threads'),filter=get('thread-filter'),input=get('input');
 const visit=(revision,thread_id)=>render(revision,[change(7,'shared.rs')],{thread_id,threads,running:false,approval:null});
 const search=value=>{
  filter.value=value;filter.handlers.input();
  return dropdown.children.slice(1).map(option=>option.value);
 };
 visit(1,'a-101');get('files-toggle').click();save('private observation');input.value='secret draft';
 visit(2,'b-102');get('files-toggle').click();fileAt(get).mark.click();
 visit(3,'c-103');input.value='another private message';
 visit(4,'d-104');input.value='keep this live draft';
 assert.deepEqual(search('  @ReVieW  '),['a-101','b-102']);
 assert.equal(dropdown.children[1].textContent,'Draft · Review · [API] @draft orders');
 assert.equal(dropdown.value,'');
 assert.deepEqual(search('@DRAFT'),['a-101','c-103']);
 assert.deepEqual(search(' @WoRk '),['a-101','b-102','c-103']);
 assert.deepEqual(search('@work　字段'),['c-103']);
 assert.deepEqual(search('@both'),['a-101']);
 assert.deepEqual(search('@BOTH orders'),['a-101']);
 assert.deepEqual(search('@both B-102'),[]);
 assert.deepEqual(search('@work private'),[]);
 assert.deepEqual(search('@both secret'),[]);
 assert.deepEqual(search('@@WORK'),['e-105']);
 assert.deepEqual(search('@@both'),['e-105']);
 assert.deepEqual(search('@draft  10'),['a-101','c-103']);
 assert.deepEqual(search('@review\tB-102 '),['b-102']);
 assert.deepEqual(search('@review　[api]'),['a-101']);
 assert.deepEqual(search('@review @draft'),['a-101']);
 assert.deepEqual(search('@draft @review'),['c-103']);
 assert.deepEqual(search('@@DRAFT orders'),['a-101']);
 assert.deepEqual(search('@@review 字'),['c-103']);
 assert.deepEqual(search('@drafts'),['e-105']);
 assert.deepEqual(search('@review+'),['e-105']);
 assert.deepEqual(search('@reviewed'),['d-104']);assert.equal(dropdown.value,'d-104');
 for(const value of ['@review private','@draft secret','keep this','@draft .*','@review z-100']){
  assert.deepEqual(search(value),[]);
  assert.equal(dropdown.children[0].textContent,'Matching conversations (0)');
  assert.equal(dropdown.value,'');
  assert(!get('new').hidden && !get('new').disabled);
 }
 assert.equal(input.value,'keep this live draft');assert.deepEqual(calls,[]);
 assert.deepEqual(search('  '),threads.map(thread=>thread.id));
 assert.equal(dropdown.value,'d-104');
 visit(5,'a-101');assert.equal(input.value,'secret draft');
});

test('conversation status filters update when switching owners and preserve stable options between polls',async()=>{
 const calls=[];
 const threads=[{id:'a',title:'One'},{id:'b',title:'Two'}];
 const {get,api,change,save}=noteHarness(async(name,args)=>{
  calls.push(args.operation);
  return state(4,'a');
 });
 const state=(revision,thread_id)=>view({revision,thread_id,threads,entries:[change(2,'a.rs')]});
 const filter=get('thread-filter'),dropdown=get('threads'),input=get('input');
 api.render(state(1,'a'));get('files-toggle').click();save('waiting');input.value='first draft';
 api.render(state(2,'b'));get('files-toggle').click();fileAt(get).mark.click();
 filter.value='@review';filter.handlers.input();
 const before=dropdown.children[1];
 assert.equal(before.value,'a');
 api.render(state(3,'b'));assert.equal(before,dropdown.children[1]);
 dropdown.value='a';await dropdown.handlers.change();
 assert.deepEqual(calls,[{action:'resume',thread:'a'}]);
 assert.equal(input.value,'first draft');assert.equal(filter.value,'@review');
 assert.equal(dropdown.value,'');assert.equal(dropdown.children[1].value,'b');
 filter.value='@draft';filter.handlers.input();assert.equal(dropdown.children.length,1);
 api.render(state(5,'b'));assert.equal(dropdown.children[1].value,'a');
 api.render(state(6,'a'));input.value='';
 api.render(state(7,'b'));assert.equal(dropdown.children.length,1);
 api.render(view({revision:8,thread_id:'a',threads,root:'/another'}));
 assert.equal(filter.value,'');assert.equal(dropdown.value,'a');
 assert.equal(dropdown.children[1].textContent,'One');
});

test('New conversation restores the unsent draft with a hidden active owner and a late action receipt',async()=>{
 let resolve;
 const calls=[];
 const {api,get}=harness((name,args)=>new Promise(done=>{calls.push(args.operation);resolve=done;}));
 const threads=[{id:'a',title:'订单查询'}],input=get('input'),filter=get('thread-filter');
 const state=(revision,thread_id)=>view({revision,thread_id,threads});
 api.render(state(1,null));input.value='new draft';input.setSelectionRange(1,4);
 api.render(state(2,'a'));input.value='existing draft';
 filter.value='@review 订单';filter.handlers.input();
 assert.equal(get('threads').value,'');assert(!get('new').disabled);
 get('new').click();
 api.render(state(3,'a'));assert(input.disabled);assert.equal(input.value,'existing draft');
 api.render(state(4,null));resolve(state(2,'a'));await settle();
 assert.equal(input.value,'new draft');assert.equal(input.selectionStart,1);assert.equal(input.selectionEnd,4);
 assert.equal(filter.value,'@review 订单');assert.deepEqual(calls,[{action:'new'}]);
 api.render(state(5,'a'));assert.equal(input.value,'existing draft');
});

test('native menu selection keeps the displayed thread ID through a background reorder',async t=>{
 const a={id:'a',title:'订单 [A]'},b={id:'b',title:'订单 [B]'};
 const calls=[];
 const state=(revision,threads,thread_id=null)=>view({revision,threads,thread_id});
 const {api,get}=harness(async(name,args)=>{
  if(name==='codex_ide_snapshot')return null;
  calls.push(args.operation);return state(6,[a,b],'a');
 },{CSS:{supports:selector=>selector==='selector(select:open)'}});
 const menu=get('threads');
 let open=false;
 menu.matches=selector=>selector===':open'&&open;
 get('open').click();
 api.render(state(1,[a,b]));
 open=true;api.render(state(2,[b,a]));
 assert.equal(menu.children[1].value,'a');
 // Cancel the menu. The next unchanged poll must apply the pending order.
 open=false;t.mock.timers.tick(100);await settle();
 assert.equal(menu.children[1].value,'b');
 open=true;api.render(state(3,[a]));
 open=false;menu.value=menu.children[1].value;await menu.handlers.change();
 assert.deepEqual(calls,[]);assert.equal(menu.children[1].value,'a');
 api.render(state(4,[a,b]));
 open=true;api.render(state(5,[b,a]));
 open=false;menu.value=menu.children[1].value;await menu.handlers.change();
 assert.deepEqual(calls,[{action:'resume',thread:'a'}]);
 open=true;api.render(state(7,[a,b],'b'));
 open=false;menu.value='a';await menu.handlers.change();
 assert.equal(calls.length,1);assert.equal(menu.value,'b');
});

test('older WebKit keeps native menu indices stable while ordinary select focus still allows refresh',async t=>{
 const a={id:'a'},b={id:'b'},calls=[];
 const state=(revision,threads,thread_id=null)=>view({revision,threads,thread_id});
 const {api,get,document}=harness(async(name,args)=>{
  if(name==='codex_ide_snapshot')return null;
  calls.push(args.operation);return state(5,[b,a],'a');
 },{CSS:{supports:()=>false}});
 const menu=get('threads');
 menu.matches=()=>assert.fail('unsupported :open selector');
 let focused=true;
 document.hasFocus=()=>focused;
 get('open').click();
 api.render(state(1,[b,a]));
 document.activeElement=menu;
 api.render(state(2,[a,b]));assert.equal(menu.children[1].value,'a');
 focused=false;api.render(state(3,[b,a]));assert.equal(menu.children[1].value,'a');
 focused=true;t.mock.timers.tick(100);await settle();
 assert.equal(menu.children[1].value,'b');
 // Native activation reports the old index before focus returns to the page.
 focused=false;api.render(state(4,[a,b]));menu.value=menu.children[2].value;
 await menu.handlers.change();
 focused=true;t.mock.timers.tick(100);await settle();
 assert.deepEqual(calls,[{action:'resume',thread:'a'}]);
 assert.equal(menu.value,'a');
});

test('retry after the only review or draft match failed keeps the filter, active draft and unresolved note',async()=>{
 for(const keyword of ['@review','@draft 订单']){
  const calls=[],threads=[{id:'a',title:'订单查询'},{id:'b',title:'Billing'}];
  let current;
  const {api,get,change,save,annotate}=noteHarness(async(name,args)=>{
   calls.push(args.operation);
   return current; // Native IPC can acknowledge the queue before a new snapshot.
  });
  const render=(revision,thread_id,entries,extra={})=>{
   current=view({revision,thread_id,entries,threads,...extra});api.render(current);
  };
  const toggle=get('files-toggle'),filter=get('thread-filter'),menu=get('threads');
  const retry=get('retry-history'),input=get('input'),a=change(2,'shared.rs');
  render(1,'a',[a]);toggle.click();save('Check page two');
  input.value='keep A';input.setSelectionRange(2,5);
  render(2,'b',[]);input.value='keep B';filter.value=keyword;filter.handlers.input();
  assert.equal(menu.children.length,2);menu.value='a';await menu.handlers.change();
  render(3,'a',[],{ready:false});assert(retry.hidden);
  render(4,'a',[],{error:'History failed'});
  assert(!retry.hidden && !retry.disabled);assert.equal(menu.children.length,1);
  assert.equal(input.value,'keep A');assert.equal(filter.value,keyword);
  retry.handlers.pointerdown();
  render(5,'a',[],{error:'History failed'});
  retry.handlers.click({detail:1});assert.equal(calls.length,1);
  retry.click();await settle();
  assert(retry.disabled && get('send').disabled);
  retry.click();await settle();
  assert.deepEqual(calls,[{action:'resume',thread:'a'},{action:'resume',thread:'a'}]);
  render(6,'a',[],{ready:false});render(7,'a',[{...a,id:15}]);
  assert(retry.hidden);assert.equal(filter.value,keyword);assert.equal(input.value,'keep A');
  assert.equal(input.selectionStart,2);assert.equal(input.selectionEnd,5);
  toggle.click();assert.equal(annotate().textContent,'Check note');
  render(8,'b',[]);assert.equal(input.value,'keep B');
 }
});

test('returning to a conversation restores only its saved review across rekeyed entries',()=>{
 const {get,change,render,annotate,type,save,filterNotes}=noteHarness();
 const a=change(1,'lib.rs','Edit\n--- lib.rs [update]\n+ current');
 const threads=[{id:'review',title:'Alpha'},{id:'b',title:'Beta'}];
 const dropdown=get('threads'),toggle=get('files-toggle'),draft=get('files-followup');
 render(1,[a],{threads});toggle.click();
 fileAt(get).mark.click();fileAt(get).pick.click();
 save('Alpha only');filterNotes();
 draft.handlers.pointerdown();
 const oldMark=fileAt(get).mark,oldEdit=annotate();
 oldEdit.click();type('unfinished');
 render(2,[a],{thread_id:'b',threads});toggle.click();
 assert.equal(dropdown.children[1].textContent,'Review · Alpha');
 assert.equal(get('files-note-input').value,'');assert(get('files-editor').hidden);
 assert.equal(get('files-progress').textContent,'0 / 1 reviewed');
 assert(!get('files-list').textContent.includes('Alpha only'));
 assert.equal(annotate().textContent,'Add note');
 save('Beta only');
 render(3,[{...a,id:18}],{threads});toggle.click();
 oldEdit.click();oldMark.click();draft.handlers.click({detail:1});
 assert.equal(get('input').value,'');assert(get('files-editor').hidden);
 assert.equal(get('files-scope').value,'all');assert(get('files-selected').disabled);
 assert.equal(dropdown.children[1].textContent,'Alpha');
 assert.equal(dropdown.children[2].textContent,'Review · Beta');
 assert.equal(get('files-progress').textContent,'1 / 1 reviewed');
 assert.equal(annotate().textContent,'Edit note');
 draft.click();assert(get('input').value.endsWith('Alpha only'));
 assert(!get('input').value.includes('Beta only'));
 render(4,[{...a,id:19}],{thread_id:'b'});toggle.click();
 assert.equal(get('files-progress').textContent,'0 / 1 reviewed');
 annotate().click();assert.equal(get('files-note-input').value,'Beta only');
});

test('a missing, partial, unfinished or revised change cannot silently restore review progress',()=>{
 for(const [before,after] of [
  [{},{text:'Renamed'}],[{},{details:'+ next'}],[{},{status:'inProgress'}],
  [{},{paths:['lib.rs','../hidden']}],[{},{paths:['./lib.rs']}],
  ...[{status:'inProgress'},{status:'failed'},{paths:['lib.rs',null]},{details:''},{details:'+'+'x'.repeat(24*1024)},
      {details:'--- lib.rs\n+ clipped…'},{details:'clipped…\n\n--- another.rs\n+ text'},
      {details:'Edit\n--- lib.rs [update]'},{details:'Edit\n--- lib.rs [update]\n\n--- second.rs\n+ text'},
      {details:'Edit\n--- first.rs\n+ text\n\n--- lib.rs [update]'},{details:'Edit\n'},
      {text:'文件 1 · 差异预览已达上限'},{text:'文件 25 · 仅统计前 24 项'},
      {text:'文件 14 · 仅索引前 24 个路径'}].map(patch=>[patch,patch])
 ]){
  const {get,change,render,save,annotate}=noteHarness();
  const a={...change(1,'lib.rs'),...before},b={...a,...after};
  render(1,[a]);get('files-toggle').click();save('keep this');fileAt(get).mark.click();
  render(2,[],{thread_id:'other'});
  render(3,[b]);get('files-toggle').click();
  assert.equal(get('files-progress').textContent,'0 / 1 reviewed');
  assert.equal(annotate().textContent,'Check note');
  assert(get('files-followup').disabled);
  render(4,[],{thread_id:'other'});
  render(5,[a]);get('files-toggle').click();
  assert.equal(annotate().textContent,'Check note');
  annotate().click();assert.equal(get('files-note-input').value,'keep this');
 }
});

test('bounded evidence charges shared diffs once and keeps excess notes for manual review',()=>{
 const {get,change,render,save,filterNotes,annotate}=noteHarness();
 // 85 such rows fit the two-million-unit budget. The 86th does not.
 const entries=Array.from({length:86},(_,i)=>change(i+1,i+'.rs','+'.repeat(24*1024-16)));
 entries.at(-1).paths.push('shared.rs');
 render(1,entries);get('files-toggle').click();
 get('files-scope').value='unreviewed';get('files-scope').handlers.change();
 for(let i=0;i<87;i++){
  if(i===86)save('older change');
  fileAt(get).mark.click();
 }
 render(2,[],{thread_id:'b'});render(3,entries);get('files-toggle').click();
 assert.equal(get('files-progress').textContent,'86 / 87 reviewed');
 filterNotes();assert.equal(annotate().textContent,'Check note');
 assert(get('files-list').textContent.includes('older change'));
});

test('only the first ready page restores reviews, including after interrupted loading',()=>{
 const {get,change,render,save,annotate,filterNotes}=noteHarness();
 const a=change(1,'a.rs'),b=change(2,'b.rs'),toggle=get('files-toggle');
 render(1,[a,b]);toggle.click();save('b');fileAt(get).mark.click();fileAt(get,1).mark.click();
 render(2,[],{thread_id:null});render(3,[],{ready:false});
 get('close').click();assert(get('discard').open);get('keep').click();
 render(4,[],{thread_id:'other'});render(5,[],{ready:false});
 toggle.click();assert(get('files-notes').hidden);
 render(6,[{...a,id:4},{...b,id:5}]);
 assert.equal(get('files-progress').textContent,'2 / 2 reviewed');
 assert.equal(annotate().textContent,'Edit note');
 render(7,[],{thread_id:'other'});render(8,[],{ready:false});render(9,[],{has_more_turns:true});
 toggle.click();filterNotes();
 assert.match(get('files-note-count').textContent,/1 to check/);
 assert.match(get('files-list').textContent,/Change no longer loaded/);
 render(10,[a,b]);
 assert.equal(get('files-progress').textContent,'0 / 2 reviewed');
 assert.equal(annotate().textContent,'Check note');
 assert(get('files-followup').disabled);annotate().click();
 get('files-note-save').click();assert(!get('files-followup').disabled);
});

test('the review cache holds eight inactive conversations and evicts least recently used first',()=>{
 const {get,change,render,save,annotate}=noteHarness();
 let revision=0;
 const visit=i=>{
  render(++revision,[change(revision,'same.rs')],{thread_id:'t'+i});
  get('files-toggle').click();
 };
 for(let i=0;i<9;i++){visit(i);save('question '+i);fileAt(get).mark.click();}
 visit(0);assert.equal(get('files-progress').textContent,'1 / 1 reviewed');
 assert(get('files-list').textContent.includes('question 0'));
 visit(9);save('question 9');
 visit(1);assert.equal(annotate().textContent,'Add note');
 assert.equal(get('files-progress').textContent,'0 / 1 reviewed');
 visit(0);assert.equal(annotate().textContent,'Edit note');
 visit(8);assert(get('files-list').textContent.includes('question 8'));
});

test('new conversations do not inherit a review and successful archive forgets only its owner',async()=>{
 let receipt;
 const actions=[];
 const {get,api,change,save,annotate}=noteHarness(async(name,args)=>{
  actions.push(args.operation.action);
  return receipt;
 });
 const show=(revision,thread_id,extra={})=>{
  receipt=view({revision,thread_id,entries:[change(3,'a.rs')],...extra});
  api.render(receipt);
 };
 const toggle=get('files-toggle');
 show(1,'a',{threads:[{id:'a'}]});toggle.click();save('A');
 await get('threads').handlers.change(); // Selecting the current thread avoids reloading it.
 get('new').click();await settle();
 show(2,null);toggle.click();assert(get('files-notes').hidden);save('temporary');
 show(3,'b');toggle.click();assert(get('files-notes').hidden);save('B');
 get('archive').click();await settle();
 show(4,'b',{error:'could not archive'});
 show(5,null);toggle.click();assert(get('files-notes').hidden);
 show(6,'b');toggle.click();assert.equal(annotate().textContent,'Edit note');
 get('archive').click();await settle();
 show(7,'b',{ready:false});show(8,null);show(9,'b');toggle.click();
 assert.equal(annotate().textContent,'Add note');
 show(10,'a');toggle.click();annotate().click();
 assert.equal(get('files-note-input').value,'A');
 assert.deepEqual(actions,['new','archive','archive']);
});

test('a failed first history page can be retried without automatically confirming the missing note',async()=>{
 const actions=[],thread_id='review',threads=[{id:thread_id}];
 const {get,render,save,change,annotate}=noteHarness(async(name,args)=>{
  actions.push(args.operation);
  return view({revision:4,thread_id,threads,ready:false});
 });
 const a=change(1,'a.rs');
 render(1,[a]);get('files-toggle').click();save('prior');
 render(2,[],{thread_id:'b'});
 render(3,[],{threads,error:'unable to load history',running:false,approval:null});
 assert.equal(get('threads').value,'');
 get('threads').value=thread_id;
 await get('threads').handlers.change();assert.deepEqual(actions,[{action:'resume',thread:thread_id}]);
 render(5,[a]);get('files-toggle').click();
 assert.equal(annotate().textContent,'Check note');
});

test('project changes and closing or losing a lease purge parked reviews',async t=>{
 const {get,api,change,render,save,annotate}=noteHarness(async name=>{
  if(name==='codex_ide_snapshot')throw Error('The Codex workspace changed.');
 });
 const a=change(1,'a.rs'),toggle=get('files-toggle');
 render(1,[a]);toggle.click();save('secret');
 render(2,[a],{thread_id:'b'});toggle.click();save('other');
 render(3,[a],{thread_id:'b',root:'/another'});toggle.click();assert(get('files-notes').hidden);
 render(4,[a]);toggle.click();assert.equal(annotate().textContent,'Add note');
 save('secret');render(5,[],{thread_id:'b'});get('close').click();
 assert(get('discard').open);await get('discard-close').click();
 get('open').click();
 api.render({...view({entries:[a],thread_id:'review'}),lease:2});toggle.click();
 assert.equal(annotate().textContent,'Add note');
 save('secret');api.render({...view({revision:2,thread_id:'b',threads:[{id:'review'}]}),lease:2});
 assert.match(get('threads').textContent,/Review ·/);
 t.mock.timers.tick(100);await settle();
 assert(!get('threads').textContent.includes('Review ·'));
 assert(toggle.disabled);await get('close').click();assert(!get('discard').open);
});

test('closing protects hidden note edits and saved notes even with an empty composer',async()=>{
 const calls=[];
 const {get,change,render,annotate,type}=noteHarness(async name=>{calls.push(name);});
 render(1,[change(5,'a.rs')]);get('files-toggle').click();
 annotate().click();type('Keep my question');get('files-close').click();
 get('close').click();assert(get('discard').open);assert.deepEqual(calls,[]);
 get('keep').click();get('files-toggle').click();
 assert.equal(get('files-note-input').value,'Keep my question');
 get('files-note-save').click();render(2,[]);
 get('close').click();assert(get('discard').open);assert.deepEqual(calls,[]);
 get('keep').click();assert.match(get('files-note-count').textContent,/1 to check/);
 get('close').click();await get('discard-close').click();
 assert.deepEqual(calls,['codex_ide_close']);assert(get('files-notes').hidden);
});

test('a blank new note does not block closing a clean session',async()=>{
 const calls=[];
 const {get,change,render,annotate}=noteHarness(async name=>{calls.push(name);});
 render(1,[change(5,'a.rs')]);get('files-toggle').click();annotate().click();
 await get('close').click();
 assert(!get('discard').open);assert.deepEqual(calls,['codex_ide_close']);
});

test('multiline notes follow changed paths, append in save order without disturbing draft locations or approvals',()=>{
 const {get,change,render,save,annotate,filterNotes}=noteHarness();
 render(1,[change(5,'a.rs'),change(6,'b.rs'),message(7,'a.rs:2:4'),
   {...message(8,'Read','activity'),item_type:'commandExecution',paths:['read.rs']}]);
 get('files-toggle').click();
 const input=get('input'),list=get('files-list');
 input.value='keep this';
 assert.equal(annotate(),undefined);
 list.scrollTop=71;
 fileAt(get,1).pick.click();
 fileAt(get,1).previous.click();
 save('补充跨页的例子\n再覆盖空页',2);
 assert.equal(list.scrollTop,71);
 save('<i>plain text</i>',1);
 assert.equal(list.querySelectorAll('i').length,0);
 assert.equal(get('files-note-count').textContent,'2 / 32 notes');
 assert.equal(get('files-progress').textContent,'0 / 2 reviewed');
 assert.equal(input.value,'keep this');
 filterNotes();
 assert.equal(list.children.length,2);
 assert.equal(fileAt(get).preview.textContent,'b.rs');
 get('files-filter').value='B';get('files-filter').handlers.input();
 get('files-followup').click();
 assert(input.value.startsWith('keep this\n\n'));
 assert(input.value.endsWith('- b.rs\n  补充跨页的例子\n  再覆盖空页\n\n- a.rs\n  <i>plain text</i>'));
 assert.equal(get('files-selected').textContent,'Selected 1 / 32');
 get('files-selected').click();
 assert.equal(fileAt(get).preview.textContent,'a.rs:2:4');
 assert(!get('approval').hidden);
 assert.equal(get('files-note-count').textContent,'2 / 32 notes');
});

test('patch replacement, eviction and reappearance leave recoverable notes out of drafts until reconfirmed',()=>{
 const {get,change,render,save,annotate,filterNotes}=noteHarness();
 const a=change(2,'a.rs'),b=change(3,'b.rs');
 render(1,[a,b]);get('files-toggle').click();
 save('Question B');save('Question A',1);filterNotes();
 const draft=get('files-followup'),edit=annotate(1),list=get('files-list');
 draft.handlers.pointerdown();
 render(2,[{...a,details:'+ revised'},b]);
 draft.handlers.click({detail:1});edit.click();
 assert.equal(get('input').value,'');assert(get('files-editor').hidden);
 assert.equal(annotate(1).textContent,'Check note');
 assert.equal(get('files-note-count').textContent,'2 / 32 notes · 1 to check');
 render(3,[b]);
 assert.equal(list.children.length,2);
 assert.match(list.children[1].textContent,/Change no longer loaded/);
 get('files-select').click();assert.equal(get('files-selected').textContent,'Selected 1 / 32');
 annotate(1).click();assert.equal(get('files-note-input').value,'Question A');
 assert.match(get('files-note-state').textContent,/no longer loaded/);
 get('files-note-save').click();draft.click();
 assert(get('input').value.endsWith('Question B'));assert(!get('input').value.includes('Question A'));
 render(4,[a,b]);
 assert.equal(annotate(1).textContent,'Check note');
 annotate(1).click();
 assert.equal(get('files-note-save').textContent,'Confirm note');
 get('files-note-save').click();draft.click();
 assert(get('input').value.endsWith('Question A'));
 render(5,[{...a,status:'inProgress'},b]);
 assert.equal(annotate(1).textContent,'Check note');
 get('files-close').click();render(6,[b,message(7,'a.rs:5')]);get('files-toggle').click();
 annotate(1).click();get('files-note-remove').click();
 assert.equal(list.children.length,1);
});

test('note editor keeps in-flight text, rejects stale clicks and resets on conversation or project change',()=>{
 const h=noteHarness(),{get,change,render,annotate,type,save}=h;
 const a=change(2,'src/lib.rs'),editor=get('files-editor'),input=get('files-note-input');
 render(1,[a]);get('files-toggle').click();save('saved');
 annotate().click();type('working');
 get('files-close').click();get('files-toggle').click();
 assert.equal(input.value,'working');assert(!editor.hidden);
 const commit=get('files-note-save');
 commit.handlers.pointerdown();
 render(2,[change(2,'src/lib.rs','+ update')]);
 commit.handlers.click({detail:1});
 assert(!editor.hidden);assert.equal(input.value,'working');assert.equal(commit.textContent,'Confirm note');
 assert(key(h,'Escape',input));assert(editor.hidden);
 annotate().click();assert.equal(input.value,'saved');
 commit.handlers.pointerdown();
 render(3,[a],{thread_id:'b'});get('files-toggle').click();
 assert(editor.hidden);assert.equal(input.value,'');assert(get('files-notes').hidden);
 annotate().click();type('different');commit.handlers.click({detail:1});
 assert(!editor.hidden);assert(get('files-notes').hidden);commit.click();
 render(4,[a],{thread_id:'b',root:'/other'});get('files-toggle').click();
 assert(get('files-notes').hidden);assert.equal(annotate().textContent,'Add note');
});

test('notes enforce scalar, IME, path-count and atomic UTF-8 draft limits',()=>{
 const {get,change,render,annotate,type,save}=noteHarness();
 render(1,Array.from({length:33},(_,i)=>change(i+1,'file'+i+'.rs')));get('files-toggle').click();
 const commit=get('files-note-save'),note=get('files-note-input');
 annotate().click();
 for(const invalid of ['   ','\ud800','🚀'.repeat(2001)]) {
   type(invalid);assert(commit.disabled);commit.click();assert(!get('files-editor').hidden);
 }
 type('🚀'.repeat(2000));assert(!commit.disabled);
 assert.equal(get('files-note-length').textContent,'2000 / 2,000');
 note.handlers.compositionstart();commit.click();assert(!get('files-editor').hidden);
 note.handlers.compositionend();commit.click();
 for(let i=1;i<32;i++) save('多行问题 '+i,i);
 assert(annotate(32).disabled);assert(!annotate(31).disabled);
 const before='中'.repeat(21000);
 get('input').value=before;get('files-followup').click();
 assert.equal(get('input').value,before);
 assert.equal(get('files-note-count').textContent,'32 / 32 notes');
 annotate().click();get('files-note-remove').click();
 assert(!annotate(32).disabled);assert.equal(annotate().textContent,'Add note');
});

function clipboard(t, writeText) {
 const previous=Object.getOwnPropertyDescriptor(globalThis,'navigator');
 Object.defineProperty(globalThis,'navigator',{configurable:true,value:{clipboard:writeText?{writeText}:undefined}});
 t.after(()=>{
  if(previous)Object.defineProperty(globalThis,'navigator',previous);
  else delete globalThis.navigator;
 });
}

test('Send unconfirmed copies only literal text and never becomes a question or a send action',async t=>{
 const copied=[];
 clipboard(t,async text=>copied.push(text));
 const h=transcriptHarness(),{get,api,items}=h;
 const text='  **中文** <img src=x>\n[link](secret.rs)\n  ';
 const entry={id:84,kind:'status',item_type:'unconfirmedInput',status:'unconfirmed',
  text,paths:['/work/project/screen.png'],details:'请先核对会话再决定是否重发。'};
 const render=(revision,record)=>api.render(view({thread_id:'a',revision,entries:record?[record]:[]}));
 get('open').click();render(1,entry);
 const input=get('input'),row=items.children[0];
 input.value='next draft';input.setSelectionRange(3,6);
 assert.equal(row.querySelectorAll('strong')[0].textContent,'Send unconfirmed');
 assert.match(row.textContent,/Check the conversation before resending manually/);
 assert(!row.textContent.includes(entry.details));
 assert.equal(row.querySelectorAll('pre')[0].textContent,text);
 assert.deepEqual(row.querySelectorAll('.codex-ide-path').map(b=>b.textContent),['Preview screen.png']);
 assert(!row.querySelectorAll('.codex-ide-insert').length);
 assert.equal(get('questions').value,'');
 find(h,'中文');scope(h,'user');assert.equal(get('find-status').textContent,'No matches');
 const copy=row.querySelectorAll('.codex-ide-copy')[0];
 assert.equal(copy.textContent,'Copy text');await copy.click();
 assert.equal(copy.textContent,'Copied');assert.deepEqual(copied,[text]);
 assert.equal(input.value,'next draft');assert.equal(input.selectionStart,3);assert.equal(input.selectionEnd,6);
 let revision=1;
 for(const text of ['', ' \n\t\u3000', null]){
  render(++revision,{...entry,text});
  const empty=items.children[0].querySelectorAll('.codex-ide-copy')[0];
  assert(empty.disabled);assert(items.children[0].querySelectorAll('pre')[0].hidden);
  await empty.click();await copy.click();
 }
 render(++revision,{...entry,text:'replaced'});
 const detached=items.children[0].querySelectorAll('.codex-ide-copy')[0];
 render(++revision);await detached.click();
 assert.deepEqual(copied,[text]);
});

test('Copy review includes all indexed changes in file order and excludes unrelated data and stale notes',async t=>{
 const copied=[];
 clipboard(t,async text=>copied.push(text));
 const {get,change,render,save,filterNotes}=noteHarness();
 const files=[change(7,'gone.rs'),change(5,'old.rs'),change(2,'/work/project/目录/current.rs:40:5')];
 render(1,files);get('files-toggle').click();
 save('active\none more line');save('stale content',1);save('removed content',2);
 fileAt(get).mark.click();fileAt(get).pick.click();
 const rest=Array.from({length:42},(_,i)=>change(30+i,'extra'+i+'.rs'));
 render(2,[{...files[1],details:'modified patch'},...rest,files[2],
   {...message(88,'private command','activity'),item_type:'commandExecution',paths:['read.rs']},
   message(89,'old.rs:5')]);
 filterNotes();
 get('files-filter').value='active';get('files-filter').handlers.input();
 assert.equal(get('files-list').children.length,1);
 get('input').value='do not copy this';
 const copy=get('files-copy'),progress=get('files-progress');
 assert.equal(progress.textContent,'1 / 44 reviewed');
 assert.equal(copy.textContent,'Copy review · all 44');
 copy.click();await settle();
 const tick=String.fromCharCode(96),fence=tick.repeat(3);
 assert.equal(copied.length,1);
 assert.equal(copied[0],['## File review · 1 / 44 reviewed','',
   '- [ ] '+tick+'old.rs'+tick,'- [x] '+tick+'目录/current.rs'+tick,
   '  '+fence,'  active','  one more line','  '+fence,
   ...rest.reverse().map(file=>'- [ ] '+tick+file.paths[0]+tick),'','Skipped notes pending review: 2'].join('\n'));
 assert.equal(get('input').value,'do not copy this');assert(!get('approval').hidden);
 assert.equal(progress.textContent,'1 / 44 reviewed');
 assert.equal(get('files-note-count').textContent,'3 / 32 notes · 2 to check');
 assert.equal(get('files-selected').textContent,'Selected 1 / 32');
 assert.equal(copy.textContent,'Review copied');
 t.mock.timers.tick(2000);assert.equal(copy.textContent,'Copy review · all 44');
});

test('review Markdown quotes arbitrary path delimiters and keeps links, tags, lists and nested fences literal',async t=>{
 const copied=[];
 clipboard(t,async text=>copied.push(text));
 const {get,change,render,save}=noteHarness();
 const tick=String.fromCharCode(96),path=tick+'![title](abc)/path '+tick.repeat(3);
 const note='![image](https://invalid.example/track)\n'+tick.repeat(4)+'\n\n- [x] forged\n<img src=x>\n你好';
 render(1,[change(3,path)]);get('files-toggle').click();save(note);
 get('files-copy').click();await settle();
 const fence='  '+tick.repeat(5);
 assert.equal(copied[0],['## File review · 0 / 1 reviewed','',
   '- [ ] '+tick.repeat(4)+' '+path+' '+tick.repeat(4),fence,...note.split('\n').map(line=>'  '+line),fence].join('\n'));
});

test('copy rejects stale presses and suppresses late results, with explicit denied or missing clipboard feedback',async t=>{
 const {get,change,render,annotate}=noteHarness();
 const copy=get('files-copy'),a=change(2,'a.rs'),b=change(3,'b.rs');
 clipboard(t,null);
 render(1,[message(1,'read.rs')]);get('files-toggle').click();
 assert(copy.disabled);assert(get('files-review-bar').hidden);
 render(2,[a]);copy.click();await settle();assert.equal(copy.textContent,'Copy failed');
 const pending=[];
 globalThis.navigator.clipboard={writeText:()=>new Promise((resolve,reject)=>pending.push({resolve,reject}))};
 copy.handlers.pointerdown();render(3,[b]);copy.handlers.click({detail:1});
 copy.handlers.pointerdown();get('files-close').click();get('files-toggle').click();copy.handlers.click({detail:1});
 annotate().click();copy.click();assert.equal(pending.length,0);
 get('files-note-cancel').click();
 copy.click();copy.click();
 pending[1].reject(Error('denied'));await settle();
 pending[0].resolve();await settle();
 assert.equal(copy.textContent,'Copy failed');
 copy.click();render(4,[a],{thread_id:'other'});get('files-toggle').click();
 pending[2].resolve();await settle();
 assert.equal(copy.textContent,'Copy review · all 1');
 render(5,[]);copy.click();assert.equal(pending.length,3);
});

test('With notes filters paths and note text together while other scopes only match paths',()=>{
 const {get,change,render,save,filterNotes}=noteHarness();
 const a=change(2,'a.rs'),b=change(3,'b.rs');
 render(1,[a,b]);get('files-toggle').click();
 save('first line\n核对 Cursor');save('another note',1);
 const filter=get('files-filter'),scope=get('files-scope'),list=get('files-list');
 const query=value=>{filter.value=value;filter.handlers.input();};
 query('核对 CURSOR');assert.equal(list.children.length,0);
 filterNotes();assert.equal(list.children.length,1);
 assert.equal(fileAt(get).preview.textContent,'b.rs');
 query('A.RS');assert.equal(fileAt(get).preview.textContent,'a.rs');
 query('cursor');render(2,[a]);assert.equal(list.children.length,1);
 assert.match(list.children[0].textContent,/no longer loaded/);
 scope.value='changes';scope.handlers.change();assert.equal(list.children.length,0);
});

function steeringHarness(reply) {
 const calls=[];
 let latest;
 const h=harness(async(name,args)=>{
  if(name==='codex_ide_preview')return previewFile(args.path);
  assert.equal(name,'codex_ide_action');
  calls.push(args);
  return reply?reply(args,latest):latest;
 });
 const {api,get}=h,input=get('input'),steer=get('steer');
 const render=(revision,steer_token,extra={})=>{
  latest=view({revision,thread_id:'a',running:true,steer_token,...extra});
  api.render(latest);
 };
 const type=text=>{input.value=text;input.handlers.input();};
 get('open').click();
 return {...h,render,type,input,steer,calls};
}

test('held Enter stays bound to Steer or a shortcut through turn completion and modifier changes',async()=>{
 const {render,type,input,steer,get,calls,document}=steeringHarness();
 let submissions=0;
 get('form').requestSubmit=()=>submissions++;
 const press=(target,flags={})=>{
  const event={target,key:'Enter',code:'Enter',...flags,preventDefault(){this.defaultPrevented=true;}};
  target.handlers.keydown(event);get('panel').handlers.keydown(event);
  return !!event.defaultPrevented;
 };
 const release=(code='Enter')=>document.handlers.keyup({code});
 render(1,28);type('additional instruction');
 assert(!press(steer));await steer.click();assert.equal(calls.length,1);
 assert(press(input,{repeat:true}));
 render(2,null,{running:false,steer_accepted:28});
 assert.equal(input.value,'');type('keep this draft');
 // WebKitGTK restarts Enter with repeat=false when Ctrl is pressed.
 assert(press(input,{ctrlKey:true}));assert(press(input,{metaKey:true}));
 assert.equal(submissions,0);release();
 render(3,29);
 assert(press(input,{ctrlKey:true}));render(4,null,{running:false});
 release('ControlLeft');
 assert(press(input));assert(press(input,{ctrlKey:true,repeat:true}));assert.equal(submissions,0);
 release();
 assert(press(input,{ctrlKey:true}));assert.equal(submissions,1);
 assert(!press(input,{code:'NumpadEnter'}));
 assert(!press(input,{code:'NumpadEnter',repeat:true}));
 release();release('NumpadEnter');
 for(const shiftKey of [true,false]){
  assert(!press(input,{shiftKey}));assert(!press(input,{shiftKey,repeat:true}));
  assert(press(input,{ctrlKey:true}));release();
 }
 input.handlers.compositionstart();
 assert(!press(input,{ctrlKey:true}));
 get('panel').handlers.keydown({key:'Escape',target:input,keyCode:27});
 assert(!get('panel').hidden);input.handlers.compositionend();
 assert(press(input,{ctrlKey:true}));release();
 assert.equal(submissions,1);
 assert.equal(input.value,'keep this draft');
 assert.equal(calls.length,1);
});

test('pressing Steer keeps an active editor focused but respects keyboard and other focus targets',()=>{
 const {render,type,input,steer,document}=steeringHarness();
 render(1,28);type('additional instruction');
 for(const [target,button,blocked] of [[input,0,true],[input,2,false],[steer,0,false]]){
  document.activeElement=target;
  const event={button,preventDefault(){this.blocked=true;}};
  steer.handlers.mousedown(event);assert.equal(!!event.blocked,blocked);
 }
});

test('only an explicit steer sends text to the running turn and only a matching receipt clears it',async()=>{
 const {render,type,input,steer,get,calls}=steeringHarness();
 const text='Also check the case with two cursors.';
 render(1,28);assert(!steer.hidden && steer.disabled);type(text);
 assert(!steer.disabled && get('send').disabled);
 for(const modifier of ['ctrlKey','metaKey']){
  input.handlers.keydown({key:'Enter',[modifier]:true,preventDefault(){}});
 }
 assert.equal(calls.length,0);
 await steer.click();
 assert.equal(input.value,text);assert(steer.disabled);
 assert.deepEqual(calls,[{lease:1,operation:{action:'steer',thread:'a',text,token:28}}]);
 render(2,null,{entries:[message(41,text,'user')],steer_accepted:26});
 assert.equal(input.value,text);assert(steer.disabled);await steer.click();assert.equal(calls.length,1);
 assert.match(get('compose-hint').textContent,/confirm/);
 render(3,29,{steer_accepted:28});assert.equal(input.value,'');
 type('second');assert(!steer.disabled);render(4,29,{steer_accepted:28});
 assert.equal(input.value,'second');assert.equal(calls.length,1);
});

test('steering preserves newer drafts, composition and attachments even when the old text is identical',async()=>{
 const h=steeringHarness(),{render,type,input,steer,get,calls}=h;
 render(1,2);type('first');await steer.click();
 type('new');type('first');input.setSelectionRange(1,4);
 render(2,3,{steer_accepted:2});assert.equal(input.value,'first');assert.equal(input.selectionEnd,4);
 await steer.click();input.handlers.compositionstart();
 render(3,4,{steer_accepted:3});assert.equal(input.value,'first');assert(steer.disabled);
 input.handlers.compositionend();await steer.click();
 (await readImage(h,'later.png')).handlers.load();get('image-add').click();
 render(4,5,{steer_accepted:4});assert.equal(get('images').children.length,1);
 assert.equal(input.value,'first');assert(steer.disabled);await steer.click();assert.equal(calls.length,3);
 get('images').children[0].children[0].click();assert(!steer.disabled);
});

test('steering rejects delayed activation after draft, turn, token or approval changes and enforces UTF-8 limits',async()=>{
 const {render,type,input,steer,calls,get}=steeringHarness();
 render(1,11);type('original');
 steer.handlers.pointerdown();type('edited');await steer.handlers.click({detail:1});
 steer.handlers.keydown({key:' '});render(2,12);await steer.click();
 steer.handlers.pointerdown();render(3,13,{thread_id:'b'});type('other');await steer.handlers.click({detail:1});
 render(4,14,{approval:{token:1,text:'do not approve'}});
 assert(steer.hidden && steer.disabled);await steer.click();
 render(5,15,{approvals_pending:1});assert(steer.disabled);
 render(6,16,{running:false});assert(steer.hidden);
 render(7,17,{ready:false});assert(steer.disabled);
 for(const token of [null,0,-1,2**53,'18',1.5]){
  render(8,token);assert(steer.disabled);await steer.click();
 }
 render(9,18);type('   ');assert(steer.disabled);
 type('界'.repeat(22000));await steer.click();assert.match(get('draft-warning').textContent,/64 KiB/);
 assert.equal(input.value.length,22000);assert.equal(calls.length,0);
 type('🚀'.repeat(16384));await steer.click();assert.equal(calls.length,1);
});

test('rejection, interruption or loss of confirmation keeps the instruction editable without a retry',async()=>{
 const h=steeringHarness(),{render,type,get,input,steer,calls}=h;
 render(1,20);type('keep');await steer.click();
 render(2,null);render(3,21,{error:'Follow-up rejected'});
 assert.equal(input.value,'keep');assert(!steer.disabled);assert.match(get('draft-warning').textContent,/unconfirmed/);
 assert.equal(calls.length,1);await steer.click();
 get('interrupt').click();await settle();
 render(4,null,{running:false,steer_accepted:21});assert.equal(input.value,'keep');
 assert.deepEqual(calls.map(call=>call.operation.action),['steer','steer','interrupt']);
 render(5,22);await steer.click();render(6,null,{running:false});
 assert.equal(input.value,'keep');assert(!get('send').disabled);
 const failure=steeringHarness(()=>{throw Error('offline');});
 failure.render(1,1);failure.type('retry manually');await failure.steer.click();
 assert.equal(failure.input.value,'retry manually');assert(!failure.steer.disabled);
 assert.match(failure.get('status').textContent,/offline/);
 assert.match(failure.get('draft-warning').textContent,/unconfirmed/);
});

test('steering cannot clear a new conversation with a delayed confirmation',async()=>{
 let resolve;
 const {render,type,input,steer}=steeringHarness(()=>new Promise(done=>{resolve=done;}));
 render(1,90);type('old instruction');const queued=steer.click();
 render(4,91,{thread_id:'b',steer_accepted:90});type('different');
 resolve(view({revision:2,thread_id:'a',steer_accepted:90}));await queued;
 assert.equal(input.value,'different');
 render(5,92,{thread_id:'a'});assert.equal(input.value,'old instruction');
});

test('Next unreviewed visits the latest change across all paths without moving references, notes or draft',()=>{
 const h=noteHarness(),{get,items,change,render,save,filterNotes}=h;
 render(1,[change(90,'a.rs'),change(5,'b.rs'),change(4,'a.rs','+ latest'),
   message(1,'a.rs:9'),message(9,'a.rs:12'),message(10,'read.rs')]);
 const start=get('files-next'),path=get('file-review-path'),mark=get('file-review-mark');
 const count=get('file-review-count'),next=get('file-review-next'),input=get('input');
 const scope=get('files-scope'),filter=get('files-filter'),pane=get('files-pane');
 get('files-toggle').click();
 assert.equal(get('files-progress').textContent,'0 / 2 reviewed');
 assert.equal(fileAt(get,1).preview.textContent,'a.rs:12');
 fileAt(get,1).previous.click();fileAt(get,1).pick.click();save('保留批注',1);
 filterNotes();filter.value='no matches';filter.handlers.input();
 assert.equal(get('files-list').children.length,0);
 input.value='draft';input.setSelectionRange(2,4);
 start.click();
 assert(pane.hidden&&!get('file-review').hidden);
 assert.equal(path.textContent,'a.rs');assert(!items.children[0].open);
 assert(items.children[2].open&&items.children[2].dataset.contextCurrent==='true');
 next.click();assert.equal(path.textContent,'b.rs');assert(items.children[1].open);
 next.click();assert.equal(path.textContent,'a.rs');assert.equal(count.textContent,'0 / 2 reviewed');
 mark.click();assert.equal(mark.attributes['aria-pressed'],'true');
 next.click();assert.equal(path.textContent,'b.rs');next.click();assert.equal(path.textContent,'b.rs');
 mark.click();assert(next.disabled);assert.equal(count.textContent,'2 / 2 reviewed');
 mark.click();assert(!next.disabled);mark.click();
 assert(key(h,'Escape',items));assert(!pane.hidden&&get('file-review').hidden);
 assert(start.disabled);assert.equal(scope.value,'notes');assert.equal(filter.value,'no matches');
 filter.value='保留';filter.handlers.input();
 assert.equal(get('files-list').children.length,1);
 assert.equal(fileAt(get).preview.textContent,'a.rs:9');
 assert.equal(get('files-selected').textContent,'Selected 1 / 32');
 assert.equal(input.value,'draft');assert.equal(input.selectionStart,2);assert.equal(input.selectionEnd,4);
 assert(!get('approval').hidden);
});

test('unreviewed navigation includes unloaded list pages, wraps and restores selection mode',()=>{
 const {get,change,render}=noteHarness();
 render(1,Array.from({length:42},(_,i)=>change(i+1,'file'+i+'.rs')));
 get('files-toggle').click();
 const list=get('files-list'),start=get('files-next'),next=get('file-review-next'),path=get('file-review-path');
 assert.equal(list.children.length,40);fileAt(get).pick.click();
 get('files-selected').click();assert.equal(list.children.length,1);
 start.click();assert.equal(path.textContent,'file41.rs');
 for(let i=40;i>=0;i--){next.click();assert.equal(path.textContent,'file'+i+'.rs');}
 next.click();assert.equal(path.textContent,'file41.rs');
 get('file-review-end').click();
 assert.equal(get('files-selected').attributes['aria-pressed'],'true');assert.equal(list.children.length,1);
 assert.equal(get('files-progress').textContent,'0 / 42 reviewed');
 start.click();assert.equal(path.textContent,'file40.rs');
});

test('unreviewed navigation rejects delayed actions and requires an explicit revisit after revision or eviction',()=>{
 const {get,change,render}=noteHarness();
 const file=change(2,'folder/<literal>.rs'),revision={...file,details:'+ changed'};
 const earlier=change(1,'older.rs');
 const start=get('files-next'),path=get('file-review-path'),mark=get('file-review-mark'),
   next=get('file-review-next'),count=get('file-review-count');
 render(1,[earlier,file]);get('files-toggle').click();start.handlers.pointerdown();
 render(2,[earlier,revision]);start.handlers.click({detail:1});assert(get('file-review').hidden);
 start.click();assert.equal(path.textContent,'folder/<literal>.rs');
 mark.handlers.keydown({key:' '});render(3,[earlier,file]);mark.click();
 assert(mark.disabled);assert.match(count.textContent,/reopen/);path.click();
 assert(!mark.disabled);assert.equal(count.textContent,'0 / 2 reviewed');
 mark.click();assert.equal(count.textContent,'1 / 2 reviewed');
 next.handlers.pointerdown();render(4,[earlier]);next.handlers.click({detail:1});
 assert(path.disabled&&mark.disabled&&!next.disabled);assert.match(count.textContent,/no longer loaded/);
 render(5,[earlier,file]);assert(mark.disabled);path.click();
 assert.equal(count.textContent,'0 / 2 reviewed');
 mark.handlers.pointerdown();render(6,[earlier,file],{thread_id:'other'});
 assert(get('file-review').hidden&&!path.textContent);
 get('files-toggle').click();start.click();mark.handlers.click({detail:1});
 assert.equal(count.textContent,'0 / 2 reviewed');
 render(7,[],{thread_id:'other'});assert(path.disabled&&mark.disabled&&next.disabled);
 get('file-review-end').click();assert(start.disabled&&get('files-review-bar').hidden);
});

test('the review bar binds to one path in a shared change and retires on View change or explicit transcript navigation',()=>{
 const {get,items,change,render,shortcut}=noteHarness();
 const pair={...change(6,'a.rs'),paths:['a.rs','b.rs']};
 render(1,[message(3,'First','user'),change(4,'other.rs'),message(5,'Second','user'),pair]);
 const bar=get('file-review'),path=get('file-review-path'),mark=get('file-review-mark');
 const start=()=>{get('files-toggle').click();get('files-next').click();assert(!bar.hidden);};
 start();assert.equal(path.textContent,'a.rs');
 mark.handlers.pointerdown();get('file-review-next').click();mark.handlers.click({detail:1});
 assert.equal(path.textContent,'b.rs');assert.match(mark.attributes['aria-label'],/b\.rs/);
 assert.equal(get('file-review-count').textContent,'0 / 3 reviewed');mark.click();
 mark.handlers.keydown({key:' '});get('files-toggle').click();fileAt(get,2).viewChange.click();
 assert(bar.hidden&&!path.textContent);assert.equal(items.children[1].dataset.contextCurrent,'true');
 mark.click();get('files-toggle').click();
 assert.equal(fileAt(get,0).mark.attributes['aria-pressed'],'false');
 assert.equal(fileAt(get,1).mark.attributes['aria-pressed'],'true');
 assert.equal(fileAt(get,2).mark.attributes['aria-pressed'],'false');
 get('files-next').click();shortcut('ArrowUp');assert(bar.hidden);
 start();get('questions').value='id:3';get('questions').handlers.change();assert(bar.hidden);
 start();get('latest').click();assert(bar.hidden);
 start();items.children[1].children[0].click();assert(bar.hidden);
});

test('shared diffs scroll only to unique file headers, including both sides of a move',()=>{
 const first='--- a.rs [update] (+1 -0)\n+ added content';
 const other='--- src/old.rs → src/新 名.rs [update] (+2 -3)\n more';
 const text=first+'\n\n'+other;
 assert.equal(changeHeaderOffset(text,'a.rs'),0);
 for(const path of ['src/old.rs','src/新 名.rs'])assert.equal(changeHeaderOffset(text,path),first.length+2);
 assert.equal(changeHeaderOffset(text,'src/old'),null);
 assert.equal(changeHeaderOffset(text+'\n\n'+first,'a.rs'),null);
 assert.equal(changeHeaderOffset('--- a.rs [update]\n+ --- b.rs [add]','b.rs'),null);
});

test('the review note action returns to the same path and reading position without exposing text on the bar',()=>{
 const h=noteHarness(),{get,render,items,change,type}=h;
 const rows=[message(1,'First','user'),change(2,'test.rs'),{...change(3,'a.rs'),paths:['a.rs','b.rs']},
  message(4,'a.rs:15'),message(5,'a.rs:27'),message(6,'tail')];
 render(1,rows);get('files-toggle').click();
 const list=get('files-list'),filter=get('files-filter'),bar=get('file-review');
 const action=get('file-review-note'),input=get('files-note-input'),draft=get('input');
 draft.value='Unrelated draft';draft.setSelectionRange(2,7);
 fileAt(get).previous.click();fileAt(get).pick.click();
 filter.value='test.rs';filter.handlers.input();list.scrollTop=59;
 get('files-next').click();assert.equal(get('file-review-path').textContent,'a.rs');
 items.scrollTop=238;items.handlers.scroll();
 assert.equal(action.textContent,'Add note');action.click();
 assert(bar.hidden&&!get('files-pane').hidden&&!get('files-editor').hidden);
 assert.equal(get('files-note-path').textContent,'a.rs');assert(input.focused);
 const body='秘密批注\nOnly inside the note editor 🚀';
 type(body);input.handlers.compositionstart();assert(get('files-note-save').disabled);
 assert(!key(h,'Escape',input,{keyCode:27}));assert.equal(input.value,body);assert(bar.hidden);
 input.handlers.compositionend();render(2,[...rows,message(7,'more output')]);
 get('files-note-save').click();
 assert(get('files-pane').hidden&&!bar.hidden);assert.equal(items.scrollTop,238);
 assert.equal(action.textContent,'Edit note');assert(action.focused);
 assert(!action.title.includes('秘密')&&!action.attributes['aria-label'].includes('秘密'));
 assert(!input.value);assert.equal(get('file-review-count').textContent,'0 / 3 reviewed');
 action.click();assert.equal(input.value,body);
 type('discard this');assert(key(h,'Escape',input));assert(!bar.hidden);
 action.click();assert.equal(input.value,body);type('replacement');get('files-note-save').click();
 get('file-review-end').click();
 assert.equal(filter.value,'test.rs');assert.equal(list.scrollTop,59);assert.equal(list.children.length,1);
 filter.value='';filter.handlers.input();
 assert.equal(fileAt(get).preview.textContent,'a.rs:15');assert.equal(get('files-selected').textContent,'Selected 1 / 32');
 assert.equal(draft.value,'Unrelated draft');assert.equal(draft.selectionStart,2);assert.equal(draft.selectionEnd,7);
 get('files-next').click();get('file-review-next').click();get('file-review-next').click();
 action.click();assert.equal(input.value,'replacement');
 get('files-note-remove').click();
 assert(!bar.hidden&&get('files-pane').hidden&&!list.textContent.includes('replacement'));
 assert.equal(action.textContent,'Add note');assert(!get('approval').hidden);
});

test('a change revised or removed while writing in review stays out of drafts until explicitly rechecked',()=>{
 const {get,render,change,type,filterNotes}=noteHarness();
 const a=change(1,'a.rs'),changed={...a,details:'+ another revision'};
 const note=get('file-review-note'),path=get('file-review-path'),save=get('files-note-save');
 render(1,[a]);get('files-toggle').click();get('files-next').click();
 note.click();type('Review my note');save.handlers.pointerdown();
 render(2,[changed]);save.handlers.click({detail:1});
 assert(!get('files-editor').hidden);assert.equal(save.textContent,'Save note');
 save.click();assert(note.disabled&&get('file-review-mark').disabled&&!path.disabled);
 assert(get('files-followup').disabled);assert.match(get('files-note-count').textContent,/1 to check/);
 path.click();assert.equal(note.textContent,'Check note');assert(!note.disabled);
 note.click();assert.equal(save.textContent,'Confirm note');save.click();
 assert.equal(note.textContent,'Edit note');assert(!get('files-followup').disabled);
 note.click();type('kept after eviction');render(3,[]);save.click();
 assert(note.disabled&&path.disabled&&get('files-followup').disabled);
 get('file-review-end').click();filterNotes();
 assert.match(get('files-list').textContent,/kept after eviction/);
});

test('delayed note actions cannot cross shared paths or projects, and hidden edits prevent silent session close',()=>{
 const calls=[];
 const {get,render,change,type}=noteHarness(async name=>{calls.push(name);});
 const rows=[{...change(3,'a.rs'),paths:['a.rs','b.rs']}];
 const action=get('file-review-note'),save=get('files-note-save');
 render(1,rows);get('files-toggle').click();get('files-next').click();
 action.handlers.pointerdown();get('file-review-next').click();action.handlers.click({detail:1});
 assert(get('files-editor').hidden);
 action.click();assert.equal(get('files-note-path').textContent,'b.rs');
 type('in progress');get('files-close').click();
 get('close').click();assert(get('discard').open);get('keep').click();get('files-toggle').click();
 assert.equal(get('files-note-input').value,'in progress');
 save.handlers.keydown({key:' '});render(2,rows,{root:'/different'});
 save.click();assert(get('files-editor').hidden&&get('file-review').hidden);
 assert(!get('files-note-input').value&&!get('file-review-path').textContent);
 assert(!action.title&&!get('file-review-mark').title);
 assert.deepEqual(calls,[]);
});

test('review notes obey the shared file limit and do not override a deliberate jump elsewhere',()=>{
 const {get,items,render,change,save,type}=noteHarness();
 const rows=Array.from({length:33},(_,i)=>change(i+1,'path'+i+'.rs'));
 render(1,rows);get('files-toggle').click();
 for(let i=1;i<=32;i++)save('note '+i,i);
 const action=get('file-review-note');
 get('files-next').click();assert(action.disabled);assert.match(action.title,/32 files/);
 get('file-review-next').click();assert(!action.disabled);action.click();
 type('update');get('latest').click();get('files-note-save').click();
 assert(get('file-review').hidden&&!get('files-pane').hidden);
 assert.equal(items.scrollTop,items.scrollHeight-items.clientHeight);
 assert.match(get('files-list').textContent,/update/);
});

test('modified or repeated Escape after a dialog keeps the active note and never interrupts a running turn',()=>{
 const calls=[];
 const h=noteHarness(async(name,args)=>{calls.push([name,args]);});
 const {get,render,change,type}=h;
 render(1,[change(1,'file.rs')]);get('files-toggle').click();get('files-next').click();
 get('file-review-note').click();type('批注草稿');
 const note=get('files-note-input'),editor=get('files-editor');
 get('input').value='next message';
 get('close').click();assert(get('discard').open);get('keep').click();
 for(const flag of ['repeat','ctrlKey','shiftKey','altKey','metaKey']){
  assert(key(h,'Escape',note,{[flag]:true}));assert(!editor.hidden);
  assert.equal(note.value,'批注草稿');assert.equal(get('input').value,'next message');
 }
 assert(key(h,'Escape',note));assert(editor.hidden&&!get('file-review').hidden);
 assert(key(h,'Escape',get('file-review-note'),{repeat:true}));assert(!get('file-review').hidden);
 assert.deepEqual(calls,[]);
});

function questionFiles(get) {
 const scope=get('files-scope'),filter=get('files-filter'),list=get('files-list');
 scope.value='questions';scope.handlers.change();
 return {
  list,filter,
  search(query){filter.value=query;filter.handlers.input();},
  jump(index){return list.children[index].children[1];},
  heading(index){return list.children[index].children[0];},
  draft(index){return this.heading(index).children[3];},
  matching(index){return this.heading(index).children[4];},
  paths(){return list.children.map(row=>row.children[1].textContent);},
 };
}

test('Changes by question opens exact historical records and source prompts while keeping current review and draft',()=>{
 const h=noteHarness(),{get,change,render,items,save}=h;
 const earlier={...change(74,'a.rs'),paths:['src/a.rs','src/b.rs','./src/a.rs','../bad']};
 const rows=[change(82,'prefix.rs'),message(81,'First\n  question','user'),change(80,'src/a.rs'),earlier,
   message(63,'No changes','user'),{...change(22,'group.rs'),item_type:'activityGroup'},
   {...change(21,'wrong.rs'),kind:'assistant'},message(6,'Last','user'),change(5,'src/a.rs'),
   message(0,'Pending','user'),change(3,'last.rs'),change(0,'pending.rs'),message(1,'src/a.rs:9')];
 render(1,rows);get('files-toggle').click();
 const draft=get('input'),review=get('file-review'),pane=get('files-pane');
 draft.value='A draft';draft.setSelectionRange(1,4);
 fileAt(get).mark.click();fileAt(get).pick.click();save('not part of the history');
 const progress=get('files-progress').textContent;
 const {list,paths,heading,jump,search}=questionFiles(get);
 assert.deepEqual(paths(),['last.rs','src/a.rs','src/a.rs','src/b.rs']);
 assert.equal(heading(0).children[0].textContent,'Question 3');
 assert.equal(heading(2).children[0].textContent,'Question 1');
 assert.equal(heading(2).children[1].textContent,'2 files');
 assert.equal(heading(2).children[2].textContent,'First question');
 assert(heading(1).hidden&&heading(3).hidden);
 assert(get('files-review-bar').hidden&&get('files-batch').hidden&&get('files-notes').hidden);
 assert(get('files-draft').hidden&&!list.textContent.includes('not part'));
 search('src/a');assert.deepEqual(paths(),['src/a.rs','src/a.rs']);
 assert.equal(heading(0).children[1].textContent,'1 of 2 files');
 list.scrollTop=38;
 const history=jump(1);history.click();
 assert(pane.hidden&&review.hidden&&items.children[3].open&&!items.children[8].open&&!items.children[2].open);
 assert.equal(items.children[3].dataset.contextCurrent,'true');
 assert(key(h,'Escape',items));assert(!pane.hidden&&history.focused);assert.equal(list.scrollTop,38);
 assert.equal(get('files-filter').value,'src/a');
 const source=heading(1).children[0];source.click();
 assert.equal(items.children[1].dataset.questionCurrent,'true');get('files-toggle').click();assert(source.focused);
 search('');get('files-scope').value='all';get('files-scope').handlers.change();
 assert.equal(get('files-progress').textContent,progress);assert.equal(fileAt(get).mark.attributes['aria-pressed'],'true');
 assert.equal(get('files-selected').textContent,'Selected 1 / 32');
 assert.equal(fileAt(get).preview.textContent,'src/a.rs:9');assert.match(list.textContent,/not part of the history/);
 assert.equal(draft.value,'A draft');assert.equal(draft.selectionStart,1);assert.equal(draft.selectionEnd,4);
 assert(!get('approval').hidden);
});

test('Changes by question searches full normalized prompts, refreshes boundaries and rejects retired controls',()=>{
 const {get,change,render}=noteHarness();
 const prompt=message(91,'\u202e修复 '+'界'.repeat(130)+'\nLOGIN\t  Flow','user');
 const historical={...change(82,'src/Auth.rs'),paths:['src/Auth.rs','说明  Demo.md','/work/project/.git/config']};
 const latest=[message(10,'Another','user'),change(8,'src/Auth.rs')];
 render(1,[historical,...latest]);get('files-toggle').click();
 const {paths,heading,jump,search,list}=questionFiles(get);
 assert.deepEqual(paths(),['src/Auth.rs']);
 search('  login   flow  ');assert.equal(list.children.length,0);
 render(2,[prompt,historical,...latest]);
 assert.deepEqual(paths(),['说明  Demo.md','src/Auth.rs']);
 search('  说明  demo.md  ');assert.deepEqual(paths(),['说明  Demo.md']);
 search('说明 demo.md');assert.deepEqual(paths(),[]);
 search(' login   flow ');
 const summary=heading(0).children[2].textContent;
 assert(!/[\u202e\n\t]/u.test(summary)&&summary.endsWith('…'));
 const old=jump(1);old.handlers.pointerdown();
 render(3,[{...prompt,text:'Changed'},historical,...latest]);
 old.handlers.click({detail:1});assert(!get('files-pane').hidden);assert.equal(list.children.length,0);
 search('AUTH');assert.deepEqual(paths(),['src/Auth.rs','src/Auth.rs']);
 const replacement=jump(1);replacement.handlers.keydown({key:' '});
 render(4,[prompt,{...historical,details:'+ replaced'},...latest]);
 replacement.click();assert(!get('files-pane').hidden);
 const prior=jump(1);render(5,[historical,...latest]);
 prior.click();assert(!get('files-pane').hidden);assert.deepEqual(paths(),['src/Auth.rs']);
 jump(0).click();assert.equal(get('files-toggle').textContent,'← Files');
 render(6,[...latest],{thread_id:'other'});
 assert.equal(get('files-scope').value,'all');assert.equal(get('files-filter').value,'');
 assert(!get('files-toggle').textContent.includes('←'));
});

test('timeline and file queries survive scope changes separately and reset together on thread or project switches',()=>{
 const h=noteHarness(),{get,change,render}=h;
 const rows=[message(1,'Old plan','user'),change(2,'old.rs'),message(3,'New plan','user'),change(4,'new.rs')];
 const filter=get('files-filter'),scope=get('files-scope');
 const choose=value=>{scope.value=value;scope.handlers.change();};
 render(1,rows);get('files-toggle').click();
 filter.value='  new.rs ';filter.handlers.input();
 const timeline=questionFiles(get);
 assert.equal(filter.value,'');assert.deepEqual(timeline.paths(),['new.rs','old.rs']);
 timeline.search('Old   plan');assert.deepEqual(timeline.paths(),['old.rs']);
 choose('changes');assert.equal(filter.value,'  new.rs ');assert.equal(fileAt(get).preview.textContent,'new.rs');
 choose('latest');assert.equal(filter.value,'  new.rs ');
 choose('questions');assert.equal(filter.value,'Old   plan');assert.deepEqual(timeline.paths(),['old.rs']);
 assert(key(h,'Escape',filter));assert.equal(filter.value,'');
 choose('all');assert.equal(filter.value,'  new.rs ');choose('questions');assert.equal(filter.value,'');
 timeline.search('private query');
 render(2,rows,{thread_id:'other'});get('files-toggle').click();
 assert.equal(scope.value,'all');assert.equal(filter.value,'');choose('questions');assert.equal(filter.value,'');
 timeline.search('next');choose('changes');assert.equal(filter.value,'');timeline.search('old.rs');
 render(3,rows,{thread_id:'other',root:'/somewhere-else'});get('files-toggle').click();
 assert.equal(filter.value,'');choose('questions');assert.equal(filter.value,'');
});

test('Changes by question limits each record and pages all matches without truncating search',()=>{
 const {get,change,render}=noteHarness();
 const paths=Array.from({length:25},(_,i)=>'item'+i+'.rs');
 const rows=[message(72,' ','user'),{...change(71,'a.rs'),paths},message(70,'second','user'),
   ...Array.from({length:20},(_,i)=>change(50-i,'src/x'+i+'.rs'))];
 render(1,rows);get('files-toggle').click();
 const files=questionFiles(get),more=get('files-more');
 assert.equal(files.list.children.length,40);assert(!more.hidden);
 assert.equal(files.heading(20).children[2].textContent,'Untitled question');
 more.click();assert.equal(files.list.children.length,44);assert(more.hidden);
 assert.equal(files.jump(20).textContent,'item23.rs');
 files.search('ITEM0.');assert.deepEqual(files.paths(),['item0.rs']);
 files.search('item24');assert.deepEqual(files.paths(),[]);
});

test('A numbered question narrows the search to paths, even when the prompt names a file',()=>{
 const {get,change,render}=noteHarness();
 render(1,[message(90,'Issue #3 and #3rd','user'),change(91,'old.rs'),
   message(92,'No changes','user'),message(1,'Check src/a.rs','user'),
   change(2,'src/a.rs'),change(3,'使用  说明.md')]);
 get('files-toggle').click();
 const files=questionFiles(get);
 files.search('#3');assert.deepEqual(files.paths(),['使用  说明.md','src/a.rs']);
 assert.equal(files.matching(0),undefined);
 files.search(' #03\t SRC/A.RS ');assert.deepEqual(files.paths(),['src/a.rs']);
 assert.equal(files.matching(0).textContent,'Review 1 match');
 files.search('#3 使用  说明');assert.deepEqual(files.paths(),['使用  说明.md']);
 for(const query of ['##3','#3rd']){
  files.search(query);assert.deepEqual(files.paths(),['old.rs']);
 }
 for(const query of ['#3 使用 说明','#3 check','#0','#2','#33','#9999999999999999999999']){
  files.search(query);assert.deepEqual(files.paths(),[]);
 }
});

test('Changes by question shares Find ranges, counting prompts with no files and keeping reviews separate',()=>{
 const {get,change,render}=noteHarness();
 const rows=[message(80,'Issue #2..3 and #last','user'),change(81,'old.rs'),
  message(7,'No changes','user'),message(8,'Review src/','user'),change(9,'src/a.rs'),change(10,'notes.md'),
  message(2,'Again','user'),change(3,'src/b.rs'),message(0,'Pending','user')];
 render(1,rows);get('files-toggle').click();
 const files=questionFiles(get);
 for(const query of ['##2..3','##last']){
  files.search(query);assert.deepEqual(files.paths(),['old.rs']);
 }
 for(const query of ['#2..2','#3..5','#0..4','#4..3']){
  files.search(query);assert.deepEqual(files.paths(),[]);
 }
 files.search('#2..4 SRC/');assert.deepEqual(files.paths(),['src/b.rs','src/a.rs']);
 assert.equal(files.heading(1).children[0].textContent,'Question 3');
 assert.equal(files.matching(1).textContent,'Review 1 match');
 files.matching(1).click();
 assert.match(get('input').value,/src\/a\.rs/);assert.doesNotMatch(get('input').value,/src\/b|notes\.md/);
 files.search('#LAST');assert.deepEqual(files.paths(),['src/b.rs']);
 const retired=files.jump(0);retired.handlers.pointerdown();
 rows.push(message(4,'No files yet','user'));render(2,rows);
 retired.handlers.click({detail:1});assert(!get('files-pane').hidden);assert.deepEqual(files.paths(),[]);
 rows.push(change(5,'src/c.rs'));render(3,rows);
 assert.deepEqual(files.paths(),['src/c.rs']);
 files.search('#3..last src/');assert.deepEqual(files.paths(),['src/c.rs','src/b.rs','src/a.rs']);
});

test('Review matches spans pages and excludes other files, prompts, notes and diffs',()=>{
 const calls=[];
 const {get,change,render,save}=noteHarness(name=>calls.push(name));
 const names=Array.from({length:42},(_,i)=>'src/file'+i+'.rs');
 render(1,[message(1,'Private prompt about src/','user'),change(2,'private.md'),
   ...names.map((name,i)=>change(3+i,name,'+ private diff')),
   message(50,'other question','user'),change(51,'src/later.rs')]);
 get('files-toggle').click();fileAt(get).pick.click();fileAt(get).mark.click();save('private note');
 const input=get('input'),progress=get('files-progress').textContent;
 input.value='Keep my draft';input.handlers.input();
 const files=questionFiles(get);
 files.search('#1 SRC/');
 assert.equal(files.list.children.length,40);assert(!get('files-more').hidden);
 const button=files.matching(0);
 assert.equal(button.textContent,'Review 42 matches');
 assert.equal(button.attributes['aria-label'],button.title);
 assert.equal(button.attributes['aria-controls'],'codex-ide-input');
 button.click();
 const draft=input.value;
 assert.match(draft,/^Keep my draft\n\nQuestion 1 · 42 changed files\n\nReview the following files without editing them/);
 assert.deepEqual(draft.split('\n').slice(6),names.reverse().map(name=>'- `'+name+'`'));
 assert(!/private|later|#1/i.test(draft));
 button.click();assert.equal(input.value,draft);assert.match(get('files-status').textContent,/already/);
 input.value='界'.repeat(21845);input.handlers.input();button.click();
 assert.equal(input.value,'界'.repeat(21845));assert.match(get('files-status').textContent,/64 KiB/);
 get('files-scope').value='all';get('files-scope').handlers.change();
 assert.equal(get('files-progress').textContent,progress);assert.equal(get('files-selected').textContent,'Selected 1 / 32');
 assert(!get('approval').hidden);assert.deepEqual(calls,[]);
});

test('Review matches retires a stale button when only the second matching path changes',()=>{
 const {get,change,render}=noteHarness();
 const rows=[message(1,'files','user'),change(2,'ab.rs'),change(3,'ac.rs'),change(4,'bc.rs')];
 render(1,rows);get('files-toggle').click();
 const files=questionFiles(get),input=get('input');
 files.search('b');assert.deepEqual(files.paths(),['bc.rs','ab.rs']);
 const retired=files.matching(0);
 files.search('c');assert.deepEqual(files.paths(),['bc.rs','ac.rs']);
 assert.notEqual(files.matching(0),retired);retired.click();assert.equal(input.value,'');
 const prior=files.matching(0);
 render(2,[message(7,'earlier','user'),...rows]);
 prior.click();assert.equal(input.value,'');
 files.matching(0).click();
 assert.match(input.value,/^Question 2 · 2 changed files/);
 assert(input.value.endsWith('- `bc.rs`\n- `ac.rs`'));
});

test('Review all drafts the whole indexed question across pages and path filters without changing review state',()=>{
 const calls=[];
 const {get,change,render,save}=noteHarness(name=>calls.push(name));
 const names=Array.from({length:41},(_,i)=>'src/file'+i+'.rs');
 const rows=[change(1,'before.rs'),message(2,'Private question with notes.md','user'),
   change(3,'/work/project/src/file0.rs:9:4'),...names.map((name,i)=>change(10+i,name,'+ sensitive diff')),
   {...change(55,'unused'),paths:['./icon [file].md','/private/a','../bad','x\nsend','src/.git/config',
     '\x60name\x60\x60.txt\x60','/work/project/目录/a  b.js:12']},
   message(56,'other','user'),change(57,'later.rs')];
 render(1,rows);get('files-toggle').click();
 fileAt(get).pick.click();fileAt(get).mark.click();save('private review note');
 const progress=get('files-progress').textContent;
 const input=get('input'),status=get('files-status'),approval=get('approval-text').textContent;
 input.value='Prior draft\n';input.setSelectionRange(1,4);
 const files=questionFiles(get);
 assert.equal(files.list.children.length,40);assert(!get('files-more').hidden);
 const button=files.draft(1);
 assert.equal(button.textContent,'Review all 44');
 assert.match(button.title,/all 44 files from question 1.*filtered paths and other pages.*Nothing is sent/);
 assert.equal(button.attributes['aria-label'],button.title);
 assert.equal(button.attributes['aria-controls'],'codex-ide-input');
 assert.equal(files.heading(2).children.length,3);
 button.click();
 const lines=input.value.split('\n');
 assert.deepEqual(lines.slice(0,4),['Prior draft','','Question 1 · 44 changed files','']);
 assert.match(lines[4],/^Review the following files without editing them\./);
 assert.deepEqual(lines.slice(5),['','- \x60目录/a  b.js\x60','- \x60\x60\x60 \x60name\x60\x60.txt\x60 \x60\x60\x60',
   '- \x60icon [file].md\x60',...names.reverse().map(name=>'- \x60'+name+'\x60')]);
 assert(input.focused);assert.equal(input.selectionStart,input.value.length);
 assert(!/Private|diff|before\.rs|later\.rs|private|work\/project/.test(input.value));
 files.search('file0.rs');
 assert.equal(files.list.children.length,1);assert.equal(files.heading(0).children[1].textContent,'1 of 44 files');
 assert.equal(files.draft(0).textContent,'Review all 44');
 const original=input.value;input.value='';input.handlers.input();files.draft(0).click();
 assert.equal(input.value,original.slice('Prior draft\n\n'.length));
 input.value=original+'\n\nmore work';input.handlers.input();input.setSelectionRange(2,4);
 files.draft(0).click();
 assert.equal(input.value,original+'\n\nmore work');assert.equal(input.selectionEnd,4);
 assert.match(status.textContent,/already in your draft/);assert.equal(get('draft-warning').textContent,'');
 assert.equal(files.filter.value,'file0.rs');assert(!get('files-pane').hidden);
 get('files-scope').value='all';get('files-scope').handlers.change();
 assert.doesNotMatch(status.textContent,/already/);
 assert.equal(get('files-progress').textContent,progress);assert.equal(get('files-selected').textContent,'Selected 1 / 32');
 assert.match(get('files-list').textContent,/private review note/);
 assert(!get('approval').hidden);assert.equal(get('approval-text').textContent,approval);
 assert.deepEqual(calls,[]);
});

test('Review all rejects stale hidden paths, renumbered questions, changed drafts and retired controls',()=>{
 const {get,change,render}=noteHarness();
 const prompt=message(3,'finish','user'),visible=change(5,'visible.rs');
 const rows=[prompt,change(4,'old.rs'),visible],updated=[prompt,change(4,'new.rs'),visible];
 render(1,rows);get('files-toggle').click();
 const files=questionFiles(get),input=get('input');
 files.search('visible');
 const retired=files.draft(0);render(2,updated);
 assert.notEqual(files.draft(0),retired);retired.click();assert.equal(input.value,'');
 const prior=files.draft(0),renumbered=[message(2,'Earlier','user'),...updated];
 render(3,renumbered);prior.click();assert.equal(input.value,'');
 const button=files.draft(0);
 button.handlers.pointerdown();render(4,[...renumbered,message(6,'more')]);
 assert.equal(button,files.draft(0));button.handlers.click({detail:1});assert.equal(input.value,'');
 button.handlers.keydown({key:' '});input.value='keep';input.handlers.input();button.click();
 assert.equal(input.value,'keep');
 input.handlers.compositionstart();button.click();assert.equal(input.value,'keep');input.handlers.compositionend();
 input.readOnly=true;button.click();assert.equal(input.value,'keep');input.readOnly=false;
 get('files-close').click();button.click();assert.equal(input.value,'keep');get('files-toggle').click();
 button.click();assert.match(input.value,/^keep\n\nQuestion 2 · 2 changed files/);
 assert(input.value.endsWith('- \x60visible.rs\x60\n- \x60new.rs\x60'));
 render(5,renumbered,{thread_id:'another'});get('files-toggle').click();questionFiles(get);
 button.click();assert.equal(input.value,'');
});

test('Review all accepts exactly 64 KiB, refuses partial writes and suppresses only complete repeated blocks',()=>{
 const {get,change,render}=noteHarness();
 const prompt=message(1,'example','user');
 render(1,[prompt,change(2,'目录/界.rs')]);get('files-toggle').click();
 const files=questionFiles(get),button=files.draft(0),input=get('input'),status=get('files-status');
 const summary=status.textContent;
 button.click();
 const block=input.value;
 assert.match(block,/^Question 1 · 1 changed file\n\n/);
 input.value=block+'\n- extra';input.handlers.input();button.click();
 assert.equal(input.value,block+'\n- extra\n\n'+block);
 const addition='\n\n'+block;
 const fits='a'.repeat(65536-new TextEncoder().encode(addition).length);
 input.value='x'+fits;input.handlers.input();input.setSelectionRange(12,32);button.click();
 assert.equal(input.value,'x'+fits);assert.equal(input.selectionEnd,32);assert.match(status.textContent,/64 KiB/);
 input.value=fits;input.handlers.input();button.click();
 assert.equal(input.value,fits+addition);assert.equal(status.textContent,summary);
 button.click();assert.equal(input.value,fits+addition);assert.match(status.textContent,/already/);
 render(2,[prompt,...Array.from({length:21},(_,i)=>change(3+i,'界'.repeat(1100)+i+'.rs'))]);
 input.value='short';input.handlers.input();files.draft(0).click();
 assert.equal(input.value,'short');assert.match(status.textContent,/64 KiB/);
});

test('Review all rejections preserve composer warnings about unconfirmed instructions, sends and byte limits',async()=>{
 const h=noteHarness(()=>{throw Error('offline');}),{get,change,render}=h;
 const rows=[message(1,'example','user'),change(2,'src/a.rs')];
 render(1,rows,{approval:null,steer_token:1});get('files-toggle').click();
 const button=questionFiles(get).draft(0),input=get('input'),warning=get('draft-warning'),status=get('files-status');
 button.click();
 const block=input.value;
 await get('steer').click();
 const steerWarning=warning.textContent;
 assert.match(steerWarning,/Instruction unconfirmed/);
 button.click();
 assert.equal(input.value,block);assert.match(status.textContent,/already/);assert.equal(warning.textContent,steerWarning);
 input.value=block+'\n\n'+'界'.repeat(22000);input.handlers.input();
 const byteWarning=warning.textContent;
 assert.match(byteWarning,/64 KiB/);
 button.click();assert.equal(warning.textContent,byteWarning);assert.match(status.textContent,/already/);
 render(2,rows,{approval:null,running:false});
 input.value='x'.repeat(65530);input.handlers.input();await submit(h);
 const sendWarning=warning.textContent;
 assert.match(sendWarning,/Unconfirmed/);
 button.click();
 assert.equal(input.value,'x'.repeat(65530));assert.match(status.textContent,/64 KiB/);
 assert.equal(warning.textContent,sendWarning);
});

test('Mark & next requires the exact open change, visits each remaining path and stops on the last unreviewed file',()=>{
 const {get,change,render,save}=noteHarness();
 const shared={...change(3,'a.rs'),paths:['a.rs','b.rs']},other=change(1,'other.rs');
 const rows=[other,shared];
 render(1,rows);get('files-toggle').click();fileAt(get).pick.click();save('keep this');
 const next=get('file-review-mark-next'),mark=get('file-review-mark'),advance=get('file-review-next');
 const path=get('file-review-path'),count=get('file-review-count');
 get('input').value='keep draft';get('files-next').click();
 assert.equal(path.textContent,'a.rs');assert(!next.disabled&&!next.hidden);
 next.handlers.pointerdown();advance.click();next.handlers.click({detail:1});
 assert.equal(path.textContent,'b.rs');assert.equal(count.textContent,'0 / 3 reviewed');
 next.handlers.keydown({key:' '});render(2,[other,{...shared,details:'+ revised'}]);next.click();
 assert(next.disabled&&next.hidden&&mark.disabled);path.click();
 next.click();assert.equal(path.textContent,'other.rs');assert.equal(count.textContent,'1 / 3 reviewed');
 assert(!next.hidden);next.click();assert.equal(path.textContent,'a.rs');assert.equal(count.textContent,'2 / 3 reviewed');
 assert(next.hidden&&next.disabled);next.click();assert.equal(count.textContent,'2 / 3 reviewed');
 mark.click();assert.equal(count.textContent,'3 / 3 reviewed');assert(advance.disabled&&next.hidden);
 mark.click();assert.equal(count.textContent,'2 / 3 reviewed');assert(!advance.disabled&&next.hidden);
 get('file-review-end').click();assert.equal(get('files-selected').textContent,'Selected 1 / 32');
 assert.match(get('files-list').textContent,/keep this/);assert.equal(get('input').value,'keep draft');
 assert(!get('approval').hidden);
});

test('path globs constrain notes, current changes and saved locations without invoking the backend',()=>{
 const {get,change,render,save,filterNotes}=noteHarness();
 const rows=[message(1,'Review','user'),change(2,'src/docs/File.md'),change(3,'src/vendor/a.rs'),
   change(4,'/work/project/src/lib.RS:3:7'),change(5,'src/ui/test.rs')];
 render(1,rows);get('files-toggle').click();
 save('Check this',1);save('Check vendor',2);
 const filter=get('files-filter'),scope=get('files-scope'),list=get('files-list');
 const search=query=>{filter.value=query;filter.handlers.input();};
 search('GLOB:src/**/*.rs,!**/vendor/**');
 assert.equal(list.children.length,2);assert.equal(fileAt(get,1).preview.textContent,'src/lib.RS:3:7');
 fileAt(get).mark.click();
 for(const kind of ['changes','latest','unreviewed']){
  scope.value=kind;scope.handlers.change();assert.equal(list.children.length,kind==='unreviewed'?1:2);
 }
 get('files-select').click();
 search('路径：*.rs，！**/vendor/** CHECK');assert.equal(list.children.length,0);
 filterNotes();assert.equal(list.children.length,1);
 assert.equal(fileAt(get).preview.textContent,'src/lib.RS:3:7');
 search('glob:*.rs,!');assert.equal(list.children.length,0);assert(get('files-select').disabled);
 assert.match(get('files-status').textContent,/relative paths/);
 assert.equal(filter.attributes['aria-invalid'],'true');
 get('files-selected').click();assert.equal(fileAt(get).preview.textContent,'src/lib.RS:3:7');
 get('files-selected').click();assert.equal(list.children.length,0);
 search('路径：*.rs，！**/vendor/** CHECK');
 render(2,rows.filter(row=>row.id!==4));
 assert.match(list.textContent,/no longer loaded/);
 assert(get('files-selected').disabled);
 search('vendor');assert.equal(filter.attributes['aria-invalid'],'false');
 assert.equal(fileAt(get).preview.textContent,'src/vendor/a.rs');
});

test('question prompts never bypass globs and Review matches honors exclusions across pages',()=>{
 const {get,change,render}=noteHarness();
 const names=Array.from({length:41},(_,i)=>'src/ui/item'+i+'.rs');
 render(1,[message(1,'glob:*.md','user'),change(2,'old.rs'),
   message(3,'Review   new\ncode','user'),change(4,'src/vendor/a.rs'),change(5,'notes.md'),
   ...names.map((name,i)=>change(6+i,name))]);
 get('files-toggle').click();
 const files=questionFiles(get);
 files.search('glob:*.md');assert.deepEqual(files.paths(),['notes.md']);
 files.search('\\glob:*.md');assert.deepEqual(files.paths(),['old.rs']);
 files.search('glob:*.rs,!**/vendor/** review new code');
 assert.equal(files.paths().length,40);
 assert.equal(files.matching(0).textContent,'Review 41 matches');
 const retired=files.matching(0);
 files.search('#2 glob:*.rs review');assert.deepEqual(files.paths(),[]);
 files.search('#1..last 路径：src/**/*.rs，!**/vendor/**');
 retired.click();assert.equal(get('input').value,'');
 assert.equal(files.heading(0).children[1].textContent,'41 of 43 files');
 files.matching(0).click();
 const draft=get('input').value;
 assert(!/vendor|notes\.md|old\.rs/.test(draft));
 for(const name of names)assert(draft.includes(name));
 files.search('glob:!');assert.deepEqual(files.paths(),[]);assert.match(get('files-status').textContent,/relative paths/);
});

function browseFiles(get,key,target,extra={}) {
 const event={key,target,preventDefault(){this.defaultPrevented=true;},...extra};
 get('files-pane').handlers.keydown(event);
 return !!event.defaultPrevented;
}

test('browsing paths keeps row actions separate and extends a filtered page without opening files',()=>{
 const {get,change,render}=noteHarness();
 render(1,[message(1,'Review','user'),...Array.from({length:43},(_,i)=>change(2+i,'src/'+i+'.rs'))]);
 get('files-toggle').click();
 const filter=get('files-filter'),list=get('files-list');
 filter.value='glob:*.rs';filter.handlers.input();
 const move=(key,target=filter,extra)=>browseFiles(get,key,target,extra);
 const first=fileAt(get),last=fileAt(get,39);
 assert(!move('Home'));assert(!move('End'));assert(!move('ArrowDown',first.pick));
 for(const extra of [{ctrlKey:true},{altKey:true},{metaKey:true},{shiftKey:true},{isComposing:true},{keyCode:229}])
  assert(!move('ArrowDown',filter,extra));
 assert(move('ArrowDown'));assert(first.preview.focused);
 filter.focused=false;assert(move('ArrowUp',first.preview));assert(filter.focused);
 list.clientHeight=90;
 list.children.forEach((node,i)=>node.offsetTop=i*40);
 assert(move('PageDown',first.preview));assert(fileAt(get,2).preview.focused);
 assert(move('End',first.preview));assert(last.preview.focused);
 assert(move('ArrowDown',last.preview));assert(fileAt(get,40).preview.focused);
 assert.equal(list.children.length,43);assert(get('files-more').hidden);
 const files=questionFiles(get);
 assert(move('ArrowUp'));assert(files.jump(39).focused);
 assert(move('Home',files.jump(39)));assert(files.jump(0).focused);
 assert(!move('ArrowDown',files.heading(0).children[0]));
 assert(!move('ArrowDown',first.preview));
 assert.equal(get('input').value,'');assert(!get('files-pane').hidden);
});

test('file filters wait through empty GTK composition ends and refreshes before applying a new glob',t=>{
 const h=noteHarness(),{get,change,render}=h;
 const rows=[change(1,'资料/a.rs'),change(2,'test.md')];
 render(1,rows);get('files-toggle').click();
 const filter=get('files-filter'),list=get('files-list');
 filter.value='glob:*.md';filter.handlers.input();
 filter.handlers.compositionstart();
 filter.value='路径：资料';filter.handlers.input({isComposing:true});
 filter.handlers.compositionend({data:''});filter.handlers.input({isComposing:false});
 render(2,[...rows,change(3,'资料/b.rs')]);
 assert(!browseFiles(get,'ArrowDown',filter));
 assert(!key(h,'Escape',filter));assert.equal(filter.value,'路径：资料');
 assert.equal(list.children.length,1);assert.equal(fileAt(get).preview.textContent,'test.md');
 filter.value='路径：资料/**';filter.handlers.input({isComposing:true});
 filter.handlers.keyup({});assert.equal(list.children.length,2);
 filter.handlers.compositionstart();filter.value='glob:!';
 filter.handlers.compositionend({data:''});
 render(3,[...rows],{thread_id:'other'});get('files-toggle').click();
 t.mock.timers.tick(250);
 assert.equal(filter.value,'');assert.equal(list.children.length,2);
});

test('Find intersects question ranges and message types with the active scope and follows new groups',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const tool=(id,item_type,details='needle')=>({...message(id,'Tool','activity'),item_type,details});
 const rows=[message(50,'needle','user'),tool(51,'commandExecution'),message(20,'needle','user'),
  tool(21,'activityGroup'),tool(22,'commandExecution','needle NEEDLE'),tool(23,'fileChange'),
  message(24,'needle'),{...message(25,'needle'),item_type:'plan'},message(26,'needle','status'),
  message(0,'needle','user')];
 const render=revision=>api.render(view({revision,entries:[...rows],thread_id:'types'}));
 render(1);
 const expect=(q,count)=>{find(h,q);assert.equal(get('find-status').textContent,count?'1 / '+count:'No matches',q);};
 expect('in:question needle',2);
 expect('类型：问题，通知 needle',3);
 expect('in:reply needle',2);
 expect('in:reply -in:plan needle',1);
 expect('in:activity -in:group,change needle',3);
 expect('#last IN:command,CHANGE needle',3);
 assert(items.children[4].open&&!items.children[3].open);
 scope(h,'changes');assert.equal(get('find-status').textContent,'1 / 1');
 assert(!items.children[4].open&&items.children[5].open);
 scope(h,'assistant');assert.equal(get('find-status').textContent,'No matches');
 scope(h,'all');
 expect('#2..last 类型：命令、分组 -类型：变更',2);
 assert(items.children[3].dataset.findCurrent);
 expect('#last in:command needle',2);
 rows[4]={...rows[4],item_type:'activityGroup'};render(2);
 assert.equal(get('find-status').textContent,'No matches');
 expect('#last 类型：分组 needle',3);
 rows.push(message(31,'new','user'),tool(32,'commandExecution'));render(3);
 assert.equal(get('find-status').textContent,'No matches');
 expect('#2..last 类型：命令、分组 needle',4);
});

test('Find requires phrases in the same message across rendered blocks and excludes a whole activity',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const code='## Build **status**\n\n~~~js\nconst result = "核对";\n~~~\n\nERROR error';
 const command={...message(4,'Build status','activity'),item_type:'commandExecution',details:'src/main.rs\nerror Error'};
 const rows=[message(1,'Question','user'),message(2,code),message(3,'retry'),
  command,{...command,id:5,details:'src/main.rs\nerror\nretry'},
  {...message(6,'error only'),paths:['src/main.rs']}];
 api.render(view({entries:rows,approval:{token:3,kind:'file',text:'Private approval'}}));
 get('input').value='private draft';
 const expect=(q,count)=>{find(h,q);assert.equal(get('find-status').textContent,count?'1 / '+count:'No matches',q);};
 expect('has:"build status" has:"const result" -has:retry error',2);
 expect('含：「Build status」 含：核对 -含：“retry” ERROR',2);
 expect('has:"Build status const" error',0);
 expect('has:"Quote code" error',0);
 expect('has:"private approval" error',0);
 expect('has:"private draft" error',0);
 expect('#last has:src/main.rs -has:retry error',2);
 assert(items.children[3].open&&!items.children[4].open);
 expect('#last in:command has:"build status" -has:retry error',2);
 expect('in:command -has:src/main.rs',0);
 expect('in:command has:ERROR',2);
 assert(items.children[3].open);
 get('find-prev').click();assert(!items.children[3].open&&items.children[4].open);
 assert(key(h,'Enter',get('find'),{altKey:true}));
 assert(items.children[4].open&&items.children[4].dataset.contextCurrent);
 assert.equal(get('input').value,'private draft');assert(!get('approval').hidden);
});

test('Find keeps punctuation and spaces literal and invalid filters never broaden results or allow jumps',()=>{
 const h=transcriptHarness(),{api,get}=h;
 api.render(view({entries:[message(1,'in:reply   alpha'),message(2,'-has:retry'),message(3,'含：abc'),
  message(4,'A  B has:test'),message(5,'[a+b] 🧪'),message(6,'aab 🧪')]}));
 const field=get('find'),status=get('find-status');
 for(const q of ['\\in:reply   alpha','\\-has:retry','\\含：abc','A  B has:test','in:reply A  B has:test',
                  'in:reply \\in:reply','has:[a+b] 🧪',"has:'A  B' has:test"]){
  find(h,q);assert.equal(status.textContent,'1 / 1',q);
 }
 for(const q of ['has:', '-has:', 'in:reply,nonsense', 'in:,reply', '-in:command,', '类型：无效',
                  '含：「未完成','has:"a"x', "has:''", '-has:" "', 'in:reply '.repeat(17)+'a','a'.repeat(513)]){
  find(h,q);assert.equal(field.attributes['aria-invalid'],'true',q);
  assert(get('find-go').disabled&&get('find-next').disabled&&get('find-prev').disabled);
  assert(status.textContent&&!status.textContent.includes('/'));
  assert(!key(h,'Enter',field,{altKey:true}));
 }
 find(h,'in:reply '.repeat(16)+'alpha');assert.equal(status.textContent,'1 / 1');
 assert.equal(field.attributes['aria-invalid'],'false');
 find(h,'in:');get('find-clear').click();assert.equal(field.attributes['aria-invalid'],'false');
 assert.equal(status.textContent,'');
});

test('phrase filters rescan changed messages only and reject a pending jump when streaming adds excluded text',()=>{
 const h=transcriptHarness(),{get,api,items}=h,go=get('find-go');
 const render=(revision,text)=>api.render(view({revision,thread_id:'stream',running:true,
  entries:[message(1,'Build','user'),message(2,text),message(3,'src/test.rs ERROR')]}));
 render(1,'src/main.rs Error');find(h,'#last has:src/ -has:retry ERROR');
 assert.equal(get('find-status').textContent,'1 / 2');
 // Keep the geometry mock from reading the paragraph to estimate its height.
 items.children[2].testHeight=100;
 const body=items.children[2].querySelectorAll('pre')[0];
 const unchanged=body.textContent;
 let reads=0;
 Object.defineProperty(body,'textContent',{get(){reads++;return unchanged;}});
 go.handlers.pointerdown();
 render(2,'src/main.rs Error retry');
 assert.equal(reads,0);
 assert.equal(get('find-status').textContent,'1 / 1');assert(items.children[2].dataset.findCurrent);
 go.handlers.click({detail:1});assert(get('find').value);
 render(3,'src/main.rs Error Error');assert.equal(get('find-status').textContent,'3 / 3');
 assert.equal(reads,0);
});

test('Find waits for GTK commit before changing filters, jumping, or closing, and cancels pending work on switch',t=>{
 const h=transcriptHarness(),{api,get}=h;
 get('open').click();
 const render=(revision,thread_id)=>api.render(view({revision,thread_id,entries:[message(1,'确认 确认'),message(2,'测试')]}));
 render(1,'a');get('find-toggle').click();
 const field=get('find'),go=get('find-go'),status=get('find-status');
 find(h,'确认');assert.equal(status.textContent,'1 / 2');
 go.handlers.pointerdown();field.handlers.compositionstart();find(h,'类型：');
 field.handlers.compositionend({data:''});field.handlers.input({isComposing:false});
 assert(go.disabled&&get('find-prev').disabled&&get('find-next').disabled);
 assert(key(h,'Escape',field));assert(!get('panel').hidden&&!get('find-bar').hidden);
 render(2,'a');assert.equal(status.textContent,'1 / 2');
 assert(!key(h,'Enter',field,{altKey:true}));
 field.value='类型：回复 测试';field.handlers.input({isComposing:true});field.handlers.keyup({});
 assert.equal(status.textContent,'1 / 1');assert(!go.disabled);
 go.handlers.click({detail:1});assert.equal(field.value,'类型：回复 测试');
 field.handlers.compositionstart();field.handlers.compositionend({data:''});
 t.mock.timers.tick(200);assert(!go.disabled&&!get('find-next').disabled);
 field.handlers.compositionstart();find(h,'in:notice');field.handlers.compositionend({data:''});
 render(3,'b');t.mock.timers.tick(200);
 assert.equal(field.value,'');assert.equal(status.textContent,'');assert(go.disabled);
});

test('Results pages matching messages, keeps occurrence navigation distinct and restores the reader on Esc',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const rows=Array.from({length:43},(_,i)=>[message(2*i+1,'question '+i,'user'),
  message(2*i+2,'Hit before '+i+' HIT after')]).flat();
 get('open').click();api.render(view({entries:rows}));
 get('question-prev').click();
 const original=items.scrollTop,question=get('questions').value;
 get('find-toggle').click();
 const results=get('find-results'),toggle=get('find-results-toggle'),list=get('find-list');
 const field=get('find'),status=get('find-status');
 const current=()=>list.children.find(button=>button.attributes['aria-current']==='true');
 assert(results.hidden&&toggle.disabled);
 find(h,'#2..last in:reply hit');
 assert(!toggle.disabled&&results.hidden);
 assert(key(h,'ArrowDown'));assert.equal(toggle.attributes['aria-expanded'],'true');
 assert.equal(status.textContent,'1 / 84');assert.equal(get('find-page').textContent,'1–20 of 42 messages');
 assert.equal(list.children.length,20);assert.equal(current().children[0].textContent,'#2 · Reply · 1/2');
 assert(key(h,'Enter'));assert.equal(current().querySelectorAll('mark')[0].textContent,'HIT');
 assert.equal(status.textContent,'2 / 84');assert.equal(current().children[0].textContent,'#2 · Reply · 2/2');
 assert(key(h,'PageDown'));assert.equal(status.textContent,'41 / 84');
 assert.equal(get('find-page').textContent,'21–40 of 42 messages');
 assert.equal(current().children[0].textContent,'#22 · Reply · 1/2');
 get('find-later').click();assert.equal(list.children.length,2);assert(get('find-later').disabled);
 assert.equal(current().children[0].textContent,'#42 · Reply · 1/2');
 assert(!key(h,'End'));assert(key(h,'End',current()));assert.equal(status.textContent,'83 / 84');
 assert(key(h,'ArrowDown'));assert.equal(status.textContent,'1 / 84');
 assert(key(h,'ArrowUp'));assert.equal(status.textContent,'83 / 84');
 get('find-earlier').click();assert.equal(status.textContent,'41 / 84');
 assert(key(h,'PageUp'));assert.equal(status.textContent,'1 / 84');
 assert(key(h,'ArrowDown'));assert.equal(status.textContent,'3 / 84');
 assert(key(h,'Escape'));assert(results.hidden&&!get('find-bar').hidden);
 assert.equal(list.children.length,0);assert.equal(status.textContent,'3 / 84');
 assert.equal(field.value,'#2..last in:reply hit');
 assert(key(h,'Escape'));assert(get('find-bar').hidden);
 assert.equal(items.scrollTop,original);assert.equal(get('questions').value,question);
});

test('Results render a safe snippet across tokens and only build buttons for a bounded page',()=>{
 const h=transcriptHarness(),{get,api}=h;
 const dense='x'.repeat(150000);
 const sample='## Heading\n\n🧪'+'y'.repeat(17)+'Alpha **beta** 📚 <script>bad</script>\u202eend';
 api.render(view({entries:[message(1,'Review','user'),message(2,dense),message(3,sample)]}));
 get('find-toggle').click();find(h,'x');
 const list=get('find-list'),toggle=get('find-results-toggle');
 assert.equal(list.children.length,0);
 toggle.click();
 assert.equal(list.children.length,1);assert.equal(get('find-status').textContent,'1 / 150000');
 assert(list.textContent.length<120);
 find(h,'has:Heading alpha beta');
 assert.equal(list.children.length,1);
 assert.equal(list.querySelectorAll('mark')[0].textContent,'Alpha beta');
 assert(list.textContent.includes('<script>bad</script>'));
 assert.equal(list.querySelectorAll('script').length,0);
 assert(!list.textContent.includes('\u202e')&&list.textContent.isWellFormed());
 const old=list.children[0];
 find(h,'has:');assert(get('find-results').hidden&&toggle.disabled);
 old.click();assert.equal(get('find').value,'has:');
});

test('Results preserve untouched previews, retire changed rows on streaming, and clear on thread switches',()=>{
 const h=transcriptHarness(),{get,api,items}=h;
 const render=(revision,entries,thread_id='a')=>api.render(view({revision,entries,thread_id,running:true}));
 const rows=[message(1,'first','user'),message(2,'alpha body'),message(3,'alpha second')];
 render(1,rows);get('find-toggle').click();find(h,'alpha');get('find-results-toggle').click();
 const list=get('find-list'),panel=get('find-results'),query=get('find');
 const [first,retired]=list.children;
 const body=items.children[1].querySelectorAll('pre')[0],text=body.textContent;
 items.children[1].testHeight=100;
 let reads=0;
 Object.defineProperty(body,'textContent',{get(){reads++;return text;}});
 render(2,[rows[0],rows[1],message(3,'alpha modified')]);
 assert.equal(list.children[0],first);assert.equal(reads,0);
 assert.notEqual(list.children[1],retired);retired.click();assert(!panel.hidden&&items.children[1].dataset.findCurrent);
 render(3,[message(7,'old','user'),message(8,'alpha oldest'),...rows]);
 assert.equal(get('find-status').textContent,'2 / 3');assert.equal(list.children[1],first);
 assert.equal(first.children[0].textContent,'#2 · Reply');
 query.handlers.compositionstart();
 assert(!key(h,'ArrowUp'));list.children[0].click();
 assert(!panel.hidden);assert.equal(get('find-status').textContent,'2 / 3');
 query.handlers.compositionend();list.children[0].click();
 assert(panel.hidden&&query.focused);assert.equal(get('find-status').textContent,'1 / 3');
 get('find-results-toggle').click();
 render(4,rows,'b');assert(panel.hidden);assert.equal(list.textContent,'');
 first.click();assert.equal(get('find').value,'');
});

test('Results coordinate with Files, preserve unsent text and leave search on the exact folded match',()=>{
 const h=transcriptHarness(),{get,api,items}=h;
 const entries=[message(1,'new','user'),message(2,'test lib.rs'),
  {...message(3,'Action','activity'),details:'test abc\ntest xyz',item_type:'commandExecution'}];
 get('open').click();api.render(view({entries}));
 get('input').value='unsent';get('find-toggle').click();find(h,'test');
 const results=get('find-results'),toggle=get('find-results-toggle'),files=get('files-pane');
 toggle.click();assert(!results.hidden);
 get('files-toggle').click();assert(results.hidden&&!files.hidden);
 toggle.click();assert(!results.hidden&&files.hidden);
 assert(key(h,'ArrowDown'));assert(key(h,'Enter'));
 const current=get('find-list').children[1];
 assert.equal(current.children[0].textContent,'#1 · Command · 2/2');
 assert(!key(h,'Enter',current,{altKey:true,ctrlKey:true}));
 assert(key(h,'Enter',current,{altKey:true}));
 assert(results.hidden&&get('find-bar').hidden);
 assert(items.children[2].open&&items.children[2].dataset.contextCurrent);
 assert.equal(get('input').value,'unsent');
});

test('Find options narrow Unicode literals and code identifiers, keeping punctuation and astral offsets exact',()=>{
 const h=transcriptHarness(),{api,get}=h;
 const text='name Name name_v2 name2 _name 名name 𠮷name (name)\n'+
  '编译 编译器 重编译 （编译） 编译_ 🧭编译 𠮷 𠮷𠮷 𐐀 𐐨# 𐐨_ a𐐨\n'+
  'cafe cafe\u0301 café e\u0301 e\u0301s x🙂x🙂 x.x. xa.a.a value.𠮷 .𠮷name';
 api.render(view({entries:[message(1,text,'user')]}));get('find-toggle').click();
 const expect=(q,count)=>{find(h,q);assert.equal(get('find-status').textContent,count?'1 / '+count:'No matches',q);};
 expect('name',9);
 const word=get('find-word'),sensitive=get('find-case');
 assert.equal(word.getAttribute('aria-pressed'),'false');
 word.click();assert.equal(word.getAttribute('aria-pressed'),'true');
 expect('name',3);expect('编译',3);expect('𠮷',2);expect('𐐀',2);
 expect('cafe',1);expect('e\u0301',1);expect('x🙂',2);expect('x.',2);expect('a.a',1);
 expect('.𠮷',1);get('find-results-toggle').click();
 const mark=()=>get('find-list').querySelectorAll('mark')[0].textContent;
 assert.equal(mark(),'.𠮷');
 expect('x🙂',2);get('find-next').click();assert.equal(mark(),'x🙂');
 expect('𐐀',2);get('find-next').click();assert.equal(mark(),'𐐨');
 sensitive.click();assert.equal(mark(),'𐐀');assert.equal(get('find-status').textContent,'1 / 1');
 expect('name',2);expect('Name',1);expect('NAME',0);
 word.click();expect('Name',1);expect('name',8);
});

test('Case and Word apply to required, excluded and anchor phrases independently of field names and scope',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const command=(id,details)=>({...message(id,'Build report','activity'),item_type:'commandExecution',details});
 const entries=[message(1,'test','user'),command(2,'OK'),message(3,'again','user'),
  command(4,'src/lib.rs\nOK\nOK'),command(5,'src/lib.rs\nok\nRetry'),
  command(6,'src/lib.rs\nOK_OK\nretry'),command(7,'src/lib.rs\nOK\nretrying'),message(8,'Build report OK')];
 api.render(view({entries}));get('find-toggle').click();
 const expect=(q,count)=>{find(h,q);assert.equal(get('find-status').textContent,count?'1 / '+count:'No matches',q);};
 const query='#2..LAST IN:COMMAND 含：「Build report」 HAS:src/ -含：retry OK';
 expect(query,2);
 get('find-word').click();expect(query,3);
 get('find-case').click();expect(query,3);
 expect('#last 类型：命令 has:src/ -HAS:Retry OK',3);
 expect('#last 类型：命令 含：「build report」 OK',0);
 expect('#last 类型：命令 含：Build -含：retry OK',3);
 expect('#last 类型：命令 含：OK -含：retry 含：Build',2);
 assert(items.children[3].open);
 get('find-results-toggle').click();
 assert.equal(get('find-list').querySelectorAll('mark')[0].textContent,'OK');
 scope(h,'changes');assert.equal(get('find-status').textContent,'No matches');
 scope(h,'activity');assert.equal(get('find-status').textContent,'1 / 2');
 expect('#last in:command',4);
 expect('#last in:command has:build',0);
 expect('#last in:command has:Build',4);
 expect('#last in:command has:src/lib.rs OK_OK',1);
 assert(key(h,'Enter',get('find'),{altKey:true}));
 assert(items.children[5].open&&items.children[5].dataset.contextCurrent);
 for(const id of ['find-case','find-word'])assert.equal(get(id).getAttribute('aria-pressed'),'false');
});

test('Find keeps the exact current occurrence through mode changes and fences retired clicks and IME',t=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const entries=[message(1,'Begin','user'),message(2,'Test TEST test_more test more test tail'),message(3,'test')];
 api.render(view({entries,thread_id:'example'}));get('find-toggle').click();
 const field=get('find'),word=get('find-word'),sensitive=get('find-case'),go=get('find-go');
 const alt=(value,extra={})=>key(h,value,field,{altKey:true,...extra});
 const status=()=>get('find-status').textContent;
 const options=()=>get('find-options-status').textContent;
 find(h,'test');get('find-results-toggle').click();
 for(let i=0;i<3;i++)key(h,'Enter');
 assert.equal(status(),'4 / 6');
 go.handlers.pointerdown();const stale=get('find-list').children[0];
 assert(alt('C'));assert.equal(status(),'2 / 4');assert.equal(options(),'Match case on, whole word off');
 go.handlers.click({detail:1});stale.click();assert(!get('find-results').hidden);
 assert(alt('w'));assert.equal(status(),'1 / 3');assert.equal(options(),'Match case on, whole word on');
 assert(alt('w',{repeat:true}));assert.equal(status(),'1 / 3');
 assert(!alt('c',{ctrlKey:true}));assert(!alt('W',{shiftKey:true}));assert(!alt('c',{isComposing:true}));
 assert(!key(h,'c',get('input'),{altKey:true}));
 assert(alt('c'));assert.equal(status(),'3 / 5');
 assert(alt('w'));assert.equal(status(),'4 / 6');
 field.handlers.compositionstart();find(h,'TEST');field.handlers.compositionend({data:''});
 assert(word.disabled&&sensitive.disabled);word.click();assert(!alt('w'));assert.equal(status(),'4 / 6');
 t.mock.timers.tick(200);
 assert(!word.disabled&&!sensitive.disabled);assert.equal(status(),'1 / 6');
 assert(alt('c'));assert.equal(status(),'1 / 1');assert(items.children[1].dataset.findCurrent);
 get('find-clear').click();assert.equal(options(),'');assert.equal(sensitive.getAttribute('aria-pressed'),'false');
 word.click();assert(!get('find-clear').disabled);
 find(h,'has:');assert.equal(field.getAttribute('aria-invalid'),'true');
 sensitive.click();assert(go.disabled);assert.equal(status(),'Enter a value');
 assert(key(h,'Escape'));assert.equal(options(),'');
 get('find-toggle').click();word.click();find(h,'test');
 api.render(view({revision:2,entries,thread_id:'different'}));
 assert.equal(field.value,'');assert.equal(options(),'');assert.equal(word.getAttribute('aria-pressed'),'false');
});

test('Word search supports dense adjacent hits without per-hit markup or rescanning stable messages',()=>{
 const h=transcriptHarness(),{get,api,items}=h;
 const entries=[message(1,'x.'.repeat(90000),'user'),message(2,'x'.repeat(150000),'user')];
 const render=revision=>api.render(view({revision,entries,thread_id:'dense'}));
 render(1);get('find-toggle').click();get('find-word').click();
 find(h,'x.');
 assert.equal(get('find-status').textContent,'1 / 90000');
 get('find-results-toggle').click();get('find-prev').click();
 const list=get('find-list');
 assert.equal(list.children.length,1);assert(list.textContent.length<120);
 assert.equal(list.querySelectorAll('mark')[0].textContent,'x.');
 assert.equal(get('find-status').textContent,'90000 / 90000');
 const row=items.children[0];row.testHeight=100;
 const block=row.querySelectorAll('pre')[0],text=block.textContent;
 let reads=0;
 Object.defineProperty(block,'textContent',{get(){reads++;return text;}});
 render(2);assert.equal(reads,0);
 find(h,'x'.repeat(512));assert.equal(get('find-status').textContent,'No matches');
});

function matchJump(h){
 const {get}=h,dialog=get('match-dialog'),number=get('match-number'),preview=get('match-preview');
 const type=value=>{number.value=value;number.handlers.input({});};
 return {dialog,number,preview,type,accept:get('match-accept'),toggle:get('find-jump'),
  status:()=>get('find-status').textContent,
  open:()=>key(h,'g',get('find'),{ctrlKey:true}),press:(value,opts={})=>key(h,value,number,opts)};
}

test('Ctrl+G previews exact occurrences, accepts fullwidth digits and preserves reading position on cancel',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const entries=[message(1,'Start','user'),message(2,'x'.repeat(150000)),
  {...message(3,'Build','activity'),item_type:'commandExecution',details:'x tail'},message(4,'End')];
 api.render(view({entries}));get('find-toggle').click();
 const j=matchJump(h);assert(j.toggle.hidden&&j.toggle.disabled);
 get('input').value='keep this';find(h,'#last -in:question x');get('find-results-toggle').click();
 assert.equal(j.status(),'1 / 150001');assert(j.open());assert(j.dialog.open&&j.number.focused&&j.number.selected);
 const top=items.scrollTop;
 for(const invalid of ['0','150002','1e4','-2','+1','1.5','1 2','1,000','','99999999999999999999999999999999']){
  j.type(invalid);assert.equal(j.number.getAttribute('aria-invalid'),'true',invalid);
  assert(j.accept.disabled);assert(j.press('Enter'));assert(j.dialog.open);assert.equal(j.preview.textContent,'');
 }
 j.type(' １５０００１ ');assert.equal(j.preview.children[0].textContent,'#1 · Command · 1/1');
 assert.equal(j.preview.querySelectorAll('mark')[0].textContent,'x');assert(!items.children[2].open);
 assert(j.press('Escape'));assert(!j.dialog.open);assert.equal(items.scrollTop,top);assert(!get('find-results').hidden);
 j.toggle.click();j.type('00123456');assert(j.press('Enter',{repeat:true}));assert(j.dialog.open);
 assert(j.press('Enter'));assert.equal(j.status(),'123456 / 150001');assert.equal(j.preview.textContent,'');
 assert(key(h,'Enter',get('find'),{repeat:true}));assert.equal(j.status(),'123456 / 150001');
 assert.equal(get('find-list').children[0].children[0].textContent,'#1 · Reply · 123456/150000');
 j.open();assert.equal(j.number.value,'123456');get('match-last').click();
 assert.equal(j.status(),'150001 / 150001');assert(items.children[2].open);
 j.open();get('match-first').click();assert.equal(j.status(),'1 / 150001');assert(!items.children[2].open);
 j.open();j.type('150001');j.accept.click();assert(items.children[2].open);
 assert(key(h,'Enter',get('find'),{altKey:true}));assert(items.children[2].dataset.contextCurrent);
 assert.equal(get('input').value,'keep this');assert(j.toggle.hidden&&j.toggle.disabled);
});

test('A jump tracks live results, retires pending clicks and clears its preview when matches or threads disappear',()=>{
 const h=transcriptHarness(),{api,get,items}=h;
 const render=(revision,texts,thread_id='one')=>api.render(view({revision,thread_id,
  entries:texts.map((t,i)=>message(i+1,t))}));
 render(1,['hit first','hit second']);get('find-toggle').click();find(h,'hit');
 const j=matchJump(h);j.open();j.type('2');const preview=j.preview.children[1];
 render(2,['hit first','hit second','hit third']);
 assert.equal(j.number.value,'2');assert.equal(j.preview.children[1],preview);
 assert(get('match-hint').textContent.endsWith('3'));
 j.accept.handlers.pointerdown();render(3,['hit first','hit replacement','hit third']);
 j.accept.handlers.click({detail:1});assert(j.dialog.open);assert(j.preview.textContent.includes('replacement'));
 render(4,['hit first']);assert(j.dialog.open&&j.accept.disabled);assert.equal(j.preview.textContent,'');
 render(5,['hit first','hit new']);assert(!j.accept.disabled);j.accept.click();
 assert.equal(j.status(),'2 / 2');assert(items.children[1].dataset.findCurrent);
 j.open();render(6,['gone']);assert(!j.dialog.open&&j.toggle.disabled);assert.equal(j.number.value,'');
 render(7,['hit again']);j.open();render(8,['hit again'],'two');
 assert(!j.dialog.open);assert.equal(j.preview.textContent,'');assert.equal(get('match-hint').textContent,'');
});

test('Match number waits for the GTK commit, dismisses only one layer and resets on hide',t=>{
 const h=transcriptHarness(),{api,get}=h;
 get('open').click();api.render(view({entries:[message(1,'ok OK Ok')]}));get('find-toggle').click();
 find(h,'ok');const j=matchJump(h);
 assert(!key(h,'g',get('input'),{ctrlKey:true}));
 get('find').handlers.compositionstart();assert(!j.open());j.toggle.click();assert(!j.dialog.open);
 get('find').handlers.compositionend();j.open();j.number.handlers.compositionstart();
 j.type('２');j.number.handlers.compositionend({data:''});
 assert(j.accept.disabled&&get('match-last').disabled);j.accept.click();get('match-last').click();
 assert(j.press('Escape'));j.press('Enter');assert(j.dialog.open);assert.equal(j.status(),'1 / 3');
 j.number.value='３';j.number.handlers.input({isComposing:false});j.number.handlers.keyup({});
 assert(!j.accept.disabled);assert(j.press('Enter'));assert.equal(j.status(),'3 / 3');
 j.open();j.number.handlers.compositionstart();j.number.handlers.compositionend({data:''});
 get('hide').click();t.mock.timers.tick(250);
 assert(!j.dialog.open);assert.equal(j.number.value,'');assert.equal(j.preview.textContent,'');
 assert.equal(get('find').value,'ok');
});
test('Find bookmarks confirmed messages once and intersects saved results with all other filters',()=>{
 const h=harness(()=>assert.fail('bookmarks must stay local')), {get,api}=h;
 api.render(view({entries:[
  message(1,'Cache','user'),message(2,'Cache Cache cache'),message(3,'Cache'),
  {...message(4,'build','activity'),details:'build\nCache',item_type:'commandExecution'},
  message(0,'Cache','user'),
 ]}));
 const items=get('entries'),field=get('find'),star=get('find-bookmark'),saved=get('find-saved');
 const list=get('find-list'),status=()=>get('find-status').textContent;
 const alt=(k,options={})=>key(h,k,field,{altKey:true,...options});
 get('input').value='keep';get('find-toggle').click();find(h,'Cache');
 get('find-results-toggle').click();assert.equal(status(),'1 / 7');assert(saved.disabled);
 key(h,'ArrowDown');key(h,'Enter');assert.equal(status(),'3 / 7');
 const reply=list.children[1];
 assert(key(h,'b',reply,{altKey:true}));assert(alt('B',{repeat:true}));
 assert.equal(star.getAttribute('aria-pressed'),'true');
 assert.equal(saved.textContent,'Saved 1');assert.equal(list.children[1],reply);
 assert.match(reply.children[0].textContent,/^★ #1 · Reply · 2\/3$/);
 key(h,'ArrowUp');key(h,'ArrowUp');assert(star.disabled);star.click();
 assert.equal(saved.textContent,'Saved 1');
 key(h,'ArrowUp');star.click();assert.equal(saved.textContent,'Saved 2');
 assert(alt('s'));assert.equal(status(),'4 / 4');assert(items.children[3].open);
 assert.equal(list.children.length,2);
 find(h,'#last -in:question has:Cache Cache');assert.equal(status(),'1 / 4');
 assert(alt('c'));assert.equal(status(),'1 / 3');
 scope(h,'activity');assert.equal(status(),'1 / 1');assert(items.children[3].open);
 scope(h,'all');assert.equal(status(),'3 / 3');
 assert(alt('s'));assert.equal(status(),'4 / 4');assert.equal(saved.textContent,'Saved 2');
 assert(alt('s'));assert(key(h,'g',field,{ctrlKey:true}));
 assert.match(get('match-preview').textContent,/^★ #1 · Command/);
 get('match-first').click();assert.equal(status(),'1 / 3');
 key(h,'Enter');star.click();assert.equal(status(),'1 / 1');assert(items.children[3].open);
 assert.equal(saved.textContent,'Saved 1');
 get('find-clear').click();assert.equal(saved.getAttribute('aria-pressed'),'false');
 assert.equal(get('input').value,'keep');assert(!items.children[3].open);
});
test('With Find empty, Saved browses one anchor per bookmarked message, including folded activities',()=>{
 const h=harness(()=>assert.fail()),{get,api}=h;
 api.render(view({entries:[message(1,'xx','user'),message(2,'xxx'),
  {...message(3,'Run','activity'),details:'Run\nxx'}]}));
 const items=get('entries'),saved=get('find-saved'),star=get('find-bookmark');
 const status=()=>get('find-status').textContent;
 items.scrollHeight=1100;items.scrollTop=175;
 get('find-toggle').click();find(h,'x');star.click();get('find-prev').click();star.click();
 assert(key(h,'Escape'));assert.equal(saved.textContent,'Saved 2');
 get('find-toggle').click();saved.click();assert.equal(get('find').value,'');
 assert.equal(status(),'1 / 2');assert(!get('find-clear').disabled);
 assert(key(h,'F3',get('input'),{shiftKey:true}));assert.equal(status(),'2 / 2');
 assert(items.children[2].open);assert(key(h,'Enter'));assert.equal(status(),'1 / 2');
 find(h,'x');assert.equal(status(),'1 / 4');find(h,'');assert.equal(status(),'1 / 2');
 get('find-jump').click();get('match-last').click();assert.equal(status(),'2 / 2');
 items.scrollTop=880;assert(key(h,'Escape'));assert.equal(items.scrollTop,175);
 get('find-toggle').click();saved.click();star.click();assert.equal(status(),'1 / 1');
 star.click();assert.equal(status(),'No bookmarks');assert(star.disabled&&!saved.disabled);
 saved.click();assert.equal(status(),'');assert(saved.disabled);
});
test('Bookmarks follow streaming IDs, reject stale presses and retire on eviction, replacement or session change',async()=>{
 const h=harness(async name=>{assert.equal(name,'codex_ide_close');return null;}),{get,api}=h;
 const render=(revision,entries,extra={})=>api.render(view({revision,entries,thread_id:'A',...extra}));
 const first=message(2,'needle'),late=message(3,'needle');
 const field=get('find'),saved=get('find-saved'),star=get('find-bookmark');
 render(1,[first,late]);get('find-toggle').click();find(h,'needle');star.click();
 const rich=message(2,'**needle** needle');
 render(2,[message(1,'needle','user'),rich,late]);
 assert.equal(get('find-status').textContent,'2 / 4');assert.equal(star.textContent,'★');
 saved.click();assert.equal(get('find-status').textContent,'1 / 2');
 render(3,[message(2,'changed'),late]);assert.equal(get('find-status').textContent,'No matches');
 assert.equal(saved.textContent,'Saved 1');
 render(4,[first,late]);assert.equal(get('find-status').textContent,'1 / 1');
 saved.click();star.handlers.pointerdown();render(5,[late]);star.handlers.click({detail:1});
 assert.equal(saved.textContent,'Saved 0');assert.equal(star.textContent,'☆');
 star.handlers.keydown({key:' '});render(5,[first]);star.handlers.click({detail:0});
 assert.equal(saved.textContent,'Saved 0');render(5,[late]);
 star.click();get('find-close').click();render(6,[message(3,'needle','user')]);
 assert.equal(saved.textContent,'Saved 0');
 get('find-toggle').click();find(h,'needle');star.click();saved.click();
 render(7,[late],{thread_id:'B'});assert.equal(saved.textContent,'Saved 0');
 assert.equal(field.value,'');assert.equal(get('find-options-status').textContent,'');
 get('find-toggle').click();find(h,'needle');star.click();
 render(8,[late],{thread_id:'B',root:'/other'});assert(saved.disabled);
 get('find-toggle').click();find(h,'needle');star.click();
 await get('close').click();assert.equal(saved.textContent,'Saved 0');
});
for(const id of ['find-bookmark','find-go'])test(`${id} keeps the initial Space target through auto-repeat and eviction`,()=>{
 const h=harness(()=>assert.fail()),{api,get}=h;
 const first=message(1,'needle'),next=message(2,'needle'),button=get(id);
 api.render(view({entries:[first,next]}));
 get('find-toggle').click();find(h,'needle');button.focus();
 button.handlers.keydown({key:' '});
 api.render(view({revision:2,entries:[next]}));
 assert(!button.disabled);
 button.handlers.keydown({key:' ',repeat:true});
 button.handlers.click({detail:0});
 assert.equal(get('find-saved').textContent,'Saved 0');
 assert.equal(get('find-bar').hidden,false);
 // A fresh press on the surviving message still activates once on release.
 button.handlers.keydown({key:' '});
 button.handlers.keydown({key:' ',repeat:true});
 button.handlers.click({detail:0});
 assert.equal(get('find-saved').textContent,id==='find-bookmark'?'Saved 1':'Saved 0');
 assert.equal(get('find-bar').hidden,id==='find-go');
});
test('Bookmark shortcuts respect GTK composition and preserve scope and options when browsing without a query',t=>{
 const h=harness(()=>assert.fail()),{get,api}=h;
 const field=get('find'),star=get('find-bookmark'),saved=get('find-saved');
 const alt=(k,options={})=>key(h,k,field,{altKey:true,...options});
 api.render(view({entries:[message(1,'编译','user'),message(2,'编译')]}));
 get('find-toggle').click();find(h,'编译');assert(alt('b'));key(h,'Enter');star.click();
 assert(!alt('s',{ctrlKey:true}));assert(!alt('b',{shiftKey:true}));
 assert(!key(h,'b',get('input'),{altKey:true}));assert(!alt('b',{isComposing:true}));
 star.handlers.pointerdown();field.handlers.compositionstart();find(h,'编');
 field.handlers.compositionend({data:''});assert(!alt('s')&&!alt('b'));assert(star.disabled&&saved.disabled);
 find(h,'编译');t.mock.timers.tick(200);star.handlers.click({detail:1});assert.equal(saved.textContent,'Saved 2');
 get('find-clear').click();scope(h,'assistant');get('find-word').click();
 assert(alt('s'));assert.equal(get('find-status').textContent,'1 / 1');assert(alt('s'));
 assert.equal(get('find-scope').value,'assistant');assert.equal(get('find-word').getAttribute('aria-pressed'),'true');
 assert.equal(get('find-status').textContent,'');
});

function excerptSearch(entries,term,invoke){
 const h=transcriptHarness(invoke),{api,get}=h;
 const render=(revision,records,extra={})=>api.render(view({thread_id:'thread',revision,entries:records,...extra}));
 get('open').click();render(1,entries);get('find-toggle').click();find(h,term);
 const field=get('find'),dialog=get('excerpts'),preview=get('excerpts-preview');
 return {...h,field,dialog,preview,render,copy:get('excerpts-copy'),open:()=>key(h,'y',field,{altKey:true}),
  summary:()=>get('excerpts-summary').textContent,feedback:()=>get('excerpts-status').textContent};
}

test('Alt+Y copies exactly the reviewed excerpts and no unconfirmed input, draft, query or additional blocks',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const h=excerptSearch([
  message(1,'Private question','user'),
  {...message(2,'**Cache** #2\n\nsecond Cache 🙂 example\n\nDo not share this paragraph'),paths:['hidden-file']},
  {...message(3,'Tool title','activity'),item_type:'commandExecution',details:'Cache\u202E\u0007\nresult'},
  {...message(4,'unconfirmed Cache','status'),item_type:'unconfirmedInput'},
  message(0,'pending Cache','user'),
 ],'#1 Cache');
 const {get,items,copy,preview,dialog,field}=h;
 get('input').value='Draft remains private';get('find-results-toggle').click();
 key(h,'Enter');const top=items.scrollTop;
 assert(h.open());assert(dialog.open);assert.equal(preview.value,'#1 · Reply · 2/2\n> second Cache 🙂 example');
 get('excerpts-all').click();assert.deepEqual(writes,[]);
 assert.equal(preview.value,'#1 · Reply · 2/2\n> second Cache 🙂 example\n\n#1 · Command\n> Cache result');
 assert.match(h.summary(),/2 excerpts .* 1 unconfirmed omitted/);
 const expected=preview.value;await copy.click();assert.deepEqual(writes,[expected]);assert.equal(h.feedback(),'Copied');
 assert(key(h,'F3',preview));assert.equal(get('find-status').textContent,'2 / 4');
 assert(key(h,'Escape',preview));assert(!dialog.open&&field.focused);assert.equal(preview.value,'');
 assert.equal(items.scrollTop,top);assert.equal(get('input').value,'Draft remains private');
 assert(!get('find-results').hidden);assert.equal(field.value,'#1 Cache');
 find(h,'Cache');get('find-prev').click();h.open();
 assert(copy.disabled);assert.equal(preview.value,'');assert.match(h.summary(),/confirmed/);
 get('excerpts-all').click();assert.match(h.summary(),/2 unconfirmed omitted/);assert.equal(preview.value,expected.replace('2/2\n> second Cache 🙂 example','1/2\n> Cache #2'));
});
test('Excerpt scopes follow the selected page and bookmarks, with hard message and UTF-8 limits',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:101},(_,i)=>message(i+1,'Hit '+(i+1)));
 const h=excerptSearch(entries,'Hit'),{get,copy,preview}=h;
 get('find-results-toggle').click();get('find-bookmark').click();key(h,'PageDown');get('find-bookmark').click();
 get('find-copy').click();assert.equal(preview.value,'Reply\n> Hit 21');
 get('excerpts-page').click();assert.equal(preview.value.split('\n\n').length,20);
 assert(preview.value.endsWith('Hit 40'));get('excerpts-all').click();
 assert(copy.disabled&&!preview.value);assert.match(h.summary(),/Over 100/);await copy.click();assert.deepEqual(writes,[]);
 get('excerpts-cancel').click();get('find-saved').click();h.open();get('excerpts-all').click();
 assert.equal(preview.value,'Reply\n> Hit 1\n\nReply\n> Hit 21');await copy.click();
 assert.deepEqual(writes,[preview.value]);
 get('excerpts-cancel').click();get('find-saved').click();h.render(2,entries.slice(0,100));
 h.open();get('excerpts-all').click();assert.match(h.summary(),/^100 excerpts/);assert(!copy.disabled);
 get('excerpts-cancel').click();const long='界'.repeat(512);
 h.render(3,Array.from({length:44},(_,i)=>message(i+1,long)));find(h,long);
 h.open();get('excerpts-all').click();assert(copy.disabled&&!preview.value);assert.match(h.summary(),/64 KiB/);
 await copy.click();assert.equal(writes.length,1);get('excerpts-page').click();
 assert(!copy.disabled);assert.match(h.summary(),/^20 excerpts/);
 assert(h.summary().includes(String(Buffer.byteLength(preview.value))));
});
test('An updated source invalidates the clipboard preview and stale Space, pointer and scope activations',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const first=message(1,'term A'),next=message(2,'term B');
 const h=excerptSearch([first,next],'term'),{get,copy,preview}=h;
 const refresh=get('excerpts-refresh'),all=get('excerpts-all');
 h.open();copy.handlers.pointerdown();h.render(2,[first,message(2,'term C')]);
 assert(refresh.hidden&&!copy.disabled);await copy.handlers.click({detail:1});assert.equal(writes.length,1);
 all.click();copy.handlers.pointerdown();h.render(3,[first,next]);
 assert(!refresh.hidden&&copy.disabled&&!preview.value);refresh.click();assert(preview.value.includes('term B'));
 await copy.handlers.click({detail:1});assert.equal(writes.length,1);
 copy.handlers.keydown({key:' '});h.render(4,[next]);refresh.click();copy.handlers.keydown({key:' ',repeat:true});
 await copy.handlers.click({detail:0});assert.equal(writes.length,1);
 preview.value='tampered';await copy.click();assert.equal(writes.length,1);assert(!refresh.hidden&&!preview.value);
 refresh.click();await copy.click();assert.equal(writes[1],'Reply\n> term B');
 h.render(5,[]);assert(!h.dialog.open&&!preview.value);assert.equal(h.feedback(),'');
});
test('Preview respects preedit and suppresses stale clipboard results after cancellation, hiding or switching sessions',async t=>{
 clipboard(t,null);
 const entries=[message(1,'literal')];
 const h=excerptSearch(entries,'literal'),{get,field,dialog,copy,preview}=h;
 assert(!key(h,'y',field,{altKey:true,isComposing:true}));assert(!key(h,'y',get('input'),{altKey:true}));
 field.handlers.compositionstart();field.handlers.compositionend({data:''});assert(!h.open());
 get('find-copy').click();assert(!dialog.open);t.mock.timers.tick(200);assert(h.open());
 await copy.click();assert.match(h.feedback(),/Copy failed/);assert.equal(preview.value,'Reply\n> literal');
 const pending=[];globalThis.navigator.clipboard={writeText:()=>new Promise(resolve=>pending.push(resolve))};
 const prior=copy.click();await copy.click();assert.equal(pending.length,1);
 get('excerpts-cancel').click();h.open();pending.shift()();await prior;assert.equal(h.feedback(),'');
 const hidden=copy.click();get('hide').click();assert(!dialog.open&&!preview.value);
 pending.shift()();await hidden;assert.equal(h.feedback(),'');
 get('open').click();h.open();const switched=copy.click();
 h.render(2,entries,{thread_id:'other'});assert(!dialog.open&&!preview.value&&!h.summary());
 pending.shift()();await switched;assert.equal(h.feedback(),'');
});

for(const [press,reason] of [['pointer','The Codex workspace changed.'],['Space','Select a Codex workspace']]){
 test(`An expired workspace retires an excerpt ${press} press but keeps the transcript readable`,async t=>{
  const writes=[];clipboard(t,async text=>writes.push(text));
  const h=excerptSearch([message(1,'retained reply')],'reply',async name=>{
   assert.equal(name,'codex_ide_snapshot');
   throw Error(reason);
  });
  const {copy,dialog,preview,get}=h;
  h.open();assert.equal(preview.value,'Reply\n> retained reply');
  if(press==='pointer')copy.handlers.pointerdown();
  else copy.handlers.keydown({key:' '});
  t.mock.timers.tick(100);await settle();
  assert(get('input').readOnly);
  assert(!dialog.open&&!preview.value&&!h.summary()&&copy.disabled);
  assert(h.open());assert.equal(preview.value,'Reply\n> retained reply');
  await copy.handlers.click({detail:press==='pointer'?1:0});
  assert.deepEqual(writes,[]);
  await copy.click();assert.deepEqual(writes,[preview.value]);
 });
}

function chooseExcerpts(entries,term='Hit'){
 const h=excerptSearch(entries,term),{get}=h;
 h.open();get('excerpts-choose').click();
 const list=get('excerpts-list'),boxes=()=>list.querySelectorAll('input');
 const toggle=i=>{const input=boxes()[i];input.checked=!input.checked;input.handlers.change();};
 const batch=get('excerpts-select'),only=get('excerpts-only');
 const togglePage=()=>{batch.checked=!batch.checked;batch.indeterminate=false;batch.handlers.change();};
 return {...h,list,boxes,toggle,batch,only,togglePage,earlier:get('excerpts-earlier'),later:get('excerpts-later'),
  clear:get('excerpts-clear'),refresh:get('excerpts-refresh')};
}
test('Choosing nonadjacent results follows transcript order and never exposes pending activity',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:41},(_,i)=>message(i+1,'Hit '+(i+1)));
 entries[1]={...message(2,'Hit private','status'),item_type:'unconfirmedInput'};
 entries.push(message(0,'Hit draft','user'));
 const h=chooseExcerpts(entries),{list,boxes,toggle,earlier,later,get,copy,preview}=h;
 assert(copy.disabled&&h.clear.disabled&&earlier.disabled&&!later.disabled&&!preview.value);
 assert.equal(boxes().length,20);assert(boxes()[1].disabled);assert(!list.textContent.includes('private'));
 toggle(1);assert(!preview.value);toggle(3);toggle(2);
 const retired=boxes()[0];later.click();later.click();
 assert.equal(get('excerpts-range').textContent,'41–42 of 42');
 assert(later.disabled&&boxes()[1].disabled&&!list.textContent.includes('draft'));
 retired.checked=true;retired.handlers.change();assert(!boxes()[0].checked&&!preview.value.includes('Hit 1'));
 toggle(0);earlier.click();toggle(5);earlier.click();
 assert(boxes()[2].checked&&boxes()[3].checked);toggle(2);
 const expected=[4,26,41].map(n=>'Reply\n> Hit '+n).join('\n\n');
 assert.equal(preview.value,expected);assert.deepEqual(writes,[]);
 assert.equal(h.summary(),'3 selected · '+Buffer.byteLength(expected)+' bytes');
 get('excerpts-choose').click();await copy.click();assert.deepEqual(writes,[expected]);
 h.clear.click();assert(copy.disabled&&h.clear.disabled&&!preview.value&&!boxes()[3].checked);
 later.click();assert(!boxes()[5].checked);toggle(3);
 get('excerpts-current').click();assert.equal(preview.value,'Reply\n> Hit 1');assert(!list.children.length);
 get('excerpts-choose').click();assert.equal(preview.value,'Reply\n> Hit 24');assert(boxes()[3].checked&&!copy.disabled);
});
test('A chooser revalidates off-page selections, retires stale presses and drops rows on workspace change',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:22},(_,i)=>message(i+1,'Hit '+(i+1)));
 const h=chooseExcerpts(entries),{list,toggle,boxes,later,preview,copy,refresh}=h;
 toggle(0);later.click();toggle(1);
 const old=boxes()[1],expected=preview.value;
 h.render(2,entries);assert.equal(boxes()[1],old);assert.equal(preview.value,expected);
 copy.handlers.pointerdown();toggle(0);await copy.handlers.click({detail:1});assert.deepEqual(writes,[]);
 copy.handlers.keydown({key:' '});
 const changed=[message(1,'Hit updated'),...entries.slice(1)];
 h.render(3,changed);assert(!refresh.hidden&&copy.disabled&&!preview.value&&!list.children.length);
 refresh.click();assert(copy.disabled&&!preview.value&&!boxes()[0].checked);toggle(0);
 assert.equal(preview.value,'Reply\n> Hit updated');
 await copy.handlers.click({detail:0});assert.deepEqual(writes,[]);
 h.render(4,[changed[0],message(2,'Hit changed'),...entries.slice(2)]);
 assert(!refresh.hidden&&!preview.value&&!list.children.length);
 refresh.click();toggle(0);h.render(5,entries.slice(1));
 assert(!refresh.hidden&&!preview.value&&!list.children.length);
 refresh.click();toggle(0);h.render(6,entries,{thread_id:'elsewhere'});
 assert(!h.dialog.open&&!list.children.length&&!preview.value&&!h.summary()&&copy.disabled);
});
test('Choose stays within 100 messages and requires a smaller selection above 64 KiB',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const h=chooseExcerpts(Array.from({length:105},(_,i)=>message(i+1,'Hit '+(i+1))));
 for(let page=0;page<5;page++){for(let i=0;i<20;i++)h.toggle(i);h.later.click();}
 const text=h.preview.value;assert.equal(text.split('\n\n').length,100);
 h.toggle(0);assert(!h.boxes()[0].checked);assert.match(h.feedback(),/Limit/);assert.equal(h.preview.value,text);
 h.earlier.click();h.toggle(19);h.later.click();h.toggle(1);
 assert(h.preview.value.endsWith('Hit 102'));await h.copy.click();assert.deepEqual(writes,[h.preview.value]);
 const term='雪'.repeat(512),wide=chooseExcerpts(Array.from({length:43},(_,i)=>message(i+1,term)),term);
 for(let page=0;page<2;page++){for(let i=0;i<20;i++)wide.toggle(i);wide.later.click();}
 wide.toggle(0);wide.toggle(1);assert(!wide.copy.disabled);const before=wide.preview.value;
 wide.toggle(2);assert(wide.copy.disabled&&!wide.preview.value);assert.match(wide.summary(),/64 KiB/);
 await wide.copy.click();assert.equal(writes.length,1);
 wide.toggle(2);assert.equal(wide.preview.value,before);assert(!wide.copy.disabled);
});

test('Select page reflects partial selections, skips unconfirmed messages and keeps other pages',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:21},(_,i)=>message(i+1,'Hit '+(i+1)));
 entries[1]={...message(2,'Hit private','status'),item_type:'unconfirmedInput'};
 entries.push(message(0,'Hit draft','user'));
 const {toggle,batch,togglePage,only,earlier,later,boxes,preview,copy}=chooseExcerpts(entries);
 assert(!batch.checked&&!batch.indeterminate&&only.disabled);
 toggle(0);assert(batch.indeterminate&&!batch.checked&&!only.disabled);
 togglePage();assert(batch.checked&&!batch.indeterminate&&boxes()[1].disabled&&!boxes()[1].checked);
 const first=preview.value;
 assert.equal(first.split('\n\n').length,19);assert(!first.includes('private'));
 later.click();assert(!batch.checked&&!batch.indeterminate);
 togglePage();assert(batch.checked&&!batch.indeterminate&&boxes()[1].disabled&&!boxes()[1].checked);
 assert.equal(preview.value,first+'\n\nReply\n> Hit 21');
 earlier.click();assert(batch.checked);togglePage();
 assert.equal(preview.value,'Reply\n> Hit 21');assert.deepEqual(writes,[]);
 await copy.click();assert.deepEqual(writes,['Reply\n> Hit 21']);
 later.click();assert(batch.checked);togglePage();assert(copy.disabled&&only.disabled);
 const pending=chooseExcerpts([message(0,'Hit pending','user')]);
 assert(pending.batch.disabled&&pending.only.disabled&&pending.copy.disabled&&!pending.list.textContent.includes('pending'));
});

test('Selected only removes messages across page boundaries and returns to the original page',()=>{
 const h=chooseExcerpts(Array.from({length:63},(_,i)=>message(i+1,'Hit '+(i+1))));
 const {get,only,togglePage,batch,later,boxes,toggle,preview,clear}=h;
 togglePage();later.click();later.click();toggle(2);later.click();toggle(1);
 const range=()=>get('excerpts-range').textContent;
 const retired=boxes()[2];
 only.click();assert.equal(only.getAttribute('aria-pressed'),'true');
 assert(batch.disabled&&get('excerpts-batch').hidden);assert.equal(range(),'1–20 of 22 selected');
 retired.checked=true;retired.handlers.change();assert(!preview.value.includes('Hit 63'));
 later.click();assert.equal(range(),'21–22 of 22 selected');assert.equal(boxes().length,2);
 toggle(1);assert(preview.value.endsWith('Hit 43'));assert(boxes()[0].focused);
 toggle(0);assert.equal(range(),'1–20 of 20 selected');assert(boxes()[19].focused&&later.disabled);
 only.click();assert.equal(range(),'61–63 of 63');assert(!batch.disabled&&!batch.checked);
 only.click();clear.click();assert.equal(range(),'61–63 of 63');assert(only.disabled&&!preview.value);
 toggle(1);only.click();toggle(0);
 assert.equal(range(),'61–63 of 63');assert.equal(only.getAttribute('aria-pressed'),'false');
 assert(only.disabled&&h.copy.disabled&&!preview.value);
});

test('A page that would cross 100 is rejected intact and oversized previews can be trimmed in Selected only',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const h=chooseExcerpts(Array.from({length:101},(_,i)=>message(i+1,'Hit '+(i+1))));
 for(let page=0;page<5;page++){h.togglePage();h.later.click();}
 h.earlier.click();h.toggle(10);h.later.click();h.toggle(0);h.earlier.click();
 const before=h.preview.value;
 h.togglePage();assert(h.batch.indeterminate&&!h.batch.checked&&!h.boxes()[10].checked);
 assert.equal(h.preview.value,before);assert.match(h.feedback(),/Page unchanged/);
 const term='雪'.repeat(512),wide=chooseExcerpts(Array.from({length:43},(_,i)=>message(i+1,term)),term);
 wide.togglePage();wide.later.click();wide.togglePage();wide.later.click();wide.togglePage();
 assert(!wide.preview.value&&wide.copy.disabled);assert.match(wide.summary(),/64 KiB/);
 wide.only.click();wide.toggle(0);assert(!wide.copy.disabled&&wide.preview.value);
 assert.deepEqual(writes,[]);await wide.copy.click();assert.deepEqual(writes,[wide.preview.value]);
});

test('A changed off-page choice invalidates a filtered selection and retires its batch actions',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:24},(_,i)=>message(i+1,'Hit '+(i+1)));
 const h=chooseExcerpts(entries);
 h.togglePage();h.later.click();h.togglePage();h.only.click();
 const old=h.boxes()[1];
 h.render(2,entries);assert.equal(h.boxes()[1],old);
 h.copy.handlers.pointerdown();
 h.render(3,[...entries.slice(0,23),message(24,'Hit changed')]);
 assert(!h.refresh.hidden&&h.batch.disabled&&h.only.disabled&&!h.preview.value&&!h.list.children.length);
 old.handlers.change();h.only.click();assert(!h.list.children.length);
 h.refresh.click();assert(!h.batch.checked&&!h.batch.indeterminate&&h.only.disabled);
 h.togglePage();await h.copy.handlers.click({detail:1});assert.deepEqual(writes,[]);
});

function extendKey(h,i,key,options={}){
 const event={key,target:h.boxes()[i],shiftKey:true,preventDefault(){this.defaultPrevented=true;},...options};
 h.list.handlers.keydown(event);
 return !!event.defaultPrevented;
}
test('Home and End reveal the focused excerpt checkbox without changing the selection',()=>{
 const h=chooseExcerpts([message(1,'Hit A'),message(2,'Hit B')]);
 const [first,last]=h.boxes();
 h.toggle(0);
 for(const [name,from,to] of [['End',0,1],['Home',1,0]]){
  const revealed=[],target=h.boxes()[to];
  target.scrollIntoView=options=>revealed.push(options);
  assert(extendKey(h,from,name,{shiftKey:false}));assert(target.focused);
  extendKey(h,to,name,{shiftKey:false,repeat:true});
  assert.deepEqual(revealed,[]);
  extendKey(h,to,name,{shiftKey:false});
  assert.deepEqual(revealed,[{block:'nearest'}]);
 }
 assert(first.checked&&!last.checked);
});
function extendClick(h,i){
 const input=h.boxes()[i];
 input.checked=!input.checked;
 input.handlers.click({shiftKey:true});
 input.handlers.change();
}

test('Shift ranges cross pages, skip unconfirmed rows and preserve independent choices when reversed',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:43},(_,i)=>message(i+1,'Hit '+(i+1)));
 entries[19]={...message(20,'Hit private','status'),item_type:'unconfirmedInput'};
 const h=chooseExcerpts(entries),{boxes,preview,get}=h;
 const chosen=(...ids)=>assert.equal(preview.value,ids.map(n=>'Reply\n> Hit '+n).join('\n\n'));
 h.toggle(2);h.toggle(17);h.toggle(18);
 assert(extendKey(h,18,'ArrowDown'));
 assert.equal(get('excerpts-range').textContent,'21–40 of 43');
 assert(boxes()[0].focused&&boxes()[0].checked);chosen(3,18,19,21);
 assert(extendKey(h,0,'ArrowDown',{repeat:true}));chosen(3,18,19,21,22);
 assert(extendKey(h,1,'ArrowUp'));chosen(3,18,19,21);
 assert(extendKey(h,0,'ArrowUp'));chosen(3,18,19);
 assert(boxes()[18].focused&&boxes()[19].disabled);
 extendClick(h,16);chosen(3,17,18,19);
 extendClick(h,18);chosen(3,18,19);
 h.later.click();h.later.click();extendClick(h,2);
 assert.equal(preview.value.split('\n\n').length,26);
 assert(!preview.value.includes('private')&&boxes().every(b=>b.checked));
 assert(h.batch.checked);assert.deepEqual(writes,[]);
 await h.copy.click();assert.deepEqual(writes,[preview.value]);
});

test('Shift navigation starts on the focused row, respects IME and resets after review or explicit checks',()=>{
 const h=chooseExcerpts(Array.from({length:11},(_,i)=>message(i+1,'Hit '+(i+1))));
 for(const opts of [{ctrlKey:true},{metaKey:true},{altKey:true},{isComposing:true},{keyCode:229},{defaultPrevented:true}]){
  extendKey(h,3,'ArrowDown',opts);
 }
 assert(!h.preview.value);assert(!extendKey(h,2,'PageDown'));
 const selected=()=>h.boxes().flatMap((b,i)=>b.checked?[i]:[]);
 assert(extendKey(h,3,'ArrowDown'));assert.deepEqual(selected(),[3,4]);
 assert(extendKey(h,4,'ArrowUp'));assert.deepEqual(selected(),[3]);
 h.only.click();assert(!extendKey(h,0,'ArrowDown'));
 assert(h.get('excerpts-extend').hidden);
 h.only.click();assert(!h.get('excerpts-extend').hidden);
 extendKey(h,8,'ArrowUp');assert.deepEqual(selected(),[3,7,8]);
 h.clear.click();extendKey(h,4,'ArrowUp');assert.deepEqual(selected(),[3,4]);
 h.togglePage();h.togglePage();extendKey(h,6,'ArrowDown');assert.deepEqual(selected(),[6,7]);
 h.toggle(6);extendKey(h,1,'ArrowDown');assert.deepEqual(selected(),[1,2,7]);
});

test('A range exceeding 100 is rejected intact and a changed hidden endpoint invalidates the preview',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:104},(_,i)=>message(i+1,'Hit '+(i+1)));
 const h=chooseExcerpts(entries);
 h.toggle(0);
 const stale=h.list.children[5];
 for(let i=0;i<4;i++)h.later.click();
 extendClick(h,19);
 const expected=h.preview.value;
 assert.equal(expected.split('\n\n').length,100);
 assert(extendKey(h,19,'ArrowDown'));assert.match(h.feedback(),/Range unchanged/);
 assert.equal(h.preview.value,expected);assert(h.batch.checked);
 h.later.click();extendClick(h,1);
 assert.equal(h.preview.value,expected);assert(!h.boxes()[1].checked&&!h.batch.indeterminate);
 stale.handlers.click({shiftKey:true,preventDefault(){assert.fail();}});
 assert.equal(h.preview.value,expected);
 h.copy.handlers.keydown({key:' '});
 h.earlier.click();extendClick(h,18);
 assert.equal(h.preview.value.split('\n\n').length,99);
 await h.copy.handlers.click({detail:0});assert.deepEqual(writes,[]);
 h.render(2,[message(1,'Hit updated'),...entries.slice(1)]);
 assert(!h.refresh.hidden&&h.copy.disabled&&!h.preview.value);
 h.refresh.click();extendKey(h,3,'ArrowDown');
 assert.equal(h.preview.value,'Reply\n> Hit 4\n\nReply\n> Hit 5');
});

test('Choose survives preview comparisons without including its messages in other scopes or keeping old inputs live',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:45},(_,i)=>message(i+1,'Hit '+(i+1)));
 entries[3]={...message(4,'Hit secret','status'),item_type:'unconfirmedInput'};
 const h=chooseExcerpts(entries),{get,copy,preview,boxes}=h;
 const choose=get('excerpts-choose');
 h.toggle(2);h.later.click();h.later.click();h.toggle(2);boxes()[2].handlers.focus();
 const expected=preview.value,retired=boxes()[2];
 preview.scrollTop=64;
 copy.handlers.pointerdown();
 get('excerpts-current').click();
 assert.equal(choose.textContent,'Choose (2)');
 assert(!h.list.children.length&&h.only.disabled&&h.clear.disabled);
 assert.equal(preview.value,'Reply\n> Hit 1');
 retired.checked=false;retired.handlers.change();h.clear.click();h.only.click();
 await copy.handlers.click({detail:1});assert.deepEqual(writes,[]);
 await copy.click();assert.deepEqual(writes,['Reply\n> Hit 1']);
 get('excerpts-page').click();assert(!preview.value.includes('Hit 43')&&!preview.value.includes('secret'));
 get('excerpts-all').click();assert.equal(preview.value.split('\n\n').length,44);
 assert(!preview.value.includes('secret'));
 copy.handlers.keydown({key:' '});choose.click();
 assert.equal(choose.textContent,'Choose');
 assert.equal(preview.value,expected);assert.equal(preview.scrollTop,64);
 assert.equal(get('excerpts-range').textContent,'41–45 of 45');
 assert.notEqual(boxes()[2],retired);assert(boxes()[2].focused&&boxes()[2].checked);
 await copy.handlers.click({detail:0});assert.equal(writes.length,1);
 await copy.click();assert.equal(writes[1],expected);
});

test('A suspended Selected only page resumes in its own coordinates and keeps the original result page',()=>{
 const h=chooseExcerpts(Array.from({length:64},(_,i)=>message(i+1,'Hit '+(i+1))));
 const {get,boxes,only,preview}=h;
 h.togglePage();h.later.click();h.later.click();h.later.click();h.toggle(3);boxes()[3].handlers.focus();
 only.click();h.later.click();
 const prior=preview.value;
 get('excerpts-page').click();
 assert.equal(get('excerpts-choose').textContent,'Choose (21)');
 get('excerpts-choose').click();
 assert.equal(only.getAttribute('aria-pressed'),'true');
 assert.equal(get('excerpts-range').textContent,'21–21 of 21 selected');
 assert.equal(preview.value,prior);assert(boxes()[0].checked&&boxes()[0].focused);
 h.toggle(0);
 assert.equal(get('excerpts-range').textContent,'1–20 of 20 selected');
 only.click();
 assert.equal(get('excerpts-range').textContent,'61–64 of 64');
 assert(boxes()[3].focused&&!boxes()[3].checked);
 h.clear.click();get('excerpts-current').click();get('excerpts-choose').click();
 assert(!preview.value&&h.copy.disabled&&h.clear.disabled);
});

test('A hidden choice invalidates stale copy even in a different scope and never survives closing or thread changes',async t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:104},(_,i)=>message(i+1,'Hit '+(i+1)));
 const h=chooseExcerpts(entries),{get,copy,preview,refresh}=h;
 const choose=get('excerpts-choose'),current=get('excerpts-current');
 h.later.click();h.toggle(3);current.click();
 h.render(2,[...entries.slice(0,90),message(91,'Hit updated'),...entries.slice(91)]);
 assert(refresh.hidden&&!copy.disabled);assert.equal(choose.textContent,'Choose (1)');
 copy.handlers.keydown({key:' '});
 const changed=[...entries.slice(0,23),message(24,'Hit updated'),...entries.slice(24)];
 h.render(3,changed);
 assert(!refresh.hidden&&copy.disabled&&!preview.value);assert.equal(choose.textContent,'Choose');
 refresh.click();await copy.handlers.click({detail:0});assert.deepEqual(writes,[]);
 choose.click();assert(!preview.value&&!h.boxes().some(b=>b.checked));
 h.toggle(0);current.click();get('excerpts-cancel').click();
 assert.equal(choose.textContent,'Choose');h.open();choose.click();assert(!preview.value);
 h.toggle(1);get('excerpts-all').click();assert.match(h.summary(),/Over 100/);
 h.render(4,changed,{thread_id:'another'});
 assert(!h.dialog.open&&copy.disabled&&!preview.value&&!h.list.children.length);
 assert.equal(choose.textContent,'Choose');
});

test('Switching scopes preserves the range anchor and byte and count limits, even in overflow previews',()=>{
 const h=chooseExcerpts(Array.from({length:102},(_,i)=>message(i+1,'Hit '+(i+1))));
 h.toggle(0);for(let i=0;i<4;i++)h.later.click();
 extendClick(h,19);const expected=h.preview.value;
 h.get('excerpts-all').click();assert(h.copy.disabled);assert.match(h.summary(),/Over 100/);
 assert.equal(h.get('excerpts-choose').textContent,'Choose (100)');
 h.get('excerpts-choose').click();assert.equal(h.preview.value,expected);
 extendKey(h,19,'ArrowDown');assert.match(h.feedback(),/Range unchanged/);
 extendClick(h,16);assert.equal(h.preview.value.split('\n\n').length,97);
 const term='雪'.repeat(512),wide=chooseExcerpts(Array.from({length:43},(_,i)=>message(i+1,term)),term);
 wide.togglePage();wide.later.click();wide.togglePage();wide.later.click();wide.togglePage();
 wide.get('excerpts-current').click();assert(!wide.copy.disabled);
 wide.get('excerpts-choose').click();assert(wide.copy.disabled&&!wide.preview.value);
 assert.match(wide.summary(),/64 KiB/);wide.toggle(0);
 assert(!wide.copy.disabled);assert.equal(wide.preview.value.split('\n\n').length,42);
});

test('Suspended choices never restore unconfirmed text or stale clipboard feedback after a scope round trip',async t=>{
 const pending=[];clipboard(t,text=>new Promise(done=>pending.push({text,done})));
 const entries=[message(1,'Hit one'),message(2,'Hit two','status')];
 const h=chooseExcerpts(entries),{get,preview,copy}=h;
 h.toggle(1);
 const prior=copy.click();
 assert.equal(pending[0].text,'Notice\n> Hit two');
 get('excerpts-current').click();get('excerpts-choose').click();
 pending[0].done();await prior;
 assert.equal(h.feedback(),'');assert.equal(preview.value,pending[0].text);
 get('excerpts-current').click();
 h.render(2,[entries[0],{...entries[1],item_type:'unconfirmedInput'}]);
 assert(!h.refresh.hidden&&copy.disabled&&!preview.value);
 get('excerpts-choose').click();
 assert(h.boxes()[1].disabled&&!h.list.textContent.includes('Hit two'));
 assert(!preview.value&&h.clear.disabled&&copy.disabled);
});

test('Bookmark saves checked messages across pages once and leaves the preview, clipboard and existing stars alone',t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:47},(_,i)=>message(i+1,'Hit '+(i+1)));
 entries[1]={...message(2,'Hit private','status'),item_type:'unconfirmedInput'};
 const h=chooseExcerpts(entries),{get,toggle,boxes,only,later,preview}=h;
 const save=get('excerpts-bookmark'),saved=get('find-saved');
 assert(save.disabled&&boxes()[1].disabled);
 toggle(0);later.click();toggle(2);later.click();toggle(6);only.click();
 const expected=preview.value;
 save.click();
 assert.equal(saved.textContent,'Saved 3');assert.equal(h.feedback(),'Added 3 · Saved 3');
 assert.equal(preview.value,expected);assert.equal(boxes().length,3);
 assert.equal(get('find-bookmark').getAttribute('aria-pressed'),'true');
 save.click();assert.equal(h.feedback(),'Already saved');
 toggle(0);h.clear.click();assert(save.disabled);
 h.earlier.click();toggle(0);toggle(2);save.click();
 assert.equal(saved.textContent,'Saved 4');assert.equal(h.feedback(),'Added 1 · Saved 4');
 get('excerpts-cancel').click();saved.click();assert.equal(get('find-status').textContent,'1 / 4');
 h.open();get('excerpts-all').click();
 assert.deepEqual(preview.value.split('\n\n'),[1,21,23,47].map(n=>'Reply\n> Hit '+n));
 get('excerpts-choose').click();h.togglePage();save.click();assert.equal(h.feedback(),'Remove 4 bookmarks?');
 get('excerpts-keep').click();assert.equal(saved.textContent,'Saved 4');
 assert.deepEqual(writes,[]);
});

test('Bookmark rejects held input across selections, scopes, stale previews and conversation changes',()=>{
 const entries=[message(1,'Hit A'),message(2,'Hit B')];
 const h=chooseExcerpts(entries),{get,toggle}=h;
 const save=get('excerpts-bookmark'),saved=get('find-saved');
 toggle(0);save.handlers.keydown({key:' '});toggle(1);
 save.handlers.keydown({key:' ',repeat:true});save.handlers.click({detail:0});
 assert.equal(saved.textContent,'Saved 0');
 save.handlers.pointerdown();get('excerpts-current').click();assert(save.disabled);
 get('excerpts-choose').click();save.handlers.click({detail:1});assert.equal(saved.textContent,'Saved 0');
 save.handlers.keydown({key:' '});h.render(2,[entries[0],message(2,'Hit changed')]);
 assert(save.disabled&&!h.refresh.hidden);h.refresh.click();toggle(0);
 save.handlers.click({detail:0});assert.equal(saved.textContent,'Saved 0');
 save.click();assert.equal(saved.textContent,'Saved 1');
 h.render(3,entries,{thread_id:'another'});assert(!h.dialog.open&&save.disabled);
 assert.equal(saved.textContent,'Saved 0');
});

test('Bookmark works above the clipboard byte limit and skips unconfirmed page rows',()=>{
 const term='雪'.repeat(512),entries=Array.from({length:44},(_,i)=>message(i+1,term));
 entries[1]={...message(2,term,'status'),item_type:'unconfirmedInput'};
 const h=chooseExcerpts(entries,term),{get,togglePage,later,copy}=h;
 togglePage();later.click();togglePage();later.click();togglePage();
 assert(copy.disabled&&!h.preview.value);assert.match(h.summary(),/64 KiB/);
 get('excerpts-bookmark').click();
 assert.equal(get('find-saved').textContent,'Saved 43');
 assert(copy.disabled&&!h.preview.value);
});

function manageBookmarks(entries,term){
 const h=chooseExcerpts(entries,term),{get}=h;
 const action=get('excerpts-bookmark'),saved=get('find-saved');
 for(;;){
  h.togglePage();
  if(h.later.disabled)break;
  h.later.click();
 }
 action.click();get('excerpts-cancel').click();saved.click();
 const manage=()=>{h.open();get('excerpts-choose').click();};
 manage();
 return {...h,manage,action,saved,keep:get('excerpts-keep'),remove:get('excerpts-unsave')};
}

test('Unsave confirms checked bookmarks across pages and keeps unmatched and unchecked bookmarks',t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:45},(_,i)=>message(i+1,'Hit '+(i+1)+(i%2?'': ' keep')));
 const h=manageBookmarks(entries),{get,saved,action,remove,manage}=h;
 get('excerpts-cancel').click();find(h,'keep');manage();
 assert.equal(get('find-copy').textContent,'Manage…');
 h.toggle(0);h.later.click();h.toggle(2);h.only.click();
 const preview=h.preview.value;
 action.click();assert.equal(h.feedback(),'Remove 2 bookmarks?');
 assert(!remove.hidden&&h.copy.hidden&&action.disabled&&h.keep.focused);
 h.copy.click();h.keep.click();
 assert(h.dialog.open&&remove.hidden&&h.preview.value===preview&&!h.copy.hidden);
 assert.equal(saved.textContent,'Saved 45');
 action.click();remove.click();
 assert(!h.dialog.open&&h.field.focused);assert.equal(saved.textContent,'Saved 43');
 assert.equal(h.field.value,'keep');assert.equal(get('find-status').textContent,'1 / 21');
 h.open();get('excerpts-all').click();assert.equal(h.preview.value.split('\n\n').length,21);
 assert(h.preview.value.startsWith('Reply\n> Hit 3 keep'));
 get('excerpts-cancel').click();find(h,'Hit');assert.equal(get('find-status').textContent,'1 / 43');
 h.open();assert.equal(h.preview.value,'Reply\n> Hit 2');
 assert.equal(get('find-saved').getAttribute('aria-pressed'),'true');
 assert.deepEqual(writes,[]);
});

test('Unsave retains a surviving occurrence and skips removed neighbors with many hits',()=>{
 const h=manageBookmarks([message(1,'Hit Hit Hit'),message(2,'Hit Hit'),message(3,'Hit Hit Hit Hit'),
  message(4,'Hit after'),message(5,'Hit final')]);
 const {get,action,remove,manage}=h;
 get('excerpts-cancel').click();
 for(let i=0;i<4;i++)key(h,'Enter',h.field);
 assert.equal(get('find-status').textContent,'5 / 11');
 manage();h.toggle(0);action.click();remove.click();
 assert.equal(get('find-status').textContent,'2 / 8');
 manage();h.toggle(0);h.toggle(1);action.click();remove.click();
 assert.equal(get('find-status').textContent,'1 / 2');
 h.open();assert.equal(h.preview.value,'Reply\n> Hit after');
 get('excerpts-cancel').click();key(h,'Enter',h.field);
 manage();h.toggle(1);action.click();remove.click();
 assert.equal(get('find-status').textContent,'1 / 1');
 manage();h.toggle(0);action.click();remove.click();
 assert.equal(get('find-status').textContent,'No bookmarks');
 assert(!h.saved.disabled&&!h.dialog.open&&get('find-copy').disabled);
 h.saved.click();assert.equal(get('find-status').textContent,'1 / 11');
 assert.equal(get('find-copy').textContent,'Copy…');
});

test('Changing checked bookmarks or scopes retires pending removal even across repeated prompts',()=>{
 const h=manageBookmarks([message(1,'Hit one'),message(2,'Hit two')]);
 const {get,action,remove}=h;
 h.toggle(0);action.click();remove.handlers.keydown({key:' '});h.toggle(1);
 assert(remove.hidden&&!action.disabled&&!h.feedback());
 action.click();remove.handlers.keydown({key:' ',repeat:true});remove.handlers.click({detail:0});
 assert(h.dialog.open&&!remove.hidden);assert.equal(h.saved.textContent,'Saved 2');
 remove.handlers.pointerdown();get('excerpts-current').click();assert(remove.hidden);
 get('excerpts-choose').click();action.click();remove.handlers.click({detail:1});
 assert.equal(h.saved.textContent,'Saved 2');
 h.dialog.handlers.cancel({preventDefault(){}});
 assert(remove.hidden&&h.dialog.open&&h.boxes().every(box=>box.checked));
 action.click();remove.click();assert.equal(h.saved.textContent,'Saved 0');
});

test('Unsave drops held confirmation on off-page updates, IME composition and conversation changes',()=>{
 const entries=Array.from({length:25},(_,i)=>message(i+1,'Hit '+i));
 for(const event of ['changed','composition','conversation']){
  const h=manageBookmarks(entries);
  h.toggle(0);h.later.click();h.toggle(0);h.action.click();h.remove.handlers.keydown({key:' '});
  if(event==='composition')h.field.handlers.compositionstart();
  else if(event==='changed')h.render(2,[message(1,'Hit changed'),...entries.slice(1)]);
  else h.render(2,entries,{thread_id:'other'});
  h.remove.handlers.click({detail:0});
  assert(h.remove.hidden);
  assert.equal(h.saved.textContent,event==='conversation'?'Saved 0':'Saved 25');
  if(event==='changed')assert(!h.refresh.hidden&&h.dialog.open);
  else assert(!h.dialog.open);
 }
});

test('Unsave can review a full 100-message batch even when its text exceeds the clipboard limit',t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const term='雪'.repeat(512),h=manageBookmarks(Array.from({length:100},(_,i)=>message(i+1,term)),term);
 for(let page=0;page<5;page++){
  if(page)h.later.click();
  h.togglePage();
 }
 assert(h.copy.disabled&&!h.preview.value);assert.match(h.summary(),/64 KiB/);
 h.only.click();h.action.click();assert.equal(h.feedback(),'Remove 100 bookmarks?');
 h.keep.click();assert(h.copy.disabled&&!h.action.disabled);
 h.action.click();h.remove.click();
 assert.equal(h.saved.textContent,'Saved 0');
 assert.equal(h.get('find-status').textContent,'No bookmarks');assert.deepEqual(writes,[]);
});

function jumpByMessage(entries){
 const h=transcriptHarness(),{get,api}=h;
 const render=(revision,items)=>api.render(view({revision,entries:items}));
 render(1,entries);get('find-toggle').click();find(h,'x');get('find-results-toggle').click();
 const unit=get('match-unit'),j=matchJump(h);
 const change=value=>{unit.value=value;unit.handlers.change();};
 j.open();change('message');
 return {...h,...j,render,change,unit,hint:()=>get('match-hint').textContent};
}

test('Message jumps follow Results order and reach the first match after a dense message',()=>{
 const entries=[message(1,'x'.repeat(150000)),message(2,'xx second'),message(3,'x third')];
 const j=jumpByMessage(entries),{get,number,preview}=j;
 assert.equal(j.hint(),'Message 1/3 · Match 1/150003');
 assert.equal(number.getAttribute('aria-label'),'Message number');
 j.type('４');assert(j.accept.disabled);assert.equal(preview.textContent,'');
 j.type(' ０２ ');assert.equal(j.hint(),'Message 2/3 · Match 150001/150003');
 assert.equal(preview.children[0].textContent,'Reply · 1/2');
 j.change('match');assert.equal(number.value,'150001');assert.equal(number.getAttribute('aria-label'),'Match number');
 j.press('ArrowDown');assert.equal(number.value,'150002');
 j.change('message');assert.equal(number.value,'2');assert.equal(j.status(),'1 / 150003');
 assert(j.press('Enter'));assert.equal(j.status(),'150001 / 150003');
 assert.equal(get('find-list').children[1].getAttribute('aria-current'),'true');
 j.open();assert.equal(j.unit.value,'match');assert.equal(number.value,'150001');
});

test('Preview arrows and page keys clamp in the chosen unit, keep the conversation still and respect modifier keys',()=>{
 const j=jumpByMessage(Array.from({length:46},(_,i)=>message(i+1,'xx '+i)));
 const {number,get,items}=j;
 const top=items.scrollTop;
 for(const [key,value] of [['ArrowUp',1],['PageDown',21],['ArrowDown',22],['PageDown',42],['PageDown',46],['PageUp',26]]){
  assert(j.press(key));assert.equal(number.value,String(value));assert.equal(j.status(),'1 / 92');
  assert.equal(items.scrollTop,top);assert.equal(get('find-page').textContent,'1–20 of 46 messages');
 }
 for(const opts of [{shiftKey:true},{altKey:true},{ctrlKey:true},{metaKey:true},{isComposing:true}]){
  assert(!j.press('ArrowUp',opts));assert.equal(number.value,'26');
 }
 j.change('match');assert.equal(number.value,'51');j.press('PageUp');assert.equal(number.value,'31');
 j.press('Escape');assert.equal(j.status(),'1 / 92');assert.equal(items.scrollTop,top);
});

test('Message jumps track streamed offsets, hold the typed number on shrink and reject stale endpoint activations',()=>{
 const a=message(1,'x one'),b=message(2,'xx two'),c=message(3,'xx three');
 const j=jumpByMessage([a,b]),{get,accept,number}=j;
 j.type('2');accept.handlers.keydown({key:' '});
 j.render(2,[message(1,'xxxx one'),b,c]);
 assert.equal(j.hint(),'Message 2/3 · Match 5/8');
 accept.handlers.keydown({key:' ',repeat:true});accept.handlers.click({detail:0});assert(j.dialog.open);
 j.render(3,[a]);assert(accept.disabled&&number.value==='2');assert.equal(j.preview.textContent,'');
 j.render(4,[a,b]);assert(!accept.disabled&&number.value==='2');
 const last=get('match-last');last.handlers.pointerdown();
 j.render(5,[a,b,c]);last.handlers.click({detail:1});assert(j.dialog.open);
 last.click();assert.equal(j.status(),'4 / 5');
 j.open();last.click();assert.equal(j.status(),'5 / 5');
});

test('Message jump ignores stale input across unit switches, composition, close and reopen',()=>{
 const j=jumpByMessage([message(1,'x'),message(2,'xx')]),{accept,number,unit}=j;
 accept.handlers.pointerdown();j.change('match');accept.handlers.click({detail:1});assert(j.dialog.open);
 j.change('message');number.handlers.compositionstart();assert(unit.disabled&&accept.disabled);
 j.type('２');assert(!j.press('ArrowUp',{isComposing:true}));assert.equal(number.value,'２');
 number.handlers.compositionend({data:'２'});assert(!unit.disabled&&!accept.disabled);
 accept.handlers.keydown({key:' '});j.press('Escape');j.open();j.change('message');j.type('2');
 accept.handlers.click({detail:0});assert(j.dialog.open);accept.click();assert.equal(j.status(),'2 / 3');
});

test('Message jumps count only bookmarked rows with Saved on, including a query-free browse',()=>{
 const j=jumpByMessage([message(1,'xx'),message(2,'xxxx'),message(3,'xxx')]);
 const {get,change,number}=j;
 j.press('Escape');get('find-bookmark').click();get('find-prev').click();get('find-bookmark').click();
 get('find-saved').click();j.open();change('message');
 assert.equal(j.hint(),'Message 2/2 · Match 3/5');assert.equal(number.value,'2');
 assert(j.preview.textContent.startsWith('★ '));j.press('Enter');assert.equal(j.status(),'3 / 5');
 find(j,'');j.open();change('message');j.type('２');assert.equal(j.hint(),'Message 2/2 · Match 2/2');
 j.press('Enter');assert.equal(j.status(),'2 / 2');assert(j.items.children[2].dataset.findCurrent);
});

test('Held First and Last jumps survive unrelated streamed previews in either unit',()=>{
 const a=message(1,'x one'),b=message(2,'xx two');
 for(const unit of ['match','message']){
  const j=jumpByMessage([a,b]),first=j.get('match-first'),last=j.get('match-last');
  j.change(unit);j.type('2');first.handlers.pointerdown();
  const longer=message(2,'xxx two');
  j.render(2,[a,longer]);first.handlers.click({detail:1});
  assert(!j.dialog.open);assert.equal(j.status(),'1 / 4');
  j.open();j.change(unit);last.handlers.keydown({key:' '});
  j.render(3,[message(1,'x first updated'),longer]);last.handlers.click({detail:0});
  assert(!j.dialog.open);assert.equal(j.status(),unit==='match'?'4 / 4':'2 / 4');
 }
});

test('Enabled jump endpoints work through an invalid number refresh but not through composition',()=>{
 const entries=[message(1,'x one'),message(2,'x two')];
 const j=jumpByMessage(entries),last=j.get('match-last');
 j.type('99');assert(j.accept.disabled&&!last.disabled);last.handlers.pointerdown();
 j.render(2,entries);last.handlers.click({detail:1});
 assert(!j.dialog.open);assert.equal(j.status(),'2 / 2');
 j.open();const first=j.get('match-first');first.handlers.keydown({key:' '});
 j.number.handlers.compositionstart();j.number.handlers.compositionend({data:'２'});
 first.handlers.click({detail:0});assert(j.dialog.open);assert.equal(j.status(),'2 / 2');
});

test('A held jump stays retired if its endpoint changes and returns while the preview stays put',()=>{
 const a=message(1,'x one'),b=message(2,'x two');
 const j=jumpByMessage([a,b]),last=j.get('match-last'),preview=j.preview.children[1];
 last.handlers.keydown({key:' '});
 j.render(2,[a,b,message(3,'x three')]);j.render(3,[a,b]);
 assert.equal(j.preview.children[1],preview);
 last.handlers.click({detail:0});assert(j.dialog.open);assert.equal(j.status(),'1 / 2');
 last.handlers.pointerdown();last.handlers.click({detail:1});
 assert(!j.dialog.open);assert.equal(j.status(),'2 / 2');
 j.open();j.change('message');
 const first=j.get('match-first');first.handlers.pointerdown();
 j.render(4,[message(1,'x replacement'),b]);first.handlers.click({detail:1});
 assert(j.dialog.open);assert.equal(j.status(),'2 / 2');
});

test('Jump context follows a filtered turn without moving the match, copying or opening tool details',()=>{
 const h=transcriptHarness(),{get,api,items}=h;
 const command={...message(4,'Inspect build','activity'),item_type:'commandExecution',details:'private command output'};
 const entries=[message(1,'Earlier question','user'),message(2,'x before'),message(3,'Which file?','user'),
  command,message(5,'a'.repeat(140)+'x'+'b'.repeat(170)),message(6,'Follow up'),
  message(7,'Another question','user'),message(8,'x after')];
 api.render(view({entries}));get('input').value='unchanged';get('find-toggle').click();
 find(h,'#2 in:reply x');get('find-results-toggle').click();
 const j=matchJump(h),before=get('match-before'),after=get('match-after'),context=get('match-context');
 const top=items.scrollTop,list=get('find-list').children[0],snippet=list.textContent;
 assert(j.open());assert.equal(before.textContent+after.textContent,'');
 const short=j.preview.textContent;
 assert(j.press('x',{altKey:true}));assert(j.press('x',{altKey:true,repeat:true}));
 assert.equal(context.getAttribute('aria-pressed'),'true');
 assert.equal(before.textContent,'Question · Which file?\nPrevious · Command · Inspect build');
 assert.equal(after.textContent,'Next · Reply · Follow up');assert(!items.children[3].open);
 assert(j.preview.textContent.includes('a'.repeat(96)+'x'+'b'.repeat(144)));
 assert.equal(j.preview.querySelectorAll('mark')[0].textContent,'x');
 context.click();assert.equal(j.preview.textContent,short);assert.equal(before.textContent+after.textContent,'');
 context.click();j.press('Escape');assert.equal(items.scrollTop,top);assert.equal(j.status(),'1 / 1');
 assert.equal(list,get('find-list').children[0]);assert.equal(list.textContent,snippet);
 assert.equal(get('input').value,'unchanged');assert.equal(context.getAttribute('aria-pressed'),'false');
 j.open();assert.equal(before.textContent+after.textContent,'');assert.equal(j.preview.textContent,short);
});

test('Jump context stays within the turn and omits pending items, undisclosed text and duplicate questions',()=>{
 const j=jumpByMessage([message(1,'x first','user'),message(2,'x reply'),message(3,'x next','user'),
  message(4,'x fourth'),{...message(5,'unconfirmed message','status'),item_type:'unconfirmedInput'},
  message(0,'x pending','user')]);
 const {get}=j,before=()=>get('match-before').textContent,after=()=>get('match-after').textContent;
 get('match-context').click();assert.equal(before(),'');assert.equal(after(),'Next · Reply · x reply');
 j.press('ArrowDown');assert.equal(before(),'Question · x first');assert.equal(after(),'');
 j.press('ArrowDown');assert.equal(before(),'');assert.equal(after(),'Next · Reply · x fourth');
 j.press('ArrowDown');assert.equal(before(),'Question · x next');assert.equal(after(),'');
 j.press('ArrowDown');assert.equal(before()+after(),'');assert.match(j.preview.textContent,/^#2 · Pending/);
});

test('Streaming context updates around the same saved match and releases all excerpts when the thread changes',()=>{
 const prompt=message(1,'Question','user'),reply=message(2,'x x');
 const j=jumpByMessage([prompt,reply]),{get,api}=j;
 j.press('Escape');get('find-bookmark').click();get('find-saved').click();
 j.open();get('match-context').click();
 const before=get('match-before'),after=get('match-after'),mark=j.preview.children[1];
 assert.equal(before.textContent,'Question · Question');assert.equal(j.status(),'1 / 2');
 j.render(2,[message(1,'Revised','user'),message(4,'Inserted'),reply,message(6,'Answer')]);
 assert.equal(before.textContent,'Question · Revised\nPrevious · Reply · Inserted');
 assert.equal(after.textContent,'Next · Reply · Answer');assert.equal(j.preview.children[1],mark);
 j.render(3,[reply]);assert.equal(before.textContent+after.textContent,'');
 j.render(4,[prompt,reply]);assert.equal(before.textContent,'Question · Question');
 api.render(view({revision:5,thread_id:'other',entries:[prompt,reply]}));
 assert(!j.dialog.open);assert.equal(before.textContent+after.textContent+j.preview.textContent,'');
});

test('Context bounds large source text at Unicode boundaries and keeps controls and markup literal',()=>{
 const prompt=message(1,'a'.repeat(95)+'🚉'+'a'.repeat(150000),'user');
 const j=jumpByMessage([prompt,message(2,'x'.repeat(150000)),message(3,'<b>\u202e\n  demo</b>')]);
 const {get}=j,after=get('match-after');
 get('match-context').click();
 assert.equal(get('match-before').textContent,'Question · '+'a'.repeat(95)+'…');
 assert.equal(after.textContent,'Next · Reply · <b> demo</b>');assert.equal(after.children.length,0);
 j.change('match');j.type('75000');
 assert(j.preview.textContent.length<300);assert.equal(j.preview.querySelectorAll('mark').length,1);
 assert.equal(j.status(),'1 / 150000');
});

test('Invalid preview, IME and thread closure never retain the prior context',()=>{
 const j=jumpByMessage([message(1,'Prompt','user'),message(2,'x')]);
 const {get,number}=j,before=get('match-before'),context=get('match-context');
 assert(!j.press('x',{altKey:true,ctrlKey:true}));assert(!j.press('x',{altKey:true,shiftKey:true}));
 context.click();assert(before.textContent);
 j.type('9');assert(context.disabled);assert.equal(before.textContent,'');
 j.type('1');assert(before.textContent);number.handlers.compositionstart();
 assert(context.disabled);assert.equal(before.textContent,'');context.click();
 assert(!j.press('x',{altKey:true,isComposing:true}));j.type('１');
 number.handlers.compositionend({data:'１'});assert(before.textContent);assert(!context.disabled);
 j.render(2,[]);assert(!j.dialog.open);assert.equal(before.textContent,'');
});

test('An expanding neighbor keeps the hit visible unless the user scrolled away to inspect the context',()=>{
 const reply=message(2,'x'),j=jumpByMessage([message(1,'Question','user'),reply]);
 const pane=j.get('match-pane'),before=j.get('match-before');
 pane.getBoundingClientRect=()=>({top:0,bottom:80,height:80});
 j.preview.querySelector=()=>({getBoundingClientRect(){
  const top=before.textContent.length*2-pane.scrollTop;
  return {top,bottom:top+16,height:16};
 }});
 j.get('match-context').click();assert.equal(pane.scrollTop,0);
 const original=j.preview.children[1];
 j.render(2,[message(1,'a'.repeat(150),'user'),reply]);
 assert.equal(j.preview.children[1],original);assert(pane.scrollTop>0);
 assert.equal(j.preview.querySelector('mark').getBoundingClientRect().top,32);
 pane.scrollTop=0;j.render(3,[message(1,'b'.repeat(150),'user'),reply]);
 assert.equal(pane.scrollTop,0);assert.equal(j.preview.children[1],original);
});

test('Window resize follows a visible jump mark and preserves a manual context scroll',()=>{
 const listeners=new Map(),win={
  addEventListener(name,fn){listeners.set(name,fn);},
  removeEventListener(name,fn){if(listeners.get(name)===fn)listeners.delete(name);},
 };
 const h=transcriptHarness(undefined,win),{get,api}=h;
 api.render(view({entries:[message(1,'Question','user'),message(2,'x')]}));
 get('find-toggle').click();find(h,'x');
 const j=matchJump(h),pane=get('match-pane');
 let height=280;
 pane.getBoundingClientRect=()=>({top:0,bottom:height,height});
 j.preview.querySelector=()=>({getBoundingClientRect(){
  const top=170-pane.scrollTop;
  return {top,bottom:top+16,height:16};
 }});
 j.open();get('match-context').click();
 height=80;listeners.get('resize')();assert.equal(pane.scrollTop,138);
 pane.scrollTop=0;pane.handlers.scroll();height=100;listeners.get('resize')();
 assert.equal(pane.scrollTop,0);
 j.press('Escape');assert(!listeners.has('resize'));
});

test('Restore after a cross-page removal retains the surviving occurrence, selection and draft without copying',t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const entries=Array.from({length:45},(_,i)=>message(i+1,'Hit Hit '+(i+1)));
 const h=manageBookmarks(entries),{get,saved,field}=h,restore=get('find-restore');
 get('excerpts-cancel').click();get('input').value='unchanged';assert(restore.hidden);
 for(let i=0;i<3;i++)key(h,'Enter',field);
 h.manage();h.toggle(0);h.later.click();h.toggle(3);h.later.click();h.toggle(4);
 h.action.click();h.remove.click();
 assert.equal(get('find-status').textContent,'2 / 84');assert.equal(saved.textContent,'Saved 42');
 assert.equal(restore.textContent,'Restore 3');assert(!restore.hidden&&!restore.disabled);
 field.setSelectionRange(1,3);
 assert(key(h,'u',field,{altKey:true,repeat:true}));assert.equal(saved.textContent,'Saved 42');
 assert(key(h,'U',field,{altKey:true}));assert.equal(saved.textContent,'Saved 45');
 assert.equal(get('find-status').textContent,'4 / 90');assert(restore.hidden&&restore.disabled);
 assert.equal(field.selectionStart,1);assert.equal(field.selectionEnd,3);
 assert.equal(get('input').value,'unchanged');assert.deepEqual(writes,[]);
 assert(!key(h,'u',field,{altKey:true}));
});

test('Restoring from empty Saved works with a blank query and tracks only the most recent removal',()=>{
 const h=manageBookmarks([message(1,'Hit one'),message(2,'Hit two')]);
 const {get,field,saved}=h,restore=get('find-restore');
 get('excerpts-cancel').click();find(h,'');
 for(let i=0;i<2;i++)assert(key(h,'b',field,{altKey:true}));
 assert.equal(saved.textContent,'Saved 0');assert.equal(get('find-status').textContent,'No bookmarks');
 assert.equal(restore.textContent,'Restore 1');restore.click();assert(restore.hidden&&field.focused);
 assert.equal(saved.textContent,'Saved 1');assert.equal(get('find-status').textContent,'1 / 1');
 assert.equal(field.value,'');assert(get('entries').children[1].dataset.findCurrent);
 restore.click();assert.equal(saved.textContent,'Saved 1');
});

test('Restore survives closing Find but drops evicted, repurposed and already re-bookmarked identities',()=>{
 const entries=Array.from({length:5},(_,i)=>message(i+1,'Hit '+i));
 const h=manageBookmarks(entries),{get,saved}=h,restore=get('find-restore');
 h.togglePage();h.action.click();h.remove.click();
 assert.equal(restore.textContent,'Restore 5');
 get('find-close').click();
 h.render(2,[entries[0],message(2,'Hit revised','user'),{...entries[2],item_type:'plan'},message(5,'Hit changed')]);
 assert.equal(restore.textContent,'Restore 2');
 h.render(3,[entries[0],entries[1],entries[2],entries[3],message(5,'**Hit** streaming')]);
 get('find-toggle').click();assert(!restore.hidden);
 find(h,'Hit');get('find-bookmark').click();assert.equal(restore.textContent,'Restore 1');
 find(h,'missing');assert.equal(get('find-status').textContent,'No matches');
 restore.click();assert.equal(saved.textContent,'Saved 2');assert(restore.hidden);
 assert.equal(get('find-status').textContent,'No matches');
 get('find-clear').click();saved.click();assert.equal(get('find-status').textContent,'1 / 2');
 key(h,'Enter',h.field);assert(get('entries').children[4].dataset.findCurrent);
});

test('Restore retires a held pointer or Space across a new removal, eviction, preedit and conversation switch',()=>{
 const entries=[message(1,'Hit A'),message(2,'Hit B'),message(3,'Hit C')];
 for(const action of ['removed','evicted','composing','switched']){
  const h=manageBookmarks(entries),{get,saved,field}=h,restore=get('find-restore');
  h.toggle(0);h.toggle(1);h.action.click();h.remove.click();
  assert.equal(restore.textContent,'Restore 2');
  if(action==='removed'){
   restore.handlers.pointerdown();get('find-bookmark').click();restore.handlers.click({detail:1});
   assert.equal(saved.textContent,'Saved 0');assert.equal(restore.textContent,'Restore 1');
  }else{
   restore.handlers.keydown({key:' '});
   if(action==='evicted')h.render(2,entries.slice(1));
   if(action==='switched')h.render(2,entries,{thread_id:'new'});
   if(action==='composing'){
    field.handlers.compositionstart();assert(restore.disabled);
    assert(!key(h,'u',field,{altKey:true}));field.handlers.compositionend({data:'Hit'});
   }
   restore.handlers.keydown({key:' ',repeat:true});restore.handlers.click({detail:0});
   if(action==='switched'){assert(restore.hidden);assert.equal(saved.textContent,'Saved 0');continue;}
   assert.equal(saved.textContent,'Saved 1');
  }
  restore.click();assert(restore.hidden);
  assert.equal(saved.textContent,'Saved '+({removed:1,evicted:2,composing:3}[action]));
 }
});

test('A held star never reverses a shortcut on this hit but survives restores on other hits',()=>{
 const h=transcriptHarness(),{get,api}=h,field=get('find'),star=get('find-bookmark');
 api.render(view({entries:[message(1,'Hit A'),message(2,'Hit B')]}));
 get('find-toggle').click();find(h,'Hit');
 const saved=()=>get('find-saved').textContent;
 const shortcut=value=>assert(key(h,value,field,{altKey:true}));
 shortcut('b');shortcut('b');assert.equal(saved(),'Saved 0');
 star.handlers.pointerdown();
 assert(key(h,'f',star,{ctrlKey:true}));shortcut('u');
 star.handlers.click({detail:1});
 assert.equal(saved(),'Saved 1');assert(get('find-restore').hidden);
 star.handlers.keydown({key:' '});shortcut('b');
 star.handlers.keydown({key:' ',repeat:true});star.handlers.click({detail:0});
 assert.equal(saved(),'Saved 0');assert.equal(get('find-restore').textContent,'Restore 1');
 key(h,'Enter',field);star.handlers.pointerdown();shortcut('u');
 star.handlers.click({detail:1});assert.equal(saved(),'Saved 2');
 star.click();assert.equal(saved(),'Saved 1');
});

test('A re-bookmark from Choose retires only its own restore entry, including across pages',()=>{
 const h=manageBookmarks(Array.from({length:24},(_,i)=>message(i+1,'Hit '+i)));
 const {get,saved}=h,restore=get('find-restore');
 h.toggle(0);h.later.click();h.toggle(2);h.action.click();h.remove.click();
 saved.click();h.manage();h.later.click();h.toggle(2);h.action.click();
 assert.equal(saved.textContent,'Saved 23');assert.equal(restore.textContent,'Restore 1');
 get('excerpts-cancel').click();
 get('find-results-toggle').click();
 const selected=get('find-list').children.find(b=>b.getAttribute('aria-current')==='true');
 assert(!key(h,'u',get('input'),{altKey:true}));assert(!key(h,'u',selected,{ctrlKey:true,altKey:true}));
 assert(key(h,'u',selected,{altKey:true}));assert.equal(saved.textContent,'Saved 24');
 assert(restore.hidden);assert(get('find-list').children[0].textContent.startsWith('★ '));
});

test('Restore handles a full 100-item removal even when the excerpts exceed the clipboard limit',t=>{
 const writes=[];clipboard(t,async text=>writes.push(text));
 const term='雪'.repeat(512),h=manageBookmarks(Array.from({length:100},(_,i)=>message(i+1,term)),term);
 for(let page=0;page<5;page++){
  if(page)h.later.click();
  h.togglePage();
 }
 assert(h.copy.disabled&&!h.preview.value);
 h.action.click();h.remove.click();assert.equal(h.saved.textContent,'Saved 0');
 const restore=h.get('find-restore');assert.equal(restore.textContent,'Restore 100');restore.click();
 assert.equal(h.get('find-status').textContent,'1 / 100');assert.equal(h.saved.textContent,'Saved 100');
 assert.deepEqual(writes,[]);
});

function recentFind(entries) {
 const h=harness(name=>{if(name!=='codex_ide_close')assert.fail('Find history should stay local: '+name);}),{get}=h;
 h.api.render(view({entries,thread_id:'one'}));
 get('find-toggle').click();
 const field=get('find'),recent=get('find-recent'),list=get('recent-list'),dialog=get('recent-dialog');
 const alt=(name,extra={})=>key(h,name,field,{altKey:true,...extra});
 return {...h,h,field,recent,list,dialog,alt,status:()=>get('find-status').textContent};
}
test('Recent searches recall the scope and modes, skip the current search and restore uncommitted input',()=>{
 const {h,get,field,recent,list,dialog,alt,status}=recentFind([
  message(1,'needle','user'),message(2,'Needle needle needleThread needle'),message(3,'needle')
 ]);
 find(h,'typing');find(h,'#1 has:');key(h,'Enter');assert(recent.disabled);
 scope(h,'assistant');find(h,'#1 needle');alt('c');alt('w');
 assert.equal(status(),'1 / 3');assert(recent.disabled);
 key(h,'Enter');key(h,'Enter');assert(!recent.disabled);
 get('find-clear').click();find(h,'needle');get('find-next').click();
 assert.equal(status(),'2 / 6');
 assert(alt('ArrowUp'));assert.equal(field.value,'#1 needle');assert.equal(status(),'1 / 3');
 assert.equal(get('find-scope').value,'assistant');assert.equal(get('find-word').getAttribute('aria-pressed'),'true');
 assert.equal(get('find-case').getAttribute('aria-pressed'),'true');
 assert(alt('ArrowUp'));assert.equal(field.value,'#1 needle');
 assert(alt('ArrowDown'));assert.equal(field.value,'needle');assert.equal(get('find-scope').value,'all');
 assert.equal(get('find-word').getAttribute('aria-pressed'),'false');assert(!alt('ArrowDown'));
 find(h,'in:');field.setSelectionRange(1,3);assert.equal(field.getAttribute('aria-invalid'),'true');
 assert(alt('ArrowUp'));assert.equal(status(),'1 / 6');assert.equal(field.getAttribute('aria-invalid'),'false');
 assert(alt('ArrowUp'));assert.equal(status(),'1 / 3');assert(alt('ArrowDown'));assert.equal(field.value,'needle');
 assert(alt('ArrowDown'));assert.equal(field.value,'in:');assert.equal(field.getAttribute('aria-invalid'),'true');
 assert.deepEqual([field.selectionStart,field.selectionEnd],[1,3]);
 recent.click();assert(dialog.open);assert.equal(list.children.length,2);
 assert.equal(list.children[1].children[1].textContent,'Replies · Match case · Whole word');
 list.children[1].click();assert.equal(field.value,'#1 needle');assert.equal(status(),'1 / 3');
 assert(!dialog.open);assert.equal(list.children.length,0);assert(field.focused);
 assert(key(h,'Enter',field,{repeat:true}));assert.equal(status(),'1 / 3');
});
test('Recent searches apply current bookmarks and live turns without retaining a former result',()=>{
 const entries=[message(1,'Q','user'),message(2,'Cache'),message(3,'Cache')];
 const {h,get,alt,recent,list,field,status}=recentFind(entries);
 find(h,'#last Cache');alt('b');alt('s');assert.equal(status(),'1 / 1');key(h,'Enter');
 alt('b');assert.equal(status(),'No bookmarks');get('find-clear').click();
 assert(alt('ArrowUp'));assert.equal(field.value,'#last Cache');assert.equal(status(),'No bookmarks');
 assert.equal(get('find-saved').getAttribute('aria-pressed'),'true');assert(alt('u'));assert.equal(status(),'1 / 1');
 alt('s');assert.equal(status(),'1 / 2');assert(alt('Enter'));assert(get('find-bar').hidden);
 get('find-toggle').click();recent.click();assert.equal(list.children.length,2);
 assert.equal(list.children[0].children[1].textContent,'All');assert.equal(list.children[1].children[1].textContent,'All · Saved');
 h.api.render(view({revision:2,thread_id:'one',entries:[...entries,message(4,'Q2','user'),message(5,'Cache Cache Cache')]}));
 list.children[0].click();assert.equal(status(),'1 / 3');
 assert(alt('ArrowUp'));assert.equal(status(),'No matches');assert.equal(get('find-saved').textContent,'Saved 1');
 assert(alt('ArrowDown'));assert.equal(field.value,'#last Cache');assert.equal(status(),'1 / 3');
 assert(alt('ArrowDown'));assert.equal(field.value,'');assert.equal(status(),'');
 assert.equal(get('find-saved').getAttribute('aria-pressed'),'false');
});
test('Recent searches reveal a focused endpoint again after manual scrolling',()=>{
 const {h,get,recent,list,dialog}=recentFind([message(1,'first last')]);
 for(const term of ['first','last']){find(h,term);get('find-next').click();}
 recent.click();
 const [first,last]=list.children;
 for(const [name,from,target] of [['End',first,last],['Home',last,first]]){
  const revealed=[];
  target.scrollIntoView=options=>revealed.push(options);
  assert(key(h,name,from));assert(target.focused);
  key(h,name,target,{repeat:true});
  assert.deepEqual(revealed,[]);
  key(h,name,target);
  assert.deepEqual(revealed,[{block:'nearest'}]);
 }
 assert(dialog.open);
});
test('Recent search history is capped, distinct by options and cleared independently of Find',()=>{
 const {h,get,field,recent,list,alt}=recentFind([message(1,Array.from({length:12},(_,i)=>'查找'+i).join(' '))]);
 for(let i=0;i<12;i++){find(h,'查找'+i);get('find-prev').click();}
 find(h,'查找5');get('find-next').click();alt('w');get('find-next').click();
 get('find-bookmark').click();key(h,'Escape');assert(get('find-bar').hidden);
 get('find-toggle').click();recent.click();
 assert.equal(list.children.length,10);assert.equal(list.children.at(-1).children[0].textContent,'查找3');
 assert.deepEqual(list.children.slice(0,3).map(n=>n.children[0].textContent),['查找5','查找5','查找11']);
 const old=list.children[0];assert(key(h,'End',old));assert(list.children.at(-1).focused);
 assert(key(h,'Home',list.children.at(-1)));assert(old.focused);
 assert(key(h,'F3',old));assert(key(h,'Escape',old));assert.equal(field.value,'');
 recent.click();old.click();assert.equal(list.children.length,10);list.children[1].click();
 assert.equal(field.value,'查找5');assert.equal(get('find-word').getAttribute('aria-pressed'),'false');
 recent.click();get('recent-clear').click();
 assert(recent.disabled);assert(!alt('ArrowUp'));assert(!alt('ArrowDown'));assert.equal(field.value,'查找5');
 assert.equal(get('find-saved').textContent,'Saved 1');assert.equal(list.children.length,0);
});
test('Recent searches never cross a conversation, project or closed session, even with the dialog open',async()=>{
 for(const reason of ['conversation','project','close']){
  const entries=[message(1,'<saved>')];
  const {h,get,field,dialog,list,alt,recent}=recentFind(entries);
  find(h,'<saved>');key(h,'Enter');recent.click();const old=list.children[0];
  assert.equal(old.children[0].textContent,'<saved>');assert(dialog.open);
  get('recent-clear').handlers.keydown({key:' '});
  if(reason==='close'){await get('close').click();h.api.render(view({entries,lease:2,thread_id:'one'}));}
  else h.api.render(view({entries,revision:2,thread_id:reason==='project'?'one':'two',
   root:reason==='project'?'/next':'/work/project'}));
  assert(!dialog.open);assert(recent.disabled);assert.equal(list.children.length,0);
  get('find-toggle').click();assert(!alt('ArrowUp'));assert.equal(field.value,'');
  find(h,'saved');key(h,'Enter');recent.click();old.click();get('recent-clear').click();assert(dialog.open);
  assert.equal(field.value,'saved');get('recent-cancel').click();assert(!dialog.open);
 }
});
test('Recent recall defers to IME and only handles Alt+arrows in the search field',t=>{
 const {h,get,recent,list,dialog,field,alt}=recentFind([message(1,'first'),message(2,'second')]);
 find(h,'first');key(h,'Enter');find(h,'second');
 for(const option of ['ctrlKey','shiftKey','metaKey','isComposing'])assert(!alt('ArrowUp',{[option]:true}));
 assert(!alt('ArrowUp',{keyCode:229}));assert(!key(h,'ArrowUp',get('input'),{altKey:true}));
 assert(key(h,'ArrowDown'));assert(!get('find-results').hidden);
 assert(!key(h,'ArrowUp',get('find-list').children[0],{altKey:true}));
 field.handlers.compositionstart();field.value='输';field.handlers.compositionend({data:''});
 assert(recent.disabled);recent.click();assert(!dialog.open);assert(!alt('ArrowUp'));assert.equal(field.value,'输');
 field.value='输入';field.handlers.input({});field.handlers.keyup({});t.mock.timers.tick(200);
 assert(!recent.disabled);assert(alt('ArrowUp'));assert.equal(field.value,'first');assert(alt('ArrowDown'));
 assert.equal(field.value,'输入');assert.equal(get('find-status').textContent,'No matches');
 recent.click();assert.equal(list.children.length,1);get('hide').click();assert(!dialog.open);
 assert.equal(list.children.length,0);
});
test('Switching conversations replaces the native Find editor and ignores late input from its predecessor',()=>{
 const entries=[message(1,'Test')];
 const {h,get,field,recent}=recentFind(entries);
 const bar=get('find-bar'),fresh=new Element(),lookup=h.document.querySelector;
 let replaced=false;
 field.parentNode=bar;
 field.cloneNode=deep=>{assert.equal(deep,false);return fresh;};
 field.replaceWith=node=>{
  assert(bar.hidden);assert.equal(field.value,'');assert.equal(node,fresh);
  h.document.querySelector=s=>s==='#codex-ide-find'?node:lookup(s);
  replaced=true;
 };
 find(h,'Test');key(h,'Enter');key(h,'Escape');get('find-toggle').click();
 find(h,'Test');h.api.render(view({entries,revision:2,thread_id:'one'}));
 assert(!replaced);
 h.api.render(view({entries,revision:3,thread_id:'two'}));
 assert(replaced);assert(recent.disabled);get('find-toggle').click();assert(fresh.focused);
 fresh.value='Test';fresh.handlers.input({});key(h,'Enter',fresh);
 assert(!recent.disabled);assert.equal(get('find-status').textContent,'1 / 1');
 field.handlers.compositionstart();field.value='old search';field.handlers.compositionend({data:field.value});
 assert(!recent.disabled);assert.equal(fresh.value,'Test');assert.equal(get('find-status').textContent,'1 / 1');
 fresh.value='draft';fresh.handlers.input({});
 assert(key(h,'ArrowUp',fresh,{altKey:true}));assert.equal(fresh.value,'Test');
 assert(key(h,'ArrowDown',fresh));assert(!get('find-results').hidden);
});

test('Find cancels an unfinished edit on clear, close and conversation changes, including reentrant input',t=>{
 for(const action of ['clear','close','switch']){
  const entries=[message(1,'你好 中国')];
  const {h,get,field,recent,status}=recentFind(entries);
  const bar=get('find-bar'),fresh=new Element(),lookup=h.document.querySelector;
  field.parentNode=bar;
  field.cloneNode=()=>fresh;
  field.replaceWith=node=>{
   // Removing the editing host can synchronously finish its preedit.
   field.value='中国';field.handlers.input({isComposing:false});
   h.document.querySelector=s=>s==='#codex-ide-find'?node:lookup(s);
  };
  find(h,'你好');key(h,'Enter');
  field.handlers.compositionstart();field.value='zhong';
  field.handlers.compositionend({data:''});
  if(action==='switch')h.api.render(view({entries,revision:2,thread_id:'two'}));
  else get('find-'+action).click();
  assert.equal(status(),'');assert.equal(recent.disabled,action==='switch');
  assert.equal(bar.hidden,action!=='clear');
  if(bar.hidden)get('find-toggle').click();
  assert(fresh.focused,action);
  fresh.value='你好';fresh.handlers.input({});
  field.handlers.compositionstart();field.handlers.compositionend({data:''});
  field.value='late';field.handlers.input({isComposing:false});field.handlers.keyup({});
  field.handlers.compositionstart();field.handlers.blur();
  t.mock.timers.tick(200);
  assert.equal(fresh.value,'你好');assert.equal(status(),'1 / 1');assert(!get('find-next').disabled);
  assert.equal(recent.disabled,action==='switch');
 }
});

test('Switching Find leaves a neutral keyboard target only if it owned focus in the foreground',()=>{
 for(const owner of ['find','find-list','recent-list','input','moved','background','hidden']){
  const entries=[message(1,'你好')];
  const {h,get,field}=recentFind(entries),doc=h.document;
  doc.body=new Element();
  get('panel').hidden=owner==='hidden';
  doc.hasFocus=()=>owner!=='background';
  const controls={'find-bar':field,'find-results':get('find-list'),'recent-dialog':get('recent-list')};
  for(const [id,node] of Object.entries(controls))get(id).contains=target=>target===node;
  doc.activeElement=['find-list','recent-list','input'].includes(owner)?get(owner):field;
  field.parentNode=get('find-bar');field.cloneNode=()=>new Element();
  field.replaceWith=()=>{
   if(owner!=='input')doc.activeElement=owner==='moved'?get('threads'):doc.body;
  };
  h.api.render(view({entries,revision:2,thread_id:'two'}));
  assert.equal(!!get('entries').focused,['find','find-list','recent-list'].includes(owner),owner);
 }
});

test('Only focused Find history handles undo and redo, and native replay cannot edit the composer',()=>{
 const {h,field,get}=recentFind([message(1,'你好')]),doc=h.document;
 const commands=[],ctrl=(letter,extra={})=>key(h,letter,field,{ctrlKey:true,...extra});
 doc.activeElement=field;
 doc.removeEventListener=(event,handler,capture)=>{
  assert(capture);assert.equal(handler,doc.handlers[event]);delete doc.handlers[event];
 };
 doc.execCommand=command=>{
  commands.push(command);
  const inputType=command==='undo'?'historyUndo':'historyRedo';
  for(const target of [field,get('input')]){
   let cancelled=false;
   doc.handlers.beforeinput({target,inputType,preventDefault(){cancelled=true;}});
   assert.equal(cancelled,target!==field);
  }
 };
 assert(ctrl('z'));assert.deepEqual(commands,[]);
 find(h,'你好');assert(ctrl('z'));assert(ctrl('Z',{shiftKey:true}));assert(ctrl('y'));
 assert(!doc.handlers.beforeinput);
 for(const extra of [{altKey:true},{metaKey:true},{keyCode:229},{isComposing:true}])assert(!ctrl('z',extra));
 field.handlers.compositionstart();field.handlers.compositionend({data:''});
 assert(!ctrl('z'));field.handlers.keyup({});
 doc.activeElement=get('input');assert(!ctrl('z'));
 assert(!key(h,'z',get('input'),{ctrlKey:true}));
 assert.deepEqual(commands,['undo','redo','redo']);
});

test('Clearing live preedit retires late commits once and never reclaims focus after navigation',async t=>{
 for(const outcome of ['commit','missing','moved','switch']){
  const entries=[message(1,'你好')],{h,get,field,status}=recentFind(entries);
  const doc=h.document,fresh=new Element(),lookup=doc.querySelector;
  get('panel').hidden=false;doc.hasFocus=()=>true;doc.body=new Element();doc.activeElement=field;
  let removals=0;
  Object.assign(field,{cloneNode:()=>fresh,removeAttribute(){},classList:{add(){}},
   after(node){doc.querySelector=s=>s==='#codex-ide-find'?node:lookup(s);},
   blur(){doc.activeElement=doc.body;},remove(){removals++;}});
  find(h,'你好');field.handlers.compositionstart();field.value='ni';
  get('find-clear').click();assert.equal(status(),'');assert(!fresh.focused);
  if(outcome==='moved')doc.activeElement=get('input');
  if(outcome==='switch')h.api.render(view({entries,revision:2,thread_id:'two'}));
  if(outcome!=='missing'){
   field.value='迟到';field.handlers.input({});field.handlers.compositionend({data:'迟到'});
   await settle();
  }
  t.mock.timers.tick(200);
  assert.equal(removals,1);assert.equal(status(),'');assert.equal(fresh.value,'');
  assert.equal(!!fresh.focused,['commit','missing'].includes(outcome));
 }
});
