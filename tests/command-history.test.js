import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fuzzyHistoryMatch, installCommandHistory} from '../web/command-history.js';

test('history fuzzy matching scans the full command and handles Unicode case folding', () => {
  assert.equal(fuzzyHistoryMatch('printf Café history', 'pCAFÉhi'), true);
  assert.equal(fuzzyHistoryMatch('printf Café history', 'not found'), false);
  assert.equal(fuzzyHistoryMatch('x'.repeat(2000) + 'needle', 'needle'), true);
});
function element() {
  return {handlers: {}, attributes: {}, style: {}, offsetHeight: 0, children: [], value: '', options: [], textContent: '',
    addEventListener(name, fn) {
      const prior = this.handlers[name];
      this.handlers[name] = prior ? event => { prior(event); return fn(event); } : fn;
    },
    setAttribute(name, value) { this.attributes[name] = value; },
    replaceChildren(...children) { this.children = children; this.options = [...children]; },
    append(...children) { this.children.push(...children); this.options.push(...children); },
    focus() {}, select() { this.selection = [0, this.value.length]; },
    showModal() { this.open = true; }, close() { this.open = false; },
  };
}
function setup(invoke, {cwd = '/project', privateTitle=false, insert, copy, defaultView, returnToTerminal=()=>{}} = {}) {
  const controls = new Map();
  const handlers = {};
  let focused = null;
  function createElement() {
    const node = element();
    node.focus = () => { document.activeElement = focused = node; node.handlers.focus?.(); };
    return node;
  }
  const document = {createElement, defaultView, querySelector(id) {
    if (!controls.has(id)) controls.set(id, Object.assign(createElement(), {id: id.slice(1)}));
    return controls.get(id);
  }, addEventListener(name, fn) { handlers[name] = fn; }};
  const control = name => document.querySelector(name ? `#command-history-${name}` : '#command-history');
  const results = control('results');
  results.querySelectorAll = () => results.children.map(item => item.children[0]).filter(button => !button.disabled);
  const owner = {session: 'source', epoch: 1, generation: 1};
  let current = {owner, prompt: '5', cwd, privateTitle};
  const insertions = [];
  const picker = installCommandHistory(document, {context: () => current, invoke, copy,
    insert: insert ?? (async (selection, target, receipt) => { insertions.push({selection, target}); receipt(null); }),
    returnToTerminal, announce() {},
  });
  return {control, insertions, focused: () => focused, handlers, picker,
    key(key, extra = {}) {
      const event = {key, target: focused, preventDefault() { this.defaultPrevented = true; }, ...extra};
      control('').handlers.keydown(event);
      return event.defaultPrevented === true;
    },
    rotate() { current = {owner: {...owner, generation: 2}, prompt: '6'}; picker.updateOwner(); }};
}
const row = {id: 7, command: 'printf Café', cwd: '/project', exitCode: 0, endTimeMs: 10};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('history loading preserves edited query and insertion sends the exact native record identity', async () => {
  let resolve;
  const h = setup(() => new Promise(done => { resolve = done; }));
  h.control('open').handlers.click(); await tick();
  h.control('query').value = 'pCAF'; h.control('query').handlers.input();
  assert.equal(h.control('results').children.length, 0);
  resolve({catalogId: 'catalog', rows: [row], diagnostics: []}); await tick();
  assert.equal(h.control('query').value, 'pCAF');
  assert.equal(h.control('results').children.length, 1);
  await h.control('results').children[0].children[0].handlers.click();
  assert.deepEqual(h.insertions[0].selection, {catalogId: 'catalog', recordId: 7});
  assert.equal(h.insertions[0].target.session, 'source');
});

test('late loading and stale row clicks cannot cross to a new source prompt', async () => {
  let resolve;
  const h = setup(() => new Promise(done => { resolve = done; }));
  h.control('open').handlers.click(); await tick();
  h.rotate();
  resolve({catalogId: 'catalog', rows: [row], diagnostics: []}); await tick();
  assert.equal(h.control('results').children.length, 0);
  assert.equal(h.insertions.length, 0);
});


test('a stale row from an older catalog cannot recall a different record after reload', async () => {
  let request = 0;
  const h = setup(async () => ({catalogId: `catalog-${++request}`, rows: [{...row, command: request === 1 ? 'old command' : 'new command'}], diagnostics: []}));
  h.control('open').handlers.click(); await tick();
  const oldButton = h.control('results').children[0].children[0];
  h.control('retry').handlers.click(); await tick();
  assert.equal(h.control('results').children[0].children[0].textContent, 'new command');
  await oldButton.handlers.click();
  assert.equal(h.insertions.length, 0);
});

test('history arrows browse enabled results and Enter keeps the focused result’s native activation', async () => {
  const h = setup(async () => ({catalogId: 'catalog', rows: [row, {...row, id: 8, command: 'printf second'}], diagnostics: []}));
  const query = h.control('query');
  h.control('open').handlers.click();
  await tick();
  const [first, second] = h.control('results').querySelectorAll();
  assert.equal(h.key('ArrowDown', {isComposing: true}), false);
  assert.equal(h.key('ArrowDown', {shiftKey: true}), false);
  assert.equal(h.focused(), query);
  assert(h.key('ArrowDown'));
  assert.equal(h.focused(), first);
  assert(h.key('ArrowDown'));
  assert.equal(h.focused(), second);
  assert(h.key('ArrowDown'));
  assert.equal(h.focused(), second);
  assert(h.key('ArrowUp'));
  assert.equal(h.focused(), first);
  assert(h.key('ArrowUp'));
  assert.equal(h.focused(), query);
  const outcome = h.control('outcome');
  outcome.focus();
  assert.equal(h.key('ArrowDown'), false);
  assert.equal(h.focused(), outcome);
  query.focus();
  h.key('ArrowDown'); h.key('ArrowDown');
  assert.equal(h.key('Enter'), false);
  await h.focused().handlers.click();
  assert.deepEqual(h.insertions[0].selection, {catalogId: 'catalog', recordId: 8});
});

const repeated = [
  row, {...row, id: 8, cwd: '/other'}, {...row, id: 9, exitCode: 2},
  {...row, id: 10, exitCode: -9}, {...row, id: 11, cwd: '/project/sub'},
];
const history = (rows = repeated) => ({catalogId: 'native', rows, diagnostics: []});
const visible = h => h.control('results').children.map(item => item.children[1].id);
const ctrl = {ctrlKey: true};
function search(h, text) {
  const field = h.control('query');
  field.value = text;
  field.handlers.input();
  return visible(h).map(id => Number(id.split('-').at(-1)));
}

test('history combines bilingual field filters with the complete command and directory before grouping', async () => {
  let reads = 0;
  const run = {...row, command:'Git push origin', cwd:'/work/项目 甲'};
  const h = setup(async () => {
    reads++;
    return history([
      run, {...run, id:8, exitCode:1}, {...run, id:9, exitCode:130},
      {...run, id:10, exitCode:-9, cwd:'/Work/项目 甲'},
      {...run, id:11, exitCode:2, command:'git pull origin'},
      {...run, id:12, exitCode:148, cwd:null},
      {...run, id:13, exitCode:2, command:'G-it PUSH origin'},
    ]);
  }, {cwd: run.cwd});
  h.picker.open('命令：“git push” 目录：「项目 甲」 状态：失败，中断');
  await tick();
  assert.deepEqual(visible(h), [8,9,10].map(id => 'command-history-meta-' + id));
  assert.deepEqual(search(h, 'cmd:"git push" -exit:0 dir:"/work/项目 甲"'), [8,9]);
  assert.deepEqual(search(h, "DIR:'项目 甲' exit:2,-9 -cmd:pull"), [10,13]);
  assert.deepEqual(search(h, 'orgn 命令：git 退出码：1，2、-9'), [8,10,11]);
  assert.deepEqual(search(h, 'is:suspended -dir:work'), [12]);
  assert.deepEqual(search(h, '状态：挂起，成功 -目录：项目'), [12]);
  assert.deepEqual(search(h, 'cmd:git dir:项目 is:failed,interrupted'), [8,9,10,11]);
  h.key('d', ctrl);
  h.key('u', ctrl);
  assert.deepEqual(search(h, 'is:interrupted,failed'), [8,11,13]);
  assert.deepEqual(search(h, 'is:interrupted,failed -exit:1'), [9,11,13]);
  assert.equal(reads, 1);
  assert.equal(h.insertions.length, 0);
  h.control('form').handlers.submit({preventDefault() {}});
  assert.deepEqual(h.insertions.map(item => item.selection), [{catalogId:'native',recordId:9}]);
});

test('history preserves plain fuzzy queries and provides a literal escape for filter-like commands', async () => {
  const h = setup(async () => history([
    {...row,command:'echo  exit:1',cwd:null},
    {...row,id:8,command:'echo test --flag image:latest',exitCode:1,cwd:'/project/build'},
    {...row,id:9,command:'echo "cmd:abc"'},
    {...row,id:10,command:'echo /work/Client A',cwd:'/scratch'},
    {...row,id:11,command:'x'.repeat(1500)+' CAFÉ',cwd:'/'+'y'.repeat(600)+'/work/Client A'},
  ]));
  h.picker.open();
  await tick();
  assert.deepEqual(search(h, 'image:latest'), [8]);
  assert.deepEqual(search(h, 'echo "cmd:abc"'), [9]);
  assert.deepEqual(search(h, 'exit:1'), [8]);
  assert.deepEqual(search(h, '-- echo  exit:1'), [7]);
  assert.deepEqual(search(h, 'cmd:/work'), [10]);
  assert.deepEqual(search(h, 'cmd:café dir:"/work/Client A"'), [11]);
  assert.deepEqual(search(h, 'dir:/project cmd:build'), []);
});

