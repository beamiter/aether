import test from 'node:test';
import assert from 'node:assert/strict';
import {freeTranscriptSpace, installOrganism} from '../web/organism.js';

test('expanded poses require measured, wholly unoccupied space inside the transcript', () => {
  const box = (bottom, hidden=false) => ({hidden, getBoundingClientRect:()=>({bottom})});
  const panel = box(500);
  const list = {
    children:[box(382),box(490,true)], scrollTop:0, scrollHeight:388, clientHeight:388,
    getBoundingClientRect:()=>({top:112,bottom:500,width:380}),
  };
  assert.equal(freeTranscriptSpace(list,panel,18),true);
  assert.equal(freeTranscriptSpace(list,panel,24),false);
  assert.equal(freeTranscriptSpace(list,panel,NaN),false);
  assert.equal(freeTranscriptSpace(list,box(480),18),false);
  assert.equal(freeTranscriptSpace({...list,children:[box(389)]},panel,18),false);
  assert.equal(freeTranscriptSpace({...list,children:[]},panel,18),true);
  for (const change of [{scrollTop:1},{scrollHeight:389},{getBoundingClientRect:()=>({top:112,bottom:500,width:160})}]) {
    assert.equal(freeTranscriptSpace({...list,...change},panel,18),false);
  }
});

test('an empty startup transcript can use the corner beside or below the welcome card', () => {
  const box = rect => ({getBoundingClientRect:()=>rect});
  const panel = box({right:1080,bottom:535});
  const list = {...box({top:521,bottom:535,width:780}),
    children:[],scrollTop:0,scrollHeight:14,clientHeight:14};
  const card = {right:955,bottom:527,width:530};
  const welcome = {...box({top:115,height:406}),hidden:false,querySelector:()=>box(card)};
  const room = () => freeTranscriptSpace(list,panel,14,welcome);
  assert.equal(room(),true);
  welcome.hidden=true;
  assert.equal(room(),false);
  welcome.hidden=false;
  card.right=990;
  assert.equal(room(),false);
  card.bottom=420;
  assert.equal(room(),true);
  list.children.push(box({bottom:530}));
  assert.equal(room(),false);
  list.children=[];
  list.scrollHeight=15;
  assert.equal(room(),false);
});

async function companion(t, expanded = true) {
  t.mock.timers.enable({apis:['setTimeout']});
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const tick = ms => {now += ms;t.mock.timers.tick(ms);return flush();};
  const nodes = new Map(), requests = [], watchers = new Map();
  const handlers = {};
  const win = {
    addEventListener() {}, getComputedStyle:()=>({fontSize:'18px'}),
    ResizeObserver:class {observe() {} disconnect() {}},
    MutationObserver:class {
      constructor(callback) {this.callback = callback;}
      observe(node,options) {if (options.attributeFilter.includes('hidden')) watchers.set(node,this.callback);}
      disconnect() {watchers.clear();}
    },
  };
  function find(selector) {
    if (selector.startsWith('dialog[')) return null;
    if (!nodes.has(selector)) {
      const attrs = new Map();
      nodes.set(selector, {
        hidden:selector.startsWith('#organism-'), children:[], querySelector:find,
        getBoundingClientRect:()=>({top:0,bottom:300,width:500}),
        getAttribute:key=>attrs.get(key), setAttribute:(key,value)=>attrs.set(key,value),
        addEventListener(name, handler) {this[name] = handler;},
        contains:node=>node===list, focus() {}, showModal() {this.open = true;},
      });
    }
    return nodes.get(selector);
  }
  const list = find('#command-block-list');
  const state = {owner:{epoch:1}, busy:false, selected:false};
  const document = {
    defaultView:win, querySelector:find, querySelectorAll:()=>[], hasFocus:()=>true,
    getSelection:()=>({isCollapsed:!state.selected}),
    addEventListener(name, handler) {handlers[name] = handler;},
  };
  const organism = installOrganism(document, {
    getOwner:()=>state.owner, protectedInput:()=>state.busy,
    async invoke(name,{request}) {
      assert.equal(name,'organism_event');
      if (request.action === 'configure' || !request.owner) return null;
      requests.push(request);
      const pose = 'frame '+requests.length;
      await state.hold;
      return {pose, label:'Relaxing', explanation:'Idle', motion:'Static', expanded:request.room, wake_ms:null};
    },
  });
  organism.configure({enabled:true, expanded, care:false});
  await flush();
  const fire = (type, props = {}) => handlers[type]({type,isTrusted:true,...props});
  const panelVisible = (id,visible) => {
    const target = find(id);
    state.busy = visible;
    target.setAttribute('hidden',visible ? null : '');
    watchers.get(target)([{target,attributeName:'hidden',oldValue:visible ? '' : null}]);
  };
  return {full:find('#organism-full'),compact:find('#organism-compact'),requests,fire,flush,tick,state,list,find,
    panelVisible,selectionChanged:organism.selectionChanged};
}

