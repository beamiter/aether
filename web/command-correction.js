import {holdReviewKey} from './shortcut-settings.js';

const preferenceKey = 'aether.command-corrections.v1';

export function installCommandCorrection(document, {invoke, getOwner, holdKey, withInput=(_owner,send)=>send()}, storage) {
  const dialog = document.querySelector('#command-correction');
  const enabled = document.querySelector('#command-correction-enabled');
  const share = document.querySelector('#command-correction-share');
  const provider = document.querySelector('#command-correction-provider');
  const request = document.querySelector('#command-correction-request');
  const draft = document.querySelector('#command-correction-draft');
  const insert = document.querySelector('#command-correction-insert');
  const confirm = document.querySelector('#command-correction-confirm');
  const status = document.querySelector('#command-correction-status');
  const risk = document.querySelector('#command-correction-risk');
  let preferences = {enabled: false, share: false};
  try {
    storage ??= globalThis.localStorage;
    const saved = JSON.parse(storage?.getItem(preferenceKey) ?? 'null');
    if (saved && typeof saved.enabled === 'boolean') preferences.enabled = saved.enabled;
  } catch {}
  enabled.checked = preferences.enabled;
  share.checked = preferences.share;
  let source = null, proposal = null, generation = 0, inspection = 0;
  let pending = false, inspectTimer = null, inspected = null;
  let configuration = Promise.resolve(), providerVersion = null;

  function clearProposal() {
    proposal = null;
    inspected = null;
    inspection++;
    clearTimeout(inspectTimer);
    draft.value = '';
    draft.disabled = insert.disabled = confirm.disabled = true;
    risk.textContent = '';
    document.querySelector('#command-correction-evidence').textContent = '';
  }
  function controls() {
    request.disabled = !source || !preferences.enabled || pending || getOwner() !== source.owner;
    enabled.disabled = pending && !!proposal;
    share.disabled = !preferences.enabled || enabled.disabled || !providerVersion;
  }
  function configure() {
    generation++;
    clearProposal();
    if (!enabled.checked) share.checked = false;
    preferences = {enabled: enabled.checked, share: share.checked};
    const next = {...preferences, ...(share.checked ? {providerVersion} : {})};
    configuration = configuration.catch(() => {}).then(() => invoke('configure_command_corrections', next));
    const currentConfiguration = configuration;
    configuration.then(target => {
      if (currentConfiguration !== configuration) return;
      providerVersion = target?.provider ? target.provider_version : null;
      provider.textContent = target?.provider || 'an AI provider (choose one in Settings)';
      controls();
      try { storage?.setItem(preferenceKey, JSON.stringify({enabled:next.enabled})); } catch {}
    }).catch(error => {
      if (currentConfiguration !== configuration) return;
      share.checked = preferences.share = false;
      status.textContent = String(error?.message ?? error);
    });
    controls();
  }
  function current(captured, token) {
    return source === captured && token === generation && dialog.open && getOwner() === captured.owner;
  }
  function inspect() {
    const captured = source, review = proposal, text = draft.value, token = ++inspection;
    inspected = null;
    insert.disabled = confirm.disabled = true;
    if (!review || !captured || getOwner() !== captured.owner) return;
    void invoke('inspect_correction_draft', {owner: captured.owner, id: review.id, draft: text}).then(result => {
      if (token !== inspection || proposal !== review || draft.value !== text || getOwner() !== captured.owner) return;
      risk.textContent = result.risk ? `⚠ destructive: ${result.risk}` : '';
      status.textContent = 'Enter inserts the draft for editing. Running it requires separate confirmation.';
      inspected = text;
      insert.disabled = confirm.disabled = false;
    }).catch(error => {
      if (token === inspection && proposal === review) status.textContent = String(error?.message ?? error);
    });
  }
  enabled.addEventListener('change', configure);
  share.addEventListener('change', configure);
  document.addEventListener?.('aether-ai-settings', () => {
    share.checked = false;
    configure();
  });
  draft.addEventListener('input', () => {
    inspection++;
    inspected = null;
    insert.disabled = confirm.disabled = true;
    clearTimeout(inspectTimer);
    inspectTimer = setTimeout(inspect, 200);
  });
  request.addEventListener('click', async () => {
    const captured = source;
    if (!captured || !preferences.enabled || getOwner() !== captured.owner || pending) return;
    const token = ++generation;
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
    return deliver(false);
  });
  confirm.addEventListener('click', () => deliver(true));
  async function deliver(run) {
    const captured = source, review = proposal, token = generation, line = draft.value;
    if (!captured || !review || pending || inspected !== line || (run ? confirm : insert).disabled ||
        !current(captured, token)) return;
    pending = true;
    insert.disabled = confirm.disabled = draft.disabled = true;
    controls();
    try {
      const result = await withInput(captured.owner, () => {
        if (!current(captured, token) || proposal !== review || line !== draft.value) {
          throw Error('This correction changed. Inspect the new draft.');
        }
        return invoke(run ? 'review_command_correction' : 'insert_command_correction',
          {owner: captured.owner, id: review.id, draft: line});
      });
      if (!current(captured, token)) return;
      if (run && result !== true) {
        status.textContent = result === false ? 'Cancelled. Nothing was submitted.' :
          'Submission not confirmed. Check the original shell before retrying.';
        draft.disabled = false;
        if (result === false && line === draft.value) insert.disabled = confirm.disabled = false;
        return;
      }
      clearProposal();
      status.textContent = run ? 'Correction submitted once.' : 'Correction inserted at the shell prompt. Press Enter there when ready.';
    } catch (error) {
      if (current(captured, token)) { status.textContent = String(error?.message ?? error); draft.disabled = false; }
    } finally {pending = false;controls();}
  }
  function close() {
    generation++;
    clearProposal();
    source = null;
    // Sharing is an opt-in for this review and this provider only.
    share.checked = preferences.share = false;
    configuration = configuration.catch(() => {}).then(() => invoke('configure_command_corrections', {...preferences}));
    configuration.catch(() => {});
    dialog.close();
  }
  const dismiss = document.querySelector('#command-correction-close');
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape' || event.target === dismiss) holdReviewKey(event, holdKey);
  });
  dismiss.addEventListener('click', close);
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  configure();
  return {
    offer(block, owner) {
      if (!owner || getOwner() !== owner) return;
      if (share.checked) {share.checked = false;configure();}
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
