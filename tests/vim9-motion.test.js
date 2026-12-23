import {test} from 'node:test';
import assert from 'node:assert/strict';
import {vimMotion} from '../web/vim9-motion.js';
import {installVimSurface, vimHit} from '../web/vim9-surface.js';

function clock(t) {
  let now = 0, serial = 0;
  const pending = new Map();
  t.mock.method(performance, 'now', () => now);
  for (const [key, value] of Object.entries({
    requestAnimationFrame(callback) { pending.set(++serial, callback); return serial; },
    cancelAnimationFrame(id) { pending.delete(id); },
    ResizeObserver: class {observe() {}},
  })) {
    const prior = globalThis[key];
    globalThis[key] = value;
    t.after(() => { if (prior) globalThis[key] = prior; else delete globalThis[key]; });
  }
  return {
    pending,
    step(ms) {
      now += ms;
      const batch = Array.from(pending.values());
      pending.clear();
      batch.forEach(fn => fn(now));
    },
  };
}

function image(topline = 10, row = 1, column = 2) {
  const win = {
    window: 1, buffer: 2, changedtick: 3, topline, native_scroll: true, native_pointer: true,
    view: {row: 0, column: 0, rows: 5, columns: 24},
    overscan: [-2,-1,5,6].map(row => ({row, line: topline + row, runs: []})),
  };
  return {
    window: 1, mode:'n', supported:true, rows:12, columns:24, popups:[],
    cursor: {visible:true, row, column, width:1, appearance:{shape:'block'}},
    windows:[win, {...win, window:2, topline:10, view:{...win.view, row:6}}],
  };
}

test('Aether follows single-split viewport changes and retargets without a second jump', t => {
  const time = clock(t), log = [];
  const motion = vimMotion(value => log.push(value), () => true);
  motion.update(image(), false);
  motion.update(image(11), true);
  assert.deepEqual([...motion.offsets], [[1,1]]);
  time.step(32);
  assert.equal(motion.offsets.get(1), .125);
  motion.update(image(12), true);
  assert.equal(motion.offsets.get(1), 1.125);
  time.step(64);
  assert.equal(motion.offsets.size, 0);
  assert.equal(time.pending.size, 0);
  motion.update(image(11), true);
  assert.equal(motion.offsets.get(1), -1);
  motion.update(image(52), true);
  assert.equal(motion.offsets.size, 0, 'long jumps snap');
  time.step(64);
  assert.equal(time.pending.size, 0);
});

test('wrapped and folded viewport steps need actual display rows on both edges', t => {
  const time = clock(t);
  const motion = vimMotion(() => {}, () => true);
  const base = image(10), folded = image(81);
  base.windows[0].fold_ends = [80];
  folded.windows[0].overscan = [{row:-1, line:10, fold_end:80, runs:[]}];
  motion.update(base, false);
  motion.update(folded, true);
  assert.equal(motion.offsets.get(1),1);
  time.step(70);
  const wrap = image(81);
  Object.assign(wrap.windows[0], {skipcol:21, display_lines:[81,82,83,84,85], wrap_parts:[1,0,0,0,0],
    overscan:[{row:-1,line:81,part:0,runs:[]}]});
  motion.update(wrap, true);
  assert.equal(motion.offsets.get(1),1);
  time.step(70);
  motion.update(image(10), false);
  const hole = image(12);
  hole.windows[0].overscan = hole.windows[0].overscan.filter(edge => edge.row !== -1);
  motion.update(hole,true);
  assert.equal(motion.offsets.size,0);
  motion.precision(1,-.25);
  assert.equal(motion.offsets.size,0);
});

test('normal caret glides across stationary glyphs, snapping for editing, overlays, stale geometry and reduced motion', t => {
  const time = clock(t), log = [];
  let enabled = true;
  const motion = vimMotion(value => log.push(value), () => enabled);
  motion.update(image(),false);
  motion.update(image(10,3,6),true);
  time.step(32);
  assert.deepEqual(log.at(-1).cursor,{column:5.5,row:2.75});
  motion.update(image(10,3,7),true);
  assert.deepEqual(log.at(-1).cursor,{column:5.5,row:2.75});
  motion.update(image(10,3,21),true);
  assert.equal(log.at(-1).cursor,null);
  for (const change of [{mode:'i'}, {mode:'v'}, {popups:[{}]}, {completion:{}},
     {window:2}, {columns:32}, {windows:[{...image().windows[0],changedtick:4}, image().windows[1]]}]) {
    motion.update(image(),false);
    motion.update(image(10,3,4),true);
    motion.update({...image(10,4,6),...change},true);
    assert.equal(log.at(-1).cursor,null);
    assert.equal(time.pending.size,0);
  }
  motion.update(image(),false);
  motion.update(image(11),true);
  enabled = false;
  time.step(5);
  assert.equal(motion.offsets.size,0);
  assert.equal(time.pending.size,0);
  motion.update(image(12),true);
  assert.equal(time.pending.size,0);
});

