import test from 'node:test';
import assert from 'node:assert/strict';
import {installPreviewResize} from '../web/file-preview-resize.js';

function fixture(saved){
 const listeners=new Map(),held=[],classes=new Set();
 let custom='',observer;
 const node=()=>({
  handlers:{},
  setAttribute(key,value){this[key]=value;},
  addEventListener(key,handler){this.handlers[key]=handler;},
  fire(type,options={}){
   const event={type,button:0,pointerId:7,preventDefault(){this.defaultPrevented=true;},...options};
   this.handlers[type]?.(event);
   return event.defaultPrevented;
  },
  focus(){this.focused=true;},
 });
 const handle=node(),dock=node();
 const win={
  innerWidth:1000,
  ResizeObserver:class{constructor(fn){observer=fn;}observe(){observer();}},
  addEventListener:(key,fn)=>listeners.set(key,fn),
  removeEventListener:(key,fn)=>{if(listeners.get(key)===fn)listeners.delete(key);},
  fire(type,x=420,id=7){listeners.get(type)?.({type,clientX:x,pointerId:id});},
  localStorage:{getItem:()=>saved,setItem:(_,value)=>{saved=value;},removeItem:()=>{saved=null;}},
 };
 const panel={
  classList:{add:key=>classes.add(key),remove:key=>classes.delete(key),contains:key=>classes.has(key),
   toggle:(key,on)=>on?classes.add(key):classes.delete(key)},
  style:{setProperty:(_,value)=>{custom=value;},getPropertyValue:()=>custom,removeProperty:()=>{custom='';}},
  getBoundingClientRect:()=>({width:classes.has('preview-wide')?640:parseInt(custom,10)||460}),
 };
 const resize=installPreviewResize({defaultView:win,querySelector:key=>key.endsWith('handle')?handle:dock},
  panel,event=>held.push(event.key));
 return {handle,dock,win,resize,held,classes,width:()=>panel.getBoundingClientRect().width,
  key:(key,options)=>handle.fire('keydown',{key,...options}),saved:()=>saved,observe:()=>observer()};
}

test('preview drag respects pointer identity and only commits on its own release',()=>{
 const h=fixture('480');
 h.handle.fire('pointerdown',{clientX:523});
 h.win.fire('pointermove',410,3);
 assert.equal(h.width(),480);
 h.win.fire('pointermove',410);
 assert.equal(h.width(),593);
 h.win.fire('pointerup',410,3);
 assert(h.classes.has('resizing'));
 assert.equal(h.saved(),'480');
 h.win.fire('pointerup');
 assert.equal(h.saved(),'593');
 assert(!h.classes.has('resizing'));
 h.win.fire('pointermove',600);
 assert.equal(h.width(),593);
});

test('cancelling a drag restores the actual wide setting, saved size and focus behavior',()=>{
 for(const reason of ['blur','pointercancel','dismiss','Escape']){
  const h=fixture('510');
  h.dock.fire('click');
  h.handle.fire('pointerdown',{clientX:363});
  h.win.fire('pointermove',500);
  assert(h.handle.focused);
  assert.equal(h.width(),503);
  if(reason==='Escape'){
   assert(h.key('Escape'));
   assert.deepEqual(h.held,['Escape']);
  }else if(reason==='dismiss')h.resize.cancel();
  else h.win.fire(reason);
  h.win.fire('pointermove',340);h.win.fire('pointerup');
  assert(!h.classes.has('resizing'));
  assert.equal(h.width(),640);
  assert.equal(h.dock['aria-pressed'],'true');
  h.dock.fire('click');
  assert.equal(h.width(),510);
  assert.equal(h.saved(),'510');
 }
});

test('the separator exposes its current size and keyboard limits without consuming modified navigation',()=>{
 const h=fixture();
 assert.equal(h.handle['aria-valuenow'],'460');
 assert.equal(h.key('ArrowLeft',{ctrlKey:true}),undefined);
 assert.equal(h.key('ArrowLeft',{isComposing:true}),undefined);
 assert(h.key('ArrowRight',{shiftKey:true}));
 assert.equal(h.saved(),'380');
 assert(h.key('Home'));assert.equal(h.saved(),'300');
 assert(h.key('End'));assert.equal(h.saved(),'880');
 h.observe();assert.equal(h.handle['aria-valuetext'],'880 pixels');
 assert(h.key('Enter'));assert.equal(h.saved(),null);assert.equal(h.width(),460);
 h.win.innerWidth=1920;h.win.fire('resize');
 assert.equal(h.handle['aria-valuemax'],'1690');
 h.key('End');assert.equal(fixture(h.saved()).width(),1690);
});
