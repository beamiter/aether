import test from 'node:test';
import assert from 'node:assert/strict';
import {installAppearance} from '../web/appearance.js';

function setup(invoke,applyFont,report) {
  const elements = new Map();
  const styles = new Map();
  function addEventListener(name, action) {
    const previous=this.handlers[name];
    this.handlers[name]=previous?(...args)=>{previous(...args);return action(...args);}:action;
  }
  const document = {
    handlers: {}, addEventListener,
    documentElement: {style: {setProperty: (key, value) => styles.set(key, value), removeProperty: key => styles.delete(key)}},
    createElement: () => ({style:{}}),
    querySelector(selector) {
      if (!elements.has(selector)) elements.set(selector, {
        handlers: {}, children: [], style:{setProperty(){}},
        addEventListener,
        setAttribute(name,value) { this[name]=value; },
        append(child) { this.children.push(child); },
        replaceChildren() { this.children = []; },
        showModal() { this.open = true; }, close() { this.open = false; },
      });
      return elements.get(selector);
    },
  };
  const appearance=installAppearance(document, invoke, applyFont, report);
  return {document, styles, appearance, control: id => document.querySelector(`#appearance-${id}`)};
}
const defaultSettings = {selected: 'aether-default', themes: ['aether-default', 'dracula'], theme: null, diagnostics: []};
const theme = {ui: {window_bg: [1,2,3], text: [4,5,6], panel_bg: [7,8,9], border: [10,11,12], text_disabled: [13,14,15]}};
const tick = () => new Promise(resolve => setImmediate(resolve));

test('expanding companion preferences reveals the settings actions only in an open dialog', () => {
  const {document} = setup(async () => defaultSettings);
  const dialog = document.querySelector('#appearance');
  const details = document.querySelector('#organism-settings');
  const scrolls = [];
  dialog.querySelector = selector => document.querySelector(selector);
  document.querySelector('.settings-links').scrollIntoView = options => scrolls.push(options);
  details.open = true;
  details.handlers.toggle({target: details});
  assert.deepEqual(scrolls, []);
  dialog.showModal();
  details.handlers.toggle({target: details});
  details.open = false;
  details.handlers.toggle({target: details});
  assert.deepEqual(scrolls, [{block: 'nearest'}]);
});

test('appearance restores native selection, applies only successful changes and removes overrides for Aether Default', async () => {
  const calls = [];
  let fail = false;
  const h = setup(async (command, args) => {
    calls.push([command, args]);
    if (fail) throw Error('save failed');
    return command === 'read_appearance' ? defaultSettings : {...defaultSettings, selected: args.theme, theme: args.theme === 'dracula' ? theme : null};
  });
  await tick();
  assert.equal(h.control('theme').value, 'aether-default');
  assert.equal(h.styles.size, 0);
  assert.equal(h.control('theme').children[0].textContent, 'Aether Default');
  h.control('theme').value = 'dracula';
  await h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.styles.get('background-color'), 'rgb(1 2 3)');
  fail = true;
  h.control('theme').value = 'aether-default';
  await h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.control('theme').value, 'dracula');
  assert.match(h.control('theme-error').textContent, /not confirmed/);
  assert.equal(h.styles.get('background-color'), 'rgb(1 2 3)');
  fail = false;
  h.control('theme').value = 'aether-default';
  await h.control('form').handlers.submit({preventDefault() {}});
  assert.equal(h.styles.size, 0);
  assert.equal(h.control('apply').disabled, false);
  assert.equal(calls[1][0], 'set_appearance');
});

test('terminal preferences apply only after native persistence and an invalid edit stays available',async()=>{
  const saved={font_family:'monospace',font_size:18,local_shell:null,scrollback_rows:1024};
  const applied=[],calls=[];
  const h=setup(async(command,args)=>{
    if(command==='read_appearance')return {...defaultSettings,preferences:saved};
    calls.push([command,args]);
    if(args.preferences.local_shell==='sh')throw Error('Use an absolute path');
    return {...defaultSettings,preferences:args.preferences};
  },value=>applied.push(value));
  const el=id=>h.document.querySelector(`#terminal-${id}`);
  await tick();
  assert.equal(el('font-size').value,'18');
  el('font-family').value='DejaVu Sans Mono';
  el('font-size').value='25';
  el('local-shell').value='sh';
  el('scrollback').value='0';
  const submit=()=>el('preferences-form').handlers.submit({preventDefault(){}});
  await submit();
  assert.deepEqual(applied,[saved]);
  assert.equal(el('local-shell').value,'sh');
  assert.match(h.control('status').textContent,/absolute path/);
  el('local-shell').value='/bin/sh';
  await submit();
  assert.equal(calls[1][0],'set_terminal_preferences');
  assert.deepEqual(applied.at(-1),{font_family:'DejaVu Sans Mono',font_size:25,local_shell:'/bin/sh',scrollback_rows:0,vim_workbench:false});
});

const preferences=()=>({font_family:'DejaVu Sans Mono',font_size:18,local_shell:'/bin/bash',scrollback_rows:4096});

