import test from 'node:test';import assert from 'node:assert/strict';
import {acceptHistory,installHistory} from '../web/history.js';
import {CHANNEL_RENDITION_VERSION} from '../web/frames-v4.js';
import {CELL_HEIGHT,CELL_WIDTH,configureTerminalFont} from '../web/frames.js';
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
  setSelectionRange(start,end){this.selection=[start,end];this.selectionStart=start;this.selectionEnd=end;},addEventListener(n,f){this.handlers[n]=f;}});
 let owner={session:'owner',epoch:1,generation:1};
 const requests=[];
 const controls={matchCase:{...element(),checked:true},regex:{...element(),checked:false},wholeWord:{...element(),checked:false},
  form:element(),query:element(),find:element(),older:element(),newer:element(),
  oldest:element(),newest:element(),cancel:element(),status:element(),useSelection:element(),enabled:()=>true};
 const output=element(), older=element();
 const document={activeElement:controls.query,body:element(),hasFocus:()=>true};
 controls.query.focus=()=>{document.activeElement=controls.query;};
 controls.query.select=()=>controls.query.setSelectionRange(0,controls.query.value.length);
 const panel={open:true,classList:{contains:name=>name==='history-in-place'}};
 controls.form.closest=()=>panel;
 output.ownerDocument=document;
 output.focus=options=>{
  output.focusCount=(output.focusCount??0)+1;
  output.focusOptions=options;
  document.activeElement=output;
 };
 const history=installHistory({output,label:element(),older,newer:element(),refresh:element(),searchControls:controls,
  getOwner:()=>owner,invoke:(name,args)=>new Promise((resolve,reject)=>requests.push({name,args,resolve,reject}))});
 return {controls,document,output,requests,dismiss:history.dismiss,olderPage:()=>older.handlers.click(),
  words:enabled=>{controls.wholeWordEnabled=()=>enabled;history.updateSearchControls();},
  switchTo:session=>{owner={...owner,session};history.updateSearchControls();},
  forget:()=>history.forget(owner),
  rotate:()=>{owner={...owner,generation:owner.generation+1};history.updateSearchControls();},
  find:query=>{controls.query.value=query;return controls.form.handlers.submit({preventDefault(){}});}};
}
test('Ctrl+F keeps the matched pattern, then turns a manual selection into an editable literal',async()=>{
 const h=searchSetup(),{output,controls:c,requests}=h;
 const focus=(currentTarget,extra={})=>currentTarget.handlers.keydown({
  ctrlKey:true,key:'f',currentTarget,preventDefault(){this.defaultPrevented=true;},...extra});
 c.regex.checked=true;c.matchCase.checked=false;c.wholeWord.checked=true;
 const text='Error 42: [a+b]🐍',pattern='error [0-9]+';
 const first=h.find(pattern);
 requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,text),start:0,end:8});
 await first;
 assert.equal(c.useSelection.disabled,false);
 await focus(output);
 assert.equal(h.document.activeElement,c.query);
 assert.deepEqual(c.query.selection,[0,pattern.length]);
 assert.equal(c.query.value,pattern);
 assert.equal(c.regex.checked,true);
 assert.equal(c.wholeWord.checked,true);
 assert.equal(c.older.disabled,false,'returning to the match keeps the cursor');

 output.focus();
 output.setSelectionRange(10,text.length);
 for(const extra of [{shiftKey:true},{altKey:true},{isComposing:true},{keyCode:229},{defaultPrevented:true}]){
  await focus(output,{...extra,preventDefault(){assert.fail('reserved key consumed');}});
 }
 assert.equal(h.document.activeElement,output);
 await focus(output,{repeat:true});
 await focus(c.form);
 assert.equal(c.query.value,pattern);
 output.focus();
 await focus(output);
 assert.equal(h.document.activeElement,c.query);
 assert.equal(c.query.value,'[a+b]🐍');
 assert.deepEqual(c.query.selection,[0,c.query.value.length]);
 assert.equal(c.regex.checked,false);
 assert.equal(c.wholeWord.checked,false);
 assert.equal(c.matchCase.checked,false);
 assert.equal(c.older.disabled,true);
 assert.equal(output.value,text);
 assert.equal(requests.length,1,'no automatic search');
 const run=c.form.handlers.keydown({key:'Enter',target:c.query,preventDefault(){}});
 assert.deepEqual(requests[1].args.search,{id:2,restart:true,query:'[a+b]🐍',regex:false,match_case:false});
 requests[1].resolve({kind:'end',id:2,epoch:1});await run;
});

test('Use selection preserves the draft on invalid text and accepts exactly 128 UTF-8 bytes',async()=>{
 const h=searchSetup(),{output,controls:c}=h;
 c.query.value='draft';c.regex.checked=true;
 const choose=async text=>{
  output.value=text;
  output.setSelectionRange(0,text.length);
  output.handlers.select();
  await c.useSelection.handlers.click();
 };
 assert.equal(c.useSelection.disabled,true);
 for(const text of ['a\nb','\t','\udc00','🐍'.repeat(32)+'1']){
  await choose(text);
  assert.match(c.status.textContent,/single line.*128 UTF-8 bytes/);
  assert.equal(c.query.value,'draft');
  assert.equal(c.regex.checked,true);
 }
 await choose('🐍'.repeat(32));
 assert.equal(c.query.value,output.value);
 assert.equal(c.regex.checked,false);
 assert.match(c.status.textContent,/Press Enter/);
 output.setSelectionRange(0,0);
 output.handlers.selectionchange();
 assert.equal(c.useSelection.disabled,true);
 assert.equal(h.requests.length,0);
});

test('Use selection cannot import a previous pane’s snapshot while its replacement is loading',async()=>{
 const h=searchSetup(),{output,controls:c}=h;
 const first=h.find('log');
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'log: pane A'),start:0,end:3});
 await first;
 output.setSelectionRange(5,11);
 h.switchTo('other');
 assert.equal(c.useSelection.disabled,true);
 await c.useSelection.handlers.click();
 await output.handlers.keydown({ctrlKey:true,key:'f',currentTarget:output,preventDefault(){}});
 assert.equal(c.query.value,'');
 assert.equal(h.requests.length,1);
});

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
test('regex and folded history matches cannot select half an emoji or replace the preceding page',async()=>{
 assert.throws(()=>acceptHistory(page(1,'\ud800'),1),/invalid history snapshot/);
 const h=searchSetup();
 await h.find('\udc00');
 assert.equal(h.requests.length,0);
 const valid=h.find('😀');
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'中😀'),start:1,end:3});
 await valid;
 for(const [regex,start,end] of [[false,1,2],[true,0,1]]){
  h.controls.regex.checked=regex;
  h.controls.matchCase.checked=regex;
  const invalid=h.find(regex?'.':'😀'),request=h.requests.at(-1);
  request.resolve({kind:'match',id:request.args.search.id,epoch:1,snapshot:page(1,'😀中'),start,end});
  await invalid;
  assert.match(h.controls.status.textContent,/invalid history search range/);
  assert.equal(h.output.value,'中😀');
  assert.deepEqual(h.output.selection,[1,3]);
 }
});

