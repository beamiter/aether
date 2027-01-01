import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {installSshFiles, projectRelative} from '../web/ssh-files.js';

test('remote path navigation accepts exact paths within the selected project', () => {
  assert.equal(projectRelative('/home/project', '/home/project/'), '');
  assert.equal(projectRelative('/home/project', '/home/project/my folder/中文/'), 'my folder/中文');
  assert.equal(projectRelative('/', '/target/'), 'target');
  for (const value of ['/home/project-other', '/home/project/../home', '/home/project//',
    '/home/project/a//b', '/home/project/.', '/home/project/a\u202eb', 'home/project/a']) {
    assert.throws(() => projectRelative('/home/project', value), /Choose/);
  }
});

function filesDocument() {
  function element() {
    const handlers = new Map();
    return {
      open: true, value: '', checked: false, options: [], dataset: {}, renders: 0,
      addEventListener(name, handler) { handlers.set(name, handler); },
      fire(name, event) { return handlers.get(name)?.(event); },
      click() { if (!this.disabled) return this.fire('click'); },
      focus() { document.activeElement = this; },
      select() { this.selectAll = true; },
      scrollIntoView() { this.revealed = true; },
      removeAttribute(name) { delete this[name]; },
      replaceChildren(...items) { this.renders++; this.options = items; },
      append(child) { this.options.push(child); },
      get selectedOptions() { return this.options.filter(option => option.selected); },
      set selectedIndex(index) { this.options.forEach((option, i) => { option.selected = index === i; }); },
    };
  }
  const elements = new Map();
  const document = {
    ...element(), createElement: element,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, element());
      return elements.get(id);
    },
  };
  const get = name => document.getElementById('files-' + name);
  return {document, get};
}

test('passive terminal follow keeps the current Files page available for filtering and selection', async t => {
  const {document, get} = filesDocument();
  const folder = {location: 'local', project: {view: 'view', host: 'Local', root: '/project'}, page_id: 'page',
    directory: {path: '', entries: [{name: 'scope.txt', kind: 'file'}, {name: 'other.txt', kind: 'file'}]}};
  const actions = [];
  let scheduled, finish;
  t.mock.method(globalThis, 'setTimeout', callback => { scheduled = callback; return 0; });
  installSshFiles(document, (_command, {action}) => {
    actions.push(action);
    if (action.operation === 'inspect') return Promise.resolve({kind: 'folder', folder});
    return new Promise(resolve => { finish = resolve; });
  }, {getTerminal: () => ({owner: 'terminal', location: 'local'})});
  await new Promise(setImmediate);

  const filter = get('filter'), hidden = get('hidden'), entries = get('entries');
  get('follow-terminal').checked = true;
  get('follow-terminal').fire('change');
  const following = scheduled();
  assert.equal(actions.at(-1).force, false);
  assert.equal(filter.disabled, false);
  assert.equal(hidden.disabled, false);
  assert.equal(get('kind').disabled, false);
  assert.equal(get('sort').disabled, false);
  assert.equal(entries.disabled, false);
  assert.equal(get('refresh').disabled, true);
  assert.equal(get('close').disabled, true);

  filter.value = 'scope';
  filter.fire('input');
  assert.deepEqual(entries.options.map(option => option.value), ['scope.txt']);
  entries.options[0].selected = true;
  entries.fire('change');
  get('refresh').fire('click');
  assert.deepEqual(actions.map(action => action.operation), ['inspect', 'terminal_directory']);
  finish({kind: 'terminal_directory_unchanged'});
  await following;
  assert.deepEqual(entries.selectedOptions.map(option => option.value), ['scope.txt']);
  assert.equal(get('refresh').disabled, false);

  const moving = scheduled();
  filter.fire('compositionstart');
  filter.value = 'cope';
  filter.fire('input', {isComposing: true});
  finish({kind: 'folder', folder: {...folder, page_id: 'child', directory: {...folder.directory, path: 'child'}}});
  await moving;
  assert.equal(entries.disabled, true);
  filter.fire('compositionend', {data: 'cope'});
  assert.equal(get('path').value, '/project/child');
  assert.deepEqual(entries.options.map(option => option.value), ['scope.txt']);
  assert.deepEqual(entries.selectedOptions, []);
  assert.equal(get('preview').disabled, true);
  assert.equal(get('download').disabled, true);

  const manual = get('terminal-directory').fire('click');
  assert.equal(actions.at(-1).force, true);
  assert.equal(filter.disabled, true);
  assert.equal(get('kind').disabled, true);
  assert.equal(get('sort').disabled, true);
  assert.equal(entries.disabled, true);
  finish({kind: 'terminal_directory_unchanged'});
  await manual;
  assert.equal(filter.disabled, false);
});

test('terminal follow waits for path and creation edits, then drops the old draft on a project change', async t => {
  const {document, get} = filesDocument();
  const actions = [], pending = Promise.withResolvers();
  let scheduled;
  t.mock.method(globalThis, 'setTimeout', callback => { scheduled = callback; return 0; });
  const tick = () => {
    const callback = scheduled;
    scheduled = null;
    return callback();
  };
  installSshFiles(document, async (_, {action}) => {
    actions.push(action);
    if (action.operation === 'inspect') return page();
    return action.force ? {kind: 'terminal_directory_unchanged'} : pending.promise;
  }, {getTerminal: () => ({owner: 'terminal', location: 'local'})});
  await settle();
  get('follow-terminal').checked = true;
  get('follow-terminal').fire('change');
  get('path').value = '/work/draft';
  get('name').value = 'draft.txt';
  get('name').fire('input');
  for (const id of ['path', 'go-button', 'name', 'mkdir', 'new-file']) {
    get(id).focus();
    const polling = tick();
    assert.equal(actions.length, 1, id);
    assert.equal(get(id).disabled, false, id);
    await polling;
  }
  assert.equal(get('path').value, '/work/draft');
  assert.equal(get('name').value, 'draft.txt');
  get('filter').focus();
  const moving = tick();
  assert.equal(actions.at(-1).force, false);
  assert.equal(get('name').disabled, true);
  pending.resolve(page({...local, view: 'next', root: '/next'}));
  await moving;
  assert.equal(get('path').value, '/next');
  assert.equal(get('name').value, '');
  get('new-directory').fire('submit', {preventDefault() {}});
  get('new-file').fire('click');
  get('path').focus();
  await get('terminal-directory').click();
  assert.equal(actions.at(-1).force, true);
  assert.deepEqual(actions.map(action => action.operation), ['inspect', 'terminal_directory', 'terminal_directory']);
});

const local = {view: 'L', host: 'Local', root: '/work'};
const remote = {view: 'R', host: 'build', root: '/remote'};
const rows = [
  {name: 'file10.txt', kind: 'file', stamp: 'x'},
  {name: 'src10', kind: 'directory', stamp: 'a'},
  {name: '.notes', kind: 'file', stamp: 'b'},
  {name: 'file2.txt', kind: 'file', stamp: 'c'},
  {name: 'src2', kind: 'directory', stamp: 'd'},
];
function page(project = local, entries = rows, changes = {}) {
  return {kind: 'folder', folder: {
    location: project.host === 'Local' ? 'local' : 'ssh', project, page_id: project.view + '-page',
    projects: [{project: local, location: 'local'}, {project: remote, location: 'ssh'}],
    directory: {path: '', entries, folder_stamp: 'root', next: 'more', ...changes},
  }};
}
const settle = () => new Promise(setImmediate);
async function files(first = page(), ...replies) {
  const {document, get} = filesDocument();
  const actions = [], responses = [first, ...replies];
  const api = installSshFiles(document, async (name, {action}) => {
    assert.equal(name, 'ssh_files');
    actions.push(action);
    return responses.shift();
  });
  await settle();
  const entries = get('entries');
  function change(id, value) {
    const control = get(id);
    if (id === 'hidden') control.checked = value;
    else control.value = value;
    control.fire(id === 'filter' ? 'input' : 'change');
  }
  function choose(...names) {
    for (const option of entries.options) option.selected = names.includes(option.value);
    entries.fire('change');
  }
  function key(target, key, options = {}) {
    let prevented = false;
    const panel = target === 'center-heading' ? target : 'ssh-files';
    const origin = target === 'center-heading' ? document.getElementById(target) : get(target);
    document.getElementById(panel).fire('keydown', {key, target: origin,
      preventDefault() { prevented = true; }, stopPropagation() {}, ...options});
    return prevented;
  }
  return {get, entries, api, actions, change, choose, key, document,
    names: () => entries.options.map(option => option.value),
    selected: () => entries.selectedOptions.map(option => option.value)};
}

