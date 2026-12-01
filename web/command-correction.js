const preferenceKey = 'aether.command-corrections.v1';

export function installCommandCorrection(document, {invoke, getOwner}, storage) {
  const dialog = document.querySelector('#command-correction');
  const enabled = document.querySelector('#command-correction-enabled');
  const share = document.querySelector('#command-correction-share');
  const request = document.querySelector('#command-correction-request');
  const draft = document.querySelector('#command-correction-draft');
  const insert = document.querySelector('#command-correction-insert');
  const status = document.querySelector('#command-correction-status');
  const risk = document.querySelector('#command-correction-risk');
  let preferences = {enabled: false, share: false};
  try {
    storage ??= globalThis.localStorage;
    const saved = JSON.parse(storage?.getItem(preferenceKey) ?? 'null');
    if (saved && typeof saved.enabled === 'boolean' && typeof saved.share === 'boolean') preferences = saved;
  } catch {}
  enabled.checked = preferences.enabled;
  share.checked = preferences.share;
  let source = null, proposal = null, generation = 0, inspection = 0;
  let pending = false, inspectTimer = null;
  let configuration = Promise.resolve();

  function clearProposal() {
    proposal = null;
    inspection++;
    clearTimeout(inspectTimer);
    draft.value = '';
    draft.disabled = insert.disabled = true;
    risk.textContent = '';
    document.querySelector('#command-correction-evidence').textContent = '';
  }
  function controls() {
    request.disabled = !source || !preferences.enabled || pending || getOwner() !== source.owner;
    share.disabled = !preferences.enabled;
  }
  function configure() {
    generation++;
    clearProposal();
    preferences = {enabled: enabled.checked, share: share.checked};
    const next = {...preferences};
    configuration = configuration.catch(() => {}).then(() => invoke('configure_command_corrections', next));
    configuration.then(() => {
      try { storage?.setItem(preferenceKey, JSON.stringify(next)); } catch {}
    }).catch(error => { status.textContent = String(error?.message ?? error); });
    controls();
  }
  function current(captured, token) {
    return source === captured && token === generation && dialog.open && getOwner() === captured.owner;
  }
  function inspect() {
    const captured = source, review = proposal, text = draft.value, token = ++inspection;
    insert.disabled = true;
    if (!review || !captured || getOwner() !== captured.owner) return;
    void invoke('inspect_correction_draft', {owner: captured.owner, id: review.id, draft: text}).then(result => {
      if (token !== inspection || proposal !== review || draft.value !== text || getOwner() !== captured.owner) return;
      risk.textContent = result.risk ? `⚠ destructive: ${result.risk}` : '';
      status.textContent = 'Review the command before inserting it at the shell prompt.';
      insert.disabled = false;
    }).catch(error => {
      if (token === inspection && proposal === review) status.textContent = String(error?.message ?? error);
    });
  }
  enabled.addEventListener('change', configure);
  share.addEventListener('change', configure);
  draft.addEventListener('input', () => {
    inspection++;
    insert.disabled = true;
    clearTimeout(inspectTimer);
    inspectTimer = setTimeout(inspect, 200);
  });
  request.addEventListener('click', async () => {
    const captured = source, token = ++generation;
    if (!captured || !preferences.enabled || getOwner() !== captured.owner || pending) return;
    clearProposal();
    pending = true;
    controls();
    status.textContent = 'Checking local evidence…';
    try {
      await configuration;
      if (!current(captured, token)) return;
      const result = await invoke('request_command_correction', {owner: captured.owner, selection: captured.selection});
      if (!current(captured, token)) return;
      if (!result) { status.textContent = 'No supported correction was found. AI fallback requires explicit context sharing and a configured provider.'; return; }
      proposal = result;
      draft.value = result.command;
      draft.disabled = false;
      document.querySelector('#command-correction-evidence').textContent = `${result.title} · ${result.evidence}\n${result.message}`;
      risk.textContent = result.risk ? `⚠ destructive: ${result.risk}` : '';
      inspect();
    } catch (error) {
      if (current(captured, token)) status.textContent = String(error?.message ?? error);
    } finally { pending = false; controls(); }
  });
  document.querySelector('#command-correction-form').addEventListener('submit', async event => {
    event.preventDefault();
    const captured = source, review = proposal, token = generation;
    if (!captured || !review || insert.disabled || getOwner() !== captured.owner) return;
    insert.disabled = true;
    draft.disabled = true;
    try {
      await invoke('insert_command_correction', {owner: captured.owner, id: review.id, draft: draft.value});
      if (!current(captured, token)) return;
      clearProposal();
      status.textContent = 'Correction inserted at the shell prompt. Press Enter there when ready.';
    } catch (error) {
      if (current(captured, token)) { status.textContent = String(error?.message ?? error); draft.disabled = false; }
    }
  });
  function close() {
    generation++;
    clearProposal();
    source = null;
    // Cancel pending probes and provider work while retaining the preferences.
    configuration = configuration.catch(() => {}).then(() => invoke('configure_command_corrections', {...preferences}));
    configuration.catch(() => {});
    dialog.close();
  }
  document.querySelector('#command-correction-close').addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  configure();
  return {
    offer(block, owner) {
      if (!owner || getOwner() !== owner) return;
      generation++;
      clearProposal();
      source = {owner, selection: {sequence: block.sequence, revision: block.revision}};
      document.querySelector('#command-correction-original').textContent = block.command.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '\ufffd');
      status.textContent = preferences.enabled ? 'Request a suggestion for this failed command.' : 'Enable command corrections to request a suggestion.';
      controls();
      if (!dialog.open) dialog.showModal();
    },
  };
}