test('malformed or excessive filters clear results and cannot submit a previously highlighted row', async () => {
  const h = setup(async () => history());
  h.picker.open();
  await tick();
  const stale = h.control('results').children[0].children[0];
  const submit = h.control('form button[type="submit"]');
  for (const text of ['cmd:', 'dir:"/work', '目录：“项目”a', 'cmd:"  "', 'exit:1,', 'exit:0.1',
      'exit:2147483648', 'exit:-2147483649', '状态：失败，未知', 'is:toString', 'x'.repeat(4097),
      'exit:0 '.repeat(17)]) {
    assert.deepEqual(search(h, text), [], text);
    assert.equal(submit.disabled, true, text);
    assert.equal(h.control('query').attributes['aria-invalid'], 'true');
    assert.doesNotMatch(h.control('status').textContent, /matching commands/);
    h.control('form').handlers.submit({preventDefault() {}});
    await stale.handlers.click();
  }
  assert.equal(h.insertions.length, 0);
  assert.deepEqual(search(h, 'exit:0 '.repeat(16)), [7,8,11]);
  assert.equal(submit.disabled, false);
  assert.equal(h.control('query').attributes['aria-invalid'], 'false');
});

test('history cycles interrupted and suspended outcomes and respects composing field filters', async () => {
  const h = setup(async () => history([row, {...row,id:8,exitCode:143}, {...row,id:9,exitCode:150}]));
  h.picker.open();
  await tick();
  for (const [kind, count] of [['success',1],['failure',0],['interrupted',1],['suspended',1],['all',3]]) {
    h.key('o', ctrl);
    assert.equal(h.control('outcome').value, kind);
    assert.equal(visible(h).length, count);
  }
  const query = h.control('query');
  query.handlers.compositionstart();
  assert.deepEqual(search(h, '状态：中'), [7,8,9]);
  assert.equal(h.key('f', ctrl), false);
  assert.equal(h.key('o', ctrl), false);
  assert.equal(h.control('query').attributes['aria-invalid'], 'false');
  query.value = '状态：中断';
  query.handlers.compositionend({data:'断'});
  assert.deepEqual(visible(h), ['command-history-meta-8']);
  assert.equal(h.insertions.length, 0);
});

test('history pages by visible height and Ctrl+F selects the filter without losing a chosen row', async () => {
  const h = setup(async () => history(pageRows(7)));
  h.picker.open('cmd:echo');
  await tick();
  const results = h.control('results'), query = h.control('query');
  results.clientHeight = 120;
  results.children.forEach((item, index) => { item.offsetTop = [0,30,90,130,360,390,410][index]; });
  assert(h.key('PageDown'));
  assert.equal(h.focused().textContent, 'echo 3');
  assert(h.key('PageDown'));
  assert.equal(h.focused().textContent, 'echo 4');
  assert(h.key('PageDown'));
  assert.equal(h.focused().textContent, 'echo 5', 'an oversized row still allows progress');
  assert(h.key('PageUp'));
  assert.equal(h.focused().textContent, 'echo 4');
  assert.equal(h.key('f', {...ctrl, isComposing:true}), false);
  assert.equal(h.key('f', {...ctrl, keyCode:229}), false);
  h.key('f', {...ctrl, repeat:true});
  assert.equal(h.focused().textContent, 'echo 4');
  assert(h.key('f', ctrl));
  assert.equal(h.focused(), query);
  assert.deepEqual(query.selection, [0,8]);
  assert(h.key('ArrowDown'));
  assert.equal(h.focused().textContent, 'echo 4');
  assert.equal(h.insertions.length, 0);
});

test('Tab enters history on the chosen command and its preview without traversing the other rows', async () => {
  const h = setup(async () => history(pageRows(105)));
  h.picker.open(); await tick();
  const results = h.control('results');
  const stops = () => results.children.flatMap(({children: [button, , inspect]}) =>
    [button, inspect].filter(control => control.tabIndex === 0));
  const pair = i => [results.children[i].children[0], results.children[i].children[2]];
  assert.deepEqual(stops(), pair(0));
  h.key('End', ctrl);
  h.key('f', ctrl);
  assert.deepEqual(stops(), pair(99));
  pair(99)[1].focus();
  h.key('ArrowUp');
  assert.equal(h.focused(), pair(98)[1]);
  assert.deepEqual(stops(), pair(98));
  h.key('PageDown', {altKey:true});
  assert.equal(h.focused(), pair(0)[1]);
  assert.deepEqual(stops(), pair(0));
  h.key('f', ctrl);
  search(h, 'echo 99');
  assert.deepEqual(stops(), pair(0));
  assert.equal(stops()[0].textContent, 'echo 99');
  assert.deepEqual(h.insertions, []);
});

test('history cycles Tab within the available controls when loading, browsing and filtering', async () => {
  let receive;
  const h = setup(() => new Promise(resolve => { receive = resolve; }));
  const first = h.control('retry'), last = h.control('form button[type="submit"]');
  const close = h.control('close'), reset = h.control('reset');
  h.picker.open(); await tick();
  close.focus();
  assert(h.key('Tab', {shiftKey:true}));
  assert.equal(h.focused(), reset);
  assert(h.key('Tab'));
  assert.equal(h.focused(), close);
  receive(history()); await tick();
  first.focus();
  assert(h.key('ISO_Left_Tab'));
  assert.equal(h.focused(), last);
  for (const flags of [{ctrlKey:true}, {metaKey:true}, {altKey:true}, {isComposing:true}, {keyCode:229}])
    assert(!h.key('Tab', flags));
  assert(h.key('Tab'));
  assert.equal(h.focused(), first);
  assert(!h.key('Tab'), 'native order between controls');
  assert(h.key('F4'));
  const back = h.control('back');
  back.focus();
  assert(h.key('Tab', {shiftKey:true}));
  assert.equal(h.focused(), last);
  assert(h.key('Tab'));
  assert.equal(h.focused(), back);
  h.key('f', ctrl);
  search(h, 'no results');
  reset.focus();
  assert(h.key('Unidentified', {code:'Tab'}));
  assert.equal(h.focused(), first);
  assert.deepEqual(h.insertions, []);
});

test('held Escape cannot dismiss two layers or leak repeats to the shell', async () => {
  const win = element();
  const h = setup(async () => history(), {defaultView:win});
  h.picker.open(); await tick();
  h.key('F4');
  const repeat = () => {
    const event = {key:'Escape', code:'Escape', repeat:true,
      preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }};
    h.handlers.keydown(event);
    return event.prevented && event.stopped;
  };
  const release = () => h.handlers.keyup({key:'Escape', code:'Escape'});
  assert(h.key('Escape', {code:'Escape'}));
  assert(h.control('preview').hidden && h.control('').open);
  assert(repeat());
  release();
  assert(!repeat());
  h.key('Escape', {code:'Escape'});
  h.control('close').handlers.click();
  assert(repeat());
  win.handlers.blur();
  assert(!repeat(), 'lost keyup in another window must not suppress future input');
  assert.deepEqual(h.insertions, []);
});

test('Escape clears the history query before returning to the terminal without a native cancel event', async () => {
  let returns = 0;
  const h = setup(async () => history(), {returnToTerminal() { returns++; }});
  const dialog = h.control(''), query = h.control('query');
  h.picker.open('nonesuch'); await tick();
  assert.equal(visible(h).length,0);
  h.key('d',ctrl);
  assert(h.key('Escape'));
  assert.equal(query.value,'');
  assert.equal(h.control('cwd').value,'/project');
  assert.deepEqual(visible(h),['command-history-meta-7','command-history-meta-9','command-history-meta-10']);
  h.key('ArrowDown');
  h.key('ArrowUp');
  assert.equal(h.focused(),query);
  for (const guard of [{repeat:true},{isComposing:true},{keyCode:229},{defaultPrevented:true},
    {ctrlKey:true},{shiftKey:true},{altKey:true},{metaKey:true}]) h.key('Escape',guard);
  query.handlers.compositionstart();
  query.handlers.compositionend({data:''});
  h.key('Escape');
  assert.equal(dialog.open,true);
  assert.equal(returns,0);
  query.handlers.keyup({isComposing:false});
  assert(h.key('Escape'));
  assert.equal(dialog.open,false);
  assert.equal(returns,1);
  assert.equal(visible(h).length,0);
  assert.deepEqual(h.insertions,[]);
});

test('Escape unwinds the preview before filter tips and never clears the search during preedit', async () => {
  const h = setup(async () => history());
  const help = h.control('help'), tips = h.control('help summary'), query = h.control('query');
  const instructions = h.control('help > div');
  help.contains = target => target === instructions;
  help.querySelector = selector => selector === 'summary' ? tips : null;
  h.picker.open('printf'); await tick();
  help.open = true;
  h.key('F4');
  assert(h.key('Escape'));
  assert(help.open);
  assert(h.control('preview').hidden);
  assert(h.key('Escape'));
  assert(!help.open);
  assert.equal(h.focused(), h.control('results').children[0].children[0]);
  assert.equal(query.value, 'printf');
  help.open = true;
  query.focus();
  query.handlers.compositionstart();
  const cancel = () => {
    const event = new Event('cancel', {cancelable:true});
    h.control('').handlers.cancel(event);
    return event.defaultPrevented;
  };
  assert(cancel());
  assert(help.open);
  query.handlers.compositionend({data:'中'});
  instructions.focus();
  assert(cancel());
  assert(!help.open);
  assert.equal(h.focused(), tips);
  assert.equal(query.value, 'printf');
  help.open = true;
  h.control('close').handlers.click();
  h.picker.open(); await tick();
  assert(!help.open);
  assert.deepEqual(h.insertions, []);
});

