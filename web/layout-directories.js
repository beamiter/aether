import {validWorkingDirectory} from './local-layout.js';

// This checkpoint contains only kernel-observed directories, keyed by retained
// PTY identity. Decorated labels and terminal OSC text never enter saved state.
export function installLayoutDirectories({invoke, getOwner, getTabs, onDirectories,
  interval = globalThis.setInterval, delay = globalThis.setTimeout}) {
  let busy = false;
  let scheduled = false;
  let again = false;
  function roster() {
    return getTabs().map(tab => `${tab.epoch}:${tab.session}`).sort().join('|');
  }
  async function refresh() {
    const owner = getOwner();
    const tabs=getTabs();
    if (!tabs.length) return;
    if (busy) { again = true; return; }
    busy = true;
    const snapshot = roster();
    try {
      const rows = await invoke('local_shell_working_directories', {owner,tabs});
      if (owner !== getOwner() || snapshot !== roster()) return;
      if (!Array.isArray(rows) || rows.length > 8 ||
          new Set(rows.map(row => row?.session)).size !== rows.length ||
          new Set(rows.map(row => row?.epoch)).size !== rows.length ||
          rows.some(row => !row || !Number.isInteger(row.epoch) || row.epoch < 1 ||
            typeof row.session !== 'string' || !/^[a-f0-9]{32}$/.test(row.session) ||
            row.title !== undefined && (typeof row.title !== 'string' || row.title.length > 402 || /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(row.title)) ||
            row.cwd !== null && !validWorkingDirectory(row.cwd))) return;
      onDirectories(rows);
    } catch {
      // A retired owner or temporarily unavailable cwd preserves its last checkpoint.
    } finally {
      busy = false;
      if (again) { again = false; request(); }
    }
  }
  function request() {
    if (scheduled) return;
    scheduled = true;
    delay(() => { scheduled = false; void refresh(); }, 100);
  }
  interval(() => {
    if (!globalThis.document?.hidden) request();
  }, 4000);
  // The status stream carries a counter only. Keep all text on the
  // existing validated, owner-bound directory path, including on restore.
  let titleOwner = null, lastRevision;
  function titleChanged(owner, revision) {
    if (!owner || owner !== getOwner() || !Number.isInteger(revision) ||
        revision < 0 || revision > 0xffffffff) return;
    if (owner === titleOwner && revision === lastRevision) return;
    titleOwner = owner;
    lastRevision = revision;
    request();
  }
  return {request, refresh, titleChanged};
}
