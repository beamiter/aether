import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {acceptFull, acceptUpdate} from '../web/frames.js';
import {installTerminalSelection,rectangleText,visibleGridText} from '../web/terminal-selection.js';
import {acceptChannelFrame,acceptChannelPayload,decodeLocalChannelEvent} from '../web/frames-v4.js';
import {admittedRows,DenseChannelRow} from '../web/channel-rows.js';
import {binaryChannelEvent,packedRow} from './fixtures/packed-channel.js';

const point = (row, col, extra = {}) => ({
  isPrimary: true,
  pointerType: 'mouse',
  pointerId: 1,
  button: 0,
  clientX: col * 10 + 5,
  clientY: row * 20 + 10,
  preventDefault() {this.defaultPrevented = true;},
  ...extra,
});
const cells = text => [...text].map(text => ({text, width: 1}));
const frame = (revision, overrides = {}) => ({
  session: 'pty-demo',
  epoch: 1,
  revision,
  layout: 1,
  screen: 'primary',
  cols: 4,
  rows: [[{text:'A', width:1}, {text:'界', width:2}, {text:' ', width:0}, {text:'B', width:1}],
    cells('CDEF'), cells('GHIJ')],
  row_wrapped: [true, false, false],
  ...overrides,
});

test('a clipped live surface cannot disclose hidden lines, partial wide characters or wrap gaps',()=>{
  const canvas={left:10,top:10,width:40,height:60};
  const read=(viewport,source=frame(1))=>visibleGridText(source,canvas,{...canvas,...viewport})?.text;
  assert.equal(read({}),'A界BCDEF\nGHIJ');
  assert.equal(read({top:30,height:40}),'CDEF\nGHIJ');
  assert.equal(read({left:30,width:20}),'B\nEF\nIJ');
  assert.equal(read({width:20}),'A\nCD\nGH');
  assert.equal(read({top:11,height:35}),undefined);
  assert.equal(read({width:9}),undefined);
  const gap=frame(2,{wrap_copy_ends:[3],hard_copy_ends:[4,3,4]});
  assert.equal(read({},gap),'A界CDE\nGHIJ');
  const concealed=frame(4);
  concealed.rows[0][0].style=256;
  assert.equal(read({},concealed),undefined);
  assert.equal(read({top:30,height:40},concealed),'CDEF\nGHIJ');
  const dense=frame(3,{rows:gap.rows.map((row,i)=>new DenseChannelRow(row,{wrapped:i===0})),row_wrapped:null});
  assert.equal(read({},dense),'A界BCDEF\nGHIJ');
});

function harness(bounds={left:0,top:0,width:40,height:60}) {
  const handlers = new Map(), frames = [], availability = [];
  let pointer = null, created = 0, styleWrites = 0, replacements = 0, focus = null;
  const canvas = {
    addEventListener(name, handler) {handlers.set(name, handler);},
    setPointerCapture(id) {pointer = id;},
    hasPointerCapture(id) {return pointer === id;},
    releasePointerCapture() {pointer = null;},
    getBoundingClientRect() {return bounds;},
    focus(options) {focus = options;},
  };
  const overlay = {replaceChildren(...rectangles) {replacements++;this.rectangles = rectangles;}};
  const selection = installTerminalSelection({
    canvas, overlay, document:{createElement: () => {
      created++;
      return {style:new Proxy({}, {set(target,key,value){styleWrites++;target[key]=value;return true;}})};
    }},
    onFrame: frame => frames.push(frame?.revision),
    onSelection: available => availability.push(available),
  });
  return {
    selection, overlay, frames, availability,
    work: () => ({created,styleWrites,replacements}),
    event(name, event) {handlers.get(name)(event); return event.defaultPrevented;},
    pointer: () => pointer,
    focus: () => focus,
  };
}

test('remote Codex copy drops the reply gutter and blank padding, preserving code indentation and masking concealed cells',()=>{
  const h=harness({left:0,top:0,width:100,height:60});
  const rows=[cells('• reply   '),cells('          '),cells('    x=1!ok')];
  rows[2][7].style=256;
  h.selection.present(frame(1,{cols:10,rows,row_wrapped:[false,false,false]}));
  const copied=[];
  const gesture={click:()=>assert.fail('unexpected click'),copy:text=>copied.push(text)};
  h.selection.begin(point(2,9),gesture);
  h.event('pointerup',point(0,2,{isTrusted:true}));
  assert.deepEqual(copied,['reply\n\n  x=1 ok']);
  assert.equal(h.selection.snapshot().text,copied[0]);
  h.selection.begin(point(0,2),gesture);
  h.event('pointerup',point(1,9)); // Synthetic releases cannot publish clipboard data.
  assert.equal(copied.length,1);
  h.selection.begin(point(0,2),gesture);
  h.selection.retireCopyOnSelect();
  h.event('pointerup',point(2,9,{isTrusted:true}));
  assert.equal(copied.length,1);
  assert.equal(h.selection.snapshot(),null);
});