test('history resizing follows the focused action unless the reader scrolled away', async () => {
  const h = setup(async () => history(), {defaultView: {
    ResizeObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(node) { node.resize = this.callback; }
    },
  }});
  h.picker.open(); await tick();
  const results = h.control('results');
  const [button, , inspect] = results.children.at(-1).children;
  const revealed = [];
  for (const target of [button, inspect]) target.scrollIntoView = () => revealed.push(target);
  h.key('End', ctrl);
  results.resize();
  inspect.focus();
  results.resize();
  assert.deepEqual(revealed, [button, inspect]);
  results.getBoundingClientRect = () => ({top:0, bottom:100});
  inspect.getBoundingClientRect = () => ({top:160, bottom:200});
  results.handlers.scroll();
  results.resize();
  assert.equal(revealed.length, 2);
  assert.equal(h.focused(), inspect);
  h.key('f', ctrl);
  results.resize();
  assert.equal(revealed.length, 2);
  h.rotate();
  results.resize();
  assert.equal(revealed.length, 2);
});

test('history keeps a wrapped selection visible after layout without taking over manual scrolling', async () => {
  const frames = new Map();
  let serial = 0;
  const h = setup(async () => history(pageRows(100)), {defaultView: {
    requestAnimationFrame(callback) { frames.set(++serial, callback); return serial; },
    cancelAnimationFrame(id) { frames.delete(id); },
  }});
  const advance = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const callback of callbacks) callback();
  };
  h.picker.open();
  await tick();
  const results = h.control('results');
  results.scrollTop = 90;
  results.getBoundingClientRect = () => ({top: 100, bottom: 300, height: 200});
  const [first, last] = [results.children[0], results.children[99]];
  first.children[0].getBoundingClientRect = () => ({top: 70, bottom: 120, height: 50});
  last.children[0].getBoundingClientRect = () => ({top: 270, bottom: 420, height: 150});
  last.children[2].getBoundingClientRect = () => ({top: 80, bottom: 110, height: 30});
  assert(h.key('End', ctrl));
  assert.equal(frames.size, 1);
  advance();
  assert.equal(results.scrollTop, 90);
  advance();
  assert.equal(results.scrollTop, 210);
  last.children[2].focus();
  advance(); advance();
  assert.equal(results.scrollTop, 190, 'keep the focused preview button visible');
  first.children[0].focus();
  advance();
  results.scrollTop = 800;
  advance();
  assert.equal(results.scrollTop, 800, 'manual scroll wins');
  last.children[0].focus();
  advance();
  h.rotate();
  assert.equal(frames.size, 0, 'retiring the owner cancels the pending correction');
  assert.equal(h.insertions.length, 0);
});

test('history filters by exact directory and outcome before grouping by command plus cwd', async () => {
  const h = setup(async () => history());
  h.picker.open();
  await tick();
  assert.equal(visible(h).length, 5);
  assert(h.key('u', ctrl));
  assert.equal(h.control('unique').attributes['aria-pressed'], 'true');
  assert.deepEqual(visible(h), ['command-history-meta-7', 'command-history-meta-8', 'command-history-meta-11']);
  assert(h.key('d', ctrl));
  assert.equal(h.control('cwd').value, '/project');
  assert.deepEqual(visible(h), ['command-history-meta-7']);
  assert(h.key('o', ctrl));
  assert.equal(h.control('outcome').value, 'success');
  assert(h.key('o', ctrl));
  assert.equal(h.control('outcome').value, 'failure');
  assert.deepEqual(visible(h), ['command-history-meta-9']);
  assert.match(h.control('results').children[0].children[1].textContent, /Failed · exit 2.*\/project/);
  h.control('unique').handlers.click();
  assert.deepEqual(visible(h), ['command-history-meta-9', 'command-history-meta-10']);
  h.control('reset').handlers.click();
  assert.equal(h.control('outcome').value, 'all');
  assert.equal(h.control('cwd').value, '');
  assert.equal(h.control('here').attributes['aria-pressed'], 'false');
  assert.equal(visible(h).length, 5);
  assert.equal(h.focused(), h.control('query'));
});

test('a large directory list is attached in a single group without losing the selection on reload', async () => {
  const rows = pageRows(2000).map((item, index) => ({...item, cwd: '/history/' + index}));
  let catalog = rows;
  const h = setup(async () => history(catalog));
  const cwd = h.control('cwd');
  let appends = 0;
  const append = cwd.append.bind(cwd);
  cwd.append = (...items) => { appends++; append(...items); };
  h.picker.open();
  await tick();
  assert.equal(appends, 0);
  const [all, current, group] = cwd.children;
  assert.deepEqual([all.value, current.value], ['', '/project']);
  assert.equal(group.label, 'Recorded directories');
  assert.deepEqual(group.children.map(option => option.value), rows.map(record => record.cwd));
  cwd.value = group.children.at(-1).value;
  cwd.handlers.change();
  assert.deepEqual(visible(h), ['command-history-meta-2000']);
  catalog = [rows[0], {...rows[1], cwd: rows[0].cwd}, {...rows[2], cwd: '/project'}];
  h.control('retry').handlers.click();
  await tick();
  assert.equal(cwd.value, '/history/1999');
  assert.deepEqual(cwd.children.slice(0, 3).map(option => option.value), ['', '/project', cwd.value]);
  assert.deepEqual(cwd.children[3].children.map(option => option.value), ['/history/0']);
  assert.deepEqual(visible(h), []);
  h.control('reset').handlers.click();
  assert.equal(visible(h).length, catalog.length);
});

test('scoped queries search complete directories and rank contiguous matches ahead of abbreviations', async () => {
  const h = setup(async () => history([
    {...row, cwd: '/abc/a-b-c', command: 'nxxexxexxdxxlxxe'},
    {...row, id: 8, command: 'echo', cwd: '/' + 'x'.repeat(1400) + '/needle'},
    {...row, id: 9, command: 'needle --help', endTimeMs: Number.MAX_SAFE_INTEGER},
    {...row, id: 10, command: 'need', cwd: '/local/example'},
  ]), {cwd: null});
  h.picker.open('NEEDLE');
  await tick();
  assert(h.control('here').disabled);
  assert(h.key('d', ctrl));
  assert.equal(h.control('cwd').value, '');
  assert.deepEqual(visible(h), ['command-history-meta-9', 'command-history-meta-8', 'command-history-meta-7']);
  assert.doesNotMatch(h.control('results').children[0].children[1].textContent, /Invalid Date/);
  assert(h.control('results').children[1].children[1].textContent.length < 640);
});

test('history page navigation preserves explicit selection even after refocusing the query and filtering', async () => {
  const h = setup(async () => history(Array.from({length: 12}, (_, id) => ({...row, id: id + 1, command: 'echo ' + id}))));
  h.picker.open();
  await tick();
  assert(!h.key('Home'));
  assert(!h.key('End'));
  assert(h.key('n', ctrl));
  assert.equal(h.focused().textContent, 'echo 0');
  assert(h.key('PageDown'));
  assert.equal(h.focused().textContent, 'echo 6');
  assert(h.key('End', ctrl));
  assert.equal(h.focused().textContent, 'echo 11');
  assert(h.key('Home', ctrl));
  assert(h.key('PageDown'));
  assert(h.key('p', ctrl));
  assert.equal(h.focused().textContent, 'echo 5');
  assert(h.key('o', ctrl));
  assert.equal(h.focused().textContent, 'echo 5');
  assert.equal(h.focused().attributes['aria-current'], 'true');
  h.control('query').focus();
  h.control('query').value = 'echo';
  h.control('query').handlers.input();
  h.control('form').handlers.submit({preventDefault() {}});
  await tick();
  assert.deepEqual(h.insertions.map(row => row.selection), [{catalogId: 'native', recordId: 6}]);
});

test('history shortcuts ignore IME, composition fallback, AltGraph, repeats and modified editing', async () => {
  const h = setup(async () => history());
  h.picker.open();
  await tick();
  for (const extra of [{isComposing:true}, {keyCode:229}, {getModifierState: () => true},
      {defaultPrevented: true}, {shiftKey:true}, {altKey:true}, {metaKey:true}, {repeat:true}]) {
    h.key('o', {...ctrl, ...extra});
    h.key('u', {...ctrl, ...extra});
  }
  assert.equal(h.control('outcome').value, 'all');
  assert.equal(h.control('unique').attributes['aria-pressed'], 'false');
  assert.equal(h.insertions.length, 0);
});

test('edits during loading survive, detached matches and failed reloads cannot submit stale rows', async () => {
  const waiting = [];
  const h = setup(() => new Promise((resolve, reject) => waiting.push({resolve, reject})));
  h.picker.open();
  await tick();
  h.key('u', ctrl);
  h.key('d', ctrl);
  waiting.shift().resolve(history());
  await tick();
  assert.deepEqual(visible(h), ['command-history-meta-7']);
  const stale = h.control('results').children[0].children[0];
  h.control('query').value = 'unmatched';
  h.control('query').handlers.input();
  await stale.handlers.click();
  assert.equal(h.insertions.length, 0);
  h.control('reset').handlers.click();
  h.control('retry').handlers.click();
  await tick();
  waiting.shift().reject(new Error('read failed'));
  await tick();
  h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.insertions.length, 0);
  assert.equal(h.control('status').textContent, 'read failed');
  assert.deepEqual(visible(h), []);
});

test('history retains insertion errors, clears hidden rows and suppresses a held Enter after close', async () => {
  const h = setup(async () => history(), {insert: async () => { throw new Error('prompt retired'); }});
  h.picker.open();
  await tick();
  await h.control('results').children[0].children[0].handlers.click();
  assert.equal(h.control('status').textContent, 'prompt retired');
  h.key('Enter');
  h.control('close').handlers.click();
  assert.deepEqual(visible(h), []);
  assert.equal(h.control('cwd').options.length, 0);
  let suppressed = 0;
  const event = {key: 'Enter', repeat: true, preventDefault() { suppressed++; }, stopImmediatePropagation() {}};
  h.handlers.keydown(event);
  h.handlers.keyup(event);
  h.handlers.keydown(event);
  assert.equal(suppressed, 1);
});

