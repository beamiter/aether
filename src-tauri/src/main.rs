#[cfg(target_os = "linux")]
mod browser_eva;
#[cfg(target_os = "linux")]
mod webkit_renderer;
use local_sessions::{HistoryRequest, LocalSessions, LocalShellStatus, TabActivation};
use std::sync::{Arc, Mutex};
use tauri::{ipc::Channel, webview::PageLoadEvent, Manager};
use tauri_terminal_frame_bridge::{
    history_search::{HistorySearchRequest, HistorySearchResponse},
    live::{LiveBridge, ViewportPixels},
    semantic::{Attachment, SessionSelector, Update},
    DemoBridge, LiveFrameFormat, SnapshotFormat, SnapshotRevision, WireFrame,
};

use jterm_remote_client as jwm_remote_session;
mod agent_workspace;
mod ai_settings;
mod appearance;
mod cli;
#[cfg(target_os = "linux")]
mod codex_document;
#[cfg(target_os = "linux")]
mod codex_ide;
#[cfg(target_os = "linux")]
mod codex_viewer;
#[cfg(target_os = "linux")]
use jterm_core::codex_preview;
#[cfg(not(target_os = "linux"))]
mod codex_ide {
    #[derive(Default)]
    pub(crate) struct Ide {
        _reserved: (),
    }
}
mod command_batch;
mod command_confirmation;
mod command_correction;
mod command_history;
#[cfg(target_os = "linux")]
mod companion;
mod directory_lock;
#[cfg(target_os = "linux")]
mod eva_task_attention;
mod jvide_title;
mod local_block_search;
mod local_sessions;
mod local_workflows;
#[cfg(target_os = "linux")]
mod native_folder_picker;
mod native_ime;
mod native_keyboard;
#[cfg(target_os = "linux")]
mod native_title;
mod notebook_panel;
mod organism;
mod output_review;
mod pane_git;
mod quick_select;
mod remote_desktop;
mod remote_hosts;
mod review_text;
mod shell_agent;
mod shortcut_settings;
mod ssh_files;
mod ssh_terminal;
mod terminal_clipboard;
mod terminal_notifications;
mod terminal_preferences;
#[cfg(target_os = "linux")]
#[path = "../../vendor/terminal_remote/mod.rs"]
mod terminal_remote;
mod vim9_workbench;
#[cfg(target_os = "linux")]
mod window_close;
mod window_opacity;
mod workspace_close;

const TERMINAL_VERSION: &str = concat!("Aether(", env!("CARGO_PKG_VERSION"), ")");
const TERMINAL_PROGRAM_VERSION: &str = env!("CARGO_PKG_VERSION");

#[tauri::command]
async fn demo_frame(bridge: tauri::State<'_, Arc<Mutex<DemoBridge>>>) -> Result<WireFrame, String> {
    run_bridge(bridge.inner().clone(), move |bridge| bridge.next_frame()).await
}
#[tauri::command]
async fn acknowledge(
    session: String,
    epoch: u32,
    revision: u32,
    bridge: tauri::State<'_, Arc<Mutex<DemoBridge>>>,
) -> Result<(), String> {
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.acknowledge(&session, epoch, revision)
    })
    .await
}
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn open_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    integrated: Option<bool>,
    working_directory: Option<String>,
    pane_history_id: Option<String>,
    frame_version: Option<u8>,
    window_pixels: Option<ViewportPixels>,
    initial_grid: Option<local_sessions::InitialGrid>,
    confirm_initial_grid: Option<bool>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<local_sessions::OpenedShell, String> {
    require_terminal_window(&window)?;
    let format = LiveFrameFormat::negotiate(frame_version)?;
    let integrated = integrated.unwrap_or(false);
    if initial_grid.is_some()
        && (window_pixels.is_none() || working_directory.is_some() || pane_history_id.is_some())
    {
        return Err("Initial grid requires a plain launch with viewport pixels.".into());
    }
    let directory = local_sessions::requested_directory(working_directory)?;
    let history = HistoryRequest::new(
        integrated,
        pane_history_id,
        window.path().app_data_dir().ok(),
    )?;
    let shared = bridge.inner().clone();
    let weak = Arc::downgrade(&shared);
    run_bridge(shared, move |bridge| match (directory, initial_grid) {
        (None, None) => bridge.open(integrated, format, history, window_pixels, weak),
        (directory, grid) => bridge.open_in_directory(
            integrated,
            format,
            history,
            window_pixels.map(|pixels| local_sessions::OpeningViewport {
                pixels,
                grid,
                confirm_grid: confirm_initial_grid == Some(true),
            }),
            directory,
            weak,
        ),
    })
    .await
}

#[tauri::command]
async fn open_second_local_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    epoch: u32,
    frame_version: Option<u8>,
    window_pixels: Option<ViewportPixels>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Attachment, String> {
    require_terminal_window(&window)?;
    let format = LiveFrameFormat::negotiate(frame_version)?;
    let shared = bridge.inner().clone();
    let weak = Arc::downgrade(&shared);
    run_bridge(shared, move |bridge| {
        bridge.open_second(epoch, format, window_pixels, weak)
    })
    .await
}

#[tauri::command]
async fn list_local_shells<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Vec<u32>, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), |bridge| Ok(bridge.list_epochs())).await
}

#[tauri::command]
async fn retained_local_reload_owners<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owners: Vec<Attachment>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Vec<Attachment>, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |sessions| {
        sessions.retained_reload_owners(owners)
    })
    .await
}

#[tauri::command]
async fn validate_local_shell_directories<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    directories: Vec<Option<String>>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    if directories.is_empty() || directories.len() > 8 {
        return Err("Choose a bounded saved shell layout.".into());
    }
    let directories = directories
        .into_iter()
        .map(local_sessions::requested_directory)
        .collect::<Result<Vec<_>, _>>()?;
    run_bridge(bridge.inner().clone(), move |sessions| {
        sessions.validate_saved_directories(directories)
    })
    .await
}

#[tauri::command]
async fn local_shell_working_directories<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Option<Attachment>,
    tabs: Vec<SessionSelector>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Vec<local_sessions::WorkingDirectory>, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |sessions| {
        sessions.working_directories(owner.as_ref(), tabs)
    })
    .await
}

