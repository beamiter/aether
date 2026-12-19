import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {installBrowserTerminal, terminalOwner, validTerminalText} from '../web/browser-workspace/browser-terminal.js';
import {acceptFull, acceptUpdate} from '../web/frames.js';

const full = () => ({...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json', import.meta.url))), session: 'a'.repeat(32)});
const result = (status, body) => ({status, ok: status >= 200 && status < 300, json: async () => body});
const turn = () => new Promise(resolve => setImmediate(resolve));
class Element {
  constructor() { this.listeners = new Map(); this.value = ''; this.hidden = false; this.disabled = false; this.textContent = ''; this.width = 0; this.height = 0; this.clears = 0; }
  addEventListener(type, callback) { const list = this.listeners.get(type) ?? []; list.push(callback); this.listeners.set(type, list); }
  removeEventListener(type, callback) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(x => x !== callback)); }
  async emit(type, data = {}) { const event = {defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...data}; for (const callback of [...(this.listeners.get(type) ?? [])]) await callback(event); return event; }
  focus() { this.focused = true; }
  getContext() { return {clearRect: () => this.clears++}; }
}
function fixture(override, options = {}) {
  const elements = new Map();
  const document = new Element(); document.hidden = false; document.defaultView = new Element();
  document.getElementById = id => { if (!elements.has(id)) elements.set(id, new Element()); return elements.get(id); };
  const get = id => document.getElementById('browser-terminal-' + id);
  get('rows').value = '24'; get('cols').value = '80';
  const calls = [], painted = []; let unauthorized = 0, discarded = 0;
  const request = async (url, options) => {
    const body = JSON.parse(options.body); calls.push({url, options, body});
    const custom = await override?.(url, body);
    if (custom) return custom;
    return result(200, url.endsWith('/attach') ? {view: 'view-1', frame: full()}
      : body.operation === 'poll' ? {kind: 'polled', update: {frame: null, writable: true, status: 'Running', finished: false}}
      : {kind: 'receipt'});
  };
  const controller = installBrowserTerminal(document, {grant: 'g'.repeat(43), request,
    unauthorized: () => unauthorized++, discard: () => discarded++, ...options}, {
    acceptFull, acceptUpdate, clearPaint() {}, paint(_canvas, frame) { painted.push(frame); },
  });
  return {controller, document, get, calls, painted, get unauthorized() { return unauthorized; }, get discarded() { return discarded; }};
}

test('native identity and text bounds are enforced', () => {
  assert.equal(terminalOwner(full()).session, 'a'.repeat(32));
  assert.throws(() => terminalOwner({...full(), epoch: 0}));
  assert.throws(() => terminalOwner({...full(), session: 'foreign'}));
  assert.equal(validTerminalText('界'.repeat(1365)), true);
  assert.equal(validTerminalText('界'.repeat(1366)), false);
});

test('explicit attach paints native frame, ACKs before input, and assigns contiguous sequences', async t => {
  // Hold the periodic poll until the two input receipts have been checked.
  t.mock.timers.enable({apis: ['setTimeout']});
  const f = fixture(); assert.equal(f.calls.length, 0);
  await f.get('attach').emit('click');
  assert.equal(f.painted.length, 1);
  assert.deepEqual(f.calls.slice(1).map(c => c.body.operation), ['ack', 'poll']);
  assert.equal(f.get('input').disabled, false);
  await f.get('input').emit('keydown', {key: 'Enter'}); await turn();
  await f.get('input').emit('keydown', {key: 'x'});
  await f.get('input').emit('input', {data: 'x', inputType: 'insertText'}); await turn();
  const operations = f.calls.slice(1).map(c => c.body);
  assert.deepEqual(operations.map(x => x.sequence), [1, 2, 3, 4]);
  assert.equal(operations[2].name, 'Enter'); assert.equal(operations[3].text, 'x');
  t.mock.timers.tick(150); await turn();
  assert.equal(f.calls[5].body.operation, 'poll');
  assert.equal(f.calls[5].body.sequence, 5);
  for (const call of f.calls) assert.equal(call.options.headers['X-Aether-Terminal-Grant'], 'g'.repeat(43));
  f.controller.reset(); await turn();
});

