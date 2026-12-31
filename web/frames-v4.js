import {admittedRows,channelRowView,DenseChannelRow,markCellSpan,rowCell} from './channel-rows.js';

export const CHANNEL_IMAGE_VERSION = 5;
export const CHANNEL_FRAME_VERSION = 6;
export const CHANNEL_PACKED_VERSION = 7;
export const CHANNEL_RENDITION_VERSION = 8;
export const CHANNEL_DENSE_VERSION = 9;
export const SSH_DENSE_FRAME_VERSION = CHANNEL_DENSE_VERSION;
// Decoded cells keep bit 2 available for the version-3 underline flag.
export const CELL_CONCEALED = 256;
export const CELL_OVERLINE = 128;
const textChannelVersion = 4;
const maxImages = 32;
const maxImageBytes = 4 * 1024 * 1024;
// Additional decoded RGBA frames arrive only on the v9 binary desktop
// stream. The independent poster budget still applies to every transport.
const maxAnimationBytes = 32 * 1024 * 1024;
const maxBinaryImageBytes = maxImageBytes + maxAnimationBytes;
const maxImageDimension = 4096;
const maxEncodedImageBytes = 4 * Math.ceil((maxImageBytes + 2 * maxImages) / 3);
const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const maxCounter = 18446744073709551615n;
const maxEncodedBytes = 8 * 1024 * 1024;
const denseCellStride = 9;
const maxDenseBytes = 32768 * denseCellStride;
const maxTextBytes = 512 * 1024;
const maxClusterBytes = 64;
const maxHyperlinks = 4096;
const maxHyperlinkBytes = 1024 * 1024;
const maxHyperlinkTargetBytes = 2048;
const underlines = new Set(['single','double','curly','dotted','dashed']);
const colors = /^#[a-fA-F0-9]{6}$/;
const invalidCellText = /[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u;
const nonAscii = /[^\x00-\x7f]/;
const wireBlockUnits = 8192;
const supportsPackedRows = version => version === CHANNEL_PACKED_VERSION || version === CHANNEL_RENDITION_VERSION;
const supportsRowMoves = version => version === CHANNEL_FRAME_VERSION ||
  version === CHANNEL_DENSE_VERSION || supportsPackedRows(version);
const supportsChannelImages = version => version === CHANNEL_IMAGE_VERSION || supportsRowMoves(version);
export const supportsChannelRendition = version => version === CHANNEL_RENDITION_VERSION || version === CHANNEL_DENSE_VERSION;
const frameMoves = new WeakMap();
const admittedDenseFrames = new WeakSet();
const incomingCells = new WeakMap();
const incomingRasters = new WeakMap();
const retainedRasters = new WeakMap();
const verifiedCopySuffixStart = new WeakMap();
const binaryDecoder = new TextDecoder('utf-8',{fatal:true});

function packetPartBytes(packet, field, limit, stride) {
  const size = packet?.[field];
  if (size === undefined) return 0;
  if (!Number.isInteger(size) || size < stride || size > limit || size % stride !== 0 ||
      !packet.frame || typeof packet.frame !== 'object' || Array.isArray(packet.frame))
    throw new Error(field === 'image_bytes' ? 'invalid binary Channel image length' : 'invalid binary Channel cell length');
  return size;
}

export function decodeLocalChannelEvent(message) {
  if (!(message instanceof ArrayBuffer)) return message;
  // Active then preview, with cells before RGBA8 in each frame. Event JSON
  // is followed by its LE length and "JTR2". "JTR1" allows raster bytes only.
  const trailer = message.byteLength - 8;
  const view = new DataView(message);
  const magic = trailer < 0 ? 0 : view.getUint32(trailer+4,true);
  const withCells = magic === 0x3252544a;
  if (!withCells && magic !== 0x3152544a)
    throw new Error('invalid binary Channel trailer');
  const metadataBytes = view.getUint32(trailer,true);
  const binaryBytes = trailer - metadataBytes;
  if (metadataBytes === 0 || metadataBytes > 2*(maxEncodedBytes+maxEncodedImageBytes) ||
      binaryBytes < 1 || binaryBytes > 2*(maxBinaryImageBytes+(withCells?maxDenseBytes:0)))
    throw new Error('binary Channel byte limit');
  const event = JSON.parse(binaryDecoder.decode(new Uint8Array(message,binaryBytes,metadataBytes)));
  const parts = [event,event?.preview].map(packet=>({
    packet,
    cells:packetPartBytes(packet,'cell_bytes',maxDenseBytes,denseCellStride),
    rasters:packetPartBytes(packet,'image_bytes',
      packet?.frame?.stamp?.version === CHANNEL_DENSE_VERSION && Array.isArray(packet.frame.images) &&
      packet.frame.images.length <= maxImages && packet.frame.images.some(i=>i?.timeline)
        ? maxBinaryImageBytes : maxImageBytes,4),
  }));
  if (event?.kind !== 'update' || parts.reduce((total,part)=>total+part.cells+part.rasters,0) !== binaryBytes ||
      withCells !== parts.some(part=>part.cells !== 0))
    throw new Error(withCells ? 'invalid binary Channel payload ranges' : 'invalid binary Channel image ranges');
  let offset = 0;
  for (const {packet,cells,rasters} of parts) {
    if (cells) incomingCells.set(packet.frame,new Uint8Array(message,offset,cells));
    offset += cells;
    if (rasters) incomingRasters.set(packet.frame,new Uint8Array(message,offset,rasters));
    offset += rasters;
  }
  return event;
}

export function channelRasterBytes(resource, index = 0) {
  const bytes = retainedRasters.get(resource);
  if (!resource.timeline) return bytes;
  if (!Number.isInteger(index) || index < 0 || index >= resource.timeline.ends.length)
    throw new Error('invalid Channel animation index');
  return bytes.subarray(index * resource.bytes, (index + 1) * resource.bytes);
}

export function rowMoveForBase(frame, revision) {
  const move = frameMoves.get(frame);
  return move?.base === revision ? move : undefined;
}

export function channelCounter(value) {
  if (typeof value !== 'string' || !/^[1-9][0-9]{0,19}$/.test(value)) throw new Error('invalid Channel counter');
  const exact = BigInt(value);
  if (exact > maxCounter) throw new Error('Channel counter overflow');
  return exact;
}

function utf8Bytes(text) {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const point = text.codePointAt(i);
    if (point > 0xffff) { bytes += 4; i++; }
    else bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : 3;
  }
  return bytes;
}