#[cfg(target_os = "linux")]
#[tauri::command]
async fn phone_tab_requests<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    stream: Channel<local_sessions::PhoneTabIntent>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |sessions| {
        sessions.watch_phone_tabs(stream);
        Ok(())
    })
    .await
}

#[cfg(target_os = "linux")]
#[tauri::command]
async fn decline_phone_tab<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    unavailable: bool,
    id: String,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |sessions| {
        sessions.decline_phone_tab(&id, unavailable);
        Ok(())
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri binds the top-level IPC fields to separate arguments.
async fn activate_local_tab<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Option<Attachment>,
    target_epoch: Option<u32>,
    preserve_input: bool,
    fresh_local: Option<bool>,
    integrated: Option<bool>,
    remote_host: Option<crate::remote_hosts::Selection>,
    agent_cli: Option<local_sessions::AgentCli>,
    working_directory: Option<String>,
    folder_launch_token: Option<String>,
    phone_tab: Option<String>,
    pane_history_id: Option<String>,
    frame_version: Option<u8>,
    window_pixels: Option<ViewportPixels>,
) -> Result<Result<local_sessions::AttachedView, String>, String> {
    require_terminal_window(&window)?;
    let fresh_local = fresh_local.unwrap_or(false);
    // Reject conflicts before consuming a Files grant or touching history.
    if phone_tab.is_some()
        && (!cfg!(target_os = "linux")
            || owner.is_none()
            || target_epoch.is_some()
            || !preserve_input
            || fresh_local
            || remote_host.is_some()
            || agent_cli.is_some()
            || working_directory.is_some()
            || folder_launch_token.is_some()
            || pane_history_id.is_some())
    {
        return Ok(Err(
            "A phone tab requires a live local view without launch overrides.".into(),
        ));
    }
    if agent_cli.is_some()
        && (folder_launch_token.is_some()
            || working_directory.is_some()
            || pane_history_id.is_some())
    {
        return Ok(Err("CLI tabs inherit the current local directory without a Files token or restored history.".into()));
    }
    if fresh_local
        && (owner.is_some()
            || target_epoch.is_some()
            || preserve_input
            || working_directory.is_some()
            || folder_launch_token.is_some()
            || pane_history_id.is_some())
    {
        return Ok(Err("Choose freshLocal only for a new local shell without a source, directory, Files token, or restored history identity.".into()));
    }
    let format = LiveFrameFormat::negotiate(frame_version)?;
    let integrated = integrated.unwrap_or(false);
    if remote_host.is_some()
        && (target_epoch.is_some()
            || agent_cli.is_some()
            || integrated
            || working_directory.is_some()
            || folder_launch_token.is_some()
            || pane_history_id.is_some())
    {
        return Ok(Err("Choose a remote host only for a new tab without a local CLI, shell integration, a directory, a Files token, or restored history.".into()));
    }
    if folder_launch_token.is_some() && (working_directory.is_some() || target_epoch.is_some()) {
        return Ok(Err(
            "Choose a Files folder token only for a new shell without another directory.".into(),
        ));
    }
    let directory = match local_sessions::requested_directory(working_directory) {
        Ok(directory) => directory,
        Err(error) => return Ok(Err(error)),
    };
    let shared = window
        .try_state::<Arc<Mutex<LocalSessions>>>()
        .ok_or_else(|| "local shell state is unavailable".to_owned())?
        .inner()
        .clone();
    let folder_grant = if let Some(token) = folder_launch_token {
        let token = match uuid::Uuid::parse_str(&token) {
            Ok(token) => token,
            Err(_) => return Ok(Err("Invalid Files folder token.".into())),
        };
        let files = window
            .try_state::<Arc<Mutex<ssh_files::Files>>>()
            .ok_or("Local Files are unavailable.")?
            .inner()
            .clone();
        let source = owner.clone();
        let sessions = shared.clone();
        match run_bridge(files, move |files| {
            files.bind_terminal_directory(token, source.as_ref(), || {
                sessions
                    .lock()
                    .map_err(|_| "Local terminals unavailable.")?
                    .check_folder_source(source.as_ref())
            })
        })
        .await
        {
            Ok(directory) => Some(directory),
            Err(error) => return Ok(Err(error)),
        }
    } else {
        None
    };
    let initial_directory_grant = folder_grant.is_some();
    let directory = folder_grant
        .as_ref()
        .map(|file| {
            use std::os::fd::AsRawFd;
            std::path::PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd()))
        })
        .or(directory);
    let history = HistoryRequest::new(
        integrated,
        pane_history_id,
        window.path().app_data_dir().ok(),
    )?;
    let weak = Arc::downgrade(&shared);
    run_bridge(shared, move |bridge| {
        let _directory_lease = folder_grant;
        let options = TabActivation {
            directory,
            initial_directory_grant,
            preserve_input,
            integrated,
            remote_host,
            agent_cli,
            format,
            history,
            window_pixels,
        };
        #[cfg(target_os = "linux")]
        if let (Some(id), Some(owner)) = (phone_tab, owner.as_ref()) {
            return Ok(bridge.activate_phone_tab(&id, owner, options, weak));
        }
        Ok(if fresh_local {
            bridge.activate_fresh_local(options, weak)
        } else {
            bridge.activate_tab(owner.as_ref(), target_epoch, options, weak)
        })
    })
    .await
}

#[tauri::command]
async fn attach_selected_local_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    epoch: u32,
    frame_version: Option<u8>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Option<local_sessions::AttachedView>, String> {
    require_terminal_window(&window)?;
    let format = LiveFrameFormat::negotiate(frame_version)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.attach_selected(epoch, format)
    })
    .await
}

#[tauri::command]
async fn attach_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    target: Option<SessionSelector>,
    frame_version: Option<u8>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Option<local_sessions::AttachedView>, String> {
    require_terminal_window(&window)?;
    let format = LiveFrameFormat::negotiate(frame_version)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.attach(target.as_ref(), format)
    })
    .await
}

#[tauri::command]
async fn detach_shell(
    owner: Attachment,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    let shared = bridge.inner().clone();
    let weak = Arc::downgrade(&shared);
    run_bridge(shared, move |bridge| bridge.detach(&owner, weak)).await
}

