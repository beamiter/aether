import {applyTheme,renderThemePreview} from './theme.js';
import {installThemeEditor} from './theme-editor.js';
import {bindEditorInput} from './filter-input.js';

// File errors may contain private paths. Only fixed diagnostics from the
// settings backend or the theme renderer are safe to show verbatim.
const themeDiagnostics=new Set([
  'Selected theme is unavailable. Refresh the theme list.',
  'Theme name is too long.',
  'Theme contains invalid interface colors.',
  'Cannot locate the user configuration directory.',
  'Missing configuration directory.',
  'Cannot parse saved appearance settings.',
  'Settings are being saved. Try again.',
  'Settings changed, but disk synchronization could not be confirmed.',
  'Appearance worker is unavailable.',
  'Local sessions unavailable.',
]);

function preferencesMatch(saved,expected){
  return !!saved && Object.keys(expected).every(key=>key==='organism'&&expected.organism
    ? Object.keys(expected.organism).every(name=>saved.organism?.[name]===expected.organism[name])
    : saved[key]===expected[key]);
}

export function installAppearance(document, invoke, applyTerminalFont=()=>{}, report=()=>{}, configureCompanion=()=>{}, setWallpaperPalette=()=>{}) {
  const dialog = document.querySelector('#appearance');
  const select = document.querySelector('#appearance-theme');
  const apply = document.querySelector('#appearance-apply');
  const refresh = document.querySelector('#appearance-refresh');
  const customize = document.querySelector('#appearance-customize');
  const status = document.querySelector('#appearance-status');
  const themeError = document.querySelector('#appearance-theme-error');
  const contrast = document.querySelector('#appearance-contrast');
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
  const editHint='Finish composing or edit the field before saving settings.';
  const inputs = new Map([fontFamily,fontSize,shell,scrollback].map(field=>
    [field,bindEditorInput(field,saveControls,saveControls,()=>{status.textContent=editHint;})]));
  const composing=()=>[...inputs.values()].some(input=>input.composing);
  const switches = new Set([vimWorkbench,sharedEva,companion('enabled'),companion('expanded'),companion('care')]);
  const fields = [...inputs.keys(),companion('motion'),...switches];
  const property = field=>switches.has(field)?'checked':'value';
  const snapshot = ()=>new Map(fields.map(field=>[field,field[property(field)]]));
  let confirmed = snapshot(), session = 0;

  function saveControls(){
    savePreferences.disabled=pending||composing();
    if(!savePreferences.disabled&&status.textContent===editHint)status.textContent='';
  }

  // A pointer press can end preedit before the Save button receives click.
  savePreferences.addEventListener('pointerdown',event=>{if(composing())event.preventDefault();});
  dialog.addEventListener('cancel',event=>{
    if([...inputs.values()].some(input=>input.active))event.preventDefault();
  });
  const heldEnter=new Set();
  dialog.addEventListener('keydown',event=>{
    if(event.code!=='Enter'&&event.code!=='NumpadEnter')return;
    if(event.isComposing||event.keyCode===229||event.key==='Process')heldEnter.add(event.code);
    else if(heldEnter.has(event.code))event.preventDefault();
  });
  document.addEventListener?.('keyup',event=>heldEnter.delete(event.code),true);
  document.defaultView?.addEventListener('blur',()=>heldEnter.clear());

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
        if(!preferencesMatch(saved?.preferences,updated)){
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
  let opacityEdit=null,opacityDrag=null;
  function showPercent(){
    if(opacityValue)opacityValue.textContent=opacityPercent(Number(opacity.value)/100);
  }
  function acceptOpacity(settings,edit=null){
    const value=Number.isFinite(settings?.opacity)&&settings.opacity>=.05&&settings.opacity<=1?settings.opacity:1;
    // Writes are serialized, so even a superseded receipt is the newest
    // rollback point. Only the latest edit may move the live range control.
    lastOpacitySettings={opacity:value,opacity_status:settings?.opacity_status?{...settings.opacity_status}:undefined};
    if(opacityEdit!==edit)return false;
    opacityEdit=null;
    if(opacityDrag)return false;
    if(opacity){opacity.value=String(Math.round(value*1000)/10);opacity.disabled=settings?.opacity_status?.supported!==true;}
    if(opacityValue)opacityValue.textContent=opacityPercent(value);
    if(opacityMessage)opacityMessage.textContent=settings?.opacity_status?.message??'';
    return true;
  }
  function adjustOpacity(delta,absolute){
    if(delta===undefined&&absolute===undefined||absolute!==undefined&&(typeof absolute!=='number'||!Number.isFinite(absolute)||absolute<.05||absolute>1)){
      if(lastOpacitySettings)acceptOpacity(lastOpacitySettings);
      zoomStatus('Window opacity must be between 5% and 100%.');return Promise.resolve(false);
    }
    const edit={percent:opacity?.value};
    opacityEdit=edit;
    function finish(settings,success,message,warning){
      if(acceptOpacity(settings,edit)){
        if(warning&&opacityMessage)opacityMessage.textContent=warning.message??'';
        if(opacity&&warning?.supported===false)opacity.disabled=true;
        zoomStatus(message);
      }
      return success;
    }
    return serialize(async()=>{
      let previous=lastOpacitySettings;
      try{
        const settings=await invoke('read_appearance'),native=settings?.opacity_status;
        if(!Number.isFinite(settings?.opacity)||settings.opacity<.05||settings.opacity>1||!native){
          return finish(settings,false,native?.message||'Window opacity controls are unavailable in this native build.');
        }
        previous={opacity:settings.opacity,opacity_status:{...native}};
        const value=absolute??(delta===null?1:Math.max(.05,Math.min(1,Math.round((settings.opacity+delta)*1000)/1000)));
        if(value<1&&native.supported!==true){
          return finish(settings,false,native.message||'Window transparency is unavailable in this native build.');
        }
        if(value===settings.opacity&&native.applied===true){
          return finish(settings,true,`Window opacity is already ${opacityPercent(value)}.`);
        }
        const saved=await invoke('set_window_opacity',{opacity:value});
        if(!Number.isFinite(saved?.opacity)||Math.abs(saved.opacity-value)>1e-9||
            saved.opacity_status?.applied!==true||(value<1&&saved.opacity_status.supported!==true)){
          return finish(previous,false,saved?.opacity_status?.message||
            'Window opacity was not confirmed by the native backend.',saved?.opacity_status);
        }
        // Only opacity was saved. Reloading the whole form would discard
        // pending edits and force every pane to repaint on each slider step.
        return finish(saved,true,`Window opacity saved: ${opacityPercent(saved.opacity)}.`);
      }catch(error){
        return finish(previous,false,`Window opacity was not confirmed: ${String(error?.message??error)}`);
      }
    });
  }

  function setPending(value) {
    pending = value;
    select.disabled = apply.disabled = refresh.disabled = value;
    saveControls();
    customize.disabled = value||!editable.length||!previews.has(select.value);
  }

  function preview(error='') {
    customize.disabled = pending||!editable.length||!previews.has(select.value);
    // The contrast output is normally live. During rollback announce only
    // the failure, so the prior theme's “Applied” label doesn't contradict it.
    contrast.setAttribute('aria-live',error?'off':'polite');
    renderThemePreview(document,previews.get(select.value),select.value===selected);
    themeError.textContent=error;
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
    if(pending||customize.disabled)return;
    themeError.textContent='';
    editor.open(select.value,previews.get(select.value),editable);
  });

  function showEvaStartup(){
    const forced=evaStartup==='launcher_on'||evaStartup==='launcher_off';
    const active=evaStartup==='enabled'||evaStartup==='launcher_on';
    evaStatus.textContent=forced
      ? 'EVA_COMPANION_MODE overrides this setting. Currently '+(active?'on.':'off.')
      : active!==sharedEva.checked ? 'Restart Aether to switch.' : '';
  }
  sharedEva.addEventListener('change',showEvaStartup);

  function accept(settings,submission) {
    const themeDraft = dialog.open&&select.value!==selected ? select.value : null;
    applyTheme(document.documentElement.style,settings.theme);
    setWallpaperPalette(settings.theme?.terminal?.background);
    selected = settings.selected;
    previews = new Map(settings.themes.map((name,i)=>[name,settings.previews?.[i]]));
    editable = settings.editable_colors?.length===19 ? settings.editable_colors : [];
    customize.hidden = !editable.length;
    select.replaceChildren();
    for (const name of settings.themes) appendTheme(name);
    select.value = previews.has(themeDraft)?themeDraft:selected;
    preview();
    if (settings.preferences) {
      const preferences = settings.preferences;
      // Every native operation returns the whole settings document. Keep
      // fields edited since the last confirmation, or since this save was
      // submitted. Only the confirmed values reach the running terminal.
      const previous=submission?.session===session?submission.values:confirmed;
      companionSettings = preferences.organism;
      confirmed=new Map([
        [fontFamily,preferences.font_family],[fontSize,String(preferences.font_size)],
        [shell,preferences.local_shell??''],[scrollback,String(preferences.scrollback_rows)],
        [vimWorkbench,preferences.vim_workbench===true],[sharedEva,preferences.shared_eva===true],
        [companion('enabled'),companionSettings?.enabled===true],
        [companion('expanded'),companionSettings?.expanded!==false],
        [companion('care'),companionSettings?.care===true],
        [companion('motion'),companionSettings?.motion??'automatic'],
      ]);
      for(const [field,value] of confirmed){
        const key=property(field);
        if(dialog.open&&(field[key]!==previous.get(field)||inputs.get(field)?.composing))continue;
        if(field[key]!==value)field[key]=value;
      }
      evaStartup=settings.eva_startup;
      sharedEva.disabled=!evaStartup||evaStartup==='safe_mode';
      document.querySelector('#shared-eva-startup').hidden=sharedEva.disabled;
      showEvaStartup();
      const available = settings.organism_available === true;
      // Local preferences can be edited for the next launch. Only the
      // native startup mode decides whether to paint them in this window.
      companion('options').disabled = !available && evaStartup !== 'enabled' && evaStartup !== 'launcher_on';
      companion('scope').textContent = available ? defaultScope :
        evaStartup === 'launcher_on' ? 'The launcher forces Shared Eva on. Start Aether with EVA_COMPANION_MODE=off to use the local companion.' :
        evaStartup === 'enabled' ? 'Local settings apply when Shared Eva is off. Save and restart Aether to switch.' :
        'The local companion is unavailable in safe mode.';
      configureCompanion(available ? companionSettings : undefined);
      applyTerminalFont(preferences,settings.opacity_status?.backend,settings.opacity_status?.refresh_rate_millihz);
    }
    acceptOpacity(settings);
    status.textContent = settings.diagnostics.join(' ');
  }

  function load() {
    if (pending) return Promise.resolve(false);
    themeError.textContent='';
    return serialize(async()=>{
      try { accept(await invoke('read_appearance'));return true; }
      catch (error) { status.textContent = String(error?.message ?? error);return false; }
    });
  }

  function discardDrag(){
    if(!opacityDrag)return;
    opacityDrag=null;
    if(opacityEdit){
      opacity.value=opacityEdit.percent;
      showPercent();
    }else if(lastOpacitySettings)acceptOpacity(lastOpacitySettings);
  }
  function finishDrag(){
    // Releasing at the starting value can omit change. Allow the browser
    // to dispatch it first, without cancelling a later gesture.
    const drag=opacityDrag;
    if(drag)setTimeout(()=>{if(opacityDrag===drag)discardDrag();},0);
  }
  document.querySelector('#appearance-open').addEventListener('click', () => {
    // Reopening can precede delivery of the previous native close event.
    if (!dialog.open) {
      session++;heldEnter.clear();
      discardDrag();
      for(const input of inputs.values())input.reset();
      for(const [field,value] of confirmed)field[property(field)]=value;
      select.value=selected;
      preview();
      showEvaStartup();
      dialog.showModal();
    }
    void load();
  });
  dialog.addEventListener('close',()=>{if(!dialog.open)discardDrag();});
  document.querySelector('#appearance-close').addEventListener('click', () => dialog.close());
  function revealSection(first, last) {
    if (dialog.scrollHeight <= dialog.clientHeight) return;
    if (last.offsetTop + last.offsetHeight - first.offsetTop > dialog.clientHeight) {
      first.scrollIntoView({block: 'start'});
    } else last.scrollIntoView({block: 'nearest'});
  }
  companion('settings').addEventListener('toggle', event => {
    // Reveal the controls below the disclosure without moving keyboard focus.
    if (event.target.open && dialog.open) {
      revealSection(event.target, dialog.querySelector('.settings-links'));
    }
  });
  select.addEventListener('change',()=>preview());
  refresh.addEventListener('click', load);
  document.querySelector('#appearance-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (pending) return;
    themeError.textContent='';
    status.textContent='';
    const theme=select.value,requestSession=session,top=dialog.scrollTop;
    return serialize(async()=>{
      try {
        const saved=await invoke('set_appearance', {theme});
        if(saved?.selected!==theme)throw Error('The selected theme was not confirmed.');
        accept(saved);
        // A visible preview already reports the applied theme.
        if(document.querySelector('#appearance-preview').hidden&&session===requestSession){
          status.textContent='Theme saved and applied to local terminals.';
        }
      } catch (error) {
        if(session!==requestSession)return;
        const reveal=dialog.open&&dialog.scrollTop===top&&
          [apply,select,document.body].includes(document.activeElement);
        const message=error?.message??error;
        select.value=selected;
        preview(themeDiagnostics.has(message)?message:'Theme change not confirmed. Refresh themes and try again.');
        if(reveal&&dialog.scrollHeight>dialog.clientHeight)themeError.scrollIntoView({block:'nearest'});
      }
    });
  });
  document.querySelector('#terminal-preferences-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (savePreferences.disabled||event.isComposing) return;
    const submission={session,values:snapshot()};
    const scrollTop=dialog.scrollTop;
    // Disabling the submit button can return focus to the body.
    const stillAtSave=()=>dialog.open && session===submission.session && dialog.scrollTop===scrollTop &&
      event.submitter===savePreferences && (document.activeElement===savePreferences || document.activeElement===document.body);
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
      let reveal;
      try {
        const saved=await invoke('set_terminal_preferences', {preferences});
        // WebKit can shift scrollTop when the saved values change layout.
        reveal=stillAtSave();
        if(!preferencesMatch(saved?.preferences,preferences))throw Error('Terminal preferences were not confirmed.');
        accept(saved,submission);
        if(dialog.open&&composing())status.textContent=editHint;
        else if(dialog.open&&fields.some(field=>field[property(field)]!==confirmed.get(field))){
          status.textContent='Saved. Newer edits are still unsaved.';
        }else if (!status.textContent) status.textContent = evaStatus.textContent ?
          'Saved. '+evaStatus.textContent : 'Saved. Shell, scrollback and Vim changes apply to new local terminals.';
      } catch (error) {
        reveal ??= stillAtSave();
        status.textContent = String(error?.message ?? error);
      }
      if (reveal) revealSection(savePreferences, status);
    });
  });
  // An input event precedes change for keyboard steps and may precede it
  // by an entire drag. Show the live percentage without issuing writes.
  opacity?.addEventListener('input',()=>{
    opacityDrag=Symbol('opacity drag');
    showPercent();
  });
  for(const event of ['pointerup','pointercancel','blur'])opacity?.addEventListener(event,finishDrag);
  opacity?.addEventListener('change',()=>{
    // Chromium can send change after Escape has dismissed the dialog.
    if(!dialog.open){discardDrag();return;}
    opacityDrag=null;
    return adjustOpacity(undefined,Number(opacity.value)/100);
  });
  function toggleCare(){
    return serialize(async()=>{
      const current=await invoke('read_appearance');
      if(!current?.organism_available||!current.preferences?.organism?.enabled)throw Error('Local companion unavailable.');
      const old=current.preferences.organism;
      const preferences={...current.preferences,organism:{...old,care:!old.care}};
      const saved=await invoke('set_terminal_preferences',{preferences});
      if(!preferencesMatch(saved?.preferences,preferences))throw Error('The reminder setting was not confirmed.');
      accept(saved);
      return !old.care;
    });
  }
  return {ready:load(),toggleCare,zoomIn:()=>zoom(1),zoomOut:()=>zoom(-1),resetZoom:()=>zoom(null),
    opacityIncrease:()=>adjustOpacity(.025),opacityDecrease:()=>adjustOpacity(-.025),resetOpacity:()=>adjustOpacity(null),
    setOpacity:value=>adjustOpacity(undefined,value)};
}
