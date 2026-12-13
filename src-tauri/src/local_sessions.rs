//! Local desktop ownership, separate from the SSH transport.
mod chat;
pub(crate) mod close_batch;
mod command_history;
mod execution_journal;
mod history;
mod notifications;
mod stream;
mod worker;
pub(crate) use chat::LocalShellStatus;
pub(crate) use history::HistoryRequest;
use history::{HistoryWriter, PaneHistory};
use std::{
    collections::{btree_map::Entry, BTreeMap, HashSet},
    os::{fd::AsFd, unix::fs::OpenOptionsExt},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Condvar, Mutex, Weak,
    },
    time::{Duration, Instant},
};
pub(crate) use stream::{
    Counter, FrameDelivery, ObserverTarget, PreviewAcknowledgement, StreamEvent,
};
use stream::{Delivery, LocalStream, Receipt, MAX_OBSERVERS};
use tauri::ipc::Channel;
#[cfg(target_os = "linux")]
use tauri_terminal_frame_bridge::live::{BlockSelection, FailedCommandCapture};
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

#[derive(serde::Serialize)]
pub(crate) struct WorkingDirectory {
    session: String,
    epoch: u32,
    cwd: Option<String>,
}
fn valid_directory(value: &str) -> bool {
    value.len() <= 4096 && !value.contains('\0') && std::path::Path::new(value).is_absolute()
}
pub(crate) fn requested_directory(
    value: Option<String>,
) -> Result<Option<std::path::PathBuf>, String> {
    value
        .map(|value| {
            if valid_directory(&value) {
                Ok(std::path::PathBuf::from(value))
            } else {
                Err(
                    "Choose an absolute working directory of at most 4096 UTF-8 bytes without NUL."
                        .into(),
                )
            }
        })
        .transpose()
}
fn open_directory(path: &std::path::Path) -> Result<std::fs::File, String> {
    std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC)
        .open(path)
        .map_err(|error| format!("Cannot open saved working directory: {error}"))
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
    bridge: LiveBridge,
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

pub(crate) struct TabActivation {
    pub(crate) preserve_input: bool,
    pub(crate) integrated: bool,
    pub(crate) remote_host: Option<crate::remote_hosts::Selection>,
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
}

struct PendingTab {
    source: Option<Attachment>,
    requested_epoch: Option<u32>,
    integrated: bool,
    remote_host: Option<crate::remote_hosts::Selection>,
    restored_pane: Option<String>,
    directory: Option<std::path::PathBuf>,
    initial_directory_grant: bool,
    fresh_local: bool,
    target: Attachment,
    input_allowed: bool,
}

struct GroupReloadWriters {
    ticket: String,
    expires: Instant,
    retired: bool,
    panes: Vec<(Attachment, bool)>,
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
    parked_view: Option<(Attachment, bool)>,
    stream: Option<LocalStream>,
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
    pub(crate) fn begin_clipboard_scope(&mut self) -> String {
        for owned in self.registry.sessions.values_mut() {
            owned.bridge.retire_clipboard_write();
        }
        let scope = uuid::Uuid::new_v4().simple().to_string();
        self.clipboard_scope = Some((scope.clone(), 0));
        scope
    }

    pub(crate) fn clipboard_read_response(
        &mut self,
        scope: &str,
        owner: &Attachment,
        query: &jterm_engine::clipboard::ReadQuery,
        text: Option<&str>,
    ) -> Result<bool, String> {
        if self
            .clipboard_scope
            .as_ref()
            .is_none_or(|(current, _)| current != scope)
        {
            return Ok(false);
        }
        let owned = self.registry.reader(&owner.session)?;
        if owned.remote_shell {
            return Ok(false);
        }
        let result = owned.bridge.reply_clipboard_read(owner, query, text);
        if let Some(worker) = &self.worker {
            worker.wake();
        }
        result
    }

    pub(crate) fn clipboard_access_step(
        &mut self,
        scope: &str,
        sequence: u32,
        owner: Option<&Attachment>,
        write_enabled: bool,
        read_authorization: Option<Arc<AtomicBool>>,
        refresh: bool,
    ) -> Result<ClipboardEffects, String> {
        let Some((current, last)) = self.clipboard_scope.as_mut() else {
            return Ok(ClipboardEffects::default());
        };
        if current != scope || sequence <= *last {
            return Ok(ClipboardEffects::default());
        }
        *last = sequence;
        let selected = if write_enabled || read_authorization.is_some() {
            owner.and_then(|owner| {
                self.registry
                    .reader(&owner.session)
                    .ok()
                    .filter(|owned| {
                        !owned.remote_shell && owned.bridge.validate_input(owner).is_ok()
                    })
                    .map(|_| owner.session.clone())
            })
        } else {
            None
        };
        for (id, owned) in &mut self.registry.sessions {
            if refresh {
                owned.bridge.retire_clipboard_write();
            }
            owned.bridge.configure_clipboard_access(
                write_enabled && selected.as_ref() == Some(id),
                if selected.as_ref() == Some(id) {
                    read_authorization.clone()
                } else {
                    None
                },
                jterm_core::review_input::is_terminal_visual_spoofing_character,
            );
        }
        if let (Some(id), Some(owner)) = (selected, owner) {
            let bridge = &mut self.registry.sessions.get_mut(&id).unwrap().bridge;
            Ok(ClipboardEffects {
                write: bridge.take_clipboard_write(owner)?,
                query: bridge.take_clipboard_read(owner)?,
            })
        } else {
            Ok(ClipboardEffects::default())
        }
    }

