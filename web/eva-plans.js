const TASK_ROLES = ['architect', 'research', 'coding', 'testing', 'review', 'optimization'];
const TASK_LIMIT = 32;
const titleCase = value => value ? value[0].toUpperCase() + value.slice(1).replaceAll('_', ' ') : '';
const savedGoalLabels = new Map([
  ['awaiting', 'Saved goal check pending'],
  ['matched', 'Saved goal matches'],
  ['mismatch', 'Saved goal differs'],
]);

export function installEvaPlans(document, act) {
  const byId = id => document.getElementById(id);
  const root = byId('eva-plans');
  const list = byId('eva-plans-list');
  const refresh = byId('eva-plans-refresh');
  const reviewButton = byId('eva-plans-review');
  const reviewSection = byId('eva-plan-review');
  const bindingSection = byId('eva-plan-task-binding');
  const target = byId('eva-plan-node');
  const suggestions = byId('eva-plan-proposal');
  const preview = byId('eva-plan-proposal-preview');
  const bind = byId('eva-plan-bind');
  const prepareNode = document.createElement('button');
  prepareNode.id = 'eva-plan-prepare-node';
  prepareNode.type = 'button';
  prepareNode.textContent = 'Prepare task draft';
  prepareNode.hidden = true;
  bindingSection.append(prepareNode);
  const boundPanel = byId('eva-plan-bound');
  const approve = byId('eva-plan-approve');
  const address = byId('eva-plan-transfer-address');
  const destination = byId('eva-plan-transfer-destination');
  const exportPlan = byId('eva-plan-transfer-export');
  const offer = byId('eva-plan-transfer-offer');
  const transferCode = byId('eva-plan-transfer-code');
  const claimPlan = byId('eva-plan-transfer-claim');
  const confirm = byId('eva-plan-retire-consent');
  const retire = byId('eva-plan-retire');
  const draft = byId('eva-plan-draft');
  const add = byId('eva-plan-add');
  const save = byId('eva-plan-save');
  const form = byId('eva-plan-form');
  const evaDraft = byId('eva-plan-eva-draft'), evaGoal = byId('eva-plan-eva-goal');
  const evaRequest = byId('eva-plan-eva-request'), evaLoad = byId('eva-plan-eva-load');
  const evaStatus = byId('eva-plan-eva-status'), evaPreview = byId('eva-plan-eva-preview');
  let evaScope = null, evaSignature = null, evaRequested = false, evaSubmitted = null, evaTasks = null;
  const bytes = value => new TextEncoder().encode(value).length;
  const goalValid = () => evaGoal.value.trim().length > 0 && bytes(evaGoal.value) <= 4096;
  const exact = (value, keys) => value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
  function checkedTasks(tasks) {
    const id = value => typeof value === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(value);
    if (!Array.isArray(tasks) || !tasks.length || tasks.length > TASK_LIMIT || !tasks.every(task =>
      exact(task, ['id', 'role', 'description', 'dependencies']) && id(task.id) && TASK_ROLES.includes(task.role) &&
      typeof task.description === 'string' && task.description.trim() && bytes(task.description) <= 4096 &&
      Array.isArray(task.dependencies) && task.dependencies.length <= TASK_LIMIT && task.dependencies.every(id) &&
      new Set(task.dependencies).size === task.dependencies.length)) return null;
    const graph = new Map(tasks.map(task => [task.id, task.dependencies])), seen = new Set(), visiting = new Set();
    function visit(id) {
      if (!graph.has(id) || visiting.has(id)) return false;
      if (seen.has(id)) return true;
      visiting.add(id);
      if (!graph.get(id).every(visit)) return false;
      visiting.delete(id); seen.add(id); return true;
    }
    return graph.size === tasks.length && tasks.every(task => visit(task.id))
      ? tasks.map(task => ({...task, dependencies: [...task.dependencies]})) : null;
  }
  function draftScope() {
    return activeView?.plans && Number.isSafeInteger(activeView.scope_revision)
      ? JSON.stringify([activeView.pane, activeView.scope_revision, activeView.plans.project_id]) : null;
  }
  function renderEvaDraft() {
    const scope = draftScope(), value = activeView?.plan_draft ?? {pending: false, status: '', tasks: []};
    if (scope !== evaScope) {
      evaScope = scope; evaSignature = null; evaRequested = false; evaGoal.value = ''; evaSubmitted = null;
      evaTasks = null; evaPreview.replaceChildren(); evaStatus.textContent = '';
    }
    evaDraft.hidden = scope === null;
    if (scope === null) return;
    const signature = JSON.stringify(value);
    if (evaRequested && signature !== evaSubmitted) evaRequested = false;
    if (signature === evaSignature) return;
    evaSignature = signature; evaTasks = null; evaPreview.replaceChildren();
    if (!exact(value, ['pending', 'status', 'tasks']) || typeof value.pending !== 'boolean' ||
        typeof value.status !== 'string' || bytes(value.status) > 4096) {
      evaStatus.textContent = 'Eva draft is unavailable.'; return;
    }
    evaStatus.textContent = value.status;
    if (value.pending) return;
    evaTasks = checkedTasks(value.tasks);
    for (const task of evaTasks ?? []) {
      const item = element('article');
      item.append(element('h4', `${task.id} · ${titleCase(task.role)}`), element('p', task.description),
        element('p', task.dependencies.length ? `Depends on ${task.dependencies.join(', ')}` : 'No dependencies'));
      evaPreview.append(item);
    }
  }
  let activeView = null;
  let lastPlansStatus = null;
  let blocked = false;
  let projectKey = null;
  let revision = null;
  let savedId = null;
  let selectedId = '';
  let rowsSignature = null;
  let reviewSignature = null;
  let repairButtons = [];
  let bindingScope = null;
  let bindingSignature = null;
  let draftTasks = [];
  let reportScope = null;
  let reportRowsSignature = null;
  let selectedReportId = '';
  let requestedReportId = null;
  const reportsSection = element('section');
  reportsSection.id = 'eva-plan-reports';
  reportsSection.hidden = true;
  const reportRefresh = element('button', 'Load retained reports');
  reportRefresh.id = 'eva-plan-reports-refresh';
  reportRefresh.type = 'button';
  const reportChoices = field('Retained report', 'select', {id: 'eva-plan-reports-list'});
  const reportList = reportChoices.control;
  const reportRead = element('button', 'Read report');
  reportRead.id = 'eva-plan-reports-read';
  reportRead.type = 'button';
  const reviewReportProcedure = element('button', 'Review procedure from report');
  reviewReportProcedure.id = 'eva-plan-report-procedure-review';
  reviewReportProcedure.type = 'button';
  reviewReportProcedure.hidden = true;
  const reportStatus = element('p');
  reportStatus.id = 'eva-plan-reports-status';
  reportStatus.role = 'status';
  const reportText = element('pre');
  reportText.id = 'eva-plan-report-text';
  reportText.tabIndex = 0;
  reportText.ariaLabel = 'Sealed plan report';
  reportText.hidden = true;
  reportsSection.append(element('h4', 'Retained reports'), reportRefresh,
    reportChoices.label, reportRead, reportStatus, reportText, reviewReportProcedure);
  let releaseSignature = null;
  const releaseSection = element('section');
  releaseSection.id = 'eva-plan-report-release';
  releaseSection.hidden = true;
  const previewRelease = element('button', 'Review release of report access');
  previewRelease.id = 'eva-plan-report-release-preview';
  previewRelease.type = 'button';
  const releaseDigest = element('p');
  releaseDigest.id = 'eva-plan-report-release-digest';
  const releaseConsent = field('I reviewed this report identity and want to release retained access',
    'input', {id: 'eva-plan-report-release-consent', type: 'checkbox', checked: false});
  const releaseConfirm = releaseConsent.control;
  releaseConsent.label.replaceChildren(releaseConfirm,
    element('span', 'I reviewed this report identity and want to release retained access'));
  const releaseReport = element('button', 'Release report access');
  releaseReport.id = 'eva-plan-report-release-confirm';
  releaseReport.type = 'button';
  releaseSection.append(previewRelease, releaseDigest, releaseConsent.label, releaseReport);
  reportsSection.append(releaseSection);
  let reportRecoveryScope = null;
  let reportRecoverySignature = null;
  let reportRecoveryOfferKey = null;
  let reportRecoveryOfferScope = null;
  let lastReportRecoveryStatus = null;
  const reportRecoverySection = element('section');
  reportRecoverySection.id = 'eva-plan-report-recovery';
  reportRecoverySection.hidden = true;
  const exportReportRecovery = element('button', 'Create report recovery code');
  exportReportRecovery.id = 'eva-plan-report-recovery-export';
  exportReportRecovery.type = 'button';
  const cancelReportRecovery = element('button', 'Cancel report recovery code');
  cancelReportRecovery.id = 'eva-plan-report-recovery-cancel';
  cancelReportRecovery.type = 'button';
  const reportRecoveryDigest = element('p');
  reportRecoveryDigest.id = 'eva-plan-report-recovery-digest';
  const reportRecoveryOffer = field('Save this report recovery code', 'input', {
    id: 'eva-plan-report-recovery-offer', type: 'text', readOnly: true, maxLength: 32,
  });
  const reportRecoveryInput = field('Saved report recovery code', 'input', {
    id: 'eva-plan-report-recovery-code', type: 'text', maxLength: 32, spellcheck: false,
    autocomplete: 'off',
  });
  const reportRecoveryCode = reportRecoveryInput.control;
  const claimReportRecovery = element('button', 'Recover report access');
  claimReportRecovery.id = 'eva-plan-report-recovery-claim';
  claimReportRecovery.type = 'button';
  reportRecoverySection.append(element('h4', 'Report access recovery'),
    element('p', 'Save a report recovery code before this pane closes. Use it in another pane for this project after the owning pane disconnects.'),
    exportReportRecovery, cancelReportRecovery, reportRecoveryDigest,
    reportRecoveryOffer.label, reportRecoveryInput.label, claimReportRecovery);
  reportsSection.append(reportRecoverySection);
  root.append(reportsSection);
  let retentionSignature = null;
  const retentionSection = element('section');
  retentionSection.id = 'eva-plan-report-retention';
  retentionSection.hidden = true;
  const sealReport = element('button', 'Seal verified report');
  sealReport.id = 'eva-plan-report-seal';
  sealReport.type = 'button';
  const previewRetention = element('button', 'Review report retention');
  previewRetention.id = 'eva-plan-report-retention-preview';
  previewRetention.type = 'button';
  const retainedDigest = element('p');
  retainedDigest.id = 'eva-plan-report-retention-digest';
  const retentionConsent = field('I reviewed this report and want to keep access after retiring the plan',
    'input', {id: 'eva-plan-report-retention-consent', type: 'checkbox', checked: false});
  const retentionConfirm = retentionConsent.control;
  retentionConsent.label.replaceChildren(retentionConfirm,
    element('span', 'I reviewed this report and want to keep access after retiring the plan'));
  const retireRetaining = element('button', 'Retire and keep report access');
  retireRetaining.id = 'eva-plan-report-retention-retire';
  retireRetaining.type = 'button';
  retentionSection.append(sealReport, previewRetention, retainedDigest,
    retentionConsent.label, retireRetaining);
  reviewSection.append(retentionSection);
  let recoveryScope = null;
  let recoveryReviewSignature = null;
  let recoveryOfferKey = null;
  let recoveryOfferScope = null;
  const recoverySection = element('section');
  recoverySection.id = 'eva-plan-recovery';
  recoverySection.hidden = true;
  const createRecovery = element('button', 'Create recovery code');
  createRecovery.id = 'eva-plan-recovery-export';
  createRecovery.type = 'button';
  const cancelRecovery = element('button', 'Cancel recovery code');
  cancelRecovery.id = 'eva-plan-recovery-cancel';
  cancelRecovery.type = 'button';
  const recoveryOffer = field('Save this recovery code', 'input', {
    id: 'eva-plan-recovery-offer', type: 'text', readOnly: true, maxLength: 32,
  });
  const recoveryInput = field('Saved recovery code', 'input', {
    id: 'eva-plan-recovery-code', type: 'text', maxLength: 32, spellcheck: false,
    autocomplete: 'off',
  });
  const recoveryCode = recoveryInput.control;
  const claimRecovery = element('button', 'Recover plan');
  claimRecovery.id = 'eva-plan-recovery-claim';
  claimRecovery.type = 'button';
  recoverySection.append(element('h4', 'Plan recovery'),
    element('p', 'Save a recovery code before leaving this pane. Use it in another pane after the owning pane disconnects.'),
    createRecovery, cancelRecovery, recoveryOffer.label, recoveryInput.label, claimRecovery);
  root.append(recoverySection);

  function element(tag, text) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function selectedReview() {
    const review = activeView?.plans?.review;
    return review?.plan_id === list.value ? review : null;
  }

  function selectedProposal() {
    return activeView?.plans?.proposals?.find(row => row.proposal_id === suggestions.value);
  }

  function selectedBinding() {
    const binding = activeView?.plans?.binding;
    return binding && binding.plan_id === selectedReview()?.plan_id &&
      (binding.prepared !== true || activeView?.plans?.preparation_supported === true) ? binding : null;
  }

  function repairFailure(review, node) {
    if (!node?.operation_id || !Array.isArray(review?.repair_failures)) return null;
    return review.repair_failures.find(failure => failure?.node_id === node.node_id &&
      failure.operation_id === node.operation_id && Number.isSafeInteger(failure.validation_attempt) &&
      failure.validation_attempt > 0 && Number.isInteger(failure.exit_code) &&
      failure.exit_code !== 0 && /^[0-9a-f]{64}$/.test(failure.repair_digest ?? '')) ?? null;
  }

  function canProposeRepair(node, review) {
    return Boolean(node?.operation_id && node.proof?.task_id &&
      ['in_flight', 'unknown', 'failed'].includes(node.state) &&
      (review?.repair_failures === undefined || repairFailure(review, node)));
  }

  function currentReviewSignature() {
    return JSON.stringify([activeView?.pane, activeView?.scope_revision,
      activeView?.plans?.project_id, activeView?.plans?.repair_supported === true, activeView?.plans?.preparation_supported === true, selectedReview()]);
  }

  function controls() {
    const plans = activeView?.plans;
    const pending = blocked || !plans || plans.pending;
    const canRetire = Boolean(selectedReview()?.retirement_digest);
    const recoveryCurrent = recoveryScope !== null && recoveryScope === currentRecoveryScope();
    const recoveryReviewCurrent = recoveryReviewSignature === currentRecoveryReviewSignature();
    createRecovery.disabled = cancelRecovery.disabled = pending || !recoveryCurrent ||
      !recoveryReviewCurrent || !selectedReview();
    recoveryCode.disabled = pending || !recoveryCurrent;
    claimRecovery.disabled = recoveryCode.disabled || !/^[0-9a-f]{32}$/.test(recoveryCode.value);
    const retention = selectedRetention();
    const retentionCurrent = retentionSignature === currentRetentionSignature();
    sealReport.disabled = pending || !retentionCurrent || retention?.can_seal !== true;
    previewRetention.disabled = pending || !retentionCurrent || retention?.can_preview !== true;
    retentionConfirm.disabled = pending || !retentionCurrent || !retentionApproval();
    retireRetaining.disabled = retentionConfirm.disabled || !retentionConfirm.checked;
    const reports = plans?.retained_reports;
    reportRefresh.disabled = pending || !reports;
    reportList.disabled = pending || !reports?.loaded || !reports?.rows.length;
    const selectedReport = selectedRetainedReport();
    reportRead.disabled = reportList.disabled || !selectedReport?.available;
    reviewReportProcedure.disabled = reportList.disabled || !currentReportProcedure();
    const reportRecoveryCurrent = reportRecoveryScope !== null &&
      reportRecoveryScope === currentReportRecoveryScope();
    exportReportRecovery.disabled = cancelReportRecovery.disabled = pending || !reportRecoveryCurrent ||
      reportRecoverySignature !== currentReportRecoverySignature() || !reports?.loaded || !selectedReport;
    reportRecoveryCode.disabled = pending || !reportRecoveryCurrent;
    claimReportRecovery.disabled = reportRecoveryCode.disabled || !/^[0-9a-f]{32}$/.test(reportRecoveryCode.value);
    const releaseCurrent = releaseSignature === currentReleaseSignature();
    previewRelease.disabled = pending || !releaseCurrent || reports?.release_supported !== true || !selectedReport;
    releaseConfirm.disabled = pending || !releaseCurrent || !releaseApproval();
    releaseReport.disabled = releaseConfirm.disabled || !releaseConfirm.checked;
    refresh.disabled = pending;
    list.disabled = pending || !plans?.rows.length;
    reviewButton.disabled = list.disabled || !list.value;
    const binding = selectedBinding();
    const canBind = !pending && !plans?.binding && !bindingSection.hidden;
    const canPrepare = !pending && plans?.preparation_supported === true && selectedReview() &&
      (!plans?.binding || binding?.prepared === true);
    target.disabled = !canBind && !canPrepare;
    suggestions.disabled = !canBind;
    prepareNode.disabled = !canPrepare || !selectedReview()?.nodes.some(node => node.node_id === target.value && node.state === 'ready');
    bind.disabled = !canBind || !target.value || !selectedProposal();
    approve.disabled = pending || !binding;
    for (const button of repairButtons) button.disabled = pending;
    const transfer = selectedReview()?.plan_id === plans?.transfer?.plan_id ? plans?.transfer : null;
    byId('eva-plan-transfer-offer-row').hidden = !transfer;
    if (offer.value !== (transfer?.code ?? '')) offer.value = transfer?.code ?? '';
    destination.disabled = transferCode.disabled = pending;
    exportPlan.disabled = pending || !selectedReview() || !destination.value.trim();
    claimPlan.disabled = pending || !transferCode.value.trim();
    confirm.disabled = pending || !canRetire || !!binding;
    retire.hidden = byId('eva-plan-retire-consent-row').hidden = !canRetire;
    retire.disabled = confirm.disabled || !confirm.checked;
    const drafting = evaScope === null || pending || evaRequested || (activeView?.plan_draft && activeView.plan_draft.pending !== false);
    evaGoal.disabled = drafting; evaRequest.disabled = drafting || !goalValid(); evaLoad.disabled = drafting || !evaTasks;
    add.disabled = pending || draftTasks.length >= TASK_LIMIT;
    save.disabled = pending || !plans?.loaded || !draftTasks.length;
    for (const task of draftTasks) {
      task.fields.disabled = pending;
      task.remove.disabled = pending || draftTasks.length === 1;
    }
  }

  function request(action) {
    if (!activeView?.plans || !Number.isSafeInteger(activeView.scope_revision)) return;
    void act({operation: 'plans', scope_revision: activeView.scope_revision, action});
  }

  function field(name, tag, attributes) {
    const control = element(tag);
    Object.assign(control, attributes);
    const label = element('label', name);
    label.append(control);
    return {control, label};
  }

  function addTask() {
    const fields = element('fieldset');
    const heading = element('legend');
    const id = field('Task ID', 'input', {name: 'plan-task-id', required: true, maxLength: 128});
    const role = field('Role', 'select', {name: 'plan-task-role'});
    for (const value of TASK_ROLES) {
      const option = element('option', titleCase(value));
      option.value = value;
      role.control.append(option);
    }
    role.control.value = 'coding';
    const description = field('Task goal', 'textarea', {
      name: 'plan-task-goal', required: true, rows: 2, maxLength: 4096,
    });
    const dependencies = field('Depends on task IDs (comma-separated)', 'input', {
      name: 'plan-task-dependencies', maxLength: 4096,
    });
    const remove = element('button', 'Remove task');
    remove.type = 'button';
    const task = {fields, heading, id: id.control, role: role.control, description: description.control,
      dependencies: dependencies.control, remove};
    remove.addEventListener('click', () => {
      if (remove.disabled) return;
      draftTasks = draftTasks.filter(row => row !== task);
      fields.remove();
      numberTasks();
      controls();
    });
    fields.append(heading, id.label, role.label, description.label, dependencies.label, remove);
    draftTasks.push(task);
    draft.append(fields);
    numberTasks();
    return task;
  }

  function numberTasks() {
    draftTasks.forEach(({heading}, index) => { heading.textContent = `Task ${index + 1}`; });
  }

  function resetDraft() {
    draft.replaceChildren();
    draftTasks = [];
    byId('eva-plan-author-status').textContent = '';
    if (activeView?.plans) addTask();
  }

  function renderReview() {
    const review = selectedReview();
    const signature = currentReviewSignature();
    if (signature === reviewSignature) return;
    reviewSignature = signature;
    repairButtons = [];
    confirm.checked = false;
    reviewSection.hidden = !review;
    const children = [];
    if (review) {
      const tasks = new Map(review.graph.tasks.map(task => [task.id, task]));
      const checks = Array.isArray(review.prepared_goal_checks) ? review.prepared_goal_checks : [];
      for (const node of review.nodes) {
        const task = tasks.get(node.node_id);
        const item = element('article');
        item.append(element('h4', `${node.node_id} · ${titleCase(node.state)}`));
        if (task) {
          item.append(element('p', task.description), element('p', titleCase(task.role)));
          if (task.dependencies.length) {
            item.append(element('p', `Depends on ${task.dependencies.join(', ')}`));
          }
        }
        if (node.proof) {
          const check = checks.find(check => check?.node_id === node.node_id &&
            node.operation_id && check.operation_id === node.operation_id);
          const label = savedGoalLabels.get(check?.verdict);
          if (label) item.append(element('p', label));
          const evidence = element('details');
          evidence.append(element('summary', 'Execution evidence'),
            element('pre', JSON.stringify(node.proof, null, 2)));
          item.append(evidence);
        }
        if (node.operation_id) item.append(element('p', `Operation ${node.operation_id}`));
        const failed = repairFailure(review, node);
        if (failed) {
          item.append(element('p', `Validation attempt ${failed.validation_attempt} failed (exit ${failed.exit_code})`));
        }
        if (activeView.plans.repair_supported === true && canProposeRepair(node, review)) {
          const repair = element('button', 'Prepare repair proposal');
          repair.type = 'button';
          const nodeId = node.node_id;
          repair.addEventListener('click', () => {
            const current = selectedReview();
            const currentNode = current?.nodes.find(row => row.node_id === nodeId);
            if (repair.disabled || blocked || activeView?.plans?.pending ||
                activeView?.plans?.repair_supported !== true || !repairButtons.includes(repair) ||
                signature !== currentReviewSignature() || !canProposeRepair(currentNode, current)) return;
            request({kind: 'propose_repair', plan_id: current.plan_id, node_id: nodeId});
          });
          repairButtons.push(repair);
          item.append(repair);
        }
        children.push(item);
      }
    }
    byId('eva-plan-nodes').replaceChildren(...children);
  }

  function renderBinding() {
    const review = selectedReview();
    const binding = selectedBinding();
    const nodes = review?.nodes.filter(node => node.state === 'ready') ?? [];
    const proposals = activeView?.plans?.proposals ?? [];
    const preparation = activeView?.plans?.preparation_supported === true;
    prepareNode.hidden = !preparation;
    bindingSection.hidden = !review || (!binding && (!nodes.length || (!proposals.length && !preparation)));
    const scope = JSON.stringify([activeView?.scope_revision, review?.plan_id]);
    const signature = JSON.stringify([scope, nodes, proposals]);
    if (signature !== bindingSignature) {
      const [oldNode, oldSuggestion] = [target.value, suggestions.value];
      const resetChoice = scope !== bindingScope;
      bindingScope = scope;
      bindingSignature = signature;
      const options = (select, prompt, rows, value, label, previous) => {
        const placeholder = element('option', prompt);
        placeholder.value = '';
        select.replaceChildren(placeholder, ...rows.map(row => {
          const option = element('option', label(row));
          option.value = value(row);
          return option;
        }));
        select.value = !resetChoice && rows.some(row => value(row) === previous) ? previous : '';
      };
      options(target, 'Choose a node', nodes, node => node.node_id, node => node.node_id, oldNode);
      options(suggestions, 'Choose a suggestion', proposals, row => row.proposal_id, row => row.title, oldSuggestion);
    }
    const proposal = selectedProposal();
    preview.hidden = !proposal || !!binding;
    if (preview.textContent !== (proposal?.text ?? '')) preview.textContent = proposal?.text ?? '';
    boundPanel.hidden = !binding;
    byId('eva-plan-bound-node').textContent = binding ? `Bound to ${binding.node_id}` : '';
    byId('eva-plan-bound-text').textContent = binding?.text ?? '';
  }

  function selectedRetention() {
    const retention = activeView?.plans?.report_retention;
    return retention?.plan_id === selectedReview()?.plan_id ? retention : null;
  }

  function retentionApproval() {
    const approval = selectedRetention()?.approval;
    return approval && /^[0-9a-f]{64}$/.test(approval.report_digest) &&
      /^[0-9a-f]{64}$/.test(approval.retention_digest) ? approval : null;
  }

  function currentRetentionSignature() {
    return JSON.stringify([currentReviewSignature(), selectedRetention()]);
  }

  function renderReportRetention() {
    const signature = currentRetentionSignature();
    if (signature !== retentionSignature) {
      retentionSignature = signature;
      retentionConfirm.checked = false;
    }
    retentionSection.hidden = !selectedRetention();
    const approval = retentionApproval();
    retainedDigest.hidden = !approval;
    const digestText = approval ? `Report SHA-256 ${approval.report_digest}` : '';
    if (retainedDigest.textContent !== digestText) retainedDigest.textContent = digestText;
    retentionConsent.label.hidden = retireRetaining.hidden = !approval;
  }

  function currentRecoveryScope() {
    return activeView?.plans?.plan_recovery
      ? JSON.stringify([activeView.pane, activeView.scope_revision, activeView.plans.project_id]) : null;
  }

  function currentRecoveryReviewSignature() {
    return JSON.stringify([currentRecoveryScope(), selectedReview()]);
  }

  function renderRecovery() {
    const scope = currentRecoveryScope();
    if (scope !== recoveryScope) {
      recoveryScope = scope;
      recoveryCode.value = '';
      recoveryOffer.control.value = '';
    }
    recoveryReviewSignature = currentRecoveryReviewSignature();
    recoverySection.hidden = !scope;
    const offer = activeView?.plans?.plan_recovery?.offer;
    const offerKey = JSON.stringify([offer?.plan_id, offer?.code]);
    if (offerKey !== recoveryOfferKey) {
      recoveryOfferKey = offerKey;
      recoveryOfferScope = scope;
    }
    const code = scope && recoveryOfferScope === scope && offer?.plan_id === selectedReview()?.plan_id &&
      /^[0-9a-f]{32}$/.test(offer?.code) ? offer.code : '';
    if (recoveryOffer.control.value !== code) recoveryOffer.control.value = code;
    recoveryOffer.label.hidden = !code;
  }

  function currentReportScope() {
    return activeView?.plans?.retained_reports
      ? JSON.stringify([activeView.pane, activeView.scope_revision, activeView.plans.project_id]) : null;
  }

  function selectedRetainedReport() {
    return activeView?.plans?.retained_reports?.rows.find(row => row.plan_id === reportList.value);
  }

  function currentReportProcedure() {
    const row = selectedRetainedReport();
    const report = activeView?.plans?.retained_reports?.report;
    return reportScope && reportScope === currentReportScope() && row?.available &&
      requestedReportId === selectedReportId && selectedReportId === row.plan_id &&
      report?.plan_id === row.plan_id && report.text && report.procedure_digest === row.report_digest &&
      /^[0-9a-f]{64}$/.test(report.procedure_digest) ? report : null;
  }

  function releaseApproval() {
    const reports = activeView?.plans?.retained_reports;
    const row = selectedRetainedReport();
    const approval = reports?.release_approval;
    return reports?.release_supported === true && row && approval?.plan_id === row.plan_id &&
      approval.report_digest === row.report_digest && /^[0-9a-f]{64}$/.test(approval.report_digest) &&
      /^[0-9a-f]{64}$/.test(approval.release_digest) ? approval : null;
  }

  function currentReleaseSignature() {
    const reports = activeView?.plans?.retained_reports;
    return JSON.stringify([currentReportScope(), reports?.release_supported === true,
      selectedRetainedReport(), reports?.release_approval]);
  }

  function renderReportRelease() {
    const signature = currentReleaseSignature();
    if (signature !== releaseSignature) {
      releaseSignature = signature;
      releaseConfirm.checked = false;
    }
    releaseSection.hidden = activeView?.plans?.retained_reports?.release_supported !== true;
    const approval = releaseApproval();
    releaseDigest.hidden = !approval;
    const text = approval ? `Report SHA-256 ${approval.report_digest}` : '';
    if (releaseDigest.textContent !== text) releaseDigest.textContent = text;
    releaseConsent.label.hidden = releaseReport.hidden = !approval;
  }

  function currentReportRecoveryScope() {
    return activeView?.plans?.retained_reports?.recovery_supported === true ? currentReportScope() : null;
  }

  function currentReportRecoverySignature() {
    return JSON.stringify([currentReportRecoveryScope(),
      activeView?.plans?.retained_reports?.loaded === true, selectedRetainedReport()]);
  }

  function renderReportRecovery() {
    const reports = activeView?.plans?.retained_reports;
    const scope = currentReportRecoveryScope();
    if (scope !== reportRecoveryScope) {
      reportRecoveryScope = scope;
      reportRecoveryCode.value = '';
      reportRecoveryOffer.control.value = '';
    }
    reportRecoverySignature = currentReportRecoverySignature();
    reportRecoverySection.hidden = !scope;
    const offer = reports?.recovery_offer;
    const offerKey = JSON.stringify([offer?.plan_id, offer?.report_digest, offer?.code]);
    if (offerKey !== reportRecoveryOfferKey) {
      reportRecoveryOfferKey = offerKey;
      reportRecoveryOfferScope = scope;
    }
    const row = selectedRetainedReport();
    const code = scope && reportRecoveryOfferScope === scope && offer?.plan_id === row?.plan_id &&
      offer?.report_digest === row?.report_digest && /^[0-9a-f]{64}$/.test(offer?.report_digest) &&
      /^[0-9a-f]{32}$/.test(offer?.code) ? offer.code : '';
    if (reportRecoveryOffer.control.value !== code) reportRecoveryOffer.control.value = code;
    reportRecoveryOffer.label.hidden = !code;
    reportRecoveryDigest.hidden = !code;
    const digestText = code ? `Report SHA-256 ${offer.report_digest}` : '';
    if (reportRecoveryDigest.textContent !== digestText) reportRecoveryDigest.textContent = digestText;
    if (reports?.status !== lastReportRecoveryStatus && reports?.status === 'Report access recovered in this pane.') {
      reportRecoveryCode.value = '';
    }
    lastReportRecoveryStatus = reports?.status;
  }

  function renderReports() {
    const reports = activeView?.plans?.retained_reports;
    const scope = currentReportScope();
    if (scope !== reportScope) {
      reportScope = scope;
      selectedReportId = '';
      requestedReportId = null;
      reportRowsSignature = null;
      reportText.textContent = '';
    }
    reportsSection.hidden = !reports;
    const rows = reports?.rows ?? [];
    const releaseSupported = reports?.release_supported === true;
    const recoverySupported = reports?.recovery_supported === true;
    const signature = JSON.stringify([rows, releaseSupported, recoverySupported]);
    if (signature !== reportRowsSignature) {
      reportRowsSignature = signature;
      const placeholder = element('option', 'Choose a report');
      placeholder.value = '';
      reportList.replaceChildren(placeholder, ...rows.map(row => {
        const option = element('option', row.available ? row.label : `Unavailable · ${row.plan_id}`);
        option.value = row.plan_id;
        option.disabled = !row.available && !releaseSupported && !recoverySupported;
        return option;
      }));
      if (!rows.some(row => row.plan_id === selectedReportId && (row.available || releaseSupported || recoverySupported))) {
        selectedReportId = '';
        requestedReportId = null;
      }
      reportList.value = selectedReportId;
    }
    const report = reports?.report;
    const text = selectedRetainedReport()?.available && requestedReportId === selectedReportId && report?.plan_id === selectedReportId
      ? report.text : '';
    if (reportText.textContent !== text) reportText.textContent = text;
    reportText.hidden = !text;
    reviewReportProcedure.hidden = !currentReportProcedure();
    const status = reports?.status || (reports?.loaded && !rows.length
      ? 'No retained reports in this pane.' : '');
    if (reportStatus.textContent !== status) reportStatus.textContent = status;
    renderReportRelease();
    renderReportRecovery();
  }

  function update(view, busy) {
    const previousStatus = lastPlansStatus;
    lastPlansStatus = view?.plans?.status;
    activeView = view;
    blocked = busy;
    const plans = view?.plans;
    const key = plans ? JSON.stringify([view.pane, plans.project_id]) : null;
    root.hidden = !plans;
    if (key !== projectKey) {
      projectKey = key;
      savedId = null;
      selectedId = '';
      resetDraft();
    }
    if (view?.scope_revision !== revision) {
      revision = view?.scope_revision;
      confirm.checked = false;
      destination.value = '';
      transferCode.value = '';
    }
    if (address.value !== (plans?.receiver_address ?? '')) address.value = plans?.receiver_address ?? '';
    if (plans?.status !== previousStatus && plans?.status === 'Plan claimed. Review it in this pane.') {
      transferCode.value = '';
    }
    if (plans?.status !== previousStatus && plans?.status === 'Plan control recovered in this pane.') {
      recoveryCode.value = '';
    }
    const rows = plans?.rows ?? [];
    const signature = JSON.stringify(rows);
    const saved = plans?.saved_plan ?? null;
    if (saved && saved !== savedId) {
      selectedId = saved;
      resetDraft();
    }
    if (signature !== rowsSignature || saved !== savedId) {
      rowsSignature = signature;
      savedId = saved;
      list.replaceChildren(...rows.map(row => {
        const option = element('option', `${row.label} · ${titleCase(row.state)}`);
        option.value = row.plan_id;
        return option;
      }));
      if (rows.some(row => row.plan_id === selectedId)) list.value = selectedId;
    }
    const status = plans?.status || (plans?.loaded && !rows.length ? 'No saved plans in this project.' : '');
    if (byId('eva-plans-status').textContent !== status) byId('eva-plans-status').textContent = status;
    renderEvaDraft();
    renderReview();
    renderBinding();
    renderReportRetention();
    renderReports();
    renderRecovery();
    controls();
  }

  createRecovery.addEventListener('click', () => {
    const review = selectedReview();
    if (createRecovery.disabled || blocked || activeView?.plans?.pending || !review ||
        !recoveryScope || recoveryScope !== currentRecoveryScope() ||
        recoveryReviewSignature !== currentRecoveryReviewSignature()) return;
    request({kind: 'export_recovery', plan_id: review.plan_id});
  });
  cancelRecovery.addEventListener('click', () => {
    const review = selectedReview();
    if (cancelRecovery.disabled || blocked || activeView?.plans?.pending || !review ||
        !recoveryScope || recoveryScope !== currentRecoveryScope() ||
        recoveryReviewSignature !== currentRecoveryReviewSignature()) return;
    request({kind: 'cancel_recovery', plan_id: review.plan_id});
  });
  recoveryCode.addEventListener('input', controls);
  claimRecovery.addEventListener('click', () => {
    if (claimRecovery.disabled || blocked || activeView?.plans?.pending || !recoveryScope ||
        recoveryScope !== currentRecoveryScope() || !/^[0-9a-f]{32}$/.test(recoveryCode.value)) return;
    request({kind: 'claim_recovery', code: recoveryCode.value});
  });

  sealReport.addEventListener('click', () => {
    const retention = selectedRetention();
    if (sealReport.disabled || blocked || activeView?.plans?.pending || retention?.can_seal !== true ||
        retentionSignature !== currentRetentionSignature()) return;
    retentionConfirm.checked = false;
    controls();
    request({kind: 'seal_report', plan_id: retention.plan_id});
  });
  previewRetention.addEventListener('click', () => {
    const retention = selectedRetention();
    if (previewRetention.disabled || blocked || activeView?.plans?.pending || retention?.can_preview !== true ||
        retentionSignature !== currentRetentionSignature()) return;
    retentionConfirm.checked = false;
    controls();
    request({kind: 'preview_report_retention', plan_id: retention.plan_id});
  });
  retentionConfirm.addEventListener('change', () => {
    renderReportRetention();
    controls();
  });
  retireRetaining.addEventListener('click', () => {
    const retention = selectedRetention();
    const approval = retentionApproval();
    if (retireRetaining.disabled || blocked || activeView?.plans?.pending ||
        !retentionConfirm.checked || !retention || !approval ||
        retentionSignature !== currentRetentionSignature()) return;
    retentionConfirm.checked = false;
    controls();
    request({kind: 'retire_retaining_report', plan_id: retention.plan_id,
      retention_digest: approval.retention_digest});
  });

  exportReportRecovery.addEventListener('click', () => {
    const row = selectedRetainedReport();
    if (exportReportRecovery.disabled || blocked || activeView?.plans?.pending || !row ||
        !reportRecoveryScope || reportRecoveryScope !== currentReportRecoveryScope() ||
        reportRecoverySignature !== currentReportRecoverySignature()) return;
    request({kind: 'export_report_recovery', plan_id: row.plan_id});
  });
  cancelReportRecovery.addEventListener('click', () => {
    const row = selectedRetainedReport();
    if (cancelReportRecovery.disabled || blocked || activeView?.plans?.pending || !row ||
        !reportRecoveryScope || reportRecoveryScope !== currentReportRecoveryScope() ||
        reportRecoverySignature !== currentReportRecoverySignature()) return;
    request({kind: 'cancel_report_recovery', plan_id: row.plan_id});
  });
  reportRecoveryCode.addEventListener('input', controls);
  claimReportRecovery.addEventListener('click', () => {
    if (claimReportRecovery.disabled || blocked || activeView?.plans?.pending || !reportRecoveryScope ||
        reportRecoveryScope !== currentReportRecoveryScope() || !/^[0-9a-f]{32}$/.test(reportRecoveryCode.value)) return;
    request({kind: 'claim_report_recovery', code: reportRecoveryCode.value});
  });

  previewRelease.addEventListener('click', () => {
    const reports = activeView?.plans?.retained_reports;
    const row = selectedRetainedReport();
    if (previewRelease.disabled || blocked || activeView?.plans?.pending || !row ||
        reports?.release_supported !== true || releaseSignature !== currentReleaseSignature()) return;
    releaseConfirm.checked = false;
    controls();
    request({kind: 'preview_report_release', plan_id: row.plan_id});
  });
  releaseConfirm.addEventListener('change', () => {
    renderReportRelease();
    controls();
  });
  releaseReport.addEventListener('click', () => {
    const approval = releaseApproval();
    if (releaseReport.disabled || blocked || activeView?.plans?.pending || !releaseConfirm.checked ||
        !approval || releaseSignature !== currentReleaseSignature()) return;
    releaseConfirm.checked = false;
    controls();
    request({kind: 'release_report', plan_id: approval.plan_id, release_digest: approval.release_digest});
  });

  reportRefresh.addEventListener('click', () => {
    if (reportRefresh.disabled || !reportScope || reportScope !== currentReportScope()) return;
    requestedReportId = null;
    renderReports();
    request({kind: 'list_reports'});
  });
  reportList.addEventListener('change', () => {
    selectedReportId = reportList.value;
    requestedReportId = null;
    renderReports();
    controls();
  });
  reportRead.addEventListener('click', () => {
    const row = activeView?.plans?.retained_reports?.rows.find(report => report.plan_id === reportList.value);
    if (reportRead.disabled || !row?.available || !reportScope ||
        reportScope !== currentReportScope()) return;
    requestedReportId = row.plan_id;
    renderReports();
    request({kind: 'read_report', plan_id: row.plan_id});
  });
  reviewReportProcedure.addEventListener('click', () => {
    const report = currentReportProcedure();
    if (reviewReportProcedure.disabled || blocked || activeView?.plans?.pending || !report) return;
    request({kind: 'review_report_procedure', plan_id: report.plan_id, report_digest: report.procedure_digest});
  });

  root.addEventListener('toggle', () => {
    if (!root.open) {
      confirm.checked = retentionConfirm.checked = releaseConfirm.checked = false;
      controls();
    } else if (!refresh.disabled && !activeView.plans.loaded) {
      request({kind: 'catalog'});
    }
  });
  refresh.addEventListener('click', () => {
    if (!refresh.disabled) request({kind: 'catalog'});
  });
  list.addEventListener('change', () => {
    selectedId = list.value;
    confirm.checked = false;
    renderReview();
    renderBinding();
    renderReportRetention();
    renderRecovery();
    controls();
  });
  reviewButton.addEventListener('click', () => {
    if (!reviewButton.disabled) request({kind: 'review', plan_id: list.value});
  });
  target.addEventListener('change', controls);
  suggestions.addEventListener('change', () => {
    renderBinding();
    controls();
  });
  prepareNode.addEventListener('click', () => {
    controls();
    const review = selectedReview();
    if (prepareNode.disabled || prepareNode.hidden || !review ||
        !review.nodes.some(node => node.node_id === target.value && node.state === 'ready')) return;
    request({kind: 'prepare_node', plan_id: review.plan_id, node_id: target.value});
  });
  bind.addEventListener('click', () => {
    const proposal = selectedProposal();
    const review = selectedReview();
    if (bind.disabled || !proposal || !review) return;
    request({kind: 'bind', plan_id: review.plan_id, node_id: target.value,
      proposal_id: proposal.proposal_id, proposal_digest: proposal.digest});
  });
  approve.addEventListener('click', () => {
    const binding = selectedBinding();
    if (approve.disabled || !binding) return;
    request({kind: 'approve', selection_id: binding.selection_id});
  });
  destination.addEventListener('input', controls);
  transferCode.addEventListener('input', controls);
  exportPlan.addEventListener('click', () => {
    const review = selectedReview();
    if (!exportPlan.disabled && review) {
      request({kind: 'export', plan_id: review.plan_id, receiver_address: destination.value});
    }
  });
  claimPlan.addEventListener('click', () => {
    if (!claimPlan.disabled) request({kind: 'claim', code: transferCode.value});
  });
  confirm.addEventListener('change', controls);
  retire.addEventListener('click', () => {
    const review = selectedReview();
    if (retire.disabled || !review?.retirement_digest) return;
    confirm.checked = false;
    controls();
    request({kind: 'retire', plan_id: review.plan_id, digest: review.retirement_digest});
  });
  evaGoal.addEventListener('input', controls);
  evaRequest.addEventListener('click', () => {
    if (evaRequest.disabled || !goalValid() || evaScope !== draftScope()) return;
    const scope = evaScope;
    evaRequested = true; evaSubmitted = evaSignature; controls();
    Promise.resolve(act({operation: 'draft_plan', scope_revision: activeView.scope_revision, goal: evaGoal.value.trim()}))
      .catch(() => { if (evaScope === scope) { evaRequested = false; controls(); evaStatus.textContent = 'Eva did not confirm the draft request.'; } });
  });
  evaLoad.addEventListener('click', () => {
    if (evaLoad.disabled || !evaTasks || evaScope !== draftScope() || evaSignature !== JSON.stringify(activeView?.plan_draft)) return;
    const existing = draftTasks.filter(task => task.id.value.trim() || task.description.value.trim() || task.dependencies.value.trim() || task.role.value !== 'coding');
    const ids = new Set(existing.map(task => task.id.value.trim()));
    if (existing.length + evaTasks.length > TASK_LIMIT || evaTasks.some(task => ids.has(task.id))) {
      byId('eva-plan-author-status').textContent = 'Keep or edit existing tasks first: IDs must be unique and the plan can contain at most 32 tasks.'; return;
    }
    for (const task of draftTasks.filter(task => !existing.includes(task))) task.fields.remove();
    draftTasks = existing;
    for (const value of evaTasks) {
      const row = addTask(); row.id.value = value.id; row.role.value = value.role;
      row.description.value = value.description; row.dependencies.value = value.dependencies.join(', ');
    }
    byId('eva-plan-author-status').textContent = 'Draft loaded. Review all tasks and save explicitly.'; controls();
  });
  add.addEventListener('click', () => {
    if (add.disabled) return;
    const task = addTask();
    controls();
    task.id.focus();
  });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (save.disabled) return;
    const tasks = draftTasks.map(task => ({
      id: task.id.value.trim(), role: task.role.value, description: task.description.value.trim(),
      dependencies: task.dependencies.value.split(',').map(id => id.trim()).filter(Boolean),
    }));
    if (tasks.some(task => !task.id || !task.description) || new Set(tasks.map(task => task.id)).size !== tasks.length) {
      byId('eva-plan-author-status').textContent = 'Give each task a unique ID and a goal.';
      return;
    }
    byId('eva-plan-author-status').textContent = '';
    request({kind: 'create', tasks});
  });

  return {update, close() {
    root.open = false;
    confirm.checked = retentionConfirm.checked = releaseConfirm.checked = false;
    controls();
  }};
}
