import {createFilePreview,selectedReferenceAtCell,selectedReferenceAtHistoryCell,selectedReferenceAtCompletedText} from './file-preview.js';
import {nextSourceMatch, sourceDocument, sourceMatchStatus} from './file-preview-source.js';
import {terminalCellAt} from './viewport.js';
import {renderMarkdownPreview} from './file-preview-markdown.js';
import {detectLanguage, extractOutline, formatByteSize, isMarkdownPath, renderHighlightedSource, tokenizeSource} from './file-preview-syntax.js';

const RASTER_ZOOM_STEPS = [25, 50, 75, 100, 125, 150, 200, 400];
const WIDTH_STORAGE_KEY = 'aether.previewPanelWidth';
const FONT_STORAGE_KEY = 'aether.previewFontSize';
const DEFAULT_FONT_SIZE = 12.5;
const MIN_FONT_SIZE = 10;
const MAX_FONT_SIZE = 20;
const MAX_WRAPPED_LINE = 32768;

// Even plain text can stall WebKit when it reflows a very long marked line.
function needsHorizontalScroll(text) {
 for(let start=0; start+MAX_WRAPPED_LINE<text.length;){
  const end=text.indexOf('\n',start);
  if(end<0||end-start>MAX_WRAPPED_LINE)return true;
  start=end+1;
 }
 return false;
}

function readStoredWidth() {
 try {
  const raw = globalThis.localStorage?.getItem(WIDTH_STORAGE_KEY);
  const value = Number(raw);
  return Number.isFinite(value) && value >= 300 && value <= 1200 ? value : null;
 } catch {
  return null;
 }
}

function saveStoredWidth(width) {
 try {
  globalThis.localStorage?.setItem(WIDTH_STORAGE_KEY, String(Math.round(width)));
 } catch {}
}

