import assert from 'node:assert/strict';
import {test} from 'node:test';
import {acceptsRun, readNotebookFile, copyNotebookStream, installNotebook, notebookMatches} from '../web/notebook-panel.js';

const selected = (name, bytes, size = bytes.length) => ({
  name, size, arrayBuffer: async () => Uint8Array.from(bytes).buffer,
});

test('notebook selection keeps exact UTF-8 and checks the actual bytes', async () => {
  const content = '\ufeff# Notebook\n中\n';
  assert.equal(await readNotebookFile(selected('READ.JTNB.MD', new TextEncoder().encode(content))), content);
  await assert.rejects(readNotebookFile(selected('read.md', [])), /jtnb/);
  await assert.rejects(readNotebookFile(selected('read.jtnb.md', [0xff])), /UTF-8/);
  await assert.rejects(readNotebookFile(selected('read.jtnb.md', new Uint8Array(1024 * 1024 + 1), 0)), /1 MiB/);
});

test('a partial or stopped receipt can only update the exact current notebook cell run', () => {
  const previous = {documentId: 'd', runId: 'r', cell: 1, revision: 1};
  assert.equal(acceptsRun(previous, 'd', null, 1), true);
  assert.equal(acceptsRun({...previous, revision: 2}, 'd', previous), true);
  assert.equal(acceptsRun({...previous, revision: 2}, 'other', previous), false);
  assert.equal(acceptsRun({...previous, revision: 2, cell: 2}, 'd', previous), false);
  assert.equal(acceptsRun({...previous, revision: 2, runId: 'retired'}, 'd', previous), false);
  assert.equal(acceptsRun(previous, 'd', previous), false);
});


test('native notebook copy preserves exact lane bytes including trailing LF and Unicode', async () => {
  const snapshot = {stdout: 'line α\n\n', stderr: 'err\tβ\n'};
  const calls = [];
  const invoke = async (...args) => calls.push(args);
  await copyNotebookStream(snapshot, 'stdout', invoke);
  await copyNotebookStream(snapshot, 'stderr', invoke);
  assert.deepEqual(calls, [['copy_terminal_text', {text: snapshot.stdout}], ['copy_terminal_text', {text: snapshot.stderr}]]);
});

test('native notebook copy refuses missing or mismatched lanes and propagates native failure', async () => {
  let invoked = false;
  for (const [snapshot, lane] of [[null, 'stdout'], [{stdout:'a'}, 'both'], [{stderr:null}, 'stderr']]) {
    await assert.rejects(copyNotebookStream(snapshot, lane, async () => { invoked = true; }));
  }
  assert.equal(invoked, false);
  await assert.rejects(copyNotebookStream({stdout:''}, 'stdout', async () => {throw Error('clipboard unavailable');}), /clipboard unavailable/);
});

const parts = [
  {kind: 'text', text: 'Intro · 𐐀[文]'},
  {kind: 'cell', index: 1, info: 'sh', interpreter: '/bin/sh', source: 'echo 𐐨[文] 𐐀[文]\n'},
  {kind: 'text', text: 'Next'},
  {kind: 'cell', index: 3, info: 'js', source: '𐐀[文]'},
  {kind: 'cell', index: 4, info: 'js', source: ''},
];

test('notebook source search keeps literal Unicode ranges within the requested kind of part', () => {
  const find = scope => notebookMatches(parts, '𐐀[文]', scope).hits;
  assert.deepEqual(find().map(hit => hit.part), [0, 1, 1, 3]);
  assert.deepEqual(find('code').map(hit => hit.part), [1, 1, 3]);
  assert.deepEqual(find('runnable'), [{part: 1, start: 5, end: 10}, {part: 1, start: 11, end: 16}]);
  for (const query of ['[文]echo', 'js', '/bin/sh', 'Cell 1']) assert.deepEqual(notebookMatches(parts, query).hits, []);
  assert.deepEqual(notebookMatches(parts, '').hits, [{part: 1}, {part: 3}, {part: 4}]);
  assert.deepEqual(notebookMatches(parts, '', 'runnable').hits, [{part: 1}]);
});