    pub(crate) fn set_terminal_colors(
        &mut self,
        colors: Option<jterm_engine::colors::TerminalDefaultColors>,
    ) {
        self.terminal_colors = Some(colors);
        for pty in self.registry.sessions.values_mut() {
            pty.bridge.set_color_defaults(colors);
            pty.output_ready.store(true, Ordering::Relaxed);
        }
        if let Some(worker) = &self.worker {
            worker.wake();
        }
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn retains_companion_shell(&self, session: &str) -> bool {
        self.registry
            .sessions
            .get(session)
            .is_some_and(|pty| !pty.remote_shell)
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn notify_companion(&mut self, wake: Arc<crate::companion::Wake>) {
        self.companion = Some((wake.clone(), self.companion_shell()));
        wake.notify();
    }

    #[cfg(target_os = "linux")]
    fn publish_companion_shell(&mut self) {
        if self.companion.is_none() {
            return;
        }
        let next = self.companion_shell();
        if let Some((wake, published)) = self.companion.as_mut().filter(|(_, old)| *old != next) {
            *published = next;
            wake.notify();
        }
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn companion_shell(&self) -> Option<crate::companion::ShellView> {
        let id = self.registry.reader.as_ref()?;
        let pty = self.registry.sessions.get(id)?;
        if !pty.bridge.has_acknowledged_frame() {
            return None;
        }
        Self::observe_companion_shell(pty)
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn retained_companion_shell(
        &self,
        session: &str,
    ) -> Option<(u32, crate::companion::ShellView)> {
        let pty = self.registry.sessions.get(session)?;
        Some((pty.target.epoch, Self::observe_companion_shell(pty)?))
    }

    #[cfg(target_os = "linux")]
    fn observe_companion_shell(pty: &OwnedLocalPty) -> Option<crate::companion::ShellView> {
        if pty.remote_shell {
            return None;
        }
        let activity = pty.bridge.command_activity(pty.target.epoch).ok()?;
        if activity.alternate_screen {
            return None;
        }
        Some(crate::companion::ShellView {
            session: pty.target.session.clone(),
            completed: activity.newest_completed.map(|sequence| sequence.get()),
            exit: activity.newest_exit,
            running: activity.running,
        })
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn companion_failed_output(
        &self,
        pane: &str,
        sequence: u64,
    ) -> Result<&str, String> {
        let id = self
            .registry
            .reader
            .as_ref()
            .filter(|id| id.as_str() == pane);
        let pty = id
            .and_then(|id| self.registry.sessions.get(id))
            .filter(|pty| !pty.remote_shell && pty.bridge.has_acknowledged_frame())
            .ok_or("Use a failed command from the current local terminal.")?;
        pty.bridge.failed_command_output(pty.target.epoch, sequence)
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn companion_review_terminal(
        &self,
        pane: &str,
    ) -> Result<(Attachment, std::path::PathBuf), String> {
        let pty = self
            .registry
            .reader
            .as_ref()
            .filter(|id| id.as_str() == pane)
            .and_then(|id| self.registry.sessions.get(id))
            .filter(|pty| !pty.remote_shell && pty.bridge.has_acknowledged_frame())
            .ok_or("Use the acknowledged current local terminal to review archived output.")?;
        let activity = pty.bridge.command_activity(pty.target.epoch)?;
        if activity.running || activity.alternate_screen || activity.prompt.is_none() {
            return Err("Review archived output from an idle normal local terminal.".into());
        }
        let directory = pty
            .local_directory()?
            .ok_or("The current local terminal directory could not be verified.")?;
        Ok((pty.bridge.attachment(pty.target.epoch)?, directory))
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn companion_failed_capture(
        &self,
        pane: &str,
        request: FailedCaptureRequest<'_>,
    ) -> Result<(FailedCommandCapture, std::path::PathBuf), String> {
        let pty = self
            .registry
            .reader
            .as_ref()
            .filter(|id| id.as_str() == pane)
            .and_then(|id| self.registry.sessions.get(id))
            .filter(|pty| !pty.remote_shell && pty.bridge.has_acknowledged_frame())
            .ok_or("Use a failed command from the current local terminal.")?;
        let epoch = pty.target.epoch;
        let owner = pty.bridge.attachment(epoch)?;
        let capture_enabled = jterm_core::execution_journal::output_capture_enabled();
        let redact = |text: &str| {
            let redacted = jterm_core::redact::redact_secrets(text);
            jterm_core::review_input::safe_multiline_display(&redacted, usize::MAX)
        };
        let captured = match request {
            FailedCaptureRequest::Latest(sequence) => {
                pty.bridge
                    .capture_failed_command(&owner, sequence, capture_enabled, redact)
            }
            FailedCaptureRequest::CommandBlock {
                owner: requested,
                selection,
            } => {
                if requested != &owner {
                    return Err("The failed command belongs to another terminal attachment.".into());
                }
                pty.bridge.capture_selected_failed_command(
                    &owner,
                    selection,
                    capture_enabled,
                    redact,
                )
            }
            FailedCaptureRequest::Execution(id) => {
                if !jterm_core::execution_journal::is_valid_jsh_execution_id(id) {
                    return Err("Enter a valid jsh execution ID.".into());
                }
                pty.bridge
                    .capture_failed_execution(&owner, id, capture_enabled, redact)
            }
        }?;
        let cwd = pty
            .local_directory()?
            .ok_or("The current local terminal directory could not be verified.")?;
        Ok((captured, cwd))
    }

    pub(crate) fn open(
        &mut self,
        integrated: bool,
        format: LiveFrameFormat,
        history: Option<HistoryRequest>,
        window_pixels: Option<ViewportPixels>,
        shared: Weak<Mutex<Self>>,
    ) -> Result<OpenedShell, String> {
        self.open_in_directory(integrated, format, history, window_pixels, None, shared)
    }

    pub(crate) fn open_in_directory(
        &mut self,
        integrated: bool,
        format: LiveFrameFormat,
        history: Option<HistoryRequest>,
        window_pixels: Option<ViewportPixels>,
        directory: Option<std::path::PathBuf>,
        shared: Weak<Mutex<Self>>,
    ) -> Result<OpenedShell, String> {
        // Keep the ordinary opener fail-closed if *any* PTY remains.
        if !self.registry.sessions.is_empty() {
            return Err("close the existing session first".into());
        }
        let owner = self.open_fresh(
            integrated,
            format,
            history,
            window_pixels,
            directory,
            shared,
        )?;
        let pane_history_id = self
            .retained_bridge(owner.epoch)?
            .completed_pane_id()
            .map(str::to_owned);
        Ok(OpenedShell {
            owner,
            pane_history_id,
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
        self.open_fresh(false, format, None, window_pixels, None, shared)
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
        window_pixels: Option<ViewportPixels>,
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
                prev_epoch,
                integrated,
                format,
                history,
                window_pixels,
                worker,
                colors,
                directory,
                None,
            )?;
            Ok((owner.session.clone(), owned, owner))
        })?;
        self.last_epoch = owner.epoch;
        self.parked_view = None;
        self.worker.as_ref().unwrap().wake();
        Ok(owner)
    }

    #[allow(clippy::too_many_arguments)]
    fn spawn(
        prev_epoch: u32,
        integrated: bool,
        format: LiveFrameFormat,
        history: Option<HistoryRequest>,
        window_pixels: Option<ViewportPixels>,
        worker: &LocalWorker,
        colors: Option<jterm_engine::colors::TerminalDefaultColors>,
        inherited_directory: Option<std::fs::File>,
        remote_host: Option<&crate::remote_hosts::Selection>,
    ) -> Result<(OwnedLocalPty, Attachment), String> {
        let launch = crate::cli::launch_options();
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
        bridge.enable_inline_graphics(format);
        bridge.set_hyperlink_policy(jterm_core::link::is_openable_osc8);
        let local_shell = preferences.local_shell.as_deref().filter(|_| !integrated);
        let editor_env = if remote_host.is_none() && execute.is_none() {
            let program = local_shell.unwrap_or(if integrated { "jsh" } else { "/bin/sh" });
            crate::vim9_workbench::shell::environment(
                program,
                preferences.vim_workbench && !launch.safe_mode,
            )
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
        } else if let Some(argv) = execute {
            let directory = match &launch.working_directory {
                Some(directory) => directory.clone(),
                None => std::env::current_dir()
                    .map_err(|error| format!("Cannot resolve startup directory: {error}"))?,
            };
            bridge.open_desktop_command(
                24,
                80,
                argv,
                &directory,
                window_pixels,
                crate::TERMINAL_PROGRAM_VERSION,
            )?
        } else if let Some(shell) = local_shell {
            bridge.open_desktop_custom_shell_with_environment(
                24,
                80,
                std::path::Path::new(shell),
                window_pixels,
                crate::TERMINAL_PROGRAM_VERSION,
                inherited_directory.as_ref().map(AsFd::as_fd),
                &editor_env,
            )?
        } else {
            bridge.open_desktop_shell_with_environment(
                24,
                80,
                integrated,
                window_pixels,
                crate::TERMINAL_PROGRAM_VERSION,
                inherited_directory.as_ref().map(AsFd::as_fd),
                &editor_env,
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
        bridge.set_color_defaults(colors);
        let output_ready = worker.watch(&bridge)?;
        let owner = bridge.attachment(epoch)?;
        let owned = OwnedLocalPty {
            bridge,
            vim_shell: editor_env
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
        self.activate_tab_inner(owner, target_epoch, options, shared, false)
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
        self.activate_tab_inner(None, None, options, shared, true)
    }

    fn activate_tab_inner(
        &mut self,
        owner: Option<&Attachment>,
        target_epoch: Option<u32>,
        options: TabActivation,
        shared: Weak<Mutex<Self>>,
        fresh_local: bool,
    ) -> Result<AttachedView, String> {
        let TabActivation {
            preserve_input,
            integrated,
            remote_host,
            format,
            history,
            window_pixels,
            directory,
            initial_directory_grant,
        } = options;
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

        let inherited_directory = if let Some(path) = directory.as_deref() {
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
                window_pixels,
                self.worker.as_ref().unwrap(),
                colors,
                inherited_directory,
                remote_host.as_ref(),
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
            restored_pane,
            directory,
            initial_directory_grant,
            fresh_local,
            target: target.clone(),
            input_allowed,
        });
        self.worker.as_ref().unwrap().wake();
        Ok(owned.attached_view(view, input_allowed, target_epoch.is_some()))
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
            self.worker.as_ref().unwrap().wake();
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

    /// The native WebView started a new document. Retire its old attachment
    /// and any unknown input while leaving the already launched PTY running.
    pub(crate) fn retire_renderer(&mut self) -> Result<(), String> {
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

    /// Seal only permissions previously parked by the native manager. The
    /// submitting document supplies identities, never permission flags.
    pub(crate) fn seal_group_reload_writers(&mut self, ticket: &str, owners: &[Attachment]) {
        self.discard_group_reload_writers();
        if self.registry.reader.is_some() || owners.len() > MAX_LOCAL_SHELLS {
            return;
        }
        let panes = owners
            .iter()
            .filter_map(|submitted| {
                let owned = self.registry.sessions.get(&submitted.session)?;
                if !owned.parked_input {
                    return None;
                }
                let current = self.refresh_retained_attachment(submitted).ok()?;
                if current != *submitted && owned.passive_owner.as_ref() != Some(submitted) {
                    return None;
                }
                Some((current, owned.passive_resize_allowed))
            })
            .collect::<Vec<_>>();
        if !panes.is_empty() {
            self.group_reload_writers = Some(GroupReloadWriters {
                ticket: ticket.to_owned(),
                expires: Instant::now() + Duration::from_secs(30),
                retired: false,
                panes,
            });
        }
    }

    pub(crate) fn finish_group_reload_writers(&mut self, ticket: &str, confirmed: bool) {
        if !self
            .group_reload_writers
            .as_ref()
            .is_some_and(|pending| pending.ticket == ticket)
        {
            return;
        }
        let pending = self.group_reload_writers.take().unwrap();
        if !confirmed
            || !pending.retired
            || Instant::now() >= pending.expires
            || self.registry.reader.is_some()
        {
            return;
        }
        for (owner, resize) in pending.panes {
            if let Some(owned) = self.registry.sessions.get_mut(&owner.session) {
                if owned.bridge.attachment(owner.epoch).as_ref() == Ok(&owner) {
                    owned.parked_input = true;
                    owned.passive_owner = Some(owner);
                    owned.passive_resize_allowed = resize;
                    owned.passive_resize = None;
                }
            }
        }
    }

    pub(crate) fn discard_group_reload_writers(&mut self) {
        self.group_reload_writers = None;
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
            owned.bridge.detach(owner)?;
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
        self.worker.as_ref().unwrap().wake();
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
        self.worker.as_ref().unwrap().wake();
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

    fn pump(&mut self) -> (Option<Duration>, Option<Delivery>) {
        let (terminal_wait, delivery) = self.pump_terminals();
        if let Some(waiter) = self.first_input_waiter.take() {
            waiter.notify_all();
        }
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
        let wait = terminal_wait
            .into_iter()
            .chain((retry_history || retry_metadata || retry_journal).then_some(TICK))
            .min();
        (wait, delivery)
    }

    fn pump_terminals(&mut self) -> (Option<Duration>, Option<Delivery>) {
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
        self.worker.as_ref().unwrap().wake();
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
        self.worker.as_ref().unwrap().wake();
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
        if let Some(worker) = &self.worker {
            worker.wake();
        }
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

    pub(crate) fn validate_saved_directories(
        &self,
        directories: Vec<Option<std::path::PathBuf>>,
    ) -> Result<(), String> {
        if !self.registry.sessions.is_empty() {
            return Err("Restore directories only before opening local shells.".into());
        }
        if directories.is_empty() || directories.len() > MAX_LOCAL_SHELLS {
            return Err("Choose a bounded saved shell layout.".into());
        }
        let pins = directories
            .iter()
            .filter_map(Option::as_deref)
            .map(open_directory)
            .collect::<Result<Vec<_>, _>>()?;
        drop(pins);
        Ok(())
    }

    pub(crate) fn working_directories(
        &mut self,
        owner: Option<&Attachment>,
        tabs: Vec<SessionSelector>,
    ) -> Result<Vec<WorkingDirectory>, String> {
        if let Some(owner) = owner {
            self.registry
                .reader(&owner.session)?
                .bridge
                .validate_attachment(owner)?;
        }
        if tabs.len() > MAX_LOCAL_SHELLS {
            return Err("Too many retained shell directories.".into());
        }
        let mut seen = std::collections::BTreeSet::new();
        let mut rows = Vec::new();
        for tab in tabs {
            if !seen.insert(tab.session.clone()) {
                return Err("Duplicate retained shell identity.".into());
            }
            let pty = self
                .registry
                .sessions
                .get(&tab.session)
                .filter(|pty| pty.target.epoch == tab.epoch)
                .ok_or("Retained shell identity changed.")?;
            let cwd = pty
                .local_directory()?
                .and_then(|path| path.to_str().map(str::to_owned))
                .filter(|path| valid_directory(path));
            rows.push(WorkingDirectory {
                session: pty.target.session.clone(),
                epoch: pty.target.epoch,
                cwd,
            });
        }
        Ok(rows)
    }

    pub(crate) fn pane_directories(
        &mut self,
        owner: &Attachment,
        epochs: Option<&[u32]>,
    ) -> Result<Vec<(u32, std::path::PathBuf)>, String> {
        self.registry
            .reader(&owner.session)?
            .bridge
            .validate_attachment(owner)?;
        if epochs.is_some_and(|epochs| epochs.len() > MAX_LOCAL_SHELLS) {
            return Err("Too many visible shell directories.".into());
        }
        let mut directories = Vec::new();
        for pty in self.registry.sessions.values() {
            if epochs.is_some_and(|epochs| !epochs.contains(&pty.target.epoch)) {
                continue;
            }
            if let Some(path) = pty.local_directory()? {
                directories.push((pty.target.epoch, path));
            }
        }
        Ok(directories)
    }

    pub(crate) fn pin_active_files_directory(
        &mut self,
        owner: &Attachment,
    ) -> Result<std::fs::File, String> {
        let owned = self.registry.reader(&owner.session)?;
        if owned.remote_shell {
            return Err("Files cannot follow the working directory of a remote shell.".into());
        }
        owned.bridge.pin_shell_directory(owner)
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
        self.worker.as_ref().unwrap().wake();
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
        if let Some(worker) = &self.worker {
            worker.wake();
        }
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
        let mut local = shared.lock().map_err(|_| "session unavailable")?;
        loop {
            let owned = local.registry.reader(&owner.session)?;
            let Some(delay) = owned.bridge.first_editor_wait() else {
                // Both paths validate their attachment on admission. A raw
                // line retry may continue an existing partial write, whereas
                // a logical key must first establish that the writer is idle.
                return operation(&mut local, owner);
            };
            owned.bridge.validate_input(&owner)?;
            let waiter = local.first_input_waiter.get_or_insert_default().clone();
            (local, _) = waiter
                .wait_timeout(local, delay)
                .map_err(|_| "session unavailable")?;
        }
    }

    pub(crate) fn input<R>(
        &mut self,
        owner: &Attachment,
        operation: impl FnOnce(&mut LiveBridge, u32) -> Result<R, String>,
    ) -> Result<R, String> {
        let owned = self.registry.reader(&owner.session)?;
        let epoch = owned.bridge.validate_logical_input(owner)?;
        let result = operation(&mut owned.bridge, epoch);
        if let Some(worker) = &self.worker {
            worker.wake();
        }
        result
    }

    pub(crate) fn write_raw(&mut self, owner: Attachment, bytes: Vec<u8>) -> Result<usize, String> {
        let owned = self.registry.reader(&owner.session)?;
        let result = owned.bridge.write_owned_raw(owner, bytes);
        if let Some(worker) = &self.worker {
            worker.wake();
        }
        result
    }

    pub(crate) fn window_close_roster(&self) -> Vec<(String, u32)> {
        self.registry
            .sessions
            .values()
            .map(|owned| (owned.target.session.clone(), owned.target.epoch))
            .collect()
    }

    fn refresh_retained_attachment(&self, owner: &Attachment) -> Result<Attachment, String> {
        let owned = self
            .registry
            .sessions
            .get(&owner.session)
            .ok_or("A selected local terminal is no longer retained.")?;
        owned.bridge.validate_session(owner)?;
        let current = owned.bridge.attachment(owner.epoch)?;
        if owner.generation > current.generation {
            return Err("The requested terminal generation is not current.".into());
        }
        Ok(current)
    }

    /// A document reload may remember a pane that exited or changed while its
    /// renderer was replaced. Recover presentation for exact surviving identities.
    pub(crate) fn retained_reload_owners(
        &self,
        owners: Vec<Attachment>,
    ) -> Result<Vec<Attachment>, String> {
        let mut seen = HashSet::new();
        if owners.len() > MAX_LOCAL_SHELLS
            || owners.iter().any(|owner| {
                owner.epoch == 0
                    || owner.generation == 0
                    || !tauri_terminal_frame_bridge::terminal_transport::valid_identity(
                        &owner.session,
                    )
                    || !seen.insert(owner.session.as_str())
            })
        {
            return Err("Invalid retained local reload roster.".into());
        }
        Ok(owners
            .iter()
            .filter_map(|owner| self.refresh_retained_attachment(owner).ok())
            .collect())
    }
    pub(crate) fn window_close_work(&self) -> Vec<tauri_terminal_frame_bridge::live::CloseWork> {
        self.registry
            .sessions
            .values()
            .map(|owned| {
                let owner = owned
                    .bridge
                    .attachment(owned.target.epoch)
                    .unwrap_or(Attachment {
                        session: owned.target.session.clone(),
                        epoch: owned.target.epoch,
                        generation: 0,
                    });
                owned.bridge.close_work(&owner).unwrap_or(
                    tauri_terminal_frame_bridge::live::CloseWork {
                        owner,
                        requires_confirmation: true,
                        reason: "unknown".into(),
                        description: "Cannot verify retained terminal work.".into(),
                    },
                )
            })
            .collect()
    }
    pub(crate) fn close_pane(
        &mut self,
        owner: &Attachment,
        confirmed: bool,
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
        let work = self
            .registry
            .sessions
            .get(&owner.session)
            .ok_or("No such retained local terminal.")?
            .bridge
            .close_work(owner)?;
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
            owned.bridge.close(epoch)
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
        if let Some(worker) = &self.worker {
            worker.wake();
        }
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::{LocalSessions, Registry, MAX_LOCAL_SHELLS};
    use std::{
        sync::{atomic::Ordering, Arc, Mutex},
        thread,
        time::{Duration, Instant},
    };
    use tauri_terminal_frame_bridge::SnapshotFormat;

    fn fresh_options() -> super::TabActivation {
        super::TabActivation {
            preserve_input: false,
            integrated: false,
            remote_host: None,
            format: SnapshotFormat::Compatibility.into(),
            history: None,
            window_pixels: None,
            directory: None,
            initial_directory_grant: false,
        }
    }

    fn clipboard_probe(
        sessions: &mut LocalSessions,
        owner: &super::Attachment,
    ) -> super::ClipboardEffects {
        let scope = sessions.begin_clipboard_scope();
        let fence = Arc::new(std::sync::atomic::AtomicBool::new(true));
        sessions
            .clipboard_access_step(&scope, 1, Some(owner), true, Some(fence.clone()), true)
            .unwrap();
        // The echoed command cannot contain the literal completion marker.
        let probe = b"printf '\\033]52;c;dGVzdA==\\007\\033]52;c;?\\007\\n%s%s\\n' OSC52_ DONE\n";
        sessions.write_raw(owner.clone(), probe.to_vec()).unwrap();
        let bridge = &mut sessions.registry.reader(&owner.session).unwrap().bridge;
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(frame) = bridge.poll(owner.epoch).unwrap() {
                bridge.acknowledge(owner.epoch, frame.revision).unwrap();
                if frame.rows.iter().any(|row| {
                    row.iter()
                        .map(|cell| cell.text.as_str())
                        .collect::<String>()
                        .contains("OSC52_DONE")
                }) {
                    break;
                }
            }
            assert!(Instant::now() < deadline, "clipboard probe timed out");
            thread::sleep(Duration::from_millis(5));
        }
        sessions
            .clipboard_access_step(&scope, 2, Some(owner), true, Some(fence), false)
            .unwrap()
    }

    #[test]
    fn remote_shell_keeps_its_identity_and_never_grants_local_access() {
        use sha2::{Digest, Sha256};
        use std::{fs, os::unix::fs::PermissionsExt};
        const CHILD: &str = "AETHER_REMOTE_SHELL_TEST_HOME";
        const CONFIG: &str = "[[remote_hosts]]\nhost = 'fixture.invalid'\nconnection = 'jsh'\n";
        // Launch a real PTY with only a local stand-in on PATH. The test
        // process owns the environment so concurrent tests are unaffected.
        let Some(home) = std::env::var_os(CHILD) else {
            let private = tempfile::tempdir_in("/tmp").unwrap();
            let home = private.path();
            fs::create_dir(home.join("aether")).unwrap();
            fs::write(home.join("aether/remote-hosts.toml"), CONFIG).unwrap();
            fs::write(home.join("ssh"), "#!/bin/sh\nexec /bin/sh -i\n").unwrap();
            fs::set_permissions(home.join("ssh"), fs::Permissions::from_mode(0o700)).unwrap();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "local_sessions::tests::remote_shell_keeps_its_identity_and_never_grants_local_access", "--nocapture"])
                .env_clear()
                .env(CHILD, home)
                .env("HOME", home)
                .env("XDG_CONFIG_HOME", home)
                .env("SHELL", "/bin/sh")
                .env("PATH", home)
                .status()
                .unwrap();
            assert!(status.success());
            return;
        };
        assert_eq!(std::env::var_os("PATH").as_ref(), Some(&home));
        let home = std::path::PathBuf::from(home);
        let revision = format!("{:x}", Sha256::digest(CONFIG.as_bytes()));
        let host = |index, revision: &str| crate::remote_hosts::Selection {
            index,
            revision: revision.to_owned(),
        };
        let options = || super::TabActivation {
            remote_host: Some(host(0, &revision)),
            ..fresh_options()
        };
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let shared = Arc::downgrade(&local);
        let mut sessions = local.lock().unwrap();
        let original = sessions
            .activate_fresh_local(options(), shared.clone())
            .unwrap();
        assert!(original.remote_shell && !original.pointer_file_ready);
        // Replaying the same pending activation must not resolve the host again.
        fs::remove_file(home.join("aether/remote-hosts.toml")).unwrap();
        for remote_host in [
            None,
            Some(host(1, &revision)),
            Some(host(0, &"b".repeat(64))),
        ] {
            let options = super::TabActivation {
                remote_host,
                ..fresh_options()
            };
            assert!(sessions
                .activate_fresh_local(options, shared.clone())
                .is_err());
        }
        let replay = sessions
            .activate_fresh_local(options(), shared.clone())
            .unwrap();
        assert_eq!(replay.view.owner, original.view.owner);
        assert!(replay.remote_shell && !replay.pointer_file_ready);
        assert_eq!(sessions.registry.sessions.len(), 1);
        let acknowledge = |sessions: &mut LocalSessions, attached: super::AttachedView| {
            let super::LocalSnapshot::Compatibility(frame) = attached.view.frame else {
                panic!("compatibility frame")
            };
            sessions
                .acknowledge_frame(&attached.view.owner, u64::from(frame.revision))
                .unwrap();
            attached.view.owner
        };
        let remote = acknowledge(&mut sessions, original);
        assert!(sessions
            .agent_prompt(&remote)
            .unwrap_err()
            .contains("Remote"));
        assert!(sessions
            .deliver_agent_command(
                &remote,
                super::Counter::new(1).unwrap(),
                0,
                &crate::shell_agent::Delivery::Edit("echo test")
            )
            .unwrap_err()
            .contains("Remote"));
        let effects = clipboard_probe(&mut sessions, &remote);
        assert!(effects.write.is_none() && effects.query.is_none());
        assert!(sessions.check_folder_source(Some(&remote)).is_err());
        assert!(sessions.check_folder_source(None).is_err());
        assert!(sessions.pin_active_files_directory(&remote).is_err());
        assert!(sessions.pane_directories(&remote, None).unwrap().is_empty());
        assert!(sessions.companion_shell().is_none());
        assert!(!sessions.retains_companion_shell(&remote.session));
        for initial_directory_grant in [false, true] {
            let launch = super::TabActivation {
                initial_directory_grant,
                directory: Some(home.clone()),
                ..fresh_options()
            };
            assert!(sessions
                .activate_tab(Some(&remote), None, launch, shared.clone())
                .is_err());
        }
        let new_local = sessions
            .activate_tab(Some(&remote), None, fresh_options(), shared.clone())
            .unwrap();
        assert!(!new_local.remote_shell);
        let local_owner = acknowledge(&mut sessions, new_local);
        assert!(sessions
            .agent_prompt(&local_owner)
            .unwrap_err()
            .contains("jsh"));
        assert!(sessions.agent_prompt(&remote).is_err());
        let targets = [remote.epoch, local_owner.epoch]
            .map(|epoch| sessions.target_for_epoch(epoch).unwrap());
        let dirs = sessions
            .working_directories(Some(&local_owner), targets.into())
            .unwrap();
        assert!(dirs[0].cwd.is_none());
        assert_eq!(dirs[1].cwd.as_deref(), home.to_str());
        assert!(sessions.check_folder_source(Some(&local_owner)).is_ok());
        assert!(sessions.check_folder_source(None).is_err());
        assert!(sessions.pin_active_files_directory(&local_owner).is_ok());
        let effects = clipboard_probe(&mut sessions, &local_owner);
        assert_eq!(effects.write.as_deref(), Some("test"));
        assert!(effects.query.is_some());
        let returned = sessions
            .activate_tab(
                Some(&local_owner),
                Some(remote.epoch),
                fresh_options(),
                shared.clone(),
            )
            .unwrap();
        assert!(returned.remote_shell && !returned.pointer_file_ready);
        let current = acknowledge(&mut sessions, returned);
        let recovered = sessions.recover(&current, fresh_options().format).unwrap();
        assert!(recovered.remote_shell && !recovered.pointer_file_ready);
        let current = acknowledge(&mut sessions, recovered);
        sessions.detach(&current, shared).unwrap();
        let attached = sessions
            .attach_selected(remote.epoch, fresh_options().format)
            .unwrap()
            .unwrap();
        assert!(attached.remote_shell && !attached.input_allowed && !attached.pointer_file_ready);
        let wire = serde_json::to_value(attached).unwrap();
        assert_eq!(wire["remote_shell"], true);
        assert_eq!(wire["owner"]["session"], remote.session);
        assert!(wire["frame"].is_object());
    }

    #[test]
    fn pane_directory_queries_can_skip_parked_shells() {
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let shared = Arc::downgrade(&local);
        let parked_directory = tempfile::tempdir().unwrap();
        let visible_directory = tempfile::tempdir().unwrap();
        let format = SnapshotFormat::Compatibility.into();
        let mut sessions = local.lock().unwrap();
        let parked = sessions
            .open_in_directory(
                false,
                format,
                None,
                None,
                Some(parked_directory.path().to_owned()),
                shared.clone(),
            )
            .unwrap()
            .owner;
        sessions.detach(&parked, shared.clone()).unwrap();
        let visible = sessions
            .open_fresh(
                false,
                format,
                None,
                None,
                Some(visible_directory.path().to_owned()),
                shared,
            )
            .unwrap();

        let all = sessions.pane_directories(&visible, None).unwrap();
        assert_eq!(all.len(), 2);
        assert!(all.contains(&(parked.epoch, parked_directory.path().to_owned())));
        assert_eq!(
            sessions
                .pane_directories(&visible, Some(&[visible.epoch]))
                .unwrap(),
            vec![(visible.epoch, visible_directory.path().to_owned())]
        );
        assert!(sessions
            .pane_directories(&parked, Some(&[parked.epoch]))
            .is_err());
        assert!(sessions
            .pane_directories(&visible, Some(&[visible.epoch; MAX_LOCAL_SHELLS + 1]))
            .is_err());
    }

    #[test]
    fn explicit_fresh_local_preserves_default_files_guards_and_has_one_pending_receipt() {
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let shared = Arc::downgrade(&local);
        let directory = tempfile::tempdir().unwrap();
        let mut sessions = local.lock().unwrap();
        let first = sessions
            .open_in_directory(
                false,
                SnapshotFormat::Compatibility.into(),
                None,
                None,
                Some(directory.path().to_owned()),
                shared.clone(),
            )
            .unwrap()
            .owner;
        let frame = sessions
            .registry
            .sessions
            .get_mut(&first.session)
            .unwrap()
            .bridge
            .recover_frame(first.epoch)
            .unwrap();
        sessions
            .acknowledge_frame(&first, u64::from(frame.revision))
            .unwrap();
        assert!(sessions
            .activate_fresh_local(fresh_options(), shared.clone())
            .err()
            .unwrap()
            .contains("already active"));
        sessions
            .park_for_ssh(&first, false, shared.clone())
            .unwrap();
        assert!(
            sessions
                .activate_tab(None, None, fresh_options(), shared.clone())
                .is_err(),
            "legacy no-source open must remain denied"
        );
        let mut forbidden = fresh_options();
        forbidden.directory = Some(directory.path().to_owned());
        assert!(sessions
            .activate_fresh_local(forbidden, shared.clone())
            .is_err());
        let mut files = fresh_options();
        files.directory = Some(directory.path().to_owned());
        files.initial_directory_grant = true;
        assert!(
            sessions
                .activate_fresh_local(files, shared.clone())
                .is_err(),
            "Files grant is not a fresh-local option"
        );
        let mut files = fresh_options();
        files.directory = Some(directory.path().to_owned());
        files.initial_directory_grant = true;
        let file_view = sessions
            .activate_tab(None, None, files, shared.clone())
            .unwrap()
            .view;
        let super::LocalSnapshot::Compatibility(frame) = file_view.frame else {
            panic!("compatibility frame")
        };
        sessions
            .acknowledge_frame(&file_view.owner, u64::from(frame.revision))
            .unwrap();
        sessions
            .park_for_ssh(&file_view.owner, false, shared.clone())
            .unwrap();
        let opened = sessions
            .activate_fresh_local(fresh_options(), shared.clone())
            .unwrap()
            .view;
        assert!(opened.owner.epoch > file_view.owner.epoch);
        assert_ne!(opened.owner.session, first.session);
        let replay = sessions
            .activate_fresh_local(fresh_options(), shared.clone())
            .unwrap()
            .view;
        assert_eq!(replay.owner, opened.owner);
        assert_eq!(sessions.registry.sessions.len(), 3);
        let cwd = sessions.registry.sessions[&opened.owner.session]
            .bridge
            .observed_shell_directory(opened.owner.epoch)
            .unwrap()
            .unwrap();
        assert_ne!(
            cwd,
            directory.path(),
            "source-less local launch must not inherit a parked source cwd"
        );
        let super::LocalSnapshot::Compatibility(frame) = opened.frame else {
            panic!("compatibility frame")
        };
        sessions
            .acknowledge_frame(&opened.owner, u64::from(frame.revision))
            .unwrap();
        assert!(sessions.registry.sessions[&opened.owner.session]
            .bridge
            .validate_input(&opened.owner)
            .is_ok());
        assert!(sessions
            .activate_fresh_local(fresh_options(), shared)
            .err()
            .unwrap()
            .contains("already active"));
        assert_eq!(sessions.registry.sessions.len(), 3);
        sessions
            .write_raw(opened.owner.clone(), b"exit\n".to_vec())
            .unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        while !sessions.registry.sessions[&opened.owner.session]
            .bridge
            .status(opened.owner.epoch)
            .unwrap()
            .exited
        {
            let _ = sessions
                .registry
                .sessions
                .get_mut(&opened.owner.session)
                .unwrap()
                .bridge
                .poll(opened.owner.epoch);
            assert!(Instant::now() < until);
            thread::sleep(Duration::from_millis(5));
        }
        assert!(sessions
            .activate_fresh_local(fresh_options(), Arc::downgrade(&local))
            .is_err());
        assert_eq!(
            sessions.registry.sessions.len(),
            3,
            "an acknowledged, finished reader is never an allocation retry"
        );
    }

    #[test]
    fn fresh_activation_replays_only_for_the_current_reader() {
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let shared = Arc::downgrade(&local);
        let mut sessions = local.lock().unwrap();
        let open = |sessions: &mut LocalSessions| {
            sessions
                .activate_fresh_local(fresh_options(), shared.clone())
                .unwrap()
                .view
                .owner
        };
        assert!(sessions.check_folder_source(None).is_ok());
        let first = open(&mut sessions);
        sessions.detach(&first, shared.clone()).unwrap();
        assert!(sessions.check_folder_source(Some(&first)).is_err());
        assert!(sessions.check_folder_source(None).is_ok());
        let second = open(&mut sessions);
        assert_ne!(first.session, second.session);
        sessions.close(&first).unwrap();
        assert_eq!(open(&mut sessions), second);
        sessions.close(&second).unwrap();
        let third = open(&mut sessions);
        assert_ne!(second.session, third.session);
        assert_eq!(sessions.registry.sessions.len(), 1);
        sessions.close(&third).unwrap();
    }

    #[test]
    fn fresh_local_capacity_and_invalid_directory_request_never_allocate_a_target() {
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let shared = Arc::downgrade(&local);
        let mut sessions = local.lock().unwrap();
        for epoch in 1..=MAX_LOCAL_SHELLS as u32 {
            sessions.registry.sessions.insert(
                format!("{epoch:032x}"),
                super::OwnedLocalPty {
                    bridge: tauri_terminal_frame_bridge::live::LiveBridge::local_desktop(),
                    vim_shell: false,
                    remote_shell: false,
                    history: None,
                    target: tauri_terminal_frame_bridge::semantic::SessionSelector {
                        session: format!("{epoch:032x}"),
                        epoch,
                    },
                    output_ready: Arc::new(std::sync::atomic::AtomicBool::new(false)),
                    parked_input: false,
                    passive_owner: None,
                    passive_resize_allowed: false,
                    passive_resize: None,
                    history_recorded: 0,
                    journal_recorded: 0,
                },
            );
        }
        assert!(sessions
            .activate_fresh_local(fresh_options(), shared.clone())
            .err()
            .unwrap()
            .contains("capacity"));
        assert_eq!(sessions.registry.sessions.len(), MAX_LOCAL_SHELLS);
        assert!(sessions.registry.reader.is_none());
        assert!(sessions.pending_tab.is_none());
        sessions.registry.sessions.clear();
        let directory = tempfile::tempdir().unwrap();
        let file = directory.path().join("not-a-directory");
        std::fs::write(&file, b"fixture").unwrap();
        let mut options = fresh_options();
        options.directory = Some(file);
        assert!(sessions
            .activate_fresh_local(options, shared.clone())
            .err()
            .unwrap()
            .contains("directory"));
        assert!(sessions.registry.sessions.is_empty());
        assert!(sessions.registry.reader.is_none());
        assert!(sessions.pending_tab.is_none());
        assert!(sessions
            .activate_fresh_local(fresh_options(), shared)
            .is_ok());
        assert_eq!(sessions.registry.sessions.len(), 1);
    }

    #[test]
    fn grouped_reload_is_one_use_and_only_restores_native_parked_permissions() {
        for confirmed in [false, true] {
            let shared = Arc::new(Mutex::new(LocalSessions::default()));
            let mut sessions = shared.lock().unwrap();
            let owner = sessions
                .open(
                    false,
                    SnapshotFormat::Channel.into(),
                    None,
                    None,
                    Arc::downgrade(&shared),
                )
                .unwrap()
                .owner;
            sessions
                .park_for_ssh(&owner, true, Arc::downgrade(&shared))
                .unwrap();
            assert!(sessions.registry.sessions[&owner.session].parked_input);
            sessions.seal_group_reload_writers("handoff", std::slice::from_ref(&owner));
            sessions.retire_renderer().unwrap();
            assert!(!sessions.registry.sessions[&owner.session].parked_input);
            sessions.finish_group_reload_writers("other", true);
            assert!(!sessions.registry.sessions[&owner.session].parked_input);
            sessions.finish_group_reload_writers("handoff", confirmed);
            assert_eq!(
                sessions.registry.sessions[&owner.session].parked_input,
                confirmed
            );
            assert!(sessions.registry.reader.is_none());
            sessions.retire_renderer().unwrap();
            sessions.finish_group_reload_writers("handoff", true);
            assert!(!sessions.registry.sessions[&owner.session].parked_input);
            let retained = sessions.refresh_retained_attachment(&owner).unwrap();
            sessions.close_pane(&retained, true).unwrap();
        }
    }

    #[test]
    fn reload_inventory_keeps_exact_retained_local_identity_only() {
        let shared = Arc::new(Mutex::new(LocalSessions::default()));
        let mut sessions = shared.lock().unwrap();
        let owner = sessions
            .open(
                false,
                SnapshotFormat::Channel.into(),
                None,
                None,
                Arc::downgrade(&shared),
            )
            .unwrap()
            .owner;
        let foreign = super::Attachment {
            session: "f".repeat(32),
            ..owner.clone()
        };
        assert_eq!(
            sessions
                .retained_reload_owners(vec![foreign, owner.clone()])
                .unwrap()
                .as_slice(),
            std::slice::from_ref(&owner)
        );
        let future = super::Attachment {
            generation: owner.generation + 1,
            ..owner.clone()
        };
        assert!(sessions
            .retained_reload_owners(vec![future])
            .unwrap()
            .is_empty());
        assert!(sessions
            .retained_reload_owners(vec![owner.clone(), owner.clone()])
            .is_err());
        assert!(sessions.attached(&owner, |_, _| Ok(())).is_ok());
        sessions.close_pane(&owner, true).unwrap();
        assert!(sessions
            .retained_reload_owners(vec![owner])
            .unwrap()
            .is_empty());
    }

    #[test]
    fn first_editor_input_waits_for_raw_mode_and_rechecks_its_attachment() {
        use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};
        const CHILD: &str = "AETHER_TEST_EDITOR_START";
        let Some(path) = std::env::var_os(CHILD) else {
            let private = tempfile::tempdir_in("/tmp").unwrap();
            let shell = private.path().join("jsh");
            fs::write(
                &shell,
                br#"#!/bin/sh
set -e
printf '\033]133;A\007prompt \033]133;B\007'
: > "$HOME/waiting"
while [ ! -e "$HOME/release" ]; do sleep .01; done
stty raw -echo
printf '\033[?2004h'
head -c 3 > "$HOME/read"
"#,
            )
            .unwrap();
            fs::set_permissions(&shell, fs::Permissions::from_mode(0o700)).unwrap();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "local_sessions::tests::first_editor_input_waits_for_raw_mode_and_rechecks_its_attachment",
                    "--nocapture",
                ])
                .env(CHILD, private.path())
                .env("HOME", private.path())
                .env("XDG_CONFIG_HOME", private.path())
                .env("PATH", format!("{}:/usr/bin:/bin", private.path().display()))
                .status()
                .unwrap();
            assert!(status.success());
            return;
        };
        let home = PathBuf::from(path);
        for (detach, raw) in [(true, false), (false, true), (false, false)] {
            let local = Arc::new(Mutex::new(LocalSessions::default()));
            let shared = Arc::downgrade(&local);
            let owner = local
                .lock()
                .unwrap()
                .open(
                    true,
                    SnapshotFormat::Channel.into(),
                    None,
                    None,
                    shared.clone(),
                )
                .unwrap()
                .owner;
            let keyboard = local.clone();
            let target = owner.clone();
            let queued = thread::spawn(move || {
                LocalSessions::editor_input(&keyboard, target, |sessions, owner| {
                    if raw {
                        assert_eq!(sessions.write_raw(owner, b"ab\r".to_vec())?, 3);
                        return Ok(());
                    }
                    sessions.input(&owner, |bridge, epoch| {
                        bridge.text(epoch, "ab")?;
                        bridge.key(epoch, "Enter", false, false, false)
                    })
                })
            });
            let until = Instant::now() + Duration::from_secs(5);
            while !home.join("waiting").exists()
                || local.lock().unwrap().first_input_waiter.is_none()
            {
                assert!(Instant::now() < until && !queued.is_finished());
                thread::sleep(Duration::from_millis(2));
            }
            if detach {
                local.lock().unwrap().detach(&owner, shared).unwrap();
                assert_eq!(
                    queued.join().unwrap().unwrap_err(),
                    "stale terminal attachment"
                );
            } else {
                fs::write(home.join("release"), b"").unwrap();
                queued.join().unwrap().unwrap();
                // A premature Return would have become a line feed.
                while fs::read(home.join("read")).unwrap_or_default() != b"ab\r" {
                    assert!(Instant::now() < until, "missing or translated input");
                    thread::sleep(Duration::from_millis(2));
                }
                fs::remove_file(home.join("read")).unwrap();
                fs::remove_file(home.join("release")).unwrap();
            }
            fs::remove_file(home.join("waiting")).unwrap();
        }
    }

    #[test]
    fn saved_preferences_apply_to_each_fresh_local_pty() {
        use std::os::unix::fs::PermissionsExt;
        const CHILD: &str = "AETHER_TEST_SAVED_PREFS_CHILD";
        if std::env::var_os(CHILD).is_none() {
            let private = tempfile::tempdir_in("/tmp").unwrap();
            std::fs::set_permissions(private.path(), std::fs::Permissions::from_mode(0o700))
                .unwrap();
            let config = private.path().join("aether");
            jterm_core::snapshot_file::ensure_private_directory(&config).unwrap();
            let shell = private.path().join("selected-shell");
            std::fs::write(&shell,b"#!/bin/sh\nprintf 'SELECTED_SHELL=%s\\n' \"$SHELL\" > \"$AETHER_TEST_SAVED_PREFS_CHILD\"\nprintf '1\\n2\\n3\\n4\\n5\\n6\\n7\\n8\\n9\\n10\\n11\\n12\\n13\\n14\\n15\\n16\\n17\\n18\\n19\\n20\\n21\\n22\\n23\\n24\\n25\\n26\\n27\\n28\\n29\\nPREF_DONE\\n'\nexec /bin/sh -i\n").unwrap();
            std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o700)).unwrap();
            let saved = serde_json::json!({"theme":"aether-default","preferences":{"font_family":"monospace","font_size":22,"local_shell":shell,"scrollback_rows":0}});
            jterm_core::snapshot_file::write_atomic_private(
                &config.join("appearance.json"),
                &serde_json::to_vec(&saved).unwrap(),
            )
            .unwrap();
            let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "local_sessions::tests::saved_preferences_apply_to_each_fresh_local_pty",
                    "--nocapture",
                ])
                .env("XDG_CONFIG_HOME", private.path())
                .env(CHILD, private.path().join("proof"))
                .status()
                .unwrap();
            assert!(status.success());
            return;
        }
        assert_eq!(crate::appearance::saved_preferences().font_size, 22);
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let mut sessions = local.lock().unwrap();
        for _ in 0..2 {
            let owner = sessions
                .open(
                    false,
                    SnapshotFormat::Channel.into(),
                    None,
                    None,
                    Arc::downgrade(&local),
                )
                .unwrap()
                .owner;
            let until = Instant::now() + Duration::from_secs(5);
            loop {
                let bridge = &mut sessions
                    .registry
                    .sessions
                    .get_mut(&owner.session)
                    .unwrap()
                    .bridge;
                if let Some(frame) = bridge.poll(owner.epoch).unwrap() {
                    bridge.acknowledge(owner.epoch, frame.revision).unwrap();
                }
                let frame = bridge.recover_frame(owner.epoch).unwrap();
                bridge.acknowledge(owner.epoch, frame.revision).unwrap();
                let text = frame
                    .rows
                    .iter()
                    .flatten()
                    .map(|cell| cell.text.as_str())
                    .collect::<String>();
                if text.contains("PREF_DONE") {
                    assert_eq!(bridge.history(owner.epoch, 0).unwrap().total_rows, 0);
                    break;
                }
                assert!(Instant::now() < until, "{text}");
                thread::sleep(Duration::from_millis(5));
            }
            assert!(std::fs::read_to_string(std::env::var_os(CHILD).unwrap())
                .unwrap()
                .contains("selected-shell"));
            sessions.close(&owner).unwrap();
        }
    }

    #[test]
    fn close_work_roster_and_guard_cover_real_exec_replaced_local_shell() {
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let shared = Arc::downgrade(&local);
        let mut sessions = local.lock().unwrap();
        let owner = sessions
            .open(false, SnapshotFormat::Channel.into(), None, None, shared)
            .unwrap()
            .owner;
        assert_eq!(
            sessions.window_close_roster(),
            vec![(owner.session.clone(), owner.epoch)]
        );
        let until = Instant::now() + Duration::from_secs(5);
        while sessions.window_close_work()[0].requires_confirmation {
            assert!(Instant::now() < until);
            thread::sleep(Duration::from_millis(5));
        }
        let bridge = &mut sessions
            .registry
            .sessions
            .get_mut(&owner.session)
            .unwrap()
            .bridge;
        let snapshot = bridge.recover_frame(owner.epoch).unwrap();
        bridge.acknowledge(owner.epoch, snapshot.revision).unwrap();
        sessions
            .write_raw(owner.clone(), b"exec /usr/bin/sleep 30\n".to_vec())
            .unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        while sessions.window_close_work()[0].reason != "replaced_shell" {
            let _ = sessions
                .registry
                .sessions
                .get_mut(&owner.session)
                .unwrap()
                .bridge
                .pump_detached_retry();
            assert!(Instant::now() < until);
            thread::sleep(Duration::from_millis(5));
        }
        let outcome = sessions.close_pane(&owner, false).unwrap();
        assert!(!outcome.closed);
        assert_eq!(outcome.work.reason, "replaced_shell");
        assert_eq!(sessions.window_close_roster().len(), 1);
        let stale = tauri_terminal_frame_bridge::semantic::Attachment {
            generation: owner.generation + 1,
            ..owner.clone()
        };
        assert!(sessions.close_pane(&stale, true).is_err());
        assert!(sessions.close_pane(&owner, true).unwrap().closed);
        assert!(sessions.close_pane(&owner, false).unwrap().closed);
        assert!(sessions.window_close_roster().is_empty());
    }

    #[test]
    fn passive_mixed_pane_observation_uses_only_exact_retired_writer_receipt() {
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let shared = Arc::downgrade(&local);
        let mut sessions = local.lock().unwrap();
        let owner = sessions
            .open(
                false,
                SnapshotFormat::Channel.into(),
                None,
                None,
                shared.clone(),
            )
            .unwrap()
            .owner;
        let observed = sessions.observe_pane(&owner, 7, None).unwrap();
        assert_eq!(observed.owner, owner);
        assert_eq!(observed.layout, 7);
        assert!(observed.frame.is_some());
        let bridge = &mut sessions
            .registry
            .sessions
            .get_mut(&owner.session)
            .unwrap()
            .bridge;
        let snapshot = bridge.recover_frame(owner.epoch).unwrap();
        bridge.acknowledge(owner.epoch, snapshot.revision).unwrap();
        sessions.park_for_ssh(&owner, false, shared).unwrap();
        assert!(sessions.registry.reader.is_none());
        let accepted = sessions.registry.sessions[&owner.session]
            .bridge
            .has_acknowledged_frame();
        assert!(sessions
            .observe_pane(&owner, 8, None)
            .unwrap()
            .frame
            .is_some());
        assert_eq!(
            sessions.registry.sessions[&owner.session]
                .bridge
                .has_acknowledged_frame(),
            accepted
        );
        sessions.resize_pane(&owner, 8, 1, 20, 60, None).unwrap();
        assert!(sessions.resize_pane(&owner, 8, 1, 22, 62, None).is_err());
        sessions.resize_pane(&owner, 8, 2, 22, 62, None).unwrap();
        assert!(sessions.registry.reader.is_none());
        assert_eq!(
            sessions.registry.sessions[&owner.session]
                .bridge
                .has_acknowledged_frame(),
            accepted
        );
        let stale = tauri_terminal_frame_bridge::semantic::Attachment {
            generation: owner.generation + 8,
            ..owner.clone()
        };
        assert!(sessions.observe_pane(&stale, 8, None).is_err());
        assert!(sessions.observe_pane(&owner, 0, None).is_err());
        sessions
            .registry
            .sessions
            .get_mut(&owner.session)
            .unwrap()
            .passive_resize_allowed = false;
        assert!(sessions.resize_pane(&owner, 8, 3, 24, 80, None).is_err());
        sessions.retire_renderer().unwrap();
        assert!(sessions.observe_pane(&owner, 8, None).is_err());
        let current = sessions.registry.sessions[&owner.session]
            .bridge
            .attachment(owner.epoch)
            .unwrap();
        sessions.close(&current).unwrap();
    }

    #[test]
    fn theme_defaults_apply_to_retained_and_future_local_ptys() {
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let shared = Arc::downgrade(&local);
        let format = SnapshotFormat::Channel.into();
        let colors = crate::appearance::colors(&jterm_core::theme::Theme::builtin_dracula());
        let mut sessions = local.lock().unwrap();
        sessions.set_terminal_colors(Some(colors));
        let first = sessions
            .open(false, format, None, None, shared.clone())
            .unwrap()
            .owner;
        let frame = sessions
            .registry
            .sessions
            .get_mut(&first.session)
            .unwrap()
            .bridge
            .recover_frame(first.epoch)
            .unwrap();
        assert_eq!(frame.rows[0][0].background, "#282a36");
        sessions.detach(&first, shared.clone()).unwrap();
        let second = sessions
            .open_second(first.epoch, format, None, shared.clone())
            .unwrap();
        let frame = sessions
            .registry
            .sessions
            .get_mut(&second.session)
            .unwrap()
            .bridge
            .recover_frame(second.epoch)
            .unwrap();
        assert_eq!(frame.rows[0][0].background, "#282a36");
        let third = sessions
            .activate_tab(
                Some(&second),
                None,
                super::TabActivation {
                    initial_directory_grant: false,
                    remote_host: None,
                    directory: None,
                    preserve_input: false,
                    integrated: false,
                    format,
                    history: None,
                    window_pixels: None,
                },
                shared,
            )
            .unwrap()
            .view
            .owner;
        let frame = sessions
            .registry
            .sessions
            .get_mut(&third.session)
            .unwrap()
            .bridge
            .recover_frame(third.epoch)
            .unwrap();
        assert_eq!(frame.rows[0][0].background, "#282a36");
        sessions.set_terminal_colors(None);
        for pty in sessions.registry.sessions.values_mut() {
            let frame = pty.bridge.recover_frame(pty.target.epoch).unwrap();
            assert_eq!(frame.rows[0][0].background, "#111820");
        }
    }

    #[test]
    fn idle_detached_pty_wakes_to_deliver_output_and_exit() {
        let fixture = tempfile::tempdir().unwrap();
        let release = fixture.path().join("release");
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let shared = Arc::downgrade(&local);
        let format = SnapshotFormat::Channel.into();
        let owner = {
            let mut sessions = local.lock().unwrap();
            let owner = sessions
                .open(false, format, None, None, shared.clone())
                .unwrap()
                .owner;
            let path = jterm_core::process::shell_quote_path(release.to_str().unwrap());
            let command = format!("stty -echo; while [ ! -f {path} ]; do sleep 0.01; done; printf '\\n%s%s\\n' DETACHED_ WAKE; exit\n");
            assert_eq!(
                sessions
                    .write_raw(owner.clone(), command.as_bytes().to_vec())
                    .unwrap(),
                command.len()
            );
            sessions.detach(&owner, shared).unwrap();
            owner
        };
        let wait_for = |predicate: &dyn Fn(&LocalSessions) -> bool| {
            let deadline = Instant::now() + Duration::from_secs(5);
            while !predicate(&local.lock().unwrap()) {
                assert!(Instant::now() < deadline);
                thread::sleep(Duration::from_millis(5));
            }
        };
        wait_for(&|sessions| {
            let pane = &sessions.registry.sessions[&owner.session];
            !pane.output_ready.load(Ordering::Relaxed)
                && !pane.bridge.status(owner.epoch).unwrap().drained
        });
        std::fs::write(release, b"").unwrap();
        wait_for(&|sessions| {
            let pane = &sessions.registry.sessions[&owner.session];
            pane.bridge.status(owner.epoch).unwrap().drained
        });
        let mut sessions = local.lock().unwrap();
        let frame = sessions
            .observe_snapshot(owner.epoch, None)
            .unwrap()
            .unwrap();
        assert!(frame.rows.iter().any(|row| {
            row.iter()
                .map(|cell| cell.text.as_str())
                .collect::<String>()
                .contains("DETACHED_WAKE")
        }));
        sessions.close(&owner).unwrap();
    }

    #[test]
    fn bounded_tab_registry_admits_three_without_changing_single_reader_rules() {
        let mut table = Registry::<u8, MAX_LOCAL_SHELLS>::default();
        for index in 0..MAX_LOCAL_SHELLS {
            let name = format!("tab-{index}");
            table.open(|| Ok((name.clone(), index as u8, ()))).unwrap();
            table.detach(&name, |_| Ok(())).unwrap();
        }
        let mut attempted = false;
        assert!(table
            .open(|| {
                attempted = true;
                Ok(("overflow".into(), 0, ()))
            })
            .is_err());
        assert!(
            !attempted,
            "capacity rejection must happen before process creation"
        );
        assert!(table
            .attach(None, |_| Ok(()))
            .unwrap_err()
            .contains("select"));
        table.attach(Some("tab-2"), |_| Ok(())).unwrap();
        assert!(table.reader("tab-1").is_err());
        assert_eq!(*table.reader("tab-2").unwrap(), 2);
    }

    #[test]
    fn two_retained_owners_have_only_one_reader_and_implicit_attach_is_ambiguous() {
        let mut table = Registry::<u8, 2>::default();
        table.open(|| Ok(("a".into(), 11, ()))).unwrap();
        table.detach("a", |_| Ok(())).unwrap();
        table.open(|| Ok(("b".into(), 22, ()))).unwrap();
        assert!(table.reader("a").is_err());
        assert_eq!(table.reader("b"), Ok(&mut 22));
        assert!(table
            .attach::<()>(Some("a"), |_| panic!("must not run"))
            .is_err());
        assert!(table
            .attach::<()>(None, |_| panic!("must not infer"))
            .is_err());
        table.detach("b", |_| Ok(())).unwrap();
        assert_eq!(table.attach(Some("a"), |v| Ok(*v)), Ok(Some(11)));
        assert!(table.reader("b").is_err());
        assert_eq!(table.close("b", |v| Ok(*v)), Ok((22, 22)));
        assert_eq!(table.reader("a"), Ok(&mut 11));
    }

    #[test]
    fn unsuccessful_transitions_leave_reader_and_owned_entry_unchanged() {
        let mut table = Registry::<u8, 1>::default();
        table.open(|| Ok(("a".into(), 11, ()))).unwrap();
        assert!(table
            .open::<()>(|| panic!("must not spawn at capacity"))
            .is_err());
        assert!(table
            .detach("a", |_| Err("stale generation".into()))
            .is_err());
        assert!(table.close::<()>("a", |_| Err("old epoch".into())).is_err());
        assert_eq!(table.reader("a"), Ok(&mut 11));
        table.detach("a", |_| Ok(())).unwrap();
        assert!(table
            .attach::<()>(Some("a"), |_| Err("wrong epoch".into()))
            .is_err());
        assert!(table.reader("a").is_err());
        assert_eq!(table.attach(None, |v| Ok(*v)), Ok(Some(11)));
        assert_eq!(table.close("a", |v| Ok(*v)), Ok((11, 11)));
        table.open(|| Ok(("b".into(), 22, ()))).unwrap();
        assert!(table.close::<()>("a", |_| panic!("wrong PTY")).is_err());
        assert_eq!(table.reader("b"), Ok(&mut 22));
    }
}