test('Files filters and natural order apply to one page without mutating its cursor or original order', async () => {
  const {change, entries, selected, names, actions, get} = await files(page(), page(local, [], {next: null}));
  const original = ['file10.txt', 'src10', '.notes', 'file2.txt', 'src2'];
  assert.deepEqual(names(), original);
  assert.deepEqual(selected(), ['file10.txt']);
  assert.equal(get('count').textContent, '5 of 5 on this page · 1 selected · More available');
  const first = entries.options[0];
  change('hidden', false);
  change('sort', 'ascending');
  assert.deepEqual(names(), ['file2.txt', 'file10.txt', 'src2', 'src10']);
  assert.equal(entries.options[1], first);
  change('sort', 'descending');
  assert.deepEqual(names(), ['src10', 'src2', 'file10.txt', 'file2.txt']);
  change('sort', 'folders');
  assert.deepEqual(names(), ['src2', 'src10', 'file2.txt', 'file10.txt']);
  change('kind', 'file');
  change('filter', 'FILE');
  const renders = entries.renders;
  change('filter', 'file');
  assert.equal(entries.renders, renders);
  assert.deepEqual(names(), ['file2.txt', 'file10.txt']);
  assert.deepEqual(selected(), ['file10.txt']);
  change('filter', '');
  change('sort', 'original');
  change('kind', 'all');
  change('hidden', true);
  assert.deepEqual(names(), original);
  assert.deepEqual(rows.map(item => item.name), original);
  assert.deepEqual(actions, [{operation: 'inspect'}]);
  await get('next').click();
  assert.deepEqual(actions[1], {operation: 'browse', selection: {view: 'L', page_id: 'L-page'}, navigation: {kind: 'next'}});
  assert.equal(get('count').textContent, '0 of 0 on this page · 0 selected');
  assert.equal(entries.disabled, true);
  assert.equal(get('next').disabled, true);
});

test('sorting preserves selections while filtered-out entries never silently rejoin a file operation', async () => {
  const {change, choose, selected, names, actions, get} = await files(page(), {
    kind: 'managed', project: local, clipboard_count: 1, failures: [],
  });
  choose('src10', '.notes', 'file2.txt');
  change('hidden', false);
  change('sort', 'ascending');
  assert.deepEqual(selected(), ['file2.txt', 'src10']);
  change('kind', 'directory');
  assert.deepEqual(names(), ['src2', 'src10']);
  assert.deepEqual(selected(), ['src10']);
  change('hidden', true);
  change('kind', 'all');
  assert.deepEqual(selected(), ['src10']);
  assert.equal(get('enter').disabled, false);
  await get('copy').click();
  assert.deepEqual(actions.at(-1), {operation: 'manage', selection: {view: 'L', page_id: 'L-page'},
    management: {kind: 'capture', cut: false, names: ['src10']}});
  change('filter', 'absent');
  assert.equal(get('delete').disabled, true);
  assert.equal(get('copy-path').disabled, true);
  assert.equal(get('filter').disabled, false);
  change('filter', '');
  assert.deepEqual(selected(), []);
});

function fileReference(data, path = rows[0].name) {
  return {source: 'ssh_project', project: local, path, version: {
    bytes: Buffer.byteLength(data), sha256: createHash('sha256').update(data).digest('hex'),
  }};
}
const previewReceipt = (text, reference = fileReference(text)) => ({kind: 'preview', preview: {reference, text}});
const downloadReceipt = data => ({kind: 'download', reference: fileReference(data), base64: Buffer.from(data).toString('base64')});

test('preview follows exact selection through sort and retires when filtered out', async () => {
  const {get, actions, change} = await files(page(), previewReceipt('x'));
  await get('preview').click();
  change('sort', 'folders');
  change('filter', 'FILE');
  assert.equal(get('snapshot').hidden, false);
  assert.equal(get('text').textContent, 'x');
  change('kind', 'directory');
  assert.equal(get('snapshot').hidden, true);
  assert.equal(get('text').textContent, '');
  assert.equal(get('version').textContent, '');
  assert.deepEqual(actions.map(action => action.operation), ['inspect', 'read']);
});

test('refresh keeps the preview and download pin only for the same stamped file', async () => {
  const same = page(local, rows.slice().reverse());
  same.folder.page_id = 'refreshed';
  const replaced = page(local, [{...rows[0], stamp: 'replacement'}]);
  const {get, actions, selected} = await files(page(), previewReceipt('one'), same, downloadReceipt('two'), replaced);
  await get('preview').click();
  await get('refresh').click();
  assert.deepEqual(selected(), ['file10.txt']);
  assert.equal(get('snapshot').hidden, false);
  assert.equal(get('text').textContent, 'one');
  await get('download').click();
  assert.deepEqual(actions.at(-1).expected, fileReference('one').version);
  assert.equal(actions.at(-1).selection.page_id, 'refreshed');
  assert.match(get('status').textContent, /version changed/);
  await get('refresh').click();
  assert.deepEqual(selected(), []);
  assert.equal(get('snapshot').hidden, true);
  assert.equal(get('text').textContent, '');
  assert.equal(get('download').disabled, true);
});

test('preview validates the selected project, path, version and bounded UTF-8 contents before display', async () => {
  const ref = fileReference('x');
  for (const reply of [
    null, downloadReceipt('x'), previewReceipt('x', {...ref, source: 'local'}),
    previewReceipt('x', {...ref, project: {...local, view: remote.view}}),
    previewReceipt('x', {...ref, path: 'sub/file10.txt'}),
    previewReceipt('x', {...ref, version: {bytes: 1, sha256: 'bad'}}),
    previewReceipt('汉', ref), previewReceipt('\0'), previewReceipt('\ud800'),
    previewReceipt('a'.repeat(256 * 1024 + 1)),
  ]) {
    const {get} = await files(page(), reply);
    await get('preview').click();
    assert.equal(get('snapshot').hidden, true);
    assert.equal(get('text').textContent, '');
    assert.equal(get('version').textContent, '');
    assert.ok(get('status').textContent);
  }
  for (const text of ['', '文件 🚀\r\n', '汉\n'.repeat(65536)]) {
    const {get} = await files(page(), previewReceipt(text));
    await get('preview').click();
    assert.equal(get('snapshot').hidden, false);
    assert.equal(get('text').textContent, text);
  }
});

test('a failed refresh keeps the last valid preview and its full download guard until a new preview succeeds', async t => {
  const create = t.mock.method(URL, 'createObjectURL', () => 'blob:unexpected');
  const first = fileReference('文'), next = fileReference('本');
  const wrongSize = downloadReceipt('x');
  wrongSize.reference.version.sha256 = first.version.sha256;
  const {get, actions, choose} = await files(page(),
    previewReceipt('文'), previewReceipt('x', next), wrongSize, downloadReceipt('本'),
    previewReceipt('本'), downloadReceipt('文'), null);
  await get('preview').click();
  await get('preview').click();
  assert.ok(get('status').textContent);
  assert.equal(get('snapshot').hidden, false);
  assert.equal(get('text').textContent, '文');
  assert.ok(get('version').textContent.includes(first.version.sha256));
  for (const expected of [first, first, next]) {
    if (expected === next) await get('preview').click();
    await get('download').click();
    assert.deepEqual(actions.at(-1).expected, expected.version);
    assert.ok(get('status').textContent);
    assert.ok(get('version').textContent.includes(expected.version.sha256));
  }
  assert.equal(create.mock.callCount(), 0);
  choose('file2.txt');
  await get('download').click();
  assert.equal(actions.at(-1).expected, null);
  assert.equal(get('snapshot').hidden, true);
});