test('pixel wheel drives immediate partial rows, one Vim command on crossing and a bounded settle', t => {
  const time = clock(t), paints = [], sent = [], events = {};
  const motion = vimMotion(value => paints.push(value), () => true);
  const canvas = {
    addEventListener(name, fn) { events[name] = fn; },
    getBoundingClientRect:() => ({left:10,top:20,width:288,height:288}),
  };
  const frame = image();
  const surface = {entry:'V', terminal:{rows:Array(12),cols:24}, native:{generation:'1', frame},canvas};
  installVimSurface({motion,canvas,viewport:{},getEntry:()=>surface.entry, getSurface:()=>surface,
    send(_,fields){sent.push(fields.hit.motion);}});
  motion.update(frame,false);
  const wheel = deltaY => events.wheel({clientX:28,clientY:40,deltaX:0,deltaY,deltaMode:0,preventDefault(){}});
  wheel(3);wheel(3);time.step(16);
  assert.equal(motion.offsets.get(1),-.25);
  assert.deepEqual(sent,[]);
  const before = paints.length;
  time.step(64);
  assert.equal(paints.length,before,'do not repaint while the thumb is still');
  wheel(21);time.step(16);
  assert.equal(motion.offsets.get(1),-1.125);
  assert.deepEqual(sent,[{kind:'scroll',lines:1}]);
  motion.update(image(11),true);
  assert.equal(motion.offsets.get(1),-.125,'acknowledged movement is subtracted exactly once');
  time.step(230);
  assert.equal(motion.offsets.size,0);
  assert.equal(time.pending.size,0);
});

test('pointer inverts fractional motion and the settled release cannot select the adjacent row', t => {
  clock(t);
  const events = {}, writes = [], canvas = {
    addEventListener(name, fn){events[name]=fn;}, setPointerCapture(){},
    getBoundingClientRect:()=>({left:10,top:20,width:288,height:288}),
  };
  const view = {entry:'V', terminal:{rows:Array(12),cols:24}, native:{generation:'4',frame:image()},
    canvas,offsets:new Map([[1,.25]])};
  assert.equal(vimHit(view,28,21).hit.sourceRowOffset,-1);
  assert.equal(vimHit(view,28,28).hit.sourceRowOffset,0);
  assert.equal(vimHit(view,28,21,true).hit.sourceRowOffset,undefined);
  assert.equal(vimHit(view,28,145),null,'the split boundary stays non-interactive');
  assert.equal(vimHit(view,28,172).hit.sourceRowOffset,undefined);
  installVimSurface({canvas,viewport:{},getSurface:()=>view,getEntry:()=>view.entry,
    motion:{stop(){view.offsets.clear();}}, focus(){},send(_,fields){writes.push(fields.hit);}});
  const press = {pointerId:7,clientX:28,clientY:21,button:0,preventDefault(){}};
  events.pointerdown(press);
  events.pointerup(press);
  assert.deepEqual(writes.map(hit=>[hit.motion.kind,hit.sourceRowOffset]),[['press',-1],['release',-1]]);
});

test('wheel input during a cursor poll uses the newly painted generation and finishes before the next poll', async t => {
  const time = clock(t), events = {}, writes = [];
  const canvas = {
    addEventListener(name, fn) { events[name] = fn; },
    getBoundingClientRect:()=>({left:10,top:20,width:288,height:288}),
  };
  const view = {entry:'V', terminal:{rows:Array(12),cols:24}, native:{generation:'4',frame:image()},canvas};
  let polling = true, sent;
  const surface = installVimSurface({canvas,viewport:{},getEntry:()=>view.entry,getSurface:()=>view,
    polling:()=>polling,send(_,fields){
      writes.push(fields.hit);
      return new Promise(resolve=>{sent=resolve;});
    }});
  const wheel = () => events.wheel({clientX:28,clientY:40,deltaX:0,deltaY:3,deltaMode:1,preventDefault(){}});
  wheel(); time.step(16);
  assert.equal(writes.length,0);
  view.native = {generation:'5',frame:image(10,2)};
  polling=false;
  surface.afterPoll();
  assert.deepEqual(writes,[{generation:'5',row:0,column:1,motion:{kind:'scroll',lines:3}}]);
  let flushed = false;
  const receipt = surface.flushPointerWrites(view.entry).then(()=>{flushed=true;});
  await Promise.resolve();
  assert.equal(flushed,false);
  sent();
  await receipt;
  assert.equal(flushed,true);

  polling=true;
  wheel(); time.step(16);
  view.native.generation='6';
  view.native.frame.windows[0].buffer++;
  polling=false;
  surface.afterPoll();
  assert.equal(writes.length,1,'a different buffer never inherits pending input');
});
