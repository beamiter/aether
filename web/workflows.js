import {moveRecallFocus, recallKey} from './command-history.js';
import {bindFilterInput} from './filter-input.js';
import {focusListItem, pageIndex} from './list-page.js';
import {createHeldKeys} from './shortcut-settings.js';

const maxDraftLength = 65536;
const insertHint = 'Insert without running.';

// A draft belongs to one open native catalog, never to a file or shell
// name. Re-check the template returned by Select before reusing any value.
function takeDraft(view, template) {
  const draft = view.draft;
  if (draft?.template.name !== template.name) return;
  view.draft = null;
  const previous = draft.template;
  if (previous.command === template.command && previous.args.length === template.args.length &&
      previous.args.every((arg, i) => arg.name === template.args[i].name && arg.default === template.args[i].default)) {
    return draft.values;
  }
}

function rememberDraft(view) {
  const template = view.selected;
  const values = view.inputs.map(([, input]) => input.value);
  if (values.every((value, i) => value === (template.args[i].default ?? ''))) return '';
  if (values.reduce((sum, value) => sum + value.length, 0) > maxDraftLength) {
    view.draft = null;
    return 'Arguments too long to keep as a draft. ';
  }
  view.draft = {template, values};
  return 'Argument draft kept in this picker. ';
}

