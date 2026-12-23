import { installTerminalKeys } from './terminal-keys.js';
import {acceptChannelFrame, channelCounter} from './frames-v4.js';
import {CELL_WIDTH,CELL_HEIGHT,TERMINAL_FONT,clearPaint,paint} from './frames.js';
import {installIme} from './ime.js';
import {installPasteReview} from './paste.js';
import {canPaintVim9, paintVim9} from './vim9-canvas.js';
import {installProjectTools} from './vim9-project.js';
import {installVimSurface} from './vim9-surface.js';
import {vimMotion} from './vim9-motion.js';

const POLL_MS = 96;
const VIM9_PAINT_OPTIONS=Object.freeze({ownedOpaqueContext:true});
const utf8 = new TextEncoder();

// Use layout pixels here, just like the canvas before its backing transform.
// Keep WebKit's real typing field at the insertion point. Only the visible
// preedit can slide to the left when it would cover a neighbouring split.
export function vimInputLayers(input, preedit) {
  let left = 0, right = 0, x = 0, y = 0, moved = false;
  function align() {
    if (!preedit.hidden) preedit.style.left = `${Math.max(left, Math.min(x, right - preedit.offsetWidth))}px`;
  }
  return {
    place(cursor, view, metrics, shift = 0) {
      left = metrics.origin_x + view.column * CELL_WIDTH;
      right = left + view.columns * CELL_WIDTH;
      const nextX = Math.max(left, Math.min(right - CELL_WIDTH, metrics.origin_x + cursor.column * CELL_WIDTH));
      const row = Math.max(view.row, Math.min(view.row + view.rows - 1, cursor.row + shift));
      const nextY = metrics.origin_y + row * CELL_HEIGHT;
      moved ||= x !== nextX || y !== nextY;
      x = nextX;
      y = nextY;
      input.style.top = preedit.style.top = `${y}px`;
      input.style.left = `${x}px`;
      input.style.maxWidth = `${right - x}px`;
      preedit.style.maxWidth = `${right - left}px`;
      align();
    },
    syncInsertCaret(ime) {
      // WebKitGTK can keep the Wayland cursor rectangle from the last
      // selection change when CSS moves an empty textarea. Recreate only
      // this field's own collapsed caret, without changing focus or text.
      if (!moved || !ime.isSettled() || !preedit.hidden || input.value ||
          input.ownerDocument?.activeElement !== input) return;
      const selection = input.ownerDocument.getSelection();
      if (!selection?.isCollapsed || selection.rangeCount !== 1 ||
          selection.anchorNode?.childNodes[selection.anchorOffset] !== input) return;
      moved = false;
      selection.removeAllRanges();
      input.setSelectionRange(0, 0);
    },
    show(text) {
      preedit.textContent = text;
      preedit.hidden = !text;
      align();
    },
  };
}

// Feedback for native Codex shortcuts belongs to the originating attachment.
// Keep it out of the status bar so long help text wraps without resizing the PTY.
export function createPreviewNotice(node, getOwner) {
  let source = null, timer = null;
  function clear() {
    clearTimeout(timer);
    source = timer = null;
    node.textContent = '';
  }
  return {
    show(session, message) {
      const owner = getOwner();
      if (!owner || owner.session !== session || typeof message !== 'string' || !message) return;
      clearTimeout(timer);
      source = owner;
      node.textContent = message;
      timer = setTimeout(clear, Math.min(12000, Math.max(2400, message.length * 80)));
    },
    updateOwner() {
      if (source && source !== getOwner()) clear();
    },
  };
}