test('streamed downloads also pin the preview version and cancel an unexpected byte count before reading', async () => {
  const first = previewReceipt('汉');
  const progress = {id: 'job', view: local.view, name: rows[0].name, direction: 'download', bytes: 0, total: 1};
  const {get, actions} = await files(transferFolder(local, rows, 0), first,
    {kind: 'transfer', progress: {...progress, state: 'running'}},
    {kind: 'transfer', progress: {...progress, state: 'cancelled'}});
  await get('preview').click();
  await get('download').click();
  assert.deepEqual(actions.slice(2), [
    {operation: 'transfer_begin_download', name: rows[0].name, selection: {view: local.view, page_id: 'L-page'},
      expected: first.preview.reference.version},
    {operation: 'transfer_cancel', view: local.view, id: progress.id},
  ]);
  assert.equal(get('transfer').hidden, true);
  assert.equal(get('text').textContent, '汉');
  assert.ok(get('status').textContent);
  assert.doesNotMatch(get('status').textContent, /Downloaded/);
});

test('legacy downloads refuse noncanonical Base64 and unrelated receipts before creating a blob URL', async t => {
  const create = t.mock.method(URL, 'createObjectURL', () => 'blob:unexpected');
  const good = downloadReceipt('x');
  for (const reply of [
    ...[['eA=='], 'eA', 'eA \t', 'eB==', '????', 'eA==\n'].map(base64 => ({...good, base64})),
    {...good, reference: fileReference('xx')},
    {...good, reference: fileReference('x', 'other.txt')},
    {...downloadReceipt('xyz'), base64: null},
    downloadReceipt(Buffer.alloc(1024 * 1024 + 1)),
  ]) {
    const {get} = await files(page(), reply);
    await get('download').click();
    assert.ok(get('status').textContent);
    assert.equal(get('download').disabled, false);
    assert.equal(create.mock.callCount(), 0);
  }
});

test('legacy downloads preserve arbitrary bytes, release the link and revoke its URL', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const create = t.mock.method(URL, 'createObjectURL', () => 'blob:file');
  const revoke = t.mock.method(URL, 'revokeObjectURL', () => {});
  for (const data of [Buffer.alloc(0), Buffer.from([0, 255, 128, 1]), Buffer.alloc(1024 * 1024, 255)]) {
    const {document, get} = await files(page(), downloadReceipt(data));
    const calls = [];
    document.body = {append(link) {
      link.click = () => calls.push([link.download, link.href]);
      link.remove = () => calls.push('remove');
    }};
    await get('download').click();
    assert.deepEqual(calls, [['file10.txt', 'blob:file'], 'remove']);
    const [blob] = create.mock.calls.at(-1).arguments;
    assert.deepEqual(Buffer.from(await blob.arrayBuffer()), data);
    assert.match(get('status').textContent, /Download requested/);
    t.mock.timers.tick(5000);
    assert.equal(revoke.mock.callCount(), create.mock.callCount());
    assert.deepEqual(revoke.mock.calls.at(-1).arguments, ['blob:file']);
  }
});

test('closing a project before a read completes cannot publish a stale preview or start a download', async t => {
  const create = t.mock.method(URL, 'createObjectURL', () => 'blob:unexpected');
  for (const button of ['preview', 'download']) {
    let finish;
    const {get, actions} = await files(page(), new Promise(resolve => { finish = resolve; }), page(remote));
    const pending = get(button).click();
    get('close').click();
    await settle();
    assert.deepEqual(actions.at(-1), {operation: 'close', view: local.view});
    assert.equal(get('projects').value, remote.view);
    const status = get('status').textContent;
    finish(button === 'preview' ? previewReceipt('old') : downloadReceipt('old'));
    await pending;
    assert.equal(get('snapshot').hidden, true);
    assert.equal(get('text').textContent, '');
    assert.equal(get('status').textContent, status);
    assert.equal(create.mock.callCount(), 0);
  }
});

test('Files restores filter settings per open project, then discards them on close', async () => {
  const {get, change, names, actions} = await files(page(), page(remote), page(local), {kind: 'closed'});
  change('sort', 'descending');
  change('kind', 'directory');
  change('filter', 'SRC');
  change('hidden', false);
  change('projects', remote.view);
  await settle();
  assert.deepEqual(names(), rows.map(item => item.name));
  assert.equal(get('filter').value, '');
  assert.equal(get('hidden').checked, true);
  change('filter', 'txt');
  change('projects', local.view);
  await settle();
  assert.equal(get('filter').value, 'SRC');
  assert.equal(get('kind').value, 'directory');
  assert.equal(get('sort').value, 'descending');
  assert.equal(get('hidden').checked, false);
  assert.deepEqual(names(), ['src10', 'src2']);
  get('close').click();
  await settle();
  assert.equal(get('count').textContent, '');
  assert.equal(get('filter').value, '');
  assert.equal(get('kind').value, 'all');
  assert.equal(get('sort').value, 'original');
  assert.deepEqual(names(), []);
  assert.deepEqual(actions.map(action => action.operation), ['inspect', 'select_project', 'select_project', 'close']);
});

test('refresh drops a file selection if a same-name entry changes stamp or kind, or its directory is replaced', async () => {
  const changed = [{...rows[0], stamp: 'new'}, {...rows[1], kind: 'file'}, ...rows.slice(2)];
  const {get, choose, selected} = await files(page(), page(local, changed), page(local, changed, {folder_stamp: 'new'}));
  choose('file10.txt', 'src10', 'src2');
  await get('refresh').click();
  assert.deepEqual(selected(), ['src2']);
  await get('refresh').click();
  assert.deepEqual(selected(), []);
  assert.equal(get('rename').disabled, true);
  assert.equal(get('delete').disabled, true);
});

test('a staged upload and creation name belong only to the original verified folder', async () => {
  const child = page(local, rows, {path: 'src10'});
  const replacement = page(local, rows, {path: 'src10', folder_stamp: 'replaced'});
  const {get, choose, change, selected, actions} = await files(page(), page(remote), page(), child, replacement, page(remote));
  const picker = get('local'), name = get('name');
  Object.defineProperty(picker, 'files', {get: () => picker.value ? [{name: picker.value}] : []});
  function stage() {
    name.value = 'new';
    picker.value = 'private.txt';
    picker.fire('change');
    check(true);
  }
  function check(staged) {
    assert.equal(picker.value, staged ? 'private.txt' : '');
    assert.equal(name.value, staged ? 'new' : '');
    for (const id of ['upload', 'mkdir', 'new-file']) assert.equal(get(id).disabled, !staged, id);
  }
  stage();
  await get('refresh').click();
  assert.match(get('status').textContent, /different folder/);
  check(true);
  await get('refresh').click();
  check(true);
  choose('src10');
  await get('enter').click();
  check(false);
  stage();
  await get('refresh').click();
  check(false);
  stage();
  picker.click();
  change('projects', remote.view);
  await settle();
  check(false);
  // A chooser opened on the previous page can complete after display().
  picker.value = 'late.txt';
  picker.fire('change');
  check(false);
  assert.match(get('status').textContent, /Choose the local file again/);
  picker.click();
  stage();
  assert.equal(get('status').textContent, '');
  assert.deepEqual(selected(), []);
  assert.equal(get('delete').disabled, true);
  assert.deepEqual(actions.map(a => a.operation), ['inspect', 'browse', 'browse', 'browse', 'browse', 'select_project']);
});

