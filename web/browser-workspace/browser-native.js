const encoder = new TextEncoder();
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const uint = value => Number.isInteger(value) && value > 0 && value <= 0xffffffff;
const revision = value => typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) <= 18446744073709551615n;
const bounded = (value, size) => typeof value === 'string' && encoder.encode(value).length <= size;
const token = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
export function validateBrowserNative(task, previous = null) {
  const caps = {title: 256, provider: 64, status: 64, project: 256, branch: 256, output: 32768};
  if (!task || !uuid(task.runtime_epoch) || !revision(task.revision) ||
      !Object.entries(caps).every(([key, size]) => bounded(task[key], size)) ||
      !['truncated', 'can_prompt', 'approvals_truncated'].every(key => typeof task[key] === 'boolean') ||
      !Array.isArray(task.approvals) || task.approvals.length > 16) throw Error('Invalid native task snapshot.');
  const ids = new Set();
  for (const approval of task.approvals) {
    if (!approval || !uuid(approval.id) || ids.has(approval.id) || !bounded(approval.kind, 64) || !bounded(approval.summary, 2048))
      throw Error('Invalid pending approval.');
    ids.add(approval.id);
  }
  if (previous && (task.runtime_epoch !== previous.runtime_epoch || BigInt(task.revision) < BigInt(previous.revision)))
    throw Error('Stale or foreign native task snapshot.');
  return task;
}

const exactKeys = (value, fields) => value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const optionalText = (value, limit) => value === null || bounded(value, limit);

export function validateBrowserApprovalReview(value, task, request) {
  if (!exactKeys(value, ['id', 'revision', 'kind', 'command', 'cwd', 'reason', 'files', 'complete', 'digest']) ||
      !uuid(value.id) || !revision(value.revision) || !['Command', 'File change'].includes(value.kind) ||
      request?.operation !== 'review_approval' || request.approval_id !== value.id ||
      request.revision !== value.revision || task?.revision !== value.revision ||
      !Array.isArray(task.approvals) || !task.approvals.some(item => item.id === value.id && item.kind === value.kind) ||
      !optionalText(value.command, 8192) || !optionalText(value.cwd, 4096) || !optionalText(value.reason, 4096) ||
      !Array.isArray(value.files) || value.files.length > 16 || typeof value.complete !== 'boolean' ||
      (value.complete ? typeof value.digest !== 'string' || !/^[0-9a-f]{64}$/.test(value.digest) : value.digest !== null)) {
    throw Error('Invalid or stale native approval review.');
  }
  for (const file of value.files) {
    if (!exactKeys(file, ['path', 'kind', 'diff', 'move_path']) || !bounded(file.path, 2048) ||
        !bounded(file.kind, 64) || !bounded(file.diff, 8192) || !optionalText(file.move_path, 2048)) {
      throw Error('Invalid native approval file review.');
    }
  }
  return value;
}

