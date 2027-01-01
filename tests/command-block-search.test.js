import test from 'node:test';
import assert from 'node:assert/strict';
import {installBlockSearch,validateBlockHit} from '../web/command-block-search.js';
import {freezeBlockMatches} from '../web/command-match-preview.js';

test('search and frozen previews reach the end of long output without raising command limits',()=>{
  const text='x\n'.repeat(60000)+'完成';
  const record={sequence:'7',revision:'a'.repeat(64)};
  const hit={record,label:'seq',surface:'output',text:'完成',start:120000,end:120002,bookmarked:false};
  const [match]=freezeBlockMatches([validateBlockHit(hit)],()=>({...record,output:{kind:'text',text}}));
  assert.deepEqual([match.line,match.column],[60001,1]);
  assert.throws(()=>validateBlockHit({...hit,surface:'command'}));
  assert.throws(()=>validateBlockHit({...hit,start:262143,end:262145}));
});

test('frozen preview distinguishes repeated literal occurrences, Unicode columns and source surfaces',()=>{
  const record={sequence:'7',revision:'a'.repeat(64),command:'echo YES',
    output:{kind:'text',text:'🧪文 YES yes\nYES'}};
  const hit=(start,text='YES',surface='output')=>({
    record:{sequence:record.sequence,revision:record.revision},start,end:start+text.length,text,surface,
  });
  const hits=[hit(5,'YES','command'),hit(4),hit(8,'yes'),hit(12)];
  const rows=freezeBlockMatches(hits,()=>record);
  assert.deepEqual(rows.map(row=>[row.line,row.column]),[[1,6],[1,4],[1,8],[2,1]]);
  assert.notEqual(rows[0].group,rows[1].group);
  assert.equal(rows[1].group,rows[3].group);
  assert.equal(rows[1].group.matches.length,3);
  for(const stale of [undefined,{...record,revision:'b'.repeat(64)},
    {...record,output:{kind:'byte_limit'}},{...record,output:{kind:'text',text:'other'}}]){
    assert.throws(()=>freezeBlockMatches(hits,()=>stale));
  }
  assert.throws(()=>freezeBlockMatches([hit(4),hit(4)],()=>record));
  assert.throws(()=>freezeBlockMatches([hit(4),hit(8)],()=>record));
});

function fixture(config={}) {
  let focused=null;const ranges=[],calls=[];
  const el = () => ({
    value: '', disabled: true, tabIndex:0, children: [], events: {},dataset:{},
    addEventListener(name, fn) { this.events[name] = fn; },
    replaceChildren(...children) { this.children = children; },
    append(item) { this.children.push(item); },
    contains(item) { return item === this || this.children.some(child => child.contains(item)); },
    click() { return this.events.click?.(); },
    focus() { focused=this; },
    setAttribute(name,value){this[name]=value;},
    setSelectionRange(start, end) { this.selection = [start, end]; },
    scrollIntoView() {},
  });
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, el());
    return elements.get(id);
  };
  const status = get('#command-block-search-status');
  const form = get('#command-block-search'), input = get('#command-block-query');
  input.select=()=>input.setSelectionRange(0,input.value.length);
  form.append(input);
  const panel = get('#command-block-panel');
  const prev = get('#command-block-match-previous'), next = get('#command-block-match-next');
  const textareas = [null, el(), el()];
  textareas[1].value = '😀 word'; textareas[2].value = 'word twice';
  const hits = [1, 2].map((sequence, index) => ({
    record: {sequence:String(sequence),revision:'a'.repeat(64)}, surface: 'output', text:'word',bookmarked:false,start: index ? 0 : 3,
    end: index ? 4 : 7, label: 'word',
  }));
  let owner = config.owner??{session:'source',epoch:1,generation:1}, scans = 0;
  const document={events:{},addEventListener(name,fn){this.events[name]=fn;},
    querySelector:get,createElement:el,createTreeWalker:target=>{let used=false;return {nextNode(){if(used)return null;used=true;return target.firstChild;}};},
    createRange:()=>({setStart(node,offset){this.start=offset;},setEnd(node,offset){this.end=offset;}}),
    getSelection:()=>({removeAllRanges(){},addRange(range){ranges.push([range.start,range.end]);}})};
  const controller=installBlockSearch(document, {
    getOwner: () => owner,
    scan: async (...args) => { scans++;calls.push(args);return config.scan?config.scan(...args):{hits,scanIncomplete:true,capped:false}; },
    cardFor: config.cardFor??(({sequence}) => ({querySelector: () => textareas[sequence]})),
    recordFor:config.recordFor,onBookmark:config.onBookmark,onRefresh:config.onRefresh,onClose:config.onClose,
  });
  const search = async (query='word') => {
    input.value = query;
    await form.events.submit({preventDefault() {}});
  };
  const press = (target, changes = {}) => {
    const event = {target, key: 'F3', defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, ...changes};
    panel.events.keydown(event);
    return event.defaultPrevented;
  };
  return {status, search, press, form,controller,get,document,ranges,calls,hits,focus:()=>focused,scans: () => scans, input, textareas, prev, next, changeOwner: next => owner = next??{},
    results: get('#command-block-matches')};
}

test('walk available command block hits without replaying search or wrapping', async () => {
  const f = fixture();
  await f.search();
  assert.equal(f.prev.disabled, true);
  assert.equal(f.next.disabled, false);
  f.next.click();
  assert.deepEqual(f.textareas[1].selection, [3, 7]);
  assert.match(f.status.textContent, /Match 1 of 2.*scan limit/);
  f.next.click();
  assert.deepEqual(f.textareas[2].selection, [0, 4]);
  assert.equal(f.next.disabled, true);
  assert.equal(f.prev.disabled, false);
  f.prev.click();
  assert.match(f.status.textContent, /Match 1 of 2/);
  assert.equal(f.scans(), 1);
});

test('direct hit click updates navigation, and a changed query or owner retires selection', async () => {
  const f = fixture();
  await f.search();
  f.results.children[1].children[0].click();
  assert.equal(f.next.disabled, true);
  assert.equal(f.prev.disabled, false);
  f.changeOwner();
  f.prev.click();
  assert.equal(f.textareas[1].selection, undefined);
  f.input.events.input();
  assert.equal(f.next.disabled, true);
  assert.equal(f.prev.disabled, true);
});

test('a stale rendered hit keeps navigation without selecting unrelated text', async () => {
  const f = fixture();
  await f.search();
  f.textareas[1].value = 'unrelated';
  f.next.click();
  assert.equal(f.textareas[1].selection, undefined);
  assert.match(f.status.textContent, /Refresh blocks/);
  f.next.click();
  assert.deepEqual(f.textareas[2].selection, [0, 4]);
});

test('F3 and Shift+F3 walk the owned hits from both query and selected output without wrapping', async () => {
  const f = fixture();
  assert.equal(f.press(f.input), false);
  await f.search();
  assert.equal(f.press(f.input), true);
  assert.deepEqual(f.textareas[1].selection, [3, 7]);
  assert.equal(f.press(f.textareas[1]), true);
  assert.deepEqual(f.textareas[2].selection, [0, 4]);
  assert.equal(f.press(f.textareas[2]), true);
  assert.match(f.status.textContent, /Match 2 of 2/);
  assert.equal(f.press(f.textareas[2], {shiftKey: true}), true);
  assert.match(f.status.textContent, /Match 1 of 2/);
  assert.equal(f.press(f.textareas[1], {shiftKey: true}), true);
  assert.match(f.status.textContent, /Match 1 of 2/);
  assert.equal(f.scans(), 1);
});

test('result shortcuts ignore IME, unrelated controls, modified keys, hidden search and retired owners', async () => {
  const f = fixture();
  await f.search();
  for (const changes of [{isComposing: true}, {keyCode: 229}, {ctrlKey: true}, {altKey: true},
    {metaKey: true}, {key: 'F4'}]) {
    assert.equal(f.press(f.input, changes), false);
  }
  assert.equal(f.press(f.textareas[1]), false);
  assert.equal(f.textareas[1].selection, undefined);
  f.form.hidden = true;
  assert.equal(f.press(f.input), false);
  f.form.hidden = false;
  f.changeOwner();
  assert.equal(f.press(f.input), false);
});

const done=(hits,extra={})=>({hits,scanIncomplete:false,capped:false,scanLimited:false,unavailableOutputs:0,...extra});
const hit=(sequence,text,start=0,surface='output',extra={})=>({record:{sequence:String(sequence),revision:'a'.repeat(64)},
 surface,start,end:start+text.length,text,label:'printf fixture',bookmarked:false,...extra});