test('a different Enter key release cannot let a held Numpad Enter reach the terminal', async () => {
  const h = setup(async () => history());
  h.picker.open();
  await tick();
  h.key('Enter', {code: 'NumpadEnter', shiftKey: true});
  h.control('close').handlers.click();
  let suppressed = 0;
  const repeat = {key: 'Enter', code: 'NumpadEnter', repeat: true, preventDefault() { suppressed++; }, stopImmediatePropagation() {}};
  h.handlers.keyup({key: 'Enter', code: 'Enter'});
  h.handlers.keydown(repeat);
  h.handlers.keyup(repeat);
  h.handlers.keydown(repeat);
  assert.equal(suppressed, 1);
});

test('history reuses an unchanged first page while counting every match and admitting late higher ranks', async () => {
  const rows = Array.from({length: 2000}, (_, i) => ({
    ...row, id: i + 1, command: i < 1000 ? 'git a-b-c ' + i : 'echo ' + i,
  }));
  rows[1900].cwd = '/project/abc';
  rows[1999].command = 'abc --help';
  const h = setup(async () => history(rows));
  h.picker.open();
  await tick();
  const results = h.control('results'), query = h.control('query');
  const original = [...results.children];
  assert.equal(original.length, 100);
  let replacements = 0;
  const replace = results.replaceChildren.bind(results);
  results.replaceChildren = (...items) => { replacements++; replace(...items); };
  query.value = 'git'; query.handlers.input();
  assert.equal(replacements, 0);
  assert.match(h.control('status').textContent, /^1000 matching commands\. Showing the first 100\./);
  query.value = 'abc'; query.handlers.input();
  assert.match(h.control('status').textContent, /^1002 matching commands\. Showing the first 100\./);
  assert.deepEqual(visible(h), [2000, 1901, ...Array.from({length: 98}, (_, i) => i + 1)]
    .map(id => 'command-history-meta-' + id));
  assert.equal(results.children[2], original[0]);
  assert.equal(original[0].children[0].attributes['aria-current'], 'false');
  assert.equal(results.children[0].children[0].attributes['aria-current'], 'true');
  query.value = ''; query.handlers.input();
  assert.notEqual(results.children[99], original[99]);
  await original[99].children[0].handlers.click();
  assert.equal(h.insertions.length, 0);
});

test('history keeps the focused record through reordering and disables reused actions until insertion settles', async () => {
  let release;
  const seen = [];
  const h = setup(async () => history([row, {...row, id: 8, command: 'Café menu'}]), {
    insert: (selection, owner, receipt) => new Promise(resolve => {
      seen.push(selection.recordId);
      release = () => { receipt('Try again'); resolve(); };
    }),
  });
  h.picker.open();
  await tick();
  const results = h.control('results'), query = h.control('query');
  const [first, second] = results.querySelectorAll();
  first.focus();
  query.value = 'café'; query.handlers.input();
  assert.equal(results.children[1].children[0], first);
  assert.equal(h.focused(), first);
  assert.equal(first.attributes['aria-current'], 'true');
  const pending = first.handlers.click();
  assert.equal(first.disabled, true);
  assert.equal(second.disabled, true);
  await second.handlers.click();
  release(); await pending;
  assert.deepEqual(seen, [7]);
  assert.equal(first.disabled, false);
  assert.equal(second.disabled, false);
  assert.equal(h.control('status').textContent, 'Try again');
});

const pageRows = n => Array.from({length:n}, (_, i) => ({...row, id:i+1, command:'echo ' + (i+1)}));

test('keys during a catalog read preview the chosen result in the latest completed query', async () => {
  let release;
  const h = setup(() => new Promise(resolve => { release = resolve; }));
  h.picker.open();
  await tick();
  search(h, 'cmd:echo');
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'F4']) assert(h.key(key));
  assert(h.key('F4', {repeat: true}));
  assert(h.key('n', ctrl));
  assert(h.key('n', ctrl));
  assert(h.key('p', ctrl));
  assert.equal(h.focused(), h.control('query'));
  assert.equal(h.control('text').textContent, '');
  release(history([row, ...pageRows(120)]));
  await tick();
  assert.equal(h.focused(), h.control('detail'));
  assert.equal(h.control('text').textContent, 'echo 4');
  assert.equal(h.control('location').textContent, row.cwd);
  assert.equal(h.insertions.length, 0);
  assert(h.key('F4'));
  assert.equal(h.focused().textContent, 'echo 4');
  await h.focused().handlers.click();
  assert.deepEqual(h.insertions[0].selection, {catalogId: 'native', recordId: 4});
});

test('loaded and loading history use the same keyboard navigation and page boundaries', async () => {
  for (const [steps, expected] of [
    [['PageDown', 'PageDown'], 'echo 13'],
    [['PageDown', 'PageUp', 'ArrowUp'], ''],
    [['p', 'p', 'ArrowDown'], 'echo 100'],
    [['End', 'Home', 'n'], 'echo 2'],
    [['F4', 'p', 'n', 'F4'], 'echo 2'],
    [['ArrowDown', 'ArrowUp', 'ArrowDown'], 'echo 1'],
  ]) {
    for (const ready of [false, true]) {
      const h = setup(async () => history(pageRows(101)));
      h.picker.open();
      if (ready) await tick();
      for (const key of steps) assert(h.key(key, ['p', 'n', 'Home', 'End'].includes(key) ? ctrl : {}));
      await tick();
      assert.equal(h.focused().textContent, expected);
      assert.equal(h.control('preview').hidden, true);
      assert.equal(h.insertions.length, 0);
    }
  }
});

test('a later edit, filter, composition, blur or Enter cancels pending history navigation', async () => {
  const win = element();
  for (const cancel of [
    h => search(h, 'echo 1'),
    h => h.key('f', ctrl),
    h => h.key('u', ctrl),
    h => h.key('Enter'),
    h => h.control('query').handlers.blur(),
    h => win.handlers.blur(),
    h => {
      h.control('query').handlers.compositionstart();
      h.control('query').handlers.compositionend({data:'e'});
    },
  ]) {
    const h = setup(async () => history(pageRows(10)), {defaultView:win});
    h.picker.open();
    assert(h.key('End', ctrl));
    assert(h.key('F4'));
    cancel(h);
    await tick();
    assert.equal(h.focused(), h.control('query'));
    assert.equal(h.control('preview').hidden, true);
    assert.equal(h.control('results').children[0].children[0].attributes['aria-current'], 'true');
    assert.equal(h.insertions.length, 0);
  }
});

test('keys held throughout a long read have a one-page bound and cannot insert on release', async () => {
  const h = setup(async () => history(pageRows(2000)));
  h.picker.open();
  for (let i = 0; i < 100; i++) assert(h.key('ArrowDown', {repeat:i > 0}));
  for (let i = 0; i < 100; i++) assert(h.key('ArrowUp', {repeat:i > 0}));
  await tick();
  assert.equal(h.focused().textContent, 'echo 100');
  assert.equal(h.insertions.length, 0);
});

test('queued navigation stays local to the read and ignores unrelated controls and IME keys', async () => {
  let release;
  const h = setup(() => new Promise(resolve => { release = resolve; }));
  h.picker.open();
  await tick();
  h.key('F4');
  h.picker.open();
  release(history(pageRows(5)));
  await tick();
  h.control('outcome').focus();
  assert.equal(h.key('ArrowDown'), false);
  h.control('query').focus();
  for (const extra of [{isComposing:true}, {keyCode:229}, {shiftKey:true}, {altKey:true},
      {metaKey:true}, {getModifierState: () => true}]) {
    assert.equal(h.key('ArrowDown', extra), false);
    assert.equal(h.key('F4', extra), false);
  }
  release(history(pageRows(3)));
  await tick();
  assert.equal(h.focused(), h.control('query'));
  assert.equal(h.control('preview').hidden, true);
  h.picker.open();
  await tick();
  assert(h.key('F4'));
  h.rotate();
  release(history(pageRows(3)));
  await tick();
  assert.equal(h.control('').open, false);
  assert.equal(h.control('text').textContent, '');
  assert.equal(h.insertions.length, 0);
});

test('queued navigation cannot open a failed, empty or invalid history search', async () => {
  for (const [query, read] of [
    ['', async () => { throw new Error('unavailable'); }],
    ['', async () => history([])],
    ['is:unknown', async () => history(pageRows(10))],
  ]) {
    const h = setup(read);
    h.picker.open(query);
    assert(h.key('F4'));
    await tick();
    assert.equal(h.focused(), h.control('query'));
    assert.equal(h.control('preview').hidden, true);
    assert.equal(h.insertions.length, 0);
  }
});

test('history pages the full ranking from one catalog and inserts the last match by record ID', async () => {
  let reads = 0;
  const rows = pageRows(2000);
  rows[0].command = 'e-c-h-o';
  rows[1999].command = 'start echo';
  const h = setup(async () => { reads++; return history(rows); });
  h.picker.open('echo'); await tick();
  const results = h.control('results'), previous = h.control('prev'), next = h.control('next');
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, false);
  assert.equal(next.hidden, false);
  const all = [];
  for (let page = 0; page < 20; page++) {
    if (page) assert(h.key('PageDown', {altKey:true}));
    assert.equal(results.children.length, 100);
    assert.match(h.control('status').textContent, new RegExp('Page ' + (page + 1) + ' of 20'));
    all.push(...visible(h));
  }
  assert.deepEqual(all, [...rows.slice(1), rows[0]].map(record => 'command-history-meta-' + record.id));
  assert(next.disabled);
  next.handlers.click();
  assert.equal(reads, 1);
  h.key('End', ctrl);
  await h.focused().handlers.click();
  assert.deepEqual(h.insertions.map(item => item.selection), [{catalogId:'native', recordId:1}]);
});

