import {admittedRows,rowCell} from './channel-rows.js';
import {CELL_WIDTH,CELL_HEIGHT,CELL_TEXT_TOP,TERMINAL_FONT,backingGeometry,paintCursorGlyph} from './frames.js';
import {cssColor} from './cell-colors.js';
import {CELL_CONCEALED,CELL_OVERLINE} from './frames-v4.js';

const BLINK_IDLE_MS=550;

function parseHexRgb(color){
  if(typeof color!=='string' || !/^#[a-f0-9]{6}$/i.test(color))return null;
  return [
    Number.parseInt(color.slice(1,3),16),
    Number.parseInt(color.slice(3,5),16),
    Number.parseInt(color.slice(5,7),16),
  ];
}

function relativeLuminance(rgb){
  let total=0;
  const weights=[0.2126,0.7152,0.0722];
  for(let i=0;i<3;i++){
    const channel=rgb[i]/255;
    total+=weights[i]*(channel<=0.04045?channel/12.92:((channel+0.055)/1.055)**2.4);
  }
  return total;
}

function contrastRatio(lumA,lumB){
  return (Math.max(lumA,lumB)+0.05)/(Math.min(lumA,lumB)+0.05);
}

export function contrastCursorInk(cursorColor,cellBackground){
  cellBackground=cssColor(cellBackground);
  const cursorRgb=parseHexRgb(cursorColor);
  if(!cursorRgb)return '#0b1017';
  const cursorLum=relativeLuminance(cursorRgb);
  const bgRgb=parseHexRgb(cellBackground);
  if(bgRgb){
    const bgLum=relativeLuminance(bgRgb);
    if(contrastRatio(cursorLum,bgLum)>=4.5)return cellBackground;
  }
  const darkLum=relativeLuminance([0x0b,0x10,0x17]);
  const lightLum=relativeLuminance([0xf8,0xfa,0xfc]);
  return contrastRatio(cursorLum,darkLum)>=contrastRatio(cursorLum,lightLum)?'#0b1017':'#f8fafc';
}

function cellOverImage(row,col,images){
  const slices=row?.imageSlices;
  if(!slices?.length)return false;
  for(const slice of slices){
    const width=images?.[slice.id]?.columns??0;
    if(col>=slice.column && col<slice.column+width)return true;
  }
  return false;
}

// This layer owns only the active terminal cursor; shared painters stay baked.
export function installTerminalCursor({
  canvas,layer,paint,getScale=()=>globalThis.devicePixelRatio||1,isFocused=()=>true,
}) {
  const document=layer?.ownerDocument;
  const view=document?.defaultView;
  let lastFrame=null,lastScale=1,drawn=null,appearance=null,fontRevision=0,revision=0,options;
  let cachedGeometry=null,geometryDirty=true;
  let focused=Boolean(isFocused());
  let idleTimer=null,inputUntil=0;
  const now=()=>view?.performance?.now?.()??Date.now();
  let glyphCanvas=null,drawnGlyphKey='';
  const canCacheGeometry=Boolean(document && typeof ResizeObserver==='function' && typeof canvas.getRootNode==='function' && view?.addEventListener);
  const invalidateGeometry=()=>{geometryDirty=true;};
  if(canCacheGeometry){
    const observer=new ResizeObserver(invalidateGeometry);
    observer.observe(canvas);
    if(canvas.parentElement)observer.observe(canvas.parentElement);
    if(document.body)observer.observe(document.body);
    view.addEventListener('resize',invalidateGeometry,{passive:true});
    view.addEventListener('scroll',invalidateGeometry,{passive:true,capture:true});
  }
  function stopBlink(){
    inputUntil=0;
    if(idleTimer!==null){view?.clearTimeout?.(idleTimer);idleTimer=null;}
    if(layer?.dataset && 'idle' in layer.dataset)delete layer.dataset.idle;
  }
  function scheduleBlink(){
    stopBlink();
    if(!focused || !layer || layer.hidden || document?.hidden || typeof view?.setTimeout!=='function')return;
    idleTimer=view.setTimeout(function checkIdle(){
      idleTimer=null;
      if(focused && layer && !layer.hidden && !document?.hidden && layer.dataset){
        const remaining=inputUntil-now();
        if(remaining>0){
          idleTimer=view.setTimeout(checkIdle,Math.ceil(remaining));
          return;
        }
        layer.dataset.idle='true';
      }
    },BLINK_IDLE_MS);
  }
  // A raw PTY may receive a long burst without echoing or moving the
  // cursor. Keep it steady, extending one deadline without DOM writes or
  // new timers on each key. The existing focus and hide paths cancel it.
  function noteInput(){
    if(!focused||!layer||layer.hidden||document?.hidden)return;
    if(idleTimer===null)scheduleBlink();
    inputUntil=now()+BLINK_IDLE_MS;
  }
  function hideGlyph(){
    if(glyphCanvas && !glyphCanvas.hidden)glyphCanvas.hidden=true;
  }
  function paintGlyph(cell,pixelWidth,color,scale){
    if(!document || typeof document.createElement!=='function' || typeof layer?.appendChild!=='function'){
      hideGlyph();
      return;
    }
    const text=cell?.text??' ';
    const hasDecorations=Boolean((cell.style&(4|8|CELL_OVERLINE)) || cell.underline);
    if((cell.style&CELL_CONCEALED) || (text===' ' && !hasDecorations)){
      hideGlyph();
      return;
    }
    if(!glyphCanvas){
      glyphCanvas=document.createElement('canvas');
      glyphCanvas.className='terminal-cursor-glyph';
      glyphCanvas.setAttribute?.('aria-hidden','true');
      glyphCanvas.hidden=true;
      layer.appendChild(glyphCanvas);
    }
    const ink=contrastCursorInk(color,cell.background);
    const key=`${text}|${pixelWidth}|${CELL_HEIGHT}|${CELL_TEXT_TOP}|${cell.style}|${cell.underline??''}|${ink}|${scale}|${fontRevision}|${TERMINAL_FONT}`;
    if(key!==drawnGlyphKey){
      const backingW=Math.max(1,Math.round(pixelWidth*scale));
      const backingH=Math.max(1,Math.round(CELL_HEIGHT*scale));
      if(glyphCanvas.width!==backingW)glyphCanvas.width=backingW;
      if(glyphCanvas.height!==backingH)glyphCanvas.height=backingH;
      if(glyphCanvas.style.width!==`${pixelWidth}px`)glyphCanvas.style.width=`${pixelWidth}px`;
      if(glyphCanvas.style.height!==`${CELL_HEIGHT}px`)glyphCanvas.style.height=`${CELL_HEIGHT}px`;
      const ctx=glyphCanvas.getContext?.('2d');
      if(ctx){
        ctx.setTransform(scale,0,0,scale,0,0);
        ctx.clearRect(0,0,pixelWidth,CELL_HEIGHT);
        ctx.textBaseline='top';
        paintCursorGlyph(ctx,cell,0,0,ink);
      }
      drawnGlyphKey=key;
    }
    if(glyphCanvas.hidden)glyphCanvas.hidden=false;
  }
  const hide=()=>{stopBlink();hideGlyph();if(layer && !layer.hidden)layer.hidden=true;};
  function clear(){lastFrame=null;drawn=null;appearance=null;cachedGeometry=null;geometryDirty=true;drawnGlyphKey='';hide();}
  function readGeometry(){
    if(!document)return null;
    const styleWidth=canvas.style.width,styleHeight=canvas.style.height;
    const backingWidth=canvas.width,backingHeight=canvas.height;
    if(canCacheGeometry && !geometryDirty && cachedGeometry &&
        cachedGeometry.styleWidth===styleWidth && cachedGeometry.styleHeight===styleHeight &&
        cachedGeometry.backingWidth===backingWidth && cachedGeometry.backingHeight===backingHeight){
      return cachedGeometry;
    }
    const rect=canvas.getBoundingClientRect();
    const geometry={rect,offsetLeft:canvas.offsetLeft||0,offsetTop:canvas.offsetTop||0,
      lang:canvas.closest?.('[lang]')?.lang??document.documentElement?.lang??'',
      styleWidth,styleHeight,backingWidth,backingHeight};
    if(canCacheGeometry){cachedGeometry=geometry;geometryDirty=false;}
    return geometry;
  }
  function applyOverlay(frame,geometry,scale,resetIdle){
    const row=admittedRows(frame.rows)[frame.cursor_row];
    const cell=rowCell(row,frame.cursor_col);
    const widthCells=cell.width===2?2:1;
    const pixelWidth=widthCells*CELL_WIDTH;
    const shape=frame.cursor_shape,color=frame.cursor_color??'#9ac6ff';
    const overImage=shape==='block' && cellOverImage(row,frame.cursor_col,frame.images);
    const fillMode=shape==='block'
      ? (focused ? (cell.width===0 || overImage ? 'translucent' : 'solid') : 'outline')
      : 'none';
    const next={x:geometry.offsetLeft+frame.cursor_col*CELL_WIDTH,
      y:geometry.offsetTop+frame.cursor_row*CELL_HEIGHT+(shape==='underline'?CELL_HEIGHT-2:0),
      width:shape==='beam'?2:pixelWidth,height:shape==='underline'?2:CELL_HEIGHT,
      shape,color,focused,fillMode,cellText:cell.text,cellStyle:cell.style,cellBg:cell.background,scale};
    const moved=!drawn || drawn.x!==next.x || drawn.y!==next.y || drawn.width!==next.width ||
      drawn.height!==next.height || drawn.shape!==shape || drawn.cellText!==next.cellText;
    if(!drawn || drawn.x!==next.x)layer.style.left=`${next.x}px`;
    if(!drawn || drawn.y!==next.y)layer.style.top=`${next.y}px`;
    if(!drawn || drawn.width!==next.width)layer.style.width=`${next.width}px`;
    if(!drawn || drawn.height!==next.height)layer.style.height=`${next.height}px`;
    if(!drawn || drawn.shape!==shape || drawn.color!==color || drawn.focused!==focused || drawn.fillMode!==fillMode){
      layer.style.backgroundColor=shape==='block'
        ? (fillMode==='solid'?color:'transparent')
        : color;
      layer.style.borderStyle='solid';layer.style.borderWidth=shape==='block'?'1px':'0px';
      layer.style.borderColor=shape==='block'?color:'transparent';
      layer.style.setProperty?.('--cursor-color',color);
      if(layer.dataset){
        layer.dataset.shape=shape;
        layer.dataset.focused=focused?'true':'false';
        layer.dataset.filled=fillMode==='solid'?'true':(fillMode==='translucent'?'translucent':'false');
      }
    }
    if(fillMode==='solid'){
      paintGlyph(cell,pixelWidth,color,scale);
    }else{
      hideGlyph();
    }
    const wasHidden=layer.hidden;
    if(layer.hidden)layer.hidden=false;
    drawn=next;
    if(focused && (resetIdle || moved || wasHidden))scheduleBlink();
    else if(!focused)stopBlink();
  }
  function render(frame,scale=getScale(),active=isFocused()) {
    focused=Boolean(active);
    const context=document?canvas.getContext('2d'):null;
    const geometry=readGeometry();
    const rect=geometry?.rect??null;
    const eligible=Boolean(document && document===canvas.ownerDocument && layer.parentElement===canvas.parentElement &&
      (scale===1||scale===2) && getScale()===scale &&
      backingGeometry(frame.rows.length,frame.cols,scale).scale===scale && document.fonts?.status!=='loading' && !context.isContextLost?.() && rect &&
      Number.isInteger(rect.left) && Number.isInteger(rect.top) &&
      rect.width===(Number.parseFloat(canvas.style.width)||canvas.width) &&
      rect.height===(Number.parseFloat(canvas.style.height)||canvas.height) &&
      context.globalAlpha===1 && context.globalCompositeOperation==='source-over' && context.lineWidth===1 &&
      (!context.filter||context.filter==='none') && !context.shadowBlur && !context.shadowOffsetX && !context.shadowOffsetY);
    // Fractional scaling and clamped grids keep their cursor on the Canvas.
    let cursorInk=null;
    if(!eligible && focused && frame.cursor_visible && frame.cursor_shape==='block'){
      const row=admittedRows(frame.rows)[frame.cursor_row];
      const cell=rowCell(row,frame.cursor_col);
      if(cell.width!==0 && !cellOverImage(row,frame.cursor_col,frame.images))
        cursorInk=contrastCursorInk(frame.cursor_color??'#9ac6ff',cell.background);
    }
    const current=document?[fontRevision,geometry.lang,document.documentElement?.dir??'',context.direction,context.textAlign].join(':'):null;
    if(current!==appearance){appearance=current;revision++;}
    if(!options || options.cursorLayer!==eligible || options.cursorLayerRevision!==revision || options.cursorInk!==cursorInk)
      options=Object.freeze({ownedOpaqueContext:true,cursorLayer:eligible,cursorLayerRevision:revision,cursorInk});
    try {
      // Pass the original frame. The renderer retains its exact row-move key.
      paint(canvas,frame,scale,undefined,options);
      lastFrame=frame;
      lastScale=scale;
      if(!eligible || !frame.cursor_visible){hide();return;}
      applyOverlay(frame,geometry,scale,false);
    } catch(error){clear();throw error;}
  }
  function setFocused(next){
    const value=Boolean(next);
    if(value===focused)return;
    focused=value;
    if(lastFrame?.cursor_visible && !options.cursorLayer && lastFrame.cursor_shape==='block'){
      render(lastFrame,lastScale,value);
      return;
    }
    if(!lastFrame || !layer || layer.hidden){
      if(!focused)stopBlink();
      return;
    }
    const geometry=readGeometry();
    if(geometry)applyOverlay(lastFrame,geometry,lastScale,focused);
  }
  const fontChanged=()=>{fontRevision++;drawnGlyphKey='';invalidateGeometry();if(lastFrame)void Promise.resolve().then(()=>{if(lastFrame)render(lastFrame);});};
  canvas.addEventListener?.('contextlost',()=>{hide();invalidateGeometry();revision++;});
  canvas.addEventListener?.('contextrestored',()=>{invalidateGeometry();revision++;if(lastFrame)void Promise.resolve().then(()=>{if(lastFrame)render(lastFrame);});});
  document?.fonts?.addEventListener?.('loadingdone',fontChanged);
  document?.fonts?.addEventListener?.('loadingerror',fontChanged);
  clear();
  return {paint:render,clear,setFocused,noteInput};
}
