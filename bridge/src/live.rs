//! Attachment and frame publication over the shared Linux runtime.
use crate::{
    from_engine,
    history_search::HistorySearch,
    protocol_v4::MAX_PROJECTED_HISTORY_ROWS,
    semantic::{self, Attachment, Resume, SessionSelector, Update},
    BinaryChannelParts, EncodedChannelFrame, LiveFrameFormat, WireFrame,
};
use jterm_engine::{
    command_blocks::CommandBlock,
    frame::{CellFrame, Screen},
    frame_retention::{process_frame_budget, RetainedCellFrame},
    input::{KeypadKey, Modifiers},
    native_window_ops::NativeWindowPixels,
};
pub use jterm_headless_session_spike::is_command_failure;
use jterm_headless_session_spike::{Session, WakeSink};
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};
mod clipboard;
mod command_blocks;
mod history;
mod keyboard;
mod launch;
mod mouse;
mod raw_suffix;
mod streams;
pub use crate::protocol::{CloseStatus, HistorySnapshot, SessionStatus};
pub(crate) use history::projected_history_page;
pub use streams::StreamPacket;
pub mod close_work;
pub use close_work::{CloseOutcome, CloseWork};
pub use command_blocks::{
    BlockSelection, CommandActivity, CommandBatch, CommandBlockRefresh, CommandBlockSnapshot,
    CommandHistoryMetadata, CompletedEdit, CompletedPaneHistory, FailedCommandCapture,
    RetainedBlock, MAX_FAILED_COMMAND_REVIEW_BYTES,
};
pub use keyboard::{KeyEvent, KeyPhase, NativeKeyState};
pub use mouse::{
    AlternateScrollView, EditorMouse, LinkGesture, MouseReport, MouseView, PrimaryPress,
};
use raw_suffix::RawSuffix;

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct ViewportPixels {
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct KeypadReport {
    pub code: String,
    pub num_locked: bool,
}

impl KeypadReport {
    fn position(&self) -> Option<KeypadKey> {
        Self::position_from_code(&self.code)
    }

    fn position_from_code(code: &str) -> Option<KeypadKey> {
        Some(match code.strip_prefix("Numpad")? {
            "Decimal" => KeypadKey::Decimal,
            "Divide" => KeypadKey::Divide,
            "Multiply" => KeypadKey::Multiply,
            "Subtract" => KeypadKey::Subtract,
            "Add" => KeypadKey::Add,
            "Enter" => KeypadKey::Enter,
            "Equal" => KeypadKey::Equal,
            "Comma" => KeypadKey::Separator,
            digit => match digit.as_bytes() {
                [n @ b'0'..=b'9'] => KeypadKey::Digit(n - b'0'),
                _ => return None,
            },
        })
    }
}

impl ViewportPixels {
    fn native(self) -> NativeWindowPixels {
        NativeWindowPixels::Viewport {
            width: self.width,
            height: self.height,
        }
    }
}

const HISTORY_PAGE_ROWS: usize = 128;
const MIN_HISTORY_PAGE_ROWS: usize = 32;
const MAX_HISTORY_OFFSET: usize = 1024;
// Match the web canvas's intrinsic cell geometry. Device scaling is applied
// only by its compositor and does not change the terminal's cell dimensions.
const CELL_PIXELS: (u16, u16) = (12, 24);

fn enable_graphics(session: &mut Session) {
    session.enable_inline_graphics(CELL_PIXELS, crate::inline_png::decode);
    session.enable_sixel(CELL_PIXELS);
    session.enable_inline_media(CELL_PIXELS, |bytes, budget| {
        jterm_media::decode_extended(bytes, budget)
            .filter(|raster| raster.rgba().len() <= crate::protocol_v4::MAX_IMAGE_BYTES)
    });
}

const RESIZE_QUIET: Duration = Duration::from_millis(120);
const RESIZE_LIMIT: Duration = Duration::from_secs(1);
// Bound the wait for startup scripts which themselves read the tty. Shell
// initialization with an active environment can take well over a second.
const EDITOR_START_LIMIT: Duration = Duration::from_secs(5);

struct ResizeRepaint {
    quiet_at: Instant,
    limit: Instant,
    completed: Option<CellFrame>,
}

impl ResizeRepaint {
    fn new(now: Instant) -> Self {
        Self {
            quiet_at: now + RESIZE_QUIET,
            limit: now + RESIZE_LIMIT,
            completed: None,
        }
    }

    fn extend(&mut self, now: Instant) {
        self.quiet_at = (now + RESIZE_QUIET).min(self.limit);
    }

    fn held(&self, now: Instant) -> bool {
        now < self.quiet_at
    }
}

#[derive(Default)]
pub(crate) struct BackgroundActivity {
    pub active: bool,
    pub output_bytes: usize,
    pub retry: bool,
}

pub struct ChannelPoll {
    pub frame: Option<(crate::protocol_v4::Counter, EncodedChannelFrame)>,
    pub retry: bool,
}

/// Scheduling detail for desktop callers; does not change the public retry ABI.
pub struct ScheduledChannelPoll {
    pub publication: ChannelPoll,
    pub timed_publication_retry: bool,
}

/// Retained paint for a single acknowledged observer binding.
pub struct ObserverFrame {
    session: String,
    frame: RetainedCellFrame,
}

#[derive(Default)]
pub struct LiveBridge {
    session: Option<Session>,
    close_profile: close_work::Profile,
    close_start: Option<u64>,
    close_pid: Option<i32>,
    close_touched: bool,
    id: String,
    epoch: u32,
    generation: u32,
    input_attached: bool,
    input_waits_for_snapshot: bool,
    first_editor_deadline: Option<Instant>,
    resumed_from: Option<u32>,
    flight: Option<RetainedCellFrame>,
    accepted: Option<RetainedCellFrame>,
    local_desktop: bool,
    desktop_colors: Option<jterm_engine::colors::TerminalDefaultColors>,
    title_revision: u32,
    inline_graphics: bool,
    agy_history: bool,
    // Only acknowledged foreground placements can start audio. Keep even a
    // silent decision until the placement disappears, so edits cannot replay it.
    soundtracks: BTreeMap<u64, Option<jterm_media::AudioPlayback>>,
    streams: BTreeMap<u64, streams::ActiveStream>,
    unpublished_background: bool,
    hyperlink_policy: Option<jterm_engine::hyperlink::HyperlinkPolicy>,
    stable: Option<RetainedCellFrame>,
    resize_repaint: Option<ResizeRepaint>,
    mouse: mouse::Mouse,
    keyboard: keyboard::Keyboard,
    remote_keyboard_events: bool,
    clipboard_filter: Option<fn(char) -> bool>,
    clipboard_allowed: bool,
    clipboard_read_authorization: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
    focus_state: Option<(u32, bool)>,
    focus_retiring: bool,
    // Set only by a normal tab switch which preserved a healthy desktop
    // writer. A deliberately detached or recovered view never gets this.
    parked_writer: bool,
    #[cfg(test)]
    frame_budget_override:
        Option<std::sync::Arc<jterm_engine::retained_bytes::RetainedBytesBudget>>,
    history_search: Option<HistorySearch>,
    submitted_chat_prompt: Option<crate::protocol_v4::Counter>,
    command_batch_edits: Option<u64>,
    command_batch_dirty_prompt: Option<u64>,
    command_bookmarks: BTreeMap<String, String>,
    command_source_stream: Option<String>,
    journal_session_id: Option<String>,
    restored_commands: command_blocks::RestoredCommands,
    recent_commands: command_blocks::RecentCommands,
    completed_visibility: command_blocks::CompletedVisibility,
    raw: RawSuffix<Attachment>,
}
fn extract_selection(frame: &CellFrame, anchor: usize, active: usize) -> Result<String, String> {
    const MAX_BYTES: usize = 4096;
    let cols = frame.cols();
    let rows = frame.rows();
    let (first, last) = (anchor.min(active), anchor.max(active));
    if cols == 0 || last >= rows.len() * cols {
        return Err("The selection is outside the acknowledged terminal frame.".into());
    }
    let (top, bottom) = (first / cols, last / cols);
    let (left, right) = (first % cols, last % cols);
    if rows[top].cells[left].flags.wide_continuation()
        || rows[bottom].cells[right].flags.wide_continuation()
    {
        return Err("The selection must start and end on a complete terminal character.".into());
    }

    let mut text = String::new();
    for row in top..=bottom {
        if row > top && !rows[row - 1].wrapped {
            text.push('\n');
        }
        let start = if row == top { left } else { 0 };
        let end = if row == bottom {
            right + 1
        } else {
            frame.synthetic_copy_suffix_start(row).unwrap_or(cols)
        };
        let mut clusters = frame.row_clusters(row).peekable();
        for col in start..end {
            let cell = &rows[row].cells[col];
            if cell.flags.concealed() {
                return Err("Select text without concealed terminal cells.".into());
            }
            if cell.flags.wide_continuation() {
                continue;
            }
            while clusters.peek().is_some_and(|(at, _)| *at < col) {
                clusters.next();
            }
            if clusters.peek().is_some_and(|(at, _)| *at == col) {
                text.push_str(clusters.next().expect("matching cluster").1);
            } else {
                text.push(cell.character);
            }
            if text.len() > MAX_BYTES {
                return Err("Select at most 4096 UTF-8 bytes to review with Eva.".into());
            }
        }
    }
    if text.trim().is_empty() || text.len() > MAX_BYTES {
        return Err("Select visible text of at most 4096 UTF-8 bytes to review with Eva.".into());
    }
    Ok(text)
}

impl LiveBridge {
    /// Use only for the local desktop owner that reports sticky write health.
    /// Standalone/SSH transport retains its existing recovery contract.
    #[doc(hidden)]
    pub fn local_desktop() -> Self {
        Self::local_desktop_after(0)
    }

    /// Desktop owner allocates a fresh epoch across all of its retained PTYs;
    /// this stores the last allocated value, not an attachment capability.
    #[doc(hidden)]
    pub fn local_desktop_after(last_epoch: u32) -> Self {
        Self {
            epoch: last_epoch,
            local_desktop: true,
            ..Self::default()
        }
    }

    pub fn set_hyperlink_policy(&mut self, policy: jterm_engine::hyperlink::HyperlinkPolicy) {
        self.hyperlink_policy = Some(policy);
    }

    pub fn set_terminal_version(&mut self, label: &str) -> Result<(), String> {
        self.session
            .as_mut()
            .ok_or("terminal session is closed")?
            .set_terminal_version(label)
    }

    pub fn enable_inline_graphics(&mut self, format: impl Into<LiveFrameFormat>) {
        if !self.local_desktop || !format.into().supports_images() || self.inline_graphics {
            return;
        }
        self.inline_graphics = true;
        if let Some(session) = &mut self.session {
            enable_graphics(session);
        }
    }

    /// Wake the parser owner after the reader queues output or an exit.
    pub fn notify_on_output(
        &self,
        notify: impl Fn() + Send + Sync + 'static,
    ) -> Result<(), String> {
        self.session
            .as_ref()
            .ok_or("terminal session is closed")?
            .set_output_wake(WakeSink::new(notify))
    }

    /// A local launch preference. Apply before history restore and output IO.
    pub fn set_history_row_limit(&mut self, rows: usize) -> Result<(), String> {
        if rows > MAX_PROJECTED_HISTORY_ROWS {
            return Err("Scrollback capacity exceeds the projected history limit.".into());
        }
        let session = self.session.as_mut().ok_or("no session")?;
        session.set_history_row_limit(rows);
        if let Some(search) = &mut self.history_search {
            search.refresh_source(session.terminal());
        }
        Ok(())
    }

    /// Set before desktop launch so the shell and first frame agree. Changes
    /// on a live session repaint without trying to rewrite a child's environment.
    pub fn set_color_defaults(
        &mut self,
        defaults: Option<jterm_engine::colors::TerminalDefaultColors>,
    ) {
        self.desktop_colors = defaults;
        if let Some(session) = self.session.as_mut() {
            session.set_color_defaults(defaults.unwrap_or(crate::WIRE_COLOR_DEFAULTS));
        }
    }

    fn check(&self, epoch: u32) -> Result<(), String> {
        if epoch != self.epoch || self.session.is_none() {
            Err("stale or closed session".into())
        } else {
            Ok(())
        }
    }
    /// Pin the exact live shell cwd through an open proc directory. A reused
    /// numeric PID cannot redirect the subsequent cwd lookup to another process.
    pub fn pin_shell_directory(&self, owner: &Attachment) -> Result<std::fs::File, String> {
        self.validate_attachment(owner)?;
        self.session.as_ref().unwrap().pin_working_directory()
    }

    /// Local journal producer input only. Restored presentation records never
    /// enter this queue; shell marker data alone does not authorize execution.
    pub fn journal_completed_commands(
        &self,
        epoch: u32,
        after: u64,
    ) -> Result<Vec<CommandBlock>, String> {
        Ok(self
            .journal_completed_since(epoch, after)?
            .cloned()
            .collect())
    }

    /// Borrow only live completions from this local jsh session. The journal
    /// worker can skip ineligible output and stop at the first full queue
    /// without copying the rest of the terminal's retained output.
    pub fn journal_completed_since(
        &self,
        epoch: u32,
        after: u64,
    ) -> Result<impl Iterator<Item = &CommandBlock> + '_, String> {
        self.check(epoch)?;
        let blocks = self
            .session
            .as_ref()
            .filter(|_| {
                self.local_desktop && self.journal_session_id.as_deref() == Some(self.id.as_str())
            })
            .and_then(|session| session.terminal().completed_command_blocks())
            .filter(|blocks| blocks.back().is_some_and(|block| block.sequence > after));
        Ok(blocks
            .into_iter()
            .flatten()
            .filter(move |block| block.sequence > after))
    }

    /// A change hint for coalescing desktop tab refreshes. The frame/status
    /// channel never receives the title or treats it as a directory.
    pub fn title_revision(&self, epoch: u32) -> Result<u32, String> {
        self.check(epoch)?;
        Ok(self.title_revision)
    }

    /// Display-only OSC 0/2 metadata. Never use this to resolve a path.
    pub fn reported_title(&self, epoch: u32) -> Result<&str, String> {
        self.check(epoch)?;
        Ok(self
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .window_title()
            .unwrap_or_default())
    }

    /// Independently observe the local shell's directory, never OSC metadata.
    #[cfg(target_os = "linux")]
    pub fn observed_shell_directory(
        &self,
        epoch: u32,
    ) -> Result<Option<std::path::PathBuf>, String> {
        use std::os::{fd::AsRawFd, unix::fs::MetadataExt};
        self.check(epoch)?;
        let directory = match self.session.as_ref().unwrap().pin_working_directory() {
            Ok(directory) => directory,
            Err(_) => return Ok(None),
        };
        if directory
            .metadata()
            .map_err(|error| error.to_string())?
            .nlink()
            == 0
        {
            return Ok(None);
        }
        Ok(std::fs::read_link(format!("/proc/self/fd/{}", directory.as_raw_fd())).ok())
    }

    pub fn attachment(&self, epoch: u32) -> Result<Attachment, String> {
        self.check(epoch)?;
        Ok(Attachment {
            session: self.id.clone(),
            epoch,
            generation: self.generation,
        })
    }

    fn validate_session_identity(&self, session: &str, epoch: u32) -> Result<u32, String> {
        self.check(epoch)?;
        if session != self.id {
            return Err("foreign terminal session".into());
        }
        Ok(epoch)
    }

    pub fn validate_session(&self, owner: &Attachment) -> Result<u32, String> {
        self.validate_session_identity(&owner.session, owner.epoch)
    }

    /// Attach a read-only view to the selected PTY, never another retained one.
    /// An omitted selector preserves explicit singleton attach behavior.
    pub fn attach_read_only(
        &mut self,
        target: Option<&SessionSelector>,
    ) -> Result<Option<Resume>, String> {
        self.attach_read_only_with(target, from_engine)
    }

    pub fn attach_read_only_with<F>(
        &mut self,
        target: Option<&SessionSelector>,
        encode: impl FnOnce(&CellFrame, &str, u32) -> Result<F, String>,
    ) -> Result<Option<Resume<F>>, String> {
        if let Some(target) = target {
            self.validate_session_identity(&target.session, target.epoch)?;
        }
        self.resume_with(None, encode)
    }

    pub fn validate_attachment(&self, owner: &Attachment) -> Result<u32, String> {
        let epoch = self.validate_session(owner)?;
        if owner.generation != self.generation {
            return Err("stale terminal attachment".into());
        }
        Ok(epoch)
    }

    pub fn has_acknowledged_frame(&self) -> bool {
        self.accepted.is_some()
    }

    /// The retained frame may lag a running shell. At open, before the first
    /// drain, it is the grid recorded by open_session without another render.
    pub fn retained_grid_size(&self, owner: &Attachment) -> Option<(usize, usize)> {
        self.validate_attachment(owner).ok()?;
        let frame = self.stable.as_deref()?;
        Some((frame.rows().len(), frame.cols()))
    }

    pub fn validate_input(&self, owner: &Attachment) -> Result<u32, String> {
        let epoch = self.validate_attachment(owner)?;
        if !self.input_attached {
            return Err("reconnected terminal view is read-only".into());
        }
        if self.input_waits_for_snapshot && self.accepted.is_none() {
            return Err("acknowledge the local tab snapshot before sending input".into());
        }
        Ok(epoch)
    }

    pub fn next_detached_generation(&self, owner: &Attachment) -> Result<u32, String> {
        self.validate_attachment(owner)?;
        self.generation
            .checked_add(1)
            .ok_or_else(|| "attachment exhausted".into())
    }

    pub fn validate_logical_input(&self, owner: &Attachment) -> Result<u32, String> {
        let epoch = self.validate_input(owner)?;
        if !self.raw.is_idle() {
            return Err("finish the pending raw input event first".into());
        }
        Ok(epoch)
    }

    /// Only the first ordinary keyboard event in a desktop jsh can wait.
    /// jsh emits OSC 133;B just *before* entering raw mode, then enables
    /// bracketed paste. The latter is the first usable editor boundary.
    pub fn first_editor_wait(&mut self) -> Option<Duration> {
        let deadline = self.first_editor_deadline?;
        let session = self.session.as_ref()?;
        let terminal = session.terminal();
        let now = Instant::now();
        if now >= deadline
            || self.close_touched
            || session.is_exited()
            || terminal.bracketed_paste_active()
            || terminal.alternate_screen_active()
            || terminal.command_running()
        {
            self.first_editor_deadline = None;
            return None;
        }
        Some(deadline - now)
    }

    /// Order an editor-channel action after input already admitted to its PTY.
    pub fn flush_editor_input(&mut self, owner: &Attachment) -> Result<(), String> {
        self.validate_logical_input(owner)?;
        if !self.session.as_ref().unwrap().input_idle() {
            self.pump_unpublished()?;
        }
        let session = self.session.as_ref().unwrap();
        if session.is_exited() || session.write_error().is_some() {
            return Err("The editor PTY can no longer deliver input.".into());
        }
        if !session.input_idle() {
            return Err("Vim is still receiving terminal input. Retry the editor action.".into());
        }
        Ok(())
    }

    pub(crate) fn recovered_input_allowed(&self, owner: &Attachment) -> bool {
        self.validate_logical_input(owner).is_ok()
            && self
                .session
                .as_ref()
                .is_some_and(|session| !session.is_exited() && session.write_error().is_none())
    }

    /// Only the desktop owner may park an already-writable tab. Queued input,
    /// partial writes, and known write failures cannot acquire another lease.
    pub fn can_park_local_input(&self, owner: &Attachment) -> bool {
        self.validate_input(owner).is_ok() && self.local_input_idle()
    }

    fn local_input_idle(&self) -> bool {
        self.local_desktop
            && self.raw.is_idle()
            && self.session.as_ref().is_some_and(|session| {
                session.input_idle() && !session.is_exited() && session.write_error().is_none()
            })
    }

    pub fn can_resume_local_input(&self) -> bool {
        self.input_attached && self.local_input_idle()
    }

    /// This publication is scoped to the local desktop tab registry. A
    /// reconnect outside that registry continues to be read-only.
    pub fn activate_local_tab(
        &mut self,
        target: &SessionSelector,
        grant_input: bool,
    ) -> Result<(Resume, bool), String> {
        self.activate_local_tab_with(target, grant_input, from_engine)
    }

    pub fn activate_local_tab_with<F>(
        &mut self,
        target: &SessionSelector,
        grant_input: bool,
        encode: impl FnOnce(&CellFrame, &str, u32) -> Result<F, String>,
    ) -> Result<(Resume<F>, bool), String> {
        let view = self
            .attach_read_only_with(Some(target), encode)?
            .ok_or("terminal session closed")?;
        let writable = grant_input && self.local_input_idle();
        self.input_attached = writable;
        self.input_waits_for_snapshot = writable;
        Ok((view, writable))
    }

    /// Retrying the exact unacknowledged local activation returns the same
    /// publication. Once acknowledged or replaced, the old view has no grant.
    pub fn pending_local_tab(&self, owner: &Attachment) -> Result<WireFrame, String> {
        self.pending_local_tab_with(owner, from_engine)
    }

    pub fn pending_local_tab_with<F>(
        &self,
        owner: &Attachment,
        encode: impl FnOnce(&CellFrame, &str, u32) -> Result<F, String>,
    ) -> Result<F, String> {
        self.validate_attachment(owner)?;
        if self.accepted.is_some() {
            return Err("local tab activation already acknowledged".into());
        }
        let frame = self
            .flight
            .as_ref()
            .ok_or("no pending local tab snapshot")?;
        encode(frame, &self.id, self.epoch)
    }

    /// Remember a native tab's existing input permission across a normal
    /// tab switch. This does not grant input to the detached WebView.
    pub fn detach_local_tab(&mut self, owner: &Attachment, preserve: bool) -> Result<(), String> {
        let parked = preserve && self.can_park_local_input(owner);
        self.detach(owner)?;
        self.parked_writer = parked;
        Ok(())
    }

    pub fn detach(&mut self, owner: &Attachment) -> Result<(), String> {
        let generation = self.next_detached_generation(owner)?;
        let session = self.session.as_mut().unwrap();
        session.retire_pending_input();
        session.terminal().release_history_viewport();
        self.retire_focus();
        self.generation = generation;
        self.parked_writer = false;
        self.raw.retire_view();
        self.mouse.retire();
        self.soundtracks.clear();
        self.input_attached = false;
        self.flight = None;
        self.streams.clear();
        self.accepted = None;
        self.history_search = None;
        self.resumed_from = None;
        Ok(())
    }

    /// A reconnect starts with a snapshot and no dependency on the old viewer's
    /// data. A retry of an unacknowledged recovery gets the same attachment.
    pub fn resume(&mut self, expected: Option<&Attachment>) -> Result<Option<Resume>, String> {
        self.resume_with(expected, from_engine)
    }

    pub(crate) fn resume_ssh_packed(
        &mut self,
        expected: Option<&Attachment>,
    ) -> Result<Option<Resume<String>>, String> {
        self.resume_with(expected, |frame, session, epoch| {
            crate::semantic_v4::encode_for_epoch(
                None,
                frame,
                session,
                crate::SSH_DENSE_FRAME_VERSION,
                epoch,
            )
            .map(|(_, snapshot)| snapshot)
        })
    }

    pub fn resume_with<F>(
        &mut self,
        expected: Option<&Attachment>,
        encode: impl FnOnce(&CellFrame, &str, u32) -> Result<F, String>,
    ) -> Result<Option<Resume<F>>, String> {
        if let Some(owner) = expected {
            self.validate_session(owner)?;
            if self.resumed_from == Some(owner.generation) && self.accepted.is_none() {
                if let Some(frame) = self.flight.as_ref() {
                    return Ok(Some(Resume {
                        owner: self.attachment(self.epoch)?,
                        frame: encode(frame, &self.id, self.epoch)?,
                    }));
                }
            }
            self.validate_attachment(owner)?;
        } else if self.session.is_none() {
            return Ok(None);
        }
        let generation = self
            .generation
            .checked_add(1)
            .ok_or("attachment exhausted")?;
        let frame = self.recover_frame_with(self.epoch, encode)?;
        let session = self.session.as_mut().unwrap();
        if expected.is_none() {
            session.retire_pending_input();
            self.input_attached = false;
        } else if session.retire_partial_input() {
            self.input_attached = false;
        }
        session.terminal().release_history_viewport();
        self.retire_focus();
        self.generation = generation;
        self.parked_writer = false;
        self.raw.retire_view();
        self.resumed_from = expected.map(|owner| owner.generation);
        self.streams.clear();
        self.accepted = None;
        self.mouse.retire();
        self.history_search = None;
        Ok(Some(Resume {
            owner: self.attachment(self.epoch)?,
            frame,
        }))
    }

    fn poll_io(&mut self, capture: bool) -> Result<usize, String> {
        let session = self.session.as_mut().unwrap();
        let result = session.drive_with_sync_capture(capture || self.resize_repaint.is_some());
        if session.write_error().is_some() {
            self.input_attached = false;
        }
        let bytes = result?;
        // The engine flags both OSC changes and title-stack restores. A
        // title-only write need not change a cell or cause a new frame.
        if self.local_desktop && session.take_window_updates().title.is_some() {
            self.title_revision = self.title_revision.wrapping_add(1);
        }
        if let Some(repaint) = &mut self.resize_repaint {
            let now = Instant::now();
            if bytes != 0 && repaint.held(now) {
                repaint.extend(now);
            }
            if let Some(frame) = session.take_completed_sync_frame() {
                repaint.completed = Some(frame);
            }
        }
        if bytes != 0 {
            if let Some(search) = &mut self.history_search {
                search.refresh_source(session.terminal());
            }
            // Remember readiness even if a different program takes over
            // and disables bracketed paste before the first key arrives.
            if self.first_editor_deadline.is_some() {
                self.first_editor_wait();
            }
            self.retain_completions();
        }
        Ok(bytes)
    }

    fn resize_held(&self, now: Instant) -> bool {
        self.resize_repaint
            .as_ref()
            .is_some_and(|repaint| repaint.held(now))
            && self
                .session
                .as_ref()
                .is_some_and(|session| !session.is_drained())
    }

    fn take_completed_frame(&mut self) -> Option<CellFrame> {
        let repaint = self
            .resize_repaint
            .take()
            .and_then(|repaint| repaint.completed);
        self.session
            .as_mut()
            .unwrap()
            .take_completed_sync_frame()
            .or(repaint)
    }

    /// A local desktop owner may drain a detached PTY after witnessing that
    /// no raw input transaction or reader is active under its registry lock.
    /// This can finish a queued focus release from the retired viewer while
    /// leaving the frame acknowledgement state intact.
    #[doc(hidden)]
    pub fn pump_detached_retry(&mut self) -> Result<bool, String> {
        if !self.local_desktop || self.input_attached {
            return Ok(false);
        }
        // An explicitly shared background tab can have a bounded write
        // in flight. Continue draining only the original PTY's own queue.
        let writing = self.parked_writer && self.session.as_ref().is_some_and(|s| !s.input_idle());
        if self.focus_retiring || self.resize_repaint.is_some() || writing {
            let activity = self.pump_unpublished_with_activity()?;
            if self.focus_retiring {
                self.focus_retiring = self.session.as_ref().is_some_and(|session| {
                    !session.input_idle() && session.write_error().is_none() && !session.is_exited()
                });
            }
            return Ok(activity.retry);
        }
        let Some(session) = self.session.as_mut() else {
            return Ok(false);
        };
        if !session.input_idle() || session.is_drained() {
            return Ok(false);
        }
        session.drive()?;
        let held = !session.is_drained() && session.terminal().publication_held();
        self.retain_completions();
        Ok(held || self.io_needs_retry())
    }

    /// Keep a local attached PTY advancing while publication is backpressured.
    pub fn pump_attached_io(&mut self, epoch: u32) -> Result<bool, String> {
        self.check(epoch)?;
        self.poll_io(false)?;
        Ok(!self.session.as_ref().unwrap().is_drained())
    }

    /// Drain PTY traffic while waiting for a Channel acknowledgement. An idle
    /// actor supplies its own wake on output and exit.
    pub fn pump_attached_retry(&mut self, epoch: u32) -> Result<bool, String> {
        self.check(epoch)?;
        self.poll_io(false)?;
        Ok(self.io_needs_retry())
    }

    /// Flush newly enqueued non-blocking input straight to the PTY on the
    /// calling thread while preserving synchronized-output capture semantics.
    pub fn flush_attached_input(&mut self, epoch: u32) -> Result<bool, String> {
        self.check(epoch)?;
        // A declined local shortcut or mouse probe can succeed without
        // enqueueing input. Let the worker drain that output instead of
        // parsing a full read budget here before admitting the real key.
        // Keep the normal drive for replies, backpressure and teardown.
        let session = self.session.as_ref().unwrap();
        if session.input_idle()
            && !session.needs_write_retry()
            && !session.is_exited()
            && session.write_error().is_none()
        {
            return Ok(session.needs_immediate_read_retry());
        }
        let capture = self.flight.is_none();
        let bytes = self.poll_io(capture)?;
        Ok(bytes != 0 || self.io_needs_retry())
    }

    fn io_needs_retry(&self) -> bool {
        // The reader wakes after enqueue. Only confirmed queued reads or
        // unfinished writes need a retry after the current drive.
        self.session.as_ref().is_some_and(|session| {
            !session.is_drained()
                && (session.needs_immediate_read_retry() || session.needs_write_retry())
        })
    }

    /// Advance the owner while no receiver is issuing publications. Retain
    /// the last paint boundary across synchronized-output holds.
    pub fn pump_unpublished(&mut self) -> Result<bool, String> {
        self.pump_unpublished_with_activity()
            .map(|activity| activity.active)
    }

    /// Drain an attached owner with no subscriber and report only pending work.
    pub fn pump_unpublished_retry(&mut self) -> Result<bool, String> {
        self.pump_unpublished_with_activity()
            .map(|activity| activity.retry)
    }

    /// Output already queued by the PTY actor can make progress without a
    /// timer or another readable notification. This does not cover writes.
    pub fn needs_immediate_read_retry(&self) -> bool {
        self.session
            .as_ref()
            .is_some_and(Session::needs_immediate_read_retry)
    }

    /// A caller-owned raw suffix can wait for its actual timeout rather than
    /// polling. Publication holds retain their short cadence; the scheduled
    /// Channel result reports encoding/resource contention separately.
    pub fn raw_input_deadline(&self) -> Option<Instant> {
        let session = self.session.as_ref()?;
        let deadline = session.raw_input_deadline()?;
        (!self.resize_held(Instant::now()) && !session.terminal().publication_held())
            .then_some(deadline)
    }

    pub(crate) fn needs_write_retry(&self) -> bool {
        self.session
            .as_ref()
            .is_some_and(Session::needs_write_retry)
    }

    /// Retain a paint boundary and report work that needs another pass even
    /// if the PTY reader queues no further events.
    pub(crate) fn pump_unpublished_with_activity(&mut self) -> Result<BackgroundActivity, String> {
        let Some(session) = self.session.as_ref() else {
            return Ok(BackgroundActivity::default());
        };
        if session.is_drained() {
            return Ok(BackgroundActivity::default());
        }
        self.unpublished_background = true;
        let output_bytes = self.poll_io(true)?;
        if self.resize_held(Instant::now()) {
            return Ok(BackgroundActivity {
                active: true,
                output_bytes,
                retry: true,
            });
        }
        let completed = self.take_completed_frame();
        let session = self.session.as_ref().unwrap();
        let active = !session.is_drained();
        let held = active && session.terminal().publication_held();
        // A bounded read can leave output queued after its wake was consumed.
        let retry = held || self.io_needs_retry();
        let frame = if !held {
            Some(session.terminal().frame()?)
        } else {
            completed
        };
        if let Some(frame) = frame {
            self.record_stable(frame);
        }
        Ok(BackgroundActivity {
            active,
            output_bytes,
            retry,
        })
    }

    pub fn has_unacknowledged_frame(&self) -> bool {
        self.flight.is_some()
    }

    /// A native shortcut may inspect the active alternate screen, never a
    /// retained history frame. Observe queued PTY updates before trusting the
    /// cursor, screen and focus for the current attachment.
    pub fn focused_alternate_frame(&mut self) -> Option<(CellFrame, i32)> {
        self.focused_alternate(false, |_| {})
    }

    /// A shortcut can wait for synchronized output on the same live child.
    /// Never inspect the partial grid, a retained frame or a resize repaint.
    pub fn focused_alternate_frame_with_sync(
        &mut self,
        on_sync: impl FnOnce(i32),
    ) -> Option<(CellFrame, i32)> {
        self.focused_alternate(false, on_sync)
    }

    /// Visible transcript links remain clickable while the composer caret is
    /// visible. Native file-sidebar shortcuts still require a hidden caret.
    pub fn focused_link_frame(&mut self) -> Option<(CellFrame, i32)> {
        self.focused_alternate(true, |_| {})
    }

    /// A short packet of completed text strokes may share the current keyboard
    /// mode. A hidden alternate-screen caret may belong to a file preview:
    /// leave those keys on the individual native shortcut path.
    pub fn can_group_text_strokes(&mut self) -> bool {
        if !self.local_desktop
            || !self.input_attached
            || self.focus_state != Some((self.generation, true))
        {
            return false;
        }
        let Some(session) = self.session.as_ref() else {
            return false;
        };
        if !session.terminal().alternate_screen_active() {
            return !session.terminal().publication_held();
        }
        self.focused_link_frame()
            .is_some_and(|(frame, _)| frame.cursor().visible)
    }

    fn focused_alternate(
        &mut self,
        allow_cursor: bool,
        on_sync: impl FnOnce(i32),
    ) -> Option<(CellFrame, i32)> {
        if !self.local_desktop
            || self.focus_state != Some((self.generation, true))
            || !self.session.as_ref()?.terminal().alternate_screen_active()
        {
            return None;
        }
        self.poll_io(self.flight.is_none()).ok()?;
        let terminal = self.session.as_ref()?.terminal();
        if !self.input_attached
            || !terminal.alternate_screen_active()
            || self.resize_held(Instant::now())
        {
            return None;
        }
        if terminal.publication_held() {
            if self.matches_live_child(|_| true) {
                on_sync(self.close_pid?);
            }
            return None;
        }
        let frame = terminal.frame().ok()?;
        if (!allow_cursor && frame.cursor().visible) || !self.matches_live_child(|_| true) {
            return None;
        }
        Some((frame, self.close_pid?))
    }

    /// Resolve the top painted slice in the acknowledged frame. The WebView
    /// supplies a cell, never a path, encoded image or external URI.
    pub fn acknowledged_image(
        &self,
        revision: u64,
        row: usize,
        col: usize,
    ) -> Result<std::sync::Arc<jterm_engine::terminal::InlineRaster>, String> {
        let frame = self
            .accepted
            .as_ref()
            .filter(|frame| frame.stamp().revision == revision)
            .ok_or("terminal image frame changed")?;
        if row >= frame.rows().len() || col >= frame.cols() {
            return Err("terminal image outside view".into());
        }
        let admitted = crate::semantic_v4::admitted_posters(frame);
        crate::semantic_v4::row_images(frame, row)
            .filter(|(_, image, _)| {
                admitted
                    .as_ref()
                    .is_none_or(|ids| ids.contains(&image.id().get()))
            })
            .filter(|(left, image, _)| col >= *left && col < *left + usize::from(image.columns()))
            .last()
            .and_then(|(_, image, _)| image.shared_raster())
            .ok_or_else(|| "no image at this cell".into())
    }

    /// Resolve a click only against the exact acknowledged publication.
    pub fn acknowledged_hyperlink(
        &self,
        revision: u64,
        row: usize,
        mut col: usize,
    ) -> Result<&str, String> {
        let frame = self
            .accepted
            .as_ref()
            .filter(|frame| frame.stamp().revision == revision)
            .ok_or("terminal hyperlink frame changed")?;
        let line = frame
            .rows()
            .get(row)
            .ok_or("terminal hyperlink outside view")?;
        if line
            .cells
            .get(col)
            .is_some_and(|cell| cell.flags.wide_continuation())
        {
            col = col
                .checked_sub(1)
                .ok_or("terminal hyperlink outside view")?;
        }
        let cell = line
            .cells
            .get(col)
            .ok_or("terminal hyperlink outside view")?;
        if cell.flags.concealed() {
            return Err("no hyperlink at this cell".into());
        }
        frame
            .hyperlink_target(cell.hyperlink_id)
            .ok_or_else(|| "no hyperlink at this cell".into())
    }

    /// Extract only the chosen cells of the currently acknowledged local frame.
    /// The displayed review uses this exact text, never bytes supplied by a renderer.
    pub fn acknowledged_selection(
        &self,
        revision: u64,
        anchor: usize,
        active: usize,
    ) -> Result<String, String> {
        let frame = self
            .accepted
            .as_ref()
            .filter(|frame| {
                frame.stamp().revision == revision && frame.stamp().screen == Screen::Primary
            })
            .ok_or("The selected terminal frame changed. Select the text again.")?;
        extract_selection(frame, anchor, active)
    }

    fn poll_frame(&mut self, epoch: u32, snapshot: bool) -> Result<Option<CellFrame>, String> {
        self.poll_frame_with_retry(epoch, snapshot)
            .map(|(frame, _)| frame)
    }

    fn poll_frame_with_retry(
        &mut self,
        epoch: u32,
        snapshot: bool,
    ) -> Result<(Option<CellFrame>, bool), String> {
        self.check(epoch)?;
        self.poll_io(self.flight.is_none())?;
        let retry_io = self.io_needs_retry();
        if self.flight.is_some() {
            return Ok((None, retry_io));
        }
        if self.resize_held(Instant::now()) {
            return Ok((None, true));
        }
        let completed = self.take_completed_frame();
        let session = self.session.as_ref().unwrap();
        let held = !session.is_drained() && session.terminal().publication_held();
        let frame = if held {
            match completed {
                Some(frame) => frame,
                None if snapshot || self.unpublished_background => {
                    let Some(stable) = self.stable.as_deref() else {
                        return Ok((None, true));
                    };
                    stable.clone()
                }
                None => return Ok((None, true)),
            }
        } else {
            session.terminal().frame()?
        };
        if !snapshot
            && self
                .accepted
                .as_ref()
                .is_some_and(|last| frame.stamp().revision == last.stamp().revision)
        {
            return Ok((None, held || retry_io));
        }
        Ok((Some(frame), held || retry_io))
    }

    fn record_stable(&mut self, frame: CellFrame) {
        let frame = match self.stable.as_mut() {
            Some(stable) if stable.stamp() == frame.stamp() => return,
            Some(stable) => match stable.try_replace(frame) {
                Ok(()) => return,
                Err(frame) => frame,
            },
            None => frame,
        };
        if let Ok(frame) = RetainedCellFrame::try_retain(frame, self.frame_budget()) {
            self.stable = Some(frame);
        }
    }

    fn frame_budget(&self) -> &std::sync::Arc<jterm_engine::retained_bytes::RetainedBytesBudget> {
        #[cfg(test)]
        if let Some(budget) = self.frame_budget_override.as_ref() {
            return budget;
        }
        process_frame_budget()
    }

    fn reserve_publication(&self, frame: CellFrame) -> Option<RetainedCellFrame> {
        if let Some(stable) = self
            .stable
            .as_ref()
            .filter(|stable| stable.stamp() == frame.stamp())
        {
            return Some(stable.clone());
        }
        RetainedCellFrame::try_retain(frame, self.frame_budget()).ok()
    }

    fn publish(&mut self, frame: RetainedCellFrame) {
        self.stable = Some(frame.clone());
        self.flight = Some(frame);
    }

    pub fn poll(&mut self, epoch: u32) -> Result<Option<WireFrame>, String> {
        let Some(frame) = self.poll_frame(epoch, false)? else {
            return Ok(None);
        };
        let Some(frame) = self.reserve_publication(frame) else {
            return Ok(None);
        };
        let wire = from_engine(&frame, &self.id, epoch)?;
        self.publish(frame);
        Ok(Some(wire))
    }

    pub fn poll_update(&mut self, epoch: u32) -> Result<Option<Update>, String> {
        let Some(frame) = self.poll_frame(epoch, false)? else {
            return Ok(None);
        };
        let Some(frame) = self.reserve_publication(frame) else {
            return Ok(None);
        };
        let update = semantic::update(self.accepted.as_deref(), &frame, &self.id, epoch)?;
        self.publish(frame);
        Ok(Some(update))
    }

    /// Start the Channel with its own full base even if a compatibility
    /// snapshot for the same state was already applied during tab activation.
    pub fn poll_channel_frame(
        &mut self,
        epoch: u32,
        snapshot: bool,
        format: impl Into<LiveFrameFormat>,
    ) -> Result<Option<(crate::protocol_v4::Counter, String)>, String> {
        self.poll_encoded_channel_frame(epoch, snapshot, format, BinaryChannelParts::default())
            .map(|update| update.map(|(revision, frame)| (revision, frame.into_json())))
    }

    pub fn poll_encoded_channel_frame(
        &mut self,
        epoch: u32,
        snapshot: bool,
        format: impl Into<LiveFrameFormat>,
        binary: BinaryChannelParts,
    ) -> Result<Option<(crate::protocol_v4::Counter, EncodedChannelFrame)>, String> {
        self.poll_encoded_channel_frame_with_retry(epoch, snapshot, format, binary)
            .map(|result| result.frame)
    }

    /// Keep explicit encoding/resource contention timed even while the caller
    /// owns an unfinished raw input suffix. The legacy retry result is unchanged.
    pub fn poll_encoded_channel_frame_scheduled(
        &mut self,
        epoch: u32,
        snapshot: bool,
        format: impl Into<LiveFrameFormat>,
        binary: BinaryChannelParts,
    ) -> Result<ScheduledChannelPoll, String> {
        let version = format
            .into()
            .channel_version()
            .ok_or("terminal Channel version required")?;
        self.poll_channel_with_version_scheduled(
            epoch,
            snapshot,
            version,
            binary,
            crate::semantic_v4::FrameScratch::acquire(),
        )
    }

    /// Return whether another pass is needed without a PTY or input wake.
    pub fn poll_encoded_channel_frame_with_retry(
        &mut self,
        epoch: u32,
        snapshot: bool,
        format: impl Into<LiveFrameFormat>,
        binary: BinaryChannelParts,
    ) -> Result<ChannelPoll, String> {
        self.poll_channel_with_scratch(
            epoch,
            snapshot,
            format,
            binary,
            crate::semantic_v4::FrameScratch::acquire(),
        )
    }

    fn poll_channel_with_scratch(
        &mut self,
        epoch: u32,
        snapshot: bool,
        format: impl Into<LiveFrameFormat>,
        binary: BinaryChannelParts,
        scratch: Option<crate::semantic_v4::FrameScratch>,
    ) -> Result<ChannelPoll, String> {
        let version = format
            .into()
            .channel_version()
            .ok_or("terminal Channel version required")?;
        self.poll_channel_with_version(epoch, snapshot, version, binary, scratch)
    }

    pub(crate) fn poll_ssh_frame(
        &mut self,
        epoch: u32,
        snapshot: bool,
        version: u8,
    ) -> Result<Option<(crate::protocol_v4::Counter, String)>, String> {
        self.poll_channel_with_version(
            epoch,
            snapshot,
            version,
            BinaryChannelParts::default(),
            crate::semantic_v4::FrameScratch::acquire(),
        )
        .map(|result| {
            result
                .frame
                .map(|(revision, frame)| (revision, frame.into_json()))
        })
    }

    fn poll_channel_with_version(
        &mut self,
        epoch: u32,
        snapshot: bool,
        version: u8,
        binary: BinaryChannelParts,
        scratch: Option<crate::semantic_v4::FrameScratch>,
    ) -> Result<ChannelPoll, String> {
        self.poll_channel_with_version_scheduled(epoch, snapshot, version, binary, scratch)
            .map(|result| result.publication)
    }

    fn poll_channel_with_version_scheduled(
        &mut self,
        epoch: u32,
        snapshot: bool,
        version: u8,
        binary: BinaryChannelParts,
        scratch: Option<crate::semantic_v4::FrameScratch>,
    ) -> Result<ScheduledChannelPoll, String> {
        let Some(scratch) = scratch else {
            self.check(epoch)?;
            // Encoding is deferrable. Keep advancing the owner, including
            // its last completed synchronized paint boundary, and leave the
            // existing delivery/ack state alone.
            self.pump_unpublished()?;
            return Ok(ScheduledChannelPoll {
                publication: ChannelPoll {
                    frame: None,
                    retry: true,
                },
                timed_publication_retry: true,
            });
        };
        let (frame, retry) = self.poll_frame_with_retry(epoch, snapshot)?;
        let Some(frame) = frame else {
            return Ok(ScheduledChannelPoll {
                publication: ChannelPoll { frame: None, retry },
                timed_publication_retry: false,
            });
        };
        let Some(frame) = self.reserve_publication(frame) else {
            return Ok(ScheduledChannelPoll {
                publication: ChannelPoll {
                    frame: None,
                    retry: true,
                },
                timed_publication_retry: true,
            });
        };
        let previous = if snapshot {
            None
        } else {
            self.accepted.as_deref()
        };
        let update = scratch.encode_frame_for_epoch(
            previous,
            &frame,
            &self.id,
            version,
            binary,
            u64::from(epoch),
        )?;
        self.publish(frame);
        Ok(ScheduledChannelPoll {
            publication: ChannelPoll {
                frame: Some(update),
                retry,
            },
            timed_publication_retry: false,
        })
    }
    /// Explicit full-snapshot recovery after lost delivery/ACK. Never changes PTY or input.
    /// Caller must discard older outstanding transport callbacks before applying this frame.
    pub fn recover_frame(&mut self, epoch: u32) -> Result<WireFrame, String> {
        self.recover_frame_with(epoch, from_engine)
    }

    fn recover_frame_with<F>(
        &mut self,
        epoch: u32,
        encode: impl FnOnce(&CellFrame, &str, u32) -> Result<F, String>,
    ) -> Result<F, String> {
        self.check(epoch)?;
        let frame = self
            .reserve_publication(self.current_snapshot()?)
            .ok_or("terminal frame publication is temporarily busy")?;
        let wire = encode(&frame, &self.id, epoch)?;
        self.publish(frame);
        Ok(wire)
    }

    /// Read-only split observation. It neither advances the PTY nor changes
    /// the acknowledged base, recovery receipt, or input attachment.
    pub fn observe_frame(
        &self,
        epoch: u32,
        revision: Option<u32>,
    ) -> Result<Option<WireFrame>, String> {
        self.check(epoch)?;
        let frame = self.current_snapshot()?;
        if revision.is_some_and(|revision| u64::from(revision) >= frame.stamp().revision) {
            return Ok(None);
        }
        from_engine(&frame, &self.id, epoch).map(Some)
    }

    pub fn observe_channel_frame(
        &self,
        epoch: u32,
        revision: Option<crate::protocol_v4::Counter>,
        format: impl Into<LiveFrameFormat>,
    ) -> Result<Option<(crate::protocol_v4::Counter, String)>, String> {
        self.observe_encoded_channel_frame(epoch, revision, format, BinaryChannelParts::default())
            .map(|update| update.map(|(revision, frame)| (revision, frame.into_json())))
    }

    pub fn observe_encoded_channel_frame(
        &self,
        epoch: u32,
        revision: Option<crate::protocol_v4::Counter>,
        format: impl Into<LiveFrameFormat>,
        binary: BinaryChannelParts,
    ) -> Result<Option<(crate::protocol_v4::Counter, EncodedChannelFrame)>, String> {
        self.observe_encoded_channel_frame_with_retry(epoch, revision, format, binary)
            .map(|result| result.frame)
    }

    /// Allow a changed passive frame to retry when the shared encoder is busy.
    pub fn observe_encoded_channel_frame_with_retry(
        &self,
        epoch: u32,
        revision: Option<crate::protocol_v4::Counter>,
        format: impl Into<LiveFrameFormat>,
        binary: BinaryChannelParts,
    ) -> Result<ChannelPoll, String> {
        self.observe_channel_with_base(epoch, revision, format, binary, false, None)
            .map(|(poll, _)| poll)
    }

    pub fn observe_channel_with_base(
        &self,
        epoch: u32,
        revision: Option<crate::protocol_v4::Counter>,
        format: impl Into<LiveFrameFormat>,
        binary: BinaryChannelParts,
        retain_base: bool,
        base: Option<&ObserverFrame>,
    ) -> Result<(ChannelPoll, Option<ObserverFrame>), String> {
        let version = format
            .into()
            .channel_version()
            .ok_or("terminal Channel version required")?;
        self.check(epoch)?;
        let frame = self.current_snapshot()?;
        if revision.is_some_and(|revision| revision.get() >= frame.stamp().revision) {
            return Ok((
                ChannelPoll {
                    frame: None,
                    retry: false,
                },
                None,
            ));
        }
        let Some(scratch) = crate::semantic_v4::FrameScratch::acquire() else {
            return Ok((
                ChannelPoll {
                    frame: None,
                    retry: true,
                },
                None,
            ));
        };
        let previous = base
            .filter(|base| {
                retain_base
                    && base.session == self.id
                    && revision.is_some_and(|id| id.get() == base.frame.stamp().revision)
            })
            .map(|base| &*base.frame);
        let encoded = scratch.encode_frame_for_epoch(
            previous,
            &frame,
            &self.id,
            version,
            binary,
            u64::from(epoch),
        )?;
        let retained = if retain_base {
            self.reserve_publication(frame).map(|frame| ObserverFrame {
                session: self.id.clone(),
                frame,
            })
        } else {
            None
        };
        Ok((
            ChannelPoll {
                frame: Some(encoded),
                retry: false,
            },
            retained,
        ))
    }

    /// Read the same stable physical frame as a local observer, without
    /// consuming a renderer acknowledgement or creating an input lease.
    pub fn phone_frame<R>(
        &self,
        epoch: u32,
        project: impl FnOnce(&CellFrame, Option<&jterm_engine::terminal::Terminal>) -> R,
    ) -> Result<R, String> {
        self.check(epoch)?;
        let history = self.phone_history_source();
        let frame = self.current_snapshot()?;
        Ok(project(&frame, history))
    }

    fn phone_history_source(&self) -> Option<&jterm_engine::terminal::Terminal> {
        let terminal = self.session.as_ref()?.terminal();
        (!self.resize_held(Instant::now()) && !terminal.publication_held()).then_some(terminal)
    }

    /// Read a retained page without constructing a new live cell frame.
    /// Resize and synchronized-output holds use the same boundary as a
    /// phone frame. Neither path consumes the renderer's publication.
    pub fn phone_history<R>(
        &self,
        epoch: u32,
        project: impl FnOnce(&jterm_engine::terminal::Terminal) -> R,
    ) -> Option<R> {
        self.check(epoch).ok()?;
        self.phone_history_source().map(project)
    }

    pub fn phone_writable(&self, owner: &Attachment) -> bool {
        if !self.local_desktop || self.validate_attachment(owner).is_err() {
            return false;
        }
        if self.parked_writer {
            return !self.input_attached && !self.focus_retiring && self.local_input_idle();
        }
        self.recovered_input_allowed(owner)
    }

    /// Keep each submission atomic with respect to the desktop input queue.
    /// The caller also checks registry ownership or retained write permission.
    pub fn phone_input(
        &mut self,
        owner: &Attachment,
        encode: impl FnOnce(&jterm_engine::terminal::Terminal) -> Option<Vec<u8>>,
    ) -> Result<(), String> {
        if !self.phone_writable(owner) {
            return Err("terminal input unavailable".into());
        }
        let input = encode(self.session.as_ref().unwrap().terminal()).ok_or("invalid input")?;
        self.enqueue(owner.epoch, input)
    }

    fn current_snapshot(&self) -> Result<CellFrame, String> {
        let session = self.session.as_ref().unwrap();
        if self.resize_held(Instant::now()) {
            return self
                .stable
                .as_deref()
                .cloned()
                .ok_or_else(|| "terminal frame publication is temporarily busy".into());
        }
        if !session.is_drained() && session.terminal().publication_held() {
            if let Some(completed) = self
                .resize_repaint
                .as_ref()
                .and_then(|repaint| repaint.completed.as_ref())
            {
                return Ok(completed.clone());
            }
            self.stable
                .as_deref()
                .cloned()
                .ok_or_else(|| "terminal frame publication is temporarily busy".into())
        } else {
            session.terminal().frame()
        }
    }

    pub fn status(&self, epoch: u32) -> Result<SessionStatus, String> {
        self.check(epoch)?;
        let session = self.session.as_ref().unwrap();
        // The PTY leader may exit between two reads. Only report a drained
        // stream for a snapshot that already observed the exit.
        let exited = session.is_exited();
        Ok(SessionStatus {
            epoch,
            exited,
            drained: exited && session.is_drained(),
            write_error: session.write_error().map(str::to_owned),
            exit_output_notice: session
                .exit_status()
                .and_then(|status| status.tail.notice())
                .map(str::to_owned),
            dropped_reply_bytes: session.dropped_reply_bytes().to_string(),
            unsupported: session.terminal().unsupported_count().to_string(),
            command_blocks_enabled: session.terminal().completed_command_blocks().is_some(),
        })
    }

    /// Only the interactive Codex screen can consume an image path as paste.
    pub fn codex_image_context(&self, epoch: u32) -> Result<Option<(u16, u64)>, String> {
        self.check(epoch)?;
        let term = self.session.as_ref().unwrap().terminal();
        Ok(
            (term.codex_state().is_some() && term.bracketed_paste_active())
                .then(|| term.keyboard_report_state()),
        )
    }

    /// Check the live child identity on both sides of the host's PTY test.
    pub fn matches_live_child(&self, matches: impl FnOnce(i32) -> bool) -> bool {
        let Some(session) = self.session.as_ref().filter(|s| !s.is_exited()) else {
            return false;
        };
        let Some(pid) = session.child_pid() else {
            return false;
        };
        let Some(start) = self.close_start else {
            return false;
        };
        self.close_pid == Some(pid)
            && close_work::start_tick(pid) == Some(start)
            && matches(pid)
            && close_work::start_tick(pid) == Some(start)
    }

    /// A shell waiting on a host-managed editor needs its actual exit code.
    pub fn drained_exit_code(&self, epoch: u32) -> Option<i32> {
        self.check(epoch).ok()?;
        let session = self.session.as_ref()?;
        session
            .is_drained()
            .then(|| session.exit_code().unwrap_or(1))
    }
    pub fn acknowledge(&mut self, epoch: u32, revision: u32) -> Result<(), String> {
        self.acknowledge_publication(epoch, u64::from(revision))
    }

    pub fn acknowledge_publication(&mut self, epoch: u32, revision: u64) -> Result<(), String> {
        self.check(epoch)?;
        if self.flight.is_none()
            && self
                .accepted
                .as_ref()
                .is_some_and(|frame| frame.stamp().revision == revision)
        {
            return Ok(()); // retry of a successfully applied but lost ACK response
        }
        if self
            .flight
            .as_ref()
            .is_none_or(|frame| frame.stamp().revision != revision)
        {
            return Err("wrong frame ACK".into());
        }
        self.accepted = self.flight.take();
        if self.inline_graphics {
            self.update_soundtracks();
        }
        self.resumed_from = None;
        Ok(())
    }

    /// Whether any foreground media player is still running. This never
    /// waits for the player or starts playback from a passive observation.
    pub fn is_playing_audio(&self) -> bool {
        self.soundtracks
            .values()
            .flatten()
            .any(|player| !player.is_finished())
    }

    fn update_soundtracks(&mut self) {
        let mut prior = std::mem::take(&mut self.soundtracks);
        let mut streams = std::mem::take(&mut self.streams);
        let Some(frame) = self
            .accepted
            .as_ref()
            .filter(|frame| frame.has_annotations())
        else {
            return;
        };
        let mut admitted = None;
        for row in 0..frame.rows().len() {
            for (_, image, _) in crate::semantic_v4::row_images(frame, row) {
                let id = image.id().get();
                let Some(raster) = image.raster() else {
                    continue;
                };
                if (!raster.is_stream() && raster.audio().is_none())
                    || admitted
                        .get_or_insert_with(|| crate::semantic_v4::admitted_posters(frame))
                        .as_ref()
                        .is_some_and(|ids| !ids.contains(&id))
                {
                    continue;
                }
                if raster.is_stream() {
                    self.streams.entry(id).or_insert_with(|| {
                        streams.remove(&id).unwrap_or_else(|| {
                            streams::ActiveStream::new(
                                image.shared_raster().expect("visible stream"),
                            )
                        })
                    });
                } else {
                    self.soundtracks.entry(id).or_insert_with(|| {
                        prior
                            .remove(&id)
                            .unwrap_or_else(|| jterm_media::play_audio(&image.shared_raster()?))
                    });
                }
            }
        }
    }

    fn enqueue(&mut self, epoch: u32, bytes: Vec<u8>) -> Result<(), String> {
        self.check(epoch)?;
        let touched = !bytes.is_empty();
        self.session.as_mut().unwrap().submit_input(bytes)?;
        self.close_touched |= touched;
        self.note_command_batch_input(touched);
        Ok(())
    }
    /// A preview may follow a pane activation only from its exact primary
    /// snapshot, while the terminal is not consuming pointer input.
    pub fn activation_file_reference_ready(&self) -> bool {
        if !self.local_desktop || self.resize_held(Instant::now()) {
            return false;
        }
        self.session.as_ref().is_some_and(|session| {
            let terminal = session.terminal();
            !terminal.publication_held()
                && terminal.mouse_report_profile().is_none()
                && self.flight.as_ref().is_some_and(|snapshot| {
                    let stamp = snapshot.stamp();
                    stamp.screen == Screen::Primary
                        && terminal.frame().is_ok_and(|frame| frame.stamp() == stamp)
                })
        })
    }

    pub fn mouse_view(&self, epoch: u32) -> Result<Option<MouseView>, String> {
        self.check(epoch)?;
        if !self.input_attached || self.resize_held(Instant::now()) {
            return Ok(None);
        }
        let session = self.session.as_ref().unwrap();
        if session.is_exited() || session.write_error().is_some() {
            return Ok(None);
        }
        Ok(self
            .flight
            .as_ref()
            .or(self.accepted.as_ref())
            .and_then(|frame| self.mouse.view(session.terminal(), frame.stamp())))
    }

    pub fn alternate_scroll_view(&self, epoch: u32) -> Result<Option<AlternateScrollView>, String> {
        self.check(epoch)?;
        if !self.input_attached || self.resize_held(Instant::now()) {
            return Ok(None);
        }
        let session = self.session.as_ref().unwrap();
        if session.is_exited() || session.write_error().is_some() {
            return Ok(None);
        }
        Ok(self
            .flight
            .as_ref()
            .or(self.accepted.as_ref())
            .and_then(|frame| self.mouse.alternate_view(session.terminal(), frame.stamp())))
    }

    pub fn mouse(&mut self, epoch: u32, report: MouseReport) -> Result<bool, String> {
        self.check(epoch)?;
        if !self.raw.is_idle() {
            return Err("finish the pending raw input event first".into());
        }
        if !self.input_attached || self.resize_held(Instant::now()) {
            return Ok(false);
        }
        // Drive first so a mode change or a layout update already waiting in
        // the reader invalidates the painted pointer target.
        self.poll_io(self.flight.is_none())?;
        if !self.input_attached {
            return Ok(false);
        }
        let frames = self
            .flight
            .iter()
            .chain(self.accepted.iter())
            .map(|frame| frame.stamp());
        let Some(stamp) = self.mouse.presented_stamp(&report, frames) else {
            return Ok(false);
        };
        self.mouse
            .send(self.session.as_mut().unwrap(), stamp, report)
    }

    /// Retire the old viewer's advisory focus before rotating its writer lease.
    /// A partial raw event or failed writer cannot safely accept another event.
    fn retire_focus(&mut self) {
        self.retire_clipboard_write();
        self.keyboard.clear();
        let was_focused = self.focus_state.take() == Some((self.generation, true));
        if !was_focused || !self.raw.is_idle() {
            return;
        }
        if self.pump_unpublished().is_err() {
            return;
        }
        let Some(session) = self.session.as_mut() else {
            return;
        };
        if session.is_exited() || session.write_error().is_some() {
            return;
        }
        if let Some(bytes) = session.terminal().encode_focus(false) {
            if session.submit_input(bytes.to_vec()).is_ok() {
                self.focus_retiring = true;
                // Drive once now; a blocked ordered release is finished by
                // detached maintenance without admitting new viewer input.
                let _ = self.pump_unpublished();
                self.focus_retiring = self.session.as_ref().is_some_and(|session| {
                    !session.input_idle() && session.write_error().is_none() && !session.is_exited()
                });
            }
        }
    }

    /// Focus events share the ordered input writer and attachment lease.
    pub fn focus(&mut self, epoch: u32, focused: bool) -> Result<bool, String> {
        self.check(epoch)?;
        if !self.input_attached {
            return Err("terminal input is detached".into());
        }
        if self.input_waits_for_snapshot && self.accepted.is_none() {
            return Err("acknowledge the local tab snapshot before sending input".into());
        }
        if !self.raw.is_idle() {
            return Err("finish the pending raw input event first".into());
        }
        // Preserve every completed/held publication while observing mode changes
        // already queued by the child before encoding the focus notification.
        self.pump_unpublished()?;
        let session = self.session.as_ref().unwrap();
        if !self.input_attached || session.is_exited() || session.write_error().is_some() {
            return Err("terminal input is closed".into());
        }
        if !focused {
            self.keyboard.clear();
        }
        if self.focus_state == Some((self.generation, focused)) {
            return Ok(false);
        }
        let bytes = session
            .terminal()
            .encode_focus(focused)
            .unwrap_or_default()
            .to_vec();
        let sent = !bytes.is_empty();
        if sent {
            self.enqueue(epoch, bytes)?;
        }
        self.focus_state = Some((self.generation, focused));
        Ok(sent)
    }

    pub fn key(
        &mut self,
        epoch: u32,
        name: &str,
        shift: bool,
        alt: bool,
        ctrl: bool,
    ) -> Result<(), String> {
        self.key_with_keypad(epoch, name, shift, alt, ctrl, None)
    }

    pub fn key_with_keypad(
        &mut self,
        epoch: u32,
        name: &str,
        shift: bool,
        alt: bool,
        ctrl: bool,
        keypad: Option<&KeypadReport>,
    ) -> Result<(), String> {
        self.check(epoch)?;
        let terminal = self.session.as_ref().unwrap().terminal();
        let bytes = if let Some(report) = keypad {
            terminal.encode_key_with_keypad(
                name,
                None,
                Modifiers {
                    shift,
                    alt,
                    ctrl,
                    super_key: false,
                },
                report.position().ok_or("invalid physical keypad code")?,
                report.num_locked,
            )?
        } else {
            terminal.encode_key(name, shift, alt, ctrl)?
        };
        self.enqueue(epoch, bytes)
    }

    /// Admit a physical key and return whether the caller should report its release.
    pub fn key_event(
        &mut self,
        epoch: u32,
        event: &KeyEvent,
        native: Option<NativeKeyState>,
    ) -> Result<bool, String> {
        self.check(epoch)?;
        if !(self.local_desktop || self.remote_keyboard_events) || !self.input_attached {
            return Err("physical keyboard reporting is unavailable for this attachment".into());
        }
        let terminal = self.session.as_ref().unwrap().terminal();
        let mut prepared = self.keyboard.prepare(terminal, event, native)?;
        if prepared.bytes.is_empty() {
            return Ok(false);
        }
        self.enqueue(epoch, std::mem::take(&mut prepared.bytes))?;
        let tracks_release = prepared.tracks_release;
        self.keyboard.admit(prepared);
        Ok(tracks_release)
    }
    pub fn text(&mut self, epoch: u32, text: &str) -> Result<(), String> {
        self.check(epoch)?;
        let bytes = self
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .encode_text(text)?;
        self.enqueue(epoch, bytes)
    }
    /// A completed upload can still wait behind older key receipts. Check the
    /// screen again under the PTY owner's lock at the point of submission.
    pub fn paste_checked(
        &mut self,
        epoch: u32,
        text: &str,
        image_generation: Option<crate::protocol_v4::Counter>,
    ) -> Result<Option<bool>, String> {
        if let Some(expected) = image_generation {
            if self
                .codex_image_context(epoch)?
                .map(|(_, generation)| generation)
                != Some(expected.get())
            {
                // A known refusal wrote no bytes. Transport failures still
                // propagate as errors and must stop the keyboard queue.
                return Ok(Some(false));
            }
        }
        self.paste(epoch, text)?;
        // Preserve the null response of an ordinary paste.
        Ok(image_generation.map(|_| true))
    }

    pub fn paste(&mut self, epoch: u32, text: &str) -> Result<(), String> {
        self.check(epoch)?;
        self.session.as_mut().unwrap().submit_paste(text)?;
        self.close_touched |= !text.is_empty();
        self.note_command_batch_input(!text.is_empty());
        Ok(())
    }
    pub fn write_owned_raw(&mut self, owner: Attachment, bytes: Vec<u8>) -> Result<usize, String> {
        self.validate_input(&owner)?;
        self.close_touched |= !bytes.is_empty();
        self.note_command_batch_input(!bytes.is_empty());
        let session = self.session.as_mut().unwrap();
        self.raw
            .write(owner, bytes, |bytes| session.write_transaction_chunk(bytes))
    }

    #[cfg(test)]
    fn write(&mut self, epoch: u32, text: &[u8]) -> Result<usize, String> {
        self.write_owned_raw(self.attachment(epoch)?, text.to_vec())
    }
    /// Check a DOM measurement against the active terminal geometry only.
    pub fn validate_input_layout(&mut self, epoch: u32, layout: u64) -> Result<(), String> {
        self.check(epoch)?;
        if self
            .session
            .as_mut()
            .unwrap()
            .terminal()
            .frame()?
            .stamp()
            .layout
            != layout
        {
            return Err("IME measurement is for an earlier terminal layout".into());
        }
        Ok(())
    }

    pub fn set_window_pixels(
        &mut self,
        epoch: u32,
        layout: u64,
        rows: usize,
        cols: usize,
        pixels: ViewportPixels,
    ) -> Result<(), String> {
        self.check(epoch)?;
        let session = self.session.as_mut().unwrap();
        if session.terminal().frame()?.stamp().layout != layout {
            return Err("pixel measurement is for an earlier terminal layout".into());
        }
        session.set_window_pixels(rows, cols, pixels.native())
    }

    pub fn resize(&mut self, epoch: u32, rows: usize, cols: usize) -> Result<(), String> {
        self.resize_with_window_pixels(epoch, rows, cols, None)
    }

    pub fn resize_with_window_pixels(
        &mut self,
        epoch: u32,
        rows: usize,
        cols: usize,
        pixels: Option<ViewportPixels>,
    ) -> Result<(), String> {
        self.check(epoch)?;
        let session = self.session.as_mut().unwrap();
        let changed = if self.local_desktop {
            let frame = session.terminal().frame()?;
            (frame.rows().len(), frame.cols()) != (rows, cols)
        } else {
            false
        };
        // Same-grid pixel changes are ordered by the renderer's measurement updates.
        let pixels = pixels.filter(|_| changed).map(ViewportPixels::native);
        session.resize_with_window_pixels(rows, cols, pixels)?;
        // Shrinking the grid can evict primary history even if the child
        // never writes again after the resize.
        if let Some(search) = &mut self.history_search {
            search.refresh_source(session.terminal());
        }
        if changed {
            self.mouse.retire();
            let now = Instant::now();
            if let Some(repaint) = &mut self.resize_repaint {
                repaint.extend(now);
            } else {
                self.resize_repaint = Some(ResizeRepaint::new(now));
            }
        }
        Ok(())
    }
    pub fn close(&mut self, epoch: u32) -> Result<CloseStatus, String> {
        self.close_with_handoff(epoch, |_| {})
    }

    /// Keep a test PTY's slot accounted for until the OS releases its child.
    /// Production close always hands off immediately to the runtime reaper.
    #[cfg(any(test, feature = "pty-fixtures"))]
    #[track_caller]
    pub fn close_shell_fixture(&mut self, epoch: u32) -> Result<CloseStatus, String> {
        self.close_with_handoff(epoch, |session| {
            let deadline = Instant::now() + Duration::from_secs(5);
            while session.cleanup_pending() {
                assert!(Instant::now() < deadline, "PTY child cleanup timed out");
                std::thread::sleep(Duration::from_millis(5));
            }
            assert!(session.is_exited(), "PTY child was not reaped");
        })
    }

    fn close_with_handoff(
        &mut self,
        epoch: u32,
        observe: impl FnOnce(&Session),
    ) -> Result<CloseStatus, String> {
        self.check(epoch)?;
        let session = self.session.as_mut().unwrap();
        session.close()?;
        let cleanup_pending = session.cleanup_pending();
        observe(session);
        self.soundtracks.clear();
        self.session.take();
        self.id.clear();
        self.first_editor_deadline = None;
        self.input_attached = false;
        self.stable = None;
        self.resize_repaint = None;
        self.mouse = mouse::Mouse::default();
        self.flight = None;
        self.streams.clear();
        self.accepted = None;
        self.resumed_from = None;
        self.history_search = None;
        self.command_bookmarks.clear();
        self.command_source_stream = None;
        self.recent_commands = Default::default();
        self.restored_commands = Default::default();
        self.completed_visibility = Default::default();
        self.raw = RawSuffix::default();
        Ok(CloseStatus { cleanup_pending })
    }
}

