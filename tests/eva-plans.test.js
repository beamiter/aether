import test from 'node:test';
import assert from 'node:assert/strict';
import {installEvaPlans} from '../web/eva-plans.js';

const boundNode = (state = 'in_flight') => ({
  node_id: 'verify', state, operation_id: 'operation-a',
  proof: {task_id: 'task-a', owner_state: 'running', report_revision: 1},
});
const view = (repairSupported = true, nodes = [boundNode()]) => ({
  pane: 'pane-a', scope_revision: 4,
  plans: {
    project_id: 'project-a', loaded: true, pending: false, repair_supported: repairSupported,
    rows: [{plan_id: 'plan-a', label: 'Verify the project', state: 'in_flight'}],
    review: {
      plan_id: 'plan-a', nodes,
      graph: {tasks: nodes.map(node => ({id: node.node_id, description: 'Verify the project',
        role: 'testing', dependencies: []}))},
    },
  },
});

function fixture(initial = view()) {
  const elements = new Map(), actions = [];
  const element = () => ({
    children: [], value: '', textContent: '', hidden: false, disabled: false,
    handlers: new Map(),
    append(...children) { for (const child of children) child.parent = this; this.children.push(...children); },
    replaceChildren(...children) { this.children = []; this.append(...children); },
    remove() { this.parent.children = this.parent.children.filter(child => child !== this); },
    focus() {},
    addEventListener(name, handler) { this.handlers.set(name, handler); },
    fire(name) { return this.handlers.get(name)?.({preventDefault() {}}); },
  });
  const find = (node, id) => node.id === id ? node : node.children.map(child => find(child, id)).find(Boolean);
  const get = id => {
    for (const root of elements.values()) {
      const nested = find(root, id);
      if (nested) return nested;
    }
    if (!elements.has(id)) elements.set(id, element());
    return elements.get(id);
  };
  const panel = installEvaPlans({getElementById: get, createElement: element}, async action => {
    actions.push(action);
  });
  const buttons = () => get('eva-plan-nodes').children.flatMap(row => row.children)
    .filter(node => node.textContent === 'Prepare repair proposal');
  panel.update(initial, false);
  get('eva-plans-list').value = 'plan-a';
  get('eva-plans-list').fire('change');
  return {panel, get, buttons, actions};
}

test('saved goal checks follow the exact node operation and refresh separately from its state', () => {
  const state = view(false, [boundNode('unknown')]);
  const {panel, get, actions} = fixture(state);
  const text = () => get('eva-plan-nodes').children[0].children.map(child => child.textContent);
  assert.equal(text().some(label => label.startsWith('Saved goal')), false);

  for (const [verdict, label] of [
    ['awaiting', 'Saved goal check pending'],
    ['matched', 'Saved goal matches'],
    ['mismatch', 'Saved goal differs'],
  ]) {
    state.plans.review.prepared_goal_checks = [{node_id: 'verify', operation_id: 'operation-a', verdict}];
    panel.update(state, false);
    assert.equal(text()[0], 'verify · Unknown');
    assert.deepEqual(text().filter(value => value.startsWith('Saved goal')), [label]);
  }

  for (const check of [
    {node_id: 'verify', operation_id: 'stale-operation', verdict: 'matched'},
    {node_id: 'another-node', operation_id: 'operation-a', verdict: 'matched'},
    {node_id: 'verify', operation_id: 'operation-a', verdict: 'constructor'},
  ]) {
    state.plans.review.prepared_goal_checks = [check];
    panel.update(state, false);
    assert.equal(text().some(label => label.startsWith('Saved goal')), false);
  }
  assert.deepEqual(actions, []);
});

test('repair preparation is negotiated and requires a bound owner in an eligible reviewed node', () => {
  for (const supported of [undefined, false, 'true', 1]) {
    const state = view(supported);
    if (supported === undefined) delete state.plans.repair_supported;
    const {buttons, actions} = fixture(state);
    assert.equal(buttons().length, 0);
    assert.deepEqual(actions, []);
  }
  const nodes = ['in_flight', 'unknown', 'failed', 'ready', 'blocked', 'completed', 'cancelled']
    .map(state => ({...boundNode(state), node_id: state}));
  nodes.push({...boundNode(), node_id: 'no-operation', operation_id: null},
    {...boundNode(), node_id: 'no-owner', proof: {task_id: null}},
    {...boundNode(), node_id: 'no-proof', proof: null});
  const {buttons, actions} = fixture(view(true, nodes));
  assert.equal(buttons().length, 3);
  assert.deepEqual(actions, []);
  buttons().forEach(button => button.fire('click'));
  assert.deepEqual(actions.map(action => action.action.node_id), ['in_flight', 'unknown', 'failed']);
});

test('repair preparation sends only the explicit scoped Plans action', () => {
  const {buttons, actions} = fixture();
  assert.deepEqual(actions, []);
  buttons()[0].fire('click');
  assert.deepEqual(actions, [{operation: 'plans', scope_revision: 4,
    action: {kind: 'propose_repair', plan_id: 'plan-a', node_id: 'verify'}}]);
});

