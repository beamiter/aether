const integratedProfiles = ['block', 'unified', 'chat'];
const profiles = ['terminal', ...integratedProfiles];

export function shellConfiguration(profile) {
  return integratedProfiles.includes(profile)
    ? {shell: 'jsh', presentation: profile}
    : {shell: 'plain', presentation: 'terminal'};
}

export function startupProfile(preference, {defaultView, startupOverride, jshAvailable}) {
  const requested = startupOverride ?? (profiles.includes(preference) || preference === 'welcome' ? preference : 'auto');
  const profile = requested === 'auto' ? defaultView : requested;
  return jshAvailable === false && integratedProfiles.includes(profile) ? 'terminal' : profile;
}

// Normal launches keep the saved tab choice. A one-off terminal or
// safe-mode window overrides Ctrl+Shift+T without saving a preference.
export function newTabConfiguration(preference, startup, options) {
  if (options.safeMode || options.terminalOnly) return shellConfiguration('terminal');
  const profile = profiles.includes(preference)
    ? startupProfile(preference, {jshAvailable:options.jshAvailable})
    : startupProfile(startup, options);
  return shellConfiguration(profile);
}

// The PTY can exist for a frame or more before open_shell resolves. Limit
// early typing to the selected terminal's actual typing field. A partial
// command is unsafe: on any ambiguity, drop the entire prefix and leave
// keyboard focus off the terminal until the user selects it again.
export function beginStartupTyping(document, field, selected) {
  const controller = new AbortController();
  const options = {capture:true, signal:controller.signal};
  let key = null, text = '', expiry;
  const focused = () => document.activeElement === field && document.hasFocus() &&
    !document.hidden && !field.value && selected();
  function finish(accepted = false) {
    if (controller.signal.aborted) return null;
    const valid = accepted && !key && focused();
    const prefix = valid ? text : null;
    controller.abort();
    clearTimeout(expiry);
    key = null;
    text = '';
    if (!valid && document.activeElement === field) field.blur();
    return prefix;
  }
  const cancel = () => finish();
  if (document.activeElement !== document.body || !selected() || field.value) {
    cancel();
    return finish;
  }
  field.addEventListener('keydown', event => {
    if (!focused() || key || !event.isTrusted || event.defaultPrevented || event.repeat ||
        event.isComposing || event.keyCode === 229 || event.ctrlKey || event.altKey ||
        event.metaKey || event.getModifierState?.('AltGraph') || !/^[ -~]$/.test(event.key) ||
        text.length >= 64) return cancel();
    key = event;
    expiry ??= setTimeout(cancel, 2000);
  }, options);
  field.addEventListener('beforeinput', event => {
    if (!key || !focused() || key.defaultPrevented || !event.isTrusted || event.defaultPrevented ||
        !event.cancelable || event.isComposing || event.inputType !== 'insertText' ||
        event.data !== key.key) return cancel();
    event.preventDefault();
    if (!event.defaultPrevented) return cancel();
    text += event.data;
    key = null;
  }, options);
  field.addEventListener('keyup', () => { if (key) cancel(); }, options);
  for (const name of ['blur','paste','drop','compositionstart','input']) {
    field.addEventListener(name, cancel, options);
  }
  document.addEventListener('visibilitychange', cancel, options);
  document.addEventListener('pointerdown', cancel, options);
  document.defaultView.addEventListener('blur', cancel, {signal:controller.signal});
  field.focus({preventScroll:true});
  if (document.activeElement !== field) cancel();
  return finish;
}

// The native claim is single-use across reloads. A saved layout takes
// precedence over the implicit shell unless the user skipped restoration.
export async function initializeStartup({invoke, canOpen, noRestore, open, openIde, report,
    hasLayout = () => false, preference = () => 'auto', configure = () => {}}) {
  if (typeof invoke !== 'function') return;
  try {
    const options = await invoke('claim_startup_options');
    if (!options) return;
    if (typeof options.apply !== 'boolean' || typeof options.start !== 'boolean' ||
        typeof options.noRestore !== 'boolean' || typeof options.execute !== 'boolean' ||
        ![null, ...profiles].includes(options.mode) ||
        (options.defaultView !== undefined && !profiles.includes(options.defaultView)) ||
        (options.startupOverride != null && ![...profiles,'welcome'].includes(options.startupOverride)) ||
        [options.workspaceEnabled,options.jshAvailable,options.safeMode,options.ide,options.terminalOnly].some(flag => flag !== undefined && typeof flag !== 'boolean') ||
        (options.terminalOnly && (!options.noRestore || !options.start || options.execute ||
          options.mode !== 'terminal' || options.safeMode || options.workspaceEnabled !== false)) ||
        (options.ide && (!options.noRestore || options.start || options.execute || options.mode || options.safeMode || typeof openIde !== 'function'))) {
      throw new Error('Invalid native startup options.');
    }
    const saved = preference();
    const profile = startupProfile(saved, options);
    // Only a claimed plain terminal launch should take priority over the
    // automatic conversation scan. Keep all permissions and UI synchronous.
    const deferRefresh = options.apply && options.start && options.mode === 'terminal' &&
      !options.safeMode && !options.execute && options.workspaceEnabled !== false;
    configure({defaultView: options.defaultView, startupOverride: options.startupOverride,
      jshAvailable: options.jshAvailable, workspace: options.workspaceEnabled !== false, safeMode:options.safeMode === true,
      terminalOnly:options.terminalOnly === true, preference:saved}, {deferRefresh});
    // A WebView reload must still protect the previous layout without
    // opening a second shell for the same --terminal invocation.
    if (options.noRestore && (options.apply || options.ide || options.terminalOnly)) noRestore();
    if (options.ide) {
      await openIde(options.apply);
      return;
    }
    if (!options.apply) return;
    if (!options.start && (!profiles.includes(profile) || (!options.noRestore && hasLayout()))) return;
    if (!canOpen()) {
      if (options.start) report('Startup terminal is waiting for the current session operation to finish.');
      return;
    }
    const configuration = shellConfiguration(options.start ? options.mode : profile);
    const opened = await open(configuration, {
      startupTyping: !options.execute && !options.safeMode && configuration.shell === 'plain',
    });
    if (options.execute && opened === true) report('Local command started from the launch arguments.');
    if (!options.start && opened === true && options.jshAvailable === false &&
        integratedProfiles.includes(options.startupOverride ?? saved)) {
      report('jsh is unavailable. Opened the configured shell.');
    }
  } catch (error) { report(`Startup terminal unavailable: ${String(error?.message ?? error)}`); }
}
