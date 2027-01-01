import test from 'node:test';
import assert from 'node:assert/strict';
import {installCommandBlockBatchReview} from '../web/command-block-batch-review.js';
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const record=(sequence,revision='a')=>({sequence:String(sequence),revision:revision.repeat(64)});
function setup(options={}){
 const nodes=new Map(),calls={copy:[],insert:[]};let owner={session:'one',epoch:1,generation:2},valid=true;
 const element=()=>({open:false,value:'',disabled:false,handlers:{},isConnected:true,
  addEventListener(name,fn){this.handlers[name]=fn;},focus(){this.focused=true;},
  showModal(){this.open=true;},close(){this.open=false;this.handlers.close?.();}});
 const origin=element(),document={activeElement:origin,querySelector(id){if(!nodes.has(id))nodes.set(id,element());return nodes.get(id);}};
 const control=suffix=>document.querySelector(`#command-block-batch-review${suffix?'-'+suffix:''}`);
 const controller=installCommandBlockBatchReview(document,{getOwner:()=>owner,isCurrent:()=>valid,verifyCopy:options.verifyCopy,holdKey:options.holdKey,
  copyText:async text=>{calls.copy.push(text);return options.copy?.(text);},
  insert:async view=>{calls.insert.push(view);return options.insert?options.insert(view):true;},onInserted:options.onInserted});
 const snapshot={owner,records:[record(2),record(5,'b')],text:'printf café\nprintf "é 👋"'};
 return {controller,control,calls,snapshot,origin,owner(next){owner=next;},valid(next){valid=next;},
  key(key,extra={}){const event={key,preventDefault(){this.prevented=true;},stopPropagation(){this.stopped=true;},...extra};control('').handlers.keydown(event);return event;}};
}
test('review preserves exact complete Unicode batch, chronological identities and safe initial focus',()=>{
 const h=setup();assert(h.controller.open(h.snapshot));assert.equal(h.control('commands').value,h.snapshot.text);
 assert(h.control('close').focused);assert(!h.control('copy').disabled);assert(!h.control('insert').disabled);
 assert.equal(h.calls.insert.length,0);
});
test('reject malformed, reordered, duplicate, over-limit or foreign-owner batches before opening',()=>{
 const h=setup();const bad=[{records:[]},{records:[record(5),record(2)]},{records:[record(2),record(2)]},
  {records:[record(2,'x')]},{records:Array.from({length:65},(_,i)=>record(i+1))},{owner:{...h.snapshot.owner}},
  {text:''},{text:'a\0b'},{text:'\ud800'},{text:'😀'.repeat(40000)}];
 for(const patch of bad)assert.equal(h.controller.open({...h.snapshot,...patch}),false);
 assert.equal(h.control('').open,false);
 h.valid(false);assert.equal(h.controller.open(h.snapshot),false);
});
test('copy uses exact full immutable batch without insertion',async()=>{
 const h=setup();h.controller.open(h.snapshot);h.control('copy').handlers.click();await tick();
 assert.deepEqual(h.calls.copy,[h.snapshot.text]);assert.equal(h.calls.insert.length,0);
 assert.match(h.control('status').textContent,/Complete batch copied/);
});
test('a longer command history still enforces the original UTF-8 byte budget',()=>{
 const h=setup(),records=Array.from({length:64},(_,i)=>record(i+1));
 const text='😄'.repeat(32768)+'1234567';
 assert(!h.controller.open({...h.snapshot,records,text:text+'!'}));
 assert(h.controller.open({...h.snapshot,records,text}));
});
test('Enter on insert never activates and Escape closes without delivery',()=>{
 const h=setup();h.controller.open(h.snapshot);
 assert(h.key('Enter',{target:h.control('insert')}).prevented);assert.equal(h.calls.insert.length,0);
 assert(h.key('Escape').prevented);assert.equal(h.control('').open,false);assert.equal(h.calls.insert.length,0);assert(h.origin.focused);
});
test('only a fresh Escape dismisses a batch and it stays reserved after focus returns',()=>{
 const held=[],h=setup({holdKey:event=>held.push(event.code)});
 h.controller.open(h.snapshot);
 for(const flags of [{repeat:true},{defaultPrevented:true},{isComposing:true},{keyCode:229}]){
  h.key('Escape',{code:'Escape',...flags});
  assert(h.control('').open);
 }
 assert.deepEqual(held,[]);
 h.key('Escape',{code:'Escape'});
 assert.deepEqual(held,['Escape']);
 assert(h.origin.focused);
});
test('a queued close from an earlier batch leaves the next review intact',async()=>{
 const h=setup();
 h.controller.open(h.snapshot);
 h.controller.close();
 assert.equal(h.control('commands').value,'');
 assert(h.controller.open({...h.snapshot,text:'new draft'}));
 h.control('').handlers.close();
 assert.equal(h.control('commands').value,'new draft');
 assert(!h.control('copy').disabled);
 assert(!h.control('insert').disabled);
 h.control('insert').handlers.click();
 await tick();
 assert.equal(h.calls.insert[0].text,'new draft');
 assert.equal(h.control('commands').value,'');
 assert(h.control('copy').disabled&&h.control('insert').disabled);
});
test('only explicit insert delivers a frozen snapshot and definitive success closes',async()=>{
 let focused=false;const h=setup({onInserted:()=>{focused=true;}});h.controller.open(h.snapshot);
 h.snapshot.records[0].revision='changed';h.control('insert').handlers.click();await tick();
 assert.equal(h.calls.insert.length,1);assert.equal(h.calls.insert[0].records[0].revision,'a'.repeat(64));
 assert(Object.isFrozen(h.calls.insert[0].records));assert(Object.isFrozen(h.calls.insert[0].records[0]));
 assert.equal(h.calls.insert[0].text,h.snapshot.text);assert.equal(h.control('').open,false);assert(focused);
});
test('owner replacement, in-place owner mutation, retired revision and invalidation fence stale actions',async()=>{
 for(const change of [h=>h.owner({...h.snapshot.owner}),h=>{h.snapshot.owner.generation++;},h=>h.valid(false),h=>h.controller.invalidate()]){
  const h=setup();h.controller.open(h.snapshot);change(h);h.control('insert').handlers.click();h.control('copy').handlers.click();await tick();
  assert.equal(h.calls.insert.length,0);assert.equal(h.calls.copy.length,0);assert(h.control('insert').disabled);
 }
});
test('one async operation at a time, closed/stale replies never disturb successor review',async()=>{
 let release;const h=setup({insert:()=>new Promise(resolve=>{release=resolve;})});h.controller.open(h.snapshot);
 h.control('insert').handlers.click();h.control('insert').handlers.click();h.control('copy').handlers.click();
 assert.equal(h.calls.insert.length,1);assert.equal(h.calls.copy.length,0);assert.equal(h.controller.open(h.snapshot),false);
 h.controller.close();release(true);await tick();assert.equal(h.control('').open,false);
 assert(h.controller.open(h.snapshot));assert(!h.control('insert').disabled);
});
test('failure keeps review visible and actionable; failed copy never claims success',async()=>{
 const h=setup({insert:async()=>false,copy:async()=>{throw Error('clipboard unavailable');}});h.controller.open(h.snapshot);
 h.control('insert').handlers.click();await tick();assert(h.control('').open);assert.match(h.control('status').textContent,/not inserted/);
 h.control('copy').handlers.click();await tick();assert.match(h.control('status').textContent,/clipboard unavailable/);assert(!h.control('copy').disabled);
});

test('first-command fallback is disclosed, while a blocked prompt can still copy the complete batch',async()=>{
  const h=setup();
  assert(h.controller.open({...h.snapshot,insertMode:'first',canInsert:false,reason:'The shell prompt has an existing draft.'}));
  assert.equal(h.control('insert').textContent,'Insert first command · not run');
  assert.match(h.control('status').textContent,/existing draft/);
  h.control('insert').handlers.click();h.control('copy').handlers.click();await tick();
  assert.deepEqual(h.calls.copy,[h.snapshot.text]);assert.equal(h.calls.insert.length,0);
});

test('copy revalidates the complete retained selection before touching the clipboard',async()=>{
  const h=setup({verifyCopy:async()=>false});h.controller.open(h.snapshot);
  h.control('copy').handlers.click();await tick();assert.deepEqual(h.calls.copy,[]);
  assert.match(h.control('status').textContent,/records changed/);
});