test('legacy pages cannot identify a replacement by name alone', async () => {
  const legacy = () => page(remote, [{name: 'file.txt', kind: 'file'}], {folder_stamp: null});
  const {get, selected} = await files(legacy(), legacy());
  get('name').value = 'pending';
  assert.deepEqual(selected(), ['file.txt']);
  await get('refresh').click();
  assert.equal(get('name').value, '');
  assert.deepEqual(selected(), []);
  assert.equal(get('download').disabled, true);
});

test('Files navigation restores keyboard focus only while the list still owns it', async () => {
  const child = page(local, rows, {path: 'src10'});
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const {get, entries, choose, document, key} = await files(page(), child, pending, page(local, []));
  document.body = {};
  choose('src10');
  entries.focus();
  entries.fire('keydown', {key: 'Enter', preventDefault() {}});
  document.activeElement = document.body;
  await settle();
  assert.equal(get('path').value, '/work/src10');
  assert.equal(document.activeElement, entries);
  assert.equal(key('entries', 'ArrowUp', {altKey: true}), true);
  get('close').focus();
  finish(page());
  await settle();
  assert.equal(get('path').value, '/work');
  assert.equal(document.activeElement, get('close'));
  entries.focus();
  assert.equal(key('entries', 'F5'), true);
  document.activeElement = document.body;
  await settle();
  assert.equal(entries.disabled, true);
  assert.equal(document.activeElement, get('filter'));
});

test('Files toolbar and path navigation return to usable controls, including errors and empty folders', async () => {
  const child = page(local, rows, {path: 'src10'});
  const {get, document, choose} = await files(page(), child, page(), child, page(), child, page(), page(local, []));
  document.body = {};
  async function activate(id, target = 'entries') {
    const button = get(id);
    button.focus();
    if (id === 'path') get('go').fire('submit', {preventDefault() {}});
    else button.click();
    document.activeElement = document.body;
    await settle();
    assert.equal(document.activeElement, get(target), id);
  }
  choose('src10');
  for (const id of ['enter','back','forward','parent']) await activate(id);
  get('path').value = '/outside';
  await activate('path', 'path');
  assert.equal(get('path').value, '/outside');
  get('path').value = '/work/src10';
  await activate('path');
  await activate('home');
  await activate('next', 'filter');
});

test('Files captures physical shortcut repeats even while a disabled list has dropped focus', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const {get, document, entries, key, actions, change} = await files(page(), pending);
  function blocked(key, options = {}) {
    let prevented = false;
    document.fire('keydown', {key, code:key, ...options,
      preventDefault() { prevented = true; }, stopPropagation() {}});
    return prevented;
  }
  document.body = {};
  entries.focus();
  assert.equal(key('entries', 'F5', {code:'F5'}), true);
  document.activeElement = document.body;
  assert.ok(blocked('F5', {repeat:true}));
  finish(page());
  await settle();
  assert.equal(document.activeElement, entries);
  assert.ok(blocked('F5', {repeat:true}));
  document.fire('keyup', {key:'F5', code:'F5'});
  assert.ok(!blocked('F5'));
  change('filter', 'src');
  assert.ok(key('entries', 'f', {code:'KeyF', ctrlKey:true}));
  document.fire('keyup', {key:'Control', code:'ControlLeft'});
  assert.ok(blocked('f', {code:'KeyF'}));
  document.fire('keyup', {key:'f', code:'KeyF'});
  assert.ok(!blocked('f', {code:'KeyF'}));
  assert.equal(get('filter').value, 'src');
  assert.equal(actions.length, 2);
});

test('a pending Files refresh keeps shortcuts in Files and respects a newer focus choice', async () => {
  for (const target of ['entries', 'filter', 'close']) {
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const {get, document, entries, key, actions} = await files(page(), pending);
    document.getElementById('terminal-tools').dataset.center = 'ssh-files';
    entries.focus();
    assert.ok(key('entries', 'F5'));
    assert.equal(document.activeElement, document.getElementById('center-heading'));
    assert.ok(key('center-heading', 'F5'));
    assert.ok(key('center-heading', 'ArrowLeft', {altKey:true}));
    if (target !== 'entries') {
      assert.ok(key('center-heading', 'f', {ctrlKey:true}));
      assert.equal(document.activeElement, get('filter'), 'accept input before the refresh arrives');
      assert.equal(get('filter').disabled, false);
      assert.equal(entries.disabled, true);
    }
    if (target === 'close') get('close').focus();
    finish(page());
    await settle();
    assert.equal(document.activeElement, get(target), target);
    assert.equal(actions.length, 2, 'no second browse while the first is pending');
  }
});

test('filtering during folder navigation keeps the destination and blocks the old entries', async () => {
  const pending = Promise.withResolvers();
  const {get, entries, key, choose, change, actions, document, selected} = await files(page(), pending.promise);
  document.getElementById('terminal-tools').dataset.center = 'ssh-files';
  choose('src10');
  entries.focus();
  entries.fire('keydown', {key:'Enter', preventDefault() {}});
  assert.ok(key('center-heading', 'f', {ctrlKey:true}));
  change('filter', 'file2');
  assert.equal(get('filter').disabled, false);
  assert.equal(entries.disabled, true);
  assert.equal(get('preview').disabled, true);
  assert.equal(key('filter', 'ArrowDown'), false);
  assert.deepEqual(actions[1].navigation, {kind:'enter', name:'src10'});
  pending.resolve(page(local, rows, {path:'src10'}));
  await settle();
  assert.equal(document.activeElement, get('filter'));
  assert.equal(get('path').value, '/work/src10');
  assert.deepEqual(selected(), ['file2.txt']);
  assert.equal(actions.length, 2);
});

test('Files refresh retains filter preedit and an interrupted browse cannot retarget another project', async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const {get, document, entries, key, change, names} = await files(page(), first.promise, second.promise, page(remote));
  document.getElementById('terminal-tools').dataset.center = 'ssh-files';
  const filter = get('filter');
  filter.focus();
  assert.ok(key('filter', 'F5'));
  assert.equal(document.activeElement, filter);
  change('filter', 'file');
  filter.fire('compositionstart');
  change('filter', 'file2');
  first.resolve(page());
  await settle();
  assert.equal(entries.disabled, true);
  assert.deepEqual(names(), ['file10.txt','file2.txt']);
  filter.fire('compositionend', {data:'2'});
  assert.deepEqual(names(), ['file2.txt']);
  assert.ok(key('filter', 'F5'));
  change('filter','src');
  get('close').click();
  assert.equal(filter.disabled, true);
  await settle();
  assert.equal(filter.value, '');
  get('kind').focus();
  second.resolve(page());
  await settle();
  assert.equal(document.activeElement, get('kind'));
  assert.equal(get('path').value, '/remote');
  assert.equal(filter.value, '');
});

