import {CELL_HEIGHT} from './frames.js';
import {resizeQueue,terminalCellAt,viewportDimensions} from './viewport.js';

export function vimHit(surface,x,y,scroll=false){
  if(!surface)return null;
  const {native,terminal,canvas,entry}=surface, frame=native?.frame;
  if(!entry||!frame?.supported||frame.completion||!terminal||
     terminal.cols!==frame.columns||terminal.rows.length!==frame.rows)return null;
  const cell=terminalCellAt(terminal,canvas,x,y);
  if(!cell)return null;
  const {col:column,row}=cell;
  // A single tagged Vim picker owns mouse input. Never pass a pointer
  // through an overlay into the source, tabline or another split.
  if(frame.popups?.length){
    const [popup]=frame.popups;
    if(frame.popups.length!==1||popup.kind!=='picker'||frame.mode!=='n'||!terminal.revision)return null;
    const view=popup.view;
    if(row<view.row||row>=view.row+view.rows||column<view.column||column>=view.column+view.columns)return null;
    return {entry,picker:{generation:native.generation,terminalRevision:terminal.revision,row,column}};
  }
  // The first row above all buffer views is painted by Vim's PTY. Let
  // Vim resolve the label under the pointer, including custom tablines.
  if(row===0&&!scroll&&frame.mode==='n'&&terminal.revision&&
     frame.windows.some(({view})=>view.row===1)&&frame.windows.every(({view})=>view.row>0)){
    return {entry,tabClick:{generation:native.generation,terminalRevision:terminal.revision,column}};
  }
  const win=frame.windows.find(({view})=>row>=view.row&&row<view.row+view.rows&&
      column>=view.column&&column<view.column+view.columns);
  if(!win||(scroll?!win.native_scroll:!win.native_pointer))return null;
  const hit={generation:native.generation,row,column};
  const shift=surface.offsets?.get(win.window);
  if(!scroll&&shift){
    // Resolve against the actual image, including the exposed strip at
    // either split edge. Rust checks the row and resolves the source byte.
    const rect=canvas.getBoundingClientRect();
    hit.sourceRowOffset=Math.floor((y-rect.top)/rect.height*frame.rows-shift)-row;
  }
  return {entry,window:win.window,buffer:win.buffer,tick:win.changedtick,hit};
}
const sameSource=(a,b)=>a&&b&&a.entry===b.entry&&(a.picker||b.picker?
  a.picker&&b.picker&&a.picker.generation===b.picker.generation&&
    a.picker.row===b.picker.row&&a.picker.column===b.picker.column:
  a.window===b.window&&a.buffer===b.buffer&&a.tick===b.tick);

// A second click can beat the poll publishing the first click's selection.
// Compare the rendered row (apart from the selection mark), never just its
// coordinates. A new popup, query result, geometry or buffer retires the pair.
function pickerTarget(surface,sample){
  if(!sample?.picker||sample.entry!==surface?.entry)return;
  const {frame}=surface.native, [popup]=frame.popups;
  const {row,column}=sample.picker;
  const text=popup.runs?.filter(run=>run.row===row).map(run=>run.text).join('');
  if(!text?.trim())return;
  const label=text.replace(/^(\s*)›/u,'$1 ');
  return {selected:label!==text,key:JSON.stringify([frame.window,frame.buffer,frame.changedtick,
    frame.rows,frame.columns,popup.id,popup.view,row,column,label])};
}

