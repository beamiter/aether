import {createFilePreview,sameFileReference,selectedReferenceAtCell,selectedReferenceAtHistoryCell,selectedReferenceAtCompletedText} from './file-preview.js';
import {needsHorizontalScroll, nextSourceMatch, parseSourcePosition, sourceDocument, sourceMatchStatus} from './file-preview-source.js';
import {terminalCellAt} from './viewport.js';
import {bindFilterInput} from './filter-input.js';
import {createHeldKeys} from './shortcut-settings.js';
import {installPreviewResize} from './file-preview-resize.js';
import {installPreviewOutline} from './file-preview-outline.js';
import {renderMarkdownPreview} from './file-preview-markdown.js';
import {detectLanguage, extractOutline, formatByteSize, isMarkdownPath, renderHighlightedSource, tokenizeSource} from './file-preview-syntax.js';

const RASTER_ZOOM_STEPS = [25, 50, 75, 100, 125, 150, 200, 400];
const FONT_STORAGE_KEY = 'aether.previewFontSize';
const DEFAULT_FONT_SIZE = 12.5;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 20;

function readStoredFontSize() {
 try {
  const raw = globalThis.localStorage?.getItem(FONT_STORAGE_KEY);
  const value = Number(raw);
  return Number.isFinite(value) && value >= MIN_FONT_SIZE && value <= MAX_FONT_SIZE ? value : DEFAULT_FONT_SIZE;
 } catch {
  return DEFAULT_FONT_SIZE;
 }
}

function saveStoredFontSize(size) {
 try {
  globalThis.localStorage?.setItem(FONT_STORAGE_KEY, String(size));
 } catch {}
}

function revealDelta(start, end, portStart, portSize) {
 // Round outward so WebKit's fractional coordinates do not clip the match.
 if(end-start>portSize||start<portStart)return Math.floor(start-portStart);
 return Math.max(0,Math.ceil(end-portStart-portSize));
}