test('notebook search reports a limit only on seeing the first omitted result', () => {
  const exact = [{kind: 'text', text: '*'.repeat(4096)}];
  assert.equal(notebookMatches(exact, '*').truncated, false);
  const more = notebookMatches(exact.concat({kind: 'cell', source: '*'.repeat(65536)}), '*');
  assert.equal(more.truncated, true);
  assert.equal(more.hits.length, 4096);
  assert.deepEqual(more.hits.at(-1), {part: 0, start: 4095, end: 4096});
});

test('notebook literal search shares Unicode word and case rules with Files without crossing fences', () => {
  const blocks = [
    {kind:'text',text:'anX x_ 𐐀x X 𐐀.𐐨. x\u0301 x'},
    {kind:'cell',source:'x\nX (x) foo.x2 文 中文 文档 x'},
  ];
  const find = (query, matchCase=false) => notebookMatches(blocks,query,'all',{matchCase,wholeWord:true})
    .hits.map(({part,start,end}) => (blocks[part].text ?? blocks[part].source).slice(start,end));
  assert.deepEqual(find('x'), ['X','x','x','X','x','x']);
  assert.deepEqual(find('x',true), ['x','x','x','x']);
  assert.deepEqual(find('𐐀.'), ['𐐀.','𐐨.']);
  assert.deepEqual(find('文'), ['文']);
  assert.deepEqual(find('xx'), []);
});

const settle = () => new Promise(resolve => setImmediate(resolve));
async function panel(run = null, sourceParts = parts, browser = {}) {
  const requests = [], nodes = new Map();
  let focus;
  const createElement = tag => ({
    tag, children: [], dataset: {}, events: {}, files: [], writes: 0,
    set textContent(text) { this.children = [text]; this.writes++; },
    get textContent() { return this.children.map(c => typeof c === 'string' ? c : c.textContent).join(''); },
    setAttribute(key, value) { this[key] = value; },
    toggleAttribute(key, value) { this[key] = value; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; this.writes++; },
    addEventListener(type, fn) { this.events[type] = fn; },
    fire(type, event = {}) { this.events[type]({target: this, preventDefault() {}, ...event}); },
    focus() { focus = this; }, select() {}, scrollIntoView() { this.revealed = true; },
  });
  const getElementById = id => {
    if (!nodes.has(id)) nodes.set(id, createElement(id));
    return nodes.get(id);
  };
  const get = name => getElementById('notebook-' + name);
  const root = getElementById('local-notebook');
  root.open = true;
  const snapshot = {name: 'n.jtnb.md', documentId: 'A', sha256: 'hash', parts: sourceParts};
  installNotebook({getElementById, createElement, ...browser}, async (method, {request}) => {
    requests.push(request);
    if (request.action === 'inspect') return {kind: 'state', value: {document: snapshot, run}};
    if (request.action === 'poll') return {kind: 'run', value: {...run, revision: 2, stderr: 'line 2\n'}};
    if (request.action === 'open') return {kind: 'document', value: {...snapshot, documentId: 'B'}};
    if (request.action === 'close') return {kind: 'closed'};
    throw Error('Unexpected action');
  });
  await settle();
  return {get, getElementById, requests, focused: () => focus,
    key: (key, more) => root.fire('keydown', {target: get('query'), key, ...more})};
}

test('a large notebook hit spans adjacent text nodes without replacing the source or splitting a surrogate', async () => {
  const highlights = new Map();
  const rect = () => ({top: 0, left: 0, width: 20, height: 10, bottom: 10});
  const browser = {
    defaultView: {CSS: {highlights}, Highlight: class { constructor(range) { this.range = range; } }},
    createRange: () => ({
      setStart(node, offset) { this.start = node.text.slice(offset); },
      setEnd(node, offset) { this.end = node.text.slice(0, offset); },
      getBoundingClientRect: rect,
    }),
  };
  const text = 'a'.repeat(16381) + 'BC🧪JUMP' + 'b'.repeat(20000);
  const {get, getElementById} = await panel(null, [{kind: 'text', text}], browser);
  const pre = get('parts').children[0];
  pre.firstChild = pre.children.reduceRight((nextSibling, text) => ({nextSibling, text, length: text.length}), null);
  pre.getBoundingClientRect = get('find').getBoundingClientRect = rect;
  getElementById('local-notebook').closest = () => pre;
  const writes = pre.writes;
  get('query').value = 'BC🧪JUMP';
  get('query').fire('input');
  const {range} = highlights.get('notebook-current');
  assert.equal(range.start, 'BC');
  assert.equal(range.end, '🧪JUMP');
  get('query').value = '';
  get('query').fire('input');
  assert.equal(highlights.size, 0);
  assert.equal(pre.writes, writes);
  assert.equal(pre.textContent, text);
});

