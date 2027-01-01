import test from 'node:test';
import assert from 'node:assert/strict';
import {installWorkflows} from '../web/workflows.js';

const turn = () => new Promise(resolve => setImmediate(resolve));
const sameTitle = {catalogId: 'catalog', rows: [{name: 'Local report'}]};

test('an unchanged workflow title is not selectable until the current query rendered', async () => {
  const makeElement = () => ({
    dataset: {}, children: [], listeners: {}, parentElement: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, listener) { this.listeners[name] = listener; },
    setAttribute() {}, removeAttribute() {}, focus() {},
  });
  const elements = new Map();
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, makeElement());
    return elements.get(selector);
  };
  const pending = [];
  let selections = 0;
  const owner = {session: 'local', epoch: 1};
  const workflows = installWorkflows({querySelector: element, createElement: makeElement}, {
    context: () => ({owner, prompt: 'prompt'}),
    retained: () => true,
    invoke: request => {
      if (request.action === 'open') return Promise.resolve(sameTitle);
      if (request.action === 'search') {
        return new Promise((resolve, reject) => pending.push({query: request.query, resolve, reject}));
      }
      assert.equal(request.action, 'select');
      selections++;
      return Promise.resolve({name: 'Local report', command: 'printf report', args: []});
    },
  });
  const results = element('#workflow-results');
  const search = element('#workflow-search');
  const currentButton = () => results.children[0].children[0];
  const enter = value => {
    search.value = value;
    search.listeners.input();
  };

  workflows.toggle();
  await turn();
  assert.equal(results.dataset.searchReady, 'true');

  enter('native-report');
  pending.shift().resolve(sameTitle);
  await turn();
  const intermediate = currentButton();
  assert.equal(intermediate.textContent, 'Local report');
  assert.equal(results.dataset.searchReady, 'true');

  enter('native-report-fixture');
  assert.equal(results.dataset.searchReady, 'false');
  assert.equal(currentButton(), intermediate, 'the old title still matches while search is pending');
  await intermediate.listeners.click();
  assert.equal(selections, 0);
  const current = pending.shift();
  assert.equal(current.query, 'native-report-fixture');
  current.reject(new Error('search interrupted'));
  await turn();
  assert.equal(results.dataset.searchReady, 'false', 'failure cannot promote the old rows');
  await intermediate.listeners.click();
  assert.equal(selections, 0);

  enter('native-report-fixture');
  pending.shift().resolve(sameTitle);
  await turn();
  assert.notEqual(currentButton(), intermediate);
  assert.equal(currentButton().textContent, intermediate.textContent);
  assert.equal(results.dataset.searchReady, 'true');
  await currentButton().listeners.click();
  assert.equal(selections, 1);
  assert.equal(element('#workflow-fields').hidden, false);
});

function setup(invoke, confirm = receipt => receipt(null)) {
  const elements = new Map(), insertions = [], requests = [];
  const makeElement = () => ({
    dataset: {}, attributes: {}, children: [], listeners: {}, parentElement: {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, listener) {
      const previous = this.listeners[name];
      this.listeners[name] = previous ? event => { previous(event); return listener(event); } : listener;
    },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
    contains(target) { return document.activeElement === target; },
    getBoundingClientRect() { return this.rect ?? {top: 0, bottom: 0}; },
    select() { this.selected = true; },
    focus() {
      if (document.activeElement !== this) document.activeElement?.listeners.blur?.();
      document.activeElement = this;
      this.listeners.focus?.();
    },
  });
  const element = selector => {
    if (!elements.has(selector)) elements.set(selector, Object.assign(makeElement(), {id: selector.slice(1)}));
    return elements.get(selector);
  };
  const document = {...makeElement(), defaultView: makeElement(), querySelector: element, createElement: makeElement};
  const get = name => element('#workflow-' + name);
  const owner = {session: 'original', epoch: 3};
  let context = {owner, prompt: 'prompt'};
  const workflows = installWorkflows(document, {
    context: () => context,
    retained: target => target === owner,
    invoke: request => { requests.push(request); return invoke(request); },
    insert: async (request, target, receipt) => { insertions.push({request, target}); return confirm(receipt); },
    returnToTerminal() {}, announce() {},
  });
  const search = get('search');
  return {
    get, search, workflows, requests, insertions, document,
    sidebar: element('#sidebar-workflow-list'),
    focus: () => document.activeElement,
    button: index => get('results').children[index].children[0],
    key(key, extra = {}, target = get('picker')) {
      const event = {key, currentTarget: target, target: document.activeElement,
        preventDefault() { this.defaultPrevented = true; }, ...extra};
      if (target !== document) document.listeners.keydown?.(event);
      target.listeners.keydown(event);
      return Boolean(event.defaultPrevented);
    },
    type(value) { search.value = value; search.listeners.input(); },
    peer() {
      context = {owner: {session: 'peer', epoch: 4}, prompt: 'next'};
      workflows.updateOwner();
    },
  };
}

