const BUTTONS = ['left', 'middle', 'right'];

function sameOwner(left, right) {
  return left && right && left.session === right.session && left.epoch === right.epoch && left.layout === right.layout &&
    left.screen === right.screen && left.attachment === right.attachment && left.mouse.generation === right.mouse.generation &&
    left.mouse.tracking === right.mouse.tracking;
}

function pointAt({left, top, width, height}, frame, event, clamp = false) {
  if (!(width > 0 && height > 0) || !Number.isFinite(event.clientX) || !Number.isFinite(event.clientY)) {
    return null;
  }
  const x = event.clientX - left, y = event.clientY - top;
  let col = Math.floor(x * frame.cols / width), row = Math.floor(y * frame.rows.length / height);
  if (clamp) {
    col = Math.max(0, Math.min(frame.cols - 1, col));
    row = Math.max(0, Math.min(frame.rows.length - 1, row));
  } else if (!(row >= 0 && row < frame.rows.length && col >= 0 && col < frame.cols)) {
    return null;
  }
  const size = frame.mouse.pixels;
  if (!size) return {row, col};
  return {row, col, pixels: {
    x: Math.max(0, Math.min(size.width - 1, Math.floor(x * size.width / width))),
    y: Math.max(0, Math.min(size.height - 1, Math.floor(y * size.height / height))),
  }};
}

function sameMotion(left, right) {
  const samePosition = right.pixels
    ? left.pixels?.x === right.pixels.x && left.pixels?.y === right.pixels.y
    : left.row === right.row && left.col === right.col;
  return samePosition && left.button === right.button && left.alt === right.alt && left.ctrl === right.ctrl;
}

