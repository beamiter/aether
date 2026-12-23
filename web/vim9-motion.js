// Presentation only. Never fabricate a Vim row or send another command from
// the animation clock. Positive offsets move text down within its own split.
const duration = 64;
const stationary = Object.freeze({offsets: new Map(), cursor: null});

function sameSplit(a, b) {
  return a && a.buffer === b.buffer && a.changedtick === b.changedtick &&
    a.leftcol === b.leftcol && a.textoff === b.textoff &&
    ['row','column','rows','columns'].every(key => a.view[key] === b.view[key]);
}

// A fold may span thousands of lines, and two adjacent wrapped display
// rows may share a source line. Only relocate a row with all three fields.
export function displayRow(win, row) {
  if (row < 0 || row >= win.view.rows) return win.overscan?.find(edge => edge.row === row);
  return {line: win.display_lines?.length ? win.display_lines[row] : win.topline + row,
    part: win.wrap_parts?.[row], fold_end: win.fold_ends?.[row]};
}

export function visibleRow(win, anchor, limit = win.view.rows) {
  if (!anchor?.line) return null;
  for (let row = 0; row < Math.min(limit, win.view.rows); row++) {
    const line = win.display_lines?.length ? win.display_lines[row] : win.topline + row;
    if (line === anchor.line && (win.wrap_parts?.[row] ?? 0) === (anchor.part ?? 0) &&
        (win.fold_ends?.[row] ?? 0) === (anchor.fold_end ?? 0)) return row;
  }
  return null;
}

function displacement(old, next) {
  const first = displayRow(old, 0);
  if (!first.line) return null;
  const row = visibleRow(next, first, 9);
  if (row !== null) return -row;
  const edge = next.overscan?.find(edge => edge.row < 0 && edge.line === first.line &&
    (edge.part ?? 0) === (first.part ?? 0) && (edge.fold_end ?? 0) === (first.fold_end ?? 0));
  return edge ? -edge.row : null;
}

// Only use contiguous source rows that Vim actually sampled. A held
// selection keeps its last image when Visual mode turns off wheel input.
function bounded(win, shift, held) {
  if ((!win.native_scroll && !(held && win.native_pointer)) || !win.overscan ||
      !Number.isFinite(shift)) return 0;
  const sign = Math.sign(shift), distance = Math.min(8, Math.abs(shift));
  for (let i = 1; i <= Math.ceil(distance); i++) {
    const row = shift > 0 ? -i : win.view.rows + i - 1;
    if (!win.overscan.some(edge => edge.row === row && Array.isArray(edge.runs))) return sign * (i - 1);
  }
  return sign * distance;
}

const eligible = (frame, held) => frame?.supported && frame.windows.length &&
  !frame.completion && !frame.popups.length &&
  (frame.mode === 'n' || frame.mode === 'i' || (held && frame.mode === 'v'));