test('a match selects text without stealing focus after the reader changes controls',async()=>{
 const h=searchSetup(), pending=h.find('needle');
 const otherField={};h.document.activeElement=otherField;
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'needle'),start:0,end:6});
 await pending;
 assert.deepEqual(h.output.selection,[0,6]);
 assert.equal(h.document.activeElement,otherField);
 assert.equal(h.controls.older.disabled,false);
});

test('matching history still focuses the output after its busy navigation button blurs',async()=>{
 const h=searchSetup(), first=h.find('needle');
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'needle'),start:0,end:6});
 await first;
 h.document.activeElement=h.controls.older;
 const older=h.controls.older.handlers.click();
 assert.equal(h.controls.older.disabled,true);
 h.document.activeElement=h.document.body;
 h.requests[1].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'old needle'),start:4,end:10});
 await older;
 assert.deepEqual(h.output.selection,[4,10]);
 assert.equal(h.document.activeElement,h.output);
 assert.deepEqual(h.output.focusOptions,{preventScroll:true});
});

test('a matched history window supplies the next ordinary page offset',async()=>{
 const h=searchSetup(), pending=h.find('中');
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:{...page(1,'这里 中',10,200),row_count:4},start:3,end:4});
 await pending;
 const older=h.olderPage();assert.equal(h.requests[1].name,'history_shell');assert.equal(h.requests[1].args.offset,14);
 h.requests[1].resolve({...page(1,'older',14,200),row_count:4});await older;
 assert.equal(h.output.value,'older');
});

test('Find reveals the projected width of a wide match in a narrow history viewport',async()=>{
 const element=()=>({value:'',textContent:'',style:{},dataset:{},handlers:{},selectionStart:0,selectionEnd:0,focus(){},
  setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  addEventListener(name,action){this.handlers[name]=action;}});
 const output=element(),refresh=element(),viewport={...element(),scrollLeft:0,scrollTop:0,clientWidth:48,clientHeight:96};
 const controls={form:element(),query:element(),find:element(),older:element(),newer:element(),
  cancel:element(),status:element(),enabled:()=>true};
 const context={setTransform(){},clearRect(){},fillRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){}};
 const owner={session:'wide-history',epoch:1,generation:1};
 const cell=(text,width)=>({text,width,foreground:'#ffffff',background:'#000000',style:0});
 const prefix=Array.from({length:4},()=>[cell('界',2),cell(' ',0)]).flat();
 const text='界界界界🐍e\u0301.',revision='9';
 const projection=JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision,cols:12,offset:0,total_rows:1,text,
  rows:[{source:{row:'42',column:0},text_offsets:[0,1,1,2,2,3,3,4,4,6,6,8,9],
   paint:packedRow({wrapped:false,cells:[...prefix,cell('🐍',2),cell(' ',0),cell('e\u0301',1),cell('.',1)]})}]});
 installHistory({older:element(),newer:element(),refresh,output,label:element(),getOwner:()=>owner,
  visual:{viewport,spacer:element(),canvas:{...element(),getContext:()=>context}},
  searchControls:controls,enableProjection:()=>true,invoke:async(name,args)=>name==='history_shell'?projection:{
   kind:'match',id:args.search.id,epoch:1,start:4,end:8,
   snapshot:{epoch:1,revision,text,offset:0,total_rows:1,row_count:1},projection,
  }});
 controls.query.value='🐍e\u0301';
 const find=()=>controls.form.handlers.submit({preventDefault(){}});
 await find();
 assert.equal(output.value.slice(output.selectionStart,output.selectionEnd),controls.query.value);
 assert.equal(viewport.scrollLeft,84);

 viewport.scrollLeft=90;
 await find();
 assert.equal(viewport.scrollLeft,90,'a visible match keeps the current horizontal position');

 viewport.clientWidth=24;
 await find();
 assert.equal(viewport.scrollLeft,96,'an oversized match starts at the complete wide cell');

 viewport.scrollLeft=0;
 await refresh.handlers.click();
 assert.equal(viewport.scrollLeft,0,'ordinary refresh keeps a reader’s horizontal position');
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
 const selection=installHistory({older:element(),newer:element(),refresh:element(),output,label:element(),getOwner:()=>owner,
  visual:{viewport:{...element(),scrollTop:0,clientHeight:96},spacer:element(),canvas:{...element(),getContext:()=>context}},
  searchControls:controls,enableProjection:()=>true,copyControls:{button,status,verify:()=>true,write:text=>writes.push(text)},
  invoke:(name,args)=>new Promise((resolve,reject)=>requests.push({name,args,resolve,reject}))});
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
 controls.query.value='[';
 const invalid=controls.form.handlers.submit({preventDefault(){}});
 requests[3].reject(Error('Invalid history search pattern.'));await invalid;
 const preserved=button.handlers.click();
 assert.deepEqual(requests[4].args.selection,{search_id:1,position:1,revision,start:0,end:2,expected:text});
 requests[4].resolve({owner,text});await preserved;
 assert.deepEqual(writes,[text,text]);
 const frozen=selection.selectionText();
 assert.deepEqual(requests[5].args.selection,{search_id:1,position:1,revision,start:0,end:2,expected:text});
 requests[5].resolve({owner,text});assert.equal(await frozen,text);
 const edited=selection.selectionText();
 output.setSelectionRange(1,2);
 requests[6].resolve({owner,text});
 await assert.rejects(edited,/selection changed/);
 output.setSelectionRange(0,2);
 const expired=button.handlers.click();const previous=owner;owner={...owner,generation:4};
 requests[7].resolve({owner:previous,text});await expired;
 assert.deepEqual(writes,[text,text]);
});