function clearStoredWidth() {
 try {
  globalThis.localStorage?.removeItem(WIDTH_STORAGE_KEY);
 } catch {}
}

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
 getOwner=()=>getEpoch()===null?null:JSON.stringify([getSession(),getEpoch()]),isLocalTerminal=()=>true,openInVim=null,restoreTerminalFocus=()=>false,historySurfaces=[],inactiveSurface=null}={}){
 let paths=[],origin=null,completedOrigin=null,selectionError=false,location=null,snapshot=null,opening=false;
 let pressed=null,released=null,observedIntent=null;
 let escapeFocus=null;
 let historyStack=[],historyIndex=-1,navigatingHistory=false;
 let currentItem=null,currentLang=detectLanguage(''),selectedLine=null,wrapEnabled=true,rasterZoom='fit';
 let preferWrap=true;
 let cachedTokens=null,cachedOutline=[],outlineOpen=false,activeGutterBtn=null,gutterButtons=null;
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
 const dockToggle=document.querySelector('#preview-dock-toggle');
 const resizeHandle=document.querySelector('#preview-resize-handle');
 const bodyScroll=document.querySelector('#preview-body-scroll');
 const codeFrame=document.querySelector('#preview-code-frame');
 const gutterEl=document.querySelector('#preview-gutter');
 const highlightEl=document.querySelector('#preview-source-highlight');
 const wrapToggle=document.querySelector('#preview-wrap-toggle');
 const outlineToggle=document.querySelector('#preview-outline-toggle');
 const outlineEl=document.querySelector('#preview-outline');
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

 const storedWidth=readStoredWidth();
 if(storedWidth && panel.style?.setProperty){
  panel.style.setProperty('--preview-width', `${storedWidth}px`);
 }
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
  applyPreviewFontSize();
 });
 fontIncBtn?.addEventListener?.('click',()=>{
  previewFontSize = Math.min(MAX_FONT_SIZE, Math.round((previewFontSize + 1) * 10) / 10);
  saveStoredFontSize(previewFontSize);
  applyPreviewFontSize();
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

 function updateHistoryButtons(){
  if(backBtn) backBtn.disabled = historyIndex <= 0;
  if(forwardBtn) forwardBtn.disabled = historyIndex < 0 || historyIndex >= historyStack.length - 1;
 }

 function pushHistory(path){
  if(!path || navigatingHistory || !paths.includes(path)) return;
  if(historyStack[historyIndex] === path){ updateHistoryButtons(); return; }
  historyStack = historyStack.slice(0, historyIndex + 1);
  historyStack.push(path);
  if(historyStack.length > 40) historyStack.shift();
  historyIndex = historyStack.length - 1;
  updateHistoryButtons();
 }

 function clearHistory(){
  historyStack = [];
  historyIndex = -1;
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

 function updateOutline(){
  if(!outlineToggle || !outlineEl?.replaceChildren) return;
  const available = !!source && cachedOutline.length > 0;
  outlineToggle.hidden = !available;
  if(!available){
   outlineOpen = false;
   outlineToggle.setAttribute?.('aria-pressed', 'false');
   outlineEl.hidden = true;
   outlineEl.replaceChildren();
   return;
  }
  outlineToggle.setAttribute?.('aria-pressed', String(outlineOpen));
  outlineEl.hidden = !outlineOpen;
  if(!outlineOpen) return;
  const nodes = [];
  for(const item of cachedOutline){
   const btn = document.createElement('button');
   btn.type = 'button';
   btn.className = `preview-outline-item level-${Math.min(item.level, 4)}`;
   if(btn.dataset) btn.dataset.line = String(item.line);
   const label = document.createElement('span');
   label.className = 'preview-outline-label';
   label.textContent = item.label;
   const lineBadge = document.createElement('span');
   lineBadge.className = 'preview-outline-line';
   lineBadge.textContent = `:${item.line}`;
   btn.append(label, lineBadge);
   nodes.push(btn);
  }
  outlineEl.replaceChildren(...nodes);
 }

 outlineToggle?.addEventListener?.('click',()=>{
  if(!source || !cachedOutline.length) return;
  outlineOpen = !outlineOpen;
  updateOutline();
 });
 outlineEl?.addEventListener?.('click',event=>{
  const target = event.target?.closest?.('[data-line]') ?? event.target;
  const line = Number.parseInt(target?.dataset?.line || '', 10);
  if(!Number.isSafeInteger(line)) return;
  if(formatted && markdownView?.querySelector){
   const headingNode = markdownView.querySelector(`[data-line="${line}"]`);
   if(headingNode?.scrollIntoView){
    headingNode.scrollIntoView({block:'start',behavior:'smooth'});
    return;
   }
   setMarkdownFormat(false);
  }
  selectLine(line);
 });

 function updateCopyControls(){
  const hasItem = !!currentItem;
  const hasSource = !!source;
  if(copyPathBtn) copyPathBtn.hidden = !hasItem;
  if(copyTextBtn) copyTextBtn.hidden = !hasSource;
  if(fontDecBtn) fontDecBtn.hidden = !hasSource;
  if(fontIncBtn) fontIncBtn.hidden = !hasSource;
  if(copyLineBtn){
   copyLineBtn.hidden = !hasSource;
   copyLineBtn.disabled = !hasSource || selectedLine === null || source.lineRange(selectedLine) === null;
  }
  if(wrapToggle) wrapToggle.hidden = !hasSource || formatted;
 }

 function flashCopied(btn, originalText){
  if(!btn) return;
  btn.textContent = 'Copied ✓';
  btn.classList?.add('copied');
  globalThis.setTimeout?.(()=>{
   btn.textContent = originalText;
   btn.classList?.remove('copied');
  }, 1300);
 }

 async function copyTextToClipboard(text, btn, label){
  if(typeof text !== 'string') return;
  try{
   if(globalThis.navigator?.clipboard?.writeText){
    await globalThis.navigator.clipboard.writeText(text);
    flashCopied(btn, label);
   }
  }catch{}
 }

 copyPathBtn?.addEventListener?.('click',()=>{
  if(currentItem?.path) copyTextToClipboard(currentItem.path, copyPathBtn, 'Copy path');
 });
 copyTextBtn?.addEventListener?.('click',()=>{
  if(source) copyTextToClipboard(source.text, copyTextBtn, 'Copy text');
 });
 copyLineBtn?.addEventListener?.('click',()=>{
  const lineText = selectedLine !== null ? source?.line(selectedLine) : null;
  if(lineText !== null && lineText !== undefined){
   copyTextToClipboard(lineText, copyLineBtn, 'Copy line');
  }
 });

 function updateWrap(){
  const longLine=!!source&&needsHorizontalScroll(source.text);
  wrapEnabled = preferWrap && !longLine;
  codeFrame?.classList?.toggle('wrap-on', wrapEnabled);
  if(wrapToggle){
   wrapToggle.disabled=longLine;
   wrapToggle.title=longLine?'Wrapping is disabled for very long lines. Scroll horizontally to read them.':'';
   wrapToggle.setAttribute?.('aria-pressed', String(wrapEnabled));
  }
 }
 wrapToggle?.addEventListener?.('click',()=>{
  if(wrapToggle.disabled)return;
  preferWrap = !preferWrap;
  updateWrap();
  updateGutter();
 });

 dockToggle?.addEventListener?.('click',()=>{
  const wide = panel.classList?.toggle('preview-wide') ?? false;
  dockToggle.setAttribute?.('aria-pressed', String(wide));
 });

 // Drag left handle to resize panel width smoothly.
 if(resizeHandle && document.defaultView){
  resizeHandle.addEventListener('pointerdown', event => {
   if(event.button !== 0 || !panel.style?.setProperty) return;
   event.preventDefault();
   panel.classList?.add('resizing');
   panel.classList?.remove('preview-wide');
   dockToggle?.setAttribute?.('aria-pressed', 'false');
   const move = moveEvent => {
    const viewWidth = document.defaultView.innerWidth || 1280;
    const width = Math.max(300, Math.min(Math.floor(viewWidth * 0.88), viewWidth - moveEvent.clientX));
    panel.style.setProperty('--preview-width', `${width}px`);
   };
   const up = () => {
    panel.classList?.remove('resizing');
    const measured = panel.getBoundingClientRect?.().width;
    if(measured) saveStoredWidth(measured);
    document.defaultView.removeEventListener('pointermove', move);
    document.defaultView.removeEventListener('pointerup', up);
    document.defaultView.removeEventListener('pointercancel', up);
   };
   document.defaultView.addEventListener('pointermove', move);
   document.defaultView.addEventListener('pointerup', up);
   document.defaultView.addEventListener('pointercancel', up);
  });
  resizeHandle.addEventListener('dblclick', () => {
   if(!panel.style?.removeProperty) return;
   panel.style.removeProperty('--preview-width');
   panel.classList?.remove('preview-wide');
   dockToggle?.setAttribute?.('aria-pressed', 'false');
   clearStoredWidth();
  });
  resizeHandle.addEventListener('keydown', event => {
   if(event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
   if(!panel.style?.setProperty) return;
   event.preventDefault();
   const viewWidth = document.defaultView.innerWidth || 1280;
   const current = panel.getBoundingClientRect?.().width || 480;
   const step = event.shiftKey ? 80 : 24;
   const delta = event.key === 'ArrowLeft' ? step : -step;
   const width = Math.max(300, Math.min(Math.floor(viewWidth * 0.88), Math.round(current + delta)));
   panel.classList?.remove('preview-wide');
   dockToggle?.setAttribute?.('aria-pressed', 'false');
   panel.style.setProperty('--preview-width', `${width}px`);
   saveStoredWidth(width);
  });
 }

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
 let anchor = null, findOptions = null, composing = false;

 function markRange(start, end, revealColumns = false, kind = 'line') {
  const mark = document.createElement('mark');
  if (mark.dataset) mark.dataset.kind = kind;
  mark.textContent = source.text.slice(start, end);
  body.replaceChildren(source.text.slice(0, start), mark, source.text.slice(end));
  activateHighlight?.(activeMatch);
  const scroller = activeScroller();
  const bounds = mark.getBoundingClientRect?.();
  if (!bounds) return;
  if (scroller.clientHeight) {
   const top = scroller.getBoundingClientRect().top + (scroller.clientTop || 0);
   const offset = revealDelta(bounds.top, bounds.bottom, top, scroller.clientHeight);
   if(offset)scroller.scrollTop += offset;
  }
  // The code frame clips columns independently of the sidebar's row scroll.
  if (revealColumns && !wrapEnabled && codeFrame?.clientWidth) {
   const left = codeFrame.getBoundingClientRect().left + (codeFrame.clientLeft || 0);
   const offset = revealDelta(bounds.left, bounds.right, left, codeFrame.clientWidth);
   if(offset)codeFrame.scrollLeft += offset;
  }
 }

 // Keep the last explicit jump separate from transient search hits. Clearing
 // Find restores the jump without changing the editor handoff location.
 function showAnchor() {
  activeMatch = -1;
  selectedLine = anchor?.line ?? null;
  if (gotoInput) gotoInput.value = anchor?.label ?? '';
  if (anchor) {
   const {range, column, status} = anchor;
   markRange(range.start, range.end, column !== null, column === null ? 'line' : 'column');
   if (findStatus) findStatus.textContent = status;
  }
  updateGutter();
  updateCopyControls();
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
  if (!source || !gotoInput) return;
  const position = /^(\d{1,10})(?:[:：](\d{1,10}))?$/u.exec(gotoInput.value.trim());
  if (!position) {
   if (findStatus) findStatus.textContent = 'Use line or line:column.';
   return;
  }
  selectLine(Number(position[1]), position[2] ? Number(position[2]) : null);
 }

 gotoBtn?.addEventListener?.('click', jumpFromInput);
 gotoInput?.addEventListener?.('keydown', event => {
  if (event.key !== 'Enter' || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  event.preventDefault();
  jumpFromInput();
 });
 gutterEl?.addEventListener?.('click', event => {
  const line = Number(event.target?.dataset?.line);
  if (Number.isSafeInteger(line)) selectLine(line);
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
  if (!source || !query || composing) return;
  const value = query.value, sensitive = !!matchCase.checked, word = !!wholeWord?.checked;
  // A canceled composition or duplicate input must preserve the active
  // occurrence and the existing syntax nodes.
  if (!findOptions || findOptions.value !== value || findOptions.sensitive !== sensitive || findOptions.word !== word) {
   findOptions = {value, sensitive, word};
   ({hits, truncated} = source.find(value, sensitive, word));
   activeMatch = -1;
   findStatus.textContent = value ? sourceMatchStatus(hits, activeMatch, truncated) : '';
   body.textContent = source.text;
   updateSyntaxUnderlay();
   if (!value) showAnchor();
  }
  previous.disabled = next.disabled = hits.length === 0;
 }
 function revealMatch(backwards) {
  if (composing) return;
  const offset = anchor?.column != null ? anchor.range.start : null;
  activeMatch = nextSourceMatch(hits, activeMatch, anchor?.line ?? null, backwards, offset);
  if (activeMatch < 0) return;
  const {start, end, line} = hits[activeMatch];
  selectedLine = line;
  if (gotoInput) gotoInput.value = String(line);
  markRange(start, end, true, 'match');
  updateGutter();
  updateCopyControls();
  findStatus.textContent = sourceMatchStatus(hits, activeMatch, truncated);
 }
 query?.addEventListener('compositionstart', () => {
  if (!source) return;
  composing = true;
  previous.disabled = next.disabled = true;
 });
 query?.addEventListener('compositionend', () => {
  if (!composing) return;
  composing = false;
  findResults();
 });
 query?.addEventListener('input', event => {
  if (!event?.isComposing) findResults();
 });
 matchCase?.addEventListener('change', findResults);
 wholeWord?.addEventListener?.('change', findResults);
 previous?.addEventListener('click', () => revealMatch(true));
 next?.addEventListener('click', () => revealMatch(false));
 query?.addEventListener('keydown', event => {
  if (composing || event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
  if (event.key === 'Escape' && query.value) {
   event.preventDefault();
   event.stopPropagation();
   query.value = '';
   findResults();
   body.focus({preventScroll:true});
   return;
  }
  if (event.key !== 'Enter' || !hits.length) return;
  event.preventDefault();
  revealMatch(event.shiftKey);
 });

 function editControl(){
  edit.hidden=!snapshot||!openInVim||(origin!==null&&!isLocalTerminal());
  edit.disabled=edit.hidden||opening;
 }
 confirmation.hidden=true;
 const preview=createFilePreview({render(item,admitted=null){
  snapshot=admitted;currentItem=item;editControl();
  if(item) setInlineError('');
  const active=document.activeElement;
  const moveFocus=(!confirmation.hidden&&active===confirm)||(!item&&
   (active===body||active===rasterOriginal||active===rasterViewport||active===markdownToggle));
  confirmation.hidden=true;
  sizeRaster(false);
  rasterTools.hidden=rasterViewport.hidden=true;
  raster.width=1;raster.height=1;raster.hidden=true;
  panel.classList?.toggle('has-raster', !!item?.bitmap);
  if(item?.bitmap){raster.width=item.width;raster.height=item.height;const context=raster.getContext('2d');if(!context)throw Error('Image canvas unavailable.');context.drawImage(item.bitmap,0,0);rasterTools.hidden=rasterViewport.hidden=raster.hidden=false;updateRasterFitReadout();}
  panel.hidden=!item;title.textContent=item?item.path:'';
  const loading = !!item && !item.bitmap && !admitted;
  panel.setAttribute?.('aria-busy', String(loading));
  source = admitted ? sourceDocument(item.text) : null;
  updateWrap();
  currentLang = detectLanguage(item?.path || '');
  cachedTokens = source && currentLang.id !== 'plain' ? tokenizeSource(source.text, currentLang) : null;
  cachedOutline = source ? extractOutline(source.text, currentLang) : [];
  outlineOpen = false;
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
  composing = false;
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
  if(item?.path && (admitted || item.bitmap)) {
   pushHistory(item.path);
   if(quickSwitch && paths.includes(item.path)) quickSwitch.value = item.path;
  }
  updateMeta(item, admitted);
  updateOutline();
  updateGutter(true);
  updateSyntaxUnderlay();
  updateCopyControls();
  if(moveFocus)(item?body:showButton).focus({preventScroll:true});
  if (referenceLine != null) selectLine(referenceLine, null, true);
 },onError(message){selectionError=true;notice.textContent=message;setInlineError(message);}});
 const single=document.querySelector('#preview-single');
 function populate(selected){
  pressed=released=observedIntent=null;
  origin=completedOrigin=null;location=null;clearHistory();choices.replaceChildren();
  if(quickSwitch?.replaceChildren){
   quickSwitch.replaceChildren();
   quickSwitch.hidden = selected.length < 2;
  }
  for(const path of selected){
   const option=document.createElement('option');option.value=path;option.textContent=path;choices.append(option);
   if(quickSwitch?.append && selected.length >= 2){
    const qopt=document.createElement('option');qopt.value=path;qopt.textContent=path;quickSwitch.append(qopt);
   }
  }
  choices.disabled=!selected.length;showButton.disabled=!selected.length;
 }
 quickSwitch?.addEventListener?.('change',async()=>{
  const nextPath = quickSwitch.value;
  if(!nextPath || !paths.includes(nextPath)) return;
  observedIntent=null;origin=completedOrigin=null;location=null;
  choices.value = nextPath;
  notice.textContent='';
  await preview.show(nextPath);
 });
 backBtn?.addEventListener?.('click',async()=>{
  if(historyIndex <= 0) return;
  const target = historyStack[historyIndex - 1];
  if(!target || !paths.includes(target)) return;
  historyIndex--;
  updateHistoryButtons();
  navigatingHistory = true;
  try{
   observedIntent=null;origin=completedOrigin=null;location=null;
   choices.value = target;
   await preview.show(target);
  } finally { navigatingHistory = false; }
 });
 forwardBtn?.addEventListener?.('click',async()=>{
  if(historyIndex < 0 || historyIndex >= historyStack.length - 1) return;
  const target = historyStack[historyIndex + 1];
  if(!target || !paths.includes(target)) return;
  historyIndex++;
  updateHistoryButtons();
  navigatingHistory = true;
  try{
   observedIntent=null;origin=completedOrigin=null;location=null;
   choices.value = target;
   await preview.show(target);
  } finally { navigatingHistory = false; }
 });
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
   if(valid()){
    if(opened)preview.dismiss();
    notice.textContent=opened?'Opened the verified local file in Vim9.':'File selection cancelled.';
   }
  }catch(error){if(valid())notice.textContent=String(error?.message??error);}
  finally{opening=false;editControl();}
 });
 panel.addEventListener('keydown',event=>{
  if(panel.hidden||composing||!panel.contains(document.activeElement)||event.defaultPrevented||event.isComposing||event.keyCode===229||event.altKey||event.metaKey||event.getModifierState?.('AltGraph'))return;
  if(event.key==='F3'&&!event.ctrlKey&&source&&hits.length){
   event.preventDefault();event.stopPropagation();
   if(formatted)setMarkdownFormat(false);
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
  if(event.ctrlKey&&event.key?.toLowerCase()==='f'&&source&&query&&(formatted||!tools?.hidden)){
   event.preventDefault();event.stopPropagation();
   if(!event.repeat){
    if(formatted)setMarkdownFormat(false);
    activeScroller().scrollTop=0;
    query.focus({preventScroll:true});query.select();
   }
   return;
  }
  if(event.ctrlKey&&event.key?.toLowerCase()==='g'&&source&&gotoInput){
   event.preventDefault();event.stopPropagation();
   if(!event.repeat){
    if(formatted)setMarkdownFormat(false);
    gotoInput.focus({preventScroll:true});gotoInput.select?.();
   }
   return;
  }
  if(event.key!=='Escape'||event.ctrlKey)return;
  event.preventDefault();event.stopPropagation();closeFromPanel(true);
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
  if(!escapeFocus)return;
  if(event.isTrusted&&event.key==='Escape'&&event.repeat){
   event.preventDefault();event.stopPropagation();
  }else cancelEscapeFocus();
 },true);
 document.addEventListener?.('keyup',event=>{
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
 document.defaultView?.addEventListener('blur',()=>{cancelObservedPointer();cancelEscapeFocus();});
 document.addEventListener?.('visibilitychange',()=>{if(document.hidden)cancelObservedPointer();});
 document.querySelector('#preview-clear').addEventListener('click',()=>{
  pressed=released=observedIntent=null;
  clearHoverHint(hoveredSurface);
  preview.clear();paths=[];origin=completedOrigin=null;clearHistory();picker.value='';single.value='';choices.replaceChildren();if(quickSwitch?.replaceChildren){quickSwitch.replaceChildren();quickSwitch.hidden=true;}choices.disabled=true;showButton.disabled=true;notice.textContent='Local file access cleared.';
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
  panel.hidden=false;title.textContent=path;if(filenameEl)filenameEl.textContent=path.split('/').pop()||path;body.textContent='';
  notice.textContent='Terminal reference selected. Verify it refers to this local folder, not a remote host. Use Preview selected file to confirm the local file; no bytes have been read.';
  confirmation.hidden=false;confirm.focus();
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
   if(!previewButton(event)||!event.ctrlKey||event.defaultPrevented||!paths.length)return;
   const target=terminalPoint(event);
   if(!target)return;
   if((target.inactive||target.history)&&!samePoint(release,target))return;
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
  return offer(intent.reference,owner);
 },offerCompletedReference(text,at,source){
  const owner=getOwner();
  if(owner===null||getEpoch()===null||!paths.length||!isLocalTerminal()||!source.current())return false;
  return offer(selectedReferenceAtCompletedText(text,at,preview.authorizedPaths()),owner,source);
 }};
}
