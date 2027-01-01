import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {installTerminalShell, paletteMatches} from '../web/terminal-shell.js';
import {installShortcutSettings} from '../web/shortcut-settings.js';
import {WALLPAPER_SCENES,wallpaperQuery} from '../web/wallpaper-scenes.js';

function palette(actions, scopes = {}) {
  let composing = false;
  const doc = {activeElement: null};
  function element(tag) {
    const handlers = new Map();
    const attrs = new Map();
    return {
      tag, children: [], open: false, dataset: {},
      addEventListener(key, handler) { handlers.set(key, handler); },
      send(key, event = {}) {
        event.preventDefault ??= () => { event.defaultPrevented = true; };
        handlers.get(key)?.(event);
        return event;
      },
      setAttribute(key, value) { attrs.set(key, value); },
      getAttribute(key) { return attrs.get(key) ?? null; },
      removeAttribute(key) { attrs.delete(key); },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      querySelectorAll() { return this.children.map(child => child.children[0]); },
      click() { this.send('click'); },
      focus() {
        if (doc.activeElement === this) return;
        doc.activeElement?.send('focusout');
        doc.activeElement = this;
        this.send('focus');
      },
      setSelectionRange(start, end) { this.selection = this.value.slice(start, end); },
      showModal() { this.open = true; },
      close() { this.open = false; },
    };
  }
  const nodes = new Map();
  Object.assign(doc, element('document'), {
    defaultView: element('window'),
    createElement: element,
    querySelector(id) {
      if (!nodes.has(id)) nodes.set(id, element(id));
      return nodes.get(id);
    },
  });
  doc.defaultView.ResizeObserver = class {
    constructor(callback) { this.callback = callback; }
    observe(node) { node.resize = this.callback; }
  };
  const selectors = ['>', ...Object.keys(scopes.sources ?? {})].map(scope => {
    const button = element('button');
    button.dataset.scope = scope;
    return button;
  });
  doc.querySelector('#command-palette').querySelectorAll = () => selectors;
  const shell = installTerminalShell(doc, {actions, isComposing: () => composing,
    keyboardScope: () => true, ...scopes});
  const dialog = doc.querySelector('#command-palette');
  const query = doc.querySelector('#command-palette-query');
  const results = doc.querySelector('#command-palette-results');
  const close = doc.querySelector('#command-palette-close');
  doc.querySelector('#command-palette-open').click();
  return {
    doc, dialog, query, close, shell, selectors, setComposing(value) { composing = value; },
    press(key, flags = {}) { return doc.send('keydown', {key, target: query, ...flags}); },
    release(key, flags = {}) { return doc.send('keyup', {key, target: query, ...flags}); },
    blur() { doc.defaultView.send('blur'); },
    search(value) { query.value = value; query.send('input'); },
    privacyChanged() { doc.send('aether-tab-privacy-changed'); },
    get buttons() { return results.querySelectorAll(); },
    get focused() { return doc.activeElement; },
    enter(target = query) { return dialog.send('keydown', {key: 'Enter', target}); },
  };
}

test('Escape dismisses a populated palette after composition has finished', () => {
  const ui = palette([]);
  ui.search('split');
  ui.dialog.send('keydown', {key:'Escape',target:ui.query,isComposing:true});
  assert.equal(ui.dialog.open, true);
  const key = ui.dialog.send('keydown', {key:'Escape',target:ui.query});
  assert.equal(key.defaultPrevented, true);
  assert.equal(ui.dialog.open, false);
});

test('immediate reopen never targets a hidden palette control or blurs a restored terminal', () => {
  const body = {send() {}}, terminal = {blur:() => assert.fail('lost terminal focus')};
  const ui = palette([], {paletteScope:target => target === body});
  ui.dialog.contains = node => node === ui.query;
  ui.query.blur = () => { ui.doc.activeElement = body; };
  ui.dialog.send('keydown', {key:'Escape', target:ui.query});
  assert.equal(ui.focused, body);
  ui.press('p', {ctrlKey:true, shiftKey:true, target:ui.focused});
  assert.equal(ui.dialog.open, true);
  ui.dialog.close = () => { ui.dialog.open = false; ui.doc.activeElement = terminal; };
  ui.close.click();
  assert.equal(ui.focused, terminal);
});

test('palette waits out WebKit preedit and never runs a preview or the previous scoped action', () => {
  const previews = [], calls = [];
  const ui = palette([], {sources:{'?':term => {
    previews.push(term);
    return [{label:'Find ' + term, run:() => calls.push(term)}];
  }}});
  ui.search('? before');
  const stale = ui.buttons[0];
  ui.query.send('compositionstart');
  ui.query.value = '? zhong';
  ui.query.send('input', {isComposing:true});
  ui.shell.setShortcuts([]);
  ui.shell.refreshAvailability();
  ui.query.send('compositionend', {data:''});
  ui.enter();
  stale.click();
  ui.query.value = '? 中文';
  ui.query.send('input');
  ui.enter();
  assert.deepEqual(calls, []);
  assert.deepEqual(previews, ['before']);
  ui.query.send('keyup', {key:'Enter'});
  assert.deepEqual(previews, ['before','中文']);
  stale.click();
  ui.enter();
  assert.deepEqual(calls, ['中文']);
});

test('palette consumes the held IME Enter after GTK clears repeat on Shift release', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let opened = 0;
  const ui = palette([{id:'session:new',label:'New shell',run:() => opened++}]);
  ui.query.send('compositionstart');
  ui.query.value = 'xin';
  ui.query.send('input', {isComposing:true});
  const commit = ui.press('Enter', {code:'Enter',shiftKey:true,isComposing:true,keyCode:229});
  ui.query.send('keydown', commit);
  ui.dialog.send('keydown', commit);
  assert.equal(commit.defaultPrevented, undefined);
  ui.release('Shift', {code:'ShiftLeft'});
  ui.query.send('compositionend', {data:''});
  ui.search('新建标签');
  t.mock.timers.tick(200);

  // The GTK fallback finished filtering, but the physical key is still down.
  const held = ui.press('Enter', {code:'Enter',repeat:false});
  assert.equal(held.defaultPrevented, true);
  ui.dialog.send('keydown', held);
  assert.equal(ui.dialog.open, true);
  assert.equal(opened, 0);
  ui.release('Enter', {code:'Enter'});
  const fresh = ui.press('Enter', {code:'Enter'});
  assert.equal(fresh.defaultPrevented, undefined);
  ui.dialog.send('keydown', fresh);
  assert.equal(opened, 1);
  assert.equal(ui.dialog.open, false);
});

test('a palette privacy change removes old titles during composition and a close retires its fallback', async () => {
  let title = 'Old title';
  const ui = palette([], {sources:{'#':() => [{label:title, run:() => assert.fail('stale title')}]}});
  ui.search('#');
  const stale = ui.buttons[0];
  ui.query.value = '# Old';
  ui.query.send('input', {isComposing:true});
  title = 'Private tab';
  ui.privacyChanged();
  assert.equal(ui.buttons.length, 0);
  ui.query.value = '#';
  ui.query.send('blur');
  await new Promise(resolve => setTimeout(resolve, 215));
  assert.equal(ui.buttons[0].children[0].textContent, title);
  stale.click();
  ui.query.send('compositionstart');
  ui.query.send('compositionend', {data:''});
  ui.dialog.close();
  ui.doc.querySelector('#command-palette-open').click();
  ui.dialog.send('close');
  ui.search('#');
  const fresh = ui.buttons[0];
  await new Promise(resolve => setTimeout(resolve, 215));
  assert.ok(fresh);
  assert.equal(ui.buttons[0], fresh);
  ui.dialog.close();
  ui.dialog.send('close');
  ui.query.send('input');
  assert.equal(ui.buttons.length, 0);
});

test('palette rejects mismatched field text and respects a fresh edit before activation', () => {
  const calls = [];
  const ui = palette(['New tab','Split pane'].map(label => ({label,run:() => calls.push(label)})));
  ui.search('new');
  ui.query.value = 'split';
  ui.buttons[0].click();
  ui.enter();
  assert.deepEqual(calls, []);
  ui.query.send('input');
  ui.enter();
  assert.deepEqual(calls, ['Split pane']);
});

test('unhandled Ctrl+Space keeps buttons and consent controls inert through modifier release', () => {
  const ui = palette([]);
  ui.close.click();
  for (const tag of ['button','input[type=checkbox]','input[type=radio]']) {
    const target = {matches:selector => selector.split(/,\s*/).includes(tag)};
    for (const shiftKey of [false,true]) {
      const event = ui.press(' ', {code:'Space', target, ctrlKey:true, shiftKey});
      assert.equal(event.defaultPrevented, undefined);
      ui.doc.defaultView.send('keydown', event);
      assert.ok(event.defaultPrevented);
      ui.release('Control', {code:'ControlLeft'});
      for (const repeat of [false,true]) {
        assert.ok(ui.press(' ', {code:'Space', target, repeat}).defaultPrevented);
      }
      ui.release(' ', {code:'Space'});
      const fresh = ui.press(' ', {code:'Space', target, shiftKey});
      ui.doc.defaultView.send('keydown', fresh);
      assert.equal(fresh.defaultPrevented, undefined);
    }
  }
});

test('the button fallback leaves terminal input, shortcuts, recording and IME keys alone', () => {
  let opened = 0;
  const ui = palette([{label:'Quick Select',shortcuts:[['ctrl+shift+space','Ctrl+Shift+Space']],
    run:() => opened++}]);
  ui.close.click();
  const target = {matches:() => true};
  const press = flags => {
    const event = ui.press(' ', {target, code:'Space', ctrlKey:true, ...flags});
    ui.doc.defaultView.send('keydown', event);
    ui.release(' ', {code:'Space'});
    return event;
  };
  for (const flags of [{target:{id:'ime-input'}}, {target:{matches:() => false}},
    {altKey:true}, {metaKey:true}, {isComposing:true}, {keyCode:229},
    {getModifierState:key => key === 'AltGraph'}]) {
    assert.equal(press(flags).defaultPrevented, undefined);
  }
  assert.ok(press({shiftKey:true}).defaultPrevented);
  assert.equal(opened, 1);
  const recorded = ui.press(' ', {target, code:'Space', ctrlKey:true});
  recorded.preventDefault();
  ui.doc.defaultView.send('keydown', recorded);
  ui.release('Control', {code:'ControlLeft'});
  assert.equal(ui.press(' ', {target, code:'Space'}).defaultPrevented, undefined);
});

