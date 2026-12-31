import assert from 'node:assert/strict';
import test from 'node:test';
import {installTerminalFilter} from '../web/terminal-filter.js';
import {setTabLabel} from '../web/sidebar-tabs.js';

function setup() {
  let notify;
  const nodes = new Map(), clicks = [], transfers = [];
  const element = () => ({
    handlers:{}, attributes:{}, children:[], dataset:{}, hidden:false, value:'', open:true,
    addEventListener(name, fn){this.handlers[name]=fn;},
    getAttribute(name){return this.attributes[name] ?? null;},
    setAttribute(name, value){this.attributes[name]=value;},
    focus(){this.focused=true;document.activeElement=this;}, select(){this.selection=this.value;},
    offsetTop:0, offsetHeight:0, scrollTop:0, clientHeight:0, scrollHeight:0,
    getBoundingClientRect(){return {top:this.offsetTop,bottom:this.offsetTop+this.offsetHeight};},
    scrollIntoView(){this.scrolled=true;}, click(){clicks.push(this.textContent);},
  });
  const get = id => {
    if (!nodes.has(id)) nodes.set(id,element());
    return nodes.get(id);
  };
  const document = {...element(), getElementById:get, querySelector:get, defaultView:{...element(),
    MutationObserver:class {constructor(handler){notify=handler;} observe(){}},
  }};
  const field=get('terminal-filter'), status=get('terminal-filter-empty');
  const lists=['workspace-group-tab-list','local-tab-list','ssh-view-tab-list'].map(get);
  lists.forEach((node,i)=>{node.parentElement=get(['workspace-group-tabs','local-tabs','ssh-view-tabs'][i]);});
  const focus=installTerminalFilter(document,{findPanes:q=>transfers.push(q),leave:()=>clicks.push('leave')});
  function add(list,label,fields={},directory='') {
    const button=element();
    button.parentElement=lists[list];
    setTabLabel(button,label,directory,{kind:'local',...fields});
    lists[list].children.push(button);
    return button;
  }
  function key(key,props={}) {
    const event={key,target:field,currentTarget:field,stopPropagation(){},preventDefault(){this.defaultPrevented=true;},...props};
    document.defaultView.handlers.keydown(event);
    if (!event.defaultPrevented) field.handlers.keydown(event);
    return !!event.defaultPrevented;
  }
  const query=value=>{field.value=value;field.handlers.input();};
  return {add,get,query,focus,key,notify,clicks,transfers,status,field,document,lists};
}

test('sidebar filters combine public fields and retire private paths, modes and shell numbers',()=>{
  const h=setup(), row=h.add(0,'Build server',{localNumber:9,split:true,pinned:true,presentation:'unified'},'/项目 甲');
  h.add(0,'Another server',{kind:'ssh'});
  h.query('类型：本地 模式：统一 状态：分屏 is:pinned 目录：「/项目 甲」 server');
  assert(!row.hidden);
  assert(h.lists[0].children[1].hidden);
  h.key('ArrowDown');
  assert.equal(h.get('terminal-filter-selection').textContent,'Build server');
  row.dataset.paneDragSource='9';
  setTabLabel(row,'Private tab 1','',{kind:'local',split:true,pinned:true});
  h.notify();
  assert(row.hidden);
  assert.equal(h.get('terminal-filter-selection').textContent,'');
  for(const term of ['local shell 9','dir:"/项目 甲"','mode:unified','Build']){
    h.query(term); assert(row.hidden,term);
  }
  h.query('Private is:split');
  assert(!row.hidden);
  h.focus();
  assert.equal(h.field.selection,'Private is:split');
});

