import {changeHeaderOffset, entryReferences, installConversationFiles} from './codex-ide-files.js';
import {installConversationSearch} from './codex-ide-search.js';
import {installConversationNavigation} from './codex-ide-navigation.js';
import {installCodexDrafts} from './codex-ide-drafts.js';
import {renderMarkdownPreview} from './file-preview-markdown.js';
import {isMarkdownPath} from './file-preview-syntax.js';
import {copyText, renderFileSource, renderReply, setLabel, syncElements} from './codex-ide-render.js';

const MARKDOWN_HINT = /(?:^|\n)(?: {0,3}(?:#{1,6}[ \t]+|[-+*][ \t]+|\d+[.)][ \t]+|>[ \t]?|```|~~~)|\|.+\|)|`[^`\n]+`|\*\*[^*\n]+?\*\*/;

function hasMarkdownSyntax(text) {
  return typeof text === 'string' && MARKDOWN_HINT.test(text);
}

// Reconcile the live controls on every snapshot. Rewriting an identical
// reflected property can still invalidate styles or notify an observer.
function setProperty(target, key, value) {
  if (target[key] !== value) target[key] = value;
}
function setDisabled(disabled, ...controls) {
  for (const control of controls) {
    if (control && control.disabled !== disabled) control.disabled = disabled;
  }
}
function setExpanded(button, expanded) {
  const value = String(expanded);
  if (button.getAttribute?.('aria-expanded') !== value) button.setAttribute('aria-expanded', value);
}

export function installCodexIde(document, invoke) {
  const panel = document.querySelector('#codex-ide-panel');
  if (!panel?.ownerDocument) return;
  const get = id => document.querySelector('#codex-ide-' + id);
  const open = document.querySelector('#codex-ide-open');
  const choose = get('choose'), close = get('close'), hide = get('hide'), send = get('send'), input = get('input');
  const intro = get('intro'), composeHint = get('compose-hint'), steer = get('steer');
  const status = get('status'), root = get('root'), meta = get('meta'), plan = get('plan'), reasoning = get('reasoning');
  const progress = get('progress'), progressToggle = get('progress-toggle');
  const items = get('entries'), approval = get('approval'), approvalTitle = get('approval-title'), approvalText = get('approval-text');
  const allow = get('allow'), deny = get('deny'), interrupt = get('interrupt'), fresh = get('new');
  const review = get('review'), reviewText = get('review-text'), expand = get('review-open');
  const refresh = get('refresh'), older = get('older'), archive = get('archive');
  const retryHistory = get('retry-history');
  const permission = get('permission');
  const threadFilter = get('thread-filter'), modelSelect = get('model'), effortSelect = get('effort');
  const threads = get('threads'), preview = get('preview'), previewBody = get('preview-body');
  let lease = null, snapshot = null, busy = false, ticket = 0, timer = null, polling = null, previewTicket = 0;
  let pollFailures = 0, threadSignature = '', modelSignature = '', filterQuery = '';
  const tracksPopup = document.defaultView?.CSS?.supports?.('selector(select:open)');
  let threadOptionsDeferred = false, menuEpoch = 0;
  const expanded = new Set();
  const entryCache = new Map();
  const search = installConversationSearch(document, get, entryCache, target => {
    setProgress(false);
    if (target?.isActivity) expanded.add(target.id);
    transcript.searchChanged(target);
  }, (change, showingResults) => resizeTranscript(() => {
    setProgress(false);
    if (files.visible) files.show(false);
    files.endReview();
    if (!preview.hidden && (showingResults || document.defaultView?.matchMedia?.('(max-width:720px)').matches)) clearPreview();
    change();
  }));
  const transcript = installConversationNavigation(document, get, search, entryCache, () => files.endReview());
  const drafts = installCodexDrafts(document, get, showFile);
  let previewFromFiles = false;
  const files = installConversationFiles(document, get, {
    toggle:toggleFiles,
    resize:resizeTranscript,
    preview:file => showFile(file.raw, true),
    insert:file => drafts.appendMessage(file.path, false),
    bindPress:(button, revision) => bindPress(button, () => revision() + ':' + drafts.generation),
    append:(text, options) => drafts.appendMessage(text, false, options),
    locateQuestion(key) {
      const row = entryCache.get(key);
      if (row?.kind !== 'user' || !(row.id > 0)) return;
      files.show(false);
      transcript.locate(row);
    },
    locate(file, change = false) {
      const row = entryCache.get(file.key);
      if (!row?.refs.some(ref => ref.path === file.path)) return;
      files.show(false);
      if (row.isActivity) expanded.add(row.id);
      let anchor;
      const text = row.content?.firstChild;
      if (change && row.itemType === 'fileChange' && row.refs.length > 1 && text?.nodeType === 3) {
        const at = changeHeaderOffset(text.data, file.raw);
        if (at > 0) {
          anchor = document.createRange();
          anchor.setStart(text, at);
          anchor.setEnd(text, at + 3);
        }
      }
      transcript.locate(row, anchor);
    },
  });
  const discard = get('discard');
  let navigation = null, turnEpoch = 0;
  let expired = false;
  let renderedOrder = [];
  let renderedRows = [];

  function schedule() {
    if (timer !== null || lease === null || expired || panel.hidden || polling) return;
    timer = setTimeout(poll, document.hidden ? 1000 : 100);
  }
  function controls() {
    const editable = lease !== null && !expired && !navigation;
    const working = !!(snapshot?.running || snapshot?.approval || drafts.awaitingTurn);
    setProperty(panel.dataset, 'working', String(working));
    const ready = editable && !!snapshot?.ready && !working && !busy;
    if (drafts.editable !== editable) {
      drafts.controls(editable);
      for (const row of renderedRows) {
        if (row.insert) row.insert.disabled = !editable;
        if (row.bodyBox) {
          for (const code of row.bodyBox.querySelectorAll('.codex-ide-quote-code')) code.disabled = !editable;
        }
      }
    }
    setDisabled(!ready, send, permission, fresh, threads, threadFilter, refresh);
    const retryable = !expired && canRetryHistory();
    setProperty(retryHistory, 'hidden', !retryable);
    setDisabled(!ready || !retryable, retryHistory);
    const canSteer = editable && snapshot?.ready && snapshot.running && !!snapshot.thread_id &&
      !snapshot.approval && !snapshot.approvals_pending && !drafts.awaitingTurn &&
      Number.isSafeInteger(snapshot.steer_token) && snapshot.steer_token > 0;
    setProperty(steer, 'hidden', !canSteer && !drafts.steering);
    drafts.steerControls(canSteer && !busy);
    if (permission) {
      setProperty(permission, 'hidden', lease === null);
      setProperty(permission, 'value', snapshot?.permission || 'workspace');
    }
    const hint = drafts.steering ? 'Waiting for Codex to confirm your instruction…' :
      canSteer ? 'Steer turn sends text now · Images need a new turn' :
      working && editable ? 'Draft your next message · It won’t send automatically' :
      'Ctrl+V attaches images · Ctrl+Enter sends · Ctrl+F finds · Esc hides';
    if (composeHint.textContent !== hint) composeHint.textContent = hint;
    setProperty(composeHint.dataset, 'working', String(working && editable));
    setDisabled(lease === null, get('find'), get('find-scope'), get('find-toggle'));
    setDisabled(!editable, get('files-toggle'));
    setProperty(choose, 'hidden', lease !== null);
    setProperty(intro, 'hidden', lease !== null);
    setDisabled(busy || lease !== null, choose);
    setDisabled(!editable && !expired, input);
    setProperty(input, 'readOnly', expired);
    setDisabled(!ready || !snapshot?.thread_id, archive);
    if (modelSelect) {
      const hasModels = Array.isArray(snapshot?.models) && snapshot.models.length > 0;
      setProperty(modelSelect, 'hidden', !hasModels);
      setDisabled(!ready || !hasModels, modelSelect);
    }
    if (effortSelect) {
      const activeModel = snapshot?.models?.find(m => m.id === snapshot?.selected_model) ?? snapshot?.models?.[0];
      const hasEfforts = Array.isArray(activeModel?.efforts) && activeModel.efforts.length > 0;
      setProperty(effortSelect, 'hidden', !hasEfforts);
      setDisabled(!ready || !hasEfforts, effortSelect);
    }
    if (older) {
      setProperty(older, 'hidden', !snapshot?.has_more_turns);
      setDisabled(!ready || !snapshot?.has_more_turns, older);
    }
    setDisabled(expired || busy || !snapshot?.running, interrupt);
    setDisabled(expired || busy || !snapshot?.approval, allow, deny);
    setDisabled(expired || !snapshot?.approval, expand);
    setExpanded(open, !panel.hidden);
  }
  function setStatus(message, isError = false) {
    setLabel(status, message);
    if (status.dataset) setProperty(status.dataset, 'error', String(isError));
  }
  function error(e) { setStatus(String(e?.message ?? e), true); }
  function clearPreview() {
    previewTicket++;
    previewFromFiles = false;
    drafts.setPreview(null);
    preview.hidden = true;
    get('preview-title').textContent = '';
    previewBody.replaceChildren();
  }
  function resizeTranscript(change, position = transcript.capture()) {
    change();
    transcript.restore(renderedRows, position);
    return position;
  }
  function toggleFiles(visible) {
    setProgress(false);
    resizeTranscript(() => {
      if (visible) search.hideResults();
      clearPreview();
      files.show(visible);
    });
    if (!visible) get('files-toggle').focus();
  }
  function closePreview() {
    if (previewFromFiles) toggleFiles(true);
    else resizeTranscript(clearPreview);
  }
  async function poll() {
    timer = null;
    if (lease === null || expired || panel.hidden || polling) return;
    const at = ticket, active = lease;
    polling = active;
    try {
      const next = await invoke('codex_ide_snapshot', {lease:active, revision:snapshot?.revision ?? null});
      if (at !== ticket || active !== lease) return;
      pollFailures = 0;
      if (next) render(next);
      else if (!document.hidden) {
        if (threadOptionsDeferred) renderThreadOptions();
        transcript.syncScroll();
      }
    } catch (e) {
      if (at === ticket) {
        pollFailures++;
        error(e);
        const msg = String(e?.message ?? e);
        if (msg.includes('workspace changed') || msg.includes('Select a Codex workspace')) {
          // Leave the draft selectable, but retire late actions and previews.
          expired = true;
          ticket++;
          busy = false;
          polling = null;
          closeReview();
          search.excerpts.close(false);
          clearPreview(); files.reset();
          controls();
          drafts.retire(snapshot.threads);
          renderThreadOptions();
        }
      }
    } finally {
      if (at === ticket) {
        polling = null;
        if (pollFailures < 5) schedule();
      }
    }
  }
  function formatApproval(req) {
    if (!req) return '';
    const parts = [];
    if (req.summary) parts.push(req.summary);
    else parts.push(req.kind);
    // Summary fields can be truncated. Show the complete frozen request,
    // including the tail of long commands and every change.
    if (req.text) parts.push(req.text);
    else {
      if (req.cwd) parts.push('cwd: ' + req.cwd);
      if (req.command) parts.push('$ ' + req.command);
      if (req.diff) parts.push(req.diff);
    }
    return parts.join('\n\n');
  }
  function setProgress(expanded) {
    setProperty(progress, 'hidden', !expanded);
    setExpanded(progressToggle, expanded);
  }
  function renderProgress(snapshot, changed) {
    const steps = snapshot?.active_plan ?? '', thought = snapshot?.reasoning_summary ?? '';
    setProperty(progressToggle, 'hidden', !steps && !thought);
    if (changed || progressToggle.hidden) {
      setProgress(false);
      progress.scrollTop = 0;
    }
    setProperty(plan, 'hidden', !steps);
    setProperty(reasoning, 'hidden', !thought);
    if (plan.textContent === steps && reasoning.textContent === thought) return;
    if (plan.textContent !== steps) plan.textContent = steps;
    if (reasoning.textContent !== thought) reasoning.textContent = thought;
    const lines = steps.split('\n').filter(line => /^[✓▸○] /.test(line));
    const done = lines.filter(line => line.startsWith('✓ ')).length;
    const active = lines.find(line => line.startsWith('▸ '))?.slice(2);
    const total = lines.length + (steps.endsWith('…') ? '+' : '');
    const label = lines.length ? 'Plan ' + done + ' / ' + total : steps ? 'Plan' : 'Thinking';
    const summary = active || thought || (!lines.length && steps);
    progressToggle.textContent = summary ? label + ' · ' + summary : label;
    progressToggle.title = 'Show or hide progress and plan';
  }
  progressToggle.addEventListener('click', () => {
    setProgress(progress.hidden);
    if (!progress.hidden) progress.focus({preventScroll:true});
  });
  items.addEventListener('focusin', () => {
    setProgress(false);
    // On narrow screens the results cover the transcript. Reveal a link or
    // action reached by Tab before the reader can activate it.
    if (document.defaultView?.matchMedia?.('(max-width:720px)').matches) search.hideResults();
  });
  function renderAssistantBody(target, text, key) {
    renderReply(document, target, text, drafts.editable, key.startsWith('id:') ? (code, lang) => {
      if (panel.hidden || discard.open || entryCache.get(key)?.bodyBox !== target) return;
      drafts.appendCode(code, lang);
    } : null);
  }
  async function showFile(path, fromFiles = false) {
    if (lease === null || expired || navigation) return;
    setProgress(false);
    const at = ++previewTicket, session = lease;
    resizeTranscript(() => {
      search.hideResults();
      files.endReview();
      files.show(false);
      previewFromFiles = fromFiles;
      drafts.setPreview(null);
      preview.hidden = false; previewBody.replaceChildren(); get('preview-title').textContent = path;
      preview.scrollTop = previewBody.scrollTop = 0;
    });
    if (fromFiles) get('preview-close').focus({preventScroll:true});
    const pending = document.createElement('p'); pending.textContent = 'Loading workspace file…'; previewBody.append(pending);
    try {
      const file = await invoke('codex_ide_preview', {lease:session, path});
      if (at !== previewTicket || session !== lease) return;
      previewBody.replaceChildren();
      const displayPath = file.path || path;
      const location = file.line ? ':' + file.line + (file.column ? ':' + file.column : '') : '';
      get('preview-title').textContent = displayPath + location;
      if (file.mime === 'text/plain' && typeof file.text === 'string') {
        if (!file.line && file.path && isMarkdownPath(file.path)) {
          const md = document.createElement('div');
          md.className = 'codex-ide-markdown';
          renderMarkdownPreview(document, md, file.text);
          previewBody.append(md);
        } else {
          renderFileSource(document, previewBody, file);
        }
      } else if (['image/png','image/jpeg','image/gif','image/webp'].includes(file.mime)) {
        let data = file.base64;
        if (!data && Array.isArray(file.bytes) && file.bytes.length <= 8 * 1024 * 1024 &&
            file.bytes.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) {
          const chunks = [];
          for (let i = 0; i < file.bytes.length; i += 16384)
            chunks.push(String.fromCharCode(...file.bytes.slice(i, i + 16384)));
          data = btoa(chunks.join(''));
        }
        if (typeof data !== 'string' || !data) throw Error('Empty image preview.');
        const img = document.createElement('img'); img.alt = path;
        img.addEventListener('load', () => {
          if (at === previewTicket && session === lease) drafts.setPreview(file);
        });
        img.addEventListener('error', () => {
          if (at !== previewTicket || session !== lease) return;
          const message = document.createElement('p');
          message.textContent = 'Could not decode this image.';
          previewBody.replaceChildren(message);
        });
        img.src = 'data:' + file.mime + ';base64,' + data;
        previewBody.append(img);
      } else throw Error('Unsupported workspace preview.');
    } catch (e) {
      if (at !== previewTicket || session !== lease) return;
      const message = document.createElement('p'); message.textContent = String(e?.message ?? e);
      previewBody.replaceChildren(message);
    }
  }
  function buildEntryNode(entry, session, key, refs, pathSig) {
    const isActivity = entry.kind === 'activity';
    const isAssistant = entry.kind === 'assistant';
    const unconfirmed = entry.kind === 'status' && entry.item_type === 'unconfirmedInput';
    const emptyNotice = unconfirmed && !entry.text?.trim();
    const container = document.createElement(isActivity ? 'details' : 'article');
    container.className = 'codex-ide-entry codex-ide-' +
      (['user','assistant','activity','notice'].includes(entry.kind) ? entry.kind : 'notice');
    if (unconfirmed) container.className += ' codex-ide-unconfirmed';
    let heading = null, insert = null;
    if (isActivity) {
      container.open = expanded.has(entry.id);
      heading = document.createElement('summary');
      heading.addEventListener('click', () => files.endReview());
      heading.textContent = entry.text || 'Tool activity';
      container.append(heading);
      container.addEventListener('toggle', () => {
        if (entryCache.get(key)?.node !== container || search.autoExpanded(container)) return;
        if (container.open) expanded.add(entry.id);
        else expanded.delete(entry.id);
      });
    } else {
      const head = document.createElement('div');
      head.className = 'codex-ide-entry-head';
      heading = document.createElement('strong');
      heading.textContent = entry.kind === 'user'
        ? 'You'
        : entry.item_type === 'plan'
          ? 'Codex · Plan'
          : isAssistant
            ? 'Codex'
            : unconfirmed ? 'Send unconfirmed' : 'Session';
      head.append(heading);
      if (entry.id > 0 && (entry.kind === 'user' || isAssistant)) {
        insert = document.createElement('button');
        insert.type = 'button';
        insert.className = 'codex-ide-insert';
        insert.textContent = isAssistant ? 'Quote' : 'Reuse';
        insert.title = isAssistant ? 'Quote this reply in your draft' : 'Append this question to your draft without its attachments';
        insert.setAttribute('aria-controls', input.id);
        insert.disabled = !drafts.editable;
        insert.hidden = !entry.text?.trim();
        insert.addEventListener('click', () => {
          if (panel.hidden || discard.open || lease !== session || entryCache.get(key) !== cachedState) return;
          drafts.appendMessage(cachedState.text, isAssistant);
        });
        head.append(insert);
      }
      if (isAssistant || unconfirmed) {
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'codex-ide-copy';
        copyBtn.textContent = unconfirmed ? 'Copy text' : 'Copy';
        copyBtn.disabled = emptyNotice;
        copyBtn.addEventListener('click', () => {
          if (copyBtn.disabled || panel.hidden || discard.open || review.open ||
              lease !== session || entryCache.get(key) !== cachedState) return;
          return copyText(cachedState.text, copyBtn);
        });
        head.append(copyBtn);
      }
      container.append(head);
      if (unconfirmed) {
        const reminder = document.createElement('p');
        reminder.textContent = 'Check the conversation before resending manually. Copy text excludes attachments.';
        container.append(reminder);
      }
    }
    let content = null;
    let bodyBox = null;
    const rawText = isActivity ? (entry.details || entry.text || '') : (entry.text || '');
    if (isAssistant && hasMarkdownSyntax(rawText)) {
      bodyBox = document.createElement('div');
      renderAssistantBody(bodyBox, rawText, key);
      container.append(bodyBox);
    } else {
      content = document.createElement('pre');
      content.textContent = rawText;
      if (emptyNotice) content.hidden = true;
      container.append(content);
    }
    const cachedState = {
      key,
      id: entry.id,
      kind: entry.kind,
      paths: entry.paths?.slice(),
      node: container,
      insert,
      heading,
      content,
      bodyBox,
      isActivity,
      isAssistant,
      rich: Boolean(bodyBox),
      text: entry.text || '',
      details: entry.details || '',
      itemType: entry.item_type || '',
      status: entry.status || '',
      links:[],
    };
    updateLinks(cachedState, refs, pathSig);
    return cachedState;
  }
  function updateLinks(row, refs, pathSig) {
    const previous = new Map(row.refs?.map((ref, i) => [ref.raw, row.links[i]]));
    const body = Array.from(row.node.children).slice(0, row.node.children.length - row.links.length);
    row.refs = refs;
    row.pathSig = pathSig;
    row.links = refs.map(ref => {
      if (previous.has(ref.raw)) return previous.get(ref.raw);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'codex-ide-path';
      button.textContent = 'Preview ' + ref.path + ref.location;
      button.addEventListener('click', () => {
        if (entryCache.get(row.key) === row && row.links.includes(button)) void showFile(ref.raw);
      });
      return button;
    });
    if (row.links.length || previous.size) syncElements(row.node, [...body, ...row.links]);
  }
  function canRetryHistory() {
    return snapshot?.ready && snapshot.error && snapshot.thread_id && !snapshot.entries.length;
  }
  function renderThreadOptions() {
    if (!snapshot) return;
    // WebKit keeps a separate native menu and reports the selected index.
    // Reordering its DOM options mid-click can resume a different thread.
    // An idle poll also flushes pending updates if the user cancels.
    // Older WebKitGTK keeps the select active while its native popup
    // takes focus away from the document. Focus on the select alone is
    // not enough to pause updates during ordinary keyboard navigation.
    const popupOpen = tracksPopup ? threads.matches(':open') :
      document.activeElement === threads && document.hasFocus?.() === false;
    if (popupOpen) {
      threadOptionsDeferred = true;
      return;
    }
    threadOptionsDeferred = false;
    menuEpoch = turnEpoch;
    const query = filterQuery.trim().toLowerCase();
    // Only the first, complete token can select a status. A doubled @
    // escapes it. Search literal titles and IDs, never note or draft text.
    const prefix = /^(@@?)(review|draft|work|both)(?:\s+|$)/u.exec(query);
    const mode = prefix?.[1] === '@' ? prefix[2] : null;
    const text = mode ? query.slice(prefix[0].length) : prefix ? query.slice(1) : query;
    const visibleThreads = query ? snapshot.threads.filter(t => {
      if (mode === 'review' && !files.hasReview(t.id)) return false;
      if (mode === 'draft' && !drafts.hasDraft(t.id)) return false;
      if (mode === 'work' && !drafts.hasDraft(t.id) && !files.hasReview(t.id)) return false;
      if (mode === 'both' && (!drafts.hasDraft(t.id) || !files.hasReview(t.id))) return false;
      return !text || (t.title || t.id).toLowerCase().includes(text) || t.id.toLowerCase().includes(text);
    }) : snapshot.threads;
    const nextSig = `${query}\u0001` + visibleThreads.map(t =>
      `${t.id}\0${t.title || t.id}\0${drafts.hasDraft(t.id)}\0${files.hasReview(t.id)}`).join('\n');
    if (nextSig !== threadSignature || threads.children.length === 0) {
      threadSignature = nextSig;
      threads.replaceChildren();
      const placeholder = document.createElement('option');
      placeholder.value = '';
      placeholder.textContent = query ? `Matching conversations (${visibleThreads.length})` : 'Project conversations';
      threads.append(placeholder);
      for (const thread of visibleThreads) {
        const option = document.createElement('option');
        option.value = thread.id;
        option.textContent = (drafts.hasDraft(thread.id) ? 'Draft · ' : '') +
          (files.hasReview(thread.id) ? 'Review · ' : '') + (thread.title || thread.id);
        threads.append(option);
      }
    }
    const visible = visibleThreads.some(t => t.id === snapshot.thread_id);
    // Selecting an already selected native option does not fire change.
    // Leave the placeholder selected when the first history request failed.
    setProperty(threads, 'value', visible && !canRetryHistory() ? snapshot.thread_id : '');
  }
  function renderModelSelectors() {
    if (!snapshot || !modelSelect || !effortSelect) return;
    const models = Array.isArray(snapshot.models) ? snapshot.models : [];
    const nextModelSig = models.map(m => `${m.id}\0${m.label}\0${(m.efforts || []).join(',')}`).join('\n');
    if (nextModelSig !== modelSignature) {
      modelSignature = nextModelSig;
      modelSelect.replaceChildren();
      for (const m of models) {
        const option = document.createElement('option');
        option.value = m.id;
        option.textContent = m.label || m.id;
        modelSelect.append(option);
      }
    }
    if (models.length > 0) {
      const activeId = snapshot.selected_model || models[0].id;
      setProperty(modelSelect, 'value', activeId);
      const activeModel = models.find(m => m.id === activeId) ?? models[0];
      const efforts = Array.isArray(activeModel?.efforts) ? activeModel.efforts : [];
      const curEfforts = Array.from(effortSelect.children, c => c.value).join(',');
      if (curEfforts !== efforts.join(',')) {
        effortSelect.replaceChildren();
        for (const e of efforts) {
          const option = document.createElement('option');
          option.value = e;
          option.textContent = 'Effort: ' + e;
          effortSelect.append(option);
        }
      }
      if (efforts.length > 0) {
        setProperty(effortSelect, 'value', snapshot.selected_effort && efforts.includes(snapshot.selected_effort)
          ? snapshot.selected_effort
          : (activeModel.default_effort || efforts[0]));
      }
    }
  }
  function render(view) {
    if (expired) return;
    if (!view || !Number.isInteger(view.lease) || !view.snapshot) throw Error('Invalid Codex session response.');
    if (lease !== null && lease !== view.lease) return;
    if (snapshot && snapshot.revision > view.snapshot.revision) return;
    const thread = view.snapshot.thread_id ?? null;
    const previousThread = snapshot?.thread_id ?? null;
    const projectChanged = !snapshot || snapshot.root !== view.snapshot.root;
    const changed = projectChanged || thread !== previousThread;
    const position = changed ? null : transcript.capture();
    const approvalChanged = changed || snapshot?.approval?.token !== view.snapshot.approval?.token;
    if (changed || snapshot?.running !== view.snapshot.running) turnEpoch++;
    if (approvalChanged) closeReview();
    lease = view.lease; snapshot = view.snapshot;
    if (changed) {
      clearPreview();
      files.switchThread(previousThread, thread, projectChanged,
        navigation?.action === 'archive' && thread === null);
      search.switchConversation();
      drafts.switchTo(thread, projectChanged);
      expanded.clear();
      entryCache.clear();
      renderedOrder = [];
    }
    if (projectChanged) {
      filterQuery = threadFilter.value = '';
      navigation = null;
    }
    if (navigation && (thread === navigation.target && (changed || snapshot.revision > navigation.revision) ||
        snapshot.revision > navigation.revision && snapshot.error)) navigation = null;
    drafts.reconcile(snapshot);
    if (root.title !== snapshot.root) root.title = snapshot.root;
    setLabel(root, snapshot.root);
    setStatus(snapshot.error ?? snapshot.status, Boolean(snapshot.error));
    if (meta) {
      setProperty(meta, 'hidden', !snapshot.token_summary);
      setLabel(meta, snapshot.token_summary || '');
    }
    renderProgress(snapshot, changed);
    const retained = new Set();
    const nextOrder = [];
    const nextNodes = [];
    let structureChanged = changed, refsChanged = false, newOutput = false;
    for (let idx = 0; idx < snapshot.entries.length; idx++) {
      const entry = snapshot.entries[idx];
      const key = entry.id > 0 ? `id:${entry.id}` : `pending:${idx}:${entry.kind}`;
      if (entry.kind === 'activity') retained.add(entry.id);
      nextOrder.push(key);
      const cached = entryCache.get(key);
      const sameType = cached && cached.kind === entry.kind && cached.itemType === (entry.item_type || '');
      // Unchanged history needs no path extraction, Markdown or match scan
      // when a single reply streams or only the approval state changes.
      if (sameType && cached.text === (entry.text || '') && cached.details === (entry.details || '') &&
          (entry.item_type !== 'fileChange' || cached.status === (entry.status || '')) &&
          (cached.paths ?? []).length === (entry.paths ?? []).length &&
          (cached.paths ?? []).every((path, i) => path === entry.paths[i])) {
        nextNodes.push(cached.node);
        continue;
      }
      // Concurrent turns can revise an earlier activity while the last
      // message stays unchanged. Loading old history alone is not live output.
      if (cached || (idx === snapshot.entries.length - 1 && entry.id > 0)) newOutput = true;
      const refs = entryReferences(snapshot.root, entry);
      const pathSig = refs.map(ref => (ref.change ? '+' : '=') + ref.raw).join('\0');
      const wantsRich = entry.kind === 'assistant' && hasMarkdownSyntax(entry.text || '');
      // Replacing an unconfirmed message retires its original Copy text button.
      if (sameType && cached.rich === wantsRich && entry.item_type !== 'unconfirmedInput') {
        // A change can finish or receive a replacement diff without any
        // path changing. The Files review checkmarks depend on this too.
        if (entry.item_type === 'fileChange') {
          cached.status = entry.status || '';
          refsChanged = true;
        }
        // The Files timeline also searches confirmed prompts, including
        // edits that did not add or remove any project references.
        if (entry.kind === 'user' && entry.id > 0 && cached.text !== entry.text) refsChanged = true;
        if (cached.pathSig !== pathSig) {
          updateLinks(cached, refs, pathSig);
          refsChanged = true;
        }
        if (cached.isActivity && cached.text !== (entry.text || '')) {
          cached.heading.textContent = entry.text || 'Tool activity';
          cached.text = entry.text || '';
        }
        const nextBody = cached.isActivity ? (entry.details || entry.text || '') : (entry.text || '');
        if (cached.rich && cached.bodyBox) {
          if (cached.text !== nextBody) {
            renderAssistantBody(cached.bodyBox, nextBody, key);
            cached.text = nextBody;
          }
        } else if (cached.content && cached.content.textContent !== nextBody) {
          cached.content.textContent = nextBody;
          cached.text = entry.text || '';
        }
        cached.details = entry.details || '';
        cached.paths = entry.paths?.slice();
        if (cached.insert) cached.insert.hidden = !cached.text.trim();
        cached.matches = null;
        nextNodes.push(cached.node);
      } else {
        const built = buildEntryNode(entry, lease, key, refs, pathSig);
        entryCache.set(key, built);
        nextNodes.push(built.node);
        structureChanged = true;
      }
      if (entry.kind === 'activity' && entry.item_type === 'fileChange') {
        // Keep the timeline newest-first even when a single record repeats
        // the same normalized path. The regular Files view keeps its order.
        const paths = entry.paths ?? [];
        entryCache.get(key).changeRefs = refs.length === paths.length ? [...refs].reverse() :
          entryReferences(snapshot.root, {item_type:'fileChange', paths:paths.slice(0, 24).reverse()});
      }
    }
    if (!structureChanged && nextOrder.length === renderedOrder.length) {
      for (let i = 0; i < nextOrder.length; i++) {
        if (nextOrder[i] !== renderedOrder[i]) { structureChanged = true; break; }
      }
    } else {
      structureChanged = true;
    }
    const prepended = renderedOrder.length && nextOrder.indexOf(renderedOrder[0]) > 0;
    if (structureChanged) {
      syncElements(items, nextNodes);
      renderedOrder = nextOrder;
      renderedRows = nextOrder.map(key => entryCache.get(key));
      const keepKeys = new Set(nextOrder);
      for (const k of entryCache.keys()) if (!keepKeys.has(k)) entryCache.delete(k);
    }
    for (const id of expanded) if (!retained.has(id)) expanded.delete(id);
    renderThreadOptions();
    renderModelSelectors();
    setProperty(approval, 'hidden', !snapshot.approval);
    const pendingCount = snapshot.approvals_pending || (snapshot.approval ? 1 : 0);
    if (approvalTitle) {
      setLabel(approvalTitle, pendingCount > 1
        ? `Approval required (1 / ${pendingCount})`
        : 'Approval required');
    }
    const message = formatApproval(snapshot.approval);
    if (approvalText.textContent !== message) approvalText.textContent = message;
    if (approvalChanged) approvalText.scrollTop = 0;
    controls();
    files.refresh(renderedRows, refsChanged, !!snapshot.ready);
    search.refresh(renderedRows, structureChanged);
    transcript.restore(renderedRows, position, prepended, newOutput);
    schedule();
  }
  async function act(action, extra = {}) {
    if (lease === null || expired || busy || navigation) return false;
    if (!['decide','interrupt','send','sendimages','steer'].includes(action) && send.disabled) return false;
    const at = ticket, session = lease, project = snapshot.root;
    // An accepted action only queues a native request. Its receipt can still
    // show the old thread. Never send that draft while a switch is pending.
    if (action === 'resume' || action === 'new' || action === 'archive') {
      navigation = {action, target:action === 'resume' ? extra.thread : null, revision:snapshot.revision};
    }
    busy = true; controls();
    try {
      const next = await invoke('codex_ide_action', {lease:session, operation:{action, ...extra}});
      if (at !== ticket || session !== lease || snapshot.root !== project) return false;
      if (next?.lease !== session || next.snapshot?.root !== project) throw Error('Invalid Codex session response.');
      pollFailures = 0;
      render(next);
      return true;
    } catch (e) { if (at === ticket) { navigation = null; error(e); } return false; }
    finally { if (at === ticket) { busy = false; controls(); schedule(); } }
  }
  function hidePanel() {
    search.recent.close(false);
    search.picker.close(false);
    search.excerpts.close(false);
    closeReview();
    transcript.hide();
    panel.hidden = true;
    if (timer !== null) clearTimeout(timer);
    timer = null;
    controls();
    open.focus();
  }
  function show() {
    if (discard.open || review.open || search.recent.visible || search.picker.visible || search.excerpts.visible) return;
    if (panel.hidden) {
      panel.hidden = false;
      transcript.show();
    }
    controls();
    if (lease === null) choose.focus();
    else if (input.disabled) items.focus();
    else input.focus();
    schedule();
  }
  open.addEventListener('click', () => {
    if (!panel.hidden && lease !== null) hidePanel();
    else show();
  });
  hide?.addEventListener('click', hidePanel);
  // GTK can restart auto-repeat with repeat=false after a modifier changes.
  // Only Enter presses that started as line breaks may repeat in the editor.
  const heldEnter = new Map();
  document.addEventListener?.('keyup', event => heldEnter.delete(event.code || event.key), true);
  document.defaultView?.addEventListener?.('blur', () => heldEnter.clear());
  panel.addEventListener('keydown', event => {
    if (event.key === 'Enter' && event.target !== input) heldEnter.set(event.code || event.key, false);
    if (search.recent.visible) return search.recent.keydown(event);
    if (search.picker.visible) return search.picker.keydown(event);
    if (search.excerpts.visible) return search.excerpts.keydown(event);
    if (discard.open || review.open || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        (event.target === input && drafts.composing) || files.composing(event.target)) return;
    // Only a fresh, unmodified Escape may cancel an unsaved review note.
    // A dialog can return focus here while the key is still held.
    if (event.key === 'Escape' && (event.repeat || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey)) {
      event.preventDefault();
      return;
    }
    if (event.key === 'Escape' && !progress.hidden) {
      event.preventDefault();
      setProgress(false);
      if (event.target === progress) progressToggle.focus();
      return;
    }
    if (event.key === 'Escape' && event.target !== get('find')) {
      if (!preview.hidden) { event.preventDefault(); closePreview(); return; }
      if (files.escape()) { event.preventDefault(); return; }
    }
    if (search.keydown(event)) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (!preview.hidden) closePreview();
      else if (!files.escape()) hidePanel();
    }
  });
  document.addEventListener?.('visibilitychange', () => {
    if (document.hidden) heldEnter.clear();
    if (!document.hidden && lease !== null && !panel.hidden && !polling) {
      if (timer !== null) clearTimeout(timer);
      timer = null;
      void poll();
    }
  });
  choose.addEventListener('click', async () => {
    if (busy || lease !== null) return;
    // Disabling the chooser can leave WebKit focused on the document body.
    // A move to another control while the native picker is open wins, even
    // if that control is subsequently removed.
    const pickerFocus = target => target === choose || target === document.body;
    let restoreFocus = !panel.hidden && pickerFocus(document.activeElement);
    const moved = event => { if (!pickerFocus(event.target)) restoreFocus = false; };
    document.addEventListener?.('focusin', moved);
    const at = ++ticket; busy = true; controls(); setStatus('Choose the local project to authorize.');
    try {
      const next = await invoke('codex_ide_open', {});
      if (at !== ticket) return;
      restoreFocus = restoreFocus && lease === null && pickerFocus(document.activeElement);
      pollFailures = 0;
      render(next);
      if (restoreFocus && pickerFocus(document.activeElement) && !panel.hidden && !document.hidden &&
          document.hasFocus?.() !== false && !discard.open && !review.open && !input.disabled && !input.readOnly) {
        input.focus();
      }
    } catch (e) { if (at === ticket) error(e); }
    finally {
      document.removeEventListener?.('focusin', moved);
      if (at === ticket) { busy = false; controls(); schedule(); }
    }
  });
  close.addEventListener('click', () => {
    if (drafts.unsent || files.hasNotes) { discard.showModal(); return; }
    return closeSession();
  });
  get('keep').addEventListener('click', () => discard.close());
  get('discard-close').addEventListener('click', () => {
    if (!discard.open) return;
    discard.close();
    return closeSession();
  });
  async function closeSession() {
    closeReview();
    const active = lease, alreadyClosed = expired;
    expired = false;
    const closing = ++ticket; lease = snapshot = navigation = polling = null; busy = true;
    clearPreview(); files.reset(); search.reset(); transcript.reset(); drafts.switchTo(null, true);
    renderedRows = [];
    threadOptionsDeferred = false;
    pollFailures = 0; threadSignature = ''; modelSignature = ''; filterQuery = ''; renderedOrder = []; entryCache.clear();
    if (timer !== null) clearTimeout(timer);
    timer = null; panel.hidden = true; items.replaceChildren();
    threads.replaceChildren(); threads.value = '';
    if (threadFilter) threadFilter.value = '';
    if (modelSelect) { modelSelect.replaceChildren(); modelSelect.hidden = true; }
    if (effortSelect) { effortSelect.replaceChildren(); effortSelect.hidden = true; }
    root.title = '';
    root.textContent = 'No workspace selected';
    setStatus('Choose a workspace to connect.');
    if (meta) { meta.hidden = true; meta.textContent = ''; }
    renderProgress(null, true);
    approval.hidden = true; approvalText.textContent = '';
    input.value = ''; expanded.clear(); controls(); open.focus();
    try { if (!alreadyClosed) await invoke('codex_ide_close', {lease:active}); } catch (e) { error(e); }
    finally { if (ticket === closing) { busy = false; controls(); } }
  }
  get('preview-close').addEventListener('click', closePreview);
  // A Space release or mouse-up can land on a new draft, turn or request.
  // Keep the press bound to its original target. Assistive technologies
  // can still activate a button directly without a preceding press.
  function bindPress(button, identity) {
    let press = null;
    function arm() {
      press = {id:identity(), lease, thread:snapshot?.thread_id, disabled:button.disabled};
    }
    button.addEventListener('pointerdown', arm);
    button.addEventListener('pointercancel', () => { press = null; });
    button.addEventListener('keydown', event => {
      if (event.key !== ' ' && event.key !== 'Enter') return;
      if (event.repeat || event.isComposing || event.keyCode === 229 ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
        event.preventDefault();
        return;
      }
      arm();
    });
    return event => {
      const target = press;
      press = null;
      if (button.disabled || event?.detail > 1 || discard.open || review.open) return false;
      if (!target) return !(event?.detail > 0);
      return !target.disabled && target.lease === lease && target.thread === snapshot?.thread_id &&
        target.id === identity();
    };
  }
  const draftId = () => drafts.generation;
  const canSend = bindPress(send, draftId), canArchive = bindPress(archive, draftId);
  send.addEventListener('click', event => {
    if (!canSend(event)) event?.preventDefault();
  });
  get('form').addEventListener('submit', async event => {
    event.preventDefault();
    if (send.disabled || discard.open || review.open) return;
    const draft = drafts.capture(snapshot);
    if (!draft) return;
    if (!panel.hidden) input.focus();
    const accepted = await act(draft.action, draft.payload);
    draft.finish(accepted, snapshot);
    controls();
  });
  input.addEventListener('keydown', event => {
    if (event.key !== 'Enter') return;
    const code = event.code || event.key;
    if (event.isComposing || event.keyCode === 229 || drafts.composing || event.defaultPrevented) {
      heldEnter.set(code, false);
      return;
    }
    const newline = !event.ctrlKey && !event.metaKey && !event.altKey;
    if (event.repeat || heldEnter.has(code)) {
      if (!newline || !heldEnter.get(code)) {
        heldEnter.set(code, false);
        event.preventDefault();
      }
      return;
    }
    heldEnter.set(code, newline);
    if ((!!event.ctrlKey !== !!event.metaKey) && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (!send.disabled) get('form').requestSubmit();
    }
  });
  threadFilter?.addEventListener('input', () => {
    filterQuery = threadFilter.value || '';
    renderThreadOptions();
  });
  modelSelect?.addEventListener('change', () => {
    const model = modelSelect.value || null;
    const activeModel = snapshot?.models?.find(m => m.id === model);
    const effort = activeModel?.default_effort || activeModel?.efforts?.[0] || null;
    void act('configure', {model, effort});
  });
  permission?.addEventListener('change', () => {
    if (permission.disabled || !snapshot) return;
    const mode = permission.value;
    permission.value = snapshot.permission || 'workspace';
    void act('permission', {mode, revision:snapshot.revision});
  });
  effortSelect?.addEventListener('change', () => {
    const model = modelSelect?.value || snapshot?.selected_model || null;
    const effort = effortSelect.value || null;
    void act('configure', {model, effort});
  });
  fresh.addEventListener('click', () => { clearPreview(); void act('new'); });
  refresh?.addEventListener('click', () => { void act('refresh'); });
  archive.addEventListener('click', event => {
    if (!canArchive(event)) return;
    if (snapshot?.thread_id) {
      if (drafts.activeDraft) {
        setStatus('Send or clear this draft before archiving its conversation.');
        input.focus();
        return;
      }
      clearPreview();
      void act('archive', {thread: snapshot.thread_id});
    }
  });
  older?.addEventListener('click', () => { void act('older'); });
  const canRetry = bindPress(retryHistory, () => snapshot?.revision);
  retryHistory.addEventListener('click', event => {
    if (!canRetry(event) || !canRetryHistory()) return;
    clearPreview();
    void act('resume', {thread:snapshot.thread_id});
  });
  threads.addEventListener('change', async () => {
    const thread = threads.value;
    if (threadOptionsDeferred) {
      const valid = menuEpoch === turnEpoch && snapshot?.threads.some(t => t.id === thread);
      renderThreadOptions();
      if (!valid) return;
    }
    if (!thread || (thread === snapshot?.thread_id && !canRetryHistory())) return;
    clearPreview();
    const ok = await act('resume', {thread});
    if (!ok) renderThreadOptions();
  });
  const canSendSteer = bindPress(steer, () =>
    [turnEpoch, snapshot?.steer_token, drafts.generation].join(':'));
  steer.addEventListener('mousedown', event => {
    // Keep typing in the editor while WebKit dispatches the click.
    if (event.button === 0 && document.activeElement === input) event.preventDefault();
  });
  steer.addEventListener('click', async event => {
    if (panel.hidden || steer.hidden || !canSendSteer(event)) return;
    const request = drafts.captureSteer(snapshot);
    if (!request) return;
    input.focus();
    const queued = await act('steer', request.payload);
    request.finish(queued);
    controls();
  });
  const canInterrupt = bindPress(interrupt, () => turnEpoch);
  interrupt.addEventListener('click', event => {
    if (canInterrupt(event)) {
      drafts.cancelSteer();
      void act('interrupt');
    }
  });
  const requestId = () => snapshot?.approval?.token;
  for (const [button, allowed] of [[allow,true],[deny,false]]) {
    const canDecide = bindPress(button, requestId);
    button.addEventListener('click', event => {
      const token = requestId();
      if (canDecide(event) && token != null) void act('decide', {token, allow:allowed});
    });
  }
  // The expanded reader never makes a decision. A replacement request
  // closes the reader instead of changing the text under the user's eyes.
  const canExpand = bindPress(expand, requestId);
  expand.addEventListener('click', event => {
    if (!canExpand(event) || requestId() == null) return;
    reviewText.textContent = approvalText.textContent;
    review.showModal();
    reviewText.scrollTop = 0;
    reviewText.focus({preventScroll:true});
  });
  function closeReview() {
    if (review.open) review.close();
    if (reviewText.textContent) reviewText.textContent = '';
  }
  get('review-close').addEventListener('click', closeReview);
  review.addEventListener('close', () => { if (!review.open) reviewText.textContent = ''; });
  for (const area of [approvalText, reviewText]) {
    area.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
          event.altKey || event.shiftKey || approval.hidden) return;
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'a') {
        const selection = document.getSelection?.();
        if (selection) { event.preventDefault(); selection.selectAllChildren(area); }
      } else if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        area.scrollTop = event.key === 'Home' ? 0 : area.scrollHeight;
      }
    });
  }
  controls();
  return {render, show};
}
