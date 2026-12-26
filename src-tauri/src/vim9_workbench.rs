//! Native chooser, authenticated Vim9 bridge, and one dedicated compatibility PTY.

use jterm_core::vim9::{
    Vim9Command, Vim9EntryRequest, Vim9RenderFrame, Vim9RenderMetrics, Vim9RenderWatch, Vim9Session,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, Weak};
use std::thread;
use std::time::Duration;
use tauri::WebviewWindow;
use tauri_terminal_frame_bridge::{
    live::{EditorMouse, LiveBridge},
    protocol_v4::Counter,
    semantic::Attachment,
};
use uuid::Uuid;

mod project;
pub(crate) mod shell;
mod snapshot;
mod surface;

const ROWS: usize = 24;
const COLUMNS: usize = 80;
const DRAIN_INTERVAL: Duration = Duration::from_millis(25);
const METRICS: Vim9RenderMetrics = Vim9RenderMetrics {
    origin_x: 0.0,
    origin_y: 0.0,
    cell_width: 12.0,
    line_height: 24.0,
};

#[derive(Default)]
pub struct Workbench {
    choosing: bool,
    launch_taken: bool,
    editor: Option<Arc<Mutex<Editor>>>,
}

/// Closing the window also closes the independent Vim PTY, even when there
/// are no shell tabs. Bind a close decision to that exact editor.
#[cfg(target_os = "linux")]
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum CloseEntry {
    #[default]
    Idle,
    Live(Uuid),
    Unknown,
}

#[cfg(target_os = "linux")]
impl Workbench {
    /// The GTK thread must never wait for the drain worker or a Vim command.
    pub(crate) fn try_close_entry(&self) -> Option<CloseEntry> {
        let Some(editor) = &self.editor else {
            return Some(CloseEntry::Idle);
        };
        match editor.try_lock() {
            Ok(editor) => Some(editor.close_entry()),
            Err(std::sync::TryLockError::WouldBlock) => None,
            Err(std::sync::TryLockError::Poisoned(_)) => Some(CloseEntry::Unknown),
        }
    }

    pub(crate) fn close_review(&self) -> (CloseEntry, bool) {
        let Some(editor) = &self.editor else {
            return (CloseEntry::Idle, false);
        };
        let Ok(editor) = editor.lock() else {
            return (CloseEntry::Unknown, false);
        };
        let entry = editor.close_entry();
        if entry == CloseEntry::Idle {
            return (entry, false);
        }
        let state = editor.vim.snapshot();
        (
            entry,
            state.modified || state.buffers.iter().any(|buffer| buffer.modified),
        )
    }
}

struct Editor {
    vim: Vim9Session,
    shell: Option<shell::Source>,
    project_entry: bool,
    selected: String,
    initial_position: Option<(u64, Option<u64>)>,
    render: Vim9RenderWatch,
    surface: surface::Paint,
    render_enabled: bool,
    terminal: LiveBridge,
    // A poll may already be returning a replacement when a click arrives.
    observed_frames: [Option<tauri_terminal_frame_bridge::live::ObserverFrame>; 2],
    attachment: Attachment,
    transport_error: Option<String>,
    project: project::Tools,
}