test('saving either companion preference keeps the current window in its startup mode',async()=>{
  let stored={...preferences(),shared_eva:true,organism:{enabled:true,expanded:true,motion:'automatic',care:false}};
  let startup='enabled';
  const h=setup(async(command,args)=>{
    if(command==='set_terminal_preferences')stored=args.preferences;
    return {...defaultSettings,preferences:stored,eva_startup:startup,organism_available:['disabled','launcher_off'].includes(startup)};
  });
  const el=id=>h.document.querySelector('#'+id);
  const save=()=>el('terminal-preferences-form').handlers.submit({preventDefault(){}});
  await h.appearance.ready;
  assert.equal(el('shared-eva-enabled').checked,true);
  assert.equal(el('organism-enabled').checked,true);
  assert.equal(el('organism-options').disabled,false);
  assert.match(el('organism-scope').textContent,/Shared Eva is off/);
  el('shared-eva-enabled').checked=false;
  el('organism-motion').value='static';
  await save();
  assert.equal(stored.shared_eva,false);
  assert.equal(stored.organism.motion,'static');
  assert.match(el('appearance-status').textContent,/Saved.*Restart/);
  startup='disabled';
  await h.appearance.zoomOut();
  assert.equal(el('shared-eva-enabled').checked,false);
  el('shared-eva-enabled').checked=true;
  el('shared-eva-enabled').handlers.change();
  assert.match(el('shared-eva-status').textContent,/Restart/);
  await save();
  assert.equal(stored.shared_eva,true);
  assert.equal(el('organism-options').disabled,false);
  assert.match(el('appearance-status').textContent,/Saved.*Restart/);
  startup='launcher_off';
  await h.appearance.zoomIn();
  assert.equal(stored.shared_eva,true);
  assert.match(el('shared-eva-status').textContent,/overrides.*off/);
  startup='launcher_on';
  await h.appearance.zoomIn();
  assert.equal(el('organism-options').disabled,false);
  assert.match(el('organism-scope').textContent,/EVA_COMPANION_MODE=off/);
  startup='safe_mode';
  await h.appearance.zoomIn();
  assert.equal(el('shared-eva-startup').hidden,true);
  assert.equal(el('organism-options').disabled,true);
  assert.match(el('organism-scope').textContent,/safe mode/);
});

test('local companion preferences round-trip and toggling care keeps saved font, shell and motion', async()=>{
  let stored=preferences(),available=true;
  const h=setup(async(command,args)=>{
    if(command==='set_terminal_preferences')stored=args.preferences;
    return {...defaultSettings,preferences:stored,organism_available:available};
  });
  const el=id=>h.document.querySelector('#organism-'+id);
  const save=()=>h.document.querySelector('#terminal-preferences-form').handlers.submit({preventDefault(){}});
  await h.appearance.ready;
  assert.equal(el('enabled').checked,false);
  assert.equal(el('motion').value,'automatic');
  el('motion').value='static';el('enabled').checked=true;
  await save();
  assert.deepEqual(stored.organism,{enabled:true,expanded:true,motion:'static',care:false});
  h.document.querySelector('#terminal-font-size').value='26';
  assert.equal(await h.appearance.toggleCare(),true);
  assert.equal(stored.font_size,18);
  assert.equal(stored.local_shell,'/bin/bash');
  await h.appearance.zoomIn();
  assert.equal(stored.font_size,19);
  assert.deepEqual(stored.organism,{enabled:true,expanded:true,motion:'static',care:true});
  available=false;
  await assert.rejects(h.appearance.toggleCare(),/unavailable/);
  assert.equal(stored.organism.care,true);
});
const deferred=()=>{let resolve;const promise=new Promise(done=>resolve=done);return {promise,resolve};};

test('zoom reads saved preferences rather than unsaved form edits and changes only font size',async()=>{
 let stored=preferences();const writes=[],applied=[];
 const h=setup(async(command,args)=>{
  if(command==='set_terminal_preferences'){writes.push(args.preferences);stored={...args.preferences};}
  return {...defaultSettings,selected:'dracula',theme,preferences:{...stored}};
 },value=>applied.push(value));
 assert.equal(await h.appearance.ready,true);
 h.document.querySelector('#terminal-local-shell').value='/bin/false';
 h.document.querySelector('#terminal-font-family').value='unsaved font';
 h.control('theme').value='aether-default';
 assert.equal(await h.appearance.zoomIn(),true);
 assert.deepEqual(writes,[{...preferences(),font_size:19}]);
 assert.equal(applied.at(-1).font_size,19);
 assert.equal(h.control('theme').value,'dracula');
 assert.match(h.control('status').textContent,/19 px/);
});

test('rapid zoom and reset intents serialize native operations and preserve their order',async()=>{
 let stored=preferences(),active=0,maxActive=0;const writes=[],gate=deferred();let hold=true;
 const h=setup(async(command,args)=>{
  active++;maxActive=Math.max(maxActive,active);
  try{
   if(command==='set_terminal_preferences'){
    if(hold){hold=false;await gate.promise;}
    stored={...args.preferences};writes.push(stored.font_size);
   }
   return {...defaultSettings,preferences:{...stored}};
  }finally{active--;}
 });
 await h.appearance.ready;
 const operations=[h.appearance.zoomIn(),h.appearance.zoomIn(),h.appearance.resetZoom(),h.appearance.zoomOut()];
 await tick();assert.equal(maxActive,1);assert.deepEqual(writes,[]);
 assert.equal(h.control('apply').disabled,true);
 gate.resolve();assert.deepEqual(await Promise.all(operations),[true,true,true,true]);
 assert.deepEqual(writes,[19,20,18,17]);assert.equal(maxActive,1);
 assert.equal(h.control('apply').disabled,false);
});

