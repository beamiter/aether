//! File projects in the main window, independent of terminal attachments.
mod cross_project;
mod directory;
mod follow;
mod transfer;
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::Manager;
use tauri_terminal_frame_bridge::{
    file_reference::*,
    remote_files::{
        self, child_path, decode_transfer, exchange, file_version, valid_name, valid_stamp,
        ChangeOutcome, ManageEntry, ManagedPage, SelectedEntry, SelectedFolder,
    },
    semantic::Attachment,
    terminal_transport::ssh::{Endpoint, Relay},
};
use uuid::Uuid;

const MAX_FILE_SELECTION: usize = 64;
const MAX_OPEN_PROJECTS: usize = 8;

#[derive(Default)]
pub(crate) struct Files {
    connections: HashMap<Uuid, Connection>,
    active: Option<Uuid>,
    clipboard_origin: Option<Uuid>,
    cross_transfer: Option<CrossTransfer>,
    choosing_folder: bool,
    download_directory: Option<PathBuf>,
    terminal_directory: Option<TerminalDirectory>,
    terminal_follow_project: Option<Uuid>,
}

struct TerminalDirectory {
    token: Uuid,
    selection: Selection,
    directory: Arc<File>,
    terminal_owner: Option<Option<Attachment>>,
    expires: Instant,
}

struct Connection {
    pinned_route: Option<crate::ssh_terminal::directory::FilesRoute>,
    transfer: Option<transfer::Transfer>,
    streamed_transfers: bool,
    directory_transfer: Option<directory::Transfer>,
    directory_transfers: bool,
    relay: Option<Relay>,
    current: Folder,
    root_stamp: Option<String>,
    clipboard: Option<Clipboard>,
}

struct CrossTransfer {
    origin: Uuid,
    destination: Uuid,
    job: cross_project::Job,
}

#[derive(Clone)]
struct Clipboard {
    cut: bool,
    sources: Vec<ClipboardEntry>,
}