#[derive(Deserialize)]
#[serde(
    tag = "action",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Request {
    Inspect,
    Open,
    OpenLaunch,
    OpenProject,
    OpenBuffer {
        entry_id: Uuid,
    },
    OpenSnapshot {
        reference: tauri_terminal_frame_bridge::file_reference::FileReference,
        line: Option<u32>,
        column: Option<u32>,
    },
    Poll {
        entry_id: Uuid,
        terminal_revision: Option<Counter>,
        render_generation: Option<String>,
        tools_revision: Option<u32>,
    },
    Lookup {
        entry_id: Uuid,
        query: String,
        folder: String,
        refresh: bool,
        quick_source: Option<Uuid>,
    },
    Choose {
        entry_id: Uuid,
        menu: Uuid,
        key: String,
    },
    Job {
        entry_id: Uuid,
        job: project::Job,
    },
    Surface {
        entry_id: Uuid,
        hit: surface::Hit,
    },
    TabClick {
        entry_id: Uuid,
        generation: String,
        terminal_revision: Counter,
        column: usize,
    },
    PickerInput {
        entry_id: Uuid,
        generation: String,
        terminal_revision: Counter,
        row: usize,
        column: usize,
        motion: EditorMouse,
    },
    Resize {
        entry_id: Uuid,
        rows: usize,
        cols: usize,
    },
    Key {
        entry_id: Uuid,
        name: String,
        shift: bool,
        alt: bool,
        ctrl: bool,
    },
    KeyEvent {
        entry_id: Uuid,
        event: tauri_terminal_frame_bridge::live::KeyEvent,
    },
    Text {
        entry_id: Uuid,
        text: String,
    },
    Paste {
        entry_id: Uuid,
        text: String,
    },
    Save {
        entry_id: Uuid,
    },
    Quit {
        entry_id: Uuid,
    },
    Release {
        entry_id: Uuid,
    },
}

#[derive(Serialize)]
#[serde(tag = "kind", content = "value", rename_all = "camelCase")]
pub enum Response {
    Idle,
    State(Box<EditorView>),
    Accepted,
    KeyReport(bool),
    Choices(project::Choices),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditorView {
    entry_id: Uuid,
    #[serde(skip_serializing_if = "Option::is_none")]
    shell_session: Option<String>,
    project_entry: bool,
    owner: Attachment,
    connected: bool,
    pty_live: bool,
    exited: bool,
    drained: bool,
    modified: bool,
    file: String,
    mode: String,
    line: u64,
    byte_column: u64,
    window_count: usize,
    activity: Option<project::ActivityUpdate>,
    workbench_source: Option<Uuid>,
    #[serde(skip_serializing_if = "Option::is_none")]
    expired_choices: Option<project::ExpiredChoices>,
    error: Option<String>,
    terminal: Option<String>,
    render: Option<RenderView>,
}

#[derive(Serialize)]
pub struct RenderView {
    generation: String,
    frame: Option<Arc<Vim9RenderFrame>>,
    metrics: Vim9RenderMetrics,
}

#[tauri::command]
pub async fn local_vim9<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    state: tauri::State<'_, Arc<Mutex<Workbench>>>,
    keyboard: tauri::State<'_, Arc<Mutex<super::native_keyboard::Samples>>>,
    mut request: Request,
) -> Result<Response, String> {
    super::require_terminal_window(&window)?;
    let state = state.inner().clone();
    if matches!(request, Request::OpenLaunch) {
        let _reservation = OpenReservation::acquire(state.clone(), None)?;
        return super::run_bridge(state, |host| {
            let path = crate::cli::launch_options()
                .ide
                .as_ref()
                .ok_or("No Vim9 launch target.")?;
            if std::mem::replace(&mut host.launch_taken, true) {
                return Err("The Vim9 launch has already been handled.".into());
            }
            host.start(Vim9EntryRequest::command_line(path), None)
        })
        .await;
    }
    if let Request::OpenBuffer { entry_id } = request {
        let _reservation = OpenReservation::acquire(state.clone(), Some(entry_id))?;
        let Some(path) = choose_native_target(&window, false).await? else {
            return Ok(Response::Accepted);
        };
        return super::run_bridge(state, move |host| {
            let editor = host.editor.as_ref().ok_or("The Vim9 entry has closed.")?;
            let mut editor = editor.lock().map_err(|_| "Vim9 unavailable.")?;
            editor.require_input(entry_id)?;
            if !path.is_file() {
                return Err("Select an existing regular local file.".into());
            }
            editor.command(Vim9Command::Open {
                path: path
                    .into_os_string()
                    .into_string()
                    .map_err(|_| "The selected path is not UTF-8.")?,
                line: None,
                column: None,
            })?;
            Ok(Response::Accepted)
        })
        .await;
    }
    if matches!(
        request,
        Request::Open | Request::OpenProject | Request::OpenSnapshot { .. }
    ) {
        let project = matches!(request, Request::OpenProject);
        let snapshot = match request {
            Request::OpenSnapshot {
                reference,
                line,
                column,
            } => Some(snapshot::Snapshot::new(reference, line, column)?),
            _ => None,
        };
        let _reservation = OpenReservation::acquire(state.clone(), None)?;
        let Some(path) = choose_native_target(&window, project).await? else {
            return Ok(Response::Idle);
        };
        return super::run_bridge(state, move |host| host.open(path, snapshot, project)).await;
    }
    let native = match &mut request {
        Request::KeyEvent { event, .. } => keyboard
            .lock()
            .ok()
            .and_then(|mut keyboard| keyboard.take(event)),
        _ => None,
    };
    super::run_bridge(state, move |host| host.apply(request, native)).await
}