test('Files Ctrl+F and arrow keys preserve IME and multiple selection and never activate an entry', async () => {
  const {get, key, document, change, choose, entries, selected, actions, api} = await files();
  const tools = document.getElementById('terminal-tools');
  tools.dataset.center = 'local-notebook';
  assert.equal(key('center-heading', 'f', {ctrlKey: true}), false);
  tools.dataset.center = 'ssh-files';
  assert.equal(key('center-heading', 'F', {ctrlKey: true}), true);
  assert.equal(document.activeElement, get('filter'));
  assert.equal(get('filter').selectAll, true);
  assert.equal(get('filters').revealed, true);
  choose('src2', 'src10');
  get('filter').fire('compositionstart');
  change('filter', 'uncommitted');
  assert.equal(api.canFilter(), false);
  assert.equal(key('filter', 'ArrowDown'), false);
  assert.equal(key('filter', 'ArrowUp'), false);
  assert.deepEqual(selected(), ['src10', 'src2']);
  get('filter').value = 'src';
  get('filter').fire('compositionend');
  assert.equal(key('filter', 'ArrowDown', {keyCode: 229}), false);
  assert.equal(key('filter', 'ArrowDown'), true);
  assert.equal(document.activeElement, entries);
  assert.equal(key('filter', 'ArrowUp'), true);
  assert.deepEqual(selected(), ['src10', 'src2']);
  api.filter('absent');
  assert.equal(key('filter', 'ArrowDown'), false);
  assert.equal(key('filter', 'ArrowUp'), false);
  api.filter('src');
  assert.equal(key('filter', 'ArrowUp', {shiftKey: true}), false);
  assert.equal(key('filter', 'ArrowUp'), true);
  assert.deepEqual(selected(), ['src2']);
  api.filter('file2');
  assert.equal(key('filter', 'ArrowDown'), true);
  assert.deepEqual(selected(), ['file2.txt']);
  assert.deepEqual(actions, [{operation: 'inspect'}]);
});

test('empty GTK composition end waits for commit before dropping unmatched Files selections', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {get, change, choose, key, selected} = await files();
  const query = get('filter');
  choose('src2', 'src10');
  query.fire('compositionstart');
  change('filter', 'uncommitted');
  query.fire('compositionend', {data: ''});
  assert.equal(key('filter', 'ArrowDown'), false);
  change('filter', 'src');
  query.fire('keyup', {isComposing: false});
  assert.deepEqual(selected(), ['src10', 'src2']);
  query.fire('compositionstart');
  change('filter', 'src2');
  query.fire('compositionend', {data: ''});
  t.mock.timers.tick(180);
  assert.deepEqual(selected(), ['src2']);
});

test('Files prevents stale actions throughout IME preedit and the GTK commit delay', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const first = page();
  first.folder.directory_transfers = true;
  const {get, change, choose, entries, selected, actions} = await files(first);
  const query = get('filter');
  const shared = ['copy-path', 'copy', 'cut', 'rename', 'delete'];
  const directories = [...shared, 'enter', 'download-folder'];
  const filesOnly = [...shared, 'preview', 'download'];
  function checkLocked() {
    assert.equal(query.disabled, false);
    assert.equal(entries.disabled, true);
    for (const id of new Set([...directories, ...filesOnly])) {
      assert.equal(get(id).disabled, true, id);
      get(id).click();
    }
    const event = {key: 'Enter', preventDefault: () => assert.fail('activated stale entry')};
    entries.fire('keydown', event);
    entries.fire('dblclick', event);
    assert.deepEqual(actions, [{operation: 'inspect'}]);
  }
  choose('src10');
  for (const id of directories) assert.equal(get(id).disabled, false, id);
  query.fire('compositionstart');
  checkLocked();
  query.fire('compositionend', {data: ''});
  change('filter', 'NO_SUCH_FOLDER');
  checkLocked();
  assert.deepEqual(selected(), ['src10']);
  t.mock.timers.tick(180);
  assert.deepEqual(selected(), []);
  for (const id of directories) assert.equal(get(id).disabled, true, id);

  change('filter', '');
  choose('file10.txt');
  query.fire('input', {isComposing: true});
  checkLocked();
  query.fire('compositionend', {data: ''});
  change('filter', 'file10');
  checkLocked();
  query.fire('keyup', {isComposing: false});
  assert.deepEqual(selected(), ['file10.txt']);
  assert.equal(entries.disabled, false);
  for (const id of filesOnly) assert.equal(get(id).disabled, false, id);
});

test('Files recovers on blur when IME omits compositionend and waits for the final filter value', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {get, change, choose, names, entries, selected, actions} = await files();
  const query = get('filter');
  choose('src10', 'src2');
  query.fire('compositionstart');
  change('filter', 'uncommitted');
  query.fire('blur');
  t.mock.timers.tick(100);
  change('filter', 'src2');
  t.mock.timers.tick(79);
  assert.deepEqual(selected(), ['src10', 'src2']);
  assert.equal(entries.disabled, true);
  assert.equal(get('cut').disabled, true);
  get('cut').click();
  t.mock.timers.tick(1);
  assert.deepEqual(names(), ['src2']);
  assert.deepEqual(selected(), ['src2']);
  assert.equal(entries.disabled, false);
  assert.equal(get('cut').disabled, false);
  assert.equal(get('enter').disabled, false);
  assert.deepEqual(actions, [{operation: 'inspect'}]);
});

test('a new Files composition cancels a pending blur fallback', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {get, change, selected, entries} = await files();
  const query = get('filter');
  query.fire('compositionstart');
  query.fire('blur');
  t.mock.timers.tick(90);
  query.fire('compositionstart');
  change('filter', 'uncommitted');
  t.mock.timers.tick(180);
  assert.equal(entries.disabled, true);
  assert.deepEqual(selected(), ['file10.txt']);
  query.value = 'txt';
  query.fire('compositionend', {data: 'txt'});
  assert.equal(entries.disabled, false);
  assert.equal(get('preview').disabled, false);
});

test('switching Files projects discards pending IME blur work and restores only committed filters', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const {get, change, names, entries} = await files(page(), page(remote), page(local));
  const query = get('filter');
  change('filter', 'src');
  query.fire('compositionstart');
  change('filter', 'src10');
  query.fire('blur');
  change('projects', remote.view);
  await settle();
  assert.equal(query.value, '');
  assert.equal(entries.disabled, false);
  change('filter', 'txt');
  // A timeout from the old view must not commit the new project's preedit.
  query.fire('compositionstart');
  change('filter', 'file2');
  t.mock.timers.tick(180);
  assert.equal(entries.disabled, true);
  assert.deepEqual(names(), ['file10.txt', 'file2.txt']);
  query.fire('compositionend', {data: 'file2'});
  assert.deepEqual(names(), ['file2.txt']);
  change('projects', local.view);
  await settle();
  assert.equal(query.value, 'src');
  assert.deepEqual(names(), ['src10', 'src2']);
});

const transfer = {view: remote.view, id: '209e718b-5bd5-442a-a518-5f1774ec28c8'};
const step = {operation: 'cross_project_step', ...transfer};
const cancel = {operation: 'cross_project_cancel', ...transfer};
const target = {view: remote.view, page_id: 'R-page'};
const refresh = {operation: 'browse', selection: target, navigation: {kind: 'refresh'}};
function crossReceipt(direction, changes = {}, clipboard_count = 1) {
  return {kind: 'cross_transfer', clipboard_count, progress: {
    ...transfer, direction, name: 'file10.txt', bytes: 0, total: 0, state: 'running', changed: 0, failures: [], ...changes,
  }};
}
function transferFolder(project, entries, clipboard_count) {
  const reply = page(project, entries, {next: null});
  Object.assign(reply.folder, {streamed_transfers: true, clipboard_count});
  return reply;
}

async function preparePaste(direction, replies, sources = [rows[0]]) {
  const count = sources.length;
  const captured = {kind: 'managed', project: local, changed: 0, failures: [], clipboard_count: count};
  const h = await files(transferFolder(local, sources, 0), captured, transferFolder(remote, [], count), ...replies);
  h.get('transfer').hidden = true;
  const cut = direction === 'move';
  h.choose(...sources.map(item => item.name));
  await h.get(cut ? 'cut' : 'copy').click();
  h.change('projects', remote.view);
  await settle();
  assert.deepEqual(h.actions, [
    {operation: 'inspect'},
    {operation: 'manage', selection: {view: local.view, page_id: 'L-page'},
      management: {kind: 'capture', names: sources.map(item => item.name), cut}},
    {operation: 'select_project', owner: local.view, view: remote.view},
  ]);
  assert.equal(h.get('paste').disabled, false);
  const pending = h.get('paste').click();
  assert.deepEqual(h.actions[3], {operation: 'manage', selection: target, management: {kind: 'paste'}});
  return {...h, pending, steps: () => h.actions.slice(4)};
}

