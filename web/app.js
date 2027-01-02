import {noteWallpaperActivity} from './wallpaper.js';
import {WALLPAPER_SCENES} from './wallpaper-scenes.js';
import {directoryCopyAction} from './directory-copy.js';
import {installCodexScroll} from './codex-scroll.js';
import {installCodexHintOverlay} from './codex-hint-overlay.js';
import {createArtifactHitTest} from './codex-artifact-links.js';
import {installCodexIde} from './codex-ide.js';
import {installCodexReader} from './codex-reader.js';
import {EVA_ACTIONS} from './eva-actions-generated.js';
import {installWorkspaceBlockSearch} from './workspace-block-search.js';
import {installQuickSelect,quickSelectGrid} from './quick-select.js';
import {installSelectionReplace} from './selection-replace.js';
import {installOrganism} from './organism.js';
import {followsTerminalCaret,imeCaretGeometry,syncEmptyImeCaret} from './ime-geometry.js';
import {acceptMarkedCloseOwners,acceptMarkedClosePreparation,acceptMarkedCloseResult,acceptWorkspaceClosePreparation,acceptWorkspaceCloseResult,installTerminalCloseReview,sameCloseOwner,sameWorkspaceCloseTarget} from './terminal-close-review.js';
import {mixedPaneKeys,mixedTree,passiveMixedFrames} from './mixed-pane-layout.js';
import {readMixedWorkspaceLayout,saveMixedWorkspaceLayout} from './mixed-workspace-layout.js';
import {compatibleLocalPresentation,migrateWorkspaceTabGroupMetadata,migrateWorkspaceTabGroups,readWorkspaceTabGroupsState,saveWorkspaceTabGroups,writeWorkspaceTabGroupCheckpoint} from './workspace-tab-groups.js';
import {createTerminalPaneGroups,validPaneGroupMetadata} from './terminal-pane-groups.js';
import {installLayoutDirectories} from './layout-directories.js';
import {installTerminalClipboard} from './terminal-clipboard.js';
import {installRemoteHosts} from './remote-hosts.js';
import {installShellAgent} from './shell-agent.js';
import {installSshFiles} from './ssh-files.js';
import {beginStartupTyping,initializeStartup,shellConfiguration,newTabConfiguration} from './startup.js';
import {installCommandHistory} from './command-history.js';
import {installPaneDrag} from './pane-drag.js';
import {installCommandCorrection} from './command-correction.js';
import {installAppearance} from './appearance.js';
import {installTerminalNotifications} from './terminal-notifications.js';
import {installPaneGit} from './pane-git.js';
import {installGitReview} from './git-review.js';
import {installSidebarTabs,setTabLabel,distinguishTabs} from './sidebar-tabs.js';
import {admittedRows,rowCell} from './channel-rows.js';
import { installTerminalKeys, modifierKey, physicalStamp, terminalKeyName } from './terminal-keys.js';
import {installPaneMap} from './pane-map.js';
import {paneInputIntent} from './pane-input-intent.js';
import {arrangePaneTree,directionalPaneNeighbor,equalizePaneTree,retainedPaneTree,paneRectangles,nestedPaneGeometry,mapPaneTree,resizePaneTree,splitPaneTree,swapPaneWithNext,swapPanes,removePaneTree} from './pane-geometry.js';
import {makePassiveSurfaces} from './passive-surfaces.js';
import {installTerminalMouse} from './terminal-mouse.js';
import {installTerminalFocus} from './terminal-focus.js';
import {installToolPanelFocus} from './tool-panel-focus.js';
import {installTerminalCursor} from './terminal-cursor.js';
import {installTerminalSelection,visibleCellText,wrappedCopyEnd} from './terminal-selection.js';
import {installWorkbench} from './workbench.js';
import {installCommandLine,installTerminalShell} from './terminal-shell.js';
import {installTerminalTabPicker} from './terminal-tab-picker.js';
import {holdReviewKey,installShortcutSettings} from './shortcut-settings.js';
import {installEvaWorkCard} from './eva-work-card.js';
import {openEvaTaskAttention, openEvaTaskComposer, setWorkspaceEvaReviewer} from './workspace-native.js';
import {acceptReloadView,validateReloadView,retainedReloadView,saveReloadTicket,takeReloadTicket} from './ssh-reload.js';
import {createSshPollController} from './ssh-poll-controller.js';
import {dividerOffsetCss,dividerShare,splitShareAriaText} from './split-divider.js';
import {decodeWorkspaceTree,encodeWorkspaceTree} from './workspace-persistence.js';
import {installFilePreviewPanel} from './file-preview-panel.js';
import {createPreviewNotice,openVim9Snapshot,openVim9Launch} from './vim9-workbench.js';
import {installPasteReview} from './paste.js';
import {dimensions,resizeQueue,cursorTarget,blockPromptGeometry,terminalCellAt,viewportDimensions,windowPixelQueue} from './viewport.js';
import {installHistory} from './history.js';
import {createInlineStreams} from './inline-streams.js';
import {installInlineHistory} from './inline-history.js';
import {installCommandBlocks} from './command-blocks.js';
import {installTerminalChat,validateChatStatus} from './terminal-chat.js';
import {installWorkflows} from './workflows.js';
import {plainLocalTab,readLocalShellLayout,saveLocalShellLayout,readThreePaneLayout,saveThreePaneLayout,validPaneId,MAX_LOCAL_SHELLS,validLocalGeometry} from './local-layout.js';
import {backingGeometry,acceptFull,acceptUpdate,CELL_HEIGHT,CELL_WIDTH,clearPaint,configureTerminalFont,paint,repaintMedia,repaintTerminalSurface,setRasterCacheDiagnostics,rasterCacheDiagnostics} from './frames.js';
// Explicit opt-in, including in automation. Bind the actual bundled app cache;
// importing frames.js separately from the release bundle would create a shadow.
globalThis.__aetherRasterCacheDiagnostics = Object.freeze({
  setEnabled: enabled => setRasterCacheDiagnostics(enabled),
  snapshot: () => rasterCacheDiagnostics(),
});
import {installIme} from './ime.js';
import {CELL_CONCEALED,acceptChannelFrame,acceptChannelPayload,acceptChannelUpdate,channelCounter,CHANNEL_DENSE_VERSION,decodeLocalChannelEvent,supportsChannelRendition} from './frames-v4.js';
const canvas=document.querySelector('canvas'),statusNode=document.querySelector('#status'),button=document.querySelector('#demo');
const status={get textContent(){return statusNode.textContent;},
  set textContent(value){statusNode.textContent=privateChromeStatus(value);}};
// Start the read-only native query while the rest of the workbench installs.
// Its callbacks run after this module, and the startup chain below still waits
// for the saved font and palette before SSH recovery or a local launch.
const invoke=globalThis.__TAURI__?.core?.invoke;
const appearance=installAppearance(document,invoke,applyTerminalAppearance,
  message=>{status.textContent=message;},settings=>organism.configure(settings),
  background=>{
    workbench.setWallpaperPalette?.(background);
    evaLayoutChanged();
  });
const open=document.querySelector('#open'),attach=document.querySelector('#attach'),detach=document.querySelector('#detach'),close=document.querySelector('#close'),input=document.querySelector('#input'),send=document.querySelector('#send');
const openIntegrated=document.querySelector('#open-integrated');
const sshForm=document.querySelector('#ssh-terminal-form'),sshHost=document.querySelector('#ssh-terminal-host'),openSsh=document.querySelector('#open-ssh');
const sshTabs=document.querySelector('#ssh-view-tabs'),sshTabList=document.querySelector('#ssh-view-tab-list');
const newSshTab=document.querySelector('#new-ssh-tab'),returnToLocalView=document.querySelector('#return-to-local-view');
const localTools=document.querySelector('#local-shells'),showLocal=document.querySelector('#manage-local'),localOptions=document.querySelector('#local-shell-options'),localSelection=document.querySelector('#local-shell-selection'),attachLocal=document.querySelector('#attach-selected-local'),openSecond=document.querySelector('#open-second-local');
const tabs=document.querySelector('#local-tabs'),tabList=document.querySelector('#local-tab-list'),newTab=document.querySelector('#new-local-tab'),retryTab=document.querySelector('#retry-local-tab');
const groupTabs=document.querySelector('#workspace-group-tabs'),groupTabList=document.querySelector('#workspace-group-tab-list');
const groupActions=document.querySelector('#workspace-group-actions'),groupRename=document.querySelector('#workspace-group-rename');
const tabRename=document.querySelector('#local-tab-rename');
const paneMenu=document.querySelector('#pane-menu'),quickPin=document.querySelector('#quick-pin');
let paneMenuRevision=0;
const quickCloseTab=document.querySelector('#terminal-close-tab');
const terminalLocation=document.querySelector('#terminal-location');
const newIntegrated=document.querySelector('#terminal-new-jsh'),sidebarSsh=document.querySelector('#sidebar-ssh');
const titlePrivacyMenu=document.querySelector('#workspace-tab-title-menu'),titlePrivacyMenuButton=document.querySelector('#workspace-tab-title-menu-toggle');
const closeMarkedButton=document.querySelector('#local-tab-close-marked');
const findTabButton=document.querySelector('#find-terminal-tab');
const newJshTab=document.querySelector('#new-jsh-tab');
const splitToggle=document.querySelector('#split-local'),panes=document.querySelector('#terminal-panes'),peerPane=document.querySelector('#peer-pane'),peerCanvas=document.querySelector('#peer-canvas'),focusPeer=document.querySelector('#focus-peer-pane');
const maximizePane=document.querySelector('#maximize-active-pane');
const paneDivider=document.querySelector('#pane-divider'),stackDivider=document.querySelector('#pane-stack-divider');
const splitBalanceControl=document.querySelector('#split-balance-control');
const splitBalanceLabel=document.querySelector('#split-balance-label');
const splitBalance=document.querySelector('#split-balance');
const splitStackControl=document.querySelector('#split-stack-control');
const splitStackBalance=document.querySelector('#split-stack-balance');

const tripleToggle=document.querySelector('#split-three-local'),activePane=document.querySelector('#active-pane');
const passivePanes=[1,2,3,4,5,6,7].map(index=>({
  section:document.querySelector(`#preview-pane-${index}`),
  canvas:document.querySelector(`#preview-canvas-${index}`),
  focus:document.querySelector(`#focus-preview-pane-${index}`),
}));
const restoreLayout=document.querySelector('#restore-local-layout'),saveRecoveredLayout=document.querySelector('#save-recovered-layout');
const terminalPanel=document.querySelector('#terminal-panel');
const emptyTerminal=document.querySelector('#terminal-empty');
const startupWelcome=document.querySelector('#startup-welcome');
const startupWelcomeFocus=document.querySelector('#startup-welcome-focus');
const startupWelcomeSsh=document.querySelector('#startup-welcome-ssh');
const startupWelcomeNew=document.querySelector('#startup-welcome-new');
let hasOpenedSession=false;
let startupWelcomeSession=null;
let startupWelcomeConsumed=false;
const blockEmptyHint=document.querySelector('#block-empty');
function welcomeOnStartupEnabled(){
  const savedStartup=readPreference('aether.startup');
  if(savedStartup==='welcome')return true;
  return readPreference('aether.welcome-on-startup')!=='0';
}
const usesBlockPrompt=(presentation=activePane.dataset.presentation)=>presentation==='block'||presentation==='unified';
function syncStartupWelcome(){
  if(!startupWelcome)return;
  if(startupWelcome.dataset?.consumed==='true')startupWelcomeConsumed=true;
  const visible=!startupWelcomeConsumed&&!!startupWelcomeSession&&owner?.session===startupWelcomeSession&&
    sshSession===null&&!changingTab&&localTabEpochs.size<=1&&
    usesBlockPrompt()&&activePane.dataset.chatSurface!=='running'&&
    !document.querySelector('#command-block-list')?.children?.length;
  const hidden=!visible;
  if(startupWelcome.hidden!==hidden)startupWelcome.hidden=hidden;
  if(blockEmptyHint&&visible&&!blockEmptyHint.hidden)blockEmptyHint.hidden=true;
}
function dismissStartupWelcome(){
  if(startupWelcomeConsumed&&(!startupWelcome||startupWelcome.hidden))return;
  startupWelcomeConsumed=true;
  startupWelcomeSession=null;
  if(startupWelcome){
    startupWelcome.hidden=true;
    if(startupWelcome.dataset)startupWelcome.dataset.consumed='true';
  }
}
const sessionIndicator=document.querySelector('#session-indicator');
const sessionState=document.querySelector('#session-state');
const terminalSize=document.querySelector('#terminal-size');
const cursorStatus=document.querySelector('#cursor-status'),health=document.querySelector('#health');
const sshConnect=document.querySelector('#show-ssh-connection');
const recoverButton=document.querySelector('#recover');
let roster=[],localListRequest=0;
const localDrafts=new Map();
const localTabEpochs=new Set();
const localTabMetadata=new Map();
// Remote shells run in an explicit command PTY. Keep their display kind
// separate from both local directories and reconnectable SSH helper views.
const remoteShellTabs=new Map();
const remoteLabel=number=>({ssh:'SSH',docker:'Docker',remote:'Remote'})[remoteShellTabs.get(number)];
function orderedLocalTabs(){
  return [...localTabEpochs].sort((a,b)=>Number(!!localTabMetadata.get(b)?.pinned)-Number(!!localTabMetadata.get(a)?.pinned));
}
const localTabOwners=new Map();
const viewportPositions=new Map();
const localShellKinds=new Map();
const localPaneIds=new Map();
const localTabGeometry=new Map();
const localTabDirectories=new Map(),localTabTitles=new Map();
let layoutDirectories=null,lastLocalEpoch=null,lastDirectoryPrompt=null;
let changingTab=null,restoringLocalLayout=false;
let mouseView=null,hoveredLinkPoint=null;
let pendingWheelView = null;
let state=null,epoch=null,owner=null,timer=null,polling=null,generation=0,transport=0,recovery=null;
let keyQueue={chain:Promise.resolve(),pending:0,locked:false};
let closeFeedback=null;
let exitedOwner=null;
let sshSession=null,sshInputSuspended=false,detachedLocal=null,sshReloadNeeded=false,retainedLayoutBlocked=false;
const sshTabsById=new Map();
let activeSshView=null,switchingSshView=null,pendingTerminalClose=null,terminalCloseReview=null;
let terminalTabPicker=null,sidebarTabs=null,gitReview=null;
let sshFocusOwner=null,sshMouseOwner=null,sshKeyboardOwner=null,sshHistoryOwner=null,sshHistoryNavigationOwner=null;
let sshPoll=null;
const showSavedSsh=document.querySelector('#show-saved-ssh'),savedSshPanel=document.querySelector('#saved-ssh');
const savedSshSelect=document.querySelector('#saved-ssh-shell'),resumeSavedSsh=document.querySelector('#resume-saved-ssh'),forgetSavedSsh=document.querySelector('#forget-saved-ssh');
let savedSshShells=[],savedSshRequest=0;
let localStream=null,localTransport='channel',localInputSuspended=false,localFrameRecovery=false;
let dividerDrag=null;
const nestedDividers=[];
let maximizedPane=null;
let splitEnabled=false,splitEpochs=[],splitLayout=1,layoutSerial=1,settingSplit=false,peerState=null;
let tripleEpochs=[],passiveTargets=[null,null],nestedTree=null;
const paneLayouts=document.querySelector('#pane-layouts');
const paneMapButton=document.querySelector('#pane-map-open');
const paneToTab=document.querySelector('#pane-to-tab');
let paneMap;
const previousLayouts=new Map();
const panePresets=[
  ['grid','Arrange panes in a grid'],
  ['columns','Arrange panes in equal columns'],
  ['rows','Arrange panes in equal rows'],
  ['main_left','Place active pane on the left'],
  ['main_top','Place active pane at the top'],
  ['previous','Switch to previous pane layout'],
].map(([preset,label])=>({preset,label,button:document.querySelector('#pane-layout-'+preset)}));
const workspacePaneKeys=mixedPaneKeys();
const newWorkspaceId=()=>crypto.randomUUID().replaceAll('-','');
const paneGroups=createTerminalPaneGroups({createId:newWorkspaceId});
let displayedPaneGroup=null;
let restoringPrivateTitles=false,titlePrivacyMenuTarget=null;
let workspaceGroupButtons=[];
const activePaneKey=()=>sshSession!==null?(activeSshView?workspacePaneKeys.remote(activeSshView):null):epoch;
const isMixedTree=()=>mixedTree(nestedTree,workspacePaneKeys);
const paneGroup=key=>paneGroups.snapshot(paneGroups.groupOf(key));
const privateGroup=group=>!!group&&(restoringPrivateTitles||group.metadata?.privateTitle===true);
const privatePane=key=>privateGroup(paneGroup(key));
function privacyPaneLabel(key,group=paneGroup(key)){
  const index=group?.panes.indexOf(key)??-1;
  return index>=0?`Private pane ${index+1}`:'Private pane';
}
function privateChromeLabels(includeSources=false,labels=new Set()){
  for(const group of paneGroups.list()){
    if(!privateGroup(group))continue;
    if(group.metadata.title)labels.add(group.metadata.title);
    for(const key of group.panes){
      const id=workspacePaneKeys.view(key),label=id?sshTabsById.get(id)?.destination:localTabMetadata.get(key)?.title;
      if(label)labels.add(label);
      if(includeSources&&!id){
        for(const value of [localTabTitles.get(key),localTabDirectories.get(key)])if(value)labels.add(value);
      }
    }
  }
  for(const shell of savedSshShells)if(savedSshTitlePrivate(shell.id))labels.add(shell.destination);
  return labels;
}
function privateChromePattern(labels,wholeWords){
  if(!labels.size)return null;
  const pattern=[...labels].sort((a,b)=>b.length-a.length).map(label=>{
    const literal=label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    if(!wholeWords)return literal;
    const left=/^[\p{L}\p{N}]/u.test(label)?'(?<![\\p{L}\\p{N}])':'';
    const right=/[\p{L}\p{N}]$/u.test(label)?'(?![\\p{L}\\p{N}])':'';
    return `${left}${literal}${right}`;
  }).join('|');
  return new RegExp(pattern,wholeWords?'giu':'iu');
}
function privateChromeStatus(value){
  const text=String(value??''),pattern=privateChromePattern(privateChromeLabels(),true);
  return pattern?text.replace(pattern,'Private'):text;
}
function paneBinding(key,group=paneGroup(key)){
  const viewId=workspacePaneKeys.view(key);
  if(viewId){const record=sshTabsById.get(viewId);return record?.attachment?{key,viewId,owner:record.attachment,label:privateGroup(group)?privacyPaneLabel(key,group):record.destination}:null;}
  const attachment=localTabOwners.get(key);
  return attachment?{key,owner:attachment,label:privateGroup(group)?privacyPaneLabel(key,group):`Shell ${key}`}:null;
}
const mixedFrames=passiveMixedFrames({
  onError:(error,binding)=>{if(!binding.reportedError){binding.reportedError=true;status.textContent=`Pane output unavailable: ${String(error?.message??error)}`;}},
  request:(binding,revision)=>binding.viewId?invoke('ssh_terminal',{action:{operation:'observe_view',view_id:binding.viewId,owner:binding.owner,layout:binding.layout,revision}}):
    invoke('observe_local_pane',{owner:binding.owner,layout:binding.layout,revision}),
  accept(reply,binding){
    if(reply?.layout!==binding.layout||reply.owner?.session!==binding.owner.session||
       reply.owner.epoch!==binding.owner.epoch||reply.owner.generation!==binding.owner.generation||
       binding.viewId&&reply.view_id!==binding.viewId||!reply.frame)return null;
    const frame=acceptFull(null,reply.frame,binding.owner);
    if(!binding.viewId)rememberLocalGeometry(frame);
    return frame;
  },
  paint:(canvas,frame)=>{paint(canvas,frame);updatePreviewGeometry(canvas,frame);},
  clear:canvas=>{clearPaint(canvas);delete canvas.dataset.geometry;},
});
let mixedFrameTimer=null,mixedBindings=[];
let passiveScale=globalThis.devicePixelRatio||1;

function updatePreviewGeometry(surface,frame){
  const geometry=`${frame.cols}x${frame.rows.length}`;
  if(surface.dataset.geometry!==geometry)surface.dataset.geometry=geometry;
}
function allocateLayoutToken(){
  if(layoutSerial===0xffffffff)throw new Error('Terminal layout tokens exhausted');
  return ++layoutSerial;
}
const passiveSurfaces=makePassiveSurfaces({
  allocate:allocateLayoutToken,
  clear(surface){clearPaint(surface);delete surface.dataset.geometry;},
  paint(surface,frame){
    paint(surface,frame);
    updatePreviewGeometry(surface,frame);
    rememberLocalGeometry(frame);
  },
});
function readPreference(key){
  try{return globalThis.localStorage?.getItem(key)??null;}catch{return null;}
}
function writePreference(key,value){
  try{globalThis.localStorage?.setItem(key,value);}catch{/* A preference must not interrupt the terminal. */}
}
// Keep the initial three-surface journey opt-in until the desktop checks
// prove isolation and the saved recursive layout is ready.
const threePanePreview=readPreference('aether.preview-three-panes')==='1';
let splitAxis=readPreference('aether.split-axis')==='vertical'?'vertical':'horizontal';
const splitShareKey=axis=>axis==='vertical'?'aether.split-share.rows.v1':'aether.split-share.columns.v1';
const tripleShareKeys={columns:'aether.three-pane-share.columns.v1',rows:'aether.three-pane-share.rows.v1'};
// Keep numeric preferences out of the saved shell roster and preview layout.
// Older builds can ignore these keys without losing their saved PTY layout.
const splitShareValue=value=>/^(?:[1-8][0-9]|90)$/.test(value??'')?Number(value):null;
const splitShares={
  horizontal:splitShareValue(readPreference(splitShareKey('horizontal')))??50,
  vertical:splitShareValue(readPreference(splitShareKey('vertical')))??50,
};
const tripleShares={
  columns:splitShareValue(readPreference(tripleShareKeys.columns))??50,
  rows:splitShareValue(readPreference(tripleShareKeys.rows))??50,
};
const linkHint = document.querySelector('#terminal-link-hint');
const selectionOverlay = document.querySelector('#terminal-selection');
const copySelection = document.querySelector('#copy-selection');
// Dense SSH frames carry the live row boundaries and copy proofs used locally.
const joinLiveWraps = frame => frame.session !== sshSession || frame.version === CHANNEL_DENSE_VERSION;
let liveFramePaintDepth=0;
let gridChanged=()=>{},evaLayoutChanged=()=>{},organism=null;
function terminalSelectionChanged(available) {
  evaLayoutChanged();
  organism?.selectionChanged?.();
  if (copySelection) copySelection.disabled = !available;
  if (available && owner && document.activeElement !== canvas && document.activeElement !== imeInput)
    (input.disabled ? canvas : imeInput).focus({preventScroll:true});
}
const liveSelection = selectionOverlay && typeof canvas.setPointerCapture === 'function'
  ? installTerminalSelection({
    canvas, overlay: selectionOverlay, document,
    joinWrappedRows: joinLiveWraps,
    onFrame(frame) {
      if (frame) paintTerminalFrame(frame);
      else {terminalCursor.clear();codexHintOverlay.clear();clearPaint(canvas);}
      // Stream callers describe after committing their frame/owner. Direct
      // selection gestures still refresh the newly visible frozen frame here.
      if(!liveFramePaintDepth)describeCursor(frame);
      gridChanged();
    },
    onSelection: terminalSelectionChanged,
  })
  : null;
function paintLiveFrame(frame) {
  liveFramePaintDepth++;
  try {
    if (liveSelection) liveSelection.present(frame, owner?.generation);
    else paintTerminalFrame(frame);
  } finally {
    liveFramePaintDepth--;
  }
}
const visibleLiveFrame = () => liveSelection?.visibleFrame() ?? state;
const imeInput=document.querySelector('#ime-input');
const terminalPreedit=document.querySelector('#terminal-preedit');
let imeLeft,imeTop,imeCaretOwner,imeCaretLayout;
const historyCanvas=document.createElement('canvas');
historyCanvas.id='inline-history-canvas';
historyCanvas.setAttribute('aria-label','Codex terminal history');
Object.assign(historyCanvas.style,{position:'absolute',top:'0',left:'0',zIndex:'1'});
canvas.parentElement?.insertBefore(historyCanvas,imeInput);
let nativeWindowBackend;
const inlineHistory=installInlineHistory({
  getWindowBackend:()=>nativeWindowBackend,
  canvas:historyCanvas,viewport:document.querySelector('#active-pane .viewport'),
  document,overlay:document.querySelector('#inline-history-selection'),
  onSelection:terminalSelectionChanged,clearLiveSelection:()=>liveSelection?.clearSelection(),
  getOwner:()=>changingTab||recovery?null:owner,getFrame:visibleLiveFrame,
  fetchHistory:(attachment,options)=>invokeAttached('history_shell',{epoch:attachment.epoch,...options},attachment),
  focus:()=>focusTerminalSurface(!!owner&&!keyQueue.locked),
});
// A selection begun on the live grid wins over a pending history reply.
canvas.addEventListener('pointerdown',()=>{if(historyCanvas.hidden)inlineHistory.reset();},true);
const visibleGridSelection=()=>historyCanvas.hidden ? liveSelection : inlineHistory;
const filePreview=installFilePreviewPanel(document,{getFrame:visibleLiveFrame,getEpoch:()=>changingTab?null:epoch,getSession:()=>changingTab?null:owner?.session,
  getOwner:()=>!changingTab&&!recovery&&owner?JSON.stringify([owner.session,owner.epoch,owner.generation]):null,isLocalTerminal:()=>!sshSession&&!remoteShellTabs.has(epoch),
  historySurfaces:[{canvas:historyCanvas,hit:event=>inlineHistory.previewPoint(event)},
    {canvas:document.querySelector('#history-canvas'),hit:event=>history.previewPoint(event)}],
  inactiveSurface:{canvas:peerCanvas,hit:peerPreviewPoint,activate:selectPeer},
  copyText:typeof invoke==='function'?text=>invoke('copy_terminal_text',{text}):null,
  openInVim:typeof openVim9Snapshot==='function'?openVim9Snapshot:null,
  restoreTerminalFocus:()=>{
    if(terminalPanel.hidden||input.disabled||restoringLocalLayout||ime.isComposing())return false;
    imeInput.focus({preventScroll:true});
    return document.activeElement===imeInput;
  }});
const codexReader=installCodexReader(document,{
  getOwner:()=>changingTab||recovery?null:owner,
  // A selection drag freezes the painted canvas. New prompts and approvals
  // must still retire the reader as soon as their frame is admitted.
  getFrame:()=>state,
  fetchHistory:(attachment,options)=>invokeAttached('history_shell',{epoch:attachment.epoch,...options},attachment),
  offerReference:(text,at,source)=>filePreview.offerCompletedReference(text,at,source),
  reveal:()=>revealLiveCursor(),
  focus:()=>focusTerminalSurface(!!owner&&!keyQueue.locked),
});
function matchesMouseCanvas(mouse) {
  return !mouse.pixels || (canvas.width === mouse.pixels.width && canvas.height === mouse.pixels.height);
}
const terminalMouse = typeof canvas.setPointerCapture === 'function'
  ? installTerminalMouse({
    canvas,
    getWindowBackend:()=>nativeWindowBackend,
    selectText:(event,click)=>event.isTrusted && liveSelection?.begin(event,{click,copy:copyTerminalText}),
    getFrame(pendingWheel = false) {
      if (input.disabled || changingTab || recovery || inlineHistory.active() || !canReportMouse(owner)) return null;
      const frame = visibleLiveFrame();
      if (!frame || frame.session !== owner.session || frame.epoch !== owner.epoch) return null;
      // Synchronized output can briefly omit the mouse profile. The previous
      // profile may locate a pending wheel, never authorize a PTY write.
      const canWait = pendingWheel && fullscreenCodexOwner === owner && frame.screen === 'alternate' &&
        !sshSession && !remoteShellTabs.has(epoch);
      const view = mouseView ?? (canWait && pendingWheelView?.until > performance.now() ? pendingWheelView : null);
      if (!view || view.owner !== owner || !matchesMouseCanvas(view.mouse) ||
          String(frame.layout) !== view.mouse.layout ||
          (!canWait && String(frame.revision) !== view.mouse.revision)) return null;
      return {...frame, mouse: view.mouse, attachment: owner,
        remoteCodex:frame.screen==='alternate' && !view.mouse.pixels && view.remoteCodex};
    },
    canRelease(frame) {
      return !input.disabled && !changingTab && !recovery &&
        canReportMouse(owner) && frame.attachment === owner && matchesMouseCanvas(frame.mouse);
    },
    send: report => enqueueLogical('mouse_shell', {report}),
    focus: () => imeInput.focus({preventScroll:true}),
  })
  : null;
// Retire a native file gesture when the pointer drags or input/focus changes.
let codexLinkPointer = null;
const artifactHit = createArtifactHitTest();
canvas.addEventListener('pointerdown', event => {
  codexLinkPointer = null;
  if (event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      fullscreenCodexOwner !== owner) return;
  if (!artifactAt({clientX:event.clientX,clientY:event.clientY})) return;
  codexLinkPointer = { x:event.clientX, y:event.clientY, owner };
}, true);
function cancelCodexLink() {
  const target = codexLinkPointer?.owner;
  codexLinkPointer = null;
  if (target && target === owner) void invokeAttached('cancel_codex_link', {}, target).catch(() => {});
}
canvas.addEventListener('pointermove', event => {
  if (codexLinkPointer && (Math.abs(event.clientX - codexLinkPointer.x) > 4 ||
      Math.abs(event.clientY - codexLinkPointer.y) > 4)) cancelCodexLink();
}, true);
for (const type of ['keydown','blur','pointercancel','compositionstart']) {
  document.addEventListener(type, cancelCodexLink, true);
}
canvas.addEventListener('pointerup', () => { codexLinkPointer = null; });

const terminalChatSend=document.querySelector('#terminal-chat-send');
const inputOwner=()=>!input.disabled?owner:null;
let shellAgent=null;
function refreshTerminalControls(){
  terminalChat.updateOwner();
  syncStartupWelcome();
  organism?.updateOwner();
  evaLayoutChanged();
  workflows.updateOwner();
  commandHistory.updateOwner();
  if(shellAgent)updateShellAgent();
}
function sendTerminalText(text,attachment){
  if(attachment!==owner)return;
  if(text.length>4096||new TextEncoder().encode(text).length>4096){
    status.textContent='Committed text exceeds 4096-byte limit; nothing sent.';return;
  }
  enqueueLogical('text_shell',{text});
}
const terminalKeys=installTerminalKeys({
  getOwner:()=>keyboardView()===inputOwner()?inputOwner():null,
  send:(event,receipt,permit)=>enqueueLogical('key_event_shell',{event},receipt,{permit}),
  sendText:sendTerminalText,
});
const ime=installIme(imeInput,{getEpoch:inputOwner,
canCommit:()=>!document.hidden&&(document.activeElement??imeInput)===imeInput,
// GTK may have received ordinary keys before blur that WebKit dispatches
// afterwards. Only pending composition text needs the window focus check.
compositionFocused:()=>document.hasFocus(),
afterEnd:callback=>{
  const flush=()=>{callback();refreshTerminalControls();};
  if(typeof requestAnimationFrame==='function')requestAnimationFrame(flush);else flush();
},preedit:text=>{
  // Preserve the node while the spelling changes, including an empty update.
  if(terminalPreedit.textContent!==text){
    const leaf=terminalPreedit.firstChild;
    if(leaf?.nodeType===3&&leaf===terminalPreedit.lastChild)leaf.data=text;
    else terminalPreedit.textContent=text;
  }
  const hidden=text==='';
  if(terminalPreedit.hidden!==hidden)terminalPreedit.hidden=hidden;
  if(ime.isComposing())refreshImeGeometry();else retireImeGeometry();
  void Promise.resolve().then(refreshTerminalControls);
},onCompose(){noteInputDuringClose();cancelCodexPause();terminalKeys.clearText();},typed:terminalKeys.text,commit:sendTerminalText});
// Linux asks for a fresh, owner-bound read on its UI loop; there is no
// frontend command accepting arbitrary native cursor coordinates.
let imeGeometryRequest=0,imeGeometryPending=false,imeGeometryActiveOwner=null,imeGeometryFlight=false,imeGeometryAgain=false;
function imeGeometryOwner(){
  const attachment=inputOwner();
  if(!attachment||document.hidden||document.activeElement!==imeInput)return null;
  if(ime.isComposing())return ime.compositionOwner()===attachment?attachment:null;
  return attachment===localView()&&!liveSelection?.snapshot()&&followsTerminalCaret(attachment,visibleLiveFrame())?attachment:null;
}
globalThis.__aetherTerminalImeGeometry=()=>{
  const frame=visibleLiveFrame();
  return imeCaretGeometry({document,element:imeInput,owner:imeGeometryOwner(),frame,
    layout:frame?.layout,composing:ime.isComposing(),request:imeGeometryRequest});
};
function refreshImeGeometry(){
  if(!invoke||!imeGeometryOwner())return;
  if(imeGeometryFlight){imeGeometryAgain=true;return;}
  if(imeGeometryPending)return;
  imeGeometryPending=true;
  const flush=()=>{imeGeometryPending=false;const attachment=imeGeometryOwner();
    if(!attachment)return;
    if(imeGeometryRequest===0xffffffff)return;
    if(imeGeometryFlight){imeGeometryAgain=true;return;}
    imeGeometryActiveOwner=attachment;imeGeometryFlight=true;
    void invoke('refresh_terminal_ime_geometry',{owner:attachment,request:++imeGeometryRequest,retire:false}).catch(()=>{}).finally(()=>{
      imeGeometryFlight=false;if(imeGeometryAgain){imeGeometryAgain=false;refreshImeGeometry();}
    });
  };
  if(typeof requestAnimationFrame==='function')requestAnimationFrame(flush);else flush();
}
function retireImeGeometry(){
  const attachment=imeGeometryActiveOwner;imeGeometryActiveOwner=null;
  if(!invoke||!attachment||imeGeometryRequest===0xffffffff)return;
  // Revoke work already queued for this field without touching its value,
  // selection, native composition or the next focused editable's IM state.
  void invoke('refresh_terminal_ime_geometry',{owner:attachment,request:++imeGeometryRequest,retire:true}).catch(()=>{});
}
imeInput.addEventListener('focus',refreshImeGeometry);
globalThis.addEventListener?.('resize',refreshImeGeometry);
document.addEventListener?.('scroll',refreshImeGeometry,true);
// WebKit can emit compositionend with the uncommitted preedit while the
// browser moves focus, before the text element receives its blur event.
document.addEventListener?.('pointerdown',event=>{
  if(event.target===terminalChatSend){event.preventDefault();return;}
  if(event.target!==imeInput&&event.target!==canvas)ime.cancelPreedit();
},true);
terminalChatSend.addEventListener('mousedown',event=>event.preventDefault());
let typedBeforeLaunch=false;
document.addEventListener?.('keydown',event=>{
  // Do not focus halfway through a command that started on the welcome page.
  if(generation===0)typedBeforeLaunch=true;
  if(event.key==='Tab'&&!event.isComposing&&event.keyCode!==229)ime.cancelPreedit();
},true);
function resetTerminalKeys(){cancelCodexPause();pasteReview.cancelReads();terminalKeys.reset();}
globalThis.addEventListener?.('blur',()=>{ime.reset();resetTerminalKeys();paneIntent.cancel();});
imeInput.addEventListener('blur',resetTerminalKeys);
canvas.addEventListener('blur',resetTerminalKeys);
document.addEventListener?.('visibilitychange',()=>{if(document.hidden){resetTerminalKeys();paneIntent.cancel();}});
canvas.addEventListener('click',event=>{
  if(!event.defaultPrevented&&!event.ctrlKey)focusTerminalSurface(!!owner&&!keyQueue.locked);
});
const resize=document.querySelector('#resize');
const Channel=globalThis.__TAURI__?.core?.Channel;
function windowPixelOwner() {
  return sshSession === null && !changingTab && !recovery && !keyQueue.locked ? owner : null;
}
const reportWindowPixels = windowPixelQueue({
  getOwner: windowPixelOwner,
  update(attachment,geometry){
    // open_shell already installed these exact backing pixels on the PTY.
    // Compare inside the queue so it remembers the first paint even when
    // no second ioctl is necessary. A resize advances the initial layout.
    const stream=localStream,grid=stream?.openingGrid,pixels=stream?.openingPixels;
    if(grid&&pixels&&stream.owner===attachment&&!stream.frame&&geometry.layout==='1'&&
        grid.rows===geometry.rows&&grid.cols===geometry.cols&&
        pixels.width===geometry.pixels.width&&pixels.height===geometry.pixels.height)return;
    return invoke('set_shell_window_pixels',{owner:attachment,...geometry});
  },
});
let terminalWindowActive=true;
function terminalWindowFocused(beforeFirstFocus=false){
  return terminalWindowActive&&!document.hidden&&(beforeFirstFocus||document.hasFocus?.()!==false);
}
function terminalCursorFocused(){
  const active=document.activeElement;
  return terminalWindowFocused()&&(active===canvas||active===imeInput);
}
const terminalCursor=installTerminalCursor({
  canvas,layer:document.querySelector('#terminal-cursor'),paint,isFocused:terminalCursorFocused,
});
function syncTerminalCursorFocus(){
  terminalCursor.setFocused(terminalCursorFocused());
  codexHintOverlay.refresh();
}
document.addEventListener?.('focusin',syncTerminalCursorFocus);
document.addEventListener?.('focusout',()=>{void Promise.resolve().then(syncTerminalCursorFocus);});
document.addEventListener?.('visibilitychange',syncTerminalCursorFocus);
globalThis.addEventListener?.('focus',()=>{terminalWindowActive=true;syncTerminalCursorFocus();});
globalThis.addEventListener?.('blur',()=>{terminalWindowActive=false;syncTerminalCursorFocus();});
let lastPaintScale = null;
function reportPaintedWindowPixels(frame) {
  const active = windowPixelOwner();
  if (!invoke || !frame || !active ||
      frame.session !== active.session || frame.epoch !== active.epoch) return;
  if (canvas.width > 0 && canvas.height > 0) {
    reportWindowPixels(active, String(frame.layout), frame.rows.length, frame.cols, canvas.width, canvas.height);
  }
}
let fullscreenCodexOwner=null;
const codexHintOverlay=installCodexHintOverlay({
  canvas,layer:document.querySelector('#codex-hint-overlay'),getOwner:()=>owner,
  eligible:()=>!!owner&&fullscreenCodexOwner===owner&&!sshSession&&!remoteShellTabs.has(epoch)&&
    !changingTab&&!recovery&&terminalCursorFocused(),
});
const codexScroll=installCodexScroll({canvas,
  eligible:()=>!!owner&&fullscreenCodexOwner===owner&&!sshSession&&!remoteShellTabs.has(epoch)&&!changingTab&&!recovery,
  getOwner:()=>owner,
});
function paintTerminalFrame(frame) {
  evaLayoutChanged();
  workbench.setAlternateScreen(frame.screen==='alternate');
  noteWallpaperActivity();
  lastPaintScale = globalThis.devicePixelRatio || 1;
  codexScroll.paint(frame,()=>terminalCursor.paint(frame,lastPaintScale));
  codexHintOverlay.paint(frame,lastPaintScale);
  reportPaintedWindowPixels(frame);
}
function windowPixels(rows, cols) {
  const {width, height} = backingGeometry(rows, cols);
  return {width, height};
}
// Shared fallback for unmapped panes, new tabs and clients without a fit hint.
function initialWindowPixels() { return windowPixels(24, 80); }


const channelSnapshots=()=>typeof Channel==='function'?{frameVersion:CHANNEL_DENSE_VERSION}:{};
const acceptAttachedSnapshot=(frame,attachment,options)=>options.frameVersion
  ?acceptChannelFrame(null,frame,{...attachment,frameVersion:options.frameVersion},true):acceptFull(null,frame,attachment);
const storedWorkspaceGroups=invoke?readWorkspaceTabGroupsState():null;
let savedWorkspace=invoke?readMixedWorkspaceLayout():null,savedGroupLayout=migrateWorkspaceTabGroupMetadata(storedWorkspaceGroups?.layout),mixedRestoreInProgress=null;
const workspaceLocalIds=new Map();
let savedLayout=invoke?(threePanePreview?readThreePaneLayout():null)??readLocalShellLayout():null,protectSavedLayout=false;
const sshCommands={poll_shell:'poll',poll_ssh_shell:'poll_with_status',poll_packed_shell:'poll_packed',ack_shell:'ack',shell_status:'status',history_shell:'history',search_local_history:'search_history',copy_projected_history:'history_copy',recover_shell:'recover',detach_shell:'detach',close_shell:'close',write_shell:'write',key_shell:'key',key_event_shell:'key_event',text_shell:'text',paste_shell:'paste',resize_shell:'resize',focus_shell:'focus',mouse_shell:'mouse'};
function sshPollFor(attachment,info){
  if(info?.poll_with_status!==true)return null;
  const version=info.packed_frame_version;
  const frameVersion=supportsChannelRendition(version)?version:null;
  return {owner:attachment,ackRevision:null,frameVersion};
}
function acceptSshSnapshot(result,attachment){
  if(result.frame_version===CHANNEL_DENSE_VERSION){
    return acceptChannelUpdate(null,result.frame,{...attachment,frameVersion:CHANNEL_DENSE_VERSION},
      true,result.frame_bytes);
  }
  return acceptFull(null,result.frame,attachment);
}
async function confirmSnapshot(attachment,frame,resumeInput=false){
  if(attachment.session!==sshSession||frame.version!==CHANNEL_DENSE_VERSION){
    await invokeAttached('ack_shell',{epoch:attachment.epoch,revision:frame.revision},attachment);
    return {polling:false};
  }
  sshPoll={owner:attachment,ackRevision:frame.revision,frameVersion:frame.version};
  keyQueue.locked=true;
  input.disabled=send.disabled=resize.disabled=true;
  const confirmed=await startTransport(info=>{
    if(resumeInput&&!keyQueue.pending&&!info.exited&&!info.drained&&info.write_error===null){
      keyQueue.locked=false;
      input.disabled=send.disabled=resize.disabled=false;
    }
  });
  if(!confirmed){
    if(owner===attachment&&resumeInput&&!keyQueue.pending)sshInputSuspended=true;
    return null;
  }
  // The viewport can settle while snapshot confirmation keeps resize disabled.
  if(owner===attachment&&resumeInput)requestFit();
  return {polling:true};
}
function setOpenDisabled(disabled) {
  open.disabled=openIntegrated.disabled=openSsh.disabled=sshHost.disabled=disabled||!invoke;
  sshConnect.disabled=openSsh.disabled;
  showSavedSsh.disabled=openSsh.disabled;
  if(showSavedSsh.disabled){savedSshRequest++;savedSshPanel.hidden=true;}
  updateSavedSshSelection();
  setLocalTools(!disabled);
  renderSavedLayout();
  renderSshTabs();
  newIntegrated.disabled=owner?!canLaunchLocalTab():openIntegrated.disabled;
}
function setLocalTools(available) {
  showLocal.disabled=!available||!invoke||sshSession!==null||restoringLocalLayout;
  if(showLocal.disabled){
    localListRequest++;roster=[];localOptions.hidden=true;
    attachLocal.disabled=openSecond.disabled=true;
  }
}
function canSaveRecoveredLayout(){
  return protectSavedLayout&&!!owner&&sshSession===null&&!restoringLocalLayout&&!changingTab&&!recovery&&
    !settingSplit&&localTabEpochs.has(epoch)&&(!tripleEpochs.length||canSaveRecoveredTriple())&&
    [...localTabEpochs].every(value=>!remoteShellTabs.has(value)&&localTabOwners.has(value)&&localTabGeometry.has(value));
}
function canSaveRecoveredTriple(){
  return tripleIsVisible()&&localStream?.ready&&localStream.owner===owner&&!localStream.adjusting&&
    sameObservers(localStream.observers,desiredObservers());
}
function renderSavedLayout(){
  saveRecoveredLayout.hidden=!protectSavedLayout||!owner||sshSession!==null;
  saveRecoveredLayout.disabled=!canSaveRecoveredLayout();
  restoreLayout.hidden=retainedLayoutBlocked||!(savedLayout||savedWorkspace||savedGroupLayout)||owner!==null||sshSession!==null||localTabEpochs.size>0;
  restoreLayout.disabled=retainedLayoutBlocked||open.disabled||restoringLocalLayout;
}
const ownerPhaseLabel={live:'Live','read-only':'Read only',exited:'Exited'};
function directoryForTab(key,group=paneGroup(key)){
  if(!key||remoteShellTabs.has(key)||workspacePaneKeys.remoteKey(key)||privateGroup(group))return '';
  return (localTabDirectories.get(key)??'').replace(/[\p{Cc}\p{Cf}]/gu,'�');
}
function publicPaneMode(key,group){
  if(privateGroup(group)||remoteShellTabs.has(key))return {};
  const attachment=localTabOwners.get(key);
  if(!attachment)return {};
  const mode=terminalChat.modeFor(attachment.session);
  return {presentation:mode==='terminal'?'shell':mode,localNumber:key};
}
function setTabState(button,current,disabled){
  // These attributes drive the sidebar filter. Avoid rescheduling a full
  // list scan when background output leaves availability unchanged.
  if(button.disabled!==disabled)button.disabled=disabled;
  if(current){
    if(button.getAttribute('aria-current')!=='true')button.setAttribute('aria-current','true');
  }else if(button.getAttribute('aria-current')!==null)button.removeAttribute('aria-current');
}
function paneTitle(number,group=paneGroup(number)){
  if(privateGroup(group))return privacyPaneLabel(number,group);
  const title=localTabMetadata.get(number)?.title||remoteLabel(number)||localTabTitles.get(number);
  if(title)return title;
  // A valid cwd can exceed the picker's title bound. Keep the full path in
  // the directory field and leave room for the tab and split labels.
  const directory=directoryForTab(number,group);
  return directory&&directory.length<=512?directory:'Terminal '+number;
}
const editorStatus={
  '+':'Unsaved changes in this file',
  '*':'Unsaved changes in another file',
  RO:'Read-only file',
  E:'Terminal error in this file',
  W:'Terminal warning in this file',
  'E+':'Terminal error in this file · Unsaved changes here',
  'W+':'Terminal warning in this file · Unsaved changes here',
  'E*':'Terminal error in this file · Unsaved changes in another file',
  'W*':'Terminal warning in this file · Unsaved changes in another file',
};
// Only decorate the foreground local editor. Never use OSC text to infer a
// working directory, select a session or change the input path.
function localEditorTitle(){
  const current=localView();
  if(!current||current===exitedOwner||startupSettings?.safeMode||remoteShellTabs.has(epoch)||
      terminalPanel.hidden||workspaceTools.dataset.center||state?.screen!=='alternate'||
      state.session!==current.session||state.epoch!==current.epoch||localTabOwners.get(epoch)?.session!==current.session)return null;
  const group=paneGroup(epoch);
  if(!group||group.id!==displayedPaneGroup||group.selected!==epoch||privateGroup(group)||
      group.metadata.title||localTabMetadata.get(epoch)?.title)return null;
  const title=localTabTitles.get(epoch);
  if(!title)return null;
  if(title==='JVide')return {title};
  // Shell labels are complete titles. Never take a filename, command or
  // working directory from the shell, even for a tooltip.
  if(title==='JVide [SH]'||title==='JVide [SH*]'){
    const dirty=title==='JVide [SH*]';
    return {title,shell:true,mark:dirty?'SH*':'SH',
      status:dirty?'Embedded shell · Unsaved changes in a file':'Embedded shell'};
  }
  const match=/^JVide (?:\[([+*]|[EW][+*]?|RO)\] )?· ([^\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\uFFFC-\uFFFF\u{E0000}-\u{10FFFF}/]{1,48})$/u.exec(title);
  const file=match?.[2].trim();
  if(!file||file.startsWith('.')||/^(?:credentials|id_rsa|id_ed25519)$|\.(?:key|pem|p12|pfx|kdbx)$/i.test(file))return null;
  const mark=match[1];
  return {title,mark,status:editorStatus[mark]||'',file:match[2]};
}
let alternateScreen=false;
function renderLocationLabel(text,editor){
  const label=editor?.shell?'JVide · '+editor.status:
    editor?.file?'JVide · '+editor.file+(editor.status?', '+editor.status:''):null;
  if(terminalLocation.textContent===text&&terminalLocation.getAttribute('aria-label')===label)return;
  if(!label){
    terminalLocation.removeAttribute('aria-label');
    terminalLocation.textContent=text;
    return;
  }
  // Fold the brand independently of the marker. Keep the filename's
  // own direction, even when the available width only fits its suffix.
  const row=document.createElement('span'),brand=document.createElement('span');
  const marker=document.createElement('span');
  row.className='editor-location';
  brand.textContent='JVide ';
  marker.className='editor-marker';
  row.append(brand);row.append(marker);
  if(editor.shell){
    marker.dataset.shell=editor.mark;
    if(editor.mark==='SH*')marker.dataset.unsaved=editor.mark;
    marker.textContent='['+editor.mark+']';
  }else{
    const divider=document.createElement('span'),tail=document.createElement('span'),file=document.createElement('bdi');
    const severity=editor.mark?.[0],edit=editor.mark?.at(-1);
    if(severity==='E'||severity==='W')marker.dataset.diagnostic=severity;
    if(edit==='+'||edit==='*')marker.dataset.unsaved=edit;
    marker.textContent=editor.mark?'['+editor.mark+'] ':'';
    divider.textContent='· ';
    tail.className='editor-file';
    // Only reserve a measured monospace suffix for common short extensions.
    // Let the browser elide the full name for other scripts and longer suffixes.
    const suffix=/\.[a-z0-9_+-]{1,4}$/i.exec(editor.file);
    if(suffix){
      const stem=document.createElement('span'),extension=document.createElement('span');
      stem.textContent=editor.file.slice(0,suffix.index);
      extension.textContent=suffix[0];
      file.dataset.extension=String(suffix[0].length);
      file.append(stem);file.append(extension);
    }else{
      file.textContent=editor.file;
    }
    tail.append(file);
    row.append(divider);row.append(tail);
  }
  terminalLocation.replaceChildren(row);
  terminalLocation.setAttribute('aria-label',label);
}
function renderTerminalLocation(){
  gitReview?.sync();
  const key=activePaneKey();
  const location=!owner||privatePane(key)?'':
    sshSession!==null?sshTabsById.get(activeSshView)?.destination:
      remoteShellTabs.has(epoch)?localTabMetadata.get(epoch)?.title||remoteLabel(epoch):localTabDirectories.get(epoch);
  const shell=location?(sshSession!==null||remoteShellTabs.has(epoch)?location:`Local · ${location}`):'';
  alternateScreen=state?.screen==='alternate';
  const editor=localEditorTitle(),text=editor?.title||shell;
  const heading=editor?'Aether · '+editor.title:'Aether';
  if(document.title!==heading)document.title=heading;
  const tooltip=editor?[editor.title,editor.status,!editor.shell&&shell].filter(Boolean).join('\n'):shell;
  if(terminalLocation.title!==tooltip)terminalLocation.title=tooltip;
  terminalLocation.hidden=!text;
  renderLocationLabel(text,editor);
}
const previewNotice=createPreviewNotice(document.querySelector('#codex-preview-notice'),
  ()=>sshSession===null&&!changingTab&&!recovery&&owner!==exitedOwner?owner:null);
function renderTerminalStage(){
  previewNotice.updateOwner();
  if(historyPanel.open&&(historyOrigin!==owner||changingTab||recovery))closeHistory(false);
  if(exitedOwner!==owner)exitedOwner=null;
  const phase=owner?(exitedOwner?'exited':keyQueue.locked?'read-only':'live'):state?'preview':'idle';
  if(sessionIndicator.dataset.state!==phase)sessionIndicator.dataset.state=phase;
  const title=phase==='idle'?'No session':phase==='preview'?'Frame preview':
    (owner.session===sshSession?'SSH':remoteLabel(epoch)||'Local')+' · '+ownerPhaseLabel[phase];
  if(sessionState.textContent!==title)sessionState.textContent=title;
  if(owner)hasOpenedSession=true;
  emptyTerminal.hidden=!!(owner||state||changingTab);
  if(emptyTerminal.dataset)emptyTerminal.dataset.sessionClosed=hasOpenedSession?'true':'false';
  syncStartupWelcome();
  canvas.tabIndex=emptyTerminal.hidden?0:-1;
  const editTabIndex=phase==='live'?0:-1;
  if(imeInput.tabIndex!==editTabIndex)imeInput.tabIndex=editTabIndex;
  const canvasLabel=phase==='live'?'Active terminal keyboard and composition input':'Terminal output';
  if(canvas.getAttribute('aria-label')!==canvasLabel)canvas.setAttribute('aria-label',canvasLabel);
  open.hidden=!!owner||!!changingTab;
  newTab.hidden=newJshTab.hidden=!owner;
  recoverButton.disabled=!owner||!!changingTab||!!recovery;
  const size=state?`${state.cols} × ${state.rows.length}`:'';
  if(terminalSize.textContent!==size)terminalSize.textContent=size;
  renderTerminalLocation();
  renderTerminalTabs();
}
function renderTerminalTabs(){
  const entries=terminalTabs();
  renderSshTabs(entries);renderWorkspaceGroupTabs(entries);
}
function focusTerminalSurface(editable=!input.disabled){
  (editable?imeInput:canvas).focus({preventScroll:true});
}
// Parking the old view and rolling back a refused switch can each take an
// IPC round trip. Keep the original caller through all of those steps.
function attachFocusSource(){
  const pending=switchingSshView||mixedRestoreInProgress;
  return pending?pending.focusSource:document.activeElement;
}
// A disabled launch button can leave focus on body in WebKit. A different
// control, e.g. a sidebar search, owns any typing that started while waiting.
function canFocusOnAttach(source,unclaimedLaunch=false){
  const active=document.activeElement;
  // The initial window can map after the shell arrives. Prepare its empty
  // document for typing, but still respect a real blur or hidden window.
  return (active===source||active===document.body||active===imeInput||active===canvas)&&
    terminalWindowFocused(unclaimedLaunch&&active===document.body)&&!terminalPanel.hidden&&
    !panes.inert&&!document.querySelector('dialog:modal')?.open;
}
function focusTerminal(){
  if(terminalPanel.hidden)return;
  document.body.scrollTop=0;
  if(emptyTerminal.hidden)focusTerminalSurface();
  else open.focus({preventScroll:true});
}
function viewportPosition(width=CELL_WIDTH,height=CELL_HEIGHT){
  const {scrollLeft,scrollTop}=fitViewport;
  return [scrollLeft/width,scrollTop/height];
}
function scrollViewport([column,row],width=CELL_WIDTH,height=CELL_HEIGHT){
  fitViewport.scrollTo(Math.round(column*width),Math.round(row*height));
}
function rememberViewport(){
  if(!owner||state?.session!==owner.session||state.epoch!==owner.epoch)return;
  const position=viewportPosition();
  if(position.some(Boolean))viewportPositions.set(owner.session,position);
  else viewportPositions.delete(owner.session);
}
function restoreViewport(){
  scrollViewport(viewportPositions.get(owner?.session)??[0,0]);
}
function rememberLocalGeometry(frame){
  if(!frame||!localTabEpochs.has(frame.epoch)||localTabOwners.get(frame.epoch)?.session!==frame.session)return;
  const geometry={cols:frame.cols,rows:frame.rows.length};
  if(!validLocalGeometry(geometry))return;
  const old=localTabGeometry.get(frame.epoch);
  if(old?.rows===geometry.rows&&old?.cols===geometry.cols)return;
  localTabGeometry.set(frame.epoch,geometry);
  const saved=recordLocalLayout();
  // Only the successfully saved opening grid can have this object identity.
  if(saved===false&&old&&localStream?.openingGrid===old&&localStream.frame===frame)
    localStream.retryOpeningGrid=geometry;
}
function resetVisibleGroup(){
  displayedPaneGroup=null;nestedTree=null;splitEnabled=false;splitEpochs=[];tripleEpochs=[];
  splitLayout=allocateLayoutToken();
}
function captureVisibleGroup(){
  const selected=activePaneKey(),tree=owner?currentPaneTree():null;
  if(!paneRectangles(tree)?.has(selected))return;
  const mode=nestedTree?'nested':tripleIsVisible()?'triple':observerTarget()?'pair':undefined;
  const group=paneGroups.adopt(tree,{selected,id:displayedPaneGroup??paneGroups.groupOf(selected)??undefined,
    shares:{mode,splitShares,tripleShares}});
  if(group){
    displayedPaneGroup=group.id;
    const saved=previousLayouts.get(group.id);
    if(saved&&saved.keys.length!==group.panes.length)previousLayouts.delete(group.id);
  }
}
function showPaneGroup(key,force=false){
  if(!paneBinding(key))return;
  const group=paneGroups.activate(key);
  if(!group||(!force&&group.id===displayedPaneGroup))return;
  resetVisibleGroup();displayedPaneGroup=group.id;
  const {tree,panes,layout,shares}=group;
  if(panes.length<2)return;
  Object.assign(splitShares,shares.splitShares);Object.assign(tripleShares,shares.tripleShares);
  if(layout.kind==='pair'&&!mixedTree(tree,workspacePaneKeys)){
    splitEnabled=true;
    splitAxis=tree.arrangement==='rows'?'vertical':'horizontal';
    splitShares[splitAxis]=tree.share/10;
    splitEpochs=panes;
  }else if(layout.kind==='triple'&&threePanePreview&&!mixedTree(tree,workspacePaneKeys)){
    tripleEpochs=panes;
    tripleShares.columns=tree.share/10;tripleShares.rows=tree.second.share/10;
  }else nestedTree=tree;
}
function pruneVisibleGroup(){
  if(owner&&paneBinding(activePaneKey()))showPaneGroup(activePaneKey(),true);
  else resetVisibleGroup();
}
function promoteDissolvedPanes(previous){
  const remaining=paneRectangles(currentPaneTree());
  for(const key of paneRectangles(previous)?.keys()??[]){
    if(!remaining?.has(key)&&paneBinding(key))paneGroups.promote(key);
  }
}
function recordLocalLayout(openingGrid,{renderGroups=true}={}){
  layoutDirectories?.request();
  if(!restoringLocalLayout&&!mixedRestoreInProgress&&!changingTab&&!settingSplit){
    captureVisibleGroup();
    if(renderGroups)renderWorkspaceGroupTabs();
  }
  if(protectSavedLayout){renderSavedLayout();return;}
  // For a fresh workspace the PTY can already confirm its opening geometry.
  // Save one complete checkpoint instead of rewriting it before the first ACK.
  // A different painted grid still replaces this one in rememberLocalGeometry.
  if(validLocalGeometry(openingGrid)&&!savedLayout&&!savedWorkspace&&!savedGroupLayout&&
      !retainedLayoutBlocked&&!remoteShellTabs.has(epoch)&&!privatePane(epoch)){
    localTabGeometry.set(epoch,openingGrid);
    if(persistLocalLayout(false))return;
    // A smaller checkpoint may still fit. Let the first frame retry the full one.
    localTabGeometry.delete(epoch);
  }
  return persistLocalLayout(false);
}
function commitPaneLayout(){
  // Adopt the new group before deriving privacy, labels and split flags
  // for the sidebar. renderLocalTabs also refreshes the group buttons.
  recordLocalLayout(undefined,{renderGroups:false});
  renderLocalTabs();
}
function persistLocalLayout(deliberate){
  if(restoringLocalLayout||mixedRestoreInProgress||changingTab||settingSplit)return false;
  if([...sshTabsById.values()].some(record=>!record.catalogId))return false;
  const epochs=orderedLocalTabs();
  // Never checkpoint a remote command as a local shell with the remote label.
  if(epochs.some(number=>remoteShellTabs.has(number)))return false;
  const configurations=[];
  for(const number of epochs){
    const session=localTabOwners.get(number)?.session;
    const shell=localShellKinds.get(session);
    if(!shell)return false;
    configurations.push({...localTabMetadata.get(number),...(localTabDirectories.has(number)?{cwd:localTabDirectories.get(number)}:{}),shell,presentation:terminalChat.modeFor(session),paneId:localPaneIds.get(session)});
  }
  const selected=sshSession===null&&localTabEpochs.has(epoch)?epoch:lastLocalEpoch;
  const active=Math.max(0,epochs.indexOf(selected));
  const split=splitEnabled&&splitEpochs.length===2&&splitEpochs.every(number=>epochs.includes(number));
  const complete=epochs.every(number=>localTabGeometry.has(number));
  if((epochs.length>2||deliberate||configurations.some(tab=>tab.cwd!==undefined))&&!complete)return false;
  const next=epochs.length?{tabs:configurations,active,split}:null;
  if(next&&complete){
    next.tabs=configurations.map((tab,index)=>({...tab,geometry:localTabGeometry.get(epochs[index])}));
    next.panes=split?splitEpochs.map(number=>epochs.indexOf(number)):[];
    if(nestedTree&&!isMixedTree()){next.tree=mapPaneTree(nestedTree,value=>epochs.indexOf(value)+1);next.split=false;next.panes=[];}
  }
  if(threePanePreview&&tripleEpochs.length){
    if(!complete||!epochs.includes(selected)||(deliberate&&!canSaveRecoveredTriple()))return false;
    const triple=tripleEpochs.map(number=>epochs.indexOf(number));
    if(triple.some(index=>index<0))return false;
    const preview={tabs:next.tabs,active,triple};
    if(!saveCurrentWorkspace(next,epochs,true,()=>saveThreePaneLayout(compatibleLocalPresentation(preview))))return false;
    savedLayout=preview;
    if(deliberate)protectSavedLayout=false;
    renderSavedLayout();return true;
  }
  const stored=saveCurrentWorkspace(next,epochs,complete,
    ()=>saveLocalShellLayout(compatibleLocalPresentation(next))&&(!threePanePreview||saveThreePaneLayout(null)));
  if(!stored)return false;
  savedLayout=next;
  if(localStream?.retryOpeningGrid)localStream.retryOpeningGrid=null;
  if(deliberate)protectSavedLayout=false;
  renderSavedLayout();
  return stored;
}
saveRecoveredLayout.addEventListener('click',()=>{
  if(!canSaveRecoveredLayout())return;
  status.textContent=persistLocalLayout(true)?'Saved current shell tabs.':'Could not save current tabs.';
});
function observerTarget(){
  if(nestedTree||tripleIsVisible()||!splitEnabled||!owner||sshSession!==null||localTabEpochs.size<2||!splitEpochs.includes(epoch))return null;
  const other=splitEpochs.find(number=>number!==epoch&&localTabEpochs.has(number));
  return other===undefined?null:{epoch:other,layout:splitLayout};
}
function nestedIsVisible(){
  const rectangles=paneRectangles(nestedTree);
  return !!owner&&!!rectangles&&rectangles.size>=2&&rectangles.has(activePaneKey())&&
    (isMixedTree()||sshSession===null&&localTransport==='channel');
}
function currentPaneTree(){
  if(nestedTree)return nestedTree;
  if(tripleIsVisible()){
    const tree=retainedPaneTree(tripleEpochs,splitAxis,true);
    tree.share=tripleShares.columns*10;tree.second.share=tripleShares.rows*10;return tree;
  }
  if(observerTarget()){
    const tree=retainedPaneTree(splitEpochs,splitAxis);tree.share=splitShares[splitAxis]*10;return tree;
  }
  return epoch===null?null:{epoch:activePaneKey()};
}
function focusedPaneBranch(node=nestedTree){
  if(!node||Object.hasOwn(node,'epoch'))return null;
  if(node.first.epoch===activePaneKey()||node.second.epoch===activePaneKey())return node;
  return focusedPaneBranch(node.first)??focusedPaneBranch(node.second);
}
function renderNestedGeometry(){
  const preview=dividerDrag?.branch&&dividerCurrent(dividerDrag)?dividerDrag:null;
  const {rectangles,dividers}=nestedPaneGeometry(nestedTree,preview);
  const active=activePaneKey(), peers=[...rectangles.keys()].filter(value=>value!==active);
  const place=(section,value)=>{
    const {x,y,width,height}=rectangles.get(value);
    section.style.setProperty('--pane-x',`${x*100}%`);
    section.style.setProperty('--pane-y',`${y*100}%`);
    section.style.setProperty('--pane-width',`${width*100}%`);
    section.style.setProperty('--pane-height',`${height*100}%`);
  };
  place(activePane,active);
  peers.forEach((value,index)=>place(passivePanes[index].section,value));
  dividers.forEach((divider,index)=>{
    let slot=nestedDividers[index];
    if(!slot){
      const handle=document.createElement('div');
      handle.className='pane-divider nested-pane-divider';
      handle.setAttribute('aria-hidden','true');
      slot={handle};
      nestedDividers.push(slot);
      bindDivider(handle,slot);
      panes.append(handle);
    }
    slot.divider=divider;
    const {handle}=slot;
    handle.dataset.axis=divider.branch.arrangement;
    handle.style.left=`${divider.x*100}%`;
    handle.style.top=`${divider.y*100}%`;
    handle.style.setProperty('--nested-divider-length',`${divider.length*100}%`);
    handle.hidden=!!maximizedPane||splitToggle.disabled;
  });
  for(const {handle} of nestedDividers.slice(dividers.length))handle.hidden=true;
  const branch=focusedPaneBranch();
  splitBalanceControl.hidden=!branch||!!maximizedPane;
  splitBalance.disabled=splitBalanceControl.hidden||splitToggle.disabled;
  if(branch){
    const columns=branch.arrangement==='columns';
    const share=preview?.branch===branch?preview.share:branch.share;
    splitBalanceLabel.textContent=columns?'Left sibling width':'Top sibling height';
    splitBalance.value=String(share/10);
    splitBalance.setAttribute('aria-valuetext',columns
      ?`${share/10}% left, ${(1000-share)/10}% right`:`${share/10}% top, ${(1000-share)/10}% bottom`);
  }
  return peers;
}
function renderNested(){
  const visible=nestedIsVisible();
  panes.dataset.nested=visible?'true':'';
  if(!visible){
    for(const {handle} of nestedDividers)handle.hidden=true;
    mixedFrames.clear();mixedBindings=[];clearInterval(mixedFrameTimer);mixedFrameTimer=null;
    if(nestedTree)for(const {section} of passivePanes)section.hidden=true;
    for(const section of [activePane,...passivePanes.map(pane=>pane.section)]){
      for(const name of ['--pane-x','--pane-y','--pane-width','--pane-height'])section.style.setProperty(name,'');
    }
    return;
  }
  renderPaneMaximize(true);
  const peers=renderNestedGeometry();
  if(isMixedTree()){
    passiveSurfaces.reconcile([]);
    const bindings=peers.map((key,index)=>({...paneBinding(key),canvas:passivePanes[index].canvas,layout:allocateLayoutToken()}));
    mixedBindings=mixedFrames.reconcile(bindings);
    if(mixedFrameTimer===null)mixedFrameTimer=setInterval(()=>{if(!document.hidden)void mixedFrames.poll();},100);
    passiveTargets=peers.map(key=>({epoch:key}));
    void mixedFrames.poll();
  }else{
    mixedFrames.clear();mixedBindings=[];clearInterval(mixedFrameTimer);mixedFrameTimer=null;
    passiveTargets=passiveSurfaces.reconcile(peers.map((value,index)=>({leaf:`pane-${value}`,epoch:value,
    session:localTabOwners.get(value).session,canvas:passivePanes[index].canvas})));
  }
  passivePanes.forEach(({section,focus},index)=>{
    const value=peers[index];section.hidden=value===undefined;focus.disabled=splitToggle.disabled||value===undefined;
    if(value!==undefined)focus.textContent=`Focus ${paneBinding(value)?.label??'Disconnected pane'}`;
  });
  peerPane.hidden=true;
  for(const control of [splitStackControl,paneDivider,stackDivider])control.hidden=true;
}
function tripleIsVisible(){
  return threePanePreview&&!!owner&&sshSession===null&&localTransport==='channel'&&tripleEpochs.length===3&&
    tripleEpochs.includes(epoch)&&tripleEpochs.every(value=>localTabOwners.has(value));
}
function knownLocalEpochs(){
  return [...localTabEpochs].filter(value=>localTabOwners.has(value)).sort((a,b)=>a-b);
}
function tripleCandidates(){
  const hidden=privatePane(epoch);
  return knownLocalEpochs().filter(key=>paneGroups.groupOf(key)===displayedPaneGroup||
    canMergeSingleton(key,hidden));
}
function renderTriple(disabled){
  const visible=tripleIsVisible();
  if(nestedTree){
    tripleToggle.hidden=tripleToggle.disabled=true;
    tripleToggle.setAttribute('aria-pressed','false');
    tripleToggle.textContent='Three panes';
    panes.dataset.triple=activePane.dataset.slot='';
    for(const {section} of passivePanes)section.dataset.slot='';
    return;
  }
  tripleToggle.hidden=!threePanePreview||sshSession!==null||!visible&&tripleCandidates().length<3;
  tripleToggle.disabled=disabled||tripleToggle.hidden||!localStream?.ready;
  tripleToggle.setAttribute('aria-pressed',String(visible));
  tripleToggle.textContent=visible?'Leave three panes':'Three panes';
  panes.dataset.triple=visible?'true':'';
  activePane.dataset.slot=visible?String(tripleEpochs.indexOf(epoch)):'';
  const peers=visible?tripleEpochs.flatMap((value,slot)=>value===epoch?[]:[{value,slot}]):[];
  passiveTargets=passiveSurfaces.reconcile(peers.map(({value,slot},index)=>({
    leaf:`live-slot-${slot}`,epoch:value,session:localTabOwners.get(value).session,canvas:passivePanes[index].canvas,
  })));
  passivePanes.forEach(({section,focus},index)=>{
    const peer=peers[index];
    section.hidden=!peer;
    section.dataset.slot=peer?String(peer.slot):'';
    focus.disabled=disabled||!peer;
    if(peer)focus.textContent=`Focus ${paneBinding(peer.value)?.label??'Disconnected pane'}`;
  });
}
function renderPaneMaximize(hasPeers){
  if(!hasPeers||owner!==maximizedPane?.owner||splitLayout!==maximizedPane?.layout||changingTab||recovery)
    maximizedPane=null;
  const zoomed=maximizedPane!==null;
  panes.dataset.maximized=zoomed?'true':'';
  maximizePane.hidden=!hasPeers;
  maximizePane.disabled=!hasPeers||splitToggle.disabled;
  maximizePane.setAttribute('aria-pressed',String(zoomed));
  maximizePane.textContent=zoomed?'Restore split':'Maximize pane';
}
function trackMaximizedScroll(){
  const bookmark=maximizedPane?.viewport;
  if(!bookmark?.maximized||fitSize.checked||maximizedPane.owner!==owner||
     maximizedPane.layout!==splitLayout||bookmark.frameLayout!==visibleLiveFrame()?.layout)return null;
  const {scrollLeft,scrollTop,scrollWidth,scrollHeight,clientWidth,clientHeight}=fitViewport;
  const [column,row]=bookmark.maximized;
  const left=Math.min(Math.round(column*CELL_WIDTH),Math.max(0,scrollWidth-clientWidth));
  const top=Math.min(Math.round(row*CELL_HEIGHT),Math.max(0,scrollHeight-clientHeight));
  bookmark.changed[0]||=left!==Math.round(scrollLeft);
  bookmark.changed[1]||=top!==Math.round(scrollTop);
  return bookmark;
}
function togglePaneMaximize(){
  if(maximizePane.disabled||maximizePane.hidden)return;
  // The live tree and passive observers stay in place. Changing the
  // writer or replacing the layout automatically leaves the zoomed view.
  let restore=null;
  if(maximizedPane){
    const bookmark=trackMaximizedScroll();
    if(bookmark){
      const current=viewportPosition();
      restore=bookmark.split.map((position,axis)=>bookmark.changed[axis]?current[axis]:position);
    }
    maximizedPane=null;
  }else{
    const frame=visibleLiveFrame();
    const position=frame&&!fitSize.checked?viewportPosition():null;
    const viewport=position?.some(Boolean)?{split:position,frameLayout:frame.layout,maximized:null,changed:[false,false]}:null;
    maximizedPane={owner,layout:splitLayout,viewport};
  }
  renderSplit();
  if(maximizedPane?.viewport)maximizedPane.viewport.maximized=viewportPosition();
  if(restore)scrollViewport(restore);
  commandPalette.refreshAvailability();
}
maximizePane.addEventListener('click',togglePaneMaximize);
function renderSplit(){
  renderMixedPaneChoices();
  panes.classList.toggle('private-tab-title',privateGroup(paneGroups.snapshot(displayedPaneGroup)));
  const target=observerTarget();
  splitToggle.disabled=!owner||sshSession!==null&&!isMixedTree()||!!changingTab||!!recovery||restoringLocalLayout||settingSplit;
  for(const id of ['#split-focused-columns','#split-focused-rows'])document.querySelector(id).disabled=splitToggle.disabled;
  renderTriple(splitToggle.disabled);
  const splitVisible=!!target||tripleIsVisible()||nestedIsVisible();
  splitToggle.setAttribute('aria-pressed',String(splitVisible));
  // A subscription can finish between press and release. WebKit drops
  // the click if the text node under the pointer is replaced mid-press.
  const splitLabel=splitVisible?'Single pane':'Split';
  if(splitToggle.textContent!==splitLabel)splitToggle.textContent=splitLabel;
  const first=splitEpochs[0]===epoch;
  panes.dataset.split=target?(splitAxis==='vertical'?(first?'top':'bottom'):(first?'left':'right')):'';
  peerPane.hidden=!target;
  const triple=tripleIsVisible();
  renderPaneMaximize(Boolean(target||triple||nestedIsVisible()));
  splitBalanceControl.hidden=!!maximizedPane||(!target&&!triple);
  splitBalance.disabled=splitBalanceControl.hidden||splitToggle.disabled;
  splitStackControl.hidden=!!maximizedPane||!triple;
  splitStackBalance.disabled=splitStackControl.hidden||splitToggle.disabled;
  paneDivider.hidden=(!target&&!triple)||!!maximizedPane||splitToggle.disabled;
  stackDivider.hidden=!triple||paneDivider.hidden;
  if(dividerDrag&&!dividerCurrent(dividerDrag))finishDivider();
  if(target||triple)renderSplitBalance(triple);
  renderNested();
  paneLayouts.hidden=maximizePane.hidden||!!maximizedPane;
  paneToTab.hidden=paneMapButton.hidden=paneLayouts.hidden;
  paneToTab.disabled=paneMapButton.disabled=paneLayouts.hidden||splitToggle.disabled;
  paneMap?.check();
  refreshPaneLayouts();
  const heading=document.querySelector('#active-pane-heading');
  heading.hidden=!owner||!(target||triple||nestedIsVisible());heading.disabled=splitToggle.disabled;
  heading.textContent=owner?(paneBinding(activePaneKey())?.label??`Shell ${epoch}`):'Active shell';heading.dataset.paneDragSource=String(activePaneKey());heading.dataset.paneDragKind='pane';
  focusPeer.dataset.paneDragSource=String(target?.epoch);focusPeer.dataset.paneDragKind='pane';
  passivePanes.forEach(({focus},index)=>{focus.dataset.paneDragSource=String(passiveTargets[index]?.epoch);focus.dataset.paneDragKind='pane';});
  focusPeer.disabled=splitToggle.disabled;
  if(target)focusPeer.textContent=`Focus ${paneBinding(target.epoch)?.label??'Disconnected pane'}`;
  if(peerState&&peerState.epoch!==target?.epoch){
    peerState=null;clearPaint(peerCanvas);delete peerCanvas.dataset.geometry;
  }
}
function renderSplitBalance(triple=false){
  const key=triple?'columns':splitAxis;
  const share=dividerDrag?.key===key?dividerDrag.share:triple?tripleShares.columns:splitShares[splitAxis];
  const rows=!triple&&splitAxis==='vertical';
  splitBalanceLabel.textContent=rows?'Top pane height':'Left pane width';
  splitBalance.value=String(share);
  splitBalance.setAttribute('aria-valuetext',splitShareAriaText(share,rows));
  panes.style.setProperty('--first-pane-share',`${share}fr`);
  panes.style.setProperty('--second-pane-share',`${100-share}fr`);
  paneDivider.dataset.axis=rows?'rows':'columns';
  panes.style.setProperty('--pane-divider-offset',dividerOffsetCss(share));
  if(triple){
    const top=dividerDrag?.key==='rows'?dividerDrag.share:tripleShares.rows;
    panes.style.setProperty('--pane-stack-divider-offset',dividerOffsetCss(top));
    splitStackBalance.value=String(top);
    splitStackBalance.setAttribute('aria-valuetext',`${top}% top right, ${100-top}% bottom right`);
    panes.style.setProperty('--top-stack-share',`${top}fr`);
    panes.style.setProperty('--bottom-stack-share',`${100-top}fr`);
  }
}
function dividerKey(handle,triple){
  return handle===stackDivider?'rows':triple?'columns':splitAxis;
}
function dividerCurrent(drag){
  if(drag.handle.hidden||owner!==drag.owner||splitLayout!==drag.layout||maximizedPane||splitToggle.disabled)return false;
  if(drag.branch)return nestedTree===drag.tree&&drag.slot.divider.branch===drag.branch;
  const triple=tripleIsVisible();
  return triple===drag.triple&&dividerKey(drag.handle,triple)===drag.key;
}
function finishDivider(event, commit=false){
  const drag=dividerDrag;
  if(!drag||event&&(event.currentTarget!==drag.handle||event.pointerId!==drag.pointerId))return;
  let changed=false;
  if(commit&&dividerCurrent(drag)){
    const share=dividerShare(event,drag);
    const shares=drag.triple?tripleShares:splitShares;
    if(share!==null&&share!==(drag.branch?.share??shares[drag.key])){
      if(drag.branch)drag.branch.share=share;
      else{
        shares[drag.key]=share;
        writePreference(drag.triple?tripleShareKeys[drag.key]:splitShareKey(drag.key),String(share));
      }
      changed=true;
    }
  }
  dividerDrag=null;
  delete drag.handle.dataset.dragging;
  if(drag.handle.hasPointerCapture?.(drag.pointerId))drag.handle.releasePointerCapture(drag.pointerId);
  if(drag.branch){
    if(nestedIsVisible())renderNestedGeometry();
    if(changed)requestFit();
  }else if(!splitBalanceControl.hidden)renderSplitBalance(tripleIsVisible());
  if(changed)recordLocalLayout();
}
function bindDivider(handle,slot=null){
  handle.addEventListener('pointerdown',event=>{
    if(dividerDrag||handle.hidden||!event.isPrimary||event.button!==0)return;
    const triple=tripleIsVisible(), branch=slot?.divider.branch, key=dividerKey(handle,triple);
    const rows=branch?branch.arrangement==='rows':key==='rows'||key==='vertical';
    const box=panes.getBoundingClientRect(), dimension=rows?box.height:box.width;
    const span=branch?dimension*slot.divider.extent:dimension-6, origin=rows?event.clientY:event.clientX;
    if(!Number.isFinite(origin)||!Number.isFinite(span)||span<=0)return;
    try{handle.setPointerCapture(event.pointerId);}catch{return;}
    event.preventDefault();
    const initial=branch?.share??(triple?tripleShares:splitShares)[key];
    dividerDrag={handle,owner,layout:splitLayout,triple,key,branch,slot,tree:nestedTree,rows,
      pointerId:event.pointerId,origin,span,initial,share:initial};
    handle.dataset.dragging='true';
  });
  handle.addEventListener('pointermove',event=>{
    const drag=dividerDrag;
    if(!drag||drag.handle!==handle||event.pointerId!==drag.pointerId)return;
    if(!dividerCurrent(drag)){finishDivider(event);return;}
    const share=dividerShare(event,drag);
    if(share!==null&&share!==drag.share){
      drag.share=share;
      if(drag.branch)renderNestedGeometry();
      else renderSplitBalance(drag.triple);
    }
  });
  handle.addEventListener('pointerup',event=>finishDivider(event,true));
  handle.addEventListener('pointercancel',event=>finishDivider(event));
  handle.addEventListener('lostpointercapture',event=>finishDivider(event));
  handle.addEventListener('dblclick',()=>{if(!handle.hidden)void adjustPanes(equalizePaneTree);});
}
for(const handle of [paneDivider,stackDivider])bindDivider(handle);
globalThis.addEventListener?.('blur',()=>finishDivider());

splitBalance.addEventListener('input',()=>{
  if(nestedIsVisible()){
    const branch=focusedPaneBranch(),share=splitShareValue(splitBalance.value);
    if(branch&&share!==null&&!splitBalance.disabled){
      finishDivider();
      branch.share=share*10;
      renderNested();refreshPaneLayouts();
      requestFit();
    }
    return;
  }
  const triple=tripleIsVisible();
  if(splitBalance.disabled||(!triple&&!observerTarget()))return;
  const share=splitShareValue(splitBalance.value);
  if(share===null)return;
  finishDivider();
  if(triple)tripleShares.columns=share;
  else splitShares[splitAxis]=share;
  renderSplitBalance(triple);refreshPaneLayouts();
});
splitStackBalance.addEventListener('input',()=>{
  if(splitStackBalance.disabled||!tripleIsVisible())return;
  const share=splitShareValue(splitStackBalance.value);
  if(share===null)return;
  finishDivider();
  tripleShares.rows=share;
  renderSplitBalance(true);refreshPaneLayouts();
  // Update geometry but do not recreate observers or switch the input owner.
});
splitBalance.addEventListener('change',()=>{
  if(nestedIsVisible()){recordLocalLayout();return;}
  // A drag may generate many input events. Persist only the committed value.
  const triple=tripleIsVisible();
  if(splitBalance.disabled||(!triple&&!observerTarget()))return;
  const share=splitShareValue(splitBalance.value);
  const current=triple?tripleShares.columns:splitShares[splitAxis];
  if(share!==null&&share===current)
    writePreference(triple?tripleShareKeys.columns:splitShareKey(splitAxis),String(share));
  recordLocalLayout();
});
splitStackBalance.addEventListener('change',()=>{
  if(splitStackBalance.disabled||!tripleIsVisible())return;
  const share=splitShareValue(splitStackBalance.value);
  if(share!==null&&share===tripleShares.rows)writePreference(tripleShareKeys.rows,String(share));
  recordLocalLayout();
});
let localTabButtons=[];
let terminalClipboard=null;
let terminalFiles=null;
let quickSelect=null;
let selectionReplace=null;
function renderLocalTabs(focusActive=false) {
  quickSelect?.updateOwner();
  selectionReplace?.updateOwner();
  terminalCloseReview?.refresh();
  terminalClipboard?.updateOwner();
  terminalFiles?.updateOwner();
  // Capture the old transcript before changing the split or hiding its
  // controls. WebKit clamps both scroll offsets as the pane geometry changes.
  blocks.updateOwner();
  renderTerminalStage();
  renderSavedLayout();
  renderSplit();
  history.updateSearchControls();
  refreshTerminalControls();
  terminalFocus.refresh();
  tabs.hidden=!invoke||sshSession!==null||!localTabEpochs.size||(!owner&&showLocal.disabled&&!changingTab);
  newTab.disabled=newJshTab.disabled=!canLaunchLocalTab();
  newIntegrated.disabled=owner?newJshTab.disabled:openIntegrated.disabled;
  document.querySelector('#local-tab-actions').hidden=tabs.hidden;
  // Keep a draft during an unconfirmed switch, never in another pane's menu.
  if(tabRename.dataset.epoch&&(!owner||sshSession!==null||tabRename.dataset.epoch!==String(epoch))){
    tabRename.hidden=true;
    tabRename.elements.title.value='';
    delete tabRename.dataset.epoch;
  }
  retryTab.hidden=!changingTab||changingTab.busy||restoringLocalLayout;
  if(tabs.hidden){
    for(const tab of localTabButtons){
      const number=Number(tab.dataset.epoch),group=paneGroup(number);
      if(privateGroup(group))setTabLabel(tab,privacyPaneLabel(number,group),'');
    }
    if(!localTabEpochs.size&&localTabButtons.length){
      localTabButtons=[];
      tabList.replaceChildren();
    }
    return;
  }
  const numbers=orderedLocalTabs();
  // A refresh with the same roster must not detach a button that is
  // focused or between native pointer-down and click.
  if(localTabButtons.length!==numbers.length||
      numbers.some((number,index)=>localTabButtons[index].dataset.epoch!==String(number))){
    localTabButtons=numbers.map(number=>{
      const tab=document.createElement('button');
      tab.type='button';tab.dataset.epoch=String(number);tab.dataset.paneDragSource=String(number);tab.dataset.paneDragKind='tab';
      tab.addEventListener('click',()=>{
        if(tabs.hidden||tab.disabled||!localTabButtons.includes(tab))return;
        if(number===epoch)focusTerminal();
        else startLocalTab(number,{focusTerminal:true});
      });
      return tab;
    });
    tabList.replaceChildren(...localTabButtons);
  }
  let activeButton=null;
  const disabled=!!pendingTerminalClose||changingTab!==null||recovery!==null||settingSplit||restoringLocalLayout;
  localTabButtons.forEach((tab,index)=>{
    const number=numbers[index];
    const meta=localTabMetadata.get(number)??{};
    const group=paneGroup(number);
    const label=(meta.pinned?'📌 ':'')+(meta.marked?'★ ':'')+paneTitle(number,group);
    setTabLabel(tab,label,directoryForTab(number,group),{
      ...publicPaneMode(number,group),kind:remoteShellTabs.get(number)||'local',
      pinned:!!meta.pinned,marked:!!meta.marked,split:group?.panes.length>1,
      paneCount:group?.panes.length??1,private:privateGroup(group),
    });
    setTabState(tab,number===epoch,disabled);
    if(number===epoch)activeButton=tab;
  });
  for(const control of document.querySelectorAll('#local-tab-actions button'))control.disabled=disabled||!owner;
  closeMarkedButton.disabled=!canCloseMarkedTabs();
  document.querySelector('#local-tab-duplicate').disabled=disabled||!owner||localTabEpochs.size>=MAX_LOCAL_SHELLS;
  document.querySelector('#local-tab-rename-open').disabled=disabled||!owner||privatePane(epoch);
  document.querySelector('#local-tab-pin').setAttribute('aria-pressed',String(!!localTabMetadata.get(epoch)?.pinned));
  document.querySelector('#local-tab-mark').setAttribute('aria-pressed',String(!!localTabMetadata.get(epoch)?.marked));
  if(focusActive)activeButton?.focus();
}
function validatePeerFrame(frame,target){
  const session=localTabOwners.get(target.epoch)?.session??frame?.session;
  if(typeof session!=='string'||!/^[a-f0-9]{32}$/.test(session))throw new Error('invalid inactive shell');
  const next=acceptFull(null,frame,{session,epoch:target.epoch});
  return peerState?.epoch===next.epoch&&peerState.revision>=next.revision?null:next;
}
function validateChannelPeer(preview,target,frameVersion){
  const session=localTabOwners.get(target.epoch)?.session;
  if(typeof session!=='string'||!/^[a-f0-9]{32}$/.test(session))throw new Error('invalid inactive shell');
  const delta=preview.frame?.kind==='delta';
  const next=acceptChannelPayload(delta?peerState:null,preview,{session,epoch:target.epoch,frameVersion},!delta);
  return peerState?.epoch===next.epoch&&BigInt(peerState.revision)>=BigInt(next.revision)?null:next;
}
function paintPeer(frame){
  if(!frame)return;
  paint(peerCanvas,frame);peerState=frame;
  updatePreviewGeometry(peerCanvas,frame);
  rememberLocalGeometry(frame);
}
function sameObservation(left,right){
  return left?.epoch===right?.epoch&&left?.layout===right?.layout;
}
function desiredObservers(){
  if(isMixedTree())return {multi:false,targets:[null,null]};
  return nestedIsVisible()||tripleIsVisible()?{multi:true,targets:passiveTargets}:{multi:false,targets:[observerTarget(),null]};
}
function sameObservers(left,right){
  return left.multi===right.multi&&left.targets.length===right.targets.length&&left.targets.every((target,index)=>sameObservation(target,right.targets[index]));
}
async function syncObserver(stream){
  if(localStream!==stream||!stream.ready)return;
  if(stream.adjusting)return stream.adjusting;
  stream.adjusting=(async()=>{
    let wanted=desiredObservers();
    while(localStream===stream&&!sameObservers(stream.observers,wanted)){
      const authority={owner:stream.owner,streamId:stream.channel.id};
      if(wanted.multi)await invoke('set_local_observers',{...authority,observers:wanted.targets});
      else await invoke('set_local_observer',{...authority,observer:wanted.targets[0]});
      stream.observers=wanted;wanted=desiredObservers();
    }
  })();
  try{await stream.adjusting;}finally{stream.adjusting=null;requestFit();}
}
async function toggleTriple(){
  if(tripleToggle.disabled)return;
  const attachment=owner,stream=localStream;
  const known=tripleCandidates();
  if(!stream?.ready||!known.includes(epoch)||known.length<3)return;
  const old=tripleEpochs,previous=currentPaneTree();
  splitLayout=allocateLayoutToken();
  tripleEpochs=old.length?[]:known.slice(0,3);
  if(tripleEpochs.length&&!tripleEpochs.includes(epoch))tripleEpochs[2]=epoch;
  settingSplit=true;renderSplit();renderSavedLayout();
  try{await syncObserver(stream);if(old.length&&!tripleEpochs.length)promoteDissolvedPanes(previous);}
  catch(error){
    if(owner===attachment&&localStream===stream){
      tripleEpochs=old;splitLayout=allocateLayoutToken();renderSplit();
      stream.observers={multi:!desiredObservers().multi,targets:[null,null]};
      try{await syncObserver(stream);}catch{ /* Output authority is unchanged. */ }
      if(owner===attachment)status.textContent=`Three panes unavailable: ${String(error?.message??error)}`;
    }
  }finally{settingSplit=false;commitPaneLayout();}
}
tripleToggle.addEventListener('click',toggleTriple);
passivePanes.forEach(({focus,canvas:surface},index)=>{
  const select=()=>{
    const target=passiveTargets[index];
    if(target&&!focus.disabled)return selectWorkspacePane(target.epoch);
  };
  focus.addEventListener('click',select);
  surface.addEventListener('click',select);
});
const paneIntent=paneInputIntent();
// Even a brief trip to another control retires a deferred switch. Checking
// activeElement only when the receipt arrives would miss a round trip.
document.addEventListener('focusout',()=>paneIntent.cancel());
function deferPaneIntent(available,run,expired){
  const queue=keyQueue, attachment=owner, focus=document.activeElement, layout=splitLayout;
  if(queue.pending===0||queue.locked||input.disabled)return false;
  paneIntent.defer(queue,
    ()=>ownsInput(attachment,queue)&&!queue.locked&&!input.disabled&&
      !document.hidden&&!terminalPanel.hidden&&pasteReviewPanel.hidden&&!commandPalette.isOpen()&&
      !ime.isComposing()&&document.activeElement===focus&&splitLayout===layout&&available(),
    run,expired);
  return true;
}
async function splitFocused(arrangement,{legacyFirst=false}={}){
  if(pendingTerminalClose)return;
  if(legacyFirst&&!nestedTree&&!tripleIsVisible()&&!observerTarget())return setSplit(arrangement==='rows'?'vertical':'horizontal');
  if(splitToggle.disabled)return;
  if(localTabInputPending()){
    deferPaneIntent(()=>!splitToggle.disabled,()=>splitFocused(arrangement),
      ()=>{status.textContent='Input is still finishing. Try splitting again.';});
    return;
  }
  if(!localStream?.ready){status.textContent='Splitting requires the live local output stream.';return;}
  const tree=currentPaneTree(),rectangles=paneRectangles(tree),source=owner,originGroup=displayedPaneGroup;
  if(!rectangles||rectangles.size>=MAX_LOCAL_SHELLS){status.textContent='Eight panes are already visible.';return;}
  let added=parkedSingleton(rectangles);
  if(added===undefined){
    if(localTabEpochs.size>=MAX_LOCAL_SHELLS){status.textContent='Close a parked tab before adding another pane.';return;}
    const launched=await startLocalTab(null,{focusTerminal:true,configuration:{shell:localShellKinds.get(source.session),presentation:terminalChat.modeFor(source.session)}});
    if(!launched||owner!==launched||changingTab||sshSession!==null||paneGroups.groupOf(source.epoch)!==originGroup||
       paneGroups.snapshot(paneGroups.groupOf(launched.epoch))?.panes.length!==1)return;
    added=launched.epoch;
  }
  const next=splitPaneTree(tree,source.epoch,added,arrangement);
  if(!next)return;
  displayedPaneGroup=originGroup;
  nestedTree=next;splitEnabled=false;splitEpochs=[];tripleEpochs=[];splitLayout=allocateLayoutToken();
  renderSplit();
  try{if(localStream)await syncObserver(localStream);commitPaneLayout();}
  catch(error){status.textContent=`Split output unavailable: ${String(error?.message??error)}`;}
}
document.querySelector('#split-focused-columns').addEventListener('click',()=>splitFocused('columns'));
document.querySelector('#split-focused-rows').addEventListener('click',()=>splitFocused('rows'));
function canMergeSingleton(key,privateDestination){
  const group=paneGroup(key);
  // Automatic splits adopt a pane under the destination tab's metadata.
  // Leave named, marked and pinned tabs alone until the user picks one.
  if(group?.metadata.title||group?.metadata.marked||group?.metadata.pinned)return false;
  return group?.panes.length===1&&(privateDestination||!privateGroup(group));
}
function parkedSingleton(current){
  const hidden=privatePane(activePaneKey());
  return orderedLocalTabs().find(key=>!current?.has(key)&&canMergeSingleton(key,hidden));
}
async function setSplit(axis,seed=null){
  if(pendingTerminalClose)return;
  paneIntent.cancel();
  if(splitToggle.disabled)return;
  paneMenu.open=false;
  if(historyPanel.open&&!inPlaceHistory)closeHistory(false);
  workbench.hideOverlay();
  const previous=currentPaneTree(),current=paneRectangles(previous);
  const parked=axis&&!seed&&!splitEnabled?parkedSingleton(current):undefined;
  if(axis&&!seed&&!splitEnabled&&parked===undefined){
    if(localTabEpochs.size>=MAX_LOCAL_SHELLS){status.textContent='Close a parked shell before adding another pane.';return;}
    const configuration={shell:localShellKinds.get(owner.session)??'plain',presentation:terminalChat.modeFor(owner.session)};
    const source={axis,group:displayedPaneGroup,pane:epoch};
    const start=()=>startLocalTab(null,{configuration,focusTerminal:true,splitOnActivate:source});
    // Ctrl+Shift+D can arrive while Enter (or its release) still has a PTY
    // receipt outstanding. Respect the existing no-switch-before-ACK gate.
    if(deferPaneIntent(()=>!splitToggle.disabled&&localTabEpochs.has(source.pane)&&localTabEpochs.size<MAX_LOCAL_SHELLS,start,
      ()=>{status.textContent='Input is still finishing. Try splitting again.';}))return;
    return start();
  }
  if(axis&&splitEnabled&&splitAxis===axis&&!tripleIsVisible())return;
  if(seed&&(paneGroups.groupOf(seed.pane)!==seed.group||current?.size!==1))return;
  if(seed)displayedPaneGroup=seed.group;
  nestedTree=null;tripleEpochs=[];
  if(axis){
    splitAxis=axis;
    writePreference('aether.split-axis',axis);
  }
  if(axis&&!splitEnabled)splitEpochs=seed?[seed.pane,epoch]:[epoch,parked].sort((a,b)=>orderedLocalTabs().indexOf(a)-orderedLocalTabs().indexOf(b));
  if(!axis)splitEpochs=[];
  splitEnabled=!!axis;splitLayout=allocateLayoutToken();
  settingSplit=true;renderSplit();
  const attachment=owner;
  try{
    if(localStream)await syncObserver(localStream);
    else if(observerTarget()&&localTransport!=='recovery'){
      clearInterval(timer);timer=setInterval(poll,50);await poll();
    }
    if(!axis&&owner===attachment)promoteDissolvedPanes(previous);
  }
  catch(error){if(owner===attachment)status.textContent=`Split pane unavailable: ${String(error?.message??error)}`;}
  finally{settingSplit=false;commitPaneLayout();}
}
splitToggle.addEventListener('click',()=>setSplit(nestedTree||splitEnabled||tripleIsVisible()?null:'horizontal'));
function peerPreviewPoint(event){
  const source=localView(),observation=observerTarget(),frame=peerState;
  if(!source||!observation||!frame||focusPeer.disabled||panelObscuresPeer())return null;
  const target=localTabOwners.get(observation.epoch);
  if(!target||frame.epoch!==target.epoch||frame.session!==target.session)return null;
  const point=terminalCellAt(frame,peerCanvas,event.clientX,event.clientY);
  return point&&{frame,owner:source,target,layout:observation.layout,...point};
}
function panelObscuresPeer(){
  return terminalPanel.hidden||maximizedPane!==null||peerPane.hidden||document.hidden||document.hasFocus?.()===false;
}
function selectPeer(pointerReference=null){
  const target=observerTarget();
  if(!target||focusPeer.disabled)return;
  if(pointerReference&&(pointerReference.owner!==owner||pointerReference.layout!==target.layout||
      pointerReference.target!==localTabOwners.get(target.epoch)||pointerReference.frame!==peerState))return;
  return startLocalTab(target.epoch,{focusTerminal:true,pointerReference});
}
focusPeer.addEventListener('click',()=>selectPeer());
peerCanvas.addEventListener('click',event=>{if(!event?.defaultPrevented)selectPeer();});
function setTabRoster(records){
  let visibleChanged=false;
  for(const [number,attachment] of localTabOwners){
    if(records.includes(number))continue;
    visibleChanged ||= paneGroups.groupOf(number)===displayedPaneGroup;
    paneGroups.remove(number);
    localTabOwners.delete(number);localTabMetadata.delete(number);remoteShellTabs.delete(number);localDrafts.delete(attachment.session);workspaceLocalIds.delete(number);
    viewportPositions.delete(attachment.session);
    localShellKinds.delete(attachment.session);localPaneIds.delete(attachment.session);localTabGeometry.delete(number);localTabDirectories.delete(number);localTabTitles.delete(number);terminalChat.forget(attachment.session);
  }
  const retainedOrder=[...localTabEpochs].filter(number=>records.includes(number));
  localTabEpochs.clear();
  for(const number of [...retainedOrder,...records])localTabEpochs.add(number);
  if(visibleChanged)pruneVisibleGroup();
  renderLocalTabs();
  if(visibleChanged){
    recordLocalLayout();
    const stream=localStream;
    if(stream)void syncObserver(stream).catch(error=>{
      if(localStream===stream)status.textContent=`Split pane unavailable: ${String(error?.message??error)}`;
    });
  }
}
const commandLine=installCommandLine(document,input,send);
input.addEventListener('input',noteInputDuringClose);
input.addEventListener('compositionstart',noteInputDuringClose);
const {capture:captureCommandDraft,restore:restoreCommandDraft}=commandLine;
function rememberLocalDraft(attachment,draft=captureCommandDraft()) {
  if(draft)localDrafts.set(attachment.session,draft);
  else localDrafts.delete(attachment.session);
}
function restoreLocalDraft(attachment) {
  restoreCommandDraft(localDrafts.get(attachment.session));
}
function rememberLocalTab(attachment,configuration,paneId,remoteShell=false){
  lastLocalEpoch=attachment.epoch;
  localTabEpochs.add(attachment.epoch);
  localTabOwners.set(attachment.epoch,attachment);
  paneGroups.ensure(attachment.epoch);
  if(remoteShell&&!remoteShellTabs.has(attachment.epoch))remoteShellTabs.set(attachment.epoch,'remote');
  if(paneId!==undefined)localPaneIds.set(attachment.session,paneId);
  if(configuration){
    if(configuration.remoteHost)remoteShellTabs.set(attachment.epoch,configuration.remoteKind);
    localTabMetadata.set(attachment.epoch,Object.fromEntries(['title','pinned','marked'].filter(key=>configuration[key]!==undefined).map(key=>[key,configuration[key]])));
    if(configuration.cwd!==undefined)localTabDirectories.set(attachment.epoch,configuration.cwd);
    localShellKinds.set(attachment.session,configuration.shell);
    terminalChat.restoreMode(attachment.session,configuration.presentation);
  }
}
function selectLocal(){
  return roster.find(epoch=>String(epoch)===localSelection.value)??null;
}
function updateLocalSelection(){
  const target=selectLocal();
  attachLocal.disabled=target===null||target===epoch;
}
async function listLocalShellEpochs(){
  const records=await invoke('list_local_shells');
  if(!Array.isArray(records)||records.length>MAX_LOCAL_SHELLS)throw new Error('invalid local shell list');
  if(records.some(epoch=>!Number.isInteger(epoch)||epoch<=0||epoch>0xffffffff)||
      new Set(records).size!==records.length)throw new Error('invalid retained local shell');
  return records;
}
showLocal.addEventListener('click',async()=>{
  if(showLocal.disabled)return;
  const request=++localListRequest,attempt=generation;
  localOptions.hidden=true;attachLocal.disabled=openSecond.disabled=true;roster=[];
  try{
    const records=await listLocalShellEpochs();
    if(request!==localListRequest||generation!==attempt||showLocal.disabled)return;
    roster=records;
    if(!records.length)retainedLayoutBlocked=false;
    setTabRoster(records);
    const options=roster.map(epoch=>{
      const option=document.createElement('option');option.value=String(epoch);
      option.textContent='Local shell '+epoch+(epoch===owner?.epoch?' (current)':'');return option;
    });
    localSelection.replaceChildren(...options);
    localSelection.value=epoch===null&&roster.length===1?String(roster[0]):'';
    updateLocalSelection();
    attachLocal.textContent=epoch===null?'Reconnect selected view-only':'Switch to selected view-only';
    openSecond.disabled=epoch!==null||roster.length!==1;localOptions.hidden=false;
    if(epoch===null){
      if(!roster.length)status.textContent='No retained local shell.';
      else if(roster.length>1)status.textContent='Choose which local shell to reconnect view-only.';
    }
  }catch(e){
    if(request!==localListRequest||generation!==attempt||showLocal.disabled)return;
    roster=[];status.textContent=String(e?.message??e);
  }
});
localSelection.addEventListener('change',updateLocalSelection);

function advisoryTerminalKey(event) {
  return event.phase==='release'||modifierKey(event.name)||
    event.name==='Unidentified'&&!event.code.startsWith('Numpad');
}
function invokeAttached(command,{epoch:target,...args},attachment=owner) {
  if(!attachment||attachment.epoch!==target) return Promise.reject(new Error('terminal session changed'));
  if(command==='key_event_shell'&&!advisoryTerminalKey(args.event)||
      ['write_shell','key_shell','text_strokes_shell','text_shell','paste_shell'].includes(command)){
    dismissStartupWelcome();
  }
  if(attachment.session===sshSession){
    const kind=command==='ack_shell'&&typeof args.revision==='string'?'ack_packed':
      command==='history_shell'&&args.frameVersion!==undefined?'history_projected':sshCommands[command];
    if(!kind)return Promise.reject(new Error('Unknown SSH terminal command'));
    return invoke('ssh_terminal',{action:{operation:'request',command:{kind,owner:attachment,...args}}});
  }
  if(command==='resize_shell') args.windowPixels=windowPixels(args.rows,args.cols);
  return invoke(command,{owner:attachment,...args});
}
function acceptOwner(attachment) {
  const valid = value=>Number.isInteger(value)&&value>0&&value<=0xffffffff;
  if(!attachment||typeof attachment.session!=='string'||!/^[a-f0-9]{32}$/.test(attachment.session)||
      !valid(attachment.epoch)||!valid(attachment.generation)) throw new Error('invalid terminal attachment');
  return attachment;
}
function acceptLocalPane(result){
  const pane=result?.pane_history_id;
  if(pane!==undefined&&!validPaneId(pane))throw new Error('Invalid completed command pane identity.');
  return pane;
}
const pasteReviewPanel=document.querySelector('#paste-review');
const commandBatchDialog=document.querySelector('#command-block-batch-review');
const holdKey=(event,options)=>commandPalette.holdKey(event,options);
const pasteReview=installPasteReview({
  panel:pasteReviewPanel,preview:document.querySelector('#paste-preview'),escaped:document.querySelector('#paste-escaped'),
  summary:document.querySelector('#paste-summary'),warning:document.querySelector('#paste-warning'),
  lineOnly:document.querySelector('#paste-line-only'),confirm:document.querySelector('#paste-confirm'),
  cancel:document.querySelector('#paste-cancel'),getEpoch:inputOwner,holdKey,
  send:(text,attachment)=>ime.afterPendingCommit(()=>{if(attachment===owner)enqueueLogical('paste_shell',{text});}),
  onError:message=>{status.textContent=message;},
});
const historyProjection=attachment=>attachment.session===sshSession?attachment===sshHistoryOwner:typeof Channel==='function';
const history=installHistory({older:document.querySelector('#history-older'),newer:document.querySelector('#history-newer'),refresh:document.querySelector('#history-refresh'),output:document.querySelector('#history-output'),label:document.querySelector('#history-label'),
 first:document.querySelector('#history-first'),latest:document.querySelector('#history-latest'),
 invoke:(command,{owner:attachment,...args})=>invokeAttached(command,{epoch:attachment.epoch,...args},attachment),
 getOwner:()=>changingTab?null:owner,
 visual:{viewport:document.querySelector('#history-viewport'),spacer:document.querySelector('#history-grid-size'),canvas:document.querySelector('#history-canvas'),overlay:document.querySelector('#history-selection')},
 copyControls:{button:document.querySelector('#history-copy'),status:document.querySelector('#history-copy-status'),
  replace:document.querySelector('#history-replace'),
  verify:attachment=>attachment.session===sshSession&&attachment===sshHistoryOwner,
  write:text=>invoke('copy_terminal_text',{text})},
 enableProjection:historyProjection,
 searchControls:{form:document.querySelector('#history-find-form'),query:document.querySelector('#history-find-query'),
  matchCase:document.querySelector('#history-find-case'),regex:document.querySelector('#history-find-regex'),
  wholeWord:document.querySelector('#history-find-whole-word'),
  wholeWordEnabled:attachment=>attachment.session!==sshSession||attachment===sshHistoryNavigationOwner,
  useSelection:document.querySelector('#history-find-selection'),
  context:document.querySelector('#history-find-context'),
  find:document.querySelector('#history-find'),older:document.querySelector('#history-find-older'),newer:document.querySelector('#history-find-newer'),
  oldest:document.querySelector('#history-find-oldest'),newest:document.querySelector('#history-find-newest'),
  cancel:document.querySelector('#history-find-cancel'),status:document.querySelector('#history-find-status'),
  enabled:attachment=>!restoringLocalLayout&&!recovery&&(attachment.session!==sshSession||attachment===sshHistoryOwner)}});
const localView=()=>owner&&owner.session!==sshSession&&!changingTab&&!recovery&&!restoringLocalLayout?owner:null;
const keyboardView=()=>localView()??(!recovery&&owner===sshKeyboardOwner?owner:null);
function correctionOwner(){
  const target=localView();
  return target&&!remoteShellTabs.has(target.epoch)&&!startupSettings?.safeMode&&!privatePane(target.epoch)?target:null;
}
const corrections=installCommandCorrection(document,{invoke,withInput:withReviewedInput,getOwner:correctionOwner,holdKey});
function commandBatchInputProblem(attachment){
  if(localView()!==attachment||inputOwner()!==attachment||keyQueue.locked||!ime.isSettled()||pendingTerminalClose){
    return 'The selected shell is unavailable for input.';
  }
  if(input.value)return 'Clear or send the current command draft before inserting.';
  if(!pasteReviewPanel.hidden)return 'Finish the open paste review before inserting a command.';
  return null;
}
async function prepareReviewedBatch(attachment,selections){
  const review=await invokeAttached('prepare_local_command_batch',{epoch:attachment.epoch,selections},attachment);
  const reason=commandBatchInputProblem(attachment);
  return review&&reason?{...review,canInsert:false,reason}:review;
}
function insertReviewedBatch({owner:attachment,ticket}){
  return withReviewedInput(attachment,async()=>{
    if(!commandBatchDialog.open)throw Error('The batch review closed.');
    const receipt=await invokeAttached('insert_local_command_batch',{epoch:attachment.epoch,ticket},attachment);
    if(receipt?.inserted!==true)throw Error(receipt?.reason||'The shell declined the reviewed insertion.');
    return true;
  });
}
function withReviewedInput(attachment,deliver){
  const denied=commandBatchInputProblem(attachment);
  if(denied)return Promise.reject(Error(denied));
  const queue=keyQueue;
  if(queue.pending>(queue.advisoryKeys??0))return Promise.reject(Error('Wait for the pending shell input and review the selection again.'));
  paneIntent.cancel();inlineHistory.reset();
  beginQueuedInput(queue);
  const result=queue.chain.then(async()=>{
    const reason=commandBatchInputProblem(attachment);
    if(reason||!ownsInput(attachment,queue))throw Error(reason||'The selected terminal changed.');
    return deliver();
  }).finally(()=>{
    queue.pending--;
    if(ownsInput(attachment,queue))finishQueuedInput(queue);
  });
  queue.chain=result.catch(()=>{});
  commandPalette.refreshAvailability();
  return result;
}
let failedOutputReviewer=null;
const blocks=installCommandBlocks(document,{
  holdKey,
  reviewGit:attachment=>{
    if(attachment===gitOwner())gitReview.open();
  },
  grid:{
    canvas,
    available:()=>!!liveSelection&&!inlineHistory.active()&&['prompt','running'].includes(terminalChat.currentSurface()),
    snapshot:viewport=>liveSelection?.visibleText(viewport),
    clear:()=>liveSelection?.clearSelection(),
  },
  announce:message=>{status.textContent=message;},
  correct:(block,attachment)=>{
    if(correctionOwner()!==attachment){
      status.textContent='Corrections require a local terminal with visible tab details outside safe mode.';
      return;
    }
    corrections.offer(block,attachment);
  },
  canAskBlock:()=>!!invoke&&!document.querySelector('#workspace-api').hidden&&
    terminalChat.currentSurface()==='prompt'&&!pendingTerminalClose&&!input.disabled&&!keyQueue.locked&&
    keyQueue.pending===(keyQueue.advisoryKeys??0)&&ime.isSettled(),
  askBlock:target=>workbench.askBlock(target),
  copyText:text=>invoke('copy_terminal_text',{text}),
  getOwner:localView,
  previewOutput:(attachment,text,at,source)=>localView()===attachment&&filePreview.offerCompletedReference(text,at,source),
  read:(attachment,known)=>invokeAttached('local_command_blocks',{epoch:attachment.epoch,known},attachment),
  changeVisibility:(attachment,action,selected)=>invokeAttached({
    clear:'clear_local_completed',remove:'remove_local_completed','undo-clear':'undo_local_completed',
  }[action],{epoch:attachment.epoch,...(selected?{selected}:{})},attachment),
  bookmark:(attachment,selection,bookmarked)=>invokeAttached('set_local_command_bookmark',{
    epoch:attachment.epoch,selection,bookmarked,
  },attachment),
  find:(attachment,query,options)=>invokeAttached('search_local_blocks',{epoch:attachment.epoch,query,options},attachment),
  filterOutput:(attachment,selection,query,options)=>invokeAttached('filter_local_block_output',
    {epoch:attachment.epoch,selection,query,options},attachment),
  compare:(attachment,before,after)=>invokeAttached('compare_local_output',{epoch:attachment.epoch,before,after},attachment),
  exportReview:(reviewId,format)=>invoke('export_local_output',{reviewId,format}),
  exportRecords:(attachment,selected,format)=>invoke('export_selected_local_commands',{owner:attachment,selected,format}),
  canAnalyzeFailure:()=>!!failedOutputReviewer?.canReviewFailedTarget(),
  analyzeFailure:(target,current)=>{
    const attachment=localView();
    if(!failedOutputReviewer||!attachment||target.owner.session!==attachment.session||
        target.owner.epoch!==attachment.epoch||target.owner.generation!==attachment.generation)return false;
    return failedOutputReviewer.reviewFailedTarget(target,()=>localView()===attachment&&current());
  },
  prepareBatch:invoke?prepareReviewedBatch:undefined,
  insertBatch:invoke?insertReviewedBatch:undefined,
  canRerun:()=>!startupSettings?.safeMode&&!remoteShellTabs.has(epoch)&&sshSession===null&&
    localShellKinds.get(owner?.session)==='jsh'&&terminalChat.currentSurface()==='prompt',
  reviewRerun:invoke?(attachment,selection)=>withReviewedInput(attachment,()=>
    invokeAttached('review_local_rerun',{epoch:attachment.epoch,selection},attachment)):undefined,
  typeAtPrompt:(attachment,event)=>{
    if(!event.isTrusted||event.defaultPrevented||attachment!==keyboardView()||commandBatchInputProblem(attachment)||
        terminalChat.currentSurface()!=='prompt')return false;
    focusTerminal();
    return document.activeElement===imeInput&&inputOwner()===attachment&&terminalKeys.down(event,false);
  },
  recall:(block,attachment,origin,report)=>{
    if(inputOwner()!==attachment){report('The selected terminal is read-only.');return;}
    pasteReview.offer(block.command,origin,(_text,expected)=>{
      if(inputOwner()!==attachment||expected!==attachment)return;
      enqueueLogical('recall_local_command',{selection:{sequence:block.sequence,revision:block.revision}},reason=>{
        report(reason??'Command inserted at the shell prompt.');
        if(!reason)imeInput.focus();
      });
    });
  },
  returnToTerminal:()=>{(input.disabled?canvas:imeInput).focus();},
});
gridChanged=blocks.regions.gridChanged;
const terminalChat=installTerminalChat(document,{
  getOwner:localView, blocks,
  integrated:()=>!!owner&&localShellKinds.get(owner.session)==='jsh',
  onModeChange:recordLocalLayout,
  canSend:()=>!!localView()&&!input.disabled&&ime.isSettled(),
  announce:message=>{status.textContent=message;},
  interrupt:(attachment,token)=>{
    if(localView()!==attachment||keyQueue.pending||keyQueue.locked||!pasteReviewPanel.hidden||
       pendingTerminalClose||changingTab||!ime.isSettled())return false;
    return invokeAttached('interrupt_local_chat',{epoch:attachment.epoch,token},attachment);
  },
  startSend:pasteReview.startButtonPress,
  sendEnter:(prompt,receipt)=>{
    const permit=pasteReview.buttonPermit();
    if(!permit)return;
    blocks.followOnSubmit();
    return enqueueLogical('submit_local_chat',{prompt},accepted=>{
      receipt(accepted===true);
      if(accepted!==true)status.textContent='The shell prompt changed. Continue typing in the live terminal.';
    },{permit});
  },
  focusTerminal,
  revealCursor:revealLiveCursor,
});
const promptPickerContext=()=>{
    const attachment=localView(),prompt=terminalChat.currentPrompt();
    return attachment&&inputOwner()===attachment&&prompt&&ime.isSettled()&&pasteReviewPanel.hidden
      ?{owner:attachment,prompt}:null;
  };
const workflows=installWorkflows(document,{
  context:promptPickerContext,
  retained:attachment=>localTabOwners.get(attachment.epoch)?.session===attachment.session,
  invoke:request=>invoke('local_workflow_library',{request}),
  insert:async(choice,target,receipt)=>{
    // Keep keyboard focus out of the PTY until insertion has settled. A
    // repeated Enter from the form must not execute the inserted line.
    if(owner?.session!==target.session)await startLocalTab(target.epoch);
    const attachment=inputOwner();
    if(changingTab||attachment?.session!==target.session||attachment.epoch!==target.epoch||!ime.isSettled()||!pasteReviewPanel.hidden){
      throw new Error('The original shell is unavailable for input.');
    }
    return enqueueLogical('insert_local_workflow',choice,receipt);
  },
  returnToTerminal:()=>{(input.disabled?canvas:imeInput).focus();},
  announce:message=>{status.textContent=message;},
});
const commandHistory=installCommandHistory(document,{
  context:()=>{
    const context=promptPickerContext();
    return context&&{...context,privateTitle:privatePane(activePaneKey()),cwd:privatePane(activePaneKey())?null:localTabDirectories.get(epoch)};
  },
  invoke:request=>invoke('read_command_history',request),
  copy:text=>invoke('copy_terminal_text',{text}),
  insert:(selection,target,receipt)=>{
    if(inputOwner()!==target)throw new Error('The original shell prompt is unavailable.');
    return enqueueLogical('insert_command_history',selection,receipt);
  },
  returnToTerminal:()=>{(input.disabled?canvas:imeInput).focus();},
  announce:message=>{status.textContent=message;},
});
openIntegrated.hidden=!invoke;
sshForm.hidden=!invoke;localTools.hidden=!invoke;
button.textContent=invoke?'Next Rust frame':'Load verified Rust fixture';setOpenDisabled(false);attach.disabled=!invoke;
button.addEventListener('click',async()=>{
  button.disabled=true;setOpenDisabled(true);attach.disabled=true;const currentGeneration=++generation;
  try {
    let frame;
    if(invoke) frame=await invoke('demo_frame');
    else {
      const res=await fetch('./demo-frame.json');if(!res.ok)throw new Error('Generate demo-frame.json with the Rust bridge first');
      const bytes=await res.arrayBuffer();if(bytes.byteLength>1048576)throw new Error('frame byte limit');
      frame=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
    }
    if(currentGeneration!==generation)return;
    const next=acceptFull(state,frame);paintLiveFrame(next);state=next;describeCursor();renderTerminalStage();
    if(invoke) await invoke('acknowledge',{session:state.session,epoch:state.epoch,revision:state.revision});
    status.textContent=`Rust frame ${state.revision} accepted. No PTY attached.`;
  }catch(e){if(currentGeneration!==generation)return;status.textContent=`Stopped: ${String(e?.message??e)}. Restart the app to reset.`;}
  finally {if(currentGeneration===generation){button.disabled=!invoke&&state!==null;setOpenDisabled(false);attach.disabled=!invoke;}}
});
function validateStampedMouseView(view) {
  if (!view || !Number.isInteger(view.generation) || view.generation < 1 || view.generation > 0xffffffff) {
    throw new Error('invalid terminal mouse state');
  }
  channelCounter(view.layout);
  channelCounter(view.revision);
}
function validateShellStatus(info,expectedEpoch){
  if(!info||info.epoch!==expectedEpoch||typeof info.exited!=='boolean'||typeof info.drained!=='boolean'||(info.write_error!==null&&typeof info.write_error!=='string')||typeof info.dropped_reply_bytes!=='string'||!/^[0-9]{1,20}$/.test(info.dropped_reply_bytes)||typeof info.unsupported!=='string'||!/^[0-9]{1,20}$/.test(info.unsupported))throw new Error('invalid session status');
  const exitNotice=info.exit_output_notice;
  if(exitNotice!=null&&(typeof exitNotice!=='string'||exitNotice.length>256))throw new Error('invalid exit output notice');
  const local = owner?.session !== sshSession;
  if(local){
    // Only an exited PTY may retire the local heartbeat after its last ACK.
    if(info.drained&&!info.exited)throw new Error('invalid session status');
    validateChatStatus(info.chat);
    if(info.inline_agy_history!==undefined&&typeof info.inline_agy_history!=='boolean')
      throw new Error('invalid local Antigravity history state');
    acceptLocalPane(info);
  }
  if(local||info.projected_history_version===1){
    if(info.history_oldest_row!=null)channelCounter(info.history_oldest_row);
    if(info.inline_codex_history!==undefined&&typeof info.inline_codex_history!=='boolean')
      throw new Error('invalid inline history state');
  }
  if (local || info.mouse_reporting === true) {
    if (info.mouse !== undefined) {
      validateStampedMouseView(info.mouse);
      if (!['press_only', 'button', 'drag', 'any'].includes(info.mouse.tracking)) {
        throw new Error('invalid terminal mouse tracking');
      }
      if (info.mouse.pixels !== undefined) {
        const {width, height} = info.mouse.pixels ?? {};
        if (![width, height].every(size => Number.isInteger(size) && size > 0 && size <= 0xffffffff)) {
          throw new Error('invalid terminal mouse pixel extent');
        }
      }
    }
    if (info.alternate_scroll !== undefined) validateStampedMouseView(info.alternate_scroll);
  }
}
function showShellStatus(info,mode,paintedFrame){
  if(health.dataset.transport!==mode)health.dataset.transport=mode;
  if(owner&&owner.session!==sshSession&&typeof info.command_blocks_enabled==='boolean'){
    const shell=info.command_blocks_enabled?'jsh':'plain';
    const pane=info.pane_history_id;
    if(localShellKinds.get(owner.session)!==shell||localPaneIds.get(owner.session)!==pane){
      localShellKinds.set(owner.session,shell);
      if(pane===undefined)localPaneIds.delete(owner.session);
      else localPaneIds.set(owner.session,pane);
      recordLocalLayout();
    }
  }
  const notice=info.exit_output_notice?' '+info.exit_output_notice:'';
  const message=`Unsupported sequences: ${info.unsupported}. Dropped reply bytes: ${info.dropped_reply_bytes}. Shell ${info.exited?'exited; output remains visible':'running'}.${info.write_error?' Input disabled: '+info.write_error:''}${notice}`;
  if(health.textContent!==message)health.textContent=message;
  if(info.exited||info.write_error){
    const justExited=info.exited&&exitedOwner!==owner;
    if(justExited){
      exitedOwner=owner;
      // Once exit is observed, the final output and its ACK can take longer.
      if(keyQueue.eof&&Date.now()>keyQueue.eof.until)keyQueue.eof=null;
    }
    const wasWritable=!keyQueue.locked;
    pasteReview.reset();keyQueue.locked=true;input.disabled=send.disabled=resize.disabled=true;
    if(wasWritable||justExited)renderTerminalStage();
    if(justExited){
      status.textContent='Output remains available.';
      ime.reset();
      if(document.activeElement===imeInput)focusTerminalSurface();
    }
  }
  if (owner && owner.session === sshSession) {
    if (info.poll_with_status === true && sshPoll?.owner !== owner) {
      sshPoll = sshPollFor(owner,info);
    }
    sshMouseOwner = info.mouse_reporting === true ? owner : null;
    const capable = info.focus_reporting === true ? owner : null;
    if (capable !== sshFocusOwner) {
      sshFocusOwner = capable;
      terminalFocus.refresh();
    }
    const historyOwner=info.projected_history_version===1?owner:null;
    const navigationOwner=historyOwner&&info.history_navigation_version===1?owner:null;
    if(historyOwner!==sshHistoryOwner||navigationOwner!==sshHistoryNavigationOwner){
      sshHistoryOwner=historyOwner;
      sshHistoryNavigationOwner=navigationOwner;
      history.updateSearchControls();
    }
    if(historyOwner&&info.history_oldest_row!==undefined)history.updateRetained(owner,info.history_oldest_row);
    inlineHistory.update(owner,!!historyOwner&&info.inline_codex_history===true,info.history_oldest_row);
  }
  if(owner&&owner.session!==sshSession){
    terminalChat.showStatus(info,owner);
    if(info.title_revision!==undefined&&!remoteShellTabs.has(epoch))
      layoutDirectories?.titleChanged(owner,info.title_revision);
    // A completed cd should update the visible label at the next prompt.
    // Reuse the coalesced directory probe, never request it per frame.
    if(info.chat?.surface==='prompt'&&!remoteShellTabs.has(epoch)&&
        (lastDirectoryPrompt?.owner!==owner||lastDirectoryPrompt.prompt!==info.chat.prompt)){
      lastDirectoryPrompt={owner,prompt:info.chat.prompt};
      layoutDirectories?.request();
    }
    gitReview?.commandStatus(owner,info.chat);
    if(info.history_oldest_row!==undefined)history.updateRetained(owner,info.history_oldest_row);
    // Antigravity shares the primary-screen history canvas only. It never
    // enables Codex-specific transcript parsing or fullscreen input behavior.
    const inlineAgent=info.inline_codex_history===true?'codex':info.inline_agy_history===true?'agy':null;
    const localReader=inlineAgent&&!remoteShellTabs.has(epoch)&&
      !info.exited&&!info.mouse&&!info.alternate_scroll&&['running','passthrough'].includes(info.chat?.surface);
    inlineHistory.update(owner,typeof Channel==='function'&&(inlineAgent==='codex'||!!localReader),
      info.history_oldest_row,localReader?`${inlineAgent}:${info.chat.newest_completed??''}`:null);
    codexReader.update(owner,typeof Channel==='function'&&info.inline_codex_history===true&&
      !remoteShellTabs.has(epoch)&&!document.querySelector('#active-pane')?.hidden);
  }
  fullscreenCodexOwner=info.fullscreen_codex===true&&owner?.session!==sshSession?owner:null;
  if(!fullscreenCodexOwner)codexScroll.stop();
  codexHintOverlay.refresh(paintedFrame);
  const mouse = info.mouse ?? (info.alternate_scroll
    ? {...info.alternate_scroll, tracking: 'alternate_scroll'} : null);
  if (mouse || !owner || fullscreenCodexOwner !== owner) pendingWheelView = null;
  else if (mouseView?.owner === owner) pendingWheelView = {...mouseView, until:performance.now() + 120};
  // Local Codex already owns its desktop clipboard. An SSH client only
  // sees Codex's alternate-screen marker. Keep its drag on the visible
  // grid without enabling OSC 52 writes or local-only Codex actions.
  const remoteCodex = !fullscreenCodexOwner && typeof info.codex_image_generation==='string'
    ? info.codex_image_generation : null;
  if(mouseView?.remoteCodex && mouseView.remoteCodex!==remoteCodex)liveSelection?.retireCopyOnSelect();
  mouseView = canReportMouse(owner) && mouse ? {owner, mouse, remoteCodex} : null;
  terminalMouse?.frameChanged();
  organism?.status(info);
  evaLayoutChanged();
  workflows.updateOwner();
  commandHistory.updateOwner();
  if((document.activeElement===imeInput||document.activeElement===canvas)&&!readingPrompt())terminalChat.followCursor();
}
const sshPoller=createSshPollController({isHidden:()=>Boolean(document.hidden)});
const inlineStreams=createInlineStreams({
  request:(owner,image,previous,codecs)=>invoke('sample_terminal_stream',{owner,image,previous,codecs}),
  suspend:(owner,image)=>invoke('suspend_terminal_stream',{owner,image}),
  visible:image=>localStream?.owner===owner&&!document.hidden&&!terminalPanel.hidden&&
    !inlineHistory.active()&&visibleLiveFrame()?.images?.[image.id]===image,
  redraw:()=>repaintMedia(canvas),
});
document.addEventListener('visibilitychange',inlineStreams.visibilityChanged);
const streamVisibility=new document.defaultView.MutationObserver(inlineStreams.visibilityChanged);
for(const surface of [terminalPanel,historyCanvas])
  streamVisibility.observe(surface,{attributes:true,attributeFilter:['hidden']});
function stopTransport(){
  inlineStreams.clear();
  fullscreenCodexOwner=null;codexScroll.stop();codexHintOverlay.clear();
  codexReader.reset();
  sshPoller.reset();
  inlineHistory.update(null,false);
  sshHistoryOwner=null;
  sshHistoryNavigationOwner=null;
  sshPoll = null;
  mouseView = pendingWheelView = null;
  terminalMouse?.frameChanged();
  clearInterval(timer);
  if(localStream){
    if(localStream.animation!==null){
      cancelAnimationFrame(localStream.animation);localStream.animation=null;
    }
    if(localStream.paintDeadline!==null){
      clearTimeout(localStream.paintDeadline);localStream.paintDeadline=null;
    }
    localStream.flushActive=localStream.pendingPreview=null;
    localStream.channel.onmessage=()=>{};
    localStream.finishSubscriptionWait?.();
  }
  localStream=null;
}
function failLocalStream(stream,error,recoverFrame=false){
  if(localStream!==stream||owner!==stream.owner)return;
  suspendLocalOutput(error,recoverFrame);
}
function suspendLocalOutput(error,recoverFrame=false){
  stopTransport();localTransport='recovery';localFrameRecovery=recoverFrame;
  localInputSuspended=!keyQueue.locked&&!keyQueue.pending&&!input.disabled;
  pasteReview.reset();ime.reset();keyQueue.locked=true;
  input.disabled=send.disabled=resize.disabled=true;
  renderTerminalStage();
  renderSplit();
  refreshTerminalControls();
  status.textContent=`Local output stream paused: ${String(error?.message??error)}. Recover the output snapshot to continue.`;
}
const localPaintTime=()=>globalThis.performance?.now?.()??Date.now();
const LOCAL_HEARTBEAT_TICK_MS=2500, LOCAL_HEARTBEAT_TIMEOUT_MS=10000;
const LOCAL_SUBSCRIBE_TIMEOUT_MS=20000;
function resetLocalHeartbeat(stream,now=localPaintTime()){
  stream.lastSeen=stream.lastCheck=now;
  stream.deferredTimeout=false;
}
function checkLocalHeartbeat(stream){
  if(localStream!==stream||owner!==stream.owner||document.hidden)return;
  const now=localPaintTime(),gap=now-stream.lastCheck;
  stream.lastCheck=now;
  // A delivery may precede the subscribe response. Once either has arrived
  // the ordinary heartbeat deadline applies, even with an outstanding ACK.
  const subscribing=!stream.ready&&stream.sequence===0n;
  const timeout=subscribing?LOCAL_SUBSCRIBE_TIMEOUT_MS:LOCAL_HEARTBEAT_TIMEOUT_MS;
  // Rust waits for the preview receipt before sending another heartbeat.
  // Give rAF a turn, then use this visible tick if WebKit withheld it.
  const preview=stream.pendingPreview;
  if(preview&&(now-preview.queuedAt>=LOCAL_HEARTBEAT_TICK_MS||now-stream.lastSeen>timeout))
    preview.flush();
  if(now-stream.lastSeen<=timeout)return;
  // A late timer can run ahead of Channel callbacks queued while WebKit was
  // blocked. Yield one interval after a missed tick, only once per silence.
  if(!stream.deferredTimeout&&gap>=2*LOCAL_HEARTBEAT_TICK_MS){
    stream.deferredTimeout=true;
    return;
  }
  failLocalStream(stream,new Error(subscribing?'local output subscription timed out':'no local output heartbeat'));
}
const LOCAL_ACTIVE_PAINT_MS=16, LOCAL_INPUT_PAINT_WINDOW_MS=48;
let localActivePaintMs=LOCAL_ACTIVE_PAINT_MS;
function setLocalRefreshRate(rate){
  localActivePaintMs=Number.isInteger(rate)&&rate>=10000&&rate<=1000000
    ? Math.max(1000/120,1000000/rate) : LOCAL_ACTIVE_PAINT_MS;
}
globalThis.addEventListener?.('aether-display-refresh',event=>setLocalRefreshRate(event.detail));
async function receiveLocalStream(stream,event){
  if(localStream!==stream||owner!==stream.owner)return;
  let sequence=null,recoverFrame=false;
  try{
    const attachment=acceptOwner(event?.owner);
    if(attachment.session!==owner.session||attachment.epoch!==epoch||attachment.generation!==owner.generation)
      throw new Error('foreign local stream');
    if(event.kind==='stopped'&&typeof event.message==='string')throw new Error(event.message);
    if(event.kind!=='update')throw new Error('invalid local stream event');
    sequence=channelCounter(event.sequence);
    if(sequence!==stream.sequence+1n)throw new Error('invalid local stream sequence');
    validateShellStatus(event.status,attachment.epoch);
    const target=observerTarget();
    recoverFrame=true;
    const peer=target&&event.preview?.layout===target.layout?validateChannelPeer(event.preview,target,stream.frameVersion):null;
    const commitPassive=nestedIsVisible()||tripleIsVisible()?passiveSurfaces.prepare(event.preview,stream.frameVersion):null;
    let revision=null;
    const retry=event.frame&&stream.retryOpeningGrid;
    if(event.frame!==null){
      const next=acceptChannelPayload(stream.frame,event,{...attachment,frameVersion:stream.frameVersion});
      paintLiveFrame(next);state=next;stream.frame=next;revision=next.revision;describeCursor();
      if(stream.openingGrid)stream.openingGrid=stream.openingPixels=null;
    }
    paintPeer(peer);
    const passivePainted=commitPassive?.()===true;
    const previewPainted=!!peer||passivePainted;
    const preview=previewPainted&&event.preview?.frame?.stamp
      ?{layout:event.preview.layout,revision:event.preview.frame.stamp.revision}:null;
    recoverFrame=false;
    stream.sequence=sequence;
    resetLocalHeartbeat(stream);
    if(event.frame)stream.lastActivePaint=stream.lastSeen;
    const delivered=event.frame?stream.frame:null;
    const acknowledging=invoke('ack_local_stream',{owner:stream.owner,streamId:stream.channel.id,sequence:event.sequence,revision,
      ...(preview?{preview}:{})});
    stream.acknowledging=acknowledging;
    // The envelope is validated and both active/passive surfaces are painted.
    // Release backend backpressure before status/toolbar DOM work so PTY
    // drainage and the next frame can progress concurrently with that work.
    showShellStatus(event.status,'channel',delivered);
    // Retry a failed size correction once, after sending the next active ACK.
    // A new owner gets a new stream. Any newer geometry supersedes the retry.
    if(retry&&stream.retryOpeningGrid===retry&&stream===localStream&&owner===stream.owner){
      stream.retryOpeningGrid=null;
      if(localTabGeometry.get(epoch)===retry&&!protectSavedLayout&&!retainedLayoutBlocked&&!privatePane(epoch))
        persistLocalLayout(false);
    }
    const reply=await acknowledging;
    if(localStream===stream&&owner===stream.owner&&stream.sequence===sequence&&stream.acknowledging===acknowledging){
      stream.acknowledging=null;
      if(reply!=null)throw new Error('invalid local stream acknowledgement');
      // Rust holds the next heartbeat until the current receipt is applied.
      // An older ACK returning after a newer delivery proves no new progress.
      resetLocalHeartbeat(stream);
      // Rust accepted this owner's current channel and pending receipt. Once
      // the active base has painted, that also confirms a lost subscribe reply.
      if(stream.frame)stream.finishSubscriptionWait?.();
    }
    // A later terminal update can arrive before the preceding ACK resolves.
    // Keep decoding through continuous text output and ignore stale responses.
    if(delivered&&localStream===stream&&owner===stream.owner&&sequence>(stream.mediaSequence??0n)){
      stream.mediaSequence=sequence;
      inlineStreams.update(owner,delivered);
    }
    if(localStream===stream&&event.status.drained&&stream.sequence===sequence){
      clearInterval(timer);
      if(event.status.exited)await closeAfterEof(stream.owner);
    }
  }catch(error){
    // A later delivery proves that the previous acknowledgement was applied,
    // even when its IPC response arrived late or was lost.
    if(sequence===null||sequence>=stream.sequence)failLocalStream(stream,error,recoverFrame);
  }
}
function queueLocalStream(stream,event){
  if(localStream!==stream||owner!==stream.owner)return;
  if(event?.kind!=='update'||(!event.frame&&!event.preview)||typeof requestAnimationFrame!=='function')
    return receiveLocalStream(stream,event);
  if(stream.animation!==null||stream.paintQueued){failLocalStream(stream,new Error('local stream delivered another frame before acknowledgement'));return;}
  // Pace active bursts by the last active paint. A passive-only update
  // keeps its animation callback without consuming the active deadline.
  const active=!document.hidden&&event.frame;
  const now=localPaintTime();
  // Keep input echo within the existing interactive budget even on a slow
  // display. Known high-refresh monitors remain bounded to at most 120 Hz.
  const budget=now<stream.inputPaintUntil?Math.min(localActivePaintMs,LOCAL_ACTIVE_PAINT_MS):localActivePaintMs;
  const inputPaint=active&&stream.inputPaintPending&&now<stream.inputPaintUntil;
  if(active)stream.inputPaintPending=false;
  const remaining=inputPaint?0:budget-(now-stream.lastActivePaint);
  // A full base has no earlier stream paint to pace. Queue its bounded work
  // after the IPC callback without adding an avoidable first display interval.
  if(active&&(stream.frame===null||remaining<=0)){
    stream.paintQueued=true;
    return Promise.resolve().then(()=>{
      stream.paintQueued=false;
      return receiveLocalStream(stream,event);
    });
  }
  const paint=()=>{
    if(stream.animation!==animation||(event.frame&&document.hidden))return;
    stream.animation=null;
    stream.flushActive=stream.pendingPreview=null;
    if(stream.paintDeadline!==null){
      clearTimeout(stream.paintDeadline);stream.paintDeadline=null;
    }
    void receiveLocalStream(stream,event);
  };
  const animation=requestAnimationFrame(paint);
  stream.animation=animation;
  // WebKit can delay rAF until a second rendering update even when its
  // compositor can present faster. Race one bounded active deadline with rAF;
  // neither path repeats without another acknowledged output envelope.
  const flush=()=>{
    if(stream.animation!==animation||document.hidden)return;
    cancelAnimationFrame(animation);
    paint();
  };
  if(event.frame){
    stream.flushActive=flush;
    if(active)stream.paintDeadline=setTimeout(flush,Math.ceil(remaining));
  }else stream.pendingPreview={queuedAt:now,flush};
}
async function startTransport(onFirstPoll,openingGrid,openingPixels){
  if(!owner||localTransport==='recovery')return;
  let channel;
  if(owner.session!==sshSession&&localTransport!=='poll'&&typeof Channel==='function'){
    try{channel=new Channel();}catch{/* No subscription was sent. */}
  }
  if(!channel){
    if(tripleEpochs.length&&owner.session!==sshSession){tripleEpochs=[];renderSplit();}
    if(owner.session!==sshSession&&supportsChannelRendition(state?.version)){
      suspendLocalOutput(new Error('local output Channel unavailable'));
      return;
    }
    timer=setInterval(()=>{
      const batch=sshPoll?.owner===owner?sshPoll:null;
      if(sshPoller.shouldRunTick({isSshBatch:Boolean(batch),hasPendingAck:batch?.ackRevision!=null}))
        return poll();
    },50);
    return poll(onFirstPoll);
  }
  const stream={owner,channel,openingGrid,openingPixels,frameVersion:CHANNEL_DENSE_VERSION,sequence:0n,frame:null,lastActivePaint:0,
    animation:null,paintDeadline:null,flushActive:null,pendingPreview:null,inputPaintUntil:0,inputPaintPending:false,paintQueued:false,observers:{multi:false,targets:[observerTarget(),null]},ready:false,adjusting:null};
  localStream=stream;
  stream.channel.onmessage=event=>{
    if(localStream!==stream||owner!==stream.owner)return;
    try{return queueLocalStream(stream,decodeLocalChannelEvent(event));}
    catch(error){failLocalStream(stream,error,true);}
  };
  resetLocalHeartbeat(stream);
  timer=setInterval(()=>checkLocalHeartbeat(stream),LOCAL_HEARTBEAT_TICK_MS);
  // An acknowledged stream can outlive a lost subscribe reply. Retirement
  // releases the same wait, but never marks an obsolete attachment ready.
  const confirmedOrRetired=new Promise(resolve=>{stream.finishSubscriptionWait=resolve;});
  try{
    const reply=await Promise.race([confirmedOrRetired,invoke('subscribe_local_shell',{owner:stream.owner,stream:stream.channel,
      observer:stream.observers.targets[0],frameVersion:stream.frameVersion,directFrames:true,binaryRasters:true,binaryCells:true,
      cellSpans:true,previewDeltas:true})]);
    if(reply!=null)throw new Error('invalid local stream subscription');
  }catch(error){failLocalStream(stream,error);}
  stream.finishSubscriptionWait=null;
  if(localStream===stream&&owner===stream.owner){
    if(stream.sequence===0n)resetLocalHeartbeat(stream);
    stream.ready=true;
    // The opening pane already rendered its split controls. Readiness only
    // enables three-pane preview when there are other panes to observe.
    if(!openingGrid||localTabEpochs.size!==1||sshTabsById.size||settingSplit||nestedTree)renderSplit();
    try{await syncObserver(stream);}
    catch(error){if(localStream===stream)status.textContent=`Split pane unavailable: ${String(error?.message??error)}`;}
  }
}
document.addEventListener?.('visibilitychange',()=>{
  if(document.hidden)ime.reset();
  if(localStream){
    resetLocalHeartbeat(localStream);
    // An active frame can arrive hidden or lose its deadline while hidden.
    // Resume it once even if WebKit does not resume animation callbacks.
    if(!document.hidden&&localStream.flushActive)void Promise.resolve().then(localStream.flushActive);
  }
  sshPoller.onVisibilityChange({isSshBatch:Boolean(!localStream&&sshPoll&&sshPoll.owner===owner),poll});
});

async function poll(onAccepted){
  if(epoch===null||changingTab||localStream||localTransport==='recovery'||polling?.epoch===epoch)return;const current=epoch,attachment=owner,ticket={epoch,transport};polling=ticket;
  const batch=sshPoll?.owner===attachment?sshPoll:null;
  const frameVersion=batch?.frameVersion,packed=frameVersion!=null;
  const previousPacked=packed&&state?.version===frameVersion?state:null;
  try{
    const reply=await (batch
      ? invokeAttached(packed?'poll_packed_shell':'poll_ssh_shell',{
        epoch:current,ack_revision:batch.ackRevision,...(packed?{snapshot:previousPacked===null}:{}),
        ...(frameVersion===CHANNEL_DENSE_VERSION?{frame_version:frameVersion}:{}),
      },attachment)
      : invokeAttached('poll_shell',{epoch:current},attachment));
    if(epoch!==current||ticket.transport!==transport)return;
    if(batch&&(reply?.status?.poll_with_status!==true||
        (packed&&reply.status.packed_frame_version!==frameVersion)||
        (reply.update!==null&&typeof reply.update!=='object')))throw new Error('invalid SSH terminal poll reply');
    const update=batch?reply.update:reply;
    if(update!=null){
      const next=packed
        ? acceptChannelUpdate(previousPacked,update,{...attachment,frameVersion},
          previousPacked===null,reply.frame_bytes)
        : acceptUpdate(state,update,attachment);
      paintLiveFrame(next);state=next;describeCursor();
      if(!batch)await invokeAttached('ack_shell',{epoch:current,revision:next.revision},attachment);
    }
    if(epoch!==current||ticket.transport!==transport)return;
    const info=batch?reply.status:await invokeAttached('shell_status',{epoch:current},attachment);
    if(epoch!==current||ticket.transport!==transport)return;
    validateShellStatus(info,current);
    if(batch)batch.ackRevision=update===null?null:state.revision;
    onAccepted?.(info);
    showShellStatus(info,'poll');
    const target=observerTarget();
    if(target){
      try{
        const preview=await invoke('observe_local_shell',{owner:attachment,epoch:target.epoch,revision:peerState?.revision??null});
        if(owner===attachment&&sameObservation(target,observerTarget())&&preview)paintPeer(validatePeerFrame(preview,target));
      }catch(error){if(owner===attachment&&sameObservation(target,observerTarget()))status.textContent=`Split pane unavailable: ${String(error?.message??error)}`;}
    }
    // Finish draining the PTY and acknowledge any last batched update.
    if(epoch!==current||ticket.transport!==transport)return;
    if(info.drained&&(!batch||batch.ackRevision===null)){
      if(!target)clearInterval(timer);
      if(info.exited)await closeAfterEof(attachment);
    }else sshPoller.afterPoll({isSshBatch:Boolean(batch),hadUpdate:update!=null,drained:info.drained,poll});
    return true;

  }catch(e){
    if(epoch!==current||ticket.transport!==transport)return;
    const isSsh=attachment.session===sshSession;
    sshInputSuspended=isSsh&&!keyQueue.locked&&!keyQueue.pending&&!input.disabled;
    sshReloadNeeded=isSsh&&sshInputSuspended&&ime.isComposing();
    pasteReview.reset();ime.reset();keyQueue.locked=true;keyQueue.outputPaused=true;clearInterval(timer);
    status.textContent=isSsh?`SSH terminal paused: ${String(e?.message??e)}. Use Recover output snapshot.`:`Shell stopped: ${String(e?.message??e)}. Close/reopen before continuing.`;
    input.disabled=send.disabled=resize.disabled=true;
    renderTerminalStage();
    terminalChat.updateOwner();
  }
  finally{if(polling===ticket)polling=null;}
}
function setActiveControls(writable,{scheduleFit=true}={}){
  input.disabled=send.disabled=resize.disabled=!writable||restoringLocalLayout;
  close.disabled=detach.disabled=restoringLocalLayout;
  if (writable && scheduleFit && fitSize?.checked) void Promise.resolve().then(requestFit);
}
function lineInputPending(){
  return !!owner&&!keyQueue.locked&&input.disabled;
}
function localTabInputPending(){
  return !!owner&&(keyQueue.pending>0||lineInputPending());
}
function canSwitchSshView(layoutMove=false){
  return !!invoke&&!pendingTerminalClose&&!switchingSshView&&!changingTab&&!recovery&&!restoringLocalLayout&&
    (!settingSplit||layoutMove)&&!localTabInputPending()&&!ime.isComposing()&&(!sshSession||!!owner&&activeSshView!==null);
}
function renderSshTabs(known=terminalTabs()){
  if(keyQueue.pending)keyQueue.refreshTabs=true;
  sshTabs.hidden=sshTabsById.size===0;
  returnToLocalView.hidden=!activeSshView||localTabEpochs.size===0;
  returnToLocalView.disabled=!canSwitchSshView();
  newSshTab.disabled=owner?!canSwitchSshView()||sshTabsById.size>=8:openSsh.disabled;
  sidebarSsh.disabled=showSavedSsh.disabled;
  if(owner){
    openSsh.disabled=sshHost.disabled=newSshTab.disabled;
    sshConnect.disabled=true;
  }
  for(const record of sshTabsById.values()){
    const key=workspacePaneKeys.remote(record.id);
    const group=paneGroup(key);
    const label=privateGroup(group)?privacyPaneLabel(key,group):record.destination;
    const text=record.disconnected?'Saved SSH terminal · Disconnected':record.attachment?label:`Dismiss failed connection to ${label}`;
    setTabLabel(record.button,text,'',{kind:'ssh',split:group?.panes.length>1,
      paneCount:group?.panes.length??1,private:privateGroup(group),
      unavailable:!!record.disconnected||!record.attachment});
    setTabState(record.button,record.id===activeSshView&&!!owner,
      record.attachment?!canSwitchSshView():!!switchingSshView);
  }
  renderSavedSshTitles();
  findTabButton.hidden=known.length<2&&!known[0]?.split;
  findTabButton.disabled=!canFindTerminal(known);
  terminalTabPicker?.refresh();
}
function rememberSshView(id,destination,attachment,catalogId=null,{select=true}={}){
  if(typeof id!=='string'||!/^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.test(id))return null;
  let record=sshTabsById.get(id);
  if(!record){
    const tab=document.createElement('button');
    tab.type='button';tab.dataset.sshView=id;tab.dataset.paneDragSource=String(workspacePaneKeys.remote(id));tab.dataset.paneDragKind='tab';
    record={id,workspaceId:id.replaceAll('-',''),destination,attachment,draft:null,button:tab};
    sshTabsById.set(id,record);
    sshTabList.append(tab);
    tab.addEventListener('click',()=>selectSshTab(record));
  }
  record.attachment=attachment;
  if(attachment)record.destination=destination;
  if(catalogId){
    record.catalogId=catalogId;
    const saved=savedGroupLayout?.views.find(view=>view.kind==='ssh'&&view.catalogId===catalogId);
    if(saved)record.workspaceId=saved.id;
  }
  if(attachment){if(select)activeSshView=id;paneGroups.ensure(workspacePaneKeys.remote(id));}
  return record;
}
function removeSshView(id){
  paneGroups.remove(workspacePaneKeys.remote(id));
  viewportPositions.delete(sshTabsById.get(id)?.attachment?.session);
  sshTabsById.get(id)?.button.remove();
  sshTabsById.delete(id);
  if(activeSshView===id)activeSshView=null;
}
async function sshViewCommand(record,action){
  const result=await invoke('ssh_terminal',{action:{operation:'view',view_id:record.id,action}});
  if(result?.view_id!==record.id||!Object.hasOwn(result,'response'))throw Error(result?.error??'The SSH view changed.');
  return result.response;
}
function canLaunchLocalTab(){
  return !!invoke&&!!owner&&!pendingTerminalClose&&!changingTab&&!recovery&&!settingSplit&&
    !switchingSshView&&!restoringLocalLayout&&localTabEpochs.size<MAX_LOCAL_SHELLS;
}
function launchLocalTab(configuration=plainLocalTab,groupMetadata=null){
  if(!canLaunchLocalTab())return;
  dismissStartupWelcome();
  const options={focusTerminal:true,configuration,groupMetadata};
  if(sshSession===null)return startLocalTab(null,options);
  const previousSshView=sshTabsById.get(activeSshView);
  if(previousSshView?.attachment!==owner)return;
  return inSshSwitch(()=>startLocalTab(null,{...options,previousSshView}));
}
function startLocalTab(targetEpoch,{fromRestore=false,focusTerminal=false,afterClose=false,configuration=plainLocalTab,splitOnActivate=null,pointerReference=null,folderLaunchToken=null,layoutMove=false,previousSshView=null,groupMetadata=null}={}) {
  const freshLocal=(previousSshView!==null||!!configuration.remoteHost)&&owner===null&&targetEpoch===null&&!folderLaunchToken;
  if(pendingTerminalClose||sshSession!==null||changingTab||recovery||settingSplit&&!layoutMove||restoringLocalLayout&&!fromRestore||
      (!owner&&!freshLocal&&(folderLaunchToken?open.disabled:(showLocal.disabled||targetEpoch===null))))return;
  if(!fromRestore&&localTabInputPending()){
    status.textContent='Wait for the current input request to finish before switching shells.';
    return;
  }
  const preserveInput=owner!==null&&!keyQueue.locked&&(fromRestore||!input.disabled);
  rememberViewport();
  captureVisibleGroup();
  paneIntent.cancel();
  history.park();
  inlineHistory.park();
  changingTab={source:owner,targetEpoch,preserveInput,resizeDisabled:resize.disabled,hadChannel:localStream!==null||localTransport==='recovery',focusTerminal,configuration,
    previousFrame:state,busy:false,view:null,afterClose,splitOnActivate,pointerReference,folderLaunchToken,freshLocal,previousSshView,groupMetadata};
  if(owner)rememberLocalDraft(owner);
  transport++;polling=null;stopTransport();
  filePreview.dismiss();pasteReview.reset();ime.reset();
  setOpenDisabled(true);attach.disabled=button.disabled=true;
  close.disabled=detach.disabled=input.disabled=send.disabled=resize.disabled=true;
  state=null;clearTerminalPaint();
  return attemptLocalTab();
}

async function attemptLocalTab(){
  const change=changingTab;
  if(!change||change.busy)return;
  const source=attachFocusSource();
  // A fresh menu can own focus even when WebKit reports body during a switch.
  const menuAtLaunch=paneMenu.open?paneMenuRevision:null;
  const canFocus=()=> (!paneMenu.open||menuAtLaunch===paneMenuRevision)&&
    (change.afterClose?canFocusAfterClose():!restoringLocalLayout&&canFocusOnAttach(source));
  change.busy=true;renderLocalTabs();
  status.textContent=change.targetEpoch===null?'Opening shell tab…':'Switching shell tabs…';
  try {
    if(!change.view){
      const options=channelSnapshots();
      const launch=change.targetEpoch===null&&change.configuration.shell==='jsh'?{integrated:true}:{};
      if(change.folderLaunchToken)launch.folderLaunchToken=change.folderLaunchToken;
      if(change.targetEpoch===null&&change.configuration.phoneTab)launch.phoneTab=change.configuration.phoneTab;
      if(change.targetEpoch===null&&change.configuration.agentCli)launch.agentCli=change.configuration.agentCli;
      if(change.freshLocal)launch.freshLocal=true;
      if(change.targetEpoch===null&&change.configuration.remoteHost)launch.remoteHost=change.configuration.remoteHost;
      if(change.targetEpoch===null&&change.configuration.cwd!==undefined)launch.workingDirectory=change.configuration.cwd;
      if(launch.integrated&&change.configuration.paneId)launch.paneHistoryId=change.configuration.paneId;
      const response=await invoke('activate_local_tab',{owner:change.source,targetEpoch:change.targetEpoch,
        preserveInput:change.preserveInput,...options,...launch,
        ...(change.targetEpoch===null?{windowPixels:initialWindowPixels()}:{})});
      if(typeof response?.Err==='string'){
        const previous=change.previousFrame;
        if(previous){paintLiveFrame(previous);state=previous;describeCursor();}
        setActiveControls(change.preserveInput);resize.disabled=change.resizeDisabled;
        if(!owner)close.disabled=detach.disabled=true;
        if(owner)setLocalTools(true);
        else{setOpenDisabled(false);attach.disabled=button.disabled=false;}
        status.textContent=response.Err;
        changingTab=null;renderLocalTabs(canFocus());restoreViewport();
        if(change.freshLocal&&change.previousSshView){
          const restore=async()=>{
            if(sshTabsById.get(change.previousSshView.id)!==change.previousSshView)return;
            try{await reopenSshTab(change.previousSshView);}
            catch(error){status.textContent=`${response.Err} Returning to SSH also failed: ${String(error?.message??error)}`;return;}
            status.textContent=response.Err;
          };
          if(switchingSshView)await restore();else await inSshSwitch(restore);
        }else if(owner){
          if(change.hadChannel)await recoverOutput(response.Err);
          else await startTransport();
          if(owner===change.source)void history.restoreParked();
        }
        return;
      }
      const result=response?.Ok;
      const next=acceptOwner(result?.owner);
      const before=localTabOwners.get(next.epoch);
      if(typeof result.input_allowed!=='boolean'||next.session===change.source?.session||
          (change.targetEpoch===null?!!before||next.epoch<=(change.source?.epoch??0):next.epoch!==change.targetEpoch)||
          (before&&(next.session!==before.session||next.generation<=before.generation))){
        throw new Error('Invalid local shell tab response');
      }
      change.view={owner:next,frame:acceptAttachedSnapshot(result.frame,next,options),
        writable:result.input_allowed,remoteShell:result.remote_shell===true,paneId:acceptLocalPane(result),pointerFileReady:result.pointer_file_ready===true};
    }
    const next=change.view;
    paintLiveFrame(next.frame);
    await invokeAttached('ack_shell',{epoch:next.owner.epoch,revision:next.frame.revision},next.owner);
    owner=next.owner;epoch=owner.epoch;state=next.frame;
    restoreLocalDraft(owner);
    rememberLocalTab(owner,change.targetEpoch===null?change.configuration:undefined,next.paneId,next.remoteShell);
    if(change.groupMetadata)paneGroups.setMetadata(paneGroups.groupOf(epoch),change.groupMetadata);
    showPaneGroup(epoch);describeCursor();rememberLocalGeometry(state);
    detachedLocal=null;
    colsInput.value=String(state.cols);rowsInput.value=String(state.rows.length);
    keyQueue={chain:Promise.resolve(),pending:0,locked:!next.writable};
    localTransport='channel';localInputSuspended=false;
    setActiveControls(next.writable);setLocalTools(true);
    status.textContent=`${remoteLabel(epoch)||'Local'} shell ${epoch} active${next.writable?'.':' in view-only mode.'}`;
    change.attached=true;
    if(change.folderLaunchToken)void invoke('ssh_files',{action:{operation:'release_terminal_directory',token:change.folderLaunchToken}}).catch(()=>{});
    changingTab=null;reportPaintedWindowPixels(state);recordLocalLayout();renderLocalTabs(!change.focusTerminal&&canFocus());restoreViewport();
    if(change.focusTerminal&&canFocus()){
      paneMenu.open=false;
      focusTerminal();
    }
    const reference=change.pointerReference;
    if(reference&&next.pointerFileReady&&localView()===next.owner&&reference.owner===change.source&&
       reference.target.session===next.owner.session&&reference.target.epoch===next.owner.epoch&&
       splitLayout===reference.layout&&!panelObscuresPeer())filePreview.offerObservedReference(reference,visibleLiveFrame());
    await startTransport();
    if(owner===next.owner){
      void history.restoreParked();
      if(change.splitOnActivate)await setSplit(change.splitOnActivate.axis,change.splitOnActivate);
    }
    return next.owner;
  }catch(e){
    if(changingTab!==change)return change.attached?change.view?.owner:undefined;
    clearTerminalPaint();
    status.textContent=`Shell tab activation unconfirmed: ${String(e?.message??e)}. Retry the switch to recover the view.`;
    change.pointerReference=null;
    change.busy=false;renderLocalTabs();
    if(canFocus())retryTab.focus();
  }
}

function canEditLocalTab(){return !!owner&&sshSession===null&&!pendingTerminalClose&&!changingTab&&!recovery&&!settingSplit&&!restoringLocalLayout&&!localTabInputPending();}
function updateLocalTabMetadata(patch){
  if(!canEditLocalTab())return;
  localTabMetadata.set(epoch,{...localTabMetadata.get(epoch),...patch});
  recordLocalLayout();renderLocalTabs();
}
function moveLocalTab(direction){
  if(!canEditLocalTab())return;
  const ordered=orderedLocalTabs(),index=ordered.indexOf(epoch),other=ordered[index+direction];
  if(other===undefined||!!localTabMetadata.get(other)?.pinned!==!!localTabMetadata.get(epoch)?.pinned)return;
  [ordered[index],ordered[index+direction]]=[ordered[index+direction],ordered[index]];
  localTabEpochs.clear();for(const value of ordered)localTabEpochs.add(value);
  recordLocalLayout();renderLocalTabs(true);
}
function finishPaneRename(form){
  form.hidden=true;
  paneMenu.open=false;
  focusTerminal();
}
document.querySelector('#local-tab-rename-open').addEventListener('click',()=>{
  if(!canEditLocalTab()||privatePane(epoch))return;
  tabRename.hidden=false;tabRename.elements.title.value=localTabMetadata.get(epoch)?.title??'';
  tabRename.dataset.epoch=String(epoch);tabRename.elements.title.focus();
});
tabRename.addEventListener('submit',event=>{
  event.preventDefault();
  if(tabRename.dataset.epoch!==String(epoch)||!canEditLocalTab()||privatePane(epoch))return;
  const title=tabRename.elements.title.value.trim();
  if(/[\p{Cc}\p{Cf}]/u.test(title))return;
  updateLocalTabMetadata({title});finishPaneRename(tabRename);
});
document.querySelector('#local-tab-rename-cancel').addEventListener('click',()=>finishPaneRename(tabRename));
document.querySelector('#local-tab-pin').addEventListener('click',()=>updateLocalTabMetadata({pinned:!localTabMetadata.get(epoch)?.pinned}));
document.querySelector('#local-tab-mark').addEventListener('click',()=>updateLocalTabMetadata({marked:!localTabMetadata.get(epoch)?.marked}));
document.querySelector('#local-tab-left').addEventListener('click',()=>moveLocalTab(-1));
document.querySelector('#local-tab-right').addEventListener('click',()=>moveLocalTab(1));
document.querySelector('#local-tab-duplicate').addEventListener('click',()=>{
  if(!canEditLocalTab()||localTabEpochs.size>=MAX_LOCAL_SHELLS)return;
  return startLocalTab(null,{focusTerminal:true,configuration:{shell:localShellKinds.get(owner.session),presentation:terminalChat.modeFor(owner.session)}});
});

document.addEventListener('aether-files-terminal',event=>{
  const request=event.detail;
  if(!request||remoteShellTabs.has(epoch)||typeof request.token!=='string'||!/^[-a-f0-9]{36}$/.test(request.token)||localTabEpochs.size>=MAX_LOCAL_SHELLS)return;
  const configuration=owner&&sshSession===null?{shell:localShellKinds.get(owner.session)??'plain',presentation:terminalChat.modeFor(owner.session)}:plainLocalTab;
  const operation=startLocalTab(null,{configuration,focusTerminal:true,folderLaunchToken:request.token});
  if(!operation)return;
  request.started=true;
  request.operation=Promise.resolve(operation).then(opened=>{
    if(!opened)throw Error(status.textContent||'The folder terminal was not confirmed. Retry its existing tab activation.');
  });
});

// Deliver native phone requests through the same admission, draft, pending
// input and stream handoff as the + button. The backend owns the directory
// and launch profile. The WebView can only accept or decline one live id.
if (invoke && typeof Channel === 'function') {
  try {
    const requests=new Channel();
    requests.onmessage=({id,epoch:source,start})=>{
      const allowed=canLaunchLocalTab()&&!startupSettings?.safeMode&&sshSession===null
        &&localTabEpochs.has(source)&&!remoteShellTabs.has(source)&&!privatePane(source)
        &&!privatePane(epoch)&&!remoteShellTabs.has(epoch)&&!keyQueue.locked&&!input.disabled
        &&['shell','block','unified','chat','codex','agy'].includes(start);
      const configuration=shellConfiguration(start);
      const unavailable=configuration.shell==='jsh'&&!startupSettings?.jshAvailable;
      if(allowed&&!unavailable&&launchLocalTab({...configuration,phoneTab:id,
        ...(start==='codex'?{title:'Codex CLI'}:start==='agy'?{title:'agy CLI'}:{})}))return;
      void invoke('decline_phone_tab',{id,unavailable}).catch(()=>{});
    };
    void invoke('phone_tab_requests',{stream:requests}).catch(()=>{});
  } catch {
    // A renderer without Channel support can still open ordinary local tabs.
  }
}

let defaultLocalTab=plainLocalTab;
newTab.addEventListener('click',()=>{if(!newTab.disabled)return launchLocalTab(defaultLocalTab);});
const jshLocalTab={shell:'jsh',presentation:'terminal'};
newJshTab.addEventListener('click',()=>{if(!newJshTab.disabled)return launchLocalTab(jshLocalTab);});
newIntegrated.addEventListener('click',()=>{
  if(newIntegrated.disabled)return;
  const configuration={shell:'jsh',presentation:'unified'};
  return owner?launchLocalTab(configuration):openShell({configuration});
});
retryTab.addEventListener('click',attemptLocalTab);

async function restoreLocalGeometry(configuration){
  const geometry=configuration.geometry;
  if(!geometry)return; // Historical versions did not record physical sizes.
  const attachment=owner;
  const awaitFrame=async(wanted=null)=>{
    const until=Date.now()+5000;
    while(owner===attachment&&!keyQueue.locked){
      if(localStream?.acknowledging)await localStream.acknowledging;
      if(!localStream)await poll();
      if(state?.session===attachment.session&&state.epoch===attachment.epoch&&!polling&&
          (!wanted||(state.cols===wanted.cols&&state.rows.length===wanted.rows)))return;
      if(Date.now()>=until)break;
      await new Promise(resolve=>setTimeout(resolve,20));
    }
    throw new Error('Restored pane geometry could not be confirmed. Existing shells were retained; no automatic retry.');
  };
  await awaitFrame();
  if(state.cols!==geometry.cols||state.rows.length!==geometry.rows){
    await invokeAttached('resize_shell',{epoch:attachment.epoch,...geometry},attachment);
    await awaitFrame(geometry);
  }
  rememberLocalGeometry(state);
}

async function restoreLocalSavedLayout(){
  if(retainedLayoutBlocked||restoreLayout.disabled||!savedLayout||owner||localTabEpochs.size||restoringLocalLayout)return;
  const layout=savedLayout;
  const focusSource=document.activeElement;
  protectSavedLayout=true;
  splitEnabled=!!layout.split;splitLayout=allocateLayoutToken();
  restoringLocalLayout=true;
  setOpenDisabled(true);attach.disabled=button.disabled=true;
  status.textContent='Restoring shell tabs…';
  let complete=false;
  try{
    const retained=await listLocalShellEpochs();
    if(retained.length){
      setTabRoster(retained);
      status.textContent='Local shells already exist. Select a retained shell instead.';
      return;
    }
    if(layout.tabs.some(tab=>tab.cwd!==undefined))await invoke('validate_local_shell_directories',{directories:layout.tabs.map(tab=>tab.cwd??null)});
    await openShell({fromRestore:true,configuration:layout.tabs[0]});
    const first=owner;
    if(!first){
      const reason=status.textContent;
      setTabRoster(await listLocalShellEpochs());
      throw new Error(reason);
    }
    if(keyQueue.locked)throw new Error(status.textContent);
    const created=[first.epoch];
    await restoreLocalGeometry(layout.tabs[0]);
    for(const configuration of layout.tabs.slice(1)){
      const previous=owner;
      await startLocalTab(null,{fromRestore:true,configuration});
      if(changingTab)return;
      // Recovery after a refused open can rotate the old attachment's generation.
      // Only a different shell epoch confirms a new tab; never retry a refused open.
      if(!owner||owner.epoch===previous.epoch||keyQueue.locked)throw new Error(status.textContent);
      created.push(owner.epoch);
      await restoreLocalGeometry(configuration);
    }
    if(owner.epoch!==created[layout.active]){
      await startLocalTab(created[layout.active],{fromRestore:true});
      if(changingTab)return;
      if(owner.epoch!==created[layout.active]||keyQueue.locked)throw new Error(status.textContent);
    }
    splitEnabled=layout.split;
    splitEpochs=layout.split?(layout.panes??[0,1]).map(index=>created[index]):[];splitLayout=allocateLayoutToken();
    if(layout.triple){
      if(!localStream?.ready||localTransport!=='channel')throw new Error('Three panes require the local output stream.');
      tripleEpochs=layout.triple.map(index=>created[index]);
    }
    if(layout.tree)nestedTree=mapPaneTree(layout.tree,index=>created[index-1]);
    renderSplit();
    if(localStream)await syncObserver(localStream);
    if(layout.triple&&(!tripleIsVisible()||!localStream?.ready))throw new Error('Three pane output was not confirmed.');
    complete=true;
    status.textContent=layout.tabs.length===1?'Opened one fresh shell in the saved layout.':layout.tabs.length===2?'Opened two fresh shells in the saved layout.':`Opened ${layout.tabs.length} fresh shells in the saved layout.`;
  }catch(e){
    status.textContent=`Shell layout restore incomplete. ${String(e?.message??e)}`;
  }finally{
    restoringLocalLayout=false;
    if(!changingTab){
      if(owner){setActiveControls(!keyQueue.locked);setLocalTools(true);}
      else{setOpenDisabled(false);attach.disabled=button.disabled=false;}
    }
    if(complete){protectSavedLayout=false;recordLocalLayout();}
    renderLocalTabs();
    if(complete&&canFocusOnAttach(focusSource))focusTerminal();
  }
  return complete;
}
restoreLayout.addEventListener('click',()=>{
  const legacy=savedWorkspace;
  const modernGeometry=legacy&&!legacy.local?.tabs.some(tab=>!tab.geometry);
  const checkpoint=savedGroupLayout??(modernGeometry?migrateWorkspaceTabGroups(legacy,
    {createId:newWorkspaceId,legacyAxis:splitAxis,legacyShare:splitShares[splitAxis]*10})??legacy:legacy);
  return checkpoint?restoreWorkspace(checkpoint):restoreLocalSavedLayout();
});

async function openShell({destination=null,retained=null,fromRestore=false,configuration=plainLocalTab,startupTyping=false,fromStartup=false}={}){
  if(pendingTerminalClose||epoch!==null||sshSession||switchingSshView||restoringLocalLayout&&!fromRestore)return;
  const focusSource=fromStartup?document.body:document.activeElement;
  const unclaimedFocus=document.activeElement===document.body&&!typedBeforeLaunch;
  const attempt=++generation;transport++;sshInputSuspended=false;
  filePreview.dismiss();pasteReview.reset();history.reset();setOpenDisabled(true);attach.disabled=button.disabled=true;
  status.textContent=destination!==null?`Opening SSH terminal on ${destination}…`:'Opening local shell…';
  const integrated=configuration.shell==='jsh';
  let finishTyping;
  try{
    const options=channelSnapshots();
    const launch=configuration.paneId?{integrated,paneHistoryId:configuration.paneId}:{integrated};
    if(configuration.cwd!==undefined)launch.workingDirectory=configuration.cwd;
    const firstPlain=startupTyping&&attempt===1&&!hasOpenedSession&&destination===null&&!retained&&!fromRestore&&
      !integrated&&!owner&&!localTabEpochs.size&&!sshTabsById.size;
    // The empty-state overlay leaves the viewport in layout. Start the first
    // PTY at its fitted grid so an unchanged fit needs no resize repaint hold.
    // Always measure again after opening: the toolbar, fonts or DPI may change.
    let initialGrid;
    if(firstPlain&&fitSize?.checked&&typeof Channel==='function'&&!configuration.paneId&&configuration.cwd===undefined){
      try{initialGrid=viewportDimensions(fitViewport,globalThis.getComputedStyle?.(fitViewport));}
      catch{/* A provisional layout is optional. Keep the normal post-open fit. */}
    }
    const openingPixels=initialGrid&&windowPixels(initialGrid.rows,initialGrid.cols);
    const opening=destination!==null?invoke('ssh_terminal',{action:{operation:'open',destination}})
      :retained?invoke('open_second_local_shell',{epoch:retained,...options,windowPixels:initialWindowPixels()})
      :invoke('open_shell',{...launch,...options,...(initialGrid
        ?{initialGrid,confirmInitialGrid:true,windowPixels:openingPixels}
        :{windowPixels:initialWindowPixels()})});
    // Start native work before asking WebKit for focus (which can force layout).
    if(firstPlain){
      finishTyping=beginStartupTyping(document,imeInput,()=>unclaimedFocus&&generation===attempt&&canNavigateTabs()&&
        ime.isSettled()&&pasteReviewPanel.hidden&&!commandPalette.isOpen()&&!panes.inert&&
        document.querySelector('#codex-ide-panel').hidden&&!document.querySelector('dialog[open]'));
    }
    const result=await opening;
    if(generation!==attempt)return;
    const paneId=destination===null?acceptLocalPane(result):undefined;
    const opened=destination===null&&(paneId!==undefined||result?.initial_grid!==undefined)?acceptOwner({
      session:result.session,epoch:result.epoch,generation:result.generation,
    }):acceptOwner(destination===null?result:result?.owner??result);
    if(retained&&(opened.epoch<=retained||opened.session===detachedLocal?.session||opened.generation!==1))
      throw new Error('Second local shell did not match the open response.');
    owner=opened;sshSession=destination===null?null:opened.session;
    if(destination!==null)rememberSshView(result?.view_id,destination,opened,result?.catalog_id);
    sshKeyboardOwner=destination!==null&&result?.keyboard_event_reporting===true?opened:null;
    sshPoll=destination===null?null:sshPollFor(opened,result);
    localTransport='channel';localInputSuspended=false;
    if(destination===null){detachedLocal=null;restoreLocalDraft(opened);rememberLocalTab(opened,configuration,paneId);}
    else restoreCommandDraft(null);
    epoch=owner.epoch;showPaneGroup(activePaneKey());keyQueue={chain:Promise.resolve(),pending:0,locked:false};state=null;
    const fitBeforeStream=!!finishTyping&&opened.epoch===1&&opened.generation===1&&typeof Channel==='function';
    setActiveControls(true,{scheduleFit:!fitBeforeStream});
    if(destination===null)setLocalTools(true);
    const applied=result?.initial_grid;
    const confirmedGrid=fitBeforeStream&&initialGrid&&applied?.rows===initialGrid.rows&&applied.cols===initialGrid.cols
      ?initialGrid:null;
    // renderLocalTabs below includes the workspace group buttons.
    recordLocalLayout(confirmedGrid,{renderGroups:!fitBeforeStream});
    renderLocalTabs();
    status.textContent=retained?'Second local shell opened; the first remains retained.':destination!==null?`SSH shell connected to ${destination}.`:integrated?'jsh with command blocks':'Local shell';
    if(destination!==null&&typeof result?.save_warning==='string')status.textContent+=' '+result.save_warning;
    if(finishTyping){
      const text=finishTyping(opened.epoch===1&&opened.generation===1&&inputOwner()===opened&&
        localView()===opened&&!remoteShellTabs.has(epoch)&&!privatePane(activePaneKey()));
      if(text===null)status.textContent='Select the terminal to type. No early input was sent.';
      else if(text)sendTerminalText(text,opened);
    }else if(!fromRestore&&canFocusOnAttach(focusSource,fromStartup&&unclaimedFocus))focusTerminal();
    // The plain startup pane is now visible with the saved font and layout.
    // Give its resize a head start over the Channel snapshot, without waiting
    // for the resize receipt or blocking transport on a failed measurement.
    if(fitBeforeStream){
      try{fitActiveViewport(confirmedGrid);}
      catch(error){status.textContent='Initial terminal fit unavailable: '+String(error?.message??error);}
    }
    await startTransport(undefined,confirmedGrid,confirmedGrid&&openingPixels);
  }catch(e){if(generation===attempt){status.textContent=retained?'Second shell open unconfirmed: '+String(e?.message??e)+'. Show retained local shells before trying again.':String(e?.message??e);if(!fromRestore){setOpenDisabled(false);attach.disabled=button.disabled=false;}}}
  finally{finishTyping?.();}
}
async function parkCurrentTerminalView(){
  if(!owner)return;
  captureVisibleGroup();
  const previous=owner,record=sshTabsById.get(activeSshView);
  const writable=!keyQueue.locked&&!input.disabled;
  const previousPoll=sshPoll,resizeDisabled=resize.disabled;
  const draft=captureCommandDraft();
  paneIntent.cancel();
  if(!record)inlineHistory.park();
  generation++;transport++;polling=null;stopTransport();
  input.disabled=send.disabled=resize.disabled=close.disabled=detach.disabled=true;
  try{
    if(record){
      await sshViewCommand(record,{operation:'suspend',owner:previous});
      record.attachment=previous;record.draft=draft;
    }else{
      await invoke('park_local_tab_for_ssh',{owner:previous,preserveInput:writable});
      rememberLocalDraft(previous,draft);detachedLocal=previous;
    }
  }catch(error){
    sshPoll=previousPoll;
    setActiveControls(writable);resize.disabled=resizeDisabled;
    void startTransport();
    throw error;
  }
  rememberViewport();
  if(history.park)history.park();else history.reset();
  owner=null;epoch=null;activeSshView=null;sshSession=null;sshKeyboardOwner=null;
  resetVisibleGroup();
  sshInputSuspended=sshReloadNeeded=false;state=null;restoreCommandDraft(null);
  filePreview.dismiss();pasteReview.reset();ime.reset();
  setLocalTools(true);clearTerminalPaint();renderLocalTabs();
}
async function showManagedSsh(result,id,destination,{returned=false,catalogId=null,restored=false,afterClose=false}={}){
  const focusSource=attachFocusSource();
  const attachment=acceptOwner(result?.owner);
  const prior=sshTabsById.get(id);
  if(returned&&!restored&&(!prior||prior.attachment.session!==attachment.session||
      prior.attachment.epoch!==attachment.epoch||prior.attachment.generation>=attachment.generation||
      typeof result.input_allowed!=='boolean'))throw Error('The SSH terminal receipt changed.');
  const frame=returned?acceptSshSnapshot(result,attachment):null;
  const record=rememberSshView(id,destination,attachment,catalogId);
  if(!record)throw Error('Invalid SSH view identity.');
  const writable=!returned||result.input_allowed;
  owner=attachment;epoch=attachment.epoch;sshSession=attachment.session;
  showPaneGroup(activePaneKey());
  sshKeyboardOwner=writable&&result.keyboard_event_reporting===true?attachment:null;
  sshPoll=sshPollFor(attachment,result);
  restoreCommandDraft(record.draft);
  localTransport='channel';localInputSuspended=false;state=frame;
  keyQueue={chain:Promise.resolve(),pending:0,locked:returned};
  setActiveControls(!returned);setLocalTools(false);
  // A new SSH writer is usable before its first poll returns. Publish the
  // selected tab with its controls, including when both PTYs have epoch 1.
  if(!returned)renderTerminalStage();
  if(frame){
    paintLiveFrame(frame);describeCursor();
    const confirmed=await confirmSnapshot(attachment,frame,writable);
    if(!confirmed||owner!==attachment)return;
    if(!confirmed.polling){keyQueue.locked=!writable;setActiveControls(writable);await startTransport();}
  }else await startTransport();
  if(owner!==attachment)return;
  if(returned)void history.restoreParked?.();
  if(!returned||!keyQueue.locked||!writable){
    const label=privatePane(activePaneKey())?privacyPaneLabel(activePaneKey()):destination;
    status.textContent=`SSH shell on ${label}${keyQueue.locked?' · Read only':' active'}.`;
    if(typeof result.save_warning==='string')status.textContent+=' '+result.save_warning;
  }
  renderTerminalStage();
  if(afterClose?canFocusAfterClose():canFocusOnAttach(focusSource))focusTerminal();
}
async function inSshSwitch(change,{layoutMove=false}={}){
  if(!canSwitchSshView(layoutMove))return;
  switchingSshView={focusSource:document.activeElement};setOpenDisabled(true);attach.disabled=button.disabled=true;
  terminalClipboard?.updateOwner();
  const previousRemote=sshTabsById.get(activeSshView);
  const previousLocal=owner&&!sshSession?owner.epoch:null;
  const previousOwner=owner;
  try{
    await parkCurrentTerminalView();
    return await change();
  }catch(error){
    const message=String(error?.message??error);
    if(owner===null&&!changingTab){
      try{
        if(previousRemote)await reopenSshTab(previousRemote);
        else if(previousLocal!==null)await focusLocalView(previousLocal,{layoutMove});
      }catch{/* The original switch error remains visible. */}
    }
    status.textContent=message;
  }finally{
    switchingSshView=null;
    if(owner===null&&!changingTab){setOpenDisabled(false);attach.disabled=button.disabled=false;}
    renderLocalTabs();
    if(owner&&owner!==previousOwner&&owner.session===sshSession)restoreViewport();
    if(!protectSavedLayout&&!mixedRestoreInProgress)recordLocalLayout();
  }
}
async function reopenSshTab(record,afterClose=false){
  const detached=record.detached===true;
  const result=await sshViewCommand(record,detached?{operation:'attach'}:{operation:'reactivate',owner:record.attachment});
  await showManagedSsh(detached?{...result,input_allowed:false}:result,record.id,record.destination,{returned:true,afterClose});
  if(owner===record.attachment)record.detached=false;
}
function selectSshTab(record,{layoutMove=false,afterClose=false}={}){
  if(record.disconnected){status.textContent='Saved SSH terminal is disconnected. The saved checkpoint is retained.';return;}
  if(!record.attachment)return discardFailedSshTab(record);
  if(record.id===activeSshView&&owner){focusTerminal();return;}
  return inSshSwitch(()=>reopenSshTab(record,afterClose),{layoutMove});
}
async function discardFailedSshTab(record){
  record.button.disabled=true;
  try{
    const reply=await invoke('ssh_terminal',{action:{operation:'close_view',view_id:record.id,owner:null}});
    if(reply?.error)throw Error(reply.error);
    removeSshView(record.id);
  }catch(error){status.textContent=String(error?.message??error);}
  renderSshTabs();
}
async function focusLocalView(number,{layoutMove=false}={}){
  setOpenDisabled(false);attach.disabled=button.disabled=false;
  if(!await startLocalTab(number,{focusTerminal:true,layoutMove}))throw Error(status.textContent||'The retained local shell is unavailable.');
}
function openAdditionalSsh(destination){
  return inSshSwitch(async()=>{
    status.textContent=`Opening SSH terminal on ${destination}…`;
    const receipt=await invoke('ssh_terminal',{action:{operation:'open_view',destination}});
    if(!receipt?.response){
      rememberSshView(receipt?.view_id,destination,null);
      throw Error(receipt?.error??'SSH terminal open was not confirmed.');
    }
    await showManagedSsh(receipt.response,receipt.view_id,destination,{catalogId:receipt.catalog_id});
  });
}
returnToLocalView.addEventListener('click',()=>{
  const number=localTabEpochs.has(lastLocalEpoch)?lastLocalEpoch:orderedLocalTabs()[0];
  if(number!==undefined)return inSshSwitch(()=>focusLocalView(number));
});
newSshTab.addEventListener('click',showSsh);
openSecond.addEventListener('click',()=>{
  if(!openSecond.disabled&&roster.length===1&&!showLocal.disabled)return openShell({retained:roster[0]});
});
attachLocal.addEventListener('click',async()=>{
  const target=selectLocal();
  if(attachLocal.disabled||target===null||showLocal.disabled)return;
  const focusSource=document.activeElement;
  // The target is explicitly selected. Only attach it after Rust confirms
  // retirement of the previous view and its input lease.
  if(owner){
    status.textContent='Switching local shell…';
    if(!(await detachView()))return;
  }
  return reconnect(target,null,focusSource);
});
open.addEventListener('click',()=>{dismissStartupWelcome();return openShell({configuration:defaultLocalTab});});
openIntegrated.addEventListener('click',()=>{dismissStartupWelcome();return openShell({configuration:jshLocalTab});});
startupWelcomeFocus?.addEventListener('click',()=>{dismissStartupWelcome();focusTerminal();});
startupWelcomeSsh?.addEventListener('click',()=>{dismissStartupWelcome();sshConnect?.click();});
startupWelcomeNew?.addEventListener('click',()=>{dismissStartupWelcome();return launchTabMode('default');});
sshForm.addEventListener('submit',event=>{
  event.preventDefault();
  const destination=sshHost.value.trim();
  if(destination&&!openSsh.disabled)return owner||sshTabsById.size?openAdditionalSsh(destination):openShell({destination});
});
function selectedSavedSsh(){
  return savedSshShells.find(shell=>shell.id===savedSshSelect.value);
}
function updateSavedSshSelection(){
  resumeSavedSsh.disabled=forgetSavedSsh.disabled=showSavedSsh.disabled||!selectedSavedSsh();
}
function savedSshTitlePrivate(catalogId){
  for(const record of sshTabsById.values()){
    if(record.catalogId===catalogId&&record.attachment)return privatePane(workspacePaneKeys.remote(record.id));
  }
  const saved=savedGroupLayout?.views.find(view=>view.kind==='ssh'&&view.catalogId===catalogId);
  if(!saved)return false;
  return savedGroupLayout.groups.some(group=>group.metadata?.privateTitle&&workspaceTreeHasView(group.tree,saved.id));
}
function workspaceTreeHasView(node,id){
  return Object.hasOwn(node,'viewId')?node.viewId===id:workspaceTreeHasView(node.first,id)||workspaceTreeHasView(node.second,id);
}
function savedSshDisplayName(shell){return savedSshTitlePrivate(shell.id)?'Private SSH shell':shell.destination;}
function renderSavedSshTitles(){
  for(const option of savedSshSelect.options??[]){
    const shell=savedSshShells.find(shell=>shell.id===option.value);
    if(shell)option.textContent=savedSshDisplayName(shell)+' · '+new Date(shell.created_ms).toLocaleString();
  }
}
async function loadSavedSsh(){
  if(showSavedSsh.disabled)return;
  const request=++savedSshRequest;
  savedSshPanel.hidden=true;savedSshShells=[];updateSavedSshSelection();
  try{
    const list=await invoke('ssh_terminal',{action:{operation:'list_saved'}});
    if(request!==savedSshRequest||showSavedSsh.disabled)return;
    if(!Array.isArray(list)||list.length>16||list.some(shell=>
      !shell||typeof shell.id!=='string'||!/^[a-f0-9]{32}$/.test(shell.id)||
      typeof shell.destination!=='string'||!shell.destination||shell.destination.length>255||
      !Number.isSafeInteger(shell.created_ms)||shell.created_ms<0||shell.created_ms>8640000000000000)||
      new Set(list.map(shell=>shell.id)).size!==list.length)
      throw new Error('Invalid saved SSH shell list.');
    const options=list.map(shell=>{
      const option=document.createElement('option');
      option.value=shell.id;
      option.textContent=savedSshDisplayName(shell)+' · '+new Date(shell.created_ms).toLocaleString();
      return option;
    });
    savedSshShells=list;
    savedSshSelect.replaceChildren(...options);savedSshSelect.value=list.length===1?list[0].id:'';
    updateSavedSshSelection();savedSshPanel.hidden=!list.length;
    if(!list.length)status.textContent='No saved SSH shells.';
  }catch(error){if(request===savedSshRequest)status.textContent=String(error?.message??error);}
}
showSavedSsh.addEventListener('click',loadSavedSsh);
savedSshSelect.addEventListener('change',updateSavedSshSelection);
resumeSavedSsh.addEventListener('click',()=>{
  const saved=selectedSavedSsh();
  if(saved&&!resumeSavedSsh.disabled)return reconnect(null,saved);
});
forgetSavedSsh.addEventListener('click',async()=>{
  const saved=selectedSavedSsh();
  if(!saved||forgetSavedSsh.disabled)return;
  const request=++savedSshRequest;resumeSavedSsh.disabled=forgetSavedSsh.disabled=true;
  try{
    await invoke('ssh_terminal',{action:{operation:'forget_saved',id:saved.id}});
    if(request===savedSshRequest)await loadSavedSsh();
  }catch(error){if(request===savedSshRequest){status.textContent=String(error?.message??error);updateSavedSshSelection();}}
});
attach.addEventListener('click',()=>reconnect());
async function reconnect(selected=null,saved=null,focusSource=document.activeElement){
  const privateSaved=saved&&savedSshTitlePrivate(saved.id);
  if(pendingTerminalClose||settingSplit||epoch!==null||attach.disabled||selected&&sshSession!==null)return;
  const attempt=++generation;filePreview.dismiss();pasteReview.reset();ime.reset();history.reset();
  setOpenDisabled(true);attach.disabled=button.disabled=true;
  const remote=sshSession!==null||saved!==null;
  const expected=!remote&&(!selected||selected===detachedLocal?.epoch)?detachedLocal:null;
  try {
    const options=remote?{}:channelSnapshots();
    const record=sshTabsById.get(activeSshView);
    const result=saved
      ? await invoke('ssh_terminal',{action:{operation:'restore_saved',id:saved.id}})
      : remote
        ? await (record?sshViewCommand(record,{operation:'attach'}):invoke('ssh_terminal',{action:{operation:'attach'}}))
        : await (selected?invoke('attach_selected_local_shell',{epoch:selected,...options})
          :invoke('attach_shell',expected?{target:{session:expected.session,epoch:expected.epoch},...options}
            :options.frameVersion===undefined?undefined:options));
    if(generation!==attempt)return;
    if(!result||result.ended){
      if(expected)throw new Error('Retained local session no longer available.');
      if(activeSshView)removeSshView(activeSshView);
      if(remote)restoreCommandDraft(null);
      sshSession=null;status.textContent=result?.message??'No existing shell session.';return;
    }
    const nextOwner=acceptOwner(result.owner);
    if(selected&&nextOwner.epoch!==selected)throw new Error('Selected local shell did not match the reconnect response.');
    if(expected&&(nextOwner.session!==expected.session||nextOwner.epoch!==expected.epoch||
        nextOwner.generation<=expected.generation))throw new Error('Retained local session did not match the reconnect response.');
    const next=remote?acceptSshSnapshot(result,nextOwner):acceptAttachedSnapshot(result.frame,nextOwner,options);
    if(remote){
      const draft=record?record.draft:captureCommandDraft();
      restoreCommandDraft(!saved&&nextOwner.session===sshSession?draft:null);
      if(saved)sshSession=nextOwner.session;
      const reattached=rememberSshView(record?.id??result?.view_id,record?.destination??saved?.destination??'SSH shell',
        nextOwner,result?.catalog_id??saved?.id);
      if(reattached){
        reattached.detached=false;
        if(privateSaved)paneGroups.setMetadata(paneGroups.groupOf(workspacePaneKeys.remote(reattached.id)),{privateTitle:true});
      }
    }
    if(!remote){detachedLocal=null;restoreLocalDraft(nextOwner);rememberLocalTab(nextOwner,undefined,undefined,result.remote_shell===true);}
    owner=nextOwner;epoch=owner.epoch;showPaneGroup(activePaneKey());keyQueue={chain:Promise.resolve(),pending:0,locked:true};
    localTransport='channel';localInputSuspended=false;
    input.disabled=send.disabled=resize.disabled=true;close.disabled=detach.disabled=false;
    paintLiveFrame(next);state=next;describeCursor();
    const confirmation=await confirmSnapshot(nextOwner,next);
    if(owner!==nextOwner||!confirmation)return;
    status.textContent=saved?'Reconnected to the saved SSH shell on '+savedSshDisplayName(saved)+' in view-only mode.'
      :sshSession===null?'Reconnected to the existing shell in view-only mode.':'Reconnected to the SSH shell in view-only mode.';
    if(sshSession===null)setLocalTools(true);
    recordLocalLayout();
    renderLocalTabs();
    restoreViewport();
    if(canFocusOnAttach(focusSource)){
      if(selected!==null)showLocal.focus();
      else focusTerminal();
    }
    if(!confirmation.polling)await startTransport();
  }catch(e){if(generation===attempt)status.textContent=String(e?.message??e);}
  finally{if(generation===attempt&&epoch===null){setOpenDisabled(sshSession!==null);attach.disabled=false;button.disabled=sshSession!==null;}}
}
function clearTerminalPaint(){
  if(!changingTab)workbench.setAlternateScreen(false);
  terminalCursor.clear();
  codexHintOverlay.clear();
  if (liveSelection) liveSelection.reset();
  else clearPaint(canvas);
  clearHyperlinkHint();
  rememberLocalGeometry(state);
  cursorStatus.textContent='';
  health.textContent='';delete health.dataset.transport;
  renderTerminalStage();
  fitViewport.scrollTo(0,0);
}
async function detachView(){
  if(pendingTerminalClose||settingSplit||!owner||switchingSshView||detach.disabled||recovery?.epoch===epoch)return false;
  rememberViewport();
  captureVisibleGroup();
  const attempt=++generation,previous=owner,remote=sshTabsById.get(activeSshView);
  // Keep the PTY identity even if the detach reply is lost. A later explicit
  // reconnect must not claim a different retained local terminal.
  if(previous.session!==sshSession){rememberLocalDraft(previous);detachedLocal=previous;}
  else if(remote?.attachment===previous)remote.draft=captureCommandDraft();
  owner=null;epoch=null;state=null;transport++;polling=null;resetVisibleGroup();
  setLocalTools(false);
  renderLocalTabs();
  stopTransport();sshInputSuspended=false;filePreview.dismiss();pasteReview.reset();ime.reset();history.reset();
  resize.disabled=close.disabled=detach.disabled=input.disabled=send.disabled=true;
  clearTerminalPaint();
  try {
    await invokeAttached('detach_shell',{epoch:previous.epoch},previous);
    if(generation!==attempt)return false;
    if(remote?.attachment===previous)remote.detached=true;
    status.textContent='View detached. Reconnect to see the running shell.';
    return true;
  }catch(e){
    if(generation===attempt)status.textContent=`Detach unconfirmed: ${String(e?.message??e)}. Reconnect to recover the view.`;
    return false;
  }finally{
    if(generation===attempt){attach.disabled=false;setLocalTools(sshSession===null);renderLocalTabs();}
  }
}
detach.addEventListener('click',detachView);
function forgetClosedLocalTab(attachment){
  const {session,epoch:number}=attachment;
  history.forget(attachment);inlineHistory.forget(attachment);blocks.forget(attachment);terminalChat.forget(session);
  localTabEpochs.delete(number);localTabOwners.delete(number);localTabMetadata.delete(number);remoteShellTabs.delete(number);
  localTabGeometry.delete(number);localTabDirectories.delete(number);localTabTitles.delete(number);localDrafts.delete(session);
  viewportPositions.delete(session);
  localShellKinds.delete(session);localPaneIds.delete(session);workspaceLocalIds.delete(number);
  paneGroups.remove(number);
  if(sameCloseOwner(detachedLocal,attachment))detachedLocal=null;
}
function clearClosedActiveTerminal(){
  generation++;transport++;polling=null;stopTransport();setLocalTools(false);
  filePreview.dismiss();pasteReview.reset();ime.reset();history.reset();
  epoch=null;owner=null;state=null;
  resetVisibleGroup();
  restoreCommandDraft(null);clearTerminalPaint();
  resize.disabled=close.disabled=detach.disabled=input.disabled=send.disabled=true;
}
function markedLocalOwners(){
  return orderedLocalTabs().flatMap(number=>{
    const metadata=localTabMetadata.get(number),attachment=localTabOwners.get(number);
    return metadata?.marked&&!metadata.pinned&&!paneGroups.snapshot(paneGroups.groupOf(number))?.metadata.pinned&&attachment?[attachment]:[];
  });
}
function canCloseMarkedTabs(){
  return !terminalPanel.hidden&&!document.hidden&&!settingSplit&&canSwitchSshView()&&markedLocalOwners().length>0;
}
// Input can finish before a delayed close inspection reports an idle pane.
// Remember the edit even after its receipt or an undo. Unrelated panes stay usable.
function noteInputDuringClose(){
  const watch=pendingTerminalClose?.inputWatch;
  if(!watch||watch.changed||owner!==pendingTerminalClose.owner||input.disabled)return;
  watch.changed=true;
  if(status.textContent===watch.status)status.textContent='Close cancelled because terminal input changed.';
  terminalCloseReview.refresh();
}
function closeReviewCurrent(target){
  if(target.inputWatch?.changed||owner!==target.owner||epoch!==target.epoch||activeSshView!==target.viewId||document.hidden||terminalPanel.hidden)return false;
  if(target.workspace){
    const current=workspaceCloseSelection(target.workspace.mode);
    return !!current&&!changingTab&&!recovery&&!settingSplit&&!localTabInputPending()&&!ime.isComposing()&&
      current.groups.length===target.workspace.groups.length&&current.groups.every((group,index)=>group.id===target.workspace.groups[index].id)&&
      current.bindings.length===target.workspace.bindings.length&&current.bindings.every((binding,index)=>{
        const old=target.workspace.bindings[index];
        return binding.key===old.key&&binding.viewId===old.viewId&&binding.owner===old.owner&&
          binding.groupId===old.groupId&&binding.privateTitle===old.privateTitle;
      });
  }
  if(!target.owners)return true;
  const owners=markedLocalOwners();
  return !changingTab&&!recovery&&!settingSplit&&!localTabInputPending()&&!ime.isComposing()&&
    target.owners.length===owners.length&&target.owners.every((attachment,index)=>attachment===owners[index]);
}

function workspaceCloseSelection(mode){
  const groups=paneGroups.list(),active=groups.findIndex(group=>group.id===displayedPaneGroup);
  if(active<0&&mode!=='marked')return null;
  const selection=groups.filter((group,index)=>{
    if(group.metadata.pinned||group.panes.some(key=>localTabMetadata.get(key)?.pinned))return false;
    // A middle click addresses the exact tab, including during close review.
    if(typeof mode==='object')return group.id===mode.id;
    return {active:index===active,marked:group.metadata.marked===true,others:index!==active,right:index>active}[mode];
  });
  if(!selection.length)return null;
  const bindings=selection.flatMap(group=>group.panes.map(key=>{
    const binding=paneBinding(key,group);
    return binding?{...binding,groupId:group.id,privateTitle:privateGroup(group)}:null;
  }));
  return bindings.every(Boolean)?{mode,groups:selection,bindings}:null;
}

function canCloseWorkspaceGroup(mode){
  return canNavigateTabs()&&!localTabInputPending()&&!!workspaceCloseSelection(mode);
}

function workspaceCloseTarget(binding){
  return binding.viewId?{kind:'ssh',view_id:binding.viewId,owner:binding.owner}:{kind:'local',owner:binding.owner};
}

function closeButtonFocused(){
  return [quickCloseTab,closeMarkedButton,document.querySelector('#workspace-group-close'),
    document.querySelector('#workspace-group-close-marked')].includes(document.activeElement);
}
// WebKit can move focus to body when the initiating control is disabled.
// Check again after a replacement writer has acknowledged its first frame.
function canFocusAfterClose(){
  return !document.hidden&&!terminalPanel.hidden&&document.hasFocus?.()&&
    (document.activeElement===document.body||document.activeElement===imeInput||
     document.activeElement===canvas||closeButtonFocused());
}
function restoreCloseButtonFocus(fromButton,attachment){
  if(fromButton&&attachment&&owner===attachment&&document.activeElement===document.body&&
     !input.disabled&&canNavigateTabs()&&canFocusAfterClose())focusTerminal();
}
function closeSummary(result,tabs){
  const count=result.closed.length,failed=result.failures.length;
  const marked=tabs===undefined;
  const tabCount=marked?'':`${tabs} workspace ${tabs===1?'tab':'tabs'}`;
  if(!failed)return marked?`Closed ${count} marked ${count===1?'pane':'panes'}.`:`Closed ${tabCount}.`;
  const total=count+failed;
  // A lost SSH receipt cannot prove that the remote shell is still open.
  const remaining=result.failures.some(item=>item.target?.kind==='ssh')?
    `${failed} ${failed===1?'closure':'closures'} unconfirmed.`:`${failed} still open.`;
  return `Closed ${count} of ${total} ${marked?'marked ':''}${total===1?'pane':'panes'}. ${remaining}`+
    (tabs?` ${tabCount} closed.`:'');
}
// A public error can mention a private sibling that has already closed.
// Capture labels before removing any panes and check again after activation.
// Keep trusted counts separate: a hidden tab can itself be named "2".
function closeReporter(result,isPrivate){
  const failure=result.failures[0],warning=result.warnings?.[0];
  const labels=failure||warning?privateChromeLabels(true):null;
  const hiddenFailure=failure&&isPrivate(failure),hiddenWarning=warning&&isPrivate(warning);
  return (hint='',tabs)=>{
    const hidden=labels&&privateChromePattern(privateChromeLabels(true,labels),false);
    const detail=(item,privateTarget,fallback)=>{
      if(!item)return '';
      return ' '+(privateTarget||hidden?.test(item.error)?fallback:item.error);
    };
    statusNode.textContent=closeSummary(result,tabs)+hint+
      detail(failure,hiddenFailure,'Close details hidden for privacy.')+
      (result.cleanup_pending.length?' Direct-child cleanup is still pending.':'')+
      detail(warning,hiddenWarning,'Saved state cleanup needs attention.');
  };
}
async function resumeAfterClose(key){
  if(key!=null&&paneBinding(key)){
    await selectWorkspacePane(key,{afterClose:true});
    if(!owner)return changingTab?' Retry the switch to recover the remaining pane.':
      ' Select a remaining pane to resume it.';
    if(exitedOwner===owner)return ' The selected shell exited.';
    if(keyQueue.locked)return localTransport==='recovery'||keyQueue.outputPaused||sshInputSuspended?
      ' Output paused. Use Recover output snapshot.':' The selected pane is read-only.';
  }else if(canFocusAfterClose())focusTerminal();
  return '';
}

async function reconcileWorkspaceClose(selection,prepared,result){
  const closed=selection.bindings.filter((binding,index)=>{
    const retained=paneBinding(binding.key);
    return retained?.owner===binding.owner&&retained.viewId===binding.viewId&&
      result.closed.some(target=>sameWorkspaceCloseTarget(target,prepared.targets[index]));
  });
  if(!closed.length)return;
  const activeClosed=closed.some(binding=>binding.owner===owner),groupId=displayedPaneGroup;
  const visibleChanged=closed.some(binding=>paneGroups.groupOf(binding.key)===groupId);
  if(activeClosed){
    clearClosedActiveTerminal();sshSession=null;sshKeyboardOwner=null;sshInputSuspended=false;sshReloadNeeded=false;
  }
  for(const binding of closed){
    if(binding.viewId){history.forget(binding.owner);removeSshView(binding.viewId);}
    else forgetClosedLocalTab(binding.owner);
  }
  if(!localTabOwners.has(lastLocalEpoch))lastLocalEpoch=orderedLocalTabs().at(-1)??null;
  if(!activeClosed&&visibleChanged)pruneVisibleGroup();
  if(activeClosed){setOpenDisabled(false);attach.disabled=button.disabled=false;}
  renderLocalTabs();
  let recoveryHint='';
  if(activeClosed){
    const surviving=paneGroups.snapshot(groupId)??paneGroups.active();
    recoveryHint=await resumeAfterClose(surviving?.selected);
  }else if(visibleChanged&&localStream)await syncObserver(localStream).catch(()=>{});
  recordLocalLayout();
  return recoveryHint;
}

async function closeWorkspaceGroups(mode){
  if(!canCloseWorkspaceGroup(mode))return;
  captureVisibleGroup();
  const selection=workspaceCloseSelection(mode);
  if(!selection)return;
  const active=selection.bindings.find(binding=>binding.owner===owner);
  const fromCloseButton=closeButtonFocused();
  const priorTab=workspaceGroupButtons.includes(document.activeElement)?document.activeElement:null;
  const here={owner,epoch,viewId:activeSshView,workspace:selection,review:{
    title:selection.groups.length===1?'Close this workspace tab?':'Close these workspace tabs?',
    confirm:selection.groups.length===1?'Close tab':'Close tabs',
  }};
  let prepared,result,paused;
  if(active)here.inputWatch={status:status.textContent};
  pendingTerminalClose=here;renderLocalTabs();
  try{
    const targets=selection.bindings.map(workspaceCloseTarget);
    prepared=await invoke('prepare_workspace_group_close',{targets});
    acceptWorkspaceClosePreparation(prepared,targets,here.owner);
    if(!closeReviewCurrent(here))return;
    const confirmed=prepared.requires_confirmation;
    if(confirmed){
      const tabs=new Map(selection.groups.map(group=>[group.id,workspaceGroupName(group)]));
      const panes=selection.bindings.map((binding,index)=>({
        label:binding.label,tab:tabs.get(binding.groupId),
        source:binding.viewId?'SSH':remoteShellTabs.has(binding.key)?'Remote shell':'Local',
        work:prepared.work[index],
      }));
      if(!await terminalCloseReview.request(here,{panes})||!closeReviewCurrent(here))return;
    }
    if(active){
      paused=[input.disabled,send.disabled,resize.disabled];input.disabled=send.disabled=resize.disabled=true;
    }
    result=acceptWorkspaceCloseResult(await invoke('commit_workspace_group_close',{token:prepared.token,confirmed}),prepared.targets);
  }catch(error){
    if(owner===here.owner&&!here.inputWatch?.changed)status.textContent=`Close workspace tabs: ${String(error?.message??error)}`;
  }finally{
    if(!result&&typeof prepared?.token==='string')await invoke('cancel_workspace_group_close',{token:prepared.token}).catch(()=>{});
    const closed=active&&result?.closed.some(target=>sameWorkspaceCloseTarget(target,workspaceCloseTarget(active)));
    if(paused&&!closed&&owner===here.owner&&!keyQueue.locked)[input.disabled,send.disabled,resize.disabled]=paused;
    pendingTerminalClose=null;renderLocalTabs();
    if(!closed){
      restoreCloseButtonFocus(fromCloseButton,here.owner);
      // Disabling all tabs for a close review can drop sidebar focus.
      if(priorTab&&owner===here.owner&&canNavigateTabs()&&document.activeElement===document.body&&
          workspaceGroupButtons.includes(priorTab))priorTab.focus({preventScroll:true});
    }
  }
  if(result){
    const report=closeReporter(result,item=>{
      const index=prepared.targets.findIndex(target=>sameWorkspaceCloseTarget(target,item.target));
      return selection.bindings[index]?.privateTitle;
    });
    const hint=await reconcileWorkspaceClose(selection,prepared,result);
    report(hint,selection.groups.filter(group=>!paneGroups.snapshot(group.id)).length);
  }
}
function batchCloseQuestion(owners,work){
  return {panes:owners.map(({epoch},index)=>{
    const group=paneGroup(epoch), hidden=privateGroup(group);
    return {
      label:hidden?privacyPaneLabel(epoch,group):localTabMetadata.get(epoch)?.title||`Shell ${epoch}`,
      tab:hidden?workspaceGroupName(group):group?.metadata?.title,
      source:remoteShellTabs.has(epoch)?'Remote shell':'Local',work:work[index],
    };
  })};
}
async function reconcileMarkedClose(target,resolved,result){
  const closed=target.owners.filter((attachment,index)=>localTabOwners.get(attachment.epoch)===attachment&&
    result.closed.some(receipt=>sameCloseOwner(receipt,resolved[index])));
  if(!closed.length)return;
  const removed=new Set(closed.map(attachment=>attachment.epoch));
  const activeClosed=closed.includes(owner);
  const groupId=displayedPaneGroup;
  const groupChanged=closed.some(attachment=>paneGroups.groupOf(attachment.epoch)===groupId);
  const order=orderedLocalTabs(),activeIndex=order.indexOf(target.epoch);
  const nearby=[...order.slice(activeIndex+1),...order.slice(0,Math.max(0,activeIndex)).reverse()]
    .find(key=>!removed.has(key));
  const parkedSsh=[...sshTabsById.values()].find(record=>record.attachment&&!record.disconnected);
  if(activeClosed)clearClosedActiveTerminal();
  for(const attachment of closed)forgetClosedLocalTab(attachment);
  if(removed.has(lastLocalEpoch))lastLocalEpoch=!activeClosed&&owner&&sshSession===null?owner.epoch:nearby??null;
  if(!activeClosed&&groupChanged)pruneVisibleGroup();
  if(activeClosed){
    setOpenDisabled(false);attach.disabled=button.disabled=false;
  }
  renderLocalTabs();
  let recoveryHint='';
  if(activeClosed){
    const remembered=paneGroups.snapshot(groupId)?.selected??paneGroups.active()?.selected;
    const resume=paneBinding(remembered)?remembered:nearby??(parkedSsh?workspacePaneKeys.remote(parkedSsh.id):null);
    recoveryHint=await resumeAfterClose(resume);
  }else if(localStream)await syncObserver(localStream).catch(()=>{});
  recordLocalLayout();
  return recoveryHint;
}
async function closeMarkedTabs(){
  if(!canCloseMarkedTabs())return;
  captureVisibleGroup();
  const fromCloseButton=closeButtonFocused();
  const target={owner,epoch,viewId:activeSshView,owners:markedLocalOwners(),review:{
    title:'Close marked panes with running work?',confirm:'Close marked panes',
  }};
  let resolved,preparation,result,paused;
  if(target.owners.includes(owner))target.inputWatch={status:status.textContent};
  pendingTerminalClose=target;
  renderLocalTabs();
  try{
    const attachments=await invoke('resolve_close_local_panes',{owners:target.owners});
    resolved=acceptMarkedCloseOwners(attachments,target.owners,target.owner);
    if(!closeReviewCurrent(target))return;
    preparation=await invoke('prepare_close_local_panes',{owners:resolved});
    acceptMarkedClosePreparation(preparation,resolved);
    if(!closeReviewCurrent(target))return;
    const confirmed=preparation.requires_confirmation;
    if(confirmed&&(!await terminalCloseReview.request(target,batchCloseQuestion(target.owners,preparation.work))||!closeReviewCurrent(target)))return;
    if(target.owners.includes(owner)){
      paused=[input.disabled,send.disabled,resize.disabled];
      input.disabled=send.disabled=resize.disabled=true;
    }
    result=acceptMarkedCloseResult(await invoke('commit_close_local_panes',{token:preparation.token,confirmed}),resolved);
  }catch(error){
    if(owner===target.owner&&!target.inputWatch?.changed)status.textContent=`Close marked panes: ${String(error?.message??error)}`;
  }finally{
    if(!result&&typeof preparation?.token==='string')await invoke('cancel_close_local_panes',{token:preparation.token}).catch(()=>{});
    const activeClosed=result?.closed.some(attachment=>sameCloseOwner(attachment,target.owner));
    if(paused&&!activeClosed&&owner===target.owner&&!keyQueue.locked)[input.disabled,send.disabled,resize.disabled]=paused;
    pendingTerminalClose=null;
    renderLocalTabs();
    if(!activeClosed)restoreCloseButtonFocus(fromCloseButton,target.owner);
  }
  if(result){
    const report=closeReporter(result,item=>privatePane(item.owner.epoch));
    report(await reconcileMarkedClose(target,resolved,result));
  }
}
terminalCloseReview=installTerminalCloseReview(document,{isCurrent:closeReviewCurrent,holdKey});
document.addEventListener('visibilitychange',()=>terminalCloseReview.refresh());
closeMarkedButton.addEventListener('click',closeMarkedTabs);
// A program can consume Ctrl+D without exiting the shell. Only associate a
// recent, accepted press with the exit of that exact terminal attachment.
const EOF_EXIT_WINDOW_MS=5000;
async function closeAfterEof(attachment){
  const queue=keyQueue;
  // The last output acknowledgement can beat the keyboard IPC receipt.
  if(queue.pending)await queue.chain;
  if(!ownsInput(attachment,queue)||queue.eof?.owner!==attachment)return;
  queue.eof=null;
  if(recovery||document.hidden||terminalPanel.hidden)return;
  await closeActiveShell({afterEof:true});
}
close.addEventListener('click',()=>closeActiveShell());
async function closeActiveShell({afterEof=false}={}){
  // SSH and local shells can have the same numeric epoch. Retire the poll
  // before Close can give up that view, even if the close response is lost.
  if(pendingTerminalClose||settingSplit||changingTab||switchingSshView||!owner||close.disabled)return;
  if(paneGroups.snapshot(displayedPaneGroup)?.metadata.pinned||sshSession===null&&localTabMetadata.get(epoch)?.pinned){
    status.textContent='Unpin this tab or pane before closing its shell.';return;
  }
  captureVisibleGroup();
  const old=epoch,oldOwner=owner,groupId=displayedPaneGroup;
  const privateClosing=privatePane(activePaneKey());
  const removedSshView=oldOwner.session===sshSession?activeSshView:null;
  const target={owner:oldOwner,viewId:removedSshView,epoch:old,remote:oldOwner.session===sshSession};
  const selected=()=>owner===target.owner&&epoch===target.epoch&&activeSshView===target.viewId;
  const current=()=>selected()&&!document.hidden&&!terminalPanel.hidden;
  const request=async confirmed=>{
    if(!current())throw Error('The terminal changed before Close.');
    if(target.remote){
      const action=target.viewId?{operation:'close_view',view_id:target.viewId,owner:target.owner,confirmed}:{operation:'close_attached',owner:target.owner,confirmed};
      const receipt=await invoke('ssh_terminal',{action});
      if(receipt?.error)throw Error(receipt.error);
      if(target.viewId&&receipt?.view_id!==target.viewId)throw Error('The SSH close target changed.');
      return receipt?.response??receipt;
    }
    return invoke('close_local_pane',{owner:target.owner,confirmed});
  };
  let result;
  pendingTerminalClose=target;
  try{
    result=await request(false);
    if(!selected())return;
    if(result?.closed===false){
      if(!current())return;
      const reported=result.work?.owner;
      if(result.work?.requires_confirmation!==true||reported?.session!==target.owner.session||
          reported.epoch!==target.owner.epoch||reported.generation!==target.owner.generation)throw Error('The close review target changed.');
      if(afterEof){
        status.textContent='Shell exited. Use Close shell to review remaining work.';
        return;
      }
      if(!await terminalCloseReview.request(target,result.work)||!current())return;
      result=await request(true);
      if(!selected())return;
    }
    if(result?.closed!==true)throw Error('Terminal close was not confirmed.');
  }catch(error){
    if(current())status.textContent=`Close error: ${String(error?.message??error)}. Retry Close to finish cleanup.`;
    return;
  }finally{pendingTerminalClose=null;if(result?.closed!==true)renderLocalTabs();}
  if(oldOwner.session===sshSession){
    history.forget(oldOwner);
    if(!removedSshView)viewportPositions.delete(oldOwner.session);
  }
  clearClosedActiveTerminal();renderLocalTabs();
  if(removedSshView)removeSshView(removedSshView);
  if(oldOwner.session!==sshSession){
    forgetClosedLocalTab(oldOwner);
    if(lastLocalEpoch===old)lastLocalEpoch=orderedLocalTabs().at(-1)??null;
  }
  const surviving=paneGroups.snapshot(groupId)??(afterEof?paneGroups.active():null);
  const warning=typeof result?.save_warning==='string'?
    (privateClosing?'Saved SSH shell cleanup needs attention.':result.save_warning):'';
  status.textContent=result?.cleanup_pending===false?'Terminal closed; direct child reaped. Descendant containment is not provided.':
    'Terminal closed; direct-child cleanup handed to bounded supervisor and may still be pending. Descendant containment is not provided.';
  if(warning)status.textContent+=' '+warning;
  sshSession=null;sshInputSuspended=false;sshKeyboardOwner=null;
  setOpenDisabled(false);attach.disabled=button.disabled=false;renderLocalTabs();
  if(surviving){
    await selectWorkspacePane(surviving.selected);
    if(activePaneKey()===surviving.selected&&warning)status.textContent+=' '+warning;
  }
  if(!owner&&!document.hidden)focusTerminal();
  recordLocalLayout();
}
document.querySelector('#command').addEventListener('submit',async event=>{
  event.preventDefault();if(epoch===null||input.disabled||event.isComposing||commandLine.composing)return;
  // Reserve one byte for the appended newline before creating an encoded copy.
  if(input.value.length>4095){status.textContent='Input exceeds 4096-byte bound';return;}
  // jsh's interactive line editor consumes the physical Enter byte.
  const enter=localShellKinds.get(owner?.session)==='jsh'?'\r':'\n';
  const bytes=new TextEncoder().encode(input.value+enter);if(bytes.length>4096){status.textContent='Input exceeds 4096-byte bound';return;}
  noteInputDuringClose();
  paneIntent.cancel();
  const current=epoch,attachment=owner,queue=keyQueue;let at=0;let failed=false;
  const submission={attachment,queue};lineSubmission=submission;
  send.disabled=input.disabled=quickCloseTab.disabled=true;
  try{await queue.chain;if(!ownsInput(attachment,queue))return;if(queue.locked)throw new Error('input unavailable');for(let attempts=0;at<bytes.length&&attempts<128;attempts++){
    if(!ownsInput(attachment,queue))return;
    if(queue.locked)throw new Error('input became unavailable');
    queue.eof=null;
    const n=await invokeAttached('write_shell',{epoch:current,bytes:Array.from(bytes.subarray(at))},attachment);
    // A detached view can reattach at the same epoch. Its old ACK may
    // describe accepted bytes, but cannot edit or refocus the new view.
    if(!ownsInput(attachment,queue))return;
    if(!Number.isInteger(n)||n<0||n>bytes.length-at)throw new Error('invalid write count');at+=n;
    if(n===0)await new Promise(resolve=>setTimeout(resolve,10));
  }if(at!==bytes.length)throw new Error('write blocked; do not resend automatically');restoreCommandDraft(null);if(attachment.session!==sshSession)localDrafts.delete(attachment.session);}
  catch(e){failed=true;if(ownsInput(attachment,queue)){pasteReview.reset();queue.locked=true;status.textContent=`${at} bytes accepted: ${String(e?.message??e)}. Input locked; close/reopen before retrying.`;}}
 finally{if(lineSubmission===submission)lineSubmission=null;if(ownsInput(attachment,queue)){
   if(!failed&&!queue.locked){
     send.disabled=false;input.disabled=false;
     // WebKit can move focus to body while the form is disabled. A later
     // receipt must leave a new edit or a dismissed inspector alone.
     const active=document.activeElement;
     if(sessionTools.open&&!terminalPanel.hidden&&terminalWindowFocused()&&!commandPalette.isOpen()&&
        (active===document.body||active===input||active===send)){
       workbench.hideOverlay();
       if(sessionTools.open)input.focus();else focusTerminal();
     }
     terminalFocus.refresh();
   }
   organism?.updateOwner();
   renderSshTabs();
   renderWorkspaceGroupActions();
   updateShellAgent();
   commandPalette.refreshAvailability();
 }}
});

const colsInput=document.querySelector('#cols'),rowsInput=document.querySelector('#rows');
colsInput.value ||= '100';rowsInput.value ||= '24';
const sizes=resizeQueue({
  getEpoch:()=>changingTab||recovery?null:owner,
  invoke:(command,{epoch:attachment,...args})=>invokeAttached(command,{epoch:attachment.epoch,...args},attachment),
  onDone:async({cols})=>{
    const resized=owner;
    await poll();
    if(owner===resized)await history.refreshProjection(cols);
  },
  onError:e=>{status.textContent=String(e?.message??e);},
});
const fitSize = document.querySelector('#fit-size');
const fitViewport = document.querySelector('#active-pane .viewport');
// At the bottom of the PTY, the spare rows below a Block or Unified prompt are outside
// the canvas. Clicking them should still focus the same native input owner.
fitViewport.addEventListener('click',event=>{
  if(event.target===fitViewport&&!event.defaultPrevented&&!event.ctrlKey&&
      usesBlockPrompt()&&activePane.dataset.chatSurface==='prompt'){
    focusTerminalSurface(!!owner&&!keyQueue.locked&&!input.disabled);
  }
});
const fittedTranscript=document.querySelector('#terminal-chat-transcript');
// A heartbeat can land mid-drag on a wide prompt. Moving the grid
// underneath the pointer changes which characters the release selects.
let promptPan=null,followedLeft=0;
fitViewport.addEventListener('scroll',()=>{
  trackMaximizedScroll();
  promptPan=null;
  // Ignore the rounded position of our own scrollTo.
  if(activePane.dataset.chatSurface!=='prompt'||Math.abs(fitViewport.scrollLeft-followedLeft)<=1)return;
  const frame=visibleLiveFrame();
  if(frame)promptPan={owner,prompt:terminalChat.currentPrompt(),layout:frame.layout,row:frame.cursor_row,col:frame.cursor_col,
    block:usesBlockPrompt()?blockPromptGeometry(frame):null};
});
function readingPrompt(){
  if(!promptPan||promptPan.owner!==owner||promptPan.prompt!==terminalChat.currentPrompt()||ime.isComposing())return false;
  const frame=visibleLiveFrame();
  if(!frame||promptPan.layout!==frame.layout||promptPan.row!==frame.cursor_row||promptPan.col!==frame.cursor_col)return false;
  const block=usesBlockPrompt()?blockPromptGeometry(frame):null;
  return block?.start===promptPan.block?.start&&block?.height===promptPan.block?.height;
}
const peerViewport = document.querySelector('#peer-pane .viewport');
let peerFit = null;
function peerFitScope(){
  const stream=localStream,target=observerTarget();
  if(!fitSize?.checked||!stream?.ready||stream.owner!==owner||changingTab||recovery||maximizedPane||
     !target||stream.observers.multi||!sameObservation(target,stream.observers.targets[0]))return peerFit=null;
  if(peerFit?.stream!==stream||!sameObservation(peerFit.target,target))peerFit={stream,target,size:null};
  return peerFit;
}
const peerSizes=resizeQueue({getEpoch:peerFitScope,invoke:(_,{epoch:{stream,target},rows,cols})=>
  invoke('resize_observed_local_pane',{owner:stream.owner,streamId:stream.channel.id,
    observer:target,rows,cols,windowPixels:windowPixels(rows,cols)}),onDone:()=>{},
  onError:error=>{status.textContent=`Split pane resize unavailable: ${String(error?.message??error)}`;}});
function requestPeerFit(){
  const attached=peerFitScope();
  if(!attached)return;
  const size=viewportDimensions(peerViewport,globalThis.getComputedStyle?.(peerViewport));
  if(!size||(attached.size?.rows===size.rows&&attached.size.cols===size.cols))return;
  attached.size=size;
  void peerSizes.request(size.rows,size.cols);
}
const nestedFit=passivePanes.map((pane,index)=>{
  const view=document.querySelector(`#preview-pane-${index+1} .viewport`);
  let current=null;
  const scope=()=>{
    const target=passiveTargets[index],stream=localStream;
    if(isMixedTree()||!nestedIsVisible()||!stream?.ready||changingTab||recovery||maximizedPane||!target||
        !stream.observers.targets.some(value=>sameObservation(value,target)))return current=null;
    if(current?.stream!==stream||!sameObservation(current.target,target))current={stream,target,size:null};
    return current;
  };
  const queue=resizeQueue({getEpoch:scope,invoke:(_,{epoch:{stream,target},rows,cols})=>
    invoke('resize_observed_local_pane',{owner:stream.owner,streamId:stream.channel.id,observer:target,
      rows,cols,windowPixels:windowPixels(rows,cols)}),onDone:()=>{},
    onError:error=>{status.textContent=`Pane resize unavailable: ${String(error?.message??error)}`;}});
  return {view,queue,request(){
    const attached=scope(),size=attached&&viewportDimensions(view,globalThis.getComputedStyle?.(view));
    if(!size||attached.size?.rows===size.rows&&attached.size?.cols===size.cols)return;
    attached.size=size;void queue.request(size.rows,size.cols);
  }};
});
const fitViewports=[fitViewport,peerViewport,...nestedFit.map(pane=>pane.view)];
let lastFit = null;
function requestFit() {
  fitActiveViewport(null);
}
function fitActiveViewport(openingGrid) {
  if (!fitSize?.checked || !owner || changingTab || recovery || resize.disabled) return;
  requestPeerFit();
  for(const pane of nestedFit)pane.request();
  requestMixedFit();
  // Focused Unified controls can extend beyond a short pane. Keep scrollable
  // overflow out of the grid so browsing commands cannot resize the shell.
  let transcriptHeight=activePane.dataset.chatSurface==='prompt'?fittedTranscript.offsetHeight:0;
  if(transcriptHeight&&activePane.dataset.presentation==='unified'&&activePane.scrollHeight>activePane.clientHeight){
    transcriptHeight=Math.max(0,transcriptHeight-(activePane.scrollHeight-activePane.clientHeight));
  }
  const size = viewportDimensions(fitViewport, globalThis.getComputedStyle?.(fitViewport),undefined,transcriptHeight);
  const sameOwner = lastFit?.owner === owner;
  if (!size || (sameOwner && lastFit.rows === size.rows && lastFit.cols === size.cols)) return;
  lastFit = {owner, ...size};
  colsInput.value=String(size.cols);rowsInput.value=String(size.rows);
  // The first open can confirm the grid before the Channel delivers its
  // snapshot. Only skip an identical post-open fit, never the subscription.
  if (!sameOwner && !state && !sizes.busy() &&
      openingGrid?.rows === size.rows && openingGrid.cols === size.cols) return;
  // A resize can finish before the renderer publishes its frame. Only the
  // initial fit can use the painted grid to suppress an otherwise new size.
  if (!sameOwner && !sizes.busy() && state?.rows.length === size.rows && state.cols === size.cols) return;
  void sizes.request(size.rows, size.cols);
}
function setFit(enabled){
  fitSize.checked=enabled;
  writePreference('aether.fit-terminal',enabled?'on':'off');
  lastFit=null;
  fitViewports.forEach(viewport=>viewport.classList.toggle('fit-terminal',enabled));
  if(enabled)requestFit();
  else{
    peerFit=null;
    sizes.cancelPending();
    peerSizes.cancelPending();
    for(const pane of nestedFit)pane.queue.cancelPending();
    for(const binding of mixedBindings)binding.resizeQueue?.cancelPending();
  }
}
if (fitSize && fitViewport) {
  fitSize.disabled = !invoke;
  fitSize.checked = readPreference('aether.fit-terminal') !== 'off';
  fitViewports.forEach(viewport=>viewport.classList.toggle('fit-terminal',fitSize.checked));
  fitSize.addEventListener('change',()=>setFit(fitSize.checked));
  if(invoke&&typeof ResizeObserver==='function'){
    const observer=new ResizeObserver(entries=>{
      gridChanged();requestFit();
      if(usesBlockPrompt()&&entries.some(entry=>entry.target===fitViewport)){
        terminalChat.followCursor();
      }
    });
    fitViewports.forEach(viewport=>observer.observe(viewport));
    observer.observe(fittedTranscript);
  }
}
function refreshPassiveSurfaces() {
  repaintTerminalSurface(peerCanvas);
  repaintTerminalSurface(historyCanvas);
  for (const pane of passivePanes) repaintTerminalSurface(pane.canvas);
  passiveScale = globalThis.devicePixelRatio || 1;
}
function refreshTerminalScale() {
  const scale = globalThis.devicePixelRatio || 1;
  const frame = visibleLiveFrame();
  if (frame && lastPaintScale !== scale) paintTerminalFrame(frame);
  if (passiveScale !== scale) refreshPassiveSurfaces();
}
function watchTerminalScale() {
  const match = globalThis.matchMedia?.(`(resolution: ${globalThis.devicePixelRatio || 1}dppx)`);
  match?.addEventListener?.('change', () => {
    refreshTerminalScale();
    watchTerminalScale();
  }, {once:true});
}
if (invoke) {
  globalThis.addEventListener?.('resize', refreshTerminalScale);
  watchTerminalScale();
}
resize.addEventListener('click', async () => {
  if (epoch === null || input.disabled) return;
  try {
    const {rows, cols} = dimensions(Number(rowsInput.value), Number(colsInput.value));
    if(fitSize?.checked)setFit(false);
    await sizes.request(rows, cols);
  } catch (e) {
    status.textContent = String(e?.message ?? e);
  }
});
function describeCursor(frame=visibleLiveFrame()){
  refreshHyperlinkHint(frame);
  if(!frame)return;
  if(alternateScreen!==(state?.screen==='alternate'))renderTerminalLocation();
  // The input and preedit share the painted grid's positioning origin.
  const left=frame.cursor_col*CELL_WIDTH,top=frame.cursor_row*CELL_HEIGHT;
  const moved=left!==imeLeft||top!==imeTop;
  if(left!==imeLeft){
    imeInput.style.left=terminalPreedit.style.left=`${left}px`;
    imeLeft=left;
  }
  if(top!==imeTop){
    imeInput.style.top=terminalPreedit.style.top=`${top}px`;
    imeTop=top;
  }
  // Vim can move its hidden cursor while repainting, then reveal it in a
  // separate frame at that same cell. Refresh when it becomes eligible too.
  const attachment=imeGeometryOwner();
  if(attachment&&(moved||attachment!==imeCaretOwner||frame.layout!==imeCaretLayout||ime.isComposing())){
    if(!ime.isComposing())syncEmptyImeCaret(imeInput,terminalPreedit,ime);
    refreshImeGeometry();
  }
  imeCaretOwner=attachment;
  imeCaretLayout=frame.layout;
  rememberLocalGeometry(state);
  const size=`${frame.cols} × ${frame.rows.length}`;
  if(terminalSize.textContent!==size)terminalSize.textContent=size;
  const description=`${size} cells · cursor row ${frame.cursor_row+1}, column ${frame.cursor_col+1} · ${frame.cursor_shape}${frame.cursor_visible?'':' (hidden)'}${frame.pending_wrap?' · wrap pending':''}`;
  if(cursorStatus.textContent!==description){
    // Replacing the node on every cursor move forces style work even in folded Diagnostics.
    const text=cursorStatus.firstChild;
    if(text?.nodeType===3&&text===cursorStatus.lastChild)text.data=description;
    else cursorStatus.textContent=description;
  }
}
function imageAt(event,frame=visibleLiveFrame()){
  if(!owner||owner.session===sshSession||changingTab||recovery||input.disabled||inlineHistory.active()||
      !frame?.images||frame.session!==owner.session||frame.epoch!==owner.epoch)return null;
  if(!Object.keys(frame.images).length)return null;
  const point=terminalCellAt(frame,canvas,event.clientX,event.clientY);
  if(!point)return null;
  const slices=admittedRows(frame.rows)[point.row]?.imageSlices;
  const slice=slices?.findLast(({column,id})=>point.col>=column&&point.col<column+frame.images[id].columns);
  return slice?{...point,image:frame.images[slice.id],revision:frame.revision}:null;
}
// Mouse-reporting applications prevent the DOM click. Observe both pointer
// edges without interfering with their capture or the selection controller.
let imagePress=null,lastImageClick=null,imageOwnsClick=false;
function imageActionAt(event,frame=visibleLiveFrame()){
  if(!event.isTrusted||!event.isPrimary||event.button!==0||event.altKey||event.shiftKey||
      event.metaKey||event.getModifierState?.('AltGraph'))return null;
  const hit=imageAt(event,frame);
  if(!hit)return null;
  // Ctrl-click on a link belongs to its original handler, even if a
  // graphic overlaps the linked cell.
  if(event.ctrlKey&&(hyperlinkAt(event,frame)||filePreview.terminalReferenceAt?.(event)))return null;
  return {...hit,action:event.ctrlKey?'copy':'open'};
}
const cancelImagePress=()=>{imagePress=null;};
canvas.addEventListener('pointerdown',event=>{
  const hit=imageActionAt(event);
  imageOwnsClick=!!hit;
  imagePress=hit?{owner,image:hit.image,action:hit.action,id:event.pointerId,
    x:event.clientX,y:event.clientY,time:event.timeStamp}:null;
  if(!hit)lastImageClick=null;
},true);
function movedFromImage(event){
  return imagePress&&(imagePress.id!==event.pointerId||
    Math.hypot(event.clientX-imagePress.x,event.clientY-imagePress.y)>=3);
}
canvas.addEventListener('pointerup',event=>{
  const pressed=imagePress;
  const valid=pressed&&pressed.owner===owner&&!movedFromImage(event);
  cancelImagePress();
  // Selection may still be showing the press frame while a newer one is
  // already acknowledged. Both must identify the same painted resource.
  const hit=valid&&imageActionAt(event,state);
  if(!hit||hit.action!==pressed.action||hit.image!==pressed.image||
      imageActionAt(event)?.image!==hit.image)return;
  // PointerEvent.detail is usually zero in WebKit. Match the terminal's
  // word double-click interval without retaining the raster between clicks.
  const previous=lastImageClick;
  const {action,x,y,time}=pressed;
  lastImageClick={owner,imageId:hit.image.id,action,x,y,time};
  if(previous?.owner===owner&&previous.imageId===hit.image.id&&previous.action===action&&
      time>=previous.time&&time-previous.time<=450&&Math.hypot(x-previous.x,y-previous.y)<=5)return;
  void invoke('terminal_image_action',{owner,action,revision:hit.revision,row:hit.row,col:hit.col}).catch(error=>{
    if(owner===pressed.owner)status.textContent=String(error?.message??error);
  });
},true);
for(const type of ['pointercancel','pointerleave','lostpointercapture','wheel']){
  canvas.addEventListener(type,cancelImagePress,true);
}
globalThis.addEventListener?.('blur',cancelImagePress);
function hyperlinkAt(event,frame=visibleLiveFrame()){
  if(!owner||owner.session===sshSession||!supportsChannelRendition(frame?.version)||
      frame.session!==owner.session||frame.epoch!==owner.epoch)return null;
  // Admitted tables contain only referenced links. No geometry is needed
  // when the visible frame has none; retain the pointer for a later OSC8 delta.
  let hasLinks=false;
  for(const id in frame.hyperlinks){hasLinks=true;break;}
  if(!hasLinks)return null;
  const point=terminalCellAt(frame,canvas,event.clientX,event.clientY);
  if(!point)return null;
  const cells=admittedRows(frame.rows)[point.row];
  const hit=rowCell(cells,point.col);
  const cell=hit.width===0?rowCell(cells,point.col-1):hit;
  if(cell.style&CELL_CONCEALED)return null;
  const target=frame.hyperlinks[cell.hyperlink_id];
  return target?{...point,target,revision:frame.revision,layout:frame.layout,screen:frame.screen,
    cells,lead:point.col-Number(hit.width===0)}:null;
}
function setLinkHintHidden(hidden){
  if(linkHint.hidden!==hidden)linkHint.hidden=hidden;
}
// Only decorate the contiguous OSC 8 span under the pointer. This overlay
// never mutates cached canvas tiles or replaces program-supplied SGR ink.
function showHyperlinkUnderline(link){
  if(!link)return setLinkHintHidden(true);
  const {cells,lead,row}=link;
  const id=rowCell(cells,lead).hyperlink_id;
  const matches=cell=>cell.hyperlink_id===id && !cell.underline && !(cell.style&(4|CELL_CONCEALED));
  if(!matches(rowCell(cells,lead)))return setLinkHintHidden(true);
  let start=lead,end=lead+rowCell(cells,lead).width;
  while(start>0){
    const previous=start-1-Number(rowCell(cells,start-1).width===0);
    if(previous<0||!matches(rowCell(cells,previous)))break;
    start=previous;
  }
  while(end<cells.length){
    const next=rowCell(cells,end);
    if(!next.width||!matches(next))break;
    end+=next.width;
  }
  linkHint.style.left=`${(canvas.offsetLeft||0)+start*CELL_WIDTH}px`;
  linkHint.style.top=`${(canvas.offsetTop||0)+(row+1)*CELL_HEIGHT-3}px`;
  linkHint.style.width=`${(end-start)*CELL_WIDTH}px`;
  setLinkHintHidden(false);
}
function artifactAt(event, frame=visibleLiveFrame()) {
  if (!event || !owner || fullscreenCodexOwner !== owner || owner.session === sshSession ||
      remoteShellTabs.has(epoch) || changingTab || recovery || input.disabled || inlineHistory.active() ||
      frame?.screen !== 'alternate' || frame.session !== owner.session || frame.epoch !== owner.epoch ||
      liveSelection?.snapshot() || event.buttons) return null;
  const point = terminalCellAt(frame,canvas,event.clientX,event.clientY);
  if (!point) return null;
  return artifactHit(admittedRows(frame.rows)[point.row],frame.cols,point.col);
}
function refreshHyperlinkHint(frame=visibleLiveFrame()){
  const pointer=hoveredLinkPoint;
  if(!owner||owner!==pointer?.attachment||!frame)hoveredLinkPoint=null;
  const image=(hoveredLinkPoint?.plain||hoveredLinkPoint?.ctrlOnly)&&imageAt(pointer,frame);
  const link=(image||hoveredLinkPoint?.ctrlOnly)&&hyperlinkAt(pointer,frame);
  const reference=image&&!link&&filePreview.terminalReferenceAt?.(pointer);
  const artifact=hoveredLinkPoint?.plain&&artifactAt(pointer,frame);
  const visible=(link||image||artifact)&&(!document.elementFromPoint||document.elementFromPoint(pointer.clientX,pointer.clientY)===canvas);
  let title='';
  if(visible){
    if(artifact)title='Click to preview ' + artifact.uri.slice('sandbox:'.length);
    else if(pointer.ctrlOnly&&link)title=`Ctrl-click to open ${link.target}`;
    else if(pointer.ctrlOnly&&reference)title=`Ctrl+Click to preview ${reference.path}`;
    else if(pointer.ctrlOnly)title='Ctrl-click to copy image';
    else title='Click to open in the default image viewer'+(link||reference?'':' · Ctrl-click to copy image');
  }
  if(canvas.title!==title)canvas.title=title;
  const nextCursor=visible?'pointer':'';
  if(canvas.style.cursor!==nextCursor)canvas.style.cursor=nextCursor;
  showHyperlinkUnderline(visible&&pointer.ctrlOnly?link:null);
}
// A live redraw can replace a link between pointerdown, pointerup and click.
// Keep the destination and cell, without retaining old rows or frame data.
let linkPress=null;
function clickedLink(event){
  if(!event.isTrusted||event.defaultPrevented||event.button!==0||!event.ctrlKey||
      event.altKey||event.shiftKey||event.metaKey||event.getModifierState?.('AltGraph'))return null;
  return hyperlinkAt(event);
}
function sameLink(press,link){
  return link&&press?.owner===owner&&link.layout===press.layout&&link.screen===press.screen&&
    link.row===press.row&&link.lead===press.lead&&link.target===press.target;
}
canvas.addEventListener('pointerdown',event=>{
  const link=event.isPrimary&&clickedLink(event);
  linkPress=link?{owner,id:event.pointerId,layout:link.layout,screen:link.screen,
    row:link.row,lead:link.lead,target:link.target}:null;
},true);
canvas.addEventListener('pointerup',event=>{
  if(linkPress&&event.pointerId===linkPress.id&&sameLink(linkPress,clickedLink(event)))linkPress.released=true;
  else linkPress=null;
},true);
for(const type of ['pointercancel','wheel'])canvas.addEventListener(type,()=>{linkPress=null;},true);
function clearHyperlinkHint(){
  linkPress=null;
  hoveredLinkPoint=null;
  refreshHyperlinkHint(null);
}
function pointerModifiers(event,pressed){
  // WebKitGTK may report the modifier mask from just before the key event.
  const held=(key,flag)=>event.key===key?pressed:flag;
  const ctrl=held('Control',event.ctrlKey);
  const other=held('Shift',event.shiftKey)||held('Alt',event.altKey)||held('Meta',event.metaKey);
  return {ctrlOnly:Boolean(ctrl&&!other),plain:!ctrl&&!other};
}
function updateHyperlinkModifier(event,pressed){
  const {ctrlOnly,plain}=pointerModifiers(event,pressed);
  if(!hoveredLinkPoint||(hoveredLinkPoint.ctrlOnly===ctrlOnly&&hoveredLinkPoint.plain===plain))return;
  hoveredLinkPoint.ctrlOnly=ctrlOnly;
  hoveredLinkPoint.plain=plain;
  refreshHyperlinkHint();
}
document.addEventListener?.('keydown',event=>updateHyperlinkModifier(event,true),true);
document.addEventListener?.('keyup',event=>updateHyperlinkModifier(event,false),true);
globalThis.addEventListener?.('blur',clearHyperlinkHint);
document.addEventListener?.('visibilitychange',()=>{if(document.hidden)clearHyperlinkHint();});
canvas.addEventListener('pointermove',event=>{
  if(movedFromImage(event))cancelImagePress();
  hoveredLinkPoint={attachment:owner,clientX:event.clientX,clientY:event.clientY,buttons:event.buttons,...pointerModifiers(event)};
  refreshHyperlinkHint();
});
canvas.addEventListener('pointerleave',clearHyperlinkHint);
canvas.addEventListener('click',event=>{
  const press=linkPress;
  linkPress=null;
  // A new frame may have arrived after the pointerup. Never let the same
  // image gesture also activate a newly painted file or OSC 8 link.
  if(imageOwnsClick&&event.isTrusted&&event.button===0&&event.ctrlKey){
    imageOwnsClick=false;
    event.preventDefault();
    return;
  }
  if(!press?.released)return;
  const link=clickedLink(event);
  if(!sameLink(press,link))return;
  event.preventDefault();
  const attachment=owner;
  void invoke('open_terminal_hyperlink',{owner:attachment,revision:link.revision,row:link.row,col:link.col}).catch(error=>{
    if(owner===attachment)status.textContent=String(error?.message??error);
  });
},true);
let blockPromptHeight=0;
function revealLiveCursor(){
  inlineHistory.reset();
  const frame=visibleLiveFrame();
  if(!frame)return;
  const viewport=document.querySelector('#active-pane .viewport');
  const prompt=activePane.dataset.chatSurface==='prompt';
  const block=prompt&&usesBlockPrompt() ? blockPromptGeometry(frame) : null;
  if(block&&block.height!==blockPromptHeight){
    blockPromptHeight=block.height;
    panes.style.setProperty('--block-prompt-height',`${block.height}px`);
  }
  const target=cursorTarget(frame,selectionOverlay?.parentElement ?? canvas,viewport);
  if(prompt){
    const visible=Math.max(1,Math.floor(viewport.clientHeight/CELL_HEIGHT));
    const start=block?.start??Math.max(0,frame.cursor_row-1);
    target.top=Math.max(start,frame.cursor_row-visible+1)*CELL_HEIGHT;
  }
  promptPan=null;followedLeft=target.left;
  viewport.scrollTo(target);
}
document.querySelector('#reveal-cursor').addEventListener('click',()=>{
  if(historyPanel.open)closeHistory(false);
  workbench.closeCenter(false);
  workbench.hideOverlay();
  revealLiveCursor();
  focusTerminal();
});


// Browser supplies logical events only; Rust chooses all terminal wire sequences.
let lineSubmission=null;
function writableOrSending(){
  // Output can precede the Send line receipt. The disabled form prevents
  // a second submit while this exact writer still owns the terminal.
  return !keyQueue.locked&&(!input.disabled||
    (!!lineSubmission&&ownsInput(lineSubmission.attachment,lineSubmission.queue)));
}
const terminalFocus = installTerminalFocus({
  document, window: globalThis,
  getOwner: focusOwner,
  isTerminalElement: element => element === canvas || element === imeInput,
  send: enqueueFocus,
});
function focusOwner() {
  return owner && (owner.session !== sshSession || owner === sshFocusOwner) ? owner : null;
}
function canReportMouse(attachment) {
  return attachment !== null && (attachment.session !== sshSession || attachment === sshMouseOwner);
}
function ownsInput(attachment,queue){
  return changingTab===null&&attachment!==null&&owner===attachment&&keyQueue===queue;
}
function clearCloseFeedback(){
  if(!closeFeedback)return;
  clearTimeout(closeFeedback.timer);
  closeFeedback=null;
  delete quickCloseTab.dataset.keyPending;
}
function beginQueuedInput(queue){
  // A key release can still be pending after the last frame enabled Close.
  // Keep the toolbar in sync without repainting the roster on every key.
  if(++queue.pending===1&&!quickCloseTab.disabled){
    queue.restoreQuickClose=true;
    quickCloseTab.disabled=true;
    // Delayed CSS transitions still wake WebKit for each keystroke. Keep
    // the current colors for a short receipt, never the enabled action.
    quickCloseTab.dataset.keyPending='';
    closeFeedback={owner,queue,timer:setTimeout(clearCloseFeedback,150)};
  }
}
function finishQueuedInput(queue){
  if(queue.pending)return;
  clearCloseFeedback();
  // A frame can render while a key receipt is in flight. Once the queue
  // drains there may be no further output to re-enable tab controls.
  if(queue.refreshTabs){
    queue.refreshTabs=false;
    renderSshTabs();
    renderWorkspaceGroupActions();
  }else if(queue.restoreQuickClose){
    // Changes to the active group, its pins or the roster take the path above.
    // Restore the prior state even during preedit. Cancelling an IME candidate
    // need not produce another frame. Close still validates at activation.
    quickCloseTab.disabled=lineInputPending();
  }
  queue.restoreQuickClose=false;
  commandPalette.refreshAvailability();
  paneIntent.settle(queue);
}
function enqueueFocus(attachment, focused) {
  const queue = keyQueue;
  const advisory = queue.focusPending ?? 0;
  if (!ownsInput(attachment, queue) || input.disabled || queue.locked || recovery ||
      advisory >= 2 || queue.pending >= 126) return false;
  queue.focusPending = advisory + 1;
  endStrokeRun(queue);
  queue.chain = queue.chain.then(async () => {
    if (!ownsInput(attachment, queue) || attachment !== focusOwner() ||
        input.disabled || queue.locked || recovery) return;
    try {
      await invokeAttached('focus_shell', {epoch: attachment.epoch, focused}, attachment);
    } catch {
      // View retirement or a pending write can race this advisory input.
    }
  }).finally(() => {
    queue.focusPending--;
    terminalFocus.refresh();
  });
  return true;
}
function cancelCodexPause(){
  keyQueue.codexTyping=null;
  endStrokeRun(keyQueue);
  keyQueue.codexFocus=(keyQueue.codexFocus??0)+1;
}
function localTypingActive(attachment){
  return attachment!==null&&attachment===localView()&&
    !remoteShellTabs.has(attachment.epoch)&&terminalCursorFocused()&&!input.disabled&&
    !pendingTerminalClose&&!ime.isComposing()&&pasteReviewPanel.hidden;
}
function codexTypingActive(attachment){
  return attachment===fullscreenCodexOwner&&localTypingActive(attachment);
}
function endStrokeRun(queue){
  queue.flushStrokes?.();
  queue.typingRun=null;
  queue.strokeTail=null;
}
// WebKit can dispatch a physical burst over many event-loop turns. The
// first three presses leave immediately. If the input is already late,
// give the next physical pairs a single bounded window to share the IPC.
// The deadline belongs to the oldest queued press and never slides.
function noteStroke(queue,stroke,typed,release){
  if(!stroke){
    // A press may already be in flight when its release arrives. That
    // release cannot form a pair but does not interrupt rapid typing.
    if(!typed||!release)queue.typingRun=null;
    queue.flushStrokes?.();
    return;
  }
  if(release){
    if(queue.pending>=32)queue.flushStrokes?.();
    return;
  }
  const event=stroke.down,at=event[physicalStamp],previous=queue.typingRun;
  const gap=at-previous?.at;
  const count=gap>=0&&gap<=4&&previous.generation===event.focus_generation
    ?previous.count+1:1;
  queue.typingRun={at,count,generation:event.focus_generation};
  // Capture at admission. The queue can contain a later key or command by
  // the time this press reaches the front and asks for its echo.
  stroke.continuation=count>1;
  if(count===1)queue.flushStrokes?.();
  // A stroke received behind a full collection window already had its
  // chance to join that packet. Do not park a short remainder again.
  if(count<4||queue.pending>=32)return;
  const lag=Date.now()-event.native_time;
  if(lag>=32)stroke.deadline=localPaintTime()+(lag>150?32:16);
}
function collectStrokes(queue,stroke){
  const wait=stroke.deadline-localPaintTime();
  if(wait<=0||queue.pending>=32||!queue.strokeTail)return;
  // No collection across an intervening command, a lost release or focus.
  let last=stroke;
  while(last.next)last=last.next;
  if(last!==queue.strokeTail)return;
  return new Promise(resolve=>{
    const timer=setTimeout(finish,Math.ceil(wait));
    function finish(){
      clearTimeout(timer);
      queue.flushStrokes=null;
      resolve();
    }
    queue.flushStrokes=finish;
  });
}
// Link only adjacent physical press/release pairs. Never synthesize a release.
function queueStroke(queue,event){
  const tail=queue.strokeTail;
  queue.strokeTail=null;
  // Keep ordinary shell paths and flags together. This is the set of
  // printable positions checked by native_keyboard::valid_text_strokes.
  if(!event||!/^(Key[A-Z]|Digit[0-9]|Space|Minus|Equal|BracketLeft|BracketRight|Semicolon|Quote|Backquote|Backslash|Comma|Period|Slash)$/.test(event.code))return;
  if(event.phase==='release'){
    if(tail&&!tail.up&&tail.down.code===event.code&&tail.down.name===event.name&&
        tail.down.focus_generation===event.focus_generation){
      tail.up=event;
      return queue.strokeTail=tail;
    }
  }else if(event.text&&event.name===event.text){
    const stroke={down:event};
    if(tail?.up&&tail.down.focus_generation===event.focus_generation)tail.next=stroke;
    return queue.strokeTail=stroke;
  }
}
function enqueueLogical(command,payload,onReceipt,{permit,readPaste}={}){
  if(epoch===null||input.disabled)return;
  const queue=keyQueue;
  const mouse=command==='mouse_shell';
  // WebKit can deliver a nameless reset between a shortcut and the
  // modifier keyups. It still goes through native function-key resolution
  // in order, but must not cancel the pending switch as if it were text.
  const advisoryKey=command==='key_event_shell'&&advisoryTerminalKey(payload.event);
  if(!advisoryKey)paneIntent.cancel();
  if(!mouse&&!advisoryKey){
    if(pendingTerminalClose)noteInputDuringClose();
    inlineHistory.reset();
  }
  if (mouse && (!canReportMouse(owner) || queue.pending >= (payload.report.kind === 'release' ? 128 : 126))) return;
  // A fast keyup can arrive before its press is acknowledged. Reserve
  // release slots separately. Only plain trusted physical typing on the
  // local keyboard gets the larger bound. Control operations stay at 128.
  const physical=command==='key_event_shell'?payload.event:null;
  const release=physical?.phase==='release';
  if(!release&&(command==='key_event_shell'?payload.event.name==='Enter':command==='key_shell'&&payload.name==='Enter'))
    permit=pasteReview.submitPermit();
  if(readPaste)cancelCodexPause();
  const releases=queue.releases??0;
  const plain=physical&&(release||physical.phase==='press')&&Number.isSafeInteger(physical.native_time)&&
    !physical.shift&&!physical.alt&&!physical.ctrl&&!physical.super_key&&!readPaste&&
    (release||!permit)&&owner===localView()&&!remoteShellTabs.has(epoch)&&
    (physical.name==='Enter'||(release?[...physical.name].length===1:physical.text===physical.name));
  const typed=plain&&physical.name!=='Enter';
  const typingBudget=release?'typingReleases':'typingPresses';
  const typingPending=queue[typingBudget]??0;
  const otherPending=(release?releases:queue.pending-releases)-typingPending;
  if(typed?typingPending>=1024:otherPending>=128){
    pasteReview.reset();queue.locked=true;status.textContent='Keyboard queue full; input locked. Close/reopen before retrying.';
    input.disabled=send.disabled=true;return;
  }
  if(!mouse&&!advisoryKey){promptPan=null;terminalCursor.noteInput();}
  if(typed)queue[typingBudget]=typingPending+1;
  if(release)queue.releases=releases+1;
  const current=epoch,attachment=owner;beginQueuedInput(queue);
  const focus=queue.codexFocus;
  const stroke=queueStroke(queue,plain?physical:null);
  noteStroke(queue,stroke,typed,release);
  // Ctrl, Alt and Shift can still be in flight when the shortcut arrives.
  // Keep their PTY ordering without treating them as unsent command text.
  if(advisoryKey)queue.advisoryKeys=(queue.advisoryKeys??0)+1;
  if(queue.pending===1)commandPalette.refreshAvailability();
  queue.chain=queue.chain.then(async()=>{
    if(!release&&stroke?.deadline!==undefined&&!stroke.sent&&
        ownsInput(attachment,queue)&&!queue.locked&&focus===queue.codexFocus&&
        localTypingActive(attachment)&&state?.cursor_visible!==false){
      const collecting=collectStrokes(queue,stroke);
      if(collecting)await collecting;
    }
    if(stroke&&queue.strokeTail===stroke)queue.strokeTail=null;
    if(stroke?.sent){onReceipt?.(false);return;}
    const previous=queue.codexTyping;
    if(!release)queue.codexTyping=null;
    if(!ownsInput(attachment,queue)||queue.locked||mouse&&!canReportMouse(attachment)||permit&&!permit())return;
    try{
      // Serial WebView receipts can compress a real pause into Codex's
      // paste-burst window. Preserve only that pause, never synthesize Return.
      let typing=null;
      if(plain&&!release&&physical[physicalStamp]!==undefined&&focus===queue.codexFocus&&codexTypingActive(attachment)){
        const sameFocus=previous&&previous.generation===physical.focus_generation;
        if(physical.text&&physical.text===physical.name){
          typing={at:physical[physicalStamp],generation:physical.focus_generation,
            count:sameFocus?previous.count+1:1};
        }else if(physical.name==='Enter'&&physical.code==='Enter'&&sameFocus&&
                 previous.count>=3&&physical[physicalStamp]-previous.at>=250){
          const remaining=160-(localPaintTime()-previous.ack);
          if(remaining>0){
            await new Promise(resolve=>setTimeout(resolve,Math.ceil(remaining)));
            if(!ownsInput(attachment,queue)||queue.locked||focus!==queue.codexFocus||
                !codexTypingActive(attachment)){
              onReceipt?.(false);
              return;
            }
          }
        }
      }
      let finishImage;
      if(readPaste){
        const paste=await readPaste();
        if(!ownsInput(attachment,queue)||queue.locked||!paste){onReceipt?.(false);return;}
        if(paste.kind==='text'){
          // There was no physical V on the wire, so no Kitty release is due.
          onReceipt?.(false);onReceipt=undefined;
          command='paste_shell';payload={text:paste.text};
          // Keep the u64 as a decimal string through Tauri and the SSH relay.
          if(paste.image_generation!==undefined){
            finishImage=paste.finishImage;
            payload[attachment.session===sshSession?'image_generation':'imageGeneration']=paste.image_generation;
          }
        }
      }
      if(localStream?.owner===attachment&&!advisoryKey&&(command==='key_event_shell'||command==='text_shell')){
        localStream.inputPaintUntil=localPaintTime()+LOCAL_INPUT_PAINT_WINDOW_MS;
        // Accelerate the first echo, including an isolated keystroke. Further
        // packets of the same physical burst use the normal Channel credit
        // and frame budget. Forcing its pending frame out on every IPC would
        // repeatedly paint an old cursor while later input is still queued.
        if(!stroke?.continuation||focus!==queue.codexFocus){
          localStream.inputPaintPending=true;
          if(localStream.flushActive)void Promise.resolve().then(localStream.flushActive);
        }
      }
      if(!mouse&&!advisoryKey)queue.eof=null;
      if(!release&&stroke?.next?.up&&focus===queue.codexFocus&&localTypingActive(attachment)){
        const strokes=[];
        for(let item=stroke;item?.up&&strokes.length<32;item=item.next)strokes.push(item);
        const events=strokes.map(item=>[item.down,item.up]);
        const accepted=await invokeAttached('text_strokes_shell',{epoch:current,events},attachment);
        if(!Number.isInteger(accepted)||accepted<0||accepted>strokes.length)
          throw Error('Missing keyboard receipt');
        if(accepted){
          strokes.length=accepted;
          // The native encoder already emitted exactly the releases required
          // by the current keyboard mode. Retire these existing FIFO slots.
          for(const item of strokes)item.sent=true;
          if(typing&&ownsInput(attachment,queue)&&focus===queue.codexFocus){
            queue.codexTyping={...typing,at:strokes.at(-1).down[physicalStamp],
              count:typing.count+strokes.length-1,ack:localPaintTime()};
          }
          onReceipt?.(false);
          return;
        }
        // A preview or unsettled frame declined the packet before any
        // input. Keep those strokes on their original single-key path.
        for(const item of strokes){
          if(item.down.name!=='a'||item.next?.down.name!=='a')item.next=null;
        }
        if(!ownsInput(attachment,queue)||queue.locked)return;
      }
      const result=await invokeAttached(command,{epoch:current,...payload},attachment);
      if(ownsInput(attachment,queue)){
        finishImage?.(result);
        if(typing&&focus===queue.codexFocus)queue.codexTyping={...typing,ack:localPaintTime()};
        const key=command==='key_event_shell'?payload.event:command==='key_shell'?payload:null;
        if(!advisoryKey&&key?.ctrl&&!key.shift&&!key.alt&&!key.super_key&&key.name.toLowerCase()==='d')
          queue.eof={owner:attachment,until:Date.now()+EOF_EXIT_WINDOW_MS};
        onReceipt?.(result);
        if(!advisoryKey&&!localStream&&sshPoll?.owner===attachment)
          sshPoller.noteInput({isSshBatch:true,poll});
      }
    }
    catch(e){if(!mouse&&ownsInput(attachment,queue)){pasteReview.reset();queue.locked=true;input.disabled=send.disabled=true;renderTerminalStage();status.textContent=`Input not accepted: ${String(e?.message??e)}. Close/reopen before retrying.`;}}
  }).finally(()=>{
    queue.pending--;
    if(typed)queue[typingBudget]--;
    if(release)queue.releases--;
    if(advisoryKey)queue.advisoryKeys--;
    if(ownsInput(attachment,queue))finishQueuedInput(queue);
    if (queue.pending === 125) terminalFocus.refresh();
  });
  return queue.chain;
}
function clipboardHasImage(data){
  if(!data)return false;
  if(Array.from(data.items??[]).some(item=>typeof item?.type==='string'&&item.type.toLowerCase().startsWith('image/')))return true;
  if(Array.from(data.files??[]).some(file=>typeof file?.type==='string'&&file.type.toLowerCase().startsWith('image/')))return true;
  if(Array.from(data.types??[]).some(type=>typeof type==='string'&&type.toLowerCase().startsWith('image/')))return true;
  return false;
}
// A desktop paste need not have a physical V keyup. Reserve both events
// together, keeping Kitty releases behind the native read and press receipt.
function enqueuePasteShortcut(readPaste){
  if(keyboardView()){
    const shortcut={key:'v',code:'KeyV',ctrlKey:true};
    terminalKeys.down(shortcut,false,(key,receipt)=>enqueueLogical('key_event_shell',{event:key},receipt,{readPaste}));
    terminalKeys.up(shortcut);
  }else enqueueLogical('key_shell',{name:'v',shift:false,alt:false,ctrl:true},undefined,{readPaste});
}
let selectionShortcut=null;
function keydown(event){
  terminalKeys.clearText();
  // Respect an earlier control or capture handler that already owns this key.
  if(event.defaultPrevented||(sshSession!==null&&recovery))return;
  if(epoch===null||input.disabled||ime.isComposing()||event.isComposing||event.keyCode===229||event.getModifierState?.('AltGraph')||event.key==='Dead'||event.key==='Process')return;
  if(pasteReview.handleOriginKey(event))return;
  // A held copy key must not turn into an interrupt or submit the draft
  // after the first keydown cleared the local Codex selection.
  if(event.repeat && selectionShortcut && selectionShortcut===event.code){event.preventDefault();return;}
  if(!event.repeat)selectionShortcut=null;
  if(historyCanvas.hidden && liveSelection?.hasCopyOnSelect() && !modifierKey(event.key)){
    const plain=!event.ctrlKey&&!event.shiftKey&&!event.altKey&&!event.metaKey;
    const copy=event.ctrlKey&&!event.altKey&&!event.metaKey&&event.key.toLowerCase()==='c' ||
      plain&&event.key==='Enter';
    if(copy||plain&&event.key==='Escape'){
      event.preventDefault();
      selectionShortcut=event.code;
      if(copy&&!event.repeat)void copyTerminalSelection();
      liveSelection.clearSelection();
      return;
    }
    liveSelection.clearSelection();
  }
  if(workflows.consumeEnterRepeat(event)){event.preventDefault();return;}
  if(event.key==='Enter'&&!event.repeat&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&
      terminalChat.currentSurface()==='prompt')blocks.followOnSubmit();
  if(terminalChat.currentSurface()==='prompt'&&blocks.pageTranscript(event)){event.preventDefault();return;}
  if(inlineHistory.page(event)){event.preventDefault();return;}
  const ctrlV=event.ctrlKey&&!event.altKey&&!event.metaKey&&event.key.toLowerCase()==='v';
  const desktopPaste=event.shiftKey&&(ctrlV||
    (event.key==='Insert'&&!event.ctrlKey&&!event.altKey&&!event.metaKey));
  // WebKit can drop a pure image paste. For local terminals ask GTK for
  // the same clipboard on all three chords, preserving the physical Ctrl+V
  // keyup and synthesizing a complete shortcut for desktop image pastes.
  if((ctrlV&&!event.shiftKey)||(desktopPaste&&localView()&&!remoteShellTabs.has(owner.epoch))){
    if(typeof invoke!=='function'){pasteReview.guardSubmit();return;}
    event.preventDefault?.();
    if(event.repeat)return;
    // Releasing Shift before V can restart repeat as a fresh Ctrl+V.
    holdKey(event);
    const readPaste=pasteReview.readNative(invoke('read_terminal_paste',{owner,sshView:sshClipboardView()}),event.currentTarget,!desktopPaste);
    if(desktopPaste)enqueuePasteShortcut(readPaste);
    else if(keyboardView()){
      terminalKeys.down(event,false,(key,receipt)=>enqueueLogical('key_event_shell',{event:key},receipt,{readPaste}));
    }else{
      enqueueLogical('key_shell',{name:event.key,shift:false,alt:false,ctrl:true},undefined,{readPaste});
    }
    return;
  }
  // Reserve remaining desktop paste chords. Ctrl+Alt+V belongs to the PTY.
  if(desktopPaste||(!event.altKey&&event.metaKey&&!event.ctrlKey&&event.key.toLowerCase()==='v')){
    if(event.repeat)return event.preventDefault();
    holdKey(event);
    pasteReview.guardSubmit();
    return;
  }
  if(keyboardView()){
    if(terminalKeys.down(event,event.currentTarget===imeInput))event.preventDefault();
    return;
  }
  if(event.metaKey)return;
  const name=terminalKeyName(event);
  const named=/^(Arrow(Up|Down|Left|Right)|Home|End|Insert|Delete|PageUp|PageDown|F([1-9]|1[0-2])|Enter|Escape|Backspace|Tab)$/;
  const keypad=/^Numpad([0-9]|Decimal|Divide|Multiply|Subtract|Add|Enter|Equal|Comma)$/.test(event.code)
    ? {code:event.code,num_locked:event.getModifierState?.('NumLock')===true}
    : null;
  const namedKey=named.test(name)||keypad?.code==='Numpad5'&&name==='Clear';
  if(!namedKey&&[...name].length!==1)return;
  if(event.currentTarget===imeInput&&!namedKey&&!keypad&&!event.ctrlKey&&!event.altKey)return;
  event.preventDefault();enqueueLogical('key_shell',{name,shift:event.shiftKey,alt:event.altKey,ctrl:event.ctrlKey,...(keypad?{keypad}:{})});
}
function keyup(event){
  if(selectionShortcut===event.code)selectionShortcut=null;
  terminalKeys.up(event);
}
canvas.addEventListener('keydown',keydown);imeInput.addEventListener('keydown',keydown);
canvas.addEventListener('keyup',keyup);imeInput.addEventListener('keyup',keyup);
function paste(event){
  if(epoch===null||input.disabled)return;
  cancelCodexPause();
  event.preventDefault();const text=event.clipboardData?.getData('text/plain')||'';
  if(!text&&clipboardHasImage(event.clipboardData)){
    pasteReview.reset();
    ime.afterPendingCommit(enqueuePasteShortcut);
    return;
  }
  pasteReview.offer(text,event.currentTarget);
}
canvas.addEventListener('paste',paste);imeInput.addEventListener('paste',paste);
pasteReview.bindMenu({
  canvas,button:document.querySelector('#terminal-paste-menu'),origin:imeInput,
  available:()=>typeof invoke==='function'&&!changingTab&&!recovery&&!keyQueue.locked&&!ime.isComposing(),
  onReading:terminalChat.setPasteReading,
  read:()=>invoke('read_terminal_paste'),
});

copySelection?.addEventListener('click', () => {
  const selection = visibleGridSelection()?.snapshot();
  if (!selection) return;
  history.reset();
  const output = document.querySelector('#history-output');
  document.querySelector('#terminal-history').open=true;
  output.value = selection.text;
  output.focus();
  output.select();
});

document.querySelector('#copy-visible').addEventListener('click',()=>{
  const frame = historyCanvas.hidden ? visibleLiveFrame() : inlineHistory.visibleFrame();
  if(!frame)return;
  history.reset();
  const output=document.querySelector('#history-output');
  // Match Rust archive copy: strip ASCII blank padding, not displayed
  // Unicode spaces such as NBSP or the wide ideographic space.
  const joinWrappedRows=joinLiveWraps(frame);
  output.value=frame.rows.map((row,index)=>{
    const wrapped=joinWrappedRows&&(frame.row_wrapped?.[index]??row.wrapped);
    const boundary=wrapped&&index+1<frame.rows.length?wrappedCopyEnd(frame,index):undefined;
    const end=Math.min(frame.cols,boundary??frame.cols);
    const text=(end>=row.length?row:row.slice(0,end)).map(visibleCellText).join('');
    return wrapped
      ? text : text.replace(/ +$/,'')+(index+1<frame.rows.length?'\n':'');
  }).join('');
  document.querySelector('#history-label').textContent=`Visible grid snapshot ${frame.revision}. Select and copy normally.`;
});

async function recoverOutput(previousStatus=null){
  if(pendingTerminalClose||settingSplit||epoch===null||changingTab||switchingSshView||recovery?.epoch===epoch)return;
  const current=epoch,attachment=owner,ticket=++transport,operation={epoch:current};recovery=operation;detach.disabled=true;stopTransport();polling=null;
  ime.reset();
  setLocalTools(false);renderLocalTabs();
  try {
    if(attachment.session===sshSession&&sshReloadNeeded){
      sshReloadNeeded=false;
      const result=await invoke('ssh_terminal',{action:{operation:'prepare_reload',owner:attachment,view:captureSshReloadView()}});
      if(epoch!==current||transport!==ticket)return;
      saveReloadTicket(result?.ticket,globalThis.sessionStorage);
      globalThis.location.reload();
      return;
    }
    const isLocal=attachment.session!==sshSession;
    let options=isLocal&&(localTransport==='channel'||localTransport==='recovery'&&localFrameRecovery)?channelSnapshots():{};
    let result;
    try{result=await invokeAttached('recover_shell',{epoch:current,...options},attachment);}
    catch(error){
      // Encoding precedes the host's generation change. The v3 path can be
      // retried with the Channel when its smaller counters cannot name the snapshot.
      if(!isLocal||localTransport!=='recovery'||options.frameVersion||typeof Channel!=='function'||
          !['revision exhausted','layout exhausted'].includes(String(error?.message??error))||
          epoch!==current||transport!==ticket)throw error;
      options=channelSnapshots();
      result=await invokeAttached('recover_shell',{epoch:current,...options},attachment);
    }
    if(epoch!==current||transport!==ticket)return;
    const nextOwner=acceptOwner(result.owner);
    if(nextOwner.session!==attachment.session||nextOwner.epoch!==current||
        nextOwner.generation<=attachment.generation) throw new Error('foreign terminal recovery');
    const next=isLocal?acceptAttachedSnapshot(result.frame,nextOwner,options):acceptSshSnapshot(result,nextOwner);
    if(keyQueue.pending||(!keyQueue.locked&&input.disabled&&!restoringLocalLayout)){
      pasteReview.reset();keyQueue.locked=true;input.disabled=send.disabled=true;
    }
    const resumeInput=!isLocal&&result.input_allowed===true&&!keyQueue.pending&&
      (sshInputSuspended||(!input.disabled&&!keyQueue.locked));
    owner=nextOwner;
    if(isLocal)rememberLocalTab(nextOwner,undefined,undefined,result.remote_shell===true);
    else{
      const remembered=sshTabsById.get(activeSshView);
      if(remembered)remembered.attachment=nextOwner;
      sshKeyboardOwner=result.input_allowed===true&&result.keyboard_event_reporting===true?nextOwner:null;
    }
    paintLiveFrame(next);state=next;describeCursor();
    const confirmation=await confirmSnapshot(nextOwner,next,resumeInput);
    if(epoch!==current||transport!==ticket||owner!==nextOwner||!confirmation)return;
    if(!isLocal){
      if(!confirmation.polling){
        if(result.input_allowed!==true){pasteReview.reset();keyQueue.locked=true;input.disabled=send.disabled=resize.disabled=true;}
        else if(sshInputSuspended&&!keyQueue.pending){keyQueue.locked=false;input.disabled=send.disabled=resize.disabled=false;}
      }
      sshInputSuspended=false;
      status.textContent=input.disabled?'SSH output snapshot recovered. Input remains disabled.':'SSH output snapshot recovered.';
    }else if(localTransport==='recovery'){
      localTransport=options.frameVersion?'channel':'poll';
      localFrameRecovery=false;
      if(localInputSuspended&&result.input_allowed===true&&!keyQueue.pending){
        keyQueue.locked=false;input.disabled=send.disabled=resize.disabled=restoringLocalLayout;
      }
      localInputSuspended=false;status.textContent=localTransport==='poll'
        ?'Local output recovered with compatibility polling.':'Local output snapshot recovered.';
    }else{status.textContent=previousStatus??'Output snapshot recovered. Existing input safety locks remain unchanged.';}
    if(!confirmation.polling)await startTransport();
  }catch(e){if(epoch===current&&transport===ticket)status.textContent=`Recovery failed: ${String(e?.message??e)}. Retry recovery or close.`;}
  finally{if(recovery===operation){recovery=null;if(epoch===current&&transport===ticket){detach.disabled=false;setLocalTools(true);renderLocalTabs();}}}
}
recoverButton.addEventListener('click',()=>recoverOutput());


function reloadLocalTabs(){
  return orderedLocalTabs().flatMap(number=>{
    const retained=localTabOwners.get(number),shell=localShellKinds.get(retained?.session);
    if(!retained||!shell)return [];
    return [{...localTabMetadata.get(number),owner:retained,shell,
      ...(remoteShellTabs.has(number)?{remoteKind:remoteShellTabs.get(number)}:{}),paneId:localPaneIds.get(retained.session)??null,
      geometry:localTabGeometry.get(number)??null,draft:localDrafts.get(retained.session)?.text??''}];
  });
}
function captureSshReloadView(){
  captureVisibleGroup();
  const tabs=reloadLocalTabs();
  const active=sshTabsById.get(activeSshView);
  if(active?.attachment===owner&&paneGroups.groupOf(activePaneKey())){
    const viewIds=new Map(),views=tabs.map((tab,localIndex)=>{
      const key=tab.owner.epoch;
      if(!workspaceLocalIds.has(key))workspaceLocalIds.set(key,newWorkspaceId());
      const id=workspaceLocalIds.get(key);viewIds.set(key,id);
      return {id,kind:'local',localIndex};
    });
    const remotes=[];
    for(const remote of sshTabsById.values()){
      if(!remote.attachment||remote.disconnected)continue;
      const viewId=remote.id,id=remote.workspaceId;
      viewIds.set(workspacePaneKeys.remote(viewId),id);
      views.push({id,kind:'ssh',viewId});
      remotes.push({viewId,owner:remote.attachment,draft:remote===active?'':remote.draft?.text??''});
    }
    const groups=paneGroups.list().flatMap(group=>{
      let tree=group.tree;
      for(const key of group.panes)if(tree&&!viewIds.has(key))tree=removePaneTree(tree,key);
      if(!tree)return [];
      const panes=paneRectangles(tree),selected=panes.has(group.selected)?group.selected:panes.keys().next().value;
      return [{id:group.id,active:viewIds.get(selected),tree:encodeWorkspaceTree(tree,viewIds),
        metadata:group.metadata,
        ...(panes.size===group.panes.length&&group.layout.kind!=='single'?{mode:group.layout.kind}:{})}];
    });
    const local=tabs.map(tab=>({...tab,presentation:terminalChat.modeFor(tab.owner.session),
      ...(localTabDirectories.has(tab.owner.epoch)?{cwd:localTabDirectories.get(tab.owner.epoch)}:{})}));
    const localDetached=tabs.find(tab=>sameCloseOwner(tab.owner,detachedLocal))?.owner??null;
    return validateReloadView({version:2,tabs:local,views,remotes,groups,activeGroup:paneGroups.groupOf(activePaneKey()),
      detachedLocal:localDetached,remoteDraft:captureCommandDraft()?.text??''});
  }
  const remembered=paneGroups.snapshot(paneGroups.groupOf(lastLocalEpoch));
  let localTree=remembered?.tree??null;
  for(const key of remembered?.panes??[])if(!localTabOwners.has(key))localTree=removePaneTree(localTree,key);
  const localPanes=[...(paneRectangles(localTree)?.keys()??[])];
  const legacyPair=localPanes.length===2&&remembered?.layout.kind==='pair';
  return validateReloadView({version:1,tabs,...(localPanes.length>1&&!legacyPair?{tree:localTree}:{}),splitEnabled:legacyPair,
  splitEpochs:legacyPair?localPanes:[],detachedLocal,remoteDraft:captureCommandDraft()?.text??''});
}
function restoreSshReloadView(view,{nativeRemotes=[],retainCheckpoint=false}={}){
  // Rehydrate identities only. The saved-layout launch action is intentionally
  // never called: all of these terminals already exist in the native runtime.
  for(const tab of view.tabs){
    localTabEpochs.add(tab.owner.epoch);localTabOwners.set(tab.owner.epoch,tab.owner);
    paneGroups.ensure(tab.owner.epoch);
    localTabMetadata.set(tab.owner.epoch,Object.fromEntries(['title','pinned','marked'].filter(key=>tab[key]!==undefined).map(key=>[key,tab[key]])));
    localShellKinds.set(tab.owner.session,tab.shell);
    if(tab.remoteKind)remoteShellTabs.set(tab.owner.epoch,tab.remoteKind);
    if(tab.paneId!==null)localPaneIds.set(tab.owner.session,tab.paneId);
    if(tab.geometry!==null)localTabGeometry.set(tab.owner.epoch,tab.geometry);
    if(tab.cwd!==undefined)localTabDirectories.set(tab.owner.epoch,tab.cwd);
    if(tab.presentation!==undefined)terminalChat.restoreMode(tab.owner.session,tab.presentation);
    if(tab.draft)localDrafts.set(tab.owner.session,{text:tab.draft});
  }
  if(view.version===2){
    const roster=new Map(nativeRemotes.map(remote=>[remote.view_id,remote]));
    const requests=new Map(view.remotes.map(remote=>[remote.viewId,remote]));
    const runtime=new Map();
    for(const item of view.views){
      if(item.kind==='local'){
        const key=view.tabs[item.localIndex].owner.epoch;
        workspaceLocalIds.set(key,item.id);runtime.set(item.id,key);
      }else{
        const native=roster.get(item.viewId),remote=requests.get(item.viewId);
        const record=rememberSshView(item.viewId,native?.destination??'Retained SSH shell',remote.owner,native?.catalog_id,{select:false});
        if(!record)throw Error('Invalid retained SSH view identity.');
        record.workspaceId=item.id;record.draft=null;record.detached=native?.detached===true;
        runtime.set(item.id,workspacePaneKeys.remote(item.viewId));
      }
    }
    for(const group of view.groups)paneGroups.restore({id:group.id,tree:decodeWorkspaceTree(group.tree,runtime),
      selected:runtime.get(group.active),metadata:group.metadata,...(group.mode?{shares:{mode:group.mode}}:{})});
    const selected=view.groups.find(group=>group.id===view.activeGroup);
    if(selected)paneGroups.activate(runtime.get(selected.active));
    if(retainCheckpoint||savedGroupLayout&&(savedGroupLayout.views.length!==view.views.length||
        savedGroupLayout.views.some(saved=>!runtime.has(saved.id))))protectSavedLayout=true;
  }else{
    const tree=view.tree??(view.splitEnabled?retainedPaneTree(view.splitEpochs,splitAxis):null);
    if(tree){
      if(view.splitEnabled)tree.share=splitShares[splitAxis]*10;
      const panes=paneRectangles(tree),wanted=view.detachedLocal?.epoch;
      paneGroups.adopt(tree,{selected:panes.has(wanted)?wanted:panes.keys().next().value,
        shares:{mode:view.splitEnabled?'pair':'nested'}});
    }
    if(savedGroupLayout)protectSavedLayout=true;
  }
  detachedLocal=view.detachedLocal;lastLocalEpoch=detachedLocal?.epoch??lastLocalEpoch;
}
async function acceptSshReloadWorkspace(result,value,claimed=null){
  if(value.version!==2)return {view:value,nativeRemotes:[],missing:0};
  const nativeRemotes=result.retained_views;
  if(!Array.isArray(nativeRemotes))throw Error('Missing retained SSH actor roster.');
  let locals=[];
  if(value.tabs.length){
    try{locals=await invoke('retained_local_reload_owners',{owners:value.tabs.map(tab=>tab.owner)});}
    catch{/* The active SSH claim can still recover with no verified local panes. */}
  }
  const view=acceptReloadView(value,{locals,remotes:nativeRemotes,claimed,
    restoreRemoteDrafts:!!claimed&&result.input_allowed===true});
  if(claimed&&!view.remotes.some(remote=>remote.viewId===claimed.viewId&&sameCloseOwner(remote.owner,claimed.owner))){
    throw Error('The native active SSH claim did not match the retained workspace.');
  }
  return {view,nativeRemotes,missing:value.views.length-view.views.length};
}
async function claimSshReload(){
  let ticket,grant=false,acceptedOwner=null;
  try{ticket=takeReloadTicket(globalThis.sessionStorage);}catch(error){await recoverSshReloadLayout(error);return;}
  if(!invoke)return;
  if(!ticket){await recoverSshReloadLayout();return;}
  setOpenDisabled(true);attach.disabled=button.disabled=true;
  const attempt=generation;
  try{
    const result=await invoke('ssh_terminal',{action:{operation:'claim_reload',ticket}});
    const value=validateReloadView(result?.view),nextOwner=acceptOwner(result?.owner);
    if(typeof result.input_allowed!=='boolean')throw new Error('Missing SSH host input grant.');
    grant=result.input_allowed;
    const next=acceptSshSnapshot(result,nextOwner);
    if(value.version===2&&typeof result.view_id!=='string')throw Error('Missing active SSH view identity.');
    const {view,nativeRemotes,missing}=await acceptSshReloadWorkspace(result,value,{viewId:result.view_id,owner:nextOwner});
    if(generation!==attempt||owner!==null)return;
    restoreSshReloadView(view,{nativeRemotes,retainCheckpoint:missing>0});
    acceptedOwner=nextOwner;
    owner=nextOwner;epoch=nextOwner.epoch;sshSession=nextOwner.session;state=next;
    const retained=sshTabsById.get(result.view_id);
    rememberSshView(result.view_id,result.destination??retained?.destination??'SSH shell',nextOwner,
      result.catalog_id??retained?.catalogId);
    showPaneGroup(activePaneKey());
    sshKeyboardOwner=grant&&result.keyboard_event_reporting===true?nextOwner:null;
    keyQueue={chain:Promise.resolve(),pending:0,locked:true};input.disabled=send.disabled=resize.disabled=true;
    close.disabled=detach.disabled=false;
    paintLiveFrame(next);describeCursor();renderLocalTabs();
    const confirmation=await confirmSnapshot(nextOwner,next,grant);
    if(owner!==nextOwner||!confirmation)return;
    if(!confirmation.polling&&grant){keyQueue.locked=false;input.disabled=send.disabled=resize.disabled=false;}
    if(grant&&!input.disabled){
      for(const remote of view.remotes??[]){
        const record=sshTabsById.get(remote.viewId);
        if(sameCloseOwner(record?.attachment,remote.owner))record.draft=remote.draft?{text:remote.draft}:null;
      }
      restoreCommandDraft({text:view.remoteDraft});
    }
    status.textContent=(input.disabled?'SSH view recovered. Input remains disabled.':'SSH output recovered in a fresh input view.')+
      (missing?` ${missing} retained ${missing===1?'pane was':'panes were'} unavailable.`:'');
    if(!confirmation.polling)await startTransport();
    if(owner===nextOwner){
      if(canFocusOnAttach(document.body,!typedBeforeLaunch))focusTerminal();
      if(view.version===2)recordLocalLayout();
    }
  }catch(error){
    if(generation!==attempt||owner!==null&&owner!==acceptedOwner)return;
    keyQueue.locked=true;input.disabled=send.disabled=resize.disabled=true;
    if(owner?.session===sshSession&&grant&&!keyQueue.pending)sshInputSuspended=true;
    status.textContent=`SSH input view reset failed: ${String(error?.message??error)}. Reconnect view-only; do not resend pending input.`;
    if(owner===null)await recoverSshReloadLayout(error);
  }
}

async function recoverSshReloadLayout(reason=null){
  if(!invoke)return;
  const attempt=generation,previous=owner;let relevant=!!reason;
  if(reason){retainedLayoutBlocked=true;keyQueue.locked=true;input.disabled=send.disabled=resize.disabled=true;}
  try{
    const result=await invoke('ssh_terminal',{action:{operation:'recover_reload_layout'}});
    if(generation!==attempt||owner!==previous)return;
    if(!result&&!reason)return;
    relevant=true;
    if(result?.view?.version===2){
      const value=validateReloadView(result.view);
      const {view,nativeRemotes}=await acceptSshReloadWorkspace(result,value);
      if(generation!==attempt||owner!==previous)return;
      retainedLayoutBlocked=true;
      restoreSshReloadView(view,{nativeRemotes,retainCheckpoint:true});
      keyQueue.locked=true;input.disabled=send.disabled=resize.disabled=true;
      status.textContent=['SSH writer recovery was not completed.',reason?String(reason?.message??reason).slice(0,256):'',
        'Select a retained pane to reconnect. Unsent remote input was not restored.'].filter(Boolean).join(' ');
      return;
    }
    const retained=await listLocalShellEpochs();
    if(generation!==attempt||owner!==previous)return;
    retainedLayoutBlocked=retained.length>0;
    if(result?.view){
      const view=retainedReloadView(result.view,retained);
      restoreSshReloadView(view);
    }
    setTabRoster(retained);
    keyQueue.locked=true;input.disabled=send.disabled=resize.disabled=true;
    status.textContent='SSH writer recovery was not completed. Retained local panes are available view-only; use Saved SSH shells for a reader. Unsent remote input was not restored.';
  }catch(error){
    if(generation!==attempt||owner!==previous)return;
    relevant=true;retainedLayoutBlocked=true;
    status.textContent='SSH writer recovery is locked. List retained local shells or reconnect Saved SSH view-only. No saved-layout shells were launched.';
  }finally{
    if(relevant&&generation===attempt&&owner===previous){
      if(owner===null){setOpenDisabled(false);attach.disabled=false;button.disabled=false;}
      renderLocalTabs();
    }
  }
}

const historyPanel=document.querySelector('#terminal-history');
const historyDock=document.querySelector('#terminal-history-dock');
const historyActions=document.querySelector('#history-actions');
const sessionTools=document.querySelector('#session-tools');
const workspaceTools=document.querySelector('#terminal-tools');
workspaceTools.addEventListener('aether-center-change',renderTerminalLocation);
new document.defaultView.MutationObserver(()=>{
  renderTerminalLocation();
  resumeTerminalTabs();
}).observe(terminalPanel,{attributes:true,attributeFilter:['hidden']});
const historyQuery=document.querySelector('#history-find-query');
const toolPanelFocus=installToolPanelFocus({
  panels:[sessionTools,workspaceTools],
  getOwner:()=>owner,
  canRestore:()=>!terminalPanel.hidden&&!changingTab&&!recovery&&!restoringLocalLayout&&!ime.isComposing(),
  restore:focusTerminal,
});
let historyOrigin,inPlaceHistory=false;
function dockHistory(inPlace,close=false) {
  const moved=inPlaceHistory!==inPlace;
  if(!moved&&!close)return;
  history.relocateViewport(()=>{
    if(close)historyPanel.open=false;
    if(!moved)return;
    inPlaceHistory=inPlace;
    historyPanel.classList.toggle('history-in-place',inPlace);
    // Keep the search and results above the archive tools in a short
    // split. Move the controls so keyboard order follows the visible order.
    const content=historyActions.parentElement;
    if(content){
      if(inPlace)content.append(historyActions);
      else content.prepend(historyActions);
    }
    (inPlace?activePane:historyDock).append(historyPanel);
  });
}
document.querySelector('#terminal-history > summary').addEventListener('click',()=>{
  if(!historyPanel.open)historyOrigin=owner;
});
function closeHistory(restoreFocus=true) {
  const origin=historyOrigin;
  historyOrigin=undefined;
  history.dismiss();
  const wasInPlace=inPlaceHistory;
  dockHistory(false,true);
  if(restoreFocus&&origin!==undefined&&owner===origin&&!changingTab&&!recovery){
    if(wasInPlace)(input.disabled?canvas:imeInput).focus({preventScroll:true});
    else focusTerminal();
  }
}
historyPanel.addEventListener('keydown',event=>{
  // A modifier release can restart a held key without repeat=true on GTK.
  // Keep shortcuts out of the query and Escape out of the returning terminal.
  if(!historyPanel.open)return;
  const key=event.code&&event.code!=='Unidentified'?event.code:event.key;
  const shortcut=event.defaultPrevented&&(event.ctrlKey||key==='F3');
  if(!event.repeat&&(shortcut||['Enter','NumpadEnter','Escape'].includes(key)))holdKey(event);
  if(event.key!=='Escape'||event.defaultPrevented||history.composing||
      event.isComposing||event.keyCode===229||ime.isComposing())return;
  event.preventDefault();
  if(!event.repeat)closeHistory();
});
function revealPanel(panel,focus=panel.querySelector('summary')){
  if(panel===workspaceTools)return workbench.showTool('all');
  if(panel===sessionTools)panel.dataset.docked='';
  if(panel===sessionTools||panel===workspaceTools)toolPanelFocus.remember(panel);
  panel.open=true;
  if(panel===sessionTools){workbench.layout();globalThis.scrollTo?.(0,0);}
  else if(panel===historyPanel&&terminalPanel.dataset.workbench)document.body.scrollTop=0;
  else panel.scrollIntoView({block:'start'});
  focus?.focus({preventScroll:true});
}
document.addEventListener('click',event=>{
  if(event.target?.closest?.('#command-block-toggle')&&historyPanel.open)closeHistory(false);
},true);
function showHistory(search=false){
  // A floating inspector can cover the entire query in a narrow pane.
  // Docked tools stay open when the workbench has room for both.
  workbench.hideOverlay();
  if(!historyPanel.open||historyOrigin===undefined)historyOrigin=owner;
  const canFind=!document.querySelector('#history-find-form').hidden;
  dockHistory(search&&canFind);
  if(inPlaceHistory){
    historyPanel.open=true;
    historyPanel.scrollTop=0;
    const replace=historyQuery.value&&document.activeElement!==historyQuery&&!history.composing;
    historyQuery.focus({preventScroll:true});
    if(replace)historyQuery.select();
  }else revealPanel(historyPanel);
  if((!search||!canFind)&&owner){
    if(!document.querySelector('#history-output').value)document.querySelector('#history-refresh').click();
    void history.focusGrid();
  }
}
function showTool(id){return workbench.showTool(id.slice(1));}
for(const [button,panel,show] of [
  ['#show-history',historyPanel,()=>showHistory()],
  ['#show-session-tools',sessionTools,()=>revealPanel(sessionTools)],
  ['#show-workspace-tools',workspaceTools,()=>revealPanel(workspaceTools)],
]){
  const control=document.querySelector(button);
  control.setAttribute('aria-expanded','false');
  panel.addEventListener('toggle',()=>{
    control.setAttribute('aria-expanded',String(panel.open));
    if(panel===historyPanel&&!panel.open){historyOrigin=undefined;history.dismiss();dockHistory(false);}
  });
  control.addEventListener('click',()=>{
    if(panel.open){
      if(panel===historyPanel){if(inPlaceHistory)showHistory();else closeHistory();}
      else if(panel===workspaceTools&&panel.dataset.center)workbench.closeCenter();
      else toolPanelFocus.close(panel);
    } else show();
  });
}
function showSsh(){revealPanel(sessionTools,sshHost);}
sshConnect.addEventListener('click',showSsh);
sidebarSsh.addEventListener('click',()=>{
  showSsh();
  if(!showSavedSsh.disabled)showSavedSsh.click();
});
document.querySelector('#history-back-live').addEventListener('click',()=>closeHistory());
for(const control of document.querySelectorAll('.return-to-terminal')){
  control.addEventListener('click',()=>{
    const panel=control.closest('details');
    if(panel===workspaceTools&&panel.dataset.center)workbench.closeCenter();
    else toolPanelFocus.close(panel);
  });
}

function canNavigateTabs(){
  return !!invoke&&!document.hidden&&document.hasFocus?.()!==false&&!terminalPanel.hidden&&!pendingTerminalClose&&!changingTab&&!recovery&&
    !settingSplit&&!switchingSshView&&!restoringLocalLayout&&!ime.isComposing()&&(!sshSession||!!owner&&activeSshView!==null);
}
// A background frame can leave the sidebar buttons disabled indefinitely
// when the shell goes quiet. WebKit can restore focus and visibility in
// either order. Refresh the live roster without focusing or switching panes.
function resumeTerminalTabs(){
  if(canNavigateTabs())renderTerminalTabs();
}
globalThis.addEventListener?.('focus',resumeTerminalTabs);
document.addEventListener('visibilitychange',resumeTerminalTabs);
function workspaceGroupName(group,order,selected){
  if(privateGroup(group)){
    order??=paneGroups.list().findIndex(entry=>entry.id===group.id);
    return order>=0?`Private tab ${order+1}`:'Private tab';
  }
  selected??=paneBinding(group.selected,group);
  return group.metadata.title||(selected?.viewId?selected.label:paneTitle(group.selected,group));
}
function terminalTabs(){return terminalRoster(false);}
function terminalPanes(){return terminalRoster(true);}
function canFindTerminal(tabs){
  return tabs.some(tab=>tab.available&&(!tab.current||tab.split));
}
function openTerminalPicker(){
  const tabs=terminalTabs();
  if(canFindTerminal(tabs))terminalTabPicker.open(tabs.length===1);
}
// The sidebar and tab shortcuts keep one row per group. Expand the trees
// only for the pane picker, using each pane's own public fields and owner.
function terminalRoster(allPanes){
  const ready=canNavigateTabs();
  const rows=[];
  for(const [order,group] of paneGroups.list().entries()){
    const selected=paneBinding(group.selected,group);
    if(!selected||group.panes[0]!==group.selected&&!paneBinding(group.panes[0],group))continue;
    const split=group.panes.length>1,hidden=privateGroup(group);
    const name=workspaceGroupName(group,order,selected);
    for(const [index,key] of (allPanes?group.panes:[group.selected]).entries()){
      const binding=key===group.selected?selected:paneBinding(key,group);
      if(!binding)continue;
      const record=binding.viewId?sshTabsById.get(binding.viewId):null;
      const directory=directoryForTab(key,group);
      let title=split?`${name} · ${group.panes.length} panes`:name;
      if(allPanes){
        const tab=hidden?name:group.metadata.title||`Tab ${order+1}`;
        const label=binding.viewId?binding.label:paneTitle(key,group);
        const position=split&&!hidden?`Pane ${index+1}/${group.panes.length}`:'';
        title=[tab,position,label===tab||label===directory?'':label].filter(Boolean).join(' · ');
      }
      rows.push({id:allPanes?`${group.id}/${index}`:group.id,groupId:group.id,title,directory,
        kind:binding.viewId?'ssh':remoteShellTabs.get(key)||'local',key,target:binding.owner,split,
        paneCount:group.panes.length,private:hidden,
        ...(!binding.viewId&&publicPaneMode(key,group)),
        pinned:!!group.metadata.pinned,marked:!!group.metadata.marked,
        current:displayedPaneGroup===group.id&&key===group.selected&&!!owner,
        available:ready&&(record?!record.disconnected:!!owner||!showLocal.disabled)});
    }
  }
  return distinguishTabs(rows);
}
function renderWorkspaceGroupTabs(entries=terminalTabs()){
  for(const [id,{keys}] of previousLayouts){
    if(keys.some(key=>paneGroups.groupOf(key)!==id))previousLayouts.delete(id);
  }
  groupTabs.hidden=!entries.length;
  let priorTab;
  if(workspaceGroupButtons.length!==entries.length||entries.some((entry,index)=>workspaceGroupButtons[index].dataset.groupId!==entry.id)){
    if(workspaceGroupButtons.includes(document.activeElement))priorTab=document.activeElement;
    workspaceGroupButtons=entries.map(entry=>{
      const button=document.createElement('button');button.type='button';button.dataset.groupId=entry.id;
      button.setAttribute('aria-haspopup','menu');
      button.addEventListener('auxclick',event=>{
        if(event.button!==1||!workspaceGroupButtons.includes(button))return;
        event.preventDefault();
        if(!button.disabled)void closeWorkspaceGroups({id:entry.id});
      });
      button.addEventListener('contextmenu',event=>{
        event.preventDefault();openTitlePrivacyMenu(entry.id,button,event.clientX,event.clientY);
      });
      button.addEventListener('keydown',event=>{
        if(event.key==='ContextMenu'||event.shiftKey&&event.key==='F10'){
          event.preventDefault();openTitlePrivacyMenu(entry.id,button);
        }
      });
      button.addEventListener('click',()=>{
        const current=terminalTabs().find(row=>row.id===entry.id&&row.available);
        if(current&&workspaceGroupButtons.includes(button))return selectTerminalTab(current);
      });
      return button;
    });
    groupTabList.replaceChildren(...workspaceGroupButtons);
  }
  let currentButton=null;
  entries.forEach((entry,index)=>{
    const button=workspaceGroupButtons[index];
    const title=`${entry.pinned?'📌 ':''}${entry.marked?'★ ':''}${entry.title}`;
    setTabLabel(button,title,entry.directory,entry);
    const data=button.dataset,key=String(entry.key);
    if(data.paneKey!==key)data.paneKey=key;
    setTabState(button,entry.current,!entry.available);
    if(data.paneDragSource!==key)data.paneDragSource=key;
    if(data.paneDragKind!=='tab')data.paneDragKind='tab';
    if(entry.current)currentButton=button;
  });
  sidebarTabs?.update(currentButton,entries,canNavigateTabs(),priorTab);
  if(titlePrivacyMenuTarget&&!workspaceGroupButtons.includes(titlePrivacyMenuTarget.button))closeTitlePrivacyMenu();
  renderWorkspaceGroupActions();
}
function canEditWorkspaceGroup(){return canNavigateTabs()&&!localTabInputPending()&&!!paneGroups.snapshot(displayedPaneGroup);}
function changeWorkspaceGroup(patch){
  if(!canEditWorkspaceGroup())return;
  paneGroups.setMetadata(displayedPaneGroup,patch);recordLocalLayout();renderLocalTabs();
}
function moveWorkspaceGroup(direction){
  if(!canEditWorkspaceGroup()||!paneGroups.move(displayedPaneGroup,direction))return;
  recordLocalLayout();renderLocalTabs();
}
function toggleWorkspaceTitlePrivacy(id){
  // This is a local metadata change. In particular a pending key release
  // must not silently eat a click on "Hide title details" after typing.
  if(!canNavigateTabs())return;
  const group=paneGroups.snapshot(id);
  if(!group)return;
  const privateTitle=!group.metadata.privateTitle;
  paneGroups.setMetadata(id,{privateTitle});
  if(privateTitle){
    if(groupRename.dataset.groupId===id){
      groupRename.hidden=true;if(groupRename.elements?.title)groupRename.elements.title.value='';
    }
    if(group.panes.includes(Number(tabRename.dataset.epoch))){
      tabRename.hidden=true;if(tabRename.elements?.title)tabRename.elements.title.value='';
    }
    if(group.panes.some(key=>{
      const view=workspacePaneKeys.view(key);
      return view&&sshTabsById.get(view)?.destination===sshHost.value.trim();
    }))sshHost.value='';
  }
  status.textContent=privateTitle?'Tab title details hidden.':'Tab title details visible.';
  recordLocalLayout();renderLocalTabs();
  document.dispatchEvent?.(new Event('aether-tab-privacy-changed'));
}
function closeTitlePrivacyMenu(returnFocus=false){
  const previous=titlePrivacyMenuTarget;
  titlePrivacyMenuTarget=null;titlePrivacyMenu.hidden=true;
  if(returnFocus&&previous&&workspaceGroupButtons.includes(previous.button))previous.button.focus();
}
const tabMenuItems=[...titlePrivacyMenu.querySelectorAll('[data-tab-action]')];
function openTitlePrivacyMenu(id,button,x,y){
  const group=paneGroups.snapshot(id);
  const tab=terminalTabs().find(entry=>entry.id===id);
  if(!canNavigateTabs()||!group||!tab||!workspaceGroupButtons.includes(button))return;
  const bounds=button.getBoundingClientRect();
  titlePrivacyMenuTarget={id,button,tab};titlePrivacyMenu.hidden=false;
  titlePrivacyMenuButton.textContent=group.metadata.privateTitle?'Show title details':'Hide title details';
  const groups=paneGroups.list(),index=groups.findIndex(row=>row.id===id);
  for(const item of tabMenuItems){
    const action=item.dataset.tabAction;
    item.hidden=false;
    item.disabled=localTabInputPending();
    if(action==='switch'){
      item.hidden=tab.current;item.disabled=!tab.available;
    }else if(action==='manage-session'||action==='mirror-session'){
      item.disabled ||= !!agentTabIssue() || action==='manage-session' &&
        (tab.private||tab.kind!=='local'||!tab.available);
    }else if(action==='pin'||action==='mark'){
      item.textContent=action==='pin'?tab.pinned?'Unpin tab':'Pin tab':tab.marked?'Unmark tab':'Mark tab';
    }else if(action==='left'||action==='right'){
      const peer=groups[index+(action==='left'?-1:1)];
      item.disabled ||= !peer || !!peer.metadata.pinned!==tab.pinned;
    }else{
      item.hidden=!tab.current;
      item.disabled ||= document.querySelector('#workspace-group-'+action).disabled;
    }
  }
  const menu=titlePrivacyMenu.getBoundingClientRect();
  const left=Math.max(0,Math.min(x??bounds.left,document.documentElement.clientWidth-menu.width));
  const top=Math.max(0,Math.min(y??bounds.bottom,document.documentElement.clientHeight-menu.height));
  titlePrivacyMenu.style.left=`${left}px`;titlePrivacyMenu.style.top=`${top}px`;
  titlePrivacyMenuButton.focus();
}
for(const item of tabMenuItems)item.addEventListener('click',()=>{
  const target=titlePrivacyMenuTarget;
  closeTitlePrivacyMenu(true);
  if(!target||item.disabled||item.hidden||!canNavigateTabs()||localTabInputPending())return;
  const {id,tab}=target;
  const current=terminalTabs().find(entry=>entry.id===id&&entry.target===tab.target);
  if(!current)return;
  const action=item.dataset.tabAction;
  if(action==='manage-session'||action==='mirror-session'){
    const manage=action==='manage-session';
    if(manage&&(current.private||current.kind!=='local'||!current.available))return;
    workbench.closeCenter(false);
    workbench.dismissDrawer();
    // Pass only the selected local epoch. Native code resolves its portal
    // even when a different tab owns the active terminal reader.
    return manage?openAgentTab({manage_session:current.target.epoch},'Shared Session'):
      openAgentTab('mirror_session','Session Mirror');
  }else if(action==='pin'||action==='mark'){
    const field=action==='pin'?'pinned':'marked';
    if(current[field]!==tab[field])return;
    paneGroups.setMetadata(id,{[field]:!current[field]});
  }else if(action==='left'||action==='right'){
    if(!paneGroups.move(id,action==='left'?-1:1))return;
  }else{
    if(action!=='switch'&&(!current.current||!tab.current))return;
    workbench.closeCenter(false);
    if(action==='switch')return selectTerminalTab(current);
    workbench.dismissDrawer();
    return document.querySelector('#workspace-group-'+action).click();
  }
  recordLocalLayout();
  renderLocalTabs();
  workspaceGroupButtons.find(button=>button.dataset.groupId===id)?.focus({preventScroll:true});
});
titlePrivacyMenuButton.addEventListener('click',()=>{
  const target=titlePrivacyMenuTarget;
  closeTitlePrivacyMenu(true);
  if(target)toggleWorkspaceTitlePrivacy(target.id);
});
document.addEventListener('pointerdown',event=>{
  if(titlePrivacyMenuTarget&&!titlePrivacyMenu.contains(event.target))closeTitlePrivacyMenu();
});
titlePrivacyMenu.addEventListener('focusout',event=>{
  if(titlePrivacyMenuTarget&&!titlePrivacyMenu.contains(event.relatedTarget))closeTitlePrivacyMenu();
});
titlePrivacyMenu.addEventListener('keydown',event=>{
  if(event.isComposing||event.keyCode===229)return;
  if(event.key==='Escape'){event.preventDefault();closeTitlePrivacyMenu(true);return;}
  if(event.key==='Tab'&&!event.ctrlKey&&!event.metaKey&&!event.altKey){
    // Let the browser continue its tab order from the original tab button.
    closeTitlePrivacyMenu(true);
    return;
  }
  if(!['ArrowDown','ArrowUp','Home','End'].includes(event.key))return;
  const items=[...titlePrivacyMenu.querySelectorAll('button:enabled:not([hidden])')];
  if(!items.length)return;
  event.preventDefault();
  const i=items.indexOf(event.target);
  items[event.key==='Home'?0:event.key==='End'?items.length-1:
    (i+items.length+(event.key==='ArrowDown'?1:-1))%items.length].focus();
});
globalThis.addEventListener?.('blur',()=>closeTitlePrivacyMenu());
function renderWorkspaceGroupActions(){
  if(closeFeedback&&(closeFeedback.owner!==owner||closeFeedback.queue!==keyQueue||
      keyQueue.locked||lineInputPending()))clearCloseFeedback();
  if(keyQueue.pending)keyQueue.refreshTabs=true;
  const groups=paneGroups.list(),index=groups.findIndex(group=>group.id===displayedPaneGroup),group=groups[index];
  const editable=canEditWorkspaceGroup();
  groupActions.hidden=!group;
  if(groupRename.dataset.groupId!==group?.id||privateGroup(group)){
    groupRename.hidden=true;
    if(groupRename.elements?.title)groupRename.elements.title.value='';
  }
  for(const id of ['#workspace-group-rename-open','#workspace-group-pin','#workspace-group-mark']){
    document.querySelector(id).disabled=!editable;
  }
  document.querySelector('#workspace-group-rename-open').disabled=!editable||privateGroup(group);
  document.querySelector('#workspace-group-duplicate').disabled=!editable||!canLaunchLocalTab();
  const privacy=document.querySelector('#workspace-group-private-title');
  privacy.disabled=!group||!canNavigateTabs();
  const privateLabel=privateGroup(group)?'Show title details':'Hide title details';
  // A key acknowledgement can refresh these controls between pointerdown
  // and pointerup. Preserve the hit-tested text node while its label is stable.
  if(privacy.textContent!==privateLabel)privacy.textContent=privateLabel;
  privacy.setAttribute('aria-pressed',String(privateGroup(group)));
  for(const [direction,id] of [[-1,'#workspace-group-left'],[1,'#workspace-group-right']]){
    const neighbor=groups[index+direction];
    document.querySelector(id).disabled=!editable||!neighbor||!!group.metadata.pinned!==!!neighbor.metadata.pinned;
  }
  const pin=document.querySelector('#workspace-group-pin'),mark=document.querySelector('#workspace-group-mark');
  const pinned=group?.metadata.pinned===true,marked=group?.metadata.marked===true;
  pin.setAttribute('aria-pressed',String(pinned));pin.textContent=pinned?'Unpin tab':'Pin tab';
  quickPin.disabled=pin.disabled;
  quickPin.setAttribute('aria-pressed',String(pinned));
  quickPin.setAttribute('aria-label',pinned?'Unpin active tab':'Pin active tab');
  mark.setAttribute('aria-pressed',String(marked));mark.textContent=marked?'Unmark tab':'Mark tab';
  document.querySelector('#workspace-group-close').disabled=!canCloseWorkspaceGroup('active');
  quickCloseTab.hidden=!group;
  quickCloseTab.disabled=!canCloseWorkspaceGroup('active');
  document.querySelector('#workspace-group-close-marked').disabled=!canCloseWorkspaceGroup('marked');
}
// The same toolbar buttons survive tab switches. A pointerup can activate a
// re-enabled button even when the press began during a switch.
for(const [control,action] of [[quickPin,'#workspace-group-pin'],[quickCloseTab,'#workspace-group-close']]){
  let press=null;
  control.addEventListener('pointerdown',()=>{
    press=control.disabled?null:{
      owner,epoch,viewId:activeSshView,group:displayedPaneGroup,pinned:quickPin.getAttribute('aria-pressed'),
      workspace:control===quickCloseTab?workspaceCloseSelection('active'):null,
    };
  });
  control.addEventListener('pointercancel',()=>{press=null;});
  control.addEventListener('click',event=>{
    if(event?.detail){
      const target=press;press=null;
      if(!target||target.group!==displayedPaneGroup||target.pinned!==quickPin.getAttribute('aria-pressed')||
          control===quickCloseTab&&!target.workspace||!closeReviewCurrent(target))return;
    }
    if(!control.disabled)document.querySelector(action).click();
  });
}
let startupSettings;
let tabPreference=readPreference('aether.new-tab-view');
function changeDefault(value,tabMode=tabPreference) {
  if (!startupSettings) return;
  startupSettings.preference=value;
  tabPreference=tabMode;
  defaultLocalTab=newTabConfiguration(tabMode,value,startupSettings);
  return defaultLocalTab.presentation;
}
// Explicit mode requests must not silently open a different view. Only the
// default action follows the saved fallback policy when jsh is unavailable.
function tabLaunchIssue(type){
  if(type!=='default'&&type!=='shell'){
    if(!startupSettings)return 'Waiting for startup settings.';
    if(startupSettings.safeMode)return 'Integrated tabs are unavailable in safe mode.';
    if(startupSettings.jshAvailable===false)return 'This tab requires jsh.';
  }
  if(owner?newTab.disabled:open.disabled)return 'Finish switching sessions or close an unused tab first.';
  return null;
}
let paletteSourceEpoch, paletteDirectoryOwner;
function agentTabIssue(){
  if(!invoke||!startupSettings)return 'Waiting for native terminal settings.';
  if(startupSettings.safeMode)return 'CLI tabs are unavailable in safe mode.';
  if(terminalPanel.hidden||panes.inert||document.querySelector('#codex-ide-panel')?.hidden===false)
    return 'Switch to Terminal first.';
  if(commandPalette.isOpen()&&paletteSourceEpoch!==localView()?.epoch)
    return 'The source terminal changed. Reopen the command palette.';
  if(!localView()||sshSession!==null||remoteShellTabs.has(epoch)||privatePane(epoch)||keyQueue.locked||input.disabled)
    return 'Select a writable, non-private local shell first.';
  if(!canLaunchLocalTab())return 'Finish switching sessions or close an unused tab first.';
  return null;
}
function openAgentTab(agentCli,title){
  const source=localView();
  return openTabFromAction(()=>{
    const issue=agentTabIssue();
    if(issue||!source||source!==localView()){
      status.textContent=issue||'The source terminal changed. Select the command again.';
      return;
    }
    workbench.hideOverlay();
    // Like an explicit -e launch. Only presentation and title are persisted.
    return launchLocalTab({...plainLocalTab,agentCli,title});
  });
}
function launchTabMode(type){
  if(tabLaunchIssue(type))return;
  const configuration=type==='default'?defaultLocalTab:shellConfiguration(type);
  return owner?launchLocalTab(configuration):openShell({configuration});
}
const workbench=installWorkbench(document,{
  invoke,read:readPreference,write:writePreference,requestFit,focusTerminal,showHistory,toolPanelFocus,holdKey,
  findPanes:query=>terminalTabPicker.open(true,query),
  openFiles:()=>{if(!privatePane(activePaneKey()))return terminalFiles?.openLocalDirectory();},
  composing:()=>ime.isComposing(),
  zoom:step=>step>0?appearance.zoomIn():appearance.zoomOut(),
  changeDefault,tabLaunchIssue,launch:launchTabMode,
});
globalThis.addEventListener?.('resize',()=>{
  if(historyPanel.open&&historyPanel.contains(document.activeElement))workbench.hideOverlay();
});
document.addEventListener('aether-shell-editor',event=>{
  const {session,opened,error,preview}=event.detail;
  if(typeof preview==='string'){
    previewNotice.show(event.detail);
    return;
  }
  const source=session===owner?.session&&sshSession===null&&!changingTab;
  if(error){
    if(source)status.textContent=error;
    return;
  }
  const center=document.querySelector('#terminal-tools').dataset.center;
  const rail=document.querySelector('#rail-vim');
  rail.classList.toggle('editor-running',opened);
  rail.title=opened?'Vim9 Workbench · Editor running':'Vim9 Workbench';
  if(document.querySelector('dialog[open]'))return;
  if(opened){
    if(source&&!center&&!ime.isComposing()&&
        [imeInput,canvas,input].includes(document.activeElement)){
      workbench.showTool('vim9-workbench');
    }else if(!center)status.textContent='Vim9 is waiting in the workbench.';
  }else if(center==='vim9-workbench'){
    workbench.closeCenter(false);
    focusTerminal();
  }
});
for(const id of ['#git-changes','#git-jump','#command-palette','#workspace-block-search','#conversation-actions','#terminal-tab-picker','#shortcut-settings','#appearance','#command-history','#terminal-clipboard-settings','#notification-settings']){
  const dialog=document.querySelector(id);
  dialog?.addEventListener('click',event=>{
    if(event.target!==dialog||!dialog.open||typeof dialog.getBoundingClientRect!=='function')return;
    const box=dialog.getBoundingClientRect();
    if(event.clientX<box.left||event.clientX>box.right||event.clientY<box.top||event.clientY>box.bottom)dialog.close();
  });
}
document.addEventListener('pointerdown',event=>{
  if(paneMenu.open&&!paneMenu.contains(event.target))paneMenu.open=false;
});
paneMenu.addEventListener('keydown',event=>{
  if(event.key!=='Escape'||!paneMenu.open||event.defaultPrevented||event.isComposing||event.keyCode===229)return;
  event.preventDefault();
  if(event.repeat)return;
  holdKey(event);
  paneMenu.open=false;
  paneMenu.querySelector('summary').focus();
});
document.querySelector('#workspace-group-rename-open').addEventListener('click',()=>{
  if(!canEditWorkspaceGroup())return;
  const group=paneGroups.snapshot(displayedPaneGroup);
  if(privateGroup(group))return;
  groupRename.elements.title.value=group.metadata.title??'';
  paneMenu.open=true;
  groupRename.dataset.groupId=group.id;groupRename.hidden=false;groupRename.elements.title.focus();
});
groupRename.addEventListener('submit',event=>{
  event.preventDefault();
  if(!canEditWorkspaceGroup()||groupRename.dataset.groupId!==displayedPaneGroup||privateGroup(paneGroups.snapshot(displayedPaneGroup)))return;
  const title=groupRename.elements.title.value.trim();
  if(!validPaneGroupMetadata(title?{title}:{}))return;
  changeWorkspaceGroup({title:title||undefined});finishPaneRename(groupRename);
});
document.querySelector('#workspace-group-rename-cancel').addEventListener('click',()=>finishPaneRename(groupRename));
document.querySelector('#workspace-group-duplicate').addEventListener('click',()=>{
  if(!canEditWorkspaceGroup()||!canLaunchLocalTab())return;
  const {title,privateTitle}=paneGroups.snapshot(displayedPaneGroup).metadata;
  const configuration=sshSession===null?{shell:localShellKinds.get(owner.session)??'plain',presentation:terminalChat.modeFor(owner.session)}:plainLocalTab;
  return launchLocalTab(configuration,{
    ...(title!==undefined?{title}:{}),...(privateTitle!==undefined?{privateTitle}:{}),
  });
});
for(const [property,id] of [['pinned','#workspace-group-pin'],['marked','#workspace-group-mark']]){
  document.querySelector(id).addEventListener('click',()=>{
    const snapshot=paneGroups.snapshot(displayedPaneGroup);
    if(snapshot)changeWorkspaceGroup({[property]:!snapshot.metadata[property]});
  });
}
document.querySelector('#workspace-group-left').addEventListener('click',()=>moveWorkspaceGroup(-1));
document.querySelector('#workspace-group-right').addEventListener('click',()=>moveWorkspaceGroup(1));
document.querySelector('#workspace-group-close').addEventListener('click',()=>closeWorkspaceGroups('active'));
document.querySelector('#workspace-group-close-marked').addEventListener('click',()=>closeWorkspaceGroups('marked'));
document.querySelector('#workspace-group-private-title').addEventListener('click',()=>toggleWorkspaceTitlePrivacy(displayedPaneGroup));
function selectTerminalTab(tab,roster=terminalTabs){
  const lookup=()=>roster().find(current=>current.id===tab.id&&current.target===tab.target&&current.available);
  if(!lookup())return;
  // Dismiss the drawer for this selection, never one opened while waiting for input.
  workbench.dismissDrawer();
  const start=()=>{
    const current=lookup();
    if(!current)return;
    if(current.current){focusTerminal();return;}
    return selectWorkspacePane(current.key);
  };
  // Drain current keyboard receipts before changing the pane attachment.
  if(deferPaneIntent(()=>!!lookup(),start,()=>{status.textContent='Input is still finishing. Try switching tabs again.';}))return;
  return start();
}
function cycleTabs(step){
  const ordered=terminalTabs().filter(tab=>tab.available);
  if(!ordered.length)return;
  const current=ordered.findIndex(tab=>tab.current);
  const next=current<0?(step>0?0:ordered.length-1):(ordered.length+current+step)%ordered.length;
  return selectTerminalTab(ordered[next]);
}
function openTabFromAction(start){
  if(!owner)return start();
  // Keep the modifier events in the original PTY queue. A real editing
  // keystroke or a focus change cancels this shortcut before it runs.
  if(keyQueue.pending===keyQueue.advisoryKeys&&deferPaneIntent(
    canLaunchLocalTab,start,
    ()=>{status.textContent='Input is still finishing. Try opening a tab again.';}))return;
  return start();
}
// The palette supplies a fresh pass for each availability refresh. Actual
// shortcuts and activations omit it and always resolve the current roster.
const navigationTabs=(pass={})=>pass.navigationTabs??=terminalTabs();
const canCycleTabs=pass=>navigationTabs(pass).some(tab=>tab.available&&!tab.current);
const recentTab=pass=>sidebarTabs?.recent(navigationTabs(pass));
const canOpenPicker=pass=>canFindTerminal(navigationTabs(pass));
// Keyboard navigation needs only the active split. Resolve fresh bindings
// again after input drains, without materializing titles for the workspace.
function splitPanes(){
  if(!owner||!canNavigateTabs()||lineInputPending())return [];
  const group=paneGroups.snapshot(displayedPaneGroup);
  if(!group||group.panes.length<2||group.selected!==activePaneKey())return [];
  const rows=[];
  for(const key of group.panes){
    const binding=paneBinding(key,group);
    if(!binding||binding.viewId&&sshTabsById.get(binding.viewId)?.disconnected)continue;
    rows.push({id:key,key,target:binding.owner,current:key===group.selected,available:true});
  }
  return rows;
}
function visiblePaneTargets(){
  const peer=observerTarget();
  return [
    {element:activePane,epoch:activePaneKey()},
    ...(peer?[{element:peerPane,epoch:peer.epoch}]:[]),
    ...passivePanes.map(({section},index)=>({element:section,epoch:passiveTargets[index]?.epoch})),
  ].filter(target=>!target.element.hidden&&Number.isInteger(target.epoch));
}
function canUseVisibleSplit(){
  return !paneLayouts.hidden&&!splitToggle.disabled&&!dividerDrag&&canNavigateTabs()&&!lineInputPending();
}
function capturePaneMap(){
  if(!canUseVisibleSplit())return null;
  const tree=currentPaneTree(),rects=paneRectangles(tree),active=activePaneKey();
  const group=paneGroups.snapshot(displayedPaneGroup);
  if(!group||group.selected!==active||!rects?.has(active)||rects.size<2)return null;
  const surfaces=new Map(visiblePaneTargets().map(({epoch,element})=>[epoch,element]));
  const rows=[];
  for(const key of rects.keys()){
    const element=surfaces.get(key),binding=paneBinding(key,group);
    if(!element||!binding||!group.panes.includes(key))return null;
    const available=!binding.viewId||!sshTabsById.get(binding.viewId)?.disconnected;
    rows.push({key,id:key,element,available,current:key===active,target:binding.owner,
      label:binding.viewId?binding.label:paneTitle(key,group),shell:binding.label});
  }
  // Several shells often share a directory. Use the same public or
  // anonymized label as their headings to disambiguate repeated titles.
  const labels=rows.map(row=>row.label);
  for(const row of rows){
    if(row.shell!==row.label&&labels.indexOf(row.label)!==labels.lastIndexOf(row.label))
      row.label=row.shell+' · '+row.label;
  }
  if(rows.filter(row=>row.available).length<2||!rows.some(row=>row.current&&row.available&&row.target===owner))return null;
  return {tree,active,rows,group:group.id,layout:splitLayout};
}
function openPaneMap(){
  if(!canUseVisibleSplit())return;
  paneMenu.open=false;
  if(!paneMap.open()){
    status.textContent='Pane map requires two available panes in this tab.';
    focusTerminal();
  }
}
async function movePaneToTab(){
  if(!canUseVisibleSplit())return;
  const key=activePaneKey(),source=paneGroups.snapshot(displayedPaneGroup);
  if(!source||source.selected!==key||source.panes.length<2)return;
  paneMenu.open=false;
  focusTerminal();
  if(deferPaneIntent(canUseVisibleSplit,movePaneToTab,
    ()=>{status.textContent='Input is still finishing. Try moving the pane again.';}))return;

  // Keep the writer and its draft in place. Retire passive observers before
  // changing group membership, so a failed update can restore the exact split.
  const before={nestedTree,splitEnabled,splitEpochs,tripleEpochs};
  const attachment=owner,layout=splitLayout=allocateLayoutToken();
  const current=()=>owner===attachment&&layout===splitLayout&&displayedPaneGroup===source.id;
  settingSplit=true;
  nestedTree=null;splitEnabled=false;splitEpochs=[];tripleEpochs=[];
  renderSplit();
  try{
    if(localStream)await syncObserver(localStream);
    if(!current())return;
    const metadata={};
    if(source.metadata.pinned)metadata.pinned=true;
    if(privateGroup(source))metadata.privateTitle=true;
    displayedPaneGroup=paneGroups.promote(key,{metadata}).id;
    previousLayouts.delete(source.id);
  }catch{
    if(!current())return;
    ({nestedTree,splitEnabled,splitEpochs,tripleEpochs}=before);
    splitLayout=allocateLayoutToken();
    renderSplit();
    let restored=true;
    try{if(localStream)await syncObserver(localStream);}catch{restored=false;}
    if(owner===attachment)status.textContent=restored?'Pane move unavailable. The original split was kept.':
      'The original split was kept, but its preview could not resume. Use Recover output snapshot to retry.';
  }finally{
    settingSplit=false;
    commitPaneLayout();requestFit();
  }
}
function splitTarget(step,pass={}){
  const rows=pass.splitPanes??=splitPanes();
  const index=rows.findIndex(row=>row.current&&row.target===owner);
  if(index<0||rows.length<2)return null;
  return step?rows[(index+step+rows.length)%rows.length]:sidebarTabs?.recentPane(rows);
}
const splitNavigationActions=[
  ['next',1,'Next pane in tab','Ctrl+Alt+PageDown'],
  ['prev',-1,'Previous pane in tab','Ctrl+Alt+PageUp'],
  ['recent',0,'Switch to last used pane in tab','Ctrl+Shift+Alt+P'],
].map(([id,step,label,shortcut])=>({
  id:'pane:'+id,label,shortcuts:[[shortcut.toLowerCase(),shortcut]],
  enabled:pass=>!!splitTarget(step,pass),
  unavailableReason:()=>lineInputPending()?'Wait for the current terminal input to finish.':
    step?'Requires another available pane in this tab.':'Visit another pane in this tab first.',
  run:()=>{const pane=splitTarget(step);if(pane)return selectTerminalTab(pane,splitPanes);},
}));
const tabAt=(index,pass)=>navigationTabs(pass).at(index===8?-1:index);
const canUseHistory=()=>!!owner&&!changingTab&&!recovery&&!document.querySelector('#history-find-form').hidden;
function clickAction(label,id){
  const target=document.querySelector(id);
  return {label,enabled:()=>!target.hidden&&!target.disabled,run:()=>target.click()};
}
function quickSelectOwner(){
  return invoke&&owner&&!changingTab&&!recovery&&!terminalPanel.hidden&&!inlineHistory.active()&&visibleLiveFrame()?owner:null;
}
quickSelect=installQuickSelect(document,{
  getOwner:quickSelectOwner,
  allowArgsShortcut:()=>!commandPalette.shortcuts({details:true}).some(row=>row.chords.includes('alt+a')),
  capture:()=>{
    const frame=visibleLiveFrame(),box=fitViewport.getBoundingClientRect();
    const {grid,limited,exhausted}=quickSelectGrid(frame,canvas.getBoundingClientRect(),{
      left:box.left+fitViewport.clientLeft,top:box.top+fitViewport.clientTop,
      width:fitViewport.clientWidth,height:fitViewport.clientHeight,
    });
    const history=!exhausted&&frame.screen!=='alternate'&&localView()&&localShellKinds.get(owner.session)==='jsh';
    return {grid,limited,owner:history?owner:null};
  },
  scan:request=>invoke('quick_select',request),
  copy:text=>invoke('copy_terminal_text',{text}),
  report:message=>{status.textContent=message;},restore:focusTerminal,
});
function replacementSource(){
  if(!invoke||!owner||terminalPanel.hidden||changingTab||recovery||!pasteReviewPanel.hidden)return null;
  if(historyPanel.open&&historyPanel.contains(document.activeElement))return history.hasSelection()?history:null;
  if(historyCanvas.hidden&&blocks.regions.hasSelection())return blocks.regions;
  if(!copySelection.disabled)return visibleGridSelection();
  return historyPanel.open&&history.hasSelection()?history:null;
}
selectionReplace=installSelectionReplace(document,{
  holdKey,
  getOwner:()=>!changingTab&&!recovery&&!terminalPanel.hidden?owner:null,
  read:()=>{
    const source=replacementSource();
    return source===liveSelection?source?.snapshot()?.text:source?.selectionText();
  },
  stamp:target=>localView()===target&&!startupSettings?.safeMode&&!remoteShellTabs.has(target.epoch)&&
    localShellKinds.get(target.session)==='jsh'&&!commandBatchInputProblem(target)?
    invoke('selection_prompt',{owner:target}):null,
  preview:request=>invoke('replace_selection',{request}),
  copy:text=>invoke('copy_terminal_text',{text}),
  insert:(target,prompt,text,current)=>withReviewedInput(target,()=>{
    if(!current())throw Error('The review closed before insertion.');
    return invoke('insert_selection',{owner:target,prompt,text});
  }),
  report:message=>{status.textContent=message;},restore:focusTerminal,
});
document.querySelector('#history-replace').addEventListener('click',selectionReplace.open);
document.querySelector('#block-replace-regions').addEventListener('click',selectionReplace.open);
async function copyTerminalSelection(){
  if(historyCanvas.hidden&&blocks.regions.hasSelection())return blocks.regions.copySelection();
  return copyTerminalText(visibleGridSelection()?.snapshot()?.text);
}
async function copyTerminalText(text){
  const attachment=owner;
  if(!attachment||!text)return;
  try{
    await invoke('copy_terminal_text',{text});
    if(owner===attachment)status.textContent='Terminal selection copied.';
  }catch(error){
    if(owner===attachment)status.textContent=String(error?.message??error);
  }
}
// Resolve the visible neighbor, never the next tab in the parked roster.
function directionalPane(direction){
  if(splitToggle.disabled||maximizedPane)return null;
  const three=tripleIsVisible();
  if(!nestedIsVisible()&&!three&&!observerTarget())return null;
  const tree=currentPaneTree();
  if(tree&&three){
    tree.share=tripleShares.columns*10;
    tree.second.share=tripleShares.rows*10;
  }
  return directionalPaneNeighbor(tree,activePaneKey(),direction);
}
const directionKey={left:'h',right:'l',up:'k',down:'j'};
const directionalPaneActions=['left','right','up','down'].map(direction=>({
  id:`pane:focus_${direction}`,shortcuts:[[`ctrl+alt+${direction}`, `Ctrl+Alt+${direction[0].toUpperCase()+direction.slice(1)}`],
    [`ctrl+alt+${directionKey[direction]}`,`Ctrl+Alt+${directionKey[direction].toUpperCase()}`]],
  label:`Focus pane ${direction}`,
  enabled:()=>directionalPane(direction)!==null&&!localTabInputPending(),
  unavailableReason:()=>directionalPane(direction)!==null&&localTabInputPending()
    ? 'Wait for the current terminal input to finish.' : 'No visible local pane in this direction.',
  run:()=>{
    const target=directionalPane(direction);
    if(target!==null)return selectWorkspacePane(target);
  },
}));
function refreshPaneLayouts(){
  if(!paneMenu.open||paneLayouts.hidden)return;
  const tree=currentPaneTree(),saved=previousLayouts.get(displayedPaneGroup);
  for(const {preset,button} of panePresets){
    const next=arrangePaneTree(tree,activePaneKey(),preset,saved?.tree);
    button.disabled=splitToggle.disabled||!next||tree===next;
    if(preset!=='previous')button.setAttribute('aria-pressed',String(tree===next));
  }
}
paneMenu.addEventListener('toggle',()=>{paneMenuRevision++;refreshPaneLayouts();});
function paneAdjustment(change){
  if(splitToggle.disabled||maximizedPane||dividerDrag||pendingTerminalClose||ime.isComposing()||
     (!keyQueue.locked&&input.disabled))return null;
  const surface=nestedIsVisible()?'nested':tripleIsVisible()?'triple':observerTarget()?'split':null;
  if(!surface)return null;
  const tree=currentPaneTree();
  if(typeof change==='function'){
    const next=change(tree);
    return next&&next!==tree?{surface,tree,next,nextSurface:surface}:null;
  }
  const group=displayedPaneGroup;
  if(!group||!canNavigateTabs())return null;
  const saved=previousLayouts.get(group);
  const next=arrangePaneTree(tree,activePaneKey(),change,saved?.tree);
  if(!next||tree===next)return null;
  // A fixed three-pane preview can only draw the left-spanning L.
  // Other shapes need nested dividers until Previous restores that view.
  const nextSurface=change==='previous'?saved.surface:surface==='triple'?'nested':surface;
  return {surface,tree,next,nextSurface,group,previousPair:saved?.pair};
}
async function adjustPanes(change){
  const adjustment=paneAdjustment(change);
  if(!adjustment)return;
  if(deferPaneIntent(()=>!!paneAdjustment(change),()=>adjustPanes(change),
    ()=>{status.textContent='Input is still finishing. Try adjusting the panes again.';}))return;
  const {surface,tree,next,nextSurface,group}=adjustment,attachment=owner;
  const layout=splitLayout=allocateLayoutToken();
  const oldShares=group&&{...splitShares};
  // Three panes can temporarily cover a pair. Leaving the preview must
  // still uncover that pair after Previous or a failed observer change.
  const pair=surface==='triple'&&splitEnabled
    ?{epochs:[...splitEpochs],axis:splitAxis,shares:{...splitShares}}:null;
  const apply=(topology,mode,backing)=>{
    nestedTree=mode==='nested'?topology:null;
    if(mode==='nested'){
      tripleEpochs=[];splitEnabled=false;splitEpochs=[];
      return;
    }
    const order=[...paneRectangles(topology).keys()];
    if(mode==='triple'){
      tripleEpochs=order;tripleShares.columns=topology.share/10;tripleShares.rows=topology.second.share/10;
      splitEnabled=!!backing&&backing.epochs.every(key=>order.includes(key));
      splitEpochs=splitEnabled?backing.epochs:[];
      if(splitEnabled){
        splitAxis=backing.axis;
        Object.assign(splitShares,backing.shares);
      }
    }else{
      splitEnabled=true;tripleEpochs=[];
      splitAxis=topology.arrangement==='rows'?'vertical':'horizontal';
      splitEpochs=order;splitShares[splitAxis]=topology.share/10;
    }
  };
  settingSplit=true;
  apply(next,nextSurface,change==='previous'?adjustment.previousPair:pair);renderSplit();
  try{
    if(localStream)await syncObserver(localStream);
    if(owner!==attachment||splitLayout!==layout)return;
    if(group){
      if(displayedPaneGroup===group)previousLayouts.set(group,{tree,surface,pair,keys:[...paneRectangles(tree).keys()]});
    }else if(nextSurface==='triple'){
      writePreference(tripleShareKeys.columns,String(tripleShares.columns));
      writePreference(tripleShareKeys.rows,String(tripleShares.rows));
    }else if(nextSurface==='split'){
      writePreference(splitShareKey(splitAxis),String(splitShares[splitAxis]));
    }
  }catch(error){
    if(owner!==attachment||splitLayout!==layout)return;
    if(oldShares)Object.assign(splitShares,oldShares);
    apply(tree,surface,pair);splitLayout=allocateLayoutToken();
    status.textContent=`Pane layout unavailable: ${String(error?.message??error)}`;
    renderSplit();
    if(localStream)await syncObserver(localStream).catch(()=>{});
  }finally{
    settingSplit=false;
    commitPaneLayout();requestFit();
  }
}
const paneLayoutActions=panePresets.map(({preset,label,button})=>{
  button.addEventListener('click',()=>{
    if(!paneAdjustment(preset))return;
    paneMenu.open=false;
    focusTerminal();
    return adjustPanes(preset);
  });
  return {id:'pane:layout_'+preset,label,shortcutTargets:[button],
    enabled:()=>!!paneAdjustment(preset),run:()=>adjustPanes(preset),
    unavailableReason:()=>preset==='previous'?'Apply a layout in this tab first.':'Requires a visible split with a different layout.'};
});
const paneAdjustmentActions=[
  ['pane:swap','Swap active pane with next',[['ctrl+shift+x','Ctrl+Shift+X']],tree=>swapPaneWithNext(tree,activePaneKey())],
  ['pane:equalize','Equalize pane sizes',[],equalizePaneTree],
  ...['left','right','up','down'].map(direction=>[
    `pane:resize_${direction}`,`Resize pane ${direction}`,
    [[`ctrl+shift+alt+${direction}`,`Ctrl+Shift+Alt+${direction[0].toUpperCase()+direction.slice(1)}`],
      [`ctrl+shift+alt+${directionKey[direction]}`,`Ctrl+Shift+Alt+${directionKey[direction].toUpperCase()}`]],
    tree=>resizePaneTree(tree,activePaneKey(),direction),
  ]),
].map(([id,label,shortcuts,change])=>({id,label,shortcuts,enabled:()=>paneAdjustment(change)!==null,run:()=>adjustPanes(change)}));
const evaSelection=()=>{
  const attachment=localView(), frame=visibleLiveFrame(), range=liveSelection?.evidenceRange();
  return attachment&&range&&frame?.session===attachment.session&&frame.epoch===attachment.epoch&&
    frame.screen==='primary' ? {owner:attachment,...range} : null;
};
async function activateEvaConversationPane({session,epoch}) {
  if (!document.hasFocus() || !localTabEpochs.has(epoch) || localTabOwners.get(epoch)?.session !== session) return false;
  await startLocalTab(epoch);
  return !changingTab && owner?.epoch === epoch && owner.session === session;
}
function companionOwner(){
  const active=localView();
  return active&&!startupSettings?.safeMode&&!terminalPanel.hidden&&!pendingTerminalClose&&writableOrSending()&&
    !remoteShellTabs.has(active.epoch)&&!privatePane(active.epoch)&&mouseView?.owner!==active&&
    visibleLiveFrame()?.screen==='primary'&&terminalChat.currentSurface()!=='fullscreen'?active:null;
}
const companionInputBusy=()=>ime.isComposing()||!!visibleGridSelection()?.snapshot()||!pasteReviewPanel.hidden||
  !document.querySelector('#block-region-controls').hidden;
const eva=installEvaWorkCard(document,{
  invoke,Channel,getSelection:evaSelection,openTaskDraft:openEvaTaskComposer,openTaskAttention:openEvaTaskAttention,
  activateConversationPane:activateEvaConversationPane,
  terminalPaper:()=>workbench.setWallpaperPalette?.terminalPaper?.(),
  terminalFrame:()=>!input.disabled&&companionOwner()&&!changingTab&&!inlineHistory.active()&&!companionInputBusy()&&
    document.querySelector('#terminal-paste-menu').hidden?visibleLiveFrame():null,
  onReviewAvailability:()=>blocks.refreshFailureControls(),
  readSendMode:()=>readPreference('aether.eva-send-mode'),
  writeSendMode:mode=>writePreference('aether.eva-send-mode',mode),
  fallbackFocus:()=>(input.disabled?canvas:imeInput).focus(),
  onAvailability:()=>commandPalette.refreshAvailability(),
});
evaLayoutChanged=eva.layoutChanged;
failedOutputReviewer=eva;
blocks.refreshFailureControls();
setWorkspaceEvaReviewer((identity, revision)=>eva.reviewWorkspaceContext(identity, revision));
if (typeof Channel === 'function') {
  try {
    const workspaceAttention = new Channel();
    workspaceAttention.onmessage = () => {
      document.dispatchEvent(new Event('aether-workspace-attention-changed'));
    };
    void invoke('workspace_attention_watch', {stream: workspaceAttention}).catch(() => {});
  } catch {
    // The work card can still refresh through its existing actions.
  }
}
const shellAgentButton=document.querySelector('#shell-agent-open');
function agentOwner(){
  return invoke&&owner&&sshSession===null&&!startupSettings?.safeMode&&!remoteShellTabs.has(epoch)&&
    localShellKinds.get(owner.session)==='jsh'&&!privatePane(activePaneKey())?owner:null;
}
function updateShellAgent(){
  shellAgentButton.disabled=!agentOwner()||!localView()||input.disabled||!!pendingTerminalClose;
  shellAgent.updateOwner();
}
shellAgent=installShellAgent(document,{
  invoke,getOwner:agentOwner,focusTerminal,
  canPark:target=>!!target&&localTabOwners.get(target.epoch)?.session===target.session&&
    !remoteShellTabs.has(target.epoch)&&!privatePane(target.epoch)&&!startupSettings?.safeMode,
  copy:text=>invoke('copy_terminal_text',{text}),
  matchesToggle:event=>commandPalette.matchesShortcut('agent:toggle',event),
});
shellAgentButton.addEventListener('click',()=>{
  paneMenu.open=false;
  workbench.closeCenter(false);
  shellAgent.toggle();
});
document.addEventListener('aether-tab-privacy-changed',updateShellAgent);
organism=installOrganism(document,{
  invoke,focusTerminal,report:message=>{status.textContent=message;},
  getOwner:companionOwner,
  protectedInput:companionInputBusy,
  toggleCare:()=>appearance.toggleCare(),
});
const canBrowseCompletedCommands=()=>!!localView()&&localShellKinds.get(owner.session)==='jsh'&&
  !document.querySelector('#command-blocks').hidden;
function searchablePanes(){
  if(!invoke||startupSettings?.safeMode||restoringPrivateTitles)return [];
  const panes=[];
  for(const group of paneGroups.list()){
    if(privateGroup(group))continue;
    for(const [index,key] of group.panes.entries()){
      const target=localTabOwners.get(key);
      if(!target||target.epoch!==key||remoteShellTabs.has(key)||localShellKinds.get(target.session)!=='jsh')continue;
      const label=workspaceGroupName(group)+(group.panes.length>1?' · Pane '+(index+1):'');
      panes.push({session:target.session,epoch:key,label});
    }
  }
  return panes.sort((a,b)=>Number(b.session===owner?.session)-Number(a.session===owner?.session));
}
const workspaceSearch=installWorkspaceBlockSearch(document,{
  getPanes:searchablePanes,
  scan:(targets,query,options)=>invoke('search_workspace_blocks',{targets,query,options}),
  report:message=>{status.textContent=message;},
  async activate(pane,hit,current){
    if(!current()||!canNavigateTabs()||localTabInputPending())throw Error('The active pane is busy. Search again when it is ready.');
    workbench.closeCenter(false);
    if(activePaneKey()!==pane.epoch)await selectWorkspacePane(pane.epoch);
    const target=localView();
    if(!target||target.session!==pane.session||target.epoch!==pane.epoch||!current())
      throw Error('The selected command pane changed. Search again.');
    const attached=()=>localView()===target&&current();
    // A channel subscription can resolve before its first shell status.
    if(!terminalChat.currentSurface()){
      const info=await invokeAttached('shell_status',{epoch:target.epoch},target);
      if(!attached())return;
      validateShellStatus(info,target.epoch);
      if(!terminalChat.currentSurface())terminalChat.showStatus(info,target);
    }
    if(!attached())return;
    if(['fullscreen','running'].includes(terminalChat.currentSurface()))
      throw Error('Return to the shell prompt to open this command.');
    if(terminalChat.modeFor(target.session)==='terminal')terminalChat.switchMode('unified');
    if(!canBrowseCompletedCommands())throw Error('This command view is no longer available.');
    blocks.openFromCommand('reveal',{hit,current:attached});
  },
});
const completedCommandShortcuts=[
  ['previous','Previous completed command',[['ctrl+shift+[','Ctrl+Shift+['],['ctrl+shift+{','Ctrl+Shift+{']]],
  ['next','Next completed command',[['ctrl+shift+]','Ctrl+Shift+]'],['ctrl+shift+}','Ctrl+Shift+}']]],
  ['previous-failed','Previous failed command',[['ctrl+shift+,','Ctrl+Shift+,'],['ctrl+shift+<','Ctrl+Shift+<']]],
  ['next-failed','Next failed command',[['ctrl+shift+.','Ctrl+Shift+.'],['ctrl+shift+>','Ctrl+Shift+>']]],
  ['previous-bookmark','Previous bookmarked command',[['ctrl+,','Ctrl+,']]],
  ['next-bookmark','Next bookmarked command',[['ctrl+.','Ctrl+.']]],
  ['top','Top of selected command block',[['ctrl+shift+up','Ctrl+Shift+Up']]],
  ['bottom','Bottom of selected command block',[['ctrl+shift+down','Ctrl+Shift+Down']]],
  ['select-all','Select all retained command blocks',[['ctrl+a','Ctrl+A'],['ctrl+shift+a','Ctrl+Shift+A']]],
  ['toggle-bookmark','Toggle selected command bookmark',[['ctrl+shift+b','Ctrl+Shift+B']]],
].map(([mode,label,shortcuts])=>({id:`block:${mode}`,label,shortcuts,commandBlockNavigation:mode,
  shortcutTargets:mode==='toggle-bookmark'?[]:[document.querySelector(`#command-block-${mode}`),
    ...(mode==='previous'?[document.querySelector('#block-older')]:mode==='next'?[document.querySelector('#block-newer')]:[])],
  enabled:()=>canBrowseCompletedCommands()&&(!['top','bottom','toggle-bookmark'].includes(mode)||blocks.hasCurrentCommandBlock()),
  shortcutEnabled:()=>!['running','fullscreen'].includes(terminalChat.currentSurface()),
  unavailableReason:()=> 'Requires a local jsh command-block view with a matching record.',
  run:()=>blocks.navigateCommandBlocks(mode),
}));
const directoryCopy = directoryCopyAction({invoke,
  getOwner:()=>{
    const target=localView();
    return !terminalPanel.hidden&&!changingTab&&!switchingSshView&&!recovery&&!restoringLocalLayout&&
      !panes.inert&&target&&target!==exitedOwner&&!remoteShellTabs.has(target.epoch)&&
      !privatePane(activePaneKey())&&localTabOwners.get(target.epoch)===target&&
      (!commandPalette.isOpen()||paletteDirectoryOwner===target) ? target : null;
  },
  announce:message=>{status.textContent=message;},
});
const actions=[
  {id:'session:new',label:'New local tab',shortcuts:[['ctrl+shift+t','Ctrl+Shift+T']],shortcutTargets:[open,newTab],
    enabled:()=>owner?!newTab.disabled:!open.disabled,run:()=>openTabFromAction(()=>(owner?newTab:open).click())},
  ...['Shell','Block','Unified','Chat'].map(name=>{
    const type=name.toLowerCase();
    return {id:'session:new_'+type,label:'New '+name+' tab',
      enabled:()=>!tabLaunchIssue(type),unavailableReason:()=>tabLaunchIssue(type),
      run:()=>openTabFromAction(()=>{workbench.hideOverlay();return launchTabMode(type);})};
  }),
  {id:'session:new_jsh',label:'New jsh shell',shortcutTargets:[openIntegrated,newJshTab],enabled:()=>owner?!newJshTab.disabled:!openIntegrated.disabled,
    run:()=>openTabFromAction(()=>(owner?newJshTab:openIntegrated).click())},
  directoryCopy,
  {id:'wallpaper:toggle',label:'Toggle workspace wallpaper',
    run:()=>{status.textContent=workbench.toggleWallpaper()?'Workspace wallpaper enabled.':'Workspace wallpaper hidden.';}},
  {id:'wallpaper:show',label:'Show wallpaper',
    run:()=>{workbench.setWallpaperVisible(true);status.textContent='Workspace wallpaper enabled.';}},
  {id:'wallpaper:hide',label:'Hide wallpaper',
    run:()=>{workbench.setWallpaperVisible(false);status.textContent='Workspace wallpaper hidden.';}},
  ...WALLPAPER_SCENES.map(scene=>{
    const icon=document.querySelector(`.welcome-themes button[data-theme="${scene.id}"] svg`)?.cloneNode(true);
    icon?.classList.add('ui-icon');
    return {id:'wallpaper:'+scene.id,label:`Wallpaper · ${scene.name} · ${scene.chinese}`,
      paletteIcon:icon,
      paletteDetail:()=>{
        const state=workbench.wallpaperState();
        return state?.theme===scene.id?'Current wallpaper · 当前'+(state.visible?'':' · Hidden / 已隐藏'):'';
      },
      run:()=>{
        if(workbench.selectWallpaper(scene.id))status.textContent=`Wallpaper: ${scene.name} · ${scene.chinese}`;
      },
    };
  }),
  {id:'wallpaper:motion',label:'Toggle wallpaper animation',
    run:()=>{status.textContent=workbench.toggleWallpaperMotion()?'Wallpaper animation enabled.':'Wallpaper animation paused.';}},
  {id:'wallpaper:next',label:'Next wallpaper',
    run:()=>{workbench.cycleWallpaper(1);status.textContent='Next wallpaper applied.';}},
  {id:'wallpaper:previous',label:'Previous wallpaper',
    run:()=>{workbench.cycleWallpaper(-1);status.textContent='Previous wallpaper applied.';}},
  {id:'terminal:git_changes',label:'Git changes · diff, staged and untracked files',
    enabled:()=>!!gitReview?.available(),run:()=>gitReview?.open()},
  {id:'session:ssh',label:'Quick SSH by address',enabled:()=>!newSshTab.disabled,run:showSsh},
  ...[['rename','Rename tab','#workspace-group-rename-open'],['duplicate','Duplicate tab','#workspace-group-duplicate'],['pin','Pin or unpin tab','#workspace-group-pin'],['mark','Mark or unmark tab','#workspace-group-mark'],['move_left','Move tab up','#workspace-group-left'],['move_right','Move tab down','#workspace-group-right']].map(([id,label,selector])=>({id:`session:${id}`,...clickAction(label,selector)})),
  {id:'pane:duplicate_local',...clickAction('Duplicate local pane','#local-tab-duplicate')},
  {id:'session:private_title',...clickAction('Toggle tab title details','#workspace-group-private-title')},
  clickAction('Restore shell tabs','#restore-local-layout'),
  clickAction('Reconnect view','#attach'),
  {id:'terminal:close_pane',shortcuts:[['ctrl+shift+w','Ctrl+Shift+W']],shortcutTargets:[close],...clickAction('Close shell','#close')},
  {id:'pane:close_marked_local',label:'Close marked local panes',enabled:canCloseMarkedTabs,run:closeMarkedTabs},
  ...[['close','Close workspace tab','active'],['close_marked','Close marked tabs','marked'],
    ['close_others','Close other tabs','others'],['close_right','Close tabs to the right','right']].map(([id,label,mode])=>({
      id:`session:${id}`,label,enabled:()=>canCloseWorkspaceGroup(mode),run:()=>closeWorkspaceGroups(mode),
    })),
  {id:'session:find_tab',label:'Find terminal tab',shortcuts:[['ctrl+shift+l','Ctrl+Shift+L']],shortcutTargets:[findTabButton],
    enabled:canOpenPicker,run:openTerminalPicker},
  {id:'session:find_pane',label:'Find terminal pane',enabled:canOpenPicker,
    run:()=>terminalTabPicker.open(true)},
  {id:'session:recent',label:'Switch to last used tab',shortcuts:[['ctrl+alt+p','Ctrl+Alt+P']],
    enabled:pass=>!!recentTab(pass),unavailableReason:()=> 'Visit another terminal tab first.',
    run:()=>{const tab=recentTab();if(tab)return selectTerminalTab(tab);}},
  {id:'session:next',label:'Next tab',shortcuts:[['ctrl+tab','Ctrl+Tab'],['ctrl+pagedown','Ctrl+PageDown']],enabled:canCycleTabs,unavailableReason:()=> 'No other available terminal tab.',run:()=>cycleTabs(1)},
  {id:'session:prev',label:'Previous tab',shortcuts:[['ctrl+shift+tab','Ctrl+Shift+Tab'],['ctrl+pageup','Ctrl+PageUp']],enabled:canCycleTabs,unavailableReason:()=> 'No other available terminal tab.',run:()=>cycleTabs(-1)},
  ...Array.from({length:9},(_,index)=>({id:index===8?'session:last':`session:jump:${index}`,
    label:index===8?'Select last terminal tab':`Select terminal tab ${index+1}`,shortcuts:[[`ctrl+${index+1}`,`Ctrl+${index+1}`]],
    enabled:pass=>!!tabAt(index,pass)?.available,run:()=>{const tab=tabAt(index);if(tab?.available)return selectTerminalTab(tab);}})),
  {id:'terminal:split_vertical',label:'Split left and right',shortcuts:[['ctrl+shift+e','Ctrl+Shift+E']],shortcutTargets:[splitToggle],enabled:()=>!splitToggle.disabled,unavailableReason:()=> 'Requires two available local shell tabs.',run:()=>splitFocused('columns',{legacyFirst:true})},
  {id:'terminal:split_horizontal',label:'Split top and bottom',shortcuts:[['ctrl+shift+d','Ctrl+Shift+D']],enabled:()=>!splitToggle.disabled,unavailableReason:()=> 'Requires two available local shell tabs.',run:()=>splitFocused('rows',{legacyFirst:true})},
  clickAction('Divide terminal into columns','#split-focused-columns'),
  clickAction('Divide terminal into rows','#split-focused-rows'),
  clickAction('Toggle three panes','#split-three-local'),
  {id:'pane:zoom',label:'Maximize active pane or restore layout',shortcuts:[['ctrl+shift+return','Ctrl+Shift+Enter'],['ctrl+shift+z','Ctrl+Shift+Z']],
    shortcutTargets:[maximizePane],enabled:()=>!maximizePane.hidden&&!maximizePane.disabled,
    unavailableReason:()=> 'Requires a visible split layout.',run:togglePaneMaximize},
  {label:'Restore split layout',enabled:()=>!!maximizedPane&&!maximizePane.disabled,run:togglePaneMaximize},
  {id:'pane:map',label:'Pane map · focus or swap numbered panes',shortcuts:[['ctrl+alt+m','Ctrl+Alt+M']],
    shortcutTargets:[paneMapButton],enabled:canUseVisibleSplit,shortcutEnabled:canUseVisibleSplit,
    unavailableReason:()=> 'Requires a visible split layout.',run:openPaneMap},
  {id:'pane:move_to_tab',label:'Move active pane to new tab',shortcutTargets:[paneToTab],
    enabled:canUseVisibleSplit,shortcutEnabled:canUseVisibleSplit,
    unavailableReason:()=> 'Requires a visible split layout.',run:movePaneToTab},
  ...splitNavigationActions,
  ...directionalPaneActions,
  ...paneAdjustmentActions,
  ...paneLayoutActions,
  {id:'font:zoom_in',label:'Increase terminal font size',shortcuts:[['ctrl+=','Ctrl+='],['ctrl+shift++','Ctrl+Shift++']],enabled:()=>!!invoke,run:()=>appearance.zoomIn()},
  {id:'font:zoom_out',label:'Decrease terminal font size',shortcuts:[['ctrl+-','Ctrl+-']],enabled:()=>!!invoke,run:()=>appearance.zoomOut()},
  {id:'font:zoom_reset',label:'Reset terminal font size',shortcuts:[['ctrl+0','Ctrl+0']],enabled:()=>!!invoke,run:()=>appearance.resetZoom()},
  {id:'opacity:increase',label:'Increase window opacity',shortcuts:[['ctrl+alt+=','Ctrl+Alt+=']],enabled:()=>!!invoke,run:()=>appearance.opacityIncrease()},
  {id:'opacity:decrease',label:'Decrease window opacity',shortcuts:[['ctrl+alt+-','Ctrl+Alt+-']],enabled:()=>!!invoke,run:()=>appearance.opacityDecrease()},
  {id:'opacity:reset',label:'Reset window opacity',enabled:()=>!!invoke,run:()=>appearance.resetOpacity()},
  ...[
    ['inspect','Inspect ASCII companion'],['hello','Say hello to ASCII companion'],
    ['company','ASCII companion · keep me company'],['story','ASCII companion · tell a story'],
    ['rest','ASCII companion · take a break'],['care_toggle','Toggle gentle break reminders'],
    ['care_snooze','Pause break reminders for 20 minutes'],
  ].map(([mode,label])=>({id:'organism:'+mode,label,
    enabled:mode==='care_snooze'?organism.reminders:organism.available,
    unavailableReason:()=> 'Enable the local ASCII companion in Settings and focus a local terminal.',
    run:()=>organism.act(mode==='care_snooze'?'snooze':mode),
  })),
  {label:'Return to one pane',enabled:()=>(nestedTree||splitEnabled||tripleIsVisible())&&!splitToggle.disabled,run:()=>setSplit(null)},
  {id:'search:open',label:'Search terminal history',shortcuts:[['ctrl+shift+f','Ctrl+Shift+F']],enabled:canUseHistory,unavailableReason:()=> 'The active terminal does not support history search.',run:()=>showHistory(true)},
  {id:'edit:copy',label:'Copy terminal selection',shortcuts:[['ctrl+shift+c','Ctrl+Shift+C']],
    enabled:()=>!!owner&&(!copySelection.disabled||(historyCanvas.hidden&&blocks.regions.hasSelection())),unavailableReason:()=> 'Select terminal text or drag across command and output regions first.',run:copyTerminalSelection},
  {id:'edit:quick_select',label:'Quick Select · Copy paths, URLs, addresses, hashes and UUIDs',
    shortcuts:[['ctrl+shift+space','Ctrl+Shift+Space']],
    enabled:()=>!!quickSelectOwner(),unavailableReason:()=> 'Return to a live terminal to extract values.',run:quickSelect.open},
  {id:'edit:replace_selection',label:'Find and replace in selection',shortcuts:[['ctrl+alt+r','Ctrl+Alt+R']],
    shortcutTargets:[document.querySelector('#history-replace'),document.querySelector('#block-replace-regions')],
    enabled:()=>!!replacementSource(),shortcutEnabled:()=>!!replacementSource(),
    unavailableReason:()=> 'Select text in the terminal, command output or history first.',run:selectionReplace.open},
  {id:'block:search',label:'Find in completed commands',shortcuts:[['ctrl+shift+g','Ctrl+Shift+G'],['ctrl+alt+f','Ctrl+Alt+F']],
    shortcutTargets:[document.querySelector('#command-block-toggle'),document.querySelector('#block-find')],
    enabled:canBrowseCompletedCommands,
    shortcutEnabled:()=>!['running','fullscreen'].includes(terminalChat.currentSurface()),
    unavailableReason:()=> 'Requires a visible local jsh command-block view.',run:()=>blocks.toggleSearch()},
  {id:'block:filter_output',label:'Filter lines in command output',shortcuts:[['shift+alt+f','Alt+Shift+F']],
    commandBlockNavigation:'filter-output',
    enabled:()=>canBrowseCompletedCommands()&&blocks.canFilterOutput(),
    shortcutEnabled:()=>terminalChat.currentSurface()==='prompt',
    unavailableReason:()=> 'Choose a retained command with text output.',run:()=>blocks.toggleOutputFilter()},
  ...[['failed','Show failed commands'],['slow','Show slow commands'],['bookmarked','Show bookmarked commands'],
    ['all','Clear command filters']].map(([kind,label])=>({id:'block:filter_'+kind,label,
      commandBlockNavigation:'filter',enabled:()=>canBrowseCompletedCommands()&&blocks.canFilter(),
      shortcutEnabled:()=>terminalChat.currentSurface()==='prompt',run:()=>blocks.filterBy(kind)})),
  {id:'block:search_workspace',label:'Search commands and output across panes',shortcuts:[['ctrl+shift+alt+f','Ctrl+Shift+Alt+F']],
    shortcutTargets:[document.querySelector('#block-workspace')],
    enabled:workspaceSearch.available,shortcutEnabled:()=>terminalChat.currentSurface()!=='fullscreen',
    unavailableReason:()=> 'Open a non-private local jsh pane to search.',run:()=>workspaceSearch.open()},
  {id:'block:review_selected',label:'Review selected commands',shortcuts:[['ctrl+shift+i','Ctrl+Shift+I']],
    shortcutTargets:[document.querySelector('#command-record-batch-review')],commandBlockNavigation:'review-batch',
    enabled:()=>canBrowseCompletedCommands()&&blocks.canReviewBatch(),
    shortcutEnabled:()=>!commandBatchDialog.open&&terminalChat.currentSurface()!=='fullscreen',
    unavailableReason:()=> 'Select retained command blocks in the current jsh pane.',run:()=>blocks.reviewCommandBatch()},
  ...completedCommandShortcuts,
  {id:'block:oldest',label:'Jump to oldest completed command',shortcuts:[['ctrl+shift+n','Ctrl+Shift+N']],
    commandBlockNavigation:'oldest',enabled:canBrowseCompletedCommands,
    shortcutEnabled:()=>terminalChat.currentSurface()==='prompt',run:()=>blocks.navigateCommandBlocks('oldest')},
  {id:'block:copy_command',label:'Copy selected commands',shortcuts:[],commandBlockNavigation:'copy-command',
    enabled:()=>canBrowseCompletedCommands()&&blocks.canCopyCommands(),shortcutEnabled:()=>terminalChat.currentSurface()==='prompt',
    run:()=>blocks.copyCommands()},
  {id:'block:copy_current',label:'Copy current command',shortcuts:[],commandBlockNavigation:'copy-current',
    enabled:()=>canBrowseCompletedCommands()&&blocks.canCopyCommands(true),shortcutEnabled:()=>terminalChat.currentSurface()==='prompt',
    run:()=>blocks.copyCommands(true)},
  {id:'block:live',label:'Return to live terminal',shortcuts:[],commandBlockNavigation:'live',
    enabled:()=>canBrowseCompletedCommands()&&terminalChat.currentSurface()==='prompt',
    run:()=>blocks.goLive()},
  {id:'block:remove_selected',label:'Remove selected commands…',shortcuts:[],commandBlockNavigation:'remove',
    enabled:()=>canBrowseCompletedCommands()&&terminalChat.currentSurface()==='prompt'&&blocks.canRemove(),
    run:()=>blocks.askClear(true)},
  {id:'block:rerun_selected',label:'Review and run selected command again…',shortcuts:[],commandBlockNavigation:'rerun',
    enabled:()=>canBrowseCompletedCommands()&&blocks.canReviewRerun(),run:()=>blocks.reviewRerun()},
  {id:'block:copy_output',label:'Copy selected command output',shortcuts:[['ctrl+shift+alt+c','Ctrl+Shift+Alt+C']],
    enabled:()=>canBrowseCompletedCommands()&&blocks.canCopyOutput(),commandBlockNavigation:'copy-output',
    shortcutEnabled:()=>terminalChat.currentSurface()==='prompt',run:()=>blocks.copyOutput()},
  ...[
    ['ask','ask','Ask about selected command in a new chat','Ctrl+Shift+Q'],
    ['explain','explain_failure','Explain selected or latest failed command','Ctrl+Alt+E'],
    ['correct','correct_failure','Review a correction for the selected or latest failure','Ctrl+Alt+X'],
    ['toggle','toggle_collapse','Toggle selected command output','Ctrl+Alt+Z'],
  ].map(([mode,id,label,key])=>({id:'block:'+id,label,shortcuts:[[key.toLowerCase(),key]],
    commandBlockNavigation:mode,
    enabled:()=>canBrowseCompletedCommands()&&blocks.canAct(mode),
    unavailableReason:()=>mode==='toggle'?'Select a visible command.':mode==='ask'?
      'Select one live command with captured text.':'Requires a live failed command with captured text.',
    shortcutEnabled:()=>terminalChat.currentSurface()==='prompt',run:()=>blocks.act(mode),
  })),
  ...[
    ['compare','block:compare_selected','Compare command output · previous run or two selected'],
    ['markdown','block:export_selected_markdown','Export selected command records as Markdown'],
    ['json','block:export_selected_json','Export selected command records as JSON'],
    ['collapse','block:collapse_selected','Collapse selected command outputs'],
    ['expand','block:expand_selected','Expand selected command outputs'],
    ['clear','block:clear_completed','Clear completed command blocks'],
    ['undo-clear','block:undo_clear','Undo removal or clear of completed commands'],
  ].map(([mode,id,label])=>({id,label,
    ...(mode==='clear'?{shortcuts:[['ctrl+shift+k','Ctrl+Shift+K']],
      shortcutEnabled:()=>terminalChat.currentSurface()==='prompt'&&blocks.canClear()}:{}),
    enabled:()=>!!localView()&&!document.querySelector('#command-blocks').hidden,
    unavailableReason:()=> 'Requires a visible local command-block view.',
    run:()=>mode==='clear'&&terminalChat.currentSurface()==='prompt'?blocks.askClear():blocks.openFromCommand(mode),
  })),
  {id:'eva:ask',label:EVA_ACTIONS['eva:ask'].title,enabled:eva.available,run:()=>eva.open()},
  {id:'eva:explain_selection',label:EVA_ACTIONS['eva:explain_selection'].title,enabled:()=>eva.available()&&!!evaSelection(),
    unavailableReason:()=> 'Select text in the active local terminal first.',run:()=>eva.open({explain:true})},
  {id:'eva:needs_you',label:EVA_ACTIONS['eva:needs_you'].title,enabled:eva.available,run:()=>eva.open({focusAttention:true})},
  {id:'eva:pause_cloud',label:EVA_ACTIONS['eva:pause_cloud'].title,enabled:eva.available,run:()=>eva.pauseCloud()},
  clickAction('Detach terminal view','#detach'),
  clickAction('Recover output snapshot','#recover'),
  {id:'terminal:shell_mode',...clickAction('Show live terminal','#terminal-shell-mode')},
  {id:'terminal:unified_mode',...clickAction('Terminal Unified view · continuous history','#terminal-unified-mode')},
  {id:'terminal:block_mode',...clickAction('Terminal Block view','#terminal-block-mode')},
  {id:'terminal:chat_mode',...clickAction('Terminal Chat','#terminal-chat-toggle')},
  {id:'agent:toggle',shortcuts:[['ctrl+alt+g','Ctrl+Alt+G']],shortcutTargets:[shellAgentButton],
    shortcutEnabled:()=>!['running','fullscreen'].includes(terminalChat.currentSurface()),
    unavailableReason:()=> 'Requires a writable local jsh prompt with visible tab details.',
    ...clickAction('Shell Agent','#shell-agent-open')},
  {id:'history:open',shortcuts:[['ctrl+shift+h','Ctrl+Shift+H']],shortcutTargets:[document.querySelector('#command-history-open')],
    unavailableReason:()=> 'Requires an active writable jsh prompt.',...clickAction('Command history','#command-history-open')},
  {id:'workflow:open',shortcuts:[['ctrl+shift+m','Ctrl+Shift+M']],shortcutTargets:[document.querySelector('#workflows')],
    unavailableReason:()=> 'Requires an active writable jsh prompt.',...clickAction('Workflows','#workflows')},
  {label:'Session controls',run:()=>revealPanel(sessionTools)},
  {label:'Workspace tools',run:()=>revealPanel(workspaceTools)},
];
for(const [label,id] of [
  ['Agent Workspace','#agent-workspace'],['Files','#ssh-files'],['Remote Workspace','#ssh-workspace'],
  ['Vim9 Workbench','#vim9-workbench'],['Notebook','#local-notebook'],['Local file preview','#local-file-tools'],
]){
  const binding=id==='#vim9-workbench'?{id:'vim9:open',shortcuts:[['ctrl+alt+i','Ctrl+Alt+I']]}:{};
  actions.push({...binding,label,enabled:()=>!document.querySelector(id).hidden,run:()=>showTool(id)});
}
if(invoke)actions.push(clickAction('Remote Desktop','#remote-tab'));
function revealRemoteTerminal(){
  if(terminalPanel.hidden)document.querySelector('#terminal-tab').click();
  workbench.closeCenter(false);
  if(sessionTools.open)toolPanelFocus.close(sessionTools);
}
const remoteHosts=installRemoteHosts(document,invoke,{
  holdKey,
  manual(){revealRemoteTerminal();showSsh();},
  connect({profile,files},selection,dismiss){
    const helper=profile.connection==='aether';
    if(!canSwitchSshView()||(helper?newSshTab.disabled:owner?!canLaunchLocalTab():open.disabled||localTabEpochs.size>=MAX_LOCAL_SHELLS)){
      throw Error('Cannot open a tab. Finish switching sessions or close an unused tab and try again.');
    }
    dismiss();
    revealRemoteTerminal();
    if(helper){
      sshHost.value=files;
      return owner||sshTabsById.size?openAdditionalSsh(files):openShell({destination:files});
    }
    const label=(profile.docker?'Docker':'SSH')+' · '+(profile.name||profile.host);
    const configuration={...plainLocalTab,title:Array.from(label).slice(0,40).join(''),remoteHost:selection,remoteKind:profile.docker?'docker':'ssh'};
    return owner?launchLocalTab(configuration):startLocalTab(null,{focusTerminal:true,configuration});
  },
  files({profile,files},dismiss){
    if(!files||!terminalFiles?.prepareHost(profile.docker?'docker':'ssh',files))throw Error('Finish the current Files operation or edit first.');
    dismiss();
    if(sessionTools.open)toolPanelFocus.close(sessionTools);
    workbench.showTool('ssh-files');
    document.querySelector('#files-root').focus();
  },
});
const codexIde=installCodexIde(document,invoke);
const availableActions=actions.map(action=>({...action,
  enabled:pass=>!terminalPanel.hidden&&(!action.enabled||action.enabled(pass)),
  unavailableReason:()=>terminalPanel.hidden?'Switch to Terminal first.':action.unavailableReason?.(),
}));
if(invoke)availableActions.push({
  label:'Terminal',enabled:()=>terminalPanel.hidden,run:()=>document.querySelector('#terminal-tab').click(),
});
availableActions.push(
  {id:'ui:toggle_sidebar',shortcuts:[['ctrl+backslash','Ctrl+\\']],shortcutTargets:[document.querySelector('#terminal-sidebar-toggle')],
    ...clickAction('Toggle session sidebar','#terminal-sidebar-toggle')},
  {id:'ui:toggle_tabs',label:'Toggle terminal list in sidebar',shortcuts:[['ctrl+alt+b','Ctrl+Alt+B']],run:workbench.toggleTabs},
  {id:'ui:filter_tabs',label:'Filter terminals in sidebar',shortcuts:[['ctrl+shift+alt+l','Ctrl+Shift+Alt+L']],
    enabled:()=>!groupTabs.hidden,run:workbench.filterTabs},
  {id:'ui:settings',shortcuts:[['ctrl+shift+o','Ctrl+Shift+O']],shortcutTargets:[document.querySelector('#settings-open')],
    ...clickAction('Appearance and terminal settings','#settings-open')},
  {id:'ai:settings',label:'AI provider and model settings',enabled:()=>!document.querySelector('#settings-ai').disabled,
    unavailableReason:()=> 'AI settings are unavailable in safe mode.',run:()=>editAiSettings()},
  {id:'ui:reload_shortcuts',label:'Reload keyboard shortcuts',shortcuts:[['ctrl+shift+r','Ctrl+Shift+R']],
    enabled:()=>!!invoke,run:async()=>{
      await shortcutSettings.reload();
      status.textContent=document.querySelector('#shortcut-settings-status').textContent||'Keyboard shortcuts reloaded.';
    }},
  {id:'ui:toggle_agent_workspace',...clickAction('Toggle Agent Workspace','#toggle-agent')},
  {id:'workspace:search',label:'Search workspace conversations',enabled:()=>!document.querySelector('#toggle-agent').disabled,run:workbench.search},
  {id:'workspace:sessions',label:'Find CLI agent sessions',shortcuts:[['ctrl+shift+alt+g','Ctrl+Shift+Alt+G']],
    enabled:()=>!document.querySelector('#toggle-agent').disabled,run:()=>workbench.search('kind:cli')},
  {id:'workspace:codex',label:'Show Codex CLI conversations',
    paletteDetail:'Search the sidebar without starting a session',
    paletteIcon:document.querySelector('#library-codex .ui-icon'),
    shortcutTargets:[document.querySelector('#library-codex')],
    enabled:()=>!document.querySelector('#toggle-agent').disabled,
    unavailableReason:()=> 'Agent Workspace is disabled for this launch.',
    run:()=>workbench.search(undefined,{codexOnly:true})},
  {id:'codex_ide:show',label:'Show Codex IDE',
    paletteDetail:'Choose a local project or return to the open conversation',
    paletteIcon:document.querySelector('#codex-ide-open .ui-icon'),
    shortcutTargets:[document.querySelector('#codex-ide-open')],
    enabled:()=>!!invoke&&!!codexIde&&!document.querySelector('#codex-ide-open').disabled,
    unavailableReason:()=> 'Codex IDE requires the native desktop app.',
    run:()=>{if(terminalPanel.hidden)document.querySelector('#terminal-tab').click();codexIde?.show();}},
  ...[['codex','Codex CLI'],['agy','agy CLI']].flatMap(([name,title])=>[
    {id:'agent:launch:'+name,label:'Open '+title+' in new tab',requireTopMatch:true,
      paletteDetail:'Start '+(name==='agy'?'Antigravity CLI':title)+' in the current local shell directory',
      enabled:()=>!agentTabIssue(),unavailableReason:agentTabIssue,
      run:()=>openAgentTab(name,title)},
    {id:'agent:resume:'+name,label:'Resume '+title+' in new tab',requireTopMatch:true,
      paletteDetail:'Continue the latest conversation with '+(name==='agy'?'agy --continue':'codex resume --last'),
      enabled:()=>!agentTabIssue(),unavailableReason:agentTabIssue,
      run:()=>openAgentTab('resume_'+name,title+' · Resume')},
  ]),
  {id:'workspace:api_new',label:'New API conversation',enabled:()=>!document.querySelector('#workspace-api').hidden,run:workbench.newApi},
  {id:'workspace:task_new',label:'New native task',enabled:()=>!document.querySelector('#workspace-native').hidden,run:workbench.newTask},
);
for(const [key,label] of [['mission','Missions'],['queue','Task queue'],['api','API conversations'],['native','Native tasks'],['tools','Search evidence']]){
  const id='#workspace-'+key;
  const shortcuts={api:[['ctrl+shift+alt+a','Ctrl+Shift+Alt+A']],queue:[['ctrl+shift+alt+t','Ctrl+Shift+Alt+T']]}[key];
  availableActions.push({id:'workspace:'+key,label,shortcuts,enabled:()=>!document.querySelector(id).hidden,
    run:key==='api'?workbench.toggleChat:()=>showTool(id)});
}
availableActions.push({id:'remote:hosts',label:'Remote hosts · SSH and Docker',shortcuts:[['ctrl+shift+s','Ctrl+Shift+S']],
  shortcutTargets:[document.querySelector('#ssh-hosts-open')],enabled:()=>!!invoke&&!startupSettings?.safeMode,run:()=>remoteHosts.open()});
for(let index=0;index<9;index++){
  availableActions.push({id:'connect_remote_'+(index+1),label:'Connect to remote host '+(index+1),
    enabled:()=>!!invoke&&!startupSettings?.safeMode,run:()=>remoteHosts.open({index})});
}
availableActions.push({id:'ui:shortcuts',...clickAction('Keyboard shortcuts','#shortcut-settings-open')});
// Mixed searches use only the visible title. In the explicit Tabs scope
// use the same public roster as the picker, never the raw session or owner.
function paletteTabDetail(tab){
  const kind={local:'Local',ssh:'SSH',docker:'Docker',remote:'Remote'}[tab.kind];
  const mode=tab.presentation;
  return [kind,mode&&mode[0].toUpperCase()+mode.slice(1),tab.current&&'Current',
    tab.pinned&&'Pinned',tab.marked&&'Marked',tab.private&&'Private',
    tab.directory!==tab.title&&tab.directory].filter(Boolean).join(' · ');
}
function paletteTabs(filter){
  const rows=terminalTabs();
  return (filter?.structured?rows.filter(filter.matches):rows).map(row=>{
    const {id,target,title}=row;
    const detail=filter?paletteTabDetail(row):'';
    const matches=tab=>tab?.id===id&&tab.target===target&&tab.title===title&&tab.available&&
      (!filter||paletteTabDetail(tab)===detail&&(!filter.structured||filter.matches(tab)));
    return {
      paletteTab:{id,target},
      label:'Switch to tab · '+title,
      paletteDetail:detail,
      enabled:(pass={})=>{
        // Share a lookup per render. Activation rechecks the live tab and
        // filter even if a directory or a mark changed in this event loop.
        const tabs=pass.tabs??=new Map(navigationTabs(pass).map(tab=>[tab.id,tab]));
        return matches(tabs.get(id));
      },
      unavailableReason:()=>filter?'Tab changed or unavailable. Press F5 to refresh.':'Tab changed or unavailable.',
      run:()=>{
        workbench.closeCenter(false);
        // Keep the same checks while waiting for pending keyboard receipts.
        selectTerminalTab({id,target},()=>terminalTabs().filter(matches));
      },
    };
  });
}
function scopedSearch(label,enabled,run,unavailable){
  return query=>[{label:query?label+' · '+query:label,enabled,
    unavailableReason:()=>unavailable,run:()=>run(query)}];
}
const commandPalette=installTerminalShell(document,{
  actions:availableActions,
  promptInput:target=>target===canvas||target===imeInput,
  commandLineInput:input,
  // A closing pane can select a different project while the picker is open.
  onOpen:()=>{paletteSourceEpoch=localView()?.epoch;paletteDirectoryOwner=localView();},
  sources:{
    '#':paletteTabs,
    '=':query=>{
      const attachment=agentOwner();
      const enabled=()=>!!attachment&&agentOwner()===attachment&&!shellAgentButton.disabled&&!terminalPanel.hidden;
      return [{label:query?'Draft in Shell Agent · '+query:'Open Shell Agent',enabled,
        unavailableReason:()=> 'Requires a writable local jsh prompt with visible tab details.',
        run:()=>{if(enabled()){workbench.closeCenter(false);shellAgent.toggle(query);}}}];
    },
    '!':scopedSearch('Search commands and output across panes',workspaceSearch.available,
      workspaceSearch.open,'Open a non-private local jsh pane to search.'),
    '@':scopedSearch('Search command history',()=>!terminalPanel.hidden&&!document.querySelector('#command-history-open').disabled,
      term=>commandHistory.open(term),'Requires an active writable jsh prompt.'),
    ':':scopedSearch('Find workflows',()=>!terminalPanel.hidden&&workflows.canSearch(),
      term=>{workbench.closeCenter(false);workflows.toggle(term);},'Return to an active jsh prompt and finish editing any open workflow.'),
    '?':scopedSearch('Search conversations',()=>!document.querySelector('#toggle-agent').disabled,
      workbench.search,'Agent Workspace is disabled for this launch.'),
    '/':scopedSearch('Filter files in the current folder',()=>!!terminalFiles?.canFilter(),
      term=>{workbench.showTool('ssh-files');terminalFiles.filter(term);},'Open a project in Files first.'),
  },
  beforeRun:action=>{
    if(action.id&&/^(session|pane|terminal|block|workflow|search):/.test(action.id))workbench.closeCenter(false);
  },
  isComposing:()=>ime.isComposing(),
  paletteScope:target=>!target?.closest?.('#vim9-workbench')&&!commandBatchDialog.open&&!terminalFiles?.editing()&&
    pasteReviewPanel.hidden&&(target===document.body||
    !!target?.closest?.('#app-header, #workspace-nav, #terminal-main, #remote-panel, #terminal-tools')),
  keyboardScope:(target,action,event)=>{
    if(terminalPanel.hidden||!pasteReviewPanel.hidden||commandBatchDialog.open||terminalFiles?.editing())return false;
    const inTerminal=target===document.body||!!target?.closest?.('#terminal-stage, #workspace-nav, #app-header, #terminal-history');
    if(sessionTools.contains(target)||workspaceTools.contains(target)||
        document.getElementById('api-dock').contains(target)||
        (document.querySelector('#terminal-sidebar').contains(target)&&target?.closest?.('input, select'))){
      if (action.id==='workspace:api' && target?.closest?.('#api-dock, #workspace-api')) return true;
      return action.id?.startsWith('ui:')&&!target?.closest?.('#workspace-input, #vim9-workbench');
    }
    const inBlocks=!!target?.closest?.('#command-block-panel');
    const mode=action.commandBlockNavigation;
    if(mode==='filter-output'&&blocks.filterOwns(target))return true;
    if(!mode)return inTerminal||(['block:search','block:search_workspace','edit:replace_selection'].includes(action.id)&&inBlocks);
    if(mode==='select-all'&&!inBlocks&&(!event.shiftKey||terminalChat.currentSurface()!=='prompt'))return false;
    if(mode==='toggle-bookmark'&&blocks.searchOwnsBookmark(target))return false;
    const editing=target?.closest?.('input, textarea, select, [contenteditable]');
    if(editing&&editing!==imeInput){
      if(!inBlocks||!editing.readOnly||!editing.closest?.('.command-block')||mode==='select-all')return false;
      if(mode==='copy-output'&&editing.selectionStart!==editing.selectionEnd)return false;
    }
    return inTerminal||inBlocks;
  },
});
// A native Enter click can hand focus to the PTY before keyup.
// Let the control activate once, then keep the held press out of the new session.
document.addEventListener('keydown',event=>{
  if(event.key==='Enter'&&!event.getModifierState?.('AltGraph')&&event.target?.matches?.(
    '.terminal-toolbar button, .return-to-terminal, #pane-menu form input, #workspace-new [data-new], #sidebar-terminals button, '+
    '#open-integrated, #open-second-local, #startup-welcome-new'
  ))holdReviewKey(event,holdKey);
});
paneMap=installPaneMap(document,{
  capture:capturePaneMap,restore:focusTerminal,holdKey:commandPalette.holdKey,
  activate:(view,row,swap)=>{
    if(!swap)return selectTerminalTab(row,splitPanes);
    return adjustPanes(tree=>view.layout===splitLayout&&view.group===displayedPaneGroup&&
      activePaneKey()===view.active&&paneBinding(row.key)?.owner===row.target
      ?swapPanes(tree,view.active,row.key):null);
  },
});
paneMapButton.addEventListener('click',openPaneMap);
paneToTab.addEventListener('click',movePaneToTab);
const shortcutSettings=installShortcutSettings(document,invoke,commandPalette);
terminalTabPicker=installTerminalTabPicker(document,{listTabs:terminalTabs,listPanes:terminalPanes,onSelected:focusTerminal,selectTab:async (tab,panes)=>{
  if(localTabInputPending())return false;
  await selectTerminalTab(tab,panes?terminalPanes:terminalTabs);
  return !!owner&&owner.session===tab.target?.session&&owner.epoch===tab.target?.epoch;
}});
findTabButton.addEventListener('click',openTerminalPicker);
function applyTerminalAppearance(preferences,backend,refreshRate){
  nativeWindowBackend=backend;
  setLocalRefreshRate(refreshRate);
  if(startupSettings?.jshAvailable){
    startupSettings.defaultView=preferences.local_shell?'terminal':'unified';
    changeDefault(startupSettings.preference);
  }
  const oldWidth=CELL_WIDTH,oldHeight=CELL_HEIGHT;
  const metrics=configureTerminalFont(document,preferences);
  if(!metrics)return;
  const frame=visibleLiveFrame();
  const readingPosition=frame&&!fitSize.checked&&!changingTab?viewportPosition(oldWidth,oldHeight):null;
  blocks.rememberPosition();
  const style=document.documentElement.style;
  style.setProperty('--terminal-font-family',metrics.family);
  style.setProperty('--terminal-font-size',`${metrics.size}px`);
  style.setProperty('--terminal-cell-width',`${metrics.width}px`);
  style.setProperty('--terminal-cell-height',`${metrics.height}px`);
  if(frame){
    paintTerminalFrame(frame);
    liveSelection?.refreshGeometry();
    inlineHistory.refreshGeometry();
  }
  refreshPassiveSurfaces();
  if(readingPosition?.some(Boolean))scrollViewport(readingPosition,metrics.width,metrics.height);
  if(frame)describeCursor(frame);
  if(frame&&usesBlockPrompt())terminalChat.followCursor();
  history.refreshGeometry(oldHeight,oldWidth);
  blocks.restorePosition();
  document.dispatchEvent(new Event('aether-terminal-font'));
  requestFit();
}
document.querySelector('#remote-tab').addEventListener('click',()=>{terminalTabPicker.close();eva.close(false);});
document.querySelector('#settings-open').addEventListener('click',()=>{
  document.querySelector('#appearance-open').click();
  document.querySelector('#terminal-font-family').focus();
});
async function editAiSettings(){
  const button=document.querySelector('#settings-ai');
  if(!invoke||startupSettings?.safeMode||button.disabled)return;
  button.disabled=true;
  const message=document.querySelector('#appearance').open?document.querySelector('#appearance-status'):status;
  try{
    const updated=await invoke('edit_ai_settings');
    if(!updated)return;
    document.dispatchEvent(new Event('aether-ai-settings'));
    message.textContent=updated.provider?'New AI requests will use '+updated.provider+'.':'AI requests disabled. Drafts are still available.';
  }catch(error){message.textContent=String(error?.message??error);}
  finally{button.disabled=false;}
}
document.querySelector('#settings-ai').addEventListener('click',editAiSettings);
eva.start();
function paneDragStamp(group){
  return group&&JSON.stringify([group.id,group.selected,group.tree,group.metadata]);
}
function paneDragCapture(number,kind,groupId){
  const mixed=isMixedTree()||workspacePaneKeys.remoteKey(number)||sshSession!==null;
  if((mixed?(!owner||!canSwitchSshView()||localTabInputPending()):(!canEditLocalTab()||!localStream?.ready))||settingSplit||ime.isComposing()||maximizedPane)return null;
  const binding=paneBinding(number),retained=binding?.owner,source=paneGroup(number);
  if(!source||!retained||!['tab','pane'].includes(kind)||!canNavigateTabs()||
     groupId&&(groupId!==source.id||number!==source.selected))return null;
  return {epoch:number,session:retained.session,targetOwner:retained,owner,layout:splitLayout,kind,
    sourceId:source.id,stamp:paneDragStamp(source),privateTitle:privateGroup(source),
    groupId,pinned:!!source.metadata.pinned,groupOnly:!!groupId&&source.panes.length>1};
}
function paneDragValid(snapshot){
  if(!snapshot||snapshot.owner!==owner||snapshot.layout!==splitLayout)return false;
  const current=paneDragCapture(snapshot.epoch,snapshot.kind,snapshot.groupId);
  return !!current&&current.session===snapshot.session&&current.targetOwner===snapshot.targetOwner&&current.stamp===snapshot.stamp;
}
function previewDragGroup(snapshot,id){
  const group=paneGroups.snapshot(id),rectangles=paneRectangles(group?.tree);
  if(!group||!rectangles||rectangles.size>=8||id===displayedPaneGroup||id===snapshot.sourceId||
     snapshot.privateTitle&&!privateGroup(group))return null;
  const stamp=paneDragStamp(group),bindings=group.panes.map(key=>paneBinding(key,group));
  if(bindings.some(binding=>!binding||binding.viewId&&sshTabsById.get(binding.viewId)?.disconnected))return null;
  const valid=(activated=false)=>paneDragStamp(paneGroups.snapshot(id))===stamp&&bindings.every(binding=>{
    const current=paneBinding(binding.key);
    return current&&current.owner.session===binding.owner.session&&
      (activated&&binding.key===group.selected?current.owner===owner:current.owner===binding.owner);
  });
  const overlay=document.createElement('div');
  overlay.id='pane-drag-preview';overlay.setAttribute('aria-hidden','true');
  const name=workspaceGroupName(group);
  const targets=bindings.map(({key:epoch,label})=>{
    const {x,y,width,height}=rectangles.get(epoch),element=document.createElement('div');
    element.style.left=x*100+'%';element.style.top=y*100+'%';
    element.style.width=width*100+'%';element.style.height=height*100+'%';
    const title=document.createElement('strong'),hint=document.createElement('span');
    title.textContent=bindings.length===1?name:label;
    hint.textContent='Drop on an edge to split · Esc to cancel';
    element.append(title,hint);overlay.append(element);
    return {element,epoch};
  });
  panes.append(overlay);
  return {targets,group:{...group,valid},valid,close:()=>overlay.remove()};
}
async function applyDraggedTree(snapshot,next,parked=false,destination=null){
  const remaining=paneRectangles(next);
  if(!paneDragValid(snapshot)||!remaining||destination&&!destination.valid())return;
  const group=destination?.id??displayedPaneGroup,wasActive=parked&&snapshot.epoch===activePaneKey();
  let attachment=owner,layout=null;
  settingSplit=true;renderSplit();
  try{
    if(destination){
      await selectWorkspacePane(destination.selected,{layoutMove:true});
      attachment=owner;
      if(changingTab||activePaneKey()!==destination.selected||displayedPaneGroup!==group||
         !destination.valid(true)||snapshot.session!==paneBinding(snapshot.epoch)?.owner.session||
         paneDragStamp(paneGroup(snapshot.epoch))!==snapshot.stamp){
        throw new Error('The pane layout changed during the move.');
      }
    }else if(wasActive){
      const survivor=remaining.keys().next().value,binding=paneBinding(survivor);
      await selectWorkspacePane(survivor,{layoutMove:true});
      if(changingTab||activePaneKey()!==survivor||owner?.session!==binding?.owner.session||displayedPaneGroup!==group){
        throw new Error('The retained sibling could not be activated.');
      }
      attachment=owner;
    }
    if(owner!==attachment||displayedPaneGroup!==group)return;
    nestedTree=remaining.size>1?next:null;splitEnabled=false;splitEpochs=[];tripleEpochs=[];
    layout=splitLayout=allocateLayoutToken();renderSplit();
    if(localStream)await syncObserver(localStream);
    if(parked&&owner===attachment&&splitLayout===layout&&displayedPaneGroup===group)paneGroups.promote(snapshot.epoch);
  }catch(error){
    if(!changingTab&&owner===attachment&&displayedPaneGroup===group&&(layout===null||splitLayout===layout)){
      showPaneGroup(activePaneKey(),true);renderSplit();
      if(localStream)await syncObserver(localStream).catch(()=>{});
      status.textContent=`Pane move unavailable: ${String(error?.message??error)}`;
    }
  }finally{settingSplit=false;commitPaneLayout();}
}
const paneDrag=installPaneDrag(document,{
  capture:paneDragCapture,valid:paneDragValid,tabBars:[groupTabs,tabList,sshTabList],
  groupTabs:()=>workspaceGroupButtons,vertical:true,previewGroup:previewDragGroup,
  restoreFocus:source=>{
    if(canNavigateTabs()&&document.hasFocus?.()&&
       (document.activeElement===source||document.activeElement===document.body))focusTerminal();
  },
  reorder:(snapshot,target,before)=>{
    if(paneDragValid(snapshot)&&paneGroups.reorder(snapshot.groupId,target,before)){
      recordLocalLayout();renderLocalTabs();
    }
  },
  targets:visiblePaneTargets,
  move:(snapshot,target,edge,destination)=>{
    const tree=destination?.tree??currentPaneTree();
    if(!paneRectangles(tree)?.has(target)||snapshot.epoch===target)return;
    if(snapshot.privateTitle&&!privatePane(target)){
      status.textContent='Hide title details on the destination tab to move a private pane there.';return;
    }
    const pruned=removePaneTree(tree,snapshot.epoch);
    const next=splitPaneTree(pruned,target,snapshot.epoch,['left','right'].includes(edge)?'columns':'rows',['left','top'].includes(edge));
    return next&&applyDraggedTree(snapshot,next,false,destination);
  },
  park:snapshot=>{
    const tree=currentPaneTree();
    if((paneRectangles(tree)?.size??0)<2||!paneRectangles(tree).has(snapshot.epoch))return;
    return applyDraggedTree(snapshot,removePaneTree(tree,snapshot.epoch),true);
  },
});
globalThis.addEventListener?.('blur',()=>paneDrag.cancel());
renderTerminalStage();
if(storedWorkspaceGroups?.warning)restoreLayout.title=storedWorkspaceGroups.warning;
void Promise.resolve(appearance?.ready).then(claimSshReload).then(()=>initializeStartup({
  invoke,
  openIde:apply=>openVim9Launch(apply),
  canOpen:()=>!owner&&epoch===null&&!changingTab&&!restoringLocalLayout&&!open.disabled,
  noRestore:()=>{
    if(savedLayout||savedWorkspace||savedGroupLayout)protectSavedLayout=true;
    savedLayout=savedWorkspace=savedGroupLayout=null;
    renderSavedLayout();
  },
  open:async (configuration,{startupTyping}={})=>{
    // Automatic startup has no initiating control. The user may already
    // have selected a field before the native startup claim returned.
    await openShell({configuration,startupTyping,fromStartup:true});
    if(owner&&!startupWelcomeConsumed&&!startupSettings?.safeMode&&welcomeOnStartupEnabled()&&
        usesBlockPrompt(configuration?.presentation)&&sshSession===null&&localTabEpochs.size<=1){
      startupWelcomeSession=owner.session;
      syncStartupWelcome();
    }else{
      dismissStartupWelcome();
    }
    return!!owner;
  },
  hasLayout:()=>!!(savedLayout||savedWorkspace||savedGroupLayout||retainedLayoutBlocked||protectSavedLayout||localTabEpochs.size),
  preference:()=>readPreference('aether.startup')??'auto',
  configure:(settings,navigationOptions)=>{
    startupSettings=settings;
    document.querySelector('#settings-ai').disabled=!invoke||settings.safeMode;
    remoteHosts.setSafeMode(settings.safeMode);
    changeDefault(settings.preference);
    workbench.start(settings.workspace,navigationOptions);
    commandPalette.refreshAvailability();
  },
  report:message=>{status.textContent=message;},
})).finally(()=>emptyTerminal.removeAttribute('data-startup-pending'));

sidebarTabs=installSidebarTabs(document,openTerminalPicker,paneGroups.groupOf);
const gitOwner=()=>invoke&&localView()&&!startupSettings?.safeMode&&!remoteShellTabs.has(epoch)&&!privatePane(activePaneKey())?owner:null;
gitReview=installGitReview(document,{invoke,getOwner:gitOwner,focusTerminal,holdKey});
installPaneGit(document, {
  invoke,
  getOwner:gitOwner,
  onActive:(attachment,row)=>gitReview.directory(attachment,row),
  getPanes:()=>[
    {id:'active-pane',epoch},
    ...(nestedIsVisible()||tripleIsVisible()?passiveTargets.flatMap((target,index)=>workspacePaneKeys.remoteKey(target?.epoch)?[]:[{id:`preview-pane-${index+1}`,epoch:target?.epoch}]):
      observerTarget()?[{id:'peer-pane',epoch:observerTarget().epoch}]:[]),
  ],
});

layoutDirectories=installLayoutDirectories({invoke,getOwner:()=>localView(),
  getTabs:()=>[...localTabOwners].filter(([number])=>!remoteShellTabs.has(number)).map(([epoch,owner])=>({epoch,session:owner.session})),
  onDirectories:rows=>{
    let changed=false,titlesChanged=false;
    for(const row of rows){
      if(localTabOwners.get(row.epoch)?.session!==row.session)continue;
      if(localTabTitles.get(row.epoch)!==row.title){
        localTabTitles.set(row.epoch,row.title);
        titlesChanged=true;
      }
      if(row.cwd!==null&&localTabDirectories.get(row.epoch)!==row.cwd){
        localTabDirectories.set(row.epoch,row.cwd);
        changed=true;
      }
    }
    if(changed||titlesChanged)renderLocalTabs();
    if(changed&&!protectSavedLayout)persistLocalLayout(false);
  },
});
installTerminalNotifications(document, invoke);
const sshClipboardView=()=>owner&&owner.session===sshSession?activeSshView:null;
terminalClipboard=installTerminalClipboard(document,{invoke,
  getOwner:()=>sshClipboardView()?owner:remoteShellTabs.has(epoch)?null:localView(),getSshView:sshClipboardView,
  canWrite:()=>!terminalPanel.hidden&&!changingTab&&!recovery&&!switchingSshView&&writableOrSending(),
});
if(invoke)terminalFiles=installSshFiles(document,invoke,{canLaunchFolder:()=>sshSession===null&&!remoteShellTabs.has(epoch),getTerminal:()=>{
  if(terminalPanel.hidden||switchingSshView||changingTab||recovery||restoringLocalLayout)return null;
  const local=localView();
  if(local)return remoteShellTabs.has(local.epoch)?null:{owner:local,location:'local'};
  return sshClipboardView()?{owner,location:'ssh'}:null;
}});


function saveCurrentWorkspace(local,epochs,complete,writeLocal){
  if(!complete&&savedGroupLayout)return false;
  const viewIds=new Map();
  const views=epochs.map((number,localIndex)=>{
    if(!workspaceLocalIds.has(number))workspaceLocalIds.set(number,newWorkspaceId());
    const id=workspaceLocalIds.get(number);viewIds.set(number,id);
    return {id,kind:'local',localIndex};
  });
  for(const record of sshTabsById.values()){
    // An unconfirmed open must never replace the last reconnectable checkpoint.
    if(!record.catalogId)return false;
    const id=record.workspaceId;viewIds.set(workspacePaneKeys.remote(record.id),id);
    views.push({id,kind:'ssh',catalogId:record.catalogId});
  }
  const runtimeGroups=paneGroups.list(),activeGroup=paneGroups.active();
  if(runtimeGroups.some(group=>group.panes.some(key=>!viewIds.has(key))))return false;
  const groups=runtimeGroups.map(group=>({id:group.id,active:viewIds.get(group.selected),tree:encodeWorkspaceTree(group.tree,viewIds),metadata:group.metadata,
    ...(group.layout.kind==='single'?{}:{mode:group.layout.kind})}));
  if(runtimeGroups.reduce((count,group)=>count+group.panes.length,0)!==views.length)return false;
  let legacy=null;
  if(sshTabsById.size){
    const active=viewIds.get(activeGroup?.selected)??views[0]?.id;
    const mixedGroups=runtimeGroups.filter(group=>group.panes.length>1&&mixedTree(group.tree,workspacePaneKeys));
    const mixed=mixedGroups.find(group=>group.id===displayedPaneGroup)??mixedGroups[0];
    legacy={version:1,local,views,order:views.map(view=>view.id),active,...(mixed?{tree:encodeWorkspaceTree(mixed.tree,viewIds)}:{})};
  }
  const next=views.length?{version:2,local,views,groups,activeGroup:activeGroup?.id}:null;
  const mirror=legacy?{...legacy,local:compatibleLocalPresentation(local)}:null;
  if(!writeWorkspaceTabGroupCheckpoint(()=>writeLocal()&&saveMixedWorkspaceLayout(mirror)&&
      (!complete||saveWorkspaceTabGroups(next))))return false;
  savedWorkspace=legacy;
  if(complete)savedGroupLayout=next;
  return true;
}
async function restoreWorkspace(checkpoint){
  if(restoreLayout.disabled||owner||localTabEpochs.size||mixedRestoreInProgress)return;
  const grouped=checkpoint.version===2;
  const hasSsh=checkpoint.views.some(view=>view.kind==='ssh');
  if(!grouped&&!hasSsh){
    savedLayout=checkpoint.local;
    return restoreLocalSavedLayout();
  }
  mixedRestoreInProgress={focusSource:document.activeElement};protectSavedLayout=true;
  restoringPrivateTitles=grouped&&checkpoint.groups.some(group=>group.metadata?.privateTitle===true);
  let complete=false;
  const runtimeViews=new Map();
  for(const view of checkpoint.views)if(view.kind==='ssh'){
    const record=rememberSshView(view.id,'Saved SSH shell',null,view.catalogId);
    if(record){record.disconnected=true;record.button.textContent='Saved SSH terminal · Disconnected';}
  }
  try{
    if(checkpoint.local){
      savedLayout=checkpoint.local;
      if(!await restoreLocalSavedLayout())return;
      // Local restore clears its own protection after success. Keep the mixed
      // checkpoint protected until every native remote receipt is confirmed.
      protectSavedLayout=true;
      const epochs=orderedLocalTabs();
      for(const view of checkpoint.views)if(view.kind==='local'){
        const key=epochs[view.localIndex];workspaceLocalIds.set(key,view.id);runtimeViews.set(view.id,key);
      }
    }
    for(const viewId of grouped?checkpoint.views.map(view=>view.id):checkpoint.order){
      const view=checkpoint.views.find(item=>item.id===viewId);
      if(view.kind!=='ssh')continue;
      try{
        await parkCurrentTerminalView();
        const receipt=await invoke('ssh_terminal',{action:{operation:'restore_view',id:view.catalogId}});
        if(!receipt?.response||receipt.error)throw Error(receipt?.error??'SSH restore was not confirmed.');
        // Native restore_saved always provides a read-only snapshot. Acknowledge
        // it using the established snapshot path before presenting the view.
        const attachment=acceptOwner(receipt.response.owner);
        const record=rememberSshView(receipt.view_id,receipt.destination??'Saved SSH shell',attachment,view.catalogId);
        if(!record)throw Error('Invalid saved SSH view identity.');
        record.workspaceId=view.id;
        await showManagedSsh({...receipt.response,input_allowed:false},receipt.view_id,record.destination,{returned:true,catalogId:view.catalogId,restored:true});
        if(view.id!==receipt.view_id)removeSshView(view.id);
        record.disconnected=false;
        runtimeViews.set(view.id,workspacePaneKeys.remote(receipt.view_id));
      }catch(error){
        const record=rememberSshView(view.id,'Saved SSH shell',null,view.catalogId);
        if(record){record.disconnected=true;record.button.textContent='Saved SSH terminal · Disconnected';}
        throw error;
      }
    }
    const selectedGroup=grouped?checkpoint.groups.find(group=>group.id===checkpoint.activeGroup):null;
    const selectedPane=runtimeViews.get(selectedGroup?.active??checkpoint.active);
    if(activePaneKey()!==selectedPane){
      await parkCurrentTerminalView();
      const id=workspacePaneKeys.view(selectedPane);
      if(id)await reopenSshTab(sshTabsById.get(id));
      else await focusLocalView(selectedPane);
    }
    if(grouped){
      for(const group of checkpoint.groups)paneGroups.restore({id:group.id,tree:decodeWorkspaceTree(group.tree,runtimeViews),
        selected:runtimeViews.get(group.active),metadata:group.metadata,...(group.mode?{shares:{mode:group.mode}}:{})});
      restoringPrivateTitles=false;
    }else if(checkpoint.tree){
      const tree=decodeWorkspaceTree(checkpoint.tree,runtimeViews),keys=paneRectangles(tree);
      if(keys?.size>1)paneGroups.adopt(tree,{selected:keys.has(selectedPane)?selectedPane:keys.keys().next().value,shares:{mode:'nested'}});
    }
    showPaneGroup(selectedPane,true);renderSplit();
    if(localStream)await syncObserver(localStream);
    if(!owner||activePaneKey()!==selectedPane)throw Error('The saved active pane could not be confirmed.');
    complete=true;
    if(hasSsh)status.textContent='Restored saved workspace. SSH terminals are read only.';
  }catch(error){status.textContent=`Workspace restore incomplete. ${String(error?.message??error)} The previous checkpoint is retained.`;}
  finally{
    if(restoringPrivateTitles){
      // A partial load has no final group-to-pane map. Keep its temporary
      // titles masked while retaining the complete checkpoint for recovery.
      for(const group of paneGroups.list())paneGroups.setMetadata(group.id,{privateTitle:true});
      restoringPrivateTitles=false;
    }
    mixedRestoreInProgress=null;protectSavedLayout=!complete;
    if(complete)recordLocalLayout();
    renderLocalTabs();renderSavedLayout();
  }
}


function selectWorkspacePane(key,{layoutMove=false,afterClose=false}={}){
  const binding=paneBinding(key);
  if(!binding)return;
  if(binding.viewId)return selectSshTab(sshTabsById.get(binding.viewId),{layoutMove,afterClose});
  return sshSession!==null?inSshSwitch(()=>focusLocalView(key,{layoutMove}),{layoutMove}):startLocalTab(key,{focusTerminal:true,layoutMove,afterClose});
}
function renderMixedPaneChoices(){
  const select=document.querySelector('#split-pane-source');
  if(!select)return;
  const selected=select.value,visible=paneRectangles(currentPaneTree());
  const choices=[...orderedLocalTabs(),...[...sshTabsById.keys()].map(id=>workspacePaneKeys.remote(id))]
    .filter(key=>!visible?.has(key)&&paneBinding(key));
  select.replaceChildren(...choices.map(key=>{const option=document.createElement('option');option.value=String(key);option.textContent=paneBinding(key).label;return option;}));
  if(choices.includes(Number(selected)))select.value=selected;
  select.disabled=!owner||!choices.length||!canSwitchSshView();
  for(const id of ['#split-tab-columns','#split-tab-rows'])document.querySelector(id).disabled=select.disabled;
}
async function splitWorkspaceTab(arrangement){
  const select=document.querySelector('#split-pane-source'),added=Number(select.value);
  if(select.disabled||!paneBinding(added)||localTabInputPending())return;
  const tree=currentPaneTree(),active=activePaneKey();
  if(privatePane(added)&&!privatePane(active)){
    status.textContent='Hide title details on this tab to add a private pane.';return;
  }
  const next=splitPaneTree(tree,active,added,arrangement);
  if(!next)return;
  nestedTree=next;splitEnabled=false;splitEpochs=[];tripleEpochs=[];splitLayout=allocateLayoutToken();
  renderSplit();if(localStream)await syncObserver(localStream);commitPaneLayout();
}
document.querySelector('#split-tab-columns').addEventListener('click',()=>splitWorkspaceTab('columns'));
document.querySelector('#split-tab-rows').addEventListener('click',()=>splitWorkspaceTab('rows'));


function requestMixedFit(){
  if(!isMixedTree()||!nestedIsVisible()||maximizedPane||changingTab||switchingSshView)return;
  for(const binding of mixedBindings){
    const index=passivePanes.findIndex(pane=>pane.canvas===binding.canvas);
    const view=index>=0?document.querySelector(`#preview-pane-${index+1} .viewport`):null;
    const size=view&&viewportDimensions(view,globalThis.getComputedStyle?.(view));
    if(!size||binding.resizeFailed||binding.size?.rows===size.rows&&binding.size?.cols===size.cols)continue;
    if(!binding.resizeQueue)binding.resizeQueue=resizeQueue({
      getEpoch:()=>mixedBindings.includes(binding)&&isMixedTree()&&!binding.resizeFailed?binding:null,
      invoke:async(_,{rows,cols})=>{
        const sequence=allocateLayoutToken();
        const args={owner:binding.owner,layout:binding.layout,sequence,rows,cols};
        const receipt=binding.viewId?await invoke('ssh_terminal',{action:{operation:'resize_view',view_id:binding.viewId,...args}}):
          await invoke('resize_local_pane',{...args,windowPixels:windowPixels(rows,cols)});
        if(!mixedBindings.includes(binding))return;
        if(receipt?.layout!==binding.layout||receipt.sequence!==sequence||receipt.owner?.session!==binding.owner.session||
           receipt.owner.epoch!==binding.owner.epoch||receipt.owner.generation!==binding.owner.generation||
           binding.viewId&&receipt.view_id!==binding.viewId||receipt.resized!==true)throw Error('Pane resize receipt changed.');
      },
      onDone:()=>{},
      onError:error=>{binding.resizeFailed=true;status.textContent=`Pane size unavailable: ${String(error?.message??error)}`;},
    });
    binding.size=size;void binding.resizeQueue.request(size.rows,size.cols);
  }
}
