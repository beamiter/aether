import {createTruecolorPainter} from '../web/truecolor-raster.js';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';
import {acceptFull,acceptUpdate,clearPaint,configureTerminalFont,paint,setTerminalPaper} from '../web/frames.js';
import {acceptChannelFrame,CHANNEL_DENSE_VERSION} from '../web/frames-v4.js';
import {cursorTarget} from '../web/viewport.js';
const demo=()=>JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
test('accept actual Rust engine fixture and isolate external mutation',()=>{const raw=demo(),f=acceptFull(null,raw);raw.rows[0][0].text='X';assert.notEqual(f.rows[0][0].text,'X');assert.equal(f.cols,64);});

test('font preference repaints the same immutable frame and updates cursor geometry',()=>{
 const frame=acceptFull(null,demo()), fonts=[];
 const g={setTransform(){},clearRect(){},fillRect(){},save(){},beginPath(){},rect(){},clip(){},
  fillText(){fonts.push(this.font);},restore(){},strokeRect(){}};
 const document={createElement:()=>({getContext:()=>({measureText:()=>({width:11})})})};
 const canvas={style:{},getContext:()=>g};
 paint(canvas,frame,1);
 try{
  fonts.length=0;
  const change=configureTerminalFont(document,{font_family:'Test Mono',font_size:18});
  assert.deepEqual(change,{family:'"Test Mono", monospace',size:18,width:12,height:24});
  paint(canvas,frame,1);
  assert.ok(fonts.some(font=>font.includes('18px "Test Mono", monospace')));
  configureTerminalFont(document,{font_family:'monospace',font_size:30});
  paint(canvas,frame,1);
  assert.equal(canvas.style.width,`${frame.cols*20}px`);
  assert.equal(canvas.style.height,`${frame.rows.length*40}px`);
  assert.equal(cursorTarget({...frame,cursor_row:2,cursor_col:3},canvas,
   {scrollWidth:1000,scrollHeight:1000,clientWidth:40,clientHeight:40}).top,60);
 }finally{configureTerminalFont(document,{font_family:'monospace',font_size:18});}
});

test('semantic deltas update only validated rows and require the exact base',()=>{
 const fixture=demo(),full=acceptUpdate(null,{kind:'snapshot',frame:fixture});
 const changed=fixture.rows[0];changed[0].text='X';
 const delta={kind:'delta',frame:{...fixture,base_revision:full.revision,revision:full.revision+1,
  rows:[{index:0,cells:changed}]}};
 const next=acceptUpdate(full,delta);
 assert.equal(next.rows[0][0].text,'X');assert.notEqual(full.rows[0][0].text,'X');
 assert.equal(next.rows[1],full.rows[1]);assert.notEqual(next.rows[0],full.rows[0]);
 changed[0].text='Y';assert.equal(next.rows[0][0].text,'X');
 for(const invalid of [
  {base_revision:0},{layout:full.layout+1},{epoch:full.epoch+1},{session:'foreign'},
  {rows:[...delta.frame.rows,...delta.frame.rows]}, {rows:[{index:128,cells:changed}]},
  {rows:Array(full.rows.length+1).fill(null)}, {cursor_col:full.cols},
 ]){
  assert.throws(()=>acceptUpdate(full,{kind:'delta',frame:{...delta.frame,...invalid}}));
  assert.equal(full.revision,fixture.revision);
 }
 assert.throws(()=>acceptUpdate(null,delta));
 const cursorOnly=acceptUpdate(full,{kind:'delta',frame:{...delta.frame,rows:[],cursor_col:2}});
 assert.equal(cursorOnly.cursor_col,2);assert.equal(cursorOnly.rows[0],full.rows[0]);
});
test('v3 screen identity carries across deltas and switches only with a snapshot',()=>{
 const raw=demo(),legacy=acceptFull(null,raw);
 assert.equal(legacy.screen,undefined);
 const primary=acceptFull(null,{...raw,screen:'primary'});
 const alternate=acceptFull(primary,{...raw,revision:primary.revision+1,screen:'alternate'});
 assert.equal(alternate.layout,primary.layout);
 assert.equal(alternate.screen,'alternate');
 const delta={kind:'delta',frame:{...raw,base_revision:alternate.revision,
  revision:alternate.revision+1,rows:[]}};
 assert.equal(acceptUpdate(alternate,delta).screen,'alternate');
 assert.equal(acceptUpdate(alternate,{kind:'delta',frame:{...delta.frame,screen:'alternate'}}).screen,'alternate');
 assert.throws(()=>acceptUpdate(alternate,{kind:'delta',frame:{...delta.frame,screen:'primary'}}),/delta base/);
 assert.throws(()=>acceptFull(null,{...raw,screen:'other'}),/frame screen/);
});
test('reject foreign session/epoch, stale revisions and invalid sizes atomically',()=>{const old=acceptFull(null,demo());for(const change of [{session:'other'},{epoch:2},{revision:0},{revision:1},{revision:2,cols:0},{revision:2,cursor_col:999}]){assert.throws(()=>acceptFull(old,{...demo(),...change}));assert.equal(old.revision,1);}});
test('reject malformed cells and non-advanced layout resize',()=>{for(const text of ['\x1b','xx','']){const f=demo();f.rows[0][0].text=text;assert.throws(()=>acceptFull(null,f));}const f=demo();f.revision=2;f.rows.pop();assert.throws(()=>acceptFull(acceptFull(null,demo()),f));});
test('paint uses cell-local canvas operations, no terminal interpretation',()=>{
 const {canvas,glyphs}=paintCalls(acceptFull(null,demo()),2);
 assert.equal(glyphs.length,144);
 assert.equal(canvas.width,1536);
});

test('bounded v3 grapheme extensions paint intact in snapshots and changed rows',()=>{
 const raw=demo();
 const row=raw.rows[0];
 const glyphs=['e\u0301','\u2764\ufe0f','\u{1f469}\u200d\u{1f4bb}'];
 row[0]={...row[0],text:'e',grapheme:glyphs[0],width:1};
 row[1]={...row[1],text:'\u2764',grapheme:glyphs[1],width:2};
 row[2]={...row[2],text:' ',width:0};
 row[3]={...row[3],text:'\u{1f469}',grapheme:glyphs[2],width:2};
 row[4]={...row[4],text:' ',width:0};
 const full=acceptFull(null,raw);
 assert.deepEqual(full.rows[0].slice(0,5).map(cell=>cell.text),
  [glyphs[0],glyphs[1],' ',glyphs[2],' ']);
 assert.deepEqual(paintCalls(full,1).glyphs.filter(([text])=>glyphs.includes(text)).map(([text])=>text),glyphs);
 const cells=row.map((cell,index)=>index===0?{...cell,text:'x',grapheme:'x\u0301'}:cell);
 const delta={kind:'delta',frame:{...raw,base_revision:full.revision,revision:full.revision+1,rows:[{index:0,cells}]}};
 assert.equal(acceptUpdate(full,delta).rows[0][0].text,'x\u0301');
 for(const invalid of [null,'e','x\u0301','e\x1b','e\ud800','e'+'\u0301'.repeat(32)]) {
  const invalidCells=row.map((cell,index)=>index===0?{...cell,grapheme:invalid}:cell);
  assert.throws(()=>acceptUpdate(full,{kind:'delta',frame:{...delta.frame,rows:[{index:0,cells:invalidCells}]}}),/cell grapheme/);
 }
 const orphan=row.map((cell,index)=>index===2?{...cell,grapheme:' \u0301'}:cell);
 assert.throws(()=>acceptUpdate(full,{kind:'delta',frame:{...delta.frame,rows:[{index:0,cells:orphan}]}}),/cell grapheme/);
 assert.equal(full.rows[0][0].text,glyphs[0]);
});

test('Rust-owned hidden cursor is not painted',()=>{let cursors=0;const g={setTransform(){},clearRect(){},scale(){},fillRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},strokeRect(){cursors++}};const canvas={style:{},getContext:()=>g};paint(canvas,acceptFull(null,{...demo(),cursor_visible:false}));assert.equal(cursors,0);assert.throws(()=>acceptFull(null,{...demo(),cursor_visible:0}));});

test('reject control and unpaired scalar cells; allow astral Unicode',()=>{for(const text of ['\u0085','\ud800','\udfff']){const f=demo();f.rows[0][0].text=text;assert.throws(()=>acceptFull(null,f));}const f=demo();f.rows[0][0].text='😀';assert.equal(acceptFull(null,f).rows[0][0].text,'😀');});
test('canvas scale is bounded even with hostile or invalid device scale',()=>{const g={setTransform(x){assert.equal(x,1)},clearRect(){},scale(x){assert.equal(x,1)},fillRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},strokeRect(){}};for(const scale of [Infinity,NaN,-1,1000]){const canvas={style:{},getContext:()=>g};paint(canvas,acceptFull(null,demo()),scale);assert.equal(canvas.width,768);}});
test('largest permitted grid stays under 16 megapixel backing allocation',()=>{const g={setTransform(){},clearRect(){},scale(){},fillRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},strokeRect(){}};const raw=demo();raw.cols=256;raw.rows=Array.from({length:128},()=>Array.from({length:256},()=>({text:' ',foreground:'#ffffff',background:'#000000',width:1,style:0})));const canvas={style:{},getContext:()=>g};paint(canvas,acceptFull(null,raw),4);assert.ok(canvas.width*canvas.height<=16777216);});
test('actual Rust Unicode frame keeps two-column paint and styled colors',()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/unicode-frame.json',import.meta.url),'utf8'));
 const f=acceptFull(null,raw,{session:'unicode-demo',epoch:1});
 assert.equal(f.rows[0][0].text,'中');assert.equal(f.rows[0][0].width,2);assert.equal(f.rows[0][1].width,0);
 assert.equal(f.rows[0][0].foreground,'#123456');assert.equal(f.rows[0][0].background,'#ff0000');assert.equal(f.rows[0][0].style,15);
 assert.equal(f.rows[1][0].foreground,'#2472c8');assert.equal(f.rows[1][0].background,'#cd3131');
 const calls=[];const g={setTransform(){},clearRect(){},scale(){},fillRect(...args){calls.push(['background-or-decoration',...args]);},save(){},beginPath(){},rect(...args){calls.push(['clip',...args]);},clip(){},fillText(text){calls.push(['glyph',text,this.font,this.globalAlpha]);},restore(){},strokeRect(){}};
 paint({style:{},getContext:()=>g},f);
 const firstGlyph=calls.findIndex(c=>c[0]==='glyph');
 const backgroundCoverage=calls.slice(0,firstGlyph).filter(c=>c[0]==='background-or-decoration')
  .reduce((cells,[,,,w,h])=>{assert.equal(h,24);return cells+w/12;},0);
 assert.equal(backgroundCoverage,4*24);
 assert.deepEqual(calls.find(c=>c[0]==='clip'),['clip',0,0,24,24]);
 assert.deepEqual(calls.find(c=>c[0]==='glyph'),['glyph','中','italic bold 18px monospace',1]);
 assert.equal(calls.filter(c=>c[0]==='glyph'&&c[1]==='中').length,1);
 assert.ok(calls.some(c=>c[0]==='glyph'&&c[1]==='D'&&c[3]===0.5));
});
test('reject inconsistent wide-pair geometry atomically',()=>{for(const mutate of [f=>f.rows[0][0].width=0,f=>f.rows[0][0].width=2,f=>f.rows[0][63].width=2,f=>f.rows[0][0].style=32]){const f=demo();mutate(f);assert.throws(()=>acceptFull(null,f));}});
test('Rust cursor shapes paint at exact cell geometry and invalid shapes reject',()=>{const raw=demo();raw.cursor_row=2;raw.cursor_col=3;for(const shape of ['block','beam','underline']){const fills=[],strokes=[];const g={setTransform(){},clearRect(){},scale(){},fillRect(...x){fills.push(x)},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},strokeRect(...x){strokes.push(x)}};paint({style:{},getContext:()=>g},acceptFull(null,{...raw,cursor_shape:shape}));if(shape==='block')assert.deepEqual(strokes.at(-1),[36.5,48.5,11,23]);if(shape==='beam')assert.deepEqual(fills.at(-1),[36,48,2,24]);if(shape==='underline')assert.deepEqual(fills.at(-1),[36,70,12,2]);}assert.throws(()=>acceptFull(null,{...raw,cursor_shape:'invalid'}));assert.throws(()=>acceptFull(null,{...raw,pending_wrap:1}));});


test('oversized cell text is rejected before Unicode iteration and leaves old frame intact',()=>{
 const old=acceptFull(null,demo());
 const raw=demo();raw.revision=2;raw.rows[0][0].text='x'.repeat(1_000_000);
 const original=String.prototype[Symbol.iterator];let visited=0;
 String.prototype[Symbol.iterator]=function*(){visited+=this.length;yield* original.call(this);};
 try {assert.throws(()=>acceptFull(old,raw),/cell/);} finally {String.prototype[Symbol.iterator]=original;}
 assert.equal(visited,0,'invalid text must be rejected without a scalar array');
 assert.equal(old.revision,1);
 assert.equal(acceptFull(old,{...demo(),revision:2}).revision,2);
});

