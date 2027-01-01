import test from 'node:test';import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {contrastCursorInk,installTerminalCursor} from '../web/terminal-cursor.js';
import {paint} from '../web/frames.js';
import {acceptChannelFrame} from '../web/frames-v4.js';
import {packedRow} from './fixtures/packed-channel.js';

test('cursor coordinates use equal-width digits to keep Diagnostics controls still',()=>{
 const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
 const rule=css.match(/#cursor-status\s*\{([^}]+)\}/)?.[1];
 assert.match(rule,/font-variant-numeric:\s*tabular-nums;/);
});

test('idle cursor blink keeps inverted glyphs legible and honors reduced motion',()=>{
 const css=readFileSync(new URL('../web/style.css',import.meta.url),'utf8');
 const idle='#terminal-cursor[data-focused="true"][data-idle="true"]';
 const occupied='#terminal-cursor[data-idle="true"]:has(> .terminal-cursor-glyph:not([hidden]))';
 const rule=(selector,sheet=css)=>sheet.split(selector+' {')[1]?.split('}')[0]??'';
 assert.match(rule(idle),/animation:\s*aether-cursor-blink\b/);
 assert.match(rule(occupied),/animation:\s*none;/);
 const reduced=css.split('@media (prefers-reduced-motion: reduce)').slice(1);
 assert.ok(reduced.some(section=>/animation:\s*none;/.test(rule(idle,section))));
});

function fixture(defaultView){
 let work=0,left=10,scale=1,fail=false;const fontEvents=new Map(),canvasEvents=new Map(),parent={};
 const document={defaultView,documentElement:{lang:'en',dir:'ltr'},fonts:{status:'loaded',addEventListener(name,fn){fontEvents.set(name,fn);}}};
 const g={globalAlpha:1,globalCompositeOperation:'source-over',lineWidth:1,filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,direction:'ltr',textAlign:'start',
  setTransform(){work++;},clearRect(){work++;},fillRect(){work++;},strokeRect(){work++;},fillText(){work++;if(fail)throw Error('fixture paint error');},save(){},restore(){},beginPath(){},rect(){},clip(){}};
 const canvas={width:300,height:150,style:{},ownerDocument:document,parentElement:parent,offsetLeft:0,offsetTop:0,getContext:()=>g,addEventListener(name,fn){canvasEvents.set(name,fn);},
  getBoundingClientRect(){return{left,top:20,width:Number.parseFloat(this.style.width)||this.width,height:Number.parseFloat(this.style.height)||this.height};}};
 const layer={style:{},hidden:true,ownerDocument:document,parentElement:parent};
 const cursor=installTerminalCursor({canvas,layer,paint,getScale:()=>scale});
 return{cursor,canvas,layer,g,document,fontEvents,canvasEvents,work:()=>work,reset(){work=0;},scale(value){scale=value;},left(value){left=value;},fail(value){fail=value;}};
}
const cell=text=>({text,width:1,style:0,foreground:'#ffffff',background:'#173859'});
const frame=(overrides={})=>({session:'cursor',epoch:1,revision:1,layout:1,cols:8,rows:Array.from({length:3},()=>Array.from({length:8},()=>cell('A'))),cursor_row:1,cursor_col:0,cursor_shape:'block',cursor_visible:true,...overrides});

test('active cursor layer preserves immutable frames and makes repeated cursor-only paint pixel-free',()=>{
 for(const shape of ['block','beam','underline']){
  const h=fixture(),before=frame({cursor_shape:shape});h.cursor.paint(before);assert.ok(h.work()>0);assert.equal(before.cursor_visible,true);h.reset();
  for(const col of [1,7,0]){h.cursor.paint({...before,revision:col+2,cursor_col:col});assert.equal(h.work(),0);assert.equal(h.layer.hidden,false);assert.equal(h.layer.style.left,`${col*12}px`);}
  assert.equal(h.layer.style.top,shape==='underline'?'46px':'24px');
  assert.equal(h.layer.style.width,shape==='beam'?'2px':'12px');assert.equal(h.layer.style.height,shape==='underline'?'2px':'24px');
  assert.equal(h.layer.style.borderWidth,shape==='block'?'1px':'0px');
  h.cursor.paint({...before,cursor_visible:false});assert.equal(h.work(),0);assert.equal(h.layer.hidden,true);
  h.cursor.paint({...before,cursor_color:'#123456'});assert.equal(h.work(),0);assert.equal(h.layer.hidden,false);
  assert.equal(h.layer.style[shape==='block'?'borderColor':'backgroundColor'],'#123456');
  h.cursor.clear();assert.equal(h.layer.hidden,true);
 }
});

test('wide cursor geometry follows the stored lead or continuation without changing text copy',()=>{
 const h=fixture(),rows=frame().rows;rows[1][2]={...cell('界'),width:2};rows[1][3]={...cell(' '),width:0};
 const before=frame({rows,cursor_col:2});h.cursor.paint(before);assert.equal(h.layer.style.width,'24px');h.reset();
 h.cursor.paint({...before,cursor_col:3});assert.equal(h.layer.style.width,'12px');assert.equal(h.work(),0);assert.equal(rows[1][2].text,'界');
});

test('owned alignment, DPR, context and font transitions retain baked fallback and recover',async()=>{
 const h=fixture(),before=frame();h.cursor.paint(before);h.reset();
 for(const change of [()=>h.scale(1.25),()=>h.scale(1.5),()=>h.scale(3),()=>h.left(10.5),()=>{h.g.globalAlpha=.5;},()=>{h.g.filter='blur(1px)';},()=>{h.g.lineWidth=3;},()=>{h.document.fonts.status='loading';}]){
  change();h.cursor.paint(before);assert.ok(h.work()>0);assert.equal(h.layer.hidden,true);
  h.scale(1);h.left(10);Object.assign(h.g,{globalAlpha:1,filter:'none',lineWidth:1});h.document.fonts.status='loaded';h.reset();h.cursor.paint(before);assert.ok(h.work()>0);assert.equal(h.layer.hidden,false);h.reset();
 }
 h.document.documentElement.lang='ja';h.cursor.paint(before);assert.ok(h.work()>0);h.reset();
 h.fontEvents.get('loadingdone')();await Promise.resolve();assert.ok(h.work()>0);assert.equal(h.layer.hidden,false);
 h.g.isContextLost=()=>true;h.canvasEvents.get('contextlost')();assert.equal(h.layer.hidden,true);h.reset();
 h.g.isContextLost=()=>false;h.canvasEvents.get('contextrestored')();await Promise.resolve();assert.ok(h.work()>0);assert.equal(h.layer.hidden,false);
 h.reset();h.fail(true);const changed={...before,rows:before.rows.map(row=>row.map(()=>cell('B')))};
 assert.throws(()=>h.cursor.paint(changed),/fixture paint error/);assert.equal(h.layer.hidden,true);
 h.fail(false);h.reset();h.cursor.paint(changed);assert.ok(h.work()>0);assert.equal(h.layer.hidden,false);
 h.cursor.clear();h.reset();h.fontEvents.get('loadingdone')();await Promise.resolve();assert.equal(h.work(),0,'retired owner cannot repaint from font callback');
});

test('Canvas fallback keeps a solid readable block on dim suggestions and updates focus without a new frame',()=>{
 for(const scale of [1,1.25,1.5]){
  const h=fixture(),before=frame({cursor_col:2});
  h.scale(scale);
  if(scale===1)h.left(10.5);
  before.rows[1][2]={...cell('p'),background:0x173859,style:16};
  const marks=[];
  h.g.fillRect=function(...rect){if(this.fillStyle==='#9ac6ff')marks.push(['block',...rect]);};
  h.g.fillText=function(text){if(text==='p')marks.push([text,this.fillStyle,this.globalAlpha]);};
  h.g.strokeRect=()=>marks.push(['outline']);
  h.cursor.paint(before);
  assert.equal(h.layer.hidden,true);
  assert.deepEqual(marks.slice(-2),[['block',24,24,12,24],['p','#173859',1]]);
  marks.length=0;
  h.cursor.setFocused(false);
  assert.deepEqual(marks,[['p','#ffffff',.5],['outline']]);
  h.cursor.setFocused(true);
  assert.deepEqual(marks.slice(-2),[['block',24,24,12,24],['p','#173859',1]]);
  assert.equal(before.rows[1][2].style,16);
  h.cursor.paint({...before,cursor_visible:false});
  marks.length=0;
  h.cursor.setFocused(false);
  assert.deepEqual(marks,[]);
 }
});

test('private cursor suppression preserves the exact v9 frame row-move identity',()=>{
 const owner={session:'cursor',epoch:1},stamp={version:9,session:'cursor',epoch:'1',resource_generation:'1',revision:'1',layout:'1',screen:'primary',cursor_row:2,cursor_col:3,cursor_shape:'beam',cursor_visible:true,pending_wrap:false};
 const rows=Array.from({length:3},(_,row)=>packedRow({wrapped:false,cells:Array.from({length:8},()=>cell(String.fromCharCode(65+row)))}));
 const before=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols:8,rows}),owner);
 const after=acceptChannelFrame(before,JSON.stringify({kind:'delta',stamp:{...stamp,revision:'2'},base_revision:'1',moves:[{from:1,to:0,count:2}],rows:[{index:2,row:packedRow({wrapped:false,cells:Array(8).fill(cell('D'))})}]}),owner);
 const h=fixture();let copies=0;h.g.drawImage=()=>{copies++;};
 h.cursor.paint(before);h.reset();h.cursor.paint(after);assert.equal(copies,1,'original source frame keeps its WeakMap move certificate');assert.equal(after.cursor_visible,true);
});