#[tauri::command]
async fn park_local_tab_for_ssh<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    preserve_input: bool,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    let shared = bridge.inner().clone();
    let weak = Arc::downgrade(&shared);
    run_bridge(shared, move |sessions| {
        sessions.park_for_ssh(&owner, preserve_input, weak)
    })
    .await
}

#[tauri::command]
async fn poll_shell(
    owner: Attachment,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Option<Update>, String> {
    run_bridge(bridge.inner().clone(), move |bridge| bridge.poll(&owner)).await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri binds the top-level IPC fields separately.
async fn subscribe_local_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    stream: Channel<local_sessions::StreamEvent>,
    observer: Option<local_sessions::ObserverTarget>,
    frame_version: u8,
    direct_frames: Option<bool>,
    binary_rasters: Option<bool>,
    binary_cells: Option<bool>,
    cell_spans: Option<bool>,
    preview_deltas: Option<bool>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    let format = LiveFrameFormat::negotiate(Some(frame_version))?;
    if format.channel_version().is_none() {
        return Err("unsupported terminal Channel version".into());
    }
    let shared = bridge.inner().clone();
    let weak = Arc::downgrade(&shared);
    let binary = tauri_terminal_frame_bridge::BinaryChannelParts {
        cells: binary_cells.unwrap_or(false),
        rasters: binary_rasters.unwrap_or(false),
        cell_spans: cell_spans.unwrap_or(false),
    };
    let delivery = if direct_frames.unwrap_or(false) || binary.cells || binary.rasters {
        local_sessions::FrameDelivery::Structured {
            binary,
            preview_deltas: preview_deltas.unwrap_or(false)
                && format == LiveFrameFormat::Dense
                && binary.cells
                && binary.cell_spans,
        }
    } else {
        local_sessions::FrameDelivery::Quoted
    };
    // Register the subscriber as an IPC waiter like a frame ACK. A busy PTY
    // can otherwise reacquire the session lock on every immediate drain.
    run_local(shared, move |bridge| {
        bridge.subscribe(owner, stream, observer, format, delivery, weak)
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn resize_local_pane<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    layout: u32,
    sequence: u32,
    rows: usize,
    cols: usize,
    window_pixels: Option<ViewportPixels>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<local_sessions::PaneResizeReceipt, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.resize_pane(&owner, layout, sequence, rows, cols, window_pixels)
    })
    .await
}

#[tauri::command]
async fn observe_local_pane<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    layout: u32,
    revision: Option<u32>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<local_sessions::PaneObservation, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.observe_pane(&owner, layout, revision)
    })
    .await
}

#[tauri::command]
async fn observe_local_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    epoch: u32,
    revision: Option<u32>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Option<WireFrame>, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.observe_shell(&owner, epoch, revision)
    })
    .await
}

#[tauri::command]
async fn set_local_observer<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    stream_id: u32,
    observer: Option<local_sessions::ObserverTarget>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.set_observers(&owner, stream_id, observer.as_slice())
    })
    .await
}

#[tauri::command]
async fn set_local_observers<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    stream_id: u32,
    observers: Vec<Option<local_sessions::ObserverTarget>>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        if observers.len() > 7 {
            return Err("too many split pane observations".into());
        }
        let observers = observers.into_iter().flatten().collect::<Vec<_>>();
        bridge.set_observers(&owner, stream_id, &observers)
    })
    .await
}

#[tauri::command]
async fn ack_local_stream<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    stream_id: u32,
    sequence: local_sessions::Counter,
    revision: Option<local_sessions::Counter>,
    preview: Option<local_sessions::PreviewAcknowledgement>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    run_local(bridge.inner().clone(), move |bridge| {
        bridge.acknowledge_stream_with_preview(&owner, stream_id, sequence, revision, preview)
    })
    .await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum TerminalImageAction {
    Open,
    Copy,
}

#[tauri::command]
async fn suspend_terminal_stream<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    image: local_sessions::Counter,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    run_attached(bridge.inner().clone(), owner, move |bridge, _| {
        bridge.suspend_stream_audio(image.get())
    })
    .await
}

#[tauri::command]
async fn sample_terminal_stream<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    image: local_sessions::Counter,
    previous: Option<local_sessions::Counter>,
    codecs: Option<u8>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<tauri::ipc::Response, String> {
    require_terminal_window(&window)?;
    let codecs = codecs.unwrap_or_default();
    #[cfg(target_os = "linux")]
    let codecs = window
        .try_state::<webkit_renderer::StreamPolicy>()
        .map_or(codecs, |policy| policy.codecs(codecs));
    let sample = run_attached(bridge.inner().clone(), owner, move |bridge, _| {
        bridge.pull_stream(image.get(), previous.map_or(0, |v| v.get()), codecs)
    })
    .await?;
    // Copy a changed frame into the IPC response after releasing the session lock.
    Ok(tauri::ipc::Response::new(sample.into_bytes()))
}

#[tauri::command]
async fn terminal_image_action<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    revision: local_sessions::Counter,
    row: u16,
    col: u16,
    action: TerminalImageAction,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    let image = run_attached(bridge.inner().clone(), owner, move |bridge, _| {
        bridge.acknowledged_image(revision.get(), usize::from(row), usize::from(col))
    })
    .await?;
    let (width, height) = (image.width(), image.height());
    match action {
        TerminalImageAction::Open => {
            jterm_core::image_viewer::open_rgba(width, height, image, |image| image.rgba())
                .map_err(|error| format!("Could not open terminal image: {error}"))
        }
        TerminalImageAction::Copy => {
            jterm_core::image_viewer::copy_rgba(width, height, image, |image| image.rgba())
                .map_err(|error| format!("Could not copy terminal image: {error}"))
        }
    }
}

#[tauri::command]
async fn open_terminal_hyperlink<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    revision: local_sessions::Counter,
    row: u16,
    col: u16,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    let target = run_attached(bridge.inner().clone(), owner, move |bridge, _| {
        let target =
            bridge.acknowledged_hyperlink(revision.get(), usize::from(row), usize::from(col))?;
        if !jterm_core::link::is_openable_url(target) {
            return Err("terminal hyperlink is not allowed".into());
        }
        Ok(target.to_owned())
    })
    .await?;
    tauri::async_runtime::spawn_blocking(move || {
        gtk::gio::AppInfo::launch_default_for_uri(&target, None::<&gtk::gio::AppLaunchContext>)
            .map_err(|_| "could not open terminal hyperlink".to_owned())
    })
    .await
    .map_err(|_| "terminal hyperlink opener unavailable".to_owned())?
}