// Model the destructive Canvas dimension setter separately from a physical clear.
function observedCanvas() {
 const writes=[], css=[], draws=[];
 let w=300,h=150,scale=1,level=0;
 const g={
  setTransform(a,b,c,d,e,f){assert.deepEqual([b,c,d,e,f],[0,0,a,0,0]);scale=a;},
  scale(x){scale*=x;},
  clearRect(x,y,width,height){assert.equal(level,0);assert.deepEqual([x,y,width,height,scale],[0,0,w,h,1]);draws.length=0;draws.push(['clear',width,height]);},
  fillRect(...args){draws.push(['fill',scale,this.fillStyle,...args]);},
  fillText(text){draws.push(['text',scale,this.fillStyle,text]);},
  save(){level++;},restore(){level--;},beginPath(){},rect(){},clip(){assert.equal(level,1);},
  strokeRect(...args){draws.push(['cursor',scale,...args]);},
 };
 const style=new Proxy({}, {set(target,key,value){css.push([key,value]);target[key]=value;return true;}});
 const canvas={style,getContext(){return g;},offsetLeft:4,offsetTop:6,
  get width(){return w;},set width(x){w=x;scale=1;level=0;draws.length=0;writes.push(['width',x]);},
  get height(){return h;},set height(x){h=x;scale=1;level=0;draws.length=0;writes.push(['height',x]);}};
 return {canvas,g,writes,css,draws,get clipDepth(){return level;}};
}
function observeAfterRasterReads(g) {
 const reads=Object.fromEntries(['globalAlpha','globalCompositeOperation','filter','shadowBlur','shadowOffsetX','shadowOffsetY'].map(name=>[name,0]));
 let raster=false,font=g.font;
 for(const name of Object.keys(reads)){
  let value=g[name] ?? (name==='filter'?'none':name==='globalAlpha'?1:name==='globalCompositeOperation'?'source-over':0);
  Object.defineProperty(g,name,{get(){if(raster)reads[name]++;return value;},set(next){value=next;},configurable:true});
 }
 Object.defineProperty(g,'font',{get(){return font;},set(value){font=value;raster=false;},configurable:true});
 const put=g.putImageData;
 g.putImageData=function(...args){const result=put.apply(this,args);raster=true;return result;};
 return reads;
}
function smallPaintFrame({cols=2,rows=2,cursor_visible=true,background='#112233',text='X'}={}) {
 const cell={text,width:1,style:0,foreground:'#ffffff',background};
 return acceptFull(null,{...demo(),cols,rows:Array.from({length:rows},()=>Array(cols).fill(cell)),
  cursor_row:0,cursor_col:0,cursor_visible});
}
test('wallpaper only removes default RGB paper and repaints a stationary grid on toggle',()=>{
 const {canvas,g,draws}=observedCanvas();
 const frame=smallPaintFrame({cursor_visible:false});
 const row=frame.rows[0], colored={...row[1],background:0x804020};
 const both={...frame,rows:[[{...row[0],background:0x112233},colored],row]};
 const fills=()=>draws.filter(op=>op[0]==='fill').map(op=>op[2]);
 paint(canvas,both,1);
 assert.deepEqual(fills(),['#112233','#804020','#112233']);
 setTerminalPaper(canvas,0x112233);
 assert.deepEqual(fills(),['#804020']);
 assert.equal(draws.filter(op=>op[0]==='text').length,4);
 paint(canvas,{...both,screen:'alternate'},1);
 assert.deepEqual(fills(),['#804020']);
 const selected={...both,screen:'alternate',selection:[{row:0,first:0,last:1}]};
 paint(canvas,selected,1);
 assert.deepEqual(fills(),['#804020','#78a8f46b']);
 setTerminalPaper(canvas,undefined);
 assert.deepEqual(fills(),['#112233','#804020','#112233','#78a8f46b']);
 setTerminalPaper(canvas,0x112233);
 assert.deepEqual(fills(),['#804020','#78a8f46b']);
 paint(canvas,both,1);
 assert.deepEqual(fills(),['#804020']);
 setTerminalPaper(canvas,0x804020);
 assert.deepEqual(fills(),['#112233','#112233']);
 setTerminalPaper(canvas,undefined);
 assert.deepEqual(fills(),['#112233','#804020','#112233']);
 const operations=[];
 g.drawImage=()=>operations.push(g.globalCompositeOperation);
 setTerminalPaper(canvas,0x112233);
 paint(canvas,both,1);
 const moved={...both,rows:[row,row]};
 paint(canvas,moved,1,{base:both,from:1,to:0,count:1});
 assert.deepEqual(operations,['copy']);
});

test('dense fullscreen CLI wallpaper keeps explicit colors and clears on screen or preference changes',()=>{
 const bytes=Buffer.from([255,255,255,17,34,51,0,1,1, 255,255,255,128,64,32,0,1,1]);
 const owner={session:'wallpaper',epoch:1,frameVersion:CHANNEL_DENSE_VERSION};
 const frame=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',cols:2,
  stamp:{version:CHANNEL_DENSE_VERSION,session:'wallpaper',epoch:'1',revision:'1',layout:'1',screen:'alternate',
   resource_generation:'1',cursor_row:0,cursor_col:0,cursor_visible:false,cursor_shape:'block',pending_wrap:false},
  rows:[{wrapped:false,columns:2,cell_bytes:bytes.toString('base64'),text:'AB'}],hyperlinks:[]}),owner);
 const {canvas,draws}=observedCanvas();
 const fills=()=>draws.filter(op=>op[0]==='fill').map(op=>op[2]);
 setTerminalPaper(canvas,0x112233);
 paint(canvas,frame,1);
 assert.deepEqual(fills(),['#804020']);
 assert.equal(draws.filter(op=>op[0]==='text').length,2);
 setTerminalPaper(canvas,undefined);
 assert.deepEqual(fills(),['#112233','#804020']);
 setTerminalPaper(canvas,0x112233);
 assert.deepEqual(fills(),['#804020']);
 paint(canvas,{...frame,screen:'primary'},1);
 assert.deepEqual(fills(),['#804020']);
 paint(canvas,{...frame,selection:[{row:0,first:0,last:2}]},1);
 assert.deepEqual(fills(),['#804020','#78a8f46b']);
});

test('same backing size avoids dimension writes but repaints colors and clears stale cursor and overlays',()=>{
 const {canvas,writes,css,draws}=observedCanvas();
 paint(canvas,smallPaintFrame(),1);
 assert.deepEqual(writes,[['width',24],['height',48]]);
 assert.deepEqual(css,[['width','24px'],['height','48px']]);
 assert.ok(draws.some(([kind])=>kind==='cursor'));
 draws.push(['stale-overlay']);
 // Fractional DPR changes the transform, but rounds to the same pixel size.
 paint(canvas,smallPaintFrame({cursor_visible:false,background:'#445566',text:'Y'}),1.01);
 assert.deepEqual(writes,[['width',24],['height',48]]);
 assert.deepEqual(css,[['width','24px'],['height','48px']]);
 assert.deepEqual(draws[0],['clear',24,48]);
 assert.deepEqual(draws.slice(1,5).map(op=>op.slice(0,3)),Array(4).fill(['fill',1.01,'#445566']));
 assert.equal(draws.filter(op=>op[0]==='text'&&op[1]===1.01&&op[3]==='Y').length,4);
 assert.ok(!draws.some(([kind])=>kind==='cursor'||kind==='stale-overlay'));
 paint(canvas,smallPaintFrame(),1.01);
 assert.equal(draws.find(op=>op[0]==='text')[1],1.01,'transform must not accumulate across frames');
});

test('DPR and grid changes resize only affected dimensions and preserve CSS-space viewport targets',()=>{
 const {canvas,writes,css,draws}=observedCanvas();
 const initial=smallPaintFrame();
 const viewport={clientWidth:4,clientHeight:6,scrollWidth:50,scrollHeight:65};
 const position=cursorTarget(initial,canvas,viewport);
 paint(canvas,initial,1);
 paint(canvas,initial,2);
 assert.deepEqual(writes,[['width',24],['height',48],['width',48],['height',96]]);
 assert.deepEqual(css,[['width','24px'],['height','48px']]);
 assert.deepEqual(cursorTarget(initial,canvas,viewport),position);
 paint(canvas,smallPaintFrame({cols:3}),2);
 assert.deepEqual(writes.at(-1),['width',72]);assert.equal(writes.length,5);
 assert.deepEqual(css.at(-1),['width','36px']);assert.equal(css.length,3);
 assert.deepEqual(draws[0],['clear',72,96]);
 assert.equal(draws.filter(op=>op[0]==='text').length,6);
});

test('failed paint unwinds the cell clip before a same-geometry full repaint',()=>{
 const h=observedCanvas(), frame=smallPaintFrame();
 const fill=h.g.fillText;
 h.g.fillText=()=>{throw new Error('transient paint failure');};
 assert.throws(()=>paint(h.canvas,frame),/transient paint failure/);
 assert.equal(h.clipDepth,0);
 h.g.fillText=fill;
 paint(h.canvas,frame);
 assert.equal(h.writes.length,2);assert.equal(h.clipDepth,0);
 assert.equal(h.draws.filter(op=>op[0]==='text').length,4);
});

test('glyph atlas packs ordinary glyphs, wide glyphs and underlines into opaque tiles',()=>{
 const {canvas,g,draws}=observedCanvas();
 const atlasBackgrounds=[],atlasGlyphs=[],copies=[];
 const texture={
  globalAlpha:1,
  setTransform(){},save(){},beginPath(){},rect(){},clip(){},restore(){this.globalAlpha=1;},
  fillRect(...area){atlasBackgrounds.push([this.fillStyle,...area]);},
  fillText(...text){atlasGlyphs.push([this.font,this.globalAlpha,this.fillStyle,...text]);},
 };
 const source={getContext:()=>texture};
 canvas.ownerDocument={createElement(tag){assert.equal(tag,'canvas');return source;}};
 g.globalAlpha=1;
 g.globalCompositeOperation='source-over';
 g.drawImage=(...copy)=>copies.push(copy);
 const raw=smallPaintFrame({cols:40,rows:16,cursor_visible:false});
 const original=raw.rows[0][0];
 const palette=[original,{...original,background:'#667788'},
  {...original,style:17},{...original,foreground:'#ad4170'}];
 const rows=raw.rows.map(row=>row.map((_,x)=>palette[x%palette.length]));
 rows[0][5]={...original,text:'界',width:2};
 rows[0][6]={...original,text:' ',width:0};
 rows[0][8]={...original,text:'Y',style:4};
 const frame=acceptFull(null,{...raw,rows});
 paint(canvas,frame,1);
 assert.deepEqual(atlasBackgrounds,[
  ['#112233',0,0,12,24],['#667788',12,0,12,24],
  ['#112233',24,0,12,24],['#112233',36,0,12,24],
  ['#112233',48,0,24,24],['#112233',72,0,12,24],['#ffffff',72,21,12,1],
 ]);
 assert.deepEqual(atlasGlyphs,[
  ['18px monospace',1,'#ffffff','X',0,2],['18px monospace',1,'#ffffff','X',12,2],
  ['bold 18px monospace',0.5,'#ffffff','X',24,2],['18px monospace',1,'#ad4170','X',36,2],
  ['18px monospace',1,'#ffffff','界',48,2],['18px monospace',1,'#ffffff','Y',72,2],
 ]);
 assert.equal(copies.length,639);
 assert.deepEqual(copies.slice(0,4),palette.map((_,i)=>[source,i*12,0,12,24,i*12,0,12,24]));
 assert.deepEqual(copies[5],[source,48,0,24,24,60,0,24,24]);
 assert.deepEqual(draws.filter(([kind])=>kind==='text'),[]);

 copies.length=0;
 const changed=rows[0].map((cell,x)=>x===20?{...cell,text:'Z'}:cell);
 g.clearRect=()=>{draws.length=0;};
 const next=deltaFrom(frame,{rows:[{index:0,cells:changed}]});
 paint(canvas,next,1);
 assert.deepEqual(draws.filter(([kind])=>kind==='text').map(draw=>draw[3]),['Z']);
 paint(canvas,next,2);
 const warmedInk=atlasGlyphs.length;
 assert.ok(warmedInk>6);
 copies.length=0;
 const warmed=deltaFrom(next,{rows:[{index:1,cells:rows[1].map((_,x)=>palette[(x+1)%palette.length])}]});
 paint(canvas,warmed,2);
 assert.equal(copies.length,40,'a small row reuses only warmed glyph tiles');
 assert.deepEqual(draws.filter(([kind])=>kind==='text'),[]);
 assert.equal(atlasGlyphs.length,warmedInk,'small paints never rasterize new texture ink');
 copies.length=0;
 const missed=deltaFrom(warmed,{rows:[{index:2,cells:rows[2].map(cell=>({...cell,text:'Q'}))}]});
 paint(canvas,missed,2);
 assert.equal(copies.length,0,'an unknown glyph keeps the ordinary small-paint path');
 assert.equal(draws.filter(([kind])=>kind==='text').length,40);
 assert.equal(atlasGlyphs.length,warmedInk);
 canvas.ownerDocument.fonts={status:'loading'};
 const loading=deltaFrom(missed,{rows:[{index:1,cells:rows[1]}]});
 paint(canvas,loading,2);
 assert.equal(copies.length,0,'loading fonts cannot reuse warmed ink');
 assert.equal(atlasGlyphs.length,warmedInk);
 canvas.ownerDocument.fonts.status='loaded';
 canvas.closest=()=>({lang:'different'});
 const language=deltaFrom(loading,{rows:[{index:1,cells:warmed.rows[1]}]});
 paint(canvas,language,2);
 assert.equal(copies.length,0,'language changes cannot reuse warmed ink');
 assert.equal(atlasGlyphs.length,warmedInk);
 paint(canvas,next,1.25);
 assert.equal(copies.length,0);
 assert.equal(atlasGlyphs.length,warmedInk);
});

test('palette bands read existing tiles, append misses and regenerate after font changes',()=>{
 const {canvas,g}=observedCanvas();
 const listeners=new Map(), captures=[], copied=[], trailingPixels=[];
 let width=0,height=0,pixels,atlasDraws=0;
 const rgba=color=>[...color.slice(1).match(/../g).map(part=>parseInt(part,16)),255];
 const texture={
  globalAlpha:1,setTransform(){},save(){},beginPath(){},rect(){},clip(){},restore(){this.globalAlpha=1;},
  clearRect(x,y,w,h){
   for(let dy=0;dy<h;dy++)pixels.fill(0,((y+dy)*width+x)*4,((y+dy)*width+x+w)*4);
  },
  fillRect(x,y,w,h){
   const color=rgba(this.fillStyle);
   for(let dy=0;dy<h;dy++)for(let dx=0;dx<w;dx++)pixels.set(color,((y+dy)*width+x+dx)*4);
  },
  fillText(text,x,y){
   atlasDraws++;
   const color=rgba(this.fillStyle), offset=((y-2)*width+x)*4;
   pixels.set(color,offset);
   if(text==='界') {
    const tail=offset+12*4;
    for(let i=0;i<3;i++)pixels[tail+i]=Math.floor((pixels[tail+i]+color[i])/2);
   }
  },
  getImageData(_x,_y,w,h){
   assert.deepEqual([w,h],[width,height]);
   captures.push(atlasDraws);
   return {data:pixels.slice()};
  },
 };
 const source={
  get width(){return width;},set width(value){width=value;pixels=new Uint8ClampedArray(width*height*4);},
  get height(){return height;},set height(value){height=value;pixels=new Uint8ClampedArray(width*height*4);},
  getContext:()=>texture,
 };
 canvas.ownerDocument={
  createElement:()=>source,
  fonts:{status:'loaded',addEventListener(type,fn){
   if(!listeners.has(type))listeners.set(type,[]);
   listeners.get(type).push(fn);
  }},
 };
 Object.assign(g,{globalAlpha:1,globalCompositeOperation:'source-over',direction:'ltr',textAlign:'start'});
 g.createImageData=(width,height)=>({data:new Uint8ClampedArray(width*height*4),width,height});
 const clear=g.clearRect;
 let canvasCopies=0;
 function useCanvasAtlas() {
  g.clearRect=clear;
  g.drawImage=()=>{canvasCopies++;};
 }
 function useBands() {
  g.clearRect=()=>assert.fail('opaque palette bands already overwrite the damage');
  g.drawImage=()=>assert.fail('cached glyphs should be written in bands');
 }
 g.putImageData=(band,_x,y)=>{
  if(y===0) {
   copied.push([...band.data.subarray(0,8)]);
   const tail=6*12*4;
   trailingPixels.push([...band.data.subarray(tail,tail+4)]);
  }
 };
 const afterRasterReads=observeAfterRasterReads(g);
 const raw=smallPaintFrame({cols:40,rows:16,cursor_visible:false});
 const first={...raw.rows[0][0],foreground:'#e5e510',style:17};
 const second={...first,foreground:'#0dbc79',background:'#20283b',text:'Y',style:2};
 const newTile={...second,foreground:'#bc3fbc',text:'Z'};
 function withPalette(palette,revision,trailing='#4d2244') {
  const rows=raw.rows.map(row=>row.map((_,x)=>palette[x%palette.length]));
  rows[0][5]={...first,style:0,text:'界',width:2};
  rows[0][6]={...first,text:' ',width:0,background:trailing};
  return acceptFull(null,{...raw,rows,layout:revision,revision});
 }
 useCanvasAtlas();
 paint(canvas,withPalette([first,second],1),1);
 assert.equal(canvasCopies,639);
 assert.equal(atlasDraws,3);
 assert.deepEqual(captures,[]);
 useBands();
 paint(canvas,withPalette([second,first,newTile],2),1,undefined,{ownedOpaqueContext:true});
 assert.deepEqual(captures,[4]);
 assert.deepEqual(copied[0],[13,188,121,255,32,40,59,255]);
 assert.deepEqual(trailingPixels[0],[153,131,42,255]);
 paint(canvas,withPalette([second,first,newTile],3,'#20283b'),1);
 assert.deepEqual(captures,[4,5]);
 assert.deepEqual(trailingPixels[1],[130,134,37,255]);
 for(const invalidate of listeners.get('loadingdone'))invalidate();
 useCanvasAtlas();
 paint(canvas,withPalette([first,second,newTile],4),1);
 assert.equal(canvasCopies,1278);
 assert.equal(atlasDraws,9);
 assert.deepEqual(captures,[4,5]);
 useBands();
 paint(canvas,withPalette([first,second,newTile],5),1,undefined,{ownedOpaqueContext:true});
 assert.deepEqual(captures,[4,5,9]);
 assert.deepEqual(copied[2],[229,229,16,255,17,34,51,255]);
 assert.deepEqual(trailingPixels[2],trailingPixels[0]);
 assert.ok(Object.values(afterRasterReads).every(count=>count===0),JSON.stringify(afterRasterReads));
 useCanvasAtlas();
 setTerminalPaper(canvas,0x112233);
 useBands();
 paint(canvas,withPalette([first,second,newTile],6),1);
 assert.deepEqual(copied.at(-1),[229,229,16,255,0,0,0,0]);
 assert.deepEqual(trailingPixels.at(-1),trailingPixels[0]);
});

