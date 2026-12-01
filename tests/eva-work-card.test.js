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

function fixture() {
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
      return current;
    },
    getSelection: () => null,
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
