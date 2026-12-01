// Slow metadata probes stay outside the terminal frame and input pipelines.
export function installPaneGit(document, {invoke, getOwner, getPanes}) {
  const labels = new Map();
  let busy = false;
  function labelFor(id) {
    if (!labels.has(id)) {
      const label = document.createElement('div');
      label.className = 'pane-directory';
      label.hidden = true;
      label.setAttribute('aria-label', 'Terminal working directory and Git status');
      document.getElementById(id)?.prepend(label);
      labels.set(id, label);
    }
    return labels.get(id);
  }
  async function refresh() {
    const owner = getOwner();
    const panes = getPanes();
    for (const [id, label] of labels) {
      if (!owner || !panes.some(pane => pane.id === id)) label.hidden = true;
    }
    if (!owner || document.hidden || busy) return;
    busy = true;
    try {
      const rows = await invoke('local_pane_directories', {owner});
      if (owner !== getOwner()) return;
      for (const pane of getPanes()) {
        const label = labelFor(pane.id);
        const row = rows.find(row => row.epoch === pane.epoch);
        label.hidden = !row;
        if (row) {
          label.textContent = row.cwd + (row.branch ? `  ·  ${row.branch}${row.dirty ? ' *' : ''}` : '');
          label.title = row.cwd + (row.branch ? `\nGit branch ${row.branch}${row.dirty ? ', uncommitted changes' : ', clean'}` : '');
        }
      }
    } catch {
      // A tab may disappear while its metadata is being probed.
      if (owner === getOwner()) for (const label of labels.values()) label.hidden = true;
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(refresh, 1500);
  document.addEventListener('visibilitychange', refresh);
  void refresh();
  return () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', refresh);
    for (const label of labels.values()) label.remove();
  };
}