test('paging handles the last partial page, keyboard focus, hidden rows and duplicate input', async () => {
  const h = setup(async () => history(pageRows(201)));
  h.picker.open(); await tick();
  const query = h.control('query'), next = h.control('next'), previous = h.control('prev');
  h.key('End', ctrl);
  const retired = h.focused();
  h.key('PageDown', {altKey:true});
  assert.equal(h.focused().textContent, 'echo 101');
  next.focus(); next.handlers.click();
  assert.equal(h.focused(), query);
  assert.deepEqual(visible(h), ['command-history-meta-201']);
  assert.match(h.control('status').textContent, /Showing 201–201/);
  assert(next.disabled);
  query.handlers.input();
  assert.deepEqual(visible(h), ['command-history-meta-201']);
  previous.handlers.click();
  h.key('PageUp', {altKey:true});
  assert.equal(visible(h)[0], 'command-history-meta-1');
  await retired.handlers.click();
  assert.equal(h.insertions.length, 0);
  h.key('PageDown', {altKey:true});
  h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.insertions[0].selection.recordId, 101);
});

test('changed filters and reload discard old page positions and selections', async () => {
  let reads = 0;
  const h = setup(async () => {
    const rows = pageRows(220);
    if (++reads > 1) rows[0].command = 'echo replacement';
    return history(rows);
  });
  h.picker.open(); await tick();
  for (const change of [
    () => h.control('reset').handlers.click(),
    () => h.key('d', ctrl), () => h.key('o', ctrl), () => h.key('u', ctrl),
    () => { h.control('query').value = 'echo'; h.control('query').handlers.input(); },
    () => h.control('retry').handlers.click(),
  ]) {
    h.key('PageDown', {altKey:true});
    assert.equal(visible(h)[0], 'command-history-meta-101');
    h.key('ArrowDown');
    change(); await tick();
    assert.equal(visible(h)[0], 'command-history-meta-1');
    assert.equal(h.control('results').children[0].children[0].attributes['aria-current'], 'true');
  }
  assert.equal(reads, 2);
  assert.equal(h.control('results').children[0].children[0].textContent, 'echo replacement');
  h.control('query').value = 'replacement'; h.control('query').handlers.input();
  assert(h.control('prev').hidden && h.control('next').hidden);
});

test('history blocks submit, stale clicks, paging and reload during preedit until the GTK commit', async () => {
  let reads = 0;
  const rows = [...pageRows(202), {...row, id:203, command:'echo 中文'}];
  const h = setup(async () => { reads++; return history(rows); });
  h.picker.open(); await tick();
  const query = h.control('query');
  for (const extra of [{ctrlKey:true},{shiftKey:true},{metaKey:true},{isComposing:true},{keyCode:229},
      {repeat:true},{defaultPrevented:true},{getModifierState:()=>true}]) {
    h.key('PageDown', {altKey:true, ...extra});
  }
  assert.equal(visible(h)[0], 'command-history-meta-1');
  h.key('PageDown', {altKey:true});
  const stale = h.control('results').children[0].children[0];
  query.handlers.compositionstart();
  query.value = 'zhong'; query.handlers.input({isComposing:true});
  query.value = ''; query.handlers.compositionend({data:''});
  assert(h.control('next').disabled && h.control('prev').disabled && stale.disabled);
  assert.equal(h.key('PageUp', {altKey:true}), false);
  h.control('prev').handlers.click(); h.control('retry').handlers.click();
  h.control('form').handlers.submit({preventDefault() {}});
  await stale.handlers.click();
  assert.equal(visible(h)[0], 'command-history-meta-101');
  query.value = '中'; query.handlers.input({isComposing:false});
  assert.equal(stale.disabled, true);
  query.handlers.compositionend({data:'中'});
  await stale.handlers.click();
  assert.equal(h.insertions.length, 0);
  assert.equal(reads, 1);
  assert.deepEqual(visible(h), ['command-history-meta-203']);
  h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.insertions[0].selection.recordId, 203);
});

test('a catalog arriving during preedit stays inert and canceling a later candidate preserves the page', async () => {
  const h = setup(async () => history(pageRows(201)));
  h.picker.open();
  const query = h.control('query');
  query.value = 'e'; query.handlers.input({isComposing:true});
  await tick();
  assert.deepEqual(visible(h), []);
  h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.insertions.length, 0);
  query.handlers.compositionend({data:'e'});
  h.key('PageDown', {altKey:true});
  query.handlers.compositionstart();
  query.handlers.compositionend({data:''});
  query.handlers.keyup({key:'Escape', isComposing:false});
  assert.equal(visible(h)[0], 'command-history-meta-101');
  assert.equal(h.control('next').disabled, false);
  h.rotate(); h.control('next').handlers.click();
  assert.deepEqual(visible(h), []);
});

test('input-only IME commits reopen history actions on the committed query', async () => {
  const h = setup(async () => history([row, {...row, id:8, command:'echo 中文'}]));
  h.picker.open(); await tick();
  const query = h.control('query'), submit = h.control('form button[type="submit"]');
  query.value = 'zhong';
  query.handlers.input({isComposing:true});
  assert(submit.disabled);
  h.control('form').handlers.submit({preventDefault() {}});
  query.value = '中';
  query.handlers.input({isComposing:false});
  assert.equal(submit.disabled, false);
  assert.deepEqual(visible(h), ['command-history-meta-8']);
  assert.equal(h.insertions.length, 0);
  h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.insertions[0].selection.recordId, 8);
});

test('an empty GTK end followed by a composing insert or focus loss cannot leave history inert', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const h = setup(async () => history([row, {...row, id:8, command:'echo 中文'}]));
  h.picker.open(); await tick();
  const query = h.control('query'), list = h.control('results');
  query.handlers.compositionstart();
  query.handlers.compositionend({data:''});
  query.value = '中文';
  query.handlers.input({isComposing:true});
  t.mock.timers.tick(179);
  assert.equal(list.attributes['aria-busy'], 'true');
  query.handlers.keyup({isComposing:false});
  assert.deepEqual(visible(h), ['command-history-meta-8']);
  assert.equal(list.attributes['aria-busy'], 'false');
  query.handlers.compositionstart();
  query.value = 'printf';
  query.handlers.blur();
  t.mock.timers.tick(180);
  assert.deepEqual(visible(h), ['command-history-meta-7']);
  assert.equal(list.attributes['aria-busy'], 'false');
  assert.equal(h.insertions.length, 0);
});

test('holding Enter through the GTK preedit fallback cannot submit a newly enabled form', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  for (const code of ['Enter', 'NumpadEnter']) {
    const h = setup(async () => history());
    h.picker.open(); await tick();
    const query = h.control('query'), submit = h.control('form button[type="submit"]');
    query.handlers.compositionstart();
    query.handlers.compositionend({data:''});
    // IMEs can consume the first keydown entirely or report Process/229.
    if (code === 'Enter') assert(!h.key('Enter', {code}));
    assert(submit.disabled);
    t.mock.timers.tick(180);
    assert(!submit.disabled);
    assert(h.key('Enter', {code, repeat:true}), 'repeated native activation must be prevented');
    assert.deepEqual(h.insertions, []);
    h.handlers.keyup({key:'Enter', code});
    assert(!h.key('Enter', {code}), 'a new press can submit');
    h.control('form').handlers.submit({preventDefault() {}});
    await tick();
    assert.equal(h.insertions.length, 1);
    assert.equal(h.insertions[0].selection.recordId, row.id);
  }
});

test('releasing Shift during IME cannot turn a held Enter into a fresh history submission', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const h = setup(async () => history());
  h.picker.open(); await tick();
  const query = h.control('query'), submit = h.control('form button[type="submit"]');
  const capture = (extra = {}) => {
    const event = {key:'Enter', code:'Enter', target:query, repeat:false, ...extra,
      preventDefault() { this.defaultPrevented = true; }, stopImmediatePropagation() { this.stopped = true; }};
    h.handlers.keydown(event);
    return event;
  };
  query.handlers.compositionstart();
  const first = capture({shiftKey:true, isComposing:true});
  h.control('').handlers.keydown(first);
  assert(!first.defaultPrevented, 'the IME owns the initial key press');
  h.handlers.keyup({key:'Shift', code:'ShiftLeft', isComposing:true});
  query.handlers.compositionend({data:''});
  assert(submit.disabled);
  t.mock.timers.tick(180);
  assert(!submit.disabled);
  // WebKitGTK can reset repeat after the modifier is released.
  const held = capture();
  assert(held.defaultPrevented && held.stopped, 'capture must block the held physical Enter');
  h.handlers.keyup({key:'Enter', code:'Enter'});
  const fresh = capture();
  assert(!fresh.defaultPrevented && !fresh.stopped, 'release restores the next independent press');
});