for (const expanded of [true,false]) test('typing freezes the visible '+(expanded?'body':'glyph')+' even across delayed replies',async t=>{
  const {full,compact,fire,flush,tick,state,requests,find} = await companion(t,expanded);
  const pose = expanded ? full : compact;
  assert.equal(pose.hidden,false);
  assert.equal(pose.getAttribute('aria-description'),'Relaxing\nIdle');
  assert.equal(pose.title,undefined);
  const pending = Promise.withResolvers();
  state.hold = pending.promise;
  fire('selectionchange');
  fire('keydown');
  pending.resolve();
  await flush();
  assert.equal(pose.hidden,false);
  assert.equal(pose.textContent,'frame 1');
  await tick(600);
  fire('keydown');
  fire('selectionchange');
  await tick(600);
  assert.equal(pose.hidden,false);
  assert.equal(pose.textContent,'frame 1');
  await tick(150);
  assert.equal(pose.textContent,'frame 3');
  assert.equal(requests.at(-1).input,true);
  assert.equal(full.hidden,!expanded);
  assert.equal(compact.hidden,expanded);
  pose.click();
  assert.equal(find('#organism-inspector').open,true);
  assert.equal(find('#organism-description').textContent,'Idle');
});

for (const expanded of [true,false]) test('short clicks keep the '+(expanded?'body':'glyph')+' still while drags and holds retreat',async t=>{
  const {full,compact,fire,flush,tick,state,requests} = await companion(t,expanded);
  const pose = expanded ? full : compact;
  const mouse = {button:0,pointerId:3,clientX:50,clientY:40};
  const pending = Promise.withResolvers();
  state.hold = pending.promise;
  fire('selectionchange');
  fire('pointerdown',mouse);
  assert(!pose.hidden);
  pending.resolve();
  await flush();
  for (let i=0;i<3;i++) {
    if (i) fire('pointerdown',mouse);
    fire('pointermove',{...mouse,clientX:52});
    fire('selectionchange');
    await tick(80);
    fire('pointerup',mouse);
    await tick(240);
    assert(!pose.hidden);
    assert.equal(pose.textContent,'frame 1');
  }
  await tick(500);
  assert.equal(requests.at(-1).input,true);
  assert(!pose.hidden);
  fire('pointerdown',mouse);
  fire('pointermove',{...mouse,clientY:43});
  assert(full.hidden && compact.hidden);
  await tick(900);
  assert(full.hidden && compact.hidden);
  fire('pointerup',mouse);
  await flush();
  assert(!pose.hidden);
  fire('pointerdown',mouse);
  await tick(800);
  assert(full.hidden && compact.hidden);
  fire('pointercancel',mouse);
  await flush();
  assert(!pose.hidden);
  fire('pointerdown',{...mouse,altKey:true});
  assert(full.hidden && compact.hidden);
});

for (const expanded of [true,false]) test('long IME phrases keep the '+(expanded?'body':'glyph')+' hidden between commits',async t=>{
  const {full,compact,fire,tick,state} = await companion(t,expanded);
  for (let i=0; i<3; i++) {
    state.busy = true;
    fire('compositionstart');
    assert(full.hidden && compact.hidden);
    await tick(900);
    assert(full.hidden && compact.hidden);
    // Document capture fires before the terminal clears its preedit state.
    fire('compositionend');
    state.busy = false;
    await tick(120);
    assert(full.hidden && compact.hidden);
  }
  await tick(630);
  assert.equal(full.hidden,!expanded);
  assert.equal(compact.hidden,expanded);
});

