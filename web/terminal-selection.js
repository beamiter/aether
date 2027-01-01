import {CELL_HEIGHT, CELL_WIDTH} from './frames.js';
import {admittedRows,cellSpanForBase,rowCell} from './channel-rows.js';
import {CELL_CONCEALED} from './frames-v4.js';
import {terminalWordSpan,wordClickTracker} from './terminal-word.js';

function sameSurface(a, b) {
  return !!a && !!b && a.session === b.session && a.epoch === b.epoch &&
    a.layout === b.layout && a.screen === b.screen && a.legacySurface === b.legacySurface &&
    a.cols === b.cols && a.rows.length === b.rows.length;
}

function cellAt(frame, canvas, event, clamp, snapWide = true) {
  const rect = canvas.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0 ||
      !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) return null;

  let col = Math.floor((event.clientX - rect.left) * frame.cols / rect.width);
  let row = Math.floor((event.clientY - rect.top) * frame.rows.length / rect.height);
  if (clamp) {
    col = Math.max(0, Math.min(frame.cols - 1, col));
    row = Math.max(0, Math.min(frame.rows.length - 1, row));
  }
  const cells = admittedRows(frame.rows)[row];
  const cell = cells && rowCell(cells,col);
  if (!cell) return null;
  return row * frame.cols + col - Number(snapWide && cell.width === 0);
}

export function rectangleRange(columns, anchor, active) {
  const firstRow = Math.floor(anchor / columns), lastRow = Math.floor(active / columns);
  const firstCol = anchor % columns, lastCol = active % columns;
  return {
    top: Math.min(firstRow, lastRow), bottom: Math.max(firstRow, lastRow),
    left: Math.min(firstCol, lastCol), right: Math.max(firstCol, lastCol) + 1,
  };
}

export function rectangleRow(cells, columns, {left, right}) {
  if (left > 0 && rowCell(cells, left)?.width === 0) left--;
  if (right < columns && rowCell(cells, right - 1)?.width === 2) right++;
  return {left, right};
}

// The archive panel verifies its original rectangle against the remote
// history. Live and inline selections copy only what was painted.
const rawCellText = cell => cell.width === 0 ? '' : cell.text;
export function visibleCellText(cell) {
  return cell.style & CELL_CONCEALED ? ' '.repeat(cell.width) : rawCellText(cell);
}

export function rectangleText(rows, columns, rectangle, copyCell = rawCellText) {
  let text = '';
  for (let row = rectangle.top; row <= rectangle.bottom; row++) {
    if (row > rectangle.top) text += '\n';
    const cells = rows[row], {left, right} = rectangleRow(cells, columns, rectangle);
    for (let column = left; column < right; column++) {
      const cell = rowCell(cells, column);
      text += cell ? copyCell(cell) : ' ';
    }
  }
  return text;
}

function selectionRows(frame, range, rows = admittedRows(frame.rows)) {
  const first = Math.min(range.anchor, range.active);
  const last = Math.max(range.anchor, range.active);
  const top = Math.floor(first / frame.cols);
  const bottom = Math.floor(last / frame.cols);
  const left = first % frame.cols;
  const lastCol = last % frame.cols;
  const right = lastCol + rowCell(rows[bottom],lastCol).width;
  return {top, bottom, left, right};
}

export function wrappedCopyEnd(frame, row) {
  return frame.wrap_copy_ends?.[row] ??
    (frame.wrap_margins?.[row] === 'synthetic_gap' ? frame.cols - 1 : undefined);
}

const joinsNextRow = (frame,row,cells,enabled) => Boolean(enabled && (frame.row_wrapped?.[row] ?? cells.wrapped));
const copyEnd = (frame,row,joined) => joined ? wrappedCopyEnd(frame,row) : frame.hard_copy_ends?.[row];

// A drag freezes its frame. Keep just the current logical line until the
// pointer leaves it, without retaining the projection in the copy snapshot.
function gridWordLine(frame, at, join, previous) {
  if (previous && previous.join === join && at >= previous.start && at < previous.end) return previous;
  const rows = admittedRows(frame.rows), cols = frame.cols;
  let first = Math.floor(at / cols), last = first;
  while (first && joinsNextRow(frame,first-1,rows[first-1],join)) first--;
  while (last+1 < rows.length && joinsNextRow(frame,last,rows[last],join)) last++;
  const start = first*cols, end = (last+1)*cols;
  const offsets = new Uint32Array(end-start+1);
  let text = '';
  for (let row=first; row<=last; row++) {
    const limit = row === last ? cols : wrappedCopyEnd(frame,row) ?? cols;
    for (let col=0; col<cols; col++) {
      const cell = col < limit ? rowCell(rows[row],col) : null;
      if (cell?.width) text += cell.style & CELL_CONCEALED ? '\n' : cell.text;
      offsets[row*cols+col-start+1] = text.length;
    }
  }
  // Repeated UTF-16 offsets skip wide tails and synthetic wrap padding.
  function head(offset) {
    let low=0,high=offsets.length-1;
    while (low<high) {
      const mid=(low+high)>>>1;
      if (offsets[mid]<=offset) low=mid+1;
      else high=mid;
    }
    return start+low-1;
  }
  return {start,end,join,wordAt(index) {
    const col=index-start;
    if (offsets[col]===offsets[col+1]) return null;
    const span=terminalWordSpan(text,offsets[col]);
    return span && {anchor:head(span.start),active:head(span.end-1)};
  }};
}