test('preview shows the native command and directory intact and copy never inserts or submits', async () => {
  const command = '  printf ' + '🧪文'.repeat(480) + ' <b>tail</b>  ';
  const cwd = '/' + 'Long path/'.repeat(75) + '目录';
  const copied = [];
  const h = setup(async () => history([row, {...row, id:8, command, cwd, exitCode:1}]),
    {copy: async text => copied.push(text)});
  h.picker.open(); await tick();
  const [button, metadata, inspect] = h.control('results').children[1].children;
  assert(button.textContent.endsWith('…'));
  assert(metadata.textContent.endsWith('…'));
  inspect.handlers.click();
  assert.equal(h.focused(), h.control('detail'));
  assert.equal(h.control('preview').hidden, false);
  assert.equal(h.control('results').hidden, true);
  assert.equal(h.control('text').textContent, command);
  assert.equal(h.control('location').textContent, cwd);
  assert.match(h.control('status').textContent, /Command 2 of 2 · Failed · exit 1/);
  assert.deepEqual(copied, []);
  assert(!h.key('c', ctrl));
  for (const extra of [{repeat:true}, {isComposing:true}, {keyCode:229}, {getModifierState:()=>true},
      {altKey:true}, {metaKey:true}, {defaultPrevented:true}]) {
    h.key('C', {...ctrl, shiftKey:true, ...extra});
  }
  assert(h.key('C', {...ctrl, shiftKey:true}));
  await tick();
  assert.deepEqual(copied, [command]);
  assert.equal(h.control('').open, true);
  assert.equal(h.insertions.length, 0);
  assert.match(h.control('status').textContent, /copied/);
  assert(h.key('Escape'));
  assert.equal(h.focused(), inspect, 'a pointer click can activate Preview without focusing it');
  assert.equal(h.control('preview').hidden, true);
  assert.equal(h.control('text').textContent, '');
  assert.equal(h.control('location').textContent, '');
  assert(!h.key('C', {...ctrl, shiftKey:true}));
  await h.control('copy').handlers.click();
  assert.deepEqual(copied, [command]);
});

test('F4 browses the current page without losing the selected native record on return', async () => {
  const rows = pageRows(102);
  rows[101].cwd = null;
  const h = setup(async () => history(rows));
  h.picker.open(); await tick();
  h.key('PageDown', {altKey:true});
  assert(h.key('F4'));
  assert(h.key('p', ctrl));
  assert.equal(h.control('text').textContent, 'echo 101');
  h.key('n', ctrl); h.key('n', ctrl);
  assert.equal(h.control('text').textContent, 'echo 102');
  assert.equal(h.control('location').textContent, 'Directory unavailable');
  assert.match(h.control('status').textContent, /Command 102 of 102/);
  h.key('f', ctrl);
  assert.equal(h.focused(), h.control('query'));
  assert.equal(h.control('text').textContent, '');
  h.key('F4');
  h.control('back').handlers.click();
  assert.equal(h.focused().textContent, 'echo 102');
  h.key('F4');
  h.key('Enter', {repeat:true});
  assert.equal(h.insertions.length, 0);
  assert(h.key('Enter'));
  await tick();
  assert.deepEqual(h.insertions.map(item => item.selection), [{catalogId:'native',recordId:102}]);
  assert.equal(h.control('').open, false);
  assert.equal(h.control('text').textContent, '');
});

test('a late copy receipt cannot label a different command or cross a retired prompt', async () => {
  let release;
  const copied = [];
  const h = setup(async () => history(pageRows(2)), {copy: text => new Promise((resolve, reject) => {
    copied.push(text);
    release = reject;
  })});
  h.picker.open(); await tick();
  h.key('F4');
  const copy = h.control('copy');
  copy.focus();
  const first = copy.handlers.click();
  assert(copy.disabled);
  assert.equal(h.focused(), h.control('detail'));
  h.key('n', ctrl);
  await copy.handlers.click();
  release(new Error('clipboard busy')); await first;
  assert.equal(copy.disabled, false);
  assert.doesNotMatch(h.control('status').textContent, /clipboard busy/);
  const retry = copy.handlers.click();
  release(new Error('clipboard busy')); await retry;
  assert.match(h.control('status').textContent, /clipboard busy/);
  const pending = copy.handlers.click();
  h.rotate();
  release(new Error('retired')); await pending;
  await copy.handlers.click();
  assert.equal(h.control('text').textContent, '');
  assert.equal(h.control('location').textContent, '');
  assert.equal(h.control('status').textContent, '');
  assert.deepEqual(copied, ['echo 1','echo 2','echo 2']);
  assert.equal(h.insertions.length, 0);
});

test('leaving a preview during command copy restores directory copy for the current row', async () => {
  let resolve;
  const copied = [];
  const h = setup(async () => history([row, {...row, id:8, cwd:'/项目'}]), {
    copy: text => { copied.push(text); return new Promise(done => { resolve = done; }); },
  });
  h.picker.open(); await tick();
  h.key('F4');
  const pending = h.control('copy').handlers.click();
  h.key('Escape');
  h.key('ArrowDown');
  const directory = h.control('copy-directory');
  assert(directory.disabled);
  resolve(); await pending;
  assert.equal(directory.disabled, false);
  assert(h.control('copy').disabled);
  assert.match(h.control('status').textContent, /2 matching commands/);
  const next = directory.handlers.click();
  resolve(); await next;
  assert.deepEqual(copied, [row.command, '/项目']);
  assert.match(h.control('status').textContent, /Directory copied/);
  h.key('ArrowUp');
  assert.match(h.control('status').textContent, /2 matching commands/);
  assert.equal(h.insertions.length, 0);
});

test('reload, preedit and uncommitted field edits retire stale preview actions', async () => {
  let n = 0;
  const copied = [];
  const h = setup(async () => history([{...row, command: 'echo ' + ++n}]), {copy:text=>copied.push(text)});
  h.picker.open(); await tick();
  const inspect = h.control('results').children[0].children[2];
  const query = h.control('query');
  inspect.handlers.click();
  h.control('retry').handlers.click();
  assert.equal(h.control('text').textContent, '');
  await tick();
  inspect.handlers.click();
  assert(h.control('preview').hidden);
  h.key('F4');
  assert.equal(h.control('text').textContent, 'echo 2');
  query.value = 'exit:bad';
  await h.control('copy').handlers.click();
  h.key('Enter');
  query.handlers.input();
  h.key('F4');
  assert(h.control('preview').hidden);
  search(h, '');
  h.key('F4');
  query.handlers.compositionstart();
  h.key('F4');
  await h.control('copy').handlers.click();
  assert.equal(h.control('text').textContent, '');
  assert.deepEqual(copied, []);
  assert.equal(h.insertions.length, 0);
});

test('history filters preserve the focused action and an in-flight insert cannot strand focus', async () => {
  let rejectInsert;
  const h = setup(async () => history(pageRows(3)), {
    insert: () => new Promise((_, reject) => { rejectInsert = reject; }),
  });
  h.picker.open(); await tick();
  const query = h.control('query'), results = h.control('results');
  const inspect = results.children[1].children[2];
  inspect.focus();
  for (const key of ['u', 'd', 'o']) {
    assert(h.key(key, ctrl));
    assert.equal(h.focused(), inspect);
  }
  assert(h.key('ArrowDown'));
  assert.equal(h.focused(), results.children[2].children[2]);
  h.focused().handlers.click();
  assert.equal(h.control('text').textContent, 'echo 3');
  assert(h.key('Enter'));
  assert(h.key('Tab'));
  assert.equal(h.focused(), h.control('back'));
  assert(h.key('Tab', {shiftKey:true}));
  assert.equal(h.focused(), h.control('detail'));
  assert(h.key('Escape'));
  assert.equal(h.focused(), query);
  rejectInsert(new Error('insert failed')); await tick();
  assert(h.key('F4'));
  h.key('p', ctrl);
  assert.match(h.control('status').textContent, /insert failed.*Command 2 of 3/);
  h.control('retry').focus();
  h.control('retry').handlers.click();
  assert.equal(h.focused(), query);
  await tick();
  assert.equal(h.focused(), query);
});

test('relative age uses a fixed opening clock, intersects strict durations and reloads at that clock',async t=>{
  let now=2_000_000_000;
  t.mock.method(Date,'now',()=>now);
  const cutoff=now-86_400_000;
  const rows=[
    {...row,id:1,command:'recent',endTimeMs:now-60_000},
    {...row,id:2,command:'cutoff',endTimeMs:cutoff},
    {...row,id:3,command:'old',endTimeMs:cutoff-1},
    {...row,id:4,command:'unknown',endTimeMs:null},
    {...row,id:5,command:'future',endTimeMs:now+1},
  ];
  const h=setup(async()=>history(rows));
  h.picker.open();await tick();
  assert.deepEqual(search(h,'WITHIN:24H'),[1,2]);
  assert.deepEqual(search(h,'older:24h'),[3]);
  assert.deepEqual(search(h,'近：24小时 早于：1分钟'),[2]);
  assert.deepEqual(search(h,'within:24h within:2d older:24h'),[]);
  assert.deepEqual(search(h,'within:0001m'),[1]);
  now+=172_800_000;
  h.control('retry').handlers.click();await tick();
  assert.deepEqual(search(h,'within:24h'),[1,2],'reload retains opening time');
  h.picker.open('within:24h');await tick();
  assert.deepEqual(visible(h),[],'reopening adopts the new clock');
});

test('invalid time clauses stop recall and both copy actions, including stale controls',async()=>{
  const copies=[];
  const h=setup(async()=>history(),{copy:text=>copies.push(text)});
  h.picker.open();await tick();
  const old=h.control('results').children[0].children[0];
  for(const q of ['within:', 'older:0h','within:1.5h','within:-1h','older:24','within:1s',
    'within:9007199254740991d','within:9007199254740992m','-within:1d','-older:1h','-近：24小时','早于：零天']){
    assert.deepEqual(search(h,q),[],q);
    assert(h.control('copy-directory').disabled,q);
    assert(h.control('form button[type="submit"]').disabled,q);
    await old.handlers.click();
    await h.control('copy-directory').handlers.click();
    h.key('d',{altKey:true,code:'KeyD'});
    h.handlers.keyup({key:'d',code:'KeyD'});
    h.control('form').handlers.submit({preventDefault(){}});
    assert.match(h.control('status').textContent,/age|minus|value/,q);
  }
  assert.deepEqual(copies,[]);assert.equal(h.insertions.length,0);
});

