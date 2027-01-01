import test from 'node:test';
import assert from 'node:assert/strict';
import {installInlineHistory} from '../web/inline-history.js';
import {CHANNEL_RENDITION_VERSION, historySourceIndex} from '../web/frames-v4.js';
import {MAX_LOCAL_SHELLS} from '../web/local-layout.js';
import {packedRow} from './fixtures/packed-channel.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
const cell = text => ({text, width: 1, style: 0, foreground: '#ffffff', background: '#000000'});

test('typing leaves idle history untouched and cancels a page before first paint', async () => {
  const owner = {session:'typing',epoch:1,generation:1};
  const frame = {...owner,layout:'1',cols:1,rows:[[cell('x')]]};
  let writes = 0, resolvePage;
  const tracked = target => new Proxy(target, {
    set(object,key,value) { writes++; return Reflect.set(object,key,value); },
  });
  const canvas = tracked({hidden:true,style:tracked({}),addEventListener(){}});
  const overlay = {style:tracked({})};
  const reader = installInlineHistory({
    canvas, overlay, viewport:{clientHeight:24,addEventListener(){}},
    getOwner:()=>owner, getFrame:()=>frame,
    fetchHistory:()=>new Promise(resolve=>{resolvePage=resolve;}),
  });
  assert.equal(canvas.style.display,'none');
  reader.update(owner,true,'1');
  const idle = writes;
  for (let i=0; i<512; i++) reader.reset();
  assert.equal(writes,idle);
  assert.equal(reader.page({key:'PageUp'}),true);
  assert.ok(reader.active() && canvas.hidden);
  reader.reset();
  assert.equal(reader.active(),false);
  const retired = writes;
  resolvePage(null);
  await settle();
  reader.reset();
  assert.equal(writes,retired);
});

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
  reader.update(owner,true,'19');assert.equal(reader.active(),false);
  reader.page({key:'PageUp'});await settle();
  assert.equal(requests,3);assert.equal(copies.length,0,'retention reset adds no row copy');
  frame={...frame,layout:'2'};reader.update(owner,true,'19');assert.equal(reader.active(),false);
 }finally{
  if(descriptor)Object.defineProperty(globalThis,'devicePixelRatio',descriptor);
  else delete globalThis.devicePixelRatio;
 }
});

test('inline history stays open during unrelated eviction and continues across pages',async()=>{
 const owner={session:'retained',epoch:1,generation:1};
 const frame={session:owner.session,epoch:1,layout:'1',cols:1,rows:['x','y','z'].map(text=>[cell(text)])};
 const viewport={clientHeight:72,addEventListener(){}};
 let painted=[];
 const context={setTransform(){},clearRect(){painted=[];},save(){},restore(){},beginPath(){},rect(){},clip(){},fillRect(){},
  fillText(text){painted.push(text);}};
 const canvas={style:{},addEventListener(){},getContext:()=>context,
  getBoundingClientRect:()=>({left:0,top:0,width:12,height:72})};
 let firstRetained=1,lastRetained=20,pendingReply;
 const requests=[];
 const reader=installInlineHistory({canvas,viewport,getOwner:()=>owner,getFrame:()=>frame,focus(){},
  async fetchHistory(_,request){
   requests.push(request);
   const size=6,lastPage=lastRetained-size+1;
   const start=request.anchor?Math.max(firstRetained,Math.min(lastPage,Number(request.anchor.row)+request.shift)):lastPage;
   const ids=Array.from({length:size},(_,index)=>start+index);
   const glyph=id=>String.fromCharCode(64+id);
   if(pendingReply)await pendingReply;
   return JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:String(lastRetained),cols:1,
    offset:lastPage-start,total_rows:lastRetained-firstRetained+1,
    text:ids.map((id,index)=>glyph(id)+(id===13||index===size-1?'':'\n')).join(''),
    rows:ids.map(id=>({source:{row:String(id),column:0},text_offset_runs:[[1,1]],
     paint:packedRow({cells:[cell(glyph(id))],wrapped:id===13})}))});
  }});
 async function up(){assert.equal(reader.page({key:'PageUp'}),true);await settle();}
 reader.update(owner,true,'1');await up();
 assert.deepEqual(painted,['S','T','x']);

 firstRetained=8;lastRetained=27;
 reader.update(owner,true,'8');
 assert.equal(canvas.hidden,false);
 assert.deepEqual(painted,['S','T','x']);
 await up();assert.deepEqual(painted,['Q','R','S']);
 await up();assert.deepEqual(painted,['O','P','Q']);
 assert.equal(requests.length,1,'paging within the retained cache need not fetch again');
 await up();
 assert.deepEqual(requests[1].anchor,{row:'15',column:0});
 assert.equal(requests[1].shift,-2);
 assert.deepEqual(painted,['M','N','O'],'shifted archive indices still show the immediately preceding logical rows');

 assert.equal(reader.page({key:'PageDown'}),true);await settle();
 assert.deepEqual(painted,['O','P','Q']);
 assert.ok(reader.previewPoint({clientX:1,clientY:1}));
 reader.update(owner,true,'14');
 assert.equal(canvas.hidden,false,'eviction of the cached first row keeps the later visible source');
 assert.ok(reader.previewPoint({clientX:1,clientY:1}),'an independent line can still resolve a file reference');
 await up();assert.deepEqual(painted,['N','O','P'],'paging clamps to the first surviving row in the cache');
 assert.equal(reader.previewPoint({clientX:1,clientY:1}),null,'file references cannot use an expired wrapped prefix');
 assert.ok(reader.previewPoint({clientX:1,clientY:25}),'the next unwrapped line remains eligible');
 reader.update(owner,true,'15');
 assert.equal(canvas.hidden,true,'expiry of the displayed source retires the viewport');

 firstRetained=15;
 await up();await up();await up();
 assert.deepEqual(painted,['V','W','X']);
 let finishReply;
 pendingReply=new Promise(resolve=>{finishReply=resolve;});
 const count=requests.length;
 assert.equal(reader.page({key:'PageUp'}),true);
 assert.equal(requests.length,count+1,'cross-page request is in flight');
 reader.update(owner,true,'23');
 assert.equal(canvas.hidden,true);
 finishReply();await settle();
 assert.equal(canvas.hidden,true,'a stale receipt cannot reopen the expired reader even if part of its page remains retained');
});

