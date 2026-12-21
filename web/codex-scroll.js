import { rowCell } from './channel-rows.js';

// Compare complete cells, including wide continuations and rendition. Never
// infer row locations from JavaScript string length or glyph measurements.
export function rowKeys(frame) {
  return frame.rows.map((row) =>
    JSON.stringify(Array.from({ length: frame.cols }, (_, col) => rowCell(row, col))),
  );
}
export function detectShift(from, to, direction, split = false) {
  if (direction < 0) {
    const hit = detectShift(to, from, 1, split);
    return hit ? { ...hit, rows: -hit.rows } : null;
  }
  const n = from.length;
  if (direction !== 1 || n !== to.length || n < 6 || n > 512) return null;
  const top = from.findIndex((row, i) => row !== to[i]);
  if (top < 0) return null;
  let end = n;
  while (end > top && from[end - 1] === to[end - 1]) end--;
  let best = null,
    score = 2;
  for (let distance = 1; distance <= Math.min(12, Math.floor(n / 3)); distance++) {
    let start = top,
      weight = 0,
      first = null,
      distinct = false;
    for (let i = top; i < end - distance; i++) {
      if (from[i] !== to[i + distance]) {
        start = i + 1;
        weight = 0;
        first = null;
        distinct = false;
        continue;
      }
      // Repeated blank or identical lines cannot establish translation.
      if (from[i] !== to[i]) {
        weight++;
        distinct ||= first !== null && first !== from[i];
        first ??= from[i];
      }
      if (!distinct || weight < score) continue;
      if (weight === score && (!best || best.rows !== distance || best.top !== start)) {
        best = null;
        continue;
      }
      score = weight;
      best = { top: start, bottom: i + distance + 1, rows: distance };
    }
  }
  return best &&
    (split || from.every((row, i) => (i >= best.top && i < best.bottom) || row === to[i]))
    ? best
    : null;
}
// A header label and a continuous physical divider distinguish native
// sidebars from box drawing in source text. Width-zero continuation cells
// still occupy their column and must not be flattened into JavaScript text.
function divider(frame) {
  const header = frame.rows[0];
  if (!header) return -1;
  const columns = [];
  const text = (first, last) => {
    let value = '';
    for (let x = first; x < last; x++) value += rowCell(header, x).text;
    return value;
  };
  for (let x = 8; x < frame.cols - 1; x++) {
    if (rowCell(header, x).text !== '│') continue;
    const left = text(0, x);
    const right = text(x + 1, frame.cols);
    if (left.includes('Command Center') || right.includes('×')) columns.push(x);
  }
  // Admit two rails only with both sidebar headers in their outer panes.
  if (columns.length > 2) return -2;
  if (columns.length === 2) {
    if (
      !text(0, columns[0]).includes('Command Center') ||
      !text(columns[1] + 1, frame.cols).includes('×')
    )
      return -2;
    return columns;
  }
  return columns[0] ?? -1;
}

// Initial channel snapshots use CSS colors; packed deltas can use RGB integers.
// Compare their rendered values so transport representation cannot cancel motion.
function colorKey(value) {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value)
    ? Number.parseInt(value.slice(1), 16)
    : value;
}

// Most cells in a row share a rendition. Keep each cell's text boundary,
// but serialize the attributes only at run boundaries. This avoids filling
// the first wheel handler with thousands of per-cell objects and CSS strings.
function paneKey(row, start, end) {
  const text = [], runs = [];
  let last = null;
  for (let x = start; x < end; x++) {
    const cell = rowCell(row, x);
    text.push(cell.text);
    if (
      last && cell.width === last.width && cell.style === last.style &&
      cell.foreground === last.foreground && cell.background === last.background &&
      cell.underline === last.underline && cell.underline_color === last.underline_color &&
      cell.hyperlink_id === last.hyperlink_id
    ) continue;
    last = cell;
    const fg = colorKey(cell.foreground);
    const bg = colorKey(cell.background);
    const line = colorKey(cell.underline_color);
    const prev = runs.at(-1);
    if (
      prev && prev[1] === cell.width && prev[2] === cell.style &&
      prev[3] === fg && prev[4] === bg && prev[5] === cell.underline &&
      prev[6] === line && prev[7] === cell.hyperlink_id
    ) continue;
    runs.push([x - start, cell.width, cell.style, fg, bg, cell.underline, line, cell.hyperlink_id]);
  }
  return JSON.stringify([text, runs]);
}

