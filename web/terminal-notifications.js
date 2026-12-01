const storageKey = 'aether.terminal-notifications.v1';
const defaults = {enabled: true, threshold_ms: 10000};
function valid(value) {
  return value && typeof value.enabled === 'boolean' && Number.isSafeInteger(value.threshold_ms) &&
    value.threshold_ms >= 1000 && value.threshold_ms <= 86400000;
}

export function installTerminalNotifications(document, invoke, storage) {
  const dialog = document.querySelector('#notification-settings');
  const form = document.querySelector('#notification-settings-form');
  const enabled = document.querySelector('#notification-settings-enabled');
  const threshold = document.querySelector('#notification-settings-threshold');
  const status = document.querySelector('#notification-settings-status');
  let preferences = defaults;
  try {
    storage ??= globalThis.localStorage;
    const saved = JSON.parse(storage?.getItem(storageKey) ?? 'null');
    if (valid(saved)) preferences = saved;
  } catch {}
  let applied = Promise.resolve(invoke('configure_terminal_notifications', preferences));
  applied.catch(error => { status.textContent = `Notifications unavailable: ${String(error?.message ?? error)}`; });
  document.querySelector('#notification-settings-open').addEventListener('click', () => {
    enabled.checked = preferences.enabled;
    threshold.value = String(preferences.threshold_ms / 1000);
    if (!dialog.open) dialog.showModal();
  });
  document.querySelector('#notification-settings-close').addEventListener('click', () => dialog.close());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const next = {enabled: enabled.checked, threshold_ms: Number(threshold.value) * 1000};
    if (!valid(next)) { status.textContent = 'Choose a threshold between 1 and 86400 seconds.'; return; }
    const submit = document.querySelector('#notification-settings-save');
    submit.disabled = true;
    try {
      await applied.catch(() => {});
      applied = Promise.resolve(invoke('configure_terminal_notifications', next));
      await applied;
      preferences = next;
      try {
        storage?.setItem(storageKey, JSON.stringify(next));
        status.textContent = 'Notification preferences saved.';
      } catch { status.textContent = 'Applied for this window. Preferences could not be saved.'; }
    } catch (error) { status.textContent = String(error?.message ?? error); }
    finally { submit.disabled = false; }
  });
}