function tabReader() {
  const first = {session:'first',epoch:1,generation:2};
  let owner, frame, waiting, archive='ABCDEFGHIJ';
  const requests=[];
  const viewport={clientHeight:72,addEventListener(_,fn){this.wheel=fn;}};
  const context={setTransform(){},clearRect(){},save(){},restore(){},beginPath(){},rect(){},clip(){},
    fillRect(){},fillText(){},drawImage(){}};
  const canvas={style:{},addEventListener(){},getContext:()=>context};
  const reader=installInlineHistory({canvas,viewport,getOwner:()=>owner,getFrame:()=>frame,
    async fetchHistory(attachment,request) {
      requests.push({attachment,...request});
      const size=6, latest=archive.length-size;
      const start=request.anchor?Math.max(0,Math.min(latest,Number(request.anchor.row)-1+request.shift)):latest;
      const characters=[...archive.slice(start,start+size)];
      const result=JSON.stringify({
        owner:attachment,version:CHANNEL_RENDITION_VERSION,revision:'1',cols:1,total_rows:archive.length,
        offset:latest-start,text:characters.join('\n'),rows:characters.map((text,index)=>({
          source:{row:String(start+index+1),column:0},text_offset_runs:[[1,1]],
          paint:packedRow({cells:[cell(text)],wrapped:false}),
        })),
      });
      if (waiting) await waiting;
      return result;
    },
  });
  function attach(next) {
    owner=next;
    frame={session:owner.session,epoch:owner.epoch,layout:'1',cols:1,rows:['x','y','z'].map(text=>[cell(text)])};
  }
  function update(scope='agy:1',oldest='1') {reader.update(owner,!!scope,oldest,scope);}
  attach(first);
  update();
  return {
    first,canvas,reader,requests,attach,update,
    text:()=>reader.visibleFrame()?.rows.map(row=>row[0].text).join(''),
    park(){reader.park();reader.update(null,false);},
    resize(layout){frame={...frame,layout};update();},
    append(text){archive+=text;},
    wheel(deltaY){viewport.wheel({deltaX:0,deltaY,deltaMode:0,preventDefault(){}});},
    async up(){assert.equal(reader.page({key:'PageUp'}),true);await settle();},
    pause(){
      let release;
      waiting=new Promise(resolve=>{release=resolve;});
      return ()=>{waiting=null;release();};
    },
  };
}

test('a rewrapped source maps to its containing row without rounding wide archive counters',()=>{
  const row='9007199254740993';
  const sources=[{row:'9007199254740992',column:8},{row,column:0},{row,column:7},
    {row:'9007199254740994',column:0}];
  assert.equal(historySourceIndex(sources,{row,column:6}),1);
  assert.equal(historySourceIndex(sources,{row,column:7}),2);
  assert.equal(historySourceIndex(sources,{row:'9007199254740992',column:12}),0);
  assert.equal(historySourceIndex(sources,{row:'9007199254740992',column:0}),-1);
});

test('local inline tabs independently restore source rows and fractional movement after more output',async()=>{
  const h=tabReader();
  await h.up();
  h.wheel(-6);h.wheel(-3);
  assert.equal(h.text(),'HIJx');
  assert.equal(h.canvas.style.transform,'translateY(-15px)');
  h.park();
  assert.equal(h.canvas.hidden,true);
  const second={session:'second',epoch:2,generation:1};
  h.attach(second);h.update('codex:5');await h.up();await h.up();
  assert.equal(h.text(),'GHI');
  h.park();
  h.append('KLMNOPQRST');
  h.attach({...h.first,generation:3});h.update();await settle();
  assert.deepEqual(h.requests.at(-1).anchor,{row:'8',column:0});
  assert.equal(h.requests.at(-1).attachment.generation,3);
  assert.equal(h.text(),'HIJK');
  assert.equal(h.canvas.style.transform,'translateY(-15px)');
  h.park();
  h.attach({...second,generation:2});h.update('codex:5');await settle();
  assert.deepEqual(h.requests.at(-1).anchor,{row:'7',column:0});
  assert.equal(h.text(),'GHI');
  h.reader.reset();
  h.park();
  h.attach({...second,generation:3});h.update('codex:5');await settle();
  assert.equal(h.text(),undefined,'typing retires the saved view');
});

