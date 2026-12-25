import {applyTheme,renderThemePreview} from './theme.js';
import {installThemeEditor} from './theme-editor.js';

export function installAppearance(document, invoke, applyTerminalFont=()=>{}, report=()=>{}, configureCompanion=()=>{}, setWallpaperPalette=()=>{}) {
  const dialog = document.querySelector('#appearance');
  const select = document.querySelector('#appearance-theme');
  const apply = document.querySelector('#appearance-apply');
  const refresh = document.querySelector('#appearance-refresh');
  const customize = document.querySelector('#appearance-customize');
  const status = document.querySelector('#appearance-status');
  const fontFamily = document.querySelector('#terminal-font-family');
  const fontSize = document.querySelector('#terminal-font-size');
  const shell = document.querySelector('#terminal-local-shell');
  const scrollback = document.querySelector('#terminal-scrollback');
  const vimWorkbench = document.querySelector('#terminal-vim-workbench');
  const sharedEva = document.querySelector('#shared-eva-enabled');
  const evaStatus = document.querySelector('#shared-eva-status');
  let evaStartup;
  const companion = id=>document.querySelector('#organism-'+id);
  const defaultScope = companion('scope').textContent;
  let companionSettings;
  const savePreferences = document.querySelector('#terminal-preferences-apply');
  const opacity = document.querySelector('#window-opacity');
  const opacityValue = document.querySelector('#window-opacity-value');
  const opacityMessage = document.querySelector('#window-opacity-status');
  let selected = 'aether-default', lastOpacitySettings = null;
  let previews = new Map();
  let editable = [];
  let pending = false;
  let queued = 0, tail = null;

  function serialize(operation) {
    queued++;setPending(true);
    // Dispatch the first read in this turn. The await in load() still defers
    // all UI updates, and subsequent operations chain behind the receipt.
    const result=tail===null?operation():tail.then(operation);
    tail=result.catch(()=>{});
    return result.finally(()=>{queued--;setPending(queued>0);});
  }

  function zoomStatus(message) {
    status.textContent=message;
    try { report(message); } catch { /* Feedback cannot change a confirmed save. */ }
  }

  function zoom(delta) {
    return serialize(async()=>{
      try {
        // Read saved native preferences, never unsaved form values. A previous
        // serialized zoom or settings save is visible before this read starts.
        const settings=await invoke('read_appearance');
        const preferences=settings?.preferences;
        if(!preferences||!Number.isInteger(preferences.font_size)||
            preferences.font_size<8||preferences.font_size>48)throw Error('Current terminal font preferences are unavailable.');
        const size=delta===null?18:Math.max(8,Math.min(48,preferences.font_size+delta));
        if(size===preferences.font_size){
          zoomStatus(`Font size is already ${size} px.`);
          return true;
        }
        const updated={...preferences,font_size:size};
        const saved=await invoke('set_terminal_preferences',{preferences:updated});
        if(!saved?.preferences||['font_family','font_size','local_shell','scrollback_rows','vim_workbench','shared_eva'].some(key=>saved.preferences[key]!==updated[key])){
          throw Error('Font size save receipt changed.');
        }
        accept(saved);
        zoomStatus(status.textContent||`Font size saved: ${saved.preferences.font_size} px.`);
        return true;
      } catch(error) {
        zoomStatus(`Font size was not confirmed: ${String(error?.message??error)}`);
        return false;
      }
    });
  }

  const opacityPercent=value=>`${Math.round(value*1000)/10}%`;
  function acceptOpacity(settings){
    const value=Number.isFinite(settings?.opacity)&&settings.opacity>=.05&&settings.opacity<=1?settings.opacity:1;
    lastOpacitySettings={opacity:value,opacity_status:settings?.opacity_status?{...settings.opacity_status}:undefined};
    if(opacity){opacity.value=String(Math.round(value*1000)/10);opacity.disabled=settings?.opacity_status?.supported!==true;}
    if(opacityValue)opacityValue.textContent=opacityPercent(value);
    if(opacityMessage)opacityMessage.textContent=settings?.opacity_status?.message??'';
  }
  function adjustOpacity(delta,absolute){
    if(delta===undefined&&absolute===undefined||absolute!==undefined&&(typeof absolute!=='number'||!Number.isFinite(absolute)||absolute<.05||absolute>1)){
      if(lastOpacitySettings)acceptOpacity(lastOpacitySettings);
      zoomStatus('Window opacity must be between 5% and 100%.');return Promise.resolve(false);
    }
    return serialize(async()=>{
      let previous=lastOpacitySettings;
      try{
        const settings=await invoke('read_appearance'),native=settings?.opacity_status;
        if(!Number.isFinite(settings?.opacity)||settings.opacity<.05||settings.opacity>1||!native){
          acceptOpacity(settings);zoomStatus(native?.message||'Window opacity controls are unavailable in this native build.');return false;
        }
        previous={opacity:settings.opacity,opacity_status:{...native}};
        const value=absolute??(delta===null?1:Math.max(.05,Math.min(1,Math.round((settings.opacity+delta)*1000)/1000)));
        if(value<1&&native.supported!==true){
          acceptOpacity(settings);zoomStatus(native.message||'Window transparency is unavailable in this native build.');return false;
        }
        if(value===settings.opacity&&native.applied===true){
          acceptOpacity(settings);zoomStatus(`Window opacity is already ${opacityPercent(value)}.`);return true;
        }
        const saved=await invoke('set_window_opacity',{opacity:value});
        if(!Number.isFinite(saved?.opacity)||Math.abs(saved.opacity-value)>1e-9||
            saved.opacity_status?.applied!==true||(value<1&&saved.opacity_status.supported!==true)){
          acceptOpacity(previous);
          if(opacityMessage)opacityMessage.textContent=saved?.opacity_status?.message??'';
          if(opacity&&saved?.opacity_status?.supported===false)opacity.disabled=true;
          zoomStatus(saved?.opacity_status?.message||'Window opacity was not confirmed by the native backend.');return false;
        }
        // Only opacity was saved. Reloading the whole form would discard
        // pending edits and force every pane to repaint on each slider step.
        acceptOpacity(saved);zoomStatus(`Window opacity saved: ${opacityPercent(saved.opacity)}.`);return true;
      }catch(error){if(previous)acceptOpacity(previous);zoomStatus(`Window opacity was not confirmed: ${String(error?.message??error)}`);return false;}
    });
  }

  function setPending(value) {
    pending = value;
    select.disabled = apply.disabled = refresh.disabled = savePreferences.disabled = value;
    customize.disabled = value||!editable.length||!previews.has(select.value);
  }

  function preview() {
    customize.disabled = pending||!editable.length||!previews.has(select.value);
    renderThemePreview(document,previews.get(select.value),select.value===selected);
  }

  function appendTheme(name){
    const option=document.createElement('option');
    option.value=name;
    option.textContent=name==='aether-default'?'Aether Default':name;
    select.append(option);
  }

  const editor=installThemeEditor(document,{
    save:draft=>serialize(()=>invoke('create_terminal_theme',{draft})),
    created:({name,preview:palette})=>{
      if(!previews.has(name))appendTheme(name);
      previews.set(name,palette);
      select.value=name;preview();
      status.textContent='Theme copy saved. Choose Apply theme to use it.';
    },
  });
  customize.addEventListener('click',()=>{
    if(!pending&&!customize.disabled)editor.open(select.value,previews.get(select.value),editable);
  });

  function showEvaStartup(){
    const forced=evaStartup==='launcher_on'||evaStartup==='launcher_off';
    const active=evaStartup==='enabled'||evaStartup==='launcher_on';
    evaStatus.textContent=forced
      ? 'EVA_COMPANION_MODE overrides this setting. Currently '+(active?'on.':'off.')
      : active!==sharedEva.checked ? 'Restart Aether to switch.' : '';
  }
  sharedEva.addEventListener('change',showEvaStartup);

  function accept(settings) {
    applyTheme(document.documentElement.style,settings.theme);
    setWallpaperPalette(settings.theme?.terminal?.background);
    selected = settings.selected;
    previews = new Map(settings.themes.map((name,i)=>[name,settings.previews?.[i]]));
    editable = settings.editable_colors?.length===19 ? settings.editable_colors : [];
    customize.hidden = !editable.length;
    select.replaceChildren();
    for (const name of settings.themes) appendTheme(name);
    select.value = selected;
    preview();
    if (settings.preferences) {
      const preferences = settings.preferences;
      fontFamily.value = preferences.font_family;
      fontSize.value = String(preferences.font_size);
      shell.value = preferences.local_shell ?? '';
      scrollback.value = String(preferences.scrollback_rows);
      vimWorkbench.checked = preferences.vim_workbench === true;
      evaStartup=settings.eva_startup;
      sharedEva.checked=preferences.shared_eva===true;
      sharedEva.disabled=!evaStartup||evaStartup==='safe_mode';
      document.querySelector('#shared-eva-startup').hidden=sharedEva.disabled;
      showEvaStartup();
      companionSettings = preferences.organism;
      const available = settings.organism_available === true;
      // Local preferences can be edited for the next launch. Only the
      // native startup mode decides whether to paint them in this window.
      companion('options').disabled = !available && evaStartup !== 'enabled' && evaStartup !== 'launcher_on';
      companion('scope').textContent = available ? defaultScope :
        evaStartup === 'launcher_on' ? 'The launcher forces Shared Eva on. Start Aether with EVA_COMPANION_MODE=off to use the local companion.' :
        evaStartup === 'enabled' ? 'Local settings apply when Shared Eva is off. Save and restart Aether to switch.' :
        'The local companion is unavailable in safe mode.';
      companion('enabled').checked = companionSettings?.enabled === true;
      companion('expanded').checked = companionSettings?.expanded !== false;
      companion('care').checked = companionSettings?.care === true;
      companion('motion').value = companionSettings?.motion ?? 'automatic';
      configureCompanion(available ? companionSettings : undefined);
      applyTerminalFont(preferences,settings.opacity_status?.backend,settings.opacity_status?.refresh_rate_millihz);
    }
    acceptOpacity(settings);
    status.textContent = settings.diagnostics.join(' ');
  }

  function load() {
    if (pending) return Promise.resolve(false);
    return serialize(async()=>{
      try { accept(await invoke('read_appearance'));return true; }
      catch (error) { status.textContent = String(error?.message ?? error);return false; }
    });
  }

  document.querySelector('#appearance-open').addEventListener('click', () => {
    if (!dialog.open) dialog.showModal();
    void load();
  });
  document.querySelector('#appearance-close').addEventListener('click', () => dialog.close());
  companion('settings').addEventListener('toggle', event => {
    // Reveal the controls below the disclosure without moving keyboard focus.
    if (event.target.open && dialog.open) {
      dialog.querySelector('.settings-links').scrollIntoView({block: 'nearest'});
    }
  });
  select.addEventListener('change',preview);
  refresh.addEventListener('click', load);
  document.querySelector('#appearance-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    const theme=select.value;
    return serialize(async()=>{
      try {
        accept(await invoke('set_appearance', {theme}));
        status.textContent = 'Theme saved and applied to local terminals.';
      } catch (error) {
        select.value = selected;
        preview();
        status.textContent = String(error?.message ?? error);
      }
    });
  });
  document.querySelector('#terminal-preferences-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    const preferences = {
      font_family: fontFamily.value.trim(), font_size: Number(fontSize.value),
      local_shell: shell.value.trim() || null, scrollback_rows: Number(scrollback.value),
      vim_workbench: vimWorkbench.checked,
    };
    if(!sharedEva.disabled)preferences.shared_eva=sharedEva.checked;
    if (!companion('options').disabled) {
      preferences.organism = {
        enabled:companion('enabled').checked, expanded:companion('expanded').checked,
        motion:companion('motion').value, care:companion('care').checked,
      };
    } else if (companionSettings) preferences.organism=companionSettings;
    return serialize(async()=>{
      try {
        accept(await invoke('set_terminal_preferences', {preferences}));
        if (!status.textContent) status.textContent = evaStatus.textContent ?
          'Saved. '+evaStatus.textContent : 'Saved. Shell, scrollback and Vim changes apply to new local terminals.';
      } catch (error) { status.textContent = String(error?.message ?? error); }
    });
  });
  opacity?.addEventListener('change',()=>adjustOpacity(undefined,Number(opacity.value)/100));
  function toggleCare(){
    return serialize(async()=>{
      const current=await invoke('read_appearance');
      if(!current?.organism_available||!current.preferences?.organism?.enabled)throw Error('Local companion unavailable.');
      const old=current.preferences.organism;
      const preferences={...current.preferences,organism:{...old,care:!old.care}};
      const saved=await invoke('set_terminal_preferences',{preferences});
      if(saved?.preferences?.organism?.care!==!old.care)throw Error('The reminder setting was not confirmed.');
      accept(saved);
      return !old.care;
    });
  }
  return {ready:load(),toggleCare,zoomIn:()=>zoom(1),zoomOut:()=>zoom(-1),resetZoom:()=>zoom(null),
    opacityIncrease:()=>adjustOpacity(.025),opacityDecrease:()=>adjustOpacity(-.025),resetOpacity:()=>adjustOpacity(null),
    setOpacity:value=>adjustOpacity(undefined,value)};
}
