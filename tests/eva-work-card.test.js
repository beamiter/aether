import test from 'node:test';
import assert from 'node:assert/strict';
import {installEvaWorkCard} from '../web/eva-work-card.js';

const failed = {
  id: 'failed-turn',
  user: 'Original question\nSecond line',
  status: 'The provider timed out. You can try again.',
  reply: null,
  reply_parts: [],
  pending: false,
  editable_failure: true,
};
const ready = {
  ...failed,
  id: 'ready-turn',
  status: 'Reply ready',
  reply: 'A real reply',
  editable_failure: false,
};
const scope = {scope_revision: 4, conversation_id: 'dialog'};
const initialView = {
  ...scope,
  pane: 'active-pane',
  available: true,
  connected: true,
  lines: [failed, ready],
  proposals: [],
  goals: [],
  memory_sources: [],
  memory_entries: [],
};
const flush = () => new Promise(setImmediate);

function fixture({activateConversationPane, onAction} = {}) {
  const elements = new Map(), actions = [];
  let current = initialView, acceptEdit;
  const document = {createElement: element, addEventListener() {}};
  function element() {
    const handlers = new Map(), styles = new Map(), classes = new Set();
    return {
      children: [],
      classList: {
        add: name => classes.add(name),
        remove: (...names) => names.forEach(name => classes.delete(name)),
        toggle: (name, active) => active ? classes.add(name) : classes.delete(name),
      },
      style: {getPropertyValue: name => styles.get(name), setProperty: (name, value) => styles.set(name, value)},
      scrollHeight: 0, scrollTop: 0, clientHeight: 0,
      dataset: {}, value: '', textContent: '', options: [{}, {}, {}], selectedOptions: [],
      setAttribute() {}, contains() { return false; }, reset() {},
      getBoundingClientRect() { return {top: 0, bottom: 0, height: 20}; },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      querySelector: get,
      querySelectorAll() { return []; },
      focus() { document.activeElement = this; },
      addEventListener(name, handler) { handlers.set(name, handler); },
      fire(name) { return handlers.get(name)?.({preventDefault() {}}); },
    };
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  }
  document.getElementById = get;
  const card = installEvaWorkCard(document, {
    invoke: async (command, args) => {
      if (command === 'eva_task_attention_list') return {scope_revision: current.scope_revision, items: []};
      assert.equal(command, 'eva_work_card');
      actions.push(args.action);
      if (args.action.operation === 'edit_and_resend' && acceptEdit) await acceptEdit();
      const response = onAction?.(args.action);
      if (response) return response;
      return current;
    },
    getSelection: () => null,
    activateConversationPane,
    onAvailability() {},
    fallbackFocus() {},
  });
  return {
    card, actions, document,
    input: get('eva-message'),
    send: get('eva-send-form'),
    edit: (row = 0) => get('eva-replies').children[row].children.find(child => child.textContent === 'Edit and resend'),
    setView: view => { current = view; },
    holdEdit: () => {
      let release;
      const hold = new Promise(resolve => { release = resolve; });
      acceptEdit = () => hold;
      return release;
    },
  };
}

test('a visible failed message fills an empty draft and still requires manual Send', async () => {
  const {card, input, edit, send, actions, document} = fixture();
  await card.open();
  assert.equal(edit().hidden, false);
  assert.equal(edit(1).hidden, true);
  input.value = 'A separate draft';
  input.fire('input');
  assert.equal(edit().disabled, true);
  edit().fire('click');
  await flush();
  assert.equal(input.value, 'A separate draft');
  assert.deepEqual(actions.map(action => action.operation), ['snapshot']);

  input.value = '';
  input.fire('input');
  edit().fire('click');
  await flush();
  assert.equal(input.value, failed.user);
  assert.equal(document.activeElement, input);
  assert.deepEqual(actions.slice(1), [{operation: 'edit_and_resend', id: failed.id, scope}]);

  input.value += '\nEdited by the user';
  input.fire('input');
  send.fire('submit');
  await flush();
  assert.deepEqual(actions.at(-1), {
    operation: 'send',
    text: failed.user + '\nEdited by the user',
    share: null,
    role: 'work',
    edit_scope: scope,
  });
  assert.equal(input.value, '');
});