test('SSH copy verifies the visible archived selection after a different Find has no matches',async()=>{
 const element=()=>({value:'',textContent:'',style:{},dataset:{},handlers:{},selectionStart:0,selectionEnd:0,focus(){},
  setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  addEventListener(name,action){this.handlers[name]=action;}});
 const output=element(),button=element(),status=element(),requests=[],writes=[];
 const controls={form:element(),query:element(),find:element(),older:element(),newer:element(),
  cancel:element(),status:element(),enabled:()=>true};
 const owner={session:'remote',epoch:1,generation:3},anchor={row:'42',column:0},revision='9',text='界x';
 let nativeSearchId;
 const cell=(text,width)=>({text,width,foreground:'#ffffff',background:'#000000',style:0});
 const snapshot={epoch:1,revision,text,offset:0,total_rows:1,row_count:1};
 const projection=JSON.stringify({...snapshot,owner,version:CHANNEL_RENDITION_VERSION,cols:3,
  rows:[{source:anchor,text_offsets:[0,1,1,2],paint:packedRow({wrapped:false,cells:[cell('界',2),cell(' ',0),cell('x',1)]})}]});
 const context={setTransform(){},clearRect(){},fillRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){}};
 installHistory({older:element(),newer:element(),refresh:element(),output,label:element(),getOwner:()=>owner,
  visual:{viewport:{...element(),scrollTop:0,clientHeight:96},spacer:element(),canvas:{...element(),getContext:()=>context}},
  searchControls:controls,enableProjection:()=>true,copyControls:{button,status,verify:()=>true,write:text=>writes.push(text)},
  invoke:async(name,args)=>{
   requests.push({name,args});
   if(name==='copy_projected_history'){
    if(args.selection.search_id!==undefined&&args.selection.search_id!==nativeSearchId)
     throw Error('History search selection changed. Start a new search.');
    return {owner,text};
   }
   nativeSearchId=args.search.id;
   return args.search.restart&&args.search.id===1?
    {kind:'match',id:1,epoch:1,start:0,end:2,position:1,found:1,snapshot,projection}:
    {kind:'end',id:args.search.id,epoch:1,found:Number(args.search.id===1),complete:true};
  }});
 const find=()=>controls.form.handlers.submit({preventDefault(){}});
 controls.query.value=text;
 await find();
 await controls.older.handlers.click();
 await button.handlers.click();
 assert.equal(requests.at(-1).args.selection.search_id,1,'no older match keeps the current search receipt');
 controls.query.value='absent';
 controls.query.handlers.input();
 await button.handlers.click();
 assert.equal(requests.at(-1).args.selection.search_id,1,'editing the query leaves the native receipt valid');

 await find();
 assert.equal(controls.status.textContent,'No matches in retained history.');
 assert.equal(output.value.slice(output.selectionStart,output.selectionEnd),text);
 await button.handlers.click();
 assert.deepEqual(requests.at(-1).args.selection,{
  anchor,columns:3,raw_rows:true,row_count:1,start_row:0,start_col:0,end_row:0,end_col:3,expected:text,
 });
 assert.deepEqual(writes,[text,text,text]);
 assert.equal(status.textContent,'Selection copied.');
});

test('archive copy resolves duplicate cell offsets, wrapped rows and partial combining marks',async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},selectionStart:0,selectionEnd:0,
  setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  addEventListener(name,fn){this.handlers[name]=fn;}});
 const output=element(),refresh=element(),owner={session:'remote-copy',epoch:1,generation:1};
 const cell=(text,width=1)=>({text,width,foreground:'#ffffff',background:'#000000',style:0});
 const blank=cell(' '),anchor={row:'17',column:0},text='界e\u0301x\n\n末';
 const row=(id,wrapped,text_offsets,cells)=>({source:{row:String(id),column:0},text_offsets,paint:packedRow({wrapped,cells})});
 const projection=JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'3',cols:5,offset:0,total_rows:4,text,rows:[
  row(17,true,[0,0,1,1,3,3],[blank,cell('界',2),cell(' ',0),cell('e\u0301'),blank]),
  row(18,false,[3,3,4,4],[blank,cell('x'),blank]),
  row(19,false,[5],[]),
  row(20,false,[6,7,7],[cell('末',2),cell(' ',0)]),
 ]});
 const context={setTransform(){},clearRect(){},fillRect(){},save(){},restore(){},beginPath(){},rect(){},clip(){},fillText(){}};
 let request;
 const ui=installHistory({older:element(),newer:element(),refresh,output,label:element(),getOwner:()=>owner,
  visual:{viewport:{...element(),scrollTop:0,clientHeight:96},spacer:element(),canvas:{...element(),getContext:()=>context}},
  enableProjection:()=>true,copyControls:{button:element(),status:element(),verify:()=>true},
  invoke:async(name,args)=>{
   if(name==='history_shell')return projection;
   request=args.selection;
   return {owner,text:request.expected};
  }});
 await refresh.handlers.click();
 assert.equal(output.value,text);
 for(const [start,end,start_row,start_col,end_row,end_col,expected] of [
  [0,1,0,1,0,2,'界'],[1,2,0,3,0,4,'e\u0301'],[2,4,0,3,1,2,'e\u0301x'],
  [3,4,1,1,1,2,'x'],[4,6,1,3,3,0,'\n\n'],[5,7,2,0,3,1,'\n末'],
 ]){
  output.setSelectionRange(start,end);
  assert.equal(await ui.selectionText(),text.slice(start,end));
  assert.deepEqual(request,{anchor,columns:5,start_row,start_col,end_row,end_col,expected});
 }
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


test('archive drags scroll both overflowing axes and retire the frame when selection ends',async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},selectionStart:0,selectionEnd:0,
  focus(){},setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  addEventListener(name,handle){this.handlers[name]=handle;}});
 let animation=0;
 const queued=new Map(), owner={session:'archive-drag',epoch:1,generation:1};
 const viewport={...element(),scrollTop:0,scrollLeft:0,clientTop:1,clientLeft:1,
  clientWidth:48,clientHeight:48,scrollWidth:96,scrollHeight:288,
  getBoundingClientRect:()=>({left:100,top:50}),ownerDocument:{defaultView:{
   requestAnimationFrame(callback){queued.set(++animation,callback);return animation;},
   cancelAnimationFrame(frame){queued.delete(frame);},
  }}};
 const context={setTransform(){},save(){},beginPath(){},rect(){},clip(){},restore(){},fillRect(){},clearRect(){},fillText(){}};
 const canvas={...element(),getContext:()=>context,
  getBoundingClientRect(){return {left:101-viewport.scrollLeft,
   top:51+Number.parseFloat(this.style.top)-viewport.scrollTop,
   width:Number.parseFloat(this.style.width),height:Number.parseFloat(this.style.height)};}};
 const output=element(),refresh=element();
 const text=Array.from({length:12},()=> '01234567').join('\n');
 const paint=packedRow({wrapped:false,cells:Array.from('01234567',text=>({
  text,width:1,foreground:'#ffffff',background:'#000000',style:0,
 }))});
 const projection=JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,cols:8,revision:'1',offset:0,total_rows:12,text,
  rows:Array.from({length:12},(_,index)=>({source:{row:String(index+1),column:0},
   text_offsets:Array.from({length:9},(_,column)=>index*9+column),paint}))});
 const ui=installHistory({older:element(),newer:element(),refresh,output,label:element(),getOwner:()=>owner,
  visual:{viewport,spacer:element(),canvas},enableProjection:()=>true,invoke:async()=>projection});
 await refresh.handlers.click();
 const pointer=(event,clientX,clientY,pointerId=1)=>canvas.handlers[event]?.({
  button:0,pointerId,clientX,clientY,preventDefault(){},
 });
 const draw=()=>{
  assert.equal(queued.size,1);
  const [id,callback]=queued.entries().next().value;
  queued.delete(id);callback();
 };
 const selected=()=>output.value.slice(output.selectionStart,output.selectionEnd);
 canvas.handlers.pointerdown({button:0,detail:2,pointerType:'mouse',pointerId:1,clientX:118,clientY:57,preventDefault(){}});
 assert.equal(selected(),'01234567','double-click selects the whole archived token');
 pointer('pointerup',118,57);
 pointer('pointerdown',107,57);
 pointer('pointermove',146,57,2);
 assert.equal(queued.size,0,'an unrelated pointer does not move the archive');
 pointer('pointermove',146,57);
 for(let frame=0;frame<6;frame++)draw();
 assert.equal(viewport.scrollLeft,48);
 assert.equal(selected(),'01234567');
 assert.equal(queued.size,0,'the horizontal limit has no pending frame');
 Object.defineProperty(viewport,'scrollLeft',{get:()=>48,set(){}});
 viewport.scrollWidth=97;
 pointer('pointermove',146,57);
 draw();
 assert.equal(queued.size,0,'a browser-clamped edge ends the loop even if the rounded dimensions disagree');
 pointer('pointermove',125,97);
 for(let frame=0;frame<10;frame++)draw();
 assert.ok(viewport.scrollTop>=100&&selected().includes('01234567\n01234567\n01234567'));
 pointer('pointerup',125,97);
 assert.equal(queued.size,0);
 const top=viewport.scrollTop,current=selected();
 pointer('pointermove',125,97);
 assert.equal(viewport.scrollTop,top);
 assert.equal(selected(),current);

 pointer('pointerdown',125,77);
 pointer('pointermove',125,97);
 assert.equal(queued.size,1);
 ui.dismiss();
 assert.equal(queued.size,0,'dismissal retires the old pointer before rehosting');
});