test('closing a local shell, a new command, expiration and early input retire the parked position',async()=>{
  for (const reason of ['close','epoch','generation','agent','command','exit','expired','cleared','early-input']) {
    const h=tabReader();
    await h.up();h.park();
    const next={...h.first,generation:3};
    if(reason==='close')h.reader.forget(h.first);
    if(reason==='epoch')next.epoch++;
    if(reason==='generation')next.generation=1;
    h.attach(next);
    if(reason==='early-input')h.reader.reset();
    h.update(reason==='agent'?'codex:1':reason==='command'?'agy:2':reason==='exit'?null:'agy:1',
      reason==='expired'?'10':reason==='cleared'?null:'1');
    await settle();
    assert.equal(h.requests.length,1,reason);
    assert.equal(h.reader.active(),false,reason);
    h.update();await settle();
    assert.equal(h.requests.length,1,'no resurrection after '+reason);
  }
});

test('inactive inline locations are bounded by the local shell limit',async()=>{
  const h=tabReader();
  await h.up();h.park();
  for(let i=0;i<MAX_LOCAL_SHELLS;i++){
    h.attach({session:'other'+i,epoch:i+2,generation:1});
    h.update();await h.up();h.park();
  }
  h.attach({...h.first,generation:3});h.update();await settle();
  assert.equal(h.reader.active(),false);
  h.attach({session:'other0',epoch:2,generation:2});h.update();await settle();
  assert.equal(h.text(),'IJx');
});

test('reflow coalesces intermediate layouts and applies paging relative to the old source',async()=>{
  const h=tabReader();
  await h.up();await h.up();
  assert.equal(h.text(),'GHI');
  const release=h.pause();
  h.resize('2');h.resize('3');h.resize('4');
  assert.equal(h.requests.length,2,'only one projection in flight');
  assert.equal(h.canvas.hidden,true);
  await h.up();
  release();await settle();
  assert.equal(h.requests.length,3);
  assert.equal(h.reader.visibleFrame().layout,'4');
  assert.equal(h.text(),'EFG');
});

test('late inline restore replies cannot paint over a live key, eviction, replacement or a hidden tab',async()=>{
  for(const reason of ['input','expired','replaced','hidden']){
    const h=tabReader();
    await h.up();h.park();
    const release=h.pause();
    h.attach({...h.first,generation:3});h.update();
    assert.equal(h.requests.length,2);
    if(reason==='input')h.reader.reset();
    if(reason==='expired')h.update('agy:1','10');
    if(reason==='replaced')h.update('codex:1');
    if(reason==='hidden')h.park();
    release();await settle();
    assert.equal(h.canvas.hidden,true,reason);
    assert.equal(h.reader.active(),false,reason);
    if(reason==='hidden'){
      h.attach({...h.first,generation:4});h.update();await settle();
      assert.equal(h.text(),'IJx','switching again during a request keeps the original location');
    }
  }
});

