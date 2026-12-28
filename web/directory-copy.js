import {validWorkingDirectory} from './local-layout.js';

// Read the kernel-observed directory only on deliberate activation. The cached
// tab label can outlive a session or a cd and is never a clipboard source.
export function directoryCopyAction({invoke, getOwner, announce}) {
  let pending = false;
  return {
    id:'edit:copy_directory', label:'Copy current directory', requireTopMatch:true,
    paletteDetail:'Copy the active local shell’s working directory',
    enabled:()=>!!invoke && !pending && !!getOwner(),
    unavailableReason:()=>pending ? 'Copying the current directory.' :
      'Requires a non-private local shell with an available working directory.',
    async run() {
      const owner = getOwner();
      if (!invoke || pending || !owner) return;
      pending = true;
      try {
        const rows = await invoke('local_shell_working_directories', {
          owner, tabs:[{epoch:owner.epoch,session:owner.session}],
        });
        if (getOwner() !== owner) return;
        if (!Array.isArray(rows) || rows.length !== 1 || rows[0]?.epoch !== owner.epoch ||
            rows[0]?.session !== owner.session || !validWorkingDirectory(rows[0]?.cwd) ||
            /[\p{Cc}\p{Cf}\u2028\u2029\ufffd]/u.test(rows[0].cwd)) {
          throw Error('The active shell’s working directory is unavailable.');
        }
        await invoke('copy_terminal_text', {text:rows[0].cwd});
        if (getOwner() === owner) announce('Current directory copied.');
      } catch {
        if (getOwner() === owner) announce('Could not copy the current directory. Try again.');
      } finally {
        pending = false;
      }
    },
  };
}
