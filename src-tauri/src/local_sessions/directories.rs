//! Kernel-observed working directory validation, checkpointing, and pinning for `LocalSessions`.
use super::{LocalSessions, MAX_LOCAL_SHELLS};
use std::os::unix::fs::OpenOptionsExt;
use tauri_terminal_frame_bridge::semantic::{Attachment, SessionSelector};

#[derive(serde::Serialize)]
pub(crate) struct WorkingDirectory {
    session: String,
    epoch: u32,
    pub(super) cwd: Option<String>,
    #[serde(skip_serializing_if = "String::is_empty")]
    title: String,
}

// Same presentation policy as the native siblings. Only cwd (above) is
// eligible for session restoration. Never save a program's live OSC title.
fn display_title(reported: &str, cwd: Option<&str>, home: Option<&std::path::Path>) -> String {
    let fallback = cwd.unwrap_or_default();
    let short = home
        .filter(|path| path.is_absolute())
        .and_then(|path| std::path::Path::new(fallback).strip_prefix(path).ok())
        .map(|suffix| {
            if suffix.as_os_str().is_empty() {
                std::path::PathBuf::from("~")
            } else {
                std::path::Path::new("~").join(suffix)
            }
        });
    let label = short
        .as_deref()
        .and_then(|path| path.to_str())
        .unwrap_or(fallback);
    jterm_core::title_bar::tab_label(crate::jvide_title::for_display(reported), label)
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
        let home = std::env::var_os("HOME").map(std::path::PathBuf::from);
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
            let title = if pty.remote_shell {
                String::new()
            } else {
                display_title(
                    pty.bridge.reported_title(tab.epoch)?,
                    cwd.as_deref(),
                    home.as_deref(),
                )
            };
            rows.push(WorkingDirectory {
                title,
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

#[cfg(test)]
mod tests {
    use super::display_title;

    #[test]
    fn automatic_title_follows_osc_then_the_verified_directory() {
        let home = Some(std::path::Path::new("/home/me"));
        assert_eq!(
            display_title("jsh: ~/repo/xsoma", Some("/ignored"), home),
            "jsh: ~/repo/xsoma"
        );
        assert_eq!(display_title("  build\u{202e}\n  ", None, home), "build");
        assert_eq!(display_title("", Some("/home/me"), home), "~");
        assert_eq!(display_title("", Some("/home/me/repo"), home), "~/repo");
        assert_eq!(display_title("", Some("/home/me2"), home), "/home/me2");
        assert_eq!(display_title("", None, home), "");
        for title in ["JVide [SH]", "JVide [SH*]"] {
            assert_eq!(display_title(title, Some("/repo"), home), title);
            assert_eq!(
                display_title(&format!("{title} · .env"), None, home),
                "JVide"
            );
            assert_eq!(display_title(&format!(" {title}"), None, home), "JVide");
        }
        assert_eq!(
            display_title("JVide [+] · id_rsa", Some("/repo"), home),
            "JVide"
        );
        assert_eq!(
            display_title("JVide [RO] · client.pem", None, home),
            "JVide"
        );
        assert_eq!(
            display_title("JVide [RO] · 结算.py", None, home),
            "JVide [RO] · 结算.py"
        );
        for mark in ["[E]", "[W]", "[E+]", "[E*]", "[W+]", "[W*]"] {
            let title = format!("JVide {mark} · 结算.py");
            assert_eq!(display_title(&title, None, home), title);
            assert_eq!(
                display_title(&format!("JVide {mark} · .env"), None, home),
                "JVide"
            );
        }
        assert_eq!(
            display_title("JVide · 结算.py", Some("/repo"), home),
            "JVide · 结算.py"
        );
    }
}
