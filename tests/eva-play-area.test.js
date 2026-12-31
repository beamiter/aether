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
  const show = {...node, checked:true};
  const pane = {...node, dataset:{chatSurface:'prompt'}, closest:()=>null, querySelector:()=>node};
  const document = {
    defaultView:win, getElementById:id=>id === 'eva-show-body' ? show : node,
    addEventListener:handlers, getSelection:()=>({isCollapsed:true}), querySelector:()=>dialog,
  };
  const schedule = observePlayArea(document, pane, pane, async (name, layout) => {
    assert.equal(name, 'eva_play_area');
    calls.push(layout);
  }, () => visible);
  frame();
  const first = calls[0];
  assert.deepEqual(first, {area:{x:0.2,y:0.2,width:0.8,height:0.5},enabled:true,expanded:false,follow:false});
  schedule(); frame();
  assert.equal(calls.length, 1);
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
