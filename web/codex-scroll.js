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
  // Two sidebars require three independent clips. Until that layout has an
  // unambiguous match, show the current raw screen directly.
  return columns.length > 1 ? -2 : (columns[0] ?? -1);
}

export function frameKeys(frame, cache = new WeakMap()) {
  const cut = divider(frame);
  if (cut === -2) return null;
  const left = [],
    right = [];
  for (const row of frame.rows) {
    if (cut >= 0 && rowCell(row, cut).text !== '│') return null;
    let entry = cache.get(row);
    if (!entry || entry.cut !== cut || entry.cols !== frame.cols) {
      const cells = Array.from({ length: frame.cols }, (_, i) => rowCell(row, i));
      entry = {
        cols: frame.cols,
        cut,
        left: JSON.stringify(cut < 0 ? cells : cells.slice(0, cut)),
        right: cut < 0 ? null : JSON.stringify(cells.slice(cut + 1)),
      };
      cache.set(row, entry);
    }
    left.push(entry.left);
    if (cut >= 0) right.push(entry.right);
  }
  return { left, right, cut, cols: frame.cols };
}

export function detectPane(from, to, direction) {
  if (!from || !to || from.cols !== to.cols || from.cut !== to.cut) return null;
  const { cut, cols } = from;
  const left = detectShift(from.left, to.left, direction, cut >= 0);
  if (cut < 0) return left && { ...left, first: 0, end: cols };
  const right = detectShift(from.right, to.right, direction, true);
  if (Boolean(left) === Boolean(right)) return null;
  return left ? { ...left, first: 0, end: cut } : { ...right, first: cut + 1, end: cols };
}
export const remainingTravel = (pixels, elapsed) =>
  pixels * (1 - Math.min(1, Math.max(0, elapsed / 82))) ** 2 || 0;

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
  const context = canvas.getContext('2d');
  const copy = () => {
    const image = canvas.ownerDocument.createElement('canvas');
    image.width = canvas.width;
    image.height = canvas.height;
    image.getContext('2d').drawImage(canvas, 0, 0);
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
      context.drawImage(raw, 0, 0);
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
    const offset = Math.round(remainingTravel(travel.pixels, clock() - travel.started));
    // Only the moving rectangle was modified by the preceding animation
    // frame. Restoring the full canvas would upload fixed panes every tick.
    const { x: restoreX, width: restoreWidth, top: restoreTop, bottom: restoreBottom } = travel;
    context.drawImage(
      raw,
      restoreX,
      restoreTop,
      restoreWidth,
      restoreBottom - restoreTop,
      restoreX,
      restoreTop,
      restoreWidth,
      restoreBottom - restoreTop,
    );
    if (Math.abs(offset) < 0.25) {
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
    context.drawImage(old, x, edge - delta + offset, width, amount, x, edge, width, amount);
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
      if (gesture && gesture.direction !== direction) stop();
      if (!sameSurface() || previous.frame.screen !== 'alternate') {
        stop();
        return;
      }
      if (!gesture && previous?.frame) {
        raw = copy();
        previous.keys = keys(previous.frame);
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
  for (const name of ['pointerdown', 'keydown', 'beforeinput', 'compositionstart', 'blur'])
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
      const old = raw,
        oldFrame = previous;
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
        oldFrame.keys.right.every((key, i) => key === previous.keys.right[i]);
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
        const tail = remainingTravel(travel.pixels, clock() - travel.started);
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
        started: clock() - 6,
      };
      draw();
    },
  };
}