// A transcript can expose just the last two rows of a much larger canvas.
// Capture only completely visible cells. Never copy a hidden draft, the
// clipped half of a wide glyph, or padding introduced at a soft wrap.
export function visibleGridText(frame,canvas,viewport,join=true){
  if(!frame||!frame.cols||!frame.rows.length||!canvas.width||!canvas.height||
      !viewport.width||!viewport.height)return null;
  const rows=admittedRows(frame.rows);
  const w=canvas.width/frame.cols,h=canvas.height/rows.length;
  const left=Math.max(0,Math.ceil((viewport.left-canvas.left-.5)/w));
  const top=Math.max(0,Math.ceil((viewport.top-canvas.top-.5)/h));
  const right=Math.min(frame.cols,Math.floor((viewport.left+viewport.width-canvas.left+.5)/w));
  const bottom=Math.min(rows.length,Math.floor((viewport.top+viewport.height-canvas.top+.5)/h));
  if(left>=right||top>=bottom)return null;
  let text='';
  for(let i=top;i<bottom;i++){
    const cells=rows[i];
    const wrapped=join&&joinsNextRow(frame,i,cells,true);
    const end=Math.min(right,copyEnd(frame,i,wrapped)??frame.cols);
    let line='';
    for(let x=left;x<end;x++){
      const cell=rowCell(cells,x);
      if(cell.style&CELL_CONCEALED)return null;
      if(cell.width&&x+cell.width<=end)line+=cell.text;
    }
    if(wrapped&&left===0&&right===frame.cols&&i+1<bottom)text+=line;
    else text+=line.replace(/ +$/,'')+(i+1<bottom?'\n':'');
  }
  return {text:text.replace(/\n+$/,''),top,bottom,left,right};
}

function sameSelectionSource(previous,next,range,previousWraps,nextWraps,copyRowText) {
  if (!Object.isFrozen(previous) || !Object.isFrozen(next)) return false;
  const bounds = rectangleRange(next.cols,range.anchor,range.active);
  const {top,bottom,left,right} = bounds;
  const first = Math.min(range.anchor,range.active), last = Math.max(range.anchor,range.active);
  const before = admittedRows(previous.rows), after = admittedRows(next.rows);
  for (let row=top;row<=bottom;row++) {
    const cells = before[row], updated = after[row];
    if (!Object.isFrozen(cells)) return false;
    if (cells !== updated) {
      // Only exact-base patches preserve every other column. Admission
      // forbids splitting a wide pair at either edge of the patch.
      const span = !copyRowText && cellSpanForBase(updated,cells);
      if (!Object.isFrozen(updated)) return false;
      if (range.rectangle) {
        if (span && (span.first >= right || span.last <= left)) continue;
        // Whole-row updates may change only cells beside the rectangle.
        // Check the visible cells, including any wide glyph crossing an edge.
        const band = rectangleRow(cells,next.cols,bounds);
        for (let col=band.left;col<band.right;col++) {
          const a = rowCell(cells,col), b = rowCell(updated,col);
          if (!a || !b || a.width!==b.width || visibleCellText(a)!==visibleCellText(b)) return false;
        }
      } else if (!span || (row*next.cols + span.first <= last && row*next.cols + span.last > first)) return false;
    }
    if (range.rectangle || row===bottom) continue;
    const oldJoined = joinsNextRow(previous,row,cells,previousWraps);
    const newJoined = joinsNextRow(next,row,updated,nextWraps);
    if (oldJoined!==newJoined || copyEnd(previous,row,oldJoined)!==copyEnd(next,row,newJoined)) return false;
  }
  return true;
}

