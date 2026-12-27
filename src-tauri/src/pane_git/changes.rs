//! Read-only local Git review. The webview selects a status row, never a path,
//! revision, command or working directory.
use super::{
    bounded_command_output, find_git_dir, git_command, visible, Attachment, LocalSessions,
};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    ffi::OsStr,
    fs::{File, OpenOptions},
    io::Read,
    os::{fd::AsRawFd, unix::ffi::OsStrExt, unix::fs::OpenOptionsExt},
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

const FILE_LIMIT: usize = 256 * 1024;
const PATCH_LIMIT: usize = 512 * 1024;
const MAX_ROWS: usize = 512;
const CHANGED: &str = "The file or repository changed. Refresh the list.";

#[derive(Clone, Copy, PartialEq, Debug, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Unstaged,
    Staged,
    Untracked,
    Conflict,
}

#[derive(Serialize)]
struct Change {
    id: String,
    path: String,
    kind: Kind,
    status: char,
    #[serde(skip)]
    source: PathBuf,
}

#[derive(Serialize)]
pub(crate) struct Review {
    branch: String,
    files: Vec<Change>,
    limited: bool,
    selected: Option<String>,
    patch: String,
    message: String,
    has_main: bool,
}

fn run(command: &mut std::process::Command, limit: usize) -> Result<Vec<u8>, String> {
    let output = bounded_command_output(command, limit, 8192, Duration::from_secs(3))
        .map_err(|_| "Git timed out or exceeded the preview limit.")?;
    if !output.status.success() {
        return Err("Git could not read this repository or revision.".into());
    }
    Ok(output.stdout)
}

fn git(root: &Path) -> Result<std::process::Command, String> {
    git_command(root).ok_or_else(|| "System Git is unavailable.".into())
}

fn status(root: &Path) -> Result<Review, String> {
    let bytes = run(
        git(root)?.args([
            "status",
            "--porcelain=v1",
            "--branch",
            "-z",
            "--no-renames",
            "--untracked-files=all",
            "--ignore-submodules=all",
        ]),
        PATCH_LIMIT,
    )?;
    let mut lines = bytes.split(|b| *b == 0);
    let header = String::from_utf8_lossy(lines.next().unwrap_or_default());
    let (branch, _) = super::parse_status(&header).ok_or("Missing Git branch.")?;
    let mut files = Vec::new();
    let mut limited = false;
    for line in lines.filter(|line| !line.is_empty()) {
        let [x, y, b' ', bytes @ ..] = line else {
            return Err("Invalid Git status.".into());
        };
        let path = Path::new(OsStr::from_bytes(bytes));
        if bytes.is_empty()
            || !path
                .components()
                .all(|c| matches!(c, Component::Normal(name) if name != ".git"))
        {
            return Err("Invalid Git path.".into());
        }
        let mut add = |kind: Kind, code: u8| {
            if files.len() >= MAX_ROWS {
                limited = true;
                return;
            }
            let mut hash = Sha256::new();
            hash.update(root.as_os_str().as_bytes());
            hash.update([0, kind as u8, code]);
            hash.update(bytes);
            files.push(Change {
                id: format!("{:x}", hash.finalize()),
                path: visible(&path.to_string_lossy()),
                source: path.to_owned(),
                kind,
                status: char::from(code),
            });
        };
        match (*x, *y) {
            (b'?', b'?') => add(Kind::Untracked, b'?'),
            (b'U', _) | (_, b'U') | (b'A', b'A') | (b'D', b'D') => add(Kind::Conflict, b'U'),
            (x, y) => {
                if y != b' ' {
                    add(Kind::Unstaged, y);
                }
                if x != b' ' {
                    add(Kind::Staged, x);
                }
            }
        }
        if limited {
            break;
        }
    }
    files.sort_by_key(|file| file.kind as u8);
    Ok(Review {
        branch,
        files,
        limited,
        selected: None,
        patch: String::new(),
        message: String::new(),
        has_main: false,
    })
}

