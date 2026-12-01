import test from 'node:test';import assert from 'node:assert/strict';
import {acceptHistory,installHistory} from '../web/history.js';
import {CHANNEL_RENDITION_VERSION} from '../web/frames-v4.js';
import {packedRow} from './fixtures/packed-channel.js';
const page=(epoch=1,text='hello\nworld',offset=0,total_rows=3)=>({epoch,revision:'12',offset,total_rows,text});
const tick=()=>new Promise(r=>setImmediate(r));
function setup(){
 const element=()=>({value:'',textContent:'',handlers:{},setSelectionRange(){},addEventListener(n,f){this.handlers[n]=f}});
 let owner={session:'owner',epoch:1,generation:1};const requests=[];
 const items={older:element(),newer:element(),refresh:element(),output:element(),label:element()};
 const ui=installHistory({...items,getOwner:()=>owner,invoke:(_,args)=>new Promise((resolve,reject)=>
  requests.push({owner:args.owner,args:{epoch:args.owner.epoch,offset:args.offset},resolve,reject}))});
 return {...items,...ui,requests,setEpoch:epoch=>owner={...owner,epoch},
  rotate:()=>owner={...owner,generation:owner.generation+1},click:n=>items[n].handlers.click()};
}
test('history rejects foreign, unbounded and control-bearing snapshots',()=>{
 assert.equal(acceptHistory(page(),1).text,'hello\nworld');
 for(const change of [{epoch:2},{total_rows:1025},{offset:4},{text:'\x1b[31m'},{text:'x'.repeat(131201)},{revision:'-1'}])assert.throws(()=>acceptHistory({...page(),...change},1));
});
test('byte-limited history pages report their exact ranges and reach the oldest retained row',async()=>{
 const h=setup();
 for(const row_count of [0,0.5,129,null])assert.throws(()=>acceptHistory({...page(),row_count},1),/invalid history snapshot/);
 const first=h.click('refresh');h.requests[0].resolve({...page(1,'newest',0,200),row_count:32});await first;
 assert.match(h.label.textContent,/archived rows 169–200 of 200/);
 const older=h.click('older');for(let i=0;i<20;i++)h.click('older');
 h.requests[1].resolve({...page(1,'intermediate',20,200),row_count:32});await tick();
 assert.equal(h.requests[2].args.offset,168);
 h.requests[2].resolve({...page(1,'oldest',168,200),row_count:32});await older;
 assert.equal(h.output.value,'oldest');assert.match(h.label.textContent,/archived rows 1–32 of 200/);
 await h.click('older');assert.equal(h.requests.length,3);
});
test('history navigation steps through dense windows without skipping archived rows',async()=>{
 const h=setup();
 const first=h.click('refresh');h.requests[0].resolve({...page(1,'newest',0,60),row_count:8});await first;
 const older=h.click('older');assert.equal(h.requests[1].args.offset,8);
 h.requests[1].resolve({...page(1,'older',8,60),row_count:4});await older;
 const next=h.click('older');assert.equal(h.requests[2].args.offset,12);
 h.requests[2].resolve({...page(1,'oldest in view',12,60),row_count:4});await next;
 assert.equal(h.output.value,'oldest in view');
});
test('history reset discards old completion and a stuck epoch does not block a new one',async()=>{
 const h=setup();const old=h.click('refresh');h.reset();h.setEpoch(2);const fresh=h.click('refresh');
 assert.equal(h.requests.length,2);h.requests[0].resolve(page(1,'stale'));await old;assert.equal(h.output.value,'');
 h.requests[1].resolve(page(2,'new'));await fresh;assert.equal(h.output.value,'new');
});
test('history burst keeps one active and one latest target, not hundreds of IPCs',async()=>{
 const h=setup();h.output.value='selected';const pending=h.click('refresh');
 for(let i=0;i<200;i++)h.click('older');
 assert.equal(h.requests.length,1);
 h.requests[0].resolve(page(1,'intermediate'));await tick();
 assert.equal(h.output.value,'selected');assert.equal(h.requests.length,2);assert.equal(h.requests[1].args.offset,1024);
 h.requests[1].resolve(page(1,'',1024,1024));await tick();
 assert.equal(h.output.value,'selected');assert.equal(h.requests.length,3);assert.equal(h.requests[2].args.offset,896);
 h.requests[2].resolve(page(1,'final',896,1024));await pending;assert.equal(h.output.value,'final');assert.equal(h.requests.length,3);
});
test('rapid opposite navigation coalesces to the requested offset',async()=>{
 const h=setup();const pending=h.click('older');h.click('older');h.click('newer');
 h.requests[0].resolve(page(1,'old',20,200));await tick();assert.equal(h.requests[1].args.offset,20);
 h.requests[1].resolve(page(1,'latest',20,200));await pending;assert.equal(h.output.value,'latest');
});
test('history failure without newer intent preserves selected text and allows explicit retry',async()=>{
 const h=setup();h.output.value='selected';const pending=h.click('refresh');
 h.requests[0].reject(Error('transport lost'));await pending;
 assert.equal(h.requests.length,1);assert.equal(h.output.value,'selected');assert.match(h.label.textContent,/transport lost/);
 const retry=h.click('refresh');assert.equal(h.requests[1].args.offset,0);h.requests[1].resolve(page());await retry;
 assert.equal(h.output.value,'hello\nworld');
});
test('corrected oldest full window becomes the next navigation base',async()=>{
 const h=setup();const first=h.click('older');h.requests[0].resolve(page(1,'partial',20,130));await tick();
 assert.equal(h.requests[1].args.offset,2);h.requests[1].resolve(page(1,'oldest',2,130));await first;
 const next=h.click('newer');assert.equal(h.requests[2].args.offset,0);h.requests[2].resolve(page(1,'newest',0,130));await next;
});

