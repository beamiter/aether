import {cssColor} from './cell-colors.js';
import {acceptHistoryProjection, channelCounter, CHANNEL_RENDITION_VERSION} from './frames-v4.js';
import {CELL_HEIGHT, clearPaint, paint} from './frames.js';
import {installTerminalSelection, wrappedCopyEnd} from './terminal-selection.js';
import {terminalCellAt} from './viewport.js';

// Scrolling by less than a screen shows an archived prefix and the top of
// the frozen live frame. Each half has its own row indices and copy proofs.
function readerFrame(frame, page, start, count) {
  const rows = [...page.rows.slice(start, start + count), ...frame.rows.slice(0, frame.rows.length - count)];
  const row_wrapped = [], wrap_copy_ends = [], hard_copy_ends = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (i < count) {
      const bounds = page.offsets[start + i];
      let end = Math.min(frame.cols, bounds.length - 1);
      // A zero advance on a wide continuation still belongs to its head.
      // Zero-advance spaces are structural padding, including wide wraps.
      while (end && bounds[end] === bounds[end-1] && row[end-1].width !== 0) end--;
      row_wrapped[i] = row.wrapped;
      if (row.wrapped) wrap_copy_ends[i] = end;
      else hard_copy_ends[i] = end;
    } else {
      const live = i - count;
      row_wrapped[i] = frame.row_wrapped?.[live] ?? row.wrapped;
      wrap_copy_ends[i] = wrappedCopyEnd(frame, live);
      hard_copy_ends[i] = frame.hard_copy_ends?.[live];
    }
  }
  return {...frame, rows, revision:page.revision, cursor_visible:false, selection:undefined,
    images:{...frame.images,...page.images}, row_wrapped, wrap_copy_ends, hard_copy_ends, wrap_margins:undefined};
}

