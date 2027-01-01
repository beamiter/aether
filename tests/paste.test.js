import test from 'node:test';import assert from 'node:assert/strict';
import {installPasteReview} from '../web/paste.js';
function harness(options={},ownerDocument){
 const el=()=>({value:'',hidden:false,disabled:false,handlers:{},addEventListener(n,fn){this.handlers[n]=fn;}});
 const panel=el(),preview=el(),escaped=el(),confirm=el(),cancel=el(),sent=[],errors=[];let epoch=1;
 panel.ownerDocument=ownerDocument;
 const lineOnly=el(),summary=el(),warning=el();
 const review=installPasteReview({panel,preview,escaped,confirm,cancel,lineOnly,summary,warning,getEpoch:()=>epoch,send:(text,owner)=>sent.push({text,owner}),onError:m=>errors.push(m),...options});
 return {panel,preview,escaped,confirm,cancel,lineOnly,summary,warning,sent,errors,...review,setEpoch:value=>epoch=value};
}
test('single-line paste remains direct and exact, including tabs and Unicode',()=>{
 const h=harness();h.offer('echo\t你好');assert.deepEqual(h.sent,[{text:'echo\t你好',owner:1}]);assert.equal(h.panel.hidden,true);
});
test('LF CR and CRLF require original escaped preview and explicit one-shot confirm',()=>{
 for(const text of ['echo a\necho b','echo a\r','echo a\r\necho b']){
  const h=harness();h.offer(text);assert.equal(h.sent.length,0);assert.equal(h.escaped.textContent,JSON.stringify(text));assert.equal(h.panel.hidden,false);
  h.confirm.handlers.click();h.confirm.handlers.click();assert.deepEqual(h.sent,[{text,owner:1}]);assert.equal(h.panel.hidden,true);assert.equal(h.preview.value,'');
 }
});
test('one visible line offers a separate paste without its final Return, preserving spaces and Unicode',()=>{
 for(const ending of ['\r\n','\n','\r']){
  const h=harness(),line='  echo 你好  ',text=line+ending;
  h.offer(text);
  assert.equal(h.lineOnly.hidden,false);
  assert.equal(h.lineOnly.disabled,false);
  assert.equal(h.summary.textContent,'1 line · '+Buffer.byteLength(text)+' bytes');
  assert.match(h.warning.textContent,/trailing newline/);
  assert.equal(h.preview.rows,2);
  assert.deepEqual(h.sent,[]);
  h.preview.value='other';
  h.escaped.textContent='changed';
  h.lineOnly.handlers.click();
  h.confirm.handlers.click();
  assert.deepEqual(h.sent,[{text:line,owner:1}]);
  assert.equal(h.summary.textContent+h.warning.textContent,'');
  assert.equal(h.lineOnly.hidden,true);
  h.offer(text);h.confirm.handlers.click();
  assert.equal(h.sent.at(-1).text,text);
 }
});

test('the line-only choice never edits a multiline, ambiguous, stale or recalled command',()=>{
 const h=harness();
 for(const text of ['\n',' \t\r\n','  \r','x\n\n','x\ry\n','a\tb\n','a\u2028b\n','a\u0085b\n','\u202Egit\n']){
  h.offer('old\n');h.offer(text);
  assert.equal(h.lineOnly.hidden,true);
  assert.equal(h.lineOnly.disabled,true);
  h.lineOnly.handlers.click();
  assert.equal(h.panel.hidden,false);
  assert.equal(JSON.parse(h.escaped.textContent),text);
  assert.equal(h.sent.length,0);
 }
 h.offer('stale\n');h.setEpoch(2);h.lineOnly.handlers.click();
 assert.equal(h.sent.length,0);
 const recalled=[];
 h.offer('stored\n',null,text=>recalled.push(text));
 h.lineOnly.handlers.click();
 assert.equal(h.lineOnly.hidden,true);
 assert.deepEqual(recalled,[]);
 h.confirm.handlers.click();
 assert.deepEqual(recalled,['stored\n']);
});

