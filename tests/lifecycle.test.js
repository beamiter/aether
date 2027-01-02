import {noteWallpaperActivity} from '../web/wallpaper.js';
import {WALLPAPER_SCENES} from '../web/wallpaper-scenes.js';
import {directoryCopyAction} from '../web/directory-copy.js';
import {installCodexScroll} from '../web/codex-scroll.js';
import {installCodexHintOverlay} from '../web/codex-hint-overlay.js';
import {createArtifactHitTest} from '../web/codex-artifact-links.js';
import {installCodexIde} from '../web/codex-ide.js';
import {installCodexReader} from '../web/codex-reader.js';
import {createPreviewNotice} from '../web/vim9-workbench.js';
import {beginStartupTyping,initializeStartup,newTabConfiguration,shellConfiguration} from '../web/startup.js';
import {installRemoteHosts} from '../web/remote-hosts.js';
import {installShellAgent} from '../web/shell-agent.js';
import {installWorkbench} from '../web/workbench.js';
import {installSidebarTabs,setTabLabel,distinguishTabs} from '../web/sidebar-tabs.js';
import {installGitReview} from '../web/git-review.js';
import {EVA_ACTIONS} from '../web/eva-actions-generated.js';
import {acceptMarkedCloseOwners,acceptMarkedClosePreparation,acceptMarkedCloseResult,acceptWorkspaceClosePreparation,acceptWorkspaceCloseResult,installTerminalCloseReview,sameCloseOwner,sameWorkspaceCloseTarget} from '../web/terminal-close-review.js';
import {mixedPaneKeys,mixedTree,passiveMixedFrames} from '../web/mixed-pane-layout.js';
import {readMixedWorkspaceLayout,saveMixedWorkspaceLayout} from '../web/mixed-workspace-layout.js';
import {compatibleLocalPresentation,migrateWorkspaceTabGroupMetadata,migrateWorkspaceTabGroups,readWorkspaceTabGroups,readWorkspaceTabGroupsState,saveWorkspaceTabGroups,writeWorkspaceTabGroupCheckpoint} from '../web/workspace-tab-groups.js';
import {createTerminalPaneGroups,validPaneGroupMetadata} from '../web/terminal-pane-groups.js';
import {installTerminalCursor} from '../web/terminal-cursor.js';
import {admittedRows,rowCell,DenseChannelRow} from '../web/channel-rows.js';
import {installPaneMap} from '../web/pane-map.js';
import {paneInputIntent} from '../web/pane-input-intent.js';
import {followsTerminalCaret,imeCaretGeometry,syncEmptyImeCaret} from '../web/ime-geometry.js';
import {installTerminalKeys,modifierKey,physicalStamp,terminalKeyName} from '../web/terminal-keys.js';
import {arrangePaneTree,directionalPaneNeighbor,equalizePaneTree,retainedPaneTree,paneRectangles,nestedPaneGeometry,mapPaneTree,resizePaneTree,splitPaneTree,swapPaneWithNext,swapPanes,removePaneTree} from '../web/pane-geometry.js';
import {makePassiveSurfaces} from '../web/passive-surfaces.js';
import {acceptReloadView,validateReloadView,retainedReloadView,saveReloadTicket,takeReloadTicket} from '../web/ssh-reload.js';
import {createSshPollController} from '../web/ssh-poll-controller.js';
import {dividerOffsetCss,dividerShare,splitShareAriaText} from '../web/split-divider.js';
import {decodeWorkspaceTree,encodeWorkspaceTree} from '../web/workspace-persistence.js';
import {installPasteReview} from '../web/paste.js';
import {installTerminalFocus} from '../web/terminal-focus.js';
import {installOrganism} from '../web/organism.js';
import {installToolPanelFocus} from '../web/tool-panel-focus.js';
import {installTerminalMouse} from '../web/terminal-mouse.js';
import {installTerminalSelection,visibleCellText,wrappedCopyEnd} from '../web/terminal-selection.js';
import {installCommandLine,installTerminalShell} from '../web/terminal-shell.js';
import {installTerminalTabPicker} from '../web/terminal-tab-picker.js';
import {holdReviewKey} from '../web/shortcut-settings.js';
import {dimensions,resizeQueue,cursorTarget,blockPromptGeometry,terminalCellAt,viewportDimensions,windowPixelQueue} from '../web/viewport.js';
import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import vm from 'node:vm';
import {installHistory} from '../web/history.js';
import {installInlineHistory} from '../web/inline-history.js';
import {createInlineStreams,streamSample} from '../web/inline-streams.js';
import {repaintMedia} from '../web/frames.js';
import {installCommandBlocks} from '../web/command-blocks.js';
import {installQuickSelect,quickSelectGrid} from '../web/quick-select.js';
import {installSelectionReplace} from '../web/selection-replace.js';
import {installWorkspaceBlockSearch} from '../web/workspace-block-search.js';
import {installTerminalChat,validateChatStatus} from '../web/terminal-chat.js';
import {installWorkflows} from '../web/workflows.js';
import {plainLocalTab,readLocalShellLayout,saveLocalShellLayout,readThreePaneLayout,saveThreePaneLayout,MAX_LOCAL_SHELLS,validLocalGeometry,localSplitPair} from '../web/local-layout.js';
import {acceptFull,acceptUpdate,backingGeometry,CELL_HEIGHT,CELL_WIDTH,clearPaint,paint as paintFrame} from '../web/frames.js'; import {installIme} from '../web/ime.js';
import {CELL_CONCEALED,acceptChannelFrame,acceptChannelPayload,acceptChannelUpdate,channelCounter,CHANNEL_RENDITION_VERSION,CHANNEL_DENSE_VERSION,SSH_DENSE_FRAME_VERSION,channelRasterBytes,decodeLocalChannelEvent,supportsChannelRendition} from '../web/frames-v4.js';
import {binaryChannelEvent,packedRow} from './fixtures/packed-channel.js';
const tick=()=>new Promise(r=>setImmediate(r));
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b});return {promise,resolve,reject};};
function harness(rawInvoke, health=args=>({epoch:args.epoch,exited:false,unsupported:"0"}), Encoder=TextEncoder, paint=()=>{},storage={},Channel,animation={}){
 const invoke=async(name,args)=>{
  if(name==='set_shell_window_pixels')return animation.applyWindowPixels?.(args)??null;
  if(name==='ssh_terminal'&&args?.action?.operation==='recover_reload_layout')return animation.recoverReloadLayout?.()??null;
  const {owner,...parameters}=args??{};
  const keepsOwner=['observe_local_pane','activate_local_tab','subscribe_local_shell','ack_local_stream','sample_terminal_stream','suspend_terminal_stream','set_local_observer','set_local_observers','observe_local_shell','local_command_blocks','focus_shell'].includes(name);
  const legacy=owner&&!keepsOwner?{epoch:owner.epoch,...parameters}:args;
  if(name==='shell_status')return {drained:false,write_error:null,dropped_reply_bytes:'0',...await health(legacy)};
  if(name==='ssh_terminal'&&args?.action.operation==='close_attached'){
    const response=await rawInvoke(name,{action:{operation:'request',command:{kind:'close',owner:args.action.owner}}});
    return {response:{closed:true,...response}};
  }
  const result=await rawInvoke(name==='close_local_pane'?'close_shell':name,legacy);
  if(name==='close_local_pane')return result?.closed===false?result:{closed:true,...result};
  if(name==='open_shell'&&Number.isInteger(result)){
   return {session:result.toString(16).padStart(32,'0'),epoch:result,generation:1};
  }
  if(name==='poll_shell'&&result&&!result.kind)return {kind:'snapshot',frame:{...result,session:owner.session}};
  if(name==='recover_shell'&&result&&!result.owner){
   return {owner:{...owner,generation:owner.generation+1},frame:{...result,session:owner.session}};
  }
  return result;
 };
 const elements=new Map(),timers=new Map();let id=0;
 const element=()=>({querySelector:el,querySelectorAll:()=>[],contains:()=>false,hasAttribute:()=>false,getBoundingClientRect:()=>({left:0,top:0,width:900,bottom:690}),remove(){this.removed=true;},children:[],disabled:false,value:'',textContent:'',style:{setProperty(name,value){this[name]=value;}},dataset:{},handlers:{},classList:{add(){},toggle(){}},cloneNode(){return element();},focus(){},append(child){this.children.push(child);},showModal(){this.open=true;},close(){this.open=false;},click(){return this.handlers.click?.();},getAttribute(name){return this.attributes.get(name)??null;},scrollTo(){},attributes:new Map(),setAttribute(name,value){this.attributes.set(name,String(value));},removeAttribute(name){this.attributes.delete(name);},replaceChildren(...options){this.options=options;},addEventListener(name,fn){this.handlers[name]=fn}});
 const el=selector=>{if(!elements.has(selector))elements.set(selector,element());return elements.get(selector)};
 // The command editor and the IME ordering helper both observe these events.
 const line=el('#input');
 line.addEventListener=(name,fn)=>{
  const previous=line.handlers[name];
  line.handlers[name]=previous?event=>{previous(event);return fn(event);}:fn;
 };
 const canvasEvents=new Map();
 if (animation.mouseCanvas) {
  const canvas=el('canvas'), captured=new Set();
  canvas.setPointerCapture=id=>captured.add(id);
  canvas.releasePointerCapture=id=>captured.delete(id);
  canvas.hasPointerCapture=id=>captured.has(id);
  canvas.getBoundingClientRect=()=>({left:0,top:0,width:600,height:300});
  canvas.addEventListener=(name,fn,options)=>{
   canvas.handlers[name]=fn;
   const listeners=canvasEvents.get(name)??[];
   listeners.push({fn,capture:options===true||options?.capture===true});
   canvasEvents.set(name,listeners);
  };
 }
 const pageEvents=new Map(),windowEvents=new Map();
 const listen=events=>(name,fn)=>events.set(name,[...(events.get(name)??[]),fn]);
 const fire=(events,name)=>{for(const fn of events.get(name)??[])fn({target:document.activeElement});};
 const document={querySelector:el,querySelectorAll:()=>[],createElement:element,body:element(),documentElement:element(),
  activeElement:null,hidden:false,hasFocus:()=>true,addEventListener:listen(pageEvents),dispatchEvent(){}};
 document.getElementById=id=>Object.assign(el('#'+id),{ownerDocument:document});
 const hiddenObservers=new Map();
 document.defaultView={addEventListener:listen(windowEvents),scrollTo(){},setTimeout,clearTimeout,ResizeObserver:class{observe(){}},MutationObserver:class{
  constructor(callback){this.callback=callback;}
  observe(node,options){if(options?.attributeFilter?.includes('hidden'))listen(hiddenObservers)(node,this.callback);}
 }};
 el('#terminal-content').clientWidth=1000;
 el('.terminal-workbench').getBoundingClientRect=()=>({left:240,top:44,width:760,bottom:690});
 el('.terminal-toolbar').offsetHeight=37;
 animation.setupDocument?.(document);
 let workspaceId=0;
 const context={directoryCopyAction,installPaneMap,swapPanes,noteWallpaperActivity,createArtifactHitTest,installCodexScroll,installCodexHintOverlay,beginStartupTyping,newTabConfiguration,installSidebarTabs,setTabLabel,distinguishTabs,installGitReview,installWorkbench,installWorkspaceBlockSearch,EVA_ACTIONS,createTerminalPaneGroups,validPaneGroupMetadata,migrateWorkspaceTabGroupMetadata,migrateWorkspaceTabGroups,writeWorkspaceTabGroupCheckpoint:write=>writeWorkspaceTabGroupCheckpoint(write,storage),acceptMarkedCloseOwners,acceptMarkedClosePreparation,acceptMarkedCloseResult,acceptWorkspaceClosePreparation,acceptWorkspaceCloseResult,installTerminalCloseReview,sameCloseOwner,sameWorkspaceCloseTarget,mixedPaneKeys,mixedTree,passiveMixedFrames,installLayoutDirectories:()=>({request(){},refresh:async()=>{}}),installTerminalClipboard:()=>({updateOwner(){}}),initializeStartup:async()=>{},installCommandHistory:()=>({updateOwner(){}}),installPaneDrag:()=>({cancel(){}}),installCommandCorrection:()=>({offer(){}}),installAppearance:()=>{},installTerminalNotifications:()=>{},installPaneGit:()=>()=>{},installTerminalCursor,admittedRows,rowCell,paneInputIntent,arrangePaneTree,directionalPaneNeighbor,equalizePaneTree,retainedPaneTree,paneRectangles,nestedPaneGeometry,mapPaneTree,resizePaneTree,splitPaneTree,swapPaneWithNext,removePaneTree,makePassiveSurfaces,acceptReloadView,validateReloadView,retainedReloadView,saveReloadTicket,takeReloadTicket,createSshPollController,dividerOffsetCss,dividerShare,splitShareAriaText,decodeWorkspaceTree,encodeWorkspaceTree,installFilePreviewPanel:()=>({dismiss(){}}),document,addEventListener:listen(windowEvents),__TAURI__:{core:{invoke,Channel}},acceptFull,acceptUpdate,backingGeometry,clearPaint,acceptChannelFrame,acceptChannelPayload,acceptChannelUpdate,channelCounter,CHANNEL_RENDITION_VERSION,CHANNEL_DENSE_VERSION,SSH_DENSE_FRAME_VERSION,decodeLocalChannelEvent,supportsChannelRendition,installIme,installTerminalKeys,modifierKey,physicalStamp,terminalKeyName,installHistory,installCommandBlocks,installTerminalChat,installTerminalShell,installWorkflows,validateChatStatus,installPasteReview,installTerminalFocus,installToolPanelFocus,installTerminalMouse,installTerminalSelection,installTerminalTabPicker,dimensions,resizeQueue,cursorTarget,blockPromptGeometry,terminalCellAt,viewportDimensions,windowPixelQueue,paint,TextEncoder:Encoder,TextDecoder,
 installCodexIde,installCodexReader,createPreviewNotice,installInlineHistory,createInlineStreams,repaintMedia,visibleCellText,wrappedCopyEnd,installQuickSelect,quickSelectGrid,installSelectionReplace,installRemoteHosts,installShellAgent,installShortcutSettings(){},installSshFiles:()=>({updateOwner(){},editing:()=>false}),
 installOrganism:()=>({configure(){},updateOwner(){},status(){},act(){},available:()=>false,reminders:()=>false}),
 installEvaWorkCard:()=>({available:()=>false,start(){},close(){},layoutChanged(){}}),openEvaTaskComposer(){},openEvaTaskAttention(){},setWorkspaceEvaReviewer(){},
 crypto:{randomUUID:()=>`12345678-1234-4234-8234-${(++workspaceId).toString(16).padStart(12,'0')}`},compatibleLocalPresentation,readWorkspaceTabGroupsState:()=>readWorkspaceTabGroupsState(storage),saveWorkspaceTabGroups:value=>saveWorkspaceTabGroups(value,storage),readMixedWorkspaceLayout:()=>readMixedWorkspaceLayout(storage),saveMixedWorkspaceLayout:value=>saveMixedWorkspaceLayout(value,storage),plainLocalTab,MAX_LOCAL_SHELLS,validLocalGeometry,localSplitPair,readLocalShellLayout:()=>readLocalShellLayout(storage),saveLocalShellLayout:value=>saveLocalShellLayout(value,storage),readThreePaneLayout:()=>readThreePaneLayout(storage),saveThreePaneLayout:value=>saveThreePaneLayout(value,storage),
 CELL_CONCEALED,CELL_HEIGHT,CELL_WIDTH,setInterval(fn){timers.set(++id,fn);return id},clearInterval(i){timers.delete(i)},setTimeout,clearTimeout,...animation};
 Object.assign(context,{Event,installCommandLine,holdReviewKey,WALLPAPER_SCENES,followsTerminalCaret,imeCaretGeometry,syncEmptyImeCaret});
 vm.runInNewContext(fs.readFileSync(new URL('../web/app.js',import.meta.url),'utf8').replace(/^import .*\n/gm,''),context);
 return {el,timers,filesTerminal(detail){for(const fn of pageEvents.get('aether-files-terminal')??[])fn({detail});},keyup(event){for(const fn of pageEvents.get('keyup')??[])fn(event);},keydown(event){for(const fn of pageEvents.get('keydown')??[])fn(event);},click:s=>el(s).handlers.click(),submit:()=>el('#command').handlers.submit({preventDefault(){}}),submitSsh:()=>el('#ssh-terminal-form').handlers.submit({preventDefault(){}}),
  focus(selector){document.activeElement=selector==='body'?document.body:el(selector);fire(pageEvents,'focusout');fire(pageEvents,'focusin');},
  renderStage(){context.renderTerminalStage();},
  shellNotice(detail){for(const fn of pageEvents.get('aether-shell-editor')??[])fn({detail});},
  nativeRefresh(rate){context.setLocalRefreshRate(rate);},
  displayScale(scale){context.devicePixelRatio=scale;fire(windowEvents,'resize');},
  nativeRefreshEvent(rate){for(const fn of windowEvents.get("aether-display-refresh")??[])fn({detail:rate});},
  visibility(hidden){document.hidden=hidden;fire(pageEvents,'visibilitychange');},
  panelHidden(hidden){
   const panel=el('#terminal-panel');panel.hidden=hidden;
   for(const callback of hiddenObservers.get(panel)??[])callback([{target:panel,attributeName:'hidden'}]);
  },
  pointer(name,extra={}){
   const event={isPrimary:true,pointerType:'mouse',pointerId:1,clientX:1,clientY:1,button:0,
    preventDefault(){this.defaultPrevented=true;},...extra};
   const listeners=canvasEvents.get(name)??[];
   for(const capture of [true,false])for(const entry of listeners)if(entry.capture===capture)entry.fn(event);
  },
  windowFocus(focused){fire(windowEvents,focused?'focus':'blur');}};
}

test('Files dialogs keep both the command palette and terminal search out of an active edit',async()=>{
 let editing=true;
 const h=harness(async name=>name==='open_shell'?1:undefined,undefined,undefined,undefined,{},undefined,{
  installSshFiles:()=>({updateOwner(){},editing:()=>editing}),
 });
 await h.click('#open');await tick();
 const key=letter=>{
  const event={key:letter,code:'Key'+letter,ctrlKey:true,shiftKey:true,
   target:{closest:selector=>selector.includes('#terminal-stage')||selector.includes('#terminal-tools')},
   preventDefault(){this.defaultPrevented=true;}};
  h.keydown(event);h.keyup(event);
 };
 const palette=h.el('#command-palette'),history=h.el('#terminal-history');
 key('P');key('F');
 assert.ok(!palette.open&&!history.open);
 editing=false;
 key('P');
 assert.ok(palette.open);
});

test('a display scale change refreshes every passive terminal and inline history exactly once',()=>{
 const repaints=[];
 const app=harness(async()=>{},undefined,undefined,undefined,{},undefined,{
  repaintTerminalSurface:canvas=>repaints.push(canvas),
 });
 app.displayScale(1);
 assert.equal(repaints.length,0);
 app.displayScale(1.25);
 app.displayScale(1.25);
 assert.equal(repaints.length,9);
 assert.equal(new Set(repaints).size,9);
 assert.ok(repaints.includes(app.el('#peer-canvas')));
 assert.ok(repaints.some(canvas=>canvas.id==='inline-history-canvas'));
 for(let index=1;index<=7;index++)assert.ok(repaints.includes(app.el('#preview-canvas-'+index)));
});

const channelHealth=epoch=>({epoch,exited:false,drained:false,write_error:null,dropped_reply_bytes:'0',unsupported:'0'});

async function modePalette(settings={},requests=[],launchError=()=>null,setupDocument) {
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const launches=[], preferences=new Map([['aether.new-tab-view','unified'],['aether.startup','chat']]);
 let palette,phone;
 const declined=[];
 const h=harness(async(name,args)=>{
  if(name==='phone_tab_requests'){phone=args.stream.onmessage;return null;}
  if(name==='decline_phone_tab'){declined.push(args);return null;}
  if(name==='claim_startup_options')return {apply:false,start:false,execute:false,noRestore:false,
   mode:null,defaultView:'block',jshAvailable:true,...settings};
  if(name==='recover_shell'){
   const owner={epoch:args.epoch,generation:2,session:String(args.epoch).repeat(32)};
   const frame={...raw,session:owner.session,epoch:owner.epoch};
   return {owner,frame:args.frameVersion?channelSnapshot(frame):frame,input_allowed:true};
  }
  if(name!=='open_shell'&&name!=='activate_local_tab')return null;
  requests.push(args);
  const error=launchError(args);
  if(error)return {Err:error};
  launches.push([args.owner?.epoch??null,args.integrated===true]);
  const epoch=launches.length,owner={epoch,generation:1,session:String(epoch).repeat(32)};
  return name==='open_shell'?owner:
   {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch}),input_allowed:true}};
 },undefined,undefined,undefined,{},testChannel(),{
  initializeStartup,shellConfiguration,Event,setupDocument,
  localStorage:{getItem:key=>preferences.get(key),setItem:(key,value)=>preferences.set(key,value)},
  installShortcutSettings(_document,_invoke,shell){palette=shell;}
 });
 await tick();
 function find(label){
  if(!h.el('#command-palette').open)h.click('#command-palette-open');
  const query=h.el('#command-palette-query');
  query.value='> '+label;query.handlers.input();
  const button=h.el('#command-palette-results').options[0].children[0];
  assert.equal(button.children[0].textContent,label);
  return button;
 }
 return {h,palette,find,launches,preferences,phone,declined};
}

test('shared session commands address the clicked pane and never persist or repeat the launch',async()=>{
 const requests=[],items={};
 const {h,find,preferences}=await modePalette({},requests,undefined,document=>{
  const menu=document.getElementById('workspace-tab-title-menu');
  for(const action of ['manage-session','mirror-session']){
   const button=items[action]=document.createElement('button');
   button.dataset.tabAction=action;
  }
  menu.querySelectorAll=selector=>selector==='[data-tab-action]'?Object.values(items):[];
 });
 find('New Shell tab').click();await tick();
 await h.click('#new-local-tab');
 const open=()=>{
  const tab=h.el('#workspace-group-tab-list').options.find(row=>row.dataset.paneKey==='1');
  tab.handlers.keydown({key:'F10',shiftKey:true,preventDefault(){}});
 };
 for(const [operation,profile,reader] of [['manage-session',{manage_session:1},2],['mirror-session','mirror_session',3]]){
  open();
  assert.equal(items[operation].disabled,false);
  assert.equal(items[operation].hidden,false);
  await items[operation].click();await tick();
  const request=requests.at(-1);
  assert.equal(request.owner.epoch,reader);
  assert.equal(request.targetEpoch,null);
  assert.equal(request.preserveInput,true);
  assert.deepEqual(JSON.parse(JSON.stringify(request.agentCli)),profile);
  for(const key of ['workingDirectory','remoteHost','integrated','paneHistoryId','argv','prompt'])
   assert.equal(key in request,false,key);
 }
 open();h.click('#workspace-tab-title-menu-toggle');
 open();assert.equal(items['manage-session'].disabled,true);
 await items['manage-session'].click();assert.equal(requests.length,4);
 await h.click('#new-local-tab');
 assert.equal(requests.at(-1).agentCli,undefined);
 assert.doesNotMatch(JSON.stringify([...preferences]),/mirror_session|manage_session/);
});

test('phone tabs use a one-use request ID, keep the desktop draft and accept a parked source',async()=>{
 const requests=[];
 const {h,find,phone,declined,preferences}=await modePalette({},requests);
 find('New Shell tab').click();await tick();
 h.el('#input').value='unfinished';
 for(const [index,start] of ['shell','block','unified','chat','codex','agy'].entries()){
  const id=String(index+1).repeat(32);
  phone({id,epoch:1,start});
  await tick();
  const request=requests.at(-1);
  assert.equal(request.phoneTab,id);
  assert.equal(request.owner.epoch,index+1);
  assert.equal(request.targetEpoch,null);
  assert.equal(request.preserveInput,true);
  assert.equal(request.integrated===true,['block','unified','chat'].includes(start));
  assert.equal(request.workingDirectory,undefined);
  assert.equal(request.agentCli,undefined);
  assert.equal(request.remoteHost,undefined);
  assert(!JSON.stringify([...preferences]).includes(id));
 }
 assert.equal(requests.length,7);
 assert.equal(declined.length,0);
 assert.equal(h.el('#input').value,'');
 phone({id:'c'.repeat(32),epoch:91,start:'shell'});
 phone({id:'d'.repeat(32),epoch:1,start:'custom'});
 await tick();
 assert.deepEqual(declined.map(v=>v.id),['c'.repeat(32),'d'.repeat(32)]);
 assert.equal(requests.length,7);
});

test('phone tabs decline private, safe mode and missing jsh launches without substituting a shell',async()=>{
 for(const settings of [{safeMode:true},{jshAvailable:false},{}]){
  const {h,find,phone,declined,launches}=await modePalette(settings);
  find('New Shell tab').click();await tick();
  if(!Object.keys(settings).length)await h.click('#workspace-group-private-title');
  phone({id:'a'.repeat(32),epoch:1,start:'chat'});await tick();
  assert.equal(declined.length,1);
  assert.equal(declined[0].unavailable,settings.jshAvailable===false);
  assert.equal(launches.length,1);
 }
});

test('local CLI launches use fixed new-tab choices, not a command sent to the active shell',async()=>{
 const requests=[];
 const {h,palette,find,preferences}=await modePalette({},requests);
 const codex='Open Codex CLI in new tab',agy='Open agy CLI in new tab';
 assert.equal(find(codex).getAttribute('aria-disabled'),'true');
 find('New Shell tab').click();await tick();
 for(const [name,label] of [['codex',codex],['agy',agy],['resume_codex','Resume Codex CLI in new tab'],['resume_agy','Resume agy CLI in new tab']]){
  const id=name.startsWith('resume_')?'agent:resume:'+name.slice(7):'agent:launch:'+name;
  const action=palette.shortcuts().find(item=>item.id===id);
  assert.deepEqual(action.keys,[]);
  const count=requests.length;
  const button=find(label);
  assert.equal(button.getAttribute('aria-disabled'),null);
  assert.equal(requests.length,count);
  button.click();await tick();
  assert.equal(requests.length,count+1);
  const request=requests.at(-1);
  assert.equal(request.agentCli,name);
  assert.equal(request.targetEpoch,null);
  assert.equal(request.owner.epoch,count);
  assert.equal(request.preserveInput,true);
  for(const key of ['workingDirectory','remoteHost','integrated','paneHistoryId','argv','prompt'])
   assert.equal(key in request,false,key);
 }
 await h.click('#new-local-tab');
 assert.equal(requests.at(-1).agentCli,undefined);
 assert.equal(preferences.get('aether.new-tab-view'),'unified');
});

test('a missing CLI leaves the original shell writable with its draft intact',async()=>{
 const requests=[],error='Cannot find agy on Aether’s PATH. Install it and restart Aether.';
 const {h,find,launches}=await modePalette({},requests,args=>args?.agentCli==='agy'?error:null);
 find('New Shell tab').click();await tick();
 const draft=h.el('#input');
 draft.value='preserve this text';
 find('Open agy CLI in new tab').click();await tick();
 assert.equal(h.el('#status').textContent,error);
 assert.equal(draft.value,'preserve this text');
 assert.equal(draft.disabled,false);
 assert.equal(launches.length,1);
 find('Open Codex CLI in new tab').click();await tick();
 assert.equal(requests.at(-1).owner.epoch,1);
 assert.equal(launches.length,2);
});

test('palette availability shares one tab lookup per render and resolves the exact tab again on click',()=>{
 let reads=0,checking=false,palette;
 const tabs=Array.from({length:64},(_,i)=>({id:'tab'+i,title:'Tab '+i,target:{},available:true}));
 const h=harness(async()=>null,undefined,undefined,undefined,{},undefined,{
  distinguishTabs(rows){if(!checking)return rows;reads++;return tabs;},
  installShortcutSettings(_document,_invoke,shell){palette=shell;}
 });
 h.click('#command-palette-open');
 const dialog=h.el('#command-palette'),query=h.el('#command-palette-query');
 checking=true;
 query.value='#';query.handlers.input();
 const buttons=h.el('#command-palette-results').options.map(item=>item.children[0]);
 assert.equal(buttons.length,64);
 assert.ok(reads<=2,'the tab list was rebuilt '+reads+' times for 64 results');
 reads=0;
 tabs[3].available=false;
 tabs[6].title='Private tab';
 palette.refreshAvailability();
 assert.equal(reads,1);
 for(const index of [3,6])assert.equal(buttons[index].getAttribute('aria-disabled'),'true');
 assert.equal(buttons[4].getAttribute('aria-disabled'),null);
 tabs[4].target={};
 buttons[4].click();
 assert.equal(reads,2);
 assert.equal(dialog.open,true);
 checking=false;
});

test('Codex searches keep the CLI browser and IDE separate from new processes',async()=>{
 const {h,find,launches}=await modePalette();
 find('New Shell tab').click();await tick();
 h.click('#command-palette-open');
 const query=h.el('#command-palette-query'),dialog=h.el('#command-palette');
 const search=value=>{
  query.value=value;query.handlers.input();
  return h.el('#command-palette-results').options.map(row=>row.children[0]);
 };
 const label=row=>row.children[0].textContent;
 assert.equal(label(search('codex')[0]),'Show Codex CLI conversations');
 assert.equal(label(search('codex ide')[0]),'Show Codex IDE');
 h.el('#toggle-agent').disabled=true;
 const results=search('codex cli');
 assert.equal(label(results[0]),'Show Codex CLI conversations');
 assert.equal(results[0].getAttribute('aria-disabled'),'true');
 assert.equal(label(results[1]),'Open Codex CLI in new tab');
 assert.equal(results[1].getAttribute('aria-disabled'),null);
 dialog.handlers.keydown({key:'Enter',target:query,preventDefault(){}});
 await tick();
 assert.equal(dialog.open,true);
 assert.equal(launches.length,1);
 assert.equal(label(search('open codex')[0]),'Open Codex CLI in new tab');
 assert.equal(label(search('agy')[0]),'Open agy CLI in new tab');
 assert.equal(label(search('resume codex')[0]),'Resume Codex CLI in new tab');
 assert.equal(label(search('resume agy')[0]),'Resume agy CLI in new tab');
 assert.equal(launches.length,1);
});

test('CLI launch stays bound to the terminal that opened the command palette',async()=>{
 const {h,find,launches}=await modePalette();
 find('New Shell tab').click();await tick();
 const label='Open Codex CLI in new tab';
 const stale=find(label);
 await h.click('#new-local-tab');
 assert.equal(launches.length,2);
 stale.click();await tick();
 assert.equal(launches.length,2);
 assert.equal(find(label).getAttribute('aria-disabled'),'true');
 h.el('#command-palette').close();
 find(label).click();await tick();
 assert.equal(launches.length,3);
});

test('a CLI tab cannot launch behind an IDE draft or center tool',async()=>{
 const {h,find,launches}=await modePalette();
 find('New Shell tab').click();await tick();
 const ide=h.el('#codex-ide-panel'),panes=h.el('#terminal-panes');
 const label='Open agy CLI in new tab';
 const stale=find(label);
 ide.hidden=false;
 stale.click();await tick();
 assert.equal(launches.length,1);
 assert.equal(find(label).getAttribute('aria-disabled'),'true');
 ide.hidden=true;
 panes.inert=true;
 assert.equal(find(label).getAttribute('aria-disabled'),'true');
 panes.inert=false;
 find(label).click();await tick();
 assert.equal(launches.length,2);
});

test('CLI launch commands remain disabled in safe mode and private tabs',async()=>{
 for(const safeMode of [true,false]){
  const {h,find,launches}=await modePalette({safeMode});
  find('New Shell tab').click();await tick();
  if(!safeMode)await h.click('#workspace-group-private-title');
  const button=find('Open agy CLI in new tab');
  assert.equal(button.getAttribute('aria-disabled'),'true');
  button.click();await tick();
  assert.equal(launches.length,1);
 }
});

test('new_tab_mode_palette_contract',async()=>{
 const {h,palette,find,launches,preferences}=await modePalette();
 const modes=['Shell','Block','Unified','Chat'];
 const actions=palette.shortcuts().filter(row=>modes.some(mode=>row.label==='New '+mode+' tab'));
 assert.deepEqual(actions,modes.map(name=>({label:'New '+name+' tab',id:'session:new_'+name.toLowerCase(),keys:[]})));
 for(const name of modes){
  const button=find('New '+name+' tab');
  assert.equal(button.getAttribute('aria-disabled'),null);
  button.click();await tick();
  assert.equal(h.el('#active-pane').dataset.presentation,name==='Shell'?'terminal':name.toLowerCase());
 }
 await h.click('#new-local-tab');
 assert.equal(h.el('#active-pane').dataset.presentation,'unified');
 assert.equal(preferences.get('aether.startup'),'chat');
 assert.equal(preferences.get('aether.new-tab-view'),'unified');
 assert.deepEqual(launches,[[null,false],[1,true],[2,true],[3,true],[4,true]]);
});

test('explicit integrated tab commands explain unavailable modes and never substitute a shell',async()=>{
 for(const settings of [{safeMode:true},{jshAvailable:false}]){
  const {find,launches}=await modePalette(settings);
  for(const name of ['Block','Unified','Chat']){
   const button=find('New '+name+' tab');
   assert.equal(button.getAttribute('aria-disabled'),'true');
   assert.match(button.children[0].children[0].textContent,settings.safeMode?/safe mode/:/jsh/);
   button.click();
  }
  assert.deepEqual(launches,[]);
  find('New Shell tab').click();await tick();
  assert.deepEqual(launches,[[null,false]]);
 }
});

test('the first history snapshot is positioned before WebKit delivers its first resize',()=>{
 const h=harness(async()=>null);
 h.click('#show-history');
 assert.equal(h.el('#terminal-history').open,true);
 const {style}=h.el('#terminal-content');
 assert.equal(style['--center-left'],'240px');
 assert.equal(style['--center-top'],'44px');
 assert.equal(style['--center-width'],'760px');
 assert.equal(style['--center-height'],'646px');
 assert.equal(style['--toolbar-height'],'37px');
});

test('native Codex feedback is transient and scoped to the active terminal',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let epoch=0;
 const h=harness(async name=>name==='open_shell'?++epoch:null);
 const session='1'.padStart(32,'0');
 const notice=h.el('#codex-preview-notice');
 await h.click('#open');await tick();
 const status=h.el('#status').textContent;
 h.shellNotice({session,preview:'Code copied.'});
 assert.equal(notice.textContent,'Code copied.');
 assert.equal(h.el('#status').textContent,status);
 t.mock.timers.tick(1500);
 const help='e Edit · y Link · x Quote · r Code · v Actions · t Tree · s Files · b Blame · d Diff';
 h.shellNotice({session,preview:help});
 h.shellNotice({session:'other',preview:'Unrelated status'});
 t.mock.timers.tick(4000);
 assert.equal(notice.textContent,help);
 t.mock.timers.tick(8000);
 assert.equal(notice.textContent,'');
 h.shellNotice({session,preview:help});
 await h.click('#close');
 await h.click('#open');await tick();
 assert.equal(notice.textContent,'');
 h.shellNotice({session,preview:'Late feedback'});
 assert.equal(notice.textContent,'');
});

test('Codex path waits clear only their own active attachment and preserve other feedback',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 let epoch=0;
 const h=harness(async name=>name==='open_shell'?++epoch:null);
 const session='1'.padStart(32,'0');
 const notice=h.el('#codex-preview-notice');
 await h.click('#open');await tick();
 const waiting={session,epoch:1,generation:1,wait_id:1,preview:'Waiting for Codex…'};
 h.shellNotice({...waiting,generation:2});
 h.shellNotice({...waiting,epoch:2});
 assert.equal(notice.textContent,'');
 h.shellNotice(waiting);
 assert.equal(notice.textContent,waiting.preview);
 h.shellNotice({...waiting,preview:''});
 assert.equal(notice.textContent,'');
 h.shellNotice(waiting);
 h.shellNotice({...waiting,wait_id:2});
 h.shellNotice({...waiting,preview:''});
 assert.equal(notice.textContent,waiting.preview);
 h.shellNotice({session,preview:'Path verification failed.'});
 h.shellNotice({...waiting,wait_id:2,preview:''});
 t.mock.timers.tick(2100);
 h.shellNotice({...waiting,wait_id:3});
 assert.equal(notice.textContent,'Path verification failed.');
 t.mock.timers.tick(300);
 assert.equal(notice.textContent,'');
 h.shellNotice(waiting);
 await h.click('#close');
 await h.click('#open');await tick();
 assert.equal(notice.textContent,'');
 h.shellNotice(waiting);
 assert.equal(notice.textContent,'');
});

test('history Escape returns to the opening pane except during composition or after owner changes',async()=>{
 let epoch=0;
 const h=harness(async(name)=>name==='open_shell'?++epoch:null);
 const panel=h.el('#terminal-history'),ime=h.el('#ime-input');
 panel.querySelector=()=>h.el('#history-find-query');
 panel.scrollIntoView=()=>{};
 h.el('#history-refresh').click=()=>{};
 let focused=0;
 ime.focus=()=>{focused++;};
 function escape(extra={}){
  const event={key:'Escape',preventDefault(){this.defaultPrevented=true;},...extra};
  panel.handlers.keydown(event);
  return event.defaultPrevented;
 }
 await h.click('#open');await tick();
 h.click('#show-history');
 const before=focused;
 assert.equal(escape({isComposing:true}),undefined);
 assert.equal(panel.open,true);
 assert.equal(focused,before);
 assert.equal(escape(),true);
 assert.equal(panel.open,false);
 assert.equal(focused,before+1);

 h.click('#show-history');
 await h.click('#close');
 await h.click('#open');await tick();
 const newPaneFocus=focused;
 assert.equal(panel.open,false,'changing the attachment dismisses the previous history panel');
 assert.equal(escape(),undefined,'a closed history panel cannot intercept Escape');
 assert.equal(focused,newPaneFocus,'the old history surface must not redirect the new pane');
});

test('terminal Find keeps candidate Escape and Enter in the field, then suppresses held keys after focus returns',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const searches=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='search_local_history'){
   searches.push(args.search.query);
   return {kind:'end',epoch:1,id:args.search.id,found:0,complete:true};
  }
 });
 await h.click('#open');await tick();
 const panel=h.el('#terminal-history'),form=h.el('#history-find-form'),query=h.el('#history-find-query');
 form.hidden=false;
 const down=(key,extra={})=>{
  const event={key,code:key,target:query,preventDefault(){this.defaultPrevented=true;},...extra};
  h.keydown(event);
  if(panel.open){
   form.handlers.keydown(event);
   panel.handlers.keydown(event);
  }
  return event.defaultPrevented;
 };
 const open=()=>h.keydown({key:'F',ctrlKey:true,shiftKey:true,target:{closest:()=>true},preventDefault(){}});
 open();
 query.value='日志';query.handlers.input();
 query.handlers.compositionstart();
 query.handlers.compositionend({data:''});
 down('Escape');
 assert.equal(panel.open,true);
 query.handlers.keyup({key:'Escape'});h.keyup({key:'Escape',code:'Escape'});
 query.handlers.compositionstart();
 query.handlers.compositionend({data:''});
 down('Enter',{shiftKey:true});
 h.keyup({key:'Shift',code:'ShiftLeft'});
 t.mock.timers.tick(200);
 assert.equal(down('Enter',{repeat:false}),true);
 assert.deepEqual(searches,[]);
 h.keyup({key:'Enter',code:'Enter'});
 down('Enter');h.keyup({key:'Enter',code:'Enter'});
 await tick();
 assert.deepEqual(searches,['日志']);
 down('F3',{shiftKey:true});
 await tick();
 h.keyup({key:'Shift',code:'ShiftLeft'});
 down('F3',{repeat:false});
 h.keyup({key:'F3',code:'F3'});
 assert.deepEqual(searches,['日志','日志'],'releasing Shift must not reverse the same F3 step');
 down('Escape',{code:'Unidentified'});
 assert.equal(panel.open,false);
 const target=h.el('#ime-input');
 assert.equal(down('Escape',{target,code:'Unidentified',repeat:true}),true);
 h.keyup({key:'Escape',code:'Unidentified'});
 assert.equal(down('Escape',{target,code:'Unidentified'}),undefined);
});

test('held tool keys cannot edit a live prompt or Send line after a focus transfer',async()=>{
 const sent=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='key_event_shell')sent.push(args.event.name);
 });
 await h.click('#open');await tick();
 const query=h.el('#history-find-query'),output=h.el('#history-output'),filter=h.el('#terminal-filter');
 const canvas=h.el('canvas'),line=h.el('#input');
 for(const field of [query,filter])field.closest=selector=>selector.includes('input')?field:null;
 output.closest=selector=>selector.includes('#terminal-history')?h.el('#terminal-history'):null;
 const down=(target,key,code,repeat=false,extra={})=>{
  const event={key,code,repeat,target,currentTarget:target,preventDefault(){this.defaultPrevented=true;},...extra};
  h.keydown(event);
  if(target===canvas)canvas.handlers.keydown(event);
  return !!event.defaultPrevented;
 };
 for(const [key,code] of [['Backspace','Backspace'],['Delete','Unidentified'],['ArrowUp','ArrowUp'],
     ['PageDown','PageDown'],['a','KeyA'],[' ','Space'],['Tab','Tab']]){
  assert.equal(down(key==='Backspace'?filter:query,key,code,key==='PageDown'),false);
  assert.equal(down(query,key,code,true),false);
  assert.equal(down(output,key,code,true),false);
  assert.equal(down(line,key,code,true),true);
  assert.equal(down(h.el('#ime-input'),key,code,true),true);
  assert.equal(down(canvas,key,code,true),true);
  await tick();assert.deepEqual(sent,[]);
  h.keyup({key,code,target:line});
  assert.equal(down(line,key,code),false);
  h.keyup({key,code,target:line});
  down(canvas,key,code);await tick();
  assert.deepEqual(sent.splice(0),[key]);
  h.keyup({key,code,target:canvas});
 }
 const ime=h.el('#ime-input');
 for(const [source,target] of [[line,ime],[ime,line]]){
  assert.equal(down(source,'Backspace','Backspace'),false);
  assert.equal(down(source,'Backspace','Backspace',true),false);
  assert.equal(down(target,'Backspace','Backspace',true),true);
  h.keyup({key:'Backspace',code:'Backspace',target});
  assert.equal(down(target,'Backspace','Backspace'),false);
  h.keyup({key:'Backspace',code:'Backspace',target});
 }
 down(ime,'a','KeyA');
 down(canvas,'a','KeyA',true);
 await tick();assert.deepEqual(sent.splice(0),['a']);
 h.keyup({key:'a',code:'KeyA',target:canvas});
 down(query,'Backspace','Backspace',false,{ctrlKey:true});
 h.keyup({key:'Control',code:'ControlLeft',target:query});
 assert.equal(down(canvas,'Backspace','Backspace'),true);
 assert.equal(down(line,'Backspace','Backspace',true),true);
 h.keyup({key:'Backspace',code:'Backspace',target:line});
 for(const extra of [{isComposing:true},{keyCode:229},{getModifierState:name=>name==='AltGraph'}]){
  assert.equal(down(query,'a','KeyA',false,extra),false);
  assert.equal(down(line,'a','KeyA',true),false);
 }
 down(query,'a','KeyA');
 h.windowFocus(false);h.windowFocus(true);
 assert.equal(down(line,'a','KeyA',true),false);
});

test('releasing Control first cannot type a held Find option or replace the selected query',async()=>{
 const h=harness(async name=>name==='open_shell'?1:null);
 await h.click('#open');await tick();
 const panel=h.el('#terminal-history'),form=h.el('#history-find-form'),query=h.el('#history-find-query');
 form.hidden=false;
 h.keydown({key:'F',ctrlKey:true,shiftKey:true,target:{closest:()=>true},preventDefault(){}});
 h.keyup({key:'F'});
 query.value='日志';query.handlers.input();
 query.select=()=>{};
 for(const key of ['i','r','w','f']){
  const code='Key'+key.toUpperCase();
  const press=(ctrlKey,repeat=false)=>{
   const event={key,code,target:query,ctrlKey,repeat,preventDefault(){this.defaultPrevented=true;}};
   h.keydown(event);
   form.handlers.keydown(event);
   panel.handlers.keydown(event);
   return event.defaultPrevented;
  };
  assert.equal(press(true),true,key);
  h.keyup({key:'Control',code:'ControlLeft'});
  assert.equal(press(false),true,key);
  assert.equal(press(false,true),true,key);
  h.keyup({key,code});
  assert.equal(press(false),undefined,key);
 }
});

test('reopening terminal Find selects the last query for replacement without disturbing an active edit',async()=>{
 const h=harness(async name=>name==='open_shell'?1:null);
 await h.click('#open');await tick();
 const panel=h.el('#terminal-history'),query=h.el('#history-find-query');
 h.el('#history-find-form').hidden=false;
 const find=()=>h.keydown({key:'F',ctrlKey:true,shiftKey:true,target:{closest:()=>true},preventDefault(){}});
 let selected=0;
 query.select=()=>selected++;
 find();
 query.value='日志';query.handlers.input();
 panel.handlers.keydown({key:'Escape',preventDefault(){}});
 find();
 assert.equal(selected,1);
 assert.equal(query.value,'日志');
 h.focus('#history-find-query');
 find();
 assert.equal(selected,1);
});

test('history keyboard search dismisses a covering inspector but preserves a docked or focused one',async()=>{
 const h=harness(async name=>name==='open_shell'?1:null);
 const panel=h.el('#terminal-history'),query=h.el('#history-find-query'),inspector=h.el('#session-tools');
 const actions=h.el('#history-actions'),placement=[];
 actions.parentElement={append:node=>placement.push(['bottom',node]),prepend:node=>placement.push(['top',node])};
 const content=h.el('#terminal-content');
 inspector.hasAttribute=name=>name==='data-docked';
 panel.contains=target=>target===query;
 panel.querySelector=()=>query;
 panel.scrollIntoView=()=>{};
 h.el('#history-refresh').click=()=>{};
 await h.click('#open');await tick();
 h.el('#history-find-form').hidden=false;
 const resize=width=>{content.clientWidth=width;h.displayScale(1);};
 const find=()=>h.keydown({key:'F',ctrlKey:true,shiftKey:true,target:{closest:()=>true},preventDefault(){}});
 inspector.open=true;
 resize(1120);
 find();
 assert.equal(panel.open,true);
 assert.deepEqual(placement.at(-1),['bottom',actions]);
 assert.equal(inspector.open,true,'wide dock has room for both surfaces');
 h.focus('#history-find-query');
 resize(620);
 assert.equal(inspector.open,false,'narrowing the pane cannot conceal a focused search');
 inspector.open=true;
 h.focus('#input');
 resize(590);
 assert.equal(inspector.open,true,'an active inspector keeps its own focus');
 panel.scrollTop=220;
 find();
 assert.equal(panel.scrollTop,0);
 assert.equal(inspector.open,false);
 assert.equal(panel.open,true);
 h.click('#show-history');
 assert.deepEqual(placement.at(-1),['top',actions]);
});

test('workspace shortcut close restores only the terminal that opened its tool panel',async()=>{
 let epoch=0,focused=0;
 const h=harness(async name=>name==='open_shell'?++epoch:null);
 const panel=h.el('#terminal-tools');
 panel.querySelector=()=>h.el('#tool-summary');
 panel.scrollIntoView=()=>{};
 h.el('#ime-input').focus=()=>focused++;

 await h.click('#open');await tick();
 h.click('#show-workspace-tools');
 const old=focused;
 h.click('#show-workspace-tools');
 assert.equal(panel.open,false);
 assert.equal(focused,old+1);

 h.click('#show-workspace-tools');
 await h.click('#close');
 await h.click('#open');await tick();
 const current=focused;
 h.click('#show-workspace-tools');
 assert.equal(panel.open,false);
 assert.equal(focused,current);
});

test('Find uses the active pane without scrolling and History keeps its own full panel',async()=>{
 const h=harness(async name=>name==='open_shell'?1:null);
 const history=h.el('#terminal-history'),pane=h.el('#active-pane'),dock=h.el('#terminal-history-dock');
 const query=h.el('#history-find-query'),ime=h.el('#ime-input');
 const placement=[],focused=[];
 let pageScrolls=0;
 history.querySelector=()=>query;
 history.scrollIntoView=()=>pageScrolls++;
 h.el('#history-refresh').click=()=>{};
 pane.append=node=>placement.push(['pane',node]);
 dock.append=node=>placement.push(['dock',node]);
 query.focus=options=>focused.push(['query',options?.preventScroll]);
 ime.focus=options=>focused.push(['pty',options?.preventScroll]);

 await h.click('#open');await tick();
 h.el('#history-find-form').hidden=false;
 const find=()=>h.keydown({key:'F',ctrlKey:true,shiftKey:true,target:{closest:()=>true},preventDefault(){}});
 const close=()=>history.handlers.keydown({key:'Escape',preventDefault(){}});
 find();
 assert.equal(history.open,true);
 assert.deepEqual(placement.at(-1),['pane',history]);
 assert.deepEqual(focused.at(-1),['query',true]);
 assert.equal(pageScrolls,0);
 close();
 assert.equal(history.open,false);
 assert.deepEqual(placement.at(-1),['dock',history]);
 assert.deepEqual(focused.at(-1),['pty',true]);
 assert.equal(pageScrolls,0);

 find();
 h.click('#show-history');
 assert.deepEqual(placement.at(-1),['dock',history]);
 assert.equal(history.open,true);
 assert.equal(pageScrolls,0);
 close();

 find();
 await h.click('#close');
 assert.equal(history.open,false,'the old search must close on detach');
 assert.deepEqual(placement.at(-1),['dock',history]);
});

for(const acknowledged of [false,true])test(`auto-fit restores painted size ${acknowledged?'after':'before'} the smaller resize acknowledgement`,async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const baseline={...raw,session:owner.session};
 let firstFrame=baseline;
 const original=[baseline.rows.length,baseline.cols];
 const smaller=[original[0]-1,original[1]-1];
 const outstanding=deferred(),resizes=[];
 let observeFit;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return owner;
  if(name==='poll_shell'){
   const next=firstFrame;firstFrame=null;
   return next;
  }
  if(name==='resize_shell'){
   resizes.push([args.rows,args.cols]);
   if(resizes.length===1)return outstanding.promise;
   return null;
  }
  return null;
 },undefined,undefined,undefined,undefined,undefined,{
  ResizeObserver:class{constructor(fn){observeFit=fn}observe(){}},
  getComputedStyle:()=>({}),
 });
 const viewport=h.el('#active-pane .viewport');
 let [rows,cols]=original;
 viewport.getBoundingClientRect=()=>({height:rows*24,width:cols*12});
 viewport.offsetWidth=viewport.clientWidth=0;
 const fit=h.el('#fit-size');
 fit.checked=false;
 await h.click('#open');await tick();
 fit.checked=true;fit.handlers.change();
 assert.deepEqual(resizes,[],'settled paint should not send redundant IPC');
 [rows,cols]=smaller;observeFit();await tick();
 assert.deepEqual(resizes,[smaller]);
 if(acknowledged){
   // No new frame has arrived even though the PTY accepted the smaller grid.
   outstanding.resolve();await tick();await tick();
 }
 [rows,cols]=original;observeFit();
 if(!acknowledged){
   assert.deepEqual(resizes,[smaller],'one IPC at a time');
   outstanding.resolve();
 }
 await tick();await tick();
 assert.deepEqual(resizes,[smaller,original],'restored viewport must become the final size');
 observeFit();await tick();
 assert.deepEqual(resizes,[smaller,original],'unchanged sizes stay coalesced');
});

test('local terminal focus follows the viewport, IME, window and document visibility',async()=>{
 const shell={session:'a'.repeat(32),epoch:1,generation:1};
 const signals=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return shell;
  if(name==='poll_shell')return null;
  if(name==='focus_shell'){
   signals.push([args.owner.generation,args.focused]);
   if(!args.focused)throw Error('focus report unavailable');
   return true;
  }
  throw Error('unexpected local IPC '+name);
 });
 await h.click('#open');
 h.focus('canvas');await tick();
 h.focus('#ime-input');await tick();
 h.windowFocus(false);h.windowFocus(false);await tick();
 h.windowFocus(true);await tick();
 h.visibility(true);await tick();
 h.visibility(false);await tick();
 h.focus('#input');await tick();
 assert.deepEqual(signals,[[1,true],[1,false],[1,true],[1,false],[1,true],[1,false]]);
 assert.equal(h.el('#input').disabled,false);
});

test('opening and restoring shells respect focus claimed while the first shell is pending',async()=>{
 for(const action of ['#open','#restore-local-layout']){
  for(const destination of [action,'body','#library-query','modal','blur','hidden','inactive']){
   const receipt=deferred(),storage=layoutStorage({tabs:[plainLocalTab],active:0,split:false});
   const h=harness(async name=>name==='list_local_shells'?[]:name==='open_shell'?receipt.promise:null,
    undefined,undefined,undefined,storage,testChannel());
   let focuses=0;
   h.el('#ime-input').focus=()=>focuses++;
   h.focus(action);
   const opening=h.click(action);
   await tick();
   if(destination==='blur')h.windowFocus(false);
   else if(destination==='hidden')h.visibility(true);
   else if(destination==='inactive')h.el('#terminal-content').ownerDocument.hasFocus=()=>false;
   else if(destination==='modal')h.el('dialog:modal').showModal();
   else h.focus(destination);
   receipt.resolve(1);
   await opening;
   assert.equal(h.el('#input').disabled,false);
   assert.equal(focuses,destination===action||destination==='body'?1:0,action+' '+destination);
  }
 }
});

test('automatic block startup can prepare input before the first window focus without overriding a blur or search',async()=>{
 for(const scenario of ['initial','blur','hidden','search','late search']){
  const receipt=deferred();
  const h=harness(async name=>name==='open_shell'?receipt.promise:null,undefined,undefined,undefined,{},testChannel(),{
   initializeStartup:({open})=>open(shellConfiguration('block'),{startupTyping:false}),
  });
  let focuses=0;
  h.el('#ime-input').focus=()=>focuses++;
  h.el('#terminal-content').ownerDocument.hasFocus=()=>scenario==='search';
  h.focus(scenario==='search'?'#library-query':'body');
  await tick();
  if(scenario==='blur')h.windowFocus(false);
  if(scenario==='hidden')h.visibility(true);
  if(scenario==='late search')h.focus('#library-query');
  receipt.resolve(1);
  await tick();
  assert.equal(h.el('#input').disabled,false);
  assert.equal(focuses,scenario==='initial'?1:0,scenario);
 }
});

test('a failed tab close restores lost WebKit focus without stealing a new focus target',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 for(const destination of ['body','#history-find-query']){
  let restores=0;
  const h=harness(async name=>{
   if(name==='open_shell')return raw.epoch;
   if(name==='poll_shell')return raw;
   if(name==='prepare_workspace_group_close'){
    h.focus(destination);
    throw Error('Close inspection changed.');
   }
   return null;
  });
  await h.click('#open');
  h.el('#ime-input').focus=()=>{restores++;h.focus('#ime-input');};
  h.focus('#terminal-close-tab');
  await h.click('#workspace-group-close');
  assert.match(h.el('#status').textContent,/Close inspection changed/);
  assert.equal(h.el('#terminal-close-tab').disabled,false);
  assert.equal(restores,destination==='body'?1:0);
 }
});

test('a rejected group close can return to its sidebar tab without overriding a new target',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 for(const destination of ['body','#history-find-query']){
  const h=harness(async name=>{
   if(name==='open_shell')return raw.epoch;
   if(name==='poll_shell')return raw;
   if(name==='prepare_workspace_group_close'){
    h.focus(destination);
    throw Error('Close inspection changed.');
   }
   return null;
  });
  await h.click('#open');
  const list=h.el('#workspace-group-tab-list'),tab=list.options[0],doc=list.ownerDocument;
  tab.focus=()=>{doc.activeElement=tab;};
  tab.focus();
  await h.click('#workspace-group-close');
  assert.match(h.el('#status').textContent,/Close inspection changed/);
  assert.equal(doc.activeElement,destination==='body'?tab:h.el(destination));
 }
});

test('terminal IME input and preedit follow enlarged cells without rewriting an unchanged position',async()=>{
 const snapshot=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let frame={...snapshot,cursor_row:4,cursor_col:12};
 const h=harness(async(name)=>{
  if(name==='open_shell')return snapshot.epoch;
  if(name==='poll_shell'){const update=frame;frame=null;return update;}
  return null;
 },undefined,undefined,undefined,{},undefined,{CELL_WIDTH:22,CELL_HEIGHT:43});
 const layers=['#ime-input','#terminal-preedit'].map(selector=>h.el(selector));
 const writes=[];
 for(const layer of layers){
  layer.style=new Proxy(layer.style,{
   set(target,key,value){writes.push([key,value]);return Reflect.set(target,key,value);}
  });
 }
 const positions=()=>layers.map(({style:{left,top}})=>[left,top]);
 await h.click('#open');
 assert.deepEqual(positions(),[['264px','172px'],['264px','172px']]);
 writes.length=0;

 frame={...snapshot,revision:snapshot.revision+1,cursor_row:4,cursor_col:12};
 await h.timers.values().next().value();
 assert.deepEqual(writes,[]);

 frame={...snapshot,revision:snapshot.revision+2,cursor_row:6,cursor_col:12};
 await h.timers.values().next().value();
 assert.deepEqual(positions(),[['264px','258px'],['264px','258px']]);
 assert.deepEqual(writes,[['top','258px'],['top','258px']]);
});

test('terminal IME refreshes a moved alternate caret without polling idle or unfocused cells',async()=>{
 const snapshot=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const requests=[];
 let frame=snapshot,revision=frame.revision;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return snapshot.epoch;
  if(name==='poll_shell')return frame;
  if(name==='refresh_terminal_ime_geometry'&&!args.retire)requests.push(args.request);
  return null;
 });
 await h.click('#open');
 h.focus('#ime-input');
 const field=h.el('#ime-input'),caret=[];
 const selection={isCollapsed:true,rangeCount:1,anchorNode:{childNodes:[field]},anchorOffset:0,
  removeAllRanges:()=>caret.push('reset')};
 field.ownerDocument={activeElement:field,getSelection:()=>selection};
 field.setSelectionRange=(...args)=>caret.push(args);
 h.el('#terminal-preedit').hidden=true;
 const poll=async(cursor_col,screen='alternate',cursor_visible=true)=>{
  frame={...snapshot,screen,cursor_col,cursor_visible,revision:++revision};
  await h.timers.values().next().value();
  await tick();
 };
 await poll(12);
 assert.equal(requests.length,1);
 assert.deepEqual(caret,['reset',[0,0]]);
 await poll(12);
 assert.equal(requests.length,1);
 selection.isCollapsed=false;
 await poll(14);
 assert.equal(requests.length,2);
 assert.deepEqual(caret,['reset',[0,0]]);
 selection.isCollapsed=true;
 await poll(15,'alternate',false);
 assert.equal(requests.length,2);
 await poll(15);
 assert.equal(requests.length,3);
 await poll(15);
 assert.equal(requests.length,3);
 h.focus('#input');
 await poll(16);
 h.focus('#ime-input');
 await poll(18,'primary');
 assert.equal(requests.length,3);
 assert.deepEqual(caret,['reset',[0,0],'reset',[0,0]]);
});

test('font repaint anchors both axes of the fixed grid without scrolling a fitted grid',async()=>{
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let applyFont;
 const h=harness(async(name)=>{
  if(name==='open_shell')return frame.epoch;
  if(name==='poll_shell')return frame;
  return null;
 },undefined,undefined,undefined,{},undefined,{
  installAppearance(_document,_invoke,apply){applyFont=apply;},
  configureTerminalFont(_document,preferences){return preferences;},
  repaintTerminalSurface(){},
  Event:class Event {},
 });
 const viewport=h.el('#active-pane .viewport'),moves=[];
 viewport.scrollTo=(left,top)=>moves.push([left,top]);
 h.el('#fit-size').checked=false;
 await h.click('#open');
 Object.assign(viewport,{scrollLeft:567,scrollTop:370});
 applyFont({family:'monospace',size:19,width:13,height:26});
 assert.deepEqual(moves,[[614,401]]);
 h.el('#fit-size').checked=true;
 applyFont({family:'monospace',size:20,width:14,height:27});
 assert.equal(moves.length,1);
});

test('committing a live drag returns the copy shortcut to the terminal without changing a command draft',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 for(const readOnly of [false,true]){
  const copies=[],moves=[];
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return raw.epoch;
   if(name==='poll_shell')return raw;
   if(name==='copy_terminal_text')copies.push(args.text);
   return null;
  },({epoch})=>({...channelHealth(epoch),exited:readOnly}),undefined,undefined,{},undefined,{mouseCanvas:true});
  await h.click('#open');
  const target=readOnly?'canvas':'#ime-input';
  const terminal=h.el(target),draft=h.el('#input');
  terminal.focus=options=>{moves.push(options?.preventScroll);h.focus(target);};
  terminal.closest=selectors=>selectors.includes('#terminal-stage')||(!readOnly&&selectors.includes('textarea'))?terminal:null;
  draft.value='keep this draft';h.focus('#input');

  h.pointer('pointerdown');
  h.pointer('pointermove',{clientX:55});
  h.pointer('pointercancel');
  assert.deepEqual(moves,[]);
  assert.equal(h.el('#copy-selection').disabled,true);

  h.pointer('pointerdown');
  h.pointer('pointermove',{clientX:55});
  assert.deepEqual(moves,[]);
  h.pointer('pointerup',{clientX:55});
  assert.deepEqual(moves,[true]);
  let handled=false;
  h.keydown({target:terminal,key:'C',code:'KeyC',ctrlKey:true,shiftKey:true,preventDefault(){handled=true;}});
  await tick();
  assert.equal(handled,true);
  assert.deepEqual(copies,['Tauri ']);
  assert.equal(draft.value,'keep this draft');
 }
});

test('focus queued before detach cannot reach a stale or read-only attachment',async()=>{
 const shell={session:'a'.repeat(32),epoch:1,generation:1};
 const reattached={...shell,generation:3};
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const running=deferred(),signals=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return shell;
  if(name==='poll_shell'||name==='detach_shell'||name==='ack_shell')return null;
  if(name==='attach_shell')return {owner:reattached,frame:{...frame,session:shell.session}};
  if(name==='focus_shell'){
   signals.push([args.owner.generation,args.focused]);
   return running.promise;
  }
  throw Error('unexpected local IPC '+name);
 });
 await h.click('#open');
 h.focus('canvas');await tick();
 h.windowFocus(false);await tick();
 await h.click('#detach');
 await h.click('#attach');
 h.windowFocus(true);h.focus('#ime-input');
 running.resolve(true);await tick();
 assert.deepEqual(signals,[[1,true]]);
 assert.equal(h.el('#input').disabled,true);
});

test('SSH focus requires an explicit capability for each writable attachment',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1};
 const recovered={...first,generation:2},readonly={...first,generation:4};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),session:first.session,epoch:1};
 const signals=[];
 let advertised;
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return first;
  if(action.operation==='attach')return {owner:readonly,frame};
  const command=action.command;
  switch(command.kind){
   case 'poll':case 'ack':case 'detach':return null;
   case 'status':return {...channelHealth(command.owner.epoch),focus_reporting:advertised};
   case 'recover':return {owner:recovered,frame,input_allowed:true};
   case 'focus':signals.push([command.owner.generation,command.focused]);return true;
   default:throw Error(command.kind);
  }
 });
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 h.focus('canvas');await tick();
 assert.deepEqual(signals,[]);
 advertised='true';await [...h.timers.values()][0]();await tick();
 assert.deepEqual(signals,[]);
 advertised=true;await [...h.timers.values()][0]();await tick();
 h.windowFocus(false);await tick();
 h.windowFocus(true);await tick();
 assert.deepEqual(signals,[[1,true],[1,false],[1,true]]);
 advertised=undefined;await h.click('#recover');await tick();
 assert.deepEqual(signals,[[1,true],[1,false],[1,true]]);
 advertised=true;await [...h.timers.values()][0]();await tick();
 assert.deepEqual(signals,[[1,true],[1,false],[1,true],[2,true]]);
 await h.click('#detach');await h.click('#attach');
 h.focus('#ime-input');await tick();
 assert.deepEqual(signals,[[1,true],[1,false],[1,true],[2,true]]);
 assert.equal(h.el('#input').disabled,true);
});

test('SSH Codex copies visible wide glyphs locally and only forwards completed clicks',async()=>{
 const owner={session:'b'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const row=raw.rows[0];
 for(const [i,text] of ['中','文'].entries()){
  row[2*i]={...row[2*i],text,width:2};
  row[2*i+1]={...row[2*i+1],text:' ',width:0};
 }
 const reports=[],copies=[],keys=[],pastes=[];
 let receive;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return owner;
  if(name==='subscribe_local_shell')receive=args.stream.onmessage;
  if(name==='copy_terminal_text')copies.push(args.text);
  if(name==='mouse_shell')reports.push(args.report.kind);
  if(name==='key_event_shell')keys.push(args.event.name);
  if(name==='read_terminal_paste')return {kind:'text',text:copies.at(-1)};
  if(name==='paste_shell')pastes.push(args.text);
  return null;
 },undefined,undefined,undefined,{},testChannel(),{mouseCanvas:true});
 await h.click('#open');
 const deliver=async(n,local=false)=>{
  const revision=String(n),layout=String(raw.layout);
  const frame=JSON.parse(channelSnapshot({...raw,session:owner.session,revision}));
  frame.stamp.screen='alternate';
  await receive({owner,kind:'update',sequence:revision,frame:JSON.stringify(frame),
   status:{...channelHealth(1),fullscreen_codex:local,codex_image_generation:'3',
    mouse:{revision,layout,generation:2,tracking:'drag'}}});
 };
 const mouse=(name,col)=>h.pointer(name,{isTrusted:true,clientX:(col+.5)*600/raw.cols});
 const input=h.el('#ime-input');
 const key=async(key,ctrlKey=true,repeat=false)=>{
  input.handlers.keydown({key,ctrlKey,repeat,code:'Key'+key.toUpperCase(),currentTarget:input,target:input,preventDefault(){}});
  await tick();
 };
 await deliver(1);
 mouse('pointerdown',1);mouse('pointermove',3);mouse('pointerup',3);
 await tick();
 assert.deepEqual(copies,['中文']);
 assert.deepEqual(reports,[]);
 await key('c');
 await key('c',true,true);
 assert.deepEqual(copies,['中文','中文']);
 assert.deepEqual(keys,[]);
 await key('v');
 assert.deepEqual(pastes,['中文']);
 await key('c');
 assert.deepEqual(keys,['c'],'no selection leaves Ctrl+C with the foreground program');
 mouse('pointerdown',7);mouse('pointerup',7);await tick();
 assert.deepEqual(reports,['press','release']);
 mouse('pointerdown',2);mouse('pointermove',0);mouse('pointercancel',0);
 mouse('pointerdown',1);await deliver(2);mouse('pointerup',1);await tick();
 assert.deepEqual(copies,['中文','中文']);
 assert.deepEqual(reports,['press','release'],'do not click through a repaint or cancelled drag');
 await deliver(3,true);
 mouse('pointerdown',1);mouse('pointermove',3);mouse('pointerup',3);await tick();
 assert.deepEqual(reports.slice(2),['press','motion','release'],'local Codex keeps native selection');
 assert.equal(copies.length,2);
});

test('SSH mouse requires a negotiated writable owner and its matching visible frame',async()=>{
 const first={session:'b'.repeat(32),epoch:1,generation:1},readonly={...first,generation:3};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),session:first.session,epoch:1};
 const descriptor={layout:String(frame.layout),revision:String(frame.revision),generation:7,tracking:'drag'};
 const reports=[];
 let firstPoll=true,capability,mouse=descriptor;
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return first;
  if(action.operation==='attach')return {owner:readonly,frame};
  const command=action.command;
  switch(command.kind){
   case 'poll':if(firstPoll){firstPoll=false;return {kind:'snapshot',frame};}return null;
   case 'ack':case 'detach':return null;
   case 'status':return {...channelHealth(command.owner.epoch),mouse_reporting:capability,mouse};
   case 'mouse':reports.push(command);return true;
   default:throw Error(command.kind);
  }
 },undefined,undefined,()=>{}, {},undefined,{mouseCanvas:true});
 const poll=async()=>{await [...h.timers.values()][0]();await tick();};
 const click=async(extra)=>{h.pointer('pointerdown',extra);h.pointer('pointerup',extra);await tick();};
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 await click();assert.deepEqual(reports,[]);
 capability=true;mouse={...descriptor,revision:String(Number(descriptor.revision)+1)};
 await poll();await click();assert.deepEqual(reports,[]);
 mouse=descriptor;await poll();
 await click({shiftKey:true});assert.deepEqual(reports,[]);
 h.pointer('pointerdown');await tick();
 mouse=undefined;await poll();
 h.pointer('pointerup');await tick();
 assert.deepEqual(reports.map(({owner,report})=>[owner.generation,report.kind,report.layout,report.revision,report.generation,report.row,report.col]),[
  [1,'press',descriptor.layout,descriptor.revision,7,0,0],
  [1,'release',descriptor.layout,descriptor.revision,7,0,0],
 ]);
 await h.click('#detach');await h.click('#attach');
 mouse=descriptor;await poll();await click();
 assert.equal(reports.length,2);
 assert.equal(h.el('#input').disabled,true);
});

test('SSH alternate scroll uses a negotiated visible stamp and defers to mouse tracking',async()=>{
 const owner={session:'d'.repeat(32),epoch:1,generation:1};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),session:owner.session,epoch:1};
 const stamp={layout:String(frame.layout),revision:String(frame.revision),generation:8};
 const reports=[];
 let firstPoll=true,capability,alternate={...stamp},mouse;
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return owner;
  const command=action.command;
  switch(command.kind){
   case 'poll':if(firstPoll){firstPoll=false;return {kind:'snapshot',frame};}return null;
   case 'ack':return null;
   case 'status':return {...channelHealth(command.owner.epoch),mouse_reporting:capability,mouse,alternate_scroll:alternate};
   case 'mouse':reports.push(command);return true;
   default:throw Error(command.kind);
  }
 },undefined,undefined,()=>{}, {},undefined,{mouseCanvas:true});
 const poll=async()=>{await [...h.timers.values()][0]();await tick();};
 const wheel=async()=>{h.pointer('wheel',{deltaX:0,deltaY:-1,deltaMode:1});await tick();};
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 await wheel();assert.deepEqual(reports,[]);
 capability=true;alternate={...stamp,revision:String(Number(stamp.revision)+1)};
 await poll();await wheel();assert.deepEqual(reports,[]);
 alternate=stamp;await poll();
 h.pointer('pointerdown');h.pointer('pointerup');await tick();
 assert.deepEqual(reports,[]);
 await wheel();
 assert.deepEqual(reports.map(({owner,report})=>[owner.generation,report.kind,report.revision,report.generation]),[
  [1,'wheel_up',stamp.revision,8],
 ]);
 mouse={...stamp,generation:9,tracking:'button'};
 await poll();h.pointer('pointerdown');h.pointer('pointerup');await tick();
 assert.deepEqual(reports.map(({report})=>[report.kind,report.generation]),[
  ['wheel_up',8],['press',9],['release',9],
 ]);
});

test('terminal Chat sends each displayed prompt at most once while preserving normal input',async()=>{
 const submissions=[];
 const prompt=value=>({surface:'prompt',prompt:value,newest_completed:null});
 let chat=prompt('1');
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='poll_shell')return null;
  if(name==='local_command_blocks')return {owner:args.owner,enabled:true,blocks:[],bookmarked:[]};
  if(name==='submit_local_chat'){
   const pending=deferred();submissions.push({prompt:args.prompt,...pending});return pending.promise;
  }
  throw Error('unexpected IPC '+name);
 },({epoch})=>({...channelHealth(epoch),chat}));
 await h.click('#open-integrated');
 h.click('#terminal-chat-toggle');
 h.click('#terminal-chat-send');
 h.click('#terminal-chat-send');
 await tick();
 assert.deepEqual(submissions.map(entry=>entry.prompt),['1']);
 submissions[0].resolve(true);await tick();
 h.click('#terminal-chat-send');await tick();
 assert.equal(submissions.length,1);
 assert.equal(h.el('#terminal-chat-send').disabled,true);
 chat=prompt('2');
 await h.timers.values().next().value();
 h.click('#terminal-chat-send');await tick();
 assert.deepEqual(submissions.map(entry=>entry.prompt),['1','2']);
 submissions[1].resolve(false);await tick();
 assert.equal(h.el('#input').disabled,false);
 assert.match(h.el('#status').textContent,/shell prompt changed/);
});

test('unchanged shell status does not rewrite terminal Chat and workflow controls',async()=>{
 const chat={surface:'prompt',prompt:'1',newest_completed:null};
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='poll_shell')return null;
  if(name==='local_command_blocks')return {owner:args.owner,enabled:true,blocks:[],bookmarked:[]};
  throw Error('unexpected IPC '+name);
 },({epoch})=>({...channelHealth(epoch),chat}));
 await h.click('#open-integrated');
 const writes=[];
 for(const [selector,property] of [
  ['#terminal-chat-dock','hidden'],['#terminal-chat-send','hidden'],
  ['#terminal-chat-send','disabled'],['#workflows','disabled'],
 ]){
  const control=h.el(selector);
  let value=control[property];
  Object.defineProperty(control,property,{get:()=>value,set:next=>{value=next;writes.push(property);}});
 }
 const toggle=h.el('#terminal-chat-toggle');
 const setAttribute=toggle.setAttribute.bind(toggle);
 toggle.setAttribute=(key,value)=>{writes.push(key);setAttribute(key,value);};
 await h.timers.values().next().value();
 assert.deepEqual(writes,[]);
 h.click('#terminal-chat-toggle');
 assert.equal(toggle.getAttribute('aria-pressed'),'true');
 assert.equal(h.el('#terminal-chat-dock').hidden,false);
 assert.ok(writes.includes('aria-pressed'));
});

test('a local title restore reaches the directory service without a new frame',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let title=1,first=true;
 const seen=[];
 const h=harness(async name=>{
  if(name==='open_shell')return 1;
  if(name==='ack_shell')return null;
  if(name==='poll_shell'){
   if(!first)return null;
   first=false;
   return {...raw,epoch:1};
  }
  throw Error('unexpected IPC '+name);
 },({epoch})=>({...channelHealth(epoch),title_revision:title}),undefined,undefined,{},undefined,{
  installLayoutDirectories:()=>({request(){},titleChanged(owner,revision){seen.push([owner.epoch,revision]);}}),
 });
 await h.click('#open-integrated');
 const poll=async()=>{await h.timers.values().next().value();await tick();};
 await poll();
 assert.deepEqual(seen.at(-1),[1,1]);
 title=2;
 await poll();
 assert.deepEqual(seen.at(-1),[1,2]);
});

test('only the public foreground JVide title decorates the toolbar and window',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let directories,screen='primary',revision=raw.revision;
 const h=harness(async name=>{
  if(name==='open_shell')return 1;
  if(name==='ack_shell')return null;
  if(name==='poll_shell')return {...raw,epoch:1,screen,revision:++revision};
  throw Error('unexpected IPC '+name);
 },undefined,undefined,undefined,{},undefined,{
  Event,installLayoutDirectories:options=>{directories=options;return {request(){}};},
 });
 await h.click('#open');
 const poll=async()=>{await h.timers.values().next().value();await tick();};
 const label=h.el('#terminal-location'),doc=h.el('#terminal-panel').ownerDocument;
 // Reflect nested text on the harness output element just as the DOM does.
 let rendered;
 label.replaceChildren=row=>{
  rendered=row;
  const [brand,marker,divider,tail]=row.children;
  label.textContent=brand.textContent+marker.textContent+(tail?divider.textContent+filename().join(''):'');
 };
 const filename=()=>{
  const file=rendered.children[3].children[0];
  return file.children.length?file.children.map(part=>part.textContent):[file.textContent];
 };
 const report=title=>directories.onDirectories([{...directories.getTabs()[0],title,cwd:'/work'}]);
 await poll();
 report('JVide [SH*]');
 assert.equal(doc.title,'Aether');
 assert.equal(label.title,'Local · /work');
 report('JVide · 结算.py');
 assert.equal(doc.title,'Aether');
 screen='alternate';await poll();
 assert.equal(doc.title,'Aether · JVide · 结算.py');
 assert.equal(rendered.className,'editor-location');
 assert.deepEqual(filename(),['结算','.py']);
 assert.equal(label.getAttribute('aria-label'),'JVide · 结算.py');
 assert.equal(label.title,'JVide · 结算.py\nLocal · /work');
 for(const parts of [['cart.test','.py'],['订单数据','.py'],['e\u0301criture','.rs'],['LICENSE'],['notes.'],['说明.文本'],['notes.longextension']]){
  const name=parts.join('');
  report('JVide [E+] · '+name);
  assert.deepEqual(filename(),parts);
  assert.equal(rendered.children[3].children[0].dataset.extension,parts[1]?.length.toString());
  assert.equal(label.textContent,'JVide [E+] · '+name);
  assert.equal(label.getAttribute('aria-label'),'JVide · '+name+', Terminal error in this file · Unsaved changes here');
 }
 report('JVide [*] · 检查.py');
 assert.equal(rendered.children[1].className,'editor-marker');
 assert.equal(rendered.children[1].dataset.unsaved,'*');
 assert.equal(rendered.children[1].textContent,'[*] ');
 assert.deepEqual(filename(),['检查','.py']);
 assert.equal(label.getAttribute('aria-label'),'JVide · 检查.py, Unsaved changes in another file');
 assert.equal(label.title,'JVide [*] · 检查.py\nUnsaved changes in another file\nLocal · /work');
 assert.equal(doc.title,'Aether · JVide [*] · 检查.py');
 for(const [mark,meaning] of [['SH','Embedded shell'],['SH*','Embedded shell · Unsaved changes in a file']]){
  const title='JVide ['+mark+']';
  report(title);
  assert.equal(rendered.children.length,2);
  assert.equal(rendered.children[1].dataset.shell,mark);
  assert.equal(rendered.children[1].dataset.unsaved,mark==='SH*'?'SH*':undefined);
  assert.equal(rendered.children[1].dataset.diagnostic,undefined);
  assert.equal(label.textContent,title);
  assert.equal(label.getAttribute('aria-label'),'JVide · '+meaning);
  assert.equal(label.title,title+'\n'+meaning);
  assert.equal(doc.title,'Aether · '+title);
 }
 report('JVide · [SH*]');
 assert.equal(rendered.children[1].dataset.shell,undefined);
 assert.equal(rendered.children[1].dataset.unsaved,undefined);
 assert.equal(label.getAttribute('aria-label'),'JVide · [SH*]');
 const longName='结算'.repeat(18)+'-عربي.tsx';
 for(const [severity,issue] of [['W','Terminal warning in this file'],['E','Terminal error in this file']]){
  for(const [edit,change] of [['',''],['+','Unsaved changes here'],['*','Unsaved changes in another file']]){
   const mark=severity+edit,meaning=change?issue+' · '+change:issue;
   const title='JVide ['+mark+'] · '+longName;
   report(title);
   assert.equal(rendered.children[1].dataset.diagnostic,severity);
   assert.equal(rendered.children[1].dataset.unsaved,edit||undefined);
   assert.equal(rendered.children[1].textContent,'['+mark+'] ');
   assert.deepEqual(filename(),[longName.slice(0,-4),'.tsx']);
   assert.equal(label.getAttribute('aria-label'),'JVide · '+longName+', '+meaning);
   assert.equal(label.title,title+'\n'+meaning+'\nLocal · /work');
   assert.equal(doc.title,'Aether · '+title);
  }
 }
 report('JVide [RO] · '+longName);
 assert.equal(rendered.children[1].dataset.diagnostic,undefined);
 assert.equal(rendered.children[1].dataset.unsaved,undefined);
 assert.equal(rendered.children[1].textContent,'[RO] ');
 assert.deepEqual(filename(),[longName.slice(0,-4),'.tsx']);
 assert.equal(label.getAttribute('aria-label'),'JVide · '+longName+', Read-only file');
 assert.equal(label.title,'JVide [RO] · '+longName+'\nRead-only file\nLocal · /work');
 assert.equal(doc.title,'Aether · JVide [RO] · '+longName);
 report('JVide [+] · '+longName);
 assert.equal(rendered.children[1].textContent,'[+] ');
 assert.equal(rendered.children[1].dataset.unsaved,'+');
 assert.deepEqual(filename(),[longName.slice(0,-4),'.tsx']);
 assert.equal(label.getAttribute('aria-label'),'JVide · '+longName+', Unsaved changes in this file');
 assert.equal(label.title,'JVide [+] · '+longName+'\nUnsaved changes in this file\nLocal · /work');
 const same=rendered;
 await poll();
 assert.equal(rendered,same);
 const rtlName='ملف المشروع الطويل للاختبار.tsx';
 report('JVide [RO] · '+rtlName);
 assert.deepEqual(filename(),[rtlName.slice(0,-4),'.tsx']);
 assert.equal(label.getAttribute('aria-label'),'JVide · '+rtlName+', Read-only file');
 report('JVide [+] · 结算.py');
 assert.equal(label.textContent,'JVide [+] · 结算.py');
 assert.equal(doc.title,'Aether · JVide [+] · 结算.py');
 const tools=h.el('#terminal-tools');
 tools.dataset.center='workspace-api';
 tools.handlers['aether-center-change']();
 assert.equal(doc.title,'Aether');
 delete tools.dataset.center;
 tools.handlers['aether-center-change']();
 assert.equal(doc.title,'Aether · JVide [+] · 结算.py');
 await h.click('#workspace-group-private-title');
 assert.equal(label.title,'');assert.equal(label.hidden,true);
 assert.equal(label.getAttribute('aria-label'),null);
 assert.equal(doc.title,'Aether');
 for(const title of ['JVide [SH*]','JVide [W] · private.py','JVide [W*] · private.py']){
  report(title);
  assert.equal(doc.title,'Aether');
  assert.equal(label.title,'');
  assert.equal(label.getAttribute('aria-label'),null);
 }
 report('JVide · changed.py');
 assert.equal(doc.title,'Aether');
 await h.click('#workspace-group-private-title');
 assert.equal(doc.title,'Aether · JVide · changed.py');
 for(const name of ['[+] · name.py','[E] · name.py','[E+] · name.py']){
  report('JVide · '+name);
  assert.equal(rendered.children[1].textContent,'');
  assert.equal(rendered.children[1].dataset.diagnostic,undefined);
  assert.equal(rendered.children[1].dataset.unsaved,undefined);
  assert.equal(filename().join(''),name);
  assert.equal(label.getAttribute('aria-label'),'JVide · '+name);
 }
 report('JVide');
 assert.equal(label.title,'JVide\nLocal · /work');
 assert.equal(label.getAttribute('aria-label'),null);
 for(const invalid of ['other','JVide · .env','JVide [*] · .env','JVide · /full/path','JVide · bad\u200bname','JVide · '+'字'.repeat(49),
  'JVide [sh]','JVide [SH] · main.rs','JVide [SH*] /tmp','JVide [SH] ',' JVide [SH*]','JVide [SH**]','JVide [S\u202eH]','JVide [SH]\n',
  'JVide [e] · name','JVide [w] · name','JVide [EW] · name','JVide [W] [E] · name','JVide [E] · .env','JVide [W] · credentials',
  'JVide [W+] · .env','JVide [E*] · id_rsa','JVide [E+] · dir/file','JVide [W*] · hidden.key',
  'JVide [+E] · name','JVide [W+*] · name','JVide [E] [+] · name','JVide [W\u200b*] · name','JVide [w+] · name',
  'JVide [E] · dir/name','JVide [W] · cert.PEM ','JVide [E] · bad\u200bname','JVide [W] · '+'字'.repeat(49),
  'JVide [E] · bad\ufffc.rs','JVide [W] · bad\u{f0000}.py','JVide [E] · bad\ud800.txt',
  'JVide [ro] · name','JVide [RO] · .env','JVide [RO] · credentials','JVide [RO] · cert.PEM ','JVide [RO] · dir/name','JVide [RO] · bad\u200bname']){
  report(invalid);
  assert.equal(doc.title,'Aether');
  assert.equal(label.textContent,'Local · /work');
  assert.equal(label.getAttribute('aria-label'),null);
 }
 report('JVide · changed.py');
 screen='primary';await poll();
 assert.equal(doc.title,'Aether');assert.equal(label.title,'Local · /work');
 screen='alternate';await poll();
 assert.equal(doc.title,'Aether · JVide · changed.py');
 const form=h.el('#local-tab-rename');form.elements={title:{value:'',focus(){}}};
 h.click('#local-tab-rename-open');form.elements.title.value='JVide [E] · manual.py';form.handlers.submit({preventDefault(){}});
 for(const title of ['JVide [SH]','JVide [SH*]','JVide [+] · changed.py','JVide [W] · changed.py','JVide [E+] · changed.py']){
  report(title);
  assert.equal(doc.title,'Aether');assert.equal(label.textContent,'Local · /work');
  assert.equal(label.getAttribute('aria-label'),null);
 }
});

test('unchanged terminal geometry does not request another working-directory checkpoint',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let revision=raw.revision,end=0,checkpoints=0;
 const h=harness(async name=>{
  if(name==='open_shell')return 1;
  if(name==='ack_shell')return null;
  if(name==='poll_shell')return {...raw,epoch:1,revision:++revision,layout:raw.layout+end,
   cursor_row:0,rows:end?raw.rows.slice(0,-end):raw.rows};
  throw Error('unexpected IPC '+name);
 },undefined,undefined,undefined,{},undefined,{
  installLayoutDirectories:()=>({request(){checkpoints++;}}),
 });
 await h.click('#open-integrated');
 const poll=async()=>{await h.timers.values().next().value();await tick();};
 await poll();
 assert.match(h.el('#terminal-size').textContent,new RegExp(`× ${raw.rows.length}$`));
 const before=checkpoints;
 for(let frame=0;frame<12;frame++)await poll();
 assert.equal(checkpoints,before);
 end=1;await poll();
 assert.match(h.el('#terminal-size').textContent,new RegExp(`× ${raw.rows.length-1}$`));
 assert.equal(checkpoints,before+1);
});

function denseChannelRow(cells){
 const bytes=[],attributes=[];
 for(const [column,cell] of cells.entries()){
  bytes.push(...Buffer.from(cell.foreground.slice(1),'hex'),...Buffer.from(cell.background.slice(1),'hex'),
    cell.style,cell.width,cell.text.length);
  const {underline,underline_color,hyperlink_id}=cell;
  if(underline||underline_color||hyperlink_id!==undefined)
   attributes.push({column,underline,underline_color,hyperlink_id});
 }
 return {wrapped:false,columns:cells.length,cell_bytes:Buffer.from(bytes).toString('base64'),
   text:cells.map(cell=>cell.text).join(''),attributes};
}
function channelSnapshot(frame,firstDense=false){
 const {cols,rows,...stamp}=frame;
 return JSON.stringify({kind:'snapshot',cols,rows:rows.map((cells,row)=>row===0&&firstDense?denseChannelRow(cells):packedRow({wrapped:false,cells})),
   stamp:{...stamp,version:CHANNEL_DENSE_VERSION,epoch:String(stamp.epoch),resource_generation:String(stamp.epoch),revision:String(stamp.revision),layout:String(stamp.layout),screen:'primary'}});
}
function directFrame(encoded){
 return {frame:JSON.parse(encoded),frame_bytes:Buffer.byteLength(encoded)};
}
function passiveDelta(snapshot,revision){
 const {stamp,rows}=JSON.parse(snapshot);
 return directFrame(JSON.stringify({kind:'delta',stamp:{...stamp,revision},base_revision:stamp.revision,
  rows:[{index:0,row:rows[0]}]}));
}
test('a passive delta applies only to the painted frame of its current binding',()=>{
 const canvas={};
 const session='a'.repeat(32);
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame={...raw,session,epoch:1,revision:1};
 const painted=[];
 const surfaces=makePassiveSurfaces({paint:(_canvas,view)=>painted.push(view.revision),clear:()=>{}});
 const binding={leaf:'test-pane',epoch:1,session,canvas};
 const [{layout}]=surfaces.reconcile([binding]);
 const snapshot=channelSnapshot(frame);
 assert.equal(surfaces.prepare({layout,...directFrame(snapshot)},CHANNEL_DENSE_VERSION)(),true);
 assert.equal(surfaces.prepare({layout,...passiveDelta(snapshot,'2')},CHANNEL_DENSE_VERSION)(),true);
 const next=channelSnapshot({...frame,revision:2});
 const commit=surfaces.prepare({layout,...passiveDelta(next,'3')},CHANNEL_DENSE_VERSION);
 const [newTarget]=surfaces.reconcile([{...binding,invalidate:true}]);
 assert.equal(commit(),false);
 assert.equal(surfaces.prepare({layout,...passiveDelta(next,'3')},CHANNEL_DENSE_VERSION),null);
 assert.equal(surfaces.prepare({layout:newTarget.layout,...directFrame(next)},CHANNEL_DENSE_VERSION)(),true);
 assert.deepEqual(painted,['1','2','2']);
});
function testChannel(){
 let number=40;
 return class {constructor(){this.id=++number;}};
}

async function heartbeatHarness({subscribe,ack,animation}={}){
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const events=[];
 let receive,now=0,wallOffset=0;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return owner;
   case 'subscribe_local_shell':receive=args.stream.onmessage;return subscribe?.promise;
   case 'ack_local_stream':events.push(['ack',args.sequence,args.revision]);return ack?.(args.sequence);
   default:throw Error(name);
  }
 },undefined,undefined,(_canvas,frame)=>events.push(['paint',frame.revision]),{},testChannel(),{
  performance:{now:()=>now},Date:class extends Date{static now(){return now+wallOffset;}},...animation,
 });
 const opening=h.click('#open');await tick();
 assert.equal(typeof receive,'function');
 assert.equal(h.timers.size,1);
 const check=[...h.timers.values()][0];
 return {h,opening,events,
  advance(ms=2500){now+=ms;check();},
  jumpClock(){wallOffset+=3600000;},
  deliver(n,paint=false,overrides={}){return receive({owner,kind:'update',sequence:String(n),status:channelHealth(1),
   frame:paint?channelSnapshot({...raw,session:owner.session,revision:String(n)}):null,...overrides});},
 };
}

test('a malformed local subscription reply cannot confirm a pending startup',async()=>{
 const subscribe=deferred();
 const {h,opening,deliver,events}=await heartbeatHarness({subscribe});
 subscribe.resolve({accepted:false});await opening;
 assert.match(h.el('#status').textContent,/invalid local stream subscription/);
 assert.equal(h.timers.size,0);
 assert.equal(h.el('#input').disabled,true);
 await deliver(1,true);
 assert.deepEqual(events,[]);
});

test('a confirmed local base wins over a malformed late subscription reply',async()=>{
 const subscribe=deferred();
 const {h,opening,deliver,events}=await heartbeatHarness({subscribe});
 await deliver(1,true);await opening;
 subscribe.resolve(false);await tick();await deliver(2);
 assert.equal(h.timers.size,1);
 assert.equal(h.el('#input').disabled,false);
 assert.deepEqual(events,[['paint','1'],['ack','1','1'],['ack','2',null]]);
});

test('a running local shell cannot stop the heartbeat by claiming drained output',async()=>{
 const {h,opening,deliver,events}=await heartbeatHarness();
 await opening;
 await deliver(1,true,{status:{...channelHealth(1),drained:true}});
 assert.deepEqual(events,[]);
 assert.match(h.el('#status').textContent,/invalid session status/);
 assert.equal(h.el('#input').disabled,true);
 assert.equal(h.timers.size,0);
});

test('an exited local shell retains the heartbeat through the final output ACK',async()=>{
 const ack=deferred();
 const {h,opening,deliver,events}=await heartbeatHarness({ack:n=>n==='2'?ack.promise:null});
 await opening;
 const status={...channelHealth(1),exited:true};
 await deliver(1,true,{status});
 assert.equal(h.el('#input').disabled,true);
 assert.equal(h.timers.size,1);
 const last=deliver(2,true,{status:{...status,drained:true}});
 await tick();
 assert.deepEqual(events,[['paint','1'],['ack','1','1'],['paint','2'],['ack','2','2']]);
 assert.equal(h.timers.size,1);
 ack.resolve(null);await last;
 assert.equal(h.timers.size,0);
});

test('visibility resumes only pending active output when WebKit withholds animation',async()=>{
 for(const scenario of ['hidden-arrival','expired-deadline','hidden-callback','passive']){
  const frames=new Map(),deadlines=new Map();
  let id=0;
  const {h,opening,deliver,events}=await heartbeatHarness({animation:{
   requestAnimationFrame(draw){frames.set(++id,draw);return id;},
   cancelAnimationFrame(id){frames.delete(id);},
   setTimeout(callback){deadlines.set(++id,callback);return id;},
   clearTimeout(id){deadlines.delete(id);},
  }});
  await opening;await deliver(1,true);
  if(scenario==='hidden-arrival')h.visibility(true);
  if(scenario==='passive')await deliver(2,false,{preview:{layout:1}});
  else await deliver(2,true);
  const late=frames.values().next().value;
  assert.equal(typeof late,'function');
  if(scenario!=='hidden-arrival')h.visibility(true);
  if(scenario==='expired-deadline')deadlines.values().next().value();
  if(scenario==='hidden-callback')late();
  await tick();
  assert.deepEqual(events,[['paint','1'],['ack','1','1']],scenario);
  h.visibility(false);await tick();
  if(scenario==='passive'){
   assert.deepEqual(events,[['paint','1'],['ack','1','1']]);
   assert.equal(deadlines.size,0);
   late();await tick();
   assert.deepEqual(events.at(-1),['ack','2',null]);
   continue;
  }
  assert.equal(frames.size,0,scenario);
  assert.equal(deadlines.size,0,scenario);
  late();await tick();
  assert.deepEqual(events,[['paint','1'],['ack','1','1'],['paint','2'],['ack','2','2']],scenario);
  assert.equal(h.el('#input').disabled,false);
 }
});

test('a confirmed local frame completes startup despite a lost subscription reply',async()=>{
 const subscribe=deferred(),ack=deferred();
 const {h,opening,advance,deliver,events}=await heartbeatHarness({subscribe,ack:()=>ack.promise});
 let opened=false;opening.then(()=>{opened=true;});
 const first=deliver(1,true);await tick();
 assert.deepEqual(events,[['paint','1'],['ack','1','1']]);
 assert.equal(opened,false,'a painted frame with an unresolved ACK is insufficient');
 ack.resolve(null);await first;await tick();
 assert.equal(opened,true,'the confirmed frame must release the opening caller');
 for(let n=2;n<=11;n++){advance(4000);await deliver(n);}
 subscribe.reject(Error('late subscribe error'));await tick();
 assert.equal(h.el('#input').disabled,false);
 assert.equal(h.timers.size,1);
 for(let i=0;i<5;i++)advance();
 assert.match(h.el('#status').textContent,/no local output heartbeat/);
 assert.equal(h.el('#input').disabled,true);
});

test('a superseded local ACK cannot establish readiness ahead of the latest receipt',async()=>{
 const subscribe=deferred(),first=deferred(),second=deferred();
 const {h,opening,deliver}=await heartbeatHarness({subscribe,ack:n=>n==='1'?first.promise:second.promise});
 let opened=false;opening.then(()=>{opened=true;});
 const older=deliver(1,true);await tick();
 const latest=deliver(2);await tick();
 first.resolve(null);await older;await tick();
 assert.equal(opened,false);
 second.resolve(null);await latest;await tick();
 assert.equal(opened,true,'the current receipt confirms progress after the active snapshot');
 subscribe.reject(Error('late subscribe error'));await tick();
 assert.equal(h.el('#input').disabled,false);
});

test('local startup requires a validated active base and a successful ACK on the current stream',async()=>{
 for(const overrides of [{kind:'unknown'},{frame:'{}'},{sequence:'2'},{status:{}},
   {owner:{session:'a'.repeat(32),epoch:1,generation:2}}]){
  const subscribe=deferred();
  const {h,opening,deliver,events}=await heartbeatHarness({subscribe});
  await deliver(1,true,overrides);await tick();
  assert.deepEqual(events,[]);
  assert.equal(h.el('#input').disabled,true);
  assert.equal(h.timers.size,0);
  subscribe.resolve(null);await opening;
  assert.equal(h.el('#input').disabled,true);
 }
 const subscribe=deferred();
 const {h,opening,deliver}=await heartbeatHarness({subscribe});
 let opened=false;opening.then(()=>{opened=true;});
 await deliver(1);await tick();
 assert.equal(opened,false,'a status-only reply cannot stand in for the initial snapshot');
 subscribe.reject(Error('subscription failed'));await opening;
 assert.equal(h.el('#input').disabled,true);
});

test('a failed local startup ACK cannot mask a subscription failure or unlock input',async()=>{
 for(const malformed of [false,true]){
  const subscribe=deferred(),ack=deferred();
  const {h,opening,deliver}=await heartbeatHarness({subscribe,ack:()=>ack.promise});
  const first=deliver(1,true);await tick();
  if(malformed)ack.resolve({accepted:false});else ack.reject(Error('wrong acknowledgement'));
  await first;await tick();
  assert.equal(h.el('#input').disabled,true);
  subscribe.resolve(null);await opening;
  assert.equal(h.el('#input').disabled,true);
  assert.equal(h.timers.size,0);
 }
});

test('local heartbeat starts at the subscription receipt after a slow startup',async()=>{
 const subscribe=deferred();
 const {h,opening,advance,deliver,events}=await heartbeatHarness({subscribe});
 for(let i=0;i<6;i++)advance();
 assert.equal(h.el('#input').disabled,false);
 subscribe.resolve();await opening;
 for(let i=0;i<3;i++)advance();
 await deliver(1,true);
 assert.deepEqual(events,[['paint','1'],['ack','1','1']]);
 assert.equal(h.el('#input').disabled,false);
});

test('a lost local subscription times out and late IPC cannot reopen input',async()=>{
 const subscribe=deferred();
 const {h,opening,advance,deliver,events}=await heartbeatHarness({subscribe});
 for(let i=0;i<9;i++)advance();
 await opening;
 assert.equal(h.timers.size,0);
 assert.match(h.el('#status').textContent,/subscription timed out/);
 subscribe.resolve();await tick();await deliver(1,true);
 assert.deepEqual(events,[]);
 for(const control of ['#input','#send','#resize'])assert.equal(h.el(control).disabled,true,control);
});

test('an overdue local heartbeat check yields to queued delivery once, ignoring wall-clock jumps and hidden time',async()=>{
 const {h,opening,advance,deliver,events,jumpClock}=await heartbeatHarness();
 await opening;
 jumpClock();advance();
 assert.equal(h.el('#input').disabled,false);
 advance(18000);await deliver(1,true);
 assert.deepEqual(events,[['paint','1'],['ack','1','1']]);
 h.visibility(true);advance(60000);h.visibility(false);
 for(let i=0;i<3;i++)advance();
 assert.equal(h.el('#input').disabled,false);
 advance(18000);
 assert.equal(h.el('#input').disabled,false);
 advance(18000);
 assert.match(h.el('#status').textContent,/no local output heartbeat/);
 assert.equal(h.el('#input').disabled,true);
 await deliver(2,true);
 assert.deepEqual(events,[['paint','1'],['ack','1','1']]);
});

test('a delivery before subscription settles starts the ordinary heartbeat timeout even when ACK hangs',async()=>{
 const subscribe=deferred(),pending=deferred();
 const {h,opening,advance,deliver}=await heartbeatHarness({subscribe,ack:()=>pending.promise});
 const delivery=deliver(1,true);
 for(let i=0;i<4;i++)advance();
 assert.equal(h.el('#input').disabled,false);
 advance();
 assert.match(h.el('#status').textContent,/no local output heartbeat/);
 pending.resolve();subscribe.resolve();await delivery;await opening;
 assert.equal(h.el('#input').disabled,true);
});

test('only the latest local ACK can restart the heartbeat wait after backpressure',async()=>{
 const first=deferred(),second=deferred();
 const {h,opening,advance,deliver}=await heartbeatHarness({ack:n=>n==='1'?first.promise:second.promise});
 await opening;
 const older=deliver(1,true),latest=deliver(2);
 for(let i=0;i<3;i++)advance();
 second.resolve();await latest;
 for(let i=0;i<3;i++)advance();
 assert.equal(h.el('#input').disabled,false);
 first.resolve();await older;advance();advance();
 assert.match(h.el('#status').textContent,/no local output heartbeat/);
 assert.equal(h.el('#input').disabled,true);
});

test('local binary cell and image delivery paints before ACK and a truncated packet pauses output',async()=>{
 const owner={session:'e'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame=JSON.parse(channelSnapshot({...raw,session:owner.session,epoch:1},true));
 const cells=Buffer.from(frame.rows[0].cell_bytes,'base64');
 frame.rows[0].cell_bytes=null;
 frame.images=[{id:'1',width:1,height:1,columns:1,rows:1}];
 frame.rows[0].image_slices=[{id:'1',column:0,slice:0}];
 const header={kind:'update',sequence:'1',owner,frame,frame_bytes:Buffer.byteLength(JSON.stringify(frame)),
  cell_bytes:cells.length,image_bytes:4,status:channelHealth(1)};
 let receive;
 const events=[];
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return owner;
   case 'subscribe_local_shell':receive=args.stream.onmessage;return null;
   case 'ack_local_stream':events.push(['ack',args.sequence,args.revision]);return null;
   default:throw Error(name);
  }
 },undefined,undefined,(_canvas,frame)=>{
  if(frame.images?.['1'])events.push(['paint',...channelRasterBytes(frame.images['1'])]);
 },{},testChannel());
 await h.click('#open');
 await receive(binaryChannelEvent(header,cells,Uint8Array.of(31,151,219,255)));
 assert.deepEqual(events,[['paint',31,151,219,255],['ack','1',frame.stamp.revision]]);
 await receive(binaryChannelEvent({...header,sequence:'2'},cells,Uint8Array.of(31,151,219)));
 assert.equal(events.length,2);
 assert.equal(h.el('#input').disabled,true);
 assert.match(h.el('#status').textContent,/binary Channel payload ranges/);
});

test('a stream starts pulling only after the local Channel acknowledges its visible resource',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame=JSON.parse(channelSnapshot({...raw,session:owner.session,epoch:1},true));
 frame.images=[{id:'4',width:1,height:1,columns:1,rows:1,stream:true}];
 frame.rows[0].image_slices=[{id:'4',column:0,slice:0}];
 const header={kind:'update',sequence:'1',owner,frame,frame_bytes:Buffer.byteLength(JSON.stringify(frame)),
  image_bytes:4,status:channelHealth(1)};
 const ack=deferred(),calls=[];
 const sample=new Uint8Array([255,0,0,255,1,0,0,0,0,0,0,0,255,255,255,255,74,84,86,49]);
 const last=sample.slice(4);
 new DataView(sample.buffer).setUint32(12,250000,true);
 let receive,image;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return owner;
   case 'subscribe_local_shell':receive=args.stream.onmessage;return null;
   case 'ack_local_stream':return ack.promise;
   case 'sample_terminal_stream':calls.push([args.owner.generation,args.image,args.previous]);return args.previous?last.buffer:sample.buffer;
   case 'suspend_terminal_stream':calls.push([args.owner.generation,args.image,'hidden']);return null;
   default:throw Error(name);
  }
 },undefined,undefined,(_canvas,frame)=>{image=frame.images?.['4'];},{},testChannel());
 await h.click('#open');
 const delivery=receive(binaryChannelEvent(header,new Uint8Array(4)));
 await tick();
 assert.equal(image.stream,true);
 assert.deepEqual(calls,[]);
 ack.resolve();
 await delivery;
 await tick();
 assert.deepEqual(calls,[[1,'4',null]]);
 assert.equal(streamSample(image).index,1n);
 h.visibility(true);await tick();
 assert.deepEqual(calls.at(-1),[1,'4','hidden']);
 h.visibility(false);await tick();
 assert.deepEqual(calls.at(-1),[1,'4','1']);
 assert.equal(h.el('#input').disabled,false);
});

test('trusted clicks open or copy a painted image once, preserving links and rejecting stale gestures',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let publish,reference;
 const actions=[],links=[];
 const target='https://aether-hyperlink.test/image';
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return owner;
   case 'subscribe_local_shell':publish=args.stream.onmessage;return null;
   case 'ack_local_stream':return null;
   case 'terminal_image_action':actions.push(args);return null;
   case 'open_terminal_hyperlink':links.push(args);return null;
   default:throw Error(name);
  }
 },undefined,undefined,undefined,{},testChannel(),{
  mouseCanvas:true,installFilePreviewPanel:()=>({dismiss(){},terminalReferenceAt:()=>reference}),
 });
 const canvas=h.el('canvas');
 canvas.getBoundingClientRect=()=>({left:0,top:0,width:raw.cols*12,height:raw.rows.length*24});
 async function show(revision,linked=false){
  const frame=JSON.parse(channelSnapshot({...raw,session:owner.session,epoch:1,revision},true));
  const id=String(revision);
  if(linked){
   frame.rows[0]=denseChannelRow(raw.rows[0].map((cell,index)=>index===1?{...cell,hyperlink_id:17}:cell));
   frame.hyperlinks=[{id:17,target}];
  }
  frame.images=[{id,width:1,height:1,columns:4,rows:1,rgba:'AQID/w=='}];
  frame.rows[0].image_slices=[{id,column:1,slice:0}];
  await publish({owner,kind:'update',sequence:id,frame:JSON.stringify(frame),status:channelHealth(1)});
 }
 await h.click('#open');
 await show(1);
 const pos={isTrusted:true,clientX:18,clientY:8,timeStamp:100};
 const pointer=(type,extra={})=>h.pointer(type,{...pos,...extra});
 const click=event=>{pointer('pointerdown',event);pointer('pointerup',event);pointer('click',event);};
 const ctrl={ctrlKey:true};
 pointer('pointermove');
 assert.equal(canvas.style.cursor,'pointer');
 assert.match(canvas.title,/Click to open.*Ctrl-click to copy image/);
 h.keydown({key:'Control'});
 assert.equal(canvas.title,'Ctrl-click to copy image');
 h.keyup({key:'Control'});
 for(const event of [{isTrusted:false},{button:2},{shiftKey:true},{...ctrl,altKey:true},{clientX:60}]){
  click(event);assert.equal(actions.length,0,JSON.stringify(event));
 }
 for(const event of [{},ctrl]){
  pointer('pointerdown',event);pointer('pointermove',{...event,clientX:44});pointer('pointerup',event);
  pointer('pointerdown',event);pointer('pointercancel');pointer('pointerup',event);
  pointer('pointerdown',event);pointer('pointerup',{ctrlKey:!event.ctrlKey});
 }
 pointer('pointerdown',ctrl);await show(2);pointer('pointerup',ctrl);
 pointer('pointerdown');await show(3);pointer('pointerup');
 assert.deepEqual(actions,[]);
 click();click({timeStamp:250});
 click({...ctrl,timeStamp:300});click({...ctrl,timeStamp:460});
 const cell={epoch:1,revision:'3',col:1,row:0};
 assert.deepEqual(actions,[{...cell,action:'open'},{...cell,action:'copy'}]);
 reference={path:'notes.md'};
 pointer('pointermove',ctrl);
 assert.match(canvas.title,/preview notes.md/);
 click({...ctrl,timeStamp:1200});
 assert.equal(actions.length,2);
 reference=null;
 pointer('pointerdown',ctrl);pointer('pointerup',ctrl);
 await show(4,true);
 pointer('click',ctrl);
 assert.equal(actions.length,3);
 assert.deepEqual(links,[],'a newly painted link cannot take the preceding image click');
 assert.equal(canvas.title,`Ctrl-click to open ${target}`);
 click(ctrl);
 assert.equal(actions.length,3);
 assert.deepEqual(links,[{...cell,revision:'4'}]);
});

test('OSC8 hover remains current across a new frame without synthesizing a click',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const target='https://aether-hyperlink.test/docs';
 let outgoing,opened=0;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return owner;
   case 'subscribe_local_shell':outgoing=args.stream.onmessage;return null;
   case 'ack_local_stream':return null;
   case 'open_terminal_hyperlink':opened++;return null;
   default:throw Error(name);
  }
 },undefined,undefined,undefined,{},testChannel(),{mouseCanvas:true});
 const canvas=h.el('canvas');
 let rectReads=0;
 canvas.getBoundingClientRect=()=>{rectReads++;return {left:0,top:0,width:raw.cols*12,height:raw.rows.length*24};};
 const frame=(sequence,linked)=> {
  const payload=JSON.parse(channelSnapshot({...raw,session:owner.session,epoch:1,revision:sequence}));
  if(linked){
   payload.rows[0]=denseChannelRow(raw.rows[0].map((cell,index)=>index===0?{...cell,hyperlink_id:17}:cell));
   payload.hyperlinks=[{id:17,target}];
  }
  return outgoing({owner,kind:'update',sequence:String(sequence),frame:JSON.stringify(payload),status:channelHealth(1)});
 };
 await h.click('#open');await frame(1,false);
 const initialReads=rectReads;
 const hint=h.el('#terminal-link-hint');
 let hidden=hint.hidden,hintWrites=0;
 Object.defineProperty(hint,'hidden',{get:()=>hidden,set:value=>{hintWrites++;hidden=value;}});
 for(let i=0;i<100;i++)canvas.handlers.pointermove({clientX:2,clientY:2,ctrlKey:true});
 assert.equal(rectReads,initialReads,'empty admitted links avoid hover geometry');
 assert.equal(hintWrites,0,'ordinary pointer motion leaves the hidden underline alone');
 assert.equal(canvas.title,'');assert.equal(canvas.style.cursor,'');
 await frame(2,true);
 assert.equal(canvas.title,`Ctrl-click to open ${target}`,'stationary pointer discovers incoming OSC8');
 assert.equal(canvas.style.cursor,'pointer');
 assert.ok(rectReads>initialReads);
 assert.equal(hint.hidden,false);
 assert.equal(hintWrites,1);
 assert.equal(hint.style.width,`${CELL_WIDTH}px`);
 h.keyup({key:'Control',ctrlKey:true}); // WebKitGTK can deliver the pre-release mask.
 assert.equal(hint.hidden,true);
 assert.equal(canvas.style.cursor,'');
 h.keydown({key:'Control',ctrlKey:false});
 assert.equal(hint.hidden,false,'a stationary pointer follows Ctrl');
 h.keydown({key:'Shift',ctrlKey:true,shiftKey:true});
 assert.equal(hint.hidden,true);
 h.keyup({key:'Shift',ctrlKey:true});
 const visibleWrites=hintWrites;
 await frame(3,true);
 assert.equal(hintWrites,visibleWrites,'a stationary link does not toggle its underline on output');
 assert.equal(canvas.title,`Ctrl-click to open ${target}`);
 const linkedReads=rectReads;
 await frame(4,false);
 assert.equal(hint.hidden,true);
 assert.equal(canvas.title,'');assert.equal(canvas.style.cursor,'');
 assert.equal(rectReads,linkedReads,'removal clears the hint without geometry');
 await frame(5,true);
 assert.equal(canvas.title,`Ctrl-click to open ${target}`);
 canvas.handlers.pointerleave({});
 await frame(6,true);
 assert.equal(canvas.title,'');assert.equal(canvas.style.cursor,'');
 const binaryDelta=(sequence,target)=>{
  const id=sequence+10;
  const row=denseChannelRow(raw.rows[0].map((cell,index)=>index===0
   ?{...cell,text:'界',width:2,...(target?{hyperlink_id:id}:{})}
   :index===1?{...cell,text:' ',width:0}:cell));
  const bytes=Buffer.from(row.cell_bytes,'base64');row.cell_bytes=null;
  const payload={kind:'delta',stamp:JSON.parse(channelSnapshot({...raw,session:owner.session,epoch:1,revision:sequence})).stamp,
   base_revision:String(sequence-1),rows:[{index:0,row}],hyperlinks:target?[{id,target}]:[]};
  return outgoing(binaryChannelEvent({owner,kind:'update',sequence:String(sequence),frame:payload,
   frame_bytes:Buffer.byteLength(JSON.stringify(payload)),cell_bytes:bytes.length,status:channelHealth(1)},bytes));
 };
 const arrayView=DenseChannelRow.prototype.arrayView,slice=DenseChannelRow.prototype.slice;
 let views=0,slices=0;
 DenseChannelRow.prototype.arrayView=function(...args){views++;return arrayView.apply(this,args);};
 DenseChannelRow.prototype.slice=function(...args){slices++;return slice.apply(this,args);};
 try{
  canvas.handlers.pointermove({clientX:14,clientY:2,ctrlKey:true});
  views=slices=0;
  await binaryDelta(7,target);
  assert.equal(canvas.title,`Ctrl-click to open ${target}`,'wide continuation resolves its explicit lead link');
  assert.equal(hint.style.width,`${2*CELL_WIDTH}px`);
  assert.equal(hint.style.left,'0px');
  await binaryDelta(8,target+'/updated');
  assert.equal(canvas.title,`Ctrl-click to open ${target}/updated`,'stationary binary delta refreshes the target');
  await binaryDelta(9,null);
  assert.equal(canvas.title,'');assert.equal(canvas.style.cursor,'');
  assert.equal(views,0,'OSC8 hit testing never materializes a dense row array');
  assert.equal(slices,0,'binary full-row updates and hover need no dense row copy');
 }finally{DenseChannelRow.prototype.arrayView=arrayView;DenseChannelRow.prototype.slice=slice;}
 assert.equal(opened,0);
});

test('Ctrl-click follows only a visible OSC8 target that stayed under the pointer through release',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let outgoing,revision=0;
 const opened=[];
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return owner;
   case 'subscribe_local_shell':outgoing=args.stream.onmessage;return null;
   case 'ack_local_stream':return null;
   case 'open_terminal_hyperlink':opened.push(args);return null;
   default:throw Error(name);
  }
 },undefined,undefined,undefined,{},testChannel(),{mouseCanvas:true});
 const canvas=h.el('canvas');
 canvas.getBoundingClientRect=()=>({left:0,top:0,width:raw.cols*12,height:raw.rows.length*24});
 const show=(path,style=0)=>{
  revision++;
  const payload=JSON.parse(channelSnapshot({...raw,session:owner.session,epoch:1,revision}));
  payload.rows[0]=denseChannelRow(raw.rows[0].map((cell,col)=>col===0
   ?{...cell,text:'界',width:2,style,hyperlink_id:revision}
   :col===1?{...cell,text:' ',width:0}:cell));
  payload.hyperlinks=[{id:revision,target:'https://aether-hyperlink.test/'+path}];
  return outgoing({owner,kind:'update',sequence:String(revision),frame:JSON.stringify(payload),status:channelHealth(1)});
 };
 const pointer=(type,extra={})=>h.pointer(type,{clientX:14,clientY:2,isTrusted:true,ctrlKey:true,...extra});
 const release=()=>{pointer('pointerup');pointer('click');};
 await h.click('#open');
 await show('one',4); // The dense wire encodes conceal in bit 2.
 pointer('pointermove');
 assert.equal(canvas.title,'','concealed wide cells must not expose a destination');
 assert.equal(canvas.style.cursor,'');
 pointer('pointerdown');release();
 await show('one');
 assert.equal(canvas.title,'Ctrl-click to open https://aether-hyperlink.test/one');
 pointer('pointerdown');await show('two');release();
 pointer('pointerdown');pointer('pointerup');await show('three');pointer('click');
 pointer('pointerdown',{ctrlKey:false});release();
 pointer('pointerdown');pointer('pointercancel');release();
 pointer('pointerdown');h.windowFocus(false);h.windowFocus(true);release();
 assert.deepEqual(opened,[]);
 pointer('pointerdown');await show('three');release();
 assert.deepEqual(opened,[{epoch:1,revision:String(revision),row:0,col:1}]);
});

test('a block snapshot from an old attachment cannot populate the reconnected panel',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1},next={...first,generation:3};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const reads=[];
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return first;
   case 'poll_shell':case 'detach_shell':case 'ack_shell':return null;
   case 'attach_shell':return {owner:next,frame:{...raw,session:next.session}};
   case 'local_command_blocks':{
    const pending=deferred();reads.push({owner:args.owner,...pending});return pending.promise;
   }
   default:throw Error('unexpected IPC '+name);
  }
 });
 await h.click('#open-integrated');
 h.click('#command-block-toggle');
 await h.click('#detach');
 await h.click('#attach');
 h.click('#command-block-toggle');
 assert.deepEqual(reads.map(read=>read.owner.generation),[1,3]);
 reads[0].resolve({owner:first,enabled:false,blocks:[],bookmarked:[]});await tick();
 assert.equal(h.el('#command-block-status').textContent,'');
 reads[1].resolve({owner:next,enabled:true,blocks:[],bookmarked:[]});await tick();
 assert.match(h.el('#command-block-status').textContent,/Waiting for a completed command/);
 assert.equal(h.el('#input').disabled,true);
});

test('local Channel paints and acknowledges exact revisions, fencing a retired attachment',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1},next={...first,generation:3};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame={...raw,session:first.session};
 const sent=[],receivers=[],streamIds=[],painted=[],scheduled=new Map(),presentation=[];
 let animation=0,now=0,attentionId;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'workspace_attention_watch':attentionId=args.stream.id;return null;
   case 'open_shell':return first;
   case 'subscribe_local_shell':assert.equal(args.frameVersion,CHANNEL_DENSE_VERSION);assert.equal(args.directFrames,true);assert.equal(args.binaryRasters,true);assert.equal(args.binaryCells,true);assert.equal(args.cellSpans,true);receivers.push(args.stream.onmessage);streamIds.push(args.stream.id);return null;
   case 'ack_local_stream':sent.push(args);presentation.push(['ack',args.revision]);return null;
   case 'detach_shell':case 'ack_shell':return null;
   case 'attach_shell':assert.equal(args.frameVersion,CHANNEL_DENSE_VERSION);return {owner:next,frame:channelSnapshot(frame)};
   default:throw Error('unexpected local IPC '+name);
  }
 },undefined,undefined,(_canvas,frame)=>{painted.push(frame.revision);presentation.push(['paint',frame.revision]);}, {},testChannel(),{
  requestAnimationFrame:fn=>{scheduled.set(++animation,fn);return animation;},
  cancelAnimationFrame:id=>scheduled.delete(id),
  performance:{now:()=>now},
 });
 const deliver=(sequence,revision,attachment=first)=>receivers[attachment===first?0:1]({
  owner:attachment,kind:'update',sequence,frame:channelSnapshot({...frame,revision}),status:channelHealth(1),
 });
 const animate=async()=>{
  assert.equal(scheduled.size,1);
  const [id,draw]=scheduled.entries().next().value;
  scheduled.delete(id);draw();await tick();
 };
 await h.click('#open');
 assert.equal(typeof attentionId,'number');
 assert.notEqual(streamIds[0],attentionId);
 const revision='9007199254740993';
 await deliver('1',revision);
 assert.equal(sent.length,1);assert.equal(painted.length,1);
 assert.equal(scheduled.size,0,'the first visible base paints without an extra display interval');
 assert.equal(h.el('#health').dataset.transport,'channel');
 assert.deepEqual(sent.map(({owner,streamId,sequence,revision})=>[owner.generation,streamId,sequence,revision]),[[1,streamIds[0],'1',revision]]);

 now=20;
 const active=deliver('2','9007199254740994');
 assert.equal(painted.length,1,'Channel callback returns before painting');
 assert.equal(scheduled.size,0,'isolated active update skips the animation callback');
 await active;
 assert.deepEqual(presentation.slice(-2),[['paint','9007199254740994'],['ack','9007199254740994']]);

 now=21;
 await deliver('3','9007199254740995');
 assert.equal(sent.length,2,'burst update is paced by animation');
 await animate();
 assert.deepEqual(presentation.slice(-2),[['paint','9007199254740995'],['ack','9007199254740995']]);

 now=40;
 await receivers[0]({owner:first,kind:'update',sequence:'4',frame:null,
  preview:{layout:1,frame:channelSnapshot(frame)},status:channelHealth(1)});
 assert.equal(scheduled.size,1);
 await h.click('#detach');assert.equal(scheduled.size,0);await h.click('#attach');
 await receivers[0]({owner:first,kind:'update',sequence:'4',frame:null,status:channelHealth(1)});
 assert.equal(sent.length,3);assert.equal(painted.length,4);
 assert.notEqual(streamIds[1],streamIds[0]);
 assert.notEqual(streamIds[1],attentionId);
 await receivers[1]({owner:next,kind:'update',sequence:'1',frame:null,status:channelHealth(1)});
 assert.deepEqual(sent.map(({owner,streamId,sequence,revision})=>[owner.generation,streamId,sequence,revision]),[
  [1,streamIds[0],'1',revision],[1,streamIds[0],'2','9007199254740994'],[1,streamIds[0],'3','9007199254740995'],[3,streamIds[1],'1',null],
 ]);

 await deliver('2','9007199254740996',next);
 assert.equal(sent.length,5,'new attachment paints its full base without a display wait');
 assert.equal(scheduled.size,0);
 const beforeDetach=[painted.length,sent.length];
 now=60;
 const retiring=deliver('3','9007199254740997',next);
 const detached=h.click('#detach');
 await retiring;await detached;
 assert.deepEqual([painted.length,sent.length],beforeDetach,'retired pending paint does not send an acknowledgement');
});

async function passiveChannelHarness(previewAck){
 const peer={session:'a'.repeat(32),epoch:1,generation:1},active={session:'b'.repeat(32),epoch:2,generation:2};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const snapshot=(owner,revision)=>channelSnapshot({...raw,session:owner.session,epoch:owner.epoch,revision});
 const receivers=[],animations=new Map(),receipts=[];
 let layout,now=0,id=0;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return peer;
   case 'activate_local_tab':return {Ok:{owner:active,frame:snapshot(active,1),input_allowed:true}};
   case 'subscribe_local_shell':receivers.push(args.stream.onmessage);return null;
   case 'set_local_observer':layout=args.observer.layout;return null;
   case 'ack_local_stream':
    receipts.push([args.sequence,args.revision,args.preview?.revision]);
    return args.preview?previewAck?.promise:null;
   case 'ack_shell':return null;
   default:throw Error('unexpected local IPC '+name);
  }
 },undefined,undefined,()=>{}, {},testChannel(),{
  performance:{now:()=>now},
  requestAnimationFrame:draw=>{animations.set(++id,draw);return id;},
  cancelAnimationFrame:handle=>animations.delete(handle),
 });
 const event=(sequence,frame,preview)=>({owner:active,kind:'update',sequence,frame,preview,status:channelHealth(2)});
 await h.click('#open');await h.click('#new-local-tab');await h.click('#split-local');
 const receive=receivers[1];
 await receive(event('1',snapshot(active,1),null));
 assert.equal(animations.size,0);
 assert.equal(h.timers.size,1);
 const check=[...h.timers.values()][0];
 return {h,animations,receipts,
  advance(ms=2500){now+=ms;check();},
  preview(delay=0){now+=delay;return receive(event('2',null,{layout,...directFrame(snapshot(peer,1))}));},
  active:()=>receive(event('3',snapshot(active,2),null)),
 };
}

test('a passive Channel paint preserves the active frame deadline',async()=>{
 const {animations,receipts,advance,preview,active}=await passiveChannelHarness();
 advance(20);await preview();advance(1);
 assert.equal(animations.size,1,'a fresh preview still waits for animation across a heartbeat check');
 const [handle,draw]=animations.entries().next().value;
 animations.delete(handle);draw();await tick();
 await active();
 assert.equal(animations.size,0);
 assert.deepEqual(receipts,[['1','1',undefined],['2',null,'1'],['3','2',undefined]]);
});

test('a withheld passive animation cannot block local heartbeats after visibility resumes',async()=>{
 const {h,animations,receipts,advance,preview,active}=await passiveChannelHarness();
 h.visibility(true);await preview();
 const late=animations.values().next().value;
 assert.equal(typeof late,'function');
 advance(60000);h.visibility(false);await tick();
 assert.deepEqual(receipts,[['1','1',undefined]],'visibility only flushes active frames immediately');
 advance();await tick();
 assert.deepEqual(receipts,[['1','1',undefined],['2',null,'1']]);
 assert.equal(animations.size,0);
 late();await tick();await active();
 assert.deepEqual(receipts,[['1','1',undefined],['2',null,'1'],['3','2',undefined]]);
 for(let i=0;i<4;i++)advance();
 assert.equal(h.el('#input').disabled,false);
 advance();
 assert.equal(h.el('#input').disabled,true);
 assert.match(h.el('#status').textContent,/no local output heartbeat/);
});

test('a passive preview at the heartbeat deadline gets one receipt and a hung ACK still times out',async()=>{
 const ack=deferred();
 const {h,animations,receipts,advance,preview}=await passiveChannelHarness(ack);
 for(let i=0;i<4;i++)advance();
 await preview(2499); // Arrives just before the first check past ten seconds.
 advance(1);await tick();
 assert.deepEqual(receipts,[['1','1',undefined],['2',null,'1']]);
 assert.equal(animations.size,0);
 for(let i=0;i<4;i++)advance();
 assert.equal(h.el('#input').disabled,false);
 advance();
 assert.match(h.el('#status').textContent,/no local output heartbeat/);
 ack.resolve(null);await tick();
 assert.equal(h.el('#input').disabled,true);
 assert.equal(h.timers.size,0);
});

test('recent local input spends one prompt paint then restores Channel pacing',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const animations=new Map(),deadlines=new Map(),paints=[],receipts=[];
 let receive,now=0,id=0;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return owner;
   case 'subscribe_local_shell':receive=args.stream.onmessage;return null;
   case 'ack_local_stream':receipts.push(args.revision);return null;
   case 'key_event_shell':case 'detach_shell':return null;
   default:throw Error('unexpected local IPC '+name);
  }
 },undefined,undefined,(_canvas,frame)=>paints.push(frame.revision),{},testChannel(),{
  performance:{now:()=>now},
  requestAnimationFrame(draw){animations.set(++id,draw);return id;},
  cancelAnimationFrame(id){animations.delete(id);},
  setTimeout(callback,delay){deadlines.set(++id,{callback,delay});return id;},
  clearTimeout(id){deadlines.delete(id);},
 });
 const deliver=sequence=>receive({owner,kind:'update',sequence:String(sequence),
  frame:channelSnapshot({...raw,session:owner.session,revision:String(sequence)}),status:channelHealth(1)});
 const animation=()=>animations.values().next().value;
 async function runAnimation(){
  const [handle,draw]=animations.entries().next().value;
  animations.delete(handle);draw();await tick();
 }
 function runDeadline(){
  const [handle,{callback}]=deadlines.entries().next().value;
  deadlines.delete(handle);callback();
 }
 await h.click('#open');
 await deliver(1);
 assert.equal(deadlines.size,0,'the first frame needs no fallback deadline');
 assert.equal(animations.size,0,'the first frame paints without a display wait');

 now=1;
 h.el('canvas').handlers.keydown({key:'ArrowUp',preventDefault(){}});
 await tick();
 await deliver(2);
 await tick();
 assert.equal(deadlines.size,0,'the first input response has no display wait');
 assert.equal(animations.size,0);
 assert.deepEqual(receipts,['1','2']);

 now=2;await deliver(3);
 assert.equal(deadlines.size,1,'the next stream frame resumes its budget');
 assert.equal(deadlines.values().next().value.delay,15);
 now=17;
 const lateDeadline=deadlines.values().next().value.callback;
 await runAnimation();lateDeadline();await tick();
 assert.equal(deadlines.size,0);
 assert.deepEqual(receipts,['1','2','3']);

 now=18;await deliver(4);
 h.visibility(true);runDeadline();await tick();
 assert.deepEqual(receipts,['1','2','3'],'a hidden view waits for animation');
 h.visibility(false);await runAnimation();

 now=19;await deliver(5);
 const retiredDraw=animation(),retiredDeadline=deadlines.values().next().value.callback;
 await h.click('#detach');
 assert.equal(animations.size,0);assert.equal(deadlines.size,0);
 retiredDraw();retiredDeadline();await tick();
 assert.deepEqual(paints,['1','2','3','4']);
 assert.deepEqual(receipts,paints);
});

test('a physical burst gets one prompt echo across IPC receipts, then respects the Channel budget',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const animations=new Map(),receipts=[],keys=[];
 let receive,now=0,id=0;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return owner;
   case 'subscribe_local_shell':receive=args.stream.onmessage;return null;
   case 'ack_local_stream':receipts.push(args.revision);return null;
   case 'key_event_shell':keys.push(args.event.name);return false;
   default:throw Error('unexpected local IPC '+name);
  }
 },undefined,undefined,()=>{},{},testChannel(),{
  performance:{now:()=>now},
  requestAnimationFrame(draw){animations.set(++id,draw);return id;},
  cancelAnimationFrame(id){animations.delete(id);},
  setTimeout(){return ++id;},clearTimeout(){},
 });
 const deliver=sequence=>receive({owner,kind:'update',sequence:String(sequence),
  frame:channelSnapshot({...raw,session:owner.session,revision:String(sequence)}),status:channelHealth(1)});
 const press=async(key,timeStamp)=>{
  const canvas=h.el('canvas');
  const event={key,code:'Key'+key.toUpperCase(),timeStamp,isTrusted:true,currentTarget:canvas,preventDefault(){}};
  canvas.handlers.keydown(event);canvas.handlers.keyup(event);await tick();
 };
 await h.click('#open');h.focus('canvas');await deliver(1);
 now=1;await press('a',100);await deliver(2);
 assert.deepEqual(receipts,['1','2'],'first echo is immediate');
 now=2;await press('b',101);await deliver(3);
 now=3;await press('c',102);
 assert.deepEqual(keys,['a','b','c'],'ordered input continues with output pending');
 assert.deepEqual(receipts,['1','2'],'later packets do not consume another immediate paint');
 assert.equal(animations.size,1);
 now=9;await press('d',108);
 assert.deepEqual(receipts,['1','2','3'],'a fresh physical run flushes the pending frame');
 assert.equal(animations.size,0);
 await deliver(4);
 assert.deepEqual(receipts,['1','2','3','4'],'new run receives its own prompt echo');
});

test('input arriving behind a pending output retains one echo opportunity',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const animations=new Map(),deadlines=new Map(),paints=[],receipts=[];
 let receive,now=0,id=0;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return owner;
   case 'subscribe_local_shell':receive=args.stream.onmessage;return null;
   case 'ack_local_stream':receipts.push(args.revision);return null;
   case 'key_event_shell':case 'detach_shell':return null;
   default:throw Error('unexpected local IPC '+name);
  }
 },undefined,undefined,(_canvas,frame)=>paints.push(frame.revision),{},testChannel(),{
  performance:{now:()=>now},
  requestAnimationFrame(draw){animations.set(++id,draw);return id;},
  cancelAnimationFrame(id){animations.delete(id);},
  setTimeout(callback,delay){deadlines.set(++id,{callback,delay});return id;},
  clearTimeout(id){deadlines.delete(id);},
 });
 const deliver=sequence=>receive({owner,kind:'update',sequence:String(sequence),
  frame:channelSnapshot({...raw,session:owner.session,revision:String(sequence)}),status:channelHealth(1)});
 async function runAnimation(){
  const [handle,draw]=animations.entries().next().value;
  animations.delete(handle);draw();await tick();
 }
 await h.click('#open');await deliver(1);
 now=1;await deliver(2);
 assert.equal(deadlines.size,1);
 const lateFrame=animations.values().next().value;
 const lateDeadline=deadlines.values().next().value.callback;
 h.el('canvas').handlers.keydown({key:'ArrowUp',preventDefault(){}});
 await tick();
 assert.equal(animations.size,0);
 assert.equal(deadlines.size,0);
 lateFrame();lateDeadline();await tick();
 assert.deepEqual(receipts,['1','2']);
 now=2;await deliver(3);await tick();
 assert.equal(deadlines.size,0,'old queued output did not consume the input opportunity');
 assert.deepEqual(receipts,['1','2','3']);
 now=3;await deliver(4);
 assert.equal(deadlines.size,1,'only one response bypasses pacing');
 await runAnimation();
 now=19;h.el('canvas').handlers.keydown({key:'ArrowUp',preventDefault(){}});
 await tick();
 now=100;await deliver(5);await tick();
 now=101;await deliver(6);
 assert.equal(deadlines.size,1,'expired input does not accelerate later output');
 await runAnimation();
 await h.click('#detach');
 assert.deepEqual(receipts,['1','2','3','4','5','6']);
});

test('input paint credit respects hidden views, passive output and detach during key submission',async()=>{
 for(const scenario of ['hidden','passive','detach']){
  const owner={session:'a'.repeat(32),epoch:1,generation:1};
  const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
  const animations=new Map(),deadlines=new Map(),receipts=[],paints=[];
  let receive,now=0,id=0,detached;
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return owner;
   if(name==='subscribe_local_shell'){receive=args.stream.onmessage;return null;}
   if(name==='ack_local_stream'){receipts.push(args.revision);return null;}
   if(name==='key_event_shell'){
    // enqueueLogical has scheduled its flush microtask, but it has not run.
    if(scenario==='detach')detached=h.click('#detach');
    return null;
   }
   if(name==='detach_shell')return null;
   throw Error('unexpected input-credit IPC '+name);
  },undefined,undefined,(_canvas,frame)=>paints.push(frame.revision),{},testChannel(),{
   performance:{now:()=>now},
   requestAnimationFrame(fn){animations.set(++id,fn);return id;},
   cancelAnimationFrame(key){animations.delete(key);},
   setTimeout(callback,delay){deadlines.set(++id,{callback,delay});return id;},
   clearTimeout(key){deadlines.delete(key);},
  });
  const deliver=(sequence,passive=false)=>receive({owner,kind:'update',sequence:String(sequence),
   frame:passive?null:channelSnapshot({...raw,session:owner.session,revision:String(sequence)}),
   ...(passive?{preview:{layout:1,frame:channelSnapshot({...raw,session:owner.session,revision:'2'})}}:{}),
   status:channelHealth(1)});
  const animate=async()=>{
   const [key,fn]=animations.entries().next().value;
   animations.delete(key);fn();await tick();
  };
  await h.click('#open');await deliver(1);
  now=1;await deliver(2,scenario==='passive');
  const lateFrame=animations.values().next().value;
  const lateDeadline=deadlines.values().next().value?.callback;
  if(scenario==='hidden')h.visibility(true);
  h.el('canvas').handlers.keydown({key:'ArrowUp',preventDefault(){}});
  await tick();
  if(scenario==='detach'){
   await detached;lateFrame();lateDeadline();await tick();
   assert.equal(animations.size,0);assert.equal(deadlines.size,0);
   assert.deepEqual(receipts,['1']);assert.deepEqual(paints,['1']);
   continue;
  }
  assert.deepEqual(receipts,['1'],'input cannot release hidden or passive output');
  assert.equal(animations.size,1);
  if(scenario==='hidden'){
   now=16;lateDeadline();await tick();
   assert.deepEqual(receipts,['1'],'elapsed hidden deadline retains the pending frame');
   h.visibility(false);
  }else{
   assert.equal(deadlines.size,0,'passive output has no active deadline');
  }
  await animate();
  assert.deepEqual(receipts,scenario==='passive'?['1',null]:['1','2']);
  now=17;await deliver(3);await tick();
  assert.equal(animations.size,0,'next active frame retains the input opportunity');
  assert.equal(deadlines.size,0);
  now=18;await deliver(4);
  assert.equal(animations.size,1,'ordinary pacing resumes after that opportunity');
  assert.equal(deadlines.size,1);
  await animate();await h.click('#detach');
  assert.deepEqual(receipts,scenario==='passive'?['1',null,'3','4']:['1','2','3','4']);
 }
});

test('a rejected stream snapshot requires recovery before compatibility polling can resume',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1},next={...first,generation:2};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame={...raw,session:first.session};
 const calls=[],painted=[];let outgoing;
 const h=harness(async(name,args)=>{
  calls.push(name);
  switch(name){
   case 'phone_tab_requests':case 'workspace_attention_watch':return null;
   case 'open_shell':return first;
   case 'subscribe_local_shell':outgoing=args.stream.onmessage;return null;
   case 'recover_shell':return {owner:next,frame,input_allowed:true};
   case 'ack_shell':case 'poll_shell':return null;
   default:throw Error('unexpected local IPC '+name);
  }
 },undefined,undefined,(_canvas,frame)=>painted.push(frame.revision),{},testChannel(),{mouseCanvas:true});
 let descriptions=0,description='';
 Object.defineProperty(h.el('#cursor-status'),'textContent',{
  get:()=>description,set:value=>{descriptions++;description=value;},configurable:true,
 });
 await h.click('#open');
 await outgoing({owner:first,kind:'update',sequence:'1',frame:channelSnapshot(frame),status:{}});
 assert.equal(painted.length,0);assert.equal(h.el('#input').disabled,true);
 assert.equal(descriptions,0,'a rejected frame must not publish cursor metadata');
 assert.match(h.el('#status').textContent,/Recover the output snapshot/);
 assert.deepEqual(calls,['phone_tab_requests','workspace_attention_watch','open_shell','subscribe_local_shell']);
 await h.click('#recover');
 assert.equal(h.el('#input').disabled,false);assert.equal(h.el('#health').dataset.transport,'poll');
 assert.deepEqual(calls,['phone_tab_requests','workspace_attention_watch','open_shell','subscribe_local_shell','recover_shell','ack_shell','poll_shell']);
 assert.deepEqual(painted,[frame.revision]);
 assert.equal(descriptions,1,'compatibility recovery describes only after its committed paint');
});

test('a missing image resource requests a fresh graphics snapshot on the same PTY',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1},next={...first,generation:2};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame={...raw,session:first.session};
 const incomplete=JSON.parse(channelSnapshot(frame));
 incomplete.rows[0].image_slices=[{column:0,id:'1',slice:0}];
 const painted=[],received=[],acks=[];
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return first;
   case 'subscribe_local_shell':received.push(args.stream.onmessage);return null;
   case 'recover_shell':assert.equal(args.epoch,1);assert.equal(args.frameVersion,CHANNEL_DENSE_VERSION);
    return {owner:next,frame:channelSnapshot(frame),input_allowed:true};
   case 'ack_shell':acks.push(args.epoch);return null;
   default:throw Error('unexpected local IPC '+name);
  }
 },undefined,undefined,(_canvas,frame)=>painted.push(frame.revision),{},testChannel());
 await h.click('#open');
 await received[0]({owner:first,kind:'update',sequence:'1',frame:JSON.stringify(incomplete),status:channelHealth(1)});
 assert.equal(painted.length,0);assert.equal(h.el('#input').disabled,true);assert.deepEqual(acks,[]);
 await h.click('#recover');
 assert.deepEqual(acks,[1]);assert.deepEqual(painted,[String(frame.revision)]);
 assert.equal(received.length,2);assert.equal(h.el('#input').disabled,false);
});

test('the new tab subscription preserves the pressed Split label until the layout changes',async()=>{
 const a={session:'a'.repeat(32),epoch:1,generation:1},b={session:'b'.repeat(32),epoch:2,generation:2};
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const subscribe=deferred();
 let subscribing=false;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return a;
  if(name==='activate_local_tab')return {Ok:{owner:b,input_allowed:true,
   frame:channelSnapshot({...frame,session:b.session,epoch:b.epoch})}};
  if(name==='subscribe_local_shell'&&args.owner.epoch===b.epoch){
   subscribing=true;
   return subscribe.promise;
  }
  return null;
 },undefined,undefined,()=>{},{},testChannel());
 await h.click('#open');
 const opening=h.click('#new-local-tab');await tick();
 const button=h.el('#split-local'),writes=[];
 assert.ok(subscribing);
 assert.equal(button.disabled,false);
 assert.equal(button.textContent,'Split');
 let label=button.textContent;
 Object.defineProperty(button,'textContent',{get:()=>label,set:value=>{writes.push(value);label=value;}});
 subscribe.resolve(null);await opening;await tick();
 assert.deepEqual(writes,[]);
 await h.click('#split-local');
 assert.deepEqual(writes,['Single pane']);
 assert.equal(h.el('#terminal-panes').dataset.split,'right');
});

test('split observations paint the inactive shell and cannot claim live input',async()=>{
 const a={session:'a'.repeat(32),epoch:1,generation:1},b={session:'b'.repeat(32),epoch:2,generation:2};
 const returned={...a,generation:3},c={session:'c'.repeat(32),epoch:3,generation:4};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame=owner=>({...raw,session:owner.session,epoch:owner.epoch});
 const events=[],observers=[],painted=[],adopted=[],writes=[],previewReceipts=[];
 const prefs=new Map([['aether.split-share.columns.v1','58'],['aether.split-share.rows.v1','09'],
  ['aether.local-shell-layout','keep an old roster byte for byte']]);
 const localStorage={getItem:key=>prefs.get(key)??null,setItem:(key,value)=>prefs.set(key,value)};
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return a;
   case 'subscribe_local_shell':events.push(args.stream.onmessage);return null;
   case 'set_local_observer':observers.push(args.observer);return null;
   case 'set_local_observers':return null;
   case 'ack_shell':return null;
   case 'ack_local_stream':previewReceipts.push(args.preview);return null;
   case 'activate_local_tab':{
    const owner=args.targetEpoch===null?(adopted.includes(2)?c:b):returned;
    adopted.push(owner.epoch);
    assert.equal(args.frameVersion,CHANNEL_DENSE_VERSION);
    return {Ok:{owner,frame:channelSnapshot(frame(owner)),input_allowed:true}};
   }
   case 'write_shell':writes.push(args.epoch);return args.bytes.length;
   default:throw Error('unexpected local IPC '+name);
  }
 },undefined,undefined,(canvas,frame)=>painted.push({canvas,epoch:frame.epoch}),{},testChannel(),{localStorage});
 await h.click('#open');await h.click('#new-local-tab');await h.click('#split-local');
 const layout=observers[0].layout;
 const panes=h.el('#terminal-panes'),balance=h.el('#split-balance');
 assert.equal(observers[0].epoch,1);assert.equal(panes.dataset.split,'right');
 assert.equal(h.el('#split-balance-control').hidden,false);
 assert.equal(balance.disabled,false);
 assert.equal(balance.value,'58','a saved width applies when the pair first renders');
 const divider=h.el('#pane-divider');
 let captured=null;
 panes.getBoundingClientRect=()=>({width:506,height:306});
 divider.setPointerCapture=id=>{captured=id;};
 divider.hasPointerCapture=id=>captured===id;
 divider.releasePointerCapture=()=>{captured=null;};
 assert.equal(divider.hidden,false);
 assert.equal(divider.dataset.axis,'columns');
 const drag=(phase,x,id=4)=>divider.handlers[phase]({currentTarget:divider,pointerId:id,clientX:x,clientY:10,
  isPrimary:true,button:0,preventDefault(){}});
 drag('pointerdown',290);
 drag('pointermove',325,8);
 assert.equal(balance.value,'58','other pointers cannot change the layout');
 drag('pointermove',325);
 assert.equal(balance.value,'65');
 assert.equal(prefs.get('aether.split-share.columns.v1'),'58','preview never persists');
 drag('pointercancel',325);
 assert.equal(balance.value,'58');
 assert.equal(captured,null);
 drag('pointerdown',290);
 drag('pointermove',350);
 drag('pointerup',350);
 assert.equal(balance.value,'70');
 assert.equal(prefs.get('aether.split-share.columns.v1'),'70');
 assert.equal(observers.length,1,'drag is visual only; do not rewire passive output');
 assert.deepEqual(adopted,[2]);
 assert.equal(prefs.get('aether.split-share.rows.v1'),'09');
 balance.value='64';balance.handlers.input();
 assert.equal(prefs.get('aether.split-share.columns.v1'),'70','range preview does not overwrite the pointer-committed share');
 balance.handlers.change();
 assert.equal(prefs.get('aether.split-share.columns.v1'),'64');
 assert.equal(panes.style['--first-pane-share'],'64fr');
 assert.equal(panes.style['--second-pane-share'],'36fr');
 assert.equal(balance.getAttribute('aria-valuetext'),'64% left, 36% right');
 assert.equal(observers.length,1,'resizing the display must not replace its observer');
 assert.deepEqual(writes,[],'changing balance must not send terminal input');
 balance.value='91';balance.handlers.input();balance.handlers.change();
 assert.equal(panes.style['--first-pane-share'],'64fr');
 assert.equal(prefs.get('aether.split-share.columns.v1'),'64','invalid input cannot replace saved width');
 const peerSnapshot=channelSnapshot(frame(a));
 let geometry,geometryWrites=0;
 Object.defineProperty(h.el('#peer-canvas').dataset,'geometry',{
  get:()=>geometry,set:value=>{geometryWrites++;geometry=value;},configurable:true,
 });
 await events[1]({owner:b,kind:'update',sequence:'1',frame:null,preview:{layout,...directFrame(peerSnapshot)},status:channelHealth(2)});
 assert.equal(painted.at(-1).canvas,h.el('#peer-canvas'));assert.equal(painted.at(-1).epoch,1);
 const peerRevision=String(BigInt(raw.revision)+1n);
 await events[1]({owner:b,kind:'update',sequence:'2',frame:null,preview:{layout,...passiveDelta(peerSnapshot,peerRevision)},status:channelHealth(2)});
 assert.equal(painted.at(-1).canvas,h.el('#peer-canvas'));assert.equal(painted.at(-1).epoch,1);
 assert.equal(geometry,String(raw.cols)+'x'+raw.rows.length);
 assert.equal(geometryWrites,1,'the passive delta reuses the geometry of its snapshot');
 assert.equal(previewReceipts.at(-1).layout,layout);
 assert.equal(previewReceipts.at(-1).revision,peerRevision);
 assert.deepEqual(adopted,[2]);
 h.el('#input').value='send B';await h.submit();
 await h.click('#focus-peer-pane');
 assert.equal(panes.dataset.split,'left');
 assert.equal(balance.value,'64','balance belongs to the physical side, not the writer');
 assert.equal(h.el('#peer-canvas').dataset.geometry,undefined);
 await events[1]({owner:b,kind:'update',sequence:'3',frame:null,preview:{layout,frame:channelSnapshot(frame(a))},status:channelHealth(2)});
 assert.equal(h.el('#peer-canvas').dataset.geometry,undefined);
 await events[2]({owner:returned,kind:'update',sequence:'1',frame:null,preview:{layout,frame:channelSnapshot(frame(b))},status:channelHealth(1)});
 assert.equal(painted.at(-1).canvas,h.el('#peer-canvas'));assert.equal(painted.at(-1).epoch,2);
 h.el('#input').value='send A';await h.submit();
 assert.deepEqual(adopted,[2,1]);assert.deepEqual(writes,[2,1]);
 h.keydown({key:'D',ctrlKey:true,shiftKey:true,target:{closest:()=>true},preventDefault(){}});
 await tick();
 assert.equal(panes.dataset.nested,'true','a second split divides the focused leaf');
 assert.deepEqual(adopted,[2,1,3]);
 assert.equal(balance.value,'50');
 assert.equal(h.el('#split-balance-label').textContent,'Top sibling height');
 balance.value='10';balance.handlers.input();balance.handlers.change();
 assert.equal(h.el('#active-pane').style['--pane-height'],'90%');
 assert.equal(prefs.get('aether.split-share.rows.v1'),'09','nested shares belong to the tree');
 assert.equal(prefs.get('aether.split-share.columns.v1'),'64');
 assert.equal(prefs.get('aether.local-shell-layout'),'keep an old roster byte for byte');
 await h.click('#split-local');
 assert.equal(h.el('#split-balance-control').hidden,true);
 assert.equal(balance.disabled,true);
});

test('three visible shells rotate a single writer and ACK a retired preview on the same stream',async()=>{
 const own=(epoch,generation)=>({session:String(epoch).repeat(32),epoch,generation});
 const a=own(1,1),b=own(2,2),c=own(3,3),aAgain=own(1,4),d=own(4,5);
 let aReceipts=0;
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame=(owner,revision=raw.revision,firstDense=false)=>
  channelSnapshot({...raw,session:owner.session,epoch:owner.epoch,revision},firstDense);
 const events=[],layouts=[],painted=[],acks=[],writes=[],preferences=[];
 const prefs=new Map([['aether.preview-three-panes','1'],['aether.three-pane-share.columns.v1','57'],
  ['aether.three-pane-share.rows.v1','901'],['aether.split-share.columns.v1','68']]);
 const opening=[b,c,d];
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return a;
   case 'subscribe_local_shell':events.push({handle:args.stream.onmessage,epoch:args.owner.epoch});return null;
   case 'set_local_observers':
    assert.equal(args.observers.length,2);
    assert.ok(args.observers.every(target=>target.epoch!==args.owner.epoch));
    layouts.push({epoch:args.owner.epoch,targets:args.observers});return null;
   case 'set_local_observer':return null;
   case 'ack_shell':return null;
   case 'ack_local_stream':acks.push([args.owner.epoch,args.sequence,args.revision]);return null;
   case 'write_shell':writes.push(args.epoch);return args.bytes.length;
   case 'activate_local_tab':{
    assert.ok(args.targetEpoch===null||args.targetEpoch===1);
    const next=args.targetEpoch===1?{...aAgain,generation:aAgain.generation+aReceipts++}:opening.shift();
    return {Ok:{owner:next,frame:frame(next),input_allowed:true}};
   }
   default:throw Error('unexpected local IPC '+name);
  }
 },undefined,undefined,(canvas,next)=>painted.push({canvas,epoch:next.epoch,rev:next.revision}),{},testChannel(),{localStorage:{getItem:key=>prefs.get(key)??null,setItem:(key,value)=>{preferences.push([key,value]);prefs.set(key,value);}}});
 const event=(owner,seq,preview,active=null)=>({owner,kind:'update',sequence:String(seq),...(active?directFrame(active):{frame:null}),preview,status:channelHealth(owner.epoch)});
 await h.click('#open');await h.click('#new-local-tab');await h.click('#new-local-tab');
 assert.equal(h.el('#split-three-local').disabled,false);
 await h.click('#split-three-local');
 assert.equal(h.el('#terminal-panes').dataset.triple,'true');
 assert.equal(h.el('#active-pane').dataset.slot,'2');
 const panes=h.el('#terminal-panes'), balance=h.el('#split-balance'), stack=h.el('#split-stack-balance');
 const before=layouts.length;
 assert.equal(h.el('#split-stack-control').hidden,false);
 assert.equal(balance.value,'57','stored three-pane width is restored');
 assert.equal(stack.value,'50','invalid three-pane height is ignored');
 balance.value='61';balance.handlers.input();
 stack.value='40';stack.handlers.input();
 assert.equal(prefs.get('aether.three-pane-share.columns.v1'),'57');
 assert.equal(prefs.get('aether.three-pane-share.rows.v1'),'901');
 balance.handlers.change();stack.handlers.change();
 assert.deepEqual(preferences,[['aether.three-pane-share.columns.v1','61'],['aether.three-pane-share.rows.v1','40']]);
 assert.equal(prefs.get('aether.split-share.columns.v1'),'68');
 assert.equal(panes.style['--first-pane-share'],'61fr');
 assert.equal(panes.style['--top-stack-share'],'40fr');
 assert.equal(stack.getAttribute('aria-valuetext'),'40% top right, 60% bottom right');
 assert.equal(layouts.length,before);
 assert.ok(!preferences.some(([key])=>key.startsWith('aether.split-share.')));
 assert.deepEqual(writes,[]);
 const zoom=h.el('#maximize-active-pane'), slot=h.el('#active-pane').dataset.slot;
 const streamCount=events.length, persistBefore=preferences.length;
 assert.equal(zoom.hidden,false);
 h.click('#maximize-active-pane');
 assert.equal(zoom.getAttribute('aria-pressed'),'true');
 assert.equal(panes.dataset.maximized,'true');
 assert.equal(panes.dataset.triple,'true');
 assert.equal(h.el('#active-pane').dataset.slot,slot);
 assert.equal(balance.disabled,true);
 assert.equal(stack.disabled,true);
 h.click('#maximize-active-pane');
 assert.equal(zoom.getAttribute('aria-pressed'),'false');
 assert.equal(panes.dataset.maximized,'');
 assert.equal(panes.style['--first-pane-share'],'61fr');
 assert.equal(panes.style['--top-stack-share'],'40fr');
 assert.equal(preferences.length,persistBefore);
 assert.equal(events.length,streamCount);
 assert.equal(layouts.length,before);
 const columnHandle=h.el('#pane-divider'), rowHandle=h.el('#pane-stack-divider');
 panes.getBoundingClientRect=()=>({width:506,height:306});
 for(const [handle,other,x,y,dx,dy,key,control,beforeShare,afterShare] of [
  [columnHandle,rowHandle,300,80,10,0,'columns',balance,'61','63'],
  [rowHandle,columnHandle,450,120,0,9,'rows',stack,'40','43'],
 ]){
  let held=null;
  handle.setPointerCapture=id=>{held=id;};
  handle.hasPointerCapture=id=>held===id;
  handle.releasePointerCapture=()=>{held=null;};
  const gesture=(element,phase,clientX,clientY)=>element.handlers[phase]({currentTarget:element,
   pointerId:4,isPrimary:true,button:0,clientX,clientY,preventDefault(){}});
  const saved='aether.three-pane-share.'+key+'.v1';
  assert.equal(handle.hidden,false);
  gesture(handle,'pointerdown',x,y);
  gesture(other,'pointerup',x+dx,y+dy);
  gesture(handle,'pointermove',x+dx,y+dy);
  assert.equal(control.value,afterShare);
  assert.equal(prefs.get(saved),beforeShare);
  gesture(handle,'pointerup',x+dx,y+dy);
  assert.equal(prefs.get(saved),afterShare);
  assert.equal(held,null);
 }
 assert.equal(balance.value,'63');
 assert.equal(stack.value,'43');
 assert.equal(prefs.get('aether.split-share.columns.v1'),'68');
 assert.equal(events.length,streamCount);
 assert.equal(layouts.length,before);
 const [slotA,slotB]=layouts.at(-1).targets;
 assert.deepEqual([slotA.epoch,slotB.epoch],[1,2]);
 const sendC=events.at(-1).handle;
 await sendC(event(c,1,{layout:slotA.layout,...directFrame(frame(a,17,true))},frame(c,raw.revision,true)));
 await sendC(event(c,2,{layout:slotB.layout,frame:frame(b,2)}));
 assert.deepEqual(painted.slice(-2).map(item=>[item.canvas===h.el('#preview-canvas-1')?1:2,item.epoch,item.rev]),[[1,1,'17'],[2,2,'2']]);
 h.el('#input').value='write only C';await h.submit();
 await h.click('#split-three-local');
 assert.equal(h.el('#split-stack-control').hidden,true);
 assert.equal(stack.disabled,true);
 await h.click('#split-three-local');
 assert.equal(stack.value,'43');
 const newerA=layouts.at(-1).targets[0];
 assert.notEqual(newerA.layout,slotA.layout);
 const count=painted.length;
 await sendC(event(c,3,{layout:slotA.layout,frame:'obsolete wrong frame'}));
 assert.equal(painted.length,count);
 assert.equal(h.el('#input').disabled,false);
 assert.deepEqual(acks,[[3,'1',String(raw.revision)],[3,'2',null],[3,'3',null]]);
 await h.click('#focus-preview-pane-1');
 assert.equal(events.at(-1).epoch,1);
 assert.equal(h.el('#active-pane').dataset.slot,'0');
 assert.equal(balance.value,'63');
 assert.equal(stack.value,'43');
 assert.deepEqual(Array.from(layouts.at(-1).targets,target=>target.epoch),[2,3]);
 h.el('#input').value='write only A';await h.submit();
 await h.click('#new-local-tab');
 assert.equal(events.at(-1).epoch,4);
 assert.equal(h.el('#active-pane').dataset.slot,'');
 assert.equal(h.el('#local-tab-list').options.length,4);
 assert.equal(h.el('#preview-pane-1').hidden,true);
 assert.equal(h.el('#preview-pane-2').hidden,true);
 const original=h.el('#workspace-group-tab-list').options.find(tab=>tab.dataset.paneKey==='1');
 assert.ok(original,'the original tab retains its selected pane');
 await original.handlers.click();
 assert.equal(h.el('#active-pane').dataset.slot,'0');
 assert.deepEqual(Array.from(layouts.at(-1).targets,target=>target.epoch),[2,3]);
 assert.equal(balance.value,'63');assert.equal(stack.value,'43');
 assert.deepEqual(writes,[3,1]);
});

test('directional palette actions move the single writer by visible layout, not the tab roster',async()=>{
 const own=(epoch,generation)=>({session:String(epoch).repeat(32),epoch,generation});
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const activations=[],writes=[],pending=deferred();
 let blockWrite=true;
 let opened=1,generation=1;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return own(1,1);
   case 'activate_local_tab':{
    const next=args.targetEpoch??++opened, owner=own(next,++generation);
    activations.push(next);
    return {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch:next}),input_allowed:true}};
   }
   case 'write_shell':
    writes.push(args.epoch);
    if(blockWrite)await pending.promise;
    return args.bytes.length;
   default:return null;
  }
 },undefined,undefined,undefined,{},testChannel(),
 {localStorage:{getItem:key=>key==='aether.preview-three-panes'?'1':null}});
 let focused=0;
 h.el('#ime-input').focus=()=>focused++;
 const choose=async(direction,active)=>{
  h.click('#command-palette-open');
  const query=h.el('#command-palette-query'), dialog=h.el('#command-palette');
  query.value='focus pane '+direction;query.handlers.input();
  const results=h.el('#command-palette-results').options;
  assert.equal(results.length,1);
  const button=results[0].children[0];
  assert.equal(button.getAttribute('aria-disabled'),active?null:'true');
  const count=activations.length, previous=focused;
  await button.click();await tick();
  assert.equal(activations.length,count+(active?1:0));
  assert.equal(dialog.open,!active);
  if(active)assert.ok(focused>previous,'the selected pane owns keyboard focus');
  else h.click('#command-palette-open');
 };
 await h.click('#open');
 for(let i=0;i<3;i++)await h.click('#new-local-tab');
 await h.click('#split-three-local'); // Shell 4 is lower-right; shell 3 is parked.
 const input=h.el('#input');
 input.value='write before switching from Shell 4';
 const receipt=h.submit();
 await tick();
 const query=h.el('#command-palette-query'), dialog=h.el('#command-palette');
 const list=h.el('#command-palette-results');
 list.querySelectorAll=()=>list.options.map(item=>item.children[0]);
 h.click('#command-palette-open');
 for(const term of ['下一个窗格','上一个窗格','最近窗格']){
  query.value=term;query.handlers.input();
  const blocked=list.querySelectorAll()[0];
  assert.equal(blocked.getAttribute('aria-disabled'),'true',term);
  assert.equal(blocked.children[0].children[0].textContent,'Wait for the current terminal input to finish.');
  await blocked.click();
  assert.equal(dialog.open,true);
 }
 query.value='focus pane up';query.handlers.input();
 const button=list.querySelectorAll()[0];
 let cursor=query;
 button.focus=()=>{cursor=button;};
 input.focus=()=>{cursor=input;};
 button.focus();
 assert.equal(button.getAttribute('aria-disabled'),'true');
 assert.equal(button.children[0].children[0].textContent,'Wait for the current terminal input to finish.');
 const enter=()=>dialog.handlers.keydown({key:'Enter',target:cursor,preventDefault(){}});
 enter();await tick();
 assert.equal(dialog.open,true);
 assert.equal(input.value,'write before switching from Shell 4');
 assert.equal(h.el('#active-pane').dataset.slot,'2');
 assert.deepEqual(writes,[4]);
 blockWrite=false;pending.resolve();await receipt;
 assert.equal(input.value,'');
 assert.equal(dialog.open,true);
 assert.equal(query.value,'focus pane up');
 assert.equal(list.querySelectorAll()[0],button);
 assert.ok(cursor===button,'write completion must not steal focus from the open palette');
 assert.equal(button.getAttribute('aria-disabled'),null);
 enter();await tick();
 assert.equal(dialog.open,false);
 assert.equal(activations.at(-1),2);
 await choose('right',false);
 await choose('left',true);assert.equal(activations.at(-1),1);
 await choose('down',false);
 await choose('right',true);assert.equal(activations.at(-1),2);
 h.el('#input').value='write only to the selected pane';await h.submit();
 assert.deepEqual(writes,[4,2]);
 await choose('left',true);assert.equal(activations.at(-1),1);
 const stackBalance=h.el('#split-stack-balance');
 stackBalance.value='40';stackBalance.handlers.input();
 await choose('right',true);assert.equal(activations.at(-1),4,'longer actual shared edge now wins');
 await choose('up',true);assert.equal(activations.at(-1),2);
 assert.equal(h.el('#terminal-panes').dataset.triple,'true');
 await h.click('#split-three-local'); // A non-split tab roster offers no directions.
 await choose('left',false);
 await h.click('#split-local');
 await choose('up',false);
 await choose('left',true);assert.equal(activations.at(-1),1);
 assert.equal(h.el('#terminal-panes').dataset.split,'left');
});

test('directional palette stays blocked until both accepted terminal key receipts settle',async()=>{
 const own=(epoch,generation)=>({session:String(epoch).repeat(32),epoch,generation});
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const [first,second]=[deferred(),deferred()];
 const keys=[],activations=[];
 let generation=1;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return own(1,1);
  if(name==='activate_local_tab'){
   const target=args.targetEpoch??2,owner=own(target,++generation);
   activations.push(target);
   return {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch:target}),input_allowed:true}};
  }
  if(name==='key_event_shell'){
   keys.push([args.epoch,args.event.name]);
   return args.event.name==='a'?first.promise:second.promise;
  }
  return null;
 },undefined,undefined,undefined,{},testChannel());
 await h.click('#open');await h.click('#new-local-tab');await h.click('#split-local');
 for(const key of ['a','b'])h.el('canvas').handlers.keydown({key,preventDefault(){}});
 await tick();
 const query=h.el('#command-palette-query'), dialog=h.el('#command-palette');
 const list=h.el('#command-palette-results');
 list.querySelectorAll=()=>list.options.map(item=>item.children[0]);
 h.click('#command-palette-open');
 query.value='focus pane left';query.handlers.input();
 const result=list.querySelectorAll()[0];
 const enter=()=>dialog.handlers.keydown({key:'Enter',target:query,preventDefault(){}});
 assert.deepEqual(keys,[[2,'a']]);
 assert.equal(result.getAttribute('aria-disabled'),'true');
 enter();await tick();
 assert.equal(dialog.open,true);assert.deepEqual(activations,[2]);
 first.resolve();await tick();
 assert.deepEqual(keys,[[2,'a'],[2,'b']]);
 assert.equal(result.getAttribute('aria-disabled'),'true');
 enter();await tick();
 assert.equal(dialog.open,true);assert.deepEqual(activations,[2]);
 second.resolve();await tick();
 assert.equal(dialog.open,true);
 assert.equal(query.value,'focus pane left');
 assert.equal(list.querySelectorAll()[0],result);
 assert.equal(result.getAttribute('aria-disabled'),null);
 enter();await tick();
 assert.equal(dialog.open,false);assert.deepEqual(activations,[2,1]);
 assert.deepEqual(keys,[[2,'a'],[2,'b']]);
});

for(const [closed,expectedSplit,expectedPeer] of [[3,'right',1],[1,'top',3]]){
 test(`closing visible shell ${closed} preserves the other two panes and never selects parked shell 4`,async()=>{
  const own=(epoch,generation)=>({session:String(epoch).repeat(32),epoch,generation});
  const a=own(1,1),b=own(2,2),c=own(3,3),d=own(4,4);
  const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
  const frame=owner=>channelSnapshot({...raw,session:owner.session,epoch:owner.epoch});
  const opening=[b,c,d], seen=[], previews=[],writes=[];
  let generation=4;
  const h=harness(async(name,args)=>{
   switch(name){
    case 'open_shell':return a;
    case 'subscribe_local_shell':if(args.observer)previews.push(args.observer.epoch);return null;
    case 'ack_shell':return null;
    case 'set_local_observers':return null;
    case 'set_local_observer':if(args.observer)previews.push(args.observer.epoch);return null;
    case 'close_shell':seen.push(['close',args.epoch]);return {cleanup_pending:false};
    case 'write_shell':writes.push(args.epoch);return args.bytes.length;
    case 'activate_local_tab':{
     const next=args.targetEpoch===null?opening.shift():own(args.targetEpoch,++generation);
     seen.push(['activate',args.owner?.epoch??null,next.epoch]);
     return {Ok:{owner:next,frame:frame(next),input_allowed:true}};
    }
    default:throw Error('unexpected local IPC '+name);
   }
  },undefined,undefined,undefined,{},testChannel(),{localStorage:{getItem:key=>key==='aether.preview-three-panes'?'1':null}});
  await h.click('#open');
  for(let i=0;i<3;i++)await h.click('#new-local-tab');
  await h.el('#local-tab-list').options.find(tab=>tab.dataset.epoch===String(closed)).handlers.click();
  await tick();await tick();
  await h.click('#split-three-local');
  assert.equal(h.el('#terminal-panes').dataset.triple,'true');
  await h.click('#close');
  assert.deepEqual(seen.slice(-2),[['close',closed],['activate',null,2]]);
  assert.equal(h.el('#terminal-panes').dataset.triple,'');
  assert.equal(h.el('#terminal-panes').dataset.split,expectedSplit);
  assert.equal(previews.at(-1),expectedPeer);
  assert.equal(h.el('#input').disabled,false);
  h.el('#input').value='surviving shell only';await h.submit();
  assert.deepEqual(writes,[2]);
 });
}

for(const [removed,expectedSplit,expectedPeer] of [[3,'right',1],[1,'top',3]]){
 test(`refresh dropping passive shell ${removed} retains the active writer and exact surviving split`,async()=>{
  const own=(epoch,generation)=>({session:String(epoch).repeat(32),epoch,generation});
  const [a,b,c,d]=[1,2,3,4].map(epoch=>own(epoch,epoch)),returned=own(2,5);
  const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
  const frame=owner=>channelSnapshot({...raw,session:owner.session,epoch:owner.epoch});
  const opening=[b,c,d],seen=[],acks=[],painted=[],targets=[];
  const listeners=[];
  const h=harness(async(name,args)=>{
   switch(name){
    case 'open_shell':return a;
    case 'subscribe_local_shell':listeners.push(args.stream.onmessage);return null;
    case 'ack_shell':return null;
    case 'set_local_observers':targets.push(...args.observers);return null;
    case 'set_local_observer':targets.push(args.observer);return null;
    case 'list_local_shells':return [1,2,3,4].filter(value=>value!==removed);
    case 'ack_local_stream':acks.push([args.owner.epoch,args.sequence,args.revision]);return null;
    case 'write_shell':seen.push(['write',args.epoch]);return args.bytes.length;
    case 'activate_local_tab':{
     const next=args.targetEpoch===null?opening.shift():returned;
     seen.push(['activate',next.epoch]);return {Ok:{owner:next,frame:frame(next),input_allowed:true}};
    }
    default:throw Error('unexpected local IPC '+name);
   }
  },undefined,undefined,(canvas,frame)=>painted.push([canvas,frame.epoch]),{},testChannel(),
    {localStorage:{getItem:key=>key==='aether.preview-three-panes'?'1':null}});
  await h.click('#open');
  for(let i=0;i<3;i++)await h.click('#new-local-tab');
  h.el('#local-tab-list').options.find(tab=>tab.dataset.epoch==='2').handlers.click();await tick();
  await h.click('#split-three-local');
  assert.equal(h.el('#terminal-panes').dataset.triple,'true');
  const old=targets.find(target=>target?.epoch===removed);
  const listener=listeners.at(-1);
  const event=(seq,preview)=>({owner:returned,kind:'update',sequence:String(seq),frame:null,preview,status:channelHealth(2)});
  await listener(event(1,{layout:old.layout,frame:frame(removed===1?a:c)}));
  assert.equal(painted.at(-1)[1],removed);
  const size=seen.length;
  h.el('#input').value='unsent draft on B';
  await h.click('#manage-local');
  assert.equal(h.el('#terminal-panes').dataset.triple,'');
  assert.equal(h.el('#terminal-panes').dataset.split,expectedSplit);
  assert.equal(targets.at(-1).epoch,expectedPeer);
  assert.notEqual(targets.at(-1).layout,old.layout);
  assert.equal(h.el('#input').value,'unsent draft on B');
  assert.equal(h.el('#input').disabled,false);
  assert.equal(h.el('#local-tab-list').options.find(tab=>tab.dataset.epoch==='2').attributes.get('aria-current'),'true');
  assert.ok(h.el('#local-tab-list').options.some(tab=>tab.dataset.epoch==='4'));
  assert.equal(seen.length,size);
  const paints=painted.length;
  await listener(event(2,{layout:old.layout,frame:'obsolete malformed preview'}));
  assert.equal(painted.length,paints);
  assert.deepEqual(acks,[[2,'1',null],[2,'2',null]]);
  await listener(event(3,{layout:targets.at(-1).layout,frame:frame(expectedPeer===1?a:c)}));
  assert.deepEqual(painted.at(-1),[h.el('#peer-canvas'),expectedPeer]);
  await h.submit();
  assert.deepEqual(seen.slice(size),[['write',2]]);
 });
}

test('SSH terminal recovers the same grid on a new generation and reattaches read-only',async()=>{
 const old={session:'a'.repeat(32),epoch:1,generation:1},next={...old,generation:2},readonly={...old,generation:4};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),session:old.session,epoch:1};
 const seen=[];let first=true,linkLost=false;
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');seen.push(action);
  if(action.operation==='open'){assert.equal(action.destination,'ubuntu@192.0.2.10');return old;}
  if(action.operation==='attach')return {owner:readonly,frame};
  const c=action.command;
  switch(c.kind){
   case 'poll':if(linkLost)throw Error('SSH link ended');if(first){first=false;return {kind:'snapshot',frame};}return null;
   case 'status':return {epoch:1,exited:false,drained:false,write_error:null,unsupported:'0',dropped_reply_bytes:'0'};
   case 'ack':case 'detach':return null;
   case 'close':return {cleanup_pending:false};
   case 'recover':assert.equal(c.owner.generation,1);linkLost=false;return {owner:next,frame,input_allowed:true};
   case 'write':assert.equal(c.owner.generation,2);return c.bytes.length;
   default:throw Error(c.kind);
  }
 });
 h.el('#ssh-terminal-host').value='ubuntu@192.0.2.10';await h.submitSsh();
 assert.equal(h.el('#input').disabled,false);
 linkLost=true;await [...h.timers.values()][0]();assert.equal(h.el('#input').disabled,true);
 assert.match(h.el('#status').textContent,/SSH terminal paused/);
 await h.click('#recover');assert.equal(h.el('#input').disabled,false);
 h.el('#input').value='echo ready';await h.submit();
 assert.equal(seen.filter(a=>a.command?.kind==='write').length,1);
 h.el('#input').value='same remote only';
 await h.click('#detach');assert.equal(h.el('#open-ssh').disabled,true);
 await h.click('#attach');assert.equal(h.el('#input').disabled,true);
 assert.match(h.el('#status').textContent,/SSH shell in view-only mode/);
 assert.equal(h.el('#input').value,'same remote only');
 await h.click('#close');assert.equal(seen.at(-1).command.owner.generation,4);
 assert.equal(h.el('#open-ssh').disabled,false);
});

test('SSH batched polling acknowledges painted frames through the final drain',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),
  session:owner.session,epoch:1,revision:1};
 const delta={...frame,base_revision:1,revision:2,rows:[]};
 const status={...channelHealth(1),poll_with_status:true};
 const replies=[
  {update:{kind:'snapshot',frame},status},
  {update:{kind:'delta',frame:delta},status:{...status,exited:true,drained:true}},
  {update:null,status:{...status,exited:true,drained:true}},
 ];
 const receipts=[],painted=[];
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return {owner,poll_with_status:true};
  const command=action.command;
  assert.equal(command.kind,'poll_with_status');
  assert.equal(command.owner.generation,1);
  assert.equal(command.ack_revision,painted.at(-1)??null);
  receipts.push(command.ack_revision);
  return replies.shift();
 },undefined,undefined,(_canvas,frame)=>painted.push(frame.revision));
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 const poll=[...h.timers.values()][0];
 assert.deepEqual(receipts,[null]);
 await poll();
 assert.equal(h.el('#input').disabled,true);
 assert.equal(h.timers.size,1);
 await poll();
 assert.deepEqual(receipts,[null,1,2]);
 assert.equal(h.timers.size,0);
});

for(const version of [CHANNEL_RENDITION_VERSION,SSH_DENSE_FRAME_VERSION]){
test(`SSH v${version} polling restarts with a snapshot after acknowledging recovery`,async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1},next={...first,generation:2};
 const compat={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),
  session:first.session,epoch:1,revision:3};
 const status={...channelHealth(1),poll_with_status:true,packed_frame_version:version};
 const stamp=revision=>({version,session:first.session,epoch:'1',revision,layout:String(compat.layout),
  screen:'primary',resource_generation:'1',cursor_row:0,cursor_col:0,cursor_visible:true,
  cursor_shape:'block',pending_wrap:false});
 const row=(text,wrapped=false)=>version===SSH_DENSE_FRAME_VERSION
  ? {wrapped,columns:1,cell_bytes:Buffer.from([255,255,255,0,0,0,0,1,1]).toString('base64'),text}
  : packedRow({wrapped,cells:[{text,width:1,style:0,foreground:'#ffffff',background:'#000000'}]});
 const snapshot=(revision,text)=>({kind:'snapshot',stamp:stamp(revision),cols:1,rows:[row(text,true),row('Y')]});
 const delta={kind:'delta',stamp:stamp('2'),base_revision:'1',rows:[{index:0,row:row('B')}]};
 const commands=[],painted=[];
 const h=harness(async(_name,{action})=>{
  if(action.operation==='open')return {owner:first,poll_with_status:true,packed_frame_version:version};
  const command=action.command;
  commands.push([command.kind,command.owner.generation,command.ack_revision??command.revision,command.snapshot]);
  switch(command.kind){
   case 'poll_packed':{
    assert.equal(command.frame_version,version===SSH_DENSE_FRAME_VERSION?version:undefined);
    const frame=command.owner.generation===2?snapshot('3','C'):command.snapshot?snapshot('1','A'):delta;
    return {status,update:frame,frame_bytes:JSON.stringify(frame).length};
   }
   case 'recover':return {owner:next,frame:compat,input_allowed:true};
   case 'poll':case 'ack':return null;
   case 'status':return status;
   default:throw Error(command.kind);
  }
 },undefined,undefined,(_canvas,frame)=>painted.push(frame.revision),{},undefined,{mouseCanvas:true});
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 await h.click('#copy-visible');
 const expected=version===SSH_DENSE_FRAME_VERSION?'AY':'A\nY';
 assert.equal(h.el('#history-output').value,expected);
 h.pointer('pointerdown',{clientX:300,clientY:75});
 h.pointer('pointermove',{clientX:300,clientY:225,buttons:1});
 h.pointer('pointerup',{clientX:300,clientY:225});
 assert.equal(h.el('#copy-selection').disabled,false);
 h.el('#history-output').select=()=>{};
 await h.click('#copy-selection');
 assert.equal(h.el('#history-output').value,expected);
 await [...h.timers.values()][0]();
 await h.click('#recover');
 await [...h.timers.values()][0]();
 assert.deepEqual(commands,[
  ['poll_packed',1,undefined,true],['poll_packed',1,'1',false],
  ['recover',1,undefined,undefined],['ack',2,3,undefined],['poll',2,undefined,undefined],
  ['status',2,undefined,undefined],['poll_packed',2,undefined,true],
 ]);
 assert.deepEqual([...new Set(painted)],['1','2',3,'3']);
 assert.equal(h.el('#input').disabled,false);
});
}

function sshPackedSnapshot(owner,revision){
 const stamp={version:SSH_DENSE_FRAME_VERSION,session:owner.session,epoch:String(owner.epoch),
  revision,layout:'1',resource_generation:String(owner.epoch),screen:'primary',cursor_row:0,cursor_col:0,
  cursor_visible:true,cursor_shape:'block',pending_wrap:false};
 const row=packedRow({wrapped:false,cells:[{text:'X',width:1,style:0,foreground:'#ffffff',background:'#000000'}]});
 const frame={kind:'snapshot',stamp,cols:1,rows:[row]};
 return {owner,frame,frame_version:SSH_DENSE_FRAME_VERSION,frame_bytes:JSON.stringify(frame).length};
}

for(const [label,inputAllowed,fitEnabled] of [['writable',true,true],['read-only',false,true],['manual sizing',true,false]]){
test(`packed SSH reactivation applies settled viewport fit only when eligible (${label})`,async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1};
 const second={...first,session:'b'.repeat(32)},returned={...first,generation:2};
 const firstView='c'.repeat(32),secondView='d'.repeat(32),revision='9';
 const receipt=deferred(),resizes=[];
 const status={...channelHealth(1),poll_with_status:true,packed_frame_version:SSH_DENSE_FRAME_VERSION};
 let observeFit;
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return {owner:first,view_id:firstView};
  if(action.operation==='open_view')return {view_id:secondView,response:{owner:second}};
  if(action.operation==='view'){
   const response=action.action.operation==='reactivate'
    ? {...sshPackedSnapshot(returned,revision),input_allowed:inputAllowed} : null;
   return {view_id:action.view_id,response};
  }
  const {command}=action;
  switch(command.kind){
   case 'poll':return null;
   case 'status':return channelHealth(1);
   case 'poll_packed':return command.ack_revision===revision?receipt.promise:{update:null,status};
   case 'resize':resizes.push([command.owner.session,command.owner.generation,command.rows,command.cols]);return null;
   default:throw Error(command.kind);
  }
 },undefined,undefined,undefined,undefined,undefined,{
  ResizeObserver:class{constructor(fn){observeFit=fn}observe(){}},
  getComputedStyle:()=>({}),
 });
 const viewport=h.el('#active-pane .viewport');
 let rows=27,cols=94;
 viewport.getBoundingClientRect=()=>({height:rows*24,width:cols*12});
 viewport.offsetWidth=viewport.clientWidth=0;
 h.el('#ssh-terminal-host').value='first';await h.submitSsh();
 h.el('#ssh-terminal-host').value='second';await h.submitSsh();
 rows=19;cols=63;observeFit();await tick();
 assert.deepEqual(resizes.at(-1),[second.session,second.generation,rows,cols]);
 if(!fitEnabled){const fit=h.el('#fit-size');fit.checked=false;fit.handlers.change();}
 const tab=h.el('#ssh-view-tab-list').children.find(tab=>tab.dataset.sshView===firstView);
 const reactivating=tab.handlers.click();await tick();
 assert.equal(h.el('#resize').disabled,true);
 assert.deepEqual(resizes.filter(([,generation])=>generation===returned.generation),[]);
 receipt.resolve({update:null,status});await reactivating;await tick();
 assert.equal(h.el('#resize').disabled,!inputAllowed);
 assert.match(h.el('#status').textContent,inputAllowed?/first active/:/first · Read only/);
 assert.deepEqual(resizes.filter(([,generation])=>generation===returned.generation),
  inputAllowed&&fitEnabled?[[returned.session,returned.generation,rows,cols]]:[]);
});
}

test('a search keeps keyboard focus during SSH startup, fallback and workspace restore',async()=>{
 const local={session:'a'.repeat(32),epoch:1,generation:1};
 const remote={session:'b'.repeat(32),epoch:1,generation:1};
 const id='c'.repeat(32),catalogId='d'.repeat(32);
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 for(const gate of ['park','open','poll','refused','return','restore']){
  const storage=layoutStorage(null),focuses=[];
  if(gate==='restore')saveMixedWorkspaceLayout({version:1,local:null,
   views:[{id,kind:'ssh',catalogId}],order:[id],active:id},storage);
  const h=harness(async(name,args)=>{
   const action=args?.action;
   if(name==='open_shell')return local;
   if(name==='park_local_tab_for_ssh'&&gate==='park')h.focus('#library-query');
   if(name==='activate_local_tab')return {Ok:{owner:{...local,generation:2},
    frame:{...frame,session:local.session},input_allowed:true}};
   if(name!=='ssh_terminal')return null;
   if(action.operation==='open_view'){
    if(gate==='open'||gate==='refused')h.focus('#library-query');
    if(gate==='refused')return {error:'Synthetic SSH refusal'};
    return {view_id:id,response:{owner:remote}};
   }
   if(action.operation==='restore_view'){
    h.focus('#library-query');
    return {view_id:id,response:{owner:remote,frame:{...frame,session:remote.session}}};
   }
   if(action.operation==='view'){
    if(gate==='return')h.focus('#library-query');
    return {view_id:id,response:null};
   }
   if(action.command?.kind==='poll'&&gate==='poll')h.focus('#library-query');
   if(action.command?.kind==='status')return channelHealth(1);
   return null;
  },undefined,undefined,undefined,storage);
  if(gate!=='restore')await h.click('#open');
  for(const target of ['#ime-input','canvas'])h.el(target).focus=()=>focuses.push(target);
  h.focus('body');
  if(gate==='restore')await h.click('#restore-local-layout');
  else{
   h.el('#ssh-terminal-host').value='mock.invalid';await h.submitSsh();
   if(gate==='return'){
    assert.deepEqual(focuses,['#ime-input']);
    focuses.length=0;
    await h.click('#return-to-local-view');
   }
  }
  assert.equal(h.el('#input').disabled,gate==='restore',gate);
  assert.equal(h.el('#terminal-content').ownerDocument.activeElement,h.el('#library-query'),gate);
  assert.deepEqual(focuses,[],gate);
 }
});

test('a newly writable SSH tab identifies its writer before a slow first poll',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1};
 const second={...first,session:'b'.repeat(32)};
 const firstView='c'.repeat(32),secondView='d'.repeat(32),receipt=deferred();
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return {owner:first,view_id:firstView};
  if(action.operation==='open_view')return {view_id:secondView,response:{owner:second}};
  if(action.operation==='view')return {view_id:action.view_id,response:null};
  if(action.command?.kind==='status')return channelHealth(1);
  if(action.command?.kind==='poll')return action.command.owner.session===second.session?receipt.promise:null;
  throw Error('unexpected SSH command');
 });
 const selected=()=>h.el('#ssh-view-tab-list').children
   .filter(tab=>tab.getAttribute('aria-current')==='true').map(tab=>tab.dataset.sshView);
 h.el('#ssh-terminal-host').value='first';await h.submitSsh();
 assert.deepEqual(selected(),[firstView]);
 h.el('#ssh-terminal-host').value='second';const opening=h.submitSsh();await tick();
 assert.equal(h.el('#input').disabled,false);
 assert.equal(h.el('#send').disabled,false);
 assert.deepEqual(selected(),[secondView]);
 assert.equal(h.el('#terminal-empty').hidden,true);
 assert.ok(h.el('#ssh-view-tab-list').children.every(tab=>tab.disabled),'no second switch while opening');
 receipt.resolve(null);await opening;
 assert.deepEqual(selected(),[secondView]);
 assert.equal(h.el('#ssh-view-tab-list').children[0].disabled,false);
});

for(const inputAllowed of [true,false]){
test(`SSH tab activation focuses the rendered ${inputAllowed?'input':'read-only canvas'} after its first receipt`,async()=>{
 const local={session:'a'.repeat(32),epoch:1,generation:1};
 const remote={session:'b'.repeat(32),epoch:1,generation:1};
 const returned={...remote,generation:2},viewId='c'.repeat(32),receipt=deferred();
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const status={...channelHealth(1),poll_with_status:true,packed_frame_version:SSH_DENSE_FRAME_VERSION};
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return local;
   case 'poll_shell':case 'ack_shell':case 'park_local_tab_for_ssh':return null;
   case 'activate_local_tab':return {Ok:{owner:{...local,generation:2},
    frame:{...frame,session:local.session},input_allowed:true}};
   case 'ssh_terminal':{
    const {action}=args;
    if(action.operation==='open_view')return {view_id:viewId,response:{owner:remote}};
    if(action.operation==='view')return {view_id:viewId,response:action.action.operation==='reactivate'
     ? {...sshPackedSnapshot(returned,'9'),input_allowed:inputAllowed}:null};
    if(action.command?.kind==='status')return channelHealth(1);
    if(action.command?.kind==='poll')return null;
    if(action.command?.kind==='poll_packed')return receipt.promise;
   }
  }
  throw Error('unexpected SSH focus IPC '+name);
 });
 const focuses=[],empty=h.el('#terminal-empty');
 for(const target of ['#open','#ime-input','canvas'])h.el(target).focus=()=>focuses.push([target,empty.hidden]);
 await h.click('#open');focuses.length=0;
 h.el('#ssh-terminal-host').value='remote';await h.submitSsh();
 const openedFocus=focuses.slice();
 await h.click('#return-to-local-view');focuses.length=0;
 const switching=h.el('#ssh-view-tab-list').children[0].handlers.click();await tick();
 assert.deepEqual(focuses,[],'a pending snapshot does not move the focus to terminal input');
 assert.equal(h.el('#input').disabled,true);
 receipt.resolve({update:null,status});await switching;
 assert.deepEqual(focuses,[[inputAllowed?'#ime-input':'canvas',true]]);
 assert.deepEqual(openedFocus,[['#ime-input',true]],'opening from another owner focuses the live terminal');
});
}

test('SSH fetches the first delta with the packed recovery and read-only acknowledgment',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1},recovered={...first,generation:2};
 const reader={...first,generation:4},revision='9007199254740993';
 const followup='9007199254740994',firstPoll=deferred();
 const snapshot=sshPackedSnapshot(recovered,revision);
 const update={kind:'delta',stamp:{...snapshot.frame.stamp,revision:followup},
  base_revision:revision,rows:[{index:0,row:snapshot.frame.rows[0]}]};
 const status={...channelHealth(1),poll_with_status:true,packed_frame_version:SSH_DENSE_FRAME_VERSION};
 const requests=[];
 const h=harness(async(_name,{action})=>{
  if(action.operation==='open')return {owner:first};
  if(action.operation==='attach')return sshPackedSnapshot(reader,revision);
  const command=action.command;
  requests.push([command.kind,command.owner.generation,command.ack_revision,command.snapshot]);
  switch(command.kind){
   case 'recover':return {...snapshot,input_allowed:true};
   case 'poll':case 'detach':return null;
   case 'status':return channelHealth(1);
   case 'poll_packed':return command.owner.generation===2&&command.ack_revision===revision
    ? firstPoll.promise : {update:null,status};
   default:throw Error(command.kind);
  }
 });
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 const recovering=h.click('#recover');await tick();
 assert.equal(h.el('#input').disabled,true);
 assert.deepEqual(requests.at(-1),['poll_packed',2,revision,false]);
 firstPoll.resolve({update,status,frame_bytes:JSON.stringify(update).length});
 await recovering;
 assert.equal(h.el('#input').disabled,false);
 await [...h.timers.values()][0]();
 await h.click('#detach');await h.click('#attach');
 assert.equal(h.el('#input').disabled,true);
 assert.deepEqual(requests,[
  ['poll',1,undefined,undefined],['status',1,undefined,undefined],
  ['recover',1,undefined,undefined],['poll_packed',2,revision,false],['poll_packed',2,followup,false],
  ['detach',2,undefined,undefined],['poll_packed',4,revision,false],
 ]);
});

test('SSH keeps input closed on a bad first delta and can recover a fresh view',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1},revision='9';
 const status={...channelHealth(1),poll_with_status:true,packed_frame_version:SSH_DENSE_FRAME_VERSION};
 const h=harness(async(_name,{action})=>{
  if(action.operation==='open')return {owner:first};
  const command=action.command;
  switch(command.kind){
   case 'recover':return {...sshPackedSnapshot({...first,generation:command.owner.generation+1},revision),input_allowed:true};
   case 'poll':return null;
   case 'status':return channelHealth(1);
   case 'poll_packed':{
    assert.equal(command.ack_revision,revision);
    assert.equal(command.snapshot,false);
    if(command.owner.generation===4)return {update:null,status:{...status,exited:true,drained:true}};
    if(command.owner.generation===3)return {update:null,status};
    const snapshot=sshPackedSnapshot(command.owner,revision);
    const update={kind:'delta',stamp:{...snapshot.frame.stamp,revision:'10'},base_revision:'8',rows:[]};
    return {update,status,frame_bytes:JSON.stringify(update).length};
   }
   default:throw Error(command.kind);
  }
 });
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 await h.click('#recover');
 assert.equal(h.el('#input').disabled,true);
 assert.equal(h.timers.size,0);
 assert.match(h.el('#status').textContent,/invalid Channel delta base/);
 await h.click('#recover');
 assert.equal(h.el('#input').disabled,false);
 await h.click('#recover');
 assert.equal(h.el('#input').disabled,true);
 assert.equal(h.timers.size,0);
});

test('SSH polling rejects a delta from the wrong base',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),
  session:owner.session,epoch:1,revision:1};
 const status={...channelHealth(1),poll_with_status:true};
 const receipts=[],painted=[];
 const h=harness(async(_name,{action})=>{
  if(action.operation==='open')return {owner,poll_with_status:true};
  assert.equal(action.command.kind,'poll_with_status');
  receipts.push(action.command.ack_revision);
  return receipts.length===1
   ? {status,update:{kind:'snapshot',frame}}
   : {status,update:{kind:'delta',frame:{...frame,base_revision:2,revision:3,rows:[]}}};
 },undefined,undefined,(_canvas,frame)=>painted.push(frame.revision));
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 await [...h.timers.values()][0]();
 assert.deepEqual(receipts,[null,1]);
 assert.deepEqual([...new Set(painted)],[1]);
 assert.equal(h.timers.size,0);
 assert.equal(h.el('#input').disabled,true);
 assert.match(h.el('#status').textContent,/delta base changed/);
});

test('SSH recovery retires the preceding generation’s batched frame and receipt',async()=>{
 const old={session:'a'.repeat(32),epoch:1,generation:1},next={...old,generation:2};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),
  session:old.session,epoch:1,revision:1};
 const status={...channelHealth(1),poll_with_status:true};
 const obsolete=deferred(),commands=[],painted=[];
 const h=harness(async(_name,{action})=>{
  if(action.operation==='open')return {owner:old,poll_with_status:true};
  const command=action.command;
  commands.push([command.kind,command.owner.generation,command.ack_revision??command.revision]);
  switch(command.kind){
   case 'poll_with_status':
    if(command.owner.generation===2)return {update:null,status};
    return command.ack_revision===null?{update:{kind:'snapshot',frame},status}:obsolete.promise;
   case 'recover':return {owner:next,frame:{...frame,revision:3},input_allowed:true};
   case 'poll':case 'ack':return null;
   case 'status':return status;
   default:throw Error(command.kind);
  }
 },undefined,undefined,(_canvas,frame)=>painted.push(frame.revision));
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 const waiting=[...h.timers.values()][0]();await tick();
 await h.click('#recover');
 obsolete.resolve({update:{kind:'snapshot',frame:{...frame,revision:9}},status});
 await waiting;await [...h.timers.values()][0]();
 assert.deepEqual(commands,[
  ['poll_with_status',1,undefined],['poll_with_status',1,1],['recover',1,undefined],
  ['ack',2,3],['poll',2,undefined],['status',2,undefined],['poll_with_status',2,undefined],
 ]);
 assert.equal(painted.at(-1),3);
 assert.ok(!painted.includes(9));
});

test('reconnecting a retained shell only returns focus when its caller still owns the keyboard',async()=>{
 const owner={session:'b'.repeat(32),epoch:1,generation:4};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),session:owner.session};
 for(const route of ['saved','selected','switch'])for(const search of [false,true]){
  const local=route!=='saved';
  const receipt=deferred(),focuses=[];
  const h=harness(async(name,{action}={})=>{
   if(name==='open_shell')return 2;
   if(name==='list_local_shells')return route==='switch'?[2,1]:[1];
   if(name==='attach_selected_local_shell'||action?.operation==='restore_saved')return receipt.promise;
   if(action?.operation==='list_saved')return [{id:'c'.repeat(32),destination:'mock.invalid',created_ms:1}];
   if(action?.command?.kind==='status')return channelHealth(1);
   return null;
  });
  if(route==='switch')await h.click('#open');
  for(const target of ['#manage-local','canvas'])h.el(target).focus=()=>focuses.push(target);
  await h.click(local?'#manage-local':'#show-saved-ssh');
  if(route==='switch'){
   h.el('#local-shell-selection').value='1';
   h.el('#local-shell-selection').handlers.change();
  }
  const button=local?'#attach-selected-local':'#resume-saved-ssh';
  h.focus(button);
  const pending=h.click(button);
  h.focus(search?'#library-query':'body');
  receipt.resolve({owner,frame});
  await pending;
  assert.match(h.el('#status').textContent,/view-only mode/);
  assert.deepEqual(focuses,search?[]:[local?'#manage-local':'canvas'],route);
 }
});

test('a fresh WebView selects a saved SSH shell explicitly and acknowledges it read-only',async()=>{
 const saved={id:'a'.repeat(32),destination:'remembered-host',created_ms:1};
 const owner={session:'b'.repeat(32),epoch:1,generation:4};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),session:owner.session,epoch:1};
 const calls=[];
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');calls.push(action);
  if(action.operation==='list_saved')return [saved];
  if(action.operation==='restore_saved'){assert.equal(action.id,saved.id);return {owner,frame};}
  switch(action.command.kind){
   case 'ack':assert.equal(action.command.owner.generation,4);assert.equal(action.command.revision,frame.revision);return null;
   case 'poll':return null;
   case 'status':return {epoch:1,exited:false,drained:false,write_error:null,unsupported:'0',dropped_reply_bytes:'0'};
   default:throw Error(action.command.kind);
  }
 });
 assert.equal(calls.length,0);
 await h.click('#show-saved-ssh');
 assert.deepEqual(calls.map(call=>call.operation),['list_saved']);
 await h.click('#resume-saved-ssh');
 assert.deepEqual(calls.map(call=>call.command?.kind??call.operation),['list_saved','restore_saved','ack','poll','status']);
 assert.equal(h.el('#resize').disabled,true);
 assert.equal(h.el('#input').disabled,true);
 h.el('#input').value='echo must stay local';await h.submit();
 assert.equal(calls.filter(call=>call.command?.kind==='write').length,0);
 assert.match(h.el('#status').textContent,/remembered-host in view-only mode/);
});

test('a saved SSH shell that expired releases the open controls',async()=>{
 const saved={id:'a'.repeat(32),destination:'expired-host',created_ms:1};
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='list_saved')return [saved];
  assert.equal(action.operation,'restore_saved');
  return {ended:true,message:'The saved SSH shell has expired or was closed.'};
 });
 await h.click('#show-saved-ssh');await h.click('#resume-saved-ssh');
 assert.match(h.el('#status').textContent,/expired or was closed/);
 assert.equal(h.el('#open-ssh').disabled,false);
});

test('SSH recovery preserves the lock after an uncertain write and never replays it',async()=>{
 const owner={session:'b'.repeat(32),epoch:1,generation:1};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),session:owner.session,epoch:1};
 let writes=0;
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return owner;
  switch(action.command.kind){
   case 'poll':case 'ack':return null;
   case 'status':return {epoch:1,exited:false,drained:false,write_error:null,unsupported:'0',dropped_reply_bytes:'0'};
   case 'write':writes++;throw Error('SSH terminal disconnected');
   case 'recover':return {owner:{...owner,generation:2},frame,input_allowed:false};
   default:throw Error(action.command.kind);
  }
 });
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 h.el('#input').value='echo once';await h.submit();
 await h.click('#recover');
 assert.equal(h.el('#input').disabled,true);assert.equal(writes,1);
});

test('an expired detached SSH session frees the host field for a new connection',async()=>{
 const owner={session:'c'.repeat(32),epoch:1,generation:1};
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return owner;
  if(action.operation==='attach')return null;
  switch(action.command.kind){
   case 'poll':case 'detach':return null;
   case 'status':return {epoch:1,exited:false,drained:false,write_error:null,unsupported:'0',dropped_reply_bytes:'0'};
   default:throw Error(action.command.kind);
  }
 });
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 h.el('#input').value='draft for expired SSH';
 await h.click('#detach');await h.click('#attach');
 assert.equal(h.el('#input').value,'');
 assert.equal(h.el('#open-ssh').disabled,false);assert.equal(h.el('#ssh-terminal-host').disabled,false);
});
test('late failed poll from old epoch cannot stop new session',async()=>{
 let epoch=0;const old=deferred();const h=harness(async(name,args)=>{
 if(name==='open_shell')return ++epoch;if(name==='close_shell')return;if(name==='poll_shell')return args.epoch===1?old.promise:null;throw Error(name);
 });const first=h.click('#open');await tick();await h.click('#close');await h.click('#open');old.reject(Error('old session closed'));await first;
 assert.equal(h.timers.size,1);assert.equal(h.el('#input').disabled,false);
});
test('partial send failure locks input to prevent prefix replay',async()=>{
 let writes=0;const h=harness(async name=>{if(name==='open_shell')return 1;if(name==='poll_shell')return null;if(name==='write_shell'){if(++writes===1)return 2;throw Error('write failed');}});
 await h.click('#open');h.el('#input').value='printf hello';await h.submit();assert.equal(h.el('#input').disabled,true);assert.equal(h.el('#send').disabled,true);assert.match(h.el('#status').textContent,/2 bytes accepted/);
});
test('late demo result cannot overwrite a newly opened live session',async()=>{
 const pending=deferred();const fixture=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const h=harness(async name=>{if(name==='demo_frame')return pending.promise;if(name==='open_shell')return 1;if(name==='poll_shell')return null;throw Error(name)});
 const demo=h.click('#demo');assert.equal(h.el('#open').disabled,true);await h.click('#open');pending.resolve(fixture);await demo;
 assert.equal(h.el('#status').textContent,'Local shell');assert.equal(h.el('#demo').disabled,true);
});

function sendCtrlD(h){
 const input=h.el('#ime-input');
 const event={currentTarget:input,key:'d',code:'KeyD',ctrlKey:true,preventDefault(){}};
 input.handlers.keydown(event);
 input.handlers.keyup(event);
}

for(const split of [false,true]){
 test(`Ctrl+D waits for shell exit and the final channel ACK, then resumes the surviving ${split?'pane':'tab'}`,async()=>{
  const first={session:'a'.repeat(32),epoch:1,generation:1},second={session:'b'.repeat(32),epoch:2,generation:1};
  const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
  const frame=owner=>channelSnapshot({...raw,session:owner.session,epoch:owner.epoch});
  const events=[],keys=[],closes=[],activations=[],ack=deferred();
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return first;
   if(name==='subscribe_local_shell')events.push(args.stream.onmessage);
   if(name==='activate_local_tab'){
    activations.push(args.targetEpoch);
    const owner=args.targetEpoch===null?second:{...first,generation:2};
    return {Ok:{owner,input_allowed:true,frame:frame(owner)}};
   }
   if(name==='key_event_shell'){keys.push([args.epoch,args.event.name,args.event.ctrl]);return false;}
   if(name==='ack_local_stream'&&args.sequence==='2')return ack.promise;
   if(name==='close_shell')closes.push([args.epoch,args.confirmed]);
   return null;
  },undefined,undefined,undefined,{},testChannel());
  await h.click('#open');
  h.el('#input').value='first tab draft';
  await h.click('#new-local-tab');
  if(split)await h.click('#split-local');
  sendCtrlD(h);await tick();
  assert.deepEqual(keys,[[2,'d',true]]);
  const status={...channelHealth(2),exited:true};
  await events[1]({owner:second,kind:'update',sequence:'1',status,frame:frame(second)});
  assert.deepEqual(closes,[]);
  const final=events[1]({owner:second,kind:'update',sequence:'2',status:{...status,drained:true},frame:null});
  await tick();assert.deepEqual(closes,[]);
  ack.resolve();await final;await tick();
  assert.deepEqual(closes,[[2,false]]);
  assert.deepEqual(activations,[null,1]);
  assert.equal(h.el('#local-tab-list').options.length,1);
  assert.equal(h.el('#input').disabled,false);
  assert.equal(h.el('#input').value,'first tab draft');
 });
}

test('Ctrl+D in the last shell can receive the exit status before the key receipt',async()=>{
 const receipt=deferred(),closes=[];
 let exited=false;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='key_event_shell')return receipt.promise;
  if(name==='close_shell')closes.push(args.confirmed);
  return null;
 },()=>({...channelHealth(1),exited,drained:exited}));
 await h.click('#open');sendCtrlD(h);await tick();
 exited=true;
 const final=[...h.timers.values()][0]();
 await tick();assert.deepEqual(closes,[]);
 receipt.resolve(false);await final;await tick();
 assert.deepEqual(closes,[false]);
 assert.equal(h.el('#session-indicator').dataset.state,'idle');
 assert.equal(h.el('#open').disabled,false);
});

test('Ctrl+D consumed by a program does not close the shell or a later unrelated exit',async()=>{
 let exited=false,closes=0;
 const h=harness(async name=>{
  if(name==='open_shell')return 1;
  if(name==='close_shell')closes++;
  return null;
 },()=>({...channelHealth(1),exited,drained:exited}));
 await h.click('#open');sendCtrlD(h);await tick();
 const poll=[...h.timers.values()][0];
 await poll();
 assert.equal(h.el('#input').disabled,false);
 h.el('canvas').handlers.keydown({key:'Enter',code:'Enter',preventDefault(){}});
 await tick();exited=true;await poll();
 assert.equal(closes,0);
 assert.equal(h.el('#session-indicator').dataset.state,'exited');
});

test('Ctrl+D respects pins, expired presses and native close review',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 for(const reason of ['pinned','expired','review']){
  let now=0,exited=false;
  const requests=[];
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return owner;
   if(name==='close_shell'){
    requests.push(args.confirmed);
    return {closed:false,work:{owner,requires_confirmation:true}};
   }
   return null;
  },()=>({...channelHealth(1),exited,drained:exited}),undefined,undefined,{},undefined,
    {Date:class extends Date{static now(){return now;}}});
  await h.click('#open');
  if(reason==='pinned')await h.click('#local-tab-pin');
  sendCtrlD(h);await tick();
  if(reason==='expired')now+=60000;
  exited=true;await [...h.timers.values()][0]();
  assert.deepEqual(requests,reason==='review'?[false]:[]);
  assert.equal(h.el('#session-indicator').dataset.state,'exited');
  assert.equal(h.el('#close').disabled,false);
  if(reason==='review')assert.match(h.el('#status').textContent,/review remaining work/);
 }
});

test('Ctrl+D on SSH waits for the final batched frame receipt before closing its view',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1},view='b'.repeat(32);
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),
  session:owner.session,epoch:1,revision:1};
 const calls=[];
 let exited=false,echo;
 const h=harness(async(name,{action})=>{
  if(action.operation==='open')return {owner,view_id:view,poll_with_status:true};
  if(action.operation==='close_view'){
   calls.push(['close',action.view_id,action.confirmed]);
   return {view_id:view,response:{closed:true}};
  }
  const command=action.command;
  if(command.kind==='key'){calls.push(['key',command.name,command.ctrl]);return null;}
  calls.push(['poll',command.ack_revision]);
  return {status:{...channelHealth(1),poll_with_status:true,exited,drained:exited},
   update:exited&&command.ack_revision===null?{kind:'snapshot',frame}:null};
 },undefined,undefined,undefined,{},undefined,{
  // Drive the input echo explicitly. Its real timer can race setImmediate
  // and consume an extra poll before this fixture marks the PTY exited.
  createSshPollController:options=>createSshPollController({...options,
   setTimeout(fn){echo=fn;return fn;},clearTimeout(fn){if(echo===fn)echo=null;}}),
 });
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 const poll=[...h.timers.values()][0];
 sendCtrlD(h);await tick();exited=true;
 assert.equal(typeof echo,'function');
 echo();await tick();
 assert.deepEqual(calls,[['poll',null],['key','d',true],['poll',null]]);
 await poll();
 assert.deepEqual(calls.slice(-2),[['poll',1],['close',view,false]]);
 assert.equal(h.el('#session-indicator').dataset.state,'idle');
});

test('exit presents retained output and only transfers focus from the retired terminal input',async()=>{
 let epoch=0,exit={};
 const h=harness(async name=>name==='open_shell'?++epoch:null,args=>({...channelHealth(args.epoch),...exit}));
 const input=h.el('#ime-input'),canvas=h.el('canvas'),indicator=h.el('#session-indicator');
 let outputFocus=0;
 canvas.focus=options=>{assert.equal(options.preventScroll,true);outputFocus++;h.focus('canvas');};
 input.focus=()=>h.focus('#ime-input');
 await h.click('#open');
 assert.equal(indicator.dataset.state,'live');
 h.focus('#ime-input');
 exit={exited:true,unsupported:'5'};
 const poll=[...h.timers.values()][0];
 await poll();
 assert.equal(h.el('#input').disabled,true);
 assert.equal(indicator.dataset.state,'exited');
 assert.equal(h.el('#session-state').textContent,'Local · Exited');
 assert.equal(h.el('#status').textContent,'Output remains available.');
 assert.equal(canvas.getAttribute('aria-label'),'Terminal output');
 assert.equal(input.tabIndex,-1);
 assert.equal(outputFocus,1);
 assert.equal(h.timers.size,1);
 assert.match(h.el('#health').textContent,/Unsupported sequences: 5/);
 h.focus('#history-find-query');
 exit.drained=true;
 await poll();
 assert.equal(outputFocus,1);
 assert.equal(h.timers.size,0);
 await h.click('#close');
 exit={};
 await h.click('#open');
 assert.equal(indicator.dataset.state,'live');
 assert.equal(input.tabIndex,0);
 h.focus('#history-find-query');
 exit={exited:true};
 await [...h.timers.values()][0]();
 assert.equal(indicator.dataset.state,'exited');
 assert.equal(outputFocus,1);
});
test('stale status cannot disable the next session',async()=>{
 let epoch=0;const old=deferred();
 const h=harness(async name=>name==='open_shell'?++epoch:null,args=>args.epoch===1?old.promise:{epoch:args.epoch,exited:false,unsupported:'0'});
 const first=h.click('#open');await tick();await h.click('#close');await h.click('#open');old.resolve({epoch:1,exited:true,unsupported:'9'});await first;
 assert.equal(h.el('#input').disabled,false);assert.match(h.el('#health').textContent,/Unsupported sequences: 0/);
});

test('late resize failure cannot replace the next session status',async()=>{
 let epoch=0;const old=deferred();
 const h=harness(async name=>{if(name==='open_shell')return ++epoch;if(name==='resize_shell')return old.promise;return null;});
 await h.click('#open');const resize=h.click('#resize');await h.click('#close');await h.click('#open');old.reject(Error('old resize failure'));await resize;
 assert.equal(h.el('#status').textContent,'Local shell');assert.equal(h.el('#resize').disabled,false);
});

test('writer error is surfaced without stopping output draining',async()=>{
 const h=harness(async name=>name==='open_shell'?1:null,args=>({epoch:args.epoch,exited:false,unsupported:'0',write_error:'broken pipe',dropped_reply_bytes:'6'}));
 await h.click('#open');assert.equal(h.el('#input').disabled,true);assert.equal(h.timers.size,1);assert.match(h.el('#health').textContent,/Dropped reply bytes: 6.*broken pipe/);
});
test('only fully drained exited session stops polling',async()=>{
 const h=harness(async name=>name==='open_shell'?1:null,args=>({epoch:args.epoch,exited:true,drained:true,unsupported:'0'}));
 await h.click('#open');assert.equal(h.timers.size,0);assert.equal(h.el('#input').disabled,true);
});

test('failed close retains epoch so cleanup can be retried',async()=>{
 let closes=0;const seen=[];const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='close_shell'){seen.push(args.epoch);if(++closes===1)throw Error('retry');}return null;});
 await h.click('#open');await h.click('#close');assert.equal(h.el('#close').disabled,false);assert.equal(h.el('#open').disabled,true);await h.click('#close');assert.deepEqual(seen,[1,1]);assert.equal(h.el('#open').disabled,false);
});

test('detach and reconnect restores the same shell only as a view',async()=>{
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 frame.session='00000000000000000000000000000001';
 const seen=[];
 const h=harness(async(name,args)=>{
  seen.push(name);
  if(name==='open_shell')return 1;
  if(name==='attach_shell')return {owner:{session:frame.session,epoch:1,generation:3},frame};
  return null;
 });
 await h.click('#open');await h.click('#detach');
 assert.equal(h.timers.size,0);assert.match(h.el('#status').textContent,/View detached/);
 await h.click('#attach');
 assert.equal(h.timers.size,1);assert.match(h.el('#status').textContent,/view-only/);
 assert.equal(h.el('#input').disabled,true);assert.equal(h.el('#resize').disabled,true);
 h.el('canvas').handlers.keydown({key:'a'});await tick();
 assert.ok(seen.includes('detach_shell')&&seen.includes('ack_shell'));
 assert.ok(!seen.includes('key_event_shell')&&!seen.includes('close_shell'));
});

for (const cancel of [null,'new input','focus change','input failure']) {
 test(`first split waits for Enter receipt${cancel?` and cancels on ${cancel}`:''}`,async()=>{
  const enter=deferred(), log=[];
  const first={session:'a'.repeat(32),epoch:1,generation:1};
  const next={session:'b'.repeat(32),epoch:2,generation:2};
  const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return first;
   if(name==='key_event_shell'){
    log.push([args.event.name,args.event.phase,args.epoch]);
    return args.event.name==='Enter'&&args.event.phase==='press'?enter.promise:false;
   }
   if(name==='activate_local_tab'){
    log.push(['activate',args.owner.epoch,args.targetEpoch]);
    return {Ok:{owner:next,input_allowed:true,frame:{...raw,session:next.session,epoch:2}}};
   }
   return null;
  });
  h.el('#paste-review').hidden=true;
  await h.click('#open');
  h.focus('#ime-input');
  const ime=h.el('#ime-input');
  const terminalKey=(key,code)=>({key,code,currentTarget:ime,preventDefault(){}});
  ime.handlers.keydown(terminalKey('Enter','Enter'));
  ime.handlers.keyup(terminalKey('Enter','Enter'));
  const chord={key:'D',code:'KeyD',ctrlKey:true,shiftKey:true,target:{closest:()=>true},
   preventDefault(){this.defaultPrevented=true;}};
  h.keydown(chord);
  assert.equal(chord.defaultPrevented,true);
  await tick();
  assert.deepEqual(log,[['Enter','press',1]]);
  if(cancel==='new input')ime.handlers.keydown(terminalKey('ArrowUp','ArrowUp'));
  if(cancel==='focus change')h.focus('#history-find-query');
  if(cancel==='input failure')enter.reject(Error('no receipt'));
  else enter.resolve(true);
  await tick();await tick();
  assert.deepEqual(log,cancel==='input failure'?[['Enter','press',1]]:
   [['Enter','press',1],['Enter','release',1],...(cancel==='new input'?[['ArrowUp','press',1]]:
     cancel===null?[['activate',1,null]]:[])]);
  assert.equal(h.el('#terminal-panes').dataset.split,cancel?'':'bottom');
 });
}

for(const outcome of ['success','failure','close','switch','IME cancellation'])test('Close and pane drag wait for the last Enter receipt through '+outcome,async()=>{
 const release=deferred(),log=[];
 let drag,epoch=0;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return ++epoch;
  if(name==='prepare_workspace_group_close')log.push('close');
  if(name==='key_event_shell'){
   log.push(args.event.phase);
   return args.event.phase==='release'?release.promise:true;
  }
  return null;
 },undefined,undefined,undefined,{},testChannel(),{installPaneDrag(_document,options){drag=options;return {cancel(){}};}});
 await h.click('#open');
 const close=h.el('#terminal-close-tab'),canvas=h.el('canvas');
 assert.equal(close.disabled,false);
 const before=drag.capture(1,'pane');
 assert.ok(before);
 const key={key:'Enter',code:'Enter',target:canvas,currentTarget:canvas,preventDefault(){}};
 canvas.handlers.keydown(key);
 assert.equal(close.disabled,true);
 assert.equal(close.dataset.keyPending,'');
 await tick();
 assert.equal(close.disabled,false);
 assert.equal(close.dataset.keyPending,undefined);
 canvas.handlers.keyup(key);
 assert.equal(close.dataset.keyPending,'');
 await tick();
 assert.equal(close.disabled,true,'a release can follow the final frame');
 assert.equal(drag.capture(1,'pane'),null);
 assert.equal(drag.valid(before),false);
 await h.click('#workspace-group-close');
 assert.deepEqual(log,['press','release']);
 if(outcome==='close'||outcome==='switch')await h.click('#close');
 if(outcome==='switch'){
  await h.click('#open');
  await h.click('#workspace-group-pin');
 }
 if(outcome==='IME cancellation')h.el('#ime-input').handlers.compositionstart({});
 if(outcome==='failure')release.reject(Error('lost receipt'));
 else release.resolve(true);
 await tick();
 if(outcome==='IME cancellation'){
  assert.equal(drag.capture(1,'pane'),null);
  h.el('#ime-input').handlers.compositionend({data:''});
  await tick();
  assert.ok(drag.capture(1,'pane'));
 }
 assert.equal(close.disabled,outcome==='close'||outcome==='switch');
 assert.equal(close.dataset.keyPending,undefined);
 if(outcome==='success')assert.ok(drag.capture(1,'pane'));
 if(outcome==='failure')assert.equal(h.el('#input').disabled,true);
});

test('Close keeps its appearance for only the first 150ms of the current keyboard queue',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const receipts=[deferred(),deferred()];let epoch=0;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return ++epoch;
  if(name==='key_event_shell')return receipts[args.epoch-1].promise;
  return null;
 });
 const close=h.el('#terminal-close-tab'),canvas=h.el('canvas');
 const press=()=>canvas.handlers.keydown({key:'x',code:'KeyX',target:canvas,currentTarget:canvas,preventDefault(){}});
 await h.click('#open');press();await tick();
 assert.equal(close.disabled,true);assert.equal(close.dataset.keyPending,'');
 t.mock.timers.tick(70);
 await h.click('#close');
 assert.equal(close.dataset.keyPending,undefined);
 await h.click('#open');press();await tick();
 t.mock.timers.tick(80);
 receipts[0].resolve(false);await tick();
 assert.equal(close.disabled,true);assert.equal(close.dataset.keyPending,'');
 press(); // More input cannot restart the grace period.
 t.mock.timers.tick(69);
 assert.equal(close.dataset.keyPending,'');
 t.mock.timers.tick(1);
 assert.equal(close.dataset.keyPending,undefined);
 assert.equal(close.disabled,true,'only the visual grace period expires');
 receipts[1].resolve(false);await tick();
 assert.equal(close.disabled,false);
 await h.click('#workspace-group-pin');
 assert.equal(close.disabled,true);
 press();
 assert.equal(close.disabled,true);assert.equal(close.dataset.keyPending,undefined);
 await tick();
});

async function modifierReceiptHarness(controlReceipt){
  const own=(epoch,generation)=>({session:String(epoch).repeat(32),epoch,generation});
  const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
  const log=[];
  let generation=1, nextEpoch=2, imeKeydown;
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return own(1,1);
   if(name==='activate_local_tab'){
    const target=args.targetEpoch??nextEpoch++,owner=own(target,++generation);
    log.push(['activate',target,args.owner.epoch]);
    return {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch:target}),input_allowed:true}};
   }
   if(name==='key_event_shell'){
    const {name,phase}=args.event;
    log.push([name,phase,args.epoch]);
    return name==='Control'?controlReceipt(phase):true;
   }
   return null;
  },undefined,undefined,undefined,{},testChannel(),{installIme(field,options){
   const adapter=installIme(field,options);
   // The harness keeps only the last listener. Preserve the IME listener too.
   imeKeydown=field.handlers.keydown;
   return adapter;
  }});
  h.el('#paste-review').hidden=true;
  await h.click('#open');await h.click('#new-local-tab');
  h.focus('#ime-input');
  const ime=h.el('#ime-input');
  Object.assign(ime,{closest:()=>ime});
  const event=(key,code,modifiers)=>({key,code,target:ime,currentTarget:ime,...modifiers,
   preventDefault(){this.defaultPrevented=true;}});
  const down=key=>{h.keydown(key);imeKeydown(key);ime.handlers.keydown(key);};
  const up=key=>{h.keyup(key);ime.handlers.keyup(key);};
  return {h,ime,down,up,event,log};
}

test('holding Enter to launch a tab does not send repeats or an orphan release to the new shell',async()=>{
 const {h,down,up,event,log}=await modifierReceiptHarness(()=>true);
 const launch=h.el('#new-jsh-tab');
 launch.matches=selector=>selector.includes('.terminal-toolbar button');
 h.focus('#new-jsh-tab');
 const start=event('Enter','Enter',{target:launch,shiftKey:true});
 h.keydown(start);
 assert.ok(!start.defaultPrevented,'let the button receive its native click');
 await h.click('#new-jsh-tab');
 h.focus('#ime-input');
 down(event('Enter','Enter',{shiftKey:true,repeat:true}));
 h.keyup(event('Shift','ShiftLeft'));
 down(event('Enter','Enter',{repeat:false})); // GTK after releasing Shift
 up(event('Enter','Enter'));
 await tick();
 assert.deepEqual(log,[['activate',2,1],['activate',3,2]]);
 down(event('Enter','Enter'));
 up(event('Enter','Enter'));
 await tick();
 assert.deepEqual(log.slice(2),[['Enter','press',3],['Enter','release',3]]);
});

test('Back to terminal keeps a held Return out of the existing shell draft',async()=>{
 const {h,down,up,event,log}=await modifierReceiptHarness(()=>true);
 const back=h.el('.return-to-terminal');
 back.matches=selector=>selector.includes('.return-to-terminal');
 for(const code of ['Enter','NumpadEnter']){
  log.length=0;
  h.focus('.return-to-terminal');
  const first=event('Enter',code,{target:back,shiftKey:true});
  h.keydown(first);
  assert.ok(!first.defaultPrevented,'keep the native button activation');
  h.focus('#ime-input');
  down(event('Enter',code,{shiftKey:true,repeat:true}));
  h.keyup(event('Shift','ShiftLeft'));
  down(event('Enter',code,{repeat:false}));
  up(event('Enter',code));
  await tick();
  assert.deepEqual(log,[]);
  down(event('Enter',code));up(event('Enter',code));
  await tick();
  assert.deepEqual(log,[['Enter','press',2],['Enter','release',2]]);
 }
});

test('native session actions only hold their own Enter press',()=>{
 const h=harness(async()=>null);
 const button=h.el('#open');
 button.matches=selector=>selector.includes('.terminal-toolbar button');
 const press=(target,extra)=>({target,key:'Enter',code:'Enter',preventDefault(){this.defaultPrevented=true;},...extra});
 for(const extra of [{isComposing:true},{keyCode:229},{getModifierState:key=>key==='AltGraph'},
  {defaultPrevented:true},{key:'Escape',code:'Escape'},{key:' ',code:'Space'},{target:h.el('#ime-input')}]){
  const first=press(button,extra);
  h.keydown(first);
  assert.equal(first.defaultPrevented,extra.defaultPrevented);
  const held=press(h.el('#ime-input'),{key:first.key,code:first.code,repeat:true});
  h.keydown(held);
  assert.ok(!held.defaultPrevented,first.code);
  h.keyup(held);
 }
});

for(const leave of [false,true])test('move to tab '+(leave?'cancels on a focus round trip':'waits for the modifier receipt'),async()=>{
 const receipt=deferred();
 const {h,down,up,event,log}=await modifierReceiptHarness(phase=>phase==='press'?receipt.promise:true);
 await h.click('#split-local');
 h.focus('#ime-input');
 down(event('Control','ControlLeft',{ctrlKey:true}));
 await h.click('#pane-to-tab');
 up(event('Control','ControlLeft'));
 const groups=()=>h.el('#workspace-group-tab-list').options;
 assert.equal(groups().length,1);
 if(leave){h.focus('#input');h.focus('#ime-input');}
 receipt.resolve(true);
 await tick();await tick();
 assert.deepEqual(log,[['activate',2,1],['Control','press',2],['Control','release',2]]);
 assert.equal(groups().length,leave?1:2);
 assert.equal(h.el('#peer-pane').hidden,!leave);
});

for(const recent of [false,true])for(const cancel of [null,'typing','focus round trip']){
 test(`${recent?'recent':'next'} pane waits for modifier release${cancel?` and cancels on ${cancel}`:''}`,async()=>{
  const receipt=deferred();
  const {h,ime,down,up,event,log}=await modifierReceiptHarness(phase=>phase==='release'?receipt.promise:true);
  await h.click('#split-local');
  h.focus('#ime-input');
  down(event('Control','ControlLeft',{ctrlKey:true}));
  down(event('Alt','AltLeft',{ctrlKey:true,altKey:true}));
  if(recent)down(event('Shift','ShiftLeft',{ctrlKey:true,altKey:true,shiftKey:true}));
  const chord=event(recent?'P':'PageDown',recent?'KeyP':'PageDown',{ctrlKey:true,altKey:true,shiftKey:recent});
  down(chord);assert.equal(chord.defaultPrevented,true);up(chord);
  if(recent)up(event('Shift','ShiftLeft',{ctrlKey:true,altKey:true}));
  up(event('Alt','AltLeft',{ctrlKey:true}));
  up(event('Control','ControlLeft'));
  await tick();h.renderStage();
  const expected=[['activate',2,1],['Control','press',2],['Alt','press',2]];
  if(recent)expected.push(['Shift','press',2],['Shift','release',2]);
  expected.push(['Alt','release',2],['Control','release',2]);
  assert.deepEqual(log,expected);
  if(cancel==='typing'){
   down(event('x','KeyX'));
   ime.handlers.input({data:'x',inputType:'insertText'});
   expected.push(['x','press',2]);
  }else if(cancel==='focus round trip'){
   h.focus('#input');h.focus('#ime-input');
  }else expected.push(['activate',1,2]);
  receipt.resolve(false);
  await tick();await tick();
  assert.deepEqual(log,expected);
  assert.equal(h.el('#peer-pane').hidden,false);
 });
}

for (const newTab of [false,true]) for (const cancel of [null,'new input','focus change','detach','input failure']) {
 test(`${newTab?'new tab':'tab cycling'} waits for modifier receipts${cancel?` and cancels on ${cancel}`:''}`,async()=>{
  let receipt=deferred();
  const {h,down,up,event,log}=await modifierReceiptHarness(phase=>phase==='press'?receipt.promise:true);
  function cycle(reverse){
   down(event('Control','ControlLeft',{ctrlKey:true}));
   if(reverse)down(event('Shift','ShiftLeft',{ctrlKey:true,shiftKey:true}));
   const chord=event(newTab?'T':'Tab',newTab?'KeyT':'Tab',{ctrlKey:true,shiftKey:reverse});
   down(chord);
   assert.equal(chord.defaultPrevented,true);
   up(chord);
   if(newTab&&!cancel){
    const reset={ctrlKey:true,shiftKey:true,isTrusted:true,keyCode:0};
    down(event('Unidentified','Unidentified',reset));
    up(event('Unidentified','Unidentified',reset));
   }
   if(reverse)up(event('Shift','ShiftLeft',{ctrlKey:true}));
   up(event('Control','ControlLeft'));
  }
  cycle(newTab);
  await tick();
  assert.deepEqual(log,[['activate',2,1],['Control','press',2]]);
  // A frame arriving before the last receipt temporarily disables tab actions.
  h.renderStage();
  assert.equal(h.el('#terminal-close-tab').disabled,true);
  if(cancel==='new input')down(event('ArrowUp','ArrowUp'));
  if(cancel==='focus change')h.focus('#history-find-query');
  if(cancel==='detach')await h.click('#detach');
  if(cancel==='input failure')receipt.reject(Error('no receipt'));
  else receipt.resolve(true);
  await tick();await tick();
  const initial=[['activate',2,1],['Control','press',2]];
  if(cancel==='focus change'||cancel==='new input'){
   assert.equal(h.el('#terminal-close-tab').disabled,false,'a new frame must not be required to re-enable Close');
   assert.equal(h.el('#quick-pin').disabled,false);
  }
  if(cancel){
   if(cancel==='new input'||cancel==='focus change'){
    if(newTab)initial.push(['Shift','press',2],['Shift','release',2]);
    initial.push(['Control','release',2]);
   }
   if(cancel==='new input')initial.push(['ArrowUp','press',2]);
   assert.deepEqual(log,initial);
   return;
  }
  if(newTab){
   assert.deepEqual(log,[...initial,['Shift','press',2],['Unidentified','press',2],['Unidentified','release',2],
    ['Shift','release',2],['Control','release',2],['activate',3,2]]);
   return;
  }
  initial.push(['Control','release',2],['activate',1,2]);
  assert.deepEqual(log,initial);
  receipt=deferred();
  cycle(true);
  await tick();
  initial.push(['Control','press',1]);
  assert.deepEqual(log,initial);
  receipt.resolve(true);
  await tick();await tick();
  assert.deepEqual(log,[...initial,['Shift','press',1],['Shift','release',1],['Control','release',1],['activate',2,1]]);
 });
}

test('logical key events are serialized and never ANSI encoded in JS',async()=>{
 const seen=[];const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='key_event_shell')seen.push(args);return null;});await h.click('#open');
 for(const key of ['ArrowUp','a'])h.el('canvas').handlers.keydown({key,shiftKey:false,altKey:false,ctrlKey:false,preventDefault(){}});
 await tick();assert.deepEqual(seen.map(x=>x.event.name),['ArrowUp','a']);assert.equal(seen[0].epoch,1);
});
async function codexPauseFixture(t,strokes=()=>0){
 t.mock.timers.enable({apis:['setTimeout']});
 t.mock.method(Date,'now',()=>Math.round(performance.timeOrigin)+30000);
 const seen=[];
 let now=0,fullscreen=true;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='key_event_shell'){seen.push(args.event.phase+' '+args.event.name);return true;}
  if(name==='text_strokes_shell')return strokes(args.events);
  if(name==='paste_shell')seen.push('paste');
  return null;
 },()=>({...channelHealth(1),fullscreen_codex:fullscreen}),undefined,undefined,{},undefined,
 {Date,performance:{now:()=>now}});
 await h.click('#open');h.focus('canvas');
 const poll=[...h.timers.values()][0];
 await poll();await tick();
 const canvas=h.el('canvas');
 const key=(key,timeStamp,extra={})=>{
  const event={key,code:key==='Enter'?'Enter':'Key'+key.toUpperCase(),timeStamp,
   isTrusted:true,currentTarget:canvas,preventDefault(){},...extra};
  canvas.handlers.keydown(event);canvas.handlers.keyup(event);
 };
 const burst=async(extra={})=>{
  key('a',10);key('b',15);key('c',20,extra);await tick();seen.length=0;
 };
 return {h,seen,key,burst,async advance(ms){now+=ms;t.mock.timers.tick(ms);await tick();},
  async leaveCodex(){fullscreen=false;await poll();await tick();}};
}

for(const gap of [100,250]){
 test('queued Codex Return uses a physical gap of '+gap+' ms even with a fast WebKit clock',async t=>{
  const f=await codexPauseFixture(t,events=>events.length);
  const start=Math.round(performance.timeOrigin)+1000;
  let wall=start;
  t.mock.method(Date,'now',()=>wall);
  f.key('a',1480);f.key('b',1485);f.key('c',1490);await tick();
  wall+=800;
  f.key('Enter',1490+gap);await tick();
  if(gap===250){
   await f.advance(159);assert.deepEqual(f.seen,[]);
   await f.advance(1);
  }
  assert.deepEqual(f.seen,['press Enter','release Enter']);
 });
}

test('Codex preserves just the missing pause before one real Return in queue order',async t=>{
 const f=await codexPauseFixture(t);
 await f.burst();await f.advance(60);
 f.key('Enter',270);f.key('d',280);await tick();
 await f.advance(99);assert.deepEqual(f.seen,[]);
 await f.advance(1);
 assert.deepEqual(f.seen,['press Enter','release Enter','press d','release d']);
 await f.burst();await f.advance(160);
 f.key('Enter',1820);await tick();
 assert.deepEqual(f.seen,['press Enter','release Enter']);
});

test('512 queued strokes keep their own release budget and leave room for editing and Return',async t=>{
 const packets=[];
 const f=await codexPauseFixture(t,events=>{
  packets.push(events);
  return events.length;
 });
 for(let i=0;i<512;i++)f.key(i%2?'b':'a',10+i);
 f.key('Backspace',522,{code:'Backspace'});
 f.key('ArrowLeft',523,{code:'ArrowLeft'});
 f.key('c',524,{ctrlKey:true});
 f.key('Enter',525);
 await tick();
 assert.equal(f.h.el('#input').disabled,false);
 assert.equal(packets.length,16);
 assert.ok(packets.every(p=>p.length===32));
 assert.deepEqual(packets.flat(2).map(e=>e.phase+' '+e.name),
  Array.from({length:256},()=>['press a','release a','press b','release b']).flat());
 assert.deepEqual(f.seen,['press Backspace','release Backspace','press ArrowLeft','release ArrowLeft',
                          'press c','release c','press Enter','release Enter']);
});

async function delayedStrokes(t){
 const packets=[];
 const f=await codexPauseFixture(t,events=>{
  packets.push(events.map(pair=>pair[0].name).join(''));
  return events.length;
 });
 for(const [i,key] of [...'abc'].entries()){f.key(key,100+i);await tick();}
 assert.deepEqual(f.seen,['press a','release a','press b','release b','press c','release c']);
 f.seen.length=0;
 return {...f,packets};
}

for(const [lag,wait] of [[31,0],[32,16],[150,16],[151,32]]){
 test('late keystrokes share one fixed window across WebKit turns, lag '+lag+' ms',async t=>{
  const f=await delayedStrokes(t);
  t.mock.method(Date,'now',()=>Math.round(performance.timeOrigin+103)+lag);
  f.key('d',103);await tick();
  if(!wait){
   assert.deepEqual(f.seen,['press d','release d']);
   return;
  }
  await f.advance(wait-1);
  f.key('e',104);await tick();
  assert.deepEqual(f.seen,[]);assert.deepEqual(f.packets,[]);
  await f.advance(1);
  assert.deepEqual(f.packets,['de']);assert.deepEqual(f.seen,[]);
 });
}

test('a physical burst releases sixteen complete pairs without waiting for the timer',async t=>{
 const f=await delayedStrokes(t);
 for(let i=0;i<15;i++){f.key('d',103+i);await tick();}
 assert.deepEqual(f.seen,[]);assert.deepEqual(f.packets,[]);
 f.key('d',118);await tick();
 assert.deepEqual(f.packets,['d'.repeat(16)]);
 await f.advance(100);
 assert.deepEqual(f.seen,[]);assert.equal(f.packets.length,1);
});

for(const [key,options,phase] of [
 ['Enter',{},'press'],['ArrowUp',{code:'ArrowUp'},'press'],['x',{ctrlKey:true},'press'],
 ['x',{repeat:true},'repeat'],['x',{isTrusted:false},'press'],
]){
 test('a waiting burst yields immediately to '+key+' '+JSON.stringify(options),async t=>{
  const f=await delayedStrokes(t);
  f.key('d',103);await tick();
  f.key('e',104);await tick();
  assert.deepEqual(f.seen,[]);assert.deepEqual(f.packets,[]);
  f.key(key,105,options);await tick();
  assert.deepEqual(f.packets,['de']);
  assert.deepEqual(f.seen,[phase+' '+key,'release '+key]);
  await f.advance(100);
  assert.equal(f.packets.length,1);
 });
}

test('a physical pause or blur ends collection without duplicating pending text',async t=>{
 const f=await delayedStrokes(t);
 f.key('d',103);await tick();
 f.h.windowFocus(false);f.h.windowFocus(true);await tick();
 assert.deepEqual(f.seen,['press d']);
 f.seen.length=0;
 for(const at of [110,115,120,125,130]){f.key('x',at);await tick();}
 await f.advance(100);
 assert.deepEqual(f.seen,Array.from({length:5},()=>['press x','release x']).flat());
 assert.deepEqual(f.packets,[]);
});

test('queued paths and flags use one physical packet and leave Return separate',async t=>{
 const packets=[];
 const f=await codexPauseFixture(t,events=>{
  packets.push(Array.from(events,([down,up])=>[down.name,down.code,up.name,up.code]));
  return events.length;
 });
 const codes={'.':'Period','/':'Slash','-':'Minus','=':'Equal','[':'BracketLeft',']':'BracketRight',
  ';':'Semicolon',"'":'Quote','`':'Backquote','\\':'Backslash',',':'Comma',' ':'Space'};
 const text='./src/x.rs --opt=[a,b];\'c\'`d`\\e';
 let at=5;
 for(const key of text)f.key(key,at++,{code:codes[key]??'Key'+key.toUpperCase()});
 f.key('Enter',at);
 await tick();
 assert.deepEqual(packets,[[...text].map(key=>{
  const code=codes[key]??'Key'+key.toUpperCase();
  return [key,code,key,code];
 })]);
 assert.deepEqual(f.seen,['press Enter','release Enter']);
});

test('punctuation never bridges a modified, keypad or repeated key',async t=>{
 const packets=[];
 const f=await codexPauseFixture(t,events=>{
  packets.push(events.map(([down])=>down.name).join(''));
  return events.length;
 });
 for(const [key,options] of [['_',{code:'Minus',shiftKey:true}],['.',{code:'NumpadDecimal'}],
                             ['.',{code:'Period',repeat:true}],['.',{code:'Period',altKey:true}]]){
  f.key('a',10);f.key('.',11,{code:'Period'});f.key(key,12,options);
  f.key('/',13,{code:'Slash'});f.key('b',14);await tick();
  assert.deepEqual(packets,['a.','/b']);
  assert.deepEqual(f.seen,[(options.repeat?'repeat ':'press ')+key,'release '+key]);
  packets.length=f.seen.length=0;
 }
});

test('only complete consecutive strokes share an IPC and preserve the last physical pause',async t=>{
 const f=await codexPauseFixture(t,events=>events.length);
 await f.burst();
 f.key('Enter',270);await tick();
 await f.advance(159);assert.deepEqual(f.seen,[]);
 await f.advance(1);assert.deepEqual(f.seen,['press Enter','release Enter']);
 f.seen.length=0;
 f.key('a',300);f.key('b',310,{repeat:true});f.key('c',320);await tick();
 assert.deepEqual(f.seen,['press a','release a','repeat b','release b','press c','release c']);
});

test('a 64-key burst keeps the real final release after a delayed packet receipt',async()=>{
 const receipt=deferred(),trace=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='text_strokes_shell'){
   trace.push(args.events.map(([down,up])=>down.name===up.name&&
    down.phase==='press'&&up.phase==='release'?down.name:'?').join(''));
   return trace.length===1?receipt.promise:args.events.length;
  }
  if(name==='key_event_shell'){
   trace.push(args.event.phase+' '+args.event.name);
   return true;
  }
  return null;
 });
 await h.click('#open');h.focus('canvas');
 const canvas=h.el('canvas');
 function down(key){
  const code=/^[0-9]$/.test(key)?'Digit'+key:'Key'+key.toUpperCase();
  const event={key,code,timeStamp:performance.now(),isTrusted:true,currentTarget:canvas,preventDefault(){}};
  canvas.handlers.keydown(event);
  return ()=>canvas.handlers.keyup({...event,timeStamp:performance.now()});
 }
 const packet='abcdefghijklmnopqrstuvwxyz012345';
 for(const key of packet)down(key)();
 await tick();
 assert.deepEqual(trace,[packet]);
 // Reuse the same physical codes while the first packet is in flight.
 // Its receipt must not retire the final key, which is still held.
 const tail=packet.slice(0,-1);
 for(const key of tail)down(key)();
 const release=down('5');
 await tick();assert.deepEqual(trace,[packet]);
 receipt.resolve(packet.length);await tick();
 assert.deepEqual(trace,[packet,tail,'press 5']);
 release();await tick();
 assert.deepEqual(trace,[packet,tail,'press 5','release 5']);
 assert.equal(h.el('#input').disabled,false);
});

test('a declined packet preserves individual preview keys and their native receipts',async t=>{
 let calls=0;
 const f=await codexPauseFixture(t,()=>{calls++;return 0;});
 f.key('a',10);f.key('z',11);f.key('w',12);await tick();
 assert.equal(calls,1);
 assert.deepEqual(f.seen,['press a','release a','press z','release z','press w','release w']);
});

test('a verified preview receipt retires only its adjacent Add prefix',async t=>{
 const consumed=[];
 const f=await codexPauseFixture(t,events=>{
  let count=0;
  while(events[count]?.[0].name==='a')count++;
  if(count<2)return 0;
  consumed.push(count);
  return count;
 });
 const keys='a'.repeat(30)+'z'+'a'.repeat(32)+'w';
 for(let i=0;i<keys.length;i++)f.key(keys[i],10+i);
 await tick();
 assert.deepEqual(consumed,[30,32]);
 assert.deepEqual(f.seen,['press z','release z','press w','release w']);
});

test('a non-BMP keyup uses the same typing budget as its paired press',async t=>{
 let grouped=0;
 const f=await codexPauseFixture(t,events=>{grouped+=events.length;return events.length;});
 for(let i=0;i<129;i++)f.key('💡',10+i,{code:'KeyA'});
 f.key('Enter',140);
 await tick();
 assert.equal(f.h.el('#input').disabled,false);
 assert.equal(grouped,128);
 assert.deepEqual(f.seen,['press 💡','release 💡','press Enter','release Enter']);
});

test('an uncertain packet receipt locks the queue without retrying text or Return',async t=>{
 const f=await codexPauseFixture(t,()=>null);
 f.key('a',10);f.key('b',11);f.key('Enter',12);await tick();
 assert.equal(f.h.el('#input').disabled,true);
 assert.deepEqual(f.seen,[]);
});

test('the physical keyboard budget is bounded independently of control events',async t=>{
 const f=await codexPauseFixture(t,events=>events.length);
 for(let i=0;i<1024;i++)f.key('a',10+i);
 f.key('Enter',1050);
 assert.equal(f.h.el('#input').disabled,false);
 f.key('a',1100);
 assert.match(f.h.el('#status').textContent,/Keyboard queue full/);
 await tick();assert.deepEqual(f.seen,[]);
});

test('quick, modified, repeated and untrusted keys bypass the Codex pause',async t=>{
 const f=await codexPauseFixture(t);
 for(const [stamp,text,enter] of [
  [269,{},{}],[270,{repeat:true},{}],[270,{isTrusted:false},{}],
  [270,{},{shiftKey:true}],[270,{},{repeat:true}],[270,{},{isTrusted:false}],
 ]){
  await f.burst(text);f.key('Enter',stamp,enter);await tick();
  assert.equal(f.seen[0],enter.repeat?'repeat Enter':'press Enter');
 }
 await f.leaveCodex();await f.burst();f.key('Enter',270);await tick();
 assert.equal(f.seen[0],'press Enter');
});

for(const cause of ['blur','paste review','Codex exit','session replacement']){
 test('a deferred Codex Return is retired on '+cause,async t=>{
  const f=await codexPauseFixture(t);
  await f.burst();f.key('Enter',1820);await tick();
  assert.deepEqual(f.seen,[]);
  if(cause==='blur'){f.h.windowFocus(false);f.h.windowFocus(true);}
  if(cause==='Codex exit')await f.leaveCodex();
  if(cause==='session replacement'){
   await f.h.click('#close');await f.h.click('#open');f.h.focus('canvas');
   assert.equal(f.h.el('#input').disabled,false);
  }
  if(cause==='paste review'){
   const canvas=f.h.el('canvas');
   canvas.handlers.paste({currentTarget:canvas,preventDefault(){},clipboardData:{getData:()=>'a\nb'}});
   assert.equal(f.h.el('#paste-review').hidden,false);
  }
  await f.advance(200);assert.deepEqual(f.seen,[]);
  if(cause==='paste review'){
   await f.h.click('#paste-confirm');await tick();
   assert.deepEqual(f.seen,['paste']);
  }
 });
}

test('a pending first press leaves room for 128 keys and their ordered releases',async()=>{
 for(const tracks of [false,true]){
  const first=deferred(),seen=[];
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return 1;
   if(name==='key_event_shell'){
    seen.push(args.event.phase);
    if(seen.length===1)return first.promise;
    return tracks;
   }
   return null;
  });
  await h.click('#open');
  const canvas=h.el('canvas');
  for(let i=0;i<128;i++){
   const event={key:'a',code:'KeyA',currentTarget:canvas,preventDefault(){}};
   canvas.handlers.keydown(event);
   canvas.handlers.keyup(event);
  }
  await tick();
  assert.equal(h.el('#input').disabled,false);
  assert.deepEqual(seen,['press']);
  first.resolve(tracks);
  await tick();
  assert.deepEqual(seen,Array.from({length:128},()=>tracks?['press','release']:['press']).flat());
 }
});

test('release capacity cannot be borrowed by a 129th pending key press',async()=>{
 const h=harness(async name=>name==='open_shell'?1:null);
 await h.click('#open');
 const canvas=h.el('canvas');
 for(let i=0;i<129;i++)canvas.handlers.keydown({key:'a',code:'KeyA',currentTarget:canvas,preventDefault(){}});
 assert.equal(h.el('#input').disabled,true);
 assert.match(h.el('#status').textContent,/Keyboard queue full/);
 await tick();
});

test('keypad presses keep physical identity and Num Lock through local key input',async()=>{
 const seen=[];const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='key_event_shell'||name==='text_shell')seen.push([name,args]);return null;});
 await h.click('#open');
 const press=(key,code,locked)=>h.el('canvas').handlers.keydown({
  key,code,shiftKey:false,altKey:false,ctrlKey:false,preventDefault(){},
  getModifierState:modifier=>modifier==='NumLock'&&locked,
 });
 press('Enter','Enter',false);
 press('Enter','NumpadEnter',false);
 press('Home','Numpad7',false);
 press('7','Numpad7',true);
 press('Clear','Numpad5',false);
 press('Clear','NumpadClear',false);
 await tick();
 assert.deepEqual(seen.map(([name,args])=>name+':'+args.event.name),['key_event_shell:Enter','key_event_shell:Enter','key_event_shell:Home','key_event_shell:7','key_event_shell:Clear']);
 assert.deepEqual(seen.map(([,args])=>[args.event.code,args.event.num_lock]),[
  ['Enter',false],['NumpadEnter',false],['Numpad7',false],['Numpad7',true],['Numpad5',false],
 ]);
});
test('composition and browser paste shortcut are not double sent',async()=>{
 const seen=[];const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='key_event_shell'||name==='paste_shell')seen.push([name,args]);return null;});await h.click('#open');
 h.el('canvas').handlers.keydown({key:'a',isComposing:true});h.el('canvas').handlers.keydown({key:'v',ctrlKey:true});
 h.el('canvas').handlers.paste({clipboardData:{getData:()=> 'hello'},preventDefault(){}});await tick();assert.equal(seen.length,1);assert.equal(seen[0][0],'paste_shell');assert.equal(seen[0][1].text,'hello');
});
test('plain Ctrl+V forwards key events to the PTY when clipboard holds an image or is empty, and keeps text paste review',async()=>{
 let clipboard={kind:'image'};
 const seen=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='read_terminal_paste')return clipboard;
  if(name==='key_event_shell'||name==='paste_shell'){seen.push([name,args]);return name==='key_event_shell';}
  return null;
 });
 await h.click('#open');
 let prevented=0;
 h.el('#ime-input').handlers.keydown({
  key:'v',code:'KeyV',ctrlKey:true,shiftKey:false,altKey:false,metaKey:false,
  currentTarget:h.el('#ime-input'),preventDefault(){prevented++;},
 });
 // Releasing V before the native clipboard reply arrives still keeps Kitty press/release ordered.
 h.el('#ime-input').handlers.keyup({key:'v',code:'KeyV',ctrlKey:true});
 await tick();
 assert.equal(prevented,1);
 assert.equal(seen.length,2);
 assert.equal(seen[0][0],'key_event_shell');
 assert.equal(seen[0][1].event.phase,'press');
 assert.equal(seen[0][1].event.name,'v');
 assert.equal(seen[0][1].event.code,'KeyV');
 assert.equal(seen[0][1].event.ctrl,true);
 assert.equal(seen[1][0],'key_event_shell');
 assert.equal(seen[1][1].event.phase,'release');

 // Immediate Enter after an image Ctrl+V is not swallowed by the refused-paste Return guard.
 let enterPrevented=0;
 h.el('#ime-input').handlers.keydown({
  key:'Enter',code:'Enter',currentTarget:h.el('#ime-input'),preventDefault(){enterPrevented++;},
 });
 await tick();
 assert.equal(seen.length,3);
 assert.equal(seen[2][1].event.name,'Enter');
 assert.equal(enterPrevented,1);

 // Plain text clipboard still routes through paste review (single-line direct, multiline reviewed).
 clipboard={kind:'text',text:'hello world'};
 h.el('#ime-input').handlers.keydown({
  key:'v',code:'KeyV',ctrlKey:true,currentTarget:h.el('#ime-input'),preventDefault(){},
 });
 await tick();
 assert.equal(seen.at(-1)[0],'paste_shell');
 assert.equal(seen.at(-1)[1].text,'hello world');

 clipboard={kind:'text',text:'line1\nline2'};
 h.el('#ime-input').handlers.keydown({
  key:'v',code:'KeyV',ctrlKey:true,currentTarget:h.el('#ime-input'),preventDefault(){},
 });
 await tick();
 assert.equal(h.el('#paste-review').hidden,false);
 await h.click('#paste-cancel');

 // DOM paste fallback with an image item and no text also forwards Ctrl+V instead of refusing.
 const beforeFallback=seen.length;
 h.el('#ime-input').handlers.paste({
  currentTarget:h.el('#ime-input'),
  clipboardData:{getData:()=>'',items:[{kind:'file',type:'image/png'}]},
  preventDefault(){},
 });
 await tick();
 assert.equal(seen.length,beforeFallback+2);
 assert.deepEqual(seen.slice(beforeFallback).map(([,args])=>args.event.phase),['press','release']);
 assert.equal(seen.at(-1)[0],'key_event_shell');
 assert.equal(seen.at(-1)[1].event.name,'v');
 assert.equal(seen.at(-1)[1].event.ctrl,true);
});
test('slow Ctrl+V keeps Kitty modifiers, two paste decisions, typing and Return in physical order',async()=>{
 const first=deferred(),second=deferred(),reads=[first,second],seen=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='read_terminal_paste')return reads.shift().promise;
  if(name==='paste_shell')seen.push(args.text);
  if(name==='key_event_shell'){seen.push(args.event.phase+' '+args.event.name);return true;}
 });
 await h.click('#open');
 const canvas=h.el('canvas');
 const fire=(phase,key,code,ctrlKey=false)=>canvas.handlers[phase]({key,code,ctrlKey,currentTarget:canvas,preventDefault(){}});
 function stroke(key,code,ctrl=false){fire('keydown',key,code,ctrl);fire('keyup',key,code,ctrl);}
 fire('keydown','Control','ControlLeft',true);
 stroke('v','KeyV',true);
 fire('keyup','Control','ControlLeft');
 stroke('z','KeyZ');
 stroke('v','KeyV',true);
 stroke('Enter','Enter');
 second.resolve({kind:'text',text:'中文'});
 await tick();
 assert.deepEqual(seen,['press Control']);
 first.resolve({kind:'image'});
 await tick();
 assert.deepEqual(seen,['press Control','press v','release v','release Control','press z','release z',
   '中文','press Enter','release Enter']);
});
test('Send command waits for the paste decision before submitting the displayed prompt',async()=>{
 for(const held of [false,true])for(const outcome of ['review','refused','timeout','escape','blur','accepted']){
  const clipboard=deferred(),sent=[];
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return 1;
   if(name==='poll_shell')return null;
   if(name==='local_command_blocks')return {owner:args.owner,enabled:true,blocks:[],bookmarked:[]};
   if(name==='read_terminal_paste')return clipboard.promise;
   if(name==='paste_shell'){sent.push(['paste',args.text]);return null;}
   if(name==='submit_local_chat'){sent.push(['submit',args.prompt]);return true;}
   throw Error('unexpected IPC '+name);
  },({epoch})=>({...channelHealth(epoch),chat:{surface:'prompt',prompt:'1',newest_completed:null}}));
  await h.click('#open-integrated');
  h.click('#terminal-unified-mode');
  const origin=h.el('#ime-input'),panel=h.el('#paste-review'),button=h.el('#terminal-chat-send');
  panel.ownerDocument={activeElement:origin};
  const chord={key:'V',code:'KeyV',ctrlKey:true,shiftKey:true,currentTarget:origin,preventDefault(){}};
  origin.handlers.keydown(chord);origin.handlers.keyup(chord);
  assert.equal(button.disabled,false);
  if(held)button.handlers.pointerdown();
  else{h.click('#terminal-chat-send');h.click('#terminal-chat-send');}
  await tick();
  assert.deepEqual(sent,[]);
  if(outcome==='escape')origin.handlers.keydown({key:'Escape',target:origin,currentTarget:origin,
    preventDefault(){},stopPropagation(){}});
  if(outcome==='blur'){h.windowFocus(false);h.windowFocus(true);}
  if(outcome==='timeout')clipboard.reject(Error('Clipboard timeout'));
  else clipboard.resolve(outcome==='refused'?{kind:'too_large'}:{kind:'text',text:outcome==='review'?'one\ntwo':'中文'});
  await tick();
  if(held){button.handlers.click({detail:1});await tick();}
  assert.equal(panel.hidden,outcome!=='review');
  assert.deepEqual(sent,outcome==='accepted'?[['paste','中文'],['submit','1']]:[],outcome);
  assert.equal(button.disabled,outcome==='accepted');
  if(held&&['escape','blur'].includes(outcome)){
   button.handlers.pointerdown();button.handlers.click({detail:1});await tick();
   assert.deepEqual(sent,[['submit','1']]);
  }
  if(outcome==='review'){
   h.click('#paste-confirm');await tick();
   assert.deepEqual(sent,[['paste','one\ntwo']]);
  }
 }
});

test('Ctrl+V cannot submit an earlier draft on refusal, multiline review or focus loss',async()=>{
 for(const value of [{kind:'too_large'},{kind:'text',text:'\x1b'},{kind:'text',text:'a\nb'},
   {kind:'image',blur:true},{kind:'text',text:'not for another view',blur:true}]){
  const clipboard=deferred(),seen=[];
  const h=harness(async name=>{
   if(name==='open_shell')return 1;
   if(name==='read_terminal_paste')return clipboard.promise;
   if(name==='key_event_shell'||name==='paste_shell')seen.push(name);
  });
  await h.click('#open');
  const input=h.el('#ime-input');
  for(const [key,code] of [['v','KeyV'],['Enter','Enter']]){
   input.handlers.keydown({key,code,ctrlKey:key==='v',currentTarget:input,preventDefault(){}});
   input.handlers.keyup({key,code});
  }
  await tick();
  if(value.blur){h.windowFocus(false);h.windowFocus(true);}
  clipboard.resolve(value);
  await tick();
  assert.deepEqual(seen,[]);
  assert.equal(h.el('#paste-review').hidden,value.text!=='a\nb');
  if(value.kind==='too_large')assert.match(h.el('#status').textContent,/4096-byte/);
  if(value.text==='a\nb'){
   await h.click('#paste-confirm');await tick();
   assert.deepEqual(seen,['paste_shell']);
  }
 }
});
test('failed Ctrl+V blocks the adjacent Return and its repeats but not a fresh Return',async()=>{
 for(const queued of [true,false]){
  const clipboard=deferred(),seen=[];
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return 1;
   if(name==='read_terminal_paste')return clipboard.promise;
   if(name==='paste_shell')seen.push(args.text);
   if(name==='key_event_shell'){seen.push(args.event.phase+' '+args.event.name);return true;}
  });
  await h.click('#open');
  const input=h.el('#ime-input');
  function press(key,repeat=false){
   input.handlers.keydown({key,code:key==='v'?'KeyV':'Enter',ctrlKey:key==='v',
    repeat,currentTarget:input,preventDefault(){}});
  }
  press('v');input.handlers.keyup({key:'v',code:'KeyV',ctrlKey:true});
  if(queued)press('Enter');
  clipboard.reject(new Error('Terminal paste callback was cancelled.'));
  await tick();
  assert.match(h.el('#status').textContent,/Clipboard read failed/);
  if(!queued)press('Enter');
  press('Enter',true);
  input.handlers.keyup({key:'Enter',code:'Enter'});
  await tick();
  assert.deepEqual(seen,[]);
  press('Enter');input.handlers.keyup({key:'Enter',code:'Enter'});
  await tick();
  assert.deepEqual(seen,['press Enter','release Enter']);
 }
});
test('a stuck old keyboard queue does not block a new session',async()=>{
 let epoch=0;const old=deferred(),seen=[];const h=harness(async(name,args)=>{if(name==='open_shell')return ++epoch;if(name==='key_event_shell'){seen.push(args.epoch);if(args.epoch===1)return old.promise;}return null;});
 const key=()=>h.el('canvas').handlers.keydown({key:'a',preventDefault(){}});
 await h.click('#open');key();await tick();await h.click('#close');await h.click('#open');key();await tick();assert.deepEqual(seen,[1,2]);old.resolve();await tick();assert.equal(h.el('#input').disabled,false);
});

test('line submit waits for previously accepted keys without dropping them',async()=>{
 const first=deferred(),seen=[];let keys=0;
 const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='key_event_shell'){seen.push(args.event.name);if(++keys===1)return first.promise;}if(name==='write_shell'){seen.push('command');return args.bytes.length;}return null;});await h.click('#open');
 const key=name=>h.el('canvas').handlers.keydown({key:name,preventDefault(){}});key('a');await tick();key('b');h.el('#input').value='echo';const submit=h.submit();await tick();assert.deepEqual(seen,['a']);first.resolve();await submit;assert.deepEqual(seen,['a','b','command']);
});
test('composition commit reaches text IPC once and stale close commit is dropped',async()=>{
 const seen=[];const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='text_shell')seen.push(args.text);return null;});await h.click('#open');
 const ime=h.el('#ime-input');ime.handlers.compositionstart();ime.handlers.input({data:'zhong',isComposing:true});ime.handlers.compositionend({data:'中文'});ime.handlers.input({data:'中文',inputType:'insertText'});await tick();assert.deepEqual(seen,['中文']);
 ime.handlers.compositionstart();await h.click('#close');ime.handlers.compositionend({data:'旧文本'});ime.handlers.input({data:'旧文本',inputType:'insertText'});await tick();assert.deepEqual(seen,['中文']);
});

test('trusted keys queued by GTK before window blur still reach the same visible terminal',async()=>{
 const seen=[];
 let imeKeydown;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='key_event_shell')seen.push(args.event.text);
  if(name==='text_shell')seen.push(args.text);
  return null;
 },undefined,undefined,undefined,{},undefined,{installIme:(field,options)=>{
  const adapter=installIme(field,options);
  // This fixture keeps only the last listener. Replay both in DOM order.
  imeKeydown=field.handlers.keydown;
  return adapter;
 }});
 await h.click('#open');
 h.focus('#ime-input');
 const field=h.el('#ime-input'),doc=h.el('#terminal-content').ownerDocument;
 const type=key=>{
  const press={isTrusted:true,key,code:'Key'+key.toUpperCase(),currentTarget:field};
  imeKeydown(press);field.handlers.keydown(press);
  field.handlers.beforeinput({isTrusted:true,cancelable:true,inputType:'insertText',data:key,
    preventDefault(){this.defaultPrevented=true;}});
  field.handlers.keyup(press);
 };
 type('a');
 doc.hasFocus=()=>false;h.windowFocus(false);
 type('b');type('c');
 await tick();
 assert.deepEqual(seen,['a','b','c']);
 doc.hidden=true;type('d');
 doc.hidden=false;h.focus('#input');type('e');
 await tick();
 assert.deepEqual(seen,['a','b','c']);
});

test('IME commit requires window focus even while the textarea stays active',async()=>{
 const seen=[],frames=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='text_shell')seen.push(args.text);
  return null;
 },undefined,undefined,undefined,{},undefined,{requestAnimationFrame:fn=>frames.push(fn)});
 await h.click('#open');
 h.focus('#ime-input');
 const field=h.el('#ime-input'),doc=h.el('#terminal-content').ownerDocument;
 field.handlers.compositionstart();
 field.handlers.compositionupdate({data:'ni'});
 field.handlers.compositionend({data:'ni'});
 frames.splice(0).forEach(fn=>fn());
 doc.hasFocus=()=>false;
 assert.equal(doc.activeElement,field);
 frames.splice(0).forEach(fn=>fn());
 await tick();
 assert.deepEqual(seen,[]);
 doc.hasFocus=()=>true;
 field.handlers.compositionstart();
 field.handlers.compositionend({data:'你'});
 frames.splice(0).forEach(fn=>fn());
 await tick();
 assert.deepEqual(seen,['你']);
});

test('explicit recovery replaces lost frame and stale poll cannot overwrite it',async()=>{
 const old=deferred();let calls=0;const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));frame.session='pty-demo';frame.revision=8;
 const h=harness(async(name)=>{if(name==='open_shell')return 1;if(name==='poll_shell')return ++calls===1?old.promise:null;if(name==='recover_shell')return frame;if(name==='ack_shell')return;throw Error(name)});
 const opening=h.click('#open');await tick();await h.click('#recover');old.reject(Error('obsolete transport failure'));await opening;
 assert.equal(h.timers.size,1);assert.match(h.el('#status').textContent,/snapshot recovered/);assert.equal(h.el('#input').disabled,false);
});
test('recovery never unlocks input after a partial command write failure',async()=>{
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));frame.session='pty-demo';
 const h=harness(async(name)=>{if(name==='open_shell')return 1;if(name==='poll_shell')return null;if(name==='write_shell')throw Error('failed');if(name==='recover_shell')return frame;});
 await h.click('#open');h.el('#input').value='echo hi';await h.submit();await h.click('#recover');assert.equal(h.el('#input').disabled,true);assert.equal(h.el('#send').disabled,true);assert.equal(h.timers.size,1);
});
test('close distinguishes queued cleanup from confirmed direct-child reaping',async()=>{
 for(const pending of [true,false]) {
  const h=harness(async name=>{if(name==='open_shell')return 1;if(name==='close_shell')return {cleanup_pending:pending};return null;});
  await h.click('#open');await h.click('#close');
  assert.match(h.el('#status').textContent,pending?/may still be pending/:/direct child reaped/);
  assert.match(h.el('#status').textContent,/Descendant containment is not provided/);
 }
});
test('visible Unicode snapshot omits wide continuation padding',async()=>{
 const frame=JSON.parse(fs.readFileSync(new URL('../web/unicode-frame.json',import.meta.url),'utf8'));frame.session='pty-demo';let sent=false;
 const h=harness(async name=>{if(name==='open_shell')return 1;if(name==='poll_shell'){if(sent)return null;sent=true;return frame;}return null;});
 await h.click('#open');await h.click('#copy-visible');assert.match(h.el('#history-output').value,/^中文 A/);
});

test('multiline clipboard sends only reviewed text and close invalidates pending paste',async()=>{
 let epoch=0;const sent=[];const h=harness(async(name,args)=>{if(name==='open_shell')return ++epoch;if(name==='paste_shell')sent.push(args);return null;});
 await h.click('#open');const paste=text=>h.el('canvas').handlers.paste({clipboardData:{getData:()=>text},preventDefault(){}});
 paste('echo one\necho two');await tick();assert.equal(sent.length,0);assert.equal(h.el('#paste-review').hidden,false);
 await h.click('#paste-confirm');await tick();assert.equal(sent[0].text,'echo one\necho two');assert.equal(sent[0].epoch,1);
 paste('stale\n');await h.click('#close');await h.click('#open');await h.click('#paste-confirm');await tick();assert.equal(sent.length,1);assert.equal(h.el('#paste-preview').value,'');
});
test('terminal exit discards pending paste without transmitting clipboard',async()=>{
 let exited=false;const sent=[];const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='paste_shell')sent.push(args);return null;},args=>({epoch:args.epoch,exited,unsupported:'0'}));
 await h.click('#open');h.el('#ime-input').handlers.paste({clipboardData:{getData:()=> 'echo unsafe\n'},preventDefault(){}});
 exited=true;await [...h.timers.values()][0]();await h.click('#paste-confirm');await tick();assert.deepEqual(sent,[]);assert.equal(h.el('#paste-review').hidden,true);
});

test('exit during a pending completed line write never unlocks terminal input',async()=>{
 const write=deferred();let exited=false;
 const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='write_shell')return write.promise;return null;},args=>({epoch:args.epoch,exited,unsupported:'0'}));
 await h.click('#open');h.el('#input').value='echo hi';const submit=h.submit();await tick();
 exited=true;await [...h.timers.values()][0]();write.resolve(8);await submit;
 assert.equal(h.el('#input').disabled,true);assert.equal(h.el('#send').disabled,true);
});

test('writer health failure stops a partial line before any suffix is replayed',async()=>{
 const write=deferred(),writes=[];let error=null;
 const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='write_shell'){writes.push(args.bytes);return write.promise;}return null;},args=>({epoch:args.epoch,exited:false,unsupported:'0',write_error:error}));
 await h.click('#open');h.el('#input').value='echo hi';const submit=h.submit();await tick();
 error='broken pipe';await [...h.timers.values()][0]();write.resolve(2);await submit;
 assert.equal(writes.length,1);assert.equal(h.el('#input').disabled,true);
 assert.match(h.el('#status').textContent,/2 bytes accepted.*input became unavailable/);
});

test('poll failure during line write keeps its safety lock after successful completion',async()=>{
 const write=deferred();let fail=false;
 const h=harness(async(name)=>{if(name==='open_shell')return 1;if(name==='write_shell')return write.promise;if(name==='poll_shell'&&fail)throw Error('transport lost');return null;});
 await h.click('#open');h.el('#input').value='ok';const submit=h.submit();await tick();
 fail=true;await [...h.timers.values()][0]();write.resolve(3);await submit;
 assert.equal(h.el('#input').disabled,true);assert.equal(h.el('#send').disabled,true);
 assert.match(h.el('#status').textContent,/transport lost/);
});

test('recovery burst admits one full-frame request while its IPC is pending',async()=>{
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));frame.session='pty-demo';
 const pending=deferred();let requests=0;
 const h=harness(async name=>{if(name==='open_shell')return 1;if(name==='recover_shell'){requests++;return pending.promise;}return null;});
 await h.click('#open');const first=h.click('#recover');
 const extras=[];for(let i=0;i<200;i++)extras.push(h.click('#recover'));
 pending.resolve(frame);await Promise.all([first,...extras]);assert.equal(requests,1);
 assert.equal(h.timers.size,1);assert.match(h.el('#status').textContent,/snapshot recovered/);
});

test('failed recovery permits an explicit retry, not an automatic replay',async()=>{
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));frame.session='pty-demo';
 let requests=0;
 const h=harness(async name=>{if(name==='open_shell')return 1;if(name==='recover_shell'){if(++requests===1)throw Error('lost');return frame;}return null;});
 await h.click('#open');await h.click('#recover');await tick();
 assert.equal(requests,1);assert.equal(h.timers.size,0);assert.match(h.el('#status').textContent,/Recovery failed/);
 await h.click('#recover');assert.equal(requests,2);assert.equal(h.timers.size,1);
});

test('stuck old recovery neither blocks new epoch nor releases its in-flight guard',async()=>{
 const pending=[deferred(),deferred()];let epoch=0,requests=0;
 const h=harness(async name=>{if(name==='open_shell')return ++epoch;if(name==='recover_shell')return pending[requests++].promise;return null;});
 await h.click('#open');const old=h.click('#recover');await h.click('#close');await h.click('#open');const fresh=h.click('#recover');
 assert.equal(requests,2);pending[0].reject(Error('old'));await old;await h.click('#recover');assert.equal(requests,2);
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));frame.session='pty-demo';frame.epoch=2;
 pending[1].resolve(frame);await fresh;assert.equal(h.timers.size,1);assert.match(h.el('#status').textContent,/snapshot recovered/);
});

test('oversized committed text is rejected before encoding without locking input',async()=>{
 const lengths=[],seen=[];
 class BoundedEncoder extends TextEncoder{encode(text){lengths.push(text.length);assert.ok(text.length<=4096);return super.encode(text);}}
 const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='text_shell')seen.push(args.text);return null;},undefined,BoundedEncoder);
 await h.click('#open');const ime=h.el('#ime-input');
 for(const text of ['x'.repeat(1_000_000),'😀'.repeat(2049)]){
  ime.handlers.compositionstart();ime.handlers.compositionend({data:text});await tick();
  assert.deepEqual(lengths,[]);assert.deepEqual(seen,[]);assert.equal(h.el('#input').disabled,false);
  assert.match(h.el('#status').textContent,/4096-byte limit/);
 }
 for(const text of ['é'.repeat(2048),'😀'.repeat(1024)]){
  ime.handlers.compositionstart();ime.handlers.compositionend({data:text});await tick();
  assert.equal(seen.at(-1),text);
 }
 ime.handlers.compositionstart();ime.handlers.compositionend({data:'é'.repeat(2048)+'x'});await tick();
 assert.equal(seen.length,2);assert.equal(h.el('#input').disabled,false);
});
test('Send line ignores preedit, then writes only the completed command and a deliberate blank line',async()=>{
 const writes=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='write_shell'){writes.push(new TextDecoder().decode(Uint8Array.from(args.bytes)));return args.bytes.length;}
 });
 await h.click('#open');
 const input=h.el('#input'),send=h.el('#send');
 input.value='示例';input.handlers.compositionstart();
 input.value='示例xue';input.handlers.input({isComposing:true,data:'xue'});
 assert.ok(send.disabled);
 let prevented=false;
 send.handlers.pointerdown({preventDefault(){prevented=true;}});
 assert.ok(prevented);
 await h.submit();
 input.handlers.compositionend({data:''});
 input.handlers.blur();
 input.handlers.keyup({key:'Enter'});
 await h.submit();
 assert.equal(input.value,'示例xue');
 assert.deepEqual(writes,[]);
 input.value='示例雪';input.handlers.input({isComposing:false});
 assert.equal(send.disabled,false);
 await h.submit();await h.submit();
 assert.deepEqual(writes,['示例雪\n','\n']);
});

test('Send line waits for physical release even if focus or modifiers change',async()=>{
 const h=harness(async name=>name==='open_shell'?1:null);
 await h.click('#open');
 const press=(code,extra={})=>{
  const event={key:'Enter',target:h.el('#input'),code,preventDefault(){this.defaultPrevented=true;},...extra};
  h.keydown(event);
  return !!event.defaultPrevented;
 };
 for(const code of ['Enter','NumpadEnter']){
  assert.equal(press(code,{target:h.el('#send'),shiftKey:true}),false);
  assert.equal(press(code,{target:h.el('#input'),repeat:true}),true);
  assert.equal(press('KeyV',{key:'v',ctrlKey:true}),false);
  h.keyup({key:'Shift',code:'ShiftLeft'});
  assert.equal(press(code,{target:h.el('#ime-input')}),true);
  assert.equal(press(code),true);
  h.keyup({code,key:'Enter',target:h.el('#open')});
  assert.equal(press(code,{key:'Process',isComposing:true,keyCode:229}),false);
  assert.equal(press(code),true);
  h.keyup({code,key:'Enter',target:h.el('#open')});
  assert.equal(press(code),false);
  h.windowFocus(false);h.windowFocus(true);
  assert.equal(press(code),false);
  h.keyup({code,key:'Enter'});
 }
});

test('Send line keeps the jsh return byte and accepts explicit paste after interrupted input',async()=>{
 const writes=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='write_shell'){writes.push(new TextDecoder().decode(Uint8Array.from(args.bytes)));return args.bytes.length;}
  if(name==='local_command_blocks')return {owner:args.owner,enabled:true,blocks:[],bookmarked:[]};
 });
 await h.click('#open-integrated');
 const input=h.el('#input');
 input.value='xue';input.handlers.input({isComposing:true,data:'xue'});
 await h.submit();
 assert.deepEqual(writes,[]);
 input.value='雪';input.handlers.input({inputType:'insertFromPaste'});
 await h.submit();
 assert.deepEqual(writes,['雪\r']);
});

test('command byte bound reserves newline before encoding and permits correction',async()=>{
 const lengths=[],writes=[];
 class BoundedEncoder extends TextEncoder{encode(text){lengths.push(text.length);assert.ok(text.length<=4096);return super.encode(text);}}
 const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='write_shell'){writes.push(args.bytes);return args.bytes.length;}return null;},undefined,BoundedEncoder);
 await h.click('#open');
 for(const text of ['x'.repeat(1_000_000),'x'.repeat(4096)]){
  h.el('#input').value=text;await h.submit();assert.deepEqual(lengths,[]);assert.deepEqual(writes,[]);
  assert.equal(h.el('#input').value,text);assert.equal(h.el('#input').disabled,false);assert.equal(h.el('#send').disabled,false);
 }
 for(const text of ['x'.repeat(4095),'é'.repeat(2047)+'x','😀'.repeat(1023)+'xxx']){
  h.el('#input').value=text;await h.submit();
  assert.equal(writes.at(-1).length,4096);assert.equal(new TextDecoder().decode(Uint8Array.from(writes.at(-1))),text+'\n');
 }
 h.el('#input').value='é'.repeat(2048);await h.submit();assert.equal(writes.length,3);assert.equal(h.el('#input').disabled,false);
});

test('old completed command cannot erase a reopened session draft',async()=>{
 let epoch=0;const old=deferred(),writes=[];
 const h=harness(async(name,args)=>{if(name==='open_shell')return ++epoch;if(name==='write_shell'){writes.push(args);return old.promise;}return null;});
 await h.click('#open');h.el('#input').value='old';const submit=h.submit();await tick();
 await h.click('#close');await h.click('#open');h.el('#input').value='new unsent draft';
 old.resolve(writes[0].bytes.length);await submit;
 assert.equal(h.el('#input').value,'new unsent draft');assert.equal(h.el('#input').disabled,false);
 assert.equal(writes.length,1);assert.equal(writes[0].epoch,1);assert.equal(h.el('#status').textContent,'Local shell');
});

test('stale partial command acknowledgement sends no suffix into reopened session',async()=>{
 let epoch=0;const old=deferred(),writes=[];
 const h=harness(async(name,args)=>{if(name==='open_shell')return ++epoch;if(name==='write_shell'){writes.push(args);return old.promise;}return null;});
 await h.click('#open');h.el('#input').value='old command';const submit=h.submit();await tick();
 await h.click('#close');await h.click('#open');h.el('#input').value='fresh';old.resolve(1);await submit;
 assert.equal(writes.length,1);assert.equal(h.el('#input').value,'fresh');assert.equal(h.el('#input').disabled,false);
});
test('stale command rejection leaves reopened draft and input unlocked',async()=>{
 let epoch=0;const old=deferred();
 const h=harness(async name=>{if(name==='open_shell')return ++epoch;if(name==='write_shell')return old.promise;return null;});
 await h.click('#open');h.el('#input').value='old';const submit=h.submit();await tick();
 await h.click('#close');await h.click('#open');h.el('#input').value='fresh';old.reject(Error('closed old writer'));await submit;
 assert.equal(h.el('#input').value,'fresh');assert.equal(h.el('#input').disabled,false);assert.equal(h.el('#status').textContent,'Local shell');
});
test('current command success still clears draft after exact accepted suffixes',async()=>{
 const writes=[];const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='write_shell'){writes.push(Array.from(args.bytes));return Math.min(2,args.bytes.length);}return null;});
 await h.click('#open');h.el('#input').value='abc';await h.submit();
 assert.deepEqual(writes,[[97,98,99,10],[99,10]]);assert.equal(h.el('#input').value,'');assert.equal(h.el('#input').disabled,false);
});

const desktopPasteKeys=[
 {key:'V',code:'KeyV',ctrlKey:true,shiftKey:true},
 {key:'Insert',code:'Insert',shiftKey:true},
];
test('releasing a paste modifier first cannot trigger a second paste, v or Insert',async()=>{
 for(const chord of [...desktopPasteKeys,{key:'v',code:'KeyV',ctrlKey:true}]){
  const sent=[];
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return 1;
   if(name==='read_terminal_paste')return {kind:'text',text:'中文'};
   if(name==='paste_shell')sent.push(args.text);
   if(name==='key_event_shell')sent.push(args.event.name);
  });
  await h.click('#open');
  const origin=h.el('#ime-input');
  const press=key=>{
   const event={...key,target:origin,currentTarget:origin,preventDefault(){this.defaultPrevented=true;}};
   h.keydown(event);
   if(!event.defaultPrevented)origin.handlers.keydown(event);
   return !!event.defaultPrevented;
  };
  assert(press(chord));
  const key=chord.shiftKey?'Shift':'Control';
  h.keyup({key,code:key+'Left',target:origin});
  const next={code:chord.code,key:chord.code==='Insert'?'Insert':'v',ctrlKey:chord.ctrlKey&&chord.shiftKey};
  assert(press({...next,repeat:false}));
  assert(press({...next,repeat:true}));
  await tick();
  assert.deepEqual(sent,['中文']);
  h.keyup({...next,target:origin});origin.handlers.keyup(next);
  assert(press(chord));await tick();
  assert.deepEqual(sent,['中文','中文']);
 }
});

test('Ctrl+Shift+V and Shift+Insert each forward one ordered Ctrl+V for an image and review text',async()=>{
 for(const chord of desktopPasteKeys){
  const delayed=deferred(),seen=[];
  let clipboard=delayed.promise,reads=0;
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return 1;
   if(name==='read_terminal_paste'){reads++;return clipboard;}
   if(name==='key_event_shell'){
    const {phase,name,ctrl,shift,code}=args.event;seen.push([phase,name,ctrl,shift,code]);return true;
   }
   if(name==='paste_shell')seen.push(args.text);
  });
  await h.click('#open');
  const stroke=(origin,key,repeat=false)=>{
   let prevented=false;
   origin.handlers.keydown({...key,repeat,currentTarget:origin,preventDefault(){prevented=true;}});
   assert.equal(prevented,true);
   if(!repeat)origin.handlers.keyup({...key,currentTarget:origin});
  };
  const input=h.el('#ime-input'),canvas=h.el('canvas'),enter={key:'Enter',code:'Enter'};
  stroke(input,chord);stroke(input,chord,true);stroke(input,enter);
  await tick();assert.equal(reads,1);assert.deepEqual(seen,[]);
  delayed.resolve({kind:'image'});await tick();
  assert.deepEqual(seen.splice(0),[
   ['press','v',true,false,'KeyV'],['release','v',true,false,'KeyV'],
   ['press','Enter',false,false,'Enter'],['release','Enter',false,false,'Enter'],
  ]);
  clipboard={kind:'text',text:'示例'};
  stroke(canvas,chord);await tick();assert.deepEqual(seen.splice(0),['示例']);
  clipboard={kind:'text',text:'echo first\necho second'};
  for(const button of ['#paste-cancel','#paste-confirm']){
   stroke(input,chord);stroke(input,enter);await tick();
   assert.deepEqual(seen,[]);assert.equal(h.el('#paste-review').hidden,false);
   await h.click(button);await tick();
  }
  assert.deepEqual(seen.splice(0),[clipboard.text]);
  for(const value of [{kind:'empty'},{kind:'too_large'},{kind:'image',blur:true}]){
   clipboard=value;stroke(canvas,chord);stroke(canvas,enter);
   if(value.blur)h.windowFocus(false);
   await tick();assert.deepEqual(seen,[]);
  }
 }
});

test('SSH desktop paste chords retain browser paste without new native clipboard access',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const calls=[];
 const h=harness(async(name,args)=>{
  if(name!=='ssh_terminal'){calls.push(name);return;}
  if(args.action.operation==='open')return owner;
  const {kind}=args.action.command;
  if(kind==='status')return channelHealth(1);
  if(kind!=='poll')calls.push(kind);
  return null;
 });
 h.el('#ssh-terminal-host').value='lab';await h.submitSsh();
 assert.equal(h.el('#input').disabled,false);
 const input=h.el('#ime-input');
 for(const key of desktopPasteKeys){
  input.handlers.keydown({...key,currentTarget:input,preventDefault(){assert.fail('browser paste was blocked');}});
  input.handlers.keyup({...key,currentTarget:input});
 }
 await tick();assert.deepEqual(calls,[]);
 input.handlers.paste({clipboardData:{getData:()=> 'echo first\necho second'},preventDefault(){}});
 assert.equal(h.el('#paste-review').hidden,false);
 await h.click('#paste-confirm');await tick();assert.deepEqual(calls,['paste']);
});

test('plain Insert and modified non-paste Insert keep terminal key semantics',async()=>{
 const seen=[];let prevented=0;
 const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='key_event_shell')seen.push(args);return null;});await h.click('#open');
 for(const modifiers of [{shiftKey:false,ctrlKey:false,altKey:false},{shiftKey:true,ctrlKey:true,altKey:false},{shiftKey:true,ctrlKey:false,altKey:true}]){
  h.el('canvas').handlers.keydown({key:'Insert',...modifiers,preventDefault(){prevented++;}});
 }
 await tick();assert.equal(prevented,3);assert.equal(seen.length,3);assert.deepEqual(seen.map(({event})=>[event.name,event.shift,event.ctrl,event.alt]),[['Insert',false,false,false],['Insert',true,true,false],['Insert',true,false,true]]);
});

test('native clipboard review can omit one final Return and guards the physical key across focus changes',async()=>{
 const sent=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='read_terminal_paste')return {kind:'text',text:'  git diff 中文  \r\n'};
  if(name==='paste_shell')sent.push(args.text);
  if(name==='key_event_shell'){sent.push(args.event.name);return true;}
 });
 await h.click('#open');
 const origin=h.el('#ime-input'),action=h.el('#paste-line-only'),panel=h.el('#paste-review');
 origin.handlers.keydown({currentTarget:origin,key:'v',code:'KeyV',ctrlKey:true,preventDefault(){}});
 origin.handlers.keyup({currentTarget:origin,key:'v',code:'KeyV',ctrlKey:true});
 await tick();
 assert.equal(action.hidden,false);
 assert.deepEqual(sent,[]);
 const enter={key:'Enter',code:'Enter',preventDefault(){this.defaultPrevented=true;}};
 panel.ownerDocument={activeElement:action};panel.contains=node=>node===action;
 origin.isConnected=true;origin.focus=()=>{panel.ownerDocument.activeElement=origin;};
 panel.handlers.keydown({...enter,target:action,shiftKey:true});
 await h.click('#paste-line-only');
 await tick();
 assert.deepEqual(sent,['  git diff 中文  ']);
 assert.equal(panel.ownerDocument.activeElement,origin);
 h.keyup({key:'Shift',code:'ShiftLeft'});
 const held={...enter,target:origin};
 h.keydown(held);
 assert.equal(held.defaultPrevented,true,'modifier release can clear WebKit repeat');
 h.keyup({...enter,target:origin});
 const fresh={...enter,target:origin};
 h.keydown(fresh);
 assert.ok(!fresh.defaultPrevented);
});

test('paste review dismissal returns focus through the production paste event origin',async()=>{
 const sent=[];const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='paste_shell')sent.push(args.text);return null;});await h.click('#open');
 const panel=h.el('#paste-review'),preview=h.el('#paste-preview'),document={activeElement:null};
 panel.ownerDocument=document;panel.contains=target=>target===h.el('#paste-confirm')||target===h.el('#paste-cancel');
 preview.focus=()=>{document.activeElement=preview;};
 for(const selector of ['canvas','#ime-input']){
  let focused=0;const origin=h.el(selector);origin.isConnected=true;origin.focus=()=>{focused++;document.activeElement=origin;};
  document.activeElement=origin;
  origin.handlers.paste({currentTarget:origin,clipboardData:{getData:()=> 'review\n'},preventDefault(){}});
  let entered=false;
  origin.handlers.keydown({key:'Tab',currentTarget:origin,target:origin,preventDefault(){entered=true;},stopPropagation(){}});
  assert.equal(entered,true);assert.equal(document.activeElement,preview);
  document.activeElement=h.el('#paste-confirm');await h.click('#paste-confirm');await tick();assert.equal(focused,1);assert.equal(document.activeElement,origin);
 }
 assert.deepEqual(sent,['review\n','review\n']);
});
test('review Escape at canvas or IME origin cancels rather than reaching shell',async()=>{
 for(const selector of ['canvas','#ime-input']){
  const seen=[];const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='key_event_shell'||name==='paste_shell')seen.push([name,args]);return null;});await h.click('#open');
  const origin=h.el(selector),panel=h.el('#paste-review');panel.ownerDocument={activeElement:origin};
  origin.handlers.paste({currentTarget:origin,clipboardData:{getData:()=> 'echo a\necho b'},preventDefault(){}});
  let prevented=0;origin.handlers.keydown({key:'Escape',target:origin,currentTarget:origin,preventDefault(){prevented++;},stopPropagation(){}});
  await tick();assert.equal(panel.hidden,true);assert.equal(prevented,1);assert.deepEqual(seen,[]);
  h.click('#paste-confirm');await tick();assert.deepEqual(seen,[]);
  origin.handlers.keydown({key:'Escape',target:origin,currentTarget:origin,preventDefault(){}});
  await tick();assert.equal(seen.length,1);assert.equal(seen[0][0],'key_event_shell');assert.equal(seen[0][1].event.name,'Escape');
 }
});
test('already consumed terminal keys never reach shell or dismiss paste review',async()=>{
 for(const selector of ['canvas','#ime-input']){
  const sent=[];const h=harness(async(name,args)=>{if(name==='open_shell')return 1;if(name==='key_event_shell')sent.push(args);return null;});await h.click('#open');
  const origin=h.el(selector),panel=h.el('#paste-review');panel.ownerDocument={activeElement:origin};
  origin.handlers.paste({currentTarget:origin,clipboardData:{getData:()=> 'review\n'},preventDefault(){}});
  for(const key of ['Escape','Enter','ArrowUp','c'])origin.handlers.keydown({key,ctrlKey:key==='c',defaultPrevented:true,currentTarget:origin,target:origin,preventDefault(){},stopPropagation(){}});
  await tick();assert.deepEqual(sent,[]);assert.equal(panel.hidden,false);
  origin.handlers.keydown({key:'ArrowUp',currentTarget:origin,target:origin,preventDefault(){}});await tick();assert.equal(sent.length,1);
 }
});

test('visible grid copy removes only ASCII padding, preserving deliberate Unicode spaces',async()=>{
 const frame=JSON.parse(fs.readFileSync(new URL('../web/unicode-frame.json',import.meta.url),'utf8'));
 frame.session='pty-demo';frame.cols=5;frame.cursor_row=0;frame.cursor_col=0;
 const color={foreground:'#ffffff',background:'#000000',style:0};
 const c=(text,width=1)=>({...color,text,width});
 frame.rows=[
  [c('A'),c('\u00a0'),c(' '),c(' '),c(' ')],
  [c('界',2),c(' ',0),c('\u3000',2),c(' ',0),c(' ')],
  [c('B'),c(' '),c('\u202f'),c(' '),c(' ')],
  [c(' '),c(' '),c(' '),c(' '),c(' ')]
 ];
 const seen=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='poll_shell')return frame;
  if(name==='ack_shell'){seen.push(args.revision);return;}
  assert.fail('unexpected IPC '+name);
 });
 await h.click('#open');h.click('#copy-visible');
 assert.deepEqual(seen,[frame.revision]);
 assert.equal(h.el('#history-output').value,'A\u00a0\n界\u3000\nB \u202f\n');
});

test('live paint failure is not ACKed; same-geometry recovery and detach retain their semantics',async()=>{
 const initial=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 initial.session='1'.padStart(32,'0');
 const cells=initial.rows[0].map((c,i)=>i===0?{...c,text:'X'}:c);
 const delta={kind:'delta',frame:{...initial,base_revision:1,revision:2,rows:[{index:0,cells}]}};
 const recovered={...initial,revision:3,rows:[cells,...initial.rows.slice(1)]};
 const acknowledgements=[], resizes=[];
 let polls=0, fail=false, pixels=[], clip=0, width=300, height=150;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='poll_shell'){polls++;return polls===1?initial:polls===2?delta:null;}
  if(name==='recover_shell')return recovered;
  if(name==='detach_shell')return;
  if(name==='ack_shell'){
   assert.equal(clip,0);assert.equal(pixels.length,initial.rows.length*initial.cols);
   assert.equal(pixels.includes(undefined),false);
   acknowledgements.push([args.revision,pixels[0]]);
   return;
  }
  throw Error(name);
 },undefined,undefined,paintFrame);
 const canvas=h.el('canvas');
 Object.defineProperties(canvas,{
  width:{get:()=>width,set:x=>{width=x;pixels=[];clip=0;resizes.push('width');}},
  height:{get:()=>height,set:x=>{height=x;pixels=[];clip=0;resizes.push('height');}},
 });
 canvas.getContext=()=>({
  setTransform(){},scale(){},clearRect(){assert.equal(clip,0);pixels=[];},
  fillRect(x,y,w,h){
   if(clip||h!==24)return;
   for(let offset=0;offset+12<=w;offset+=12) pixels[y/24*initial.cols+(x+offset)/12]=' ';
  },
  beginPath(){},rect(){},clip(){},strokeRect(){},
  save(){clip++;},restore(){clip--;},
  fillText(text,x,y){
   if(fail)throw Error('paint interrupted');
   pixels[Math.floor(y/24)*initial.cols+x/12]=text;
  },
 });
 await h.click('#open');
 assert.deepEqual(acknowledgements,[[1,initial.rows[0][0].text]]);
 fail=true;await [...h.timers.values()][0]();
 assert.match(h.el('#status').textContent,/paint interrupted/);
 assert.deepEqual(acknowledgements,[[1,initial.rows[0][0].text]]);
 assert.equal(h.el('#input').disabled,true);
 fail=false;await h.click('#recover');
 assert.deepEqual(acknowledgements,[[1,initial.rows[0][0].text],[3,'X']]);
 assert.equal(h.el('#input').disabled,true,'local recovery does not clear input safety locks');
 assert.deepEqual(resizes,['width','height'],'same-geometry update and recovery retain buffers');
 await h.click('#detach');
 assert.deepEqual(resizes,['width','height','width'],'detach still explicitly discards pixels');
 assert.equal(pixels.length,0);
});

test('same-epoch SSH recovery retires old history requests without losing the committed archive page',async()=>{
 const first={session:'d'.repeat(32),epoch:1,generation:1};
 const resumed={...first,generation:2};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),
  session:first.session,epoch:first.epoch};
 const requests=[],selectionWrites=[];
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return first;
  const command=action.command;
  switch(command.kind){
   case 'poll':case 'ack':return null;
   case 'status':return {epoch:1,exited:false,drained:false,write_error:null,unsupported:'0',dropped_reply_bytes:'0'};
   case 'recover':assert.deepEqual(command.owner,first);return {owner:resumed,frame,input_allowed:true};
   case 'history':{
    const pending=deferred();requests.push({command,pending});return pending.promise;
   }
   default:throw Error(command.kind);
  }
 });
 const output=h.el('#history-output'),label=h.el('#history-label');
 output.setSelectionRange=(...range)=>selectionWrites.push(range);
 h.el('#ssh-terminal-host').value='lab';
 await h.submitSsh();
 function result(text,offset,revision='12'){
  return {epoch:1,revision,offset,total_rows:300,text};
 }
 const initial=h.click('#history-refresh');
 requests[0].pending.resolve(result('initial',0));await initial;
 const committed=h.click('#history-older');
 requests[1].pending.resolve(result('retained\u00a0page',20));await committed;
 const retainedLabel=label.textContent;
 const stale=h.click('#history-older');
 assert.equal(requests[2].command.offset,40);
 assert.deepEqual(requests[2].command.owner,first);
 await h.click('#recover');
 assert.equal(output.value,'retained\u00a0page');
 assert.deepEqual(selectionWrites,[[0,0],[0,0]]);

 const fresh=h.click('#history-older');
 assert.equal(requests.length,4,'a retired attachment must not block the current request');
 assert.equal(requests[3].command.offset,40,'new intent starts from the committed offset');
 assert.deepEqual(requests[3].command.owner,resumed);
 requests[2].pending.resolve(result('late old attachment',40,'13'));
 await stale;
 assert.equal(output.value,'retained\u00a0page');
 assert.equal(label.textContent,retainedLabel);
 assert.deepEqual(selectionWrites,[[0,0],[0,0]]);
 requests[3].pending.resolve(result('current attachment',40,'14'));await fresh;
 assert.equal(output.value,'current attachment');
 assert.deepEqual(selectionWrites,[[0,0],[0,0],[0,0]]);
});

function sameEpochInputHarness(onInput) {
 const first={session:'e'.repeat(32),epoch:1,generation:1};
 const attached={...first,generation:3};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),session:first.session};
 const commands=[];
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return first;
  if(action.operation==='attach')return {owner:attached,frame};
  const command=action.command;commands.push(command);
  switch(command.kind){
   case 'recover':return {owner:{...first,generation:2},frame,input_allowed:true};
   case 'write':case 'key':return onInput(command);
   case 'poll':case 'ack':case 'detach':return null;
   case 'status':return {epoch:1,exited:false,drained:false,write_error:null,unsupported:'0',dropped_reply_bytes:'0'};
   default:throw Error(command.kind);
  }
 });
 async function open(){h.el('#ssh-terminal-host').value='lab';await h.submitSsh();}
 async function reattach(){await h.click('#detach');await h.click('#attach');}
 return {...h,open,reattach,commands};
}

test('a Send line receipt restores an idle form but keeps later focus and panel choices',async()=>{
 for(const target of ['body','#input','#send','#cols','#terminal-filter','#ime-input','blur','closed']){
  const receipt=deferred(),written=[];
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return 1;
   if(name==='write_shell'){written.push(args.bytes);return receipt.promise;}
  });
  await h.click('#open');
  const input=h.el('#input'),panel=h.el('#session-tools'),focused=[];
  panel.open=true;
  input.focus=()=>focused.push('form');
  h.el('#ime-input').focus=()=>focused.push('terminal');
  h.focus('#input');input.value='echo test';
  const closeTab=h.el('#terminal-close-tab');
  assert.equal(closeTab.disabled,false);
  const submitting=h.submit();await tick();
  assert.equal(input.disabled,true);
  assert.equal(closeTab.disabled,true,'the line belongs to this tab until its receipt');
  h.focus(target[0]==='#'?target:'body');
  if(target==='blur')h.windowFocus(false);
  if(target==='closed')panel.open=false;
  receipt.resolve(written[0].length);await submitting;
  assert.deepEqual(focused,['body','#input','#send'].includes(target)?['form']:[],target);
  assert.equal(closeTab.disabled,false);
  assert.equal(input.value,'');
  assert.equal(input.disabled,false);
  assert.equal(panel.open,target!=='closed');
  assert.equal(written.length,1);
 }
});

test('late command ACK cannot clear or refocus the same-epoch read-only reattachment',async()=>{
 const old=deferred();
 const h=sameEpochInputHarness(command=>{assert.equal(command.owner.generation,1);return old.promise;});
 let focused=0;
 const input=h.el('#input');input.focus=()=>focused++;
 await h.open();input.value='old write';
 const submit=h.submit();await tick();
 const write=h.commands.find(({kind})=>kind==='write');assert.ok(write);
 await h.reattach();input.value='retained draft';
 old.resolve(write.bytes.length);await submit;
 assert.equal(input.value,'retained draft');
 assert.equal(focused,0);
 assert.equal(input.disabled,true);
 assert.match(h.el('#status').textContent,/view-only mode/);
 assert.equal(h.commands.filter(({kind})=>kind==='write').length,1);
});

for(const result of ['ok','error']){
 test(`retired logical input ${result} cannot dispatch queued keys or change the reattached UI`,async()=>{
  const old=deferred(),keys=[];
  const h=sameEpochInputHarness(command=>{
   keys.push([command.name,command.owner.generation]);
   if(command.name==='a')return old.promise;
   return null;
  });
  await h.open();
  const key=name=>h.el('canvas').handlers.keydown({key:name,preventDefault(){}});
  key('a');await tick();key('b');
  assert.deepEqual(keys,[['a',1]]);
  await h.reattach();
  if(result==='ok')old.resolve(null);else old.reject(Error('old writer closed'));
  await tick();await tick();
  assert.deepEqual(keys,[['a',1]]);
  assert.equal(h.el('#input').disabled,true);
  assert.match(h.el('#status').textContent,/view-only mode/);
 });
}

test('same-shell recovery keeps pending-write safety lock without retrying a stale suffix',async()=>{
 const old=deferred();
 const h=sameEpochInputHarness(()=>old.promise);
 const input=h.el('#input');
 await h.open();input.value='old partial write';
 const submit=h.submit();await tick();
 assert.equal(h.commands.filter(({kind})=>kind==='write').length,1);
 await h.click('#recover');
 assert.match(h.el('#status').textContent,/SSH output snapshot recovered/);
 assert.equal(input.disabled,true);
 old.resolve(1);await submit;
 assert.equal(h.commands.filter(({kind})=>kind==='write').length,1);
 assert.equal(input.value,'old partial write');
 assert.equal(input.disabled,true);
 assert.equal(h.el('#send').disabled,true);
 assert.match(h.el('#status').textContent,/SSH output snapshot recovered/);
});

test('local reconnect targets exactly the detached PTY; startup still allows explicit singleton attach',async()=>{
 const first={session:'b'.repeat(32),epoch:1,generation:1};
 const resumed={...first,generation:3};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const attachArgs=[],frames=[],acks=[];
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return first;
   case 'attach_shell':{
    attachArgs.push(args);
    if(attachArgs.length===1)return null;
    return {owner:resumed,frame:{...raw,session:resumed.session,epoch:resumed.epoch}};
   }
   case 'poll_shell':case 'detach_shell':return null;
   case 'ack_shell':acks.push(args);return null;
   default:throw Error(name);
  }
 },undefined,undefined,(_canvas,frame)=>frames.push(frame));
 await h.click('#attach');assert.equal(attachArgs[0],undefined);
 assert.match(h.el('#status').textContent,/No existing shell/);
 await h.click('#open');await h.click('#detach');await h.click('#attach');
 assert.equal(attachArgs.length,2);
 assert.equal(attachArgs[1].target.session,first.session);
 assert.equal(attachArgs[1].target.epoch,first.epoch);
 assert.deepEqual(Object.keys(attachArgs[1].target).sort(),['epoch','session']);
 assert.equal(frames.length,1);assert.equal(acks.length,1);
 assert.equal(h.el('#input').disabled,true);
 assert.match(h.el('#status').textContent,/view-only/);
});

test('local reconnect never paints or ACKs a foreign, stale, or missing retained target',async()=>{
 const first={session:'7'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const expected={...first,generation:3};
 const replies=[{...expected,session:'8'.repeat(32)},{...expected,epoch:2},first,null,expected];
 const argsSeen=[],frames=[],acked=[];
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return first;
   case 'attach_shell':{
    argsSeen.push(args);
    const owner=replies.shift();
    return owner&&{owner,frame:{...raw,session:owner.session,epoch:owner.epoch}};
   }
   case 'poll_shell':case 'detach_shell':return null;
   case 'ack_shell':acked.push(args);return null;
   default:throw Error(name);
  }
 },undefined,undefined,(_canvas,frame)=>frames.push(frame));
 await h.click('#open');await h.click('#detach');
 for(let i=0;i<4;i++){
  await h.click('#attach');assert.match(h.el('#status').textContent,/retained local session/i);
  assert.equal(frames.length,0);assert.equal(acked.length,0);
 }
 await h.click('#attach');
 assert.equal(argsSeen.length,5);
 assert.ok(argsSeen.every(args=>args.target.session===first.session&&args.target.epoch===first.epoch));
 assert.equal(frames[0].session,first.session);
 assert.equal(acked.length,1);
 assert.equal(h.el('#input').disabled,true);
});

test('the live local roster switches directly to the selected shell view-only',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1};
 const second={session:'b'.repeat(32),epoch:2,generation:1};
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const calls=[],painted=[],late=deferred();
 let firstOpened=false,secondOpened=false,secondPolls=0;
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  switch(name){
    case 'open_shell':assert(!firstOpened);firstOpened=true;return first;
    case 'list_local_shells':return (secondOpened?[first,second]:[first]).map(owner=>owner.epoch);
    case 'open_second_local_shell':assert.equal(args.epoch,first.epoch);secondOpened=true;return second;
    case 'poll_shell':return args.epoch===second.epoch&&++secondPolls===2?late.promise:null;
    case 'detach_shell':case 'ack_shell':return null;
    case 'attach_selected_local_shell':
      assert.equal(args.epoch,first.epoch);
      return {owner:{...first,generation:3},frame:{...frame,session:first.session,epoch:first.epoch}};
    case 'write_shell':assert.equal(args.epoch,second.epoch);return args.bytes.length;
    default:throw Error(name);
  }
 },undefined,undefined,(_canvas,frame)=>painted.push(frame.session));
 await h.click('#open');h.el('#input').value='first-only draft';
 await h.click('#manage-local');assert.equal(h.el('#open-second-local').disabled,true);
 await h.click('#detach');
 await h.click('#manage-local');assert.equal(h.el('#open-second-local').disabled,false);
 await h.click('#open-second-local');
 assert.equal(h.el('#input').value,'');assert.equal(h.el('#input').disabled,false);
 h.el('#input').value='second command';await h.submit();
 const oldPoll=[...h.timers.values()][0]();await tick();assert.equal(secondPolls,2);
 await h.click('#manage-local');
 assert.equal(h.el('#input').disabled,false);
 assert.equal(h.el('#attach-selected-local').disabled,true);
 assert.equal(h.el('#open-second-local').disabled,true);
 h.el('#local-shell-selection').value=String(second.epoch);h.el('#local-shell-selection').handlers.change();
 assert.equal(h.el('#attach-selected-local').disabled,true);
 h.el('#local-shell-selection').value=String(first.epoch);h.el('#local-shell-selection').handlers.change();
 await h.click('#attach-selected-local');
 late.resolve({...frame,session:second.session,epoch:second.epoch});await oldPoll;
 assert.deepEqual(painted,[first.session]);
 assert.equal(h.el('#input').value,'first-only draft');assert.equal(h.el('#input').disabled,true);
 assert.match(h.el('#status').textContent,/view-only/);
 assert.deepEqual(calls.filter(([name])=>name==='write_shell').map(([,args])=>args.epoch),[2]);
 assert.deepEqual(calls.filter(([name])=>['detach_shell','attach_selected_local_shell'].includes(name))
  .map(([name,args])=>[name,args.epoch]),[['detach_shell',1],['detach_shell',2],['attach_selected_local_shell',1]]);
});

test('restoring a split recovers clamped viewport axes and keeps scrolling done while maximized',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1};
 const second={session:'b'.repeat(32),epoch:2,generation:2};
 const fixture=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const h=harness(async name=>{
  if(name==='open_shell')return first;
  if(name==='activate_local_tab')return {Ok:{owner:second,input_allowed:true,
    frame:{...fixture,session:second.session,epoch:second.epoch}}};
  return null;
 });
 const viewport=h.el('#active-pane .viewport'),panes=h.el('#terminal-panes');
 let left=0;
 Object.assign(viewport,{scrollWidth:1728,scrollHeight:1008,clientHeight:433,scrollTop:0});
 Object.defineProperties(viewport,{
  clientWidth:{get:()=>panes.dataset.maximized==='true'?696:340},
  scrollLeft:{get:()=>left=Math.min(left,viewport.scrollWidth-viewport.clientWidth)},
 });
 viewport.scrollTo=(x,y)=>{left=x;viewport.scrollTop=y;};
 const position=()=>[viewport.scrollLeft,viewport.scrollTop];
 const toggle=()=>h.click('#maximize-active-pane');
 await h.click('#open');await h.click('#new-local-tab');await h.click('#split-local');
 h.el('#fit-size').checked=false;
 viewport.scrollTo(1388,296);
 toggle();assert.deepEqual(position(),[1032,296]);
 viewport.scrollTo(1032,222);viewport.handlers.scroll();
 toggle();assert.deepEqual(position(),[1388,222]);

 toggle();assert.deepEqual(position(),[1032,222]);
 viewport.scrollTo(870,222);viewport.handlers.scroll();
 viewport.scrollTo(1032,222);viewport.handlers.scroll();
 toggle();assert.deepEqual(position(),[1032,222]);
});

test('switching the active grid preserves each shell viewport and restores it after rejected activation',async()=>{
 const first={session:'a'.repeat(32),epoch:1,generation:1};
 const second={session:'b'.repeat(32),epoch:2,generation:2};
 const fixture=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame=({session,epoch})=>({...fixture,session,epoch});
 let firstPoll=true,reject=true;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return first;
  if(name==='poll_shell'){
   if(!firstPoll)return null;
   firstPoll=false;
   return frame(first);
  }
  if(name==='ack_shell')return null;
  if(name==='activate_local_tab'){
   if(reject){reject=false;return {Err:'Shell activation refused'};}
   const attachment=args.targetEpoch===1?{...first,generation:3}:
    args.targetEpoch===2?{...second,generation:4}:second;
   return {Ok:{owner:attachment,frame:frame(attachment),input_allowed:true}};
  }
  throw Error(name);
 });
 const viewport=h.el('#active-pane .viewport');
 viewport.scrollTo=(scrollLeft,scrollTop)=>Object.assign(viewport,{scrollLeft,scrollTop});
 const position=()=>[viewport.scrollLeft,viewport.scrollTop];
 const activate=key=>h.el('#local-tab-list').options.find(tab=>tab.dataset.epoch===String(key)).handlers.click();
 await h.click('#open');
 viewport.scrollTo(162,74);
 await h.click('#new-local-tab');
 assert.match(h.el('#status').textContent,/Shell activation refused/);
 assert.deepEqual(position(),[162,74]);
 await h.click('#new-local-tab');
 assert.deepEqual(position(),[0,0]);
 viewport.scrollTo(0,109);
 activate(1);await tick();
 assert.deepEqual(position(),[162,74]);
 activate(2);await tick();
 assert.deepEqual(position(),[0,109]);
});

for(const prefix of ['workspace-group','local-tab'])test(prefix+' rename only returns to the shell after closing the menu',async()=>{
 const {h}=await workspaceNavigation();
 const menu=h.el('#pane-menu'),form=h.el('#'+prefix+'-rename'),focus=[];
 const title={value:'',focus(){focus.push('title');}};
 form.elements={title};
 menu.querySelector=()=>({focus(){focus.push('summary');}});
 h.el('#ime-input').focus=()=>focus.push('terminal');
 menu.open=true;
 h.click('#'+prefix+'-rename-open');
 title.value='draft';
 const escape={key:'Escape',code:'Escape',target:title,preventDefault(){this.defaultPrevented=true;}};
 for(const extra of [{isComposing:true},{keyCode:229},{defaultPrevented:true},{repeat:true}]){
  const event={...escape,...extra};
  menu.handlers.keydown(event);
  assert.equal(menu.open,true);
  assert.equal(!!event.defaultPrevented,!!(extra.defaultPrevented||extra.repeat));
 }
 menu.handlers.keydown({...escape});
 assert.equal(menu.open,false);
 assert.deepEqual(focus,['title','summary']);
 assert.equal(title.value,'draft');
 const repeat={...escape,repeat:true,target:h.el('#ime-input')};
 h.keydown(repeat);
 assert.equal(repeat.defaultPrevented,true);
 h.keyup(repeat);
 menu.open=true;
 title.value='bad\u200dname';
 form.handlers.submit({preventDefault(){}});
 assert.equal(menu.open,true);
 assert.equal(form.hidden,false);
 assert.deepEqual(focus,['title','summary']);
 title.value='Logs';
 form.handlers.submit({preventDefault(){}});
 assert.equal(menu.open,false);
 assert.equal(form.hidden,true);
 menu.open=true;
 h.click('#'+prefix+'-rename-open');
 assert.equal(title.value,'Logs');
 title.value='discard';
 h.click('#'+prefix+'-rename-cancel');
 assert.equal(menu.open,false);
 assert.equal(form.hidden,true);
 assert.deepEqual(focus,['title','summary','terminal','title','terminal']);
});

test('closing or detaching a local pane clears its open rename field',async()=>{
 for(const action of ['#close','#detach']){
  const {h}=await workspaceNavigation();
  const form=h.el('#local-tab-rename');
  form.elements={title:{value:'',focus(){}}};
  h.click('#local-tab-rename-open');
  form.elements.title.value='private draft';
  await h.click(action);
  assert.equal(form.hidden,true,action);
  assert.equal(form.elements.title.value,'',action);
 }
});

test('a new jsh tab dismisses only the launching pane menu after a confirmed switch',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const owner={session:'b'.repeat(32),epoch:2,generation:2};
 for(const outcome of ['confirmed','refused','retry','reopened','elsewhere']){
  const activation=deferred(),focused=[];
  let receipts=0;
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return 1;
   if(name==='activate_local_tab'){assert.equal(args.integrated,true);return activation.promise;}
   if(name==='ack_shell'&&outcome==='retry'&&++receipts===1)throw Error('lost receipt');
   return null;
  });
  await h.click('#open');
  const menu=h.el('#pane-menu');
  menu.open=true;menu.handlers.toggle();
  const form=h.el('#local-tab-rename');
  form.elements={title:{value:'',focus(){}}};
  h.click('#local-tab-rename-open');
  form.elements.title.value='draft';
  h.focus('#new-jsh-tab');
  h.el('#ime-input').focus=()=>focused.push('terminal');
  h.el('#retry-local-tab').focus=()=>focused.push('retry');
  const pending=h.click('#new-jsh-tab');
  assert.equal(menu.open,true);
  assert.equal(form.elements.title.value,'draft');
  h.focus(outcome==='elsewhere'?'#terminal-filter':'body');
  if(outcome==='reopened'){
   menu.open=false;menu.handlers.toggle();
   menu.open=true;menu.handlers.toggle();
  }
  activation.resolve(outcome==='refused'?{Err:'refused'}:
    {Ok:{owner,frame:{...raw,session:owner.session,epoch:2},input_allowed:true}});
  await pending;
  if(outcome==='retry'){
   assert.equal(menu.open,true);
   assert.equal(form.elements.title.value,'draft');
   assert.deepEqual(focused,['retry']);
   h.focus('#retry-local-tab');
   await h.click('#retry-local-tab');
  }
  assert.equal(menu.open,!['confirmed','retry'].includes(outcome),outcome);
  assert.equal(form.hidden,outcome!=='refused',outcome);
  assert.equal(form.elements.title.value,outcome==='refused'?'draft':'',outcome);
  assert.deepEqual(focused,outcome==='retry'?['retry','terminal']:outcome==='confirmed'?['terminal']:[],outcome);
 }
});

test('editable tabs keep per-shell drafts and recover a lost snapshot ACK without reopening a PTY',async()=>{
 const a={session:'a'.repeat(32),epoch:1,generation:1},b={session:'b'.repeat(32),epoch:2,generation:2};
 const returned={...a,generation:3};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const view=owner=>({Ok:{owner,frame:{...raw,session:owner.session,epoch:owner.epoch},input_allowed:true}});
 const activations=[],writes=[],acknowledged=[];
 let loseAck=true;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return a;
   case 'poll_shell':return null;
   case 'activate_local_tab':activations.push(args);return view(args.targetEpoch===null?b:returned);
   case 'ack_shell':
    acknowledged.push(args.epoch);
    if(loseAck){loseAck=false;throw Error('ACK response lost');}
    return null;
   case 'write_shell':writes.push(args.epoch);return args.bytes.length;
   case 'text_shell':throw Error('stale IME commit was submitted');
   default:throw Error(name);
  }
 });
 const input=h.el('#input'),ime=h.el('#ime-input');
 await h.click('#open');input.value='draft A';ime.handlers.compositionstart();
 const focused=[];
 h.el('#retry-local-tab').focus=()=>focused.push('retry');
 ime.focus=()=>focused.push('terminal');
 const pending=h.click('#new-local-tab');
 h.focus('#terminal-filter');
 await pending;
 assert.equal(input.disabled,true);assert.equal(h.el('#retry-local-tab').hidden,false);
 assert.deepEqual(focused,[],'a lost receipt leaves the new search target alone');
 h.focus('#retry-local-tab');
 await h.click('#retry-local-tab');
 assert.deepEqual(focused,['terminal'],'a direct retry can focus the attached shell');
 assert.equal(input.disabled,false);assert.equal(input.value,'');
 ime.handlers.compositionend({data:'late IME'});await tick();
 input.value='send B';await h.submit();input.value='draft B';
 const first=h.el('#local-tab-list').options.find(tab=>tab.dataset.epoch==='1');
 first.handlers.click();await tick();
 assert.equal(input.disabled,false);assert.equal(input.value,'draft A');
 await h.submit();
 assert.deepEqual(activations.map(({owner,targetEpoch,preserveInput})=>[owner.epoch,targetEpoch,preserveInput]),[[1,null,true],[2,1,true]]);
 assert.deepEqual(acknowledged,[2,2,1]);assert.deepEqual(writes,[2,1]);
});

test('new local from SSH retries the same fresh request or returns to the exact parked SSH view after rejection',async()=>{
 const id='d'.repeat(32),catalog='e'.repeat(32);
 const remote={session:'a'.repeat(32),epoch:1,generation:1},resumed={...remote,generation:2};
 const local={session:'b'.repeat(32),epoch:1,generation:2};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame=owner=>({...raw,session:owner.session,epoch:owner.epoch});
 for(const [loseReceipt,rejected] of [[true,false],[true,true],[false,true]]){
  const requests=[],viewCalls=[];
  const h=harness(async(name,args)=>{
   if(name==='activate_local_tab'){
    requests.push(structuredClone(args));
    if(loseReceipt&&requests.length===1)throw Error('activation receipt lost');
    return rejected?{Err:'The configured shell could not start.'}:{Ok:{owner:local,frame:frame(local),input_allowed:true}};
   }
   if(name==='poll_shell'||name==='ack_shell')return null;
   if(name==='ssh_terminal'){
    const {action}=args;
    if(action.operation==='open')return {view_id:id,catalog_id:catalog,owner:remote};
    if(action.operation==='request')return action.command.kind==='status'?channelHealth(remote.epoch):null;
    if(action.operation==='view'){
     assert.equal(action.view_id,id);assert.deepEqual(structuredClone(action.action.owner),remote);
     viewCalls.push(action.action.operation);
     return {view_id:id,response:action.action.operation==='reactivate'?{owner:resumed,frame:frame(resumed),input_allowed:true}:null};
    }
   }
   throw Error('unexpected IPC '+name);
  });
  h.el('#ssh-terminal-host').value='remote';await h.submitSsh();
  h.el('#input').value='unsent SSH draft';
  assert.equal(h.el('#new-local-tab').hidden,false);assert.equal(h.el('#new-local-tab').disabled,false);
  await h.click('#new-local-tab');
  if(loseReceipt){
   assert.equal(h.el('#input').disabled,true);assert.equal(h.el('#retry-local-tab').hidden,false);
   assert.deepEqual(viewCalls,['suspend']);
   await h.click('#retry-local-tab');
   assert.deepEqual(requests[0],requests[1]);
  }
  assert.equal(h.el('#retry-local-tab').hidden,true);assert.equal(h.el('#input').disabled,false);
  assert.equal(requests.length,loseReceipt?2:1);
  const {owner,targetEpoch,freshLocal,preserveInput,workingDirectory,folderLaunchToken}=requests[0];
  assert.deepEqual([owner,targetEpoch,freshLocal,preserveInput,workingDirectory,folderLaunchToken],[null,null,true,false,undefined,undefined]);
  const groups=h.el('#workspace-group-tab-list').options;
  assert.equal(groups.length,rejected?1:2);
  assert.equal(h.el('#input').value,rejected?'unsent SSH draft':'');
  assert.deepEqual(viewCalls,rejected?['suspend','reactivate']:['suspend']);
  if(rejected)assert.match(h.el('#status').textContent,/configured shell could not start/);
 }
});

function layoutStorage(layout){
 const entries=new Map();
 const environment={localStorage:{getItem:key=>entries.get(key),setItem:(key,value)=>entries.set(key,value),
  removeItem:key=>entries.delete(key)}};
 saveLocalShellLayout(layout,environment);
 return environment;
}

test('preview preference preserves the older record and detects a later older-build edit',()=>{
 const geometry={rows:24,cols:80},tab={...plainLocalTab,geometry};
 const legacy={tabs:[tab,tab],active:0,split:true,panes:[0,1]};
 const storage=layoutStorage(legacy);
 const key='aether.local-shell-layout.v5';
 const original=storage.localStorage.getItem(key);
 const preview={tabs:[tab,tab,tab,tab],active:2,triple:[2,0,1]};
 assert.equal(saveThreePaneLayout({...preview,triple:[2,0,0]},storage),false);
 assert.equal(saveThreePaneLayout(preview,storage),true);
 assert.deepEqual(readThreePaneLayout(storage)?.triple,[2,0,1]);
 assert.equal(storage.localStorage.getItem(key),original);
 assert.equal(saveLocalShellLayout({...legacy,active:1},storage),true);
 assert.equal(readThreePaneLayout(storage),null);
 assert.equal(readLocalShellLayout(storage).active,1);
 assert.equal(saveThreePaneLayout(preview,storage),true);
 assert.equal(saveThreePaneLayout(null,storage),true);
 assert.equal(readThreePaneLayout(storage),null);
 assert.equal(readLocalShellLayout(storage).active,1);
});

test('explicit preview restore brings back ordered visible slots and leaves the fourth tab parked',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const geometry={rows:raw.rows.length,cols:raw.cols};
 const legacy={tabs:[{...plainLocalTab,geometry}],active:0,split:false,panes:[]};
 const tabs=Array.from({length:4},()=>({...plainLocalTab,geometry,paneId:undefined}));
 const layout={tabs,active:0,triple:[2,0,1]};
 const storage=layoutStorage(legacy);
 storage.localStorage.setItem('aether.preview-three-panes','1');
 assert.equal(saveThreePaneLayout(layout,storage),true);
 const calls=[],owners=new Map();let next=10;
 const create=()=>{const epoch=++next;const owner={session:epoch.toString(16).repeat(32),epoch,generation:1};owners.set(epoch,owner);return owner;};
 const frame=owner=>channelSnapshot({...raw,session:owner.session,epoch:owner.epoch});
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='list_local_shells')return [];
  if(name==='open_shell')return create();
  if(name==='activate_local_tab'){
   const before=owners.get(args.targetEpoch);
   const owner=before?{...before,generation:before.generation+1}:create();
   owners.set(owner.epoch,owner);
   return {Ok:{owner,frame:frame(owner),input_allowed:true}};
  }
  if(name==='subscribe_local_shell'){
   await args.stream.onmessage({owner:args.owner,kind:'update',sequence:'1',frame:frame(args.owner),
    preview:null,status:channelHealth(args.owner.epoch)});
   return null;
  }
  if(['ack_shell','ack_local_stream','set_local_observer','set_local_observers'].includes(name))return null;
  throw Error(name);
 },undefined,undefined,undefined,storage,testChannel(),storage);
 await tick();
 assert.equal(h.el('#restore-local-layout').hidden,false);
 assert.ok(!calls.some(([name])=>name==='open_shell'));
 await h.click('#restore-local-layout');
 assert.equal(h.el('#status').textContent,'Opened 4 fresh shells in the saved layout.');
 assert.deepEqual(h.el('#local-tab-list').options.map(tab=>tab.dataset.epoch),['11','12','13','14']);
 assert.equal(h.el('#terminal-panes').dataset.triple,'true');
 assert.equal(h.el('#active-pane').dataset.slot,'1');
 const observers=calls.findLast(([name])=>name==='set_local_observers')[1].observers;
 assert.deepEqual(Array.from(observers,target=>target.epoch),[13,12]);
 assert.equal(h.el('#input').disabled,false);
 assert.ok(!calls.some(([name])=>['write_shell','key_event_shell','text_shell','paste_shell'].includes(name)));
 assert.deepEqual(readThreePaneLayout(storage),layout);
 assert.deepEqual(readLocalShellLayout(storage),legacy);
});

test('restore creates fresh tabs with their saved shell and presentation, then selects the saved position',async()=>{
 const layout={tabs:[plainLocalTab,{shell:'jsh',presentation:'chat'}],active:0,split:false};
 const storage=layoutStorage(layout);
 const ids=['1'.repeat(32),'2'.repeat(32)];
 assert.equal(saveMixedWorkspaceLayout({version:1,local:layout,
  views:ids.map((id,localIndex)=>({kind:'local',id,localIndex})),order:ids,active:ids[0]},storage),true);
 const first={session:'a'.repeat(32),epoch:7,generation:1};
 const second={session:'b'.repeat(32),epoch:8,generation:2};
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const calls=[];
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='list_local_shells')return [];
  if(name==='open_shell')return first;
  if(name==='activate_local_tab'){
   const owner=args.targetEpoch===null?second:args.targetEpoch===first.epoch
     ?{...first,generation:3}:{...second,generation:4};
   return {Ok:{owner,frame:{...frame,session:owner.session,epoch:owner.epoch},input_allowed:true}};
  }
  if(name==='poll_shell'||name==='ack_shell')return null;
  throw Error(name);
 },undefined,undefined,undefined,storage);
 assert.equal(h.el('#restore-local-layout').hidden,false);
 assert.deepEqual(calls,[]);
 await h.click('#restore-local-layout');
 assert.equal(h.el('#restore-local-layout').hidden,true);
 assert.equal(h.el('#input').disabled,false);
 assert.equal(h.el('#input').value,'');
 assert.equal(h.el('#command').hidden,false);
 assert.match(h.el('#status').textContent,/two fresh shells/);
 assert.deepEqual(calls.filter(([name])=>name==='activate_local_tab').map(([,args])=>args.targetEpoch),[null,first.epoch]);
 assert.deepEqual(calls.filter(([name])=>name==='activate_local_tab').map(([,args])=>args.integrated),[true,undefined]);
 assert(!calls.some(([name])=>name==='write_shell'||name==='key_event_shell'||name==='text_shell'));
 const withGeometry={...layout,tabs:layout.tabs.map(tab=>({...tab,geometry:{rows:frame.rows.length,cols:frame.cols}})),panes:[]};
 assert.deepEqual(readLocalShellLayout(storage),withGeometry);
 assert.equal(readMixedWorkspaceLayout(storage),null);
 h.el('#local-tab-list').options.find(tab=>tab.dataset.epoch==='8').handlers.click();await tick();
 assert.equal(h.el('#command').hidden,true);
 assert.deepEqual(readLocalShellLayout(storage),{...withGeometry,active:1});
});

test('failure to restore the jsh tab leaves the plain shell usable and the preference intact',async()=>{
 const layout={tabs:[plainLocalTab,{shell:'jsh',presentation:'chat'}],active:1,split:false};
 const storage=layoutStorage(layout);
 const calls=[];
 const h=harness(async(name)=>{
  calls.push(name);
  if(name==='list_local_shells')return [];
  if(name==='open_shell')return 7;
  if(name==='activate_local_tab')return {Err:'PTY unavailable'};
  if(name==='poll_shell')return null;
  throw Error(name);
 },undefined,undefined,undefined,storage);
 await h.click('#restore-local-layout');
 assert.match(h.el('#status').textContent,/restore incomplete.*PTY unavailable/);
 assert.equal(h.el('#input').disabled,false);
 assert.equal(h.el('#close').disabled,false);
 assert.equal(h.el('#local-tab-list').options.length,1);
 assert.equal(calls.filter(name=>name==='activate_local_tab').length,1);
 assert.deepEqual(readLocalShellLayout(storage),layout);
});

test('late geometry after a partial restore cannot replace the last complete saved layout',async()=>{
 const geometry={rows:24,cols:80};
 const layout={tabs:[plainLocalTab,plainLocalTab,plainLocalTab,plainLocalTab].map(tab=>({...tab,geometry})),active:2,split:true,panes:[1,2]};
 const storage=layoutStorage(layout),owners=new Map();
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let next=0,revision=0,late=false;
 function frame(owner){
  const cols=owner.epoch===2&&late?79:80;
  return {...raw,session:owner.session,epoch:owner.epoch,revision:++revision,layout:revision,cols,
   rows:Array.from({length:24},()=>Array.from({length:cols},()=>({...raw.rows[0][0],text:' ',width:1})))};
 }
 const h=harness(async(name,args)=>{
  if(name==='list_local_shells')return [];
  if(name==='open_shell'||name==='activate_local_tab'){
   if(next===2)return {Err:'third PTY unavailable'};
   const epoch=++next,owner={session:String(epoch).repeat(32),epoch,generation:1};
   owners.set(epoch,owner);
   return name==='open_shell'?owner:{Ok:{owner,frame:frame(owner),input_allowed:true}};
  }
  if(name==='poll_shell'||name==='observe_local_shell')return frame(owners.get(args.epoch));
  if(name==='ack_shell')return null;
  throw Error('unexpected IPC '+name);
 },undefined,undefined,undefined,storage);
 await h.click('#restore-local-layout');
 assert.match(h.el('#status').textContent,/third PTY unavailable/);
 assert.equal(h.el('#local-tab-list').options.length,2);
 assert.equal(h.el('#input').disabled,false);
 assert.deepEqual(readLocalShellLayout(storage),layout);
 late=true;await [...h.timers.values()][0]();
 assert.match(h.el('#cursor-status').textContent,/^79 × 24/);
 assert.deepEqual(readLocalShellLayout(storage),layout);
 const save=h.el('#save-recovered-layout');
 assert.equal(save.hidden,false);assert.equal(save.disabled,false);
 const write=storage.localStorage.setItem;
 storage.localStorage.setItem=()=>{throw Error('storage full');};
 await h.click('#save-recovered-layout');
 assert.deepEqual(readLocalShellLayout(storage),layout);
 assert.equal(save.hidden,false);
 assert.match(h.el('#status').textContent,/Could not save current tabs/);
 storage.localStorage.setItem=write;
 await h.click('#save-recovered-layout');
 assert.equal(save.hidden,true);
 assert.deepEqual(readLocalShellLayout(storage),{tabs:[
  {...plainLocalTab,geometry},{...plainLocalTab,geometry:{rows:24,cols:79}}],active:1,split:false,panes:[]});
});

test('explicitly saving a recovered three-pane layout replaces only the preview record',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const geometry={rows:raw.rows.length,cols:raw.cols},tab={...plainLocalTab,geometry,paneId:undefined};
 const layout={tabs:[tab,tab,tab,tab],active:0,triple:[2,0,1]};
 const legacy={tabs:[tab],active:0,split:false,panes:[]};
 const storage=layoutStorage(legacy);
 const preview='aether.local-shell-layout.preview-v1',modern='aether.local-shell-layout.v5';
 storage.localStorage.setItem('aether.preview-three-panes','1');
 assert.equal(saveThreePaneLayout(layout,storage),true);
 const previous=storage.localStorage.getItem(preview),fallback=storage.localStorage.getItem(modern);
 const observed=deferred(),configured=deferred(),calls=[];
 let next=0;
 const frame=owner=>channelSnapshot({...raw,session:owner.session,epoch:owner.epoch});
 const create=()=>{const epoch=++next;return {session:String(epoch).repeat(32),epoch,generation:1};};
 const h=harness(async(name,args)=>{
  calls.push(name);
  if(name==='list_local_shells')return [];
  if(name==='open_shell')return create();
  if(name==='activate_local_tab'){
   if(next===3)return {Err:'fourth PTY unavailable'};
   const owner=create();
   return {Ok:{owner,frame:frame(owner),input_allowed:true}};
  }
  if(name==='subscribe_local_shell'){
   await args.stream.onmessage({owner:args.owner,kind:'update',sequence:'1',frame:frame(args.owner),
    preview:null,status:channelHealth(args.owner.epoch)});
   return null;
  }
  if(name==='recover_shell'){
   const owner={session:String(args.epoch).repeat(32),epoch:args.epoch,generation:2};
   return {owner,frame:frame(owner),input_allowed:true};
  }
  if(name==='set_local_observers'){configured.resolve();return observed.promise;}
  if(['ack_shell','ack_local_stream','set_local_observer'].includes(name))return null;
  throw Error(name);
 },undefined,undefined,undefined,storage,testChannel(),storage);
 await tick();
 await h.click('#restore-local-layout');
 assert.match(h.el('#status').textContent,/fourth PTY unavailable/);
 assert.equal(calls.filter(name=>name==='activate_local_tab').length,3,'refused open is not retried');
 assert.equal(h.el('#local-tab-list').options.length,3);
 assert.equal(storage.localStorage.getItem(preview),previous);
 const enabling=h.click('#split-three-local');
 await configured.promise;
 assert.equal(h.el('#save-recovered-layout').disabled,true);
 await h.click('#save-recovered-layout');
 assert.equal(storage.localStorage.getItem(preview),previous,'no save before observers confirm');
 observed.resolve();await enabling;
 assert.equal(h.el('#terminal-panes').dataset.triple,'true');
 assert.equal(storage.localStorage.getItem(preview),previous,'preview never replaces a good record automatically');
 const save=h.el('#save-recovered-layout');
 assert.equal(save.hidden,false);assert.equal(save.disabled,false);
 const write=storage.localStorage.setItem;
 storage.localStorage.setItem=(key,value)=>{if(key===preview)throw Error('storage full');write(key,value);};
 await h.click('#save-recovered-layout');
 assert.match(h.el('#status').textContent,/Could not save current tabs/);
 assert.equal(storage.localStorage.getItem(preview),previous);
 assert.equal(save.hidden,false);
 storage.localStorage.setItem=write;
 await h.click('#save-recovered-layout');
 assert.equal(save.hidden,true);
 assert.deepEqual(readThreePaneLayout(storage),{tabs:[tab,tab,tab],active:2,triple:[0,1,2]});
 assert.equal(storage.localStorage.getItem(modern),fallback);
 assert.ok(!calls.some(name=>['write_shell','key_event_shell','text_shell','paste_shell'].includes(name)));
});

test('a lost first restore reply discovers the retained shell without launching again',async()=>{
 const storage=layoutStorage({tabs:[plainLocalTab],active:0,split:false});
 let openCalls=0;
 const h=harness(async(name)=>{
  if(name==='list_local_shells')return openCalls?[4]:[];
  if(name==='open_shell'){openCalls++;throw Error('missing open reply');}
  throw Error(name);
 },undefined,undefined,undefined,storage);
 await h.click('#restore-local-layout');
 assert.match(h.el('#status').textContent,/restore incomplete.*missing open reply/);
 assert.equal(h.el('#local-tabs').hidden,false);
 assert.equal(h.el('#restore-local-layout').hidden,true);
 assert.equal(h.el('#local-tab-list').options[0].dataset.epoch,'4');
 assert.equal(openCalls,1);
});

test('reattaching one retained shell preserves the launch and presentation of an unobserved peer',async()=>{
 const layout={tabs:[{shell:'jsh',presentation:'chat'},plainLocalTab],active:0,split:true};
 const storage=layoutStorage(layout);
 const owner={session:'b'.repeat(32),epoch:2,generation:3};
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const h=harness(async(name,args)=>{
  switch(name){
   case 'list_local_shells':return [1,2];
   case 'attach_selected_local_shell':
    assert.equal(args.epoch,2);
    return {owner,frame:{...frame,session:owner.session,epoch:owner.epoch}};
   case 'ack_shell':case 'poll_shell':return null;
   default:throw Error(name);
  }
 },({epoch})=>({...channelHealth(epoch),command_blocks_enabled:false}),undefined,undefined,storage);
 await h.click('#manage-local');
 h.el('#local-shell-selection').value='2';
 h.el('#local-shell-selection').handlers.change();
 await h.click('#attach-selected-local');
 assert.equal(h.el('#restore-local-layout').hidden,true);
 assert.equal(h.el('#input').disabled,true);
 assert.deepEqual(readLocalShellLayout(storage),layout);
});

test('unconfirmed retirement aborts the switch and recovers only the old local shell',async()=>{
 const current={session:'a'.repeat(32),epoch:1,generation:1};
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const pending=deferred(),calls=[];
 const h=harness(async(name,args)=>{
  calls.push(name);
  switch(name){
   case 'open_shell':return current;
   case 'list_local_shells':return [current.epoch,2];
   case 'detach_shell':return pending.promise;
   case 'attach_shell':
    assert.equal(args.target.session,current.session);assert.equal(args.target.epoch,current.epoch);
    return {owner:{...current,generation:3},frame:{...frame,session:current.session}};
   case 'poll_shell':case 'ack_shell':return null;
   default:throw Error(name);
  }
 });
 await h.click('#open');h.el('#input').value='stay with the first shell';
 await h.click('#manage-local');
 h.el('#local-shell-selection').value='2';h.el('#local-shell-selection').handlers.change();
 const switchView=h.click('#attach-selected-local');await tick();
 assert.equal(h.el('#manage-local').disabled,true);
 assert.equal(h.el('#input').disabled,true);
 assert(!calls.includes('attach_selected_local_shell'));
 pending.reject(Error('missing detach reply'));await switchView;
 assert.match(h.el('#status').textContent,/Detach unconfirmed/);
 assert(!calls.includes('attach_selected_local_shell'));
 await h.click('#attach');
 assert.equal(h.el('#input').value,'stay with the first shell');
 assert.equal(h.el('#input').disabled,true);
});

test('lost second-open response does not retry or present another shell as writable',async()=>{
 const first={session:'a'.repeat(32),epoch:3,generation:1};
 const second={session:'b'.repeat(32),epoch:4,generation:1};
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let uncertain=0,closed=false;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return first;
   case 'detach_shell':case 'poll_shell':case 'ack_shell':return null;
   case 'list_local_shells':return (uncertain?[first,second]:[first]).map(owner=>owner.epoch);
   case 'open_second_local_shell':uncertain++;throw Error('reply lost');
   case 'attach_selected_local_shell':
    assert.equal(args.epoch,second.epoch);
    return {owner:{...second,generation:2},frame:{...frame,session:second.session,epoch:second.epoch}};
   case 'close_shell':assert.equal(args.epoch,second.epoch);closed=true;return {cleanup_pending:true};
   default:throw Error(name);
  }
 });
 await h.click('#open');h.el('#input').value='do not send to the other shell';
 await h.click('#detach');await h.click('#manage-local');await h.click('#open-second-local');
 assert.match(h.el('#status').textContent,/open unconfirmed/);
 assert.equal(h.el('#input').disabled,true);
 await h.click('#open-second-local');assert.equal(uncertain,1);
 await h.click('#manage-local');
 h.el('#local-shell-selection').value=String(second.epoch);h.el('#local-shell-selection').handlers.change();
 await h.click('#attach-selected-local');
 assert.equal(h.el('#input').value,'');assert.equal(h.el('#input').disabled,true);
 await h.click('#close');assert(closed);
});

test('late local roster reply cannot expose second-open controls after another view opens',async()=>{
 const list=deferred(),calls=[];
 const h=harness(async(name)=>{
  calls.push(name);
  if(name==='list_local_shells')return list.promise;
  if(name==='open_shell')return 2;
  if(name==='poll_shell')return null;
  throw Error(name);
 });
 const pending=h.click('#manage-local');
 await h.click('#open');
 list.resolve([1]);await pending;
 assert.equal(h.el('#local-shell-options').hidden,true);
 await h.click('#open-second-local');
 assert(!calls.includes('open_second_local_shell'));
});

test('confirmed local close clears only B draft; targetless reattach restores A draft',async()=>{
 const a={session:'a'.repeat(32),epoch:7,generation:1};
 const b={session:'b'.repeat(32),epoch:8,generation:1};
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let bCloseCalls=0;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return a;
   case 'list_local_shells':return [a.epoch];
   case 'open_second_local_shell':assert.equal(args.epoch,a.epoch);return b;
   case 'poll_shell':case 'ack_shell':case 'detach_shell':return null;
   case 'close_shell':
     assert.equal(args.epoch,b.epoch);
     if(++bCloseCalls===1)throw Error('close not confirmed');
     return {cleanup_pending:true};
   case 'attach_shell':
     assert.equal(args,undefined);
     return {owner:{...a,generation:3},frame:{...frame,session:a.session,epoch:a.epoch}};
   default:throw Error(name);
  }
 });
 await h.click('#open');h.el('#input').value='draft only for A';
 await h.click('#detach');await h.click('#manage-local');await h.click('#open-second-local');
 h.el('#input').value='private draft only for B';
 await h.click('#close');assert.equal(h.el('#input').value,'private draft only for B');
 assert.match(h.el('#status').textContent,/Close error/);
 await h.click('#close');assert.equal(h.el('#input').value,'');
 await h.click('#attach');
 assert.equal(h.el('#input').value,'draft only for A');
 assert.equal(h.el('#input').disabled,true);
 assert.equal(bCloseCalls,2);
});

test('confirmed close clears closed Canvas, cursor and health; a failed close leaves presentation intact',async()=>{
 const fixture=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let displayed=null,width=300,clears=0,closeCalls=0;
 const h=harness(async(name)=>{
  if(name==='open_shell')return 1;
  if(name==='poll_shell')return {...fixture,epoch:1};
  if(name==='ack_shell')return null;
  if(name==='close_shell'){
   if(++closeCalls===1)throw Error('unconfirmed');
   return {cleanup_pending:true};
  }
  throw Error(name);
 },undefined,undefined,(_canvas,frame)=>{displayed=frame;});
 Object.defineProperty(h.el('canvas'),'width',{
  get:()=>width,set:value=>{width=value;clears++;displayed=null;}
 });
 await h.click('#open');
 assert(displayed);
 const paint=displayed;
 const cursor=h.el('#cursor-status').textContent,health=h.el('#health').textContent;
 assert(cursor&&health);
 await h.click('#close');
 assert.equal(clears,0);
 assert.equal(displayed,paint);
 assert.equal(h.el('#cursor-status').textContent,cursor);
 assert.equal(h.el('#health').textContent,health);
 await h.click('#close');
 assert.equal(clears,1);
 assert.equal(displayed,null);
 assert.equal(h.el('#cursor-status').textContent,'');
 assert.equal(h.el('#health').textContent,'');
 assert.equal(h.el('#history-output').value,'');
 assert.match(h.el('#status').textContent,/Terminal closed/);
});

test('a late closed SSH snapshot cannot paint into a retained local shell that shares its epoch',async()=>{
 const fixture=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const a={session:'a'.repeat(32),epoch:1,generation:1};
 const b={session:'b'.repeat(32),epoch:2,generation:1};
 const ssh={session:'c'.repeat(32),epoch:1,generation:1};
 const localFrame={...fixture,session:a.session,epoch:a.epoch,revision:10};
 const remoteFrame={...fixture,session:ssh.session,epoch:ssh.epoch,revision:11};
 const late=deferred(),painted=[],localAcks=[];
 let sshPolls=0,localPolls=0,readOnlyAttached=false;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return a;
   case 'detach_shell':assert.equal(args.epoch,a.epoch);return null;
   case 'list_local_shells':return [a.epoch];
   case 'open_second_local_shell':assert.equal(args.epoch,a.epoch);return b;
   case 'close_shell':assert.equal(args.epoch,b.epoch);return {cleanup_pending:true};
   case 'attach_shell':
    readOnlyAttached=true;return {owner:{...a,generation:3},frame:localFrame};
   case 'poll_shell':if(readOnlyAttached)localPolls++;return null;
   case 'ack_shell':localAcks.push(args.revision);return null;
   case 'ssh_terminal': {
    const {action}=args;
    if(action.operation==='open')return ssh;
    if(action.command.kind==='poll')return ++sshPolls===1?null:late.promise;
    if(action.command.kind==='status')return {epoch:1,drained:false,exited:false,write_error:null,dropped_reply_bytes:'0',unsupported:'0'};
    if(action.command.kind==='close')return {cleanup_pending:true};
    throw Error(action.command.kind);
   }
   default:throw Error(name);
  }
 },undefined,undefined,(_canvas,frame)=>painted.push(frame.session));
 await h.click('#open');await h.click('#detach');await h.click('#manage-local');
 await h.click('#open-second-local');await h.click('#close');
 h.el('#ssh-terminal-host').value='fixture';
 await h.submitSsh();
 const inFlight=[...h.timers.values()][0]();
 await tick();assert.equal(sshPolls,2);
 await h.click('#close');await h.click('#attach');
 const freshPolls=localPolls;
 late.resolve({kind:'snapshot',frame:remoteFrame});await inFlight;
 assert.deepEqual(painted,[a.session]);
 assert.deepEqual(localAcks,[localFrame.revision]);
 assert.equal(freshPolls,1);
 assert.equal(h.el('#input').disabled,true);
 assert.match(h.el('#status').textContent,/view-only/);
});

test('public restore opens three fresh tabs, confirms each size, preserves split pair and active tab',async()=>{
 const sizes=[{rows:17,cols:71},{rows:12,cols:83},{rows:19,cols:95}];
 const layout={tabs:sizes.map(geometry=>({...plainLocalTab,geometry})),active:1,split:true,panes:[0,1]};
 const storage=layoutStorage(layout),calls=[],owners=new Map(),physical=new Map();let next=100,revision=1;
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 function frame(owner){
  const size=physical.get(owner.epoch);
  return {...raw,session:owner.session,epoch:owner.epoch,revision:++revision,layout:revision,cols:size.cols,
   rows:Array.from({length:size.rows},()=>Array.from({length:size.cols},()=>({...raw.rows[0][0],text:' ',width:1})))};
 }
 const h=harness(async(name,args)=>{
  calls.push([name,structuredClone(args)]);
  if(name==='list_local_shells')return [];
  if(name==='open_shell'){
   const owner={session:'a'.repeat(32),epoch:++next,generation:1};owners.set(owner.epoch,owner);physical.set(owner.epoch,{rows:24,cols:80});return owner;
  }
  if(name==='activate_local_tab'){
   let owner;
   if(args.targetEpoch===null){owner={session:String.fromCharCode(97+owners.size).repeat(32),epoch:++next,generation:1};physical.set(owner.epoch,{rows:24,cols:80});}
   else owner={...owners.get(args.targetEpoch),generation:owners.get(args.targetEpoch).generation+1};
   owners.set(owner.epoch,owner);return {Ok:{owner,frame:frame(owner),input_allowed:true}};
  }
  if(name==='resize_shell'){physical.set(args.epoch,{rows:args.rows,cols:args.cols});return null;}
  if(name==='poll_shell')return frame(owners.get(args.epoch));
  if(name==='observe_local_shell')return frame(owners.get(args.epoch));
  if(name==='ack_shell')return null;
  throw Error('unexpected IPC '+name);
 },undefined,undefined,undefined,storage);
 assert.deepEqual(readLocalShellLayout(storage),layout);
 assert.equal(h.el('#restore-local-layout').hidden,false);
 await h.click('#restore-local-layout');
 assert.equal(h.el('#status').textContent,'Opened 3 fresh shells in the saved layout.');
 assert.equal(h.el('#local-tab-list').options.length,3);
 assert.equal(h.el('#cols').value,'83');assert.equal(h.el('#rows').value,'12');
 assert.equal(h.el('#terminal-panes').dataset.split,'right');
 assert.deepEqual(calls.filter(([name])=>name==='resize_shell').map(([,args])=>({rows:args.rows,cols:args.cols})),sizes);
 assert.deepEqual(calls.filter(([name])=>name==='activate_local_tab').map(([,args])=>args.targetEpoch),[null,null,102]);
 assert(!calls.some(([name])=>['write_shell','key_event_shell','text_shell','paste_shell'].includes(name)));
 await [...h.timers.values()][0]();
 assert.equal(h.el('#peer-canvas').dataset.geometry,'71x17');
 assert.deepEqual(readLocalShellLayout(storage),layout);
 const tabList=h.el('#local-tab-list'),tabButtons=tabList.options;
 const [,before,targetButton]=tabButtons;
 assert.equal(before.attributes.get('aria-current'),'true');
 assert.equal(targetButton.attributes.has('aria-current'),false);
 targetButton.handlers.click();await tick();
 assert.equal(tabList.options,tabButtons,'tab activation must not replace the native buttons when the roster is unchanged');
 assert.equal(before.attributes.has('aria-current'),false);
 assert.equal(targetButton.attributes.get('aria-current'),'true');
 assert.equal(targetButton.disabled,false);
 await [...h.timers.values()][0]();
 assert.equal(h.el('#peer-pane').hidden,true);
 assert.equal(h.el('#cols').value,'95');assert.equal(h.el('#rows').value,'19');
 const saved=readLocalShellLayout(storage);assert.equal(saved.active,2);assert.deepEqual(saved.panes,[]);
 assert.deepEqual(saved.tabs.map(tab=>tab.geometry),sizes);
 await h.el('#workspace-group-tab-list').options.find(tab=>tab.dataset.paneKey==='102').handlers.click();
 await [...h.timers.values()][0]();
 assert.equal(h.el('#peer-canvas').dataset.geometry,'71x17');
 assert.equal(h.el('#terminal-panes').dataset.split,'right');
});

test('workspace tab switches preserve two independent split ratios, selected panes and stored groups',async()=>{
 const storage=layoutStorage(null),owners=new Map();
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let next=0,revision=raw.revision,generation=0,prepared=null,commits=0,cancels=0;
 const attached=epoch=>({session:epoch.toString(16).padStart(32,'0'),epoch,generation:++generation});
 const frame=owner=>({...raw,session:owner.session,epoch:owner.epoch,revision:++revision});
 const h=harness(async(name,args)=>{
  if(name==='open_shell'){const owner=attached(++next);owners.set(next,owner);return owner;}
  if(name==='activate_local_tab'){
   const owner=attached(args.targetEpoch??++next);owners.set(owner.epoch,owner);
   return {Ok:{owner,frame:frame(owner),input_allowed:true}};
  }
  if(name==='poll_shell'||name==='observe_local_shell')return frame(owners.get(args.epoch));
  if(name==='ack_shell')return null;
  if(name==='prepare_workspace_group_close'){
   prepared=args.targets;
   assert.deepEqual(Array.from(prepared,target=>target.owner.epoch),[1,2]);
   return {token:'aabbccdd-1122-4433-8222-aabbccddeeff',targets:prepared,
    work:prepared.map(target=>({owner:target.owner,reason:'foreground_job',requires_confirmation:true,description:'A foreground process is still running.'})),requires_confirmation:true};
  }
  if(name==='cancel_workspace_group_close'){cancels++;return null;}
  if(name==='commit_workspace_group_close'){
   commits++;assert.equal(args.confirmed,true);
   return {closed:prepared,failures:[],cleanup_pending:[],warnings:[]};
  }
  throw Error(name);
 },undefined,undefined,undefined,storage);
 const groupButtons=()=>h.el('#workspace-group-tab-list').options;
 const current=()=>groupButtons().find(button=>button.attributes.get('aria-current')==='true');
 const setRatio=value=>{const slider=h.el('#split-balance');slider.value=value;slider.handlers.input();slider.handlers.change();};
 await h.click('#open');await h.click('#new-local-tab');await h.click('#split-local');
 const a=current();assert.equal(a.dataset.paneKey,'2');setRatio('63');
 await h.click('#new-local-tab');await h.click('#new-local-tab');await h.click('#split-local');
 const b=current();assert.equal(b.dataset.paneKey,'4');setRatio('37');
 assert.deepEqual(Array.from(groupButtons(),button=>button.dataset.groupId),[a.dataset.groupId,b.dataset.groupId]);
 await groupButtons().find(button=>button.dataset.groupId===a.dataset.groupId).handlers.click();
 assert.equal(current().dataset.paneKey,'2');assert.equal(h.el('#split-balance').value,'63');
 await groupButtons().find(button=>button.dataset.groupId===b.dataset.groupId).handlers.click();
 assert.equal(current().dataset.paneKey,'4');assert.equal(h.el('#split-balance').value,'37');
 const checkpoint=readWorkspaceTabGroups(storage);
 assert.equal(checkpoint.activeGroup,b.dataset.groupId);
 assert.deepEqual(checkpoint.groups.map(group=>[group.id,group.tree.share,group.active]),[
  [a.dataset.groupId,630,checkpoint.views[1].id],[b.dataset.groupId,370,checkpoint.views[3].id],
 ]);
 const originals=storage.localStorage.setItem;
 storage.localStorage.setItem=(key,value)=>{
  if(key==='aether.workspace-tab-groups.v2')throw Error('storage full');
  originals(key,value);
 };
 setRatio('42');
 assert.deepEqual(readWorkspaceTabGroups(storage),checkpoint,'a failed v2 write leaves the last complete checkpoint readable');
 storage.localStorage.setItem=originals;
 setRatio('43');
 assert.equal(readWorkspaceTabGroups(storage).groups.find(group=>group.id===b.dataset.groupId).tree.share,430);
 assert.equal(next,4,'switches reattach existing shells');
 const rename=h.el('#workspace-group-rename');rename.elements={title:{value:'',focus(){}}};
 h.click('#workspace-group-rename-open');rename.elements.title.value='Review logs';rename.handlers.submit({preventDefault(){}});
 h.click('#workspace-group-pin');h.click('#workspace-group-mark');
 const named=()=>groupButtons().find(button=>button.dataset.groupId===b.dataset.groupId);
 assert.match(named().textContent,/Review logs/);assert.equal(named().dataset.pinned,'true');
 assert.equal(named().dataset.marked,'true');assert.equal(groupButtons()[0],named());
 assert.equal(h.el('#workspace-group-close').disabled,true);
 await h.click('#close');assert.match(h.el('#status').textContent,/Unpin/);
 await groupButtons().find(button=>button.dataset.groupId===a.dataset.groupId).handlers.click();
 h.click('#workspace-group-mark');await named().handlers.click();
 h.el('#input').value='retained group draft';
 let closing=h.click('#workspace-group-close-marked');await tick();
 assert.equal(h.el('#terminal-close-review').open,true);
 h.click('#terminal-close-cancel');await closing;
 assert.equal(cancels,1);assert.equal(commits,0);assert.equal(groupButtons().length,2);
 closing=h.click('#workspace-group-close-marked');await tick();
 h.click('#terminal-close-confirm');await closing;
 assert.equal(commits,1);assert.equal(groupButtons().length,1);
 assert.equal(current().dataset.groupId,b.dataset.groupId);assert.equal(h.el('#input').value,'retained group draft');
 assert.equal(h.el('#input').disabled,false);
 const kept=readWorkspaceTabGroups(storage).groups[0];
 assert.deepEqual(kept.metadata,{title:'Review logs',pinned:true,marked:true});
});


test('ordinary SSH link loss retains recovery and rejects an unowned late commit',async()=>{
 const old={session:'a'.repeat(32),epoch:1,generation:1},next={...old,generation:2};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),session:old.session,epoch:1};
 let lost=false;const sent=[];
 const h=harness(async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return old;
  const c=action.command;
  if(c.kind==='poll'){if(lost)throw Error('owned SSH link lost');return null;}
  if(c.kind==='status')return {epoch:1,exited:false,drained:false,write_error:null,unsupported:'0',dropped_reply_bytes:'0'};
  if(c.kind==='recover'){lost=false;return {owner:next,frame,input_allowed:true};}
  if(c.kind==='text'){sent.push([c.owner,c.text]);return null;}
  if(c.kind==='ack')return null;
  throw Error(c.kind);
 });
 h.el('#ssh-terminal-host').value='fixture@127.0.0.1';await h.submitSsh();
 const ime=h.el('#ime-input');
 lost=true;await [...h.timers.values()][0]();
 assert.equal(h.el('#input').disabled,true);assert.equal(h.el('#terminal-preedit').hidden,true);
 await h.click('#recover');assert.equal(h.el('#input').disabled,false);
 ime.handlers.compositionend({data:'你好'});ime.handlers.input({data:'你好',inputType:'insertText'});await tick();assert.deepEqual(sent,[]);
 ime.handlers.compositionstart();ime.handlers.compositionupdate({data:'世界'});ime.handlers.compositionend({data:'世界'});ime.handlers.input({data:'世界',inputType:'insertText'});await tick();
 assert.equal(sent.length,1);assert.equal(sent[0][0].generation,2);assert.equal(sent[0][1],'世界');
});

for(const packed of [false,true]){
test(`composing SSH link loss uses one native reload ticket for ${packed?'packed':'compatibility'} recovery`,async()=>{
 const old={session:'a'.repeat(32),epoch:1,generation:1},next={...old,generation:3};
 const frame={...JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8')),session:old.session,epoch:1};
 const revision='9007199254740993';
 const snapshot=packed?sshPackedSnapshot(next,revision):{owner:next,frame};
 const items=new Map(),sessionStorage={getItem:k=>items.get(k),setItem:(k,v)=>items.set(k,v),removeItem:k=>items.delete(k)};
 let lost=false,reloads=0,view,prepared=0,claimed=0;const sent=[];
 const reply=async(name,{action})=>{
  assert.equal(name,'ssh_terminal');
  if(action.operation==='open')return old;
  if(action.operation==='prepare_reload'){prepared++;assert.deepEqual(action.owner,old);view=action.view;return {ticket:'f'.repeat(32)};}
  if(action.operation==='claim_reload'){claimed++;assert.equal(items.size,0);return {...snapshot,input_allowed:true,view};}
  const c=action.command;
  if(c.kind==='poll'){if(lost)throw Error('owned SSH link lost');return null;}
  if(c.kind==='status')return {epoch:1,exited:false,drained:false,write_error:null,unsupported:'0',dropped_reply_bytes:'0'};
  if(c.kind==='text'){sent.push([c.owner,c.text]);return null;}
  if(c.kind==='ack'&&!packed){
   assert.equal(c.revision,frame.revision);
   return null;
  }
  if(c.kind==='poll_packed'&&packed){
   assert.equal(c.ack_revision,revision);
   assert.equal(c.snapshot,false);
   return {update:null,status:{...channelHealth(1),poll_with_status:true,packed_frame_version:SSH_DENSE_FRAME_VERSION}};
  }
  throw Error('unexpected '+c.kind);
 };
 const h=harness(reply,undefined,TextEncoder,()=>{},{},undefined,{sessionStorage,location:{reload(){reloads++;}}});
 h.el('#ssh-terminal-host').value='private';await h.submitSsh();h.el('#input').value='kept draft';
 const oldField=h.el('#ime-input');oldField.handlers.compositionstart();oldField.handlers.compositionupdate({data:'你好'});
 lost=true;await [...h.timers.values()][0]();await h.click('#recover');
 assert.equal(prepared,1);assert.equal(reloads,1);assert.equal(h.el('#input').disabled,true);
 oldField.handlers.compositionend({data:'你好'});oldField.handlers.input({data:'你好',inputType:'insertText'});await tick();assert.deepEqual(sent,[]);
 lost=false;
 const restored=harness(reply,undefined,TextEncoder,()=>{},{},undefined,{sessionStorage});
 let focuses=0;
 restored.el('#ime-input').focus=()=>focuses++;
 restored.focus(packed?'#workspace-new':'body');
 await tick();await tick();
 assert.equal(focuses,packed?0:1,'SSH reload must respect an already focused workspace control');
 restored.focus('#ime-input');
 assert.equal(claimed,1);assert.equal(restored.el('#input').value,'kept draft');assert.equal(restored.el('#input').disabled,false);
 const field=restored.el('#ime-input');field.handlers.compositionstart();field.handlers.compositionend({data:'世界'});await tick();
 assert.equal(sent.length,1);assert.equal(sent[0][0].generation,3);assert.equal(sent[0][1],'世界');
});
}

test('expired SSH claim recovers only retained local metadata, keeps input closed, and never launches',async()=>{
 const local={session:'b'.repeat(32),epoch:4,generation:2};
 const view={version:1,tabs:[{owner:local,shell:'plain',paneId:null,geometry:{cols:81,rows:21},draft:'LOCAL UNSENT'}],splitEnabled:false,splitEpochs:[],detachedLocal:local,remoteDraft:'REMOTE MUST NOT ENTER LOCAL'};
 const items=new Map([['aether.ssh-writer-reload','f'.repeat(32)]]),sessionStorage={getItem:k=>items.get(k),removeItem:k=>items.delete(k)};
 const calls=[];
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='ssh_terminal'&&args.action.operation==='claim_reload')throw Error('expired');
  if(name==='list_local_shells')return [4];
  throw Error('unexpected launch or input '+name);
 },undefined,TextEncoder,()=>{},{},undefined,{sessionStorage,recoverReloadLayout:()=>({view})});
 await tick();await tick();
 assert.equal(h.el('#restore-local-layout').hidden,true);assert.equal(h.el('#input').disabled,true);assert.equal(h.el('#input').value,'');
 assert.deepEqual(h.el('#local-tab-list').options.map(tab=>tab.dataset.epoch),['4']);
 assert.match(h.el('#status').textContent,/view-only/);assert.equal(items.size,0);
 assert.equal(calls.filter(([name])=>name==='open_shell'||name==='open_second_local_shell'||name==='activate_local_tab').length,0);
});

for(const mode of ['writable','read-only','unconfirmed']){
test(`SSH ${mode} reload rehydrates independent groups and only explicitly activates a parked actor`,async()=>{
 const grant=mode!=='read-only',acknowledged=mode!=='unconfirmed',writable=grant&&acknowledged;
 const id=n=>n.toString(16).padStart(32,'0');
 const active={session:'a'.repeat(32),epoch:1,generation:1},claimed={...active,generation:3};
 const parked={session:'b'.repeat(32),epoch:1,generation:2},resumed={...parked,generation:3};
 const local={session:'c'.repeat(32),epoch:1,generation:2},localNext={...local,generation:3};
 const missing={session:'d'.repeat(32),epoch:1,generation:1};
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const snapshot=owner=>({owner,frame:{...frame,session:owner.session,epoch:owner.epoch},input_allowed:true});
 const view={version:2,tabs:[{owner:local,shell:'plain',paneId:null,geometry:null,cwd:'/tmp',presentation:'terminal',draft:'local draft'}],
  views:[{id:id(1),kind:'local',localIndex:0},{id:id(2),kind:'ssh',viewId:id(12)},
   {id:id(3),kind:'ssh',viewId:id(13)},{id:id(4),kind:'ssh',viewId:id(14)}],
  remotes:[{viewId:id(12),owner:active,draft:''},{viewId:id(13),owner:parked,draft:'parked draft'},
   {viewId:id(14),owner:missing,draft:'missing draft'}],
  groups:[{id:id(21),active:id(2),mode:'nested',tree:{arrangement:'columns',share:630,first:{viewId:id(1)},second:{viewId:id(2)}}},
   {id:id(22),active:id(3),mode:'nested',tree:{arrangement:'rows',share:470,first:{viewId:id(3)},second:{viewId:id(4)}}}],
  activeGroup:id(21),detachedLocal:local,remoteDraft:'active draft'};
 const rows=[{view_id:id(12),owner:claimed,destination:'current',read_only:false,input_allowed:false,detached:false},
  {view_id:id(13),owner:parked,destination:'parked',read_only:true,input_allowed:false,detached:false}];
 const items=new Map([['aether.ssh-writer-reload','f'.repeat(32)]]);
 const sessionStorage={getItem:key=>items.get(key),removeItem:key=>items.delete(key)};
 const calls=[];
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='retained_local_reload_owners')return [localNext];
  if(name==='observe_local_pane')return null;
  if(name!=='ssh_terminal')throw Error('unexpected retained session operation '+name);
  const {action}=args;
  if(action.operation==='claim_reload')return {...snapshot(claimed),input_allowed:grant,view,view_id:id(12),retained_views:rows};
  if(action.operation==='view'){
   if(action.action.operation==='suspend')return {view_id:id(12),response:{suspended:true}};
   if(action.action.operation==='reactivate'){
    assert.equal(action.view_id,id(13));assert.deepEqual(action.action.owner,parked);
    return {view_id:id(13),response:snapshot(resumed)};
   }
  }
  if(action.operation==='request'&&['ack','poll','status'].includes(action.command.kind)){
   if(!acknowledged&&action.command.kind==='ack'&&action.command.owner.session===claimed.session)throw Error('snapshot ACK failed');
   return action.command.kind==='status'?channelHealth(1):null;
  }
  throw Error('unexpected SSH operation '+action.operation);
 },undefined,TextEncoder,()=>{},{},undefined,{sessionStorage});
 await tick();await tick();
 assert.equal(items.size,0);assert.equal(h.el('#input').disabled,!writable);
 assert.equal(h.el('#input').value,writable?'active draft':'');
 assert.equal(h.el('#terminal-panes').dataset.nested,'true');
 assert.equal(h.el('#active-pane').style['--pane-x'],'63%');
 assert.match(h.el('#status').textContent,acknowledged?/1 retained pane was unavailable/:/snapshot ACK failed/);
 const groups=h.el('#workspace-group-tab-list').options;
 assert.deepEqual(Array.from(groups,tab=>tab.dataset.groupId),[id(21),id(22)]);
 assert.equal(groups[0].attributes.get('aria-current'),'true');
 assert.equal(h.el('#ssh-view-tab-list').children.length,2);
 assert.equal(h.el('#ssh-view-tab-list').children[0].textContent,'current');
 assert.equal(calls.some(([name,args])=>name==='ssh_terminal'&&args.action.operation==='view'),false);
 await groups[1].handlers.click();
 assert.equal(h.el('#input').disabled,false);assert.equal(h.el('#input').value,writable?'parked draft':'');
 assert.equal(h.el('#terminal-panes').dataset.nested,'');
 assert.equal(h.el('#workspace-group-tab-list').options[1].attributes.get('aria-current'),'true');
 assert.equal(calls.filter(([name,args])=>name==='ssh_terminal'&&args.action.action?.operation==='reactivate').length,1);
});
}

test('malformed or missing SSH ticket can consume orphaned reader metadata without claiming a writer',async()=>{
 for(const ticket of ['malformed',null]){
  const items=new Map(ticket===null?[]:[['aether.ssh-writer-reload',ticket]]),sessionStorage={getItem:k=>items.get(k),removeItem:k=>items.delete(k)};
  let claims=0;const view={version:1,tabs:[],splitEnabled:false,splitEpochs:[],detachedLocal:null,remoteDraft:''};
  const h=harness(async(name,args)=>{if(name==='list_local_shells')return [];if(name==='ssh_terminal'){claims++;throw Error('writer claim forbidden');}throw Error(name);},undefined,TextEncoder,()=>{},{},undefined,{sessionStorage,recoverReloadLayout:()=>({view})});
  await tick();await tick();assert.equal(claims,0);assert.equal(h.el('#input').disabled,true);assert.match(h.el('#status').textContent,/not completed/);
 }
});

test('orphaned grouped reload keeps a parked SSH pane available without selecting a writer or revealing its draft',async()=>{
 const id=n=>n.toString(16).padStart(32,'0');
 const old={session:'a'.repeat(32),epoch:1,generation:1};
 const reader={...old,generation:2};
 const parked={session:'b'.repeat(32),epoch:1,generation:2};
 const view={version:2,tabs:[],views:[{id:id(1),kind:'ssh',viewId:id(11)},{id:id(2),kind:'ssh',viewId:id(12)}],
  remotes:[{viewId:id(11),owner:old,draft:''},{viewId:id(12),owner:parked,draft:'not replayed'}],
  groups:[{id:id(21),active:id(1),tree:{viewId:id(1)}},{id:id(22),active:id(2),tree:{viewId:id(2)}}],
  activeGroup:id(21),detachedLocal:null,remoteDraft:'active input not replayed'};
 const rows=[{view_id:id(11),owner:reader,destination:'orphaned',read_only:true,input_allowed:false,detached:false},
  {view_id:id(12),owner:parked,destination:'parked',read_only:true,input_allowed:false,detached:false}];
 const native=[];
 const h=harness(async(name,args)=>{
  native.push([name,args]);throw Error('unexpected recovery activation');
 },undefined,TextEncoder,()=>{},{},undefined,{recoverReloadLayout:()=>({view,retained_views:rows})});
 await tick();await tick();
 const buttons=h.el('#workspace-group-tab-list').options;
 assert.deepEqual(Array.from(buttons,tab=>tab.dataset.groupId),[id(21),id(22)]);
 assert.ok(buttons.every(tab=>!tab.attributes.has('aria-current')));
 assert.equal(h.el('#input').value,'');assert.equal(h.el('#input').disabled,true);
 assert.equal(h.el('#restore-local-layout').hidden,true);
 assert.match(h.el('#status').textContent,/Unsent remote input was not restored/);
 assert.deepEqual(native,[]);
});

test('a delayed reader metadata reply cannot replace a newly opened local pane',async()=>{
 const pending=deferred();const local={session:'b'.repeat(32),epoch:4,generation:2};
 const view={version:1,tabs:[{owner:local,shell:'plain',paneId:null,geometry:null,draft:'STALE'}],splitEnabled:false,splitEpochs:[],detachedLocal:null,remoteDraft:''};
 const h=harness(async name=>{if(name==='open_shell')return 42;if(name==='poll_shell')return null;throw Error(name);},undefined,TextEncoder,()=>{},{},undefined,{recoverReloadLayout:()=>pending.promise});
 await h.click('#open');h.el('#input').value='FRESH';pending.resolve({view});await tick();await tick();
 assert.equal(h.el('#input').disabled,false);assert.equal(h.el('#input').value,'FRESH');
 assert.deepEqual(h.el('#local-tab-list').options.map(tab=>tab.dataset.epoch),['42']);
});

test('failed handoff without metadata never launches a saved layout while retained state exists or is unknown',async()=>{
 for(const unavailable of [false,true]){
  const items=new Map([['aether.ssh-writer-reload','invalid']]),sessionStorage={getItem:k=>items.get(k),removeItem:k=>items.delete(k)};
  const storage=layoutStorage({tabs:[plainLocalTab],active:0,split:false});let opens=0;
  const h=harness(async name=>{if(name==='list_local_shells'){if(unavailable)throw Error('unavailable');return [4];}if(name==='open_shell'){opens++;return 5;}throw Error(name);},undefined,TextEncoder,()=>{},storage,undefined,{sessionStorage});
  await tick();await tick();assert.equal(h.el('#restore-local-layout').hidden,true);assert.equal(h.el('#restore-local-layout').disabled,true);
  await h.click('#restore-local-layout');assert.equal(opens,0);assert.equal(h.el('#input').disabled,true);
 }
});

for(const shift of [false,true]){
 test(`Ctrl+${shift?'Shift+':''}Tab waits for modifier press and release receipts before switching`,async()=>{
  const press=deferred(),release=deferred(),log=[];
  const first={session:'a'.repeat(32),epoch:1,generation:1};
  const second={session:'b'.repeat(32),epoch:2,generation:2};
  const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return first;
   if(name==='activate_local_tab'){
    const owner=args.targetEpoch===null?second:{...first,generation:3};
    log.push(['activate',args.targetEpoch]);
    return {Ok:{owner,input_allowed:true,frame:{...raw,session:owner.session,epoch:owner.epoch}}};
   }
   if(name==='key_event_shell'){
    log.push([args.event.name,args.event.phase,args.epoch]);
    return args.event.phase==='press'?press.promise:release.promise;
   }
   return null;
  });
  h.el('#paste-review').hidden=true;
  await h.click('#open');await h.click('#new-local-tab');log.length=0;
  h.focus('#ime-input');
  const ime=h.el('#ime-input');
  const control={key:'Control',code:'ControlLeft',ctrlKey:true,currentTarget:ime,preventDefault(){}};
  ime.handlers.keydown(control);
  const chord={key:'Tab',code:'Tab',ctrlKey:true,shiftKey:shift,target:{closest:()=>true},
   preventDefault(){this.defaultPrevented=true;}};
  h.keydown(chord);
  assert.equal(chord.defaultPrevented,true);
  ime.handlers.keyup({...control,ctrlKey:false});
  await tick();
  assert.deepEqual(log,[['Control','press',2]]);
  press.resolve(true);await tick();await tick();
  assert.deepEqual(log,[['Control','press',2],['Control','release',2]]);
  release.resolve(false);await tick();await tick();
  assert.deepEqual(log,[['Control','press',2],['Control','release',2],['activate',1]]);
  assert.equal(h.el('#status').textContent,'Local shell 1 active.');
 });
}

test('real selection publishes changed metadata and describes released frozen output',async()=>{
 const owner={session:'d'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const target='https://aether-hyperlink.test/frozen';
 let receive;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return owner;
  if(name==='subscribe_local_shell'){receive=args.stream.onmessage;return null;}
  if(name==='ack_local_stream')return null;
  throw Error(name);
 },undefined,undefined,undefined,{},testChannel(),{mouseCanvas:true});
 let descriptions=0,description='';
 Object.defineProperty(h.el('#cursor-status'),'textContent',{
  get:()=>description,set:value=>{descriptions++;description=value;},configurable:true,
 });
 let healthWrites=0,health='';
 Object.defineProperty(h.el('#health'),'textContent',{
  get:()=>health,set:value=>{healthWrites++;health=value;},configurable:true,
 });
 const canvas=h.el('canvas');let rectReads=0,titleWrites=0,title=canvas.title;
 Object.defineProperty(canvas,'title',{
  get:()=>title,set:value=>{titleWrites++;title=value;},configurable:true,
 });
 canvas.getBoundingClientRect=()=>{rectReads++;return {left:0,top:0,width:raw.cols*12,height:raw.rows.length*24};};
 const deliver=async(sequence,linked,column,descriptionChanged=true)=>{
  const payload=JSON.parse(channelSnapshot({...raw,session:owner.session,epoch:1,revision:sequence,cursor_col:column}));
  if(linked){payload.rows[0]=denseChannelRow(raw.rows[0].map((cell,index)=>index<3?{...cell,hyperlink_id:17}:cell));
   payload.hyperlinks=[{id:17,target}];}
  const before=descriptions;
  await receive({owner,kind:'update',sequence:String(sequence),frame:JSON.stringify(payload),status:channelHealth(1)});
  assert.equal(descriptions,before+Number(descriptionChanged),'publish the visible cursor description after commit');
 };
 await h.click('#open');
 await deliver(1,true,2);
 assert.match(description,/column 3/);
 const cursor=h.el('#cursor-status');
 let textUpdates=0;
 cursor.firstChild=cursor.lastChild={nodeType:3,
  get data(){return description;},set data(value){textUpdates++;descriptions++;description=value;},
 };
 canvas.handlers.pointermove({clientX:2,clientY:2,ctrlKey:true});
 const beforeRects=rectReads,stableTitle=titleWrites,stableHealth=healthWrites;
 await deliver(2,true,3);
 assert.equal(rectReads,beforeRects+1,'one metadata pass performs one stationary OSC8 hit test');
 assert.match(description,/column 4/);
 assert.equal(titleWrites,stableTitle,'an unchanged hyperlink does not rewrite the tooltip');
 assert.equal(canvas.title,`Ctrl-click to open ${target}`);
 h.pointer('pointerdown',{clientX:2,clientY:2});
 h.pointer('pointermove',{clientX:30,clientY:2,buttons:1});
 await deliver(3,false,4,false);
 assert.match(description,/column 4/,'a drag retains visible cursor metadata');
 assert.equal(canvas.title,'','a plain drag hides the Ctrl hint');
 h.keydown({key:'Control',ctrlKey:true});
 assert.equal(canvas.title,`Ctrl-click to open ${target}`,'Ctrl hover follows the frozen visible frame');
 const held=descriptions,heldTitle=titleWrites;
 h.pointer('pointerup',{clientX:30,clientY:2});
 assert.equal(descriptions,held+1,'user release describes newly visible output without another stream delivery');
 assert.match(description,/column 5/);
 assert.equal(canvas.title,'');assert.equal(canvas.style.cursor,'');
 await deliver(4,false,5);
 assert.match(description,/column 6/);
 await deliver(5,false,5,false);
 assert.equal(textUpdates,3,'cursor movement and selection release update the existing diagnostics text node');
 assert.equal(titleWrites,heldTitle+1,'selection release clears the tooltip once');
 assert.equal(healthWrites,stableHealth,'the shell status remains unchanged across these updates');
});

test('lost alternate snapshot recovers the same PTY and fences its retired primary stream', async () => {
  const first = {session:'a'.repeat(32), epoch:1, generation:1};
  const resumed = {...first, generation:2};
  const demo = JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json', import.meta.url), 'utf8'));
  const streams = [], actions = [], trace = [];
  const full = (screen, revision) => {
    const payload = JSON.parse(channelSnapshot({...demo, session:first.session, revision}));
    payload.stamp.screen = screen;
    return JSON.stringify(payload);
  };
  const update = (owner, sequence, frame) => ({
    kind:'update', owner, sequence:String(sequence), frame, status:channelHealth(owner.epoch),
  });
  const app = harness(async (name, args) => {
    actions.push(name);
    switch (name) {
      case 'phone_tab_requests': case 'workspace_attention_watch': return null;
      case 'open_shell': return first;
      case 'subscribe_local_shell': streams.push(args.stream.onmessage); return null;
      case 'ack_local_stream': trace.push('stream ACK ' + args.revision); return null;
      case 'recover_shell': return {owner:resumed, frame:full('alternate',3), input_allowed:true};
      case 'ack_shell': trace.push('snapshot ACK ' + args.revision); return null;
      default: throw Error('unexpected IPC ' + name);
    }
  }, undefined, undefined, (_canvas, frame) => {
    trace.push('paint ' + frame.screen + ' ' + frame.revision);
  }, {}, testChannel());
  await app.click('#open');
  await streams[0](update(first, 1, full('primary', 1)));
  // The decoder's last paint is revision 1. The sender refers to the missing alternate base 2.
  const {stamp} = JSON.parse(full('alternate', 3));
  const broken = JSON.stringify({kind:'delta', stamp, base_revision:'2', rows:[]});
  await streams[0](update(first, 2, broken));
  assert.equal(app.el('#input').disabled, true);
  assert.deepEqual(trace, ['paint primary 1', 'stream ACK 1']);
  await app.click('#recover');
  await streams[0](update(first, 3, full('primary', 99))); // delayed former-generation callback
  await streams[1](update(resumed, 1, full('primary', 4)));
  assert.deepEqual(trace, ['paint primary 1', 'stream ACK 1', 'paint alternate 3',
    'snapshot ACK 3', 'paint primary 4', 'stream ACK 4']);
  assert.deepEqual(actions, ['phone_tab_requests','workspace_attention_watch','open_shell','subscribe_local_shell','ack_local_stream',
    'recover_shell','ack_shell','subscribe_local_shell','ack_local_stream']);
});

test('visible wrapped copy omits certified growth padding and clears proofs on metadata-only deltas',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};let outgoing;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return owner;
  if(name==='subscribe_local_shell'){outgoing=args.stream.onmessage;return null;}
  if(name==='ack_local_stream')return null;
  throw Error(name);
 },undefined,undefined,undefined,{},testChannel());
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const cells=text=>[...text].map(text=>({text,width:1,style:0,foreground:'#123456',background:'#654321'}));
 const payload=JSON.parse(channelSnapshot({...raw,session:owner.session,epoch:1,revision:1,cols:6,
  rows:[cells('AB    '),cells('CD    ')],cursor_row:1,cursor_col:0}));
 payload.rows[0].wrapped=true;payload.wrap_margins=[[0,'resized']];payload.wrap_copy_ends=[[0,3]];
 await h.click('#open');await outgoing({owner,kind:'update',sequence:'1',frame:JSON.stringify(payload),status:channelHealth(1)});
 await h.click('#copy-visible');assert.equal(h.el('#history-output').value,'AB CD');
 const delta={kind:'delta',stamp:{...payload.stamp,revision:'2'},base_revision:'1',rows:[],wrap_margins:[[0,'resized']]};
 await outgoing({owner,kind:'update',sequence:'2',frame:JSON.stringify(delta),status:channelHealth(1)});
 await h.click('#copy-visible');assert.equal(h.el('#history-output').value,'AB    CD','omitting complete proof metadata restores physical-copy fallback');
 const withGap={...delta,stamp:{...payload.stamp,revision:'3'},base_revision:'2',wrap_margins:[[0,'synthetic_gap']]};
 await outgoing({owner,kind:'update',sequence:'3',frame:JSON.stringify(withGap),status:channelHealth(1)});
 await h.click('#copy-visible');assert.equal(h.el('#history-output').value,'AB   CD','only the certified wide-wrap gap is skipped');
});

test('tab rename, marking and pinning preserve shell identity and pinned close is explicit',async()=>{
 let closes=0;
 const h=harness(async name=>{
  if(name==='open_shell')return 1;
  if(name==='close_shell'){closes++;return null;}
  return null;
 });
 const form=h.el('#local-tab-rename');form.elements={title:{value:'',focus(){}}};
 await h.click('#open');await tick();
 h.click('#local-tab-rename-open');
 form.elements.title.value='Build 中文';
 form.handlers.submit({preventDefault(){}});
 assert.equal(h.el('#local-tab-list').options[0].textContent,'Build 中文');
 h.click('#local-tab-mark');
 assert.equal(h.el('#local-tab-list').options[0].textContent,'★ Build 中文');
 h.click('#local-tab-pin');
 assert.equal(h.el('#local-tab-list').options[0].textContent,'📌 ★ Build 中文');
 await h.click('#close');
 assert.equal(closes,0);
 assert.match(h.el('#status').textContent,/Unpin/);
 h.click('#local-tab-pin');await h.click('#close');
 assert.equal(closes,1);
});

async function workspaceNavigation(options={}){
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const attachment=(epoch,generation)=>({session:String(epoch).repeat(32),epoch,generation});
 let total=1,generation=1,refuse=false,palette;
 const switches=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return attachment(1,1);
  if(name!=='activate_local_tab')return null;
  const epoch=args.targetEpoch??++total;
  switches.push(epoch);
  if(refuse){refuse=false;return {Err:'Not available'};}
  const owner=attachment(epoch,++generation);
  return {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch}),input_allowed:true}};
 },undefined,undefined,undefined,{},testChannel(),{
  ...options,
  installShortcutSettings(_document,_invoke,shell){palette=shell;}
 });
 h.el('#paste-review').hidden=true;
 await h.click('#open');
 const ime=h.el('#ime-input');
 ime.closest=()=>ime;
 const press=async(key,code,modifiers)=>{
  const event={key,code,target:ime,currentTarget:ime,...modifiers,preventDefault(){this.defaultPrevented=true;}};
  h.keydown(event);await tick();await tick();
  return event.defaultPrevented;
 };
 return {h,press,palette,switches,refuseOnce(){refuse=true;}};
}

test('tab menu actions only dismiss a temporary drawer when leaving the sidebar',async()=>{
 for(const width of [470,1100]){
  const items={};
  const {h,switches}=await workspaceNavigation({
   setupDocument(document){
    const menu=document.getElementById('workspace-tab-title-menu');
    for(const tabAction of ['switch','pin','mark','left','rename-open','duplicate','close']){
     const button=items[tabAction]=document.createElement('button');
     button.dataset.tabAction=tabAction;
    }
    menu.querySelectorAll=selector=>selector==='[data-tab-action]'?Object.values(items):[];
   }
  });
  await h.click('#new-local-tab');
  const sidebar=h.el('#terminal-sidebar'),menu=h.el('#workspace-tab-title-menu');
  h.el('#terminal-content').clientWidth=width;h.displayScale(1);
  const open=key=>{
   if(sidebar.hidden)h.click('#terminal-sidebar-toggle');
   const tab=h.el('#workspace-group-tab-list').options.find(row=>row.dataset.paneKey===key);
   tab.handlers.keydown({key:'F10',shiftKey:true,preventDefault(){}});
   assert.equal(menu.hidden,false);
   assert.equal(sidebar.hidden,false);
  };
  open('2');menu.handlers.keydown({key:'Escape',preventDefault(){}});
  assert.equal(sidebar.hidden,false);
  for(const action of ['left','mark','pin']){
   open('2');assert.equal(items[action].disabled,false);items[action].click();
   assert.equal(sidebar.hidden,false,action);
  }
  for(const hide of [true,false]){
   open('2');h.click('#workspace-tab-title-menu-toggle');
   assert.equal(sidebar.hidden,false,hide?'hide title':'show title');
  }
  open('1');h.visibility(true);items.switch.click();h.visibility(false);
  assert.equal(sidebar.hidden,false,'ignore an unavailable or stale choice');
  assert.deepEqual(switches,[2]);
  open('1');await items.switch.click();
  assert.equal(sidebar.hidden,width===470,'switch');
  assert.deepEqual(switches,[2,1]);
  for(const action of ['rename-open','duplicate','close']){
   open('1');
   let hidden;
   h.el('#workspace-group-'+action).click=()=>{hidden=sidebar.hidden;};
   items[action].click();
   assert.equal(hidden,width===470,action);
  }
 }
});

test('tab shortcuts uncover the terminal without dismissing a later sidebar visit',async()=>{
 const {h,switches,press}=await workspaceNavigation();
 await h.click('#new-local-tab');
 const sidebar=h.el('#terminal-sidebar');
 h.el('#terminal-content').clientWidth=620;h.displayScale(1);
 h.click('#terminal-sidebar-toggle');
 h.renderStage();
 assert.equal(sidebar.hidden,false);
 const list=h.el('#workspace-group-tab-list');
 const shortcut=(key,code)=>{
  const target=list.options.find(tab=>tab.getAttribute('aria-current')==='true');
  sidebar.contains=node=>node===target;
  target.closest=selector=>selector.includes('#terminal-stage')?sidebar:null;
  list.ownerDocument.activeElement=target;
  return press(key,code,{ctrlKey:true,target});
 };
 const switching=shortcut('PageDown','PageDown');
 assert.equal(sidebar.hidden,true);
 h.click('#terminal-sidebar-toggle');
 await switching;
 assert.deepEqual(switches,[2,1]);
 assert.equal(sidebar.hidden,false);
 await shortcut('1','Digit1');
 assert.equal(sidebar.hidden,true,'selecting the current tab also returns to the PTY');
 assert.deepEqual(switches,[2,1]);
});

test('toolbar Close and Pin cannot follow a pointer press into a different tab',async()=>{
 for(const [control,action] of [['#terminal-close-tab','#workspace-group-close'],['#quick-pin','#workspace-group-pin']]){
  const {h,press}=await workspaceNavigation();
  await h.click('#new-local-tab');
  const button=h.el(control);
  let clicks=0;
  h.el(action).click=()=>{clicks++;};
  const down=()=>button.handlers.pointerdown();
  const release=()=>button.handlers.click({detail:1});
  down();
  await press('PageDown','PageDown',{ctrlKey:true});
  release();
  assert.equal(clicks,0);
  const switching=h.click('#new-local-tab');
  assert.equal(button.disabled,true);
  down();
  await switching;
  assert.equal(button.disabled,false);
  release();
  assert.equal(clicks,0);
  down();release();
  assert.equal(clicks,1);
  down();button.handlers.pointercancel();
  button.handlers.click({detail:0});
  assert.equal(clicks,2,'keyboard activation still acts on the current tab');
 }
});

test('toolbar Close also checks the panes in the active tab before opening a review',async()=>{
 const {h}=await workspaceNavigation();
 await h.click('#new-local-tab');
 const close=h.el('#terminal-close-tab');
 let closes=0;
 h.el('#workspace-group-close').click=()=>{closes++;};
 close.handlers.pointerdown();
 await h.click('#split-local');
 assert.equal(h.el('#workspace-group-tab-list').options.length,1);
 close.handlers.click({detail:1});
 assert.equal(closes,0);
 close.handlers.pointerdown();
 close.handlers.click({detail:1});
 assert.equal(closes,1);
});

test('a split receipt preserves a new search target on both success and refusal',async()=>{
 for(const refuse of [false,true]){
  const {h,refuseOnce,switches}=await workspaceNavigation();
  const focused=[];
  h.el('#ime-input').focus=()=>focused.push('terminal');
  h.el('#local-tab-list').options[0].focus=()=>focused.push('tab');
  h.focus('#split-focused-columns');
  if(refuse)refuseOnce();
  const opening=h.click('#split-focused-columns');
  h.focus('#terminal-filter');
  await opening;
  assert.deepEqual(switches,[2]);
  assert.equal(h.el('#local-tab-list').options.length,refuse?1:2);
  assert.deepEqual(focused,[]);
 }
});

test('the desktop shortcut registry contains every bindable palette action exactly once',async()=>{
 const {palette}=await workspaceNavigation();
 const ids=Array.from(palette.shortcuts(),row=>row.id).sort();
 const registry=fs.readFileSync(new URL('../src-tauri/src/shortcut_actions.txt',import.meta.url),'utf8')
   .trim().split(/\r?\n/).map(row=>row.trim().split(/\s+/)[0]).filter(Boolean).sort();
 assert.equal(new Set(ids).size,ids.length);
 assert.deepEqual(ids,registry);
});

function tabPickerControls(h){
 const get=name=>h.el('#terminal-tab-picker'+(name?'-'+name:''));
 const results=get('results'),query=get('query');
 results.replaceChildren=()=>{results.children=[];};
 return {
  get,query,
  rows:()=>results.children.map(item=>item.children[0]),
  filter(value){query.value=value;query.handlers.input();},
  key(key,extra={}){get('').handlers.keydown({target:query,key,...extra,preventDefault(){this.defaultPrevented=true;}});},
 };
}

test('pane picker opens the only split and switches directly to a parked peer without dissolving it',async()=>{
 const {h,press,switches,palette}=await workspaceNavigation();
 const {get,rows,filter,key}=tabPickerControls(h);
 assert.equal(h.el('#tab-list-open').hidden,true);
 await h.click('#new-local-tab');await h.click('#split-local');
 assert.equal(h.el('#workspace-group-tab-list').options.length,1);
 assert.equal(h.el('#tab-list-open').hidden,false);
 await press('L','KeyL',{ctrlKey:true,shiftKey:true});
 assert(get('').open);
 assert.equal(get('panes').getAttribute('aria-pressed'),'true');
 assert.equal(rows().length,2);
 filter('状态：分屏 -is:current');
 assert.equal(rows().length,1);
 key('Escape');
 await h.click('#new-local-tab');
 h.click('#tab-list-open');
 assert.equal(get('tabs').getAttribute('aria-pressed'),'true');
 assert.equal(rows().length,2);
 filter('local shell 1');
 assert.equal(rows().length,0);
 key('Tab',{ctrlKey:true});
 assert.equal(rows().length,1);
 assert.match(rows()[0].children[0].textContent,/Pane 1\/2/);
 key('Enter');await tick();await tick();
 assert.equal(get('').open,false);
 assert.deepEqual(switches,[2,3,1]);
 assert.equal(h.el('#workspace-group-tab-list').options.length,2);
 assert.equal(h.el('#peer-pane').hidden,false);
 palette.setShortcuts([{key:'f8',display:'F8',action:'session:find_pane'}]);
 await press('F8','F8',{});
 assert(get('').open);
 assert.equal(get('panes').getAttribute('aria-pressed'),'true');
 assert.equal(rows().length,3);
 filter('is:split is:current');assert.equal(rows().length,1);
 assert.match(rows()[0].children[0].textContent,/Pane 1\/2/);
});

test('the picker keeps a background split selected when leaving its non-current pane',async()=>{
 const {h,switches}=await workspaceNavigation();
 const {get,rows,key}=tabPickerControls(h);
 await h.click('#new-local-tab');await h.click('#split-local');await h.click('#new-local-tab');
 h.click('#tab-list-open');
 key('Tab',{ctrlKey:true});
 assert.equal(rows().length,3);
 key('Home',{ctrlKey:true});
 assert.equal(rows()[0].dataset.selected,'true');
 key('Tab',{ctrlKey:true,shiftKey:true});
 assert.equal(get('tabs').getAttribute('aria-pressed'),'true');
 assert.equal(rows()[0].tabIndex,0);
 assert.equal(rows()[1].tabIndex,-1);
 assert.deepEqual(switches,[2,3]);
 key('Enter');await tick();await tick();
 assert.deepEqual(switches,[2,3,2]);
});

test('a long public working directory stays searchable in both scopes and retires on a privacy change',async()=>{
 let directories;
 const {h}=await workspaceNavigation({
  installLayoutDirectories({onDirectories}){directories=onDirectories;return {request(){},refresh:async()=>{}};},
 });
 const {get,rows,filter,key}=tabPickerControls(h);
 await h.click('#new-local-tab');
 const cwd='/work'+'/project'.repeat(190)+'/needle';
 directories([{session:'2'.repeat(32),epoch:2,cwd}]);
 h.click('#tab-list-open');
 filter('needle');
 assert.equal(rows().length,1);
 assert.equal(rows()[0].title,cwd);
 key('Tab',{ctrlKey:true});
 assert.equal(rows().length,1);
 assert.equal(rows()[0].children[0].children[0].textContent,cwd);
 h.click('#workspace-group-private-title');
 assert.equal(rows().length,0);
 filter('Private');
 assert.equal(rows().length,1);
 assert(!rows()[0].title);
 assert.doesNotMatch(rows()[0].getAttribute('aria-label'),/needle/);
 assert.equal(get('selection').textContent,'');
});

test('hiding a tab masks every pane title, mode and shell number including inactive peers',async()=>{
 const {h,switches}=await workspaceNavigation(),{get,rows,filter}=tabPickerControls(h);
 const form=h.el('#local-tab-rename');form.elements={title:{value:'',focus(){}}};
 h.click('#local-tab-rename-open');
 form.elements.title.value='Private project 雪';form.handlers.submit({preventDefault(){}});
 await h.click('#new-local-tab');await h.click('#split-local');
 h.click('#tab-list-open');filter('雪');
 assert.equal(rows().length,1);
 const sidebar=[...h.el('#workspace-group-tab-list').options,...h.el('#local-tab-list').options];
 assert.equal(sidebar.length,3);
 for(const button of sidebar){
   assert.equal(button.dataset.presentation,'shell');
   assert.match(button.dataset.localNumber,/^[12]$/);
   assert.equal(button.dataset.split,'true');
 }
 const stale=rows()[0];
 h.click('#workspace-group-private-title');
 assert.equal(rows().length,0);
 for(const button of sidebar){
   assert.equal(button.dataset.presentation,undefined);
   assert.equal(button.dataset.localNumber,undefined);
   assert.equal(button.dataset.directory,undefined);
   assert.doesNotMatch(button.title,/雪/);
 }
 await stale.click();assert.deepEqual(switches,[2]);
 for(const term of ['local shell 1','mode:shell','雪']){
   filter(term);assert.equal(rows().length,0,term);
 }
 filter('Private');assert.equal(rows().length,2);
 for(const button of rows())assert.match(button.getAttribute('aria-label'),/Private tab 1 · Private pane [12] · Local/);
 assert(get('').open);
});

test('automatic splits skip private parked panes and keep sidebar fields current on collapse',async()=>{
 const {h}=await workspaceNavigation({localStorage:{getItem:key=>key==='aether.preview-three-panes'?'1':null}});
 h.click('#workspace-group-private-title');
 await h.click('#new-local-tab');await h.click('#new-local-tab');
 assert(h.el('#split-three-local').disabled);
 await h.click('#split-local');
 const tabs=()=>h.el('#workspace-group-tab-list').options;
 const locals=()=>h.el('#local-tab-list').options;
 assert.equal(tabs().length,2);
 assert.match(tabs()[0].textContent,/Private tab/);
 assert.equal(locals()[0].dataset.localNumber,undefined);
 assert.deepEqual(Array.from(locals(),row=>row.dataset.split),['false','true','true']);
 await h.click('#split-local');
 assert.equal(tabs().length,3);
 assert(locals().every(row=>row.dataset.split==='false'));
 await h.click('#new-local-tab');
 assert(!h.el('#split-three-local').disabled);
 await h.click('#split-three-local');
 assert.deepEqual(Array.from(locals(),row=>row.dataset.split),['false','true','true','true']);
 assert.match(tabs()[0].textContent,/Private tab/);
});

test('a public peer adopted into a private split immediately drops its public sidebar fields',async()=>{
 const {h}=await workspaceNavigation();
 await h.click('#new-local-tab');
 h.click('#workspace-group-private-title');
 const rows=()=>h.el('#local-tab-list').options;
 assert.equal(rows()[0].dataset.localNumber,'1');
 await h.click('#split-focused-columns');
 assert.equal(h.el('#workspace-group-tab-list').options.length,1);
 for(const row of rows()){
  assert.equal(row.dataset.split,'true');
  assert.equal(row.dataset.localNumber,undefined);
  assert.equal(row.dataset.presentation,undefined);
  assert.match(row.title,/Private pane/);
 }
});

test('palette tab filters use visible fields and recheck directory and privacy on activation',async()=>{
 let directories;
 const {h,switches,palette}=await workspaceNavigation({
  installLayoutDirectories({onDirectories}){directories=onDirectories;return {request(){},refresh:async()=>{}};},
 });
 const first={session:'1'.repeat(32),epoch:1,cwd:'/work/Client A'};
 const form=h.el('#local-tab-rename');form.elements={title:{value:'',focus(){}}};
 h.click('#local-tab-rename-open');
 form.elements.title.value='Build server';form.handlers.submit({preventDefault(){}});
 await h.click('#new-local-tab');
 directories([first]);
 h.click('#command-palette-open');
 const query=h.el('#command-palette-query'),dialog=h.el('#command-palette');
 const find=value=>{
  query.value=value;query.handlers.input();
  return h.el('#command-palette-results').options.map(item=>item.children[0]);
 };
 assert(!find('Client A').some(button=>button.children[0].textContent.startsWith('Switch to tab')),
   'mixed searches keep directories out of tab results');
 for(const term of ['# bldsrv','# “Build server”','# Client A','# local shell 1','# 类型：本地 模式：终端 -状态：当前 窗格数：1']){
  const rows=find(term);
  assert.equal(rows.length,1,term);
  assert.match(rows[0].children[0].textContent,/Build server/);
 }
 const [old]=find('＃ 目录：“/work/Client A”');
 assert.match(old.children[0].children[0].textContent,/Client A/);
 directories([{...first,cwd:'/work/Client B'}]);
 old.click();
 assert(dialog.open);
 assert.deepEqual(switches,[2]);
 palette.refreshAvailability();
 assert.equal(old.getAttribute('aria-disabled'),'true');
 const [current]=find('# dir:"/work/Client B"');
 current.click();
 await tick();await tick();
 assert.deepEqual(switches,[2,1]);
 assert(!dialog.open);
 h.click('#command-palette-open');
 const [publicRow]=find('# title:Build server');
 h.click('#workspace-group-private-title');
 publicRow.click();
 assert(dialog.open);
 for(const term of ['# title:Build server','# Client B','# local shell 1','# is:private mode:shell']){
  assert.equal(find(term).length,0,term);
 }
 const [hidden]=find('＃ 状态：私密');
 assert.match(hidden.children[0].textContent,/Private tab/);
 assert.doesNotMatch(hidden.children[0].children[0].textContent,/Client B|Shell|Build server/);
});

test('a tab that loses its mark cannot be activated by an old filtered palette result',()=>{
 const tab={id:'tab',title:'Original',kind:'local',target:{},available:true,marked:true};
 const h=harness(async()=>null,undefined,undefined,undefined,{},undefined,{distinguishTabs:()=>[tab]});
 h.click('#command-palette-open');
 const query=h.el('#command-palette-query');
 query.value='# is:marked';query.handlers.input();
 const button=h.el('#command-palette-results').options[0].children[0];
 tab.marked=false;
 button.click();
 const dialog=h.el('#command-palette');
 assert(dialog.open);
 assert.equal(button.getAttribute('aria-disabled'),'true');
 assert.match(button.children[0].children[0].textContent,/F5/);
 const refresh=()=>dialog.handlers.keydown({key:'F5',target:query,preventDefault(){this.defaultPrevented=true;}});
 refresh();
 assert.equal(h.el('#command-palette-results').options.length,0);
 tab.marked=true;
 refresh();
 assert.equal(query.value,'# is:marked');
 assert.equal(h.el('#command-palette-results').options.length,1);
 button.click();
 assert(dialog.open);
});

test('palette tab and split shortcuts share one lookup per refresh and recheck on activation',async()=>{
 let lists=0,snapshots=0,shell;
 const {h}=await workspaceNavigation({
  createTerminalPaneGroups(options){
   const groups=createTerminalPaneGroups(options);
   return {...groups,list(){lists++;return groups.list();},snapshot(id){snapshots++;return groups.snapshot(id);}};
  },
  installTerminalShell(document,options){
   shell=options;
   return installTerminalShell(document,options);
  },
 });
 await h.click('#new-local-tab');await h.click('#split-local');
 const current=shell.sources['#']()[0];
 const shortcuts=shell.actions.filter(row=>/^(?:session:(?:jump:|last|recent|next|prev|find_)|pane:(?:recent|prev|next))/.test(row.id));
 const refresh=()=>{
  lists=snapshots=0;
  const pass={};
  for(const action of shortcuts)action.enabled(pass);
  assert(current.enabled(pass));
  return [lists,snapshots];
 };
 assert.deepEqual(refresh(),[1,1]);
 assert.deepEqual(refresh(),[1,1]);
 h.click('#workspace-group-private-title');
 assert.equal(current.enabled(),false,'a stale public title cannot switch to a now-private tab');
});

test('pane shortcuts wrap through a nested split, keeping parked tabs out of the cycle',async()=>{
 const {h,palette,press,switches}=await workspaceNavigation();
 const cycle=key=>press(key,key,{ctrlKey:true,altKey:true});
 const registry=fs.readFileSync(new URL('../src-tauri/src/shortcut_actions.txt',import.meta.url),'utf8').split('\n');
 for(const [action,key] of [['next','Ctrl+Alt+PageDown'],['prev','Ctrl+Alt+PageUp'],['recent','Ctrl+Shift+Alt+P']]){
   assert(registry.includes('pane:'+action));
   assert.deepEqual(palette.shortcuts().find(row=>row.id==='pane:'+action)?.keys,[key]);
 }
 await h.click('#split-focused-columns');
 await h.click('#split-focused-rows');
 assert.equal(h.el('#terminal-panes').dataset.nested,'true');
 await h.click('#new-local-tab');
 await cycle('PageDown');
 assert.deepEqual(switches,[2,3,4],'an unsplit tab stays put');
 await press('1','Digit1',{ctrlKey:true});
 assert.equal(switches.at(-1),3);
 for(const key of ['PageDown','PageDown','PageUp','PageUp'])assert.equal(await cycle(key),true);
 assert.deepEqual(switches.slice(-4),[1,2,1,3]);
 assert.equal(h.el('#workspace-group-tab-list').options.length,2);
 assert.equal(h.el('#terminal-panes').dataset.nested,'true');
});

test('recent pane follows visits inside this tab through a failed switch, privacy and key remapping',async()=>{
 const {h,palette,press,switches,refuseOnce}=await workspaceNavigation();
 const recent=()=>press('P','KeyP',{ctrlKey:true,shiftKey:true,altKey:true});
 await h.click('#new-local-tab');await h.click('#split-local');
 await recent();
 assert.deepEqual(switches,[2,1]);
 await h.click('#new-local-tab');
 await press('1','Digit1',{ctrlKey:true});
 h.click('#workspace-group-private-title');h.renderStage();h.renderStage();
 refuseOnce();await recent();
 await recent();await recent();
 assert.deepEqual(switches,[2,1,3,1,2,2,1]);
 palette.setShortcuts([{key:'f8',display:'F8',action:'pane:recent'}]);
 await press('F8','F8',{});
 assert.equal(switches.at(-1),2);
 assert.equal(h.el('#peer-pane').hidden,false);
});

test('recent tab toggles actual visits across pinning, repeated frames and a refused activation',async()=>{
 const {h,palette,press,switches,refuseOnce}=await workspaceNavigation();
 const recent=()=>press('p','KeyP',{ctrlKey:true,altKey:true});
 assert.deepEqual(palette.shortcuts().find(action=>action.id==='session:recent')?.keys,['Ctrl+Alt+P']);
 const registry=fs.readFileSync(new URL('../src-tauri/src/shortcut_actions.txt',import.meta.url),'utf8');
 assert.match(registry,/^session:recent$/m);
 await h.click('#new-local-tab');await h.click('#new-local-tab');
 await press('1','Digit1',{ctrlKey:true});
 h.click('#workspace-group-pin');h.renderStage();h.renderStage();
 assert.deepEqual(switches,[2,3,1]);
 assert.equal(await recent(),true);
 assert.deepEqual(switches,[2,3,1,3]);
 refuseOnce();
 await press('2','Digit2',{ctrlKey:true});
 await recent();await recent();
 assert.deepEqual(switches,[2,3,1,3,2,1,3]);
 palette.setShortcuts([{key:'f8',display:'F8',action:'session:recent'}]);
 await press('F8','F8',{});
 assert.equal(switches.at(-1),1);
});

test('releasing a modifier first cannot type held tab shortcuts into the new PTY',async()=>{
 const {h,press,switches}=await workspaceNavigation();
 await h.click('#new-local-tab');
 for(const [key,code,modifiers] of [['1','Digit1',{ctrlKey:true}],['Tab','Tab',{ctrlKey:true}],
   ['p','KeyP',{ctrlKey:true,altKey:true}],['T','KeyT',{ctrlKey:true,shiftKey:true}]]){
  assert.equal(await press(key,code,modifiers),true);
  const before=switches.length;
  // WebKitGTK reports the first repeat after modifier release as a press.
  assert.equal(await press(key==='T'?'t':key,code,{repeat:false}),true,code);
  assert.equal(await press(key==='T'?'t':key,code,{repeat:true}),true,code);
  assert.equal(switches.length,before);
 }
});

for(const order of [['focus'],['visibility'],['focus','visibility'],['visibility','focus'],['focus','panel']]){
 test('sidebar tabs accept the first click after background output and '+order.join(' then '),async()=>{
  const {h,switches}=await workspaceNavigation();
  await h.click('#new-local-tab');
  const list=h.el('#workspace-group-tab-list'),[first,second]=list.options;
  const doc=list.ownerDocument;
  let focused=true;
  doc.hasFocus=()=>focused;
  const change={
   focus(value){focused=value;h.windowFocus(value);},
   visibility(value){h.visibility(!value);},
   panel(value){h.panelHidden(!value);},
  };
  h.focus('#terminal-filter');
  for(const event of order)change[event](false);
  // A title/PTY update while away can be the final frame for this shell.
  h.renderStage();
  await first.handlers.click();
  assert.deepEqual(switches,[2],'no navigation while away');
  for(const event of order)change[event](true);
  await tick();
  assert.equal(doc.activeElement,h.el('#terminal-filter'));
  assert.equal(list.options[0],first);
  assert.equal(list.options[1],second);
  assert.equal(second.getAttribute('aria-current'),'true');
  assert.equal(first.disabled,false);
  assert.equal(second.disabled,false);
  assert.equal(h.el('#tab-list-open').disabled,false);
  assert.equal(h.el('#find-terminal-tab').disabled,false);
  assert.equal(h.el('#workspace-group-pin').disabled,false);
  assert.deepEqual(switches,[2],'refocusing must not switch terminals');
  await first.click();
  assert.deepEqual(switches,[2,1]);
  assert.equal(first.getAttribute('aria-current'),'true');
 });
}

test('workspace tab activation reveals the selected button without overriding manual scroll on output',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const own=number=>({session:number.toString(16).padStart(32,'0'),epoch:number,generation:1});
 let created=1,active=own(1),revision=1;
 const frame=()=>({...raw,session:active.session,epoch:active.epoch,revision:revision++});
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return active;
  if(name==='poll_shell')return frame();
  if(name==='activate_local_tab'){
   const number=args.targetEpoch??++created;
   active={...own(number),generation:revision+1};
   return {Ok:{owner:active,frame:frame(),input_allowed:true}};
  }
  return null;
 });
 const strip=h.el('#workspace-group-tabs'),list=h.el('#workspace-group-tab-list');
 let boundsReads=0;
 Object.assign(strip,{clientHeight:100,clientTop:1,scrollTop:0,scrollHeight:0,
  getBoundingClientRect(){boundsReads++;return {top:100};}});
 list.replaceChildren=function(...options){
  this.options=options;
  strip.scrollHeight=options.length*80;
  options.forEach((button,index)=>{button.getBoundingClientRect=()=>{
   const top=101+index*80-strip.scrollTop;
   const height=index===2?60.4:60;
   return {top,bottom:top+height,height};
  };});
 };
 await h.click('#open');
 await h.click('#new-local-tab');
 await h.click('#new-local-tab');
 assert.equal(list.options[2].getAttribute('aria-current'),'true');
 assert.equal(strip.scrollTop,121);

 strip.scrollTop=22;
 const measured=boundsReads;
 let writes=0;
 for(const tab of list.options){
  tab.dataset=new Proxy(tab.dataset,{set(target,key,value){writes++;return Reflect.set(target,key,value);}});
  for(const method of ['setAttribute','removeAttribute']){
   const apply=tab[method].bind(tab);
   tab[method]=(...args)=>{writes++;return apply(...args);};
  }
 }
 const receive=[...h.timers.values()][0];
 await receive();
 h.renderStage();
 assert.equal(strip.scrollTop,22);
 assert.equal(boundsReads,measured,'a frame from the same terminal does not remeasure its tab');
 assert.equal(writes,0,'an unchanged stage refresh leaves sidebar tab attributes intact');

 await list.options[0].handlers.click();
 assert.equal(list.options[0].getAttribute('aria-current'),'true');
 assert.equal(strip.scrollTop,0);
});

test('moving and pinning tabs keep PTY identities and duplicate creates a fresh shell',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const own=number=>({session:number.toString(16).padStart(32,'0'),epoch:number,generation:1});
 let created=1;const activations=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return own(1);
  if(name==='activate_local_tab'){
   const number=args.targetEpoch??++created,owner=own(number);activations.push(number);
   return {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch:number}),input_allowed:true}};
  }
  return null;
 },undefined,undefined,undefined,{},testChannel());
 await h.click('#open');await h.click('#new-local-tab');await h.click('#new-local-tab');
 const order=()=>h.el('#local-tab-list').options.map(tab=>Number(tab.dataset.epoch));
 assert.deepEqual(order(),[1,2,3]);
 h.click('#local-tab-left');assert.deepEqual(order(),[1,3,2]);
 h.click('#local-tab-pin');assert.deepEqual(order(),[3,1,2]);
 assert.deepEqual(activations,[2,3]);
 await h.click('#local-tab-duplicate');assert.equal(created,4);
 assert.deepEqual(order(),[3,1,2,4]);
 assert.deepEqual(activations,[2,3,4]);
});

test('normal nested splits support eight independent leaves and close only their immediate split',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const generations=new Map(),observed=[];let created=1;
 const own=number=>({session:number.toString(16).padStart(32,'0'),epoch:number,generation:generations.get(number)??1});
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return own(1);
  if(name==='activate_local_tab'){
   const number=args.targetEpoch??++created;generations.set(number,(generations.get(number)??1)+1);
   const owner=own(number);
   return {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch:number}),input_allowed:true}};
  }
  if(name==='set_local_observers'){observed.push(args.observers.filter(Boolean));return null;}
  return null;
 },undefined,undefined,undefined,{},testChannel());
 await h.click('#open');await h.click('#new-local-tab');
 await h.click('#split-focused-columns');
 for(let number=3;number<=8;number++)await h.click(number%2?'#split-focused-rows':'#split-focused-columns');
 assert.equal(created,8);
 assert.equal(h.el('#terminal-panes').dataset.nested,'true');
 assert.equal(observed.at(-1).length,7);
 assert.equal(new Set(observed.at(-1).map(target=>target.epoch)).size,7);
 const panes=h.el('#terminal-panes'),divider=panes.children[0];
 panes.getBoundingClientRect=()=>({width:1000,height:600});
 let captured=false;
 divider.setPointerCapture=()=>{captured=true;};
 divider.releasePointerCapture=()=>{captured=false;};
 divider.hasPointerCapture=()=>captured;
 const pointer=(name,clientX)=>divider.handlers[name]({currentTarget:divider,clientX,
  isPrimary:true,pointerId:1,button:0,preventDefault(){}});
 const observerChanges=observed.length;
 assert.equal(divider.style.left,'50%');
 pointer('pointerdown',500);pointer('pointermove',650);
 assert.equal(divider.style.left,'65%');
 pointer('pointercancel',650);pointer('pointerup',650);
 assert.equal(divider.style.left,'50%');
 assert.equal(captured,false);
 pointer('pointerdown',500);pointer('pointermove',650);pointer('pointerup',650);
 assert.equal(divider.style.left,'65%');
 assert.equal(captured,false);
 assert.equal(observed.length,observerChanges,'dragging geometry keeps existing observers');
 await h.click('#split-focused-rows');assert.equal(created,8);
 assert.match(h.el('#status').textContent,/Eight panes/);
 await h.click('#close');
 assert.equal(h.el('#local-tab-list').options.length,7);
 assert.equal(observed.at(-1).length,6);
 assert.equal(h.el('#terminal-panes').dataset.nested,'true');
});

test('an opened terminal block reader follows completed commands and stops reading when closed',async()=>{
 let completed=null,reads=0;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='poll_shell')return null;
  if(name==='local_command_blocks'){reads++;return {owner:args.owner,enabled:true,blocks:[],bookmarked:[]};}
  throw Error('unexpected IPC '+name);
 },({epoch})=>({...channelHealth(epoch),chat:{surface:'prompt',prompt:'1',newest_completed:completed}}));
 await h.click('#open-integrated');
 h.click('#command-block-toggle');await tick();
 const openedReads=reads;
 completed='1';await h.timers.values().next().value();await tick();
 assert.equal(h.el('#command-block-panel').hidden,false);
 assert.ok(reads>openedReads,'a newly completed command refreshes the visible reader');
 const refreshedReads=reads;
 h.click('#command-block-toggle');
 completed='2';await h.timers.values().next().value();await tick();
 assert.equal(h.el('#command-block-panel').hidden,true);
 assert.equal(reads,refreshedReads,'closed block readers do not keep scanning');
});


test('Files folder token can start the initial local shell and releases only after attachment',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const owner={session:'e'.repeat(32),epoch:1,generation:2};
 const calls=[];
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='activate_local_tab')return {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch:1}),input_allowed:true}};
  return null;
 },undefined,undefined,undefined,{},testChannel());
 const request={token:'12345678-1234-1234-1234-123456789abc',started:false};
 h.filesTerminal(request);assert.equal(request.started,true);await request.operation;
 const activation=calls.find(([name])=>name==='activate_local_tab')[1];
 assert.equal(activation.owner,null);assert.equal(activation.folderLaunchToken,request.token);
 assert.equal(h.el('#local-tab-list').options.length,1);
 assert.equal(calls.filter(([name,args])=>name==='ssh_files'&&args.action.operation==='release_terminal_directory').length,1);
});

test('ambiguous Files folder activation retains its token for the same retry',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const owner={session:'d'.repeat(32),epoch:2,generation:2};
 const activations=[],releases=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='activate_local_tab'){
   activations.push(args);
   if(activations.length===1)throw Error('lost reply');
   return {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch:2}),input_allowed:true}};
  }
  if(name==='ssh_files')releases.push(args);
  return null;
 },undefined,undefined,undefined,{},testChannel());
 await h.click('#open');
 const request={token:'12345678-1234-1234-1234-123456789abc',started:false};
 h.filesTerminal(request);await assert.rejects(request.operation,/unconfirmed/);
 assert.equal(releases.length,0);assert.equal(h.el('#retry-local-tab').hidden,false);
 await h.click('#retry-local-tab');
 assert.equal(activations.length,2);assert.equal(activations[1].folderLaunchToken,request.token);
 assert.equal(releases.length,1);
});

test('mixed restart is explicit and an unavailable saved SSH leaf remains disconnected without replacing checkpoint',async()=>{
 const storage=layoutStorage(null),id='a'.repeat(32),catalogId='b'.repeat(32);
 const layout={version:1,local:null,views:[{id,kind:'ssh',catalogId}],order:[id],active:id};
 assert.equal(saveMixedWorkspaceLayout(layout,storage),true);
 const original=storage.localStorage.getItem('aether.mixed-workspace-layout.v1'),calls=[];
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='ssh_terminal'&&args.action.operation==='restore_view')return {view_id:'c'.repeat(32),error:'Saved SSH target unavailable'};
  throw Error(name);
 },undefined,undefined,undefined,storage);
 assert.deepEqual(calls,[]);
 assert.equal(h.el('#restore-local-layout').hidden,false);
 await h.click('#restore-local-layout');
 assert.equal(calls.length,1);
 assert.equal(calls[0][1].action.operation,'restore_view');
 assert.equal(calls[0][1].action.id,catalogId);
 assert.match(h.el('#status').textContent,/previous checkpoint is retained/);
 assert.equal(storage.localStorage.getItem('aether.mixed-workspace-layout.v1'),original);
 const tab=h.el('#ssh-view-tab-list').children.find(tab=>tab.dataset.sshView===id);
 assert.match(tab.textContent,/Disconnected/);
 await tab.handlers.click();
 assert.equal(calls.length,1);
});

test('no-restore hides an SSH-only checkpoint without replacing its storage',async()=>{
 const storage=layoutStorage(null),id='a'.repeat(32),catalogId='b'.repeat(32);
 const layout={version:1,local:null,views:[{id,kind:'ssh',catalogId}],order:[id],active:id};
 assert.equal(saveMixedWorkspaceLayout(layout,storage),true);
 const original=storage.localStorage.getItem('aether.mixed-workspace-layout.v1');
 const h=harness(async()=>{throw Error('Unexpected startup request');},undefined,undefined,undefined,storage,undefined,
  {initializeStartup:async options=>options.noRestore()});
 await tick();
 assert.equal(h.el('#restore-local-layout').hidden,true);
 assert.equal(storage.localStorage.getItem('aether.mixed-workspace-layout.v1'),original);
});

test('Close Marked uses one review, preserves cancel and keeps a pinned active shell writable',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const token='aabbccdd-0022-4433-8321-aabbccddeeff',calls=[];
 let next=1, simulatedActive=1, generation=1, targets;
 const attachment=epoch=>({session:String(epoch).repeat(32),epoch,generation:1});
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='open_shell')return attachment(1);
  if(name==='activate_local_tab'){
   const owner={...attachment(args.targetEpoch??++next),generation:++generation};
   simulatedActive=owner.epoch;
   return {Ok:{owner,frame:{...raw,session:owner.session,epoch:owner.epoch},input_allowed:true}};
  }
  if(name==='resolve_close_local_panes')return args.owners.map(owner=>({...owner,generation:owner.generation+Number(owner.epoch!==simulatedActive)}));
  if(name==='prepare_close_local_panes'){
   targets=args.owners;
   return {token,targets:targets.map(owner=>({...owner})),work:targets.map(owner=>({owner,
    reason:owner.epoch===2?'foreground_job':'idle',requires_confirmation:owner.epoch===2,
    description:owner.epoch===2?'A foreground process is still running.':'The interactive shell is idle.'})),
    requires_confirmation:targets.some(owner=>owner.epoch===2)};
  }
  if(name==='commit_close_local_panes')return {closed:targets.map(owner=>({...owner})),failures:[],cleanup_pending:[]};
  if(name==='cancel_close_local_panes'||name==='poll_shell'||name==='ack_shell')return null;
  if(name==='write_shell')return args.bytes.length;
  throw Error(name);
 });
 await h.click('#open');h.click('#local-tab-mark');
 await h.click('#new-local-tab');h.click('#local-tab-mark');
 await h.click('#new-local-tab');h.click('#local-tab-mark');h.click('#local-tab-pin');
 h.el('#input').value='pinned draft';
 const tabLabels=()=>Array.from(h.el('#local-tab-list').options,tab=>tab.textContent);
 const before=tabLabels();
 const modal=h.el('#terminal-close-review');
 let closing=h.click('#local-tab-close-marked');await tick();
 assert.equal(modal.open,true);
 assert.equal(h.el('#terminal-close-title').textContent,'Close marked panes with running work?');
 const [summary,list]=h.el('#terminal-close-detail').options;
 assert.match(summary.textContent,/2 panes.*1 of them/);
 assert.equal(list.children.length,2);
 for(const [i,row] of list.children.entries()){
  const [body]=row.children;
  assert.equal(body.children[0].textContent,'Local');
  assert.equal(body.children[1].textContent,'Shell '+(i+1));
  assert.equal(row.dataset.review,targets[i].epoch===2?'required':'clear');
  assert.equal(row.children[1].textContent,targets[i].epoch===2?'Review':'Idle');
  assert.equal(body.children.length,targets[i].epoch===2?3:2);
 }
 assert.deepEqual(Array.from(targets,owner=>owner.epoch),[1,2]);
 assert.deepEqual(Array.from(targets,owner=>owner.generation),[2,3]);
 h.click('#terminal-close-cancel');await closing;
 assert.deepEqual(tabLabels(),before);
 assert.equal(calls.filter(([name])=>name==='commit_close_local_panes').length,0);
 assert.equal(calls.findLast(([name])=>name==='cancel_close_local_panes')[1].token,token);
 closing=h.click('#local-tab-close-marked');await tick();
 h.click('#terminal-close-confirm');await closing;
 assert.equal(calls.filter(([name])=>name==='commit_close_local_panes').length,1);
 assert.equal(calls.findLast(([name])=>name==='commit_close_local_panes')[1].confirmed,true);
 assert.deepEqual(tabLabels(),[before[0]]);
 assert.equal(h.el('#input').value,'pinned draft');assert.equal(h.el('#input').disabled,false);
 await h.submit();
 assert.equal(calls.findLast(([name])=>name==='write_shell')[1].epoch,3);
 h.click('#local-tab-pin');await h.click('#new-local-tab');
 h.el('#local-tab-list').options.find(tab=>tab.dataset.epoch==='3').handlers.click();await tick();
 await h.click('#local-tab-close-marked');
 assert.equal(calls.findLast(([name])=>name==='commit_close_local_panes')[1].confirmed,false);
 assert.equal(modal.open,false);
 assert.deepEqual(Array.from(h.el('#local-tab-list').options,tab=>tab.dataset.epoch),['4']);
 assert.equal(h.el('#input').disabled,false);
});

async function activeSshSplit(){
 const local={session:'a'.repeat(32),epoch:1,generation:1},remote={session:'b'.repeat(32),epoch:1,generation:1};
 let localGeneration=1,remoteGeneration=1;
 const base=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const frame=attachment=>({...base,session:attachment.session,epoch:attachment.epoch});
 const calls=[],id='c'.repeat(32),catalog='d'.repeat(32);
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='open_shell')return local;
  if(name==='poll_shell')return frame(local);
  if(name==='ack_shell')return null;
  if(name==='close_shell')return {cleanup_pending:false};
  if(name==='park_local_tab_for_ssh')return null;
  if(name==='observe_local_pane')return {owner:args.owner,layout:args.layout,frame:frame(local)};
  if(name==='activate_local_tab'){
   const owner={...local,generation:++localGeneration};return {Ok:{owner,frame:frame(owner),input_allowed:true}};
  }
  if(name==='ssh_terminal'){
   const action=args.action;
   if(action.operation==='open_view')return {view_id:id,catalog_id:catalog,response:{owner:remote}};
   if(action.operation==='observe_view')return {view_id:id,owner:action.owner,layout:action.layout,frame:frame(remote),read_only:true};
   if(action.operation==='view')return {view_id:id,response:action.action.operation==='reactivate'?{owner:{...remote,generation:++remoteGeneration},frame:frame(remote),input_allowed:true}:null};
   if(action.operation==='close_view')return {view_id:id,response:{closed:true,cleanup_pending:false}};
   if(action.operation==='request'&&action.command.kind==='write')return action.command.bytes.length;
   if(action.operation==='request')return action.command.kind==='status'?{...channelHealth(1)}:null;
  }
  throw Error(name);
 });
 await h.click('#open');await tick();
 h.el('#ssh-terminal-host').value='mixed-host';await h.submitSsh();await tick();
 assert.match(h.el('#status').textContent,/SSH/);
 h.el('#split-pane-source').value='1';
 await h.click('#split-tab-columns');await tick();
 assert.equal(h.el('#terminal-panes').dataset.nested,'true');
 const observation=calls.find(([name])=>name==='observe_local_pane');
 assert(observation);assert.deepEqual(observation[1].owner,local);
 return {h,calls,id,remote,local,remoteGeneration:()=>remoteGeneration,localGeneration:()=>localGeneration};
}

test('an active SSH pane moves into its own tab without replacing its equal-epoch local peer or writer',async()=>{
 const {h,calls,remote}=await activeSshSplit();
 const groups=()=>h.el('#workspace-group-tab-list').options;
 const key=groups()[0].dataset.paneKey;
 assert(Number(key)>0xffffffff);
 const input=h.el('#input');
 input.value='ssh draft';
 const start=calls.length;
 await h.click('#pane-to-tab');
 assert.equal(groups().length,2);
 assert.equal(groups().find(row=>row.getAttribute('aria-current')==='true').dataset.paneKey,key);
 assert(groups().some(row=>row.dataset.paneKey==='1'));
 assert.notEqual(h.el('#terminal-panes').dataset.nested,'true');
 assert.equal(input.value,'ssh draft');
 assert.equal(input.disabled,false);
 assert(!calls.slice(start).some(([name,args])=>['activate_local_tab','open_shell','park_local_tab_for_ssh','close_shell','write_shell'].includes(name)||
   name==='ssh_terminal'&&(['view','open_view','close_view'].includes(args.action.operation)||args.action.command?.kind==='write')));
 await h.submit();
 const writes=calls.slice(start).filter(([name,args])=>name==='ssh_terminal'&&args.action.command?.kind==='write');
 assert.equal(writes.length,1);
 assert.deepEqual(writes[0][1].action.command.owner,remote);
});

test('a local and equal-epoch SSH tab share one mixed split and passive frames carry only the target owner',async()=>{
 const {h,calls,id,remote,local,remoteGeneration,localGeneration}=await activeSshSplit();
 const picker=tabPickerControls(h);
 h.click('#tab-list-open');
 assert.equal(picker.rows().length,2);
 picker.filter('type:ssh is:current');
 assert.equal(picker.rows().length,1);
 assert.match(picker.rows()[0].children[0].textContent,/mixed-host/);
 picker.filter('type:local -is:current');
 assert.equal(picker.rows().length,1);
 assert.doesNotMatch(picker.rows()[0].children[0].textContent,/mixed-host/);
 picker.key('Escape');
 await h.click('#focus-preview-pane-1');await tick();
 assert.equal(h.el('#terminal-panes').dataset.nested,'true');
 const remoteObservation=calls.find(([name,args])=>name==='ssh_terminal'&&args.action.operation==='observe_view');
 assert(remoteObservation);assert.deepEqual(remoteObservation[1].action.owner,remote);
 assert.equal(remoteObservation[1].action.view_id,id);
 const ime=h.el('#ime-input');
 ime.closest=()=>ime;
 h.el('#paste-review').hidden=true;
 const switchPane=async(key,code,shiftKey)=>{
  const event={key,code,target:ime,currentTarget:ime,ctrlKey:true,altKey:true,shiftKey,
   preventDefault(){this.defaultPrevented=true;}};
  h.keydown(event);h.keyup(event);await tick();await tick();
  assert.equal(event.defaultPrevented,true);
 };
 await switchPane('P','KeyP',true);
 assert.equal(remoteGeneration(),2,'the previous pane is the SSH view, despite its matching epoch');
 await switchPane('PageDown','PageDown',false);
 assert.equal(localGeneration(),3,'cycling back resolves the new local attachment');
 assert.equal(h.el('#terminal-panes').dataset.nested,'true');
 await h.click('#close');await tick();
 assert.match(h.el('#status').textContent,/SSH shell on mixed-host/);
 assert(calls.some(([name,args])=>name==='close_shell'&&args.epoch===local.epoch));
 await h.click('#close');await tick();
 assert.match(h.el('#status').textContent,/Terminal closed/);
 assert(!calls.some(([name,args])=>name==='write_shell'||name==='ssh_terminal'&&args.action.command?.kind==='write'));
});

test('a new SSH shell starts clean after detaching a local draft and each write goes to its own session',async()=>{
 const local={session:'a'.repeat(32),epoch:1,generation:1},remote={...local,session:'b'.repeat(32)};
 const viewId='c'.repeat(32),frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const writes=[];
 function accept(args){
  writes.push([args.owner?.session??args.epoch,new TextDecoder().decode(Uint8Array.from(args.bytes))]);
  return args.bytes.length;
 }
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return local;
   case 'poll_shell':case 'ack_shell':case 'detach_shell':return null;
   case 'write_shell':return accept(args);
   case 'activate_local_tab':return {Ok:{owner:{...local,generation:3},
    frame:{...frame,session:local.session,epoch:local.epoch},input_allowed:true}};
   case 'ssh_terminal':{
    const {action}=args;
    if(action.operation==='open')return {view_id:viewId,owner:remote};
    if(action.operation==='view')return {view_id:viewId,response:action.action.operation==='attach'
      ? {owner:{...remote,generation:3},frame:{...frame,session:remote.session,epoch:remote.epoch}}:null};
    if(['ack','detach'].includes(action.command?.kind))return null;
    if(action.command?.kind==='status')return channelHealth(1);
    if(action.command?.kind==='write')return accept(action.command);
    if(action.command?.kind==='poll')return null;
   }
  }
  throw Error('unexpected command draft IPC '+name);
 });
 const input=h.el('#input');
 await h.click('#open');
 input.value='本地草稿';
 await h.click('#detach');
 h.el('#ssh-terminal-host').value='remote';await h.submitSsh();
 assert.equal(input.disabled,false);
 assert.equal(input.value,'');
 input.value='远程草稿';await h.submit();
 input.value='远程待编辑';input.handlers.compositionstart();
 input.value='远程待编辑gu';input.handlers.input({isComposing:true,data:'gu'});
 await h.click('#detach');await h.click('#attach');
 assert.equal(input.value,'远程待编辑');assert.equal(input.disabled,true);
 await h.click('#return-to-local-view');
 assert.equal(input.value,'本地草稿');
 await h.submit();
 assert.deepEqual(writes,[[remote.session,'远程草稿\n'],[local.epoch,'本地草稿\n']]);
});

test('mixed tab switches restore each command draft selection and collapsed caret',async()=>{
 const local={session:'a'.repeat(32),epoch:1,generation:1},remote={...local,session:'b'.repeat(32)};
 const viewId='c'.repeat(32),frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const packedStatus={...channelHealth(1),poll_with_status:true,packed_frame_version:SSH_DENSE_FRAME_VERSION};
 let localGeneration=local.generation;
 const h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return local;
   case 'poll_shell':case 'ack_shell':case 'park_local_tab_for_ssh':return null;
   case 'activate_local_tab':return {Ok:{owner:{...local,generation:++localGeneration},
    frame:{...frame,session:local.session,epoch:local.epoch},input_allowed:true}};
   case 'ssh_terminal':{
    const {action}=args;
    if(action.operation==='open_view')return {view_id:viewId,response:{owner:remote}};
    if(action.operation==='view')return {view_id:viewId,response:action.action.operation==='reactivate'
     ? {...sshPackedSnapshot({...remote,generation:action.action.owner.generation+1},'9'),input_allowed:true}:null};
    if(action.command?.kind==='status')return channelHealth(1);
    if(action.command?.kind==='poll')return null;
    if(action.command?.kind==='poll_packed')return {update:null,status:packedStatus};
   }
  }
  throw Error('unexpected command draft IPC '+name);
 });
 const input=h.el('#input');
 input.setSelectionRange=(start,end,direction)=>Object.assign(input,{selectionStart:start,selectionEnd:end,selectionDirection:direction});
 let value='';
 Object.defineProperty(input,'value',{get:()=>value,set(text){
  if(value!==text){value=text;input.setSelectionRange(text.length,text.length,'none');}
 }});
 const draft=()=>[input.value,input.selectionStart,input.selectionEnd,input.selectionDirection];
 await h.click('#open');
 input.value='printf LOCAL-draft';input.setSelectionRange(3,6,'forward');
 h.el('#ssh-terminal-host').value='remote';await h.submitSsh();
 assert.deepEqual(draft(),['',0,0,'none']);
 input.value='printf REMOTE-draft';input.setSelectionRange(8,10,'backward');
 await h.click('#return-to-local-view');
 assert.deepEqual(draft(),['printf LOCAL-draft',3,6,'forward']);
 input.setSelectionRange(4,4,'none');
 await h.el('#ssh-view-tab-list').children[0].handlers.click();
 assert.deepEqual(draft(),['printf REMOTE-draft',8,10,'backward']);
 await h.click('#return-to-local-view');
 assert.deepEqual(draft(),['printf LOCAL-draft',4,4,'none']);
 input.setSelectionRange(7,11,'backward');
 input.handlers.compositionstart();
 input.value='临时预编辑';input.handlers.input({isComposing:true,data:'临时预编辑'});
 assert.equal(h.el('#send').disabled,true);
 await h.el('#ssh-view-tab-list').children[0].handlers.click();
 assert.deepEqual(draft(),['printf REMOTE-draft',8,10,'backward']);
 assert.equal(h.el('#send').disabled,false);
 await h.click('#return-to-local-view');
 assert.deepEqual(draft(),['printf LOCAL-draft',7,11,'backward']);
 assert.equal(h.el('#send').disabled,false);
});

test('running-work close cancellation retains the exact local PTY, draft and checkpoint until explicit confirmation',async()=>{
 const attachment={session:'a'.repeat(32),epoch:1,generation:1};
 const calls=[],storage=layoutStorage(null),focus=[];
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='open_shell')return attachment;
  if(name==='poll_shell'||name==='ack_shell')return null;
  if(name==='close_shell')return args.confirmed?{closed:true,cleanup_pending:false}:{closed:false,work:{owner:attachment,running:true,requires_confirmation:true}};
  throw Error(name);
 },undefined,undefined,undefined,storage);
 h.el('#open').focus=options=>focus.push(options?.preventScroll);
 await h.click('#open');h.el('#input').value='do not submit this draft';
 const checkpoint=storage.localStorage.getItem('aether.mixed-workspace-layout.v1');
 const cancelled=h.click('#close');await tick();
 assert.equal(h.el('#terminal-close-review').open,true);
 assert.equal(h.el('#input').value,'do not submit this draft');
 await h.click('#terminal-close-cancel');await cancelled;
 assert.equal(calls.filter(([name])=>name==='close_shell').length,1);
 assert.equal(h.el('#input').value,'do not submit this draft');
 assert.equal(storage.localStorage.getItem('aether.mixed-workspace-layout.v1'),checkpoint);
 assert.deepEqual(focus,[]);
 const confirmed=h.click('#close');await tick();await h.click('#terminal-close-confirm');await confirmed;
 assert.deepEqual(calls.filter(([name])=>name==='close_shell').map(([,args])=>args.confirmed),[false,false,true]);
 assert.match(h.el('#status').textContent,/Terminal closed/);
 assert.equal(h.el('#open').disabled,false);
 assert.deepEqual(focus,[true]);
 assert(!calls.some(([name])=>name==='write_shell'));
});

test('an authorized native close receipt retires its exact view even after visibility changes',async()=>{
 for(const requiresConfirmation of [false,true]){
  const attachment={session:'a'.repeat(32),epoch:1,generation:1};
  const storage=layoutStorage(null),receipt=deferred();let submitted=false,focused=false;
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return attachment;
   if(name==='poll_shell'||name==='ack_shell')return null;
   if(name==='close_shell'){
    if(requiresConfirmation&&!args.confirmed)return {closed:false,work:{owner:attachment,requires_confirmation:true,reason:'foreground_job'}};
    submitted=true;return receipt.promise;
   }
   throw Error(name);
  },undefined,undefined,undefined,storage);
  h.el('#open').focus=()=>{focused=true;};
  await h.click('#open');
  const closing=h.click('#close');await tick();
  if(requiresConfirmation){await h.click('#terminal-close-confirm');await tick();}
  assert(submitted);
  h.visibility(true);
  receipt.resolve({closed:true,cleanup_pending:false});await closing;
  assert.match(h.el('#status').textContent,/Terminal closed/);
  assert.equal(h.el('#input').disabled,true);
  assert.equal(focused,false);
  assert.equal(readLocalShellLayout(storage),null);
  assert.equal(readMixedWorkspaceLayout(storage),null);
 }
});

test('Send line output before acknowledgment keeps the ASCII companion until the actual owner becomes unavailable',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const observations=[],close=deferred();
 let receive,companion,focused=true,write=deferred(),sequence=0;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return owner;
  if(name==='subscribe_local_shell')receive=args.stream.onmessage;
  if(name==='write_shell')return write.promise;
  if(name==='close_shell')return close.promise;
  if(name==='organism_event'&&args.request.action==='observe'){
   observations.push(args.request.owner);
   return args.request.owner?{motion:'Static',expanded:false,pose:'(o.o)',label:'Idle',explanation:'Ready'}:null;
  }
  return null;
 },undefined,undefined,undefined,{},testChannel(),{
  installOrganism(document,options){
   const surface=Object.assign(Object.create(document),{
    querySelector:selector=>selector.startsWith('dialog[')?null:document.querySelector(selector),
    hasFocus:()=>focused,getSelection:()=>({isCollapsed:true}),
   });
   return companion=installOrganism(surface,options);
  },
 });
 const deliver=async(extra={})=>{
  const revision=String(++sequence);
  await receive({owner,kind:'update',sequence:revision,frame:channelSnapshot({...raw,session:owner.session,revision}),
   status:{...channelHealth(1),...extra}});
  await tick();
 };
 await h.click('#open');
 await deliver();
 const compact=h.el('#organism-compact'),input=h.el('#input');
 compact.hidden=h.el('#organism-full').hidden=h.el('#block-region-controls').hidden=h.el('#paste-review').hidden=true;
 companion.configure({enabled:true,expanded:false,care:false});await tick();
 assert.equal(compact.hidden,false);
 input.value='x';const submit=h.submit();await tick();
 assert.equal(input.disabled,true);
 await deliver();
 assert.equal(compact.hidden,false);
 write.resolve(2);await submit;await tick();
 assert.equal(compact.hidden,false);
 assert.ok(!observations.includes(null));

 write=deferred();input.value='y';const next=h.submit();await tick();
 focused=false;h.windowFocus(false);await tick();
 assert.equal(compact.hidden,true);
 focused=true;h.windowFocus(true);await tick();
 assert.equal(compact.hidden,false);
 h.visibility(true);await tick();assert.equal(compact.hidden,true);
 h.visibility(false);await tick();assert.equal(compact.hidden,false);
 await h.click('#workspace-group-private-title');await deliver();
 assert.equal(compact.hidden,true);
 await h.click('#workspace-group-private-title');await deliver();
 assert.equal(compact.hidden,false);
 const closing=h.click('#close');await deliver();
 assert.equal(compact.hidden,true);
 close.reject(Error('close failed'));await closing;await deliver();
 assert.equal(compact.hidden,false);
 write.reject(Error('input failed'));await next;await tick();
 assert.equal(input.disabled,true);
 assert.equal(compact.hidden,true);
 assert.equal(observations.at(-1),null);
});

test('clipboard consent survives a pending line acknowledgment and revokes on writer failure',async()=>{
 const write=deferred();let transportFailed=false,clipboard;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='write_shell')return write.promise;
  if(name==='poll_shell'&&transportFailed)throw Error('transport lost');
  return null;
 },undefined,undefined,undefined,{},undefined,{
  installTerminalClipboard(_document,options){clipboard=options;return {updateOwner(){}};},
 });
 await h.click('#open');
 assert.equal(clipboard.canWrite(),true);
 h.el('#input').value='query clipboard';
 const submitted=h.submit();await tick();
 assert.equal(h.el('#input').disabled,true);
 assert.equal(clipboard.canWrite(),true);
 transportFailed=true;await [...h.timers.values()][0]();
 assert.equal(clipboard.canWrite(),false);
 write.resolve(16);await submitted;
 assert.equal(clipboard.canWrite(),false);
});

test('a detached command acknowledgment cannot grant or clear a successor clipboard owner',async()=>{
 const writes=[deferred(),deferred()];let opened=0,clipboard;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return ++opened;
  if(name==='write_shell')return writes[args.epoch-1].promise;
  return null;
 },undefined,undefined,undefined,{},undefined,{
  installTerminalClipboard(_document,options){clipboard=options;return {updateOwner(){}};},
 });
 await h.click('#open');h.el('#input').value='a';
 const first=h.submit();await tick();
 await h.click('#detach');
 assert.equal(clipboard.canWrite(),false);
 await h.click('#open');h.el('#input').value='b';
 const second=h.submit();await tick();
 assert.equal(clipboard.canWrite(),true);
 writes[0].resolve(2);await first;
 assert.equal(h.el('#input').disabled,true);
 assert.equal(clipboard.canWrite(),true);
 writes[1].reject(Error('input failed'));await second;
 assert.equal(clipboard.canWrite(),false);
});

test('sidebar preference persists across reloads, toggles via command palette, and dialog backdrop clicks close cleanly',async()=>{
 const stored=new Map([['aether.sidebar-hidden','1']]);
 const storage={getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,String(v)),removeItem:k=>stored.delete(k)};
 const h=harness(async()=>null,undefined,undefined,undefined,{},undefined,{localStorage:storage});
 assert.equal(h.el('#terminal-sidebar').hidden,true);
 assert.equal(h.el('#terminal-sidebar-toggle').getAttribute('aria-expanded'),'false');
 h.click('#command-palette-open');
 const dialog=h.el('#command-palette'), query=h.el('#command-palette-query');
 dialog.getBoundingClientRect=()=>({left:100,top:100,right:500,bottom:400});
 dialog.handlers.click({target:dialog,clientX:250,clientY:250});
 assert.equal(dialog.open,true,'clicking inside the dialog keeps it open');
 query.value='toggle session sidebar';query.handlers.input();
 const results=h.el('#command-palette-results').options;
 assert.equal(results.length,1);
 await results[0].children[0].click();
 assert.equal(h.el('#terminal-sidebar').hidden,false);
 assert.equal(h.el('#terminal-sidebar-toggle').getAttribute('aria-expanded'),'true');
 assert.equal(stored.get('aether.sidebar-hidden'),'0');
 h.click('#command-palette-open');
 assert.equal(dialog.open,true);
 dialog.handlers.click({target:dialog,clientX:20,clientY:20});
 assert.equal(dialog.open,false,'clicking on the dialog backdrop closes it');
});

test('the first workbench measurement sees the saved font and repeated geometry only updates changed values',()=>{
 const observed=new Map(),fonts=[],styles=[],aria=[];
 const h=harness(async()=>null,undefined,undefined,undefined,{},testChannel(),{
  installWorkbench(document,options){
   const get=id=>document.getElementById(id),root=get('terminal-content');
   const width=root.clientWidth;
   Object.defineProperty(root,'clientWidth',{get(){
    fonts.push(document.documentElement.style['--ui-font-size']);
    return width;
   }});
   for(const node of [root,get('terminal-tools')]){
    node.style.getPropertyValue=name=>node.style[name]??'';
    node.style.setProperty=(name,value)=>{styles.push([name,value]);node.style[name]=value;};
   }
   for(const node of [get('sidebar-resize'),get('terminal-sidebar-toggle')]){
    const set=node.setAttribute.bind(node);
    node.setAttribute=(name,value)=>{aria.push([name,value]);set(name,value);};
   }
   document.defaultView.ResizeObserver=class{
    constructor(callback){this.callback=callback;}
    observe(node){observed.set(node,this.callback);}
   };
   return installWorkbench(document,{...options,read:key=>key==='aether.ui-font-size'?'17':null});
  },
 });
 const root=h.el('#terminal-content'),grip=h.el('#sidebar-resize'),toolbar=h.el('.terminal-toolbar');
 const layout=observed.get(root),position=observed.get(toolbar);
 assert.deepEqual(fonts,['17px']);
 assert.equal(root.style['--toolbar-height'],'37px');
 assert.equal(grip.getAttribute('aria-valuenow'),'252');
 styles.length=aria.length=0;
 layout();position();
 assert.equal(fonts.length,2);
 assert.deepEqual(styles,[]);
 assert.deepEqual(aria,[]);
 toolbar.offsetHeight=42;
 grip.removeAttribute('aria-valuenow');
 root.style['--sidebar-size']='0px';
 layout();position();
 assert.deepEqual(styles,[['--sidebar-size','252px'],['--toolbar-height','42px']]);
 assert.deepEqual(aria,[['aria-valuenow','252']]);
 const inspector=h.el('#session-tools');
 inspector.hasAttribute=name=>inspector.attributes.has(name);
 inspector.open=true;inspector.setAttribute('data-docked','');
 layout();
 assert.equal(root.style['--session-size'],'340px','an inspector can open at the same width');
});

test('early appearance dispatch keeps SSH recovery ahead of the one-shot startup claim',async()=>{
 const appearance=deferred(),reload=deferred(),steps=[];
 harness(async name=>{
  if(name==='claim_startup_options'){
   steps.push('claim');
   return {apply:true,start:true,noRestore:true,execute:false,mode:'terminal'};
  }
  if(name==='open_shell'){steps.push('open');return 1;}
  return null;
 },undefined,undefined,undefined,{},testChannel(),{
  initializeStartup,shellConfiguration,
  installAppearance(){steps.push('appearance');return {ready:appearance.promise};},
  installWorkbench(...args){steps.push('workbench');return installWorkbench(...args);},
  recoverReloadLayout(){steps.push('recover');return reload.promise;},
 });
 await tick();
 assert.deepEqual(steps,['appearance','workbench']);
 appearance.resolve(true);await tick();
 assert.deepEqual(steps,['appearance','workbench','recover']);
 reload.resolve(null);await tick();
 assert.deepEqual(steps,['appearance','workbench','recover','claim','open']);
});

test('the empty welcome scene waits for the startup decision and returns after a skipped or failed launch',async()=>{
 const html=fs.readFileSync(new URL('../web/index.html',import.meta.url),'utf8');
 assert.match(html,/<div id="terminal-empty"[^>]* data-startup-pending>/);
 for(const outcome of ['skip','reject','open']){
  const claim=deferred(),calls=[];
  const h=harness(async name=>{
   if(name==='claim_startup_options')return claim.promise;
   if(name==='open_shell'){calls.push(name);return 1;}
   return null;
  },undefined,undefined,undefined,{},testChannel(),{initializeStartup,shellConfiguration});
  const empty=h.el('#terminal-empty');
  empty.setAttribute('data-startup-pending','');
  await tick();
  assert.equal(empty.getAttribute('data-startup-pending'),'');
  assert.equal(empty.hidden,false);
  assert.deepEqual(calls,[]);
  if(outcome==='reject')claim.reject(Error('startup unavailable'));
  else claim.resolve({apply:outcome==='open',start:true,noRestore:true,execute:false,mode:'terminal'});
  await tick();
  assert.equal(empty.getAttribute('data-startup-pending'),null);
  assert.equal(empty.hidden,outcome==='open');
  assert.deepEqual(calls,outcome==='open'?['open_shell']:[]);
 }
});

test('startup welcome shows only on app launch, syncs its default toggle, and stays hidden on new tabs or when disabled',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 async function launch(initialPrefs=[]){
  const stored=new Map(initialPrefs);
  const storage={getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,String(v)),removeItem:k=>stored.delete(k)};
  let epoch=0;
  const h=harness(async(name,args)=>{
   if(name==='claim_startup_options')return {apply:true,start:false,noRestore:false,execute:false,mode:null,defaultView:'block',jshAvailable:true,workspaceEnabled:false};
   if(name==='open_shell'){epoch++;return {epoch,generation:1,session:String(epoch).repeat(32)};}
   if(name==='activate_local_tab'){
    const owner={epoch:args.owner.epoch,generation:1,session:args.owner.session};
    return {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch:owner.epoch}),input_allowed:true}};
   }
   return null;
  },undefined,undefined,undefined,{},testChannel(),{initializeStartup,shellConfiguration,localStorage:storage});
  for(let i=0;i<8;i++)await tick();
  return {h,stored};
 }
 const first=await launch();
 assert.equal(first.h.el('#startup-welcome').hidden,false,'fresh launch shows startup welcome');
 assert.equal(first.h.el('#welcome-on-startup').checked,true);
 assert.equal(first.h.el('#startup-welcome-default-toggle').checked,true);
 first.h.el('#startup-welcome-default-toggle').checked=false;
 first.h.el('#startup-welcome-default-toggle').handlers.change();
 assert.equal(first.stored.get('aether.welcome-on-startup'),'0');
 assert.equal(first.h.el('#welcome-on-startup').checked,false);
 assert.equal(first.h.el('#welcome-default-toggle').checked,false);
 await first.h.click('#new-local-tab');
 assert.equal(first.h.el('#startup-welcome').hidden,true,'new tab dismisses startup welcome and never replays it');
 assert.equal(first.h.el('#terminal-empty').dataset.sessionClosed,'true');

 const keyboard=await launch();
 const field=keyboard.h.el('#ime-input');
 keyboard.h.focus('#ime-input');
 const shift={key:'Shift',code:'ShiftLeft',shiftKey:true,currentTarget:field,preventDefault(){}};
 field.handlers.keydown(shift);await tick();
 assert.equal(keyboard.h.el('#startup-welcome').hidden,false,'a modifier leaves the wallpaper menu available');
 field.handlers.keyup({...shift,shiftKey:false});await tick();
 assert.equal(keyboard.h.el('#startup-welcome').hidden,false);
 field.handlers.keydown({key:'ArrowUp',code:'ArrowUp',currentTarget:field,preventDefault(){}});await tick();
 assert.equal(keyboard.h.el('#startup-welcome').hidden,true,'the first actual PTY input dismisses welcome');
 const disabled=await launch([['aether.welcome-on-startup','0']]);
 assert.equal(disabled.h.el('#startup-welcome').hidden,true,'disabled preference skips startup welcome on launch');
 assert.equal(disabled.h.el('#welcome-on-startup').checked,false);
});

test('a sustained acknowledged Channel stream yields to keyboard tasks and suspends painting while hidden',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const receipts=[],painted=[],keys=[],animations=new Map();
 let receive,now=0,animation=0,h,finish;
 const done=new Promise(resolve=>finish=resolve);
 const deliver=n=>receive({owner,kind:'update',sequence:String(n),
  frame:channelSnapshot({...raw,session:owner.session,revision:String(n)}),status:channelHealth(1)});
 h=harness(async(name,args)=>{
  switch(name){
   case 'open_shell':return owner;
   case 'subscribe_local_shell':receive=args.stream.onmessage;return null;
   case 'ack_local_stream':{
    const n=Number(args.sequence);receipts.push(n);
    assert.equal(painted.at(-1),String(n),'ACK always follows the matching painted revision');
    if(n===8)setImmediate(()=>h.el('canvas').handlers.keydown({key:'ArrowUp',preventDefault(){}}));
    if(n<64)setImmediate(()=>{now+=20;void deliver(n+1);});
    else finish();
    return null;
   }
   case 'key_event_shell':keys.push(painted.length);return true;
   case 'detach_shell':return null;
   default:throw Error('unexpected load-test IPC '+name);
  }
 },undefined,undefined,(_canvas,frame)=>painted.push(frame.revision),{},testChannel(),{
  mouseCanvas:true,performance:{now:()=>now},
  requestAnimationFrame(callback){animations.set(++animation,callback);return animation;},
  cancelAnimationFrame(id){animations.delete(id);},
 });
 await h.click('#open');await deliver(1);await done;await tick();
 assert.deepEqual(receipts,Array.from({length:64},(_,i)=>i+1));
 assert.equal(keys.length,1);assert.ok(keys[0]>=8&&keys[0]<64,'input is accepted before the stream completes');
 assert.equal(animations.size,0,'isolated output adds no recurring frame callbacks');
 h.visibility(true);await deliver(65);
 assert.equal(painted.length,64,'a hidden stream does not draw or acknowledge new pixels');
 assert.equal(receipts.length,64);
 await h.click('#detach');assert.equal(animations.size,0,'retirement cancels the suspended paint');
});


test('native refresh hints bound active output deadlines and old backends retain the safe budget',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 for(const [rate,expectedDelay] of [[undefined,15],[null,15],[0,15],[-1,15],['144000',15],
     [60000,16],[144000,8],[240000,8],[30000,33],[1000001,15]]){
  const animations=new Map(),deadlines=new Map(),receipts=[];let receive,now=0,id=0;
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return owner;
   if(name==='subscribe_local_shell'){receive=args.stream.onmessage;return null;}
   if(name==='ack_local_stream'){receipts.push(args.revision);return null;}
   if(name==='detach_shell')return null;
   throw Error('unexpected refresh-test IPC '+name);
  },undefined,undefined,()=>{}, {},testChannel(),{
   performance:{now:()=>now},
   requestAnimationFrame(fn){animations.set(++id,fn);return id;},cancelAnimationFrame(id){animations.delete(id);},
   setTimeout(fn,delay){deadlines.set(++id,{fn,delay});return id;},clearTimeout(id){deadlines.delete(id);},
  });
  h.nativeRefresh(rate);await h.click('#open');
  const deliver=n=>receive({owner,kind:'update',sequence:String(n),frame:channelSnapshot({...raw,
   session:owner.session,revision:String(n)}),status:channelHealth(1)});
  await deliver(1);now=1;await deliver(2);
  assert.equal(deadlines.size,1,'visible output gets exactly one bounded fallback even without input');
  const [deadline,entry]=deadlines.entries().next().value;
  assert.equal(entry.delay,expectedDelay,'refresh '+rate);
  assert.deepEqual(receipts,['1'],'no ACK before the queued frame paints');
  deadlines.delete(deadline);now+=entry.delay;entry.fn();await tick();
  assert.equal(animations.size,0);assert.deepEqual(receipts,['1','2']);
  h.nativeRefresh(60000);now+=1;await deliver(3);
  assert.equal(deadlines.values().next().value.delay,16,'monitor changes update the next frame budget');
  const [animation,fn]=animations.entries().next().value;animations.delete(animation);fn();await tick();
  assert.equal(deadlines.size,0,'native rAF wins without duplicate deadline paint');
  h.visibility(true);await deliver(4);assert.equal(deadlines.size,0,'hidden views have no fallback timer');
  assert.deepEqual(receipts,['1','2','3']);await h.click('#detach');assert.equal(animations.size,0);
 }
});


test('native monitor events change output budgets without resizing, polling or waking a retired pane',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const animations=new Map(),deadlines=new Map(),receipts=[],commands=[];
 let receive,now=0,id=0;
 const h=harness(async(name,args)=>{
  commands.push(name);
  if(name==='open_shell')return owner;
  if(name==='subscribe_local_shell'){receive=args.stream.onmessage;return null;}
  if(name==='ack_local_stream'){receipts.push(args.revision);return null;}
  if(name==='detach_shell')return null;
  throw Error('unexpected monitor-event IPC '+name);
 },undefined,undefined,()=>{}, {},testChannel(),{
  performance:{now:()=>now},
  requestAnimationFrame(fn){animations.set(++id,fn);return id;},cancelAnimationFrame(id){animations.delete(id);},
  setTimeout(fn,delay){deadlines.set(++id,{fn,delay});return id;},clearTimeout(id){deadlines.delete(id);},
 });
 const deliver=n=>receive({owner,kind:'update',sequence:String(n),frame:channelSnapshot({...raw,
  session:owner.session,revision:String(n)}),status:channelHealth(1)});
 const finish=async()=>{
  const [key,entry]=deadlines.entries().next().value;
  deadlines.delete(key);now+=entry.delay;entry.fn();await tick();
 };
 h.nativeRefreshEvent(60000);await h.click('#open');await deliver(1);
 for(const [rate,delay] of [[144000,8],[60000,16],[null,15]]){
  h.nativeRefreshEvent(rate);now+=1;await deliver(receipts.length+1);
  assert.equal(deadlines.values().next().value.delay,delay);
  assert.equal(deadlines.size,1);await finish();
 }
 assert.equal(commands.filter(name=>name==='read_appearance').length,0,'monitor events need no preference polling');
 await h.click('#detach');
 const count=commands.length;
 h.nativeRefreshEvent(120000);h.nativeRefreshEvent(null);await tick();
 assert.equal(animations.size,0);assert.equal(deadlines.size,0);
 assert.equal(commands.length,count,'display changes alone never paint or send terminal IPC');
});

test('local Codex artifact hints follow visible ranges and clear after repaint, modifiers and leave',async()=>{
 const owner={session:'f'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let receive;
 const calls=[];
 const h=harness(async(name,args)=>{
  calls.push(name);
  if(name==='open_shell')return owner;
  if(name==='subscribe_local_shell'){receive=args.stream.onmessage;return null;}
  if(name==='ack_local_stream')return null;
  throw Error(name);
 },undefined,undefined,undefined,{},testChannel(),{mouseCanvas:true});
 const canvas=h.el('canvas');
 canvas.getBoundingClientRect=()=>({left:0,top:0,width:raw.cols*12,height:raw.rows.length*24});
 const deliver=async(sequence,text,local=true)=>{
  const payload=JSON.parse(channelSnapshot({...raw,session:owner.session,epoch:1,revision:sequence}));
  payload.stamp.screen='alternate';
  const characters=Array.from(text);
  payload.rows[0]=denseChannelRow(raw.rows[0].map((cell,index)=>({...cell,text:characters[index]??' ',width:1,style:0})));
  await receive({owner,kind:'update',sequence:String(sequence),frame:JSON.stringify(payload),status:{...channelHealth(1),fullscreen_codex:local}});
 };
 await h.click('#open');
 await deliver(1,'see sandbox:/mnt/data/artifact.md)');
 const before=calls.length;
 h.pointer('pointermove',{clientX:6*12+1,clientY:2});
 assert.equal(canvas.style.cursor,'pointer');
 assert.equal(canvas.title,'Click to preview /mnt/data/artifact.md');
 for(let n=0;n<20;n++)h.pointer('pointermove',{clientX:6*12+1,clientY:2});
 assert.equal(calls.length,before,'hover does not send IPC');
 h.keydown({key:'Control',ctrlKey:true});
 assert.equal(canvas.style.cursor,'');
 h.keyup({key:'Control',ctrlKey:false});
 assert.equal(canvas.style.cursor,'pointer');
 await deliver(2,'ordinary output');
 assert.equal(canvas.style.cursor,'');
 assert.equal(canvas.title,'');
 await deliver(3,'see sandbox:/mnt/data/artifact.md)');
 assert.equal(canvas.style.cursor,'pointer');
 h.pointer('pointerleave');
 assert.equal(canvas.style.cursor,'');
 await deliver(4,'see sandbox:/mnt/data/artifact.md)',false);
 h.pointer('pointermove',{clientX:6*12+1,clientY:2});
 assert.equal(canvas.style.cursor,'');
});

test('Unified mode shares auto-sizing block prompt geometry, spare-viewport click focus and startup welcome',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const stored=new Map();
 const storage={getItem:k=>stored.get(k)??null,setItem:(k,v)=>stored.set(k,String(v)),removeItem:k=>stored.delete(k)};
 let receive;
 const owner={epoch:1,generation:1,session:'9'.repeat(32)};
 const h=harness(async(name,args)=>{
  if(name==='claim_startup_options')return {apply:true,start:false,noRestore:false,execute:false,mode:null,defaultView:'unified',jshAvailable:true,workspaceEnabled:false};
  if(name==='open_shell')return owner;
  if(name==='subscribe_local_shell'){receive=args.stream.onmessage;return null;}
  if(name==='ack_local_stream')return null;
  if(name==='local_command_blocks')return {owner:args.owner,enabled:true,blocks:[],bookmarked:[]};
  return null;
 },({epoch})=>({...channelHealth(epoch),chat:{surface:'prompt',prompt:'1',newest_completed:null}}),undefined,undefined,{},testChannel(),{initializeStartup,shellConfiguration,localStorage:storage});
 for(let i=0;i<8;i++)await tick();
 assert.equal(h.el('#active-pane').dataset.presentation,'unified');
 assert.equal(h.el('#startup-welcome').hidden,false,'fresh Unified launch shows startup welcome');

 await receive({owner,kind:'update',sequence:'1',frame:channelSnapshot({...raw,session:owner.session,epoch:1,revision:'1'}),
  status:{...channelHealth(1),chat:{surface:'prompt',prompt:'1',newest_completed:null}}});
 for(let i=0;i<4;i++)await tick();
 assert.equal(h.el('#active-pane').dataset.chatSurface,'prompt');
 assert.equal(h.el('#terminal-panes').style['--block-prompt-height'],'96px','Unified prompt computes --block-prompt-height via blockPromptGeometry');

 let imeFocuses=0;
 h.el('#ime-input').focus=()=>{imeFocuses++;};
 const viewport=h.el('#active-pane .viewport');
 viewport.handlers.click({target:viewport,defaultPrevented:false,ctrlKey:false});
 assert.equal(imeFocuses,1,'clicking spare rows below Unified prompt focuses native terminal input');
});

test('a wide Unified prompt stays under a drag across heartbeats until typing or cursor navigation',async()=>{
 const owner={session:'e'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let receive,sequence=0;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return owner;
  if(name==='subscribe_local_shell')receive=args.stream.onmessage;
  if(name==='local_command_blocks')return {owner,enabled:true,blocks:[],bookmarked:[]};
  return null;
 },undefined,undefined,undefined,{},testChannel(),{mouseCanvas:true});
 await h.click('#open-integrated');
 h.click('#terminal-unified-mode');
 h.focus('#ime-input');
 const viewport=h.el('#active-pane .viewport');
 Object.assign(viewport,{clientWidth:200,clientHeight:120,scrollWidth:720,scrollHeight:500,
  scrollTo({left}){this.scrollLeft=left;this.handlers.scroll();}});
 const deliver=(cursor_col,prompt='1')=>receive({owner,kind:'update',sequence:String(++sequence),
  frame:cursor_col==null?null:channelSnapshot({...raw,session:owner.session,revision:sequence,cursor_col}),
  status:{...channelHealth(1),chat:{surface:'prompt',prompt,newest_completed:null}}});
 const pan=()=>{viewport.scrollLeft=20;viewport.handlers.scroll();};
 await deliver(47);
 assert.ok(viewport.scrollLeft>20);
 pan();
 h.pointer('pointerdown');
 h.pointer('pointermove',{clientX:45,buttons:1});
 await deliver();
 assert.equal(viewport.scrollLeft,20,'a heartbeat must not move the grid under the pointer');
 h.pointer('pointerup',{clientX:45});
 await deliver(47);
 assert.equal(viewport.scrollLeft,20,'a new revision with the same cursor keeps the reading position');
 await deliver(46);
 assert.ok(viewport.scrollLeft>20,'a moved cursor is revealed');
 pan();await h.click('#reveal-cursor');
 assert.ok(viewport.scrollLeft>20,'explicit cursor navigation is immediate');
 pan();h.el('canvas').handlers.keydown({key:'a',preventDefault(){}});
 await tick();await deliver(46);
 assert.ok(viewport.scrollLeft>20,'typing resumes following even at the same column');
 pan();await deliver(46,'2');
 assert.ok(viewport.scrollLeft>20,'a new prompt starts at the cursor');
});

test('local Antigravity uses live history only and yields paging to fullscreen views',async()=>{
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let receive;
 const calls=[],codex=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return owner;
  if(name==='subscribe_local_shell')receive=args.stream.onmessage;
  if(name==='history_shell')calls.push('history');
  if(name==='key_event_shell')calls.push(args.event.name);
  return null;
 },undefined,undefined,undefined,{},testChannel(),{
  installCodexReader(...options){
   const reader=installCodexReader(...options);
   return {...reader,update(owner,active){codex.push(active);reader.update(owner,active);}};
  },
 });
 await h.click('#open');
 const page=async(sequence,surface,enabled)=>{
  const payload=JSON.parse(channelSnapshot({...raw,session:owner.session,epoch:1,revision:sequence}));
  payload.stamp.screen=surface==='fullscreen'?'alternate':'primary';
  const status={...channelHealth(1),inline_agy_history:enabled,
   chat:{surface,prompt:null,newest_completed:null}};
  await receive({owner,kind:'update',sequence:String(sequence),frame:JSON.stringify(payload),status});
  h.el('canvas').handlers.keydown({key:'PageUp',preventDefault(){}});
  await tick();
 };
 await page(1,'running',true);
 await page(2,'fullscreen',false);
 await page(3,'passthrough',true);
 await page(4,'passthrough',false);
 assert.deepEqual(calls,['history','PageUp','history','PageUp']);
 assert.deepEqual(codex,[false,false,false,false]);
});

test('a confirmed plain startup renders controls once and avoids only an identical opening pixel report',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const owner={session:'b'.repeat(32),epoch:1,generation:1};
 for(const mode of ['confirmed','scale','grid','layout','unconfirmed']){
  const reports=[],acks=[];
  let receive,opening,groups=0,choices=0;
  const h=harness(async(name,args)=>{
   if(name==='claim_startup_options')return {apply:true,start:true,noRestore:true,execute:false,mode:'terminal'};
   if(name==='open_shell'){
    opening=args;
    return mode==='unconfirmed'?owner:{...owner,initial_grid:args.initialGrid};
   }
   if(name==='subscribe_local_shell')receive=args.stream.onmessage;
   if(name==='ack_local_stream')acks.push(String(args.revision));
   return null;
  },undefined,undefined,canvas=>{
   canvas.width=opening.windowPixels.width*(mode==='scale'||acks.length>=2?2:1);
   canvas.height=opening.windowPixels.height;
  },{},testChannel(),{
   initializeStartup,shellConfiguration,getComputedStyle:()=>({}),beginStartupTyping:()=>()=>null,
   installSidebarTabs(...args){
    const sidebar=installSidebarTabs(...args);
    return {...sidebar,update(...values){
     if(opening)groups++;
     sidebar.update(...values);
    }};
   },
   applyWindowPixels:args=>reports.push([args.owner.session,args.layout,args.rows,args.cols,args.pixels.width]),
  });
  h.el('#split-pane-source').replaceChildren=()=>{if(opening)choices++;};
  const view=h.el('#active-pane .viewport');
  view.offsetWidth=view.clientWidth=0;
  view.getBoundingClientRect=()=>({height:(raw.rows.length+(mode==='grid'?1:0))*CELL_HEIGHT,width:raw.cols*CELL_WIDTH});
  await tick();
  if(mode==='confirmed')assert.deepEqual([groups,choices],[1,1]);
  const layout=mode==='layout'?'2':'1';
  const deliver=n=>receive({owner,kind:'update',sequence:String(n),
   frame:channelSnapshot({...raw,session:owner.session,layout,revision:String(n)}),status:channelHealth(1)});
  await deliver(1);await deliver(2);
  assert.deepEqual(acks,['1','2'],mode);
  const width=opening.windowPixels.width;
  assert.deepEqual(reports,mode==='confirmed'?[]:[[owner.session,layout,raw.rows.length,raw.cols,width*(mode==='scale'?2:1)]],mode);
  if(mode==='confirmed'){
   await deliver(3);
   assert.deepEqual(reports,[[owner.session,layout,raw.rows.length,raw.cols,width*2]],'a later DPI change still reaches the PTY');
  }
 }
});

test('a confirmed first plain grid checkpoints once and the painted grid remains authoritative',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 const painted={rows:raw.rows.length,cols:raw.cols};
 for(const mode of ['confirmed','resized','mismatch','retry','denied','protected']){
  const opening={...painted,rows:painted.rows+(mode==='resized'?1:0)};
  const previous={tabs:[{...plainLocalTab,title:'Retained',geometry:{rows:20,cols:84}}],active:0,split:false,panes:[]};
  const storage=layoutStorage(mode==='protected'?previous:null);
  const writes=[],sent=[],frames=[],resizes=[];
  let receive,attempts=0,rows=opening.rows;
  const save=storage.localStorage.setItem;
  storage.localStorage.setItem=(name,value)=>{
   writes.push(name);
   if(mode==='denied'||(name==='aether.workspace-tab-groups.v2'&&mode==='retry'&&++attempts===1))
    throw Error('storage full');
   save(name,value);
  };
  const h=harness(async(name,args)=>{
   if(name==='claim_startup_options')return {apply:true,start:true,noRestore:true,execute:false,mode:'terminal'};
   if(name==='open_shell'){
    assert.deepEqual({...args.initialGrid},opening);
    rows=painted.rows;
    return {...owner,initial_grid:mode==='mismatch'?{...opening,cols:opening.cols+1}:opening};
   }
   if(name==='resize_shell')resizes.push({rows:args.rows,cols:args.cols});
   if(name==='text_shell')sent.push(args.text);
   if(name==='subscribe_local_shell')receive=args.stream.onmessage;
   if(name==='ack_local_stream')frames.push('ack');
   return null;
  },undefined,undefined,()=>frames.push('paint'),storage,testChannel(),{initializeStartup,shellConfiguration,
   getComputedStyle:()=>({}),beginStartupTyping:()=>accepted=>accepted?'py':null});
  const view=h.el('#active-pane .viewport');
  view.offsetWidth=view.clientWidth=0;
  view.getBoundingClientRect=()=>({height:rows*CELL_HEIGHT,width:painted.cols*CELL_WIDTH});
  await tick();
  assert.deepEqual(resizes,['resized','mismatch'].includes(mode)?[painted]:[],mode);
  assert.deepEqual(sent,['py'],mode);
  if(mode==='confirmed'||mode==='resized'){
   assert.deepEqual(readWorkspaceTabGroups(storage)?.local.tabs[0].geometry,opening,mode);
   assert.equal(writes.filter(name=>name==='aether.local-shell-layout.v5').length,1,mode);
  }else assert.equal(readWorkspaceTabGroups(storage),null,mode);
  if(mode==='retry'){
   assert.equal(attempts,1);
   assert.deepEqual(readLocalShellLayout(storage)?.tabs,[plainLocalTab],'keep the small fallback checkpoint');
  }
  const before=writes.length;
  await receive({owner,kind:'update',sequence:'1',
   frame:channelSnapshot({...raw,session:owner.session,epoch:1,revision:'1'}),status:channelHealth(1)});
  assert.deepEqual(frames,['paint','ack'],mode);
  assert.deepEqual(sent,['py'],mode);
  if(mode==='confirmed')assert.equal(writes.length,before,'the first matching frame needs no further writes');
  if(mode==='protected'){
   assert.deepEqual(writes,[]);
   assert.deepEqual(readLocalShellLayout(storage)?.tabs,previous.tabs);
  }else if(mode!=='denied')assert.deepEqual(readWorkspaceTabGroups(storage)?.local.tabs[0].geometry,painted,mode);
 }
});

test('a failed correction of the confirmed opening grid retries on just the next active frame',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 // Number of ACKs already sent at each attempt to save a complete workspace.
 const cases={once:[0,0,3],persistent:[0,0,3],saved:[0,0,2],changed:[0,0,2],
  later:[0,2],protected:[],retired:[0,0],success:[0,0]};
 for(const [mode,expected] of Object.entries(cases)){
  const opening={rows:raw.rows.length+(mode==='later'?0:1),cols:raw.cols};
  const storage=layoutStorage(mode==='protected'?{tabs:[plainLocalTab],active:0,split:false}:null);
  const {getItem,setItem}=storage.localStorage;
  const attempts=[];
  let receive,reads=0,acks=0;
  storage.localStorage.getItem=name=>{reads++;return getItem(name);};
  storage.localStorage.setItem=(name,value)=>{
   if(name==='aether.workspace-tab-groups.v2'){
    attempts.push(acks);
    if(attempts.length>1&&mode!=='success'&&(mode==='persistent'||mode==='changed'||attempts.length===2))
     throw Error('storage full');
   }
   setItem(name,value);
  };
  const h=harness(async(name,args)=>{
   if(name==='claim_startup_options')return {apply:true,start:true,noRestore:true,execute:false,mode:'terminal'};
   if(name==='open_shell')return {...owner,initial_grid:opening};
   if(name==='subscribe_local_shell')receive=args.stream.onmessage;
   if(name==='ack_local_stream')acks++;
   return null;
  },undefined,undefined,undefined,storage,testChannel(),{initializeStartup,shellConfiguration,
   getComputedStyle:()=>({}),beginStartupTyping:()=>()=>''});
  const view=h.el('#active-pane .viewport');
  view.offsetWidth=view.clientWidth=0;
  view.getBoundingClientRect=()=>({height:opening.rows*CELL_HEIGHT,width:opening.cols*CELL_WIDTH});
  await tick();
  const deliver=(sequence,trim=0)=>receive({owner,kind:'update',sequence:String(sequence),status:channelHealth(1),
   frame:trim===null?null:channelSnapshot({...raw,session:owner.session,epoch:1,revision:sequence,
    layout:raw.layout+trim,rows:raw.rows.slice(0,raw.rows.length-trim)})});
  const saved=()=>readWorkspaceTabGroups(storage)?.local.tabs[0].geometry;
  await deliver(1);
  await deliver(2,null);
  if(mode!=='protected'&&mode!=='success')assert.deepEqual(saved(),opening,mode);
  if(mode==='retired'){
   await h.click('#detach');
   await deliver(3);
   assert.equal(acks,2);
   assert.deepEqual(attempts,expected,mode);
   continue;
  }
  if(mode==='saved')await h.click('#local-tab-mark');
  const trim=mode==='changed'||mode==='later'?1:0;
  await deliver(3,trim);
  const settled=reads;
  for(let n=4;n<=6;n++)await deliver(n,trim);
  assert.equal(acks,6,mode);
  assert.deepEqual(attempts,expected,mode);
  assert.equal(reads,settled,mode);
  if(mode!=='protected')assert.deepEqual(saved(),['persistent','changed','later'].includes(mode)?opening:
   {rows:raw.rows.length,cols:raw.cols},mode);
 }
});

test('the first plain startup submits one fitted grid before its Channel without waiting for resize',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const owner={session:'a'.repeat(32),epoch:1,generation:1};
 for(const mode of ['fit','confirmed','mismatch','off','unmeasurable','error','rejected']){
  const requests=[],sent=[],frames=[],resize=deferred();
  let receive,subscription;
  const h=harness(async(name,args)=>{
   if(name==='claim_startup_options')return {apply:true,start:true,noRestore:true,execute:false,mode:'terminal'};
   if(name==='open_shell'&&mode==='confirmed')return {...owner,initial_grid:{rows:21,cols:62}};
   if(name==='open_shell'&&mode==='mismatch')return {...owner,initial_grid:{rows:21,cols:61}};
   if(name==='open_shell')return owner;
   if(name==='text_shell')sent.push([args.epoch,args.text]);
   if(name==='resize_shell'){
    requests.push([name,args.epoch,args.rows,args.cols]);
    return resize.promise;
   }
   if(name==='subscribe_local_shell'){
    requests.push([name,args.owner.epoch]);
    subscription=args.owner;
    receive=args.stream.onmessage;
   }
   if(name==='ack_local_stream')frames.push('ack');
   return null;
  },undefined,undefined,()=>frames.push('paint'),{},testChannel(),{initializeStartup,shellConfiguration,
   getComputedStyle(){if(mode==='error')throw Error('no layout');return {};},
   beginStartupTyping:()=>accepted=>accepted?'py':null});
  const viewport=h.el('#active-pane .viewport');
  viewport.offsetWidth=viewport.clientWidth=0;
  viewport.getBoundingClientRect=()=>({height:21*CELL_HEIGHT,width:mode==='unmeasurable'?0:62*CELL_WIDTH});
  if(mode==='off')h.el('#fit-size').checked=false;
  await tick();
  const expected=['fit','mismatch','rejected'].includes(mode)?[['resize_shell',1,21,62]]:[];
  expected.push(['subscribe_local_shell',1]);
  assert.deepEqual(requests,expected,mode);
  assert.deepEqual({...subscription},owner,'the grid receipt is not an attachment field');
  if(mode==='confirmed')assert.deepEqual([h.el('#rows').value,h.el('#cols').value],['21','62']);
  assert.deepEqual(sent,[[1,'py']],'typing is independent of initial resize');
  await receive({owner,kind:'update',sequence:'1',
   frame:channelSnapshot({...raw,session:owner.session,revision:'1'}),status:channelHealth(1)});
  assert.deepEqual(frames,['paint','ack'],'first paint and receipt do not wait for resize');
  if(mode==='rejected')resize.reject(Error('no resize receipt'));
  else resize.resolve();
  await tick();
  assert.deepEqual(requests,expected,mode);
  assert.deepEqual(sent,[[1,'py']],'failed or late resize never replays the prefix');
 }
});

test('first shell keeps new typing and Enter behind the startup text receipt',async()=>{
 for(const accepted of [true,false]){
  const opening=deferred(),receipt=deferred(),sent=[];
  const h=harness(async(name,args)=>{
   if(name==='claim_startup_options')return {apply:true,start:true,noRestore:true,execute:false,mode:'terminal'};
   if(name==='open_shell')return opening.promise;
   if(name==='text_shell'){sent.push(args.text);return receipt.promise;}
   if(name==='text_strokes_shell'){
    for(const [down] of args.events)sent.push(down.text);
    return args.events.length;
   }
   if(name==='key_event_shell'){
    const {name:key,phase,text}=args.event;
    sent.push(key==='Enter'?phase+' Enter':text);
    return key==='Enter';
   }
   return null;
  },undefined,undefined,undefined,{},testChannel(),{initializeStartup,shellConfiguration,
   installIme(field,options){
    // The harness normally retains only one listener. Run startup capture
    // before the live IME/key listeners and respect its AbortSignal.
    field.addEventListener=(type,fn,{capture,signal}={})=>{
     const previous=field.handlers[type];
     field.handlers[type]=event=>{
      if(!capture)previous?.(event);
      if(!signal?.aborted)fn(event);
      if(capture)previous?.(event);
     };
    };
    return installIme(field,options);
   }});
  const field=h.el('#ime-input'),doc=h.el('#terminal-content').ownerDocument;
  doc.querySelector=selector=>selector==='dialog[open]'?null:h.el(selector);
  h.el('#paste-review').hidden=h.el('#codex-ide-panel').hidden=true;
  h.focus('body');
  field.focus=()=>h.focus('#ime-input');
  field.blur=()=>h.focus('body');
  const type=key=>{
   const code=key==='Enter'?'Enter':key===' '?'Space':key==='.'?'Period':key==='3'?'Digit3':'Key'+key.toUpperCase();
   const event={isTrusted:true,currentTarget:field,key,code,preventDefault(){this.defaultPrevented=true;}};
   field.handlers.keydown({...event});
   if(key!=='Enter')field.handlers.beforeinput({...event,inputType:'insertText',cancelable:true,data:key});
   field.handlers.keyup({...event});
  };
  await tick();
  assert.equal(doc.activeElement,field);
  const prefix='python3 p',suffix='.py abcde';
  for(const key of prefix)type(key);
  await tick();assert.deepEqual(sent,[]);
  opening.resolve(1);
  await tick();assert.deepEqual(sent,[prefix]);
  for(const key of suffix)type(key);
  type('Enter');
  await tick();assert.deepEqual(sent,[prefix],'no overtaking while the first text write is in flight');
  if(accepted)receipt.resolve();else receipt.reject(Error('uncertain startup write'));
  await tick();
  assert.deepEqual(sent,accepted?[prefix,...suffix,'press Enter','release Enter']:[prefix]);
  if(!accepted)assert.equal(h.el('#input').disabled,true);
 }
});

test('a startup prefix is sent through the acknowledged first local owner only',async()=>{
 for(const [epoch,generation] of [[1,1],[2,1],[1,2]]){
  const opening=deferred(),sent=[];
  let armed=false;
  const h=harness(async(name,args)=>{
   if(name==='claim_startup_options')return {apply:true,start:true,noRestore:true,execute:false,mode:'terminal'};
   if(name==='open_shell')return opening.promise;
   if(name==='text_shell')sent.push([args.epoch,args.text]);
   return null;
  },undefined,undefined,undefined,{},testChannel(),{initializeStartup,shellConfiguration,
   beginStartupTyping(){armed=true;return accepted=>accepted?'py':null;}});
  await tick();
  assert.equal(armed,true);
  assert.deepEqual(sent,[]);
  opening.resolve({session:'a'.repeat(32),epoch,generation});
  await tick();
  assert.deepEqual(sent,epoch===1&&generation===1?[[1,'py']]:[]);
  if(!sent.length)assert.match(h.el('#status').textContent,/No early input was sent/);
 }
});

test('only a fitted first plain startup hints the PTY grid and still refits a changed viewport',async()=>{
 for(const mode of ['fit','off','hidden','error','safe','execute','integrated','clamped']){
  const opening=deferred(),opens=[],resizes=[];
  const h=harness(async(name,args)=>{
   if(name==='claim_startup_options')return {apply:true,start:true,noRestore:true,
    execute:mode==='execute',safeMode:mode==='safe',mode:mode==='integrated'?'block':'terminal'};
   if(name==='open_shell'){opens.push(args);return opening.promise;}
   if(name==='resize_shell')resizes.push([args.rows,args.cols]);
   return null;
  },undefined,undefined,undefined,{},testChannel(),{
   initializeStartup,shellConfiguration,beginStartupTyping:()=>()=>null,
   backingGeometry:(rows,cols)=>backingGeometry(rows,cols,1.75),
   getComputedStyle(){if(mode==='error')throw Error('layout unavailable');return {paddingLeft:'4px'};},
  });
  const view=h.el('#active-pane .viewport');
  h.el('#fit-size').checked=mode!=='off';
  view.offsetWidth=view.clientWidth=0;
  view.getBoundingClientRect=()=>mode==='clamped'?{width:50000,height:50000}:
   {height:21*CELL_HEIGHT,width:mode==='hidden'?0:62*CELL_WIDTH+4};
  await tick();
  assert.equal(opens.length,1,mode);
  const hint=opens[0].initialGrid;
  const expected=mode==='fit'?[21,62]:mode==='clamped'?[128,256]:null;
  assert.deepEqual(hint?[hint.rows,hint.cols]:null,expected,mode);
  assert.equal(opens[0].confirmInitialGrid,expected?true:undefined,mode);
  const [rows,cols]=expected??[24,80];
  const pixels=backingGeometry(rows,cols,1.75);
  assert.equal(opens[0].windowPixels.width,pixels.width,mode);
  assert.equal(opens[0].windowPixels.height,pixels.height,mode);
  view.getBoundingClientRect=()=>({height:20*CELL_HEIGHT,width:59*CELL_WIDTH+4});
  opening.resolve(hint?{session:'a'.repeat(32),epoch:1,generation:1,initial_grid:hint}:1);
  await tick();
  if(mode==='fit'||mode==='hidden')assert.deepEqual(resizes,[[20,59]],mode);
 }
});

test('move pane to new tab keeps the active shell and leaves the other split private and pinned',async()=>{
 const {h,palette,press,switches}=await workspaceNavigation();
 const button=h.el('#pane-to-tab'),input=h.el('#input'),groups=()=>h.el('#workspace-group-tab-list').options;
 assert(button.hidden&&button.disabled);
 await h.click('#split-focused-columns');
 await h.click('#split-focused-rows');
 h.click('#workspace-group-pin');h.click('#workspace-group-mark');h.click('#workspace-group-private-title');
 assert.equal(groups().length,1);
 assert.equal(groups()[0].dataset.paneKey,'3');
 input.value='never submit';input.selectionStart=1;input.selectionEnd=4;
 palette.setShortcuts([{action:'pane:move_to_tab',key:'f8',display:'F8'}]);
 assert(!button.hidden&&!button.disabled);
 await h.click('#maximize-active-pane');
 assert(button.hidden&&button.disabled);
 assert(!await press('F8','F8',{}));
 assert.equal(groups().length,1);
 await h.click('#maximize-active-pane');
 assert(await press('F8','F8',{}));
 assert.deepEqual(switches,[2,3],'no new PTY or tab activation');
 assert.equal(groups().length,2);
 assert(groups().every(row=>row.dataset.pinned==='true'&&/Private tab/.test(row.textContent)));
 const source=groups().find(row=>row.dataset.split==='true');
 const moved=groups().find(row=>row.getAttribute('aria-current')==='true');
 assert.equal(source.dataset.marked,'true');
 assert.equal(moved.dataset.paneKey,'3');
 assert.equal(moved.dataset.split,'false');
 assert.equal(moved.dataset.marked,'false');
 assert.deepEqual([input.value,input.selectionStart,input.selectionEnd],['never submit',1,4]);
 assert(button.hidden&&button.disabled);
 await source.handlers.click();await tick();
 assert.equal(groups().find(row=>row.getAttribute('aria-current')==='true').dataset.split,'true');
 assert(!button.hidden);
 await press('2','Digit2',{ctrlKey:true});
 assert.equal(input.value,'never submit');
});

for(const preserved of ['title','pin','mark'])test('a new split after moving a pane leaves the original tab with its '+preserved,async()=>{
 const {h,switches}=await workspaceNavigation();
 await h.click('#new-local-tab');await h.click('#split-local');
 const tabs=()=>h.el('#workspace-group-tab-list').options;
 const id=tabs()[0].dataset.groupId;
 if(preserved==='title'){
   const rename=h.el('#workspace-group-rename');rename.elements={title:{value:'',focus(){}}};
   h.click('#workspace-group-rename-open');rename.elements.title.value='Logs';rename.handlers.submit({preventDefault(){}});
 }else h.click('#workspace-group-'+preserved);
 await h.click('#pane-to-tab');
 await h.click('#split-local');
 const original=tabs().find(tab=>tab.dataset.groupId===id);
 assert.equal(original.dataset.split,'false');
 if(preserved==='title')assert.match(original.textContent,/Logs/);
 else assert.equal(original.dataset[preserved==='pin'?'pinned':'marked'],'true');
 assert.equal(tabs().length,2);
 assert.deepEqual(switches,[2,3]);
});

for(const failures of [1,2])test('moving one of two panes rolls back after '+failures+' refused observer updates',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const own=epoch=>({epoch,session:String(epoch).repeat(32),generation:1});
 let refuse=0;
 const h=harness(async(name,args)=>{
   if(name==='open_shell')return own(1);
   if(name==='activate_local_tab')return {Ok:{owner:own(2),frame:channelSnapshot({...raw,session:own(2).session,epoch:2}),input_allowed:true}};
   if(name==='set_local_observer'&&refuse){refuse--;throw Error('observer refused');}
   return null;
 },undefined,undefined,undefined,{},testChannel());
 h.el('#paste-review').hidden=true;
 await h.click('#open');await h.click('#new-local-tab');await h.click('#split-local');
 const root=h.el('#terminal-panes'),before=root.dataset.split;
 h.el('#input').value='kept draft';
 refuse=failures;
 await h.click('#pane-to-tab');
 assert.match(h.el('#status').textContent,/original split was kept/);
 assert.equal(h.el('#status').textContent.includes('preview could not resume'),failures===2);
 assert.equal(root.dataset.split,before);
 assert.equal(h.el('#workspace-group-tab-list').options.length,1);
 assert.equal(h.el('#input').value,'kept draft');
 await h.click('#pane-to-tab');
 assert.equal(h.el('#workspace-group-tab-list').options.length,2);
 assert(h.el('#peer-pane').hidden);
 assert.equal(h.el('#input').value,'kept draft');
});

test('pane layout presets keep the writer, restore exact shares and stay local to a tab',async()=>{
 const {h,press,palette,switches}=await workspaceNavigation();
 const root=h.el('#terminal-panes'),menu=h.el('#pane-menu'),balance=h.el('#split-balance');
 const controls=()=>{menu.open=true;menu.handlers.toggle();};
 const layout=id=>h.click('#pane-layout-'+id);
 const registry=fs.readFileSync(new URL('../src-tauri/src/shortcut_actions.txt',import.meta.url),'utf8').split('\n');
 for(const preset of ['grid','columns','rows','main_left','main_top','previous']){
   assert(registry.includes('pane:layout_'+preset));
   assert(palette.shortcuts().some(action=>action.id==='pane:layout_'+preset));
 }
 assert(h.el('#pane-layouts').hidden);
 await h.click('#new-local-tab');await h.click('#split-local');
 balance.value='63';balance.handlers.input();balance.handlers.change();
 h.el('#input').value='draft A';
 controls();
 assert(!h.el('#pane-layouts').hidden);
 assert(h.el('#pane-layout-previous').disabled);
 assert(!h.el('#pane-layout-rows').disabled);
 const original=root.dataset.split;
 await layout('rows');
 assert(!menu.open);
 assert.equal(root.dataset.split,'bottom');
 assert.equal(balance.value,'50');
 assert.equal(h.el('#input').value,'draft A');
 controls();
 assert.equal(h.el('#pane-layout-rows').getAttribute('aria-pressed'),'true');
 assert(h.el('#pane-layout-rows').disabled);
 assert(!h.el('#pane-layout-previous').disabled);
 await layout('previous');
 assert.equal(root.dataset.split,original);
 assert.equal(balance.value,'63');
 assert.deepEqual(switches,[2]);
 palette.setShortcuts([{key:'f8',display:'F8',action:'pane:layout_previous'}]);
 assert.equal(h.el('#pane-layout-previous').getAttribute('aria-keyshortcuts'),'F8');
 await press('F8','F8',{});
 assert.equal(root.dataset.split,'bottom');
 await h.click('#new-local-tab');await h.click('#new-local-tab');await h.click('#split-local');
 controls();assert(h.el('#pane-layout-previous').disabled);
 await layout('main_top');
 assert.equal(root.dataset.split,'top');
 assert.equal(balance.value,'60');
 await press('1','Digit1',{ctrlKey:true});
 assert.equal(root.dataset.split,'bottom');
 await press('F8','F8',{});
 assert.equal(root.dataset.split,original);
 assert.equal(balance.value,'63');
 assert.deepEqual(switches,[2,3,4,2]);
});

test('fixed three-pane preview can change to nested rows and return with the original two ratios',async()=>{
 const {h,switches}=await workspaceNavigation({localStorage:{getItem:key=>key==='aether.preview-three-panes'?'1':null}});
 await h.click('#new-local-tab');await h.click('#new-local-tab');await h.click('#split-three-local');
 const root=h.el('#terminal-panes'),balance=h.el('#split-balance'),stack=h.el('#split-stack-balance');
 assert.equal(root.dataset.triple,'true');
 balance.value='61';balance.handlers.input();
 stack.value='37';stack.handlers.input();
 await h.click('#pane-layout-rows');
 assert.equal(root.dataset.triple,'');
 assert.equal(root.dataset.nested,'true');
 assert.equal(h.el('#split-stack-control').hidden,true);
 assert.equal(h.el('#active-pane').style['--pane-width'],'100%');
 await h.click('#pane-layout-previous');
 assert.equal(root.dataset.triple,'true');
 assert.equal(root.dataset.nested,'');
 assert.equal(balance.value,'61');
 assert.equal(stack.value,'37');
 assert.deepEqual(switches,[2,3]);
});

test('failed observer sync rolls back the axis and does not replace the last successful layout',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const own=epoch=>({epoch,session:String(epoch).repeat(32),generation:1});
 let refuse=false;
 const h=harness(async(name,args)=>{
   if(name==='open_shell')return own(1);
   if(name==='activate_local_tab')return {Ok:{owner:own(2),frame:channelSnapshot({...raw,session:own(2).session,epoch:2}),input_allowed:true}};
   if(name==='set_local_observer'&&refuse){refuse=false;throw Error('observer refused');}
   return null;
 },undefined,undefined,undefined,{},testChannel());
 await h.click('#open');await h.click('#new-local-tab');await h.click('#split-local');
 const root=h.el('#terminal-panes'),before=root.dataset.split;
 await h.click('#pane-layout-rows');
 assert.equal(root.dataset.split,'bottom');
 refuse=true;
 await h.click('#pane-layout-main_left');
 assert.equal(root.dataset.split,'bottom');
 assert.equal(h.el('#split-balance').value,'50');
 assert.match(h.el('#status').textContent,/observer refused/);
 await h.click('#pane-layout-previous');
 assert.equal(root.dataset.split,before);
});

test('changing membership retires Previous and maximized panes reject layout actions',async()=>{
 const {h,switches}=await workspaceNavigation();
 await h.click('#split-focused-columns');
 await h.click('#split-focused-rows');
 await h.click('#pane-layout-main_left');
 const active=h.el('#active-pane'),root=h.el('#terminal-panes');
 assert.equal(active.style['--pane-width'],'60%');
 await h.click('#maximize-active-pane');
 assert.equal(root.dataset.maximized,'true');
 assert(h.el('#pane-layouts').hidden);
 await h.click('#pane-layout-main_top');
 await h.click('#maximize-active-pane');
 assert.equal(active.style['--pane-width'],'60%');
 await h.click('#split-focused-columns');
 const menu=h.el('#pane-menu');menu.open=true;menu.handlers.toggle();
 assert(h.el('#pane-layout-previous').disabled);
 await h.click('#pane-layout-grid');
 assert.equal(active.style['--pane-width'],'50%');
 assert.equal(active.style['--pane-height'],'50%');
 assert.deepEqual(switches,[2,3,4]);
});

async function threePanePresetHarness(parkSsh=false){
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const local=epoch=>({session:String(epoch).repeat(32),epoch,generation:1});
 const remote={session:'a'.repeat(32),epoch:1,generation:1},viewId='b'.repeat(32);
 const calls=[];
 let next=1,generation=1,refuse=false;
 const h=harness(async(name,args)=>{
  calls.push([name,args]);
  if(name==='open_shell')return local(1);
  if(name==='activate_local_tab'){
   const owner={...local(args.targetEpoch??++next),generation:++generation};
   return {Ok:{owner,frame:channelSnapshot({...raw,session:owner.session,epoch:owner.epoch}),input_allowed:true}};
  }
  if(name==='set_local_observers'&&refuse){refuse=false;throw Error('preview update refused');}
  if(name==='ssh_terminal'){
   const {action}=args;
   if(action.operation==='open_view')return {view_id:viewId,response:{owner:remote}};
   if(action.operation==='view')return {view_id:viewId,response:null};
   if(action.command?.kind==='status')return channelHealth(remote.epoch);
  }
  return null;
 },undefined,undefined,undefined,{},testChannel(),{
  localStorage:{getItem:key=>key==='aether.preview-three-panes'?'1':null},
 });
 await h.click('#open');
 if(parkSsh){
  h.el('#ssh-terminal-host').value='parked-host';
  await h.submitSsh();await tick();
  await h.click('#return-to-local-view');await tick();
 }
 await h.click('#new-local-tab');await h.click('#new-local-tab');
 return {h,calls,viewId,remote,refuseNext(){refuse=true;}};
}

for(const reason of ['Previous','observer rollback']){
 test('three-pane '+reason+' keeps the original split after leaving preview',async()=>{
  const {h,calls,refuseNext}=await threePanePresetHarness();
  const root=h.el('#terminal-panes'),balance=h.el('#split-balance');
  await h.click('#split-local');
  balance.value='63';balance.handlers.input();balance.handlers.change();
  const split=root.dataset.split;
  const lastPeer=()=>calls.findLast(([name])=>name==='set_local_observer')?.[1].observer?.epoch;
  const peer=lastPeer();
  assert(split&&peer);
  await h.click('#split-three-local');
  assert.equal(root.dataset.triple,'true');
  if(reason==='observer rollback')refuseNext();
  await h.click('#pane-layout-rows');
  if(reason==='Previous'){
   assert.equal(root.dataset.nested,'true');
   await h.click('#pane-layout-previous');
  }else assert.match(h.el('#status').textContent,/preview update refused/);
  assert.equal(root.dataset.triple,'true');
  await h.click('#split-three-local');
  assert.equal(root.dataset.triple,'');
  assert.equal(root.dataset.split,split);
  assert.equal(balance.value,'63');
  assert.equal(lastPeer(),peer);
  assert.equal(calls.filter(([name])=>name==='activate_local_tab').length,2);
 });
}

test('adding a parked SSH pane retires the fixed three-pane controls without switching writers',async()=>{
 const {h,calls,viewId,remote}=await threePanePresetHarness(true);
 const root=h.el('#terminal-panes'),toggle=h.el('#split-three-local');
 await h.click('#split-three-local');
 assert.equal(root.dataset.triple,'true');
 assert.equal(toggle.getAttribute('aria-pressed'),'true');
 const select=h.el('#split-pane-source');
 const ssh=select.options.find(option=>Number(option.value)>0xffffffff);
 assert(ssh&&!select.disabled);
 select.value=ssh.value;
 calls.length=0;
 await h.click('#split-tab-columns');await tick();
 assert.equal(root.dataset.nested,'true');
 assert.equal(root.dataset.triple,'');
 assert.equal(h.el('#active-pane').dataset.slot,'');
 assert(toggle.hidden&&toggle.disabled);
 assert.equal(toggle.getAttribute('aria-pressed'),'false');
 const observed=calls.find(([name,args])=>name==='ssh_terminal'&&args.action.operation==='observe_view');
 assert.equal(observed?.[1].action.view_id,viewId);
 assert.deepEqual(observed[1].action.owner,remote);
 assert(!calls.some(([name,args])=>name==='activate_local_tab'||name==='ssh_terminal'&&args.action.operation==='view'));
});

function paneMapControls(h){
 const dialog=h.el('#pane-map'),rows=()=>h.el('#pane-map-grid').options;
 return {dialog,rows,open:()=>h.click('#pane-map-open'),
  key:(key,code,extra={})=>dialog.handlers.keydown({key,code,preventDefault(){this.defaultPrevented=true;},...extra})};
}

test('pane map takes a number only from a visible split and holds repeats away from the destination',async()=>{
 const {h,press,switches,palette}=await workspaceNavigation();
 const map=paneMapControls(h);
 const open=()=>press('m','KeyM',{ctrlKey:true,altKey:true});
 assert.equal(await open(),undefined);
 assert(!map.dialog.open);
 await h.click('#new-local-tab');await h.click('#split-local');
 assert(await open());
 assert(map.dialog.open);
 assert.equal(map.rows().length,2);
 assert.equal(map.rows()[1].getAttribute('aria-current'),'true');
 map.key('3','Digit3');
 map.key('1','Digit1',{isComposing:true});
 assert(map.dialog.open);
 await map.key('1','Digit1');
 assert(!map.dialog.open);
 assert.deepEqual(switches,[2,1]);
 assert(await press('1','Digit1',{repeat:true}));
 h.keyup({key:'1',code:'Digit1'});
 assert(!await press('1','Digit1',{}));
 palette.setShortcuts([{action:'pane:map',key:'f8',display:'F8'}]);
 assert(await press('F8','F8',{}));
 assert(map.dialog.open);
 map.key('Escape','Escape');
 assert(!map.dialog.open);
 assert.deepEqual(switches,[2,1]);
});

test('pane map swaps a chosen nonadjacent pane in a three-pane preview, preserving draft and ratios',async()=>{
 const {h,calls,refuseNext}=await threePanePresetHarness();
 await h.click('#split-three-local');
 const heading=h.el('#active-pane'),balance=h.el('#split-balance'),stack=h.el('#split-stack-balance');
 balance.value='61';balance.handlers.input();
 stack.value='37';stack.handlers.input();
 h.el('#input').value='not submitted';
 const map=paneMapControls(h);
 calls.length=0;
 await map.open();
 assert.equal(heading.dataset.slot,'2');
 assert.equal(map.rows().length,3);
 await map.key('@','Digit2',{shiftKey:true});
 assert(!map.dialog.open);
 assert.equal(heading.dataset.slot,'1');
 assert.equal(balance.value,'61');
 assert.equal(stack.value,'37');
 assert.equal(h.el('#input').value,'not submitted');
 await map.open();
 await h.click('#pane-map-swap');
 assert.equal(map.dialog.dataset.swap,'true');
 refuseNext();
 await map.rows()[0].handlers.click({});
 assert.equal(heading.dataset.slot,'1');
 assert.match(h.el('#status').textContent,/preview update refused/);
 assert(!calls.some(([name])=>name==='activate_local_tab'||name==='key_event_shell'));
});

test('pane map discards stale nodes on layout, visibility and membership changes',async()=>{
 const {h,switches}=await workspaceNavigation();
 await h.click('#new-local-tab');await h.click('#split-local');
 const map=paneMapControls(h);
 await map.open();
 const stale=map.rows()[0];
 await h.click('#pane-layout-rows');
 assert(!map.dialog.open);
 await map.open();
 stale.handlers.click({});
 assert(map.dialog.open);
 h.visibility(true);
 assert(!map.dialog.open);
 assert.equal(map.rows().length,0);
 h.visibility(false);
 await map.open();
 await h.click('#split-focused-columns');
 assert(!map.dialog.open);
 await map.open();
 assert.equal(map.rows().length,3);
 stale.handlers.click({});
 assert.deepEqual(switches,[2,3]);
 map.key('Escape','Escape');
 await h.click('#maximize-active-pane');
 await map.open();
 assert(!map.dialog.open);
});

test('pane map honors private labels and can swap a mixed SSH peer without switching writers',async()=>{
 const {h,calls}=await threePanePresetHarness(true);
 await h.click('#split-three-local');
 const select=h.el('#split-pane-source');
 select.value=select.options.find(option=>Number(option.value)>0xffffffff).value;
 await h.click('#split-tab-columns');await tick();
 await h.click('#workspace-group-private-title');
 const map=paneMapControls(h);
 await map.open();
 assert.equal(map.rows().length,4);
 assert.deepEqual(map.rows().map(button=>button.title).join(','),'Private pane 1,Private pane 2,Private pane 3,Private pane 4');
 calls.length=0;
 await map.rows()[3].handlers.click({shiftKey:true});
 assert(!map.dialog.open);
 await map.open();
 assert.equal(map.rows()[3].getAttribute('aria-current'),'true');
 assert(!calls.some(([name,args])=>name==='activate_local_tab'||name==='ssh_terminal'&&args.action.operation==='view'));
});

test('pane map arrow navigation follows geometry and falls back to a list for tiny panes',async()=>{
 const {h,switches}=await workspaceNavigation();
 await h.click('#new-local-tab');await h.click('#split-local');
 const map=paneMapControls(h);
 h.el('#peer-pane').getBoundingClientRect=()=>({left:0,top:80,width:42,height:100});
 await map.open();
 assert.equal(map.dialog.dataset.compact,'true');
 let selected;
 const [first,second]=map.rows();
 for(const button of [first,second])button.focus=()=>{selected=button;};
 map.key('ArrowLeft','ArrowLeft',{target:second});
 assert.equal(selected,first);
 map.key('End','Numpad1',{target:first});
 assert.equal(selected,second);
 map.key('Home','Home',{target:second});
 assert.equal(selected,first);
 assert(map.dialog.open);
 await map.key('Enter','Enter',{target:first});
 assert.deepEqual(switches,[2,1]);
 assert(!map.dialog.open);
});

for(const workspace of [false,true]){
test(`a delayed close of marked ${workspace?'tabs':'panes'} protects new input only in the affected terminal`,async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 for(const action of ['draft','compose','undo','submit','key','ime','paste','error','late error','modifier','other']){
  const ready=deferred(),token='aabbccdd-1122-4433-8222-aabbccddeeff',decisions=[];
  let targets;
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return {epoch:1,generation:1,session:'a'.repeat(32)};
   if(name==='activate_local_tab'){
    const owner={epoch:2,generation:1,session:'b'.repeat(32)};
    return {Ok:{owner,frame:{...raw,epoch:2,session:owner.session},input_allowed:true}};
   }
   if(name==='resolve_close_local_panes')return args.owners;
   if(name===(workspace?'prepare_workspace_group_close':'prepare_close_local_panes')){
    targets=args.targets??args.owners;
    await ready.promise;
    if(action==='late error')throw Error('Old inspection failed');
    return {token,targets,requires_confirmation:false,work:targets.map(t=>({
     owner:t.owner??t,description:'Idle',reason:'idle',requires_confirmation:false}))};
   }
   if(name===(workspace?'cancel_workspace_group_close':'cancel_close_local_panes')){
    assert.equal(args.token,token);decisions.push('cancel');
   }
   if(name===(workspace?'commit_workspace_group_close':'commit_close_local_panes')){
    decisions.push('commit');
    return {closed:targets,failures:[],cleanup_pending:[],warnings:[]};
   }
   if(name==='write_shell')return args.bytes.length;
   if(name==='read_terminal_paste')return {kind:'text',text:'example'};
   return null;
  });
  await h.click('#open');
  h.click(workspace?'#workspace-group-mark':'#local-tab-mark');
  if(action==='other')await h.click('#new-local-tab');
  const line=h.el('#input'),ime=h.el('#ime-input'),canvas=h.el('canvas'),status=h.el('#status');
  line.value='before';
  const closing=h.click(workspace?'#workspace-group-close-marked':'#local-tab-close-marked');
  await tick();assert.equal(targets.length,1);
  if(action==='error')status.textContent='A newer error';
  if(['draft','undo','error','late error','other'].includes(action)){
   h.focus('#input');line.value='after';line.handlers.input({});
   if(action==='undo'){line.value='before';line.handlers.input({inputType:'historyUndo'});}
   if(action==='late error')status.textContent='A newer error';
  }
  if(action==='compose')line.handlers.compositionstart({});
  if(action==='submit')await h.submit();
  if(action==='ime'){ime.handlers.compositionstart({});ime.handlers.compositionend({data:''});}
  if(['key','paste','modifier','other'].includes(action)){
   const [key,code]=action==='paste'?['v','KeyV']:action==='modifier'?['Control','ControlLeft']:['x','KeyX'];
   canvas.handlers.keydown({key,code,ctrlKey:action==='paste',currentTarget:canvas,preventDefault(){}});
   canvas.handlers.keyup({key,code});
  }
  await tick();ready.resolve();await closing;
  const keep=action!=='other'&&action!=='modifier';
  assert.deepEqual(decisions,action==='late error'?[]:[keep?'cancel':'commit'],action);
  if(keep||action==='other'){
   assert.equal(line.disabled,false);
   assert.equal(line.value,['draft','error','late error','other'].includes(action)?'after':action==='submit'?'':'before');
  }
  if(action.endsWith('error'))assert.equal(status.textContent,'A newer error');
  else if(keep)assert.match(status.textContent,/Close cancel.*input/i);
 }
});
}

for(const workspace of [false,true]){
test(`partial close of marked ${workspace?'tabs':'panes'} reports exact pane counts and leaves the surviving writer usable`,async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 for(const failed of [1,2])for(const focus of ['body','#history-find-query','retry','poll','readonly']){
  if(failed===2&&['retry','poll','readonly'].includes(focus))continue;
  const storage=layoutStorage(null),owners=new Map(),sent=[];
  let next=0,generation=0,revision=raw.revision,prepared,restores=0,retry=focus==='retry';
  const attached=epoch=>({session:epoch.toString(16).padStart(32,'0'),epoch,generation:++generation});
  const frame=owner=>({...raw,session:owner.session,epoch:owner.epoch,revision:++revision});
  const h=harness(async(name,args)=>{
   if(name==='open_shell'){const owner=attached(++next);owners.set(next,owner);return owner;}
   if(name==='activate_local_tab'){
    if(args.targetEpoch===1){
     if(retry){retry=false;return {Err:'Failed to select parked shell.'};}
     if(focus==='#history-find-query')h.focus(focus);
    }
    const owner=attached(args.targetEpoch??++next);owners.set(owner.epoch,owner);
    return {Ok:{owner,frame:frame(owner),input_allowed:!prepared||focus!=='readonly'}};
   }
   if(name==='poll_shell'&&prepared&&focus==='poll')throw Error('First frame unavailable');
   if(name==='poll_shell'||name==='observe_local_shell')return frame(owners.get(args.epoch));
   if(name==='ack_shell')return null;
   if(name==='resolve_close_local_panes')return args.owners;
   if(name===(workspace?'prepare_workspace_group_close':'prepare_close_local_panes')){
    prepared=args.targets??args.owners;
    return {token:'aabbccdd-1122-4433-8222-aabbccddeeff',targets:prepared,
     work:prepared.map(t=>({owner:t.owner??t,reason:'idle',requires_confirmation:false,description:'The interactive shell is idle.'})),requires_confirmation:false};
   }
   if(name===(workspace?'commit_workspace_group_close':'commit_close_local_panes')){
    h.focus(failed===2?focus:'body');
    const item=prepared.find(t=>(t.owner??t).epoch===failed);
    const error='Terminal work changed during close. Review this pane again.';
    return {closed:prepared.filter(t=>t!==item),failures:[workspace?{target:item,error}:{owner:item,error}],
     cleanup_pending:[],warnings:[]};
   }
   if(name==='write_shell'){sent.push(args.epoch);return args.bytes.length;}
   throw Error(name);
  },undefined,undefined,undefined,storage);
  await h.click('#open');h.click('#local-tab-mark');h.el('#input').value='draft 1';
  await h.click('#new-local-tab');h.click('#local-tab-mark');h.el('#input').value='draft 2';
  await h.click('#split-local');h.click('#workspace-group-mark');
  h.el('#ime-input').focus=()=>{restores++;h.focus('#ime-input');};
  const button=workspace?'#workspace-group-close-marked':'#local-tab-close-marked';
  h.focus(button);await h.click(button);await tick();
  const status=h.el('#status').textContent;
  assert(status.startsWith(workspace?'Closed 1 of 2 panes. 1 still open.':'Closed 1 of 2 marked panes. 1 still open.'),status);
  assert.match(status,/Terminal work changed/);
  if(focus==='poll'||focus==='readonly'){
   assert.match(status,focus==='poll'?/Output paused. Use Recover output snapshot/:/selected pane is read-only/);
   assert.equal(h.el('#input').disabled,true);assert.equal(h.el('#input').value,'draft 1');assert.deepEqual(sent,[]);
   continue;
  }
  assert.equal(restores,focus==='body'?1:0);
  const tabs=h.el('#local-tab-list').options;
  assert.equal(tabs.length,1);assert.equal(tabs[0].dataset.epoch,String(failed));assert.match(tabs[0].textContent,/★/);
  assert.equal(readWorkspaceTabGroups(storage).groups[0].metadata.marked,true);
  if(focus==='retry'){
   assert.match(status,/Select a remaining pane/);
   tabs[0].handlers.click();await tick();
  }
  assert.equal(h.el('#input').value,'draft '+failed);assert.equal(h.el('#input').disabled,false);
  assert.equal(h.el(button).disabled,false);
  if(focus==='body'){
   await h.click(button);
   assert.match(h.el('#status').textContent,workspace?/^Closed 0 of 1 pane\./:/^Closed 0 of 1 marked pane\./);
  }
  await h.submit();assert.deepEqual(sent,[failed]);
 }
});
}

for(const workspace of [false,true]){
test(`marked ${workspace?'tabs':'panes'} reject unsafe close receipts and distinguish private tabs during review`,async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let epoch=0,cancels=0,commits=0;
 const owner=()=>({epoch:++epoch,generation:1,session:String(epoch).repeat(32)});
 const token='aabbccdd-1122-4433-8222-aabbccddeeff';
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return owner();
  if(name==='activate_local_tab'){
   const next=owner();
   return {Ok:{owner:next,frame:{...raw,epoch:next.epoch,session:next.session},input_allowed:true}};
  }
  if(name==='poll_shell'||name==='ack_shell')return null;
  if(name==='resolve_close_local_panes')return args.owners;
  if(name===(workspace?'prepare_workspace_group_close':'prepare_close_local_panes')){
   const targets=args.targets??args.owners;
   // The first receipt falsely claims that a foreground job needs no confirmation.
   const requires_confirmation=cancels>0;
   return {token,targets,requires_confirmation,work:targets.map(t=>({owner:t.owner??t,
    reason:'foreground_job',description:'A foreground process is still running.',requires_confirmation}))};
  }
  if(name===(workspace?'cancel_workspace_group_close':'cancel_close_local_panes')){
   assert.equal(args.token,token);cancels++;return null;
  }
  if(name.startsWith('commit_'))commits++;
  throw Error(name);
 });
 const button=workspace?'#workspace-group-close-marked':'#local-tab-close-marked';
 for(const i of [1,2]){
  await h.click(i===1?'#open':'#new-local-tab');
  h.click(workspace?'#workspace-group-mark':'#local-tab-mark');
  for(const prefix of ['local-tab','workspace-group']){
   const rename=h.el('#'+prefix+'-rename');rename.elements={title:{value:'',focus(){}}};
   h.click('#'+prefix+'-rename-open');rename.elements.title.value='Secret '+prefix+i;rename.handlers.submit({preventDefault(){}});
  }
  h.click('#workspace-group-private-title');
 }
 h.el('#input').value='Keep this draft';
 await h.click(button);
 assert.equal(cancels,1);assert.equal(commits,0);
 assert.match(h.el('#status').textContent,/No approval was applied/);
 const pending=h.click(button);await tick();
 const modal=h.el('#terminal-close-review');assert.equal(modal.open,true);
 const rows=h.el('#terminal-close-detail').options[1].children;
 assert.equal(rows.length,2);
 for(const [i,row] of rows.entries()){
  const [body,state]=row.children;
  const [location,label,detail]=body.children;
  assert.equal(location.textContent,'Local');
  assert.equal(location.children[0].textContent,' · Private tab '+(i+1));
  assert.equal(label.textContent,'Private pane 1');
  assert.equal(detail.textContent,' — A foreground process is still running.');
  assert.equal(state.textContent,'Review');
 }
 h.click('#terminal-close-cancel');await pending;
 assert.equal(modal.open,false);assert.equal(cancels,2);assert.equal(commits,0);
 assert.equal(h.el('#input').value,'Keep this draft');assert.equal(h.el(button).disabled,false);
});

test(`closing marked ${workspace?'tabs':'panes'} preserves counts and conceals private titles even after removal`,async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 let epoch=0,targets;
 const owner=()=>({epoch:++epoch,generation:1,session:String(epoch).repeat(32)});
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return owner();
  if(name==='activate_local_tab'){
   const next=owner();
   return {Ok:{owner:next,frame:{...raw,epoch:next.epoch,session:next.session},input_allowed:true}};
  }
  if(name==='poll_shell'||name==='ack_shell')return null;
  if(name==='resolve_close_local_panes')return args.owners;
  if(name===(workspace?'prepare_workspace_group_close':'prepare_close_local_panes')){
   targets=args.targets??args.owners;
   return {token:'aabbccdd-1122-4433-8222-aabbccddeeff',targets,requires_confirmation:false,
    work:targets.map(t=>({owner:t.owner??t,reason:'idle',requires_confirmation:false,description:'The interactive shell is idle.'}))};
  }
  if(name===(workspace?'commit_workspace_group_close':'commit_close_local_panes')){
   const failure=(item,error)=>workspace?{target:item,error}:{owner:item,error};
   if(targets.length===2)return {closed:[],warnings:[],cleanup_pending:[],
    failures:targets.map(item=>failure(item,'Do not reveal this detail'))};
   return {closed:targets.slice(0,2),cleanup_pending:[],failures:[failure(targets[2],'Unexpected ſECRETPANE status')],
    warnings:workspace?[failure(targets[1],'Cleanup failed on SecretPane')]:[]};
  }
  throw Error(name);
 });
 const mark=()=>h.click(workspace?'#workspace-group-mark':'#local-tab-mark');
 const button=workspace?'#workspace-group-close-marked':'#local-tab-close-marked';
 await h.click('#open');mark();
 for(const [prefix,title] of [['local-tab','SecretPane'],['workspace-group','2']]){
  const rename=h.el('#'+prefix+'-rename');rename.elements={title:{value:'',focus(){}}};
  h.click('#'+prefix+'-rename-open');rename.elements.title.value=title;rename.handlers.submit({preventDefault(){}});
 }
 h.click('#workspace-group-private-title');
 await h.click('#new-local-tab');mark();await h.click(button);
 const status=()=>h.el('#status').textContent;
 assert.match(status(),/^Closed 0 of 2 (marked )?panes\. 2 still open\. Close details hidden for privacy\./);
 assert.doesNotMatch(status(),/reveal/);
 await h.click('#new-local-tab');mark();await h.click(button);
 assert.match(status(),/^Closed 2 of 3 (marked )?panes\. 1 still open\./);
 assert.match(status(),/Close details hidden for privacy/);
 assert.doesNotMatch(status(),/secretpane|Private pane close/iu);
 if(workspace)assert.match(status(),/2 workspace tabs closed\. .*Saved state cleanup needs attention/);
});
}

test('an unconfirmed SSH close never claims the remote shell is still open, including mixed failures',async()=>{
 const local={session:'a'.repeat(32),epoch:1,generation:1},remote={...local,session:'b'.repeat(32)};
 const id='c'.repeat(32);
 let targets,attempt=0;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return local;
  if(name==='poll_shell'||name==='park_local_tab_for_ssh')return null;
  if(name==='ssh_terminal'){
   const action=args.action;
   if(action.operation==='open_view')return {view_id:id,response:{owner:remote}};
   if(action.operation==='request')return action.command.kind==='status'?channelHealth(1):null;
  }
  if(name==='prepare_workspace_group_close'){
   targets=args.targets;
   return {token:'aabbccdd-1122-4433-8222-aabbccddeeff',targets,requires_confirmation:false,
    work:targets.map(t=>({owner:t.owner,reason:'idle',requires_confirmation:false,description:'The interactive shell is idle.'}))};
  }
  if(name==='commit_workspace_group_close'){
   const closed=attempt++?targets.filter(t=>t.kind==='local'):[];
   return {closed,failures:targets.filter(t=>!closed.includes(t)).map(target=>({target,error:'Missing receipt.'})),
    cleanup_pending:[],warnings:[]};
  }
  throw Error(name);
 });
 await h.click('#open');h.click('#workspace-group-mark');
 h.el('#ssh-terminal-host').value='mixed-host';await h.submitSsh();await tick();
 h.click('#workspace-group-mark');
 await h.click('#workspace-group-close-marked');
 assert.match(h.el('#status').textContent,/Closed 0 of 2 panes\. 2 closures unconfirmed\./);
 await h.click('#workspace-group-close-marked');
 assert.match(h.el('#status').textContent,/Closed 1 of 2 panes\. 1 closure unconfirmed\. 1 workspace tab closed\./);
});

test('copy current directory follows active ownership and refuses a private tab',async()=>{
 const raw=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const copies=[];let actions;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return raw.epoch;
  if(name==='poll_shell')return raw;
  if(name==='local_shell_working_directories')return args.tabs.map(tab=>({...tab,cwd:'/work/active directory'}));
  if(name==='copy_terminal_text')copies.push(args.text);
  return null;
 },undefined,undefined,undefined,{},undefined,{
  installTerminalShell(document,options){actions=options.actions;return installTerminalShell(document,options);},
 });
 await h.click('#open');
 const action=actions.find(row=>row.id==='edit:copy_directory');
 assert.equal(action.enabled(),true);
 await action.run();assert.deepEqual(copies,['/work/active directory']);
 h.click('#workspace-group-private-title');
 assert.equal(action.enabled(),false);await action.run();
 assert.deepEqual(copies,['/work/active directory']);
});

test('copying the displayed grid and selections conceals only hidden columns and preserves visible spaces',async()=>{
 const frame=JSON.parse(fs.readFileSync(new URL('../web/demo-frame.json',import.meta.url),'utf8'));
 const cell=(text,extra)=>({...frame.rows[0][0],text,background:'#ffff00',...extra});
 const row=[cell('a'),cell('中',{width:2,rendition:1}),cell(' ',{width:0}),
  cell('e',{grapheme:'e\u0301',rendition:3}),cell('b'),cell('\u00a0'),cell('x',{rendition:1})];
 frame.rows[0]=Array.from({length:frame.cols},(_,i)=>row[i]??cell(' '));
 const seen=[];let sent=false;
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='poll_shell'){if(sent)return null;sent=true;return frame;}
  if(name==='copy_terminal_text')seen.push(args.text);
 },undefined,undefined,undefined,{},undefined,{mouseCanvas:true});
 await h.click('#open');await h.click('#copy-visible');
 const output=h.el('#history-output'),canvas=h.el('canvas');
 assert.equal(output.value.split('\n')[0],'a   b\u00a0');
 output.select=()=>{};
 canvas.closest=selector=>selector.includes('#terminal-stage')?canvas:null;
 for(const [start,end,altKey,expected] of [[0,6,false,'a   b\u00a0 '],[4,2,true,'   b'],[1,3,false,'   ']]){
  const pointer=(name,col)=>h.pointer(name,{clientX:(col+.5)*600/frame.cols,clientY:1,altKey});
  pointer('pointerdown',start);pointer('pointermove',end);pointer('pointerup',end);
  await h.click('#copy-selection');
  assert.equal(output.value,expected);
  h.keydown({key:'C',code:'KeyC',target:canvas,ctrlKey:true,shiftKey:true,preventDefault(){this.defaultPrevented=true;}});
  h.keyup({key:'C',code:'KeyC',target:canvas});
  await tick();
  assert.equal(seen.at(-1),expected);
 }
 assert.equal(seen.length,3);
});

function openPasteMenu(h){
 const origin=h.el('#ime-input'),menu=h.el('#terminal-paste-menu');
 const document=menu.ownerDocument={activeElement:origin,defaultView:{innerWidth:600,innerHeight:400}};
 origin.isConnected=true;
 origin.focus=()=>{document.activeElement=origin;};
 menu.focus=()=>{document.activeElement=menu;};
 h.pointer('contextmenu',{button:2});
 assert.equal(document.activeElement,menu);
 return {origin,menu,document};
}

test('Send command requires a fresh click after a pending Paste menu read',async()=>{
 for(const text of ['single','one\ntwo']){
  const clipboard=deferred(),sent=[];
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return 1;
   if(name==='local_command_blocks')return {owner:args.owner,enabled:true,blocks:[],bookmarked:[]};
   if(name==='read_terminal_paste'){sent.push('read');return clipboard.promise;}
   if(name==='paste_shell')sent.push(args.text);
   if(name==='submit_local_chat'){sent.push('submit');return true;}
   if(name==='key_event_shell')sent.push(args.event.name);
  },({epoch})=>({...channelHealth(epoch),chat:{surface:'prompt',prompt:'1',newest_completed:null}}),
  undefined,undefined,{},undefined,{mouseCanvas:true});
  await h.click('#open-integrated');
  h.click('#terminal-unified-mode');
  const {origin,menu,document}=openPasteMenu(h);
  const read=h.click('#terminal-paste-menu');
  menu.handlers.keydown({key:'Enter',code:'Enter',target:menu});
  await h.click('#terminal-paste-menu');
  const send=h.el('#terminal-chat-send');
  assert.equal(send.disabled,true);
  h.click('#terminal-chat-send');await tick();
  h.click('#terminal-chat-send');await tick();
  assert.deepEqual(sent,['read']);
  send.handlers.pointerdown();
  clipboard.resolve({kind:'text',text});await read;await tick();
  assert.equal(document.activeElement,origin);
  assert.equal(send.disabled,false);
  send.handlers.click({detail:1});await tick();
  if(text==='single'){
   assert.deepEqual(sent,['read','single']);
   h.click('#terminal-chat-send');await tick();
   assert.deepEqual(sent,['read','single','submit']);
  }else{
   assert.equal(h.el('#paste-review').hidden,false);
   h.click('#terminal-chat-send');await tick();
   assert.deepEqual(sent,['read']);
  }
 }
});

test('activating or dismissing the Paste menu never replays its held key into the terminal',async()=>{
 for(const [key,code,shiftKey] of [['Enter','Enter',false],['Enter','NumpadEnter',true],['Escape','Escape',false],['Escape','Escape',true]]){
  const sent=[],clipboard=deferred();
  const h=harness(async(name,args)=>{
   if(name==='open_shell')return 1;
   if(name==='read_terminal_paste')return clipboard.promise;
   if(name==='paste_shell')sent.push(args.text);
   if(name==='key_event_shell'){sent.push(args.event.name);return true;}
  },undefined,undefined,undefined,{},undefined,{mouseCanvas:true});
  await h.click('#open');
  const {origin,menu,document}=openPasteMenu(h);
  const down=(target,options={})=>{
   const event={key,code,currentTarget:target,target,preventDefault(){this.defaultPrevented=true;},...options};
   h.keydown(event);
   target.handlers.keydown(event);
   return event;
  };
  const first=down(menu,{shiftKey});
  if(key==='Enter'){
   assert.ok(!first.defaultPrevented);
   const read=menu.handlers.click();
   clipboard.resolve({kind:'text',text:'example only'});
   await read;
  }
  await tick();
  assert.equal(document.activeElement,origin);
  if(shiftKey)h.keyup({key:'Shift',code:'ShiftLeft',target:origin});
  down(origin,{repeat:!shiftKey});
  await tick();
  const expected=key==='Enter'?['example only']:[];
  assert.deepEqual(sent,expected);
  h.keyup({key,code,target:origin});
  down(origin);
  await tick();
  assert.deepEqual(sent,[...expected,key],'a fresh key after release belongs to the terminal');
 }
});

test('DOM paste after compositionend preserves order, validation and focus cancellation',async()=>{
 const seen=[],frames=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='text_shell'||name==='paste_shell')seen.push([name,args.text]);
  if(name==='key_event_shell'){seen.push([name,args.event.name]);return false;}
 },undefined,undefined,undefined,{},undefined,{requestAnimationFrame:fn=>frames.push(fn)});
 await h.click('#open');
 h.focus('#ime-input');
 const field=h.el('#ime-input'),review=h.el('#paste-review');
 const turn=async()=>{frames.splice(0).forEach(fn=>fn());await tick();};
 const compose=(value='ni')=>{
  field.handlers.compositionstart();
  field.handlers.compositionupdate({data:value});
  field.handlers.compositionend({data:'你'});
  field.handlers.input({inputType:'insertText',data:'你'});
 };
 const paste=(text,image=false)=>field.handlers.paste({currentTarget:field,preventDefault(){},
  clipboardData:{getData:()=>text,types:image?['image/png']:[]}});
 compose();
 paste('好');paste('🌙');
 await tick();
 assert.deepEqual(seen,[]);
 field.handlers.input({inputType:'insertText',data:'!'});
 await turn();
 assert.deepEqual(seen.splice(0),[['text_shell','你'],['paste_shell','好'],['paste_shell','🌙'],['text_shell','!']]);
 compose('你');
 paste('',true);
 await turn();
 assert.deepEqual(seen,[]);
 await turn();
 assert.deepEqual(seen.splice(0),[['text_shell','你'],['key_event_shell','v']]);
 compose();
 paste('撤销');
 h.windowFocus(false);h.windowFocus(true);
 await turn();
 assert.deepEqual(seen,[]);
 compose();
 paste('第一行\n第二行');
 assert.equal(review.hidden,false);
 await turn();
 assert.deepEqual(seen.splice(0),[['text_shell','你']]);
 h.el('#paste-cancel').handlers.click();
 compose();
 paste('一\n二');
 await turn();
 h.el('#paste-confirm').handlers.click();
 await tick();
 assert.deepEqual(seen.splice(0),[['text_shell','你'],['paste_shell','一\n二']]);
 compose();
 paste('\x1b');
 assert.match(h.el('#status').textContent,/unsupported control/);
 await turn();
 assert.deepEqual(seen,[['text_shell','你']]);
});

test('terminal preedit updates one text node and only changes visibility on transitions',async()=>{
 const sent=[],geometry=[];
 const h=harness(async(name,args)=>{
  if(name==='open_shell')return 1;
  if(name==='refresh_terminal_ime_geometry')geometry.push(args.retire);
  if(name==='text_shell')sent.push(args.text);
  return null;
 });
 await h.click('#open');
 h.focus('#ime-input');
 const input=h.el('#ime-input'),preedit=h.el('#terminal-preedit'),welcome=h.el('#startup-welcome');
 const writes=[],nodes=[];
 let hidden=true;
 Object.defineProperty(welcome,'hidden',{get:()=>true,set(){assert.fail('unchanged welcome rewritten');}});
 Object.defineProperties(preedit,{
  hidden:{get:()=>hidden,set(value){writes.push(value);hidden=value;}},
  textContent:{get(){return this.firstChild?.data??'';},set(data){
   this.firstChild=this.lastChild={nodeType:3,data};nodes.push(this.firstChild);
  }},
 });
 input.handlers.compositionstart();
 await tick();
 for(const data of ['n','ni','ni','你🌙','','hao']){
  input.handlers.compositionupdate({data});
  await tick();
  assert.equal(preedit.textContent,data);
  assert.equal(preedit.hidden,!data);
 }
 assert.deepEqual(sent,[]);
 assert.deepEqual(geometry,Array(7).fill(false));
 input.handlers.compositionend({data:'你好🌙'});
 await tick();
 assert.deepEqual(sent,['你好🌙']);
 assert.deepEqual(writes,[false,true,false,true]);
 assert.equal(nodes.length,1);
 assert.equal(nodes[0].data,'');
 assert.equal(geometry.at(-1),true);
});
