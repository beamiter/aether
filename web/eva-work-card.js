import {createHeldKeys} from './shortcut-settings.js';
import {observePlayArea} from './eva-play-area.js';
import {viewportDimensions} from './viewport.js';
import {installEvaPlans} from './eva-plans.js';
import {installEvaWorkspaceContext} from './eva-workspace-context.js';

const utf8 = new TextEncoder();
const MIN_TERMINAL_COLS = 80;
const SKINS = new Map([
  ['cat', 'Cat'], ['fox', 'Fox'], ['robot', 'Capsule robot'], ['ghost', 'Ghost'],
  ['cursor', 'Cursor'], ['beetle', 'Beetle'], ['night', 'Night cat'], ['stardust', 'Stardust'],
]);
const MOTION = new Map([['full', 'Full'], ['calm', 'Calm'], ['static', 'Static']]);
const EXPRESSIONS = ['happy', 'angry', 'quiet', 'sleepy', 'curious', 'affectionate', 'surprised', 'shy', 'paper_plane', 'rain_shelter'];

function editScopeOf(view) {
  if (!view?.connected || !Number.isSafeInteger(view.scope_revision) || !view.conversation_id) return null;
  return {scope_revision: view.scope_revision, conversation_id: view.conversation_id};
}

function sameEditScope(scope, view) {
  const current = editScopeOf(view);
  return !!current && current.scope_revision === scope.scope_revision && current.conversation_id === scope.conversation_id;
}

export function shouldSendEva(event, sendMode = 'enter') {
  return !event.defaultPrevented && event.key === 'Enter' && !event.shiftKey && !event.altKey && !!event.ctrlKey === (sendMode === 'ctrl_enter') &&
    !event.metaKey && !event.isComposing && event.keyCode !== 229 && !event.repeat;
}