test('an edit acknowledgement cannot overwrite newly typed text', async () => {
  const {card, input, edit, holdEdit, actions} = fixture();
  await card.open();
  const release = holdEdit();
  edit().fire('click');
  await flush();
  assert.equal(actions.at(-1).operation, 'edit_and_resend');
  input.value = 'Typed while awaiting scope confirmation';
  input.fire('input');
  release();
  await flush();
  assert.equal(input.value, 'Typed while awaiting scope confirmation');
  assert.equal(actions.some(action => action.operation === 'send'), false);
});

test('scope changes reject a stale acknowledgement and retire a restored draft', async () => {
  const {card, input, edit, holdEdit, setView, send, actions} = fixture();
  await card.open();
  const release = holdEdit();
  edit().fire('click');
  await flush();
  const next = {...initialView, scope_revision: 5};
  setView(next);
  release();
  await flush();
  assert.equal(input.value, '');
  edit().fire('click');
  await flush();
  assert.equal(input.value, failed.user);
  // A project binding can change the scope revision even with the same pane and conversation id.
  setView({...next, scope_revision: 6});
  await card.act({operation: 'snapshot'});
  assert.equal(input.value, '');
  send.fire('submit');
  await flush();
  assert.equal(actions.some(action => action.operation === 'send'), false);
});

test('residence controls send bounded actions for a connected work card', async () => {
  const {card, actions, document, setView} = fixture();
  const status = 'Eva is waiting for its window to release it.';
  setView({...initialView, status});
  await card.open();
  const follow = document.getElementById('eva-presence-follow');
  const stay = document.getElementById('eva-presence-stay');
  assert.equal(follow.disabled, false);
  assert.equal(stay.disabled, false);

  follow.fire('click');
  await flush();
  stay.fire('click');
  await flush();
  assert.deepEqual(actions.slice(1), [
    {operation: 'presence', mode: 'follow_me'},
    {operation: 'presence', mode: 'stay_here'},
  ]);
  assert.equal(document.getElementById('eva-status').textContent, status);

  setView({...initialView, connected: false, lines: [], status: 'Eva disconnected.'});
  await card.act({operation: 'snapshot'});
  assert.equal(follow.disabled, true);
  assert.equal(stay.disabled, true);
});

test('previous owner location uses a scoped native action and displays only the returned result', async () => {
  const waiting = {
    status: 'Waiting for the previous Eva window…',
    locator_available: true,
    can_locate: true,
    location: null,
  };
  const base = {...initialView, lines: [], status: 'Ask Eva', pane: null, scope_revision: null};
  const pending = {...waiting, can_locate: false, location: 'Checking the previous window…'};
  const {card, actions, document, setView} = fixture({
    activateConversationPane: () => assert.fail('Owner diagnostics cannot navigate to a terminal'),
    onAction: action => action.operation === 'locate_previous_owner'
      ? {...base, owner_wait: pending}
      : null,
  });
  setView({...base, owner_wait: waiting});
  await card.open();
  const details = document.getElementById('eva-owner-details');
  const location = document.getElementById('eva-owner-location');
  const locate = document.getElementById('eva-locate-previous-owner');
  assert.equal(details.hidden, false);
  assert.equal(document.getElementById('eva-status').textContent, waiting.status);
  assert.equal(locate.disabled, false);
  assert.equal(location.hidden, true);
  assert.deepEqual(actions, [{operation: 'snapshot'}]);

  locate.fire('click');
  await flush();
  assert.equal(locate.disabled, true);
  assert.equal(location.textContent, pending.location);
  locate.fire('click');
  await flush();
  assert.deepEqual(actions.slice(1), [{operation: 'locate_previous_owner'}]);

  const confirmed = 'Previous Eva window is on workspace 2.';
  setView({...base, owner_wait: {...waiting, location: confirmed}});
  await card.act({operation: 'snapshot'});
  assert.equal(location.textContent, confirmed);

  const fallback = 'This desktop cannot locate the previous window. Check your other workspaces.';
  setView({...base, owner_wait: {...waiting, locator_available: false, can_locate: false, location: fallback}});
  await card.act({operation: 'snapshot'});
  assert.equal(location.textContent, fallback);
  assert.equal(locate.hidden, true);

  setView(base);
  await card.act({operation: 'snapshot'});
  assert.equal(details.hidden, true);
  assert.equal(location.textContent, '');
});