test('palette atlas finds recurring glyphs below a mostly unique prefix',()=>{
 const {canvas,g,draws}=observedCanvas();
 const tileText=[];
 const texture={
  globalAlpha:1,setTransform(){},save(){},beginPath(){},rect(){},clip(){},restore(){this.globalAlpha=1;},
  fillRect(){},fillText(text){tileText.push(text);},
 };
 canvas.ownerDocument={createElement:()=>({getContext:()=>texture})};
 Object.assign(g,{globalAlpha:1,globalCompositeOperation:'source-over'});
 let copies=0;
 g.drawImage=()=>{copies++;};
 const raw=smallPaintFrame({cols:64,rows:16,cursor_visible:false});
 const rows=raw.rows.map((row,y)=>row.map((cell,x)=>{
  const column=y*raw.cols+x;
  const text=column<32?'X':y>=12?'Y':String.fromCodePoint(0x4e00+column);
  return {...cell,text};
 }));
 paint(canvas,acceptFull(null,{...raw,rows}),1);
 assert.deepEqual(tileText,['Y','X']);
 assert.equal(copies,288);
 assert.equal(draws.filter(([kind])=>kind==='text').length,736);
});

test('a failed truecolor pixel probe keeps drawing through Canvas2D without repeating calibration',()=>{
 const {canvas,g,draws}=observedCanvas();
 let probes=0;
 const texture={
  setTransform(){},save(){},beginPath(){},rect(){},clip(){},restore(){},
  fillRect(){},fillText(){},
  getImageData(x,y,width,height){
   probes++;
   return {data:new Uint8ClampedArray(width*height*4)};
  },
 };
 canvas.ownerDocument={createElement:()=>({getContext:()=>texture})};
 g.globalAlpha=1;
 g.globalCompositeOperation='source-over';
 g.direction='ltr';
 g.textAlign='start';
 g.createImageData=()=>assert.fail('an incompatible raster allocated a band');
 g.putImageData=()=>assert.fail('an incompatible raster wrote pixels');
 g.drawImage=()=>assert.fail('these color pairs do not repeat');
 const raw=smallPaintFrame({cols:80,rows:24,cursor_visible:false});
 const blank=acceptFull(null,{...raw,rows:raw.rows.map(row=>row.map(cell=>({...cell,text:' '})))});
 paint(canvas,blank,1);
 assert.equal(probes,0);

 const rows=raw.rows.map((row,y)=>row.map((cell,x)=>({
  ...cell,background:'#'+(y*raw.cols+x).toString(16).padStart(6,'0'),
 })));
 for (let revision=2;revision<=3;revision++) {
  paint(canvas,acceptFull(null,{...raw,rows,revision,layout:revision}),1);
  assert.equal(draws.filter(([kind])=>kind==='text').length,raw.cols*rows.length);
  assert.equal(probes,1);
 }
});

test('truecolor bands overwrite opaque backgrounds and blend partial glyph pixels exactly',()=>{
 const {canvas,g,draws}=observedCanvas();
 const rects=[], ink=[];
 const channels=color=>color.slice(1).match(/../g).map(part=>parseInt(part,16));
 const blend=(fg,bg,alpha)=>Math.floor(fg*(alpha+1)/256)+Math.floor(bg*(256-alpha)/256);
 const texture={
  setTransform(){},save(){},beginPath(){},rect(){},clip(){},restore(){},
  fillRect(x,y,w,h){rects.push([x,y,w,h,channels(this.fillStyle)]);},
  fillText(_text,x,y){ink.push([x,y-2,channels(this.fillStyle)]);},
  getImageData(_x,_y,width,height){
   const data=new Uint8ClampedArray(width*height*4);
   for(const [x,y,w,h,color] of rects) {
    for(let dy=0;dy<h;dy++)for(let dx=0;dx<w;dx++)data.set([...color,255],((y+dy)*width+x+dx)*4);
   }
   for(const [x,y,color] of ink) for(const [dx,alpha] of [[0,255],[1,67]]) {
    const at=(y*width+x+dx)*4;
    if(data[at+3]) {
     for(let i=0;i<3;i++)data[at+i]=blend(color[i],data[at+i],alpha);
    } else data.set([...color,alpha],at);
   }
   return {data};
  },
 };
 canvas.ownerDocument={createElement:()=>({getContext:()=>texture})};
 Object.assign(g,{globalAlpha:1,globalCompositeOperation:'source-over',direction:'ltr',textAlign:'start'});
 g.clearRect=()=>assert.fail('successful opaque raster writes already cover the damage');
 g.createImageData=(width,height)=>({data:new Uint8ClampedArray(width*height*4),width,height});
 let firstPixels,afterLastBand=false,widthReadsAfterRaster=0;
 g.putImageData=(image,x,y,left,top,width,height)=>{
  if(y+height>=24*24)afterLastBand=true;
  if(y===0) {
   assert.deepEqual([x,left,top,width],[0,0,0,canvas.width]);
   assert.ok(height>=24);
   firstPixels=[...image.data.subarray(0,12)];
  }
 };
 const afterRasterReads=observeAfterRasterReads(g);
 const raw=smallPaintFrame({cols:80,rows:24,cursor_visible:false});
 const rows=raw.rows.map((row,y)=>row.map((cell,x)=>({
  ...cell,foreground:'#1f7bd3',background:'#'+(0x234567+y*raw.cols+x).toString(16),
 })));
 const plain=acceptFull(null,{...raw,rows});
 const observe=frame=>({...frame,rows:frame.rows.map(row=>Object.assign(row.map(cell=>new Proxy(cell,{get(target,key,receiver){if(afterLastBand&&key==='width')widthReadsAfterRaster++;return Reflect.get(target,key,receiver);}})),{imageSlices:row.imageSlices}))});
 paint(canvas,observe(plain),1,undefined,{ownedOpaqueContext:true});
 assert.equal(widthReadsAfterRaster,0,'complete raster skips all residual cell predicates');
 const fg=[31,123,211], bg=[35,69,103];
 assert.deepEqual(firstPixels,[...fg,255,...fg.map((value,i)=>blend(value,bg[i],67)),255,...bg,255]);
 assert.equal(afterRasterReads.globalAlpha,0,'complete raster needs no residual ink context checks');
 for(const [name,count] of Object.entries(afterRasterReads))if(name!=='globalAlpha')assert.equal(count,0,name);
 const mixed=rows.map(row=>row.map(cell=>({...cell})));
 mixed[20][17]={...mixed[20][17],text:'Ω',style:1};
 for(const name of Object.keys(afterRasterReads))afterRasterReads[name]=0;
 afterLastBand=false;widthReadsAfterRaster=0;
 const partial=acceptFull(null,{...raw,rows:mixed,revision:raw.revision+1,layout:raw.layout+1});
 paint(canvas,observe(partial),1,undefined,{ownedOpaqueContext:true});
 assert.ok(widthReadsAfterRaster>=raw.cols*raw.rows.length,'unsupported ink retains the full residual pass');
 assert.ok(draws.some(([kind,,color,text])=>kind==='text'&&color==='#1f7bd3'&&text==='Ω'),'successful truecolor raster still paints unsupported ink afterward');
 assert.equal(afterRasterReads.globalAlpha,1);
 for(const [name,count] of Object.entries(afterRasterReads))if(name!=='globalAlpha')assert.equal(count,0,name);
 let negativeLayout=partial.layout+1;
 for(const change of [{text:'界',width:2},{text:'e',grapheme:'e\u0301'},{style:16},{style:4},{style:8}]){
  const negative=rows.map(row=>row.map(cell=>({...cell})));
  negative[20][17]={...negative[20][17],...change};
  if(change.width===2)negative[20][18]={...negative[20][18],text:' ',width:0};
  const frame=acceptFull(null,{...raw,rows:negative,revision:partial.revision+1,layout:negativeLayout++});
  afterLastBand=false;widthReadsAfterRaster=0;g.globalAlpha=1;
  paint(canvas,observe(frame),1,undefined,{ownedOpaqueContext:true});
  assert.ok(widthReadsAfterRaster>=raw.cols*raw.rows.length,'mixed wide/styled/cluster cell keeps fallback');
 }
 const put=g.putImageData;let bands=0;
 g.putImageData=(...args)=>{if(++bands===2)throw Error('fixture band failure');return put(...args);};
 assert.throws(()=>paint(canvas,{...plain,layout:99},1,undefined,{ownedOpaqueContext:true}),/fixture band failure/);
 g.putImageData=put;afterLastBand=false;widthReadsAfterRaster=0;
 paint(canvas,observe({...plain,layout:99}),1,undefined,{ownedOpaqueContext:true});
 assert.equal(widthReadsAfterRaster,0,'retry computes a new complete witness after a partial write failure');
 rects.length=ink.length=0;g.font='18px monospace';
 const legacy=createTruecolorPainter(12,24,2),damage=plain.rows.map((row,y)=>({y,first:0,last:row.length}));
 assert.equal(legacy(canvas,g,plain,damage,1),true,'existing painter API still returns a boolean');
 assert.equal(legacy.withCoverage(canvas,g,plain,damage,1).completeInk,true);
 afterLastBand=false;widthReadsAfterRaster=0;
 paint(canvas,observe({...plain,layout:101,cursor_visible:true,cursor_shape:'beam',cursor_row:2,cursor_col:3}),1,undefined,{ownedOpaqueContext:true});
 assert.equal(widthReadsAfterRaster,1,'complete raster leaves only the current cursor width read');
 assert.ok(draws.some(([kind,,color,x,y,w,h])=>kind==='fill'&&color==='#9ac6ff'&&x===36&&y===48&&w===2&&h===24));
 afterLastBand=false;widthReadsAfterRaster=0;
 paint(canvas,observe({...plain,layout:102,selection:[{row:1,first:2,last:5}]}),1,undefined,{ownedOpaqueContext:true});
 assert.equal(widthReadsAfterRaster,0);
 assert.ok(draws.some(([kind,,color,x,y,w,h])=>kind==='fill'&&color==='#78a8f46b'&&x===24&&y===24&&w===36&&h===24));
 canvas.ownerDocument.createElement=()=>({getContext:()=>({createImageData:(width,height)=>({data:new Uint8ClampedArray(width*height*4)}),putImageData(){}})});
 const imageDraws=[];g.drawImage=(...args)=>imageDraws.push(args);
 const imageFrame={...plain,layout:103,rows:plain.rows.map((row,y)=>Object.assign(row.slice(),{imageSlices:y===2?[{id:'1',column:3,slice:0}]:[]})),
  images:{'1':{id:'1',width:1,height:1,columns:2,rows:1,rgba:'/wAA/w==',bytes:4}}};
 afterLastBand=false;widthReadsAfterRaster=0;
 paint(canvas,observe(imageFrame),1,undefined,{ownedOpaqueContext:true});
 assert.equal(widthReadsAfterRaster,0);assert.equal(imageDraws.length,1,'complete text raster still composes inline images');
 setTerminalPaper(canvas,0x234567);
 assert.deepEqual(firstPixels,[...fg,255,...fg,67,0,0,0,0]);




});

function paintCalls(frame,scale) {
 const backgrounds=[],glyphs=[],clears=[];
 let drawingText=false,transform=1;
 const g={
  setTransform(dpr){transform=dpr;},clearRect(...rect){drawingText=false;clears.push([transform,...rect]);},
  fillRect(x,y,w,h){if(!drawingText)backgrounds.push([this.fillStyle,transform,x,y,w,h]);},
  save(){drawingText=true;},restore(){},beginPath(){},rect(){},clip(){},strokeRect(){},
  fillText(text,x,y){glyphs.push([text,x,y]);},
 };
 const canvas={style:{},getContext:()=>g};
 paint(canvas,frame,scale);
 return {backgrounds,glyphs,clears,canvas};
}

test('opaque background spans match the per-cell physical pixel model at integer DPR',()=>{
 const raw=demo(), cols=9, rows=3;
 const colors=['#000000','#112233','#aa4411'];
 const palettes=[[0,0,1,1,1,2,2,0,0],[2,2,1,0,0,2,0,0,0],[1,1,1,1,1,1,1,1,1]];
 const cells=palettes.map(row=>row.map(index=>({text:'·',width:1,style:0,foreground:'#010203',background:colors[index]})));
 cells[0][1]={...cells[0][1],text:'界',width:2};
 cells[0][2]={...cells[0][2],text:' ',width:0}; // Separate background is preserved under a wide glyph.
 const frame=acceptFull(null,{...raw,cols,rows:cells,cursor_row:0,cursor_col:1,cursor_visible:false});
 for(const dpr of [1,2,3,4]){
  const {backgrounds,clears,glyphs,canvas}=paintCalls(frame,dpr);
  const tileWidth=12*dpr,tileHeight=24*dpr;
  assert.deepEqual(clears,[[1,0,0,cols*tileWidth,rows*tileHeight]]);
  assert.equal(backgrounds.length,10);
  assert.equal(glyphs.length,cols*rows-1);
  assert.deepEqual(glyphs.filter(([text])=>text==='界'),[['界',12,2]]);
  const buffer=new Uint8Array(canvas.width*canvas.height);
  for(const [color,scale,x,y,w,h] of backgrounds){
   assert.equal(scale,dpr);assert.equal(h,24,'never merge vertically');
   assert.equal(x%12,0);assert.equal(w%12,0);assert.ok(x+w<=cols*12);
   for(let yy=y*dpr;yy<(y+h)*dpr;yy++){
    for(let xx=x*dpr;xx<(x+w)*dpr;xx++){
     const index=yy*canvas.width+xx;
     assert.equal(buffer[index],0,'each physical pixel receives exactly one background');
     buffer[index]=colors.indexOf(color)+1;
    }
   }
  }
  for(let y=0;y<canvas.height;y++){
   for(let x=0;x<canvas.width;x++){
    assert.equal(buffer[y*canvas.width+x],1+palettes[Math.floor(y/tileHeight)][Math.floor(x/tileWidth)]);
   }
  }
 }
});