test('review resets scroll and distinguishes CRLF, hidden formatting and Unicode line separators',()=>{
 const h=harness();
 h.offer('x\n'.repeat(120));
 assert.equal(h.preview.rows,7);
 h.preview.scrollTop=h.escaped.scrollTop=h.panel.scrollTop=100;
 const text='一\r\n二\r三\u2028\u2029\u0085\u200b';
 h.offer(text);
 assert.equal(h.preview.scrollTop+h.escaped.scrollTop+h.panel.scrollTop,0);
 assert.equal(h.summary.textContent,'3 lines · '+Buffer.byteLength(text)+' bytes');
 assert.match(h.warning.textContent,/hidden characters/);
 assert.ok(h.escaped.textContent.includes('\\u2028\\u2029\\u0085\\u200b'));
 h.confirm.handlers.click();
 assert.equal(h.sent[0].text,text);
});
test('cancel and reset discard text without sending',()=>{
 const h=harness();h.offer('a\nb');h.cancel.handlers.click();h.confirm.handlers.click();h.offer('c\nd');h.reset();h.confirm.handlers.click();assert.deepEqual(h.sent,[]);
});
test('stale epoch, unavailable input, and closed session never receive reviewed text',()=>{
 for(const next of [2,null]){const h=harness();h.offer('a\nb');h.setEpoch(next);h.confirm.handlers.click();assert.deepEqual(h.sent,[]);assert.equal(h.panel.hidden,true);}
 const h=harness();h.setEpoch(null);h.offer('a');assert.deepEqual(h.sent,[]);
});
test('new clipboard offer replaces rather than appends pending review',()=>{
 const h=harness();h.offer('old\n');h.offer('new\n');h.confirm.handlers.click();assert.deepEqual(h.sent,[{text:'new\n',owner:1}]);
});
test('UTF-8 byte bound is exact and rejection clears old review',()=>{
 const h=harness();h.offer('é'.repeat(2047)+'\nX');assert.equal(h.panel.hidden,false);h.confirm.handlers.click();assert.equal(h.sent.length,1);
 h.offer('pending\n');h.offer('é'.repeat(2048)+'\n');h.confirm.handlers.click();assert.equal(h.sent.length,1);assert.equal(h.errors.length,1);
});
test('unsupported controls and empty clipboard never send or retain old review',()=>{
 for(const text of ['\x1b[31m','a\x00','a\x7f','a\x0b','']){const h=harness();h.offer('pending\n');h.offer(text);h.confirm.handlers.click();assert.deepEqual(h.sent,[]);assert.equal(h.panel.hidden,true);}
});

test('oversized clipboard rejects before encoding and clears pending review',()=>{
 const OriginalEncoder=globalThis.TextEncoder;let encodedUnits=[];
 globalThis.TextEncoder=class extends OriginalEncoder{encode(text){encodedUnits.push(text.length);assert.ok(text.length<=4096);return super.encode(text);}};
 try{
  for(const text of ['x'.repeat(1_000_000),'界'.repeat(4097),'😀'.repeat(2049)]){
   const h=harness();h.offer('pending\n');encodedUnits=[];h.offer(text);
   assert.deepEqual(encodedUnits,[]);assert.equal(h.errors.length,1);
   assert.equal(h.panel.hidden,true);assert.equal(h.preview.value,'');assert.equal(h.confirm.disabled,true);
   h.confirm.handlers.click();assert.deepEqual(h.sent,[]);
   h.offer('ok');assert.deepEqual(h.sent,[{text:'ok',owner:1}]);
  }
 }finally{globalThis.TextEncoder=OriginalEncoder;}
});
test('bounded encoding preserves exact ASCII astral and replacement byte limits',()=>{
 for(const text of ['x'.repeat(4096),'😀'.repeat(1024),'\ud800'.repeat(1365)+'x']){
  const h=harness();h.offer(text);assert.deepEqual(h.sent,[{text,owner:1}]);assert.deepEqual(h.errors,[]);
 }
 for(const text of ['x'.repeat(4097),'😀'.repeat(1024)+'x','\ud800'.repeat(1365)+'xx']){
  const h=harness();h.offer(text);assert.deepEqual(h.sent,[]);assert.equal(h.errors.length,1);
 }
});

test('browser-normalized preview cannot change original mixed line endings sent',()=>{
 const h=harness();let visual='';Object.defineProperty(h.preview,'value',{get:()=>visual,set:value=>{visual=value.replace(/\r\n?/g,'\n');}});
 for(const text of ['A\r\nB\rC\n','\r\r\n\n','literal \\r\t\"<b>界\r\n']){
  h.offer(text);assert.equal(h.preview.value,text.replace(/\r\n?/g,'\n'));
  assert.equal(JSON.parse(h.escaped.textContent),text);
  h.confirm.handlers.click();assert.equal(h.sent.at(-1).text,text);assert.equal(h.escaped.textContent,'');
 }
});
test('escaped original is cleared on cancellation invalid replacement and reset',()=>{
 const h=harness();
 for(const clear of [()=>h.cancel.handlers.click(),()=>h.reset(),()=>h.offer('x'.repeat(4097)),()=>h.offer(''),()=>h.offer('direct')]){
  h.offer('secret\r\n');assert.ok(h.escaped.textContent);clear();assert.equal(h.escaped.textContent,'');
 }
});

