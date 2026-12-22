import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectShift,
  rowKeys,
  remainingTravel,
  detectPane,
  frameKeys,
} from '../web/codex-scroll.js';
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
    detectShift(
      ['x', 'x', 'x', 'x', 'x', 'x', 'y'],
      ['y', 'x', 'x', 'x', 'x', 'x', 'x'],
      1,
    ),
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
  assert.equal(remainingTravel(24, 32), 6);
  assert.equal(remainingTravel(24, 64), 0);
  assert.equal(remainingTravel(-24, 200), 0);
});

test('presentation uses bounded source bands and input cancels to the current raw frame', async () => {
  const { installCodexScroll } = await import('../web/codex-scroll.js');
  const listeners = new Map(),
    documentListeners = new Map(),
    draws = [];
  let allocations = 0, cellReads = 0;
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
    createElement: () => { allocations++; return { getContext: () => context }; },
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
    rows: lines.map((text) => new Proxy([{ text, width: 1, style: 0 }], {
      get(target, key) {
        if (key === '0') cellReads++;
        return Reflect.get(target, key);
      },
    })),
  });
  view.paint(frame(a), () => {});
  const workBeforeWheel = draws.length;
  listeners.get('wheel')({ defaultPrevented: true, deltaY: -1 });
  assert.equal(allocations, 0, 'wheel does not allocate a canvas');
  assert.equal(cellReads, 0, 'wheel does not scan terminal cells');
  assert.equal(draws.length, workBeforeWheel, 'wheel does not upload pixels');
  view.paint(frame(b), () => {});
  assert.equal(callbacks.size, 1);
  const rectangles = draws.filter((args) => args.length === 9);
  const translated = rectangles;
  assert.equal(translated.length, 2);
  assert.ok(translated.every((args) => args[2] >= 20 && args[2] + args[4] <= 140));
  assert.equal(translated[0][6], 20);
  assert.equal(translated[0][6] + translated[0][8], translated[1][6]);
  assert.equal(translated[1][6] + translated[1][8], 140);
  now = 24;
  // A new publication of the same rows must continue the existing animation.
  // It must not reset elapsed time or snap to the latest raw screen.
  const beforeRefresh = draws.length;
  view.paint(frame(b), () => {});
  assert.equal(callbacks.size, 1);
  assert.ok(
    draws.slice(beforeRefresh).some((args) => args.length === 9 && args[6] !== args[2]),
  );
  const [id, tick] = callbacks.entries().next().value;
  callbacks.delete(id);
  draws.length = 0;
  now = 40;
  tick();
  assert.ok(draws.length > 0);
  assert.ok(draws.every((args) => args.length === 9));
  assert.ok(
    draws.every(
      (args) =>
        args[1] === 0 && args[3] === 100 && args[2] >= 20 && args[2] + args[4] <= 140,
    ),
  );
  for (let i = 0; i < 20; i++) {
    now = 41 + i * 0.1;
    view.paint(frame(b), () => {});
  }
  assert.ok(allocations <= 3, 'status publications reuse at most three backing canvases');
  documentListeners.get('beforeinput')();
  assert.equal(callbacks.size, 0);
  assert.deepEqual(draws.at(-1).slice(1), [0, 20, 100, 120, 0, 20, 100, 120]);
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

test('file preview and conversation use independent column ranges', () => {
  const frame = (l, r) => {
    const text = [
      '        │ x ×',
      ...Array.from(l, (ch, i) => ch + '       │ ' + r[i] + '  '),
      'draft   │ esc',
    ];
    return {
      cols: 13,
      rows: text.map((line) =>
        Array.from(line, (text) => ({ text, width: 1, style: 0 })),
      ),
    };
  };
  const old = frame('abcdef', '123456');
  const right = frame('abcdef', '012345');
  const left = frame('bcdefg', '012345');
  assert.deepEqual(detectPane(frameKeys(old), frameKeys(right), 1), {
    top: 1,
    bottom: 7,
    rows: 1,
    first: 9,
    end: 13,
  });
  assert.deepEqual(detectPane(frameKeys(right), frameKeys(left), -1), {
    top: 1,
    bottom: 7,
    rows: -1,
    first: 0,
    end: 8,
  });
  assert.equal(detectPane(frameKeys(old), frameKeys(frame('xabcde', '012345')), 1), null);
  right.rows[3][8].text = ' ';
  assert.equal(frameKeys(right), null);
});

