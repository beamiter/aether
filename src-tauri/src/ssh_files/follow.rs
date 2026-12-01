//! Native-only terminal cwd authority. The renderer supplies an attachment and
//! current Files page, while all filesystem paths come from a pinned live cwd.
use super::*;
use crate::local_sessions::LocalSessions;
use std::os::{fd::AsRawFd, unix::fs::MetadataExt};

struct SourceDirectory {
    directory: File,
    path: String,
    stamp: String,
}
impl SourceDirectory {
    fn new(directory: File) -> Result<Self, String> {
        let metadata = directory.metadata().map_err(|error| error.to_string())?;
        if !metadata.is_dir() || metadata.nlink() == 0 {
            return Err("The terminal directory is no longer available.".into());
        }
        let path = std::fs::read_link(format!("/proc/self/fd/{}", directory.as_raw_fd()))
            .map_err(|error| error.to_string())?;
        let path = path
            .into_os_string()
            .into_string()
            .map_err(|_| "The terminal directory cannot be represented by Files.")?;
        if !path.starts_with('/')
            || path.len() > MAX_FILE_REFERENCE_PATH_BYTES
            || path
                .split('/')
                .filter(|part| !part.is_empty())
                .any(|part| !valid_name(part))
        {
            return Err("The terminal directory cannot be represented safely by Files.".into());
        }
        let stamp = remote_files::local_folder_stamp(&directory)?;
        Ok(Self {
            directory,
            path,
            stamp,
        })
    }
    fn revalidate(&self, current: File) -> Result<(), String> {
        let fresh = SourceDirectory::new(current)?;
        let before = self
            .directory
            .metadata()
            .map_err(|error| error.to_string())?;
        let after = fresh
            .directory
            .metadata()
            .map_err(|error| error.to_string())?;
        if before.nlink() == 0
            || before.dev() != after.dev()
            || before.ino() != after.ino()
            || self.path != fresh.path
        {
            return Err("The active terminal directory changed. Try again.".into());
        }
        Ok(())
    }
}

pub(super) async fn terminal_directory<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    files: Arc<Mutex<Files>>,
    terminal: Attachment,
    selection: Option<Selection>,
    force: bool,
) -> Result<ResultView, String> {
    let sessions = window
        .try_state::<Arc<Mutex<LocalSessions>>>()
        .ok_or("Local terminals are unavailable.")?
        .inner()
        .clone();
    let remote = window
        .try_state::<Arc<Mutex<crate::ssh_terminal::SshTerminal>>>()
        .map(|state| state.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        // Resolve exact local ownership first; a remote fallback must pass the
        // native registry's active attachment and owner-daemon checks.
        let local = sessions
            .lock()
            .map_err(|_| "Local terminals unavailable.")?
            .pin_active_files_directory(&terminal);
        let source = match local {
            Ok(directory) => SourceDirectory::new(directory)?,
            Err(local_error) => {
                let registry = remote.ok_or(local_error)?;
                let source = crate::ssh_terminal::directory::observe(&registry, &terminal)?;
                let mut files = files.lock().map_err(|_| "Files are unavailable.")?;
                let result = files.follow_ssh_directory(&source, &registry, selection, force)?;
                return Ok(files.decorate(result));
            }
        };
        let mut files = files.lock().map_err(|_| "Files are unavailable.")?;
        let result = files.follow_terminal_directory(&source, selection, force, || {
            sessions
                .lock()
                .map_err(|_| "Local terminals unavailable.")?
                .pin_active_files_directory(&terminal)
        })?;
        Ok(files.decorate(result))
    })
    .await
    .map_err(|_| "Terminal directory worker unavailable.".to_string())?
}