test('detach prevents reattach until receipt; pagehide clears canvas and removes old listeners', async () => {
  let finish;
  const f = fixture((_url, body) => body.operation === 'detach' ? new Promise(resolve => { finish = resolve; }) : null);
  await f.get('attach').emit('click');
  const pending = f.get('detach').emit('click'); await turn();
  assert.equal(f.get('attach').disabled, true);
  const count = f.calls.length; await f.get('attach').emit('click'); assert.equal(f.calls.length, count);
  finish(result(200, {kind: 'receipt'})); await pending;
  assert.equal(f.get('attach').disabled, false);
  await f.get('attach').emit('click');
  await f.document.defaultView.emit('pagehide'); await turn();
  assert.equal(f.get('canvas').hidden, true); assert.equal(f.get('input').disabled, true);
  assert.equal(f.get('input').listeners.get('keydown').length, 0);
  finish(result(200, {kind: 'receipt'}));
});

test('paste requires review, resize is explicit, unauthorized lease clears output and access', async () => {
  let denied = false;
  const f = fixture((_url, body) => denied && body.operation === 'resize' ? result(401) : null);
  await f.get('attach').emit('click');
  await f.get('input').emit('paste', {clipboardData: {getData: () => 'review me\n'}});
  assert.equal(f.calls.some(c => c.body.operation === 'paste'), false);
  await f.get('paste-confirm').emit('click'); await turn();
  assert.equal(f.calls.find(c => c.body.operation === 'paste').body.text, 'review me\n');
  f.get('cols').value = '100'; await f.get('resize').emit('click'); await turn();
  assert.equal(f.calls.find(c => c.body.operation === 'resize').body.cols, 100);
  denied = true; await f.get('resize').emit('click'); await turn(); await turn();
  assert.equal(f.get('canvas').hidden, true); assert.equal(f.unauthorized, 1);
  f.controller.reset();
});

test('uncertain input is never replayed and invalid native frame never enables typing', async () => {
  let keys = 0;
  const f = fixture((_url, body) => { if (body.operation === 'key') { keys++; throw Error('lost response'); } return null; });
  await f.get('attach').emit('click'); await f.get('input').emit('keydown', {key: 'Enter'}); await turn();
  assert.equal(keys, 1); assert.equal(f.get('input').disabled, true); assert.equal(f.get('canvas').hidden, true);
  f.controller.reset();
  const bad = fixture(url => url.endsWith('/attach') ? result(200, {view: 'view-1', frame: {...full(), cursor_col: 9999}}) : null);
  await bad.get('attach').emit('click'); await turn();
  assert.equal(bad.get('input').disabled, true); assert.equal(bad.get('canvas').hidden, true); bad.controller.reset();
});

test('lost first Enter receipt fail-stops a second queued Enter before dispatch and detaches once', async () => {
  let keys = 0;
  const f = fixture((_url, body) => {
    if (body.operation === 'key') { keys++; throw Error('response lost after host accepted Enter'); }
    return null;
  });
  await f.get('attach').emit('click');
  const first = f.get('input').emit('keydown', {key: 'Enter'});
  const second = f.get('input').emit('keydown', {key: 'Enter'});
  await Promise.all([first, second]); await turn(); await turn();
  assert.equal(keys, 1);
  assert.equal(f.calls.filter(call => call.body.operation === 'detach').length, 1);
  assert.equal(f.get('input').disabled, true);
  assert.equal(f.get('canvas').hidden, true);
  f.controller.reset(); await turn();
});

test('a queued key cannot overtake ACK for a frame received by an in-flight poll', async () => {
  let polls = 0, finish, started;
  const waiting = new Promise(resolve => { started = resolve; });
  const f = fixture((_url, body) => {
    if (body.operation === 'poll' && ++polls === 2) {
      started(); return new Promise(resolve => { finish = resolve; });
    }
    return null;
  });
  await f.get('attach').emit('click'); await waiting;
  await f.get('input').emit('keydown', {key: 'Enter'}); await turn();
  assert.equal(f.calls.some(call => call.body.operation === 'key'), false);
  const frame = full(); frame.revision++;
  finish(result(200, {kind: 'polled', update: {frame: {kind: 'snapshot', frame}, writable: true, status: 'Running', finished: false}}));
  await turn(); await turn();
  assert.deepEqual(f.calls.slice(1).map(call => call.body.operation), ['ack', 'poll', 'poll', 'ack', 'key']);
  assert.deepEqual(f.calls.slice(1).map(call => call.body.sequence), [1, 2, 3, 4, 5]);
  f.controller.reset(); await turn();
});

