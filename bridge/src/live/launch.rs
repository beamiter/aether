//! Session creation and shell/command launching for `LiveBridge`.
use super::{close_work, LiveBridge, RawSuffix, ViewportPixels, EDITOR_START_LIMIT};
use crate::semantic;
use jterm_headless_session_spike::Session;
use std::{collections::BTreeMap, time::Instant};

// Only desktop interactive shells with window updates can restore OSC 2
// titles. Never trust the capability of the terminal that launched Aether.
const JVIDE_TUI: &str = "JTERM_JVIDE_TUI";
const JVIDE_BACKGROUND: &str = "JTERM_JVIDE_BACKGROUND";

// Even a one-page less -F emits keypad/erase sequences. The command
// recorder correctly declines screen edits, so ask Git for ordinary
// branch output in integrated desktop shells. Leave other pagers alone.
fn inline_git_branches(env: &mut Vec<(&str, &str)>, inherited: impl Fn(&str) -> bool) {
    // Do not replace a caller's Git environment (including an empty pager).
    if [
        "GIT_PAGER",
        "GIT_CONFIG_PARAMETERS",
        "GIT_CONFIG_COUNT",
        "GIT_CONFIG_KEY_0",
        "GIT_CONFIG_VALUE_0",
    ]
    .iter()
    .any(|&name| inherited(name) || env.iter().any(|(key, _)| *key == name))
    {
        return;
    }
    env.extend([
        ("GIT_CONFIG_COUNT", "1"),
        ("GIT_CONFIG_KEY_0", "pager.branch"),
        ("GIT_CONFIG_VALUE_0", "false"),
    ]);
}

// The family PTY accepts an overlay. Clear only nonempty inherited
// identities of the outer PTY. Explicit child settings take priority.
fn detach_parent(env: &mut Vec<(&str, &str)>, inherited: impl Fn(&str) -> bool) {
    let remote = ["SSH_CLIENT", "SSH_CONNECTION", "SSH_TTY"]
        .iter()
        .any(|&name| {
            env.iter()
                .rev()
                .find(|(key, _)| *key == name)
                .map_or_else(|| inherited(name), |(_, value)| !value.is_empty())
        });
    if remote {
        return;
    }
    for name in [
        "VIM_TERMINAL",
        "VIM_SERVERNAME",
        "NVIM",
        "TMUX",
        "TMUX_PANE",
        "STY",
        "ZELLIJ",
        "ZELLIJ_SESSION_NAME",
    ] {
        if inherited(name) && !env.iter().any(|(key, _)| *key == name) {
            env.push((name, ""));
        }
    }
}