test('Rust demo and PTY frames reduce fillRect calls from cells to rows without skipping glyphs',()=>{
 for(const [file,oldCalls,spans] of [['demo',512,8],['pty-smoke',960,12]]){
  const raw=JSON.parse(fs.readFileSync(new URL(`../web/${file}-frame.json`,import.meta.url),'utf8'));
  const frame=acceptFull(null,raw,{session:raw.session,epoch:raw.epoch});
  const {backgrounds,glyphs,clears}=paintCalls(frame,1);
  assert.equal(frame.cols*frame.rows.length,oldCalls);
  assert.equal(backgrounds.length,spans);
  const visibleGlyphs=frame.rows.flat().filter(c=>c.width>0&&c.text!==' ').length;
  assert.equal(glyphs.length,visibleGlyphs);
  assert.deepEqual(clears,[[1,0,0,frame.cols*12,frame.rows.length*24]]);
  assert.ok(backgrounds.every(([,,x,,w,h])=>x===0&&w===frame.cols*12&&h===24));
 }
});

test('fractional and allocation-clamped DPR preserve cell-by-cell background rasterization',()=>{
 const fractional=paintCalls(smallPaintFrame({cols:8,rows:2}),1.25);
 assert.equal(fractional.backgrounds.length,16);
 assert.ok(fractional.backgrounds.every(([_,dpr,__,___,w,h])=>dpr===1.25&&w===12&&h===24));
 const large=paintCalls(smallPaintFrame({cols:256,rows:128}),4);
 assert.equal(large.backgrounds.length,32768);
 const ratio=Math.sqrt(16777216/(256*12*128*24));
 assert.ok(large.backgrounds.every(([_,dpr,__,___,w,h])=>dpr===ratio&&w===12&&h===24));
 assert.ok(large.canvas.width*large.canvas.height<=16777216);
});

function deltaFrom(base, fields={}) {
 return acceptUpdate(base,{kind:'delta',frame:{...base,base_revision:base.revision,
  revision:base.revision+1,rows:[],...fields}});
}

test('validated row deltas repaint changed cells and the old and new cursor footprints',()=>{
 const {canvas,g,writes}=observedCanvas();
 const initial=smallPaintFrame({cols:2,rows:4});
 paint(canvas,initial,1.25);
 const clears=[],texts=[],cursors=[];
 g.clearRect=(...area)=>clears.push(area);
 g.fillText=(_,x,y)=>texts.push([x,y]);
 g.strokeRect=(...area)=>cursors.push(area);

 const changed=initial.rows[2].map(c=>({...c,text:'Y'}));
 const next=deltaFrom(initial,{rows:[{index:2,cells:changed}]});
 paint(canvas,next,1.25);
 assert.deepEqual(clears.splice(0),[[0,60,30,30]]);
 assert.deepEqual(texts.splice(0),[[0,50],[12,50]]);
 assert.equal(cursors.length,0);

 const moved=deltaFrom(next,{cursor_row:3});
 paint(canvas,moved,1.25);
 assert.deepEqual(clears.splice(0),[[0,0,15,30],[0,90,15,30]]);
 assert.deepEqual(texts.splice(0),[[0,2],[0,74]]);
 assert.deepEqual(cursors.splice(0),[[.5,72.5,11,23]]);

 const hidden=deltaFrom(moved,{cursor_visible:false});
 paint(canvas,hidden,1.25);
 assert.deepEqual(clears.splice(0),[[0,90,15,30]]);
 assert.deepEqual(texts.splice(0),[[0,74]]);
 paint(canvas,deltaFrom(hidden,{pending_wrap:true,cursor_row:1}),1.25);
 assert.deepEqual([clears,texts,cursors],[[],[],[]]);
 assert.deepEqual(writes,[['width',30],['height',120]]);
});

test('distant edits and cursor moves preserve large gaps and repaint complete wide cells',()=>{
 const demoFrame=smallPaintFrame({cols:28,rows:1});
 const row=demoFrame.rows[0].slice();
 row[6]={...row[6],text:'界',width:2};
 row[7]={...row[7],text:' ',width:0};
 const initial=acceptFull(null,{...demoFrame,rows:[row],cursor_col:22});
 const {canvas,g}=observedCanvas();
 paint(canvas,initial,1.25);
 const clears=[],glyphs=[],cursors=[];
 g.clearRect=(...area)=>clears.push(area);
 g.fillText=(text,x)=>glyphs.push([text,x]);
 g.strokeRect=(...area)=>cursors.push(area);

 const changed=row.slice();
 changed[2]={...row[2],text:'Y'};
 changed[7]={...row[7],background:'#445566'};
 const next=deltaFrom(initial,{cursor_col:26,rows:[{index:0,cells:changed}]});
 paint(canvas,next,1.25);
 assert.deepEqual(clears.splice(0),[[30,0,90,30],[330,0,75,30]]);
 assert.deepEqual(glyphs.splice(0),[
  ['Y',24],['X',36],['X',48],['X',60],['界',72],
  ['X',264],['X',276],['X',288],['X',300],['X',312],
 ]);
 assert.deepEqual(cursors.splice(0),[[312.5,.5,11,23]]);

 paint(canvas,deltaFrom(next,{cursor_col:7}),1.25);
 assert.deepEqual(clears,[[90,0,30,30],[390,0,15,30]]);
 assert.deepEqual(glyphs,[['界',72],['X',312]]);
 assert.deepEqual(cursors,[[84.5,.5,11,23]]);
});

test('horizontal cell damage requires aligned backing pixels',()=>{
 const initial=smallPaintFrame({cols:4,rows:2});
 const changed=initial.rows[0].map((c,x)=>x===2?{...c,text:'Y'}:c);
 const next=deltaFrom(initial,{rows:[{index:0,cells:changed}]});
 for (const [scale,area,draws,cursor] of [
  [1.25,[30,0,15,30],['Y'],0],
  [1.125,[0,0,54,27],['X','X','Y','X'],1],
 ]) {
  const {canvas,g}=observedCanvas();
  paint(canvas,initial,scale);
  const clears=[],texts=[],cursors=[];
  g.clearRect=(...rect)=>clears.push(rect);
  g.fillText=text=>texts.push(text);
  g.strokeRect=(...rect)=>cursors.push(rect);
  paint(canvas,next,scale);
  assert.deepEqual(clears,[area]);
  assert.deepEqual(texts,draws);
  assert.equal(cursors.length,cursor);
 }
});

test('retained selection opacity is only reapplied on rows whose old pixels were cleared',()=>{
 const {canvas,g}=observedCanvas();
 const base=smallPaintFrame({cols:3,rows:4,cursor_visible:false});
 const selection=[{row:0,first:0,last:2},{row:1,first:1,last:3}];
 const overlays=[];
 g.fillRect=function(...area){if(this.fillStyle==='#78a8f46b')overlays.push(area);};
 g.clearRect=()=>{};
 paint(canvas,{...base,selection},1.5);
 assert.deepEqual(overlays.splice(0),[[0,0,24,24],[12,24,24,24]]);
 const rows=base.rows.slice();
 rows[1]=rows[1].map(c=>({...c,text:'Y'}));
 paint(canvas,{...base,selection,rows},1.5);
 assert.deepEqual(overlays,[[12,24,24,24]]);
});

test('fractional row damage clears aligned bands once, including short bottom bands',()=>{
 const owned={ownedOpaqueContext:true};
 const makeSurface=()=>{
  const clears=[],texts=[],cursors=[];
  const g={globalAlpha:1,globalCompositeOperation:'source-over',lineWidth:1,
   setTransform(){},save(){},restore(){},beginPath(){},rect(){},clip(){},fillRect(){},
   clearRect(...area){clears.push(area);},fillText(text){texts.push(text);},strokeRect(...area){cursors.push(area);}};
  return {canvas:{style:{},getContext:()=>g},g,clears,texts,cursors,
    reset(){clears.length=texts.length=cursors.length=0;}};
 };
 try {
  configureTerminalFont(null,{font_family:'monospace',font_size:14});
  const initial=smallPaintFrame({cols:4,rows:14});
  const edit=index=>({index,cells:initial.rows[index].map(c=>({...c,text:'Y'}))});
  const next=deltaFrom(initial,{cursor_row:3,rows:[edit(1),edit(12)]});
  const {canvas,clears,texts,cursors,reset}=makeSurface();
  paint(canvas,initial,1.25,undefined,owned);
  reset();
  paint(canvas,next,1.25,undefined,owned);
  assert.deepEqual(clears,[[0,0,50,95],[0,285,50,47]]);
  assert.equal(texts.join(''),'XXXXYYYYXXXXXXXXYYYYXXXX');
  assert.deepEqual(cursors,[[.5,57.5,9,18]]);
  reset();
  paint(canvas,deltaFrom(next,{pending_wrap:true}),1.25,undefined,owned);
  assert.deepEqual([clears,texts,cursors],[[],[],[]]);

  for(const [scale,rowsPerBand] of [[1.125,8],[1.25,4],[1.5,2],[1.75,4]]){
   paint(canvas,initial,scale,undefined,owned);
   reset();
   paint(canvas,deltaFrom(initial,{rows:[edit(5)]}),scale,undefined,owned);
   const height=rowsPerBand*19*scale;
   assert.deepEqual(clears,[[0,Math.floor(5/rowsPerBand)*height,40*scale,height]]);
   assert.equal(texts.length,4*rowsPerBand);
  }

  for(const [label,options,scale,change] of [
   ['shared context',undefined,1.25,()=>{}],
   ['unproven pitch',owned,1.2,()=>{}],
   ['shadow',owned,1.25,g=>{g.shadowBlur=1;}],
   ['blend',owned,1.25,g=>{g.globalCompositeOperation='copy';}],
  ]){
   const fallback=makeSurface();
   paint(fallback.canvas,initial,scale,undefined,options);
   fallback.reset();
   change(fallback.g);
   paint(fallback.canvas,next,scale,undefined,options);
   assert.deepEqual(fallback.clears,[[0,0,fallback.canvas.width,fallback.canvas.height]],label);
  }
 } finally { configureTerminalFont(null,{font_family:'monospace',font_size:18}); }
});

test('reset, fractional row edges and interrupted deltas fall back to a full repaint',()=>{
 const {canvas,g,writes}=observedCanvas();
 const initial=smallPaintFrame({cols:2,rows:4});
 const next=deltaFrom(initial,{cursor_row:2});
 paint(canvas,initial,1);
 const clears=[];
 g.clearRect=(...area)=>clears.push(area);
 const fill=g.fillText;
 g.fillText=()=>{throw new Error('interrupted');};
 assert.throws(()=>paint(canvas,next,1),/interrupted/);
 assert.deepEqual(clears.splice(0),[[0,0,12,24],[0,48,12,24]]);
 g.fillText=fill;
 paint(canvas,next,1);
 assert.deepEqual(clears.splice(0),[[0,0,24,96]]);

 clearPaint(canvas);
 paint(canvas,next,1);
 assert.deepEqual(clears.splice(0),[[0,0,24,96]]);
 paint(canvas,next,1.01);
 paint(canvas,deltaFrom(next,{cursor_row:3}),1.01);
 assert.deepEqual(clears,[[0,0,24,96],[0,0,24,96]]);
 assert.deepEqual(writes,[['width',24],['height',96],['width',24]]);
});

test('optional cursor color validates and repaints an otherwise empty delta',()=>{
 const raw={...demo(),cursor_visible:true,cursor_shape:'block'};
 const base=acceptFull(null,raw);
 assert.equal(base.cursor_color,undefined);
 for(const color of ['#123456','#AbCdEf']){
  assert.equal(acceptFull(null,{...raw,cursor_color:color}).cursor_color,color);
 }
 for(const cursor_color of [null,1,'red','#123','#11223344','url(x)']){
  assert.throws(()=>acceptFull(null,{...raw,cursor_color}),/cursor color/);
 }
 const colors=[];
 const g={setTransform(){},clearRect(){},scale(){},fillRect(){},save(){},beginPath(){},rect(){},clip(){},fillText(){},restore(){},strokeRect(){colors.push(this.strokeStyle);}};
 const canvas={style:{},getContext:()=>g};
 paint(canvas,base,1);
 assert.equal(colors.at(-1),'#9ac6ff');
 const next=acceptUpdate(base,{kind:'delta',frame:{...raw,base_revision:base.revision,
  revision:base.revision+1,rows:[],cursor_color:'#123456'}});
 assert.equal(next.rows[0],base.rows[0]);
 paint(canvas,next,1);
 assert.equal(colors.at(-1),'#123456');
 const reset=acceptUpdate(next,{kind:'delta',frame:{...raw,base_revision:next.revision,
  revision:next.revision+1,rows:[]}});
 paint(canvas,reset,1);
 assert.equal(colors.at(-1),'#9ac6ff');
});

test('local retained-row hints require the exact painted base and aligned unselected backing',()=>{
 const base=smallPaintFrame({cols:2,rows:4,cursor_visible:false});
 const next={...base,revision:base.revision+1,rows:[...base.rows.slice(1),base.rows[0]]};
 const hint={base,from:1,to:0,count:3};
 for(const scale of [1,1.25,1.1]){
  const {canvas,g}=observedCanvas();let copies=0;
  g.drawImage=()=>copies++;
  paint(canvas,base,scale);paint(canvas,next,scale,hint);
  assert.equal(copies,scale===1?1:0);
 }
 const {canvas,g}=observedCanvas();let copies=0;
 g.drawImage=()=>copies++;
 paint(canvas,base,1);
 paint(canvas,next,1,{...hint,base:{...base}});
 assert.equal(copies,0,'equal metadata cannot substitute another painted base');
 clearPaint(canvas);paint(canvas,next,1,hint);
 assert.equal(copies,0,'cleared paint state cannot satisfy a retained hint');
 const selected={...next,selection:[{row:0,first:0,last:1}]};
 paint(canvas,selected,1);
 paint(canvas,base,1,{base:selected,from:1,to:0,count:3});
 assert.equal(copies,0,'previous selection requires a full repaint');
});