/// Prevent overlapping native dialogs across asynchronous WebView requests.
struct OpenReservation(Arc<Mutex<Workbench>>);

impl OpenReservation {
    fn acquire(state: Arc<Mutex<Workbench>>, entry: Option<Uuid>) -> Result<Self, String> {
        {
            let mut host = state.lock().map_err(|_| "Workbench unavailable.")?;
            if host.choosing {
                return Err("A Vim9 file chooser is already open.".into());
            }
            if let Some(entry) = entry {
                host.editor
                    .as_ref()
                    .ok_or("The Vim9 entry has closed.")?
                    .lock()
                    .map_err(|_| "Vim9 unavailable.")?
                    .require_entry(entry)?;
            } else if host.editor.is_some() {
                return Err(
                    "Finish the current Vim9 workbench before opening another file.".into(),
                );
            }
            host.choosing = true;
        }
        Ok(Self(state))
    }
}

impl Drop for OpenReservation {
    fn drop(&mut self) {
        if let Ok(mut host) = self.0.lock() {
            host.choosing = false;
        }
    }
}

#[cfg(target_os = "linux")]
async fn choose_native_target<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    project: bool,
) -> Result<Option<PathBuf>, String> {
    use gtk::prelude::*;
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let parent = match owner.gtk_window() {
                Ok(parent) => parent,
                Err(error) => {
                    let _ = sender.try_send(Err(error.to_string()));
                    return;
                }
            };
            let chooser = gtk::FileChooserNative::new(
                Some(if project {
                    "Open project in Vim9"
                } else {
                    "Open local file in Vim9"
                }),
                Some(&parent),
                if project {
                    gtk::FileChooserAction::SelectFolder
                } else {
                    gtk::FileChooserAction::Open
                },
                Some("Open"),
                Some("Cancel"),
            );
            chooser.set_local_only(true);
            chooser.set_modal(true);
            // The native chooser lives until its response, including cancellation.
            let lifetime = std::rc::Rc::new(std::cell::RefCell::new(Some(chooser.clone())));
            chooser.connect_response(move |chooser, response| {
                let path = if response == gtk::ResponseType::Accept {
                    chooser
                        .file()
                        .and_then(|file| file.path())
                        .map(Some)
                        .ok_or_else(|| "Select an existing local file or project.".to_owned())
                } else {
                    Ok(None)
                };
                let _ = sender.try_send(path);
                lifetime.borrow_mut().take();
                chooser.hide();
            });
            chooser.show();
        })
        .map_err(|error| error.to_string())?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "Local file chooser closed.".to_owned())?
}

#[cfg(not(target_os = "linux"))]
async fn choose_native_target<R: tauri::Runtime>(
    _: &WebviewWindow<R>,
    _: bool,
) -> Result<Option<PathBuf>, String> {
    Err("Native Vim9 file selection is available on Linux.".into())
}

