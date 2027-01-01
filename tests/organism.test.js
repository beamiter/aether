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
    ResizeObserver:class {
      constructor(callback) {this.callback = callback;}
      observe(node) {watchers.set(node,()=>this.callback([{target:node}]));}
      disconnect() {}
    },
    MutationObserver:class {
      constructor(callback) {this.callback = callback;}
      observe(node,{attributeFilter}) {
        watchers.set(node,records=>this.callback(records.filter(r=>attributeFilter.includes(r.attributeName))));
      }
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
        getAttribute:key=>attrs.get(key), setAttribute:(key,value)=>attrs.set(key,value), removeAttribute:key=>attrs.delete(key),
        addEventListener(name, handler) {
          if (name === 'close') this.onclose = handler;
          else this[name] = handler;
        },
        contains:node=>node===list, focus() {document.activeElement = this;},
        showModal() {this.open = true;}, close() {this.open = false;this.onclose();},
      });
    }
    return nodes.get(selector);
  }
  const list = find('#command-block-list');
  const details = Object.assign(find('#organism-details'),{clientHeight:90,scrollTop:0});
  const reply = Object.assign(find('#organism-reply'),{offsetTop:165,offsetHeight:50});
  const state = {calls:[],owner:{epoch:1}, busy:false, selected:false, reports:[], focuses:0, saves:0};
  const document = {
    defaultView:win, querySelector:find, querySelectorAll:()=>[], hasFocus:()=>true,
    getSelection:()=>({isCollapsed:!state.selected}),
    addEventListener(name, handler) {handlers[name] = handler;},
  };
  const organism = installOrganism(document, {
    getOwner:()=>state.owner, protectedInput:()=>state.busy,
    report:message=>state.reports.push(message), focusTerminal:()=>state.focuses++,
    toggleCare:async()=>{
      state.saves++;
      await state.save;
      organism.configure({enabled:true, expanded, care:true});
      return true;
    },
    async invoke(name,{request}) {
      assert.equal(name,'organism_event');
      state.calls.push([request.action,request.owner?.epoch??null]);
      if (request.action === 'configure' && state.configureHold) await state.configureHold;
      if (request.action === 'configure' || !request.owner) return null;
      requests.push(request);
      const pose = 'frame '+requests.length;
      await state.hold;
      if (state.unavailable) return null;
      return {pose, label:'Relaxing', explanation:'Idle', motion:state.motion ?? 'Static',
        reply:request.action === 'story' ? 'A story' : null, expanded:request.room, wake_ms:null};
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
    document,organism,watchers,details,reply,status:organism.status,panelVisible,selectionChanged:organism.selectionChanged};
}

test('an interrupted old observation drains only the final visibility and settings change',async t=>{
  for (const end of ['hidden','returned','disabled','updated']) await t.test(end,async t=>{
    const {state,organism,document,full,compact,fire,flush,tick} = await companion(t);
    const delayed = Promise.withResolvers();
    state.hold = delayed.promise;
    fire('selectionchange');
    state.calls.length = 0;
    for (let i=0; i<20; i++) {
      document.hidden = !document.hidden;
      fire('visibilitychange');
    }
    if (end==='hidden') {
      document.hidden = true;
      fire('visibilitychange');
    } else if (end==='disabled') organism.configure({enabled:false});
    else if (end==='updated') {
      organism.configure({enabled:true,expanded:true,care:true});
      organism.configure({enabled:true,expanded:false,care:true});
    } else {
      state.owner = {epoch:2};
      organism.updateOwner();
    }
    assert.deepEqual(state.calls,[],'requests stay serialized');
    state.hold = null;
    delayed.reject(new Error('old observation interrupted'));
    await flush();
    const expected = {
      hidden:[['observe',null]],returned:[['observe',2]],
      disabled:[['configure',null],['observe',null]],updated:[['configure',null],['observe',1]],
    }[end];
    assert.deepEqual(state.calls,expected);
    assert.equal(!full.hidden,end==='returned');
    assert.equal(!compact.hidden,end==='updated');
    await tick(3100);
    assert.deepEqual(state.calls,expected,'the old request never schedules a second retry');
  });
});

test('a failed configuration still applies before observing the new owner',async t=>{
  const {state,organism,full,compact,flush} = await companion(t);
  const delayed = Promise.withResolvers();
  state.configureHold = delayed.promise;
  organism.configure({enabled:true,expanded:false,care:false});
  state.calls.length = 0;
  state.owner = {epoch:2};
  organism.updateOwner();
  state.configureHold = null;
  delayed.reject(new Error('configuration interrupted'));
  await flush();
  assert.deepEqual(state.calls,[['configure',null],['observe',2]]);
  assert(full.hidden && !compact.hidden);
});

for (const action of ['observe','configure']) test(`a current ${action} failure keeps the normal retry delay`,async t=>{
  const {state,organism,fire,full,compact,tick,flush} = await companion(t);
  const delayed = Promise.withResolvers();
  if (action==='configure') {
    state.configureHold = delayed.promise;
    organism.configure({enabled:true,expanded:true,care:true});
  } else {
    state.hold = delayed.promise;
    fire('selectionchange');
  }
  state.calls.length = 0;
  delayed.reject(new Error('interrupted'));
  await flush();
  assert(full.hidden && compact.hidden);
  await tick(2999);
  assert.deepEqual(state.calls,[]);
  await tick(1);
  const retry = [action,action==='configure' ? null : 1];
  assert.deepEqual(state.calls,[retry]);
  state.hold = state.configureHold = null;
  await tick(3000);
  const expected = [retry,retry];
  if (action==='configure') expected.push(['observe',1]);
  assert.deepEqual(state.calls,expected);
  assert(!full.hidden && compact.hidden);
});

for (const expanded of [true,false]) test('a new '+(expanded?'body':'glyph')+' frame keeps the pressed text node',async t=>{
  const {full,compact,fire,flush,find} = await companion(t,expanded);
  const pose = expanded ? full : compact;
  const pressed = {nodeType:3, data:pose.textContent};
  pose.firstChild = pressed;
  pose.contains = node=>node===pose || node===pose.firstChild;
  Object.defineProperty(pose,'textContent',{
    get:()=>pose.firstChild.data,
    set:data=>{pose.firstChild = {nodeType:3,data};},
  });
  fire('pointerdown',{target:pose,pointerId:1});
  fire('selectionchange');
  await flush();
  assert.equal(pose.textContent,'frame 2');
  assert.equal(pose.firstChild,pressed);
  fire('pointerup',{target:pose,pointerId:1});
  pose.click();
  assert.equal(find('#organism-inspector').open,true);
});

test('a queued hover cannot swallow a click or delay opening the inspector',async t=>{
  const {state,full,fire,flush,organism,requests,find} = await companion(t);
  state.motion = 'Full';
  fire('selectionchange');
  await flush();
  const delayed = Promise.withResolvers();
  state.hold = delayed.promise;
  fire('selectionchange');
  full.pointerenter({isTrusted:true});
  full.click();
  assert.equal(find('#organism-inspector').open,true);
  organism.act('story');
  delayed.resolve();
  await flush();
  assert.deepEqual(requests.map(r=>r.action),['observe','observe','observe','story']);
  assert.equal(find('#organism-reply').textContent,'A story');
});

test('repeated inspector requests reveal the answer without rewriting it or moving focus',async t=>{
  const {full,find,flush,fire,document,details,reply} = await companion(t);
  const story = find('#organism-story');
  let message, writes = 0;
  Object.defineProperty(reply,'textContent',{get:()=>message,set:value=>{message=value;writes++;}});
  full.click();
  await flush();
  story.focus();
  story.click();
  await flush();
  assert.equal(reply.textContent,'A story');
  assert.equal(details.scrollTop,125);
  const initialWrites = writes;
  details.scrollTop = 0;
  fire('selectionchange');
  await flush();
  assert.equal(details.scrollTop,0);
  story.click();
  await flush();
  assert.equal(details.scrollTop,125);
  assert.equal(document.activeElement,story);
  assert.equal(writes,initialWrites);
  details.scrollTop = 0;
  find('#organism-close').click();
  full.click();
  await flush();
  assert.equal(details.scrollTop,125);
  assert.equal(writes,initialWrites);
});

test('inspector errors stay readable until an explicit retry, even on a short screen',async t=>{
  const {full,find,flush,state,tick,details,reply} = await companion(t);
  const story = find('#organism-story');
  details.clientHeight = 64;
  reply.offsetHeight = 80;
  full.click();
  await flush();
  for (const failure of ['reject','unavailable']) {
    details.scrollTop = 0;
    if (failure === 'reject') state.hold = Promise.reject(Error('offline'));
    else state.unavailable = true;
    story.click();
    await flush();
    assert.equal(reply.textContent,'Companion unavailable.');
    assert.equal(details.scrollTop,165);
    details.scrollTop = 12;
    state.hold = null;
    state.unavailable = false;
    await tick(3000);
    assert.equal(reply.textContent,'Companion unavailable.');
    assert.equal(details.scrollTop,12);
  }
  story.click();
  await flush();
  assert.equal(reply.textContent,'A story');
  assert.equal(details.scrollTop,165);
});

test('a late answer or error cannot scroll a reopened inspector',async t=>{
  const {full,find,flush,state,document,details,reply} = await companion(t);
  full.click();
  await flush();
  for (const failed of [false,true]) {
    const pending = Promise.withResolvers();
    state.hold = pending.promise;
    find('#organism-story').click();
    find('#organism-close').click();
    full.click();
    const current = reply.textContent;
    details.scrollTop = 10;
    state.hold = null;
    if (failed) pending.reject(Error('old request'));
    else pending.resolve();
    await flush();
    assert.equal(reply.textContent,current);
    assert.equal(details.scrollTop,10);
    assert.equal(document.activeElement,find('#organism-hello'));
  }
});

test('a reply follows a smaller inspector without polling or interrupting a reader',async t=>{
  const {full,find,flush,state,watchers,document,details,reply} = await companion(t);
  Object.assign(details,{clientHeight:225,scrollHeight:292,scrollTop:0});
  Object.assign(reply,{offsetTop:136,offsetHeight:98});
  full.click();
  await flush();
  const resize = watchers.get(details), calls = state.calls.length;
  assert.equal(details.scrollTop,9);
  Object.assign(details,{clientHeight:154,scrollHeight:356});
  Object.assign(reply,{offsetTop:165,offsetHeight:128});
  resize();
  assert.equal(details.scrollTop,139);
  details.clientHeight = 80;
  state.selected = true;
  resize();
  assert.equal(details.scrollTop,139);
  state.selected = false;
  details.focus();
  resize();
  assert.equal(details.scrollTop,139);
  find('#organism-hello').focus();
  details.scrollTop = 0;
  resize();
  assert.equal(details.scrollTop,0);
  assert.equal(document.activeElement,find('#organism-hello'));
  await flush();
  assert.equal(state.calls.length,calls);
});

test('inspector navigation wraps and held actions stay away from the next focused control or PTY',async t=>{
  const {fire,document,full,find} = await companion(t);
  const key = (key,target,extra={}) => {
    let prevented = false, stopped = false;
    fire('keydown',{key,target,code:key,preventDefault(){prevented=true;},stopPropagation(){stopped=true;},...extra});
    assert.equal(prevented,stopped);
    return prevented;
  };
  const close = find('#organism-close'), care = find('#organism-care-toggle'), hello = find('#organism-hello');
  assert.equal(key('Enter',full),false);
  full.click();
  assert.equal(document.activeElement,hello);
  assert.equal(key('Enter',hello,{repeat:true}),true);
  fire('keyup',{key:'Enter',code:'Enter'});
  assert.equal(key('ISO_Left_Tab',close),true);
  assert.equal(document.activeElement,care);
  assert.equal(key('Tab',care),true);
  assert.equal(document.activeElement,close);
  assert.equal(key('Enter',close,{isComposing:true,shiftKey:true}),false);
  fire('keyup',{key:'Shift',code:'ShiftLeft'});
  assert.equal(key('Enter',close),true);
  fire('keyup',{key:'Enter',code:'Enter'});
  assert.equal(key('Escape',close),false);
  close.click();
  const terminal = find('#ime-input');
  assert.equal(key('Escape',terminal,{repeat:true}),true);
  fire('keyup',{key:'Escape',code:'Escape'});
  assert.equal(key('Escape',terminal),false);
});

test('reminder saves keep their focus and clear busy state even after reconfiguration',async t=>{
  const {state,document,full,find} = await companion(t);
  full.click();
  const pending = Promise.withResolvers(), button = find('#organism-care-toggle');
  state.save = pending.promise;
  button.focus();
  const saving = button.click();
  await button.click();
  assert.equal(state.saves,1);
  assert.equal(button.getAttribute('aria-busy'),'true');
  assert.equal(button.getAttribute('aria-disabled'),'true');
  assert.equal(!!button.disabled,false);
  pending.resolve();
  await saving;
  assert.equal(document.activeElement,button);
  assert.equal(button.getAttribute('aria-busy'),'false');
  assert.equal(button.getAttribute('aria-pressed'),'true');
  assert.equal(find('#organism-snooze').hidden,false);
  assert.match(find('#organism-reply').textContent,/reminders on/);
});

test('an old reminder completion cannot report to another pane or take its focus',async t=>{
  const {state,organism,full,find,flush} = await companion(t);
  full.click();
  const pending = Promise.withResolvers();
  state.save = pending.promise;
  const saving = find('#organism-care-toggle').click();
  state.owner = {epoch:2};
  organism.updateOwner();
  pending.resolve();
  await saving;
  await flush();
  assert.equal(state.focuses,0);
  assert.deepEqual(state.reports,[]);
  assert.equal(find('#organism-inspector').open,false);
  assert.equal(find('#organism-reply').textContent,'');
});

test('saving reminders cannot replace a later story in the same inspector',async t=>{
  const {full,find,state,details,reply,flush} = await companion(t);
  full.click();
  await flush();
  const pending = Promise.withResolvers(), button = find('#organism-care-toggle');
  state.save = pending.promise;
  const saving = button.click();
  find('#organism-story').click();
  await flush();
  details.scrollTop = 5;
  pending.resolve();
  await saving;
  await flush();
  assert.equal(button.getAttribute('aria-pressed'),'true');
  assert.equal(reply.textContent,'A story');
  assert.equal(details.scrollTop,5);
});

test('dismissed inspector actions stay quiet but palette stories still report',async t=>{
  const {state,organism,full,find,flush} = await companion(t);
  full.click();
  await flush();
  const pending = Promise.withResolvers();
  state.hold = pending.promise;
  find('#organism-story').click();
  find('#organism-close').click();
  pending.resolve();
  await flush();
  assert.equal(state.focuses,1);
  assert.deepEqual(state.reports,[]);
  organism.act('story');
  await flush();
  assert.deepEqual(state.reports,['A story']);
});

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

for (const source of ['text','grid','paste','drag']) test('scrolling during '+source+' selection keeps the hidden companion idle',async t=>{
  const {list,state,fire,full,compact,selectionChanged,panelVisible,requests,flush,tick} = await companion(t);
  list.scrollTop = 20;
  list.scroll();
  await flush();
  assert(!compact.hidden);
  const pointer = {button:0,pointerId:1,clientX:20,clientY:20};
  function select(active) {
    if (source === 'text') {
      state.selected = active;
      fire('selectionchange');
    } else if (source === 'grid') {
      state.busy = active;
      selectionChanged();
    } else if (source === 'paste') panelVisible('#paste-review',active);
    else fire(active ? 'pointerdown' : 'pointerup',pointer);
  }
  select(true);
  if (source === 'drag') fire('pointermove',{...pointer,clientY:60});
  await tick(950);
  assert(full.hidden && compact.hidden);
  const count = requests.length;
  for (let row=2; row<=24; row++) {
    list.scrollTop = row*20;
    list.scroll();
    if (source === 'text') fire('selectionchange');
    await flush();
  }
  assert.equal(requests.length,count);
  assert(full.hidden && compact.hidden);
  select(false);
  await flush();
  assert(full.hidden && !compact.hidden);
  list.scrollTop = 0;
  list.scroll();
  await flush();
  await tick(270);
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

test('opening Actions on an expanded command clears the pose before it can cover the output',async t=>{
  const {list,full,compact,find,fire,flush,tick,watchers} = await companion(t);
  const card = find('.command-block'), attributeName = 'data-inspecting';
  card.open = true;
  card.getBoundingClientRect = () => ({bottom:card.getAttribute(attributeName) ? 275 : 90});
  list.children = [card];
  const mouse = {button:0,pointerId:1,clientX:50,clientY:40};
  fire('pointerdown',mouse);
  fire('pointerup',mouse);
  card.setAttribute(attributeName,'true');
  watchers.get(list)([{target:card,attributeName,oldValue:null}]);
  assert(full.hidden && compact.hidden);
  await tick(640);
  assert(compact.hidden,'preserve the normal input hold');
  await tick(100);
  assert(full.hidden && !compact.hidden);
  card.removeAttribute(attributeName);
  watchers.get(list)([{target:card,attributeName,oldValue:'true'}]);
  await flush();
  await tick(260);
  assert(!full.hidden && compact.hidden);
});

test('font changes vacate wrapped output immediately even when the list size stays fixed',async t=>{
  const {list,full,compact,fire,tick,requests} = await companion(t);
  const zoom = (key,bottom) => {
    fire('keydown',{key,ctrlKey:true});
    list.children = [{getBoundingClientRect:()=>({bottom})}];
    fire('aether-terminal-font');
  };
  zoom('=',150);
  assert(!full.hidden && compact.hidden);
  zoom('=',275);
  assert(full.hidden && compact.hidden);
  await tick(720);
  assert(full.hidden && !compact.hidden);
  for (const bottom of [150,275,150]) {
    zoom(bottom===150 ? '-' : '=',bottom);
    await tick(320);
    assert(full.hidden && !compact.hidden);
  }
  await tick(420);
  assert(!full.hidden && compact.hidden);
  const count = requests.length;
  await tick(10000);
  assert.equal(requests.length,count);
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

// running hides the transcript in CSS. Between OSC 133 markers the
// passthrough surface hides its controls instead. Both measure zero.
function showSurface({find,list,status,watchers},surface) {
  const target = find('#active-pane'), attributeName = 'data-chat-surface';
  const oldValue = target.getAttribute(attributeName);
  target.setAttribute(attributeName,surface);
  list.getBoundingClientRect = () => surface === 'prompt'
    ? {top:0,bottom:300,width:500} : {top:0,bottom:0,width:0};
  status({chat:{surface}});
  watchers.get(target)([{target,attributeName,oldValue}]);
}

for (const away of ['running','passthrough']) for (const enter of [false,true])
test('short '+away+' gaps do not flash a body between prompts '+(enter?'during input':'while idle'),async t=>{
  const view = await companion(t);
  const {full,compact,fire,tick,flush,requests} = view;
  showSurface(view,'prompt');
  await flush();
  for (let i=0; i<3; i++) {
    if (enter) fire('keydown',{key:'Enter'});
    showSurface(view,away);
    await flush();
    assert(full.hidden);
    await tick(410);
    showSurface(view,'prompt');
    await flush();
    await tick(340); // Longer than a normal resize and the end of the typing hold.
    assert(full.hidden);
    assert.equal(compact.hidden,enter,'avoid inserting a transient status glyph during input');
    await tick(100);
  }
  await tick(310);
  assert(!full.hidden && compact.hidden);
  const count = requests.length;
  await tick(10000);
  assert.equal(requests.length,count);
});

test('a late pose from before a short command waits for the prompt to settle',async t=>{
  const view = await companion(t);
  const {full,compact,fire,state,tick,flush} = view;
  const pending = Promise.withResolvers();
  state.hold = pending.promise;
  fire('selectionchange');
  showSurface(view,'running');
  assert(full.hidden);
  await tick(100);
  showSurface(view,'prompt');
  pending.resolve();
  await flush();
  assert(full.hidden);
  await tick(440);
  assert(full.hidden);
  await tick(320);
  assert(!full.hidden && compact.hidden);
});

test('an initial passthrough keeps the shorter layout delay',async t=>{
  const view = await companion(t);
  showSurface(view,'passthrough');
  await view.flush();
  assert(view.full.hidden && !view.compact.hidden);
  showSurface(view,'prompt');
  await view.flush();
  await view.tick(260);
  assert(!view.full.hidden && view.compact.hidden);
});

test('a slower burst extends the pause only after a short-lived return',async t=>{
  const view = await companion(t);
  const {full,compact,fire,tick,flush,requests} = view;
  const command = async () => {
    fire('keydown',{key:'Enter'});
    showSurface(view,'passthrough');
    showSurface(view,'running');
    await tick(150);
    showSurface(view,'prompt');
    await flush();
  };
  showSurface(view,'prompt');
  await tick(1100);
  await command();
  await tick(800);
  assert(!full.hidden && compact.hidden,'first command uses the regular delay');
  for(const pause of [940,420,1500]){
    await command();
    await tick(pause);
    assert(full.hidden && compact.hidden,'no return before the next command');
  }
  await tick(360);
  assert(!full.hidden && compact.hidden);
  const count = requests.length;
  await tick(5000);
  assert.equal(requests.length,count,'static motion has no idle timer');
  await command();
  await tick(780);
  assert(!full.hidden && compact.hidden,'a later isolated command resumes quickly');
});

test('a recent command in one tab does not postpone a different tab’s pose',async t=>{
  const view = await companion(t);
  const {state,organism,full,compact,tick,flush} = view;
  showSurface(view,'prompt');
  showSurface(view,'running');
  await tick(120);
  showSurface(view,'prompt');
  await tick(800);
  state.owner = {epoch:2};
  organism.updateOwner();
  await flush();
  showSurface(view,'prompt');
  showSurface(view,'passthrough');
  await tick(120);
  showSurface(view,'prompt');
  await tick(780);
  assert(!full.hidden && compact.hidden);
});

test('a delayed shell status cannot split a burst after Enter',async t=>{
  const view = await companion(t);
  const {full,fire,tick,flush} = view;
  showSurface(view,'prompt');
  showSurface(view,'running');
  await tick(150);
  showSurface(view,'prompt');
  await tick(1150);
  assert(!full.hidden);
  fire('keydown',{key:'Enter'});
  await tick(950);
  showSurface(view,'running');
  await tick(160);
  showSurface(view,'prompt');
  await flush();
  await tick(1100);
  assert(full.hidden,'the shell reported the command later than the user submitted it');
  await tick(800);
  assert(!full.hidden);
});

function refreshing({find,watchers},busy) {
  const target = find('#command-block-refresh');
  target.disabled = busy;
  if (busy) target.setAttribute('disabled','');
  else target.removeAttribute('disabled');
  watchers.get(target)?.([{target,attributeName:'disabled',oldValue:busy ? null : ''}]);
}

test('a new transcript skips the placeholder glyph while awaiting its first status and cards',async t=>{
  const view = await companion(t);
  const {state,organism,full,compact,requests,tick,flush} = view;
  state.owner = null;
  showSurface(view,'passthrough');
  await flush();
  const count = requests.length;
  state.owner = {epoch:2};
  organism.updateOwner();
  await tick(60);
  refreshing(view,true);
  showSurface(view,'prompt');
  await tick(120);
  assert(full.hidden && compact.hidden);
  assert.equal(requests.length,count);
  refreshing(view,false);
  await flush();
  assert(!full.hidden && compact.hidden);
  assert.equal(requests.at(-1).owner,state.owner);
  assert.equal(requests.at(-1).room,true);
});

test('an unconfirmed initial surface waits briefly and neither polls nor wakes after a pause',async t=>{
  const view = await companion(t);
  const {state,organism,full,compact,requests,tick,flush} = view;
  showSurface(view,'passthrough');
  await flush();
  state.owner = {epoch:2};
  organism.updateOwner();
  await tick(120);
  assert(full.hidden && compact.hidden);
  await tick(650);
  assert(full.hidden && !compact.hidden);
  const count = requests.length;
  await tick(3000);
  assert.equal(requests.length,count);
  state.owner = {epoch:3};
  organism.updateOwner();
  await tick(50);
  state.owner = null;
  organism.updateOwner();
  await tick(3000);
  assert(full.hidden && compact.hidden);
  assert.equal(requests.length,count);
});

for (const filled of [true,false]) test('a delayed command refresh waits for '+(filled?'tall':'short')+' output before expanding', async t=>{
  const view = await companion(t);
  const {list,full,compact,requests,tick,flush} = view;
  showSurface(view,'prompt');
  await flush();
  const initial = requests.length;
  refreshing(view,true);
  refreshing(view,false);
  await flush();
  assert.equal(requests.length,initial,'a manual refresh leaves an already visible body alone');
  showSurface(view,'running');
  await tick(920);
  assert(full.hidden && !compact.hidden);
  refreshing(view,true);
  showSurface(view,'prompt');
  await flush();
  const count = requests.length;
  await tick(940);
  assert(full.hidden && !compact.hidden);
  assert.equal(requests.length,count,'no timer polls during loading');
  if (filled) list.children = [{getBoundingClientRect:()=>({bottom:295})}];
  refreshing(view,false);
  await flush();
  assert.equal(full.hidden,filled);
  assert.equal(compact.hidden,!filled);
});

test('an already requested body cannot appear over a newly loading transcript',async t=>{
  const view = await companion(t);
  const {state,full,compact,tick,flush} = view;
  showSurface(view,'prompt');
  showSurface(view,'running');
  await tick(900);
  showSurface(view,'prompt');
  await flush();
  const delayed = Promise.withResolvers();
  state.hold = delayed.promise;
  await tick(740);
  refreshing(view,true);
  delayed.resolve();
  await flush();
  assert(full.hidden && !compact.hidden);
  refreshing(view,false);
  await flush();
  await tick(300);
  assert(!full.hidden && compact.hidden);
});

test('a late fallback glyph yields to a queued first prompt without a second settling delay',async t=>{
  const view = await companion(t);
  const {state,organism,full,compact,tick,flush} = view;
  showSurface(view,'passthrough');
  await flush();
  state.owner = {epoch:2};
  const delayed = Promise.withResolvers();
  state.hold = delayed.promise;
  organism.updateOwner();
  await tick(740);
  showSurface(view,'prompt');
  delayed.resolve();
  await flush();
  assert(!full.hidden && compact.hidden);
});