const list = (...names) => ({catalogId: 'native', rows: names.map(name => ({name, description: 'Help for ' + name}))});
const fields = name => ({name, command: 'printf {value}-{suffix}', args: [
  {name: 'value', description: 'Report contents', default: null},
  {name: 'suffix', description: 'Report format', default: 'csv'},
]});

test('workflow keyboard navigation and Back retain the selected name across reordered matches', async () => {
  const rows = Array.from({length: 10}, (_, index) => 'Recipe ' + index);
  const h = setup(async request => {
    if (request.action === 'open') return list(...rows);
    if (request.action === 'search') return list('Recipe 9', 'Recipe 5', 'Recipe 0');
    return fields(request.name);
  });
  h.workflows.toggle();
  await turn();
  h.get('results').clientHeight = 265;
  h.get('results').children.forEach((item, i) => { item.offsetTop = i * 44; });
  const ctrl = {ctrlKey: true};
  assert(!h.key('Home'));
  assert(h.key('n', ctrl));
  assert.equal(h.focus(), h.button(0));
  assert(h.key('PageDown'));
  assert.equal(h.focus(), h.button(6));
  assert(h.key('End', ctrl));
  assert.equal(h.focus(), h.button(9));
  assert(h.key('Home', ctrl));
  assert(h.key('PageDown'));
  assert(h.key('p', ctrl));
  assert.equal(h.focus(), h.button(5));
  assert.equal(h.sidebar.children[5].attributes['aria-current'], 'true');
  h.search.focus();
  h.type('Recipe');
  await turn();
  assert.equal(h.button(1).attributes['aria-current'], 'true');
  assert.equal(h.sidebar.children[1].attributes['aria-current'], 'true');
  assert(h.key('Enter'));
  await turn();
  assert.equal(h.get('title').textContent, 'Recipe 5');
  assert.equal(h.insertions.length, 0);
  h.get('back').listeners.click();
  assert.equal(h.search.value, 'Recipe');
  assert.equal(h.focus(), h.button(1));
  assert.equal(h.get('results').dataset.searchReady, 'true');
  h.sidebar.children[1].focus();
  assert(h.key('ArrowDown', {}, h.sidebar));
  assert.equal(h.focus(), h.sidebar.children[2]);
  assert(h.key('Escape', {}, h.sidebar));
  assert(h.get('picker').hidden);
});

test('workflow argument Enter inserts once into the original shell, preserving IME and repeat safety', async () => {
  const h = setup(async request => request.action === 'select' ? fields(request.name) : list('Report'));
  h.workflows.toggle();
  await turn();
  for (const extra of [{isComposing:true}, {keyCode:229}, {getModifierState: () => true}, {shiftKey:true}]) {
    assert(!h.key('Enter', extra));
    assert(!h.key('ArrowDown', extra));
    assert(!h.key('Escape', extra));
  }
  assert.equal(h.requests.length, 1);
  assert(h.key('Enter'));
  await turn();
  const [first, second, reset] = h.get('args').children;
  assert.equal(h.focus(), first.children[1]);
  assert.equal(h.focus().attributes['aria-required'], 'true');
  assert.equal(first.children[2].textContent, 'Report contents');
  first.children[1].value = 'discard';
  second.children[1].value = 'text';
  reset.listeners.click();
  assert.equal(first.children[1].value, '');
  assert.equal(second.children[1].value, 'csv');
  first.children[1].value = 'alpha beta';
  h.peer();
  assert.equal(h.get('insert').textContent, 'Insert in shell 3');
  assert(!h.key('Enter', {isComposing: true}));
  assert(h.key('Enter', {repeat: true}));
  assert.equal(h.insertions.length, 0);
  assert(h.key('Enter'));
  await turn();
  assert.deepEqual(h.insertions, [{request: {catalogId: 'native', name: 'Report',
    values: {value: 'alpha beta', suffix: 'csv'}}, target: {session: 'original', epoch: 3}}]);
  assert(h.get('picker').hidden);
  assert.equal(h.get('args').children.length, 0);
  assert(h.workflows.consumeEnterRepeat({key: 'Enter', repeat: true}));
  assert(!h.workflows.consumeEnterRepeat({key: 'Enter'}));
});

test('fast workflow Enter waits for the latest search even after an earlier request fails', async () => {
  const pending = [];
  const h = setup(request => {
    if (request.action === 'open') return list('Initial');
    if (request.action === 'search') return new Promise((resolve, reject) => pending.push({query: request.query, resolve, reject}));
    return fields(request.name);
  });
  h.workflows.toggle();
  await turn();
  h.type('old');
  h.type('latest');
  assert(h.key('Enter'));
  pending.shift().reject(new Error('interrupted'));
  await turn();
  assert.equal(pending[0].query, 'latest');
  pending.shift().resolve(list('New'));
  await turn();
  assert.deepEqual(h.requests.at(-1), {action: 'select', catalogId: 'native', name: 'New'});
  assert.equal(h.get('title').textContent, 'New');
  assert.equal(h.insertions.length, 0);
});

