import {viewportDimensions} from './viewport.js';

const utf8 = new TextEncoder();
const MIN_TERMINAL_COLS = 80;

export function shouldSendEva(event, sendMode = 'enter') {
  return event.key === 'Enter' && !event.shiftKey && !event.altKey && !!event.ctrlKey === (sendMode === 'ctrl_enter') &&
    !event.metaKey && !event.isComposing && event.keyCode !== 229 && !event.repeat;
}

export function installEvaWorkCard(document, {
  invoke, getSelection, openTaskDraft, openTaskAttention, fallbackFocus, onAvailability,
  readSendMode = () => null, writeSendMode = () => {},
}) {
  const byId = id => document.getElementById(id);
  const root = byId('eva-card');
  const main = byId('terminal-main');
  const terminal = byId('terminal-content');
  const tools = byId('terminal-tools');
  const header = byId('app-header');
  const panes = byId('terminal-panes');
  const primaryPane = byId('active-pane');
  const viewport = primaryPane.querySelector('.viewport');
  const toggle = byId('eva-open');
  const input = byId('eva-message');
  const replies = byId('eva-replies');
  const scope = byId('eva-memory-scope');
  const history = byId('eva-history-text');
  const drafts = new Map();
  const acknowledged = new Set();
  const signatures = new Map();
  const replyRows = new Map();
  let coveredScroll = null;
  let view = null, timer = null, busy = false, active = false, opener = null, composing = false;
  let key = null, editId = null, openGeneration = 0;
  let inFlight = null, localError = '', projectBusy = false;
  let queuedActions = 0, controlQueue = Promise.resolve();
  let memorySourcesChanged = false;
  let taskAttention = [], attentionRequest = null, attentionOpening = false;
  let attentionLoadedScope = null, attentionChanged = false;
  const memorySourceKinds = ['task', 'project', 'global'];
  const memorySourceLabels = {task: 'current task', project: 'current project', global: 'global'};
  const memorySourceInput = kind => byId(`eva-memory-source-${kind}`);
  const chosenMemorySources = () => memorySourceKinds.filter(kind => {
    const input = memorySourceInput(kind);
    return !input.disabled && input.checked;
  });

  function dockFits() {
    const view = document.defaultView;
    if (!view) return false;
    const style = view.getComputedStyle(viewport);
    if (main.classList.contains('eva-docked')) {
      return (viewportDimensions(viewport, style)?.cols ?? 0) >= MIN_TERMINAL_COLS;
    }
    const mainStyle = view.getComputedStyle(main);
    const rail = parseFloat(mainStyle.getPropertyValue('--eva-dock-width'));
    const gap = parseFloat(mainStyle.getPropertyValue('--eva-dock-gap'));
    const horizontalSplit = panes.dataset.maximized !== 'true' &&
      (panes.dataset.triple === 'true' || ['left', 'right'].includes(panes.dataset.split));
    const paneGap = horizontalSplit ? parseFloat(view.getComputedStyle(panes).columnGap) || 0 : 0;
    const available = panes.getBoundingClientRect().width - paneGap;
    const share = horizontalSplit && available > 0 ? primaryPane.getBoundingClientRect().width / available : 1;
    // Project the same pane track after the rail is removed from the available
    // width. Reserve one CSS cell for a gutter change at the layout boundary.
    const measured = viewport.getBoundingClientRect().width;
    const projected = measured - (rail + gap) * share;
    return (viewportDimensions(viewport, style, projected)?.cols ?? 0) > MIN_TERMINAL_COLS;
  }

  function setTerminalCovered(covered, restore = true) {
    const moveFocus = covered && (terminal.contains(document.activeElement) || tools.contains(document.activeElement));
    if (covered && !coveredScroll) {
      coveredScroll = [document.scrollingElement, ...terminal.querySelectorAll('.viewport')]
        .filter(Boolean).map(element => ({element, top: element.scrollTop, left: element.scrollLeft}));
    }
    terminal.inert = tools.inert = covered;
    if (!covered && coveredScroll) {
      if (restore) for (const {element, top, left} of coveredScroll) {
        element.scrollTop = top;
        element.scrollLeft = left;
      }
      coveredScroll = null;
    }
    if (moveFocus) input.focus({preventScroll: true});
  }

  function updateLayout() {
    if (!active) return;
    const docked = dockFits();
    main.classList.toggle('eva-docked', docked);
    if (!docked) {
      const inset = `${Math.ceil(header.getBoundingClientRect().height)}px`;
      if (main.style.getPropertyValue('--eva-card-top') !== inset) main.style.setProperty('--eva-card-top', inset);
    }
    setTerminalCovered(!docked);
  }

  const node = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const label = (id, text) => { if (byId(id).textContent !== text) byId(id).textContent = text; };
  const show = (id, visible) => { byId(id).hidden = !visible; };
  const control = (id, disabled) => { byId(id).disabled = !!disabled; };
  const button = (text, onClick) => {
    const element = node('button', text);
    element.type = 'button';
    element.addEventListener('click', onClick);
    return element;
  };
  const on = (id, operation, fields = () => ({})) => {
    byId(id).addEventListener('click', () => void act({operation, ...fields()}));
  };

  function saveDraft() {
    if (!key) return;
    if (input.value) {
      drafts.set(key, input.value);
      if (drafts.size > 24) drafts.delete(drafts.keys().next().value);
    } else {
      drafts.delete(key);
    }
  }

  function updateControls() {
    const pending = view?.lines.some(line => line.pending);
    control('eva-send', !view?.connected || busy || projectBusy || pending || view?.memory_sources_pending || !input.value.trim());
    control('eva-cancel', !view?.connected || busy || !pending);
    control('eva-review-selection', !view?.connected || busy || view.selection_pending || !getSelection());
    control('eva-watch', !view?.watching_available || busy);
    const suggestions = view?.proactivity;
    const canChangeSuggestions = !!suggestions && !['desktop_unusable', 'stale_context'].includes(suggestions.status);
    control('eva-focus-suggestions', !canChangeSuggestions || busy);
    control('eva-task-suggestions', !canChangeSuggestions || !suggestions.task_available || busy);
    control('eva-attention-refresh', !view?.connected || !!attentionRequest || attentionOpening);
    control('eva-project-list', !view?.can_choose_project || projectBusy);
    control('eva-project-bind', !view?.can_choose_project || projectBusy || !byId('eva-project-choices').value);
    control('eva-project-clear', !view?.can_choose_project || projectBusy);
    control('eva-transfer-import', !view?.transfer_available || busy || !byId('eva-transfer-input').value.trim());
    control('eva-provider-credential', !view?.provider || busy || view.provider.checking);
    control('eva-provider-test', !view?.provider?.connection_test_label || busy || view.provider.checking);
    control('eva-memory-use', !view?.connected || busy || view.memory_sources_pending || !chosenMemorySources().length);
    control('eva-memory-stop', !view?.connected || busy || view.memory_sources_pending);
    label('eva-send', view?.selection ? 'Send and analyze' : 'Send to Eva');
  }

  function patchList(id, records, renderItem, after) {
    const target = byId(id);
    const signature = JSON.stringify(records);
    if (signatures.get(id) === signature) return;
    signatures.set(id, signature);
    target.replaceChildren(...records.map(renderItem));
    after?.();
  }

  function scrollLatest() {
    replies.scrollTop = replies.scrollHeight;
    show('eva-latest', false);
  }

  function copyReplyText(text) {
    void invoke('copy_terminal_text', {text}).catch(error => label('eva-status', String(error)));
  }

  function replyPart(part) {
    if (part.kind === 'text') return node('pre', part.text);
    const detail = node('details');
    detail.className = 'eva-code-block';
    const code = node('pre');
    code.append(node('code', part.text));
    const copy = button('Copy code', () => copyReplyText(part.text));
    copy.disabled = !part.text;
    detail.append(node('summary', 'Code'), code, copy);
    return detail;
  }

  function renderReplies(lines) {
    const signature = JSON.stringify(lines);
    if (signatures.get('eva-replies') === signature) return;
    signatures.set('eva-replies', signature);
    const readTop = replies.scrollTop;
    const atEnd = replies.scrollHeight - readTop - replies.clientHeight < 28;
    const top = replies.getBoundingClientRect().top;
    const retained = new Set(lines.map(line => line.id));
    const anchor = !atEnd && [...replies.children].find(article =>
      retained.has(article.dataset.turn) && article.getBoundingClientRect().bottom > top);
    const anchorTop = anchor && anchor.getBoundingClientRect().top;

    for (const [id, row] of replyRows) {
      if (!retained.has(id)) {
        row.article.remove();
        replyRows.delete(id);
      }
    }
    for (const line of lines) {
      let row = replyRows.get(line.id);
      if (!row) {
        const article = node('article');
        article.dataset.turn = line.id;
        row = {article, status: node('strong'), reply: node('div'), text: null};
        row.copy = button('Copy reply', () => copyReplyText(row.text));
        article.append(node('strong', 'You'), node('p', line.user), row.status, row.reply, row.copy);
        replyRows.set(line.id, row);
        replies.append(article);
      }
      if (row.status.textContent !== line.status) row.status.textContent = line.status;
      if (row.text !== line.reply) {
        row.text = line.reply;
        row.reply.replaceChildren(...line.reply_parts.map(replyPart));
      }
      row.reply.hidden = row.copy.hidden = !line.reply;
    }
    if (atEnd || !lines.length) scrollLatest();
    else {
      if (anchor) replies.scrollTop += anchor.getBoundingClientRect().top - anchorTop;
      else replies.scrollTop = readTop;
      show('eva-latest', true);
    }
  }

  function selectOptions(id, values, fallback) {
    const select = byId(id);
    const previous = select.value;
    patchList(id, values, ([value, caption]) => {
      const option = node('option', caption);
      option.value = value;
      return option;
    }, () => { select.value = values.some(([value]) => value === previous) ? previous : fallback; });
  }

  function updateAttentionButtons() {
    for (const button of byId('eva-attention-items').querySelectorAll('[data-native-task] button')) {
      button.disabled = !!attentionRequest || attentionOpening;
    }
  }

  async function refreshAttention(force = false) {
    const revision = view?.scope_revision;
    if (!view?.connected || revision == null || attentionRequest || attentionOpening ||
        (!force && revision === attentionLoadedScope)) return;
    attentionLoadedScope = revision;
    try {
      attentionRequest = invoke('eva_task_attention_list');
      updateControls();
      updateAttentionButtons();
      const reply = await attentionRequest;
      if (view?.scope_revision === reply.scope_revision && revision === reply.scope_revision) {
        taskAttention = reply.items;
        label('eva-attention-status', '');
        renderAttention();
      }
    } catch (error) {
      if (active && view?.scope_revision === revision) {
        label('eva-attention-status', String(error?.message ?? error));
      }
    } finally {
      attentionRequest = null;
      updateControls();
      updateAttentionButtons();
      if (attentionChanged) void refreshWorkspaceAttention();
    }
  }

  async function refreshWorkspaceAttention() {
    if (!attentionChanged || attentionRequest || attentionOpening) return;
    attentionChanged = false;
    // Native task and Mission changes are already observed by Workspace.
    // Use the resulting signal for the closed card without another timer.
    if (inFlight) await inFlight.catch(() => {});
    if (!view?.connected || !active) await call({operation: 'snapshot'});
    void refreshAttention(true);
  }

  async function openAttention(ticket) {
    if (attentionOpening || attentionRequest || !openTaskAttention) return;
    attentionOpening = true;
    updateControls();
    updateAttentionButtons();
    try {
      await openTaskAttention(ticket, () => close(false));
    } catch (error) {
      label('eva-attention-status', String(error?.message ?? error));
    } finally {
      attentionOpening = false;
      updateControls();
      updateAttentionButtons();
      if (attentionChanged) void refreshWorkspaceAttention();
    }
  }

  function renderAttention() {
    const proposals = view.proposals.map(item => ({...item, kind: 'proposal'}));
    const goals = view.goals.map(item => ({...item, kind: 'goal'}));
    const pending = [
      ...taskAttention.map(item => ({...item, kind: 'task'})),
      ...proposals,
      ...(view.handoff ? [{...view.handoff, kind: 'draft'}] : []),
      ...(view.notice ? [{...view.notice, kind: 'notice'}] : []),
    ];
    label('eva-attention-heading', pending.length ? `Needs your attention (${pending.length})` : 'Needs your attention');
    label('eva-open', pending.length ? `Ask Eva (${pending.length})` : 'Ask Eva');
    if (!active) return;
    label('eva-proposal-status', view.proposal_status);
    const suggestions = view.proactivity;
    show('eva-proactivity', !!suggestions);
    const focusing = suggestions?.focus_remaining_ms != null;
    const taskPaused = suggestions?.task_remaining_ms != null;
    label('eva-focus-suggestions', focusing ? 'End focus' : 'Focus for two hours');
    label('eva-task-suggestions', taskPaused ? 'Resume suggestions for this task' : 'Pause suggestions for this task');
    const policyMessage = {
      limit_reached: 'Resume another task’s suggestions or wait for its pause to expire.',
      task_unavailable: 'Select a current local task to manage its suggestions.',
      desktop_unusable: 'Unlock the desktop to manage suggestions.',
      stale_context: 'The terminal context changed. Try again in the active pane.',
    }[suggestions?.status];
    label('eva-proactivity-status', policyMessage ?? [
      focusing ? 'Focus is active.' : '', taskPaused ? 'Suggestions for this task are paused.' : '',
    ].filter(Boolean).join(' '));
    patchList('eva-attention-items', [...pending, ...goals], item => {
      const article = node('article');
      if (item.kind === 'task') {
        article.dataset.nativeTask = '';
        const openTask = button('Open task details', () => void openAttention(item.ticket));
        openTask.disabled = !!attentionRequest || attentionOpening;
        article.append(node('strong', item.title), node('p', item.reason),
          openTask);
        return article;
      }
      article.append(node('p', item.kind === 'draft' ? `Task draft · ${item.title}` : item.text));
      switch (item.kind) {
        case 'proposal':
          article.append(button('Apply suggestion', () => void act({operation: 'review_proposal', id: item.id, approve: true})),
            button('Decline', () => void act({operation: 'review_proposal', id: item.id, approve: false})));
          break;
        case 'draft':
          article.append(button('Open task composer', () => {
            void openTaskDraft(item, async () => {
              const opened = await act({operation: 'handoff_opened', id: item.id});
              if (opened) close(false);
              return opened;
            }, () => act({operation: 'handoff_closed', id: item.id})).catch(error => {
              if (active) label('eva-status', String(error?.message ?? error));
            });
          }));
          break;
        case 'notice':
          article.append(button('Dismiss', () => void act({operation: 'dismiss_notice', id: item.id})));
          break;
        case 'goal':
          article.append(button('Stop watching', () => void act({operation: 'stop_watching', id: item.id})));
          break;
      }
      return article;
    });
  }

  function render(viewFromHost) {
    const previous = view;
    view = viewFromHost;
    toggle.hidden = !view.available;
    if (previous?.available !== view.available) onAvailability();
    if (previous?.scope_revision !== view.scope_revision || !view.connected) {
      taskAttention = [];
      attentionLoadedScope = null;
      label('eva-attention-status', '');
    }
    renderAttention();
    if (view.connected && view.scope_revision !== attentionLoadedScope) void refreshAttention();
    if (!active) return;
    if (previous?.pane !== view.pane) clearProjectChoices();
    if (previous?.scope_revision !== view.scope_revision || previous?.conversation_id !== view.conversation_id) {
      memorySourcesChanged = false;
    }
    const newKey = view.pane && `${view.pane}:${view.conversation_id ?? ''}`;
    if (newKey && key !== newKey) {
      const carryCurrentDraft = previous?.pane === view.pane && !previous.conversation_id;
      saveDraft();
      if (!carryCurrentDraft) {
        input.value = drafts.get(newKey) ?? input.value;
        if (key && !drafts.has(newKey)) input.value = '';
        clearMemoryEditor();
      }
      key = newKey;
    }
    label('eva-status', localError || view.status);
    label('eva-sources', [
      view.project_title ? `Project · ${view.project_title}` : '',
      view.history_sources ? `${view.history_sources} earlier exchanges used in the latest answer` : '',
      view.selection_pending ? 'Preparing the exact selection for review…' : '',
      view.selection_granted ? 'Selected text may be reused in this conversation' : '',
      !view.memory_paused && view.memory_sources.length ? `Memory · ${view.memory_sources.map(kind => memorySourceLabels[kind]).join(', ')}` : '',
    ].filter(Boolean).join(' · '));
    show('eva-project-clear', !!view.project_title);
    const selection = view.selection;
    show('eva-selection', !!selection);
    show('eva-selection-grant', view.conversation_controls);
    label('eva-selection-size', selection ? `${selection.bytes} UTF-8 bytes from the active local terminal` : '');
    if (byId('eva-selection-text').textContent !== (selection?.text ?? '')) {
      root.querySelector('input[value="once"]').checked = true;
    }
    label('eva-selection-text', selection?.text ?? '');

    renderReplies(view.lines);
    show('eva-conversation-controls', view.conversation_controls);
    show('eva-transfer', view.transfer_available);
    show('eva-transfer-out', !!view.transfer_code);
    show('eva-transfer-revoke', !!view.transfer_code);
    label('eva-transfer-code', view.transfer_code ?? '');
    label('eva-transfer-status', view.transfer_status ?? '');
    label('eva-history-pause', view.history_paused ? 'Resume recent context' : 'Pause recent context');
    show('eva-selection-revoke', view.selection_granted);
    show('eva-history-text', !!view.history);
    if (history.textContent !== view.history) history.textContent = view.history;
    show('eva-history-more', view.history_more);
    scope.options[1].hidden = !view.task_scope;
    scope.options[2].hidden = !view.project_scope;
    if (scope.selectedOptions[0]?.hidden) scope.value = 'global';
    show('eva-memory-more', view.memory_more);
    label('eva-memory-pause', view.memory_paused ? 'Resume memory' : 'Pause memory');
    show('eva-memory-source-task-label', view.task_scope);
    show('eva-memory-source-project-label', view.project_scope);
    control('eva-memory-source-task', !view.task_scope);
    control('eva-memory-source-project', !view.project_scope);
    if (!memorySourcesChanged) {
      for (const kind of memorySourceKinds) memorySourceInput(kind).checked = view.memory_sources.includes(kind);
    }
    label('eva-memory-status', view.memory_status);
    show('eva-memory-review', !!view.memory_review);
    label('eva-memory-review-text', view.memory_review ?? '');
    patchList('eva-memory-items', view.memory_entries, entry => {
      const article = node('article');
      const details = node('details');
      details.append(node('summary', 'Source and validity'), node('p', `Source ${entry.source}`));
      if (entry.created_at) details.append(node('p', `Recorded ${new Date(entry.created_at).toLocaleString()}`));
      if (entry.expires_at) details.append(node('p', `Expires ${new Date(entry.expires_at).toLocaleString()}`));
      article.append(node('strong', entry.key), node('pre', entry.value), details,
        button('Correct', () => {
          editId = entry.id;
          byId('eva-memory-key').value = entry.key;
          byId('eva-memory-key').readOnly = true;
          byId('eva-memory-value').value = entry.value;
          byId('eva-memory-value').focus();
          show('eva-memory-reset', true);
        }),
        button('Review removal', () => void act({operation: 'delete_memory', id: entry.id})));
      return article;
    });
    const provider = view.provider;
    show('eva-provider', !!provider);
    show('eva-model-role-control', provider?.mode !== 'local' && (provider?.models.length ?? 0) > 1);
    if (provider) {
      selectOptions('eva-model-role', provider.models, 'work');
      selectOptions('eva-provider-check-role', provider.models.length ? provider.models : [['work', 'Work']], 'work');
      selectOptions('eva-provider-mode', provider.modes, provider.mode);
      byId('eva-provider-mode').value = provider.mode;
      label('eva-provider-summary', provider.summary);
      label('eva-provider-test-status', provider.connection_check);
      show('eva-provider-test', !!provider.connection_test_label);
      if (provider.connection_test_label) label('eva-provider-test', provider.connection_test_label);
    }
    updateControls();
  }

  async function call(action) {
    if (!invoke || inFlight) return false;
    busy = !['snapshot', 'displayed', 'notice_displayed'].includes(action.operation);
    updateControls();
    try {
      inFlight = invoke('eva_work_card', {action});
      const result = await inFlight;
      if (action.operation !== 'snapshot') localError = '';
      render(result);
      return result?.available === true;
    } catch (error) {
      if (active && action.operation !== 'snapshot') {
        localError = String(error?.message ?? error);
        label('eva-status', localError);
      }
      return false;
    } finally {
      busy = false;
      inFlight = null;
      updateControls();
    }
  }

  function act(action) {
    if (queuedActions >= 8) {
      if (active) label('eva-status', 'Eva is still processing recent actions. Try again in a moment.');
      return Promise.resolve(false);
    }
    const generation = openGeneration;
    queuedActions++;
    const receipt = controlQueue.then(async () => {
      if (inFlight) await inFlight.catch(() => {});
      return generation === openGeneration && call(action);
    }).finally(() => { queuedActions--; });
    controlQueue = receipt.catch(() => {});
    return receipt;
  }

  function clearProjectChoices() {
    byId('eva-project-choices').replaceChildren();
    show('eva-project-review', false);
    label('eva-project-status', '');
  }

  async function requestProject(action) {
    if (projectBusy || !view?.can_choose_project) return;
    projectBusy = true;
    updateControls();
    const pane = view.pane, generation = openGeneration;
    label('eva-project-status', 'Checking the local Workspace…');
    try {
      const reply = await invoke('eva_workspace_projects', {action});
      if (pane !== view?.pane || !active || generation !== openGeneration) return;
      if (reply.kind === 'choices') {
        const select = byId('eva-project-choices');
        const first = node('option', 'Choose a saved project');
        first.value = '';
        select.replaceChildren(first, ...reply.projects.map(project => {
          const updated = new Date(project.last_updated_ms).toLocaleDateString();
          const option = node('option', `${project.title} · ${updated}`);
          option.value = project.ticket;
          return option;
        }));
        show('eva-project-review', reply.projects.length > 0);
        label('eva-project-status', reply.projects.length ? '' : 'Create a Workspace Mission linked to a native task to use it as an Eva project.');
        if (reply.projects.length) select.focus();
      } else {
        clearProjectChoices();
        label('eva-project-status', reply.project ? `Using ${reply.project} in this pane.` : 'Using this pane’s conversation.');
        await act({operation: 'snapshot'});
      }
    } catch (error) {
      if (pane === view?.pane && active && generation === openGeneration) {
        clearProjectChoices();
        label('eva-project-status', String(error?.message ?? error));
      }
    } finally {
      projectBusy = false;
      updateControls();
    }
  }

  async function refresh() {
    if (!active) return;
    const generation = openGeneration;
    if (!queuedActions) await call({operation: 'snapshot'});
    if (!active || generation !== openGeneration) return;
    const bottom = replies.scrollHeight - replies.scrollTop - replies.clientHeight < 28;
    const line = bottom && view?.lines.at(-1);
    if (!queuedActions && line?.reply && !acknowledged.has(line.id) && !document.hidden) {
      if (await call({operation: 'displayed', id: line.id})) {
        acknowledged.add(line.id);
      }
    }
    const notice = view?.notice;
    if (!queuedActions && notice && byId('eva-attention').open && !acknowledged.has(notice.id) && !document.hidden) {
      if (await call({operation: 'notice_displayed', id: notice.id})) acknowledged.add(notice.id);
    }
    if (acknowledged.size > 24) acknowledged.delete(acknowledged.values().next().value);
    if (active && generation === openGeneration) timer = setTimeout(refresh, 250);
  }

  async function open({focusAttention = false, explain = false} = {}) {
    if (!invoke) return;
    if (!active) {
      active = true;
      openGeneration++;
      opener = document.activeElement;
      main.classList.add('eva-open');
      root.hidden = false;
      updateLayout();
      toggle.setAttribute('aria-expanded', 'true');
      await refresh();
      void refreshAttention(true);
    }
    if (!active) return;
    if (focusAttention) {
      byId('eva-attention').open = true;
      byId('eva-attention-heading').focus();
    } else input.focus({preventScroll: true});
    if (explain) {
      if (!input.value) input.value = 'Explain this selected terminal output.';
      await reviewSelection();
    }
  }

  function close(restoreFocus = true) {
    if (!active) return;
    active = false;
    openGeneration++;
    saveDraft();
    clearTimeout(timer);
    main.classList.remove('eva-open', 'eva-docked');
    root.hidden = true;
    setTerminalCovered(false, restoreFocus);
    toggle.setAttribute('aria-expanded', 'false');
    for (const id of ['eva-replies', 'eva-attention-items', 'eva-memory-items']) {
      const target = byId(id);
      signatures.delete(id);
      target.replaceChildren();
    }
    replyRows.clear();
    for (const id of ['eva-selection-text', 'eva-history-text', 'eva-memory-review-text', 'eva-transfer-code']) label(id, '');
    byId('eva-transfer-input').value = '';
    memorySourcesChanged = false;
    clearProjectChoices();
    if (restoreFocus) {
      if (opener?.isConnected && !opener.closest('[hidden], [inert]') && !opener.disabled) opener.focus({preventScroll: true});
      else fallbackFocus();
    }
  }

  async function reviewSelection() {
    const selection = getSelection();
    if (!selection) {
      label('eva-status', 'Select visible text in the active local terminal first.');
      return;
    }
    await act({operation: 'review_selection', selection});
  }

  async function submit() {
    const text = input.value;
    if (utf8.encode(text).byteLength > 8192) {
      label('eva-status', 'Enter a message of at most 8192 UTF-8 bytes.');
      return;
    }
    const share = view?.selection ? root.querySelector('input[name="eva-share"]:checked').value : null;
    const role = !byId('eva-model-role-control').hidden ? byId('eva-model-role').value : 'work';
    const generation = openGeneration;
    if (await act({operation: 'send', text, share, role}) && openGeneration === generation && input.value === text) {
      input.value = '';
      byId('eva-model-role').value = 'work';
      saveDraft();
      updateControls();
    }
  }
  function clearMemoryEditor() {
    editId = null;
    byId('eva-memory-edit').reset();
    byId('eva-memory-key').readOnly = false;
    show('eva-memory-reset', false);
  }

  toggle.addEventListener('click', () => active ? close() : void open());
  const layoutObserver = document.defaultView?.ResizeObserver;
  if (invoke && layoutObserver) {
    const observer = new layoutObserver(updateLayout);
    for (const element of [main, header, viewport]) observer.observe(element);
  }
  byId('eva-close').addEventListener('click', () => close());
  byId('eva-latest').addEventListener('click', scrollLatest);
  byId('eva-review-selection').addEventListener('click', () => void reviewSelection());
  root.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.keyCode === 229 || composing) return;
    event.preventDefault();
    if (event.repeat) return;
    if (event.target.closest('#eva-selection')) {
      void act({operation: 'discard_selection'});
      input.focus({preventScroll: true});
      return;
    }
    const detail = event.target.closest('details[open]');
    if (detail) {
      detail.open = false;
      detail.querySelector('summary')?.focus({preventScroll: true});
    } else close();
  });
  input.addEventListener('input', updateControls);
  input.addEventListener('compositionstart', () => { composing = true; });
  input.addEventListener('compositionend', () => { composing = false; });
  input.addEventListener('blur', () => { composing = false; });
  const sendMode = byId('eva-send-mode');
  sendMode.value = readSendMode() === 'ctrl_enter' ? 'ctrl_enter' : 'enter';
  function setSendShortcut() {
    byId('eva-send').setAttribute('aria-keyshortcuts', sendMode.value === 'ctrl_enter' ? 'Control+Enter' : 'Enter');
  }
  setSendShortcut();
  sendMode.addEventListener('change', () => {
    writeSendMode(sendMode.value);
    setSendShortcut();
  });
  input.addEventListener('keydown', event => {
    if (composing || !shouldSendEva(event, sendMode.value)) return;
    event.preventDefault();
    if (!byId('eva-send').disabled) void submit();
  });
  byId('eva-send-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!byId('eva-send').disabled && !composing) void submit();
  });
  on('eva-discard-selection', 'discard_selection');
  on('eva-cancel', 'cancel');
  on('eva-watch', 'watch');
  on('eva-focus-suggestions', 'proactivity', () => ({
    action: view?.proactivity?.focus_remaining_ms == null ? 'focus_two_hours' : 'end_focus',
  }));
  on('eva-task-suggestions', 'proactivity', () => ({
    action: view?.proactivity?.task_remaining_ms == null ? 'pause_task' : 'resume_task',
  }));
  byId('eva-attention-refresh').addEventListener('click', () => void refreshAttention(true));
  document.addEventListener('aether-workspace-attention-changed', () => {
    attentionChanged = true;
    void refreshWorkspaceAttention();
  });
  on('eva-new', 'conversation', () => ({action: 'new'}));
  on('eva-history-pause', 'conversation', () => ({action: view?.history_paused ? 'resume' : 'pause'}));
  on('eva-context-clear', 'conversation', () => ({action: 'clear'}));
  on('eva-selection-revoke', 'conversation', () => ({action: 'revoke_selection'}));
  on('eva-transfer-export', 'transfer', () => ({action: {kind: 'export'}}));
  on('eva-transfer-revoke', 'transfer', () => ({action: {kind: 'revoke'}}));
  byId('eva-transfer-input').addEventListener('input', updateControls);
  byId('eva-transfer-import').addEventListener('click', async () => {
    const input = byId('eva-transfer-input');
    if (await act({operation: 'transfer', action: {kind: 'import', code: input.value}})) input.value = '';
  });
  byId('eva-transfer-copy').addEventListener('click', () => {
    if (view?.transfer_code) void invoke('copy_terminal_text', {text: view.transfer_code});
  });
  byId('eva-provider').addEventListener('toggle', event => {
    if (event.target.open) void act({operation: 'provider', action: {kind: 'inspect'}});
  });
  byId('eva-provider-mode').addEventListener('change', event => {
    void act({operation: 'provider', action: {kind: 'mode', mode: event.target.value}});
  });
  for (const [id, live] of [['eva-provider-credential', false], ['eva-provider-test', true]]) {
    on(id, 'provider', () => ({action: {kind: 'check', role: byId('eva-provider-check-role').value, live}}));
  }
  byId('eva-project-list').addEventListener('click', () => void requestProject({operation: 'list'}));
  byId('eva-project-choices').addEventListener('change', updateControls);
  byId('eva-project-bind').addEventListener('click', () => void requestProject({operation: 'bind', ticket: byId('eva-project-choices').value}));
  byId('eva-project-clear').addEventListener('click', () => void requestProject({operation: 'clear'}));
  on('eva-history', 'history', () => ({older: false}));
  on('eva-history-more', 'history', () => ({older: true}));
  on('eva-memory-list', 'list_memory', () => ({scope: scope.value, older: false}));
  on('eva-memory-more', 'list_memory', () => ({scope: scope.value, older: true}));
  for (const kind of memorySourceKinds) {
    memorySourceInput(kind).addEventListener('change', () => { memorySourcesChanged = true; updateControls(); });
  }
  byId('eva-memory-use').addEventListener('click', async () => {
    if (await act({operation: 'use_memory', scopes: chosenMemorySources()})) memorySourcesChanged = false;
  });
  byId('eva-memory-stop').addEventListener('click', async () => {
    if (await act({operation: 'use_memory', scopes: []})) memorySourcesChanged = false;
  });
  on('eva-memory-pause', 'pause_memory', () => ({paused: !view?.memory_paused}));
  on('eva-memory-approve', 'review_memory', () => ({approve: true}));
  on('eva-memory-decline', 'review_memory', () => ({approve: false}));
  scope.addEventListener('change', clearMemoryEditor);
  byId('eva-memory-reset').addEventListener('click', clearMemoryEditor);
  byId('eva-memory-edit').addEventListener('submit', event => {
    event.preventDefault();
    void act({
      operation: 'edit_memory', scope: scope.value, id: editId,
      key: byId('eva-memory-key').value, value: byId('eva-memory-value').value,
    });
  });

  return {
    available: () => !!view?.available,
    isOpen: () => active,
    start: () => void call({operation: 'snapshot'}),
    open,
    close,
    act,
    async pauseCloud() {
      await open();
      await act({operation: 'provider', action: {kind: 'mode', mode: 'local'}});
      byId('eva-provider').open = true;
    },
  };
}