test('Ctrl+Space cannot click a palette button or repeat into the query after Control comes up', () => {
  const ui = palette([{label:'New tab'}]);
  for (const target of [ui.buttons[0], ui.selectors[0], ui.close, ui.query]) {
    target.focus();
    const press = flags => ui.dialog.send('keydown', {key:' ', code:'Space', target, ...flags});
    assert.equal(!!press({ctrlKey:true}).defaultPrevented, target !== ui.query);
    ui.release('Control', {code:'ControlLeft'});
    assert.ok(ui.press(' ', {target, code:'Space', repeat:false}).defaultPrevented);
    ui.release(' ', {code:'Space'});
    assert.equal(press({}).defaultPrevented, undefined);
  }
  assert.ok(ui.dialog.open);
});

test('palette navigation can repeat across rows, but releasing Control never edits the query', () => {
  const ui = palette([{label:'Tab A'}, {label:'Tab B'}]);
  const press = (key, flags) => {
    const event = ui.press(key, {target:ui.focused, ...flags});
    if (!event.defaultPrevented) ui.dialog.send('keydown', event);
    return event;
  };
  for (const key of ['n','p','f']) {
    const code = 'Key' + key.toUpperCase();
    ui.search(key === 'n' ? 'Tab' : 'No results');
    ui.query.focus();
    press(key, {code, ctrlKey:true});
    press(key, {code, ctrlKey:true, repeat:true});
    if (key === 'n') assert.equal(ui.focused, ui.buttons[1]);
    ui.release('Control', {code:'ControlLeft'});
    assert.ok(press(key, {code, repeat:false}).defaultPrevented);
    assert.ok(press(key, {code, repeat:true}).defaultPrevented);
    ui.release(key, {code});
    assert.equal(press(key, {code}).defaultPrevented, undefined);
  }
});

test('held navigation and editing repeat in the palette without following Escape to the PTY', () => {
  for (const key of ['ArrowDown','PageUp','Tab','Backspace',' ']) {
    const ui = palette([{label:'Tab A'}, {label:'Tab B'}]);
    const code = key === ' ' ? 'Space' : key;
    const terminal = {id:'ime-input'};
    ui.dialog.contains = target => target === ui.query || ui.buttons.includes(target);
    ui.dialog.close = () => { ui.dialog.open = false; ui.doc.activeElement = terminal; };
    const press = repeat => {
      const event = ui.press(key, {code, target:ui.focused, repeat, currentTarget:ui.dialog});
      assert.equal(event.defaultPrevented, undefined);
      return ui.dialog.send('keydown', event);
    };
    press(false);
    press(true);
    if (key === 'ArrowDown') assert.equal(ui.focused, ui.buttons[1]);
    ui.dialog.send('keydown', {key:'Escape', code:'Escape', target:ui.focused});
    ui.release('Escape', {code:'Escape'});
    assert.equal(ui.dialog.open, false);
    assert.ok(ui.press(key, {code, repeat:true, target:terminal}).defaultPrevented);
    ui.release(key, {code, target:terminal});
    assert.equal(ui.press(key, {code, target:terminal}).defaultPrevented, undefined);
  }
});

test('refreshing tab results keeps the exact focused owner through reordering and privacy updates', () => {
  const tabs = [{id:'a',target:{}}, {id:'b',target:{}}], calls = [];
  const ui = palette([], {sources:{'#':() => tabs.map(tab => ({
    paletteTab:{...tab}, label:'部署', run:() => calls.push(tab.id),
  }))}});
  ui.search('＃ 部署');
  const old = ui.buttons[1];
  old.focus();
  tabs.reverse();
  ui.dialog.send('keydown', {key:'F5', target:old});
  assert.equal(ui.focused, ui.buttons[0]);
  ui.privacyChanged();
  ui.shell.setShortcuts([]);
  assert.equal(ui.focused, ui.buttons[0]);
  old.click();
  assert.deepEqual(calls, []);
  ui.enter(ui.focused);
  assert.deepEqual(calls, ['b']);
});

test('a lost tab cannot redirect Enter to a same-title replacement before an explicit new choice', () => {
  for (const changed of [{id:'c'}, {target:{}}]) {
    const tabs = [{id:'a',target:{}}, {id:'b',target:{}}], calls = [];
    const ui = palette([], {sources:{'#':() => tabs.map(tab => ({
      paletteTab:{...tab}, label:'Build', run:() => calls.push(tab.id),
    }))}});
    ui.search('# Build');
    ui.buttons[1].focus();
    Object.assign(tabs[1], changed);
    ui.privacyChanged();
    assert.equal(ui.focused, ui.query);
    ui.shell.refreshAvailability();
    ui.shell.setShortcuts([]);
    ui.enter();
    assert.deepEqual(calls, []);
    ui.query.send('compositionstart');
    ui.query.value = '# Buildzhong';
    ui.query.send('input', {isComposing:true});
    ui.privacyChanged();
    ui.query.value = '# Build';
    ui.query.send('compositionend', {data:''});
    ui.query.send('keyup', {key:'Escape'});
    ui.enter();
    assert.deepEqual(calls, []);
    assert.ok(ui.buttons.every(button => button.getAttribute('data-default-action') === null));
    assert.match(ui.doc.querySelector('#command-palette-count').textContent, /choose again/i);
    ui.dialog.send('keydown', {key:'ArrowDown', target:ui.query});
    ui.enter(ui.focused);
    assert.deepEqual(calls, ['a']);
  }
});

test('resizing follows the query’s default until the reader manually scrolls away', () => {
  const ui = palette([{label:'First',enabled:()=>false}, {label:'Last'}]);
  const list = ui.doc.querySelector('#command-palette-results');
  const last = ui.buttons[1], seen = [];
  list.clientWidth = 480;
  list.getBoundingClientRect = () => ({top:0,bottom:240});
  last.getBoundingClientRect = () => ({top:300,bottom:350});
  last.scrollIntoView = ({block}) => seen.push(block);
  list.resize();
  assert.deepEqual(seen,['nearest']);
  list.send('scroll');
  list.clientWidth = 310;
  list.resize();
  assert.deepEqual(seen,['nearest']);
  assert.equal(ui.focused, ui.query);
});

test('a short palette reveals the active scope on input, resize and reopen', () => {
  const ui = palette([], {sources:{'/':() => []}});
  const seen = [];
  for (const selector of ui.selectors) {
    selector.parentElement = {scrollWidth:600, clientWidth:240};
    selector.scrollIntoView = ({block,inline}) => seen.push([selector.dataset.scope,block,inline]);
  }
  ui.search('／ 文件');
  ui.search('／ 文件名');
  ui.doc.querySelector('#command-palette-results').resize();
  ui.close.click();
  ui.doc.activeElement = null;
  ui.doc.querySelector('#command-palette-open').click();
  assert.deepEqual(seen, [
    ['/','nearest','nearest'], ['/','nearest','nearest'], ['>','nearest','nearest'],
  ]);
});

test('palette keeps navigation shortcuts local even when the search is empty', () => {
  const ui = palette([{label:'Command',run:() => assert.fail('empty')}]);
  ui.search('no results');
  for (const key of ['n','p','Home','End']) {
    const event = ui.dialog.send('keydown', {target:ui.query,key,ctrlKey:true});
    assert.equal(event.defaultPrevented,true);
    assert.equal(ui.focused,ui.query);
  }
  assert.equal(ui.doc.querySelector('#command-palette-empty').hidden, false);
  assert.equal(ui.doc.querySelector('#command-palette-count').textContent, '');
});

test('palette moves by rendered pages, includes unavailable reasons and preserves field editing', () => {
  const calls = [];
  const ui = palette(Array.from({length:7}, (_,i) => ({
    label:'Command '+i, enabled:() => i!==3, run:() => calls.push(i),
  })));
  const buttons = ui.buttons;
  const list = ui.doc.querySelector('#command-palette-results');
  list.clientHeight = 90;
  buttons.forEach((button,i) => {button.offsetTop=[0,32,74,102,230,261,299][i];});
  const press = (key,mods={}) => ui.dialog.send('keydown',{target:ui.focused,key,...mods});
  for (const key of ['Home','End']) assert.equal(press(key).defaultPrevented, undefined);
  for (const flags of [{shiftKey:true},{altKey:true},{metaKey:true},{ctrlKey:true}]) {
    assert.equal(press('PageDown',flags).defaultPrevented, undefined);
  }
  assert.equal(press('PageDown').defaultPrevented, true);
  assert.equal(ui.focused, buttons[2]);
  press('PageDown');
  assert.equal(ui.focused, buttons[3]);
  press('Enter');
  assert.deepEqual(calls, []);
  press('PageDown');
  assert.equal(ui.focused, buttons[4]);
  press('PageUp');
  assert.equal(ui.focused, buttons[3]);
  press('End');
  assert.equal(ui.focused, buttons[6]);
  press('Home');
  press('p',{ctrlKey:true});
  assert.equal(ui.focused, ui.query);
  press('End',{ctrlKey:true});
  assert.equal(ui.focused, buttons[6]);
  press('Home',{ctrlKey:true});
  press('n',{ctrlKey:true});
  assert.equal(ui.focused, buttons[1]);
  press('Enter');
  assert.deepEqual(calls, [1]);
});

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
  assert.equal(ui.shell.matchesShortcut('session:new', {key: 't', ctrlKey: true, shiftKey: true}), false);
  assert.equal(ui.shell.matchesShortcut('session:new', {key: 'ArrowLeft', altKey: true}), true);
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