test('blur, a newer query or a new prompt cancels pending workflow review', async () => {
  for (const cancel of ['blur', 'query', 'owner']) {
    const pending = [];
    const h = setup(request => request.action === 'search'
      ? new Promise(resolve => pending.push(resolve)) : list('Initial'));
    h.workflows.toggle('abc');
    h.key('Enter');
    await turn();
    if (cancel === 'blur') h.get('close').focus();
    if (cancel === 'query') h.type('abcd');
    if (cancel === 'owner') h.peer();
    pending.shift()(list('Other'));
    await turn();
    if (pending.length) { pending.shift()(list('Latest')); await turn(); }
    assert.equal(h.requests.filter(request => request.action === 'select').length, 0);
    assert.equal(h.insertions.length, 0);
  }
});

test('stale workflow buttons, late selections and foreign catalogs cannot replace a newer result', async () => {
  const pending = [];
  const h = setup(request => {
    if (request.action === 'select') return new Promise(resolve => pending.push(resolve));
    if (request.query === 'foreign') return {...list('Hidden'), catalogId: 'other'};
    return list('Report');
  });
  h.workflows.toggle();
  await turn();
  const obsolete = h.button(0);
  h.key('Enter');
  h.type('report');
  await turn();
  await obsolete.listeners.click();
  assert.equal(pending.length, 1);
  h.key('Enter');
  assert.equal(pending.length, 2);
  pending.shift()(fields('Report'));
  await turn();
  assert(h.get('fields').hidden);
  pending.shift()(fields('Report'));
  await turn();
  assert(!h.get('fields').hidden);
  h.get('back').listeners.click();
  h.search.focus();
  h.type('foreign');
  await turn();
  assert.equal(h.get('results').dataset.searchReady, 'false');
  assert.match(h.get('status').textContent, /library changed/);
  h.key('Enter');
  await turn();
  assert.equal(pending.length, 0);
});

test('holding Enter through picker dismissal cannot send a repeat to the terminal', async () => {
  let resolve;
  const h = setup(() => new Promise(done => { resolve = done; }));
  h.workflows.toggle();
  await turn();
  h.key('Enter');
  h.key('Escape');
  assert(h.workflows.consumeEnterRepeat({key: 'Enter', repeat: true}));
  resolve(list('Late'));
  await turn();
  assert.equal(h.requests.length, 1);
  assert.equal(h.insertions.length, 0);
  assert(h.get('picker').hidden);
  assert(!h.workflows.consumeEnterRepeat({key: 'Enter', repeat: false}));
});

test('workflow discovery shows file and tags, with setup path on demand and a separate review step', async () => {
  const row = {name: 'Report', description: 'Generate report', source: 'User config · report.yml', tags: ['local', 'report']};
  const h = setup(async request => request.action === 'select' ? fields(request.name) : {
    catalogId: 'native', rows: [row], total: 30, configDir: '/configured <folder>/aether/workflows',
  });
  h.workflows.toggle();
  await turn();
  assert.match(h.get('status').textContent, /1 of 30 workflows/);
  const description = h.get('results').children[0].children[1];
  assert.equal(description.textContent, row.description);
  assert.equal(description.children[0].textContent, 'User config · report.yml · #local · #report');
  assert.equal(h.button(0).attributes['aria-describedby'], description.id);
  assert(h.get('location').hidden);
  h.get('help').listeners.click();
  assert(!h.get('location').hidden);
  assert.equal(h.get('help').attributes['aria-expanded'], 'true');
  assert.match(h.get('location').textContent, /\/configured <folder>\/aether\/workflows/);
  await h.button(0).listeners.click();
  assert(h.get('location').hidden);
  assert(h.get('reload').hidden);
  assert.equal(h.get('origin').textContent, description.children[0].textContent);
  assert.equal(h.get('args').children[0].children[0], 'value (required)');
  assert.equal(h.get('args').children[1].children[0], 'suffix');
  h.get('close').listeners.click();
  assert.equal(h.get('location').textContent, '');
  assert.equal(h.get('origin').textContent, '');
  assert.equal(h.insertions.length, 0);
});

test('manual workflow reload preserves query and selection, rejects old buttons and never inserts', async () => {
  let generation = 0;
  const h = setup(async request => {
    if (request.action === 'open') generation++;
    const rows = generation === 1 ? list('Build', 'Test') : request.action === 'open'
      ? list('Build') : list('Deploy', 'Build', 'Test');
    return {...rows, catalogId: 'catalog-' + generation};
  });
  h.workflows.toggle('project');
  await turn();
  const old = h.button(1);
  old.focus();
  h.get('reload').listeners.click();
  await turn();
  assert.equal(h.search.value, 'project');
  assert.equal(h.focus(), h.search);
  assert.equal(h.button(2).attributes['aria-current'], 'true');
  assert.deepEqual(h.requests.at(-1), {action: 'search', query: 'project', catalogId: 'catalog-2'});
  await old.listeners.click();
  assert.equal(h.requests.filter(request => request.action === 'select').length, 0);
  assert.equal(h.insertions.length, 0);
});

