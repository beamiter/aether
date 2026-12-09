// History records stay owned by the native catalog. Only its opaque row ID is
// sent back for insertion, and the original attachment/prompt must still match.
export function fuzzyHistoryMatch(text, query) {
  const haystack = text.toLocaleLowerCase();
  let cursor = 0;
  for (const character of query.toLocaleLowerCase()) {
    cursor = haystack.indexOf(character, cursor);
    if (cursor < 0) return false;
    cursor += character.length;
  }
  return true;
}

export function installCommandHistory(document, {context, invoke, insert, returnToTerminal, announce}) {
  const toggle = document.querySelector('#command-history-open');
  const dialog = document.querySelector('#command-history');
  const form = document.querySelector('#command-history-form');
  const query = document.querySelector('#command-history-query');
  const cwd = document.querySelector('#command-history-cwd');
  const outcome = document.querySelector('#command-history-outcome');
  const results = document.querySelector('#command-history-results');
  const retry = document.querySelector('#command-history-retry');
  const status = document.querySelector('#command-history-status');
  let active = null, openChain = Promise.resolve(), enterHeld = false;

  function current(view) {
    const next = context();
    return active === view && next?.owner === view.owner && next.prompt === view.prompt;
  }

  function close(focus = false) {
    active = null;
    dialog.close();
    if (focus) returnToTerminal();
  }

  function filtered(view) {
    return view.rows.filter(row => fuzzyHistoryMatch(row.command, query.value) &&
      (!cwd.value || row.cwd === cwd.value) &&
      (outcome.value === 'all' || (outcome.value === 'success' ? row.exitCode === 0 : row.exitCode !== 0)));
  }

  function render(view) {
    if (!current(view)) return;
    const rows = filtered(view);
    const catalogId = view.catalogId;
    results.replaceChildren();
    for (const row of rows.slice(0, 100)) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.disabled = view.inserting || view.loading;
      button.textContent = row.command.length > 1024 ? `${row.command.slice(0, 1024)}…` : row.command;
      button.addEventListener('click', () => recall(view, row.id, catalogId));
      const metadata = document.createElement('span');
      const time = row.endTimeMs ? new Date(row.endTimeMs).toLocaleString() : '';
      metadata.textContent = [row.cwd, `exit ${row.exitCode}`, time].filter(Boolean).join(' · ');
      item.append(button, metadata);
      results.append(item);
    }
    if (!view.loading && !view.error) status.textContent = [
      `${rows.length} matching commands.${rows.length > 100 ? ' Showing the first 100. Refine the filters.' : ''}`,
      ...view.diagnostics,
    ].join(' ');
  }

  async function recall(view, id, catalogId = view.catalogId) {
    if (catalogId !== view.catalogId || !current(view) || view.loading || view.inserting || !view.catalogId) return;
    view.inserting = true;
    render(view);
    try {
      await insert({catalogId, recordId: id}, view.owner, reason => {
        if (!current(view)) return;
        if (reason) {
          view.error = reason;
          status.textContent = reason;
        } else {
          close(true);
          announce('History command inserted at the original prompt for review.');
        }
      });
    } catch (error) {
      if (current(view)) status.textContent = String(error?.message ?? error);
    } finally { view.inserting = false; render(view); }
  }

  function load(view) {
    view.loading = true;
    view.error = null;
    status.textContent = 'Loading command history…';
    retry.disabled = true;
    render(view);
    // A new dialog waits for an older read to retire before replacing its
    // native catalog. Search/filter edits remain usable during loading.
    openChain = openChain.catch(() => {}).then(async () => {
      if (!current(view)) return;
      try {
        const response = await invoke({owner: view.owner, prompt: view.prompt});
        if (!current(view)) return;
        view.catalogId = response.catalogId;
        view.rows = response.rows;
        view.diagnostics = response.diagnostics;
        const selected = cwd.value;
        cwd.replaceChildren();
        const all = document.createElement('option');
        all.value = ''; all.textContent = 'All directories'; cwd.append(all);
        for (const directory of [...new Set(view.rows.map(row => row.cwd).filter(Boolean))]) {
          const option = document.createElement('option');
          option.value = directory; option.textContent = directory; cwd.append(option);
        }
        cwd.value = [...cwd.options].some(option => option.value === selected) ? selected : '';
      } catch (error) {
        if (current(view)) { view.error = String(error?.message ?? error); status.textContent = view.error; }
      } finally {
        view.loading = false;
        if (current(view)) { retry.disabled = false; render(view); }
      }
    });
  }

  toggle.addEventListener('click', () => {
    const next = context();
    if (!next) return;
    active = {...next, rows: [], diagnostics: [], catalogId: null, loading: false, inserting: false};
    query.value = ''; cwd.value = ''; outcome.value = 'all';
    if (!dialog.open) dialog.showModal();
    query.focus();
    load(active);
  });
  document.querySelector('#command-history-close').addEventListener('click', () => close(true));
  dialog.addEventListener('cancel', () => { active = null; });
  retry.addEventListener('click', () => { if (active && !active.loading && !active.inserting) load(active); });
  for (const control of [query, cwd, outcome]) control.addEventListener(control === query ? 'input' : 'change', () => { if (active) render(active); });
  form.addEventListener('submit', event => {
    event.preventDefault();
    const view = active;
    const first = view && filtered(view)[0];
    if (first) recall(view, first.id);
  });
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Enter') enterHeld = true;
    const direction = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (!direction || event.defaultPrevented || event.isComposing || event.keyCode === 229 ||
        event.ctrlKey || event.altKey || event.metaKey || event.shiftKey || !active || !current(active)) return;
    const buttons = [...results.querySelectorAll('button:enabled')];
    const index = buttons.indexOf(event.target);
    if (!buttons.length || (index < 0 && (event.target !== query || direction < 0))) return;
    event.preventDefault();
    (buttons[Math.min(index + direction, buttons.length - 1)] ?? query).focus();
  });
  document.addEventListener('keydown', event => {
    if (enterHeld && event.key === 'Enter' && (!dialog.open || event.repeat)) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  }, true);
  document.addEventListener('keyup', event => { if (event.key === 'Enter') enterHeld = false; }, true);

  return {
    updateOwner() {
      if (active && !current(active)) close();
      const disabled = !context();
      if (toggle.disabled !== disabled) toggle.disabled = disabled;
    },
  };
}
