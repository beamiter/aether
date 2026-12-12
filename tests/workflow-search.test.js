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
    setAttribute() {}, focus() {},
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

function setup(invoke) {
  const elements = new Map(), insertions = [], requests = [];
  const makeElement = () => ({
    dataset: {}, attributes: {}, children: [], listeners: {}, parentElement: {},
    before(...children) { for (const child of children) elements.set('#' + child.id, child); },
    after(...children) { this.before(...children); },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    addEventListener(name, listener) { this.listeners[name] = listener; },
    setAttribute(name, value) { this.attributes[name] = value; },
    removeAttribute(name) { delete this.attributes[name]; },
    contains(target) { return document.activeElement === target; },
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
  const document = {querySelector: element, createElement: makeElement};
  const get = name => element('#workflow-' + name);
  const owner = {session: 'original', epoch: 3};
  let context = {owner, prompt: 'prompt'};
  const workflows = installWorkflows(document, {
    context: () => context,
    retained: target => target === owner,
    invoke: request => { requests.push(request); return invoke(request); },
    insert: async (request, target, receipt) => { insertions.push({request, target}); receipt(null); },
    returnToTerminal() {}, announce() {},
  });
  const search = get('search');
  return {
    get, search, workflows, requests, insertions,
    sidebar: element('#sidebar-workflow-list'),
    focus: () => document.activeElement,
    button: index => get('results').children[index].children[0],
    key(key, extra = {}, target = get('picker')) {
      const event = {key, currentTarget: target, target: document.activeElement,
        preventDefault() { this.defaultPrevented = true; }, ...extra};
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
