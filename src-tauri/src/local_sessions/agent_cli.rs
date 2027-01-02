//! Explicit local CLI tabs and opt-in Codex TUI history.
use jterm_core::vendored_script::VendoredScript;
use std::{
    borrow::Cow,
    env,
    ffi::{OsStr, OsString},
    path::{Path, PathBuf},
};

/// Only this fixed choice and a local tab epoch cross IPC. Directory,
/// program, portal ID and arguments are all resolved by the desktop.
#[derive(Clone, Copy, Debug, Eq, PartialEq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AgentCli {
    Codex,
    Agy,
    ResumeCodex,
    ResumeAgy,
    #[cfg(target_os = "linux")]
    ManageSession(u32),
    #[cfg(target_os = "linux")]
    MirrorSession,
}

pub(super) struct Launch {
    pub argv: Vec<OsString>,
    #[cfg(target_os = "linux")]
    pub shared_session_helper: bool,
}

impl AgentCli {
    pub(super) fn prepare(self, sessions: &super::LocalSessions) -> Result<Launch, String> {
        let name = match self {
            Self::Codex | Self::ResumeCodex => "codex",
            Self::Agy | Self::ResumeAgy => "agy",
            #[cfg(target_os = "linux")]
            Self::ManageSession(_) | Self::MirrorSession => "jwm-remote",
        };
        let executable = jterm_core::host::find_executable_in_path(name)
            .map(PathBuf::into_os_string)
            .ok_or_else(|| {
                format!("Cannot find {name} on Aether’s PATH. Install it and restart Aether.")
            })?;
        // The provider chooses its own most recent session. Never accept a
        // transcript path, prompt or command-line flag from the webview.
        let mut argv = vec![executable];
        match self {
            Self::ResumeCodex => argv.extend(["resume".into(), "--last".into()]),
            Self::ResumeAgy => argv.push("--continue".into()),
            Self::Codex | Self::Agy => {}
            #[cfg(target_os = "linux")]
            Self::MirrorSession => {
                argv.extend(
                    ["terminal", "session", "mirror", "--name", "Aether"].map(OsString::from),
                );
            }
            #[cfg(target_os = "linux")]
            Self::ManageSession(epoch) => {
                // The reader can be a different tab. Resolve the clicked
                // pane under the registry lock, including a parked writer.
                let target = sessions.target_for_epoch(epoch)?;
                let source = sessions
                    .registry
                    .sessions
                    .get(&target.session)
                    .ok_or("The selected terminal is no longer available.")?;
                let attachment = source.bridge.attachment(epoch)?;
                if source.shared_session_helper {
                    return Err("Manage sharing from the original terminal tab.".into());
                }
                if source.remote_shell
                    || !source.bridge.phone_writable(&attachment)
                    || (sessions.registry.reader.as_ref() != Some(&target.session)
                        && !source.parked_input)
                {
                    return Err("Select a writable local terminal to share.".into());
                }
                let pane = source
                    .phone
                    .id()
                    .ok_or("Terminal remote access is disabled.")?;
                argv.extend(["terminal", "session", "manage", pane].map(OsString::from));
            }
        }
        Ok(Launch {
            argv,
            #[cfg(target_os = "linux")]
            shared_session_helper: matches!(self, Self::ManageSession(_) | Self::MirrorSession),
        })
    }
}

// Check both the terminal child and its foreground job. A locally
// opened shell can be running ssh, mosh or a container client.
pub(super) fn local_foreground(child: i32) -> bool {
    use jterm_core::{host, process};
    let Some(foreground) = process::foreground_pgid_via_stat(child) else {
        return false;
    };
    let mut pid = foreground;
    for _ in 0..16 {
        let Some(argv) = process::read_proc_cmdline(pid) else {
            return false;
        };
        if process::command_uses_external_cwd(&argv) || host::is_host_wrapper_argv(&argv) {
            return false;
        }
        if pid == child {
            return process::foreground_pgid_via_stat(child) == Some(foreground);
        }
        let Some(parent) = process::read_ppid(pid).filter(|p| *p > 1) else {
            return false;
        };
        pid = parent;
    }
    false
}