test('reverse drag holds the painted frame, snaps a wide glyph, and copies hard and soft line boundaries', () => {
  const h = harness();
  h.selection.present(frame(1));
  assert.equal(h.event('pointerdown', point(2, 1)), true);
  h.selection.present(frame(2, {rows:[cells('1234'), cells('5678'), cells('9012')]}));
  h.selection.present(frame(3, {rows:[cells('abcd'), cells('efgh'), cells('ijkl')]}));
  h.event('pointermove', point(0, 2));
  assert.equal(h.selection.visibleFrame().revision, 1);
  assert.deepEqual(h.overlay.rectangles.map(r => r.style), [
    {left:'12px', top:'0px', width:'36px', height:'24px'},
    {left:'0px', top:'24px', width:'48px', height:'24px'},
    {left:'0px', top:'48px', width:'24px', height:'24px'},
  ]);
  h.event('pointerup', point(0, 2));
  assert.equal(h.pointer(), null);
  assert.deepEqual(h.frames, [1, 3]);
  assert.deepEqual(h.selection.snapshot(), {text:'界BCDEF\nGH', revision:1});
  assert.deepEqual(h.overlay.rectangles, []);
  assert.equal(h.event('click', point(0, 2, {ctrlKey:true})), true);
  assert.equal(h.event('click', point(0, 2, {ctrlKey:true})), undefined);
});

test('an unchanged range remains highlighted as the cursor moves, and a new layout cancels an active drag', () => {
  const h = harness();
  h.selection.present(frame(1));
  h.event('pointerdown', point(0, 0));
  h.event('pointerup', point(0, 2));
  h.selection.present(frame(2, {cursor_col:3}));
  assert.equal(h.overlay.rectangles[0].style.width, '36px');
  assert.deepEqual(h.selection.snapshot(), {text:'A界', revision:1});
  h.event('pointerdown', point(0, 0));
  h.event('pointermove', point(0, 1));
  h.selection.present(frame(3, {layout:2}));
  assert.equal(h.pointer(), null);
  assert.equal(h.selection.snapshot(), null);
  assert.equal(h.selection.visibleFrame().revision, 3);
  h.selection.reset();
  assert.equal(h.selection.visibleFrame(), null);
  assert.equal(h.availability.at(-1), false);
});

test('screen transitions and canceled capture cannot complete a gesture or steal Ctrl-click', () => {
  const h = harness();
  h.selection.present(frame(1));
  assert.equal(h.event('pointerdown', point(0, 0, {ctrlKey:true})), undefined);
  assert.equal(h.pointer(), null);
  h.event('pointerdown', point(0, 0));
  h.event('pointermove', point(1, 0, {pointerId:2}));
  assert.deepEqual(h.overlay.rectangles, []);
  h.selection.present(frame(2, {screen:'alternate'}));
  h.event('pointerup', point(1, 0));
  assert.equal(h.selection.snapshot(), null);
  assert.equal(h.selection.visibleFrame().screen, 'alternate');
  h.event('pointerdown', point(1, 1));
  h.event('pointercancel', point(9, 9));
  assert.equal(h.pointer(), null);
  assert.equal(h.selection.snapshot(), null);
});

test('dragging across a wide glyph selects exactly one character and a click stays unclaimed', () => {
  const h = harness();
  h.selection.present(frame(1));
  h.event('pointerdown', point(0, 1));
  h.event('pointerup', point(0, 1));
  assert.equal(h.selection.snapshot(), null);
  assert.equal(h.event('click', point(0, 1)), undefined);
  h.event('pointerdown', point(0, 1));
  h.event('pointerup', point(0, 2));
  assert.deepEqual(h.selection.snapshot(), {text:'界', revision:1});
  assert.equal(h.overlay.rectangles[0].style.width, '24px');
});