async function selectionReader(getWindowBackend,scope=null,{concealed='',fetchPage}={}) {
  const owner = {session:'reader', epoch:1, generation:2};
  const values = [
    ['older', false], ['note', false], ['src/ ', true], ['界.rs', false], ['a b', false],
  ];
  const cells = value => [...value].flatMap(ch => ch === '界'
    ? [{...cell(ch),width:2},{...cell(' '),width:0}] : [cell(ch)]);
  let frame = {session:owner.session,epoch:owner.epoch,layout:'1',screen:'primary',revision:'33',cols:5,
    rows:['stu  ','vwxyz','12345','67890'].map(cells),
    row_wrapped:[true,false,true,false],wrap_copy_ends:[3,null,1,null],hard_copy_ends:[null,4,null,5]};
  const viewport = {clientHeight:96, addEventListener(_,fn){this.wheel=fn;}};
  const ctx = {setTransform(){},clearRect(){},save(){},restore(){},beginPath(){},rect(){},clip(){},
    fillRect(){},fillText(){},drawImage(){}};
  const handlers = new Map();
  let captured, available=false, focused=0, cleared=0;
  const surface = {style:{overflow:'auto'},insertBefore(node,before){
    assert.equal(before,canvas);
    this.notice=node;
    node.remove=()=>{delete this.notice;};
  }};
  const canvas = {parentElement:surface, style:{},getContext:()=>ctx, getBoundingClientRect:()=>({left:17,top:9 + (Number.parseFloat(canvas.style.transform?.slice(11)) || 0),width:60,height:Number.parseFloat(canvas.style.height) || 96}),
    addEventListener(name,fn){handlers.set(name,[...(handlers.get(name)??[]),fn]);},
    setPointerCapture(id){captured=id;}, hasPointerCapture(id){return id===captured;},
    releasePointerCapture(){captured=undefined;}};
  const overlay = {style:{},replaceChildren(...spans){this.spans=spans;}};
  const document = {hidden:false,events:{},createElement:()=>({style:{},setAttribute(key,value){this[key]=value;},
      addEventListener(key,listener){this[key]=listener;}}),
    addEventListener(name,fn){this.events[name]=fn;}};
  const reader = installInlineHistory({canvas,viewport,overlay,
    document,getWindowBackend,getOwner:()=>owner,getFrame:()=>frame,
    focus(){focused++;},onSelection(value){available=value;},clearLiveSelection(){cleared++;},
    async fetchHistory(attachment,request){
      if(fetchPage)return fetchPage(attachment,request);
      const rows = values.map(([value,wrapped],index) => ({
        source:{row:String(index+1),column:0},
        text_offset_runs:cells(value).map(c=>[1,c.text===' '&&wrapped?0:c.width?c.text.length:0]),
        paint:packedRow({wrapped,cells:cells(value).map(cell=>
          concealed.includes(cell.text)?{...cell,style:4}:cell)}),
      }));
      return JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'32',cols:5,
        total_rows:rows.length,offset:0,text:'older\nnote\nsrc/界.rs\na b',rows});
    },
  });
  const mouse = (name,row,col,attrs={})=>{
    const event={isPrimary:true,button:0,pointerType:'mouse',pointerId:37,
      clientX:17+12*col+6,clientY:9+24*row+12,preventDefault(){this.defaultPrevented=true;},...attrs};
    for(const handler of handlers.get(name)??[])handler(event);
    return event;
  };
  const drag=(a,b,attrs)=>{
    mouse('pointerdown',...a,attrs);
    mouse('pointermove',...b,attrs);
    mouse('pointerup',...b,attrs);
  };
  reader.update(owner,true,'1',scope);
  assert.equal(reader.page({key:'PageUp'}),true);
  await settle();
  assert.equal(canvas.hidden,false);
  return {reader,mouse,drag,overlay,owner,viewport,canvas,document,
    change(value){frame={...frame,...value};}, state:()=>({captured,available,focused,cleared})};
}

test('the first archive page joins only the matching live revision when output races the read',async()=>{
  const row=n=>[cell(String(n)),{...cell('界'),width:2,hyperlink_id:22},{...cell(' '),width:0},cell('!'),cell(' ')];
  const live=(revision,first,images={})=>({revision,images,rows:[0,1,2,3].map(i=>row(first+i)),
    row_wrapped:[],wrap_copy_ends:[],hard_copy_ends:[4,4,4,4]});
  const before='9007199254740992',after='9007199254740993';
  let revision=before,waiting;
  const h=await selectionReader(undefined,null,{async fetchPage(owner){
    const ids=revision===before?[1,2,3]:[1,2,3,4];
    const page=JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision,cols:5,
      total_rows:ids.length,offset:0,text:ids.map(id=>id+'界!').join('\n'),
      hyperlinks:[{id:22,target:'https://example.test/path'}],
      rows:ids.map(id=>({source:{row:String(id),column:0},text_offset_runs:[[2,1],[1,0],[1,1],[1,0]],
        paint:packedRow({wrapped:false,cells:row(id)})}))});
    if(waiting)await waiting;
    return page;
  }});
  for(const timing of ['captured','late','superseded','image','cancel']){
    revision=timing==='captured'?before:after;
    h.reader.reset();
    h.change(live(before,4));
    let release;
    waiting=new Promise(resolve=>{release=resolve;});
    h.reader.page({key:'PageUp'});
    h.change(live(after,5,timing==='image'?{transient:{}}:{}));
    h.reader.update(h.owner,true,'1');
    if(timing==='superseded'||timing==='image'){
      h.change(live('9007199254740994',6));
      h.reader.update(h.owner,true,'1');
    }
    if(timing==='cancel')h.reader.reset();
    release();await settle();
    if(timing==='cancel'){
      assert.equal(h.reader.visibleFrame(),undefined);
      continue;
    }
    if(timing==='image'){
      assert.equal(h.reader.visibleFrame().images.transient,undefined);
      continue;
    }
    h.drag([0,0],[3,3]);
    const text=revision===before?'1界!\n2界!\n3界!\n4界!':'2界!\n3界!\n4界!\n5界!';
    assert.equal(h.reader.selectionText(),text);
    h.change(live('9007199254740995',6));
    h.reader.update(h.owner,true,'1');
    assert.equal(h.reader.selectionText(),text);
  }
});

