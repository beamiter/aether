//! Local desktop ownership, separate from the SSH transport.
mod agent_cli;
#[cfg(target_os = "linux")]
mod phone_tabs;
#[cfg(target_os = "linux")]
pub(crate) use phone_tabs::Intent as PhoneTabIntent;
mod chat;
mod clipboard;
pub(crate) mod close_batch;
#[cfg(target_os = "linux")]
pub(crate) mod codex_sidebar;
mod command_history;
#[cfg(target_os = "linux")]
mod companion;
mod directories;
mod execution_journal;
#[cfg(test)]
pub(crate) mod fixture;
mod history;
mod notifications;
mod reload_writers;
mod stream;
mod worker;
pub(crate) use agent_cli::AgentCli;
pub(crate) use chat::LocalShellStatus;
use directories::open_directory;
pub(crate) use directories::{requested_directory, WorkingDirectory};
pub(crate) use history::HistoryRequest;
use history::{HistoryWriter, PaneHistory};
use reload_writers::GroupReloadWriters;
use std::{
    collections::{btree_map::Entry, BTreeMap},
    os::{fd::AsFd, unix::fs::OpenOptionsExt},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, Weak,
    },
    time::Duration,
};
pub(crate) use stream::{
    Counter, FrameDelivery, ObserverTarget, PreviewAcknowledgement, StreamEvent,
};
use stream::{Delivery, LocalStream, Receipt, MAX_OBSERVERS};
use tauri::ipc::Channel;
#[cfg(target_os = "linux")]
use tauri_terminal_frame_bridge::live::BlockSelection;
use tauri_terminal_frame_bridge::{
    live::{CloseStatus, LiveBridge, ViewportPixels},
    semantic::{Attachment, Resume, SessionSelector, Update},
    snapshot_encoder, LiveFrameFormat, LocalSnapshot, WireFrame,
};
use worker::{LocalWorker, TICK};

pub(crate) const MAX_LOCAL_SHELLS: usize = 8;

#[cfg(target_os = "linux")]
pub(crate) enum FailedCaptureRequest<'a> {
    Latest(u64),
    CommandBlock {
        owner: &'a Attachment,
        selection: &'a BlockSelection,
    },
    Execution(&'a str),
}

fn io_retry_delay(bridge: &LiveBridge, retry: bool) -> Option<Duration> {
    retry.then(|| {
        if bridge.needs_immediate_read_retry() {
            Duration::ZERO
        } else if let Some(deadline) = bridge.raw_input_deadline() {
            deadline.saturating_duration_since(std::time::Instant::now())
        } else {
            TICK
        }
    })
}

/// Stable PTY ownership and the single reader lease. View generations and
/// input permissions remain inside each bridge, not in the table key.
struct Registry<T, const LIMIT: usize> {
    sessions: BTreeMap<String, T>,
    reader: Option<String>,
}

impl<T, const LIMIT: usize> Default for Registry<T, LIMIT> {
    fn default() -> Self {
        Self {
            sessions: BTreeMap::new(),
            reader: None,
        }
    }
}

impl<T, const LIMIT: usize> Registry<T, LIMIT> {
    fn open<R>(
        &mut self,
        create: impl FnOnce() -> Result<(String, T, R), String>,
    ) -> Result<R, String> {
        if self.reader.is_some() || self.sessions.len() >= LIMIT {
            return Err("close the existing session first".into());
        }
        let (id, value, reply) = create()?;
        match self.sessions.entry(id.clone()) {
            Entry::Vacant(slot) => {
                slot.insert(value);
                self.reader = Some(id);
                Ok(reply)
            }
            Entry::Occupied(_) => Err("terminal session ID collision".into()),
        }
    }

    fn owned(&mut self, id: &str) -> Result<&mut T, String> {
        self.sessions
            .get_mut(id)
            .ok_or_else(|| "foreign terminal session".into())
    }

    fn reader(&mut self, id: &str) -> Result<&mut T, String> {
        if self.reader.as_deref() != Some(id) {
            return Err("stale terminal attachment".into());
        }
        self.owned(id)
    }

    fn detach(
        &mut self,
        id: &str,
        operation: impl FnOnce(&mut T) -> Result<(), String>,
    ) -> Result<(), String> {
        operation(self.reader(id)?)?;
        self.reader = None;
        Ok(())
    }

    fn attach<R>(
        &mut self,
        id: Option<&str>,
        operation: impl FnOnce(&mut T) -> Result<R, String>,
    ) -> Result<Option<R>, String> {
        let id = match id {
            Some(id) => id.to_owned(),
            None if self.sessions.is_empty() => return Ok(None),
            None if self.sessions.len() == 1 => self.sessions.keys().next().unwrap().clone(),
            None => return Err("select the retained terminal session".into()),
        };
        if self.reader.as_deref().is_some_and(|reader| reader != id) {
            return Err("detach the current terminal view first".into());
        }
        let result = operation(self.owned(&id)?)?;
        self.reader = Some(id);
        Ok(Some(result))
    }

    fn next_inactive(
        &mut self,
        after: Option<&str>,
        ready: impl Fn(&T) -> bool,
    ) -> Option<(&String, &mut T)> {
        let active = self.reader.as_deref();
        let admitted = |id: &String, value: &T| active != Some(id.as_str()) && ready(value);
        // One bounded eligible turn; wrap in stable key order. The desktop
        // tab capacity is bounded, including skipped or blocked sessions.
        let mut fallback = None;
        for (id, value) in &mut self.sessions {
            if !admitted(id, value) {
                continue;
            }
            if after.is_none_or(|after| id.as_str() > after) {
                return Some((id, value));
            }
            if fallback.is_none() {
                fallback = Some((id, value));
            }
        }
        fallback
    }

    fn close<R>(
        &mut self,
        id: &str,
        operation: impl FnOnce(&mut T) -> Result<R, String>,
    ) -> Result<(T, R), String> {
        let result = operation(self.owned(id)?)?;
        let removed = self.sessions.remove(id).expect("validated terminal owner");
        if self.reader.as_deref() == Some(id) {
            self.reader = None;
        }
        Ok((removed, result))
    }
}

struct OwnedLocalPty {
    #[cfg(target_os = "linux")]
    phone: crate::terminal_remote::Portal,
    #[cfg(target_os = "linux")]
    shared_session_helper: bool,
    bridge: LiveBridge,
    // Keep collected code with the originating PTY across tab switches.
    // It never enters an attachment snapshot or recovery record.
    #[cfg(target_os = "linux")]
    codex_collection: crate::codex_preview::Collection,
    #[cfg(target_os = "linux")]
    captured_add: Option<codex_sidebar::CapturedAdd>,
    #[cfg(target_os = "linux")]
    sandbox_click: Option<codex_sidebar::SandboxClick>,
    vim_shell: bool,
    // The launcher runs locally, but its output and working directory do
    // not belong to a local shell. Keep this identity across view changes.
    remote_shell: bool,
    history: Option<PaneHistory>,
    target: SessionSelector,
    output_ready: Arc<AtomicBool>,
    parked_input: bool,
    passive_owner: Option<Attachment>,
    passive_resize_allowed: bool,
    passive_resize: Option<(Attachment, u32, u32)>,
    history_recorded: u64,
    journal_recorded: u64,
}

enum TabOrigin {
    Current,
    Fresh,
    #[cfg(target_os = "linux")]
    Phone(std::fs::File),
}

pub(crate) struct TabActivation {
    pub(crate) preserve_input: bool,
    pub(crate) integrated: bool,
    pub(crate) remote_host: Option<crate::remote_hosts::Selection>,
    pub(crate) agent_cli: Option<AgentCli>,
    pub(crate) format: LiveFrameFormat,
    pub(crate) history: Option<HistoryRequest>,
    pub(crate) window_pixels: Option<ViewportPixels>,
    pub(crate) directory: Option<std::path::PathBuf>,
    pub(crate) initial_directory_grant: bool,
}

#[derive(serde::Serialize)]
pub(crate) struct AttachedView {
    #[serde(flatten)]
    view: Resume<LocalSnapshot>,
    input_allowed: bool,
    remote_shell: bool,
    pointer_file_ready: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pane_history_id: Option<String>,
}

