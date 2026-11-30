import test from 'node:test';import assert from 'node:assert/strict';
import {installTerminalCursor} from '../web/terminal-cursor.js';
import {paint} from '../web/frames.js';
import {acceptChannelFrame} from '../web/frames-v4.js';
import {packedRow} from './fixtures/packed-channel.js';

function fixture(){
 let work=0,left=10,scale=1,fail=false;const fontEvents=new Map(),canvasEvents=new Map(),parent={};
 const document={documentElement:{lang:'en',dir:'ltr'},fonts:{status:'loaded',addEventListener(name,fn){fontEvents.set(name,fn);}}};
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

test('private cursor suppression preserves the exact v9 frame row-move identity',()=>{
 const owner={session:'cursor',epoch:1},stamp={version:9,session:'cursor',epoch:'1',resource_generation:'1',revision:'1',layout:'1',screen:'primary',cursor_row:2,cursor_col:3,cursor_shape:'beam',cursor_visible:true,pending_wrap:false};
 const rows=Array.from({length:3},(_,row)=>packedRow({wrapped:false,cells:Array.from({length:8},()=>cell(String.fromCharCode(65+row)))}));
 const before=acceptChannelFrame(null,JSON.stringify({kind:'snapshot',stamp,cols:8,rows}),owner);
 const after=acceptChannelFrame(before,JSON.stringify({kind:'delta',stamp:{...stamp,revision:'2'},base_revision:'1',moves:[{from:1,to:0,count:2}],rows:[{index:2,row:packedRow({wrapped:false,cells:Array(8).fill(cell('D'))})}]}),owner);
 const h=fixture();let copies=0;h.g.drawImage=()=>{copies++;};
 h.cursor.paint(before);h.reset();h.cursor.paint(after);assert.equal(copies,1,'original source frame keeps its WeakMap move certificate');assert.equal(after.cursor_visible,true);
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