test('a skipped frame cannot join a concealed wrapped archive row to an older live row',async()=>{
  const h=await selectionReader(undefined,null,{async fetchPage(owner){
    return JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'32',cols:5,
      total_rows:3,offset:0,text:'one\ntwo\nabc',
      rows:['one','two','abc'].map((text,index)=>({
        source:{row:String(index+1),column:0},text_offset_runs:[[3,1]],
        paint:packedRow({wrapped:index===2,cells:[...text].map(ch=>({...cell(ch),style:ch==='b'?4:0}))}),
      }))});
  }});
  h.reader.reset();
  h.change({revision:'31'});
  const wheel=async rows=>{
    h.viewport.wheel({deltaX:0,deltaY:rows*24,deltaMode:0,preventDefault(){}});
    await settle();
  };
  await wheel(-1);
  const surface=h.canvas.parentElement;
  assert.match(surface.notice.textContent,/overlap after row 1/);
  assert.equal(h.reader.visibleFrame().rows.length,3);
  h.drag([0,0],[1,2]);
  assert.equal(h.reader.selectionText(),'a c\nstu');
  h.change({revision:'34'});
  h.reader.update(h.owner,true,'1');
  assert.equal(h.reader.selectionText(),'a c\nstu');
  h.reader.update(null,false);
  assert.equal(surface.notice,undefined);
  assert.equal(h.reader.snapshot(),null);

  h.reader.update(h.owner,true,'1');
  for(const height of [1,2]){
    h.change({revision:'31',rows:['first','next '].slice(0,height).map(value=>[...value].map(cell))});
    await wheel(-height/2);
    assert.equal(surface.notice,undefined,'a notice must not displace the only live row');
    assert.equal(h.reader.visibleFrame().rows.length,2);
    assert.equal(h.reader.visibleFrame().row_wrapped[0],false);
    h.reader.page({key:'PageDown'});
    assert.equal(h.reader.active(),false);
  }
});

async function pagedSelectionReader(total=256) {
  const labels=Array.from({length:total},(_,i)=>'R'+String(i+1).padStart(4,'0'));
  let size=128,first=0,waiting;
  const requests=[];
  const h=await selectionReader(undefined,null,{async fetchPage(owner,request){
    requests.push(request);
    if(waiting)await waiting;
    const latest=total-size;
    const start=request.anchor?Math.max(first,Math.min(latest,Number(request.anchor.row)-1+request.shift)):latest;
    const lines=labels.slice(start,start+size);
    return JSON.stringify({owner,version:CHANNEL_RENDITION_VERSION,revision:'32',cols:5,
      total_rows:total-first,offset:latest-start,text:lines.join('\n'),
      rows:lines.map((value,index)=>({
        source:{row:String(start+index+1),column:0},text_offset_runs:[[5,1]],
        paint:packedRow({wrapped:false,cells:[...value].map(cell)}),
      }))});
  }});
  return {...h,requests,
    wheel(rows){h.viewport.wheel({deltaX:0,deltaY:rows*24,deltaMode:0,preventDefault(){}});},
    top:()=>h.reader.visibleFrame()?.rows[0].map(c=>c.text).join(''),
    trim(count){first=count;h.reader.update(h.owner,true,String(first+1));},
    shrink(rows=32){size=rows;},
    pause(){
      let release,fail;
      waiting=new Promise((resolve,reject)=>{release=resolve;fail=reject;});
      return error=>{waiting=null;if(error)fail(Error('expired read'));else release();};
    },
  };
}

test('a byte-limited page covers the live grid without selecting unavailable history',async()=>{
  const h=await pagedSelectionReader(),surface=h.canvas.parentElement;
  h.shrink(3);
  h.reader.reset();
  h.reader.page({key:'PageUp'});await settle();
  assert.equal(surface.notice,undefined);
  h.wheel(-0.5);await settle();
  assert.equal(h.top(),'R0253');
  assert.equal(h.reader.visibleFrame().rows.length,3);
  assert.equal(h.canvas.style.clipPath,'inset(12px 0 0px 0)');
  assert.equal(surface.notice.role,'status');
  assert.match(surface.notice.textContent,/partial history/i);
  assert.equal(h.reader.previewPoint({clientX:20,clientY:74}),null);
  h.drag([-0.25,0],[1.75,4]);
  assert.equal(h.reader.selectionText(),'R0253\nR0254\nR0255');
  h.wheel(0.5);await settle();
  assert.equal(surface.notice,undefined);
  assert.equal(h.top(),'R0254');
  assert.equal(h.reader.visibleFrame().rows.length,4);
  h.wheel(-1);await settle();
  assert.ok(surface.notice);
  h.reader.reset();
  assert.equal(surface.notice,undefined);
  assert.equal(surface.style.overflow,'auto');
});

test('an archive at the viewport limit never exposes the live canvas under a fractional scroll',async()=>{
  const h=await pagedSelectionReader();
  h.shrink(4);
  h.reader.reset();
  h.reader.page({key:'PageUp'});await settle();
  h.wheel(-1.5);await settle();
  assert.equal(h.reader.visibleFrame().rows.length,4);
  assert.equal(h.top(),'R0252');
  assert.equal(h.canvas.style.transform,'translateY(0px)');
  assert.equal(h.overlay.style.height,'96px');
  assert.equal(h.canvas.parentElement.notice,undefined);
  h.wheel(1);await settle();
  assert.equal(h.reader.visibleFrame().rows.length,5,'fraction retained for reversal');
  assert.equal(h.canvas.style.transform,'translateY(-12px)');
});