test('a static companion retreats for IME and selection and cannot return to a private owner',async t=>{
  const {full,compact,fire,flush,tick,state} = await companion(t);
  state.busy = true;
  fire('compositionstart');
  assert(full.hidden && compact.hidden);
  await tick(900);
  assert(full.hidden && compact.hidden);
  state.busy = false;
  fire('compositionend');
  await flush();
  assert(!full.hidden);
  state.selected = true;
  fire('selectionchange');
  assert(full.hidden && compact.hidden);
  await flush();
  state.selected = false;
  const pending = Promise.withResolvers();
  state.hold = pending.promise;
  fire('selectionchange');
  state.owner = null;
  fire('aether-tab-privacy-changed');
  pending.resolve();
  await tick(1000);
  assert(full.hidden && compact.hidden);
});

test('scrolling a long transcript leaves the compact pose idle and cancels an expansion',async t=>{
  const {list,full,compact,flush,tick,requests} = await companion(t);
  const scroll = async top => {
    list.scrollTop = top;
    list.scroll({type:'scroll'});
    await flush();
  };
  await scroll(20);
  assert(full.hidden && !compact.hidden);
  const count = requests.length;
  for (let i=2; i<=36; i++) await scroll(i*20);
  assert.equal(requests.length,count);
  await scroll(0);
  await tick(180);
  await scroll(10);
  await tick(100);
  await scroll(0);
  await tick(100);
  assert(full.hidden && !compact.hidden);
  await tick(160);
  assert(!full.hidden && compact.hidden);
});

test('occupied space is vacated immediately but brief gaps do not make a static companion jump back',async t=>{
  const {list,full,compact,flush,tick,requests} = await companion(t);
  const resize = async occupied => {
    list.children = occupied ? [{getBoundingClientRect:()=>({bottom:295})}] : [];
    list.scroll();
    if (occupied) assert(full.hidden);
    await flush();
  };
  assert(!full.hidden && compact.hidden);
  await resize(true);
  assert(full.hidden && !compact.hidden);
  await resize(false);
  await tick(200);
  assert(full.hidden && !compact.hidden);
  await resize(true);
  await resize(false);
  await tick(100);
  assert(full.hidden && !compact.hidden);
  await tick(160);
  assert(!full.hidden && compact.hidden);
  const count = requests.length;
  await tick(10000);
  assert.equal(requests.length,count,'static motion must become idle again');
});

test('a static pose returns after native paste review and command region selection without another keystroke',async t=>{
  const {panelVisible,full,compact,flush} = await companion(t);
  for (const panel of ['#paste-review','#block-region-controls']) {
    panelVisible(panel,true);
    assert(full.hidden && compact.hidden);
    await flush();
    panelVisible(panel,false);
    await flush();
    assert(!full.hidden && compact.hidden);
  }
});

test('clearing a canvas selection wakes static motion without promoting a delayed, unseen body',async t=>{
  const {selectionChanged,full,compact,flush,tick,state,list,requests} = await companion(t);
  list.scrollTop = 1;
  list.scroll();
  await flush();
  assert(full.hidden && !compact.hidden);
  list.scrollTop = 0;
  list.scroll();
  await flush();
  const pending = Promise.withResolvers();
  state.hold = pending.promise;
  await tick(260);
  assert.equal(requests.at(-1).room,true);
  state.busy = true;
  selectionChanged();
  assert(full.hidden && compact.hidden);
  pending.resolve();
  await flush();
  assert(full.hidden && compact.hidden);
  state.busy = false;
  selectionChanged();
  await flush();
  assert(full.hidden && !compact.hidden);
  await tick(260);
  assert(!full.hidden && compact.hidden);
  const count = requests.length;
  selectionChanged();
  await flush();
  assert.equal(requests.length,count);
});
