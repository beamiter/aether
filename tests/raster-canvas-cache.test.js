import test from 'node:test';
import assert from 'node:assert/strict';
import {createRasterCanvasCache} from '../web/raster-canvas-cache.js';

function createDocument() {
  return {
    createElement(tag) {
      assert.equal(tag, 'canvas');
      return {
        getContext() {
          return {
            createImageData(width, height) {
              return {data: new Uint8ClampedArray(width * height * 4)};
            },
            putImageData: pixels => { this.pixels = pixels.data; },
          };
        },
      };
    },
  };
}

const raster = () => ({width: 1, height: 1, rgba: 'AQID/w=='});
const rasterCharge = 276;

test('shared byte pressure releases the least recent backing and redraws its pixels', () => {
  const get = createRasterCanvasCache(2 * rasterCharge);
  const document = createDocument();
  const first = raster(), second = raster(), third = raster();
  const previous = get(document, first), expired = get(document, second);
  assert.equal(get(document, first), previous);
  get(document, third);
  assert.equal(expired.width, 0);
  assert.equal(previous.width, 1);

  const rebuilt = get(document, second);
  assert.notEqual(rebuilt, expired);
  assert.deepEqual([...rebuilt.pixels], [1, 2, 3, 255]);
});

test('entry count and individually oversized backing both preserve rendering', () => {
  const document = createDocument();
  const first = raster(), second = raster();
  const get = createRasterCanvasCache(4 * rasterCharge, 1);
  const previous = get(document, first);
  get(document, second);
  assert.equal(previous.width, 0);

  const uncached = createRasterCanvasCache(rasterCharge - 1);
  const one = uncached(document, first);
  const two = uncached(document, first);
  assert.notEqual(one, two);
  assert.deepEqual(one.pixels, two.pixels);
});


test('diagnostics are opt-in primitive snapshots of actual admission and LRU release', () => {
  const get = createRasterCanvasCache(2 * rasterCharge);
  const document = createDocument();
  const first = raster(), second = raster(), third = raster();
  const one = get(document, first);
  assert.equal(get.diagnostics(), null);
  const initial = get.setDiagnosticsEnabled(true);
  assert.equal(initial.current_entries, 1);
  assert.equal(initial.owned_logical_bytes, rasterCharge);
  assert.equal(initial.initial_owned_logical_bytes, rasterCharge);
  const two = get(document, second);
  assert.equal(get(document, first), one);
  get(document, third);
  assert.equal(two.width, 0);
  assert.equal(one.width, 1);
  const stats = get.diagnostics();
  assert.equal(stats.current_entries, 2);
  assert.equal(stats.owned_logical_bytes, 2 * rasterCharge);
  assert.equal(stats.peak_owned_logical_bytes, 2 * rasterCharge);
  assert.equal(stats.hits, 1);
  assert.equal(stats.misses, 2);
  assert.equal(stats.admissions, 2);
  assert.equal(stats.admitted_logical_bytes, 2 * rasterCharge);
  assert.equal(stats.owned_logical_bytes, stats.initial_owned_logical_bytes +
    stats.admitted_logical_bytes - stats.released_logical_bytes);
  assert.equal(stats.evictions, 1);
  assert.equal(stats.explicit_canvas_resets, 1);
  assert.equal(stats.released_logical_bytes, rasterCharge);
  assert.ok(Object.isFrozen(stats));
  assert.ok(Object.values(stats).every(value => typeof value === 'number'));
  assert.equal(get.setDiagnosticsEnabled(false), null);
  get(document, second);
  assert.equal(get.diagnostics(), null);
  const fresh = get.setDiagnosticsEnabled(true);
  assert.equal(fresh.current_entries, 2);
  assert.equal(fresh.initial_owned_logical_bytes, 2 * rasterCharge);
  assert.equal(fresh.evictions, 0);
});

test('uncached diagnostic misses do not claim a release or retain the canvas', () => {
  const get = createRasterCanvasCache(rasterCharge - 1);
  get.setDiagnosticsEnabled(true);
  const resource = raster(), document = createDocument();
  const one = get(document, resource), two = get(document, resource);
  assert.notEqual(one, two);
  const stats = get.diagnostics();
  assert.equal(stats.uncached, 2);
  assert.equal(stats.admissions, 0);
  assert.equal(stats.current_entries, 0);
  assert.equal(stats.owned_logical_bytes, 0);
  assert.equal(stats.released_logical_bytes, 0);
  assert.equal(stats.explicit_canvas_resets, 0);
});