function encodedUtf8Bytes(text) {
  let bytes = 0;
  for (let start=0; start<text.length;) {
    let end = Math.min(start+wireBlockUnits,text.length);
    const last = text.charCodeAt(end-1);
    // Keep a UTF-16 pair together when a block boundary falls inside one.
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    const block = text.slice(start,end);
    const first = block.search(nonAscii);
    bytes += first < 0 ? block.length : first + utf8Bytes(block.slice(first));
    start = end;
  }
  return bytes;
}

function validatedHyperlinks(entries, previous) {
  const links = new Map();
  if (entries === undefined) return links;
  if (!Array.isArray(entries) || entries.length > maxHyperlinks) throw new Error('Channel hyperlink count');
  let bytes = 0;
  for (const entry of entries) {
    const id = entry?.id, target = entry?.target;
    if (!Number.isInteger(id) || id < 1 || id > maxHyperlinks || links.has(id) ||
        typeof target !== 'string' || target.length > maxHyperlinkTargetBytes ||
        !/^https?:\/\/[^/?#]+/i.test(target) || /[\s\\\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(target))
      throw new Error('invalid Channel hyperlink');
    const url = new URL(target);
    if (!url.hostname || url.username || url.password) throw new Error('invalid Channel hyperlink authority');
    const size = utf8Bytes(target);
    bytes += size;
    if (size > maxHyperlinkTargetBytes || bytes > maxHyperlinkBytes) throw new Error('Channel hyperlink byte limit');
    const prior = previous?.hyperlinks[id];
    if (prior !== undefined && prior !== target) throw new Error('changed Channel hyperlink identity');
    links.set(id,target);
  }
  return links;
}

function resolveHyperlinks(rows, links, previous) {
  const hyperlinks = Object.create(null);
  let linkBytes = 0;
  // Unchanged rows keep their previous references. Replacing their last
  // referencing row drops the target from the admitted frame immediately.
  for (const row of rows) for (const id of row.links) {
    if (hyperlinks[id] !== undefined) continue;
    const url = links.get(id) ?? previous?.hyperlinks[id];
    linkBytes += utf8Bytes(url);
    if (linkBytes > maxHyperlinkBytes) throw new Error('Channel hyperlink byte limit');
    hyperlinks[id] = url;
  }
  return Object.freeze(hyperlinks);
}

function sameRaster(prior, rgba, raster) {
  const retained = retainedRasters.get(prior);
  if (!retained && !raster) return prior.rgba === rgba;
  const a = retained ?? decodeBase64Bytes(prior.rgba);
  const b = raster ?? decodeBase64Bytes(rgba);
  if (a.length !== b.length) return false;
  // A preceding dense row can leave a raster at an unaligned offset.
  if ((a.byteOffset | b.byteOffset) & 3) {
    const left = new DataView(a.buffer,a.byteOffset,a.byteLength);
    const right = new DataView(b.buffer,b.byteOffset,b.byteLength);
    for (let i=0; i<a.byteLength; i+=4) if (left.getUint32(i) !== right.getUint32(i)) return false;
    return true;
  }
  const left = new Uint32Array(a.buffer,a.byteOffset,a.byteLength/4);
  const right = new Uint32Array(b.buffer,b.byteOffset,b.byteLength/4);
  for (let i=0; i<left.length; i++) if (left[i] !== right[i]) return false;
  return true;
}

function validatedTimeline(value, binary) {
  if (value === undefined) return undefined;
  const {durations_ms: durations, plays} = value ?? {};
  if (!binary || !Number.isInteger(plays) || plays < 0 || plays > 0xffffffff ||
      !Array.isArray(durations) || durations.length < 2 || durations.length > 256)
    throw new Error('invalid Channel animation');
  let end = 0;
  const ends = [];
  for (const delay of durations) {
    if (!Number.isFinite(delay) || delay <= 0 || end + delay <= end || end + delay > 2e13)
      throw new Error('invalid Channel animation duration');
    ends.push(end += delay);
  }
  return Object.freeze({ends:Object.freeze(ends),plays});
}

function sameTimeline(a,b) {
  return a === b || (a && b && a.plays === b.plays && a.ends.length === b.ends.length &&
    a.ends.every((end,i)=>end === b.ends[i]));
}

function validatedImages(entries, supportsImages, base, previous, pixels, version) {
  const images = new Map();
  if (entries === undefined && !pixels) return {images, encodedBytes: 0};
  if (!supportsImages || !Array.isArray(entries) || entries.length > maxImages)
    throw new Error('Channel image count or version');
  let bytes = 0, posters = 0, encodedBytes = 0;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') throw new Error('invalid Channel image');
    const {id, width, height, columns, rows, rgba} = entry;
    channelCounter(id);
    if (images.has(id) || base?.images[id] ||
        !Number.isInteger(width) || width < 1 || width > maxImageDimension ||
        !Number.isInteger(height) || height < 1 || height > maxImageDimension ||
        !Number.isInteger(columns) || columns < 1 || columns > 256 ||
        !Number.isInteger(rows) || rows < 1 || rows > 128) throw new Error('invalid Channel image geometry or identity');
    const size = width * height * 4;
    const start = bytes;
    const timeline = validatedTimeline(entry.timeline, pixels && version === CHANNEL_DENSE_VERSION);
    const stream = entry.stream;
    if (stream !== undefined && (stream !== true || timeline || !pixels || version !== CHANNEL_DENSE_VERSION))
      throw new Error('invalid Channel stream');
    bytes += size * (timeline?.ends.length ?? 1);
    posters += size;
    if (posters > maxImageBytes || bytes - posters > maxAnimationBytes)
      throw new Error('Channel image byte limit');
    let raster;
    if (pixels) {
      if (rgba !== undefined || bytes > pixels.length) throw new Error('invalid binary Channel image');
      raster = pixels.subarray(start,bytes);
    } else {
      if (typeof rgba !== 'string' || rgba.length !== 4 * Math.ceil(size / 3))
        throw new Error('Channel image byte limit');
      const padding = (3 - size % 3) % 3;
      const end = rgba.length - padding;
      const last = base64Alphabet.indexOf(rgba[end - 1]);
      if (/[^a-zA-Z0-9+/]/.test(rgba.slice(0,end)) || rgba.slice(end) !== '='.repeat(padding) ||
          (padding && (last & (padding === 1 ? 3 : 15)))) throw new Error('invalid Channel RGBA base64');
      encodedBytes += rgba.length;
    }
    const prior = previous?.images[id];
    if (prior && (prior.width !== width || prior.height !== height || prior.columns !== columns ||
        prior.rows !== rows || prior.stream !== stream || !sameTimeline(prior.timeline,timeline) || !sameRaster(prior,rgba,raster))) throw new Error('changed Channel image identity');
    const image = prior ?? Object.freeze({id,width,height,columns,rows,rgba,bytes:size,...(timeline && {timeline}),...(stream && {stream})});
    if (raster && !prior) {
      // Detach the retained image from the IPC envelope and the other pane's bytes.
      retainedRasters.set(image,new Uint8ClampedArray(raster));
    }
    images.set(id,image);
  }
  if (pixels && bytes !== pixels.length) throw new Error('invalid binary Channel image length');
  return {images, encodedBytes};
}

function validateSlices(slices, cols, supportsImages) {
  if (slices === undefined) return undefined;
  if (!supportsImages || !Array.isArray(slices) || slices.length > cols)
    throw new Error('invalid Channel image slices');
  let last = -1;
  return Object.freeze(slices.map(entry => {
    const {column, id, slice} = entry ?? {};
    if (!Number.isInteger(column) || column <= last || column >= cols ||
        !Number.isInteger(slice) || slice < 0 || slice >= 128) throw new Error('invalid Channel image slice');
    channelCounter(id);
    last = column;
    return Object.freeze({column,id,slice});
  }));
}

function resolveImages(rows, cols, newImages, base, clipImages = false) {
  const images = Object.create(null);
  const referenced = new Set();
  let bytes = 0, count = 0, animated = 0;
  for (const row of rows) {
    for (const {id,column,slice} of row.imageSlices ?? []) {
      const resource = newImages.get(id) ?? base?.images[id];
      if (!resource || slice >= resource.rows || (!clipImages && column + resource.columns > cols))
        throw new Error('unresolved or out-of-bounds Channel image slice');
      if (newImages.has(id)) referenced.add(id);
      if (images[id]) continue;
      if (resource.timeline) animated += resource.bytes * (resource.timeline.ends.length - 1);
      if (++count > maxImages || (bytes += resource.bytes) > maxImageBytes || animated > maxAnimationBytes)
        throw new Error('Channel retained image limit');
      images[id] = resource;
    }
  }
  if (referenced.size !== newImages.size) throw new Error('unreferenced Channel images');
  return Object.freeze(images);
}

function validateWrapMargins(margins, rows, version) {
  if (margins === undefined) return undefined;
  if (version !== CHANNEL_DENSE_VERSION || !Array.isArray(margins) || margins.length > rows.length)
    throw new Error('invalid Channel wrap margins');
  const proofs = [];
  let last = -1;
  for (const entry of margins) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error('invalid Channel wrap margin');
    const [index,proof] = entry;
    if (!Number.isInteger(index) || index <= last || index >= rows.length ||
        (proof !== 'written_space' && proof !== 'synthetic_gap' && proof !== 'resized')) throw new Error('invalid Channel wrap margin');
    const row = rows[index], edge = rowCell(row,row.length-1);
    if (!row.wrapped || (proof !== 'resized' && (edge.width !== 1 || edge.text !== ' ')))
      throw new Error('invalid Channel wrap margin cell');
    proofs[index] = proof;
    last = index;
  }
  return Object.freeze(proofs);
}

