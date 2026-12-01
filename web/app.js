import {imeCaretGeometry} from './ime-geometry.js';
import {installTerminalCloseReview} from './terminal-close-review.js';
import {mixedPaneKeys,mixedTree,passiveMixedFrames} from './mixed-pane-layout.js';
import {readMixedWorkspaceLayout,saveMixedWorkspaceLayout} from './mixed-workspace-layout.js';
import {installLayoutDirectories} from './layout-directories.js';
import {installTerminalClipboard} from './terminal-clipboard.js';
import {installSshFiles} from './ssh-files.js';
import {initializeStartup} from './startup.js';
import {installCommandHistory} from './command-history.js';
import {installPaneDrag} from './pane-drag.js';
import {installCommandCorrection} from './command-correction.js';
import {installAppearance} from './appearance.js';
import {installTerminalNotifications} from './terminal-notifications.js';
import {installPaneGit} from './pane-git.js';
import {admittedRows,rowCell} from './channel-rows.js';
import { installTerminalKeys, modifierKey } from './terminal-keys.js';
import {paneInputIntent} from './pane-input-intent.js';
import {directionalPaneNeighbor,retainedPaneTree,paneRectangles,mapPaneTree,splitPaneTree,removePaneTree} from './pane-geometry.js';
import {makePassiveSurfaces} from './passive-surfaces.js';
import {installTerminalMouse} from './terminal-mouse.js';
import {installTerminalFocus} from './terminal-focus.js';
import {installToolPanelFocus} from './tool-panel-focus.js';
import {installTerminalCursor} from './terminal-cursor.js';
import {installTerminalSelection} from './terminal-selection.js';
import {installTerminalShell} from './terminal-shell.js';
import {installShortcutSettings} from './shortcut-settings.js';
import {installEvaWorkCard} from './eva-work-card.js';
import {openEvaTaskAttention, openEvaTaskComposer} from './workspace-native.js';
import {validateReloadView,retainedReloadView,saveReloadTicket,takeReloadTicket} from './ssh-reload.js';
import {installFilePreviewPanel} from './file-preview-panel.js';
import {openVim9Snapshot} from './vim9-workbench.js';
import {installPasteReview} from './paste.js';
import {dimensions,resizeQueue,cursorTarget,terminalCellAt,viewportDimensions,windowPixelQueue} from './viewport.js';
import {installHistory} from './history.js';
import {installInlineHistory} from './inline-history.js';
import {installCommandBlocks} from './command-blocks.js';
import {installTerminalChat,validateChatStatus} from './terminal-chat.js';
import {installWorkflows} from './workflows.js';
import {plainLocalTab,readLocalShellLayout,saveLocalShellLayout,readThreePaneLayout,saveThreePaneLayout,validPaneId,MAX_LOCAL_SHELLS,validLocalGeometry,localSplitPair} from './local-layout.js';
import {backingGeometry,acceptFull,acceptUpdate,CELL_HEIGHT,clearPaint,configureTerminalFont,paint,repaintTerminalSurface} from './frames.js'; import {installIme} from './ime.js';
import {acceptChannelFrame,acceptChannelPayload,acceptChannelUpdate,channelCounter,CHANNEL_DENSE_VERSION,decodeLocalChannelEvent,supportsChannelRendition} from './frames-v4.js';
const canvas=document.querySelector('canvas'),status=document.querySelector('#status'),button=document.querySelector('#demo');
const open=document.querySelector('#open'),attach=document.querySelector('#attach'),detach=document.querySelector('#detach'),close=document.querySelector('#close'),input=document.querySelector('#input'),send=document.querySelector('#send');
const openIntegrated=document.querySelector('#open-integrated');
const sshForm=document.querySelector('#ssh-terminal-form'),sshHost=document.querySelector('#ssh-terminal-host'),openSsh=document.querySelector('#open-ssh');
const sshTabs=document.querySelector('#ssh-view-tabs'),sshTabList=document.querySelector('#ssh-view-tab-list');
const newSshTab=document.querySelector('#new-ssh-tab'),returnToLocalView=document.querySelector('#return-to-local-view');
const localTools=document.querySelector('#local-shells'),showLocal=document.querySelector('#manage-local'),localOptions=document.querySelector('#local-shell-options'),localSelection=document.querySelector('#local-shell-selection'),attachLocal=document.querySelector('#attach-selected-local'),openSecond=document.querySelector('#open-second-local');
const tabs=document.querySelector('#local-tabs'),tabList=document.querySelector('#local-tab-list'),newTab=document.querySelector('#new-local-tab'),retryTab=document.querySelector('#retry-local-tab');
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
function orderedLocalTabs(){
  return [...localTabEpochs].sort((a,b)=>Number(!!localTabMetadata.get(b)?.pinned)-Number(!!localTabMetadata.get(a)?.pinned));
}
const localTabOwners=new Map();
const localShellKinds=new Map();
const localPaneIds=new Map();
const localTabGeometry=new Map();
const localTabDirectories=new Map();
let layoutDirectories=null,lastLocalEpoch=null;
let changingTab=null,restoringLocalLayout=false;
let mouseView=null,hoveredLinkPoint=null;
let state=null,epoch=null,owner=null,timer=null,polling=null,generation=0,transport=0,recovery=null;
let sshSession=null,sshInputSuspended=false,detachedLocal=null,sshReloadNeeded=false,retainedLayoutBlocked=false;
const sshTabsById=new Map();
let activeSshView=null,switchingSshView=false,pendingTerminalClose=null,terminalCloseReview=null;
let sshFocusOwner=null,sshMouseOwner=null,sshKeyboardOwner=null,sshHistoryOwner=null;
let sshPoll=null;
const showSavedSsh=document.querySelector('#show-saved-ssh'),savedSshPanel=document.querySelector('#saved-ssh');
const savedSshSelect=document.querySelector('#saved-ssh-shell'),resumeSavedSsh=document.querySelector('#resume-saved-ssh'),forgetSavedSsh=document.querySelector('#forget-saved-ssh');
let savedSshShells=[],savedSshRequest=0;
let localStream=null,localTransport='channel',localInputSuspended=false,localFrameRecovery=false;
let dividerDrag=null;
let maximizedPane=null;
let splitEnabled=false,splitEpochs=[],splitLayout=1,layoutSerial=1,settingSplit=false,peerState=null;
let tripleEpochs=[],passiveTargets=[null,null],nestedTree=null;
const workspacePaneKeys=mixedPaneKeys();
const activePaneKey=()=>activeSshView?workspacePaneKeys.remote(activeSshView):epoch;
const isMixedTree=()=>mixedTree(nestedTree,workspacePaneKeys);
function paneBinding(key){
  const viewId=workspacePaneKeys.view(key);
  if(viewId){const record=sshTabsById.get(viewId);return record?.attachment?{key,viewId,owner:record.attachment,label:record.destination}:null;}
  const attachment=localTabOwners.get(key);
  return attachment?{key,owner:attachment,label:`Shell ${key}`}:null;
}
const mixedFrames=passiveMixedFrames({
  onError:(error,binding)=>{if(!binding.reportedError){binding.reportedError=true;status.textContent=`Pane output unavailable: ${String(error?.message??error)}`;}},
  request:binding=>binding.viewId?invoke('ssh_terminal',{action:{operation:'observe_view',view_id:binding.viewId,owner:binding.owner,layout:binding.layout}}):
    invoke('observe_local_pane',{owner:binding.owner,layout:binding.layout}),
  accept(reply,binding){
    if(reply?.layout!==binding.layout||reply.owner?.session!==binding.owner.session||
       reply.owner.epoch!==binding.owner.epoch||reply.owner.generation!==binding.owner.generation||
       binding.viewId&&reply.view_id!==binding.viewId||!reply.frame)return null;
    const frame=acceptFull(null,reply.frame,binding.owner);
    if(!binding.viewId)rememberLocalGeometry(frame);
    return frame;
  },
  paint:(canvas,frame)=>{paint(canvas,frame);canvas.dataset.geometry=`${frame.cols}x${frame.rows.length}`;},
  clear:canvas=>{clearPaint(canvas);delete canvas.dataset.geometry;},
});
let mixedFrameTimer=null,mixedBindings=[];