function installVim9(document, invoke) {
  const byId = id => document.getElementById(id);
  const root = byId('vim9-workbench');
  const open = byId('vim9-open');
  const openProject = byId('vim9-open-project');
  const save = byId('vim9-save');
  const quit = byId('vim9-quit');
  const release = byId('vim9-release');
  const fallback = byId('vim9-fallback');
  const viewport = byId('vim9-viewport');
  const stack = byId('vim9-screen');
  const terminalCanvas = byId('vim9-terminal');
  const guiCanvas = byId('vim9-render');
  const input = byId('vim9-input');
  const preedit = byId('vim9-preedit');
  const report = byId('vim9-status');
  let current = null, terminal = null, native = null, timer = null, busy = false;
  let projectPicker = false, shellChanged = false;
  const shellNotice = detail => document.dispatchEvent(new CustomEvent('aether-shell-editor',{detail}));
  let paintedRender = null, paintedScale = null, paintedFont = null;
  let paintedTerminal = null, terminalScale = null, terminalFont = null;
  let inputQueue = Promise.resolve(), inputPending = 0;
  let polling=null,activeUntil=0;
  const command = (action, fields = {}) => invoke('local_vim9', {request: {action, ...fields}});
  const inputEntry = () => current?.ptyLive ? current.entryId : null;
  const project = installProjectTools(document, async (name, fields) => {
    await inputQueue;
    if (!current?.connected || inputEntry() !== fields.entryId) throw Error('The Vim project changed.');
    return command(name, fields);
  },()=>{if(inputEntry()&&root.open)input.focus();});
  const error = message => { byId('vim9-error').textContent = message; };
  function sendText(text,entryId) {
    if (text.length > 4096 || utf8.encode(text).length > 4096) {
      error('Vim input exceeds 4096 bytes.');
      return;
    }
    enqueue('text',{text},entryId);
  }
  const keyboard = installTerminalKeys({
    getOwner: inputEntry,
    send: (event,receipt,permit) => enqueue('keyEvent',{event},inputEntry(),receipt,permit),
    sendText,
  });
  const layers = vimInputLayers(input, preedit);
  const ime = installIme(input, {
    getEpoch: inputEntry,
    commit: sendText,
    typed: keyboard.text,
    onCompose: () => { keyboard.clearText(); surface.cancel(); motion.stop(); },
    preedit: layers.show,
    afterEnd: callback => requestAnimationFrame(callback),
    // Queue a confirmed word before a following click can transfer focus.
    // Only an ambiguous echo needs the extra WebKit paint turns.
    deferEchoOnly: true,
    canCommit: () => root.open && !document.hidden && document.activeElement === input,
    compositionFocused: () => document.hasFocus(),
  });
  // Wayland WebKit may echo unconfirmed pinyin just before focus moves.
  // Revoke that echo before a click can target another window or command.
  document.addEventListener('pointerdown', event => {
    if (event.target !== input) ime.cancelPreedit();
  }, true);
  const paste = installPasteReview({
    panel: byId('vim9-paste-review'), preview: byId('vim9-paste-preview'), escaped: byId('vim9-paste-escaped'),
    confirm: byId('vim9-paste-confirm'), cancel: byId('vim9-paste-cancel'),
    getEpoch: inputEntry, send: (text, entryId) => enqueue('paste', {text}, entryId), onError: error,
  });
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const motion = vimMotion(display => {
    if (!paintedRender || guiCanvas.hidden) return;
    const metrics = {...native.metrics,cell_width:CELL_WIDTH,line_height:CELL_HEIGHT};
    paintVim9(guiCanvas,paintedRender,metrics,paintedScale,{...VIM9_PAINT_OPTIONS,font:paintedFont,motion:display});
    const cursor = display.cursor ?? paintedRender.cursor;
    if (cursor) {
      const view = paintedRender.windows.find(win => win.window === paintedRender.window)?.view ?? paintedRender.view;
      layers.place(cursor,view,metrics,display.offsets.get(paintedRender.window));
    }
  }, () => !document.hidden && root.open && !ime.isComposing(), () => !reduced?.matches);
  reduced?.addEventListener('change', () => { surface.cancel(); motion.stop(); });
  const surface=installVimSurface({
    motion,viewport,canvas:terminalCanvas,getEntry:inputEntry,report:error,polling:()=>!!polling,
    focus:()=>input.focus({preventScroll:true}),
    getSurface:()=>current?.connected&&inputEntry()&&!guiCanvas.hidden&&!fallback.checked&&
        paintedRender===native?.frame&&!ime.isComposing()&&byId('vim9-paste-review').hidden?
      {native,terminal,canvas:guiCanvas,entry:inputEntry(),offsets:motion.offsets}:null,
    send:enqueue,
  });

  function wake(){
    const entry=inputEntry();
    if(!entry)return;
    const now=performance.now(),idle=now>=activeUntil;
    activeUntil=now+240;
    if(!polling&&idle){clearTimeout(timer);timer=setTimeout(()=>void poll(entry),8);}
  }

  function enqueue(action, fields, entryId = inputEntry(), receipt, permit) {
    if (!entryId || inputEntry() !== entryId) return;
    if (inputPending >= 64) { error('Vim input queue is full.'); return; }
    inputPending++;
    inputQueue = inputQueue.then(async () => {
      if (inputEntry() !== entryId || (permit && !permit())) return;
      const result = await command(action, {entryId, ...fields});
      receipt?.(result.kind === 'keyReport' && result.value === true);
      if(entryId===inputEntry())wake();
    }).catch(reason => {
      if (inputEntry() === entryId) error(String(reason));
    }).finally(() => { inputPending--; });
    return inputQueue;
  }

  function controls() {
    open.disabled = busy || (!!current&&(!current.connected||!current.ptyLive));
    openProject.disabled = busy || !!current;
    openProject.hidden = !!current;
    const label=current?'Open file':'Open local file in Vim9';
    if(open.textContent!==label)open.textContent=label;
    save.disabled = quit.disabled = busy || !current?.connected || !current?.ptyLive;
    release.disabled = busy || !current?.drained;
    release.hidden = !current?.exited;
    fallback.disabled = !current;
    input.disabled = !inputEntry();
    viewport.hidden = !current;
    const body=byId('vim9-body');
    if(current?.ptyLive&&current.connected)body.dataset.vimLive='';
    else delete body.dataset.vimLive;
  }

  function paintView() {
    const frame = native?.frame;
    const nativeMetrics = native?.metrics && {...native.metrics,cell_width:CELL_WIDTH,line_height:CELL_HEIGHT};
    const showNative = current?.connected && current.ptyLive && !fallback.checked && canPaintVim9(frame, nativeMetrics, terminal);
    const scale = globalThis.devicePixelRatio || 1;
    if (terminal&&(paintedTerminal!==terminal||terminalScale!==scale||terminalFont!==TERMINAL_FONT)){
      paint(terminalCanvas, terminal);
      paintedTerminal=terminal;terminalScale=scale;terminalFont=TERMINAL_FONT;
    }
    guiCanvas.hidden = !showNative;
    if (!showNative) {
      surface.cancel();
      motion.clear();
      paintedRender = null;
    } else if (paintedRender !== frame || paintedScale !== scale || paintedFont !== TERMINAL_FONT) {
      const continuous = paintedScale === scale && paintedFont === TERMINAL_FONT;
      if (!continuous) surface.cancel();
      if (paintedRender && !ime.isSettled() &&
          (paintedRender.window !== frame.window || paintedRender.buffer !== frame.buffer)) ime.reset();
      paintedRender = frame;
      paintedScale = scale;
      paintedFont = TERMINAL_FONT;
      try {
        motion.update(frame,continuous);
        if (frame.mode === 'i' && frame.cursor?.visible && !motion.offsets.size) layers.syncInsertCaret(ime);
      }
      catch (reason) { motion.clear(); paintedRender = null; guiCanvas.hidden = true; throw reason; }
    }
    stack.dataset.source = showNative ? 'vim9' : current?.ptyLive ? 'terminal' : 'stale';
    const liveLabel = showNative ? 'Vim buffer' : current?.ptyLive ? 'Live terminal' :
      current?.exited ? 'Vim exited · retained terminal image' : 'Vim PTY unavailable · retained terminal image';
    if (current) {
      const label = liveLabel+(current.file?' · '+current.file:'')+(current.mode?' · '+current.mode:'')+(current.modified?' · Modified':'');
      if(report.textContent!==label)report.textContent=label;
      if(byId('terminal-tools').dataset.center==='vim9-workbench' && current.ptyLive && current.connected){
        const heading=byId('center-heading');
        const filename=(current.file||'').split('/').pop() || 'Vim';
        const title=(current.modified?'● ':'')+filename;
        if(heading.textContent!==title)heading.textContent=title;
        if(heading.title!==label)heading.title=label;
      }
    }
    if (!showNative && terminal) layers.place({row:terminal.cursor_row,column:terminal.cursor_col},
      {row:0,column:0,rows:terminal.rows.length,columns:terminal.cols},{origin_x:0,origin_y:0});
  }

  function apply(response) {
    if (response.kind === 'idle') {
      clearTimeout(timer);
      surface.reset();motion.clear();polling=null;
      current = terminal = native = null;
      projectPicker = false;
      project.update(null);
      paintedRender = null;
      paintedTerminal = null;
      fallback.checked = false;
      ime.reset();
      keyboard.reset();
      paste.reset();
      clearPaint(terminalCanvas);
      guiCanvas.hidden = true;
      report.textContent = 'Choose a local file or project to open in Vim9.';
      if(byId('terminal-tools').dataset.center==='vim9-workbench'){
        byId('center-heading').textContent='Vim9 Workbench';
        byId('center-heading').removeAttribute('title');
      }
      controls();
      return;
    }
    if (response.kind !== 'state') throw Error('Invalid Vim9 workbench receipt.');
    const view = response.value;
    if (current && (view.entryId !== current.entryId || view.owner.session !== current.owner.session ||
        view.owner.epoch !== current.owner.epoch || view.owner.generation !== current.owner.generation)) {
      throw Error('A Vim9 receipt belonged to a retired entry.');
    }
    if (view.terminal) terminal = acceptChannelFrame(terminal, view.terminal, view.owner, true);
    if (view.render) {
      const generation = channelCounter(view.render.generation);
      if (!native || generation > channelCounter(native.generation)) native = view.render;
    }
    const opened=!current?.ptyLive&&view.ptyLive;
    if(opened)projectPicker=!!view.projectEntry&&root.open;
    current = view;
    project.update(view);
    if (view.error) error(view.error);
    controls();
    paintView();
    if(opened)surface.fit();
    if(opened && view.shellSession && !view.drained) {
      shellNotice({session:view.shellSession,opened:true});
    }
    if(projectPicker && view.connected) {
      projectPicker = false;
      if(root.open && (document.activeElement===input || opened)) project.shortcut('find');
    }
    clearTimeout(timer);
    const interval=document.hidden?480:performance.now()<activeUntil?16:POLL_MS;
    if (!view.drained) timer = setTimeout(() => void poll(view.entryId), interval);
    else if(view.shellSession) timer = setTimeout(() => void finishShell(view),0);
  }

  async function finishShell(view) {
    if(current!==view || !view.drained || !view.shellSession)return;
    if(busy) {
      timer=setTimeout(()=>void finishShell(view),POLL_MS);
      return;
    }
    await action('release',view.entryId);
    if(!current)shellNotice({session:view.shellSession,opened:false});
  }

  async function poll(entryId) {
    if(polling||current?.entryId!==entryId)return;
    polling=entryId;
    try {
      // A poll acknowledges the displayed generation and retires the previous
      // one. Don't let it overtake a queued mouse or wheel event for that frame.
      await surface.flushPointerWrites(entryId);
      if(current?.entryId!==entryId)return;
      const receipt = await command('poll', {entryId, terminalRevision: terminal?.revision ?? null, renderGeneration: native?.generation ?? null,
        toolsRevision: project.revision()});
      if (current?.entryId === entryId) apply(receipt);
    } catch (reason) {
      if (current?.entryId !== entryId) return;
      error(String(reason));
      timer = setTimeout(() => void poll(entryId), POLL_MS);
    } finally {
      if(polling===entryId){
        polling=null;
        surface.afterPoll();
      }
    }
  }

  async function action(name, expected = null) {
    if (busy) return;
    busy = true;
    controls();
    error('');
    try {
      if (expected) await inputQueue;
      if (expected && current?.entryId !== expected) return;
      const response = await command(name, expected ? {entryId: expected} : {});
      // Only a fresh native inspection may replace a shell entry. An old
      // poll or an input receipt must never switch the target of an edit.
      const replaced = name==='inspect' && current?.shellSession && response.kind==='state' &&
        response.value.shellSession && current.entryId!==response.value.entryId;
      const refocus = replaced && root.open && (document.activeElement===input || document.activeElement===document.body);
      if(replaced)apply({kind:'idle'});
      if (response.kind !== 'accepted') apply(response);
      if(refocus && inputEntry() && !document.querySelector('dialog[open]'))input.focus();
      if (name.startsWith('open') && inputEntry() && !byId('vim9-project').open) input.focus();
    } catch (reason) { error(String(reason)); }
    finally {
      busy = false;
      controls();
      if(shellChanged)inspectShell();
    }
  }

  function inspectShell() {
    shellChanged=busy;
    if(!busy)void action('inspect');
  }

  open.addEventListener('click', () => void action(current?'openBuffer':'open',current?.entryId));
  openProject.addEventListener('click', () => void action('openProject'));
  save.addEventListener('click', () => void action('save', current?.entryId));
  quit.addEventListener('click', () => void action('quit', current?.entryId));
  release.addEventListener('click', () => void action('release', current?.entryId));
  fallback.addEventListener('change',()=>{surface.cancel();paintView();});
  document.addEventListener('aether-terminal-font',()=>{paintView();surface.fit();});
  terminalCanvas.addEventListener('click', () => { if (inputEntry()) input.focus(); });
  // A picker activation can return focus before the physical key is released.
  // Do not feed autorepeat from that same key press into a different buffer.
  let toolKey=null;
  root.addEventListener('keyup',event=>{
    if(toolKey===event.key)toolKey=null;
  },true);
  root.addEventListener('keydown',event=>{
    if(!event.repeat && ['Enter','Escape',' '].includes(event.key))toolKey=event.target===input?null:event.key;
    if(event.target===input && event.repeat && event.key===toolKey){
      event.preventDefault();event.stopPropagation();return;
    }
    if(ime.isComposing()||event.isComposing||event.keyCode===229||event.key==='Process'||
       event.key==='Dead'||event.getModifierState?.('AltGraph')||!byId('vim9-paste-review').hidden||!root.open||
       event.target!==input&&event.target.closest?.('input,textarea,select,[contenteditable]'))return;
    if (!['Alt','Control','Shift','Meta'].includes(event.key)) {
      const navigation = !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
        ['h','j','k','l','ArrowDown','ArrowUp','ArrowLeft','ArrowRight'].includes(event.key);
      motion.interrupt(navigation);
      surface.cancel();
    }
    const shortcut=project.binding(event,current?.mode);
    if(!shortcut||shortcut!=='open'&&(!current?.connected||!inputEntry())||shortcut==='open'&&open.disabled)return;
    event.preventDefault();event.stopPropagation();
    if(event.repeat||busy)return;
    error('');
    if(shortcut==='open')open.click();
    else if(shortcut==='save')save.click();
    else project.shortcut(shortcut);
  },true);
  input.addEventListener('keydown', event => {
    keyboard.clearText();
    if (event.defaultPrevented || !inputEntry() || ime.isComposing() || event.isComposing || event.keyCode === 229 ||
        event.getModifierState?.('AltGraph') || event.key === 'Dead' || event.key === 'Process' ||
        paste.handleOriginKey(event)) return;
    // Ctrl+V is Vim's block-visual key. The desktop paste shortcut is distinct.
    if (!event.altKey && ((event.key === 'Insert' && event.shiftKey && !event.ctrlKey && !event.metaKey) ||
        (event.key.toLowerCase() === 'v' && (event.metaKey || event.ctrlKey && event.shiftKey)))) {
      paste.guardSubmit();
      return;
    }
    if (keyboard.down(event,true)) event.preventDefault();
  });
  input.addEventListener('keyup',keyboard.up);
  function retireInput() {
    keyboard.reset();
    ime.reset();
    surface.cancel();
    motion.stop();
  }
  input.addEventListener('blur',retireInput);
  globalThis.addEventListener?.('blur',retireInput);
  document.addEventListener('visibilitychange',()=>{if(document.hidden)retireInput();});
  input.addEventListener('paste', event => {
    if (!inputEntry()) return;
    event.preventDefault();
    paste.offer(event.clipboardData?.getData('text/plain') || '', input);
  });
  paste.bindMenu({
    canvas:terminalCanvas,button:byId('vim9-paste-menu'),origin:input,
    available:()=>root.open&&!busy&&!ime.isComposing(),
    read:()=>invoke('read_terminal_paste'),
  });
  globalThis.addEventListener?.('blur',paste.cancelReads);
  root.hidden = false;
  const ready = action('inspect');
  const Channel=globalThis.window?.__TAURI__?.core?.Channel;
  if(typeof Channel==='function') {
    const stream=new Channel();
    stream.onmessage=async notice=>{
      if(notice.error||typeof notice.preview==='string'){shellNotice(notice);return;}
      await ready;
      inspectShell();
    };
    void invoke('watch_vim9_shell',{stream}).catch(()=>error('Shell Vim integration unavailable.'));
  }
  byId('terminal-tools').addEventListener('aether-center-change',()=>{
    byId('center-heading').removeAttribute('title');
    if(inputEntry() && byId('terminal-tools').dataset.center==='vim9-workbench'){
      requestAnimationFrame(()=>{
        if(inputEntry()&&root.open&&byId('terminal-tools').dataset.center==='vim9-workbench'&&
           document.activeElement===byId('center-heading'))input.focus();
      });
    }
  });
  async function fromLaunch(apply) {
    await ready;
    if (!current && !apply) return;
    document.dispatchEvent?.(new CustomEvent('aether-open-tool', {detail:'vim9-workbench'}));
    root.open = true;
    if (!current) await action('openLaunch');
    else if (inputEntry()) input.focus();
  }
  async function fromSnapshot(reference, line, column) {
    await ready;
    if (busy || current) throw Error('Finish the current Vim9 workbench before opening a preview.');
    busy = true;
    controls();
    try {
      const response = await command('openSnapshot', {reference, line, column});
      apply(response);
      if (!inputEntry()) return false;
      document.dispatchEvent?.(new CustomEvent('aether-open-tool', {detail:'vim9-workbench'}));
      root.open = true;
      input.focus();
      return true;
    } finally { busy = false; controls(); }
  }
  return {fromLaunch, fromSnapshot};
}

const invoke = globalThis.window?.__TAURI__?.core?.invoke;
const workbench = invoke ? installVim9(document, invoke) : null;
export const openVim9Snapshot = workbench?.fromSnapshot ?? null;
export const openVim9Launch = workbench?.fromLaunch ?? null;
