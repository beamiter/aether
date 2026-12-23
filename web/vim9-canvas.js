// This layer paints Vim-owned buffer runs over the live terminal surface.
// Scrollbars, status rows and fallback painting belong to the PTY view.
const MAX_BACKING_PIXELS = 16 * 1024 * 1024;
// These providers reserve padding on every edge. Other popups can have
// border glyphs in the very first/last cell and retain their square clips.
const CARD_KINDS = new Set(['hover', 'signature', 'diagnostic', 'completion_documentation', 'picker']);
const incompletePaints = new WeakSet();
const rgb = (color, fallback) => Number.isInteger(color) && color >= 0 && color <= 0xffffff
  ? `#${color.toString(16).padStart(6, '0')}` : fallback;
const integerAtLeast = (value, minimum) => Number.isSafeInteger(value) && value >= minimum;

export function canPaintVim9(frame, metrics, terminal) {
  if (!frame?.supported || !metrics || !terminal || frame.rows !== terminal.rows.length ||
      frame.columns !== terminal.cols || !integerAtLeast(frame.revision, 1) ||
      !Array.isArray(frame.popups) || frame.popups.length > 8 || !Array.isArray(frame.windows) || frame.windows.length > 16 ||
      !Array.isArray(frame.runs) || frame.runs.length > 32768 ||
      ![metrics.origin_x, metrics.origin_y, metrics.cell_width, metrics.line_height].every(Number.isFinite) ||
      metrics.origin_x < 0 || metrics.origin_y < 0 || metrics.cell_width <= 0 || metrics.cell_width > 64 ||
      metrics.line_height <= 0 || metrics.line_height > 64) return false;
  const validRect = rect => !!rect && integerAtLeast(rect.row, 0) && integerAtLeast(rect.column, 0) &&
    integerAtLeast(rect.rows, 1) && integerAtLeast(rect.columns, 1) &&
    rect.row + rect.rows <= frame.rows && rect.column + rect.columns <= frame.columns;
  const validWindow = window => {
    if (!validRect(window?.view)) return false;
    const {view, indent_guides: guides, textoff = 0} = window;
    return guides === undefined || (Array.isArray(guides) && guides.length <= 256 &&
      integerAtLeast(textoff, 0) && textoff <= view.columns && guides.every(guide =>
        integerAtLeast(guide?.row, -8) && integerAtLeast(guide.rows, 1) &&
        guide.row + guide.rows <= view.rows + 8 &&
        integerAtLeast(guide.column, view.column + textoff) && guide.column < view.column + view.columns &&
        integerAtLeast(guide.color, 0) && guide.color <= 0xffffff &&
        typeof guide.active === 'boolean' && (!guide.active || window.window === frame.window)));
  };
  const validOverlay = overlay => validRect(overlay?.view) && Array.isArray(overlay.runs) &&
    overlay.runs.length <= 4096 && overlay.runs.every(run => typeof run?.text === 'string' &&
      integerAtLeast(run.row, overlay.view.row) && run.row < overlay.view.row + overlay.view.rows &&
      integerAtLeast(run.column, overlay.view.column) && integerAtLeast(run.cells, 1) &&
      run.column + run.cells <= overlay.view.column + overlay.view.columns);
  return (frame.windows.length ? frame.windows.every(validWindow) : validRect(frame.view)) &&
    (!frame.completion || validOverlay(frame.completion)) &&
    frame.popups.every(popup => validOverlay(popup) && integerAtLeast(popup.id, 1) &&
      integerAtLeast(popup.zindex, 1) && popup.zindex <= 32000);
}

function colors(style, inherit) {
  const foreground = rgb(style.foreground, inherit.foreground);
  const background = rgb(style.background, inherit.background);
  return style.reverse ? {foreground: background, background: foreground} : {foreground, background};
}