test('pixel-aligned fractional scrolling copies rows and repairs the baked wide cursor',()=>{
  const owner={session:'cursor',epoch:1},cols=80,height=24;
  function scroll(down,curly=false,cursorRowCurve=-1){
    const edge=down?0:height-1;
    const stamp={version:9,session:owner.session,epoch:'1',resource_generation:'1',revision:'1',layout:'1',
      screen:'primary',cursor_row:edge,cursor_col:14,cursor_shape:'beam',cursor_visible:true,pending_wrap:false};
    const rows=Array.from({length:height},(_,y)=>{
      const cells=Array(cols).fill(cell(String.fromCharCode(65+y)));
      if(y===edge){
        cells[13]={...cell('界'),width:2};
        cells[14]={...cell(' '),width:0};
        if(cursorRowCurve>=0)cells[cursorRowCurve]={...cells[cursorRowCurve],underline:'curly'};
      }
      if(curly&&y===12){
        cells[5]={...cell('文'),width:2,underline:'curly'};
        cells[6]={...cell(' '),width:0};
      }
      return packedRow({wrapped:false,cells});
    });
    const before=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols,rows}),owner);
    const move={from:down?0:1,to:down?1:0,count:height-1};
    const after=acceptChannelFrame(before,JSON.stringify({kind:'delta',stamp:{...stamp,revision:'2'},
      base_revision:'1',moves:[move],rows:[{index:edge,row:packedRow({wrapped:false,cells:Array(cols).fill(cell('Z'))})}]}),owner);
    return {before,after,move};
  }
  function observe(scale,{before,after},change=()=>{}){
    const h=fixture(),copies=[],glyphs=[],clears=[],modes=[],stack=[];
    h.g.moveTo=h.g.quadraticCurveTo=h.g.stroke=()=>{};
    h.scale(scale);
    h.cursor.paint(before);
    h.g.save=()=>stack.push(h.g.globalCompositeOperation);
    h.g.restore=()=>{h.g.globalCompositeOperation=stack.pop();};
    h.g.drawImage=(source,...area)=>{
      assert.equal(source,h.canvas);
      copies.push(area);
      modes.push(h.g.globalCompositeOperation);
    };
    h.g.fillText=text=>glyphs.push(text);
    h.g.clearRect=(...area)=>clears.push(area);
    change(h);
    h.cursor.paint(after);
    assert.equal(h.layer.hidden,true);
    assert.equal(h.g.globalCompositeOperation,'source-over');
    return {copies,glyphs,clears,modes};
  }
  for(const down of [false,true]){
    const pair=scroll(down),{from,to,count}=pair.move;
    for(const scale of [1.25,1.5,1.75]){
      const {copies,glyphs,clears}=observe(scale,pair);
      const width=cols*12*scale,row=24*scale;
      assert.deepEqual(copies,[[0,from*row,width,count*row,0,to*row,width,count*row]]);
      assert.equal(glyphs.length,cols+1);
      assert.equal(glyphs.filter(text=>text==='界').length,1);
      assert.ok(clears.some(([x,y,w,h])=>x===13*12*scale&&y===(down?1:height-2)*row&&w===24*scale&&h===row));
    }
  }
  const decorated=observe(1.25,scroll(false,true));
  assert.equal(decorated.copies.length,1);
  assert.equal(decorated.glyphs.length,cols+2);
  assert.ok(decorated.clears.some(([x,y,w,h])=>x===75&&y===330&&w===30&&h===30),'repair moved wide curved ink');
  // Half-pixel columns require replacement even with a solid background.
  // Both repairs on the cursor row must land on two-column boundaries.
  const half=observe(1.125,scroll(false,true,42));
  assert.deepEqual(half.copies,[[0,27,1080,621,0,0,1080,621]]);
  assert.deepEqual(half.modes,['copy']);
  assert.deepEqual(half.clears,[[54,297,54,27],[162,594,54,27],[567,594,27,27],[0,621,1080,27]]);
  assert.equal(half.glyphs.length,cols+8);
  const overlap=observe(1.125,scroll(true,false,13));
  assert.deepEqual(overlap.clears,[[0,0,1080,27],[162,27,54,27]]);
  assert.equal(overlap.glyphs.length,cols+3,'curved wide glyph and its cursor are repaired once');
  const pair=scroll(false);
  assert.equal(observe(1.2,pair).copies.length,0,'fractional row edges');
  for(const scale of [1.125,1.25]){
    for(const change of [h=>{h.g.shadowBlur=2;},h=>{h.g.globalAlpha=.5;},h=>{h.g.isContextLost=()=>true;},
      h=>{h.document.fonts.status='loading';},h=>{h.document.documentElement.lang='ja';}])
      assert.equal(observe(scale,pair,change).copies.length,0);
    assert.equal(observe(scale,{...pair,before:{...pair.before,revision:'0'}}).copies.length,0,'missed base');
    assert.equal(observe(scale,{...pair,after:{...pair.after,images:undefined}}).copies.length,0,'uncertified new frame');
    for(const images of [undefined,{'1':{}}])
      assert.equal(observe(scale,{...pair,before:{...pair.before,images}}).copies.length,0,'uncertified base images');
  }
});