test('paging follows the nested tab viewport and the expanded panes, clearing the sticky header',()=>{
  const h=setup(), sidebar=h.get('terminal-sidebar'), tabs=h.get('workspace-group-tabs');
  sidebar.clientHeight=166;
  h.get('.sidebar-head').offsetHeight=36;
  tabs.clientHeight=64;
  tabs.scrollHeight=160;
  for(let i=0;i<5;i++) h.add(0,'Tab '+i).offsetTop=100+32*i;
  h.lists[0].children[1].disabled=true;
  for(let i=0;i<3;i++) h.add(1,'Local '+i).offsetTop=198+32*i;
  h.add(2,'SSH 0',{kind:'ssh'}).offsetTop=332;
  h.add(2,'SSH 1',{kind:'ssh'}).offsetTop=364;
  const chosen=()=>h.get('terminal-filter-selection').textContent;
  h.focus();
  h.key('Home',{ctrlKey:true});
  assert.equal(chosen(),'Tab 0');
  for(const label of ['Tab 2','Tab 4','Local 0','Local 2','SSH 1','SSH 1']){
    assert(h.key('PageDown'));
    assert.equal(chosen(),label);
  }
  h.lists[1].children[2].getBoundingClientRect=()=>({top:12});
  sidebar.scrollTop=230;
  h.key('PageUp');
  assert.equal(chosen(),'Local 2');
  assert.equal(sidebar.scrollTop,206);
  h.get('local-tabs').open=false;
  // Folding the locals also moves both SSH rows up in the layout.
  for(const button of h.lists[2].children) button.offsetTop-=106;
  h.key('End',{ctrlKey:true});
  h.key('PageUp');
  assert.equal(chosen(),'Tab 4');
  h.key('PageUp');h.key('PageUp');h.key('PageUp');
  assert.equal(chosen(),'Tab 0');
  assert.deepEqual(h.clicks,[]);
  assert.equal(h.document.activeElement,h.field);
  for(const modifier of [{shiftKey:true},{ctrlKey:true},{altKey:true},{metaKey:true},{isComposing:true},{keyCode:229}])
    assert.equal(h.key('PageDown',modifier),false);
  assert.equal(chosen(),'Tab 0');
  tabs.scrollTop=96;
  h.field.scrolled=false;
  h.query('Tab');
  assert.equal(tabs.scrollTop,0);
  assert(h.field.scrolled);
});

test('duplicate input and cancelled composition keep the chosen result, while a changed query starts fresh',()=>{
  const h=setup();
  h.add(0,'First');h.add(0,'Second');
  h.query('type:local');
  h.key('End',{ctrlKey:true});
  h.query('type:local');
  h.key('Enter');
  h.field.handlers.compositionstart();
  h.query('type:local 中');
  assert.equal(h.key('PageUp'),false);
  h.key('Enter');
  assert.deepEqual(h.clicks,['Second']);
  h.field.handlers.compositionend({data:''});
  h.query('type:local');
  h.field.handlers.keyup({key:'Escape'});
  h.key('Enter');
  h.query('First');h.key('Enter');
  assert.deepEqual(h.clicks,['Second','Second','First']);
});

test('navigation without an available result cannot arm Enter for a later replacement',()=>{
  const h=setup();
  const old=h.add(0,'First');
  h.query('type:local');
  h.key('ArrowDown');
  old.disabled=true;
  h.notify();
  h.key('PageDown');h.key('ArrowDown');
  h.add(0,'Second');h.notify();
  h.query('type:local');h.key('Enter');
  assert.deepEqual(h.clicks,[]);
  assert.match(h.status.textContent,/selection changed/i);
  h.key('PageDown');h.key('Enter');
  assert.deepEqual(h.clicks,['Second']);
});

test('navigation skips folded lists, disabled panes and SSH recovery buttons, then rechecks live visibility',()=>{
  const h=setup();
  const current=h.add(0,'Here');
  current.setAttribute('aria-current','true');
  h.add(0,'Busy').disabled=true;
  const first=h.add(0,'One');
  h.add(1,'Two');
  h.add(2,'Dismiss failed connection',{kind:'ssh',unavailable:true});
  h.add(2,'Three',{kind:'ssh'});
  h.get('local-tabs').open=false;
  h.get('sidebar-remote').open=false;
  h.query('-is:current');
  h.key('ArrowUp');
  assert(first.scrolled);
  h.key('Enter');
  assert.deepEqual(h.clicks,['One']);
  h.get('local-tabs').open=true;
  h.get('sidebar-remote').open=true;
  h.key('n',{ctrlKey:true});
  assert.equal(h.get('terminal-filter-selection').textContent,'Two');
  h.key('End',{ctrlKey:true});
  h.key('Enter');
  assert.deepEqual(h.clicks,['One','Three']);
  h.get('sidebar-remote').open=false;
  h.key('Enter');
  assert.match(h.status.textContent,/selection changed/i);
  h.key('Home',{ctrlKey:true});h.key('Enter');
  assert.deepEqual(h.clicks,['One','Three','One']);
  h.query('is:unavailable');
  h.key('Enter');
  assert.match(h.status.textContent,/No available/);
  assert.equal(h.clicks.length,3);
});

test('Enter cannot switch to a replacement after a selected result is retired',()=>{
  const h=setup();
  h.add(0,'first');h.add(0,'second');
  h.query('type:local');
  h.key('ArrowDown');
  h.lists[0].children.shift();
  h.notify();
  h.key('Enter');
  assert.deepEqual(h.clicks,[]);
  h.key('ArrowDown');h.key('Enter');
  assert.deepEqual(h.clicks,['second']);
  h.query('is:wrong');
  h.key('Enter');h.key('Enter',{ctrlKey:true});
  assert.equal(h.field.getAttribute('aria-invalid'),'true');
  assert.equal(h.transfers.length,0);
  assert.equal(h.clicks.length,1);
});

