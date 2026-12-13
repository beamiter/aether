import {validPaneGroupMetadata} from './terminal-pane-groups.js';
import {paneRectangles,removePaneTree} from './pane-geometry.js';
import {validTabMetadata} from './local-layout.js';
// A reload carries only a one-use native ticket in sessionStorage. Drafts and
// retained pane metadata stay in native memory, never in the saved SSH catalog.
const key='aether.ssh-writer-reload';
const hex=value=>typeof value==='string'&&/^[a-f0-9]{32}$/.test(value);
const uint=value=>Number.isInteger(value)&&value>0&&value<=0xffffffff;
const keys=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).sort().join(',')===names.slice().sort().join(',');
const owner=value=>keys(value,['session','epoch','generation'])&&hex(value.session)&&uint(value.epoch)&&uint(value.generation);
const draft=value=>typeof value==='string'&&!value.includes('\0')&&new TextEncoder().encode(value).length<=16384;
function validateReloadViewV1(value){
 const fail=()=>{throw new Error('Invalid retained terminal layout.');};
 if(!keys(value,['version','tabs','splitEnabled','splitEpochs','detachedLocal','remoteDraft',...(value?.tree===undefined?[]:['tree'])])||value.version!==1||
    !Array.isArray(value.tabs)||value.tabs.length>8||typeof value.splitEnabled!=='boolean'||
    !Array.isArray(value.splitEpochs)||!draft(value.remoteDraft))fail();
 const epochs=new Set(),sessions=new Set(),panes=new Set();
 for(const tab of value.tabs){
  if(!keys(tab,['owner','shell','paneId','geometry','draft',...['remoteKind','title','pinned','marked'].filter(key=>Object.hasOwn(tab,key))])||!validTabMetadata(tab)||!owner(tab.owner)||
     epochs.has(tab.owner.epoch)||sessions.has(tab.owner.session)||!['plain','jsh'].includes(tab.shell)||!draft(tab.draft)||
     tab.remoteKind!==undefined&&(!['ssh','docker','remote'].includes(tab.remoteKind)||tab.shell!=='plain')||
     tab.paneId!==null&&(!hex(tab.paneId)||tab.shell!=='jsh'||panes.has(tab.paneId))||
     tab.geometry!==null&&(!keys(tab.geometry,['rows','cols'])||!Number.isInteger(tab.geometry.rows)||tab.geometry.rows<1||tab.geometry.rows>128||
       !Number.isInteger(tab.geometry.cols)||tab.geometry.cols<1||tab.geometry.cols>256))fail();
  epochs.add(tab.owner.epoch);sessions.add(tab.owner.session);if(tab.paneId!==null)panes.add(tab.paneId);
 }
 if(value.tree!==undefined){
  const rectangles=paneRectangles(value.tree);
  if(!rectangles||rectangles.size<2||[...rectangles.keys()].some(epoch=>!epochs.has(epoch)))fail();
 }
 if(value.splitEpochs.length!==(value.splitEnabled?2:0)||new Set(value.splitEpochs).size!==value.splitEpochs.length||
    value.splitEpochs.some(epoch=>!epochs.has(epoch))||value.detachedLocal!==null&&(!owner(value.detachedLocal)||
      !value.tabs.some(tab=>tab.owner.session===value.detachedLocal.session&&tab.owner.epoch===value.detachedLocal.epoch&&tab.owner.generation===value.detachedLocal.generation)))fail();
 return JSON.parse(JSON.stringify(value));
}
export function saveReloadTicket(ticket,storage=globalThis.sessionStorage){
 if(!hex(ticket)||!storage)throw new Error('One-use SSH recovery storage is unavailable.');
 storage.setItem(key,ticket);
 if(storage.getItem(key)!==ticket)throw new Error('One-use SSH recovery storage is unavailable.');
}
export function takeReloadTicket(storage=globalThis.sessionStorage){
 if(!storage)return null;
 const ticket=storage.getItem(key);storage.removeItem(key);
 if(ticket!==null&&ticket!==undefined&&!hex(ticket))throw new Error('The one-use SSH recovery ticket is invalid.');
 return ticket??null;
}

