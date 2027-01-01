import test from 'node:test';import assert from 'node:assert/strict';import {installIme} from '../web/ime.js';
function setup(){const events=new Map(),sent=[];let epoch=1;const el={value:'',addEventListener(n,f){if(!events.has(n))events.set(n,[]);events.get(n).push(f)}};const ime=installIme(el,{getEpoch:()=>epoch,commit:(text,owner)=>sent.push([owner,text])});return {el,ime,sent,setEpoch:n=>epoch=n,event:(n,e={})=>{for(const fn of events.get(n)||[])fn(e)}};}
function before(h,data,patch={}){
 const e={isTrusted:true,cancelable:true,inputType:'insertText',data,
   preventDefault(){this.defaultPrevented=true;},...patch};
 h.event('beforeinput',e);
 return !!e.defaultPrevented;
}
test('ordinary trusted text commits at beforeinput without a textarea edit, including repeats',()=>{
 const h=setup();
 Object.defineProperty(h.el,'value',{get:()=>'',set:()=>assert.fail('unnecessary WebKit edit')});
 for(const [index,key] of ['x','x','A','文','🧪',' '].entries()){
   const press={key,code:'KeyX',isTrusted:true,shiftKey:key==='A',repeat:index===1};
   h.event('keydown',press);assert.equal(before(h,key),true);
   assert.equal(h.sent.length,index+1);
   h.event('input',{data:key,inputType:'insertText'});
   h.event('keyup',press);
 }
 assert.deepEqual(h.sent.map(([,text])=>text),['x','x','A','文','🧪',' ']);
});
test('beforeinput never grants text authority to clipboard, IME, shortcuts or unrelated edits',()=>{
 for(const patch of [{isTrusted:false},{cancelable:false},{data:'other'},{inputType:'insertFromPaste'},
     {isComposing:true},{inputType:'insertCompositionText'},{inputType:'insertFromDrop'},
     {inputType:'insertReplacementText'},{preventDefault(){}}]){
   const h=setup();h.event('keydown',{key:'a',isTrusted:true});
   assert.equal(before(h,'a',patch),false);assert.deepEqual(h.sent,[]);
 }
 for(const patch of [{isTrusted:false},{ctrlKey:true},{metaKey:true},{altKey:true},{keyCode:229},
     {getModifierState:()=>true},{isComposing:true},{defaultPrevented:true}]){
   const h=setup();h.event('keydown',{key:'a',isTrusted:true,...patch});
   assert.equal(before(h,'a'),false);assert.deepEqual(h.sent,[]);
 }
 const h=setup();
 h.event('keydown',{key:'a',isTrusted:true});
 assert.equal(before(h,'a',{cancelable:false}),false);
 h.el.value='a';h.event('input',{data:'a',inputType:'insertText'});
 assert.deepEqual(h.sent,[[1,'a']]);assert.equal(h.el.value,'');
 h.event('keydown',{key:'n',isTrusted:true});h.event('compositionstart');
 assert.equal(before(h,'n'),false);
 h.event('compositionend',{data:'你'});
 assert.deepEqual(h.sent,[[1,'a'],[1,'你']]);
});
test('a replaced owner, cancelled key or lost focus cannot receive the earlier beforeinput',()=>{
 const h=setup(),key={key:'a',code:'KeyA',isTrusted:true};
 h.event('keydown',key);h.setEpoch(2);
 assert.equal(before(h,'a'),true);assert.deepEqual(h.sent,[]);
 h.event('input',{data:'a',inputType:'insertText'});assert.deepEqual(h.sent,[]);
 h.event('keydown',key);h.event('keyup',key);assert.equal(before(h,'a'),false);
 h.event('keydown',key);h.event('blur');assert.equal(before(h,'a'),false);
 h.event('keydown',key);key.defaultPrevented=true;assert.equal(before(h,'a'),false);
 assert.deepEqual(h.sent,[]);
});
test('only a deferred composition needs window focus in addition to the shared commit guard',()=>{
 const events={},sent=[],frames=[];
 const field={value:'',addEventListener(name,fn){events[name]=fn;}};
 let writable=true;
 installIme(field,{getEpoch:()=>1,commit:text=>sent.push(text),afterEnd:fn=>frames.push(fn),
   canCommit:()=>writable,compositionFocused:()=>false});
 events.compositionstart();
 events.compositionend({data:'你'});
 frames.shift()();
 assert.deepEqual(sent,[]);
 for(const key of ['a','b']){
   events.keydown({isTrusted:true,key});
   events.beforeinput({isTrusted:true,cancelable:true,inputType:'insertText',data:key,
     preventDefault(){this.defaultPrevented=true;}});
   writable=false;
 }
 assert.deepEqual(sent,['a']);
});
test('Chinese preedit never submits; end then final input commits exactly once',()=>{
 const h=setup();h.event('compositionstart');h.el.value='zhong';h.event('input',{data:'zhong',isComposing:true});assert.deepEqual(h.sent,[]);
 h.event('compositionend',{data:'中文'});h.event('input',{data:'中文',inputType:'insertText'});assert.deepEqual(h.sent,[[1,'中文']]);assert.equal(h.el.value,'');
});
test('the visible preedit is cleared when its owner changes before the late commit',()=>{
 const events=new Map(),rendered=[];let epoch=1;
 const field={value:'',addEventListener(name,listener){events.set(name,listener);}};
 installIme(field,{getEpoch:()=>epoch,commit:()=>assert.fail('stale composition committed'),
   preedit:text=>rendered.push(text)});
 events.get('compositionstart')();
 events.get('compositionupdate')({data:'ni'});
 epoch=2;
 events.get('compositionupdate')({data:'你'});
 events.get('compositionend')({data:'你'});
 assert.deepEqual(rendered,['','ni','','']);
});
test('a deferred compositionend is canceled by blur and ordered before fresh typing',()=>{
 const events=new Map(),callbacks=[],written=[];
 const field={value:'',addEventListener(name,listener){events.set(name,listener);}};
 installIme(field,{getEpoch:()=>1,commit:text=>written.push(text),afterEnd:callback=>callbacks.push(callback)});
 events.get('compositionstart')();
 events.get('compositionend')({data:'ni'});
 events.get('blur')();
 callbacks.shift()();
 assert.deepEqual(written,[]);
 events.get('compositionstart')();
 events.get('compositionend')({data:'你'});
 events.get('input')({inputType:'insertText',data:'你'});
 events.get('keydown')({key:'x'});
 events.get('input')({inputType:'insertText',data:'x'});
 callbacks.shift()();
 assert.deepEqual(written,['你','x']);
});
test('Wayland can echo the preedit and paint before a pointer switch or blur',()=>{
 const handlers={},frames=[],sent=[];
 const field={value:'',addEventListener(name,listener){handlers[name]=listener;}};
 const ime=installIme(field,{getEpoch:()=>1,commit:text=>sent.push(text),afterEnd:fn=>frames.push(fn)});
 function compose(text='ni',confirmed=false){
  handlers.compositionstart();
  handlers.compositionupdate({data:'ni'});
  if(confirmed)handlers.keydown({isTrusted:true,isComposing:true,keyCode:229,key:'Unidentified'});
  handlers.input({isTrusted:true,isComposing:true,inputType:'insertFromComposition',data:text});
  handlers.compositionend({isTrusted:true,data:text});
 }
 for(const cancel of [ime.cancelPreedit,handlers.blur]){
  compose();
  frames.shift()();
  assert.equal(ime.isSettled(),false);
  cancel();
  frames.shift()();
  assert.deepEqual(sent,[]);
  assert.equal(ime.isSettled(),true);
 }
 // Choosing the identical candidate without another key is still a commit.
 compose();frames.shift()();frames.shift()();
 assert.deepEqual(sent,['ni']);
 for(const text of ['ni','你']){
  compose(text,true);
  ime.cancelPreedit();
  frames.shift()();
 }
 assert.deepEqual(sent,['ni','ni','你']);
 compose();
 handlers.keydown({key:'z'});
 handlers.input({inputType:'insertText',data:'z'});
 frames.shift()();
 assert.deepEqual(sent,['ni','ni','你','ni','z']);
 assert.equal(frames.length,0);
});
test('final input before compositionend also commits once',()=>{
 const h=setup();h.event('compositionstart');h.event('input',{data:'你好',inputType:'insertFromComposition',isComposing:false});h.event('compositionend',{data:'你好'});assert.deepEqual(h.sent,[[1,'你好']]);
});
test('canceled/blurred composition and stale epoch do not commit',()=>{
 const h=setup();h.event('compositionstart');h.event('compositionend',{data:''});assert.deepEqual(h.sent,[]);
 h.event('compositionstart');h.setEpoch(2);h.event('compositionend',{data:'旧'});h.event('input',{data:'旧',inputType:'insertText'});assert.deepEqual(h.sent,[]);
 h.event('compositionstart');h.event('blur');h.event('compositionend',{data:'取消'});h.event('input',{data:'取消',inputType:'insertText'});assert.deepEqual(h.sent,[]);
});
test('reset rejects late commit; next intentional key accepts identical text',()=>{
 const h=setup();h.event('compositionstart');h.ime.reset();h.setEpoch(2);h.event('compositionend',{data:'中'});h.event('input',{data:'中',inputType:'insertText'});assert.deepEqual(h.sent,[]);
 h.event('keydown',{key:'a'});h.event('input',{data:'中',inputType:'insertText'});assert.deepEqual(h.sent,[[2,'中']]);
});
test('next ordinary key is not mistaken for duplicate composition commit',()=>{
 const h=setup();h.event('compositionstart');h.event('compositionend',{data:'a'});h.event('keydown',{key:'a'});h.event('input',{data:'a',inputType:'insertText'});assert.deepEqual(h.sent,[[1,'a'],[1,'a']]);
});