test('escaped view distinguishes literal escapes and remains bounded at input limit',()=>{
 const h=harness();h.offer('\\r\r\\n\n');assert.equal(h.escaped.textContent,JSON.stringify('\\r\r\\n\n'));
 const text='\t'.repeat(4095)+'\n';h.offer(text);assert.equal(JSON.parse(h.escaped.textContent),text);assert.ok(h.escaped.textContent.length<=6*4096+2);
 h.offer(text+'x');assert.equal(h.escaped.textContent,'');assert.equal(h.confirm.disabled,true);
});


test('format controls are visible in quoted review without changing multilingual payload',()=>{
 const formats=['\u061c','\u200e','\u200f','\u202a','\u202b','\u202c','\u202d','\u202e','\u2066','\u2067','\u2068','\u2069','\u200b','\u200c','\u200d','\u2060','\ufeff','\u{e0001}'];
 for(const format of formats){
  const h=harness(),text='中文 עברית العربية '+format+'text\r\n';h.offer(text);
  assert.equal(h.preview.value,text);assert.ok(!h.escaped.textContent.includes(format));
  assert.ok(h.escaped.textContent.includes('\\u'));assert.equal(JSON.parse(h.escaped.textContent),text);
  h.confirm.handlers.click();assert.deepEqual(h.sent,[{text,owner:1}]);
 }
});
test('literal format escapes remain distinct and normal multilingual text remains readable',()=>{
 const h=harness(),text='literal \\u202e actual \u202e 中文 עברית العربية 👩‍💻\n';h.offer(text);
 assert.ok(h.escaped.textContent.includes('literal \\\\u202e actual \\u202e'));
 assert.ok(h.escaped.textContent.includes('中文 עברית العربية'));assert.ok(h.escaped.textContent.includes('👩\\u200d💻'));
 assert.equal(JSON.parse(h.escaped.textContent),text);
});
test('format review still obeys input bound cancellation and stale ownership',()=>{
 const text='\u202e'.repeat(1365)+'\n',h=harness();h.offer(text);
 assert.equal(JSON.parse(h.escaped.textContent),text);assert.ok(h.escaped.textContent.length<=6*4096+2);
 h.cancel.handlers.click();assert.equal(h.escaped.textContent,'');h.confirm.handlers.click();assert.deepEqual(h.sent,[]);
 h.offer(text);h.setEpoch(2);h.confirm.handlers.click();assert.deepEqual(h.sent,[]);
 h.offer(text+'x');assert.equal(h.errors.length,1);assert.equal(h.escaped.textContent,'');
});
test('single-line format characters retain existing direct paste policy',()=>{
 const h=harness(),text='עברית\u202e\u200d';h.offer(text);assert.deepEqual(h.sent,[{text,owner:1}]);assert.equal(h.panel.hidden,true);
});