test('workflow reload can recover an empty or failed library without switching prompts', async () => {
  let attempt = 0;
  const h = setup(async () => {
    if (++attempt === 1) throw new Error('library unavailable');
    if (attempt === 2) return {...list(), empty: true};
    return list('Discovered');
  });
  h.workflows.toggle();
  await turn();
  assert.match(h.get('status').textContent, /unavailable/);
  assert(!h.get('reload').disabled);
  h.get('reload').listeners.click();
  await turn();
  assert.match(h.get('status').textContent, /Add workflows/);
  h.get('help').listeners.click();
  assert.match(h.get('location').textContent, /AETHER_WORKFLOW_DIR/);
  h.get('reload').listeners.click();
  await turn();
  assert.equal(h.button(0).textContent, 'Discovered');
  assert.equal(h.insertions.length, 0);
});

test('workflow preedit cancels pending Enter and locks old rows through the WebKitGTK commit gap', async () => {
  const searches = [];
  const h = setup(request => request.action === 'search'
    ? new Promise(resolve => searches.push({query: request.query, resolve})) : list('Initial'));
  h.workflows.toggle();
  await turn();
  h.type('old');
  h.key('Enter');
  h.search.listeners.compositionstart();
  h.search.value = 'zhong';
  h.search.listeners.input({isComposing: true});
  searches[0].resolve(list('Old'));
  await turn();
  assert.equal(h.button(0).textContent, 'Initial');
  assert.equal(h.workflows.canSearch(), false);
  h.search.value = '';
  h.search.listeners.compositionend({data: ''});
  h.key('Enter');
  h.key('Escape');
  h.get('reload').listeners.click();
  h.workflows.toggle('another');
  assert(h.get('reload').disabled && h.button(0).disabled && h.sidebar.children[0].disabled);
  await h.button(0).listeners.click();
  await h.sidebar.children[0].listeners.click();
  assert.equal(h.requests.length, 2);
  h.type('中');
  assert.equal(searches.length, 1);
  h.search.listeners.compositionend({data: '中'});
  h.search.listeners.input();
  assert.deepEqual(searches.map(item => item.query), ['old', '中']);
  searches[1].resolve(list('中文'));
  await turn();
  assert.equal(h.requests.length, 3, 'no pending Enter carried into the new results');
  assert.equal(h.button(0).textContent, '中文');
  assert(!h.button(0).disabled && !h.sidebar.children[0].disabled);
  assert.equal(h.workflows.canSearch(), true);
});

test('a canceled preedit revokes an in-flight preview even when the query returns to its old value', async () => {
  let resolve;
  const h = setup(request => request.action === 'select'
    ? new Promise(done => { resolve = done; }) : list('Report'));
  h.workflows.toggle();
  h.search.listeners.input({isComposing: true});
  await turn();
  assert(h.button(0).disabled);
  h.search.listeners.compositionend({data: ''});
  h.search.listeners.keyup({isComposing: false});
  h.key('Enter');
  h.search.listeners.compositionstart();
  h.search.listeners.compositionend({data: ''});
  h.search.listeners.keyup({isComposing: false});
  resolve(fields('Report'));
  await turn();
  assert.equal(h.requests.length, 2);
  assert(h.get('fields').hidden);
  assert(!h.button(0).disabled);
  assert.equal(h.focus(), h.search);
});

test('argument preedit cannot be reset, saved or inserted until composition settles', async () => {
  const h = setup(async request => request.action === 'select' ? fields(request.name) : list('Report'));
  h.workflows.toggle();
  await turn();
  await h.button(0).listeners.click();
  const input = h.focus();
  input.listeners.compositionstart();
  input.value = 'ni';
  input.listeners.compositionend({data: ''});
  assert(h.get('insert').disabled && h.get('back').disabled);
  h.get('args').children[2].listeners.click();
  assert.equal(input.value, 'ni');
  h.get('back').listeners.click();
  assert(h.key('Enter'));
  await h.get('insert').listeners.click();
  assert(!h.get('fields').hidden);
  assert.equal(h.insertions.length, 0);
  input.value = '你好';
  input.listeners.compositionend({data: '你好'});
  assert(!h.get('insert').disabled && !h.get('back').disabled);
  assert(h.key('Enter'));
  assert.equal(h.insertions.length, 1);
  assert.deepEqual(h.insertions[0].request.values, {value: '你好', suffix: 'csv'});
});

test('pending insertion freezes the submitted arguments and rejection resumes the same preview', async () => {
  let reject;
  const h = setup(async request => request.action === 'select' ? fields(request.name) : list('Report'),
    receipt => new Promise(resolve => { reject = () => { receipt('Original shell unavailable.'); resolve(); }; }));
  h.workflows.toggle();
  await turn();
  await h.button(0).listeners.click();
  const input = h.focus();
  input.value = 'report';
  h.key('Enter');
  assert(input.readOnly && h.get('back').disabled && h.get('args').children[2].disabled);
  h.key('Enter');
  h.get('back').listeners.click();
  assert(h.key('Escape'));
  assert(!h.get('picker').hidden && !h.get('fields').hidden);
  assert.equal(h.insertions.length, 1);
  reject();
  await turn();
  assert(!input.readOnly && !h.get('back').disabled && !h.get('args').children[2].disabled);
  assert.equal(input.value, 'report');
  assert.match(h.get('status').textContent, /unavailable/);
});

