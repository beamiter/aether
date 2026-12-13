//! Attachment and frame publication over the shared Linux runtime.
use crate::{
    from_engine,
    history_search::{HistorySearch, HistorySearchRequest, HistorySearchResponse},
    protocol::MAX_HISTORY_SNAPSHOT_BYTES,
    protocol_v4::{HistorySource, MAX_PROJECTED_HISTORY_ROWS},
    semantic::{self, Attachment, Resume, SessionSelector, Update},
    BinaryChannelParts, EncodedChannelFrame, LiveFrameFormat, SnapshotFormat, WireFrame,
};
use jterm_engine::{
    frame::{CellFrame, Screen},
    frame_retention::{process_frame_budget, RetainedCellFrame},
    history_reflow::HistoryAnchor,
    input::{KeypadKey, Modifiers},
    native_window_ops::NativeWindowPixels,
    terminal::{HistoryPage, Terminal},
};
pub use jterm_headless_session_spike::is_command_failure;
use jterm_headless_session_spike::{Session, WakeSink};
use std::{
    collections::BTreeMap,
    time::{Duration, Instant},
};
mod command_blocks;
mod keyboard;
mod mouse;
mod raw_suffix;
pub use crate::protocol::{CloseStatus, HistorySnapshot, SessionStatus};
pub mod close_work;
pub use close_work::{CloseOutcome, CloseWork};
pub use command_blocks::{
    BlockSelection, CommandActivity, CommandBatch, CommandBlockRefresh, CommandBlockSnapshot,
    CommandHistoryMetadata, CompletedEdit, CompletedPaneHistory, FailedCommandCapture,
    RetainedBlock, MAX_FAILED_COMMAND_REVIEW_BYTES,
};
pub use keyboard::{KeyEvent, KeyPhase, NativeKeyState};
pub use mouse::{AlternateScrollView, MouseReport, MouseView};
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
    inline_graphics: bool,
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

    pub fn configure_clipboard_write(&mut self, allowed: bool, filter: fn(char) -> bool) {
        self.configure_clipboard_access(allowed, None, filter);
    }

    pub fn configure_clipboard_access(
        &mut self,
        write_allowed: bool,
        read_authorization: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
        filter: fn(char) -> bool,
    ) {
        let same_read = match (&self.clipboard_read_authorization, &read_authorization) {
            (None, None) => true,
            (Some(a), Some(b)) => std::sync::Arc::ptr_eq(a, b),
            _ => false,
        };
        if self.clipboard_filter.is_none() || self.clipboard_allowed != write_allowed || !same_read
        {
            if let Some(session) = self.session.as_mut() {
                session.set_remote_clipboard_access(
                    read_authorization.clone(),
                    write_allowed,
                    filter,
                );
            }
        }
        self.clipboard_filter = Some(filter);
        self.clipboard_allowed = write_allowed;
        self.clipboard_read_authorization = read_authorization;
    }

    pub fn retire_clipboard_write(&mut self) {
        if let Some(authorization) = self.clipboard_read_authorization.take() {
            authorization.store(false, std::sync::atomic::Ordering::Release);
        }
        if let (Some(session), Some(filter)) = (self.session.as_mut(), self.clipboard_filter) {
            session.set_remote_clipboard_access(None, false, filter);
        }
        self.clipboard_allowed = false;
    }
    pub fn take_clipboard_read(
        &mut self,
        owner: &Attachment,
    ) -> Result<Option<jterm_engine::clipboard::ReadQuery>, String> {
        self.validate_input(owner)?;
        Ok(self
            .session
            .as_mut()
            .and_then(Session::take_remote_clipboard_query))
    }
    pub fn clipboard_read_is_current(
        &self,
        owner: &Attachment,
        query: &jterm_engine::clipboard::ReadQuery,
    ) -> bool {
        self.validate_input(owner).is_ok()
            && self.session.as_ref().is_some_and(|session| {
                session.terminal().remote_clipboard_read_generation() == query.generation()
            })
    }
    pub fn reply_clipboard_read(
        &mut self,
        owner: &Attachment,
        query: &jterm_engine::clipboard::ReadQuery,
        text: Option<&str>,
    ) -> Result<bool, String> {
        self.validate_input(owner)?;
        self.session
            .as_mut()
            .ok_or("session unavailable")?
            .reply_remote_clipboard_query(query, text)
    }

    pub fn take_clipboard_write(&mut self, owner: &Attachment) -> Result<Option<String>, String> {
        self.validate_input(owner)?;
        Ok(self
            .session
            .as_mut()
            .and_then(Session::take_remote_clipboard_write))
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
            session.enable_inline_graphics(CELL_PIXELS, crate::inline_png::decode);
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
        let epoch =
            self.open_session(close_work::Profile::interactive(integrated), |epoch, id| {
                let mut environment =
                    vec![("TERM_PROGRAM", program), ("TERM_PROGRAM_VERSION", version)];
                environment.extend(
                    extra
                        .iter()
                        .map(|(key, value)| (key.as_str(), value.as_str())),
                );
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

    fn open_shell(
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
        self.open_explicit_command(rows, cols, argv, Some(cwd), pixels, version)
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
        self.open_explicit_command(rows, cols, argv, None, pixels, version)
    }

    fn open_explicit_command(
        &mut self,
        rows: usize,
        cols: usize,
        argv: &[std::ffi::OsString],
        startup_directory: Option<&std::path::Path>,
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
        let cwd = startup_directory.unwrap_or_else(|| {
            // A remote tab has no local project or inherited journal identity.
            // The deploy launcher otherwise prepends unreviewed SSH options
            // from the parent process to those validated by the host editor.
            environment.remove(std::ffi::OsStr::new("JSH_REMOTE_SSH_ARGS"));
            environment.remove(std::ffi::OsStr::new("JSH_SESSION_ID"));
            environment.remove(std::ffi::OsStr::new("OLDPWD"));
            environment.insert("PWD".into(), "/".into());
            std::path::Path::new("/")
        });
        let environment: Vec<_> = environment.into_iter().collect();
        self.open_session(close_work::Profile::Explicit, |_, _| {
            let mut session = Session::spawn_command(rows, cols, argv, Some(cwd), &environment)?;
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
        environment.extend(extra.iter().map(|(key, value)| (key.into(), value.into())));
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
    /// A local launch preference. Apply before history restore and output IO.
    pub fn set_history_row_limit(&mut self, rows: usize) -> Result<(), String> {
        if rows > MAX_PROJECTED_HISTORY_ROWS {
            return Err("Scrollback capacity exceeds the projected history limit.".into());
        }
        self.session
            .as_mut()
            .ok_or("no session")?
            .set_history_row_limit(rows);
        Ok(())
    }

    /// Change terminal defaults through the runtime owner. Normal publication
    /// observes the new paint revision while preserving sync-output/resize holds.
    pub fn set_color_defaults(
        &mut self,
        defaults: Option<jterm_engine::colors::TerminalDefaultColors>,
    ) {
        if let Some(session) = self.session.as_mut() {
            session.set_color_defaults(
                defaults.unwrap_or(jterm_protocol::engine_projection::WIRE_COLOR_DEFAULTS),
            );
        }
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
            session.set_color_defaults(jterm_protocol::engine_projection::WIRE_COLOR_DEFAULTS);
            session.enable_underline_colors();
            session.enable_grapheme_clusters();
            session.enable_pixel_mouse();
            session.enable_native_keyboard_reporting();
            session.enable_history_preserving_resize();
        }
        if self.inline_graphics {
            session.enable_inline_graphics(CELL_PIXELS, crate::inline_png::decode);
        }
        if let Some(policy) = self.hyperlink_policy {
            session.enable_hyperlinks(policy);
        }
        self.record_stable(session.terminal().frame()?);
        self.unpublished_background = false;
        self.epoch = epoch;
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
    ) -> Result<Vec<jterm_engine::command_blocks::CommandBlock>, String> {
        self.check(epoch)?;
        if !self.local_desktop || self.journal_session_id.as_deref() != Some(self.id.as_str()) {
            return Ok(Vec::new());
        }
        Ok(self
            .session
            .as_ref()
            .expect("checked PTY")
            .terminal()
            .completed_command_blocks()
            .into_iter()
            .flatten()
            .filter(|block| block.sequence > after)
            .cloned()
            .collect())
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

    pub fn detach(&mut self, owner: &Attachment) -> Result<(), String> {
        let generation = self.next_detached_generation(owner)?;
        let session = self.session.as_mut().unwrap();
        session.retire_pending_input();
        session.terminal().release_history_viewport();
        self.retire_focus();
        self.generation = generation;
        self.raw.retire_view();
        self.mouse.retire();
        self.input_attached = false;
        self.flight = None;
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
        self.raw.retire_view();
        self.resumed_from = expected.map(|owner| owner.generation);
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
        if self.focus_retiring || self.resize_repaint.is_some() {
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
    /// Independent immutable history snapshot; does not consume or acknowledge a live frame.
    pub fn history(&self, epoch: u32, offset: usize) -> Result<HistorySnapshot, String> {
        self.check(epoch)?;
        let terminal = self.session.as_ref().unwrap().terminal();
        let page = bounded_history_page(terminal, offset)?;
        Ok(HistorySnapshot {
            epoch,
            revision: page.revision.to_string(),
            offset: page.offset,
            total_rows: page.total_rows.min(MAX_HISTORY_OFFSET),
            row_count: Some(page.row_count),
            text: page.text,
        })
    }

    /// Paint and copy one bounded page from the shared primary-history layout.
    pub(crate) fn history_search_for_copy(
        &self,
        epoch: u32,
        id: u32,
        position: u32,
        revision: crate::protocol_v4::Counter,
        start: u32,
        end: u32,
    ) -> Result<String, String> {
        self.check(epoch)?;
        self.history_search
            .as_ref()
            .ok_or("History search selection expired.")?
            .copy_window(
                self.session.as_ref().unwrap().terminal(),
                id,
                position,
                revision.get(),
                start,
                end,
            )
    }

    pub(crate) fn session_terminal_for_history(&self, epoch: u32) -> Result<&Terminal, String> {
        self.check(epoch)?;
        Ok(self.session.as_ref().unwrap().terminal())
    }

    pub fn history_projection(
        &self,
        epoch: u32,
        offset: usize,
        anchor: Option<HistorySource>,
        shift: i32,
    ) -> Result<String, String> {
        self.history_projection_at_version(
            epoch,
            offset,
            anchor,
            shift,
            crate::protocol_v4::IMAGE_VERSION,
        )
    }

    pub fn history_projection_at_version(
        &self,
        epoch: u32,
        offset: usize,
        anchor: Option<HistorySource>,
        shift: i32,
        version: u8,
    ) -> Result<String, String> {
        self.history_projection_at_version_with_compact_offsets(
            epoch, offset, anchor, shift, version, false,
        )
    }

    pub fn history_projection_at_version_with_compact_offsets(
        &self,
        epoch: u32,
        offset: usize,
        anchor: Option<HistorySource>,
        shift: i32,
        version: u8,
        compact_offsets: bool,
    ) -> Result<String, String> {
        let owner = self.attachment(epoch)?;
        let terminal = self.session.as_ref().unwrap().terminal();
        let (layout, first, page) = projected_history_page(terminal, offset, anchor, shift)?;
        crate::semantic_v4::encode_history(
            owner,
            &page,
            crate::semantic_v4::history_columns(&page, layout.columns()),
            page.revision,
            &page.text,
            |row| layout.anchor_at(first + row),
            (version, compact_offsets),
        )
    }

    /// Oldest accessible archive identity after eviction or explicit clear.
    pub fn history_oldest_row(
        &self,
        epoch: u32,
    ) -> Result<Option<crate::protocol_v4::Counter>, String> {
        self.check(epoch)?;
        let session = self.session.as_ref().unwrap();
        let terminal = session.terminal();
        if terminal.alternate_screen_active()
            || (!session.is_drained() && terminal.publication_held())
        {
            return Ok(None);
        }
        Ok(terminal
            .history_extent()
            .start
            .checked_add(1)
            .and_then(crate::protocol_v4::Counter::new))
    }

    pub fn inline_codex_history(&self, epoch: u32) -> Result<bool, String> {
        self.check(epoch)?;
        let session = self.session.as_ref().unwrap();
        Ok(session.terminal().history_rows() != 0 && session.foreground_is_codex())
    }

    pub fn search_history(
        &mut self,
        epoch: u32,
        request: HistorySearchRequest,
        format: SnapshotFormat,
    ) -> Result<HistorySearchResponse, String> {
        self.search_history_with_compact_offsets(epoch, request, format, false)
    }

    pub fn search_history_with_compact_offsets(
        &mut self,
        epoch: u32,
        request: HistorySearchRequest,
        format: SnapshotFormat,
        compact_offsets: bool,
    ) -> Result<HistorySearchResponse, String> {
        self.check(epoch)?;
        request.validate()?;
        let projection = format
            .history_version()
            .map(|version| {
                self.attachment(epoch)
                    .map(|owner| (owner, version, compact_offsets))
            })
            .transpose()?;
        if request.restart {
            if self
                .history_search
                .as_ref()
                .is_some_and(|search| search.id >= request.id)
            {
                return Err("stale history search".into());
            }
            self.history_search = Some(HistorySearch::with_options(
                request.id,
                request.query.clone(),
                request.match_case,
                request.regex,
            )?);
        }
        let search = self
            .history_search
            .as_mut()
            .filter(|search| search.matches(&request))
            .ok_or("start a new history search")?;
        search.navigate(
            self.session.as_ref().unwrap().terminal(),
            epoch,
            projection,
            request.direction,
        )
    }
    pub fn status(&self, epoch: u32) -> Result<SessionStatus, String> {
        self.check(epoch)?;
        let session = self.session.as_ref().unwrap();
        Ok(SessionStatus {
            epoch,
            exited: session.is_exited(),
            drained: session.is_drained(),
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
        self.resumed_from = None;
        Ok(())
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
        self.check(epoch)?;
        self.session.as_mut().unwrap().close()?;
        let cleanup_pending = self.session.as_ref().unwrap().cleanup_pending();
        self.session.take();
        self.id.clear();
        self.first_editor_deadline = None;
        self.input_attached = false;
        self.stable = None;
        self.resize_repaint = None;
        self.mouse = mouse::Mouse::default();
        self.flight = None;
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

pub(crate) fn projected_history_page(
    terminal: &Terminal,
    offset: usize,
    anchor: Option<HistorySource>,
    shift: i32,
) -> Result<
    (
        std::sync::Arc<jterm_engine::history_reflow::HistoryLayout>,
        usize,
        HistoryPage,
    ),
    String,
> {
    if offset > MAX_PROJECTED_HISTORY_ROWS
        || shift.unsigned_abs() as usize > MAX_PROJECTED_HISTORY_ROWS
        || (anchor.is_none() && shift != 0)
    {
        return Err("history page out of bounds".into());
    }
    let anchor = anchor
        .map(|source| {
            let anchor = HistoryAnchor {
                row: source.row.get() - 1,
                column: source.column,
            };
            if !terminal.retains_history_anchor(anchor) {
                return Err("History source expired. Refresh to view retained rows.");
            }
            Ok(anchor)
        })
        .transpose()?;
    let layout = terminal.history_layout_for_viewport()?;
    let start = anchor.map(|anchor| layout.row_at(anchor).saturating_add_signed(shift as isize));
    let mut limit = HISTORY_PAGE_ROWS;
    loop {
        let latest = layout.len().saturating_sub(limit);
        let first = start.map_or_else(|| latest.saturating_sub(offset), |start| start.min(latest));
        if let Some(page) = terminal.projected_history_viewport_page_with_text_limit(
            &layout,
            first,
            limit,
            MAX_HISTORY_SNAPSHOT_BYTES,
        )? {
            return Ok((layout, first, page));
        }
        if limit <= MIN_HISTORY_PAGE_ROWS {
            return Err("history snapshot exceeds its byte limit".into());
        }
        limit /= 2;
    }
}

fn bounded_history_page(terminal: &Terminal, offset: usize) -> Result<HistoryPage, String> {
    if offset > MAX_HISTORY_OFFSET {
        return Err("history page out of bounds".into());
    }
    let rows = terminal.history_rows().min(MAX_HISTORY_OFFSET);
    let mut limit = HISTORY_PAGE_ROWS;
    loop {
        let oldest_offset = rows.saturating_sub(limit);
        if let Some(page) = terminal.history_page_with_text_limit(
            offset.min(oldest_offset),
            limit,
            MAX_HISTORY_SNAPSHOT_BYTES,
        )? {
            return Ok(page);
        }
        if limit <= MIN_HISTORY_PAGE_ROWS {
            return Err("history snapshot exceeds its byte limit".into());
        }
        limit /= 2;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn editor_startup_wait_expires_and_does_not_apply_to_a_plain_shell() {
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_shell(24, 80, false, None, "test")
            .unwrap();
        assert!(bridge.first_editor_deadline.is_none());
        assert!(bridge.first_editor_wait().is_none());
        bridge.first_editor_deadline = Some(Instant::now());
        assert!(bridge.first_editor_wait().is_none());
        assert!(bridge.first_editor_deadline.is_none());
        bridge.first_editor_deadline = Some(Instant::now() + Duration::from_secs(5));
        bridge.key(epoch, "c", false, false, true).unwrap();
        assert!(
            bridge.first_editor_wait().is_none(),
            "prior input ends startup"
        );
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn projected_history_reuses_viewport_rows_until_the_archive_changes() {
        use std::sync::Arc;

        let mut terminal = Terminal::new(2, 20).unwrap();
        for row in 0..150 {
            terminal
                .feed(format!("{row:03} 界\r\n").as_bytes())
                .unwrap();
        }
        let (layout, first, page) = projected_history_page(&terminal, 0, None, 0).unwrap();
        let weak = Arc::downgrade(&layout);
        drop(layout);
        let (older, earlier, overlap) = projected_history_page(&terminal, 1, None, 0).unwrap();
        assert_eq!(earlier + 1, first);
        assert!(Arc::ptr_eq(&weak.upgrade().unwrap(), &older));
        assert!(Arc::ptr_eq(
            &page.row(0).unwrap().cells,
            &overlap.row(1).unwrap().cells
        ));
        let source = older.anchor_at(first).unwrap();
        let anchor = HistorySource {
            row: crate::protocol_v4::Counter::new(source.row + 1).unwrap(),
            column: source.column,
        };

        drop(older);
        terminal.feed(b"new row\r\n").unwrap();
        assert!(
            weak.upgrade().is_none(),
            "append must release the old index"
        );
        let (updated, position, updated_page) =
            projected_history_page(&terminal, 0, Some(anchor), 0).unwrap();
        assert_eq!(updated.anchor_at(position), Some(source));
        assert_eq!(updated_page.total_rows, page.total_rows + 1);
        assert_eq!(updated_page.text, page.text);

        terminal.release_history_viewport();
        let released = Arc::downgrade(&updated);
        drop(updated);
        assert!(released.upgrade().is_none());
    }

    #[test]
    fn projected_history_moves_raster_coordinates_and_rejects_evicted_anchors() {
        let mut terminal = Terminal::new(4, 10).unwrap();
        terminal.enable_inline_graphics((12, 24), |_, _, _| None);
        terminal
            .feed(b"abcdefghijxy\x1b_Ga=T,i=51,f=24,s=1,v=1,c=2,r=1,C=1;/wAA\x1b\\\x1b[4S")
            .unwrap();
        let (layout, first, before) = projected_history_page(&terminal, 0, None, 0).unwrap();
        let origin = layout.anchor_at(first).unwrap();
        let anchor = HistorySource {
            row: crate::protocol_v4::Counter::new(origin.row + 1).unwrap(),
            column: origin.column,
        };
        let (start_col, image, _) = before.inline_images(1).next().unwrap();
        assert_eq!(start_col, 2);
        let id = image.id();
        terminal.resize(4, 8).unwrap();
        let (_, _, after) = projected_history_page(&terminal, 0, Some(anchor), 0).unwrap();
        let (reflowed_col, image, _) = after.inline_images(1).next().unwrap();
        assert_eq!(reflowed_col, 4);
        assert_eq!(image.id(), id);
        assert_eq!(image.raster().unwrap().rgba(), &[255, 0, 0, 255]);
        assert_eq!(before.text, after.text);
        terminal.feed(b"\x1b[3J").unwrap();
        assert_eq!(
            projected_history_page(&terminal, 0, Some(anchor), 0)
                .err()
                .as_deref(),
            Some("History source expired. Refresh to view retained rows.")
        );
    }

    #[test]
    fn dense_unicode_history_respects_the_wire_budget_and_reaches_the_oldest_row() {
        let mut terminal = Terminal::new(2, 256).unwrap();
        terminal.enable_grapheme_clusters();
        let cluster = "e\u{301}\u{302}\u{303}\u{304}\u{305}";
        let body = cluster.repeat(248);
        for row in 0..170 {
            terminal
                .feed(format!("{row:03} {body}\r\n").as_bytes())
                .unwrap();
        }
        let newest = bounded_history_page(&terminal, 0).unwrap();
        assert_eq!(newest.row_count, 32);
        assert!(newest.text.len() <= MAX_HISTORY_SNAPSHOT_BYTES);
        assert!(newest.text.ends_with(&body));
        let (_, _, projected) = projected_history_page(&terminal, 0, None, 0).unwrap();
        assert_eq!(projected.row_count, newest.row_count);
        assert_eq!(projected.text, newest.text);

        let oldest = bounded_history_page(&terminal, MAX_HISTORY_OFFSET).unwrap();
        assert_eq!(oldest.offset + oldest.row_count, oldest.total_rows);
        assert_eq!(
            oldest.text.lines().next(),
            Some(format!("000 {body}").as_str())
        );
    }

    #[test]
    fn prepared_editor_launch_has_its_own_epoch_and_uses_exact_argv() {
        use std::ffi::OsString;
        let cwd = std::env::temp_dir();
        let argv = [
            "/bin/sh",
            "-c",
            "printf '%s' \"$1\"",
            "sh",
            "AETHER PREPARED; EDITOR",
        ]
        .map(OsString::from);
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(4, 32, &argv, &cwd, &[])
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        assert_eq!(owner.epoch, 1);
        let until = std::time::Instant::now() + std::time::Duration::from_secs(3);
        loop {
            let active = bridge.pump_unpublished().unwrap();
            if !active {
                break;
            }
            assert!(std::time::Instant::now() < until);
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let (_, frame) = bridge
            .observe_channel_frame(epoch, None, SnapshotFormat::Channel)
            .unwrap()
            .unwrap();
        let json: serde_json::Value = serde_json::from_str(&frame).unwrap();
        assert_eq!(json["stamp"]["epoch"], "1");
        assert_eq!(json["stamp"]["session"], owner.session);
        let first_row: String = json["rows"][0]["cells"]
            .as_array()
            .unwrap()
            .iter()
            .map(|cell| cell["text"].as_str().unwrap())
            .collect();
        assert!(first_row.starts_with("AETHER PREPARED; EDITOR"));
        bridge.close(epoch).unwrap();
        assert!(bridge
            .open_prepared_editor(4, 32, &argv, &cwd, &[])
            .is_err());
    }

    #[test]
    fn busy_channel_encoder_defers_first_publication_but_drains_the_real_pty() {
        use std::{
            ffi::OsString,
            thread,
            time::{Duration, Instant},
        };

        let argv = ["/bin/sh", "-c", "printf 'OWNED WHILE CHANNEL IS BUSY'"].map(OsString::from);
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(4, 40, &argv, &std::env::temp_dir(), &[])
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        let timeout = Instant::now() + Duration::from_secs(3);
        loop {
            let scheduled = bridge
                .poll_channel_with_version_scheduled(
                    epoch,
                    true,
                    SnapshotFormat::Channel.channel_version().unwrap(),
                    BinaryChannelParts::default(),
                    None,
                )
                .unwrap();
            assert!(scheduled.timed_publication_retry);
            let publication = scheduled.publication;
            assert!(publication.frame.is_none() && publication.retry);
            assert!(!bridge.has_unacknowledged_frame());
            if bridge.session.as_ref().unwrap().is_drained() {
                break;
            }
            assert!(Instant::now() < timeout);
            thread::sleep(Duration::from_millis(10));
        }
        let (_, frame) = loop {
            if let Some(publication) = bridge
                .poll_channel_frame(epoch, true, SnapshotFormat::Channel)
                .unwrap()
            {
                break publication;
            }
            assert!(Instant::now() < timeout, "Channel scratch stayed busy");
            thread::sleep(Duration::from_millis(10));
        };
        let json: serde_json::Value = serde_json::from_str(&frame).unwrap();
        assert_eq!(json["stamp"]["session"], owner.session);
        let line: String = json["rows"][0]["cells"]
            .as_array()
            .unwrap()
            .iter()
            .map(|cell| cell["text"].as_str().unwrap())
            .collect();
        assert!(line.starts_with("OWNED WHILE CHANNEL IS BUSY"));
        assert!(bridge.has_unacknowledged_frame());
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn decoded_frame_pressure_drains_the_real_pty_and_recovers_the_same_attachment() {
        use jterm_engine::retained_bytes::RetainedBytesBudget;
        use std::{
            ffi::OsString,
            sync::Arc,
            thread,
            time::{Duration, Instant},
        };

        let capacity = 1024 * 1024;
        let budget = Arc::new(RetainedBytesBudget::new(capacity));
        let busy = budget.reserve(capacity).unwrap();
        let mut bridge = LiveBridge {
            frame_budget_override: Some(Arc::clone(&budget)),
            ..LiveBridge::local_desktop()
        };
        let argv = ["/bin/sh", "-c", "printf 'AFTER FRAME PRESSURE'"].map(OsString::from);
        let epoch = bridge
            .open_prepared_editor(4, 40, &argv, &std::env::temp_dir(), &[])
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        assert!(bridge.resume(Some(&owner)).is_err());
        assert_eq!(bridge.attachment(epoch).unwrap(), owner);
        let deadline = Instant::now() + Duration::from_secs(3);
        loop {
            let scheduled = bridge
                .poll_encoded_channel_frame_scheduled(
                    epoch,
                    true,
                    SnapshotFormat::Channel,
                    BinaryChannelParts::default(),
                )
                .unwrap();
            assert!(scheduled.publication.frame.is_none());
            assert!(scheduled.publication.retry && scheduled.timed_publication_retry);
            assert!(!bridge.has_unacknowledged_frame());
            if bridge.status(epoch).unwrap().drained {
                break;
            }
            assert!(Instant::now() < deadline, "PTY did not drain");
            thread::sleep(Duration::from_millis(10));
        }
        drop(busy);
        let (revision, frame) = bridge
            .poll_channel_frame(epoch, true, SnapshotFormat::Channel)
            .unwrap()
            .unwrap();
        let frame: serde_json::Value = serde_json::from_str(&frame).unwrap();
        assert_eq!(frame["stamp"]["session"], owner.session);
        let line: String = frame["rows"][0]["cells"]
            .as_array()
            .unwrap()
            .iter()
            .map(|cell| cell["text"].as_str().unwrap())
            .collect();
        assert!(line.starts_with("AFTER FRAME PRESSURE"));
        let published_bytes = budget.usage().retained_bytes;
        assert!(published_bytes > 0);
        bridge
            .acknowledge_publication(epoch, revision.get())
            .unwrap();
        assert_eq!(bridge.attachment(epoch).unwrap(), owner);
        assert_eq!(budget.usage().retained_bytes, published_bytes);
        bridge.close(epoch).unwrap();
        assert_eq!(budget.usage().retained_bytes, 0);
    }

    #[test]
    fn semantic_stream_reconnects_to_the_same_pty_after_lost_delta_and_ack() {
        let mut bridge = LiveBridge::default();
        let epoch = bridge.open(16, 80).unwrap();
        let original = bridge.attachment(epoch).unwrap();
        let Some(Update::Snapshot { frame }) = bridge.poll_update(epoch).unwrap() else {
            panic!("missing initial snapshot");
        };
        bridge.acknowledge(epoch, frame.revision).unwrap();
        write_owned_line(
            &mut bridge,
            epoch,
            b"TOKEN=STILL_RUNNING; stty -echo; printf '\\033[10;1H%s\\r\\n' INITIAL_DELTA\n",
        );

        let mut accepted = frame.revision;
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let unacknowledged = loop {
            assert!(
                std::time::Instant::now() < deadline,
                "visible delta missing"
            );
            match bridge.poll_update(epoch).unwrap() {
                Some(Update::Delta { frame }) => {
                    assert_eq!(frame.base_revision, accepted);
                    assert_eq!(frame.session, original.session);
                    assert!(frame.rows.len() < 16);
                    if frame.rows.iter().any(|row| {
                        row.cells
                            .iter()
                            .map(|cell| cell.text.as_str())
                            .collect::<String>()
                            .trim()
                            == "INITIAL_DELTA"
                    }) {
                        let revision = frame.revision;
                        let delta_len = serde_json::to_vec(&Update::Delta { frame }).unwrap().len();
                        let current = bridge.flight.as_ref().unwrap();
                        let snapshot_len = serde_json::to_vec(&Update::Snapshot {
                            frame: from_engine(current, &original.session, epoch).unwrap(),
                        })
                        .unwrap()
                        .len();
                        assert!(delta_len < snapshot_len);
                        println!(
                            "{{\"delta_bytes\":{delta_len},\"snapshot_bytes\":{snapshot_len}}}"
                        );
                        break revision;
                    }
                    accepted = frame.revision;
                    bridge.acknowledge(epoch, accepted).unwrap();
                }
                Some(Update::Snapshot { frame }) => {
                    accepted = frame.revision;
                    bridge.acknowledge(epoch, accepted).unwrap();
                }
                None => std::thread::sleep(std::time::Duration::from_millis(2)),
            }
        };
        assert!(bridge.poll_update(epoch).unwrap().is_none());

        let resumed = bridge.resume(Some(&original)).unwrap().unwrap();
        assert_eq!(resumed.owner.session, original.session);
        assert_eq!(resumed.owner.epoch, original.epoch);
        assert_ne!(resumed.owner.generation, original.generation);
        assert!(resumed.frame.revision >= unacknowledged);
        let retry = bridge.resume(Some(&original)).unwrap().unwrap();
        assert_eq!(retry.owner, resumed.owner);
        assert_eq!(retry.frame.revision, resumed.frame.revision);
        assert!(bridge.validate_attachment(&original).is_err());
        assert!(bridge.validate_input(&original).is_err());
        bridge.acknowledge(epoch, resumed.frame.revision).unwrap();
        assert!(bridge.resume(Some(&original)).is_err());

        assert_eq!(bridge.validate_input(&resumed.owner).unwrap(), epoch);
        write_owned_line(
            &mut bridge,
            epoch,
            b"printf '\\033[12;1H%s\\r\\n' \"$TOKEN\"\n",
        );
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            assert!(
                std::time::Instant::now() < deadline,
                "shell variable did not survive"
            );
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                bridge.acknowledge(epoch, frame.revision).unwrap();
                if frame.rows.iter().any(|row| {
                    row.iter()
                        .map(|cell| cell.text.as_str())
                        .collect::<String>()
                        .trim()
                        == "STILL_RUNNING"
                }) {
                    break;
                }
            }
            std::thread::sleep(std::time::Duration::from_millis(2));
        }

        bridge.resize(epoch, 12, 72).unwrap();
        let Some(Update::Snapshot { frame }) = bridge.poll_update(epoch).unwrap() else {
            panic!("layout change must send a snapshot");
        };
        assert_eq!((frame.rows.len(), frame.cols), (12, 72));
        bridge.detach(&resumed.owner).unwrap();
        assert!(bridge.validate_attachment(&resumed.owner).is_err());
        let view_only = bridge.resume(None).unwrap().unwrap();
        assert_eq!(view_only.owner.session, original.session);
        assert!(bridge.validate_input(&view_only.owner).is_err());
        assert_eq!(bridge.validate_attachment(&view_only.owner).unwrap(), epoch);
        bridge.close(epoch).unwrap();
    }

    fn write_owned_line(bridge: &mut LiveBridge, epoch: u32, line: &[u8]) {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
        let mut remaining = line;
        while !remaining.is_empty() {
            assert!(
                std::time::Instant::now() < deadline,
                "test PTY write stalled"
            );
            let written = bridge.write(epoch, remaining).unwrap();
            remaining = &remaining[written..];
            if written == 0 {
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
        }
    }
    #[test]
    fn resize_repaint_updates_the_pty_before_publishing_and_caps_the_hold() {
        let start = Instant::now();
        let mut repaint = ResizeRepaint::new(start);
        repaint.extend(start + RESIZE_LIMIT - Duration::from_millis(1));
        assert!(repaint.held(start + RESIZE_LIMIT - Duration::from_millis(1)));
        assert!(!repaint.held(start + RESIZE_LIMIT));

        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge.open(4, 80).unwrap();
        let initial = bridge.recover_frame(epoch).unwrap();
        bridge.acknowledge(epoch, initial.revision).unwrap();
        bridge.resize(epoch, 8, 100).unwrap();
        let live = bridge.session.as_ref().unwrap().terminal().frame().unwrap();
        assert_eq!((live.rows().len(), live.cols()), (8, 100));

        // Use an explicit deadline so scheduler pauses do not change the test.
        bridge.resize_repaint.as_mut().unwrap().quiet_at = Instant::now() + Duration::from_secs(10);
        assert_eq!(
            bridge.current_snapshot().unwrap().stamp().revision,
            u64::from(initial.revision)
        );
        assert!(bridge.poll(epoch).unwrap().is_none());
        bridge.resize_repaint.as_mut().unwrap().quiet_at = Instant::now();

        let repainted = bridge.poll(epoch).unwrap().unwrap();
        assert_eq!((repainted.rows.len(), repainted.cols), (8, 100));
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn clipboard_writes_follow_exact_authorized_owner_and_retire_pending_effects() {
        fn spoofing(ch: char) -> bool {
            ch == '\u{202e}'
        }
        fn emit(bridge: &mut LiveBridge, bytes: &[u8], marker: &str) {
            let session = bridge.session.as_mut().unwrap();
            session.submit_input(bytes.to_vec()).unwrap();
            let deadline = Instant::now() + Duration::from_secs(5);
            while !session.terminal().visible_text().contains(marker) {
                assert!(
                    Instant::now() < deadline,
                    "clipboard fixture did not execute"
                );
                session.drive().unwrap();
                std::thread::sleep(Duration::from_millis(2));
            }
        }
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge.open(12, 100).unwrap();
        bridge.configure_clipboard_write(false, spoofing);
        let frame = bridge.recover_frame(epoch).unwrap();
        bridge.acknowledge(epoch, frame.revision).unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        emit(
            &mut bridge,
            b"printf '\\033]52;c;QkxPQ0tFRA==\\007'; printf 'DENIED_%s\\n' DONE\n",
            "DENIED_DONE",
        );
        assert!(bridge.take_clipboard_write(&owner).unwrap().is_none());
        bridge.configure_clipboard_write(true, spoofing);
        emit(
            &mut bridge,
            b"printf '\\033]52;c;YXBwcm92ZWQg5Lit5paH\\007'; printf 'ALLOWED_%s\\n' DONE\n",
            "ALLOWED_DONE",
        );
        assert_eq!(
            bridge.take_clipboard_write(&owner).unwrap().as_deref(),
            Some("approved 中文")
        );
        assert!(bridge.take_clipboard_write(&owner).unwrap().is_none());
        emit(
            &mut bridge,
            b"printf '\\033]52;c;TEFURQ==\\007'; printf 'PENDING_%s\\n' DONE\n",
            "PENDING_DONE",
        );
        bridge.retire_clipboard_write();
        bridge.configure_clipboard_write(true, spoofing);
        assert!(bridge.take_clipboard_write(&owner).unwrap().is_none());
        bridge.detach(&owner).unwrap();
        assert!(bridge.take_clipboard_write(&owner).is_err());
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn desktop_startup_command_preserves_exact_argv_cwd_and_environment() {
        use std::ffi::OsString;
        let owned = tempfile::tempdir().unwrap();
        let directory = owned.path().join("working directory");
        std::fs::create_dir(&directory).unwrap();
        let report = owned.path().join("report.txt");
        let literal = "literal ; $(never execute) 中文";
        let argv = vec![
            OsString::from("/bin/sh"),
            OsString::from("-c"),
            OsString::from(
                r#"printf '%s\n' "$PWD" "$HOME" "$1" "$TERM_PROGRAM" "$TERM_PROGRAM_VERSION" > "$2"
IFS= read -r release && [ "$release" = release ] || exit 8
exit 7"#,
            ),
            OsString::from("aether-explicit"),
            OsString::from(literal),
            report.clone().into_os_string(),
        ];
        let mut bridge = LiveBridge::local_desktop();
        assert!(bridge
            .open_desktop_command(
                8,
                80,
                &["/nonexistent/aether-command".into()],
                &directory,
                None,
                "test"
            )
            .is_err());
        let epoch = bridge
            .open_desktop_command(8, 80, &argv, &directory, None, "test")
            .unwrap();
        assert_eq!(epoch, 1);
        let session = bridge.session.as_mut().unwrap();
        // Keep the child running until its PID has been observed.
        let pid = session.child_pid().unwrap();
        assert!(pid > 0);
        assert_eq!(session.write(b"release\n").unwrap(), b"release\n".len());
        let deadline = Instant::now() + Duration::from_secs(5);
        while !session.is_drained() {
            assert!(Instant::now() < deadline, "startup command did not finish");
            session.drive().unwrap();
            std::thread::sleep(Duration::from_millis(2));
        }
        assert_eq!(session.exit_code(), Some(7));
        let lines = std::fs::read_to_string(&report).unwrap();
        assert_eq!(
            lines.lines().collect::<Vec<_>>(),
            vec![
                directory.to_str().unwrap(),
                &std::env::var("HOME").unwrap(),
                literal,
                "aether",
                "test"
            ]
        );
        bridge.close(epoch).unwrap();
        assert!(bridge
            .open_desktop_command(8, 80, &argv, &directory, None, "test")
            .is_err());
    }

    #[test]
    fn remote_launcher_uses_the_next_tab_epoch_without_local_shell_integration() {
        let mut bridge = LiveBridge::local_desktop_after(7);
        // A local stand-in emits plausible remote cwd and command markers.
        let argv = [
            "/bin/sh",
            "-c",
            r#"printf '\033]7;file://localhost/remote\007\033]133;A\007$ \033]133;B\007\033]133;C;id=fake;command=remote\007\033]133;D;0;id=fake\007\n'
printf 'REMOTE:%s:%s:%s:%s\n' "$PWD" "$JSH_SESSION_ID" "$1" "$TERM_PROGRAM"
IFS= read -r reply"#,
            "fixture",
            "literal ; argument",
        ].map(std::ffi::OsString::from);
        assert!(bridge
            .open_desktop_command(8, 80, &argv, std::path::Path::new("/"), None, "test")
            .is_err());
        let epoch = bridge
            .open_remote_command(8, 80, &argv, None, "test")
            .unwrap();
        assert_eq!(epoch, 8);
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            bridge.pump_attached_io(epoch).unwrap();
            if bridge
                .session
                .as_ref()
                .unwrap()
                .terminal()
                .visible_text()
                .contains("REMOTE:/::literal ; argument:aether")
            {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "remote fixture did not report its launch"
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        let owner = bridge.attachment(epoch).unwrap();
        assert_eq!(
            bridge.close_work(&owner).unwrap().reason,
            "explicit_command"
        );
        assert_eq!(
            bridge.observed_shell_directory(epoch).unwrap().as_deref(),
            Some(std::path::Path::new("/"))
        );
        assert!(!bridge.status(epoch).unwrap().command_blocks_enabled);
        assert!(bridge.command_activity(epoch).unwrap().prompt.is_none());
        assert!(bridge
            .journal_completed_commands(epoch, 0)
            .unwrap()
            .is_empty());
        let (_, frame) = bridge
            .poll_channel_frame(epoch, true, SnapshotFormat::Channel)
            .unwrap()
            .unwrap();
        let wire: serde_json::Value = serde_json::from_str(&frame).unwrap();
        assert_eq!(wire["stamp"]["epoch"], "8");
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn local_alternate_scroll_wheel_uses_current_key_modes_and_painted_stamp() {
        use std::{ffi::OsString, path::Path};
        let argv = [
            "/usr/bin/python3",
            "-c",
            r#"
import os,tty
tty.setraw(0)
def expect(want):
 got=b''
 while len(got)<len(want): got+=os.read(0,len(want)-len(got))
 assert got==want,got
os.write(1,b'\x1b[?1049h\x1b[?1007hALT')
expect(b'\x1b[A\x1b[B')
os.write(1,b'\x1b[?1hMODE')
expect(b'\x1bOA')
os.write(1,b'\x1b[?1007lOFF')
expect(b'!')
os.write(1,b'\x1b[?1007h\x1b[?1002;1006hTRACK')
expect(b'\x1b[<64;3;2M')
os.write(1,b'\x1b[?1002;1006l\x1b[?1049lPRIMARY')
expect(b'.')
"#,
        ]
        .map(OsString::from);
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(4, 40, &argv, Path::new("/"), &[])
            .unwrap();
        let wait = |bridge: &mut LiveBridge, marker: &str| {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                bridge.pump_unpublished().unwrap();
                let frame = bridge.recover_frame(epoch).unwrap();
                bridge.acknowledge(epoch, frame.revision).unwrap();
                if bridge
                    .session
                    .as_ref()
                    .unwrap()
                    .terminal()
                    .visible_text()
                    .contains(marker)
                {
                    break;
                }
                assert!(Instant::now() < deadline, "missing {marker}");
                std::thread::sleep(Duration::from_millis(2));
            }
        };
        let report = |view: &serde_json::Value, kind: &str, button: Option<&str>| {
            serde_json::from_value::<MouseReport>(serde_json::json!({"layout":view["layout"],"revision":view["revision"],"generation":view["generation"],"row":1,"col":2,"kind":kind,"button":button,"alt":false,"ctrl":false})).unwrap()
        };
        wait(&mut bridge, "ALT");
        assert!(bridge.mouse_view(epoch).unwrap().is_none());
        let view =
            serde_json::to_value(bridge.alternate_scroll_view(epoch).unwrap().unwrap()).unwrap();
        assert_eq!(view.as_object().unwrap().len(), 3);
        assert!(!bridge
            .mouse(epoch, report(&view, "press", Some("left")))
            .unwrap());
        assert!(bridge
            .mouse(epoch, report(&view, "wheel_up", None))
            .unwrap());
        assert!(bridge
            .mouse(epoch, report(&view, "wheel_down", None))
            .unwrap());
        wait(&mut bridge, "MODE");
        assert!(!bridge
            .mouse(epoch, report(&view, "wheel_up", None))
            .unwrap());
        let current =
            serde_json::to_value(bridge.alternate_scroll_view(epoch).unwrap().unwrap()).unwrap();
        assert_ne!(view["generation"], current["generation"]);
        assert!(bridge
            .mouse(epoch, report(&current, "wheel_up", None))
            .unwrap());
        wait(&mut bridge, "OFF");
        assert!(bridge.alternate_scroll_view(epoch).unwrap().is_none());
        assert!(!bridge
            .mouse(epoch, report(&current, "wheel_up", None))
            .unwrap());
        bridge.text(epoch, "!").unwrap();
        wait(&mut bridge, "TRACK");
        assert!(bridge.alternate_scroll_view(epoch).unwrap().is_none());
        let mouse = serde_json::to_value(bridge.mouse_view(epoch).unwrap().unwrap()).unwrap();
        assert!(bridge
            .mouse(epoch, report(&mouse, "wheel_up", None))
            .unwrap());
        wait(&mut bridge, "PRIMARY");
        assert!(bridge.alternate_scroll_view(epoch).unwrap().is_none());
        assert!(!bridge
            .mouse(epoch, report(&view, "wheel_up", None))
            .unwrap());
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn local_mouse_uses_the_published_surface_and_delivers_real_pty_reports() {
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge.open(6, 100).unwrap();
        let command = b"stty -echo -icanon min 1 time 0; printf '\\033[?1002;1006h'; od -An -v -w18 -tx1 -N18\n";
        write_owned_line(&mut bridge, epoch, command);
        let deadline = Instant::now() + Duration::from_secs(4);
        let view = loop {
            assert!(Instant::now() < deadline, "mouse mode never appeared");
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                bridge.acknowledge(epoch, frame.revision).unwrap();
            }
            if let Some(view) = bridge.mouse_view(epoch).unwrap() {
                break serde_json::to_value(view).unwrap();
            }
            std::thread::sleep(Duration::from_millis(2));
        };
        assert_eq!(view["tracking"], "drag");
        let report = |kind: &str, layout: &serde_json::Value, generation: u64| {
            serde_json::from_value::<MouseReport>(serde_json::json!({
                "layout": layout, "revision": view["revision"], "generation": generation,
                "row": 1, "col": 2, "kind": kind, "button": "left", "alt": false, "ctrl": false,
            }))
            .unwrap()
        };
        let generation = view["generation"].as_u64().unwrap();
        assert!(!bridge
            .mouse(epoch, report("press", &view["layout"], generation + 1))
            .unwrap());
        assert!(!bridge
            .mouse(epoch, report("release", &view["layout"], generation))
            .unwrap());
        assert!(bridge
            .mouse(epoch, report("press", &view["layout"], generation))
            .unwrap());
        assert!(bridge
            .mouse(epoch, report("release", &view["layout"], generation))
            .unwrap());

        let expected = "1b 5b 3c 30 3b 33 3b 32 4d 1b 5b 3c 30 3b 33 3b 32 6d";
        loop {
            assert!(
                Instant::now() < deadline,
                "mouse reports did not reach the real PTY"
            );
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                bridge.acknowledge(epoch, frame.revision).unwrap();
                if frame.rows.iter().any(|row| {
                    row.iter()
                        .map(|cell| cell.text.as_str())
                        .collect::<String>()
                        .contains(expected)
                }) {
                    break;
                }
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        bridge.resize(epoch, 8, 100).unwrap();
        assert!(!bridge
            .mouse(epoch, report("press", &view["layout"], generation))
            .unwrap());
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn pixel_mouse_validates_positions_and_retires_a_held_button_on_pixel_resize() {
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_with_window_pixels(
                6,
                128,
                false,
                Some(ViewportPixels {
                    width: 1536,
                    height: 144,
                }),
            )
            .unwrap();
        let expected_bytes = b"\x1b[<0;1;1M\x1b[<0;3072;288M\x1b[<0;3072;288m";
        let command = format!(
            "stty -echo -icanon min 1 time 0; printf '\\033[?1002;1016h'; od -An -v -w{0} -tx1 -N{0}\n",
            expected_bytes.len()
        );
        write_owned_line(&mut bridge, epoch, command.as_bytes());
        let deadline = Instant::now() + Duration::from_secs(4);
        let poll_view = |bridge: &mut LiveBridge| loop {
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                bridge.acknowledge(epoch, frame.revision).unwrap();
            }
            if let Some(view) = bridge.mouse_view(epoch).unwrap() {
                break serde_json::to_value(view).unwrap();
            }
            assert!(Instant::now() < deadline, "missing pixel mouse view");
            std::thread::sleep(Duration::from_millis(2));
        };
        let before = poll_view(&mut bridge);
        assert_eq!(
            before["pixels"],
            serde_json::json!({"width":1536,"height":144})
        );
        let report = |view: &serde_json::Value, kind: &str, position: serde_json::Value| {
            serde_json::from_value::<MouseReport>(serde_json::json!({
                "layout": view["layout"], "revision": view["revision"], "generation": view["generation"],
                "row": 0, "col": 0, "kind": kind, "button": "left", "alt": false, "ctrl": false,
                "pixels": position,
            }))
            .unwrap()
        };
        let origin = serde_json::json!({"x":0,"y":0});
        assert!(!bridge
            .mouse(epoch, report(&before, "press", serde_json::Value::Null))
            .unwrap());
        assert!(!bridge
            .mouse(
                epoch,
                report(&before, "press", serde_json::json!({"x":1536,"y":0}))
            )
            .unwrap());
        assert!(bridge
            .mouse(epoch, report(&before, "press", origin.clone()))
            .unwrap());
        bridge
            .set_window_pixels(
                epoch,
                before["layout"].as_str().unwrap().parse().unwrap(),
                6,
                128,
                ViewportPixels {
                    width: 3072,
                    height: 288,
                },
            )
            .unwrap();
        let after = poll_view(&mut bridge);
        assert_eq!(after["layout"], before["layout"]);
        assert_ne!(after["generation"], before["generation"]);
        assert_eq!(
            after["pixels"],
            serde_json::json!({"width":3072,"height":288})
        );
        assert!(!bridge
            .mouse(epoch, report(&before, "release", origin))
            .unwrap());
        let corner = serde_json::json!({"x":3071,"y":287});
        assert!(bridge
            .mouse(epoch, report(&after, "press", corner.clone()))
            .unwrap());
        assert!(bridge
            .mouse(epoch, report(&after, "release", corner))
            .unwrap());
        let expected = expected_bytes
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect::<Vec<_>>()
            .join(" ");
        loop {
            assert!(
                Instant::now() < deadline,
                "missing pointer reports from the PTY"
            );
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                bridge.acknowledge(epoch, frame.revision).unwrap();
            }
            if bridge
                .session
                .as_ref()
                .unwrap()
                .terminal()
                .visible_text()
                .contains(&expected)
            {
                break;
            }
            std::thread::sleep(Duration::from_millis(2));
        }
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn x10_clicks_reach_the_pty_without_a_held_button() {
        use std::{ffi::OsString, path::Path};

        let child = r#"
import os, tty
tty.setraw(0)
def expect(expected):
    got = b''
    while len(got) < len(expected):
        chunk = os.read(0, len(expected) - len(got))
        assert chunk
        got += chunk
    assert got == expected, got
os.write(1, b'\x1b[?9hREADY')
expect(b'\x1b[M\x20\x23\x22\x1b[M\x22\x23\x22')
os.write(1, b'\x1b[?1000;1006h\rNORMAL')
expect(b'\x1b[<16;3;2M\x1b[<16;3;2m')
# Reenable X10 after clearing normal mouse tracking.
os.write(1, b'\x1b[?1000l\x1b[?9h\rX10 AGAIN')
expect(b'\x1b[<1;3;2M')
"#;
        let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(4, 24, &argv, Path::new("/"), &[])
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let poll_view = |bridge: &mut LiveBridge, marker: &str| loop {
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                bridge.acknowledge(epoch, frame.revision).unwrap();
            }
            if bridge
                .session
                .as_ref()
                .unwrap()
                .terminal()
                .visible_text()
                .contains(marker)
            {
                if let Some(view) = bridge.mouse_view(epoch).unwrap() {
                    break serde_json::to_value(view).unwrap();
                }
            }
            assert!(
                Instant::now() < deadline,
                "mouse view did not reach {marker}"
            );
            std::thread::sleep(Duration::from_millis(1));
        };
        let send = |bridge: &mut LiveBridge,
                    view: &serde_json::Value,
                    kind: &str,
                    button: Option<&str>| {
            let report = serde_json::from_value::<MouseReport>(serde_json::json!({
                "layout": view["layout"], "revision": view["revision"], "generation": view["generation"],
                "row": 1, "col": 2, "kind": kind, "button": button, "alt": false, "ctrl": true,
            })).unwrap();
            bridge.mouse(epoch, report).unwrap()
        };
        let initial = poll_view(&mut bridge, "READY");
        assert_eq!(initial["tracking"], "press_only");
        assert!(send(&mut bridge, &initial, "press", Some("left")));
        assert!(!send(&mut bridge, &initial, "release", Some("left")));
        assert!(!send(&mut bridge, &initial, "motion", None));
        assert!(!send(&mut bridge, &initial, "wheel_down", None));
        assert!(send(&mut bridge, &initial, "press", Some("right")));

        let normal = poll_view(&mut bridge, "NORMAL");
        assert_eq!(normal["tracking"], "button");
        assert_ne!(normal["generation"], initial["generation"]);
        assert!(send(&mut bridge, &normal, "press", Some("left")));
        assert!(send(&mut bridge, &normal, "release", Some("left")));

        let restored = poll_view(&mut bridge, "X10 AGAIN");
        assert_eq!(restored["tracking"], "press_only");
        assert_ne!(restored["generation"], normal["generation"]);
        assert!(send(&mut bridge, &restored, "press", Some("middle")));
        while bridge.pump_attached_io(epoch).unwrap() {
            assert!(Instant::now() < deadline, "X10 round trip did not finish");
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(bridge.session.as_ref().unwrap().exit_code(), Some(0));
    }

    #[test]
    fn held_mouse_release_reaches_pty_and_mode_round_trip_retires_old_gesture() {
        use std::{ffi::OsString, path::Path};

        let child = r#"
import os, tty
tty.setraw(0)
def expect(expected):
    got = b''
    while len(got) < len(expected):
        chunk = os.read(0, len(expected) - len(got))
        assert chunk
        got += chunk
    assert got == expected, got
press = b'\x1b[<0;3;2M'
release = b'\x1b[<0;3;2m'
os.write(1, b'\x1b[?1002;1006hREADY')
expect(press)
os.write(1, b'\rNEWER')
expect(b'!')
os.write(1, b'\x1b[?2026h')
expect(release)
os.write(1, b'\x1b[?2026l\rAFTER')
expect(press)
os.write(1, b'\x1b[?1006l\x1b[?1006h')
expect(press)
expect(release)
"#;
        let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(4, 24, &argv, Path::new("/"), &[])
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        let report = |view: &serde_json::Value, kind: &str, button: &str| {
            serde_json::from_value::<MouseReport>(serde_json::json!({
                "layout": view["layout"], "revision": view["revision"], "generation": view["generation"],
                "row": 1, "col": 2, "kind": kind, "button": button, "alt": false, "ctrl": false,
            }))
            .unwrap()
        };
        let poll_view = |bridge: &mut LiveBridge, marker: &str| loop {
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                bridge.acknowledge(epoch, frame.revision).unwrap();
            }
            if bridge
                .session
                .as_ref()
                .unwrap()
                .terminal()
                .visible_text()
                .contains(marker)
            {
                if let Some(view) = bridge.mouse_view(epoch).unwrap() {
                    break serde_json::to_value(view).unwrap();
                }
            }
            assert!(
                Instant::now() < deadline,
                "mouse view did not reach {marker}"
            );
            std::thread::sleep(Duration::from_millis(1));
        };

        let pressed = poll_view(&mut bridge, "READY");
        assert!(bridge
            .mouse(epoch, report(&pressed, "press", "left"))
            .unwrap());
        let newer = poll_view(&mut bridge, "NEWER");
        assert_ne!(pressed["revision"], newer["revision"]);
        bridge
            .session
            .as_mut()
            .unwrap()
            .submit_input(vec![b'!'])
            .unwrap();
        while !bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .publication_held()
        {
            bridge.pump_attached_io(epoch).unwrap();
            assert!(
                Instant::now() < deadline,
                "missing synchronized output hold"
            );
            std::thread::sleep(Duration::from_millis(1));
        }
        assert!(bridge.mouse_view(epoch).unwrap().is_none());
        assert!(!bridge
            .mouse(epoch, report(&newer, "motion", "left"))
            .unwrap());
        assert!(!bridge
            .mouse(epoch, report(&pressed, "release", "right"))
            .unwrap());
        assert!(bridge
            .mouse(epoch, report(&pressed, "release", "left"))
            .unwrap());

        let after = poll_view(&mut bridge, "AFTER");
        assert!(bridge
            .mouse(epoch, report(&after, "press", "left"))
            .unwrap());
        let next = loop {
            let view = poll_view(&mut bridge, "AFTER");
            if view["generation"] != after["generation"] {
                break view;
            }
            assert!(Instant::now() < deadline, "missing in-batch mode change");
            std::thread::sleep(Duration::from_millis(1));
        };
        assert_eq!(after["revision"], next["revision"]);
        assert_eq!(after["tracking"], next["tracking"]);
        assert!(!bridge
            .mouse(epoch, report(&after, "release", "left"))
            .unwrap());
        assert!(bridge.mouse(epoch, report(&next, "press", "left")).unwrap());
        assert!(bridge
            .mouse(epoch, report(&next, "release", "left"))
            .unwrap());
        while bridge.pump_attached_io(epoch).unwrap() {
            assert!(Instant::now() < deadline, "mouse round trip did not finish");
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(bridge.session.as_ref().unwrap().exit_code(), Some(0));
    }

    #[test]
    fn local_focus_reports_follow_live_modes_and_the_attachment_lease() {
        use std::{ffi::OsString, path::Path};
        let child = r#"
import os, tty
tty.setraw(0)
def expect(want):
    got = b''
    while len(got) < len(want):
        got += os.read(0, len(want) - len(got))
    assert got == want, got
os.write(1, b'\x1b[?1004hREADY')
expect(b'\x1b[I\x1b[O')
os.write(1, b'\x1b[?1004lDISABLED')
expect(b'!')
os.write(1, b'\x1b[?1004hENABLED')
expect(b'\x1b[I')
os.write(1, b'DONE')
expect(b'\x1b[O')
os.write(1, b'RECOVERED')
expect(b'\x1b[I')
os.write(1, b'REFOCUSED')
expect(b'\x1b[O')
os.write(1, b'RETIRED')
"#;
        let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(4, 80, &argv, Path::new("/"), &[])
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        let wait = |bridge: &mut LiveBridge, marker: &str| {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                bridge.pump_unpublished().unwrap();
                if bridge
                    .session
                    .as_ref()
                    .unwrap()
                    .terminal()
                    .visible_text()
                    .contains(marker)
                {
                    break;
                }
                assert!(Instant::now() < deadline, "missing {marker}");
                std::thread::sleep(Duration::from_millis(2));
            }
        };
        wait(&mut bridge, "READY");
        let snapshot = bridge.recover_frame(epoch).unwrap();
        bridge.acknowledge(epoch, snapshot.revision).unwrap();
        bridge
            .raw
            .write(owner.clone(), b"raw".to_vec(), |_| Ok(0))
            .unwrap();
        assert!(bridge.focus(epoch, true).unwrap_err().contains("raw input"));
        bridge.raw = RawSuffix::default();
        assert!(bridge.focus(epoch, true).unwrap());
        assert!(!bridge.focus(epoch, true).unwrap());
        assert!(bridge.focus(epoch, false).unwrap());
        wait(&mut bridge, "DISABLED");
        assert!(!bridge.focus(epoch, true).unwrap());
        assert!(!bridge.focus(epoch, false).unwrap());
        bridge.text(epoch, "!").unwrap();
        wait(&mut bridge, "ENABLED");
        assert!(bridge.focus(epoch, true).unwrap());
        wait(&mut bridge, "DONE");
        // Focus drains must leave the child output available for publication.
        let frame = bridge.recover_frame(epoch).unwrap();
        assert!(frame.rows.iter().flatten().any(|cell| cell.text == "D"));
        let resumed = bridge.resume(Some(&owner)).unwrap().unwrap();
        assert!(bridge.validate_logical_input(&owner).is_err());
        wait(&mut bridge, "RECOVERED");
        bridge.acknowledge(epoch, resumed.frame.revision).unwrap();
        assert!(bridge.focus(epoch, true).unwrap());
        wait(&mut bridge, "REFOCUSED");
        bridge.detach(&resumed.owner).unwrap();
        assert!(bridge.validate_logical_input(&owner).is_err());
        assert!(bridge.focus(epoch, false).is_err());
        wait(&mut bridge, "RETIRED");
        bridge.close(epoch).unwrap();
        assert!(bridge.focus(epoch, true).is_err());
    }

    #[test]
    fn local_osc_colors_reach_pty_channel_history_and_held_recovery() {
        use crate::protocol_v4::{HistoryView, Update as ChannelUpdate};
        use std::{ffi::OsString, path::Path};

        let child = r#"
import os, tty
tty.setraw(0)
def expect(expected):
    got = b''
    while len(got) < len(expected):
        chunk = os.read(0, len(expected) - len(got))
        assert chunk
        got += chunk
    assert got == expected, got
os.write(1, b'\x1b[31mH\x1b[0m' + b'\r\n' * 4 + b'\x1b[H\x1b[31;4:2;58:5:1mA\x1b[0mB')
expect(b'!')
os.write(1, b'\x1b]10;#112233;#445566;#778899\x07\x1b]4;1;#abcdef\x07\x1b]10;?;?;?\x07')
expect(b'\x1b]10;rgb:1111/2222/3333\x07\x1b]11;rgb:4444/5555/6666\x07\x1b]12;rgb:7777/8888/9999\x07')
expect(b'+')
os.write(1, b'\x1b[?2026h\x1b]112\x07')
expect(b'-')
os.write(1, b'\x1b[?2026l')
"#;
        let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(4, 24, &argv, Path::new("/"), &[])
            .unwrap();
        let format = SnapshotFormat::ChannelImages;
        let deadline = Instant::now() + Duration::from_secs(5);
        let poll = |bridge: &mut LiveBridge| loop {
            if let Some((revision, json)) = bridge.poll_channel_frame(epoch, false, format).unwrap()
            {
                bridge.acknowledge(epoch, revision.get() as u32).unwrap();
                break serde_json::from_str::<ChannelUpdate>(&json).unwrap();
            }
            assert!(Instant::now() < deadline, "missing terminal Channel update");
            std::thread::sleep(Duration::from_millis(1));
        };
        while !bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .visible_text()
            .contains("AB")
        {
            poll(&mut bridge);
        }
        let initial = bridge.current_snapshot().unwrap();
        assert_eq!(
            initial.paint_colors().unwrap().effective_background(),
            (0x11, 0x18, 0x20)
        );
        bridge
            .session
            .as_mut()
            .unwrap()
            .submit_input(vec![b'!'])
            .unwrap();
        let (stamp, rows) = loop {
            let update = poll(&mut bridge);
            if let ChannelUpdate::Snapshot { stamp, rows, .. } = update {
                if stamp.cursor_color == Some((0x77, 0x88, 0x99).into()) {
                    break (stamp, rows);
                }
            }
        };
        assert_eq!(rows[0].cells[0].text, "A");
        assert_eq!(rows[0].cells[0].foreground, "#abcdef");
        assert_eq!(rows[0].cells[0].underline_color.as_deref(), Some("#abcdef"));
        assert_eq!(rows[0].cells[1].foreground, "#112233");
        assert_eq!(rows[0].cells[1].background, "#445566");
        let history: HistoryView =
            serde_json::from_str(&bridge.history_projection(epoch, 0, None, 0).unwrap()).unwrap();
        assert_eq!(history.default_background, Some((0x44, 0x55, 0x66).into()));
        assert_eq!(history.rows[0].paint.cells[0].text, "H");
        assert_eq!(history.rows[0].paint.cells[0].foreground, "#abcdef");

        bridge
            .session
            .as_mut()
            .unwrap()
            .submit_input(vec![b'+'])
            .unwrap();
        while !bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .publication_held()
        {
            bridge.pump_attached_io(epoch).unwrap();
            assert!(
                Instant::now() < deadline,
                "application never entered synchronized output"
            );
            std::thread::sleep(Duration::from_millis(1));
        }
        let held = bridge
            .observe_channel_frame(epoch, None, format)
            .unwrap()
            .unwrap();
        assert_eq!(held.0, stamp.revision);
        let ChannelUpdate::Snapshot {
            stamp: held_stamp, ..
        } = serde_json::from_str(&held.1).unwrap()
        else {
            panic!("read-only recovery must return a snapshot");
        };
        assert_eq!(held_stamp.cursor_color, Some((0x77, 0x88, 0x99).into()));
        bridge
            .session
            .as_mut()
            .unwrap()
            .submit_input(vec![b'-'])
            .unwrap();
        let ChannelUpdate::Delta {
            stamp: next, rows, ..
        } = poll(&mut bridge)
        else {
            panic!("cursor-only reset must keep the accepted rows");
        };
        assert_eq!(next.cursor_color, Some((0x9a, 0xc6, 0xff).into()));
        assert!(rows.is_empty());
        while bridge.pump_attached_io(epoch).unwrap() {
            assert!(Instant::now() < deadline, "color round trip did not finish");
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(bridge.session.as_ref().unwrap().exit_code(), Some(0));
    }

    #[test]
    fn local_theme_changes_authoritative_palette_and_preserves_osc_overrides() {
        use std::{
            ffi::OsString,
            path::Path,
            time::{Duration, Instant},
        };
        let child =
            "import os,time; os.write(1,b'\\x1b]4;1;#abcdef\\x07THEME_READY'); time.sleep(2)";
        let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(4, 24, &argv, Path::new("/"), &[])
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(2);
        while !bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .visible_text()
            .contains("THEME_READY")
        {
            bridge.pump_attached_io(epoch).unwrap();
            assert!(Instant::now() < deadline);
            std::thread::sleep(Duration::from_millis(1));
        }
        let before = bridge.session.as_ref().unwrap().terminal().frame().unwrap();
        let defaults = jterm_engine::colors::TerminalDefaultColors {
            foreground: (1, 2, 3),
            background: (4, 5, 6),
            cursor: (7, 8, 9),
            ansi: [(10, 11, 12); 16],
        };
        bridge.set_color_defaults(Some(defaults));
        let after = bridge.session.as_ref().unwrap().terminal().frame().unwrap();
        assert!(after.stamp().revision > before.stamp().revision);
        let colors = after.paint_colors().unwrap();
        assert_eq!(colors.effective_foreground(), (1, 2, 3));
        assert_eq!(colors.effective_background(), (4, 5, 6));
        assert_eq!(colors.palette_color(1), (0xab, 0xcd, 0xef));
        assert_eq!(colors.palette_color(2), (10, 11, 12));
        bridge.set_color_defaults(None);
        let reset = bridge.session.as_ref().unwrap().terminal().frame().unwrap();
        assert_eq!(
            reset.paint_colors().unwrap().effective_background(),
            (0x11, 0x18, 0x20)
        );
        assert_eq!(
            reset.paint_colors().unwrap().palette_color(1),
            (0xab, 0xcd, 0xef)
        );
        bridge.close(epoch).unwrap();
    }

    #[test]
    fn real_pty_completed_cycle_publishes_before_next_hold_timeout() {
        use std::time::{Duration, Instant};
        let mut bridge = LiveBridge::default();
        let epoch = bridge.open(4, 80).unwrap();
        let first = bridge.poll(epoch).unwrap().unwrap();
        bridge.acknowledge(epoch, first.revision).unwrap();
        let command=b"stty -echo; printf '\\033[2J\\033[H\\033[?2026h\\101\\033[?2026l\\033[?2026h\\102'; read release; exit\n";
        write_owned_line(&mut bridge, epoch, command);
        let deadline = Instant::now() + Duration::from_secs(3);
        let complete = loop {
            assert!(Instant::now() < deadline);
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                if bridge
                    .session
                    .as_ref()
                    .unwrap()
                    .terminal()
                    .publication_held()
                {
                    break frame;
                }
                bridge.acknowledge(epoch, frame.revision).unwrap();
            }
            std::thread::sleep(Duration::from_millis(1));
        };
        assert_eq!(complete.rows[0][0].text, "A");
        assert_eq!(complete.rows[0][1].text, " ");
        assert!(bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .visible_text()
            .contains("AB"));
        assert!(bridge.poll(epoch).unwrap().is_none());
        let recovered = bridge.recover_frame(epoch).unwrap();
        assert_eq!(complete.revision, recovered.revision);
        bridge.acknowledge(epoch, recovered.revision).unwrap();
        let live = loop {
            assert!(Instant::now() < deadline);
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                break frame;
            }
            std::thread::sleep(Duration::from_millis(1));
        };
        assert!(live.revision > complete.revision);
        assert_eq!(live.rows[0][1].text, "B");
        assert!(bridge.acknowledge(epoch, complete.revision).is_err());
        bridge.acknowledge(epoch, live.revision).unwrap();
        bridge.close(epoch).unwrap();
    }
    #[test]
    fn real_pty_sync_holds_publication_but_drains_and_recovers_stable() {
        use std::time::{Duration, Instant};
        let mut bridge = LiveBridge::default();
        let epoch = bridge.open(8, 64).unwrap();
        let first = bridge.poll(epoch).unwrap().unwrap();
        bridge.acknowledge(epoch, first.revision).unwrap();
        let command =
            b"stty -echo; printf '\\033[?2026h\\123\\131\\116\\103\\137\\120\\101\\122\\124'; read release; printf '\\123\\131\\116\\103\\137\\105\\116\\104\\033[?2026l'; exit\n";
        write_owned_line(&mut bridge, epoch, command);
        let deadline = Instant::now() + Duration::from_secs(3);
        while !bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .publication_held()
        {
            assert!(Instant::now() < deadline);
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                bridge.acknowledge(epoch, frame.revision).unwrap();
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        assert!(bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .visible_text()
            .contains("SYNC_PART"));
        let stable = bridge.stable.as_ref().unwrap().stamp().revision as u32;
        assert!(bridge.poll(epoch).unwrap().is_none());
        let recovered = bridge.recover_frame(epoch).unwrap();
        assert_eq!(recovered.revision, stable);
        assert!(!recovered.rows.iter().any(|r| r
            .iter()
            .map(|c| c.text.as_str())
            .collect::<String>()
            .contains("SYNC_PART")));
        bridge.acknowledge(epoch, recovered.revision).unwrap();
        assert!(bridge.recover_frame(epoch + 1).is_err());
        write_owned_line(&mut bridge, epoch, b"done\n");
        let mut released = false;
        while !bridge.status(epoch).unwrap().drained {
            assert!(Instant::now() < deadline);
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                released |= frame.rows.iter().any(|r| {
                    r.iter()
                        .map(|c| c.text.as_str())
                        .collect::<String>()
                        .contains("SYNC_PARTSYNC_END")
                });
                bridge.acknowledge(epoch, frame.revision).unwrap();
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        assert!(released);
        bridge.close(epoch).unwrap();
    }
    #[test]
    fn real_pty_pressure_lost_ack_and_full_recovery() {
        use std::time::{Duration, Instant};
        let mut bridge = LiveBridge::default();
        let epoch = bridge.open(8, 64).unwrap();
        let first = bridge.poll(epoch).unwrap().unwrap();
        let command = b"i=0; while [ $i -lt 1400 ]; do printf 'PRESSURE_%s\\n' \"$i\"; i=$((i+1)); done; printf 'FINAL_SENTINEL\\n'; exit\n";
        let mut at = 0;
        let deadline = Instant::now() + Duration::from_secs(15);
        while !bridge.status(epoch).unwrap().drained {
            assert!(Instant::now() < deadline, "PTY did not drain");
            if at < command.len() {
                at += bridge.write(epoch, &command[at..]).unwrap();
            }
            // Withheld ACK never stops bounded PTY draining or allocates queued frames.
            assert!(bridge.poll(epoch).unwrap().is_none());
            std::thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(at, command.len());
        let recovered = bridge.recover_frame(epoch).unwrap();
        assert!(recovered.revision > first.revision);
        assert!(recovered.rows.iter().any(|row| row
            .iter()
            .map(|c| c.text.as_str())
            .collect::<String>()
            .contains("FINAL_SENTINEL")));
        assert_eq!(bridge.history(epoch, 0).unwrap().total_rows, 1024);
        assert!(bridge.acknowledge(epoch, first.revision).is_err());
        bridge.acknowledge(epoch, recovered.revision).unwrap();
        bridge.acknowledge(epoch, recovered.revision).unwrap();
        assert!(bridge.poll(epoch).unwrap().is_none());
        assert!(bridge.recover_frame(epoch + 1).is_err());
        bridge.close(epoch).unwrap();
    }
    #[test]
    fn real_pty_begin_before_first_publication_recovers_initial_frame() {
        use std::time::{Duration, Instant};
        let mut bridge = LiveBridge::default();
        let epoch = bridge.open(4, 40).unwrap();
        let cmd = b"printf '\\033[?2026h'; read release; exit\n";
        write_owned_line(&mut bridge, epoch, cmd);
        let deadline = Instant::now() + Duration::from_secs(3);
        while !bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .publication_held()
        {
            assert!(Instant::now() < deadline);
            bridge.session.as_mut().unwrap().poll().unwrap();
            std::thread::sleep(Duration::from_millis(1));
        }
        assert!(bridge.poll(epoch).unwrap().is_none());
        let frame = bridge.recover_frame(epoch).unwrap();
        assert_eq!(frame.revision, 1);
        bridge.acknowledge(epoch, frame.revision).unwrap();
        bridge.close(epoch).unwrap();
    }
    #[test]
    fn real_pty_final_drain_releases_unclosed_hold() {
        use std::time::{Duration, Instant};
        let mut bridge = LiveBridge::default();
        let epoch = bridge.open(4, 40).unwrap();
        let command = b"printf '\\033[?2026h\\104\\122\\101\\111\\116'; exit\n";
        write_owned_line(&mut bridge, epoch, command);
        let deadline = Instant::now() + Duration::from_secs(3);
        let mut drain_published = false;
        while !bridge.status(epoch).unwrap().drained {
            assert!(Instant::now() < deadline);
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                let has_final = frame.rows.iter().any(|r| {
                    r.iter()
                        .map(|c| c.text.as_str())
                        .collect::<String>()
                        .contains("DRAIN")
                });
                if has_final {
                    assert!(bridge.status(epoch).unwrap().drained);
                    drain_published = true;
                }
                bridge.acknowledge(epoch, frame.revision).unwrap();
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        assert!(
            drain_published,
            "the final poll must paint before the client stops polling"
        );
        bridge.close(epoch).unwrap();
    }
    #[test]
    fn real_pty_missing_end_releases_while_child_still_running() {
        use std::time::{Duration, Instant};
        let mut bridge = LiveBridge::default();
        let epoch = bridge.open(4, 48).unwrap();
        let start = Instant::now();
        write_owned_line(
            &mut bridge,
            epoch,
            b"printf '\\033[?2026h\\124\\111\\115\\105\\117\\125\\124'; read release; exit\n",
        );
        let mut saw_held = false;
        let retained_revision = loop {
            assert!(start.elapsed() < Duration::from_secs(3));
            let activity = bridge.pump_unpublished_with_activity().unwrap();
            if bridge
                .session
                .as_ref()
                .unwrap()
                .terminal()
                .publication_held()
            {
                saw_held = true;
                assert!(activity.retry);
            }
            let stable = bridge.stable.as_ref().unwrap();
            let frame = from_engine(stable, &bridge.id, epoch).unwrap();
            if frame.rows.iter().any(|row| {
                row.iter()
                    .map(|cell| cell.text.as_str())
                    .collect::<String>()
                    .contains("TIMEOUT")
            }) {
                assert!(!activity.retry);
                break frame.revision;
            }
            std::thread::sleep(Duration::from_millis(1));
        };
        assert!(saw_held);
        assert!(start.elapsed() >= Duration::from_millis(250));
        assert!(!bridge.status(epoch).unwrap().exited);
        let frame = bridge.poll(epoch).unwrap().unwrap();
        assert_eq!(frame.revision, retained_revision);
        bridge.acknowledge(epoch, frame.revision).unwrap();
        bridge.close(epoch).unwrap();
    }
    #[test]
    fn queue_admission_is_bounded_atomic_and_epoch_scoped() {
        let mut bridge = LiveBridge::default();
        let epoch = bridge.open(8, 64).unwrap();
        bridge.enqueue(epoch, vec![b'a'; 16384]).unwrap();
        assert!(bridge.key(epoch, "a", false, false, false).is_err());
        assert!(!bridge.session.as_ref().unwrap().input_idle());
        assert!(bridge.paste(epoch + 1, "hello").is_err());
        bridge.detach(&bridge.attachment(epoch).unwrap()).unwrap();
        assert!(bridge.session.as_ref().unwrap().input_idle());
        assert!(bridge.status(epoch).unwrap().write_error.is_none());
        bridge.close(epoch).unwrap();
        let next = bridge.open(8, 64).unwrap();
        assert!(bridge.session.as_ref().unwrap().input_idle());
        assert!(bridge.key(epoch, "a", false, false, false).is_err());
        bridge.key(next, "ArrowUp", false, false, false).unwrap();
        assert!(!bridge.session.as_ref().unwrap().input_idle());
        bridge.close(next).unwrap();
    }
    #[test]
    fn lifecycle_epoch_and_one_flight() {
        let mut bridge = LiveBridge::default();
        let epoch = bridge.open(8, 64).unwrap();
        assert!(bridge.open(8, 64).is_err());
        assert!(bridge.write(epoch + 1, b"x").is_err());
        assert!(bridge.status(epoch + 1).is_err());
        assert!(bridge.history(epoch + 1, 0).is_err());
        assert!(bridge.history(epoch, usize::MAX).is_err());
        assert_eq!(bridge.history(epoch, 0).unwrap().epoch, epoch);
        assert_eq!(bridge.status(epoch).unwrap().unsupported, "0");
        let frame = bridge.poll(epoch).unwrap().unwrap();
        assert_eq!(frame.session, bridge.attachment(epoch).unwrap().session);
        assert!(bridge.poll(epoch).unwrap().is_none());
        bridge.history(epoch, 0).unwrap();
        assert!(bridge.poll(epoch).unwrap().is_none());
        assert!(bridge.acknowledge(epoch, frame.revision + 1).is_err());
        bridge.acknowledge(epoch, frame.revision).unwrap();
        bridge.close(epoch).unwrap();
        assert!(bridge.write(epoch, b"x").is_err());
        let next = bridge.open(8, 64).unwrap();
        assert!(next > epoch);
        assert!(bridge.poll(epoch).is_err());
        bridge.close(next).unwrap();
    }
    #[test]
    fn local_history_compact_offsets_are_opt_in_for_pagination_and_each_search_request() {
        use std::ffi::OsString;
        let argv = ["/bin/sh", "-c", "printf '%s\r\n' 'needle needle abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz' tail tail tail"].map(OsString::from);
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_prepared_editor(2, 80, &argv, std::path::Path::new("/"), &[])
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(3);
        while bridge.pump_attached_io(epoch).unwrap() {
            assert!(Instant::now() < deadline, "history child did not drain");
            std::thread::sleep(Duration::from_millis(1));
        }
        let version = crate::protocol_v4::IMAGE_VERSION;
        let legacy = bridge
            .history_projection_at_version(epoch, 0, None, 0, version)
            .unwrap();
        assert_eq!(
            legacy,
            bridge
                .history_projection_at_version_with_compact_offsets(
                    epoch, 0, None, 0, version, false
                )
                .unwrap()
        );
        let compact = bridge
            .history_projection_at_version_with_compact_offsets(epoch, 0, None, 0, version, true)
            .unwrap();
        let legacy_value: serde_json::Value = serde_json::from_str(&legacy).unwrap();
        let compact_value: serde_json::Value = serde_json::from_str(&compact).unwrap();
        assert_eq!(legacy_value["text"], compact_value["text"]);
        assert!(legacy_value["rows"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row.get("text_offsets").is_some() && row.get("text_offset_runs").is_none()));
        assert!(compact_value["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row.get("text_offset_runs").is_some()));
        for (restart, compact) in [(true, true), (false, false)] {
            let request = HistorySearchRequest {
                id: 1,
                query: "needle".into(),
                restart,
                match_case: true,
                regex: false,
                direction: crate::history_search::SearchDirection::Older,
            };
            let response = if compact {
                bridge.search_history_with_compact_offsets(
                    epoch,
                    request,
                    SnapshotFormat::ChannelImages,
                    true,
                )
            } else {
                bridge.search_history(epoch, request, SnapshotFormat::ChannelImages)
            }
            .unwrap();
            let HistorySearchResponse::Match {
                projection: Some(projection),
                ..
            } = response
            else {
                panic!("missing match");
            };
            let value: serde_json::Value = serde_json::from_str(&projection).unwrap();
            assert_eq!(
                value["rows"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|row| row.get("text_offset_runs").is_some()),
                compact
            );
        }
    }
}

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
        assert!(bridge
            .set_history_row_limit(MAX_PROJECTED_HISTORY_ROWS + 1)
            .is_err());
        bridge.set_history_row_limit(0).unwrap();
        assert_eq!(
            bridge.session.as_ref().unwrap().terminal().history_rows(),
            0
        );
        bridge.close(epoch).unwrap();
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
        let checkpoint = bridge.completed_pane_history(epoch).unwrap();
        bridge.close(epoch).unwrap();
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
