import test from 'node:test';
import assert from 'node:assert/strict';
import {installAppearance} from '../web/appearance.js';

function setup(invoke,applyFont) {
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
  installAppearance(document, invoke, applyFont);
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

test('terminal preferences apply only after native persistence and an invalid edit stays available',async()=>{
  const saved={font_family:'monospace',font_size:18,local_shell:null,scrollback_rows:1024};
  const applied=[],calls=[];
  const h=setup(async(command,args)=>{
    if(command==='read_appearance')return {...defaultSettings,preferences:saved};
    calls.push([command,args]);
    if(args.preferences.local_shell==='sh')throw Error('Use an absolute path');
    return {...defaultSettings,preferences:args.preferences};
  },value=>applied.push(value));
  const el=id=>h.document.querySelector(`#terminal-${id}`);
  await tick();
  assert.equal(el('font-size').value,'18');
  el('font-family').value='DejaVu Sans Mono';
  el('font-size').value='25';
  el('local-shell').value='sh';
  el('scrollback').value='0';
  const submit=()=>el('preferences-form').handlers.submit({preventDefault(){}});
  await submit();
  assert.deepEqual(applied,[saved]);
  assert.equal(el('local-shell').value,'sh');
  assert.match(h.control('status').textContent,/absolute path/);
  el('local-shell').value='/bin/sh';
  await submit();
  assert.equal(calls[1][0],'set_terminal_preferences');
  assert.deepEqual(applied.at(-1),{font_family:'DejaVu Sans Mono',font_size:25,local_shell:'/bin/sh',scrollback_rows:0});
});
