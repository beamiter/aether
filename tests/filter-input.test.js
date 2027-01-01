import assert from 'node:assert/strict';
import test from 'node:test';
import {bindEditorInput, bindFilterInput} from '../web/filter-input.js';

test('an early final candidate cannot authorize a different preedit on blur', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const field = Object.assign(new EventTarget(), {value:'ab雪', selectionStart:1, selectionEnd:2});
  const send = (type, args = {}) => field.dispatchEvent(Object.assign(new Event(type), args));
  const edits = [];
  const input = bindEditorInput(field, () => edits.push(field.value), () => {}, () => {});
  send('compositionstart');
  field.value = 'ax雪';
  send('input', {data:'x', isComposing:true});
  send('compositionend', {data:'雪'});
  field.value = 'axue雪';
  send('input', {data:'xue', isComposing:true});
  send('blur');
  t.mock.timers.tick(200);
  assert.deepEqual(edits, []);
  assert.equal(input.composing, true);
  field.value = 'a雪雪';
  send('input', {data:'雪', inputType:'insertFromComposition'});
  assert.deepEqual(edits, ['a雪雪']);
  assert.equal(input.composing, false);
});

test('Escape cancels preedit without clearing a search before GTK delivers the final input', () => {
  const field = Object.assign(new EventTarget(), {type:'search', value:'type:local'});
  const updates = [];
  const input = bindFilterInput(field, () => updates.push(field.value));
  const send = (name, data = {}) =>
    field.dispatchEvent(Object.assign(new Event(name, {cancelable:true}), data));
  const escape = () => send('keydown', {key:'Escape'});

  assert.equal(escape(), true);
  send('compositionstart');
  assert.equal(escape(), false);
  send('compositionend', {data:''});
  assert.equal(send('keydown', {key:'ArrowLeft'}), true);
  assert.equal(escape(), false);
  send('input');
  assert.deepEqual(updates, []);
  send('keyup', {key:'Escape'});
  assert.deepEqual(updates, ['type:local']);
  assert.equal(input.composing, false);
  assert.equal(escape(), true);
});