function selectedText(frame, range, joinWrappedRows, copyRowText) {
  const rows = admittedRows(frame.rows);
  if (range.rectangle) {
    return rectangleText(rows, frame.cols, rectangleRange(frame.cols, range.anchor, range.active), visibleCellText);
  }
  const {top, bottom, left, right} = selectionRows(frame, range, rows);
  // A drag starting inside a Codex reply excludes the two-column bullet
  // gutter. Exclude the same gutter on subsequent lines, not code indents.
  const gutter = range.copyOnSelect && left >= 2 &&
    ['•','›'].includes(rowCell(rows[top],0).text) && rowCell(rows[top],1).text === ' ';
  let text = '';
  for (let row = top; row <= bottom; row++) {
    const cells = rows[row];
    let first = row === top ? left : 0;
    if (gutter && row !== top && rowCell(cells,0).text === ' ' && rowCell(cells,1).text === ' ') first = 2;
    // Match slice's end clipping without copying row references or creating
    // the public array view of a native dense row.
    const joined = row < bottom && joinsNextRow(frame,row,cells,joinWrappedRows);
    let end = Math.min(row === bottom ? right : (copyEnd(frame,row,joined) ?? frame.cols), cells.length);
    if (range.copyOnSelect && !joined) {
      while (end > first && rowCell(cells,end-1).width === 1 && rowCell(cells,end-1).text === ' ') end--;
    }
    // A projected history row carries exact UTF-16 boundaries for its paint
    // cells. Use them even when the selected span is entirely blank padding.
    const projected = copyRowText?.(frame, row, first, end);
    if (projected !== undefined) text += projected;
    else {
      for (let column = first; column < end; column++) {
        text += visibleCellText(rowCell(cells,column));
      }
    }
    if (row < bottom && !joined) text += '\n';
  }
  return text;
}