impl OwnedLocalPty {
    fn attached_view(
        &self,
        view: Resume<LocalSnapshot>,
        input_allowed: bool,
        allow_file_reference: bool,
    ) -> AttachedView {
        AttachedView {
            view,
            input_allowed,
            remote_shell: self.remote_shell,
            pointer_file_ready: !self.remote_shell
                && allow_file_reference
                && self.bridge.activation_file_reference_ready(),
            pane_history_id: self.bridge.completed_pane_id().map(str::to_owned),
        }
    }

    fn local_directory(&self) -> Result<Option<std::path::PathBuf>, String> {
        if self.remote_shell {
            return Ok(None);
        }
        self.bridge.observed_shell_directory(self.target.epoch)
    }
}

#[derive(serde::Serialize)]
pub(crate) struct OpenedShell {
    #[serde(flatten)]
    pub(crate) owner: Attachment,
    #[serde(skip_serializing_if = "Option::is_none")]
    pane_history_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    initial_grid: Option<InitialGrid>,
}

// The optional hint only affects the first plain WebView launch. Existing
// clients send pixels alone and still start with the historical 80×24 grid.
#[derive(Clone, Copy, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct InitialGrid {
    rows: usize,
    cols: usize,
}

#[derive(Clone, Copy)]
pub(crate) struct OpeningViewport {
    pub pixels: ViewportPixels,
    pub grid: Option<InitialGrid>,
    pub confirm_grid: bool,
}

impl OpeningViewport {
    fn legacy(pixels: ViewportPixels) -> Self {
        Self {
            pixels,
            grid: None,
            confirm_grid: false,
        }
    }

    fn grid_size(self) -> Result<(usize, usize), String> {
        use tauri_terminal_frame_bridge::protocol_v4::{MAX_COLUMNS, MAX_ROWS};
        let Some(InitialGrid { rows, cols }) = self.grid else {
            return Ok((24, 80));
        };
        if !(1..=MAX_ROWS).contains(&rows)
            || !(1..=MAX_COLUMNS).contains(&cols)
            || self.pixels.width == 0
            || self.pixels.height == 0
            || u64::from(self.pixels.width) * u64::from(self.pixels.height) > 16_777_216
        {
            return Err("Invalid initial terminal geometry.".into());
        }
        Ok((rows, cols))
    }
}

struct PendingTab {
    source: Option<Attachment>,
    requested_epoch: Option<u32>,
    integrated: bool,
    remote_host: Option<crate::remote_hosts::Selection>,
    agent_cli: Option<AgentCli>,
    restored_pane: Option<String>,
    directory: Option<std::path::PathBuf>,
    initial_directory_grant: bool,
    fresh_local: bool,
    target: Attachment,
    input_allowed: bool,
}

#[derive(serde::Serialize)]
pub(crate) struct PaneObservation {
    owner: Attachment,
    layout: u32,
    frame: Option<WireFrame>,
}

#[derive(serde::Serialize)]
pub(crate) struct PaneResizeReceipt {
    owner: Attachment,
    layout: u32,
    sequence: u32,
    resized: bool,
}

#[derive(Default)]
pub(crate) struct LocalSessions {
    registry: Registry<OwnedLocalPty, MAX_LOCAL_SHELLS>,
    first_input_waiter: Option<Arc<Condvar>>,
    clipboard_scope: Option<(String, u32)>,
    closed_panes: std::collections::VecDeque<Attachment>,
    pending_close_batch: Option<close_batch::Grant>,
    group_reload_writers: Option<GroupReloadWriters>,
    notifications: notifications::Notifications,
    command_history_warning: Option<String>,
    terminal_colors: Option<Option<jterm_engine::colors::TerminalDefaultColors>>,
    last_epoch: u32,
    pump_after: Option<String>,
    worker: Option<LocalWorker>,
    history_writer: Option<HistoryWriter>,
    pending_tab: Option<PendingTab>,
    #[cfg(target_os = "linux")]
    phone_tabs: phone_tabs::PhoneTabs,
    parked_view: Option<(Attachment, bool)>,
    stream: Option<LocalStream>,
    defer_wake: bool,
    wake_pending: bool,
    #[cfg(target_os = "linux")]
    companion: Option<(
        Arc<crate::companion::Wake>,
        Option<crate::companion::ShellView>,
    )>,
}

#[derive(Default)]
pub(crate) struct ClipboardEffects {
    pub write: Option<String>,
    pub query: Option<jterm_engine::clipboard::ReadQuery>,
}

impl LocalSessions {
    pub(crate) fn set_terminal_colors(
        &mut self,
        colors: Option<jterm_engine::colors::TerminalDefaultColors>,
    ) {
        self.terminal_colors = Some(colors);
        for pty in self.registry.sessions.values_mut() {
            pty.bridge.set_color_defaults(colors);
            pty.output_ready.store(true, Ordering::Relaxed);
        }
        self.wake_worker();
    }

    pub(crate) fn open(
        &mut self,
        integrated: bool,
        format: LiveFrameFormat,
        history: Option<HistoryRequest>,
        window_pixels: Option<ViewportPixels>,
        shared: Weak<Mutex<Self>>,
    ) -> Result<OpenedShell, String> {
        self.open_in_directory(
            integrated,
            format,
            history,
            window_pixels.map(OpeningViewport::legacy),
            None,
            shared,
        )
    }

    pub(crate) fn open_in_directory(
        &mut self,
        integrated: bool,
        format: LiveFrameFormat,
        history: Option<HistoryRequest>,
        viewport: Option<OpeningViewport>,
        directory: Option<std::path::PathBuf>,
        shared: Weak<Mutex<Self>>,
    ) -> Result<OpenedShell, String> {
        // Keep the ordinary opener fail-closed if *any* PTY remains.
        if !self.registry.sessions.is_empty() {
            return Err("close the existing session first".into());
        }
        let owner = self.open_fresh(integrated, format, history, viewport, directory, shared)?;
        let bridge = self.retained_bridge(owner.epoch)?;
        let pane_history_id = bridge.completed_pane_id().map(str::to_owned);
        // The session lock still excludes the first worker drain. Report only
        // the actual opening frame. Older clients forward the entire reply as a
        // strict Attachment, even when they supply a grid hint.
        let initial_grid = viewport
            .filter(|view| view.confirm_grid)
            .and_then(|view| view.grid)
            .and_then(|_| bridge.retained_grid_size(&owner))
            .map(|(rows, cols)| InitialGrid { rows, cols });
        Ok(OpenedShell {
            owner,
            pane_history_id,
            initial_grid,
        })
    }

    pub(crate) fn open_second(
        &mut self,
        retained_epoch: u32,
        format: LiveFrameFormat,
        window_pixels: Option<ViewportPixels>,
        shared: Weak<Mutex<Self>>,
    ) -> Result<Attachment, String> {
        if self.registry.sessions.len() != 1 || self.registry.reader.is_some() {
            return Err("detach the single existing local shell before opening a second".into());
        }
        self.target_for_epoch(retained_epoch)?;
        self.open_fresh(
            false,
            format,
            None,
            window_pixels.map(OpeningViewport::legacy),
            None,
            shared,
        )
    }

    pub(crate) fn check_folder_source(&mut self, owner: Option<&Attachment>) -> Result<(), String> {
        let Some(owner) = owner else {
            return self
                .registry
                .reader
                .is_none()
                .then_some(())
                .ok_or_else(|| "Choose the current local terminal to open a Files folder.".into());
        };
        let source = self.registry.reader(&owner.session)?;
        if source.remote_shell {
            return Err("Return to the local terminal that opened Files.".into());
        }
        source.bridge.validate_attachment(owner).map(|_| ())
    }

    pub(crate) fn vim_shell_source(
        &self,
        invocation: &jterm_core::vim9::Vim9ShellInvocation,
    ) -> Option<String> {
        self.registry
            .sessions
            .values()
            .find(|pty| {
                pty.vim_shell
                    && !pty.remote_shell
                    && pty
                        .bridge
                        .matches_live_child(|pid| invocation.matches_pid(pid))
            })
            .map(|pty| pty.target.session.clone())
    }

    pub(crate) fn list_epochs(&self) -> Vec<u32> {
        // Attachment IDs are also needed for close/input. Discovery exposes
        // only local epoch labels and cannot manufacture an attachment.
        let mut owned: Vec<_> = self
            .registry
            .sessions
            .values()
            .map(|pty| pty.target.epoch)
            .collect();
        owned.sort_unstable();
        owned
    }

