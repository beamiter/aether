export const NATIVE_GRANT_KEY = 'aether.browser.native-grant.v1';
export const TERMINAL_GRANT_KEY = 'aether.browser.terminal-grant.v1';
export const EVA_GRANT_KEY = 'aether.browser.eva-grant.v1';
const EVA_RESUME_KEY = 'aether.browser.eva-resume.v1';
const isGrant = value => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

const SCHEMA = 'jterm-workspace-browser/v1';

export function validateWorkspace(value) {
  if (!value || value.schema !== SCHEMA || !Array.isArray(value.rows) ||
      value.rows.length > 50 || typeof value.has_more !== 'boolean') {
    throw new Error('The host returned an invalid workspace catalog.');
  }
  for (const row of value.rows) {
    const limits = {title: 256, kind: 16, provider: 64, state: 64};
    if (!row || !Object.entries(limits).every(([key, limit]) =>
        typeof row[key] === 'string' && new TextEncoder().encode(row[key]).byteLength <= limit) ||
        !Number.isSafeInteger(row.updated_at_ms) || row.updated_at_ms < 0) {
      throw new Error('The host returned an invalid workspace item.');
    }
  }
  return value;
}

export function installWorkspace(document, fetcher = globalThis.fetch.bind(globalThis), options = {}) {
  let storage;
  try { storage = options.storage ?? globalThis.sessionStorage; } catch { /* Memory-only when browser storage is unavailable. */ }
  let grant = null, terminal = null, terminalVersion = 0, project = null, projectMode = false, missionMode = false;
  try { const saved = storage?.getItem(TERMINAL_GRANT_KEY); if (isGrant(saved)) grant = saved; else storage?.removeItem(TERMINAL_GRANT_KEY); } catch {}
  const loadTerminal = options.loadTerminal ?? (() => import('./browser-terminal.js'));
  const loadProject = options.loadProject ?? (() => import('./browser-project.js'));
  let nativeGrant = null, native = null, nativeVersion = 0;
  try { const saved = storage?.getItem(NATIVE_GRANT_KEY); if (isGrant(saved)) nativeGrant = saved; else storage?.removeItem(NATIVE_GRANT_KEY); } catch {}
  const loadNative = options.loadNative ?? (() => import('./browser-native.js'));
  let evaGrant = null, eva = null, evaVersion = 0;
  try {
    const saved = storage?.getItem(EVA_GRANT_KEY);
    if (isGrant(saved)) evaGrant = saved;
    else {
      storage?.removeItem(EVA_GRANT_KEY);
      storage?.removeItem(EVA_RESUME_KEY);
    }
  } catch {}
  const loadEva = options.loadEva ?? (() => import('./browser-eva.js'));
  function forgetEva() {
    evaGrant = null; evaVersion++;
    try { storage?.removeItem(EVA_GRANT_KEY); storage?.removeItem(EVA_RESUME_KEY); } catch {}
    eva?.reset(); eva = null;
  }
  function rememberEva(value) {
    forgetEva();
    if (!isGrant(value)) return;
    evaGrant = value;
    try { storage?.setItem(EVA_GRANT_KEY, value); } catch {}
  }
  async function enableEva() {
    if (eva?.isEnabled?.() === false) eva = null;
    if (!evaGrant || eva) return;
    const token = ++evaVersion, access = evaGrant;
    try {
      const module = await loadEva();
      if (token !== evaVersion || access !== evaGrant || !authenticated) return;
      eva = module.installBrowserEva(document, {grant: access, request, storage,
        unauthorized() { if (token === evaVersion) { showPairing(); message('Session expired. Pair this browser again.'); } },
        discard() { if (token === evaVersion) forgetEva(); },
      });
    } catch { if (token === evaVersion) message('Connected to the host. Eva controls could not load. Refresh this page to try again.', true); }
  }
  function forgetNative() {
    nativeGrant = null; nativeVersion++;
    try { storage?.removeItem(NATIVE_GRANT_KEY); } catch {}
    native?.reset(); native = null;
    project?.controls();
  }
  function rememberNative(value) {
    forgetNative();
    if (!isGrant(value)) return;
    nativeGrant = value;
    try { storage?.setItem(NATIVE_GRANT_KEY, value); } catch {}
  }
  async function enableNative() {
    if (native?.isEnabled?.() === false) native = null;
    if (!nativeGrant || native) return;
    const token = ++nativeVersion, access = nativeGrant;
    try {
      const module = await loadNative();
      if (token !== nativeVersion || access !== nativeGrant || !authenticated) return;
      native = module.installBrowserNative(document, {grant: access, request, projectMode,
        changed() { project?.controls(); },
        unauthorized() { if (token === nativeVersion) { showPairing(); message('Session expired. Pair this browser again.'); } },
        discard() { if (token === nativeVersion) forgetNative(); },
      });
      project?.controls();
    } catch { if (token === nativeVersion) message('Catalog connected. Agent controls could not load. Refresh this page to try again.', true); }
  }
  function forgetTerminal() {
    grant = null; terminalVersion++;
    try { storage?.removeItem(TERMINAL_GRANT_KEY); } catch {}
    project?.reset(); project = null;
    terminal?.reset(); terminal = null;
  }
  function rememberTerminal(value) {
    forgetTerminal();
    if (!isGrant(value)) return;
    grant = value;
    try { storage?.setItem(TERMINAL_GRANT_KEY, value); } catch {}
  }
  async function enableTerminal() {
    if (terminal?.isEnabled?.() === false) { project?.reset(); project = null; terminal = null; }
    if (!grant || terminal) return;
    const token = ++terminalVersion, access = grant;
    try {
      const [module, projectModule] = await Promise.all([loadTerminal(), projectMode ? loadProject() : null]);
      if (token !== terminalVersion || access !== grant || !authenticated) return;
      terminal = module.installBrowserTerminal(document, {grant: access, request, projectMode,
        changed() { project?.controls(); },
        unauthorized() { if (token === terminalVersion) { showPairing(); message('Session expired. Pair this browser again.'); } },
        discard() { if (token === terminalVersion) forgetTerminal(); },
      });
      if (projectModule) {
        project = projectModule.installBrowserProject(document, {grant: access, request, terminal, missionMode,
          getNativeGrant: () => nativeGrant, getNative: () => native,
          unauthorized() { if (token === terminalVersion) { showPairing(); message('Session expired. Pair this browser again.'); } },
          discard() { if (token === terminalVersion) forgetTerminal(); },
        });
      }
    } catch {
      if (token === terminalVersion) {
        project?.reset(); project = null; terminal?.reset(); terminal = null;
        message('Connected to the host. Terminal controls could not load. Refresh this page to try again.', true);
      }
    }
  }
  const get = id => document.getElementById(id);
  const pair = get('pair-panel'), catalog = get('catalog-panel'), form = get('pair-form');
  const code = get('pair-code'), status = get('status'), rows = get('catalog-rows');
  const refreshButton = get('refresh'), logoutButton = get('logout'), pairButton = get('pair-button');
  const retry = get('retry'), summary = get('catalog-summary');
  let busy = false, authenticated = false;

  function message(text, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }
  function clearCatalog() {
    rows.replaceChildren();
    summary.textContent = '';
  }
  function setBusy(value) {
    busy = value;
    for (const button of [refreshButton, logoutButton, pairButton, retry]) button.disabled = value;
    code.disabled = value;
    form.setAttribute('aria-busy', String(value));
    catalog.setAttribute('aria-busy', String(value));
  }
  function showPairing() {
    forgetEva();
    forgetTerminal();
    forgetNative();
    authenticated = false;
    clearCatalog();
    code.value = '';
    catalog.hidden = true;
    pair.hidden = false;
    retry.hidden = true;
  }
  async function request(path, options = {}) {
    return fetcher(path, {credentials: 'same-origin', cache: 'no-store', ...options,
      headers: {Accept: 'application/json', ...options.headers}});
  }
  function render(snapshot, scope) {
    const mission = scope === 'mission';
    const scoped = mission || scope === 'project';
    if (projectMode !== scoped || missionMode !== mission) {
      project?.reset(); project = null; terminal?.reset(); terminal = null; terminalVersion++;
      native?.reset(); native = null; nativeVersion++;
      eva?.reset(); eva = null; evaVersion++;
      projectMode = scoped;
      missionMode = mission;
    }
    clearCatalog();
    for (const item of scoped ? [] : snapshot.rows) {
      const tr = document.createElement('tr');
      const date = new Date(item.updated_at_ms);
      const updated = item.updated_at_ms === 0 || !Number.isFinite(date.getTime())
        ? 'Not recorded' : date.toLocaleString();
      for (const text of [item.title, item.kind, item.provider || '—', item.state, updated]) {
        const td = document.createElement('td');
        td.textContent = text;
        tr.append(td);
      }
      rows.append(tr);
    }
    const count = snapshot.rows.length;
    get('catalog-title').textContent = mission ? 'Mission workspace' : scoped ? 'Project workspace' : 'Host catalog';
    get('catalog-table').hidden = scoped;
    get('catalog-hint').hidden = scoped;
    summary.hidden = scoped;
    summary.textContent = count === 0 ? 'No workspace items are available.'
      : `${count} workspace ${count === 1 ? 'item' : 'items'}.`;
    if (snapshot.has_more) summary.textContent += ' More items are available on the host.';
    authenticated = true;
    pair.hidden = true;
    catalog.hidden = false;
    retry.hidden = true;
    message('Connected to the host.');
    void enableTerminal();
    void enableNative();
    void enableEva();
  }
  async function load() {
    const response = await request('/api/workspace');
    if (response.status === 401) {
      showPairing();
      message('Pair this browser to view the workspace.');
      return;
    }
    if (!response.ok) throw new Error('Could not load the workspace. Try again.');
    render(validateWorkspace(await response.json()), response.headers?.get('X-Aether-Workspace-Scope'));
  }
  function failed(error) {
    eva?.suspend?.();
    project?.reset(); project = null; terminal?.reset(); terminal = null; terminalVersion++;
    native?.reset(); native = null; nativeVersion++;
    clearCatalog();
    // Host response bodies and server error strings never become page content.
    message(error instanceof SyntaxError ? 'The host returned an unreadable response. Try again.'
      : error?.message?.startsWith('The host returned an invalid workspace') ? error.message
      : 'Could not complete the request. Check the connection and try again.', true);
    retry.hidden = false;
  }
  async function refresh() {
    if (busy) return;
    setBusy(true);
    message('Loading workspace…');
    try { await load(); } catch (error) { failed(error); }
    finally { setBusy(false); }
  }
  async function submit(event) {
    event.preventDefault();
    if (busy || !code.value) return;
    // The code lives only in this request body; clear the visible field before awaiting.
    const body = JSON.stringify({code: code.value});
    code.value = '';
    setBusy(true);
    message('Pairing with the host…');
    try {
      const response = await request('/api/pair', {method: 'POST',
        headers: {'Content-Type': 'application/json'}, body});
      if (!response.ok) {
        showPairing();
        message(response.status === 409 ? 'This pairing code was used or expired. Ask the host owner to restart the browser host and provide a fresh code.'
          : response.status === 429 ? 'Too many attempts. Wait before trying again.'
          : 'Pairing failed. Check the code shown by the host and try again.', true);
        return;
      }
      rememberTerminal(response.headers?.get('X-Aether-Terminal-Grant'));
      rememberNative(response.headers?.get('X-Aether-Native-Grant'));
      rememberEva(response.headers?.get('X-Aether-Eva-Grant'));
      await load();
    } catch (error) { failed(error); }
    finally { setBusy(false); }
  }
  async function logout() {
    if (busy || !authenticated) return;
    setBusy(true);
    forgetEva();
    forgetTerminal();
    forgetNative();
    clearCatalog();
    message('Signing out…');
    try {
      const response = await request('/api/logout', {method: 'POST'});
      if (!response.ok && response.status !== 401) {
        message('Sign out was not confirmed. Try signing out again.', true);
        return;
      }
      showPairing();
      message('Signed out. Ask the host owner to restart the browser host for a fresh pairing code.');
    } catch {
      message('Sign out was not confirmed. Check the connection and try again.', true);
    } finally { setBusy(false); }
  }
  form.addEventListener('submit', submit);
  refreshButton.addEventListener('click', refresh);
  retry.addEventListener('click', refresh);
  logoutButton.addEventListener('click', logout);
  document.defaultView?.addEventListener('pageshow', event => {
    if (event.persisted) void refresh();
  });
  const ready = refresh();
  return {ready, refresh};
}

if (typeof document !== 'undefined') installWorkspace(document);