test('archive font changes keep the top row and left column, including a deferred viewport',async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},selectionStart:0,selectionEnd:0,
  setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  addEventListener(name,handle){this.handlers[name]=handle;}});
 const panel={...element(),open:true},refresh=element(),output=element(),spacer=element();
 const viewport={...element(),closest:()=>panel,scrollTop:0,scrollLeft:0,clientWidth:48,clientHeight:72};
 const context={setTransform(){},save(){},beginPath(){},rect(){},clip(){},restore(){},fillRect(){},clearRect(){},fillText(){}};
 const owner={session:'archive-font',epoch:1,generation:1},cols=16,rows=14;
 const line='0123456789 ABCDE';
 const paint=packedRow({wrapped:false,cells:Array.from(line,text=>({
  text,width:1,foreground:'#ffffff',background:'#000000',style:0,
 }))});
 const projection=JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,cols,revision:'1',offset:0,
  total_rows:rows,text:Array.from({length:rows},()=>line).join('\n'),
  rows:Array.from({length:rows},(_,index)=>({source:{row:String(index+1),column:0},
   text_offsets:Array.from({length:cols+1},(_,column)=>index*(cols+1)+column),paint}))});
 const ui=installHistory({older:element(),newer:element(),refresh,output,label:element(),getOwner:()=>owner,
  visual:{viewport,spacer,canvas:{...element(),getContext:()=>context}},enableProjection:()=>true,invoke:async()=>projection});
 const resize=size=>{
  const oldWidth=CELL_WIDTH,oldHeight=CELL_HEIGHT;
  configureTerminalFont(null,{font_family:'monospace',font_size:size});
  ui.refreshGeometry(oldHeight,oldWidth);
 };
 try{
  await refresh.handlers.click();
  viewport.scrollLeft=63;viewport.scrollTop=102;
  output.setSelectionRange(75,79);
  resize(24);
  assert.deepEqual([viewport.scrollLeft,viewport.scrollTop],[84,136]);
  assert.deepEqual([spacer.style.width,spacer.style.height],['256px','448px']);
  assert.equal(output.value.slice(output.selectionStart,output.selectionEnd),'789 ');

  ui.relocateViewport(()=>{panel.open=false;viewport.scrollLeft=viewport.scrollTop=0;});
  resize(21);
  resize(18);
  assert.deepEqual([viewport.scrollLeft,viewport.scrollTop],[0,0]);
  panel.open=true;panel.handlers.toggle();
  assert.deepEqual([viewport.scrollLeft,viewport.scrollTop],[63,102]);

  ui.park();
  resize(24);
  await ui.restoreParked();
  assert.deepEqual([viewport.scrollLeft,viewport.scrollTop],[84,136],
    'zooming another tab preserves the source and fractions of both cells');
  assert.equal(output.value.slice(output.selectionStart,output.selectionEnd),'789 ');

  viewport.scrollLeft=5*CELL_WIDTH-1;
  viewport.scrollTop=5*CELL_HEIGHT-1;
  ui.park();
  resize(8);
  await ui.restoreParked();
  assert.deepEqual([viewport.scrollLeft,viewport.scrollTop],[5*CELL_WIDTH-1,5*CELL_HEIGHT-1],
    'rounding must not skip the leading row or column when shrinking a large font');
 }finally{configureTerminalFont(null,{font_family:'monospace',font_size:18});}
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
 const moves=[];
 const context={globalAlpha:1,globalCompositeOperation:'source-over',direction:'ltr',textAlign:'start',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
  setTransform(){mutations++;},clearRect(){mutations++;},fillRect(){mutations++;},fillText(){mutations++;},drawImage(source,...args){mutations++;if(source===canvas)moves.push(args);},save(){},restore(){},beginPath(){},rect(){},clip(){}};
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
  const scroll=row=>{moves.length=0;viewport.scrollTop=row*24;viewport.handlers.scroll();};
  scroll(10);assert.deepEqual(moves,[[0,24,48,240,0,0,48,240]]);assert.equal(overlay.hidden,true);
  scroll(9);assert.deepEqual(moves,[[0,0,48,240,0,24,48,240]]);assert.equal(overlay.hidden,false);
  assert.deepEqual(overlay.children[0].style,{left:'12px',top:'0px',width:'36px',height:'24px'});
  assert.equal(output.value.slice(output.selectionStart,output.selectionEnd),'界e\u0301');
  output.focus=()=>{};
  canvas.handlers.pointerdown({button:0,pointerId:1,altKey:true,clientX:25,clientY:25,preventDefault(){}});
  canvas.handlers.pointerup({pointerId:1});
  scroll(10);assert.equal(moves.length,1);
  assert.deepEqual(overlay.children[0].style,{left:'12px',top:'72px',width:'24px',height:'24px'});
  assert.ok(ui.hasSelection(),'the rectangular selection remains active after scrolling');
  leftOffset=.5;scroll(9);assert.equal(moves.length,0);assert.equal(overlay.hidden,true);
  scroll(10);assert.equal(moves.length,0,'a baked rectangle cannot move with the base');
  leftOffset=0;scroll(9);assert.equal(moves.length,0,'a new overlay cannot reuse a baked highlight');
  output.handlers.pointerdown();select(31,34);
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

