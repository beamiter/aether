use crate::local_sessions::LocalSessions;
use jterm_core::helper::{bounded_command_output, TrustedHelper};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::semantic::Attachment;

const GIT: TrustedHelper = TrustedHelper::new("git", &["/usr/bin/git", "/bin/git"]);

#[derive(Clone, Serialize)]
pub(crate) struct PaneDirectory {
    epoch: u32,
    cwd: String,
    branch: Option<String>,
    dirty: Option<bool>,
}

#[derive(Default)]
pub(crate) struct PaneGit {
    cache: BTreeMap<PathBuf, (Instant, Option<(String, bool)>)>,
}

impl PaneGit {
    fn read(&mut self, directories: Vec<(u32, PathBuf)>) -> Vec<PaneDirectory> {
        self.cache
            .retain(|path, _| directories.iter().any(|(_, cwd)| cwd == path));
        directories
            .into_iter()
            .map(|(epoch, path)| {
                let cached = self
                    .cache
                    .entry(path.clone())
                    .or_insert_with(|| (Instant::now() - Duration::from_secs(4), None));
                if cached.0.elapsed() >= Duration::from_secs(3) {
                    cached.1 = probe(&path);
                    cached.0 = Instant::now();
                }
                PaneDirectory {
                    epoch,
                    cwd: visible(&path.to_string_lossy()),
                    branch: cached.1.as_ref().map(|(branch, _)| branch.clone()),
                    dirty: cached.1.as_ref().map(|(_, dirty)| *dirty),
                }
            })
            .collect()
    }
}

fn visible(value: &str) -> String {
    value
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}') {
                '\u{fffd}'
            } else {
                c
            }
        })
        .take(4096)
        .collect()
}

fn has_git_ancestor(path: &Path) -> bool {
    // Fast stat walk avoids spawning a git subprocess every 3s for non-repo directories.
    let mut current = Some(path);
    let mut depth = 0usize;
    while let Some(dir) = current {
        if dir.join(".git").exists() {
            return true;
        }
        depth += 1;
        if depth >= 64 {
            break;
        }
        current = dir.parent();
    }
    false
}

fn probe(path: &Path) -> Option<(String, bool)> {
    if !has_git_ancestor(path) {
        return None;
    }
    let mut command = Command::new(GIT.resolve()?);
    // Git environment can redirect discovery or launch helpers. Observe only
    // this independently verified directory using the system executable.
    for (name, _) in std::env::vars_os() {
        if name.to_string_lossy().starts_with("GIT_") {
            command.env_remove(name);
        }
    }
    command
        .env("PATH", "/usr/bin:/bin")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null");
    command.current_dir(path).args([
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.untrackedCache=false",
        "status",
        "--porcelain=v1",
        "--branch",
        "--untracked-files=normal",
    ]);
    let output =
        bounded_command_output(&mut command, 256 * 1024, 8192, Duration::from_millis(750)).ok()?;
    if !output.status.success() {
        return None;
    }
    parse_status(&String::from_utf8_lossy(&output.stdout))
}

fn parse_status(output: &str) -> Option<(String, bool)> {
    let mut lines = output.lines();
    let header = lines.next()?.strip_prefix("## ")?;
    let branch = header
        .strip_prefix("No commits yet on ")
        .or_else(|| header.strip_prefix("Initial commit on "))
        .unwrap_or(header)
        .split("...")
        .next()?;
    Some((visible(branch), lines.next().is_some()))
}

#[tauri::command]
pub(crate) async fn local_pane_directories<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    epochs: Option<Vec<u32>>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    git: tauri::State<'_, Arc<Mutex<PaneGit>>>,
) -> Result<Vec<PaneDirectory>, String> {
    crate::require_terminal_window(&window)?;
    let directories = crate::run_bridge(sessions.inner().clone(), move |sessions| {
        sessions.pane_directories(&owner, epochs.as_deref())
    })
    .await?;
    crate::run_bridge(git.inner().clone(), move |git| Ok(git.read(directories))).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn probe_observes_real_repository_without_writing_an_index() {
        let directory = tempfile::tempdir().unwrap();
        let git = GIT.resolve().expect("system git for repository test");
        assert!(Command::new(git)
            .args(["init", "--initial-branch=topic"])
            .arg(directory.path())
            .output()
            .unwrap()
            .status
            .success());
        assert_eq!(probe(directory.path()), Some(("topic".into(), false)));
        std::fs::write(directory.path().join("file"), "content").unwrap();
        assert_eq!(probe(directory.path()), Some(("topic".into(), true)));
        assert!(!directory.path().join(".git/index").exists());
    }

    #[test]
    fn status_distinguishes_clean_dirty_and_unborn_branches() {
        assert_eq!(
            parse_status("## main...origin/main [ahead 1]\n"),
            Some(("main".into(), false))
        );
        assert_eq!(
            parse_status("## No commits yet on topic\n?? new\n"),
            Some(("topic".into(), true))
        );
        assert_eq!(
            parse_status("## HEAD (no branch)\n M file\n"),
            Some(("HEAD (no branch)".into(), true))
        );
        assert_eq!(parse_status("fatal: not a repository"), None);
    }
}
