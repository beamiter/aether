// Gestures carry only this document's retained pane identity. Moving a pane
// never synthesizes shell input or transfers ownership from a drag payload.
export function paneDropEdge(rect,x,y) {
  if(!rect||rect.width<=0||rect.height<=0||x<rect.left||y<rect.top||x>rect.right||y>rect.bottom)return null;
  const edges=[['left',(x-rect.left)/rect.width],['right',(rect.right-x)/rect.width],
    ['top',(y-rect.top)/rect.height],['bottom',(rect.bottom-y)/rect.height]];
  edges.sort((a,b)=>a[1]-b[1]);
  return edges[0][1]<=.25?edges[0][0]:null;
}

function contains(rect,x,y){
  return rect.width>0&&rect.height>0&&x>=rect.left&&x<=rect.right&&y>=rect.top&&y<=rect.bottom;
}

// A dwell preview is geometry only. It never mounts a second terminal or
// switches the active attachment. The caller validates both identities again
// when committing the final edge.
export function installPaneDrag(document,{
  capture,valid,targets,tabBar,tabBars=[tabBar],move,park,
  groupTabs=()=>[],vertical=false,previewGroup,reorder,hoverDelay=350,restoreFocus=()=>{},
}){
  let gesture=null,edgeElement=null,hover=null,destination=null,timer=null;
  const suppressed=new WeakSet();
  function clearEdge(){
    if(edgeElement)delete edgeElement.dataset.dropEdge;
    edgeElement=null;for(const bar of tabBars)delete bar.dataset.paneDrop;
    if(hover)delete hover.dataset.insertSide;
  }
  function stopHover(keepPreview=false){
    clearTimeout(timer);timer=null;
    if(hover){delete hover.dataset.previewGroup;delete hover.dataset.insertSide;}
    hover=null;
    if(!keepPreview){destination?.close();destination=null;}
  }
  function targetAt(current,x,y){
    if(current.snapshot.groupOnly)return null;
    const candidates=destination?destination.targets:targets();
    for(const target of candidates){
      const edge=paneDropEdge(target.element.getBoundingClientRect(),x,y);
      if(edge&&target.epoch!==current.snapshot.epoch)return {...target,edge};
    }
    return null;
  }
  const tabAt=(x,y)=>tabBars.find(bar=>contains(bar.getBoundingClientRect(),x,y));
  function groupAt(x,y){
    return groupTabs().find(button=>!button.disabled&&contains(button.getBoundingClientRect(),x,y));
  }
  function before(button,x,y){
    const rect=button.getBoundingClientRect();
    return vertical?y<rect.top+rect.height/2:x<rect.left+rect.width/2;
  }
  function canReorder(snapshot,button){
    return reorder&&snapshot.groupId&&button&&snapshot.groupId!==button.dataset.groupId&&
      snapshot.pinned===(button.dataset.pinned==='true');
  }
  function overTab(bar,x,y){
    const button=groupAt(x,y),current=gesture,{snapshot}=current;
    if(button!==hover){
      stopHover();hover=button;
      if(button&&previewGroup&&!snapshot.groupOnly&&button.dataset.groupId!==snapshot.sourceId&&
          button.getAttribute('aria-current')!=='true'){
        button.dataset.previewGroup='pending';
        timer=setTimeout(()=>{
          timer=null;
          if(gesture!==current||hover!==button||!valid(snapshot)||button.disabled||
             groupAt(current.x,current.y)!==button){finish(null,true);return;}
          destination=previewGroup(snapshot,button.dataset.groupId);
          if(destination)button.dataset.previewGroup='shown';
          else finish(null,true);
        },hoverDelay);
      }
    }
    if(canReorder(snapshot,button))button.dataset.insertSide=before(button,x,y)?'before':'after';
    else if(snapshot.kind==='pane')bar.dataset.paneDrop='true';
  }
  function finish(event,cancel=false){
    if(!gesture||event?.pointerId!==undefined&&event.pointerId!==gesture.pointerId)return;
    const current=gesture,{snapshot,source,pointerId,dragging}=current;
    gesture=null;
    const x=event?.clientX,y=event?.clientY;
    const accepted=dragging&&!cancel&&valid(snapshot)&&(!destination||destination.valid());
    const bar=accepted&&tabAt(x,y),button=bar&&groupAt(x,y);
    const target=accepted&&!bar&&targetAt(current,x,y),group=destination?.group;
    clearEdge();stopHover();
    if(source.hasPointerCapture?.(pointerId))source.releasePointerCapture(pointerId);
    if(!dragging)return;
    // Escape can cancel while the pointer is still held. Retire this click
    // until the next press so a late release cannot activate another tab.
    suppressed.add(source);
    event?.preventDefault();
    restoreFocus(source);
    if(!accepted)return;
    if(canReorder(snapshot,button))void reorder(snapshot,button.dataset.groupId,before(button,x,y));
    else if(bar&&snapshot.kind==='pane')void park(snapshot);
    else if(target){
      if(group)void move(snapshot,target.epoch,target.edge,group);
      else void move(snapshot,target.epoch,target.edge);
    }
  }
  document.addEventListener('pointerdown',event=>{
    if(gesture||event.button!==0||event.isPrimary===false||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey)return;
    const source=event.target?.closest?.('[data-pane-drag-source]');
    if(!source||source.disabled)return;
    suppressed.delete(source);
    const snapshot=capture(Number(source.dataset.paneDragSource),source.dataset.paneDragKind,source.dataset.groupId);
    if(!snapshot)return;
    gesture={source,snapshot,pointerId:event.pointerId,x:event.clientX,y:event.clientY,dragging:false};
  });
  document.addEventListener('pointermove',event=>{
    if(!gesture||event.pointerId!==gesture.pointerId)return;
    if(!valid(gesture.snapshot)||destination&&!destination.valid()){finish(event,true);return;}
    if(!gesture.dragging){
      if(Math.hypot(event.clientX-gesture.x,event.clientY-gesture.y)<7)return;
      gesture.dragging=true;
      try{gesture.source.setPointerCapture?.(event.pointerId);}catch{finish(event,true);return;}
    }
    event.preventDefault();clearEdge();
    const x=gesture.x=event.clientX,y=gesture.y=event.clientY,bar=tabAt(x,y);
    if(bar){overTab(bar,x,y);return;}
    if(hover)stopHover(true);
    const target=targetAt(gesture,x,y);
    if(target){edgeElement=target.element;edgeElement.dataset.dropEdge=target.edge;}
  });
  document.addEventListener('pointerup',event=>finish(event));
  for(const name of ['pointercancel','lostpointercapture'])document.addEventListener(name,event=>finish(event,true));
  document.addEventListener('visibilitychange',()=>{if(document.hidden)finish(null,true);});
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&gesture){event.preventDefault();event.stopImmediatePropagation();finish(null,true);}
  },true);
  document.addEventListener('click',event=>{
    const source=event.target?.closest?.('[data-pane-drag-source]');
    if(event.detail!==0&&source&&suppressed.has(source)){suppressed.delete(source);event.preventDefault();event.stopImmediatePropagation();}
  },true);
  return {cancel:()=>finish(null,true)};
}
