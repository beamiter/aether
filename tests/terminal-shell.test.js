import assert from 'node:assert/strict';
import test from 'node:test';
import {installTerminalShell} from '../web/terminal-shell.js';

function palette(actions, scopes = {}) {
  let composing = false;
  const doc = {activeElement: null};
  function element(tag) {
    const handlers = new Map();
    const attrs = new Map();
    return {
      tag, children: [], open: false,
      addEventListener(key, handler) { handlers.set(key, handler); },
      send(key, event = {}) {
        event.preventDefault ??= () => { event.defaultPrevented = true; };
        handlers.get(key)?.(event);
        return event;
      },
      setAttribute(key, value) { attrs.set(key, value); },
      getAttribute(key) { return attrs.get(key) ?? null; },
      removeAttribute(key) { attrs.delete(key); },
      append(child) { this.children.push(child); },
      replaceChildren(...children) { this.children = children; },
      querySelectorAll() { return this.children.map(child => child.children[0]); },
      click() { this.send('click'); },
      focus() { doc.activeElement = this; },
      showModal() { this.open = true; },
      close() { this.open = false; },
    };
  }
  const nodes = new Map();
  Object.assign(doc, element('document'), {
    createElement: element,
    querySelector(id) {
      if (!nodes.has(id)) nodes.set(id, element(id));
      return nodes.get(id);
    },
  });
  const shell = installTerminalShell(doc, {actions, isComposing: () => composing,
    keyboardScope: () => true, ...scopes});
  const dialog = doc.querySelector('#command-palette');
  const query = doc.querySelector('#command-palette-query');
  const results = doc.querySelector('#command-palette-results');
  const close = doc.querySelector('#command-palette-close');
  doc.querySelector('#command-palette-open').click();
  return {
    dialog, query, close, shell, setComposing(value) { composing = value; },
    press(key, flags = {}) { return doc.send('keydown', {key, target: query, ...flags}); },
    release(key, flags = {}) { return doc.send('keyup', {key, target: query, ...flags}); },
    search(value) { query.value = value; query.send('input'); },
    get buttons() { return results.querySelectorAll(); },
    get focused() { return doc.activeElement; },
    enter(target = query) { return dialog.send('keydown', {key: 'Enter', target}); },
  };
}

test('palette explains unavailable actions without triggering them', () => {
  const calls = [];
  let writable = false;
  const ui = palette([
    {label: 'Workflows', enabled: () => writable, unavailableReason: () => 'Needs writable jsh',
      run: () => calls.push('workflow')},
    {label: 'Terminal', run: () => calls.push('terminal')},
  ]);
  const [blocked, active] = ui.buttons;
  assert.equal(blocked.getAttribute('aria-disabled'), 'true');
  assert.equal(blocked.children[0].children[0].textContent, 'Needs writable jsh');
  assert.equal(active.getAttribute('aria-disabled'), null);

  ui.search('workflow');
  assert.equal(ui.buttons.length, 1);
  assert.equal(ui.enter().defaultPrevented, true);
  assert.equal(ui.dialog.open, true);
  writable = true;
  ui.buttons[0].click(); // A row shown as disabled stays inert until rendered again.
  assert.deepEqual(calls, []);
  ui.search('workflow');
  ui.enter();
  assert.deepEqual(calls, ['workflow']);
  assert.equal(ui.dialog.open, false);
});

test('overrides rebind and unbind actions, update help and respect IME ownership', () => {
  let called = 0;
  const ui = palette([{id: 'session:new', label: 'New shell', run: () => { called++; },
    shortcuts: [['ctrl+shift+t', 'Ctrl+Shift+T']]}]);
  assert.equal(ui.press('p', {ctrlKey: true, shiftKey: true}).defaultPrevented, true);
  assert.equal(ui.dialog.open, false);
  assert.equal(ui.press('T', {ctrlKey: true, shiftKey: true}).defaultPrevented, true);
  assert.equal(called, 1);

  assert.deepEqual(ui.shell.setShortcuts([
    {key: 'ctrl+shift+t', display: 'Ctrl+Shift+T', action: null},
    {key: 'alt+left', display: 'Alt+Left', action: 'session:new'},
    {key: 'f8', display: 'F8', action: 'ui:command_palette'},
    {key: 'ctrl+v', display: 'Ctrl+V', action: 'session:new'},
    {key: 'f9', display: 'F9', action: 'removed:action'},
  ]), ['Ctrl+V belongs to the terminal clipboard.', 'F9 has an unknown action. Use an action listed below.']);
  assert.equal(ui.press('T', {ctrlKey: true, shiftKey: true}).defaultPrevented, undefined);
  assert.equal(ui.press('ArrowLeft', {altKey: true, isComposing: true}).defaultPrevented, undefined);
  assert.equal(ui.press('ArrowLeft', {altKey: true, repeat: true}).defaultPrevented, true);
  assert.equal(called, 1);
  assert.equal(ui.press('ArrowLeft', {altKey: true}).defaultPrevented, true);
  assert.equal(called, 2);
  ui.press('F8');
  assert.equal(ui.dialog.open, true);
  assert.equal(ui.buttons[0].children.at(-1).textContent, 'Alt+Left');
  ui.press('F8');
  assert.equal(ui.dialog.open, false);
});

