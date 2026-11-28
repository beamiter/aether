import test from 'node:test';
import assert from 'node:assert/strict';
import {installToolPanelFocus} from '../web/tool-panel-focus.js';

function fixture(initialOwner = {}) {
  let owner = initialOwner, ready = true, restored = 0;
  const panels = [0, 1].map(() => Object.assign(new EventTarget(), {
    open: false, summary: new EventTarget(), querySelector() { return this.summary; },
  }));
  const focus = installToolPanelFocus({
    panels, getOwner: () => owner, canRestore: () => ready, restore: () => restored++,
  });
  const open = (panel, manual = false) => {
    if (manual) panel.summary.dispatchEvent(new Event('click'));
    else focus.remember(panel);
    panel.open = true;
  };
  return {panels, focus, open, changeOwner: value => owner = value,
    block: () => ready = false, count: () => restored};
}

test('explicit tool exit returns focus only to its opening attachment', () => {
  const {panels: [a, b], focus, open, changeOwner, count} = fixture();
  open(a);
  changeOwner({});
  open(b, true);
  focus.close(a);
  assert.equal(a.open, false);
  assert.equal(count(), 0);
  focus.close(b);
  assert.equal(count(), 1);
});

test('re-revealing an already open tool never retargets its original writer', () => {
  const {panels: [panel], focus, open, changeOwner, count} = fixture();
  open(panel);
  changeOwner({});
  open(panel);
  focus.close(panel);
  assert.equal(count(), 0);
});

test('recovery blocks focus, and opening from the empty screen can return there', () => {
  const first = fixture();
  first.open(first.panels[0]);
  first.block();
  first.focus.close(first.panels[0]);
  assert.equal(first.count(), 0);
  const second = fixture(null);
  second.open(second.panels[0], true);
  second.focus.close(second.panels[0]);
  assert.equal(second.count(), 1);
});

test('native disclosure close retires its previous terminal origin', () => {
  const {panels: [panel], focus, open, count} = fixture();
  open(panel, true);
  panel.open = false;
  panel.dispatchEvent(new Event('toggle'));
  panel.open = true;
  focus.close(panel);
  assert.equal(count(), 0);
});
