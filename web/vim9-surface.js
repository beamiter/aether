import {resizeQueue,terminalCellAt,viewportDimensions} from './viewport.js';
import {displayRow,visibleRow} from './vim9-motion.js';

export function vimHit(surface,x,y,scroll=false){
  if(!surface)return null;
  const {native,terminal,canvas,entry}=surface, frame=native?.frame;
  if(!entry||!frame?.supported||!terminal||
     terminal.cols!==frame.columns||terminal.rows.length!==frame.rows)return null;
  const cell=terminalCellAt(terminal,canvas,x,y);
  if(!cell)return null;
  const {col:column,row}=cell;
  // An Insert completion owns the entire input plane. Expose only its
  // actual candidate cells and never an obscured source row or tabline.
  if(frame.completion){
    const {view,menu_id:menu,first,scrollbar}=frame.completion;
    const inside=r=>r&&row>=r.row&&row<r.row+r.rows&&column>=r.column&&column<r.column+r.columns;
    if(!frame.mode?.startsWith('i')||!menu||!inside(view)||
       (!scroll&&scrollbar&&column===view.column+view.columns-1)||
       frame.popups?.some(p=>p.zindex>=100&&inside(p.view)))return null;
    return {entry,completion:{menu,index:first+row-view.row},hit:{generation:native.generation,row,column}};
  }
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
  return {entry,window:win.window,buffer:win.buffer,tick:win.changedtick,hit,
    view:win.view,leftcol:win.leftcol,textoff:win.textoff,top:win.topline,skip:win.skipcol};
}
const sameSource=(a,b)=>a&&b&&a.entry===b.entry&&(a.completion||b.completion?
  a.completion&&b.completion&&a.completion.menu===b.completion.menu:
  a.picker||b.picker?
  a.picker&&b.picker&&a.picker.generation===b.picker.generation&&
    a.picker.row===b.picker.row&&a.picker.column===b.picker.column:
  a.window===b.window&&a.buffer===b.buffer&&a.tick===b.tick&&
  a.leftcol===b.leftcol&&a.textoff===b.textoff&&
  ['row','column','rows','columns'].every(key=>a.view?.[key]===b.view?.[key]));

// Clamp captured coordinates to the originating split, never its neighbour.
// Beyond a vertical edge, only ask for display rows supplied by Vim. Rust
// resolves the actual source byte, including on a continuation or past EOF.
function dragHit(surface,start,event){
  const frame=surface?.native?.frame;
  const win=frame?.windows.find(win=>win.window===start.window);
  if(!win||!win.native_pointer||frame.completion||frame.popups?.length)return null;
  const rect=surface.canvas.getBoundingClientRect();
  if(!rect.width||!rect.height)return null;
  const {view}=win, w=rect.width/frame.columns, h=rect.height/frame.rows;
  // Stay just inside either edge despite rounding in the inverse CSS transform.
  const clamp=(pixel,origin,cell,count)=>Math.max(origin+.01,Math.min(origin+cell*count-.01,pixel));
  const left=rect.left+view.column*w, top=rect.top+view.row*h;
  const sample=vimHit(surface,clamp(event.clientX,left,w,view.columns),
    clamp(event.clientY,top,h,view.rows));
  if(!sameSource(start,sample))return null;
  const row=(event.clientY-top)/h;
  if(row<0||row>=view.rows){
    const direction=row<0?-1:1;
    // A fast scroll can already expose more than one margin row. Crossing
    // the border must never pull a selection back into an earlier row.
    const exposed=direction*(sample.hit.sourceRowOffset??0);
    const speed=Math.max(exposed,Math.min(4,1+Math.floor((row<0?-row:row-view.rows)/2)));
    for(let i=1;i<=speed;i++){
      const target=direction<0?-i:view.rows+i-1;
      if(!win.overscan?.some(margin=>margin.row===target))break;
      sample.hit.sourceRowOffset=direction*i;
      sample.edge=true;
    }
  }
  return sample;
}

