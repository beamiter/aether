import {admittedRows,cellSpanForBase,rowCell} from './channel-rows.js';
import {cssColor,sameCellColor} from './cell-colors.js';
import {streamSample} from './inline-streams.js';
import {createRasterCanvasCache} from './raster-canvas-cache.js';
import {CELL_CONCEALED, CELL_OVERLINE, channelRasterBytes, rowMoveForBase} from './frames-v4.js';
import {createPalettePainter} from './palette-raster.js';
import {canRasterizeInk, createTruecolorPainter} from './truecolor-raster.js';

export let CELL_WIDTH = 12, CELL_HEIGHT = 24, TERMINAL_FONT = '18px monospace';
export let CELL_TEXT_TOP = 2;
let fontRevision = 0;

export function configureTerminalFont(document, {font_family: family, font_size: size}) {
  if (typeof family !== 'string' || !family || family.length > 128 || /[\x00-\x1f\x7f-\x9f]/.test(family) ||
      !Number.isInteger(size) || size < 8 || size > 48) return null;
  const generic = family.toLowerCase() === 'monospace';
  const cssFamily = generic ? 'monospace' : `${JSON.stringify(family)}, monospace`;
  const font = `${size}px ${cssFamily}`;
  if (font === TERMINAL_FONT) return null;
  let width = Math.ceil(size * 2 / 3);
  if (!generic) {
    const context = document.createElement('canvas').getContext?.('2d');
    if (context?.measureText) {
      context.font = font;
      const advance = Math.max(...['M', 'W', '0'].map(glyph => context.measureText(glyph).width));
      if (Number.isFinite(advance) && advance > 0) width = Math.min(64, size * 2, Math.ceil(advance + 1));
    }
  }
  CELL_WIDTH = width;
  CELL_HEIGHT = Math.ceil(size * 4 / 3);
  CELL_TEXT_TOP = Math.round(size / 9);
  TERMINAL_FONT = font;
  fontRevision++;
  paintTruecolor = createTruecolorPainter(CELL_WIDTH, CELL_HEIGHT, CELL_TEXT_TOP);
  return {family: cssFamily, size, width, height: CELL_HEIGHT};
}

// One Unicode scalar occupies at most two UTF-16 units.
const singleScalar = text => typeof text === 'string' &&
  (text.length === 1 || (text.length === 2 && text.codePointAt(0) > 0xffff));
