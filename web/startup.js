// Apply explicit process launch options once through the normal shell opener.
export async function initializeStartup({invoke, canOpen, noRestore, open, showBlocks, report}) {
  if (typeof invoke !== 'function') return;
  try {
    const options = await invoke('claim_startup_options');
    if (!options?.apply) return;
    if (typeof options.start !== 'boolean' || typeof options.noRestore !== 'boolean' ||
        typeof options.execute !== 'boolean' || ![null, 'block', 'chat'].includes(options.mode)) {
      throw new Error('Invalid native startup options.');
    }
    if (options.noRestore) noRestore();
    if (!options.start) return;
    if (!canOpen()) { report('Startup terminal is waiting for the current session operation to finish.'); return; }
    const opened = await open({shell: options.execute || options.mode === null ? 'plain' : 'jsh',
      presentation: options.mode === 'chat' && !options.execute ? 'chat' : 'terminal'});
    if (options.mode === 'block' && opened === true) showBlocks();
    if (options.execute && opened === true) report('Local command started from the launch arguments.');
  } catch (error) { report(`Startup terminal unavailable: ${String(error?.message ?? error)}`); }
}
