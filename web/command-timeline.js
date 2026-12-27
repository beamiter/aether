// One keyboard stop for the visible chronological records. A drag retains the
// ordered row objects it started on, so neither filtering nor a new completion
// can retarget its endpoints before release.
export function installCommandTimeline(document,{choose,review,goLive}){
  const rail=document.querySelector('#block-timeline'),tip=document.querySelector('#block-timeline-tip');
  const steps=new Map([['ArrowRight',1],['ArrowUp',1],['ArrowLeft',-1],['ArrowDown',-1],
    ['PageUp',-10],['PageDown',10]]);
  let rows=[],marks=[],cursor=-1,press=null,ready=false;
  let hover=-1,preview=null,lastRect=null;
  const describe=row=>[
    '#'+row.sequence,row.record.exit===null?'Exit unknown':'Exit '+row.record.exit,
    row.elapsed,row.bookmarked?'Bookmarked':'',
    row.record.command.slice(0,120).replace(/[\p{Cc}\p{Cf}]/gu,' '),
  ].filter(Boolean).join(' · ');
  function indexAt(event,r){
    if(!ready||r.width<=0||event.clientY<r.top-16||event.clientY>r.bottom+16||
        event.clientX<r.left-4||event.clientX>r.right+4)return -1;
    return Math.max(0,Math.min(rows.length-1,Math.floor((event.clientX-r.left)/r.width*rows.length)));
  }
  function positionTip(index,rect){
    if(!tip.style)return;
    const top=(rail.offsetTop??0)+(rail.offsetHeight??0);
    const panel=tip.offsetParent??rail.parentElement;
    const bounds=panel?.getBoundingClientRect?.();
    const width=tip.offsetWidth||0;
    if(top>0){
      const value=(top+4)+'px';
      if(tip.style.top!==value)tip.style.top=value;
    }else tip.style.removeProperty?.('top');
    if(!rect||rect.width<=0){
      tip.style.removeProperty?.('left');
      return;
    }
    const anchor=rect.left-(bounds?.left??0)+(index+.5)/rows.length*rect.width;
    const left=Math.max(10,Math.min((bounds?.width||rect.width)-width-10,anchor-width/2));
    const value=Math.round(left)+'px';
    if(tip.style.left!==value)tip.style.left=value;
  }

  // Paint only the two ends outside the overlap, including reverse drags.
  function paintOutside(range,overlap,show){
    if(!range)return;
    const paint=i=>{
      if(show)marks[i].dataset.preview='true';
      else delete marks[i].dataset.preview;
    };
    for(let i=range.first;i<=range.last&&(!overlap||i<overlap.first);i++)paint(i);
    if(overlap)for(let i=range.last;i>=range.first&&i>overlap.last;i--)paint(i);
  }
  const tipLabel=index=>(press&&press.start!==index?(1+Math.abs(press.start-index))+' selected · ':'')+describe(rows[index]);
  function hint(index,rect=index>=0?rail.getBoundingClientRect?.():null){
    const dragging=!!press&&index>=0;
    if(index===hover&&dragging===!!preview){
      if(index>=0&&rect&&(rect.width!==lastRect?.width||rect.left!==lastRect?.left||rect.top!==lastRect?.top)){
        lastRect=rect;
        positionTip(index,rect);
      }
      return;
    }
    const next=dragging?{first:Math.min(press.start,index),last:Math.max(press.start,index)}:null;
    paintOutside(preview,next,false);
    paintOutside(next,preview,true);
    preview=next;
    if(hover!==index){
      if(hover>=0)delete marks[hover].dataset.hover;
      hover=index;
      if(hover>=0)marks[hover].dataset.hover='true';
    }
    if(index<0){
      lastRect=null;
      tip.hidden=true;tip.textContent='';
      return;
    }
    const label=tipLabel(index);
    if(tip.textContent!==label)tip.textContent=label;
    if(tip.hidden)tip.hidden=false;
    lastRect=rect;
    positionTip(index,rect);
  }
  function cancel(){
    const pointer=press?.pointer;
    press=null;
    if(pointer!==undefined&&rail.hasPointerCapture?.(pointer))rail.releasePointerCapture(pointer);
    hint(-1);
  }
  rail.addEventListener('pointerdown',event=>{
    if(!ready||press||event.button!==0||event.isPrimary===false||event.ctrlKey||event.metaKey||event.altKey)return;
    const snapshot=rows,rect=rail.getBoundingClientRect(),start=indexAt(event,rect);
    if(start<0)return;
    event.preventDefault();
    rail.focus({preventScroll:true});
    if(!ready||snapshot!==rows)return;
    press={start,pointer:event.pointerId,extend:event.shiftKey};
    try{rail.setPointerCapture?.(event.pointerId);}catch{cancel();return;}
    hint(start,rect);
  });
  rail.addEventListener('pointermove',event=>{
    if(!ready||press&&event.pointerId!==press.pointer)return;
    const rect=rail.getBoundingClientRect();
    hint(indexAt(event,rect),rect);
  });
  rail.addEventListener('pointerleave',()=>{if(!press)hint(-1);});
  rail.addEventListener('pointerup',event=>{
    if(!press||press.pointer!==event.pointerId)return;
    const snapshot=rows,{start,extend}=press,index=indexAt(event,rail.getBoundingClientRect());
    cancel();
    if(index!==-1&&ready&&snapshot===rows)choose(rows[index],start!==index?rows[start]:null,extend,false);
  });
  for(const name of ['pointercancel','lostpointercapture']){
    rail.addEventListener(name,event=>{if(press&&event.pointerId===press.pointer)cancel();});
  }
  rail.addEventListener('blur',cancel);
  rail.addEventListener('keydown',event=>{
    if(!ready||event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.altKey||event.metaKey)return;
    const last=rows.length-1,offset=steps.get(event.key);
    let index=event.key==='Home'?0:event.key==='End'?last:offset?Math.max(0,Math.min(last,cursor+offset)):-1;
    const failure=event.key==='['||event.key===']';
    if(failure){
      const dir=event.key==='['?-1:1;
      for(let i=cursor+dir;i>=0&&i<rows.length;i+=dir){
        if(rows[i].failed){index=i;break;}
      }
    }
    if(index!==-1){
      event.preventDefault();
      if(press)cancel();
      const snapshot=rows;
      const extend=!failure&&event.shiftKey;
      // On first focus the slider already points at the newest command
      // even though there is no active card to anchor a Shift selection.
      const anchor=extend&&marks[cursor].dataset.current!=='true'?rows[cursor]:null;
      choose(rows[index],anchor,extend,true);
      if(ready&&snapshot===rows)hint(index);
    }else if(event.key==='Escape'){
      event.preventDefault();
      if(press)cancel();else if(!event.repeat)goLive();
    }else if(event.key==='Enter'||event.key===' '){
      event.preventDefault();
      if(event.repeat||press)return;
      if(event.key==='Enter'&&marks[cursor].dataset.current==='true')review();
      else choose(rows[cursor],null,event.shiftKey,false);
    }
  });
  function aria(key,value){
    if(rail.getAttribute?.(key)!==value)rail.setAttribute(key,value);
  }
  function update(visible,current,selection,enabled){
    const changed=rows.length!==visible.length||rows.some((row,i)=>row!==visible[i]);
    const hidden=visible.length<2;
    ready=!hidden&&enabled;
    if(changed||!ready)cancel();
    if(changed){
      rows=visible.slice();
      // Span identity is positional only. A new snapshot still cancels
      // gestures even when every visible marker looks the same.
      if(marks.length!==rows.length){
        marks=rows.map(()=>document.createElement('span'));
        rail.replaceChildren(...marks);
      }
    }
    if(rail.hidden!==hidden)rail.hidden=hidden;
    const tabIndex=ready?0:-1;
    if(rail.tabIndex!==tabIndex)rail.tabIndex=tabIndex;
    aria('aria-disabled',String(!ready));
    if(hidden){
      cursor=-1;
      aria('aria-valuemax','1');
      aria('aria-valuenow','1');
      aria('aria-valuetext','');
      return;
    }
    const active=rows.indexOf(current);
    cursor=active<0?rows.length-1:active;
    aria('aria-valuemax',String(rows.length));
    aria('aria-valuenow',String(cursor+1));
    aria('aria-valuetext',describe(rows[cursor]));
    rows.forEach((row,i)=>{
      const state=marks[i].dataset;
      const outcome=row.failed?'failed':row.record.exit===0?'ok':'unknown';
      const slow=String(row.slow),bookmarked=String(row.bookmarked),included=String(selection.has(row.revision));
      const selected=String(i===active);
      if(state.outcome!==outcome)state.outcome=outcome;
      if(state.slow!==slow)state.slow=slow;
      if(state.bookmarked!==bookmarked)state.bookmarked=bookmarked;
      if(state.included!==included)state.included=included;
      if(state.current!==selected)state.current=selected;
    });
    if(hover>=0){
      const label=tipLabel(hover);
      if(tip.textContent!==label){
        tip.textContent=label;
        positionTip(hover,rail.getBoundingClientRect?.());
      }
    }
  }
  return {update,cancel};
}