// Walk a path returned by Git one component at a time. Pin parents so a
// rename or a symlink substituted after status cannot redirect the preview.
fn untracked_bytes(root: &Path, path: &Path) -> Result<Vec<u8>, String> {
    let mut file = File::open(root).map_err(|_| CHANGED)?;
    let mut parts = path.components().peekable();
    while let Some(component) = parts.next() {
        let Component::Normal(name) = component else {
            return Err(CHANGED.into());
        };
        let flags = if parts.peek().is_some() {
            libc::O_DIRECTORY | libc::O_PATH
        } else {
            libc::O_NONBLOCK | libc::O_NOCTTY
        };
        file = OpenOptions::new()
            .read(true)
            .custom_flags(flags | libc::O_NOFOLLOW)
            .open(PathBuf::from(format!("/proc/self/fd/{}", file.as_raw_fd())).join(name))
            .map_err(|_| "Only regular files inside this repository can be previewed.")?;
    }
    let meta = file.metadata().map_err(|_| CHANGED)?;
    if !meta.is_file() {
        return Err("No text preview for this file type.".into());
    }
    if meta.len() > FILE_LIMIT as u64 {
        return Err("Untracked file exceeds the 256 KiB preview limit.".into());
    }
    let mut bytes = Vec::new();
    file.take(FILE_LIMIT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| CHANGED)?;
    if bytes.len() > FILE_LIMIT {
        return Err(CHANGED.into());
    }
    Ok(bytes)
}

fn text(bytes: &[u8]) -> Result<&str, String> {
    if bytes.contains(&0) {
        return Err("Binary file. No text preview.".into());
    }
    std::str::from_utf8(bytes).map_err(|_| "No UTF-8 preview for this file.".into())
}

fn preview(
    root: &Path,
    file: &Change,
    against_main: bool,
    context: u8,
) -> Result<(String, bool), String> {
    if file.kind == Kind::Conflict {
        return Err("Unresolved merge conflict. Review both sides in your editor.".into());
    }
    if file.kind != Kind::Untracked {
        if against_main {
            return Err(CHANGED.into());
        }
        let mut command = git(root)?;
        command.args([
            "diff",
            "--no-ext-diff",
            "--no-textconv",
            "--no-color",
            "--no-renames",
            "--inter-hunk-context=0",
            &format!("--unified={context}"),
        ]);
        if file.kind == Kind::Staged {
            command.arg("--cached");
        }
        let bytes = run(command.arg("--").arg(&file.source), PATCH_LIMIT)?;
        return Ok((text(&bytes)?.to_owned(), false));
    }

    let bytes = untracked_bytes(root, &file.source)?;
    let after = text(&bytes)?;
    // Resolve only a local main branch, and only the same path. Use the blob
    // identity returned by ls-tree even if the branch subsequently moves.
    let main = run(
        git(root)?
            .args(["ls-tree", "-z", "refs/heads/main", "--"])
            .arg(&file.source),
        8192,
    )
    .ok();
    let oid = main.as_deref().and_then(|row| {
        let tab = row.iter().position(|b| *b == b'\t')?;
        if row[tab + 1..].strip_suffix(&[0])? != file.source.as_os_str().as_bytes() {
            return None;
        }
        let mut fields = std::str::from_utf8(&row[..tab]).ok()?.split(' ');
        if !matches!(fields.next()?, "100644" | "100755") || fields.next()? != "blob" {
            return None;
        }
        fields.next()
    });
    let before = if against_main {
        run(
            git(root)?.args(["cat-file", "blob", oid.ok_or(CHANGED)?]),
            FILE_LIMIT,
        )?
    } else {
        Vec::new()
    };
    let before = text(&before)?;
    if before.lines().count().saturating_add(after.lines().count()) > 16000 {
        return Err("Too many lines to preview.".into());
    }
    let diff = similar::TextDiff::configure()
        .timeout(Duration::from_millis(200))
        .diff_lines(before, after);
    let patch = diff
        .unified_diff()
        .context_radius(usize::from(context))
        .to_string();
    if patch.len() > PATCH_LIMIT {
        return Err("Diff exceeds the 512 KiB preview limit.".into());
    }
    Ok((patch, oid.is_some()))
}