test('startup sends one immediate read and applies even a synchronous receipt after installation',async()=>{
 const steps=[];
 const h=setup(command=>{
  steps.push(command);
  return {...defaultSettings,preferences:preferences()};
 },()=>steps.push('font'));
 assert.deepEqual(steps,['read_appearance']);
 assert.equal(h.control('apply').disabled,true);
 steps.push('installed');
 assert.equal(await h.appearance.ready,true);
 assert.deepEqual(steps,['read_appearance','installed','font']);
 assert.equal(h.control('apply').disabled,false);
});

test('zoom queues behind initial appearance load and a previously accepted preferences form save',async()=>{
 let stored=preferences();const gate=deferred(),writes=[];let first=true;
 const h=setup(async(command,args)=>{
  if(first){first=false;await gate.promise;}
  if(command==='set_terminal_preferences'){stored={...args.preferences};writes.push({...stored});}
  return {...defaultSettings,preferences:{...stored}};
 });
 const early=h.appearance.zoomOut();gate.resolve();await h.appearance.ready;assert.equal(await early,true);
 const el=id=>h.document.querySelector(`#terminal-${id}`);
 el('font-family').value='monospace';el('font-size').value='24';el('local-shell').value='/bin/sh';el('scrollback').value='0';
 const save=el('preferences-form').handlers.submit({preventDefault(){}});
 const zoom=h.appearance.zoomIn();await save;assert.equal(await zoom,true);
 assert.deepEqual(writes.map(value=>value.font_size),[17,24,25]);
 assert.deepEqual(writes.at(-1),{font_family:'monospace',font_size:25,local_shell:'/bin/sh',scrollback_rows:0,vim_workbench:false});
});

test('zoom clamps at native bounds, skips writes at a bound and resets to18',async()=>{
 let stored={...preferences(),font_size:48};const writes=[];
 const h=setup(async(command,args)=>{
  if(command==='set_terminal_preferences'){stored={...args.preferences};writes.push(stored.font_size);}
  return {...defaultSettings,preferences:{...stored}};
 });
 await h.appearance.ready;assert.equal(await h.appearance.zoomIn(),true);assert.deepEqual(writes,[]);
 stored.font_size=8;assert.equal(await h.appearance.zoomOut(),true);assert.deepEqual(writes,[]);
 assert.equal(await h.appearance.resetZoom(),true);assert.deepEqual(writes,[18]);
});

test('failed or mismatched font saves never apply an optimistic size or poison later intents',async()=>{
 let stored=preferences(),failure='reject';const applied=[];
 const h=setup(async(command,args)=>{
  if(command==='set_terminal_preferences'){
   if(failure==='reject')throw Error('disk unavailable');
   if(failure==='mismatch')return {...defaultSettings,preferences:{...stored,font_size:35}};
   stored={...args.preferences};
  }
  return {...defaultSettings,preferences:{...stored}};
 },value=>applied.push({...value}));
 await h.appearance.ready;
 assert.equal(await h.appearance.zoomIn(),false);assert.match(h.control('status').textContent,/disk unavailable/);
 failure='mismatch';assert.equal(await h.appearance.zoomIn(),false);assert.match(h.control('status').textContent,/receipt changed/);
 assert.deepEqual(applied,[preferences()]);
 failure=null;assert.equal(await h.appearance.zoomOut(),true);assert.equal(applied.at(-1).font_size,17);
});

const opaqueSettings=(opacity=.8)=>({...defaultSettings,selected:'dracula',theme,preferences:preferences(),opacity,
 opacity_status:{backend:'x11',supported:true,applied:true,message:'Native X11 opacity applied.'}});

async function delayedOpacity(){
 let saved=.8,offline=false;
 const writes=[],gates=[];
 const h=setup(async(command,args)=>{
  if(command==='read_appearance'){
   if(offline)throw Error('native settings unavailable');
   return opaqueSettings(saved);
  }
  assert.equal(command,'set_window_opacity');
  const gate=deferred();gates.push(gate);writes.push(args.opacity);
  const result=await gate.promise;
  if(result==='reject')throw Error('persist failed');
  if(result==='unsupported')return {...opaqueSettings(saved),
    opacity_status:{supported:false,applied:false,message:'Compositor unavailable.'}};
  saved=args.opacity;
  return opaqueSettings(saved);
 });
 await h.appearance.ready;
 const slider=h.document.querySelector('#window-opacity'),label=h.document.querySelector('#window-opacity-value');
 h.document.querySelector('#appearance').showModal();
 function drag(percent){
  slider.value=String(percent);
  slider.handlers.input?.({target:slider});
 }
 function check(percent){
  assert.equal(slider.value,String(percent));
  assert.equal(label.textContent,percent+'%');
  assert.equal(slider.disabled,false);
 }
 function release(){
  slider.handlers.pointerup?.({target:slider});
  return new Promise(resolve=>setTimeout(resolve,0));
 }
 return {writes,drag,check,release,change:()=>slider.handlers.change(),finish:result=>gates.shift().resolve(result),
  refresh(value){saved=value;return h.control('refresh').handlers.click();},disconnect(){offline=true;}};
}