impl Workbench {
    fn open(
        &mut self,
        path: PathBuf,
        snapshot: Option<snapshot::Snapshot>,
        project: bool,
    ) -> Result<Response, String> {
        let path = path
            .canonicalize()
            .map_err(|error| format!("Selected path is unavailable: {error}"))?;
        if project && !path.is_dir() {
            return Err("Select an existing project directory.".into());
        }
        if !project && !path.is_file() {
            return Err("Select an existing regular local file.".into());
        }
        if let Some(snapshot) = &snapshot {
            snapshot.verify(&path)?;
        }
        self.start(
            Vim9EntryRequest::user_action(path),
            snapshot.and_then(|s| s.position),
        )
    }

    fn start(
        &mut self,
        request: Vim9EntryRequest,
        initial_position: Option<(u64, Option<u64>)>,
    ) -> Result<Response, String> {
        self.start_with_source(request, initial_position, None)
    }

    fn start_with_source(
        &mut self,
        request: Vim9EntryRequest,
        initial_position: Option<(u64, Option<u64>)>,
        source: Option<shell::Source>,
    ) -> Result<Response, String> {
        let mut editor = Editor::start(request, initial_position, source)?;
        let view = editor.status(None, None, None)?;
        let editor = Arc::new(Mutex::new(editor));
        start_drain_worker(Arc::downgrade(&editor))?;
        self.editor = Some(editor);
        Ok(Response::State(Box::new(view)))
    }