test('owned aligned multi-span opaque paint skips clears with identical pixels and conservative fallbacks',()=>{
 const options={ownedOpaqueContext:true};
 const base=acceptFull(null,{...smallPaintFrame({cols:6,rows:8}),cursor_shape:'beam',cursor_col:1});
 const next=deltaFrom(base,{cursor_visible:false,rows:base.rows.map((row,index)=>({index,
  cells:row.map((cell,column)=>column===2?{...cell,text:'Y',background:'#552233'}:cell)}))});
 function model(){
  const {canvas,g}=observedCanvas();let scale=1,pixels=new Uint32Array(),clears=0,fail=false;
  Object.assign(g,{globalAlpha:1,globalCompositeOperation:'source-over',filter:'none',
   shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0});
  const ensure=()=>{if(pixels.length!==canvas.width*canvas.height)pixels=new Uint32Array(canvas.width*canvas.height);};
  const rect=(x,y,width,height,value)=>{
   ensure();
   for(let row=Math.max(0,Math.floor(y));row<Math.min(canvas.height,Math.ceil(y+height));row++)
    for(let column=Math.max(0,Math.floor(x));column<Math.min(canvas.width,Math.ceil(x+width));column++)
     pixels[row*canvas.width+column]=value;
  };
  g.setTransform=(a)=>{scale=a;};
  g.clearRect=(...bounds)=>{clears++;rect(...bounds,0);};
  g.fillRect=function(x,y,width,height){rect(x*scale,y*scale,width*scale,height*scale,
   (0xff000000|parseInt(this.fillStyle.slice(1),16))>>>0);};
  g.fillText=function(text,x,y){
   if(fail){fail=false;throw Error('fixture ink failure');}
   rect((x+1)*scale,(y+1)*scale,scale,scale,
    (0xff000000|(parseInt(this.fillStyle.slice(1),16)^text.charCodeAt(0)))>>>0);
  };
  return {canvas,g,pixels:()=>pixels,clears:()=>clears,fail:()=>{fail=true;}};
 }
 const baseline=model(),owned=model();
 paint(baseline.canvas,base,1);paint(owned.canvas,base,1,undefined,options);
 const before=baseline.clears(),ownedBefore=owned.clears();
 paint(baseline.canvas,next,1);paint(owned.canvas,next,1,undefined,options);
 assert.equal(baseline.clears()-before,8);
 assert.equal(owned.clears()-ownedBefore,0);
 assert.deepEqual(owned.pixels(),baseline.pixels(),'old cursor, glyphs and backgrounds are replaced exactly');
 for(const [label,configure,scale] of [
  ['alpha',g=>{g.globalAlpha=.5;},1],
  ['composite',g=>{g.globalCompositeOperation='copy';},1],
  ['filter',g=>{g.filter='blur(1px)';},1],
  ['shadow blur',g=>{g.shadowBlur=1;},1],
  ['shadow offset',g=>{g.shadowOffsetX=1;},1],
  ['fractional',()=>{},1.25],
 ]){
  const current=model();paint(current.canvas,base,scale,undefined,options);
  configure(current.g);const old=current.clears();
  paint(current.canvas,next,scale,undefined,options);
  assert.ok(current.clears()>old,label+' retains clearing');
 }
 const short=model();paint(short.canvas,base,1,undefined,options);
 const shortBefore=short.clears();
 paint(short.canvas,{...next,rows:next.rows.map(row=>row.slice(0,4))},1,undefined,options);
 assert.ok(short.clears()>shortBefore,'short rows must clear uncovered tails');
 owned.fail();
 assert.throws(()=>paint(owned.canvas,base,1,undefined,options),/fixture ink failure/);
 const failed=owned.clears();paint(owned.canvas,next,1,undefined,options);
 assert.ok(owned.clears()>failed,'failed paint requires full recovery clear');
});


test('main normal glyphs retain the initialized font while styled ink restores it',()=>{
 const writes=[],ink=[],stack=[];let font='10px sans-serif';
 const g={globalAlpha:1,setTransform(){},clearRect(){},beginPath(){},rect(){},clip(){},fillRect(){},
  get font(){return font;},set font(value){font=value;writes.push(value);},
  save(){stack.push({font,alpha:this.globalAlpha});},
  restore(){const saved=stack.pop();font=saved.font;this.globalAlpha=saved.alpha;},
  fillText(text){ink.push([text,font,this.globalAlpha]);}};
 const canvas={style:{},getContext:()=>g};
 const raw=smallPaintFrame({cols:8,rows:1,cursor_visible:false});
 const normal=raw.rows[0][0];
 const row=[{...normal,text:'A'},{...normal,text:'B',style:1},{...normal,text:'C'},
  {...normal,text:'D',style:2},{...normal,text:'E',style:16},{...normal,text:'F',style:3},
  {...normal,text:'界',width:2},{...normal,text:' ',width:0}];
 const initial=acceptFull(null,{...raw,rows:[row]});
 paint(canvas,initial,1);
 assert.deepEqual(writes,['18px monospace','bold 18px monospace','italic 18px monospace','italic bold 18px monospace']);
 assert.deepEqual(ink,[
  ['A','18px monospace',1],['B','bold 18px monospace',1],['C','18px monospace',1],
  ['D','italic 18px monospace',1],['E','18px monospace',.5],['F','italic bold 18px monospace',1],
  ['界','18px monospace',1],
 ]);
 assert.equal(stack.length,0);assert.equal(font,'18px monospace');
 writes.length=ink.length=0;
 paint(canvas,deltaFrom(initial,{rows:[{index:0,cells:row.map((cell,index)=>index===2?{...cell,text:'Z'}:cell)}]}),1);
 assert.deepEqual(writes,['18px monospace'],'a sparse normal repaint assigns the base font only once');
 assert.deepEqual(ink,[['Z','18px monospace',1]]);
});


test('default underlines retain glyph fillStyle while explicit and nullish colors preserve pixels',()=>{
 const foreground='#123456',background='#abcdef',writes=[],fills=[],strokes=[],clips=[],stack=[];
 let fill='',pixels;
 const rgb=color=>color.slice(1).match(/../g).map(value=>parseInt(value,16));
 const g={globalAlpha:1,setTransform(){},beginPath(){},clip(){},font:'18px monospace',
  get fillStyle(){return fill;},set fillStyle(value){fill=value;writes.push(value);},
  save(){stack.push([fill,this.globalAlpha]);},restore(){[fill,this.globalAlpha]=stack.pop();},
  rect(...bounds){clips.push(bounds);},clearRect(){pixels=new Uint32Array(canvas.width*canvas.height);},
  fillText(){},moveTo(){},quadraticCurveTo(){},
  stroke(){strokes.push([this.strokeStyle,this.globalAlpha]);},
  fillRect(x,y,width,height){
   fills.push([fill,this.globalAlpha,x,y,width,height]);
   const color=rgb(fill);
   for(let row=y;row<y+height;row++)for(let column=x;column<x+width;column++){
    const at=row*canvas.width+column,prior=pixels[at];
    const old=[prior>>>16,prior>>>8&255,prior&255];
    const next=color.map((value,index)=>Math.round(value*this.globalAlpha+old[index]*(1-this.globalAlpha)));
    pixels[at]=(next[0]<<16)|(next[1]<<8)|next[2];
   }
  }};
 const canvas={style:{},getContext:()=>g};
 const base=smallPaintFrame({cols:9,rows:1,cursor_visible:false,background});
 const cell={...base.rows[0][0],foreground};
 const row=[{...cell,text:'A',style:4},{...cell,text:'B',style:16|8|128,underline:'double'},
  {...cell,text:' ',underline:'curly'},{...cell,text:'C',underline:'single',underline_color:'#ff2200'},
  {...cell,text:'D',underline:'dotted',underline_color:0},
  {...cell,text:'E',underline:'dashed',underline_color:null},
  {...cell,text:'F',hyperlink_id:17},{...cell,text:'界',width:2,underline:'single'},
  {...cell,text:' ',width:0}];
 paint(canvas,{...base,rows:[row]},1);
 assert.equal(writes.length,11,'one background, eight foregrounds and two explicit underline colors');
 assert.equal(writes.filter(value=>value===foreground).length,8);
 assert.deepEqual(strokes,[[foreground,1]],'curly space underline inherits glyph foreground');
 const pixel=(x,y)=>pixels[y*canvas.width+x];
 assert.equal(pixel(1,21),0x123456);
 assert.equal(pixel(37,21),0xff2200);
 assert.equal(pixel(48,21),0x000000,'numeric zero is an explicit black color');
 assert.equal(pixel(60,21),0x123456,'null falls back to glyph foreground');
 assert.equal(pixel(73,21),0xabcdef,'OSC8 alone adds no permanent underline');
 assert.equal(pixel(107,21),0x123456,'wide underline covers both cells');
 assert.deepEqual(clips.at(-1),[84,0,24,24]);
 assert.ok(fills.some(([color,alpha,x,y])=>color===foreground&&alpha===.5&&x===12&&y===1));
 assert.ok(fills.some(([color,alpha,x,y])=>color===foreground&&alpha===.5&&x===12&&y===12));
 assert.equal(pixel(13,21),pixel(13,23),'dim double underline retains both stripes');
 assert.equal(stack.length,0);
});


test('main ink omits alpha-one assignments only for a neutral outer context',()=>{
 function fixture(outer){
  let alpha=outer,font='10px sans-serif';const writes=[],ink=[],decorations=[],stack=[];
  const g={setTransform(){},clearRect(){},beginPath(){},rect(){},clip(){},fillStyle:'#000000',
   get globalAlpha(){return alpha;},set globalAlpha(value){alpha=value;writes.push(value);},
   get font(){return font;},set font(value){font=value;},
   save(){stack.push([alpha,font,this.fillStyle]);},
   restore(){[alpha,font,this.fillStyle]=stack.pop();},
   fillText(text){ink.push([text,alpha]);},
   fillRect(x,y,w,h){if(y>0)decorations.push([alpha,x,y,w,h]);}};
  return {canvas:{style:{},getContext:()=>g},writes,ink,decorations,stack,alpha:()=>alpha};
 }
 const base=smallPaintFrame({cols:6,rows:1,cursor_visible:false}),normal=base.rows[0][0];
 const rows=[[{...normal,text:'A'},{...normal,text:'B',style:16},
  {...normal,text:'C'},{...normal,text:' ',style:4},
  {...normal,text:'界',width:2},{...normal,text:' ',width:0}]];
 for(const outer of [1,.75]){
  const view=fixture(outer);
  paint(view.canvas,{...base,rows},1);
  assert.deepEqual(view.ink,[['A',1],['B',.5],['C',1],['界',1]]);
  assert.deepEqual(view.writes,outer===1?[.5]:[1,.5,1,1,1]);
  assert.ok(view.decorations.some(([alpha,x,y])=>alpha===1&&x===36&&y===21));
  assert.equal(view.alpha(),outer,'the caller alpha survives normal and dim glyphs');
  assert.equal(view.stack.length,0);
 }
 const ordinary=fixture(1);
 paint(ordinary.canvas,base,1);
 assert.deepEqual(ordinary.writes,[],'an ordinary row performs zero alpha setters');
});


test('admitted sparse backgrounds reuse fillStyle across spans and preserve interleaved colors',()=>{
 const a='#173859',b='#552233';
 function draw(rows,cols,edits){
  const base=smallPaintFrame({cols,rows,cursor_visible:false,background:a});
  const changed=base.rows.map((row,index)=>({index,cells:row.map((cell,column)=>{
   const color=edits(index,column);
   return color?{...cell,text:'Y',background:color}:cell;
  })}));
  const next=deltaFrom(base,{rows:changed});
  const setters=[],fills=[],stack=[];let fill='',level=0;
  const g={globalAlpha:1,setTransform(){},clearRect(){},beginPath(){},rect(){},clip(){},fillText(){},
   get fillStyle(){return fill;},set fillStyle(value){fill=value;if(!level)setters.push(value);},
   save(){stack.push(fill);level++;},restore(){fill=stack.pop();level--;},
   fillRect(...bounds){if(!level)fills.push([fill,...bounds]);}};
  const canvas={style:{},getContext:()=>g};
  paint(canvas,base,1);
  g.fillStyle='#fedcba'; // Each paint must initialize its first actual background.
  setters.length=fills.length=0;
  paint(canvas,next,1);
  assert.equal(stack.length,0);
  return {setters,fills,fill};
 }
 const ordinary=draw(24,6,(_,column)=>column===2?a:null);
 assert.deepEqual(ordinary.setters,[a],'24 separated row fills select one repeated background');
 assert.deepEqual(ordinary.fills,Array.from({length:24},(_,row)=>[a,24,row*24,12,24]));
 const alternating=draw(8,6,(row,column)=>column===2?(row%2?b:a):null);
 assert.deepEqual(alternating.setters,Array.from({length:8},(_,row)=>row%2?b:a));
 const interleaved=draw(2,28,(row,column)=>column===1?(row?b:a):column===20?a:null);
 assert.deepEqual(interleaved.setters,[a,b,a]);
 assert.deepEqual(interleaved.fills,[[a,12,0,12,24],[a,240,0,12,24],[b,12,24,12,24],[a,240,24,12,24]]);
 assert.equal(interleaved.fill,a,'the final caller-visible style remains the last background');
});

function atlasModel(){
  let textureInk=0,texture;
  const document={fonts:{status:'loaded',addEventListener(){}},createElement(){
   texture=surface(false);
   return texture.canvas;
  }};
  function surface(main){
   let width=0,height=0,data=new Uint32Array(),scale=1,fill='#000000',font='10px sans-serif',alpha=1,clip=null,pending=null;
   const stack=[],draws=[];let nativeInk=0;
   const color=()=>((0xff000000|parseInt(fill.slice(1),16))>>>0);
   const rect=(x,y,w,h,value)=>{
    for(let row=Math.max(0,Math.floor(y));row<Math.min(height,Math.ceil(y+h));row++)
     for(let column=Math.max(0,Math.floor(x));column<Math.min(width,Math.ceil(x+w));column++)
      if(!clip||(column>=clip[0]&&column<clip[0]+clip[2]&&row>=clip[1]&&row<clip[1]+clip[3]))data[row*width+column]=value;
   };
   const g={globalCompositeOperation:'source-over',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
    lineWidth:1,getContextAttributes:()=>({willReadFrequently:false}),
    get globalAlpha(){return alpha;},set globalAlpha(value){alpha=value;},
    get fillStyle(){return fill;},set fillStyle(value){fill=value;},
    get font(){return font;},set font(value){font=value;},
    setTransform(value){scale=value;},clearRect(x,y,w,h){rect(x*scale,y*scale,w*scale,h*scale,0);},
    save(){stack.push([fill,font,alpha,clip]);},restore(){[fill,font,alpha,clip]=stack.pop();},
    beginPath(){pending=null;},rect(x,y,w,h){pending=[x*scale,y*scale,w*scale,h*scale];},clip(){clip=pending;},
    fillRect(x,y,w,h){rect(x*scale,y*scale,w*scale,h*scale,color());},
    fillText(text,x,y){if(main)nativeInk++;else textureInk++;
     rect((x+1)*scale,(y+1)*scale,scale,scale,color()^text.charCodeAt(0));
     if(text==='界')rect((x+14)*scale,(y+1)*scale,scale,scale,color());},
    drawImage(source,sx,sy,sw,sh,dx,dy,dw,dh){
     if(arguments.length===3){
      dx=sx;dy=sy;sx=sy=0;sw=dw=source.width;sh=dh=source.height;
     }
     assert.equal(sw,dw*scale);assert.equal(sh,dh*scale);
     assert.ok(sx>=0&&sy>=0&&sx+sw<=source.width&&sy+sh<=source.height);
     draws.push([sx,sy,sw,sh,dx,dy,dw,dh]);
     const pixels=source===canvas?source.words().slice():source.words();
     for(let row=0;row<sh;row++)for(let column=0;column<sw;column++)
      rect(dx*scale+column,dy*scale+row,1,1,pixels[(sy+row)*source.width+sx+column]);
    }};
   const canvas={style:{},ownerDocument:document,getContext:()=>g,words:()=>data,
    get width(){return width;},set width(value){width=value;data=new Uint32Array(width*height);},
    get height(){return height;},set height(value){height=value;data=new Uint32Array(width*height);}};
   return {canvas,g,draws,words:()=>data,ink:()=>nativeInk};
  }
  return {...surface(true),textureInk:()=>textureInk,loseTexture(){texture.g.isContextLost=()=>true;}};
}

