import test from 'node:test';
import assert from 'node:assert/strict';
import {installPaneGit} from '../web/pane-git.js';

function harness() {
  const owner = {session: 'a'.repeat(32), epoch: 1, generation: 1};
  let current = owner;
  let panes = [{id: 'active-pane', epoch: 1}, {id: 'peer-pane', epoch: 2}];
  let poll;
  const events = new Map(), labels = new Map(), parents = new Map(), requests = [], writes = [], updates = [];
  const document = {
    hidden: false,
    getElementById(id) {
      if (!parents.has(id)) parents.set(id, {prepend: label => labels.set(id, label)});
      return parents.get(id);
    },
    createElement() {
      const label = {setAttribute() {}, remove() { this.removed = true; }};
      const state = {hidden: false, textContent: '', title: ''};
      for (const key of Object.keys(state)) {
        Object.defineProperty(label, key, {
          get: () => state[key],
          set: value => { state[key] = value; writes.push(key); },
        });
      }
      return label;
    },
    addEventListener: (name, callback) => events.set(name, callback),
    removeEventListener: name => events.delete(name),
  };
  const stop = installPaneGit(document, {
    invoke: (name, args) => new Promise((resolve, reject) => requests.push({name, args, resolve, reject})),
    onActive: (owner, row) => updates.push({owner, row}),
    getOwner: () => current,
    getPanes: () => panes,
    interval: callback => { poll = callback; return 7; },
    cancelInterval: value => assert.equal(value, 7),
  });
  return {
    owner, writes, labels, requests, updates, stop, poll, setOwner: value => { current = value; },
    setPanes: value => { panes = value; },
    privacyChanged: () => events.get('aether-tab-privacy-changed')(),
    async answer(rows) {
      requests.at(-1).resolve(rows);
      await new Promise(resolve => setImmediate(resolve));
    },
  };
}

const active = {epoch: 1, cwd: '/project', branch: 'master', dirty: false};
const peer = {epoch: 2, cwd: '/other', branch: null, dirty: null};

test('pane directories poll visible epochs and paint only changed values', async () => {
  const h = harness();
  assert.deepEqual(h.requests[0].args, {owner: h.owner, epochs: [1, 2]});
  await h.answer([active, peer]);
  const label = h.labels.get('active-pane');
  assert.equal(label.textContent, '/project  ·  master');
  h.writes.length = 0;

  void h.poll();
  await h.answer([{...active}, {...peer}]);
  assert.deepEqual(h.writes, []);

  void h.poll();
  await h.answer([{...active, dirty: true}, peer]);
  assert.deepEqual(h.writes, ['textContent', 'title']);
  assert.match(label.title, /uncommitted changes/);
  h.writes.length = 0;

  h.setPanes([{id: 'active-pane', epoch: 1}]);
  void h.poll();
  assert.deepEqual(h.requests.at(-1).args.epochs, [1]);
  assert.equal(h.labels.get('peer-pane').title, '');
  await h.answer([{...active, dirty: true}]);
  h.stop();
});

test('a failed poll keeps the active Git review and labels until a verified update', async () => {
  const h = harness();
  await h.answer([active, peer]);
  h.writes.length = 0;
  const failed = h.poll();
  h.requests.at(-1).reject(new Error('interrupted'));
  await failed;
  assert.deepEqual(h.updates, [{owner: h.owner, row: active}]);
  assert.deepEqual(h.writes, []);

  void h.poll();
  await h.answer([peer]);
  assert.deepEqual(h.updates.at(-1), {owner: h.owner, row: null});
  assert.equal(h.labels.get('active-pane').hidden, true);
  assert.equal(h.labels.get('peer-pane').textContent, '/other');
  h.stop();
});

test('a failed poll still retires changed panes and cannot restore private details', async () => {
  const h = harness();
  await h.answer([active, peer]);
  const changed = h.poll();
  h.setPanes([{id: 'active-pane', epoch: 1}, {id: 'peer-pane', epoch: 3}]);
  h.requests.at(-1).reject(new Error('pane closed'));
  await changed;
  assert.equal(h.labels.get('peer-pane').textContent, '');
  assert.equal(h.labels.get('active-pane').textContent, '/project  ·  master');

  const stale = h.poll();
  h.setOwner(null);
  h.privacyChanged();
  h.requests.at(-1).reject(new Error('stale'));
  await stale;
  assert.equal(h.labels.get('active-pane').title, '');
  assert.deepEqual(h.updates, [{owner: h.owner, row: active}]);
  h.stop();
});

test('privacy and pane reuse clear old labels while a request is pending', async () => {
  const h = harness();
  await h.answer([active, peer]);
  const label = h.labels.get('active-pane');
  void h.poll();
  h.setOwner(null);
  h.privacyChanged();
  assert.equal(label.hidden, true);
  assert.equal(label.textContent, '');
  assert.equal(label.title, '');

  const next = {session: 'b'.repeat(32), epoch: 3, generation: 1};
  h.setOwner(next);
  h.setPanes([{id: 'active-pane', epoch: 3}]);
  h.privacyChanged();
  await h.answer([active, peer]);
  assert.equal(label.textContent, '');
  assert.deepEqual(h.requests.at(-1).args, {owner: next, epochs: [3]});
  await h.answer([{epoch: 3, cwd: '/new', branch: null, dirty: null}]);
  assert.equal(label.textContent, '/new');

  void h.poll();
  h.stop();
  await h.answer([{epoch: 3, cwd: '/late', branch: null, dirty: null}]);
  assert.equal(label.removed, true);
  assert.equal(label.textContent, '/new');
});

test('revealing the same owner requests fresh directories after privacy changes', async () => {
  const h = harness();
  await h.answer([active]);
  const label = h.labels.get('active-pane');
  void h.poll();
  h.setOwner(null);
  h.privacyChanged();
  h.setOwner(h.owner);
  h.privacyChanged();
  await h.answer([{...active, cwd: '/stale'}]);

  assert.equal(label.hidden, true);
  assert.equal(label.title, '');
  assert.deepEqual(h.requests.at(-1).args.epochs, [1, 2]);
  await h.answer([{...active, cwd: '/fresh'}]);
  assert.equal(label.textContent, '/fresh  ·  master');
  h.stop();
});