// Retained epochs come from the native manager, never from the saved launch
// layout. Dead panes are removed rather than reopened or granted a new owner.
export function retainedReloadView(value,epochs){
 if(value?.version!==1)throw new Error('Use exact retained actor identities for grouped reload.');
 const view=validateReloadViewV1(value);
 if(!Array.isArray(epochs)||epochs.length>8||epochs.some(epoch=>!uint(epoch))||new Set(epochs).size!==epochs.length)throw new Error('Invalid retained local shell list.');
 view.tabs=view.tabs.filter(tab=>epochs.includes(tab.owner.epoch));
 const kept=new Set(view.tabs.map(tab=>tab.owner.epoch));
 if(view.tree){
  for(const epoch of paneRectangles(view.tree).keys())if(!kept.has(epoch))view.tree=removePaneTree(view.tree,epoch);
  if((paneRectangles(view.tree)?.size??0)<2)delete view.tree;
 }
 if(view.splitEpochs.some(epoch=>!kept.has(epoch))){view.splitEnabled=false;view.splitEpochs=[];}
 if(view.detachedLocal&&!kept.has(view.detachedLocal.epoch))view.detachedLocal=null;
 view.remoteDraft='';
 return validateReloadView(view);
}

const nativeViewId=value=>hex(value)||typeof value==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const sameActor=(a,b)=>a?.session===b?.session&&a?.epoch===b?.epoch;
const sameOwner=(a,b)=>sameActor(a,b)&&a.generation===b.generation;
const maxReloadBytes=384*1024;
const utf8Text=value=>typeof value==='string'&&!/[\ud800-\udfff]/u.test(value);

function validateReloadViewV2(value,accepted=false){
 const fail=()=>{throw new Error('Invalid retained terminal layout.');};
 if(!keys(value,['version','tabs','views','remotes','groups','activeGroup','detachedLocal','remoteDraft'])||value.version!==2||
    !Array.isArray(value.tabs)||value.tabs.length>8||!Array.isArray(value.remotes)||value.remotes.length>8||
    !Array.isArray(value.views)||value.views.length>16||!Array.isArray(value.groups)||value.groups.length>16||!draft(value.remoteDraft)||!utf8Text(value.remoteDraft))fail();
 if(!value.views.length){
  if(!accepted||value.tabs.length||value.remotes.length||value.groups.length||value.activeGroup!==null||value.detachedLocal!==null||value.remoteDraft!=='')fail();
  return JSON.parse(JSON.stringify(value));
 }
 const stripped=value.tabs.map(tab=>{
  if(!keys(tab,['owner','shell','paneId','geometry','draft',...['remoteKind','title','pinned','marked','cwd','presentation'].filter(key=>Object.hasOwn(tab??{},key))])||
     tab.remoteKind!==undefined&&tab.cwd!==undefined||!validTabMetadata(tab)||!utf8Text(tab.draft)||tab.title!==undefined&&!utf8Text(tab.title)||tab.presentation!==undefined&&!['terminal','block','unified','chat'].includes(tab.presentation))fail();
  const {cwd,presentation,...old}=tab;return old;
 });
 validateReloadViewV1({version:1,tabs:stripped,splitEnabled:false,splitEpochs:[],detachedLocal:value.detachedLocal,remoteDraft:value.remoteDraft});
 const remotes=new Map();
 for(const remote of value.remotes){
  if(!keys(remote,['viewId','owner','draft'])||!nativeViewId(remote.viewId)||!owner(remote.owner)||!draft(remote.draft)||!utf8Text(remote.draft)||remotes.has(remote.viewId))fail();
  remotes.set(remote.viewId,remote);
 }
 const views=new Map(),locals=new Set(),remoteRefs=new Set();
 for(const view of value.views){
  if(!hex(view?.id)||views.has(view.id))fail();
  if(view.kind==='local'){
   if(!keys(view,['id','kind','localIndex'])||!Number.isInteger(view.localIndex)||view.localIndex<0||view.localIndex>=value.tabs.length||locals.has(view.localIndex))fail();
   locals.add(view.localIndex);
  }else if(view.kind==='ssh'){
   if(!keys(view,['id','kind','viewId'])||!remotes.has(view.viewId)||remoteRefs.has(view.viewId))fail();
   remoteRefs.add(view.viewId);
  }else fail();
  views.set(view.id,view);
 }
 if(locals.size!==value.tabs.length||remoteRefs.size!==remotes.size||!value.groups.length)fail();
 const groups=new Map(),assigned=new Set();let nodes=31;
 for(const group of value.groups){
  if(!keys(group,['id','active','tree',...(Object.hasOwn(group??{},'mode')?['mode']:[]),...(Object.hasOwn(group??{},'metadata')?['metadata']:[])])||!hex(group.id)||groups.has(group.id))fail();
  if(Object.hasOwn(group,'metadata')&&!validPaneGroupMetadata(group.metadata))fail();
  let budget=15;const leaves=[];
  const visit=node=>{
   if(--nodes<0||--budget<0)fail();
   if(keys(node,['viewId'])){
    if(!views.has(node.viewId)||assigned.has(node.viewId))fail();
    assigned.add(node.viewId);leaves.push(node.viewId);return;
   }
   if(!keys(node,['arrangement','share','first','second'])||!['rows','columns'].includes(node.arrangement)||
      !Number.isInteger(node.share)||node.share<100||node.share>900)fail();
   visit(node.first);visit(node.second);
  };
  visit(group.tree);
  if(!leaves.includes(group.active))fail();
  if(Object.hasOwn(group,'mode')){
   const local=leaves.every(id=>views.get(id).kind==='local');
   if(!['pair','triple','nested'].includes(group.mode)||group.mode==='pair'&&(!local||leaves.length!==2)||
      group.mode==='triple'&&(!local||leaves.length!==3||group.tree.arrangement!=='columns'||
       !Object.hasOwn(group.tree.first,'viewId')||group.tree.second.arrangement!=='rows'))fail();
  }
  groups.set(group.id,group);
 }
 if(assigned.size!==views.size||!groups.has(value.activeGroup)||
    !accepted&&views.get(groups.get(value.activeGroup).active).kind!=='ssh')fail();
 if(new TextEncoder().encode(JSON.stringify(value)).length>maxReloadBytes)fail();
 const clean=JSON.parse(JSON.stringify(value));
 clean.groups=[...clean.groups.filter(group=>group.metadata?.pinned),...clean.groups.filter(group=>!group.metadata?.pinned)];
 return clean;
}