test('v3 drags follow a proven screen through updates and stop at a screen or attachment change', () => {
  const demo = JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json', import.meta.url)));
  const owner = {session:demo.session, epoch:demo.epoch};
  const full = (previous, revision, screen) =>
    acceptFull(previous, {...demo, revision, screen}, owner);
  const delta = (previous, screen) => acceptUpdate(previous, {kind:'delta', frame:{
    ...demo, revision:previous.revision + 1, base_revision:previous.revision, screen, rows:[],
  }}, owner);

  for (const screen of ['primary', 'alternate', undefined]) {
    const h = harness();
    const start = full(null, 1, screen);
    h.selection.present(start, 1);
    h.event('pointerdown', point(0, 0));
    h.event('pointermove', point(0, 1));
    const next = delta(start, screen);
    h.selection.present(next, 1);
    assert.equal(h.selection.visibleFrame(), start);
    if (screen !== undefined) {
      assert.throws(() => delta(next, screen === 'alternate' ? 'primary' : 'alternate'), /base/);
    } else {
      assert.equal(delta(next, 'alternate').screen, 'alternate');
    }
    assert.throws(() => full(next, 3, 'other'), /invalid frame/);
    const same = full(next, 3, screen);
    h.selection.present(same, 1);
    if (screen !== undefined) {
      assert.equal(h.selection.visibleFrame(), start);
      const other = full(same, 4, screen === 'primary' ? 'alternate' : 'primary');
      h.selection.present(other, 1);
      assert.equal(h.selection.visibleFrame(), other);
    } else {
      assert.equal(h.selection.visibleFrame(), same, 'an old peer cannot identify the next full frame');
    }
    assert.equal(h.pointer(), null);
    h.event('pointerup', point(0, 1));
    assert.equal(h.selection.snapshot(), null);
  }

  const h = harness();
  const start = full(null, 1, 'primary');
  h.selection.present(start, 1);
  h.event('pointerdown', point(0, 0));
  const recovered = full(null, 2, 'primary');
  h.selection.present(recovered, 2);
  assert.equal(h.pointer(), null);
  assert.equal(h.selection.visibleFrame(), recovered);
});

test('admitted body-only frames preserve owned overlay nodes while source checks still run',()=>{
 const paintCell=cell=>({foreground:'#ffffff',background:'#112233',style:0,...cell});
 const source={...frame(1),version:3,cursor_row:2,cursor_col:0,cursor_visible:false,
  cursor_shape:'block',pending_wrap:false,rows:frame(1).rows.map(row=>row.map(paintCell))};
 const expected={session:source.session,epoch:source.epoch};
 let current=acceptFull(null,source,expected);
 const h=harness();h.selection.present(current);
 h.event('pointerdown',point(0,0));h.event('pointerup',point(0,3));
 const selected=h.overlay.rectangles[0],work=h.work();
 for(let revision=2;revision<=101;revision++){
  current=acceptUpdate(current,{kind:'delta',frame:{...source,base_revision:revision-1,revision,
   rows:[{index:2,cells:source.rows[2].map((cell,index)=>index?cell:{...cell,text:String.fromCharCode(65+revision%26)})}]}},expected);
  h.selection.present(current);
 }
 assert.equal(h.overlay.rectangles[0],selected);
 assert.deepEqual(h.work(),work,'100 body frames allocate no spans, styles or replacements');
 assert.equal(h.frames.length,101,'every accepted frame still reaches the canvas callback');
 assert.deepEqual(h.selection.snapshot(),{text:'A界B',revision:1});
 current=acceptUpdate(current,{kind:'delta',frame:{...source,base_revision:101,revision:102,
  rows:[{index:0,cells:source.rows[0].map((cell,index)=>index?cell:{...cell,text:'Z'})}]}},expected);
 h.selection.present(current);
 assert.deepEqual(h.overlay.rectangles,[],'changed selected source removes the visual range');
 assert.equal(h.work().replacements,work.replacements+1);
 assert.deepEqual(h.selection.snapshot(),{text:'A界B',revision:1},'copy snapshot remains frozen');
 const cleared=h.work();h.selection.present(null);h.selection.reset();
 assert.deepEqual(h.work(),cleared,'already empty/missing output needs no repeated child replacement');
 const nextOwner={...source,session:'new-pty',epoch:2};
 h.selection.present(acceptFull(null,nextOwner,{session:nextOwner.session,epoch:2}));
 h.event('pointerdown',point(0,0));h.event('pointerup',point(0,3));
 assert.notEqual(h.overlay.rectangles[0],selected,'new selections rebuild after owned clearing');
 const rotated={...source,session:'third-pty',epoch:3};
 h.selection.present(acceptFull(null,rotated,{session:rotated.session,epoch:3}));
 assert.deepEqual(h.overlay.rectangles,[],'a new owner cannot reuse selected overlay geometry');
});

