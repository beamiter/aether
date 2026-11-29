import test from 'node:test';
import assert from 'node:assert/strict';
import {installInlineHistory} from '../web/inline-history.js';
import {CHANNEL_RENDITION_VERSION} from '../web/frames-v4.js';
import {packedRow} from './fixtures/packed-channel.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
const cell = text => ({text, width: 1, style: 0, foreground: '#ffffff', background: '#000000'});

test('inline paging and wheel share a retained viewport and return to the live frame', async () => {
  const owner = {session: 'terminal', epoch: 1, generation: 1};
  const frame = {session: owner.session, epoch: 1, layout: '1', cols: 1, rows: ['x', 'y', 'z'].map(ch => [cell(ch)])};
  const viewport = {clientHeight: 72, addEventListener(_, listener) { this.wheel = listener; }};
  let painted = [];
  const context = {
    setTransform() {}, clearRect() { painted = []; }, save() {}, restore() {},
    beginPath() {}, rect() {}, clip() {}, fillRect() {},
    fillText(ch) { painted.push(ch); },
  };
  const canvas = {style: {}, addEventListener() {}, getContext: () => context};
  const requests = [];
  const history = 'ABCDEFGHIJ';
  const reader = installInlineHistory({
    canvas, viewport, getOwner: () => owner, getFrame: () => frame, focus() {},
    async fetchHistory(attachment, request) {
      assert.equal(attachment, owner);
      assert.equal(request.compactOffsets, true);
      requests.push(request);
      const size = 4;
      const start = request.anchor
        ? Math.min(history.length - size, Math.max(0, Number(request.anchor.row) - 1 + request.shift))
        : history.length - size;
      const characters = [...history.slice(start, start + size)];
      return JSON.stringify({
        owner, version: CHANNEL_RENDITION_VERSION, revision: '1', cols: 1, total_rows: history.length,
        offset: history.length - (start + size), text: characters.join('\n'),
        rows: characters.map((ch, index) => ({
          source: {row: String(start + index + 1), column: 0},
          text_offset_runs: [[1,1]],
          paint: packedRow({cells: [cell(ch)], wrapped: false}),
        })),
      });
    },
  });
  assert.equal(reader.page({key: 'PageUp'}), false);
  reader.update(owner, true, '1');
  assert.equal(reader.page({key: 'PageUp'}), true);
  await settle();
  assert.deepEqual(painted, ['I', 'J', 'x']);

  const wheel = {deltaX: 0, deltaY: -1, deltaMode: 1, preventDefault() { this.defaultPrevented = true; }};
  viewport.wheel(wheel);
  await settle();
  assert.equal(wheel.defaultPrevented, true);
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1].anchor, {row: '7', column: 0});
  assert.deepEqual(painted, ['F', 'G', 'H']);

  for (let i = 0; i < 3; i++) {
    assert.equal(reader.page({key: 'PageDown'}), true);
    await settle();
  }
  assert.equal(canvas.hidden, true);
  reader.update(owner, false, '1');
  assert.equal(reader.page({key: 'PageUp'}), false);
});


test('inline same-page wheel copies frozen rows and falls back for page, scale and retention changes',async()=>{
 const descriptor=Object.getOwnPropertyDescriptor(globalThis,'devicePixelRatio');
 Object.defineProperty(globalThis,'devicePixelRatio',{configurable:true,writable:true,value:1});
 try{
  const owner={session:'inline-copy',epoch:1,generation:1};
  let frame={session:owner.session,epoch:1,layout:'1',cols:4,
   rows:Array.from({length:5},()=>['x',' ',' ',' '].map(cell))};
  const viewport={clientHeight:120,addEventListener(_,listener){this.wheel=listener;}};
  const copies=[],glyphs=[];
  const context={setTransform(){},clearRect(){glyphs.length=0;},save(){},restore(){},
   beginPath(){},rect(){},clip(){},fillRect(){},fillText(text){glyphs.push(text);},
   drawImage(...args){copies.push(args);}};
  const canvas={style:{},addEventListener(){},getContext:()=>context};
  let requests=0;
  const reader=installInlineHistory({canvas,viewport,getOwner:()=>owner,getFrame:()=>frame,focus(){},
   async fetchHistory(_,request){
    requests++;
    const size=12,start=request.anchor?Math.min(28,Math.max(0,Number(request.anchor.row)-1+request.shift)):28;
    let text='';
    const rows=Array.from({length:size},(_,index)=>{
     const label=String.fromCharCode(65+(start+index)%26);
     text+=label+'界e\u0301'+(index+1<size?'\n':'');
     return {source:{row:String(start+index+1),column:0},text_offset_runs:[[1,1],[1,1],[1,0],[1,2]],
      paint:packedRow({wrapped:false,cells:[cell(label),{...cell('界'),width:2},
       {...cell(' '),width:0},cell('e\u0301')]})};
    });
    return JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'1',cols:4,
     total_rows:40,offset:40-start-size,text,rows});
   }});
  const wheel=async rows=>{
   copies.length=glyphs.length=0;
   viewport.wheel({deltaX:0,deltaY:rows*24,deltaMode:0,preventDefault(){}});
   await settle();
  };
  reader.update(owner,true,'1');reader.page({key:'PageUp'});await settle();
  assert.equal(requests,1);
  await wheel(-1);
  assert.equal(copies.length,1);assert.deepEqual(glyphs,['J'],'unchanged wide and combining glyphs need no repaint');
  assert.deepEqual(copies[0].slice(1),[0,0,48,96,0,24,48,96]);
  await wheel(1);
  assert.equal(copies.length,1);assert.deepEqual(glyphs,['x'],'the revealed frozen live row repaints');
  await wheel(0);assert.equal(copies.length,0);assert.equal(glyphs.length,0);
  globalThis.devicePixelRatio=1.25;
  await wheel(-1);assert.equal(copies.length,0,'fractional backing uses normal paint');
  globalThis.devicePixelRatio=1;
  await wheel(-1);assert.equal(copies.length,0,'a scale change repaints before later reuse');
  await wheel(-20);assert.equal(requests,2);assert.equal(copies.length,0,'new page identity cannot copy');
  await wheel(3);assert.equal(copies.length,1,'overlapping shifts within the admitted page reuse rows');
  copies.length=0;
  reader.update(owner,true,'2');assert.equal(reader.active(),false);
  reader.page({key:'PageUp'});await settle();
  assert.equal(requests,3);assert.equal(copies.length,0,'retention reset adds no row copy');
  frame={...frame,layout:'2'};reader.update(owner,true,'2');assert.equal(reader.active(),false);
 }finally{
  if(descriptor)Object.defineProperty(globalThis,'devicePixelRatio',descriptor);
  else delete globalThis.devicePixelRatio;
 }
});
