import {cssColor} from './cell-colors.js';
import {acceptHistoryProjection, channelCounter, CHANNEL_RENDITION_VERSION, historySourceIndex} from './frames-v4.js';
import {CELL_HEIGHT, clearPaint, paint} from './frames.js';
import {MAX_LOCAL_SHELLS} from './local-layout.js';
import {installTerminalSelection, visibleCellText, wrappedCopyEnd} from './terminal-selection.js';
import {terminalCellAt} from './viewport.js';

// Arithmetic at a row boundary must not manufacture an extra painted row.
const snapRow = value => Math.abs(value - Math.round(value)) < 1e-12 ? Math.round(value) : value;

// A fractional viewport paints one extra row and translates both the canvas
// and its selection overlay by the same pixel offset. Pointer coordinates use
// the transformed canvas rectangle, including its extra row.
// Scrolling by less than a screen shows an archived prefix and the top of
// the frozen live frame. Each half has its own row indices and copy proofs.
function readerFrame(frame, page, start, count, height = frame.rows.length) {
  const rows = [...page.rows.slice(start, start + count), ...frame.rows.slice(0, height - count)];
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
    overlay, document, onSelection = () => {}, clearLiveSelection, getWindowBackend = () => null}) {
  let owner = null;
  let scope = null;
  const parked = new Map();
  let oldest;
  let reader = null;
  const surface = canvas.parentElement;
  let surfaceOverflow;
  let notice;
  function showNotice(rows, boundary) {
    if (rows === undefined) {
      notice?.remove();
      notice = undefined;
      return;
    }
    if (!surface || !document) return;
    const cellHeight = `var(--terminal-cell-height, ${CELL_HEIGHT}px)`;
    if (!notice) {
      // Cover the live grid behind the shorter canvas. Keep this message
      // outside the selectable rows and don't let clicks reach the PTY.
      notice = document.createElement('div');
      notice.setAttribute('role', 'status');
      notice.addEventListener('pointerdown', event => event.preventDefault());
      Object.assign(notice.style, {
        position:'absolute', inset:'0', zIndex:'1', boxSizing:'border-box',
        background:'var(--terminal-canvas-bg, #111820)', color:'var(--muted, #a4b5cd)',
        textAlign:'center', overflow:'hidden', userSelect:'none', whiteSpace:'nowrap', textOverflow:'ellipsis',
        fontSize:`min(1rem, calc(.8 * ${cellHeight}))`, lineHeight:cellHeight,
      });
      surface.insertBefore(notice, canvas);
    }
    const message = boundary ? `Snapshots may overlap after row ${boundary}.` : 'Partial history page. Scroll to read more.';
    if (notice.textContent !== message) notice.textContent = message;
    notice.style.paddingTop = `calc(${rows} * ${cellHeight})`;
  }
  let motion = null;
  function stopMotion() {
    if (motion) globalThis.cancelAnimationFrame?.(motion.id);
    motion = null;
  }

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
        const index = top - first + row;
        const bounds = page.offsets[index];
        const end = Math.min(right, frame.cols, bounds.length - 1);
        // Nonempty offsets match the admitted cell text exactly. Skip
        // structural padding without copying hidden text from the archive.
        let text = '';
        for (let col = left; col < end; col++) {
          if (bounds[col] !== bounds[col+1]) text += visibleCellText(page.rows[index][col]);
        }
        return text;
      },
    }) : null;

  const pageStart = page => page.total_rows - page.offset - page.rows.length;
  const retained = source => oldest === undefined || oldest !== null && channelCounter(source.row) >= oldest;

  function readingPosition() {
    if (!scope || !reader) return null;
    if (reader.resume) return reader.resume;
    const painted = reader.painted;
    return painted && {source:painted.page.sources[painted.top - painted.first], offset:painted.fraction};
  }

  function forget(attachment) {
    if (attachment && parked.get(attachment.session)?.epoch === attachment.epoch)
      parked.delete(attachment.session);
  }

  function park() {
    const position = readingPosition();
    if (position) {
      // Only the source and scalar identities survive a tab change. Never
      // keep old output, selection text, images or an input attachment.
      const {session, epoch, generation} = owner;
      parked.delete(session);
      parked.set(session, {epoch, generation, scope, position});
      if (parked.size > MAX_LOCAL_SHELLS) parked.delete(parked.keys().next().value);
    }
    reset();
  }

  function takePosition(attachment, localScope) {
    if (!attachment || !parked.size) return;
    const saved = parked.get(attachment.session);
    if (!saved) return;
    parked.delete(attachment.session);
    // Returning after a failed switch can reuse the current generation.
    if (saved.epoch === attachment.epoch && saved.generation <= attachment.generation && saved.scope === localScope)
      return saved.position;
  }

  function reset() {
    // Every typed key returns to the live frame. Once there, leave the
    // hidden canvas and overlay alone. A pending page can still own the
    // reader before its first paint and must be retired even while hidden.
    if (!reader && !motion && surfaceOverflow === undefined &&
        canvas.hidden && canvas.style.display === 'none') return;
    stopMotion();
    if (reader?.painted) selection?.reset();
    if (reader?.loading) reader.loading.candidate = undefined;
    reader = null;
    showNotice();
    if (surfaceOverflow !== undefined) {
      surface.style.overflow = surfaceOverflow;
      surfaceOverflow = undefined;
    }
    canvas.style.transform = '';
    canvas.style.clipPath = '';
    if (overlay?.style) Object.assign(overlay.style, {transform:'',height:'',clipPath:''});
    if (!canvas.hidden) clearPaint(canvas);
    canvas.hidden = true;
    canvas.style.display = 'none';
  }

  async function render(current) {
    if (current.loading && !current.painted) return;
    const isCurrent = () => reader === current && getOwner() === current.owner;
    try {
      while (isCurrent()) {
        const frame = current.frame;
        const height = frame.rows.length;
        const page = current.page;
        let position = current.resume ? {anchor:current.resume.source, shift:0} : {};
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
          const top = current.edge - Math.ceil(current.distance);
          const offset = Math.ceil(current.distance) - current.distance;
          const wanted = height + Number(offset > 0);
          const end = Math.min(current.edge, top + wanted);
          const limit = first + page.rows.length;
          if (top >= first && top < limit &&
              (end <= limit || !current.loading && current.requestedTop === top)) {
            // A reversal into the cached rows doesn't depend on the remote read.
            if (current.loading) current.loading.retired = true;
            const previous = current.painted;
            if (surface?.style && surfaceOverflow === undefined) {
              surfaceOverflow = surface.style.overflow;
              surface.style.overflow = 'clip';
            }
            // Even an exact request can return fewer rows than the viewport.
            // A full 128-row page may lack just the extra fractional row.
            const archived = Math.min(end, limit) - top;
            // Reserve one line for a mismatch only if both snapshots will
            // remain visible. Never cover a cell or hide the last live row.
            const warn = current.unpaired && archived < height - 1 && end <= limit;
            const displayed = height - Number(warn);
            const shownHeight = end > limit ? archived : wanted - Number(warn);
            const fraction = shownHeight === displayed ? 0 : offset;
            const translate = -fraction * CELL_HEIGHT;
            if (warn) showNotice(displayed, archived);
            else showNotice(shownHeight < height ? shownHeight - fraction : undefined);
            canvas.style.transform = `translateY(${translate}px)`;
            // The extra raster row must not grow the native scroll range or
            // paint over the composer below the original terminal surface.
            canvas.style.clipPath = fraction > 0
              ? `inset(${-translate}px 0 ${shownHeight > displayed ? CELL_HEIGHT + translate : 0}px 0)` : '';
            if (overlay?.style) Object.assign(overlay.style, {
              transform:canvas.style.transform, clipPath:canvas.style.clipPath,
              height:`${shownHeight * CELL_HEIGHT}px`,
            });
            if (previous?.page === page && previous.top === top && previous.frame.rows.length === shownHeight) {
              previous.fraction = fraction;
              return;
            }
            const shown = readerFrame(frame, page, top - first, archived, shownHeight);
            if (current.unpaired && archived < shownHeight) shown.row_wrapped[archived - 1] = false;
            // Retained rows may still use the width at which they were written.
            canvas.style.backgroundColor = cssColor(frame.rows[0][0].background);
            let retained;
            if (previous?.page === page && previous.frame.layout === frame.layout &&
                previous.frame.cols === frame.cols && previous.frame.rows.length === shownHeight) {
              const shift = top - previous.top, count = shownHeight - Math.abs(shift);
              if (shift && count > 0) retained = {
                base:previous.frame, from:Math.max(0,shift), to:Math.max(0,-shift), count,
              };
            }
            // A different viewport retires the old coordinates, even if its
            // text happens to match. Background PTY updates do not get here.
            if (previous) selection?.reset();
            else clearLiveSelection?.();
            paint(canvas, shown, undefined, retained);
            current.painted = {page,frame:shown,top,first,archived,fraction};
            canvas.hidden = false;
            canvas.style.display = 'block';
            selection?.present(shown, current.owner.generation);
            return;
          }
          if (current.loading) return;
          // Leave room on both sides of an upward scroll. Anchoring the
          // first requested row at the top would fetch a page per wheel row.
          const spare = Math.floor((page.rows.length - wanted) / 2);
          const reserve = top < first && first - top <= spare && current.oldest === oldest ? spare : 0;
          const start = Math.max(0, top - reserve);
          if (current.requestedTop === start) {
            reset();
            return;
          }
          current.requestedTop = start;
          const painted = current.painted;
          const anchorIndex = current.oldest !== oldest && painted?.page === page
            ? Math.max(retainedIndex, painted.top - first) : retainedIndex;
          position = {anchor: page.sources[anchorIndex], shift: current.requestedTop - first - anchorIndex};
        }
        const requestedOldest = oldest;
        const request = current.loading = {};
        let value;
        try {
          value = await fetchHistory(current.owner, {
            frameVersion: CHANNEL_RENDITION_VERSION, compactOffsets: true, offset: 0, ...position,
          });
        } catch (error) {
          if (!request.retired) throw error;
        } finally {
          current.loading = false;
        }
        if (!isCurrent()) return;
        if (request.retired) {
          current.requestedTop = undefined;
          continue;
        }
        // A resize drag may deliver multiple layouts while the request is
        // outstanding. Only fetch the latest one after this reply.
        if (current.resume && frame !== current.frame) continue;
        const next = acceptHistoryProjection(value, current.owner, false, CHANNEL_RENDITION_VERSION);
        if (!next.rows.length) {
          reset();
          return;
        }
        if (current.resume) {
          const {source, offset} = current.resume;
          const index = historySourceIndex(next.sources, source);
          if (index < 0 || !retained(source) || !retained(next.sources[index])) {
            reset();
            return;
          }
          current.resume = null;
          current.distance = snapRow(next.total_rows - pageStart(next) - index - offset);
          if (current.distance <= 0) {
            reset();
            return;
          }
        }
        // Once the history origin moves, indices in a fresh page are no
        // longer measured from the initial archive. Rebase only when the
        // reader requests another page, leaving the painted view untouched.
        if (page && current.oldest !== oldest) {
          const index = next.sources.findIndex(source => source.row === position.anchor.row && source.column === position.anchor.column);
          const first = pageStart(next);
          const requested = index < 0 ? 0 : index + position.shift;
          // Pruning may clip the reserved rows. Reapply the exact
          // scroll distance before clamping at the retained edge.
          const top = first + Math.min(next.rows.length - 1, requested);
          const moved = current.edge - current.distance - current.requestedTop;
          current.distance = Math.max(0, next.total_rows - top - moved);
          current.requestedTop = top;
        }
        if (!page || current.oldest !== oldest) {
          // The archive and live frame share a terminal revision. A request
          // queued behind new output can include the old frame's first rows.
          // Conversely, the live frame may have advanced after capture.
          current.edge = next.total_rows;
          if (frame.revision !== next.revision) {
            const live = request.candidate?.revision === next.revision ? request.candidate : getFrame();
            if (live?.revision === next.revision && live.layout === frame.layout &&
                live.session === current.owner.session && live.epoch === current.owner.epoch) current.frame = live;
          }
          // A coalesced update may have skipped the exact frame. Never
          // join a soft wrap from a newer archive to an older frozen row.
          current.unpaired = typeof current.frame.revision === 'string' &&
            channelCounter(current.frame.revision) < channelCounter(next.revision);
        }
        current.page = next;
        current.oldest = requestedOldest;
      }
    } catch {
      if (isCurrent()) reset();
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
    if (reader.resume) {
      // Paging during a reflow is relative to the bookmarked row.
      reader.resume.offset += rows;
      return true;
    }
    reader.distance = snapRow(Math.max(0, Math.min(reader.edge ?? Number.MAX_SAFE_INTEGER, reader.distance - rows)));
    if (!reader.distance) reset();
    else void render(reader);
    return true;
  }

  function animate(rows) {
    if (document?.hidden) { stopMotion(); return false; }
    if (typeof globalThis.requestAnimationFrame !== 'function' ||
        globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      stopMotion();
      return scroll(rows);
    }
    if (!ready()) return false;
    if (!rows || (!reader && rows > 0 && !motion)) return true;
    if (motion && Math.sign(motion.remaining) !== Math.sign(rows)) stopMotion();
    if (motion) { motion.remaining += rows; return true; }

    // Solve the same critically damped response as the native canvas. A
    // discrete notch starts in this input turn, so the first history request
    // can overlap the wait for the browser's next animation callback.
    const current = motion = {
      remaining:rows, velocity:0, time:performance.now(), id:null,
    };
    function tick(time) {
      if (motion !== current) return;
      if (document?.hidden || getOwner() !== owner) { stopMotion(); return; }
      const dt = Math.max(0, (time - current.time) / 1000);
      current.time = Math.max(current.time, time);
      const rate = 32;
      const decay = dt > 0.25 ? 0 : Math.exp(-rate * dt);
      const coefficient = rate * current.remaining - current.velocity;
      const next = (current.remaining + coefficient * dt) * decay;
      current.velocity = (current.velocity + rate * coefficient * dt) * decay;
      const done = Math.abs(next * CELL_HEIGHT) < 0.05 &&
        Math.abs(current.velocity * CELL_HEIGHT) < 0.5;
      const step = current.remaining - (done ? 0 : next);
      current.remaining = done ? 0 : next;
      if (!scroll(step)) { stopMotion(); return; }
      if (motion !== current) return;
      if (done || (rows < 0 && reader?.distance === reader?.edge)) motion = null;
      else current.id = globalThis.requestAnimationFrame(tick);
    }
    // Count this interval once. Earlier queued refresh timestamps cannot
    // rewind the clock or add a second artificial step.
    tick(current.time + 1000 / 120);
    return true;
  }

  const pageRows = () => Math.max(1, Math.min(getFrame()?.rows.length ?? 1,
    Math.floor(viewport.clientHeight / CELL_HEIGHT) || 1) - 1);
  viewport.addEventListener('wheel', event => {
    if (!ready() || event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
        !Number.isFinite(event.deltaY) || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
    // WebKitGTK on Wayland converts ten logical finger pixels to a
    // 40-CSS-pixel delta, with the legacy axis rounded to -3 * deltaY.
    // A discrete notch also reports 120, but carries a different pixel
    // distance. Only undo the conversion on matching native events.
    const legacy = event.wheelDeltaY ?? event.wheelDelta;
    const finger = event.deltaMode === 0 && event.isTrusted === true &&
      getWindowBackend() === 'wayland' && Number.isFinite(legacy) &&
      Math.abs(legacy + 3 * event.deltaY) <= 0.5;
    const pixels = finger ? event.deltaY / 4 : event.deltaY;
    const delta = pixels * (event.deltaMode === 1 ? 3 : event.deltaMode === 2 ? pageRows() : 1 / CELL_HEIGHT);
    const discrete = !finger && (event.deltaMode !== 0 || Math.abs(legacy) === 120);
    if (!discrete) stopMotion();
    if ((discrete ? animate(delta) : scroll(delta))) event.preventDefault();
  }, {capture: true, passive: false});
  canvas.addEventListener('pointerdown', event => {
    stopMotion();
    if (reader?.loading && reader.painted) {
      // A drag owns the displayed rows, including their subpixel offset.
      const {top, fraction} = reader.painted;
      reader.distance = reader.edge - top - fraction;
      reader.loading.retired = true;
    }
    event.preventDefault();
    focus();
  });
  document?.addEventListener?.('visibilitychange', () => {
    if (document.hidden) stopMotion();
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
    park,
    forget,
    reset() {
      // A key can arrive after the tab attaches but before its first status.
      if (parked.size) forget(getOwner());
      reset();
    },
    update(attachment, enabled, firstRetained, localScope = null) {
      const next = enabled ? attachment : null;
      if (owner !== next) oldest = undefined;
      if (firstRetained !== undefined) oldest = firstRetained === null ? null : channelCounter(firstRetained);
      const painted = reader?.painted;
      const source = reader?.resume?.source ?? painted?.page.sources[painted.top - painted.first];
      let resume = takePosition(attachment, localScope);
      if (owner !== next || scope !== localScope || (reader && oldest === null) || (source && !retained(source))) {
        reset();
      } else if (reader) {
        const live = getFrame();
        if (reader.frame.layout !== live?.layout) {
          if (reader.resume && ready()) {
            reader.frame = live;
            if (reader.loading) reader.loading.candidate = undefined;
          } else {
            resume = readingPosition();
            reset();
          }
        } else if (reader.loading && !reader.page && !reader.loading.candidate &&
            live?.session === owner.session && live.epoch === owner.epoch &&
            live.revision !== reader.frame.revision && !Object.keys(live.images ?? {}).length) {
          // The first frame after the wheel event may itself be superseded
          // before the archive reply. Keep at most one image-free candidate
          // on this request and admit it only by an exact revision match.
          reader.loading.candidate = live;
        }
      }
      owner = next;
      scope = localScope;
      if (resume && oldest != null && ready() && retained(resume.source)) {
        reader = {owner, frame:getFrame(), distance:0, resume, loading:false};
        void render(reader);
      }
    },
    page(event) {
      if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
          (event.key !== 'PageUp' && event.key !== 'PageDown')) return false;
      stopMotion();
      return scroll(event.key === 'PageUp' ? -pageRows() : pageRows());
    },
  };
}
