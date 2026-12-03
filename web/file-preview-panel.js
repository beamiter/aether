import {createFilePreview,selectedReferenceAtCell,selectedReferenceAtHistoryCell,selectedReferenceAtCompletedText} from './file-preview.js';
import {nextSourceMatch, sourceDocument, sourceMatchStatus} from './file-preview-source.js';
import {terminalCellAt} from './viewport.js';
import {renderMarkdownPreview} from './file-preview-markdown.js';
// Directory selection grants a local snapshot. Terminal output only suggests what to preview.
export function installFilePreviewPanel(document,{getFrame=()=>null,getEpoch=()=>null,getSession=()=>'pty-demo',
 getOwner=()=>getEpoch()===null?null:JSON.stringify([getSession(),getEpoch()]),isLocalTerminal=()=>true,openInVim=null,restoreTerminalFocus=()=>false,historySurfaces=[],inactiveSurface=null}={}){
 let paths=[],origin=null,completedOrigin=null,selectionError=false,location=null,snapshot=null,opening=false;
 let pressed=null,released=null,observedIntent=null;
 let escapeFocus=null;
 const picker=document.querySelector('#preview-folder'),choices=document.querySelector('#preview-files'),panel=document.querySelector('#file-preview'),title=document.querySelector('#preview-title'),body=document.querySelector('#preview-source'),notice=document.querySelector('#preview-notice');
 if(typeof globalThis.__TAURI__?.core?.invoke==='function')picker.accept='application/x-aether-folder-snapshot';
 const terminalCanvas=document.querySelector('canvas');
 const histories=new Map(historySurfaces.map(({canvas,hit})=>[canvas,hit]));
 const raster=document.querySelector('#preview-raster');
 const rasterTools=document.querySelector('#preview-raster-tools');
 const rasterViewport=document.querySelector('#preview-raster-viewport');
 const rasterOriginal=document.querySelector('#preview-raster-original');
 function sizeRaster(original){
  rasterOriginal.checked=original;
  rasterViewport.className=original?'original-size':'';
  rasterViewport.scrollLeft=rasterViewport.scrollTop=0;
 }
 rasterOriginal.addEventListener('change',()=>{
  if(!rasterViewport.hidden)sizeRaster(rasterOriginal.checked);
 });
 const confirmation=document.querySelector('#preview-confirmation'),confirm=document.querySelector('#preview-confirm-local'),showButton=document.querySelector('#preview-show');
 const edit=document.querySelector('#preview-vim9');
 const tools = document.querySelector('#preview-source-tools');
 const query = document.querySelector('#preview-source-query');
 const matchCase = document.querySelector('#preview-source-case');
 const previous = document.querySelector('#preview-source-prev');
 const next = document.querySelector('#preview-source-next');
 const findStatus = document.querySelector('#preview-source-find-status');
 const markdownToggle = document.querySelector('#preview-markdown-toggle');
 const markdownView = document.querySelector('#preview-markdown');
 let markdown = false, formatted = false, sourceScroll = 0;
 function setMarkdownFormat(enabled) {
  if (!source || !markdown || !markdownView || formatted === enabled) return;
  formatted = enabled;
  if (formatted) {
   sourceScroll = panel.scrollTop;
   renderMarkdownPreview(document, markdownView, source.text);
  } else markdownView.replaceChildren();
  markdownToggle.setAttribute('aria-pressed', String(formatted));
  markdownView.hidden = !formatted;
  tools.hidden = body.hidden = formatted;
  panel.scrollTop = formatted ? 0 : sourceScroll;
 }
 markdownToggle?.addEventListener('click', () => {
  setMarkdownFormat(!formatted);
  // Some WebKit configurations do not focus buttons on pointer activation.
  // Keep sidebar keyboard shortcuts available after changing the mode.
  if (markdown && !panel.hidden) markdownToggle.focus({preventScroll:true});
 });
 let source = null, hits = [], activeMatch = -1, truncated = false, referenceLine = null;

 function markRange(start, end) {
  const mark = document.createElement('mark');
  mark.textContent = source.text.slice(start, end);
  body.replaceChildren(source.text.slice(0, start), mark, source.text.slice(end));
  const bounds = mark.getBoundingClientRect?.();
  if (!bounds || !panel.clientHeight) return;
  const top = panel.getBoundingClientRect().top + panel.clientTop;
  const bottom = top + panel.clientHeight;
  // WebKit's nearest reveal can leave a fractional pixel clipped. Adjust
  // only this sidebar, rounding outward so the whole match fits when possible.
  if (bounds.height > panel.clientHeight || bounds.top < top) {
   panel.scrollTop += Math.floor(bounds.top - top);
  } else if (bounds.bottom > bottom) {
   panel.scrollTop += Math.ceil(bounds.bottom - bottom);
  }
 }
 function showReferenceLine() {
  const range = source?.lineRange(referenceLine);
  if (range) markRange(range.start, range.end);
  if (referenceLine !== null && findStatus) {
   findStatus.textContent = range ? `Referenced line ${referenceLine}` : 'Referenced line is outside this snapshot.';
  }
 }

 function findResults() {
  if (!source || !query) return;
  ({hits, truncated} = source.find(query.value, matchCase.checked));
  activeMatch = -1;
  previous.disabled = next.disabled = hits.length === 0;
  findStatus.textContent = query.value ? sourceMatchStatus(hits, activeMatch, truncated) : '';
  body.textContent = source.text;
  if (!query.value) showReferenceLine();
 }
 function revealMatch(backwards) {
  activeMatch = nextSourceMatch(hits, activeMatch, referenceLine, backwards);
  if (activeMatch < 0) return;
  const {start, end} = hits[activeMatch];
  markRange(start, end);
  findStatus.textContent = sourceMatchStatus(hits, activeMatch, truncated);
 }
 query?.addEventListener('input', findResults);
 matchCase?.addEventListener('change', findResults);
 previous?.addEventListener('click', () => revealMatch(true));
 next?.addEventListener('click', () => revealMatch(false));
 query?.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || !hits.length) return;
  event.preventDefault();
  revealMatch(event.shiftKey);
 });

 function editControl(){
  edit.hidden=!snapshot||!openInVim||(origin!==null&&!isLocalTerminal());
  edit.disabled=edit.hidden||opening;
 }
 confirmation.hidden=true;
 const preview=createFilePreview({render(item,admitted=null){
  snapshot=admitted;editControl();
  const active=document.activeElement;
  const moveFocus=(!confirmation.hidden&&active===confirm)||(!item&&
   (active===body||active===rasterOriginal||active===rasterViewport||active===markdownToggle));
  confirmation.hidden=true;
  sizeRaster(false);
  rasterTools.hidden=rasterViewport.hidden=true;
  raster.width=1;raster.height=1;raster.hidden=true;
  if(item?.bitmap){raster.width=item.width;raster.height=item.height;const context=raster.getContext('2d');if(!context)throw Error('Image canvas unavailable.');context.drawImage(item.bitmap,0,0);rasterTools.hidden=rasterViewport.hidden=raster.hidden=false;}
  panel.hidden=!item;title.textContent=item?item.path:'';
  const loading = !!item && !item.bitmap && !admitted;
  panel.setAttribute?.('aria-busy', String(loading));
  source = admitted ? sourceDocument(item.text) : null;
  if (formatted) markdownView.replaceChildren();
  markdown = !!source && /\.(?:md|markdown)$/i.test(item.path);
  formatted = body.hidden = false;
  if (markdownView) markdownView.hidden = true;
  if (markdownToggle) {
   markdownToggle.hidden = !markdown;
   markdownToggle.setAttribute?.('aria-pressed', 'false');
  }
  referenceLine = source && origin !== null && origin === getOwner() && item.path === location?.path ? location.line : null;
  body.textContent = source?.text ?? (item?.bitmap ? 'Local image preview' : item?.text ?? '');
  if (tools && query && matchCase && previous && next && findStatus) {
   tools.hidden = !source;
   query.value = '';
   previous.disabled = next.disabled = true;
   findStatus.textContent = '';
   hits = [];
   activeMatch = -1;
  }
  if(moveFocus)(item?body:showButton).focus({preventScroll:true});
  if (source) showReferenceLine();
 },onError(message){selectionError=true;notice.textContent=message;}});
 const single=document.querySelector('#preview-single');
 function populate(selected){
  pressed=released=observedIntent=null;
  origin=completedOrigin=null;location=null;choices.replaceChildren();
  for(const path of selected){const option=document.createElement('option');option.value=path;option.textContent=path;choices.append(option);}
  choices.disabled=!selected.length;showButton.disabled=!selected.length;
 }
 picker.addEventListener('change',()=>{
  selectionError=false;single.value='';paths=preview.select(picker.files);populate(paths);
  if(!selectionError)notice.textContent=paths.length?`${paths.length} local preview files available. Contents are a selected snapshot, not live disk or remote session data.`:'No supported local source or PNG/JPEG files selected.';
 });
 single.addEventListener('change',()=>{
  selectionError=false;picker.value='';paths=[];
  // Do not guess a project-relative path from a basename. Single-file mode
  // is manual-only and cannot be selected by untrusted terminal references.
  const selected=single.files?.length===1?preview.selectFile(single.files[0]):(preview.clear(),[]);
  populate(selected);
  if(!selectionError)notice.textContent=selected.length?'One explicit local file selected. Use Preview selected file. Terminal matching requires a bounded folder snapshot.':'No single file selected.';
 });
 choices.addEventListener('change',()=>{observedIntent=null;origin=completedOrigin=null;location=null;preview.dismiss();});
 async function show(){
  if(origin!==null&&(origin!==getOwner()||completedOrigin&&!completedOrigin.current())){
   preview.dismiss();
   notice.textContent=completedOrigin?'Command output changed. Select a local file explicitly again.':'Terminal session changed. Select a local file explicitly again.';
   return;
  }
  observedIntent=null;notice.textContent='';await preview.show(choices.value);
 }
 showButton.addEventListener('click',show);
 confirm.addEventListener('click',()=>{if(!confirmation.hidden)return show();});
 function returnToSource(referenceSource){
  return referenceSource?referenceSource.current()&&referenceSource.focus():restoreTerminalFocus();
 }
 function closeFromPanel(fromEscape=false){
  if(panel.hidden)return;
  preview.dismiss();notice.textContent='Preview closed. No terminal input sent.';
  // Escape stays away from the terminal so held-key repeat cannot send PTY
  // input. Explicit Close may restore only the same terminal session.
  if(!fromEscape&&origin!==null&&origin===getOwner()&&returnToSource(completedOrigin))return;
  showButton.focus({preventScroll:true});
 }
 document.querySelector('#preview-close').addEventListener('click',()=>closeFromPanel());
 edit.addEventListener('click',async()=>{
  const source=snapshot, owner=origin, position=location, completed=completedOrigin;
  const valid=()=>source===snapshot&&(owner===null||(owner===getOwner()&&isLocalTerminal()&&(!completed||completed.current())));
  if(!source||!openInVim||opening||!valid())return;
  opening=true;
  // Disabling a focused button drops browser focus before the native chooser opens.
  if(document.activeElement===edit){
   const focusTarget=formatted?markdownToggle:body;
   focusTarget.focus({preventScroll:true});
  }
  editControl();
  try{
   const digest=await globalThis.crypto.subtle.digest('SHA-256',source.bytes);
   if(!valid())return;
   const sha256=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,'0')).join('');
   const reference={source:'local_snapshot',directory:source.directory,path:source.path,version:{bytes:source.bytes.byteLength,sha256}};
   const opened=await openInVim(reference,position?.line??null,position?.column??null);
   if(valid())notice.textContent=opened?'Opened the verified local file in Vim9.':'File selection cancelled.';
  }catch(error){if(valid())notice.textContent=String(error?.message??error);}
  finally{opening=false;editControl();}
 });
 panel.addEventListener('keydown',event=>{
  if(panel.hidden||!panel.contains(document.activeElement)||event.defaultPrevented||event.isComposing||event.keyCode===229||event.altKey||event.shiftKey||event.metaKey||event.getModifierState?.('AltGraph'))return;
  if(event.ctrlKey&&event.key?.toLowerCase()==='f'&&source&&query&&(formatted||!tools?.hidden)){
   event.preventDefault();event.stopPropagation();
   if(!event.repeat){
    if(formatted)setMarkdownFormat(false);
    panel.scrollTop=0;
    query.focus({preventScroll:true});query.select();
   }
   return;
  }
  if(event.key!=='Escape'||event.ctrlKey)return;
  event.preventDefault();event.stopPropagation();closeFromPanel(true);
  if(event.isTrusted&&origin!==null&&origin===getOwner()){
   escapeFocus={owner:origin,target:document.activeElement,source:completedOrigin};
  }
 });
 // Keep Escape repeats off the PTY, then return focus on the physical release.
 // A different interaction or terminal attachment cancels the pending return.
 const cancelEscapeFocus=()=>{escapeFocus=null;};
 document.addEventListener?.('keydown',event=>{
  observedIntent=null;
  if(!escapeFocus)return;
  if(event.isTrusted&&event.key==='Escape'&&event.repeat){
   event.preventDefault();event.stopPropagation();
  }else cancelEscapeFocus();
 },true);
 document.addEventListener?.('keyup',event=>{
  if(!escapeFocus||!event.isTrusted||event.key!=='Escape')return;
  const {owner,target,source}=escapeFocus;
  cancelEscapeFocus();
  if(event.defaultPrevented||document.activeElement!==target||getOwner()!==owner)return;
  event.stopPropagation();
  returnToSource(source);
 },true);
 document.addEventListener?.('pointerdown',()=>{observedIntent=null;cancelEscapeFocus();},true);
 document.addEventListener?.('focusin',event=>{
  if(escapeFocus&&event.target!==escapeFocus.target)cancelEscapeFocus();
 },true);
 function cancelObservedPointer(){
  observedIntent=null;
  if(pressed?.inactive)pressed=null;
  if(released?.inactive)released=null;
 }
 document.defaultView?.addEventListener('blur',()=>{cancelObservedPointer();cancelEscapeFocus();});
 document.addEventListener?.('visibilitychange',()=>{if(document.hidden)cancelObservedPointer();});
 document.querySelector('#preview-clear').addEventListener('click',()=>{
  pressed=released=observedIntent=null;
  preview.clear();paths=[];origin=completedOrigin=null;picker.value='';single.value='';choices.replaceChildren();choices.disabled=true;showButton.disabled=true;notice.textContent='Local file access cleared.';
 });
 function terminalPoint(event){
  const epoch=getEpoch(),owner=getOwner();
  if(inactiveSurface&&event.currentTarget===inactiveSurface.canvas){
   if(event.ctrlKey||!isLocalTerminal()||owner===null||epoch===null)return null;
   const point=inactiveSurface.hit(event);
   return point&&{...point,inactive:true};
  }
  if(histories.has(event.currentTarget)){
   if(event.ctrlKey||!isLocalTerminal()||owner===null||epoch===null)return null;
   const point=histories.get(event.currentTarget)(event);
   return point?.frame?.epoch===epoch&&point.frame.session===getSession()?{...point,owner,history:true}:null;
  }
  const frame=getFrame();
  if(owner===null||epoch===null||!frame||frame.epoch!==epoch||frame.session!==getSession())return null;
  const point=terminalCellAt(frame,terminalCanvas,event.clientX,event.clientY);
  return point&&{frame,owner,...point};
 }
 function previewButton(event){
  return event.button===0&&!event.altKey&&!event.shiftKey&&!event.metaKey&&!event.getModifierState?.('AltGraph');
 }
 function localPoint(event){
  if(!event.isTrusted||!previewButton(event)||event.ctrlKey||!paths.length||!isLocalTerminal())return null;
  const point=terminalPoint(event);
  if(point?.history)return point;
  if(point?.frame.screen!=='primary')return null;
  const cells=point.frame.rows[point.row];
  const lead=point.col-(cells[point.col].width===0?1:0);
  return cells[lead].hyperlink_id===undefined?point:null;
 }
 function samePoint(before,after){
  return before&&after&&before.owner===after.owner&&before.frame===after.frame&&before.row===after.row&&before.col===after.col&&
   before.inactive===after.inactive&&before.target===after.target&&before.layout===after.layout;
 }
 function moved(point,event){
  return Math.abs(point.x-event.clientX)>3||Math.abs(point.y-event.clientY)>3;
 }
 function offer(reference,owner,completed=null){
  const path=reference?.path;
  if(!path||!paths.includes(path))return false;
  preview.dismiss();origin=owner;completedOrigin=completed;location=reference;choices.value=path;
  // Output cannot assert local/remote identity. Require an explicit local
  // confirmation before reading a same-named selected file.
  panel.hidden=false;title.textContent=path;body.textContent='';
  notice.textContent='Terminal reference selected. Verify it refers to this local folder, not a remote host. Use Preview selected file to confirm the local file; no bytes have been read.';
  confirmation.hidden=false;confirm.focus();
  return true;
 }
 // Record the painted cell before selection capture can freeze the screen.
 // The existing click capture handlers suppress drags and PTY mouse reports.
 const surfaces=[terminalCanvas,...histories.keys()];
 if(inactiveSurface)surfaces.push(inactiveSurface.canvas);
 for(const surface of surfaces){
  surface.addEventListener('pointerdown',event=>{
   pressed=released=null;
   if(event.defaultPrevented||!event.isPrimary||event.pointerType!=='mouse')return;
   const point=localPoint(event);
   if(point)pressed={...point,pointerId:event.pointerId,x:event.clientX,y:event.clientY};
  },true);
  surface.addEventListener('pointerup',event=>{
   const start=pressed;
   pressed=released=null;
   if(event.pointerId===start?.pointerId&&samePoint(start,localPoint(event))&&
      (!start.inactive||!event.defaultPrevented&&!moved(start,event)))released=start;
  },true);
  surface.addEventListener('pointercancel',()=>{pressed=released=null;});
  if(surface===inactiveSurface?.canvas){
   surface.addEventListener('pointermove',event=>{
    if(pressed?.inactive&&event.pointerId===pressed.pointerId&&moved(pressed,event))pressed=null;
   },true);
   surface.addEventListener('pointerleave',()=>{if(pressed?.inactive)pressed=null;});
  }
  surface.addEventListener('click',event=>{
   const release=released;
   pressed=released=null;
   if(!previewButton(event)||event.defaultPrevented||!paths.length)return;
   const target=event.ctrlKey?terminalPoint(event):localPoint(event);
   if(!target||(!event.ctrlKey&&!samePoint(release,target)))return;
   // Include unsupported names when detecting ambiguity, but never offer
   // them as preview candidates. Single-file mode has no terminal authority.
   const matcher=target.history?selectedReferenceAtHistoryCell:selectedReferenceAtCell;
   const reference=matcher(target.frame,target.row,target.col,preview.authorizedPaths());
   if(target.inactive){
    if(event.detail!==1||moved(release,event)||!paths.includes(reference?.path))return;
    observedIntent={...target,paths,reference};
    event.preventDefault();inactiveSurface.activate(observedIntent);
   }else if(offer(reference,target.owner))event.preventDefault();
  });
 }
 return {...preview,offerObservedReference(intent,frame){
  if(observedIntent!==intent)return false;
  observedIntent=null;
  const owner=getOwner(),original=intent.frame;
  if(!owner||document.hidden||document.hasFocus?.()===false||!isLocalTerminal()||intent.paths!==paths||
     !frame||frame.session!==getSession()||frame.epoch!==getEpoch()||frame.session!==original.session||frame.epoch!==original.epoch||
     String(frame.revision)!==String(original.revision)||String(frame.layout)!==String(original.layout)||frame.screen!=='primary')return false;
  return offer(intent.reference,owner);
 },offerCompletedReference(text,at,source){
  const owner=getOwner();
  if(owner===null||getEpoch()===null||!paths.length||!isLocalTerminal()||!source.current())return false;
  return offer(selectedReferenceAtCompletedText(text,at,preview.authorizedPaths()),owner,source);
 }};
}

