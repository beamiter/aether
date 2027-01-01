import test from 'node:test';
import assert from 'node:assert/strict';
import {evaPlayArea} from '../web/eva-play-area.js';
import {installEvaWorkCard} from '../web/eva-work-card.js';
import {configureTerminalFont} from '../web/frames.js';

test('mouse play area is clipped to the WebView and excludes offscreen or hidden panes', () => {
  const area = {left:300, top:80, right:1200, bottom:640};
  assert.deepEqual(evaPlayArea(area, 1200, 800), {x:0.25, y:0.1, width:0.75, height:0.7});
  assert.deepEqual(evaPlayArea({...area, right:1400}, 1200, 800), evaPlayArea(area, 1200, 800));
  assert.equal(evaPlayArea({...area, left:1300}, 1200, 800), null);
  assert.equal(evaPlayArea({...area, bottom:80}, 1200, 800), null);
  assert.equal(evaPlayArea(area, 0, 0), null);
});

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
const activePlans = {
  project_id: 'project-alpha', loaded: true, pending: false, status: '', saved_plan: null,
  rows: [{plan_id: 'plan-a', label: 'Build the fixture', state: 'ready'}],
  review: null,
};
const flush = () => new Promise(setImmediate);

test('local expressions remain available while Eva is disconnected and send only the chosen visual action', async () => {
  const {card, document, actions, expressions, setView} = fixture();
  setView({...initialView, connected: false});
  await card.open();
  for (const expression of ['happy', 'angry', 'quiet', 'sleepy', 'curious', 'affectionate', 'surprised', 'shy', 'paper_plane', 'rain_shelter']) {
    const button = document.getElementById(`eva-expression-${expression}`);
    assert.equal(button.disabled, false);
    await button.fire('click');
  }
  assert.deepEqual(expressions, ['happy', 'angry', 'quiet', 'sleepy', 'curious', 'affectionate', 'surprised', 'shy', 'paper_plane', 'rain_shelter']);
  assert.deepEqual(actions, [{operation: 'snapshot'}]);
  card.close();
  await document.getElementById('eva-expression-happy').fire('click');
  assert.equal(expressions.length, 10);
});

test('saved context opens Eva and requests review with only the task identity and saved revision', async () => {
  const {card, actions, setView} = fixture();
  setView({...initialView, workspace_context_supported: true});
  const identity = {task: 'jterm:task:fixture', incarnation: '11111111-1111-4111-8111-111111111111', generation: 4};
  await card.reviewWorkspaceContext(identity, '7');
  assert.equal(card.isOpen(), true);
  assert.deepEqual(actions, [
    {operation: 'snapshot'},
    {operation: 'review_workspace_context', scope_revision: 4, identity, revision: '7'},
  ]);
});

test('saved context review refuses a coordinator that has not negotiated material access', async () => {
  const {card, actions} = fixture();
  await assert.rejects(card.reviewWorkspaceContext({task: 'task'}, '7'), /cannot review project materials/);
  assert.deepEqual(actions, [{operation: 'snapshot'}]);
});

test('closing a material review queues cancellation of its original packet without repainting a reopened card', async () => {
  const packet = {
    project_id: 'project-a', conversation: 'task-a', revision: 7,
    goal: 'Original packet', completed: '', remaining: '', constraints: '', materials: [],
  };
  const {card, document, actions, setView} = fixture();
  setView({...initialView, workspace_context_supported: true,
    workspace_review: {packet_id: 'packet-old', ready: true, packet}});
  await card.open();
  card.close();
  setView({...initialView, scope_revision: 5, workspace_context_supported: true,
    workspace_review: {packet_id: 'packet-new', ready: true, packet: {...packet, goal: 'Current packet'}}});
  await card.open();
  await flush();
  assert.deepEqual(actions.filter(action => action.operation === 'cancel_workspace_context'), [
    {operation: 'cancel_workspace_context', scope_revision: 4, packet_id: 'packet-old'},
  ]);
  assert.equal(document.getElementById('eva-workspace-context').hidden, false);
  assert.ok(document.getElementById('eva-workspace-body').textContent.includes('Current packet'));
});

test('terminal gestures update only the selection control while Eva is open',async()=>{
  let selected=null,reads=0;
  const {card,document}=fixture({getSelection(){reads++;return selected;}});
  const terminal=document.getElementById('terminal-content');
  const review=document.getElementById('eva-review-selection');
  let writes=0,disabled=false;
  Object.defineProperty(document.getElementById('eva-send'),'disabled',{
    get:()=>disabled,set(value){disabled=value;writes++;},
  });
  terminal.fire('keyup');terminal.fire('pointerup');
  assert.equal(writes,0);assert.equal(reads,0);
  await card.open();
  assert.equal(review.disabled,true);
  const baseline=writes;
  selected={text:'example'};terminal.fire('pointerup');assert.equal(review.disabled,false);
  selected=null;terminal.fire('keyup');assert.equal(review.disabled,true);
  assert.equal(writes,baseline);
  card.close();const count=reads;
  terminal.fire('keyup');assert.equal(reads,count);
});