test('shortcut lists are snapshots and Chinese results follow the active bindings', () => {
  const ui = palette([{id:'session:new', label:'New local tab', run() {},
    shortcuts:[['ctrl+shift+t', 'Ctrl+Shift+T']]}]);
  ui.search('新建标签页');
  const row = ui.buttons[0];
  const exposed = ui.shell.shortcuts().find(item => item.id === 'session:new');
  exposed.keys[0] = 'Stale';
  assert.deepEqual(ui.shell.shortcuts()[0].keys, ['Ctrl+Shift+T']);
  ui.shell.setShortcuts([{key:'ctrl+shift+t', display:'Ctrl+Shift+T', action:null},
    {key:'f8', display:'F8', action:'session:new'}]);
  assert.equal(ui.buttons[0], row);
  assert.equal(row.children.at(-1).textContent, 'F8');
  ui.shell.setShortcuts([]);
  assert.equal(row.children.at(-1).textContent, 'Ctrl+Shift+T');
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

test('Tab enters a long list at the default and keeps a browsed explanation across updates', () => {
  let ready = false;
  const calls = [];
  const ui = palette(Array.from({length:180}, (_,i) => ({
    label:'Command '+i, enabled:()=>i >= 7 || (i === 0 && ready), run:()=>calls.push(i),
  })));
  const stops = () => ui.buttons.filter(button=>button.tabIndex===0);
  const key = (key,flags={}) => ui.dialog.send('keydown',{key,target:ui.focused,...flags});
  assert.deepEqual(stops(),[ui.buttons[7]]);
  assert.equal(key('Tab').defaultPrevented,undefined);
  stops()[0].focus();
  key('ArrowUp');
  assert.equal(ui.focused,ui.buttons[6]);
  assert.deepEqual(stops(),[ui.focused]);
  ready = true;
  ui.shell.refreshAvailability();
  assert.deepEqual(stops(),[ui.buttons[6]]);
  key('Enter');
  assert.deepEqual(calls,[]);
  key('f',{ctrlKey:true});
  assert.deepEqual(stops(),[ui.buttons[0]]);
  ready = false;
  ui.shell.refreshAvailability();
  assert.deepEqual(stops(),[ui.buttons[7]]);
  key('Enter');
  assert.deepEqual(calls,[7]);
});

test('Tab wraps at the palette edges while preserving native traversal between stops', () => {
  const ui = palette([{label:'Offline', enabled:()=>false}, {label:'Online'}], {sources:{'#':()=>[]}});
  const press = (key,flags={}) => ui.dialog.send('keydown',{key,target:ui.focused,...flags});
  const [offline,online] = ui.buttons;
  online.focus();
  assert.equal(press('Tab',{shiftKey:true}).defaultPrevented,undefined);
  press('ArrowUp');
  assert.equal(ui.focused,offline);
  for (const flags of [{altKey:true},{metaKey:true},{isComposing:true},{keyCode:229}]) {
    assert.equal(press('Tab',flags).defaultPrevented,undefined);
  }
  assert.equal(press('Tab').defaultPrevented,true);
  assert.equal(ui.focused,ui.close);
  assert.equal(press('Tab').defaultPrevented,undefined);
  assert.equal(press('Tab',{shiftKey:true}).defaultPrevented,true);
  assert.equal(ui.focused,offline);

  ui.query.focus();
  ui.search('＃ 无结果');
  assert.equal(ui.buttons.length,0);
  ui.selectors[1].focus();
  press('ArrowLeft');
  assert.equal(ui.focused,ui.selectors[0]);
  assert.equal(press('Unidentified',{code:'Tab'}).defaultPrevented,true);
  assert.equal(ui.focused,ui.close);
  assert.equal(press('ISOLeftTab',{shiftKey:true}).defaultPrevented,true);
  assert.equal(ui.focused,ui.selectors[0]);
  assert.equal(press('Tab',{ctrlKey:true}).defaultPrevented,true);
  assert.equal(ui.focused,ui.query);
  assert.equal(ui.query.value,'> 无结果');
});

test('disabled exact matches keep a Tab stop on their explanation and cannot redirect Enter', () => {
  const ui = palette([
    {id:'agent:launch:codex',label:'Open Codex CLI',enabled:()=>false},
    {label:'Open Codex IDE',run:()=>assert.fail('wrong command')},
  ]);
  ui.search('open codex');
  assert.deepEqual(ui.buttons.map(button=>button.tabIndex),[0,-1]);
  ui.buttons[0].focus();
  ui.enter(ui.focused);
  assert.equal(ui.dialog.open,true);
  ui.query.focus();
  ui.search('open code');
  assert.deepEqual(ui.buttons.map(button=>button.tabIndex),[-1,0]);
  ui.search('no match');
  assert.equal(ui.buttons.length,0);
  ui.search('open codex');
  assert.deepEqual(ui.buttons.map(button=>button.tabIndex),[0,-1]);
});

test('a disabled exact palette label never redirects Enter to a longer name', () => {
  const calls = [];
  const ui = palette([
    {label:'Terminal', enabled:()=>false, run:()=>assert.fail('disabled')},
    {label:'Terminal Unified view', run:()=>calls.push('mode')},
  ]);
  ui.search('Te');
  const [terminal, mode] = ui.buttons;
  assert.equal(mode.getAttribute('data-default-action'), '');
  ui.query.send('compositionstart');
  ui.search('  ＞ tErMiNaL ');
  ui.enter();
  ui.query.send('compositionend', {data:'Terminal'});
  assert.equal(ui.buttons[0], terminal);
  assert.equal(mode.getAttribute('data-default-action'), null);
  ui.enter();
  assert.deepEqual(calls, []);
  assert.equal(ui.dialog.open, true);
  assert.deepEqual(ui.buttons.map(button=>button.tabIndex), [0,-1]);
  ui.search('Terminal');
  ui.enter();
  assert.deepEqual(calls, []);
  ui.enter(mode);
  assert.deepEqual(calls, ['mode']);
});

test('equally named palette results stay eligible as availability changes', () => {
  const calls = [];
  let enabled = true;
  const ui = palette([
    {label:'Terminal', enabled:()=>false},
    {label:'TERMINAL', enabled:()=>enabled, run:()=>calls.push('exact')},
    {label:'Terminal view', run:()=>assert.fail('unrelated')},
  ]);
  ui.search('> terminal');
  assert.equal(ui.buttons[1].getAttribute('data-default-action'), '');
  enabled = false;
  ui.shell.refreshAvailability();
  ui.enter();
  assert.equal(ui.dialog.open, true);
  enabled = true;
  ui.shell.refreshAvailability();
  ui.enter();
  assert.deepEqual(calls, ['exact']);
});

test('exact shortcut protection follows live bindings even when the rows stay in order', () => {
  const calls = [];
  const ui = palette([
    {id:'first', label:'F8 shortcut', enabled:()=>false},
    {id:'other', label:'F8 notes', run:()=>calls.push('notes')},
  ]);
  ui.search('f8');
  const [first, notes] = ui.buttons;
  assert.equal(notes.getAttribute('data-default-action'), '');
  ui.shell.setShortcuts([{key:'f8',display:'F8',action:'first'}]);
  assert.equal(ui.buttons[0], first);
  ui.enter();
  assert.deepEqual(calls, []);
  assert.equal(notes.getAttribute('data-default-action'), null);
  ui.shell.setShortcuts([]);
  assert.equal(ui.buttons[1], notes);
  ui.enter();
  assert.deepEqual(calls, ['notes']);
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

test('a held palette dismissal cannot repeat into a terminal or swallow a different physical key', () => {
  const ui = palette([]);
  ui.dialog.send('keydown', {key:'Escape',code:'Escape',target:ui.query});
  assert.equal(ui.press('Escape',{code:'Escape',repeat:true}).defaultPrevented,true);
  assert.equal(ui.press('Escape',{code:'Escape'}).defaultPrevented,undefined);
  assert.equal(ui.press('Escape',{code:'Escape',repeat:true}).defaultPrevented,undefined);
  ui.dialog.showModal();
  ui.dialog.send('keydown',{key:'Enter',code:'NumpadEnter',target:ui.close});
  assert.equal(ui.press('Enter',{code:'NumpadEnter',repeat:true}).defaultPrevented,true);
  assert.equal(ui.press('Enter',{code:'Enter',repeat:true}).defaultPrevented,undefined);
});

test('block search shortcut leaves unsupported terminals alone and consumes repeats after modifier release', () => {
  let calls = 0, supported = false, prompt = true;
  const chord = {code:'KeyG',ctrlKey:true,shiftKey:true};
  const ui = palette([{id:'block:search',label:'Find in completed commands',run:()=>{ calls++; },
    enabled:()=>supported,shortcutEnabled:()=>prompt,shortcuts:[['ctrl+shift+g','Ctrl+Shift+G']]}]);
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

test('a held new-tab shortcut stays out of the new PTY when WebKit resets repeat on modifier changes', () => {
  let opened = 0;
  const ui = palette([{id:'session:new',label:'New shell',run:()=>{ opened++; },
    shortcuts:[['ctrl+shift+t','Ctrl+Shift+T']]}]);
  ui.dialog.close();
  const chord = {code:'KeyT',ctrlKey:true,shiftKey:true};
  const terminal = {id:'ime-input'};
  assert.equal(ui.press('T',chord).defaultPrevented,true);
  assert.equal(ui.press('T',{...chord,repeat:true,target:terminal}).defaultPrevented,true);
  // Shift can be released and re-pressed entirely between auto-repeats.
  ui.release('Shift',{code:'ShiftLeft',target:terminal});
  ui.press('Shift',{code:'ShiftLeft',target:terminal});
  assert.equal(ui.press('T',{...chord,repeat:false,target:terminal}).defaultPrevented,true);
  for (const [modifier,ctrlKey] of [['Shift',true],['Control',false]]) {
    ui.release(modifier,{code:modifier+'Left',target:terminal});
    // The first autorepeat following each modifier release reports false.
    for (const repeat of [false,true]) {
      assert.equal(ui.press('t',{code:'KeyT',ctrlKey,repeat,target:terminal}).defaultPrevented,true);
    }
  }
  assert.equal(opened,1);
  ui.release('t',{code:'KeyT',target:terminal});
  assert.equal(ui.press('t',{code:'KeyT',target:terminal}).defaultPrevented,undefined);
  ui.release('t',{code:'KeyT',target:terminal});
  ui.press('T',chord);
  ui.blur();
  assert.equal(ui.press('t',{code:'KeyT',target:terminal}).defaultPrevented,undefined);
  assert.equal(opened,2);
});

test('palette prefers exact words, supports abbreviations and respects tab and action scopes', () => {
  const calls = [];
  const ui = palette([
    {label:'New shell', run:() => calls.push('new')},
    {label:'Workflows', run:() => calls.push('workflows')},
    {label:'Close all tabs', run:() => calls.push('close')},
  ], {sources:{'#':() => [{label:'Switch to tab · Shell', run:() => calls.push('tab')}]}});
  const labels = () => ui.buttons.map(button => button.children[0].textContent);
  ui.search('shell');
  assert.deepEqual(labels(), ['New shell','Switch to tab · Shell']);
  const old = ui.buttons[0];
  ui.search('# shell');
  assert.deepEqual(labels(), ['Switch to tab · Shell']);
  old.click();
  assert.deepEqual(calls, [], 'detached rows must not execute a previous search');
  ui.search('>shell');
  assert.deepEqual(labels(), ['New shell']);
  ui.search('wfl');
  assert.deepEqual(labels(), ['Workflows']);
  ui.enter();
  assert.deepEqual(calls, ['workflows']);
});

test('scoped queries transfer the complete search string only on explicit activation', () => {
  const calls = [];
  let allowed = true;
  const ui = palette([{label:'Run',run:()=>assert.fail('wrong scope')}], {sources:{
    '?':query => [{label:'Find',enabled:()=>allowed,run:()=>calls.push(query)}],
  }});
  ui.search('?  provider:codex 中文');
  const stale = ui.buttons[0];
  ui.search('?  Provider:Codex 中文');
  stale.click();
  allowed = false;
  ui.enter();
  assert.equal(ui.dialog.open,true);
  assert.deepEqual(calls, []);
  allowed = true;
  ui.shell.refreshAvailability();
  ui.enter();
  assert.deepEqual(calls, ['Provider:Codex 中文']);
});

test('oversized palette edits cannot activate a truncated command or scoped search', () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const limit = Number(html.match(/id="command-palette-query"[^>]*maxlength="(\d+)"/)[1]);
  const calls = [];
  const ui = palette([{label:'New Shell tab', run:()=>calls.push('shell')}], {sources:{
    '@':term=>[{label:'History', run:()=>calls.push(term)}],
  }});
  const valid = '＠　cmd:git'.padEnd(4096);
  for (const text of ['New Shell tab'.padEnd(4096)+' extra', ' '.repeat(4096)+'x',
      '＠'+'　'.repeat(4096), valid+'-exit:0', valid+'中文', valid+'🧪', valid+'x🧪']) {
    ui.search(valid);
    const [stale] = ui.buttons;
    ui.query.send('compositionstart');
    ui.query.value = text.slice(0,limit).replace(/[\uD800-\uDBFF]$/, '');
    ui.query.send('input', {isComposing:true});
    ui.query.send('compositionend', {data:text.slice(4096)});
    ui.enter();
    stale.click();
    assert.deepEqual(calls, []);
    assert.equal(ui.buttons.length, 0);
    assert.equal(ui.query.getAttribute('aria-invalid'), 'true');
    assert.match(ui.doc.querySelector('#command-palette-empty').textContent, /4,096/);
  }
  ui.search(valid);
  assert.equal(ui.query.getAttribute('aria-invalid'), 'false');
  ui.enter();
  assert.deepEqual(calls, [valid.slice(2)]);
});

test('history scope preserves significant trailing spaces and the literal search prefix', () => {
  for (const term of ['git ', 'echo 项目　', '-- ', '-- echo 项目  ', 'x'.repeat(4093)+' ']) {
    const calls = [];
    const ui = palette([], {sources:{'@':text=>[{label:'History', run:()=>calls.push(text)}]}});
    ui.search('＠　'+term);
    ui.enter();
    assert.deepEqual(calls, [term]);
  }
  const calls = [];
  for (const query of ['@　 ', '?  git  ']) {
    const source = text => [{label:'Search', run:()=>calls.push(text)}];
    const ui = palette([], {sources:{'@':source, '?':source}});
    ui.search(query);
    ui.enter();
  }
  assert.deepEqual(calls, ['', 'git']);
});

test('Ctrl+F makes room to replace oversized searches without running a truncated result', () => {
  for (const [value, keep, expected] of [
    ['New Shell'.padEnd(4098), '', 'plain'],
    ['＠'+'　'.repeat(4097), '＠', 'git '],
    ['@'+' '.repeat(4091)+'git pu', '@', 'git '],
    ['#'+' '.repeat(4096), '#', 'tab'],
    [' '.repeat(4094)+'? xx', '', 'plain'],
    ['@   git ', '@   ', 'git '],
  ]) {
    const calls = [];
    const result = term => [{label:'git',run:()=>calls.push(term)}];
    const ui = palette([{label:'git',run:()=>calls.push('plain')}],
      {sources:{'@':result,'?':result,'#':()=>result('tab')}});
    ui.search(value);
    ui.dialog.send('keydown',{target:ui.query,key:'f',ctrlKey:true});
    assert.equal(ui.query.value,value);
    assert.equal(ui.query.selection.length,value.length-keep.length);
    if (value.length > 4096) ui.enter();
    assert.deepEqual(calls,[]);
    ui.search(keep+'git ');
    assert.equal(ui.query.getAttribute('aria-invalid'),'false');
    ui.enter();
    assert.deepEqual(calls,[expected]);
  }
});

test('Ctrl+Tab cycles scopes in both directions and Ctrl+F edits only the query body', () => {
  const calls = [];
  const result = text => [{label:text, run:()=>calls.push(text)}];
  const ui = palette([], {sources:{'#':()=>result('Shell'), '?':result}});
  const key = (key, flags={}) => ui.dialog.send('keydown', {target:ui.focused, key, ctrlKey:true, ...flags});
  ui.search('  路径：Test ／文件');
  key('ISO_Left_Tab', {code:'Tab',shiftKey:true});
  assert.equal(ui.query.value, '? 路径：Test ／文件');
  assert.equal(ui.selectors[2].getAttribute('aria-pressed'),'true');
  const stale = ui.buttons[0];
  stale.focus();
  assert.equal(key('f').defaultPrevented,true);
  assert.equal(ui.focused,ui.query);
  assert.equal(ui.query.selection,'路径：Test ／文件');
  key('Tab');
  assert.equal(ui.query.value,'> 路径：Test ／文件');
  key('Tab',{repeat:true});
  key('Tab',{altKey:true});
  key('Tab',{keyCode:229});
  assert.equal(ui.query.value,'> 路径：Test ／文件');
  ui.query.send('compositionstart');
  key('Tab');
  ui.selectors[2].click();
  assert.equal(ui.query.value,'> 路径：Test ／文件');
  ui.query.send('compositionend',{data:'件'});
  key('Tab');
  assert.equal(ui.query.value,'# 路径：Test ／文件');
  ui.selectors[1].click();
  assert.equal(ui.query.value,'路径：Test ／文件');
  stale.click();
  assert.deepEqual(calls,[]);
});

test('scopes occupy one Tab stop and arrow navigation leaves the search unchanged until activation', () => {
  const ui = palette([], {sources:{'#':()=>[], '?':()=>[]}});
  const [actions,tabs,conversations] = ui.selectors;
  const stops = () => ui.selectors.filter(button=>button.tabIndex===0);
  const press = (key,flags={}) => ui.dialog.send('keydown',{target:ui.focused,key,...flags});
  assert.deepEqual(stops(),[actions]);
  ui.search('＃ 你好');
  assert.deepEqual(stops(),[tabs]);
  tabs.focus();
  for (const flags of [{ctrlKey:true},{altKey:true},{shiftKey:true},{metaKey:true},{keyCode:229},{isComposing:true}]) {
    assert.equal(press('ArrowRight',flags).defaultPrevented,undefined);
  }
  assert.equal(ui.focused,tabs);
  for (const [key,button] of [['End',conversations],['ArrowRight',actions],['ArrowLeft',conversations],
    ['Home',actions],['ArrowRight',tabs],['ArrowRight',conversations]]) {
    assert.equal(press(key).defaultPrevented,true);
    assert.equal(ui.focused,button);
    assert.deepEqual(stops(),[button]);
    assert.equal(tabs.getAttribute('aria-pressed'),'true');
    assert.equal(ui.query.value,'＃ 你好');
  }
  assert.equal(press('Enter',{code:'Enter'}).defaultPrevented,undefined);
  conversations.click();
  assert.equal(ui.focused,ui.query);
  assert.equal(ui.query.value,'? 你好');
  assert.deepEqual(stops(),[conversations]);
  assert.equal(ui.press('Enter',{code:'Enter',repeat:true}).defaultPrevented,true);
  ui.release('Enter',{code:'Enter'});
  assert.equal(press('ArrowRight').defaultPrevented,undefined);
});

test('full-width prefixes change only the scope and keep the original term for activation', () => {
  const calls = [];
  for (const [prefix,full] of [['@','＠'],['!','！'],['=','＝'],[':','：'],['?','？'],['/','／']]) {
    const ui = palette([], {sources:{[prefix]:term=>[{label:'Find',run:()=>calls.push(term)}]}});
    ui.search('  '+full+'　中文？ ＃Ａ：／a');
    assert.equal(ui.selectors[1].getAttribute('aria-pressed'),'true');
    ui.enter();
    assert.equal(calls.pop(),'中文？ ＃Ａ：／a');
  }
});

test('invalid tab filters never fall back to fuzzy titles or to commands', () => {
  const ui = palette([{label:'panes:0'}], {sources:{'#':()=>[{label:'panes:0'}]}});
  for (const text of ['＃ panes:0', '# 类型：坏', '# dir:relative', '# '+ 'a'.repeat(513)]) {
    ui.search(text);
    assert.equal(ui.buttons.length,0);
    assert.equal(ui.query.getAttribute('aria-invalid'),'true');
    ui.enter();
    assert.equal(ui.dialog.open,true);
  }
  ui.search('# absent');
  assert.equal(ui.query.getAttribute('aria-invalid'),'false');
  assert.match(ui.doc.querySelector('#command-palette-empty').textContent,/No matching tabs/);
});

test('the default stays visible when higher rows are unavailable without moving result focus', () => {
  let enabled = false;
  const ui = palette([{label:'Open one',enabled:()=>enabled},{label:'Open two'}]);
  const seen = [];
  ui.buttons.forEach((button,index)=>button.scrollIntoView=options=>seen.push([index,options.block]));
  ui.search('open');
  enabled = true;
  ui.shell.refreshAvailability();
  ui.buttons[0].focus();
  enabled = false;
  ui.shell.refreshAvailability();
  assert.deepEqual(seen,[[1,'nearest'],[0,'nearest']]);
  assert.equal(ui.focused,ui.buttons[0]);
});

test('resizing keeps a focused result visible unless it was manually scrolled away', () => {
  const ui = palette([{label:'First'}, {label:'Last'}]);
  const list = ui.doc.querySelector('#command-palette-results');
  const [first,last] = ui.buttons;
  const seen = [];
  list.clientWidth = 500;
  list.getBoundingClientRect = () => ({top:0,bottom:250});
  last.getBoundingClientRect = () => ({top:300,bottom:350});
  last.scrollIntoView = options => seen.push(options.block);
  list.resize();
  last.focus();
  list.clientWidth = 250;
  list.send('scroll'); // Layout can adjust the scroll offset before ResizeObserver runs.
  list.resize();
  assert.deepEqual(seen,['nearest']);
  assert.equal(ui.focused,last);
  list.send('scroll');
  list.resize();
  assert.deepEqual(seen,['nearest']);
  first.focus();
  last.focus();
  list.resize();
  ui.selectors[0].focus();
  list.resize();
  assert.equal(ui.focused,ui.selectors[0]);
  last.focus();
  ui.dialog.close();
  list.resize();
  assert.deepEqual(seen,['nearest','nearest']);
});

test('palette searches the sidebar hint and restores it after temporary unavailability', () => {
  let enabled = true;
  const action = {
    id:'workspace:codex', label:'Show Codex CLI conversations', paletteDetail:'Search the sidebar',
    enabled:() => enabled, unavailableReason:() => 'Disabled for this launch', run:() => {},
  };
  const ui = palette([action]);
  ui.search('codex sidebar');
  const hint = ui.buttons[0].children[0].children[0];
  assert.equal(hint.textContent, action.paletteDetail);
  enabled = false;
  ui.shell.refreshAvailability();
  assert.equal(hint.textContent, 'Disabled for this launch');
  enabled = true;
  ui.shell.refreshAvailability();
  assert.equal(hint.textContent, action.paletteDetail);
});

test('Chinese terminal phrases select the matching action without running on input', () => {
  const aliases = [
    ['快速提取', 'edit:quick_select'],
    ['查找文本', 'search:open'],
    ['跨块 搜索', 'block:search'],
    ['命令历史', 'history:open'],
    ['新建标签页', 'session:new'],
    ['新建 Shell 标签', 'session:new_shell'],
    ['新建统一标签', 'session:new_unified'],
    ['＞ Git　差异', 'terminal:git_changes'],
    ['快捷键设置', 'ui:shortcuts'],
    ['远程主机', 'remote:hosts'],
    ['跨窗格搜索', 'block:search_workspace'],
    ['复制命令输出', 'block:copy_output'],
    ['查找工作流', 'workflow:open'],
    ['重命名标签', 'session:rename'],
    ['任务队列', 'workspace:queue'],
    ['上一个标签页', 'session:prev'],
    ['下一个标签', 'session:next'],
    ['最近标签', 'session:recent'],
    ['查找标签', 'session:find_tab'],
    ['筛选终端', 'ui:filter_tabs'],
    ['查找窗格', 'session:find_pane'],
    ['上一个窗格', 'pane:prev'],
    ['下一个窗格', 'pane:next'],
    ['最近窗格', 'pane:recent'],
    ['窗格地图', 'pane:map'],
    ['交换窗格', 'pane:map'],
    ['拆出窗格', 'pane:move_to_tab'],
    ['网格布局', 'pane:layout_grid'],
    ['等宽列', 'pane:layout_columns'],
    ['等高行', 'pane:layout_rows'],
    ['主窗格靠左', 'pane:layout_main_left'],
    ['主窗格靠上', 'pane:layout_main_top'],
    ['上次布局', 'pane:layout_previous'],
    ['左右分屏', 'terminal:split_vertical'],
    ['上下　分屏', 'terminal:split_horizontal'],
    ['缩放窗格', 'pane:zoom'],
    ['放大字体', 'font:zoom_in'],
    ['减小字号', 'font:zoom_out'],
    ['重置字号', 'font:zoom_reset'],
    ['打开设置', 'ui:settings'],
  ];
  for (const [query, expected] of [...aliases, ['> 快速选择', 'edit:quick_select']]) {
    const calls = [];
    const ui = palette(aliases.map(([, id]) => ({id, label:id, run:() => calls.push(id)})));
    ui.search(query);
    assert.deepEqual(calls, []);
    ui.enter();
    assert.deepEqual(calls, [expected], query);
  }
});

test('Chinese commands respect source prefixes, disabled actions and complete phrases', () => {
  const calls = [];
  const ui = palette([
    {id:'terminal:split_vertical', label:'Split left and right', enabled:()=>false, run:()=>calls.push('split')},
    {id:'session:new', label:'New local tab', run:()=>calls.push('new')},
  ], {sources:{'#':()=>[{label:'左右分屏', run:()=>calls.push('tab')}], '@':()=>[]}});
  ui.search('左右分屏');
  assert.equal(ui.buttons.length, 2);
  ui.enter();
  assert.deepEqual(calls, []);
  assert.equal(ui.dialog.open, true);
  for(const text of ['>分屏','左右分屏 1','>左\n右分屏','左右\u200b分屏','关闭标签页','@左右分屏','?左右分屏']){
    ui.search(text);
    assert.equal(ui.buttons.length, 0, text);
  }
  // In the mixed palette a tab can still match the two search words.
  ui.search('左\n右分屏');
  assert.equal(ui.buttons.length, 1);
  assert.equal(ui.buttons[0].children[0].textContent, '左右分屏');
  ui.search('#左右分屏');
  ui.enter();
  assert.deepEqual(calls, ['tab']);
});

test('complete agent phrases target the browser, IDE, new tab or resume without reusing the wrong tab', () => {
  const actions = [
    ['agent:resume:agy', 'Resume agy CLI in new tab'],
    ['agent:resume:codex', 'Resume Codex CLI in new tab'],
    ['agent:launch:agy', 'Open agy CLI in new tab'],
    ['agent:launch:codex', 'Open Codex CLI in new tab'],
    ['workspace:codex', 'Show Codex CLI conversations'],
    ['codex_ide:show', 'Show Codex IDE'],
  ];
  for (const [query, expected] of [
    ['新建Codex CLI', 'agent:launch:codex'], ['恢复 Codex', 'agent:resume:codex'],
    ['打开 AGY', 'agent:launch:agy'], ['继续Antigravity CLI', 'agent:resume:agy'],
    ['打开Codex IDE', 'codex_ide:show'], ['Codex IDE打开', 'codex_ide:show'],
    ['Codex CLI新建', 'agent:launch:codex'], ['AGY 打开', 'agent:launch:agy'],
    ['Codex继续', 'agent:resume:codex'], ['Antigravity CLI 恢复', 'agent:resume:agy'],
    ['continue codex', 'agent:resume:codex'], ['codex cli continue', 'agent:resume:codex'],
    ['codex', 'workspace:codex'], ['codex cli', 'workspace:codex'],
    ['open codex IDE', 'codex_ide:show'], ['> new   codex', 'agent:launch:codex'],
    ['codex cli resume', 'agent:resume:codex'], ['codex resume --last', 'agent:resume:codex'],
    ['open antigravity', 'agent:launch:agy'], ['Antigravity CLI', 'agent:launch:agy'],
    ['agy resume', 'agent:resume:agy'], ['resume antigravity', 'agent:resume:agy'],
    ['agy --continue', 'agent:resume:agy'],
  ]) {
    const calls = [];
    const ui = palette(actions.map(([id, label]) => ({
      id, label, requireTopMatch: id.startsWith('agent:'), run: () => calls.push(id),
    })));
    ui.search(query);
    assert.deepEqual(calls, []);
    ui.enter();
    assert.deepEqual(calls, [expected], query);
  }
});

test('agent phrases preserve source selection, disabled results and explicit arguments', () => {
  const calls = [];
  const ui = palette([
    {id:'agent:launch:agy', label:'Open agy CLI', enabled:() => false, run:() => calls.push('new')},
    {id:'agent:resume:agy', label:'Resume agy CLI', requireTopMatch:true, run:() => calls.push('resume')},
  ], {sources:{'#':() => [], '@': text => { calls.push(text); return []; }}});
  ui.search('agy');
  ui.enter();
  assert.deepEqual(calls, []);
  assert.equal(ui.dialog.open, true);
  for (const term of ['打开\u000bagy', 'agy\u000c打开', '恢复\u2029agy', 'agy\u2028继续', '打开AGY继续', 'agy --continue打开', 'agy CLI 恢复 项目', 'agy\n恢复', '继续 agy --continue', '新建', '恢复\nagy', '恢复agy 项目', '# agy resume', '@ open antigravity', 'resume antigravity xyz', 'open antigravity\nnow']) {
    ui.search(term);
    assert.equal(ui.buttons.length, 0, term);
  }
  assert.deepEqual(calls, ['open antigravity']);
});

test('unrecognized CLI options or contradictory verbs need an explicit result choice before opening a session', () => {
  const calls = [];
  const ui = palette([
    {id:'agent:resume:codex', label:'Resume Codex CLI in new tab', requireTopMatch:true,
      paletteDetail:'Continue with codex resume --last', run:()=>calls.push('codex')},
    {id:'agent:resume:agy', label:'Resume agy CLI in new tab', requireTopMatch:true,
      paletteDetail:'Continue with agy --continue', run:()=>calls.push('agy')},
  ]);
  for (const term of ['new agy --continue', '＞ AGY --c', 'codex new --', 'codex --la',
      'new codex resume', '> NEW   agy CLI continue', 'resume codex new', 'continue agy new']) {
    ui.search(term);
    assert.equal(ui.buttons.length, 1, term);
    assert.equal(ui.buttons[0].getAttribute('data-default-action'), null);
    ui.enter();
    assert.equal(ui.dialog.open, true);
    assert.deepEqual(calls, []);
  }
  ui.search('new codex resume');
  ui.dialog.send('keydown', {key:'ArrowDown', target:ui.query});
  ui.enter(ui.focused);
  assert.deepEqual(calls, ['codex']);
});

test('valid CLI aliases, action IDs, bindings and ordinary search still activate from the query', () => {
  const calls = [];
  for (const text of ['codex resume --last', '> Codex --last', 'agent:resume:codex', 'F8', 'resume', '--last',
      'Resume Codex CLI in new tab', 'resume codex in new tab', 'resume codex continue']) {
    const ui = palette([{
      id:'agent:resume:codex', label:'Resume Codex CLI in new tab', requireTopMatch:true,
      paletteDetail:'Continue with codex resume --last', shortcuts:[['f8','F8']], run:()=>calls.push(text),
    }]);
    ui.search('codex --');
    const [row] = ui.buttons;
    ui.search(text);
    assert.equal(ui.buttons[0], row);
    ui.enter();
    assert.deepEqual(calls.splice(0), [text]);
  }
});

test('Enter never substitutes the IDE for a disabled exact Codex action', () => {
  for (const [term, id] of [['open codex', 'agent:launch:codex'], ['> Codex', 'workspace:codex']]) {
    const calls = [];
    const ui = palette([
      {id, label:'Open Codex CLI', enabled:() => false, run:() => calls.push('disabled')},
      {id:'codex_ide:show', label:'Open Codex IDE', run:() => calls.push('ide')},
    ]);
    ui.search(term);
    assert.equal(ui.buttons.length, 2);
    ui.enter();
    assert.deepEqual(calls, []);
    assert.equal(ui.dialog.open, true);
    ui.enter(ui.buttons[1]);
    assert.deepEqual(calls, ['ide']);
  }
});

test('typing reuses stable results but immediately rechecks exact targets and permissions', () => {
  let enabled = false, message = 'Locked';
  const calls = [];
  const ui = palette([
    {id:'agent:launch:codex', label:'Open Codex CLI', enabled:() => enabled,
      unavailableReason:() => message, run:() => calls.push('cli')},
    {id:'codex_ide:show', label:'Open Codex IDE', run:() => calls.push('ide')},
  ]);
  ui.search('open code');
  const [cli, ide] = ui.buttons;
  const reason = cli.children[0].children[0];
  assert.equal(ide.getAttribute('data-default-action'), '');
  message = 'Unavailable in this tab';
  ui.search('open codex');
  assert.equal(ui.buttons[0], cli);
  assert.equal(ui.buttons[1], ide);
  assert.equal(reason.textContent, message);
  assert.equal(ide.getAttribute('data-default-action'), null);
  ui.enter();
  assert.deepEqual(calls, []);
  enabled = true;
  ui.search('open codex ');
  assert.equal(ui.buttons[0], cli);
  assert.equal(cli.getAttribute('data-default-action'), '');
  assert.equal(reason.textContent, '');
  ui.enter();
  assert.deepEqual(calls, ['cli']);
});

test('unchanged input results keep focus but privacy and label changes invalidate old buttons', () => {
  const calls = [];
  const action = {label:'Command history', run:() => calls.push('history')};
  const ui = palette([action]);
  ui.search('co');
  const [old] = ui.buttons;
  old.focus();
  ui.search('com');
  assert.equal(ui.focused, old);
  assert.equal(ui.buttons[0], old);
  ui.privacyChanged();
  const [fresh] = ui.buttons;
  assert.notEqual(fresh, old);
  assert.equal(ui.focused, fresh);
  old.click();
  action.label = 'Command search';
  ui.search('comm');
  assert.notEqual(ui.buttons[0], fresh);
  assert.equal(ui.buttons[0].children[0].textContent, 'Command search');
  fresh.click();
  assert.deepEqual(calls, []);
  ui.enter(ui.focused);
  assert.deepEqual(calls, ['history']);
});

function shortcutPanel({bindings = [], invoke} = {}) {
  const {doc, shell, dialog: paletteDialog} = palette([
    {id:'pane:zoom', label:'Maximize pane', shortcuts:[['ctrl+shift+return','Ctrl+Shift+Enter']]},
    {id:'session:next', label:'Next tab', shortcuts:[['ctrl+tab','Ctrl+Tab'],['ctrl+pagedown','Ctrl+PageDown']]},
    {id:'session:new', label:'New tab'},
    {id:'ui:shortcuts', label:'Keyboard shortcuts'},
  ]);
  paletteDialog.close();
  shell.setShortcuts(bindings);
  doc.defaultView.setInterval = () => {};
  const {reload} = installShortcutSettings(doc, invoke, shell);
  const get = id => doc.querySelector('#shortcut-' + id);
  const open = () => get('settings-open').click();
  open();
  const scope = get('scope'), filter = get('filter'), lookup = get('lookup');
  return {
    shell, doc, open, reload, get, lookup, filter, scope,
    press(key, modifiers) { return lookup.send('keydown', {key, ...modifiers}); },
    search(text) { filter.value = text; filter.send('input'); },
    select(value) { scope.value = value; scope.send('change'); },
    get ids() { return get('settings-list').children.map(row => row.children[1].textContent); },
    get description() { return get('results').textContent; },
  };
}

test('shortcut changes compare canonical keys, including displaced actions and removed defaults', () => {
  const ui = shortcutPanel({bindings:[
    {key:'ctrl+shift+return', display:'Ctrl+Shift+Return', action:'pane:zoom'},
    {key:'ctrl+tab', display:'Ctrl+Tab', action:'session:new'},
    {key:'ctrl+pagedown', display:'Ctrl+PageDown', action:null},
    {key:'f9', display:'F9', action:'missing'},
  ]});
  ui.select('changed');
  assert.deepEqual(ui.ids, ['session:next','session:new']);
  const [unbound, bound] = ui.get('settings-list').children;
  assert.match(unbound.children[0].textContent, /Unbound/);
  assert.equal(unbound.children[0].children[0].textContent, 'Default · Ctrl+Tab, Ctrl+PageDown');
  assert.equal(bound.children[0].children[0].textContent, 'Default · Unbound');
  ui.select('unbound');
  assert.deepEqual(ui.ids, ['session:next','ui:shortcuts']);
  ui.search('TAB ctrl+pagedown');
  assert.deepEqual(ui.ids, ['session:next']);
  ui.select('bound');
  assert.deepEqual(ui.ids, []);
  assert.match(ui.description, /No matching/);
  ui.search('ctrl+shift+return');
  assert.deepEqual(ui.ids, ['pane:zoom']);
  const details = ui.shell.shortcuts({details:true});
  details[0].chords.length = details[0].defaults.length = 0;
  assert.deepEqual(ui.shell.shortcuts({details:true})[0].chords, ['ctrl+shift+return']);
  assert.deepEqual(ui.shell.shortcuts()[0], {id:'pane:zoom', label:'Maximize pane', keys:['Ctrl+Shift+Return']});
});

test('Find by key uses the current exact chord and typing resumes ordinary filtering', () => {
  const ui = shortcutPanel({bindings:[
    {key:'ctrl+tab', display:'Ctrl+Tab', action:'session:new'},
    {key:'f10', display:'F10', action:'session:new'},
    {key:'f1', display:'F1', action:'ui:shortcuts'},
  ]});
  ui.select('unbound');
  ui.lookup.click();
  ui.press('Control', {ctrlKey:true});
  assert.equal(ui.lookup.getAttribute('aria-pressed'), 'true');
  assert.equal(ui.press('Tab', {ctrlKey:true, code:'Tab'}).defaultPrevented, true);
  assert.equal(ui.lookup.getAttribute('aria-pressed'), 'false');
  assert.equal(ui.scope.value, 'all');
  assert.equal(ui.filter.value, 'ctrl+tab');
  assert.deepEqual(ui.ids, ['session:new']);
  ui.lookup.click();
  ui.press('F1');
  assert.deepEqual(ui.ids, ['ui:shortcuts']);
  ui.search('f1');
  assert.deepEqual(ui.ids, ['session:new','ui:shortcuts']);
  ui.lookup.click();
  ui.press('Enter', {ctrlKey:true, shiftKey:true, code:'Enter'});
  assert.deepEqual(ui.ids, ['pane:zoom']);
  assert.equal(ui.press('Enter', {code:'Enter', repeat:true}).defaultPrevented, true);
  ui.lookup.send('keyup', {key:'Enter', code:'Enter'});
  assert.equal(ui.press('Enter', {code:'Enter'}).defaultPrevented, undefined);
  ui.lookup.click();
  ui.press('F8');
  assert.match(ui.description, /No action is bound to f8/);
});

test('only an explicitly armed lookup consumes chords and identifies reserved paste keys', () => {
  const ui = shortcutPanel();
  ui.lookup.focus();
  assert.equal(ui.press('v', {ctrlKey:true}).defaultPrevented, undefined);
  for (const [key, modifiers] of [['v',{ctrlKey:true}],['V',{ctrlKey:true,shiftKey:true}],
    ['v',{metaKey:true}],['Insert',{shiftKey:true}]]) {
    ui.lookup.click();
    assert.equal(ui.press(key, modifiers).defaultPrevented, true);
    assert.match(ui.description, /terminal clipboard/);
    assert.deepEqual(ui.ids, []);
  }
  ui.lookup.click();
  ui.press('v', {ctrlKey:true,altKey:true});
  assert.match(ui.description, /No action is bound/);
});

test('Escape cancels lookup and composition, tab, blur, visibility and close retire key capture', () => {
  const ui = shortcutPanel();
  ui.search('pane');
  ui.lookup.click();
  assert.equal(ui.press('Escape').defaultPrevented, true);
  assert.equal(ui.get('settings').open, true);
  for (const cancel of [
    () => ui.press('Tab', {shiftKey:true}),
    () => ui.press('x', {isComposing:true}),
    () => ui.press('x', {keyCode:229}),
    () => ui.press('x', {getModifierState: name => name === 'AltGraph'}),
    () => ui.press('Dead'),
    () => ui.lookup.send('compositionstart'),
    () => ui.lookup.send('blur'),
    () => ui.doc.defaultView.send('blur'),
    () => { ui.doc.hidden = true; ui.doc.send('visibilitychange'); ui.doc.hidden = false; },
  ]) {
    ui.lookup.click();
    assert.equal(ui.lookup.getAttribute('aria-pressed'), 'true');
    cancel();
    assert.equal(ui.lookup.getAttribute('aria-pressed'), 'false');
    assert.equal(ui.press('F1').defaultPrevented, undefined);
    assert.equal(ui.filter.value, 'pane');
  }
  ui.lookup.click();
  const dialog = ui.get('settings');
  dialog.close();
  assert.equal(ui.press('F2').defaultPrevented, undefined);
  dialog.send('close');
  ui.open();
  assert.equal(ui.filter.value, '');
  assert.equal(ui.lookup.getAttribute('aria-pressed'), 'false');
  assert.equal(ui.ids.length, 5);
});

test('a shortcut reload preserves exact lookup through config errors and reapplies the active filter', async () => {
  let resolve, reads = 0;
  const ui = shortcutPanel({invoke:() => { reads++; return new Promise(done => { resolve = done; }); }});
  ui.lookup.click();
  ui.press('F8');
  const pending = ui.reload();
  assert.equal(pending, ui.reload());
  assert.equal(reads, 1);
  const binding = action => ({key:'f8', display:'F8', action});
  resolve({bindings:[binding('session:new')], diagnostics:[]});
  await pending;
  assert.deepEqual(ui.ids, ['session:new']);
  ui.select('changed');
  for (const [bindings, diagnostics, id] of [
    [null, ['Bad configuration'], 'session:new'],
    [[binding('ui:shortcuts')], [], 'ui:shortcuts'],
  ]) {
    const next = ui.reload();
    resolve({bindings, diagnostics});
    await next;
    assert.equal(ui.get('settings-status').textContent, diagnostics.join(' '));
    assert.equal(ui.get('settings-open').dataset.error, String(!!diagnostics.length));
    assert.equal(ui.filter.value, 'f8');
    assert.equal(ui.scope.value, 'changed');
    assert.deepEqual(ui.ids, [id]);
  }
});

function configure(ui, id) {
  const row = ui.get('settings-list').children.find(item => item.children[1].textContent === id);
  row.children[2].click();
}

test('a shortcut draft shows the effective owner and copies a line without applying it', async () => {
  const calls = [];
  const ui = shortcutPanel({invoke: async (command,args) => {
    calls.push([command,args]);
    return {bindings:[], diagnostics:[]};
  }});
  await ui.reload();
  configure(ui, 'session:new');
  const record = ui.get('record'), copy = ui.get('copy');
  assert.equal(copy.disabled,true);
  record.click();
  assert.equal(record.send('keydown',{key:'Tab',code:'Tab',ctrlKey:true}).defaultPrevented,true);
  assert.equal(ui.get('preview').textContent,'"ctrl+tab" = "session:new"');
  assert.match(ui.get('conflict').textContent,/Next tab/);
  assert.equal(ui.get('unbind').disabled,true);
  await copy.send('click');
  assert.deepEqual(calls,[['read_shortcut_settings',undefined],['copy_terminal_text',{text:'"ctrl+tab" = "session:new"'}]]);
  assert.match(ui.get('feedback').textContent,/copied/i);
  assert.deepEqual(ui.shell.shortcuts().find(row=>row.id==='session:new').keys,[]);
  ui.get('back').click();
  assert.equal(ui.get('editor').hidden,true);
  assert.equal(ui.get('preview').textContent,'');
});

test('removed and displaced default keys can be restored using their canonical storage names', () => {
  const ui = shortcutPanel({bindings:[
    {key:'ctrl+shift+return',display:'Ctrl+Shift+Return',action:null},
    {key:'ctrl+tab',display:'Ctrl+Tab',action:'session:new'},
  ]});
  ui.select('changed');
  configure(ui,'pane:zoom');
  assert.equal(ui.get('preview').textContent,'"ctrl+shift+return" = "pane:zoom"');
  assert.equal(ui.get('unbind').disabled,true);
  ui.get('back').click();
  configure(ui,'session:next');
  assert.equal(ui.get('key').children.length,2);
  ui.get('key').value='ctrl+tab';ui.get('key').send('change');
  assert.match(ui.get('conflict').textContent,/New tab/);
  assert.equal(ui.get('preview').textContent,'"ctrl+tab" = "session:next"');
  ui.get('key').value='ctrl+pagedown';ui.get('key').send('change');
  ui.get('unbind').checked=true;ui.get('unbind').send('change');
  assert.equal(ui.get('preview').textContent,'"ctrl+pagedown" = "none"');
  ui.get('back').click();
  assert.equal(ui.scope.value,'changed');
});

test('recording rejects reserved paste keys, unsafe text and unsupported keys and quotes valid TOML keys', () => {
  const ui=shortcutPanel();
  configure(ui,'session:new');
  const record=ui.get('record');
  const capture=(key,other={})=>{
    record.click();
    record.send('keydown',{key,ctrlKey:true,...other});
    record.send('keyup',{key});
  };
  for(const [key,modifiers] of [['v',{}],['V',{shiftKey:true}],['Insert',{ctrlKey:false,shiftKey:true}],
    ['v',{ctrlKey:false,metaKey:true}],['F25',{}],['CapsLock',{}],['\u202e',{}],['İ',{}]]){
    capture(key,modifiers);
    assert.equal(ui.get('preview').textContent,'');
    assert.equal(ui.get('copy').disabled,true);
    assert.match(ui.get('conflict').textContent,/clipboard|supported/i);
  }
  for(const [key,chord] of [['+', 'ctrl++'],['\\','ctrl+backslash'],['"','ctrl+"'],['ArrowDown','ctrl+down'],['F24','ctrl+f24']]){
    capture(key);
    assert.equal(ui.get('preview').textContent,JSON.stringify(chord)+' = "session:new"');
  }
  capture('Escape');assert.equal(ui.get('preview').textContent,'"ctrl+f24" = "session:new"');
});

test('an updated owner invalidates an unbind draft and a delayed copy cannot overwrite the new preview', async () => {
  let finish, bindings = [];
  const ui=shortcutPanel({invoke:async command=>command==='read_shortcut_settings'
    ?{bindings, diagnostics:[]}:new Promise(done=>{finish=done;})});
  await ui.reload();
  configure(ui,'session:next');
  const unbind=ui.get('unbind');
  unbind.checked=true;unbind.send('change');
  const copy=ui.get('copy').send('click');
  bindings=[{key:'ctrl+tab',display:'Ctrl+Tab',action:'session:new'}];
  await ui.reload();
  assert.equal(unbind.checked,false);
  assert.equal(unbind.disabled,true);
  assert.match(ui.get('conflict').textContent,/binding changed/);
  assert.equal(ui.get('preview').textContent,'');
  assert.equal(ui.get('copy').disabled,true);
  finish();await copy;await new Promise(setImmediate);
  assert.doesNotMatch(ui.get('feedback').textContent,/copied/i);
  ui.get('key').value='ctrl+tab';
  ui.get('key').send('change');
  assert.match(ui.get('conflict').textContent,/New tab/);
  assert.equal(ui.get('preview').textContent,'"ctrl+tab" = "session:next"');
});

test('shortcut IME preedit keeps the prior results inert and commits once across GTK empty end', () => {
  const ui=shortcutPanel();
  ui.search('tab');
  ui.filter.send('compositionstart');ui.search('max');
  assert.deepEqual(ui.ids,['session:next','session:new']);
  ui.filter.send('compositionend',{data:''});ui.search('pane');
  assert.deepEqual(ui.ids,['session:next','session:new']);
  configure(ui,'session:new');
  assert.equal(ui.get('editor').hidden,true);
  ui.filter.send('keyup',{key:'Enter'});
  assert.deepEqual(ui.ids,['pane:zoom']);
});

test('lookup cannot re-arm on a held Enter after GTK loses the repeat flag', () => {
  const ui=shortcutPanel();
  ui.lookup.click();
  ui.press('Enter',{code:'Enter',shiftKey:true});
  assert.equal(ui.press('Enter',{code:'Enter',repeat:false}).defaultPrevented,true);
  ui.lookup.send('keyup',{key:'Enter',code:'Enter'});
  assert.equal(ui.press('Enter',{code:'Enter'}).defaultPrevented,undefined);
});

test('Tab stays in shortcut settings with a result, no results and changing draft controls', async () => {
  const ui = shortcutPanel({invoke: async () => ({bindings:[], diagnostics:[]})});
  await ui.reload();
  const dialog = ui.get('settings'), close = ui.get('settings form button');
  const press = (target, extra) => dialog.send('keydown', {target, key:'Tab', ...extra});
  function check(last) {
    assert.equal(press(last, {ctrlKey:true}).defaultPrevented, undefined);
    assert.equal(press(last).defaultPrevented, true);
    assert.equal(ui.doc.activeElement, close);
    assert.equal(press(close, {key:'ISOLeftTab'}).defaultPrevented, true);
    assert.equal(ui.doc.activeElement, last);
  }
  const selected = ui.get('settings-list').children.at(-1).children[2];
  selected.focus();
  check(selected);
  ui.search('no matches');
  check(ui.lookup);
  ui.search('');
  configure(ui, 'session:new');
  check(ui.get('record'));
  ui.get('back').click();
  configure(ui, 'session:next');
  check(ui.get('copy'));
  ui.get('record').click();
  assert.equal(press(ui.get('record')).defaultPrevented, true);
  assert.equal(ui.doc.activeElement, close);
});

test('a settings reload preserves the chosen Tab stop while focus is on Find by key', async () => {
  let bindings = [];
  const ui = shortcutPanel({invoke:async () => ({bindings, diagnostics:[]})});
  await ui.reload();
  const list = ui.get('settings-list');
  list.children.at(-1).children[2].focus();
  ui.lookup.focus();
  bindings = [{key:'f1', display:'F1', action:'session:new'}];
  await ui.reload();
  assert.equal(ui.doc.activeElement, ui.lookup);
  assert.equal(list.children.at(-1).children[2].tabIndex, 0);
  assert.equal(list.children[0].children[2].tabIndex, -1);
});

test('Escape in shortcut search clears the current query before returning to settings', () => {
  const ui = shortcutPanel(), dialog = ui.get('settings');
  const escape = {key:'Escape', code:'Escape', target:ui.filter};
  const press = modifiers => dialog.send('keydown', {...escape, ...modifiers});
  ui.lookup.click();
  ui.press('F8');
  ui.select('bound');
  assert.deepEqual(ui.ids, []);
  for (const guard of [{isComposing:true}, {keyCode:229}, {repeat:true}, {ctrlKey:true}, {defaultPrevented:true}]) {
    press(guard);
    ui.doc.send('keyup', {...escape});
    assert.equal(ui.filter.value, 'f8');
  }
  assert.equal(press().defaultPrevented, true);
  assert.equal(ui.filter.value, '');
  assert.deepEqual(ui.ids, ['pane:zoom','session:next','ui:command_palette']);
  assert.equal(press({repeat:true}).defaultPrevented, true);
  assert.equal(dialog.open, true);
  ui.doc.send('keyup', {...escape});
  assert.equal(press().defaultPrevented, true);
  assert.equal(dialog.open, false);
  assert.equal(ui.doc.send('keydown', {...escape, repeat:true}).defaultPrevented, true);
});

test('a held Escape leaves only the shortcut draft and never reaches the restored terminal', () => {
  const ui = shortcutPanel(), dialog = ui.get('settings');
  configure(ui, 'session:new');
  const escape = {key:'Escape', code:'Escape'};
  dialog.send('keydown', {target:ui.get('record'), ...escape});
  dialog.send('cancel');
  assert.equal(ui.get('editor').hidden, true);
  assert.equal(ui.doc.send('keydown', {...escape, repeat:true}).defaultPrevented, true);
  ui.doc.send('keyup', {...escape});
  for (const key of ['Escape', 'Enter']) {
    ui.open();
    const event = {key, code:key};
    dialog.send('keydown', {target:ui.get('settings form button'), ...event});
    dialog.close();
    dialog.send('close');
    assert.equal(ui.doc.send('keydown', {...event, repeat:true}).defaultPrevented, true);
    ui.doc.send('keyup', {...event});
    assert.equal(ui.doc.send('keydown', {...event}).defaultPrevented, undefined);
  }
});

test('IME keys cannot clear the shortcut query or open a draft on a GTK modifier release', () => {
  for (const key of ['Escape', 'Enter']) for (const defaultPrevented of [false, true]) {
    const ui = shortcutPanel(), dialog = ui.get('settings');
    ui.search('tab');
    ui.filter.send('compositionstart');
    dialog.send('keydown', {key:'Process', code:key, target:ui.filter, isComposing:true, shiftKey:true, defaultPrevented});
    ui.filter.send('compositionend', {data:''});
    assert.equal(dialog.send('cancel').defaultPrevented, true);
    ui.filter.send('keyup', {key:'Shift'});
    ui.doc.send('keyup', {key:'Shift', code:'ShiftLeft'});
    const event = {key, code:key, target:ui.filter, repeat:false};
    assert.equal(ui.doc.send('keydown', {...event}).defaultPrevented, true);
    ui.doc.send('keyup', {...event});
    assert.equal(ui.doc.send('keydown', {...event}).defaultPrevented, undefined);
  }
});

test('canceling a shortcut recording protects the draft until Escape comes back up', () => {
  const ui = shortcutPanel(), dialog = ui.get('settings'), record = ui.get('record');
  configure(ui, 'session:new');
  record.click();
  const escape = {key:'Escape', code:'Escape', target:record};
  const canceled = dialog.send('keydown', {...escape, defaultPrevented:true, shiftKey:true});
  record.send('keydown', canceled);
  assert.equal(record.getAttribute('aria-pressed'), 'false');
  ui.doc.send('keyup', {key:'Shift', code:'ShiftLeft'});
  assert.equal(ui.doc.send('keydown', {...escape, repeat:false}).defaultPrevented, true);
  assert.equal(ui.get('editor').hidden, false);
  ui.doc.send('keyup', {...escape});
  assert.equal(ui.doc.send('keydown', {...escape}).defaultPrevented, undefined);
});

test('holding Enter to arm a shortcut capture keeps it ready for the next key', () => {
  const ui = shortcutPanel(), dialog = ui.get('settings');
  for (const button of [ui.lookup, ui.get('record')]) {
    if (button !== ui.lookup) configure(ui, 'session:new');
    button.focus();
    const event = {key:'Enter', code:'Enter', target:button};
    dialog.send('keydown', {...event});
    button.click();
    const repeat = dialog.send('keydown', {...event, repeat:true});
    button.send('keydown', repeat);
    assert.equal(button.getAttribute('aria-pressed'), 'true');
    dialog.send('keyup', {...event});
    ui.doc.send('keyup', {...event});
    button.send('keydown', {key:'F8', code:'F8'});
    assert.equal(button.getAttribute('aria-pressed'), 'false');
    if (button === ui.lookup) {
      assert.equal(ui.filter.value, 'f8');
      ui.search('');
    } else assert.equal(ui.get('preview').textContent, '"f8" = "session:new"');
  }
});

test('shortcut results page by visible height and returning from a draft restores focus', () => {
  const ui = shortcutPanel(), dialog = ui.get('settings'), list = ui.get('settings-list');
  const buttons = list.children.map(row => row.children[2]);
  const navigate = (target, key, extra = {}) => dialog.send('keydown', {target, key, ...extra});
  list.clientHeight = 64;
  list.children.forEach((row, i) => { row.offsetTop = [0, 24, 60, 120, 168][i]; });
  assert.deepEqual(buttons.map(b => b.tabIndex), [0, -1, -1, -1, -1]);
  assert.equal(navigate(ui.filter, 'Home').defaultPrevented, undefined);
  navigate(ui.filter, 'ArrowDown');
  assert.equal(ui.doc.activeElement, buttons[0]);
  navigate(buttons[0], 'PageDown');
  assert.equal(ui.doc.activeElement, buttons[2]);
  buttons[2].send('focus');
  assert.deepEqual(buttons.map(b => b.tabIndex), [-1, -1, 0, -1, -1]);
  navigate(buttons[2], 'End');
  assert.equal(ui.doc.activeElement, buttons.at(-1));
  ui.search('new tab');
  assert.equal(list.children[0].children[2], buttons[2]);
  buttons[0].click();
  assert.equal(ui.get('editor').hidden, true);
  navigate(ui.filter, 'Enter', {code:'Enter'});
  assert.equal(ui.doc.activeElement, ui.get('record'));
  assert.equal(navigate(ui.get('record'), 'Enter', {code:'Enter'}).defaultPrevented, true);
  dialog.send('keyup', {code:'Enter'});
  assert.equal(dialog.send('cancel').defaultPrevented, true);
  assert.equal(ui.doc.activeElement, list.children[0].children[2]);
  assert.equal(ui.filter.value, 'new tab');
  let selected = false;
  ui.filter.select = () => { selected = true; };
  navigate(ui.doc.activeElement, 'f', {ctrlKey:true});
  assert.ok(selected);
  assert.equal(ui.doc.activeElement, ui.filter);
});

test('GTK can identify a modified Tab by code while plain Shift+Tab keeps native navigation', () => {
  const ui = shortcutPanel({bindings:[{key:'ctrl+shift+tab', display:'Ctrl+Shift+Tab', action:'session:next'}]});
  const tab = {code:'Tab', shiftKey:true};
  ui.lookup.click();
  assert.equal(ui.press('Unidentified', tab).defaultPrevented, undefined);
  ui.lookup.click();
  assert.equal(ui.press('Unidentified', {...tab, ctrlKey:true}).defaultPrevented, true);
  assert.deepEqual(ui.ids, ['session:next']);
  configure(ui, 'session:next');
  const record = ui.get('record');
  record.click();
  record.send('keydown', {key:'Unidentified', ...tab, ctrlKey:true});
  assert.equal(ui.get('preview').textContent, '"ctrl+shift+tab" = "session:next"');
});

test('removing the last binding during Unbind requires a new choice before copying', async () => {
  let bindings = [{key:'f1', display:'F1', action:'session:new'}], copies = 0;
  const ui = shortcutPanel({invoke:async command => {
    if (command === 'read_shortcut_settings') return {bindings, diagnostics:[]};
    copies++;
    throw Error('clipboard busy');
  }});
  await ui.reload();
  configure(ui, 'session:new');
  ui.get('unbind').checked = true;
  ui.get('unbind').send('change');
  ui.get('copy').focus();
  bindings = [];
  await ui.reload();
  assert.equal(ui.doc.activeElement, ui.get('record'));
  ui.get('copy').click();
  assert.equal(copies, 0);
  assert.equal(ui.get('preview').textContent, '');
  assert.equal(ui.get('key').disabled, true);
  const record = ui.get('record');
  record.click();
  record.send('keydown', {key:'a'});
  assert.match(ui.get('conflict').textContent, /typing/);
  ui.get('copy').click();
  ui.get('copy').click();
  await new Promise(setImmediate);
  assert.equal(copies, 1);
  assert.match(ui.get('feedback').textContent, /manually/);
  assert.equal(ui.get('copy').disabled, false);
});

test('palette ranks each eligible row once, preserving ties and live binding changes',()=>{
  const rows = Array.from({length:120},(_,i)=>({id:'view:'+i,label:'View '+i+' logs'}));
  const calls = new Map();
  let bound = 37;
  const keys = action=>{
    calls.set(action,(calls.get(action)??0)+1);
    return action===rows[bound]?['Logs']:[];
  };
  const result=paletteMatches('logs',rows,keys);
  assert.deepEqual(result,[rows[37],...rows.filter(row=>row!==rows[37])]);
  assert.equal(calls.size,rows.length);
  assert.ok([...calls.values()].every(count=>count===1));
  bound=2;
  assert.equal(paletteMatches('logs',rows,keys)[0],rows[2]);
  assert.equal(paletteMatches('>view:1',rows,keys)[0],rows[1]);
  assert.deepEqual(paletteMatches('#view:1',rows,keys,{'#':()=>[]}),[]);
});

test('wallpaper scope lists only the catalog and matches English, Chinese and exact aliases without fuzzy fallthrough',()=>{
 const scenes=WALLPAPER_SCENES.map(s=>({id:'wallpaper:'+s.id,label:`Wallpaper · ${s.name} · ${s.chinese}`}));
 const controls=['toggle','motion','next','previous','show','hide'].map(id=>({id:'wallpaper:'+id,label:'Wallpaper '+id}));
 const unrelated={id:'terminal:clear',label:'Wallpaper rainy unknown label'};
 const actions=[unrelated,...controls,...scenes];
 const match=q=>paletteMatches(q,actions,()=>[],{'#':()=>[{label:'Rain'}]}).map(a=>a.id);
 assert.equal(scenes.length,12);
 for(const q of ['wallpaper:','壁纸：','> WALLPAPER:   '])assert.deepEqual(match(q),scenes.map(s=>s.id),q);
 for(const scene of WALLPAPER_SCENES){
  for(const name of scene.names){
   for(const q of [name,'wallpaper: '+name,'壁纸：'+name])assert.deepEqual(match(q),['wallpaper:'+scene.id],q);
  }
  assert.deepEqual(match(scene.name.toUpperCase()),['wallpaper:'+scene.id]);
 }
 assert.deepEqual(match('wallpaper:AuR'),['wallpaper:aura','wallpaper:aurora']);
 assert.deepEqual(match('wallpaper:ora'),['wallpaper:aurora']);
 assert.deepEqual(match('壁纸：花'),['wallpaper:sakura']);
 assert.deepEqual(match('壁纸：海'),['wallpaper:ocean']);
 for(const id of ['toggle','motion','next','previous','show','hide'])assert.deepEqual(match('WALLPAPER: '+id),['wallpaper:'+id]);
 for(const q of ['wallpaper:unknown','壁纸：没有','wallpaper:rain nope','wallpaper:hide-all','wallpaper:aurora;clear'])assert.deepEqual(match(q),[],q);
 assert.equal(wallpaperQuery('unrelated command'),null);
 assert.equal(paletteMatches('#Rain',actions,()=>[],{'#':()=>[{label:'Rain'}]})[0].label,'Rain','tab scope remains literal');
});

test('named wallpaper activation keeps IME, cancel, availability and held-key ownership without starting any action on search',()=>{
 let changes=[],enabled=true;
 const actions=WALLPAPER_SCENES.map(s=>({id:'wallpaper:'+s.id,label:`Wallpaper · ${s.name} · ${s.chinese}`,
  enabled:()=>enabled,run:()=>changes.push(s.id)}));
 const ui=palette(actions);
 ui.search('壁纸：极光');assert.equal(ui.buttons.length,1);assert.deepEqual(changes,[]);
 ui.query.send('compositionstart');ui.enter();ui.buttons[0].click();assert.deepEqual(changes,[]);
 ui.query.send('compositionend',{data:'极光'});
 ui.setComposing(true);ui.enter();assert.deepEqual(changes,[]);ui.setComposing(false);
 ui.dialog.send('keydown',{key:'Escape',target:ui.query});assert.deepEqual(changes,[]);
 ui.doc.querySelector('#command-palette-open').click();ui.search('wallpaper:aurora');
 enabled=false;ui.shell.refreshAvailability();ui.enter();assert.deepEqual(changes,[]);
 enabled=true;ui.shell.refreshAvailability();ui.enter();assert.deepEqual(changes,['aurora']);
 assert.equal(ui.press('Enter',{repeat:true}).defaultPrevented,true);
 assert.deepEqual(changes,['aurora']);
 assert(ui.shell.shortcuts().every(row=>row.keys.length===0||row.id==='ui:command_palette'));
});

test('current wallpaper detail updates while hidden and show/hide Chinese names stay distinct from toggle',()=>{
 let selected='winter',visible=false,show=0,hide=0,toggle=0;
 const action={id:'wallpaper:winter',label:'Wallpaper · Winter · 冬雪',
  paletteDetail:()=>selected==='winter'?'Current · 当前'+(visible?'':' · Hidden / 已隐藏'):'',run(){}};
 const ui=palette([action,{id:'wallpaper:show',label:'Show wallpaper',run(){show++;}},
  {id:'wallpaper:hide',label:'Hide wallpaper',run(){hide++;}},
  {id:'wallpaper:toggle',label:'Toggle workspace wallpaper',run(){toggle++;}}]);
 ui.search('wallpaper:winter');
 const hint=ui.buttons[0].children[0].children[0];
 assert.match(hint.textContent,/Current.*Hidden/);
 visible=true;ui.shell.refreshAvailability();assert.equal(hint.textContent,'Current · 当前');
 selected='aurora';ui.shell.refreshAvailability();assert.equal(hint.hidden,true);
 ui.search('显示壁纸');ui.enter();assert.equal(show,1);assert.equal(toggle,0);
 ui.doc.querySelector('#command-palette-open').click();ui.search('隐藏壁纸');ui.enter();assert.equal(hide,1);assert.equal(toggle,0);
});
