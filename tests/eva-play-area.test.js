import test from 'node:test';
import assert from 'node:assert/strict';
import {freeGridBounds, freeTranscriptBounds, freeWelcomeBounds, observePlayArea} from '../web/eva-play-area.js';

const bounds = {left:100, top:80, right:500, bottom:280, width:400, height:200};
const row = (text = '') => Object.freeze(Array.from(text.padEnd(40), text => ({text})));
const grid = () => ({screen:'primary', cols:40, cursor_row:1, cursor_col:0,
  rows:[row('x'.repeat(40)), row(), ...Array(8).fill(row())]});

test('live roaming clears text, images, the cursor and the viewport edge', () => {
  const frame = grid();
  assert.deepEqual(freeGridBounds(frame, bounds, bounds), {left:110, top:100, right:500, bottom:280});
  frame.cursor_row = 9;
  frame.cursor_col = 19;
  assert.deepEqual(freeGridBounds(frame, bounds, {...bounds, right:460}), {left:300, top:100, right:460, bottom:280});
  frame.rows[5] = {imageSlices:[{}], length:40};
  assert.deepEqual(freeGridBounds(frame, bounds, bounds), {left:300, top:200, right:500, bottom:280});
  frame.rows[7] = row('y'.repeat(40));
  assert.equal(freeGridBounds(frame, bounds, bounds), null);
  assert.deepEqual(freeGridBounds(frame, bounds, {...bounds, bottom:500}),
    {left:100, top:280, right:500, bottom:500});
});

test('Eva can walk beside the welcome card and retreats if the card fills the pane', () => {
  assert.deepEqual(freeWelcomeBounds(bounds, {left:120, top:110, right:350, bottom:240}),
    {left:350, top:80, right:500, bottom:280});
  assert.equal(freeWelcomeBounds(bounds, bounds), null);
});

test('narrow gaps must fit the native portrait after rounding both edges inward', () => {
  const viewport = {...bounds, right:500.5, bottom:280.5};
  assert.equal(freeWelcomeBounds(viewport, {...viewport, right:404.5}), null);
  assert.equal(freeWelcomeBounds(viewport, {...viewport, bottom:214.5}), null);
  assert.equal(freeWelcomeBounds(viewport, {...viewport, right:404}).left, 404);
  const frame = grid();
  frame.cursor_row = 9;
  assert.equal(freeGridBounds(frame, {...bounds, left:100.5}, {...bounds, right:206.5}), null);
  assert.equal(freeGridBounds(frame, bounds, {...bounds, right:206.5}).left, 110);
});

test('the play area follows the last visible command and stays below it', () => {
  const list = {getBoundingClientRect:()=>bounds, children:[]};
  assert.equal(freeTranscriptBounds(list).top, 80);
  list.children.push({getBoundingClientRect:()=>({bottom:180})}, {hidden:true});
  assert.deepEqual(freeTranscriptBounds(list), {left:100, top:180, right:500, bottom:280});
});

test('window preferences and idle recovery publish bounds without terminal content or animation ticks', () => {
  const events = new Map(), handlers = (name, cb) => events.set(name, cb);
  let frame, timeout, visible = grid(), dialog = false;
  const calls = [];
  class Observer {observe() {}}
  const win = {
    innerWidth:500, innerHeight:400, ResizeObserver:Observer, MutationObserver:Observer,
    requestAnimationFrame(cb) { frame = cb; return 1; },
    setTimeout(cb) { timeout = cb; return 1; }, clearTimeout() {}, addEventListener:handlers,
  };
  const node = {checked:false, getBoundingClientRect:()=>bounds, getClientRects:()=>[], addEventListener:handlers, children:[]};
  const show = {...node, checked:true}, wallpaper = {hidden:true, dataset:{light:'false'}};
  const pane = {...node, dataset:{chatSurface:'prompt'}, closest:()=>null, querySelector:()=>node};
  const document = {
    defaultView:win, getElementById:id=>id === 'eva-show-body' ? show : id === 'workspace-wallpaper' ? wallpaper : node,
    addEventListener:handlers, getSelection:()=>({isCollapsed:true}), querySelector:()=>dialog,
  };
  const schedule = observePlayArea(document, pane, pane, async (name, layout) => {
    assert.equal(name, 'eva_play_area');
    calls.push(layout);
  }, () => visible);
  frame();
  const first = calls[0];
  assert.deepEqual(first, {area:{x:0.2,y:0.2,width:0.8,height:0.5},enabled:true,expanded:false,follow:false,light:false});
  schedule(); frame();
  assert.equal(calls.length, 1);
  // The terminal palette applies even when the wallpaper is disabled.
  wallpaper.dataset.light = 'true';
  schedule(); frame();
  assert.deepEqual(calls.at(-1), {...first, light:true});
  schedule(); frame();
  assert.equal(calls.length, 2);
  wallpaper.dataset.light = 'false';
  schedule(); frame();
  assert.deepEqual(calls.at(-1), first);
  events.get('keydown')(); frame();
  assert.equal(calls.at(-1).area, null);
  timeout(); frame();
  assert.deepEqual(calls.at(-1), first);
  events.get('pointerdown')(); frame();
  assert.equal(calls.at(-1).area, null);
  events.get('pointerup')(); frame();
  assert.deepEqual(calls.at(-1), first);
  dialog = true;
  schedule(); frame();
  assert.equal(calls.at(-1).area, null);
  dialog = false;
  visible = {...grid(), screen:'alternate'};
  schedule(); frame();
  assert.equal(calls.at(-1).area, null);
  visible = grid();
  show.checked = false;
  events.get('change')(); frame();
  assert.equal(calls.at(-1).enabled, false);
  assert.equal(calls.at(-1).area, null);
});

