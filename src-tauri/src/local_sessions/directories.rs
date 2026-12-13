//! Kernel-observed working directory validation, checkpointing, and pinning for `LocalSessions`.
use super::{LocalSessions, MAX_LOCAL_SHELLS};
use std::os::unix::fs::OpenOptionsExt;
use tauri_terminal_frame_bridge::semantic::{Attachment, SessionSelector};

#[derive(serde::Serialize)]
pub(crate) struct WorkingDirectory {
    session: String,
    epoch: u32,
    pub(super) cwd: Option<String>,
}

pub(super) fn valid_directory(value: &str) -> bool {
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

pub(super) fn open_directory(path: &std::path::Path) -> Result<std::fs::File, String> {
    std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_PATH | libc::O_DIRECTORY | libc::O_CLOEXEC)
        .open(path)
        .map_err(|error| format!("Cannot open saved working directory: {error}"))
}

impl LocalSessions {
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
}