// Resolve the actual command after shell startup, preserving changes made by
// the user's profile and removing only this shim from the provider's PATH.
const CODEX: VendoredScript = VendoredScript {
    name: "codex",
    source: r#"#!/bin/sh
shim=${0%/*}
rest=${PATH-}
clean=
separator=
while :; do
    entry=${rest%%:*}
    if [ "$entry" != "$shim" ]; then
        clean=$clean$separator$entry
        separator=:
    fi
    case $rest in *:*) rest=${rest#*:} ;; *) break ;; esac
done
PATH=$clean
export PATH
program=$(command -v codex) || { printf '%s\n' 'codex: executable not found' >&2; exit 127; }
if [ "${JTERM_AGENT_SCROLLBACK-}" != 1 ]; then exec "$program" "$@"; fi
case ${1-} in app-server|mcp-server) exec "$program" "$@" ;; esac
for arg do
    case $arg in
        --) break ;;
        --no-alt-screen) exec "$program" "$@" ;;
    esac
done
if [ "${1-}" = resume ] && [ "$#" -ge 2 ]; then
    case $2 in
        -*) ;;
        *) id=$2; shift 2; exec "$program" resume "$id" --no-alt-screen "$@" ;;
    esac
fi
exec "$program" --no-alt-screen "$@"
"#,
};

/// Mirror the shell shim for -e, without converting paths or prompts to UTF-8.
pub(super) fn inline_argv(argv: &[OsString], enabled: bool) -> Cow<'_, [OsString]> {
    if !enabled
        || !argv
            .first()
            .and_then(|p| Path::new(p).file_name())
            .is_some_and(|name| name == "codex" || name == "codex.js")
        || matches!(
            argv.get(1).and_then(|arg| arg.to_str()),
            Some("app-server" | "mcp-server")
        )
        || argv[1..]
            .iter()
            .take_while(|arg| *arg != "--")
            .any(|arg| arg == "--no-alt-screen")
    {
        return Cow::Borrowed(argv);
    }
    // Keep the exact "resume ID" prefix used for live-session discovery.
    let resume = argv.get(1).is_some_and(|op| op == "resume")
        && argv
            .get(2)
            .is_some_and(|id| !id.as_encoded_bytes().starts_with(b"-"));
    let mut result = argv.to_vec();
    result.insert(if resume { 3 } else { 1 }, "--no-alt-screen".into());
    Cow::Owned(result)
}

pub(super) fn prepare_shell(overrides: &mut Vec<(String, String)>) {
    let cache = env::var_os("XDG_CACHE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| env::home_dir().map(|home| home.join(".cache")));
    if let Some(cache) = cache.filter(|path| path.is_absolute()) {
        prepend_shim(
            overrides,
            env::var_os("PATH").as_deref(),
            &cache.join("aether/agent-cli/bin"),
        );
    }
}

fn prepend_shim(overrides: &mut Vec<(String, String)>, inherited: Option<&OsStr>, dir: &Path) {
    // Vim9 integration may already have supplied the child's PATH.
    let existing = overrides.iter_mut().find(|(key, _)| key == "PATH");
    let Some(path) = existing
        .as_ref()
        .map(|(_, path)| OsStr::new(path))
        .or(inherited)
    else {
        return;
    };
    let paths = env::split_paths(path).filter(|entry| entry != dir);
    let Ok(clean) = env::join_paths(paths) else {
        return;
    };
    if jterm_core::host::find_executable_in("codex", Some(&clean)).is_none() {
        return;
    }
    let Ok(path) = env::join_paths(std::iter::once(dir.to_owned()).chain(env::split_paths(&clean)))
    else {
        return;
    };
    let Ok(path) = path.into_string() else { return };
    if let Err(error) = CODEX.materialize(dir) {
        eprintln!("Cannot prepare local Codex scrollback: {error}");
        return;
    }
    if let Some((_, previous)) = existing {
        *previous = path;
    } else {
        overrides.push(("PATH".into(), path));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::{ffi::OsStringExt, fs::PermissionsExt},
        process::Command,
    };

    #[test]
    fn local_shell_and_direct_launch_agree_on_options_and_preserve_the_prompt() {
        let home = tempfile::tempdir().unwrap();
        let real = home.path().join("real cli");
        let shim = home.path().join("shim directory");
        fs::create_dir(&real).unwrap();
        let cli = real.join("codex");
        fs::write(
            &cli,
            "#!/bin/sh\nprintf '%s\\0' \"$PATH\" \"$@\"\nexit 23\n",
        )
        .unwrap();
        fs::set_permissions(&cli, fs::Permissions::from_mode(0o700)).unwrap();
        let child_path = format!("/vim/shim:{}::", real.display());
        let mut overrides = vec![("PATH".into(), child_path.clone())];
        for _ in 0..2 {
            prepend_shim(&mut overrides, Some(OsStr::new("/unrelated")), &shim);
        }
        assert_eq!(overrides.len(), 1);
        assert_eq!(overrides[0].1, format!("{}:{child_path}", shim.display()));

        for (args, flag_at) in [
            (vec![], Some(0)),
            (vec!["中文 prompt; $(false)"], Some(0)),
            (vec!["resume", "id", "two words"], Some(2)),
            (
                vec!["resume", "name with spaces", "--", "--no-alt-screen"],
                Some(2),
            ),
            (vec!["resume", "--last"], Some(0)),
            (vec!["resume", "id", "--no-alt-screen"], None),
            (vec!["--no-alt-screen", "resume", "id"], None),
            (vec!["--", "--no-alt-screen"], Some(0)),
            (vec!["--no-alt-screen", "--", "--no-alt-screen"], None),
            (vec!["app-server", "--listen", "stdio://"], None),
            (vec!["mcp-server"], None),
            (vec!["exec", "two words"], Some(0)),
        ] {
            let mut argv = vec![OsString::from("/opt/codex.js")];
            argv.extend(args.iter().map(OsString::from));
            for setting in [None, Some("0"), Some("1")] {
                let mut command = Command::new("codex");
                command.env_clear().env("PATH", &overrides[0].1).args(&args);
                if let Some(setting) = setting {
                    command.env("JTERM_AGENT_SCROLLBACK", setting);
                }
                let enabled = setting == Some("1");
                let mut wanted = args.clone();
                if let (true, Some(index)) = (enabled, flag_at) {
                    wanted.insert(index, "--no-alt-screen");
                }
                let direct = inline_argv(&argv, enabled);
                assert_eq!(direct[0], argv[0]);
                assert_eq!(&direct[1..], wanted);
                let output = command.output().unwrap();
                assert_eq!(output.status.code(), Some(23));
                let mut parts = output
                    .stdout
                    .strip_suffix(&[0])
                    .unwrap()
                    .split(|byte| *byte == 0);
                assert_eq!(parts.next(), Some(child_path.as_bytes()));
                assert!(parts.eq(wanted.iter().map(|arg| arg.as_bytes())));
            }
        }
    }

    #[test]
    fn unrelated_commands_are_untouched_and_opaque_arguments_survive() {
        let mut args = [OsString::from("not-codex"), OsString::from_vec(vec![0xff])];
        assert_eq!(inline_argv(&args, true).as_ref(), args);
        args[0] = "codex".into();
        assert_eq!(inline_argv(&args, true)[2], args[1]);
    }

    #[test]
    fn no_path_or_missing_provider_does_not_create_a_command() {
        let home = tempfile::tempdir().unwrap();
        let shim = home.path().join("bin");
        let mut overrides = Vec::new();
        prepend_shim(&mut overrides, None, &shim);
        prepend_shim(&mut overrides, Some(home.path().as_os_str()), &shim);
        assert!(overrides.is_empty());
        assert!(!shim.exists());
    }
}