test('authenticated repair evidence shows its attempt and fences a detached same-state control', () => {
  const state = view(true);
  const review = state.plans.review;
  review.repair_failures = [];
  const {panel, get, buttons, actions} = fixture(state);
  const failure = {
    node_id: 'verify', operation_id: 'operation-a', repair_digest: 'a'.repeat(64),
    validation_attempt: 1, exit_code: 2,
  };
  assert.equal(buttons().length, 0);

  review.repair_failures = [{...failure, operation_id: 'unrelated-operation'}];
  panel.update(state, false);
  assert.equal(buttons().length, 0);

  review.repair_failures = [failure];
  panel.update(state, false);
  assert.equal(buttons().length, 1);
  const old = buttons()[0];
  assert.ok(get('eva-plan-nodes').children[0].children.some(
    node => node.textContent === 'Validation attempt 1 failed (exit 2)'));

  review.repair_failures = [{...failure, validation_attempt: 2, repair_digest: 'b'.repeat(64)}];
  panel.update(state, false);
  old.fire('click');
  assert.deepEqual(actions, []);
  assert.ok(get('eva-plan-nodes').children[0].children.some(
    node => node.textContent === 'Validation attempt 2 failed (exit 2)'));
  buttons()[0].fire('click');
  assert.deepEqual(actions, [{operation: 'plans', scope_revision: 4,
    action: {kind: 'propose_repair', plan_id: 'plan-a', node_id: 'verify'}}]);
});

test('capability changes refresh an otherwise unchanged review and retire old controls', () => {
  const initial = view(false);
  const {panel, buttons, actions} = fixture(initial);
  assert.equal(buttons().length, 0);
  panel.update({...initial, plans: {...initial.plans, repair_supported: true}}, false);
  const old = buttons()[0];
  panel.update(initial, false);
  assert.equal(buttons().length, 0);
  old.fire('click');
  panel.update({...initial, plans: {...initial.plans, repair_supported: true}}, false);
  old.fire('click');
  assert.deepEqual(actions, []);
});

test('pending or busy Plans views disable repair preparation without changing approval controls', () => {
  const initial = view();
  const {panel, get, buttons, actions} = fixture(initial);
  const repair = buttons()[0];
  for (const [pending, busy] of [[true, false], [false, true]]) {
    panel.update({...initial, plans: {...initial.plans, pending}}, busy);
    assert.equal(repair.disabled, true);
    repair.fire('click');
  }
  assert.deepEqual(actions, []);
  panel.update(initial, false);
  assert.equal(repair.disabled, false);
  assert.equal(get('eva-plan-approve').disabled, true);
  repair.fire('click');
  assert.equal(actions.length, 1);
});

test('stale plan, scope, node state and owner controls cannot propose a repair', () => {
  for (const change of [
    state => { state.scope_revision++; },
    state => { state.pane = 'pane-b'; },
    state => { state.plans.project_id = 'project-b'; },
    state => { state.plans.review.nodes[0].state = 'completed'; },
    state => { state.plans.review.nodes[0].proof.task_id = 'task-b'; },
    state => { state.plans.review.nodes = []; },
    state => { state.plans.review = null; },
  ]) {
    const initial = view();
    const {panel, buttons, actions} = fixture(initial);
    const old = buttons()[0];
    change(initial);
    // A retained callback must recheck current facts even before a repaint.
    old.fire('click');
    panel.update(initial, false);
    old.fire('click');
    assert.deepEqual(actions, []);
  }
  const {get, buttons, actions} = fixture();
  const old = buttons()[0];
  get('eva-plans-list').value = 'plan-b';
  old.fire('click');
  get('eva-plans-list').fire('change');
  old.fire('click');
  assert.deepEqual(actions, []);
});

const reportView = (overrides = {}) => {
  const state = view();
  state.plans.retained_reports = {loaded: true, rows: [
    {plan_id: 'plan-archived', label: 'Accepted <script>work</script>', report_digest: 'a'.repeat(64), available: true},
    {plan_id: 'plan-unavailable', label: null, report_digest: 'b'.repeat(64), available: false},
  ], report: null, status: '', ...overrides};
  return state;
};

test('retained reports load and read only through explicit scoped user actions', () => {
  const initial = reportView();
  const {panel, get, actions} = fixture(initial);
  const list = get('eva-plan-reports-list');
  assert.equal(get('eva-plan-reports').hidden, false);
  assert.equal(list.children[1].textContent, 'Accepted <script>work</script>');
  assert.equal(list.children[2].disabled, true);
  assert.deepEqual(actions, []);
  get('eva-plan-reports-refresh').fire('click');
  assert.deepEqual(actions, [{operation: 'plans', scope_revision: 4, action: {kind: 'list_reports'}}]);
  list.value = 'plan-archived';
  list.fire('change');
  get('eva-plan-reports-read').fire('click');
  assert.deepEqual(actions[1], {operation: 'plans', scope_revision: 4,
    action: {kind: 'read_report', plan_id: 'plan-archived'}});
  const text = '{"html":"<img src=x onerror=bad()>","result":"已验收"}';
  panel.update(reportView({report: {plan_id: 'plan-archived', text}}), false);
  assert.equal(get('eva-plan-report-text').textContent, text);
  assert.equal(get('eva-plan-report-text').hidden, false);
  assert.equal(get('eva-plan-report-text').children.length, 0);
  list.value = 'plan-unavailable';
  list.fire('change');
  get('eva-plan-reports-read').fire('click');
  assert.equal(actions.length, 2);
  assert.equal(get('eva-plan-report-text').textContent, '');
});

