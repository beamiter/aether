// One keyboard stop for the visible chronological records. A drag retains the
// ordered row objects it started on, so neither filtering nor a new completion
// can retarget its endpoints before release.
export function installCommandTimeline(document,{choose,review,goLive}){
  const rail=document.querySelector('#block-timeline'),tip=document.querySelector('#block-timeline-tip');
  let rows=[],marks=[],cursor=-1,press=null,ready=false;
  const describe=row=>[
    '#'+row.sequence,row.record.exit===null?'Exit unknown':'Exit '+row.record.exit,
    row.elapsed,row.bookmarked?'Bookmarked':'',
    row.record.command.slice(0,120).replace(/[\p{Cc}\p{Cf}]/gu,' '),
  ].filter(Boolean).join(' · ');
  function indexAt(event){
    const r=rail.getBoundingClientRect();
    if(!ready||r.width<=0||event.clientY<r.top-16||event.clientY>r.bottom+16||
        event.clientX<r.left-4||event.clientX>r.right+4)return -1;
    return Math.max(0,Math.min(rows.length-1,Math.floor((event.clientX-r.left)/r.width*rows.length)));
  }
  function positionTip(index){
    if(!tip.style)return;
    const top=(rail.offsetTop??0)+(rail.offsetHeight??0);
    if(top>0)tip.style.top=(top+4)+'px';
    else tip.style.removeProperty?.('top');
    const railRect=rail.getBoundingClientRect?.();
    const panelRect=tip.offsetParent?.getBoundingClientRect?.()??rail.parentElement?.getBoundingClientRect?.();
    if(!railRect||railRect.width<=0||!rows.length){
      tip.style.removeProperty?.('left');
      return;
    }
    const ratio=(index+0.5)/rows.length;
    const containerWidth=panelRect?.width||railRect.width;
    const anchorX=(railRect.left-(panelRect?.left??0))+ratio*railRect.width;
    const tipWidth=tip.offsetWidth||0;
    if(tipWidth>0&&containerWidth>0){
      const margin=10;
      const clamped=Math.max(margin,Math.min(containerWidth-tipWidth-margin,anchorX-tipWidth/2));
      tip.style.left=Math.round(clamped)+'px';
    }else{
      const margin=10;
      const clamped=Math.max(margin,Math.min(Math.max(margin,containerWidth-margin),anchorX));
      tip.style.left=Math.round(clamped)+'px';
    }
  }
  function hint(index){
    if(index>=0){
      tip.textContent=(press&&press.start!==index?(1+Math.abs(press.start-index))+' selected · ':'')+describe(rows[index]);
      tip.hidden=false;
      positionTip(index);
    }else{
      tip.hidden=true;tip.textContent='';
    }
    for(let i=0;i<marks.length;i++){
      const active=press&&index>=0&&i>=Math.min(press.start,index)&&i<=Math.max(press.start,index);
      if(active)marks[i].dataset.preview='true';
      else delete marks[i].dataset.preview;
      if(index===i)marks[i].dataset.hover='true';
      else delete marks[i].dataset.hover;
    }
  }
  function cancel(){
    const pointer=press?.pointer;
    press=null;
    if(pointer!==undefined&&rail.hasPointerCapture?.(pointer))rail.releasePointerCapture(pointer);
    hint(-1);
  }
  rail.addEventListener('pointerdown',event=>{
    if(press||event.button!==0||event.isPrimary===false||event.ctrlKey||event.metaKey||event.altKey)return;
    const start=indexAt(event);
    if(start<0)return;
    event.preventDefault();
    rail.focus({preventScroll:true});
    press={start,pointer:event.pointerId,extend:event.shiftKey};
    try{rail.setPointerCapture?.(event.pointerId);}catch{cancel();return;}
    hint(start);
  });
  rail.addEventListener('pointermove',event=>{
    if(!press||event.pointerId===press.pointer)hint(indexAt(event));
  });
  rail.addEventListener('pointerleave',()=>{if(!press)hint(-1);});
  rail.addEventListener('pointerup',event=>{
    if(!press||press.pointer!==event.pointerId)return;
    const {start,extend}=press,index=indexAt(event);
    cancel();
    if(index!==-1)choose(rows[index],start!==index?rows[start]:null,extend,false);
  });
  for(const name of ['pointercancel','lostpointercapture','blur'])rail.addEventListener(name,cancel);
  rail.addEventListener('keydown',event=>{
    if(!ready||event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.altKey||event.metaKey)return;
    const last=rows.length-1,offset=event.key==='ArrowRight'||event.key==='ArrowUp'?1:
      event.key==='ArrowLeft'||event.key==='ArrowDown'?-1:0;
    const index=event.key==='Home'?0:event.key==='End'?last:offset?Math.max(0,Math.min(last,cursor+offset)):-1;
    if(index!==-1){
      event.preventDefault();cancel();
      choose(rows[index],null,event.shiftKey,true);hint(index);
    }else if(event.key==='['||event.key===']'){
      const dir=event.key==='['?-1:1;
      let next=-1;
      for(let i=cursor+dir;i>=0&&i<rows.length;i+=dir){
        if(rows[i].failed){next=i;break;}
      }
      if(next!==-1){
        event.preventDefault();cancel();
        choose(rows[next],null,false,true);hint(next);
      }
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
  function update(visible,current,selection,enabled){
    const changed=rows.length!==visible.length||rows.some((row,i)=>row!==visible[i]);
    rail.hidden=visible.length<2;
    ready=!rail.hidden&&enabled;
    if(changed||!ready)cancel();
    if(changed){
      rows=visible;
      marks=rows.map(()=>document.createElement('span'));
      rail.replaceChildren(...marks);
    }
    rail.tabIndex=ready?0:-1;
    rail.setAttribute('aria-disabled',String(!ready));
    if(rail.hidden)return;
    cursor=current?rows.indexOf(current):rows.length-1;
    rail.setAttribute('aria-valuemax',String(rows.length));
    rail.setAttribute('aria-valuenow',String(cursor+1));
    rail.setAttribute('aria-valuetext',describe(rows[cursor]));
    rows.forEach((row,i)=>{
      const mark=marks[i];
      mark.dataset.outcome=row.failed?'failed':row.record.exit===0?'ok':'unknown';
      mark.dataset.slow=String(row.slow);
      mark.dataset.bookmarked=String(row.bookmarked);
      mark.dataset.included=String(selection.has(row.revision));
      mark.dataset.current=String(row===current);
    });
  }
  return {update,cancel};
}