test('older opacity saves and errors leave newer slider changes visible until the final receipt',async()=>{
 const h=await delayedOpacity();
 h.drag(12.5);const first=h.change();await tick();
 h.drag(15);const second=h.change();await tick();
 assert.deepEqual(h.writes,[.125]);
 h.finish();assert.equal(await first,true);await tick();
 h.check(15);assert.deepEqual(h.writes,[.125,.15]);
 h.drag(17.5);const third=h.change();
 h.finish('reject');assert.equal(await second,false);await tick();
 h.check(17.5);assert.deepEqual(h.writes,[.125,.15,.175]);
 h.finish();assert.equal(await third,true);h.check(17.5);
});

test('a pending opacity save cannot rewind a live drag and a failed release restores its confirmed predecessor',async()=>{
 const h=await delayedOpacity();
 h.drag(12.5);const first=h.change();await tick();
 h.drag(15);
 h.finish();assert.equal(await first,true);await tick();
 h.check(15);assert.deepEqual(h.writes,[.125]);
 const released=h.change();await tick();
 assert.deepEqual(h.writes,[.125,.15]);
 h.finish('reject');assert.equal(await released,false);
 h.check(12.5);assert.deepEqual(h.writes,[.125,.15]);
});

test('an obsolete unsupported receipt cannot disable a newer supported opacity change',async()=>{
 const h=await delayedOpacity();
 h.drag(12.5);const first=h.change();await tick();
 h.drag(15);const second=h.change();
 h.finish('unsupported');assert.equal(await first,false);await tick();
 h.check(15);assert.deepEqual(h.writes,[.125,.15]);
 h.finish();assert.equal(await second,true);h.check(15);
});

test('a save hidden by a newer drag still updates the rollback value when the next native read fails',async()=>{
 const h=await delayedOpacity();
 h.drag(12.5);const first=h.change();await tick();
 h.drag(15);
 h.finish();assert.equal(await first,true);h.check(15);
 h.disconnect();
 assert.equal(await h.change(),false);
 h.check(12.5);assert.deepEqual(h.writes,[.125]);
});

test('returning the slider to its starting value without change allows a later native refresh',async()=>{
 const h=await delayedOpacity();
 h.drag(65);h.drag(80);
 await h.release();
 h.check(80);
 await h.refresh(.6);
 h.check(60);assert.deepEqual(h.writes,[]);
});

test('pointerup without change preserves an earlier pending save until its success or rollback',async()=>{
 for(const outcome of ['success','reject']){
  const h=await delayedOpacity();
  h.drag(12.5);const pending=h.change();await tick();
  h.drag(15);h.drag(12.5);
  await h.release();
  h.check(12.5);assert.deepEqual(h.writes,[.125]);
  h.finish(outcome);
  assert.equal(await pending,outcome==='success');
  h.check(outcome==='success'?12.5:80);assert.deepEqual(h.writes,[.125]);
 }
});

test('closing and immediately reopening discards an unfinished drag without saving or resetting a new one',async()=>{
 const writes=[];
 const h=setup(async command=>{
  if(command!=='read_appearance')writes.push(command);
  return opaqueSettings();
 });
 await h.appearance.ready;
 const dialog=h.document.querySelector('#appearance');
 const slider=h.document.querySelector('#window-opacity');
 const label=h.document.querySelector('#window-opacity-value');
 dialog.showModal();
 slider.value='12.5';slider.handlers.input();
 dialog.close();
 // Chromium may dispatch change after Escape has already closed the dialog.
 const late=slider.handlers.change();
 h.control('open').handlers.click();
 await late;await tick();
 assert.equal(slider.value,'80');
 assert.equal(label.textContent,'80%');
 slider.value='45';slider.handlers.input();
 dialog.handlers.close();
 assert.equal(label.textContent,'45%');
 dialog.close();dialog.handlers.close();
 assert.equal(slider.value,'80');
 assert.deepEqual(writes,[]);
});