test('report bytes clear on scope changes and unavailable capability without implicit reads', () => {
  for (const change of [
    state => { state.pane = 'pane-b'; },
    state => { state.scope_revision++; },
    state => { state.plans.project_id = 'project-b'; },
    state => { state.plans.retained_reports = null; },
  ]) {
    const initial = reportView();
    const {panel, get, actions} = fixture(initial);
    get('eva-plan-reports-list').value = 'plan-archived';
    get('eva-plan-reports-list').fire('change');
    get('eva-plan-reports-read').fire('click');
    initial.plans.retained_reports.report = {plan_id: 'plan-archived', text: 'private report'};
    panel.update(initial, false);
    assert.equal(get('eva-plan-report-text').textContent, 'private report');
    change(initial);
    get('eva-plan-reports-read').fire('click');
    get('eva-plan-reports-refresh').fire('click');
    assert.equal(actions.length, 1);
    panel.update(initial, false);
    assert.equal(get('eva-plan-report-text').textContent, '');
    assert.equal(get('eva-plan-report-text').hidden, true);
  }
});

test('only an explicitly opened verified report offers a separate procedure review', () => {
  const digest = 'a'.repeat(64);
  const report = {plan_id: 'plan-archived', text: 'sealed work', procedure_digest: digest};
  const initial = reportView({report});
  const {panel, get, actions} = fixture(initial);
  const list = get('eva-plan-reports-list');
  const review = get('eva-plan-report-procedure-review');
  list.value = 'plan-archived';
  list.fire('change');
  assert.equal(review.hidden, true);
  review.fire('click');
  assert.deepEqual(actions, []);
  get('eva-plan-reports-read').fire('click');

  for (const procedureDigest of ['', 'b'.repeat(64), undefined]) {
    panel.update(reportView({report: {...report, procedure_digest: procedureDigest}}), false);
    assert.equal(review.hidden, true);
    review.fire('click');
    assert.equal(actions.length, 1);
  }
  panel.update(initial, true);
  assert.equal(review.disabled, true);
  review.fire('click');
  assert.equal(actions.length, 1);
  panel.update(initial, false);
  assert.equal(review.hidden, false);
  assert.equal(review.disabled, false);
  assert.equal(actions.length, 1);
  review.fire('click');
  assert.deepEqual(actions[1], {operation: 'plans', scope_revision: 4,
    action: {kind: 'review_report_procedure', plan_id: 'plan-archived', report_digest: digest}});

  panel.update({...initial, scope_revision: 5}, false);
  assert.equal(review.hidden, true);
  review.fire('click');
  assert.equal(actions.length, 2);
});

test('busy and pending report controls preserve loaded data and refuse new reads', () => {
  const initial = reportView();
  const {panel, get, actions} = fixture(initial);
  get('eva-plan-reports-list').value = 'plan-archived';
  get('eva-plan-reports-list').fire('change');
  for (const [pending, busy] of [[true, false], [false, true]]) {
    panel.update({...initial, plans: {...initial.plans, pending}}, busy);
    get('eva-plan-reports-read').fire('click');
    get('eva-plan-reports-refresh').fire('click');
  }
  assert.deepEqual(actions, []);
  panel.update(reportView({rows: [], loaded: true}), false);
  assert.equal(get('eva-plan-reports-status').textContent, 'No retained reports in this pane.');
  assert.equal(get('eva-plan-reports-read').disabled, true);
});

const retentionView = (approval = null) => {
  const state = view(true, [boundNode('completed')]);
  state.plans.review.retirement_digest = 'c'.repeat(64);
  state.plans.report_retention = {plan_id: 'plan-a', can_seal: true, can_preview: true, approval};
  return state;
};
const retentionApproval = () => ({report_digest: 'a'.repeat(64), retention_digest: 'b'.repeat(64)});

