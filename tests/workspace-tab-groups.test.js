import test from 'node:test';
import assert from 'node:assert/strict';
import {compatibleLocalPresentation,validateWorkspaceTabGroups as validate,saveWorkspaceTabGroups as save,readWorkspaceTabGroups as read,
  readWorkspaceTabGroupsState as state,migrateWorkspaceTabGroups as migrate,writeWorkspaceTabGroupCheckpoint as checkpoint} from '../web/workspace-tab-groups.js';
import {saveLocalShellLayout,readLocalShellLayout,saveThreePaneLayout,readThreePaneLayout} from '../web/local-layout.js';
import {saveMixedWorkspaceLayout,readMixedWorkspaceLayout} from '../web/mixed-workspace-layout.js';
const id=n=>n.toString(16).padStart(32,'0');
const ids=()=>{let n=100;return()=>id(++n);};
const leaf=viewId=>({viewId});
const split=(arrangement,first,second,share=500)=>({arrangement,share,first,second});
const tab=(extra={})=>({shell:'plain',presentation:'terminal',geometry:{rows:24,cols:80},...extra});
function fixture(){
 return {version:2,local:{tabs:[tab({shell:'jsh',presentation:'chat',paneId:id(90),cwd:'/project/one',title:'Build',pinned:true,marked:true}),tab({cwd:'/project/two'})],active:1,split:false,panes:[]},
 views:[{id:id(1),kind:'local',localIndex:0},{id:id(2),kind:'local',localIndex:1},
  {id:id(3),kind:'ssh',catalogId:id(30)},{id:id(4),kind:'ssh',catalogId:id(40)}],
 groups:[{id:id(10),active:id(1),tree:split('columns',leaf(id(1)),leaf(id(2)),300),mode:'pair'},
  {id:id(20),active:id(4),tree:split('rows',leaf(id(3)),leaf(id(4)),700),mode:'nested'}],activeGroup:id(20)};
}
const environment=()=>{const values=new Map();return {localStorage:{getItem:key=>values.get(key)??null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}};};
function legacy(){const {local,views}=fixture();return {version:1,local,views,order:[id(3),id(2),id(4),id(1)],active:id(4),tree:split('columns',leaf(id(1)),leaf(id(3)),350)};}