test('history directory copy uses selected exact path and guards privacy, IME and held shortcuts',async()=>{
  const copied=[];
  const h=setup(async()=>history([{...row,cwd:'/work/中文 folder'}, {...row,id:8,command:'second',cwd:null}]),
    {copy:async text=>copied.push(text)});
  h.picker.open();await tick();
  assert(!h.control('copy-directory').disabled);
  assert(h.key('d',{altKey:true,code:'KeyD'}));await tick();
  assert.deepEqual(copied,['/work/中文 folder']);
  assert.equal(h.control('').open,true);assert.equal(h.insertions.length,0);
  h.key('d',{altKey:true,code:'KeyD',repeat:true});await tick();assert.equal(copied.length,1);
  const held={key:'d',code:'KeyD',repeat:true,preventDefault(){this.prevented=true;},stopImmediatePropagation(){this.stopped=true;}};
  h.handlers.keydown(held);assert(held.prevented&&held.stopped);
  h.handlers.keyup({key:'d',code:'KeyD'});
  h.control('query').handlers.compositionstart();h.key('d',{altKey:true,code:'KeyD'});await tick();assert.equal(copied.length,1);
  h.control('query').handlers.compositionend({data:'字'});
  h.key('ArrowDown');h.key('ArrowDown');
  assert(h.control('copy-directory').disabled);
  await h.control('copy-directory').handlers.click();assert.equal(copied.length,1);
  search(h,'printf');h.key('F4');
  await h.control('copy-directory').handlers.click();assert.deepEqual(copied,['/work/中文 folder','/work/中文 folder']);
  h.rotate();await h.control('copy-directory').handlers.click();assert.equal(copied.length,2);
});

test('directory copy rejects unsafe paths and private sources, and late receipts cannot relabel a new row',async()=>{
  const copies=[];
  const bad=[null,'relative','/work/a\nb','/work/\u202eabc','/work/\ud800', ...['\u034f','\ufe0f','\u115f','\u17b4','\u3164','\uffa0','\ufff0','\ufff9','\u00a0','\u2007','\u{e01f0}'].map(c=>'/work/a'+c+'b'), '/'+'x'.repeat(4096)];
  for(const cwd of bad){
    const h=setup(async()=>history([{...row,cwd}]),{copy:text=>copies.push(text)});
    h.picker.open();await tick();assert(h.control('copy-directory').disabled,String(cwd));
    await h.control('copy-directory').handlers.click();
  }
  const privateView=setup(async()=>history(),{privateTitle:true,copy:text=>copies.push(text)});
  privateView.picker.open();await tick();assert(privateView.control('copy-directory').disabled);
  await privateView.control('copy-directory').handlers.click();
  assert.deepEqual(copies,[]);
  let reject;
  const h=setup(async()=>history([{...row,cwd:'/a'},{...row,id:8,command:'second',cwd:'/b'}]),
    {copy:text=>{copies.push(text);return new Promise((_,r)=>reject=r);}});
  h.picker.open();await tick();
  const pending=h.control('copy-directory').handlers.click();
  h.key('ArrowDown');h.key('ArrowDown');
  assert.match(h.control('status').textContent,/2 matching commands/);
  reject(Error('old copy failure'));await pending;
  assert.doesNotMatch(h.control('status').textContent,/old copy failure/);
  assert.deepEqual(copies,['/a']);
});

test('returning to a history page reuses immutable time summaries while retiring its old controls',async t=>{
  let formatted=0;
  const original=Intl.DateTimeFormat;
  const real=new original(undefined,{dateStyle:'short',timeStyle:'medium'});
  t.mock.method(Intl,'DateTimeFormat',function(){return {format(value){formatted++;return real.format(value);}};});
  const h=setup(async()=>history(pageRows(101)));
  h.picker.open();await tick();assert.equal(formatted,100);
  const first=h.control('results').children[0].children[0];
  h.key('PageDown',{altKey:true});assert.equal(formatted,101);
  h.key('PageUp',{altKey:true});assert.equal(formatted,101);
  assert.notEqual(h.control('results').children[0].children[0],first);
  await first.handlers.click();assert.equal(h.insertions.length,0);
});

test('an oversized history edit cannot silently match its first 4,096 units, including IME commits', async () => {
  const html = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const limit = Number(html.match(/id="command-history-query"[^>]*maxlength="(\d+)"/)[1]);
  const prefix = 'cmd:printf'.padEnd(4096);
  const h = setup(async () => history([row]));
  h.picker.open(prefix); await tick();
  const field = h.control('query'), submit = h.control('form button[type="submit"]');
  assert(!submit.disabled);
  const stale = h.control('results').children[0].children[0];
  for (const suffix of ['-exit:0', '🧪', '中文']) {
    field.handlers.compositionstart();
    const edit = (prefix + suffix).slice(0, limit);
    // Native fields can omit a partial surrogate pair at maxlength.
    field.value = edit.replace(/[\uD800-\uDBFF]$/, '');
    field.handlers.input({isComposing:true});
    assert(submit.disabled);
    field.handlers.compositionend({data:suffix});
    assert.equal(field.attributes['aria-invalid'], 'true');
    assert.match(h.control('status').textContent, /4,096/);
    assert(submit.disabled);
    await stale.handlers.click();
    h.control('form').handlers.submit({preventDefault() {}});
    assert.deepEqual(search(h, prefix), [7]);
  }
  assert.deepEqual(h.insertions, []);
});

test('returning from Preview keeps the action as well as the row, even after browsing', async () => {
  const h = setup(async () => history(pageRows(3)));
  h.picker.open(); await tick();
  const inspect = index => h.control('results').children[index].children[2];
  inspect(0).focus();
  assert(h.key('F4'));
  assert(h.key('Escape'));
  assert.equal(h.focused(), inspect(0));
  for (const [key, index] of [['Escape', 1], ['F4', 2], ['Back', 2]]) {
    h.focused().handlers.click();
    assert.equal(h.focused(), h.control('detail'));
    h.key('n', ctrl);
    if (key === 'Back') h.control('back').handlers.click();
    else assert(h.key(key));
    assert.equal(h.focused(), inspect(index));
  }
  const command = h.control('results').children[2].children[0];
  command.focus();
  assert(h.key('F4'));
  assert(h.key('Escape'));
  assert.equal(h.focused(), command);
  assert.deepEqual(h.insertions, []);
});

test('Preview reserves the wrapped history status so a second click cannot land on Insert', async () => {
  const win = element();
  const h = setup(async () => ({...history(), diagnostics:['Older records were skipped.']}), {defaultView:win});
  h.picker.open(); await tick();
  const status = h.control('status');
  status.offsetHeight = 84;
  h.control('results').children[0].children[2].handlers.click();
  assert.equal(status.style.minHeight, '84px');
  status.offsetHeight = 40;
  h.key('n', ctrl);
  assert.equal(status.style.minHeight, '84px');
  h.control('back').handlers.click();
  assert.equal(status.style.minHeight, '');
  h.focused().handlers.click();
  assert.equal(status.style.minHeight, '40px');
  win.handlers.resize();
  assert.equal(status.style.minHeight, '');
  h.key('Escape');
  h.control('query').focus();
  h.key('F4');
  assert.equal(status.style.minHeight, '');
  assert.deepEqual(h.insertions, []);
});

test('history filtering restores focus when the focused footer action disappears or disables', async () => {
  const h = setup(async () => history(pageRows(101)));
  for (const name of ['next', 'prev', 'copy-directory', 'form button[type="submit"]']) {
    h.picker.open(); await tick();
    if (name === 'prev') h.key('PageDown', {altKey:true});
    const action = h.control(name);
    assert(!action.disabled && !action.hidden);
    action.focus();
    h.key('o', ctrl);
    assert.equal(h.focused(), name === 'prev' ? h.control('query') : action);
    h.key('o', ctrl);
    assert.equal(h.focused(), h.control('query'));
  }
});

test('history shortcuts keep held keys out of the query and the terminal after modifier release', async () => {
  const h = setup(async () => history(pageRows(101)), {copy: async () => {}});
  const captured = (key, code, extra = {}) => {
    const event = {key, code, repeat:false, target:h.focused(), ...extra,
      preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }};
    h.handlers.keydown(event);
    return Boolean(event.prevented && event.stopped);
  };
  const release = key => h.handlers.keyup({key, code:key + 'Left'});
  h.picker.open('echo');
  for (const key of ['n', 'p', 'f', 'd', 'u', 'o', 'PageDown']) {
    const paging = key === 'PageDown';
    const code = paging ? key : key === 'f' ? 'Unidentified' : 'Key' + key.toUpperCase();
    const flags = paging ? {altKey:true} : ctrl;
    assert(h.key(key, {...flags, code}));
    if (key === 'n') {
      assert(!captured(key, code, {...flags, repeat:true}));
      assert(h.key(key, {...flags, code, repeat:true}));
      await tick();
      assert.equal(h.focused().textContent, 'echo 2');
      h.key('Home', ctrl);
    }
    release(paging ? 'Alt' : 'Control');
    assert(captured(key, code), key + ' with repeat reset by GTK');
    assert(captured(key, code, {repeat:true}));
    h.handlers.keyup({key, code});
    assert(!captured(key, code));
  }
  assert(h.key('F4'));
  assert(h.key('C', {ctrlKey:true, shiftKey:true, code:'KeyC'}));
  h.control('close').handlers.click();
  release('Shift');
  assert(captured('c', 'KeyC', ctrl));
  h.handlers.keyup({key:'c', code:'KeyC'});
  assert(!captured('c', 'KeyC', ctrl));
  assert.deepEqual(h.insertions, []);
});