const projectChoice = {
  ...initialView,
  conversation_reset_available: true,
  project_conversation_choice: true,
};
const projectTarget = {session: 'original-native-pane', epoch: 2};
const projectPending = {
  ...projectChoice,
  project_conversation_choice: false,
  project_conversation_pending: true,
  project_conversation_status: 'Checking the original Eva conversation…',
};

test('continue navigates to the native target only on click and waits for confirmation', async () => {
  const navigated = [];
  const {card, actions, document, setView} = fixture({
    activateConversationPane: async target => { navigated.push(target); return true; },
    onAction: action => action.operation === 'continue_original_conversation'
      ? {...projectPending, project_conversation_target: projectTarget}
      : null,
  });
  // A target in a snapshot must never trigger a pane change.
  setView({...projectChoice, project_conversation_target: projectTarget});
  await card.open();
  assert.deepEqual(navigated, []);
  const choose = document.getElementById('eva-continue-original-conversation');
  const status = document.getElementById('eva-project-conversation-status');
  assert.equal(choose.disabled, false);
  setView(projectPending);
  choose.fire('click');
  await flush();
  assert.deepEqual(navigated, [projectTarget]);
  assert.deepEqual(actions.map(action => action.operation), [
    'snapshot', 'continue_original_conversation', 'snapshot',
  ]);
  assert.deepEqual(actions[1], {operation: 'continue_original_conversation', scope_revision: 4});
  assert.equal(status.textContent, projectPending.project_conversation_status);
  assert.equal(document.getElementById('eva-message').disabled, true);

  const confirmed = 'Original Eva conversation selected. Review the sources before sending.';
  setView({...initialView, scope_revision: 6, pane: projectTarget.session,
    conversation_id: 'original-dialog', project_conversation_status: confirmed});
  await card.act({operation: 'snapshot'});
  assert.equal(status.textContent, confirmed);
  assert.equal(document.getElementById('eva-message').disabled, false);
});

test('unavailable native navigation reports the clicked scope and does not send or transfer', async () => {
  const unavailable = 'The original Eva conversation is no longer available here.';
  const {card, actions, document, setView} = fixture({
    activateConversationPane: async () => false,
    onAction: action => {
      if (action.operation === 'continue_original_conversation') {
        return {...projectPending, project_conversation_target: projectTarget};
      }
      if (action.operation === 'original_conversation_unavailable') {
        return {...initialView, project_conversation_status: unavailable};
      }
      return null;
    },
  });
  setView(projectChoice);
  await card.open();
  document.getElementById('eva-continue-original-conversation').fire('click');
  await flush();
  assert.deepEqual(actions.slice(1), [
    {operation: 'continue_original_conversation', scope_revision: 4},
    {operation: 'original_conversation_unavailable', scope_revision: 4},
  ]);
  assert.equal(document.getElementById('eva-project-conversation-status').textContent, unavailable);
});

test('start current project is a separate exact-scope action without navigation', async () => {
  const {card, actions, document, setView} = fixture({
    activateConversationPane() { assert.fail('Starting a project conversation must stay in its pane'); },
  });
  setView(projectChoice);
  await card.open();
  document.getElementById('eva-start-project-conversation').fire('click');
  await flush();
  assert.deepEqual(actions.slice(1), [{operation: 'start_project_conversation', scope_revision: 4}]);
});