test('automatic history reflow keeps the visible source after a scroll during the request',async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},
  setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  addEventListener(name,handle){this.handlers[name]=handle;}});
 const owner={session:'owner',epoch:1,generation:2},requests=[];
 const viewport={...element(),scrollTop:0,clientHeight:48},refresh=element(),older=element();
 const context={setTransform(){},clearRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},fillRect(){}};
 const ui=installHistory({older,newer:element(),refresh,output:element(),label:element(),getOwner:()=>owner,
  visual:{viewport,spacer:element(),canvas:{...element(),getContext:()=>context}},enableProjection:()=>true,
  invoke:(_,args)=>new Promise(resolve=>requests.push({args,resolve}))});
 function projection(revision,sources,cols,offset){
  const labels=sources.map((_,index)=>String.fromCharCode(65+index));
  return JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision,cols,offset,total_rows:30,
   text:labels.join('\n'),rows:sources.map(([row,column],index)=>({source:{row:String(row),column},
    text_offsets:[2*index,2*index+1],paint:packedRow({wrapped:false,cells:[{
     text:labels[index],foreground:'#ffffff',background:'#000000',width:1,style:0}]})}))});
 }
 const first=refresh.handlers.click();
 requests[0].resolve(projection('1',[[20,0],[21,0],[21,4],[22,0],[22,4],[23,0]],4,0));
 await first;
 viewport.scrollTop=2*24+5;
 const resize=ui.refreshProjection();
 assert.deepEqual(requests[1].args.anchor,{row:'21',column:4});
 assert.equal(requests[1].args.shift,-2);
 viewport.scrollTop=4*24+7;
 const reflowed=projection('2',[[19,0],[20,0],[21,0],[21,6],[22,0],[22,2],[22,8],[23,0]],6,2);
 requests[1].resolve(reflowed);await resize;
 assert.equal(viewport.scrollTop,5*24+7,'the latest viewport follows the new row containing the old source');

 ui.park();
 const returning=ui.restoreParked();
 assert.deepEqual(requests[2].args.anchor,{row:'22',column:2});
 assert.equal(requests[2].args.shift,-5);
 requests[2].resolve(projection('3',[[20,0],[21,0],[21,4],[22,0],[22,4],[22,8],[23,0]],4,1));
 await returning;
 assert.equal(viewport.scrollTop,3*24+7,'the visible source now lies inside a different wrapped row');

 const navigating=older.handlers.click();
 assert.equal(ui.refreshProjection(),undefined,'automatic reflow does not replace pending user navigation');
 requests[3].resolve(reflowed);await navigating;
 assert.equal(requests.length,4);
 assert.equal(viewport.scrollTop,0,'explicit navigation still starts at the top of its page');
});

test('completed resizes during an archive read coalesce and preserve the original navigation',async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},
  setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  addEventListener(name,handle){this.handlers[name]=handle;}});
 const owner={session:'resizing',epoch:1,generation:1},requests=[];
 const viewport={...element(),scrollTop:0,clientHeight:48},refresh=element(),older=element(),output=element();
 const context={setTransform(){},clearRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},fillRect(){}};
 const ui=installHistory({older,newer:element(),refresh,output,label:element(),getOwner:()=>owner,
  visual:{viewport,spacer:element(),canvas:{...element(),getContext:()=>context}},enableProjection:()=>true,
  invoke:(_,args)=>new Promise((resolve,reject)=>requests.push({args,resolve,reject}))});
 function snapshot(cols,offset=0){
  const labels=[...'ABCD'];
  return JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'2',cols,offset,total_rows:30,
   text:labels.join('\n'),rows:labels.map((text,index)=>({source:{row:String(20+index-offset),column:0},
    text_offsets:[2*index,2*index+1],paint:packedRow({wrapped:false,cells:[{
      text,foreground:'#ffffff',background:'#000000',width:1,style:0}]})}))});
 }
 const initial=refresh.handlers.click();
 for(let cols=100;cols>=42;cols--)ui.refreshProjection(cols);
 assert.equal(requests.length,1);
 requests[0].resolve(snapshot(80));await tick();
 assert.equal(output.value,'','the obsolete width never reaches the archive');
 assert.deepEqual(requests[1].args,requests[0].args);
 requests[1].resolve(snapshot(42));await initial;
 assert.equal(output.value,'A\nB\nC\nD');

 viewport.scrollTop=2*24+5;
 ui.park();
 const returning=ui.restoreParked();
 ui.refreshProjection(50);
 ui.refreshProjection(36);
 requests[2].resolve(snapshot(36));await returning;
 assert.equal(requests.length,3,'a reply already at the latest width needs no extra read');
 assert.equal(viewport.scrollTop,2*24+5);
 const paging=older.handlers.click();
 ui.refreshProjection(44);
 requests[3].resolve(snapshot(36,4));await tick();
 assert.deepEqual(requests[4].args,requests[3].args,'keep the page step and its original source');
 requests[4].resolve(snapshot(44,4));await paging;
 assert.equal(viewport.scrollTop,0);

 const stale=refresh.handlers.click();
 ui.refreshProjection(40);
 ui.reset();
 requests[5].resolve(snapshot(44,4));await stale;
 assert.equal(requests.length,6,'a reset prevents any follow-up');
 assert.equal(output.value,'');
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