const deferred=()=>{let resolve,reject;const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});return {promise,resolve,reject};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('Alt+arrows recall submitted searches with all filters and restore the live draft',async()=>{
 const origin={session:'first',epoch:7,generation:1};
 const f=fixture({owner:origin,scan:async(_owner,query)=>{
   if(query==='[')throw Error('invalid expression');
   return done([]);
 }});
 const scope=f.get('#command-block-scope'),regex=f.get('#command-block-regex'),book=f.get('#command-block-search-bookmarked');
 const step=async(key,extra={})=>{
  const used=f.press(f.input,{key,altKey:true,...extra});await tick();return used;
 };
 scope.value='command';await f.search('same');
 scope.value='output';regex.checked=true;book.checked=true;await f.search('same');
 await f.search('[');
 scope.value='all';regex.checked=false;book.checked=false;
 f.input.value='editing';await f.input.events.input();
 assert.equal(await step('ArrowUp',{isComposing:true}),false);
 assert.equal(await step('ArrowUp'),true);
 assert.deepEqual([f.input.value,scope.value,regex.checked,book.checked],['same','output',true,true]);
 assert.equal(f.calls.at(-1)[2].bookmarked,true);
 assert.equal(await step('ArrowUp'),true);
 assert.deepEqual([f.input.value,scope.value,regex.checked,book.checked],['same','command',false,false]);
 assert.equal(await step('ArrowUp'),false);
 await step('ArrowDown');await step('ArrowDown');
 assert.deepEqual([f.input.value,scope.value,regex.checked,book.checked],['editing','all',false,false]);
 f.controller.suspend();f.changeOwner({session:'second',epoch:7,generation:1});f.controller.setAvailable(true);
 assert.equal(f.input.value,'');assert.equal(await step('ArrowUp'),false);
 f.controller.suspend();f.changeOwner({...origin,generation:2});f.controller.setAvailable(true);
 assert.equal(f.input.value,'editing');assert.equal(await step('ArrowUp'),true);
 f.controller.forget(origin);f.controller.setAvailable(true);
 assert.equal(f.input.value,'');assert.equal(await step('ArrowUp'),false);
});

test('matcher filters are always explicit and returned exact text selects each case-folded or regex occurrence',async()=>{
 const hits=[hit(1,'WORD',3),hit(1,'word',8)],f=fixture({scan:async()=>done(hits)});
 f.textareas[1].value='😀 WORD word';f.get('#command-block-regex').checked=true;
 f.get('#command-block-scope').value='output';f.get('#command-block-search-failed').checked=true;
 await f.search('(?i)word');
 assert.deepEqual(f.calls[0][2],{matchCase:false,regex:true,wholeWord:false,scope:'output',failed:true,bookmarked:false});
 f.next.click();assert.deepEqual(f.textareas[1].selection,[3,7]);
 f.next.click();assert.deepEqual(f.textareas[1].selection,[8,12]);assert.equal(f.next.disabled,true);
 assert.equal(f.results.children[1].children[0]['aria-current'],'true');
});

test('repeated matches show the preview’s Unicode coordinates without borrowing stale text',async()=>{
 const text='🧪文 A A\n A';
 const hits=[hit(1,'A',4),hit(1,'A',6),hit(1,'A',9),hit(2,'A',0),hit(2,'A',1)];
 const reads=[];
 const f=fixture({scan:async()=>done(hits),recordFor:record=>{
  reads.push(record.sequence);
  return record.sequence==='1'?{...record,output:{kind:'text',text}}:null;
 }});
 f.textareas[1].value=text;
 await f.search('A');
 const labels=f.results.children.map(item=>item.children[0].textContent);
 assert.match(labels[0],/^Output · #1 .*Line 1 · Column 4.*printf fixture/);
 assert.match(labels[1],/Line 1 · Column 6/);
 assert.match(labels[2],/Line 2 · Column 2/);
 assert.doesNotMatch(labels[3],/Line/);
 assert.deepEqual(reads,['1','2']);
 f.press(f.input);
 assert.match(f.status.textContent,/Match 1 of 5.*Line 1 · Column 4/);
 f.results.children[3].children[0].click();
 assert.match(f.status.textContent,/Refresh blocks/);
});

test('500 results from one log share one source lookup and remain distinct without the result index',async()=>{
 const text='x\n'.repeat(60000),hits=Array.from({length:500},(_,i)=>hit(1,'x',i*240));
 let reads=0;
 const f=fixture({scan:async()=>done(hits),onBookmark:()=>{},recordFor:record=>{
  reads++;
  return {...record,output:{kind:'text',text}};
 }});
 await f.search('x');
 const labels=f.results.children.map(item=>item.children[0].textContent.replace(/ · \d+$/,''));
 assert.equal(new Set(labels).size,500);
 assert.match(labels.at(-1),/Line 59881 · Column 1/);
 const bookmarks=f.results.children.map(item=>item.children[1]['aria-label']);
 assert.equal(new Set(bookmarks).size,500);
 assert.equal(bookmarks.at(-1),'Bookmark command #1 · Line 59881 · Column 1');
 assert.equal(reads,1);
});

test('one active scan plus latest queued intent bounds burst input and option changes',async()=>{
 const jobs=[],f=fixture({scan:(owner,query,options)=>{const job=deferred();jobs.push({query,options,...job});return job.promise;}});
 const first=f.search('one');await tick();assert.equal(jobs.length,1);
 f.input.value='two';const second=f.input.events.input();
 f.input.value='three';const third=f.input.events.input();
 f.get('#command-block-whole-word').checked=true;const latest=f.get('#command-block-whole-word').events.change();
 assert.equal(jobs.length,1);jobs[0].resolve(done([hit(1,'one')]));await tick();
 assert.equal(jobs.length,2);assert.equal(jobs[1].query,'three');assert.equal(jobs[1].options.wholeWord,true);
 f.textareas[1].value='three';jobs[1].resolve(done([hit(1,'three')]));await Promise.all([first,second,third,latest]);
 assert.equal(f.results.children.length,1);f.next.click();assert.deepEqual(f.textareas[1].selection,[0,5]);
});

test('directions typed with a pending query open only the final validated card',async()=>{
 const pending=deferred(),opened=[];
 const f=fixture({scan:()=>pending.promise,cardFor:({sequence})=>{
  opened.push(sequence);return {querySelector:()=>f.textareas[sequence]};
 }});
 f.document.activeElement=f.input;
 const found=f.search();await tick();
 for(const changes of [{key:'ArrowUp'},{key:'F3'},{key:'ArrowDown'},{key:'F3',shiftKey:true},{key:'F3'}]){
  assert.equal(f.press(f.input,changes),true);
 }
 assert.equal(f.scans(),1);assert.deepEqual(opened,[]);
 pending.resolve(done(f.hits));await found;
 assert.deepEqual(opened,['2']);
 assert.deepEqual(f.textareas[2].selection,[0,4]);
 assert.match(f.status.textContent,/Match 2 of 2/);
 assert.equal(f.focus(),null,'selecting from the query never takes keyboard focus');
});

test('pending navigation ends a broad edit delay without duplicating scans',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 t.mock.method(performance,'now',()=>0);
 const broad=Array.from({length:500},(_,i)=>hit(1,'x',i));
 const f=fixture({scan:async(_owner,query)=>done(query==='x'?broad:[hit(1,'word',3)])});
 f.document.activeElement=f.input;
 await f.search('x');
 f.input.value='word';const next=f.input.events.input();
 await tick();assert.equal(f.scans(),1);
 assert.equal(f.results['aria-busy'],'true');
 assert.equal(f.press(f.input,{key:'ArrowDown'}),true);
 await tick();assert.equal(f.scans(),2);
 await next;
 assert.equal(f.results['aria-busy'],'false');
 assert.deepEqual(f.textareas[1].selection,[3,7]);
 t.mock.timers.tick(100);await tick();
 assert.equal(f.scans(),2);
});

test('navigation belongs to the committed IME query and ignores candidate keys',async()=>{
 const pending=deferred(),f=fixture({scan:()=>pending.promise});
 f.document.activeElement=f.input;
 const events=f.input.events;
 events.compositionstart();
 f.input.value='ni';events.input({isComposing:true});
 assert.equal(f.press(f.input,{key:'ArrowUp'}),false);
 assert.equal(f.scans(),0);
 f.input.value='你';
 events.input({isComposing:true});
 const committed=events.compositionend({data:'你'});
 await events.input({isComposing:false});
 assert.equal(f.press(f.input,{key:'ArrowDown',keyCode:229}),false);
 assert.equal(f.press(f.input,{key:'ArrowUp',isComposing:true}),false);
 assert.equal(f.press(f.input,{key:'ArrowDown'}),true);
 f.textareas[1].value='你你';
 pending.resolve(done([hit(1,'你'),hit(1,'你',1)]));await committed;
 assert.deepEqual(f.calls.map(row=>row[1]),['你']);
 assert.deepEqual(f.textareas[1].selection,[0,1]);
});

