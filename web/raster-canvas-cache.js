import {channelRasterBytes} from './frames-v4.js';

// Shared by the active, split, and history canvases in this WebView.
export function createRasterCanvasCache(byteLimit, entryLimit = 64) {
  const entries = new Map();
  let retainedBytes = 0;
  // Off by default. These counters describe this cache's policy charges and
  // explicit canvas resets, never browser GC, native memory, or GPU residency.
  let diagnostics = null;
  function upload(canvas,resource,raw) {
    const context = canvas.getContext('2d');
    let pixels;
    if (raw && typeof globalThis.ImageData === 'function') {
      pixels = new ImageData(raw, resource.width, resource.height);
    } else {
      pixels = context.createImageData(resource.width, resource.height);
      if (raw) pixels.data.set(raw);
      else {
        const rgba = globalThis.atob(resource.rgba);
        for (let i = 0; i < rgba.length; i++) pixels.data[i] = rgba.charCodeAt(i);
      }
    }
    context.putImageData(pixels, 0, 0);
  }
  const get = (document, resource, index = 0, streamed) => {
    const cached = entries.get(resource);
    if (cached) {
      if (cached.index !== index) {
        upload(cached.canvas,resource,streamed ?? channelRasterBytes(resource,index));
        cached.index = index;
      }
      if (diagnostics) diagnostics.hits++;
      entries.delete(resource);
      entries.set(resource, cached);
      return cached.canvas;
    }

    if (diagnostics) diagnostics.misses++;
    const raw = streamed ?? channelRasterBytes(resource,index);
    // Count decoded pixels, retained source bytes, and entry overhead.
    const bytes = resource.width * resource.height * 4 + (raw?.buffer.byteLength ?? resource.rgba.length * 2) + 256;
    const retain = bytes <= byteLimit && entryLimit > 0;
    if (retain) {
      while (retainedBytes + bytes > byteLimit || entries.size >= entryLimit) {
        const oldest = entries.keys().next().value;
        const expired = entries.get(oldest);
        entries.delete(oldest);
        retainedBytes -= expired.bytes;
        expired.canvas.width = 0;
        if (diagnostics) {
          diagnostics.evictions++;
          diagnostics.explicit_canvas_resets++;
          diagnostics.released_logical_bytes += expired.bytes;
        }
      }
    }

    const canvas = document.createElement('canvas');
    canvas.width = resource.width;
    canvas.height = resource.height;
    upload(canvas,resource,raw);
    if (retain) {
      entries.set(resource, {canvas, bytes, index});
      retainedBytes += bytes;
      if (diagnostics) {
        diagnostics.admissions++;
        diagnostics.admitted_logical_bytes += bytes;
        diagnostics.peak_entries = Math.max(diagnostics.peak_entries, entries.size);
        diagnostics.peak_owned_logical_bytes = Math.max(diagnostics.peak_owned_logical_bytes, retainedBytes);
      }
    } else if (diagnostics) diagnostics.uncached++;
    return canvas;
  };
  get.diagnostics = () => diagnostics && Object.freeze({
    ...diagnostics,
    current_entries: entries.size,
    owned_logical_bytes: retainedBytes,
    entry_limit: entryLimit,
    byte_limit: byteLimit,
  });
  get.setDiagnosticsEnabled = enabled => {
    if (enabled) diagnostics ??= {
      hits: 0, misses: 0, admissions: 0, evictions: 0, uncached: 0,
      explicit_canvas_resets: 0, admitted_logical_bytes: 0, released_logical_bytes: 0,
      initial_entries: entries.size, initial_owned_logical_bytes: retainedBytes,
      peak_entries: entries.size, peak_owned_logical_bytes: retainedBytes,
    };
    else diagnostics = null;
    return get.diagnostics();
  };
  return get;
}