test('cross-project paste refreshes the destination and only a confirmed move consumes the clipboard', async () => {
  for (const direction of ['copy', 'move']) {
    const moving = direction === 'move', remaining = moving ? 0 : 1;
    const copied = crossReceipt(direction, {bytes: 4, total: 4});
    // A move has a separate delete step after publication. Its commit
    // receipt still says running and leaves the source on the clipboard.
    const h = await preparePaste(direction, [
      crossReceipt(direction), crossReceipt(direction, {total: 4}), copied,
      ...(moving ? [copied] : []),
      crossReceipt(direction, {bytes: 4, total: 4, state: 'complete', changed: 1}, remaining),
      transferFolder(remote, [rows[0]], remaining),
    ]);
    await h.pending;
    assert.deepEqual(h.steps(), moving ? [step, step, step, step, refresh] : [step, step, step, refresh]);
    assert.deepEqual(h.names(), ['file10.txt']);
    assert.equal(h.get('status').textContent, 'Pasted 1 entry.');
    assert.equal(h.get('paste').disabled, moving);
    assert.equal(h.get('transfer').hidden, true);
    assert.equal(h.get('close').disabled, false);
  }
});

test('a paste that starts after close retires its original job without updating the replacement page', async () => {
  let start;
  const h = await preparePaste('move', [
    new Promise(resolve => { start = resolve; }),
    transferFolder(local, [rows[3]], 0), crossReceipt('move', {state: 'cancelled'}),
  ]);
  h.get('close').click();
  await settle();
  const status = h.get('status').textContent;
  start(crossReceipt('move'));
  await h.pending;
  assert.deepEqual(h.steps(), [{operation: 'close', view: remote.view}, cancel]);
  assert.deepEqual(h.names(), ['file2.txt']);
  assert.equal(h.get('status').textContent, status);
  assert.equal(h.get('paste').disabled, true);
  assert.equal(h.get('transfer').hidden, true);
});

test('cancel during a pending move waits for the owned step and reports any already published copy', async () => {
  for (const published of [false, true]) {
    const copied = crossReceipt('move', {bytes: 4, total: 4});
    const failures = published ? ['file10.txt was copied before cancellation; the original source was preserved.'] : [];
    let finish;
    const h = await preparePaste('move', [
      crossReceipt('move'), crossReceipt('move', {total: 4}), ...(published ? [copied] : []),
      new Promise(resolve => { finish = resolve; }),
      crossReceipt('move', {bytes: 4, total: 4, state: 'cancelled', failures}),
      ...(published ? [transferFolder(remote, [rows[0]], 1)] : []),
    ]);
    await settle();
    assert.equal(h.get('transfer').hidden, false);
    for (const id of ['projects', 'close', 'paste']) assert.equal(h.get(id).disabled, true, id);
    h.get('transfer-cancel').click();
    assert.equal(h.get('transfer-cancel').disabled, true);
    assert.match(h.get('transfer-message').textContent, /Canceling/);
    assert.deepEqual(h.steps(), published ? [step, step, step] : [step, step]);
    finish(copied);
    await h.pending;
    assert.deepEqual(h.steps(), published ? [step, step, step, cancel, refresh] : [step, step, cancel]);
    assert.match(h.get('status').textContent, /Transfer canceled/);
    if (published) assert.match(h.get('status').textContent, /original source was preserved/);
    assert.deepEqual(h.names(), published ? ['file10.txt'] : []);
    assert.equal(h.get('paste').disabled, false);
    assert.equal(h.get('transfer').hidden, true);
  }
});

test('cancellation after five earlier failures keeps the published-copy warning visible', async () => {
  const skipped = Array.from({length: 5}, (_, i) => ({...rows[0], name: `skip${i}.txt`}));
  const sources = [...skipped, rows[0]];
  const receipt = changes => crossReceipt('move', changes, sources.length);
  const failures = skipped.map(item => `${item.name}: source changed`);
  const warning = 'file10.txt was copied before cancellation; the original source was preserved.';
  const copied = {total: 4, bytes: 4, failures};
  let publish;
  const h = await preparePaste('move', [
    receipt({name: skipped[0].name}),
    ...skipped.map(({name}, i) => receipt({name, failures: failures.slice(0, i + 1)})),
    receipt({total: 4, failures}), receipt(copied),
    new Promise(resolve => { publish = resolve; }),
    receipt({...copied, state: 'cancelled', failures: [...failures, warning]}),
    transferFolder(remote, [rows[0]], sources.length),
  ], sources);
  await settle();
  h.get('transfer-cancel').click();
  publish(receipt(copied));
  await h.pending;
  assert.deepEqual(h.steps().slice(-2), [cancel, refresh]);
  assert.ok(h.get('status').textContent.includes(warning));
  assert.equal(h.get('paste').disabled, false);
});

test('a partial cross-project copy can reduce the total when the native helper drops unfinished bytes', async () => {
  const entries = [rows[0], rows[3]];
  const receipt = changes => crossReceipt('copy', changes, 2);
  const first = {total: 4, bytes: 4, changed: 1};
  const h = await preparePaste('copy', [
    receipt({}), receipt({total: 4}), receipt({total: 4, bytes: 4}), receipt(first),
    receipt({...first, total: 10, name: 'file2.txt'}),
    receipt({...first, name: 'file2.txt', state: 'complete', failures: ['file2.txt: source changed']}),
    transferFolder(remote, [rows[0]], 2),
  ], entries);
  await h.pending;
  assert.deepEqual(h.steps(), [step, step, step, step, step, refresh]);
  assert.match(h.get('status').textContent, /Pasted 1 entry.*file2\.txt: source changed/);
  assert.equal(h.get('paste').disabled, false);
});

test('an invalid initial paste receipt cannot report success, empty the clipboard or step another project', async () => {
  for (const changes of [{state: 'complete', changed: 1}, {state: 'unknown'}, {view: local.view}]) {
    const h = await preparePaste('move', [crossReceipt('move', changes, changes.changed ? 0 : 1)]);
    await h.pending;
    assert.deepEqual(h.steps(), []);
    assert.ok(h.get('status').textContent);
    assert.doesNotMatch(h.get('status').textContent, /Pasted/);
    assert.equal(h.get('paste').disabled, false);
    assert.equal(h.get('transfer').hidden, true);
  }
});

test('invalid cross-project completion cancels only the original transfer and keeps prior clipboard state', async () => {
  for (const [changes, count] of [
    [{id: 'c3c94547-b15b-4447-a276-b47752977e8e'}, 0], [{view: local.view}, 0],
    [{direction: 'copy'}, 0], [{bytes: 5}, 0], [{changed: 2}, 0],
    [{failures: [null]}, 0], [{}, -1],
  ]) {
    const copied = crossReceipt('move', {bytes: 4, total: 4});
    const h = await preparePaste('move', [
      crossReceipt('move'), crossReceipt('move', {total: 4}), copied, copied,
      crossReceipt('move', {state: 'complete', bytes: 4, total: 4, changed: 1, ...changes}, count),
      crossReceipt('move', {state: 'cancelled', bytes: 4, total: 4}),
    ]);
    await h.pending;
    assert.deepEqual(h.steps(), [step, step, step, step, cancel], JSON.stringify({changes, count}));
    assert.ok(h.get('status').textContent);
    assert.doesNotMatch(h.get('status').textContent, /Pasted/);
    assert.equal(h.get('paste').disabled, false);
    assert.equal(h.get('transfer').hidden, true);
    assert.equal(h.get('projects').disabled, false);
  }
});

