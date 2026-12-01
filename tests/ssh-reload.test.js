import test from 'node:test';import assert from 'node:assert/strict';
import {validateReloadView,saveReloadTicket,takeReloadTicket} from '../web/ssh-reload.js';
const attachment=n=>({session:n.toString(16).padStart(32,'0'),epoch:n,generation:n+1});
const view=()=>({version:1,tabs:[1,2,3].map(n=>({owner:attachment(n),shell:n===2?'jsh':'plain',paneId:n===2?'a'.repeat(32):null,geometry:{rows:20+n,cols:80+n},draft:'retained '+n})),splitEnabled:true,splitEpochs:[3,1],detachedLocal:attachment(3),remoteDraft:'do not send'});
test('retained split rehydration preserves three exact identities, geometry, drafts and ordering',()=>{
 const original=view(),copy=validateReloadView(original);assert.deepEqual(copy,original);copy.tabs[0].draft='new';assert.equal(original.tabs[0].draft,'retained 1');
});
test('reload metadata rejects duplicate, foreign, unbounded and malformed state',()=>{
 for(const change of [v=>v.tabs.push(v.tabs[0]),v=>v.splitEpochs=[1,1],v=>v.splitEpochs=[1,99],v=>v.tabs[0].geometry.rows=129,v=>v.remoteDraft='x'.repeat(16385),v=>v.detachedLocal=attachment(7),v=>v.tabs[0].extra=true,v=>v.tabs[0].draft='\0']){
  const v=view();change(v);assert.throws(()=>validateReloadView(v));
 }
});
test('session storage contains only one opaque token and consumes it before a claim',()=>{
 const items=new Map(),storage={getItem:k=>items.get(k),setItem:(k,v)=>items.set(k,v),removeItem:k=>items.delete(k)};
 const ticket='f'.repeat(32);saveReloadTicket(ticket,storage);assert.deepEqual([...items.values()],[ticket]);assert.equal(takeReloadTicket(storage),ticket);assert.equal(takeReloadTicket(storage),null);assert.throws(()=>saveReloadTicket('old-owner',storage));
});

test('reader fallback filters dead panes without inventing owners or restoring remote input',async()=>{
 const {retainedReloadView}=await import('../web/ssh-reload.js');
 const kept=retainedReloadView(view(),[1,2]);assert.deepEqual(kept.tabs.map(tab=>tab.owner),[attachment(1),attachment(2)]);
 assert.equal(kept.tabs[0].draft,'retained 1');assert.equal(kept.remoteDraft,'');assert.equal(kept.splitEnabled,false);assert.deepEqual(kept.splitEpochs,[]);assert.equal(kept.detachedLocal,null);
 const split=retainedReloadView(view(),[1,2,3]);assert.deepEqual(split.splitEpochs,[3,1]);
 assert.throws(()=>retainedReloadView(view(),[1,1]));
});
test('a malformed one-use ticket is consumed and reported rather than mistaken for no handoff',()=>{
 const items=new Map([['aether.ssh-writer-reload','invalid']]),storage={getItem:k=>items.get(k),removeItem:k=>items.delete(k)};
 assert.throws(()=>takeReloadTicket(storage));assert.equal(items.size,0);
});

test('reload preserves bounded tab names, pins and marks with exact shell identities',()=>{
 const original=view();Object.assign(original.tabs[0],{title:'Build 中文',pinned:true,marked:true});
 const restored=validateReloadView(original);assert.deepEqual(restored,original);
 for(const patch of [{title:'x'.repeat(81)},{title:'hidden\u202ename'},{pinned:'true'},{marked:1}]){
  const invalid=view();Object.assign(invalid.tabs[0],patch);assert.throws(()=>validateReloadView(invalid));
 }
});

test('nested reload keeps retained topology and collapses only dead leaves',async()=>{
 const {retainedReloadView}=await import('../web/ssh-reload.js');
 const original=view();original.splitEnabled=false;original.splitEpochs=[];
 original.tree={arrangement:'columns',share:600,first:{epoch:1},second:{arrangement:'rows',share:400,first:{epoch:2},second:{epoch:3}}};
 assert.deepEqual(validateReloadView(original),original);
 assert.deepEqual(retainedReloadView(original,[1,3]).tree,{arrangement:'columns',share:600,first:{epoch:1},second:{epoch:3}});
 assert.equal(retainedReloadView(original,[1]).tree,undefined);
 const foreign={...original,tree:{...original.tree,first:{epoch:9}}};
 assert.throws(()=>validateReloadView(foreign));
});