export function frameKeys(frame, cache = new WeakMap()) {
  const dividerColumns = divider(frame);
  if (dividerColumns === -2) return null;
  const columns = Array.isArray(dividerColumns)
    ? dividerColumns
    : dividerColumns < 0
      ? []
      : [dividerColumns];
  const cut = Array.isArray(dividerColumns) ? columns.join(',') : dividerColumns;
  const ranges = [...columns, frame.cols].map((end, i) => [
    i === 0 ? 0 : columns[i - 1] + 1,
    end,
  ]);
  const panes = ranges.map(() => []);
  for (const row of frame.rows) {
    if (columns.some((x) => rowCell(row, x).text !== '│')) return null;
    let entry = cache.get(row);
    if (!entry || entry.cut !== cut || entry.cols !== frame.cols) {
      entry = {
        cut,
        cols: frame.cols,
        panes: ranges.map(([start, end]) => paneKey(row, start, end)),
      };
      cache.set(row, entry);
    }
    entry.panes.forEach((key, i) => panes[i].push(key));
  }
  return {
    cut,
    cols: frame.cols,
    ranges,
    panes,
    left: panes[0],
    right: panes[1] ?? [],
  };
}

export function detectPane(from, to, direction) {
  if (!from || !to || from.cols !== to.cols || from.cut !== to.cut) return null;
  const hits = from.panes
    .map((pane, i) => {
      const hit = detectShift(pane, to.panes[i], direction, from.panes.length > 1);
      return hit && { ...hit, first: from.ranges[i][0], end: from.ranges[i][1] };
    })
    .filter(Boolean);
  return hits.length === 1 ? hits[0] : null;
}
export const remainingTravel = (pixels, elapsed, duration = 64) =>
  pixels * (1 - Math.min(1, Math.max(0, elapsed / duration))) ** 2 || 0;

