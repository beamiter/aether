import assert from 'node:assert/strict';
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
    document.getElementById(panel).fire('keydown', {key, target: get(target),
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

test('preview follows exact selection through sort and retires when filtered out', async () => {
  const reference = {source: 'ssh_project', project: local, path: 'file10.txt', version: {bytes: 1, sha256: 'f'.repeat(64)}};
  const {get, actions, change} = await files(page(), {kind: 'preview', preview: {reference, text: 'x'}});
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

test('Files Ctrl+F and Down preserve IME and multiple selection and never activate an entry', async () => {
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
  assert.deepEqual(selected(), ['src10', 'src2']);
  get('filter').value = 'src';
  get('filter').fire('compositionend');
  assert.equal(key('filter', 'ArrowDown', {keyCode: 229}), false);
  assert.equal(key('filter', 'ArrowDown'), true);
  assert.equal(document.activeElement, entries);
  assert.deepEqual(selected(), ['src10', 'src2']);
  api.filter('absent');
  assert.equal(key('filter', 'ArrowDown'), false);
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