export function installWorkflows(document, {context, retained, invoke, insert, returnToTerminal, announce}) {
  const toggle = document.querySelector('#workflows');
  const sidebarToggle = document.querySelector('#sidebar-workflows');
  const sidebarResults = document.querySelector('#sidebar-workflow-list');
  const sidebar = document.querySelector('#terminal-sidebar');
  const sidebarHead = document.querySelector('.sidebar-head');
  const picker = document.querySelector('#workflow-picker');
  const search = document.querySelector('#workflow-search');
  const results = document.querySelector('#workflow-results');
  const fields = document.querySelector('#workflow-fields');
  const args = document.querySelector('#workflow-args');
  const status = document.querySelector('#workflow-status');
  const insertButton = document.querySelector('#workflow-insert');
  const back = document.querySelector('#workflow-back');
  const closeButton = document.querySelector('#workflow-close');
  const reload = document.querySelector('#workflow-reload');
  const help = document.querySelector('#workflow-help');
  const location = document.querySelector('#workflow-location');
  const title = document.querySelector('#workflow-title');
  const origin = document.querySelector('#workflow-origin');
  const command = document.querySelector('#workflow-command');
  let active = null;
  let openChain = Promise.resolve();
  const heldActions = createHeldKeys();
  let enterCode = null;
  const searchInput = bindFilterInput(search, queryChanged, () => {
    if (!active || active.selected) return;
    active.selecting = active.pendingEnter = null;
    syncResults(active);
    if (active.catalogId) status.textContent = 'Finish typing to search workflows.';
  });

  function composing(view) {
    if (!view) return false;
    return view.inputs ? view.inputs.some(([, , tracker]) => tracker.composing) : searchInput.composing;
  }

  function close(restoreFocus = false) {
    searchInput.reset();
    for (const [, , tracker] of active?.inputs ?? []) tracker.reset();
    if (active) active.draft = active.inputs = active.reset = null;
    active = null;
    search.value = '';
    status.textContent = origin.textContent = location.textContent = '';
    location.hidden = true;
    help.setAttribute('aria-expanded', 'false');
    args.replaceChildren();
    results.replaceChildren();
    command.textContent = title.textContent = '';
    sidebarResults.replaceChildren();
    results.dataset.searchReady = 'false';
    picker.hidden = true;
    toggle.setAttribute('aria-expanded', 'false');
    toggle.disabled = sidebarToggle.disabled = !context();
    if (restoreFocus) returnToTerminal();
  }

  function isCurrent(view) {
    const next = context();
    return active === view && (
      next?.owner === view.owner && next.prompt === view.prompt || view.selected && retained(view.owner)
    );
  }

  function updateOwner() {
    if (active && !isCurrent(active)) close();
    const disabled = !active && !context();
    if (toggle.disabled !== disabled) toggle.disabled = disabled;
    if (sidebarToggle.disabled !== disabled) sidebarToggle.disabled = disabled;
    if (active?.selected) {
      const label = context()?.owner?.session === active.owner.session
        ? 'Insert at cursor' : `Insert in shell ${active.owner.epoch}`;
      if (insertButton.textContent !== label) insertButton.textContent = label;
    }
  }

  function resultsReady(view) {
    return Boolean(view?.catalogId && !view.selected && !composing(view) && !view.searching && view.renderedQuery === search.value);
  }

  function syncResults(view) {
    const ready = resultsReady(view);
    reload.disabled = view.loading || composing(view);
    reload.hidden = help.hidden = Boolean(view.selected);
    location.hidden = help.hidden || !view.helpOpen;
    results.dataset.searchReady = String(ready);
    results.setAttribute('aria-busy', String(view.loading || !!view.searching));
    for (const entry of view.entries) entry.button.disabled = entry.sidebar.disabled = !ready;
  }

  function syncForm(view) {
    insertButton.disabled = back.disabled = !!(view.inserting || composing(view));
    if (view.reset) view.reset.disabled = insertButton.disabled;
    for (const [, input] of view.inputs) {
      if (input.readOnly !== !!view.inserting) input.readOnly = !!view.inserting;
    }
  }

  // These lists are inline. Tab visits the chosen workflow once in
  // either list and can continue to the rest of the workbench.
  function markCurrent(entry, current) {
    if (!entry) return;
    for (const button of [entry.button, entry.sidebar]) {
      button.tabIndex = current ? 0 : -1;
      if (current) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
    }
  }

  function highlight(view, entry) {
    if (view.choice === entry) return;
    view.selecting = null;
    markCurrent(view.choice, false);
    view.choice = entry;
    markCurrent(entry, true);
  }

  function revealSidebarRow(button) {
    // Native focus scrolling treats rows behind the sticky header as visible.
    const covered = sidebarHead.getBoundingClientRect().bottom - button.getBoundingClientRect().top;
    if (covered > 0) sidebar.scrollTop -= Math.ceil(covered);
  }

  // A late preview hides the search and disables both sets of results.
  // Release the request as soon as the user moves to another control.
  function leavePreviewSource(view) {
    if (view && !view.selected) view.pendingEnter = view.selecting = null;
  }

  function list(view, response, query) {
    if (!response.catalogId || (view.catalogId && view.catalogId !== response.catalogId)) {
      throw new Error('The workflow library changed. Reopen Workflows.');
    }
    view.catalogId = response.catalogId;
    view.renderedQuery = query;
    location.textContent = response.configDir
      ? 'Save a TOML or YAML file in ' + response.configDir + ' and choose Reload. Your file takes priority over an example with the same workflow name.'
      : 'Set AETHER_WORKFLOW_DIR to a folder containing TOML or YAML workflows before starting Aether.';
    view.entries = response.rows.map((row, index) => {
      const item = document.createElement('li');
      const entry = {item, name: row.name, button: document.createElement('button'), sidebar: document.createElement('button')};
      for (const button of [entry.button, entry.sidebar]) {
        button.type = 'button';
        button.tabIndex = -1;
        button.textContent = row.name;
        button.addEventListener('focus', () => {
          if (!view.entries.includes(entry)) return;
          view.preferred = row.name;
          highlight(view, entry);
          if (button === entry.sidebar) revealSidebarRow(button);
        });
        button.addEventListener('blur', () => leavePreviewSource(view));
        button.addEventListener('click', () => selectWorkflow(view, entry));
      }
      item.append(entry.button);
      entry.origin = [row.source, ...(row.tags ?? []).map(tag => '#' + tag)].filter(Boolean).join(' · ');
      if (row.description || entry.origin) {
        const description = document.createElement('span');
        description.id = 'workflow-description-' + index;
        description.textContent = row.description ?? '';
        if (entry.origin) {
          const metadata = document.createElement('small');
          metadata.textContent = entry.origin;
          description.append(metadata);
        }
        entry.button.setAttribute('aria-describedby', description.id);
        entry.sidebar.setAttribute('aria-describedby', description.id);
        item.append(description);
      }
      return entry;
    });
    results.replaceChildren(...view.entries.map(entry => entry.item));
    sidebarResults.replaceChildren(...view.entries.map(entry => entry.sidebar));
    const preferred = view.entries.find(entry => entry.name === view.preferred);
    if (!preferred && search.value === query) view.preferred = null;
    highlight(view, preferred ?? view.entries[0]);
    const count = response.total > response.rows.length
      ? response.rows.length + ' of ' + response.total + ' workflows · ' : '';
    view.summary = response.empty
      ? 'No workflows found. Choose Add workflows for setup instructions.'
      : response.rows.length ? count + '↑ ↓ Browse · Enter Preview · Esc Close'
      : 'No matching workflows. Try a name, description or tag.';
    status.textContent = view.summary;
    // Hidden lists keep their old scroll offset. Reveal a retained choice
    // inside the new results without moving focus or scrolling the shell.
    results.scrollTop = 0;
    if (preferred && results.clientHeight) {
      const row = preferred.button.getBoundingClientRect(), box = results.getBoundingClientRect();
      if (row.bottom > box.bottom) results.scrollTop = Math.max(0, Math.floor(row.top - box.top) - 4);
    }
  }

  function togglePicker(initialQuery) {
    if (active) {
      if (typeof initialQuery === 'string') {
        if (active.selected || composing(active) || active.inserting || active.selecting) return;
        search.value = initialQuery;
        search.focus();
        return queryChanged();
      }
      close(true);
      return;
    }
    const current = context();
    if (!current) return;
    const view = {...current, entries: [], loading: true};
    active = view;
    searchInput.reset();
    search.value = typeof initialQuery === 'string' ? initialQuery : '';
    search.parentElement.hidden = results.hidden = false;
    fields.hidden = true;
    help.disabled = true;
    insertButton.disabled = back.disabled = false;
    insertButton.textContent = 'Insert at cursor';
    results.replaceChildren();
    syncResults(view);
    picker.hidden = false;
    toggle.setAttribute('aria-expanded', 'true');
    status.textContent = 'Loading workflows…';
    search.focus();
    // A cancelled scan may finish late. Issue a newer open after it returns
    // so its catalog cannot replace the one displayed in the newer picker.
    openChain = openChain.catch(() => {}).then(async () => {
      if (!isCurrent(view)) return;
      try {
        const response = await invoke({
          action: 'open', owner: view.owner, prompt: view.prompt,
        });
        if (!isCurrent(view)) return;
        list(view, response, '');
        view.loading = false;
        help.disabled = false;
        // Only Open can replace the native catalog. A retired picker's
        // slow search need not delay the next Open.
        void searchLibrary(view);
      } catch (error) {
        view.loading = false;
        view.pendingEnter = null;
        if (isCurrent(view)) {
          syncResults(view);
          status.textContent = String(error?.message ?? error);
        }
      }
    });
  }

  async function searchLibrary(view) {
    if (!view?.catalogId || view.searching || view.selected) return;
    view.searching = true;
    syncResults(view);
    try {
      while (isCurrent(view) && !composing(view) && view.renderedQuery !== search.value) {
        const query = search.value;
        status.textContent = 'Searching workflows…';
        try {
          const response = await invoke({action: 'search', catalogId: view.catalogId, query});
          if (isCurrent(view) && !composing(view) && query === search.value) list(view, response, query);
        } catch (error) {
          if (!isCurrent(view) || composing(view)) return;
          if (query !== search.value) continue;
          status.textContent = String(error?.message ?? error);
          return;
        }
      }
      if (isCurrent(view)) status.textContent = composing(view) ? 'Finish typing to search workflows.' : view.summary;
    } finally {
      view.searching = false;
      if (isCurrent(view)) {
        syncResults(view);
        const review = view.pendingEnter === search.value && document.activeElement === search;
        view.pendingEnter = null;
        if (review && resultsReady(view)) selectWorkflow(view, view.choice);
      }
    }
  }

  function queryChanged() {
    if (!active || active.selected) return;
    active.selecting = null;
    active.pendingEnter = null;
    if (!active.catalogId || active.searching) return syncResults(active);
    return searchLibrary(active);
  }

  search.addEventListener('blur', () => leavePreviewSource(active));

  async function selectWorkflow(view, entry) {
    if (!entry || !view.entries.includes(entry) || !isCurrent(view) ||
        view.selecting?.entry === entry || !resultsReady(view)) return;
    const {name} = entry;
    const focused = document.activeElement;
    const selection = {entry};
    const current = () => isCurrent(view) && view.selecting === selection && resultsReady(view);
    highlight(view, entry);
    view.preferred = name;
    view.selecting = selection;
    try {
      const response = await invoke({action: 'select', catalogId: view.catalogId, name});
      if (!current()) return;
      if (response.name !== name) throw new Error('The workflow changed. Reopen Workflows.');
      const restoreFocus = document.activeElement === focused;
      const draft = takeDraft(view, response);
      view.selected = response;
      syncResults(view);
      search.parentElement.hidden = results.hidden = true;
      fields.hidden = false;
      title.textContent = response.name;
      origin.textContent = entry.origin;
      command.textContent = response.command;
      const inputs = [];
      const sync = () => {
        if (active === view && view.inputs === inputs) syncForm(view);
      };
      args.replaceChildren(...response.args.map((arg, index) => {
        const label = document.createElement('label');
        const value = document.createElement('input');
        value.type = 'text';
        value.spellcheck = false;
        value.autocomplete = 'off';
        value.maxLength = maxDraftLength;
        value.value = draft?.[index] ?? arg.default ?? '';
        const tracker = bindFilterInput(value, sync, sync);
        value.title = arg.description;
        if (arg.default == null) value.setAttribute('aria-required', 'true');
        label.append(arg.default == null ? arg.name + ' (required)' : arg.name, value);
        if (arg.description) {
          const help = document.createElement('small');
          help.textContent = arg.description;
          label.append(help);
        }
        inputs.push([arg.name, value, tracker]);
        return label;
      }));
      view.inputs = inputs;
      if (inputs.length) {
        const reset = view.reset = document.createElement('button');
        reset.type = 'button';
        reset.textContent = 'Reset arguments';
        reset.addEventListener('click', () => {
          if (!isCurrent(view) || view.inserting || composing(view) || view.inputs !== inputs) return;
          inputs.forEach(([, value], index) => { value.value = response.args[index].default ?? ''; });
          status.textContent = insertHint;
          inputs[0][1].focus();
        });
        args.append(reset);
      }
      status.textContent = (draft ? 'Argument draft restored. ' : '') + insertHint;
      fields.scrollTop = command.scrollTop = 0;
      if (restoreFocus) (inputs[0]?.[1] ?? insertButton).focus();
    } catch (error) {
      if (current()) status.textContent = String(error?.message ?? error);
    } finally {
      if (view.selecting === selection) view.selecting = null;
    }
  }

  async function insertWorkflow() {
    const view = active;
    if (!view?.selected || !isCurrent(view) || view.inserting || composing(view)) return;
    const restoreFocus = picker.contains(document.activeElement);
    view.inserting = true;
    // Disabling a focused button drops keyboard focus on the document.
    // Move before submitting so a late refusal never refocuses this picker.
    if (document.activeElement === insertButton) {
      const missing = view.inputs.find(([, field], i) => view.selected.args[i].default == null && !field.value);
      (missing?.[1] ?? command).focus();
    }
    syncForm(view);
    status.textContent = 'Inserting at the shell cursor…';
    let confirmed = false;
    try {
      await insert({
        catalogId: view.catalogId,
        name: view.selected.name,
        values: Object.fromEntries(view.inputs.map(([name, value]) => [name, value.value])),
      }, view.owner, reason => {
        confirmed = true;
        if (!isCurrent(view)) return;
        if (reason) {
          status.textContent = reason;
          return;
        }
        close(picker.contains(document.activeElement) || (restoreFocus && document.activeElement === document.body));
        announce('Workflow queued at the shell cursor. Review the line before pressing Enter.');
      });
    } catch (error) {
      confirmed = true;
      if (isCurrent(view)) status.textContent = String(error?.message ?? error);
    } finally {
      view.inserting = false;
      if (active === view) syncForm(view);
      if (!confirmed && isCurrent(view)) {
        status.textContent = 'Insertion could not be confirmed. Check the live shell before trying again.';
      }
    }
  }

  insertButton.addEventListener('click', insertWorkflow);

  toggle.addEventListener('click', togglePicker);
  sidebarToggle.addEventListener('click', togglePicker);
  closeButton.addEventListener('click', () => close(true));
  function toggleHelp() {
    if (!active || active.selected || !isCurrent(active)) return;
    if (document.activeElement === location) help.focus();
    active.helpOpen = !active.helpOpen;
    location.hidden = !active.helpOpen;
    help.setAttribute('aria-expanded', String(active.helpOpen));
  }
  help.addEventListener('click', toggleHelp);
  reload.addEventListener('click', () => {
    if (!active || active.loading || active.selected || composing(active) || !isCurrent(active)) return;
    const query = search.value;
    const preferred = active.preferred;
    close();
    togglePicker(query);
    if (active) active.preferred = preferred;
  });
  function returnToList() {
    if (!active?.selected || active.inserting || composing(active)) return;
    const notice = rememberDraft(active);
    active.selected = null;
    if (!isCurrent(active)) return close(true);
    active.inputs = active.reset = null;
    args.replaceChildren();
    title.textContent = origin.textContent = '';
    command.textContent = '';
    fields.hidden = true;
    search.parentElement.hidden = results.hidden = false;
    syncResults(active);
    status.textContent = notice + active.summary;
    (active.choice?.button ?? search).focus();
  }
  back.addEventListener('click', returnToList);

  // Focus can move to a different button or the shell before keyup. An
  // unmarked GTK repeat must never insert a preview or submit the line.
  const physical = event => event.code && event.code !== 'Unidentified' ? event.code : '';
  function held(event) {
    if (heldActions.blocks(event, !!physical(event))) return true;
    // Some input methods omit the physical code on just one of the events.
    return event.key === 'Enter' && !!event.repeat && enterCode !== null && (!enterCode || !physical(event));
  }
  document.addEventListener?.('keydown', event => {
    if (held(event)) event.preventDefault();
  }, true);
  document.addEventListener?.('keyup', event => {
    heldActions.release(event);
    if (event.key === 'Enter' || (enterCode && event.code === enterCode)) enterCode = null;
  }, true);
  document.defaultView?.addEventListener('blur', () => {
    heldActions.clear();
    enterCode = null;
  });

  function keydown(event) {
    const view = active;
    if (!view || !isCurrent(view)) return;
    if (composing(view) || event.isComposing || event.keyCode === 229 || event.key === 'Process') {
      heldActions.holdComposition(event);
      if (event.key === 'Enter' && recallKey(event)) event.preventDefault();
      return;
    }
    if (event.defaultPrevented) return;
    if (event.key === 'Enter' || event.key === 'Escape') {
      heldActions.hold(event);
      if (event.key === 'Enter') enterCode = physical(event);
      if (event.repeat) return event.preventDefault();
    }
    if (!recallKey(event)) return;
    if (!view.selected && event.ctrlKey && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      view.pendingEnter = view.selecting = null;
      search.focus();
      search.select();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      if (view.selected) return returnToList();
      if (view.helpOpen) {
        view.pendingEnter = view.selecting = null;
        return toggleHelp();
      }
      return close(true);
    }
    if (event.key === 'Enter' && !event.ctrlKey) {
      if (event.target === search) {
        event.preventDefault();
        if (resultsReady(view)) selectWorkflow(view, view.choice);
        else if (view.loading || view.searching) view.pendingEnter = search.value;
      } else if (view.selected && view.inputs.some(([, input]) => event.target === input)) {
        event.preventDefault();
        insertWorkflow();
      }
      return;
    }
    if (!resultsReady(view)) return;
    const fromSidebar = event.currentTarget === sidebarResults || event.currentTarget === sidebarToggle;
    const key = fromSidebar ? 'sidebar' : 'button';
    const buttons = view.entries.map(entry => entry[key]);
    const index = buttons.indexOf(event.target);
    const input = fromSidebar ? sidebarToggle : search;
    let target;
    if (!event.ctrlKey && index >= 0 && ['Home', 'End'].includes(event.key)) {
      event.preventDefault();
      target = buttons[event.key === 'Home' ? 0 : buttons.length - 1];
    } else if (!event.ctrlKey && buttons.length && (index >= 0 || event.target === input) &&
        (event.key === 'PageDown' || event.key === 'PageUp')) {
      event.preventDefault();
      const start = index < 0 ? view.entries.indexOf(view.choice) : index;
      const height = fromSidebar ? sidebar.clientHeight - sidebarHead.offsetHeight : results.clientHeight;
      const next = pageIndex(view.entries, start, event.key === 'PageDown' ? 1 : -1,
        height, entry => fromSidebar ? entry.sidebar : entry.item);
      target = buttons[next];
    } else {
      target = moveRecallFocus(event, input, buttons, view.choice?.[key]);
      if (target !== event.target) return;
    }
    focusListItem(event, target);
    if (fromSidebar && target === event.target && !event.repeat) revealSidebarRow(target);
  }
  picker.addEventListener('keydown', keydown);
  sidebarResults.addEventListener('keydown', keydown);
  sidebarToggle.addEventListener('keydown', keydown);

  return {
    updateOwner,
    canSearch: () => !!context() && !active?.selected && !composing(active) && !active?.inserting && !active?.selecting,
    toggle: togglePicker,
    consumeEnterRepeat(event) {
      return event.key === 'Enter' && held(event);
    },
  };
}
