const color = channels => `rgb(${channels.join(' ')})`;

export function installAppearance(document, invoke, applyTerminalFont=()=>{}) {
  const dialog = document.querySelector('#appearance');
  const select = document.querySelector('#appearance-theme');
  const apply = document.querySelector('#appearance-apply');
  const refresh = document.querySelector('#appearance-refresh');
  const status = document.querySelector('#appearance-status');
  const fontFamily = document.querySelector('#terminal-font-family');
  const fontSize = document.querySelector('#terminal-font-size');
  const shell = document.querySelector('#terminal-local-shell');
  const scrollback = document.querySelector('#terminal-scrollback');
  const savePreferences = document.querySelector('#terminal-preferences-apply');
  let selected = 'aether-default';
  let pending = false;

  function setPending(value) {
    pending = value;
    apply.disabled = refresh.disabled = savePreferences.disabled = value;
  }

  function accept(settings) {
    selected = settings.selected;
    select.replaceChildren();
    for (const name of settings.themes) {
      const option = document.createElement('option');
      option.value = name;
      option.textContent = name === 'aether-default' ? 'Aether Default' : name;
      select.append(option);
    }
    select.value = selected;
    const style = document.documentElement.style;
    const ui = settings.theme?.ui;
    const values = ui ? {
      'background-color': color(ui.window_bg), color: color(ui.text),
      '--panel': color(ui.panel_bg), '--border': color(ui.border), '--muted': color(ui.text_disabled),
    } : {};
    for (const property of ['background-color', 'color', '--panel', '--border', '--muted']) {
      if (property in values) style.setProperty(property, values[property]);
      else style.removeProperty(property);
    }
    if (settings.preferences) {
      const preferences = settings.preferences;
      fontFamily.value = preferences.font_family;
      fontSize.value = String(preferences.font_size);
      shell.value = preferences.local_shell ?? '';
      scrollback.value = String(preferences.scrollback_rows);
      applyTerminalFont(preferences);
    }
    status.textContent = settings.diagnostics.join(' ');
  }

  async function load() {
    if (pending) return;
    setPending(true);
    try { accept(await invoke('read_appearance')); }
    catch (error) { status.textContent = String(error?.message ?? error); }
    finally { setPending(false); }
  }

  document.querySelector('#appearance-open').addEventListener('click', () => {
    if (!dialog.open) dialog.showModal();
    void load();
  });
  document.querySelector('#appearance-close').addEventListener('click', () => dialog.close());
  refresh.addEventListener('click', load);
  document.querySelector('#appearance-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    try {
      accept(await invoke('set_appearance', {theme: select.value}));
      status.textContent = 'Theme saved and applied to local terminals.';
    } catch (error) {
      select.value = selected;
      status.textContent = String(error?.message ?? error);
    } finally { setPending(false); }
  });
  document.querySelector('#terminal-preferences-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    const preferences = {
      font_family: fontFamily.value.trim(), font_size: Number(fontSize.value),
      local_shell: shell.value.trim() || null, scrollback_rows: Number(scrollback.value),
    };
    setPending(true);
    try {
      accept(await invoke('set_terminal_preferences', {preferences}));
      if (!status.textContent) status.textContent = 'Saved. Shell and scrollback changes apply to new local terminals.';
    } catch (error) { status.textContent = String(error?.message ?? error); }
    finally { setPending(false); }
  });
  return load();
}
