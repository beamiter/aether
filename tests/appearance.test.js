import test from 'node:test';
import assert from 'node:assert/strict';
import {installAppearance} from '../web/appearance.js';

function setup(invoke) {
  const elements = new Map();
  const styles = new Map();
  const document = {
    documentElement: {style: {setProperty: (key, value) => styles.set(key, value), removeProperty: key => styles.delete(key)}},
    createElement: () => ({}),
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, {
        handlers: {}, children: [],
        addEventListener(name, action) { this.handlers[name] = action; },
        append(child) { this.children.push(child); },
        replaceChildren() { this.children = []; },
        showModal() { this.open = true; }, close() { this.open = false; },
      });
      return elements.get(selector);
    },
  };
  installAppearance(document, invoke);
  return {document, styles, control: id => document.querySelector(`#appearance-${id}`)};
}
const defaultSettings = {selected: 'aether-default', themes: ['aether-default', 'dracula'], theme: null, diagnostics: []};
const theme = {ui: {window_bg: [1,2,3], text: [4,5,6], panel_bg: [7,8,9], border: [10,11,12], text_disabled: [13,14,15]}};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('appearance restores native selection, applies only successful changes and removes overrides for Aether Default', async () => {
  const calls = [];
  let fail = false;
  const h = setup(async (command, args) => {
    calls.push([command, args]);
    if (fail) throw Error('save failed');
    return command === 'read_appearance' ? defaultSettings : {...defaultSettings, selected: args.theme, theme: args.theme === 'dracula' ? theme : null};
  });
  await tick();
  assert.equal(h.control('theme').value, 'aether-default');
  assert.equal(h.styles.size, 0);
  assert.equal(h.control('theme').children[0].textContent, 'Aether Default');
  h.control('theme').value = 'dracula';
  await h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.styles.get('background-color'), 'rgb(1 2 3)');
  fail = true;
  h.control('theme').value = 'aether-default';
  await h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.control('theme').value, 'dracula');
  assert.match(h.control('status').textContent, /save failed/);
  assert.equal(h.styles.get('background-color'), 'rgb(1 2 3)');
  fail = false;
  h.control('theme').value = 'aether-default';
  await h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.styles.size, 0);
  assert.equal(h.control('apply').disabled, false);
  assert.equal(calls[1][0], 'set_appearance');
});
