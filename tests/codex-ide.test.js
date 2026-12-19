import test from 'node:test';
import assert from 'node:assert/strict';
import {installCodexIde} from '../web/codex-ide.js';
const settle=()=>new Promise(r=>setImmediate(r));
// The panel polls every 100 ms. Drive that clock explicitly so a slow frame
// cannot slip a poll between a user action and its receipt assertion.
test.beforeEach(t=>t.mock.timers.enable({apis:['setTimeout']}));
class Element {
 constructor(){this.ownerDocument={};this.children=[];this.handlers={};this.attributes={};this.dataset={};this.hidden=false;this.value='';this.disabled=false;this.scrollHeight=500;this.scrollTop=0;this.clientHeight=500;}
 append(...nodes){this.children.push(...nodes);}
 replaceChildren(...nodes){this.children=nodes;}
 addEventListener(name,fn){this.handlers[name]=fn;}
 setAttribute(k,v){this.attributes[k]=v;}
 focus(){this.focused=true;}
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
 items.scrollTop=137;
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
 const original=items.replaceChildren.bind(items);
 items.replaceChildren=(...rows)=>{items.scrollHeight+=200;original(...rows);};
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
 h.api.render(latest);h.get('input').value='  first draft 中文  ';find(h,'a');
 h.get('threads').value='b';await h.get('threads').handlers.change();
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
 h.api.render(view());
 h.get('input').value='Recover this draft';
 t.mock.timers.tick(100);await settle();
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
