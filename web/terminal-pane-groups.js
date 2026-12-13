import {paneRectangles,removePaneTree} from './pane-geometry.js';

const validPane=pane=>Number.isSafeInteger(pane)&&pane>0;
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=128&&!/[\p{Cc}\p{Cf}]/u.test(id);

export function validPaneGroupMetadata(value){
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).every(key=>['title','pinned','marked','privateTitle'].includes(key))&&
    (!Object.hasOwn(value,'title')||typeof value.title==='string'&&value.title.length<=80&&!/[\p{Cc}\p{Cf}\ud800-\udfff]/u.test(value.title))&&
    ['pinned','marked','privateTitle'].every(key=>!Object.hasOwn(value,key)||typeof value[key]==='boolean');
}
const checkedMetadata=value=>{
  if(!validPaneGroupMetadata(value))throw Error('Invalid pane group metadata.');
  return {...value};
};
const pinned=group=>group.metadata?.pinned===true;
const leaf=node=>Object.hasOwn(node,'epoch');
const cloneTree=node=>leaf(node)?{epoch:node.epoch}:{arrangement:node.arrangement,share:node.share,first:cloneTree(node.first),second:cloneTree(node.second)};
function checkedTree(tree){
  if(!paneRectangles(tree))throw Error('Invalid terminal pane group tree.');
  return cloneTree(tree);
}
const panesOf=tree=>[...paneRectangles(tree).keys()];
const defaultShares=()=>({mode:'single',splitShares:{horizontal:50,vertical:50},tripleShares:{columns:50,rows:50}});
function sharesFor(tree,patch,base=defaultShares()){
  if(patch!==undefined&&(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(key=>!['mode','splitShares','tripleShares'].includes(key))))throw Error('Invalid pane group share settings.');
  const result={};
  for(const key of ['splitShares','tripleShares']){
    const value=patch?.[key];
    if(value!==undefined&&(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(name=>!Object.hasOwn(base[key],name))))throw Error('Invalid pane group share settings.');
    result[key]={...base[key],...value};
    if(Object.values(result[key]).some(share=>!Number.isFinite(share)||share<10||share>90))throw Error('Invalid pane group share settings.');
  }
  if(!leaf(tree)&&leaf(tree.first)&&leaf(tree.second))result.splitShares[tree.arrangement==='columns'?'horizontal':'vertical']=tree.share/10;
  if(isTriple(tree)){result.tripleShares.columns=tree.share/10;result.tripleShares.rows=tree.second.share/10;}
  const shape=leaf(tree)?'single':leaf(tree.first)&&leaf(tree.second)?'pair':isTriple(tree)?'triple':'nested';
  const preferred=patch?.mode??(base.mode==='nested'&&!leaf(tree)?'nested':undefined);
  if(preferred!==undefined&&(!['single','pair','triple','nested'].includes(preferred)||
      preferred==='single'&&shape!=='single'||preferred==='pair'&&shape!=='pair'||preferred==='triple'&&shape!=='triple'||preferred==='nested'&&shape==='single'))throw Error('Invalid pane group renderer mode.');
  result.mode=preferred??shape;
  return result;
}
function isTriple(tree){
  return !leaf(tree)&&tree.arrangement==='columns'&&leaf(tree.first)&&!leaf(tree.second)&&tree.second.arrangement==='rows'&&leaf(tree.second.first)&&leaf(tree.second.second);
}
function nearestSurvivor(original,selected,remaining){
  if(!remaining)return null;
  const survivors=new Set(panesOf(remaining));
  if(survivors.has(selected))return selected;
  const first=node=>panesOf(node).find(pane=>survivors.has(pane))??null;
  const visit=node=>{
    if(leaf(node))return null;
    if(paneRectangles(node.first).has(selected))return visit(node.first)??first(node.second);
    if(paneRectangles(node.second).has(selected))return visit(node.second)??first(node.first);
    return null;
  };
  return visit(original)??panesOf(remaining)[0];
}
function snapshotOf(group){
  if(!group)return null;
  const tree=cloneTree(group.tree),panes=panesOf(tree),shares=sharesFor(tree,group.shares);
  const kind=shares.mode;
  return {id:group.id,tree,selected:group.selected,panes,shares,metadata:checkedMetadata(group.metadata??{}),layout:{
    kind,nestedTree:kind==='nested'?tree:null,splitEnabled:kind==='pair',
    splitAxis:kind==='pair'?(tree.arrangement==='columns'?'horizontal':'vertical'):null,
    splitEpochs:kind==='pair'?[...panes]:[],tripleEpochs:kind==='triple'?[...panes]:[],
    splitShares:shares.splitShares,tripleShares:shares.tripleShares,
  }};
}

