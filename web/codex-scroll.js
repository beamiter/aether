import { rowCell } from './channel-rows.js';

// Compare complete cells, including wide continuations and rendition. Never
// infer row locations from JavaScript string length or glyph measurements.
export function rowKeys(frame) {
  return frame.rows.map((row) =>
    JSON.stringify(Array.from({ length: frame.cols }, (_, col) => rowCell(row, col))),
  );
}
export function detectShift(from, to, direction) {
  if (direction < 0) {
    const hit = detectShift(to, from, 1);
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
  return best && from.every((row, i) => (i >= best.top && i < best.bottom) || row === to[i])
    ? best
    : null;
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
  const keys = (frame) =>
    frame.rows.map((row) => {
      let key = rowCache.get(row);
      if (key === undefined) {
        key = rowKeys({ ...frame, rows: [row] })[0];
        rowCache.set(row, key);
      }
      return key;
    });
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
    context.drawImage(raw, 0, 0);
    if (Math.abs(offset) < 0.25) {
      travel = null;
      return;
    }
    const { top, bottom, delta, old } = travel;
    context.save();
    context.beginPath();
    context.rect(0, top, canvas.width, bottom - top);
    context.clip();
    context.clearRect(0, top, canvas.width, bottom - top);
    context.drawImage(
      raw,
      0,
      top,
      canvas.width,
      bottom - top,
      0,
      top - offset,
      canvas.width,
      bottom - top,
    );
    // The previous raw frame supplies only the newly uncovered edge.
    context.save();
    context.beginPath();
    context.rect(0, offset > 0 ? bottom - offset : top, canvas.width, Math.abs(offset));
    context.clip();
    context.drawImage(
      old,
      0,
      top,
      canvas.width,
      bottom - top,
      0,
      top + delta - offset,
      canvas.width,
      bottom - top,
    );
    context.restore();
    context.restore();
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
      const shift = detectShift(oldFrame.keys, previous.keys, gesture.direction);
      if (!shift) {
        travel = null;
        return;
      }
      const height = canvas.height / frame.rows.length,
        delta = shift.rows * height;
      let pixels = delta;
      if (travel && travel.top === shift.top * height && travel.bottom === shift.bottom * height) {
        const tail = remainingTravel(travel.pixels, clock() - travel.started);
        pixels += Math.max(-Math.abs(delta), Math.min(Math.abs(delta), tail));
      }
      // One previous raw frame bounds both retained pixels and travel distance.
      pixels = Math.max(-Math.abs(delta), Math.min(Math.abs(delta), pixels));
      travel = {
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