test('a restored history viewport keeps both reading coordinates through closed panel relocation',async()=>{
 const element=()=>({value:'',textContent:'',handlers:{},style:{},dataset:{},
  setSelectionRange(start,end,direction='none'){Object.assign(this,{selectionStart:start,selectionEnd:end,selectionDirection:direction});},
  addEventListener(name,handle){this.handlers[name]=handle;}});
 const panel={...element(),open:true},refresh=element(),output=element();
 let actualTop=0,actualLeft=0;
 const viewport={...element(),closest:()=>panel,
  get clientHeight(){return panel.open?72:0;},get scrollTop(){return actualTop;},
  set scrollTop(top){if(panel.open)actualTop=top;},
  get clientWidth(){return panel.open?60:0;},get scrollLeft(){return actualLeft;},
  set scrollLeft(left){if(panel.open)actualLeft=left;}};
 const context={setTransform(){},clearRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},fillRect(){}};
 const requests=[];
 let owner={session:'A',epoch:1,generation:1};
 const ui=installHistory({older:element(),newer:element(),refresh,output,label:element(),getOwner:()=>owner,
  visual:{viewport,spacer:element(),canvas:{...element(),getContext:()=>context}},enableProjection:()=>true,
  invoke:(_,args)=>new Promise(resolve=>requests.push({args,resolve}))});
 const cols=12,labels=[...'ABCDEFGHIJKLMNOPQRST'].map(label=>label.repeat(cols));
 const snapshot=()=>JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'25',cols,offset:0,
  total_rows:labels.length,text:labels.join('\n'),rows:labels.map((text,index)=>({source:{row:String(10+index),column:0},
   text_offsets:Array.from({length:cols+1},(_,column)=>index*(cols+1)+column),
   paint:packedRow({wrapped:false,cells:Array.from(text,cell=>({
    text:cell,foreground:'#ffffff',background:'#000000',width:1,style:0,
   }))})}))});

 const opening=refresh.handlers.click();requests[0].resolve(snapshot());await opening;
 const readingTop=11*24+7,readingLeft=6*12+5;
 viewport.scrollTop=readingTop;
 viewport.scrollLeft=readingLeft;
 const start=11*(cols+1)+5;
 output.setSelectionRange(start,start+2,'backward');
 ui.park();panel.open=false;actualTop=actualLeft=0;
 owner={session:'B',epoch:2,generation:1};
 assert.equal(ui.restoreParked(),undefined);
 owner={session:'A',epoch:1,generation:2};
 const returning=ui.restoreParked();
 assert.deepEqual(requests[1].args.anchor,{row:'21',column:0});
 assert.equal(requests[1].args.shift,-11);
 requests[1].resolve(snapshot());await returning;
 assert.deepEqual([viewport.scrollTop,viewport.scrollLeft],[0,0],'closed details cannot apply its scroll positions yet');
 panel.open=true;panel.handlers.toggle?.();
 assert.deepEqual([viewport.scrollTop,viewport.scrollLeft],[readingTop,readingLeft]);
 assert.deepEqual([output.selectionStart,output.selectionEnd,output.selectionDirection],[start,start+2,'backward']);

 ui.relocateViewport(()=>{actualTop=actualLeft=0;});
 assert.deepEqual([viewport.scrollTop,viewport.scrollLeft],[readingTop,readingLeft],'moving the open pane preserves the viewport');
 ui.relocateViewport(()=>{panel.open=false;actualTop=actualLeft=0;});
 ui.park();
 owner={session:'A',epoch:1,generation:3};
 const reopened=ui.restoreParked();requests[2].resolve(snapshot());await reopened;
 panel.open=true;panel.handlers.toggle();
 assert.deepEqual([viewport.scrollTop,viewport.scrollLeft],[readingTop,readingLeft],'parking again keeps the deferred position');

 ui.park();
 owner={session:'B',epoch:2,generation:1};
 const unvisited=refresh.handlers.click();requests[3].resolve(snapshot());await unvisited;
 assert.equal(viewport.scrollLeft,0,'the next shell starts at its own archive left edge');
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

const jumpReply=(position,found,complete=false)=>({
 kind:'match',id:1,epoch:1,snapshot:page(1,'needle '+position),start:0,end:6,position,found,complete,can_seek:true,
});
test('whole words and query option shortcuts survive recall and attach only to matching requests',async()=>{
 const h=searchSetup(),{controls:c,requests}=h;
 const toggle=(key,extra={})=>{
  let used=false;
  c.form.handlers.keydown({target:c.query,key,ctrlKey:true,preventDefault(){used=true;},...extra});
  return used;
 };
 for(const props of [{shiftKey:true},{isComposing:true},{keyCode:229},{altKey:true},{metaKey:true},{defaultPrevented:true},{target:h.output}]){
  assert.equal(toggle('w',props),false);
 }
 assert.equal(toggle('i'),true);
 assert.equal(toggle('R'),true);
 assert.equal(toggle('W'),true);
 assert.equal(toggle('w',{repeat:true}),true);
 assert.equal(requests.length,0);
 const first=h.find('n[e]+dle');
 assert.deepEqual(requests[0].args.search,{id:1,query:'n[e]+dle',restart:true,match_case:false,regex:true,whole_word:true});
 requests[0].resolve(jumpReply(1,1));await first;
 const older=c.older.handlers.click();
 assert.deepEqual(requests[1].args.search,{...requests[0].args.search,restart:false});
 c.wholeWord.checked=false;c.wholeWord.handlers.change();
 requests[1].resolve(jumpReply(2,2));await older;
 assert.equal(h.output.value,'needle 1');
 const second=h.find('n[e]+dle');
 assert.equal('whole_word' in requests[2].args.search,false);
 requests[2].resolve({kind:'end',id:2,epoch:1});await second;
 c.query.value='draft';c.query.handlers.input();
 for(const [key,checked] of [['ArrowUp',false],['ArrowUp',true],['ArrowDown',false]]){
  c.form.handlers.keydown({target:c.query,key,preventDefault(){}});
  assert.equal(c.query.value,'n[e]+dle');
  assert.equal(c.wholeWord.checked,checked);
 }
 assert.equal(requests.length,3);
});

test('an older SSH relay cannot silently broaden a whole-word request when capabilities change',async()=>{
 const h=searchSetup(),{controls:c,requests}=h;
 h.words(false);
 assert.equal(c.wholeWord.disabled,true);
 c.form.handlers.keydown({target:c.query,key:'w',ctrlKey:true,preventDefault(){}});
 assert.equal(c.wholeWord.checked,false);
 assert.match(c.status.textContent,/SSH helper/);
 h.words(true);
 c.wholeWord.checked=true;
 const first=h.find('needle');
 h.words(false);
 requests[0].resolve(jumpReply(1,1));await first;
 assert.equal(h.output.value,'');
 assert.equal(c.wholeWord.checked,true);
 assert.equal(c.wholeWord.disabled,false,'user may turn off the unsupported flag');
 await h.find('needle');
 assert.equal(requests.length,1);
 assert.match(c.status.textContent,/turn off Whole word/);
 c.wholeWord.checked=false;c.wholeWord.handlers.change();
 assert.equal(c.wholeWord.disabled,true);
 const plain=h.find('needle');
 assert.equal('whole_word' in requests[1].args.search,false);
 requests[1].resolve({kind:'end',id:2,epoch:1});await plain;
});

test('Ctrl+End scans to the oldest result without flashing intermediate selections and Ctrl+Home returns',async()=>{
 const h=searchSetup(),{output,controls:c,requests}=h;
 const jump=(key,extra={})=>output.handlers.keydown({key,target:output,ctrlKey:true,preventDefault(){},...extra});
 assert.equal(c.oldest.disabled,true);
 const first=h.find('needle');
 requests[0].resolve(jumpReply(1,1));await first;
 assert.equal(c.oldest.disabled,false);
 assert.equal(c.newest.disabled,true);
 for(const props of [{shiftKey:true},{isComposing:true},{keyCode:229},{altKey:true},{ctrlKey:false},{metaKey:true},{defaultPrevented:true},{target:c.query}]){
  await jump('End',{...props,preventDefault(){assert.fail('stole browser or IME shortcut');}});
 }
 await jump('End',{repeat:true});
 await jump('Home');
 assert.equal(requests.length,1);
 const oldest=jump('End');
 assert.equal(c.oldest.disabled,true);
 assert.equal(c.cancel.disabled,false);
 assert.match(c.status.textContent,/oldest/);
 await c.oldest.handlers.click();
 await c.newer.handlers.click();
 assert.equal(requests.length,2);
 requests[1].resolve({kind:'more',id:1,epoch:1});await Promise.resolve();
 assert.equal(requests.length,3);
 assert.deepEqual(requests[2].args.search,requests[1].args.search);
 assert.deepEqual(requests[1].args.search,{id:1,query:'needle',match_case:true,regex:false,restart:false,direction:'oldest'});
 assert.equal(output.value,'needle 1');
 requests[2].resolve(jumpReply(81,81,true));await oldest;
 assert.equal(output.value,'needle 81');
 assert.deepEqual(output.selection,[0,6]);
 assert.match(c.status.textContent,/Match 81 of 81\./);
 assert.equal(c.oldest.disabled,true);
 assert.equal(c.older.disabled,true);
 assert.equal(c.newest.disabled,false);
 const newest=jump('Home');
 assert.deepEqual(requests[3].args.search,{...requests[1].args.search,direction:'newest'});
 requests[3].resolve(jumpReply(1,81,true));await newest;
 assert.equal(output.value,'needle 1');
 assert.match(c.status.textContent,/Match 1 of 81\./);
 assert.equal(c.newest.disabled,true);
 assert.equal(c.oldest.disabled,false);
});

