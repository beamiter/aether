const token = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const bounded = (value, limit) => typeof value === 'string' && new TextEncoder().encode(value).length <= limit;

export function validateProject(value) {
  if (!value || !bounded(value.project, 256) || !token(value.review) ||
      typeof value.truncated !== 'boolean' || !Array.isArray(value.entries) || value.entries.length > 64) {
    throw Error('The host returned an invalid project working set.');
  }
  const selectors = new Set();
  for (const entry of value.entries) {
    if (!entry || !bounded(entry.title, 256) || !['terminal', 'task'].includes(entry.kind) ||
        !['running', 'busy', 'saved', 'interrupted', 'unconfirmed'].includes(entry.state) ||
        !(entry.directory === null || bounded(entry.directory, 4096)) ||
        !(entry.selector === null || entry.kind === 'terminal' && entry.state === 'running' && token(entry.selector)) ||
        entry.selector !== null && selectors.has(entry.selector)) {
      throw Error('The host returned an invalid project activity.');
    }
    if (entry.selector !== null) selectors.add(entry.selector);
  }
  return value;
}

export function installBrowserProject(document, {grant, request, terminal, unauthorized, discard}) {
  const get = id => document.getElementById('browser-project-' + id);
  const panel = get('panel'), review = get('review'), entries = get('entries'), status = get('status');
  let enabled = true, version = 0, busy = false, snapshot = null;
  const buttons = [];
  const listeners = [];
  function listen(target, type, callback) {
    if (!target?.addEventListener) return;
    target.addEventListener(type, callback);
    listeners.push(() => target.removeEventListener(type, callback));
  }
  function clear() {
    snapshot = null; version++;
    entries.replaceChildren(); buttons.length = 0; get('name').textContent = '';
  }
  function controls() {
    review.disabled = !enabled || busy || terminal.isAttached();
    for (const button of buttons) button.disabled = !enabled || busy || terminal.isAttached();
  }
  function element(tag, text) {
    const node = document.createElement(tag); node.textContent = text; return node;
  }
  function render(value) {
    clear(); snapshot = value;
    get('name').textContent = value.project;
    for (const entry of value.entries) {
      const row = document.createElement('li');
      row.append(element('h3', entry.title || (entry.kind === 'terminal' ? 'Terminal' : 'Task')));
      row.append(element('p', `${entry.kind === 'terminal' ? 'Terminal' : 'Task'} · ${entry.state}`));
      if (entry.directory !== null) row.append(element('p', entry.directory));
      if (entry.selector !== null) {
        const button = element('button', 'Continue terminal');
        button.type = 'button'; button.className = 'browser-project-continue';
        const reviewed = value;
        button.addEventListener('click', async () => {
          if (!enabled || busy || snapshot !== reviewed || terminal.isAttached()) return;
          busy = true; controls();
          try {
            await terminal.continueProject({review: reviewed.review, selector: entry.selector},
              [entry.title || 'Terminal', entry.directory].filter(Boolean).join(' · '));
          } finally { busy = false; controls(); }
        });
        buttons.push(button); row.append(button);
      }
      entries.append(row);
    }
    status.textContent = value.truncated ? 'More project activity is available on the host.'
      : value.entries.length ? 'Choose a running terminal to continue.' : 'No registered project activity.';
    controls();
  }
  async function refresh() {
    if (!enabled || busy || terminal.isAttached()) return;
    clear(); const attempt = version;
    busy = true; controls(); status.textContent = 'Reading project activity…';
    try {
      const response = await request('/api/terminal/project', {method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-Aether-Terminal-Grant': grant,
      }, body: '{}'});
      if (!enabled || attempt !== version || document.hidden) return;
      if (response.status === 401) { reset(); unauthorized(); return; }
      if (response.status === 403) { reset(); discard(); return; }
      if (!response.ok) throw Error('Project unavailable. Review again when the host is ready.');
      const value = validateProject(await response.json());
      if (!enabled || attempt !== version || document.hidden) return;
      render(value);
    } catch {
      if (enabled && attempt === version) { clear(); status.textContent = 'Could not review the project. Try again.'; }
    } finally { busy = false; controls(); }
  }
  function reset() {
    if (!enabled) return;
    enabled = false; clear(); panel.hidden = true;
    for (const remove of listeners.splice(0)) remove();
    controls();
  }
  listen(review, 'click', refresh);
  listen(document, 'visibilitychange', () => {
    if (document.hidden) { clear(); status.textContent = 'Review project activity again to continue.'; }
  });
  listen(document.defaultView, 'pagehide', reset);
  panel.hidden = false;
  status.textContent = 'Review the project to choose an existing terminal.';
  controls();
  return {reset, controls, refresh};
}