test('edited, unfocused, invalid and replaced queries cannot apply delayed navigation',async()=>{
 for(const reason of ['edited','blur','focus','owner','generation','suspend','composition','refresh','error','empty']){
  const pending=deferred(),f=fixture({scan:()=>pending.promise});
  f.document.activeElement=f.input;
  const found=f.search();await tick();
  assert.equal(f.press(f.input),true);
  let replacement;
  if(reason==='edited'){f.input.value='next';replacement=f.input.events.input();}
  if(reason==='blur')f.get('#command-block-panel').events.focusout({target:f.input,relatedTarget:f.form});
  if(reason==='focus')f.document.activeElement={};
  if(reason==='owner')f.changeOwner();
  if(reason==='generation')f.changeOwner({session:'source',epoch:1,generation:2});
  if(reason==='suspend')f.controller.suspend();
  if(reason==='composition')f.input.events.compositionstart();
  if(reason==='refresh'){f.controller.invalidateForRefresh();replacement=f.controller.refresh();}
  if(reason==='error')pending.reject(Error('invalid search'));
  else pending.resolve(done(reason==='empty'?[]:f.hits));
  await Promise.all([found,replacement]);
  assert.equal(f.textareas[1].selection,undefined,reason);
  if(['error','empty'].includes(reason))assert.equal(f.press(f.input),false);
 }
});

test('late card failures cannot replace a newer refresh notice or a completed search',async()=>{
 const f=fixture();
 const first=f.controller.invalidateForRefresh();
 const second=f.controller.invalidateForRefresh();
 f.controller.refreshFailed(first,'old failure');
 assert.match(f.status.textContent,/Refreshing/);
 await f.controller.refresh();
 const current=f.status.textContent;
 f.controller.refreshFailed(second,'obsolete failure');
 assert.equal(f.status.textContent,current);
 assert.equal(f.results.children.length,2);
});

test('rapid edits after a broad result retire all old actions and only scan the latest query',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let now=0;
 t.mock.method(performance,'now',()=>now);
 const broad=Array.from({length:500},(_,i)=>hit(1,'x',i));
 const f=fixture({scan:async(_owner,query)=>done(query==='x'?broad:[hit(1,query)])});
 f.textareas[1].value='x'.repeat(500);
 f.input.value='x';await f.input.events.input();
 assert.equal(f.results.children.length,500);
 const stale=f.results.children[0].children[0];
 f.input.value='xy';const replaced=f.input.events.input();
 assert.equal(f.results.children.length,0);
 assert.equal(f.next.disabled,true);
 stale.click();assert.equal(f.textareas[1].selection,undefined);
 t.mock.timers.tick(32);await tick();
 assert.equal(f.scans(),1);
 f.input.value='xyz';const last=f.input.events.input();
 t.mock.timers.tick(47);await tick();
 assert.equal(f.scans(),1);
 assert.equal(f.results['aria-busy'],'true');
 t.mock.timers.tick(1);await Promise.all([replaced,last]);
 assert.deepEqual(f.calls.map(([,query])=>query),['x','xyz']);
 assert.equal(f.results['aria-busy'],'false');
 f.input.value='xy';await f.input.events.input();
 assert.equal(f.scans(),3,'a short list needs no delay');
 f.input.value='x';await f.input.events.input();
 now+=100;
 f.input.value='xy';await f.input.events.input();
 assert.equal(f.scans(),5,'a new burst starts immediately');
});

test('held Backspace keeps the list space until the latest reply, error or Escape',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 t.mock.method(performance,'now',()=>0);
 const broad=Array.from({length:500},(_,i)=>hit(1,'x',i));
 for(const finish of ['empty','error','Escape']){
  const pending=deferred(),f=fixture({scan:(_owner,query)=>query==='xxxxx'?done(broad):pending.promise});
  f.document.activeElement=f.input;
  await f.search('xxxxx');
  const edits=[];
  for(let i=0;i<4;i++){
   f.input.value=f.input.value.slice(1);
   edits.push(f.input.events.input());
   t.mock.timers.tick(32);await tick();
   assert.equal(f.scans(),1);
   assert.equal(f.results.children.length,0);
   assert.equal(f.results['aria-busy'],'true');
  }
  if(finish==='Escape')assert.equal(f.press(f.input,{key:'Escape'}),true);
  else assert.equal(f.press(f.input,{key:'F3'}),true);
  await tick();
  assert.equal(f.scans(),finish==='Escape'?1:2);
  if(finish==='error')pending.reject(Error('failed scan'));
  else pending.resolve(done([]));
  await Promise.all(edits);
  t.mock.timers.tick(100);await tick();
  assert.equal(f.results['aria-busy'],'false');
  assert.equal(f.scans(),finish==='Escape'?1:2);
  if(finish==='error')assert.equal(f.status.textContent,'failed scan');
 }
});

test('submit, option changes, preedit and panel retirement supersede a queued broad search',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 t.mock.method(performance,'now',()=>0);
 const hits=Array.from({length:500},(_,i)=>hit(1,'x',i));
 const f=fixture({scan:async()=>done(hits)});
 const edit=query=>{f.input.value=query;return f.input.events.input();};
 await f.search('x');
 const typed=edit('xy');
 await f.search('xy');await typed;
 assert.equal(f.scans(),2);
 const replaced=edit('xyz');
 await f.get('#command-block-regex').events.change();await replaced;
 assert.equal(f.scans(),3);
 const preedit=edit('xyzz');
 f.input.events.compositionstart();
 t.mock.timers.tick(100);await preedit;
 assert.equal(f.results['aria-busy'],'false');
 assert.equal(f.scans(),3);
 f.input.value='中文';await f.input.events.compositionend({data:'中文'});
 assert.equal(f.scans(),4);
 const retired=edit('中文x');
 f.controller.suspend();f.changeOwner();
 t.mock.timers.tick(100);await retired;await tick();
 assert.equal(f.scans(),4);
 assert.equal(f.results['aria-busy'],'false');
 assert.equal(f.results.children.length,0);
});

test('IME preedit retires old hits and waits for a single committed search across refreshes',async()=>{
 const f=fixture(),events=f.input.events;
 await f.search();
 const stale=f.results.children[0].children[0];
 events.compositionstart();
 assert.equal(f.results.children.length,0);
 for(const value of ['z','zhong','中']){
  f.input.value=value;
  await events.input({isComposing:true});
 }
 stale.click();
 assert.equal(f.textareas[1].selection,undefined);
 assert.equal(f.press(f.input,{key:'ArrowUp'}),false);
 f.controller.invalidateForRefresh();
 await f.controller.refresh();
 await f.form.events.submit({preventDefault(){}});
 assert.equal(f.scans(),1);

 f.input.value='中文';
 await events.input({isComposing:false});
 assert.equal(f.scans(),1);
 const commit=events.compositionend();
 await events.input({isComposing:false});
 await commit;
 assert.deepEqual(f.calls.map(call=>call[1]),['word','中文']);
 assert.equal(f.results.children.length,2);
});

test('GTK deleteCompositionText followed by insertFromComposition searches only the final text',async()=>{
 const f=fixture(),events=f.input.events;
 await f.search('log ');
 events.compositionstart();
 f.input.value='log u4e2d';events.input({isComposing:true,inputType:'insertCompositionText'});
 f.input.value='log ';events.input({isComposing:true,inputType:'deleteCompositionText'});
 events.compositionend({data:''});
 await new Promise(resolve=>setTimeout(resolve,45));
 f.input.value='log 中';events.input({isComposing:true,inputType:'insertFromComposition'});
 await events.compositionend({data:'中'});
 await events.keyup({key:'Enter',isComposing:false});
 assert.deepEqual(f.calls.map(row=>row[1]),['log ','log 中']);

 // A real cancellation ends with the empty event and no second commit.
 events.compositionstart();
 f.input.value='log 中u65';events.input({isComposing:true});
 f.input.value='log 中';events.input({isComposing:true,inputType:'deleteCompositionText'});
 events.compositionend({data:''});
 await events.keyup({key:'Escape',isComposing:false});
 assert.equal(f.results.children.length,2);
 assert.deepEqual(f.calls.map(row=>row[1]),['log ','log 中','log 中']);

 // Pointer cancellation has no key release, so it uses the fallback.
 events.compositionstart();
 events.compositionend({data:''});
 await new Promise(resolve=>setTimeout(resolve,220));
 assert.equal(f.scans(),4);

 // A pane switch before keyup also retires the deferred cancellation.
 events.compositionstart();
 events.compositionend({data:''});
 f.controller.suspend();
 await events.keyup({key:'Escape',isComposing:false});
 assert.equal(f.scans(),4);
});