#[tauri::command]
async fn copy_terminal_text<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    text: String,
) -> Result<(), String> {
    use gtk::prelude::WidgetExt;

    require_terminal_window(&window)?;
    if text.is_empty() || text.len() > 1024 * 1024 || text.contains('\0') {
        return Err("Clipboard text must be between 1 byte and 1 MiB without NUL.".into());
    }

    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let result = owner
                .gtk_window()
                .map_err(|error| error.to_string())
                .and_then(|native| {
                    let display = WidgetExt::display(&native);
                    terminal_clipboard::set_display_clipboard(&display, text)
                });
            let _ = sender.try_send(result);
        })
        .map_err(|error| error.to_string())?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "The system clipboard is unavailable.".to_owned())?
}

#[tauri::command]
async fn shell_status(
    owner: Attachment,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<LocalShellStatus, String> {
    run_attached(bridge.inner().clone(), owner, |bridge, epoch| {
        LocalShellStatus::read(bridge, epoch)
    })
    .await
}
#[tauri::command]
async fn ack_shell(
    owner: Attachment,
    revision: SnapshotRevision,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.acknowledge_frame(&owner, revision.get())
    })
    .await
}
#[tauri::command]
async fn write_shell(
    owner: Attachment,
    bytes: Vec<u8>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<usize, String> {
    run_editor(bridge.inner().clone(), owner, move |sessions, owner| {
        sessions.write_raw(owner, bytes)
    })
    .await
}
#[tauri::command]
async fn resize_shell(
    owner: Attachment,
    rows: usize,
    cols: usize,
    window_pixels: Option<ViewportPixels>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    run_input(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge.resize_with_window_pixels(epoch, rows, cols, window_pixels)
    })
    .await
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri binds the top-level IPC fields separately.
async fn resize_observed_local_pane<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    stream_id: u32,
    observer: local_sessions::ObserverTarget,
    rows: usize,
    cols: usize,
    window_pixels: ViewportPixels,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.resize_observed_pane(&owner, stream_id, observer, rows, cols, window_pixels)
    })
    .await
}

#[tauri::command]
async fn set_shell_window_pixels<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    layout: local_sessions::Counter,
    rows: usize,
    cols: usize,
    pixels: ViewportPixels,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    run_input(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge.set_window_pixels(epoch, layout.get(), rows, cols, pixels)
    })
    .await
}
#[tauri::command]
async fn close_local_pane<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    confirmed: bool,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<tauri_terminal_frame_bridge::live::CloseOutcome, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.close_pane(&owner, confirmed)
    })
    .await
}

#[tauri::command]
async fn resolve_close_local_panes<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owners: Vec<Attachment>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Vec<Attachment>, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |sessions| {
        sessions.resolve_close_local_panes(owners)
    })
    .await
}
#[tauri::command]
async fn prepare_close_local_panes<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owners: Vec<Attachment>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<local_sessions::close_batch::Prepared, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |sessions| {
        sessions.prepare_close_local_panes(owners)
    })
    .await
}
#[tauri::command]
async fn commit_close_local_panes<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    token: String,
    confirmed: bool,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<local_sessions::close_batch::Outcome, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |sessions| {
        sessions.commit_close_local_panes(&token, confirmed)
    })
    .await
}
#[tauri::command]
async fn cancel_close_local_panes<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    token: String,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<bool, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |sessions| {
        Ok(sessions.cancel_close_local_panes(&token))
    })
    .await
}

#[tauri::command]
async fn prepare_workspace_group_close<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    targets: Vec<workspace_close::Target>,
    workspace: tauri::State<'_, Arc<Mutex<workspace_close::State>>>,
    local: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    remote: tauri::State<'_, Arc<Mutex<ssh_terminal::SshTerminal>>>,
) -> Result<workspace_close::Prepared, String> {
    require_terminal_window(&window)?;
    workspace_close::prepare(
        workspace.inner().clone(),
        local.inner().clone(),
        remote.inner().clone(),
        targets,
    )
    .await
}

#[tauri::command]
async fn commit_workspace_group_close<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    token: String,
    confirmed: bool,
    workspace: tauri::State<'_, Arc<Mutex<workspace_close::State>>>,
    local: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    remote: tauri::State<'_, Arc<Mutex<ssh_terminal::SshTerminal>>>,
) -> Result<workspace_close::Outcome, String> {
    require_terminal_window(&window)?;
    workspace_close::commit(
        workspace.inner().clone(),
        local.inner().clone(),
        remote.inner().clone(),
        token,
        confirmed,
        window.path().app_data_dir().ok(),
    )
    .await
}

#[tauri::command]
async fn cancel_workspace_group_close<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    token: String,
    workspace: tauri::State<'_, Arc<Mutex<workspace_close::State>>>,
    local: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    remote: tauri::State<'_, Arc<Mutex<ssh_terminal::SshTerminal>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    workspace_close::cancel(
        workspace.inner().clone(),
        local.inner().clone(),
        remote.inner().clone(),
        token,
    )
    .await
}

