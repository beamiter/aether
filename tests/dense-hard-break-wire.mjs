import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {acceptChannelFrame, SSH_DENSE_FRAME_VERSION} from '../web/frames-v4.js';
import {DenseChannelRow} from '../web/channel-rows.js';
import {installTerminalSelection} from '../web/terminal-selection.js';

const owner = {session: 'copy-wire', epoch: 1, frameVersion: SSH_DENSE_FRAME_VERSION};
const expected = new Map([
  ['el0', '410a49'],
  ['ech', '41204344454647480a49'],
  ['authored', '4120200a49'],
]);
const records = JSON.parse(readFileSync(0, 'utf8'));
assert.deepEqual(records.map(({case: name}) => name), ['el0', 'ech', 'authored', 'colored']);

function selectionHex(frame) {
  const handlers = new Map();
  let pointer = null;
  const canvas = {
    addEventListener(name, handler) { handlers.set(name, handler); },
    setPointerCapture(id) { pointer = id; },
    hasPointerCapture(id) { return pointer === id; },
    releasePointerCapture() { pointer = null; },
    getBoundingClientRect() { return {left: 0, top: 0, width: 80, height: 80}; },
    focus() {},
  };
  const selection = installTerminalSelection({
    canvas, overlay: {replaceChildren() {}},
    document: {createElement: () => ({style: {}})},
    onFrame() {}, onSelection() {},
  });
  const point = row => ({
    isPrimary: true, pointerType: 'mouse', pointerId: 1, button: 0,
    clientX: 5, clientY: row * 20 + 10, preventDefault() {},
  });
  selection.present(frame);
  handlers.get('pointerdown')(point(0));
  handlers.get('pointermove')(point(1));
  handlers.get('pointerup')(point(1));
  return Buffer.from(selection.snapshot().text, 'utf8').toString('hex');
}

for (const {case: name, full, delta} of records) {
  const fullWire = JSON.parse(full);
  const deltaWire = JSON.parse(delta);
  assert.equal(fullWire.stamp.version, SSH_DENSE_FRAME_VERSION);
  assert.equal(deltaWire.stamp.version, SSH_DENSE_FRAME_VERSION);
  assert.equal(fullWire.kind, 'snapshot');
  assert.equal(deltaWire.kind, 'delta');
  assert.deepEqual(deltaWire.rows, []);
  assert.deepEqual(deltaWire.hard_copy_ends, fullWire.hard_copy_ends);
  assert.deepEqual([deltaWire.stamp.cursor_row, deltaWire.stamp.cursor_col], [3, 2]);
  const first = acceptChannelFrame(null, full, owner);
  const next = acceptChannelFrame(first, delta, owner);
  assert.equal(first.cols, 8);
  assert.equal(first.rows.length, 4);
  const rowEncodings = fullWire.rows.map((wire, index) => {
    const decoded = first.rows[index];
    assert.equal(decoded.length, 8);
    if (typeof wire.cell_bytes === 'string') {
      assert.ok(decoded instanceof DenseChannelRow);
      return 'dense-base64';
    }
    assert.ok(Array.isArray(wire.styles) && Array.isArray(wire.runs));
    assert.ok(Array.isArray(decoded));
    return 'packed-runs';
  });
  assert.equal(next.rows, first.rows);
  const copyHex = selectionHex(first);
  assert.equal(selectionHex(next), copyHex);
  // Background-only erase is a policy witness, not the same contract as GTK.
  if (expected.has(name)) assert.equal(copyHex, expected.get(name), name);
  else assert.ok(copyHex === '410a49' || copyHex === '41202020202020200a49', name);
  console.log(JSON.stringify({case: name, version: fullWire.stamp.version,
    hard_copy_ends: fullWire.hard_copy_ends, copy_hex: copyHex, cursor_delta: [3, 2], row_encodings: rowEncodings}));
}