function validateCopyEnds(entries, rows, images, version, wrapped) {
  if (entries === undefined) return undefined;
  const label = wrapped ? 'wrap copy' : 'hard copy';
  if (version !== CHANNEL_DENSE_VERSION || !Array.isArray(entries) || entries.length > rows.length)
    throw new Error(`invalid Channel ${label} ends`);
  const ends = [];
  let previous = -1;
  for (const entry of entries) {
    if (!Array.isArray(entry) || entry.length !== 2) throw new Error(`invalid Channel ${label} end`);
    const [index,end] = entry;
    if (!Number.isInteger(index) || index <= previous || index >= rows.length || !Number.isInteger(end))
      throw new Error(`invalid Channel ${label} end`);
    const row = rows[index];
    if (row.wrapped !== wrapped || end < 0 || end >= row.length) throw new Error(`invalid Channel ${label} end`);
    const cachedStart = verifiedCopySuffixStart.get(row);
    const checkUntil = cachedStart !== undefined && cachedStart <= row.length ? cachedStart : row.length;
    if (end < checkUntil) {
      for (let column=end; column<checkUntil; column++) {
        const cell = rowCell(row,column);
        if (cell.width !== 1 || cell.text !== ' ' || (cell.style & (4 | 8 | CELL_OVERLINE)) ||
            cell.underline !== undefined || cell.hyperlink_id !== undefined)
          throw new Error(`invalid Channel ${label} suffix`);
      }
      verifiedCopySuffixStart.set(row, end);
    }
    // A retained image can cover fresh blank cells. Preserve its pixels and
    // omit this copy optimization rather than rejecting an otherwise valid frame.
    if (!(row.imageSlices ?? []).some(slice=>slice.column+images[slice.id].columns>end && slice.column<row.length))
      ends[index] = end;
    previous = index;
  }
  return Object.freeze(ends);
}

function validStyle(cell, links, extended) {
  return cell && Number.isInteger(cell.style) && cell.style >= 0 &&
    (extended ? cell.style <= 255 : cell.style <= 123 && (cell.style & 4) === 0) &&
    typeof cell.foreground === 'string' && colors.test(cell.foreground) &&
    typeof cell.background === 'string' && colors.test(cell.background) &&
    (cell.underline === undefined || underlines.has(cell.underline)) &&
    (cell.underline_color === undefined || (typeof cell.underline_color === 'string' && colors.test(cell.underline_color))) &&
    (cell.hyperlink_id === undefined || links.has(cell.hyperlink_id));
}