test('blur recovers a missing compositionend and scans the settled query only once',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const f=fixture(),events=f.input.events;
 await f.search('log ');
 events.compositionstart();
 f.input.value='log u4e2d';
 events.input({isComposing:true});
 events.blur();
 t.mock.timers.tick(100);
 f.input.value='log 中';
 await events.input({isComposing:false});
 t.mock.timers.tick(79);
 assert.equal(f.scans(),1);
 assert.equal(f.results.children.length,0);
 t.mock.timers.tick(1);
 await tick();
 assert.equal(f.results.children.length,2);
 await events.compositionend({data:'中'});
 await events.input({isComposing:false});
 assert.deepEqual(f.calls.map(row=>row[1]),['log ','log 中']);
 assert.equal(f.press(f.input,{key:'ArrowDown'}),true);
});

test('GTK insertFromComposition keeps the fallback if the second compositionend is missing',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const f=fixture(),events=f.input.events;
 await f.search('log ');
 events.compositionstart();
 events.compositionend({data:''});
 f.input.value='log 中';
 events.input({isComposing:true,inputType:'insertFromComposition'});
 events.input({isComposing:true,inputType:''});
 await events.keyup({isComposing:false});
 t.mock.timers.tick(180);
 await tick();
 assert.deepEqual(f.calls.map(row=>row[1]),['log ','log 中']);
});

test('a blur timer cannot save preedit when the owner changed before the panel updated',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const owner={session:'first',epoch:7,generation:1},f=fixture({owner});
 await f.search('saved');
 f.input.events.compositionstart();
 f.input.value='uncommitted';
 f.input.events.blur();
 f.changeOwner({session:'other',epoch:8,generation:1});
 t.mock.timers.tick(180);
 await tick();
 assert.equal(f.scans(),1);
 assert.equal(f.input.value,'');
 f.controller.setAvailable(true);
 f.controller.suspend();
 f.changeOwner(owner);
 f.controller.setAvailable(true);
 assert.equal(f.input.value,'saved');
});

test('reset and pane changes discard a blurred preedit before its fallback can run',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const owner={session:'first',epoch:7,generation:1},f=fixture({owner}),events=f.input.events;
 function blurPreedit(){
  events.compositionstart();
  f.input.value='uncommitted';
  events.input({isComposing:true});
  events.blur();
 }
 await f.search('initial');
 blurPreedit();
 await f.controller.reset();
 t.mock.timers.tick(180);
 await tick();
 assert.equal(f.input.value,'');
 await f.search('saved');
 blurPreedit();
 f.controller.suspend();
 f.changeOwner({session:'second',epoch:8,generation:1});
 f.controller.setAvailable(true);
 assert.equal(f.input.value,'');
 events.compositionstart();
 f.input.value='second preedit';
 t.mock.timers.tick(180);
 await tick();
 assert.equal(f.results.children.length,0);
 f.controller.suspend();
 f.changeOwner({...owner,generation:2});
 f.controller.setAvailable(true);
 assert.equal(f.input.value,'saved');
 assert.deepEqual(f.calls.map(row=>row[1]),['initial','','saved']);
});

test('reopening Tools or editing after a suspended refresh preserves the first keystroke',async()=>{
 const f=fixture();
 await f.search('before');
 f.controller.suspend();
 f.form.events.focusin();
 assert.equal(f.input.value,'before');
 f.input.value='n';
 await f.input.events.input();
 f.controller.suspend();
 f.input.events.beforeinput();
 f.input.value='ne';
 await f.input.events.input();
 f.controller.suspend();
 f.form.events.compositionstart();
 f.input.events.compositionstart();
 f.input.events.beforeinput();
 f.input.value='neu4e2d';
 f.input.events.input({isComposing:true});
 f.input.value='ne中';
 await f.input.events.compositionend({data:'中'});
 assert.deepEqual(f.calls.map(row=>row[1]),['before','n','ne','ne中']);
});

test('leaving a pane during composition restores its last committed query',async()=>{
 const owner={session:'first',epoch:7,generation:1};
 const f=fixture({owner});
 await f.search('saved');
 f.input.events.compositionstart();
 f.input.value='uncommitted';
 f.input.events.input({isComposing:true});
 f.controller.suspend();
 f.changeOwner({...owner,generation:2});
 f.controller.setAvailable(true);
 await f.input.events.compositionend();
 assert.equal(f.input.value,'saved');
 assert.equal(f.scans(),1);
});

test('keyboard navigation reveals the hit and updates only the active pair in a 500-result list',async()=>{
 const hits=Array.from({length:500},(_,i)=>hit(1,'x',i));
 const f=fixture({scan:async()=>done(hits)}),list=f.results,writes=[];
 f.textareas[1].value='x'.repeat(500);
 await f.search('x');
 f.input.focus();
 Object.assign(list,{scrollTop:0,clientTop:2,clientHeight:72,scrollHeight:12000,
  getBoundingClientRect:()=>({top:100})});
 list.children.forEach(({children:[button]},i)=>{
  button.setAttribute=(key,value)=>{if(key==='aria-current')writes.push([i,value]);};
  button.getBoundingClientRect=()=>{
   const top=102+i*24-list.scrollTop;
   return {top,bottom:top+24,height:24};
  };
 });
 f.press(f.input,{key:'ArrowUp'});
 assert.equal(list.scrollTop,12000-72);
 assert.deepEqual(f.textareas[1].selection,[499,500]);
 f.press(f.input,{key:'ArrowDown'});
 assert.equal(list.scrollTop,0);
 assert.deepEqual(writes,[[499,'true'],[499,'false'],[0,'true']]);
 assert.equal(f.focus(),f.input);
 assert.equal(f.scans(),1);
});

// WebKit can reset the inner list on replaceChildren, independently of
// the document scroll and the manually selected command output.
function resultGeometry(list,tops,height){
 const replace=list.replaceChildren;
 Object.assign(list,{clientHeight:height,clientTop:0,scrollHeight:tops.at(-1),scrollTop:0,
   getBoundingClientRect:()=>({top:0}),
   replaceChildren(...rows){
     replace.apply(this,rows);this.scrollTop=0;
     rows.forEach((row,i)=>{
       const [button]=row.children;
       row.offsetTop=tops[i];
       button.parentElement=row;
       button.getBoundingClientRect=()=>({
         top:tops[i]-list.scrollTop,bottom:tops[i+1]-list.scrollTop,height:tops[i+1]-tops[i],
       });
     });
   }});
}

test('navigation measures the result viewport after the new status wraps',async()=>{
 const f=fixture(),list=f.results;
 resultGeometry(list,[0,24,48],48);
 Object.defineProperty(list,'clientHeight',{get:()=>f.status.textContent.startsWith('Match 2')?24:48});
 await f.search();
 f.press(f.input,{key:'ArrowUp'});
 assert.equal(list.scrollTop,24);
});

test('a focused search reveals the retained result after refresh and reopening without disturbing output',async()=>{
 const hits=Array.from({length:500},(_,i)=>hit(1,'x',i));
 const f=fixture({scan:async()=>done(hits)}),list=f.results;
 resultGeometry(list,Array.from({length:501},(_,i)=>24*i),72);
 f.document.activeElement=f.input;
 f.textareas[1].value='x'.repeat(500);
 await f.search('x');
 f.press(f.input,{key:'ArrowUp'});
 f.textareas[1].selection=['manual'];
 for(const reason of ['refresh','reopen','unfocused']){
   if(reason==='reopen'){f.controller.suspend();f.controller.setAvailable(true);}
   else f.controller.invalidateForRefresh();
   if(reason==='unfocused')f.document.activeElement=f.textareas[1];
   await f.controller.refresh();
   assert.equal(list.scrollTop,reason==='unfocused'?0:12000-72,reason);
   assert.equal(list.children[499].children[0]['aria-current'],'true');
   assert.deepEqual(f.textareas[1].selection,['manual']);
 }
});