test('lost initial ACK receipt finalizes attachment and schedules only one best-effort detach', async () => {
  const f = fixture((_url, body) => {
    if (body.operation === 'ack') throw Error('lost initial ACK response');
    return null;
  });
  await f.get('attach').emit('click'); await turn(); await turn();
  assert.equal(f.calls.filter(call => call.body.operation === 'detach').length, 1);
  assert.equal(f.calls.some(call => call.body.operation === 'poll'), false);
  assert.equal(f.get('input').disabled, true);
  assert.equal(f.get('attach').disabled, false);
  f.controller.reset();
});

test('a fresh ACK-backed lease accepts mobile insertText without keydown, including explicit reattach', async () => {
  const f = fixture();
  await f.get('attach').emit('click');
  await f.get('input').emit('input', {data: 'phone first', inputType: 'insertText'}); await turn();
  assert.equal(f.calls.filter(c => c.body.operation === 'text').length, 1);
  await f.get('detach').emit('click');
  await f.get('input').emit('input', {data: 'inactive edit', inputType: 'insertText'}); await turn();
  assert.equal(f.calls.filter(c => c.body.operation === 'text').length, 1);
  await f.get('attach').emit('click');
  await f.get('input').emit('input', {data: 'phone again', inputType: 'insertText'}); await turn();
  assert.deepEqual(f.calls.filter(c => c.body.operation === 'text').map(c => c.body.text), ['phone first', 'phone again']);
  f.controller.reset(); await turn();
});


test('project continuation sends only the reviewed selection and waits for detach before changing terminals', async () => {
  const f = fixture(undefined, {projectMode: true});
  const first = {review: 'r'.repeat(43), selector: 'a'.repeat(43)};
  const second = {review: 'r'.repeat(43), selector: 'b'.repeat(43)};
  assert.equal(f.get('attach').hidden, true);
  await f.get('attach').emit('click');
  assert.equal(f.calls.length, 0);
  assert.equal(await f.controller.continueProject(first, 'First terminal'), true);
  assert.deepEqual(f.calls[0].body, {rows: 24, cols: 80, ...first});
  assert.equal(f.get('selection').textContent, 'First terminal');
  const count = f.calls.length;
  assert.equal(await f.controller.continueProject(second, 'Second terminal'), false);
  assert.equal(f.calls.length, count);
  await f.controller.detach();
  assert.equal(await f.controller.continueProject(second, 'Second terminal'), true);
  assert.deepEqual(f.calls.findLast(call => call.url.endsWith('/attach')).body, {rows: 24, cols: 80, ...second});
  f.controller.reset(); await turn();
});

test('an in-flight attachment cannot become writable after the tab is hidden and reopened', async () => {
  let finish;
  const f = fixture(url => url.endsWith('/attach') ? new Promise(resolve => { finish = resolve; }) : null,
    {projectMode: true});
  const pending = f.controller.continueProject({review: 'r'.repeat(43), selector: 'x'.repeat(43)}, 'First terminal');
  await turn();
  f.document.hidden = true;
  await f.document.emit('visibilitychange');
  f.document.hidden = false;
  await f.document.emit('visibilitychange');
  finish(result(200, {view: 'late-view', frame: full()}));
  assert.equal(await pending, false);
  await turn();
  assert.equal(f.get('input').disabled, true);
  assert.equal(f.get('selection').hidden, true);
  assert.equal(f.painted.length, 0);
  assert.deepEqual(f.calls.slice(1).map(call => call.body), [
    {view: 'late-view', sequence: 1, operation: 'detach'},
  ]);
  f.controller.reset();
});

test('phone typing resumes after resize and refocus while a retired composition stays blocked', async () => {
  const f = fixture(undefined, {projectMode: true});
  const input = f.get('input');
  await f.controller.continueProject({review: 'r'.repeat(43), selector: 'x'.repeat(43)}, 'First terminal');
  await input.emit('blur');
  f.get('cols').value = '22';
  await f.get('resize').emit('click');
  await input.emit('focus');
  await input.emit('input', {data: 'phone-after-resize', inputType: 'insertText'});
  await turn();
  assert.deepEqual(f.calls.filter(c => c.body.operation === 'text').map(c => c.body.text), ['phone-after-resize']);

  await input.emit('compositionstart');
  await input.emit('blur');
  await input.emit('focus');
  await input.emit('compositionend', {data: 'retired'});
  await input.emit('input', {data: 'retired', inputType: 'insertText'});
  await input.emit('compositionstart');
  await input.emit('compositionend', {data: 'fresh'});
  await turn();
  assert.deepEqual(f.calls.filter(c => c.body.operation === 'text').map(c => c.body.text), ['phone-after-resize', 'fresh']);
  f.controller.reset(); await turn();
});