test('history rejects oversized strings before encoding and keeps exact UTF-8 limits',()=>{
 const Encoder=globalThis.TextEncoder;const encoded=[];
 globalThis.TextEncoder=class extends Encoder{encode(text){encoded.push(text.length);return super.encode(text)}};
 try {
  assert.throws(()=>acceptHistory(page(1,'x'.repeat(1000000)),1),/invalid history snapshot/);
  assert.deepEqual(encoded,[]);
  for(const text of ['x'.repeat(131200),'é'.repeat(65600),'😀'.repeat(32800)])
   assert.equal(acceptHistory(page(1,text),1).text,text);
  for(const text of ['é'.repeat(65600)+'x','😀'.repeat(32800)+'x','\ud800'.repeat(43734)])
   assert.throws(()=>acceptHistory(page(1,text),1),/invalid history snapshot/);
  assert.ok(encoded.every(length=>length<=131200));
 }finally{globalThis.TextEncoder=Encoder;}
});
test('oversized history response preserves selected text and permits a valid refresh',async()=>{
 const h=setup();h.output.value='selected';const first=h.click('refresh');
 h.requests[0].resolve(page(1,'x'.repeat(1000000)));await first;
 assert.equal(h.output.value,'selected');assert.match(h.label.textContent,/invalid history snapshot/);
 const retry=h.click('refresh');h.requests[1].resolve(page(1,'valid'));await retry;
 assert.equal(h.output.value,'valid');
});

for(const failure of ['reject','invalid']){
 const fail=request=>failure==='reject'?request.reject(Error('transport lost')):request.resolve(page(1,'\x1b'));
 test(`history ${failure} of superseded IPC preserves the newest navigation intent`,async()=>{
  const h=setup();h.output.value='selected';h.label.textContent='previous snapshot';
  const pending=h.click('older');h.click('older');h.click('newer');
  fail(h.requests[0]);await tick();
  assert.equal(h.requests.length,2);assert.equal(h.requests[1].args.offset,20);
  assert.equal(h.output.value,'selected');assert.equal(h.label.textContent,'previous snapshot');
  h.requests[1].resolve(page(1,'latest',20,200));await pending;
  assert.equal(h.output.value,'latest');assert.equal(h.requests.length,2);
 });
 test(`history ${failure} stops after the bounded latest target also fails`,async()=>{
  const h=setup();h.output.value='selected';const pending=h.click('refresh');
  for(let i=0;i<200;i++)h.click('older');
  fail(h.requests[0]);await tick();
  assert.equal(h.requests.length,2);assert.equal(h.requests[1].args.offset,1024);
  fail(h.requests[1]);await pending;await tick();
  assert.equal(h.requests.length,2);assert.equal(h.output.value,'selected');
  assert.match(h.label.textContent,/transport lost|invalid history snapshot/);
  const retry=h.click('older');assert.equal(h.requests[2].args.offset,20);
  h.requests[2].resolve(page(1,'retry',20,200));await retry;assert.equal(h.output.value,'retry');
 });
 test(`history stale ${failure} cannot dispatch queued work or alter a new epoch`,async()=>{
  const h=setup();const old=h.click('refresh');h.click('older');
  h.reset();h.setEpoch(2);const fresh=h.click('older');h.click('older');
  fail(h.requests[0]);await old;assert.equal(h.requests.length,2);
  assert.equal(h.output.value,'');assert.match(h.label.textContent,/Snapshot cleared/);
  h.requests[1].resolve(page(2,'intermediate',20,200));await tick();
  assert.equal(h.requests.length,3);assert.deepEqual(h.requests[2].args,{epoch:2,offset:40});
  h.requests[2].resolve(page(2,'fresh',40,200));await fresh;assert.equal(h.output.value,'fresh');
 });
}
test('history newer refresh is preserved even when its target equals the failed request',async()=>{
 const h=setup();const pending=h.click('refresh');h.click('refresh');
 h.requests[0].reject(Error('lost'));await tick();
 assert.equal(h.requests.length,2);assert.equal(h.requests[1].args.offset,0);
 h.requests[1].resolve(page());await pending;assert.equal(h.output.value,'hello\nworld');
});

test('unchanged page refresh preserves selected text while updating the revision label',async()=>{
 const h=setup(),selectionWrites=[];
 h.output.setSelectionRange=(...range)=>selectionWrites.push(range);
 const first=h.click('refresh');h.requests[0].resolve(page(1,'hello\nworld',0,150));await first;
 assert.deepEqual(selectionWrites,[[0,0]]);
 let rewrites=0,value=h.output.value;
 Object.defineProperty(h.output,'value',{get(){return value;},set(next){rewrites++;value=next;}});
 const same=h.click('refresh');h.requests[1].resolve({...page(1,'hello\nworld',0,150),revision:'13'});await same;
 assert.equal(rewrites,0);assert.deepEqual(selectionWrites,[[0,0]]);
 assert.match(h.label.textContent,/Snapshot 13/);

 const differentPage=h.click('older');h.requests[2].resolve(page(1,value,20,150));await differentPage;
 assert.equal(rewrites,1);assert.deepEqual(selectionWrites,[[0,0],[0,0]]);
 assert.match(h.label.textContent,/20 newer rows skipped/);
 const changed=h.click('refresh');h.requests[3].resolve(page(1,'updated text',20,150));await changed;
 assert.equal(rewrites,2);assert.equal(h.output.value,'updated text');
 assert.deepEqual(selectionWrites,[[0,0],[0,0],[0,0]]);
});

test('already superseded and previous-epoch history payloads skip validation entirely',async()=>{
 const h=setup(),encoded=[],Encoder=globalThis.TextEncoder;
 globalThis.TextEncoder=class extends Encoder{encode(text){encoded.push(text);return super.encode(text);}};
 try{
  const old=h.click('refresh');h.click('older');
  h.requests[0].resolve(page(1,'x'.repeat(131200)));await tick();
  assert.deepEqual(encoded,[]);assert.equal(h.requests.length,2);
  h.requests[1].resolve(page(1,'latest',20,200));await old;
  assert.deepEqual(encoded,['latest']);
  const previous=h.click('refresh');h.reset();h.setEpoch(2);
  const fresh=h.click('refresh');
  h.requests[2].resolve(page(1,'y'.repeat(131200)));await previous;
  assert.deepEqual(encoded,['latest']);assert.equal(h.output.value,'');
  h.requests[3].resolve(page(2,'new session'));await fresh;
  assert.deepEqual(encoded,['latest','new session']);assert.equal(h.output.value,'new session');
 }finally{globalThis.TextEncoder=Encoder;}
});