export function installBrowserNative(document, {grant, request, unauthorized, discard, projectMode = false, changed = () => {}}) {
  const get = id => document.getElementById(`browser-native-${id}`);
  const panel = get('panel'), attach = get('attach'), detach = get('detach'), status = get('status');
  const text = get('follow-up'), consent = get('consent'), send = get('send'), approvals = get('approvals');
  let active = null, opening = false, closing = false, enabled = true, timer = null, generation = 0;
  let selection = null;
  let approvalButtons = [];
  const approvalDetails = new Map();
  const listeners = [];
  function listen(target, type, callback) {
    if (!target?.addEventListener) return;
    target.addEventListener(type, callback); listeners.push(() => target.removeEventListener(type, callback));
  }
  function say(message) { status.textContent = message; }
  function controls(force = false) {
    if (!enabled && !force) return;
    attach.disabled = !enabled || opening || closing || !!active || projectMode;
    detach.disabled = !active;
    text.disabled = !active?.task.can_prompt || !!active?.mutating;
    consent.disabled = text.disabled || !text.value.trim() || encoder.encode(text.value).length > 16384;
    send.disabled = consent.disabled || !consent.checked;
    for (const button of approvalButtons) button.disabled = !active || !!active.mutating;
    changed();
  }
  function clear() {
    clearTimeout(timer); timer = null;
    text.value = ''; consent.checked = false; approvals.replaceChildren(); approvalButtons = [];
    approvalDetails.clear();
    for (const id of ['title', 'provider', 'project', 'branch', 'output', 'revision', 'truncation']) get(id).textContent = '';
    selection = null;
    get('selection').textContent = ''; get('selection').hidden = true;
  }
  async function post(path, body) {
    const response = await request(path, {method: 'POST', headers: {'Content-Type': 'application/json',
      'X-Aether-Native-Grant': grant}, body: JSON.stringify(body)});
    if (response.status === 401) { reset(); unauthorized(); throw Error('Session expired.'); }
    if (response.status === 403) { reset(); discard(); throw Error('Native access expired.'); }
    if (!response.ok) throw Error('Native task request was not confirmed.');
    return response.json();
  }
  function operate(view, operation) {
    if (!uint(view.sequence + 1)) throw Error('Native view sequence exhausted.');
    return post('/api/native/operation', {view: view.id, sequence: ++view.sequence, ...operation});
  }
  function release(view) {
    if (view.releasing) return;
    view.releasing = true;
    void view.chain.then(() => operate(view, {operation: 'detach'})).catch(() => {});
  }
  function retire(view, message) {
    if (active !== view) return;
    active = null; generation++; clear(); controls(); say(message); release(view);
  }
  function render(view, value) {
    const task = validateBrowserNative(value, view.task);
    const changed = !view.task || task.revision !== view.task.revision;
    view.task = task;
    if (changed) consent.checked = false;
    for (const id of ['title', 'provider', 'project', 'branch', 'output', 'revision']) get(id).textContent = task[id];
    get('truncation').textContent = [task.truncated ? 'Output is truncated.' : '',
      task.approvals_truncated ? 'Some pending approval information is truncated.' : ''].filter(Boolean).join(' ');
    if (changed) {
      approvals.replaceChildren(); approvalButtons = []; approvalDetails.clear();
      for (const item of task.approvals) {
        const card = document.createElement('article');
        const title = document.createElement('h3'); title.textContent = item.kind;
        const summary = document.createElement('pre'); summary.textContent = item.summary;
        const decline = document.createElement('button'); decline.type = 'button'; decline.textContent = 'Decline request';
        decline.dataset.approvalId = item.id;
        decline.addEventListener('click', () => void action(view, {operation: 'decline', revision: task.revision, approval_id: item.id}));
        const review = document.createElement('button'); review.type = 'button'; review.textContent = 'Review request';
        review.className = 'browser-native-review-approval'; review.dataset.reviewApprovalId = item.id;
        const details = document.createElement('div'); details.className = 'native-approval-details'; details.hidden = true;
        approvalDetails.set(item.id, details);
        review.addEventListener('click', () => {
          if (review.disabled || active !== view || view.task.revision !== task.revision ||
              !view.task.approvals.some(current => current.id === item.id)) return;
          details.replaceChildren(); details.hidden = true;
          void action(view, {operation: 'review_approval', revision: task.revision, approval_id: item.id});
        });
        approvalButtons.push(decline, review);
        card.append(title, summary, decline, review, details); approvals.append(card);
      }
    }
    controls(); say(task.status);
  }
  function renderApprovalReview(approval) {
    const details = approvalDetails.get(approval.id);
    if (!details) throw Error('The native approval card changed.');
    const content = [];
    function line(tag, text) {
      const node = document.createElement(tag); node.textContent = text; content.push(node);
    }
    line('p', approval.complete ? 'Complete request details' : 'Request details are incomplete or sanitized.');
    if (approval.complete) line('p', `Review SHA-256 ${approval.digest}`);
    for (const [label, value] of [['Command', approval.command], ['Directory', approval.cwd], ['Reason', approval.reason]]) {
      if (value !== null) { line('h4', label); line('pre', value); }
    }
    for (const file of approval.files) {
      line('h4', file.path); line('p', file.kind);
      if (file.move_path !== null) line('p', `Rename target ${file.move_path}`);
      line('pre', file.diff);
    }
    details.replaceChildren(...content); details.hidden = false;
  }

  function enqueue(view, operation) {
    if (active !== view) return Promise.resolve();
    if (view.pending >= 8) { retire(view, 'Native request queue is full. Attach again to inspect the task.'); return Promise.resolve(); }
    view.pending++;
    const next = view.chain.then(async () => {
      if (active !== view) return;
      const result = await operate(view, operation);
      if (active !== view) return;
      if (operation.operation === 'review_approval' && result?.kind === 'approval_review') {
        if (!exactKeys(result, ['kind', 'approval'])) throw Error('Invalid native approval review reply.');
        renderApprovalReview(validateBrowserApprovalReview(result.approval, view.task, operation));
      } else {
        if (result?.kind !== 'snapshot') throw Error('Invalid native task reply.');
        render(view, result.task);
      }
    });
    view.chain = next.catch(() => retire(view, 'Request was not confirmed and will not be repeated. Attach again to inspect the task.'));
    return next.finally(() => { view.pending--; });
  }
  async function action(view, operation) {
    if (active !== view) return;
    const mutation = operation.operation !== 'poll';
    if (mutation && view.mutating) return;
    if (mutation) { view.mutating = true; consent.checked = false; }
    controls();
    try { await enqueue(view, operation); } catch { /* Chain failure retires before later dispatch. */ }
    finally { if (mutation) { view.mutating = false; if (active === view) controls(); } }
  }
  async function poll(view) {
    if (active !== view || document.hidden) return;
    await action(view, {operation: 'poll'});
    if (active === view) timer = setTimeout(() => void poll(view), 750);
  }
  async function open() {
    if (!enabled || opening || closing || active || document.hidden || projectMode && !selection) return;
    opening = true; const attempt = ++generation; controls(); say('Requesting the running Agent control lease…');
    let view;
    try {
      const result = await post('/api/native/attach', selection ?? {});
      if (typeof result?.view !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(result.view)) throw Error('Invalid native lease.');
      view = {id: result.view, sequence: 0, task: null, chain: Promise.resolve(), pending: 0};
      if (!enabled || attempt !== generation || document.hidden) { release(view); return; }
      active = view; render(view, result.task); timer = setTimeout(() => void poll(view), 750);
    } catch {
      if (active === view && view) retire(view, 'Could not attach the selected Agent. Release control on the host and try again.');
      else if (view) release(view);
      if (enabled && attempt === generation) {
        clear(); say('Could not attach the selected Agent. Release control on the host and try again.');
      }
    } finally { opening = false; controls(); }
  }
  async function close() {
    const view = active; if (!view) return;
    active = null; closing = true; view.releasing = true; generation++; clear(); controls();
    try {
      const result = await view.chain.then(() => operate(view, {operation: 'detach'}));
      if (result?.kind !== 'receipt') throw Error('Invalid detach reply.');
      if (enabled) say('Detached. The Agent continues on the host.');
    } catch { if (enabled) say('Detach was not confirmed. Control expires on the host after the lease timeout.'); }
    finally { closing = false; controls(); }
  }
  function reset() {
    if (!enabled) return;
    enabled = false; generation++; const view = active; active = null; clear(); controls(true); panel.hidden = true;
    for (const remove of listeners.splice(0)) remove();
    if (view) release(view);
  }
  listen(attach, 'click', open); listen(detach, 'click', close);
  listen(get('discard'), 'click', () => { reset(); discard(); });
  listen(text, 'input', () => { consent.checked = false; controls(); });
  listen(consent, 'change', controls);
  listen(send, 'click', () => {
    const view = active;
    if (!view?.task.can_prompt || view.mutating || !consent.checked || !text.value.trim() || encoder.encode(text.value).length > 16384) return;
    const message = text.value, reviewed = view.task.revision;
    text.value = ''; consent.checked = false;
    void action(view, {operation: 'follow_up', revision: reviewed, text: message, consent: true});
  });
  listen(document, 'visibilitychange', () => {
    if (!document.hidden) return;
    if (active) retire(active, 'Agent control released when this tab became inactive. Attach again to continue.');
    else if (opening) { generation++; clear(); controls(); say('Agent attachment cancelled when this tab became inactive.'); }
  });
  listen(document.defaultView, 'pagehide', reset);
  panel.hidden = false; clear(); controls(); say('Attach to the one running Agent authorized by the host.');
  attach.hidden = projectMode;
  get('help').textContent = projectMode ? 'Choose a running Agent from the reviewed project.'
    : 'Continue the running Agent selected by the host. Review or decline pending requests and send a follow-up when the Agent is ready.';
  if (projectMode) say('Review the project and choose a running Agent.');
  return {
    reset, isEnabled: () => enabled, isAttached: () => active !== null || opening || closing,
    detach: close,
    async continueProject(target, label) {
      if (!projectMode || !enabled || opening || closing || active || document.hidden ||
          !token(target?.review) || !token(target?.selector)) return false;
      selection = {review: target.review, selector: target.selector};
      get('selection').textContent = label; get('selection').hidden = false;
      await open();
      return active !== null;
    },
  };
}
