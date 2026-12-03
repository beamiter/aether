import test from 'node:test';
import assert from 'node:assert/strict';
import {installEvaWorkspaceContext} from '../web/eva-workspace-context.js';

const packet = {
  schema_version: 1, project_id: 'project-a', conversation: 'task-a', revision: 7,
  goal: 'Inspect the release', completed: 'Build finished', remaining: 'Review tests', constraints: 'Keep approval',
  materials: [{
    id: 'material-a', label: 'Build output', kind: 'Log', text: '<script>untrusted source</script>',
    truncated: true, source: {conversation: 'source-task', event_id: 'output-event', revision: '12'},
  }],
};
const view = {
  connected: true, scope_revision: 4, workspace_context_supported: true, lines: [],
  workspace_review: {packet_id: 'packet-a', ready: false, packet},
};

function fixture() {
  const nodes = new Map(), actions = [];
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, {
      value: '', textContent: '', hidden: false, disabled: false, handlers: new Map(),
      addEventListener(name, handler) { this.handlers.set(name, handler); },
      fire(name) { return this.handlers.get(name)?.(); },
    });
    return nodes.get(id);
  };
  const panel = installEvaWorkspaceContext({getElementById: get}, async action => {
    actions.push(action);
    return true;
  });
  return {get, panel, actions};
}

test('exact project material preview includes provenance and waits for acknowledged review and explicit question', async () => {
  const {get, panel, actions} = fixture();
  panel.update(view, false);
  assert.equal(get('eva-workspace-context').hidden, false);
  const text = get('eva-workspace-body').textContent;
  for (const expected of ['project-a', 'task-a · revision 7', 'Build finished',
    'source-task · output-event · revision 12', 'source excerpt is truncated', '<script>untrusted source</script>']) {
    assert.ok(text.includes(expected), expected);
  }
  assert.deepEqual(actions, []);
  get('eva-workspace-question').value = 'Explain this material';
  get('eva-workspace-question').fire('input');
  await get('eva-workspace-send').fire('click');
  assert.deepEqual(actions, []);
  panel.update({...view, workspace_review: {...view.workspace_review, ready: true}}, false);
  assert.equal(get('eva-workspace-send').disabled, false);
  await get('eva-workspace-send').fire('click');
  assert.deepEqual(actions, [{
    operation: 'submit_workspace_context', scope_revision: 4, packet_id: 'packet-a', text: 'Explain this material',
  }]);
  assert.equal(get('eva-workspace-question').value, '');
});

test('scope or packet replacement clears the independent draft and never adopts previous approval', async () => {
  const {get, panel, actions} = fixture();
  const ready = {...view, workspace_review: {...view.workspace_review, ready: true}};
  panel.update(ready, false);
  get('eva-workspace-question').value = 'Previous question';
  panel.update(ready, false);
  assert.equal(get('eva-workspace-question').value, 'Previous question');
  panel.update({...ready, scope_revision: 5}, false);
  assert.equal(get('eva-workspace-question').value, '');
  get('eva-workspace-question').value = 'New question';
  panel.update({...ready, scope_revision: 5, workspace_review: {...ready.workspace_review, packet_id: 'packet-b'}}, false);
  assert.equal(get('eva-workspace-question').value, '');
  await get('eva-workspace-send').fire('click');
  assert.deepEqual(actions, []);
  await get('eva-workspace-cancel').fire('click');
  assert.deepEqual(actions, [{operation: 'cancel_workspace_context', scope_revision: 5, packet_id: 'packet-b'}]);
});

test('the native decimal projection preserves a revision beyond the JS number range', () => {
  const {get, panel} = fixture();
  panel.update({
    ...view,
    workspace_review: {
      ...view.workspace_review,
      packet: {...packet, revision: 9007199254740992},
      revision: '9007199254740993',
    },
  }, false);
  assert.ok(get('eva-workspace-body').textContent.includes('task-a · revision 9007199254740993'));
});

test('disconnect, busy work, and UTF-8 limits prevent submission', async () => {
  const {get, panel, actions} = fixture();
  const ready = {...view, workspace_review: {...view.workspace_review, ready: true}};
  panel.update(ready, true);
  get('eva-workspace-question').value = 'Explain';
  await get('eva-workspace-send').fire('click');
  assert.deepEqual(actions, []);
  panel.update(ready, false);
  get('eva-workspace-question').value = '中'.repeat(2731);
  await get('eva-workspace-send').fire('click');
  assert.deepEqual(actions, []);
  panel.update({...ready, connected: false}, false);
  assert.equal(get('eva-workspace-context').hidden, true);
  assert.equal(get('eva-workspace-question').value, '');
  assert.equal(get('eva-workspace-body').textContent, '');
});