test('report sealing and retention preview require explicit actions and a separate unchecked approval', () => {
  const {panel, get, actions} = fixture(retentionView());
  assert.equal(get('eva-plan-report-retention').hidden, false);
  assert.deepEqual(actions, []);
  get('eva-plan-report-seal').fire('click');
  get('eva-plan-report-retention-preview').fire('click');
  assert.deepEqual(actions.map(action => action.action), [
    {kind: 'seal_report', plan_id: 'plan-a'},
    {kind: 'preview_report_retention', plan_id: 'plan-a'},
  ]);
  panel.update(retentionView(retentionApproval()), false);
  const consent = get('eva-plan-report-retention-consent');
  const retire = get('eva-plan-report-retention-retire');
  assert.equal(consent.checked, false);
  assert.equal(retire.disabled, true);
  assert.equal(get('eva-plan-report-retention-digest').textContent, `Report SHA-256 ${'a'.repeat(64)}`);
  retire.fire('click');
  assert.equal(actions.length, 2);
  // Ordinary retirement approval authorizes its own action only.
  get('eva-plan-retire-consent').checked = true;
  get('eva-plan-retire-consent').fire('change');
  assert.equal(retire.disabled, true);
  consent.checked = true;
  consent.fire('change');
  retire.fire('click');
  assert.deepEqual(actions[2], {operation: 'plans', scope_revision: 4,
    action: {kind: 'retire_retaining_report', plan_id: 'plan-a', retention_digest: 'b'.repeat(64)}});
  assert.equal(consent.checked, false);
  assert.equal(retire.disabled, true);
  retire.fire('click');
  assert.equal(actions.length, 3);
});

test('retention approval clears when scope review digest or negotiated availability changes', () => {
  for (const change of [
    state => { state.pane = 'pane-b'; },
    state => { state.scope_revision++; },
    state => { state.plans.project_id = 'project-b'; },
    state => { state.plans.review.nodes[0].proof.report_revision++; },
    state => { state.plans.review.retirement_digest = 'd'.repeat(64); },
    state => { state.plans.report_retention.approval.report_digest = 'd'.repeat(64); },
    state => { state.plans.report_retention.approval.retention_digest = 'e'.repeat(64); },
    state => { state.plans.report_retention = null; },
    state => { state.plans.review = null; },
  ]) {
    const state = retentionView(retentionApproval());
    const {panel, get, actions} = fixture(state);
    const consent = get('eva-plan-report-retention-consent');
    consent.checked = true;
    consent.fire('change');
    assert.equal(get('eva-plan-report-retention-retire').disabled, false);
    change(state);
    // Previously rendered buttons cannot dispatch a changed approval before the next repaint.
    get('eva-plan-report-retention-retire').fire('click');
    get('eva-plan-report-seal').fire('click');
    get('eva-plan-report-retention-preview').fire('click');
    assert.deepEqual(actions, []);
    panel.update(state, false);
    assert.equal(consent.checked, false);
    assert.equal(get('eva-plan-report-retention-retire').disabled, true);
  }
});

test('retention controls reject busy pending malformed approval and close without mutating plans', () => {
  const state = retentionView(retentionApproval());
  const {panel, get, actions} = fixture(state);
  for (const [pending, busy] of [[true, false], [false, true]]) {
    panel.update({...state, plans: {...state.plans, pending}}, busy);
    get('eva-plan-report-retention-consent').checked = true;
    get('eva-plan-report-retention-consent').fire('change');
    get('eva-plan-report-retention-retire').fire('click');
    get('eva-plan-report-seal').fire('click');
    get('eva-plan-report-retention-preview').fire('click');
  }
  assert.deepEqual(actions, []);
  panel.update(retentionView({report_digest: '<script>bad</script>', retention_digest: 'b'.repeat(64)}), false);
  assert.equal(get('eva-plan-report-retention-digest').textContent, '');
  assert.equal(get('eva-plan-report-retention-consent').disabled, true);
  panel.update(state, false);
  get('eva-plan-report-retention-consent').checked = true;
  get('eva-plan-report-retention-consent').fire('change');
  panel.close();
  assert.equal(get('eva-plan-report-retention-consent').checked, false);
  assert.deepEqual(actions, []);
});

const releaseView = (approval = null) => reportView({release_supported: true, release_approval: approval});
const releaseApproval = (plan = 'plan-unavailable', report = 'b'.repeat(64)) => ({
  plan_id: plan, report_digest: report, release_digest: 'd'.repeat(64),
});

test('an unavailable retained report can be explicitly reviewed and released with separate consent', () => {
  const {panel, get, actions} = fixture(releaseView());
  const list = get('eva-plan-reports-list');
  assert.equal(list.children[2].disabled, false);
  assert.deepEqual(actions, []);
  list.value = 'plan-unavailable';
  list.fire('change');
  assert.equal(get('eva-plan-reports-read').disabled, true);
  assert.equal(get('eva-plan-report-release-preview').disabled, false);
  get('eva-plan-report-release-preview').fire('click');
  assert.deepEqual(actions, [{operation: 'plans', scope_revision: 4,
    action: {kind: 'preview_report_release', plan_id: 'plan-unavailable'}}]);
  panel.update(releaseView(releaseApproval()), false);
  const consent = get('eva-plan-report-release-consent');
  const release = get('eva-plan-report-release-confirm');
  assert.equal(consent.checked, false);
  assert.equal(release.disabled, true);
  assert.equal(get('eva-plan-report-release-digest').textContent, `Report SHA-256 ${'b'.repeat(64)}`);
  release.fire('click');
  assert.equal(actions.length, 1);
  consent.checked = true;
  consent.fire('change');
  release.fire('click');
  assert.deepEqual(actions[1], {operation: 'plans', scope_revision: 4,
    action: {kind: 'release_report', plan_id: 'plan-unavailable', release_digest: 'd'.repeat(64)}});
  assert.equal(consent.checked, false);
  assert.equal(release.disabled, true);
});

