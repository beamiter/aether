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

test('pixel wheel drives immediate partial rows, one Vim command on crossing and no rebound after idle', t => {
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
  assert.equal(motion.offsets.get(1),-.125,'the resting fraction stays under the finger');
  motion.interrupt();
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

function editor(t,frame=image()) {
  const time=clock(t), events={}, writes=[], paints=[];
  const canvas={
    addEventListener(name, fn){events[name]=fn;},setPointerCapture(){},
    getBoundingClientRect:()=>({left:10,top:20,width:288,height:288}),
  };
  const view={entry:'V',terminal:{rows:Array(12),cols:24},native:{generation:'1',frame},canvas};
  const motion=vimMotion(value=>paints.push(value),()=>true);
  const surface=installVimSurface({motion,canvas,viewport:{},getEntry:()=>view.entry,
    getSurface:()=>({...view,offsets:motion.offsets}),
    send(_,fields){writes.push(fields.hit);},focus(){}});
  motion.update(frame,false);
  const point=(x,y)=>({clientX:x,clientY:y,pointerId:2,button:0,preventDefault(){}});
  function wheel(deltaY,x=28,y=40){
    events.wheel({...point(x,y),deltaX:0,deltaY,deltaMode:0});
    time.step(16);
  }
  function update(next) {
    view.native={generation:String(Number(view.native.generation)+1),frame:next};
    motion.update(next,true);
    surface.afterPoll();
  }
  return {events,writes,paints,view,motion,surface,time,point,wheel,update};
}

test('a keyboard step at scrolloff keeps the caret and IME fixed while text moves', t => {
  const {time,update,paints}=editor(t,image(10,4));
  update(image(11,4));
  for(const elapsed of [0,16,16,32]){
    time.step(elapsed);
    const {offsets,cursor}=paints.at(-1);
    assert.equal((cursor?.row??4)+(offsets.get(1)??0),4);
  }
  assert.equal(time.pending.size,0);
});

test('precision persists across cursor paints and reverses from the last visible sub-line', t => {
  const {motion,wheel,writes,time,update}=editor(t);
  wheel(12);
  update(image(10,2));
  time.step(1000);
  assert.equal(motion.offsets.get(1),-.5);
  assert.equal(time.pending.size,0);
  wheel(-9);
  assert.equal(motion.offsets.get(1),-.125);
  wheel(-3);
  assert.equal(motion.offsets.size,0);
  assert.deepEqual(writes,[]);
  wheel(24);
  wheel(24);
  update(image(10,3));
  assert.equal(writes.length,1,'a cursor refresh is not a scroll acknowledgement');
  assert.equal(motion.offsets.get(1),-2);
  update(image(11,2));
  assert.equal(motion.offsets.get(1),-1);
  assert.deepEqual(writes.map(hit=>hit.motion.lines),[1,1]);
  update(image(12,1));
  assert.equal(motion.offsets.size,0);
});

test('precision works during Insert and under reduced motion without animating edits', t=>{
  const time=clock(t);
  const motion=vimMotion(()=>{},()=>true,()=>false);
  const frame={...image(),mode:'i'};
  motion.update(frame,false);
  motion.precision(1,.25);
  assert.equal(motion.offsets.get(1),-.25);
  motion.update({...frame,windows:[{...frame.windows[0],changedtick:40},frame.windows[1]]},true);
  assert.equal(motion.offsets.size,0);
  motion.update(image(20),true);
  motion.update(image(21),true);
  assert.equal(time.pending.size,0);
});

test('captured fractional selection survives Visual mode and extends only across sampled rows', t => {
  const {events,writes,motion,time,point,wheel,update}=editor(t);
  wheel(-6);
  events.pointerdown(point(28,21));
  assert.equal(writes[0].sourceRowOffset,-1);
  events.pointermove(point(28,45));time.step(16);
  assert.equal(writes[1].sourceRowOffset,-1);
  const visual=top=>{
    const frame=image(top,4);
    frame.mode='v';
    frame.windows[0].native_scroll=false;
    return frame;
  };
  update(visual(10));
  assert.equal(motion.offsets.get(1),.25);
  events.pointermove(point(500,212));time.step(16);
  assert.deepEqual([writes.at(-1).row,writes.at(-1).column,writes.at(-1).sourceRowOffset],
    [4,23,2],'never switch to the lower split or invent rows past overscan');
  update(visual(10));
  assert.equal(writes.length,3,'wait for the actual viewport');
  time.step(64);
  update(visual(12));
  assert.equal(writes.length,4);
  assert.equal(writes.at(-1).generation,'4');
  events.pointerup(point(500,212));
  update(visual(14));
  assert.deepEqual(writes.map(hit=>hit.motion.kind),['press','drag','drag','drag','release']);
  assert.equal(time.pending.size,0);
});

test('an overlay or a replaced buffer kills a held drag before movement or release', t=>{
  const {events,writes,time,point,update}=editor(t);
  events.pointerdown(point(32,40));
  events.pointermove(point(62,60));
  update({...image(),completion:{}});
  time.step(16);
  events.pointerup(point(62,60));
  assert.equal(writes.length,1);
  update(image());
  events.pointerdown(point(32,40));
  const other=image();
  other.windows[0].buffer=55;
  update(other);
  events.pointerup(point(62,60));
  assert.equal(writes.length,2);
});

test('completion click, double click and wheel target one visible candidate without source input', t=>{
  const menu={view:{row:1,column:1,rows:3,columns:5},menu_id:99,first:10,scrollbar:true};
  const frame={...image(),mode:'ic',completion:menu};
  const {events,writes,point,wheel,update}=editor(t,frame);
  const click=(x,y)=>{events.pointerdown(point(x,y));events.pointerup(point(x,y));};
  click(28,22);
  click(73,48);
  click(32,48);
  update({...frame,completion:{...menu,first:11}});
  click(32,48);
  update({...frame,completion:{...menu,first:11,menu_id:101}});
  click(32,48);
  click(36,48);
  wheel(100,73,48);
  wheel(-8,32,48);wheel(-16,32,48);
  update({...frame,popups:[{zindex:100,view:menu.view}]});
  click(32,48);
  wheel(100,32,48);
  assert.deepEqual(writes.map(hit=>hit.motion.action),['select','select','select','accept','next','previous']);
  assert.ok(writes.every(hit=>hit.motion.kind==='completion'&&hit.row===1));
});


test('completion double clicks use press timestamps and nearby positions despite slow painting', t=>{
  const completion={view:{row:1,column:1,rows:3,columns:6},menu_id:99,first:10,scrollbar:true};
  const {events,writes,point,time}=editor(t,{...image(),mode:'ic',completion});
  function click(x,at){
    events.pointerdown({...point(x,48),timeStamp:at});
    events.pointerup({...point(x,48),timeStamp:at+8});
  }
  click(32,20);
  time.step(500);
  click(32,105);
  click(32,200);
  click(54,270);
  click(54,710);
  assert.deepEqual(writes.map(hit=>hit.motion.action),['select','accept','select','select','select']);
});

test('a stalled touchpad stream catches up on real margins and drops only hidden debt on reversal', t=>{
  const {wheel,update,motion,writes}=editor(t);
  wheel(12);
  wheel(72);
  assert.equal(motion.offsets.get(1),-2);
  assert.deepEqual(writes.map(hit=>hit.motion.lines),[2]);
  update(image(12));
  assert.equal(motion.offsets.get(1),-1.5);
  assert.deepEqual(writes.map(hit=>hit.motion.lines),[2,1]);
  wheel(72);
  wheel(-6);
  assert.equal(motion.offsets.get(1),-1.75,'reverse immediately within the two-row margin');
  update(image(13));
  assert.equal(motion.offsets.get(1),-.75);
  assert.equal(writes.length,2);
});