test('exact unclamped 2x keeps cursor geometry logical and all cursor-only pixels off Canvas',()=>{
 for(const shape of ['block','beam','underline']){
  const h=fixture();h.scale(2);const rows=frame().rows;rows[1][2]={...cell('界'),width:2};rows[1][3]={...cell(' '),width:0};
  const before=frame({rows,cursor_shape:shape,cursor_col:2});h.cursor.paint(before);assert.equal(h.layer.hidden,false);assert.equal(h.canvas.width,8*12*2);h.reset();
  assert.equal(h.layer.style.width,shape==='beam'?'2px':'24px');
  h.cursor.paint({...before,cursor_col:3});assert.equal(h.work(),0);assert.equal(h.layer.style.width,shape==='beam'?'2px':'12px');
  h.cursor.paint({...before,cursor_visible:false});assert.equal(h.work(),0);assert.equal(h.layer.hidden,true);
  h.cursor.paint({...before,cursor_color:'#123456'});assert.equal(h.work(),0);assert.equal(h.layer.hidden,false);
 }
});

test('2x rejects clamped grids and stale device-scale claims without changing baked fallback',()=>{
 const h=fixture();h.scale(2);
 const large=frame({cols:256,rows:Array.from({length:128},()=>Array.from({length:256},()=>cell('A')))});
 h.cursor.paint(large);assert.equal(h.layer.hidden,true);assert.ok(h.canvas.width*h.canvas.height<=16777216);
 const small=frame();h.cursor.paint(small);assert.equal(h.layer.hidden,false);h.reset();
 h.cursor.paint({...small,cursor_col:1},1);assert.equal(h.layer.hidden,true,'reported1x cannot use overlay while real device is2x');assert.ok(h.work()>0);
});