test('report release consent cannot survive changed scope selection digests or capability', () => {
  for (const change of [
    (state) => { state.pane = 'other-pane'; },
    (state) => { state.scope_revision++; },
    (state) => { state.plans.project_id = 'other-project'; },
    (state, get) => { get('eva-plan-reports-list').value = 'plan-archived'; },
    (state) => { state.plans.retained_reports.rows[1].report_digest = 'e'.repeat(64); },
    (state) => { state.plans.retained_reports.release_approval.release_digest = 'e'.repeat(64); },
    (state) => { state.plans.retained_reports.release_approval.plan_id = 'plan-archived'; },
    (state) => { state.plans.retained_reports.release_supported = false; },
    (state) => { state.plans.retained_reports = null; },
  ]) {
    const state = releaseView(releaseApproval());
    const {panel, get, actions} = fixture(state);
    get('eva-plan-reports-list').value = 'plan-unavailable';
    get('eva-plan-reports-list').fire('change');
    const consent = get('eva-plan-report-release-consent');
    consent.checked = true;
    consent.fire('change');
    assert.equal(get('eva-plan-report-release-confirm').disabled, false);
    change(state, get);
    get('eva-plan-report-release-confirm').fire('click');
    get('eva-plan-report-release-preview').fire('click');
    assert.deepEqual(actions, []);
    panel.update(state, false);
    assert.equal(consent.checked, false);
    assert.equal(get('eva-plan-report-release-confirm').disabled, true);
  }
});

test('released view clears displayed bytes and busy release controls refuse actions', () => {
  const state = releaseView();
  const {panel, get, actions} = fixture(state);
  get('eva-plan-reports-list').value = 'plan-archived';
  get('eva-plan-reports-list').fire('change');
  get('eva-plan-reports-read').fire('click');
  state.plans.retained_reports.report = {plan_id: 'plan-archived', text: 'verified report bytes'};
  state.plans.retained_reports.release_approval = releaseApproval('plan-archived', 'a'.repeat(64));
  panel.update(state, false);
  assert.equal(get('eva-plan-report-text').textContent, 'verified report bytes');
  for (const [pending, busy] of [[true, false], [false, true]]) {
    panel.update({...state, plans: {...state.plans, pending}}, busy);
    get('eva-plan-report-release-consent').checked = true;
    get('eva-plan-report-release-consent').fire('change');
    get('eva-plan-report-release-confirm').fire('click');
    get('eva-plan-report-release-preview').fire('click');
  }
  assert.equal(actions.length, 1);
  panel.update(reportView({release_supported: true, release_approval: null,
    rows: [], report: null, status: 'Retained report access released.'}), false);
  assert.equal(get('eva-plan-report-text').textContent, '');
  assert.equal(get('eva-plan-report-text').hidden, true);
  assert.equal(get('eva-plan-report-release-consent').checked, false);
  assert.equal(get('eva-plan-report-release-confirm').disabled, true);
  assert.equal(get('eva-plan-report-release-digest').textContent, '');
});

const recoveryView = (offer = null) => {
  const state = view();
  state.plans.plan_recovery = {offer};
  return state;
};

test('durable plan recovery codes require explicit create cancel and claim actions', () => {
  const initial = recoveryView();
  const {panel, get, actions} = fixture(initial);
  assert.equal(get('eva-plan-recovery').hidden, false);
  assert.deepEqual(actions, []);
  get('eva-plan-recovery-export').fire('click');
  panel.update(recoveryView({plan_id: 'plan-a', code: 'a'.repeat(32)}), false);
  const saved = get('eva-plan-recovery-offer');
  assert.equal(saved.value, 'a'.repeat(32));
  assert.equal(saved.readOnly, true);
  get('eva-plan-recovery-cancel').fire('click');
  assert.deepEqual(actions.map(action => action.action), [
    {kind: 'export_recovery', plan_id: 'plan-a'}, {kind: 'cancel_recovery', plan_id: 'plan-a'},
  ]);
  const receiver = recoveryView();
  receiver.plans.review = null;
  panel.update(receiver, false);
  assert.equal(get('eva-plan-recovery-export').disabled, true);
  const input = get('eva-plan-recovery-code');
  for (const code of ['', 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), ` ${'a'.repeat(32)}`]) {
    input.value = code;
    input.fire('input');
    assert.equal(get('eva-plan-recovery-claim').disabled, true);
    get('eva-plan-recovery-claim').fire('click');
  }
  input.value = 'b'.repeat(32);
  input.fire('input');
  get('eva-plan-recovery-claim').fire('click');
  assert.deepEqual(actions[2], {operation: 'plans', scope_revision: 4,
    action: {kind: 'claim_recovery', code: 'b'.repeat(32)}});
  // Keep a rejected claim available for retry after its owning pane disconnects.
  assert.equal(input.value, 'b'.repeat(32));
  receiver.plans.status = 'Plan control recovered in this pane.';
  panel.update(receiver, false);
  assert.equal(input.value, '');
});