// Mirrors the Rust bridge's 128-row end-relative window including empty overshoot.
function rustReply(request,total,revision='12'){
 const offset=Math.min(request.args.offset,total),end=total-offset,start=Math.max(0,end-128);
 const text=Array.from({length:end-start},(_,i)=>'archived '+(start+i+1)).join('\n');
 request.resolve({...page(request.args.epoch,text,offset,total),revision});
}
test('three-row archive: older is harmless after Refresh, and first Older corrects once',async()=>{
 for(const initial of ['refresh','older']){
  const h=setup();let selections=0;h.output.setSelectionRange=()=>selections++;
  const first=h.click(initial);rustReply(h.requests[0],3);
  if(initial==='older'){
   await tick();assert.equal(h.output.value,'');assert.equal(selections,0);
   assert.equal(h.requests[1].args.offset,0);rustReply(h.requests[1],3);
  }
  await first;assert.equal(h.output.value,'archived 1\narchived 2\narchived 3');
  assert.equal(selections,1);assert.match(h.label.textContent,/archived rows 1–3 of 3/);
  const count=h.requests.length;
  const noOlder=h.click('older');assert.equal(h.requests.length,count);await noOlder;
  const noNewer=h.click('newer');assert.equal(h.requests.length,count);await noNewer;
  assert.equal(selections,1);
 }
});
test('archive edges keep all 128 displayed rows and still allow explicit refresh',async()=>{
 const h=setup();const first=h.click('refresh');rustReply(h.requests[0],129);await first;
 const older=h.click('older');assert.equal(h.requests[1].args.offset,1);
 rustReply(h.requests[1],129);await older;
 assert.match(h.label.textContent,/archived rows 1–128 of 129/);
 await h.click('older');assert.equal(h.requests.length,2);
 const refresh=h.click('refresh');rustReply(h.requests[2],130);await refresh;
 const next=h.click('older');assert.equal(h.requests[3].args.offset,2);
 rustReply(h.requests[3],130);await next;
 assert.match(h.label.textContent,/archived rows 1–128 of 130/);
});
test('archive shrink preserves selected page until valid correction, including a genuinely empty archive',async()=>{
 const h=setup();const first=h.click('refresh');rustReply(h.requests[0],400);await first;
 let selectionWrites=0;h.output.setSelectionRange=()=>selectionWrites++;
 const previous=h.output.value,label=h.label.textContent;
 const older=h.click('older');rustReply(h.requests[1],3);await tick();
 assert.equal(h.output.value,previous);assert.equal(h.label.textContent,label);assert.equal(selectionWrites,0);
 assert.equal(h.requests[2].args.offset,0);
 rustReply(h.requests[2],0);await older;
 assert.equal(h.output.value,'');assert.match(h.label.textContent,/no archived rows/);assert.equal(selectionWrites,1);
});
test('at most one correction when the archive shrinks twice; then preserve prior text and explicit refresh',async()=>{
 const h=setup();const first=h.click('refresh');rustReply(h.requests[0],400);await first;
 const previous=h.output.value;
 const older=h.click('older');rustReply(h.requests[1],130);await tick();assert.equal(h.requests[2].args.offset,2);
 rustReply(h.requests[2],129);await older;
 assert.equal(h.requests.length,3);assert.equal(h.output.value,previous);
 assert.match(h.label.textContent,/Archive changed during navigation/);
 const refresh=h.click('refresh');assert.equal(h.requests[3].args.offset,0);
 rustReply(h.requests[3],129);await refresh;assert.match(h.label.textContent,/archived rows 2–129/);
});
test('new navigation supersedes an already in-flight correction without a stale selection change',async()=>{
 const h=setup();const first=h.click('refresh');rustReply(h.requests[0],400);await first;
 const previous=h.output.value;
 const older=h.click('older');rustReply(h.requests[1],133);await tick();assert.equal(h.requests[2].args.offset,5);
 h.click('newer');rustReply(h.requests[2],133);await tick();
 assert.equal(h.requests.length,4);assert.equal(h.requests[3].args.offset,0);
 assert.equal(h.output.value,previous);
 rustReply(h.requests[3],133);await older;assert.match(h.label.textContent,/archived rows 6–133/);
});
test('old-epoch correction cannot overwrite the new shell or dispatch again',async()=>{
 const h=setup();const first=h.click('older');rustReply(h.requests[0],3);await tick();
 assert.equal(h.requests[1].args.offset,0);
 h.reset();h.setEpoch(2);
 const fresh=h.click('refresh');rustReply(h.requests[2],7);await fresh;
 const freshText=h.output.value,freshLabel=h.label.textContent;
 rustReply(h.requests[1],3);await first;
 assert.equal(h.requests.length,3);assert.equal(h.output.value,freshText);assert.equal(h.label.textContent,freshLabel);
});

test('retired same-epoch history replies cannot alter selection, encode text, or correct a page',async()=>{
 const h=setup(), selectionWrites=[], encoded=[], Encoder=globalThis.TextEncoder;
 h.output.setSelectionRange=(...range)=>selectionWrites.push(range);
 globalThis.TextEncoder=class extends Encoder{encode(text){encoded.push(text);return super.encode(text);}};
 try {
  const committed=h.click('refresh');h.requests[0].resolve(page(1,'retained\u00a0text',0,300));await committed;
  const originalLabel=h.label.textContent;
  const stale=h.click('older');
  h.rotate();
  h.requests[1].resolve(page(1,'x'.repeat(131200),20,21));
  await tick();
  assert.equal(h.requests.length,2,'superseded owner cannot schedule an oldest-window correction');
  await stale;
  assert.deepEqual(encoded,['retained\u00a0text']);
  assert.equal(h.output.value,'retained\u00a0text');
  assert.equal(h.label.textContent,originalLabel);
  assert.deepEqual(selectionWrites,[[0,0]]);
  const fresh=h.click('older');
  assert.equal(h.requests[2].args.offset,20);
  assert.equal(h.requests[2].owner.generation,2);
  h.requests[2].resolve(page(1,'new owner',20,300));await fresh;
  assert.equal(h.output.value,'new owner');
 }finally{globalThis.TextEncoder=Encoder;}
});

