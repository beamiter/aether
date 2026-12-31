import assert from 'node:assert/strict';
import test from 'node:test';
import {bindFilterInput} from '../web/filter-input.js';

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