test('Files Escape returns from Go to through the preview and list without discarding the download pin', async () => {
  const {document, get, entries, key, selected, actions} = await files(page(), previewReceipt('text'), {kind:'error'});
  document.getElementById('terminal-tools').dataset.center = 'ssh-files';
  let closed = 0;
  document.getElementById('center-back').addEventListener('click', () => closed++);
  const section = get('snapshot'), text = get('text'), position = get('goto-line');
  section.contains = node => node === text || node === position;
  await get('preview').click();
  const escape = extra => section.fire('keydown', {
    key:'Escape', code:'Escape', target:document.activeElement, preventDefault() {}, stopPropagation() {}, ...extra,
  });
  position.value = '1:2';
  text.scrollTop = 80;
  position.focus();
  escape({isComposing:true});
  assert.equal(document.activeElement, position);
  escape();
  assert.equal(document.activeElement, text);
  escape();
  assert.equal(document.activeElement, entries);
  assert.deepEqual(selected(), ['file10.txt']);
  assert.equal(section.hidden, false);
  assert.equal(text.scrollTop, 80);
  assert.equal(position.value, '1:2');
  assert.deepEqual(actions.map(action => action.operation), ['inspect','read']);
  key('entries', 'Escape', {repeat:true});
  key('entries', 'Escape', {keyCode:229});
  assert.equal(closed, 0);
  assert.equal(key('entries', 'Escape'), true);
  assert.equal(closed, 1);
  await get('download').click();
  assert.deepEqual(actions.at(-1).expected, fileReference('text').version);
});

test('Escape cannot restore a hidden, inactive or retired Files preview', async () => {
  const {document, get, key, change} = await files(page(), previewReceipt('text'));
  const tools = document.getElementById('terminal-tools'), section = get('snapshot'), text = get('text');
  section.contains = node => node === text;
  await get('preview').click();
  const escape = () => section.fire('keydown', {
    key:'Escape', code:'Escape', target:text, preventDefault() {}, stopPropagation() {},
  });
  text.focus();
  tools.dataset.center = 'local-notebook';
  escape();
  assert.equal(document.activeElement, text);
  assert.equal(key('entries', 'Escape'), false);
  tools.dataset.center = 'ssh-files';
  section.hidden = true;
  escape();
  assert.equal(document.activeElement, text);
  section.hidden = false;
  get('kind').focus();
  escape();
  assert.equal(document.activeElement, get('kind'));
  change('filter','absent');
  escape();
  assert.equal(section.hidden, true);
  assert.equal(document.activeElement, get('kind'));
});

test('a repeated preview preserves a live search and scroll only for unchanged snapshot text', async () => {
  const pending = Promise.withResolvers();
  const {get, document} = await files(page(), previewReceipt('one\ntwo'), pending.promise, previewReceipt('updated'));
  await get('preview').click();
  const reading = get('preview').click();
  const find = get('find'), position = get('goto-line'), text = get('text');
  find.focus();
  find.value = 'missing';
  find.fire('input');
  find.fire('compositionstart');
  find.value = 'missingni';
  find.fire('input', {isComposing: true});
  position.value = '2';
  text.scrollTop = 180;
  pending.resolve(previewReceipt('one\ntwo'));
  await reading;
  assert.equal(document.activeElement, find);
  assert.equal(find.value, 'missingni');
  find.value = 'missing你';
  find.fire('compositionend', {data: '你'});
  assert.equal(get('find-status').textContent, 'No matches');
  assert.equal(position.value, '2');
  assert.equal(text.scrollTop, 180);
  await get('preview').click();
  assert.equal(find.value, '');
  assert.equal(position.value, '');
  assert.equal(text.scrollTop, 0);
  assert.equal(text.textContent, 'updated');
});

test('a failed Close restores the displayed preview and its download guard', async () => {
  const reading = Promise.withResolvers(), closing = Promise.withResolvers();
  const {get, actions, document} = await files(page(), previewReceipt('one'), reading.promise, closing.promise,
    downloadReceipt('two'), {kind: 'closed'});
  await get('preview').click();
  const refresh = get('preview').click();
  get('close').focus();
  get('close').click();
  document.activeElement = document.body = {};
  assert.equal(get('snapshot').hidden, true);
  closing.reject(Error('Project is busy.'));
  await settle();
  reading.resolve(previewReceipt('two'));
  await refresh;
  assert.equal(get('status').textContent, 'Project is busy.');
  assert.equal(document.activeElement, get('close'));
  assert.equal(get('snapshot').hidden, false);
  assert.equal(get('text').textContent, 'one');
  await get('download').click();
  assert.deepEqual(actions.at(-1).expected, fileReference('one').version);
  assert.match(get('status').textContent, /version changed/);
  get('close').click();
  await settle();
  assert.equal(get('snapshot').hidden, true);
  assert.equal(get('text').textContent, '');
  assert.equal(get('version').textContent, '');
});

test('following a new directory restores focus only when the retired preview still owns it', async t => {
  let scheduled;
  t.mock.method(globalThis, 'setTimeout', callback => { scheduled = callback; return 0; });
  for (const target of ['find', 'text', 'kind']) {
    const {get, document} = filesDocument();
    const pending = Promise.withResolvers();
    installSshFiles(document, async (_, {action}) => {
      if (action.operation === 'inspect') return page();
      if (action.operation === 'read') return previewReceipt('one');
      return pending.promise;
    }, {getTerminal: () => ({owner: 'terminal', location: 'local'})});
    await settle();
    get('snapshot').contains = node => node === get('find') || node === get('text');
    await get('preview').click();
    get('follow-terminal').checked = true;
    get('follow-terminal').fire('change');
    const moving = scheduled();
    get(target).focus();
    pending.resolve(page(local, rows, {path: 'child'}));
    await moving;
    assert.equal(get('snapshot').hidden, true);
    assert.equal(get('text').textContent, '');
    assert.equal(document.activeElement, get(target === 'kind' ? 'kind' : 'filter'));
  }
});

test('Files displays reversible names without changing a lookup, preview or clipboard operation', async () => {
  const names = ['hello, 世界.md', 'a b', 'a  b', ' a b', 'a b ', 'a\u00a0b', 'a\u200bb', 'a\u202eb',
    'a\\u200bb', 'a"b', 'a\u034fb', 'a\u2060b', 'a\u{e0001}b', 'a\u2028b', 'a\u200db'];
  const list = names.map(name => ({name, kind: 'file', stamp: name}));
  const target = 'a\u200bb';
  const {get, entries, choose, change, actions} = await files(page(local, list),
    previewReceipt('x', fileReference('x', target)), {kind: 'managed', project: local, clipboard_count: 1, failures: []});
  const labels = entries.options.map(option => option.textContent);
  assert.deepEqual(labels.slice(0, 2), names.slice(0, 2));
  assert.equal(new Set(labels).size, names.length);
  for (const [index, option] of entries.options.entries()) {
    assert.equal(option.title, option.textContent);
    assert.doesNotMatch(option.title, /[\p{Cf}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}]|^ | $|  /u);
    assert.equal(JSON.parse('"' + option.title + '"'), names[index]);
    assert.equal(option.value, names[index]);
  }
  choose(target);
  change('filter', '\u200b');
  assert.deepEqual(entries.options.map(option => option.value), [target]);
  await get('preview').click();
  assert.equal(actions.at(-1).name, target);
  assert.ok(get('version').textContent.includes('/work/a\\u200bb · SHA-256'));
  await get('copy').click();
  assert.deepEqual(actions.at(-1).management.names, [target]);
  assert.equal(projectRelative('/work', '/work/ a /' + target), ' a /' + target);
});