test('Command Center divider stays in physical columns after Chinese and emoji', () => {
  const blank = () => ({ text: ' ', width: 1, style: 0 });
  const cell = (text) => ({ text, width: 1, style: 0 });
  const frame = (values) => {
    const rows = values.map((value, index) => {
      const row = Array.from({ length: 60 }, blank);
      if (index === 0)
        Array.from('Command Center').forEach((text, i) => (row[i] = cell(text)));
      else {
        row[0] = { text: '中', width: 2, style: 0 };
        row[1] = { text: '', width: 0, style: 0 };
        row[2] = { text: '👩‍💻', width: 2, style: 0 };
        row[3] = { text: '', width: 0, style: 0 };
      }
      row[24] = cell('│');
      row[28] = cell(value);
      return row;
    });
    return { cols: 60, rows };
  };
  const first = frame(['title', 'a', 'b', 'c', 'd', 'e', 'f', 'footer']);
  const next = frame(['title', 'x', 'a', 'b', 'c', 'd', 'e', 'footer']);
  assert.equal(frameKeys(first).cut, 24);
  const decorated = structuredClone(first);
  Array.from('▸ Command Center').forEach((text, i) => (decorated.rows[0][i] = cell(text)));
  assert.equal(frameKeys(decorated).cut, 24);
  assert.equal(detectPane(frameKeys(decorated), frameKeys(next), 1), null);
  assert.deepEqual(detectPane(frameKeys(first), frameKeys(next), 1), {
    top: 1,
    bottom: 7,
    rows: 1,
    first: 25,
    end: 60,
  });
  const both = frame(['title', 'a', 'b', 'c', 'd', 'e', 'f', 'footer']);
  for (const row of both.rows) row[45] = cell('│');
  both.rows[0][49] = cell('×');
  assert.equal(frameKeys(both).panes.length, 3);
  const cache = new WeakMap();
  const cached = frameKeys(both, cache);
  const signatures = cache.get(both.rows[3]);
  assert.deepEqual(frameKeys(both, cache), cached);
  assert.equal(cache.get(both.rows[3]), signatures);
  const wider = structuredClone(both);
  for (const row of wider.rows) {
    row[45] = cell(' ');
    row[46] = cell('│');
  }
  assert.equal(frameKeys(wider).cut, '24,46');
  assert.equal(detectPane(cached, frameKeys(wider), 1), null);

  assert.deepEqual(detectPane(frameKeys(both), frameKeys(both), 1), null);
  const moved = structuredClone(both);
  ['x', 'a', 'b', 'c', 'd', 'e'].forEach((text, i) => {
    moved.rows[i + 1][28] = cell(text);
  });
  assert.deepEqual(detectPane(frameKeys(both), frameKeys(moved), 1), {
    top: 1,
    bottom: 7,
    rows: 1,
    first: 25,
    end: 45,
  });
  moved.rows[4][45] = cell(' ');
  assert.equal(frameKeys(moved), null);
});

test('short wheel transitions complete within their duration in either direction', () => {
  for (const duration of [44, 48, 64]) {
    assert.equal(remainingTravel(24, duration, duration), 0);
    assert.equal(remainingTravel(-24, duration, duration), 0);
    assert.equal(remainingTravel(24, duration / 2, duration), 6);
    assert.ok(remainingTravel(24, 8, duration) < 19);
  }
});

test('packed RGB integer publications match CSS colors from the initial snapshot', () => {
  const old = {
    cols: 1,
    rows: a.map((text) => [
      { text, width: 1, style: 0, foreground: '#89b4fa', background: '#111820' },
    ]),
  };
  const next = {
    cols: 1,
    rows: b.map((text) => [
      { text, width: 1, style: 0, foreground: 0x89b4fa, background: 0x111820 },
    ]),
  };
  assert.deepEqual(detectPane(frameKeys(old), frameKeys(next), 1), {
    top: 1,
    bottom: 7,
    rows: 1,
    first: 0,
    end: 1,
  });
});

test('compact row keys preserve cell boundaries, styles, links and mixed color encodings', () => {
  const key = (row) => frameKeys({ cols: row.length, rows: [row] }).left[0];
  const cell = { text: 'a', style: 0, foreground: '#00AABB', width: 1 };
  const tail = { ...cell, text: 'b' };
  const original = key([cell, tail]);
  assert.equal(key([cell, { ...tail, foreground: 0x00aabb }]), original);
  for (const attr of [
    { foreground: 0x00aabc }, { style: 1 }, { hyperlink_id: 3 },
    { width: 0 }, { underline: 1 }, { underline_color: 0x00aabb },
  ]) {
    assert.notEqual(key([cell, { ...tail, ...attr }]), original);
  }
  assert.notEqual(key([{ ...cell, text: 'ab' }, { ...tail, text: '' }]), original);
});

test('a changed file tab cancels motion even with an identical divider and overlapping source', () => {
  const keys = (file, lines) => frameKeys({
    cols: 14,
    rows: [`        │ ${file} × `, ...[...lines].map(c => `        │ ${c}   `)]
      .map(line => Array.from(line, text => ({ text, width: 1 }))),
  });
  const old = keys('a', 'abcdef');
  assert.ok(detectPane(old, keys('a', 'xabcde'), 1));
  assert.equal(detectPane(old, keys('b', 'xabcde'), 1), null);
});

test('a packed chat delta reuses both stationary panes only for the admitted base', async () => {
  const { markCellSpan } = await import('../web/channel-rows.js');
  const line = text => Array.from(text, text => ({ text, width: 1 }));
  const header = line('Command Center│chat│a ×');
  const base = line('Needs you     │abcd│src');
  const frame = row => ({ cols: header.length, rows: [header, row] });
  const cache = new WeakMap();
  const old = frame(base);
  frameKeys(old, cache);
  const reads = [];
  const changed = new Proxy(line('Needs you     │efgh│src'), {
    get(row, key) {
      if (/^\d+$/.test(String(key))) reads.push(Number(key));
      return Reflect.get(row, key);
    },
  });
  markCellSpan(changed, base, 15, 19);
  const current = frame(changed);
  const actual = frameKeys(current, cache, old);
  assert.deepEqual(reads, [14, 19, 15, 16, 17, 18]);
  assert.deepEqual(actual, frameKeys(current));
  const unrelated = frame(line('Other         │abcd│src'));
  const otherCache = new WeakMap();
  frameKeys(unrelated, otherCache);
  assert.deepEqual(frameKeys(current, otherCache, unrelated), actual);
});