test('retired same-epoch history failure does not surface an old error or consume queued navigation',async()=>{
 const h=setup();
 const committed=h.click('refresh');h.requests[0].resolve(page(1,'retained',0,300));await committed;
 const originalLabel=h.label.textContent;
 const stale=h.click('older');
 h.click('older');h.rotate();
 const fresh=h.click('older');
 assert.equal(h.requests.length,3,'retired group must not hold the current intent');
 assert.equal(h.requests[2].owner.generation,2);
 assert.equal(h.requests[2].args.offset,20,'retired pending intent is not inherited');
 h.requests[1].reject(Error('retired connection rejected'));
 await stale;
 assert.equal(h.requests.length,3);
 assert.equal(h.label.textContent,originalLabel);
 assert.equal(h.output.value,'retained');
 h.requests[2].resolve(page(1,'fresh',20,300));await fresh;
 assert.equal(h.output.value,'fresh');
});

function searchSetup(){
 const element=()=>({value:'',textContent:'',handlers:{},focus(){},
  setSelectionRange(start,end){this.selection=[start,end];},addEventListener(n,f){this.handlers[n]=f;}});
 let owner={session:'owner',epoch:1,generation:1};
 const requests=[];
 const controls={matchCase:{...element(),checked:true},regex:{...element(),checked:false},form:element(),query:element(),find:element(),older:element(),newer:element(),cancel:element(),status:element(),enabled:()=>true};
 const output=element(), older=element();
 output.focus=()=>{output.focusCount=(output.focusCount??0)+1;};
 const history=installHistory({output,label:element(),older,newer:element(),refresh:element(),searchControls:controls,
  getOwner:()=>owner,invoke:(name,args)=>new Promise((resolve,reject)=>requests.push({name,args,resolve,reject}))});
 return {controls,output,requests,dismiss:history.dismiss,olderPage:()=>older.handlers.click(),
  rotate:()=>{owner={...owner,generation:owner.generation+1};history.updateSearchControls();},
  find:query=>{controls.query.value=query;return controls.form.handlers.submit({preventDefault(){}});}};
}
test('native search sends one bounded step at a time and selects a validated UTF-16 range',async()=>{
 const h=searchSetup(),pending=h.find('中');
 assert.equal(h.requests[0].name,'search_local_history');
 assert.deepEqual(h.requests[0].args.search,{id:1,query:'中',match_case:true,regex:false,restart:true});
 h.requests[0].resolve({kind:'more',id:1,epoch:1});await tick();
 assert.deepEqual(h.requests[1].args.search,{id:1,query:'中',match_case:true,regex:false,restart:false});
 h.requests[1].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'🐍 中'),start:3,end:4});
 await pending;
 assert.deepEqual(h.output.selection,[3,4]);assert.equal(h.controls.older.disabled,false);
 const next=h.controls.older.handlers.click();
 h.requests[2].reject(Error('History changed. Start a new search.'));await next;
 assert.match(h.controls.status.textContent,/History changed/);assert.deepEqual(h.output.selection,[3,4]);
 assert.equal(h.controls.older.disabled,true);
});
test('a matched history window supplies the next ordinary page offset',async()=>{
 const h=searchSetup(), pending=h.find('中');
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:{...page(1,'这里 中',10,200),row_count:4},start:3,end:4});
 await pending;
 const older=h.olderPage();assert.equal(h.requests[1].name,'history_shell');assert.equal(h.requests[1].args.offset,14);
 h.requests[1].resolve({...page(1,'older',14,200),row_count:4});await older;
 assert.equal(h.output.value,'older');
});

test('projected SSH match copy verifies the exact search receipt even across its paint window',async()=>{
 const element=()=>({value:'',textContent:'',style:{},dataset:{},handlers:{},selectionStart:0,selectionEnd:0,focus(){},
  setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  addEventListener(name,action){this.handlers[name]=action;}});
 const output=element(), button=element(), status=element(), requests=[], writes=[];
 const controls={form:element(),query:element(),find:element(),older:element(),newer:element(),
  cancel:element(),status:element(),enabled:()=>true};
 let owner={session:'remote',epoch:1,generation:3};
 const context={setTransform(){},clearRect(){},fillRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){}};
 installHistory({older:element(),newer:element(),refresh:element(),output,label:element(),getOwner:()=>owner,
  visual:{viewport:{...element(),scrollTop:0,clientHeight:96},spacer:element(),canvas:{...element(),getContext:()=>context}},
  searchControls:controls,enableProjection:()=>true,copyControls:{button,status,verify:()=>true,write:text=>writes.push(text)},
  invoke:(name,args)=>new Promise(resolve=>requests.push({name,args,resolve}))});
 const text='ab', source={row:'42',column:0}, revision='9';
 const projection=JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision,cols:1,offset:1,total_rows:2,text,
  rows:[{source,text_offsets:[0,1],paint:packedRow({wrapped:true,cells:[
   {text:'a',foreground:'#ffffff',background:'#000000',width:1,style:0}]})}]});
 controls.query.value=text;
 const find=controls.form.handlers.submit({preventDefault(){}});
 requests[0].resolve({kind:'match',id:1,epoch:1,start:0,end:2,position:1,found:1,
  snapshot:{epoch:1,revision,text,offset:1,total_rows:2,row_count:1},projection});
 await find;
 assert.equal(output.value,text);
 assert.match(controls.status.textContent,/Match selected/);
 const wrong=button.handlers.click();
 assert.deepEqual(requests[1].args.selection,{search_id:1,position:1,revision,start:0,end:2,expected:text});
 requests[1].resolve({owner:{...owner,generation:2},text});await wrong;
 assert.deepEqual(writes,[]);
 const correct=button.handlers.click();requests[2].resolve({owner,text});await correct;
 assert.deepEqual(writes,[text]);
 const expired=button.handlers.click();const previous=owner;owner={...owner,generation:4};
 requests[3].resolve({owner:previous,text});await expired;
 assert.deepEqual(writes,[text]);
});
test('dismissed history ignores a late match even after reopening on the same pane',async()=>{
 const h=searchSetup();
 const stale=h.find('old');
 h.dismiss();
 const resumed=h.find('new');
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'old'),start:0,end:3});
 await stale;
 assert.equal(h.output.value,'');
 assert.equal(h.output.focusCount,undefined);
 h.requests[1].resolve({kind:'match',id:2,epoch:1,snapshot:page(1,'new'),start:0,end:3});
 await resumed;
 assert.equal(h.output.value,'new');
 assert.equal(h.output.focusCount,1);
});