function fixture({activateConversationPane, onAction, getSelection=()=>null, defaultView} = {}) {
  const elements = new Map(), actions = [], expressions = [];
  let current = initialView, acceptEdit;
  const listeners = new Map();
  const document = {defaultView, createElement: element, addEventListener(name, handler) { listeners.set(name, handler); }};
  function element() {
    const handlers = new Map(), styles = new Map(), classes = new Set();
    return {
      children: [],
      classList: {
        contains: name => classes.has(name),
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
      fire(name, event = {preventDefault() {}}) { return handlers.get(name)?.(event); },
      closest() { return null; },
    };
  }
  function get(id) {
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  }
  document.getElementById = get;
  const card = installEvaWorkCard(document, {
    invoke: async (command, args) => {
      if (command === 'eva_expression') {
        expressions.push(args.expression);
        return;
      }
      if (command === 'eva_task_attention_list') return {scope_revision: current.scope_revision, items: []};
      assert.equal(command, 'eva_work_card');
      actions.push(args.action);
      if (args.action.operation === 'edit_and_resend' && acceptEdit) await acceptEdit();
      const response = onAction?.(args.action);
      if (response) return response;
      return current;
    },
    getSelection,
    activateConversationPane,
    onAvailability() {},
    fallbackFocus() {},
  });
  return {
    card, actions, expressions, document,
    emit(name) { listeners.get(name)?.(); },
    key(name, key, options = {}) {
      const target = document.activeElement;
      const event = {key, code: key, target, preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; }, ...options};
      listeners.get(name)(event);
      if (!event.stopped && target === get('eva-message')) {
        target.fire(name, event);
        get('eva-card').fire(name, event);
      }
      return event;
    },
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

test('Eva updates the dock on font zoom at a fixed window size and ignores zoom after closing', async t => {
  const {card, document, input, actions, emit} = fixture({defaultView: {
    addEventListener() {}, getComputedStyle: node => node.style,
  }});
  const get = document.getElementById, main = get('terminal-main'), terminal = get('terminal-content');
  const viewport = get('.viewport'), docked = () => main.classList.contains('eva-docked');
  main.style.setProperty('--eva-dock-width', '340px');
  main.style.setProperty('--eva-dock-gap', '10px');
  viewport.offsetWidth = viewport.clientWidth = 898;
  viewport.getBoundingClientRect = () => ({width:docked() ? 548 : 898, height:500});
  function zoom(size) {
    configureTerminalFont(document, {font_family:'monospace', font_size:size});
    emit('aether-terminal-font');
  }
  t.after(() => zoom(18));
  zoom(8);
  await card.open();
  assert.equal(docked(), true);
  input.value = 'keep this draft';
  zoom(10); // 548 pixels now fit only 78 columns.
  assert.equal(docked(), false);
  assert.equal(terminal.inert, true);
  zoom(8);
  assert.equal(docked(), true);
  assert.equal(terminal.inert, false);
  assert.equal(document.activeElement, input);
  assert.equal(input.value, 'keep this draft');
  assert.deepEqual(actions, [{operation:'snapshot'}]);
  card.close();
  terminal.focus();
  zoom(9);
  assert.equal(docked(), false);
  assert.equal(terminal.inert, false);
  assert.equal(document.activeElement, terminal);
});

test('a docked card gives up the terminal column during window resize, before the observer runs', async () => {
  const handlers = new Map();
  const defaultView = {
    addEventListener(name, handler) { handlers.set(name, handler); },
    getComputedStyle: node => node.style,
  };
  const {card, document, input, actions} = fixture({defaultView});
  const get = document.getElementById, main = get('terminal-main'), terminal = get('terminal-content');
  const viewport = get('.viewport');
  main.style.setProperty('--eva-dock-width', '340px');
  main.style.setProperty('--eva-dock-gap', '10px');
  let width = 1800;
  viewport.offsetWidth = viewport.clientWidth = width;
  viewport.getBoundingClientRect = () => ({width, height: 500});
  await card.open();
  assert.equal(main.classList.contains('eva-docked'), true);
  input.value = 'draft stays here';
  width = 240;
  handlers.get('resize')?.();
  assert.equal(main.classList.contains('eva-docked'), false);
  assert.equal(terminal.inert, true);
  assert.equal(document.activeElement, input);
  assert.equal(input.value, 'draft stays here');
  assert.deepEqual(actions, [{operation: 'snapshot'}]);
  card.close();
  handlers.get('resize')?.();
  assert.equal(terminal.inert, false);
});

test('opening Eva takes keyboard focus before a delayed snapshot and leaves a later focus choice alone', async () => {
  let release;
  const snapshot = new Promise(resolve => { release = resolve; });
  const {card, document, input} = fixture({onAction: () => snapshot});
  const terminal = document.getElementById('ime-input');
  terminal.focus();
  const opening = card.open();
  assert.equal(document.activeElement, input);
  input.value = 'typed during startup';
  input.fire('input');
  terminal.focus();
  release(initialView);
  await opening;
  assert.equal(document.activeElement, terminal);
  assert.equal(input.value, 'typed during startup');
});

test('opening on a new pane restores the right draft before focus, including panes without a conversation', async () => {
  const {card, setView, input} = fixture();
  await card.open();
  input.value = 'first';
  card.close();
  setView({...initialView, pane: 'other', conversation_id: null});
  await card.act({operation: 'snapshot'});
  const opening = card.open();
  assert.equal(input.value, '');
  input.value = 'other';
  await opening;
  setView({...initialView, pane: 'other', conversation_id: 'new'});
  await card.act({operation: 'snapshot'});
  assert.equal(input.value, 'other');
  setView(initialView);
  await card.act({operation: 'snapshot'});
  assert.equal(input.value, 'first');
});

test('holding Escape to close Eva cannot send repeats to the restored terminal', async () => {
  const {card, document, key} = fixture();
  const terminal = document.getElementById('ime-input');
  terminal.isConnected = true;
  terminal.focus();
  await card.open();
  assert.ok(key('keydown', 'Escape').defaultPrevented);
  assert.equal(document.activeElement, terminal);
  assert.ok(key('keydown', 'Escape', {repeat:true}).stopped);
  key('keyup', 'Escape');
  assert.ok(!key('keydown', 'Escape').stopped);
});

test('Eva keeps held IME commits, consumed Enter and submit repeats out of messages', async () => {
  const {card, actions, input, key} = fixture();
  await card.open();
  input.value = '待发送';
  input.fire('input');
  input.fire('compositionstart');
  assert.ok(!key('keydown', 'Process', {code:'Enter', shiftKey:true}).defaultPrevented);
  input.fire('compositionend');
  key('keyup', 'Shift', {code:'ShiftLeft'});
  assert.ok(key('keydown', 'Enter').stopped);
  key('keyup', 'Enter');
  assert.ok(!key('keydown', 'Enter', {shiftKey:true}).defaultPrevented, 'keep the newline native');
  key('keyup', 'Shift', {code:'ShiftLeft'});
  assert.ok(key('keydown', 'Enter').stopped);
  key('keyup', 'Enter');
  key('keydown', 'Enter', {defaultPrevented:true});
  key('keyup', 'Enter');
  await flush();
  assert.equal(actions.filter(action => action.operation === 'send').length, 0);
  assert.ok(key('keydown', 'Enter').defaultPrevented);
  assert.ok(key('keydown', 'Enter', {repeat:true}).stopped);
  key('keyup', 'Enter');
  await flush();
  assert.deepEqual(actions.filter(action => action.operation === 'send').map(action => action.text), ['待发送']);
});

test('a message queued while reopening can only be dispatched to the same conversation and scope', async () => {
  for (const changed of [null, {pane:'other'}, {conversation_id:'new'}, {scope_revision:5}]) {
    let pending, release;
    const {card, key, input, actions} = fixture({onAction: action => action.operation === 'snapshot' && pending});
    await card.open();
    input.value = 'first pane draft';
    input.fire('input');
    card.close();
    pending = new Promise(resolve => { release = resolve; });
    const opening = card.open();
    for (let i = 0; i < 3; i++) {
      key('keydown', 'Enter');
      key('keyup', 'Enter');
    }
    input.value = 'edited while waiting';
    input.fire('input');
    release({...initialView, ...changed});
    await opening;
    await flush();
    assert.equal(actions.filter(action => action.operation === 'send').length, changed ? 0 : 1);
    if (changed?.pane || changed?.conversation_id) assert.equal(input.value, '');
    pending = null;
    await card.act({operation:'snapshot'});
    assert.equal(input.value, 'edited while waiting', 'the original conversation retains the newer draft');
  }
});

test('a Send receipt switching panes or conversations leaves an identical draft there untouched', async () => {
  for (const source of [{pane: 'other'}, {conversation_id: 'other'}, {conversation_id: null}]) {
    for (const edited of [false, true]) {
      const pending = Promise.withResolvers();
      const {card, input, send, setView} = fixture({onAction: action => action.operation === 'send' && pending.promise});
      await card.open();
      input.value = 'same question';
      input.fire('input');
      setView({...initialView, ...source});
      await card.act({operation: 'snapshot'});
      assert.equal(input.value, '');
      input.value = 'same question';
      input.fire('input');
      send.fire('submit');
      await flush();
      if (edited) {
        input.value = 'my next question';
        input.fire('input');
      }
      pending.resolve(initialView);
      await flush();
      assert.equal(input.value, 'same question');
      await card.act({operation: 'snapshot'});
      assert.equal(input.value, edited ? 'my next question' : '');
    }
  }
});

test('assigning a conversation on first Send moves only unsent edits off the temporary draft', async () => {
  for (const edited of [false, true]) {
    const pending = Promise.withResolvers();
    const {card, input, send, setView} = fixture({onAction: action => action.operation === 'send' && pending.promise});
    setView({...initialView, conversation_id: null});
    await card.open();
    input.value = 'first question';
    input.fire('input');
    send.fire('submit');
    await flush();
    if (edited) {
      input.value = 'new draft';
      input.fire('input');
    }
    pending.resolve(initialView);
    await flush();
    assert.equal(input.value, edited ? 'new draft' : '');
    await card.act({operation: 'snapshot'});
    assert.equal(input.value, '', 'a new conversation must not resurrect the old temporary draft');
    setView(initialView);
    await card.act({operation: 'snapshot'});
    assert.equal(input.value, edited ? 'new draft' : '');
  }
});

test('a failed Send keeps edits and focus, and a late failure cannot report into a reopened pane', async () => {
  for (const reopen of [false, true]) {
    let reject;
    const pending = new Promise((resolve, fail) => { reject = fail; });
    const {card, document, input, send, setView} = fixture({onAction: action => action.operation === 'send' && pending});
    const button = document.getElementById('eva-send');
    await card.open();
    input.value = 'question';
    input.fire('input');
    button.focus();
    send.fire('submit');
    assert.equal(document.activeElement, input);
    assert.equal(button.disabled, true);
    await flush();
    input.value = 'keep these edits';
    input.fire('input');
    if (reopen) {
      card.close();
      setView({...initialView, pane:'other', status:'Another pane'});
      await card.open();
    }
    reject(Error('Send failed'));
    await flush();
    assert.equal(document.getElementById('eva-status').textContent, reopen ? 'Another pane' : 'Send failed');
    if (reopen) {
      assert.equal(input.value, '');
      setView(initialView);
      await card.act({operation:'snapshot'});
    }
    assert.equal(input.value, 'keep these edits');
    assert.equal(document.activeElement, input);
    assert.equal(button.disabled, false);
  }
});

test('compacted context shows its exact source IDs and clears with the next source receipt', async () => {
  const {card, document, setView} = fixture();
  const get = id => document.getElementById(id);
  setView({...initialView, history_sources: 1,
    history_turns: [{turn_id: 'recent', user: 'Current constraint', assistant: 'Recent answer'}],
    history_compacted_turn_ids: ['older-1', 'older-2']});
  await card.open();
  assert.match(get('eva-sources').textContent, /2 earlier exchanges compacted/);
  assert.equal(get('eva-history-sources').hidden, false);
  assert.deepEqual(get('eva-compacted-source-items').children.map(row => row.children[1].textContent),
    ['older-1', 'older-2']);
  assert.equal(get('eva-history-source-items').children.length, 1);
  card.close();
  setView({...initialView, history_sources: 0, history_turns: [], history_compacted_turn_ids: []});
  await card.open();
  assert.equal(get('eva-history-sources').hidden, true);
  assert.equal(get('eva-history-source-items').children.length, 0);
  assert.equal(get('eva-compacted-source-items').children.length, 0);
  assert.doesNotMatch(get('eva-sources').textContent, /compacted/);
});

test('the plan author sends task dependencies with the current scope and leaves execution to the daemon', async () => {
  const {card, document, actions, setView} = fixture();
  const get = id => document.getElementById(id);
  setView({...initialView, plans: activePlans});
  await card.open();
  assert.equal(get('eva-plans').hidden, false);
  get('eva-plan-add').fire('click');
  const [build, verify] = get('eva-plan-draft').children;
  const inputFor = (row, name) => row.children.map(node => node.children[0]).find(node => node?.name === name);
  inputFor(build, 'plan-task-id').value = 'build';
  inputFor(build, 'plan-task-goal').value = 'Build the fixture';
  inputFor(verify, 'plan-task-id').value = 'verify';
  inputFor(verify, 'plan-task-goal').value = 'Verify the fixture';
  inputFor(verify, 'plan-task-role').value = 'testing';
  inputFor(verify, 'plan-task-dependencies').value = 'build';
  get('eva-plan-form').fire('submit');
  await flush();
  assert.deepEqual(actions.slice(1), [{operation: 'plans', scope_revision: 4, action: {kind: 'create', tasks: [
    {id: 'build', role: 'coding', description: 'Build the fixture', dependencies: []},
    {id: 'verify', role: 'testing', description: 'Verify the fixture', dependencies: ['build']},
  ]}}]);
});

test('retirement requires a visible exact review and fresh consent after a scope change', async () => {
  const {card, document, actions, setView} = fixture();
  const get = id => document.getElementById(id);
  const review = {
    plan_id: 'plan-a', retirement_digest: 'c'.repeat(64),
    graph: {tasks: [{id: 'build', description: 'Build the fixture', role: 'coding', dependencies: []}]},
    nodes: [{node_id: 'build', state: 'ready'}],
  };
  setView({...initialView, plans: {...activePlans, review}});
  await card.open();
  const list = get('eva-plans-list');
  const retire = get('eva-plan-retire');
  const confirm = get('eva-plan-retire-consent');
  list.value = 'plan-a';
  list.fire('change');
  retire.fire('click');
  assert.equal(actions.length, 1);
  confirm.checked = true;
  confirm.fire('change');
  assert.equal(retire.disabled, false);

  setView({...initialView, scope_revision: 5, plans: {...activePlans, review: null}});
  await card.act({operation: 'snapshot'});
  assert.equal(confirm.checked, false);
  retire.fire('click');
  assert.ok(actions.every(action => action.operation === 'snapshot'));

  setView({...initialView, scope_revision: 5, plans: {...activePlans, review}});
  await card.act({operation: 'snapshot'});
  confirm.checked = true;
  confirm.fire('change');
  retire.fire('click');
  await flush();
  assert.deepEqual(actions.at(-1), {
    operation: 'plans', scope_revision: 5,
    action: {kind: 'retire', plan_id: 'plan-a', digest: review.retirement_digest},
  });
  assert.equal(confirm.checked, false);
});

test('plan binding and approval require separate actions and an acknowledged selection', async () => {
  const {card, document, actions, setView} = fixture();
  const get = id => document.getElementById(id);
  const review = {
    plan_id: 'plan-a', retirement_digest: 'c'.repeat(64),
    graph: {tasks: [{id: 'build', description: 'Build the fixture', role: 'coding', dependencies: []}]},
    nodes: [{node_id: 'build', state: 'ready'}],
  };
  const proposal = {proposal_id: 'proposal-a', title: 'Build fixture', text: 'Build the selected fixture.', digest: 'e'.repeat(64)};
  const state = {...initialView, proposals: [{id: proposal.proposal_id, text: proposal.text}],
    plans: {...activePlans, review, proposals: [proposal]}};
  setView(state);
  await card.open();
  get('eva-plans-list').value = 'plan-a';
  get('eva-plans-list').fire('change');
  get('eva-plan-node').value = 'build';
  get('eva-plan-node').fire('change');
  get('eva-plan-proposal').value = proposal.proposal_id;
  get('eva-plan-proposal').fire('change');
  assert.equal(get('eva-plan-proposal-preview').textContent, proposal.text);
  assert.equal(get('eva-plan-approve').disabled, true);
  get('eva-plan-approve').fire('click');
  assert.equal(actions.length, 1);

  get('eva-plan-bind').fire('click');
  await flush();
  assert.deepEqual(actions.at(-1), {operation: 'plans', scope_revision: 4, action: {
    kind: 'bind', plan_id: 'plan-a', node_id: 'build', proposal_id: proposal.proposal_id, proposal_digest: proposal.digest,
  }});
  assert.equal(get('eva-plan-approve').disabled, true);

  const binding = {plan_id: 'plan-a', node_id: 'build', selection_id: 'selection-a', text: proposal.text};
  setView({...state, plans: {...state.plans, binding}, proposals: [{...state.proposals[0], bound_to_plan: true}]});
  await card.act({operation: 'snapshot'});
  assert.equal(get('eva-plan-bound').hidden, false);
  assert.equal(get('eva-plan-bound-text').textContent, proposal.text);
  assert.equal(get('eva-attention-items').children[0].children.some(item => item.textContent === 'Apply suggestion'), false);
  get('eva-plan-approve').fire('click');
  await flush();
  assert.deepEqual(actions.at(-1), {operation: 'plans', scope_revision: 4,
    action: {kind: 'approve', selection_id: binding.selection_id}});
});

test('plan transfer exports a reviewed plan and claims a code only on explicit actions', async () => {
  const {card, document, actions, setView} = fixture();
  const get = id => document.getElementById(id);
  const review = {plan_id: 'plan-a', retirement_digest: null, graph: {tasks: []}, nodes: []};
  const address = '{"host_id":"forge","pane_id":"receiver","project_id":"project-alpha","revision":8}';
  setView({...initialView, plans: {...activePlans, review, receiver_address: 'current-address'}});
  await card.open();
  assert.equal(get('eva-plan-transfer-address').value, 'current-address');
  const list = get('eva-plans-list');
  list.value = 'plan-a';
  list.fire('change');
  get('eva-plan-transfer-export').fire('click');
  get('eva-plan-transfer-claim').fire('click');
  assert.equal(actions.length, 1);
  get('eva-plan-transfer-destination').value = address;
  get('eva-plan-transfer-destination').fire('input');
  get('eva-plan-transfer-export').fire('click');
  await flush();
  assert.deepEqual(actions.at(-1), {operation: 'plans', scope_revision: 4,
    action: {kind: 'export', plan_id: 'plan-a', receiver_address: address}});
  get('eva-plan-transfer-code').value = 'a'.repeat(32);
  get('eva-plan-transfer-code').fire('input');
  get('eva-plan-transfer-claim').fire('click');
  await flush();
  assert.deepEqual(actions.at(-1), {operation: 'plans', scope_revision: 4,
    action: {kind: 'claim', code: 'a'.repeat(32)}});
});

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

test('a watch arriving above the memory form keeps the visible edit or pressed button in place', async () => {
  for (const mode of ['editing', 'pressed', 'scrolled away', 'other focus', 'native anchor']) {
    const {card, document, setView} = fixture();
    await card.open();
    const get = document.getElementById, root = get('eva-card'), list = get('eva-attention-items');
    const form = get('eva-memory-edit'), field = get('eva-memory-value'), button = document.createElement('button');
    get('eva-attention').open = true;
    form.querySelector = selector => selector === 'button:active' && mode === 'pressed' ? button : null;
    form.contains = node => node === field || node === button;
    root.scrollTop = mode === 'scrolled away' ? 0 : 400;
    root.getBoundingClientRect = () => ({top:50, bottom:500});
    let reads = 0;
    field.getBoundingClientRect = button.getBoundingClientRect = () => {
      reads++;
      const top = 700 + list.children.length * 120 - root.scrollTop;
      return {top, bottom:top + 40};
    };
    if (mode === 'native anchor') list.replaceChildren = (...items) => {
      root.scrollTop += (items.length - list.children.length) * 120;
      list.children = items;
    };
    const focus = mode === 'pressed' || mode === 'other focus' ? get('eva-memory-confidence') : field;
    focus.focus();
    field.value = 'Review this note';
    field.selectionStart = 3;
    field.selectionEnd = 11;
    setView({...initialView, goals:[{id:'watch', text:'Watching this task'}]});
    await card.act({operation:'snapshot'});
    assert.equal(root.scrollTop, mode === 'scrolled away' ? 0 : mode === 'other focus' ? 400 : 520, mode);
    assert.equal(document.activeElement, focus);
    assert.deepEqual([field.value,field.selectionStart,field.selectionEnd], ['Review this note',3,11]);
    const previous = reads;
    await card.act({operation:'snapshot'});
    assert.equal(reads, previous, 'unchanged attention lists need no new measurements');
    setView(initialView);
    await card.act({operation:'snapshot'});
    assert.equal(root.scrollTop, mode === 'scrolled away' ? 0 : 400, mode);
    card.close();
  }
});

test('confidence changes retain their scope and require a separate exact approval', async () => {
  const {card, document, actions, setView} = fixture();
  const get = id => document.getElementById(id);
  setView({...initialView, memory_entries: [{
    id: 12, key: 'build', value: 'cargo test', details: ['Source · verified'],
  }]});
  await card.open();
  get('eva-memory-confidence').value = '750';
  get('eva-memory-half-life').value = '30';
  const assess = get('eva-memory-items').children[0].children.find(child => child.textContent === 'Review confidence');
  assess.fire('click');
  await flush();
  assert.deepEqual(actions.slice(1), [{
    operation: 'assess_memory', scope_revision: 4, id: 12, assessment: '750', half_life_days: '30',
  }]);
  assert.equal(actions.some(action => action.operation === 'review_memory'), false);
});

test('an old memory control retains the context revision it displayed', async () => {
  const {card, document, actions, setView} = fixture();
  const get = id => document.getElementById(id);
  const row = {id: 12, key: 'build', value: 'cargo test', details: []};
  setView({...initialView, memory_entries: [row]});
  await card.open();
  const oldAssess = get('eva-memory-items').children[0].children.find(child => child.textContent === 'Review confidence');
  setView({...initialView, scope_revision: 5, memory_entries: []});
  await card.act({operation: 'snapshot'});
  oldAssess.fire('click');
  await flush();
  assert.equal(actions.at(-1).operation, 'assess_memory');
  assert.equal(actions.at(-1).scope_revision, 4);
});

test('report provenance opens explicitly from the exact saved memory revision', async () => {
  const memory = {id: 12, key: 'Build workflow', value: 'Run checks', details: ['Source · verified']};
  const reportMemory = {...memory, report_source_revision: '7'};
  const report = '<b>verified archived report</b>';
  const {card, document, actions, setView} = fixture({onAction: action =>
    action.operation === 'open_memory_report_source'
      ? {...initialView, memory_entries: [{...reportMemory, report_source: {status: '', text: report}}]}
      : null});
  const children = () => document.getElementById('eva-memory-items').children[0].children;
  const sourceButton = () => children().find(child => child.textContent === 'Open report source');
  setView({...initialView, memory_entries: [memory]});
  await card.open();
  assert.equal(sourceButton(), undefined);
  setView({...initialView, memory_entries: [reportMemory]});
  await card.act({operation: 'snapshot'});
  const stale = sourceButton();
  assert.ok(stale);
  assert.equal(actions.some(action => action.operation === 'open_memory_report_source'), false);
  stale.fire('click');
  await flush();
  assert.deepEqual(actions.at(-1), {
    operation: 'open_memory_report_source', scope_revision: 4, id: 12, entry_revision: '7',
  });
  assert.ok(children().some(child => child.textContent === report));
  setView({...initialView, scope_revision: 5, memory_entries: [{...reportMemory, report_source_revision: '8'}]});
  await card.act({operation: 'snapshot'});
  const before = actions.length;
  stale.fire('click');
  await flush();
  assert.equal(actions.length, before);
  assert.equal(children().some(child => child.textContent === report), false);
});


test('failed output review uses the scoped retained packet and still requires explicit workspace Send', async () => {
  const packet = {project_id: 'mission:a', conversation: 'task-a', revision: 1,
    goal: 'Inspect failed command', completed: '', remaining: '', constraints: '',
    materials: [{id: 'output-a', kind: 'Log', label: 'Failed output', text: '<script>failed</script>', truncated: true,
      source: {conversation: 'task-a', event_id: 'output-a', revision: '1'}}]};
  const base = {...initialView, failed_output_available: true, workspace_context_supported: true};
  const reviewed = {...base, workspace_review: {packet_id: 'packet-failure', ready: true, packet}};
  const {card, document, actions, setView, input} = fixture({onAction: action => action.operation === 'review_failed_output' ? reviewed : null});
  setView(base); await card.open();
  const get = id => document.getElementById(id);
  assert.equal(get('eva-review-failed-command').hidden, false);
  get('eva-review-failed-command').fire('click'); await flush();
  assert.deepEqual(actions.at(-1), {operation: 'review_failed_output', scope_revision: 4});
  assert.match(get('eva-workspace-body').textContent, /<script>failed<\/script>/);
  assert.equal(get('eva-workspace-question').value, 'Explain why this command failed.');
  assert.equal(document.activeElement, get('eva-workspace-question'));
  assert.equal(input.value, '');
  assert.equal(actions.some(action => ['send', 'submit_workspace_context'].includes(action.operation)), false);
  get('eva-workspace-send').fire('click'); await flush();
  assert.deepEqual(actions.at(-1), {operation: 'submit_workspace_context', scope_revision: 4,
    packet_id: 'packet-failure', text: 'Explain why this command failed.'});
});

test('stale failed-output receipt cannot populate a new scope and legacy consent stays explicit', async () => {
  const {card, document, actions, setView, input} = fixture({onAction: action => action.operation === 'review_failed_output'
    ? {...initialView, scope_revision: 5, workspace_context_supported: true,
      workspace_review: {packet_id: 'other', ready: true, packet: {project_id: 'other', conversation: 'other', revision: 1,
        goal: '', completed: '', remaining: '', constraints: '', materials: []}}} : null});
  setView({...initialView, failed_output_available: true, workspace_context_supported: true}); await card.open();
  const get = id => document.getElementById(id);
  get('eva-review-failed-command').fire('click'); await flush();
  assert.equal(get('eva-workspace-question').value, '');
  setView({...initialView, failed_command_available: true}); await card.act({operation: 'snapshot'});
  get('eva-review-failed-command').fire('click'); await flush();
  assert.deepEqual(actions.at(-1), {operation: 'review_failed_command'});
  assert.equal(input.value, 'Explain why this command failed.');
  assert.equal(actions.some(action => ['send', 'submit_workspace_context'].includes(action.operation)), false);
});

const failureReviewScope = {...initialView, workspace_context_supported: true, project_scope: true, task_scope: true};
const selectedFailureTarget = {kind: 'command_block', owner: {session: 'a'.repeat(32), epoch: 3, generation: 2},
  selection: {sequence: '4', revision: 'b'.repeat(64)}};
function failureReviewReceipt(base = failureReviewScope) {
  return {...base, workspace_review: {packet_id: 'exact-old-failure', ready: true, packet: {
    project_id: 'mission:a', conversation: 'task-a', revision: 1, goal: 'Inspect selected failed command',
    completed: '', remaining: '', constraints: '', materials: [{id: 'old-output', kind: 'Log', label: 'Earlier failure',
      text: '<literal old failure>', truncated: false, source: {conversation: 'task-a', event_id: 'old-output', revision: '1'}}],
  }}};
}

test('an execution ID prepares only its scoped reviewed packet without latest failure or automatic send', async () => {
  const {card, document, actions, setView} = fixture({onAction: action =>
    action.operation === 'review_failed_output' ? failureReviewReceipt() : null});
  setView(failureReviewScope); await card.open();
  const id = document.getElementById('eva-failed-execution-id');
  const button = document.getElementById('eva-review-failed-execution');
  assert.equal(document.getElementById('eva-failed-execution-controls').hidden, false);
  for (const invalid of ['', 'jsh:wrong', '../other', 'x'.repeat(193), 'jsh-a\n']) {
    id.value = invalid; id.fire('input'); assert.equal(button.disabled, true);
    button.fire('click'); await flush();
  }
  assert.deepEqual(actions, [{operation: 'snapshot'}]);
  id.value = 'jsh-abc-1-2-3'; id.fire('input'); assert.equal(button.disabled, false);
  button.fire('click'); await flush();
  assert.deepEqual(actions.at(-1), {operation: 'review_failed_output', scope_revision: 4,
    target: {kind: 'execution', id: 'jsh-abc-1-2-3'}});
  assert.equal(document.getElementById('eva-workspace-question').value, 'Explain why this command failed.');
  assert.equal(document.activeElement, document.getElementById('eva-workspace-question'));
  assert.match(document.getElementById('eva-workspace-body').textContent, /<literal old failure>/);
  assert.equal(actions.some(action => action.operation === 'send' || action.operation === 'send_workspace_context'), false);
});

test('explicit failure target gates project task capability and clears entry on scope loss', async () => {
  const {card, document, actions, setView} = fixture();
  setView(failureReviewScope); await card.open();
  for (const change of [{project_scope: false}, {task_scope: false}, {workspace_context_supported: false}, {connected: false}]) {
    setView({...failureReviewScope, ...change}); await card.act({operation: 'snapshot'});
    assert.equal(card.canReviewFailedTarget(), false);
    assert.equal(await card.reviewFailedTarget(selectedFailureTarget), false);
  }
  setView(failureReviewScope); await card.act({operation: 'snapshot'});
  document.getElementById('eva-failed-execution-id').value = 'jsh-old';
  setView({...failureReviewScope, scope_revision: 5}); await card.act({operation: 'snapshot'});
  assert.equal(document.getElementById('eva-failed-execution-id').value, '');
  assert.equal(actions.some(action => action.operation === 'review_failed_output'), false);
});

test('a durable failure reference can be reviewed from another pane in the Mission', async () => {
  const scope = {...failureReviewScope, pane: 'replacement-pane', task_scope: false};
  const {card, document, actions, setView} = fixture({onAction: action =>
    action.operation === 'review_failed_output' ? failureReviewReceipt(scope) : null});
  setView(scope); await card.open();
  const input = document.getElementById('eva-failed-execution-id');
  const button = document.getElementById('eva-review-failed-execution');
  assert.equal(input.disabled, false);
  for (const value of ['jsh-a', 'jsh-exec-v1/tab/jsh-a/01/20', 'jsh-exec-v1/tab/jsh-a/1/']) {
    input.value = value; input.fire('input');
    assert.equal(button.disabled, true);
  }
  const reference = 'jsh-exec-v1/tab/jsh-a/1/20';
  input.value = reference; input.fire('input');
  assert.equal(button.disabled, false);
  button.fire('click'); await flush();
  assert.deepEqual(actions.at(-1), {operation: 'review_failed_output', scope_revision: 4,
    target: {kind: 'archived', reference}});
  assert.match(document.getElementById('eva-workspace-body').textContent, /<literal old failure>/);
  assert.equal(actions.some(action => action.operation === 'submit_workspace_context'), false);
});

test('selected-card review preserves exact owner selection and requires separate Workspace Send', async () => {
  const {card, document, actions, setView} = fixture({onAction: action =>
    action.operation === 'review_failed_output' ? failureReviewReceipt() : null});
  setView(failureReviewScope);
  await card.act({operation: 'snapshot'}); // Background availability before opening the card.
  assert.equal(await card.reviewFailedTarget(selectedFailureTarget), true);
  assert.deepEqual(actions, [{operation: 'snapshot'}, {operation: 'snapshot'}, {operation: 'review_failed_output', scope_revision: 4,
    target: selectedFailureTarget}]);
  assert.equal(document.activeElement, document.getElementById('eva-workspace-question'));
});

test('retired card or changed pane revision cannot repaint an asynchronous failure receipt', async () => {
  for (const changedScope of [false, true]) {
    let resolve, current = true;
    const pending = new Promise(done => { resolve = done; });
    const {card, document, actions, setView} = fixture({onAction: action =>
      action.operation === 'review_failed_output' ? pending : null});
    setView(failureReviewScope); await card.open();
    const review = card.reviewFailedTarget(selectedFailureTarget, () => current);
    await flush();
    assert.equal(actions.at(-1).operation, 'review_failed_output');
    if (!changedScope) current = false;
    resolve(failureReviewReceipt(changedScope ? {...failureReviewScope, scope_revision: 5, pane: 'other-pane'} : failureReviewScope));
    assert.equal(await review, false);
    assert.equal(document.getElementById('eva-workspace-body').textContent, '');
    assert.notEqual(document.activeElement, document.getElementById('eva-workspace-question'));
  }
});

test('a retained failure retired while another native read is pending is never dispatched', async () => {
  let held = false, resolve, current = true;
  const pending = new Promise(done => { resolve = done; });
  const {card, actions, setView} = fixture({onAction: action =>
    held && action.operation === 'snapshot' ? pending : null});
  setView(failureReviewScope); await card.open();
  held = true;
  const snapshot = card.act({operation: 'snapshot'}); await flush();
  const review = card.reviewFailedTarget(selectedFailureTarget, () => current); await flush();
  current = false; resolve(failureReviewScope);
  await snapshot;
  assert.equal(await review, false);
  assert.equal(actions.some(action => action.operation === 'review_failed_output'), false);
});

const sharedLook = {skin: 'cat', motion: 'calm', quiet: false, night: false};
test('appearance is an explicit shared action, preserves typing and waits for the coordinator', async () => {
  const {card, document, input, actions, setView} = fixture();
  const get = document.getElementById;
  setView({...initialView, appearance: sharedLook});
  await card.open();
  assert.equal(get('eva-appearance').hidden, false);
  assert.equal(get('eva-skin').value, 'cat');
  assert.equal(get('eva-motion').value, 'calm');
  assert.equal(get('eva-look-apply').disabled, true);
  input.value = 'unfinished question';
  get('eva-skin').value = 'fox';
  get('eva-skin').fire('change');
  get('eva-motion').value = 'static';
  get('eva-motion').fire('change');
  assert.equal(get('eva-look-apply').disabled, false);
  assert.deepEqual(actions, [{operation: 'snapshot'}]);
  await card.act({operation: 'snapshot'});
  assert.equal(get('eva-skin').value, 'fox');
  await get('eva-look-apply').fire('click');
  assert.deepEqual(actions.at(-1), {operation: 'appearance', expected: sharedLook, skin: 'fox', motion: 'static'});
  assert.match(get('eva-look-current').textContent, /Cat · Calm/);
  assert.match(get('eva-look-status').textContent, /Waiting/);
  assert.equal(get('eva-look-apply').disabled, true);
  await get('eva-look-apply').fire('click');
  assert.equal(actions.filter(action => action.operation === 'appearance').length, 1);
  setView({...initialView, appearance: {...sharedLook, skin: 'fox', motion: 'static'}});
  await card.act({operation: 'snapshot'});
  assert.equal(get('eva-look-current').textContent, 'Fox · Static');
  assert.equal(get('eva-look-apply').disabled, true);
  assert.equal(input.value, 'unfinished question');
  assert.equal(actions.some(a => a.operation === 'send'), false);
});

test('appearance handles night mode, remote updates, reset, disconnection and reopening', async () => {
  const {card, document, actions, setView} = fixture();
  const get = document.getElementById;
  setView({...initialView, appearance: {...sharedLook, night: true, skin: 'night'}});
  await card.open();
  assert.match(get('eva-look-status').textContent, /exits night/);
  get('eva-skin').value = 'stardust';
  get('eva-skin').fire('change');
  get('eva-look-reset').fire('click');
  assert.equal(get('eva-skin').value, 'night');
  get('eva-skin').value = 'robot';
  get('eva-skin').fire('change');
  setView({...initialView, appearance: {...sharedLook, skin: 'cursor', quiet: true}});
  await card.act({operation: 'snapshot'});
  assert.equal(get('eva-skin').value, 'cursor');
  assert.match(get('eva-look-status').textContent, /Quiet/);
  await get('eva-look-apply').fire('click');
  get('eva-motion').value = 'fast';
  await get('eva-look-apply').fire('click');
  setView({...initialView, connected: false, appearance: sharedLook});
  await card.act({operation: 'snapshot'});
  assert.equal(get('eva-appearance').hidden, true);
  assert.equal(get('eva-skin').disabled, true);
  card.close();
  setView({...initialView, appearance: sharedLook});
  await card.open();
  assert.equal(get('eva-skin').value, 'cat');
  get('eva-skin').value = 'night';
  get('eva-skin').fire('change');
  card.close();
  await get('eva-look-apply').fire('click');
  assert.equal(actions.some(a => a.operation === 'appearance'), false);
});

test('a rejected appearance update stays editable and never reports success', async () => {
  const {card, document, setView} = fixture({
    onAction(action) {
      if (action.operation === 'appearance') throw new Error('Choose again');
    },
  });
  const get = document.getElementById;
  setView({...initialView, appearance: sharedLook});
  await card.open();
  get('eva-skin').value = 'ghost';
  get('eva-skin').fire('change');
  await get('eva-look-apply').fire('click');
  assert.equal(get('eva-status').textContent, 'Choose again');
  assert.equal(get('eva-look-apply').disabled, false);
  assert.equal(get('eva-look-current').textContent, 'Cat · Calm');
});
