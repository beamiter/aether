import {validPaneGroupMetadata} from './terminal-pane-groups.js';
import {validateMixedWorkspaceLayout,readMixedWorkspaceLayout} from './mixed-workspace-layout.js';
import {readLocalShellLayout,validPaneId,validLocalGeometry} from './local-layout.js';
import {paneRectangles} from './pane-geometry.js';

const key='aether.workspace-tab-groups.v2';
const unifiedKey='aether.workspace-unified-views.v1';
const maxBytes=512*1024;
export const MAX_WORKSPACE_TAB_GROUPS=16;
const fields=(value,names)=>value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===names.length&&names.every(name=>Object.hasOwn(value,name));

// Reuse v1's authority-free local/view validation. Only the topology changes.
export function validateWorkspaceTabGroups(value){
  try{
    if(!fields(value,['version','local','views','groups','activeGroup'])||value.version!==2||
        !Array.isArray(value.views)||!value.views.length||!Array.isArray(value.groups)||
        !value.groups.length||value.groups.length>MAX_WORKSPACE_TAB_GROUPS)return null;
    if(value.local!==null&&(!Array.isArray(value.local?.panes)||!value.local.tabs?.every(tab=>validLocalGeometry(tab?.geometry))))return null;
    const roster=validateMixedWorkspaceLayout({version:1,local:value.local,views:value.views,
      order:value.views.map(view=>view?.id),active:value.views[0]?.id});
    if(!roster)return null;
    const ids=new Set(roster.views.map(view=>view.id)),assigned=new Set(),groupIds=new Set();
    let remaining=31;
    const groups=value.groups.map(group=>{
      if(!fields(group,['id','active','tree',...(Object.hasOwn(group??{},'mode')?['mode']:[]),...(Object.hasOwn(group??{},'metadata')?['metadata']:[])])||!validPaneId(group.id)||groupIds.has(group.id))throw Error('Invalid group identity');
      if(Object.hasOwn(group,'metadata')&&!validPaneGroupMetadata(group.metadata))throw Error('Invalid pane group metadata');
      groupIds.add(group.id);
      const leaves=new Set();let nodes=15;
      const visit=node=>{
        if(--remaining<0||--nodes<0)throw Error('Workspace tree limit');
        if(fields(node,['viewId'])&&ids.has(node.viewId)&&!assigned.has(node.viewId)){
          assigned.add(node.viewId);leaves.add(node.viewId);return {viewId:node.viewId};
        }
        if(!fields(node,['arrangement','share','first','second'])||!['rows','columns'].includes(node.arrangement)||
            !Number.isInteger(node.share)||node.share<100||node.share>900)throw Error('Invalid workspace split');
        return {arrangement:node.arrangement,share:node.share,first:visit(node.first),second:visit(node.second)};
      };
      const tree=visit(group.tree);
      if(!leaves.has(group.active))throw Error('Group focus is outside its tree');
      if(group.mode!==undefined||Object.hasOwn(group,'mode')){
        const allLocal=[...leaves].every(id=>roster.views.find(view=>view.id===id).kind==='local');
        if(!['pair','triple','nested'].includes(group.mode)||
            group.mode==='nested'&&leaves.size<2||
            group.mode==='pair'&&(!allLocal||leaves.size!==2)||
            group.mode==='triple'&&(!allLocal||leaves.size!==3||tree.arrangement!=='columns'||
              !Object.hasOwn(tree.first,'viewId')||tree.second.arrangement!=='rows'))throw Error('Group renderer does not match its topology');
      }
      return {id:group.id,active:group.active,tree,...(group.mode===undefined?{}:{mode:group.mode}),
        ...(Object.hasOwn(group,'metadata')?{metadata:{...group.metadata}}:{})};
    });
    if(assigned.size!==ids.size||!groupIds.has(value.activeGroup))return null;
    const clean={version:2,local:roster.local,views:roster.views,groups:[...groups.filter(group=>group.metadata?.pinned),...groups.filter(group=>!group.metadata?.pinned)],activeGroup:value.activeGroup};
    return new TextEncoder().encode(JSON.stringify(clean)).length<=maxBytes?clean:null;
  }catch{return null;}
}

function sourceToken(environment){
  const storage=environment.localStorage;
  if(!storage)throw Error('Storage unavailable');
  // Probe access separately because the compatible readers intentionally return
  // null when storage is denied. A failed probe must never bind a new record.
  const raw=storage.getItem('aether.mixed-workspace-layout.v1');
  storage.getItem('aether.local-shell-layout');storage.getItem('aether.local-shell-layout.v5');
  if(raw?.length>maxBytes*2)throw Error('Legacy workspace too large');
  let cleared=false;
  try{const value=JSON.parse(raw);cleared=value?.storageVersion===1&&value.layout===null;}catch{/* Invalid old records carry no restore authority. */}
  return JSON.stringify([readLocalShellLayout(environment),readMixedWorkspaceLayout(environment),cleared]);
}