test('Page Up and Down use visible row geometry even when the first move precedes a scan',async()=>{
 const pending=deferred(),f=fixture({scan:()=>pending.promise}),list=f.results;
 resultGeometry(list,[0,24,64,96,226,250,284],72);
 f.document.activeElement=f.input;
 f.textareas[1].value='x'.repeat(6);
 const found=f.search('x');
 const move=(key,target=f.input)=>f.press(target,{key});
 assert.equal(move('PageDown'),true);
 pending.resolve(done(Array.from({length:6},(_,i)=>hit(1,'x',i))));await found;
 assert.deepEqual(f.textareas[1].selection,[2,3]);
 move('PageDown');
 assert.deepEqual(f.textareas[1].selection,[3,4]);
 assert.equal(list.scrollTop,96,'an oversized row starts at the top');
 move('PageDown');
 assert.deepEqual(f.textareas[1].selection,[4,5]);
 move('PageUp');
 assert.deepEqual(f.textareas[1].selection,[3,4]);
 assert.equal(f.focus(),null);
 for(const changes of [{shiftKey:true},{metaKey:true},{altKey:true},{ctrlKey:true},{isComposing:true},{keyCode:229}])
   assert.equal(f.press(f.input,{key:'PageUp',...changes}),false);
 assert.equal(move('PageDown',f.textareas[1]),false);
 move('PageUp',list.children[1].children[0]);
 assert.equal(f.focus(),list.children[0].children[0],'paging starts at the focused result');
 assert.equal(f.scans(),1);
});

test('editing a search starts the list at the top and clears only the range it selected',async()=>{
 const output={textContent:'ab.c abxc',firstChild:{length:9},scrollIntoView(){}};
 const card={querySelector:selector=>selector==='textarea'?null:output};
 let available=true;
 const f=fixture({cardFor:()=>card,scan:async(_owner,query,options)=>{
  if(!available||query!=='ab.c')return done([]);
  return done(options.regex?[hit(1,'ab.c'),hit(1,'abxc',5)]:[hit(1,'ab.c')]);
 }});
 let selected;
 const selection={
  get rangeCount(){return selected?1:0;},
  getRangeAt(){return selected;},addRange(range){selected=range;},removeAllRanges(){selected=null;},
 };
 f.document.getSelection=()=>selection;
 const regex=f.get('#command-block-regex');
 regex.checked=true;
 await f.search('ab.c');
 f.press(f.input,{key:'ArrowUp'});
 assert.deepEqual([selected.start,selected.end],[5,9]);
 f.results.scrollTop=72;
 f.controller.invalidateForRefresh();
 await f.controller.refresh();
 assert.deepEqual([selected.start,selected.end],[5,9]);
 assert.equal(f.results.scrollTop,72);
 regex.checked=false;
 await regex.events.change();
 assert.equal(f.results.scrollTop,0);
 assert.equal(selected,null);
 assert.equal(f.results.children.length,1);
 f.press(f.input);
 assert.deepEqual([selected.start,selected.end],[0,4]);
 available=false;
 await f.controller.refresh();
 assert.equal(selected,null);
 available=true;
 await f.search('ab.c');
 f.press(f.input);
 const manual={start:0,end:4};
 selection.addRange(manual);
 f.input.value='new query';
 await f.input.events.input();
 assert.equal(selected,manual);
});

test('typing after a Unified jump resumes the original query selection across navigation and refresh',async()=>{
 const output={textContent:'ab ab',firstChild:{length:5},scrollIntoView(){}};
 let plain=false;
 const f=fixture({
  cardFor:()=>({querySelector:selector=>selector==='textarea'?(plain?f.textareas[1]:null):output}),
  scan:()=>done([hit(1,'ab'),hit(1,'ab',3)]),
 });
 f.document.activeElement=f.input;
 let selected;
 const selection={
  get rangeCount(){return selected?1:0;},getRangeAt(){return selected;},
  addRange(range){
   selected=range;
   // Both engines keep focus but report 0,0 while the output is selected.
   f.input.setSelectionRange(0,0,'none');
  },
  removeAllRanges(){selected=null;},
 };
 f.document.getSelection=()=>selection;
 f.input.setSelectionRange=(selectionStart,selectionEnd,selectionDirection)=>{
  Object.assign(f.input,{selectionStart,selectionEnd,selectionDirection});
 };
 const caret=()=>[f.input.selectionStart,f.input.selectionEnd,f.input.selectionDirection];
 const original=[1,2,'backward'];
 await f.search('ab');
 f.input.setSelectionRange(...original);
 f.textareas[1].value=output.textContent;
 f.press(f.input);
 plain=true;
 f.press(f.input);
 assert.equal(selected,null);
 assert.deepEqual(caret(),original,'switching from styled output to a textarea also restores editing');
 plain=false;
 f.press(f.input,{key:'ArrowUp'});
 const manual={start:0,end:4};
 selection.addRange(manual);
 f.press(f.input,{key:'c',ctrlKey:true});
 f.press(f.input,{key:'ArrowRight'});
 assert.equal(selected,manual,'the search does not own a newer manual selection');
 for(const key of ['c','Backspace','ArrowLeft','Ctrl+A','paste','IME']){
  f.input.setSelectionRange(...original);
  f.press(f.input,{key:'ArrowDown'});
  f.press(f.input,{key:'ArrowUp'});
  f.controller.invalidateForRefresh();await f.controller.refresh();
  assert.equal(f.press(f.input,{key:'c',ctrlKey:true}),false);
  assert.ok(selected,'copy keeps the highlighted output');
  if(key==='paste')f.input.events.paste();
  else if(key==='IME'){
   f.form.events.compositionstart();
   f.input.events.compositionstart();
  }else assert.equal(f.press(f.input,key==='Ctrl+A'?{key:'a',ctrlKey:true}:{key}),false);
  assert.deepEqual(caret(),original,key);
  assert.equal(selected,null,key);
 }
});

test('F3 reveals the selected line inside a long output while the query keeps focus',async()=>{
 const prefix='x\n'.repeat(60000)+'🧪文 ',match='完成';
 const text=prefix+match+'\n'+'y\n'.repeat(100)+match+'\n';
 const hits=[hit(1,match,prefix.length),hit(1,match,text.lastIndexOf(match))];
 const f=fixture({scan:async()=>done(hits)}),output=f.textareas[1];
 const rowHeight=24,padding=9,height=60103*rowHeight+2*padding;
 Object.assign(output,{value:text,clientHeight:180,scrollHeight:height,scrollTop:height-180});
 f.document.defaultView={getComputedStyle:()=>({lineHeight:'24px',paddingTop:'9px',paddingBottom:'9px'})};
 await f.search(match);
 f.input.focus();
 const visible=row=>output.scrollTop<=row*rowHeight+padding&&
   output.scrollTop+output.clientHeight>=(row+1)*rowHeight+padding;
 f.press(f.input);
 assert.ok(visible(60000));
 assert.deepEqual(output.selection,[prefix.length,prefix.length+match.length]);
 assert.equal(f.focus(),f.input);
 const prior=output.scrollTop;
 f.press(f.input,{key:'ArrowUp'});
 assert.ok(visible(60101));
 assert.ok(output.scrollTop>prior);
 f.results.children[0].children[0].click();
 assert.ok(visible(60000));
 assert.equal(f.focus(),output);
 // At 110% zoom WebKit reports a 24px computed height but lays each line
 // out at 26 physical pixels. There are still no soft wraps in this output.
 const pitch=26/1.1;
 let rulers=0;
 f.document.defaultView.devicePixelRatio=1.1;
 f.document.createElement=()=>({style:{},remove(){},getBoundingClientRect:()=>({height:pitch*2})});
 f.document.body={append(){rulers++;}};
 output.scrollHeight=Math.round(60103*pitch+2*padding);
 f.input.focus();
 f.press(f.input);
 f.press(f.input,{shiftKey:true});
 assert.ok(output.scrollTop<=60000*pitch+padding&&output.scrollTop+180>=60001*pitch+padding);
 assert.equal(rulers,1);
 assert.equal(f.scans(),1);
});

