import {admittedRows,rowCell} from './channel-rows.js';
import {CELL_HEIGHT,CELL_WIDTH,CELL_TEXT_TOP,TERMINAL_FONT,backingGeometry} from './frames.js';
import {CELL_CONCEALED} from './frames-v4.js';
import {cssColor} from './cell-colors.js';
import {codexHints} from './codex-hints.js';

// Keep terminal bytes, selection and scrolling snapshots on the original
// canvas. This read-only layer occupies only the rows containing extra hints.
export function installCodexHintOverlay({canvas,layer,eligible,getOwner,layout=codexHints}) {
  let last=null;
  function hide(){if(layer && !layer.hidden)layer.hidden=true;}
  function clear(){last=null;hide();}
  function refresh(paintedFrame){
    if(!layer || !last || !eligible() || last.owner!==getOwner() ||
        last.frame.screen!=='alternate' || canvas.ownerDocument?.hidden){hide();return;}
    const {frame,scale}=last;
    const rows=admittedRows(frame.rows);
    // A Channel update paints before ACK, then reports status in the same
    // turn. Reuse only that exact frame's work, never a standalone refresh.
    const reuse=frame===paintedFrame && last.hints!==undefined;
    const hints=reuse ? last.hints : layout(frame.cols,rows.length,index=>{
      let text='';
      const row=rows[index];
      for(let col=0;col<frame.cols;col++){
        const cell=rowCell(row,col);
        // Preserve physical columns across CJK, continuations and emoji.
        // Concealed cells cannot impersonate either a hint or a blank row.
        text+=!(cell.style&CELL_CONCEALED)&&cell.width===1&&cell.text.length===1?cell.text:'�';
      }
      return text;
    });
    last.hints=hints;
    if(!hints.length){hide();return;}
    const geometry=backingGeometry(rows.length,frame.cols,scale);
    // A cached frame cannot supply geometry for a resized or cleared surface.
    if(canvas.width!==geometry.width || canvas.height!==geometry.height){hide();return;}
    const first=Math.min(...hints.map(hint=>hint.row));
    const end=Math.max(...hints.map(hint=>hint.row))+1;
    const height=(end-first)*CELL_HEIGHT;
    const width=geometry.cssWidth;
    const backingHeight=Math.max(1,Math.ceil(height*geometry.scale));
    const drawn=reuse && !layer.hidden && layer.width===canvas.width && layer.height===backingHeight;
    if(layer.width!==canvas.width)layer.width=canvas.width;
    if(layer.height!==backingHeight)layer.height=backingHeight;
    layer.style.left=`${canvas.offsetLeft||0}px`;
    layer.style.top=`${(canvas.offsetTop||0)+first*CELL_HEIGHT}px`;
    layer.style.width=`${width}px`;
    layer.style.height=`${height}px`;
    const context=layer.getContext('2d');
    if(!context || context.isContextLost?.()){hide();return;}
    if(drawn)return;
    context.setTransform(geometry.scale,0,0,geometry.scale,0,0);
    context.clearRect(0,0,width,height);
    context.font=TERMINAL_FONT;
    context.textBaseline='top';
    context.textAlign='left';
    context.direction='ltr';
    for(const {row,col,text} of hints){
      context.fillStyle=cssColor(rowCell(rows[row],col).foreground);
      context.fillText(text,col*CELL_WIDTH,(row-first)*CELL_HEIGHT+CELL_TEXT_TOP);
    }
    layer.hidden=false;
  }
  function paint(frame,scale=globalThis.devicePixelRatio||1){
    last={frame,scale,owner:getOwner()};
    refresh();
  }
  layer?.addEventListener?.('contextlost',hide);
  layer?.addEventListener?.('contextrestored',refresh);
  canvas.ownerDocument?.fonts?.addEventListener?.('loadingdone',refresh);
  return {paint,refresh,clear};
}
