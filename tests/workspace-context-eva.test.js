import test from 'node:test';
import assert from 'node:assert/strict';
import {installWorkspaceContext} from '../web/workspace-context.js';

test('Review with Eva sends the displayed saved identity and revision and rejects unsaved edits', async () => {
  const nodes = new Map(), reviewed = [], native = [];
  const identity = {task: 'jterm:task:fixture', incarnation: '11111111-1111-4111-8111-111111111111', generation: 4};
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, {
      value: '', textContent: '', hidden: false, open: false, disabled: false, handlers: new Map(),
      addEventListener(name, handler) { this.handlers.set(name, handler); },
      append() {}, replaceChildren() {},
      fire(name) { return this.handlers.get(name)?.(); },
    });
    return nodes.get(id);
  };
  let active = identity;
  const context = installWorkspaceContext({getElementById: get, createElement: () => ({append() {}})}, {
    owner: () => active,
    sameIdentity: (a, b) => a?.task === b?.task && a?.incarnation === b?.incarnation && a?.generation === b?.generation,
    work: async fn => fn(),
    call: async action => {
      native.push(action);
      if (action.choice.kind === 'preview') return {kind: 'context_preview', preview: {
        identity, revision: '7', title: 'Review saved work', repository: '/tmp/fixture',
        body: 'Saved context for the worktree',
      }};
      return {kind: 'context', context: {
        identity, revision: '7', fields: {goal: 'Review saved work', completed: '', remaining: '', constraints: ''},
        materials: [{id: 'note', kind: 'Note', label: 'Saved note', text: 'saved text'}],
      }};
    },
    reviewWithEva: async (owner, revision) => reviewed.push({owner, revision}),
    canDraft: () => true, openDraft() {},
  });
  const panel = get('native-context');
  panel.open = true;
  await panel.fire('toggle');
  await new Promise(setImmediate);
  context.controls();
  assert.equal(get('native-context-eva').disabled, false);
  await get('native-context-eva').fire('click');
  assert.deepEqual(reviewed, [{owner: identity, revision: '7'}]);
  assert.deepEqual(native, [{operation: 'context', identity, choice: {kind: 'read'}}]);
  await get('native-context-preview').fire('click');
  context.controls();
  assert.equal(get('native-context-use').disabled, false);
  context.invalidatePreview();
  context.controls();
  assert.equal(get('native-context-use').disabled, true);
  assert.equal(get('native-context-preview').disabled, false);
  assert.equal(get('native-context-goal').value, 'Review saved work');
  get('native-context-note').value = 'Unsaved material';
  get('native-context-note').fire('input');
  context.invalidatePreview();
  assert.equal(get('native-context-note').value, 'Unsaved material');
  assert.equal(get('native-context-eva').disabled, true);
  await get('native-context-eva').fire('click');
  assert.equal(reviewed.length, 1);
  context.reset();
  await get('native-context-eva').fire('click');
  assert.equal(reviewed.length, 1);
});