test('small upward wheel steps reuse a page without skipping rows, including a shorter reply',async()=>{
  const h=await pagedSelectionReader();
  h.wheel(-125); // Page Up already moved three rows.
  for(let i=128;i>0;i--){
    h.wheel(-1);await settle();
    assert.equal(h.top(),'R'+String(i).padStart(4,'0'));
  }
  assert.ok(h.requests.length<=5,'avoid one read per row at the upper cache boundary');

  const shorter=await pagedSelectionReader();
  shorter.wheel(-125);
  shorter.shrink();
  shorter.wheel(-1);await settle();
  assert.equal(shorter.top(),'R0128','a smaller projection can require a second, exact read');
  assert.ok(shorter.requests.length<=3);

  const pruned=await pagedSelectionReader(165);
  pruned.wheel(-125);
  const finish=pruned.pause();
  pruned.wheel(-1);
  pruned.trim(5);
  finish();await settle();
  assert.equal(pruned.top(),'R0037','eviction of reserved rows must not move the visible source');
});

test('a delayed inline page cannot interrupt a newer drag, selection or reversal',async()=>{
  for(const intent of ['drag','selected','failure','reverse','next']){
    const h=await pagedSelectionReader();
    h.wheel(-124.75);
    const transform=h.canvas.style.transform;
    const finish=h.pause();
    h.wheel(-1);
    assert.equal(h.top(),'R0129');
    if(intent==='reverse'){
      h.wheel(4);
      assert.equal(h.top(),'R0132','reversal within the painted page is immediate');
    }else{
      h.mouse('pointerdown',0,0);h.mouse('pointermove',0,4);
      if(intent!=='drag')h.mouse('pointerup',0,4);
      if(intent==='next')h.wheel(-3);
    }
    assert.equal(h.requests.length,2,'at most one page read in flight');
    finish(intent==='failure');await settle();
    if(intent==='drag'){
      assert.equal(h.state().captured,37);
      h.mouse('pointerup',0,4);
    }
    assert.equal(h.top(),intent==='reverse'?'R0132':intent==='next'?'R0126':'R0129',intent);
    assert.equal(h.canvas.style.transform,transform,intent);
    assert.equal(h.reader.selectionText(),['reverse','next'].includes(intent)?undefined:'R0129',intent);
  }
});

test('inline reflow keeps the row but drops the previous selection and pointer capture',async()=>{
  const {reader,change,mouse,drag,owner,state}=await selectionReader(undefined,'codex:1');
  drag([0,0],[1,1]);
  assert.equal(reader.selectionText(),'src/界');
  mouse('pointerdown',0,0);mouse('pointermove',1,1);
  assert.equal(state().captured,37);
  change({layout:'2'});
  reader.update(owner,true,'1','codex:1');await settle();
  assert.equal(reader.visibleFrame().layout,'2');
  assert.equal(reader.snapshot(),null);
  assert.equal(state().captured,undefined);
  assert.equal(state().available,false);
  drag([0,0],[1,1]);
  assert.equal(reader.selectionText(),'src/界');
});

test('Codex history selects exact archived text and isolates live updates', async()=>{
  const {reader,overlay,drag,state,owner,change}=await selectionReader();
  drag([0,1],[2,4]);
  assert.equal(reader.snapshot().text,'rc/界.rs\na b');
  assert.equal(state().available,true);
  assert.equal(state().focused,1);
  assert.equal(state().cleared,1);
  assert.equal(overlay.spans.length,3);
  change({revision:'34',rows:['ZZZZZ','YYYYY','XXXXX','WWWWW'].map(s=>[...s].map(cell))});
  reader.update(owner,true,'2');
  assert.equal(reader.snapshot().text,'rc/界.rs\na b');
  drag([2,4],[0,1]);
  assert.equal(reader.selectionText(),'rc/界.rs\na b');
  reader.update(owner,true,'4');
  assert.equal(reader.snapshot(),null);
  assert.equal(state().available,false);
  assert.equal(overlay.spans.length,0);
});

test('Codex history double-click joins a wide wrap and Alt keeps a physical rectangle',async()=>{
  const {reader,mouse,drag,overlay}=await selectionReader();
  for(const timeStamp of [10,100]){
    mouse('pointerdown',1,1,{timeStamp});mouse('pointerup',1,1,{timeStamp});
  }
  assert.equal(reader.selectionText(),'src/界.rs');
  assert.equal(overlay.spans.length,2);
  drag([1,1],[2,2],{altKey:true});
  assert.equal(reader.selectionText(),'界.\n b');
  assert.equal(overlay.spans.length,2);
  reader.clearSelection();
  assert.equal(reader.snapshot(),null);
});

test('Codex history remaps live wrap boundaries and retires drag on page or owner change',async()=>{
  const {reader,mouse,drag,state,viewport,canvas,owner}=await selectionReader();
  viewport.wheel({deltaX:0,deltaY:48,deltaMode:0,preventDefault(){}});
  await settle();
  // After scrolling two rows down only "a b" remains above the frozen grid.
  drag([0,0],[2,1]);
  assert.equal(reader.selectionText(),'a b\nstuvw');
  mouse('pointerdown',0,0);
  mouse('pointermove',2,2);
  assert.equal(state().captured,37);
  reader.page({key:'PageUp'});
  await settle();
  assert.equal(state().captured,undefined);
  mouse('pointerup',2,2);
  assert.equal(reader.snapshot(),null);
  drag([0,0],[0,2]);
  assert.equal(reader.selectionText(),'not');
  reader.update({...owner,generation:3},true,'1');
  assert.equal(canvas.hidden,true);
  assert.equal(reader.snapshot(),null);
  assert.equal(state().available,false);
});


