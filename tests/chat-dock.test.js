import test from 'node:test';
import assert from 'node:assert/strict';
import {installChatDock} from '../web/chat-dock.js';
import {createHeldKeys} from '../web/shortcut-settings.js';
import {registerWorkspaceView, notifyWorkspaceChange} from '../web/workspace-views.js';

function harness({overlay=false,holdKey} = {}) {
  const nodes = new Map(), state = {id:'first'};
  function get(id) {
    if (nodes.has(id)) return nodes.get(id);
    const events = {}, attrs = new Set();
    const node = {
      addEventListener(type,fn) { events[type] = fn; },
      dispatchEvent(event) { events[event.type](event); },
      click() { events.click(); },
      hasAttribute:key => attrs.has(key), setAttribute:key => attrs.add(key), removeAttribute:key => attrs.delete(key),
      getBoundingClientRect:() => ({top:0,bottom:0,height:0}),
      getClientRects:() => [1],
      focus() { state.focus = id; },
      scrollIntoView(options) { state.revealed = [id,options.block]; },
    };
    nodes.set(id,node);
    return node;
  }
  const document = get('document'), thread = get('chat-thread'), draft = get('chat-draft');
  document.getElementById = get;
  registerWorkspaceView(document,'Api',{current:() => state.id});
  const mounted = () => get('api-dock').hasAttribute('data-docked');
  const history = get('chat-history');
  function row(narrow,wide,height) {
    return {getBoundingClientRect() {
      const top = 40 + (mounted() ? narrow : wide) - thread.scrollTop;
      return {top,bottom:top + height,height};
    }};
  }
  history.children = [row(0,0,100),row(200,119.8,140)];
  Object.defineProperty(history,'lastElementChild',{get:() => history.children.at(-1)});
  history.querySelector = () => state.mark;
  thread.contains = item => item === thread || item === state.mark || history.children.includes(item);
  thread.getBoundingClientRect = () => ({top:40,bottom:140});
  Object.assign(thread,{scrollHeight:700,clientHeight:0});
  Object.assign(draft,{scrollHeight:537,clientHeight:71});
  for (const node of [thread,draft]) {
    let offset = 0;
    Object.defineProperty(node,'scrollTop',{get:() => offset,
      set(value) { offset = Math.max(0,Math.min(value,node.scrollHeight - node.clientHeight)); }});
  }
  get('chat-block').hidden = get('chat-latest').hidden = true;
  get('chat-find-bar').contains = item => item === get('chat-find-query');
  // Like a browser, reset both scroll containers on reparenting.
  get('chat-dock-body').append = get('chat-already-docked').after = () => {
    thread.scrollTop = draft.scrollTop = 0;
  };
  const noop = () => {};
  const dock = installChatDock(document,{
    read:noop, write:noop, requestFit:noop, refresh:noop, focusWorkspace:() => get('ime-input').focus(), holdKey, closeCenter:noop,
    showCenter:() => thread.clientHeight = 100,
    layout:{dismissDrawer:noop, endChatResize:noop, chatOverlay:() => overlay, layout() {
      get('api-dock').hidden = !mounted();
      thread.clientHeight = mounted() ? 100 : 0;
    }},
  });
  dock.show();
  thread.scrollTop = 226;
  Object.assign(draft,{scrollTop:174,selectionStart:218,selectionEnd:224});
  const focus = id => get('workspace-api').dispatchEvent({type:'focusin',target:get(id)});
  return {dock,document,get,state,thread,draft,history,row,focus};
}

test('moving Chat preserves the visible message across reflow and the scrolled draft', () => {
  const {get,state,thread,draft,history,row,dock} = harness();
  get('chat-expand').click();
  assert.equal(thread.scrollTop,146);
  assert.equal(draft.scrollTop,174);
  assert.deepEqual(state.revealed,['chat-draft','nearest']);
  get('chat-pin').click();
  assert.equal(thread.scrollTop,226);
  thread.scrollTop = 249;
  dock.hide();
  history.children.push(row(350,270,100));
  dock.show();
  assert.equal(thread.scrollTop,249);
  assert.equal(draft.scrollTop,174);
});

test('a wrapped draft follows the end caret only when the writer was already there', () => {
  const {get,draft} = harness();
  Object.assign(draft,{textLength:509,selectionStart:509,selectionEnd:509,clientHeight:71,scrollTop:301});
  Object.defineProperty(draft,'scrollHeight',{get:() => get('api-dock').hasAttribute('data-docked') ? 375 : 840});
  get('chat-expand').click();
  assert.equal(draft.scrollTop,769);
  draft.scrollTop = 145;
  get('chat-pin').click();
  assert.equal(draft.scrollTop,145);
});