    fn target_for_epoch(&self, epoch: u32) -> Result<SessionSelector, String> {
        self.registry
            .sessions
            .values()
            .find(|owned| owned.target.epoch == epoch)
            .map(|owned| owned.target.clone())
            .ok_or_else(|| "no such retained local shell".into())
    }

    pub(crate) fn attach_selected(
        &mut self,
        epoch: u32,
        format: LiveFrameFormat,
    ) -> Result<Option<AttachedView>, String> {
        let target = self.target_for_epoch(epoch)?;
        self.attach(Some(&target), format)
    }

    fn open_fresh(
        &mut self,
        integrated: bool,
        format: LiveFrameFormat,
        history: Option<HistoryRequest>,
        viewport: Option<OpeningViewport>,
        directory: Option<std::path::PathBuf>,
        shared: Weak<Mutex<Self>>,
    ) -> Result<Attachment, String> {
        let directory = directory.as_deref().map(open_directory).transpose()?;
        self.ensure_worker(shared)?;
        self.ensure_history_writer(history.is_some())?;
        let colors = *self
            .terminal_colors
            .get_or_insert_with(crate::appearance::saved_colors);
        let worker = self.worker.as_ref().unwrap();
        let prev_epoch = self.last_epoch;
        let owner = self.registry.open(|| {
            let (owned, owner) = Self::spawn(
                prev_epoch, integrated, format, history, viewport, worker, colors, directory, None,
                None,
            )?;
            Ok((owner.session.clone(), owned, owner))
        })?;
        self.last_epoch = owner.epoch;
        self.parked_view = None;
        self.wake_worker();
        Ok(owner)
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn(
        prev_epoch: u32,
        integrated: bool,
        format: LiveFrameFormat,
        history: Option<HistoryRequest>,
        viewport: Option<OpeningViewport>,
        worker: &LocalWorker,
        colors: Option<jterm_engine::colors::TerminalDefaultColors>,
        inherited_directory: Option<std::fs::File>,
        remote_host: Option<&crate::remote_hosts::Selection>,
        agent_cli: Option<agent_cli::Launch>,
    ) -> Result<(OwnedLocalPty, Attachment), String> {
        let launch = crate::cli::launch_options();
        let (rows, cols) = match viewport {
            Some(size) if size.grid.is_some() => {
                if prev_epoch != 0
                    || integrated
                    || launch.safe_mode
                    || launch.execute.is_some()
                    || launch.ide.is_some()
                    || remote_host.is_some()
                    || agent_cli.is_some()
                {
                    return Err("Initial grid requires a fresh plain shell.".into());
                }
                size.grid_size()?
            }
            _ => (24, 80),
        };
        let window_pixels = viewport.map(|size| size.pixels);
        let inherited_directory = match inherited_directory {
            Some(directory) => Some(directory),
            None if prev_epoch == 0 && remote_host.is_none() => launch
                .working_directory
                .as_ref()
                .map(|directory| {
                    std::fs::OpenOptions::new()
                        .read(true)
                        .custom_flags(libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC)
                        .open(directory)
                })
                .transpose()
                .map_err(|error| format!("Cannot open startup directory: {error}"))?,
            None => None,
        };
        let preferences = crate::appearance::saved_preferences();
        let execute = (prev_epoch == 0 && remote_host.is_none())
            .then_some(launch.execute.as_deref())
            .flatten();
        let history = if execute.is_some() { None } else { history };
        let history = match history {
            Some(request) => {
                let restoring = request.pane.is_some();
                match PaneHistory::open(request) {
                    Ok(opened) => Some(opened),
                    Err(error) if restoring => return Err(error),
                    Err(error) => {
                        eprintln!("{error}");
                        None
                    }
                }
            }
            None => None,
        };
        let mut bridge = LiveBridge::local_desktop_after(prev_epoch);
        bridge.set_color_defaults(colors);
        bridge.enable_inline_graphics(format);
        bridge.set_hyperlink_policy(jterm_core::link::is_openable_osc8);
        let local_shell = preferences.local_shell.as_deref().filter(|_| !integrated);
        if !launch.safe_mode
            && remote_host.is_none()
            && std::env::var_os("JTERM_AGENT_SCROLLBACK").is_none_or(|value| value != "0")
        {
            bridge.enable_agy_history();
        }
        let inline_codex = !launch.safe_mode
            && remote_host.is_none()
            && std::env::var_os("JTERM_AGENT_SCROLLBACK").is_some_and(|value| value == "1");
        let shell_env = if remote_host.is_none() && execute.is_none() && agent_cli.is_none() {
            let program = local_shell.unwrap_or(if integrated { "jsh" } else { "/bin/sh" });
            let mut env = crate::vim9_workbench::shell::environment(
                program,
                preferences.vim_workbench && !launch.safe_mode,
                launch.terminal_only,
            );
            // A custom executable can be something other than a shell.
            // Suppress desktop title and background hints then and in safe mode.
            if launch.safe_mode
                || !jterm_core::vim9::shell_argv_eligible(&[program.to_owned(), "-i".into()])
            {
                env.push(("JTERM_JVIDE_TUI".into(), String::new()));
            }
            if inline_codex {
                agent_cli::prepare_shell(&mut env);
            }
            env
        } else {
            vec![]
        };
        let epoch = if let Some(selection) = remote_host {
            let argv = crate::remote_hosts::launch_argv(selection)?;
            bridge.open_remote_command(
                24,
                80,
                &argv,
                window_pixels,
                crate::TERMINAL_PROGRAM_VERSION,
            )?
        } else if let Some(cli) = &agent_cli {
            let directory = inherited_directory
                .as_ref()
                .ok_or("Missing local project directory.")?;
            bridge.open_pinned_desktop_command(
                24,
                80,
                &agent_cli::inline_argv(&cli.argv, inline_codex),
                directory.as_fd(),
                window_pixels,
                crate::TERMINAL_PROGRAM_VERSION,
            )?
        } else if let Some(argv) = execute {
            let argv = agent_cli::inline_argv(argv, inline_codex);
            let directory = match &launch.working_directory {
                Some(directory) => directory.clone(),
                None => std::env::current_dir()
                    .map_err(|error| format!("Cannot resolve startup directory: {error}"))?,
            };
            bridge.open_desktop_command(
                24,
                80,
                &argv,
                &directory,
                window_pixels,
                crate::TERMINAL_PROGRAM_VERSION,
            )?
        } else if let Some(shell) = local_shell {
            bridge.open_desktop_custom_shell_with_environment(
                rows,
                cols,
                std::path::Path::new(shell),
                window_pixels,
                crate::TERMINAL_PROGRAM_VERSION,
                inherited_directory.as_ref().map(AsFd::as_fd),
                &shell_env,
            )?
        } else {
            bridge.open_desktop_shell_with_environment(
                rows,
                cols,
                integrated,
                window_pixels,
                crate::TERMINAL_PROGRAM_VERSION,
                inherited_directory.as_ref().map(AsFd::as_fd),
                &shell_env,
            )?
        };
        bridge.set_history_row_limit(preferences.scrollback_rows)?;
        bridge.set_terminal_version(crate::TERMINAL_VERSION)?;
        bridge.configure_clipboard_write(
            false,
            jterm_core::review_input::is_terminal_visual_spoofing_character,
        );
        let history = if let Some((history, checkpoint)) = history {
            history.restore(&mut bridge, epoch, checkpoint)?;
            Some(history)
        } else {
            None
        };
        let output_ready = worker.watch(&bridge)?;
        let owner = bridge.attachment(epoch)?;
        #[cfg(target_os = "linux")]
        let shared_session_helper = agent_cli.is_some_and(|cli| cli.shared_session_helper);
        let owned = OwnedLocalPty {
            #[cfg(target_os = "linux")]
            shared_session_helper,
            #[cfg(target_os = "linux")]
            phone: if shared_session_helper {
                // Do not publish a mirror or a sharing confirmation prompt.
                Default::default()
            } else {
                use crate::terminal_remote::{App, Portal};
                let thread = worker.thread();
                Portal::new(App::Aether, move || thread.unpark())
            },
            bridge,
            #[cfg(target_os = "linux")]
            codex_collection: Default::default(),
            #[cfg(target_os = "linux")]
            captured_add: None,
            #[cfg(target_os = "linux")]
            sandbox_click: None,
            vim_shell: shell_env
                .iter()
                .any(|(key, _)| key == "JTERM_VIM9_FRONTEND"),
            remote_shell: remote_host.is_some(),
            history,
            target: SessionSelector {
                session: owner.session.clone(),
                epoch,
            },
            output_ready,
            parked_input: false,
            passive_owner: None,
            passive_resize_allowed: false,
            passive_resize: None,
            history_recorded: 0,
            journal_recorded: 0,
        };
        Ok((owned, owner))
    }

    pub(crate) fn activate_tab(
        &mut self,
        owner: Option<&Attachment>,
        target_epoch: Option<u32>,
        options: TabActivation,
        shared: Weak<Mutex<Self>>,
    ) -> Result<AttachedView, String> {
        self.activate_tab_inner(owner, target_epoch, options, shared, TabOrigin::Current)
    }

    /// An explicit New Local request from a parked remote view. No submitted
    /// host path or Files grant can supply this launch's working directory.
    pub(crate) fn activate_fresh_local(
        &mut self,
        options: TabActivation,
        shared: Weak<Mutex<Self>>,
    ) -> Result<AttachedView, String> {
        if options.directory.is_some()
            || options.initial_directory_grant
            || options.preserve_input
            || options
                .history
                .as_ref()
                .is_some_and(|history| history.pane.is_some())
        {
            return Err(
                "A fresh local shell requires no source, directory, restored history identity, or preserved input.".into(),
            );
        }
        self.activate_tab_inner(None, None, options, shared, TabOrigin::Fresh)
    }

    fn activate_tab_inner(
        &mut self,
        owner: Option<&Attachment>,
        target_epoch: Option<u32>,
        options: TabActivation,
        shared: Weak<Mutex<Self>>,
        origin: TabOrigin,
    ) -> Result<AttachedView, String> {
        let fresh_local = matches!(&origin, TabOrigin::Fresh);
        let TabActivation {
            preserve_input,
            integrated,
            remote_host,
            agent_cli,
            format,
            history,
            window_pixels,
            directory,
            initial_directory_grant,
        } = options;
        if agent_cli.is_some()
            && (crate::cli::launch_options().safe_mode
                || owner.is_none()
                || target_epoch.is_some()
                || !preserve_input
                || fresh_local
                || remote_host.is_some()
                || integrated
                || directory.is_some()
                || initial_directory_grant
                || history.is_some())
        {
            return Err("Start the CLI in a new tab from a writable local terminal.".into());
        }
        if remote_host.is_some()
            && (target_epoch.is_some()
                || integrated
                || directory.is_some()
                || initial_directory_grant
                || history.is_some())
        {
            return Err("A remote host requires a new tab without local shell integration, directory, or history.".into());
        }
        if directory.is_some() && target_epoch.is_some() {
            return Err("Choose a working directory only for a new shell.".into());
        }
        if integrated && target_epoch.is_some() {
            return Err("Choose the shell type when opening a new tab.".into());
        }
        let restored_pane = history.as_ref().and_then(|request| request.pane.clone());
        if let Some(pending) = self.pending_tab.as_ref().filter(|pending| {
            pending.source.as_ref() == owner
                && pending.requested_epoch == target_epoch
                && pending.integrated == integrated
                && pending.remote_host == remote_host
                && pending.agent_cli == agent_cli
                && pending.restored_pane == restored_pane
                && pending.directory == directory
                && pending.initial_directory_grant == initial_directory_grant
                && pending.fresh_local == fresh_local
        }) {
            let owned = self.registry.reader(&pending.target.session)?;
            if fresh_local && owned.bridge.validate_input(&pending.target).is_ok() {
                return Err("A local shell reader is already active. Use its exact attachment to open another tab.".into());
            }
            let view = Resume {
                owner: pending.target.clone(),
                frame: owned
                    .bridge
                    .pending_local_tab_with(&pending.target, snapshot_encoder(format))?,
            };
            return Ok(owned.attached_view(view, pending.input_allowed, true));
        }

        let preserve_input = if let Some(owner) = owner {
            let source = self.registry.reader(&owner.session)?;
            source.bridge.next_detached_generation(owner)?;
            if agent_cli.is_some()
                && (source.remote_shell
                    || !source
                        .bridge
                        .matches_live_child(agent_cli::local_foreground))
            {
                return Err("Return to a verified local terminal before opening a CLI tab.".into());
            }
            if source.remote_shell && (directory.is_some() || initial_directory_grant) {
                return Err("A remote shell cannot authorize a local working directory.".into());
            }
            if preserve_input && !source.bridge.can_park_local_input(owner) {
                return Err("Wait for the current shell input before switching tabs.".into());
            }
            preserve_input
        } else if self.registry.reader.is_some() {
            return Err("a local shell tab is already active".into());
        } else {
            false
        };
        let target = match target_epoch {
            Some(epoch) if !owner.is_some_and(|owner| owner.epoch == epoch) => {
                Some(self.target_for_epoch(epoch)?)
            }
            Some(_) => return Err("local tab already active".into()),
            None if owner.is_none() && !initial_directory_grant && !fresh_local => {
                return Err("select an existing shell tab".into())
            }
            None if self.registry.sessions.len() < MAX_LOCAL_SHELLS => None,
            None => return Err("local shell tab capacity reached".into()),
        };
        self.ensure_worker(shared)?;
        self.ensure_history_writer(history.is_some())?;

        let inherited_directory = match origin {
            #[cfg(target_os = "linux")]
            TabOrigin::Phone(file) => Some(file),
            _ => {
                if let Some(path) = directory.as_deref() {
                    Some(open_directory(path)?)
                } else if target_epoch.is_none() && remote_host.is_none() {
                    match owner {
                        Some(owner) => {
                            let source = self.registry.reader(&owner.session)?;
                            if source.remote_shell {
                                None
                            } else {
                                Some(source.bridge.pin_shell_directory(owner)?)
                            }
                        }
                        None => None,
                    }
                } else {
                    None
                }
            }
        };
        let colors = *self
            .terminal_colors
            .get_or_insert_with(crate::appearance::saved_colors);
        let (view, input_allowed) = if let Some(target) = target {
            let owned = self.registry.owned(&target.session)?;
            let grant_input = owned.parked_input;
            let activated = owned.bridge.activate_local_tab_with(
                &target,
                grant_input,
                snapshot_encoder(format),
            )?;
            owned.bridge.enable_inline_graphics(format);
            owned.parked_input = false;
            activated
        } else {
            let (mut owned, original) = Self::spawn(
                self.last_epoch,
                integrated,
                format,
                history,
                window_pixels.map(OpeningViewport::legacy),
                self.worker.as_ref().unwrap(),
                colors,
                inherited_directory,
                remote_host.as_ref(),
                agent_cli.map(|cli| cli.prepare(self)).transpose()?,
            )?;
            let Entry::Vacant(entry) = self.registry.sessions.entry(original.session) else {
                return Err("terminal session ID collision".into());
            };
            let activated = owned.bridge.activate_local_tab_with(
                &owned.target,
                true,
                snapshot_encoder(format),
            )?;
            entry.insert(owned);
            self.last_epoch = original.epoch;
            activated
        };

        // This runs under the same registry mutex as preflight and target
        // publication. The validated source could not have changed in between.
        if let Some(owner) = owner {
            self.retire_view(owner, preserve_input)?;
        }
        let target = &view.owner;
        self.registry.reader = Some(target.session.clone());
        self.parked_view = None;
        let owned = self.registry.reader(&target.session)?;
        self.pending_tab = Some(PendingTab {
            source: owner.cloned(),
            requested_epoch: target_epoch,
            integrated,
            remote_host,
            agent_cli,
            restored_pane,
            directory,
            initial_directory_grant,
            fresh_local,
            target: target.clone(),
            input_allowed,
        });
        let attached = owned.attached_view(view, input_allowed, target_epoch.is_some());
        self.wake_worker();
        Ok(attached)
    }

    pub(crate) fn attach(
        &mut self,
        target: Option<&SessionSelector>,
        format: LiveFrameFormat,
    ) -> Result<Option<AttachedView>, String> {
        let attached =
            self.registry
                .attach(target.map(|target| target.session.as_str()), |owned| {
                    let view = owned
                        .bridge
                        .attach_read_only_with(target, snapshot_encoder(format))?
                        .ok_or("terminal session closed")?;
                    owned.bridge.enable_inline_graphics(format);
                    owned.parked_input = false;
                    Ok(owned.attached_view(view, false, false))
                })?;
        if let Some(view) = &attached {
            self.parked_view = None;
            self.retire_stale_stream(&view.view.owner);
            self.wake_worker();
        }
        Ok(attached)
    }

    pub(crate) fn detach(
        &mut self,
        owner: &Attachment,
        shared: Weak<Mutex<Self>>,
    ) -> Result<(), String> {
        // Thread creation is fallible. Do it only for an actual owner and
        // before detach changes the lease, so the caller can retry safely.
        self.registry
            .reader(&owner.session)?
            .bridge
            .next_detached_generation(owner)?;
        self.ensure_worker(shared)?;
        self.retire_view(owner, false)
    }

    pub(crate) fn park_for_ssh(
        &mut self,
        owner: &Attachment,
        preserve_input: bool,
        shared: Weak<Mutex<Self>>,
    ) -> Result<(), String> {
        if self.registry.reader.is_none()
            && self
                .parked_view
                .as_ref()
                .is_some_and(|(parked, writable)| parked == owner && *writable == preserve_input)
            && self.registry.sessions.contains_key(&owner.session)
        {
            // A lost IPC receipt may only repeat the completed park of this
            // exact attachment and cannot detach a subsequently active view.
            return Ok(());
        }
        let source = self.registry.reader(&owner.session)?;
        source.bridge.next_detached_generation(owner)?;
        if preserve_input && !source.bridge.can_park_local_input(owner) {
            return Err("Wait for the current shell input before switching to SSH.".into());
        }
        self.ensure_worker(shared)?;
        self.retire_view(owner, preserve_input)?;
        self.parked_view = Some((owner.clone(), preserve_input));
        Ok(())
    }

    fn ensure_worker(&mut self, shared: Weak<Mutex<Self>>) -> Result<(), String> {
        if self.worker.is_none() {
            self.worker = Some(LocalWorker::start(shared)?);
        }
        Ok(())
    }

    fn wake_worker(&mut self) {
        if self.defer_wake {
            self.wake_pending = true;
        } else if let Some(worker) = &self.worker {
            worker.wake();
        }
    }

    fn take_deferred_wake(&mut self) -> Option<std::thread::Thread> {
        self.defer_wake = false;
        let pending = std::mem::replace(&mut self.wake_pending, false);
        pending
            .then(|| self.worker.as_ref().map(LocalWorker::thread))
            .flatten()
    }

    /// Acquire `LocalSessions` while tracking waiter contention and deferring
    /// any worker wakeup until after the mutex is released.
    pub(crate) fn with_lock<R>(
        shared: &Mutex<Self>,
        operation: impl FnOnce(&mut Self) -> Result<R, String>,
    ) -> Result<R, String> {
        let mut local = {
            let _waiter = worker::IpcWaiterGuard::enter();
            shared.lock().map_err(|_| "session unavailable")?
        };
        local.defer_wake = true;
        local.wake_pending = false;
        let result = operation(&mut local);
        let wake = local.take_deferred_wake();
        drop(local);
        if let Some(thread) = wake {
            thread.unpark();
        }
        result
    }

    /// The native WebView started a new document. Retire its old attachment
    /// and any unknown input while leaving the already launched PTY running.
    pub(crate) fn retire_renderer(&mut self) -> Result<(), String> {
        #[cfg(target_os = "linux")]
        self.phone_tabs.clear();
        if let Some(id) = self.registry.reader.clone() {
            self.discard_group_reload_writers();
            let owned = self.registry.reader(&id)?;
            let owner = owned.bridge.attachment(owned.target.epoch)?;
            self.retire_view(&owner, false)?;
        } else if let Some(pending) = self.group_reload_writers.as_mut() {
            pending.retired = true;
        }
        for session in self.registry.sessions.values_mut() {
            session.parked_input = false;
            session.passive_owner = None;
            session.passive_resize_allowed = false;
        }
        self.pending_tab = None;
        self.parked_view = None;
        Ok(())
    }

    // A lost activation receipt is replayable only while its target owns the
    // reader. Closing a different, parked session must preserve that receipt.
    fn forget_activation(&mut self, session: &str) {
        if self
            .pending_tab
            .as_ref()
            .is_some_and(|pending| pending.target.session == session)
        {
            self.pending_tab = None;
        }
    }

    fn retire_view(&mut self, owner: &Attachment, parked_input: bool) -> Result<(), String> {
        self.registry.detach(&owner.session, |owned| {
            owned.passive_resize_allowed = owned.bridge.validate_input(owner).is_ok();
            owned.bridge.detach_local_tab(owner, parked_input)?;
            owned.passive_owner = Some(owner.clone());
            owned.output_ready.store(true, Ordering::Relaxed);
            owned.parked_input = parked_input;
            Ok(())
        })?;
        self.forget_activation(&owner.session);
        if self
            .stream
            .as_ref()
            .is_some_and(|stream| stream.owner == *owner)
        {
            self.stream = None;
        }
        self.wake_worker();
        Ok(())
    }

    fn pump_detached(&mut self) -> Option<Duration> {
        let eligible = |owned: &OwnedLocalPty| owned.output_ready.load(Ordering::Relaxed);
        let (id, owned) = self
            .registry
            .next_inactive(self.pump_after.as_deref(), eligible)?;
        if self.pump_after.as_deref() != Some(id) {
            self.pump_after = Some(id.clone());
        }
        // Clear before draining so a concurrent PTY wake keeps the pane eligible.
        owned.output_ready.store(false, Ordering::Relaxed);
        if owned.bridge.pump_detached_retry().unwrap_or(false) {
            owned.output_ready.store(true, Ordering::Relaxed);
        }
        // Keep the round-robin cursor, while each ready pane contributes its
        // actual drain/write deadline to the worker's next wake.
        self.registry
            .sessions
            .iter()
            .filter(|(id, owned)| {
                self.registry.reader.as_deref() != Some(id.as_str()) && eligible(owned)
            })
            .filter_map(|(_, owned)| io_retry_delay(&owned.bridge, true))
            .min()
    }

    fn retire_stale_stream(&mut self, current: &Attachment) {
        if self
            .stream
            .as_ref()
            .is_some_and(|stream| stream.owner != *current)
        {
            self.stream = None;
        }
    }

    pub(crate) fn subscribe(
        &mut self,
        owner: Attachment,
        sink: Channel<StreamEvent>,
        observer: Option<ObserverTarget>,
        format: LiveFrameFormat,
        frame_delivery: FrameDelivery,
        shared: Weak<Mutex<Self>>,
    ) -> Result<(), String> {
        let bridge = &self.registry.reader(&owner.session)?.bridge;
        bridge.validate_attachment(&owner)?;
        if self.stream.is_some() || bridge.has_unacknowledged_frame() {
            return Err("recover the local view before subscribing again".into());
        }
        self.validate_observers(&owner, observer.as_slice())?;
        self.ensure_worker(shared)?;
        self.registry
            .reader(&owner.session)?
            .bridge
            .enable_inline_graphics(format);
        let mut stream = LocalStream::new(owner, sink, format, frame_delivery);
        stream.set_observers(observer.as_slice());
        self.stream = Some(stream);
        self.wake_worker();
        Ok(())
    }

    fn ensure_history_writer(&mut self, enabled: bool) -> Result<(), String> {
        if enabled && self.history_writer.is_none() {
            self.history_writer = Some(HistoryWriter::start(
                self.worker.as_ref().unwrap().thread(),
            )?);
        }
        Ok(())
    }

    /// Phase 1 (critical path): drain active/detached PTYs, build the next
    /// frame delivery envelope, and wake any first-input waiters. Released
    /// before `delivery.send()` so WebKit decodes/paints in parallel with
    /// background bookkeeping.
    fn pump_delivery(&mut self) -> (Option<Duration>, Option<Delivery>) {
        let (terminal_wait, delivery) = self.pump_terminals();
        if let Some(waiter) = self.first_input_waiter.take() {
            waiter.notify_all();
        }
        (terminal_wait, delivery)
    }

    /// Phase 2 (background path): run execution journaling, completion
    /// notifications, command history metadata, companion sync, and pane
    /// history checkpointing after any pending frame delivery is already in flight.
    fn pump_bookkeeping(&mut self) -> Option<Duration> {
        let retry_journal = self.record_execution_outputs();
        self.notify_completed_commands();
        let retry_metadata = self.record_command_metadata();
        #[cfg(target_os = "linux")]
        self.publish_companion_shell();
        let mut retry_history = false;
        if let Some(writer) = &self.history_writer {
            for pane in self.registry.sessions.values_mut() {
                if let Some(history) = &mut pane.history {
                    retry_history |= history.update(writer, &pane.bridge, pane.target.epoch);
                }
            }
        }
        (retry_history || retry_metadata || retry_journal).then_some(TICK)
    }

    #[cfg(target_os = "linux")]
    fn service_phone(&mut self) {
        use crate::terminal_remote::Reply;
        for owned in self.registry.sessions.values_mut() {
            let Some(job) = owned.phone.take() else {
                continue;
            };
            let history_cursor = job.history_cursor();
            let wants_codex = job.wants_codex();
            let bridge = &mut owned.bridge;
            let Ok(owner) = bridge.attachment(owned.target.epoch) else {
                job.reject(Reply::Gone);
                continue;
            };
            let active = self.registry.reader.as_ref() == Some(&owner.session);
            let writable = (active || owned.parked_input) && bridge.phone_writable(&owner);
            if job.tab().is_some() {
                if writable && !owned.remote_shell {
                    self.phone_tabs.offer(job, owner.epoch);
                } else {
                    job.reject(Reply::ReadOnly);
                }
                continue;
            }
            job.answer(owner.generation, writable, |input| {
                let Some(write) = input else {
                    if let Some(cursor) = &history_cursor {
                        return bridge
                            .phone_history(owner.epoch, |t| Reply::hosted_history(t, cursor))
                            .unwrap_or(Reply::Busy);
                    }
                    return bridge
                        .phone_frame(owner.epoch, |frame, history| {
                            // A resize or synchronized update can leave only an older
                            // snapshot available. Publishing it without its history would
                            // discard the phone's scrollback and outstanding cursors.
                            if history.is_none() {
                                return Reply::Busy;
                            }
                            let reply = Reply::hosted_with_history(frame, history);
                            match history {
                                Some(t) if wants_codex => reply.for_hosted_codex(t, || {
                                    bridge.matches_live_child(|pid| {
                                        crate::codex_preview::foreground_codex(pid).is_some()
                                    })
                                }),
                                _ => reply,
                            }
                        })
                        .unwrap_or(Reply::Busy);
                };
                if bridge.first_editor_wait().is_some() {
                    return Reply::Busy;
                }
                let Some(alternate) =
                    bridge.phone_history(owner.epoch, |t| t.alternate_screen_active())
                else {
                    return Reply::Busy;
                };
                if alternate != write.alternate {
                    return Reply::Gone;
                }
                let codex = (write.input.is_submission() || write.input.is_codex_action())
                    && bridge.matches_live_child(|pid| {
                        crate::codex_preview::foreground_codex(pid).is_some()
                    });
                let result = bridge.phone_input(&owner, |terminal| {
                    write.input.hosted_bytes(terminal, || codex)
                });
                if result.is_ok() {
                    owned.captured_add = None;
                    if active {
                        let _ = bridge.flush_attached_input(owner.epoch);
                    } else {
                        owned.output_ready.store(true, Ordering::Relaxed);
                    }
                }
                Reply::admitted(result.is_ok())
            });
        }
    }

    fn pump_terminals(&mut self) -> (Option<Duration>, Option<Delivery>) {
        #[cfg(target_os = "linux")]
        self.service_phone();
        let detached_wait = self.pump_detached();
        let mut retry_preview = false;
        let preview = self.stream.as_ref().and_then(|stream| {
            stream.observations().find_map(|(target, revision)| {
                self.retained_bridge(target.epoch)
                    .and_then(|bridge| {
                        bridge.observe_channel_with_base(
                            target.epoch,
                            revision,
                            stream.format,
                            stream.frame_delivery.binary(),
                            stream.frame_delivery.preview_deltas(),
                            stream.observer_base(target),
                        )
                    })
                    .ok()
                    .and_then(|(result, base)| {
                        retry_preview |= result.retry;
                        result
                            .frame
                            .map(|(revision, frame)| (target, revision, frame, base))
                    })
            })
        });
        let Some(stream) = self.stream.as_mut() else {
            let active = self
                .registry
                .reader
                .as_ref()
                .and_then(|id| self.registry.sessions.get_mut(id))
                .and_then(|owned| {
                    owned
                        .bridge
                        .pump_unpublished_retry()
                        .ok()
                        .and_then(|retry| io_retry_delay(&owned.bridge, retry))
                });
            return (active.into_iter().chain(detached_wait).min(), None);
        };
        let Ok(owned) = self.registry.reader(&stream.owner.session) else {
            self.stream = None;
            return (detached_wait, None);
        };
        if owned.bridge.validate_attachment(&stream.owner).is_err() {
            self.stream = None;
            return (detached_wait, None);
        }
        let (stream_wait, delivery) = stream.pump(&mut owned.bridge, preview);
        let wait = stream_wait
            .into_iter()
            .chain(detached_wait)
            .chain(retry_preview.then_some(TICK))
            .min();
        (wait, delivery)
    }

    fn validate_observers(
        &self,
        owner: &Attachment,
        targets: &[ObserverTarget],
    ) -> Result<(), String> {
        if targets.len() > MAX_OBSERVERS {
            return Err("too many split pane observations".into());
        }
        for (index, target) in targets.iter().enumerate() {
            if target.epoch == owner.epoch
                || target.layout == 0
                || targets[..index].iter().any(|previous| {
                    previous.epoch == target.epoch || previous.layout == target.layout
                })
            {
                return Err("invalid split pane observation".into());
            }
            self.target_for_epoch(target.epoch)?;
        }
        Ok(())
    }

    pub(crate) fn set_observers(
        &mut self,
        owner: &Attachment,
        stream_id: u32,
        targets: &[ObserverTarget],
    ) -> Result<(), String> {
        self.registry
            .reader(&owner.session)?
            .bridge
            .validate_attachment(owner)?;
        self.validate_observers(owner, targets)?;
        let stream = self
            .stream
            .as_mut()
            .filter(|stream| stream.owner == *owner && stream.id() == stream_id)
            .ok_or("stale local stream")?;
        stream.set_observers(targets);
        self.wake_worker();
        Ok(())
    }

    pub(crate) fn resize_observed_pane(
        &mut self,
        owner: &Attachment,
        stream_id: u32,
        target: ObserverTarget,
        rows: usize,
        cols: usize,
        window_pixels: ViewportPixels,
    ) -> Result<(), String> {
        self.registry
            .reader(&owner.session)?
            .bridge
            .validate_input(owner)?;
        if !self.stream.as_ref().is_some_and(|stream| {
            stream.owner == *owner && stream.id() == stream_id && stream.observes(target)
        }) {
            return Err("stale split pane observation".into());
        }
        let target = self.target_for_epoch(target.epoch)?;
        let pane = self.registry.owned(&target.session)?;
        pane.bridge
            .resize_with_window_pixels(target.epoch, rows, cols, Some(window_pixels))?;
        pane.output_ready.store(true, Ordering::Relaxed);
        self.wake_worker();
        Ok(())
    }

    fn validate_pane_owner(&self, owner: &Attachment) -> Result<(), String> {
        let owned = self
            .registry
            .sessions
            .get(&owner.session)
            .ok_or("Local pane is no longer retained.")?;
        let bridge = &owned.bridge;
        if bridge.validate_attachment(owner).is_err() {
            let inactive = self.registry.reader.as_deref() != Some(&owner.session);
            let current = bridge.attachment(owner.epoch)?;
            if !inactive
                || owned.passive_owner.as_ref() != Some(owner)
                || owner.generation.checked_add(1) != Some(current.generation)
            {
                return Err("Local pane observation attachment changed.".into());
            }
        }
        Ok(())
    }
    pub(crate) fn resize_pane(
        &mut self,
        owner: &Attachment,
        layout: u32,
        sequence: u32,
        rows: usize,
        cols: usize,
        window_pixels: Option<ViewportPixels>,
    ) -> Result<PaneResizeReceipt, String> {
        if layout == 0 || sequence == 0 || !(1..=128).contains(&rows) || !(1..=256).contains(&cols)
        {
            return Err("Invalid local pane geometry binding.".into());
        }
        self.validate_pane_owner(owner)?;
        let owned = self.registry.sessions.get_mut(&owner.session).unwrap();
        if owned.bridge.validate_input(owner).is_err()
            && !(owned.passive_owner.as_ref() == Some(owner) && owned.passive_resize_allowed)
        {
            return Err("Read-only local panes cannot resize the PTY.".into());
        }

        if owned
            .passive_resize
            .as_ref()
            .is_some_and(|(previous, l, s)| previous == owner && (layout, sequence) <= (*l, *s))
        {
            return Err("Stale local pane geometry.".into());
        }
        owned.passive_resize = Some((owner.clone(), layout, sequence));
        owned
            .bridge
            .resize_with_window_pixels(owner.epoch, rows, cols, window_pixels)?;
        owned.output_ready.store(true, Ordering::Relaxed);
        self.wake_worker();
        Ok(PaneResizeReceipt {
            owner: owner.clone(),
            layout,
            sequence,
            resized: true,
        })
    }

    pub(crate) fn observe_pane(
        &self,
        owner: &Attachment,
        layout: u32,
        revision: Option<u32>,
    ) -> Result<PaneObservation, String> {
        if layout == 0 {
            return Err("Invalid local pane binding.".into());
        }
        self.validate_pane_owner(owner)?;
        let bridge = self.retained_bridge(owner.epoch)?;
        let frame = bridge.observe_frame(owner.epoch, revision)?;
        Ok(PaneObservation {
            owner: owner.clone(),
            layout,
            frame,
        })
    }

    pub(crate) fn observe_shell(
        &mut self,
        owner: &Attachment,
        epoch: u32,
        revision: Option<u32>,
    ) -> Result<Option<WireFrame>, String> {
        self.registry
            .reader(&owner.session)?
            .bridge
            .validate_attachment(owner)?;
        if self.stream.is_some() || epoch == owner.epoch {
            return Err("invalid split pane observation".into());
        }
        self.observe_snapshot(epoch, revision)
    }

    fn observe_snapshot(
        &self,
        epoch: u32,
        revision: Option<u32>,
    ) -> Result<Option<WireFrame>, String> {
        self.retained_bridge(epoch)?.observe_frame(epoch, revision)
    }

    fn retained_bridge(&self, epoch: u32) -> Result<&LiveBridge, String> {
        self.registry
            .sessions
            .values()
            .find(|owned| owned.target.epoch == epoch)
            .map(|owned| &owned.bridge)
            .ok_or_else(|| "no such retained local shell".into())
    }

    #[cfg(test)]
    pub(crate) fn acknowledge_stream(
        &mut self,
        owner: &Attachment,
        stream_id: u32,
        sequence: Counter,
        revision: Option<Counter>,
    ) -> Result<(), String> {
        self.acknowledge_stream_with_preview(owner, stream_id, sequence, revision, None)
    }

    pub(crate) fn acknowledge_stream_with_preview(
        &mut self,
        owner: &Attachment,
        stream_id: u32,
        sequence: Counter,
        revision: Option<Counter>,
        preview: Option<PreviewAcknowledgement>,
    ) -> Result<(), String> {
        let owned = self.registry.reader(&owner.session)?;
        owned.bridge.validate_attachment(owner)?;
        let stream = self
            .stream
            .as_mut()
            .filter(|stream| stream.owner == *owner && stream.id() == stream_id)
            .ok_or("stale local stream")?;
        stream.acknowledge_with_preview(
            &mut owned.bridge,
            Receipt { sequence, revision },
            preview,
        )?;
        self.wake_worker();
        Ok(())
    }

    pub(crate) fn poll(&mut self, owner: &Attachment) -> Result<Option<Update>, String> {
        if self.stream.is_some() {
            return Err("local channel owns frame publication".into());
        }
        self.attached(owner, LiveBridge::poll_update)
    }

    pub(crate) fn acknowledge_frame(
        &mut self,
        owner: &Attachment,
        revision: u64,
    ) -> Result<(), String> {
        if self.stream.is_some() {
            return Err("local channel owns frame publication".into());
        }
        self.attached(owner, |bridge, epoch| {
            bridge.acknowledge_publication(epoch, revision)
        })?;
        #[cfg(target_os = "linux")]
        self.publish_companion_shell();
        Ok(())
    }

    pub(crate) fn recover(
        &mut self,
        owner: &Attachment,
        format: LiveFrameFormat,
    ) -> Result<AttachedView, String> {
        // Keep LiveBridge's idempotent previous-generation recovery rules.
        let owned = self.registry.reader(&owner.session)?;
        let view = owned
            .bridge
            .resume_with(Some(owner), snapshot_encoder(format))?
            .ok_or("terminal session closed")?;
        owned.bridge.enable_inline_graphics(format);
        let input_allowed = owned.bridge.can_resume_local_input();
        let attached = owned.attached_view(view, input_allowed, false);
        self.retire_stale_stream(&attached.view.owner);
        #[cfg(target_os = "linux")]
        self.publish_companion_shell();
        Ok(attached)
    }

    pub(crate) fn attached<R>(
        &mut self,
        owner: &Attachment,
        operation: impl FnOnce(&mut LiveBridge, u32) -> Result<R, String>,
    ) -> Result<R, String> {
        let bridge = &mut self.registry.reader(&owner.session)?.bridge;
        let epoch = bridge.validate_attachment(owner)?;
        operation(bridge, epoch)
    }

    /// Read one explicitly selected live local PTY without moving the reader
    /// or issuing a new input lease. A parked view can have a retired generation.
    pub(crate) fn workspace_commands(
        &self,
        target: &SessionSelector,
    ) -> Result<tauri_terminal_frame_bridge::live::CommandBlockSnapshot, String> {
        let owned = self
            .registry
            .sessions
            .get(&target.session)
            .filter(|owned| !owned.remote_shell && owned.target == *target)
            .ok_or("The selected local command pane changed. Search again.")?;
        owned.bridge.command_blocks(target.epoch)
    }

    fn agent_bridge(&mut self, owner: &Attachment) -> Result<&mut LiveBridge, String> {
        let owned = self.registry.reader(&owner.session)?;
        if owned.remote_shell {
            return Err("Remote shells cannot receive local command proposals.".into());
        }
        Ok(&mut owned.bridge)
    }

    pub(crate) fn retains_agent_owner(&self, owner: &Attachment) -> bool {
        self.registry
            .sessions
            .get(&owner.session)
            .is_some_and(|owned| !owned.remote_shell && owned.target.epoch == owner.epoch)
    }

    pub(crate) fn organism_activity(
        &mut self,
        owner: &Attachment,
        last: Option<u64>,
    ) -> Option<crate::organism::Activity> {
        let owned = self.registry.reader(&owner.session).ok()?;
        if owned.remote_shell || !owned.bridge.has_acknowledged_frame() {
            return None;
        }
        let epoch = owned.bridge.validate_attachment(owner).ok()?;
        let current = owned.bridge.command_activity(epoch).ok()?;
        if current.alternate_screen {
            return None;
        }
        let sequence = current.newest_completed.map(Counter::get);
        // Only classify a newly observed, live shell completion. No command
        // string, output, folder or retained record enters the window model.
        let completed = sequence
            .filter(|&n| last.is_some_and(|old| n > old))
            .and_then(|n| owned.bridge.notification_completion(epoch, n).ok()?)
            .map(|(command, exit)| (jterm_core::organism::classify_command(&command), exit));
        Some(crate::organism::Activity {
            sequence: sequence.unwrap_or_default(),
            running: current.running,
            completed,
        })
    }

    pub(crate) fn agent_prompt(&mut self, owner: &Attachment) -> Result<(Counter, u64), String> {
        self.agent_bridge(owner)?.agent_prompt(owner)
    }

    pub(crate) fn deliver_agent_command(
        &mut self,
        owner: &Attachment,
        prompt: Counter,
        input_revision: u64,
        delivery: &crate::shell_agent::Delivery<'_>,
    ) -> Result<Option<u64>, String> {
        use crate::shell_agent::Delivery;
        let bridge = self.agent_bridge(owner)?;
        let sequence = bridge
            .completed_pane_cursor(owner.epoch)?
            .map_or(0, Counter::get)
            .checked_add(1);
        match delivery {
            Delivery::Edit(line) => {
                bridge.insert_agent_command(owner, prompt, input_revision, line)?
            }
            Delivery::Confirmed(_) => {
                bridge.submit_confirmed_line(owner, prompt, input_revision, delivery.line())?
            }
        }
        self.wake_worker();
        Ok(sequence)
    }

    /// Wait on the blocking pool, releasing the registry while the PTY
    /// worker reads jsh's startup output. The renderer serializes events.
    /// An owner change during a wait must never redirect the pending key.
    pub(crate) fn editor_input<R>(
        shared: &Mutex<Self>,
        owner: Attachment,
        operation: impl FnOnce(&mut Self, Attachment) -> Result<R, String>,
    ) -> Result<R, String> {
        let mut local = {
            let _waiter = worker::IpcWaiterGuard::enter();
            shared.lock().map_err(|_| "session unavailable")?
        };
        loop {
            let owned = local.registry.reader(&owner.session)?;
            let Some(delay) = owned.bridge.first_editor_wait() else {
                // Both paths validate their attachment on admission. A raw
                // line retry may continue an existing partial write, whereas
                // a logical key must first establish that the writer is idle.
                local.defer_wake = true;
                local.wake_pending = false;
                let result = operation(&mut local, owner);
                let wake = local.take_deferred_wake();
                drop(local);
                if let Some(thread) = wake {
                    thread.unpark();
                }
                return result;
            };
            owned.bridge.validate_input(&owner)?;
            let waiter = local.first_input_waiter.get_or_insert_default().clone();
            (local, _) = waiter
                .wait_timeout(local, delay)
                .map_err(|_| "session unavailable")?;
        }
    }

    /// Stage real, unflushed input under the registry lock for a parking test.
    /// The normal IPC path tries an immediate write to the PTY.
    #[cfg(test)]
    pub(crate) fn queue_input_before_flush(
        &mut self,
        owner: &Attachment,
        text: &str,
    ) -> Result<(), String> {
        let bridge = &mut self.registry.reader(&owner.session)?.bridge;
        let epoch = bridge.validate_logical_input(owner)?;
        bridge.text(epoch, text)?;
        assert!(!bridge.can_park_local_input(owner));
        Ok(())
    }

    pub(crate) fn input<R>(
        &mut self,
        owner: &Attachment,
        operation: impl FnOnce(&mut LiveBridge, u32) -> Result<R, String>,
    ) -> Result<R, String> {
        self.input_pty(owner, |owned, epoch| {
            #[cfg(target_os = "linux")]
            {
                owned.captured_add = None;
            }
            operation(&mut owned.bridge, epoch)
        })
    }

    /// A negative receipt is only possible before looking up native samples
    /// or writing a byte. Any failure after admission must stop the queue.
    pub(crate) fn text_strokes(
        &mut self,
        owner: &Attachment,
        keyboard: &Mutex<crate::native_keyboard::Samples>,
        events: &mut [[tauri_terminal_frame_bridge::live::KeyEvent; 2]],
    ) -> Result<bool, String> {
        if !self.notifications.window_active || self.check_folder_source(Some(owner)).is_err() {
            return Ok(false);
        }
        self.input_pty(owner, |owned, epoch| {
            let bridge = &mut owned.bridge;
            if !bridge.can_group_text_strokes() {
                return Ok(false);
            }
            // A declined probe can still be a continuation of a preview.
            // Only an admitted packet interrupts it.
            #[cfg(target_os = "linux")]
            {
                owned.captured_add = None;
            }
            let mut keyboard = keyboard.lock().map_err(|_| "keyboard unavailable")?;
            for [press, release] in events {
                let native = keyboard.take(press);
                let tracks = bridge.key_event(epoch, press, native)?;
                let native = keyboard.take(release);
                if tracks {
                    bridge.key_event(epoch, release, native)?;
                }
            }
            Ok(true)
        })
    }

    fn input_pty<R>(
        &mut self,
        owner: &Attachment,
        operation: impl FnOnce(&mut OwnedLocalPty, u32) -> Result<R, String>,
    ) -> Result<R, String> {
        let owned = self.registry.reader(&owner.session)?;
        let epoch = owned.bridge.validate_logical_input(owner)?;
        let result = operation(owned, epoch);
        if result.is_ok() {
            // Write newly enqueued bytes straight to the PTY fd on the IPC
            // thread instead of paying an extra worker wakeup hop first.
            let _ = owned.bridge.flush_attached_input(epoch);
        }
        self.wake_worker();
        result
    }

    pub(crate) fn write_raw(&mut self, owner: Attachment, bytes: Vec<u8>) -> Result<usize, String> {
        let owned = self.registry.reader(&owner.session)?;
        #[cfg(target_os = "linux")]
        {
            owned.captured_add = None;
        }
        let result = owned.bridge.write_owned_raw(owner, bytes);
        self.wake_worker();
        result
    }

    pub(crate) fn close_pane(
        &mut self,
        owner: &Attachment,
        confirmed: bool,
    ) -> Result<tauri_terminal_frame_bridge::live::CloseOutcome, String> {
        self.close_pane_after_review(owner, confirmed, |bridge| bridge.close_work(owner))
    }

    fn close_pane_after_review(
        &mut self,
        owner: &Attachment,
        confirmed: bool,
        inspect: impl FnOnce(
            &LiveBridge,
        ) -> Result<tauri_terminal_frame_bridge::live::CloseWork, String>,
    ) -> Result<tauri_terminal_frame_bridge::live::CloseOutcome, String> {
        if self.closed_panes.contains(owner) {
            return Ok(tauri_terminal_frame_bridge::live::CloseOutcome {
                closed: true,
                cleanup_pending: false,
                work: tauri_terminal_frame_bridge::live::CloseWork {
                    owner: owner.clone(),
                    requires_confirmation: false,
                    reason: "exited".into(),
                    description: "The terminal session is already closed.".into(),
                },
            });
        }
        let bridge = &self
            .registry
            .sessions
            .get(&owner.session)
            .ok_or("No such retained local terminal.")?
            .bridge;
        let work = inspect(bridge)?;
        if work.requires_confirmation && !confirmed {
            return Ok(tauri_terminal_frame_bridge::live::CloseOutcome {
                closed: false,
                work,
                cleanup_pending: false,
            });
        }
        let result = self.close(owner)?;
        if self.closed_panes.len() >= 16 {
            self.closed_panes.pop_front();
        }
        self.closed_panes.push_back(owner.clone());
        Ok(tauri_terminal_frame_bridge::live::CloseOutcome {
            closed: true,
            work,
            cleanup_pending: result.cleanup_pending,
        })
    }

    pub(crate) fn close(&mut self, owner: &Attachment) -> Result<CloseStatus, String> {
        // Input/status IPC can observe completion before the background pump.
        // Save those metadata records while the exact PTY is still retained.
        self.record_command_metadata();
        // An already issued close still addresses this exact stable PTY and
        // epoch if recovery has since rotated its view generation.
        let (closed, result) = self.registry.close(&owner.session, |owned| {
            let epoch = owned.bridge.validate_session(owner)?;
            #[cfg(test)]
            let close = LiveBridge::close_shell_fixture;
            #[cfg(not(test))]
            let close = LiveBridge::close;
            close(&mut owned.bridge, epoch)
        })?;
        self.forget_activation(&owner.session);
        if let Some(history) = closed.history {
            history.close();
        }
        if self
            .stream
            .as_ref()
            .is_some_and(|stream| stream.owner.session == owner.session)
        {
            self.stream = None;
        }
        self.wake_worker();
        Ok(result)
    }
}

#[cfg(test)]
mod tests;