enum CommandDirectory<'a> {
    Startup(&'a std::path::Path),
    Local(std::os::fd::BorrowedFd<'a>),
    Remote,
}

impl LiveBridge {
    // A host may suppress the offer (safe mode or a non-shell executable).
    // Both values are otherwise owned by the pane, never by parent env or
    // caller strings. Match the terminal engine's CSI ?997 classification.
    fn desktop_shell_environment<'a>(
        &self,
        extra: &'a [(String, String)],
    ) -> Vec<(&'a str, &'a str)> {
        let mut offer = self.local_desktop;
        let mut env = Vec::with_capacity(extra.len() + 2);
        for (key, value) in extra {
            match key.as_str() {
                JVIDE_TUI => offer &= value == "title-v1",
                JVIDE_BACKGROUND => (),
                name => env.push((name, value.as_str())),
            }
        }
        let background = if offer {
            detach_parent(&mut env, |name| {
                std::env::var_os(name).is_some_and(|value| !value.is_empty())
            });
            let colors = self.desktop_colors.unwrap_or(crate::WIRE_COLOR_DEFAULTS);
            match jterm_engine::colors::ColorState::new(colors).color_scheme_report() {
                2 => "light",
                _ => "dark",
            }
        } else {
            ""
        };
        env.push((JVIDE_TUI, if offer { "title-v1" } else { "" }));
        env.push((JVIDE_BACKGROUND, background));
        env
    }

    pub fn open(&mut self, rows: usize, cols: usize) -> Result<u32, String> {
        self.open_with_window_pixels(rows, cols, false, None)
    }

    // Legacy SSH clients can encode disambiguated presses. Lift this limit
    // when the writer has selected physical key events.
    pub(crate) fn open_remote(&mut self, rows: usize, cols: usize) -> Result<u32, String> {
        let epoch = self.open(rows, cols)?;
        let session = self.session.as_mut().unwrap();
        session.enable_keyboard_disambiguation();
        session.enable_grapheme_clusters();
        session.enable_underline_colors();
        session.enable_history_preserving_resize();
        Ok(epoch)
    }

    pub(crate) fn enable_remote_keyboard_events(&mut self, epoch: u32) -> Result<(), String> {
        self.check(epoch)?;
        if !self.remote_keyboard_events {
            self.session
                .as_mut()
                .unwrap()
                .enable_native_keyboard_reporting();
            self.remote_keyboard_events = true;
        }
        Ok(())
    }

    pub(crate) fn remote_keyboard_events_enabled(&self) -> bool {
        self.remote_keyboard_events
    }

    pub fn open_integrated(&mut self, rows: usize, cols: usize) -> Result<u32, String> {
        self.open_with_window_pixels(rows, cols, true, None)
    }

    pub fn open_with_window_pixels(
        &mut self,
        rows: usize,
        cols: usize,
        integrated: bool,
        pixels: Option<ViewportPixels>,
    ) -> Result<u32, String> {
        let env = self
            .inline_graphics
            .then_some([("TERM_PROGRAM", "aether-kitty")]);
        self.open_shell(
            rows,
            cols,
            integrated,
            pixels,
            env.as_slice().as_flattened(),
        )
    }

    /// Start a shell owned by the Aether desktop with its own PTY identity.
    pub fn open_desktop_shell(
        &mut self,
        rows: usize,
        cols: usize,
        integrated: bool,
        pixels: Option<ViewportPixels>,
        version: &str,
    ) -> Result<u32, String> {
        self.open_desktop_shell_in_directory(rows, cols, integrated, pixels, version, None)
    }

    /// Inherit a host-pinned directory without changing the shell environment.
    pub fn open_desktop_shell_in_directory(
        &mut self,
        rows: usize,
        cols: usize,
        integrated: bool,
        pixels: Option<ViewportPixels>,
        version: &str,
        directory: Option<std::os::fd::BorrowedFd<'_>>,
    ) -> Result<u32, String> {
        self.open_desktop_shell_with_environment(
            rows,
            cols,
            integrated,
            pixels,
            version,
            directory,
            &[],
        )
    }

    /// Host-only interactive overrides. Explicit commands and remote
    /// transports do not use this entry point.
    #[allow(clippy::too_many_arguments)]
    pub fn open_desktop_shell_with_environment(
        &mut self,
        rows: usize,
        cols: usize,
        integrated: bool,
        pixels: Option<ViewportPixels>,
        version: &str,
        directory: Option<std::os::fd::BorrowedFd<'_>>,
        extra: &[(String, String)],
    ) -> Result<u32, String> {
        let program = if self.inline_graphics {
            "aether-kitty"
        } else {
            "aether"
        };
        let journal_bound = integrated && self.local_desktop;
        let mut overrides = self.desktop_shell_environment(extra);
        if journal_bound {
            inline_git_branches(&mut overrides, |name| std::env::var_os(name).is_some());
        }
        let epoch =
            self.open_session(close_work::Profile::interactive(integrated), |epoch, id| {
                let mut environment =
                    vec![("TERM_PROGRAM", program), ("TERM_PROGRAM_VERSION", version)];
                environment.extend(overrides);
                if journal_bound {
                    environment.push(("JSH_SESSION_ID", id));
                }
                Session::spawn_family_with_environment_in_directory(
                    rows,
                    cols,
                    epoch,
                    integrated,
                    pixels.map(ViewportPixels::native),
                    &environment,
                    directory,
                )
            })?;
        self.journal_session_id = journal_bound.then(|| self.id.clone());
        if journal_bound {
            // Until jsh has put its slave in raw mode the line discipline
            // echoes keys and turns Enter into LF. A startup script which
            // reads from the tty must still be able to receive input.
            self.first_editor_deadline = Some(Instant::now() + EDITOR_START_LIMIT);
        }
        Ok(epoch)
    }

    pub(super) fn open_shell(
        &mut self,
        rows: usize,
        cols: usize,
        integrated: bool,
        pixels: Option<ViewportPixels>,
        env: &[(&str, &str)],
    ) -> Result<u32, String> {
        let pixels = pixels.map(ViewportPixels::native);
        let journal_bound = integrated && self.local_desktop;
        let epoch = self.open_session(
            close_work::Profile::interactive(integrated),
            move |epoch, id| {
                let mut environment = env
                    .iter()
                    .copied()
                    .filter(|(key, _)| !journal_bound || *key != "JSH_SESSION_ID")
                    .collect::<Vec<_>>();
                if journal_bound {
                    environment.push(("JSH_SESSION_ID", id));
                }
                // Headless and transport sessions have no desktop title owner.
                environment.push((JVIDE_TUI, ""));
                environment.push((JVIDE_BACKGROUND, ""));
                Session::spawn_family_with_environment(
                    rows,
                    cols,
                    epoch,
                    integrated,
                    pixels,
                    &environment,
                )
            },
        )?;
        self.journal_session_id = journal_bound.then(|| self.id.clone());
        Ok(epoch)
    }

    /// Launch a dedicated local editor from a host-authorized argv and cwd.
    /// A fresh bridge's first epoch matches the prepared Session's epoch.
    pub fn open_prepared_editor(
        &mut self,
        rows: usize,
        cols: usize,
        argv: &[std::ffi::OsString],
        cwd: &std::path::Path,
        env: &[(std::ffi::OsString, std::ffi::OsString)],
    ) -> Result<u32, String> {
        if self.epoch != 0 {
            return Err("A prepared editor requires a fresh terminal owner.".into());
        }
        self.open_session(close_work::Profile::Explicit, |_, _| {
            Session::spawn_command(rows, cols, argv, Some(cwd), env)
        })
    }

    /// Start one explicit desktop command with the ordinary process environment.
    /// A fresh owner keeps the prepared command's first engine epoch aligned.
    pub fn open_desktop_command(
        &mut self,
        rows: usize,
        cols: usize,
        argv: &[std::ffi::OsString],
        cwd: &std::path::Path,
        pixels: Option<ViewportPixels>,
        version: &str,
    ) -> Result<u32, String> {
        if self.epoch != 0 {
            return Err("A startup command requires a fresh terminal owner.".into());
        }
        self.open_explicit_command(
            rows,
            cols,
            argv,
            CommandDirectory::Startup(cwd),
            pixels,
            version,
        )
    }

    /// Start a native-resolved remote launcher in a new local desktop tab.
    /// Its PTY carries untrusted output and has no local shell integration.
    pub fn open_remote_command(
        &mut self,
        rows: usize,
        cols: usize,
        argv: &[std::ffi::OsString],
        pixels: Option<ViewportPixels>,
        version: &str,
    ) -> Result<u32, String> {
        if !self.local_desktop {
            return Err("Remote launch requires a local desktop terminal.".into());
        }
        self.open_explicit_command(rows, cols, argv, CommandDirectory::Remote, pixels, version)
    }

    /// A new local tab inherits the exact open directory of its source.
    /// Keep the explicit-command close policy, even for an interactive CLI.
    pub fn open_pinned_desktop_command(
        &mut self,
        rows: usize,
        cols: usize,
        argv: &[std::ffi::OsString],
        directory: std::os::fd::BorrowedFd<'_>,
        pixels: Option<ViewportPixels>,
        version: &str,
    ) -> Result<u32, String> {
        if !self.local_desktop {
            return Err("A local tab requires a desktop terminal.".into());
        }
        self.open_explicit_command(
            rows,
            cols,
            argv,
            CommandDirectory::Local(directory),
            pixels,
            version,
        )
    }

    fn open_explicit_command(
        &mut self,
        rows: usize,
        cols: usize,
        argv: &[std::ffi::OsString],
        directory: CommandDirectory<'_>,
        pixels: Option<ViewportPixels>,
        version: &str,
    ) -> Result<u32, String> {
        let mut environment: BTreeMap<std::ffi::OsString, std::ffi::OsString> =
            std::env::vars_os().collect();
        environment.extend(
            jterm_headless_session_spike::terminal_profile::environment()
                .iter()
                .map(|&(key, value)| (key.into(), value.into())),
        );
        environment.insert(
            "TERM_PROGRAM".into(),
            if self.inline_graphics {
                "aether-kitty"
            } else {
                "aether"
            }
            .into(),
        );
        environment.insert("TERM_PROGRAM_VERSION".into(), version.into());
        environment.remove(std::ffi::OsStr::new(JVIDE_TUI));
        environment.remove(std::ffi::OsStr::new(JVIDE_BACKGROUND));
        if matches!(directory, CommandDirectory::Remote) {
            // A remote tab has no local project or inherited journal identity.
            // The deploy launcher otherwise prepends unreviewed SSH options
            // from the parent process to those validated by the host editor.
            environment.remove(std::ffi::OsStr::new("JSH_REMOTE_SSH_ARGS"));
            environment.remove(std::ffi::OsStr::new("JSH_SESSION_ID"));
            environment.remove(std::ffi::OsStr::new("OLDPWD"));
            environment.insert("PWD".into(), "/".into());
        } else if matches!(directory, CommandDirectory::Local(_)) {
            // The inherited descriptor can differ from the desktop's startup PWD.
            environment.remove(std::ffi::OsStr::new("PWD"));
            environment.remove(std::ffi::OsStr::new("OLDPWD"));
        }
        let environment: Vec<_> = environment.into_iter().collect();
        self.open_session(close_work::Profile::Explicit, |_, _| {
            let mut session = match directory {
                CommandDirectory::Local(fd) => {
                    Session::spawn_pinned_command(rows, cols, argv, fd, &environment)
                }
                CommandDirectory::Startup(path) => {
                    Session::spawn_command(rows, cols, argv, Some(path), &environment)
                }
                CommandDirectory::Remote => Session::spawn_command(
                    rows,
                    cols,
                    argv,
                    Some(std::path::Path::new("/")),
                    &environment,
                ),
            }?;
            if let Some(pixels) = pixels {
                session.set_window_pixels(rows, cols, pixels.native())?;
            }
            Ok(session)
        })
    }

    /// Launch a selected interactive executable without shell interpolation,
    /// entering the native caller's inherited cwd descriptor before exec.
    #[allow(clippy::too_many_arguments)]
    pub fn open_desktop_custom_shell(
        &mut self,
        rows: usize,
        cols: usize,
        shell: &std::path::Path,
        pixels: Option<ViewportPixels>,
        version: &str,
        directory: Option<std::os::fd::BorrowedFd<'_>>,
    ) -> Result<u32, String> {
        self.open_desktop_custom_shell_with_environment(
            rows,
            cols,
            shell,
            pixels,
            version,
            directory,
            &[],
        )
    }

    #[allow(clippy::too_many_arguments)]
    pub fn open_desktop_custom_shell_with_environment(
        &mut self,
        rows: usize,
        cols: usize,
        shell: &std::path::Path,
        pixels: Option<ViewportPixels>,
        version: &str,
        directory: Option<std::os::fd::BorrowedFd<'_>>,
        extra: &[(String, String)],
    ) -> Result<u32, String> {
        use std::os::fd::AsFd;
        if !shell.is_absolute() {
            return Err("Select an absolute shell executable.".into());
        }
        let directory_file = if directory.is_none() {
            Some(std::fs::File::open(".").map_err(|error| error.to_string())?)
        } else {
            None
        };
        let directory = directory
            .or_else(|| directory_file.as_ref().map(AsFd::as_fd))
            .unwrap();
        let argv = [shell.as_os_str().to_owned(), "-i".into()];
        let mut environment: BTreeMap<std::ffi::OsString, std::ffi::OsString> =
            std::env::vars_os().collect();
        environment.extend(
            jterm_headless_session_spike::terminal_profile::environment()
                .iter()
                .map(|&(key, value)| (key.into(), value.into())),
        );
        environment.insert(
            "TERM_PROGRAM".into(),
            if self.inline_graphics {
                "aether-kitty"
            } else {
                "aether"
            }
            .into(),
        );
        environment.insert("TERM_PROGRAM_VERSION".into(), version.into());
        environment.insert("SHELL".into(), shell.as_os_str().to_owned());
        environment.extend(
            self.desktop_shell_environment(extra)
                .into_iter()
                .map(|(key, value)| (key.into(), value.into())),
        );
        let environment: Vec<_> = environment.into_iter().collect();
        self.open_session(close_work::Profile::custom_interactive(shell), |_, _| {
            let mut session =
                Session::spawn_pinned_command(rows, cols, &argv, directory, &environment)?;
            if let Some(pixels) = pixels {
                session.set_window_pixels(rows, cols, pixels.native())?;
            }
            Ok(session)
        })
    }

    fn open_session(
        &mut self,
        profile: close_work::Profile,
        spawn: impl FnOnce(std::num::NonZeroU64, &str) -> Result<Session, String>,
    ) -> Result<u32, String> {
        if self.session.is_some() {
            return Err("close the existing session first".into());
        }
        let epoch = self.epoch.checked_add(1).ok_or("epoch exhausted")?;
        let id = semantic::session_id()?;
        let command_source_stream = self.local_desktop.then(semantic::session_id).transpose()?;
        let frame_epoch = std::num::NonZeroU64::new(u64::from(epoch)).ok_or("invalid epoch")?;
        let mut session = spawn(frame_epoch, &id)?;
        session.enable_ordered_input();
        if self.local_desktop {
            session.set_color_defaults(self.desktop_colors.unwrap_or(crate::WIRE_COLOR_DEFAULTS));
            session.enable_window_updates();
            session.enable_underline_colors();
            session.enable_grapheme_clusters();
            session.enable_pixel_mouse();
            session.enable_native_keyboard_reporting();
            session.enable_history_preserving_resize();
        }
        if self.inline_graphics {
            super::enable_graphics(&mut session);
        }
        if let Some(policy) = self.hyperlink_policy {
            session.enable_hyperlinks(policy);
        }
        self.record_stable(session.terminal().frame()?);
        self.unpublished_background = false;
        self.epoch = epoch;
        self.title_revision = 0;
        self.id = id;
        self.journal_session_id = None;
        self.generation = 1;
        self.input_attached = true;
        self.input_waits_for_snapshot = false;
        self.first_editor_deadline = None;
        self.resumed_from = None;
        self.close_pid = session.child_pid();
        self.close_start = session.child_pid().and_then(close_work::start_tick);
        self.close_profile = profile;
        self.close_touched = false;
        self.session = Some(session);
        self.flight = None;
        self.streams.clear();
        self.accepted = None;
        self.history_search = None;
        self.submitted_chat_prompt = None;
        self.command_batch_edits = Some(0);
        self.command_batch_dirty_prompt = None;
        self.command_source_stream = command_source_stream;
        self.recent_commands = Default::default();
        self.restored_commands = Default::default();
        self.completed_visibility = Default::default();
        self.raw = RawSuffix::default();
        self.keyboard.clear();
        self.remote_keyboard_events = false;
        self.focus_state = None;
        self.focus_retiring = false;
        Ok(epoch)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn branch_paging_default_preserves_explicit_git_settings() {
        let mut env = vec![("LESS", "FR")];
        inline_git_branches(&mut env, |_| false);
        assert_eq!(
            env,
            [
                ("LESS", "FR"),
                ("GIT_CONFIG_COUNT", "1"),
                ("GIT_CONFIG_KEY_0", "pager.branch"),
                ("GIT_CONFIG_VALUE_0", "false"),
            ]
        );
        for setting in [
            "GIT_PAGER",
            "GIT_CONFIG_PARAMETERS",
            "GIT_CONFIG_COUNT",
            "GIT_CONFIG_KEY_0",
            "GIT_CONFIG_VALUE_0",
        ] {
            let mut env = Vec::new();
            inline_git_branches(&mut env, |key| key == setting);
            assert!(env.is_empty());
            env.push((setting, ""));
            inline_git_branches(&mut env, |_| false);
            assert_eq!(env, [(setting, "")]);
        }
    }

    #[test]
    fn fresh_shell_detaches_only_inherited_pty_markers() {
        let inherited = |key: &str| matches!(key, "NVIM" | "TMUX" | "STY" | "VIM_TERMINAL");
        let mut env = vec![("NVIM", "override"), ("TMUX_PLUGIN", "keep")];
        let mut remote = env.clone();
        remote.push(("SSH_CONNECTION", "remote"));
        let before = remote.clone();
        detach_parent(&mut remote, inherited);
        assert_eq!(remote, before);
        detach_parent(&mut env, inherited);
        assert_eq!(
            env,
            [
                ("NVIM", "override"),
                ("TMUX_PLUGIN", "keep"),
                ("VIM_TERMINAL", ""),
                ("TMUX", ""),
                ("STY", "")
            ]
        );
    }
}