const invalidText = /[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u;
const utf8 = new TextEncoder();
const MAX_CELL_TEXT_BYTES = 64;
const uint = x => Number.isInteger(x) && x >= 1 && x <= 0xffffffff;

function validateStamp(previous, frame, expected) {
  if (!frame || frame.version !== 3 || frame.session !== expected.session ||
      frame.epoch !== expected.epoch || !uint(frame.revision) || !uint(frame.layout)) {
    throw new Error('foreign or invalid frame');
  }
  if (previous && (frame.revision <= previous.revision || frame.layout < previous.layout)) {
    throw new Error('stale frame');
  }
  if (frame.screen != null && frame.screen !== 'primary' && frame.screen !== 'alternate') {
    throw new Error('invalid frame screen');
  }
}

function validateRow(row, cols) {
  if (!Array.isArray(row) || row.length !== cols) throw new Error('row bounds');
  const cells = row.map(c => {
    if (!c || !Number.isInteger(c.width) || c.width<0 || c.width>2 || !Number.isInteger(c.style) ||
        c.style<0 || c.style>31 || !singleScalar(c.text) || invalidText.test(c.text) ||
        !/^#[a-f0-9]{6}$/i.test(c.foreground) || !/^#[a-f0-9]{6}$/i.test(c.background)) throw new Error('cell');
    let text = c.text;
    if (c.grapheme !== undefined) {
      const grapheme = c.grapheme;
      if (c.width === 0 || typeof grapheme !== 'string' || grapheme.length <= text.length ||
          grapheme.length > MAX_CELL_TEXT_BYTES || !grapheme.startsWith(text) ||
          invalidText.test(grapheme) || utf8.encode(grapheme).length > MAX_CELL_TEXT_BYTES) {
        throw new Error('cell grapheme');
      }
      text = grapheme;
    }
    let style = c.style;
    if (c.rendition !== undefined) {
      const rendition = c.rendition;
      if (!Number.isInteger(rendition) || rendition < 0 || rendition > 3) throw new Error('cell rendition');
      if (rendition & 1) style |= CELL_CONCEALED;
      if (rendition & 2) style |= CELL_OVERLINE;
    }
    return Object.freeze({text,foreground:c.foreground,background:c.background,width:c.width,style});
  });
  for (let i=0;i<cells.length;i++) {
    if(cells[i].width===2 && (i+1===cells.length || cells[i+1].width!==0)) throw new Error('wide lead without continuation');
    if(cells[i].width===0 && (i===0 || cells[i-1].width!==2 || cells[i].text!==' ')) throw new Error('orphan wide continuation');
  }
  return Object.freeze(cells);
}

function finishFrame(frame, cols, rows, previous) {
  const screen = frame.screen ?? previous?.screen;
  if (frame.cursor_color !== undefined && (typeof frame.cursor_color !== 'string' || !/^#[a-f0-9]{6}$/i.test(frame.cursor_color))) throw new Error('cursor color');
  if (typeof frame.cursor_visible !== 'boolean' || typeof frame.pending_wrap !== 'boolean' ||
      !['block','underline','beam'].includes(frame.cursor_shape)) throw new Error('cursor visibility');
  if (!Number.isInteger(frame.cursor_row) || !Number.isInteger(frame.cursor_col) ||
      frame.cursor_row<0 || frame.cursor_row>=rows.length || frame.cursor_col<0 || frame.cursor_col>=cols) throw new Error('cursor');
  return Object.freeze({version:3,session:frame.session,epoch:frame.epoch,revision:frame.revision,layout:frame.layout,cols,
    // A legacy full frame can cross screens without changing geometry.
    // Its exact-base deltas retain the same selection surface.
    ...(screen == null ? {legacySurface:previous?.legacySurface ?? Symbol()} : {screen}),
    rows:Object.freeze(rows),cursor_row:frame.cursor_row,cursor_col:frame.cursor_col,
    cursor_visible:frame.cursor_visible,cursor_shape:frame.cursor_shape,cursor_color:frame.cursor_color,pending_wrap:frame.pending_wrap});
}

export function acceptFull(previous, frame, expected = {session:'frame-demo',epoch:1}) {
  validateStamp(previous, frame, expected);
  const {cols, rows, layout} = frame;
  if (!Number.isInteger(cols) || cols<1 || cols>256 || !Array.isArray(rows) ||
      rows.length<1 || rows.length>128 || cols*rows.length>32768) throw new Error('dimensions');
  if (previous && layout===previous.layout && (cols!==previous.cols || rows.length!==previous.rows.length)) {
    throw new Error('layout must advance');
  }
  return finishFrame(frame, cols, rows.map(row=>validateRow(row,cols)));
}

export function acceptUpdate(previous, update, expected = {session:'frame-demo',epoch:1}) {
  if (update?.kind === 'snapshot') return acceptFull(previous, update.frame, expected);
  if (update?.kind !== 'delta' || !previous) throw new Error('snapshot required');
  const frame = update.frame;
  validateStamp(previous, frame, expected);
  if (previous.session!==frame.session || previous.epoch!==frame.epoch ||
      frame.base_revision!==previous.revision || frame.layout!==previous.layout ||
      (previous.screen != null && frame.screen != null && previous.screen!==frame.screen)) {
    throw new Error('delta base changed');
  }
  if (!Array.isArray(frame.rows) || frame.rows.length > previous.rows.length) throw new Error('delta row count');
  const rows = previous.rows.slice(), seen = new Set();
  for (const row of frame.rows) {
    if (!row || !Number.isInteger(row.index) || row.index<0 || row.index>=rows.length || seen.has(row.index)) {
      throw new Error('invalid or duplicate delta row');
    }
    rows[row.index] = validateRow(row.cells, previous.cols);
    seen.add(row.index);
  }
  return finishFrame(frame, previous.cols, rows, previous);
}
const painted = new WeakMap();
const terminalPaper = new WeakMap();

// The wire carries resolved RGB, in numeric or hex form. Leave only cells
// matching the terminal's default background transparent on opted-in grids.
// Theme changes repaint an idle or selection-frozen grid once, never per tick.
export function setTerminalPaper(canvas, paper) {
  if (terminalPaper.get(canvas) === paper) return;
  if (paper === undefined) terminalPaper.delete(canvas);
  else terminalPaper.set(canvas, paper);
  const last = painted.get(canvas);
  if (!last) return;
  clearTimeout(last.timer);
  painted.delete(canvas);
  paint(canvas,last.source,last.deviceScale,undefined,last);
}

const rasterCanvas = createRasterCanvasCache(32 * 1024 * 1024);
// Explicit, primitive-only diagnostics for the actual shared app cache.
// Enabling observation never changes cache admission, eviction, or retention.
export function setRasterCacheDiagnostics(enabled) {
  return rasterCanvas.setDiagnosticsEnabled(enabled === true);
}
export function rasterCacheDiagnostics() {
  return rasterCanvas.diagnostics();
}

const glyphCanvases = new WeakMap();
const MIN_CELL_DAMAGE_GAP = 4;
const CELL_DECORATIONS = 4 | 8 | CELL_OVERLINE;
const GLYPH_ATLAS_COLUMNS = 16;
const GLYPH_ATLAS_MIN_DAMAGE = 512;
const WARM_GLYPH_ATLAS_MIN_DAMAGE = 16;
const WARM_GLYPH_MISS_LIMIT = 16;
// WebKit can use different text antialiasing on surfaces at or below
// 128² pixels, including a 128×128 atlas at a 12 px terminal font.
const SMALL_SURFACE_MAX_PIXELS = 128 * 128;
const GLYPH_ATLAS_SAMPLE = 768;
const paintPalette = createPalettePainter();
let paintTruecolor = createTruecolorPainter(CELL_WIDTH,CELL_HEIGHT,CELL_TEXT_TOP);
let scratchSlots = new Uint16Array(0);
const scratchStyledSlots = new Uint32Array(WARM_GLYPH_MISS_LIMIT);
let scratchIndices = new Uint32Array(0);
const scratchRasterRows = [];

function rentSlots(frame, damage) {
  const {cols,rows} = frame, length = cols * rows.length;
  if (scratchSlots.length < length) {
    scratchSlots = new Uint16Array(length);
    return scratchSlots;
  }
  if (damage) {
    // Warm blits and strip lookahead read only these spans. Clear all of
    // them, including short runs that stay native without probing the atlas.
    for (const {y,first,last} of damage) {
      const offset = y * cols;
      scratchSlots.fill(0,offset+first,offset+last);
    }
    return scratchSlots;
  }
  // Frequency ranking walks the whole grid, including unoccupied cells.
  const slots = scratchSlots.length === length ? scratchSlots : scratchSlots.subarray(0,length);
  slots.fill(0);
  return slots;
}

function rentIndices(length) {
  if (scratchIndices.length < length) scratchIndices = new Uint32Array(length);
  const view = scratchIndices.subarray(0, length);
  view.fill(0);
  return view;
}

// The frame owns immutable pixel resources. A resource keeps its playback
// origin across deltas, scrolling and repaints, even after a cache eviction.
const playbackOrigins = new WeakMap();

export function sampleTimeline({ends,plays}, elapsed) {
  const period = ends[ends.length - 1];
  const pass = Math.floor(elapsed / period);
  const last = ends.length - 1;
  if (plays && pass >= plays) return {index:last, next:Infinity};
  const offset = elapsed % period;
  let lo = 0, hi = last;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offset < ends[mid]) hi = mid;
    else lo = mid + 1;
  }
  return {index:lo, next:lo === last && pass + 1 === plays ? Infinity : ends[lo] - offset};
}

function sampleImages(images) {
  let playback;
  for (const id in images) {
    const image = images[id];
    if (!image.timeline && !image.stream) continue;
    playback ??= {now:performance.now(),deadline:Infinity,indices:new Map()};
    if (image.stream) {
      playback.indices.set(image,streamSample(image)?.index ?? 0n);
      continue;
    }
    if (!playbackOrigins.has(image)) playbackOrigins.set(image,playback.now);
    const {index,next} = sampleTimeline(image.timeline,playback.now - playbackOrigins.get(image));
    playback.indices.set(image,index);
    playback.deadline = Math.min(playback.deadline,playback.now + next);
  }
  return playback;
}

function rememberPaint(canvas, state, playback) {
  painted.set(canvas,state);
  if (!playback) return;
  state.indices = playback.indices;
  // Both timer and streaming callbacks can repaint the same admitted surface
  // without remeasuring cursor geometry or reporting a window size change.
  state.repaintMedia = () => {
    if (painted.get(canvas) === state && canvas.isConnected !== false)
      paint(canvas,state.source,state.deviceScale,undefined,state);
  };
  if (!Number.isFinite(playback.deadline)) return;
  const delay = Math.max(8,Math.min(0x7fffffff,playback.deadline - performance.now()));
  state.timer = setTimeout(state.repaintMedia,delay);
  state.timer.unref?.();
}

// Replacing one opaque frame over a retained placement needs no background,
// glyph or intermediate row reconstruction. Never apply this to transparent
// GIF frames, overlaps, a cursor painted into the grid or fractional edges.
const opaqueFrames = new WeakMap();
function opaqueImageRow(frame,y,playback) {
  const slices = frame.rows[y].imageSlices;
  if (slices?.length !== 1 || (frame.cursor_visible && frame.cursor_row === y)) return false;
  const image = frame.images[slices[0].id], index = playback.indices.get(image);
  if (image.stream) return index > 0n; // Decoder produces opaque video frames.
  if (!image.timeline) return false;
  let opaque = opaqueFrames.get(image);
  if (!opaque) opaqueFrames.set(image,opaque=[]);
  if (opaque[index] !== undefined) return opaque[index];
  const pixels = channelRasterBytes(image,index);
  for (let i=3; i<pixels.length; i+=4)
    if (pixels[i] !== 255) return opaque[index] = false;
  return opaque[index] = true;
}

function paintImages(canvas, g, frame, damage, cw, ch, playback) {
  let safeComposition;
  for (let index=0; index<damage.length; index++) {
    const {y,first,last} = damage[index];
    const slices = frame.rows[y].imageSlices ?? [];
    let count = 1;
    // At fractional scales, two antialiased clips on a shared row boundary
    // let the background show through. Clip a continuous placement once.
    if (safeComposition !== false && slices.length === 1 && first === 0 && last === frame.cols) {
      const source = slices[0], image = frame.images[source.id];
      if (source.column + image.columns <= frame.cols) {
        let end = index+1;
        for (; end<damage.length; end++) {
          const next = damage[end], row = frame.rows[next.y].imageSlices;
          if (next.y !== y+end-index || next.first !== 0 || next.last !== frame.cols || row?.length !== 1 ||
              row[0].id !== source.id || row[0].column !== source.column || row[0].slice !== source.slice+end-index) break;
        }
        if (end>index+1) {
          safeComposition ??= g.globalAlpha === 1 && g.globalCompositeOperation === 'source-over' &&
            (!g.filter || g.filter === 'none') && !g.shadowBlur && !g.shadowOffsetX && !g.shadowOffsetY;
          if (safeComposition) count = end-index;
        }
      }
    }
    for (const {id,column,slice} of slices) {
      const image = frame.images[id];
      const left = Math.max(first,column), right = Math.min(last,column+image.columns);
      if (left >= right) continue;
      const sample = image.stream && streamSample(image);
      const source = sample?.video ?? rasterCanvas(canvas.ownerDocument,image,playback?.indices.get(image),sample?.pixels);
      const x = column * cw, width = image.columns * cw;
      g.save();
      try {
        // Clipping a partial or interrupted run never rescales the source.
        g.beginPath();g.rect(left*cw,y*ch,(right-left)*cw,ch*count);g.clip();
        g.drawImage(source,x,(y-slice)*ch,width,image.rows*ch);
      } finally {
        g.restore();
      }
    }
    index += count-1;
  }
}

export function clearPaint(canvas) {
  clearTimeout(painted.get(canvas)?.timer);
  painted.delete(canvas);
  canvas.width = canvas.width;
}

export function repaintMedia(canvas) {
  painted.get(canvas)?.repaintMedia?.();
}

export function repaintTerminalSurface(canvas) {
  const last = painted.get(canvas);
  if (last) paint(canvas,last.source,undefined,undefined,last);
}

function underlineKind(cell) {
  return cell.underline ?? (cell.style & 4 ? 'single' : null);
}

function paintUnderline(g, cell, x, y, width) {
  const kind = underlineKind(cell);
  if (!kind) return;
  // paintCellInk has already selected the glyph foreground, including for
  // spaces and the preceding overline/strike decorations.
  if (cell.underline_color != null) g.fillStyle = cssColor(cell.underline_color);
  if (kind === 'curly') {
    g.strokeStyle = g.fillStyle;
    g.lineWidth = 1;
    g.beginPath();g.moveTo(x,y);
    for (let offset = 0; offset < width; offset += 4) {
      const rise = offset % 8 === 0 ? -2 : 2;
      g.quadraticCurveTo(x+offset+2,y+rise,x+offset+4,y);
    }
    g.stroke();
  } else if (kind === 'dotted' || kind === 'dashed') {
    const mark = kind === 'dotted' ? 1 : 4;
    for (let offset = 0; offset < width; offset += mark+2) g.fillRect(x+offset,y,Math.min(mark,width-offset),1);
  } else {
    g.fillRect(x,y,width,1);
    if (kind === 'double') g.fillRect(x,y+2,width,1);
  }
}

function paintCellInk(g, cell, x, y, baseFontReady = false, baseAlphaReady = false, boundedSpacesReady = false, foregroundReady) {
  if (cell.width === 0 || (cell.style & CELL_CONCEALED)) return;
  const space = cell.text === ' ';
  if (space && !(cell.style & CELL_DECORATIONS) && !cell.underline) return;
  const width = CELL_WIDTH * cell.width;
  g.save();
  try {
    const underline = boundedSpacesReady && space ? underlineKind(cell) : null;
    const boundedSpace = boundedSpacesReady && space && (underline == null || underline === 'single' ||
      underline === 'double' || underline === 'dotted' || underline === 'dashed');
    // Literal spaces have no glyph ink. Their rectangular decorations fit the
    // cell; curly strokes and all actual glyphs still need the cell clip.
    if (!boundedSpace) {g.beginPath();g.rect(x,y,width,CELL_HEIGHT);g.clip();}
    if (!baseAlphaReady || (cell.style & 16)) g.globalAlpha = cell.style & 16 ? 0.5 : 1;
    if (cell.foreground !== foregroundReady) g.fillStyle = cssColor(cell.foreground);
    if (!space) {
      // Keep the cluster together and prioritize actual color fonts only
      // for emoji presentation. VS15 explicitly requests the text font.
      if ((cell.text.length > 1 || cell.text.charCodeAt(0) >= 0x2300) && !cell.text.includes('\ufe0e') &&
          (/\p{Emoji_Presentation}|\ufe0f/u.test(cell.text) ||
           (cell.width === 2 && cell.text.includes('\u200d') && /\p{Extended_Pictographic}/u.test(cell.text)))) {
        const size = parseInt(TERMINAL_FONT,10);
        g.font = `${size}px "Noto Color Emoji", "Apple Color Emoji", "Segoe UI Emoji", sans-serif`;
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(cell.text,x+width/2,y+CELL_HEIGHT/2,width);
      } else {
        if (!baseFontReady || (cell.style & 3)) {
          g.font = `${cell.style&2?'italic ':''}${cell.style&1?'bold ':''}${TERMINAL_FONT}`;
        }
        g.fillText(cell.text,x,y+CELL_TEXT_TOP);
      }
    }
    if (cell.style & CELL_OVERLINE) g.fillRect(x,y+1,width,1);
    if (cell.style & 8) g.fillRect(x,y+CELL_HEIGHT/2,width,1);
    paintUnderline(g,cell,x,y+CELL_HEIGHT-3,width);
  } finally {
    g.restore();
  }
}

// Keep the glyph readable over a solid block, including dim prompt suggestions.
// The same clipping, concealed text and decorations apply on both cursor paths.
export function paintCursorGlyph(g,cell,x,y,ink) {
  paintCellInk(g,{...cell,foreground:ink,underline_color:null,style:cell.style & ~16},x,y);
}

// Only literal blanks with one identical opaque underline can share ink.
// The caller supplies the same owned/aligned/neutral proof as bounded spaces.
function paintPlainUnderlineSpan(g, row, first, last, y) {
  if (last-first < 2 || last > row.length) return false;
  const cell = row[first];
  if (cell.width !== 1 || cell.style !== 0 || cell.underline !== 'single' || cell.hyperlink_id !== undefined) return false;
  for (let column=first+1; column<last; column++) {
    const next = row[column];
    if (next.text !== ' ' || next.width !== 1 || next.style !== 0 || next.underline !== 'single' ||
        next.hyperlink_id !== undefined || next.foreground !== cell.foreground || next.background !== cell.background ||
        next.underline_color !== cell.underline_color) return false;
  }
  g.save();
  try {
    g.fillStyle = cssColor(cell.underline_color ?? cell.foreground);
    g.fillRect(first*CELL_WIDTH,y*CELL_HEIGHT+CELL_HEIGHT-3,(last-first)*CELL_WIDTH,1);
  } finally {
    g.restore();
  }
  return true;
}

function glyphTileStart(used, span, columns) {
  const available = columns-used%columns;
  return span <= available ? used : used+available;
}

function glyphKey(row,x,limit) {
  const cell = row[x];
  const {width:span,style,foreground,background,text} = cell;
  if ((span !== 1 && span !== 2) || (style & CELL_CONCEALED)) return;
  const underline = underlineKind(cell);
  if (text === ' ' && !underline && !(style & (8 | CELL_OVERLINE))) return;
  let trailing;
  if (span === 2) {
    if (x+1 >= limit || row[x+1].width !== 0) return;
    trailing = row[x+1].background;
  }
  // Wide tiles include both backgrounds. Ctrl-hover hints live outside the raster.
  return trailing === undefined && !underline
    ? `${foreground},${background}:${style}:${text}`
    : `${foreground},${background},${trailing??''}:${style}:${underline??''},${cell.underline_color??''}:${text}`;
}

function glyphTile(row,x,key) {
  const cell = row[x];
  const trailing = cell.width === 2 ? row[x+1].background : undefined;
  return {key,cell,trailing};
}

// A colorful screen with almost no color reuse also has no benefit from
// counting the rest of its atlas keys. Keep that path bounded to a sample.
function sharesGlyphColors(frame, damage) {
  const colors = new Set();
  let sampled = 0;
  for (const {y,first,last} of damage) {
    const row = frame.rows[y];
    for (let x=first,limit=Math.min(last,row.length); x<limit; x++) {
      const cell = row[x];
      colors.add(cell.foreground);
      colors.add(cell.background);
      if (colors.size > 64) return false;
      if (++sampled === 128) return true;
    }
  }
  return true;
}

function frequentGlyphPlan(frame,damage,geometry,damagedCells) {
  const {slots,columns,atlasRows} = geometry;
  const {cols} = frame;
  const indices = rentIndices(slots.length);
  const candidates = [], byKey = new Map();
  for (const {y,first,last} of damage) {
    const row = frame.rows[y];
    for (let x=first,limit=Math.min(last,row.length); x<limit; x++) {
      const key = glyphKey(row,x,limit);
      if (key === undefined) continue;
      let glyph = byKey.get(key);
      if (!glyph) {
        const tile = glyphTile(row,x,key);
        glyph = {tile,index:candidates.length+1,count:0};
        byKey.set(key,glyph);
        candidates.push(glyph);
      }
      glyph.count++;
      indices[y*cols+x] = glyph.index;
    }
  }
  // Favor the draw calls saved per occupied atlas cell. A wide tile
  // uses twice the space, even though it replaces one Canvas call.
  const ranked = candidates.filter(glyph=>glyph.count>1);
  ranked.sort((a,b)=>(b.count-1)/b.tile.cell.width-(a.count-1)/a.tile.cell.width);
  const tiles = [], selected = new Uint16Array(candidates.length+1);
  let used = 0, reused = 0;
  const capacity = columns*atlasRows;
  for (const {tile,index,count} of ranked) {
    const span = tile.cell.width;
    const start = glyphTileStart(used,span,columns);
    if (start+span > capacity) continue;
    tiles.push(tile);
    selected[index] = tiles.length;
    used = start+span;
    reused += (count-1)*span;
  }
  if (reused < damagedCells/6) return null;
  for (let i=0; i<slots.length; i++) slots[i] = selected[indices[i]];
  return {...geometry,tiles};
}

function matchingGlyphLayout(cache, canvas, g, scale, paper,
  language = canvas.closest?.('[lang]')?.lang ?? canvas.ownerDocument.documentElement?.lang ?? '',
  fontsReady = canvas.ownerDocument.fonts?.status !== 'loading') {
  const layout = cache?.layout;
  return fontsReady && layout?.scale === scale && layout.fontRevision === fontRevision &&
    layout.paper === paper &&
    layout.language === language && layout.textBaseline === g.textBaseline &&
    layout.textAlign === g.textAlign && layout.direction === g.direction ? layout : undefined;
}

function canMixInk(canvas, source) {
  return source.width*source.height > SMALL_SURFACE_MAX_PIXELS &&
    canvas.width*canvas.height > SMALL_SURFACE_MAX_PIXELS;
}

function warmSpan({first,last}) {
  return last-first >= WARM_GLYPH_ATLAS_MIN_DAMAGE;
}

function canMixEditedInk(g, frame, damage, scale) {
  // A small counter change need not disable a longer run on the same grid.
  // At 2× scattered tile copies can cost more than drawing the text.
  if (frame.selection) return false;
  const eligible = scale === 1 ? damage.some(warmSpan) :
    damage.every((span,i)=>span.y === damage[0].y+i && warmSpan(span));
  return eligible && damage.every(({y})=>!frame.rows[y].imageSlices?.length) && defaultInkContext(g);
}

function warmGlyphPlan(canvas, g, frame, damage, scale, paper, defaultScroll, activeEdit) {
  const edit1x = activeEdit && scale === 1;
  if (edit1x && !canMixEditedInk(g,frame,damage,scale)) return null;
  const cache = glyphCanvases.get(canvas.ownerDocument);
  const layout = matchingGlyphLayout(cache, canvas, g, scale, paper);
  if (!layout) return null;
  const {source} = cache;
  const width = CELL_WIDTH*scale, height = CELL_HEIGHT*scale, columns = GLYPH_ATLAS_COLUMNS;
  if (source.width !== width*columns || layout.used > source.height/height*columns) return null;
  // Keep the 1× edit guards even on complete hits. The existing 2× path
  // can draw a fully cached span without testing for mixed native ink.
  if (edit1x && !canMixInk(canvas,source)) return null;
  // The layout already maps keys to final texture positions. Put those
  // positions (+1 for the empty sentinel) straight into the scratch grid.
  // Never repack tiles or append misses while drawing a small update.
  let slots, totalMisses = 0, styled = 0;
  let canMixStyles = defaultScroll && scale === 1;
  for (const span of damage) {
    // Short spans stay native and cannot influence a longer span's hit ratio.
    if (edit1x && !warmSpan(span)) continue;
    const {y,first,last} = span;
    const row = frame.rows[y];
    const priorStyles = styled;
    let hits = 0, misses = 0;
    for (let x=first,limit=Math.min(last,row.length); x<limit; x++) {
      const key = glyphKey(row,x,limit);
      if (key === undefined) continue;
      // A styled hit can rasterize differently at the atlas origin. Keep it
      // in the native ink budget, leaving neighboring plain text eligible.
      const decorated = row[x].style !== 0 || !!row[x].underline;
      const pos = edit1x && decorated ? undefined : layout.byKey.get(key);
      if (pos === undefined) {
        if (++totalMisses + styled > WARM_GLYPH_MISS_LIMIT) return null;
        if (totalMisses === 1 && !edit1x) {
          if (!defaultScroll && (!activeEdit || !canMixEditedInk(g,frame,damage,scale))) return null;
          if (!canMixInk(canvas,source)) return null;
          // Multi-line scrolls may mix ink only in a contiguous band of
          // complete rows. Never include scattered cursor or stroke repairs.
          if (defaultScroll && damage.length > 1 && !damage.every((span,i)=>span.y === damage[0].y+i &&
              span.first === 0 && span.last === frame.cols)) return null;
        }
        misses++;
        continue;
      }
      hits++;
      slots ??= rentSlots(frame,damage);
      const index = y*frame.cols+x;
      slots[index] = pos+1;
      // Fully cached scrolls keep even dense styles. Remember only the
      // positions we could afford to draw natively if a later glyph misses.
      if (decorated) {
        if (styled < WARM_GLYPH_MISS_LIMIT) scratchStyledSlots[styled] = index;
        styled++;
      }
    }
    // Require enough hits in every span. Styled glyphs and curved
    // underlines can differ at the atlas and destination coordinates.
    if (hits < 3*misses) return null;
    if (styled) {
      const styles = styled - priorStyles;
      if (hits - styles < 3*(misses + styles)) canMixStyles = false;
      if (totalMisses && (!canMixStyles || totalMisses + styled > WARM_GLYPH_MISS_LIMIT)) return null;
    }
  }
  if (!slots || cache.layout !== layout) return null;
  if (totalMisses) for (let i=0; i<styled; i++) slots[scratchStyledSlots[i]] = 0;
  const texture = source.getContext('2d');
  if (!texture || texture.isContextLost?.()) {
    cache.layout = undefined;
    return null;
  }
  return {slots,warm:{source,width,height,columns}};
}

function defaultInkContext(g) {
  return cellBoundedCursorContext(g) && g.getContextAttributes?.()?.willReadFrequently === false;
}

function planGlyphAtlas(canvas, g, frame, damage, scale, paper, defaultScroll, activeEdit) {
  const document = canvas.ownerDocument;
  if (!document || typeof g.drawImage !== 'function' ||
      g.globalAlpha !== 1 || g.globalCompositeOperation !== 'source-over') return null;
  let damagedCells = 0;
  for (const {first,last} of damage) damagedCells += last - first;
  if (damagedCells < GLYPH_ATLAS_MIN_DAMAGE) {
    if (damagedCells < WARM_GLYPH_ATLAS_MIN_DAMAGE) return null;
    return scale === 2 || (scale === 1 && (defaultScroll || activeEdit))
      ? warmGlyphPlan(canvas,g,frame,damage,scale,paper,defaultScroll,activeEdit) : null;
  }

  // Limit the raster to the size of a 16 by 16 atlas at 2x DPR.
  const atlasRows = Math.floor(GLYPH_ATLAS_COLUMNS * 4 / (scale * scale));
  const capacity = GLYPH_ATLAS_COLUMNS * atlasRows;
  const slots = rentSlots(frame);
  const geometry = {slots,width:CELL_WIDTH*scale,height:CELL_HEIGHT*scale,columns:GLYPH_ATLAS_COLUMNS,atlasRows};
  // A small per-plan index avoids constructing a string for repeated glyphs.
  // The low byte is only a hint. Collisions fall back to the complete key.
  const tiles = [], keys = new Map(), lastSlot = new Uint16Array(256);
  let sampled = 0, repeated = 0, used = 0;
  const byFrequency = () => repeated > 0 && sharesGlyphColors(frame,damage)
    ? frequentGlyphPlan(frame,damage,geometry,damagedCells) : null;
  for (const {y,first,last} of damage) {
    const row = frame.rows[y];
    for (let x = first, limit = Math.min(last,row.length); x < limit; x++) {
      if (sampled++ === GLYPH_ATLAS_SAMPLE && repeated < GLYPH_ATLAS_SAMPLE / 4) return byFrequency();
      const cell = row[x], span = cell.width;
      if ((span !== 1 && span !== 2) || (cell.style & CELL_CONCEALED)) continue;
      const code = cell.text.charCodeAt(0) & 255;
      const cached = lastSlot[code];
      if (cached) {
        // Match every glyphKey field, including the wide tile's second
        // background. The continuation must also be inside this dirty span.
        const tile = tiles[cached-1], prior = tile.cell;
        if (cell.text === prior.text && span === prior.width && cell.style === prior.style &&
            cell.foreground === prior.foreground && cell.background === prior.background &&
            cell.underline === prior.underline && cell.underline_color === prior.underline_color &&
            (span === 1 || (x+1 < limit && row[x+1].width === 0 && row[x+1].background === tile.trailing))) {
          slots[y*frame.cols+x] = cached;
          repeated += span;
          continue;
        }
      }
      const key = glyphKey(row,x,limit);
      if (key === undefined) continue;
      let slot = keys.get(key);
      if (slot !== undefined) repeated += span;
      else {
        const start = glyphTileStart(used,span,GLYPH_ATLAS_COLUMNS);
        if (start+span > capacity) continue;
        used = start+span;
        slot = tiles.length;
        keys.set(key,slot);
        tiles.push(glyphTile(row,x,key));
      }
      lastSlot[code] = slot+1;
      slots[y*frame.cols+x] = slot+1;
    }
  }
  if (repeated < sampled / 4) return byFrequency();

  return {...geometry,tiles};
}

function placeGlyphTiles(tiles, columns, layout) {
  const positions = new Uint16Array(tiles.length), missing = [];
  let used = layout?.used ?? 0;
  for (const [slot,tile] of tiles.entries()) {
    const existing = layout?.byKey.get(tile.key);
    if (existing !== undefined) {
      positions[slot] = existing;
      continue;
    }
    const start = glyphTileStart(used,tile.cell.width,columns);
    positions[slot] = start;
    used = start+tile.cell.width;
    missing.push(slot);
  }
  return {positions,missing,used};
}

function drawGlyphTiles(canvas,g,tiles,scale,{width,height,columns,atlasRows},paper) {
  const document = canvas.ownerDocument;
  let cache = glyphCanvases.get(document);
  if (!cache) {
    const source = document.createElement('canvas');
    cache = {source};
    glyphCanvases.set(document,cache);
    const invalidate = () => { cache.layout = undefined; };
    document.fonts?.addEventListener?.('loadingdone',invalidate);
    document.fonts?.addEventListener?.('loadingerror',invalidate);
    source.addEventListener?.('contextlost',invalidate);
  }
  const {source} = cache;
  const language = canvas.closest?.('[lang]')?.lang ?? document.documentElement?.lang ?? '';
  const {textBaseline,textAlign,direction} = g;
  const fontsReady = document.fonts?.status !== 'loading';
  let layout = matchingGlyphLayout(cache,canvas,g,scale,paper,language,fontsReady);
  let placement = placeGlyphTiles(tiles,columns,layout);
  if (layout && placement.used > source.height/height*columns) {
    layout = undefined;
    placement = placeGlyphTiles(tiles,columns);
  }
  const {positions,missing,used} = placement;
  const textureWidth = columns*width;
  // A spare row lets a later paint append a few glyphs without resizing and
  // clearing the Canvas used for the previous frame.
  const textureHeight = layout ? source.height : Math.min(atlasRows,Math.ceil(used/columns)+1)*height;
  if (missing.length) cache.layout = undefined;
  if (source.width !== textureWidth) source.width = textureWidth;
  if (source.height !== textureHeight) source.height = textureHeight;
  if (source.lang !== language) source.lang = language;
  const texture = source.getContext('2d');
  if (!texture || texture.isContextLost?.()) {
    cache.layout = undefined;
    return null;
  }
  const result = {source,texture,width,height,columns,positions};
  if (!missing.length) return result;

  texture.setTransform(scale,0,0,scale,0,0);
  texture.textBaseline = textBaseline;
  texture.textAlign = textAlign;
  texture.direction = direction;
  const byKey = layout?.byKey ?? new Map();
  function tileBackground(color,x,y,span) {
    if (paper !== undefined && sameCellColor(color,paper)) {
      texture.clearRect(x,y,CELL_WIDTH*span,CELL_HEIGHT);
    } else {
      texture.fillStyle = cssColor(color);
      texture.fillRect(x,y,CELL_WIDTH*span,CELL_HEIGHT);
    }
  }
  for (const slot of missing) {
    const {cell,trailing,key} = tiles[slot];
    const pos = positions[slot];
    const x = pos % columns * CELL_WIDTH;
    const y = Math.floor(pos / columns) * CELL_HEIGHT;
    if (trailing === undefined || trailing === cell.background) {
      tileBackground(cell.background,x,y,cell.width);
    } else {
      tileBackground(cell.background,x,y,1);
      tileBackground(trailing,x+CELL_WIDTH,y,1);
    }
    paintCellInk(texture,cell,x,y);
    byKey.set(key,pos);
  }
  if (fontsReady) cache.layout = {byKey,used,scale,paper,language,textBaseline,textAlign,direction,fontRevision};
  return result;
}

function sameCellPaint(before, after) {
  return before === after || (before.text === after.text && before.width === after.width &&
    sameCellColor(before.background,after.background) && sameCellColor(before.foreground,after.foreground) &&
    before.style === after.style && before.underline === after.underline &&
    before.underline_color === after.underline_color && before.hyperlink_id === after.hyperlink_id);
}

function sameImagePaint(previous, frame, y, sourceRow = y) {
  const before = previous.rows[sourceRow].imageSlices, after = frame.rows[y].imageSlices;
  return (before?.length ?? 0) === (after?.length ?? 0) && (!before?.length || before.every(
    ({id,column,slice},index) => id === after[index].id && column === after[index].column &&
      slice === after[index].slice && previous.images[id] === frame.images[id]));
}

function cursorWidth(frame) {
  return frame.rows[frame.cursor_row][frame.cursor_col].width === 2 ? 2 : 1;
}

// Alternating long and wrapped lines can turn a dense replacement into
// one putImageData per row. Join only consecutive, nearly full edits on
// the owned grid. Always materialize and repaint the added cells too.
function alignDenseDamage(damage,frame,canvas) {
  const {cols,rows}=frame;
  if (damage.length < 8 || damage.length*cols < GLYPH_ATLAS_MIN_DAMAGE) return;
  let changed = 0, breaks = 0;
  for (let i=0; i<damage.length; i++) {
    const {y,first,last} = damage[i];
    if (y !== damage[0].y+i || (last-first)*2 < cols ||
        rows[y].length !== cols || rows[y].imageSlices?.length) return;
    if (i && (first !== damage[i-1].first || last !== damage[i-1].last)) breaks++;
    changed += last-first;
  }
  if (breaks*2 < damage.length || changed*4 < damage.length*cols*3) return;
  const g = canvas.getContext('2d');
  if (!cellBoundedCursorContext(g) || typeof g.putImageData !== 'function') return;
  // Preserve existing native rendering of complex or decorated edges.
  for (const {y,first,last} of damage) {
    const row = rows[y];
    for (let x=0; x<cols; ) {
      if (x === first) { x = last; continue; }
      const cell = rowCell(row,x++);
      if (cell.width !== 1 || cell.style || cell.underline ||
          cell.text.length !== 1 || cell.text.charCodeAt(0) > 126) return;
    }
  }
  for (const span of damage) {
    span.first = 0;
    span.last = cols;
  }
}

function appendCellDamage(damage, previous, frame, y, oldCursorRow, newCursorRow) {
  const before = previous.rows[y], after = frame.rows[y], cols = frame.cols;
  const oldCol = y === oldCursorRow ? previous.cursor_col : -1;
  const newCol = y === newCursorRow ? frame.cursor_col : -1;
  const sameRow = before === after;
  const span = sameRow ? undefined : cellSpanForBase(after,before);
  const firstCell = sameRow ? cols : span?.first ?? 0;
  const endCell = sameRow ? 0 : span?.last ?? cols;
  const start = Math.min(firstCell, oldCol < 0 ? cols : oldCol, newCol < 0 ? cols : newCol);
  const end = Math.max(endCell, oldCol+1, newCol+1);
  let first = -1, last = 0;
  // A distant pair of ordinary visible cursor cells has exactly two spans.
  // Everything wider, nearby or hidden keeps the general loop below.
  if (sameRow && previous.cursor_visible && frame.cursor_visible &&
      oldCol >= 0 && oldCol < cols && newCol >= 0 && newCol < cols &&
      Math.abs(oldCol-newCol)-1 >= MIN_CELL_DAMAGE_GAP && Object.isFrozen(after) &&
      rowCell(after,oldCol)?.width === 1 && rowCell(after,newCol)?.width === 1 &&
      rowCell(after,oldCol+1)?.width !== 0 && rowCell(after,newCol+1)?.width !== 0) {
    const left = Math.min(oldCol,newCol), right = Math.max(oldCol,newCol);
    damage.push({y,first:left,last:left+1},{y,first:right,last:right+1});
    return;
  }
  for (let x = start; x < end;) {
    // A validated span shares every other cell with this precise base.
    // Jump across untouched gaps between the edit and either cursor.
    if (span && x !== oldCol && x !== newCol && (x < firstCell || x >= endCell)) {
      x = Math.min(x < firstCell ? firstCell : end, x < oldCol ? oldCol : end, x < newCol ? newCol : end);
      continue;
    }
    if (x !== oldCol && x !== newCol && sameCellPaint(rowCell(before,x),rowCell(after,x))) {
      x++;
      continue;
    }
    // A boundary that bisects an old or new wide glyph cannot separate paints.
    let left = x, right = x + 1;
    while (left > last && (rowCell(before,left).width === 0 || rowCell(after,left).width === 0)) left--;
    while (right < cols && (rowCell(before,right).width === 0 || rowCell(after,right).width === 0)) right++;
    // Amortize the extra Canvas operations over a sufficiently large unchanged gap.
    if (first === -1) first = left;
    else if (left - last >= MIN_CELL_DAMAGE_GAP) {
      damage.push({y, first, last});
      first = left;
    }
    last = right;
    x = right;
  }
  if (first !== -1) damage.push({y, first, last});
}

function cellBoundedCursorContext(g) {
  return g.globalAlpha === 1 && g.globalCompositeOperation === 'source-over' && g.lineWidth === 1 &&
    (!g.filter || g.filter === 'none') && !g.shadowBlur && !g.shadowOffsetX && !g.shadowOffsetY &&
    !g.isContextLost?.();
}

// WebKit can rasterize the same quadratic stroke differently at a new
// device Y. Cache the affected columns once per immutable channel row.
const curveSpans = new WeakMap();
function curveSpan(row) {
  const cached = curveSpans.get(row);
  if (cached !== undefined) return cached;
  let first = row.length, last = 0;
  for (let x = 0; x < row.length; x++) {
    const cell = rowCell(row,x);
    if (cell.underline !== 'curly' || !cell.width) continue;
    first = Math.min(first,x);
    last = x + cell.width;
  }
  const span = last ? {first,last} : null;
  if (Object.isFrozen(row)) curveSpans.set(row,span);
  return span;
}

// The caller only admits scales in eighths. At 125% a 10x19 cell needs
// two columns and four rows to reach exact physical pixel boundaries.
function alignedCells(pixels) {
  if (Number.isInteger(pixels)) return 1;
  if (Number.isInteger(pixels*2)) return 2;
  return Number.isInteger(pixels*4) ? 4 : 8;
}

function splitsBandGlyph(previous, frame, top, bottom, column) {
  for (let y=top; y<bottom; y++) {
    const before = previous.rows[y], after = frame.rows[y];
    if (rowCell(after,column).width === 0 || (before !== after && rowCell(before,column).width === 0)) return true;
  }
  return false;
}

function appendBandRect(damage, top, bottom, first, last) {
  for (let y=top; y<bottom; y++) damage.push({y,first,last});
}

function appendFractionalBand(damage, previous, frame, top, bottom, oldCursorRow, newCursorRow, step) {
  const cols = frame.cols, spans = [];
  for (let y=top; y<bottom; y++) {
    const before = previous.rows[y], after = frame.rows[y];
    const span = before !== after && cellSpanForBase(after,before);
    if (before.length !== cols || after.length !== cols)
      return appendBandRect(damage,top,bottom,0,cols);
    if (before !== after && !span) {
      // A short edit can arrive as a whole packed row. Compare immutable
      // cells only on isolated replacements. Scrolling and dense patches
      // from a different base still repaint the entire band.
      if (!Array.isArray(after) || previous.rows[y+1] !== frame.rows[y+1] ||
          (y > 0 && previous.rows[y-1] !== frame.rows[y-1]) ||
          !Object.isFrozen(before) || !Object.isFrozen(after))
        return appendBandRect(damage,top,bottom,0,cols);
      appendCellDamage(spans,previous,frame,y,oldCursorRow,newCursorRow);
      continue;
    }
    if (span) spans.push(span);
    if (y === oldCursorRow) spans.push({first:previous.cursor_col,last:previous.cursor_col+1});
    if (y === newCursorRow) spans.push({first:frame.cursor_col,last:frame.cursor_col+1});
  }
  if (spans.length) appendBandSpans(damage,previous,frame,top,bottom,spans,step);
}

function appendBandSpans(damage, previous, frame, top, bottom, spans, step) {
  const cols = frame.cols;
  // Expand each edge to a device pixel that also separates whole glyphs
  // in every row. A proven right edge bounds the next leftward expansion.
  if (spans.length>1) spans.sort((a,b)=>a.first-b.first);
  let first = -1, last = 0;
  for (const span of spans) {
    if (span.last <= last) continue;
    let left = span.first - span.first % step;
    if (first < 0 || left-last >= MIN_CELL_DAMAGE_GAP) {
      while (left>last && splitsBandGlyph(previous,frame,top,bottom,left)) left -= step;
      if (first < 0) first = left;
      else if (left-last >= MIN_CELL_DAMAGE_GAP) {
        appendBandRect(damage,top,bottom,first,last);
        first = left;
      }
    }
    last = Math.min(cols,Math.ceil(span.last/step)*step);
    while (last<cols && splitsBandGlyph(previous,frame,top,bottom,last)) last = Math.min(cols,last+step);
  }
  appendBandRect(damage,top,bottom,first,last);
}

export function backingGeometry(rows, cols, scale = globalThis.devicePixelRatio || 1) {
  if (!Number.isFinite(scale) || scale <= 0 || scale > 4) scale = 1;
  const cssWidth = cols * CELL_WIDTH, cssHeight = rows * CELL_HEIGHT;
  // Cap backing allocation independently of viewport dimensions and device DPR.
  const limit = Math.sqrt(16777216 / (cssWidth * cssHeight));
  // Merge only on an unclamped integer DPR: all opaque cell edges then
  // land on physical pixels, without changing fractional-edge rasterization.
  const mergeBackgrounds = Number.isInteger(scale) && scale <= limit;
  scale = Math.min(scale, limit);
  const width = Math.max(1, Math.floor(cssWidth * scale));
  const height = Math.max(1, Math.floor(cssHeight * scale));
  return {width, height, cssWidth, cssHeight, scale, mergeBackgrounds};
}

function paintBackgrounds(g, frame, damage, merge, paper, covered, bands, opaqueSlots) {
  const cw = CELL_WIDTH, ch = CELL_HEIGHT;
  let backgroundSet = false, previousBackground;
  for (let index=0; index<damage.length; index++) {
    const {y,first,last} = damage[index];
    const row = frame.rows[y];
    const limit = Math.min(last,row.length);
    // Owned, pixel-aligned atlas blits already include both backgrounds of
    // each wide glyph. A blank, native fallback or cold slot keeps the normal
    // background pass for this span. Wallpaper tiles can contain transparency.
    if (opaqueSlots && limit === last) {
      const offset = y * frame.cols;
      let x = first;
      while (x < last && opaqueSlots[offset+x]) x += row[x].width;
      if (x === last) continue;
    }
    let height = 1;
    for (let start=first; start<limit;) {
      const background = row[start].background;
      let end = start+1;
      if (merge) while (end<limit && row[end].background === background) end++;
      // Matching rows share every horizontal run, including wallpaper
      // gaps. Prove equality across the full span before drawing any run.
      if (bands && start === first && limit === last) {
        while (index+1 < damage.length) {
          const next = damage[index+1];
          if (next.y !== y+height || next.first !== first || next.last !== last) break;
          const cells = frame.rows[next.y];
          if (cells.length < last || cells[last-1].background !== row[last-1].background) break;
          let x = first;
          if (end === last) {
            while (x < last-1 && cells[x].background === background) x++;
          } else {
            while (x < last-1 && cells[x].background === row[x].background) x++;
          }
          if (x < last-1) break;
          index++;
          height++;
        }
      }
      if (paper !== undefined && sameCellColor(background,paper)) {
        if (covered) g.clearRect(start*cw,y*ch,(end-start)*cw,height*ch);
        start = end;
        continue;
      }
      // No other operation changes fillStyle during this background pass.
      if (!backgroundSet || background !== previousBackground) {
        g.fillStyle = cssColor(background);
        previousBackground = background;
        backgroundSet = true;
      }
      g.fillRect(start*cw,y*ch,(end-start)*cw,height*ch);
      start = end;
    }
  }
}

// Unaligned pixels blend neighboring rows. Only the unpainted interior
// of a blank wallpaper row can separate damage without touching that blend.
function emptyPaperRow(frame,y,paper) {
  if (frame.cursor_visible && y===frame.cursor_row) return false;
  const row = frame.rows[y];
  if (!Object.isFrozen(row) || row.length !== frame.cols) return false;
  for (let x=0; x<frame.cols; x++) {
    const cell = rowCell(row,x);
    if (cell.width!==1 || cell.text!==' ' || cell.style || cell.underline ||
        !sameCellColor(cell.background,paper)) return false;
  }
  return true;
}

function nearbyPaperGap(frame,row,step,paper) {
  // Search at most one eight-row band on either side. Without a proven
  // gap, extend the repaint to that edge of the canvas.
  for (let i=0; i<8; i++) {
    row += step;
    if (row < 0 || row >= frame.rows.length) break;
    if (emptyPaperRow(frame,row,paper)) return row;
  }
  return step < 0 ? -1 : frame.rows.length;
}

export function paint(canvas, frame, deviceScale = globalThis.devicePixelRatio || 1, retainedRows, options) {
  const sourceFrame = frame;
  // Fullscreen CLIs use the alternate screen. They share the live grid's
  // wallpaper preference while retaining every non-default SGR background.
  const paper = terminalPaper.get(canvas);
  const cursorLayer=options?.cursorLayer===true,cursorLayerRevision=options?.cursorLayerRevision??0;
  const cursorInk=options?.cursorInk;
  if(cursorLayer)frame={...frame,cursor_visible:false};
  const rows = admittedRows(frame.rows);
  if (rows !== frame.rows) frame = {...frame,rows};
  const cw = CELL_WIDTH, ch = CELL_HEIGHT;
  const {width, height, cssWidth, cssHeight, scale, mergeBackgrounds} =
    backingGeometry(frame.rows.length, frame.cols, deviceScale);
  const last = painted.get(canvas);
  const previous = last?.frame;
  if (last?.timer !== undefined) clearTimeout(last.timer);
  const playback = sampleImages(frame.images);
  const rowPixels = ch * scale;
  const cellPixels = cw * scale;
  const fractionalRows = !Number.isInteger(rowPixels);
  // Only bounded ink on the owned grid can be replaced in aligned bands.
  // Images and selections retain their existing composition paths.
  const bandRows = (fractionalRows || !Number.isInteger(cellPixels)) && options?.ownedOpaqueContext === true &&
    Number.isInteger(scale*8) && !frame.selection && (!frame.images || !Object.keys(frame.images).length) &&
    cellBoundedCursorContext(canvas.getContext('2d')) ? alignedCells(rowPixels) : 0;
  // At 125% a 10x20 cell has 12.5x25 device pixels. A vertical copy
  // preserves the horizontal sampling phase. Fractional columns still
  // require a single-row damage band and tracked text layout.
  const scrollAligned = mergeBackgrounds || (scale === deviceScale && cursorLayerRevision > 0 &&
    canvas.ownerDocument?.fonts?.status !== 'loading' && (bandRows === 1 ||
      (!fractionalRows && Number.isInteger(cellPixels) && Number.isInteger(scale*8) &&
       options?.ownedOpaqueContext === true && cellBoundedCursorContext(canvas.getContext('2d')))));
  const paperGaps = fractionalRows && !bandRows && scale === deviceScale && rowPixels >= 4 &&
    paper !== undefined && options?.ownedOpaqueContext === true && cursorLayerRevision > 0 &&
    Object.isFrozen(sourceFrame) && Object.isFrozen(rows) && !frame.selection &&
    (!frame.images || !Object.keys(frame.images).length) && canvas.ownerDocument?.fonts?.status !== 'loading' &&
    cellBoundedCursorContext(canvas.getContext('2d'));
  const full = !last || (playback && frame.selection) || last.cursorLayer!==cursorLayer || last.cursorLayerRevision!==cursorLayerRevision ||
    last.fontRevision !== fontRevision || last.scale !== scale || scrollAligned !== last.scrollAligned ||
    bandRows !== last.bandRows || (fractionalRows && !bandRows && (!paperGaps || !last.paperGaps)) ||
    canvas.width !== width || canvas.height !== height ||
    previous.session !== frame.session || previous.epoch !== frame.epoch ||
    previous.layout !== frame.layout || previous.screen !== frame.screen || previous.cols !== frame.cols ||
    previous.rows.length !== frame.rows.length || previous.selection !== frame.selection;
  const cursorMoved = !full && (previous.cursor_row !== frame.cursor_row ||
    previous.cursor_col !== frame.cursor_col || previous.cursor_shape !== frame.cursor_shape ||
    previous.cursor_visible !== frame.cursor_visible || previous.cursor_color !== frame.cursor_color ||
    last.cursorInk !== cursorInk);
  const oldCursorRow = cursorMoved && previous.cursor_visible ? previous.cursor_row : -1;
  const newCursorRow = cursorMoved && frame.cursor_visible ? frame.cursor_row : -1;
  const canPaintCells = !full && !paperGaps && !frame.selection && Number.isInteger(cellPixels);
  // Local history tiles may retain rows from the exact source last painted.
  // Wire moves remain revision-bound; neither hint can bypass paint guards.
  const retained = retainedRows && previous && retainedRows.base === previous &&
    [retainedRows.from,retainedRows.to,retainedRows.count].every(Number.isInteger) &&
    retainedRows.from >= 0 && retainedRows.to >= 0 && retainedRows.count > 0 &&
    retainedRows.from + retainedRows.count <= previous.rows.length &&
    retainedRows.to + retainedRows.count <= frame.rows.length ? retainedRows : undefined;
  let move = !full && scrollAligned && !frame.selection
    ? rowMoveForBase(sourceFrame,previous.revision) ?? (mergeBackgrounds ? retained : undefined) : undefined;
  if (move && !mergeBackgrounds && (!previous.images || !frame.images ||
      Object.keys(previous.images).length || Object.keys(frame.images).length))
    move = undefined;
  // Only an already-sized backing can have a matching row-copy base.
  const moveContext = move ? canvas.getContext('2d') : null;
  const canCopyRows = typeof moveContext?.drawImage === 'function';
  let copy = false, cursorRepairReady, imageCopyReady;
  const damage = [];
  for (let y = 0; y < frame.rows.length; y++) {
    const before = previous?.rows[y], after = frame.rows[y];
    const advanced = playback && after.imageSlices?.some(({id}) => {
      const image = frame.images[id];
      return (image.timeline || image.stream) && playback.indices.get(image) !== last?.indices?.get(image);
    });
    const changed = full || advanced || before !== after || y === oldCursorRow || y === newCursorRow;
    const inMove = canCopyRows && y >= move.to && y < move.to + move.count;
    if (!full && bandRows && !inMove) {
      if (!changed) continue;
      const start = y - y % bandRows, end = Math.min(start + bandRows,frame.rows.length);
      appendFractionalBand(damage,previous,frame,start,end,oldCursorRow,newCursorRow,alignedCells(cellPixels));
      y = end-1;
      continue;
    }
    if (inMove) {
      const from = move.from + y - move.to;
      // Private cursor-layer ownership pins fonts/context across this exact
      // base and never changes image sampling.
      if (!advanced && after === previous.rows[from] &&
          (!after.imageSlices?.length || (cursorLayer && last.cursorLayer && after.length === frame.cols &&
            options?.ownedOpaqueContext === true && (imageCopyReady ??= cellBoundedCursorContext(moveContext)) &&
            sameImagePaint(previous,frame,y,from))) &&
          !(frame.cursor_visible && frame.cursor_row === y)) {
        const cursor = previous.cursor_visible && previous.cursor_row === from;
        if (!cursor || (after.length === frame.cols && options?.ownedOpaqueContext === true &&
            last.cursorCellBounded && (cursorRepairReady ??= cellBoundedCursorContext(moveContext)))) {
          // Certified image rows already contain the exact composited pixels;
          // the same integer row translation preserves their sampling phase.
          copy ||= changed;
          const curves = scale !== 1 && !after.imageSlices?.length && curveSpan(after);
          if (curves || cursor) {
            const spans = curves ? [curves] : [];
            if (cursor) spans.push({first:previous.cursor_col,last:previous.cursor_col+1});
            // The copied row is exactly the new row. Expand both repairs
            // against its glyphs, never the overwritten destination.
            appendBandSpans(damage,frame,frame,y,y+1,spans,alignedCells(cellPixels));
          }
          continue;
        }
      }
      // The copy can cover this row with source images or an old cursor.
    } else if (!changed) continue;
    if (!advanced && canPaintCells && !inMove && before.length === frame.cols && after.length === frame.cols &&
        sameImagePaint(previous,frame,y)) {
      appendCellDamage(damage, previous, frame, y, oldCursorRow, newCursorRow);
    } else {
      damage.push({y, first: 0, last: frame.cols});
    }
  }
  let clearBand;
  if (paperGaps && !full && damage.length && damage.length < rows.length) {
    // Outside this interval the rows and cursor are unchanged. Extend
    // through all occupied neighbors, then clear to each blank midpoint.
    const start = nearbyPaperGap(frame,damage[0].y,-1,paper)+1;
    const end = nearbyPaperGap(frame,damage[damage.length-1].y,1,paper);
    damage.length = 0;
    appendBandRect(damage,start,end,0,frame.cols);
    if (start || end<rows.length) {
      const top = start ? Math.round((start-.5)*rowPixels) : 0;
      const bottom = end<rows.length ? Math.round((end+.5)*rowPixels) : height;
      clearBand = {top,height:bottom-top};
    }
  }
  // Keep the original public frame for replay. The private comparison frame
  // can contain dense backing rows without array indexing and a hidden cursor.
  // Copy only primitive options so repeated replays never retain older states.
  const state = {frame,source:sourceFrame,scale,deviceScale,bandRows,scrollAligned,paperGaps,fontRevision,cursorLayer,cursorLayerRevision,cursorInk,
    ownedOpaqueContext:options?.ownedOpaqueContext === true,cursorCellBounded:last?.cursorCellBounded === true};
  if (!damage.length && !copy) {
    rememberPaint(canvas,state,playback);
    return;
  }
  // Canvas mutations after this point can fail partway. A recovery must
  // perform a full repaint even if it has the same grid and row references.
  painted.delete(canvas);
  if (playback && !full && !copy && mergeBackgrounds && !cursorMoved && !move &&
      options?.ownedOpaqueContext === true && damage.every(({y,first,last}) =>
        first === 0 && last === frame.cols && previous.rows[y] === frame.rows[y] &&
        opaqueImageRow(frame,y,playback))) {
    const g = canvas.getContext('2d');
    if (cellBoundedCursorContext(g)) {
      g.setTransform(scale,0,0,scale,0,0);
      paintImages(canvas,g,frame,damage,cw,ch,playback);
      rememberPaint(canvas,state,playback);
      return;
    }
  }
  const materializedRows = rows !== sourceFrame.rows && damage.length > 0;
  if (materializedRows && canPaintCells && !move && !playback && mergeBackgrounds &&
      cursorLayer && options?.ownedOpaqueContext === true && scale === 1)
    alignDenseDamage(damage,frame,canvas);
  if (materializedRows) {
    // Drawing helpers read only damaged spans, including complete wide pairs.
    // Reuse a transient row array and clear touched entries in finally so no
    // cell references outlive this synchronous paint.
    scratchRasterRows.length = rows.length;
    for (const {y,first,last} of damage) {
      const row = rows[y];
      if (Array.isArray(row)) scratchRasterRows[y] = row;
      else if (first === 0 && last === row.length) {
        scratchRasterRows[y] = Object.assign(row.slice(), {imageSlices:row.imageSlices});
      } else {
        const raster = scratchRasterRows[y] ??= Object.assign(new Array(row.length), {imageSlices:row.imageSlices});
        for (let x=first; x<last; x++) raster[x] = row.cell(x);
      }
    }
    frame = {...frame,rows:scratchRasterRows};
  }
  try {
  // Assigning a dimension clears and resets Canvas even if the value is unchanged.
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  if (canvas.style.width !== `${cssWidth}px`) canvas.style.width = `${cssWidth}px`;
  if (canvas.style.height !== `${cssHeight}px`) canvas.style.height = `${cssHeight}px`;
  const g = moveContext ?? canvas.getContext('2d');
  g.setTransform(1, 0, 0, 1, 0, 0);
  // Default active grids can mix native and cached ink. WebKit's
  // readback-optimized surface uses different font antialiasing.
  const defaultScroll = copy && cursorLayer && options?.ownedOpaqueContext === true && mergeBackgrounds &&
    defaultInkContext(g);
  // One span per consecutive exposed row, with whole physical cell edges.
  // HiDPI keeps its bounded copy but also overwrites every opaque span.
  const viewportScroll = defaultScroll &&
    (move.from === 0 || move.to === 0) && move.count + move.from + move.to === rows.length &&
    damage.length === rows.length - move.count &&
    damage.every(({y,first,last},i) => y === (move.to ? 0 : move.count) + i &&
      first >= 0 && last <= frame.cols && rows[y].length === frame.cols);
  const opaqueScroll = viewportScroll && paper === undefined;
  if (opaqueScroll && scale === 1) {
    // The canvas edge clips exactly the discarded rows.
    g.drawImage(canvas,0,(move.to-move.from)*rowPixels);
  } else if (copy) {
    // Even opaque backgrounds can have partial alpha where adjacent
    // fractional columns meet. Replace the destination, including seams.
    const replace = paper !== undefined || bandRows === 1;
    if (replace) {
      g.save();
      g.beginPath();
      g.rect(0,move.to*rowPixels,width,move.count*rowPixels);
      g.clip();
      g.globalCompositeOperation = 'copy';
    }
    try {
      g.drawImage(canvas,0,move.from*rowPixels,width,move.count*rowPixels,
        0,move.to*rowPixels,width,move.count*rowPixels);
    } finally {
      if (replace) g.restore();
    }
  }
  // Main fallback ink can retain this font; atlas/mask setup writes only
  // its own offscreen contexts, and each styled glyph restores this state.
  g.font = TERMINAL_FONT; g.textBaseline = 'top';
  // Integer backing pixels allow a pixel-for-pixel copy of a glyph tile.
  const plan = mergeBackgrounds ? planGlyphAtlas(canvas,g,frame,damage,scale,paper,defaultScroll,
    !full && !copy && cursorLayer && options?.ownedOpaqueContext === true) : null;
  const drawTiles = plan && !plan.warm && (tiles => drawGlyphTiles(canvas,g,tiles,scale,plan,paper));
  const batched = drawTiles && paintPalette(canvas,g,frame,damage,plan,scale,drawTiles,paper);
  const canvasAtlas = plan?.warm || (drawTiles && !batched && drawTiles(plan.tiles));
  const slots = batched || canvasAtlas ? plan.slots : null;
  const rasterized = mergeBackgrounds && !slots && paintTruecolor.withCoverage(canvas,g,frame,damage,scale,paper);
  // Only our explicitly owned context guarantees no outside clip. Integer
  // background spans then replace every damaged pixel, even for a tiny edit.
  const backgroundBands = !rasterized && !batched && options?.ownedOpaqueContext === true && mergeBackgrounds &&
    g.globalAlpha === 1 && g.globalCompositeOperation === 'source-over' &&
    (!g.filter || g.filter === 'none') && !g.shadowBlur && !g.shadowOffsetX && !g.shadowOffsetY;
  // Keep the small-update clear for animated frames and for wallpaper,
  // where clearing each transparent gap can cost more than one span.
  const manySpans = damage.length >= 8;
  const covered = backgroundBands && !full && !copy && (manySpans || (paper === undefined && !playback)) &&
    damage.every(({y,first,last}) => first >= 0 && last <= frame.cols && last <= frame.rows[y].length);
  // Raster bands already replace every pixel. Shared Canvas callers keep
  // their arbitrary-clip-compatible clear even with neutral blend properties.
  if (clearBand) g.clearRect(0,clearBand.top,width,clearBand.height);
  else if (!rasterized && !batched && !covered && !opaqueScroll) {
    if (damage.length === frame.rows.length && damage.every(span => span.first === 0 && span.last === frame.cols)) {
      g.clearRect(0, 0, width, height);
    } else if (bandRows) {
      // Clearing rows separately would leave partially erased edge pixels.
      for (let i=0; i<damage.length;) {
        const {y,first,last} = damage[i], top = y*rowPixels;
        const left = first * cellPixels, right = last === frame.cols ? width : last * cellPixels;
        g.clearRect(left,top,right-left,Math.min(bandRows*rowPixels,height-top));
        // The final short band can itself have several disjoint rectangles.
        i += Math.min(bandRows,frame.rows.length-y);
      }
    } else for (let i=0; i<damage.length; i++) {
      const {y,first,last} = damage[i];
      // Wallpaper still needs a transparent base. Join only matching
      // horizontal spans in the proven sequence of exposed rows.
      if (viewportScroll) {
        while (i+1 < damage.length && damage[i+1].first === first && damage[i+1].last === last) i++;
      }
      const left = first * cellPixels, right = last === frame.cols ? width : last * cellPixels;
      g.clearRect(left, y * rowPixels, right - left, (damage[i].y-y+1)*rowPixels);
    }
  }
  g.setTransform(scale, 0, 0, scale, 0, 0);
  // A wide glyph can cover its trailing cell, so its background goes down first.
  if (!rasterized && !batched)
    paintBackgrounds(g,frame,damage,mergeBackgrounds,paper,covered,backgroundBands,
      backgroundBands && paper === undefined && canvasAtlas ? slots : null);
  if (!(rasterized && rasterized.completeInk)) {
    // Styled ink restores this actual outer alpha after each glyph. Atlas
    // textures keep their independent explicit alpha setup.
    const baseAlphaReady = !batched && g.globalAlpha === 1;
    const stripBlits = canvasAtlas && (plan.warm || plan.tiles.length > 1) && backgroundBands;
    const boundedSpaces = covered && manySpans;
    const useInkSpans = boundedSpaces && !slots && !frame.selection;
    for (const {y,first,last} of damage) {
      const row = frame.rows[y];
      if (useInkSpans && row[first]?.text === ' ' && paintPlainUnderlineSpan(g,row,first,last,y)) continue;
      // Matching endpoints justify preparing a common color without scanning the span.
      // Each interior cell can still select its own foreground.
      const head = row[first], tail = row[last-1];
      const foregroundReady = useInkSpans && last-first >= 4 && head?.width === 1 && tail?.width === 1 &&
        head.text !== ' ' && tail.text !== ' ' && head.style === 0 && tail.style === 0 &&
        head.foreground === tail.foreground ? head.foreground : undefined;
      const outerFill = foregroundReady !== undefined ? g.fillStyle : undefined;
      if (foregroundReady !== undefined) g.fillStyle = cssColor(foregroundReady);
      try {
        for (let x = first, limit = Math.min(last, row.length); x < limit; x++) {
          const index = slots?.[y*frame.cols+x];
          if (index) {
            if (batched) continue;
            const {source,width,height,columns,positions} = canvasAtlas;
            // Newly placed tiles use a slot-to-position table. Warm slots
            // already address the current layout, including any row gaps.
            const pos = positions ? positions[index-1] : index-1;
            const span = row[x].width;
            const left = pos % columns * width;
            const top = Math.floor(pos / columns) * height;
            let columnsToDraw = span;
            if (stripBlits) {
              const sourceEnd = (Math.floor(pos/columns)+1)*columns;
              while (x+columnsToDraw < limit && pos+columnsToDraw < sourceEnd) {
                const next = slots[y*frame.cols+x+columnsToDraw];
                if (!next || (positions ? positions[next-1] : next-1) !== pos+columnsToDraw) break;
                // Every admitted wide tile includes its continuation and
                // both backgrounds within the same atlas row and damage span.
                columnsToDraw += row[x+columnsToDraw].width;
              }
            }
            // Neutral, pixel-aligned adjacent tiles share the same 1:1 sampling.
            // Never cross an atlas row, dirty interval or missing slot.
            g.drawImage(source,left,top,width*columnsToDraw,height,x*cw,y*ch,cw*columnsToDraw,ch);
            x += columnsToDraw-1;
          } else if (!rasterized || !canRasterizeInk(row[x])) {
            paintCellInk(g,row[x],x*cw,y*ch,true,baseAlphaReady,boundedSpaces,foregroundReady);
          }
        }
      } finally {
        if (foregroundReady !== undefined) g.fillStyle = outerFill;
      }
    }
  }
  paintImages(canvas,g,frame,damage,cw,ch,playback);
  if (frame.selection) {
    // Selection disables partial-cell damage. The other rows still contain
    // their translucent overlay, which would darken if composited twice.
    const cleared = full ? null : new Set(damage.map(span=>span.y));
    g.fillStyle = '#78a8f46b';
    for (const {row,first,last} of frame.selection) {
      if (full || cleared.has(row)) g.fillRect(first*cw,row*ch,(last-first)*cw,ch);
    }
  }
  let cursorCellBounded = frame.cursor_visible && last?.cursorCellBounded === true;
  if(frame.cursor_visible && damage.some(({y,first,last}) =>
      y===frame.cursor_row && frame.cursor_col>=first && frame.cursor_col<last)){
    const x=frame.cursor_col*cw,y=frame.cursor_row*ch,width=cw*cursorWidth(frame);g.fillStyle=g.strokeStyle=frame.cursor_color ?? '#9ac6ff';
    if(frame.cursor_shape==='beam')g.fillRect(x,y,2,ch);
    else if(frame.cursor_shape==='underline')g.fillRect(x,y+ch-2,width,2);
    else if(cursorInk){
      g.fillRect(x,y,width,ch);
      paintCursorGlyph(g,frame.rows[frame.cursor_row][frame.cursor_col],x,y,cursorInk);
    }
    else g.strokeRect(x+.5,y+.5,width-1,ch-1);
    cursorCellBounded = options?.ownedOpaqueContext === true && scrollAligned && cellBoundedCursorContext(g);
  }
  state.cursorCellBounded = cursorCellBounded;
  rememberPaint(canvas,state,playback);
  } finally {
    if (materializedRows) {
      for (const {y} of damage) scratchRasterRows[y] = undefined;
    }
  }
}