#[tauri::command]
async fn close_shell(
    owner: Attachment,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<tauri_terminal_frame_bridge::live::CloseStatus, String> {
    run_bridge(bridge.inner().clone(), move |bridge| {
        let outcome = bridge.close_pane(&owner, false)?;
        if !outcome.closed {
            return Err(format!(
                "Close confirmation required: {}",
                outcome.work.description
            ));
        }
        Ok(tauri_terminal_frame_bridge::live::CloseStatus {
            cleanup_pending: outcome.cleanup_pending,
        })
    })
    .await
}
#[tauri::command]
async fn key_shell(
    owner: Attachment,
    name: String,
    shift: bool,
    alt: bool,
    ctrl: bool,
    keypad: Option<tauri_terminal_frame_bridge::live::KeypadReport>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    run_keyboard(bridge.inner().clone(), owner, ctrl, move |bridge, epoch| {
        bridge.key_with_keypad(epoch, &name, shift, alt, ctrl, keypad.as_ref())
    })
    .await
}
#[tauri::command]
async fn key_event_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    mut event: tauri_terminal_frame_bridge::live::KeyEvent,
    keyboard: tauri::State<'_, Arc<Mutex<native_keyboard::Samples>>>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<bool, String> {
    require_terminal_window(&window)?;
    let native = keyboard
        .lock()
        .ok()
        .and_then(|mut keyboard| keyboard.take(&mut event));
    #[cfg(target_os = "linux")]
    if let Some(key) = local_sessions::codex_sidebar::open_key(&event, native) {
        if local_sessions::codex_sidebar::try_open_count(
            &window,
            &bridge,
            &owner,
            key,
            None,
            Some(&event),
        )
        .await
            != 0
        {
            // No physical press went to the PTY, so no Kitty release is due.
            return Ok(false);
        }
    }
    run_keyboard(
        bridge.inner().clone(),
        owner,
        event.ctrl,
        move |bridge, epoch| bridge.key_event(epoch, &event, native),
    )
    .await
}
#[tauri::command]
async fn text_strokes_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    mut events: Vec<[tauri_terminal_frame_bridge::live::KeyEvent; 2]>,
    keyboard: tauri::State<'_, Arc<Mutex<native_keyboard::Samples>>>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<usize, String> {
    require_terminal_window(&window)?;
    if !native_keyboard::valid_text_strokes(&events) {
        return Err("invalid text strokes".into());
    }
    let keyboard = keyboard.inner().clone();
    let (sent, events, keyboard) = run_editor(
        bridge.inner().clone(),
        owner.clone(),
        move |local, owner| {
            let sent = local.text_strokes(&owner, &keyboard, &mut events)?;
            Ok((sent, events, keyboard))
        },
    )
    .await?;
    if sent {
        return Ok(events.len());
    }
    #[cfg(target_os = "linux")]
    if events[0][0].name == "a" && events[1][0].name == "a" {
        use local_sessions::codex_sidebar::{try_open_count, Gesture};
        return Ok(try_open_count(
            &window,
            &bridge,
            &owner,
            Gesture::Key(codex_preview::Action::Add),
            Some((keyboard, events)),
            None,
        )
        .await);
    }
    Ok(0)
}
#[tauri::command]
async fn focus_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    focused: bool,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<bool, String> {
    require_terminal_window(&window)?;
    run_input(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge.focus(epoch, focused)
    })
    .await
}
#[tauri::command]
async fn cancel_codex_link<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    #[cfg(target_os = "linux")]
    return run_local(bridge.inner().clone(), move |local| {
        local.cancel_sandbox_click(&owner)
    })
    .await;
    #[cfg(not(target_os = "linux"))]
    Ok(())
}

#[tauri::command]
async fn mouse_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    report: tauri_terminal_frame_bridge::live::MouseReport,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<bool, String> {
    require_terminal_window(&window)?;
    #[cfg(target_os = "linux")]
    if let Some(click) = report.plain_left_press() {
        let gesture = local_sessions::codex_sidebar::Gesture::Press(click);
        if local_sessions::codex_sidebar::try_open(&window, &bridge, &owner, gesture).await {
            return Ok(true);
        }
    }
    #[cfg(target_os = "linux")]
    {
        let (accepted, target) = run_local(bridge.inner().clone(), move |local| {
            let (accepted, uri) = local.sandbox_mouse(&owner, report)?;
            Ok((accepted, uri.map(|uri| (owner, uri))))
        })
        .await?;
        if let Some((owner, uri)) = target {
            // Only decode the visible URI here. The GTK reader schedules all file I/O.
            let result = codex_document::artifact(&uri)
                .and_then(|path| codex_viewer::present(&window, owner.clone(), path));
            if let Err(message) = result {
                if let Some(host) = crate::vim9_workbench::shell::terminal_host() {
                    host.preview_notice(owner.session, message);
                }
            }
        }
        Ok(accepted)
    }
    #[cfg(not(target_os = "linux"))]
    run_input(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge.mouse(epoch, report)
    })
    .await
}
#[tauri::command]
async fn submit_local_chat<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    prompt: local_sessions::Counter,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<bool, String> {
    require_terminal_window(&window)?;
    run_input(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge.submit_prompt_enter(epoch, prompt)
    })
    .await
}
#[tauri::command]
async fn interrupt_local_chat<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    token: String,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<bool, String> {
    require_terminal_window(&window)?;
    run_input(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge.interrupt_running(epoch, &token)
    })
    .await
}
#[tauri::command]
async fn paste_shell(
    owner: Attachment,
    text: String,
    image_generation: Option<local_sessions::Counter>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Option<bool>, String> {
    run_keyboard(
        bridge.inner().clone(),
        owner,
        false,
        move |bridge, epoch| bridge.paste_checked(epoch, &text, image_generation),
    )
    .await
}
#[tauri::command]
async fn text_shell(
    owner: Attachment,
    text: String,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    run_keyboard(
        bridge.inner().clone(),
        owner,
        false,
        move |bridge, epoch| bridge.text(epoch, &text),
    )
    .await
}
#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri binds the top-level IPC fields separately.
async fn history_shell<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    offset: usize,
    frame_version: Option<u8>,
    compact_offsets: Option<bool>,
    anchor: Option<tauri_terminal_frame_bridge::protocol_v4::HistorySource>,
    shift: Option<i32>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<tauri_terminal_frame_bridge::protocol_v4::LocalHistorySnapshot, String> {
    use tauri_terminal_frame_bridge::protocol_v4::LocalHistorySnapshot;
    let format = SnapshotFormat::negotiate(frame_version)?;
    if let Some(version) = format.history_version() {
        require_terminal_window(&window)?;
        return run_attached(bridge.inner().clone(), owner, move |bridge, epoch| {
            bridge
                .history_projection_at_version_with_compact_offsets(
                    epoch,
                    offset,
                    anchor,
                    shift.unwrap_or_default(),
                    version,
                    compact_offsets.unwrap_or(false),
                )
                .map(LocalHistorySnapshot::Projection)
        })
        .await;
    }
    if anchor.is_some() || shift.is_some() {
        return Err("history anchors require the history projection".into());
    }
    run_attached(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge
            .history(epoch, offset)
            .map(LocalHistorySnapshot::Compatibility)
    })
    .await
}