function focusHarness(options,document={activeElement:null}){
 const h=harness(options,document);let focused=0;
 const origin={isConnected:true,focus(){focused++;document.activeElement=this;}};
 h.panel.contains=target=>[h.preview,h.escaped,h.confirm,h.cancel,h.lineOnly].includes(target);
 return {...h,document,origin,focused:()=>focused};
}
function menuHarness(read,onReading){
 const h=focusHarness(),el=()=>({handlers:{},addEventListener(name,fn){this.handlers[name]=fn;}});
 const canvas=el(),button=Object.assign(el(),{hidden:true,style:{},offsetWidth:80,offsetHeight:30,
  ownerDocument:h.document,focus(){h.cancelReads();h.document.activeElement=this;}});
 h.document.defaultView={innerWidth:400,innerHeight:300};
 h.bindMenu({canvas,button,origin:h.origin,available:()=>true,read,onReading});
 const open=(extra={})=>canvas.handlers.contextmenu({clientX:395,clientY:297,preventDefault(){},...extra});
 return {...h,button,open};
}
test('canvas Paste respects application mouse ownership, explicit choice and multiline review',async()=>{
 let reads=0;
 const h=menuHarness(async()=>({kind:'text',text:++reads===1?'粘贴':'a\n  b'}));
 h.open({defaultPrevented:true});assert.equal(h.button.hidden,true);
 h.open();assert.deepEqual(h.button.style,{left:'320px',top:'270px'});
 h.button.handlers.keydown({key:'Escape',preventDefault(){}});
 assert.equal(h.button.hidden,true);assert.equal(reads,0);assert.equal(h.document.activeElement,h.origin);
 h.open();await h.button.handlers.click();
 assert.deepEqual(h.sent,[{text:'粘贴',owner:1}]);assert.equal(h.document.activeElement,h.origin);
 h.open();await h.button.handlers.click();
 assert.equal(h.sent.length,1);assert.equal(h.panel.hidden,false);
 h.confirm.handlers.click();assert.deepEqual(h.sent.at(-1),{text:'a\n  b',owner:1});
});
test('a delayed menu read cannot follow focus or a new terminal session',async()=>{
 for(const cancel of [h=>h.button.handlers.blur(),h=>h.setEpoch(2),h=>h.reset(),h=>h.cancelReads()]){
  let finish,reads=0;
  const h=menuHarness(()=>new Promise(resolve=>{reads++;finish=resolve;}));
  h.open();const pending=h.button.handlers.click();await h.button.handlers.click();
  assert.equal(reads,1);cancel(h);finish({kind:'text',text:'stale'});await pending;
  assert.deepEqual(h.sent,[]);assert.equal(h.panel.hidden,true);assert.equal(h.focused(),0);
 }
});
test('only the active Paste menu read blocks Send command, even when an old reply arrives first',async()=>{
 const finish=[],states=[];
 const h=menuHarness(()=>new Promise(resolve=>finish.push(resolve)),value=>states.push(value));
 h.open();assert.equal(h.buttonPermit()(),true);
 const first=h.button.handlers.click();
 const press=h.startButtonPress();
 assert.equal(h.buttonPermit(),null);
 h.button.handlers.keydown({key:'Escape',preventDefault(){}});
 assert.equal(press(),false);
 assert.equal(h.buttonPermit()(),true);
 h.open();const second=h.button.handlers.click();
 finish[0]({kind:'text',text:'stale'});await first;
 assert.deepEqual(states,[true,false,true]);
 assert.equal(h.buttonPermit(),null);assert.deepEqual(h.sent,[]);
 finish[1]({kind:'text',text:'中文'});await second;
 assert.deepEqual(states,[true,false,true,false]);
 assert.deepEqual(h.sent,[{text:'中文',owner:1}]);
 assert.equal(h.buttonPermit()(),true);
});
test('confirm and cancel restore the originating terminal focus only after explicit review action',()=>{
 for(const action of ['confirm','cancel']){
  const h=focusHarness();h.offer('review\n',h.origin);h.document.activeElement=h[action];h[action].handlers.click();
  assert.equal(h.focused(),1);assert.equal(h.document.activeElement,h.origin);assert.equal(h.sent.length,action==='confirm'?1:0);
  h[action].handlers.click();assert.equal(h.focused(),1);
 }
});
test('review never steals unrelated focus or focuses detached and stale session targets',()=>{
 for(const change of [h=>{h.document.activeElement={};},h=>{h.origin.isConnected=false;},h=>h.setEpoch(2),h=>h.setEpoch(null)]){
  const h=focusHarness();h.offer('review\n',h.origin);h.document.activeElement=h.confirm;change(h);h.confirm.handlers.click();assert.equal(h.focused(),0);
 }
 const h=focusHarness();h.offer('review\n',h.origin);h.document.activeElement=h.cancel;h.reset();assert.equal(h.focused(),0);h.cancel.handlers.click();assert.equal(h.focused(),0);
});
test('replacement review restores only its own origin and direct paste never changes focus',()=>{
 const h=focusHarness();let otherFocus=0;const other={isConnected:true,focus(){otherFocus++;}};
 h.offer('direct',h.origin);assert.equal(h.focused(),0);
 h.offer('old\n',h.origin);h.offer('new\n',other);h.document.activeElement=h.confirm;h.confirm.handlers.click();
 assert.equal(h.focused(),0);assert.equal(otherFocus,1);assert.equal(h.sent.at(-1).text,'new\n');
});

function reviewKey(h,extra={}){
 let prevented=0,stopped=0;
 h.panel.handlers.keydown({key:'Escape',target:h.preview,preventDefault(){prevented++;},stopPropagation(){stopped++;},...extra});
 return {prevented,stopped};
}
test('Escape cancels focused paste review once without sending and restores its origin',()=>{
 const h=focusHarness();h.offer('review\n',h.origin);h.document.activeElement=h.preview;
 assert.deepEqual(reviewKey(h),{prevented:1,stopped:1});
 assert.equal(h.panel.hidden,true);assert.equal(h.preview.value,'');assert.equal(h.escaped.textContent,'');
 assert.equal(h.focused(),1);h.confirm.handlers.click();assert.deepEqual(h.sent,[]);
 assert.deepEqual(reviewKey(h),{prevented:0,stopped:0});assert.equal(h.focused(),1);
});
test('review Escape leaves composing handled modified and outside key events alone',()=>{
 for(const extra of [{isComposing:true},{keyCode:229},{defaultPrevented:true},{ctrlKey:true},{altKey:true},{shiftKey:true},{metaKey:true},{key:'Enter'},{target:{}}]){
  const h=focusHarness();h.offer('review\n',h.origin);h.document.activeElement=h.preview;
  assert.deepEqual(reviewKey(h,extra),{prevented:0,stopped:0});assert.equal(h.panel.hidden,false);assert.equal(h.focused(),0);
  h.confirm.handlers.click();assert.deepEqual(h.sent,[{text:'review\n',owner:1}]);
 }
});
test('Escape discards stale review without moving focus to old session',()=>{
 for(const epoch of [2,null]){
  const h=focusHarness();h.offer('review\n',h.origin);h.document.activeElement=h.preview;h.setEpoch(epoch);
  assert.deepEqual(reviewKey(h),{prevented:1,stopped:1});assert.equal(h.panel.hidden,true);assert.equal(h.focused(),0);assert.deepEqual(h.sent,[]);
 }
});

