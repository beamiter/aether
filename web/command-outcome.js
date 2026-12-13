// Match jterm_runtime::exit_status::{interrupt_signal, is_job_stop}. These
// are shell conventions, so keep the reported number visible in every view.
export function commandOutcome(code) {
  if (!Number.isInteger(code)) return 'unknown';
  if (code === 0) return 'success';
  if (code >= 147 && code <= 150) return 'suspended';
  if (code === 130 || code === 141 || code === 143) return 'interrupted';
  return 'failure';
}

export function commandExitLabel(code) {
  const kind = commandOutcome(code);
  if (kind === 'unknown') return 'Exit status unavailable';
  const suffix = kind === 'suspended' || kind === 'interrupted' ? ' · ' + kind : '';
  return 'Exit ' + code + suffix;
}

export const commandFailed = code => commandOutcome(code) === 'failure';