test('inline precision scrolling moves fractional pixels and keeps selection and reference coordinates aligned', async()=>{
  const {reader,viewport,canvas,overlay,mouse,owner,change}=await selectionReader();
  const wheel=async deltaY=>{
    const event={deltaMode:0,deltaX:0,deltaY,preventDefault(){this.defaultPrevented=true;}};
    viewport.wheel(event);await settle();assert.equal(event.defaultPrevented,true);
  };
  await wheel(-0.375);
  assert.equal(reader.visibleFrame().rows.length,5,'one extra row covers the fractional viewport');
  assert.equal(canvas.style.transform,'translateY(-23.625px)');
  assert.equal(overlay.style.transform,canvas.style.transform);
  assert.equal(canvas.style.clipPath,'inset(23.625px 0 0.375px 0)');
  assert.equal(overlay.style.clipPath,canvas.style.clipPath);
  assert.equal(overlay.style.height,'120px');
  // The first full visible row is src/, after the partial preceding note row.
  const point=reader.previewPoint({clientX:23,clientY:21});
  assert.equal(point.row,2);
  mouse('pointerdown',0,0);mouse('pointermove',0,3);mouse('pointerup',0,3);
  assert.equal(reader.selectionText(),'src/');
  const stable=canvas.style.transform;
  change({revision:'34',rows:['new  ','live ','tail ','more '].map(value=>[...value].map(cell))});
  reader.update(owner,true,'1');
  assert.equal(canvas.style.transform,stable,'streaming cannot reclaim the fractional reader');
  await wheel(0.125);
  assert.ok(Math.abs(Number.parseFloat(canvas.style.transform.slice(11)) + 23.75) < 1e-9,'reversal has no accumulated dead zone');
  await wheel(0.25);
  assert.equal(canvas.style.transform,'translateY(0px)');
  assert.equal(reader.visibleFrame().rows.length,4);
});

test('inline discrete wheel animates intermediate pixels and yields to reversal, precision and paging',async()=>{
  const previousRequest=globalThis.requestAnimationFrame, previousCancel=globalThis.cancelAnimationFrame;
  const callbacks=new Map();let id=0,time=0;
  globalThis.requestAnimationFrame=fn=>{callbacks.set(++id,fn);return id;};
  globalThis.cancelAnimationFrame=key=>callbacks.delete(key);
  try{
    const {reader,viewport,canvas}=await selectionReader();
    const wheel=(deltaY,deltaMode)=>viewport.wheel({deltaY,deltaMode,deltaX:0,preventDefault(){}});
    const tick=async()=>{
      const entry=callbacks.entries().next().value;
      assert.ok(entry,'scheduled animation frame');callbacks.delete(entry[0]);
      entry[1](time+=16);await settle();
    };
    wheel(-1,1);
    time=performance.now();
    await settle();
    const first=24+Number.parseFloat(canvas.style.transform.slice(11));
    assert.ok(first>1 && first<3, 'a small initial step is painted before rAF');
    assert.equal(callbacks.size,1);
    const positions=new Set();
    for(let n=0;n<4;n++){await tick();positions.add(canvas.style.transform);}
    assert.ok(positions.size>=4,'wheel paints several fractional positions');
    wheel(1,1);
    assert.equal(callbacks.size,1,'reversal cancels the previous animation');
    await tick();
    wheel(-0.375,0);
    assert.equal(callbacks.size,0,'precision input owns its exact position immediately');
    wheel(-1,1);
    assert.equal(callbacks.size,1);
    reader.page({key:'PageDown'});
    assert.equal(callbacks.size,0,'keyboard navigation retires wheel movement');
    wheel(-1,1);reader.reset();
    assert.equal(callbacks.size,0,'hidden readers have no animation callbacks');
  }finally{
    if(previousRequest===undefined)delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame=previousRequest;
    if(previousCancel===undefined)delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame=previousCancel;
  }
});

