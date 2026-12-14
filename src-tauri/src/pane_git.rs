pub(crate) mod changes;

use crate::local_sessions::LocalSessions;
use jterm_core::helper::{bounded_command_output, TrustedHelper};
use serde::Serialize;
use std::{
    collections::BTreeMap,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::semantic::Attachment;

const GIT: TrustedHelper = TrustedHelper::new("git", &["/usr/bin/git", "/bin/git"]);
const GIT_IDLE_TTL: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct FileStamp {
    len: u64,
    mtime: i64,
    mtime_nsec: i64,
}

#[derive(Clone, Debug, PartialEq, Eq)]
struct GitStamp {
    git_dir: PathBuf,
    head: Option<FileStamp>,
    index: Option<FileStamp>,
}

struct CachedGit {
    checked_at: Option<Instant>,
    stamp: Option<GitStamp>,
    status: Option<(String, bool)>,
}

#[derive(Clone, Serialize)]
pub(crate) struct PaneDirectory {
    epoch: u32,
    cwd: String,
    branch: Option<String>,
    dirty: Option<bool>,
}

#[derive(Default)]
pub(crate) struct PaneGit {
    cache: BTreeMap<PathBuf, CachedGit>,
}

impl PaneGit {
    fn read(&mut self, directories: Vec<(u32, PathBuf)>) -> Vec<PaneDirectory> {
        self.cache
            .retain(|path, _| directories.iter().any(|(_, cwd)| cwd == path));
        let now = Instant::now();
        directories
            .into_iter()
            .map(|(epoch, path)| {
                let current_stamp = git_stamp(&path);
                let cached = self.cache.entry(path.clone()).or_insert_with(|| CachedGit {
                    checked_at: None,
                    stamp: None,
                    status: None,
                });
                let needs_probe = match (&current_stamp, &cached.stamp) {
                    (None, None) => false,
                    (None, Some(_)) => {
                        cached.stamp = None;
                        cached.status = None;
                        cached.checked_at = Some(now);
                        false
                    }
                    (Some(cur), Some(prev)) if cur == prev => cached
                        .checked_at
                        .is_none_or(|at| now.saturating_duration_since(at) >= GIT_IDLE_TTL),
                    (Some(_), _) => true,
                };
                if needs_probe {
                    cached.status = probe(&path);
                    cached.stamp = current_stamp;
                    cached.checked_at = Some(now);
                }
                PaneDirectory {
                    epoch,
                    cwd: visible(&path.to_string_lossy()),
                    branch: cached.status.as_ref().map(|(branch, _)| branch.clone()),
                    dirty: cached.status.as_ref().map(|(_, dirty)| *dirty),
                }
            })
            .collect()
    }
}

fn stat_stamp(path: &Path) -> Option<FileStamp> {
    let meta = std::fs::metadata(path).ok()?;
    Some(FileStamp {
        len: meta.len(),
        mtime: meta.mtime(),
        mtime_nsec: meta.mtime_nsec(),
    })
}

fn find_git_dir(path: &Path) -> Option<PathBuf> {
    let mut current = Some(path);
    let mut depth = 0usize;
    while let Some(dir) = current {
        let candidate = dir.join(".git");
        if candidate.exists() {
            return Some(candidate);
        }
        depth += 1;
        if depth >= 64 {
            break;
        }
        current = dir.parent();
    }
    None
}

fn git_stamp(path: &Path) -> Option<GitStamp> {
    let git_dir = find_git_dir(path)?;
    let head = stat_stamp(&git_dir.join("HEAD"));
    let index = stat_stamp(&git_dir.join("index"));
    Some(GitStamp {
        git_dir,
        head,
        index,
    })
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

fn git_command(path: &Path) -> Option<Command> {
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
        "-c",
        "core.hooksPath=/dev/null",
        "--no-pager",
        "--literal-pathspecs",
    ]);
    command
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_NO_LAZY_FETCH", "1");
    Some(command)
}

fn probe(path: &Path) -> Option<(String, bool)> {
    find_git_dir(path)?;
    let mut command = git_command(path)?;
    command.args([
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

    #[test]
    fn git_stamp_tracks_head_and_index_changes_and_skips_non_git_dirs() {
        let root = tempfile::tempdir().unwrap();
        assert!(git_stamp(root.path()).is_none());

        let git_dir = root.path().join(".git");
        std::fs::create_dir(&git_dir).unwrap();
        std::fs::write(git_dir.join("HEAD"), "ref: refs/heads/main\n").unwrap();
        let nested = root.path().join("src/nested");
        std::fs::create_dir_all(&nested).unwrap();

        let first = git_stamp(&nested).expect("stamp inside git repo");
        assert_eq!(first.git_dir, git_dir);
        assert!(first.head.is_some());
        assert!(first.index.is_none());

        // Switching HEAD to a different ref length invalidates the stamp immediately.
        std::fs::write(git_dir.join("HEAD"), "ref: refs/heads/feature/sota\n").unwrap();
        let second = git_stamp(&nested).expect("updated stamp");
        assert_ne!(first, second);

        // Creating an index file invalidates the stamp immediately.
        std::fs::write(git_dir.join("index"), "DIRC").unwrap();
        let third = git_stamp(&nested).expect("stamp with index");
        assert_ne!(second, third);
        assert!(third.index.is_some());
    }
}