test('clipboard, drop, replacement and history edits cannot bypass paste review',()=>{
 for(const inputType of ['insertFromPaste','insertFromPasteAsQuotation','insertFromDrop','insertReplacementText','historyUndo','historyRedo','insertLineBreak','insertParagraph',undefined]){
  for(const data of ['echo first\necho second',null]){
   const h=setup();h.el.value='echo first\necho second';
   h.event('input',{inputType,data});
   assert.deepEqual(h.sent,[],String(inputType));assert.equal(h.el.value,'');
   h.event('keydown',{key:'a'});h.event('input',{inputType:'insertText',data:'a'});
   assert.deepEqual(h.sent,[[1,'a']]);
  }
 }
});
test('ordinary typed Unicode and null-data text fallback remain exact',()=>{
 const h=setup();h.event('input',{inputType:'insertText',data:'é'});
 h.el.value='👩‍💻';h.event('input',{inputType:'insertText',data:null});
 assert.deepEqual(h.sent,[[1,'é'],[1,'👩‍💻']]);assert.equal(h.el.value,'');
});
test('unrelated browser edit cannot consume composition duplicate suppression',()=>{
 const h=setup();h.event('compositionstart');h.event('compositionend',{data:'中'});
 h.event('input',{inputType:'insertFromDrop',data:'unreviewed\n'});
 h.event('input',{inputType:'insertText',data:'中'});
 assert.deepEqual(h.sent,[[1,'中']]);
});