test('switching input sources with Ctrl+Space cannot activate history or leave a stray space', async () => {
  const h = setup(async () => history());
  h.picker.open(); await tick();
  for (const target of [h.control('query'), {tagName:'BUTTON'}, {tagName:'SELECT'}, {tagName:'SUMMARY'}]) {
    for (const shiftKey of [false, true]) {
      const event = {target, shiftKey, code:'Space'};
      assert(!h.key(' ', event));
      assert(h.key(' ', {...event, ctrlKey:true}));
      h.handlers.keyup({key:'Control', code:'ControlLeft'});
      let blocked = false;
      h.handlers.keydown({key:' ', code:'Space', repeat:false,
        preventDefault() { blocked = true; }, stopImmediatePropagation() {}});
      assert(blocked);
      h.handlers.keyup({key:' ', code:'Space'});
    }
  }
  for (const flags of [{isComposing:true}, {keyCode:229}, {getModifierState:() => true},
      {altKey:true}, {metaKey:true}, {target:h.control('detail')}])
    assert(!h.key(' ', {ctrlKey:true, code:'Space', ...flags}));
  assert.deepEqual(h.insertions, []);
});

test('history distinguishes collapsed directory labels without changing filters, preview or copy', async () => {
  const paths = ['/work/A  B', '/work/A B', '/work/中文', '/work/中文 ', '/work/中文\\u0020'];
  const copied = [];
  const h = setup(async () => history(paths.map((cwd, id) => ({...row, id:id+1, cwd}))),
    {cwd:paths[0], copy:async value => copied.push(value)});
  h.picker.open(); await tick();
  const cwd = h.control('cwd'), [, here, group] = cwd.children;
  const options = [here, ...group.children];
  assert.deepEqual(options.map(option => option.value), paths);
  const labels = options.map(option => option.textContent.trim().replace(/ +/g, ' '));
  assert.deepEqual(labels, ['/work/A\\u0020\\u0020B', '/work/A B', '/work/中文',
    '/work/中文\\u0020', '/work/中文\\\\u0020']);
  for (const [index, path] of paths.entries()) {
    cwd.value = path;
    cwd.handlers.change();
    assert.deepEqual(visible(h), ['command-history-meta-' + (index+1)]);
    assert(h.control('results').children[0].children[1].textContent.endsWith(labels[index]));
    h.key('F4');
    assert.equal(h.control('location').textContent, path);
    await h.control('copy-directory').handlers.click();
    h.key('Escape');
  }
  assert.deepEqual(copied, paths);
  assert.deepEqual(h.insertions, []);
});

test('held history navigation and editing cannot alter a recalled prompt', async () => {
  for (const key of ['ArrowDown', 'PageDown', 'ArrowRight', 'Backspace', 'Delete', 'Tab']) {
    const h = setup(async () => history([row]));
    h.picker.open(); await tick();
    const dialog = h.control('');
    dialog.contains = target => target === h.control('query') || target === h.focused();
    h.key(key, {code:key, currentTarget:dialog});
    const press = target => {
      const next = {target, key, code:key, repeat:true, stopImmediatePropagation() {},
        preventDefault() { this.defaultPrevented = true; }};
      h.handlers.keydown(next);
      return !!next.defaultPrevented;
    };
    assert(!press(h.focused()));
    await h.control('results').children[0].children[0].handlers.click();
    assert.equal(h.insertions.length, 1);
    assert(press({}));
    h.handlers.keyup({key, code:key});
    assert(!press({}));
  }
});

test('Process without keyCode 229 still owns its physical Enter after Shift comes up', async () => {
  const h = setup(async () => history([row]));
  h.picker.open(); await tick();
  for (const code of ['Enter','NumpadEnter']) {
    assert(!h.key('Process', {code, shiftKey:true}));
    h.handlers.keyup({key:'Shift', code:'ShiftLeft'});
    const next = () => {
      const key = {key:'Enter', code, repeat:false, stopImmediatePropagation() {},
        preventDefault() { this.defaultPrevented = true; }};
      h.handlers.keydown(key);
      return !!key.defaultPrevented;
    };
    assert(next());
    h.handlers.keyup({key:'Enter', code});
    assert(!next());
  }
});

test('a late insertion preserves newer search input and requires Reload before another insert', async () => {
  for (const action of ['query','composition','blur','select']) {
    const pending = [], events = {};
    let reads = 0, returned = 0;
    const h = setup(async () => ({...history([row, {...row,id:8,command:'第一份🌙'}]), catalogId:'catalog-'+ ++reads}), {
      defaultView:{addEventListener(type, fn) { events[type] = fn; }},
      insert: (selection, owner, receipt) => new Promise(done => {
        pending.push({selection, finish() { receipt(null); done(); }});
      }),
      returnToTerminal() { returned++; },
    });
    h.picker.open(); await tick();
    const query = h.control('query'), results = h.control('results');
    const first = results.children[0].children[0];
    const call = first.handlers.click();
    if (action === 'composition') {
      query.handlers.compositionstart(); query.value='di'; query.handlers.input({isComposing:true});
    } else if (action === 'query') search(h,'第一份🌙');
    else if (action === 'select') h.key('a', ctrl);
    else events.blur();
    pending[0].finish(); await call;
    assert.equal(returned,0);
    assert.equal(h.focused(), query);
    assert(h.control('').open);
    if (action === 'composition') {
      assert.equal(query.value,'di');
      query.value='第一份🌙'; query.handlers.compositionend({data:'第一份🌙'});
    } else if (action !== 'query') search(h,'第一份🌙');
    assert.equal(query.value,'第一份🌙');
    assert.match(h.control('status').textContent,/inserted.*Reload/i);
    assert(h.control('form button[type="submit"]').disabled);
    h.control('form').handlers.submit({preventDefault() {}});
    first.handlers.click();
    results.children[0].children[0].handlers.click();
    assert(h.key('ArrowDown'));
    assert.equal(h.focused(), results.children[0].children[2]);
    h.focused().handlers.click();
    assert.equal(h.control('text').textContent,'第一份🌙');
    assert(h.key('Enter'));
    assert.equal(pending.length,1);
    h.control('retry').handlers.click(); await tick();
    assert.equal(query.value,'第一份🌙');
    const next = results.children[0].children[0].handlers.click();
    assert.deepEqual(pending[1].selection,{catalogId:'catalog-2',recordId:8});
    pending[1].finish(); await next;
    assert.equal(returned,1);
  }
});

test('reopening history waits for an earlier insertion before replacing the catalog', async () => {
  let reads = 0, finish;
  const h = setup(async () => { reads++; return history([row]); }, {
    insert: (selection, owner, receipt) => new Promise(done => { finish = () => { receipt(null); done(); }; }),
  });
  h.picker.open(); await tick();
  const call = h.control('results').children[0].children[0].handlers.click();
  h.control('close').handlers.click(); h.picker.open('café'); await tick();
  assert.equal(reads,1);
  assert(h.control('form button[type="submit"]').disabled);
  finish(); await call; await tick();
  assert.equal(reads,2);
  assert.equal(h.control('query').value,'café');
  assert.equal(h.control('results').children.length,1);
});

test('Tab and arrows still reach Preview and Copy after the catalog has been used', async () => {
  for (const [count,privateTitle] of [[3,false],[3,true],[101,true]]) {
    let finish, copied, done;
    const h = setup(async () => history(pageRows(count)), {
      privateTitle,
      insert: (_, owner, receipt) => new Promise(resolve => { finish = () => { receipt(null); resolve(); }; }),
      copy: value => new Promise(resolve => { copied=value; done=resolve; }),
    });
    h.picker.open(); await tick();
    const inspect = index => h.control('results').children[index].children[2];
    const request = h.control('results').children[0].children[0].handlers.click();
    h.key('u',ctrl);
    finish(); await request;
    const wrap = (first,last) => {
      first.focus();
      assert(h.key('Tab',{shiftKey:true}));
      assert.equal(h.focused(),last);
      assert(h.key('Tab'));
      assert.equal(h.focused(),first);
    };
    const directory = h.control('copy-directory'), next = h.control('next');
    h.control('reset').focus();
    assert(!h.key('Tab'),'native Tab enters the list');
    wrap(h.control('retry'), !privateTitle ? directory : count > 100 ? next : inspect(0));
    h.control('query').focus();
    for (const [key,index] of [['ArrowDown',0],['ArrowDown',1],['ArrowUp',0]]) {
      assert(h.key(key));
      assert.equal(h.focused(),inspect(index));
    }
    h.focused().handlers.click();
    wrap(h.control('back'), privateTitle ? h.control('copy') : directory);
    const copy = h.control('copy').handlers.click();
    assert.equal(copied,'echo 1');
    wrap(h.control('back'), count > 100 ? next : h.control('detail'));
    done(); await copy;
    wrap(h.control('back'), privateTitle ? h.control('copy') : directory);
  }
});

test('explicit navigation restores a scrolled-away command or Preview even when focus stays put', async () => {
  const h = setup(async () => history(pageRows(100)));
  h.picker.open(); await tick();
  const items = h.control('results').children;
  for (const [key, index] of [['End', 99], ['Home', 0]]) {
    assert(h.key(key, ctrl));
    for (const target of [items[index].children[0], items[index].children[2]]) {
      target.focus();
      // The browser fires no new focus event for an already focused element.
      const focus = target.focus;
      target.focus = () => { if (h.focused() !== target) focus(); };
      const calls = [];
      target.scrollIntoView = options => calls.push(options);
      assert(!h.key(key));
      assert(!h.key(key, {...ctrl, isComposing:true}));
      assert(h.key(key, {...ctrl, repeat:true}));
      assert.deepEqual(calls, []);
      assert(h.key(key, ctrl));
      assert.equal(h.focused(), target);
      assert.deepEqual(calls, [{block:'nearest'}]);
    }
  }
  assert.equal(h.insertions.length, 0);
});
