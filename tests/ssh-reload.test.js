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

const rid=n=>n.toString(16).padStart(32,'0');
const rleaf=viewId=>({viewId});
const rsplit=(arrangement,first,second,share=500)=>({arrangement,share,first,second});
function groupedView(){
 const tabs=view().tabs.map((tab,index)=>({...tab,presentation:index===1?'chat':'terminal',cwd:`/project/${index}`}));
 const remotes=[{viewId:rid(101),owner:attachment(11),draft:'remote one unsent'},
  {viewId:'00000000-0000-0000-0000-000000000102',owner:{...attachment(12),epoch:11},draft:'remote two unsent'}];
 const views=[...tabs.map((_,localIndex)=>({id:rid(localIndex+1),kind:'local',localIndex})),
  ...remotes.map((remote,index)=>({id:rid(index+4),kind:'ssh',viewId:remote.viewId}))];
 return {version:2,tabs,views,remotes,groups:[
  {id:rid(50),active:rid(2),mode:'triple',tree:rsplit('columns',rleaf(rid(1)),rsplit('rows',rleaf(rid(2)),rleaf(rid(3))),600)},
  {id:rid(60),active:rid(5),mode:'nested',tree:rsplit('rows',rleaf(rid(4)),rleaf(rid(5)),300)},
 ],activeGroup:rid(60),detachedLocal:tabs[2].owner,remoteDraft:'current SSH draft'};
}
const inventory=v=>({locals:v.tabs.map(tab=>({...tab.owner,read_only:true})),remotes:v.remotes.map(remote=>({view_id:remote.viewId,owner:{...remote.owner},
 destination:'native-only',catalog_id:null,instance:null,read_only:true,input_allowed:false,detached:false}))});