test('a changed glyph paint width rebuilds selection geometry without changing copied text',()=>{
 const cell=value=>({foreground:'#ffffff',background:'#112233',style:0,...value});
 const raw={...frame(1),version:3,cursor_row:2,cursor_col:0,cursor_visible:false,cursor_shape:'block',
  pending_wrap:false,rows:frame(1).rows.map(row=>row.map(cell))};
 const expected={session:raw.session,epoch:1},base=acceptFull(null,raw,expected),h=harness();
 h.selection.present(base);h.event('pointerdown',point(0,1));h.event('pointerup',point(0,2));
 const original=h.overlay.rectangles[0],before=h.work();
 assert.equal(original.style.width,'24px');
 const narrowed=raw.rows[0].map((value,index)=>index===1?{...value,width:1}:index===2?{...value,width:1}:value);
 const next=acceptUpdate(base,{kind:'delta',frame:{...raw,base_revision:1,revision:2,rows:[{index:0,cells:narrowed}]}},expected);
 h.selection.present(next);
 assert.equal(h.selection.snapshot().text,'界');
 assert.notEqual(h.overlay.rectangles[0],original);assert.equal(h.overlay.rectangles[0].style.width,'12px');
 assert.equal(h.work().created,before.created+1);
 const held=h.overlay.rectangles[0];
 h.selection.present(acceptFull(null,{...raw,revision:3,layout:2},expected));
 assert.deepEqual(h.overlay.rectangles,[],'layout transition clears the geometry cache');
 h.event('pointerdown',point(0,1));h.event('pointerup',point(0,2));
 assert.notEqual(h.overlay.rectangles[0],held);assert.equal(h.overlay.rectangles[0].style.width,'24px');
 h.selection.present(null);assert.deepEqual(h.overlay.rectangles,[],'missing visible output clears a current range');
});


test('typed packed and dense selection validates body updates without row slices or dense array views',()=>{
 const cell=text=>({text,width:1,style:0,foreground:'#ffffff',background:'#112233'});
 const logical=Array.from({length:24},(_,index)=>({wrapped:index===0,
  cells:Array.from({length:80},()=>cell(String.fromCharCode(65+index)))}));
 logical[0].cells[1]={...cell('界'),width:2};logical[0].cells[2]={...cell(' '),width:0};
 logical[0].cells[3]=cell('e\u0301');
 const owner={session:'typed-selection',epoch:1};
 const at=(row,column)=>point(row,column,{clientX:column*12+1,clientY:row*24+1});
 const expected=logical.slice(0,11).map((row,index)=>(index>1?'\n':'')+
  row.cells.filter(cell=>cell.width!==0).map(cell=>cell.text).join('')).join('');
 for(const version of [8,9]){
  const encode=row=>version===8?packedRow(row):{wrapped:row.wrapped,columns:80,
   text:row.cells.map(cell=>cell.text).join(''),cell_bytes:Buffer.from(row.cells.flatMap(cell=>[
    255,255,255,17,34,51,0,cell.width,cell.text.length])).toString('base64')};
  const stamp={version,session:owner.session,epoch:'1',resource_generation:'1',revision:'1',layout:'1',
   screen:'primary',cursor_row:23,cursor_col:0,cursor_visible:false,cursor_shape:'block',pending_wrap:false};
  const admit=(previous,data)=>acceptChannelFrame(previous,JSON.stringify(data),owner);
  let current=admit(null,{kind:'snapshot',stamp,cols:80,rows:logical.map(encode)});
  const selectedRows=new WeakSet(admittedRows(current.rows).slice(0,11));
  const slice=Array.prototype.slice,denseSlice=DenseChannelRow.prototype.slice,denseCell=DenseChannelRow.prototype.cell;
  let rowSlices=0,denseSlices=0,selectedReads=0;
  Array.prototype.slice=function(...args){if(selectedRows.has(this))rowSlices++;return slice.apply(this,args);};
  DenseChannelRow.prototype.slice=function(...args){denseSlices++;return denseSlice.apply(this,args);};
  DenseChannelRow.prototype.cell=function(column){if(selectedRows.has(this))selectedReads++;return denseCell.call(this,column);};
  try{
   const h=harness({left:0,top:0,width:960,height:576});h.selection.present(current);
   h.event('pointerdown',at(0,0));h.event('pointerup',at(10,79));
   assert.equal(h.selection.snapshot().text,expected);
   selectedReads=0;
   for(let revision=2;revision<=101;revision++){
    const body={...logical[23],cells:logical[23].cells.map((cell,index)=>index?cell:{...cell,text:String(revision%10)})};
    current=admit(current,{kind:'delta',stamp:{...stamp,revision:String(revision)},base_revision:String(revision-1),
     rows:[{index:23,row:encode(body)}]});
    h.selection.present(current);
   }
   assert.equal(h.selection.snapshot().text,expected);assert.equal(h.frames.length,101);
   assert.equal(rowSlices,0,'selected immutable packed arrays are never sliced');
   assert.equal(denseSlices,0,'native rows never materialize public array views');
   assert.equal(selectedReads,version===9?100:0,'unchanged rows only need the final cell for overlay geometry');
   const changed={...logical[0],cells:logical[0].cells.map((cell,index)=>index?cell:{...cell,text:'Z'})};
   current=admit(current,{kind:'delta',stamp:{...stamp,revision:'102'},base_revision:'101',rows:[{index:0,row:encode(changed)}]});
   h.selection.present(current);assert.deepEqual(h.overlay.rectangles,[],'selected source checks still clear changed text');
   assert.equal(h.selection.snapshot().text,expected);
  }finally{Array.prototype.slice=slice;DenseChannelRow.prototype.slice=denseSlice;DenseChannelRow.prototype.cell=denseCell;}
 }
});

