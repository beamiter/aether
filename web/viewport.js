import {CELL_WIDTH,CELL_HEIGHT} from './frames.js';
import {admittedRows} from './channel-rows.js';

const MAX_ROWS = 128, MAX_COLS = 256;

export function dimensions(rows,cols) {
  if(!Number.isInteger(rows)||!Number.isInteger(cols)||rows<1||rows>MAX_ROWS||cols<1||cols>MAX_COLS)throw new Error('Use integer rows 1–128 and columns 1–256.');
  return {rows,cols};
}

export function viewportDimensions(viewport, style, projectedWidth, transcriptHeight = 0) {
  if (!style) return null;
  const length = name => Number.parseFloat(style[name]) || 0;
  const borderWidth = length('borderLeftWidth') + length('borderRightWidth');
  const borderHeight = length('borderTopWidth') + length('borderBottomWidth');
  const bounds = viewport.getBoundingClientRect();
  const scrollbarWidth = Math.max(0, viewport.offsetWidth - viewport.clientWidth - borderWidth);
  const width = (projectedWidth ?? bounds.width) - borderWidth - scrollbarWidth - length('paddingLeft') - length('paddingRight');
  // A temporary horizontal scrollbar while the old grid is visible must not
  // determine how many rows the replacement grid gets.
  // In Block and Chat, only a short slice of the native grid is visible at
  // the prompt. Size the PTY for foreground programs before they start.
  const height = bounds.height + transcriptHeight - borderHeight - length('paddingTop') - length('paddingBottom');
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  return {
    rows: Math.max(1, Math.min(MAX_ROWS, Math.floor(height / CELL_HEIGHT))),
    cols: Math.max(1, Math.min(MAX_COLS, Math.floor(width / CELL_WIDTH)))
  };
}

// At most one IPC plus one latest pending resize per epoch. A stuck old epoch
// never blocks a new session; accepted writes are independent of resizing.
export function resizeQueue({getEpoch,invoke,onDone,onError}) {
  let group=null;
  return {busy(){return Boolean(group?.promise && group.epoch===getEpoch());},
    cancelPending(){if(group)group.pending=null;},request(rows,cols){
    const size=dimensions(rows,cols),epoch=getEpoch();if(epoch===null)return Promise.resolve();
    if(!group||group.epoch!==epoch)group={epoch,pending:null,promise:null};
    const current=group;current.pending=size;
    if(current.promise)return current.promise;
    current.promise=(async()=>{
      while(current.pending && group===current && getEpoch()===epoch){
        const next=current.pending;current.pending=null;
        try {await invoke('resize_shell',{epoch,...next});if(group===current&&getEpoch()===epoch&&!current.pending)await onDone(next);}
        catch(e){
          if(group!==current||getEpoch()!==epoch)break;
          onError(e);
          // Do not retry an uncertain resize or its failed completion callback.
          // A newer absolute size is independent intent, not a retry.
          if(!current.pending)break;
        }
      }
    })().finally(()=>{current.promise=null;});
    return current.promise;
  }};
}
// Keep one update in flight and only the latest measurement for a local owner.
export function windowPixelQueue({getOwner, update}) {
  let group = null;
  return function report(owner, layout, rows, cols, width, height) {
    if (!owner || owner !== getOwner()) return;
    if (group?.owner !== owner) group = {owner, latest:null, pending:null, promise:null};
    const current = group, previous = current.latest;
    if (!previous || previous.layout !== layout || previous.rows !== rows || previous.cols !== cols ||
        previous.pixels.width !== width || previous.pixels.height !== height) {
      current.pending = current.latest = {layout, rows, cols, pixels:{width, height}};
    }
    if (!current.pending || current.promise) return current.promise;
    current.promise = (async () => {
      while (current.pending && owner === getOwner()) {
        const next = current.pending;
        current.pending = null;
        try {
          await update(owner, next);
        } catch {
          // A resize or attachment switch may have superseded the measurement.
        }
      }
    })().finally(() => { current.promise = null; });
    return current.promise;
  };
}

// The other four Block editors reserve about 80 logical pixels of native
// input, excluding their toolbars. Keep whole cells at the user's font size.
// Include the jsh heading above the editable line and room below a wrap.
export function blockPromptGeometry(frame, cellHeight = CELL_HEIGHT) {
  const rows = admittedRows(frame.rows);
  const wrapped = row => frame.row_wrapped?.[row] ?? rows[row]?.wrapped;
  let first = frame.cursor_row, last = first;
  while (first > 0 && wrapped(first - 1)) first--;
  while (last + 1 < rows.length && wrapped(last)) last++;
  const minimum = Math.max(2, Math.round(80 / cellHeight));
  const maximum = Math.max(minimum, Math.floor(180 / cellHeight));
  const height = Math.min(maximum, Math.max(minimum, last - first + 3)) * cellHeight;
  return {height, start: Math.max(0, first - 1)};
}

export function cursorTarget(frame,canvas,viewport) {
  const left=(canvas.offsetLeft||0)+frame.cursor_col*CELL_WIDTH;
  const top=(canvas.offsetTop||0)+frame.cursor_row*CELL_HEIGHT;
  return {left:Math.max(0,Math.min(left-viewport.clientWidth/2,viewport.scrollWidth-viewport.clientWidth)),
    top:Math.max(0,Math.min(top-viewport.clientHeight/2,viewport.scrollHeight-viewport.clientHeight))};
}

export function terminalCellAt(frame,canvas,x,y) {
  const rect=canvas.getBoundingClientRect();
  if(rect.width<=0||rect.height<=0||x<rect.left||y<rect.top||x>=rect.left+rect.width||y>=rect.top+rect.height)return null;
  return {col:Math.floor((x-rect.left)/rect.width*frame.cols),row:Math.floor((y-rect.top)/rect.height*frame.rows.length)};
}