test('opacity steps preserve unsaved preferences and do not rebuild the theme list or reapply pane fonts',async()=>{
 let stored=opaqueSettings();const writes=[],fonts=[];
 const h=setup(async(command,args)=>{
  if(command==='set_window_opacity'){writes.push(args);stored={...stored,opacity:args.opacity};}
  assert(command==='read_appearance'||command==='set_window_opacity');return structuredClone(stored);
 },font=>fonts.push(font));
 await h.appearance.ready;assert.equal(h.document.querySelector('#window-opacity').value,'80');
 const themes=h.control('theme').children;
 h.document.querySelector('#terminal-local-shell').value='/bin/false';h.document.querySelector('#terminal-font-size').value='40';h.control('theme').value='aether-default';
 assert.equal(await h.appearance.opacityDecrease(),true);assert.equal(await h.appearance.opacityIncrease(),true);assert.equal(await h.appearance.resetOpacity(),true);
 assert.deepEqual(writes,[{opacity:.775},{opacity:.8},{opacity:1}]);assert.deepEqual(stored.preferences,preferences());assert.equal(stored.selected,'dracula');
 assert.equal(h.document.querySelector('#terminal-local-shell').value,'/bin/false');
 assert.equal(h.document.querySelector('#terminal-font-size').value,'40');
 assert.equal(h.control('theme').value,'aether-default');
 assert.equal(h.control('theme').children,themes);
 assert.deepEqual(fonts,[preferences()]);
 assert.equal(h.document.querySelector('#window-opacity-value').textContent,'100%');assert.equal(h.styles.has('opacity'),false);
});
test('opacity and font zoom share one serialized native queue and retain independent values',async()=>{
 let stored=opaqueSettings(),active=0,maxActive=0,first=true;const gate=deferred(),writes=[];
 const h=setup(async(command,args)=>{
  active++;maxActive=Math.max(maxActive,active);
  try{
   if(command==='set_window_opacity'){
    if(first){first=false;await gate.promise;}
    stored={...stored,opacity:args.opacity};writes.push(['opacity',stored.opacity]);
   }else if(command==='set_terminal_preferences'){stored={...stored,preferences:{...args.preferences}};writes.push(['font',stored.preferences.font_size]);}
   return structuredClone(stored);
  }finally{active--;}
 });
 await h.appearance.ready;const pending=[h.appearance.opacityDecrease(),h.appearance.zoomIn(),h.appearance.opacityIncrease()];
 await tick();assert.equal(maxActive,1);gate.resolve();assert.deepEqual(await Promise.all(pending),[true,true,true]);
 assert.deepEqual(writes,[['opacity',.775],['font',19],['opacity',.8]]);assert.equal(maxActive,1);assert.equal(stored.preferences.local_shell,'/bin/bash');
});
test('unsupported native opacity is reported without simulation or writes and malformed receipts do not move controls',async()=>{
 const native=opaqueSettings();native.opacity_status={backend:'wayland',supported:false,applied:false,message:'This Wayland session does not support opacity.'};
 const writes=[],reports=[];
 const h=setup(async(command,args)=>{if(command!=='read_appearance')writes.push([command,args]);return structuredClone(native);},undefined,message=>reports.push(message));
 await h.appearance.ready;assert.equal(h.document.querySelector('#window-opacity').disabled,true);
 assert.equal(await h.appearance.opacityDecrease(),false);assert.deepEqual(writes,[]);assert.match(reports.at(-1),/Wayland/);
 assert.equal(h.styles.has('opacity'),false);
 let mode='missing';const active=setup(async(command,args)=>{
  if(command==='read_appearance')return opaqueSettings();
  if(mode==='missing')return {...opaqueSettings(args.opacity),opacity_status:undefined};
  if(mode==='refused')return {...opaqueSettings(args.opacity),opacity_status:{supported:true,applied:false,message:'Native surface refused the opacity change.'}};
  return opaqueSettings(args.opacity);
 });
 await active.appearance.ready;assert.equal(await active.appearance.setOpacity(.5),false);assert.equal(active.document.querySelector('#window-opacity').value,'80');
 mode='refused';assert.equal(await active.appearance.setOpacity(.5),false);assert.equal(active.document.querySelector('#window-opacity').value,'80');assert.match(active.control('status').textContent,/refused/);
 mode='okay';assert.equal(await active.appearance.setOpacity(.5),true);assert.equal(active.document.querySelector('#window-opacity').value,'50');
});
test('reset clears a saved transparency value when the current desktop has no compositor',async()=>{
 let stored=opaqueSettings(.5);const writes=[];
 stored.opacity_status={backend:'x11',supported:false,applied:false,message:'X11 needs a compositing manager.'};
 const h=setup(async(command,args)=>{
  if(command==='set_window_opacity'){
   writes.push(args.opacity);stored={...stored,opacity:args.opacity,opacity_status:{...stored.opacity_status,applied:args.opacity===1}};
  }
  return structuredClone(stored);
 });
 await h.appearance.ready;assert.equal(h.document.querySelector('#window-opacity').disabled,true);
 assert.equal(await h.appearance.opacityIncrease(),false);assert.deepEqual(writes,[]);
 assert.equal(await h.appearance.resetOpacity(),true);assert.deepEqual(writes,[1]);
 assert.equal(h.document.querySelector('#window-opacity-value').textContent,'100%');
 assert.match(h.document.querySelector('#window-opacity-status').textContent,/compositing manager/);
});
test('opacity percentage UI and bounds keep exact native values and skip confirmed no-ops',async()=>{
 let stored=opaqueSettings(1);const writes=[];
 const h=setup(async(command,args)=>{if(command==='set_window_opacity'){writes.push(args.opacity);stored={...stored,opacity:args.opacity};}return structuredClone(stored);});
 await h.appearance.ready;h.document.querySelector('#appearance').showModal();
 assert.equal(await h.appearance.opacityIncrease(),true);assert.deepEqual(writes,[]);
 stored.opacity=.05;assert.equal(await h.appearance.opacityDecrease(),true);assert.deepEqual(writes,[]);
 const control=h.document.querySelector('#window-opacity');control.value='37.5';assert.equal(await control.handlers.change(),true);assert.deepEqual(writes,[.375]);
 for(const value of [undefined,null,'0.5',0,1.1,NaN,Infinity])assert.equal(await h.appearance.setOpacity(value),false);
 assert.deepEqual(writes,[.375]);
});
test('a failed slider change restores the last native-confirmed percentage without attempting an inverse write',async()=>{
 const calls=[];const h=setup(async(command,args)=>{
  calls.push([command,args]);if(command==='set_window_opacity')throw Error('persist failed');return opaqueSettings(.8);
 });
 await h.appearance.ready;h.document.querySelector('#appearance').showModal();
 const control=h.document.querySelector('#window-opacity');control.value='37.5';
 assert.equal(await control.handlers.change(),false);assert.equal(control.value,'80');assert.equal(h.document.querySelector('#window-opacity-value').textContent,'80%');
 assert.deepEqual(calls.filter(([name])=>name==='set_window_opacity'),[['set_window_opacity',{opacity:.375}]]);
});


