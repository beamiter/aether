// Pair ordinary insertText with its keydown. Composition commits stay with IME.
const named = /^(Arrow(Up|Down|Left|Right)|Home|End|Insert|Delete|PageUp|PageDown|F([1-9]|[12]\d|3[0-5])|PrintScreen|Pause|ContextMenu|Enter|Escape|Backspace|Tab)$/;
const keypad = /^Numpad([0-9]|Decimal|Divide|Multiply|Subtract|Add|Enter|Equal|Comma)$/;
const modifiers = new Set(['Shift','Control','Alt','AltGraph','Meta','Super','CapsLock','NumLock','ScrollLock']);
const modifierSides = {
  ShiftLeft:[1,3,'shift'],ShiftRight:[2,3,'shift'],
  ControlLeft:[4,12,'ctrl'],ControlRight:[8,12,'ctrl'],
  AltLeft:[16,48,'alt'],AltRight:[32,48,'alt'],
  MetaLeft:[64,192,'super_key'],MetaRight:[128,192,'super_key'],
  OSLeft:[64,192,'super_key'],OSRight:[128,192,'super_key'],
};

export function modifierKey(name) {
  return modifiers.has(name);
}

export function terminalKeyName(event) {
  // WebKitGTK leaves Shift+Tab and some function keys unnamed.
  return event.key === 'Unidentified' && /^(Tab|F(1[3-9]|2[0-4]))$/.test(event.code) ? event.code : event.key;
}

// WebKitGTK has no DOM names or physical codes for higher functions. Only
// the native layer can match one of these events to a GDK function symbol.
function needsNativeName(event) {
  return event.isTrusted === true && event.keyCode === 0 &&
    event.key === 'Unidentified' && terminalKeyName(event) === 'Unidentified' &&
    !keypad.test(event.code) && !event.isComposing;
}

function printable(name) {
  const code = name.codePointAt(0);
  return code !== undefined && code >= 32 && !(code >= 127 && code <= 159)
    && name.length === (code > 65535 ? 2 : 1);
}

// Keep inter-key intervals in the browser's monotonic domain. Symbols
// survive the plain-key copy below but are never serialized in Tauri JSON.
export const physicalStamp = Symbol('physicalStamp');

export function installTerminalKeys({getOwner,send,sendText}) {
  let owner = null, focusGeneration = 0, pending = null;
  let pressedModifiers = 0;
  const held = new Map();
  let clockAnchor = null;

  function nativeKeyTime(event, key) {
    const anchor = clockAnchor;
    clockAnchor = null;
    if (event.isTrusted !== true) return null;
    const now = Date.now();
    const origin = globalThis.performance?.timeOrigin;
    const stamp = event.timeStamp;
    if (!Number.isFinite(origin) || origin <= 0 || !Number.isFinite(stamp) || stamp <= 0) return now;
    const at = Math.round(origin + stamp);
    if (!Number.isSafeInteger(at) || at > now + 1000) return now;
    key[physicalStamp] = stamp;

    // A future creation time is impossible. Switching from dispatch time
    // to the uncorrected epoch midway through a backlog can split a single
    // burst across the GDK matching window. Preserve its original spacing
    // using the first dispatch as an upper bound, never a sliding offset.
    if (anchor && anchor.origin === origin && stamp >= anchor.last &&
        stamp - anchor.first <= 64 && now >= anchor.wall && now - anchor.wall <= 2000) {
      anchor.last = stamp;
      clockAnchor = anchor;
      return Math.min(now, anchor.wall + Math.round(stamp - anchor.first));
    }
    if (at <= now) return at;
    clockAnchor = {origin, first:stamp, last:stamp, wall:now};
    return now;
  }

  const clearText = () => { pending = null; };
  const reset = () => {
    focusGeneration = (focusGeneration + 1) >>> 0;
    held.clear();
    clockAnchor = null;
    pressedModifiers = 0;
    clearText();
    owner = null;
  };
  function current() {
    const currentOwner = getOwner();
    if (currentOwner !== owner) {
      reset();
      owner = currentOwner;
    }
    return currentOwner;
  }
  function snapshot(event, phase) {
    const name = terminalKeyName(event);
    const keyEvent = {
      phase, name, code: event.code || '',
      shift: !!event.shiftKey, alt: !!event.altKey, ctrl: !!event.ctrlKey,
      super_key: !!event.metaKey,
      caps_lock: event.getModifierState?.('CapsLock') === true,
      num_lock: event.getModifierState?.('NumLock') === true,
      focus_generation: focusGeneration,
    };
    keyEvent.native_time = nativeKeyTime(event, keyEvent);
    const side = modifierKey(name) && Object.hasOwn(modifierSides,event.code)
      ? modifierSides[event.code] : null;
    if (side) {
      const [bit, family, field] = side;
      if (phase === 'release') pressedModifiers &= ~bit;
      else pressedModifiers |= bit;
      // X11 WebKit can expose the modifier state just before the event.
      keyEvent[field] = (pressedModifiers & family) !== 0;
    }
    return keyEvent;
  }
  function submit(event, attachment, dispatch=send) {
    if (!attachment || attachment !== current()) return;
    const code = event.code;
    const slot = event.phase === 'repeat' && held.get(code) || {tracks: null};
    const scheduled = dispatch(event, tracks => {
      slot.tracks = tracks === true;
      if (!slot.tracks && held.get(code) === slot) held.delete(code);
    });
    if (code && code !== 'Unidentified' && scheduled && slot.tracks !== false) held.set(code, slot);
  }

  function down(event, textInput, dispatch=send) {
    clearText();
    const attachment = current();
    if (!attachment) return false;
    const key = terminalKeyName(event);
    const physicalPad = keypad.test(event.code || '');
    const hasText = printable(key) && !event.ctrlKey && !event.altKey && !event.metaKey;
    if (modifierKey(key) && (!event.code || event.code === 'Unidentified')) return false;
    if (!physicalPad && !named.test(key) && !modifierKey(key) && !printable(key) && !needsNativeName(event)) return false;
    const keyEvent = snapshot(event, event.repeat ? 'repeat' : 'press');
    if (textInput && hasText && !physicalPad) {
      pending = {event: keyEvent, attachment};
      return false;
    }
    if (hasText) keyEvent.text = key;
    submit(keyEvent, attachment, dispatch);
    return true;
  }

  function text(value, attachment) {
    const key = pending;
    clearText();
    if (key && key.attachment === attachment && attachment === current() && key.event.name === value) {
      submit({...key.event,text:value},attachment);
    } else {
      sendText(value,attachment);
    }
  }

  function up(event) {
    if (pending?.event.code === event.code) clearText();
    const attachment = current();
    const slot = held.get(event.code);
    held.delete(event.code);
    const keyEvent = snapshot(event, 'release');
    if (attachment && !event.defaultPrevented && needsNativeName(event)) {
      // These symbols must not share one DOM held slot. Rust pairs the exact
      // native symbol with an admitted press in the same focus generation.
      send(keyEvent, undefined, () => keyEvent.focus_generation === focusGeneration && getOwner() === attachment);
      return;
    }
    if (!attachment || !slot || slot.tracks === false || event.defaultPrevented) return;
    // The press receipt can arrive after the DOM keyup. Reserve the release's
    // order in the same queue, and skip its IPC when no wire release is due.
    send(keyEvent, undefined, () =>
      slot.tracks === true && keyEvent.focus_generation === focusGeneration && getOwner() === attachment);
  }

  return {down, up, text, clearText, reset};
}