test('an empty query cannot redirect to a new pane on the same button or leave stale feedback after blur',()=>{
  const h=setup();
  const tab=h.add(0,'Same tab');
  tab.dataset.paneKey='1';
  h.key('ArrowDown');
  tab.dataset.paneKey='2';
  h.notify();
  h.key('Enter');
  assert.deepEqual(h.clicks,[]);
  assert.match(h.status.textContent,/selection changed/i);
  h.field.handlers.blur();
  assert(h.status.hidden);
  assert.equal(h.status.textContent,'');
});

test('a committed query transfers to all panes, with no partial IME query, stale click or held Enter',()=>{
  const h=setup(), more=h.get('terminal-filter-panes');
  h.add(0,'public');
  h.query('tag');
  assert(!more.hidden);
  h.field.handlers.compositionstart();
  h.query('类型：本');
  h.key('Enter',{ctrlKey:true});
  more.handlers.click();
  assert(more.disabled);
  h.field.handlers.compositionend({data:''});
  h.query('类型：本地');
  h.key('Enter');
  assert.deepEqual(h.clicks,[]);
  assert.deepEqual(h.transfers,[]);
  h.document.defaultView.handlers.keyup({key:'Enter'});
  h.field.handlers.keyup({key:'Enter'});
  h.key('Enter',{ctrlKey:true});
  assert(h.key('Enter',{repeat:true}));
  const releasedCtrl={key:'Enter',repeat:false,stopPropagation(){},preventDefault(){this.captured=true;}};
  h.document.defaultView.handlers.keydown(releasedCtrl);
  assert(releasedCtrl.captured);
  h.document.defaultView.handlers.keyup({key:'Enter'});
  assert.deepEqual(h.transfers,['类型：本地']);
  h.query('local shell 7');
  more.handlers.click();
  assert.equal(h.transfers.at(-1),'local shell 7','a hidden peer can be searched even with no sidebar match');
  assert.equal(h.key('Home'),false);
  h.key('Escape');
  assert(more.hidden);
  assert.equal(h.field.value,'');
  assert.deepEqual(h.clicks,[]);
  h.key('Escape');
  assert.deepEqual(h.clicks,['leave']);
  const repeat={key:'Escape',repeat:true,stopPropagation(){},preventDefault(){this.captured=true;}};
  h.document.defaultView.handlers.keydown(repeat);
  assert(repeat.captured);
});

test('sidebar uses explicit title privacy and full tab counts and retires changed metadata',()=>{
 const h=setup();
 const secret=h.add(0,'Private tab 1',{private:true,paneCount:3,split:true});
 const publicTab=h.add(0,'Private documentation',{private:false,paneCount:1});
 h.query('状态：隐藏标题 窗格数：2+');assert(!secret.hidden);assert(publicTab.hidden);
 h.query('-is:private panes:1');assert(secret.hidden);assert(!publicTab.hidden);
 h.query('is:private panes:3');h.key('ArrowDown');
 setTabLabel(secret,'Private tab 1','',{kind:'local',private:true,paneCount:2,split:true});h.notify();
 assert(secret.hidden);assert.equal(h.get('terminal-filter-selection').textContent,'');
 h.query('is:private panes:2');assert(!secret.hidden);
 setTabLabel(secret,'Visible','',{kind:'local',private:false,paneCount:2,split:true});h.notify();assert(secret.hidden);
 h.query(' '.repeat(513));assert(secret.hidden&&publicTab.hidden);
});

test('held filter navigation repeats in the field without typing after Control is released',()=>{
  for(const key of ['n','p']){
    const h=setup(),code='Key'+key.toUpperCase();
    for(const title of ['Build A','Build B','Build C'])h.add(0,title);
    h.focus();h.query('Build');
    assert.ok(h.key(key,{code,ctrlKey:true}));
    assert.ok(h.key(key,{code,ctrlKey:true,repeat:true}));
    assert.equal(h.get('terminal-filter-selection').textContent,'Build B');
    const capture=h.document.defaultView.handlers;
    capture.keyup({key:'Control',code:'ControlLeft'});
    assert.ok(h.key(key,{code,repeat:false}));
    assert.ok(h.key(key,{code,repeat:true}));
    capture.keyup({key,code});
    assert.equal(h.key(key,{code}),false);
    assert.deepEqual(h.clicks,[]);
  }
});