test('recovery drafts and offers clear on changed scope or capability and old callbacks stop', () => {
  for (const change of [
    state => { state.pane = 'other-pane'; },
    state => { state.scope_revision++; },
    state => { state.plans.project_id = 'other-project'; },
    state => { state.plans.plan_recovery = null; },
  ]) {
    const state = recoveryView({plan_id: 'plan-a', code: 'a'.repeat(32)});
    const {panel, get, actions} = fixture(state);
    assert.equal(get('eva-plan-recovery-offer').value, 'a'.repeat(32));
    get('eva-plan-recovery-code').value = 'b'.repeat(32);
    get('eva-plan-recovery-code').fire('input');
    change(state);
    get('eva-plan-recovery-export').fire('click');
    get('eva-plan-recovery-cancel').fire('click');
    get('eva-plan-recovery-claim').fire('click');
    assert.deepEqual(actions, []);
    panel.update(state, false);
    assert.equal(get('eva-plan-recovery-code').value, '');
    assert.equal(get('eva-plan-recovery-offer').value, '');
  }
});

test('recovery respects pending and review changes while live transfer controls retain their action', () => {
  const initial = recoveryView();
  const {panel, get, actions} = fixture(initial);
  get('eva-plan-recovery-code').value = 'b'.repeat(32);
  get('eva-plan-recovery-code').fire('input');
  for (const [pending, busy] of [[true, false], [false, true]]) {
    panel.update({...initial, plans: {...initial.plans, pending}}, busy);
    get('eva-plan-recovery-export').fire('click');
    get('eva-plan-recovery-cancel').fire('click');
    get('eva-plan-recovery-claim').fire('click');
  }
  assert.deepEqual(actions, []);
  panel.update(initial, false);
  initial.plans.review.nodes[0].proof.report_revision++;
  get('eva-plan-recovery-export').fire('click');
  get('eva-plan-recovery-cancel').fire('click');
  assert.deepEqual(actions, []);
  panel.update(initial, false);
  get('eva-plan-transfer-destination').value = 'receiver-address';
  get('eva-plan-transfer-destination').fire('input');
  get('eva-plan-transfer-export').fire('click');
  assert.deepEqual(actions, [{operation: 'plans', scope_revision: 4,
    action: {kind: 'export', plan_id: 'plan-a', receiver_address: 'receiver-address'}}]);
});

const reportRecoveryView = (offer = null, overrides = {}) => reportView({
  recovery_supported: true, recovery_offer: offer, ...overrides,
});
const reportRecoveryOffer = () => ({
  plan_id: 'plan-unavailable', report_digest: 'b'.repeat(64), code: 'c'.repeat(32),
});

test('report recovery acts on the selected grant while unavailable report reads stay disabled', () => {
  const {panel, get, actions} = fixture(reportRecoveryView());
  assert.equal(get('eva-plan-report-recovery').hidden, false);
  const list = get('eva-plan-reports-list');
  assert.equal(list.children[2].disabled, false);
  assert.deepEqual(actions, []);
  list.value = 'plan-unavailable';
  list.fire('change');
  assert.equal(get('eva-plan-reports-read').disabled, true);
  assert.equal(get('eva-plan-report-recovery-export').disabled, false);
  get('eva-plan-report-recovery-export').fire('click');
  panel.update(reportRecoveryView(reportRecoveryOffer()), false);
  const saved = get('eva-plan-report-recovery-offer');
  assert.equal(saved.value, 'c'.repeat(32));
  assert.equal(saved.readOnly, true);
  assert.equal(get('eva-plan-report-recovery-digest').textContent, `Report SHA-256 ${'b'.repeat(64)}`);
  get('eva-plan-report-recovery-cancel').fire('click');
  assert.deepEqual(actions.map(action => action.action), [
    {kind: 'export_report_recovery', plan_id: 'plan-unavailable'},
    {kind: 'cancel_report_recovery', plan_id: 'plan-unavailable'},
  ]);
  list.value = 'plan-archived';
  list.fire('change');
  assert.equal(saved.value, '');
  assert.equal(get('eva-plan-report-recovery-digest').textContent, '');
  assert.equal(get('eva-plan-reports-read').disabled, false);
});

test('report recovery claims are explicit and available before the new pane loads any grants', () => {
  const state = reportRecoveryView(null, {loaded: false, rows: []});
  const {panel, get, actions} = fixture(state);
  assert.deepEqual(actions, []);
  assert.equal(get('eva-plan-report-recovery-export').disabled, true);
  assert.equal(get('eva-plan-report-recovery-cancel').disabled, true);
  const code = get('eva-plan-report-recovery-code');
  for (const value of ['', 'A'.repeat(32), 'a'.repeat(31), 'a'.repeat(33), ` ${'a'.repeat(32)}`]) {
    code.value = value;
    code.fire('input');
    assert.equal(get('eva-plan-report-recovery-claim').disabled, true);
    get('eva-plan-report-recovery-claim').fire('click');
  }
  code.value = 'd'.repeat(32);
  code.fire('input');
  get('eva-plan-report-recovery-claim').fire('click');
  assert.deepEqual(actions, [{operation: 'plans', scope_revision: 4,
    action: {kind: 'claim_report_recovery', code: 'd'.repeat(32)}}]);
  assert.equal(code.value, 'd'.repeat(32));
  state.plans.retained_reports.status = 'Report access recovered in this pane.';
  panel.update(state, false);
  assert.equal(code.value, '');
});