#[cfg(test)]
use crate::{
    history_search::{HistorySearchRequest, HistorySearchResponse},
    protocol::MAX_HISTORY_SNAPSHOT_BYTES,
    protocol_v4::HistorySource,
    SnapshotFormat,
};
#[cfg(test)]
use history::bounded_history_page;
#[cfg(test)]
use jterm_engine::terminal::Terminal;
#[cfg(test)]
mod tests;

#[cfg(test)]
mod terminal_preferences_tests {
    use super::*;
    use std::{
        os::fd::AsFd,
        time::{Duration, Instant},
    };
    #[test]
    fn custom_interactive_shell_preserves_pinned_cwd_environment_and_history_limit() {
        let directory = tempfile::tempdir().unwrap();
        let pin = std::fs::File::open(directory.path()).unwrap();
        let mut bridge = LiveBridge::local_desktop_after(7);
        let epoch = bridge
            .open_desktop_custom_shell(
                4,
                80,
                std::path::Path::new("/bin/sh"),
                None,
                "preference-test",
                Some(pin.as_fd()),
            )
            .unwrap();
        assert_eq!(epoch, 8);
        let initial = crate::snapshot_encoder(SnapshotFormat::Channel)(
            &bridge.session.as_ref().unwrap().terminal().frame().unwrap(),
            &bridge.id,
            epoch,
        )
        .unwrap();
        let crate::LocalSnapshot::Channel(initial) = initial else {
            panic!("expected Channel snapshot")
        };
        let stamp: serde_json::Value = serde_json::from_str(&initial).unwrap();
        assert_eq!(stamp["stamp"]["epoch"], "8");
        assert_eq!(stamp["stamp"]["resource_generation"], "8");
        let (_, observed) = bridge
            .observe_channel_frame(epoch, None, SnapshotFormat::Channel)
            .unwrap()
            .unwrap();
        let stamp: serde_json::Value = serde_json::from_str(&observed).unwrap();
        assert_eq!(stamp["stamp"]["epoch"], "8");
        let (_, streamed) = bridge
            .poll_channel_frame(epoch, true, SnapshotFormat::Channel)
            .unwrap()
            .unwrap();
        let stamp: serde_json::Value = serde_json::from_str(&streamed).unwrap();
        assert_eq!(stamp["stamp"]["epoch"], "8");

        assert_eq!(
            bridge.observed_shell_directory(epoch).unwrap().as_deref(),
            Some(directory.path())
        );
        bridge.set_history_row_limit(3).unwrap();
        let command = b"printf '1\\n2\\n3\\n4\\n5\\n6\\n7\\n8\\n9\\n10\\n'; printf 'PREF%s %s %s %s\\n' S_DONE \"$SHELL\" \"$TERM_PROGRAM\" \"$TERM_PROGRAM_VERSION\"\n";
        bridge.write(epoch, command).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            bridge.pump_unpublished_with_activity().unwrap();
            let terminal = bridge.session.as_ref().unwrap().terminal();
            let text = terminal
                .frame()
                .unwrap()
                .rows()
                .iter()
                .flat_map(|row| row.cells.iter())
                .map(|cell| cell.character)
                .collect::<String>();
            if text.contains("PREFS_DONE /bin/sh aether preference-test")
                && terminal.history_rows() == 3
            {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "custom shell did not produce bounded history"
            );
            std::thread::sleep(Duration::from_millis(1));
        }
        let read = |t: &jterm_engine::terminal::Terminal| t.history_rows();
        assert_eq!(bridge.phone_history(epoch, read), Some(3));
        assert_eq!(bridge.phone_history(epoch - 1, read), None);
        assert!(bridge
            .set_history_row_limit(MAX_PROJECTED_HISTORY_ROWS + 1)
            .is_err());
        bridge.set_history_row_limit(0).unwrap();
        assert_eq!(
            bridge.session.as_ref().unwrap().terminal().history_rows(),
            0
        );
        bridge.close(epoch).unwrap();
        assert_eq!(bridge.phone_history(epoch, read), None);
    }
    #[test]
    fn custom_shell_close_guard_uses_selected_executable_identity() {
        let shell = std::path::Path::new("/bin/bash");
        if !shell.exists() {
            return;
        }
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_custom_shell(8, 80, shell, None, "test", None)
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            bridge.pump_unpublished_with_activity().unwrap();
            let work = bridge.close_work(&owner).unwrap();
            if !work.requires_confirmation {
                break;
            }
            assert!(
                Instant::now() < until,
                "{}: {}",
                work.reason,
                work.description
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        bridge.close(epoch).unwrap();
    }
}

