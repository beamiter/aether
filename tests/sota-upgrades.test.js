import test from 'node:test';
import assert from 'node:assert/strict';
import {installTerminalClipboard} from '../web/terminal-clipboard.js';
import {createPalettePainter} from '../web/palette-raster.js';
import {createSshPollController} from '../web/ssh-poll-controller.js';
import {dividerOffsetCss, dividerShare, splitShareAriaText} from '../web/split-divider.js';
import {installQuickSelect} from '../web/quick-select.js';
import {installCommandTimeline} from '../web/command-timeline.js';

const tick = () => new Promise(resolve => setImmediate(resolve));

test('disabled OSC52 terminal clipboard performs zero idle interval IPCs until boundary changes', async () => {
  const elements = new Map(), events = new Map(), requests = [];
  const el = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        checked: false, handlers: {}, textContent: '',
        addEventListener(name, fn) { this.handlers[name] = fn; },
        showModal() { this.open = true; },
        close() { this.open = false; },
      });
    }
    return elements.get(id);
  };
  let intervalFn;
  let owner = {session: 'a'.repeat(32), epoch: 1, generation: 1};
  const document = {
    querySelector: el, hidden: false, hasFocus: () => true,
    addEventListener(name, fn) { events.set(name, fn); },
  };
  const controller = installTerminalClipboard(document, {
    invoke: async (name, args) => {
      if (name === 'begin_terminal_clipboard_scope') return 'f'.repeat(32);
      requests.push(args);
      return false;
    },
    getOwner: () => owner,
    canWrite: () => true,
    storage: {getItem: () => null, setItem() {}},
    windowEvents: {addEventListener(name, fn) { events.set(name, fn); }},
    interval: fn => { intervalFn = fn; },
  });
  await tick();
  assert.equal(requests.length, 1, 'initial boundary sync runs once');

  for (let i = 0; i < 10; i++) {
    intervalFn();
    await tick();
  }
  assert.equal(requests.length, 1, 'idle interval ticks skip IPC while disabled and unchanged');

  owner = {...owner, generation: 2};
  controller.updateOwner();
  await tick();
  assert.equal(requests.length, 2, 'owner boundary change still refreshes immediately');
});

test('palette raster painter invalidates cached stamps when font or cell size changes', () => {
  const paintPalette = createPalettePainter();
  const document = {
    documentElement: {lang: 'en'},
    fonts: {status: 'loaded', addEventListener() {}},
  };
  const canvas = {ownerDocument: document};
  const cell = {text: 'A', width: 1, style: 0, foreground: '#ffffff', background: '#000000'};
  const frame = {cols: 2, rows: [[cell, cell]]};
  const damage = [{y: 0, first: 0, last: 2}];
  let draws = 0;
  const drawTiles = tiles => {
    draws += tiles.length;
    const width = 12, height = 24;
    const data = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < data.length; i += 4) data[i + 3] = 255;
    return {
      source: {width, height},
      texture: {getImageData: () => ({data})},
      width, height, columns: 1, positions: [0],
    };
  };
  const g = {
    font: '18px monospace',
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    direction: 'ltr',
    textAlign: 'start',
    createImageData: (w, h) => ({width: w, height: h, data: new Uint8ClampedArray(w * h * 4)}),
    putImageData() {},
  };
  const atlas = {
    slots: new Uint16Array([1, 1]),
    tiles: [{key: 'A', cell}],
    width: 12,
    height: 24,
  };

  assert.equal(paintPalette(canvas, g, frame, damage, atlas, 1, drawTiles), false, 'first paint warms atlas metadata');
  assert.equal(paintPalette(canvas, g, frame, damage, atlas, 1, drawTiles), true, 'second paint captures stamps');
  assert.equal(draws, 1);

  g.font = '24px monospace';
  assert.equal(
    paintPalette(canvas, g, frame, damage, {...atlas, width: 16, height: 32}, 1, drawTiles),
    false,
    'font and cell-size change invalidates stale stamps instead of reusing old pixel geometry',
  );
});