test('appearance supplies optional native backend and refresh metadata without requiring new receipts',async()=>{
 for(const opacity_status of [undefined,{backend:'wayland',refresh_rate_millihz:144000},{backend:'x11',refresh_rate_millihz:null}]){
  const saved=preferences(),applied=[];
  const h=setup(async()=>({...defaultSettings,preferences:saved,opacity_status}),(...args)=>applied.push(args));
  await h.appearance.ready;
  assert.equal(applied.length,1);
  assert.deepEqual(applied[0],[saved,opacity_status?.backend,opacity_status?.refresh_rate_millihz]);
 }
});

async function openSettings() {
  const h={},writes=[],fonts=[];
  let state={...defaultSettings,eva_startup:'disabled',organism_available:true,preferences:{
    ...preferences(),vim_workbench:false,shared_eva:false,
    organism:{enabled:true,expanded:true,motion:'automatic',care:false},
  }};
  Object.assign(h,setup(async(command,args)=>{
    if(command!=='read_appearance')writes.push([command,args]);
    if(command==='set_appearance')state={...state,selected:args.theme,theme};
    if(command==='set_terminal_preferences')state={...state,preferences:args.preferences};
    if(h.gate)await h.gate.promise;
    return h.receipt??structuredClone(state);
  },font=>fonts.push(font)));
  assert.equal(await h.appearance.ready,true);
  h.control('open').handlers.click();await tick();
  const el=id=>h.document.querySelector('#'+id);
  const save=()=>el('terminal-preferences-form').handlers.submit({preventDefault(){}});
  const apply=()=>h.control('form').handlers.submit({preventDefault(){}});
  return Object.assign(h,{writes,fonts,el,save,apply,stored:()=>state});
}

test('a short settings dialog reveals the companion controls before the footer',async()=>{
  const {document,el}=await openSettings();
  const dialog=el('appearance'),details=el('organism-settings'),actions=document.querySelector('.settings-links');
  dialog.querySelector=selector=>document.querySelector(selector);
  const scrolls=[];
  Object.assign(dialog,{clientHeight:220,scrollHeight:980});
  Object.assign(details,{open:true,offsetTop:620,scrollIntoView:options=>scrolls.push(['details',options.block])});
  Object.assign(actions,{offsetTop:830,offsetHeight:90,scrollIntoView:options=>scrolls.push(['actions',options.block])});
  details.handlers.toggle({target:details});
  dialog.clientHeight=480;
  details.handlers.toggle({target:details});
  dialog.clientHeight=980;
  details.handlers.toggle({target:details});
  assert.deepEqual(scrolls,[['details','start'],['actions','nearest']]);
});

test('save feedback stays with the controls unless the user navigates during the write',async()=>{
  for(const move of ['none','scroll','focus','reopen','long']){
    const h=await openSettings(),{el,document}=h;
    const dialog=el('appearance'),save=el('terminal-preferences-apply'),status=el('appearance-status');
    const scrolls=[];
    Object.assign(dialog,{scrollTop:600,clientHeight:220,scrollHeight:1100});
    Object.assign(save,{offsetTop:720,scrollIntoView:options=>scrolls.push(['save',options.block])});
    Object.assign(status,{offsetTop:768,offsetHeight:move==='long'?290:52,
      scrollIntoView:options=>scrolls.push(['feedback',options.block])});
    document.activeElement=save;
    h.gate=deferred();
    const saving=el('terminal-preferences-form').handlers.submit({submitter:save,preventDefault(){}});
    await tick();
    if(move==='scroll')dialog.scrollTop=120;
    if(move==='focus')document.activeElement=el('terminal-local-shell');
    if(move==='reopen'){dialog.close();h.control('open').handlers.click();}
    h.gate.resolve();
    await saving;
    assert.deepEqual(scrolls,move==='none'?[['feedback','nearest']]:move==='long'?[['save','start']]:[],move);
  }
});