test('only plain trailing blanks on the terminal paper are free, including dense and wide cells', () => {
  const frame = grid();
  const last = [...row()];
  frame.rows[9] = last;
  last[8] = {text:'界', width:2};
  last[9] = {text:' ', width:0};
  assert.equal(freeGridBounds(frame, bounds, bounds).left, 200);
  for (const style of [{background:'#FFFF00'}, {background:0xffff00}, {style:4},
      {underline:'curly'}, {hyperlink_id:3}]) {
    last[39] = {text:' ', ...style};
    assert.equal(freeGridBounds(frame, bounds, bounds), null);
  }
  let reads = 0;
  const dense = Object.freeze({
    length:40,
    cell(column) { reads++; return {text:' ', background:column % 2 ? 0x112233 : '#112233'}; },
  });
  frame.rows[9] = dense;
  assert.equal(freeGridBounds(frame, bounds, bounds), null, 'custom paper differs from default');
  assert.equal(freeGridBounds(frame, bounds, bounds, 0x112233).left, 110);
  assert.equal(reads, 41);
  for (let i = 0; i < 100; i++) freeGridBounds(frame, bounds, bounds, 0x112233);
  assert.equal(reads, 41, 'unchanged rows do not rescan on each frame');
  assert.equal(freeGridBounds(frame, bounds, bounds), null, 'a palette change invalidates cached ends');
});

function observeGrid() {
  const events = new Map(), timers = new Map(), layouts = [];
  const on = (name, cb) => events.set(name, cb);
  const capture = new Map();
  let pending, paper = 0x111820;
  const preview = {hidden:true, getBoundingClientRect:()=>({...bounds,right:500,left:preview.left})};
  class Observer {
    constructor(callback) { this.callback = callback; }
    observe(target, options) {
      if (target === preview) {
        if (options?.attributeFilter.includes('hidden')) preview.changed = this.callback;
        else if (!options) preview.resized = this.callback;
      }
    }
  }
  const win = {
    innerWidth:500, innerHeight:400, ResizeObserver:Observer, MutationObserver:Observer,
    requestAnimationFrame(cb) {pending = cb; return 1;},
    setTimeout(cb, ms) {timers.set(cb, ms); return cb;},
    clearTimeout(cb) {timers.delete(cb);},
    addEventListener(name, cb, options) {
      on(name, cb);
      if (options === true || options?.capture) capture.set(name, cb);
    },
  };
  const node = {checked:false, getBoundingClientRect:()=>bounds, getClientRects:()=>[], addEventListener:on};
  const pane = {...node, dataset:{}, closest:()=>null, querySelector:()=>node};
  const document = {
    defaultView:win, getElementById:id=>id === 'eva-show-body' ? {...node,checked:true} : id === 'file-preview' ? preview : node,
    addEventListener:on, getSelection:()=>({isCollapsed:true}), querySelector:()=>null,
  };
  const frame = {...grid(), rows:Array(10).fill(row())};
  const schedule = observePlayArea(document, pane, pane, async (_, layout) => layouts.push(layout.area),
    () => frame, () => paper);
  function paint() {
    const cb = pending;
    pending = null;
    cb();
  }
  function render(n) {
    frame.rows[4] = row('x'.repeat(n));
    schedule(); paint();
  }
  function settle() {
    assert.equal(timers.size, 1);
    const [timer] = timers.keys();
    timers.delete(timer);
    timer(); paint();
  }
  return {frame, document, events, capture, timers, layouts, render, settle, paint, preview, setPaper(value) { paper = value; }};
}

