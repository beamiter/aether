// Slow metadata probes stay outside the terminal frame and input pipelines.
export function installPaneGit(document, {invoke, getOwner, getPanes, onActive=()=>{},
  interval = globalThis.setInterval, cancelInterval = globalThis.clearInterval}) {
  const labels = new Map();
  let displayedOwner = null, busy = false, again = false, disposed = false;
  let viewVersion = 0;
  function display(entry, row) {
    const previous = entry.row;
    if (row?.epoch === previous?.epoch && row?.cwd === previous?.cwd &&
        row?.branch === previous?.branch && row?.dirty === previous?.dirty) return;
    const {label} = entry;
    const text = row ? row.cwd + (row.branch ? `  ·  ${row.branch}${row.dirty ? ' *' : ''}` : '') : '';
    const title = row ? row.cwd + (row.branch ? `\nGit branch ${row.branch}${row.dirty ? ', uncommitted changes' : ', clean'}` : '') : '';
    if (label.textContent !== text) label.textContent = text;
    if (label.title !== title) label.title = title;
    const hidden = !row;
    if (label.hidden !== hidden) label.hidden = hidden;
    entry.row = row;
  }
  function entryFor(id) {
    const parent = document.getElementById(id);
    if (!parent) return null;
    const entry = labels.get(id);
    if (entry?.parent === parent) return entry;
    entry?.label.remove();
    const label = document.createElement('div');
    label.className = 'pane-directory';
    label.setAttribute('aria-label', 'Terminal working directory and Git status');
    parent.prepend(label);
    const next = {label, parent, row: null};
    labels.set(id, next);
    return next;
  }
  function retire(owner, panes) {
    const ownerChanged = displayedOwner !== owner;
    if (ownerChanged) viewVersion++;
    for (const [id, entry] of labels) {
      if (ownerChanged || !owner || !panes.some(pane => pane.id === id && pane.epoch === entry.row?.epoch)) {
        display(entry, null);
      }
    }
    displayedOwner = owner;
    return ownerChanged;
  }
  async function refresh() {
    if (disposed) return;
    const owner = getOwner();
    const panes = getPanes();
    const ownerChanged = retire(owner, panes);
    if (!owner || document.hidden) return;
    const epochs = [...new Set(panes.map(pane => pane.epoch).filter(epoch => Number.isInteger(epoch) && epoch > 0))];
    if (!epochs.length) return;
    if (busy) {
      again ||= ownerChanged;
      return;
    }
    busy = true;
    again = false;
    const requestVersion = viewVersion;
    try {
      const rows = await invoke('local_pane_directories', {owner, epochs});
      if (disposed || requestVersion !== viewVersion || owner !== getOwner() || document.hidden) return;
      const visible = getPanes();
      retire(owner, visible);
      for (const pane of visible) {
        if (!epochs.includes(pane.epoch)) continue;
        const row = rows.find(row => row.epoch === pane.epoch) ?? null;
        if (pane.id==='active-pane') onActive(owner,row);
        const entry = row ? entryFor(pane.id) : labels.get(pane.id);
        if (entry) display(entry, row);
      }
    } catch {
      // A tab may disappear while its metadata is being probed.
      if (!disposed && requestVersion === viewVersion && owner === getOwner()) {
        onActive(owner,null);
        for (const entry of labels.values()) display(entry, null);
      }
    } finally {
      busy = false;
      if (again) void refresh();
    }
  }
  function refreshAfterViewChange() {
    viewVersion++;
    if (busy) again = true;
    void refresh();
  }
  const timer = interval(refresh, 3000);
  document.addEventListener('visibilitychange', refreshAfterViewChange);
  document.addEventListener('aether-tab-privacy-changed', refreshAfterViewChange);
  document.addEventListener('aether-active-pane-changed', refreshAfterViewChange);
  document.defaultView?.addEventListener?.('focus', refresh);
  void refresh();
  return () => {
    disposed = true;
    again = false;
    cancelInterval(timer);
    document.removeEventListener('visibilitychange', refreshAfterViewChange);
    document.removeEventListener('aether-tab-privacy-changed', refreshAfterViewChange);
    document.removeEventListener('aether-active-pane-changed', refreshAfterViewChange);
    document.defaultView?.removeEventListener?.('focus', refresh);
    for (const entry of labels.values()) entry.label.remove();
    labels.clear();
  };
}