export function installCodexScroll({
  canvas,
  eligible,
  getOwner,
  clock = () => performance.now(),
  request = globalThis.requestAnimationFrame,
  cancel = globalThis.cancelAnimationFrame,
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
}) {
  if (!canvas.ownerDocument?.createElement || !request)
    return {
      stop() {},
      paint(frame, paint) {
        paint();
      },
    };
  const reduced = () =>
    globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const rowCache = new WeakMap();
  const keys = (frame) => frameKeys(frame, rowCache);
  let previous = null,
    raw = null,
    travel = null,
    ticket = null,
    gesture = null,
    expiry = null;
  let lastDirection = 0,
    lastWheel = -Infinity,
    nextDuration = 64;
  const context = canvas.getContext('2d');
  const snapshots = [];
  const copy = () => {
    // A status-only publication can retain the older exposed strip.
    // Keep that source and the latest raw frame immutable while copying.
    let image = snapshots.find((item) => item !== raw && item !== travel?.old);
    if (!image) {
      image = canvas.ownerDocument.createElement('canvas');
      snapshots.push(image);
    }
    if (image.width !== canvas.width) image.width = canvas.width;
    if (image.height !== canvas.height) image.height = canvas.height;
    const source = image.getContext('2d');
    source.clearRect(0, 0, canvas.width, canvas.height);
    source.drawImage(canvas, 0, 0);
    return image;
  };
  function sameSurface() {
    return (
      previous &&
      previous.owner === getOwner() &&
      getOwner() != null &&
      previous.width === canvas.width &&
      previous.height === canvas.height
    );
  }
  function restoreRaw() {
    if (
      raw &&
      travel &&
      sameSurface() &&
      raw.width === canvas.width &&
      raw.height === canvas.height
    ) {
      const { x, top, width, bottom } = travel;
      context.drawImage(raw, x, top, width, bottom - top, x, top, width, bottom - top);
    }
  }
  function stop() {
    if (ticket !== null) cancel(ticket);
    if (expiry !== null) clearTimer(expiry);
    ticket = null;
    expiry = null;
    restoreRaw();
    raw = null;
    travel = null;
    gesture = null;
    snapshots.length = 0;
  }
  function valid() {
    return (
      !reduced() &&
      canvas.width * canvas.height <= 8_388_608 &&
      eligible() &&
      getOwner() != null &&
      gesture?.owner === getOwner() &&
      gesture.width === canvas.width &&
      gesture.height === canvas.height &&
      clock() < gesture.deadline &&
      !canvas.ownerDocument.hidden
    );
  }
  function draw() {
    ticket = null;
    if (!travel) return;
    if (!valid()) {
      stop();
      return;
    }
    const offset = Math.round(
      remainingTravel(travel.pixels, clock() - travel.started, travel.duration),
    );
    if (Math.abs(offset) < 0.25) {
      restoreRaw();
      travel = null;
      return;
    }
    const { top, bottom, delta, old, x, width } = travel;
    const height = bottom - top;
    // Only copy the visible parts of each source. The other pane and
    // separator remain untouched on the live canvas.
    const amount = Math.abs(offset);
    const start = Math.max(0, offset);
    context.clearRect(x, top, width, height);
    context.drawImage(
      raw,
      x,
      top + start,
      width,
      height - amount,
      x,
      top + Math.max(0, -offset),
      width,
      height - amount,
    );
    const edge = offset > 0 ? bottom - amount : top;
    context.drawImage(
      old,
      x,
      edge - delta + offset,
      width,
      amount,
      x,
      edge,
      width,
      amount,
    );
    ticket = request(draw);
  }
  canvas.addEventListener(
    'wheel',
    (event) => {
      if (
        !event.defaultPrevented ||
        reduced() ||
        canvas.width * canvas.height > 8_388_608 ||
        !eligible() ||
        !event.deltaY ||
        event.shiftKey ||
        event.metaKey
      ) {
        stop();
        return;
      }
      const direction = event.deltaY < 0 ? 1 : -1;
      nextDuration =
        clock() - lastWheel < 250 && lastDirection !== direction ? 44 : travel ? 48 : 64;
      lastWheel = clock();
      lastDirection = direction;
      if (gesture && gesture.direction !== direction) stop();
      if (!sameSurface() || previous.frame.screen !== 'alternate') {
        stop();
        return;
      }
      gesture = {
        direction,
        owner: getOwner(),
        width: canvas.width,
        height: canvas.height,
        deadline: clock() + 250,
      };
      if (expiry !== null) clearTimer(expiry);
      expiry = setTimer(stop, 250);
    },
    { passive: true },
  );
  for (const name of [
    'pointerdown',
    'keydown',
    'beforeinput',
    'compositionstart',
    'blur',
  ])
    canvas.ownerDocument.addEventListener(name, stop, true);
  globalThis.addEventListener?.('resize', () => {
    stop();
    previous = null;
    raw = null;
  });
  return {
    stop,
    paint(frame, paint) {
      if (ticket !== null) {
        cancel(ticket);
        ticket = null;
      }
      // Capture the still-visible source only when a publication arrives.
      // Wheel dispatch stays free of canvas uploads and full-grid signatures.
      // A reversal already restored the last raw frame in stop().
      const oldFrame = previous;
      if (!raw && valid() && sameSurface()) {
        raw = copy();
        if (oldFrame && !oldFrame.keys) oldFrame.keys = keys(oldFrame.frame);
      }
      const old = raw;
      restoreRaw();
      paint();
      const active = valid() && frame.screen === 'alternate';
      previous = {
        frame,
        owner: getOwner(),
        width: canvas.width,
        height: canvas.height,
        layout: frame.layout,
        keys: active ? keys(frame) : null,
      };
      if (!active) {
        travel = null;
        stop();
        return;
      }
      raw = copy();
      if (
        !valid() ||
        !old ||
        !oldFrame?.keys ||
        oldFrame.owner !== previous.owner ||
        oldFrame.width !== previous.width ||
        oldFrame.height !== previous.height ||
        oldFrame.layout !== previous.layout ||
        !previous.keys
      ) {
        travel = null;
        return;
      }
      // Cursor/status publications can retain identical text while a wheel
      // transition is running. Continue that transition against the refreshed
      // raw pixels instead of snapping to its destination.
      const sameRows =
        oldFrame.keys.cut === previous.keys.cut &&
        oldFrame.keys.cols === previous.keys.cols &&
        oldFrame.keys.left.every((key, i) => key === previous.keys.left[i]) &&
        oldFrame.keys.right.every((key, i) => key === previous.keys.right[i]) &&
        (!oldFrame.keys.panes ||
          oldFrame.keys.panes.every((pane, p) =>
            pane.every((key, i) => key === previous.keys.panes?.[p]?.[i]),
          ));
      if (sameRows && travel) {
        draw();
        return;
      }
      const shift = detectPane(oldFrame.keys, previous.keys, gesture.direction);
      if (!shift) {
        travel = null;
        return;
      }
      const height = canvas.height / frame.rows.length,
        delta = shift.rows * height;
      const x = Math.round((canvas.width * shift.first) / frame.cols);
      const width = Math.round((canvas.width * shift.end) / frame.cols) - x;
      let pixels = delta;
      if (
        travel &&
        travel.x === x &&
        travel.width === width &&
        travel.top === shift.top * height &&
        travel.bottom === shift.bottom * height
      ) {
        const tail = remainingTravel(
          travel.pixels,
          clock() - travel.started,
          travel.duration,
        );
        pixels += Math.max(-Math.abs(delta), Math.min(Math.abs(delta), tail));
      }
      // One previous raw frame bounds both retained pixels and travel distance.
      pixels = Math.max(-Math.abs(delta), Math.min(Math.abs(delta), pixels));
      travel = {
        x,
        width,
        top: shift.top * height,
        bottom: shift.bottom * height,
        delta,
        old,
        pixels,
        duration: nextDuration,
        started: clock() - 8,
      };
      draw();
    },
  };
}