test('a fixed source drawer narrows the native play area even when the terminal has not resized', () => {
  const {preview, layouts, paint} = observeGrid();
  paint();
  const start = layouts.at(-1);
  preview.hidden = false;
  preview.left = 360;
  preview.changed(); paint();
  assert.deepEqual(layouts.at(-1), {...start, width: (360 - 110) / 500});
  preview.left = 205.5;
  preview.resized(); paint();
  assert.equal(layouts.at(-1), null, 'no room for the smallest portrait');
  preview.hidden = true;
  preview.changed(); paint();
  assert.deepEqual(layouts.at(-1), start);
  preview.resized(); paint();
  assert.equal(layouts.length, 4, 'the unchanged layout is not republished');
});

test('the focus change on Alt-drag cannot release Eva over a rectangular selection', () => {
  const {events, capture, document, paint, layouts} = observeGrid();
  paint();
  events.get('pointerdown')();
  // Focusing the canvas blurs the IME field before the first animation frame.
  capture.get('blur')?.({target:{id:'ime-input'}});
  paint();
  assert.equal(layouts.at(-1), null);
  events.get('pointercancel')();
  paint();
  assert.ok(layouts.at(-1));
  events.get('pointerdown')();
  document.hasFocus = () => false;
  events.get('blur')();
  paint();
  assert.equal(layouts.at(-1), null);
  document.hasFocus = () => true;
  events.get('focus')();
  paint();
  assert.ok(layouts.at(-1), 'losing window focus still cancels the drag');
});

test('oscillating live output withdraws from occupied pixels and only reclaims settled space', () => {
  const {frame, events, timers, layouts, render, settle, paint, setPaper} = observeGrid();
  render(19);
  const side = {x:290/500, y:80/400, width:210/500, height:200/400};
  assert.deepEqual(layouts, [side]);
  render(20);
  const corner = {...side, y:180/400, height:100/400};
  assert.deepEqual(layouts, [side, corner]);
  for (let i=0; i<100; i++) render(19+i%2);
  assert.deepEqual(layouts, [side, corner], 'one column must not move the portrait across the pane');
  settle();
  assert.deepEqual(layouts.at(-1), {...corner, x:100/500, width:400/500});
  frame.rows[9] = Object.freeze(row().map(() => ({text:' ', background:0xffdd00})));
  render(20);
  assert.equal(layouts.at(-1), null, 'a new colored bar retires the body immediately');
  setPaper(0xffdd00);
  render(19);
  assert.equal(layouts.at(-1), null, 'a brief blank does not flash the body');
  setPaper(0x111820);
  render(20);
  assert.equal(timers.size, 0, 'a newly occupied region cancels reappearance');
  setPaper(0xffdd00);
  render(19);
  settle();
  assert.deepEqual(layouts.at(-1), side);
  events.get('keydown')({type:'keydown', key:'Shift'});
  assert.equal(timers.size, 0);
  render(20);
  events.get('wheel')({type:'wheel'});
  paint();
  assert.equal(layouts.at(-1), null);
  settle();
  assert.deepEqual(layouts.at(-1), {...corner, x:100/500, width:400/500});
});

test('plain edits keep Eva in clear space, while IME, shortcuts and protected surfaces still retreat', () => {
  const {frame, document, events, timers, layouts, settle, paint} = observeGrid();
  const press = (key, flags = {}) => events.get('keydown')({type:'keydown', key, ...flags});
  paint();
  for (const key of ['a', ' ', '中', '🚀', 'Backspace']) {
    press(key);
    paint();
  }
  assert.equal(layouts.length, 1);
  assert.equal(timers.size, 0);
  frame.cursor_row = 9;
  frame.cursor_col = 16;
  press('A', {shiftKey:true});
  paint();
  assert.equal(layouts.at(-1).x, 270/500, 'a new cursor position still narrows free space');
  assert.equal(timers.size, 0);
  for (const [key, flags] of [
    ['a', {keyCode:229}], ['Backspace', {isComposing:true}], ['Process'], ['Dead'],
    ['v', {ctrlKey:true}], ['s', {metaKey:true}], ['x', {altKey:true}],
    ['€', {getModifierState:name=>name === 'AltGraph'}], ['Enter'],
  ]) {
    press(key, flags);
    paint();
    assert.equal(layouts.at(-1), null, key);
    press('b');
    paint();
    assert.equal(layouts.at(-1), null, 'an ordinary key cannot cancel an existing retreat');
    settle();
    assert.ok(layouts.at(-1));
  }
  document.hasFocus = () => false;
  events.get('blur')();
  paint();
  assert.equal(layouts.at(-1), null);
  document.hasFocus = () => true;
  events.get('focus')();
  paint();
  assert.ok(layouts.at(-1));
});