test('owned opaque small edits replace old ink without a preliminary clear',()=>{
 const options={ownedOpaqueContext:true};
 const base=smallPaintFrame({cols:28,rows:9,cursor_visible:false});
 function edit(lines,two=false){
  const rows=base.rows.slice(0,lines).map((row,index)=>{
   const cells=row.slice();
   cells[1]={...row[1],text:' ',background:'#332211'};
   if(two){
    cells[19]={...row[19],text:'界',width:2};
    cells[20]={...row[20],text:' ',width:0,background:'#335577'};
   }
   return {index,cells};
  });
  return deltaFrom(base,{rows});
 }
 function check(next,scale,opts,paper){
  const view=atlasModel(),reference=atlasModel();
  if(paper)for(const h of [view,reference])setTerminalPaper(h.canvas,paper);
  paint(view.canvas,base,scale,undefined,opts);
  const clear=view.g.clearRect;
  let clears=0;
  view.g.clearRect=(...args)=>{clears++;clear(...args);};
  paint(view.canvas,next,scale,undefined,opts);
  paint(reference.canvas,next,scale);
  assert.deepEqual(view.words(),reference.words(),'incremental pixels agree with a full draw');
  return clears;
 }
 for(const scale of [1,2]){
  for(const count of [1,3,7])assert.equal(check(edit(count),scale,options),0);
  const split=edit(2,true);
  assert.equal(check(split,scale,options),0);
  assert.equal(check(split,scale,undefined),4,'shared canvas keeps each clear');
  assert.equal(check(split,scale,options,'#112233'),4,'small wallpaper edits still clear old glyphs');
 }
});

test('viewport translations clip either edge and replace the exposed dirty spans',()=>{
 const owner={session:'scroll',epoch:1},options={ownedOpaqueContext:true,cursorLayer:true};
 const stamp={version:9,session:owner.session,epoch:'1',resource_generation:'1',layout:'1',revision:'1',screen:'primary',
  cursor_col:0,cursor_row:0,cursor_shape:'block',cursor_visible:false,pending_wrap:false};
 const cell=(text,width=1)=>({text,width,style:0,foreground:'#ffffff',background:'#112233'});
 const rows=Array.from({length:5},(_,y)=>({wrapped:false,cells:Array.from({length:16},(_,x)=>
  x===4?cell('界',2):x===5?cell(' ',0):cell(String(y)))}));
 const base=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols:16,rows}),owner);
 function scroll({reverse=false,scale=1,software=false,opts=options,paper,short=false,scattered=false,uneven=false,lines=1}={}){
  const move={from:reverse?0:lines,to:reverse?lines:0,count:rows.length-lines-(short?1:0)};
  const edits=Array.from({length:lines},(_,i)=>{
   const index=reverse?i:move.count+i,cells=rows[index].cells.slice();
   cells[4]=cell(' ');cells[5]=cell(String.fromCharCode(65+i));
   if(uneven&&i===1)cells[3]=cell('!');
   if(scattered&&i===0)cells[15]=cell('!');
   return {index,row:{wrapped:false,cells}};
  });
  const frame=acceptChannelFrame(base,JSON.stringify({kind:'delta',stamp:{...stamp,revision:'2'},
   base_revision:'1',moves:[move],rows:edits}),owner);
  const h=atlasModel(),reference=atlasModel(),copies=[],clears=[];
  for(const view of [h,reference]){
   view.g.getContextAttributes=()=>({willReadFrequently:software});
   if(paper)setTerminalPaper(view.canvas,paper);
  }
  paint(h.canvas,base,scale,undefined,opts);
  const {drawImage,clearRect}=h.g;
  h.g.drawImage=(source,...args)=>{if(source===h.canvas)copies.push(args);drawImage(source,...args);};
  h.g.clearRect=(...args)=>{clears.push(args);clearRect(...args);};
  paint(h.canvas,frame,scale,undefined,opts);
  paint(reference.canvas,frame,scale,undefined,opts);
  assert.deepEqual(h.words(),reference.words());
  return {copies,clears};
 }
 for(const reverse of [false,true])for(const lines of [1,2,3,4]){
  assert.deepEqual(scroll({reverse,lines}),{copies:[[0,lines*(reverse?24:-24)]],clears:[]});
  const high=scroll({reverse,lines,scale:2});
  assert.equal(high.copies[0].length,8,'HiDPI keeps the bounded copy');
  assert.deepEqual(high.clears,[],'opaque cells replace the exposed spans');
  const paper=scroll({reverse,lines,scale:2,paper:'#112233'});
  assert.deepEqual(paper.copies,high.copies);
  assert.deepEqual(paper.clears,[[96,reverse?0:(5-lines)*48,48,lines*48]]);
 }
 assert.deepEqual(scroll({paper:'#112233',lines:4,uneven:true}).clears,
  [[48,24,24,24],[36,48,36,24],[48,72,24,48]],'wallpaper clears stop at each change of edge');
 for(const settings of [{short:true},{short:true,lines:2},{scattered:true},{scattered:true,lines:3},
   {software:true},{scale:2,short:true,lines:2},{paper:'#112233',reverse:true,lines:2,software:true},
   {opts:{cursorLayer:true}},{opts:{ownedOpaqueContext:true}},{paper:'#112233'}]){
  const {copies,clears}=scroll(settings);
  assert.equal(copies[0].length,8);
  assert.equal(clears.length,(settings.lines??1)+(settings.scattered?1:0));
 }
});

test('owned neutral atlas blits join adjacent narrow and wide tiles without crossing source rows',()=>{
 const model=atlasModel;
 function admitted(text,wide=false){
  const raw=smallPaintFrame({cols:80,rows:8,cursor_visible:false});
  const rows=raw.rows.map(row=>row.map((cell,index)=>({...cell,text:text[index]})));
  if(wide){rows[0][5]={...rows[0][5],text:'界',width:2};rows[0][6]={...rows[0][6],text:' ',width:0};}
  return acceptFull(null,{...raw,rows});
 }
 const options={ownedOpaqueContext:true},pattern='0123456789ABCDEF'.repeat(5);
 for(const [text,expected]of [[pattern,40],['INFO worker=01234567 step=abcdefgh status=ready '.repeat(2).slice(0,80),280]]){
  const frame=admitted(text),shared=model(),owned=model();
  paint(shared.canvas,frame,1);paint(owned.canvas,frame,1,undefined,options);
  assert.equal(owned.draws.length,expected);assert.ok(owned.draws.length<shared.draws.length);
  assert.deepEqual(owned.words(),shared.words());assert.equal(owned.textureInk(),shared.textureInk());
  assert.equal(owned.ink(),0);
 }
 const frame=admitted(pattern),shared=model(),owned=model();
 paint(shared.canvas,frame,2);paint(owned.canvas,frame,2,undefined,options);
 shared.draws.length=owned.draws.length=0;
 const alphabet='0123456789ABCDEF';
 const next=deltaFrom(frame,{rows:[{index:0,cells:frame.rows[0].map((cell,index)=>({...cell,text:alphabet[(index+1)%16]}))}]});
 paint(shared.canvas,next,2);paint(owned.canvas,next,2,undefined,options);
 assert.equal(shared.draws.length,80);assert.equal(owned.draws.length,6);
 assert.deepEqual(owned.words(),shared.words());assert.equal(owned.textureInk(),16,'warm strips add no texture ink');
 const wide=admitted(pattern,true),wideShared=model(),wideOwned=model();
 paint(wideShared.canvas,wide,1);paint(wideOwned.canvas,wide,1,undefined,options);
 assert.deepEqual(wideOwned.words(),wideShared.words());
 assert.deepEqual(wideOwned.draws[0],[0,0,192,24,0,0,192,24],'one strip includes both sides of the wide glyph');
 for(const [label,configure,scale]of [
  ['fractional',()=>{},1.25],['filter',g=>{g.filter='blur(1px)';},1],
  ['shadow',g=>{g.shadowOffsetX=1;},1],['alpha',g=>{g.globalAlpha=.75;},1],
  ['composite',g=>{g.globalCompositeOperation='copy';},1],
 ]){
  const baseline=model(),candidate=model();configure(baseline.g);configure(candidate.g);
  paint(baseline.canvas,frame,scale);paint(candidate.canvas,frame,scale,undefined,options);
  assert.deepEqual(candidate.draws,baseline.draws,label+' retains individual/native fallback draws');
  assert.deepEqual(candidate.words(),baseline.words());
 }
 const repeated=admitted('X'.repeat(80)),repeatedCanvas=model();
 paint(repeatedCanvas.canvas,repeated,1,undefined,options);
 assert.equal(repeatedCanvas.draws.length,640,'one repeated tile cannot form a contiguous source strip');
 const noisy=acceptFull(null,{...frame,rows:frame.rows.map((row,y)=>row.map((cell,x)=>({...cell,
  foreground:'#'+(y*80+x).toString(16).padStart(6,'0')})))});
 const noisyCanvas=model();paint(noisyCanvas.canvas,noisy,1,undefined,options);
 assert.equal(noisyCanvas.draws.length,0);assert.equal(noisyCanvas.ink(),640,'unique colors retain native ink fallback');
 const tiny=smallPaintFrame({cols:8,rows:1,cursor_visible:false}),tinyCanvas=model();
 paint(tinyCanvas.canvas,tiny,1,undefined,options);
 assert.equal(tinyCanvas.draws.length,0);assert.equal(tinyCanvas.ink(),8);
});

test('active 1x scroll reuses complete mixed-width rows only from a matching default atlas',()=>{
 const owner={session:'warm',epoch:1};
 const stamp={version:9,session:'warm',epoch:'1',resource_generation:'1',layout:'1',revision:'1',screen:'primary',
  cursor_col:0,cursor_row:7,cursor_shape:'block',cursor_visible:false,pending_wrap:false};
 const row=shift=>({wrapped:false,cells:Array.from({length:80},(_,x)=>{
  const text='ABCD界 文 EFGHIJKL'[(x+shift)%16];
  return {text,width:text===' '?0:/[界文]/.test(text)?2:1,style:0,foreground:'#ffffff',
   background:text===' '?'#aabbcc':'#112233'};
 })});
 const base=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols:80,rows:Array(8).fill(row(0))}),owner);
 const moved=exposed=>acceptChannelFrame(base,JSON.stringify({kind:'delta',stamp:{...stamp,revision:'2'},
  base_revision:'1',moves:[{from:1,to:0,count:7}],rows:[{index:7,row:exposed}]}),owner);
 const after=moved(row(8)),options={ownedOpaqueContext:true,cursorLayer:true};
 function scroll(setup=()=>{},frame=after,opts=options){
  const h=atlasModel();
  paint(h.canvas,base,1,undefined,opts);
  h.draws.length=0;
  setup(h.g,h.canvas.ownerDocument);
  paint(h.canvas,frame,1,undefined,opts);
  assert.equal(h.textureInk(),14,'small paints never grow the atlas');
  return h;
 }
 const fast=scroll();
 assert.equal(fast.ink(),0);
 assert.deepEqual(fast.draws.map(draw=>draw[2]),[960,96,192,192,192,192,96]);
 for(const [setup,opts] of [
  [g=>{g.getContextAttributes=()=>({willReadFrequently:true});}],[g=>{delete g.getContextAttributes;}],
  [g=>{g.shadowBlur=1;}],[g=>{g.filter='blur(1px)';}],[(g,doc)=>{doc.fonts.status='loading';}],
  [(g,doc)=>{doc.documentElement={lang:'ja'};}],[()=>{},{ownedOpaqueContext:true}],[()=>{},{cursorLayer:true}],
 ]){
  const fallback=scroll(setup,after,opts);
  assert.equal(fallback.draws.length,1);
  assert.equal(fallback.ink(),70);
  assert.deepEqual(fast.words(),fallback.words());
 }
 const missing=row(8);
 missing.cells[79].background='#efabcd';
 assert.equal(scroll(undefined,moved(missing)).ink(),70,'tiny atlases cannot mix native and cached ink');
});

