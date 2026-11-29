function selectStyledRange(document, target, start, end) {
  const nodes = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let offset = 0, hasStart = false;
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    const next = offset + node.length;
    if (!hasStart && next >= start) {
      range.setStart(node, start - offset);
      hasStart = true;
    }
    if (next >= end) {
      range.setEnd(node, end - offset);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      break;
    }
    offset = next;
  }
}

export function installBlockSearch(document, {getOwner, scan, cardFor}) {
  const panel = document.querySelector('#command-block-panel');
  const form = document.querySelector('#command-block-search');
  const input = document.querySelector('#command-block-query');
  const results = document.querySelector('#command-block-matches');
  const status = document.querySelector('#command-block-search-status');
  const previous = document.querySelector('#command-block-match-previous');
  const next = document.querySelector('#command-block-match-next');
  let request = null;

  function updateNavigation(current) {
    const count = current?.hits?.length ?? 0;
    const available = count > 0 && request === current && getOwner() === current.owner;
    previous.disabled = !available || current.index <= 0;
    next.disabled = !available || current.index >= count - 1;
  }

  function clear() {
    request = null;
    results.replaceChildren();
    status.textContent = '';
    updateNavigation(null);
  }

  function reset() {
    input.value = '';
    clear();
  }

  function select(current, index) {
    if (request !== current || !current || getOwner() !== current.owner) return;
    const hit = current.hits?.[index];
    if (!hit) return;
    current.index = index;
    updateNavigation(current);
    const card = cardFor(hit.record);
    const output = hit.surface === 'output';
    const textarea = output ? card?.querySelector('textarea') : null;
    const target = textarea ?? card?.querySelector(output ? '.command-block-annotated-output' : 'summary code');
    const text = textarea?.value ?? target?.textContent;
    if (text?.slice(hit.start, hit.end) !== current.query) {
      status.textContent = 'Refresh blocks to open this result, then search again.';
      return;
    }
    card.open = true;
    current.focusTarget = output ? target : target.parentElement;
    current.focusTarget.focus();
    if (output) {
      if (textarea) target.setSelectionRange(hit.start, hit.end);
      else selectStyledRange(document, target, hit.start, hit.end);
    } else {
      const range = document.createRange();
      range.setStart(target.firstChild, hit.start);
      range.setEnd(target.firstChild, hit.end);
      const selection = document.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
    }
    target.scrollIntoView({block: 'nearest'});
    status.textContent = `Match ${index + 1} of ${current.hits.length}.${current.scanIncomplete ? ' The search reached its scan limit.' : ''}`;
  }

  form.addEventListener('submit', async event => {
    event.preventDefault();
    const owner = getOwner();
    if (form.hidden || !owner || !input.value) return;
    clear();
    const current = {owner, query: input.value};
    request = current;
    status.textContent = 'Searching completed commands…';
    try {
      const {hits, scanIncomplete} = await scan(owner, current.query);
      if (request !== current || getOwner() !== owner) return;
      Object.assign(current, {hits, scanIncomplete, index: -1});
      updateNavigation(current);
      for (const [index, hit] of hits.entries()) {
        const item = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        const surface = hit.surface === 'output' ? 'Output' : 'Command';
        button.textContent = `${surface} · #${hit.record.sequence} · ${hit.label}`;
        button.addEventListener('click', () => select(current, index));
        item.append(button);
        results.append(item);
      }
      status.textContent = scanIncomplete
        ? 'The search reached its scan limit.'
        : hits.length ? `${hits.length} matches in retained commands or captured output.` : 'No matches in retained commands or captured output.';
    } catch (error) {
      if (request === current && getOwner() === owner) status.textContent = String(error?.message ?? error);
    }
  });
  previous.addEventListener('click', () => { if (request?.index > 0) select(request, request.index - 1); });
  next.addEventListener('click', () => { if (request) select(request, request.index + 1); });
  panel.addEventListener('keydown', event => {
    const current = request;
    if (event.defaultPrevented || event.key !== 'F3' || event.ctrlKey || event.altKey || event.metaKey ||
        event.isComposing || event.keyCode === 229 || form.hidden || !current?.hits?.length ||
        getOwner() !== current.owner) return;
    // Don't capture F3 on the live terminal, saved comparisons, or unrelated card actions.
    if (!form.contains(event.target) && !results.contains(event.target) && event.target !== current.focusTarget) return;
    event.preventDefault();
    select(current, current.index + (event.shiftKey ? -1 : 1));
  });
  input.addEventListener('input', clear);
  document.querySelector('#command-block-query-clear').addEventListener('click', reset);
  return {
    reset,
    setAvailable(available) {
      form.hidden = !available;
      if (!available) reset();
    },
  };
}
