// The remote catalog uses the observation transport. Continued terminals use
// the scoped attachment selected from a reviewed project.
import {installWorkspace} from './agent-workspace.js';
import {installProjectWorkingSet} from './project-working-set.js';
import {bindFilterInput} from './filter-input.js';
import {installEvidenceReader} from './evidence-reader.js';

const sameAnchor = (a,b) => a && b && a.conversation === b.conversation &&
  a.event_id === b.event_id && a.revision === b.revision;

function validSnapshot(state) {
  const text = value => typeof value === 'string' && value.length > 0;
  const doc = state.document;
  return text(state.source.view) && text(state.source.alias) && text(state.source.host_id) &&
    typeof state.connected === 'boolean' && typeof state.busy === 'boolean' && typeof state.query === 'string' &&
    Array.isArray(state.rows) && state.rows.every(row => text(row?.id)) &&
    Array.isArray(state.hits) && state.hits.every(hit => text(hit?.anchor?.conversation) &&
      text(hit.anchor.event_id) && text(hit.anchor.revision)) &&
    (!doc || (typeof doc.text === 'string' && state.hits.some(({anchor}) => sameAnchor(anchor,doc.anchor))));
}

export function installRemoteWorkspace(document, invoke, handoff) {
  const el = name => document.getElementById('rws-' + name);
  const select = el('conversation'), query = el('query'), status = el('status');
  let state = null, sequence = 0, intent = 0, pending = false, timer = null;
  let closingView = null, retryStatus = false, expectedHost = null, resultPage = 0;
  const workingSet = installProjectWorkingSet(document, invoke, () => state?.connected ? state.source : null, undefined, handoff);
  const sameHost = (a, b) => a && b && a.alias === b.alias && a.host_id === b.host_id;
  const sameSource = (a, b) => sameHost(a,b) && a.view === b.view;
  const filter = bindFilterInput(query, showResults, controls);
  let opening = null;
  const reader = installEvidenceReader(document, {
    prefix:'rws', rootId:'ssh-workspace', resultsId:'hits', textId:'text',
    composing:() => filter.composing,
    dismiss() {
      state = {...state, document:null};
      el('anchor').textContent = '';
      reader.clear();
    }
  });
  const matchesSearch = () => state?.connected && (select.value || null) === state.conversation && query.value.trim() === state.query;
  const canUseResults = () => !filter.composing && matchesSearch();

  async function call(action) {
    const request = ++sequence;
    if (request > 0xffffffff) throw Error('Remote Workspace request counter exhausted.');
    const receipt = await invoke('workspace_remote', {request, action});
    if (receipt?.request !== request || !receipt.value) throw Error('Stale remote Workspace response.');
    return receipt.value;
  }
  function controls() {
    const locked = pending || !state || state.busy;
    const resultsLocked = locked || !canUseResults();
    const connecting = !state && !closingView;
    el('connect').hidden = !connecting;
    el('browser').hidden = connecting;
    for (const key of ['alias','executable','host-id','open']) el(key).disabled = pending || !connecting;
    el('retry').hidden = !connecting || !retryStatus;
    el('retry').disabled = el('retry').hidden || pending;
    select.disabled = query.disabled = locked || !state.connected;
    el('submit').disabled = query.disabled || filter.composing || (!query.value.trim() && !select.value);
    el('refresh').disabled = state && retryStatus ? pending : locked;
    el('refresh').textContent = state && retryStatus ? 'Retry status' : 'Refresh catalog';
    el('next').disabled = query.disabled || !state.more_rows;
    el('more').disabled = resultsLocked || !state.more_hits;
    el('disconnect').disabled = !state && (!closingView || pending);
    for (const b of el('hits').querySelectorAll('button')) b.disabled = resultsLocked;
    workingSet.controls();
  }
  function showResults() {
    const page = ++resultPage;
    const row = state?.connected && state.rows.find(item => item.id === select.value);
    el('row').textContent = row ? [row.provider, row.kind, row.directory, row.status].join(' · ') : '';
    const current = matchesSearch();
    el('coverage').textContent = current ? state.coverage ?? '' : '';
    el('hits').replaceChildren();
    el('more').hidden = !current || !state.more_hits;
    const doc = current && !state.busy ? state.document : null;
    el('anchor').textContent = doc ? [state.source.alias, doc.source, doc.anchor.event_id, doc.anchor.revision,
      doc.truncated ? 'Saved excerpt' : ''].filter(Boolean).join(' · ') : '';
    let origin;
    if (current) {
      for (const hit of state.hits) {
        const item = document.createElement('li'), button = document.createElement('button');
        const snippet = document.createElement('p');
        button.type = 'button'; button.textContent = [hit.title, hit.source].join(' · ');
        if (sameAnchor(hit.anchor, doc?.anchor)) origin = button;
        button.addEventListener('click', () => {
          if (page === resultPage && canUseResults() && !button.disabled) {
            opening = {button, anchor:hit.anchor};
            void command({kind: 'read', anchor: hit.anchor});
          }
        });
        snippet.textContent = hit.snippet;
        item.append(button, snippet); el('hits').append(item);
      }
    }
    if (doc) reader.show(doc, origin, opening?.button);
    else reader.clear();
    if (!state?.busy || !current) opening = null;
    controls();
  }
  function render(next) {
    const old = state, previousSelection = select.value;
    state = next;
    select.replaceChildren();
    const all = document.createElement('option');
    all.value = ''; all.textContent = 'All remote conversations'; select.append(all);
    if (state) {
      const source = state.source;
      el('source').textContent = [source.alias, source.host_id, state.connected ? 'Verified read-only catalog' : 'Awaiting host verification'].join(' · ');
      for (const row of state.connected ? state.rows : []) {
        const option = document.createElement('option'); option.value = row.id;
        option.textContent = row.title || row.id; select.append(option);
      }
      select.value = state.conversation ?? (sameSource(old?.source, source) &&
        state.rows.some(row => row.id === previousSelection) ? previousSelection : '');
      if (!state.connected || !sameSource(old?.source, source)) query.value = state.connected ? state.query : '';
      status.textContent = state.notice || (state.busy ? 'Reading remote Workspace…' :
        (state.connected ? state.total + (state.total === 1 ? ' remote conversation.' : ' remote conversations.') : 'Remote Workspace unavailable.'));
    } else {
      filter.reset();
      el('source').textContent = query.value = select.value = '';
      status.textContent = '';
    }
    showResults();
  }
  function schedule() {
    clearTimeout(timer); timer = null;
    if (state?.busy) {
      const view = state.source.view;
      timer = setTimeout(() => { void run({operation: 'poll', view}); }, 160);
    }
  }
  async function run(action) {
    const disconnect = action.operation === 'disconnect';
    if ((pending && !disconnect) || (action.operation === 'connect' && (state || closingView))) return;
    clearTimeout(timer);
    const ticket = ++intent, previous = state;
    pending = true;
    const retryClose = disconnect && closingView;
    if (disconnect) {
      // Retire evidence and project access immediately, even if the IPC reply is lost.
      closingView = action.view;
      retryStatus = false;
      render(null);
      status.textContent = 'Disconnecting remote Workspace…';
    } else controls();
    try {
      if (retryClose) {
        // The first close may have succeeded. Never close a replacement view.
        const current = await call({operation:'inspect'});
        if (current.kind === 'closed') {
          closingView = null;
          render(null);
          return;
        }
        if (current.kind !== 'state' || current.state?.source?.view !== closingView) {
          throw Error('Remote Workspace source changed.');
        }
      }
      let existing = null;
      if (action.operation === 'connect') {
        // A missing receipt may hide a live connection. Only replace the
        // submitted identity once Inspect confirms we can start a new one.
        if (retryStatus) {
          const current = await call({operation:'inspect'});
          if (current.kind === 'state') {
            if (!expectedHost && !sameHost(current.state?.source, action)) {
              throw Error('A different Workspace is open. Use Retry status to inspect it before connecting.');
            }
            existing = current;
          } else if (current.kind !== 'closed') throw Error('Invalid remote Workspace receipt.');
        }
        if (!existing) expectedHost = {alias:action.alias, host_id:action.host_id};
      }
      const reply = existing ?? await call(action);
      if (ticket !== intent) return;
      if (disconnect && reply.kind !== 'closed') throw Error('Disconnect was not confirmed.');
      retryStatus = false;
      if (reply.kind === 'closed') {
        closingView = null;
        expectedHost = null;
        render(null);
      } else if (reply.kind === 'state') {
        const next = reply.state;
        if (!next?.source?.view || !Number.isSafeInteger(next.revision) || next.revision < 1 ||
            (previous && (!sameSource(previous.source,next.source) || next.revision <= previous.revision)) ||
            (expectedHost && !sameHost(next.source, expectedHost))) {
          throw Error('Remote Workspace source or revision changed.');
        }
        if (!validSnapshot(next) || (opening && !next.busy && next.document &&
            !sameAnchor(next.document.anchor, opening.anchor))) throw Error('Invalid remote Workspace snapshot.');
        expectedHost = null;
        render(next);
        if (existing) status.textContent = 'Restored the existing Workspace. Disconnect it before connecting again. ' + status.textContent;
      } else if (action.operation !== 'poll' || reply.kind !== 'unchanged') throw Error('Invalid remote Workspace receipt.');
      schedule();
    } catch (error) {
      if (ticket !== intent) return;
      opening = null;
      retryStatus = !disconnect;
      status.textContent = disconnect ? 'Disconnect not confirmed. Retry Disconnect Workspace.' : String(error?.message ?? error);
    } finally {
      if (ticket === intent) {
        pending = false;
        controls();
        if (!state?.busy || retryStatus) reader.endSearch();
      }
    }
  }
  function command(cmd) {
    if (pending || !state || state.busy) return;
    return run({operation: 'command', view: state.source.view, revision: state.revision, command: cmd});
  }
  el('connect').addEventListener('submit', event => {
    event.preventDefault();
    void run({operation:'connect', alias:el('alias').value.trim(), executable:el('executable').value.trim(), host_id:el('host-id').value.trim()});
  });
  el('disconnect').addEventListener('click', () => {
    if (!el('disconnect').disabled) void run({operation:'disconnect', view:closingView ?? state.source.view});
  });
  el('retry').addEventListener('click', () => {
    if (!el('retry').disabled) void run({operation:'inspect'});
  });
  el('refresh').addEventListener('click', () => {
    // Inspect returns the latest snapshot even if a lost poll consumed the change.
    if (state && retryStatus) void run({operation:'inspect'});
    else void command({kind:'refresh'});
  });
  el('next').addEventListener('click', () => { if (state?.connected && state.more_rows) void command({kind:'next_catalog'}); });
  el('search').addEventListener('submit', event => {
    event.preventDefault();
    if (event.isComposing || filter.composing || query.disabled || !state?.connected || (!query.value.trim() && !select.value)) return;
    reader.beginSearch();
    void command({kind:'search', query:query.value.trim(), conversation:select.value || null});
  });
  el('more').addEventListener('click', () => { if (canUseResults() && state.more_hits) void command({kind:'next_search'}); });
  select.addEventListener('change', showResults);
  document.getElementById('ssh-workspace').hidden = false;
  void run({operation:'inspect'});
}

const invoke = globalThis.__TAURI__?.core?.invoke;
if (invoke) installRemoteWorkspace(document, invoke, installWorkspace(document, invoke));