for(const text of ['x'.repeat(1000000),'😀'.repeat(2049)]){
 test(`oversized composition quarantines repeated final input (${text.length} units)`,()=>{
  const h=setup();h.event('compositionstart');h.event('compositionend',{data:text});
  // The consumer receives the first commit to report its existing byte-bound error.
  assert.equal(h.sent.length,1);
  for(let i=0;i<3;i++)h.event('input',{inputType:'insertText',data:text});
  h.el.value=text;h.event('input',{inputType:'insertText',data:null});
  assert.equal(h.sent.length,1);assert.equal(h.el.value,'');
  h.event('keydown',{key:'Process'});h.event('input',{inputType:'insertText',data:text});
  assert.equal(h.sent.length,1);
  h.event('keydown',{key:'a'});h.event('input',{inputType:'insertText',data:'a'});
  assert.deepEqual(h.sent,[[1,text],[1,'a']]);
 });
}
test('oversized composition quarantine clears for a new composition',()=>{
 const h=setup();h.event('compositionstart');h.event('compositionend',{data:'x'.repeat(4097)});
 h.event('compositionstart');h.event('compositionend',{data:'中文'});
 h.event('input',{inputType:'insertText',data:'中文'});
 assert.equal(h.sent.length,2);assert.deepEqual(h.sent[1],[1,'中文']);
});
test('oversized composition cannot cross blur or epoch reset',()=>{
 for(const reset of [h=>h.event('blur'),h=>h.ime.reset()]){
  const h=setup(),text='x'.repeat(4097);
  h.event('compositionstart');h.event('compositionend',{data:text});reset(h);h.setEpoch(2);
  h.event('input',{inputType:'insertText',data:text});
  h.event('compositionend',{data:text});
  assert.equal(h.sent.length,1);
  h.event('keydown',{key:'b'});h.event('input',{inputType:'insertText',data:'b'});
  assert.deepEqual(h.sent[1],[2,'b']);
 }
});
test('maximum bounded composition still commits exactly once',()=>{
 for(const text of ['x'.repeat(4096),'😀'.repeat(1024)]){
  const h=setup();h.event('compositionstart');h.event('compositionend',{data:text});
  h.event('input',{inputType:'insertText',data:text});assert.deepEqual(h.sent,[[1,text]]);
 }
});


