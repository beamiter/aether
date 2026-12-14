import {terminalWordSpan} from './terminal-word.js';

// Native selection owns gestures within one text surface. Crossing a boundary
// switches to whole regions. Read retained text, never the surrounding DOM
// (badges, prompts added by CSS, action buttons and status announcements).
const encoder=new TextEncoder();
const LIMIT=1024*1024;
const changed='The selected text changed. Select it again.';
const unavailable='The range includes hidden output or output without a retained text capture. Clear its filter or select a smaller range.';
const field=(record,kind)=>kind==='command'?record.command:
  kind==='output'&&record.output.kind==='text'?record.output.text:null;

export function regionText(parts){
  let text='';
  for(const part of parts){
    if(typeof part!=='string')throw Error(unavailable);
    if(text&&!text.endsWith('\n'))text+='\n';
    text+=part;
    if(text.length>LIMIT)throw Error('Select less text to fit the 1 MiB clipboard limit.');
  }
  if(encoder.encode(text).length>LIMIT)throw Error('Select less text to fit the 1 MiB clipboard limit.');
  if(!text||text.includes('\0'))throw Error('The selected text cannot be copied.');
  return text;
}

function sameGrid(left,right){
  return !!left&&!!right&&left.text===right.text&&left.left===right.left&&left.right===right.right&&
    left.top===right.top&&left.bottom===right.bottom;
}