struct Plan {
    existing: Option<Uuid>,
    root: String,
    path: String,
    root_stamp: Option<String>,
}
impl Files {
    fn validate_follow_page(&self, selection: Option<&Selection>) -> Result<(), String> {
        let current = self
            .active_connection()
            .map(|connection| &connection.current);
        if !match (current, selection) {
            (None, None) => true,
            (Some(folder), Some(selection)) => {
                folder.project.view == selection.view && folder.page_id == selection.page_id
            }
            _ => false,
        } {
            return Err("The Files page changed. Try the terminal directory again.".into());
        }
        if self.choosing_folder
            || self.cross_transfer.is_some()
            || self
                .terminal_directory
                .as_ref()
                .is_some_and(|grant| Instant::now() < grant.expires)
        {
            return Err("Finish the active Files action before following a terminal.".into());
        }
        if let Some(connection) = self.active_connection() {
            connection.require_idle()?;
        }
        if let Some(connection) = self
            .terminal_follow_project
            .and_then(|id| self.connections.get(&id))
        {
            connection.require_idle()?;
        }
        Ok(())
    }
    fn follow_plan(&self, source: &SourceDirectory) -> Plan {
        if let Some((id, connection)) = self
            .active
            .and_then(|id| self.connections.get(&id).map(|connection| (id, connection)))
        {
            if connection.current.location == LocationKind::Local && connection.root_stamp.is_some()
            {
                if let Ok(relative) = std::path::Path::new(&source.path)
                    .strip_prefix(&connection.current.project.root)
                {
                    if let Some(path) = relative.to_str() {
                        return Plan {
                            existing: Some(id),
                            root: connection.current.project.root.clone(),
                            path: path.into(),
                            root_stamp: connection.root_stamp.clone(),
                        };
                    }
                }
            }
        }
        Plan {
            existing: None,
            root: source.path.clone(),
            path: String::new(),
            root_stamp: None,
        }
    }
    fn removable_follow_project(&self) -> Option<Uuid> {
        self.terminal_follow_project
            .filter(|id| self.clipboard_origin != Some(*id) || self.clipboard_count() == 0)
    }
    fn ensure_follow_capacity(&self) -> Result<(), String> {
        if self.connections.len() >= MAX_OPEN_PROJECTS && self.removable_follow_project().is_none()
        {
            return Err(
                "Close a Files project before following another terminal directory (limit 8)."
                    .into(),
            );
        }
        Ok(())
    }
    fn follow_terminal_directory(
        &mut self,
        source: &SourceDirectory,
        selection: Option<Selection>,
        force: bool,
        revalidate: impl FnOnce() -> Result<File, String>,
    ) -> Result<ResultView, String> {
        self.validate_follow_page(selection.as_ref())?;
        let plan = self.follow_plan(source);
        if !force
            && plan
                .existing
                .and_then(|id| self.connections.get(&id))
                .is_some_and(|connection| {
                    connection.current.directory.path == plan.path
                        && connection.current.directory.folder_stamp.as_deref()
                            == Some(&source.stamp)
                })
        {
            source.revalidate(revalidate()?)?;
            return Ok(ResultView::TerminalDirectoryUnchanged);
        }
        if plan.existing.is_none() {
            self.ensure_follow_capacity()?;
        }
        let mut plan = plan;
        let mut candidate = Connection::open_project(
            LocationKind::Local,
            "Local terminal".into(),
            plan.root.clone(),
        )?;
        if plan.existing.is_some() && candidate.root_stamp != plan.root_stamp {
            // A replaced chosen root is never retargeted. The verified cwd gets
            // its own bounded terminal-follow project instead.
            self.ensure_follow_capacity()?;
            plan = Plan {
                existing: None,
                root: source.path.clone(),
                path: String::new(),
                root_stamp: None,
            };
            candidate = Connection::open_project(
                LocationKind::Local,
                "Local terminal".into(),
                plan.root.clone(),
            )?;
        }
        if !plan.path.is_empty() {
            candidate.browse(Navigation::Go {
                path: plan.path.clone(),
            })?;
        }
        if candidate.current.directory.folder_stamp.as_deref() != Some(&source.stamp) {
            return Err("The terminal directory changed while Files was loading.".into());
        }
        source.revalidate(revalidate()?)?;
        self.validate_follow_page(selection.as_ref())?;
        self.commit_follow_candidate(plan, candidate)
    }
    fn follow_ssh_directory(
        &mut self,
        source: &crate::ssh_terminal::directory::ObservedDirectory,
        registry: &Arc<Mutex<crate::ssh_terminal::SshTerminal>>,
        selection: Option<Selection>,
        force: bool,
    ) -> Result<ResultView, String> {
        self.validate_follow_page(selection.as_ref())?;
        let existing = self.active.and_then(|id| {
            let connection = self.connections.get(&id)?;
            let route = connection.pinned_route.as_ref()?;
            if route.instance != source.instance {
                return None;
            }
            let path = std::path::Path::new(&source.directory.path)
                .strip_prefix(&route.root)
                .ok()?
                .to_str()?
                .to_string();
            Some((id, route.clone(), path))
        });
        if !force
            && existing.as_ref().is_some_and(|(id, _, path)| {
                self.connections.get(id).is_some_and(|connection| {
                    connection.current.directory.path == *path
                        && connection.current.directory.folder_stamp.as_deref()
                            == Some(&source.directory.stamp)
                })
            })
        {
            source.revalidate(registry)?;
            return Ok(ResultView::TerminalDirectoryUnchanged);
        }
        if existing.is_none() {
            self.ensure_follow_capacity()?;
        }
        let (existing, route, path) = match existing {
            Some((id, route, path)) => (Some(id), route, path),
            None => (None, source.files_route(registry)?, String::new()),
        };
        let plan = Plan {
            existing,
            root: route.root.clone(),
            path: path.clone(),
            root_stamp: Some(route.stamp.clone()),
        };
        let mut candidate = Connection::open_pinned(route)?;
        if !path.is_empty() {
            candidate.browse(Navigation::Go { path })?;
        }
        if candidate.current.directory.folder_stamp.as_deref() != Some(&source.directory.stamp) {
            return Err("The SSH directory changed while Files was loading.".into());
        }
        source.revalidate(registry)?;
        self.validate_follow_page(selection.as_ref())?;
        self.commit_follow_candidate(plan, candidate)
    }
    fn commit_follow_candidate(
        &mut self,
        plan: Plan,
        mut candidate: Connection,
    ) -> Result<ResultView, String> {
        self.terminal_directory = None;
        if let Some(id) = plan.existing {
            let connection = self
                .connections
                .get_mut(&id)
                .ok_or("The chosen Files project closed.")?;
            // Only completed/failed receipts can exist here; active transfers
            // were rejected. They never migrate to a new helper connection.
            connection.transfer = None;
            connection.directory_transfer = None;
            connection.relay = candidate.relay.take();
            connection.pinned_route = candidate.pinned_route.take();
            connection.current.directory = candidate.current.directory;
            connection.current.page_id = Uuid::new_v4();
            connection.current.streamed_transfers = candidate.streamed_transfers;
            connection.current.directory_transfers = candidate.directory_transfers;
            connection.streamed_transfers = candidate.streamed_transfers;
            connection.directory_transfers = candidate.directory_transfers;
        } else {
            self.ensure_follow_capacity()?;
            if let Some(id) = self.removable_follow_project() {
                self.remove_connection(id);
            }
            // A previous follow scope owning the clipboard remains unchanged as
            // a retained project. Only this newly installed scope follows cwd.
            self.terminal_follow_project = None;
            self.install_connection(candidate);
            self.terminal_follow_project = self.active;
        }
        Ok(self.active_folder())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri_terminal_frame_bridge::file_reference::DirectoryPage;
    fn source(path: &std::path::Path) -> SourceDirectory {
        SourceDirectory::new(File::open(path).unwrap()).unwrap()
    }
    fn connection(root: &std::path::Path, path: &str) -> Connection {
        let mut directory = ManagedPage::from(DirectoryPage {
            path: path.into(),
            entries: Vec::new(),
            next: None,
        });
        directory.folder_stamp =
            Some(remote_files::local_folder_stamp(&File::open(root.join(path)).unwrap()).unwrap());
        Connection {
            pinned_route: None,
            transfer: None,
            streamed_transfers: false,
            directory_transfer: None,
            directory_transfers: false,
            relay: None,
            root_stamp: Some(remote_files::local_folder_stamp(&File::open(root).unwrap()).unwrap()),
            clipboard: None,
            current: Folder {
                terminal_follow: false,
                project: SshProject {
                    host: "Local".into(),
                    root: root.to_str().unwrap().into(),
                    view: Uuid::new_v4().to_string(),
                },
                location: LocationKind::Local,
                page_id: Uuid::new_v4(),
                directory,
                projects: Vec::new(),
                clipboard_count: 0,
                streamed_transfers: false,
                directory_transfers: false,
            },
        }
    }
    fn selection(files: &Files) -> Selection {
        let folder = &files.active_connection().unwrap().current;
        Selection {
            view: folder.project.view.clone(),
            page_id: folder.page_id,
        }
    }
    fn clipboard() -> Clipboard {
        Clipboard {
            cut: true,
            sources: vec![ClipboardEntry {
                source: SelectedEntry {
                    path: "kept".into(),
                    stamp: "a".repeat(64),
                },
                kind: EntryKind::File,
            }],
        }
    }
    #[test]
    fn within_chosen_root_preserves_project_and_clipboard_scope() {
        let fixture = tempfile::tempdir().unwrap();
        std::fs::create_dir(fixture.path().join("nested")).unwrap();
        let observed = source(&fixture.path().join("nested"));
        let mut files = Files::default();
        files.install_connection(connection(fixture.path(), ""));
        let id = files.active.unwrap();
        files.connections.get_mut(&id).unwrap().clipboard = Some(clipboard());
        files.clipboard_origin = Some(id);
        let original = files.active_connection().unwrap().current.clone();
        let plan = files.follow_plan(&observed);
        assert_eq!(plan.existing, Some(id));
        assert_eq!(plan.path, "nested");
        files
            .commit_follow_candidate(plan, connection(fixture.path(), "nested"))
            .unwrap();
        let current = &files.active_connection().unwrap().current;
        assert_eq!(current.project.view, original.project.view);
        assert_eq!(current.project.root, original.project.root);
        assert_ne!(current.page_id, original.page_id);
        assert_eq!(current.directory.path, "nested");
        assert_eq!(files.clipboard_origin, Some(id));
        assert_eq!(files.clipboard_count(), 1);
        assert!(files.terminal_follow_project.is_none());
    }
    #[test]
    fn outside_root_uses_one_follow_project_and_retains_captured_clipboard() {
        let chosen = tempfile::tempdir().unwrap();
        let first = tempfile::tempdir().unwrap();
        let second = tempfile::tempdir().unwrap();
        let third = tempfile::tempdir().unwrap();
        let mut files = Files::default();
        files.install_connection(connection(chosen.path(), ""));
        let chosen_id = files.active.unwrap();
        let original = files.active_connection().unwrap().current.clone();
        let observed = source(first.path());
        let plan = files.follow_plan(&observed);
        assert!(plan.existing.is_none());
        files
            .commit_follow_candidate(plan, connection(first.path(), ""))
            .unwrap();
        let first_id = files.active.unwrap();
        assert_eq!(files.terminal_follow_project, Some(first_id));
        assert_eq!(
            files.connections[&chosen_id].current.project.view,
            original.project.view
        );
        assert_eq!(
            files.connections[&chosen_id].current.page_id,
            original.page_id
        );
        let observed = source(second.path());
        files
            .commit_follow_candidate(files.follow_plan(&observed), connection(second.path(), ""))
            .unwrap();
        assert_eq!(files.connections.len(), 2);
        assert!(!files.connections.contains_key(&first_id));
        let captured_id = files.active.unwrap();
        files.connections.get_mut(&captured_id).unwrap().clipboard = Some(clipboard());
        files.clipboard_origin = Some(captured_id);
        let captured = files.connections[&captured_id].current.project.clone();
        let observed = source(third.path());
        files
            .commit_follow_candidate(files.follow_plan(&observed), connection(third.path(), ""))
            .unwrap();
        assert_eq!(files.connections.len(), 3);
        assert_eq!(files.clipboard_origin, Some(captured_id));
        assert_eq!(
            files.connections[&captured_id].current.project.view,
            captured.view
        );
        assert_eq!(
            files.connections[&captured_id].current.project.root,
            captured.root
        );
        assert_eq!(
            files
                .projects()
                .iter()
                .filter(|project| project.terminal_follow)
                .count(),
            1
        );
    }
    #[test]
    fn unchanged_tick_validates_source_and_rejects_busy_or_stale_pages() {
        let fixture = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let observed = source(fixture.path());
        let mut files = Files::default();
        files.install_connection(connection(fixture.path(), ""));
        let chosen = selection(&files);
        assert!(matches!(
            files
                .follow_terminal_directory(&observed, Some(chosen.clone()), false, || Ok(
                    File::open(fixture.path()).unwrap()
                ))
                .unwrap(),
            ResultView::TerminalDirectoryUnchanged
        ));
        assert!(files
            .follow_terminal_directory(&observed, Some(chosen.clone()), false, || Ok(File::open(
                other.path()
            )
            .unwrap()))
            .is_err());
        let stale = Selection {
            view: chosen.view.clone(),
            page_id: Uuid::new_v4(),
        };
        assert!(files.validate_follow_page(Some(&stale)).is_err());
        assert!(files.validate_follow_page(None).is_err());
        files.choosing_folder = true;
        assert!(files.validate_follow_page(Some(&chosen)).is_err());
    }
    #[test]
    fn full_project_table_never_discards_a_clipboard_scope_to_follow() {
        let fixture = tempfile::tempdir().unwrap();
        let mut files = Files::default();
        for _ in 0..MAX_OPEN_PROJECTS {
            files.install_connection(connection(fixture.path(), ""));
        }
        assert!(files.ensure_follow_capacity().is_err());
        let id = files.active.unwrap();
        files.terminal_follow_project = Some(id);
        files.connections.get_mut(&id).unwrap().clipboard = Some(clipboard());
        files.clipboard_origin = Some(id);
        assert!(files.ensure_follow_capacity().is_err());
        let chosen = selection(&files);
        files.terminal_directory = Some(TerminalDirectory {
            token: Uuid::new_v4(),
            selection: chosen.clone(),
            directory: Arc::new(File::open(fixture.path()).unwrap()),
            terminal_owner: None,
            expires: Instant::now() + Duration::from_secs(30),
        });
        assert!(files.validate_follow_page(Some(&chosen)).is_err());
        files.terminal_directory = None;
        files.clipboard_origin = None;
        assert!(files.ensure_follow_capacity().is_ok());
    }

    #[test]
    fn native_source_path_rename_retires_the_observation_and_wire_rejects_paths() {
        let fixture = tempfile::tempdir().unwrap();
        std::fs::create_dir(fixture.path().join("source")).unwrap();
        let observed = source(&fixture.path().join("source"));
        std::fs::rename(fixture.path().join("source"), fixture.path().join("moved")).unwrap();
        assert!(observed
            .revalidate(File::open(fixture.path().join("moved")).unwrap())
            .is_err());
        let request = serde_json::json!({"operation":"terminal_directory","terminal":{"session":"source","epoch":1,"generation":1},"selection":null,"force":true,"root":"/"});
        assert!(serde_json::from_value::<Action>(request).is_err());
    }
}