test('plain Escape at the still-focused origin cancels review without moving focus',()=>{
 const h=focusHarness();h.document.activeElement=h.origin;h.offer('review\n',h.origin);
 let prevented=0,stopped=0;
 assert.equal(h.handleOriginKey({key:'Escape',target:h.origin,currentTarget:h.origin,preventDefault(){prevented++;},stopPropagation(){stopped++;}}),true);
 assert.equal(prevented,1);assert.equal(stopped,1);assert.equal(h.panel.hidden,true);assert.equal(h.focused(),0);
 h.confirm.handlers.click();assert.deepEqual(h.sent,[]);
});
test('origin dismissal preserves modifiers IME focus and epoch ownership',()=>{
 for(const change of [e=>e.isComposing=true,e=>e.keyCode=229,e=>e.defaultPrevented=true,e=>e.ctrlKey=true,e=>e.altKey=true,e=>e.shiftKey=true,e=>e.metaKey=true,e=>e.getModifierState=()=>true,e=>e.key='ArrowUp',e=>e.target={},e=>e.currentTarget={}]){
  const h=focusHarness();h.document.activeElement=h.origin;h.offer('review\n',h.origin);
  const e={key:'Escape',target:h.origin,currentTarget:h.origin,preventDefault(){assert.fail('consumed');},stopPropagation(){assert.fail('stopped');}};change(e);
  assert.equal(h.handleOriginKey(e),false);assert.equal(h.panel.hidden,false);assert.deepEqual(h.sent,[]);
 }
 for(const change of [h=>h.document.activeElement={},h=>h.setEpoch(2),h=>h.setEpoch(null)]){
  const h=focusHarness();h.document.activeElement=h.origin;h.offer('review\n',h.origin);change(h);
  assert.equal(h.handleOriginKey({key:'Escape',target:h.origin,currentTarget:h.origin}),false);assert.equal(h.panel.hidden,false);
 }
});

test('Tab enters a pending review through preview or cancel without sending text',()=>{
 for(const [shiftKey,key] of [[false,'Tab'],[true,'Tab'],[true,'Unidentified']]){
  const h=focusHarness();h.document.activeElement=h.origin;
  const control=shiftKey?h.cancel:h.preview;
  control.focus=()=>{h.document.activeElement=control;};
  let prevented=0,stopped=0;
  const event={key,code:'Tab',shiftKey,target:h.origin,currentTarget:h.origin,
   preventDefault(){prevented++;},stopPropagation(){stopped++;}};
  assert.equal(h.handleOriginKey(event),false);
  h.offer('review\n',h.origin);
  for(const modified of [{ctrlKey:true},{altKey:true},{metaKey:true},{defaultPrevented:true},{isComposing:true},
                         {keyCode:229},{getModifierState:()=>true},{key:'Unidentified',code:'KeyQ'}]){
   assert.equal(h.handleOriginKey({...event,...modified}),false);
  }
  assert.equal(h.handleOriginKey(event),true);
  assert.equal(h.document.activeElement,control);
  assert.equal(h.handleOriginKey(event),false,'the old origin no longer owns the keyboard');
  assert.equal(prevented,1);assert.equal(stopped,1);
  assert.equal(h.panel.hidden,false);assert.deepEqual(h.sent,[]);
  assert.deepEqual(reviewKey(h,{key:'Tab',target:control}),{prevented:0,stopped:0});
 }
});