// Submission requires a complete v2 forest and an active SSH target. A pruned
// recovery can be empty or locally focused, but carries no input permission.
export function validateReloadView(value){return value?.version===2?validateReloadViewV2(value):validateReloadViewV1(value);}
export function validateRetainedReloadView(value){return value?.version===2?validateReloadViewV2(value,true):validateReloadViewV1(value);}

function pruneReloadTree(tree,keep){
 if(Object.hasOwn(tree,'viewId'))return keep.has(tree.viewId)?tree:null;
 const first=pruneReloadTree(tree.first,keep),second=pruneReloadTree(tree.second,keep);
 return first&&second?{...tree,first,second}:first??second;
}
function reloadLeaves(tree){return Object.hasOwn(tree,'viewId')?[tree.viewId]:[...reloadLeaves(tree.first),...reloadLeaves(tree.second)];}
function survivingFocus(tree,active,kept){
 const inside=node=>reloadLeaves(node).includes(active);
 const first=node=>reloadLeaves(node).find(id=>kept.has(id))??null;
 const visit=node=>{
  if(Object.hasOwn(node,'viewId'))return null;
  if(inside(node.first))return visit(node.first)??first(node.second);
  if(inside(node.second))return visit(node.second)??first(node.first);
  return null;
 };
 return kept.has(active)?active:visit(tree)??first(tree);
}

