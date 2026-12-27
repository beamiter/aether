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
  let progress = performance.now(), lastCallback = -Infinity, painted = 0, lastPicture;
  const halfFrame = Math.max(8,Math.floor(500/fps));
  media.onsourceopen = () => {
    if (closed || source) return;
    try {
      source = media.addSourceBuffer(types[codec]);
      source.onerror = failed;
    } catch { failed(); }
  };
  video.onerror = failed;
  video.src = url;
  function paint(index) {
    if (!playing || !Number.isSafeInteger(index) || index <= painted) return;
    painted = index;
    progress = performance.now();
    present({video,index:BigInt(index)});
  }
  function frame(_,metadata) {
    if (closed) return;
    // Prefer the decoded PTS, including any gaps in the stream.
    lastCallback = performance.now();
    paint(1 + Math.round(metadata.mediaTime*fps));
    if (!closed) callback = video.requestVideoFrameCallback(frame);
  }
  callback = video.requestVideoFrameCallback(frame);
  // Some WebKitGTK versions decode into a drawable video but never deliver
  // a frame callback. Reuse the visible stream's existing poll, including
  // while a SourceBuffer append or the final buffered playback is pending.
  function sampleClock(now) {
    if (now-lastCallback < Math.max(80,2000/fps) && !video.ended) return false;
    if (video.readyState >= 2) {
      const cursor = video.currentTime * fps;
      // At EOF currentTime points just beyond the last picture.
      const index = video.ended ? Math.max(1,Math.ceil(cursor)) : 1 + Math.floor(cursor);
      if (index <= painted) return true;
      // The clock can cross a frame boundary just before the decoder
      // publishes the new pixels. Never depend on this optional counter
      // for progress or equate it with a timestamp across dropped frames.
      let quality;
      try { quality = video.getVideoPlaybackQuality?.(); } catch { /* use the playback clock */ }
      const picture = quality?.totalVideoFrames - quality?.droppedVideoFrames;
      if (!video.ended && picture > 0 && picture === lastPicture &&
          now-progress < Math.max(100,2500/fps)) return true;
      lastPicture = picture;
      paint(index);
    }
    return true;
  }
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
    const now = performance.now();
    const interval = playing && sampleClock(now) ? halfFrame : Infinity;
    if (closed) return Infinity;
    if (now-progress > 10000) {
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
    if (ended) return video.ended ? Infinity : Math.min(125,interval);
    const ranges = source.buffered;
    if (ranges.length && ranges.start(0) < video.currentTime-5) {
      source.remove(0,video.currentTime-2);
      return 16;
    }
    if (ranges.length && ranges.end(ranges.length-1) > video.currentTime+2) return Math.min(60,interval);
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