// Keep the last *painted* coordinates for retargeting and pointer inversion.
// Pixel offsets are positions. Only discrete steps need a running clock.
export function vimMotion(paint, allowed, animate = () => true) {
  let frame, request = null, display = stationary, caret = null, held = null;
  const scroll = new Map();
  function clear() {
    if (request !== null) cancelAnimationFrame(request);
    request = frame = caret = held = null;
    scroll.clear();
    display = stationary;
  }
  function stop() {
    const moving = display.cursor || display.offsets.size;
    const old = frame;
    clear();
    if (eligible(old, null)) frame = old;
    if (moving) paint(stationary);
  }
  function draw() {
    if (!allowed()) { stop(); return; }
    const now = performance.now(), offsets = new Map();
    const remaining = start => Math.max(0, Math.min(1, 1 - (now - start) / duration)) ** 3;
    let ticking = false;
    for (const [id, {start, offset}] of scroll) {
      const direct = start === null;
      const left = direct ? 1 : animate() ? remaining(start) : 0;
      if (!left || !offset) scroll.delete(id);
      else {
        offsets.set(id, offset * left);
        if (!direct) ticking = true;
      }
    }
    let cursor = null;
    if (caret) {
      const left = animate() ? remaining(caret.start) : 0;
      if (!left) caret = null;
      else {
        // Paint and IME apply the split translation afterwards. Keep the
        // caret still on screen if j/k scrolls the text at 'scrolloff'.
        cursor = {row: frame.cursor.row + left * caret.dy - (offsets.get(frame.window) ?? 0),
          column: frame.cursor.column + left * caret.dx};
      }
    }
    display = {offsets, cursor};
    paint(display);
    if (request === null && (ticking || caret)) {
      request = requestAnimationFrame(() => { request = null; draw(); });
    } else if (request !== null && !ticking && !caret) {
      cancelAnimationFrame(request);
      request = null;
    }
  }
  function update(next, continuous) {
    const old = frame;
    if (!continuous || !allowed() || !eligible(next, held) || !old ||
        (old.window !== next.window && held !== next.window) ||
        (old.mode !== next.mode && !held) ||
        old.rows !== next.rows || old.columns !== next.columns || old.windows.length !== next.windows.length) {
      clear();
      if (allowed() && eligible(next, null)) frame = next;
      paint(stationary);
      return;
    }
    const now = performance.now();
    frame = next;
    const previous = new Map(old.windows.map(win => [win.window, win]));
    const shifts = new Map();
    let stepped = false, jump = false;
    for (const win of next.windows) {
      const id = win.window, prior = previous.get(id);
      if (!sameSplit(prior, win)) { clear(); frame = next; paint(stationary); return; }
      const pending = scroll.get(id);
      const ack = win.scroll_ack !== prior.scroll_ack;
      const moved = win.topline !== prior.topline || win.skipcol !== prior.skipcol;
      if (!moved) {
        if (pending && bounded(win, pending.offset, held === id) === pending.offset &&
            !(ack && win.scroll_rows === 0)) shifts.set(id, pending);
        continue;
      }
      // Vim advances the selection itself at a captured edge. Never offset
      // the replacement image by the row that just left this split.
      if (held) continue;
      const delta = displacement(prior, win);
      const direct = pending?.start === null;
      const offset = delta + (display.offsets.get(id) ?? 0);
      const fits = delta && prior.native_scroll && bounded(win, offset, false) === offset;
      if (id === next.window) {
        stepped = !!fits && !ack && !direct;
        jump = !stepped;
      }
      if (fits && offset && (direct || (animate() && next.mode === 'n'))) {
        shifts.set(id, {start: direct ? null : now, offset});
      }
    }
    scroll.clear();
    for (const [id, move] of shifts) scroll.set(id, move);
    const from = old.cursor, to = next.cursor;
    if (held || jump || !animate() || next.mode !== 'n' ||
        scroll.get(next.window)?.start === null || !from?.visible || !to?.visible ||
        from.width !== to.width || from.appearance?.shape !== to.appearance?.shape || !to.appearance) caret = null;
    else if (stepped || from.column !== to.column || from.row !== to.row) {
      const pos = display.cursor ?? from;
      const dx = pos.column - to.column, dy = pos.row + (display.offsets.get(old.window) ?? 0) - to.row;
      caret = Math.abs(dx) <= 12 && Math.abs(dy) <= 4 ? {start: now, dx, dy} : null;
    }
    draw();
  }
  function precision(id, lines) {
    const win = frame?.windows.find(win => win.window === id);
    if (!win || held || !allowed()) return;
    const offset = bounded(win, (display.offsets.get(id) ?? 0) - lines, false);
    if (offset === (display.offsets.get(id) ?? 0) && !scroll.has(id)) return;
    scroll.set(id, {offset, start: null});
    caret = null;
    draw();
  }
  function capture(id) {
    held = id;
    const offset = display.offsets.get(id);
    scroll.clear();
    if (offset) scroll.set(id, {offset, start: null});
    caret = null;
    if (frame) draw();
  }
  function release() {
    if (!held) return;
    held = null;
    if (display.offsets.size) {
      for (const move of scroll.values()) move.start = performance.now();
      draw();
    }
  }
  // Only navigation may inherit a partial row. Convert the painted position
  // into a short settling animation, not another scroll request. The next
  // Vim frame retargets both the text and caret from that exact image.
  function interrupt(navigation = false) {
    if (held) { stop(); return; }
    const active = scroll.get(frame?.window);
    if (navigation && frame?.mode === 'n' && active?.start === null && animate()) {
      active.start = performance.now();
      draw();
    } else if ([...scroll.values()].some(move => move.start === null)) stop();
  }
  return {update, precision, capture, release, interrupt, stop, clear, get offsets() { return display.offsets; }};
}
