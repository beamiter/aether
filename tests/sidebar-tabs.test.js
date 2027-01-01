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

test('directory and Git probes cannot displace the active tab controls',async()=>{
  const {readFile}=await import('node:fs/promises');
  const css=await readFile(new URL('../web/terminal-workspace.css',import.meta.url),'utf8');
  const html=await readFile(new URL('../web/index.html',import.meta.url),'utf8');
  // Both the active-session selector and the narrow placeholder rely on
  // these controls sharing the toolbar in this order.
  const toolbar=html.slice(html.indexOf('<div class="terminal-toolbar"'),html.indexOf('<section id="workflow-picker"'));
  assert.match(toolbar,/id="open"[^]*?id="git-changes-open"[^]*?id="terminal-location"[^]*?class="terminal-actions"[^]*?id="terminal-close-tab"/);
  assert.match(css,/#open\[hidden\] ~ \.terminal-actions:not\(\.terminal-utilities\)\s*\{margin-inline-start: auto;/);
  assert.match(css,/^#git-changes-open\s*\{\s*flex: 0 1 auto;/m);
  const wrapped=css.match(/@container workbench \(width < 330px\) \{([^]*?)\n\}/)?.[1];
  const width=wrapped?.match(/#git-changes-open \{min-width: (\d+px);/)?.[1];
  const reserved=wrapped?.match(/#git-changes-open\[hidden\]\)::before \{[^}]*flex: 0 0 (\d+px);/)?.[1];
  assert.ok(width);
  assert.equal(reserved,width);
});

function sidebarFixture() {
  let resize,mutate;
  const nodes={}, get=id=>nodes[id]??={listeners:{},addEventListener(type,fn){this.listeners[type]=fn;},
    querySelector(sel){return sel==='span'?this:null;},focus(){document.activeElement=this;}};
  const win={listeners:{},addEventListener(type,fn){this.listeners[type]=fn;},
    ResizeObserver:class{constructor(fn){resize=fn;}observe(){}},
    MutationObserver:class{constructor(fn){mutate=fn;}observe(){}}};
  const document={getElementById:get,body:{},defaultView:win,hasFocus:()=>true};
  const list=get('workspace-group-tab-list'), viewport=get('workspace-group-tabs');
  Object.assign(viewport,{scrollTop:0,clientTop:0,scrollHeight:1200,clientHeight:120,
    getBoundingClientRect(){return {top:10,bottom:10+this.clientHeight};}});
  const activations=[];
  function replace(){
    list.children=Array.from({length:50},(_,i)=>({
      parentElement:list,dataset:{groupId:'group'+i,paneKey:String(i)},offsetTop:i*24,tabIndex:0,
      focus(){document.activeElement=this;list.listeners.focusin();},
      click(){activations.push(i);document.activeElement=document.body;},
      getBoundingClientRect(){const top=10+this.offsetTop-viewport.scrollTop;return {top,bottom:top+24};},
    }));
    list.firstElementChild=list.children[0];
  }
  replace();
  const sidebar=installSidebarTabs(document,()=>{});
  const update=previous=>sidebar.update(list.children[0],list.children,true,previous);
  update();
  const key=(key,extra={})=>{
    const e={key,code:key,target:document.activeElement,preventDefault(){this.prevented=true;},
      stopPropagation(){this.stopped=true;},...extra};
    win.listeners.keydown(e);
    if(!e.stopped&&e.target?.parentElement===list)list.listeners.keydown(e);
    return e;
  };
  return {list,viewport,get,document,key,update,replace,activations,resize,mutate,
    release:code=>win.listeners.keyup({key:code,code}),
    stops:()=>list.children.filter(button=>button.tabIndex===0)};
}

test('sidebar keyboard paging has one Tab stop and keeps the focused row visible on resize',()=>{
  const h=sidebarFixture(), tabs=h.list.children;
  assert.deepEqual(h.stops(),[tabs[0]]);
  tabs[0].focus();
  h.key('PageDown');
  assert.equal(h.document.activeElement,tabs[5]);
  h.key('End');
  h.viewport.clientHeight=72;
  h.resize();
  assert.equal(h.viewport.scrollTop,1200-72);
  assert.deepEqual(h.stops(),[tabs[49]]);
  h.viewport.scrollTop=0;
  h.update();
  assert.equal(h.viewport.scrollTop,0,'a background update respects manual scrolling');
  tabs[48].disabled=true;tabs[47].hidden=true;
  h.key('PageUp');
  assert.equal(h.document.activeElement,tabs[46]);
  h.document.activeElement=h.document.body;
  tabs[0].hidden=true;h.mutate();
  assert.deepEqual(h.stops(),[tabs[1]]);
  assert.deepEqual(h.activations,[]);
});

test('sidebar activation and Escape do not send held keys to the terminal',()=>{
  for(const key of ['Enter','Escape']){
    const h=sidebarFixture(), button=h.list.children[1];
    button.focus();
    const e=h.key(key);
    if(key==='Enter'){
      assert.equal(e.prevented,undefined,'the native button owns its first Enter');
      button.click();
    }
    assert.deepEqual(h.activations,[key==='Enter'?1:0]);
    assert.ok(h.key(key,{repeat:true}).stopped);
    h.release('Shift');
    assert.ok(h.key(key,{repeat:false}).stopped);
    h.release(key);
    assert.equal(h.key(key).prevented,undefined);
  }
});

test('a roster rebuild restores only the same group and pane without taking another control’s focus',()=>{
  const h=sidebarFixture(), original=h.list.children[44];
  h.document.activeElement=h.document.body;
  h.replace();h.update(original);
  assert.equal(h.document.activeElement,h.list.children[44]);
  h.document.activeElement=h.document.body;
  h.replace();h.list.children[44].dataset.paneKey='other';h.update(original);
  assert.equal(h.document.activeElement,h.get('tab-list-open'));
  const field=h.get('terminal-filter');
  field.focus();h.replace();h.update(original);
  assert.equal(h.document.activeElement,field);
  assert.deepEqual(h.activations,[]);
});