test('wrapped log layout grows through complete lines and does not copy the full log for its first hit',async()=>{
 const unit='🧪文\t abcdefghijklmnop\n',text=unit.repeat(9000);
 const hits=[0,5,8999].map(row=>hit(1,'🧪',row*unit.length));
 const f=fixture({scan:async()=>done(hits)}),output=f.textareas[1];
 Object.assign(output,{value:text,clientHeight:100,clientWidth:120,offsetWidth:120,scrollHeight:18001*24,
  scrollTop:0,getBoundingClientRect:()=>({width:120})});
 await f.search('🧪');
 const chunks=[];
 Object.assign(f.document,{
  defaultView:{getComputedStyle:()=>({lineHeight:'24px',paddingTop:'0',paddingBottom:'0'})},
  createElement:()=>({style:{},setAttribute(){},getBoundingClientRect:()=>({top:0}),remove(){},
   attachShadow:()=>({append:node=>chunks.push(node.data)})}),
  createTextNode:data=>({data}),body:{append(){}},
  createRange:()=>({
   setStart(node,index){this.start=index;},
   setEnd(node,index){assert.equal(node.data.slice(this.start,index),'🧪');},
   getClientRects(){return [{top:0,height:24}];},
  }),
 });
 f.press(f.input);
 assert.equal(chunks.length,1);
 assert.ok(chunks[0].length<5000);
 f.press(f.input);
 assert.equal(chunks.length,1);
 f.press(f.input);
 assert.equal(chunks.join(''),text);
 assert.ok(chunks.every(part=>part.endsWith('\n')));
 assert.equal(f.scans(),1);
});

test('soft wraps measure only the active hit and reuse one layout until resize, blur or refresh',async()=>{
 const prefix='前一行\n',line='e\u0301🧪文'.repeat(100);
 const hits=[hit(1,'🧪',prefix.length+52),hit(1,'🧪',prefix.length+402),hit(2,'word')];
 const f=fixture({scan:async()=>done(hits)}),output=f.textareas[1];
 const list={clientTop:0,clientHeight:48,scrollTop:0,getBoundingClientRect:()=>({top:0})};
 let fraction=0;
 Object.assign(output,{value:prefix+line,clientHeight:96,clientWidth:320,offsetWidth:322,clientTop:0,scrollHeight:2400,scrollTop:2304,
  closest:()=>list,getBoundingClientRect:()=>({top:120-list.scrollTop,width:output.offsetWidth+fraction})});
 const style={lineHeight:'24px',paddingTop:'0',paddingBottom:'0',paddingLeft:'4px',paddingRight:'4px'};
 f.document.defaultView={getComputedStyle:()=>style};
 await f.search('🧪');
 const measured=[],widths=[];
 let removed=0;
 Object.assign(f.document,{
  createElement:()=>({style:{},setAttribute(){},getBoundingClientRect:()=>({top:10}),remove(){removed++;},
   attachShadow({mode}){assert.equal(mode,'closed');return {append(){}};}}),
  createTextNode:data=>({data}),
  body:{append:node=>{
   assert.equal(node.style.paddingLeft,'4px');
   assert.equal(node.style.paddingRight,'4px');
   widths.push(node.style.width);
  }},
  createRange:()=>({
   setStart(node,index){this.start=index;assert.equal(node.data,prefix+line);},
   setEnd(node,index){assert.equal(node.data.slice(this.start,index),'🧪');measured.push(this.start-prefix.length);},
   getClientRects(){return [{top:0,height:0},{top:10+(measured.at(-1)===52?240:1968),height:24}];},
  }),
 });
 const visible=top=>{
  const y=output.getBoundingClientRect().top+top-output.scrollTop;
  assert.ok(y>=0&&y+24<=list.clientHeight);
 };
 f.input.focus();
 f.press(f.input);visible(240);
 assert.deepEqual(measured,[52]);
 f.press(f.input);visible(1968);
 assert.deepEqual(measured,[52,402]);
 assert.deepEqual(widths,['320px']);
 assert.equal(removed,0);
 fraction=-.5;
 f.press(f.input,{shiftKey:true});visible(240);
 assert.deepEqual(widths,['320px','319.5px']);
 // A 264px field at 110% zoom in WebKit reports a DOMRect just below
 // the original layout unit. Rounding down again drops an entire column.
 output.clientWidth=264;output.offsetWidth=266;fraction=263.991455078125-264;
 f.press(f.input);visible(1968);
 assert.deepEqual(widths,['320px','319.5px','263.992px']);
 assert.equal(removed,2);
 f.get('#command-block-panel').events.focusout({relatedTarget:null});
 assert.equal(removed,3);
 f.press(f.input,{shiftKey:true});visible(240);
 f.controller.invalidateForRefresh();
 assert.equal(removed,4);
 assert.equal(f.focus(),f.input);
 assert.equal(f.scans(),1);
});

test('inactive output marks measure one hard line, follow resize and clear before focus or preedit',async()=>{
 const prefix='x\n'.repeat(60000),line='🧪文 A A\n',text=prefix+line+'tail';
 const hits=[4,6].map(at=>hit(1,'A',prefix.length+at));
 const f=fixture({scan:async()=>done(hits)}),field=f.textareas[1];
 const props=new Map(),measured=[];
 let resize,removed=0,advance=10,fold;
 const card={addEventListener(name,action){if(name==='toggle')fold=action;},removeEventListener(){fold=null;}};
 Object.assign(field,{value:text,clientHeight:120,clientWidth:320,offsetWidth:320,
  scrollHeight:60002*24+8,scrollTop:0,isConnected:true,
  closest:selector=>selector==='details.command-block'?card:null,
  setSelectionRange(start,end){this.selectionStart=start;this.selectionEnd=end;},
  getBoundingClientRect:()=>({width:field.clientWidth,top:0}),
  style:{setProperty:(name,value)=>props.set(name,value),removeProperty:name=>props.delete(name)},
 });
 Object.assign(f.document,{
  defaultView:{
   getComputedStyle:()=>({lineHeight:'24px',paddingTop:'4px',paddingBottom:'4px',paddingLeft:'8px',paddingRight:'8px'}),
   ResizeObserver:class{
    constructor(callback){resize=callback;}
    observe(target){assert.equal(target,field);}
    disconnect(){resize=null;}
   },
  },
  createTextNode:data=>({data}),
  body:{append(){}},
  createRange:()=>({
   setStart(node,index){this.start=index;measured.push(node.data);},
   setEnd(node,index){assert.equal(node.data.slice(this.start,index),'A');},
   getClientRects(){
    const left=10+advance*this.start;
    return [{top:0,height:0,width:0},{left,right:left+advance,width:advance,top:0,height:24}];
   },
  }),
 });
 await f.search('A');
 f.document.createElement=()=>({style:{},setAttribute(){},getBoundingClientRect:()=>({left:10,top:0}),
  remove(){removed++;},attachShadow:()=>({append(){}})});
 f.input.focus();
 f.press(f.input);
 assert.equal(field.dataset.searchHit,'true');
 assert.equal(props.get('--command-hit-position'),'48px 1440004px');
 assert.equal(props.get('--command-hit-size'),'10px 24px');
 f.press(f.input);
 assert.equal(props.get('--command-hit-position'),'68px 1440004px');
 assert.deepEqual(measured,[line,line]);
 assert.equal(removed,0);
 field.clientWidth=field.offsetWidth=290;advance=12;
 resize();resize();
 assert.equal(props.size,0);
 await new Promise(resolve=>setTimeout(resolve,110));
 assert.equal(props.get('--command-hit-position'),'80px 1440004px');
 assert.deepEqual(measured,[line,line,line]);
 assert.equal(field.value.slice(field.selectionStart,field.selectionEnd),'A');
 assert.equal(f.focus(),f.input);
 field.events.focus();
 assert.equal(props.size,0);
 assert.equal(resize,null);
 f.press(f.input,{shiftKey:true});
 fold({currentTarget:{open:false}});
 assert.equal(props.size,0);
 assert.equal(fold,null);
 f.press(f.input);
 field.clientWidth=field.offsetWidth=270;
 resize();
 f.input.events.compositionstart();
 await new Promise(resolve=>setTimeout(resolve,110));
 assert.equal(props.size,0);
 assert.equal(field.dataset.searchHit,undefined);
 assert.equal(resize,null);
 assert.equal(f.scans(),1);
});

test('new card reads retire old activation immediately and wait for latest filters before scanning',async()=>{
 const f=fixture();await f.search();const old=f.results.children[0].children[0],count=f.scans();
 f.controller.invalidateForRefresh();old.click();assert.equal(f.textareas[1].selection,undefined);
 f.input.value='latest';await f.input.events.input();f.get('#command-block-scope').value='command';await f.get('#command-block-scope').events.change();
 assert.equal(f.scans(),count);assert.equal(f.results.children.length,0);
 await f.controller.refresh();assert.equal(f.scans(),count+1);assert.equal(f.calls.at(-1)[1],'latest');assert.equal(f.calls.at(-1)[2].scope,'command');
});

