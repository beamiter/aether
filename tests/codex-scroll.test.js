import test from 'node:test';
import assert from 'node:assert/strict';
import { detectShift, rowKeys, remainingTravel } from '../web/codex-scroll.js';
const a = ['prompt', 'a', 'b', 'c', 'd', 'e', 'f', '', '› draft', 'status'];
const b = ['prompt', 'x', 'a', 'b', 'c', 'd', 'e', '', '› draft', 'status'];
test('only verified moving transcript rows translate in either direction', () => {
  assert.deepEqual(detectShift(a, b, 1), { top: 1, bottom: 7, rows: 1 });
  assert.deepEqual(detectShift(b, a, -1), { top: 1, bottom: 7, rows: -1 });
  assert.equal(detectShift(b, a, 1), null);
  assert.equal(
    detectShift(
      a,
      b.map((x) => (x === '› draft' ? '› edited' : x)),
      1,
    ),
    null,
  );
  assert.equal(detectShift(a, a, 1), null);
  assert.equal(
    detectShift(['x', 'x', 'x', 'x', 'x', 'x', 'y'], ['y', 'x', 'x', 'x', 'x', 'x', 'x'], 1),
    null,
  );
});
test('CJK signatures preserve continuation cells and rendition', () => {
  const cell = { text: '中', width: 2, style: 0 };
  const frame = { cols: 2, rows: [[cell, { text: '', width: 0, style: 0 }]] };
  const first = rowKeys(frame);
  assert.notDeepEqual(
    first,
    rowKeys({ ...frame, rows: [[cell, { text: ' ', width: 1, style: 0 }]] }),
  );
  assert.notDeepEqual(
    first,
    rowKeys({ ...frame, rows: [[{ ...cell, style: 1 }, frame.rows[0][1]]] }),
  );
});
test('elapsed frame time reaches its destination', () => {
  assert.equal(remainingTravel(24, 0), 24);
  assert.equal(remainingTravel(24, 41), 6);
  assert.equal(remainingTravel(24, 82), 0);
  assert.equal(remainingTravel(-24, 200), 0);
});

test('presentation uses bounded source bands and input cancels to the current raw frame', async () => {
  const { installCodexScroll } = await import('../web/codex-scroll.js');
  const listeners = new Map(),
    documentListeners = new Map(),
    draws = [];
  const context = {
    drawImage(...args) {
      draws.push(args);
    },
    save() {},
    restore() {},
    beginPath() {},
    rect() {},
    clip() {},
    clearRect() {},
  };
  const doc = {
    hidden: false,
    createElement: () => ({ getContext: () => context }),
    addEventListener: (name, fn) => documentListeners.set(name, fn),
  };
  const canvas = {
    width: 100,
    height: 200,
    ownerDocument: doc,
    getContext: () => context,
    addEventListener: (name, fn) => listeners.set(name, fn),
  };
  let now = 0,
    next = 0;
  const callbacks = new Map();
  const view = installCodexScroll({
    canvas,
    eligible: () => true,
    getOwner: () => 1,
    clock: () => now,
    request: (fn) => {
      callbacks.set(++next, fn);
      return next;
    },
    cancel: (id) => callbacks.delete(id),
  });
  const frame = (lines) => ({
    screen: 'alternate',
    layout: 1,
    cols: 1,
    rows: lines.map((text) => [{ text, width: 1, style: 0 }]),
  });
  view.paint(frame(a), () => {});
  listeners.get('wheel')({ defaultPrevented: true, deltaY: -1 });
  view.paint(frame(b), () => {});
  assert.equal(callbacks.size, 1);
  const translated = draws.filter((args) => args.length === 9);
  assert.ok(translated.length >= 2);
  assert.ok(translated.every((args) => args[2] === 20 && args[4] === 120));
  documentListeners.get('beforeinput')();
  assert.equal(callbacks.size, 0);
  assert.equal(draws.at(-1).length, 3);
  now = 200;
  view.paint(frame(a), () => {});
  assert.equal(callbacks.size, 0);
});

for (const boundary of ['owner', 'width', 'height', 'expiry']) {
  test(`cancellation across ${boundary} never restores pixels into another surface`, async () => {
    const { installCodexScroll } = await import('../web/codex-scroll.js');
    const listeners = new Map();
    const draws = [];
    const context = {
      drawImage(...args) {
        draws.push(args);
      },
      save() {},
      restore() {},
      beginPath() {},
      rect() {},
      clip() {},
      clearRect() {},
    };
    const doc = {
      hidden: false,
      createElement: () => ({ getContext: () => context }),
      addEventListener() {},
    };
    const canvas = {
      width: 100,
      height: 200,
      ownerDocument: doc,
      getContext: () => context,
      addEventListener: (name, fn) => listeners.set(name, fn),
    };
    let owner = 1;
    let next = 0;
    const callbacks = new Map();
    const timers = new Map();
    const view = installCodexScroll({
      canvas,
      eligible: () => true,
      getOwner: () => owner,
      clock: () => 0,
      request: (fn) => {
        callbacks.set(++next, fn);
        return next;
      },
      cancel: (id) => callbacks.delete(id),
      setTimer: (fn) => {
        timers.set(++next, fn);
        return next;
      },
      clearTimer: (id) => timers.delete(id),
    });
    const frame = (lines) => ({
      screen: 'alternate',
      layout: 1,
      cols: 1,
      rows: lines.map((text) => [{ text, width: 1, style: 0 }]),
    });
    view.paint(frame(a), () => {});
    listeners.get('wheel')({ defaultPrevented: true, deltaY: -1 });
    view.paint(frame(b), () => {});
    assert.equal(callbacks.size, 1);
    assert.equal(timers.size, 1);
    draws.length = 0;
    if (boundary === 'owner') owner = 2;
    if (boundary === 'width') canvas.width++;
    if (boundary === 'height') canvas.height++;
    if (boundary === 'expiry') [...timers.values()][0]();
    else view.stop();
    assert.equal(draws.length, boundary === 'expiry' ? 1 : 0);
    assert.equal(callbacks.size, 0);
    assert.equal(timers.size, 0);
    draws.length = 0;
    view.stop();
    assert.equal(draws.length, 0, 'released raw images cannot be restored again');
  });
}