#[tauri::command]
async fn local_command_blocks<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    known: Option<Vec<tauri_terminal_frame_bridge::live::BlockSelection>>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<tauri_terminal_frame_bridge::live::CommandBlockRefresh, String> {
    require_terminal_window(&window)?;
    run_attached(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge.refresh_commands(epoch, known.as_deref().unwrap_or_default())
    })
    .await
}

#[tauri::command]
async fn clear_local_completed<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<tauri_terminal_frame_bridge::live::CommandBlockSnapshot, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.edit_completed_output(
            &owner,
            tauri_terminal_frame_bridge::live::CompletedEdit::Clear,
        )
    })
    .await
}
#[tauri::command]
async fn remove_local_completed<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    selected: Vec<tauri_terminal_frame_bridge::live::BlockSelection>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<tauri_terminal_frame_bridge::live::CommandBlockSnapshot, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.edit_completed_output(
            &owner,
            tauri_terminal_frame_bridge::live::CompletedEdit::Remove(&selected),
        )
    })
    .await
}
#[tauri::command]
async fn undo_local_completed<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<tauri_terminal_frame_bridge::live::CommandBlockSnapshot, String> {
    require_terminal_window(&window)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.edit_completed_output(
            &owner,
            tauri_terminal_frame_bridge::live::CompletedEdit::Undo,
        )
    })
    .await
}

#[tauri::command]
async fn set_local_command_bookmark<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    selection: tauri_terminal_frame_bridge::live::BlockSelection,
    bookmarked: bool,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    run_attached(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge.set_command_bookmark(epoch, selection, bookmarked)
    })
    .await
}

#[tauri::command]
async fn search_local_history<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    search: HistorySearchRequest,
    frame_version: Option<u8>,
    compact_offsets: Option<bool>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<HistorySearchResponse, String> {
    require_terminal_window(&window)?;
    let format = SnapshotFormat::negotiate(frame_version)?;
    run_attached(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge.search_history_with_compact_offsets(
            epoch,
            search,
            format,
            compact_offsets.unwrap_or(false),
        )
    })
    .await
}

#[tauri::command]
async fn recall_local_command<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    selection: tauri_terminal_frame_bridge::live::BlockSelection,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Option<&'static str>, String> {
    require_terminal_window(&window)?;
    run_input(bridge.inner().clone(), owner, move |bridge, epoch| {
        bridge.recall_command(epoch, &selection)
    })
    .await
}
#[tauri::command]
async fn recover_shell(
    owner: Attachment,
    frame_version: Option<u8>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<local_sessions::AttachedView, String> {
    let format = LiveFrameFormat::negotiate(frame_version)?;
    run_bridge(bridge.inner().clone(), move |bridge| {
        bridge.recover(&owner, format)
    })
    .await
}

fn require_terminal_window<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
) -> Result<(), String> {
    if window.label() == "main" {
        Ok(())
    } else {
        Err("The terminal belongs to the main application window.".into())
    }
}

async fn run_attached<T: Send + 'static>(
    bridge: Arc<Mutex<LocalSessions>>,
    owner: Attachment,
    operation: impl FnOnce(&mut LiveBridge, u32) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    run_bridge(bridge, move |bridge| bridge.attached(&owner, operation)).await
}

async fn run_keyboard<T: Send + 'static>(
    bridge: Arc<Mutex<LocalSessions>>,
    owner: Attachment,
    control: bool,
    operation: impl FnOnce(&mut LiveBridge, u32) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    if control {
        // A foreground startup command must remain interruptible.
        return run_input(bridge, owner, operation).await;
    }
    run_editor(bridge, owner, move |sessions, owner| {
        sessions.input(&owner, operation)
    })
    .await
}

async fn run_editor<T: Send + 'static>(
    bridge: Arc<Mutex<LocalSessions>>,
    owner: Attachment,
    operation: impl FnOnce(&mut LocalSessions, Attachment) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || {
        LocalSessions::editor_input(&bridge, owner, operation)
    })
    .await
    .map_err(|_| "session worker unavailable".to_string())?
}

async fn run_input<T: Send + 'static>(
    bridge: Arc<Mutex<LocalSessions>>,
    owner: Attachment,
    operation: impl FnOnce(&mut LiveBridge, u32) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    run_local(bridge, move |bridge| bridge.input(&owner, operation)).await
}

async fn run_local<T: Send + 'static>(
    bridge: Arc<Mutex<LocalSessions>>,
    operation: impl FnOnce(&mut LocalSessions) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || LocalSessions::with_lock(&bridge, operation))
        .await
        .map_err(|_| "session worker unavailable".to_string())?
}

