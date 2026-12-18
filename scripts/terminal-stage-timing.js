(() => {
  if (globalThis.__terminalTiming) throw Error('trace already installed');
  const rows = [], colors = new Set(['#11df57', '#e52789']);
  const trace = {rows, overflow: false, installed_at_ms: performance.now()};
  const record = (kind, data = {}) => {
    if (rows.length === 4096) { trace.overflow = true; return; }
    rows.push({kind, at_ms: performance.now(), ...data});
  };
  const descriptor = Object.getOwnPropertyDescriptor(__TAURI__.core.Channel.prototype, 'onmessage');
  Object.defineProperty(__TAURI__.core.Channel.prototype, 'onmessage', {
    ...descriptor,
    set(callback) {
      const channelId = this.id;
      descriptor.set.call(this, function(message) {
        let event = message;
        if (message instanceof ArrayBuffer && message.byteLength >= 8) {
          const tail = message.byteLength - 8, view = new DataView(message);
          const length = view.getUint32(tail, true), begin = tail - length;
          if (begin >= 0 && length < 1024 * 1024) {
            try { event = JSON.parse(new TextDecoder().decode(new Uint8Array(message, begin, length))); }
            catch { event = null; }
          }
        }
        if (event?.kind === 'update') record('channel', {channel: channelId, sequence: event.sequence,
          revision: event.frame?.stamp?.revision ?? null, has_frame: !!event.frame,
          transport: message instanceof ArrayBuffer ? 'binary' : 'json',
          binary_bytes: message instanceof ArrayBuffer ? message.byteLength : 0,
          frame_bytes: event.frame_bytes ?? 0, cell_bytes: event.cell_bytes ?? 0});
        return callback.call(this, message);
      });
    },
  });
  const fill = CanvasRenderingContext2D.prototype.fillRect;
  let previous = null;
  CanvasRenderingContext2D.prototype.fillRect = function(...args) {
    const style = this.fillStyle;
    const traced = this.canvas.matches?.('#active-pane canvas') && colors.has(style);
    if (traced && previous !== style) {
      previous = style;
      record('canvas_color', {color: style, canvas: this.canvas.id, rect: args});
    }
    return fill.apply(this, args);
  };
  // Observe only animation callbacks already requested by the application.
  // This adds no animation loop, timer or rendering work to a quiet/hidden app.
  const requestFrame = globalThis.requestAnimationFrame;
  let frameRequest = 0;
  globalThis.requestAnimationFrame = function(callback) {
    const request = ++frameRequest, queued = performance.now();
    return requestFrame.call(this, function(timestamp) {
      record('animation_callback', {request, queued_at_ms:queued,
        wait_ms:performance.now()-queued, frame_timestamp_ms:timestamp,
        hidden:document.hidden});
      return callback.call(this, timestamp);
    });
  };
  globalThis.__terminalTiming = trace;
  return {installed: true, onmessage_configurable: descriptor.configurable, time_origin: performance.timeOrigin};
})();