test('report recovery clears stale codes and refuses changed scope capability digest or busy actions', () => {
  for (const change of [
    state => { state.pane = 'other-pane'; },
    state => { state.scope_revision++; },
    state => { state.plans.project_id = 'other-project'; },
    state => { state.plans.retained_reports.recovery_supported = false; },
    state => { state.plans.retained_reports.rows[1].report_digest = 'e'.repeat(64); },
  ]) {
    const state = reportRecoveryView(reportRecoveryOffer());
    const {panel, get, actions} = fixture(state);
    get('eva-plan-reports-list').value = 'plan-unavailable';
    get('eva-plan-reports-list').fire('change');
    assert.equal(get('eva-plan-report-recovery-offer').value, 'c'.repeat(32));
    change(state);
    get('eva-plan-report-recovery-export').fire('click');
    get('eva-plan-report-recovery-cancel').fire('click');
    assert.deepEqual(actions, []);
    panel.update(state, false);
    assert.equal(get('eva-plan-report-recovery-offer').value, '');
    assert.equal(get('eva-plan-report-recovery-digest').textContent, '');
  }
  const initial = reportRecoveryView();
  const {panel, get, actions} = fixture(initial);
  get('eva-plan-reports-list').value = 'plan-unavailable';
  get('eva-plan-reports-list').fire('change');
  get('eva-plan-report-recovery-code').value = 'd'.repeat(32);
  get('eva-plan-report-recovery-code').fire('input');
  for (const [pending, busy] of [[true, false], [false, true]]) {
    panel.update({...initial, plans: {...initial.plans, pending}}, busy);
    get('eva-plan-report-recovery-export').fire('click');
    get('eva-plan-report-recovery-cancel').fire('click');
    get('eva-plan-report-recovery-claim').fire('click');
  }
  assert.deepEqual(actions, []);
  panel.update(reportView(), false);
  assert.equal(get('eva-plan-report-recovery-code').value, '');
  assert.equal(get('eva-plan-report-recovery').hidden, true);
});

const generated = () => ({pending: false, status: 'Review the draft.', tasks: [
  {id: 'design', role: 'architect', description: '<script>literal task goal</script>', dependencies: []},
  {id: 'verify', role: 'testing', description: 'Verify the result', dependencies: ['design']},
]});
const draftView = plan_draft => ({...view(), plan_draft});
const formTask = (f, index = 0) => {
  const fields = f.get('eva-plan-draft').children[index];
  return {id: fields.children[1].children[0], role: fields.children[2].children[0],
    description: fields.children[3].children[0], dependencies: fields.children[4].children[0]};
};

test('the first Mission draft can be requested before a generated draft exists', () => {
  const f = fixture(view());
  assert.equal(f.get('eva-plan-eva-draft').hidden, false);
  const goal = f.get('eva-plan-eva-goal');
  goal.value = 'Inspect and verify this Mission'; goal.fire('input');
  assert.equal(f.get('eva-plan-eva-request').disabled, false);
  f.get('eva-plan-eva-request').fire('click');
  assert.deepEqual(f.actions, [{operation:'draft_plan', scope_revision:4, goal:'Inspect and verify this Mission'}]);
  assert.equal(f.get('eva-plan-eva-load').disabled, true);
});

test('Eva drafts require a bounded explicit goal and throttle duplicate requests without creating a plan', () => {
  const state = draftView({pending: false, status: '', tasks: []});
  const f = fixture(state), goal = f.get('eva-plan-eva-goal'), request = f.get('eva-plan-eva-request');
  assert.deepEqual(f.actions, []); assert.equal(request.disabled, true);
  goal.value = '界'.repeat(1366); goal.fire('input'); assert.equal(request.disabled, true);
  goal.value = '  Implement then verify the feature  '; goal.fire('input'); request.fire('click'); request.fire('click');
  assert.deepEqual(f.actions, [{operation: 'draft_plan', scope_revision: 4, goal: 'Implement then verify the feature'}]);
  f.panel.update(state, false); request.fire('click'); assert.equal(f.actions.length, 1);
  f.panel.update(draftView({pending: true, status: 'Drafting', tasks: []}), false);
  assert.equal(request.disabled, true); assert.equal(f.get('eva-plan-eva-load').disabled, true);
});