#[derive(Clone)]
struct ClipboardEntry {
    source: SelectedEntry,
    kind: EntryKind,
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum LocationKind {
    Local,
    Ssh,
    Docker,
}

#[derive(Clone, Serialize)]
struct ProjectOption {
    terminal_follow: bool,
    location: LocationKind,
    project: SshProject,
}

#[derive(Clone, Serialize)]
pub(crate) struct Folder {
    terminal_follow: bool,
    project: SshProject,
    location: LocationKind,
    page_id: Uuid,
    directory: ManagedPage,
    projects: Vec<ProjectOption>,
    clipboard_count: usize,
    streamed_transfers: bool,
    directory_transfers: bool,
}

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Selection {
    view: String,
    page_id: Uuid,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Navigation {
    Refresh,
    Parent,
    Next,
    Enter { name: String },
    Go { path: String },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Management {
    NewFile { name: String },
    Rename { name: String, new_name: String },
    Delete { names: Vec<String> },
    Capture { names: Vec<String>, cut: bool },
    Paste,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Action {
    TerminalDirectory {
        terminal: Attachment,
        selection: Option<Selection>,
        #[serde(default)]
        force: bool,
    },
    Inspect,
    TransferBeginUpload {
        selection: Selection,
        name: String,
        bytes: u64,
    },
    TransferUploadChunk {
        view: String,
        id: Uuid,
        offset: u64,
        base64: String,
    },
    TransferFinishUpload {
        view: String,
        id: Uuid,
    },
    TransferBeginDownload {
        selection: Selection,
        name: String,
        expected: Option<FileVersion>,
    },
    TransferDownloadChunk {
        view: String,
        id: Uuid,
    },
    TransferFinishDownload {
        view: String,
        id: Uuid,
    },
    TransferCancel {
        view: String,
        id: Uuid,
    },
    TransferStatus {
        view: String,
        id: Uuid,
    },
    DirectoryBeginUpload {
        selection: Selection,
    },
    DirectoryBeginDownload {
        selection: Selection,
        name: String,
    },
    DirectoryStep {
        view: String,
        id: Uuid,
    },
    DirectoryFinish {
        view: String,
        id: Uuid,
    },
    DirectoryCancel {
        view: String,
        id: Uuid,
    },
    Open {
        host: String,
        root: String,
        #[serde(default)]
        owner: Option<String>,
    },
    OpenDocker {
        container: String,
        root: String,
        #[serde(default)]
        owner: Option<String>,
    },
    OpenLocal {
        #[serde(default)]
        owner: Option<String>,
    },
    SelectProject {
        owner: String,
        view: String,
    },
    PrepareTerminalDirectory {
        selection: Selection,
    },
    ReleaseTerminalDirectory {
        token: Uuid,
    },
    Close {
        view: String,
    },
    Browse {
        selection: Selection,
        navigation: Navigation,
    },
    Read {
        selection: Selection,
        name: String,
        preview: bool,
        expected: Option<FileVersion>,
    },
    Upload {
        selection: Selection,
        name: String,
        base64: String,
    },
    CreateDirectory {
        selection: Selection,
        name: String,
    },
    Manage {
        selection: Selection,
        management: Management,
    },
    CrossProjectStep {
        view: String,
        id: Uuid,
    },
    CrossProjectCancel {
        view: String,
        id: Uuid,
    },
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum ResultView {
    Transfer {
        progress: transfer::Progress,
    },
    DirectoryTransfer {
        progress: directory::Progress,
    },
    TerminalDirectoryUnchanged,
    DirectorySelectionCancelled,
    TerminalDirectory {
        token: Uuid,
    },
    TerminalDirectoryReleased,
    CrossTransfer {
        progress: cross_project::Progress,
        clipboard_count: usize,
    },
    Closed,
    Folder {
        folder: Folder,
    },
    Preview {
        preview: FilePreview,
    },
    Download {
        reference: FileReference,
        base64: String,
    },
    Uploaded {
        reference: FileReference,
    },
    CreatedDirectory {
        project: SshProject,
        path: String,
    },
    Managed {
        project: SshProject,
        changed: usize,
        failures: Vec<String>,
        clipboard_count: usize,
    },
}

#[tauri::command]
pub(crate) async fn ssh_files<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    action: Action,
    files: tauri::State<'_, Arc<Mutex<Files>>>,
) -> Result<ResultView, String> {
    super::require_terminal_window(&window)?;
    match action {
        Action::TerminalDirectory {
            terminal,
            selection,
            force,
        } => {
            return follow::terminal_directory(
                &window,
                files.inner().clone(),
                terminal,
                selection,
                force,
            )
            .await;
        }
        Action::DirectoryBeginUpload { selection } => {
            return choose_folder(
                &window,
                files.inner().clone(),
                FolderRequest::Upload(selection),
            )
            .await;
        }
        Action::OpenLocal { owner } => {
            return choose_folder(
                &window,
                files.inner().clone(),
                FolderRequest::Project(owner),
            )
            .await;
        }
        _ => {}
    }
    let downloads = if matches!(
        &action,
        Action::TransferBeginDownload { .. } | Action::DirectoryBeginDownload { .. }
    ) {
        Some(
            window
                .path()
                .download_dir()
                .map_err(|_| "The native Downloads directory is unavailable.")?,
        )
    } else {
        None
    };
    super::run_bridge(files.inner().clone(), move |files| {
        if let Some(downloads) = downloads {
            files.download_directory = Some(downloads);
        }
        files.execute(action)
    })
    .await
}

#[derive(Clone)]
enum FolderRequest {
    Project(Option<String>),
    Upload(Selection),
}

async fn choose_folder<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    state: Arc<Mutex<Files>>,
    request: FolderRequest,
) -> Result<ResultView, String> {
    let claim = request.clone();
    super::run_bridge(state.clone(), move |files| {
        if files.choosing_folder || files.cross_transfer.is_some() {
            return Err("Finish selecting or transferring the current folder first.".into());
        }
        match claim {
            FolderRequest::Project(owner) => files.check_project_owner(owner.as_deref())?,
            FolderRequest::Upload(selection) => {
                files.selected(&selection)?.require_directory_streaming()?
            }
        }
        files.choosing_folder = true;
        Ok(())
    })
    .await?;
    let reservation = FolderChoice(state.clone());
    let (title, accept) = match request {
        FolderRequest::Project(_) => ("Choose a local project folder", "Open"),
        FolderRequest::Upload(_) => ("Choose a folder to upload", "Upload"),
    };
    let Some(path) = directory::choose_folder(window, title, accept).await? else {
        return Ok(ResultView::DirectorySelectionCancelled);
    };
    let result = super::run_bridge(state, move |files| {
        if files.cross_transfer.is_some() {
            return Err("Finish or cancel the cross-project transfer first.".into());
        }
        match request {
            FolderRequest::Project(owner) => {
                let root = path
                    .into_os_string()
                    .into_string()
                    .map_err(|_| "Choose a UTF-8 project path.")?;
                let result = files.open_project(
                    LocationKind::Local,
                    "Local".into(),
                    root,
                    owner.as_deref(),
                )?;
                Ok(files.decorate(result))
            }
            FolderRequest::Upload(selection) => {
                files.selected(&selection)?.begin_directory_upload(path)
            }
        }
    })
    .await;
    drop(reservation);
    result
}

struct FolderChoice(Arc<Mutex<Files>>);

impl Drop for FolderChoice {
    fn drop(&mut self) {
        if let Ok(mut files) = self.0.lock() {
            files.choosing_folder = false;
        }
    }
}

impl Files {
    fn execute(&mut self, action: Action) -> Result<ResultView, String> {
        if self.cross_transfer.is_some()
            && !matches!(
                &action,
                Action::CrossProjectStep { .. }
                    | Action::CrossProjectCancel { .. }
                    | Action::Inspect
                    | Action::Close { .. }
            )
        {
            return Err("Finish or cancel the cross-project transfer first.".into());
        }
        let result = self.dispatch(action)?;
        Ok(self.decorate(result))
    }

    fn decorate(&self, mut result: ResultView) -> ResultView {
        let clipboard_count = self.clipboard_count();
        match &mut result {
            ResultView::Folder { folder } => {
                folder.terminal_follow =
                    self.active == self.terminal_follow_project && self.active.is_some();
                folder.clipboard_count = clipboard_count;
                folder.projects = self.projects();
            }
            ResultView::Managed {
                clipboard_count: count,
                ..
            }
            | ResultView::CrossTransfer {
                clipboard_count: count,
                ..
            } => {
                *count = clipboard_count;
            }
            _ => {}
        }
        result
    }

    fn dispatch(&mut self, action: Action) -> Result<ResultView, String> {
        match action {
            Action::TerminalDirectory { .. } => {
                Err("Terminal directory requires a native live-shell observation.".into())
            }
            Action::Inspect => {
                self.retire_cross_transfer();
                self.terminal_directory = None;
                for connection in self.connections.values_mut() {
                    connection.retire_transfer();
                    connection.retire_directory_transfer();
                    // Renderer initialization revokes its predecessor's
                    // queued requests as well as its owned transfer stage.
                    connection.current.project.view = Uuid::new_v4().to_string();
                    connection.current.page_id = Uuid::new_v4();
                }
                Ok(self.active_folder())
            }
            Action::TransferBeginUpload {
                selection,
                name,
                bytes,
            } => self.selected(&selection)?.begin_upload(name, bytes),
            Action::TransferUploadChunk {
                view,
                id,
                offset,
                base64,
            } => self.view(&view)?.upload_chunk(id, offset, base64),
            Action::TransferFinishUpload { view, id } => self.view(&view)?.finish_upload(id),
            Action::TransferBeginDownload {
                selection,
                name,
                expected,
            } => {
                let downloads = self
                    .download_directory
                    .clone()
                    .ok_or("The native Downloads directory is unavailable.")?;
                self.selected(&selection)?
                    .begin_download(name, expected, &downloads)
            }
            Action::TransferDownloadChunk { view, id } => self.view(&view)?.download_chunk(id),
            Action::TransferFinishDownload { view, id } => self.view(&view)?.finish_download(id),
            Action::TransferCancel { view, id } => self.view(&view)?.cancel_transfer(id),
            Action::TransferStatus { view, id } => self.view(&view)?.transfer_status(id),
            Action::DirectoryBeginUpload { .. } => {
                Err("Choose the local folder in the native chooser.".into())
            }
            Action::DirectoryBeginDownload { selection, name } => {
                let downloads = self
                    .download_directory
                    .clone()
                    .ok_or("The native Downloads directory is unavailable.")?;
                self.selected(&selection)?
                    .begin_directory_download(name, &downloads)
            }
            Action::DirectoryStep { view, id } => self.view(&view)?.directory_step(id),
            Action::DirectoryFinish { view, id } => self.view(&view)?.directory_finish(id),
            Action::DirectoryCancel { view, id } => self.view(&view)?.directory_cancel(id),
            Action::Open { host, root, owner } => {
                self.open_project(LocationKind::Ssh, host, root, owner.as_deref())
            }
            Action::OpenDocker {
                container,
                root,
                owner,
            } => self.open_project(LocationKind::Docker, container, root, owner.as_deref()),
            Action::OpenLocal { .. } => {
                Err("Choose the local project in the native folder chooser.".into())
            }
            Action::SelectProject { owner, view } => {
                self.view(&owner)?.require_idle()?;
                let id = self
                    .connections
                    .iter()
                    .find(|(_, connection)| connection.current.project.view == view)
                    .map(|(id, _)| *id)
                    .ok_or("That file project is no longer open.")?;
                self.activate_connection(id);
                Ok(self.active_folder())
            }
            Action::PrepareTerminalDirectory { selection } => {
                self.prepare_terminal_directory(selection)
            }
            Action::ReleaseTerminalDirectory { token } => {
                if self
                    .terminal_directory
                    .as_ref()
                    .is_some_and(|directory| directory.token == token)
                {
                    self.terminal_directory = None;
                }
                Ok(ResultView::TerminalDirectoryReleased)
            }
            Action::Close { view } => {
                self.view(&view)?;
                self.retire_cross_transfer();
                self.terminal_directory = None;
                let id = self.active.take().unwrap();
                self.remove_connection(id);
                let next = self
                    .connections
                    .iter()
                    .min_by(|(_, left), (_, right)| {
                        project_key(&left.current).cmp(&project_key(&right.current))
                    })
                    .map(|(id, _)| *id);
                if let Some(id) = next {
                    self.activate_connection(id);
                }
                Ok(self.active_folder())
            }
            Action::Browse {
                selection,
                navigation,
            } => self.selected(&selection)?.browse(navigation),
            Action::Read {
                selection,
                name,
                preview,
                expected,
            } => self.selected(&selection)?.read(name, preview, expected),
            Action::Upload {
                selection,
                name,
                base64,
            } => self.selected(&selection)?.upload(name, base64),
            Action::CreateDirectory { selection, name } => {
                let c = self.selected(&selection)?;
                c.require_idle()?;
                let path = child_path(&c.current.directory.path, &name)?;
                match c.call(FileCommand::CreateDirectory { path: path.clone() })? {
                    FileReply::CreatedDirectory { path: confirmed } if confirmed == path => {
                        Ok(ResultView::CreatedDirectory {
                            project: c.current.project.clone(),
                            path,
                        })
                    }
                    _ => {
                        Err("SSH directory creation was not confirmed. Refresh the folder.".into())
                    }
                }
            }
            Action::Manage {
                selection,
                management,
            } => self.manage_project(selection, management),
            Action::CrossProjectStep { view, id } => self.advance_cross_transfer(&view, id, false),
            Action::CrossProjectCancel { view, id } => self.advance_cross_transfer(&view, id, true),
        }
    }

    fn open_project(
        &mut self,
        location: LocationKind,
        name: String,
        root: String,
        owner: Option<&str>,
    ) -> Result<ResultView, String> {
        self.check_project_owner(owner)?;
        if !root.starts_with('/') || root.len() > MAX_FILE_REFERENCE_PATH_BYTES {
            return Err("Choose an absolute project directory.".into());
        }
        self.open_project_path(location, name, root)
    }

    fn check_project_owner(&self, owner: Option<&str>) -> Result<(), String> {
        if self
            .active_connection()
            .map(|connection| connection.current.project.view.as_str())
            != owner
        {
            return Err("The active file project changed. Reopen the project chooser.".into());
        }
        if let Some(connection) = self.active_connection() {
            connection.require_idle()?;
        }
        Ok(())
    }

    fn open_project_path(
        &mut self,
        location: LocationKind,
        name: String,
        root: String,
    ) -> Result<ResultView, String> {
        let host = name.trim().to_owned();
        let root = root.trim_end_matches('/');
        let root = if root.is_empty() { "/" } else { root }.to_owned();
        let previous = self
            .connections
            .iter()
            .find(|(_, connection)| {
                let folder = &connection.current;
                folder.location == location
                    && folder.project.host == host
                    && folder.project.root == root
            })
            .map(|(id, connection)| (*id, connection.relay.is_some()));
        if let Some((id, true)) = previous {
            self.activate_connection(id);
            return Ok(self.active_folder());
        }
        if previous.is_none() && self.connections.len() == MAX_OPEN_PROJECTS {
            return Err("Close a file project before opening another (limit 8).".into());
        }
        let connection = Connection::open_project(location, host, root)?;
        if let Some((id, false)) = previous {
            self.remove_connection(id);
        }
        self.install_connection(connection);
        Ok(self.active_folder())
    }

    fn install_connection(&mut self, connection: Connection) {
        let id = Uuid::new_v4();
        self.terminal_directory = None;
        self.connections.insert(id, connection);
        self.active = Some(id);
    }

    fn remove_connection(&mut self, id: Uuid) {
        if self.clipboard_origin == Some(id) {
            self.clipboard_origin = None;
        }
        if self.terminal_follow_project == Some(id) {
            self.terminal_follow_project = None;
        }
        self.connections.remove(&id);
    }

    fn activate_connection(&mut self, id: Uuid) {
        if self.active != Some(id) {
            self.terminal_directory = None;
            self.connections.get_mut(&id).unwrap().current.page_id = Uuid::new_v4();
            self.active = Some(id);
        }
    }

    fn prepare_terminal_directory(&mut self, selection: Selection) -> Result<ResultView, String> {
        let active = self.selected(&selection)?;
        active.require_idle()?;
        let folder = &active.current;
        if folder.location != LocationKind::Local {
            return Err("Choose a local project folder to open a terminal here.".into());
        }
        let selected = SelectedFolder {
            path: folder.directory.path.clone(),
            stamp: folder
                .directory
                .folder_stamp
                .clone()
                .ok_or("Refresh the local folder.")?,
        };
        let directory = remote_files::pin_local_project_folder(&folder.project.root, &selected)?;
        let token = Uuid::new_v4();
        self.terminal_directory = Some(TerminalDirectory {
            token,
            selection,
            directory: Arc::new(directory),
            terminal_owner: None,
            expires: Instant::now() + Duration::from_secs(90),
        });
        Ok(ResultView::TerminalDirectory { token })
    }

    pub(crate) fn bind_terminal_directory(
        &mut self,
        token: Uuid,
        owner: Option<&Attachment>,
        check_source: impl FnOnce() -> Result<(), String>,
    ) -> Result<Arc<File>, String> {
        let active = self
            .active
            .and_then(|id| self.connections.get(&id))
            .map(|connection| &connection.current);
        let grant = self
            .terminal_directory
            .as_mut()
            .filter(|grant| {
                grant.token == token
                    && Instant::now() < grant.expires
                    && active.is_some_and(|folder| {
                        folder.project.view == grant.selection.view
                            && folder.page_id == grant.selection.page_id
                    })
                    && grant
                        .terminal_owner
                        .as_ref()
                        .is_none_or(|bound| bound.as_ref() == owner)
            })
            .ok_or("The requested local folder changed. Select it again in Files.")?;
        // Only the first request must own the current reader. On a lost IPC
        // receipt the new tab may already be active. A retry still needs this
        // exact token, page and original owner, and activation checks the PTY.
        if grant.terminal_owner.is_none() {
            check_source()?;
            grant.terminal_owner = Some(owner.cloned());
        }
        Ok(grant.directory.clone())
    }

    fn active_connection(&self) -> Option<&Connection> {
        self.active.and_then(|id| self.connections.get(&id))
    }

    fn active_folder(&self) -> ResultView {
        self.active_connection()
            .map_or(ResultView::Closed, Connection::folder)
    }

    fn projects(&self) -> Vec<ProjectOption> {
        let mut folders: Vec<&Folder> = self
            .connections
            .values()
            .map(|connection| &connection.current)
            .collect();
        folders.sort_by(|left, right| project_key(left).cmp(&project_key(right)));
        folders
            .into_iter()
            .map(|folder| ProjectOption {
                terminal_follow: self
                    .terminal_follow_project
                    .and_then(|id| self.connections.get(&id))
                    .is_some_and(|connection| {
                        connection.current.project.view == folder.project.view
                    }),
                location: folder.location,
                project: folder.project.clone(),
            })
            .collect()
    }

    fn clipboard_count(&self) -> usize {
        self.clipboard_origin
            .and_then(|origin| self.connections.get(&origin))
            .and_then(|connection| connection.clipboard.as_ref())
            .map_or(0, |clipboard| clipboard.sources.len())
    }

    fn manage_project(
        &mut self,
        selection: Selection,
        management: Management,
    ) -> Result<ResultView, String> {
        let destination = self.active.ok_or("Open a file project first.")?;
        self.selected(&selection)?.require_idle()?;
        let capturing = matches!(management, Management::Capture { .. });
        if matches!(management, Management::Paste) {
            let origin = self
                .clipboard_origin
                .ok_or("Copy or cut file entries first.")?;
            if origin != destination {
                let (source, target) = self.project_pair(origin, destination)?;
                let clipboard = source
                    .clipboard
                    .clone()
                    .filter(|clipboard| !clipboard.sources.is_empty())
                    .ok_or("Copy or cut file entries first.")?;
                let job = cross_project::Job::begin(source, target, clipboard)?;
                let progress = job.progress();
                self.cross_transfer = Some(CrossTransfer {
                    origin,
                    destination,
                    job,
                });
                return Ok(ResultView::CrossTransfer {
                    progress,
                    clipboard_count: 0,
                });
            }
        }
        let result = self.selected(&selection)?.manage(management)?;
        if capturing {
            if let Some(previous) = self
                .clipboard_origin
                .replace(destination)
                .filter(|id| *id != destination)
            {
                if let Some(connection) = self.connections.get_mut(&previous) {
                    connection.clipboard = None;
                }
            }
        }
        Ok(result)
    }

    fn project_pair(
        &mut self,
        origin: Uuid,
        destination: Uuid,
    ) -> Result<(&mut Connection, &mut Connection), String> {
        if origin == destination {
            return Err("Choose a different file project as the destination.".into());
        }
        match self.connections.get_disjoint_mut([&origin, &destination]) {
            [Some(source), Some(target)] => Ok((source, target)),
            _ => Err("The source or destination file project is no longer open.".into()),
        }
    }

    fn advance_cross_transfer(
        &mut self,
        view: &str,
        id: Uuid,
        cancel: bool,
    ) -> Result<ResultView, String> {
        self.view(view)?;
        if !self.cross_transfer.as_ref().is_some_and(|transfer| {
            transfer.job.id() == id && self.active == Some(transfer.destination)
        }) {
            return Err("The cross-project transfer changed.".into());
        }
        let mut transfer = self.cross_transfer.take().unwrap();
        let (source, target) = self.project_pair(transfer.origin, transfer.destination)?;
        let operation = if cancel {
            transfer.job.cancel(source, target)
        } else {
            transfer.job.step(source, target)
        };
        if let Err(error) = operation {
            let _ = transfer.job.cancel(source, target);
            return Err(error);
        }
        let progress = transfer.job.progress();
        if progress.state == "running" {
            self.cross_transfer = Some(transfer);
        }
        Ok(ResultView::CrossTransfer {
            progress,
            clipboard_count: 0,
        })
    }

    fn retire_cross_transfer(&mut self) {
        if let Some(mut transfer) = self.cross_transfer.take() {
            if let Ok((source, target)) = self.project_pair(transfer.origin, transfer.destination) {
                let _ = transfer.job.cancel(source, target);
            }
        }
    }

    fn view(&mut self, view: &str) -> Result<&mut Connection, String> {
        self.active
            .and_then(|id| self.connections.get_mut(&id))
            .filter(|connection| connection.current.project.view == view)
            .ok_or_else(|| "The file project changed. Start a fresh transfer.".into())
    }

    fn selected(&mut self, selection: &Selection) -> Result<&mut Connection, String> {
        self.active
            .and_then(|id| self.connections.get_mut(&id))
            .filter(|c| {
                c.current.project.view == selection.view && c.current.page_id == selection.page_id
            })
            .ok_or_else(|| "The folder selection changed. Refresh the folder.".into())
    }
}

fn project_key(folder: &Folder) -> (&str, &str, &str) {
    (
        &folder.project.host,
        &folder.project.root,
        &folder.project.view,
    )
}

fn connect_project(location: LocationKind, host: &str) -> Result<Relay, String> {
    match location {
        LocationKind::Local => Endpoint::local_files_self(),
        LocationKind::Ssh => {
            let helper = std::env::var_os("AETHER_SSH_TERMINAL_HELPER").map(PathBuf::from);
            Endpoint::files(host, helper.as_deref())?
                .connect()
                .map_err(|error| error.to_string())
        }
        LocationKind::Docker => {
            let helper = match std::env::var_os("AETHER_DOCKER_FILES_HELPER") {
                Some(path) => PathBuf::from(path),
                None => std::env::current_exe()
                    .map_err(|error| error.to_string())?
                    .with_file_name("aether-terminal-host"),
            };
            Endpoint::docker_files(host, &helper)
        }
    }
}

fn checked_page(page: ManagedPage, path: &str) -> Result<ManagedPage, String> {
    let mut names = HashSet::new();
    if page.path != path
        || page.entries.len() > MAX_DIRECTORY_ENTRIES
        || page.entries.iter().any(|e| {
            !valid_name(&e.name)
                || !names.insert(&e.name)
                || match &e.stamp {
                    Some(stamp) => {
                        page.folder_stamp.is_some() && !valid_stamp(stamp)
                            || page.folder_stamp.is_none()
                    }
                    None => page.folder_stamp.is_some(),
                }
        })
        || page
            .folder_stamp
            .as_deref()
            .is_some_and(|stamp| !valid_stamp(stamp))
        || page
            .next
            .as_ref()
            .is_some_and(|s| s.len() != 32 || !s.bytes().all(|b| b.is_ascii_hexdigit()))
    {
        return Err("Invalid SSH directory reply.".into());
    }
    Ok(page)
}

impl Connection {
    fn open_project(location: LocationKind, host: String, root: String) -> Result<Self, String> {
        let relay = connect_project(location, &host)?;
        Self::from_relay(location, host, root, relay, None)
    }
    fn open_pinned(route: crate::ssh_terminal::directory::FilesRoute) -> Result<Self, String> {
        let relay = route.connect()?;
        let connection = Self::from_relay(
            LocationKind::Ssh,
            route.destination.clone(),
            route.root.clone(),
            relay,
            Some(route.clone()),
        )?;
        if connection.root_stamp.as_deref() != Some(&route.stamp) {
            return Err("The terminal Files root changed.".into());
        }
        Ok(connection)
    }
    fn from_relay(
        location: LocationKind,
        host: String,
        root: String,
        mut relay: Relay,
        pinned_route: Option<crate::ssh_terminal::directory::FilesRoute>,
    ) -> Result<Self, String> {
        let page = remote_files::open_project(&mut relay, root.clone()).map_err(|_| {
            "Could not open the file project. Check the connection and file helper."
        })??;
        let directory = checked_page(page, "")?;
        let project = SshProject {
            host,
            root,
            view: Uuid::new_v4().to_string(),
        };
        let streamed_transfers = directory.stream.as_ref().is_some_and(|capability| {
            capability.version == 3
                && capability.max_bytes == remote_files::MAX_STREAM_BYTES
                && capability.chunk_bytes == remote_files::STREAM_CHUNK_BYTES as u32
        });
        let directory_transfers = directory
            .directory_stream
            .as_ref()
            .is_some_and(directory::supported);
        Ok(Self {
            pinned_route,
            transfer: None,
            streamed_transfers,
            directory_transfer: None,
            directory_transfers,
            relay: Some(relay),
            clipboard: None,
            root_stamp: directory.folder_stamp.clone(),
            current: Folder {
                terminal_follow: false,
                project,
                location,
                page_id: Uuid::new_v4(),
                directory,
                projects: Vec::new(),
                clipboard_count: 0,
                streamed_transfers,
                directory_transfers,
            },
        })
    }
    fn folder(&self) -> ResultView {
        ResultView::Folder {
            folder: {
                let mut folder = self.current.clone();
                folder.streamed_transfers = self.streaming();
                folder.directory_transfers = self.directory_streaming();
                folder
            },
        }
    }
    fn call(&mut self, command: FileCommand) -> Result<FileReply, String> {
        self.call_transport(|relay| exchange(relay, command))
    }
    fn call_transport<T>(
        &mut self,
        operation: impl FnOnce(&mut Relay) -> std::io::Result<Result<T, String>>,
    ) -> Result<T, String> {
        let relay = self
            .relay
            .as_mut()
            .ok_or("SSH Files disconnected. Close the project and reopen it.")?;
        match operation(relay) {
            Ok(result) => result,
            Err(_) => {
                self.relay = None;
                Err(
                    "SSH Files disconnected. Reopen the project to check the last operation."
                        .into(),
                )
            }
        }
    }
    fn entry(&self, name: &str, kind: EntryKind) -> Result<String, String> {
        let dir = &self.current.directory;
        if !dir.entries.iter().any(|e| e.kind == kind && e.name == name) {
            return Err("Select an entry in the current SSH folder.".into());
        }
        child_path(&dir.path, name)
    }
    fn browse(&mut self, navigation: Navigation) -> Result<ResultView, String> {
        self.require_idle()?;
        let dir = &self.current.directory;
        let path = match &navigation {
            Navigation::Parent => dir.path.rsplit_once('/').map_or("", |(p, _)| p).to_owned(),
            Navigation::Enter { name } => self.entry(name, EntryKind::Directory)?,
            Navigation::Refresh | Navigation::Next => dir.path.clone(),
            Navigation::Go { path } => path.clone(),
        };
        let command = if matches!(navigation, Navigation::Next) {
            FileCommand::More {
                path: path.clone(),
                cursor: dir
                    .next
                    .clone()
                    .ok_or("No further SSH directory entries.")?,
            }
        } else {
            FileCommand::List { path: path.clone() }
        };
        let managed = dir.folder_stamp.is_some();
        let page = self.call_transport(|relay| remote_files::list_page(relay, managed, command))?;
        let page = checked_page(page, &path)?;
        self.current.directory = page;
        self.current.page_id = Uuid::new_v4();
        Ok(self.folder())
    }
    fn reference(&self, path: String, version: FileVersion) -> FileReference {
        FileReference::SshProject {
            project: self.current.project.clone(),
            path,
            version,
        }
    }
    fn read(
        &mut self,
        name: String,
        preview: bool,
        expected: Option<FileVersion>,
    ) -> Result<ResultView, String> {
        self.require_idle()?;
        let path = self.entry(&name, EntryKind::File)?;
        let FileReply::Contents {
            path: confirmed,
            version,
            base64,
        } = self.call(FileCommand::Read {
            path: path.clone(),
            preview,
        })?
        else {
            return Err("Missing SSH file snapshot.".into());
        };
        let limit = if preview {
            MAX_TEXT_PREVIEW_BYTES
        } else {
            MAX_FILE_TRANSFER_BYTES
        };
        let bytes = decode_transfer(&base64, limit)?;
        if confirmed != path || file_version(&bytes) != version {
            return Err("SSH file snapshot identity or checksum did not match.".into());
        }
        if expected.as_ref().is_some_and(|old| *old != version) {
            return Err(
                "SSH file changed since preview. Preview it again to download that version.".into(),
            );
        }
        let reference = self.reference(path, version);
        if preview {
            let text = String::from_utf8(bytes)
                .ok()
                .filter(|s| !s.contains('\0'))
                .ok_or("Choose a UTF-8 text file for preview or download the original bytes.")?;
            Ok(ResultView::Preview {
                preview: FilePreview { reference, text },
            })
        } else {
            Ok(ResultView::Download { reference, base64 })
        }
    }
    fn upload(&mut self, name: String, base64: String) -> Result<ResultView, String> {
        self.require_idle()?;
        let path = child_path(&self.current.directory.path, &name)?;
        let expected = file_version(&decode_transfer(&base64, MAX_FILE_TRANSFER_BYTES)?);
        match self.call(FileCommand::Upload {
            path: path.clone(),
            base64,
        })? {
            FileReply::Uploaded {
                path: confirmed,
                version,
            } if confirmed == path && version == expected => Ok(ResultView::Uploaded {
                reference: self.reference(path, version),
            }),
            _ => Err("SSH file creation was not confirmed. Refresh the folder.".into()),
        }
    }

    fn selected_entries(&self, names: &[String]) -> Result<Vec<SelectedEntry>, String> {
        Ok(self
            .selected_clipboard(names)?
            .into_iter()
            .map(|entry| entry.source)
            .collect())
    }

    fn selected_clipboard(&self, names: &[String]) -> Result<Vec<ClipboardEntry>, String> {
        if names.is_empty() || names.len() > MAX_FILE_SELECTION {
            return Err("Select between 1 and 64 SSH entries.".into());
        }
        let directory = &self.current.directory;
        let mut seen = HashSet::new();
        names
            .iter()
            .map(|name| {
                let entry = directory
                    .entries
                    .iter()
                    .find(|entry| &entry.name == name && seen.insert(name))
                    .ok_or("SSH entry selection changed. Select it again.")?;
                Ok(ClipboardEntry {
                    kind: entry.kind,
                    source: SelectedEntry {
                        path: child_path(&directory.path, name)?,
                        stamp: entry
                            .stamp
                            .clone()
                            .ok_or("The file helper does not support entry management.")?,
                    },
                })
            })
            .collect()
    }

    fn change_exact(
        &mut self,
        command: ManageEntry,
        old: Option<&str>,
        new: Option<&str>,
    ) -> Result<(), String> {
        let outcome = self.call_transport(|relay| remote_files::change(relay, command))?;
        let change = match outcome {
            ChangeOutcome::Changed(change) => change,
            ChangeOutcome::Rejected(failure) => {
                if let Some(restored) = failure.restored {
                    if old != Some(restored.path.as_str()) || !valid_stamp(&restored.stamp) {
                        return Err(
                            "The SSH rollback was not confirmed. Refresh the folder.".into()
                        );
                    }
                    let (parent, name) = restored
                        .path
                        .rsplit_once('/')
                        .unwrap_or(("", &restored.path));
                    if parent == self.current.directory.path {
                        if let Some(entry) = self
                            .current
                            .directory
                            .entries
                            .iter_mut()
                            .find(|entry| entry.name == name)
                        {
                            entry.stamp = Some(restored.stamp.clone());
                        }
                    }
                    if let Some(clipboard) = &mut self.clipboard {
                        if let Some(entry) = clipboard
                            .sources
                            .iter_mut()
                            .find(|entry| entry.source.path == restored.path)
                        {
                            entry.source.stamp = restored.stamp;
                        }
                    }
                }
                return Err(failure.message);
            }
        };
        if change.old_path.as_deref() != old || change.new_path.as_deref() != new {
            return Err("The SSH file change was not confirmed. Refresh the folder.".into());
        }
        if let (Some(clipboard), Some(path)) = (&mut self.clipboard, old) {
            clipboard.sources.retain(|entry| entry.source.path != path);
        }
        Ok(())
    }

    fn manage(&mut self, operation: Management) -> Result<ResultView, String> {
        self.require_idle()?;
        let destination = SelectedFolder {
            path: self.current.directory.path.clone(),
            stamp: self
                .current
                .directory
                .folder_stamp
                .clone()
                .ok_or("Update the SSH helper to manage entries.")?,
        };
        let mut edited = 0;
        let mut failures = Vec::new();
        match operation {
            Management::NewFile { name } => {
                let path = child_path(&destination.path, &name)?;
                let command = ManageEntry::NewFile {
                    folder: destination,
                    name,
                };
                self.change_exact(command, None, Some(&path))?;
                edited = 1;
            }
            Management::Rename { name, new_name } => {
                let source = self.selected_entries(&[name])?.pop().unwrap();
                let old = source.path.clone();
                let new = child_path(&destination.path, &new_name)?;
                let command = ManageEntry::MoveEntry {
                    source,
                    folder: destination,
                    name: new_name,
                };
                self.change_exact(command, Some(&old), Some(&new))?;
                edited = 1;
            }
            Management::Capture { names, cut } => {
                self.clipboard = Some(Clipboard {
                    cut,
                    sources: self.selected_clipboard(&names)?,
                });
            }
            Management::Delete { names } => {
                for source in self.selected_entries(&names)? {
                    let path = source.path.clone();
                    match self.change_exact(ManageEntry::DeleteEntry { source }, Some(&path), None)
                    {
                        Ok(()) => edited += 1,
                        Err(error) => failures.push(format!("{path}: {error}")),
                    }
                }
            }
            Management::Paste => {
                let clipboard = self
                    .clipboard
                    .as_ref()
                    .filter(|clipboard| !clipboard.sources.is_empty())
                    .ok_or("Copy or cut SSH entries first.")?;
                let (sources, cut) = (clipboard.sources.clone(), clipboard.cut);
                for ClipboardEntry { source, .. } in sources {
                    let old = source.path.clone();
                    let name = old.rsplit('/').next().unwrap().to_owned();
                    let path = match child_path(&destination.path, &name) {
                        Ok(path) => path,
                        Err(error) => {
                            failures.push(format!("{old}: {error}"));
                            continue;
                        }
                    };
                    let command = if cut {
                        ManageEntry::MoveEntry {
                            source,
                            folder: destination.clone(),
                            name,
                        }
                    } else {
                        ManageEntry::CopyEntry {
                            source,
                            folder: destination.clone(),
                        }
                    };
                    match self.change_exact(command, cut.then_some(old.as_str()), Some(&path)) {
                        Ok(()) => edited += 1,
                        Err(error) => failures.push(format!("{old}: {error}")),
                    }
                }
            }
        }
        self.current.clipboard_count = self
            .clipboard
            .as_ref()
            .map_or(0, |clipboard| clipboard.sources.len());
        Ok(ResultView::Managed {
            project: self.current.project.clone(),
            changed: edited,
            failures,
            clipboard_count: self.current.clipboard_count,
        })
    }
}

#[cfg(test)]
mod project_tests {
    use super::*;
    use tauri_terminal_frame_bridge::file_reference::{DirectoryEntry, DirectoryPage};
    use tauri_terminal_frame_bridge::remote_files::ManagedPage;

    fn project(host: &str) -> Connection {
        let mut directory = ManagedPage::from(DirectoryPage {
            path: String::new(),
            entries: vec![DirectoryEntry {
                name: "file.bin".into(),
                kind: EntryKind::File,
            }],
            next: None,
        });
        directory.folder_stamp = Some("a".repeat(64));
        directory.entries[0].stamp = Some("b".repeat(64));
        Connection {
            pinned_route: None,
            transfer: None,
            streamed_transfers: false,
            directory_transfer: None,
            directory_transfers: false,
            relay: None,
            clipboard: None,
            root_stamp: directory.folder_stamp.clone(),
            current: Folder {
                terminal_follow: false,
                project: SshProject {
                    host: host.into(),
                    root: "/project".into(),
                    view: Uuid::new_v4().to_string(),
                },
                location: LocationKind::Ssh,
                page_id: Uuid::new_v4(),
                directory,
                projects: Vec::new(),
                clipboard_count: 0,
                streamed_transfers: false,
                directory_transfers: false,
            },
        }
    }

    fn selected(files: &Files) -> Selection {
        let folder = &files.active_connection().unwrap().current;
        Selection {
            view: folder.project.view.clone(),
            page_id: folder.page_id,
        }
    }

    #[test]
    fn project_switch_and_renderer_replacement_retire_old_authority_but_keep_live_clipboard() {
        let mut files = Files::default();
        files.install_connection(project("origin"));
        let original = selected(&files);
        files
            .execute(Action::Manage {
                selection: Selection {
                    view: original.view.clone(),
                    page_id: original.page_id,
                },
                management: Management::Capture {
                    names: vec!["file.bin".into()],
                    cut: true,
                },
            })
            .unwrap();
        files.install_connection(project("destination"));
        let destination = selected(&files);
        assert!(files.selected(&original).is_err());
        let chosen = files
            .execute(Action::SelectProject {
                owner: destination.view,
                view: original.view.clone(),
            })
            .unwrap();
        let ResultView::Folder { folder } = chosen else {
            panic!("expected an open project")
        };
        assert_eq!(folder.clipboard_count, 1);
        assert_eq!(folder.projects.len(), 2);
        assert!(
            files.selected(&original).is_err(),
            "a renewed page must reject commands queued before the switch"
        );
        let renewed = selected(&files);
        files.execute(Action::Inspect).unwrap();
        assert!(files.selected(&renewed).is_err());
        assert_eq!(files.clipboard_count(), 1);
        let closing = selected(&files);
        let ResultView::Folder { folder } =
            files.execute(Action::Close { view: closing.view }).unwrap()
        else {
            panic!("the remaining project should activate");
        };
        assert_eq!(folder.project.host, "destination");
        assert_eq!(folder.clipboard_count, 0);
    }

    #[test]
    fn terminal_folder_grant_replays_only_with_the_bound_terminal_and_current_page() {
        let mut files = Files::default();
        let mut local = project("Local");
        local.current.location = LocationKind::Local;
        files.install_connection(local);
        let selection = selected(&files);
        let temporary = tempfile::tempdir().unwrap();
        let directory = Arc::new(File::open(temporary.path()).unwrap());
        let token = Uuid::new_v4();
        files.terminal_directory = Some(TerminalDirectory {
            token,
            selection,
            directory: directory.clone(),
            terminal_owner: None,
            expires: Instant::now() + Duration::from_secs(60),
        });
        let owner = Attachment {
            session: "shell".into(),
            epoch: 1,
            generation: 2,
        };
        assert!(files
            .bind_terminal_directory(token, None, || Err("missing owner".into()))
            .is_err());
        let received = files
            .bind_terminal_directory(token, Some(&owner), || Ok(()))
            .unwrap();
        assert!(Arc::ptr_eq(&directory, &received));
        assert!(Arc::ptr_eq(
            &received,
            &files
                .bind_terminal_directory(token, Some(&owner), || panic!("already bound"))
                .unwrap()
        ));
        assert!(files
            .bind_terminal_directory(token, None, || Ok(()))
            .is_err());
        files
            .execute(Action::ReleaseTerminalDirectory {
                token: Uuid::new_v4(),
            })
            .unwrap();
        assert!(files
            .bind_terminal_directory(token, Some(&owner), || Ok(()))
            .is_ok());
        files.execute(Action::Inspect).unwrap();
        assert!(files
            .bind_terminal_directory(token, Some(&owner), || Ok(()))
            .is_err());
    }
}