test('focused block cursor fills solid with inverted glyph, turns hollow on blur, and blinks only when idle',()=>{
 let focused=true,nextTimer=1;
 const timers=new Map(),glyphDraws=[];
 const parent={};
 const view={
  setTimeout(fn,ms){const id=nextTimer++;timers.set(id,{fn,ms});return id;},
  clearTimeout(id){timers.delete(id);},
 };
 const document={
  hidden:false,
  defaultView:view,
  documentElement:{lang:'en',dir:'ltr'},
  fonts:{status:'loaded',addEventListener(){}},
  createElement(tag){
   assert.equal(tag,'canvas');
   const ctx={
    setTransform(){},clearRect(){},fillRect(){},save(){},restore(){},beginPath(){},rect(){},clip(){},
    fillText(text,x,y){glyphDraws.push({text,x,y,fillStyle:this.fillStyle,font:this.font});},
   };
   return {className:'',width:0,height:0,style:{},hidden:true,setAttribute(){},getContext:()=>ctx};
  },
 };
 const g={globalAlpha:1,globalCompositeOperation:'source-over',lineWidth:1,filter:'none',shadowBlur:0,shadowOffsetX:0,shadowOffsetY:0,direction:'ltr',textAlign:'start',
  setTransform(){},clearRect(){},fillRect(){},strokeRect(){},fillText(){},save(){},restore(){},beginPath(){},rect(){},clip(){}};
 const canvas={width:300,height:150,style:{},ownerDocument:document,parentElement:parent,offsetLeft:0,offsetTop:0,getContext:()=>g,addEventListener(){},
  getBoundingClientRect(){return{left:10,top:20,width:Number.parseFloat(this.style.width)||this.width,height:Number.parseFloat(this.style.height)||this.height};}};
 const children=[];
 const props=new Map();
 const layer={style:{setProperty(k,v){props.set(k,v);}},dataset:{},hidden:true,ownerDocument:document,parentElement:parent,appendChild(node){children.push(node);}};
 const cursor=installTerminalCursor({canvas,layer,paint,getScale:()=>1,isFocused:()=>focused});

 const initial=frame({cursor_shape:'block',cursor_color:'#9ac6ff'});
 cursor.paint(initial);
 assert.equal(layer.hidden,false);
 assert.equal(layer.style.backgroundColor,'#9ac6ff');
 assert.equal(layer.dataset.focused,'true');
 assert.equal(layer.dataset.filled,'true');
 assert.equal(props.get('--cursor-color'),'#9ac6ff');
 assert.equal(children.length,1);
 assert.equal(children[0].className,'terminal-cursor-glyph');
 assert.equal(children[0].hidden,false);
 assert.equal(glyphDraws.at(-1).text,'A');
 assert.equal(glyphDraws.at(-1).fillStyle,'#173859');
 assert.equal(layer.dataset.idle,undefined);
 assert.equal(timers.size,1);

 // The idle timer marks the cursor idle even when its glyph prevents fading.
 const [timerEntry]=[...timers.values()];
 timers.clear();
 timerEntry.fn();
 assert.equal(layer.dataset.idle,'true');

 // Moving the cursor resets blink immediately and hides glyph on blank spaces.
 const rows=initial.rows.map(r=>r.slice());
 rows[1][1]=cell(' ');
 cursor.paint({...initial,revision:2,rows,cursor_col:1});
 assert.equal(layer.dataset.idle,undefined);
 assert.equal(children[0].hidden,true);
 assert.equal(layer.style.backgroundColor,'#9ac6ff');

 // Blurring switches block cursor to hollow outline and cancels idle timer.
 focused=false;
 cursor.setFocused(false);
 assert.equal(layer.dataset.focused,'false');
 assert.equal(layer.dataset.filled,'false');
 assert.equal(layer.style.backgroundColor,'transparent');
 assert.equal(layer.style.borderColor,'#9ac6ff');
 assert.equal(timers.size,0);

 // Refocusing restores solid block cursor and reschedules idle timer.
 focused=true;
 cursor.setFocused(true);
 assert.equal(layer.dataset.focused,'true');
 assert.equal(layer.dataset.filled,'true');
 assert.equal(layer.style.backgroundColor,'#9ac6ff');
 assert.equal(timers.size,1);

 // Reusing the glyph canvas must not suppress idle blink for other shapes.
 let revision=2;
 for(const cursor_shape of ['block','beam','block','underline']){
  cursor.paint({...initial,revision:++revision,cursor_shape});
  assert.equal(children[0].hidden,cursor_shape!=='block');
 }

 // Contrast helper picks readable ink even when cursor and background match.
 assert.equal(contrastCursorInk('#9ac6ff','#173859'),'#173859');
 assert.equal(contrastCursorInk('#9ac6ff','#9ac6ff'),'#0b1017');
 assert.equal(contrastCursorInk('#101820','#101820'),'#f8fafc');
 cursor.clear();
 assert.equal(timers.size,0);
});