test('cancel and an attachment change leave no stale search continuation or selection',async()=>{
 const h=searchSetup();
 const canceled=h.find('old');
 h.controls.cancel.handlers.click();
 h.requests[0].resolve({kind:'more',id:1,epoch:1});await canceled;
 assert.equal(h.requests.length,1);
 const retired=h.find('old');h.rotate();
 const fresh=h.find('fresh');
 h.requests[1].resolve({kind:'match',id:2,epoch:1,snapshot:page(1,'old'),start:0,end:3});
 await retired;
 assert.equal(h.output.value,'');
 assert.equal(h.requests[2].args.owner.generation,2);
 h.requests[2].resolve({kind:'match',id:3,epoch:1,snapshot:page(1,'fresh'),start:0,end:5});await fresh;
 assert.equal(h.output.value,'fresh');
});

test('a removed projected source discards both its displayed selection and superseded replies', async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},
  setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  addEventListener(name,handle){this.handlers[name]=handle;}});
 const owner={session:'owner',epoch:1,generation:2},requests=[];
 const output=element(),label=element(),refresh=element(),viewport={...element(),scrollTop:0,clientHeight:100};
 const context={setTransform(){},clearRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},fillRect(){}};
 const canvas={...element(),getContext:()=>context};
 const ui=installHistory({older:element(),newer:element(),refresh,output,label,getOwner:()=>owner,
  visual:{viewport,spacer:element(),canvas},enableProjection:()=>true,
  invoke:(_,args)=>new Promise(resolve=>requests.push({args,resolve}))});
 const projection=(row,text)=>JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'19',cols:1,offset:0,total_rows:1,text,
  rows:[{source:{row,column:0},text_offsets:[0,1],paint:packedRow({wrapped:false,cells:[
   {text,foreground:'#ffffff',background:'#000000',width:1,style:0}]})}]});
 const first=refresh.handlers.click();
 assert.equal(requests[0].args.frameVersion,CHANNEL_RENDITION_VERSION);
 assert.equal(requests[0].args.compactOffsets,true);
 requests[0].resolve(projection('10','Z'));await first;
 assert.equal(output.value,'Z');assert.equal(viewport.hidden,false);
 output.setSelectionRange(0,1);
 const pending=refresh.handlers.click();
 assert.deepEqual(requests[1].args.anchor,{row:'10',column:0});
 ui.updateRetained(owner,'11');
 assert.equal(output.value,'');assert.equal(viewport.hidden,true);
 requests[1].resolve(projection('10','Z'));await pending;
 assert.equal(output.value,'');assert.match(label.textContent,/History source expired/);
 const current=refresh.handlers.click();requests[2].resolve(projection('11','Q'));await current;
 assert.equal(output.value,'Q');assert.equal(viewport.hidden,false);
});

test('projected history preserves exact backward selection while reflowing overlapping pages',async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},
  setSelectionRange(start,end,direction='none'){
   Object.assign(this,{selectionStart:start,selectionEnd:end,selectionDirection:direction});
  },addEventListener(name,handle){this.handlers[name]=handle;}});
 const owner={session:'owner',epoch:1,generation:2},requests=[];
 const output=element(),older=element(),refresh=element();
 const viewport={...element(),scrollTop:0,clientHeight:96};
 const context={setTransform(){},clearRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},fillRect(){}};
 installHistory({older,newer:element(),refresh,output,label:element(),getOwner:()=>owner,
  visual:{viewport,spacer:element(),canvas:{...element(),getContext:()=>context}},enableProjection:()=>true,
  invoke:(_,args)=>new Promise(resolve=>requests.push({args,resolve}))});
 function projection(parts,offset){
  let text='';
  const rows=parts.map(([row,column,glyphs,wrapped=false])=>{
   const text_offsets=[text.length],cells=glyphs.flatMap(glyph=>{
    text+=glyph;text_offsets.push(text.length);
    const cell={text:glyph,foreground:'#ffffff',background:'#000000',width:glyph==='中'?2:1,style:0};
    if(cell.width===1)return [cell];
    text_offsets.push(text.length);
    return [cell,{...cell,text:' ',width:0}];
   });
   if(!wrapped)text+='\n';
   return {source:{row:String(row),column},text_offsets,paint:packedRow({wrapped,cells})};
  });
  return JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'19',cols:8,offset,total_rows:100,rows,text:text.slice(0,-1)});
 }
 const first=refresh.handlers.click();
 requests[0].resolve(projection([[20,0,['A','中','B'],true],[20,4,['C']],[21,0,['D']]],0));
 await first;
 output.setSelectionRange(1,5,'backward');
 assert.equal(output.value.slice(output.selectionStart,output.selectionEnd),'中BC\n');

 const pending=older.handlers.click();
 assert.deepEqual(requests[1].args.anchor,{row:'20',column:0});
 requests[1].resolve(projection([[19,0,['X']],[20,0,['A','中'],true],[20,3,['B','C']],[21,0,['D']]],3));
 await pending;
 assert.equal(output.value,'X\nA中BC\nD');
 assert.equal(output.value.slice(output.selectionStart,output.selectionEnd),'中BC\n');
 assert.equal(output.selectionDirection,'backward');

 const replaced=refresh.handlers.click();
 requests[2].resolve(projection([[34,0,['A','中'],true],[34,3,['B','C']],[35,0,['D']]],3));
 await replaced;
 assert.equal(output.value,'A中BC\nD');
 assert.deepEqual([output.selectionStart,output.selectionEnd],[0,0]);
});


