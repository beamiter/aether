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

test('passive terminal follow keeps the current Files page available for filtering and selection', async t => {
  function element() {
    const handlers = new Map();
    return {
      open: true, value: '', checked: false, options: [],
      addEventListener(name, handler) { handlers.set(name, handler); },
      fire(name) { return handlers.get(name)?.(); },
      replaceChildren() { this.options = []; },
      append(child) { this.options.push(child); },
      get selectedOptions() { return this.options.filter(option => option.selected); },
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
  assert.equal(entries.disabled, true);
  finish({kind: 'terminal_directory_unchanged'});
  await manual;
  assert.equal(filter.disabled, false);
});