// PTY creation, parsing and mutex contention run on the blocking pool, never
// on the window event thread or an async executor worker. No lock crosses await.
async fn run_bridge<B, T>(
    bridge: Arc<Mutex<B>>,
    operation: impl FnOnce(&mut B) -> Result<T, String> + Send + 'static,
) -> Result<T, String>
where
    B: Send + 'static,
    T: Send + 'static,
{
    tauri::async_runtime::spawn_blocking(move || {
        let mut bridge = bridge.lock().map_err(|_| "session unavailable")?;
        operation(&mut bridge)
    })
    .await
    .map_err(|_| "session worker unavailable".to_string())?
}
fn application<R: tauri::Runtime>(builder: tauri::Builder<R>) -> tauri::Builder<R> {
    #[cfg(target_os = "linux")]
    let builder = builder.manage(window_close::Guard::default());
    builder
        .manage(agent_workspace::Workspace::default())
        .manage(Arc::new(Mutex::new(organism::Window::default())))
        .manage(Arc::new(Mutex::new(shell_agent::ShellAgent::default())))
        .manage(Arc::new(Mutex::new(
            command_correction::Corrections::default(),
        )))
        .manage(Arc::new(Mutex::new(pane_git::PaneGit::default())))
        .manage(Arc::new(Mutex::new(DemoBridge::default())))
        .manage(Arc::new(Mutex::new(codex_ide::Ide::default())))
        .manage(Arc::new(Mutex::new(LocalSessions::default())))
        .manage(Arc::new(Mutex::new(
            command_history::CommandHistory::default(),
        )))
        .manage(Arc::new(Mutex::new(command_batch::Reviews::default())))
        .manage(Arc::new(Mutex::new(native_keyboard::Samples::default())))
        .manage(Arc::new(Mutex::new(native_ime::Requests::default())))
        .manage(Arc::new(Mutex::new(
            local_workflows::LocalWorkflows::default(),
        )))
        .manage(Arc::new(Mutex::new(
            notebook_panel::NotebookPanel::default(),
        )))
        .manage(Arc::new(
            Mutex::new(output_review::OutputReviews::default()),
        ))
        .manage(Arc::new(Mutex::new(vim9_workbench::Workbench::default())))
        .manage(Arc::new(Mutex::new(ssh_terminal::SshTerminal::default())))
        .manage(Arc::new(Mutex::new(workspace_close::State::default())))
        .manage(Arc::new(Mutex::new(ssh_files::Files::default())))
        .manage(Arc::new(
            Mutex::new(remote_desktop::WindowRemote::default()),
        ))
        .on_page_load(|webview, payload| {
            if webview.label() != "main" || payload.event() != PageLoadEvent::Started {
                return;
            }
            #[cfg(target_os = "linux")]
            codex_ide::retire(webview.state::<Arc<Mutex<codex_ide::Ide>>>().inner());
            webview
                .state::<agent_workspace::Workspace>()
                .retire_chat_renderer();
            if let Ok(mut agent) = webview
                .state::<Arc<Mutex<shell_agent::ShellAgent>>>()
                .lock()
            {
                agent.retire();
            }
            #[cfg(target_os = "linux")]
            companion::reset_work_card_subscriber();
            #[cfg(all(target_os = "linux", feature = "eva-handoff-recovery"))]
            webview
                .state::<agent_workspace::Workspace>()
                .reset_attention_subscriber();
            let sessions = webview.state::<Arc<Mutex<LocalSessions>>>();
            let Ok(mut sessions) = sessions.lock() else {
                return;
            };
            let retired = sessions.retire_renderer();
            if let Ok(mut requests) = webview.state::<Arc<Mutex<native_ime::Requests>>>().lock() {
                if retired.is_ok() {
                    requests.renderer_retired();
                } else {
                    requests.clear();
                }
            }
            if let Err(error) = retired {
                eprintln!("Cannot detach the previous local terminal view: {error}");
            }
        })
        .on_window_event(|window, event| {
            #[cfg(target_os = "linux")]
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                codex_ide::retire(window.state::<Arc<Mutex<codex_ide::Ide>>>().inner());
            }
            #[cfg(target_os = "linux")]
            if window_close::window_event(window, event) || companion::window_event(window, event) {
                return;
            }
            if window.label() == "main" {
                if let tauri::WindowEvent::Focused(active) = event {
                    if let Some(sessions) = window.try_state::<Arc<Mutex<LocalSessions>>>() {
                        if let Ok(mut sessions) = sessions.lock() {
                            sessions.notification_window_focus(*active);
                        }
                    }
                }
            }
            #[cfg(target_os = "linux")]
            if matches!(
                event,
                tauri::WindowEvent::Moved(_)
                    | tauri::WindowEvent::Resized(_)
                    | tauri::WindowEvent::ScaleFactorChanged { .. }
            ) {
                window_opacity::notify_refresh(window);
            }
            remote_desktop::window_event(window, event);
        })
        .invoke_handler(tauri::generate_handler![
            #[cfg(target_os = "linux")]
            codex_ide::codex_ide_open,
            #[cfg(target_os = "linux")]
            codex_ide::codex_ide_snapshot,
            #[cfg(target_os = "linux")]
            codex_ide::codex_ide_action,
            #[cfg(target_os = "linux")]
            codex_ide::codex_ide_close,
            #[cfg(target_os = "linux")]
            codex_ide::codex_ide_preview,
            #[cfg(target_os = "linux")]
            companion::eva_expression,
            #[cfg(target_os = "linux")]
            companion::eva_play_area,
            #[cfg(target_os = "linux")]
            companion::work_card::eva_work_card,
            #[cfg(target_os = "linux")]
            companion::work_card::eva_work_card_watch,
            #[cfg(target_os = "linux")]
            agent_workspace::eva_projects::eva_workspace_projects,
            #[cfg(target_os = "linux")]
            agent_workspace::eva_attention::eva_task_attention_list,
            #[cfg(all(target_os = "linux", feature = "eva-handoff-recovery"))]
            agent_workspace::workspace_attention_watch,
            demo_frame,
            acknowledge,
            open_shell,
            open_second_local_shell,
            list_local_shells,
            local_shell_working_directories,
            validate_local_shell_directories,
            activate_local_tab,
            #[cfg(target_os = "linux")]
            phone_tab_requests,
            #[cfg(target_os = "linux")]
            decline_phone_tab,
            attach_selected_local_shell,
            attach_shell,
            detach_shell,
            park_local_tab_for_ssh,
            poll_shell,
            subscribe_local_shell,
            observe_local_shell,
            observe_local_pane,
            resize_local_pane,
            pane_git::local_pane_directories,
            pane_git::changes::local_git_changes,
            terminal_notifications::configure_terminal_notifications,
            terminal_clipboard::begin_terminal_clipboard_scope,
            terminal_clipboard::read_terminal_paste,
            terminal_clipboard::tick_terminal_clipboard,
            cli::claim_startup_options,
            command_correction::configure_command_corrections,
            command_correction::request_command_correction,
            command_correction::inspect_correction_draft,
            command_correction::insert_command_correction,
            command_correction::review_command_correction,
            set_local_observer,
            set_local_observers,
            ack_local_stream,
            open_terminal_hyperlink,
            terminal_image_action,
            sample_terminal_stream,
            suspend_terminal_stream,
            copy_terminal_text,
            shell_status,
            history_shell,
            local_command_blocks,
            quick_select::quick_select,
            clear_local_completed,
            remove_local_completed,
            undo_local_completed,
            set_local_command_bookmark,
            recall_local_command,
            search_local_history,
            local_block_search::search_local_blocks,
            local_block_search::lines::filter_local_block_output,
            local_block_search::replace::replace_selection,
            local_block_search::replace::selection_prompt,
            local_block_search::replace::insert_selection,
            local_block_search::workspace::search_workspace_blocks,
            ack_shell,
            recover_shell,
            write_shell,
            resize_shell,
            resize_observed_local_pane,
            set_shell_window_pixels,
            key_shell,
            key_event_shell,
            text_strokes_shell,
            mouse_shell,
            cancel_codex_link,
            focus_shell,
            native_ime::refresh_terminal_ime_geometry,
            submit_local_chat,
            interrupt_local_chat,
            local_workflows::local_workflow_library,
            local_workflows::insert_local_workflow,
            shortcut_settings::read_shortcut_settings,
            remote_hosts::remote_hosts,
            shell_agent::shell_agent,
            ai_settings::edit_ai_settings,
            appearance::read_appearance,
            appearance::editor::create_terminal_theme,
            organism::organism_event,
            appearance::set_appearance,
            appearance::set_window_opacity,
            appearance::set_terminal_preferences,
            command_batch::prepare_local_command_batch,
            command_batch::insert_local_command_batch,
            command_batch::review_local_rerun,
            command_history::read_command_history,
            command_history::insert_command_history,
            text_shell,
            paste_shell,
            close_shell,
            close_local_pane,
            resolve_close_local_panes,
            retained_local_reload_owners,
            prepare_close_local_panes,
            commit_close_local_panes,
            cancel_close_local_panes,
            prepare_workspace_group_close,
            commit_workspace_group_close,
            cancel_workspace_group_close,
            agent_workspace::workspace_catalog,
            agent_workspace::workspace_navigation,
            agent_workspace::workspace_remove_cli,
            agent_workspace::workspace_attach,
            agent_workspace::workspace_terminal,
            agent_workspace::workspace_chat,
            agent_workspace::workspace_native,
            agent_workspace::workspace_mission,
            agent_workspace::workspace_tools,
            agent_workspace::workspace_queue,
            agent_workspace::workspace_remote,
            agent_workspace::workspace_project_working_set,
            agent_workspace::workspace_project_terminal,
            agent_workspace::workspace_project_attach,
            notebook_panel::local_notebook,
            output_review::compare_local_output,
            output_review::export_local_output,
            output_review::export_selected_local_commands,
            vim9_workbench::local_vim9,
            vim9_workbench::shell::watch_vim9_shell,
            ssh_terminal::ssh_terminal,
            ssh_files::ssh_files,
            remote_desktop::remote_desktop
        ])
}