test('unselected same-page history scroll copies retained rows and falls back across paint boundaries',async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},
  selectionStart:0,selectionEnd:0,
  setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  addEventListener(name,handle){this.handlers[name]=handle;}});
 const owner={session:'history-scroll',epoch:1,generation:1},requests=[];
 const output=element(),refresh=element(),viewport={...element(),scrollTop:0,clientHeight:96};
 const copies=[],glyphs=[],clears=[];
 const context={setTransform(){},save(){},beginPath(){},rect(){},clip(){},restore(){},fillRect(){},
  clearRect(...args){clears.push(args);},fillText(text){glyphs.push(text);},
  drawImage(...args){copies.push(args);}};
 const canvas={...element(),getContext:()=>context};
 installHistory({older:element(),newer:element(),refresh,output,label:element(),getOwner:()=>owner,
  visual:{viewport,spacer:element(),canvas},enableProjection:()=>true,
  invoke:(_,args)=>new Promise(resolve=>requests.push({args,resolve}))});
 let text='';
 const rows=Array.from({length:40},(_,index)=>{
  const start=text.length,label=String.fromCharCode(65+index%26);
  const wide=index%2?'界':'海',cluster=index%2?'e\u0301':'o\u0301';
  text+=label+wide+cluster+(index===39?'':'\n');
  const paint=packedRow({wrapped:false,cells:[
   {text:label,width:1,style:0,foreground:'#123456',background:'#102030',hyperlink_id:22},
   {text:wide,width:2,style:0,foreground:'#abcdef',background:'#102030'},
   {text:' ',width:0,style:0,foreground:'#abcdef',background:'#102030'},
   {text:cluster,width:1,style:0,foreground:'#abcdef',background:'#102030'},
  ]});
  return {source:{row:String(index+1),column:0},text_offsets:[start,start+1,start+2,start+2,start+4],paint};
 });
 const projection=JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'19',cols:4,
  offset:0,total_rows:40,rows,text,hyperlinks:[{id:22,target:'https://example.test/history'}]});
 const loaded=refresh.handlers.click();requests[0].resolve(projection);await loaded;
 assert.equal(output.value,text);
 const scroll=row=>{copies.length=glyphs.length=clears.length=0;viewport.scrollTop=row*24;viewport.handlers.scroll();};
 scroll(8); // Stable overscan height, outside the top edge.
 scroll(9);
 assert.equal(copies.length,1);
 assert.equal(glyphs.length,3,'only one revealed row paints its three complete glyphs');
 assert.deepEqual(copies[0].slice(1),[0,24,48,240,0,0,48,240]);
 scroll(8);
 assert.equal(copies.length,1);
 assert.equal(glyphs.length,3,'reverse scroll also paints only the revealed row');
 scroll(8);assert.equal(copies.length,0);assert.equal(glyphs.length,0);
 output.setSelectionRange(0,3);output.handlers.select();
 scroll(9);assert.equal(copies.length,0,'active source selection disables copying even outside tile');
 output.setSelectionRange(0,0);output.handlers.select();
 scroll(10);assert.equal(copies.length,1,'collapsed selection re-enables later clean scrolls');
 scroll(30);assert.equal(copies.length,0,'nonoverlapping windows repaint');
 viewport.clientHeight=120;scroll(29);assert.equal(copies.length,0,'resized tiles repaint');
 const again=refresh.handlers.click();requests[1].resolve(projection);await again;
 scroll(8);assert.equal(copies.length,0,'a new immutable page cannot copy an old tile');
});