// Directory selection grants a local snapshot. Terminal output only suggests what to preview.
export function installFilePreviewPanel(document,{getFrame=()=>null,getEpoch=()=>null,getSession=()=>'pty-demo',
 getOwner=()=>getEpoch()===null?null:JSON.stringify([getSession(),getEpoch()]),isLocalTerminal=()=>true,openInVim=null,copyText=null,restoreTerminalFocus=()=>false,historySurfaces=[],inactiveSurface=null}={}){
 let paths=[],origin=null,completedOrigin=null,selectionError=false,location=null,snapshot=null,opening=false;
 let pressed=null,released=null,observedIntent=null;
 let escapeFocus=null;
 let historyStack=[],historyIndex=-1,navigation=null;
 let currentItem=null,currentLang=detectLanguage(''),selectedLine=null,wrapEnabled=true,rasterZoom='fit';
 let preferWrap=true;
 let cachedTokens=null,activeGutterBtn=null,gutterButtons=null;
 let previewFontSize=readStoredFontSize();
 const picker=document.querySelector('#preview-folder'),choices=document.querySelector('#preview-files'),panel=document.querySelector('#file-preview'),title=document.querySelector('#preview-title'),body=document.querySelector('#preview-source'),notice=document.querySelector('#preview-notice');
 if(typeof globalThis.__TAURI__?.core?.invoke==='function')picker.accept='application/x-aether-folder-snapshot';
 const filenameEl=document.querySelector('#preview-filename');
 const metaEl=document.querySelector('#preview-meta');
 const inlineErrorEl=document.querySelector('#preview-inline-error');
 const quickSwitch=document.querySelector('#preview-quick-switch');
 const backBtn=document.querySelector('#preview-back');
 const forwardBtn=document.querySelector('#preview-forward');
 const fontDecBtn=document.querySelector('#preview-font-dec');
 const fontIncBtn=document.querySelector('#preview-font-inc');
 const bodyScroll=document.querySelector('#preview-body-scroll');
 const codeFrame=document.querySelector('#preview-code-frame');
 const gutterEl=document.querySelector('#preview-gutter');
 const highlightEl=document.querySelector('#preview-source-highlight');
 const wrapToggle=document.querySelector('#preview-wrap-toggle');
 const copyPathBtn=document.querySelector('#preview-copy-path');
 const copyTextBtn=document.querySelector('#preview-copy-text');
 const copyLineBtn=document.querySelector('#preview-copy-line');
 const gotoInput=document.querySelector('#preview-goto-line');
 const gotoBtn=document.querySelector('#preview-goto-btn');
 const terminalCanvas=document.querySelector('canvas');
 const histories=new Map(historySurfaces.map(({canvas,hit})=>[canvas,hit]));
 const raster=document.querySelector('#preview-raster');
 const rasterTools=document.querySelector('#preview-raster-tools');
 const rasterViewport=document.querySelector('#preview-raster-viewport');
 const rasterOriginal=document.querySelector('#preview-raster-original');
 const rasterZoomSelect=document.querySelector('#preview-raster-zoom');
 const rasterZoomOut=document.querySelector('#preview-raster-zoom-out');
 const rasterZoomIn=document.querySelector('#preview-raster-zoom-in');
 const rasterFitPct=document.querySelector('#preview-raster-fit-pct');
 const rasterChecker=document.querySelector('#preview-raster-checker');

 const resize=installPreviewResize(document,panel,event=>sourceKeys.hold(event));
 function applyPreviewFontSize(){
  if(panel.style?.setProperty){
   panel.style.setProperty('--preview-font-size', `${previewFontSize}px`);
  }
  if(fontDecBtn) fontDecBtn.disabled = previewFontSize <= MIN_FONT_SIZE;
  if(fontIncBtn) fontIncBtn.disabled = previewFontSize >= MAX_FONT_SIZE;
 }
 applyPreviewFontSize();
 fontDecBtn?.addEventListener?.('click',()=>{
  previewFontSize = Math.max(MIN_FONT_SIZE, Math.round((previewFontSize - 1) * 10) / 10);
  saveStoredFontSize(previewFontSize);
  changeSourceLayout(applyPreviewFontSize);
 });
 fontIncBtn?.addEventListener?.('click',()=>{
  previewFontSize = Math.min(MAX_FONT_SIZE, Math.round((previewFontSize + 1) * 10) / 10);
  saveStoredFontSize(previewFontSize);
  changeSourceLayout(applyPreviewFontSize);
 });

 function setInlineError(message){
  if(!inlineErrorEl) return;
  const text = String(message || '').trim();
  inlineErrorEl.textContent = text;
  inlineErrorEl.hidden = !text;
 }

 function activeScroller(){
  return bodyScroll?.clientHeight ? bodyScroll : panel;
 }

 // Navigate relative to the requested entry, even if its bytes are still
 // pending. Only a successful read changes the committed history.
 function historyCursor(){
  if(!navigation)return historyIndex;
  if(navigation.index!=null)return navigation.index;
  return historyStack[historyIndex]?.path===navigation.path?historyIndex:historyIndex+1;
 }
 function updateHistoryButtons(){
  const index=historyCursor();
  const back=index>0&&confirmation.hidden;
  const branching=navigation&&navigation.index==null&&index!==historyIndex;
  const forward=!branching&&index>=0&&index<historyStack.length-1&&confirmation.hidden;
  // Disabling the focused button would drop keyboard input onto the page.
  if(!panel.hidden&&(!back&&document.activeElement===backBtn||!forward&&document.activeElement===forwardBtn)){
   (currentItem?.bitmap?rasterViewport:formatted?markdownToggle:body).focus({preventScroll:true});
  }
  if(backBtn)backBtn.disabled=!back;
  if(forwardBtn)forwardBtn.disabled=!forward;
 }
 function visibleCaret(top,height){
  const rect=body.getBoundingClientRect();
  const left=Math.max(rect.left,codeFrame.getBoundingClientRect().left);
  const caret=document.caretRangeFromPoint?.(left+16,Math.max(rect.top,top)+Math.min(16,height/2));
  if(!caret||!body.contains(caret.startContainer))return null;
  // A collapsed caret can have zero height or sit at the previous wrap.
  const {startContainer:node,startOffset:at}=caret;
  if(node.nodeType===3&&at<node.length){
   const start=at&&node.substringData(at-1,2).codePointAt(0)>0xffff?at-1:at;
   if(start!==at)caret.setStart(node,start);
   caret.setEnd(node,start+(node.substringData(start,2).codePointAt(0)>0xffff?2:1));
  }
  return caret;
 }
 // Zoom and wrap leave the source nodes in place. Measure one visible
 // character only for these actions, without scanning text on scroll.
 function changeSourceLayout(change){
  releaseOnScroll();
  if(!source||formatted||currentReveal||!document.caretRangeFromPoint)return change();
  const scroller=activeScroller();
  if((!scroller.scrollTop&&!codeFrame?.scrollLeft)||!codeFrame?.clientWidth)return change();
  const selection=document.defaultView?.getSelection?.();
  if(selection&&!selection.isCollapsed&&(body.contains(selection.anchorNode)||body.contains(selection.focusNode)))return change();
  const caret=visibleCaret(scroller.getBoundingClientRect().top,scroller.clientHeight);
  if(!caret)return change();
  const before=caret.getBoundingClientRect();
  change();
  if(!before.height)return;
  const after=caret.getBoundingClientRect();
  if(!after.height)return;
  scroller.scrollTop+=Math.round(after.top-before.top);
  if(!wrapEnabled){
   const left=codeFrame.getBoundingClientRect().left+codeFrame.clientLeft;
   if(before.left>=left&&before.left<left+codeFrame.clientWidth&&
      (codeFrame.scrollLeft||after.right+previewFontSize>left+codeFrame.clientWidth)){
    codeFrame.scrollLeft+=Math.round(after.left-before.left);
   }
  }
 }
 // A drawer resize, font change or wrap toggle in a different file can
 // move the same text by many screens. Save a text offset, never DOM nodes.
 function readingPoint(scroller){
  if(!source||formatted||!document.createRange||!codeFrame?.clientWidth||!scroller.clientHeight)return;
  if(!currentReveal&&!scroller.scrollTop&&!codeFrame.scrollLeft)return;
  const top=scroller.getBoundingClientRect().top;
  const layout={width:codeFrame.clientWidth,height:scroller.clientHeight,font:previewFontSize,wrap:wrapEnabled};
  const left=codeFrame.getBoundingClientRect().left+(codeFrame.clientLeft||0);
  const point=(offset,rect)=>{
   const dx=rect.left-left;
   return {...layout,offset,dy:rect.top-top,dx:Number.isFinite(dx)?dx:null};
  };
  if(currentReveal&&currentReveal.top===scroller.scrollTop&&currentReveal.left===codeFrame.scrollLeft){
   const mark=point(currentReveal.start,currentReveal.mark.getBoundingClientRect());
   const visibleColumn=mark.dx!==null&&mark.dx>=0&&mark.dx<layout.width;
   if(mark.dy>=0&&mark.dy<layout.height&&(!codeFrame.scrollLeft||visibleColumn))return mark;
  }
  // After a manual scroll the old mark no longer represents the reader's
  // position. Hit-test just inside the text padding, even without a gutter.
  if(!scroller.scrollTop&&!codeFrame.scrollLeft)return;
  const caret=visibleCaret(top,layout.height);
  if(!caret)return;
  const prefix=document.createRange();
  prefix.selectNodeContents(body);
  prefix.setEnd(caret.startContainer,caret.startOffset);
  return point(prefix.toString().length,caret.getBoundingClientRect());
 }
 function restoreReadingPoint(point,scroller,previousLeft){
  if(!point||!source||formatted||!body.firstChild||point.offset>=source.text.length)return;
  const {width,height,font,wrap,offset,dy,dx}=point;
  if(width===codeFrame.clientWidth&&height===scroller.clientHeight&&font===previewFontSize&&wrap===wrapEnabled)return;
  // Called while the fresh source still consists of a single text node.
  const range=document.createRange();
  const start=offset&&source.text.codePointAt(offset-1)>0xffff?offset-1:offset;
  range.setStart(body.firstChild,start);
  range.setEnd(body.firstChild,start+(source.text.codePointAt(start)>0xffff?2:1));
  const rect=range.getBoundingClientRect();
  if(!rect.height)return;
  // Keep the same character in sight even if the other file was resized.
  function place(start,size,extent,delta){
   const pos=Math.round(start-delta);
   return pos+revealDelta(start,start+size,pos,extent);
  }
  const y=rect.top-scroller.getBoundingClientRect().top;
  const top=scroller.scrollTop+place(y,rect.height,scroller.clientHeight,dy);
  let left=wrapEnabled?0:previousLeft;
  if(!wrapEnabled&&dx!==null&&source.text[start]!=='\n'){
   const x=rect.left-codeFrame.getBoundingClientRect().left-(codeFrame.clientLeft||0);
   if(previousLeft||x+rect.width>codeFrame.clientWidth){
    // Hit-testing very long lines can yield a glyph outside the frame.
    // Preserve that signed offset instead of snapping to the wrong glyph.
    left=codeFrame.scrollLeft+(dx<0||dx>=width?Math.round(x-dx):place(x,rect.width,codeFrame.clientWidth,dx));
   }
  }
  return {top,left};
 }
 function rememberPosition(){
  const entry=historyStack[historyIndex];
  if(!entry||entry.path!==currentItem?.path||(!snapshot&&!currentItem.bitmap))return;
  const scroller=activeScroller();
  entry.top=scroller.scrollTop;
  entry.point=readingPoint(scroller);
  entry.left=codeFrame?.scrollLeft;
  entry.formatted=formatted;
  entry.sourceTop=sourceScroll;
  if(currentItem.bitmap)entry.image={zoom:rasterZoom,x:rasterViewport.scrollLeft,y:rasterViewport.scrollTop};
  // Reset a scrolled view while its geometry is still current. Writing
  // zero on every new document would force layout of both file menus.
  if(entry.top)scroller.scrollTop=0;
  if(entry.left)codeFrame.scrollLeft=0;
 }
 function pushHistory(path){
  const index=navigation?.index;
  navigation=null;
  if(!paths.includes(path))return;
  if(index!=null&&historyStack[index]?.path===path){
   historyIndex=index;
   return historyStack[index];
  }
  if(historyStack[historyIndex]?.path===path)return;
  historyStack.length=historyIndex+1;
  historyStack.push({path});
  if(historyStack.length>40)historyStack.shift();
  historyIndex=historyStack.length-1;
 }
 function restorePosition(entry){
  if(entry?.formatted&&markdown){
   setMarkdownFormat(true);
   sourceScroll=entry.sourceTop;
  }
  if(entry?.image&&currentItem.bitmap){
   rasterZoom=entry.image.zoom;syncRasterDisplay();
   rasterViewport.scrollLeft=entry.image.x;rasterViewport.scrollTop=entry.image.y;
  }
  if(entry?.top||entry?.point||entry?.left){
   const scroller=activeScroller();
   const {top,left}=restoreReadingPoint(entry.point,scroller,entry.left)??entry;
   if(top)scroller.scrollTop=top;
   if(left&&codeFrame)codeFrame.scrollLeft=left;
  }
 }

 function clearHistory(){
  historyStack = [];
  historyIndex = -1;
  navigation=null;
  updateHistoryButtons();
 }

 function updateRasterFitReadout(){
  if(!rasterFitPct) return;
  if(rasterZoom !== 'fit' || !currentItem?.width || !currentItem?.height){
   rasterFitPct.hidden = true;
   rasterFitPct.textContent = '';
   return;
  }
  const rect = raster.getBoundingClientRect?.();
  if(rect?.width && currentItem.width > 0){
   const pct = Math.max(1, Math.round((rect.width / currentItem.width) * 100));
   rasterFitPct.textContent = `Fit ${pct}%`;
   rasterFitPct.hidden = false;
  } else {
   rasterFitPct.hidden = true;
  }
 }

 function syncRasterDisplay(){
  const isOriginal = rasterZoom === '100';
  rasterOriginal.checked = isOriginal;
  const checker = rasterChecker ? rasterChecker.checked : true;
  rasterViewport.setAttribute?.('data-checker', String(checker));
  rasterViewport.className = rasterZoom !== 'fit' ? 'original-size' : '';
  if(raster.style){
   if(rasterZoom === 'fit'){
    raster.style.width = '';
    raster.style.height = '';
    raster.style.imageRendering = '';
   } else {
    const pct = Number(rasterZoom) || 100;
    const scale = pct / 100;
    if(currentItem?.width && currentItem?.height){
     raster.style.width = `${Math.max(1, Math.round(currentItem.width * scale))}px`;
     raster.style.height = `${Math.max(1, Math.round(currentItem.height * scale))}px`;
    }
    raster.style.imageRendering = pct >= 200 ? 'pixelated' : '';
   }
  }
  if(rasterZoomSelect) rasterZoomSelect.value = rasterZoom;
  updateRasterFitReadout();
 }

 function stepRasterZoom(zoomIn){
  if(rasterViewport.hidden) return;
  if(zoomIn){
   const current = rasterZoom === 'fit' ? 75 : (Number(rasterZoom) || 100);
   const higher = RASTER_ZOOM_STEPS.find(step => step > current) ?? 400;
   rasterZoom = String(higher);
  } else {
   const current = rasterZoom === 'fit' ? 100 : (Number(rasterZoom) || 100);
   const lower = [...RASTER_ZOOM_STEPS].reverse().find(step => step < current);
   rasterZoom = lower ? String(lower) : 'fit';
  }
  syncRasterDisplay();
 }

 function sizeRaster(original){
  rasterZoom = original ? '100' : 'fit';
  syncRasterDisplay();
  // Dismissing a preview also runs before open_shell. Setting scroll offsets
  // forces WebKit to lay out the entire workbench even on an unused viewport.
  if(!rasterViewport.hidden) rasterViewport.scrollLeft = rasterViewport.scrollTop = 0;
 }

 rasterOriginal.addEventListener('change',()=>{
  if(!rasterViewport.hidden) sizeRaster(rasterOriginal.checked);
 });
 rasterZoomSelect?.addEventListener?.('change',()=>{
  if(rasterViewport.hidden) return;
  rasterZoom = rasterZoomSelect.value || 'fit';
  syncRasterDisplay();
 });
 rasterZoomOut?.addEventListener?.('click',()=>stepRasterZoom(false));
 rasterZoomIn?.addEventListener?.('click',()=>stepRasterZoom(true));
 rasterChecker?.addEventListener?.('change',()=>{
  if(!rasterViewport.hidden) syncRasterDisplay();
 });
 rasterViewport?.addEventListener?.('dblclick',()=>{
  if(rasterViewport.hidden) return;
  sizeRaster(rasterZoom === 'fit');
 });
 rasterViewport?.addEventListener?.('wheel',event=>{
  if(rasterViewport.hidden || !event.ctrlKey) return;
  event.preventDefault();
  stepRasterZoom(event.deltaY < 0);
 },{passive:false});
 if(rasterViewport?.addEventListener && document.defaultView){
  rasterViewport.addEventListener('pointerdown',event=>{
   if(rasterViewport.hidden || event.button !== 0 || rasterZoom === 'fit') return;
   const startX = event.clientX, startY = event.clientY;
   const startLeft = rasterViewport.scrollLeft, startTop = rasterViewport.scrollTop;
   rasterViewport.classList?.add('dragging');
   const move = e => {
    rasterViewport.scrollLeft = startLeft - (e.clientX - startX);
    rasterViewport.scrollTop = startTop - (e.clientY - startY);
   };
   const up = () => {
    rasterViewport.classList?.remove('dragging');
    document.defaultView.removeEventListener('pointermove', move);
    document.defaultView.removeEventListener('pointerup', up);
    document.defaultView.removeEventListener('pointercancel', up);
   };
   document.defaultView.addEventListener('pointermove', move);
   document.defaultView.addEventListener('pointerup', up);
   document.defaultView.addEventListener('pointercancel', up);
  });
 }

 const confirmation=document.querySelector('#preview-confirmation'),confirm=document.querySelector('#preview-confirm-local'),showButton=document.querySelector('#preview-show');
 const edit=document.querySelector('#preview-vim9');
 const header = document.querySelector('#file-preview .preview-header');
 const tools = document.querySelector('#preview-source-tools');
 const query = document.querySelector('#preview-source-query');
 const matchCase = document.querySelector('#preview-source-case');
 const wholeWord = document.querySelector('#preview-source-word');
 const previous = document.querySelector('#preview-source-prev');
 const next = document.querySelector('#preview-source-next');
 const findStatus = document.querySelector('#preview-source-find-status');
 const markdownToggle = document.querySelector('#preview-markdown-toggle');
 const markdownView = document.querySelector('#preview-markdown');
 let markdown = false, formatted = false, sourceScroll = 0;

 // Rebuild on document, display mode or query changes. Navigation only
 // changes which fragments of the existing underlay are active.
 let activateHighlight = null;
 function updateSyntaxUnderlay(){
  activateHighlight = null;
  if(!highlightEl || !body.classList) return;
  if(!source || formatted){
   highlightEl.replaceChildren();
   body.classList.remove('syntax-underlay');
   return;
  }
  const hasRich = currentLang.id !== 'plain' || hits.length > 0;
  if(!hasRich){
   highlightEl.replaceChildren();
   body.classList.remove('syntax-underlay');
   return;
  }
  activateHighlight = renderHighlightedSource(document, highlightEl, source.text, currentLang, hits, activeMatch, cachedTokens);
  body.classList.add('syntax-underlay');
 }

 function syncActiveGutterLine(){
  if(!gutterButtons) return;
  if(activeGutterBtn){
   activeGutterBtn.classList?.remove('active');
   activeGutterBtn = null;
  }
  if(selectedLine !== null && selectedLine >= 1 && selectedLine <= gutterButtons.length){
   activeGutterBtn = gutterButtons[selectedLine - 1];
   activeGutterBtn?.classList?.add('active');
  }
 }

 function updateGutter(forceRebuild = false){
  if(!gutterEl?.replaceChildren || !body.classList) return;
  if(!source || formatted){
   gutterEl.replaceChildren();
   gutterEl.hidden = true;
   gutterButtons = null;
   activeGutterBtn = null;
   return;
  }
  const total = source.lineCount;
  // Keep gutter snappy for very large files; disable gutter only when wrapped lines mismatch line height.
  if(wrapEnabled || total > 6000){
   gutterEl.replaceChildren();
   gutterEl.hidden = true;
   gutterButtons = null;
   activeGutterBtn = null;
   return;
  }
  if(!forceRebuild && gutterButtons && gutterButtons.length === total){
   gutterEl.hidden = false;
   syncActiveGutterLine();
   return;
  }
  const nodes = [];
  for(let line = 1; line <= total; line++){
   const btn = document.createElement('button');
   btn.type = 'button';
   // The pointer gutter is aria-hidden. Ctrl+G is its keyboard equivalent.
   btn.tabIndex = -1;
   btn.className = line === selectedLine ? 'preview-gutter-line active' : 'preview-gutter-line';
   btn.textContent = String(line);
   btn.dataset.line = String(line);
   nodes.push(btn);
  }
  gutterButtons = nodes;
  activeGutterBtn = (selectedLine !== null && selectedLine >= 1 && selectedLine <= nodes.length) ? nodes[selectedLine - 1] : null;
  gutterEl.hidden = false;
  gutterEl.replaceChildren(...nodes);
 }

 const outline=installPreviewOutline(document,{
  getLine:()=>formatted?null:selectedLine,
  composing,hold:event=>sourceKeys.hold(event),
  jump(line){
   if(formatted){
    const heading=markdownView.querySelector(`[data-line="${line}"]`);
    if(heading){
     markdownView.focus({preventScroll:true});
     heading.scrollIntoView({block:'start'});
     return;
    }
    setMarkdownFormat(false);
   }
   body.focus({preventScroll:true});
   selectLine(line);
  },
 });

 function updateCopyControls(){
  const hasItem = !!currentItem;
  const hasSource = !!source;
  if(copyPathBtn) copyPathBtn.hidden = !hasItem;
  if(copyTextBtn){
   copyTextBtn.hidden = !hasSource;
   copyTextBtn.disabled = !source?.text;
  }
  if(fontDecBtn) fontDecBtn.hidden = !hasSource;
  if(fontIncBtn) fontIncBtn.hidden = !hasSource;
  if(copyLineBtn){
   // Markdown headings can move independently of the stored source line.
   copyLineBtn.hidden = !hasSource || formatted;
   copyLineBtn.disabled = formatted || !source?.line(selectedLine);
  }
  if(wrapToggle) wrapToggle.hidden = !hasSource || formatted;
 }

 // Leave button labels (and their widths) stable while showing a receipt.
 const copyStatus=document.querySelector('#preview-copy-status');
 let copyRequest=null,copyTimer=null;
 function clearCopyFeedback(){
  clearTimeout(copyTimer);
  copyRequest?.button.classList?.remove('copied');
  copyRequest=null;
  if(copyStatus)copyStatus.textContent='';
 }
 async function copyPreview(text,button,message){
  if(!text||copyRequest?.pending)return;
  clearCopyFeedback();
  const request=copyRequest={button,pending:true};
  let failed=false;
  try{
   if(copyText)await copyText(text);
   else await globalThis.navigator.clipboard.writeText(text);
  }catch{failed=true;}
  if(copyRequest!==request)return;
  request.pending=false;
  if(!failed)button.classList?.add('copied');
  if(copyStatus)copyStatus.textContent=failed?'Could not copy to the clipboard.':message;
  copyTimer=setTimeout(clearCopyFeedback,failed?5000:1600);
 }

 copyPathBtn?.addEventListener?.('click',()=>copyPreview(currentItem?.path,copyPathBtn,'Path copied.'));
 copyTextBtn?.addEventListener?.('click',()=>copyPreview(source?.text,copyTextBtn,'Text copied.'));
 copyLineBtn?.addEventListener?.('click',()=>{
  if(!formatted&&selectedLine!==null)return copyPreview(source?.line(selectedLine),copyLineBtn,'Line '+selectedLine+' copied.');
 });

 function updateWrap(){
  const longLine=!!source&&needsHorizontalScroll(source.text);
  wrapEnabled = preferWrap && !longLine;
  codeFrame?.classList?.toggle('wrap-on', wrapEnabled);
  if(wrapToggle){
   wrapToggle.disabled=longLine;
   wrapToggle.title=longLine?'Wrapping is disabled for very long lines. Scroll horizontally to read them.':'Wrap long lines';
   wrapToggle.setAttribute?.('aria-pressed', String(wrapEnabled));
  }
 }
 wrapToggle?.addEventListener?.('click',()=>{
  if(wrapToggle.disabled)return;
  changeSourceLayout(()=>{
   preferWrap = !preferWrap;
   updateWrap();
   updateGutter();
  });
 });

 function updateMeta(item, admitted){
  if(!filenameEl && !metaEl) return;
  if(!item){
   if(filenameEl) filenameEl.textContent = '';
   if(metaEl?.replaceChildren) metaEl.replaceChildren();
   return;
  }
  const parts = String(item.path || '').split('/');
  const base = parts[parts.length - 1] || item.path || '';
  if(filenameEl) filenameEl.textContent = base;
  if(title) title.title = item.path || '';
  if(!metaEl?.replaceChildren || !body.classList) return;
  const badges = [];
  const addBadge = (text, accent = false) => {
   const span = document.createElement('span');
   span.className = accent ? 'preview-badge preview-badge-accent' : 'preview-badge';
   span.textContent = text;
   badges.push(span);
  };
  if(item.bitmap){
   const ext = base.includes('.') ? base.split('.').pop().toUpperCase() : 'IMAGE';
   addBadge(ext, true);
   addBadge(`${item.width} × ${item.height} px`);
   const mp = (item.width * item.height) / 1_000_000;
   if(mp >= 0.1) addBadge(`${mp.toFixed(mp >= 1 ? 1 : 2)} MP`);
   if(admitted?.bytes?.byteLength) addBadge(formatByteSize(admitted.bytes.byteLength));
  } else if(source){
   addBadge(currentLang.label, true);
   if(admitted?.bytes?.byteLength !== undefined) addBadge(formatByteSize(admitted.bytes.byteLength));
   addBadge(`${source.lineCount} ${source.lineCount === 1 ? 'line' : 'lines'}`);
   if(wrapToggle?.disabled) addBadge('Long lines · wrap off');
  }
  metaEl.replaceChildren(...badges);
 }

 function setMarkdownFormat(enabled) {
  if (!source || !markdown || !markdownView || formatted === enabled) return;
  formatted = enabled;
  const scroller = activeScroller();
  if (formatted) {
   sourceScroll = scroller.scrollTop;
   renderMarkdownPreview(document, markdownView, source.text);
  } else markdownView.replaceChildren();
  markdownToggle.setAttribute('aria-pressed', String(formatted));
  markdownView.hidden = !formatted;
  tools.hidden = body.hidden = formatted;
  if(codeFrame) codeFrame.hidden = formatted;
  updateGutter();
  updateSyntaxUnderlay();
  updateCopyControls();
  scroller.scrollTop = formatted ? 0 : sourceScroll;
 }
 markdownToggle?.addEventListener('click', () => {
  setMarkdownFormat(!formatted);
  // Some WebKit configurations do not focus buttons on pointer activation.
  // Keep sidebar keyboard shortcuts available after changing the mode.
  if (markdown && !panel.hidden) markdownToggle.focus({preventScroll:true});
 });
 let source = null, hits = [], activeMatch = -1, truncated = false;
 let anchor = null, findOptions = null, anchorAtPreedit;
 const findInput = query && bindFilterInput(query, findResults, () => {
  anchorAtPreedit = anchor;
  if (source) previous.disabled = next.disabled = true;
 });
 const gotoComposition = gotoInput && bindFilterInput(gotoInput, () => {});
 const sourceKeys = createHeldKeys();
 function composing(event) {
  if (event.isComposing || event.keyCode === 229 || event.key === 'Process') return true;
  const field = event.target ?? document.activeElement;
  return field === gotoInput ? gotoComposition?.composing : field === query && findInput?.composing;
 }

 // A new width, font or wrap setting can move a match by thousands of
 // rows. Follow an explicit jump until the reader scrolls away.
 let currentReveal = null;
 function releaseOnScroll() {
  if (!currentReveal || !source || formatted || panel.hidden) return;
  const {top, left, maxTop, maxLeft} = currentReveal;
  const scroller = activeScroller();
  // Reflow can clamp the offset against an intermediate viewport size
  // before the new header height settles. Compare stable scroll ranges.
  if ((scroller.scrollTop !== top && scroller.scrollHeight - scroller.clientHeight === maxTop) ||
      (codeFrame.scrollLeft !== left && codeFrame.scrollWidth - codeFrame.clientWidth === maxLeft)) {
   currentReveal = null;
  }
 }
 function revealMark() {
  if (!currentReveal || !source || formatted || panel.hidden) return;
  const {mark, revealColumns} = currentReveal;
  const scroller = activeScroller();
  const bounds = mark.getBoundingClientRect?.();
  if (!bounds) return;
  if (scroller.clientHeight) {
   const top = scroller.getBoundingClientRect().top + (scroller.clientTop || 0);
   const offset = revealDelta(bounds.top, bounds.bottom, top, scroller.clientHeight);
   if(offset)scroller.scrollTop += offset;
  }
  // The code frame clips columns independently of the sidebar's row scroll.
  if (!wrapEnabled && codeFrame?.clientWidth) {
   const left = codeFrame.getBoundingClientRect().left + (codeFrame.clientLeft || 0);
   if (revealColumns) {
    const offset = revealDelta(bounds.left, bounds.right, left, codeFrame.clientWidth);
    if (offset) codeFrame.scrollLeft += offset;
   } else if (bounds.right <= left || bounds.left >= left + codeFrame.clientWidth) {
    // Preserve readable columns, but don't leave a short line entirely offscreen.
    codeFrame.scrollLeft = 0;
   }
  }
  currentReveal.top = scroller.scrollTop;
  currentReveal.left = codeFrame?.scrollLeft;
  currentReveal.maxTop = scroller.scrollHeight - scroller.clientHeight;
  currentReveal.maxLeft = codeFrame && codeFrame.scrollWidth - codeFrame.clientWidth;
 }
 function revealFocusedField() {
  const field = document.activeElement;
  if (!field || (field !== query && field !== gotoInput) || !source || formatted || panel.hidden ||
      document.hidden || document.hasFocus?.() === false || !header?.clientHeight || header.scrollHeight <= header.clientHeight) return;
  // Compact windows scroll the header separately. Move only that port,
  // including room for the focus ring, never the source or an ancestor.
  const bounds = field.getBoundingClientRect();
  const top = header.getBoundingClientRect().top + (header.clientTop || 0);
  const delta = revealDelta(bounds.top - 3, bounds.bottom + 3, top, header.clientHeight);
  if (delta) header.scrollTop += delta;
 }
 if (document.defaultView?.ResizeObserver && bodyScroll && codeFrame) {
  // Detect a manual return to the beginning before a larger window can
  // make that offset indistinguishable from a document that fits.
  bodyScroll.addEventListener('scroll', releaseOnScroll);
  codeFrame.addEventListener('scroll', releaseOnScroll);
  const observer = new document.defaultView.ResizeObserver(() => {
   releaseOnScroll();
   revealMark();
   revealFocusedField();
  });
  observer.observe(bodyScroll);
  observer.observe(codeFrame);
  observer.observe(body);
  if (header) observer.observe(header);
  if (tools) observer.observe(tools);
 }
 function markRange(start, end, revealColumns = false, kind = 'line') {
  // A single result wraps to itself. Reveal it again without replacing
  // the entire text layer or disturbing a selection inside it.
  if (currentReveal?.start === start && currentReveal.end === end && currentReveal.kind === kind) {
   revealMark();
   return;
  }
  const mark = document.createElement('mark');
  if (mark.dataset) mark.dataset.kind = kind;
  mark.textContent = source.text.slice(start, end);
  body.replaceChildren(source.text.slice(0, start), mark, source.text.slice(end));
  activateHighlight?.(activeMatch);
  currentReveal = {mark, start, end, kind, revealColumns};
  revealMark();
 }

 // Keep the last explicit jump separate from transient search hits. Clearing
 // Find restores the jump without changing the editor handoff location.
 function showAnchor(updateInput = true) {
  activeMatch = -1;
  selectedLine = anchor?.line ?? null;
  if (gotoInput && updateInput) gotoInput.value = anchor?.label ?? '';
  updateGutter();
  updateCopyControls();
  if (anchor) {
   const {range, column, status} = anchor;
   if (findStatus) findStatus.textContent = status;
   markRange(range.start, range.end, column !== null, column === null ? 'line' : 'column');
  }
 }

 function selectLine(line, column = null, referenced = false) {
  if (!source) return;
  const range = column === null ? source.lineRange(line) : source.columnRange(line, column);
  if (!range) {
   if (!findStatus) return;
   if (referenced) findStatus.textContent = 'Referenced line is outside this snapshot.';
   else if (column !== null && source.lineRange(line)) findStatus.textContent = `No column ${column} on line ${line}.`;
   else findStatus.textContent = `Choose line 1–${source.lineCount}.`;
   return;
  }
  const label = column === null ? String(line) : `${line}:${column}`;
  const status = referenced ? `Referenced line ${line}` : column === null
    ? `Line ${line} of ${source.lineCount}` : `Line ${line}, column ${column}`;
  anchor = {line, column, range, label, status};
  showAnchor();
 }

 function jumpFromInput() {
  if (!source || !gotoInput || gotoComposition.composing) return;
  const position = parseSourcePosition(gotoInput.value);
  if (!position) {
   if (findStatus) findStatus.textContent = 'Use line or line:column.';
   return;
  }
  selectLine(position.line, position.column);
 }

 gotoBtn?.addEventListener?.('click', jumpFromInput);
 gotoInput?.addEventListener?.('keydown', event => {
  if (event.key !== 'Enter' || event.defaultPrevented || composing(event) || event.altKey || event.ctrlKey || event.metaKey) return;
  event.preventDefault();
  if (event.repeat) return;
  sourceKeys.hold(event);
  jumpFromInput();
 });
 gutterEl?.addEventListener?.('click', event => {
  const line = Number(event.target?.dataset?.line);
  if (Number.isSafeInteger(line)) {
   selectLine(line);
   body.focus({preventScroll:true});
  }
 });
 // Clicking a line inside source text (without dragging a selection) selects it so Copy line works directly.
 body?.addEventListener?.('click', () => {
  if (!source || formatted) return;
  const sel = document.defaultView?.getSelection?.();
  if (!sel || !sel.isCollapsed || !sel.anchorNode || !body.contains?.(sel.anchorNode)) return;
  try {
   const range = document.createRange?.();
   if (!range) return;
   range.selectNodeContents(body);
   range.setEnd(sel.anchorNode, sel.anchorOffset);
   const line = source.lineAt(range.toString().length);
   if (line !== null && (line !== selectedLine || activeMatch !== -1 || anchor?.column != null)) selectLine(line);
  } catch {}
 });

 function findResults() {
  if (!source || !query || findInput.composing) return;
  // An empty GTK compositionend can settle after the reader has typed
  // a position or made a jump. Index the query without undoing either.
  const newerJump = anchor && anchorAtPreedit !== undefined && anchor !== anchorAtPreedit;
  anchorAtPreedit = undefined;
  const editingPosition = document.activeElement === gotoInput;
  const value = query.value, sensitive = !!matchCase.checked, word = !!wholeWord?.checked;
  // A canceled composition or duplicate input must preserve the active
  // occurrence and the existing syntax nodes.
  if (!findOptions || findOptions.value !== value || findOptions.sensitive !== sensitive || findOptions.word !== word) {
   findOptions = {value, sensitive, word};
   const hadHits = hits.length > 0;
   ({hits, truncated} = source.find(value, sensitive, word));
   if (activeMatch !== -1 && value) {
    // Retire the old hit without moving the reader back to the explicit
    // jump. Clearing Find will restore that jump.
    selectedLine = null;
    if (gotoInput && !editingPosition) gotoInput.value = '';
    syncActiveGutterLine();
    updateCopyControls();
   }
   activeMatch = -1;
   // Further edits to a missing query need neither a new copy of the
   // unmarked source nor a rebuild of thousands of syntax spans.
   if (hadHits || hits.length) updateSyntaxUnderlay();
   if (!newerJump) {
    if (currentReveal || body.firstElementChild) body.textContent = source.text;
    currentReveal = null;
    findStatus.textContent = value ? sourceMatchStatus(hits, activeMatch, truncated) : '';
    if (!value) showAnchor(!editingPosition);
   }
  }
  previous.disabled = next.disabled = hits.length === 0;
 }
 function revealMatch(backwards) {
  if (findInput?.composing) return;
  const offset = anchor?.column != null ? anchor.range.start : null;
  activeMatch = nextSourceMatch(hits, activeMatch, anchor?.line ?? null, backwards, offset);
  if (activeMatch < 0) return;
  const {start, end, line} = hits[activeMatch];
  selectedLine = line;
  if (gotoInput) gotoInput.value = String(line);
  // Batch the gutter and toolbar updates before measuring the mark.
  updateGutter();
  updateCopyControls();
  findStatus.textContent = sourceMatchStatus(hits, activeMatch, truncated);
  markRange(start, end, true, 'match');
 }
 matchCase?.addEventListener('change', findResults);
 wholeWord?.addEventListener?.('change', findResults);
 previous?.addEventListener('click', () => revealMatch(true));
 next?.addEventListener('click', () => revealMatch(false));
 query?.addEventListener('keydown', event => {
  if (composing(event) || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  if (event.key === 'Escape' && !event.shiftKey && query.value) {
   event.preventDefault();
   event.stopPropagation();
   if (event.repeat) return;
   sourceKeys.hold(event);
   query.value = '';
   findResults();
   body.focus({preventScroll:true});
   return;
  }
  if (event.key !== 'Enter' || !hits.length) return;
  event.preventDefault();
  if (event.repeat) return;
  sourceKeys.hold(event);
  revealMatch(event.shiftKey);
 });

 function editControl(){
  edit.hidden=!snapshot||!openInVim||(origin!==null&&!isLocalTerminal());
  edit.disabled=edit.hidden||opening;
 }
 confirmation.hidden=true;
 const preview=createFilePreview({render(item,admitted=null,error=null){
  clearCopyFeedback();
  if(!item)resize.cancel();
  rememberPosition();
  // A failed switch inside the drawer still needs a visible error and
  // working navigation, even when the separate Tools panel is collapsed.
  if(error&&navigation?.inline){
   navigation.failed=true;
   item={path:navigation.path,text:''};
  }
  if(item)selectPath(item.path);
  else navigation=null;
  snapshot=admitted;currentItem=item;editControl();
  setInlineError('');
  const active=document.activeElement;
  const moveFocus=(!confirmation.hidden&&active===confirm)||(!item&&active&&panel.contains?.(active));
  confirmation.hidden=true;
  sizeRaster(false);
  rasterTools.hidden=rasterViewport.hidden=true;
  raster.width=1;raster.height=1;raster.hidden=true;
  panel.classList?.toggle('has-raster', !!item?.bitmap);
  if(item?.bitmap){raster.width=item.width;raster.height=item.height;const context=raster.getContext('2d');if(!context)throw Error('Image canvas unavailable.');context.drawImage(item.bitmap,0,0);rasterTools.hidden=rasterViewport.hidden=raster.hidden=false;updateRasterFitReadout();}
  panel.hidden=!item;title.title=title.textContent=item?item.path:'';
  const loading = !!item && !item.bitmap && !admitted && !error;
  panel.setAttribute?.('aria-busy', String(loading));
  source = admitted ? sourceDocument(item.text) : null;
  updateWrap();
  currentLang = detectLanguage(item?.path || '');
  cachedTokens = source && currentLang.id !== 'plain' ? tokenizeSource(source.text, currentLang) : null;
  outline.reset(source ? extractOutline(source.text, currentLang) : []);
  selectedLine = null;
  if(gotoInput) gotoInput.value = '';
  if (formatted) markdownView.replaceChildren();
  markdown = !!source && isMarkdownPath(item.path);
  formatted = body.hidden = false;
  if (codeFrame) codeFrame.hidden = !!item?.bitmap;
  if (markdownView) markdownView.hidden = true;
  if (markdownToggle) {
   markdownToggle.hidden = !markdown;
   markdownToggle.setAttribute?.('aria-pressed', 'false');
  }
  anchor = findOptions = null;
  anchorAtPreedit = undefined;
  findInput?.reset();
  gotoComposition?.reset();
  currentReveal = null;
  const referenceLine = source && origin !== null && origin === getOwner() && item.path === location?.path ? location.line : null;
  body.textContent = source?.text ?? (item?.bitmap ? 'Local image preview' : item?.text ?? '');
  if (tools && query && matchCase && previous && next && findStatus) {
   tools.hidden = !source;
   query.value = '';
   previous.disabled = next.disabled = true;
   findStatus.textContent = '';
   hits = [];
   activeMatch = -1;
  }
  const displayed=!!admitted||!!item?.bitmap;
  const visit=displayed?pushHistory(item.path):null;
  updateMeta(item, admitted);
  updateGutter(true);
  updateSyntaxUnderlay();
  updateCopyControls();
  if(displayed)restorePosition(visit);
  if(moveFocus)(item?body:showButton).focus({preventScroll:true});
  else if(active===body&&(item?.bitmap||formatted)){
   (formatted?markdownToggle:rasterViewport).focus({preventScroll:true});
  }else if(loading&&active===showButton&&document.elementFromPoint){
   const rect=showButton.getBoundingClientRect();
   const cover=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
   if(panel.contains(cover))body.focus({preventScroll:true});
  }
  updateHistoryButtons();
  if (referenceLine != null) selectLine(referenceLine, null, true);
 },onError(message){selectionError=true;notice.textContent=message;setInlineError(message);}});
 const single=document.querySelector('#preview-single');
 function populate(selected){
  pressed=released=observedIntent=null;
  origin=completedOrigin=null;location=null;clearHistory();
  function option(path){
   const row=document.createElement('option');row.value=path;row.textContent=path;return row;
  }
  choices.replaceChildren(...selected.map(option));
  if(quickSwitch?.replaceChildren){
   quickSwitch.hidden = selected.length < 2;
   quickSwitch.replaceChildren(...(quickSwitch.hidden?[]:selected.map(option)));
  }
  choices.disabled=!selected.length;showButton.disabled=!selected.length;
 }
 function selectPath(path){
  if(choices.value!==path)choices.value=path;
  if(quickSwitch&&!quickSwitch.hidden&&quickSwitch.value!==path)quickSwitch.value=path;
 }
 function read(path,index=null,inline=false){
  const owner=origin,completed=completedOrigin;
  const validate=()=>{
   if(owner!==null&&(owner!==getOwner()||location?.path!==path||completed&&!completed.current())){
    throw Error(completed?'Command output changed. Select a local file explicitly again.':'Terminal session changed. Select a local file explicitly again.');
   }
  };
  if(navigation?.path===path&&navigation.index===index&&!navigation.failed)return;
  observedIntent=null;
  navigation={path,index,inline};
  notice.textContent='';
  return preview.show(path,{latest:true,validate});
 }
 function switchTo(path,index=null){
  if(panel.hidden||!paths.includes(path)||(!confirmation.hidden&&path===location?.path))return;
  origin=completedOrigin=null;location=null;
  return read(path,index,true);
 }
 function traverse(step){
  const index=historyCursor()+step;
  if(!confirmation.hidden||!historyStack[index])return;
  return switchTo(historyStack[index].path,index);
 }
 quickSwitch?.addEventListener?.('change',()=>switchTo(quickSwitch.value));
 backBtn?.addEventListener?.('click',()=>{if(!backBtn.disabled)return traverse(-1);});
 forwardBtn?.addEventListener?.('click',()=>{if(!forwardBtn.disabled)return traverse(1);});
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
 choices.addEventListener('change',()=>{
  observedIntent=null;origin=completedOrigin=null;location=null;
  preview.dismiss();selectPath(choices.value);notice.textContent='';
 });
 showButton.addEventListener('click',()=>{if(!showButton.disabled)return read(choices.value);});
 confirm.addEventListener('click',()=>{if(!confirmation.hidden)return read(choices.value);});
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
   if(valid()){
    if(opened)preview.dismiss();
    notice.textContent=opened?'Opened the verified local file in Vim9.':'File selection cancelled.';
   }
  }catch(error){if(valid())notice.textContent=String(error?.message??error);}
  finally{opening=false;editControl();}
 });
 panel.addEventListener('keydown',event=>{
  if(panel.hidden||!panel.contains(document.activeElement))return;
  // A search field can prevent the first IME Escape itself. Its repeats
  // still belong to the preedit even after the candidate window closes.
  if(composing(event)){
   sourceKeys.holdComposition(event);
   return;
  }
  if(event.defaultPrevented||event.altKey||event.metaKey||event.getModifierState?.('AltGraph'))return;
  if(event.key==='F3'&&!event.ctrlKey&&source&&hits.length){
   event.preventDefault();event.stopPropagation();
   if(formatted){
    // Hiding a focused Markdown heading destination would send the
    // next F3 or Escape to the workbench outside this preview.
    const reading=document.activeElement===markdownView;
    setMarkdownFormat(false);
    if(reading)body.focus({preventScroll:true});
   }
   revealMatch(event.shiftKey);
   return;
  }
  if(!rasterViewport.hidden && !event.ctrlKey && document.activeElement !== query && document.activeElement !== gotoInput){
   if(event.key==='+' || event.key==='='){
    event.preventDefault();event.stopPropagation();stepRasterZoom(true);return;
   }
   if(event.key==='-'){
    event.preventDefault();event.stopPropagation();stepRasterZoom(false);return;
   }
   if(event.key==='0'){
    event.preventDefault();event.stopPropagation();sizeRaster(false);return;
   }
  }
  if(event.shiftKey)return;
  if(event.ctrlKey&&source&&(formatted||!tools?.hidden)){
   const key=event.key?.toLowerCase();
   const field=key==='f'?query:key==='g'?gotoInput:null;
   if(field){
    event.preventDefault();event.stopPropagation();
    if(event.repeat)return;
    sourceKeys.hold(event);
    if(formatted)setMarkdownFormat(false);
    // The header scrolls independently. Keep the source at its current
    // row while bringing the field into view in very short windows.
    if(activeScroller()===panel)panel.scrollTop=0;
    field.focus({preventScroll:true});field.select?.();
    revealFocusedField();
    return;
   }
  }
  if(event.key!=='Escape'||event.ctrlKey)return;
  event.preventDefault();event.stopPropagation();
  if(event.repeat)return;
  closeFromPanel(true);
  if(event.isTrusted&&origin!==null&&origin===getOwner()){
   escapeFocus={owner:origin,target:document.activeElement,source:completedOrigin};
  }
 });
 let ctrlHeld=false,hoveredSurface=null,hoveredCoords=null;
 function clearHoverHint(surface){
  if(!surface)return;
  surface.classList?.remove('preview-ctrl-link');
  if(surface.dataset?.previewCtrlTitle!==undefined){
   const previous=surface.dataset.previewCtrlTitle;
   delete surface.dataset.previewCtrlTitle;
   if(previous)surface.setAttribute?.('title',previous);
   else surface.removeAttribute?.('title');
  }
 }
 function syncHoverHint(){
  document.documentElement?.classList?.toggle('preview-ctrl-held',ctrlHeld);
  if(!hoveredSurface)return;
  const reference=ctrlHeld&&hoveredCoords?hoverReferenceAt(hoveredSurface,hoveredCoords.x,hoveredCoords.y):null;
  if(reference){
   hoveredSurface.classList?.add('preview-ctrl-link');
   if(hoveredSurface.dataset&&hoveredSurface.dataset.previewCtrlTitle===undefined){
    hoveredSurface.dataset.previewCtrlTitle=hoveredSurface.getAttribute?.('title')??'';
   }
   hoveredSurface.setAttribute?.('title',`Ctrl+Click to preview ${reference.path}`);
  }else clearHoverHint(hoveredSurface);
 }
 function setCtrlHeld(next){
  const active=Boolean(next);
  if(ctrlHeld===active)return;
  ctrlHeld=active;
  syncHoverHint();
 }
 // Keep Escape repeats off the PTY, then return focus on the physical release.
 // A different interaction or terminal attachment cancels the pending return.
 const cancelEscapeFocus=()=>{escapeFocus=null;};
 document.addEventListener?.('keydown',event=>{
  if(event.key==='Control'||event.ctrlKey)setCtrlHeld(true);
  observedIntent=null;
  if(sourceKeys.blocks(event)){
   event.preventDefault();event.stopPropagation();
   return;
  }
  if(!escapeFocus)return;
  if(event.isTrusted&&event.key==='Escape'&&event.repeat){
   event.preventDefault();event.stopPropagation();
  }else cancelEscapeFocus();
 },true);
 document.addEventListener?.('keyup',event=>{
  sourceKeys.release(event);
  if(event.key==='Control'||!event.ctrlKey)setCtrlHeld(Boolean(event.ctrlKey));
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
  setCtrlHeld(false);
 }
 document.defaultView?.addEventListener('blur',()=>{sourceKeys.clear();cancelObservedPointer();cancelEscapeFocus();});
 document.addEventListener?.('visibilitychange',()=>{if(document.hidden)cancelObservedPointer();});
 document.querySelector('#preview-clear').addEventListener('click',()=>{
  pressed=released=observedIntent=null;
  clearHoverHint(hoveredSurface);
  preview.clear();paths=[];picker.value='';single.value='';populate(paths);
  notice.textContent='Local file access cleared.';
 });
 function terminalPoint(event){
  const epoch=getEpoch(),owner=getOwner();
  if(inactiveSurface&&event.currentTarget===inactiveSurface.canvas){
   if(!event.ctrlKey||!isLocalTerminal()||owner===null||epoch===null)return null;
   const point=inactiveSurface.hit(event);
   return point&&{...point,inactive:true};
  }
  if(histories.has(event.currentTarget)){
   if(!event.ctrlKey||!isLocalTerminal()||owner===null||epoch===null)return null;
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
 function ctrlPoint(event){
  if(!event.isTrusted||!previewButton(event)||!event.ctrlKey||!paths.length||!isLocalTerminal())return null;
  const point=terminalPoint(event);
  if(point?.history)return point;
  if(point?.frame.screen!=='primary')return null;
  const cells=point.frame.rows[point.row];
  const lead=point.col-(cells[point.col].width===0?1:0);
  return cells[lead].hyperlink_id===undefined?point:null;
 }
 function hoverReferenceAt(surface,clientX,clientY){
  if(!paths.length||!isLocalTerminal())return null;
  const target=terminalPoint({currentTarget:surface,ctrlKey:true,clientX,clientY});
  if(!target)return null;
  if(!target.history){
   if(target.frame.screen!=='primary')return null;
   const cells=target.frame.rows[target.row];
   const lead=target.col-(cells[pointCol(target)].width===0?1:0);
   if(cells[lead].hyperlink_id!==undefined)return null;
  }
  const matcher=target.history?selectedReferenceAtHistoryCell:selectedReferenceAtCell;
  const reference=matcher(target.frame,target.row,target.col,preview.authorizedPaths());
  return reference&&paths.includes(reference.path)?reference:null;
 }
 function pointCol(target){return target.col;}
 function samePoint(before,after){
  if(!before||!after||before.owner!==after.owner||before.row!==after.row||before.col!==after.col||
     before.inactive!==after.inactive||before.history!==after.history||before.target!==after.target||before.layout!==after.layout)return false;
  if(before.frame===after.frame)return true;
  // Live updates outside the clicked token can arrive during a press.
  if(before.inactive||before.history||before.frame.layout!==after.frame.layout)return false;
  const selected=preview.authorizedPaths();
  const resolve=point=>selectedReferenceAtCell(point.frame,point.row,point.col,selected);
  return sameFileReference(resolve(before),resolve(after));
 }
 function moved(point,event){
  return Math.abs(point.x-event.clientX)>3||Math.abs(point.y-event.clientY)>3;
 }
 function offer(reference,owner,completed=null){
  const path=reference?.path;
  if(!path||!paths.includes(path))return false;
  preview.dismiss();origin=owner;completedOrigin=completed;location=reference;selectPath(path);
  // Output cannot assert local/remote identity. Require an explicit local
  // confirmation before reading a same-named selected file.
  panel.hidden=false;title.title=title.textContent=path;if(filenameEl)filenameEl.textContent=path.split('/').pop()||path;body.textContent='';
  notice.textContent='Terminal reference selected. Verify it refers to this local folder, not a remote host. Use Preview selected file to confirm the local file; no bytes have been read.';
  confirmation.hidden=false;confirm.focus();updateHistoryButtons();
  return true;
 }
 // Require Ctrl+Click across terminal, history, and inactive panes so plain
 // clicks never accidentally open the preview sidebar.
 const surfaces=[terminalCanvas,...histories.keys()];
 if(inactiveSurface)surfaces.push(inactiveSurface.canvas);
 for(const surface of surfaces){
  surface.addEventListener('pointerdown',event=>{
   pressed=released=null;
   if(event.defaultPrevented||!event.isPrimary||event.pointerType!=='mouse')return;
   const point=ctrlPoint(event);
   if(point)pressed={...point,pointerId:event.pointerId,x:event.clientX,y:event.clientY};
  },true);
  surface.addEventListener('pointerup',event=>{
   const start=pressed;
   pressed=released=null;
   if(event.pointerId===start?.pointerId&&samePoint(start,ctrlPoint(event))&&
      (!start.inactive||!event.defaultPrevented&&!moved(start,event)))released=start;
  },true);
  surface.addEventListener('pointercancel',()=>{pressed=released=null;});
  surface.addEventListener('pointermove',event=>{
   if(pressed?.inactive&&event.pointerId===pressed.pointerId&&moved(pressed,event))pressed=null;
   hoveredSurface=surface;
   hoveredCoords={x:event.clientX,y:event.clientY};
   ctrlHeld=Boolean(event.ctrlKey);
   syncHoverHint();
  },true);
  surface.addEventListener('pointerleave',()=>{
   if(pressed?.inactive)pressed=null;
   if(hoveredSurface===surface){
    clearHoverHint(surface);
    hoveredSurface=null;
    hoveredCoords=null;
   }
  });
  surface.addEventListener('click',event=>{
   const release=released;
   pressed=released=null;
   if(event.defaultPrevented)return;
   const target=ctrlPoint(event);
   if(!samePoint(release,target))return;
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
 return {...preview,terminalReferenceAt({clientX,clientY}){
  return hoverReferenceAt(terminalCanvas,clientX,clientY);
 },offerObservedReference(intent,frame){
  if(observedIntent!==intent)return false;
  observedIntent=null;
  const owner=getOwner(),original=intent.frame;
  if(!owner||document.hidden||document.hasFocus?.()===false||!isLocalTerminal()||intent.paths!==paths||
     !frame||frame.session!==getSession()||frame.epoch!==getEpoch()||frame.session!==original.session||frame.epoch!==original.epoch||
     String(frame.revision)!==String(original.revision)||String(frame.layout)!==String(original.layout)||frame.screen!=='primary')return false;
  const current=selectedReferenceAtCell(frame,intent.row,intent.col,preview.authorizedPaths());
  return sameFileReference(intent.reference,current)&&offer(current,owner);
 },offerCompletedReference(text,at,source){
  const owner=getOwner();
  if(owner===null||getEpoch()===null||!paths.length||!isLocalTerminal()||!source.current())return false;
  return offer(selectedReferenceAtCompletedText(text,at,preview.authorizedPaths()),owner,source);
 }};
}