fn read(
    root: &Path,
    id: Option<String>,
    against_main: bool,
    context_lines: Option<u8>,
) -> Result<Review, String> {
    let context = context_lines.unwrap_or(3);
    if !matches!(context, 0 | 3 | 10 | 30 | 100) {
        return Err("Unsupported diff context size.".into());
    }
    let mut review = status(root)?;
    let file = match id {
        Some(id) => Some(
            review
                .files
                .iter()
                .find(|row| row.id == id)
                .ok_or(CHANGED)?,
        ),
        None => review.files.first(),
    };
    if let Some(file) = file {
        review.selected = Some(file.id.clone());
        match preview(root, file, against_main, context) {
            Ok((patch, has_main)) => {
                review.patch = patch;
                review.has_main = has_main;
            }
            Err(message) => review.message = message,
        }
    }
    Ok(review)
}

#[tauri::command]
pub(crate) async fn local_git_changes<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    file_id: Option<String>,
    against_main: bool,
    context_lines: Option<u8>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Review, String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Err("Git review is unavailable in safe mode.".into());
    }
    let location = || {
        let owner = owner.clone();
        crate::run_bridge(sessions.inner().clone(), move |sessions| {
            sessions
                .pane_directories(&owner, Some(&[owner.epoch]))?
                .pop()
                .map(|(_, path)| path)
                .ok_or_else(|| "A local shell is required.".into())
        })
    };
    let cwd = location().await?;
    let directory = find_git_dir(&cwd).ok_or("The current directory is not a Git repository.")?;
    let root = directory.parent().ok_or(CHANGED)?.to_owned();
    let result = tauri::async_runtime::spawn_blocking(move || {
        read(&root, file_id, against_main, context_lines)
    })
    .await
    .map_err(|_| "Git review unavailable.")??;
    if location().await? != cwd {
        return Err(CHANGED.into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn repository() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        exec(dir.path(), &["init", "-q", "-b", "main"]);
        fs::write(dir.path().join("tracked"), "before\n").unwrap();
        exec(dir.path(), &["add", "tracked"]);
        commit(dir.path());
        dir
    }

    fn exec(root: &Path, args: &[&str]) {
        assert!(git(root)
            .unwrap()
            .args(args)
            .output()
            .unwrap()
            .status
            .success());
    }
    fn commit(root: &Path) {
        exec(
            root,
            &[
                "-c",
                "user.email=test@example.invalid",
                "-c",
                "user.name=Test",
                "commit",
                "-qm",
                "baseline",
            ],
        );
    }

    #[test]
    fn staged_and_unstaged_are_separate_and_read_only() {
        let dir = repository();
        let root = dir.path();
        fs::write(root.join("tracked"), "staged\n").unwrap();
        exec(root, &["add", "tracked"]);
        fs::write(root.join("tracked"), "worktree\n").unwrap();
        let index = fs::read(root.join(".git/index")).unwrap();
        let review = read(root, None, false, None).unwrap();
        assert_eq!(review.files.len(), 2);
        assert_eq!(review.files[0].kind, Kind::Unstaged);
        assert!(review.patch.contains("-staged\n+worktree"));
        let staged = read(root, Some(review.files[1].id.clone()), false, None).unwrap();
        assert!(staged.patch.contains("-before\n+staged"));
        assert_eq!(fs::read(root.join(".git/index")).unwrap(), index);
    }

    #[test]
    fn untracked_checkout_collision_can_be_compared_to_main_without_staging() {
        let dir = repository();
        let root = dir.path();
        let path = "tools/benchmark_velocity.py";
        fs::create_dir(root.join("tools")).unwrap();
        fs::write(root.join(path), "old\n").unwrap();
        exec(root, &["add", path]);
        commit(root);
        exec(root, &["checkout", "-qb", "topic", "HEAD~1"]);
        fs::create_dir_all(root.join("tools")).unwrap();
        fs::write(root.join(path), "new\n").unwrap();
        let review = read(root, None, false, None).unwrap();
        assert_eq!(review.branch, "topic");
        assert_eq!(review.files[0].kind, Kind::Untracked);
        assert!(review.has_main && review.patch.contains("+new"));
        let compare = read(root, review.selected.clone(), true, None).unwrap();
        assert!(compare.patch.contains("-old\n+new"));
        assert!(run(git(root).unwrap().arg("diff"), 1024)
            .unwrap()
            .is_empty());
        assert_eq!(fs::read_to_string(root.join(path)).unwrap(), "new\n");
        fs::remove_file(root.join(path)).unwrap();
        assert!(read(root, review.selected, false, None).is_err());
    }

    #[test]
    fn context_presets_preserve_the_change_and_bound_both_sides() {
        let dir = repository();
        let root = dir.path();
        let path = root.join("tracked");
        let before: String = (1..=241).map(|n| format!("line {n}\n")).collect();
        fs::write(&path, &before).unwrap();
        exec(root, &["add", "tracked"]);
        commit(root);
        let after = before.replace("line 121\n", "edited\n");
        fs::write(&path, &after).unwrap();
        exec(root, &["add", "tracked"]);
        fs::write(&path, after.replace("edited", "working")).unwrap();
        let index = fs::read(root.join(".git/index")).unwrap();
        let base = read(root, None, false, None).unwrap();
        for item in &base.files {
            for radius in [0, 3, 10, 30, 100] {
                let review = read(root, Some(item.id.clone()), false, Some(radius)).unwrap();
                assert_eq!(review.selected.as_ref(), Some(&item.id));
                assert_eq!(
                    review.patch.lines().filter(|l| l.starts_with(' ')).count(),
                    2 * usize::from(radius)
                );
                let edit = if item.kind == Kind::Staged {
                    "-line 121\n+edited"
                } else {
                    "-edited\n+working"
                };
                assert!(review.patch.contains(edit));
                if radius == 3 && item.kind == Kind::Unstaged {
                    assert_eq!(review.patch, base.patch);
                }
            }
        }
        for radius in [1, 2, 9, 31, 101, 255] {
            assert!(read(root, None, false, Some(radius)).is_err());
        }
        assert_eq!(index, fs::read(root.join(".git/index")).unwrap());
    }

    #[test]
    fn main_comparison_can_expand_or_collapse_the_gap_between_edits() {
        let dir = repository();
        let root = dir.path();
        let path = root.join("example.txt");
        let middle = "unchanged\n".repeat(24);
        fs::write(&path, format!("first\n{middle}last\n")).unwrap();
        exec(root, &["add", "example.txt"]);
        commit(root);
        exec(root, &["checkout", "-qb", "topic", "HEAD~1"]);
        let working = format!("begin\n{middle}end\n");
        fs::write(&path, &working).unwrap();
        let base = read(root, None, false, None).unwrap();
        assert!(base.has_main);
        for (radius, blocks, lines) in
            [(0, 2, 0), (3, 2, 6), (10, 2, 20), (30, 1, 24), (100, 1, 24)]
        {
            let review = read(root, base.selected.clone(), true, Some(radius)).unwrap();
            assert!(review.has_main);
            assert_eq!(
                review.patch.lines().filter(|l| l.starts_with("@@")).count(),
                blocks
            );
            assert_eq!(review.patch.matches(" unchanged\n").count(), lines);
            assert!(review.patch.contains("-first\n+begin"));
            assert!(review.patch.contains("-last\n+end"));
        }
        assert_eq!(fs::read_to_string(path).unwrap(), working);
    }

    #[test]
    fn literal_paths_binary_limits_and_symlinks() {
        let dir = repository();
        let root = dir.path();
        let name = "-[x] 中文\nfile";
        fs::write(root.join(name), "<script>\n").unwrap();
        let review = read(root, None, false, None).unwrap();
        assert_eq!(review.files.len(), 1);
        assert!(!review.files[0].path.contains('\n'));
        assert!(review.patch.contains("+<script>"));
        assert!(!review.has_main);
        assert!(read(root, Some("../secrets".into()), false, None).is_err());
        fs::write(root.join(name), [0, 1, 2]).unwrap();
        assert!(read(root, None, false, None)
            .unwrap()
            .message
            .contains("Binary"));
        fs::write(root.join(name), vec![b'a'; FILE_LIMIT + 1]).unwrap();
        assert!(read(root, None, false, None)
            .unwrap()
            .message
            .contains("limit"));
        fs::remove_file(root.join(name)).unwrap();
        std::os::unix::fs::symlink("tracked", root.join(name)).unwrap();
        let link = read(root, None, false, None).unwrap();
        assert!(link.patch.is_empty() && !link.message.is_empty());
    }
}