    fn apply(
        &mut self,
        request: Request,
        native: Option<tauri_terminal_frame_bridge::live::NativeKeyState>,
    ) -> Result<Response, String> {
        if matches!(request, Request::Inspect) {
            return match &self.editor {
                Some(editor) => Ok(Response::State(Box::new(
                    editor
                        .lock()
                        .map_err(|_| "Vim9 unavailable.")?
                        .status(None, None, None)?,
                ))),
                None => Ok(Response::Idle),
            };
        }
        let editor = self
            .editor
            .as_ref()
            .ok_or("Open a local file in Vim9 first.")?;
        let mut editor = editor.lock().map_err(|_| "Vim9 unavailable.")?;
        match request {
            Request::Poll {
                entry_id,
                terminal_revision,
                render_generation,
                tools_revision,
            } => {
                editor.require_entry(entry_id)?;
                return Ok(Response::State(Box::new(editor.status(
                    terminal_revision,
                    render_generation.as_deref(),
                    tools_revision,
                )?)));
            }
            Request::Lookup {
                entry_id,
                query,
                folder,
                refresh,
                quick_source,
            } => {
                editor.require_input(entry_id)?;
                let Editor { vim, project, .. } = &mut *editor;
                return Ok(Response::Choices(project.lookup(
                    vim.root(),
                    &vim.snapshot(),
                    &query,
                    &folder,
                    refresh,
                    quick_source,
                )?));
            }
            Request::Choose {
                entry_id,
                menu,
                key,
            } => {
                editor.require_input(entry_id)?;
                let Editor { vim, project, .. } = &mut *editor;
                let command = project.choose(vim.root(), &vim.snapshot(), menu, &key)?;
                editor.command(command)?;
            }
            Request::Job { entry_id, job } => {
                editor.require_input(entry_id)?;
                let command =
                    job.command(&editor.vim.snapshot(), &editor.project, editor.vim.root())?;
                editor.command(command)?;
            }
            Request::Resize {
                entry_id,
                rows,
                cols,
            } => {
                let epoch = editor.require_input(entry_id)?;
                if !(6..=128).contains(&rows) || !(20..=256).contains(&cols) {
                    return Err("Vim9 requires a grid of 6–128 rows and 20–256 columns.".into());
                }
                editor.terminal.resize(epoch, rows, cols)?;
            }
            Request::TabClick {
                entry_id,
                generation,
                terminal_revision,
                column,
            } => {
                editor.require_input(entry_id)?;
                if let Some(frame) = editor.vim.render_snapshot() {
                    if editor.surface.tabline_hit(&generation, column, &frame) {
                        editor.pointer(
                            &frame,
                            terminal_revision,
                            (0, column),
                            EditorMouse::Click,
                        )?;
                    }
                }
            }
            Request::PickerInput {
                entry_id,
                generation,
                terminal_revision,
                row,
                column,
                motion,
            } => {
                editor.require_input(entry_id)?;
                if let Some(frame) = editor.vim.render_snapshot() {
                    if editor.surface.picker_hit(&generation, row, column, &frame) {
                        editor.pointer(&frame, terminal_revision, (row, column), motion)?;
                    }
                }
            }
            Request::Surface { entry_id, hit } => {
                editor.require_input(entry_id)?;
                let current = editor.vim.render_snapshot();
                if let Some(command) = editor.surface.command(hit, current.as_deref()) {
                    if let Err(error) = editor.command(command) {
                        editor.surface.cancel();
                        return Err(error);
                    }
                }
            }
            Request::Key {
                entry_id,
                name,
                shift,
                alt,
                ctrl,
            } => {
                let epoch = editor.require_input(entry_id)?;
                editor.terminal.key(epoch, &name, shift, alt, ctrl)?;
            }
            Request::KeyEvent { entry_id, event } => {
                let epoch = editor.require_input(entry_id)?;
                return editor
                    .terminal
                    .key_event(epoch, &event, native)
                    .map(Response::KeyReport);
            }
            Request::Text { entry_id, text } => {
                let epoch = editor.require_input(entry_id)?;
                editor.terminal.text(epoch, &text)?;
            }
            Request::Paste { entry_id, text } => {
                let epoch = editor.require_input(entry_id)?;
                editor.terminal.paste(epoch, &text)?;
            }
            Request::Save { entry_id } => {
                editor.require_input(entry_id)?;
                editor.command(Vim9Command::Save)?;
            }
            Request::Quit { entry_id } => {
                editor.require_input(entry_id)?;
                editor.command(Vim9Command::Quit)?;
            }
            Request::Release { entry_id } => {
                editor.require_entry(entry_id)?;
                let epoch = editor.attachment.epoch;
                if !editor.terminal.status(epoch)?.drained {
                    return Err(
                        "Quit Vim and let its terminal drain before closing the workbench.".into(),
                    );
                }
                editor.finish_shell();
                editor.terminal.close(epoch)?;
                editor.vim.revoke();
                drop(editor);
                self.editor.take();
                return Ok(Response::Idle);
            }
            Request::Open
            | Request::OpenLaunch
            | Request::OpenProject
            | Request::OpenBuffer { .. }
            | Request::OpenSnapshot { .. }
            | Request::Inspect => {
                unreachable!("handled before dispatch")
            }
        }
        Ok(Response::Accepted)
    }
}

impl Editor {
    #[cfg(target_os = "linux")]
    fn close_entry(&self) -> CloseEntry {
        match self.terminal.status(self.attachment.epoch) {
            Ok(status) if status.drained => CloseEntry::Idle,
            Ok(_) => CloseEntry::Live(self.vim.entry_id()),
            Err(_) => CloseEntry::Unknown,
        }
    }

    fn finish_shell(&mut self) {
        if let Some(source) = &mut self.shell {
            if let Some(completion) = source.completion.take() {
                completion.finish(
                    self.terminal
                        .drained_exit_code(self.attachment.epoch)
                        .unwrap_or(1),
                );
            }
        }
    }

