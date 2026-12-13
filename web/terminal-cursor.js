import {admittedRows,rowCell} from './channel-rows.js';
import {CELL_WIDTH,CELL_HEIGHT,backingGeometry} from './frames.js';

// This layer owns only the active terminal cursor; shared painters stay baked.
export function installTerminalCursor({canvas,layer,paint,getScale=()=>globalThis.devicePixelRatio||1}) {
  const document=layer?.ownerDocument;
  const view=document?.defaultView;
  let lastFrame=null,drawn=null,appearance=null,fontRevision=0,revision=0,options;
  let cachedGeometry=null,geometryDirty=true;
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
  const hide=()=>{if(layer && !layer.hidden)layer.hidden=true;};
  function clear(){lastFrame=null;drawn=null;appearance=null;cachedGeometry=null;geometryDirty=true;hide();}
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
  function render(frame,scale=getScale()) {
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
    const current=document?[fontRevision,geometry.lang,document.documentElement?.dir??'',context.direction,context.textAlign].join(':'):null;
    if(current!==appearance){appearance=current;revision++;}
    if(!options || options.cursorLayer!==eligible || options.cursorLayerRevision!==revision)
      options=Object.freeze({ownedOpaqueContext:true,cursorLayer:eligible,cursorLayerRevision:revision});
    try {
      // Pass the original frame. The renderer retains its exact row-move key.
      paint(canvas,frame,scale,undefined,options);
      if(!eligible || !frame.cursor_visible){hide();lastFrame=frame;return;}
      const row=admittedRows(frame.rows)[frame.cursor_row];
      const width=rowCell(row,frame.cursor_col).width===2?2:1;
      const shape=frame.cursor_shape,color=frame.cursor_color??'#9ac6ff';
      const next={x:geometry.offsetLeft+frame.cursor_col*CELL_WIDTH,
        y:geometry.offsetTop+frame.cursor_row*CELL_HEIGHT+(shape==='underline'?CELL_HEIGHT-2:0),
        width:shape==='beam'?2:width*CELL_WIDTH,height:shape==='underline'?2:CELL_HEIGHT,shape,color};
      if(!drawn || drawn.x!==next.x)layer.style.left=`${next.x}px`;
      if(!drawn || drawn.y!==next.y)layer.style.top=`${next.y}px`;
      if(!drawn || drawn.width!==next.width)layer.style.width=`${next.width}px`;
      if(!drawn || drawn.height!==next.height)layer.style.height=`${next.height}px`;
      if(!drawn || drawn.shape!==shape || drawn.color!==color){
        layer.style.backgroundColor=shape==='block'?'transparent':color;
        layer.style.borderStyle='solid';layer.style.borderWidth=shape==='block'?'1px':'0px';
        layer.style.borderColor=shape==='block'?color:'transparent';
      }
      if(layer.hidden)layer.hidden=false;drawn=next;lastFrame=frame;
    } catch(error){clear();throw error;}
  }
  const fontChanged=()=>{fontRevision++;invalidateGeometry();if(lastFrame)void Promise.resolve().then(()=>{if(lastFrame)render(lastFrame);});};
  canvas.addEventListener?.('contextlost',()=>{hide();invalidateGeometry();revision++;});
  canvas.addEventListener?.('contextrestored',()=>{invalidateGeometry();revision++;if(lastFrame)void Promise.resolve().then(()=>{if(lastFrame)render(lastFrame);});});
  document?.fonts?.addEventListener?.('loadingdone',fontChanged);
  document?.fonts?.addEventListener?.('loadingerror',fontChanged);
  clear();
  return {paint:render,clear};
}
