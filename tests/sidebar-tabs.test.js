import assert from 'node:assert/strict';
import test from 'node:test';
import {distinguishTabs,installSidebarTabs,setTabLabel} from '../web/sidebar-tabs.js';

test('only duplicate display titles are numbered, preserving shell identities',()=>{
  const tabs=[{id:'x',title:'jsh: ~/repo/xsoma'},{id:'y',title:'Build'},{id:'z',title:'jsh: ~/repo/xsoma'}];
  assert.deepEqual(distinguishTabs(tabs),[
    {id:'x',title:'jsh: ~/repo/xsoma · 1'},{id:'y',title:'Build'},{id:'z',title:'jsh: ~/repo/xsoma · 2'},
  ]);
});

test('one-line labels keep paths searchable until the tab becomes private',()=>{
  const button={dataset:{}};
  setTabLabel(button,'jsh: ~/repo/xsoma','/home/me/repo/xsoma');
  assert.equal(button.textContent,'jsh: ~/repo/xsoma');
  assert.match(button.title,/\/home\/me\/repo\/xsoma/);
  assert.equal(button.dataset.directory,'/home/me/repo/xsoma');
  setTabLabel(button,'Private tab 1','');
  assert.equal(button.dataset.directory,undefined);
  assert.equal(button.title,'Private tab 1');
  assert.equal(button.textContent,'Private tab 1');
});

test('the first shell leaves sidebar measurement to the resize observer',()=>{
  let resize, reads=0;
  const controls={};
  const get=id=>controls[id]??={addEventListener(){},querySelector(){return this;}};
  const viewport=get('workspace-group-tabs');
  Object.defineProperty(viewport,'clientHeight',{get(){reads++;return 0;}});
  const sidebar=installSidebarTabs({getElementById:get,defaultView:{
    ResizeObserver:class{constructor(fn){resize=fn;}observe(){}},
  }},()=>{});
  const first={id:'one',available:true,current:true};
  sidebar.update({},[first],true);
  assert.equal(reads,0);
  resize();
  assert.equal(reads,1);
  sidebar.update({},[first,{id:'two',available:true}],true);
  assert.equal(reads,2);
});

test('arrow navigation stays in the sidebar and skips disabled or filtered tabs',()=>{
  const controls={};
  const get=id=>controls[id]??={listeners:{},addEventListener(type,fn){this.listeners[type]=fn;},querySelector(){return this;}};
  let focus,activated;
  const tab=()=>({focus(){focus=this;},scrollIntoView(){},click(){activated=this;}});
  const first=tab(),last=tab(),list=get('workspace-group-tab-list');
  list.children=[first,{...tab(),disabled:true},{...tab(),hidden:true},last];
  const sidebar=installSidebarTabs({getElementById:get,defaultView:{ResizeObserver:class{observe(){}}}},()=>{});
  sidebar.update(first,list.children,true);
  const key=(target,key)=>list.listeners.keydown({target,key,preventDefault(){}});
  key(first,'ArrowDown');
  assert.equal(focus,last);
  assert.equal(activated,undefined);
  key(last,'ArrowUp');
  assert.equal(focus,first);
  key(first,'Escape');
  assert.equal(activated,first);
});

test('recent tabs re-resolve live group targets, skip unavailable groups and forget removed tabs',()=>{
  const controls={};
  const get=id=>controls[id]??={addEventListener(){},querySelector(){return this;}};
  const sidebar=installSidebarTabs({getElementById:get,defaultView:{ResizeObserver:class{observe(){}}}},()=>{});
  const rows=['local','ssh','work'].map(id=>({id,available:true}));
  function visit(active,ready=true){
    for(const row of rows)row.current=row.id===active;
    sidebar.update(null,rows,ready);
  }
  visit('local');
  assert.equal(sidebar.recent(rows),null,'opening the window does not count as visiting every tab');
  visit('ssh');visit('work');
  rows[1]={...rows[1],target:{generation:2},available:false};
  assert.equal(sidebar.recent(rows),rows[0]);
  rows[1].available=true;
  assert.equal(sidebar.recent(rows),rows[1]);
  visit('local',false);visit('work');
  assert.equal(sidebar.recent(rows),rows[1],'an incomplete switch never becomes a visit');
  const [removed]=rows.splice(1,1);visit('work');
  rows.push({...removed,target:{}});
  assert.equal(sidebar.recent(rows),rows[0],'reusing a closed ID cannot restore its old place');
  visit(null);
  assert.equal(sidebar.recent(rows),null);
});

test('toolbar is the first workbench row and settings cannot bring back the old strip',async()=>{
  const {readFile}=await import('node:fs/promises');
  const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(html,/terminal-tabs-bar|tabs-enabled/);
  assert.match(html,/class="terminal-workbench">\s*<div class="terminal-toolbar"/);
  assert.match(html,/<aside id="terminal-sidebar"[^]*?id="workspace-group-tab-list"[^]*?<\/aside>/);
});
