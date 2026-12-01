const color = channels => `rgb(${channels.join(' ')})`;

export function installAppearance(document, invoke) {
  const dialog = document.querySelector('#appearance');
  const select = document.querySelector('#appearance-theme');
  const apply = document.querySelector('#appearance-apply');
  const refresh = document.querySelector('#appearance-refresh');
  const status = document.querySelector('#appearance-status');
  let selected = 'aether-default';
  let pending = false;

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
    status.textContent = settings.diagnostics.join(' ');
  }

  async function load() {
    if (pending) return;
    pending = true;
    apply.disabled = refresh.disabled = true;
    try { accept(await invoke('read_appearance')); }
    catch (error) { status.textContent = String(error?.message ?? error); }
    finally { pending = false; apply.disabled = refresh.disabled = false; }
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
    pending = true;
    apply.disabled = refresh.disabled = true;
    try {
      accept(await invoke('set_appearance', {theme: select.value}));
      status.textContent = 'Theme saved and applied to local terminals.';
    } catch (error) {
      select.value = selected;
      status.textContent = String(error?.message ?? error);
    } finally { pending = false; apply.disabled = refresh.disabled = false; }
  });
  void load();
}