export function installVimSurface({viewport,canvas,getEntry,getSurface,focus,send,report,motion,polling}){
  let serial=0,press=null,move=null,moveFrame=null;
  let wheel=null,wheelFrame=null;
  let priorClick=null,repeatFrame=null;
  const locate=(event,scroll)=>vimHit(getSurface(),event.clientX,event.clientY,scroll);
  let pointerWrite=null;
  function submit(sample,motion){
    const receipt=send('surface',{hit:{...sample.hit,motion}},sample.entry);
    // Input is serialized. Its last accepted pointer write also covers all
    // earlier phases, including a drag queued before the button went up.
    if(receipt)pointerWrite=receipt;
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
    if(repeatFrame!==null)cancelAnimationFrame(repeatFrame);
    const pointer=press?.pointer;
    press=move=moveFrame=wheel=wheelFrame=priorClick=repeatFrame=null;
    if(pointer!==undefined&&canvas.hasPointerCapture?.(pointer))canvas.releasePointerCapture(pointer);
  }
  canvas.addEventListener('pointerdown',event=>{
    if(event.defaultPrevented||event.button!==0||event.isPrimary===false||event.pointerType==='touch'||
       event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
    const start=locate(event,false);
    if(!start)return;
    const previous=priorClick;
    // The hit was sampled before the snap. Keep the whole gesture tied
    // to that source cell until Vim sends a new image.
    motion?.stop();
    cancel();event.preventDefault();focus();
    if(start.tabClick){
      pointerWrite=send('tabClick',start.tabClick,start.entry);
      return;
    }
    try{canvas.setPointerCapture(event.pointerId);}catch{return;}
    if(start.picker){
      // Send the pair together on release. Vim identifies a double click
      // from two pairs, subject to its own mousetime and popup filter.
      const target=pickerTarget(getSurface(),start);
      const repeat=target&&previous?.target?.key===target.key&&previous.start.entry===start.entry&&
        performance.now()-previous.at<350?previous:null;
      press={start,pointer:event.pointerId,target,repeat};
      return;
    }
    serial=serial%0x7fffffff+1;
    press={start,last:start,pointer:event.pointerId,gesture:serial,x:event.clientX,y:event.clientY};
    submit(start,{kind:'press',gesture:serial});
  });
  canvas.addEventListener('pointermove',event=>{
    if(!press||event.pointerId!==press.pointer)return;
    const sample=locate(event,false);
    if(press.start.picker){
      if(!sameSource(press.start,sample)&&
         !(press.repeat&&press.target.key===pickerTarget(getSurface(),sample)?.key))cancel();
      return;
    }
    if(!sameSource(press.start,sample))return;
    if(press.start.hit.sourceRowOffset && event.clientX===press.x && event.clientY===press.y &&
       press.last===press.start)return;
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
    const {gesture,start,last,target,repeat}=press,end=locate(event,false);
    if(start.picker){
      cancel();
      if(event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
      const at=performance.now();
      if(repeat){
        // The native selection and PTY row travel independently. Wait for
        // both, without blocking the poll, and issue just one checked write.
        const follow=()=>{
          repeatFrame=null;
          const fresh=locate(event,false);
          if(fresh?.entry!==start.entry||target.key!==pickerTarget(getSurface(),fresh)?.key)return;
          // An already selected row may cause no redraw at all.
          const first=repeat.start.picker;
          if(!repeat.target.selected&&(fresh.picker.generation===first.generation||
              fresh.picker.terminalRevision===first.terminalRevision)&&performance.now()-at<240){
            repeatFrame=requestAnimationFrame(follow);
            return;
          }
          pointerWrite=send('pickerInput',{...fresh.picker,motion:'click'},start.entry);
        };
        follow();
      }else if(sameSource(start,end)){
        priorClick={start,target,at};
        pointerWrite=send('pickerInput',{...end.picker,motion:'click'},start.entry);
      }
      return;
    }
    // A plain click can finish after the viewport settles under the
    // stationary pointer. Do not turn it into a selection of the next row.
    const still=start.hit.sourceRowOffset&&last===start&&event.clientX===press.x&&event.clientY===press.y;
    const sample=!still&&sameSource(start,end)?end:last;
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
    if(!wheel)return;
    const sample=locate(wheel,true);
    if(!sameSource(wheel.sample,sample)){wheel=null;return;}
    if(wheel.precision){
      motion?.precision(sample.window,wheel.precision);
      wheel.precision=0;
    }
    if(!Math.trunc(wheel.delta))return;
    // A poll can retire the painted generation in Rust before WebKit has
    // received the replacement. Resample after the handoff, while keeping
    // pixel feedback immediate and the original split/buffer checks intact.
    if(polling?.()){
      wheel.waiting=true;
      return;
    }
    if(sample.picker){
      const motion=wheel.delta>0?'wheel_down':'wheel_up';
      wheel=null;
      pointerWrite=send('pickerInput',{...sample.picker,motion},sample.entry);
      return;
    }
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
  function afterPoll(){
    if(!wheel?.waiting)return;
    wheel.waiting=false;
    if(wheelFrame===null)drain();
  }
  canvas.addEventListener('wheel',event=>{
    if(press||event.defaultPrevented||event.ctrlKey||event.shiftKey||event.altKey||event.metaKey||
       !event.deltaY||Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
    const sample=locate(event,true);
    if(!sample)return;
    if(repeatFrame!==null)cancel();
    priorClick=null;
    event.preventDefault();
    if(!sameSource(wheel?.sample,sample))wheel={sample,delta:0};
    wheel.clientX=event.clientX;wheel.clientY=event.clientY;
    const scale=event.deltaMode===1?1:event.deltaMode===2?getSurface().terminal.rows.length:1/CELL_HEIGHT;
    if(!sample.picker&&event.deltaMode===0&&Math.abs(event.deltaY)<CELL_HEIGHT)
      wheel.precision=(wheel.precision??0)+event.deltaY*scale;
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
  return {fit,cancel,flushPointerWrites,afterPoll,get dragging(){return !!press;},reset(){cancel();pointerWrite=null;sizes.cancelPending();fitted=null;}};
}