function decodedStyle(style, extended) {
  return extended && (style & 4) ? (style & ~4) | CELL_CONCEALED : style;
}

const emptyAttributes = Object.freeze({underline:undefined,underline_color:undefined,hyperlink_id:undefined});
const hasBase64Bytes = typeof Uint8Array.fromBase64 === 'function';

function decodeBase64Bytes(encoded) {
  if (hasBase64Bytes) return Uint8Array.fromBase64(encoded);
  const text = atob(encoded);
  const bytes = new Uint8Array(text.length);
  for (let i=0; i<text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

// Prove the entire long row before sharing any populated glyph cells.
// Rich colors and Unicode return before allocating a cache or DataView.
function uniformDenseAscii(bytes, text, count, attributes) {
  if (count < 64 || attributes.length || text.length !== count) return false;
  const edge = (count-1)*denseCellStride;
  if (bytes[7] !== 1 || bytes[8] !== 1 ||
      bytes[0] !== bytes[edge] || bytes[1] !== bytes[edge+1] || bytes[2] !== bytes[edge+2] ||
      bytes[3] !== bytes[edge+3] || bytes[4] !== bytes[edge+4] || bytes[5] !== bytes[edge+5] ||
      bytes[6] !== bytes[edge+6]) return false;
  if (/[^\x20-\x7e]/.test(text)) return false;
  const view = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const first = view.getUint32(0), second = view.getUint32(4);
  for (let start = denseCellStride; start < bytes.length; start += denseCellStride) {
    if (view.getUint32(start) !== first || view.getUint32(start+4) !== second || bytes[start+8] !== 1) return false;
  }
  return true;
}

function validateDenseRow(row, cols, links, referenced, supportsImages, binary, previous) {
  const {wrapped, columns, cell_bytes, cell_span, text, attributes = []} = row;
  let first = 0, last = cols, base;
  if (cell_span !== undefined) {
    if (!binary || !previous || !Array.isArray(cell_span) || cell_span.length !== 2)
      throw new Error('invalid dense Channel cell span');
    const [start,count] = cell_span;
    if (!Number.isInteger(start) || start < 0 || start >= cols ||
        !Number.isInteger(count) || count < 1 || count > cols-start)
      throw new Error('invalid dense Channel cell span');
    first = start;
    last = start+count;
    if (rowCell(previous,first).width === 0 || rowCell(previous,last)?.width === 0)
      throw new Error('dense Channel cell span splits a base wide glyph');
    base = previous;
  }
  const count = last-first;
  if (typeof wrapped !== 'boolean' || columns !== cols || row.cells !== undefined ||
      row.styles !== undefined || row.runs !== undefined ||
      (binary ? cell_bytes !== null : typeof cell_bytes !== 'string' ||
        cell_bytes.length !== cols * 12 || /[^a-zA-Z0-9+/]/.test(cell_bytes)) ||
      typeof text !== 'string' || text.length > count * maxClusterBytes ||
      !Array.isArray(attributes) || attributes.length > count) throw new Error('invalid dense Channel row');
  let bytes;
  if (binary) {
    const end = binary.offset + count*denseCellStride;
    if (end > binary.data.length) throw new Error('truncated dense Channel cell bytes');
    bytes = binary.data.subarray(binary.offset,end);
    binary.offset = end;
  } else bytes = decodeBase64Bytes(cell_bytes);
  const styles = attributes.length ? new Map() : undefined;
  for (const attribute of attributes) {
    const {column, underline, underline_color, hyperlink_id} = attribute ?? {};
    if (!Number.isInteger(column) || column < first || column >= last || styles.has(column) ||
        (underline === undefined && underline_color === undefined && hyperlink_id === undefined) ||
        (underline !== undefined && !underlines.has(underline)) ||
        (underline_color !== undefined && (typeof underline_color !== 'string' || !colors.test(underline_color))) ||
        (hyperlink_id !== undefined && !links.has(hyperlink_id))) throw new Error('invalid dense Channel attributes');
    styles.set(column, {underline,underline_color,hyperlink_id});
  }
  const decoded = [], rowLinks = new Set();
  let offset = 0, textBytes = 0, lead = false, blank;
  if (uniformDenseAscii(bytes,text,count,attributes)) {
    const foreground = (bytes[0]<<16)|(bytes[1]<<8)|bytes[2];
    const background = (bytes[3]<<16)|(bytes[4]<<8)|bytes[5];
    const style = decodedStyle(bytes[6],true), asciiCells = [];
    for (let index = 0; index < count; index++) {
      const glyph = text[index], code = text.charCodeAt(index);
      let cell = code === 32 ? (style === 0 ? blank : undefined) : asciiCells[code-33];
      if (!cell) {
        cell = Object.freeze({text:glyph,width:1,style,foreground,background,
          underline:undefined,underline_color:undefined,hyperlink_id:undefined});
        if (code !== 32) asciiCells[code-33] = cell;
      }
      decoded.push(cell);
      blank = code === 32 && style === 0 ? cell : undefined;
    }
    offset = textBytes = count;
  } else {
    // Wide text in build logs interleaves paths, counters and continuation
    // cells. Start a row-local cache only after a validated wide pair.
    // Slot zero is the continuation, slots 1..94 are printable ASCII ink.
    let mixed;
    for (let column = first, start = 0; column < last; column++, start += denseCellStride) {
      // Dense colors are already RGB bytes. Keep them as integers until a
      // consumer needs CSS, and pass them directly to the raster painter.
      const foreground = (bytes[start] << 16) | (bytes[start+1] << 8) | bytes[start+2];
      const background = (bytes[start+3] << 16) | (bytes[start+4] << 8) | bytes[start+5];
      const style = decodedStyle(bytes[start+6],true);
      const width = bytes[start+7], units = bytes[start+8];
      if (width > 2 || units === 0 || units > maxClusterBytes || offset + units > text.length)
        throw new Error('invalid dense Channel cell');
      const glyph = units === 1 ? text[offset] : text.slice(offset,offset+units);
      const code = units === 1 ? text.charCodeAt(offset) : 0;
      offset += units;
      if (code >= 0x20 && code <= 0x7e) textBytes++;
      else {
        const size = utf8Bytes(glyph);
        if (size > maxClusterBytes || invalidCellText.test(glyph)) throw new Error('invalid dense Channel text');
        textBytes += size;
      }
      if (lead !== (width === 0) || (width === 0 && glyph !== ' ')) throw new Error('invalid Channel wide span');
      lead = width === 2;
      const {underline,underline_color,hyperlink_id} = styles?.get(column) ?? emptyAttributes;
      if (hyperlink_id !== undefined) {
        rowLinks.add(hyperlink_id);
        referenced.add(hyperlink_id);
      }
      if (!mixed && width === 0 && count >= 64 && !styles) mixed = [];
      if (mixed && (width === 0 || (width === 1 && code > 32 && code <= 126))) {
        const slot = width === 0 ? 0 : code-32;
        let cell = mixed[slot];
        if (!cell || cell.foreground !== foreground || cell.background !== background || cell.style !== style) {
          cell = mixed[slot] = Object.freeze({text:glyph,width,style,foreground,background,
            underline:undefined,underline_color:undefined,hyperlink_id:undefined});
        }
        decoded.push(cell);
        blank = undefined;
        continue;
      }
      const plainBlank = glyph === ' ' && width === 1 && style === 0 &&
        underline === undefined && underline_color === undefined && hyperlink_id === undefined;
      if (plainBlank && blank?.foreground === foreground && blank.background === background) {
        decoded.push(blank);
      } else {
        const cell = Object.freeze({text:glyph,width,style,foreground,background,underline,underline_color,hyperlink_id});
        decoded.push(cell);
        blank = plainBlank ? cell : undefined;
      }
    }
  }
  if (lead || offset !== text.length) throw new Error('invalid dense Channel row width');
  let cells = decoded;
  if (base) {
    cells = base.slice();
    textBytes += base.textBytes;
    let retainedLinks = base.links.length > 0 && rowLinks.size === 0;
    if (retainedLinks) {
      for (let column = first; column < last; column++) {
        const before = rowCell(base,column);
        textBytes -= utf8Bytes(before.text);
        cells[column] = decoded[column-first];
        if (before.hyperlink_id !== undefined) retainedLinks = false;
      }
    } else {
      for (let column = first; column < last; column++) {
        textBytes -= utf8Bytes(rowCell(base,column).text);
        cells[column] = decoded[column-first];
      }
    }
    if (base.links.length) {
      // An edited row still advertises every link it references. Include
      // retained cells in column order just as for a complete row.
      rowLinks.clear();
      if (retainedLinks) {
        // No old or new span cell carries a link, so original column order
        // and membership remain exact. Still validate the current resource table.
        for (const id of base.links) {
          if (!links.has(id)) throw new Error('unresolved dense Channel hyperlink');
          rowLinks.add(id);
          referenced.add(id);
        }
      } else {
        for (const {hyperlink_id} of cells) {
          if (hyperlink_id === undefined) continue;
          if (!links.has(hyperlink_id)) throw new Error('unresolved dense Channel hyperlink');
          rowLinks.add(hyperlink_id);
          referenced.add(hyperlink_id);
        }
      }
    }
  }
  const imageSlices = validateSlices(row.image_slices, cols, supportsImages);
  const admitted = new DenseChannelRow(cells, {wrapped,textBytes,links:Object.freeze([...rowLinks]),imageSlices});
  if (base) markCellSpan(admitted,base,first,last);
  return admitted;
}

function packedCell(text, width, {foreground,background,style,underline,underline_color,hyperlink_id}) {
  return Object.freeze({text,foreground,background,width,style,underline,underline_color,hyperlink_id});
}

function validatePackedRow(row, cols, links, referenced, supportsImages, extended) {
  if (!row || typeof row.wrapped !== 'boolean' || row.columns !== cols || row.cells !== undefined ||
      !Array.isArray(row.styles) || row.styles.length > cols || !Array.isArray(row.runs) || row.runs.length > cols)
    throw new Error('invalid packed Channel row');
  const styles = row.styles.map(paint => {
    if (!validStyle(paint, links, extended)) throw new Error('invalid packed Channel style');
    const {foreground,background,style,underline,underline_color,hyperlink_id} = paint;
    return {foreground,background,style:decodedStyle(style,extended),underline,underline_color,hyperlink_id};
  });
  const cells = [], blanks = [], usedStyles = new Set(), rowLinks = new Set();
  let asciiGlyphs;
  let textBytes = 0, lead = false;
  const append = (text, width, paint) => {
    if (cells.length >= cols) throw new Error('packed Channel row width');
    if (lead !== (width === 0) || (width === 0 && text !== ' '))
      throw new Error('invalid Channel wide span');
    lead = width === 2;
    cells.push(packedCell(text,width,paint));
  };
  for (const run of row.runs) {
    if (!Array.isArray(run) || (run.length !== 2 && run.length !== 3)) throw new Error('invalid packed Channel run');
    const [index, text, width] = run, explicit = run.length === 3;
    if (!Number.isInteger(index) || index < 0 || index >= styles.length ||
        typeof text !== 'string' || !text.length ||
        text.length > (explicit ? maxClusterBytes : (cols - cells.length) * 2) || invalidCellText.test(text) ||
        (explicit && (!Number.isInteger(width) || width < 0 || width > 2)))
      throw new Error('invalid packed Channel run');
    const paint = styles[index], size = utf8Bytes(text);
    if (explicit && size > maxClusterBytes) throw new Error('Channel cluster byte limit');
    textBytes += size;
    if (explicit || text.length === 1) append(text,explicit ? width : 1,paint);
    else if (size === text.length) {
      // The bytes and UTF-16 counts can only match for an ASCII run.
      if (cells.length+text.length > cols) throw new Error('packed Channel row width');
      if (lead) throw new Error('invalid Channel wide span');
      const reuseGlyphs = text.length >= 32;
      let cache;
      for (let i=0; i<text.length; i++) {
        const glyph = text[i];
        if (glyph === ' ') cells.push(blanks[index] ??= packedCell(glyph,1,paint));
        else if (reuseGlyphs) {
          // Long scalar runs often repeat a small alphabet. Keep reuse local
          // to this row and exact admitted style; short/Unicode cells stay cheap.
          cache ??= (asciiGlyphs ??= [])[index] ??= [];
          const code = text.charCodeAt(i) - 33;
          cells.push(cache[code] ??= packedCell(glyph,1,paint));
        } else cells.push(packedCell(glyph,1,paint));
      }
    } else for (const scalar of text) append(scalar,1,paint);
    usedStyles.add(index);
    if (paint.hyperlink_id !== undefined) {
      rowLinks.add(paint.hyperlink_id);
      referenced.add(paint.hyperlink_id);
    }
  }
  if (lead) throw new Error('invalid Channel wide span');
  if (cells.length !== cols || usedStyles.size !== styles.length) throw new Error('invalid packed Channel row width or styles');
  const imageSlices = validateSlices(row.image_slices, cols, supportsImages);
  return Object.freeze(Object.assign(cells, {wrapped: row.wrapped, textBytes, links:Object.freeze([...rowLinks]), imageSlices}));
}

function validateRow(row, cols, links, referenced, supportsImages, version, binary, previous) {
  const dense = version === CHANNEL_DENSE_VERSION;
  if (row?.cell_bytes !== undefined || row?.cell_span !== undefined) {
    if (!dense) throw new Error('dense Channel row version');
    return validateDenseRow(row, cols, links, referenced, supportsImages, binary, previous);
  }
  const packed = dense || supportsPackedRows(version), extended = supportsChannelRendition(version);
  if (packed && row?.cells === undefined) return validatePackedRow(row, cols, links, referenced, supportsImages, extended);
  if (packed && (row.styles !== undefined || row.runs !== undefined || row.columns !== undefined))
    throw new Error('mixed Channel row encodings');
  if (!row || typeof row.wrapped !== 'boolean' || !Array.isArray(row.cells) || row.cells.length !== cols)
    throw new Error('invalid Channel row');
  let textBytes = 0;
  const rowLinks = new Set();
  const cells = row.cells.map((cell, i) => {
    if (!validStyle(cell, links, extended) || !Number.isInteger(cell.width) || cell.width < 0 || cell.width > 2 ||
        typeof cell.text !== 'string' || !cell.text.length || cell.text.length > maxClusterBytes || invalidCellText.test(cell.text))
      throw new Error('invalid Channel cell');
    const size = utf8Bytes(cell.text);
    if (size > maxClusterBytes) throw new Error('Channel cluster byte limit');
    textBytes += size;
    if ((cell.width === 2 && row.cells[i + 1]?.width !== 0) ||
        (cell.width === 0 && (row.cells[i - 1]?.width !== 2 || cell.text !== ' ')))
      throw new Error('invalid Channel wide span');
    const {text, foreground, background, width, style, underline, underline_color, hyperlink_id} = cell;
    if (hyperlink_id !== undefined) {
      rowLinks.add(hyperlink_id);
      referenced.add(hyperlink_id);
    }
    return Object.freeze({text, foreground, background, width, style:decodedStyle(style,extended), underline, underline_color, hyperlink_id});
  });
  const imageSlices = validateSlices(row.image_slices, cols, supportsImages);
  return Object.freeze(Object.assign(cells, {wrapped: row.wrapped, textBytes, links:Object.freeze([...rowLinks]), imageSlices}));
}

export function acceptChannelFrame(previous, encoded, expected, snapshotOnly = false) {
  const expectedVersion = expected.frameVersion ?? previous?.version;
  const limit = maxEncodedBytes + (supportsChannelImages(expectedVersion) ? maxEncodedImageBytes : 0);
  if (typeof encoded !== 'string' || encoded.length > limit) throw new Error('Channel frame byte limit');
  // The scalar wire counter is needed only when the conservative UTF-16
  // bound cannot prove the base frame budget. Parsed strings have no binary cells.
  const upperBytes = encoded.length * 3;
  const wireBytes = upperBytes <= maxEncodedBytes ? upperBytes : encodedUtf8Bytes(encoded);
  if (wireBytes > limit) throw new Error('Channel frame byte limit');
  return acceptChannelUpdate(previous,JSON.parse(encoded),expected,snapshotOnly,wireBytes);
}

export function acceptChannelPayload(previous, {frame,frame_bytes}, expected, snapshotOnly = false) {
  return typeof frame === 'string'
    ? acceptChannelFrame(previous,frame,expected,snapshotOnly)
    : acceptChannelUpdate(previous,frame,expected,snapshotOnly,frame_bytes);
}

export function acceptChannelUpdate(previous, update, expected, snapshotOnly, wireBytes) {
  if (!Number.isSafeInteger(wireBytes) || wireBytes < 1) throw new Error('Channel frame byte limit');
  const expectedVersion = expected.frameVersion ?? previous?.version;
  const stamp = update?.stamp;
  if (!stamp || (stamp.version !== textChannelVersion && !supportsChannelImages(stamp.version)) ||
      (expectedVersion !== undefined && stamp.version !== expectedVersion) || stamp.session !== expected.session ||
      stamp.epoch !== String(expected.epoch) || stamp.resource_generation !== stamp.epoch ||
      !['primary','alternate'].includes(stamp.screen))
    throw new Error('foreign Channel frame');
  channelCounter(stamp.epoch);
  const revision = channelCounter(stamp.revision), layout = channelCounter(stamp.layout);
  if (previous && (previous.epoch !== expected.epoch || previous.session !== expected.session ||
      revision <= channelCounter(previous.revision) || layout < channelCounter(previous.layout)))
    throw new Error('stale Channel frame');
  if (!Array.isArray(update.rows) || update.rows.length > 128) throw new Error('Channel row bounds');
  const moves = update.moves === undefined ? [] : update.moves;
  if (update.moves !== undefined && (!supportsRowMoves(stamp.version) || update.kind !== 'delta' ||
      !Array.isArray(moves) || moves.length > 128)) throw new Error('invalid Channel row moves');
  const supportsImages = supportsChannelImages(stamp.version);
  const imageBase = update.kind === 'delta' ? previous : null;
  const {images: newImages, encodedBytes} = validatedImages(update.images,
    supportsImages, imageBase, previous, incomingRasters.get(update), stamp.version);
  const cellData = incomingCells.get(update);
  if (wireBytes > maxEncodedBytes + encodedBytes - (cellData?.byteLength ?? 0)) throw new Error('Channel frame byte limit');
  const binary = cellData ? {data:cellData,offset:0} : undefined;
  const links = validatedHyperlinks(update.hyperlinks, previous), referenced = new Set();

  let cols, rows, retainedRowView;
  if (update.kind === 'snapshot') {
    cols = update.cols;
    if (!Number.isInteger(cols) || cols < 1 || cols > 256 || !update.rows.length || cols * update.rows.length > 32768)
      throw new Error('Channel dimension limit');
    if (previous && previous.layout === stamp.layout && (cols !== previous.cols || update.rows.length !== previous.rows.length))
      throw new Error('Channel geometry requires new layout');
    rows = update.rows.map(row => validateRow(row, cols, links, referenced, supportsImages, stamp.version,binary));
  } else {
    if (snapshotOnly || update.kind !== 'delta' || !previous ||
        update.base_revision !== previous.revision || stamp.layout !== previous.layout || stamp.screen !== previous.screen ||
        stamp.version !== previous.version || update.rows.length > previous.rows.length) throw new Error('invalid Channel delta base');
    cols = previous.cols;
    const baseRows = admittedRows(previous.rows);
    if (stamp.version === CHANNEL_DENSE_VERSION && !update.rows.length && !moves.length &&
        Object.isFrozen(baseRows) && Object.isFrozen(previous.rows)) {
      rows = baseRows;
      retainedRowView = previous.rows;
    } else rows = baseRows.slice();
    const seen = new Set();
    for (const move of moves) {
      const {from, to, count} = move ?? {};
      if (![from,to,count].every(Number.isInteger) || from < 0 || to < 0 || count < 1 || from === to ||
          from + count > rows.length || to + count > rows.length) throw new Error('invalid Channel row move');
      for (let offset = 0; offset < count; offset++) {
        const index = to + offset;
        if (seen.has(index)) throw new Error('overlapping Channel row moves');
        rows[index] = baseRows[from + offset];
        seen.add(index);
      }
    }
    for (const edit of update.rows) {
      const index = edit?.index;
      if (!Number.isInteger(index) || index < 0 || index >= rows.length || seen.has(index))
        throw new Error('invalid Channel row index');
      rows[index] = validateRow(edit.row, cols, links, referenced, supportsImages, stamp.version,binary,baseRows[index]);
      seen.add(index);
    }
  }
  if (binary && binary.offset !== binary.data.length) throw new Error('unused dense Channel cell bytes');
  if (links.size !== referenced.size) throw new Error('unreferenced Channel hyperlinks');
  // A cursor-only v9 delta cannot change the text budget or resource set.
  // Require an unbroken chain from a snapshot admitted here. Caller-created
  // frames can share the frozen rows without sharing their resource tables.
  const verifiedDense = stamp.version === CHANNEL_DENSE_VERSION &&
    (update.kind === 'snapshot' || admittedDenseFrames.has(previous));
  const reuseResources = retainedRowView && verifiedDense && !newImages.size;
  if (!reuseResources && rows.reduce((bytes, row) => bytes + row.textBytes, 0) > maxTextBytes)
    throw new Error('Channel text byte limit');
  const hyperlinks = reuseResources ? previous.hyperlinks : resolveHyperlinks(rows, links, previous);
  const {cursor_row, cursor_col, cursor_shape, cursor_visible, pending_wrap, cursor_color} = stamp;
  if (cursor_color !== undefined && (typeof cursor_color !== 'string' || !/^#[a-f0-9]{6}$/i.test(cursor_color)))
    throw new Error('invalid Channel cursor color');
  if (!Number.isInteger(cursor_row) || cursor_row < 0 || cursor_row >= rows.length ||
      !Number.isInteger(cursor_col) || cursor_col < 0 || cursor_col >= cols ||
      !['block','underline','beam'].includes(cursor_shape) || typeof cursor_visible !== 'boolean' || typeof pending_wrap !== 'boolean')
    throw new Error('invalid Channel cursor');
  const images = reuseResources ? previous.images : resolveImages(rows, cols, newImages, imageBase);
  const wrap_margins = validateWrapMargins(update.wrap_margins, rows, stamp.version);
  const wrap_copy_ends = validateCopyEnds(update.wrap_copy_ends, rows, images, stamp.version, true);
  const hard_copy_ends = validateCopyEnds(update.hard_copy_ends, rows, images, stamp.version, false);
  const frame = Object.freeze({version: stamp.version, session: stamp.session, epoch: expected.epoch,
    revision: stamp.revision, layout: stamp.layout, screen: stamp.screen, cols, rows: retainedRowView ?? channelRowView(rows),
    hyperlinks, images, cursor_row, cursor_col, cursor_shape, cursor_visible, pending_wrap, cursor_color,
    ...(wrap_margins && {wrap_margins}), ...(wrap_copy_ends && {wrap_copy_ends}),
    ...(hard_copy_ends && {hard_copy_ends})});
  if (verifiedDense) admittedDenseFrames.add(frame);
  if (moves.length === 1) {
    const {from,to,count} = moves[0];
    frameMoves.set(frame,Object.freeze({base:update.base_revision,from,to,count}));
  }
  return frame;
}

export const MAX_PROJECTED_HISTORY_ROWS = 65536;
const maxHistoryTextBytes = 131200;
const historyBlank = Object.freeze({text:' ',foreground:'#d9e5ef',background:'#111820',width:1,style:0});

function matchesHistoryCell(text, offset, length, {text:glyph,width}) {
  if (length === 0) return width === 0 || glyph === ' ';
  if (width === 0 || length !== glyph.length) return false;
  return length === 1 ? text[offset] === glyph : text.startsWith(glyph,offset);
}

// Projection sources are ordered by input row and column. After a resize the
// old first cell can be in the middle of a newly wrapped row.
export function historySourceIndex(sources, source) {
  const row = channelCounter(source.row);
  return sources.findLastIndex(anchor => {
    const candidate = channelCounter(anchor.row);
    return candidate < row || candidate === row && anchor.column <= source.column;
  });
}

// The browser selects from the same immutable text that supplied these paint
// rows. A search window can also carry a short prefix of the following window.
export function acceptHistoryProjection(encoded, owner, search = false, expectedVersion) {
  const limit = maxEncodedBytes + maxEncodedImageBytes;
  if (typeof encoded !== 'string' || encoded.length > limit) throw new Error('history projection byte limit');
  const wireBytes = encodedUtf8Bytes(encoded);
  if (wireBytes > limit) throw new Error('history projection byte limit');
  const view = JSON.parse(encoded);
  const packed = supportsPackedRows(view?.version);
  if (!view || (!packed && view.version !== CHANNEL_IMAGE_VERSION) ||
      (expectedVersion !== undefined && view.version !== expectedVersion) || view.owner?.session !== owner.session ||
      view.owner.epoch !== owner.epoch || view.owner.generation !== owner.generation)
    throw new Error('foreign history projection');
  const {cols,text,offset,total_rows,revision,default_background,reference_start_complete} = view;
  const referenceProof = reference_start_complete !== undefined;
  if (referenceProof && (view.version !== CHANNEL_RENDITION_VERSION || typeof reference_start_complete !== 'boolean'))
    throw new Error('invalid history reference boundary');
  if (default_background !== undefined && (typeof default_background !== 'string' || !/^#[a-f0-9]{6}$/i.test(default_background)))
    throw new Error('invalid history default background');
  const blank = default_background === undefined || default_background === historyBlank.background
    ? historyBlank : Object.freeze({...historyBlank,background:default_background});
  channelCounter(revision);
  // Each UTF-16 unit contributes at most three UTF-8 bytes.
  if (!Number.isInteger(cols) || cols < 1 || cols > 256 ||
      !Number.isInteger(offset) || offset < 0 || !Number.isInteger(total_rows) ||
      total_rows < offset || total_rows > MAX_PROJECTED_HISTORY_ROWS ||
      !Array.isArray(view.rows) || view.rows.length > 128 || view.rows.length + offset > total_rows ||
      (total_rows > 0 && view.rows.length === 0) ||
      typeof text !== 'string' || text.length > maxHistoryTextBytes ||
      (text.length * 3 > maxHistoryTextBytes && encodedUtf8Bytes(text) > maxHistoryTextBytes) ||
      /[\x00-\x08\x0b-\x1f\x7f-\x9f\ud800-\udfff]/u.test(text))
    throw new Error('invalid history projection bounds');
  const {images: newImages, encodedBytes} = validatedImages(view.images,true,null,null);
  if (wireBytes > maxEncodedBytes + encodedBytes) throw new Error('history projection byte limit');
  const links = validatedHyperlinks(view.hyperlinks,null), referenced = new Set();
  const sources = [], offsets = [], uncertainReferenceRows = [];
  let previousRow = 0n, previousColumn = -1, end = 0, wraps = true, paintBytes = 0;
  const rows = view.rows.map(entry => {
    const uncertain = entry?.uncertain_reference_boundary;
    if (referenceProof ? typeof uncertain !== 'boolean' : uncertain !== undefined)
      throw new Error('invalid history reference boundary');
    if (referenceProof) uncertainReferenceRows.push(uncertain);
    const source = entry?.source;
    const rowId = channelCounter(source?.row);
    if (!Number.isInteger(source?.column) || source.column < 0 || source.column >= 256 ||
        rowId < previousRow || (rowId === previousRow && source.column <= previousColumn))
      throw new Error('invalid history row source');
    previousRow = rowId;previousColumn = source.column;
    sources.push(Object.freeze({row:source.row,column:source.column}));
    const width = packed && entry.paint?.cells === undefined ? entry.paint?.columns : entry.paint?.cells?.length;
    if (!Number.isInteger(width) || width < 0 || width > cols) throw new Error('invalid history row width');
    const row = validateRow(entry.paint,width,links,referenced,true,view.version);
    paintBytes += row.textBytes;
    const runs = entry.text_offset_runs;
    if ((entry.text_offsets !== undefined) === (runs !== undefined))
      throw new Error('invalid history copy encoding');
    const start = end + Number(!wraps);
    if (!wraps && text[end] !== '\n') throw new Error('invalid history copy boundary');
    let bounds = entry.text_offsets;
    if (runs !== undefined) {
      if (!Array.isArray(runs) || runs.length > width) throw new Error('invalid history copy runs');
      let column = 0, offset = start;
      bounds = [offset];
      for (const run of runs) {
        if (!Array.isArray(run) || run.length !== 2) throw new Error('invalid history copy run');
        const [count,delta] = run;
        if (!Number.isInteger(count) || count <= 0 || count > width-column ||
            !Number.isInteger(delta) || delta < 0 || delta > maxClusterBytes ||
            delta*count > text.length-offset) throw new Error('invalid history copy run');
        const stop = column + count;
        for (; column < stop; column++) {
          if (!matchesHistoryCell(text,offset,delta,row[column])) throw new Error('invalid history copy range');
          bounds.push(offset += delta);
        }
      }
      if (column !== width) throw new Error('invalid history copy runs');
    } else {
      if (!Array.isArray(bounds) || bounds.length !== width + 1 || bounds[0] !== start)
        throw new Error('invalid history copy boundary');
      for (let i=0; i<width; i++) {
        const first = bounds[i], last = bounds[i+1];
        if (!Number.isInteger(last) || last < first || last > text.length ||
            !matchesHistoryCell(text,first,last-first,row[i])) throw new Error('invalid history copy range');
      }
    }
    end = bounds[width];wraps = row.wrapped;
    offsets.push(Object.freeze(bounds));
    return Object.freeze(Object.assign([...row,...Array(cols-width).fill(blank)], {wrapped:row.wrapped,imageSlices:row.imageSlices}));
  });
  if (end > text.length || text.length - end > (search ? 128 : 0) ||
      paintBytes > maxTextBytes || links.size !== referenced.size)
    throw new Error('invalid history projection resources');
  return Object.freeze({session:owner.session,epoch:owner.epoch,revision,offset,total_rows,text,cols,
    rows:Object.freeze(rows), sources:Object.freeze(sources), offsets:Object.freeze(offsets),
    images:resolveImages(rows,cols,newImages,null,true),cursor_visible:false,
    ...(referenceProof && {referenceStartComplete:reference_start_complete,
      uncertainReferenceRows:Object.freeze(uncertainReferenceRows)})});
}