// Native inventories are evidence for retention only, never a reconnect plan.
// Only the separately claimed actor can acquire the native input grant, which
// intentionally is not represented anywhere in this metadata.
export function acceptReloadView(value,{locals=[],remotes=[],claimed=null,restoreRemoteDrafts=false}={}){
 const view=validateReloadView(value);
 if(view.version!==2)throw new Error('Grouped reload requires version 2 metadata.');
 if(!Array.isArray(locals)||locals.length>8||!Array.isArray(remotes)||remotes.length>8)throw new Error('Invalid retained terminal inventory.');
 const localActors=new Map();
 for(const entry of locals){
  const actor=entry?.owner??entry;
  if(!actor||!hex(actor.session)||!uint(actor.epoch)||actor.generation!==undefined&&!uint(actor.generation)||localActors.has(actor.epoch))throw new Error('Invalid retained local shell identity.');
  localActors.set(actor.epoch,actor);
 }
 const remoteActors=new Map();
 for(const entry of remotes){
  const id=entry?.view_id??entry?.viewId;
  if(!nativeViewId(id)||!owner(entry.owner)||remoteActors.has(id))throw new Error('Invalid retained SSH actor identity.');
  remoteActors.set(id,entry);
 }
 const selected=view.views.find(entry=>entry.id===view.groups.find(group=>group.id===view.activeGroup).active);
 if(claimed){
  const old=view.remotes.find(remote=>remote.viewId===claimed.viewId),native=remoteActors.get(claimed.viewId);
  if(!old||!owner(claimed.owner)||!sameActor(old.owner,claimed.owner)||claimed.owner.generation<=old.owner.generation||
     !native||!sameOwner(native.owner,claimed.owner)||selected.kind!=='ssh'||selected.viewId!==claimed.viewId)throw new Error('The SSH reload claim changed its retained target.');
 }
 if(restoreRemoteDrafts&&!claimed)throw new Error('Remote drafts require a completed one-use claim.');
 const tabs=[],localIndex=new Map();
 view.tabs.forEach((tab,index)=>{
  const actor=localActors.get(tab.owner.epoch);
  if(!sameActor(actor,tab.owner)||actor.generation!==undefined&&actor.generation<tab.owner.generation)return;
  localIndex.set(index,tabs.length);tabs.push({...tab,owner:actor.generation===undefined?tab.owner:{session:actor.session,epoch:actor.epoch,generation:actor.generation}});
 });
 const retainedRemotes=view.remotes.flatMap(remote=>{
  const native=remoteActors.get(remote.viewId);
  if(!native||!sameActor(native.owner,remote.owner))return [];
  const exact=sameOwner(native.owner,remote.owner),claim=claimed?.viewId===remote.viewId;
  const reader=!restoreRemoteDrafts&&native.read_only===true&&native.input_allowed===false&&native.owner.generation>remote.owner.generation;
  if(!exact&&!claim&&!reader)return [];
  return [{...remote,owner:{...native.owner},draft:restoreRemoteDrafts?remote.draft:''}];
 });
 const remoteIds=new Set(retainedRemotes.map(remote=>remote.viewId));
 const views=view.views.flatMap(entry=>entry.kind==='local'?
  localIndex.has(entry.localIndex)?[{...entry,localIndex:localIndex.get(entry.localIndex)}]:[]:
  remoteIds.has(entry.viewId)?[entry]:[]);
 const kept=new Set(views.map(entry=>entry.id));
 const groups=view.groups.flatMap(group=>{
  const tree=pruneReloadTree(group.tree,kept);if(!tree)return [];
  let mode=group.mode;const leaves=reloadLeaves(tree);
  if(mode==='nested'&&leaves.length===1||mode==='pair'&&leaves.length!==2||mode==='triple'&&(leaves.length!==3||tree.arrangement!=='columns'||
      !Object.hasOwn(tree.first,'viewId')||tree.second.arrangement!=='rows'))mode=leaves.length>1?'nested':undefined;
  return [{id:group.id,active:survivingFocus(group.tree,group.active,kept),tree,...(mode===undefined?{}:{mode}),
    ...(Object.hasOwn(group,'metadata')?{metadata:{...group.metadata}}:{})}];
 });
 const activeGroup=groups.find(group=>group.id===view.activeGroup)?.id??groups[0]?.id??null;
 const detachedLocal=view.detachedLocal?tabs.find(tab=>sameActor(tab.owner,view.detachedLocal))?.owner??null:null;
 return validateReloadViewV2({version:2,tabs,views,remotes:retainedRemotes,groups,activeGroup,detachedLocal,
  remoteDraft:restoreRemoteDrafts&&remoteIds.has(selected.viewId)?view.remoteDraft:''},true);
}