// Older versions reject the *entire* roster on an unfamiliar mode. Keep
// their local, mixed and grouped mirrors mutually readable as Block. Only
// the current grouped checkpoint owns the extra display preference.
export function compatibleLocalPresentation(local){
  if(!local?.tabs.some(tab=>tab.presentation==='unified'))return local;
  return {...local,tabs:local.tabs.map(tab=>tab.presentation==='unified'?{...tab,presentation:'block'}:tab)};
}

function restoreUnifiedViews(layout,storage){
  try{
    const raw=storage.getItem(unifiedKey);
    if(!raw||raw.length>320)return;
    const ids=JSON.parse(raw);
    if(!Array.isArray(ids)||ids.length>8||new Set(ids).size!==ids.length||!ids.every(validPaneId))return;
    // View identities survive group moves. Slot numbers do not. Stale
    // preferences never relabel a replacement, a remote view, or a Shell.
    for(const view of layout.views){
      if(view.kind!=='local'||!ids.includes(view.id))continue;
      const tab=layout.local.tabs[view.localIndex];
      if(tab.shell==='jsh'&&tab.presentation==='block')tab.presentation='unified';
    }
  }catch{/* A broken optional preference cannot invalidate the workspace. */}
}

export function saveWorkspaceTabGroups(layout,environment=globalThis){
  try{
    const clean=layout===null?null:validateWorkspaceTabGroups(layout);
    if(layout!==null&&!clean)return false;
    const ids=clean?.views.filter(view=>view.kind==='local'&&
      clean.local.tabs[view.localIndex].presentation==='unified').map(view=>view.id)??[];
    if(clean)clean.local=compatibleLocalPresentation(clean.local);
    const record=JSON.stringify({storageVersion:1,source:sourceToken(environment),layout:clean});
    if(new TextEncoder().encode(record).length>maxBytes*2)return false;
    const storage=environment.localStorage;
    if(ids.length)storage.setItem(unifiedKey,JSON.stringify(ids));
    else if(storage.getItem(unifiedKey)!=null)storage.removeItem(unifiedKey);
    storage.setItem(key,record);return true;
  }catch{return false;}
}
export function readWorkspaceTabGroupsState(environment=globalThis){
  const state=(layout,reason,warning=null)=>({layout,reason,warning});
  try{
    const raw=environment.localStorage.getItem(key);
    if(raw===null||raw===undefined)return state(null,'missing');
    if(!raw||raw.length>maxBytes*2)return state(null,'invalid','Saved tab groups are invalid.');
    let record;
    try{record=JSON.parse(raw);}catch{return state(null,'invalid','Saved tab groups are invalid.');}
    if(!fields(record,['storageVersion','source','layout'])||record.storageVersion!==1||typeof record.source!=='string')return state(null,'invalid','Saved tab groups are invalid.');
    if(record.source!==sourceToken(environment))return state(null,'legacy-changed','Saved tab groups were superseded by a layout written by an older version.');
    if(record.layout===null)return state(null,'cleared');
    const layout=validateWorkspaceTabGroups(record.layout);
    if(layout)restoreUnifiedViews(layout,environment.localStorage);
    return layout?state(layout,'saved'):state(null,'invalid','Saved tab groups are invalid.');
  }catch{return state(null,'unavailable','Saved tab groups could not be read from storage.');}
}
export function readWorkspaceTabGroups(environment=globalThis){return readWorkspaceTabGroupsState(environment).layout;}