    fn start(
        request: Vim9EntryRequest,
        initial_position: Option<(u64, Option<u64>)>,
        shell: Option<shell::Source>,
    ) -> Result<Self, String> {
        let project_entry = !request.is_shell_command() && request.target().is_dir();
        let selected = request
            .target()
            .to_str()
            .ok_or("The selected file path is not UTF-8.")?
            .to_owned();
        let vim = Vim9Session::start(request).map_err(|error| error.to_string())?;
        let render = vim.watch_render().map_err(|error| error.to_string())?;
        let launch = vim.launch();
        #[cfg(target_os = "linux")]
        let positioned = shell.as_ref().and_then(|source| source.start).map(|start| {
            let mut launch = launch.clone();
            crate::codex_preview::position_vim(&mut launch.args, Some(start));
            launch
        });
        #[cfg(target_os = "linux")]
        let launch = positioned.as_ref().unwrap_or(launch);
        let argv = std::iter::once(launch.program.as_str())
            .chain(launch.args.iter().map(String::as_str))
            .map(OsString::from)
            .collect::<Vec<_>>();
        let mut env: BTreeMap<OsString, OsString> = std::env::vars_os().collect();
        env.remove(std::ffi::OsStr::new("JTERM_JVIDE_TUI"));
        env.remove(std::ffi::OsStr::new("JTERM_JVIDE_BACKGROUND"));
        env.remove(std::ffi::OsStr::new("COLUMNS"));
        env.remove(std::ffi::OsStr::new("LINES"));
        env.insert("TERM".into(), "xterm-256color".into());
        env.insert("COLORTERM".into(), "truecolor".into());
        env.insert("TERM_PROGRAM".into(), "aether".into());
        env.insert(
            "TERM_PROGRAM_VERSION".into(),
            crate::TERMINAL_PROGRAM_VERSION.into(),
        );
        env.remove(std::ffi::OsStr::new("VTE_VERSION"));
        for assignment in &launch.env {
            let (key, value) = assignment
                .split_once('=')
                .ok_or("Invalid Vim9 bootstrap variable.")?;
            env.insert(key.into(), value.into());
        }
        let mut terminal = LiveBridge::local_desktop();
        let epoch = terminal.open_prepared_editor(
            ROWS,
            COLUMNS,
            &argv,
            &launch.cwd,
            &env.into_iter().collect::<Vec<_>>(),
        )?;
        terminal.set_terminal_version(crate::TERMINAL_VERSION)?;
        let attachment = terminal.attachment(epoch)?;
        Ok(Self {
            shell,
            project_entry,
            vim,
            selected,
            initial_position,
            render,
            surface: surface::Paint::default(),
            render_enabled: false,
            terminal,
            observed_frames: [None, None],
            attachment,
            transport_error: None,
            project: project::Tools::default(),
        })
    }

    fn require_entry(&self, entry_id: Uuid) -> Result<(), String> {
        // The UUID still owns the compatibility PTY after the GUI bridge
        // revokes its independent command and paint authority.
        if self.vim.entry_id() == entry_id {
            Ok(())
        } else {
            Err("The Vim9 entry has changed.".into())
        }
    }

    fn require_input(&self, entry_id: Uuid) -> Result<u32, String> {
        self.require_entry(entry_id)?;
        let epoch = self.terminal.validate_logical_input(&self.attachment)?;
        if self.transport_error.is_some() || self.terminal.status(epoch)?.exited {
            return Err("The Vim PTY has exited or its input is unavailable.".into());
        }
        Ok(epoch)
    }

    fn pointer(
        &mut self,
        frame: &Vim9RenderFrame,
        revision: Counter,
        cell: (usize, usize),
        motion: EditorMouse,
    ) -> Result<(), String> {
        self.surface.cancel();
        self.terminal.editor_pointer(
            &self.attachment,
            &self.observed_frames,
            revision,
            (frame.rows, frame.columns),
            cell,
            motion,
        )
    }

    fn command(&mut self, command: Vim9Command) -> Result<(), String> {
        if !self.vim.snapshot().connected {
            return Err("Use the live compatibility terminal to control Vim while its native bridge is offline.".into());
        }
        // Vim's bridge checks its own typeahead before saving. First deliver
        // preceding edits that are still in the host-side PTY FIFO.
        self.terminal.flush_editor_input(&self.attachment)?;
        self.vim.clear_error();
        self.vim
            .send(command)
            .map(|_| ())
            .map_err(|error| error.to_string())
    }