// Runtime geometry identities only: local u32 epochs and larger mixed SSH keys
// remain distinct. Native attachment/input authority is deliberately elsewhere.
// Each group stores one tree; the inverse map stores only its group ID.
export function createTerminalPaneGroups({createId}={}){
  if(createId!==undefined&&typeof createId!=='function')throw Error('Invalid pane group ID factory.');
  let groups=new Map(),owners=new Map(),activeId=null,serial=0;
  function transaction(change,reservedIds=[]){
    const state={groups:new Map([...groups].map(([id,group])=>[id,{...group,tree:cloneTree(group.tree),shares:sharesFor(group.tree,group.shares),metadata:checkedMetadata(group.metadata??{})}])),active:activeId};
    const reserved=new Set([...state.groups.keys(),...reservedIds]);
    const allocate=()=>{
      let id;
      if(createId){id=createId();if(!validId(id)||reserved.has(id))throw Error('Pane group ID must be unique.');}
      else do {if(serial===Number.MAX_SAFE_INTEGER)throw Error('Pane group ID space exhausted.');id=`runtime-pane-group-${++serial}`;} while(reserved.has(id));
      reserved.add(id);return id;
    };
    const value=change(state,allocate);
    const nextOwners=new Map();
    for(const [id,group] of state.groups){
      if(!validId(id)||!validPaneGroupMetadata(group.metadata??{})||!paneRectangles(group.tree)?.has(group.selected))throw Error('Invalid pane group ownership.');
      for(const pane of panesOf(group.tree)){
        if(nextOwners.has(pane))throw Error('A terminal pane cannot belong to two groups.');
        nextOwners.set(pane,id);
      }
    }
    const ordered=[...state.groups];
    groups=new Map([...ordered.filter(([,group])=>pinned(group)),...ordered.filter(([,group])=>!pinned(group))]);owners=nextOwners;
    activeId=groups.has(state.active)?state.active:groups.keys().next().value??null;
    return value;
  }
  const groupOf=pane=>owners.get(pane)??null;
  const snapshot=id=>snapshotOf(groups.get(id));
  const active=()=>snapshot(activeId);
  const list=()=>[...groups.values()].map(snapshotOf);
  function ensure(pane,id){
    if(!validPane(pane)||id!==undefined&&!validId(id))throw Error('Invalid terminal pane identity.');
    const existing=groupOf(pane);
    if(existing){if(id!==undefined&&id!==existing)throw Error('Terminal pane already belongs to another group.');return snapshot(existing);}
    const next=transaction((state,allocate)=>{
      const next=id??allocate();
      if(state.groups.has(next))throw Error('Pane group ID already exists.');
      state.groups.set(next,{id:next,tree:{epoch:pane},selected:pane,shares:defaultShares(),metadata:{}});
      if(state.active===null)state.active=next;
      return next;
    });
    return snapshot(next);
  }
  function activate(pane){
    const group=ensure(pane);
    transaction(state=>{state.groups.get(group.id).selected=pane;state.active=group.id;});
    return snapshot(group.id);
  }
  function adopt(tree,{selected,id,shares,metadata}={},makeActive=true,newGroup=false){
    tree=checkedTree(tree);
    const incoming=panesOf(tree),prior=groups.get(id??groupOf(incoming[0]))?.selected;
    const chosen=selected??(incoming.includes(prior)?prior:incoming[0]);
    if(!incoming.includes(chosen)||id!==undefined&&!validId(id))throw Error('Select a pane in the adopted group tree.');
    const destination=id??(newGroup?null:groupOf(chosen)??groupOf(incoming[0]));
    const settings=sharesFor(tree,shares,groups.get(destination)?.shares);
    const groupMetadata=checkedMetadata(metadata===undefined?groups.get(destination)?.metadata??{}:metadata);
    const result=transaction((state,allocate)=>{
      const next=destination??allocate();
      for(const [source,group] of [...state.groups]){
        let remaining=group.tree;
        for(const pane of incoming)remaining=remaining&&removePaneTree(remaining,pane);
        if(remaining===group.tree&&source!==next)continue;
        if(remaining){
          const survivorId=source===next?allocate():source;
          const survivorMetadata=source===next?(group.metadata?.privateTitle?{privateTitle:true}:{}):checkedMetadata(group.metadata??{});
          state.groups.set(survivorId,{id:survivorId,tree:remaining,selected:nearestSurvivor(group.tree,group.selected,remaining),shares:sharesFor(remaining,undefined,group.shares),metadata:survivorMetadata});
        }else if(source!==next)state.groups.delete(source);
      }
      state.groups.set(next,{id:next,tree,selected:chosen,shares:settings,metadata:groupMetadata});
      if(makeActive||state.active===null||!state.groups.has(state.active))state.active=next;
      return next;
    },id===undefined?[]:[id]);
    return snapshot(result);
  }
  function promote(pane,{id,metadata}={}){
    if(!validPane(pane)||id!==undefined&&!validId(id))throw Error('Invalid terminal pane identity.');
    const current=groupOf(pane);
    if(current&&leaf(groups.get(current).tree)&&(id===undefined||id===current)){
      if(metadata!==undefined)setMetadata(current,metadata,true);
      return activate(pane);
    }
    if(id!==undefined&&groups.has(id)&&id!==current)throw Error('Pane group ID already exists.');
    if(id===current&&current&&!leaf(groups.get(current).tree))throw Error('Promotion requires a new group ID.');
    const original=groups.get(current);
    const inherited=original?.metadata?.privateTitle?{privateTitle:true}:{};
    return adopt({epoch:pane},{id,selected:pane,metadata:metadata===undefined?inherited:metadata,shares:sharesFor({epoch:pane},undefined,original?.shares)},true,true);
  }
  function removeFrom(state,pane){
    const entry=[...state.groups].find(([,group])=>paneRectangles(group.tree).has(pane));
    if(!entry)return null;
    const [id,group]=entry,remaining=removePaneTree(group.tree,pane);
    if(remaining)state.groups.set(id,{...group,tree:remaining,selected:nearestSurvivor(group.tree,group.selected,remaining),shares:sharesFor(remaining,undefined,group.shares)});
    else{
      const order=[...state.groups.keys()],index=order.indexOf(id);
      state.groups.delete(id);
      if(state.active===id)state.active=order.slice(index+1).find(value=>state.groups.has(value))??order.slice(0,index).reverse().find(value=>state.groups.has(value))??null;
    }
    return id;
  }
  function remove(pane){
    const id=groupOf(pane);
    if(!id)return {removed:false,group:null,active:active()};
    transaction(state=>removeFrom(state,pane));
    return {removed:true,group:snapshot(id),active:active()};
  }
  // A newly discovered pane is additive. An array is an authoritative full
  // retained roster: omitted panes are closed/forgotten, never merely hidden.
  function reconcile(panes){
    if(validPane(panes))return ensure(panes);
    if(!Array.isArray(panes)||panes.some(pane=>!validPane(pane))||new Set(panes).size!==panes.length)throw Error('Invalid retained pane roster.');
    const known=new Set(panes);
    transaction((state,allocate)=>{
      for(const pane of owners.keys())if(!known.has(pane))removeFrom(state,pane);
      for(const pane of panes)if(!owners.has(pane)){
        const id=allocate();state.groups.set(id,{id,tree:{epoch:pane},selected:pane,shares:defaultShares(),metadata:{}});
        if(state.active===null)state.active=id;
      }
    });
    return {groups:list(),active:active()};
  }
  function restore({id,tree,selected,shares,metadata={}}={}){
    if(!validId(id))throw Error('Restore requires a stable pane group ID.');
    return adopt(tree,{id,selected,shares,metadata},false);
  }
  function setMetadata(id,patch,replace=false){
    if(!groups.has(id))return null;
    if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(key=>!['title','pinned','marked','privateTitle'].includes(key)))throw Error('Invalid pane group metadata patch.');
    const metadata=replace?{}:{...groups.get(id).metadata};
    for(const [key,value] of Object.entries(patch)){if(value===undefined)delete metadata[key];else metadata[key]=value;}
    checkedMetadata(metadata);
    transaction(state=>{state.groups.get(id).metadata={...metadata};});return snapshot(id);
  }
  function move(id,direction){
    if(direction!==-1&&direction!==1)throw Error('Move a pane group by one position.');
    const entries=[...groups],index=entries.findIndex(([key])=>key===id),other=index+direction;
    if(index<0||other<0||other>=entries.length||pinned(entries[index][1])!==pinned(entries[other][1]))return false;
    [entries[index],entries[other]]=[entries[other],entries[index]];
    transaction(state=>{state.groups=new Map(entries.map(([key])=>[key,state.groups.get(key)]));});return true;
  }
  function reorder(id,target,before){
    if(id===target||!groups.has(id)||!groups.has(target)||pinned(groups.get(id))!==pinned(groups.get(target)))return false;
    const order=[...groups.keys()],index=order.indexOf(id);
    order.splice(index,1);
    const next=order.indexOf(target)+(before?0:1);
    if(index===next)return false;
    order.splice(next,0,id);
    transaction(state=>{state.groups=new Map(order.map(key=>[key,state.groups.get(key)]));});
    return true;
  }
  return {ensure,groupOf,snapshot,list,active,activate,adopt,promote,remove,reconcile,restore,setMetadata,move,reorder};
}