test('an open palette matches current shortcuts when overrides move between actions', () => {
  const calls = [];
  const ui = palette([
    {id: 'ui:shortcuts', label: 'Keyboard shortcuts', run: () => calls.push('shortcuts')},
    {id: 'session:new', label: 'New shell', run: () => calls.push('shell')},
  ]);
  ui.search('F8');
  assert.equal(ui.buttons.length, 0);

  ui.shell.setShortcuts([{key: 'f8', display: 'F8', action: 'ui:shortcuts'}]);
  assert.equal(ui.buttons.length, 1);
  assert.equal(ui.buttons[0].children[0].textContent, 'Keyboard shortcuts');
  ui.buttons[0].focus();

  ui.shell.setShortcuts([{key: 'f8', display: 'F8', action: 'session:new'}]);
  assert.equal(ui.buttons.length, 1);
  assert.equal(ui.buttons[0].children[0].textContent, 'New shell');
  assert.equal(ui.query.value, 'F8');
  assert.equal(ui.focused, ui.query);
  ui.enter();
  assert.deepEqual(calls, ['shell']);
});

test('shortcut reload keeps a focused action while it still matches the query', () => {
  const ui = palette([
    {id: 'ui:shortcuts', label: 'Keyboard shortcuts', run() {}},
    {id: 'session:new', label: 'F8 notes', run() {}},
  ]);
  ui.search('F8');
  const [notes] = ui.buttons;
  notes.focus();

  ui.shell.setShortcuts([{key: 'f9', display: 'F9', action: 'session:new'}]);
  assert.equal(ui.buttons[0], notes);
  assert.equal(ui.focused, notes);
  assert.equal(notes.children.at(-1).textContent, 'F9');

  ui.shell.setShortcuts([{key: 'f8', display: 'F8', action: 'ui:shortcuts'}]);
  assert.equal(ui.buttons.length, 2);
  assert.equal(ui.focused, ui.buttons[1]);
  assert.equal(ui.focused.children[0].textContent, 'F8 notes');
});

test('query Enter picks the first available action, focused disabled Enter does nothing', () => {
  let called = 0;
  const ui = palette([
    {label: 'Unavailable', enabled: () => false, run: () => assert.fail('ran unavailable action')},
    {label: 'Available', run: () => { called++; }},
  ]);
  ui.buttons[0].focus();
  ui.enter(ui.buttons[0]);
  assert.equal(called, 0);
  assert.equal(ui.dialog.open, true);
  ui.setComposing(true);
  assert.equal(ui.enter().defaultPrevented, undefined);
  assert.equal(called, 0);
  ui.setComposing(false);
  ui.enter();
  assert.equal(called, 1);
});

test('the highlighted default follows availability without replacing results or moving focus', () => {
  let firstAvailable = false, secondAvailable = true;
  const calls = [];
  const ui = palette([
    {label: 'First', enabled: () => firstAvailable, run: () => calls.push('first')},
    {label: 'Second', enabled: () => secondAvailable, run: () => calls.push('second')},
  ]);
  const [first, second] = ui.buttons;
  const highlighted = () => ui.buttons.filter(button => button.getAttribute('data-default-action') !== null);
  assert.deepEqual(highlighted(), [second]);

  first.focus();
  secondAvailable = false;
  ui.shell.refreshAvailability();
  assert.deepEqual(highlighted(), []);
  assert.equal(ui.focused, first);
  ui.query.focus();
  ui.enter();
  assert.deepEqual(calls, []);

  firstAvailable = secondAvailable = true;
  ui.shell.refreshAvailability();
  assert.equal(ui.buttons[0], first);
  assert.equal(ui.buttons[1], second);
  assert.deepEqual(highlighted(), [first]);
  ui.enter();
  assert.deepEqual(calls, ['first']);
});

test('palette Close dismisses without running results and consumes held Enter', () => {
  const ui = palette([{label: 'New shell', run: () => assert.fail('Close ran a result')}]);
  ui.close.focus();
  assert.equal(ui.enter(ui.close).defaultPrevented, true);
  assert.equal(ui.dialog.open, false);
  assert.equal(ui.press('Enter', {repeat: true}).defaultPrevented, true);
  ui.release('Enter');
  assert.equal(ui.press('Enter', {repeat: true}).defaultPrevented, undefined);

  ui.press('P', {ctrlKey: true, shiftKey: true});
  ui.search('no matching result');
  assert.equal(ui.buttons.length, 0);
  ui.close.click();
  assert.equal(ui.dialog.open, false);
});

test('block search shortcut leaves unsupported terminals alone and consumes repeats after modifier release', () => {
  let calls = 0, supported = false, prompt = true;
  const chord = {code:'KeyG',ctrlKey:true,shiftKey:true};
  const ui = palette([{id:'block:search',label:'Find in completed commands',run:()=>{ calls++; },
    enabled:()=>supported,shortcutEnabled:()=>prompt,captureRepeats:true,shortcuts:[['ctrl+shift+g','Ctrl+Shift+G']]}]);
  ui.dialog.close();
  assert.equal(ui.press('G',chord).defaultPrevented,undefined);
  supported = true; prompt = false;
  assert.equal(ui.press('G',chord).defaultPrevented,undefined);
  prompt = true;
  assert.equal(ui.press('G',chord).defaultPrevented,true);
  assert.equal(ui.press('g',{code:'KeyG',repeat:true}).defaultPrevented,true);
  assert.equal(calls,1);
  ui.release('g',{code:'KeyG'});
  assert.equal(ui.press('g',{code:'KeyG',repeat:true}).defaultPrevented,undefined);
  assert.equal(ui.press('G',chord).defaultPrevented,true);
  assert.equal(calls,2);
});