export function installCommandRegions(document,{list,available,getOwner,lookup,read,copyText,feedback,grid}){
  const bar=document.querySelector('#block-region-controls'),copy=document.querySelector('#block-copy-regions');
  const dismiss=document.querySelector('#block-clear-regions');
  const viewport=grid?.canvas.closest?.('.viewport');
  const win=document.defaultView??globalThis;
  let drag=null,selection=null,operation=null,scroll=0,suppressClick=false;
  const surface=target=>viewport?.contains(target)?viewport:target?.closest?.('[data-copy-region]');
  const isRegion=node=>node&&(node===viewport||list.contains(node));
  const actual=node=>node.tagName==='TEXTAREA'?node.value:node.textContent;

  // Expand WebKit's native double-click to the same token as the live grid.
  // Work in UTF-16 offsets so an ANSI span boundary cannot split a path.
  list.addEventListener('dblclick',event=>{
    if(event.defaultPrevented||event.button!==0||event.altKey||event.ctrlKey||event.metaKey||
        event.shiftKey||!available()||selection)return;
    const node=surface(event.target);
    if(!node||!list.contains(node)||!['command','output'].includes(node.dataset.copyRegion))return;
    const text=actual(node);
    if(node.tagName==='TEXTAREA'){
      const word=terminalWordSpan(text,node.selectionStart);
      if(word)node.setSelectionRange(word.start,word.end);
      return;
    }
    const selected=document.getSelection();
    if(!selected?.rangeCount)return;
    const range=selected.getRangeAt(0);
    if(!node.contains(range.startContainer)||!node.contains(range.endContainer))return;
    const prefix=document.createRange();
    prefix.selectNodeContents(node);
    prefix.setEnd(range.startContainer,range.startOffset);
    const word=terminalWordSpan(text,prefix.toString().length);
    if(!word)return;
    const walker=document.createTreeWalker(node,4); // SHOW_TEXT
    const expanded=document.createRange();
    let offset=0;
    for(let part; (part=walker.nextNode());){
      const end=offset+part.length;
      if(word.start>=offset&&word.start<end)expanded.setStart(part,word.start-offset);
      if(word.end<=end){
        expanded.setEnd(part,word.end-offset);
        selected.removeAllRanges();
        selected.addRange(expanded);
        return;
      }
      offset=end;
    }
  });

  function surfaces(){
    const nodes=[...list.querySelectorAll('[data-copy-region]')].filter(node=>{
      const card=node.closest('.command-block');
      return card&&!card.hidden&&(node.dataset.copyRegion==='command'||card.open);
    });
    if(viewport&&grid.available())nodes.push(viewport);
    return nodes;
  }
  function partsBetween(from,to){
    const nodes=surfaces(),a=nodes.indexOf(from),b=nodes.indexOf(to);
    return a===-1||b===-1?[]:nodes.slice(Math.min(a,b),Math.max(a,b)+1);
  }
  function capture(node){
    if(node===viewport){
      const image=grid.snapshot(viewport);
      return {node,kind:'live',image,text:image?.text||null};
    }
    const kind=node.dataset.copyRegion,record=lookup(node.closest('.command-block'));
    // Keep an unavailable marker in the range. Silently skipping a filtered
    // output would make unrelated commands appear adjacent in the copy.
    const text=!node.hidden&&record&&field(record,kind);
    return {node,kind,record,text:text===actual(node)?text:null};
  }
  function highlight(next){
    for(const {node} of selection?.parts??[])delete node.dataset.regionSelected;
    selection=next;
    for(const {node} of next?.parts??[])node.dataset.regionSelected='true';
    bar.hidden=!next||!!drag;
    if(next){
      copy.textContent='Copy '+next.parts.length+' regions';
      copy.disabled=!!operation;
    }
  }
  function endDrag(){
    const pointer=drag?.pointer;
    drag=null;
    if(scroll)win.cancelAnimationFrame(scroll);
    scroll=0;
    if(pointer!==undefined&&list.hasPointerCapture?.(pointer))list.releasePointerCapture(pointer);
    delete list.dataset.selectingRegions;
  }
  function clear(){
    endDrag();
    operation=null;
    highlight(null);
  }
  function current(view){
    if(view.owner!==getOwner()||!available())return false;
    const {parts}=view,nodes=partsBetween(parts[0].node,parts.at(-1).node);
    return nodes.length===parts.length&&parts.every(({node,record,kind,text,image},i)=>{
      if(node!==nodes[i])return false;
      if(kind==='live')return sameGrid(image,grid.snapshot(node));
      if(node.hidden)return false;
      const next=lookup(node.closest('.command-block'));
      return next&&record&&next.sequence===record.sequence&&next.revision===record.revision&&
        field(next,kind)===text&&actual(node)===text;
    });
  }
  function invalidate(){
    if(drag||selection||operation)clear();
  }
  function gridChanged(){
    const last=selection?.parts.at(-1);
    if(last?.kind==='live'&&!sameGrid(last.image,grid.snapshot(viewport)))invalidate();
  }
  function visibilityChanged(){
    if(selection&&!current(selection))clear();
  }
  function nativeRange(){
    if(!copyText||!available())return null;
    const editing=document.activeElement;
    if(editing?.tagName==='TEXTAREA'&&!editing.hidden&&editing.readOnly&&editing.selectionStart!==editing.selectionEnd&&
        editing.dataset.copyRegion&&list.contains(editing)){
      return {node:editing,text:editing.value.slice(editing.selectionStart,editing.selectionEnd)};
    }
    if(editing&&editing!==document.body&&!list.contains(editing)&&!bar.contains(editing))return null;
    const range=document.getSelection?.();
    if(!range||range.isCollapsed||!range.rangeCount)return null;
    const node=range.anchorNode?.parentElement?.closest('[data-copy-region]');
    if(!node||node.hidden||!list.contains(node)||!node.contains(range.focusNode))return null;
    const card=node.closest('.command-block');
    if(!card||card.hidden||!card.open&&node.dataset.copyRegion!=='command')return null;
    const text=range.toString();
    return text?{node,text}:null;
  }
  const copySelection=()=>readSelection(true);
  async function readSelection(write){
    if(operation||drag||!available()||!copyText)return;
    const native=nativeRange();
    const view=native?{owner:getOwner(),parts:[capture(native.node)]}:selection;
    if(!view)return;
    const pending=operation={};
    copy.disabled=true;
    try{
      const text=regionText(native?[native.text]:view.parts.map(part=>part.text));
      if(!current(view))throw Error(changed);
      const records=await read(view.owner);
      if(operation!==pending)return;
      if(!current(view)||!view.parts.every(part=>{
        if(part.kind==='live')return true;
        const fresh=records.find(item=>item.sequence===part.record.sequence&&item.revision===part.record.revision);
        return fresh&&field(fresh,part.kind)===part.text;
      }))throw Error(changed);
      if(native){
        const latest=nativeRange();
        if(latest?.node!==native.node||latest.text!==text)throw Error(changed);
      }else if(selection!==view)return;
      if(!write)return text;
      await copyText(text);
      if(operation===pending)feedback(native?'Text copied.':view.parts.length+' regions copied.');
    }catch(error){
      if(!write)throw error;
      if(operation===pending)feedback(String(error?.message??error));
    }finally{
      if(operation===pending){operation=null;copy.disabled=false;}
    }
  }

  function update(x,y){
    const hit=surface(document.elementFromPoint(x,y));
    if(!isRegion(hit))return;
    if(drag.last===hit)return;
    drag.last=hit;
    if(hit===drag.start&&!drag.crossed)return;
    if(!drag.crossed){
      drag.crossed=true;
      grid?.clear();
      document.getSelection()?.removeAllRanges();
      if(drag.start.tagName==='TEXTAREA')drag.start.setSelectionRange(0,0);
      list.dataset.selectingRegions='true';
      try{list.setPointerCapture?.(drag.pointer);}catch{clear();return;}
    }
    const nodes=partsBetween(drag.start,hit);
    if(nodes.length<2){highlight(null);return;}
    highlight({owner:drag.owner,parts:nodes.map(capture)});
  }
  function autoScroll(){
    scroll=0;
    if(!drag?.crossed)return;
    const {x,y}=drag,rect=list.getBoundingClientRect();
    if(x<rect.left||x>rect.right||y<rect.top||y>rect.bottom)return;
    const step=y<rect.top+22?-12:y>rect.bottom-22?12:0;
    if(!step)return;
    const old=list.scrollTop;
    list.scrollTop+=step;
    if(old===list.scrollTop)return;
    update(x,y);
    if(drag)scroll=win.requestAnimationFrame(autoScroll);
  }
  document.addEventListener?.('pointerdown',event=>{
    if(event.isPrimary===false||event.button!==0)return;
    suppressClick=false;
    if(bar.contains(event.target))return;
    invalidate();
    if(event.defaultPrevented||event.pointerType!=='mouse'||!copyText||!available()||
        event.shiftKey||event.altKey||event.ctrlKey||event.metaKey)return;
    const start=surface(event.target);
    if(!isRegion(start)||(start===viewport&&(event.target!==grid.canvas||!grid.available())))return;
    drag={owner:getOwner(),start,last:start,pointer:event.pointerId,x:event.clientX,y:event.clientY};
  },true);
  document.addEventListener?.('pointermove',event=>{
    if(!drag||event.pointerId!==drag.pointer)return;
    if(!drag.crossed&&Math.hypot(event.clientX-drag.x,event.clientY-drag.y)<5)return;
    update(event.clientX,event.clientY);
    if(!drag?.crossed)return;
    event.preventDefault();
    drag.x=event.clientX;drag.y=event.clientY;
    if(!scroll)scroll=win.requestAnimationFrame(autoScroll);
  },true);
  document.addEventListener?.('pointerup',event=>{
    if(!drag||event.pointerId!==drag.pointer||event.button!==0)return;
    if(!drag.crossed){endDrag();return;}
    event.preventDefault();
    suppressClick=true;
    const hit=surface(document.elementFromPoint(event.clientX,event.clientY));
    if(!isRegion(hit)){clear();return;}
    update(event.clientX,event.clientY);
    endDrag();
    document.getSelection()?.removeAllRanges();
    if(!selection)return;
    if(selection.parts.some(part=>!part.text)){clear();feedback(unavailable);return;}
    if(!current(selection)){clear();feedback(changed);return;}
    bar.hidden=false;
    list.focus({preventScroll:true});
  },true);
  document.addEventListener?.('click',event=>{
    if(!suppressClick||!event.detail)return;
    suppressClick=false;
    event.preventDefault();event.stopPropagation();
  },true);
  document.addEventListener?.('pointercancel',event=>{
    if(drag?.pointer===event.pointerId)clear();
  },true);
  list.addEventListener('lostpointercapture',event=>{
    if(drag?.crossed&&event.target===list&&drag.pointer===event.pointerId)clear();
  });
  win.addEventListener?.('blur',()=>{if(drag)clear();});
  document.addEventListener?.('keydown',event=>{
    if(event.defaultPrevented||event.isComposing||event.keyCode===229||!selection)return;
    if(event.key==='Escape'&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&!event.shiftKey){
      event.preventDefault();clear();return;
    }
    if(event.ctrlKey&&!event.altKey&&!event.metaKey&&!event.shiftKey&&event.key.toLowerCase()==='c'&&
        (list.contains(event.target)||bar.contains(event.target))){
      event.preventDefault();
      if(!event.repeat)void copySelection();
    }
  },true);
  copy.addEventListener('click',copySelection);
  dismiss.addEventListener('click',()=>{clear();list.focus({preventScroll:true});});
  viewport?.addEventListener('scroll',gridChanged,{passive:true});
  return {invalidate,gridChanged,visibilityChanged,hasSelection:()=>!!selection||!!nativeRange(),
    selectionText:()=>readSelection(false),copySelection};
}