fn main() {
    if let Some(result) =
        jterm_core::vim9::forward_shell_vim(&std::env::args_os().skip(1).collect::<Vec<_>>())
    {
        let code = result.unwrap_or_else(|error| {
            eprintln!("aether: {error}");
            1
        });
        std::process::exit(code.clamp(0, 255));
    }
    #[cfg(target_os = "linux")]
    if let Some(code) = browser_eva::run_if_requested() {
        std::process::exit(code);
    }
    let mut args = std::env::args_os().skip(1);
    if args.next().as_deref() == Some(std::ffi::OsStr::new("--jterm-files-rpc"))
        && args.next().is_none()
    {
        if let Err(error) = tauri_terminal_frame_bridge::remote_files::serve(
            std::io::stdin().lock(),
            std::io::stdout().lock(),
        ) {
            eprintln!("aether files helper: {error}");
            std::process::exit(1);
        }
        return;
    }
    jterm_core::identity::init(jterm_core::identity::AppIdentity {
        app_name: "aether",
        app_id: "local.jterm.frame-lab",
        app_version: env!("CARGO_PKG_VERSION"),
    });
    if let Some(code) = jterm_core::agent_workspace::run_embedded_if_requested() {
        std::process::exit(code);
    }
    match cli::prepare() {
        Ok(Some(code)) => std::process::exit(code),
        Ok(None) => {}
        Err(error) => {
            eprintln!("aether: {error}\nTry 'aether --help' for usage.");
            std::process::exit(2);
        }
    }
    ai_settings::initialize();
    let builder = application(tauri::Builder::default());
    #[cfg(target_os = "linux")]
    let builder = builder.setup(|app| {
        if let Some(window) = app.get_webview_window("main") {
            window_opacity::apply_now(&window, appearance::saved_opacity())?;
            window_opacity::observe_display(&window)?;
            let launch = cli::launch_options();
            if launch.safe_mode && launch.title.is_none() {
                window.set_title("Aether · Safe mode")?;
            }
            if let Some(title) = &launch.title {
                window.set_title(title)?;
            }
            if launch.fullscreen {
                window.set_fullscreen(true)?;
            }
            if launch.maximized {
                window.maximize()?;
            }
            let keyboard = app
                .state::<Arc<Mutex<native_keyboard::Samples>>>()
                .inner()
                .clone();
            let ime_requests = app
                .state::<Arc<Mutex<native_ime::Requests>>>()
                .inner()
                .clone();
            let software = webkit_renderer::prefer_software();
            app.manage(webkit_renderer::StreamPolicy { software });
            window.with_webview(move |platform| {
                use webkit2gtk::{
                    HardwareAccelerationPolicy, InputMethodContextExt, SettingsExt, WebViewExt,
                };
                // Change only the terminal view, never the process environment.
                if software {
                    if let Some(settings) = WebViewExt::settings(&platform.inner()) {
                        settings
                            .set_hardware_acceleration_policy(HardwareAccelerationPolicy::Never);
                    }
                }
                native_folder_picker::install(&platform.inner());
                native_title::install(&platform.inner(), launch);
                native_keyboard::install(&platform.inner(), keyboard);
                native_ime::install(&platform.inner(), ime_requests);
                if let Some(context) = platform.inner().input_method_context() {
                    // Wry disables preedit for generic popup positioning.
                    // Terminal composition needs native start/update events to
                    // capture its attachment before a later commit. Preserve
                    // that boundary instead of admitting anonymous end events.
                    context.set_enable_preedit(true);
                }
            })?;
        }
        if companion::startup().enabled() {
            if let Some(window) = app.get_webview_window("main") {
                companion::install(&window)?;
            }
        }
        Ok(())
    });
    let mut context = tauri::generate_context!();
    #[cfg(target_os = "linux")]
    for window in &mut context.config_mut().app.windows {
        if window.label == "main" {
            window.transparent = true;
            if cli::launch_options().safe_mode {
                window.incognito = true;
            }
        }
    }
    builder
        .build(context)
        .expect("Tauri runtime")
        .run(|_, _| {});
}

#[cfg(test)]
mod ipc_tests;
