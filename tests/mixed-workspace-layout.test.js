import test from 'node:test';
import assert from 'node:assert/strict';
import {validateMixedWorkspaceLayout as validate,saveMixedWorkspaceLayout as save,
  readMixedWorkspaceLayout as read,resolveMixedWorkspaceLayout as resolve} from '../web/mixed-workspace-layout.js';
import {saveLocalShellLayout} from '../web/local-layout.js';
const a='a'.repeat(32),b='b'.repeat(32),c='c'.repeat(32);
const fixture=()=>({version:1,local:{tabs:[{shell:'jsh',presentation:'chat',paneId:c,
  cwd:'/tmp/project',geometry:{rows:24,cols:80},pinned:true}],active:0,split:false,panes:[]},
views:[{id:a,kind:'local',localIndex:0},{id:b,kind:'ssh',catalogId:c}],order:[b,a],active:b,
tree:{arrangement:'columns',share:350,first:{viewId:a},second:{viewId:b}}});
const environment=()=>{const values=new Map();return {localStorage:{getItem:k=>values.get(k)??null,
setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)}};};
test('round trips local metadata, stable remote identity, topology, order and active view',()=>{
 const env=environment(),layout=fixture();assert(save(layout,env));assert.deepEqual(read(env),layout);
 const resolved=resolve(read(env),{localViews:[{epoch:7}]});
 assert.equal(resolved.views[0].target.epoch,7);assert.equal(resolved.views[1].disconnected,true);
 assert.equal(resolved.tree.second.viewId,b);
 assert.equal(resolve(layout,{catalogViews:[{id:c}]}).views[1].disconnected,false);
});
test('rejects authority fields, duplicate identities, missing local leaves and invalid topology',()=>{
 const mutations=[v=>v.views[1].owner={},v=>v.views[1].id=a,v=>v.views[0].localIndex=1,
 v=>v.order=[a,a],v=>v.active=c,v=>v.tree.share=999,v=>v.tree.second.viewId=a,
 v=>v.local.tabs[0].cwd='relative',v=>v.views[1].command='ssh malicious',
 v=>v.tree.first.extra=true,v=>v.local=null];
 for(const mutate of mutations){const layout=fixture();mutate(layout);assert.equal(validate(layout),null);}
});
test('old local storage remains intact and changed legacy intent invalidates mixed record',()=>{
 const env=environment(),layout=fixture();assert(saveLocalShellLayout(layout.local,env));
 const before=env.localStorage.getItem('aether.local-shell-layout.v5');assert(save(layout,env));
 assert.equal(env.localStorage.getItem('aether.local-shell-layout.v5'),before);
 assert(read(env));assert(saveLocalShellLayout({...layout.local,tabs:[{...layout.local.tabs[0],cwd:'/other'}]},env));
 assert.equal(read(env),null);
});
test('clear and unavailable storage are safe and resolution never mutates checkpoint',()=>{
 const env=environment(),layout=fixture();assert(save(layout,env));const before=JSON.stringify(layout);
 resolve(layout);assert.equal(JSON.stringify(layout),before);assert(save(null,env));assert.equal(read(env),null);
 assert.equal(save(layout,{localStorage:{setItem(){throw Error('denied');}}}),false);
});
test('bounds visible tree to eight leaves while retaining sixteen parked local and SSH views',()=>{
 const layout=fixture();
 layout.views=[];layout.local.tabs=[];
 for(let i=0;i<8;i++){
  const id=(i+1).toString(16).padStart(32,'0');
  layout.local.tabs.push({shell:'plain',presentation:'terminal',geometry:{rows:24,cols:80}});
  layout.views.push({id,kind:'local',localIndex:i});
 }
 for(let i=8;i<16;i++)layout.views.push({id:(i+1).toString(16).padStart(32,'0'),kind:'ssh',catalogId:(i+20).toString(16).padStart(32,'0')});
 layout.order=layout.views.map(v=>v.id);layout.active=layout.order[0];
 const tree=ids=>ids.length===1?{viewId:ids[0]}:{arrangement:'rows',share:500,first:{viewId:ids[0]},second:tree(ids.slice(1))};
 layout.tree=tree(layout.order.slice(0,8));assert(validate(layout));
 layout.tree=tree(layout.order.slice(0,9));assert.equal(validate(layout),null);
});
test('supports SSH-only disconnected restore and rejects duplicated native catalog identities',()=>{
 const layout=fixture();layout.local=null;layout.views=layout.views.slice(1);layout.order=[b];delete layout.tree;
 assert(validate(layout));assert.equal(resolve(layout).views[0].disconnected,true);
 layout.views.push({id:a,kind:'ssh',catalogId:c});layout.order.push(a);assert.equal(validate(layout),null);
});
test('a selected parked SSH tab retains a dormant split topology',()=>{
 const env=environment(),layout=fixture(),parked='e'.repeat(32);
 layout.views.push({id:parked,kind:'ssh',catalogId:'f'.repeat(32)});layout.order.push(parked);layout.active=parked;
 assert(save(layout,env));assert.deepEqual(read(env),layout);
 assert.deepEqual(resolve(read(env)).tree,layout.tree);
});