test('inline wheel respects reduced motion and retires hidden-document animation',async()=>{
  const previousRequest=globalThis.requestAnimationFrame,previousCancel=globalThis.cancelAnimationFrame,
    previousMatch=globalThis.matchMedia;
  const callbacks=new Map();let id=0,reduced=true;
  globalThis.requestAnimationFrame=fn=>{callbacks.set(++id,fn);return id;};
  globalThis.cancelAnimationFrame=key=>callbacks.delete(key);
  globalThis.matchMedia=()=>({matches:reduced});
  try{
    const {reader,viewport,document}=await selectionReader();
    const wheel=()=>viewport.wheel({deltaMode:1,deltaY:-1,deltaX:0,preventDefault(){}});
    wheel();await settle();
    assert.equal(callbacks.size,0,'reduced motion settles without scheduling frames');
    reduced=false;wheel();
    assert.equal(callbacks.size,0,'an outward wheel at the oldest row stays idle');
    reader.reset();wheel();assert.equal(callbacks.size,1);
    document.hidden=true;document.events.visibilitychange();
    assert.equal(callbacks.size,0,'hidden document retires pending movement');
    document.hidden=false;document.events.visibilitychange();
    assert.equal(callbacks.size,0,'visible document does not replay old movement');
    wheel();assert.equal(callbacks.size,1);
    reader.update(null,false);assert.equal(callbacks.size,0,'hidden owner retires pending movement');
    reader.update({session:'other',epoch:2,generation:5},true);
    assert.equal(callbacks.size,0,'returning panes do not replay old movement');
  }finally{
    for(const [name,value] of [['requestAnimationFrame',previousRequest],['cancelAnimationFrame',previousCancel],['matchMedia',previousMatch]]){
      if(value===undefined)delete globalThis[name];else globalThis[name]=value;
    }
  }
});

test('a wheel after idle starts fetching immediately and a stale frame cannot rewind it',async()=>{
  const previousRequest=globalThis.requestAnimationFrame,previousCancel=globalThis.cancelAnimationFrame;
  const callbacks=new Map();let id=0;
  globalThis.requestAnimationFrame=fn=>{callbacks.set(++id,fn);return id;};
  globalThis.cancelAnimationFrame=key=>callbacks.delete(key);
  try {
    const {reader,viewport,canvas}=await selectionReader();
    reader.reset();
    viewport.wheel({deltaY:-1,deltaMode:1,deltaX:0,preventDefault(){}});
    assert.ok(reader.active(),'reader owns history before the first browser frame');
    await settle();
    const transform=canvas.style.transform;
    assert.ok(24+Number.parseFloat(transform.slice(11))<3);
    function advance(time){
      const [key,fn]=callbacks.entries().next().value;
      callbacks.delete(key);fn(time);
    }
    advance(0);
    assert.equal(canvas.style.transform,transform);
    advance(performance.now()+400);
    assert.equal(callbacks.size,0);
    assert.equal(canvas.style.transform,'translateY(0px)');
    assert.equal(reader.visibleFrame().rows.length,4);
  } finally {
    if(previousRequest===undefined)delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame=previousRequest;
    if(previousCancel===undefined)delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame=previousCancel;
  }
});

test('native Wayland finger deltas preserve distance, including legacy 120 and reversal',async()=>{
  const {reader,viewport,canvas}=await selectionReader(()=> 'wayland');
  reader.reset();
  const oldRequest=globalThis.requestAnimationFrame,oldCancel=globalThis.cancelAnimationFrame;
  const waiting=new Map();
  globalThis.requestAnimationFrame=fn=>{waiting.set(1,fn);return 1;};
  globalThis.cancelAnimationFrame=id=>waiting.delete(id);
  try{
    const finger=async (dy,legacy)=>{
      viewport.wheel({deltaX:0,deltaY:dy,wheelDeltaY:legacy,deltaMode:0,isTrusted:true,preventDefault(){}});
      await settle();
    };
    const shift=()=>24+Number.parseFloat(canvas.style.transform.slice(11));
    await finger(-12,36);
    assert.equal(shift(),3);
    for(let i=0;i<8;i++)await finger(-1.5,4);
    assert.equal(shift(),6);
    await finger(-40,120);
    assert.equal(shift(),16);
    assert.equal(waiting.size,0);
    await finger(40,-120);
    await finger(24,-72);
    assert.equal(reader.active(),false);
    await finger(-78,120);
    assert.equal(waiting.size,1,'discrete notch still animates');
    reader.reset();
  } finally {
    for(const [name,value] of [['requestAnimationFrame',oldRequest],['cancelAnimationFrame',oldCancel]]){
      if(value===undefined) delete globalThis[name]; else globalThis[name]=value;
    }
  }
});

test('other backends and unrelated wheel formats retain their original pixel units',async()=>{
  for(const [backend,trusted,legacy] of [['x11',true,36],['wayland',false,36],['wayland',true,undefined],['wayland',true,12]]){
    const {reader,viewport,canvas}=await selectionReader(()=>backend);
    reader.reset();
    viewport.wheel({deltaX:0,deltaY:-12,deltaMode:0,wheelDeltaY:legacy,isTrusted:trusted,preventDefault(){}});
    await settle();
    assert.equal(24+Number.parseFloat(canvas.style.transform.slice(11)),12);
  }
});

test('inline history copies painted archived cells without exposing concealed text or adding structural blanks',async()=>{
 const {reader,drag}=await selectionReader(undefined,null,{concealed:'界b'});
 drag([0,0],[2,4]);
 assert.equal(reader.selectionText(),'src/  .rs\na  ');
 drag([1,1],[0,3]);
 assert.equal(reader.selectionText(),'/  ');
 drag([0,0],[2,4],{altKey:true});
 assert.equal(reader.selectionText(),'src/ \n  .rs\na    ');
 assert.equal(reader.visibleFrame().rows[1][0].text,'界');
});
