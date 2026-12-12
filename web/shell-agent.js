// Native code owns the conversation and the exact proposal awaiting review.
// The webview keeps unsent edits only while the same attachment is active.
export function installShellAgent(document, {invoke, getOwner, copy, focusTerminal, matchesToggle}) {
  const dialog = document.querySelector('#shell-agent');
  const get = id => document.querySelector('#shell-agent-' + id);
  const input = get('input'), draft = get('draft'), feedback = get('feedback');
  const turns = get('turns'), status = get('status'), risk = get('risk');
  let owner = null, view = null, visible = false, request = 0, busy = '', poll, inspectTimer;
  let inspection = 0, checked = null, composing = false, copying = false;

  function call(target, source, kind, fields = {}) {
    const action = kind === 'open' ? {kind} : {kind,task:source.task,version:source.version,...fields};
    return invoke('shell_agent',{owner:target,action});
  }
  function current(id) {
    return request === id && dialog.open && owner === getOwner();
  }
  function message(text, error = false) {
    if (status.textContent !== (text || '')) status.textContent = text || '';
    status.classList.toggle('agent-error',error);
  }
  function controls() {
    const phase = visible && view.phase;
    const pending = phase === 'pending', reviewing = phase === 'review';
    const writing = phase === 'ready' || phase === 'completed';
    const locked = Boolean(busy) && busy !== 'refresh';
    const validated = reviewing && checked === draft.value;
    get('reset').disabled = !visible || locked || (pending && (!!poll || busy === 'refresh'));
    get('stop').hidden = !pending;
    get('stop').disabled = locked;
    get('review').hidden = !reviewing;
    get('composer').hidden = get('send').hidden = !writing;
    get('retry').hidden = !view?.retry || !writing;
    input.disabled = locked || !view?.provider;
    get('send').disabled = !writing || input.disabled || !input.value.trim();
    get('retry').disabled = locked || !view?.provider;
    feedback.disabled = locked || !view?.provider;
    get('reject').disabled = !reviewing || feedback.disabled;
    draft.disabled = locked;
    get('copy').disabled = !validated || locked || copying || !copy;
    get('insert').disabled = !validated || locked || !!view?.proposal?.stale;
  }

  function transcript(entries) {
    const labels = {user:'You',assistant:'Shell Agent',command:'Proposed command',error:'Error'};
    const states = {pending:'Awaiting review',rejected:'Rejected',inserted:'Sent to prompt for review'};
    turns.hidden = entries.length === 0;
    turns.replaceChildren(...entries.map(turn => {
      const article = document.createElement('article');
      const label = document.createElement('strong'), body = document.createElement('div');
      article.dataset.role = turn.role;
      label.textContent = [labels[turn.role],states[turn.status]].filter(Boolean).join(' · ');
      body.dir = turn.role === 'command' ? 'ltr' : 'auto';
      body.textContent = turn.text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g,'\ufffd');
      article.append(label,body);
      return article;
    }));
    turns.scrollTop = turns.scrollHeight;
  }
  function showRisk(reason) {
    risk.textContent = reason ? 'Potentially destructive command · ' + reason : '';
  }
  function inspect() {
    clearTimeout(inspectTimer);
    const token = ++inspection, text = draft.value, id = request;
    checked = null;
    showRisk(null);
    if (text.trim() && text === view?.proposal?.command) {
      checked = text;
      showRisk(view.proposal.risk);
    } else if (text.trim() && view?.phase === 'review' && !composing) {
      risk.textContent = 'Checking command…';
      const active = () => current(id) && token === inspection && draft.value === text;
      inspectTimer = setTimeout(async () => {
        if (!active()) return;
        try {
          const result = await call(owner,view,'inspect',{draft:text});
          if (!active()) return;
          checked = text;
          showRisk(result.risk);
        } catch (error) {
          if (active()) risk.textContent = String(error?.message ?? error);
        }
        if (active()) controls();
      },180);
    }
    controls();
  }
  function remember(next, kind) {
    const previous = view;
    view = next;
    if (kind === 'send' || kind === 'reset' || previous?.task !== next.task) input.value = '';
    if (next.phase !== 'review' || previous?.task !== next.task || previous?.version !== next.version) {
      draft.value = next.proposal?.command ?? '';
      feedback.value = '';
      checked = null;
      showRisk(null);
    }
  }
  function render(next, kind) {
    const previous = view;
    remember(next,kind);
    visible = true;
    get('provider').textContent = next.provider || 'No provider configured';
    get('progress').textContent = 'Turns ' + next.used + ' / ' + next.limit;
    const pending = next.phase === 'pending';
    if (kind !== 'refresh' || !pending || previous?.version !== next.version) transcript(next.turns);
    const hints = {pending:'Waiting for the provider…',completed:'Task complete. Send a follow-up or start a new task.',
      limit:'Turn limit reached. Start a new task to continue.'};
    message(next.message || (!next.provider ? 'Configure AETHER_AI_PROVIDER to send a message.' : hints[next.phase]));
    if (pending) poll = setTimeout(() => run('refresh'),350);
    if (next.phase === 'review') inspect();
    else controls();
    if (kind === 'refresh' && pending) return;
    if (next.phase === 'review') draft.focus();
    else if (!get('composer').hidden && !input.disabled) input.focus();
    else if (pending) get('stop').focus();
    else get('reset').focus();
  }

  // Stop a request even when its pending receipt arrives just after dismissal.
  // A retired attachment must never reopen or replace the active panel.
  async function retire(target, source, kind) {
    try {
      const result = await call(target,source,kind);
      if (kind === 'stop' && !dialog.open && target === owner && source === view) remember(result,kind);
    } catch { /* Reopening always obtains a fresh native view. */ }
  }
  async function run(kind, fields) {
    if (!dialog.open || !owner || owner !== getOwner()) return;
    if (busy && !(kind === 'stop' && busy === 'refresh')) return;
    clearTimeout(poll);
    poll = null;
    const id = ++request, target = owner, source = view;
    busy = kind;
    copying = false;
    controls();
    if (kind === 'open') message('Opening Shell Agent…');
    try {
      const next = await call(target,source,kind,fields);
      if (!current(id)) {
        if (owner !== target && next.task !== source?.task) void retire(target,next,'discard');
        else if (!dialog.open && owner === target && request === id + 1 && kind !== 'refresh') {
          // Keep the task identity for a later owner change even when Open
          // returned only after Escape. Do not repaint the hidden dialog.
          remember(next,kind);
          if (next.phase === 'pending') void retire(target,next,'stop');
        }
        return;
      }
      busy = '';
      if (kind === 'insert') {
        remember(next,kind);
        close();
        return;
      }
      render(next,kind);
    } catch (error) {
      if (!current(id)) return;
      busy = '';
      message(String(error?.message ?? error),true);
      if (visible && view?.phase === 'review' && checked !== draft.value) inspect();
      else controls();
    }
  }
  function dismiss() {
    ++request;
    ++inspection;
    clearTimeout(inspectTimer);
    clearTimeout(poll);
    poll = null;
    busy = '';
    visible = composing = copying = false;
    if (dialog.open) dialog.close();
    get('provider').textContent = get('progress').textContent = '';
    transcript([]);
    showRisk(null);
    message('');
    controls();
  }
  function close() {
    if (!dialog.open) return;
    const stop = visible && view.phase === 'pending' && busy !== 'stop';
    dismiss();
    const cleanup = stop && retire(owner,view,'stop');
    if (owner === getOwner()) focusTerminal();
    return cleanup;
  }
  function updateOwner() {
    if (!owner || owner === getOwner()) return;
    const target = owner, previous = view;
    dismiss();
    view = owner = checked = null;
    input.value = draft.value = feedback.value = '';
    if (previous) return retire(target,previous,'discard');
  }
  function toggle() {
    updateOwner();
    if (dialog.open) return close();
    const target = getOwner();
    if (!invoke || !target) return;
    owner = target;
    dialog.showModal();
    return run('open');
  }

  function send() {
    if (!get('send').disabled && !composing) return run('send',{text:input.value});
  }
  input.addEventListener('input',controls);
  draft.addEventListener('input',inspect);
  get('send').addEventListener('click',send);
  for (const kind of ['stop','retry','reset']) get(kind).addEventListener('click',() => run(kind));
  get('reject').addEventListener('click',() => run('reject',{feedback:feedback.value}));
  get('insert').addEventListener('click',() => {
    if (!get('insert').disabled && !composing && checked === draft.value) return run('insert',{draft:draft.value});
  });
  get('copy').addEventListener('click',async () => {
    const id = request, text = draft.value;
    if (checked !== text || copying || !current(id)) return;
    copying = true;
    controls();
    try {
      await copy(text);
      if (current(id) && text === draft.value) message('Command copied.');
    } catch (error) {
      if (current(id)) message(String(error?.message ?? error),true);
    } finally {
      if (current(id)) { copying = false; controls(); }
    }
  });
  get('close').addEventListener('click',close);
  dialog.addEventListener('cancel',event => {
    event.preventDefault();
    if (!composing) close();
  });
  dialog.addEventListener('compositionstart',() => { composing = true; });
  dialog.addEventListener('compositionend',event => {
    composing = false;
    if (event.target === draft) inspect();
  });
  // Holding Enter on Insert must not submit the command when focus moves
  // from that button to the terminal, even if the native reply is instant.
  const heldEnter = new Set();
  document.addEventListener('keydown',event => {
    if (event.key !== 'Enter' || !event.repeat || !heldEnter.has(event.code)) return;
    if (dialog.open && (event.target === input || event.target === draft)) return;
    event.preventDefault();
    event.stopImmediatePropagation();
  },true);
  document.addEventListener('keyup',event => {
    if (event.key === 'Enter') heldEnter.delete(event.code);
  },true);
  dialog.addEventListener('keydown',event => {
    if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229 ||
        event.getModifierState?.('AltGraph')) return;
    if (event.key === 'Enter') heldEnter.add(event.code);
    const toggleKey = matchesToggle ? matchesToggle(event) :
      event.ctrlKey && event.altKey && !event.metaKey && !event.shiftKey && event.key.toLowerCase() === 'g';
    if (toggleKey || event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) close();
    } else if (event.target === input && event.key === 'Enter' && event.ctrlKey &&
        !event.shiftKey && !event.altKey && !event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) send();
    }
  });
  return {toggle,updateOwner,close};
}