export function installTerminalMouse({canvas, getFrame, send, focus, selectText, canRelease = () => false, getWindowBackend = () => null}) {
  let drag = null;
  let suppressClick = false;
  let fastFlight = null;
  let pendingMotion = null;
  let pendingWheels = [];
  let wheelWait = null;
  let wheelFraction = null;
  let recentMotion = null;

  function owner(pendingWheel = false) {
    const frame = getFrame(pendingWheel);
    if (frame?.mouse && frame.mouse.tracking !== 'off') return frame;
    return null;
  }

  function pointerOwner() {
    const frame = owner();
    return frame?.mouse.tracking === 'alternate_scroll' ? null : frame;
  }

  function report(frame, kind, point, button, event) {
    return {
      layout: String(frame.layout), revision: String(frame.revision), generation: frame.mouse.generation, kind, ...point,
      button, alt: Boolean(event?.altKey), ctrl: Boolean(event?.ctrlKey),
    };
  }

  function wheelGeometry(frame) {
    const {left, top, width, height} = canvas.getBoundingClientRect();
    if (![left, top, width, height].every(Number.isFinite) || !(width > 0 && height > 0) ||
        !(frame?.cols > 0 && frame.rows?.length > 0) ||
        !Number.isFinite(height / frame.rows.length) || !(height / frame.rows.length > 0) ||
        !Number.isFinite(width / frame.cols) || !(width / frame.cols > 0)) return null;
    return [left, top, width, height, frame.cols, frame.rows.length];
  }

  function sameGeometry(left, right) {
    return left && right && left.every((value, index) => value === right[index]);
  }

  function resetWheelFraction() { wheelFraction = null; }

  function wheelKind(payload) { return payload.kind === 'wheel_up' || payload.kind === 'wheel_down'; }

  function endWheelWait() {
    if (wheelWait !== null) clearTimeout(wheelWait);
    wheelWait = null;
  }

  function drainFast() {
    if (fastFlight) return;
    const current = owner();
    // Preserve order across repaint-only gaps. No report is sent until
    // owner() confirms the live revision, mouse generation and geometry.
    if (!current && pendingWheels.length && owner(true)) {
      if (wheelWait === null) {
        wheelWait = setTimeout(() => {
          wheelWait = null;
          pendingWheels = [];
        }, 120);
      }
      return;
    }
    endWheelWait();
    const geometry = pendingWheels.length && current && wheelGeometry(current);
    while (pendingWheels.length) {
      const next = pendingWheels.shift();
      if (sameOwner(next.frame, current) && sameGeometry(next.geometry, geometry)) {
        dispatchFast(current, {...next.payload, revision: String(current.revision)});
        return;
      }
    }
    const next = pendingMotion;
    pendingMotion = null;
    if (next && sameOwner(next.frame, current)) {
      dispatchFast(current, {...next.payload, revision: String(current.revision)});
    }
  }

  function dispatchFast(frame, payload) {
    const ticket = {frame, payload};
    fastFlight = ticket;
    const complete = () => {
      if (fastFlight !== ticket) return;
      fastFlight = null;
      drainFast();
    };
    let completion;
    try { completion = send(payload); } catch { complete(); return; }
    Promise.resolve(completion).then(complete, complete);
  }

  function enqueueFast(frame, payload) {
    if (fastFlight) {
      pendingMotion = {frame, payload};
      return;
    }
    dispatchFast(frame, payload);
  }

  // Keep accepted IPC and discrete wheel reports ordered. Only unsubmitted
  // finger motion can be superseded by a new gesture or direct input.
  function stopFinger() {
    if (wheelFraction?.finger) resetWheelFraction();
    if (pendingWheels.length) pendingWheels = pendingWheels.filter(next => !next.finger);
    if (!pendingWheels.length) endWheelWait();
  }

  function enqueueWheels(frame, geometry, payload, count, finger) {
    pendingWheels = pendingWheels.filter(next => sameOwner(next.frame, frame) && sameGeometry(next.geometry, geometry));
    const outstanding = pendingWheels.length + Number(fastFlight && wheelKind(fastFlight.payload));
    const admitted = Math.min(count, 64 - outstanding);
    if (!admitted) return;
    pendingMotion = null; // As before, a wheel takes priority over unaccepted motion.
    const next = {frame, geometry, payload, finger};
    for (let index = 0; index < admitted; index++) pendingWheels.push(next);
    drainFast();
  }

  function clearDrag(event, shouldRelease = true) {
    if (!drag) return;
    const {frame, button, pointerId, point} = drag;
    drag = null;
    pendingMotion = null;
    recentMotion = null;
    if (canvas.hasPointerCapture(pointerId)) canvas.releasePointerCapture(pointerId);
    const current = owner();
    const releaseFrame = sameOwner(frame, current) ? current
      : !current && canRelease(frame) ? frame : null;
    if (shouldRelease && releaseFrame) {
      const last = event && pointAt(canvas.getBoundingClientRect(), releaseFrame, event, true) || point;
      // A repaint can retire the visible revision while this report waits
      // behind a drag in the IPC queue. The bridge retains the press stamp
      // for its matching release. Use it with the latest pointer position.
      void send(report(frame, 'release', last, button, event));
    }
  }

  function localOverride(event) {
    return event.shiftKey || event.metaKey || event.getModifierState?.('AltGraph');
  }

  canvas.addEventListener('pointerdown', event => {
    stopFinger();
    if (localOverride(event)) resetWheelFraction();
    if (!drag) suppressClick = false;
    if (event.defaultPrevented || event.pointerType !== 'mouse' || !event.isPrimary || localOverride(event)) return;
    const frame = pointerOwner(), button = BUTTONS[event.button];
    if (!frame || !button) return;
    const point = pointAt(canvas.getBoundingClientRect(), frame, event);
    if (!point) return;
    // A remote Codex drag belongs to the local selection. Only a completed
    // click on the same displayed frame may send a press/release pair.
    if (!drag && frame.remoteCodex && button === 'left' && !event.ctrlKey && !event.altKey &&
        selectText?.(event, () => {
          const current = pointerOwner();
          if (!sameOwner(frame, current) || current.revision !== frame.revision ||
              current.remoteCodex !== frame.remoteCodex) return;
          void send(report(current, 'press', point, button, event));
          if (current.mouse.tracking !== 'press_only') void send(report(current, 'release', point, button, event));
        })) {
      focus();
      return;
    }
    event.preventDefault();
    suppressClick = true;
    if (drag) return;
    if (frame.mouse.tracking === 'press_only') {
      focus();
      void send(report(frame, 'press', point, button, event));
      return;
    }
    drag = {frame, button, pointerId: event.pointerId, point};
    pendingMotion = null;
    recentMotion = null;
    canvas.setPointerCapture(event.pointerId);
    focus();
    void send(report(frame, 'press', point, button, event));
  }, {capture: true});

  canvas.addEventListener('pointermove', event => {
    if (localOverride(event)) resetWheelFraction();
    if (event.defaultPrevented || event.pointerType !== 'mouse' || !event.isPrimary) return;
    const frame = pointerOwner();
    if (!frame || (drag && (!sameOwner(drag.frame, frame) || drag.pointerId !== event.pointerId))) return;
    if (!drag && (event.buttons || localOverride(event))) return;
    // Unheld motion is reportable only in any-motion mode. Captured drags
    // still map positions even in button mode for a later release fallback.
    if (!drag && frame.mouse.tracking !== 'any') return;
    const point = pointAt(canvas.getBoundingClientRect(), frame, event, Boolean(drag));
    if (!point) return;
    if (drag) drag.point = point;
    if (frame.mouse.tracking !== 'any' && (frame.mouse.tracking !== 'drag' || !drag)) return;
    const payload = report(frame, 'motion', point, drag?.button ?? null, event);
    if (recentMotion && sameOwner(recentMotion.frame, frame) && sameMotion(recentMotion.payload, payload)) return;
    recentMotion = {frame, payload};
    enqueueFast(frame, payload);
  }, {capture: true});

  canvas.addEventListener('pointerup', event => {
    if (drag?.pointerId !== event.pointerId) return;
    event.preventDefault();
    clearDrag(event);
  }, {capture: true});
  for (const type of ['pointercancel', 'lostpointercapture']) {
    canvas.addEventListener(type, event => {
      if (drag?.pointerId === event.pointerId) clearDrag(event);
    }, {capture: true});
  }
  canvas.addEventListener('pointerleave', resetWheelFraction);
  globalThis.addEventListener?.('blur', () => { stopFinger(); resetWheelFraction(); clearDrag(); });
  globalThis.addEventListener?.('compositionstart', stopFinger, {capture:true});
  for (const type of ['keydown', 'keyup']) {
    globalThis.addEventListener?.(type, event => {
      if (['Alt', 'AltGraph', 'Control', 'Shift', 'Meta'].includes(event.key)) resetWheelFraction();
      else if (type === 'keydown') stopFinger();
    }, {capture: true});
  }

  canvas.addEventListener('wheel', event => {
    const frame = owner(true);
    const geometry = frame && wheelGeometry(frame);
    const mode = event.deltaMode ?? 0;
    if (event.defaultPrevented || localOverride(event) || !Number.isFinite(event.deltaY) ||
        !Number.isFinite(event.deltaX) || !event.deltaY || Math.abs(event.deltaX) > Math.abs(event.deltaY) ||
        ![0, 1, 2].includes(mode) || frame?.mouse.tracking === 'press_only') {
      resetWheelFraction();
      return;
    }
    const point = geometry && pointAt(
      {left:geometry[0], top:geometry[1], width:geometry[2], height:geometry[3]}, frame, event,
    );
    if (!point) { resetWheelFraction(); return; }
    event.preventDefault();
    const alt = Boolean(event.altKey), ctrl = Boolean(event.ctrlKey);
    const direction = Math.sign(event.deltaY);
    // WebKitGTK exposes an X11 wheel notch as a pixel distance (usually
    // 78 px) plus a legacy 120-unit notch. Preserve genuine pixel gestures,
    // including Wayland finger motion whose legacy axis is -3 * deltaY.
    const legacy = event.wheelDeltaY ?? event.wheelDelta;
    const discrete = mode === 0 && event.isTrusted === true &&
      Math.abs(legacy) === 120 && Math.sign(legacy) === -direction &&
      Math.abs(legacy + 3 * event.deltaY) > 0.5;
    // As in inline history, WebKitGTK scales Wayland finger travel by
    // four before dispatch. Convert it back before accumulating partial
    // rows. A ten-pixel swipe also has a legacy magnitude of 120.
    const finger = mode === 0 && event.isTrusted === true && getWindowBackend() === 'wayland' &&
      Number.isFinite(legacy) && Math.abs(legacy + 3 * event.deltaY) <= 0.5;
    if (finger && pendingWheels.some(next => next.finger &&
        next.payload.kind !== (direction < 0 ? 'wheel_up' : 'wheel_down'))) stopFinger();
    if (!wheelFraction || !sameOwner(wheelFraction.frame, frame) ||
        !sameGeometry(wheelFraction.geometry, geometry) || wheelFraction.alt !== alt ||
        wheelFraction.ctrl !== ctrl || wheelFraction.direction !== direction || wheelFraction.finger !== finger) {
      wheelFraction = {frame, geometry, alt, ctrl, direction, finger, rows: 0};
    }
    const pixels = finger ? event.deltaY / 4 : event.deltaY;
    let rows = discrete ? direction : mode === 0 ? pixels / (geometry[3] / frame.rows.length)
      : mode === 1 ? event.deltaY : event.deltaY * frame.rows.length;
    if (!Number.isFinite(rows)) rows = direction * 64;
    wheelFraction.rows += Math.max(-64, Math.min(64, rows));
    const whole = Math.trunc(wheelFraction.rows);
    wheelFraction.rows -= whole;
    if (whole) enqueueWheels(frame, geometry,
      report(frame, whole < 0 ? 'wheel_up' : 'wheel_down', point, null, event), Math.abs(whole), finger);
  }, {passive: false});

  for (const type of ['click', 'auxclick', 'contextmenu']) {
    canvas.addEventListener(type, event => {
      if (suppressClick || (pointerOwner() && !localOverride(event))) event.preventDefault();
      suppressClick = false;
    }, {capture: true});
  }

  return {
    frameChanged() {
      const frame = owner();
      if (drag && !sameOwner(drag.frame, frame) && (frame || !canRelease(drag.frame))) clearDrag(null, false);
      const wheelFrame = frame || ((wheelFraction || pendingWheels.length) && owner(true));
      const geometry = (wheelFraction || pendingWheels.length) && wheelFrame && wheelGeometry(wheelFrame);
      if (wheelFraction && (!sameOwner(wheelFraction.frame, wheelFrame) || !sameGeometry(wheelFraction.geometry, geometry))) resetWheelFraction();
      pendingWheels = pendingWheels.filter(next => sameOwner(next.frame, wheelFrame) && sameGeometry(next.geometry, geometry));
      if (pendingMotion && !sameOwner(pendingMotion.frame, frame)) pendingMotion = null;
      if (recentMotion && !sameOwner(recentMotion.frame, frame)) recentMotion = null;
      // Accepted input remains a barrier even after its old view retires.
      if (pendingWheels.length) drainFast();
      else endWheelWait();
    },
  };
}