test('theme failures report one safe message beside Apply and clear on another choice, refresh or retry',async()=>{
  const palette={foreground:[0,0,0],background:[255,255,255],cursor:[8,9,10],ansi:Array(16).fill([5,6,7])};
  const settings={...defaultSettings,previews:[palette,palette]};
  let failure,gate;
  const h=setup(async(command,args)=>{
    if(command==='read_appearance')return settings;
    if(gate)await gate.promise;
    if(failure)throw failure;
    return {...settings,selected:args.theme,theme};
  });
  await h.appearance.ready;
  const select=h.control('theme'),warning=h.control('theme-error'),contrast=h.control('contrast');
  const apply=()=>h.control('form').handlers.submit({preventDefault(){}});
  const choose=()=>{select.value='dracula';select.handlers.change({target:select});};
  choose();
  failure='Selected theme is unavailable. Refresh the theme list.';
  await apply();
  assert.equal(warning.textContent,failure);
  assert.equal(h.control('status').textContent,'');
  assert.equal(contrast['aria-live'],'off');
  assert.equal(select.value,'aether-default');
  choose();
  assert.equal(warning.textContent,'');
  assert.equal(contrast['aria-live'],'polite');
  failure=Error('Settings changed, but disk synchronization could not be confirmed.');
  await apply();
  assert.equal(warning.textContent,failure.message);
  await h.control('refresh').handlers.click();
  assert.equal(warning.textContent,'');
  choose();
  failure=Error('Settings are being saved. Try again. /私人/secret/theme.toml');
  await apply();
  assert.match(warning.textContent,/Refresh themes/);
  assert.doesNotMatch(warning.textContent,/secret|私人|being saved/);
  assert.equal(h.control('status').textContent,'');
  gate=deferred();failure=null;
  const retry=apply();
  assert.equal(warning.textContent,'');
  gate.resolve();await retry;
  assert.equal(warning.textContent,'');
  assert.equal(h.control('status').textContent,'');
  assert.match(contrast.textContent,/^Applied/);
  assert.equal(contrast['aria-live'],'polite');
});

test('a late theme failure cannot move a new focus or reopen a warning in another settings visit',async()=>{
  for(const move of ['none','scroll','focus','reopen']){
    const h=await openSettings(),{document,el}=h;
    const dialog=el('appearance'),warning=h.control('theme-error');
    Object.assign(dialog,{scrollTop:60,clientHeight:220,scrollHeight:980});
    const scrolls=[];
    warning.scrollIntoView=options=>scrolls.push(options.block);
    document.activeElement=h.control('apply');
    h.receipt=structuredClone(h.stored());
    h.control('theme').value='dracula';
    h.gate=deferred();
    const applying=h.apply();
    await tick();
    if(move==='scroll')dialog.scrollTop=230;
    if(move==='focus')document.activeElement=el('terminal-font-family');
    if(move==='reopen'){dialog.close();h.control('open').handlers.click();}
    h.gate.resolve();await applying;
    assert.deepEqual(scrolls,move==='none'?['nearest']:[],move);
    if(move==='reopen')assert.equal(warning.textContent,'');
    else assert.match(warning.textContent,/confirm/);
  }
});

test('applying a theme and refreshing its catalog preserve unsaved preferences field by field',async()=>{
  const h=await openSettings(),{el}=h;
  el('terminal-local-shell').value='/bin/sh';
  el('terminal-font-size').value='';
  el('terminal-vim-workbench').checked=true;
  el('shared-eva-enabled').checked=true;
  el('organism-motion').value='calm';
  h.control('theme').value='dracula';
  await h.apply();
  assert.equal(el('terminal-font-size').value,'');
  h.stored().preferences.scrollback_rows=3072;
  await h.control('refresh').handlers.click();
  assert.equal(el('terminal-scrollback').value,'3072');
  assert.equal(el('terminal-local-shell').value,'/bin/sh');
  assert.equal(el('terminal-vim-workbench').checked,true);
  assert.equal(el('shared-eva-enabled').checked,true);
  assert.match(el('shared-eva-status').textContent,/Restart/);
  assert.equal(el('organism-motion').value,'calm');
  assert.deepEqual(h.writes,[['set_appearance',{theme:'dracula'}]]);
  assert.equal(h.fonts.at(-1).local_shell,'/bin/bash');
});

test('live zoom, companion changes and Save settings keep the open theme preview separate',async()=>{
  const h=await openSettings(),{el}=h;
  h.control('theme').value='dracula';
  el('terminal-font-family').value='Draft';
  await h.appearance.zoomIn();
  await h.appearance.toggleCare();
  assert.equal(el('terminal-font-size').value,'19');
  assert.equal(el('organism-care').checked,true);
  assert.equal(el('terminal-font-family').value,'Draft');
  assert.equal(h.stored().preferences.font_family,'DejaVu Sans Mono');
  await h.save();
  assert.equal(h.control('theme').value,'dracula');
  assert.equal(h.stored().selected,'aether-default');
  assert.equal(h.stored().preferences.font_family,'Draft');
  h.stored().themes=['aether-default'];
  await h.control('refresh').handlers.click();
  assert.equal(h.control('theme').value,'aether-default');
});

test('a preference save applies only the submitted snapshot without overwriting subsequent input',async()=>{
  const h=await openSettings(),{el}=h;
  h.gate=deferred();
  el('terminal-font-size').value='22';
  el('terminal-font-family').value=' Mono ';
  el('organism-care').checked=true;
  const saving=h.save();
  await tick();
  el('terminal-font-size').value='18';
  el('organism-care').checked=false;
  el('terminal-local-shell').value='/bin/sh';
  h.gate.resolve();await saving;
  assert.equal(h.fonts.at(-1).font_size,22);
  assert.equal(h.fonts.at(-1).organism.care,true);
  assert.equal(el('terminal-font-size').value,'18');
  assert.equal(el('terminal-font-family').value,'Mono');
  assert.equal(el('terminal-local-shell').value,'/bin/sh');
  assert.equal(el('organism-care').checked,false);
  assert.match(h.control('status').textContent,/unsaved/);
  await h.save();
  assert.equal(h.stored().preferences.font_size,18);
  assert.equal(h.stored().preferences.organism.care,false);
});