// A second click can beat the poll publishing the first click's selection.
// Compare the rendered row (apart from the selection mark), never just its
// coordinates. A new popup, query result, geometry or buffer retires the pair.
function pickerTarget(surface,sample){
  if(!sample?.picker||sample.entry!==surface?.entry)return;
  const {frame}=surface.native, [popup]=frame.popups;
  const {row,column}=sample.picker;
  // Selection pads the line to the popup width. Keep the checkbox in the
  // identity so a toggle cannot turn a pending click into a jump.
  const text=popup.runs?.filter(run=>run.row===row).map(run=>run.text).join('').trimEnd();
  if(!text)return;
  const label=text.replace(/^(\s*(?:\[[x ]\] )?)›/u,'$1 ');
  return {selected:label!==text,key:JSON.stringify([frame.window,frame.buffer,frame.changedtick,
    frame.rows,frame.columns,popup.id,popup.view,row,column,label])};
}

export function installVimSurface({viewport,canvas,getEntry,getSurface,focus,send,report,motion,polling}){
  let serial=0,press=null,moveFrame=null;
  let wheel=null,wheelFrame=null;
  let priorClick=null,repeatFrame=null;
  const locate=(event,scroll)=>vimHit(getSurface(),event.clientX,event.clientY,scroll);
  let pointerWrite=null;
  function submit(sample,motion){
    if(motion.kind==='press'||motion.kind==='drag'){
      const win=windowAt(sample);
      if(win)sample.anchor=displayRow(win,sample.hit.row-win.view.row+(sample.hit.sourceRowOffset??0));
    }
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
    press=moveFrame=wheel=wheelFrame=priorClick=repeatFrame=null;
    motion?.release?.();
    if(pointer!==undefined&&canvas.hasPointerCapture?.(pointer))canvas.releasePointerCapture(pointer);
  }
  canvas.addEventListener('pointerdown',event=>{
    if(event.defaultPrevented||event.button!==0||event.isPrimary===false||event.pointerType==='touch'||
       event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
    const start=locate(event,false);
    if(!start)return;
    const previous=priorClick;
    cancel();event.preventDefault();focus();
    if(start.tabClick){
      pointerWrite=send('tabClick',start.tabClick,start.entry);
      return;
    }
    try{canvas.setPointerCapture(event.pointerId);}catch{return;}
    if(start.completion){
      // Painting a documentation card can delay delivery of the next press.
      // Use the device event interval and require a nearby second press.
      const at=event.timeStamp??performance.now();
      const repeat=previous&&sameSource(previous.start,start)&&
        previous.start.completion.index===start.completion.index&&at>=previous.at&&at-previous.at<350&&
        Math.hypot(event.clientX-previous.x,event.clientY-previous.y)<=6;
      press={start,pointer:event.pointerId,repeat,at,x:event.clientX,y:event.clientY};
      return;
    }
    if(start.picker){
      // Send the pair together on release. Vim identifies a double click
      // from two pairs, subject to its own mousetime and popup filter.
      const target=pickerTarget(getSurface(),start);
      const repeat=target&&previous?.target?.key===target.key&&previous.start.entry===start.entry&&
        performance.now()-previous.at<350?previous:null;
      press={start,pointer:event.pointerId,target,repeat};
      return;
    }
    // Keep the exact fractional image under the mouse until release.
    motion?.capture?.(start.window);
    serial=serial%0x7fffffff+1;
    press={start,last:start,pointer:event.pointerId,gesture:serial,x:event.clientX,y:event.clientY};
    submit(start,{kind:'press',gesture:serial});
  });
  function drag(){
    moveFrame=null;
    if(!press?.position||press.start.entry!==getEntry())return;
    const sample=dragHit(getSurface(),press.start,press.position);
    if(!sample){cancel();return;}
    press.x=press.position.clientX;
    press.y=press.position.clientY;
    const last=press.last;
    if(sample.hit.row===last.hit.row&&sample.hit.column===last.hit.column&&
       (sample.hit.sourceRowOffset??0)===(last.hit.sourceRowOffset??0)&&
       sample.top===last.top&&sample.skip===last.skip){
      // Entering or leaving an already exposed edge changes repetition
      // even when no additional source byte was crossed.
      if(sample.edge&&!last.edge)press.edgeAt=performance.now();
      last.edge=sample.edge;
      return;
    }
    press.last=sample;
    press.edgeAt=performance.now();
    submit(sample,{kind:'drag',gesture:press.gesture});
  }
  canvas.addEventListener('pointermove',event=>{
    if(!press||event.pointerId!==press.pointer)return;
    if(press.start.completion||press.start.picker){
      const sample=locate(event,false);
      if(press.start.completion){
        if(!sameSource(press.start,sample)||press.start.completion.index!==sample.completion.index)cancel();
      }else if(!sameSource(press.start,sample)&&
         !(press.repeat&&press.target.key===pickerTarget(getSurface(),sample)?.key))cancel();
      return;
    }
    if(moveFrame===null&&event.clientX===press.x&&event.clientY===press.y)return;
    press.position={clientX:event.clientX,clientY:event.clientY};
    if(moveFrame===null)moveFrame=requestAnimationFrame(drag);
  });
  canvas.addEventListener('pointerup',event=>{
    if(!press||event.pointerId!==press.pointer)return;
    const {gesture,start,last,target,repeat}=press;
    const end=start.picker||start.completion?locate(event,false):dragHit(getSurface(),start,event);
    if(start.completion){
      const {at,x,y}=press;
      cancel();
      if(!sameSource(start,end)||start.completion.index!==end.completion.index||
         event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
      if(!repeat)priorClick={start,at,x,y};
      submit(end,{kind:'completion',action:repeat?'accept':'select'});
      return;
    }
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
    // Vim can expose the last target before button-up. A stationary release
    // must finish that row, never perform another edge step or undo the drag.
    const still=event.clientX===press.x&&event.clientY===press.y;
    cancel();
    if(!end||getSurface()?.entry!==start.entry)return;
    if(still){
      if(last.top===end.top&&last.skip===end.skip){
        end.hit={...last.hit,generation:end.hit.generation};
      }else{
        const win=windowAt(end);
        if(!win)return;
        const row=visibleRow(win,last.anchor);
        if(row===null)return;
        end.hit={generation:end.hit.generation,row:win.view.row+row,column:last.hit.column};
      }
    }
    submit(end,{kind:'release',gesture});
  });
  for(const name of ['pointercancel','lostpointercapture'])canvas.addEventListener(name,event=>{
    if(press&&(event?.pointerId===undefined||event.pointerId===press.pointer))cancel();
  });
  globalThis.addEventListener?.('blur',cancel);

  // A repaint of syntax, selection or the caret is not confirmation of a
  // scroll. A viewport change without the split's acknowledgement is an
  // external navigation. Only legacy frames can omit the counter.
  function windowAt(sample){
    return getSurface()?.native.frame.windows.find(win=>win.window===sample.window);
  }
  function blocked(sample){
    const sent=wheel.sent;
    if(!sent)return false;
    const win=windowAt(sample);
    if(!win)return false;
    const moved=win.topline!==sent.topline||win.skipcol!==sent.skipcol;
    if(moved&&sent.ack!==undefined&&win.scroll_ack===sent.ack){
      wheel=null;
      motion?.interrupt?.();
      return true;
    }
    if(moved||win.scroll_ack!==sent.ack){
      wheel.sent=null;
      // Vim can accept only part of a burst at EOF. Discard the unsatisfied
      // tail but preserve a reversal made while the request was in flight.
      const rows=win.scroll_rows??(win.topline-sent.topline);
      if(rows!==sent.lines&&sent.lines*wheel.delta>=0)wheel.delta=0;
      // Uncover precision distance that did not fit behind the old split
      // edge. Zero debt leaves the already painted fraction untouched.
      if(wheel.direct){
        const debt=wheel.delta+(motion?.offsets?.get(sample.window)??0);
        if(Math.abs(debt)>1e-6)motion?.precision(sample.window,debt);
      }
      return false;
    }
    if(performance.now()-sent.at>800){wheel=null;motion?.interrupt?.();return true;}
    wheel.waiting=true;
    return true;
  }
  function drain(){
    wheelFrame=null;
    if(!wheel)return;
    const sample=locate(wheel,true);
    if(!sameSource(wheel.sample,sample)){wheel=null;return;}
    if(wheel.pixels){
      motion?.precision(sample.window,wheel.pixels);
      wheel.pixels=0;
    }
    if(blocked(sample)||!Math.trunc(wheel.delta))return;
    // Poll can retire a generation in Rust while WebKit is still drawing
    // it. Keep pixel feedback immediate and send against the new view.
    if(polling?.()){
      wheel.waiting=true;
      return;
    }
    if(sample.picker){
      const direction=wheel.delta>0?'wheel_down':'wheel_up';
      wheel=null;
      pointerWrite=send('pickerInput',{...sample.picker,motion:direction},sample.entry);
      return;
    }
    if(sample.completion){
      const step=Math.sign(wheel.delta);
      wheel.delta-=step;
      submit(sample,{kind:'completion',action:step>0?'next':'previous'});
      if(Math.trunc(wheel.delta))wheel.waiting=true;
      return;
    }
    const win=windowAt(sample);
    const limit=wheel.direct?Math.max(1,Math.min(8,win.overscan?.filter(edge=>
      wheel.delta>0?edge.row>=win.view.rows:edge.row<0).length??0)):120;
    const lines=Math.max(-limit,Math.min(limit,Math.trunc(wheel.delta)));
    wheel.delta-=lines;
    wheel.sent={at:performance.now(),lines,topline:win.topline,skipcol:win.skipcol,ack:win.scroll_ack,
      presented:wheel.direct};
    wheel.waiting=true;
    submit(sample,{kind:'scroll',lines});
  }
  function afterPoll(){
    // Repeat only after a new first row arrives. A held pointer costs no
    // timer at rest and cannot run past a source change or a real edge.
    if(press?.last?.edge&&moveFrame===null&&performance.now()-press.edgeAt>=64)drag();
    if(!wheel?.waiting)return;
    wheel.waiting=false;
    if(wheelFrame===null)drain();
  }
  canvas.addEventListener('wheel',event=>{
    if(press||event.defaultPrevented||event.ctrlKey||event.shiftKey||event.altKey||event.metaKey||
       !event.deltaY||!Number.isFinite(event.deltaY)||Math.abs(event.deltaX)>Math.abs(event.deltaY))return;
    const surface=getSurface();
    const sample=vimHit(surface,event.clientX,event.clientY,true);
    if(!sample)return;
    if(repeatFrame!==null)cancel();
    priorClick=null;
    event.preventDefault();
    // WebKitGTK also reports large, isolated wheel notches in pixels.
    // Preserve accelerated samples once a precision gesture is underway.
    // WheelEvent and client coordinates are CSS pixels, independent of
    // backing resolution. Use the same displayed grid as pointer inversion.
    const rows=surface.terminal.rows.length;
    const lineHeight=surface.canvas.getBoundingClientRect().height/rows;
    const now=event.timeStamp??performance.now();
    const same=sameSource(wheel?.sample,sample);
    const direct=!sample.picker&&!sample.completion&&event.deltaMode===0&&
      (Math.abs(event.deltaY)<=2*lineHeight||
       (same&&wheel.direct&&now>=wheel.lastAt&&now-wheel.lastAt<100));
    if(!same||wheel.direct!==direct){
      // Changing device must not issue a second command against the same
      // unacknowledged top row. Only the new stream owns the presentation.
      const sent=same&&wheel.sent;
      if(sent)sent.presented=false;
      if(same&&wheel.direct)motion?.interrupt?.(true);
      wheel={sample,direct,sent,pixels:0,delta:direct?-(motion?.offsets?.get(sample.window)??0):0};
    }
    wheel.lastAt=now;
    wheel.clientX=event.clientX;wheel.clientY=event.clientY;
    const scale=event.deltaMode===1?1:event.deltaMode===2?rows:1/lineHeight;
    let amount=event.deltaY*scale;
    if(sample.completion)amount=Math.sign(amount)*Math.min(1,Math.abs(amount));
    if(direct){
      // Reverse from what is actually visible, discarding only distance
      // beyond the available margins. Account for the pending commit once.
      const visible=wheel.pixels-(motion?.offsets?.get(sample.window)??0);
      const debt=wheel.delta+(wheel.sent?.presented?wheel.sent.lines:0)-visible;
      if(debt*amount<0&&Math.abs(debt)>1e-6)wheel.delta-=debt;
      wheel.pixels+=amount;
    }
    const cap=sample.completion?8:120;
    wheel.delta=Math.max(-cap,Math.min(cap,wheel.delta+amount));
    if(Math.abs(Math.round(wheel.delta)-wheel.delta)<1e-9)wheel.delta=Math.round(wheel.delta);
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