test('SSH poll controller chains bursts, boosts input echoes, and throttles hidden idle ticks', () => {
  const scheduled = [];
  let hidden = false;
  let nextId = 1;
  const poller = createSshPollController({
    setTimeout: (fn, ms) => {
      const id = nextId++;
      scheduled.push({id, fn, ms, canceled: false});
      return id;
    },
    clearTimeout: id => {
      const item = scheduled.find(entry => entry.id === id);
      if (item) item.canceled = true;
    },
    isHidden: () => hidden,
    burstDelayMs: 12,
    echoDelayMs: 6,
    hiddenSkipTicks: 3,
  });

  let polls = 0;
  const poll = () => { polls++; };

  // Burst chaining when SSH update arrives and PTY is not drained.
  poller.afterPoll({isSshBatch: true, hadUpdate: true, drained: false, poll});
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 12);
  scheduled[0].fn();
  assert.equal(polls, 1);

  // Input-triggered echo boost.
  poller.noteInput({isSshBatch: true, poll});
  assert.equal(scheduled.length, 2);
  assert.equal(scheduled[1].ms, 6);
  scheduled[1].fn();
  assert.equal(polls, 2);

  // Hidden idle tick throttling (skips 3 of 4 ticks, runs on 4th).
  hidden = true;
  assert.equal(poller.shouldRunTick({isSshBatch: true, hasPendingAck: false}), false);
  assert.equal(poller.shouldRunTick({isSshBatch: true, hasPendingAck: false}), false);
  assert.equal(poller.shouldRunTick({isSshBatch: true, hasPendingAck: false}), false);
  assert.equal(poller.shouldRunTick({isSshBatch: true, hasPendingAck: false}), true);
  // Pending ACK is never throttled even while hidden.
  assert.equal(poller.shouldRunTick({isSshBatch: true, hasPendingAck: true}), true);

  // Visibility restore polls immediately.
  hidden = false;
  poller.onVisibilityChange({isSshBatch: true, poll});
  assert.equal(polls, 3);

  // Reset cancels pending burst timers.
  poller.afterPoll({isSshBatch: true, hadUpdate: true, drained: false, poll});
  poller.reset();
  assert.equal(scheduled.at(-1).canceled, true);
});

test('split divider helpers compute clamped shares, offsets, and aria labels', () => {
  assert.equal(dividerOffsetCss(50), 'calc(50% + 0.00px)');
  assert.equal(splitShareAriaText(40, false), '40% left, 60% right');
  assert.equal(splitShareAriaText(35, true), '35% top, 65% bottom');
  assert.equal(dividerShare({clientX: 250}, {rows: false, origin: 200, span: 500, initial: 50}), 60);
  assert.equal(dividerShare({clientX: 9999}, {rows: false, origin: 200, span: 500, initial: 50}), 90);
  assert.equal(dividerShare({clientY: 100}, {rows: true, branch: {}, origin: 200, span: 1000, initial: 500}), 400);
});