test('refused paste absorbs an adjacent Return and its repeats without stealing releases or a fresh command',()=>{
 for(const bad of ['', '\x01', 'x'.repeat(4097), null]){
  const h=harness();
  let prevented=0;
  const enter={key:'Enter',preventDefault(){prevented++;}};
  h.guardSubmit();
  if (bad!==null)h.offer(bad);
  assert.equal(h.handleOriginKey({key:'Control'}),false);
  assert.equal(h.handleOriginKey(enter),true);
  assert.equal(h.handleOriginKey({...enter,repeat:true}),true);
  assert.equal(h.handleOriginKey(enter),false);
  assert.equal(prevented,2);
  assert.deepEqual(h.sent,[]);
  h.offer('');
  h.offer('中文');
  assert.equal(h.handleOriginKey(enter),false);
  assert.deepEqual(h.sent,[{text:'中文',owner:1}]);
  h.offer('');
  h.setEpoch(2);
  assert.equal(h.handleOriginKey(enter),false);
 }
});
test('pending multiline review never submits the draft on Return and does not intercept IME confirmation',()=>{
 const h=focusHarness();h.document.activeElement=h.origin;
 const event={currentTarget:h.origin,target:h.origin,key:'Enter',preventDefault(){}};
 h.offer('a\nb',h.origin);
 assert.equal(h.handleOriginKey({...event,isComposing:true}),false);
 assert.equal(h.handleOriginKey(event),true);
 assert.equal(h.panel.hidden,false);assert.deepEqual(h.sent,[]);
 h.cancel.handlers.click();
 assert.equal(h.handleOriginKey(event),false);
});

test('a held Return cannot follow review actions or Escape into a shell draft',()=>{
 for(const action of ['cancel','confirm','lineOnly','escape']){
  const held=[];
  const h=focusHarness({holdKey:event=>held.push(event.key)});
  h.offer('echo ok\r\n',h.origin);
  const enter={key:'Enter',target:h.origin,currentTarget:h.origin,preventDefault(){}};
  if(action==='escape'){
   h.document.activeElement=h.origin;
   assert.equal(h.handleOriginKey(enter),true);
   h.handleOriginKey({...enter,key:'Escape',stopPropagation(){}});
   assert.deepEqual(held,['Enter','Escape']);
  }else{
   h.document.activeElement=h[action];
   assert.equal(reviewKey(h,{target:h[action],key:'Enter'}).prevented,0);
   assert.deepEqual(held,['Enter']);
   h[action].handlers.click();
  }
  assert.equal(h.document.activeElement,h.origin);
  assert.equal(h.handleOriginKey({...enter,repeat:true}),true);
  assert.equal(h.handleOriginKey({...enter,repeat:true,isComposing:true}),false);
  assert.equal(h.handleOriginKey(enter),false);
 }
});

test('a Return queued before a rejected native paste consumes only that press and its repeats',async()=>{
 for(const value of [null,{kind:'too_large'},{kind:'empty'},{kind:'text',text:'\x1b'},{kind:'text',text:''}]){
  for(const delay of [20,1500]){
   let time=0;
   const h=harness({now:()=>time});
   const read=h.readNative(Promise.resolve(value),null,false);
   const permit=h.submitPermit();
   assert.equal(await read(),null);
   assert.equal(permit(),false);
   time+=delay;
   const enter={key:'Enter',preventDefault(){}};
   if(delay>750)assert.equal(h.handleOriginKey({...enter,repeat:true}),true);
   assert.equal(h.handleOriginKey(enter),false);
   assert.equal(h.errors.length,1);
   assert.deepEqual(h.sent,[]);
  }
 }
});

test('Send command keeps the adjacent-click guard after a refused paste',async()=>{
 let time=0;
 const h=harness({now:()=>time});
 const consume=h.readNative(Promise.resolve({kind:'too_large'}),null,false);
 const permit=h.buttonPermit();
 assert.equal(await consume(),null);
 assert.equal(permit(),false);
 assert.equal(h.buttonPermit(),null);
 time=751;
 assert.equal(h.buttonPermit()(),true);
 h.offer('one\ntwo');
 assert.equal(h.buttonPermit(),null);
 h.cancel.handlers.click();
 assert.equal(h.buttonPermit()(),true);
 h.offer('\x01');
 assert.equal(h.buttonPermit(),null);
 h.offer('next');
 assert.equal(h.buttonPermit()(),true);
});

test('a pointer press retains the original clipboard decision past cancellation or the refusal timeout',async()=>{
 for(const outcome of ['accepted','refused','cancelled','replacement']){
  let now=0;
  const h=harness({now:()=>now});
  const consume=h.readNative(Promise.resolve(outcome==='refused'?{kind:'too_large'}:{kind:'text',text:'one'}),null);
  const press=h.startButtonPress();
  assert.equal(press(),true,'a click can still queue behind this same pending read');
  if(outcome==='cancelled')h.cancelReads();
  if(outcome==='replacement')h.offer('two');
  await consume();
  now=1000;
  assert.equal(press(),outcome==='accepted');
  assert.equal(h.startButtonPress()(),true);
 }
});