test('legacy IME 229 keydown preserves commit duplicate suppression',()=>{
 for(const key of ['Unidentified','Enter','a']){
  const h=setup();h.event('compositionstart');h.event('compositionend',{data:'中'});
  h.event('keydown',{key,keyCode:229,isComposing:false});
  h.event('input',{inputType:'insertText',data:'中'});
  assert.deepEqual(h.sent,[[1,'中']]);
  h.event('keydown',{key:'a',keyCode:65});h.event('input',{inputType:'insertText',data:'中'});
  assert.deepEqual(h.sent,[[1,'中'],[1,'中']]);
 }
});
test('legacy IME 229 cannot release stale or oversized composition quarantine',()=>{
 for(const stale of [true,false]){
  const h=setup(),text=stale?'旧':'x'.repeat(4097);
  h.event('compositionstart');
  if(stale)h.setEpoch(2);
  h.event('compositionend',{data:text});const before=h.sent.length;
  h.event('keydown',{key:'Unidentified',keyCode:229,isComposing:false});
  h.event('input',{inputType:'insertText',data:text});
  assert.equal(h.sent.length,before);
  h.event('keydown',{key:'b',keyCode:66});h.event('input',{inputType:'insertText',data:'b'});
  assert.deepEqual(h.sent.at(-1),[stale?2:1,'b']);
 }
});
test('already consumed keys preserve composition duplicate and stale-input guards',()=>{
 for(const stale of [false,true]){
  const h=setup();h.event('compositionstart');if(stale)h.setEpoch(2);h.event('compositionend',{data:'中'});const count=h.sent.length;
  h.event('keydown',{key:'Escape',defaultPrevented:true});h.event('input',{inputType:'insertText',data:'中'});assert.equal(h.sent.length,count);
  h.event('keydown',{key:'a'});h.event('input',{inputType:'insertText',data:'a'});assert.deepEqual(h.sent.at(-1),[stale?2:1,'a']);
 }
});

test('read-only composition owner remains the captured attachment until reset/end',()=>{
 const h=setup();h.event('compositionstart');assert.equal(h.ime.compositionOwner(),1);h.setEpoch(2);assert.equal(h.ime.compositionOwner(),1);h.ime.reset();assert.equal(h.ime.compositionOwner(),null);
});

test('explicit fresh lease re-arm preserves blur and retired composition quarantine',()=>{
 const h=setup();h.ime.reset();
 assert.equal(h.ime.beginLease(1),true);
 h.event('input',{data:'mobile',inputType:'insertText'});assert.deepEqual(h.sent,[[1,'mobile']]);
 h.event('blur');assert.equal(h.ime.beginLease(1),false);
 h.event('input',{data:'late',inputType:'insertText'});assert.equal(h.sent.length,1);
 h.setEpoch(2);assert.equal(h.ime.beginLease(2),true);
 h.event('compositionstart');h.event('blur');h.setEpoch(3);
 assert.equal(h.ime.beginLease(3),false);
 h.event('compositionend',{data:'stale'});h.event('input',{data:'stale',inputType:'insertText'});
 assert.equal(h.sent.length,1);
});

