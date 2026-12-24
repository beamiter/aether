// The native remuxer sends only video, never a path, URL or autoplay audio.
// An unsupported WebView stays on the shared CPU player before any input is read.
const types = {
  1: 'video/mp4; codecs="avc1.64001f"',
  2: 'video/mp4; codecs="av01.0.05M.08"',
};

export function streamCodecs() {
  if (typeof globalThis.MediaSource?.isTypeSupported !== 'function' ||
      typeof globalThis.HTMLVideoElement?.prototype.requestVideoFrameCallback !== 'function' ||
      typeof globalThis.HTMLVideoElement?.prototype.cancelVideoFrameCallback !== 'function' ||
      typeof globalThis.URL?.createObjectURL !== 'function') return 0;
  try {
    return [1,2].reduce((mask,codec)=>MediaSource.isTypeSupported(types[codec]) ? mask|codec : mask,0);
  } catch { return 0; }
}

export function fragmentPacket(buffer,codecs) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 16) return;
  const length = buffer.byteLength - 16, trailer = new DataView(buffer,length);
  if (trailer.getUint32(12,true) !== 0x314d544a) return;
  const codec = trailer.getUint8(0), fps = trailer.getUint8(1);
  const delay = trailer.getUint32(8,true);
  if (!types[codec] || !(codec & codecs) || fps < 1 || fps > 60 ||
      trailer.getBigUint64(0,true) > 0xffffn || length > 32768 ||
      (length ? delay !== 0 : delay !== 16000 && delay !== 0xffffffff))
    throw new Error('invalid video fragment');
  return {codec,fps,data:new Uint8Array(buffer,0,length),eof:delay===0xffffffff};
}

// Keep at most one pending append. Limit queued playback to a few seconds
// and evict old GOPs so full-length movies do not accumulate in the WebView.
export function streamVideo({codec,fps},present,failed) {
  const media = new MediaSource(), video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  const url = URL.createObjectURL(media);
  let source, pending, callback, closed = false, ended = false, playing = false;
  let progress = performance.now();
  media.onsourceopen = () => {
    if (closed || source) return;
    try {
      source = media.addSourceBuffer(types[codec]);
      source.onerror = failed;
    } catch { failed(); }
  };
  video.onerror = failed;
  video.src = url;
  function frame(_,metadata) {
    if (closed) return;
    progress = performance.now();
    // mediaTime is the PTS of the decoded frame actually due, including gaps.
    present({video,index:BigInt(1 + Math.round(metadata.mediaTime*fps))});
    if (!closed) callback = video.requestVideoFrameCallback(frame);
  }
  callback = video.requestVideoFrameCallback(frame);
  function pause() {
    progress = performance.now();
    if (!playing) return;
    playing = false;
    video.pause();
  }
  function next() {
    if (closed) return Infinity;
    // Don't keep pulling status replies indefinitely from an empty or
    // malformed stream. No more polling also expires the remuxer's lease.
    if (!ended && performance.now()-progress > 10000) {
      failed();
      return Infinity;
    }
    if (!source || source.updating) return 12;
    if (!playing) {
      playing = true;
      video.play().catch(()=>{if (!closed && playing) failed();});
    }
    if (pending) {
      const part = pending;
      pending = null;
      if (part.eof) {
        media.endOfStream();
        ended = true;
      } else if (part.data.length) {
        source.appendBuffer(part.data);
        return 8;
      } else return 16;
    }
    if (ended) return video.ended ? Infinity : 125;
    const ranges = source.buffered;
    if (ranges.length && ranges.start(0) < video.currentTime-5) {
      source.remove(0,video.currentTime-2);
      return 16;
    }
    if (ranges.length && ranges.end(ranges.length-1) > video.currentTime+2) return 60;
    return 0;
  }
  return {
    accept(part) {
      if (ended || pending || part.codec !== codec || part.fps !== fps)
        throw new Error('out of order video fragment');
      pending = part;
    },
    next,pause,
    close() {
      closed = true;
      media.onsourceopen = video.onerror = null;
      if (source) source.onerror = null;
      video.cancelVideoFrameCallback(callback);
      pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      pending = null;
    },
  };
}