test('a new clipboard read invalidates a held press even after both replies',async()=>{
 for(const next of [{kind:'text',text:'second'},{kind:'too_large'}]){
  let now=0;
  const h=harness({now:()=>now});
  const before=h.startButtonPress();
  const first=h.readNative(Promise.resolve({kind:'text',text:'first'}),null);
  const during=h.startButtonPress();
  await first();
  assert.equal(before(),false);
  assert.equal(during(),true);
  await h.readNative(Promise.resolve(next),null)();
  now=1000;
  assert.equal(during(),false);
  assert.equal(h.startButtonPress()(),true);
 }
});

test('Send command waits for the final guarded image receipt',async()=>{
 for(const accepted of [true,false]){
  const h=harness();
  const consume=h.readNative(Promise.resolve({kind:'text',text:'fixture',image_generation:'2'}),null);
  const queued=h.buttonPermit();
  const paste=await consume();
  const during=h.buttonPermit();
  assert.equal(queued(),false);
  assert.equal(during(),false);
  paste.finishImage(accepted);
  assert.equal(queued(),accepted);
  assert.equal(during(),accepted);
 }
});

test('Escape at the original terminal cancels delayed clipboard delivery and its queued Return',async()=>{
 for(const reply of [{kind:'text',text:'中文'},{kind:'text',text:'中文\n'},{kind:'image'}]){
  const h=focusHarness();h.document.activeElement=h.origin;
  const read=h.readNative(Promise.resolve(reply),h.origin),permit=h.submitPermit();
  const key={key:'Escape',target:h.origin,currentTarget:h.origin,preventDefault(){},stopPropagation(){}};
  for(const extra of [{isComposing:true},{keyCode:229},{shiftKey:true},{target:{}}])
   assert.equal(h.handleOriginKey({...key,...extra}),false);
  assert.equal(h.handleOriginKey(key),true);
  assert.equal(await read(),null);
  assert.equal(permit(),false);
  assert.equal(h.panel.hidden,true);
  assert.deepEqual(h.sent,[]);
  assert.deepEqual(await h.readNative(Promise.resolve({kind:'text',text:'next'}),h.origin)(),{kind:'text',text:'next'});
 }
});

test('a cancelled or timed out paste blocks held Return after refocus but accepts the next press',async()=>{
 for(const blur of [false,true]){
  let now=0;
  const h=harness({now:()=>now});
  const read=h.readNative(Promise.reject(Error('Clipboard read timed out.')),null);
  const permit=h.submitPermit();
  if(blur){h.cancelReads();h.cancelReads();}
  assert.equal(await read(),null);
  assert.equal(permit(),false);
  now+=1500;
  const enter={key:'Enter',preventDefault(){}};
  assert(h.handleOriginKey({...enter,repeat:true}));
  assert(!h.handleOriginKey(enter));
 }
});

test('held preview keys and IME confirmation never follow focus into a paste action or the terminal',()=>{
 for(const [key,code] of [['ArrowDown','ArrowDown'],['Tab','Tab'],['Enter','Enter'],['Process','NumpadEnter']]){
  const hooks={},doc={defaultView:{addEventListener(name,fn){hooks[name]=fn;}}};
  const h=focusHarness({},doc);
  const target=key==='Process'?h.confirm:h.preview;
  doc.activeElement=target;
  h.offer('中文\n',h.origin);
  const enter=code.endsWith('Enter');
  const original={key,code,target,currentTarget:h.panel,shiftKey:enter,isComposing:key==='Process'};
  assert.equal(reviewKey(h,original).prevented,0);
  const blocked=(target,repeat)=>{
   const next={key:enter?'Enter':key,code,target,repeat,preventDefault(){this.defaultPrevented=true;},stopPropagation(){}};
   hooks.keydown(next);
   return !!next.defaultPrevented;
  };
  if(!enter)assert(!blocked(target,true));
  if(enter)hooks.keyup({key:'Shift',code:'ShiftLeft'});
  if(key==='Process')assert(blocked(h.confirm,false));
  else reviewKey(h);
  assert(blocked(h.origin,!enter));
  hooks.keyup(original);
  assert(!blocked(h.origin,false));
 }
});

test('Tab starts each readonly review at the first line without changing the payload',()=>{
 const h=harness(),focus=[],selection=[];
 h.preview.focus=()=>focus.push('preview');
 h.preview.setSelectionRange=(start,end)=>selection.push([start,end,h.preview.value]);
 const text='Text with an intentionally long line. '.repeat(80)+'\r\nLast.';
 h.offer(text);
 assert.deepEqual(selection,[[0,0,text]]);
 assert.deepEqual(focus,[]);
 h.confirm.handlers.click();
 assert.equal(h.sent.length,1);
 assert.equal(h.sent[0].text,text);
 h.offer('Replacement\n');
 assert.deepEqual(selection.at(-1),[0,0,'Replacement\n']);
});