test('notebook search navigates without running cells, retaining exact source and IME ownership', async () => {
  const {get, requests, key, focused} = await panel();
  const query = get('query'), rendered = get('parts').children;
  assert.equal(get('matches').textContent, '3 cells');
  key('f', {ctrlKey: true});
  assert.equal(focused(), query);
  key('F3', {shiftKey: true});
  assert.equal(rendered[4].dataset.current, 'true');
  key('Enter');
  assert.equal(rendered[1].dataset.current, 'true');
  assert.equal(rendered[4].dataset.current, undefined);
  query.fire('compositionstart');
  query.value = '文';
  query.fire('input', {isComposing: true});
  key('Enter');
  assert.ok(get('next').disabled);
  assert.equal(get('matches').textContent, '1 / 3');
  query.fire('compositionend');
  assert.equal(rendered[0].children[1].tag, 'mark');
  key('Enter');
  assert.equal(rendered[0].textContent, parts[0].text);
  assert.equal(rendered[1].children[1].children[1].textContent, '文');
  assert.equal(rendered[1].children[1].textContent, parts[1].source);
  query.fire('input');
  assert.equal(get('matches').textContent, '2 / 4', 'duplicate commit did not rewind');
  get('scope').value = 'runnable';
  get('scope').fire('change');
  assert.equal(get('matches').textContent, '1 / 2');
  get('prev').fire('click');
  assert.equal(get('matches').textContent, '2 / 2');
  assert.deepEqual(requests, [{action: 'inspect'}]);
});

test('notebook find jumps between matching parts, reports local line numbers and keeps Enter in search', async () => {
  const {get, key, requests} = await panel(null, [
    {kind:'text',text:'Intro\nword'},
    {kind:'cell',source:'word Word\nword\nwords',index:4,interpreter:'/bin/sh'},
    {kind:'text',text:'none'},
    {kind:'cell',source:'\n\nword',index:9},
  ]);
  const q=get('query'), status=()=>[get('matches').textContent,get('location').textContent];
  q.value='word';q.fire('input');
  assert.deepEqual(status(),['1 / 6','Text · Line 2']);
  key('PageDown');
  assert.deepEqual(status(),['2 / 6','Cell 1 · Line 1']);
  key('F3');key('Enter');
  assert.deepEqual(status(),['4 / 6','Cell 1 · Line 2']);
  key('PageDown');
  assert.deepEqual(status(),['6 / 6','Cell 2 · Line 3']);
  key('PageUp');
  assert.deepEqual(status(),['2 / 6','Cell 1 · Line 1']);
  key('End');
  assert.deepEqual(status(),['2 / 6','Cell 1 · Line 1']);
  key('Home',{ctrlKey:true});key('PageUp');
  assert.deepEqual(status(),['6 / 6','Cell 2 · Line 3']);
  key('PageDown');
  assert.deepEqual(status(),['1 / 6','Text · Line 2']);
  get('match-case').checked=true;get('match-case').fire('change');
  get('whole-word').checked=true;get('whole-word').fire('change');
  assert.deepEqual(status(),['1 / 4','Text · Line 2']);
  key('End',{ctrlKey:true});
  assert.deepEqual(status(),['4 / 4','Cell 2 · Line 3']);
  key('Escape');
  assert.deepEqual(status(),['2 cells','']);
  key('PageDown');
  assert.deepEqual(status(),['1 / 2','Cell 1']);
  assert.deepEqual(requests,[{action:'inspect'}]);
});