export function installTerminalSelection({canvas, overlay, document, onFrame, onSelection, copyRowText, joinWrappedRows = () => true}) {
  let latest = null;
  let generation;
  let visible = null;
  let drag = null;
  let selection = null;
  let suppressClick = false;
  const clicks = wordClickTracker();
  // This adapter exclusively owns the overlay children. Keep their geometry
  // while new immutable frames preserve the same validated selection.
  let renderedSelection;

  function drawSelection() {
    const range = drag?.moved ? drag.range : selection?.range;
    if (!range) {
      if (renderedSelection !== null) overlay.replaceChildren();
      renderedSelection = null;
      return;
    }
    const geometry = range.rectangle
      ? rectangleRange(visible.cols, range.anchor, range.active)
      : selectionRows(visible, range);
    const {top, bottom, left, right} = geometry;
    if (renderedSelection && renderedSelection.top === top && renderedSelection.bottom === bottom &&
        renderedSelection.left === left && renderedSelection.right === right && renderedSelection.cols === visible.cols &&
        renderedSelection.rectangle === range.rectangle && (!range.rectangle || renderedSelection.frame === visible)) return;
    const rectangles = [];
    function add(row, col, rows, cols) {
      const rectangle = document.createElement('span');
      rectangle.style.left = `${col * CELL_WIDTH}px`;
      rectangle.style.top = `${row * CELL_HEIGHT}px`;
      rectangle.style.width = `${cols * CELL_WIDTH}px`;
      rectangle.style.height = `${rows * CELL_HEIGHT}px`;
      rectangles.push(rectangle);
    }
    if (range.rectangle) {
      const rows = admittedRows(visible.rows);
      for (let row = top; row <= bottom; row++) {
        const band = rectangleRow(rows[row], visible.cols, geometry);
        add(row, band.left, 1, band.right - band.left);
      }
    } else if (top === bottom) {
      add(top, left, 1, right - left);
    } else {
      add(top, left, 1, visible.cols - left);
      if (bottom > top + 1) add(top + 1, 0, bottom - top - 1, visible.cols);
      add(bottom, 0, 1, right);
    }
    overlay.replaceChildren(...rectangles);
    renderedSelection = {top,bottom,left,right,cols:visible.cols,
      rectangle: range.rectangle, frame: range.rectangle ? visible : null};
  }

  function showLatest() {
    if (latest !== visible) {
      if (selection?.range) {
        if (!latest || !sameSurface(visible,latest)) selection.range = null;
        else {
          const wraps = joinWrappedRows(latest);
          if (sameSelectionSource(visible,latest,selection.range,selection.wraps,wraps,copyRowText)) {
            if (renderedSelection?.frame === visible) renderedSelection.frame = latest;
          } else if (selectedText(latest,selection.range,wraps,copyRowText)!==selection.text) selection.range = null;
          selection.wraps = wraps;
        }
      }
      visible = latest;
      onFrame(visible);
    }
    drawSelection();
  }

  function finish(keep, cancelClick = false, release) {
    if (!drag) return;
    const {pointerId, range, moved, gesture} = drag;
    if(!keep||moved)clicks.reset();
    drag = null;
    suppressClick = moved || cancelClick;
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    if (keep && moved) {
      const wraps = joinWrappedRows(visible);
      selection = {range, wraps, text: selectedText(visible,range,wraps,copyRowText), revision: visible.revision};
      onSelection(true);
    }
    showLatest();
    if (keep && gesture && release?.isTrusted) {
      if (!moved) gesture.click();
      else if (selection?.text) gesture.copy(selection.text);
    }
  }

  function begin(event, gesture) {
    if (drag || !event.isPrimary || event.button !== 0) return;
    suppressClick = false;
    if (!visible || event.defaultPrevented || event.pointerType !== 'mouse' ||
        event.ctrlKey || event.metaKey || event.getModifierState?.('AltGraph')) return clicks.reset();
    const rectangle = Boolean(event.altKey);
    const anchor = cellAt(visible, canvas, event, false, !rectangle);
    if (anchor === null) return clicks.reset();
    const line=clicks.press(event,generation,anchor) && gridWordLine(visible,anchor,joinWrappedRows(visible));
    const word=line && line.wordAt(anchor);
    canvas.setPointerCapture(event.pointerId);
    event.preventDefault();
    if (rectangle) canvas.focus?.({preventScroll:true});
    drag = {
      pointerId: event.pointerId,
      gesture,
      generation,
      x: event.clientX,
      y: event.clientY,
      line, word, target:word, endpoint:anchor,
      range: word ? {...word,rectangle:false} : {anchor, active: anchor, rectangle},
      moved: !!word,
    };
    if (gesture) drag.range.copyOnSelect = true;
    selection = null;
    onSelection(false);
    drawSelection();
    return true;
  }
  canvas.addEventListener('pointerdown', event => begin(event));
  function update(event) {
    if (drag?.pointerId !== event.pointerId) return;
    const active = cellAt(visible, canvas, event, true, !drag.range.rectangle);
    if (active === null) return;
    const changed = active !== drag.endpoint;
    const moved = changed || Math.hypot(event.clientX - drag.x, event.clientY - drag.y) >= 3;
    if (!changed && (drag.moved || !moved)) return;
    drag.endpoint=active;
    if(drag.word){
      if(active>=drag.target.anchor&&active<=drag.target.active)return;
      drag.line=gridWordLine(visible,active,joinWrappedRows(visible),drag.line);
      const target=drag.line.wordAt(active);
      if(!target)return;
      drag.target=target;
      drag.range.anchor=Math.min(drag.word.anchor,target.anchor);
      drag.range.active=Math.max(drag.word.active,target.active);
    }else drag.range.active = active;
    drag.moved = true;
    drawSelection();
  }
  canvas.addEventListener('pointermove', update);
  canvas.addEventListener('pointerup', event => {
    if (drag?.pointerId !== event.pointerId || event.button !== 0) return;
    update(event);
    finish(true, false, event);
  });
  for (const name of ['pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(name, event => {
      if (drag?.pointerId === event.pointerId) finish(false, true);
    });
  }
  canvas.addEventListener('click', event => {
    if (!suppressClick) return;
    suppressClick = false;
    event.preventDefault();
  }, {capture: true});
  globalThis.addEventListener?.('blur', () => finish(false, true));

  return {
    begin,
    hasCopyOnSelect: () => !!selection?.range?.copyOnSelect,
    retireCopyOnSelect() {
      if (drag?.gesture || selection?.range?.copyOnSelect) this.clearSelection();
    },
    present(frame, attachmentGeneration) {
      if (visible && (!frame||!sameSurface(visible,frame)||generation!==attachmentGeneration)) clicks.reset();
      latest = frame;
      generation = attachmentGeneration;
      if (drag && drag.generation === generation && sameSurface(visible, frame)) return;
      if (drag) finish(false, true);
      else showLatest();
    },
    visibleFrame: () => visible,
    snapshot: () => selection && {text: selection.text, revision: selection.revision},
    evidenceRange: () => !selection?.range || selection.range.rectangle || !visible ? null : ({
      revision: String(visible.revision), anchor: selection.range.anchor, active: selection.range.active,
    }),
    cancelDrag: () => finish(false, true),
    clearSelection(){
      finish(false,true);
      if(!selection)return;
      selection=null;
      drawSelection();
      onSelection(false);
    },
    visibleText(viewport) {
      if(!visible||!viewport)return null;
      const box=viewport.getBoundingClientRect();
      return visibleGridText(visible,canvas.getBoundingClientRect(),{
        left:box.left+viewport.clientLeft,top:box.top+viewport.clientTop,
        width:viewport.clientWidth,height:viewport.clientHeight,
      },joinWrappedRows(visible));
    },
    refreshGeometry() {
      renderedSelection = undefined;
      drawSelection();
    },
    reset() {
      clicks.reset();
      latest = null;
      if (drag) finish(false, true);
      selection = null;
      onSelection(false);
      showLatest();
    },
  };
}
