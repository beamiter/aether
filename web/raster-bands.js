const BAND_PIXELS = 256 * 1024;
export const littleEndian = new Uint8Array(Uint32Array.of(1).buffer)[0] === 1;

export function rgba(r,g,b) {
  return littleEndian ? (0xff000000 | b<<16 | g<<8 | r) >>> 0 : (r<<24 | g<<16 | b<<8 | 255) >>> 0;
}

export function rasterBand(cache, g, width, rowHeight, rows) {
  const rowsPerBand = Math.max(1,Math.floor(BAND_PIXELS/(width*rowHeight)));
  const height = Math.min(rowsPerBand,rows)*rowHeight;
  if (cache.band?.data.width !== width || cache.band.data.height !== height) {
    const data = g.createImageData(width,height);
    cache.band = {data,pixels:new Uint32Array(data.data.buffer,data.data.byteOffset,data.data.length/4)};
  }
  const {data,pixels} = cache.band;
  return {data,pixels,rowsPerBand};
}

export function contiguousRows(damage, start, limit) {
  const {y,first,last} = damage[start];
  let end = start+1;
  while (end < damage.length && end-start < limit && damage[end].y === y+end-start &&
      damage[end].first === first && damage[end].last === last) end++;
  return end;
}