test('escaped original distinguishes invisible Unicode, blank glyphs and nonstandard spaces',()=>{
 const h=harness();
 for(const cp of [0x034f,0xfe0f,0xe0100,0x115f,0x3164,0x2800,0xa0,0x2007,0x3000]){
  const ch=String.fromCodePoint(cp),distinct=new Set();
  for(const text of ['note'+ch+'book\r\n','notebook'+ch+'\r\n']){
   h.offer(text);
   assert.equal(h.preview.value,text);
   assert.equal(h.escaped.textContent.includes(ch),false);
   assert.match(h.escaped.textContent,/\\u/);
   assert.equal(JSON.parse(h.escaped.textContent),text);
   assert.match(h.warning.textContent,/hidden characters/);
   assert.equal(h.lineOnly.hidden,true);
   distinct.add(h.escaped.textContent);
   h.confirm.handlers.click();
   assert.equal(h.sent.at(-1).text,text);
  }
  assert.equal(distinct.size,2);
  const single='note'+ch+'book';
  h.offer(single);
  assert.equal(h.panel.hidden,true);
  assert.equal(h.sent.at(-1).text,single);
 }
 const readable='  Note  中文  \n';
 h.offer(readable);
 assert.equal(h.escaped.textContent,JSON.stringify(readable));
 assert.doesNotMatch(h.warning.textContent,/hidden characters/);
 assert.equal(h.lineOnly.hidden,false);
});

test('inline prompts reveal the preview only when the originating input retains focus',()=>{
 const h=harness(),origin={},seen=[];
 h.panel.ownerDocument={activeElement:origin};
 h.preview.scrollIntoView=options=>seen.push(options);
 h.offer('First\nSecond',origin);
 assert.deepEqual(seen,[{block:'nearest',inline:'nearest'}]);
 h.panel.ownerDocument.activeElement={};
 h.offer('Replaced\n',origin);
 h.offer('No origin\n');
 assert.equal(seen.length,1);
 assert.equal(h.sent.length,0);
});

test('the Paste menu leaves IME and handled keys alone and waits for a fresh activation',async()=>{
 let reads=0;
 const h=menuHarness(async()=>{reads++;return {kind:'text',text:'first\nsecond'};});
 h.open();
 function stroke(key,extra={}){
  const event={key,code:key,preventDefault(){this.defaultPrevented=true;},...extra};
  h.button.handlers.keydown(event);
  return event;
 }
 for(const props of [{isComposing:true},{keyCode:229},{defaultPrevented:true},{repeat:true}]){
  stroke('Escape',props);
  assert.equal(h.button.hidden,false);
 }
 assert.equal(stroke('Enter',{repeat:true}).defaultPrevented,true);
 assert.ok(!stroke('ArrowLeft').defaultPrevented);
 assert.equal(reads,0);
 assert.ok(!stroke('Enter').defaultPrevented);
 await h.button.handlers.click();
 assert.equal(reads,1);
 assert.equal(h.panel.hidden,false);
 assert.deepEqual(h.sent,[]);
 h.confirm.handlers.click();
 assert.deepEqual(h.sent,[{text:'first\nsecond',owner:1}]);
});

test('Workspace and Vim keep held review actions out of the returning input without terminal shortcuts',()=>{
 for(const action of ['escape','confirm','cancel','origin']){
  const hooks={};
  const doc={activeElement:null,defaultView:{addEventListener(name,fn){hooks[name]=fn;}}};
  const h=focusHarness({},doc);
  const target=action==='escape'?h.preview:h[action];
  doc.activeElement=target;
  h.offer('first\nsecond',h.origin);
  const key=action==='escape'||action==='origin'?'Escape':'Enter';
  const original={key,code:key,target,currentTarget:target,shiftKey:key==='Enter',
    preventDefault(){this.defaultPrevented=true;},stopPropagation(){}};
  if(action==='origin')assert.ok(h.handleOriginKey(original));
  else reviewKey(h,original);
  if(key==='Enter')target.handlers.click();
  assert.equal(doc.activeElement,h.origin);
  const repeats=(extra={})=>{
   const event={...original,defaultPrevented:false,currentTarget:doc.defaultView,target:h.origin,...extra};
   hooks.keydown(event);
   return event.defaultPrevented;
  };
  assert.ok(repeats({repeat:true}));
  hooks.keyup({key:'Shift',code:'ShiftLeft'});
  assert.ok(repeats({repeat:false,shiftKey:false}));
  hooks.keyup(original);
  assert.ok(!repeats({shiftKey:false}));
  assert.equal(h.sent.length,action==='confirm'?1:0);
 }
});