test('a single active edit reuses plain warm tiles inside the dirty span only',()=>{
 const owner={session:'edit',epoch:1},options={ownedOpaqueContext:true,cursorLayer:true};
 const stamp={version:9,session:owner.session,epoch:'1',resource_generation:'1',layout:'1',revision:'1',screen:'primary',
  cursor_col:0,cursor_row:7,cursor_shape:'block',cursor_visible:false,pending_wrap:false};
 function edit({opts=options,scale=1,software=false,cold=0,tiny=false,style=0,
                scatter=false,lost=false,length=40,decorated=false,lines=1}={}){
  const cell=(text,width=1)=>({text,width,style,foreground:'#ffffff',background:'#112233'});
  const content=tiny?Array(40).fill(cell('X')):[...Array.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ',t=>cell(t)),
   cell('界',2),cell(' ',0),cell('e\u0301'),cell('!')];
  const line={wrapped:false,cells:[...Array(20).fill(cell('A')),...content,...Array(20).fill(cell('B'))]};
  if(decorated){
   line.cells[30].style=1;
   line.cells[42].underline='double';
   line.cells[56].style=16; // wide glyph and its continuation
   line.cells[58].style=8;  // combining cluster
  }
  const old={...line,cells:line.cells.slice()};
  old.cells.fill(cell(' '),20,20+length);
  const base=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols:80,
   rows:[...Array(8-lines).fill(line),...Array(lines).fill(old)]}),owner);
  const changed={...line,cells:line.cells.slice()};
  changed.cells.fill(cell('?'),20,20+cold);
  if(scatter)changed.cells[75]=cell('A');
  const after=acceptChannelFrame(base,JSON.stringify({kind:'delta',stamp:{...stamp,revision:'2'},
   base_revision:'1',rows:Array.from({length:lines},(_,i)=>({index:8-lines+i,row:changed}))}),owner);
  const h=atlasModel();
  paint(h.canvas,base,scale,undefined,opts);
  let queries=0;
  h.g.getContextAttributes=()=>{queries++;return {willReadFrequently:software};};
  const warmed=h.textureInk();
  if(lost)h.loseTexture();
  h.draws.length=0;
  paint(h.canvas,after,scale,undefined,opts);
  assert.equal(h.textureInk(),warmed,'an edit never repacks the texture');
  return {...h,queries};
 }
 for(const cold of [0,1,9]){
  const fast=edit({cold}),fallback=edit({cold,software:true});
  assert.deepEqual(fast.words(),fallback.words());
  assert.equal(fast.ink(),cold);
  assert.equal(fallback.ink(),39);
  assert.ok(fast.draws.length>0&&fast.draws.length<8);
  for(const [,,,,x,y,width] of fast.draws){
   assert.equal(y,7*24);
   assert.ok(x>=(20+cold)*12&&x+width<=60*12);
  }
 }
 for(const settings of [{lost:true},{opts:{ownedOpaqueContext:true}},{opts:{cursorLayer:true}},
   {style:1},{tiny:true},{length:15},{cold:10}]){
  assert.equal(edit(settings).draws.length,0,'native fallback for '+JSON.stringify(settings));
  if(settings.tiny)assert.equal(edit({scale:2,cold:1,...settings}).ink(),1,'2x raises the atlas above the pixel cutoff');
  else assert.equal(edit({scale:2,cold:1,...settings}).draws.length,0);
 }
 const scatter=edit({scatter:true});
 assert.equal(scatter.ink(),1,'a short native suffix leaves the long mixed-width span cached');
 assert.deepEqual(scatter.words(),edit({scatter:true,software:true}).words());
 assert.equal(edit({scale:2,scatter:true,cold:1}).draws.length,0);
 const cached=edit({scale:2,style:1});
 assert.equal(cached.ink(),0);
 assert.equal(cached.queries,0,'complete 2x hits skip the mixed ink checks');
 const mixed=edit({scale:2,cold:9});
 assert.equal(mixed.ink(),9);
 assert.equal(mixed.queries,1,'only the first miss checks the canvas');
 assert.deepEqual(mixed.words(),edit({scale:2,cold:9,software:true}).words());
 for(const cold of [0,5]){
  const marked=edit({decorated:true,cold});
  assert.equal(marked.ink(),cold+4,'cached styles stay native alongside new glyphs');
  assert.deepEqual(marked.words(),edit({decorated:true,cold,software:true}).words());
  for(const [,,,,x,,width] of marked.draws){
   for(const col of [30,42,56,57,58])assert.ok(x+width<=col*12||x>col*12,'a strip cannot cross styled ink');
  }
 }
 assert.equal(edit({decorated:true,cold:6}).ink(),39,'styled glyphs count against the per-span hit ratio');
 assert.equal(edit({decorated:true,cold:4,lines:2}).ink(),16,'two rows share the native ink budget');
 assert.equal(edit({decorated:true,cold:5,lines:2}).ink(),78,'too many native glyphs across the update');
 assert.equal(edit({decorated:true,scale:2}).ink(),0,'complete 2x hits still use the atlas');
 assert.equal(edit({decorated:true,scale:2,cold:1}).ink(),39,'2x still falls back when mixing styles and misses');
});

test('warm glyph slots reset only the damaged cells, including short edits and blanks',t=>{
 const options={ownedOpaqueContext:true,cursorLayer:true};
 const raw=smallPaintFrame({cols:80,rows:8,cursor_visible:false});
 const alphabet='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz+-';
 const line=raw.rows[0].map((cell,x)=>({...cell,text:alphabet[x%64]}));
 const base=acceptFull(null,{...raw,rows:Array(8).fill(line)});
 const cells=line.slice();
 cells[0]={...line[0],text:'!'};
 for(let x=30;x<62;x++)cells[x]=line[(x+7)%64];
 cells[40]={...line[40],text:' '};
 cells[61]={...line[61],text:'?'};
 const next=deltaFrom(base,{rows:[{index:7,cells}]});
 const fast=atlasModel(),reference=atlasModel();
 paint(reference.canvas,next,1);
 paint(fast.canvas,base,1,undefined,options);
 fast.draws.length=0;
 const {fill,subarray}=Uint16Array.prototype;
 let cleared=0,views=0;
 t.mock.method(Uint16Array.prototype,'fill',function(value,start=0,end=this.length){
  cleared+=end-start;
  return fill.call(this,value,start,end);
 });
 t.mock.method(Uint16Array.prototype,'subarray',function(...args){
  views++;
  return subarray.apply(this,args);
 });
 paint(fast.canvas,next,1,undefined,options);
 assert.deepEqual(fast.words(),reference.words(),'an old glyph cannot survive in a skipped slot');
 assert.equal(fast.ink(),2,'short prefix and trailing miss draw natively');
 assert.ok(fast.draws.length>0);
 assert.ok(cleared<=33,'a small edit must not clear the entire 640-cell grid');
 assert.equal(views,0);
});

for(const scale of [1,2])test(`active ${scale}x edits share a miss budget across different column ranges`,()=>{
 const raw=smallPaintFrame({cols:80,rows:8,cursor_visible:false});
 const alphabet='0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz+-';
 const line=raw.rows[0].map((cell,x)=>({...cell,text:alphabet[x%64]}));
 const base=acceptFull(null,{...raw,rows:Array(8).fill(line)});
 function edit(spans,software=false){
  const h=atlasModel(),options={ownedOpaqueContext:true,cursorLayer:true};
  h.g.getContextAttributes=()=>({willReadFrequently:software});
  paint(h.canvas,base,scale,undefined,options);
  h.draws.length=0;
  const rows=[];
  for(const [index,first,length,cold] of spans){
   if(rows.at(-1)?.index!==index)rows.push({index,cells:line.slice()});
   const {cells}=rows.at(-1);
   for(let x=first;x<first+length;x++)cells[x]=x<first+cold?{...cells[x],text:'?'}:line[(x+7)%64];
  }
  paint(h.canvas,deltaFrom(base,{rows}),scale,undefined,options);
  assert.equal(h.textureInk(),64,'edits cannot grow the atlas');
  return h;
 }
 const consecutive=[[2,0,64,6],[3,11,32,6],[4,39,16,4]];
 const disjoint=[[2,0,32,6],[2,40,32,6],[6,39,16,4]];
 for(const [ranges,native,expected] of [
  [consecutive,112,16],
  [[consecutive[0],consecutive[2]],80,scale===1?10:80],
  [disjoint,80,scale===1?16:80],
  [[consecutive[0],[3,11,15,0]],79,scale===1?21:79],
  [[disjoint[0],[2,40,15,1]],47,scale===1?21:47],
  // Keep the four native glyphs between the long runs even when each
  // glyph is already in the atlas. Neither short run uses the miss budget.
  [[[2,0,1,1],[2,5,32,8],[2,41,4,0],[2,49,16,4],[4,0,16,4]],69,scale===1?21:69],
 ]){
  const fast=edit(ranges),fallback=edit(ranges,true);
  assert.equal(fast.ink(),expected);
  assert.equal(fallback.ink(),native);
  assert.deepEqual(fast.words(),fallback.words());
  for(const [,,,,x,y,width] of fast.draws){
   assert.ok(ranges.some(([index,first,length,cold])=>length>=16&&y===index*24&&
    x>=(first+cold)*12&&x+width<=(first+length)*12),'blits stay within one edited span');
  }
 }
 for(const spans of [
  [[2,0,64,7],...consecutive.slice(1)], // seventeenth miss
  [consecutive[0],[3,11,32,9]],         // too few hits on the second row
  [[2,0,15,1],[2,40,15,1]],            // no eligible spans
  [[2,0,32,7],...disjoint.slice(1)],    // same budget across gaps
  [disjoint[0],[2,40,32,9]],            // too few hits in the second span
  [[2,0,1,0],[2,40,16,5]],             // a short hit cannot offset a long miss
 ])assert.equal(edit(spans).draws.length,0);
});

// At 12 px, a 16-column atlas and a 16×8 terminal can both be exactly
// 128×128. Warm the shared atlas on a larger grid before the small edit.
function boundaryInk(tileRows,cols,rows,{scroll=false,lines=1,scale=1,miss=scroll}){
 const h=atlasModel(),owner={session:'edge',epoch:1},options={ownedOpaqueContext:true,cursorLayer:true};
 const stamp={version:9,session:owner.session,epoch:'1',resource_generation:'1',layout:'1',revision:'1',screen:'primary',
  cursor_col:0,cursor_row:0,cursor_shape:'block',cursor_visible:false,pending_wrap:false};
 const cell=text=>({text,width:1,style:0,foreground:'#ffffff',background:'#112233'});
 const line=(length,y)=>({wrapped:false,cells:Array.from({length},(_,x)=>
  cell(y<0?' ':String.fromCodePoint(0x400+(y%tileRows)*16+x%16)))});
 const snapshot=(cols,rows)=>acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols,rows}),owner);
 const draw=h.g.drawImage;
 let atlas;
 h.g.drawImage=(source,...args)=>{
  if(source!==h.canvas)atlas=[source.width,source.height];
  draw(source,...args);
 };
 configureTerminalFont(h.canvas.ownerDocument,{font_family:'monospace',font_size:12});
 try{
  const show=frame=>paint(h.canvas,frame,scale,undefined,options);
  show(snapshot(16,Array.from({length:40},(_,y)=>line(16,y))));
  assert.deepEqual(atlas,[128*scale,(tileRows+1)*16*scale],'one spare atlas row');
  const base=snapshot(cols,Array.from({length:rows},()=>line(cols,-1)));
  show(base);
  assert.equal(h.canvas.width*h.canvas.height,cols*rows*128*scale*scale);
  const row=line(cols,0);
  if(miss)row.cells[0]=cell('?');
  const before=h.ink();
  show(acceptChannelFrame(base,JSON.stringify({kind:'delta',stamp:{...stamp,revision:'2'},base_revision:'1',
   ...(scroll&&{moves:[{from:1,to:0,count:rows-1}]}),
   rows:Array.from({length:lines},(_,i)=>({index:rows-lines+i,row}))}),owner));
  return h.ink()-before;
 }finally{configureTerminalFont(h.canvas.ownerDocument,{font_family:'monospace',font_size:18});}
}

test('a 128×128 atlas cannot mix its ink with a larger active canvas',()=>{
 for(const scroll of [false,true]){
  assert.equal(boundaryInk(7,16,9,{scroll}),16);
  assert.equal(boundaryInk(8,16,9,{scroll}),scroll?1:0);
 }
});

test('a 128×128 active canvas cannot mix its ink with a larger atlas',()=>{
 for(const scroll of [false,true]){
  assert.equal(boundaryInk(8,16,8,{scroll}),16);
  assert.equal(boundaryInk(8,43,3,{scroll}),scroll?1:0,'129 cells exceed the cutoff by one cell');
 }
});

test('consecutive edits keep the WebKit cutoff for both surfaces',()=>{
 assert.equal(boundaryInk(7,16,9,{lines:3}),48);
 assert.equal(boundaryInk(8,16,8,{lines:3}),48);
 assert.equal(boundaryInk(8,43,3,{lines:3}),0);
});

test('2x edits with one new glyph require both surfaces above 16,384 physical pixels',()=>{
 const twoLines={scale:2,lines:2,miss:true};
 assert.equal(boundaryInk(1,16,3,twoLines),32,'the atlas is exactly 256×64');
 assert.equal(boundaryInk(2,16,2,twoLines),32,'the active canvas is exactly 256×64');
 assert.equal(boundaryInk(2,17,2,twoLines),2);
 assert.equal(boundaryInk(2,33,1,{scale:2,miss:true}),1);
});

test('active scrolling draws isolated misses natively without joining strips across them',()=>{
 const owner={session:'partial',epoch:1};
 const stamp={version:9,session:owner.session,epoch:'1',resource_generation:'1',layout:'1',revision:'1',screen:'primary',
  cursor_col:0,cursor_row:7,cursor_shape:'block',cursor_visible:false,pending_wrap:false};
 const options={ownedOpaqueContext:true,cursorLayer:true};
 function scroll({scale=1,software=false,style=0,cold=1,compact=false,lines=1,partial=false,lost=false,cachedRows=0,
  styleCells=1,sparseFirst=false}={}){
  const row=()=>({wrapped:false,cells:[...'0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ界 文 '.repeat(2)].map((text,x)=>({
   text,style:x>0&&x<=styleCells?style:0,width:text===' '?0:/[界文]/.test(text)?2:1,foreground:'#ffffff',
   background:text===' '?'#aabbcc':'#112233',
  }))});
  const previous=row();
  for(const cell of previous.cells){cell.text='?';cell.width=1;}
  const base=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols:80,
   rows:[...Array(8-lines).fill(row()),...Array(lines).fill(previous)]}),owner);
  const line=row();
  for(let x=0;x<cold;x++)line.cells[x].text='!';
  line.cells[36].text='海';
  if(compact)for(let x=8;x<78;x++)line.cells[x]={...line.cells[x],text:' ',width:1};
  line.cells[79].background='#efabcd';
  if(partial)line.cells[0].text='?';
  const edits=Array.from({length:lines},(_,i)=>({index:8-lines+i,row:i===lines-1?line:row()}));
  for(const edit of edits.slice(cachedRows,-1))edit.row.cells[2].text='!';
  if(cachedRows===lines)edits.at(-1).row=row();
  if(sparseFirst)for(const cell of edits[0].row.cells.slice(3)){cell.text=' ';cell.width=1;}
  const after=acceptChannelFrame(base,JSON.stringify({kind:'delta',stamp:{...stamp,revision:'2'},
   base_revision:'1',moves:[{from:lines,to:0,count:8-lines}],rows:edits}),owner);
  const h=atlasModel();
  h.g.getContextAttributes=()=>({willReadFrequently:software});
  paint(h.canvas,base,scale,undefined,options);
  const warmed=h.textureInk();
  if(lost)h.loseTexture();
  h.draws.length=0;
  h.layoutChecks=0;
  h.canvas.closest=()=>{h.layoutChecks++;return null;};
  paint(h.canvas,after,scale,undefined,options);
  assert.equal(h.textureInk(),warmed,'partial reuse cannot append to the atlas');
  return h;
 }
 for(const scale of [1,2]){
  const fast=scroll({scale}),native=scroll({scale,software:true});
  assert.equal(native.ink(),76);
  assert.equal(fast.ink(),3,'only a new symbol, wide glyph and trailing color need fresh ink');
  assert.deepEqual(fast.words(),native.words());
  assert.ok(fast.draws.length<12,'the other tiles still join into strips');
  for(const [,,,,x,,width] of fast.draws.slice(1)){
   for(const col of [0,36,37,78,79])assert.ok(x+width<=col*12||x>col*12,'never overpaint a miss');
  }
  const burst=scroll({scale,lines:3}),fallback=scroll({scale,lines:3,software:true});
  assert.equal(fallback.ink(),228);
  assert.equal(burst.ink(),5,'three complete rows need only the five new glyphs');
  assert.deepEqual(burst.words(),fallback.words());
 }
 assert.equal(scroll({lines:3,cold:3,compact:true}).ink(),161,'each row must independently qualify');
 assert.equal(scroll({lines:2,partial:true}).ink(),151,'partial rows disable mixed multi-line ink');
 assert.equal(scroll({lines:3,cold:12}).ink(),16,'a band may include sixteen misses');
 assert.equal(scroll({lines:3,cold:13}).ink(),228,'the seventeenth miss across the band cancels reuse');
 assert.equal(scroll({lost:true}).ink(),76,'lost atlas storage disables direct position reuse');
 for(const style of [1,2,8,16]){
  const mixed=scroll({style}),native=scroll({style,software:true});
  assert.equal(mixed.ink(),4,'the styled glyph and three misses use native ink');
  assert.deepEqual(mixed.words(),native.words());
  assert.equal(scroll({style,scale:2}).ink(),76,'mixed styled 2x rows keep their native fallback');
  assert.equal(scroll({style,lines:3,cachedRows:3}).ink(),0,'fully cached styled bands keep their original tiles');
 }
 const late=scroll({style:1,lines:3,cachedRows:2});
 assert.equal(late.layoutChecks,1,'a late miss does not restart glyph planning');
 assert.equal(late.ink(),6,'a late miss returns all three styled glyphs to native ink');
 assert.deepEqual(late.words(),scroll({style:1,lines:3,cachedRows:2,software:true}).words());
 assert.equal(scroll({style:1,lines:3,cachedRows:2,sparseFirst:true}).ink(),155,'a late miss checks the earlier sparse row');
 assert.equal(scroll({style:1,lines:3,cachedRows:3,sparseFirst:true}).ink(),0,'the sparse row remains eligible on a full hit');
 assert.equal(scroll({style:1,lines:3,cachedRows:3,styleCells:20}).ink(),0,'fully cached styles may exceed the native budget');
 assert.equal(scroll({style:1,lines:3,cachedRows:2,styleCells:9}).ink(),228,'a late miss rejects an over-budget prefix');
 assert.equal(scroll({style:1,lines:3,cold:10}).ink(),16,'a styled miss is counted only once');
 assert.equal(scroll({style:1,lines:3,cold:11}).ink(),228,'the style budget applies across all rows');
 assert.equal(scroll({style:1,compact:true}).ink(),9,'a styled hit cannot inflate the mixed hit ratio');
 assert.equal(scroll({cold:18}).ink(),76,'a cold prefix bounds extra cache probes');
 assert.equal(scroll({cold:3,compact:true}).ink(),9,'few ink hits amid blanks keep the native path');
});

