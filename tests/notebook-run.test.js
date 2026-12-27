import assert from 'node:assert/strict';
import {test} from 'node:test';
import {installNotebook} from '../web/notebook-panel.js';

const settle = () => new Promise(resolve => setImmediate(resolve));
const running = {documentId:'doc', runId:'run', revision:1, cell:0,
  outcome:{kind:'running'}, stdout:'first 🧪\n', stderr:''};
const exited = {kind:'exited', code:0};

async function panel(t, initial = running) {
  t.mock.timers.enable({apis:['setTimeout']});
  const createElement = () => ({
    dataset:{}, events:{}, files:[], children:[],
    setAttribute() {}, toggleAttribute() {}, focus() {},
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
    addEventListener(type, handler) { this.events[type] = handler; },
    click() { this.events.click(); },
  });
  const nodes = new Map();
  function getElementById(id) {
    if (!nodes.has(id)) nodes.set(id, createElement());
    return nodes.get(id);
  }
  const get = id => getElementById('notebook-' + id);
  const snapshot = {documentId:'doc', name:'test.jtnb.md', sha256:'hash',
    parts:[{kind:'cell', index:0, interpreter:'/bin/sh', source:'echo test\n'}]};
  const calls = [], replies = [];
  installNotebook({getElementById, createElement}, async (method, args) => {
    if (args.request?.action === 'inspect') return {kind:'state', value:{document:snapshot, run:initial}};
    calls.push(method === 'copy_terminal_text' ? {copy:args.text} : args.request);
    return new Promise((resolve,reject) => replies.push({resolve,reject}));
  });
  await settle();
  return {get, calls, replies, start:get('parts').children[0].children[2], stop:get('parts').children[0].children[3],
    message:() => get('status').textContent ?? '',
    async poll(value) {
      const index = replies.length;
      t.mock.timers.tick(160);
      const request = replies[index];
      assert.equal(calls[index]?.action,'poll');
      if (value instanceof Error) request.reject(value);
      else request.resolve({kind:'run',value});
      await settle();
    }};
}

test('notebook stream buttons reject empty and NUL text and follow live lane availability', async t => {
  const h = await panel(t, {...running,stdout:'bad\0text'});
  const out = h.get('copy-stdout'), err = h.get('copy-stderr');
  assert.ok(out.disabled && err.disabled);
  assert.match(out.title,/NUL/);
  out.click(); err.click();
  assert.deepEqual(h.calls, []);
  await h.poll({...running,revision:2,stdout:'bad\0text',stderr:'诊断\n'});
  assert.ok(out.disabled && !err.disabled);
  err.click();
  assert.deepEqual(h.calls.at(-1), {copy:'诊断\n'});
  h.replies.at(-1).resolve();
  await settle();
  assert.match(h.message(),/stderr copied/i);
});

test('a copy uses the clicked snapshot and reports newer output without retrying the clipboard', async t => {
  const h = await panel(t, {...running,stderr:'warning'});
  h.get('copy-stdout').click();
  h.get('copy-stdout').click();
  assert.ok(h.get('copy-stderr').disabled);
  assert.equal(h.stop.disabled, false);
  await h.poll({...running,revision:2,stdout:running.stdout+'next\n',stderr:'warning'});
  h.replies[0].resolve();
  await settle();
  assert.deepEqual(h.calls,[{copy:running.stdout},{action:'poll',documentId:'doc',runId:'run',after:1}]);
  assert.match(h.message(),/stdout copied.*newer/i);
  assert.ok(!h.get('copy-stdout').disabled && !h.get('copy-stderr').disabled);
});

test('a clipboard error survives a final poll of the same run, but cannot leak into a new run', async t => {
  const h = await panel(t);
  h.get('copy-stdout').click();
  await h.poll({...running,revision:2,outcome:exited});
  h.replies[0].reject(Error('clipboard unavailable'));
  await settle();
  assert.match(h.message(),/clipboard unavailable/);
  h.get('copy-stdout').click();
  const old = h.replies.at(-1);
  h.start.click();
  h.start.click();
  assert.equal(h.calls.filter(c=>c.action==='run').length,1);
  h.replies.at(-1).resolve({kind:'run',value:{...running,runId:'second',stdout:'second',outcome:exited}});
  await settle();
  assert.equal(h.get('copy-stdout').disabled,false);
  h.get('copy-stdout').click();
  const current = h.replies.at(-1);
  old.reject(Error('obsolete'));
  await settle();
  assert.equal(h.message(),'');
  assert.equal(h.get('copy-stdout').disabled,true);
  current.resolve();
  await settle();
  assert.match(h.message(),/stdout copied/i);
});

test('poll recovery removes only its own warning and never resubmits Stop or Run', async t => {
  const h = await panel(t);
  await h.poll(Error('temporary read failure'));
  assert.match(h.message(),/temporary read failure/);
  await h.poll(null);
  assert.equal(h.message(),'');
  await h.poll({...running,runId:'other',stdout:'not mine',revision:2});
  assert.match(h.message(),/stale/i);
  assert.equal(h.get('stdout').textContent,running.stdout);
  h.stop.click(); h.stop.click();
  h.replies.at(-1).reject(Error('stop rejected'));
  await settle();
  await h.poll({...running,revision:2});
  assert.match(h.message(),/stop rejected/);
  assert.equal(h.stop.disabled,false);
  h.stop.click();
  h.replies.at(-1).resolve({kind:'stopping'});
  await settle();
  h.stop.click(); h.start.click();
  assert.equal(h.stop.disabled,true);
  assert.equal(h.start.disabled,true);
  await h.poll({...running,revision:3,outcome:{kind:'stopped',code:null,signal:9}});
  assert.equal(h.message(),'');
  assert.equal(h.start.disabled,false);
  assert.equal(h.calls.filter(c=>c.action==='stop').length,2);
  assert.equal(h.calls.filter(c=>c.action==='run').length,0);
});