test('older helpers keep normal navigation and never receive unsupported jumps',async()=>{
 const h=searchSetup(),{output,controls:c,requests}=h;
 const first=h.find('needle'),reply=jumpReply(1,1);
 delete reply.can_seek;
 requests[0].resolve(reply);await first;
 assert.equal(c.older.disabled,false);
 for(const key of ['Home','End']){
  output.handlers.keydown({key,target:output,ctrlKey:true,preventDefault(){assert.fail('legacy key consumed');}});
 }
 for(const button of [c.newest,c.oldest]){
  assert.equal(button.disabled,true);
  await button.handlers.click();
 }
 assert.equal(requests.length,1);
});

test('late jumps cannot overwrite a canceled search, edited query, switched shell or rotated attachment',async()=>{
 for(const retire of [h=>h.controls.cancel.handlers.click(),h=>h.controls.query.handlers.input(),h=>h.switchTo('other'),h=>h.rotate()]){
  const h=searchSetup(),{controls:c,requests,output}=h;
  const first=h.find('needle');
  requests[0].resolve(jumpReply(1,1));await first;
  const pending=c.oldest.handlers.click();
  retire(h);
  const old=output.value,status=c.status.textContent;
  requests[1].resolve(jumpReply(97,97,true));await pending;
  assert.equal(output.value,old);
  assert.equal(c.status.textContent,status);
  assert.equal(c.newest.disabled,true);
  assert.equal(c.oldest.disabled,true);
  assert.equal(requests.length,2);
 }
});

test('edge jumps require exact positions and cannot lose known counts',async()=>{
 for(const reply of [jumpReply(3,4,true),jumpReply(1,1,true),jumpReply(7,7),jumpReply(65537,65537,true),
                     {kind:'end',id:1,epoch:1,found:8,complete:true}]){
  const h=searchSetup(),{controls:c,requests,output}=h;
  const first=h.find('needle');
  requests[0].resolve(jumpReply(1,2));await first;
  const pending=c.oldest.handlers.click();
  requests[1].resolve(reply);await pending;
  assert.equal(output.value,'needle 1');
  assert.match(c.status.textContent,/invalid history search (count|response)/);
  assert.equal(c.newest.disabled,true);
 }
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

async function keyboardSearch(total){
 const h=searchSetup();
 const first=h.find('needle');
 h.requests[0].resolve(jumpReply(1,total,true));await first;
 h.press=(key='F3',shiftKey=false,repeat=false)=>h.output.handlers.keydown({
  target:h.output,currentTarget:h.output,key,shiftKey,repeat,preventDefault(){},
 });
 return h;
}

test('rapid history steps wait for each native reply and preserve reversals at both boundaries',async()=>{
 const h=await keyboardSearch(3);
 const first=h.press();
 await h.press('Enter');
 await h.press('F3',true,true); // held-key repeat never counts as another step
 await h.press();
 await h.press('F3',true);
 await h.press('Enter',true);
 await h.press('Enter',true);
 await h.press();
 assert.equal(h.requests.length,2,'one navigation request in flight');
 h.requests[1].resolve({kind:'more',id:1,epoch:1});await tick();
 assert.deepEqual(h.requests[2].args.search,h.requests[1].args.search);
 for(const [index,position] of [2,3,2,1,2].entries()){
  assert.equal(h.requests.length,index+3);
  const request=h.requests[index+2];
  assert.equal(request.args.search.direction??'older',[2,3].includes(index)?'newer':'older');
  request.resolve(jumpReply(position,3,true));await tick();
 }
 await first;
 assert.equal(h.requests.length,7);
 assert.equal(h.output.value,'needle 2');
 assert.match(h.controls.status.textContent,/Match 2 of 3\./);
});

test('a stream of distinct history keys cannot queue more than eight extra steps',async()=>{
 const h=await keyboardSearch(100);
 const first=h.press();
 for(let i=0;i<50;i++)await h.press();
 assert.match(h.controls.status.textContent,/queue full/);
 assert.equal(h.controls.cancel.disabled,false);
 for(let i=1;i<=9;i++){
  assert.equal(h.requests.length,i+1);
  h.requests[i].resolve(jumpReply(i+1,100,true));await tick();
 }
 await first;
 assert.equal(h.requests.length,10);
 assert.equal(h.output.value,'needle 10');
});

test('queued navigation stops after edits, IME input, cancel, owner or focus changes and errors',async()=>{
 for(const action of ['edit','composition','cancel','dismiss','switch','rotate','focus','blur','closed','error']){
  const h=await keyboardSearch(3);
  const first=h.press();
  await h.press();
  if(action==='edit')h.controls.query.handlers.input();
  if(action==='composition')h.controls.query.handlers.compositionstart();
  if(action==='cancel')h.controls.cancel.handlers.click();
  if(action==='dismiss')h.dismiss();
  if(action==='switch')h.switchTo('other');
  if(action==='rotate')h.rotate();
  if(action==='focus')h.document.activeElement={};
  if(action==='blur')h.document.hasFocus=()=>false;
  if(action==='closed')h.controls.form.closest=()=>({open:false});
  if(action==='error')h.requests[1].reject(Error('history unavailable'));
  else h.requests[1].resolve(jumpReply(2,3,true));
  await first;
  assert.equal(h.requests.length,2,action);
  if(action==='focus')assert.notEqual(h.document.activeElement,h.output);
 }
});

test('keyboard retries a completed miss against new history without duplicating a pending search',async()=>{
 for(const key of ['Enter','F3']){
  const h=searchSetup();
  const retry=()=>h.controls.form.handlers.keydown({key,target:h.controls.query,preventDefault(){}});
  const first=h.find('新日志');
  h.requests[0].resolve({kind:'end',id:1,epoch:1,found:0,complete:true});await first;
  assert.match(h.controls.status.textContent,/No matches/);
  const next=retry();
  await retry();
  assert.equal(h.requests.length,2);
  assert.deepEqual(h.requests[1].args.search,{...h.requests[0].args.search,id:2,restart:true});
  h.requests[1].resolve({kind:'match',id:2,epoch:1,snapshot:page(1,'📝新日志'),start:2,end:5});
  await next;
  assert.deepEqual(h.output.selection,[2,5]);
 }
});

test('history preserves the committed draft across IME candidate keys and pane changes',async()=>{
 const h=searchSetup(),{form,query}=h.controls;
 query.value='日志';
 query.handlers.compositionstart();
 query.value='日志 zhong';
 query.handlers.input();
 for(const key of ['Enter','F3','ArrowUp']){
  form.handlers.keydown({key,target:query,preventDefault(){assert.fail('candidate key stolen');}});
 }
 form.handlers.submit({preventDefault(){}});
 assert.equal(h.requests.length,0);
 h.switchTo('other');
 query.handlers.compositionend();
 assert.equal(query.value,'');
 h.switchTo('owner');
 assert.equal(query.value,'日志');
 query.handlers.compositionstart();
 query.value='日志中';
 query.handlers.compositionend();
 const pending=form.handlers.keydown({key:'F3',target:query,preventDefault(){}});
 assert.equal(h.requests[0].args.search.query,'日志中');
 h.requests[0].resolve({kind:'end',id:1,epoch:1,found:0,complete:true});
 await pending;
});

test('an empty GTK composition end keeps candidate keys out of search, recall and options until release',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=searchSetup(),{form,query,regex}=h.controls;
 const done=h.find('recent');
 h.requests[0].resolve({kind:'end',id:1,epoch:1,found:0,complete:true});await done;
 query.value='日志';query.handlers.input();
 query.handlers.compositionstart();
 query.value='日志 zhong';query.handlers.input({isComposing:true});
 query.value='日志';query.handlers.compositionend({data:''});
 for(const key of ['ArrowUp','Enter','F3','r']){
  form.handlers.keydown({target:query,key,ctrlKey:key==='r',preventDefault(){assert.fail('candidate key stolen');}});
 }
 form.handlers.submit({preventDefault(){}});
 assert.equal(h.requests.length,1);
 assert.equal(regex.checked,false);
 assert.equal(query.value,'日志');
 // GTK can still mark its final text as composing after the empty end.
 query.value='日志中';query.handlers.input({isComposing:true});
 query.handlers.keyup({key:'Enter'});
 const pending=form.handlers.keydown({target:query,key:'Enter',preventDefault(){}});
 assert.equal(h.requests[1].args.search.query,'日志中');
 h.requests[1].resolve({kind:'end',id:2,epoch:1});await pending;
 // The key-up can go to a different surface. Do not leave Find inert.
 query.handlers.compositionstart();
 query.handlers.compositionend({data:''});
 t.mock.timers.tick(200);
 const retry=form.handlers.keydown({target:query,key:'F3',preventDefault(){}});
 assert.equal(h.requests[2].args.search.query,'日志中');
 h.requests[2].resolve({kind:'end',id:3,epoch:1});await retry;
});

test('implicit IME preedit stays out of a parked query and cannot cancel the next pane search',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const h=searchSetup(),{form,query}=h.controls;
 query.value='原文';query.handlers.input();
 query.value='原文 ni';query.handlers.input({isComposing:true});
 form.handlers.submit({preventDefault(){}});
 assert.equal(h.requests.length,0);
 query.handlers.blur();
 h.switchTo('other');
 const pending=h.find('另一页');
 t.mock.timers.tick(250);
 h.requests[0].resolve({kind:'end',id:1,epoch:1});await pending;
 assert.match(h.controls.status.textContent,/No matches/);
 h.switchTo('owner');
 assert.equal(query.value,'原文');
 query.value='原文 ni';query.handlers.input({isComposing:true});
 query.value='原文你';query.handlers.input({isComposing:false});
 const committed=form.handlers.submit({preventDefault(){}});
 assert.equal(h.requests[1].args.search.query,'原文你');
 h.requests[1].resolve({kind:'end',id:2,epoch:1});await committed;
 query.value='draft';query.handlers.input();
 form.handlers.keydown({key:'ArrowUp',target:query,preventDefault(){}});
 assert.equal(query.value,'原文你');
 query.value+=' hao';query.handlers.input({isComposing:true});
 h.switchTo('other');h.switchTo('owner');
 assert.equal(query.value,'原文你','recalling a query also updates its committed draft');
});