function allocateLayoutToken(){
  if(layoutSerial===0xffffffff)throw new Error('Terminal layout tokens exhausted');
  return ++layoutSerial;
}
const passiveSurfaces=makePassiveSurfaces({
  allocate:allocateLayoutToken,
  clear(surface){clearPaint(surface);delete surface.dataset.geometry;},
  paint(surface,frame){
    paint(surface,frame);
    surface.dataset.geometry=`${frame.cols}x${frame.rows.length}`;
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
const selectionOverlay = document.querySelector('#terminal-selection');
const copySelection = document.querySelector('#copy-selection');
let liveFramePaintDepth=0;
const liveSelection = selectionOverlay && typeof canvas.setPointerCapture === 'function'
  ? installTerminalSelection({
    canvas, overlay: selectionOverlay, document,
    joinWrappedRows: frame => frame.session !== sshSession,
    onFrame(frame) {
      if (frame) paintTerminalFrame(frame);
      else {terminalCursor.clear();clearPaint(canvas);}
      // Stream callers describe after committing their frame/owner. Direct
      // selection gestures still refresh the newly visible frozen frame here.
      if(!liveFramePaintDepth)describeCursor(frame);
    },
    onSelection(available) { if (copySelection) copySelection.disabled = !available; },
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
const historyCanvas=document.createElement('canvas');
historyCanvas.setAttribute('aria-label','Codex terminal history');
Object.assign(historyCanvas.style,{position:'absolute',top:'0',left:'0',zIndex:'1'});
canvas.parentElement?.append(historyCanvas);
const inlineHistory=installInlineHistory({
  canvas:historyCanvas,viewport:document.querySelector('#active-pane .viewport'),
  getOwner:()=>changingTab||recovery?null:owner,getFrame:visibleLiveFrame,
  fetchHistory:(attachment,options)=>invokeAttached('history_shell',{epoch:attachment.epoch,...options},attachment),
  focus:()=>imeInput.focus(),
});
const filePreview=installFilePreviewPanel(document,{getFrame:visibleLiveFrame,getEpoch:()=>changingTab?null:epoch,getSession:()=>changingTab?null:owner?.session,
  getOwner:()=>!changingTab&&!recovery&&owner?JSON.stringify([owner.session,owner.epoch,owner.generation]):null,isLocalTerminal:()=>!sshSession,
  historySurfaces:[{canvas:historyCanvas,hit:event=>inlineHistory.previewPoint(event)},
    {canvas:document.querySelector('#history-canvas'),hit:event=>history.previewPoint(event)}],
  inactiveSurface:{canvas:peerCanvas,hit:peerPreviewPoint,activate:selectPeer},
  openInVim:typeof openVim9Snapshot==='function'?openVim9Snapshot:null,
  restoreTerminalFocus:()=>{
    if(terminalPanel.hidden||input.disabled||restoringLocalLayout||ime.isComposing())return false;
    imeInput.focus({preventScroll:true});
    return document.activeElement===imeInput;
  }});
function matchesMouseCanvas(mouse) {
  return !mouse.pixels || (canvas.width === mouse.pixels.width && canvas.height === mouse.pixels.height);
}
const terminalMouse = typeof canvas.setPointerCapture === 'function'
  ? installTerminalMouse({
    canvas,
    getFrame() {
      if (input.disabled || changingTab || recovery || inlineHistory.active() || !canReportMouse(owner) ||
          mouseView?.owner !== owner || !matchesMouseCanvas(mouseView.mouse)) return null;
      const frame = visibleLiveFrame();
      if (!frame || frame.session !== owner.session || frame.epoch !== owner.epoch ||
          String(frame.revision) !== mouseView.mouse.revision ||
          String(frame.layout) !== mouseView.mouse.layout) return null;
      return {...frame, mouse: mouseView.mouse, attachment: owner};
    },
    canRelease(frame) {
      return !input.disabled && !changingTab && !recovery &&
        canReportMouse(owner) && frame.attachment === owner && matchesMouseCanvas(frame.mouse);
    },
    send: report => enqueueLogical('mouse_shell', {report}),
    focus: () => imeInput.focus({preventScroll:true}),
  })
  : null;
const terminalChatSend=document.querySelector('#terminal-chat-send');
const inputOwner=()=>!input.disabled?owner:null;
function refreshTerminalControls(){terminalChat.updateOwner();workflows.updateOwner();commandHistory.updateOwner();}
function sendTerminalText(text,attachment){
  if(attachment!==owner)return;
  if(text.length>4096||new TextEncoder().encode(text).length>4096){
    status.textContent='Committed text exceeds 4096-byte limit; nothing sent.';return;
  }
  enqueueLogical('text_shell',{text});
}
const terminalKeys=installTerminalKeys({
  getOwner:()=>keyboardView()===inputOwner()?inputOwner():null,
  send:(event,receipt,permit)=>enqueueLogical('key_event_shell',{event},receipt,permit),
  sendText:sendTerminalText,
});
const ime=installIme(imeInput,{getEpoch:inputOwner,
canCommit:()=>!document.hidden&&(document.activeElement??imeInput)===imeInput,
afterEnd:callback=>{
  const flush=()=>{callback();refreshTerminalControls();};
  if(typeof requestAnimationFrame==='function')requestAnimationFrame(flush);else flush();
},preedit:text=>{
  terminalPreedit.textContent=text;terminalPreedit.hidden=text==='';
  if(ime.isComposing())refreshImeGeometry();else retireImeGeometry();
  void Promise.resolve().then(refreshTerminalControls);
},onCompose:terminalKeys.clearText,typed:terminalKeys.text,commit:sendTerminalText});
// Linux asks for a fresh, owner-bound read on its UI loop; there is no
// frontend command accepting arbitrary native cursor coordinates.
let imeGeometryRequest=0,imeGeometryPending=false,imeGeometryActiveOwner=null,imeGeometryFlight=false,imeGeometryAgain=false;
globalThis.__aetherTerminalImeGeometry=()=>imeCaretGeometry({document,element:imeInput,
  owner:inputOwner(),layout:visibleLiveFrame()?.layout,composing:ime.isComposing()&&ime.compositionOwner()===inputOwner(),request:imeGeometryRequest});
function refreshImeGeometry(){
  if(!invoke || !ime.isComposing() || ime.compositionOwner()!==inputOwner() || document.hidden || document.activeElement!==imeInput || !inputOwner())return;
  if(imeGeometryFlight){imeGeometryAgain=true;return;}
  if(imeGeometryPending)return;
  imeGeometryPending=true;
  const flush=()=>{imeGeometryPending=false;const attachment=inputOwner();
    if(!attachment || !ime.isComposing() || ime.compositionOwner()!==attachment || document.hidden || document.activeElement!==imeInput)return;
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
globalThis.addEventListener?.('resize',refreshImeGeometry);
document.addEventListener?.('scroll',refreshImeGeometry,true);
// WebKit can emit compositionend with the uncommitted preedit while the
// browser moves focus, before the text element receives its blur event.
document.addEventListener?.('pointerdown',event=>{
  if(event.target===terminalChatSend){event.preventDefault();return;}
  if(event.target!==imeInput&&event.target!==canvas&&ime.isComposing())ime.reset();
},true);
terminalChatSend.addEventListener('mousedown',event=>event.preventDefault());
document.addEventListener?.('keydown',event=>{
  if(event.key==='Tab'&&!event.isComposing&&event.keyCode!==229&&ime.isComposing())ime.reset();
},true);
globalThis.addEventListener?.('blur',()=>{ime.reset();terminalKeys.reset();paneIntent.cancel();});
imeInput.addEventListener('blur',terminalKeys.reset);
canvas.addEventListener('blur',terminalKeys.reset);
document.addEventListener?.('visibilitychange',()=>{if(document.hidden){terminalKeys.reset();paneIntent.cancel();}});
canvas.addEventListener('click',event=>{if(!event.defaultPrevented&&!event.ctrlKey)imeInput.focus();});
const resize=document.querySelector('#resize');
const invoke=globalThis.__TAURI__?.core?.invoke;
const Channel=globalThis.__TAURI__?.core?.Channel;
function windowPixelOwner() {
  return sshSession === null && !changingTab && !recovery && !keyQueue.locked ? owner : null;
}
const reportWindowPixels = windowPixelQueue({
  getOwner: windowPixelOwner,
  update: (attachment, geometry) => invoke('set_shell_window_pixels', {owner:attachment, ...geometry}),
});
const terminalCursor=installTerminalCursor({canvas,layer:document.querySelector('#terminal-cursor'),paint});
let lastPaintScale = null;
function reportPaintedWindowPixels(frame) {
  const active = windowPixelOwner();
  if (!invoke || !frame || !active ||
      frame.session !== active.session || frame.epoch !== active.epoch) return;
  if (canvas.width > 0 && canvas.height > 0) {
    reportWindowPixels(active, String(frame.layout), frame.rows.length, frame.cols, canvas.width, canvas.height);
  }
}
function paintTerminalFrame(frame) {
  lastPaintScale = globalThis.devicePixelRatio || 1;
  terminalCursor.paint(frame,lastPaintScale);
  reportPaintedWindowPixels(frame);
}
function windowPixels(rows, cols) {
  const {width, height} = backingGeometry(rows, cols);
  return {width, height};
}
// The local owner opens a 24 by 80 grid before any viewport fitting.
function initialWindowPixels() { return windowPixels(24, 80); }


const channelSnapshots=()=>typeof Channel==='function'?{frameVersion:CHANNEL_DENSE_VERSION}:{};
const acceptAttachedSnapshot=(frame,attachment,options)=>options.frameVersion
  ?acceptChannelFrame(null,frame,{...attachment,frameVersion:options.frameVersion},true):acceptFull(null,frame,attachment);
let savedWorkspace=invoke?readMixedWorkspaceLayout():null,mixedRestoreInProgress=false;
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
    [...localTabEpochs].every(value=>localTabOwners.has(value)&&localTabGeometry.has(value));
}
function canSaveRecoveredTriple(){
  return tripleIsVisible()&&localStream?.ready&&localStream.owner===owner&&!localStream.adjusting&&
    sameObservers(localStream.observers,desiredObservers());
}
function renderSavedLayout(){
  saveRecoveredLayout.hidden=!protectSavedLayout||!owner||sshSession!==null;
  saveRecoveredLayout.disabled=!canSaveRecoveredLayout();
  restoreLayout.hidden=retainedLayoutBlocked||!(savedLayout||savedWorkspace)||owner!==null||sshSession!==null||localTabEpochs.size>0;
  restoreLayout.disabled=retainedLayoutBlocked||open.disabled||restoringLocalLayout;
}
function renderTerminalStage(){
  if(inPlaceHistory&&(historyOrigin!==owner||changingTab||recovery))closeHistory(false);
  const phase=owner?(keyQueue.locked?'read-only':'live'):state?'preview':'idle';
  sessionIndicator.dataset.state=phase;
  const title=phase==='idle'?'No session':phase==='preview'?'Frame preview':
    (owner.session===sshSession?'SSH':'Local')+(phase==='read-only'?' · Read only':' · Live');
  if(sessionState.textContent!==title)sessionState.textContent=title;
  emptyTerminal.hidden=!!(owner||state||changingTab);
  canvas.tabIndex=emptyTerminal.hidden?0:-1;
  open.hidden=!!owner||!!changingTab;
  newTab.hidden=newJshTab.hidden=!owner||sshSession!==null;
  recoverButton.disabled=!owner||!!changingTab||!!recovery;
  const size=state?`${state.cols} × ${state.rows.length}`:'';
  if(terminalSize.textContent!==size)terminalSize.textContent=size;
  renderSshTabs();
}
function focusTerminal(){
  if(terminalPanel.hidden)return;
  document.body.scrollTop=0;
  (emptyTerminal.hidden?(input.disabled?canvas:imeInput):open).focus({preventScroll:true});
}
function rememberLocalGeometry(frame){
  layoutDirectories?.request();
  if(!frame||!localTabEpochs.has(frame.epoch)||localTabOwners.get(frame.epoch)?.session!==frame.session)return;
  const geometry={cols:frame.cols,rows:frame.rows.length};
  if(!validLocalGeometry(geometry))return;
  const old=localTabGeometry.get(frame.epoch);
  if(old?.rows===geometry.rows&&old?.cols===geometry.cols)return;
  localTabGeometry.set(frame.epoch,geometry);recordLocalLayout();
}
function updateSplitPair(previous=null){
  if(nestedTree){
    for(const number of paneRectangles(nestedTree)?.keys()??[])if(!paneBinding(number))nestedTree=removePaneTree(nestedTree,number);
    const visible=paneRectangles(nestedTree);
    if(!isMixedTree()&&visible&&epoch!==null&&!visible.has(epoch)&&visible.has(previous))nestedTree=mapPaneTree(nestedTree,value=>value===previous?epoch:value);
    if((paneRectangles(nestedTree)?.size??0)<2)nestedTree=null;
  }
  if(tripleEpochs.length){
    if(!tripleEpochs.every(value=>localTabEpochs.has(value)))tripleEpochs=[];
    else if(localTabEpochs.has(epoch)&&!tripleEpochs.includes(epoch)){
      const slot=tripleEpochs.indexOf(previous);
      if(slot<0)tripleEpochs=[];
      else tripleEpochs=tripleEpochs.map((value,index)=>index===slot?epoch:value);
    }
  }
  if(splitEnabled)splitEpochs=localSplitPair(orderedLocalTabs(),epoch,splitEpochs,previous);
}
function recordLocalLayout(){
  layoutDirectories?.request();
  if(protectSavedLayout){renderSavedLayout();return;}
  persistLocalLayout(false);
}
function persistLocalLayout(deliberate){
  if(restoringLocalLayout||mixedRestoreInProgress||changingTab||settingSplit)return false;
  if([...sshTabsById.values()].some(record=>!record.catalogId))return false;
  const epochs=orderedLocalTabs();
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
    if(!saveThreePaneLayout(preview))return false;
    savedLayout=preview;
    if(deliberate)protectSavedLayout=false;
    renderSavedLayout();return true;
  }
  const stored=saveLocalShellLayout(next)&&(!threePanePreview||saveThreePaneLayout(null));
  if(deliberate&&!stored)return false;
  savedLayout=next;
  if(stored)saveCurrentWorkspace(next,epochs);
  if(deliberate)protectSavedLayout=false;
  renderSavedLayout();
  return stored;
}
saveRecoveredLayout.addEventListener('click',()=>{
  if(!canSaveRecoveredLayout())return;
  status.textContent=persistLocalLayout(true)?'Saved current shell tabs.':'Could not save current tabs. The previous layout is retained.';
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
function renderNested(){
  const visible=nestedIsVisible();
  panes.dataset.nested=visible?'true':'';
  if(!visible){
    mixedFrames.clear();mixedBindings=[];clearInterval(mixedFrameTimer);mixedFrameTimer=null;
    if(nestedTree)for(const {section} of passivePanes)section.hidden=true;
    for(const section of [activePane,...passivePanes.map(pane=>pane.section)]){
      for(const name of ['--pane-x','--pane-y','--pane-width','--pane-height'])section.style.setProperty(name,'');
    }
    return;
  }
  const rectangles=paneRectangles(nestedTree), peers=[...rectangles.keys()].filter(value=>value!==activePaneKey());
  const place=(section,value)=>{
    const rect=rectangles.get(value);
    section.style.setProperty('--pane-x',`${rect.x*100}%`);section.style.setProperty('--pane-y',`${rect.y*100}%`);
    section.style.setProperty('--pane-width',`${rect.width*100}%`);section.style.setProperty('--pane-height',`${rect.height*100}%`);
  };
  place(activePane,activePaneKey());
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
    if(value!==undefined){place(section,value);focus.textContent=`Focus ${paneBinding(value)?.label??'Disconnected pane'}`;}
  });
  peerPane.hidden=true;
  renderPaneMaximize(true);
  for(const control of [splitStackControl,paneDivider,stackDivider])control.hidden=true;
  const branch=focusedPaneBranch();
  splitBalanceControl.hidden=!branch||!!maximizedPane;splitBalance.disabled=splitBalanceControl.hidden||splitToggle.disabled;
  if(branch){splitBalanceLabel.textContent=branch.arrangement==='columns'?'Left sibling width':'Top sibling height';splitBalance.value=String(branch.share/10);}
}
function tripleIsVisible(){
  return threePanePreview&&!!owner&&sshSession===null&&localTransport==='channel'&&tripleEpochs.length===3&&
    tripleEpochs.includes(epoch)&&tripleEpochs.every(value=>localTabOwners.has(value));
}
function knownLocalEpochs(){
  return [...localTabEpochs].filter(value=>localTabOwners.has(value)).sort((a,b)=>a-b);
}
function renderTriple(disabled){
  const visible=tripleIsVisible();
  if(nestedTree){tripleToggle.hidden=true;return;}
  tripleToggle.hidden=!threePanePreview||sshSession!==null||knownLocalEpochs().length<3;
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
    if(peer)focus.textContent=`Focus Shell ${peer.value}`;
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
function togglePaneMaximize(){
  if(maximizePane.disabled||maximizePane.hidden)return;
  // The live tree and passive observers stay in place. Changing the
  // writer or replacing the layout automatically leaves the zoomed view.
  maximizedPane=maximizedPane?null:{owner,layout:splitLayout};
  renderSplit();
  commandPalette.refreshAvailability();
}
maximizePane.addEventListener('click',togglePaneMaximize);
function renderSplit(){
  renderMixedPaneChoices();
  const target=observerTarget();
  splitToggle.disabled=!owner||sshSession!==null&&!isMixedTree()||!!changingTab||!!recovery||restoringLocalLayout||settingSplit;
  for(const id of ['#split-focused-columns','#split-focused-rows'])document.querySelector(id).disabled=splitToggle.disabled;
  if(!isMixedTree())renderTriple(splitToggle.disabled);
  splitToggle.setAttribute('aria-pressed',String(!!target||tripleIsVisible()||nestedIsVisible()));
  splitToggle.textContent=(target||tripleIsVisible()||nestedIsVisible())?'Single pane':'Split';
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
  const heading=document.querySelector('#active-pane-heading');
  heading.hidden=!owner||!(target||triple||nestedIsVisible());heading.disabled=splitToggle.disabled;
  heading.textContent=owner?(paneBinding(activePaneKey())?.label??`Shell ${epoch}`):'Active shell';heading.dataset.paneDragSource=String(activePaneKey());heading.dataset.paneDragKind='pane';
  focusPeer.dataset.paneDragSource=String(target?.epoch);focusPeer.dataset.paneDragKind='pane';
  passivePanes.forEach(({focus},index)=>{focus.dataset.paneDragSource=String(passiveTargets[index]?.epoch);focus.dataset.paneDragKind='pane';});
  focusPeer.disabled=splitToggle.disabled;
  if(target)focusPeer.textContent=`Focus Shell ${target.epoch}`;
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
  splitBalance.setAttribute('aria-valuetext',rows
    ? `${share}% top, ${100-share}% bottom`
    : `${share}% left, ${100-share}% right`);
  panes.style.setProperty('--first-pane-share',`${share}fr`);
  panes.style.setProperty('--second-pane-share',`${100-share}fr`);
  paneDivider.dataset.axis=rows?'rows':'columns';
  // The grid divides track space after subtracting the 6px gap. Center
  // the handle in that gap, rather than overlaying either terminal.
  panes.style.setProperty('--pane-divider-offset',`calc(${share}% + ${(3-share*0.06).toFixed(2)}px)`);
  if(triple){
    const top=dividerDrag?.key==='rows'?dividerDrag.share:tripleShares.rows;
    panes.style.setProperty('--pane-stack-divider-offset',`calc(${top}% + ${(3-top*0.06).toFixed(2)}px)`);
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
  const triple=tripleIsVisible();
  return !drag.handle.hidden&&owner===drag.owner&&splitLayout===drag.layout&&
    triple===drag.triple&&dividerKey(drag.handle,triple)===drag.key;
}
function finishDivider(event, commit=false){
  const drag=dividerDrag;
  if(!drag||event&&(event.currentTarget!==drag.handle||event.pointerId!==drag.pointerId))return;
  if(commit&&dividerCurrent(drag)){
    const share=dividerShare(event,drag);
    const shares=drag.triple?tripleShares:splitShares;
    if(share!==null&&share!==shares[drag.key]){
      shares[drag.key]=share;
      writePreference(drag.triple?tripleShareKeys[drag.key]:splitShareKey(drag.key),String(share));
    }
  }
  dividerDrag=null;
  delete drag.handle.dataset.dragging;
  if(drag.handle.hasPointerCapture?.(drag.pointerId))drag.handle.releasePointerCapture(drag.pointerId);
  if(!splitBalanceControl.hidden)renderSplitBalance(tripleIsVisible());
}
function dividerShare(event,drag){
  const point=drag.rows?event.clientY:event.clientX;
  return Number.isFinite(point)?Math.min(90,Math.max(10,
    Math.round(drag.initial+(point-drag.origin)*100/drag.span))):null;
}
for(const handle of [paneDivider,stackDivider]){
  handle.addEventListener('pointerdown',event=>{
    if(dividerDrag||handle.hidden||!event.isPrimary||event.button!==0)return;
    const triple=tripleIsVisible(), key=dividerKey(handle,triple);
    const rows=key==='rows'||key==='vertical', box=panes.getBoundingClientRect();
    const span=(rows?box.height:box.width)-6, origin=rows?event.clientY:event.clientX;
    if(!Number.isFinite(origin)||!Number.isFinite(span)||span<=0)return;
    try{handle.setPointerCapture(event.pointerId);}catch{return;}
    event.preventDefault();
    const initial=(triple?tripleShares:splitShares)[key];
    dividerDrag={handle,owner,layout:splitLayout,triple,key,rows,pointerId:event.pointerId,origin,span,initial,share:initial};
    handle.dataset.dragging='true';
  });
  handle.addEventListener('pointermove',event=>{
    const drag=dividerDrag;
    if(!drag||drag.handle!==handle||event.pointerId!==drag.pointerId)return;
    if(!dividerCurrent(drag)){finishDivider(event);return;}
    const share=dividerShare(event,drag);
    if(share!==null&&share!==drag.share){
      drag.share=share;
      renderSplitBalance(drag.triple);
    }
  });
  handle.addEventListener('pointerup',event=>finishDivider(event,true));
  handle.addEventListener('pointercancel',event=>finishDivider(event));
  handle.addEventListener('lostpointercapture',event=>finishDivider(event));
}
globalThis.addEventListener?.('blur',()=>finishDivider());

splitBalance.addEventListener('input',()=>{
  if(nestedIsVisible()){
    const branch=focusedPaneBranch(),share=splitShareValue(splitBalance.value);
    if(branch&&share!==null&&!splitBalance.disabled){branch.share=share*10;renderNested();requestFit();}
    return;
  }
  const triple=tripleIsVisible();
  if(splitBalance.disabled||(!triple&&!observerTarget()))return;
  const share=splitShareValue(splitBalance.value);
  if(share===null)return;
  finishDivider();
  if(triple)tripleShares.columns=share;
  else splitShares[splitAxis]=share;
  renderSplitBalance(triple);
});
splitStackBalance.addEventListener('input',()=>{
  if(splitStackBalance.disabled||!tripleIsVisible())return;
  const share=splitShareValue(splitStackBalance.value);
  if(share===null)return;
  finishDivider();
  tripleShares.rows=share;
  renderSplitBalance(true);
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
});
splitStackBalance.addEventListener('change',()=>{
  if(splitStackBalance.disabled||!tripleIsVisible())return;
  const share=splitShareValue(splitStackBalance.value);
  if(share!==null&&share===tripleShares.rows)writePreference(tripleShareKeys.rows,String(share));
});
let localTabButtons=[];
let terminalClipboard=null;
let terminalFiles=null;
function renderLocalTabs(focusActive=false) {
  terminalCloseReview?.refresh();
  terminalClipboard?.updateOwner();
  terminalFiles?.updateOwner();
  renderTerminalStage();
  renderSavedLayout();
  renderSplit();
  history.updateSearchControls();
  blocks.updateOwner();
  refreshTerminalControls();
  terminalFocus.refresh();
  tabs.hidden=!invoke||sshSession!==null||!localTabEpochs.size||(!owner&&showLocal.disabled&&!changingTab);
  newTab.disabled=newJshTab.disabled=!owner||changingTab!==null||recovery!==null||restoringLocalLayout||localTabEpochs.size>=MAX_LOCAL_SHELLS;
  retryTab.hidden=!changingTab||changingTab.busy||restoringLocalLayout;
  if(tabs.hidden)return;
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
  const disabled=changingTab!==null||recovery!==null||restoringLocalLayout;
  localTabButtons.forEach((tab,index)=>{
    const number=numbers[index],kind=localShellKinds.get(localTabOwners.get(number)?.session);
    const meta=localTabMetadata.get(number)??{};
    const label=`${meta.pinned?'📌 ':''}${meta.marked?'★ ':''}${meta.title||`${kind==='jsh'?'jsh':'Shell'} ${number}`}`;
    if(tab.textContent!==label)tab.textContent=label;
    if(number===epoch){tab.setAttribute('aria-current','true');activeButton=tab;}
    else tab.removeAttribute('aria-current');
    tab.disabled=disabled;
  });
  for(const control of document.querySelectorAll('#local-tab-actions button'))control.disabled=disabled||!owner;
  document.querySelector('#local-tab-duplicate').disabled=disabled||!owner||localTabEpochs.size>=MAX_LOCAL_SHELLS;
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
  peerCanvas.dataset.geometry=`${frame.cols}x${frame.rows.length}`;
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
  const known=knownLocalEpochs();
  if(!stream?.ready||!known.includes(epoch)||known.length<3)return;
  const old=tripleEpochs;
  splitLayout=allocateLayoutToken();
  tripleEpochs=old.length?[]:known.slice(0,3);
  if(tripleEpochs.length&&!tripleEpochs.includes(epoch))tripleEpochs[2]=epoch;
  settingSplit=true;renderSplit();renderSavedLayout();
  try{await syncObserver(stream);}
  catch(error){
    if(owner===attachment&&localStream===stream){
      tripleEpochs=old;splitLayout=allocateLayoutToken();renderSplit();
      stream.observers={multi:!desiredObservers().multi,targets:[null,null]};
      try{await syncObserver(stream);}catch{ /* Output authority is unchanged. */ }
      if(owner===attachment)status.textContent=`Three panes unavailable: ${String(error?.message??error)}`;
    }
  }finally{settingSplit=false;renderSplit();recordLocalLayout();}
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
  if(legacyFirst&&!nestedTree&&!tripleIsVisible()&&!observerTarget())return setSplit(arrangement==='rows'?'vertical':'horizontal');
  if(splitToggle.disabled)return;
  if(localTabInputPending()){
    deferPaneIntent(()=>!splitToggle.disabled,()=>splitFocused(arrangement),
      ()=>{status.textContent='Input is still finishing. Try splitting again.';});
    return;
  }
  if(!localStream?.ready){status.textContent='Splitting requires the live local output stream.';return;}
  const tree=currentPaneTree(),rectangles=paneRectangles(tree),source=owner;
  if(!rectangles||rectangles.size>=MAX_LOCAL_SHELLS){status.textContent='Eight panes are already visible.';return;}
  let added=orderedLocalTabs().find(value=>!rectangles.has(value));
  if(added===undefined){
    if(localTabEpochs.size>=MAX_LOCAL_SHELLS){status.textContent='Close a parked tab before adding another pane.';return;}
    await startLocalTab(null,{focusTerminal:true,configuration:{shell:localShellKinds.get(source.session),presentation:terminalChat.modeFor(source.session)}});
    if(changingTab||!owner||owner.session===source.session)return;
    added=epoch;
  }
  const next=splitPaneTree(tree,source.epoch,added,arrangement);
  if(!next)return;
  nestedTree=next;splitEnabled=false;splitEpochs=[];tripleEpochs=[];splitLayout=allocateLayoutToken();
  renderSplit();
  try{if(localStream)await syncObserver(localStream);recordLocalLayout();}
  catch(error){status.textContent=`Split output unavailable: ${String(error?.message??error)}`;}
}
document.querySelector('#split-focused-columns').addEventListener('click',()=>splitFocused('columns'));
document.querySelector('#split-focused-rows').addEventListener('click',()=>splitFocused('rows'));
async function setSplit(axis){
  paneIntent.cancel();
  if(splitToggle.disabled)return;
  if(axis&&localTabEpochs.size<2){
    const configuration=localShellKinds.get(owner.session)==='jsh'?jshLocalTab:plainLocalTab;
    const start=()=>startLocalTab(null,{configuration,focusTerminal:true,splitOnActivate:axis});
    // Ctrl+Shift+D can arrive while Enter (or its release) still has a PTY
    // receipt outstanding. Respect the existing no-switch-before-ACK gate.
    if(deferPaneIntent(()=>!splitToggle.disabled&&localTabEpochs.size===1,start,
      ()=>{status.textContent='Input is still finishing. Try splitting again.';}))return;
    return start();
  }
  if(axis&&splitEnabled&&splitAxis===axis&&!tripleIsVisible())return;
  nestedTree=null;tripleEpochs=[];
  if(axis){
    splitAxis=axis;
    writePreference('aether.split-axis',axis);
  }
  if(axis&&!splitEnabled)splitEpochs=localSplitPair(orderedLocalTabs(),epoch);
  if(!axis)splitEpochs=[];
  splitEnabled=!!axis;splitLayout=allocateLayoutToken();
  settingSplit=true;renderSplit();
  const attachment=owner;
  try{
    if(localStream)await syncObserver(localStream);
    else if(observerTarget()&&localTransport!=='recovery'){
      clearInterval(timer);timer=setInterval(poll,50);await poll();
    }
  }
  catch(error){if(owner===attachment)status.textContent=`Split pane unavailable: ${String(error?.message??error)}`;}
  finally{settingSplit=false;renderSplit();recordLocalLayout();}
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
  // A passive leaf can disappear from the runtime roster independently of
  // Close. Preserve the current writer and collapse only the missing leaf.
  const missing=tripleIsVisible()&&records.includes(epoch)?
    tripleEpochs.filter(number=>!records.includes(number)):[];
  const survivors=missing.length===1?previewCloseSurvivors(localTabOwners.get(missing[0])):null;
  for(const [number,attachment] of localTabOwners){
    if(records.includes(number))continue;
    localTabOwners.delete(number);localTabMetadata.delete(number);localDrafts.delete(attachment.session);
    localShellKinds.delete(attachment.session);localPaneIds.delete(attachment.session);localTabGeometry.delete(number);localTabDirectories.delete(number);terminalChat.forget(attachment.session);
  }
  const retainedOrder=[...localTabEpochs].filter(number=>records.includes(number));
  localTabEpochs.clear();
  for(const number of [...retainedOrder,...records])localTabEpochs.add(number);
  const collapsed=installPreviewSurvivors(survivors);
  if(!collapsed)updateSplitPair();
  renderLocalTabs();
  if(collapsed){
    recordLocalLayout();
    const stream=localStream;
    if(stream)void syncObserver(stream).catch(error=>{
      if(localStream===stream)status.textContent=`Split pane unavailable: ${String(error?.message??error)}`;
    });
  }
}
function rememberLocalDraft(attachment) {
  if(input.value)localDrafts.set(attachment.session,input.value);
  else localDrafts.delete(attachment.session);
}
function restoreLocalDraft(attachment) {
  input.value=localDrafts.get(attachment.session)??'';
}
function rememberLocalTab(attachment,configuration,paneId){
  lastLocalEpoch=attachment.epoch;
  localTabEpochs.add(attachment.epoch);
  localTabOwners.set(attachment.epoch,attachment);
  if(paneId!==undefined)localPaneIds.set(attachment.session,paneId);
  if(configuration){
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

function invokeAttached(command,{epoch:target,...args},attachment=owner) {
  if(!attachment||attachment.epoch!==target) return Promise.reject(new Error('terminal session changed'));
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
const pasteReview=installPasteReview({panel:pasteReviewPanel,preview:document.querySelector('#paste-preview'),escaped:document.querySelector('#paste-escaped'),confirm:document.querySelector('#paste-confirm'),cancel:document.querySelector('#paste-cancel'),getEpoch:inputOwner,send:(text,attachment)=>{if(attachment===owner)enqueueLogical('paste_shell',{text});},onError:message=>{status.textContent=message;}});
const historyProjection=attachment=>attachment.session===sshSession?attachment===sshHistoryOwner:typeof Channel==='function';
const history=installHistory({older:document.querySelector('#history-older'),newer:document.querySelector('#history-newer'),refresh:document.querySelector('#history-refresh'),output:document.querySelector('#history-output'),label:document.querySelector('#history-label'),
 invoke:(command,{owner:attachment,...args})=>invokeAttached(command,{epoch:attachment.epoch,...args},attachment),
 getOwner:()=>changingTab?null:owner,
 visual:{viewport:document.querySelector('#history-viewport'),spacer:document.querySelector('#history-grid-size'),canvas:document.querySelector('#history-canvas'),overlay:document.querySelector('#history-selection')},
 copyControls:{button:document.querySelector('#history-copy'),status:document.querySelector('#history-copy-status'),
  verify:attachment=>attachment.session===sshSession&&attachment===sshHistoryOwner,
  write:text=>invoke('copy_terminal_text',{text})},
 enableProjection:historyProjection,
 searchControls:{form:document.querySelector('#history-find-form'),query:document.querySelector('#history-find-query'),
  matchCase:document.querySelector('#history-find-case'),regex:document.querySelector('#history-find-regex'),
  find:document.querySelector('#history-find'),older:document.querySelector('#history-find-older'),newer:document.querySelector('#history-find-newer'),
  cancel:document.querySelector('#history-find-cancel'),status:document.querySelector('#history-find-status'),
  enabled:attachment=>!restoringLocalLayout&&!recovery&&(attachment.session!==sshSession||attachment===sshHistoryOwner)}});
const localView=()=>owner&&owner.session!==sshSession&&!changingTab&&!recovery&&!restoringLocalLayout?owner:null;
const keyboardView=()=>localView()??(!recovery&&owner===sshKeyboardOwner?owner:null);
const corrections=installCommandCorrection(document,{invoke,getOwner:localView});
const blocks=installCommandBlocks(document,{
  correct:(block,attachment)=>corrections.offer(block,attachment),
  copyText:text=>invoke('copy_terminal_text',{text}),
  getOwner:localView,
  previewOutput:(attachment,text,at,source)=>localView()===attachment&&filePreview.offerCompletedReference(text,at,source),
  read:attachment=>invokeAttached('local_command_blocks',{epoch:attachment.epoch},attachment),
  bookmark:(attachment,selection,bookmarked)=>invokeAttached('set_local_command_bookmark',{
    epoch:attachment.epoch,selection,bookmarked,
  },attachment),
  find:(attachment,query)=>invokeAttached('search_local_blocks',{epoch:attachment.epoch,query},attachment),
  compare:(attachment,before,after)=>invokeAttached('compare_local_output',{epoch:attachment.epoch,before,after},attachment),
  exportReview:(reviewId,format)=>invoke('export_local_output',{reviewId,format}),
  exportRecords:(attachment,selected,format)=>invoke('export_selected_local_commands',{owner:attachment,selected,format}),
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
const terminalChat=installTerminalChat(document,{
  getOwner:localView, blocks,
  onModeChange:recordLocalLayout,
  canSend:()=>!!localView()&&!input.disabled&&ime.isSettled(),
  sendEnter:(prompt,receipt)=>{
    if(!pasteReviewPanel.hidden)return;
    return enqueueLogical('submit_local_chat',{prompt},accepted=>{
      receipt(accepted===true);
      if(accepted!==true)status.textContent='The shell prompt changed. Continue typing in the live terminal.';
    });
  },
  focusTerminal:()=>imeInput.focus(),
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
  context:promptPickerContext,
  invoke:request=>invoke('read_command_history',request),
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
    validateChatStatus(info.chat);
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
function showShellStatus(info,mode){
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
    const wasWritable=!keyQueue.locked;
    pasteReview.reset();keyQueue.locked=true;input.disabled=send.disabled=resize.disabled=true;
    if(wasWritable)renderTerminalStage();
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
    if(historyOwner!==sshHistoryOwner){
      sshHistoryOwner=historyOwner;
      history.updateSearchControls();
    }
    if(historyOwner&&info.history_oldest_row!==undefined)history.updateRetained(owner,info.history_oldest_row);
    inlineHistory.update(owner,!!historyOwner&&info.inline_codex_history===true,info.history_oldest_row);
  }
  if(owner&&owner.session!==sshSession){
    terminalChat.showStatus(info,owner);
    if(info.history_oldest_row!==undefined)history.updateRetained(owner,info.history_oldest_row);
    inlineHistory.update(owner,typeof Channel==='function'&&info.inline_codex_history===true,info.history_oldest_row);
  }
  const mouse = info.mouse ?? (info.alternate_scroll
    ? {...info.alternate_scroll, tracking: 'alternate_scroll'} : null);
  mouseView = canReportMouse(owner) && mouse ? {owner, mouse} : null;
  terminalMouse?.frameChanged();
  workflows.updateOwner();
  commandHistory.updateOwner();
  if(document.activeElement===imeInput||document.activeElement===canvas)terminalChat.followCursor();
}
function stopTransport(){
  inlineHistory.update(null,false);
  sshHistoryOwner=null;
  sshPoll = null;
  mouseView = null;
  terminalMouse?.frameChanged();
  clearInterval(timer);
  if(localStream){
    if(localStream.animation!==null){
      cancelAnimationFrame(localStream.animation);localStream.animation=null;
    }
    if(localStream.paintDeadline!==null){
      clearTimeout(localStream.paintDeadline);localStream.paintDeadline=null;
    }
    localStream.channel.onmessage=()=>{};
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
const LOCAL_ACTIVE_PAINT_MS=16, LOCAL_INPUT_PAINT_WINDOW_MS=48;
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
    if(event.frame!==null){
      const next=acceptChannelPayload(stream.frame,event,{...attachment,frameVersion:stream.frameVersion});
      paintLiveFrame(next);state=next;stream.frame=next;revision=next.revision;describeCursor();
    }
    paintPeer(peer);
    const passivePainted=commitPassive?.()===true;
    const previewPainted=!!peer||passivePainted;
    const preview=previewPainted&&event.preview?.frame?.stamp
      ?{layout:event.preview.layout,revision:event.preview.frame.stamp.revision}:null;
    recoverFrame=false;
    showShellStatus(event.status,'channel');
    if(event.frame)stream.lastActivePaint=localPaintTime();
    stream.sequence=sequence;stream.lastSeen=Date.now();
    const acknowledging=invoke('ack_local_stream',{owner:stream.owner,streamId:stream.channel.id,sequence:event.sequence,revision,
      ...(preview?{preview}:{})});
    stream.acknowledging=acknowledging;
    await acknowledging;
    if(stream.acknowledging===acknowledging)stream.acknowledging=null;
    if(localStream===stream&&event.status.drained&&stream.sequence===sequence)clearInterval(timer);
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
  const active=!document.hidden&&stream.frame!==null&&event.frame;
  const now=localPaintTime(), remaining=LOCAL_ACTIVE_PAINT_MS-(now-stream.lastActivePaint);
  if(active&&remaining<=0){
    stream.paintQueued=true;
    return Promise.resolve().then(()=>{
      stream.paintQueued=false;
      return receiveLocalStream(stream,event);
    });
  }
  const paint=()=>{
    if(stream.animation!==animation)return;
    stream.animation=null;
    if(stream.paintDeadline!==null){
      clearTimeout(stream.paintDeadline);stream.paintDeadline=null;
    }
    void receiveLocalStream(stream,event);
  };
  const animation=requestAnimationFrame(paint);
  stream.animation=animation;
  // Let a recent input get a paint at the active frame deadline even when
  // WebKit delays its animation callback. Both callbacks own the same frame.
  if(active&&now<stream.inputPaintUntil){
    stream.paintDeadline=setTimeout(()=>{
      if(stream.animation!==animation)return;
      if(document.hidden){stream.paintDeadline=null;return;}
      cancelAnimationFrame(animation);
      paint();
    },Math.ceil(remaining));
  }
}
async function startTransport(onFirstPoll){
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
    timer=setInterval(poll,50);return poll(onFirstPoll);
  }
  const stream={owner,channel,frameVersion:CHANNEL_DENSE_VERSION,sequence:0n,frame:null,lastSeen:Date.now(),lastActivePaint:0,
    animation:null,paintDeadline:null,inputPaintUntil:0,paintQueued:false,observers:{multi:false,targets:[observerTarget(),null]},ready:false,adjusting:null};
  localStream=stream;
  stream.channel.onmessage=event=>{
    if(localStream!==stream||owner!==stream.owner)return;
    try{return queueLocalStream(stream,decodeLocalChannelEvent(event));}
    catch(error){failLocalStream(stream,error,true);}
  };
  timer=setInterval(()=>{
    if(localStream===stream&&!document.hidden&&Date.now()-stream.lastSeen>10000)
      failLocalStream(stream,new Error('no local output heartbeat'));
  },1000);
  try{await invoke('subscribe_local_shell',{owner:stream.owner,stream:stream.channel,observer:stream.observers.targets[0],
    frameVersion:stream.frameVersion,directFrames:true,binaryRasters:true,binaryCells:true,cellSpans:true,previewDeltas:true});}
  catch(error){failLocalStream(stream,error);}
  if(localStream===stream){
    stream.ready=true;renderSplit();
    try{await syncObserver(stream);}
    catch(error){if(localStream===stream)status.textContent=`Split pane unavailable: ${String(error?.message??error)}`;}
  }
}
document.addEventListener?.('visibilitychange',()=>{if(document.hidden)ime.reset();if(localStream)localStream.lastSeen=Date.now();});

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
    if(info.drained&&!target&&(!batch||batch.ackRevision===null))clearInterval(timer);
    return true;

  }catch(e){
    if(epoch!==current||ticket.transport!==transport)return;
    const isSsh=attachment.session===sshSession;
    sshInputSuspended=isSsh&&!keyQueue.locked&&!keyQueue.pending&&!input.disabled;
    sshReloadNeeded=isSsh&&sshInputSuspended&&ime.isComposing();
    pasteReview.reset();ime.reset();keyQueue.locked=true;clearInterval(timer);
    status.textContent=isSsh?`SSH terminal paused: ${String(e?.message??e)}. Use Recover output snapshot.`:`Shell stopped: ${String(e?.message??e)}. Close/reopen before continuing.`;
    input.disabled=send.disabled=resize.disabled=true;
    renderTerminalStage();
    terminalChat.updateOwner();
  }
  finally{if(polling===ticket)polling=null;}
}
function setActiveControls(writable){
  input.disabled=send.disabled=resize.disabled=!writable||restoringLocalLayout;
  close.disabled=detach.disabled=restoringLocalLayout;
  if (writable && fitSize?.checked) void Promise.resolve().then(requestFit);
}
function localTabInputPending(){
  return !!owner&&(keyQueue.pending>0||(!keyQueue.locked&&input.disabled));
}
function canSwitchSshView(){
  return !!invoke&&!pendingTerminalClose&&!switchingSshView&&!changingTab&&!recovery&&!restoringLocalLayout&&
    !localTabInputPending()&&!ime.isComposing()&&(!sshSession||!!owner&&activeSshView!==null);
}
function renderSshTabs(){
  sshTabs.hidden=sshTabsById.size===0;
  returnToLocalView.hidden=!activeSshView||localTabEpochs.size===0;
  returnToLocalView.disabled=!canSwitchSshView();
  newSshTab.hidden=!owner;
  newSshTab.disabled=!canSwitchSshView()||sshTabsById.size>=8;
  if(owner){
    openSsh.disabled=sshHost.disabled=newSshTab.disabled;
    sshConnect.disabled=true;
  }
  for(const record of sshTabsById.values()){
    record.button.disabled=record.attachment?!canSwitchSshView():switchingSshView;
    if(record.id===activeSshView&&owner)record.button.setAttribute('aria-current','true');
    else record.button.removeAttribute('aria-current');
  }
}
function rememberSshView(id,destination,attachment,catalogId=null){
  if(typeof id!=='string'||!/^(?:[0-9a-f]{32}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.test(id))return null;
  let record=sshTabsById.get(id);
  if(!record){
    const tab=document.createElement('button');
    tab.type='button';tab.dataset.sshView=id;tab.dataset.paneDragSource=String(workspacePaneKeys.remote(id));tab.dataset.paneDragKind='tab';
    record={id,destination,attachment,draft:'',button:tab};
    sshTabsById.set(id,record);
    sshTabList.append(tab);
    tab.addEventListener('click',()=>selectSshTab(record));
  }
  record.attachment=attachment;
  if(catalogId)record.catalogId=catalogId;
  record.button.textContent=attachment?destination:`Dismiss failed connection to ${destination}`;
  if(attachment)activeSshView=id;
  return record;
}
function removeSshView(id){
  if(isMixedTree()){nestedTree=removePaneTree(nestedTree,workspacePaneKeys.remote(id));if((paneRectangles(nestedTree)?.size??0)<2)nestedTree=null;}
  sshTabsById.get(id)?.button.remove();
  sshTabsById.delete(id);
  if(activeSshView===id)activeSshView=null;
}
async function sshViewCommand(record,action){
  const result=await invoke('ssh_terminal',{action:{operation:'view',view_id:record.id,action}});
  if(result?.view_id!==record.id||!Object.hasOwn(result,'response'))throw Error(result?.error??'The SSH view changed.');
  return result.response;
}
function startLocalTab(targetEpoch,{fromRestore=false,focusTerminal=false,configuration=plainLocalTab,splitOnActivate=null,pointerReference=null,folderLaunchToken=null}={}) {
  if(pendingTerminalClose||sshSession!==null||changingTab||recovery||restoringLocalLayout&&!fromRestore||
      (!owner&&(folderLaunchToken?open.disabled:(showLocal.disabled||targetEpoch===null))))return;
  if(!fromRestore&&localTabInputPending()){
    status.textContent='Wait for the current input request to finish before switching shells.';
    return;
  }
  const preserveInput=owner!==null&&!keyQueue.locked&&(fromRestore||!input.disabled);
  paneIntent.cancel();
  history.park();
  changingTab={source:owner,targetEpoch,preserveInput,resizeDisabled:resize.disabled,hadChannel:localStream!==null||localTransport==='recovery',focusTerminal,configuration,
    previousFrame:state,busy:false,view:null,splitOnActivate,pointerReference,folderLaunchToken};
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
  change.busy=true;renderLocalTabs();
  status.textContent=change.targetEpoch===null?'Opening shell tab…':'Switching shell tabs…';
  try {
    if(!change.view){
      const options=channelSnapshots();
      const launch=change.targetEpoch===null&&change.configuration.shell==='jsh'?{integrated:true}:{};
      if(change.folderLaunchToken)launch.folderLaunchToken=change.folderLaunchToken;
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
        changingTab=null;renderLocalTabs(true);
        if(owner){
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
          (change.targetEpoch===null?next.epoch<=(change.source?.epoch??0):next.epoch!==change.targetEpoch)||
          (before&&(next.session!==before.session||next.generation<=before.generation))){
        throw new Error('Invalid local shell tab response');
      }
      change.view={owner:next,frame:acceptAttachedSnapshot(result.frame,next,options),
        writable:result.input_allowed,paneId:acceptLocalPane(result),pointerFileReady:result.pointer_file_ready===true};
    }
    const next=change.view;
    paintLiveFrame(next.frame);
    await invokeAttached('ack_shell',{epoch:next.owner.epoch,revision:next.frame.revision},next.owner);
    const previousEpoch=epoch;
    owner=next.owner;epoch=owner.epoch;state=next.frame;describeCursor();
    restoreLocalDraft(owner);
    rememberLocalTab(owner,change.targetEpoch===null?change.configuration:undefined,next.paneId);
    updateSplitPair(previousEpoch);rememberLocalGeometry(state);
    detachedLocal=null;
    colsInput.value=String(state.cols);rowsInput.value=String(state.rows.length);
    keyQueue={chain:Promise.resolve(),pending:0,locked:!next.writable};
    localTransport='channel';localInputSuspended=false;
    setActiveControls(next.writable);setLocalTools(true);
    status.textContent=`Local shell ${epoch} active${next.writable?'.':' in view-only mode.'}`;
    change.attached=true;
    if(change.folderLaunchToken)void invoke('ssh_files',{action:{operation:'release_terminal_directory',token:change.folderLaunchToken}}).catch(()=>{});
    changingTab=null;reportPaintedWindowPixels(state);recordLocalLayout();renderLocalTabs(!change.focusTerminal);
    if(change.focusTerminal)focusTerminal();
    const reference=change.pointerReference;
    if(reference&&next.pointerFileReady&&localView()===next.owner&&reference.owner===change.source&&
       reference.target.session===next.owner.session&&reference.target.epoch===next.owner.epoch&&
       splitLayout===reference.layout&&!panelObscuresPeer())filePreview.offerObservedReference(reference,visibleLiveFrame());
    await startTransport();
    if(owner===next.owner){
      void history.restoreParked();
      if(change.splitOnActivate)await setSplit(change.splitOnActivate);
    }
    return true;
  }catch(e){
    if(changingTab!==change)return change.attached===true;
    clearTerminalPaint();
    status.textContent=`Shell tab activation unconfirmed: ${String(e?.message??e)}. Retry the switch to recover the view.`;
    change.pointerReference=null;
    change.busy=false;renderLocalTabs();retryTab.focus();
  }
}

function canEditLocalTab(){return !!owner&&sshSession===null&&!changingTab&&!recovery&&!restoringLocalLayout&&!localTabInputPending();}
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
const tabRename=document.querySelector('#local-tab-rename');
document.querySelector('#local-tab-rename-open').addEventListener('click',()=>{
  if(!canEditLocalTab())return;
  tabRename.hidden=false;tabRename.elements.title.value=localTabMetadata.get(epoch)?.title??'';
  tabRename.dataset.epoch=String(epoch);tabRename.elements.title.focus();
});
tabRename.addEventListener('submit',event=>{
  event.preventDefault();
  if(tabRename.dataset.epoch!==String(epoch)||!canEditLocalTab())return;
  const title=tabRename.elements.title.value.trim();
  if(/[\p{Cc}\p{Cf}]/u.test(title))return;
  updateLocalTabMetadata({title});tabRename.hidden=true;focusTerminal();
});
document.querySelector('#local-tab-rename-cancel').addEventListener('click',()=>{tabRename.hidden=true;focusTerminal();});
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
  if(!request||typeof request.token!=='string'||!/^[-a-f0-9]{36}$/.test(request.token)||localTabEpochs.size>=MAX_LOCAL_SHELLS)return;
  const configuration=owner&&sshSession===null?{shell:localShellKinds.get(owner.session)??'plain',presentation:terminalChat.modeFor(owner.session)}:plainLocalTab;
  const operation=startLocalTab(null,{configuration,focusTerminal:true,folderLaunchToken:request.token});
  if(!operation)return;
  request.started=true;
  request.operation=Promise.resolve(operation).then(opened=>{
    if(opened!==true)throw Error(status.textContent||'The folder terminal was not confirmed. Retry its existing tab activation.');
  });
});

newTab.addEventListener('click',()=>{if(!newTab.disabled)return startLocalTab(null,{focusTerminal:true});});
const jshLocalTab={shell:'jsh',presentation:'terminal'};
newJshTab.addEventListener('click',()=>{if(!newJshTab.disabled)return startLocalTab(null,{configuration:jshLocalTab,focusTerminal:true});});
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
    splitEpochs=layout.split?(layout.panes??[0,1]).map(index=>created[index]):[];splitLayout=allocateLayoutToken();
    if(owner.epoch!==created[layout.active]){
      await startLocalTab(created[layout.active],{fromRestore:true});
      if(changingTab)return;
      if(owner.epoch!==created[layout.active]||keyQueue.locked)throw new Error(status.textContent);
    }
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
    if(complete)focusTerminal();
  }
  return complete;
}
restoreLayout.addEventListener('click',()=>savedWorkspace?restoreWorkspace():restoreLocalSavedLayout());

async function openShell({destination=null,retained=null,fromRestore=false,configuration=plainLocalTab}={}){
  if(epoch!==null||sshSession||switchingSshView||restoringLocalLayout&&!fromRestore)return;
  const attempt=++generation;transport++;sshInputSuspended=false;
  filePreview.dismiss();pasteReview.reset();history.reset();setOpenDisabled(true);attach.disabled=button.disabled=true;
  status.textContent=destination!==null?`Opening SSH terminal on ${destination}…`:'Opening local shell…';
  const integrated=configuration.shell==='jsh';
  try{
    const options=channelSnapshots();
    const launch=configuration.paneId?{integrated,paneHistoryId:configuration.paneId}:{integrated};
    if(configuration.cwd!==undefined)launch.workingDirectory=configuration.cwd;
    const result=destination!==null?await invoke('ssh_terminal',{action:{operation:'open',destination}})
      :retained?await invoke('open_second_local_shell',{epoch:retained,...options,windowPixels:initialWindowPixels()})
      :await invoke('open_shell',{...launch,...options,windowPixels:initialWindowPixels()});
    if(generation!==attempt)return;
    const paneId=destination===null?acceptLocalPane(result):undefined;
    const opened=destination===null&&paneId!==undefined?acceptOwner({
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
    const previousEpoch=epoch;epoch=owner.epoch;updateSplitPair(previousEpoch);keyQueue={chain:Promise.resolve(),pending:0,locked:false};state=null;
    setActiveControls(true);
    if(destination===null)setLocalTools(true);
    recordLocalLayout();
    renderLocalTabs();
    status.textContent=retained?'Second local shell opened; the first remains retained.':destination!==null?`SSH shell connected to ${destination}.`:integrated?'jsh with command blocks':'Local /bin/sh';
    if(destination!==null&&typeof result?.save_warning==='string')status.textContent+=' '+result.save_warning;
    if(!fromRestore)focusTerminal();
    await startTransport();
  }catch(e){if(generation===attempt){status.textContent=retained?'Second shell open unconfirmed: '+String(e?.message??e)+'. Show retained local shells before trying again.':String(e?.message??e);if(!fromRestore){setOpenDisabled(false);attach.disabled=button.disabled=false;}}}
}
async function parkCurrentTerminalView(){
  if(!owner)return;
  const previous=owner,record=sshTabsById.get(activeSshView);
  const writable=!keyQueue.locked&&!input.disabled;
  const previousPoll=sshPoll,resizeDisabled=resize.disabled;
  const draft=input.value;
  paneIntent.cancel();
  generation++;transport++;polling=null;stopTransport();
  input.disabled=send.disabled=resize.disabled=close.disabled=detach.disabled=true;
  try{
    if(record){
      await sshViewCommand(record,{operation:'suspend',owner:previous});
      record.attachment=previous;record.draft=draft;
    }else{
      await invoke('park_local_tab_for_ssh',{owner:previous,preserveInput:writable});
      rememberLocalDraft(previous);detachedLocal=previous;
    }
  }catch(error){
    sshPoll=previousPoll;
    setActiveControls(writable);resize.disabled=resizeDisabled;
    void startTransport();
    throw error;
  }
  if(history.park)history.park();else history.reset();
  owner=null;epoch=null;activeSshView=null;sshSession=null;sshKeyboardOwner=null;
  sshInputSuspended=sshReloadNeeded=false;state=null;input.value='';
  filePreview.dismiss();pasteReview.reset();ime.reset();
  setLocalTools(true);clearTerminalPaint();renderLocalTabs();
}
async function showManagedSsh(result,id,destination,returned=false,catalogId=null,restored=false){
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
  sshKeyboardOwner=writable&&result.keyboard_event_reporting===true?attachment:null;
  sshPoll=sshPollFor(attachment,result);
  input.value=record.draft;
  localTransport='channel';localInputSuspended=false;state=frame;
  keyQueue={chain:Promise.resolve(),pending:0,locked:returned};
  setActiveControls(!returned);setLocalTools(false);
  if(frame){
    paintLiveFrame(frame);describeCursor();
    const confirmed=await confirmSnapshot(attachment,frame,writable);
    if(!confirmed||owner!==attachment)return;
    if(!confirmed.polling){keyQueue.locked=!writable;setActiveControls(writable);await startTransport();}
  }else await startTransport();
  if(owner!==attachment)return;
  if(returned)void history.restoreParked?.();
  if(!returned||!keyQueue.locked||!writable){
    status.textContent=`SSH shell on ${destination}${keyQueue.locked?' · Read only':' active'}.`;
    if(typeof result.save_warning==='string')status.textContent+=' '+result.save_warning;
  }
  focusTerminal();
}
async function inSshSwitch(change){
  if(!canSwitchSshView())return;
  switchingSshView=true;setOpenDisabled(true);attach.disabled=button.disabled=true;
  terminalClipboard?.updateOwner();
  const previousRemote=sshTabsById.get(activeSshView);
  const previousLocal=owner&&!sshSession?owner.epoch:null;
  try{
    await parkCurrentTerminalView();
    await change();
  }catch(error){
    const message=String(error?.message??error);
    if(owner===null&&!changingTab){
      try{
        if(previousRemote)await reopenSshTab(previousRemote);
        else if(previousLocal!==null)await focusLocalView(previousLocal);
      }catch{/* The original switch error remains visible. */}
    }
    status.textContent=message;
  }finally{
    switchingSshView=false;
    if(owner===null&&!changingTab){setOpenDisabled(false);attach.disabled=button.disabled=false;}
    renderLocalTabs();
    if(!protectSavedLayout&&!mixedRestoreInProgress)recordLocalLayout();
  }
}
async function reopenSshTab(record){
  const result=await sshViewCommand(record,{operation:'reactivate',owner:record.attachment});
  await showManagedSsh(result,record.id,record.destination,true);
}
function selectSshTab(record){
  if(record.disconnected){status.textContent='Saved SSH terminal is disconnected. The saved checkpoint is retained.';return;}
  if(!record.attachment)return discardFailedSshTab(record);
  if(record.id===activeSshView&&owner){focusTerminal();return;}
  return inSshSwitch(()=>reopenSshTab(record));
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
async function focusLocalView(number){
  setOpenDisabled(false);attach.disabled=button.disabled=false;
  if(!await startLocalTab(number,{focusTerminal:true}))throw Error(status.textContent||'The retained local shell is unavailable.');
}
function openAdditionalSsh(destination){
  return inSshSwitch(async()=>{
    status.textContent=`Opening SSH terminal on ${destination}…`;
    const receipt=await invoke('ssh_terminal',{action:{operation:'open_view',destination}});
    if(!receipt?.response){
      rememberSshView(receipt?.view_id,destination,null);
      throw Error(receipt?.error??'SSH terminal open was not confirmed.');
    }
    await showManagedSsh(receipt.response,receipt.view_id,destination,false,receipt.catalog_id);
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
  // The target is explicitly selected. Only attach it after Rust confirms
  // retirement of the previous view and its input lease.
  if(owner){
    status.textContent='Switching local shell…';
    if(!(await detachView()))return;
  }
  return reconnect(target);
});
open.addEventListener('click',()=>openShell());
openIntegrated.addEventListener('click',()=>openShell({configuration:jshLocalTab}));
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
      option.textContent=shell.destination+' · '+new Date(shell.created_ms).toLocaleString();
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
async function reconnect(selected=null,saved=null){
  if(epoch!==null||attach.disabled||selected&&sshSession!==null)return;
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
      sshSession=null;status.textContent=result?.message??'No existing shell session.';return;
    }
    const nextOwner=acceptOwner(result.owner);
    if(selected&&nextOwner.epoch!==selected)throw new Error('Selected local shell did not match the reconnect response.');
    if(expected&&(nextOwner.session!==expected.session||nextOwner.epoch!==expected.epoch||
        nextOwner.generation<=expected.generation))throw new Error('Retained local session did not match the reconnect response.');
    const next=remote?acceptSshSnapshot(result,nextOwner):acceptAttachedSnapshot(result.frame,nextOwner,options);
    if(saved)sshSession=nextOwner.session;
    if(remote)rememberSshView(record?.id??result?.view_id,record?.destination??saved?.destination??'SSH shell',
      nextOwner,result?.catalog_id??saved?.id);
    if(!remote){detachedLocal=null;restoreLocalDraft(nextOwner);rememberLocalTab(nextOwner);}
    const previousEpoch=epoch;owner=nextOwner;epoch=owner.epoch;updateSplitPair(previousEpoch);keyQueue={chain:Promise.resolve(),pending:0,locked:true};
    localTransport='channel';localInputSuspended=false;
    input.disabled=send.disabled=resize.disabled=true;close.disabled=detach.disabled=false;
    paintLiveFrame(next);state=next;describeCursor();
    const confirmation=await confirmSnapshot(nextOwner,next);
    if(owner!==nextOwner||!confirmation)return;
    status.textContent=saved?'Reconnected to the saved SSH shell on '+saved.destination+' in view-only mode.'
      :sshSession===null?'Reconnected to the existing shell in view-only mode.':'Reconnected to the SSH shell in view-only mode.';
    if(sshSession===null)setLocalTools(true);
    recordLocalLayout();
    renderLocalTabs();
    if(selected!==null)showLocal.focus();
    if(selected===null)focusTerminal();
    if(!confirmation.polling)await startTransport();
  }catch(e){if(generation===attempt)status.textContent=String(e?.message??e);}
  finally{if(generation===attempt&&epoch===null){setOpenDisabled(sshSession!==null);attach.disabled=false;button.disabled=sshSession!==null;}}
}
function clearTerminalPaint(){
  terminalCursor.clear();
  if (liveSelection) liveSelection.reset();
  else clearPaint(canvas);
  canvas.title='';canvas.style.cursor='';
  rememberLocalGeometry(state);
  cursorStatus.textContent='';
  health.textContent='';delete health.dataset.transport;
  renderTerminalStage();
}
async function detachView(){
  if(!owner||switchingSshView||detach.disabled||recovery?.epoch===epoch)return false;
  const attempt=++generation,previous=owner;
  // Keep the PTY identity even if the detach reply is lost. A later explicit
  // reconnect must not claim a different retained local terminal.
  if(previous.session!==sshSession){rememberLocalDraft(previous);detachedLocal=previous;}
  owner=null;epoch=null;state=null;transport++;polling=null;
  setLocalTools(false);
  renderLocalTabs();
  stopTransport();sshInputSuspended=false;filePreview.dismiss();pasteReview.reset();ime.reset();history.reset();
  resize.disabled=close.disabled=detach.disabled=input.disabled=send.disabled=true;
  clearTerminalPaint();
  try {
    await invokeAttached('detach_shell',{epoch:previous.epoch},previous);
    if(generation!==attempt)return false;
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
// The opt-in L layout is A | (B above C). Collapse the closed leaf's
// immediate split only; the parked roster never participates in the choice.
function previewCloseSurvivors(attachment){
  if(isMixedTree())return null;
  if(nestedTree&&paneRectangles(nestedTree)?.has(attachment.epoch)){
    const tree=removePaneTree(nestedTree,attachment.epoch),leaves=[...paneRectangles(tree).keys()];
    return {tree,peers:leaves.map(value=>localTabOwners.get(value)),target:leaves[0]};
  }
  if(!tripleIsVisible()||!tripleEpochs.includes(attachment.epoch))return null;
  const [left,top,bottom]=tripleEpochs;
  const closed=attachment.epoch;
  const peers=tripleEpochs.filter(value=>value!==closed).map(value=>localTabOwners.get(value));
  if(peers.length!==2||peers.some(peer=>!peer))return null;
  return {axis:closed===left?'vertical':'horizontal',peers,target:closed===top?bottom:top};
}
function installPreviewSurvivors(survivors){
  if(!survivors||!survivors.peers.every(peer=>localTabEpochs.has(peer.epoch)&&
      localTabOwners.get(peer.epoch)?.session===peer.session))return false;
  if(survivors.tree){
    nestedTree=paneRectangles(survivors.tree).size>1?survivors.tree:null;
    splitEnabled=false;splitEpochs=[];tripleEpochs=[];splitLayout=allocateLayoutToken();return true;
  }
  tripleEpochs=[];
  splitEnabled=true;
  splitEpochs=survivors.peers.map(peer=>peer.epoch);
  splitAxis=survivors.axis;
  writePreference('aether.split-axis',splitAxis);
  splitLayout=allocateLayoutToken();
  return true;
}
terminalCloseReview=installTerminalCloseReview(document,{isCurrent:target=>owner===target.owner&&epoch===target.epoch&&
  activeSshView===target.viewId&&!document.hidden&&!terminalPanel.hidden});
document.addEventListener('visibilitychange',()=>terminalCloseReview.refresh());
close.addEventListener('click',async()=>{
  // SSH and local shells can have the same numeric epoch. Retire the poll
  // before Close can give up that view, even if the close response is lost.
  if(pendingTerminalClose||changingTab||switchingSshView||!owner||close.disabled)return;
  if(sshSession===null&&localTabMetadata.get(epoch)?.pinned){status.textContent='Unpin this tab before closing its shell.';return;}
  const mixedSurvivor=isMixedTree()?[...(paneRectangles(removePaneTree(nestedTree,activePaneKey()))?.keys()??[])][0]??null:null;
  const old=epoch,oldOwner=owner,survivors=previewCloseSurvivors(oldOwner);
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
      if(!await terminalCloseReview.request(target,result.work)||!current())return;
      result=await request(true);
      if(!selected())return;
    }
    if(result?.closed!==true)throw Error('Terminal close was not confirmed.');
  }catch(error){
    if(current())status.textContent=`Close error: ${String(error?.message??error)}. Retry Close to finish cleanup.`;
    return;
  }finally{pendingTerminalClose=null;}
  history.forget(oldOwner);
  generation++;transport++;polling=null;setLocalTools(false);filePreview.dismiss();pasteReview.reset();
  ime.reset();history.reset();stopTransport();epoch=null;owner=null;renderLocalTabs();
  resize.disabled=close.disabled=detach.disabled=input.disabled=send.disabled=true;
  if(removedSshView)removeSshView(removedSshView);
  let resume=mixedSurvivor;
  if(oldOwner.session!==sshSession){
    input.value='';localDrafts.delete(oldOwner.session);localTabEpochs.delete(oldOwner.epoch);
    if(isMixedTree()){nestedTree=removePaneTree(nestedTree,oldOwner.epoch);if((paneRectangles(nestedTree)?.size??0)<2)nestedTree=null;}
    localTabOwners.delete(oldOwner.epoch);localShellKinds.delete(oldOwner.session);localPaneIds.delete(oldOwner.session);
    localTabMetadata.delete(oldOwner.epoch);localTabGeometry.delete(oldOwner.epoch);localTabDirectories.delete(oldOwner.epoch);terminalChat.forget(oldOwner.session);
    if(installPreviewSurvivors(survivors)){
      resume=survivors.target;
    }else if(localTabEpochs.size<2){
      splitEnabled=false;splitEpochs=[];tripleEpochs=[];
    }else updateSplitPair();
    if(resume===null)recordLocalLayout();
  }
  const warning=typeof result?.save_warning==='string'?result.save_warning:'';
  status.textContent=result?.cleanup_pending===false?'Terminal closed; direct child reaped. Descendant containment is not provided.':
    'Terminal closed; direct-child cleanup handed to bounded supervisor and may still be pending. Descendant containment is not provided.';
  if(warning)status.textContent+=' '+warning;
  state=null;clearTerminalPaint();sshSession=null;sshInputSuspended=false;sshKeyboardOwner=null;
  setOpenDisabled(false);attach.disabled=button.disabled=false;renderLocalTabs();
  if(resume!==null){
    await selectWorkspacePane(resume);
    if(activePaneKey()===resume&&warning)status.textContent+=' '+warning;
  }
  recordLocalLayout();
});
document.querySelector('#command').addEventListener('submit',async event=>{
  event.preventDefault();if(epoch===null||input.disabled)return;
  // Reserve one byte for the appended newline before creating an encoded copy.
  if(input.value.length>4095){status.textContent='Input exceeds 4096-byte bound';return;}
  // jsh's interactive line editor consumes the physical Enter byte.
  const enter=localShellKinds.get(owner?.session)==='jsh'?'\r':'\n';
  const bytes=new TextEncoder().encode(input.value+enter);if(bytes.length>4096){status.textContent='Input exceeds 4096-byte bound';return;}
  paneIntent.cancel();
  send.disabled=true;input.disabled=true;const current=epoch,attachment=owner,queue=keyQueue;let at=0;let failed=false;
  try{await queue.chain;if(!ownsInput(attachment,queue))return;if(queue.locked)throw new Error('input unavailable');for(let attempts=0;at<bytes.length&&attempts<128;attempts++){
    if(!ownsInput(attachment,queue))return;
    if(queue.locked)throw new Error('input became unavailable');
    const n=await invokeAttached('write_shell',{epoch:current,bytes:Array.from(bytes.subarray(at))},attachment);
    // A detached view can reattach at the same epoch. Its old ACK may
    // describe accepted bytes, but cannot edit or refocus the new view.
    if(!ownsInput(attachment,queue))return;
    if(!Number.isInteger(n)||n<0||n>bytes.length-at)throw new Error('invalid write count');at+=n;
    if(n===0)await new Promise(resolve=>setTimeout(resolve,10));
  }if(at!==bytes.length)throw new Error('write blocked; do not resend automatically');input.value='';if(attachment.session!==sshSession)localDrafts.delete(attachment.session);}
  catch(e){failed=true;if(ownsInput(attachment,queue)){pasteReview.reset();queue.locked=true;status.textContent=`${at} bytes accepted: ${String(e?.message??e)}. Input locked; close/reopen before retrying.`;}}
 finally{if(ownsInput(attachment,queue)){
   if(!failed&&!queue.locked){send.disabled=false;input.disabled=false;if(!commandPalette.isOpen())input.focus();terminalFocus.refresh();}
   commandPalette.refreshAvailability();
 }}
});

const colsInput=document.querySelector('#cols'),rowsInput=document.querySelector('#rows');
colsInput.value ||= '100';rowsInput.value ||= '24';
const sizes=resizeQueue({getEpoch:()=>changingTab||recovery?null:owner,invoke:(command,{epoch:attachment,...args})=>invokeAttached(command,{epoch:attachment.epoch,...args},attachment),onDone:async()=>{await poll();await history.refreshProjection();},onError:e=>{status.textContent=String(e?.message??e);}});
const fitSize = document.querySelector('#fit-size');
const fitViewport = document.querySelector('#active-pane .viewport');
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
  if (!fitSize?.checked || !owner || changingTab || recovery || resize.disabled) return;
  requestPeerFit();
  for(const pane of nestedFit)pane.request();
  requestMixedFit();
  const size = viewportDimensions(fitViewport, globalThis.getComputedStyle?.(fitViewport));
  if (!size || (lastFit?.owner === owner && lastFit.rows === size.rows && lastFit.cols === size.cols)) return;
  lastFit = {owner, ...size};
  colsInput.value=String(size.cols);rowsInput.value=String(size.rows);
  // The painted frame can lag an in-flight resize. A restored viewport
  // still needs to replace the pending intent even if the old paint matches.
  if (!sizes.busy() && state?.rows.length === size.rows && state.cols === size.cols) return;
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
    const observer=new ResizeObserver(requestFit);
    fitViewports.forEach(viewport=>observer.observe(viewport));
  }
}
function refreshTerminalScale() {
  const frame = visibleLiveFrame();
  if (frame && lastPaintScale !== (globalThis.devicePixelRatio || 1)) paintTerminalFrame(frame);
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
  const surface=selectionOverlay?.parentElement ?? canvas;
  const left=`${(surface.offsetLeft||0)+frame.cursor_col*12}px`;
  const top=`${(surface.offsetTop||0)+frame.cursor_row*24}px`;
  for(const layer of [imeInput,terminalPreedit]){
    layer.style.left=left;layer.style.top=top;
  }
  refreshImeGeometry();
  rememberLocalGeometry(state);
  const size=`${frame.cols} × ${frame.rows.length}`;
  if(terminalSize.textContent!==size)terminalSize.textContent=size;
  const description=`${size} cells · cursor row ${frame.cursor_row+1}, column ${frame.cursor_col+1} · ${frame.cursor_shape}${frame.cursor_visible?'':' (hidden)'}${frame.pending_wrap?' · wrap pending':''}`;
  if(cursorStatus.textContent!==description)cursorStatus.textContent=description;
}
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
  const target=frame.hyperlinks[cell.hyperlink_id];
  return target?{...point,target,revision:frame.revision}:null;
}
function refreshHyperlinkHint(frame=visibleLiveFrame()){
  const pointer=hoveredLinkPoint;
  if(!owner||owner!==pointer?.attachment||!frame)hoveredLinkPoint=null;
  const link=hoveredLinkPoint?hyperlinkAt(pointer,frame):null;
  const visible=link&&(!document.elementFromPoint||document.elementFromPoint(pointer.clientX,pointer.clientY)===canvas);
  const title=visible?`Ctrl-click to open ${link.target}`:'';
  if(canvas.title!==title)canvas.title=title;
  canvas.style.cursor=visible&&pointer.ctrlKey?'pointer':'';
}
canvas.addEventListener('pointermove',event=>{
  hoveredLinkPoint={attachment:owner,clientX:event.clientX,clientY:event.clientY,ctrlKey:event.ctrlKey};
  refreshHyperlinkHint();
});
canvas.addEventListener('pointerleave',()=>{hoveredLinkPoint=null;refreshHyperlinkHint();});
canvas.addEventListener('click',event=>{
  if(!event.isTrusted||event.defaultPrevented||event.button!==0||!event.ctrlKey||event.altKey||event.shiftKey||event.metaKey)return;
  const link=hyperlinkAt(event);
  if(!link)return;
  event.preventDefault();
  const attachment=owner;
  void invoke('open_terminal_hyperlink',{owner:attachment,revision:link.revision,row:link.row,col:link.col}).catch(error=>{
    if(owner===attachment)status.textContent=String(error?.message??error);
  });
},true);
function revealLiveCursor(){
  inlineHistory.reset();
  const frame=visibleLiveFrame();
  if(!frame)return;
  const viewport=document.querySelector('#active-pane .viewport');
  viewport.scrollTo(cursorTarget(frame,selectionOverlay?.parentElement ?? canvas,viewport));
}
document.querySelector('#reveal-cursor').addEventListener('click',()=>{revealLiveCursor();focusTerminal();});


// Browser supplies logical events only; Rust chooses all terminal wire sequences.
let keyQueue={chain:Promise.resolve(),pending:0,locked:false};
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
function enqueueFocus(attachment, focused) {
  const queue = keyQueue;
  const advisory = queue.focusPending ?? 0;
  if (!ownsInput(attachment, queue) || input.disabled || queue.locked || recovery ||
      advisory >= 2 || queue.pending >= 126) return false;
  queue.focusPending = advisory + 1;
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
function enqueueLogical(command,payload,onReceipt,permit){
  if(epoch===null||input.disabled)return;
  const queue=keyQueue;
  const mouse=command==='mouse_shell';
  const advisoryKey=command==='key_event_shell' &&
    (payload.event.phase==='release'||modifierKey(payload.event.name));
  if(!advisoryKey)paneIntent.cancel();
  if(!mouse&&!advisoryKey)inlineHistory.reset();
  if (mouse && (!canReportMouse(owner) || queue.pending >= (payload.report.kind === 'release' ? 128 : 126))) return;
  if(queue.pending>=128){pasteReview.reset();queue.locked=true;status.textContent='Keyboard queue full; input locked. Close/reopen before retrying.';input.disabled=send.disabled=true;return;}
  const current=epoch,attachment=owner;queue.pending++;
  if(queue.pending===1)commandPalette.refreshAvailability();
  queue.chain=queue.chain.then(async()=>{
    if(!ownsInput(attachment,queue)||queue.locked||mouse&&!canReportMouse(attachment)||permit&&!permit())return;
    try{
      if(localStream?.owner===attachment&&!advisoryKey&&(command==='key_event_shell'||command==='text_shell'))
        localStream.inputPaintUntil=localPaintTime()+LOCAL_INPUT_PAINT_WINDOW_MS;
      const result=await invokeAttached(command,{epoch:current,...payload},attachment);
      if(ownsInput(attachment,queue))onReceipt?.(result);
    }
    catch(e){if(!mouse&&ownsInput(attachment,queue)){pasteReview.reset();queue.locked=true;input.disabled=send.disabled=true;renderTerminalStage();status.textContent=`Input not accepted: ${String(e?.message??e)}. Close/reopen before retrying.`;}}
  }).finally(()=>{
    queue.pending--;
    if(queue.pending===0&&ownsInput(attachment,queue))commandPalette.refreshAvailability();
    paneIntent.settle(queue);
    if (queue.pending === 125) terminalFocus.refresh();
  });
  return queue.chain;
}
function keydown(event){
  terminalKeys.clearText();
  // Respect an earlier control or capture handler that already owns this key.
  if(event.defaultPrevented||(sshSession!==null&&recovery))return;
  if(epoch===null||input.disabled||ime.isComposing()||event.isComposing||event.keyCode===229||event.getModifierState?.('AltGraph')||event.key==='Dead'||event.key==='Process')return;
  if(pasteReview.dismissFromOrigin(event))return;
  if(workflows.consumeEnterRepeat(event)){event.preventDefault();return;}
  if(inlineHistory.page(event)){event.preventDefault();return;}
  // Leave browser paste shortcut alone; the paste event carries clipboard text.
  if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='v')return;
  // Linux browser paste must reach the same review path as Ctrl+V.
  // Preserve plain Insert and modified Insert combinations for terminal apps.
  if(event.key==='Insert'&&event.shiftKey&&!event.ctrlKey&&!event.altKey)return;
  if(keyboardView()){
    if(terminalKeys.down(event,event.currentTarget===imeInput))event.preventDefault();
    return;
  }
  if(event.metaKey)return;
  const named=/^(Arrow(Up|Down|Left|Right)|Home|End|Insert|Delete|PageUp|PageDown|F([1-9]|1[0-2])|Enter|Escape|Backspace|Tab)$/;
  const keypad=/^Numpad([0-9]|Decimal|Divide|Multiply|Subtract|Add|Enter|Equal|Comma)$/.test(event.code)
    ? {code:event.code,num_locked:event.getModifierState?.('NumLock')===true}
    : null;
  const namedKey=named.test(event.key)||keypad?.code==='Numpad5'&&event.key==='Clear';
  if(!namedKey&&[...event.key].length!==1)return;
  if(event.currentTarget===imeInput&&!namedKey&&!keypad&&!event.ctrlKey&&!event.altKey)return;
  event.preventDefault();enqueueLogical('key_shell',{name:event.key,shift:event.shiftKey,alt:event.altKey,ctrl:event.ctrlKey,...(keypad?{keypad}:{})});
}
canvas.addEventListener('keydown',keydown);imeInput.addEventListener('keydown',keydown);
canvas.addEventListener('keyup',terminalKeys.up);imeInput.addEventListener('keyup',terminalKeys.up);
function paste(event){
  if(epoch===null||input.disabled)return;
  event.preventDefault();const text=event.clipboardData?.getData('text/plain')||'';
  pasteReview.offer(text,event.currentTarget);
}
canvas.addEventListener('paste',paste);imeInput.addEventListener('paste',paste);

copySelection?.addEventListener('click', () => {
  const selection = liveSelection?.snapshot();
  if (!selection) return;
  history.reset();
  const output = document.querySelector('#history-output');
  document.querySelector('#terminal-history').open=true;
  output.value = selection.text;
  output.focus();
  output.select();
});

document.querySelector('#copy-visible').addEventListener('click',()=>{
  const frame = visibleLiveFrame();
  if(!frame)return;
  history.reset();
  const output=document.querySelector('#history-output');
  // Match Rust archive copy: strip ASCII blank padding, not displayed
  // Unicode spaces such as NBSP or the wide ideographic space.
  output.value=frame.rows.map((row,index)=>{
    const end=frame.session!==sshSession&&row.wrapped&&index+1<frame.rows.length?frame.wrap_copy_ends?.[index]:undefined;
    const text=(end===undefined?row:row.slice(0,end)).filter(cell=>cell.width!==0).map(cell=>cell.text).join('');
    return frame.session!==sshSession&&row.wrapped
      ? text : text.replace(/ +$/,'')+(index+1<frame.rows.length?'\n':'');
  }).join('');
  document.querySelector('#history-label').textContent=`Visible grid snapshot ${frame.revision}. Select and copy normally.`;
});

async function recoverOutput(previousStatus=null){
  if(epoch===null||changingTab||switchingSshView||recovery?.epoch===epoch)return;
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
    if(isLocal)rememberLocalTab(nextOwner);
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


function captureSshReloadView(){
  return validateReloadView({version:1,tabs:orderedLocalTabs().map(number=>{
    const retained=localTabOwners.get(number);
    return {...localTabMetadata.get(number),owner:retained,shell:localShellKinds.get(retained?.session),paneId:localPaneIds.get(retained?.session)??null,
      geometry:localTabGeometry.get(number)??null,draft:localDrafts.get(retained?.session)??''};
  }),...(nestedTree?{tree:nestedTree}:{}),splitEnabled,splitEpochs:splitEnabled?[...splitEpochs]:[],detachedLocal,remoteDraft:input.value});
}
function restoreSshReloadView(view,{remoteDraft=true}={}){
  // Rehydrate identities only. The saved-layout launch action is intentionally
  // never called: all of these terminals already exist in the native runtime.
  for(const tab of view.tabs){
    localTabEpochs.add(tab.owner.epoch);localTabOwners.set(tab.owner.epoch,tab.owner);
    localTabMetadata.set(tab.owner.epoch,Object.fromEntries(['title','pinned','marked'].filter(key=>tab[key]!==undefined).map(key=>[key,tab[key]])));
    localShellKinds.set(tab.owner.session,tab.shell);
    if(tab.paneId!==null)localPaneIds.set(tab.owner.session,tab.paneId);
    if(tab.geometry!==null)localTabGeometry.set(tab.owner.epoch,tab.geometry);
    if(tab.draft)localDrafts.set(tab.owner.session,tab.draft);
  }
  nestedTree=view.tree??null;splitEnabled=view.splitEnabled;splitEpochs=view.splitEpochs;detachedLocal=view.detachedLocal;
  if(remoteDraft)input.value=view.remoteDraft;
}
async function claimSshReload(){
  let ticket,grant=false;
  try{ticket=takeReloadTicket(globalThis.sessionStorage);}catch(error){await recoverSshReloadLayout(error);return;}
  if(!invoke)return;
  if(!ticket){await recoverSshReloadLayout();return;}
  setOpenDisabled(true);attach.disabled=button.disabled=true;
  try{
    const result=await invoke('ssh_terminal',{action:{operation:'claim_reload',ticket}});
    const view=validateReloadView(result?.view),nextOwner=acceptOwner(result?.owner);
    if(typeof result.input_allowed!=='boolean')throw new Error('Missing SSH host input grant.');
    grant=result.input_allowed;
    const next=acceptSshSnapshot(result,nextOwner);
    restoreSshReloadView(view);
    owner=nextOwner;epoch=nextOwner.epoch;sshSession=nextOwner.session;state=next;
    rememberSshView(result?.view_id,result?.destination??'SSH shell',nextOwner,result?.catalog_id);
    sshKeyboardOwner=grant&&result.keyboard_event_reporting===true?nextOwner:null;
    keyQueue={chain:Promise.resolve(),pending:0,locked:true};input.disabled=send.disabled=resize.disabled=true;
    close.disabled=detach.disabled=false;
    paintLiveFrame(next);describeCursor();renderLocalTabs();
    const confirmation=await confirmSnapshot(nextOwner,next,grant);
    if(owner!==nextOwner||!confirmation)return;
    if(!confirmation.polling&&grant){keyQueue.locked=false;input.disabled=send.disabled=resize.disabled=false;}
    status.textContent=input.disabled?'SSH view recovered. Input remains disabled.':'SSH output recovered in a fresh input view.';
    if(!confirmation.polling)await startTransport();
  }catch(error){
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
    const retained=await listLocalShellEpochs();
    if(generation!==attempt||owner!==previous)return;
    retainedLayoutBlocked=retained.length>0;
    if(result?.view){
      const view=retainedReloadView(result.view,retained);
      restoreSshReloadView(view,{remoteDraft:false});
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
const sessionTools=document.querySelector('#session-tools');
const workspaceTools=document.querySelector('#terminal-tools');
const historyQuery=document.querySelector('#history-find-query');
const toolPanelFocus=installToolPanelFocus({
  panels:[sessionTools,workspaceTools],
  getOwner:()=>owner,
  canRestore:()=>!terminalPanel.hidden&&!changingTab&&!recovery&&!restoringLocalLayout&&!ime.isComposing(),
  restore:focusTerminal,
});
let historyOrigin,inPlaceHistory=false;
function dockHistory(inPlace) {
  if(inPlaceHistory===inPlace)return;
  inPlaceHistory=inPlace;
  historyPanel.classList.toggle('history-in-place',inPlace);
  (inPlace?activePane:historyDock).append(historyPanel);
}
document.querySelector('#terminal-history > summary').addEventListener('click',()=>{
  if(!historyPanel.open)historyOrigin=owner;
});
function closeHistory(restoreFocus=true) {
  const origin=historyOrigin;
  historyOrigin=undefined;
  history.dismiss();
  historyPanel.open=false;
  const wasInPlace=inPlaceHistory;
  dockHistory(false);
  if(restoreFocus&&origin!==undefined&&owner===origin&&!changingTab&&!recovery){
    if(wasInPlace)(input.disabled?canvas:imeInput).focus({preventScroll:true});
    else focusTerminal();
  }
}
historyPanel.addEventListener('keydown',event=>{
  if(!historyPanel.open||event.key!=='Escape'||event.defaultPrevented||
      event.isComposing||event.keyCode===229||ime.isComposing())return;
  event.preventDefault();
  closeHistory();
});
function revealPanel(panel,focus=panel.querySelector('summary')){
  if(panel===sessionTools||panel===workspaceTools)toolPanelFocus.remember(panel);
  panel.open=true;
  panel.scrollIntoView({block:'start'});
  focus?.focus({preventScroll:true});
}
function showHistory(search=false){
  if(!historyPanel.open||historyOrigin===undefined)historyOrigin=owner;
  const canFind=!document.querySelector('#history-find-form').hidden;
  dockHistory(search&&canFind);
  if(inPlaceHistory){
    historyPanel.open=true;
    historyQuery.focus({preventScroll:true});
  }else revealPanel(historyPanel);
  if((!search||!canFind)&&owner&&!document.querySelector('#history-output').value)
    document.querySelector('#history-refresh').click();
}
function showTool(id){
  const tool=document.querySelector(id);
  toolPanelFocus.remember(workspaceTools);
  workspaceTools.open=true;
  revealPanel(tool);
}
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
      else toolPanelFocus.close(panel);
    } else show();
  });
}
function showSsh(){revealPanel(sessionTools,sshHost);}
sshConnect.addEventListener('click',showSsh);
document.querySelector('#history-back-live').addEventListener('click',()=>closeHistory());
for(const control of document.querySelectorAll('.return-to-terminal')){
  control.addEventListener('click',()=>{
    toolPanelFocus.close(control.closest('details'));
  });
}

function cycleTabs(step){
  const ordered=orderedLocalTabs();
  const current=ordered.indexOf(epoch);
  const selected=current<0?(step>0?0:ordered.length-1):(ordered.length+current+step)%ordered.length;
  const target=ordered[selected];
  if(target===epoch)return;
  const start=()=>startLocalTab(target,{focusTerminal:true});
  // Drain current keyboard receipts before changing the pane attachment.
  if(deferPaneIntent(()=>canCycleTabs()&&localTabEpochs.has(target),start,
    ()=>{status.textContent='Input is still finishing. Try switching shells again.';}))return;
  return start();
}
const canCycleTabs=()=>!tabs.hidden&&!changingTab&&!recovery&&!restoringLocalLayout&&
  localTabEpochs.size>(owner?1:0);
const canUseHistory=()=>!!owner&&!changingTab&&!recovery&&!document.querySelector('#history-find-form').hidden;
function clickAction(label,id){
  const target=document.querySelector(id);
  return {label,enabled:()=>!target.hidden&&!target.disabled,run:()=>target.click()};
}
async function copyTerminalSelection(){
  const attachment=owner, selection=liveSelection?.snapshot();
  if(!attachment||!selection?.text)return;
  try{
    await invoke('copy_terminal_text',{text:selection.text});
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
const directionalPaneActions=['left','right','up','down'].map(direction=>({
  id:`pane:focus_${direction}`,shortcuts:[[`ctrl+alt+${direction}`, `Ctrl+Alt+${direction[0].toUpperCase()+direction.slice(1)}`]],
  label:`Focus pane ${direction}`,
  enabled:()=>directionalPane(direction)!==null&&!localTabInputPending(),
  unavailableReason:()=>directionalPane(direction)!==null&&localTabInputPending()
    ? 'Wait for the current terminal input to finish.' : 'No visible local pane in this direction.',
  run:()=>{
    const target=directionalPane(direction);
    if(target!==null)return selectWorkspacePane(target);
  },
}));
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
const eva=installEvaWorkCard(document,{
  invoke,Channel,getSelection:evaSelection,openTaskDraft:openEvaTaskComposer,openTaskAttention:openEvaTaskAttention,
  activateConversationPane:activateEvaConversationPane,
  readSendMode:()=>readPreference('aether.eva-send-mode'),
  writeSendMode:mode=>writePreference('aether.eva-send-mode',mode),
  fallbackFocus:()=>(input.disabled?canvas:imeInput).focus(),
  onAvailability:()=>commandPalette.refreshAvailability(),
});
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
const actions=[
  {id:'session:new',label:'New local shell',shortcuts:[['ctrl+shift+t','Ctrl+Shift+T']],shortcutTargets:[open,newTab],
    enabled:()=>owner?!newTab.disabled:!open.disabled,run:()=>(owner?newTab:open).click()},
  {id:'session:new_jsh',label:'New jsh shell',shortcutTargets:[openIntegrated,newJshTab],enabled:()=>owner?!newJshTab.disabled:!openIntegrated.disabled,
    run:()=>(owner?newJshTab:openIntegrated).click()},
  {id:'session:ssh',label:'Connect over SSH',enabled:()=>!sshConnect.disabled,run:showSsh},
  ...[['rename','Rename tab','#local-tab-rename-open'],['duplicate','Duplicate tab','#local-tab-duplicate'],['pin','Pin or unpin tab','#local-tab-pin'],['mark','Mark or unmark tab','#local-tab-mark'],['move_left','Move tab left','#local-tab-left'],['move_right','Move tab right','#local-tab-right']].map(([id,label,selector])=>({id:`session:${id}`,...clickAction(label,selector)})),
  clickAction('Restore shell tabs','#restore-local-layout'),
  clickAction('Reconnect view','#attach'),
  {id:'terminal:close_pane',shortcuts:[['ctrl+shift+w','Ctrl+Shift+W']],shortcutTargets:[close],...clickAction('Close shell','#close')},
  {id:'session:next',label:'Next tab',shortcuts:[['ctrl+tab','Ctrl+Tab'],['ctrl+pagedown','Ctrl+PageDown']],enabled:canCycleTabs,unavailableReason:()=> 'Requires at least two local shell tabs.',run:()=>cycleTabs(1)},
  {id:'session:prev',label:'Previous tab',shortcuts:[['ctrl+shift+tab','Ctrl+Shift+Tab'],['ctrl+pageup','Ctrl+PageUp']],enabled:canCycleTabs,unavailableReason:()=> 'Requires at least two local shell tabs.',run:()=>cycleTabs(-1)},
  {id:'terminal:split_vertical',label:'Split left and right',shortcuts:[['ctrl+shift+e','Ctrl+Shift+E']],shortcutTargets:[splitToggle],enabled:()=>!splitToggle.disabled,unavailableReason:()=> 'Requires two available local shell tabs.',run:()=>splitFocused('columns',{legacyFirst:true})},
  {id:'terminal:split_horizontal',label:'Split top and bottom',shortcuts:[['ctrl+shift+d','Ctrl+Shift+D']],enabled:()=>!splitToggle.disabled,unavailableReason:()=> 'Requires two available local shell tabs.',run:()=>splitFocused('rows',{legacyFirst:true})},
  clickAction('Divide terminal into columns','#split-focused-columns'),
  clickAction('Divide terminal into rows','#split-focused-rows'),
  clickAction('Toggle three panes','#split-three-local'),
  {id:'pane:zoom',label:'Maximize active pane',enabled:()=>!maximizedPane&&!maximizePane.hidden&&!maximizePane.disabled,
    unavailableReason:()=> 'Requires a visible split layout.',run:togglePaneMaximize},
  {label:'Restore split layout',enabled:()=>!!maximizedPane&&!maximizePane.disabled,run:togglePaneMaximize},
  ...directionalPaneActions,
  {label:'Return to one pane',enabled:()=>(nestedTree||splitEnabled||tripleIsVisible())&&!splitToggle.disabled,run:()=>setSplit(null)},
  {id:'search:open',label:'Search terminal history',shortcuts:[['ctrl+shift+f','Ctrl+Shift+F']],enabled:canUseHistory,unavailableReason:()=> 'The active terminal does not support history search.',run:()=>showHistory(true)},
  {id:'edit:copy',label:'Copy terminal selection',shortcuts:[['ctrl+shift+c','Ctrl+Shift+C']],
    enabled:()=>!!owner&&!copySelection.disabled,unavailableReason:()=> 'Select text in the attached terminal first.',run:copyTerminalSelection},
  ...[
    ['search','block:search','Find in completed commands'],
    ['compare','block:compare_selected','Review and compare command output'],
    ['markdown','block:export_selected_markdown','Export selected command records as Markdown'],
    ['json','block:export_selected_json','Export selected command records as JSON'],
    ['collapse','block:collapse_selected','Collapse selected command outputs'],
    ['expand','block:expand_selected','Expand selected command outputs'],
  ].map(([mode,id,label])=>({id,label,
    enabled:()=>!!localView()&&!document.querySelector('#command-blocks').hidden,
    unavailableReason:()=> 'Requires a visible local command-block view.',run:()=>blocks.openFromCommand(mode),
  })),
  {label:'Ask Eva',enabled:eva.available,run:()=>eva.open()},
  {label:'Explain selection with Eva',enabled:()=>eva.available()&&!!evaSelection(),
    unavailableReason:()=> 'Select text in the active local terminal first.',run:()=>eva.open({explain:true})},
  {label:'Show what needs your attention in Eva',enabled:eva.available,run:()=>eva.open({focusAttention:true})},
  {label:'Pause Eva cloud requests',enabled:eva.available,run:()=>eva.pauseCloud()},
  clickAction('Detach terminal view','#detach'),
  clickAction('Recover output snapshot','#recover'),
  clickAction('Terminal Chat','#terminal-chat-toggle'),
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
  actions.push({label,enabled:()=>!document.querySelector(id).hidden,run:()=>showTool(id)});
}
if(invoke)actions.push(clickAction('Remote Desktop','#remote-tab'));
const availableActions=actions.map(action=>({...action,
  enabled:()=>!terminalPanel.hidden&&(!action.enabled||action.enabled()),
  unavailableReason:()=>terminalPanel.hidden?'Switch to Terminal first.':action.unavailableReason?.(),
}));
if(invoke)availableActions.push({
  label:'Terminal',enabled:()=>terminalPanel.hidden,run:()=>document.querySelector('#terminal-tab').click(),
});
availableActions.push({id:'ui:shortcuts',...clickAction('Keyboard shortcuts','#shortcut-settings-open')});
const commandPalette=installTerminalShell(document,{
  actions:availableActions,
  isComposing:()=>ime.isComposing(),
  paletteScope:target=>pasteReviewPanel.hidden&&(target===document.body||
    !!target?.closest?.('#app-header, #terminal-main, #remote-panel')),
  keyboardScope:target=>!terminalPanel.hidden&&pasteReviewPanel.hidden&&
    (target===document.body||!!target?.closest?.('#terminal-stage, #app-header, #terminal-history')),
});
installShortcutSettings(document,invoke,commandPalette);
const appearanceReady=installAppearance(document,invoke,preferences=>{
  const oldHeight=CELL_HEIGHT;
  const metrics=configureTerminalFont(document,preferences);
  if(!metrics)return;
  const style=document.documentElement.style;
  style.setProperty('--terminal-font-family',metrics.family);
  style.setProperty('--terminal-font-size',`${metrics.size}px`);
  style.setProperty('--terminal-cell-width',`${metrics.width}px`);
  style.setProperty('--terminal-cell-height',`${metrics.height}px`);
  const frame=visibleLiveFrame();
  if(frame){
    paintTerminalFrame(frame);
    liveSelection?.refreshGeometry();
    describeCursor(frame);
  }
  for(const surface of [peerCanvas,historyCanvas,...passivePanes.map(pane=>pane.canvas)])repaintTerminalSurface(surface);
  history.refreshGeometry(oldHeight);
  document.dispatchEvent(new Event('aether-terminal-font'));
  requestFit();
});
document.querySelector('#remote-tab').addEventListener('click',()=>eva.close(false));
eva.start();
function paneDragCapture(number,kind){
  const mixed=isMixedTree()||workspacePaneKeys.remoteKey(number)||sshSession!==null;
  if((mixed?(!owner||!canSwitchSshView()||localTabInputPending()):(!canEditLocalTab()||!localStream?.ready))||settingSplit||ime.isComposing()||maximizedPane)return null;
  const binding=paneBinding(number),retained=binding?.owner;
  if(!retained||!['tab','pane'].includes(kind))return null;
  return {epoch:number,session:retained.session,targetOwner:retained,owner,layout:splitLayout,kind};
}
function paneDragValid(snapshot){
  return !!snapshot&&snapshot.owner===owner&&snapshot.layout===splitLayout&&
    snapshot.session===paneBinding(snapshot.epoch)?.owner.session&&snapshot.targetOwner===paneBinding(snapshot.epoch)?.owner&&!!paneDragCapture(snapshot.epoch,snapshot.kind);
}
async function applyDraggedTree(snapshot,next,parked=false){
  if(!paneDragValid(snapshot)||!paneRectangles(next))return;
  const previous={nestedTree,splitEnabled,splitEpochs,tripleEpochs},wasActive=parked&&snapshot.epoch===activePaneKey();
  nestedTree=paneRectangles(next).size>1?next:null;splitEnabled=false;splitEpochs=[];tripleEpochs=[];
  splitLayout=allocateLayoutToken();settingSplit=true;renderSplit();
  try{
    if(wasActive){
      const survivor=paneRectangles(next).keys().next().value;
      await selectWorkspacePane(survivor);
      if(changingTab||activePaneKey()!==survivor)throw new Error('The retained sibling could not be activated.');
    }
    if(localStream)await syncObserver(localStream);
  }catch(error){
    nestedTree=previous.nestedTree;splitEnabled=previous.splitEnabled;splitEpochs=previous.splitEpochs;tripleEpochs=previous.tripleEpochs;
    splitLayout=allocateLayoutToken();renderSplit();
    if(localStream)try{await syncObserver(localStream);}catch{ /* Recovery retains the same PTYs. */ }
    status.textContent=`Pane move unavailable: ${String(error?.message??error)}`;
  }finally{settingSplit=false;renderSplit();recordLocalLayout();}
}
const paneDrag=installPaneDrag(document,{
  capture:paneDragCapture,valid:paneDragValid,tabBar:tabList,tabBars:[tabList,sshTabList],
  targets:()=>[
    {element:activePane,epoch:activePaneKey()},
    ...(observerTarget()?[{element:peerPane,epoch:observerTarget().epoch}]:[]),
    ...passivePanes.flatMap(({section},index)=>section.hidden?[]:[{element:section,epoch:passiveTargets[index]?.epoch}]),
  ].filter(target=>!target.element.hidden&&Number.isInteger(target.epoch)),
  move:(snapshot,target,edge)=>{
    const tree=currentPaneTree();
    if(!paneRectangles(tree)?.has(target)||snapshot.epoch===target)return;
    const pruned=removePaneTree(tree,snapshot.epoch);
    const next=splitPaneTree(pruned,target,snapshot.epoch,['left','right'].includes(edge)?'columns':'rows',['left','top'].includes(edge));
    return next&&applyDraggedTree(snapshot,next);
  },
  park:snapshot=>{
    const tree=currentPaneTree();
    if((paneRectangles(tree)?.size??0)<2||!paneRectangles(tree).has(snapshot.epoch))return;
    return applyDraggedTree(snapshot,removePaneTree(tree,snapshot.epoch),true);
  },
});
globalThis.addEventListener?.('blur',()=>paneDrag.cancel());
renderTerminalStage();
void Promise.resolve(appearanceReady).then(claimSshReload).then(()=>initializeStartup({
  invoke,
  canOpen:()=>!owner&&epoch===null&&!changingTab&&!restoringLocalLayout&&!open.disabled,
  noRestore:()=>{
    if(savedLayout||savedWorkspace)protectSavedLayout=true;
    savedLayout=savedWorkspace=null;
    renderSavedLayout();
  },
  open:async configuration=>{await openShell({configuration});return!!owner;},
  showBlocks:()=>blocks.openFromCommand('browse'),
  report:message=>{status.textContent=message;},
}));

installPaneGit(document, {
  invoke,
  getOwner:()=>owner&&sshSession===null?owner:null,
  getPanes:()=>[
    {id:'active-pane',epoch},
    ...(nestedIsVisible()||tripleIsVisible()?passiveTargets.flatMap((target,index)=>workspacePaneKeys.remoteKey(target?.epoch)?[]:[{id:`preview-pane-${index+1}`,epoch:target?.epoch}]):
      observerTarget()?[{id:'peer-pane',epoch:observerTarget().epoch}]:[]),
  ],
});

layoutDirectories=installLayoutDirectories({invoke,getOwner:()=>localView(),
  getTabs:()=>[...localTabOwners].map(([epoch,owner])=>({epoch,session:owner.session})),
  onDirectories:rows=>{
    let changed=false;
    for(const row of rows){
      if(row.cwd===null||localTabOwners.get(row.epoch)?.session!==row.session)continue;
      if(localTabDirectories.get(row.epoch)!==row.cwd){localTabDirectories.set(row.epoch,row.cwd);changed=true;}
    }
    if(changed&&!protectSavedLayout)persistLocalLayout(false);
  },
});
installTerminalNotifications(document, invoke);
const sshClipboardView=()=>owner&&owner.session===sshSession?activeSshView:null;
terminalClipboard=installTerminalClipboard(document,{invoke,
  getOwner:()=>localView()??(sshClipboardView()?owner:null),getSshView:sshClipboardView,
  canWrite:()=>!terminalPanel.hidden&&!changingTab&&!recovery&&!switchingSshView&&!input.disabled,
});
if(invoke)terminalFiles=installSshFiles(document,invoke,{getTerminal:()=>{
  if(terminalPanel.hidden||switchingSshView||changingTab||recovery||restoringLocalLayout)return null;
  const local=localView();
  if(local)return {owner:local,location:'local'};
  return sshClipboardView()?{owner,location:'ssh'}:null;
}});


function saveCurrentWorkspace(local,epochs){
  if(!sshTabsById.size){
    if(!saveMixedWorkspaceLayout(null))return false;
    savedWorkspace=null;
    return true;
  }
  const views=epochs.map((number,localIndex)=>{
    if(!workspaceLocalIds.has(number))workspaceLocalIds.set(number,crypto.randomUUID().replaceAll('-',''));
    return {id:workspaceLocalIds.get(number),kind:'local',localIndex};
  });
  for(const record of sshTabsById.values()){
    // An unconfirmed open must never replace the last reconnectable checkpoint.
    if(!record.catalogId)return false;
    views.push({id:record.id.replaceAll('-',''),kind:'ssh',catalogId:record.catalogId});
  }
  const active=activeSshView?activeSshView.replaceAll('-',''):workspaceLocalIds.get(epoch)??views[0].id;
  const next={version:1,local,views,order:views.map(view=>view.id),active};
  if(isMixedTree()){
    const convert=node=>Object.hasOwn(node,'epoch')?{viewId:workspacePaneKeys.remoteKey(node.epoch)?workspacePaneKeys.view(node.epoch).replaceAll('-',''):workspaceLocalIds.get(node.epoch)}:{arrangement:node.arrangement,share:node.share,first:convert(node.first),second:convert(node.second)};
    next.tree=convert(nestedTree);
  }
  if(saveMixedWorkspaceLayout(next)){savedWorkspace=next;return true;}
  return false;
}
async function restoreWorkspace(){
  if(restoreLayout.disabled||owner||localTabEpochs.size||mixedRestoreInProgress)return;
  const checkpoint=savedWorkspace;
  if(checkpoint.views.every(view=>view.kind==='local')){
    savedLayout=checkpoint.local;
    return restoreLocalSavedLayout();
  }
  mixedRestoreInProgress=true;protectSavedLayout=true;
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
      for(const view of checkpoint.views)if(view.kind==='local')workspaceLocalIds.set(epochs[view.localIndex],view.id);
    }
    for(const viewId of checkpoint.order){
      const view=checkpoint.views.find(item=>item.id===viewId);
      if(view.kind!=='ssh')continue;
      try{
        await parkCurrentTerminalView();
        const receipt=await invoke('ssh_terminal',{action:{operation:'restore_view',id:view.catalogId}});
        if(!receipt?.response||receipt.error)throw Error(receipt?.error??'SSH restore was not confirmed.');
        // Native restore_saved always provides a read-only snapshot. Acknowledge
        // it using the established snapshot path before presenting the view.
        const attachment=acceptOwner(receipt.response.owner);
        const record=rememberSshView(receipt.view_id,receipt.response.destination??'Saved SSH shell',attachment,view.catalogId);
        if(!record)throw Error('Invalid saved SSH view identity.');
        await showManagedSsh({...receipt.response,input_allowed:false},receipt.view_id,record.destination,true,view.catalogId,true);
        if(view.id!==receipt.view_id)removeSshView(view.id);
        record.disconnected=false;
        runtimeViews.set(view.id,receipt.view_id);
      }catch(error){
        const record=rememberSshView(view.id,'Saved SSH shell',null,view.catalogId);
        if(record){record.disconnected=true;record.button.textContent='Saved SSH terminal · Disconnected';}
        throw error;
      }
    }
    if(checkpoint.tree){
      const leafKey=id=>{const view=checkpoint.views.find(view=>view.id===id);return view.kind==='local'?orderedLocalTabs()[view.localIndex]:workspacePaneKeys.remote(runtimeViews.get(id));};
      const convert=node=>Object.hasOwn(node,'viewId')?{epoch:leafKey(node.viewId)}:{arrangement:node.arrangement,share:node.share,first:convert(node.first),second:convert(node.second)};
      nestedTree=convert(checkpoint.tree);splitEnabled=false;splitEpochs=[];tripleEpochs=[];
    }
    const active=checkpoint.views.find(view=>view.id===checkpoint.active);
    if(active.kind==='local'){
      await parkCurrentTerminalView();await focusLocalView(orderedLocalTabs()[active.localIndex]);
    }else if(runtimeViews.get(active.id)!==activeSshView){
      await parkCurrentTerminalView();await reopenSshTab(sshTabsById.get(runtimeViews.get(active.id)));
    }
    complete=true;status.textContent='Restored saved workspace. SSH terminals are read only.';
  }catch(error){status.textContent=`Workspace restore incomplete. ${String(error?.message??error)} The previous checkpoint is retained.`;}
  finally{
    mixedRestoreInProgress=false;protectSavedLayout=!complete;
    if(complete)recordLocalLayout();
    renderLocalTabs();renderSavedLayout();
  }
}


function selectWorkspacePane(key){
  const binding=paneBinding(key);
  if(!binding)return;
  if(binding.viewId)return selectSshTab(sshTabsById.get(binding.viewId));
  return sshSession!==null?inSshSwitch(()=>focusLocalView(key)):startLocalTab(key,{focusTerminal:true});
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
  const next=splitPaneTree(tree,active,added,arrangement);
  if(!next)return;
  nestedTree=next;splitEnabled=false;splitEpochs=[];tripleEpochs=[];splitLayout=allocateLayoutToken();
  renderSplit();if(localStream)await syncObserver(localStream);recordLocalLayout();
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