test('notebook find waits out empty WebKit composition ends and recovers after an IME blur', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const {get, key, requests} = await panel();
  const q=get('query'), count=()=>get('matches').textContent;
  q.value='文';q.fire('input');key('Enter');
  q.fire('compositionstart');q.value='zhong';
  q.fire('compositionend',{data:''});
  assert.equal(count(),'2 / 4');
  q.value='文';q.fire('input',{isComposing:true});key('Enter');
  get('next').fire('click');
  assert.ok(get('prev').disabled);
  q.fire('keyup',{key:'Enter'});
  assert.equal(count(),'2 / 4');
  q.value='echo';q.fire('input',{isComposing:true});
  q.fire('blur');t.mock.timers.tick(200);
  assert.equal(count(),'1 / 1');
  assert.equal(get('prev').disabled,false);
  q.fire('compositionstart');
  q.value='Word';q.fire('blur');
  get('close').fire('click');await settle();
  t.mock.timers.tick(250);
  q.value='late input';q.fire('input');
  assert.equal(q.value,'');
  assert.equal(get('location').textContent,'');
  assert.deepEqual(requests.map(r=>r.action),['inspect','close']);
});

test('replacing a notebook retires controls, source matches and metadata from its old snapshot', async () => {
  const {get, requests} = await panel();
  const start = get('parts').children[1].children[2];
  get('query').value = 'echo';
  get('query').fire('input');
  get('file').files = [selected('replacement.jtnb.md', [])];
  get('open-form').fire('submit');
  await settle();
  assert.equal(requests[1].replacing, 'A');
  start.fire('click');
  assert.equal(get('query').value, '');
  assert.equal(get('matches').textContent, '3 cells');
  assert.equal(get('parts').children[1].children[1].children.length, 1);
  get('close').fire('click');
  await settle();
  assert.deepEqual(requests.slice(2), [{action: 'close', documentId: 'B'}]);
  for (const id of ['title', 'source-id', 'parts', 'run-title', 'stdout', 'stderr']) assert.equal(get(id).textContent, '');
});

test('find owns Enter after F3 leaves a Run button and works from the active notebook heading only', async () => {
  const {get, getElementById, requests, focused, key} = await panel();
  const target = get('parts').children[1].children[2];
  target.focus();
  key('F3', {target, shiftKey: true});
  assert.equal(focused(), get('query'));
  assert.equal(get('matches').textContent, '3 / 3');
  key('Enter');
  assert.equal(get('matches').textContent, '1 / 3');
  const heading = getElementById('center-heading');
  heading.focus();
  for (const center of ['ssh-files', 'local-notebook']) {
    getElementById('terminal-tools').dataset.center = center;
    heading.fire('keydown', {ctrlKey: true, key: 'f'});
    assert.equal(focused(), center === 'local-notebook' ? get('query') : heading);
  }
  assert.deepEqual(requests, [{action: 'inspect'}]);
});

test('polling a running cell updates only changed streams and keeps output navigation on the original cell', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const stdout = 'a'.repeat(16383) + '🧪' + 'b'.repeat(16384);
  const {get, requests, focused} = await panel({documentId: 'A', runId: 'r', revision: 1, cell: 1,
    outcome: {kind: 'running'}, stdout, stderr: ''});
  const cell = get('parts').children[1];
  assert.equal(cell.children[3].disabled, false);
  assert.equal(get('stdout')['data-long-line'], true);
  assert.equal(get('stdout').textContent, stdout);
  assert.ok(get('stdout').children.every(chunk => chunk.isWellFormed()));
  const writes = get('stdout').writes;
  t.mock.timers.tick(160);
  await settle();
  assert.equal(get('stderr').textContent, 'line 2\n');
  assert.equal(get('stdout').writes, writes);
  get('show-output').fire('click');
  assert.equal(focused(), get('run-title'));
  get('show-cell').fire('click');
  assert.equal(focused(), cell.children[0]);
  assert.deepEqual(requests, [{action: 'inspect'}, {action: 'poll', documentId: 'A', runId: 'r', after: 1}]);
});