test('owned history selection overlay retains base pixels and exact wide text across lifecycle changes',async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},children:[],selectionStart:0,selectionEnd:0,
  setSelectionRange(start,end,direction='forward'){Object.assign(this,{selectionStart:start,selectionEnd:end,selectionDirection:direction});},
  addEventListener(name,handle){this.handlers[name]=handle;},replaceChildren(...children){this.children=children;}});
 const fontEvents=new Map(),document={documentElement:{lang:'en',dir:'ltr'},defaultView:{getComputedStyle:()=>({direction:'ltr'})},fonts:{status:'loaded',addEventListener(name,fn){fontEvents.set(name,fn);}},
  createElement:tag=>tag==='canvas'?{getContext:()=>({createImageData:(width,height)=>({data:new Uint8ClampedArray(width*height*4)}),putImageData(){}})}:element()};
 let mutations=0,boxes=0,styleWrites=0,dataWrites=0,leftOffset=0,owner={session:'overlay-history',epoch:1,generation:1};
 const output=element(),refresh=element(),viewport={...element(),scrollTop:0,clientHeight:96};
 const context={globalAlpha:1,globalCompositeOperation:'source-over',direction:'ltr',textAlign:'start',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
  setTransform(){mutations++;},clearRect(){mutations++;},fillRect(){mutations++;},fillText(){mutations++;},drawImage(){mutations++;},save(){},restore(){},beginPath(){},rect(){},clip(){}};
 const canvas={...element(),ownerDocument:document,getContext:()=>context,getBoundingClientRect(){boxes++;return {left:leftOffset,top:(Number.parseFloat(this.style.top)||0)-viewport.scrollTop,width:Number.parseFloat(this.style.width)||this.width||300,height:Number.parseFloat(this.style.height)||this.height||150};}},overlay={...element(),ownerDocument:document};
 canvas.style=new Proxy(canvas.style,{set(target,key,value){styleWrites++;target[key]=value;return true;}});
 canvas.dataset=new Proxy(canvas.dataset,{set(target,key,value){dataWrites++;target[key]=value;return true;}});
 let text='';const rows=Array.from({length:40},(_,index)=>{
  const start=text.length,label=String.fromCharCode(65+index%26);text+=label+'界e\u0301'+(index===39?'':'\n');
  return {source:{row:String(index+1),column:0},text_offsets:[start,start+1,start+2,start+2,start+4],paint:packedRow({wrapped:false,cells:[
   {text:label,width:1,style:0,foreground:'#123456',background:'#102030',hyperlink_id:22},
   {text:'界',width:2,style:0,foreground:'#abcdef',background:'#102030'},
   {text:' ',width:0,style:0,foreground:'#abcdef',background:'#102030'},
   {text:'e\u0301',width:1,style:0,foreground:'#abcdef',background:'#102030'},
  ],...(index===2?{image_slices:[{id:'1',column:0,slice:0}]}:{})})};
 });
 let projection=JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'19',cols:4,offset:0,total_rows:40,rows,text,
  hyperlinks:[{id:22,target:'https://example.test/history'}],images:[{id:'1',width:1,height:1,columns:1,rows:1,rgba:'/wAA/w=='}]});
 let resize,ui;const addEventListener=globalThis.addEventListener;
 globalThis.addEventListener=(name,handler)=>{if(name==='resize')resize=handler;};
 try{ui=installHistory({older:element(),newer:element(),refresh,output,label:element(),getOwner:()=>owner,
  visual:{viewport,spacer:element(),canvas,overlay},enableProjection:()=>true,invoke:async()=>projection});}
 finally{if(addEventListener===undefined)delete globalThis.addEventListener;else globalThis.addEventListener=addEventListener;}
 const originalScale=globalThis.devicePixelRatio;globalThis.devicePixelRatio=1;
 try{
  await refresh.handlers.click();assert.ok(mutations>0);
  const resetWork=()=>{boxes=mutations=styleWrites=dataWrites=0;};
  resetWork();for(let i=0;i<40;i++){viewport.scrollTop=i/2;viewport.handlers.scroll();}
  assert.deepEqual([boxes,mutations,styleWrites,dataWrites],[0,0,0,0],'empty selection scroll within one row does no geometry or canvas work');
  viewport.scrollTop=0;viewport.handlers.scroll();
  resetWork();resize({type:'resize'});assert.ok(boxes>0,'resize event always rechecks geometry even inside the same tile');
  context.direction='rtl';resetWork();viewport.handlers.scroll();assert.ok(boxes>0&&mutations>0,'direction change still refreshes text');
  context.direction='ltr';resetWork();viewport.handlers.scroll();assert.ok(boxes>0&&mutations>0);
  document.documentElement.lang='fr';resetWork();viewport.handlers.scroll();assert.ok(boxes>0&&mutations>0,'language change is not skipped');
  document.documentElement.lang='en';viewport.handlers.scroll();
  context.filter='blur(1px)';resetWork();viewport.handlers.scroll();assert.equal(boxes,0);assert.equal(context.filter,'blur(1px)','no-op scroll preserves context state');

  const select=(start,end,direction)=>{mutations=0;output.setSelectionRange(start,end,direction);output.handlers.select();};
  select(1,2);assert.ok(mutations>0);assert.equal(overlay.hidden,true,'real selection rechecks deferred context eligibility');
  context.filter='none';select(0,0);resetWork();

  select(1,2);assert.equal(mutations,0);assert.deepEqual(overlay.children[0].style,{left:'12px',top:'0px',width:'24px',height:'24px'});
  boxes=0;viewport.scrollTop=1;viewport.handlers.scroll();assert.ok(boxes>0,'active selection still checks physical alignment');viewport.scrollTop=0;viewport.handlers.scroll();
  select(1,4);assert.equal(mutations,0);assert.equal(overlay.children[0].style.width,'36px');
  context.direction='inherit';select(1,5);assert.ok(mutations>0);
  select(1,4);assert.equal(mutations,0,'effective LTR inherited context also uses the overlay');
  select(1,9,'backward');assert.equal(mutations,0);assert.equal(output.value.slice(1,9),'界e\u0301\nB界e\u0301');assert.equal(output.selectionDirection,'backward');
  assert.equal(overlay.children.length,2);assert.equal(overlay.style.top,canvas.style.top);
  select(0,0);assert.equal(mutations,0);assert.equal(overlay.children.length,0);assert.equal(overlay.hidden,true);
  mutations=0;viewport.scrollTop=9*24;viewport.handlers.scroll();assert.ok(mutations>0);assert.equal(canvas.dataset.firstRow,'6');
  select(31,34);assert.equal(mutations,0);assert.equal(overlay.style.top,'144px');assert.equal(overlay.children[0].style.top,'0px');
  mutations=0;viewport.clientHeight=120;viewport.handlers.scroll();assert.ok(mutations>0);assert.equal(overlay.style.height,canvas.height+'px');
  globalThis.devicePixelRatio=2;mutations=0;viewport.handlers.scroll();assert.ok(mutations>0);assert.equal(overlay.hidden,true);
  select(31,35);assert.ok(mutations>0,'unsupported DPR retains baked selection rendering');
  globalThis.devicePixelRatio=1;mutations=0;viewport.handlers.scroll();assert.ok(mutations>0);assert.equal(overlay.hidden,false);
  select(31,34);assert.equal(mutations,0);
  leftOffset=.5;select(31,35);assert.ok(mutations>0);assert.equal(overlay.hidden,true,'fractional physical origin keeps baked highlight');
  leftOffset=0;select(31,34);assert.ok(mutations>0);assert.equal(overlay.hidden,false);
  select(31,35);assert.equal(mutations,0);
  document.documentElement.lang='ja';select(31,35);assert.ok(mutations>0,'language change refreshes base pixels');
  select(31,34);assert.equal(mutations,0);
  mutations=0;fontEvents.get('loadingdone')();await tick();assert.ok(mutations>0,'font completion refreshes base after glyph cache listeners');
  select(31,35);assert.equal(mutations,0);
  ui.reset();assert.equal(overlay.hidden,true);assert.equal(overlay.children.length,0);assert.equal(viewport.hidden,true);
  owner={...owner,epoch:2};const replaced=JSON.parse(projection);replaced.owner=owner;projection=JSON.stringify(replaced);
  resetWork();await refresh.handlers.click();assert.ok(boxes>0&&mutations>0,'new owner paints its own archive');
  resetWork();viewport.scrollTop=1;viewport.handlers.scroll();assert.equal(boxes,0,'new owner has an independent valid empty-selection tile');

 }finally{if(originalScale===undefined)delete globalThis.devicePixelRatio;else globalThis.devicePixelRatio=originalScale;}
});