test('owned neutral background bands merge only adjacent complete spans with identical background patterns',()=>{
 function model(alpha=1){
  let pixels=new Uint32Array(),scale=1;const fills=[];
  const canvas={width:0,height:0,style:{},getContext:()=>g};
  const g={globalAlpha:alpha,globalCompositeOperation:'source-over',filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,
   setTransform(value){scale=value;},
   clearRect(x,y,w,h){
    if(pixels.length!==canvas.width*canvas.height)pixels=new Uint32Array(canvas.width*canvas.height);
    const left=x*scale,right=(x+w)*scale;
    for(let row=y*scale;row<(y+h)*scale;row++)pixels.fill(0,row*canvas.width+left,row*canvas.width+right);
   },
   fillRect(x,y,w,h){fills.push([x,y,w,h]);const color=parseInt(this.fillStyle.slice(1),16);
    for(let row=y*scale;row<(y+h)*scale;row++)for(let column=x*scale;column<(x+w)*scale;column++){
     const at=row*canvas.width+column,previous=pixels[at];let result=0;
     for(const shift of [0,8,16])result|=Math.round(((color>>>shift)&255)*this.globalAlpha+((previous>>>shift)&255)*(1-this.globalAlpha))<<shift;
     pixels[at]=result;
    }},
  };
  return {canvas,g,fills,pixels:()=>pixels};
 }
 const raw=smallPaintFrame({cols:40,rows:24,cursor_visible:false,text:' '});
 const base=acceptFull(null,{...raw,rows:raw.rows.map(row=>row.map(cell=>({...cell})))});
 function updated(kind){
  const edits=[];
  for(let y=0;y<24;y++){
   if((kind==='gap'&&y===5)||(kind==='small'&&y>=7)||(kind==='pair'&&y>=2))continue;
   const first=kind==='shifted'&&y===5?11:10;
   const cells=base.rows[y].map((cell,x)=>x>=first&&x<first+16?{...cell,background:kind==='tail'&&y===23?'#778899':'#445566'}:cell);
   if((kind==='mixed'&&y===5)||kind==='rail'||kind==='break')cells[16]={...cells[16],background:'#778899'};
   if(kind==='break'&&y===5)cells[23]={...cells[23],background:'#aabbcc'};
   edits.push({index:y,cells});
  }
  const next=acceptUpdate(base,{kind:'delta',frame:{...raw,revision:base.revision+1,base_revision:base.revision,rows:edits}});
  if(kind!=='short')return next;
  const rows=next.rows.slice();rows[5]=rows[5].slice(0,20);return {...next,rows};
 }
 for(const [kind,expected]of [
  ['column',[24,1]],['pair',[2,1]],['small',[7,1]],['gap',[23,2]],
  ['mixed',[26,5]],['short',[25,4]],['shifted',[24,3]],['tail',[24,2]],['rail',[72,3]],['break',[74,11]],
 ]){
  const a=model(),b=model(),next=updated(kind);
  paint(a.canvas,base,1);paint(b.canvas,base,1,undefined,{ownedOpaqueContext:true});a.fills.length=b.fills.length=0;
  paint(a.canvas,next,1);paint(b.canvas,next,1,undefined,{ownedOpaqueContext:true});
  assert.deepEqual([a.fills.length,b.fills.length],expected,kind);
  assert.deepEqual(a.pixels(),b.pixels(),kind+' exact pixels');
  if(kind==='gap')assert.deepEqual(b.fills,[[120,0,192,120],[120,144,192,432]]);
  if(kind==='rail')assert.deepEqual(b.fills,[[120,0,72,576],[192,0,12,576],[204,0,108,576]]);
  if(kind==='break')assert.deepEqual(b.fills.slice(3,8),a.fills.slice(15,20),'a late interior mismatch must split all columns');
  if(kind==='mixed')assert.deepEqual(b.fills.slice(1,4),a.fills.slice(5,8),'mixed row retains its individual colors');
 }
 const mixed=updated('mixed'),options={ownedOpaqueContext:true};
 for(const scale of [1,2]){
  const wallpaper=model(),reference=model();
  for(const view of [wallpaper,reference])setTerminalPaper(view.canvas,'#445566');
  paint(reference.canvas,mixed,scale);
  paint(wallpaper.canvas,base,scale,undefined,options);
  const clear=wallpaper.g.clearRect,clears=[];
  wallpaper.g.clearRect=(...bounds)=>{clears.push(bounds);clear(...bounds);};
  paint(wallpaper.canvas,mixed,scale,undefined,options);
  assert.deepEqual(clears,[[120,0,192,120],[120,120,72,24],[204,120,108,24],[120,144,192,432]]);
  // The calls use logical coordinates. Check the backing pixels at each edge.
  const row=120*scale*wallpaper.canvas.width;
  const edges=[120*scale-1,120*scale,192*scale-1,192*scale,204*scale-1,204*scale];
  assert.deepEqual(edges.map(x=>wallpaper.pixels()[row+x]),[0x112233,0,0,0x778899,0x778899,0]);
  assert.deepEqual(wallpaper.pixels(),reference.pixels(),scale+'x wallpaper clears stop on each side of the accent');
  const rail=updated('rail');
  paint(reference.canvas,rail,scale);
  paint(wallpaper.canvas,base,scale,undefined,options);
  clears.length=0;
  paint(wallpaper.canvas,rail,scale,undefined,options);
  assert.deepEqual(clears,[[120,0,72,576],[204,0,108,576]]);
  assert.deepEqual(wallpaper.pixels(),reference.pixels(),scale+'x repeated rail keeps paper transparent');
 }
 for(const [scale,alpha,effect]of [[1,.5,{}],[1.25,1,{}],[1,1,{filter:'blur(1px)'}],[1,1,{shadowBlur:2}]]){
  const a=model(alpha),b=model(alpha);Object.assign(a.g,effect);Object.assign(b.g,effect);
  const next=updated('column');paint(a.canvas,base,scale);paint(b.canvas,base,scale,undefined,{ownedOpaqueContext:true});a.fills.length=b.fills.length=0;
  paint(a.canvas,next,scale);paint(b.canvas,next,scale,undefined,{ownedOpaqueContext:true});
  assert.deepEqual(b.fills,a.fills,'nonneutral/fractional operations stay unchanged');
  assert.deepEqual(b.pixels(),a.pixels());
 }
});

test('dense replacements join uneven bands only on a plain owned 1x grid',()=>{
 const owner={session:'bands',epoch:1,frameVersion:CHANNEL_DENSE_VERSION};
 const cols=64,lines=12;
 function frame(revision,{edge='A',narrow=false,skip=false}={}){
  const rows=Array.from({length:lines},(_,y)=>{
   const start=y%2?0:2,end=y%2?(narrow?32:48):cols;
   const cells=Array.from({length:cols},(_,x)=>
    revision===2&&x>=start&&x<end&&!(skip&&y===4)?'Y':x===0?edge:'X');
   const bytes=Buffer.from(cells.flatMap(text=>[255,255,255,17,34,51,0,1,text.length]));
   return {columns:cols,wrapped:false,cell_bytes:bytes.toString('base64'),text:cells.join('')};
  });
  return acceptChannelFrame(null,JSON.stringify({kind:'snapshot',cols,rows,hyperlinks:[],
   stamp:{version:CHANNEL_DENSE_VERSION,session:owner.session,epoch:'1',revision:String(revision),
    layout:'1',resource_generation:'1',screen:'primary',cursor_row:0,cursor_col:0,
    cursor_visible:false,cursor_shape:'block',pending_wrap:false}}),owner);
 }
 function render(owned,variant,scale=1) {
  const surface=atlasModel(),{canvas,g}=surface,create=canvas.ownerDocument.createElement;
  canvas.ownerDocument.createElement=()=>{
   const source=create();
   source.getContext().getImageData=()=>({data:new Uint8ClampedArray(source.words().buffer)});
   return source;
  };
  const writes=[];
  Object.assign(g,{direction:'ltr',textAlign:'start',
   createImageData:(width,height)=>({width,height,data:new Uint8ClampedArray(width*height*4)}),
   putImageData({width,data},dx,dy,x,y,w,h){
    writes.push([dy,x,w,h]);
    const pixels=new Uint32Array(data.buffer);
    for(let j=y;j<y+h;j++)
     surface.words().set(pixels.subarray(j*width+x,j*width+x+w),(dy+j)*canvas.width+dx+x);
   }});
  const options={cursorLayer:true,ownedOpaqueContext:owned,cursorLayerRevision:1};
  for(const revision of [1,2])paint(canvas,frame(revision,variant),scale,undefined,options);
  return {writes,words:surface.words()};
 }
 for(const [variant,scale,joins] of [[{},1,true],[{edge:'é'},1,false],[{narrow:true},1,false],
                                    [{skip:true},1,false],[{},2,false]]) {
  const ref=render(false,variant,scale),fast=render(true,variant,scale);
  assert.ok(ref.writes.length>=lines-1);
  assert.deepEqual(fast.words,ref.words);
  if(joins)assert.ok(fast.writes.length<=2);
  else assert.deepEqual(fast.writes,ref.writes);
 }
});

test('dense atlas distinguishes colliding characters, concealment, colors and decorations',()=>{
 const owner={session:'glyphs',epoch:1,frameVersion:CHANNEL_DENSE_VERSION};
 // A and Ł share their low byte. Reuse A with one paint field changed at a time.
 const text='AŁAAAAAAAAAA',cols=text.length;
 const bytes=Buffer.from(Array.from(text,(_,x)=>[
  255,255,x===3?0:255,17,34,x===5?0:51,x===7?4:x===8?8:0,1,1,
 ]).flat());
 const row={wrapped:false,columns:cols,cell_bytes:bytes.toString('base64'),text,attributes:[
  {column:9,underline:'single',underline_color:'#00ff00'},
  {column:10,underline:'double',underline_color:'#00ff00'},
  {column:11,underline:'double',underline_color:'#ff0000'},
 ]};
 const frame=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',cols,
  stamp:{version:CHANNEL_DENSE_VERSION,session:owner.session,epoch:'1',revision:'1',layout:'1',screen:'primary',
   resource_generation:'1',cursor_row:0,cursor_col:0,cursor_visible:false,cursor_shape:'block',pending_wrap:false},
  rows:Array(48).fill(row),hyperlinks:[]}),owner);
 const fast=atlasModel(),native=atlasModel();
 native.g.drawImage=undefined;
 paint(fast.canvas,frame,1);
 paint(native.canvas,frame,1);
 assert.ok(fast.draws.length>0);
 assert.equal(native.ink(),(cols-1)*frame.rows.length,'concealed cells have no ink');
 assert.deepEqual(fast.words(),native.words());
});

test('atlas repairs changed wide tails without reading continuation text',()=>{
 const base=smallPaintFrame({cols:32,rows:16,cursor_visible:false});
 const frame=revision=>({...base,revision,rows:base.rows.map(row=>row.map((cell,x)=>
  x%2===0?{...cell,width:2,text:'界'}:
   {width:0,background:(x+revision*2)%4===1?'#226688':'#889944'}))});
 const fast=atlasModel(),native=atlasModel();
 native.g.drawImage=undefined;
 paint(fast.canvas,frame(1),1);
 fast.draws.length=0;
 const next=frame(2);
 paint(fast.canvas,next,1);
 paint(native.canvas,next,1);
 assert.ok(fast.draws.length>0,'tail-only edits repaint both halves through the atlas');
 assert.deepEqual(fast.words(),native.words());
});

test('opaque atlas covers full damaged runs including split-color wide glyphs',()=>{
 const raw=smallPaintFrame({cols:80,rows:8,cursor_visible:false});
 const frame=acceptFull(null,{...raw,rows:raw.rows.map((row,y)=>row.map((cell,x)=>({...cell,
  text:x%4===1?'界':x%4===2?' ':'X',width:x%4===1?2:x%4===2?0:1,
  background:(x+y)%2?'#112233':'#445566'})))});
 function model(){
  const view=atlasModel(),fill=view.g.fillRect;
  view.fills=[];
  view.g.fillRect=(...args)=>{view.fills.push(args);fill(...args);};
  return view;
 }
 for(const scale of [1,2]){
  const fast=model(),shared=model(),options={ownedOpaqueContext:true,cursorLayer:true};
  paint(shared.canvas,frame,scale);
  paint(fast.canvas,frame,scale,undefined,options);
  assert.equal(shared.fills.length,640);
  assert.equal(fast.fills.length,0);
  assert.deepEqual(fast.words(),shared.words());
  const next=deltaFrom(frame,{rows:[{index:1,cells:frame.rows[0].map((cell,x)=>
   x===40?{...cell,text:' '}:cell)}]});
  paint(fast.canvas,next,scale,undefined,options);
  paint(shared.canvas,next,scale);
  assert.ok(fast.fills.length>0,'a missing tile must replace the previous glyph with a blank');
  assert.deepEqual(fast.words(),shared.words());
  const paper=model();
  setTerminalPaper(paper.canvas,'#112233');
  paint(paper.canvas,frame,scale,undefined,options);
  assert.equal(paper.fills.length,320,'wallpaper keeps normal background painting');
 }
});