test('Quick Select supports multi-token space-separated filtering', async () => {
  const elements = new Map();
  const makeEl = () => ({
    value: '', disabled: false, textContent: '', children: [], handlers: {}, attrs: new Map(),
    addEventListener(name, fn) { this.handlers[name] = fn; },
    setAttribute(name, value) { this.attrs.set(name, String(value)); },
    removeAttribute(name) { this.attrs.delete(name); },
    replaceChildren(...items) { this.children = items; },
    append(...items) { this.children.push(...items); },
    scrollIntoView() {},
    focus() {},
    select() {},
    showModal() { this.open = true; },
    close() { this.open = false; },
  });
  const el = selector => {
    if (!elements.has(selector)) elements.set(selector, makeEl());
    return elements.get(selector);
  };
  const owner = {session: 'a'.repeat(32), epoch: 1, generation: 1};
  const document = {querySelector: el, createElement: makeEl, addEventListener() {}};
  const panel = installQuickSelect(document, {
    getOwner: () => owner,
    capture: () => ({owner}),
    scan: async () => ({
      scanned: 1,
      limited: false,
      items: [
        {kind: 'Path', value: '/home/yj/projects/aether/Cargo.toml', sequence: '1'},
        {kind: 'URL', value: 'https://example.test:8080/api', sequence: '1'},
        {kind: 'Path', value: '/home/yj/projects/aether/README.md', sequence: '1'},
      ],
    }),
    copy: async () => {},
    report() {},
    restore() {},
  });
  await panel.open();
  assert.equal(el('#quick-select-items').children.length, 3);

  el('#quick-select-query').value = 'path cargo';
  el('#quick-select-query').handlers.input();
  assert.equal(el('#quick-select-items').children.length, 1);
  assert.equal(el('#quick-select-detail').textContent, '/home/yj/projects/aether/Cargo.toml');
});

test('command timeline brackets jump directly between failed commands', () => {
  const handlers = {};
  const marks = [];
  const rail = {
    hidden: false, tabIndex: -1, attrs: new Map(),
    addEventListener(name, fn) { handlers[name] = fn; },
    setAttribute(name, value) { this.attrs.set(name, String(value)); },
    replaceChildren(...children) { marks.length = 0; marks.push(...children); },
  };
  const tip = {hidden: true, textContent: ''};
  const document = {
    querySelector: sel => (sel === '#block-timeline' ? rail : tip),
    createElement: () => ({dataset: {}, classList: {toggle() {}}, setAttribute() {}}),
  };
  const chosen = [];
  const timeline = installCommandTimeline(document, {
    choose: row => chosen.push(row.sequence),
    goLive() {},
    review() {},
  });
  const rows = [
    {sequence: 1, failed: false, record: {exit: 0, command: 'ok1'}},
    {sequence: 2, failed: true, record: {exit: 1, command: 'fail1'}},
    {sequence: 3, failed: false, record: {exit: 0, command: 'ok2'}},
    {sequence: 4, failed: true, record: {exit: 2, command: 'fail2'}},
  ];
  timeline.update(rows, rows[0], new Set(), true);
  handlers.keydown({key: ']', preventDefault() {}});
  assert.deepEqual(chosen, [2]);

  timeline.update(rows, rows[1], new Set(), true);
  handlers.keydown({key: ']', preventDefault() {}});
  assert.deepEqual(chosen, [2, 4]);

  timeline.update(rows, rows[3], new Set(), true);
  handlers.keydown({key: '[', preventDefault() {}});
  assert.deepEqual(chosen, [2, 4, 2]);
});