// Keep the PTY frame live underneath the reader. History requests neither
// acknowledge that frame nor send input to the foreground application.
export function installInlineHistory({canvas, viewport, getOwner, getFrame, fetchHistory, focus,
    overlay, document, onSelection = () => {}, clearLiveSelection}) {
  let owner = null;
  let oldest;
  let reader = null;
  let wheelRemainder = 0;

  const visible = () => !canvas.hidden && reader?.owner === getOwner() ? reader?.painted : null;
  const selection = overlay && typeof canvas.setPointerCapture === 'function'
    ? installTerminalSelection({
      canvas, overlay, document, onFrame() {},
      onSelection: available => onSelection(available && Boolean(selection.snapshot()?.text)),
      copyRowText(frame, row, left, right) {
        const painted = visible();
        if (!painted || painted.frame !== frame) return '';
        if (row >= painted.archived) return undefined;
        const {page, top, first} = painted;
        const bounds = page.offsets[top - first + row];
        const limit = Math.min(frame.cols, bounds.length - 1);
        return page.text.slice(bounds[Math.min(left,limit)], bounds[Math.min(right,limit)]);
      },
    }) : null;

  const pageStart = page => page.total_rows - page.offset - page.rows.length;
  const retained = source => oldest === undefined || oldest !== null && channelCounter(source.row) >= oldest;

  function reset() {
    if (reader?.painted) selection?.reset();
    reader = null;
    wheelRemainder = 0;
    if (!canvas.hidden) clearPaint(canvas);
    canvas.hidden = true;
    canvas.style.display = 'none';
  }

  async function render(current) {
    if (current.loading) return;
    current.loading = true;
    const isCurrent = () => reader === current && getOwner() === current.owner;
    try {
      while (isCurrent()) {
        const frame = current.frame;
        const height = frame.rows.length;
        const page = current.page;
        let position = {};
        if (page) {
          const first = pageStart(page);
          const retainedIndex = page.sources.findIndex(retained);
          if (retainedIndex < 0) {
            reset();
            return;
          }
          const minimum = retainedIndex ? first + retainedIndex : 0;
          current.distance = Math.min(current.distance, Math.max(0, current.edge - minimum));
          if (!current.distance) {
            reset();
            return;
          }
          const top = current.edge - current.distance;
          const end = Math.min(current.edge, top + height);
          if (top >= first && top < first + page.rows.length &&
              (end <= first + page.rows.length || current.requestedTop === top)) {
            const previous = current.painted;
            if (previous?.page === page && previous.top === top) return;
            const archived = end - top;
            const shown = readerFrame(frame, page, top - first, archived);
            // Retained rows may still use the width at which they were written.
            canvas.style.backgroundColor = cssColor(frame.rows[0][0].background);
            let retained;
            if (previous?.page === page && previous.frame.layout === frame.layout &&
                previous.frame.cols === frame.cols && previous.frame.rows.length === height) {
              const shift = top - previous.top, count = height - Math.abs(shift);
              if (shift && count > 0) retained = {
                base:previous.frame, from:Math.max(0,shift), to:Math.max(0,-shift), count,
              };
            }
            // A different viewport retires the old coordinates, even if its
            // text happens to match. Background PTY updates do not get here.
            if (previous) selection?.reset();
            else clearLiveSelection?.();
            paint(canvas, shown, undefined, retained);
            current.painted = {page,frame:shown,top,first,archived};
            canvas.hidden = false;
            canvas.style.display = 'block';
            selection?.present(shown, current.owner.generation);
            return;
          }
          if (current.requestedTop === top) {
            reset();
            return;
          }
          current.requestedTop = top;
          const painted = current.painted;
          const anchorIndex = current.oldest !== oldest && painted?.page === page
            ? Math.max(retainedIndex, painted.top - first) : retainedIndex;
          position = {anchor: page.sources[anchorIndex], shift: top - first - anchorIndex};
        }
        const requestedOldest = oldest;
        const value = await fetchHistory(current.owner, {
          frameVersion: CHANNEL_RENDITION_VERSION, compactOffsets: true, offset: 0, ...position,
        });
        if (!isCurrent()) return;
        const next = acceptHistoryProjection(value, current.owner, false, CHANNEL_RENDITION_VERSION);
        if (!next.rows.length) {
          reset();
          return;
        }
        // Once the history origin moves, indices in a fresh page are no
        // longer measured from the initial archive. Rebase only when the
        // reader requests another page, leaving the painted view untouched.
        if (page && current.oldest !== oldest) {
          const index = next.sources.findIndex(source => source.row === position.anchor.row && source.column === position.anchor.column);
          const first = pageStart(next);
          const requested = index < 0 ? 0 : index + position.shift;
          const top = first + Math.max(0, Math.min(next.rows.length - 1, requested));
          const moved = current.edge - current.distance - current.requestedTop;
          current.edge = next.total_rows;
          current.distance = Math.max(0, current.edge - top - moved);
          current.requestedTop = top;
          current.frame = getFrame() ?? frame;
        }
        current.edge ??= next.total_rows;
        current.page = next;
        current.oldest = requestedOldest;
      }
    } catch {
      if (isCurrent()) reset();
    } finally {
      current.loading = false;
    }
  }

  function ready() {
    const frame = getFrame();
    return owner !== null && owner === getOwner() &&
      frame?.session === owner.session && frame.epoch === owner.epoch;
  }

  function scroll(rows) {
    if (!ready()) return false;
    if (!rows) return true;
    if (!reader) {
      if (rows > 0) return true;
      reader = {owner, frame: getFrame(), distance: 0, loading: false};
    }
    reader.distance = Math.max(0, Math.min(reader.edge ?? Number.MAX_SAFE_INTEGER, reader.distance - rows));
    if (!reader.distance) reset();
    else void render(reader);
    return true;
  }

  const pageRows = () => Math.max(1, Math.min(getFrame()?.rows.length ?? 1,
    Math.floor(viewport.clientHeight / CELL_HEIGHT) || 1) - 1);
  viewport.addEventListener('wheel', event => {
    if (!ready() || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        !Number.isFinite(event.deltaY) || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    const delta = event.deltaY * (event.deltaMode === 1 ? 3 : event.deltaMode === 2 ? pageRows() : 1 / CELL_HEIGHT);
    if (wheelRemainder * delta < 0) wheelRemainder = 0;
    const rows = Math.trunc(wheelRemainder + delta);
    wheelRemainder += delta - rows;
    if (scroll(rows)) event.preventDefault();
  }, {capture: true, passive: false});
  canvas.addEventListener('pointerdown', event => {
    event.preventDefault();
    focus();
  });
  reset();

  return {
    active: () => reader !== null,
    visibleFrame: () => visible()?.frame,
    snapshot: () => visible() ? selection?.snapshot() : null,
    selectionText: () => visible() ? selection?.snapshot()?.text : undefined,
    refreshGeometry: () => selection?.refreshGeometry(),
    clearSelection: () => selection?.clearSelection(),
    previewPoint(event){
      const painted=reader?.painted;
      if(!painted||canvas.hidden||reader.owner!==getOwner())return null;
      const point=terminalCellAt(painted.frame,canvas,event.clientX,event.clientY);
      if(!point||point.row>=painted.archived)return null;
      const page=painted.page,row=point.row+painted.top-painted.first;
      if(!retained(page.sources[0])){
        // Reference resolution can use the earlier rows of a wrapped line.
        let start=row;
        while(start>0&&page.rows[start-1].wrapped)start--;
        if(!retained(page.sources[start]))return null;
      }
      return {frame:page,row,col:point.col};
    },
    reset,
    update(attachment, enabled, firstRetained) {
      const next = enabled ? attachment : null;
      if (owner !== next) oldest = undefined;
      if (firstRetained !== undefined) oldest = firstRetained === null ? null : channelCounter(firstRetained);
      const painted = reader?.painted;
      const source = painted?.page.sources[painted.top - painted.first];
      if (owner !== next || (reader && oldest === null) || (source && !retained(source)) ||
          (reader && reader.frame.layout !== getFrame()?.layout)) reset();
      owner = next;
    },
    page(event) {
      if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
          (event.key !== 'PageUp' && event.key !== 'PageDown')) return false;
      return scroll(event.key === 'PageUp' ? -pageRows() : pageRows());
    },
  };
}
