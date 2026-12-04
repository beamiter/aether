const token = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
const bounded = (value, limit) => typeof value === 'string' && new TextEncoder().encode(value).length <= limit;

const missionId = value => typeof value === 'string' && /^mission:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const missionRevision = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value) &&
  BigInt(value) <= 18446744073709551615n;
const repositoryName = value => bounded(value, 256) && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(value);

export function validateProject(value, allowNative = false, missionMode = false) {
  if (!value || !bounded(value.project, 256) || !token(value.review) ||
      typeof value.truncated !== 'boolean' || !Array.isArray(value.entries) || value.entries.length > 64) {
    throw Error('The host returned an invalid project working set.');
  }
  const repositories = new Map();
  if (missionMode) {
    const mission = value.mission;
    if (!mission || Object.keys(mission).length !== 3 || !missionId(mission.id) ||
        !missionRevision(mission.revision) || !Array.isArray(mission.repositories) ||
        mission.repositories.length > 16) throw Error('The host returned invalid Mission metadata.');
    for (const repository of mission.repositories) {
      if (!repository || Object.keys(repository).length !== 2 || !repositoryName(repository.name) ||
          typeof repository.available !== 'boolean' || repositories.has(repository.name)) {
        throw Error('The host returned invalid Mission repositories.');
      }
      repositories.set(repository.name, repository.available);
    }
  } else if (value.mission !== undefined) {
    throw Error('Mission metadata requires the configured Mission scope.');
  }
  const selectors = new Set();
  for (const entry of value.entries) {
    if (!entry || !bounded(entry.title, 256) || !['terminal', 'task'].includes(entry.kind) ||
        !['running', 'busy', 'saved', 'interrupted', 'unconfirmed'].includes(entry.state) ||
        !(entry.directory === null || bounded(entry.directory, 4096)) ||
        !(entry.selector === null || (entry.kind === 'terminal' || allowNative && entry.kind === 'task') &&
          entry.state === 'running' && token(entry.selector)) ||
        entry.selector !== null && selectors.has(entry.selector)) {
      throw Error('The host returned an invalid project activity.');
    }
    if (missionMode && (!repositories.has(entry.repository) ||
        entry.selector !== null && repositories.get(entry.repository) !== true)) {
      throw Error('The host returned an invalid Mission activity.');
    }
    if (entry.selector !== null) selectors.add(entry.selector);
  }
  return value;
}

export function installBrowserProject(document, {grant, request, terminal, nativeGrant = null, getNativeGrant = () => nativeGrant, getNative = () => null, unauthorized, discard, missionMode = false}) {
  const get = id => document.getElementById('browser-project-' + id);
  const panel = get('panel'), review = get('review'), entries = get('entries'), status = get('status');
  let enabled = true, version = 0, busy = false, snapshot = null;
  const buttons = [];
  const listeners = [];
  const attached = () => terminal.isAttached() || getNative()?.isAttached();
  function listen(target, type, callback) {
    if (!target?.addEventListener) return;
    target.addEventListener(type, callback);
    listeners.push(() => target.removeEventListener(type, callback));
  }
  function clear() {
    snapshot = null; version++;
    entries.replaceChildren(); buttons.length = 0; get('name').textContent = '';
    get('mission').hidden = get('repositories').hidden = true;
    get('mission-id').textContent = get('mission-revision').textContent = '';
    get('repositories').replaceChildren();
  }
  function controls() {
    review.disabled = !enabled || busy || attached();
    for (const {button, native} of buttons) {
      button.disabled = !enabled || busy || attached() || native && !getNative();
    }
  }
  function element(tag, text) {
    const node = document.createElement(tag); node.textContent = text; return node;
  }
  function render(value) {
    clear(); snapshot = value;
    get('name').textContent = value.project;
    if (missionMode) {
      get('mission-id').textContent = value.mission.id;
      get('mission-revision').textContent = value.mission.revision;
      for (const repository of value.mission.repositories) {
        get('repositories').append(element('li', `${repository.name} · ${repository.available ? 'Available' : 'Unavailable'}`));
      }
      get('mission').hidden = get('repositories').hidden = false;
    }
    for (const entry of value.entries) {
      const row = document.createElement('li');
      row.append(element('h3', entry.title || (entry.kind === 'terminal' ? 'Terminal' : 'Task')));
      row.append(element('p', `${missionMode ? entry.repository + ' · ' : ''}${entry.kind === 'terminal' ? 'Terminal' : 'Task'} · ${entry.state}`));
      if (entry.directory !== null) row.append(element('p', entry.directory));
      if (entry.selector !== null) {
        const native = entry.kind === 'task';
        const button = element('button', native ? 'Continue Agent' : 'Continue terminal');
        button.type = 'button'; button.className = native ? 'browser-project-continue-native' : 'browser-project-continue';
        const reviewed = value;
        button.addEventListener('click', async () => {
          if (!enabled || busy || snapshot !== reviewed || attached()) return;
          const controller = native ? getNative() : terminal;
          if (!controller) return;
          busy = true; controls();
          try {
            await controller.continueProject({review: reviewed.review, selector: entry.selector},
              [missionMode ? entry.repository : null, entry.title || (native ? 'Agent' : 'Terminal'), entry.directory].filter(Boolean).join(' · '));
          } finally { busy = false; controls(); }
        });
        buttons.push({button, native}); row.append(button);
      }
      entries.append(row);
    }
    status.textContent = value.truncated ? `More ${missionMode ? 'Mission' : 'project'} activity is available on the host.`
      : value.entries.length ? 'Choose a running activity to continue.' : `No registered ${missionMode ? 'Mission' : 'project'} activity.`;
    controls();
  }
  async function refresh() {
    if (!enabled || busy || attached()) return;
    clear(); const attempt = version;
    const access = getNativeGrant();
    busy = true; controls(); status.textContent = `Reading ${missionMode ? 'Mission' : 'project'} activity…`;
    try {
      const response = await request('/api/terminal/project', {method: 'POST', headers: {
        'Content-Type': 'application/json', 'X-Aether-Terminal-Grant': grant,
        ...(access ? {'X-Aether-Native-Grant': access} : {}),
      }, body: '{}'});
      if (!enabled || attempt !== version || access !== getNativeGrant() || document.hidden) return;
      if (response.status === 401) { reset(); unauthorized(); return; }
      if (response.status === 403) { reset(); discard(); return; }
      if (!response.ok) throw Error('Project unavailable. Review again when the host is ready.');
      const value = validateProject(await response.json(), token(access), missionMode);
      if (!enabled || attempt !== version || access !== getNativeGrant() || document.hidden) return;
      render(value);
    } catch {
      if (enabled && attempt === version) { clear(); status.textContent = `Could not review the ${missionMode ? 'Mission' : 'project'}. Try again.`; }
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
    if (document.hidden) { clear(); status.textContent = `Review ${missionMode ? 'Mission' : 'project'} activity again to continue.`; }
  });
  listen(document.defaultView, 'pagehide', reset);
  clear(); panel.hidden = false;
  get('title').textContent = missionMode ? 'Mission working set' : 'Project working set';
  review.textContent = missionMode ? 'Review Mission' : 'Review project';
  status.textContent = getNativeGrant()
    ? `Review the ${missionMode ? 'Mission' : 'project'} to choose a running terminal or Agent.`
    : `Review the ${missionMode ? 'Mission' : 'project'} to choose an existing terminal.`;
  controls();
  return {reset, controls, refresh};
}