test('Chat drops stale positions after message replacement, a changed draft selection or detach', () => {
  const {dock,thread,draft,history,state,document} = harness();
  dock.hide();
  history.children.pop();
  draft.selectionStart++;
  dock.show();
  assert.equal(thread.scrollTop,0);
  assert.equal(draft.scrollTop,0);
  thread.scrollTop = draft.scrollTop = 50;
  dock.hide();
  state.id = null;
  notifyWorkspaceChange(document);
  state.id = 'first';
  dock.show();
  assert.equal(thread.scrollTop,0);
  assert.equal(draft.scrollTop,0);
});

test('Chat leaves the live tail to the controller but restores the bottom of older history', () => {
  const {get,thread} = harness();
  thread.scrollTop = 599;
  get('chat-expand').click();
  assert.equal(thread.scrollTop,0);
  thread.scrollTop = 600;
  get('chat-latest').hidden = false;
  get('chat-pin').click();
  assert.equal(thread.scrollTop,600);
});

test('moving Chat keeps visible search hits and respects a reader who scrolled away', () => {
  const {focus,get,state,row,thread} = harness();
  state.mark = row(265,165,12);
  focus('chat-find-query');
  get('chat-expand').click();
  assert.equal(thread.scrollTop,126);
  assert.deepEqual(state.revealed,['chat-find-query','nearest']);
  thread.scrollTop = 201;
  focus('chat-thread');
  get('chat-pin').click();
  assert.equal(thread.scrollTop,281);
  assert.equal(state.focus,'chat-thread');
  assert.deepEqual(state.revealed,['chat-thread','nearest']);
});

test('a search at the bottom stays there only while the same message is last', () => {
  const {dock,get,state,row,thread,history} = harness();
  state.mark = row(292,200,12);
  thread.scrollHeight = 326;
  get('chat-expand').click();
  assert.equal(thread.scrollTop,226);
  get('chat-pin').click();
  thread.scrollTop = 226;
  dock.hide();
  history.children.push(row(350,270,100));
  thread.scrollHeight = 450;
  dock.show();
  assert.equal(thread.scrollTop,226);
});

test('hiding Chat reserves only the dismissal key when focus returns to the workspace', () => {
  for (const overlay of [false,true]) {
    const held = [];
    const {dock,get,state} = harness({overlay,holdKey:event=>held.push(event.code)});
    const hide = get('chat-hide');
    hide.closest = () => null;
    const press = (key,code,extra) => {
      const event = {type:'keydown',key,code,target:hide,preventDefault(){this.defaultPrevented=true;},...extra};
      get('api-dock').dispatchEvent(event);
      return event;
    };
    press('Enter','Enter',{target:get('chat-draft')});
    press(' ','Space');
    press('Escape','Escape',{target:{closest:()=>get('chat-find-query')}});
    for (const code of ['Enter','NumpadEnter','Escape']) {
      const key = code==='Escape'?'Escape':'Enter';
      for (const guard of [{isComposing:true},{keyCode:229},{defaultPrevented:true},{repeat:true}])
        press(key,code,guard);
      assert.deepEqual(held,[]);
      assert.equal(dock.visible(),true);
      const first = press(key,code);
      if (key==='Enter' && !first.defaultPrevented) hide.click();
      assert.deepEqual(held.splice(0),[code]);
      assert.equal(state.focus,'ime-input');
      assert.equal(dock.visible(),key==='Escape' && !overlay);
      dock.show();
    }
  }
});

test('releasing Shift while Escape closes Chat search cannot also return focus to the terminal', () => {
  const held = createHeldKeys();
  const {document,get,state} = harness({holdKey:held.hold});
  const section = get('workspace-api'), find = get('chat-find');
  const key = {type:'keydown',key:'Escape',code:'Escape'};
  const dismissed = {...key,target:get('chat-find-query'),shiftKey:true,defaultPrevented:true};
  document.activeElement = get('chat-draft');
  section.dispatchEvent(dismissed);
  document.activeElement = find;
  find.focus();
  for (const guard of [{isComposing:true},{keyCode:229},{repeat:true},{defaultPrevented:false}])
    section.dispatchEvent({...dismissed,...guard});
  assert.equal(held.blocks({...key,repeat:true}),false);
  section.dispatchEvent(dismissed);
  find.closest = () => null;
  function escape() {
    const event = {...key,target:find,repeat:false,preventDefault(){}};
    if (!held.blocks(event)) get('api-dock').dispatchEvent(event);
  }
  held.release({key:'Shift',code:'ShiftLeft'});
  escape();
  assert.equal(state.focus,'chat-find');
  held.release(key);
  escape();
  assert.equal(state.focus,'ime-input');
});
