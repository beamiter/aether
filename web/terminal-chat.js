import {captureHeldKeys, holdReviewKey} from './shortcut-settings.js';
import {channelCounter} from './frames-v4.js';
import {installRunningCommand, validateRunningCommand} from './terminal-running.js';

const requiresIntegration = mode => mode === 'block' || mode === 'unified';
const surfaces = new Set(['prompt', 'running', 'fullscreen', 'passthrough']);
const labels = {prompt: 'Shell prompt', running: 'Command running', passthrough: 'Live terminal'};

export function validateChatStatus(chat) {
  if (chat === undefined) return;
  if (!chat || !surfaces.has(chat.surface) || (chat.surface === 'prompt') !== (chat.prompt !== null)) {
    throw new Error('invalid local terminal Chat status');
  }
  if (chat.prompt !== null) channelCounter(chat.prompt);
  if (chat.newest_completed !== null) channelCounter(chat.newest_completed);
  if (chat.running !== undefined) validateRunningCommand(chat);
}

export function installTerminalChat(document, {getOwner, blocks, canSend, startSend, sendEnter, focusTerminal, revealCursor, onModeChange, integrated, interrupt, announce}) {
  const running = installRunningCommand(document,{getOwner,canSend,focusTerminal,revealCursor,interrupt,announce});
  const toggle = document.querySelector('#terminal-chat-toggle');
  const pane = document.querySelector('#active-pane');
  const send = document.querySelector('#terminal-chat-send');
  const dock = document.querySelector('#terminal-chat-dock');
  const label = document.querySelector('#terminal-chat-surface');
  const legacyInput = document.querySelector('#command');
  const transcript = document.querySelector('#terminal-chat-transcript');
  const blockHome = document.querySelector('#command-block-home');
  const blockControls = document.querySelector('#command-blocks');
  const modes = new Map([
    ['terminal', document.querySelector('#terminal-shell-mode')],
    ['block', document.querySelector('#terminal-block-mode')],
    ['unified', document.querySelector('#terminal-unified-mode')],
    ['chat', toggle],
  ]);
  const selectedSessions = new Map();
  let owner = null, mode = 'terminal', lastStatus = null, sent = null, sending = null;
  let readingPaste = false, press = null;
  let lastPresentation = null;
  const currentStatus = () => owner === lastStatus?.owner ? lastStatus.info : null;

  function selection(session) {
    if (selectedSessions.has(session)) return selectedSessions.get(session);
    try {
      const value = globalThis.sessionStorage?.getItem(`aether.terminal-mode.${session}`);
      if (modes.has(value)) return value;
    } catch { /* Storage is optional. */ }
    return 'terminal';
  }

  function setSelection(session, value) {
    const next = modes.has(value) ? value : 'terminal';
    selectedSessions.set(session, next);
    try {
      const key = `aether.terminal-mode.${session}`;
      if (next === 'terminal') globalThis.sessionStorage?.removeItem(key);
      else globalThis.sessionStorage?.setItem(key, next);
    } catch { /* Keep the preference in memory. */ }
  }

  function updateSend() {
    const disabled = send.hidden || readingPaste || !!sending || sent === currentStatus()?.chat?.prompt || !canSend();
    if (send.disabled !== disabled) send.disabled = disabled;
  }

  function render() {
    const shellStatus = currentStatus();
    const selected = mode !== 'terminal';
    const chat = selected ? shellStatus?.chat : null;
    const surface = selected ? chat?.surface ?? 'passthrough' : '';
    const showTranscript = surface === 'prompt' || surface === 'running' ||
      (surface === 'passthrough' && shellStatus?.exited && chat?.newest_completed != null);
    const previousSurface = pane.dataset.chatSurface;
    const changed = surface !== previousSurface || pane.dataset.presentation !== mode;
    if (changed && previousSurface === 'prompt') blocks.rememberPosition?.();
    if (surface !== previousSurface) pane.dataset.chatSurface = surface;
    if (selected !== Boolean(previousSurface)) (selected ? transcript : blockHome).append(blockControls);
    if (pane.dataset.presentation !== mode) pane.dataset.presentation = mode;
    const supportsBlocks = !!owner && integrated();
    const modeTitles = {
      terminal: 'Show the live terminal',
      block: supportsBlocks ? 'Command blocks · separate cards with per-block output scroll' : 'Command blocks · requires a local jsh session',
      unified: supportsBlocks
        ? 'Unified continuous transcript · Ctrl+Shift+[/] browse, Shift+↑/↓ select, Ctrl+Enter rerun, Delete remove'
        : 'Continuous command and output history · requires a local jsh session',
      chat: supportsBlocks ? 'Terminal Chat · conversational command transcript' : 'Terminal Chat · jsh provides a command transcript',
    };
    for (const [value, button] of modes) {
      const disabled = !owner || (requiresIntegration(value) && !supportsBlocks);
      if (button.disabled !== disabled) button.disabled = disabled;
      const pressed = String(mode === value);
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
      const nextTitle = modeTitles[value];
      if (button.title !== nextTitle) button.title = nextTitle;
    }
    if (legacyInput.hidden !== selected) legacyInput.hidden = selected;
    const dockHidden = !surface || surface === 'fullscreen';
    if (dock.hidden !== dockHidden) dock.hidden = dockHidden;
    const nextLabel = labels[surface] ?? '';
    if (label.textContent !== nextLabel) label.textContent = nextLabel;
    running.update(owner,chat);
    const sendHidden = surface !== 'prompt';
    if (send.hidden !== sendHidden) send.hidden = sendHidden;
    updateSend();
    const newest = shellStatus?.chat?.newest_completed ?? null;
    // PTY frame/status deliveries often leave the transcript structure unchanged.
    // Avoid reopening its layout/navigation path on every output frame.
    if (!lastPresentation || lastPresentation.owner !== owner || lastPresentation.selected !== selected ||
        lastPresentation.visible !== showTranscript || lastPresentation.newest !== newest || lastPresentation.mode !== mode) {
      blocks.setChatPresentation(selected, showTranscript, newest, mode);
      lastPresentation = {owner, selected, visible:showTranscript, newest, mode};
    }
    if (changed && surface === 'prompt') blocks.restorePosition?.();
    if (surface === 'prompt' && changed) revealCursor();
  }

  function updateOwner() {
    const next = getOwner();
    if (next !== owner) {
      owner = next;
      mode = owner ? selection(owner.session) : 'terminal';
      if (requiresIntegration(mode) && !integrated()) mode = 'terminal';
      sent = null;
      sending = null;
    }
    render();
  }

  function switchMode(value) {
    if (!owner || getOwner() !== owner || !modes.has(value) || (requiresIntegration(value) && !integrated())) return;
    if (mode !== value) {
      mode = value;
      setSelection(owner.session, mode);
      render();
      onModeChange();
    }
    focusTerminal();
  }

  // Enter activates these buttons on keydown and immediately returns
  // focus to the PTY. A repeat could submit the current or next prompt.
  const held = captureHeldKeys(document);
  function guardActivation(event) {
    if (event.defaultPrevented) return;
    if (event.isComposing || event.keyCode === 229 || event.key === 'Process') {
      held.holdComposition(event);
      return;
    }
    if (event.key === 'Enter') holdReviewKey(event, held.hold);
  }
  send.addEventListener('keydown', guardActivation);
  // Capture the IME's Enter before Stop cancels its native activation.
  for (const id of ['#running-live','#running-stop']) {
    document.querySelector(id).addEventListener('keydown', guardActivation, true);
  }
  for (const [value, button] of modes) {
    button.addEventListener('keydown', guardActivation);
    button.addEventListener('click', () => switchMode(mode === value ? 'terminal' : value));
  }

  // Re-enabling a button before pointerup can still generate a click.
  // Keyboard and assistive activations have no preceding pointer press.
  send.addEventListener('pointerdown', () => {
    press = {owner, prompt: currentStatus()?.chat?.prompt, disabled: send.disabled, permit: startSend?.()};
  });
  send.addEventListener('pointercancel', () => { press = null; });
  send.addEventListener('click', event => {
    const prompt = currentStatus()?.chat?.prompt;
    if (event?.detail && press) {
      const previous = press;
      press = null;
      if (previous.disabled || previous.owner !== owner || previous.prompt !== prompt || previous.permit && !previous.permit()) return;
    }
    if (mode === 'terminal' || !prompt || readingPaste || sending || sent === prompt || getOwner() !== owner || !canSend()) return;
    const attachment = owner;
    const action = {};
    if (document.activeElement === send) focusTerminal();
    sending = action;
    render();
    const queued = sendEnter(prompt, accepted => {
      if (accepted && owner === attachment) sent = prompt;
    });
    void Promise.resolve(queued).finally(() => {
      if (sending === action) {
        sending = null;
        render();
      }
    });
  });

  return {
    updateOwner,
    setPasteReading(value) { readingPaste = value; updateSend(); },
    switchMode, modeFor: selection, restoreMode: setSelection,
    currentPrompt: () => currentStatus()?.chat?.prompt ?? null,
    currentSurface: () => currentStatus()?.chat?.surface,
    showStatus(info, attachment) {
      lastStatus = {owner: attachment, info};
      if (owner && getOwner() === owner) render();
    },
    followCursor() {
      if (mode !== 'terminal' && currentStatus()?.chat?.surface === 'prompt') revealCursor();
    },
    forget(session) { setSelection(session, 'terminal'); selectedSessions.delete(session); },
  };
}