test('GTK dead keys commit once with a trusted 229, insertFromComposition and compositionend triplet',()=>{
 const h=setup();
 for (const data of ['é','Á','ñ']){
  h.event('keydown',{isTrusted:true,key:'Unidentified',keyCode:229});
  h.event('input',{isTrusted:true,inputType:'insertFromComposition',data});
  assert.equal(h.ime.isComposing(),false);
  h.event('compositionend',{isTrusted:true,data});
  h.event('input',{isTrusted:true,inputType:'insertText',data});
 }
 assert.deepEqual(h.sent,[[1,'é'],[1,'Á'],[1,'ñ']]);
});

test('an anonymous commit cannot cross a lease, blur, mismatched input or untrusted event',()=>{
 for (const change of ['blur','replace','other','untrusted','late','unpaired','preedit']){
  const h=setup();
  h.event('keydown',{isTrusted:change!=='untrusted',key:'Unidentified',keyCode:229});
  if(change!=='unpaired')h.event('input',{isTrusted:true,inputType:change==='preedit'?'insertCompositionText':'insertFromComposition',data:'é'});
  if(change==='replace')h.setEpoch(2);
  if(change==='blur')h.event('blur');
  if(change==='late')h.event('keydown',{key:'a'});
  h.event('compositionend',{isTrusted:true,data:change==='other'?'e':'é'});
  assert.deepEqual(h.sent,[],change);
 }
});

test('Vim queues a confirmed candidate or literal pinyin before focus changes and discards a late echo',()=>{
 const events={},sent=[],frames=[];
 const input={value:'',addEventListener(name,fn){events[name]=fn;}};
 const ime=installIme(input,{getEpoch:()=>1,commit:text=>sent.push(text),
   afterEnd:fn=>frames.push(fn),deferEchoOnly:true});
 for(const [key,text] of [[null,'你'],[{key:'Enter',keyCode:13},'ni'],
     [{key:'Unidentified',keyCode:229},'ni'],[null,'ni']]){
   events.compositionstart();
   events.compositionupdate({data:'ni'});
   if(key)events.keydown({...key,isTrusted:true,isComposing:true});
   events.compositionupdate({data:''});
   events.compositionend({data:text});
   if(frames.length)frames.shift()();
   ime.cancelPreedit();
   events.blur();
   events.input({data:text,inputType:'insertText'});
   while(frames.length)frames.shift()();
 }
 assert.deepEqual(sent,['你','ni','ni']);
 events.compositionstart();
 events.compositionupdate({data:'ni'});
 events.compositionend({data:'ni'});
 while(frames.length)frames.shift()();
 assert.deepEqual(sent,['你','ni','ni','ni'],'a matching spelling with uninterrupted focus is still accepted');
});

test('browser pastes wait for the same composition as the next key or IME session',()=>{
 const field={value:'',addEventListener(name,fn){this[name]=fn;}};
 const callbacks=[],writes=[];
 let owner=1,focused=true;
 const ime=installIme(field,{getEpoch:()=>owner,compositionFocused:()=>focused,
   commit:value=>writes.push(value),afterEnd:fn=>callbacks.push(fn)});
 const turn=()=>callbacks.splice(0).forEach(fn=>fn());
 function pending(){
   field.compositionstart();
   field.compositionupdate({data:'你'});
   field.compositionend({data:'你'});
   ime.afterPendingCommit(()=>writes.push('貼'));
   ime.afterPendingCommit(()=>writes.push('📎'));
   field.input({inputType:'insertText',data:'你'});
   turn();
   assert.deepEqual(writes,[]);
 }
 for(const action of ['frame','key','composition']){
   pending();
   if(action==='frame')turn();
   if(action==='key')field.keydown({key:'a'});
   if(action==='composition'){field.compositionstart();field.compositionend({data:''});}
   assert.deepEqual(writes,['你','貼','📎']);
   turn();
   writes.length=0;
 }
 for(const cancel of [field.blur,ime.cancelPreedit,()=>{owner++;},()=>{focused=false;}]){
   pending();
   cancel();
   turn();
   focused=true;
   field.compositionstart();
   field.compositionend({data:'下'});
   ime.afterPendingCommit(()=>writes.push('次'));
   turn();
   assert.deepEqual(writes,['下','次']);
   writes.length=0;
 }
});