test('v2 round trip keeps independent topology, group order/focus and all local metadata',()=>{
 const layout=fixture(),env=environment();assert(save(layout,env));assert.deepEqual(read(env),layout);
 assert.equal(state(env).reason,'saved');
 const clean=validate(layout);layout.groups[0].tree.share=900;layout.local.tabs[0].title='changed';
 assert.equal(clean.groups[0].tree.share,300);assert.equal(clean.local.tabs[0].title,'Build');
});
test('every view belongs to exactly one group and every focus belongs to its own group',()=>{
 const mutations=[v=>v.groups.pop(),v=>v.groups[1].tree.first=leaf(id(1)),v=>v.groups[0].active=id(3),
  v=>v.activeGroup=id(99),v=>v.groups[1].id=v.groups[0].id,v=>v.views[1].id=id(1),v=>v.views[1].localIndex=0,
  v=>v.views[3].catalogId=v.views[2].catalogId,v=>v.groups[0].tree.first=leaf(id(99)),v=>v.groups[0].owner={},
  v=>v.views[0].owner={},v=>v.local.tabs[0].cwd='relative',v=>delete v.local.tabs[0].geometry];
 for(const mutate of mutations){const value=fixture();mutate(value);assert.equal(validate(value),null);}
});
test('renderer modes are structural contracts and cannot label SSH leaves as legacy local surfaces',()=>{
 const pair=fixture();pair.groups[1].mode='pair';assert.equal(validate(pair),null);
 const value=fixture();value.views=value.views.slice(0,2);value.groups=value.groups.slice(0,1);value.activeGroup=id(10);
 value.local.tabs.push(tab());value.views.push({id:id(5),kind:'local',localIndex:2});
 value.groups[0].tree=split('columns',leaf(id(1)),split('rows',leaf(id(2)),leaf(id(5))));value.groups[0].mode='triple';
 assert(validate(value));value.groups[0].tree.arrangement='rows';assert.equal(validate(value),null);
 value.groups[0].mode='unknown';assert.equal(validate(value),null);
 delete value.groups[0].mode;assert(validate(value));
});
test('forest bounds allow sixteen singleton tabs and two eight-pane groups while rejecting oversized groups/cycles',()=>{
 const value={version:2,local:{tabs:Array.from({length:8},()=>tab()),active:0,split:false,panes:[]},
  views:Array.from({length:16},(_,index)=>index<8?{id:id(index+1),kind:'local',localIndex:index}:{id:id(index+1),kind:'ssh',catalogId:id(index+50)}),groups:[],activeGroup:id(100)};
 value.groups=value.views.map((view,index)=>({id:id(index+100),active:view.id,tree:leaf(view.id)}));assert(validate(value));
 value.groups[0].mode='nested';assert.equal(validate(value),null);delete value.groups[0].mode;
 const tree=views=>views.length===1?leaf(views[0].id):split('columns',leaf(views[0].id),tree(views.slice(1)));
 value.groups=[{id:id(100),active:id(1),tree:tree(value.views.slice(0,8))},{id:id(101),active:id(9),tree:tree(value.views.slice(8))}];assert(validate(value));
 value.groups[0].tree=tree(value.views.slice(0,9));assert.equal(validate(value),null);
 const cyclic=fixture();cyclic.groups[0].tree.first=cyclic.groups[0].tree;assert.equal(validate(cyclic),null);
 for(const share of [99,901,100.5,NaN]){const malformed=fixture();malformed.groups[0].tree.share=share;assert.equal(validate(malformed),null);}
});
test('v2 storage never changes compatible snapshots and emits a warning when an older writer supersedes it',()=>{
 const env=environment(),old=legacy();assert(saveLocalShellLayout(old.local,env));assert(saveMixedWorkspaceLayout(old,env));
 const localBefore=JSON.stringify(readLocalShellLayout(env)),mixedBefore=JSON.stringify(readMixedWorkspaceLayout(env));
 assert(save(fixture(),env));assert.equal(JSON.stringify(readLocalShellLayout(env)),localBefore);assert.equal(JSON.stringify(readMixedWorkspaceLayout(env)),mixedBefore);
 assert(saveMixedWorkspaceLayout({...old,active:id(2)},env));assert.equal(read(env),null);
 assert.equal(state(env).reason,'legacy-changed');assert.match(state(env).warning,/older version/);
 assert(save(fixture(),env));assert(saveLocalShellLayout({...old.local,active:0},env));assert.equal(state(env).reason,'legacy-changed');
});
test('explicit clear is distinguishable, failed writes preserve old v2 data, inaccessible storage fails closed',()=>{
 const env=environment();assert(save(fixture(),env));const old=read(env);
 const setter=env.localStorage.setItem;env.localStorage.setItem=()=>{throw Error('quota');};
 assert.equal(save(fixture(),env),false);assert.deepEqual(read(env),old);env.localStorage.setItem=setter;
 assert(save(null,env));assert.equal(state(env).reason,'cleared');assert.equal(read(env),null);
 const denied={localStorage:{getItem(){throw Error('denied');},setItem(){throw Error('denied');}}};
 assert.equal(save(fixture(),denied),false);assert.equal(state(denied).reason,'unavailable');
});
test('v1 migration groups the visible tree once, preserves parked order and selects a parked active view',()=>{
 const old=legacy(),before=JSON.stringify(old),next=migrate(old,{createId:ids()});assert(next);
 assert.deepEqual(next.groups.map(group=>group.active),[id(1),id(2),id(4)]);
 assert.equal(next.groups[0].tree.share,350);assert.equal(next.groups[0].mode,'nested');
 assert.equal(next.activeGroup,next.groups[2].id);assert.equal(JSON.stringify(old),before);
 assert.deepEqual(next.views,old.views);
});
test('local v5 and legacy pair migrations preserve pane assignments, active tab and axis with geometry defaults',()=>{
 const local={tabs:[{shell:'plain',presentation:'terminal'},{shell:'jsh',presentation:'chat',paneId:id(90)}],active:1,split:true};
 const next=migrate(null,{local,legacyAxis:'vertical',createId:ids()});assert(next);
 assert.equal(next.groups.length,1);assert.equal(next.groups[0].mode,'pair');assert.equal(next.groups[0].tree.arrangement,'rows');
 assert.equal(next.groups[0].active,next.views[1].id);assert.equal(next.activeGroup,next.groups[0].id);
 assert.deepEqual(next.local.tabs[1].geometry,{rows:24,cols:80});assert.equal(next.local.tabs[1].paneId,id(90));
 const v1=legacy();v1.tree=undefined;delete v1.tree;v1.local={...v1.local,split:true,panes:[1,0]};
 const grouped=migrate(v1,{createId:ids(),legacyShare:610});assert(grouped);
 assert.equal(grouped.groups.find(group=>group.mode==='pair').tree.first.viewId,id(2));
 assert.equal(grouped.groups.find(group=>group.mode==='pair').tree.share,610);
 assert.equal(migrate(null,{local,createId:()=>id(1)}),null);
});
test('explicit legacy triple mode survives migration only for a real all-local L topology',()=>{
 const local={tabs:[tab(),tab(),tab()],active:2,split:false,panes:[]};
 const views=local.tabs.map((_,localIndex)=>({id:id(localIndex+1),kind:'local',localIndex}));
 const old={version:1,local,views,order:views.map(view=>view.id),active:id(3),
  tree:split('columns',leaf(id(1)),split('rows',leaf(id(2)),leaf(id(3))))};
 const next=migrate(old,{createId:ids(),legacyMode:'triple'});assert(next);assert.equal(next.groups[0].mode,'triple');assert.equal(next.groups[0].active,id(3));
 old.tree.arrangement='rows';assert.equal(migrate(old,{createId:ids(),legacyMode:'triple'}),null);
});
test('SSH-only groups retain catalog identity without requiring a live connection and corrupt storage is invalid',()=>{
 const value={version:2,local:null,views:[{id:id(1),kind:'ssh',catalogId:id(50)}],
  groups:[{id:id(10),active:id(1),tree:leaf(id(1))}],activeGroup:id(10)};
 assert(validate(value));const env=environment();assert(save(value,env));assert.deepEqual(read(env),value);
 env.localStorage.setItem('aether.workspace-tab-groups.v2','{');assert.equal(state(env).reason,'invalid');assert.equal(read(env),null);
});