test('typed graph preview is literal and only explicit Load then Save authors the plan', () => {
  const f = fixture(draftView(generated()));
  assert.equal(f.get('eva-plan-eva-preview').children[0].children[1].textContent, '<script>literal task goal</script>');
  assert.equal(formTask(f).id.value, ''); assert.deepEqual(f.actions, []);
  f.get('eva-plan-eva-load').fire('click');
  assert.equal(formTask(f).id.value, 'design'); assert.equal(formTask(f, 1).dependencies.value, 'design');
  assert.deepEqual(f.actions, []);
  f.get('eva-plan-form').fire('submit');
  assert.deepEqual(f.actions, [{operation: 'plans', scope_revision: 4, action: {kind: 'create', tasks: generated().tasks}}]);
});

test('loading preserves unsaved tasks and refuses colliding task IDs without mutating the form', () => {
  const f = fixture(draftView(generated()));
  formTask(f).id.value = 'local'; formTask(f).description.value = 'Keep my unsaved task';
  f.get('eva-plan-eva-load').fire('click');
  assert.equal(formTask(f).id.value, 'local'); assert.equal(formTask(f).description.value, 'Keep my unsaved task');
  assert.equal(f.get('eva-plan-draft').children.length, 3);
  f.get('eva-plan-eva-load').fire('click');
  assert.equal(f.get('eva-plan-draft').children.length, 3); assert.deepEqual(f.actions, []);
});

test('scope loss and invalid dependency graphs disable draft loading and stale request callbacks', () => {
  const f = fixture(draftView(generated()));
  const state = draftView(generated()); f.panel.update(state, false);
  state.scope_revision = 5;
  f.get('eva-plan-eva-load').fire('click'); assert.equal(formTask(f).id.value, '');
  f.get('eva-plan-eva-goal').value = 'Stale request'; f.get('eva-plan-eva-goal').fire('input');
  f.get('eva-plan-eva-request').fire('click'); assert.deepEqual(f.actions, []);
  f.panel.update(view(), false);
  assert.equal(f.get('eva-plan-eva-preview').children.length, 0); assert.equal(f.get('eva-plan-eva-draft').hidden, false);
  f.panel.update({...view(), plans:null}, false); assert.equal(f.get('eva-plan-eva-draft').hidden, true);
  for (const tasks of [
    [{id: 'loop', role: 'coding', description: 'Cycle', dependencies: ['loop']}],
    [{id: 'missing', role: 'testing', description: 'Missing dependency', dependencies: ['foreign']}],
    [{...generated().tasks[0], raw_provider: 'unreviewed'}],
  ]) {
    f.panel.update(draftView({pending: false, status: 'Invalid', tasks}), false);
    assert.equal(f.get('eva-plan-eva-load').disabled, true); assert.equal(f.get('eva-plan-eva-preview').children.length, 0);
  }
});


test('ready node preparation is explicit, negotiated, and independent of ordinary suggestions', () => {
  const state = view(false, [{node_id: 'ready', state: 'ready'}, {node_id: 'blocked', state: 'blocked'}]);
  state.plans.preparation_supported = true;
  const {panel, get, actions} = fixture(state);
  const prepare = get('eva-plan-prepare-node');
  assert.equal(prepare.hidden, false);
  assert.equal(get('eva-plan-task-binding').hidden, false);
  assert.deepEqual(actions, []);
  get('eva-plan-node').value = 'ready'; get('eva-plan-node').fire('change');
  prepare.fire('click');
  assert.deepEqual(actions, [{operation: 'plans', scope_revision: 4,
    action: {kind: 'prepare_node', plan_id: 'plan-a', node_id: 'ready'}}]);
  assert.equal(actions.some(a => a.action.kind === 'approve'), false);
  get('eva-plan-node').value = 'blocked'; get('eva-plan-node').fire('change');
  prepare.fire('click'); assert.equal(actions.length, 1);
  panel.update({...state, plans: {...state.plans, pending: true}}, false);
  prepare.fire('click'); assert.equal(actions.length, 1);
});

test('prepared goal needs separate approval and allows explicit replacement but loses capability safely', () => {
  const state = view(false, [{node_id: 'ready', state: 'ready'}, {node_id: 'other', state: 'ready'}]);
  state.plans.preparation_supported = true;
  state.plans.binding = {plan_id: 'plan-a', node_id: 'ready', selection_id: 'selected', prepared: true, text: '<untrusted exact task goal>'};
  const {panel, get, actions} = fixture(state);
  assert.equal(get('eva-plan-bound-text').textContent, '<untrusted exact task goal>');
  assert.equal(get('eva-plan-approve').disabled, false);
  get('eva-plan-node').value = 'other'; get('eva-plan-node').fire('change');
  get('eva-plan-prepare-node').fire('click');
  assert.equal(actions.at(-1).action.kind, 'prepare_node');
  get('eva-plan-approve').fire('click');
  assert.deepEqual(actions.at(-1).action, {kind: 'approve', selection_id: 'selected'});
  panel.update({...state, plans: {...state.plans, preparation_supported: false}}, false);
  assert.equal(get('eva-plan-prepare-node').hidden, true);
  assert.equal(get('eva-plan-approve').disabled, true);
  assert.equal(get('eva-plan-bound-text').textContent, '');
});