const randomId=()=>globalThis.crypto.randomUUID().replaceAll('-','');
export function migrateWorkspaceTabGroups(legacy,{local=null,createId=randomId,legacyAxis='horizontal',legacyShare=500,legacyMode,geometry={rows:24,cols:80}}={}){
  try{
    if(legacy?.version===2)return migrateWorkspaceTabGroupMetadata(legacy);
    let old;
    if(legacy){old=validateMixedWorkspaceLayout({...legacy,version:legacy.version??1});if(!old)return null;}
    else{
      if(!local||!Array.isArray(local.tabs)||!local.tabs.length||!validLocalGeometry(geometry))return null;
      const tabs=local.tabs.map(tab=>({...tab,geometry:tab.geometry??{...geometry}}));
      const normalized={...local,tabs,panes:local.panes??(local.split?[0,1]:[])};
      const views=tabs.map((_,localIndex)=>({id:createId(),kind:'local',localIndex}));
      let tree;
      if(local.tree){
        const rectangles=paneRectangles(local.tree);
        if(!rectangles||[...rectangles.keys()].some(index=>index>views.length))return null;
        const convert=node=>Object.hasOwn(node,'epoch')?{viewId:views[node.epoch-1]?.id}:
          {arrangement:node.arrangement,share:node.share,first:convert(node.first),second:convert(node.second)};
        tree=convert(local.tree);
      }else if(local.split){
        const [first,second]=normalized.panes;
        tree={arrangement:legacyAxis==='vertical'?'rows':'columns',share:legacyShare,first:{viewId:views[first]?.id},second:{viewId:views[second]?.id}};
      }
      old=validateMixedWorkspaceLayout({version:1,local:normalized,views,order:views.map(view=>view.id),active:views[local.active]?.id,...(tree?{tree}:{})});
      if(!old)return null;
    }
    // Pre-v5 local snapshots did not persist a physical geometry. Their launch
    // defaults become explicit without changing shell/history/cwd metadata.
    if(old.local){
      if(!validLocalGeometry(geometry))return null;
      old.local={...old.local,tabs:old.local.tabs.map(tab=>({...tab,geometry:tab.geometry??{...geometry}})),
        panes:old.local.panes??(old.local.split?[0,1]:[])};
    }
    let mode=legacyMode??(!legacy&&local?.split?'pair':undefined);
    if(!old.tree&&old.local){
      const byIndex=index=>old.views.find(view=>view.kind==='local'&&view.localIndex===index)?.id;
      if(old.local.tree){
        const convert=node=>Object.hasOwn(node,'epoch')?{viewId:byIndex(node.epoch-1)}:
          {arrangement:node.arrangement,share:node.share,first:convert(node.first),second:convert(node.second)};
        old.tree=convert(old.local.tree);mode??='nested';
      }else if(old.local.split){
        const [first,second]=old.local.panes;
        old.tree={arrangement:legacyAxis==='vertical'?'rows':'columns',share:legacyShare,first:{viewId:byIndex(first)},second:{viewId:byIndex(second)}};mode??='pair';
      }
    }
    if(old.tree)mode??='nested';
    const visible=new Set();
    const collect=node=>{if(Object.hasOwn(node,'viewId'))visible.add(node.viewId);else{collect(node.first);collect(node.second);}};
    if(old.tree)collect(old.tree);
    if(visible.size===1)mode=undefined;
    const groups=[];let treeGroup=null;
    for(const id of old.order){
      if(visible.has(id)){
        if(!treeGroup){treeGroup={id:createId(),active:visible.has(old.active)?old.active:[...visible][0],tree:old.tree,...(mode===undefined?{}:{mode})};groups.push(treeGroup);}
      }else groups.push({id:createId(),active:id,tree:{viewId:id}});
    }
    const selected=groups.find(group=>group===treeGroup?visible.has(old.active):group.active===old.active);
    return migrateWorkspaceTabGroupMetadata({version:2,local:old.local,views:old.views,groups,activeGroup:selected?.id});
  }catch{return null;}
}

const checkpointKeys=[
  'aether.local-shell-layout',
  'aether.local-shell-layout.v5',
  'aether.local-shell-layout.preview-v1',
  'aether.mixed-workspace-layout.v1',
  unifiedKey,
  key,
];

// A synchronous multi-record checkpoint with best-effort rollback. This is not
// an ACID storage transaction: if the backend also refuses rollback, false is
// still returned and some changed records can remain. Source fingerprints
// reject mismatched mirrors, but a forbidden v2 restore can leave a valid newer
// record. Callers must report an unconfirmed save, not guaranteed restoration.
export function writeWorkspaceTabGroupCheckpoint(write,environment=globalThis){
  let storage,before;
  try{
    if(typeof write!=='function')return false;
    storage=environment.localStorage;
    before=checkpointKeys.map(name=>[name,storage.getItem(name)??null]);
  }catch{return false;}
  let result;
  try{result=write();}catch{result=false;}
  if(result===true)return true;
  const changed=before.filter(([name,value])=>{
    try{return (storage.getItem(name)??null)!==value;}catch{return true;}
  });
  // A delegated branch that did not attempt a checkpoint is a valid no-op.
  if(result===undefined&&changed.length===0)return true;
  // Remove newly introduced records first. This releases quota before restoring
  // older, potentially larger values. Publish the prior v2 record last.
  for(const [name,value] of changed.filter(([,value])=>value===null)){
    try{storage.removeItem(name);}catch{/* Continue restoring independent records. */}
  }
  for(const [name,value] of changed.filter(([,value])=>value!==null)){
    try{storage.setItem(name,value);}catch{/* A denied rollback cannot be claimed as success. */}
  }
  return false;
}


// Only singleton local tabs have an unambiguous legacy owner for tab metadata.
// Explicit metadata (including {}) is a durable clear sentinel, never a cue to
// copy old per-pane fields back into a deliberately cleared logical tab.
export function migrateWorkspaceTabGroupMetadata(value){
  const clean=validateWorkspaceTabGroups(value);if(!clean)return null;
  const byId=new Map(clean.groups.map(group=>[group.id,group]));
  const groups=value.groups.map(original=>{
    const group=byId.get(original.id);
    if(Object.hasOwn(group,'metadata')||!Object.hasOwn(group.tree,'viewId'))return group;
    const view=clean.views.find(view=>view.id===group.tree.viewId);
    if(view.kind!=='local')return group;
    const tab=clean.local.tabs[view.localIndex],metadata={};
    for(const key of ['title','pinned','marked'])if(tab[key]!==undefined)metadata[key]=tab[key];
    return {...group,metadata};
  });
  return validateWorkspaceTabGroups({...clean,groups});
}
