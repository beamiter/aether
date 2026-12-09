// Gestures carry only this document's retained pane identity. Moving a pane
// never synthesizes shell input or transfers ownership from a drag payload.
export function paneDropEdge(rect,x,y) {
  if(!rect||rect.width<=0||rect.height<=0||x<rect.left||y<rect.top||x>rect.right||y>rect.bottom)return null;
  const edges=[['left',(x-rect.left)/rect.width],['right',(rect.right-x)/rect.width],
    ['top',(y-rect.top)/rect.height],['bottom',(rect.bottom-y)/rect.height]];
  edges.sort((a,b)=>a[1]-b[1]);
  return edges[0][1]<=.25?edges[0][0]:null;
}

export function installPaneDrag(document,{capture,valid,targets,tabBar,tabBars=[tabBar],move,park}) {
  let gesture=null,preview=null;
  const suppressed=new WeakSet();
  function clearPreview(){
    if(preview)delete preview.dataset.dropEdge;
    preview=null;for(const bar of tabBars)delete bar.dataset.paneDrop;
  }
  function targetAt(x,y){
    for(const target of targets()){
      const edge=paneDropEdge(target.element.getBoundingClientRect(),x,y);
      if(edge&&target.epoch!==gesture.snapshot.epoch)return {...target,edge};
    }
    return null;
  }
  function tabAt(x,y){
    return tabBars.find(bar=>{const rect=bar.getBoundingClientRect();
      return rect.width>0&&rect.height>0&&x>=rect.left&&x<=rect.right&&y>=rect.top&&y<=rect.bottom;});
  }
  function finish(event,cancel=false){
    if(!gesture||event&&event.pointerId!==gesture.pointerId)return;
    const current=gesture;gesture=null;clearPreview();
    if(current.source.hasPointerCapture?.(current.pointerId))current.source.releasePointerCapture(current.pointerId);
    if(!current.dragging)return;
    suppressed.add(current.source);setTimeout(()=>suppressed.delete(current.source),0);
    event?.preventDefault();
    if(cancel||!valid(current.snapshot))return;
    if(current.snapshot.kind==='pane'&&tabAt(event.clientX,event.clientY)){
      void park(current.snapshot);return;
    }
    // Resolve against the final pointer position, never a stale hover preview.
    gesture=current;
    const target=targetAt(event.clientX,event.clientY);
    gesture=null;
    if(target)void move(current.snapshot,target.epoch,target.edge);
  }
  document.addEventListener('pointerdown',event=>{
    if(gesture||event.button!==0||event.isPrimary===false||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey)return;
    const source=event.target?.closest?.('[data-pane-drag-source]');
    if(!source||source.disabled)return;
    const snapshot=capture(Number(source.dataset.paneDragSource),source.dataset.paneDragKind);
    if(!snapshot)return;
    gesture={source,snapshot,pointerId:event.pointerId,x:event.clientX,y:event.clientY,dragging:false};
  });
  document.addEventListener('pointermove',event=>{
    if(!gesture||event.pointerId!==gesture.pointerId)return;
    if(!valid(gesture.snapshot)){finish(event,true);return;}
    if(!gesture.dragging){
      if(Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)<7)return;
      gesture.dragging=true;gesture.source.setPointerCapture?.(event.pointerId);
    }
    event.preventDefault();clearPreview();
    const tab=gesture.snapshot.kind==='pane'&&tabAt(event.clientX,event.clientY);
    if(tab){tab.dataset.paneDrop='true';return;}
    const target=targetAt(event.clientX,event.clientY);
    if(target){preview=target.element;preview.dataset.dropEdge=target.edge;}
  });
  document.addEventListener('pointerup',event=>finish(event));
  document.addEventListener('pointercancel',event=>finish(event,true));
  document.addEventListener('keydown',event=>{if(event.key==='Escape'&&gesture){event.preventDefault();finish(null,true);}});
  document.addEventListener('click',event=>{
    const source=event.target?.closest?.('[data-pane-drag-source]');
    if(source&&suppressed.has(source)){suppressed.delete(source);event.preventDefault();event.stopImmediatePropagation();}
  },true);
  return {cancel:()=>finish(null,true)};
}