test('only a new dialog opening resets edits, even across an earlier pending save',async()=>{
  const h=await openSettings(),{el}=h;
  h.gate=deferred();
  el('terminal-font-size').value='21';
  const saving=h.save();
  await tick();
  el('terminal-font-size').value='33';
  el('terminal-local-shell').value='/bin/sh';
  el('appearance').close();h.control('open').handlers.click();
  el('terminal-font-family').value='Next draft';
  el('appearance').handlers.close();
  h.gate.resolve();await saving;
  assert.equal(el('terminal-font-size').value,'21');
  assert.equal(el('terminal-local-shell').value,'/bin/bash');
  assert.equal(el('terminal-font-family').value,'Next draft');
});

test('unconfirmed theme, preference and companion receipts never change live controls',async()=>{
  const h=await openSettings(),{el}=h;
  const initial=h.fonts.length;
  h.receipt=structuredClone(h.stored());
  h.control('theme').value='dracula';await h.apply();
  assert.match(h.control('theme-error').textContent,/confirm/);
  el('terminal-font-size').value='20';await h.save();
  assert.match(h.control('status').textContent,/confirm/);
  assert.equal(el('terminal-font-size').value,'20');
  assert.equal(h.fonts.length,initial);
  h.receipt.preferences={...h.stored().preferences,organism:{...h.stored().preferences.organism,motion:'full'}};
  h.receipt.preferences.font_size++;
  assert.equal(await h.appearance.zoomIn(),false);
  assert.equal(h.fonts.length,initial);
  assert.equal(el('organism-motion').value,'automatic');
  h.receipt.preferences.organism.care=true;
  await assert.rejects(h.appearance.toggleCare(),/not confirmed/);
  assert.equal(el('organism-care').checked,false);
});

test('editing before a delayed opening read keeps the new field and refreshes untouched ones',async()=>{
  const h=await openSettings(),{el}=h;
  el('terminal-local-shell').value='/bin/draft';
  el('appearance').close();
  h.gate=deferred();
  h.stored().preferences.font_family='New native font';
  h.stored().preferences.font_size=21;
  h.control('open').handlers.click();await tick();
  el('terminal-font-family').value='My typing';
  h.gate.resolve();await tick();
  assert.equal(el('terminal-font-family').value,'My typing');
  assert.equal(el('terminal-font-size').value,'21');
  assert.equal(el('terminal-local-shell').value,'/bin/bash');
  assert.equal(h.fonts.at(-1).font_family,'New native font');
  assert.deepEqual(h.writes,[]);
});

test('terminal font and shell preedit stay blocked through empty end, focus loss and a late save',async()=>{
  for(const id of ['terminal-font-family','terminal-local-shell']){
    const h=await openSettings(),field=h.el(id),button=h.el('terminal-preferences-apply');
    const previous=field.value;
    h.gate=deferred();
    const save=h.save();
    await tick();
    field.handlers.compositionstart();
    field.value=previous+'xue';field.handlers.input({isComposing:true,data:'xue'});
    let prevented=false;
    button.handlers.pointerdown({preventDefault(){prevented=true;}});
    assert.ok(prevented);
    prevented=false;
    h.el('appearance').handlers.cancel({preventDefault(){prevented=true;}});
    assert.ok(prevented);
    field.handlers.compositionend({data:''});
    field.handlers.blur();field.handlers.keyup({key:'Tab'});
    h.gate.resolve();await save;
    assert.equal(field.value,previous+'xue');
    assert.equal(button.disabled,true);
    assert.match(h.control('status').textContent,/composing/);
    await h.save();assert.equal(h.writes.length,1);
    field.value=previous+'雪';field.handlers.input({isComposing:false});
    assert.equal(button.disabled,false);
    await h.save();
    assert.equal(h.writes.length,2);
    assert.equal(h.stored().preferences[id==='terminal-font-family'?'font_family':'local_shell'],previous+'雪');
  }
});

test('pressing Enter to confirm an IME candidate cannot also submit settings',async()=>{
  const h=await openSettings(),dialog=h.el('appearance');
  for(const code of ['Enter','NumpadEnter']){
    const down=event=>{
      let prevented=false;
      dialog.handlers.keydown({key:'Enter',code,...event,preventDefault(){prevented=true;}});
      return prevented;
    };
    assert.equal(down({key:'Process',keyCode:229,isComposing:true}),false);
    assert.equal(down(),true);
    h.document.handlers.keyup({code});
    assert.equal(down(),false);
  }
});

test('terminal preferences cannot submit preedit between an empty GTK composition end and commit',async()=>{
  const h=await openSettings(),font=h.el('terminal-font-family');
  font.handlers.compositionstart?.();font.value='zi';font.handlers.input?.({isComposing:true});
  await h.save();
  font.handlers.compositionend?.({data:''});font.value='字体';font.handlers.input?.({});
  await h.save();
  assert.equal(h.writes.length,0);
  font.handlers.keyup?.({});
  await h.save();
  assert.equal(h.writes.length,1);
  assert.equal(h.stored().preferences.font_family,'字体');
});