export function paintVim9(canvas, frame, metrics, dpr = globalThis.devicePixelRatio || 1, options) {
  const {origin_x: left, origin_y: top, cell_width: cell, line_height: line} = metrics;
  const width = left + frame.columns * cell, height = top + frame.rows * line;
  const scale = Math.min(Number.isFinite(dpr) && dpr > 0 ? dpr : 1, 4, Math.sqrt(MAX_BACKING_PIXELS / (width * height)));
  const backingWidth = Math.max(1, Math.floor(width * scale));
  const backingHeight = Math.max(1, Math.floor(height * scale));
  const resized = canvas.width !== backingWidth || canvas.height !== backingHeight;
  const recovering = incompletePaints.has(canvas);
  const cssWidth = `${width}px`, cssHeight = `${height}px`;
  incompletePaints.add(canvas);
  if (resized) {
    canvas.width = backingWidth;
    canvas.height = backingHeight;
    canvas.style.width = cssWidth;
    canvas.style.height = cssHeight;
  } else {
    // A backing reset recovers the saved clips of an interrupted draw.
    if (recovering) canvas.width = backingWidth;
    if (canvas.style.width !== cssWidth) canvas.style.width = cssWidth;
    if (canvas.style.height !== cssHeight) canvas.style.height = cssHeight;
  }
  const context = canvas.getContext('2d');
  if (!context) throw Error('Vim buffer canvas unavailable.');
  // A backing reset already clears the pixels outside Vim's windows.
  if (!resized && !recovering) {
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, backingWidth, backingHeight);
    context.globalAlpha = 1;
    context.globalCompositeOperation = 'source-over';
  }
  context.setTransform(scale, 0, 0, scale, 0, 0);
  const base = colors(frame.default_style || {}, {foreground: '#d7e0e9', background: '#131a21'});
  const rectangles = frame.windows.length ? frame.windows.map(window => window.view) : [frame.view];
  const x = column => left + column * cell;
  const y = row => top + row * line;
  context.save();
  context.beginPath();
  for (const view of rectangles) context.rect(x(view.column), y(view.row), view.columns * cell, view.rows * line);
  context.clip();
  context.fillStyle = base.background;
  context.fillRect(0, 0, width, height);
  // Only our owned, integer-aligned base window layer proves opaque coverage.
  // Overlay layers keep their original ordering and complete background pass.
  const baseCoverage = options?.ownedOpaqueContext === true && frame.supported === true &&
    Number.isFinite(dpr) && Number.isInteger(dpr) && dpr > 0 && scale === dpr &&
    [left*scale,top*scale,cell*scale,line*scale,width*scale,height*scale].every(Number.isInteger) &&
    context.globalAlpha === 1 && context.globalCompositeOperation === 'source-over' &&
    (!context.filter || context.filter === 'none') && !context.shadowBlur && !context.shadowOffsetX && !context.shadowOffsetY &&
    rectangles.every(view=>[view.row,view.column,view.rows,view.columns].every(Number.isInteger)) &&
    frame.runs.every(run=>Number.isInteger(run.row) && run.row >= 0 && run.row < frame.rows &&
      Number.isInteger(run.column) && run.column >= 0 && Number.isInteger(run.cells) && run.cells > 0 &&
      run.column+run.cells <= frame.columns);
  const cursor = frame.cursor;
  function paintRun(run, inherit, text, altered, caret) {
    const style = run.style || {};
    const palette = caret ?? colors(style, inherit);
    const startX = x(run.column), startY = y(run.row), runWidth = run.cells * cell;
    if (!text) {
      if (altered) {
        const end = altered.get(run.row) ?? 0;
        if (palette.background === inherit.background && run.column >= end) return;
        if (palette.background !== inherit.background) altered.set(run.row,Math.max(end,run.column+run.cells));
      }
      context.fillStyle = palette.background;
      context.fillRect(startX, startY, runWidth, line);
      return;
    }
    context.fillStyle = palette.foreground;
    context.font = `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${options?.font ?? `${line * .75}px monospace`}`;
    if (run.text.length === run.cells && /^[\x20-\x7e]+$/.test(run.text)) {
      // Limit a block caret repaint to its own glyph even in a long ASCII run.
      const start = caret ? cursor.column - run.column : 0;
      const end = caret ? Math.min(run.cells, start + cursor.width) : run.cells;
      for (let index = start; index < end; index++) {
        // Background and whole-run decorations are painted separately.
        if (run.text[index] !== ' ') {
          context.fillText(run.text[index], startX + index * cell, startY + line / 2, cell);
        }
      }
    } else {
      context.fillText(run.text, startX, startY + line / 2, runWidth);
    }
    const lineWidth = Math.max(1 / scale, 1);
    if (style.undercurl) {
      context.strokeStyle = rgb(style.special, palette.foreground);
      context.lineWidth = lineWidth;
      context.beginPath();
      // Anchor the wave to the grid so adjacent highlight runs join smoothly.
      const baseline = startY + line - 3;
      const period = Math.max(4, cell / 2);
      for (let offset = 0; offset <= Math.ceil(runWidth); offset++) {
        const distance = Math.min(offset, runWidth);
        const waveY = baseline + Math.sin((run.column * cell + distance) * 2 * Math.PI / period);
        if (offset === 0) context.moveTo(startX, waveY);
        else context.lineTo(startX + distance, waveY);
      }
      context.stroke();
    } else if (style.underline) {
      context.fillStyle = rgb(style.special, palette.foreground);
      context.fillRect(startX, startY + line - 3, runWidth, lineWidth);
    }
    if (style.strikethrough) {
      context.fillStyle = palette.foreground;
      context.fillRect(startX, startY + line / 2, runWidth, lineWidth);
    }
  }
  function paintRuns(runs, inherit, covered = false) {
    // Track only the furthest non-base paint on each row. A default run beyond
    // it cannot erase earlier styling; possible overlaps keep their full fill.
    const altered = covered ? new Map() : null;
    context.textBaseline = 'middle';
    for (const run of runs) paintRun(run, inherit, false, altered);
    for (const run of runs) paintRun(run, inherit, true);
  }
  paintRuns(frame.runs, base, baseCoverage);
  // Margins travel with each split. Clip signed rows against their own
  // viewport before drawing so an overscan row never enters a sibling.
  function paintGuides({view, indent_guides: guides}) {
    if (!guides?.length) return;
    for (const guide of guides) {
      const first = Math.max(0, guide.row), end = Math.min(view.rows, guide.row + guide.rows);
      if (end <= first) continue;
      const pixels = guide.active ? Math.max(1, Math.round(1.5 * scale)) : 1;
      const thickness = Math.min(cell, pixels / scale);
      const start = Math.round(x(guide.column + .5) * scale - pixels / 2) / scale;
      context.fillStyle = rgb(guide.color, base.foreground);
      context.fillRect(Math.max(x(guide.column), Math.min(start, x(guide.column + 1) - thickness)),
        y(view.row + first), thickness, (end - first) * line);
    }
  }
  if (frame.supported) frame.windows.forEach(paintGuides);
  if (cursor?.visible) {
    const startX = x(cursor.column), startY = y(cursor.row), cursorWidth = Math.max(1, cursor.width) * cell;
    const appearance = cursor.appearance;
    // Vim sends row fills first and the final syntax/Visual style last.
    // Preserve that order, including a blank cell at the end of a line.
    const under = appearance && frame.runs.findLast(run =>
      (!frame.windows.length || run.window === frame.window) && run.row === cursor.row &&
      run.column <= cursor.column && cursor.column < run.column + run.cells);
    const caret = colors(appearance?.style ?? {reverse: true}, colors(under?.style ?? {}, base));
    const fraction = Math.max(.01, Math.min(1, (appearance?.percentage ?? 100) / 100));
    context.fillStyle = context.strokeStyle = caret.background;
    if (appearance?.shape === 'vertical') {
      context.fillRect(startX, startY, Math.max(1 / scale, cell * fraction), line);
    } else if (appearance?.shape === 'horizontal') {
      const thickness = Math.max(1 / scale, line * fraction);
      context.fillRect(startX, startY + line - thickness, cursorWidth, thickness);
    } else if (appearance?.shape === 'block') {
      context.fillRect(startX, startY, cursorWidth, line);
      if (under) {
        context.save();
        context.beginPath();
        context.rect(startX, startY, cursorWidth, line);
        context.clip();
        paintRun(under, base, true, null, caret);
        context.restore();
      }
    } else {
      // Older producers have no cursor appearance.
      context.strokeRect(startX + .5, startY + .5, cursorWidth - 1, line - 1);
    }
  }
  context.restore();
  function paintOverlay(overlay) {
    const view = overlay.view, palette = colors(overlay.default_style || {}, base);
    const rect = [x(view.column), y(view.row), view.columns * cell, view.rows * line];
    const card = CARD_KINDS.has(overlay.kind);
    const rounded = card && typeof context.roundRect === 'function';
    const elevated = card || overlay === frame.completion;
    function outline() {
      context.beginPath();
      if (rounded) context.roundRect(...rect, 6);
      else context.rect(...rect);
    }
    context.save();
    context.fillStyle = palette.background;
    outline();
    if (elevated) {
      // Shadows use backing pixels in Canvas. Draw one silhouette before
      // clipping the row fills, keeping Vim's exact hit rectangle intact.
      context.save();
      context.shadowColor = 'rgba(0,0,0,0.18)';
      context.shadowOffsetY = (card ? 2 : 1) * scale;
      context.shadowBlur = (card ? 6 : 4) * scale;
      if (rounded) context.fill();
      else context.fillRect(...rect);
      context.restore();
    }
    context.clip();
    if (!elevated) context.fillRect(...rect);
    paintRuns(overlay.runs, palette);
    if (elevated) {
      // The clip keeps only the inner pixel of the centered stroke.
      outline();
      context.lineWidth = 2 / scale;
      context.strokeStyle = palette.foreground + '33';
      context.stroke();
    }
    context.restore();
  }
  const popups = [...frame.popups].sort((a, b) => a.zindex - b.zindex || b.id - a.id);
  for (const popup of popups) if (popup.zindex < 100) paintOverlay(popup);
  if (frame.completion) paintOverlay(frame.completion);
  for (const popup of popups) if (popup.zindex >= 100) paintOverlay(popup);
  incompletePaints.delete(canvas);
}