test('live output outside an admitted rectangular selection keeps every overlay band',()=>{
 const paintCell=cell=>({foreground:'#ffffff',background:'#112233',style:0,...cell});
 const raw={...frame(1),version:3,cursor_row:2,cursor_col:0,cursor_visible:false,
  cursor_shape:'block',pending_wrap:false,rows:frame(1).rows.map(row=>row.map(paintCell))};
 const owner={session:raw.session,epoch:raw.epoch},h=harness();
 let current=acceptFull(null,raw,owner);
 h.selection.present(current);
 h.event('pointerdown',point(0,1,{altKey:true}));h.event('pointerup',point(1,3,{altKey:true}));
 const rectangles=h.overlay.rectangles,before=h.work(),text=h.selection.snapshot().text;
 for(let revision=2;revision<=41;revision++){
  const index=revision%3;
  const body=raw.rows[index].map((cell,col)=>col?cell:{...cell,text:String(revision%10)});
  current=acceptUpdate(current,{kind:'delta',frame:{...raw,base_revision:revision-1,revision,
   rows:[{index,cells:body}]}},owner);
  h.selection.present(current);
 }
 assert.deepEqual(h.work(),before);
 assert.equal(h.overlay.rectangles,rectangles);
 assert.equal(h.selection.snapshot().text,text);
 assert.equal(h.frames.length,41);
});

test('rectangle reuse follows wide glyph edges and concealed text across whole-row updates',()=>{
 const h=harness({left:0,top:0,width:40,height:40}),owner={session:'rectangle',epoch:1};
 const cell=(text,width=1,style=0)=>({text,width,style,background:'#112233',foreground:'#ffffff'});
 function show(revision,shift,secret,conceal=true){
  const stamp={version:9,session:owner.session,epoch:'1',resource_generation:'1',revision:String(revision),layout:'1',
   screen:'primary',cursor_row:1,cursor_col:0,cursor_visible:false,cursor_shape:'block',pending_wrap:false};
  const wide=[cell('界',2),cell(' ',0)];
  const rows=[
   {wrapped:revision===1,cells:shift?[cell('A'),cell('B'),...wide]:[cell('A'),...wide,cell('B')]},
   {wrapped:false,cells:[cell('C'),cell('D'),cell(secret,1,conceal?4:0),cell('F')]},
  ];
  h.selection.present(acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols:4,rows}),owner));
 }
 show(1,false,'X');
 h.event('pointerdown',point(1,2,{altKey:true}));h.event('pointerup',point(0,2,{altKey:true}));
 const before=h.work(),snapshot=h.selection.snapshot();
 assert.equal(snapshot.text,'界\n ');
 assert.equal(h.overlay.rectangles[0].style.left,'12px');
 show(2,false,'Y');
 assert.deepEqual(h.work(),before,'soft wraps and masked changes do not affect a rectangle');
 show(3,true,'Y');
 assert.equal(h.overlay.rectangles[0].style.left,'24px','same glyph now starts on the selected column');
 assert.equal(h.overlay.rectangles[0].style.width,'24px');
 show(4,true,'Y',false);
 assert.deepEqual(h.overlay.rectangles,[],'revealing a concealed cell changes the visible selection');
 assert.deepEqual(h.selection.snapshot(),snapshot);
});