export function installEvaWorkCard(document, {
  invoke, Channel, getSelection, openTaskDraft, openTaskAttention, fallbackFocus, onAvailability,
  terminalFrame, terminalPaper, activateConversationPane, onReviewAvailability = () => {},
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
  let view = null, busy = false, active = false, opener = null, composing = false, sending = false;
  let key = null, editId = null, openGeneration = 0;
  let reviewAvailability = null;
  let draftEditScope = null;
  let inFlight = null, localError = '', projectBusy = false;
  let queuedActions = 0, controlQueue = Promise.resolve();
  let refreshRequested = false, refreshing = false, presentationQueued = false;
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
  const plans = installEvaPlans(document, act);
  const workspaceContext = installEvaWorkspaceContext(document, act);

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
  const show = (id, visible) => {
    const node=byId(id);
    if(node.hidden!==!visible)node.hidden=!visible;
  };
  const control = (id, disabled) => {
    const node=byId(id);
    if(node.disabled!==!!disabled)node.disabled=!!disabled;
  };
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
      drafts.set(key, {text: input.value, editScope: draftEditScope});
      if (drafts.size > 24) drafts.delete(drafts.keys().next().value);
    } else {
      drafts.delete(key);
    }
  }

  function restoreDraft() {
    const newKey = view.pane && `${view.pane}:${view.conversation_id ?? ''}`;
    if (newKey && key !== newKey) {
      // The cached snapshot can change while the card is closed. Carry
      // text into a newly assigned conversation only on this draft's pane.
      const carryCurrentDraft = key === `${view.pane}:` && !drafts.has(newKey);
      if (carryCurrentDraft) {
        // The temporary draft now belongs to the assigned conversation.
        drafts.delete(key);
      } else {
        saveDraft();
        const saved = drafts.get(newKey);
        input.value = saved?.text ?? (key ? '' : input.value);
        draftEditScope = saved?.editScope ?? null;
        clearMemoryEditor();
      }
      key = newKey;
    }
    if (draftEditScope && !sameEditScope(draftEditScope, view)) {
      input.value = '';
      draftEditScope = null;
    }
  }

  function canEditAndResend() {
    return active && !!editScopeOf(view) && !busy && !projectBusy && !composing && input.value === '' &&
      !view.selection && !view.selection_pending && !view.conversation_reset_pending &&
      !view.project_conversation_pending && !view.lines.some(line => line.pending);
  }

  function failedExecutionTarget(value) {
    if (/^jsh-exec-v1\/[A-Za-z0-9_-]{1,128}\/[A-Za-z0-9_.-]{1,192}\/[1-9][0-9]{0,19}\/[1-9][0-9]{0,19}$/.test(value)) {
      return {kind: 'archived', reference: value};
    }
    return /^[A-Za-z0-9_.-]{1,192}$/.test(value) ? {kind: 'execution', id: value} : null;
  }
  function canReviewFailedTarget(ignoreBusy = false, requireTask = true) {
    return !!view?.available && !!view.connected && !!view.workspace_context_supported &&
      !!view.project_scope && (!requireTask || !!view.task_scope) && Number.isSafeInteger(view.scope_revision) &&
      (ignoreBusy || !busy) && !projectBusy && !view.selection_pending && !view.conversation_reset_pending &&
      !view.project_conversation_pending && !view.lines.some(line => line.pending);
  }

  function updateSelectionControl() {
    control('eva-review-selection', !view?.connected || busy || view.selection_pending || !getSelection());
  }

  // An unchanged snapshot can arrive while the user is choosing a skin.
  // Keep that draft local until Apply. Publish the readout only from a
  // confirmed host view, including changes made by another terminal.
  let currentLook = null, requestedLook = null;
  const validLook = look => SKINS.has(look?.skin) && MOTION.has(look.motion) &&
    typeof look.quiet === 'boolean' && typeof look.night === 'boolean';
  const sameLook = (a, b) => a && b && a.skin === b.skin && a.motion === b.motion;
  const pickedLook = () => ({skin: byId('eva-skin').value, motion: byId('eva-motion').value});
  function resetLook() {
    requestedLook = null;
    byId('eva-skin').value = currentLook?.skin ?? '';
    byId('eva-motion').value = currentLook?.motion ?? '';
  }
  function syncLook() {
    const value = active && view?.connected && view.appearance;
    const valid = validLook(value);
    show('eva-appearance', valid);
    if (!valid) {
      currentLook = null;
      resetLook();
      byId('eva-appearance').open = false;
      label('eva-look-current', '');
      label('eva-look-status', '');
      return;
    }
    if (sameLook(value, currentLook) && currentLook.quiet === value.quiet && currentLook.night === value.night) return;
    const {skin, motion, quiet, night} = value;
    currentLook = {skin, motion, quiet, night};
    selectOptions('eva-skin', [...SKINS], skin);
    selectOptions('eva-motion', [...MOTION], motion);
    resetLook();
    label('eva-look-current', SKINS.get(skin) + ' · ' + MOTION.get(motion));
  }
  function updateLook() {
    const inactive = !active || !currentLook || busy || !view?.connected;
    control('eva-skin', inactive);
    control('eva-motion', inactive);
    const picked = pickedLook();
    const unchanged = sameLook(picked, currentLook);
    const pending = sameLook(picked, requestedLook);
    control('eva-look-apply', inactive || unchanged || pending || !SKINS.has(picked.skin) || !MOTION.has(picked.motion));
    control('eva-look-reset', inactive || unchanged);
    if (!currentLook) return;
    const status = pending ? 'Waiting for the shared settings to update.' :
      currentLook.night ? 'Applying a skin exits night mode. Quiet mode stays unchanged.' :
      currentLook.quiet ? 'Quiet mode limits Full motion to Calm.' :
      'Applies across connected terminals. System settings can reduce motion.';
    label('eva-look-status', status);
  }

  function updateControls() {
    updateLook();
    const pending = view?.lines.some(line => line.pending);
    const resetting = view?.conversation_reset_pending;
    const returning = view?.project_conversation_pending;
    control('eva-message', resetting || returning);
    control('eva-send', !view?.connected || sending || busy || projectBusy || pending || resetting || returning || view?.selection_pending ||
      view?.memory_sources_pending || !input.value.trim());
    control('eva-cancel', !view?.connected || busy || !pending);
    control('eva-presence-follow', !view?.connected || busy);
    control('eva-presence-stay', !view?.connected || busy);
    for (const expression of EXPRESSIONS) {
      control(`eva-expression-${expression}`, !view?.available || busy);
    }
    control('eva-continue-original-conversation', !view?.project_conversation_choice || busy || projectBusy);
    control('eva-start-project-conversation', !view?.project_conversation_choice || !view.conversation_reset_available || busy || projectBusy);
    control('eva-new', busy || returning || !view?.conversation_reset_available);
    control('eva-context-clear', busy || returning || !view?.conversation_reset_available);
    control('eva-locate-previous-owner', busy || !view?.owner_wait?.can_locate);
    control('eva-transfer-export', busy || resetting || returning || !view?.transfer_available);
    control('eva-transfer-revoke', busy || resetting || returning || !view?.transfer_code);
    updateSelectionControl();
    control('eva-review-failed-command', !view?.connected || busy || projectBusy || view.selection_pending ||
      view.conversation_reset_pending || view.project_conversation_pending || pending ||
      !(view.failed_command_available || (view.failed_output_available && view.workspace_context_supported)));
    const failedTarget = failedExecutionTarget(byId('eva-failed-execution-id').value);
    control('eva-failed-execution-id', !canReviewFailedTarget(false, false));
    control('eva-review-failed-execution', !failedTarget || !canReviewFailedTarget(false, failedTarget.kind !== 'archived'));
    const availability = `${canReviewFailedTarget()}:${view?.scope_revision}`;
    if (availability !== reviewAvailability) { reviewAvailability = availability; onReviewAvailability(); }
    control('eva-watch', !view?.watching_available || busy);
    const suggestions = view?.proactivity;
    const canChangeSuggestions = !!suggestions && !['desktop_unusable', 'stale_context'].includes(suggestions.status);
    control('eva-focus-suggestions', !canChangeSuggestions || busy);
    control('eva-task-suggestions', !canChangeSuggestions || !suggestions.task_available || busy);
    control('eva-attention-refresh', !view?.connected || !!attentionRequest || attentionOpening);
    control('eva-project-list', !view?.can_choose_project || projectBusy || returning);
    control('eva-project-bind', !view?.can_choose_project || projectBusy || returning || !byId('eva-project-choices').value);
    control('eva-project-clear', !view?.can_choose_project || projectBusy || returning);
    control('eva-transfer-import', !view?.transfer_available || busy || resetting || returning || !byId('eva-transfer-input').value.trim());
    control('eva-provider-credential', !view?.provider || busy || view.provider.checking);
    control('eva-provider-test', !view?.provider?.connection_test_label || busy || view.provider.checking);
    control('eva-memory-use', !view?.connected || busy || view.memory_sources_pending || !chosenMemorySources().length);
    control('eva-memory-stop', !view?.connected || busy || view.memory_sources_pending);
    plans.update(view, busy || projectBusy);
    workspaceContext.update(view, busy || projectBusy);
    label('eva-send', view?.selection ? 'Send and analyze' : 'Send to Eva');
    const editReady = canEditAndResend();
    for (const row of replyRows.values()) row.edit.disabled = !editReady;
  }

  // An arriving watch can move the memory editor between pointerdown and
  // click. Preserve the visible control without touching focus or selection.
  function memoryAnchor() {
    if (document.hidden || document.hasFocus?.() === false || !byId('eva-attention').open) return;
    const form = byId('eva-memory-edit'), focused = document.activeElement;
    const field = form.querySelector('button:active') ?? focused;
    if (!form.contains(field)) return;
    const panel = root.getBoundingClientRect(), before = field.getBoundingClientRect();
    if (before.bottom <= panel.top || before.top >= panel.bottom) return;
    const offset = before.top - panel.top;
    return () => {
      if (document.activeElement !== focused) return;
      const shift = field.getBoundingClientRect().top - root.getBoundingClientRect().top - offset;
      if (Math.abs(shift) >= 1) root.scrollTop += shift;
    };
  }

  function patchList(id, records, renderItem, after) {
    const target = byId(id);
    const signature = JSON.stringify(records);
    if (signatures.get(id) === signature) return;
    signatures.set(id, signature);
    const restore = id === 'eva-attention-items' ? memoryAnchor() : null;
    target.replaceChildren(...records.map(renderItem));
    restore?.();
    after?.();
  }

  function scrollLatest() {
    replies.scrollTop = replies.scrollHeight;
    show('eva-latest', false);
  }

  function copyReplyText(text) {
    void invoke('copy_terminal_text', {text}).catch(error => label('eva-status', String(error)));
  }

  async function editAndResend(id) {
    if (!canEditAndResend()) return;
    const generation = openGeneration;
    const scope = editScopeOf(view);
    if (!await act({operation: 'edit_and_resend', id, scope}) || generation !== openGeneration ||
        !canEditAndResend() || !sameEditScope(scope, view)) return;
    const line = view.lines.find(line => line.id === id && line.editable_failure);
    if (!line) return;
    draftEditScope = scope;
    input.value = line.user;
    saveDraft();
    updateControls();
    input.focus({preventScroll: true});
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
        row.edit = button('Edit and resend', () => void editAndResend(line.id));
        article.append(node('strong', 'You'), node('p', line.user), row.status, row.reply, row.copy, row.edit);
        replyRows.set(line.id, row);
        replies.append(article);
      }
      if (row.status.textContent !== line.status) row.status.textContent = line.status;
      if (row.text !== line.reply) {
        row.text = line.reply;
        row.reply.replaceChildren(...line.reply_parts.map(replyPart));
      }
      row.reply.hidden = row.copy.hidden = !line.reply;
      row.edit.hidden = !line.editable_failure;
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
    label('eva-badge-count', pending.length ? ` (${pending.length})` : '');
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
          if (item.bound_to_plan) article.append(node('p', 'Use the bound plan node to approve this suggestion.'));
          else article.append(button('Apply suggestion', () => void act({operation: 'review_proposal', id: item.id, approve: true})));
          article.append(button('Decline', () => void act({operation: 'review_proposal', id: item.id, approve: false})));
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

  let layoutChanged;
  function render(viewFromHost) {
    const previous = view;
    view = viewFromHost;
    if (view.available && terminalFrame && !layoutChanged) {
      layoutChanged = observePlayArea(document, primaryPane, viewport, invoke, terminalFrame, terminalPaper);
    }
    toggle.title = view.resident_status || 'Ask Eva';
    label('eva-window-status', view.resident_status ?? '');
    syncLook();
    if (previous?.scope_revision !== view.scope_revision || !view.connected || !view.workspace_context_supported || !view.project_scope) byId('eva-failed-execution-id').value = '';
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
    restoreDraft();
    const owner = view.owner_wait;
    if (!owner && previous?.owner_wait) localError = '';
    label('eva-status', localError || owner?.status || view.status);
    show('eva-owner-details', !!owner);
    if (!owner) byId('eva-owner-details').open = false;
    show('eva-locate-previous-owner', !!owner?.locator_available);
    show('eva-owner-location', !!owner?.location);
    label('eva-owner-location', owner?.location ?? '');
    label('eva-sources', [
      view.project_title ? `Project · ${view.project_title}` : '',
      view.history_sources && !view.history_turns?.length ? `${view.history_sources} earlier exchanges used for this reply` : '',
      view.history_compacted_turn_ids?.length ? `${view.history_compacted_turn_ids.length} earlier exchanges compacted` : '',
      view.selection_pending ? 'Preparing the exact selection for review…' : '',
      view.selection_granted ? 'Selected text may be reused in this conversation' : '',
      !view.memory_paused && view.memory_sources.length ? `Memory · ${view.memory_sources.map(kind => memorySourceLabels[kind]).join(', ')}` : '',
    ].filter(Boolean).join(' · '));
    const sourceTurns = view.history_turns ?? [];
    const compactedTurns = view.history_compacted_turn_ids ?? [];
    show('eva-history-sources', sourceTurns.length > 0 || compactedTurns.length > 0);
    if (!sourceTurns.length && !compactedTurns.length) byId('eva-history-sources').open = false;
    patchList('eva-history-source-items', sourceTurns, source => {
      const exchange = node('article');
      exchange.append(node('strong', 'You'), node('pre', source.user),
        node('strong', 'Eva'), node('pre', source.assistant));
      return exchange;
    });
    patchList('eva-compacted-source-items', compactedTurns, id => {
      const source = node('article');
      source.append(node('strong', 'Compacted exchange'), node('code', id));
      return source;
    });
    show('eva-project-clear', !!view.project_title);
    show('eva-review-failed-command', view.failed_command_available ||
      (view.failed_output_available && view.workspace_context_supported));
    show('eva-failed-execution-controls', view.workspace_context_supported && view.project_scope);
    const selection = view.selection;
    show('eva-selection', !!selection);
    show('eva-selection-grant', view.conversation_controls);
    label('eva-selection-title', selection?.source ?? 'Selected terminal text');
    label('eva-selection-size', selection ? `${selection.bytes} UTF-8 bytes from the active local terminal` : '');
    if (byId('eva-selection-text').textContent !== (selection?.text ?? '')) {
      root.querySelector('input[value="once"]').checked = true;
    }
    label('eva-selection-text', selection?.text ?? '');

    renderReplies(view.lines);
    show('eva-project-conversation-choice', view.project_conversation_choice);
    show('eva-project-conversation-status', !!view.project_conversation_status);
    label('eva-project-conversation-status', view.project_conversation_status ?? '');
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
    show('eva-memory-kind-label', view.memory_typed);
    control('eva-memory-kind', !view.memory_typed || editId !== null);
    show('eva-memory-review', !!view.memory_review);
    label('eva-memory-review-text', view.memory_review ?? '');
    patchList('eva-memory-items', view.memory_entries, entry => {
      const scopeRevision = view.scope_revision;
      const article = node('article');
      const details = node('details');
      details.append(node('summary', 'Source and validity'));
      for (const line of entry.details) details.append(node('p', line));
      article.append(node('strong', entry.key), node('pre', entry.value), details);
      if (typeof entry.report_source_revision === 'string') {
        const openSource = button('Open report source', () => {
          if (busy || projectBusy || !view?.connected || view.scope_revision !== scopeRevision ||
              !view.memory_entries.some(row => row.id === entry.id &&
                row.report_source_revision === entry.report_source_revision)) return;
          void act({operation: 'open_memory_report_source', scope_revision: scopeRevision,
            id: entry.id, entry_revision: entry.report_source_revision});
        });
        article.append(openSource);
        if (entry.report_source?.status) {
          const status = node('p', entry.report_source.status);
          status.role = 'status';
          article.append(status);
        }
        if (entry.report_source?.text) article.append(node('pre', entry.report_source.text));
      }
      article.append(button('Correct', () => {
          editId = entry.id;
          byId('eva-memory-key').value = entry.key;
          byId('eva-memory-key').readOnly = true;
          byId('eva-memory-kind').value = entry.kind ?? 'note';
          byId('eva-memory-kind').disabled = true;
          byId('eva-memory-value').value = entry.value;
          byId('eva-memory-value').focus();
          show('eva-memory-reset', true);
        }),
        button('Review confidence', () => void act({
          operation: 'assess_memory', scope_revision: scopeRevision, id: entry.id,
          assessment: byId('eva-memory-confidence').value,
          half_life_days: byId('eva-memory-half-life').value,
        })),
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
    schedulePresentation();
  }

  async function call(action, onReceipt, admissible = () => true) {
    if (!invoke || inFlight) return false;
    busy = !['snapshot', 'displayed', 'notice_displayed'].includes(action.operation);
    updateControls();
    try {
      inFlight = invoke('eva_work_card', {action});
      const result = await inFlight;
      if (!admissible(result)) return false;
      if (action.operation !== 'snapshot') localError = '';
      // The receipt can switch panes or conversations. Clear the sent
      // draft before render restores another draft with identical text.
      if (action.operation === 'send' && result?.available === true && input.value === action.text) {
        input.value = '';
        draftEditScope = null;
        byId('eva-model-role').value = 'work';
        saveDraft();
      }
      render(result);
      onReceipt?.(result);
      return result?.available === true;
    } catch (error) {
      if (active && action.operation !== 'snapshot' && admissible()) {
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

  function act(action, onReceipt, admissible = () => true) {
    if (queuedActions >= 8) {
      if (active) label('eva-status', 'Eva is still processing recent actions. Try again in a moment.');
      return Promise.resolve(false);
    }
    const generation = openGeneration;
    queuedActions++;
    const receipt = controlQueue.then(async () => {
      if (inFlight) await inFlight.catch(() => {});
      return generation === openGeneration && admissible() && call(action, onReceipt, admissible);
    }).finally(() => {
      queuedActions--;
      void flushSnapshots();
    });
    controlQueue = receipt.catch(() => {});
    return receipt;
  }

  async function continueOriginalConversation() {
    if (byId('eva-continue-original-conversation').disabled) return;
    const scopeRevision = view.scope_revision, generation = openGeneration;
    let target;
    const accepted = await act({operation: 'continue_original_conversation', scope_revision: scopeRevision}, receipt => {
      target = receipt.project_conversation_target;
    });
    if (!accepted || !target || !active || generation !== openGeneration ||
        view.scope_revision !== scopeRevision || !view.project_conversation_pending) return;
    let switched = false;
    try {
      switched = await activateConversationPane?.(target);
    } catch {
      // The native Work Card records unavailability for this attempt.
    }
    if (!active || generation !== openGeneration) return;
    if (!switched) {
      await act({operation: 'original_conversation_unavailable', scope_revision: scopeRevision});
    } else {
      await refresh();
    }
  }

  function clearProjectChoices() {
    byId('eva-project-choices').replaceChildren();
    show('eva-project-review', false);
    label('eva-project-status', '');
  }

  async function requestProject(action) {
    if (projectBusy || !view?.can_choose_project || view.project_conversation_pending) return;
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

  async function flushSnapshots() {
    if (refreshing || inFlight || queuedActions) return;
    refreshing = true;
    try {
      while (refreshRequested && !inFlight && !queuedActions) {
        refreshRequested = false;
        await call({operation: 'snapshot'});
      }
    } finally {
      refreshing = false;
    }
  }

  function refresh() {
    refreshRequested = true;
    return flushSnapshots();
  }

  function schedulePresentation() {
    if (!active || document.hidden || presentationQueued) return;
    const runFrame = document.defaultView?.requestAnimationFrame?.bind(document.defaultView);
    if (!runFrame) return;
    presentationQueued = true;
    const generation = openGeneration;
    runFrame(() => runFrame(() => {
      presentationQueued = false;
      if (!active || document.hidden) return;
      if (generation !== openGeneration) {
        schedulePresentation();
        return;
      }
      const bottom = replies.scrollHeight - replies.scrollTop - replies.clientHeight < 28;
      const line = bottom && view?.lines.at(-1);
      const notice = byId('eva-attention').open && view?.notice;
      if (line?.reply) notePresented('displayed', line.id);
      if (notice) notePresented('notice_displayed', notice.id);
    }));
  }

  function notePresented(operation, id) {
    if (acknowledged.has(id)) return;
    acknowledged.add(id);
    if (acknowledged.size > 24) acknowledged.delete(acknowledged.values().next().value);
    void act({operation, id}).then(accepted => {
      if (!accepted) acknowledged.delete(id);
    });
  }

  async function start() {
    if (!invoke) return;
    if (typeof Channel === 'function') {
      const stream = new Channel();
      stream.onmessage = () => void refresh();
      try {
        await invoke('eva_work_card_watch', {stream});
      } catch {
        // A build without the native card still resolves its availability.
      }
    }
    await refresh();
  }

  async function open({focusAttention = false, explain = false} = {}) {
    if (!invoke) return;
    const opening = !active;
    if (opening) {
      active = true;
      openGeneration++;
      opener = document.activeElement;
      main.classList.add('eva-open');
      root.hidden = false;
      if (view) restoreDraft();
      updateLayout();
      toggle.setAttribute('aria-expanded', 'true');
    }
    // In docked mode the PTY remains writable. Move focus before the
    // snapshot request, and never take it back when the reply arrives.
    if (focusAttention) {
      byId('eva-attention').open = true;
      byId('eva-attention-heading').focus();
    } else (input.disabled ? byId('eva-close') : input).focus({preventScroll: true});
    if (opening) {
      const generation = openGeneration;
      await refresh();
      if (!active || generation !== openGeneration) return;
      void refreshAttention(true);
    }
    if (explain) {
      if (!input.value) input.value = 'Explain this selected terminal output.';
      await reviewSelection();
    }
  }

  function close(restoreFocus = true) {
    byId('eva-failed-execution-id').value = '';
    plans.close();
    const cancelWorkspace = workspaceContext.cancelAction();
    workspaceContext.reset();
    if (!active) return;
    if (cancelWorkspace) {
      // Retire the captured packet in the same queue as its upload and send.
      // A reply to a closing card must not repaint a newly opened card.
      const retirement = controlQueue.then(async () => {
        if (inFlight) await inFlight.catch(() => {});
        await invoke('eva_work_card', {action: cancelWorkspace});
      });
      controlQueue = retirement.catch(() => {});
    }
    active = false;
    syncLook();
    openGeneration++;
    saveDraft();
    main.classList.remove('eva-open', 'eva-docked');
    root.hidden = true;
    setTerminalCovered(false, restoreFocus);
    toggle.setAttribute('aria-expanded', 'false');
    for (const id of ['eva-replies', 'eva-attention-items', 'eva-memory-items', 'eva-history-source-items', 'eva-compacted-source-items']) {
      const target = byId(id);
      signatures.delete(id);
      target.replaceChildren();
    }
    byId('eva-history-sources').open = false;
    byId('eva-owner-details').open = false;
    label('eva-owner-location', '');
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
    if (sending || !view?.connected) return;
    const text = input.value;
    if (utf8.encode(text).byteLength > 8192) {
      label('eva-status', 'Enter a message of at most 8192 UTF-8 bytes.');
      return;
    }
    const share = view?.selection ? root.querySelector('input[name="eva-share"]:checked').value : null;
    const role = !byId('eva-model-role-control').hidden ? byId('eva-model-role').value : 'work';
    const generation = openGeneration;
    const action = {operation: 'send', text, share, role};
    if (draftEditScope) action.edit_scope = draftEditScope;
    // Enter may queue behind the opening snapshot. Only dispatch this
    // draft if the refreshed target is still the one the user saw.
    const {pane, conversation_id, scope_revision} = view;
    const current = () => active && openGeneration === generation && view?.connected && view.pane === pane &&
      view.conversation_id === conversation_id && view.scope_revision === scope_revision;
    // The queue can wait for a snapshot before it sets busy. Don't let
    // another Enter or click enqueue the same draft during that gap.
    sending = true;
    if (document.activeElement === byId('eva-send')) input.focus({preventScroll: true});
    control('eva-send', true);
    try {
      await act(action, undefined, current);
    } finally {
      sending = false;
      updateControls();
    }
  }
  function clearMemoryEditor() {
    editId = null;
    byId('eva-memory-edit').reset();
    byId('eva-memory-key').readOnly = false;
    byId('eva-memory-kind').disabled = !view?.memory_typed;
    show('eva-memory-reset', false);
  }

  toggle.addEventListener('click', () => active ? close() : void open());
  // The navigation rail is outside the covered terminal. Release the
  // full-width card before the destination tries to focus an inert child.
  document.addEventListener('click', event => {
    if (!active || !coveredScroll || event.defaultPrevented) return;
    const target = event.target.closest?.('button');
    if (!target || target.disabled || target.getAttribute('aria-haspopup') === 'dialog') return;
    if (target.closest('#workspace-nav, #terminal-modes, #show-session-tools')) close(false);
  }, true);
  tools.addEventListener('aether-center-change', () => {
    if (active && coveredScroll && tools.dataset.center) close(false);
  });
  const layoutObserver = document.defaultView?.ResizeObserver;
  // Font zoom changes how many columns fit without resizing the viewport.
  if (invoke) document.addEventListener('aether-terminal-font', updateLayout);
  // WebKit can expose the resized window to hit testing before it delivers
  // the observer callback. Drop a dock that no longer fits on that frame.
  if (invoke) document.defaultView?.addEventListener('resize', () => {
    if (active && main.classList.contains('eva-docked')) updateLayout();
  });
  if (invoke && layoutObserver) {
    const observer = new layoutObserver(updateLayout);
    for (const element of [main, header, viewport]) observer.observe(element);
  }
  byId('eva-close').addEventListener('click', () => close());
  for (const id of ['eva-skin', 'eva-motion']) byId(id).addEventListener('change', updateLook);
  byId('eva-look-reset').addEventListener('click', () => {
    if (!active || !currentLook || busy) return;
    resetLook();
    updateLook();
  });
  byId('eva-look-apply').addEventListener('click', async () => {
    updateLook();
    if (byId('eva-look-apply').disabled) return;
    const expected = currentLook, picked = pickedLook();
    requestedLook = picked;
    updateLook();
    const sent = await act({operation: 'appearance', expected, ...picked},
      undefined, () => active && currentLook === expected);
    if (!sent && requestedLook === picked) {
      requestedLook = null;
      updateLook();
    }
  });
  for (const expression of EXPRESSIONS) {
    byId(`eva-expression-${expression}`).addEventListener('click', async () => {
      if (!active || !view?.available || busy) return;
      try {
        await invoke('eva_expression', {expression});
      } catch (error) {
        localError = String(error?.message ?? error);
        label('eva-status', localError);
      }
    });
  }
  byId('eva-latest').addEventListener('click', scrollLatest);
  replies.addEventListener('scroll', schedulePresentation, {passive: true});
  byId('eva-attention').addEventListener('toggle', schedulePresentation);
  document.addEventListener('visibilitychange', schedulePresentation);
  document.defaultView?.addEventListener('focus', () => {
    if (active) void refresh();
  });
  // Only selection availability depends on terminal gestures. Updating plans
  // and task controls on every key release also invalidates the hidden panel.
  for (const event of ['pointerup', 'keyup']) terminal.addEventListener(event, () => {
    if (active) updateSelectionControl();
  });
  byId('eva-review-selection').addEventListener('click', () => void reviewSelection());
  byId('eva-review-failed-command').addEventListener('click', async () => {
    updateControls();
    if (byId('eva-review-failed-command').disabled) return;
    if (view.failed_output_available && view.workspace_context_supported && Number.isSafeInteger(view.scope_revision)) {
      await reviewFailedOutput();
    } else if (view.failed_command_available && await act({operation: 'review_failed_command'}) && !input.value) {
      input.value = 'Explain why this command failed.';
      updateControls();
    }
  });
  async function reviewFailedOutput(target, current = () => true) {
    const revision = view?.scope_revision, generation = openGeneration, pane = view?.pane;
    const previousPacket = view?.workspace_review?.packet_id;
    let reviewedPacket = null;
    const admitted = receipt => active && generation === openGeneration && view?.connected &&
      view.workspace_context_supported && view.scope_revision === revision && view.pane === pane && current() &&
      (!receipt || receipt.scope_revision === revision && receipt.pane === pane) &&
      (target === undefined || canReviewFailedTarget(true, target.kind !== 'archived'));
    if (!admitted()) return false;
    const action = {operation: 'review_failed_output', scope_revision: revision};
    if (target !== undefined) action.target = target;
    const accepted = await act(action, receipt => {
      if (receipt?.scope_revision === revision) reviewedPacket = receipt.workspace_review?.packet_id;
    }, admitted);
    if (accepted && admitted() && reviewedPacket && reviewedPacket !== previousPacket &&
        view.workspace_review?.packet_id === reviewedPacket) {
      if (!workspaceContext.question.value) workspaceContext.question.value = 'Explain why this command failed.';
      updateControls();
      workspaceContext.question.focus({preventScroll: true});
      return true;
    }
    return false;
  }
  byId('eva-failed-execution-id').addEventListener('input', updateControls);
  byId('eva-review-failed-execution').addEventListener('click', () => {
    updateControls();
    if (byId('eva-review-failed-execution').disabled) return;
    const value = byId('eva-failed-execution-id').value;
    const target = failedExecutionTarget(value);
    if (target) void reviewFailedOutput(target, () => byId('eva-failed-execution-id').value === value);
  });
  byId('eva-failed-execution-id').addEventListener('keydown', event => {
    if (event.key === 'Enter') { event.preventDefault(); if (!event.repeat && !event.isComposing) byId('eva-review-failed-execution').click(); }
  });
  // Escape restores focus to a live terminal. Keep its repeats there
  // from becoming PTY input, including GTK restarts after modifier changes.
  const held = createHeldKeys();
  document.addEventListener('keydown', event => {
    if (held.blocks(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, true);
  document.addEventListener('keyup', held.release, true);
  document.defaultView?.addEventListener?.('blur', held.clear);
  root.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229 || event.key === 'Process') {
      held.holdComposition(event);
      return;
    }
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.preventDefault();
    if (event.repeat) return;
    held.hold(event);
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
  input.addEventListener('input', () => {
    if (input.value === '') draftEditScope = null;
    updateControls();
  });
  input.addEventListener('compositionstart', () => { composing = true; updateControls(); });
  input.addEventListener('compositionend', () => { composing = false; updateControls(); });
  input.addEventListener('blur', () => { composing = false; updateControls(); });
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
    // Keep the first Shift+Enter newline native. Releasing Shift while
    // Enter is still held must not turn it into a send.
    if (event.key === 'Enter' && !event.repeat && !event.defaultPrevented) held.hold(event);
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
  byId('eva-locate-previous-owner').addEventListener('click', () => {
    if (active && !busy && view?.owner_wait?.can_locate) {
      void act({operation: 'locate_previous_owner'});
    }
  });
  on('eva-presence-follow', 'presence', () => ({mode: 'follow_me'}));
  on('eva-presence-stay', 'presence', () => ({mode: 'stay_here'}));
  byId('eva-continue-original-conversation').addEventListener('click', () => void continueOriginalConversation());
  on('eva-start-project-conversation', 'start_project_conversation', () => ({scope_revision: view.scope_revision}));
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
      kind: view?.memory_typed ? byId('eva-memory-kind').value : null,
    });
  });

  return {
    available: () => !!view?.available,
    layoutChanged: () => layoutChanged?.(),
    isOpen: () => active,
    start: () => void start(),
    open,
    close,
    act,
    canReviewFailedTarget,
    async reviewFailedTarget(target, current = () => true) {
      const revision = view?.scope_revision, generation = openGeneration + (active ? 0 : 1);
      if (!canReviewFailedTarget() || !current()) return false;
      if (target?.kind !== 'command_block' || !target.owner ||
          !/^[1-9][0-9]{0,19}$/.test(target.selection?.sequence ?? '') ||
          !/^[0-9a-f]{64}$/.test(target.selection?.revision ?? '')) return false;
      const captured = {kind: 'command_block', owner: {...target.owner}, selection: {...target.selection}};
      await open();
      if (openGeneration !== generation || view?.scope_revision !== revision || !current()) return false;
      return reviewFailedOutput(captured, current);
    },
    async reviewWorkspaceContext(identity, revision) {
      await open();
      if (!active || !view?.connected || !view.workspace_context_supported ||
          !Number.isSafeInteger(view.scope_revision)) {
        throw new Error('The current Eva connection cannot review project materials.');
      }
      const generation = openGeneration;
      if (!await act({operation: 'review_workspace_context', scope_revision: view.scope_revision,
        identity: {...identity}, revision}) || generation !== openGeneration) {
        throw new Error('Eva could not prepare these project materials for review.');
      }
      workspaceContext.question.focus({preventScroll: true});
    },
    async pauseCloud() {
      await open();
      await act({operation: 'provider', action: {kind: 'mode', mode: 'local'}});
      byId('eva-provider').open = true;
    },
  };
}
