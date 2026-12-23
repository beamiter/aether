import {CELL_HEIGHT} from './frames.js';
import {resizeQueue,terminalCellAt,viewportDimensions} from './viewport.js';

export function vimHit(surface,x,y,scroll=false){
  if(!surface)return null;
  const {native,terminal,canvas,entry}=surface, frame=native?.frame;
  if(!entry||!frame?.supported||frame.completion||frame.popups?.length||!terminal||
     terminal.cols!==frame.columns||terminal.rows.length!==frame.rows)return null;
  const cell=terminalCellAt(terminal,canvas,x,y);
  if(!cell)return null;
  const {col:column,row}=cell;
  // The first row above all buffer views is painted by Vim's PTY. Let
  // Vim resolve the label under the pointer, including custom tablines.
  if(row===0&&!scroll&&frame.mode==='n'&&terminal.revision&&
     frame.windows.some(({view})=>view.row===1)&&frame.windows.every(({view})=>view.row>0)){
    return {entry,tabClick:{generation:native.generation,terminalRevision:terminal.revision,column}};
  }
  const win=frame.windows.find(({view})=>row>=view.row&&row<view.row+view.rows&&
      column>=view.column&&column<view.column+view.columns);
  if(!win||(scroll?!win.native_scroll:!win.native_pointer))return null;
  return {entry,window:win.window,buffer:win.buffer,tick:win.changedtick,
    hit:{generation:native.generation,row,column}};
}
const sameSource=(a,b)=>a&&b&&a.entry===b.entry&&a.window===b.window&&a.buffer===b.buffer&&a.tick===b.tick;

export function installVimSurface({viewport,canvas,getEntry,getSurface,focus,send,report}){
  let serial=0,press=null,move=null,moveFrame=null;
  let wheel=null,wheelFrame=null;
  const locate=(event,scroll)=>vimHit(getSurface(),event.clientX,event.clientY,scroll);
  let pointerWrite=null;
  function submit(sample,motion){
    const receipt=send('surface',{hit:{...sample.hit,motion}},sample.entry);
    // Input is serialized. Its last accepted pointer write also covers all
    // earlier phases, including a drag queued before the button went up.
    if(motion.kind!=='scroll'&&receipt)pointerWrite=receipt;
  }
  async function flushPointerWrites(entry){
    // A second click can arrive while the previous release is in flight.
    // Never consume a replacement editor's writes on behalf of the old one.
    while(pointerWrite&&getEntry()===entry){
      const receipt=pointerWrite;
      pointerWrite=null;
      await receipt;
    }
  }
  function cancel(){
    if(moveFrame!==null)cancelAnimationFrame(moveFrame);
    if(wheelFrame!==null)cancelAnimationFrame(wheelFrame);
    const pointer=press?.pointer;
    press=move=moveFrame=wheel=wheelFrame=null;
    if(pointer!==undefined&&canvas.hasPointerCapture?.(pointer))canvas.releasePointerCapture(pointer);
  }
  canvas.addEventListener('pointerdown',event=>{
    if(event.defaultPrevented||event.button!==0||event.isPrimary===false||event.pointerType==='touch'||
       event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
    const start=locate(event,false);
    if(!start)return;
    cancel();event.preventDefault();focus();
    if(start.tabClick){
      pointerWrite=send('tabClick',start.tabClick,start.entry);
      return;
    }
    try{canvas.setPointerCapture(event.pointerId);}catch{return;}
    serial=serial%0x7fffffff+1;
    press={start,last:start,pointer:event.pointerId,gesture:serial};
    submit(start,{kind:'press',gesture:serial});
  });
  canvas.addEventListener('pointermove',event=>{
    if(!press||event.pointerId!==press.pointer)return;
    const sample=locate(event,false);
    if(!sameSource(press.start,sample))return;
    move=sample;
    if(moveFrame!==null)return;
    moveFrame=requestAnimationFrame(()=>{
      moveFrame=null;
      if(!press||!move||move.entry!==getEntry())return;
      if(move.hit.row===press.last.hit.row&&move.hit.column===press.last.hit.column)return;
      press.last=move;
      submit(move,{kind:'drag',gesture:press.gesture});
    });
  });
  canvas.addEventListener('pointerup',event=>{
    if(!press||event.pointerId!==press.pointer)return;
    const {gesture,start,last}=press,end=locate(event,false);
    const sample=sameSource(start,end)?end:last;
    cancel();
    if(getSurface()?.entry===start.entry)submit(sample,{kind:'release',gesture});
  });
  for(const name of ['pointercancel','lostpointercapture'])canvas.addEventListener(name,()=>{
    if(press)cancel();
  });
  globalThis.addEventListener?.('blur',cancel);

  // Keep fractional line input on its originating split. Coalesce wheel
  // bursts and wait for a new view before issuing another source-bound step.
  function drain(){
    wheelFrame=null;
    if(!wheel||!Math.trunc(wheel.delta))return;
    const sample=locate(wheel,true);
    if(!sameSource(wheel.sample,sample)){wheel=null;return;}
    if(wheel.sent===sample.hit.generation){
      if(performance.now()-wheel.at>250)wheel=null;
      else wheelFrame=requestAnimationFrame(drain);
      return;
    }
    const lines=Math.max(-120,Math.min(120,Math.trunc(wheel.delta)));
    wheel.delta-=lines;
    wheel.sent=sample.hit.generation;
    wheel.at=performance.now();
    submit(sample,{kind:'scroll',lines});
    if(Math.trunc(wheel.delta))wheelFrame=requestAnimationFrame(drain);
  }
  canvas.addEventListener('wheel',event=>{
    if(press||event.defaultPrevented||event.ctrlKey||event.shiftKey||event.altKey||event.metaKey||
       !event.deltaY||Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
    const sample=locate(event,true);
    if(!sample)return;
    event.preventDefault();
    if(!sameSource(wheel?.sample,sample))wheel={sample,delta:0};
    wheel.clientX=event.clientX;wheel.clientY=event.clientY;
    const scale=event.deltaMode===1?1:event.deltaMode===2?getSurface().terminal.rows.length:1/CELL_HEIGHT;
    wheel.delta=Math.max(-360,Math.min(360,wheel.delta+event.deltaY*scale));
    if(wheelFrame===null)wheelFrame=requestAnimationFrame(drain);
  },{passive:false});

  let fitted=null,fitFrame=null;
  const sizes=resizeQueue({
    getEpoch:getEntry,
    invoke:async(_,{epoch,rows,cols})=>send('resize',{rows,cols},epoch),
    onDone:()=>{},onError:error=>{fitted=null;report(String(error));},
  });
  function fit(){
    if(fitFrame!==null)return;
    fitFrame=requestAnimationFrame(()=>{
      fitFrame=null;
      const entry=getEntry();
      if(!entry||viewport.hidden||!viewport.clientWidth||!viewport.clientHeight)return;
      const size=viewportDimensions(viewport,getComputedStyle(viewport));
      if(!size)return;
      const rows=Math.max(6,size.rows),cols=Math.max(20,size.cols);
      if(fitted?.entry===entry&&fitted.rows===rows&&fitted.cols===cols)return;
      cancel();fitted={entry,rows,cols};
      void sizes.request(rows,cols);
    });
  }
  const observer=new ResizeObserver(fit);
  observer.observe(viewport);
  return {fit,cancel,flushPointerWrites,reset(){cancel();pointerWrite=null;sizes.cancelPending();fitted=null;}};
}