test('dense edits outside selected columns retain a reverse selection only against the exact source',()=>{
 const cols=10,owner={session:'partial-row-selection',epoch:1};
 const stamp={version:9,session:owner.session,epoch:'1',resource_generation:'1',revision:'1',layout:'1',
  screen:'primary',cursor_row:2,cursor_col:0,cursor_visible:false,cursor_shape:'block',pending_wrap:false};
 const bytes=widths=>Buffer.from(widths.flatMap(width=>[255,255,255,17,34,51,0,width,1]));
 const row={wrapped:false,columns:cols,text:'A界 BCD語 EF',cell_bytes:bytes([1,2,0,1,1,1,2,0,1,1]).toString('base64')};
 const base=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols,rows:[row,row,row]}),owner);
 const edit=(previous,index,column,text,widths=[1],wrapped=false)=>{
  const data=bytes(widths);
  const frame={kind:'delta',stamp:{...stamp,revision:String(Number(previous.revision)+1)},base_revision:previous.revision,
   rows:[{index,row:{wrapped,columns:cols,cell_bytes:null,cell_span:[column,widths.length],text}}]};
  return acceptChannelPayload(previous,decodeLocalChannelEvent(binaryChannelEvent({
   kind:'update',frame,frame_bytes:Buffer.byteLength(JSON.stringify(frame)),cell_bytes:data.length,
  },data)),owner);
 };
 for(const rectangle of [false,true])for(const change of ['wide','skipped','wrap']){
  if(rectangle&&change==='wrap')continue;
  const h=harness({left:0,top:0,width:100,height:60});
  h.selection.present(base);
  h.event('pointerdown',point(2,6,{altKey:rectangle}));
  h.event('pointerup',point(0,2,{altKey:rectangle}));
  const snapshot=h.selection.snapshot(),work=h.work();
  assert.equal(snapshot.text,rectangle?'界BCD語\n界BCD語\n界BCD語':'界BCD語EF\nA界BCD語EF\nA界BCD語');
  const top=edit(base,0,0,'Z'),bottom=edit(top,2,8,'Y');
  let reads=0;
  const original=DenseChannelRow.prototype.cell;
  DenseChannelRow.prototype.cell=function(col){reads++;return original.call(this,col);};
  try{h.selection.present(top);h.selection.present(bottom);}
  finally{DenseChannelRow.prototype.cell=original;}
  assert.ok(reads<=6,'outside edits should only require selection edge reads, got '+reads);
  assert.deepEqual(h.work(),work,'unaffected rectangle bands stay in the DOM');
  assert.deepEqual(h.selection.snapshot(),snapshot);
  if(change==='wide')h.selection.present(edit(bottom,1,1,'好 ',[2,0]));
  if(change==='skipped')h.selection.present(edit(edit(bottom,2,4,'X'),2,9,'Z'));
  if(change==='wrap')h.selection.present(edit(bottom,0,0,'X',[1],true));
  assert.deepEqual(h.overlay.rectangles,[],change);
  assert.deepEqual(h.selection.snapshot(),snapshot,'the original copy remains available');
 }
});

for(const wrapped of [true,false])test(`a metadata-only ${wrapped?'soft':'hard'} copy boundary change revalidates the selected text`,()=>{
 const paintCell=cell=>({foreground:'#ffffff',background:'#112233',style:0,...cell});
 const rows=[{wrapped,cells:cells('AB  ').map(paintCell)},{wrapped:false,cells:cells('CDEF').map(paintCell)}];
 const owner={session:'copy-boundary',epoch:1};
 const stamp={version:9,session:owner.session,epoch:'1',resource_generation:'1',revision:'1',layout:'1',
  screen:'primary',cursor_row:1,cursor_col:0,cursor_visible:false,cursor_shape:'block',pending_wrap:false};
 const proof=wrapped?'wrap_copy_ends':'hard_copy_ends';
 const initial=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols:4,rows,[proof]:[[0,3]]}),owner);
 const next=acceptChannelFrame(initial,JSON.stringify({kind:'delta',stamp:{...stamp,revision:'2'},base_revision:'1',
  rows:[],[proof]:[[0,2]]}),owner);
 assert.equal(next.rows,initial.rows,'only the copy proof changed');
 const h=harness({left:0,top:0,width:40,height:40});h.selection.present(initial);
 h.event('pointerdown',point(0,0));h.event('pointerup',point(1,1));
 const text=wrapped?'AB CD':'AB \nCD';
 assert.equal(h.selection.snapshot().text,text);
 h.selection.present(next);
 assert.deepEqual(h.overlay.rectangles,[]);
 assert.equal(h.selection.snapshot().text,text,'the original frozen copy remains available');
});

test('indexed fallback copy still clips short middle rows and preserves hard line boundaries',()=>{
 const h=harness();
 h.selection.present(frame(1,{row_wrapped:[false,false,false],rows:[cells('ABCD'),cells('EF'),cells('GHIJ')]}));
 h.event('pointerdown',point(0,0));h.event('pointerup',point(2,3));
 assert.equal(h.selection.snapshot().text,'ABCD\nEF\nGHIJ');
});

test('certified resize padding is omitted only while copying a joined wrapped row',()=>{
 const make=()=>frame(1,{cols:6,rows:[cells('AB    '),cells('CDEF  '),cells('GHIJ  ')],row_wrapped:[true,false,false],wrap_copy_ends:[3]});
 const h=harness({left:0,top:0,width:60,height:60});h.selection.present(make());
 h.event('pointerdown',point(0,0));h.event('pointermove',point(1,1));h.event('pointerup',point(1,1));
 assert.equal(h.selection.snapshot().text,'AB CD','one genuine space survives and three allocated blanks do not');
 const physical=harness({left:0,top:0,width:60,height:60});physical.selection.present(make());
 physical.event('pointerdown',point(0,3));physical.event('pointermove',point(0,5));physical.event('pointerup',point(0,5));
 assert.equal(physical.selection.snapshot().text,'   ','single physical-row selection preserves selected blank cells');
 assert.equal(physical.overlay.rectangles[0].style.width,'36px','copy metadata never changes selection geometry');
});

