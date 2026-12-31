const storageKey='aether.previewPanelWidth';
const property='--preview-width';

// Keep the committed width separate from an in-progress drag. In particular,
// a cancelled pointer or a window switch must not change the next session.
export function installPreviewResize(document,panel,hold){
 const win=document.defaultView;
 const handle=document.querySelector('#preview-resize-handle');
 const dock=document.querySelector('#preview-dock-toggle');
 if(!win||!handle||!panel.style?.setProperty)return {cancel(){}};
 let drag=null;
 const maximum=()=>Math.round(win.innerWidth*.88);
 const measured=()=>Math.round(panel.getBoundingClientRect().width);
 const setWide=wide=>{
  panel.classList.toggle('preview-wide',wide);
  dock.setAttribute('aria-pressed',String(wide));
 };
 function describe(){
  const width=measured();
  if(!width)return;
  const max=Math.max(maximum(),width),min=Math.min(300,max);
  handle.setAttribute('aria-valuemin',String(min));
  handle.setAttribute('aria-valuemax',String(max));
  handle.setAttribute('aria-valuenow',String(width));
  handle.setAttribute('aria-valuetext',width+' pixels');
  handle.setAttribute('aria-disabled',String(min===max));
  handle.tabIndex=min===max?-1:0;
 }
 function persist(width){
  try{
   if(width==null)win.localStorage.removeItem(storageKey);
   else win.localStorage.setItem(storageKey,String(width));
  }catch{}
 }
 try{
  const width=Number(win.localStorage.getItem(storageKey));
  if(Number.isSafeInteger(width)&&width>=300)panel.style.setProperty(property,width+'px');
 }catch{}

 function resize(width){
  const value=Math.max(300,Math.min(maximum(),Math.round(width)));
  setWide(false);
  panel.style.setProperty(property,value+'px');
  return value;
 }
 function reset(){
  cancel();
  panel.style.removeProperty(property);
  setWide(false);
  persist(null);
 }
 function move(event){
  if(!drag||event.pointerId!==drag.id)return;
  if(panel.hidden)return cancel();
  drag.value=resize(drag.width+drag.x-event.clientX);
 }
 function finish(event){
  if(!drag||event&&event.pointerId!==drag.id)return;
  const previous=drag;
  drag=null;
  win.removeEventListener('pointermove',move);
  win.removeEventListener('pointerup',finish);
  win.removeEventListener('pointercancel',finish);
  win.removeEventListener('blur',cancel);
  panel.classList.remove('resizing');
  if(previous.value==null)return;
  if(event?.type==='pointerup'&&!panel.hidden)persist(previous.value);
  else{
   panel.style.setProperty(property,previous.custom);
   setWide(previous.wide);
  }
 }
 function cancel(){finish();}
 handle.addEventListener('pointerdown',event=>{
  if(drag||event.button!==0||event.isPrimary===false||panel.hidden||handle.tabIndex<0)return;
  event.preventDefault();
  handle.focus({preventScroll:true});
  drag={id:event.pointerId,x:event.clientX,width:measured(),
   custom:panel.style.getPropertyValue(property),wide:panel.classList.contains('preview-wide')};
  panel.classList.add('resizing');
  win.addEventListener('pointermove',move);
  win.addEventListener('pointerup',finish);
  win.addEventListener('pointercancel',finish);
  win.addEventListener('blur',cancel);
 });
 handle.addEventListener('dblclick',reset);
 handle.addEventListener('keydown',event=>{
  if(event.defaultPrevented||event.isComposing||event.keyCode===229||event.ctrlKey||event.altKey||event.metaKey)return;
  const {key}=event;
  if(drag&&key==='Escape'){
   event.preventDefault();
   hold(event);
   cancel();
   return;
  }
  if(drag)return;
  if(key==='Enter'){
   event.preventDefault();
   if(!event.repeat)reset();
   return;
  }
  if(!['ArrowLeft','ArrowRight','Home','End'].includes(key))return;
  event.preventDefault();
  const step=event.shiftKey?80:24;
  const target=key==='Home'?300:key==='End'?maximum():measured()+(key==='ArrowLeft'?step:-step);
  persist(resize(target));
 });
 dock.addEventListener('click',()=>{
  cancel();
  setWide(!panel.classList.contains('preview-wide'));
 });
 if(win.ResizeObserver)new win.ResizeObserver(describe).observe(panel);
 win.addEventListener('resize',describe);
 return {cancel};
}