test('Workspace API chat exposes fenced language tags and secondary command follow-up chips', async () => {
  const {installWorkspaceChat} = await import('../web/workspace-chat.js');
  const {workspaceView} = await import('../web/workspace-views.js');
  const elements = new Map();
  const makeEl = () => ({
    value: '', checked: false, disabled: false, hidden: true, open: false, textContent: '',
    className: '', dataset: {}, children: [], handlers: {}, options: [],
    addEventListener(name, fn) { this.handlers[name] = fn; },
    dispatchEvent(ev) { this.handlers[ev.type]?.(ev); },
    replaceChildren(...items) { this.children = items; },
    append(...items) { this.children.push(...items); },
    focus() {},
    setAttribute() {},
    removeAttribute() {},
    classList: {add() {}, remove() {}, toggle() {}},
    scrollIntoView() {},
    scrollTop: 0,
  });
  const byId = id => {
    if (!elements.has(id)) elements.set(id, makeEl());
    return elements.get(id);
  };
  const document = {
    hidden: false,
    getElementById: byId,
    querySelector: sel => byId(sel.replace(/^#/, '')),
    createElement: () => makeEl(),
    addEventListener() {},
    dispatchEvent() {},
    defaultView: {addEventListener() {}},
  };
  const identity = {conversation: 'jterm:api:sota', generation: 1};
  const preview = {
    review_id: '11111111-2222-4333-8444-555555555555',
    command: 'cargo test',
    exit: 101,
    output: 'error[E0425]: cannot find value\nline 2',
    truncated: false,
    redacted: false,
  };
  installWorkspaceChat(document, async (_cmd, {request, action}) => {
    if (action.operation === 'open') {
      return {
        request,
        value: {
          kind: 'chat',
          chat: {
            identity,
            title: 'T',
            archived: false,
            background_supported: true,
            terminal_context: false,
            revision: '1',
            draft_revision: '0',
            draft: '',
            turns: [{role: 'user', text: 'help'}, {role: 'assistant', text: 'Run this:\n```bash\ncargo test\n```'}],
            has_older: false,
            job: null,
          },
        },
      };
    }
    if (action.operation === 'create') {
      return {
        request,
        value: {
          kind: 'chat',
          chat: {
            identity: {conversation: 'jterm:api:sota-block', generation: 1},
            title: 'T2',
            archived: false,
            background_supported: true,
            terminal_context: false,
            revision: '1',
            draft_revision: '0',
            draft: '',
            turns: [],
            has_older: false,
            job: null,
            block_preview: preview,
          },
        },
      };
    }
    if (action.operation === 'detach') return {request, value: {kind: 'ack'}};
    return {request, value: {kind: 'catalog', rows: [], next_before: null}};
  });
  await workspaceView(document, 'Api').open(identity.conversation, 0);
  await tick();
  const historyChildren = byId('chat-history').children;
  assert.equal(historyChildren.length, 2);
  const headingButtons = historyChildren[1].children[0].children;
  assert.ok(headingButtons.some(btn => btn.textContent === 'Copy code (bash)'), 'fenced language tag shown on Copy code button');

  await workspaceView(document, 'Api').open(null, 0, null, preview);
  await tick();
  assert.equal(byId('chat-block-suggest').textContent, 'Why did this command fail?');
  assert.equal(byId('chat-block-suggest-secondary').textContent, 'Suggest a fix.');
  assert.equal(byId('chat-block-suggest-secondary').hidden, false);
  byId('chat-block-suggest-secondary').handlers.click();
  assert.equal(byId('chat-draft').value, 'Suggest a fix.');
});

test('command palette ranks exact, prefix, and word-boundary matches ahead of loose matches', async () => {
  const {paletteMatches} = await import('../web/terminal-shell.js');
  const actions = [
    {label: 'Add tab to split'},
    {label: 'Equalize split sizes'},
    {label: 'Split right'},
    {label: 'Split'},
  ];
  const ranked = paletteMatches('split', actions, () => []);
  assert.deepEqual(
    ranked.map(a => a.label),
    ['Split', 'Split right', 'Add tab to split', 'Equalize split sizes'],
  );
});

test('workspace persistence encodes and decodes nested split trees losslessly', async () => {
  const {encodeWorkspaceTree, decodeWorkspaceTree} = await import('../web/workspace-persistence.js');
  const tree = {arrangement: 'columns', share: 600, first: {epoch: 1}, second: {arrangement: 'rows', share: 400, first: {epoch: 2}, second: {epoch: 3}}};
  const ids = new Map([[1, 'v1'], [2, 'v2'], [3, 'v3']]);
  const encoded = encodeWorkspaceTree(tree, ids);
  assert.deepEqual(encoded, {
    arrangement: 'columns', share: 600,
    first: {viewId: 'v1'},
    second: {arrangement: 'rows', share: 400, first: {viewId: 'v2'}, second: {viewId: 'v3'}},
  });
  const runtime = new Map([['v1', 1], ['v2', 2], ['v3', 3]]);
  assert.deepEqual(decodeWorkspaceTree(encoded, runtime), tree);
});