test('joined selection omits the certified wide-glyph gap and keeps preceding spaces',()=>{
 const h=harness({left:0,top:0,width:60,height:60});
 h.selection.present(frame(1,{cols:6,rows:[cells('AB    '),cells('CDEF  '),cells('GHIJ  ')],
  row_wrapped:[true,false,false],wrap_margins:['synthetic_gap']}));
 h.event('pointerdown',point(0,0));h.event('pointermove',point(1,1));h.event('pointerup',point(1,1));
 assert.equal(h.selection.snapshot().text,'AB   CD');
});

test('hard copy end preserves written spaces and clips only intermediate rows', () => {
 const h = harness({left:0,top:0,width:80,height:60});
 h.selection.present(frame(1,{cols:8,rows:[cells('ABC     '),cells('DE      '),cells('Z       ')],
   row_wrapped:[false,false,false],hard_copy_ends:[5,2,1]}));
 h.event('pointerdown',point(0,0));
 h.event('pointermove',point(1,2));
 h.event('pointerup',point(1,2));
 assert.equal(h.selection.snapshot().text,'ABC  \nDE ');
 h.event('pointerdown',point(0,4));
 h.event('pointermove',point(0,7));
 h.event('pointerup',point(0,7));
 assert.equal(h.selection.snapshot().text,'    ');
});

test('alt rectangle copies wide cells per row from the frozen selection', () => {
 const h = harness();
 const wide = {text:'界',width:2}, tail = {text:' ',width:0};
 h.selection.present(frame(1,{rows:[[{text:'A',width:1},wide,tail,{text:'B',width:1}],
   [{text:'D',width:1},{text:'E',width:1},wide,tail],cells('GHIJ')]}));
 for (const [start,end] of [[point(0,2),point(1,3)],[point(1,3),point(0,2)]]) {
  assert.equal(h.event('pointerdown',{...start,altKey:true}),true);
  assert.deepEqual(h.focus(),{preventScroll:true});
  h.event('pointermove',{...end,altKey:true});
  assert.deepEqual(h.overlay.rectangles.map(item=>item.style.width),['36px','24px']);
  h.event('pointerup',{...end,altKey:true});
  assert.deepEqual(h.selection.snapshot(),{text:'界B\n界',revision:1});
  assert.equal(h.selection.evidenceRange(),null);
 }
});

test('double-click selects a full token across wraps, then drag extends by whole words in either direction',()=>{
  const h=harness({left:0,top:0,width:120,height:60});
  const data=frame(1,{cols:12,rows:[cells('one (src/ma '),cells('in.rs:42),  '),cells('last test   ')],
    row_wrapped:[true,false,false],wrap_copy_ends:[11]});
  h.selection.present(data,7);
  const click=(row,col,timeStamp)=>{
    h.event('pointerdown',point(row,col,{timeStamp}));
    h.event('pointerup',point(row,col,{timeStamp:timeStamp+20}));
  };
  click(1,2,100);
  assert.equal(h.selection.snapshot(),null);
  click(1,2,250);
  assert.equal(h.selection.snapshot().text,'src/main.rs:42');
  assert.deepEqual(h.selection.evidenceRange(),{revision:'1',anchor:5,active:19});
  click(0,7,500);
  h.event('pointerdown',point(0,7,{timeStamp:650}));
  h.event('pointermove',point(2,1));
  assert.equal(h.overlay.rectangles.at(-1).style.width,'48px');
  h.event('pointerup',point(0,1));
  assert.equal(h.selection.snapshot().text,'one (src/main.rs:42');
  click(0,7,900);
  click(0,7,1500);
  assert.equal(h.selection.snapshot(),null);
  h.selection.present(data,8);
  click(0,7,1580);
  assert.equal(h.selection.snapshot(),null);
});

test('wide continuations select complete words and double clicks respect mouse ownership and rectangles',()=>{
  const h=harness();
  h.selection.present(frame(1,{row_wrapped:[false,false,false]}),3);
  const press=extra=>{
    h.event('pointerdown',point(0,2,{detail:2,...extra}));
    h.event('pointerup',point(0,2,extra));
  };
  press({defaultPrevented:true});
  assert.equal(h.selection.snapshot(),null);
  press({ctrlKey:true});
  assert.equal(h.selection.snapshot(),null);
  press({altKey:true});
  assert.equal(h.selection.snapshot(),null);
  press({});
  assert.equal(h.selection.snapshot().text,'A界B');
  assert.equal(h.overlay.rectangles[0].style.width,'48px');
});