test('reload v2 preserves a bounded full forest, local cwd/presentation, remote epoch collisions and all focus IDs',()=>{
 const original=groupedView(),copy=validateReloadView(original);assert.deepEqual(copy,original);
 assert.equal(copy.remotes[0].owner.epoch,copy.remotes[1].owner.epoch);
 copy.groups[0].tree.share=100;copy.remotes[0].draft='changed';assert.equal(original.groups[0].tree.share,600);assert.equal(original.remotes[0].draft,'remote one unsent');
});
test('reload v2 rejects aliases, missing coverage, invalid renderer labels and client authority fields',()=>{
 const mutations=[v=>v.views[0].owner={},v=>v.remotes[0].catalogId=rid(1),v=>v.remotes[0].viewId='host-alias',
  v=>v.views[0].localIndex=99,v=>v.views[4].viewId=v.views[3].viewId,v=>v.groups[0].active=rid(5),
  v=>v.groups[1].tree.first=rleaf(rid(1)),v=>v.groups.pop(),v=>v.groups[1].id=v.groups[0].id,
  v=>v.tabs[0].cwd='relative',v=>v.tabs[0].presentation='foreign',v=>v.remotes[0].draft='\0',
  v=>v.groups[1].mode='pair',v=>v.groups[0].tree.arrangement='rows',v=>v.activeGroup=rid(50),
  v=>v.groups[1].tree.share=901,v=>v.remotes[0].owner.generation=0];
 for(const mutate of mutations){const invalid=groupedView();mutate(invalid);assert.throws(()=>validateReloadView(invalid));}
 const cycle=groupedView();cycle.groups[0].tree.first=cycle.groups[0].tree;assert.throws(()=>validateReloadView(cycle));
});
test('exact native reload claim advances only its active SSH owner and can restore captured in-memory drafts',async()=>{
 const {acceptReloadView}=await import('../web/ssh-reload.js');
 const original=groupedView(),native=inventory(original),active=original.remotes[1];
 const owner={...active.owner,generation:active.owner.generation+2};native.remotes[1].owner=owner;
 const next=acceptReloadView(original,{...native,claimed:{viewId:active.viewId,owner},restoreRemoteDrafts:true});
 assert.deepEqual(next.remotes[1].owner,owner);assert.equal(next.remotes[0].draft,'remote one unsent');assert.equal(next.remoteDraft,original.remoteDraft);
 assert.deepEqual(next.groups,original.groups);assert.deepEqual(next.tabs,original.tabs);
 const foreign={...owner,session:rid(999)};assert.throws(()=>acceptReloadView(original,{...native,claimed:{viewId:active.viewId,owner:foreign},restoreRemoteDrafts:true}));
 assert.throws(()=>acceptReloadView(original,{...native,restoreRemoteDrafts:true}));
});
test('fallback pruning removes absent/foreign actors, collapses trees and clears every unsent remote draft',async()=>{
 const {acceptReloadView,validateRetainedReloadView}=await import('../web/ssh-reload.js');
 const original=groupedView(),native=inventory(original);
 native.locals=native.locals.filter(local=>local.epoch!==2);
 native.remotes[1].owner={...native.remotes[1].owner,session:rid(999)};
 const next=acceptReloadView(original,native);
 assert.equal(next.tabs.length,2);assert.deepEqual(next.views.filter(view=>view.kind==='local').map(view=>view.localIndex),[0,1]);
 assert.equal(next.groups[0].active,rid(3));assert.equal(next.groups[0].mode,'nested');
 assert.deepEqual(next.groups[0].tree,rsplit('columns',rleaf(rid(1)),rleaf(rid(3)),600));
 assert.equal(next.groups[1].active,rid(4));assert.deepEqual(next.groups[1].tree,rleaf(rid(4)));assert.equal(next.groups[1].mode,undefined);
 assert.equal(next.remotes.length,1);assert.equal(next.remotes[0].draft,'');assert.equal(next.remoteDraft,'');
 assert.deepEqual(validateRetainedReloadView(next),next);
});
test('read-only local inventory rebinds only stable sessions and readonly remote generation changes never carry drafts',async()=>{
 const {acceptReloadView}=await import('../web/ssh-reload.js');const original=groupedView(),native=inventory(original);
 native.locals[0].session=rid(999);native.locals[1].generation++;
 native.remotes[0].owner.generation++;native.remotes[1].owner.generation--;
 const next=acceptReloadView(original,native);
 assert.equal(next.tabs.length,2);assert.equal(next.tabs[0].owner.generation,original.tabs[1].owner.generation+1);
 assert.deepEqual(Object.keys(next.tabs[0].owner).sort(),['epoch','generation','session']);
 assert.equal(next.remotes.length,1);assert.equal(next.remotes[0].viewId,original.remotes[0].viewId);assert.equal(next.remotes[0].draft,'');
 const unproven=inventory(original);unproven.remotes[0].owner.generation++;delete unproven.remotes[0].input_allowed;
 assert.equal(acceptReloadView(original,unproven).remotes.length,1);
});
test('fully orphaned accepted reload can be empty without becoming a valid submission or storing client drafts',async()=>{
 const {acceptReloadView,validateRetainedReloadView}=await import('../web/ssh-reload.js');
 const empty=acceptReloadView(groupedView(),{locals:[],remotes:[]});
 assert.deepEqual(empty,{version:2,tabs:[],views:[],remotes:[],groups:[],activeGroup:null,detachedLocal:null,remoteDraft:''});
 assert.deepEqual(validateRetainedReloadView(empty),empty);assert.throws(()=>validateReloadView(empty));
 const items=new Map(),storage={getItem:k=>items.get(k),setItem:(k,v)=>items.set(k,v),removeItem:k=>items.delete(k)};
 saveReloadTicket(rid(99),storage);assert.deepEqual([...items.values()],[rid(99)]);assert.equal(takeReloadTicket(storage),rid(99));
});
test('v2 keeps legacy validation unchanged and rejects invalid UTF-8 text or excessive serialized memory',()=>{
 const old=view();old.tabs[0].cwd='/project';assert.throws(()=>validateReloadView(old));delete old.tabs[0].cwd;old.tabs[0].presentation='chat';assert.throws(()=>validateReloadView(old));
 for(const change of [v=>v.tabs[0].draft='\ud800',v=>v.tabs[0].title='\udfff',v=>v.remotes[0].draft='\ud800',v=>v.remoteDraft='\udfff']){
  const invalid=groupedView();change(invalid);assert.throws(()=>validateReloadView(invalid));
 }
 const huge=groupedView();huge.tabs[0].draft='🐍'.repeat(4097);assert.throws(()=>validateReloadView(huge));
});
test('v2 accepts the full sixteen-actor forest but bounds total encoded draft storage',()=>{
 const tabs=Array.from({length:8},(_,index)=>({owner:attachment(index+1),shell:'plain',paneId:null,geometry:null,draft:' '.repeat(16384)}));
 const remotes=Array.from({length:8},(_,index)=>({viewId:rid(100+index),owner:{...attachment(100+index),epoch:1},draft:' '.repeat(16384)}));
 const views=[...tabs.map((_,localIndex)=>({id:rid(localIndex+1),kind:'local',localIndex})),
  ...remotes.map((remote,index)=>({id:rid(20+index),kind:'ssh',viewId:remote.viewId}))];
 const groups=views.map((entry,index)=>({id:rid(200+index),active:entry.id,tree:rleaf(entry.id)}));
 const full={version:2,tabs,views,remotes,groups,activeGroup:groups.at(-1).id,detachedLocal:null,remoteDraft:' '.repeat(16384)};
 assert.deepEqual(validateReloadView(full),full);
 for(const tab of full.tabs)tab.draft='\n'.repeat(16384);
 for(const remote of full.remotes)remote.draft='\n'.repeat(16384);
 full.remoteDraft='\n'.repeat(16384);assert.throws(()=>validateReloadView(full));
});
test('v2 hot reload retains group-owned metadata, explicit clears and canonical pin order during pruning',async()=>{
 const {acceptReloadView}=await import('../web/ssh-reload.js');const original=groupedView();
 original.groups[0].metadata={};original.groups[1].metadata={title:'Remote group',pinned:true,marked:true};
 const checked=validateReloadView(original);assert.deepEqual(checked.groups.map(group=>group.id),[rid(60),rid(50)]);
 const native=inventory(original);native.remotes=native.remotes.slice(0,1);
 const retained=acceptReloadView(original,native);assert.deepEqual(retained.groups[0].metadata,{title:'Remote group',pinned:true,marked:true});
 assert.deepEqual(retained.groups[1].metadata,{});retained.groups[0].metadata.title='outside';assert.equal(original.groups[1].metadata.title,'Remote group');
 for(const metadata of [{title:'x'.repeat(81)},{title:'bad\u200bname'},{pinned:1},{marked:'true'},{owner:{}},null]){
  const invalid=groupedView();invalid.groups[0].metadata=metadata;assert.throws(()=>validateReloadView(invalid));
 }
});
test('hot reload preserves private title through claim and orphan pruning without moving metadata to new groups',async()=>{
 const {acceptReloadView}=await import('../web/ssh-reload.js');const value=groupedView();
 value.groups[0].metadata={};value.groups[1].metadata={title:'Private SSH tab',privateTitle:true};
 const native=inventory(value);native.remotes=native.remotes.slice(0,1);
 const kept=acceptReloadView(value,native);assert.deepEqual(kept.groups[1].metadata,{title:'Private SSH tab',privateTitle:true});
 assert.deepEqual(kept.groups[0].metadata,{});
 const invalid=groupedView();invalid.groups[1].metadata={privateTitle:'true'};assert.throws(()=>validateReloadView(invalid));
});

test('in-memory reload retains remote command kinds without importing a local shell identity',()=>{
 const snapshot=view();
 snapshot.tabs[0].remoteKind='docker';
 snapshot.tabs[2].remoteKind='ssh';
 assert.deepEqual(validateReloadView(snapshot),snapshot);
 snapshot.tabs[1].remoteKind='ssh';
 assert.throws(()=>validateReloadView(snapshot));
 delete snapshot.tabs[1].remoteKind;
 snapshot.tabs[0].remoteKind='local';
 assert.throws(()=>validateReloadView(snapshot));
});
