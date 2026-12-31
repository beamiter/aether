import assert from 'node:assert/strict';
import test from 'node:test';
import {installFileDialogControls, entryNameIssue} from '../web/file-entry-dialog.js';
import {createHeldKeys} from '../web/shortcut-settings.js';

test('rename checks the bridge byte limit without stripping spaces or normalizing the name', () => {
  for (const value of ['a', ' file .txt ', ' ', '..x', '文'.repeat(85), '🪴'.repeat(63)+'abc'])
    assert.equal(entryNameIssue(value), '');
  for (const value of ['', '.', '..', 'a/b', '/name', 'line\nfeed', 'a\u0085b', 'a\x7fb', 'a\x00b'])
    assert.ok(entryNameIssue(value));
  assert.match(entryNameIssue('文'.repeat(85)+'x'), /255 UTF-8 bytes/);
  assert.match(entryNameIssue('🪴'.repeat(64)), /255 UTF-8 bytes/);
});

for (const kind of ['rename', 'delete']) test(kind+' takes one activation per press and keeps Tab in the review', () => {
  let active;
  const nodes = new Map(), held = createHeldKeys();
  const el = id => {
    if (!nodes.has(id)) nodes.set(id, {
      addEventListener(type, action) { this[type] = action; },
      focus() { active = this; },
    });
    return nodes.get(id);
  };
  installFileDialogControls(el, kind, held);
  const opener = el(kind), dialog = el(kind+'-dialog'), last = el(kind+'-cancel');
  const first = el(kind==='delete' ? 'delete-description' : 'rename-name');
  const key = (key, target, options={}) => ({
    key, code:key, target, ...options, preventDefault() { this.defaultPrevented = true; },
  });
  const opening = key('Enter', opener);
  opener.keydown(opening);
  assert.ok(!opening.defaultPrevented);
  dialog.open = true;
  assert.ok(held.blocks(key('Enter', first, {repeat:true})));
  held.release(opening);
  assert.ok(!held.blocks(key('Enter', first)));
  const restarted = key('Enter', first, {isComposing:true,shiftKey:true});
  dialog.keydown(restarted);
  assert.ok(!restarted.defaultPrevented);
  held.release({key:'Shift',code:'ShiftLeft'});
  assert.ok(held.blocks(key('Enter', first)));
  held.release(restarted);
  const space = key(' ', first);
  dialog.keydown(space);
  assert.ok(!held.blocks(key(' ', first, {repeat:true})));
  const tab = key('Tab', last);
  dialog.keydown(tab);
  assert.ok(tab.defaultPrevented);
  assert.equal(active, first);
  dialog.keydown(key('ISO_Left_Tab', first));
  assert.equal(active, last);
  const escape = key('Escape', last);
  dialog.keydown(escape);
  assert.ok(!escape.defaultPrevented);
  assert.ok(held.blocks(key('Escape', opener, {repeat:true})));
});