test('typing without echo suspends cursor blink until idle with one timer and no per-key writes',()=>{
 let now=0,next=0,writes=0;
 const timers=new Map();
 const view={
  performance:{now:()=>now},
  setTimeout(fn,delay){const id=++next;timers.set(id,{fn,at:now+delay});return id;},
  clearTimeout(id){timers.delete(id);}
 };
 function fire(at){
  assert.equal(timers.size,1);
  const [id,task]=timers.entries().next().value;
  assert.equal(task.at,at);
  timers.delete(id);now=at;task.fn();
 }
 const h=fixture(view);
 h.layer.dataset=new Proxy({},{
  set(target,name,value){writes++;target[name]=value;return true;},
  deleteProperty(target,name){writes++;return delete target[name];},
 });
 h.cursor.paint(frame());h.reset();
 fire(550);
 assert.equal(h.layer.dataset.idle,'true');
 h.cursor.noteInput();
 assert.equal(h.layer.dataset.idle,undefined);
 writes=0;
 for(let i=1;i<=513;i++){now=550+i;h.cursor.noteInput();}
 assert.equal(writes,0);assert.equal(h.work(),0);assert.equal(next,2);
 fire(1100);
 assert.equal(writes,0);assert.equal(h.layer.dataset.idle,undefined);
 fire(1613);
 assert.equal(h.layer.dataset.idle,'true');assert.equal(writes,1);
 h.cursor.noteInput();h.cursor.setFocused(false);h.cursor.noteInput();
 assert.equal(timers.size,0);
 h.cursor.setFocused(true);h.cursor.noteInput();
 assert.equal(timers.size,1);
 h.cursor.clear();h.cursor.noteInput();
 assert.equal(timers.size,0);
});