test('Back keeps only the last edited argument draft, independently of filtering and untouched previews', async () => {
  const h = setup(async request => request.action === 'select' ? fields(request.name) : list('One', 'Two'));
  const back = () => h.get('back').listeners.click();
  h.workflows.toggle();
  await turn();
  await h.button(0).listeners.click();
  const old = h.focus();
  old.value = '示例';
  h.get('args').children[1].children[1].value = '';
  back();
  assert.match(h.get('status').textContent, /draft kept/);
  assert.equal(h.get('command').textContent, '');
  h.search.focus();
  h.type('other');
  await turn();
  await h.button(1).listeners.click();
  assert.equal(h.focus().value, '');
  back();
  await h.button(0).listeners.click();
  old.listeners.compositionstart();
  assert.equal(h.focus().value, '示例');
  assert.equal(h.get('args').children[1].children[1].value, '');
  assert.match(h.get('status').textContent, /draft restored/);
  back();
  await h.button(1).listeners.click();
  h.focus().value = 'two';
  back();
  await h.button(0).listeners.click();
  assert.equal(h.focus().value, '');
  back();
  await h.button(1).listeners.click();
  assert.equal(h.focus().value, 'two');
  h.get('args').children[2].listeners.click();
  back();
  await h.button(1).listeners.click();
  assert.equal(h.focus().value, '');
  assert.equal(h.insertions.length, 0);
});

test('drafts cannot cross a reload, closure, changed template or the size bound', async () => {
  for (const change of ['reload', 'close', 'command', 'argument', 'default', 'size']) {
    const template = fields('One');
    const h = setup(async request => request.action === 'select' ? structuredClone(template) : list('One'));
    h.workflows.toggle();
    await turn();
    await h.button(0).listeners.click();
    h.focus().value = change === 'size' ? 'x'.repeat(65536) : 'private';
    h.get('back').listeners.click();
    if (change === 'reload') h.get('reload').listeners.click();
    if (change === 'close') { h.get('close').listeners.click(); h.workflows.toggle(); }
    if (change === 'command') template.command = 'other {value}';
    if (change === 'argument') template.args[0].name = 'other';
    if (change === 'default') template.args[1].default = 'json';
    if (change === 'size') assert.match(h.get('status').textContent, /too long/);
    await turn();
    await h.button(0).listeners.click();
    assert.equal(h.focus().value, '', change);
    assert.doesNotMatch(h.get('status').textContent, /draft restored/);
    assert.equal(h.insertions.length, 0);
  }
});

test('reopening does not wait for a retired search or let its late response overwrite the new library', async () => {
  let resolve;
  const h = setup(request => request.action === 'search'
    ? new Promise(done => { resolve = done; }) : list('Current'));
  h.workflows.toggle('old');
  await turn();
  h.get('close').listeners.click();
  h.workflows.toggle();
  await turn();
  assert.equal(h.button(0).textContent, 'Current');
  resolve(list('Expired'));
  await turn();
  assert.equal(h.button(0).textContent, 'Current');
  assert.equal(h.requests.length, 3);
});

test('workflow pages follow wrapped rows and independently measure the sidebar viewport', async () => {
  const h = setup(() => list(...Array.from({length: 12}, (_, i) => 'Recipe ' + i)));
  h.workflows.toggle();
  await turn();
  const results = h.get('results');
  results.clientHeight = 205;
  results.children.forEach((row, i) => { row.offsetTop = [0, 100, 150, 250, 490][i] ?? i * 110; });
  assert(h.key('PageDown'));
  assert.equal(h.focus(), h.button(2));
  assert(h.key('PageDown'));
  assert.equal(h.focus(), h.button(3));
  assert(h.key('PageDown'));
  assert.equal(h.focus(), h.button(4), 'taller than the viewport still advances');
  assert(h.key('PageUp'));
  assert.equal(h.focus(), h.button(3));
  assert(h.key('PageUp'));
  assert.equal(h.focus(), h.button(1));
  assert(h.key('Home'));
  assert.equal(h.focus(), h.button(0));
  assert(h.key('End'));
  assert.equal(h.focus(), h.button(11));
  assert(h.key('f', {ctrlKey: true}));
  assert.equal(h.focus(), h.search);
  assert(h.search.selected);
  assert(!h.key('End'));
  const sidebar = h.document.querySelector('#terminal-sidebar');
  const head = h.document.querySelector('.sidebar-head');
  sidebar.clientHeight = 210;
  head.offsetHeight = 44;
  h.sidebar.children.forEach((button, i) => { button.offsetTop = i * 39; });
  h.sidebar.children[0].focus();
  assert(h.key('PageDown', {}, h.sidebar));
  assert.equal(h.focus(), h.sidebar.children[4]);
  sidebar.scrollTop = 260;
  head.rect = {bottom: 84};
  h.sidebar.children[0].rect = {top: 52};
  assert(h.key('PageUp', {}, h.sidebar));
  assert.equal(h.focus(), h.sidebar.children[0]);
  assert.equal(sidebar.scrollTop, 228, 'the sticky sidebar header must not cover the selected row');
  assert(h.key('f', {ctrlKey: true}, h.sidebar));
  assert.equal(h.focus(), h.search);
  assert.equal(h.requests.length, 1);
});