test('parked history revalidates the source in the returning shell generation',async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},
  setSelectionRange(start,end,direction='none'){Object.assign(this,{selectionStart:start,selectionEnd:end,selectionDirection:direction});},
  addEventListener(name,handle){this.handlers[name]=handle;}});
 const viewport={...element(),scrollTop:0,clientHeight:100},output=element(),label=element(),refresh=element();
 const context={setTransform(){},clearRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},fillRect(){}};
 const requests=[];
 let owner={session:'A',epoch:1,generation:1};
 const ui=installHistory({older:element(),newer:element(),refresh,output,label,getOwner:()=>owner,
  visual:{viewport,spacer:element(),canvas:{...element(),getContext:()=>context}},enableProjection:()=>true,
  invoke:(_,args)=>new Promise((resolve,reject)=>requests.push({args,resolve,reject}))});
 const projection=()=>JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'20',cols:1,offset:0,total_rows:1,text:'Z',
  rows:[{source:{row:'10',column:0},text_offsets:[0,1],paint:packedRow({wrapped:false,cells:[
   {text:'Z',foreground:'#ffffff',background:'#000000',width:1,style:0}]})}]});
 const initial=refresh.handlers.click();
 requests[0].resolve(projection());
 await initial;
 output.setSelectionRange(0,1,'backward');
 ui.park();
 assert.equal(output.value,'');
 assert.equal(viewport.hidden,true);
 owner={session:'B',epoch:2,generation:1};
 assert.equal(ui.restoreParked(),undefined);
 assert.equal(requests.length,1);

 owner={session:'A',epoch:1,generation:2};
 const superseded=ui.restoreParked();
 assert.deepEqual(requests[1].args.anchor,{row:'10',column:0});
 assert.equal(output.value,'');
 ui.park();
 const oldReply=projection();
 owner={session:'A',epoch:1,generation:3};
 const current=ui.restoreParked();
 assert.equal(requests[2].args.owner.generation,3);
 requests[1].resolve(oldReply);
 await superseded;
 assert.equal(output.value,'');
 requests[2].resolve(projection());
 await current;
 assert.equal(output.value,'Z');
 assert.deepEqual([output.selectionStart,output.selectionEnd,output.selectionDirection],[0,1,'backward']);

 ui.park();
 owner={session:'A',epoch:1,generation:4};
 const stale=ui.restoreParked();
 requests[3].reject(Error('History source expired. Refresh to view retained rows.'));
 await stale;
 assert.equal(output.value,'');
 assert.equal(viewport.hidden,true);
 assert.match(label.textContent,/History source expired/);
});

test('pattern search options select original text and changing an option cancels an in-flight response',async()=>{
 const h=searchSetup();
 h.controls.matchCase.checked=false;
 h.controls.regex.checked=true;
 const pending=h.find('n.{1,4}');
 assert.equal(h.requests[0].args.search.match_case,false);
 assert.equal(h.requests[0].args.search.regex,true);
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'🐍 NEEDLE'),start:3,end:9});
 await pending;
 assert.deepEqual(h.output.selection,[3,9]);
 const stale=h.controls.older.handlers.click();
 h.controls.regex.checked=false;
 h.controls.regex.handlers.change();
 h.requests[1].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'stale'),start:0,end:5});
 await stale;
 assert.equal(h.output.value,'🐍 NEEDLE');
 assert.equal(h.controls.older.disabled,true);
});


test('search navigates newer matches and retains selection/count after reaching the oldest match',async()=>{
 const h=searchSetup();
 const first=h.find('needle');
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'needle newest'),start:0,end:6,position:1,found:1,complete:false});await first;
 assert.equal(h.controls.newer.disabled,true);
 const older=h.controls.older.handlers.click();
 h.requests[1].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'needle older'),start:0,end:6,position:2,found:2,complete:false});await older;
 assert.equal(h.controls.newer.disabled,false);
 const end=h.controls.older.handlers.click();
 h.requests[2].resolve({kind:'end',id:1,epoch:1,found:2,complete:true});await end;
 assert.equal(h.controls.older.disabled,true);
 assert.deepEqual(h.output.selection,[0,6]);
 const newer=h.controls.newer.handlers.click();
 assert.equal(h.requests[3].args.search.direction,'newer');
 h.requests[3].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'needle newest'),start:0,end:6,position:1,found:2,complete:true});await newer;
 assert.match(h.controls.status.textContent,/Match 1 of 2\./);
 assert.equal(h.output.value,'needle newest');
});

test('Enter and Shift+F3 step existing search and a closed panel cannot navigate',async()=>{
 const h=searchSetup();
 let prevented=0;
 const key=(name,shiftKey=false)=>({key:name,shiftKey,preventDefault(){prevented++;}});
 const first=h.controls.form.handlers.keydown(key('Enter'));
 // The first attempt uses the empty query currently shown in the search field.
 await first;
 assert.equal(h.requests.length,0);
 h.controls.query.value='needle';
 const start=h.controls.form.handlers.keydown(key('Enter'));
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'needle'),start:0,end:6,position:1,found:1});await start;
 const next=h.output.handlers.keydown(key('Enter'));
 assert.equal(h.requests[1].args.search.restart,false);
 h.requests[1].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'needle old'),start:0,end:6,position:2,found:2});await next;
 await h.controls.form.handlers.keydown({...key('Enter'),target:{closest:()=>h.controls.newer}});
 assert.equal(h.requests.length,2,'focused button retains its native Enter activation');
 const previous=h.output.handlers.keydown(key('F3',true));
 assert.equal(h.requests[2].args.search.direction,'newer');
 h.requests[2].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'needle'),start:0,end:6,position:1,found:2});await previous;
 h.controls.form.closest=()=>({open:false});
 await h.output.handlers.keydown(key('F3'));
 assert.equal(h.requests.length,3);
 assert.equal(prevented,4);
});