test('history recall keeps distinct matching flags and restores the unsent draft without searching',async()=>{
 const h=searchSetup(),c=h.controls;
 const step=(key,extra={})=>{
  let used=false;
  c.form.handlers.keydown({target:c.query,key,preventDefault(){used=true;},...extra});
  return used;
 };
 const read=()=>[c.query.value,c.matchCase.checked,c.regex.checked];
 for(const [match,regex] of [[true,false],[false,true],[false,true]]){
  c.matchCase.checked=match;c.regex.checked=regex;
  const pending=h.find('中文'),request=h.requests.at(-1);
  request.resolve({kind:'end',id:request.args.search.id,epoch:1,found:0,complete:true});
  await pending;
 }
 const invalid=h.find('[');h.requests.at(-1).reject(Error('Bad regex'));await invalid;
 c.query.value='draft';c.matchCase.checked=true;c.query.handlers.input();
 for(const extra of [{isComposing:true},{keyCode:229},{altKey:true},{target:h.output},{shiftKey:true}]){
  assert.equal(step('ArrowUp',extra),false);
 }
 assert.equal(step('ArrowUp'),true);assert.deepEqual(read(),['中文',false,true]);
 assert.equal(step('ArrowUp'),true);assert.deepEqual(read(),['中文',true,false]);
 assert.equal(step('ArrowUp'),false);
 assert.equal(step('ArrowDown'),true);assert.deepEqual(read(),['中文',false,true]);
 assert.equal(step('ArrowDown'),true);assert.deepEqual(read(),['draft',true,true]);
 assert.equal(step('ArrowDown'),false);
 assert.equal(h.requests.length,4);
 assert.equal(c.older.disabled,true);
});

test('query recall is scoped to the retained shell, clears on close and ignores stale searches',async()=>{
 const h=searchSetup(),c=h.controls;
 const up=()=>c.form.handlers.keydown({target:c.query,key:'ArrowUp',preventDefault(){}});
 const first=h.find('same');
 h.requests[0].resolve({kind:'match',id:1,epoch:1,snapshot:page(1,'same'),start:0,end:4});await first;
 const late=h.find('retired');h.switchTo('other');
 h.requests[1].resolve({kind:'end',id:2,epoch:1,found:0,complete:true});await late;
 up();assert.equal(c.query.value,'');
 c.query.value='other draft';c.regex.checked=true;c.query.handlers.input();
 h.switchTo('owner');up();assert.equal(c.query.value,'same');
 h.rotate();assert.equal(c.query.value,'same');
 c.query.value='different';c.query.handlers.input();
 up();assert.equal(c.query.value,'same');
 h.forget();h.switchTo('other');assert.equal(c.query.value,'other draft');
 assert.equal(c.regex.checked,true);
 h.switchTo('owner');up();assert.equal(c.query.value,'');
 assert.equal(c.regex.checked,false);
});