test('fresh boundary keys reveal a scrolled-away workflow in either list without activating it', async () => {
  const h = setup(() => list('First', 'Last'));
  h.workflows.toggle();
  await turn();
  const sidebar = h.document.querySelector('#terminal-sidebar');
  const head = h.document.querySelector('.sidebar-head');
  sidebar.scrollTop = 120;
  head.rect = {bottom: 62};
  for (const side of [false, true]) {
    const scope = side ? h.sidebar : h.get('picker');
    const last = side ? h.sidebar.children[1] : h.button(1);
    const reveals = [];
    last.scrollIntoView = options => reveals.push(options.block);
    last.rect = {top: 62};
    last.focus();
    last.rect = {top: 44};
    for (const [key, ctrlKey] of [['End', false], ['End', true], ['PageDown', false], ['ArrowDown', false]]) {
      const count = reveals.length;
      assert(h.key(key, {ctrlKey, repeat: true}, scope));
      assert.equal(reveals.length, count);
      assert(h.key(key, {ctrlKey}, scope));
      assert.equal(reveals.length, count + 1);
      assert.equal(reveals.at(-1), 'nearest');
      assert.equal(h.focus(), last);
      last.rect = {top: 62};
    }
    assert(!h.key('End', {isComposing: true}, scope));
    assert.equal(reveals.length, 4);
  }
  assert.equal(sidebar.scrollTop, 102, 'account for the sticky sidebar header');
  assert.equal(h.requests.length, 1);
});

test('leaving a workflow preview request keeps the new control usable', async () => {
  for (const source of ['search', 'list', 'sidebar']) {
    let finish;
    const h = setup(request => request.action === 'select' ?
      new Promise(resolve => { finish = () => resolve(fields(request.name)); }) : list('Report'));
    h.workflows.toggle();
    await turn();
    const row = source === 'sidebar' ? h.sidebar.children[0] : h.button(0);
    if (source === 'search') assert(h.key('Enter'));
    else { row.focus(); row.listeners.click(); }
    assert(!h.workflows.canSearch());
    const next = source === 'search' ? h.get('reload') : h.search;
    next.focus();
    assert(h.workflows.canSearch());
    finish();
    await turn();
    assert.equal(h.focus(), next);
    assert(h.get('fields').hidden);
    assert(!h.search.parentElement.hidden);
    assert.equal(h.insertions.length, 0);
  }
});

test('retrying a preview from search ignores the old reply and keeps the draft after a refusal', async () => {
  const pending = [];
  const h = setup(request => request.action === 'select' ?
    new Promise((resolve, reject) => pending.push({resolve, reject})) : list('Report'));
  h.workflows.toggle();
  await turn();
  h.button(0).focus();
  const first = h.button(0).listeners.click();
  pending.shift().resolve(fields('Report'));
  await first;
  h.focus().value = 'edited';
  h.get('back').listeners.click();
  const stale = h.button(0).listeners.click();
  h.search.focus();
  assert(h.key('Enter'));
  h.document.listeners.keyup({key: 'Enter'});
  assert.equal(pending.length, 2);
  pending.pop().reject(Error('Preview unavailable'));
  await turn();
  pending.shift().resolve(fields('Report'));
  await stale;
  assert(h.get('fields').hidden);
  assert.equal(h.get('status').textContent, 'Preview unavailable');
  assert(h.key('Enter'));
  pending.shift().resolve(fields('Report'));
  await turn();
  assert.equal(h.focus().value, 'edited');
  assert.equal(h.insertions.length, 0);
});

test('returning to workflow search cancels a pending review even when the text is unchanged', async () => {
  let finish;
  const h = setup(request => request.action === 'select' ?
    new Promise(resolve => { finish = () => resolve(fields(request.name)); }) : list('Report'));
  h.workflows.toggle();
  await turn();
  h.button(0).focus();
  h.button(0).listeners.click();
  assert(h.key('f', {ctrlKey: true}));
  finish();
  await turn();
  assert.equal(h.focus(), h.search);
  assert(h.get('fields').hidden);
  assert.equal(h.insertions.length, 0);
});

test('implicit preedit settles on final input in both workflow search and arguments', async () => {
  const h = setup(request => request.action === 'select' ? fields(request.name) : list('Report'));
  h.workflows.toggle();
  await turn();
  h.search.value = 'zhong';
  h.search.listeners.input({isComposing: true});
  assert(!h.workflows.canSearch());
  assert(!h.key('f', {ctrlKey: true}));
  h.type('中');
  await turn();
  assert.deepEqual(h.requests.at(-1), {action: 'search', catalogId: 'native', query: '中'});
  assert(!h.button(0).disabled);
  await h.button(0).listeners.click();
  const input = h.focus();
  input.value = 'pin';
  input.listeners.input({isComposing: true});
  assert(h.get('insert').disabled);
  input.value = '拼';
  input.listeners.input({isComposing: false});
  assert(!h.get('insert').disabled);
  h.key('Enter');
  assert.equal(h.insertions[0].request.values.value, '拼');
});