const checkpointKeys=['aether.local-shell-layout','aether.local-shell-layout.v5','aether.local-shell-layout.preview-v1',
 'aether.mixed-workspace-layout.v1','aether.workspace-unified-views.v1','aether.workspace-tab-groups.v2'];
const rawCheckpoint=env=>checkpointKeys.map(key=>env.localStorage.getItem(key));
test('Unified is a display preference over mutually compatible local, mixed and grouped Block snapshots',()=>{
 const layout=fixture(),env=environment(),storage=env.localStorage;
 layout.local.tabs[0].presentation='unified';
 const compatible=compatibleLocalPresentation(layout.local);
 assert(checkpoint(()=>saveLocalShellLayout(compatible,env)&&
  saveMixedWorkspaceLayout({...legacy(),local:compatible},env)&&save(layout,env),env));
 assert.deepEqual(readLocalShellLayout(env),compatible);
 assert.deepEqual(readMixedWorkspaceLayout(env).local,compatible);
 for(const raw of rawCheckpoint(env))assert.doesNotMatch(raw??'',/unified/);
 assert.equal(compatible.tabs[0].presentation,'block');
 assert.equal(layout.local.tabs[0].presentation,'unified');
 assert.deepEqual(read(env),layout);
 const modes='aether.workspace-unified-views.v1';
 assert.deepEqual(JSON.parse(storage.getItem(modes)),[id(1)]);
 for(const invalid of ['[',JSON.stringify([id(2),id(3)]),JSON.stringify([id(1),id(1)]),JSON.stringify([id(99)])]){
  storage.setItem(modes,invalid);
  assert.deepEqual(read(env),{...layout,local:compatible});
 }
 assert(save(layout,env));
 const before=rawCheckpoint(env),set=storage.setItem;
 storage.setItem=(key,value)=>{if(key==='aether.workspace-tab-groups.v2')throw Error('quota');set(key,value);};
 assert.equal(checkpoint(()=>save(fixture(),env),env),false);
 assert.deepEqual(rawCheckpoint(env),before);
 storage.setItem=set;
 assert(save(null,env));assert.equal(storage.getItem(modes),null);assert.equal(read(env),null);
});
function savedCheckpoint(){
 const env=environment(),old=legacy();
 assert(saveLocalShellLayout(old.local,env));assert(saveMixedWorkspaceLayout(old,env));assert(save(fixture(),env));
 return env;
}
test('failed final v2 write restores exact compatible records and prior v2 source fingerprints',()=>{
 const env=savedCheckpoint(),before=rawCheckpoint(env),prior=read(env),set=env.localStorage.setItem;
 env.localStorage.setItem=(key,value)=>{if(key==='aether.workspace-tab-groups.v2')throw Error('quota');set(key,value);};
 const success=checkpoint(()=>saveLocalShellLayout({...legacy().local,active:0},env)&&
  saveMixedWorkspaceLayout({...legacy(),active:id(2)},env)&&save(fixture(),env),env);
 assert.equal(success,false);assert.deepEqual(rawCheckpoint(env),before);assert.deepEqual(read(env),prior);assert.equal(state(env).reason,'saved');
});
test('callback exceptions roll back removed, changed and newly introduced layout keys but leave unrelated settings alone',()=>{
 const env=savedCheckpoint(),before=rawCheckpoint(env);
 env.localStorage.setItem('unrelated.preference','before');
 assert.equal(checkpoint(()=>{
  env.localStorage.removeItem('aether.local-shell-layout.v5');
  env.localStorage.setItem('aether.local-shell-layout','legacy replacement');
  env.localStorage.setItem('aether.local-shell-layout.preview-v1','new preview');
  env.localStorage.setItem('unrelated.preference','caller-owned change');
  throw Error('incomplete checkpoint');
 },env),false);
 assert.deepEqual(rawCheckpoint(env),before);assert.equal(env.localStorage.getItem('unrelated.preference'),'caller-owned change');
});
test('successful checkpoints commit all writes and only a genuine delegated no-op can omit its boolean',()=>{
 const env=savedCheckpoint();
 assert(checkpoint(()=>{
  assert(saveLocalShellLayout({...legacy().local,active:0},env));
  assert(saveMixedWorkspaceLayout({...legacy(),active:id(2)},env));return save(fixture(),env);
 },env));
 assert.equal(state(env).reason,'saved');const before=rawCheckpoint(env);
 assert.equal(checkpoint(()=>{},env),true);assert.deepEqual(rawCheckpoint(env),before);
 assert.equal(checkpoint(()=>env.localStorage.setItem('aether.local-shell-layout.v5','unconfirmed'),env),false);
 assert.deepEqual(rawCheckpoint(env),before);
 assert.equal(checkpoint(()=>Promise.resolve(true),env),false);
});
test('snapshot failure never calls the writer and rollback restores only changed layout records',()=>{
 let called=false;
 assert.equal(checkpoint(()=>{called=true;return true;},{localStorage:{getItem(){throw Error('denied');}}}),false);
 assert.equal(called,false);
 const env=savedCheckpoint(),set=env.localStorage.setItem,removed=[];
 env.localStorage.setItem=(key,value)=>{removed.push(key);set(key,value);};
 assert.equal(checkpoint(()=>{env.localStorage.setItem('aether.mixed-workspace-layout.v1','bad');return false;},env),false);
 assert.deepEqual(removed,['aether.mixed-workspace-layout.v1','aether.mixed-workspace-layout.v1']);
});
test('a backend refusing one rollback cannot prevent the other restorations and leaves v2 fail-closed',()=>{
 const env=savedCheckpoint(),before=rawCheckpoint(env),set=env.localStorage.setItem;let rollback=false;
 env.localStorage.setItem=(key,value)=>{
  if(rollback&&key==='aether.local-shell-layout.v5')throw Error('persistent backend denial');set(key,value);
 };
 assert.equal(checkpoint(()=>{
  saveLocalShellLayout({...legacy().local,active:0},env);
  env.localStorage.setItem('aether.local-shell-layout.preview-v1','temporary preview');
  env.localStorage.setItem('aether.mixed-workspace-layout.v1','temporary v1');
  rollback=true;return false;
 },env),false);
 const after=rawCheckpoint(env);
 assert.equal(after.filter((value,index)=>value!==before[index]).length,1);
 assert.equal(after[1]===before[1],false);assert.equal(after[2],before[2]);assert.equal(after[3],before[3]);assert.equal(after[4],before[4]);
 assert.equal(read(env),null);assert.equal(state(env).reason,'legacy-changed');assert.match(state(env).warning,/older version/);
});
test('a failed checkpoint restores a real triple preview and its exact mirror-derived source token',()=>{
 const env=environment(),local={tabs:[tab(),tab(),tab()],active:0,split:false,panes:[]};
 const views=local.tabs.map((_,localIndex)=>({id:id(localIndex+1),kind:'local',localIndex}));
 const old={version:1,local,views,order:views.map(view=>view.id),active:id(1)};
 const layout={version:2,local,views,groups:[{id:id(10),active:id(1),mode:'triple',tree:split('columns',leaf(id(1)),split('rows',leaf(id(2)),leaf(id(3))))}],activeGroup:id(10)};
 assert(saveLocalShellLayout(local,env));assert(saveMixedWorkspaceLayout(old,env));
 assert(saveThreePaneLayout({tabs:local.tabs,active:0,triple:[0,1,2]},env));assert(save(layout,env));
 const prior=read(env),preview=readThreePaneLayout(env),before=rawCheckpoint(env),set=env.localStorage.setItem;
 env.localStorage.setItem=(key,value)=>{if(key==='aether.workspace-tab-groups.v2')throw Error('quota');set(key,value);};
 assert.equal(checkpoint(()=>{
  if(!saveLocalShellLayout({...local,active:1},env))return false;
  if(!saveThreePaneLayout({tabs:local.tabs,active:1,triple:[1,0,2]},env))return false;
  if(!saveMixedWorkspaceLayout({...old,local:{...local,active:1},active:id(2)},env))return false;
  return save(layout,env);
 },env),false);
 assert.deepEqual(rawCheckpoint(env),before);assert.deepEqual(read(env),prior);assert.deepEqual(readThreePaneLayout(env),preview);
});
test('denied v2 rollback can retain a valid newer layout and is never reported as a successful transaction',()=>{
 const env=savedCheckpoint(),prior=read(env),set=env.localStorage.setItem;let deny=false;
 const next={...fixture(),activeGroup:id(10)};
 env.localStorage.setItem=(key,value)=>{if(deny&&key==='aether.workspace-tab-groups.v2')throw Error('revoked writes');set(key,value);};
 assert.equal(checkpoint(()=>{assert(save(next,env));deny=true;return false;},env),false);
 assert.notDeepEqual(read(env),prior);assert.deepEqual(read(env),next);assert.equal(state(env).reason,'saved');
});
test('cold group metadata round trips with stable pin-band ordering and exact active group',()=>{
 const value=fixture();value.groups[0].metadata={title:'Build 中文',marked:true};value.groups[1].metadata={pinned:true};
 const clean=validate(value);assert.deepEqual(clean.groups.map(group=>group.id),[id(20),id(10)]);assert.equal(clean.activeGroup,id(20));
 value.groups[0].metadata.title='outside';assert.equal(clean.groups[1].metadata.title,'Build 中文');
 const env=environment();assert(save(clean,env));assert.deepEqual(read(env),clean);
 for(const metadata of [{title:'x'.repeat(81)},{title:'bad\u202ename'},{pinned:'true'},{marked:0},{extra:true},null]){
  const invalid=fixture();invalid.groups[0].metadata=metadata;assert.equal(validate(invalid),null);
 }
});
test('safe singleton migration seeds absent metadata but never resurrects an explicit group clear',async()=>{
 const {migrateWorkspaceTabGroupMetadata}=await import('../web/workspace-tab-groups.js');
 const value=fixture();value.groups=[{id:id(10),active:id(1),tree:leaf(id(1))},{id:id(11),active:id(2),tree:leaf(id(2))},value.groups[1]];
 const migrated=migrateWorkspaceTabGroupMetadata(value);assert.deepEqual(migrated.groups[0].metadata,{title:'Build',pinned:true,marked:true});
 assert.deepEqual(migrated.groups[1].metadata,{});assert.equal(migrated.groups[2].metadata,undefined);
 value.groups[0].metadata={};assert.deepEqual(migrateWorkspaceTabGroupMetadata(value).groups.find(group=>group.id===id(10)).metadata,{});
 const legacyLocal={tabs:[tab({title:'Old singleton',pinned:true,marked:true})],active:0,split:false,panes:[]};
 const old=migrate(null,{local:legacyLocal,createId:ids()});assert.deepEqual(old.groups[0].metadata,{title:'Old singleton',pinned:true,marked:true});
});
test('cold checkpoints preserve private title and explicit false without migration inferring it from old panes',async()=>{
 const {migrateWorkspaceTabGroupMetadata}=await import('../web/workspace-tab-groups.js');
 const value=fixture();value.groups[0].metadata={title:'Sensitive title',privateTitle:true};value.groups[1].metadata={privateTitle:false};
 const env=environment();assert(save(value,env));assert.deepEqual(read(env),value);
 assert.deepEqual(migrateWorkspaceTabGroupMetadata(value),value);
 value.groups[0].metadata={};assert.deepEqual(migrateWorkspaceTabGroupMetadata(value).groups[0].metadata,{});
 for(const privateTitle of ['true',0,null]){const invalid=fixture();invalid.groups[0].metadata={privateTitle};assert.equal(validate(invalid),null);}
});
