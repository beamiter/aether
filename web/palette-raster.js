import {rgbValue} from './cell-colors.js';
import {contiguousRows,littleEndian,rasterBand,rgba} from './raster-bands.js';

// At 2x each tile uses four times the storage. Keep the pixel budget fixed.
const maxAtlasCells = 2048;

// Store the exact pixels drawn by Canvas, including its text hinting
// and blending. Only pixels that differ from the cell background are needed.
function captureStamps({source,texture,width,height,columns,positions}, tiles, paper) {
  let image;
  try {
    image = texture.getImageData(0,0,source.width,source.height);
  } catch {
    return null;
  }
  if (!image?.data || image.data.length !== source.width*source.height*4) return null;
  const pixels = new Uint32Array(image.data.buffer,image.data.byteOffset,image.data.length/4);
  const stamps = [];
  for (const [slot,{cell,trailing}] of tiles.entries()) {
    const pos = positions[slot], span = cell.width;
    const left = pos % columns * width;
    const top = Math.floor(pos / columns) * height;
    const color = rgbValue(cell.background), background = color === paper ? 0 : rgba(color>>>16,color>>8&255,color&255);
    const tail = trailing === undefined ? color : rgbValue(trailing);
    const trailingColor = tail === paper ? 0 : rgba(tail>>>16,tail>>8&255,tail&255);
    const points=[], colors=[];
    for (let y=0; y<height; y++) for (let x=0; x<width*span; x++) {
      const pixel = pixels[(top+y)*source.width+left+x];
      const base = x<width ? background : trailingColor;
      if (pixel === base) continue;
      const alpha = littleEndian ? pixel>>>24 : pixel&255;
      if (base !== 0 && alpha !== 255) return null;
      points.push((y<<8)|x);
      colors.push(pixel);
    }
    stamps.push({span,points:Uint16Array.from(points),colors:Uint32Array.from(colors)});
  }
  return stamps;
}

export function createPalettePainter() {
  const documents = new WeakMap();
  return (canvas, g, frame, damage, atlas, scale, drawTiles, paper) => {
    const document = canvas.ownerDocument;
    if (!document || scale > 2 || typeof g.putImageData !== 'function' || typeof g.createImageData !== 'function' ||
        g.globalAlpha !== 1 || g.globalCompositeOperation !== 'source-over' || g.direction !== 'ltr' ||
        g.textAlign !== 'start' || (g.filter && g.filter !== 'none') || g.shadowBlur || g.shadowOffsetX || g.shadowOffsetY ||
        document.fonts?.status === 'loading' || damage.some(({y,last})=>last>frame.rows[y].length)) return false;
    const colorSpace = g.getContextAttributes?.().colorSpace;
    if (colorSpace && colorSpace !== 'srgb') return false;
    let cache = documents.get(document);
    if (!cache) {
      cache = {};
      documents.set(document,cache);
      const invalidate = () => { cache.atlas = undefined; };
      document.fonts?.addEventListener?.('loadingdone',invalidate);
      document.fonts?.addEventListener?.('loadingerror',invalidate);
    }
    const language = canvas.closest?.('[lang]')?.lang ?? document.documentElement?.lang ?? '';
    const font = g.font;
    if (cache.atlas?.scale !== scale || cache.atlas.language !== language || cache.atlas.paper !== paper ||
        cache.atlas.font !== font || cache.atlas.width !== atlas.width || cache.atlas.height !== atlas.height) {
      // Use the Canvas atlas on the first paint of a font, cell size, and scale.
      // Start capturing pixels once this viewport needs another atlas paint.
      cache.atlas = {scale,language,font,paper,width:atlas.width,height:atlas.height,stamps:new Map(),cells:0};
      return false;
    }
    const byKey = cache.atlas.stamps;
    if (!byKey) return false;
    const stamps = [];
    const missing = [];
    for (const [slot,tile] of atlas.tiles.entries()) {
      const stamp = byKey.get(tile.key);
      if (stamp) stamps[slot] = stamp;
      else missing.push({...tile,slot});
    }
    if (missing.length) {
      const texture = drawTiles(missing);
      const captured = texture && captureStamps(texture,missing,paper);
      if (!captured) {
        cache.atlas.stamps = null;
        return false;
      }
      const limit = Math.floor(maxAtlasCells/(scale*scale));
      for (const [i,{key,slot}] of missing.entries()) {
        const stamp = captured[i];
        while (cache.atlas.cells+stamp.span > limit) {
          const oldest = byKey.keys().next().value;
          cache.atlas.cells -= byKey.get(oldest).span;
          byKey.delete(oldest);
        }
        cache.atlas.cells += stamp.span;
        stamps[slot] = stamp;
        byKey.set(key,stamp);
      }
    }
    const {slots,width:cw,height:ch} = atlas;
    const width = frame.cols*cw;
    const {data,pixels,rowsPerBand} = rasterBand(cache,g,width,ch,frame.rows.length);
    for (let start=0; start<damage.length;) {
      const {y,first,last} = damage[start];
      const end = contiguousRows(damage,start,rowsPerBand);
      for (let i=start; i<end; i++) {
        const rowIndex = damage[i].y;
        const row = frame.rows[rowIndex], line = (i-start)*ch*width;
        for (let x=first; x<last;) {
          const background = row[x].background;
          let next = x+1;
          while (next<last && row[next].background===background) next++;
          const color = rgbValue(background);
          pixels.fill(color === paper ? 0 : rgba(color>>>16,color>>8&255,color&255),line+x*cw,line+next*cw);
          x = next;
        }
        for (let copy=1; copy<ch; copy*=2) {
          pixels.copyWithin(line+copy*width,line,line+Math.min(copy,ch-copy)*width);
        }
        for (let x=first; x<last; x++) {
          const slot = slots[rowIndex*frame.cols+x];
          if (!slot) continue;
          const {points,colors} = stamps[slot-1];
          const left = line+x*cw;
          for (let sample=0; sample<points.length; sample++) {
            const point = points[sample];
            pixels[left+(point>>>8)*width+(point&255)] = colors[sample];
          }
        }
      }
      g.putImageData(data,0,y*ch,first*cw,0,(last-first)*cw,(end-start)*ch);
      start = end;
    }
    return true;
  };
}