    fn status(
        &mut self,
        terminal_revision: Option<Counter>,
        render_generation: Option<&str>,
        tools_revision: Option<u32>,
    ) -> Result<EditorView, String> {
        self.surface.poll(
            render_generation,
            self.render.recv_timeout(Duration::ZERO).ok(),
        );
        let epoch = self.attachment.epoch;
        let mut editor = self.vim.snapshot();
        if editor.connected && !self.render_enabled {
            self.render_enabled = self
                .vim
                .send(Vim9Command::SetRender { enabled: true })
                .is_ok();
        } else if !editor.connected {
            self.render_enabled = false;
        }
        if editor.connected && !editor.file.is_empty() {
            if let Some((line, column)) = self.initial_position.take() {
                if editor.file == self.selected {
                    self.vim
                        .send(Vim9Command::Goto { line, column })
                        .map_err(|e| e.to_string())?;
                } else {
                    editor.error = Some("Vim changed files before the requested jump.".into());
                }
            }
        }
        let session = self.terminal.status(epoch)?;
        let render = self.surface.latest.as_ref().and_then(|update| {
            let generation = update.generation.to_string();
            (Some(generation.as_str()) != render_generation).then(|| RenderView {
                generation,
                frame: update.frame.clone(),
                metrics: METRICS,
            })
        });
        let (poll, observed) = self.terminal.observe_channel_with_base(
            epoch,
            terminal_revision,
            tauri_terminal_frame_bridge::SnapshotFormat::Channel,
            Default::default(),
            true,
            None,
        )?;
        let terminal = poll.frame.map(|(_, frame)| {
            self.observed_frames[1] = self.observed_frames[0].take();
            self.observed_frames[0] = observed;
            frame.into_json()
        });
        let workbench_source = self.project.source(&editor);
        let activity = tools_revision
            .map(|seen| self.project.activity(self.vim.root(), &mut editor, seen))
            .transpose()?
            .flatten();
        Ok(EditorView {
            entry_id: self.vim.entry_id(),
            shell_session: self.shell.as_ref().map(|source| source.session.clone()),
            project_entry: self.project_entry,
            owner: self.attachment.clone(),
            connected: editor.connected,
            pty_live: !session.exited
                && self.transport_error.is_none()
                && session.write_error.is_none(),
            exited: session.exited,
            drained: session.drained,
            modified: editor.modified,
            file: if editor.file.is_empty() && self.project_entry {
                "New buffer".to_owned()
            } else if editor.file.is_empty() {
                self.selected.clone()
            } else {
                editor.file
            },
            mode: editor.mode,
            line: editor.line,
            byte_column: editor.column,
            window_count: editor.window_count,
            activity,
            workbench_source,
            expired_choices: self.project.expired_choices(),
            error: self
                .transport_error
                .clone()
                .or(session.write_error)
                .or(editor.error)
                .or(session.exit_output_notice),
            terminal,
            render,
        })
    }
}

fn start_drain_worker(editor: Weak<Mutex<Editor>>) -> Result<(), String> {
    thread::Builder::new()
        .name("aether-vim9-pty".into())
        .spawn(move || loop {
            let active = {
                let Some(editor) = editor.upgrade() else {
                    break;
                };
                let Ok(mut editor) = editor.lock() else {
                    break;
                };
                let active = match editor.terminal.pump_unpublished() {
                    Ok(active) => active,
                    Err(error) => {
                        editor.transport_error = Some(error);
                        false
                    }
                };
                if !active {
                    editor.finish_shell();
                }
                active
            };
            if !active {
                break;
            }
            thread::sleep(DRAIN_INTERVAL);
        })
        .map(|_| ())
        .map_err(|error| error.to_string())
}