test('Files deletion confirms every name separately while preserving the exact selected entries', async () => {
  const names = ['a, b', 'c', 'a', 'b, c', 'script', 'scr\u200bipt', '"', ' x ', 'a\u202eb', 'a\\u202eb'];
  const original = page(local, names.map(name => ({name, kind: 'file', stamp: name})));
  const {get, choose, actions} = await files(original, {kind: 'managed', project: local, clipboard_count: 0,
    failures: [], changed: names.length}, page(local, []));
  const dialog = get('delete-dialog');
  dialog.showModal = () => {dialog.open = true;};
  dialog.close = () => {dialog.open = false;};
  choose(...names);
  get('delete').click();
  const lines = get('delete-description').textContent.split('\n');
  assert.equal(get('delete-title').textContent, 'Delete 10 entries?');
  assert.deepEqual(lines.slice(1).map(line => JSON.parse(line)), names);
  assert.doesNotMatch(get('delete-description').textContent, /[\p{Cf}\p{Default_Ignorable_Code_Point}]/u);
  get('delete-form').fire('submit', {preventDefault() {}});
  await settle();
  assert.deepEqual(actions[1].management, {kind: 'delete', names});
});

test('Files warns before recursive deletion, resets the list and keeps cancel free of side effects', async () => {
  const {get, choose, actions, api} = await files();
  const dialog = get('delete-dialog');
  dialog.showModal = () => {dialog.open = true;};
  dialog.close = () => {dialog.open = false; dialog.fire('close');};
  choose('src10');
  get('delete').click();
  assert.ok(api.editing());
  assert.equal(get('delete-title').textContent, 'Delete 1 entry?');
  assert.match(get('delete-description').textContent, /all their contents will be deleted/);
  get('delete-description').scrollTop = 100;
  get('delete-cancel').click();
  assert.ok(!api.editing());
  choose('file2.txt');
  get('delete').click();
  assert.equal(get('delete-description').scrollTop, 0);
  assert.equal(get('delete-description').textContent, 'Local · /work\n"file2.txt"');
  get('delete-cancel').click();
  assert.deepEqual(actions.map(a => a.operation), ['inspect']);
});

test('Files keeps invalid and unchanged renames in the dialog and submits an exact valid name only once', async () => {
  const oldName = rows[0].name;
  const newName = ' ' + '文'.repeat(84) + '  ';
  const {get, actions} = await files(page(), {kind: 'managed', project: local, clipboard_count: 0,
    failures: [], changed: 1}, page(local, [{...rows[0], name: newName}]));
  const dialog = get('rename-dialog');
  const name = get('rename-name');
  const confirm = get('rename-confirm');
  const submit = () => get('rename-form').fire('submit', {preventDefault() {}});
  dialog.showModal = () => {dialog.open = true;};
  dialog.close = () => {dialog.open = false;};
  get('rename').click();
  assert.equal(name.value, oldName);
  assert.ok(confirm.disabled);
  assert.equal(get('rename-error').textContent, '');
  submit();
  for (const value of ['../outside', '.', '', newName + 'a']) {
    name.value = value;
    name.fire('input');
    assert.ok(confirm.disabled);
    assert.ok(get('rename-error').textContent);
    submit();
    assert.ok(dialog.open);
  }
  assert.equal(actions.length, 1);
  name.value = newName;
  name.fire('input');
  assert.equal(get('rename-error').textContent, '');
  assert.ok(!confirm.disabled);
  submit();
  submit();
  await settle();
  assert.ok(!dialog.open);
  assert.deepEqual(actions.filter(a => a.operation === 'manage').map(a => a.management),
    [{kind: 'rename', name: oldName, new_name: newName}]);
});

test('Files waits for the IME commit and never promotes the same pointer press into a rename', async () => {
  const {get, actions} = await files(page(), {kind: 'managed', project: local, clipboard_count: 0,
    failures: [], changed: 1}, page());
  const dialog = get('rename-dialog');
  const name = get('rename-name');
  const confirm = get('rename-confirm');
  const submit = () => get('rename-form').fire('submit', {preventDefault() {}});
  dialog.showModal = () => {dialog.open = true;};
  dialog.close = () => {dialog.open = false; dialog.fire('close');};
  get('rename').click();
  name.fire('compositionstart');
  name.value = 'zhong';
  name.fire('input', {isComposing: true});
  assert.ok(confirm.disabled);
  let prevented = false;
  dialog.fire('cancel', {preventDefault() { prevented = true; }});
  assert.ok(prevented, 'Escape dismisses the candidate without closing the rename dialog');
  prevented = false;
  confirm.fire('pointerdown', {preventDefault() { prevented = true; }});
  assert.ok(prevented);
  submit();
  name.fire('compositionend', {data: ''});
  assert.ok(confirm.disabled);
  submit();
  assert.equal(actions.length, 1);
  name.value = '中';
  name.fire('input');
  name.fire('keyup', {isComposing: false});
  assert.ok(!confirm.disabled);
  confirm.fire('pointerdown', {preventDefault() { assert.fail('blocked committed text'); }});
  submit();
  await settle();
  assert.deepEqual(actions[1].management, {kind: 'rename', name: rows[0].name, new_name: '中'});
});

test('Files returns Ctrl+F to the list immediately after Escape even before the queued close event', async () => {
  for (const kind of ['delete', 'rename']) {
    const {get, api, document, key} = await files();
    const dialog = get(kind + '-dialog');
    dialog.showModal = () => {dialog.open = true;};
    get(kind).click();
    assert.ok(api.editing());
    assert.ok(!key(kind, 'f', {ctrlKey: true}));
    dialog.open = false;
    assert.ok(!api.editing());
    assert.ok(key(kind, 'f', {ctrlKey: true}));
    assert.equal(document.activeElement, get('filter'));
    get(kind).click();
    dialog.fire('close');
    assert.ok(api.editing());
  }
});

test('Creating files and folders requires a committed, valid UTF-8 name and returns focus to the field', async () => {
  for (const kind of ['mkdir', 'new-file']) {
    const name = ' 文.txt ';
    const receipt = kind === 'mkdir'
      ? {kind: 'created_directory', project: local, path: name}
      : {kind: 'managed', project: local, clipboard_count: 0, failures: [], changed: 1};
    const {get, document, actions} = await files(page(), receipt, page());
    const field = get('name');
    const submit = () => get('new-directory').fire('submit', {preventDefault() {}});
    const activate = () => kind === 'mkdir' ? submit() : get(kind).fire('click');
    field.focus();
    field.value = '文'.repeat(86);
    field.fire('input');
    assert.match(get('name-error').textContent, /255 UTF-8 bytes/);
    assert.ok(get(kind).disabled);
    activate();
    field.fire('compositionstart');
    field.value = 'wen';
    field.fire('input', {isComposing: true});
    let prevented = false;
    get(kind).fire('pointerdown', {preventDefault() { prevented = true; }});
    assert.ok(prevented);
    assert.ok(get(kind).disabled);
    activate();
    field.fire('compositionend', {data: ''});
    activate();
    assert.equal(actions.length, 1);
    field.value = name;
    field.fire('input');
    field.fire('keyup', {isComposing: false});
    assert.ok(!get(kind).disabled);
    assert.equal(get('name-error').textContent, '');
    get(kind).focus();
    await activate();
    await settle();
    assert.equal(kind === 'mkdir' ? actions[1].name : actions[1].management.name, name);
    assert.equal(actions[1].operation, kind === 'mkdir' ? 'create_directory' : 'manage');
    assert.equal(field.value, '');
    assert.equal(document.activeElement, field);
  }
});

test('a Create file collision keeps the exact draft only in the same folder', async () => {
  for (const stamp of ['root', 'replaced']) {
    const {get, document} = await files(page(),
      {kind: 'managed', project: local, clipboard_count: 0, changed: 0, failures: ['Name in use']},
      page(local, rows, {folder_stamp: stamp}));
    get('name').value = ' Untitled file.txt ';
    get('name').fire('input');
    get('new-file').focus();
    await get('new-file').click();
    assert.match(get('status').textContent, /Name in use/);
    assert.equal(get('name').value, stamp === 'root' ? ' Untitled file.txt ' : '');
    assert.equal(document.activeElement, get('name'));
  }
});