test('word dragging projects a frozen soft-wrapped line once, including wide cells and gaps',()=>{
  const cols=12,count=64,layout={left:0,top:0,width:cols*10,height:count*20};
  const h=harness(layout);
  const log=revision=>frame(revision,{cols,row_wrapped:null,wrap_copy_ends:Array(count).fill(11),
    rows:Array.from({length:count},(_,row)=>new DenseChannelRow([
      {text:'界',width:2},{text:' ',width:0},...cells(' abc '),{text:'e\u0301',width:1},
      ...cells(revision===1?' xy ':' zz '),
    ],{wrapped:row+1<count}))});
  h.selection.present(log(1),1);
  const original=DenseChannelRow.prototype.cell;
  let reads=0;
  DenseChannelRow.prototype.cell=function(col){reads++;return original.call(this,col);};
  try{
    h.event('pointerdown',point(0,4,{detail:2}));
    h.selection.present(log(2),1);
    for(let row=1;row<count;row++)h.event('pointermove',point(row,4));
    h.event('pointermove',point(20,11)); // Certified padding has no word.
    assert.equal(h.overlay.rectangles.at(-1).style.top,'1512px');
    h.event('pointermove',point(9,1));
    assert.ok(reads<cols*count+count*4,'a drag should reuse the frozen line, read '+reads+' cells');
  }finally{DenseChannelRow.prototype.cell=original;}
  h.event('pointerup',point(9,1));
  assert.deepEqual(h.selection.snapshot(),{revision:1,text:'abc e\u0301 xy界'+ ' abc e\u0301 xy界'.repeat(8)});
  assert.equal(h.selection.visibleFrame().revision,2);
  assert.equal(h.selection.evidenceRange(),null,'the queued refresh changed selected text');
  h.event('pointerdown',point(9,1,{detail:2}));
  h.event('pointerup',point(9,1));
  assert.equal(h.selection.snapshot().text,'zz界','a new gesture projects the latest frame');
});

test('an icon adjoining a wrapped CJK path remains outside the word on ordinary and dense rows',()=>{
  const wide=text=>[{text,width:2},{text:' ',width:0}];
  for(const dense of [false,true])for(const icon of ['⚙️','ℹ️']){
    const h=harness();
    const rows=[[...wide(icon),...wide('配')],[...wide('置'),...cells('.r')],cells('s   ')];
    h.selection.present(frame(1,{row_wrapped:[true,true,false],
      rows:dense?rows.map((row,i)=>new DenseChannelRow(row,{wrapped:i<2})):rows}),1);
    h.event('pointerdown',point(1,1,{detail:2}));
    h.event('pointerup',point(1,1));
    assert.equal(h.selection.snapshot().text,'配置.rs');
    assert.deepEqual(h.selection.evidenceRange(),{revision:'1',anchor:2,active:8});
    h.event('pointerdown',point(0,1,{detail:2}));
    h.event('pointerup',point(0,1));
    assert.equal(h.selection.snapshot().text,icon);
  }
});

test('concealed wide and combining clusters take only their painted columns across packed and dense soft wraps',()=>{
 const owner={session:'selection',epoch:1};
 const cell=(text,width=1,style=0)=>({text,width,style,background:'#ffdf00',foreground:'#111111'});
 const logical=[
  {wrapped:true,cells:[cell('A'),cell('界',2,4),cell(' ',0),cell('e\u0301',1,4)]},
  {wrapped:false,cells:[cell('中',2),cell(' ',0),cell('b'),cell('x',1,4)]},
 ];
 for(const version of [8,9]){
  const stamp={version,session:owner.session,epoch:'1',resource_generation:'1',revision:'1',layout:'1',
   screen:'primary',cursor_row:1,cursor_col:0,cursor_visible:false,cursor_shape:'block',pending_wrap:false};
  const rows=logical.map(row=>version===8?packedRow(row):{wrapped:row.wrapped,columns:4,
   text:row.cells.map(cell=>cell.text).join(''),cell_bytes:Buffer.from(row.cells.flatMap(cell=>[
    17,17,17,255,223,0,cell.style,cell.width,cell.text.length])).toString('base64')});
  const current=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols:4,rows}),owner);
  const h=harness({left:0,top:0,width:40,height:40});
  h.selection.present(current);
  for(const altKey of [false,true]){
   h.event('pointerdown',point(1,3,{altKey}));
   h.event('pointerup',point(0,0,{altKey}));
   assert.equal(h.selection.snapshot().text,altKey?'A   \n中b ':'A   中b ');
  }
  assert.equal(rectangleText(current.rows,4,{top:0,bottom:1,left:0,right:4}),'A界e\u0301\n中bx',
   'the archive verification path still receives exact original clusters');
 }
});
