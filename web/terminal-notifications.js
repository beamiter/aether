const storageKey = 'aether.terminal-notifications.v1';
const defaults = {enabled: true, threshold_ms: 10000};
function valid(value) {
  return value && typeof value.enabled === 'boolean' && Number.isSafeInteger(value.threshold_ms) &&
    value.threshold_ms >= 1000 && value.threshold_ms <= 86400000;
}

function milliseconds(value) {
  // Number inputs also allow exponents. Reject sub-millisecond digits before
  // converting so rounding only fixes floating-point error (e.g. 1.001 s).
  const decimal = /^(\d*)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(value);
  if (!decimal) return NaN;
  const [, whole, fraction = '', exponent = '0'] = decimal;
  const end = whole.length + Number(exponent) + 3;
  if (end < 0 || /[1-9]/.test((whole + fraction).slice(end))) return NaN;
  return Math.round(Number(value) * 1000);
}

export function installTerminalNotifications(document, invoke, storage) {
  const dialog = document.querySelector('#notification-settings');
  const form = document.querySelector('#notification-settings-form');
  const enabled = document.querySelector('#notification-settings-enabled');
  const threshold = document.querySelector('#notification-settings-threshold');
  const status = document.querySelector('#notification-settings-status');
  const submit = document.querySelector('#notification-settings-save');
  let preferences = defaults;
  try {
    storage ??= globalThis.localStorage;
    const saved = JSON.parse(storage?.getItem(storageKey) ?? 'null');
    if (valid(saved)) preferences = {enabled: saved.enabled, threshold_ms: saved.threshold_ms};
    else if (saved?.enabled === false) preferences = {...defaults, enabled: false};
  } catch {}

  const available = typeof invoke === 'function';
  let confirmed = false, pending = null;
  let notice = available ? '' : 'Command notifications require the desktop app.';
  function controls() {
    submit.disabled = enabled.disabled = threshold.disabled = !available || pending !== null;
  }
  async function configure(next) {
    // Reconfiguring clears the native timers for commands already running.
    // A storage retry should not restart those measurements.
    if (confirmed && next.enabled === preferences.enabled && next.threshold_ms === preferences.threshold_ms) return;
    confirmed = false;
    await invoke('configure_terminal_notifications', next);
    preferences = next;
    confirmed = true;
  }
  const ready = available && configure(preferences).catch(error => {
    notice = `Notifications unavailable: ${String(error?.message ?? error)}`;
    if (!pending && !status.textContent) status.textContent = notice;
  });

  document.querySelector('#notification-settings-open').addEventListener('click', () => {
    // Closing the dialog does not cancel a save already sent to the host.
    const current = pending ?? preferences;
    enabled.checked = current.enabled;
    threshold.value = String(current.threshold_ms / 1000);
    if (!pending) status.textContent = notice;
    controls();
    if (!dialog.open) dialog.showModal();
  });
  document.querySelector('#notification-settings-close').addEventListener('click', () => dialog.close());
  form.addEventListener('input', () => {
    if (available && !pending) status.textContent = '';
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (!dialog.open || !available || pending) return;
    const next = {enabled: enabled.checked, threshold_ms: milliseconds(threshold.value)};
    if (!valid(next)) {
      status.textContent = 'Choose a threshold between 1 and 86400 seconds in increments of 0.001.';
      return;
    }
    pending = next;
    status.textContent = 'Saving notification preferences…';
    // Disabling a focused input can return keyboard events to the terminal.
    const focus = document.activeElement;
    if (focus === enabled || focus === threshold || focus === submit) {
      status.tabIndex = -1;
      status.focus({preventScroll: true});
    }
    controls();
    try {
      await ready;
      await configure(next);
      try {
        storage.setItem(storageKey, JSON.stringify(next));
        notice = '';
      } catch { notice = 'Applied for this window. Preferences could not be saved.'; }
      status.textContent = notice || 'Notification preferences saved.';
    } catch (error) { status.textContent = String(error?.message ?? error); }
    finally {
      pending = null;
      controls();
      if (dialog.open && document.activeElement === status) focus?.focus();
    }
  });
}