test('query or option changes reject stale buttons and delayed responses without disturbing newer errors',async()=>{
 let pending=null;const f=fixture({scan:async(owner,query)=>{
  if(query==='invalid')throw Error('Invalid regex fixture');if(pending)return pending.promise;return done([hit(1,'word',3)]);
 }});
 await f.search();const old=f.results.children[0].children[0];pending=deferred();
 f.get('#command-block-regex').checked=true;const toggled=f.get('#command-block-regex').events.change();old.click();assert.equal(f.textareas[1].selection,undefined);
 const invalid=f.search('invalid');pending.resolve(done([hit(1,'word',3)]));await toggled;await invalid;
 assert.match(f.status.textContent,/Invalid regex fixture/);assert.equal(f.results.children.length,0);old.click();assert.equal(f.textareas[1].selection,undefined);
});

test('empty query browses one real representative and capped, scan-limited and unavailable statuses stay distinct',async()=>{
 const f=fixture({scan:async()=>done([hit(2,'word')],{capped:true,scanIncomplete:true,scanLimited:false,unavailableOutputs:2})});
 await f.search('');assert.equal(f.calls[0][1],'');assert.match(f.status.textContent,/1 completed command\./);
 assert.match(f.status.textContent,/result limit/);assert.match(f.status.textContent,/unavailable for 2/);assert.doesNotMatch(f.status.textContent,/scan limit/);
 f.next.click();assert.deepEqual(f.textareas[2].selection,[0,4]);
});

test('an interrupted empty scan offers a retry without claiming the query has no matches',async()=>{
 let limited=true;
 const f=fixture({scan:async()=>limited?done([],{scanLimited:true,scanIncomplete:true}):done([hit(2,'word')])});
 for(const term of ['', 'word']){
  await f.search(term);
  assert.match(f.status.textContent,/incomplete.*scan limit.*F5/i);
  assert.doesNotMatch(f.status.textContent,/No (matches|eligible)/);
  assert.equal(f.prev.disabled,true);
  assert.equal(f.next.disabled,true);
 }
 limited=false;
 f.press(f.input,{key:'F5'});await tick();
 assert.equal(f.calls.at(-1)[1],'word');
 assert.equal(f.status.textContent,'1 match in retained commands or captured output.');
});

test('the search live region reports one count for browsing, matches and restored selections',async()=>{
 let hits=[hit(2,'word')];
 const f=fixture({scan:async()=>done(hits)});
 await f.search();
 assert.equal(f.status.textContent,'1 match in retained commands or captured output.');
 f.next.click();
 const messages=[];
 Object.defineProperty(f.status,'textContent',{set:text=>messages.push(text),get:()=>messages.at(-1)});
 await f.controller.refresh();
 assert.deepEqual(messages.filter(text=>/\d/.test(text)),['Match 1 of 1.']);
 hits.push(hit(1,'word',3));
 await f.search('');
 assert.equal(f.status.textContent,'2 completed commands.');
 await f.search();
 assert.equal(f.status.textContent,'2 matches in retained commands or captured output.');
 hits=[];
 await f.search('');
 assert.equal(f.status.textContent,'No eligible completed commands.');
 await f.search();
 assert.equal(f.status.textContent,'No matches in retained commands or captured output.');
});

test('background refresh preserves active identity/rank across revisions without stealing selection or focus',async()=>{
 let version='a';
 const stable=fixture({scan:async()=>done([hit(1,'word',3,'output',{record:{sequence:'1',revision:version.repeat(64)}}),hit(2,'word')])});
 await stable.search();stable.next.click();const focused=stable.focus();stable.textareas[1].selection=['manual selection'];
 stable.controller.invalidateForRefresh();version='b';await stable.controller.refresh();
 assert.deepEqual(stable.textareas[1].selection,['manual selection']);assert.equal(stable.focus(),focused);
 assert.match(stable.status.textContent,/Match 1 of 2/);assert.equal(stable.results.children[0].children[0]['aria-current'],'true');
 assert.equal(stable.press(focused),true);assert.deepEqual(stable.textareas[2].selection,[0,4]);
});

test('refresh selects the nearest surviving position when retention drops the active hit',async()=>{
 let retired=false;
 const f=fixture({scan:async()=>done(retired?[hit(1,'word',3)]:[hit(1,'word',3),hit(2,'word')])});
 await f.search();f.next.click();f.next.click();
 f.controller.invalidateForRefresh();retired=true;await f.controller.refresh();
 assert.match(f.status.textContent,/Match 1 of 1/);
 assert.equal(f.results.children[0].children[0]['aria-current'],'true');
});

test('session intent survives suspend/generation change while invalid current query is not reactivated on reopen',async()=>{
 const owner={session:'first',epoch:1,generation:1};
 const f=fixture({owner,scan:async(_owner,query)=>{if(query==='[')throw Error('Invalid regex');return done([hit(1,'word',3)]);}});
 await f.search();f.next.click();await f.search('[');assert.equal(f.input.value,'[');assert.match(f.status.textContent,/Invalid regex/);
 f.controller.suspend();f.changeOwner({...owner,generation:2});f.controller.setAvailable(true);assert.equal(f.input.value,'word');
 await f.controller.refresh();assert.match(f.status.textContent,/Match 1 of 1/);
 f.controller.suspend();f.changeOwner({session:'second',epoch:1,generation:1});f.controller.setAvailable(true);assert.equal(f.input.value,'');
});

test('keyboard option toggles, query clear/reset and F5 are scoped and do not consume unrelated Ctrl repeats',async()=>{
 let refreshed=0,closed=0;const f=fixture({onRefresh:()=>refreshed++,onClose:()=>closed++});await f.search();
 assert.equal(f.press(f.input,{key:'q',ctrlKey:true,repeat:true}),false);
 assert.equal(f.press(f.input,{key:'w',ctrlKey:true,shiftKey:true}),false);
 assert.equal(f.press(f.input,{key:'u',ctrlKey:true,getModifierState:key=>key==='AltGraph'}),false);
 assert.equal(f.input.value,'word');
 f.press(f.input,{key:'i',ctrlKey:true});f.press(f.input,{key:'r',ctrlKey:true});f.press(f.input,{key:'w',ctrlKey:true});f.press(f.input,{key:'o',ctrlKey:true});await tick();
 assert.deepEqual(f.calls.at(-1)[2],{matchCase:true,regex:true,wholeWord:true,scope:'command',failed:false,bookmarked:false});
 f.press(f.input,{key:'u',ctrlKey:true});await tick();assert.equal(f.input.value,'');assert.equal(f.get('#command-block-regex').checked,true);
 f.press(f.input,{key:'u',ctrlKey:true,shiftKey:true});await tick();assert.equal(f.get('#command-block-regex').checked,false);assert.equal(f.get('#command-block-scope').value,'all');
 assert.equal(f.press(f.input,{key:'F5',shiftKey:true}),false);f.press(f.input,{key:'F5',repeat:true});assert.equal(refreshed,0);
 f.press(f.input,{key:'F5'});await tick();assert.equal(refreshed,1);assert.equal(f.focus(),f.input);
 f.press(f.input,{key:'Escape'});assert.equal(closed,1);
});

test('arrows wrap only inside search controls while F3 and native button Enter remain non-conflicting',async()=>{
 const f=fixture();await f.search();f.press(f.input,{key:'ArrowUp'});assert.deepEqual(f.textareas[2].selection,[0,4]);
 f.press(f.input,{key:'ArrowDown'});assert.deepEqual(f.textareas[1].selection,[3,7]);
 const row=f.results.children[0].children[0];assert.equal(f.press(row,{key:'Enter'}),false);assert.equal(f.press(f.input,{key:'End'}),false);
 f.press(row,{key:'End'});assert.equal(f.next.disabled,true);f.press(row,{key:'Home'});assert.equal(f.prev.disabled,true);
 f.press(f.input);f.press(f.input);assert.equal(f.next.disabled,true);assert.match(f.status.textContent,/Match 2 of 2/);
});

test('only a clipped limit notice joins the search tab order and Ctrl+F returns to the query',async()=>{
 const f=fixture();await f.search();
 Object.assign(f.status,{scrollHeight:22,clientHeight:22});
 assert.equal(f.press(f.input,{key:'Tab'}),false);
 assert.equal(f.status.tabIndex,-1);
 f.status.scrollHeight=57;
 const row=f.results.children[0].children[0];
 assert.equal(f.press(row,{key:'Tab',shiftKey:true}),false);
 assert.equal(f.status.tabIndex,0);
 assert(f.press(f.status,{key:'f',ctrlKey:true}));
 assert.deepEqual(f.input.selection,[0,4]);
 f.status.scrollTop=25;
 f.press(f.input,{key:'ArrowDown'});
 assert.equal(f.status.scrollTop,0);
});

