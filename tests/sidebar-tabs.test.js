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

test('arrow navigation stays in the sidebar and skips disabled or filtered tabs',()=>{
  const controls={};
  const get=id=>controls[id]??={listeners:{},addEventListener(type,fn){this.listeners[type]=fn;},querySelector(){return this;}};
  let focus,activated;
  const tab=()=>({focus(){focus=this;},scrollIntoView(){},click(){activated=this;}});
  const first=tab(),last=tab(),list=get('workspace-group-tab-list');
  list.children=[first,{...tab(),disabled:true},{...tab(),hidden:true},last];
  const sidebar=installSidebarTabs({getElementById:get,defaultView:{ResizeObserver:class{observe(){}}}},()=>{});
  sidebar.update(first,4,true);
  const key=(target,key)=>list.listeners.keydown({target,key,preventDefault(){}});
  key(first,'ArrowDown');
  assert.equal(focus,last);
  assert.equal(activated,undefined);
  key(last,'ArrowUp');
  assert.equal(focus,first);
  key(first,'Escape');
  assert.equal(activated,first);
});

test('toolbar is the first workbench row and settings cannot bring back the old strip',async()=>{
  const {readFile}=await import('node:fs/promises');
  const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
  assert.doesNotMatch(html,/terminal-tabs-bar|tabs-enabled/);
  assert.match(html,/class="terminal-workbench">\s*<div class="terminal-toolbar"/);
  assert.match(html,/<aside id="terminal-sidebar"[^]*?id="workspace-group-tab-list"[^]*?<\/aside>/);
});
