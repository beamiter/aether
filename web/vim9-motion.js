// Presentation only. Never fabricate a Vim row or send another command from
// the animation clock. Positive offsets move text down within its own split.
const duration = 64;
const stationary = Object.freeze({offsets: new Map(), cursor: null});

function sameSplit(a, b) {
  return a && a.buffer === b.buffer && a.changedtick === b.changedtick &&
    a.leftcol === b.leftcol && a.textoff === b.textoff &&
    ['row','column','rows','columns'].every(key => a.view[key] === b.view[key]);
}

// Locate the old first *display* row in the new viewport. A fold may span
// thousands of lines, and two adjacent wrapped rows may have the same line.
function displacement(old, next) {
  const first = old.display_lines?.[0] ?? old.topline;
  const part = old.wrap_parts?.[0] ?? 0, fold = old.fold_ends?.[0] ?? 0;
  if (!first) return null;
  for (let row = 0; row < Math.min(9, next.view.rows); row++) {
    const line = next.display_lines?.length ? next.display_lines[row] : next.topline + row;
    if (line === first && (next.wrap_parts?.[row] ?? 0) === part &&
        (next.fold_ends?.[row] ?? 0) === fold) return -row;
  }
  const edge = next.overscan?.find(edge => edge.row < 0 && edge.line === first &&
    (edge.part ?? 0) === part && (edge.fold_end ?? 0) === fold);
  return edge ? -edge.row : null;
}

function covered(win, shift) {
  if (!win.native_scroll || !win.overscan || !Number.isFinite(shift) || Math.abs(shift) > 8) return false;
  for (let i = 1; i <= Math.ceil(Math.abs(shift)); i++) {
    const row = shift > 0 ? -i : win.view.rows + i - 1;
    if (!win.overscan.some(edge => edge.row === row && Array.isArray(edge.runs))) return false;
  }
  return true;
}

const eligible = frame => frame?.supported && frame.mode === 'n' && frame.windows.length &&
  !frame.completion && !frame.popups.length;

// Keep the last *painted* coordinates for retargeting and pointer inversion.
// No active clock is needed once the final, cell-aligned image is shown.
export function vimMotion(paint, allowed) {
  let frame, request = null, display = stationary, caret = null;
  const scroll = new Map();
  function clear() {
    if (request !== null) cancelAnimationFrame(request);
    request = frame = caret = null;
    scroll.clear();
    display = stationary;
  }
  function stop() {
    const moving = request !== null;
    clear();
    if (moving) paint(stationary);
  }
  function draw(force = true) {
    if (!allowed()) { stop(); return; }
    const now = performance.now(), offsets = new Map();
    const remaining = start => Math.max(0, Math.min(1, 1 - (now - start) / duration)) ** 3;
    for (const [id, {start, offset}] of scroll) {
      const left = remaining(start);
      if (!left) scroll.delete(id);
      else offsets.set(id, offset * left);
    }
    let cursor = null;
    if (caret) {
      const left = remaining(caret.start);
      if (!left) caret = null;
      else cursor = {row: frame.cursor.row + left * caret.dy, column: frame.cursor.column + left * caret.dx};
    }
    // A stationary sub-row position costs no repeated canvas paints.
    if (force || cursor || display.cursor || offsets.size !== display.offsets.size ||
        [...offsets].some(([id, value]) => display.offsets.get(id) !== value)) {
      display = {offsets, cursor};
      paint(display);
    }
    if (request === null && (scroll.size || caret)) {
      request = requestAnimationFrame(() => {
        if (!allowed()) { stop(); return; }
        request = null;
        draw(false);
      });
    }
  }
  function update(next, continuous) {
    const old = frame;
    if (!continuous || !allowed() || !eligible(next) || !old || old.window !== next.window ||
        old.rows !== next.rows || old.columns !== next.columns || old.windows.length !== next.windows.length) {
      clear();
      if (allowed() && eligible(next)) frame = next;
      paint(stationary);
      return;
    }
    const now = performance.now();
    frame = next;
    const previous = new Map(old.windows.map(win => [win.window, win]));
    const shifts = new Map();
    let moved = false;
    for (const win of next.windows) {
      const prior = previous.get(win.window);
      if (!sameSplit(prior, win)) { clear(); frame = next; paint(stationary); return; }
      if (win.topline === prior.topline && win.skipcol === prior.skipcol) {
        const pending = scroll.get(win.window);
        if (pending && covered(win, pending.offset)) shifts.set(win.window, pending);
        continue;
      }
      moved = true;
      const delta = displacement(prior, win);
      if (!delta || !prior.native_scroll) continue;
      const offset = delta + (display.offsets.get(win.window) ?? 0);
      if (offset && covered(win, offset)) {
        const start = Math.max(now, scroll.get(win.window)?.start ?? 0);
        shifts.set(win.window, {start, offset});
      }
    }
    scroll.clear();
    for (const [id, move] of shifts) scroll.set(id, move);
    const from = old.cursor, to = next.cursor;
    if (moved || scroll.size || !from?.visible || !to?.visible || from.width !== to.width ||
        from.appearance?.shape !== to.appearance?.shape || !to.appearance) caret = null;
    else if (from.column !== to.column || from.row !== to.row) {
      const pos = display.cursor ?? from;
      const dx = pos.column - to.column, dy = pos.row - to.row;
      caret = Math.abs(dx) <= 12 && Math.abs(dy) <= 4 ? {start: now, dx, dy} : null;
    }
    draw();
  }
  function precision(id, lines) {
    const win = frame?.windows.find(win => win.window === id);
    const offset = (display.offsets.get(id) ?? 0) - lines;
    if (!win || !allowed() || !covered(win, offset)) return;
    // Pixel events already include OS momentum. Follow them directly, then
    // settle any sub-row remainder once the burst and IPC have gone quiet.
    scroll.set(id, {offset, start: performance.now() + 160});
    caret = null;
    draw();
  }
  return {update, precision, stop, clear, get offsets() { return display.offsets; }};
}
