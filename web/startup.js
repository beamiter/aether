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
    configure({defaultView: options.defaultView, startupOverride: options.startupOverride,
      jshAvailable: options.jshAvailable, workspace: options.workspaceEnabled !== false, safeMode:options.safeMode === true,
      terminalOnly:options.terminalOnly === true, preference:saved});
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
    const opened = await open(configuration);
    if (options.execute && opened === true) report('Local command started from the launch arguments.');
    if (!options.start && opened === true && options.jshAvailable === false &&
        integratedProfiles.includes(options.startupOverride ?? saved)) {
      report('jsh is unavailable. Opened the configured shell.');
    }
  } catch (error) { report(`Startup terminal unavailable: ${String(error?.message ?? error)}`); }
}
