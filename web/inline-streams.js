import {fragmentPacket,streamCodecs,streamVideo} from './stream-video.js';
// The desktop Channel owns placements and small immutable posters. Only the
// active acknowledged view can pull video. No callback can target a successor
// attachment, even if the new terminal happens to allocate the same image ID.
const samples = new WeakMap();
export const streamSample = image => samples.get(image);

function decode(buffer, image, previous) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 16)
    throw new Error('invalid inline video response');
  const length = buffer.byteLength - 16, header = new DataView(buffer,length);
  const index = header.getBigUint64(0,true), delay = header.getUint32(8,true);
  if (header.getUint32(12,true) !== 0x3156544a || index < previous ||
      length !== (index === previous ? 0 : image.bytes))
    throw new Error('invalid inline video frame');
  const wait = delay === 0xffffffff ? Infinity : delay/1000;
  if (!length) return {wait};
  const pixels = new Uint8ClampedArray(buffer,0,length);
  if (typeof globalThis.VideoFrame === 'function') {
    try {
      // Hand off the binary response buffer itself. Supported engines can
      // compose this frame directly without an intermediate JS pixel copy,
      // per-frame ImageData upload, or temporary canvas.
      const video = new VideoFrame(pixels,{format:'RGBA',codedWidth:image.width,
        codedHeight:image.height,timestamp:0,transfer:[buffer]});
      return {wait, sample:{index,video}};
    } catch (error) {
      if (!buffer.byteLength) throw error;
    }
  }
  return {wait, sample:{index,pixels}};
}

export function createInlineStreams({request,suspend,visible,redraw,codecs}) {
  const active = new Map();
  let binding;

  function release(image,task) {
    active.delete(image);
    clearTimeout(task.timer);
    task.web?.close();
    samples.get(image)?.video?.close?.();
    samples.delete(image);
  }
  function clear() {
    for (const [image,task] of active) release(image,task);
    binding = undefined;
  }
  // Visibility events can be the last JS turn before the browser freezes
  // timers. Never race a pull or suspend already in flight for this task.
  function visibilityChanged() {
    for (const [image,task] of active) {
      if (task.timer === undefined || task.hidden === !visible(image)) continue;
      clearTimeout(task.timer);
      void poll(image,task);
    }
  }
  async function poll(image,task) {
    if (active.get(image) !== task) return;
    task.timer = undefined;
    const schedule = delay => {
      if (!Number.isFinite(delay)) return;
      task.timer = setTimeout(()=>poll(image,task),delay);
      task.timer.unref?.();
    };
    task.hidden = !visible(image);
    if (task.hidden) {
      task.web?.pause();
      if (task.native && suspend) {
        try {
          await suspend(binding,image.id);
          task.native = false;
        } catch { /* Retry on the next hidden poll if the attachment is still live. */ }
        if (active.get(image) !== task) return;
      }
      return schedule(visible(image) ? 0 : 125);
    }
    const previous = samples.get(image)?.index ?? 0n;
    const started = performance.now();
    try {
      // At most one unacknowledged request per admitted image. A delayed
      // WebView skips obsolete frames using the decoder's playback clock.
      if (task.web) {
        const delay = task.web.next();
        if (delay) return schedule(delay);
      }
      // WebKit can synchronously scan GStreamer plugins on the first probe.
      // Defer it until a visible stream needs a decoder and cache even zero.
      codecs ??= streamCodecs();
      const args = [binding,image.id,previous ? String(previous) : null];
      if (codecs) args.push(codecs);
      const buffer = await request(...args);
      if (active.get(image) !== task) return;
      const part = fragmentPacket(buffer,codecs);
      if (part) {
        task.web ??= streamVideo(part, sample => {
          if (active.get(image) !== task || !visible(image)) return;
          samples.set(image,sample);
          redraw();
        }, () => {
          if (active.get(image) === task) release(image,task);
        });
        task.web.accept(part);
        return schedule(0);
      }
      if (task.web) throw new Error('unexpected change of decoder');
      task.native = true;
      if (!visible(image)) return poll(image,task);
      const {wait,sample} = decode(buffer,image,previous);
      if (sample) {
        samples.get(image)?.video?.close();
        samples.set(image,sample);
        redraw();
      }
      if (Number.isFinite(wait)) schedule(Math.max(4,wait-(performance.now()-started)));
    } catch {
      // A rejected sample cannot take down PTY input or its ACK chain.
      if (active.get(image) === task) release(image,task);
    }
  }
  function update(owner,frame) {
    if (binding !== owner) clear();
    binding = owner;
    for (const [image,task] of active)
      if (frame.images?.[image.id] !== image) release(image,task);
    for (const id in frame.images) {
      const image = frame.images[id];
      if (!image.stream || active.has(image)) continue;
      const task = {};
      active.set(image,task);
      void poll(image,task);
    }
  }
  return {update,clear,visibilityChanged};
}