test('abandoned workflow preedit settles on blur, without unlocking a newer composing argument', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const h = setup(request => request.action === 'select' ? fields(request.name) : list('Report'));
  h.workflows.toggle();
  await turn();
  h.search.listeners.compositionstart();
  h.type('查');
  h.get('close').focus();
  t.mock.timers.tick(200);
  await turn();
  assert(!h.button(0).disabled);
  assert.equal(h.requests.at(-1).query, '查');
  await h.button(0).listeners.click();
  const [first, second] = h.get('args').children.map(row => row.children[1]);
  first.listeners.compositionstart();
  second.focus();
  second.listeners.compositionstart();
  t.mock.timers.tick(200);
  assert(h.get('insert').disabled);
  second.listeners.compositionend({data: '确认'});
  assert(!h.get('insert').disabled);
  second.listeners.compositionstart();
  h.get('close').focus();
  t.mock.timers.tick(200);
  assert(!h.get('insert').disabled);
  assert.equal(h.insertions.length, 0);
});

test('a retired workflow cannot replay a composition timer in the new picker', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const h = setup(() => list('Current'));
  h.workflows.toggle();
  await turn();
  h.search.listeners.compositionstart();
  h.type('pending');
  h.get('close').focus();
  h.get('close').listeners.click();
  h.workflows.toggle('new');
  await turn();
  t.mock.timers.tick(200);
  await turn();
  assert.equal(h.search.value, 'new');
  assert.deepEqual(h.requests.map(r => r.action), ['open', 'open', 'search']);
  assert(!h.button(0).disabled);
});

test('modifier release cannot turn held Enter into workflow insertion or a shell keypress', async () => {
  for (const code of ['Enter', 'NumpadEnter']) {
    const h = setup(request => request.action === 'select' ? fields(request.name) : list('Report'));
    const press = {code, repeat: false};
    h.workflows.toggle();
    await turn();
    h.button(0).focus();
    assert(!h.key('Enter', {...press, shiftKey: true}));
    await h.button(0).listeners.click();
    h.document.listeners.keyup({key: 'Shift', code: 'ShiftLeft'});
    assert(h.key('Enter', press));
    assert.equal(h.insertions.length, 0);
    h.document.listeners.keyup({key: 'Enter', code});
    h.get('insert').focus();
    h.key('Enter', {...press, shiftKey: true});
    await h.get('insert').listeners.click();
    assert.equal(h.insertions.length, 1);
    h.document.listeners.keyup({key: 'Shift', code: 'ShiftLeft'});
    const shell = {key: 'Enter', ...press};
    assert(h.workflows.consumeEnterRepeat(shell));
    assert(!h.workflows.consumeEnterRepeat({...shell, code: code === 'Enter' ? 'NumpadEnter' : 'Enter'}));
    assert(h.workflows.consumeEnterRepeat({...shell, repeat: true}));
    h.document.listeners.keyup(shell);
    assert(!h.workflows.consumeEnterRepeat(shell));
  }
});

test('a repeat reaching workflows first stays blocked until release or window blur', async () => {
  const h = setup(() => list('Report'));
  h.workflows.toggle();
  await turn();
  const press = {key: 'Enter', code: 'Enter'};
  assert(h.key('Enter', {...press, repeat: true}));
  assert(h.key('Enter', press));
  assert.equal(h.requests.length, 1);
  h.key('Escape');
  assert(h.workflows.consumeEnterRepeat({key: 'Enter', repeat: true}));
  assert(h.workflows.consumeEnterRepeat(press));
  h.document.defaultView.listeners.blur();
  assert(!h.workflows.consumeEnterRepeat(press));
});

test('Tab returns to the chosen workflow in either list without visiting every other row', async () => {
  const h = setup(request => request.action === 'search' ? list('Report', 'Branch') : list('Branch', 'Files', 'Report'));
  h.workflows.toggle();
  await turn();
  const stops = () => [h.get('results').children.map(row => row.children[0]), h.sidebar.children]
    .map(buttons => buttons.filter(button => button.tabIndex === 0).map(button => button.textContent));
  assert.deepEqual(stops(), [['Branch'], ['Branch']]);
  assert(h.key('End', {ctrlKey: true}));
  assert.deepEqual(stops(), [['Report'], ['Report']]);
  h.sidebar.children[0].focus();
  assert.deepEqual(stops(), [['Branch'], ['Branch']]);
  assert(h.key('ArrowUp', {}, h.sidebar));
  const toggle = h.document.querySelector('#sidebar-workflows');
  assert.equal(h.focus(), toggle);
  assert(h.key('ArrowDown', {}, toggle));
  assert.equal(h.focus(), h.sidebar.children[0]);
  assert(h.key('f', {ctrlKey: true}, h.sidebar));
  h.type('r');
  await turn();
  assert.deepEqual(stops(), [['Branch'], ['Branch']]);
  assert(!h.key('Tab'), 'an inline picker must permit native Tab navigation');
});