#[cfg(test)]
mod journal_launch_tests {
    use super::*;
    #[test]
    fn integrated_jsh_start_is_bound_to_the_actual_local_attachment() {
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_shell(
                24,
                80,
                true,
                None,
                &[("JSH_SESSION_ID", "foreign-inherited-id")],
            )
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            bridge.pump_attached_io(epoch).unwrap();
            if bridge.command_activity(epoch).unwrap().prompt.is_some() {
                break;
            }
            assert!(Instant::now() < deadline, "jsh prompt unavailable");
            std::thread::sleep(Duration::from_millis(2));
        }
        let command = "printf AETHER_BOUND_JOURNAL_OUTPUT; false";
        bridge.text(epoch, command).unwrap();
        bridge.key(epoch, "Enter", false, false, false).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let record = loop {
            bridge.pump_attached_io(epoch).unwrap();
            if let Some(record) = bridge
                .journal_completed_commands(epoch, 0)
                .unwrap()
                .into_iter()
                .find(|record| record.command == command)
            {
                break record;
            }
            assert!(Instant::now() < deadline, "observed completion unavailable");
            std::thread::sleep(Duration::from_millis(2));
        };
        assert_eq!(
            record.shell_session.as_deref(),
            Some(owner.session.as_str())
        );
        assert_ne!(
            record.shell_session.as_deref(),
            Some("foreign-inherited-id")
        );
        let start = record.start_metadata();
        assert_eq!(start.id.as_deref(), Some(record.execution_id.as_str()));
        assert!(start.started_at_ms.is_some() && start.seq.is_some());
        assert!(record
            .output
            .as_ref()
            .unwrap()
            .contains("AETHER_BOUND_JOURNAL_OUTPUT"));
        assert!(bridge
            .journal_completed_commands(epoch, record.sequence)
            .unwrap()
            .is_empty());
        let live = bridge
            .journal_completed_since(epoch, 0)
            .unwrap()
            .find(|item| item.sequence == record.sequence)
            .unwrap();
        assert_eq!(live.output, record.output);
        let retained = bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .completed_command_blocks()
            .unwrap()
            .back()
            .unwrap();
        assert!(std::ptr::eq(live, retained));
        assert!(bridge.journal_completed_since(epoch - 1, 0).is_err());
        let bound = bridge
            .journal_session_id
            .replace("different-session".into());
        assert!(bridge
            .journal_completed_since(epoch, 0)
            .unwrap()
            .next()
            .is_none());
        bridge.journal_session_id = bound;
        let checkpoint = bridge.completed_pane_history(epoch).unwrap();
        bridge.close(epoch).unwrap();
        assert!(bridge.journal_completed_since(epoch, 0).is_err());
        let mut restored = LiveBridge::local_desktop();
        let epoch = restored
            .open_desktop_shell(24, 80, true, None, "test")
            .unwrap();
        restored
            .restore_completed_pane(
                epoch,
                "11111111111111111111111111111111".into(),
                Some(checkpoint),
            )
            .unwrap();
        assert!(
            restored
                .journal_completed_commands(epoch, 0)
                .unwrap()
                .is_empty(),
            "restored paint is not journal producer input"
        );
        restored.close(epoch).unwrap();
    }
}