test('a 500-hit search exposes only the active row to Tab and keeps the bookmark column when moving',async()=>{
 const hits=Array.from({length:500},(_,i)=>hit(1,'x',i));
 const f=fixture({scan:()=>done(hits),onBookmark:()=>true});
 f.textareas[1].value='x'.repeat(500);
 await f.search('x');
 const rows=f.results.children;
 const stops=()=>rows.flatMap((row,i)=>row.children.filter(node=>node.tabIndex===0).map(()=>i));
 assert.deepEqual(stops(),[0,0]);
 assert.equal(rows[499].children[0].title,rows[499].children[0].textContent);
 f.press(f.input,{key:'ArrowUp'});
 assert.deepEqual(stops(),[499,499]);
 f.press(rows[499].children[1],{key:'ArrowUp'});
 assert.equal(f.focus(),rows[498].children[1]);
 assert.deepEqual(stops(),[498,498]);
 f.press(rows[498].children[1],{key:'Home'});
 assert.equal(f.focus(),rows[0].children[1]);
 assert.deepEqual(stops(),[0,0]);
 assert.equal(f.scans(),1);
});

test('bookmark shortcuts follow the focused result without opening it or losing focus to the body',async()=>{
 const marks=[],pending=deferred(),f=fixture({onBookmark:record=>{marks.push(record.sequence);return pending.promise;}});
 await f.search();
 f.press(f.input,{key:'ArrowDown'});
 const target=f.results.children[1].children[1];
 f.document.activeElement=target;
 f.results.events.focusin?.({target});
 assert.equal(f.controller.ownsBookmarkShortcut(target),true);
 assert.equal(f.press(target,{key:'b',ctrlKey:true,shiftKey:true}),true);
 assert.deepEqual(marks,['2']);
 assert.equal(f.textareas[2].selection,undefined);
 assert.equal(f.focus(),f.input);
 f.textareas[1].focus();
 pending.resolve(true);await tick();
 assert.equal(f.focus(),f.textareas[1],'a late reply cannot redirect the next focus');
 assert.equal(f.results.children[1].children[0]['aria-current'],'true');
});

test('Ctrl+F edits the current search from its own result or output and leaves unrelated controls alone',async()=>{
 const f=fixture();await f.search();
 const edit=(target,extra={})=>f.press(target,{key:'f',ctrlKey:true,...extra});
 f.next.click();
 assert.equal(edit(f.textareas[2]),false);
 assert.equal(edit(f.textareas[1],{shiftKey:true}),false);
 assert.equal(edit(f.textareas[1]),true);
 assert.equal(f.focus(),f.input);assert.deepEqual(f.input.selection,[0,4]);
 assert.deepEqual(f.textareas[1].selection,[3,7]);
 assert.equal(edit(f.results.children[0].children[0]),true);
 assert.equal(f.scans(),1);
 f.press(f.input);assert.deepEqual(f.textareas[2].selection,[0,4]);
 f.input.events.compositionstart();assert.equal(edit(f.input),false);
});

test('the input method owns Enter until physical release, even after an empty end and modifier change',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const f=fixture();await f.search();
 f.input.events.compositionstart();
 f.input.events.compositionend({data:''});
 const press={target:f.input,key:'Enter',code:'Enter',shiftKey:true};
 f.form.events.keydown?.(press);
 assert.equal(f.press(f.input,press),false);
 f.document.events.keyup?.({key:'Shift',code:'ShiftLeft'});
 t.mock.timers.tick(200);await tick();
 const allowed=()=>{
  const event={...press,shiftKey:false,repeat:false,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;}};
  f.document.events.keydown(event);
  f.form.events.keydown(event);
  return !event.defaultPrevented;
 };
 assert.equal(allowed(),false);
 assert.equal(allowed(),false,'another restarted repeat must not replace the original press');
 f.document.events.keyup?.({key:'Enter',code:'Enter'});
 assert.equal(allowed(),true);
});

test('held search shortcuts and Escape cannot type into the query or the newly focused terminal',async()=>{
 const f=fixture();await f.search();
 const up=(key,code)=>f.document.events.keyup?.({key,code});
 const blocked=(key,code,repeat=false)=>{
  let stopped=false;
  f.document.events.keydown?.({key,code,repeat,preventDefault(){stopped=true;}});
  return stopped;
 };
 for(const key of ['i','r','w','o','f']){
  const code='Key'+key.toUpperCase();
  assert.equal(f.press(f.input,{key,code,ctrlKey:true}),true);
  up('Control','ControlLeft');
  assert.equal(blocked(key,code),true,key);
  up(key,code);
  assert.equal(blocked(key,code),false,key);
 }
 f.press(f.input,{key:'Escape',code:'Escape'});
 assert.equal(blocked('Escape','Escape',true),true);
 up('Escape','Escape');
 assert.equal(blocked('Escape','Escape'),false);
});

test('row bookmark is native-backed, retires stale clicks and refreshes actual flags after completion',async()=>{
 let marked=false;const bookmarks=[];
 const f=fixture({scan:async()=>done([hit(1,'word',3,'output',{bookmarked:marked})]),onBookmark:async(record,next)=>{bookmarks.push([record,next]);marked=next;}});
 await f.search();const old=f.results.children[0].children[1];
 assert.equal(old.className,'command-match-bookmark');
 assert.equal(old.dataset.bookmarked,'false');
 assert.equal(old.title,'Bookmark command #1');assert.equal(old['aria-label'],old.title);
 await old.click();assert.equal(bookmarks.length,1);assert.equal(bookmarks[0][1],true);
 const updated=f.results.children[0].children[1];
 assert.equal(updated.textContent,'Unbookmark');
 assert.equal(updated.dataset.bookmarked,'true');
 assert.equal(updated.title,'Unbookmark command #1');assert.equal(updated['aria-label'],updated.title);
 await old.click();assert.equal(bookmarks.length,1);
});

test('a rejected bookmark write leaves the next query usable',async()=>{
 const f=fixture({onBookmark:async()=>{throw Error('Bookmark changed elsewhere.');}});
 await f.search();await f.results.children[0].children[1].click();
 assert.match(f.status.textContent,/Bookmark changed elsewhere/);assert.equal(f.results.children.length,0);
 await f.search('different');assert.equal(f.calls.at(-1)[1],'different');assert.equal(f.results.children.length,2);
});

test('edits made during a failed bookmark are scanned with the latest options',async()=>{
 const write=deferred(),f=fixture({onBookmark:()=>write.promise});
 await f.search();
 const bookmark=f.results.children[0].children[1].click();
 f.input.value='latest';await f.input.events.input();
 const scope=f.get('#command-block-scope');scope.value='output';await scope.events.change();
 assert.equal(f.scans(),1);
 write.reject(Error('Bookmark changed elsewhere.'));await bookmark;
 assert.deepEqual(f.calls.map(([,query,options])=>[query,options.scope]),[['word','all'],['latest','output']]);
 assert.equal(f.results.children.length,2);
});

test('F5 while writing a bookmark does not orphan the refresh that follows the write',async()=>{
 const write=deferred();
 // The host ignores manual refresh while a bookmark request owns the cards.
 const f=fixture({onBookmark:()=>write.promise,onRefresh:()=>{}});
 await f.search();
 const pending=f.results.children[0].children[1].click();
 assert.equal(f.press(f.input,{key:'F5'}),true);
 await tick();write.resolve(true);await pending;
 assert.equal(f.results.children.length,2);
 assert.equal(f.scans(),2);
});

test('late bookmark success or failure cannot repaint a reopened search in the same shell',async()=>{
 for(const rejected of [true,false]){
  const write=deferred(),f=fixture({onBookmark:()=>write.promise});
  await f.search();
  const bookmark=f.results.children[0].children[1].click();
  f.controller.suspend();f.controller.setAvailable(true);await f.search('new');
  const row=f.results.children[0],message=f.status.textContent;
  if(rejected)write.reject(Error('old rejection'));else write.resolve(true);
  await bookmark;
  assert.equal(f.scans(),2);
  assert.equal(f.results.children[0],row);
  assert.equal(f.status.textContent,message);
 }
});

test('invalid native hit ranges/text or metadata cannot activate even when an older valid row was retained',async()=>{
 for(const invalid of [hit(1,'word',-1),hit(1,'',3),hit(1,'word',3,'foreign'),hit(1,'word',3,'output',{end:99}),hit(1,'word',3,'output',{bookmarked:'yes'})]){
  const f=fixture({scan:async()=>done([invalid])});await f.search();assert.equal(f.results.children.length,0);assert.match(f.status.textContent,/Invalid completed-command/);f.next.click();assert.equal(f.textareas[1].selection,undefined);
 }
});