test('Escape goes back with the argument draft, then hides help, then closes without sending repeats to the PTY', async () => {
  const h = setup(request => request.action === 'select' ? fields(request.name) : list('First', 'Report'));
  const esc = {key: 'Escape', code: 'Escape'};
  const release = () => h.document.listeners.keyup(esc);
  h.workflows.toggle();
  await turn();
  h.get('help').listeners.click();
  await h.button(1).listeners.click();
  h.focus().value = '中文草稿';
  assert(h.key('Escape', esc));
  assert(!h.get('picker').hidden && h.get('fields').hidden);
  assert.equal(h.focus(), h.button(1));
  assert(!h.get('location').hidden);
  assert(h.key('Escape', {...esc, repeat: true}));
  assert(h.key('Escape', {...esc, repeat: false}));
  assert(!h.get('location').hidden);
  release();
  h.get('location').focus();
  assert(h.key('Escape', esc));
  assert.equal(h.focus(), h.get('help'));
  assert(h.get('location').hidden);
  assert.equal(h.get('help').attributes['aria-expanded'], 'false');
  release();
  await h.button(1).listeners.click();
  assert.equal(h.focus().value, '中文草稿');
  h.get('back').listeners.click();
  assert(h.key('Escape', esc));
  assert(h.get('picker').hidden);
  assert(h.key('Escape', {...esc, repeat: true}, h.document));
  release();
  assert(!h.key('Escape', esc, h.document));
  assert.equal(h.insertions.length, 0);
});

test('IME confirmation and cancellation stay in the workflow editor until the physical key comes up', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  for (const [key, code] of [['Enter', 'Enter'], ['Enter', 'NumpadEnter'], ['Escape', 'Escape']]) {
    const h = setup(request => request.action === 'select' ? fields(request.name) : list('Report'));
    h.workflows.toggle();
    await turn();
    await h.button(0).listeners.click();
    h.focus().listeners.compositionstart();
    assert(!h.key('Process', {code, shiftKey: true, isComposing: true, keyCode: 229}));
    h.focus().listeners.compositionend({data: ''});
    h.document.listeners.keyup({key: 'Shift', code: 'ShiftLeft'});
    t.mock.timers.tick(200);
    assert(!h.get('insert').disabled);
    assert(h.key(key, {code, repeat: false}));
    assert(!h.get('fields').hidden && !h.get('picker').hidden);
    assert.equal(h.insertions.length, 0);
    h.document.listeners.keyup({key: 'Process', code});
    assert(h.key(key, {code}));
    assert.equal(h.insertions.length, key === 'Enter' ? 1 : 0);
    if (key === 'Escape') assert(h.get('fields').hidden);
  }
});

test('fresh workflows reveal the retained name and never inherit an old result or preview scroll', async () => {
  const h = setup(request => request.action === 'select' ? fields(request.name) : list('First', 'Second', 'Last'));
  const results = h.get('results');
  results.clientHeight = 90;
  results.rect = {top: 110, bottom: 200};
  const replace = results.replaceChildren;
  results.replaceChildren = function(...rows) {
    replace.call(this, ...rows);
    rows.forEach((item, i) => { item.children[0].rect = {top: 120 + 60 * i, bottom: 155 + 60 * i}; });
  };
  h.workflows.toggle();
  await turn();
  h.button(2).focus();
  h.get('reload').listeners.click();
  await turn();
  assert.equal(h.focus(), h.search);
  assert.equal(h.button(2).attributes['aria-current'], 'true');
  assert(results.scrollTop >= 75 && results.scrollTop <= 130);
  h.get('close').listeners.click();
  h.workflows.toggle();
  await turn();
  assert.equal(results.scrollTop, 0);
  await h.button(0).listeners.click();
  h.get('fields').scrollTop = 180;
  h.get('command').scrollTop = 70;
  h.get('back').listeners.click();
  await h.button(1).listeners.click();
  assert.equal(h.get('fields').scrollTop, 0);
  assert.equal(h.get('command').scrollTop, 0);
});

test('a refused Insert retains keyboard navigation without taking focus back from another panel', async () => {
  for (const missing of [true, false]) {
    let reject;
    const h = setup(request => request.action !== 'select' ? list('One') :
      missing ? fields('One') : {name: 'One', command: 'pwd', args: []},
      receipt => new Promise(resolve => { reject = () => { receipt('Rejected'); resolve(); }; }));
    h.workflows.toggle();
    await turn();
    await h.button(0).listeners.click();
    h.get('insert').focus();
    const enter = {key: 'Enter', code: 'Enter'};
    assert(!h.key('Enter', enter));
    const pending = h.get('insert').listeners.click();
    const expected = missing ? h.get('args').children[0].children[1] : h.get('command');
    assert.equal(h.focus(), expected);
    assert(h.key('Enter', {...enter, repeat: false}));
    h.document.listeners.keyup(enter);
    const elsewhere = h.document.querySelector('#other-panel');
    if (!missing) elsewhere.focus();
    reject();
    await pending;
    assert.equal(h.focus(), missing ? expected : elsewhere);
    assert.equal(h.insertions.length, 1);
    if (missing) {
      assert(h.key('Escape'));
      assert.equal(h.focus(), h.button(0));
    }
  }
});
