use crate::local_sessions::LocalSessions;
use jterm_core::command_history::{prepare_path, CommandHistoryRecord, RecentHistory};
use serde::Serialize;
use std::{
    ffi::CString,
    fs::{File, OpenOptions},
    io,
    os::unix::{
        ffi::OsStrExt,
        fs::{FileExt, MetadataExt, OpenOptionsExt},
        io::{AsRawFd, FromRawFd},
    },
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri_terminal_frame_bridge::{protocol_v4::Counter, semantic::Attachment};
use uuid::Uuid;

pub(crate) fn state_directory() -> Result<PathBuf, String> {
    let state = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .map(|path| path.join(".local/state"))
        })
        .ok_or("Cannot locate the user state directory.")?;
    Ok(state.join("aether"))
}

pub(crate) fn history_path() -> Result<PathBuf, String> {
    Ok(state_directory()?.join("history.jsonl"))
}

// Keep the pinned core's read and validation limits. Its recent reader drops
// repeated commands before the picker can scope them by directory or outcome.
const TAIL_BYTES: u64 = 4 * 1024 * 1024;
const RECORD_BYTES: usize = 1024 * 1024;
const CWD_BYTES: usize = 16 * 1024;
const RECENT_RECORDS: usize = 2000;

fn open_history_file(parent: &File, path: &Path) -> io::Result<File> {
    let name = path.file_name().ok_or(io::ErrorKind::InvalidInput)?;
    let name = CString::new(name.as_bytes()).map_err(|_| io::ErrorKind::InvalidInput)?;
    // SAFETY: parent and this single NUL-terminated component live through the
    // call. No O_CREAT or O_TMPFILE flags require a mode argument.
    let fd = unsafe {
        libc::openat(
            parent.as_raw_fd(),
            name.as_ptr(),
            libc::O_RDONLY | libc::O_NONBLOCK | libc::O_NOCTTY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    if fd < 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: openat returned a new descriptor owned exclusively by this File.
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn open_history(path: &Path) -> io::Result<File> {
    // Validate the configured path, parent, history and optional lock as for
    // a core reader. Never create missing entries or change permissions.
    prepare_path(path, false)?;
    if !path.is_absolute() {
        return Err(io::ErrorKind::InvalidInput.into());
    }
    // Match the writer: the XDG base may be relocated via a symlink, but
    // neither the immediate application directory nor the file may be one.
    let parent = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC | libc::O_NONBLOCK)
        .open(path.parent().ok_or(io::ErrorKind::InvalidInput)?)?;
    // Recheck the descriptors we will actually use, even if a directory or
    // file was replaced between prepare_path and this read.
    // SAFETY: geteuid has no preconditions and only reads process state.
    let uid = unsafe { libc::geteuid() };
    let directory = parent.metadata()?;
    if !directory.is_dir() || directory.uid() != uid || directory.mode() & 0o022 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    let file = open_history_file(&parent, path)?;
    let info = file.metadata()?;
    if !info.is_file() || info.uid() != uid || info.nlink() != 1 || info.mode() & 0o022 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(file)
}

fn read_history(path: &Path) -> io::Result<RecentHistory> {
    let file = open_history(path)?;
    let len = file.metadata()?.len();
    let start = len.saturating_sub(TAIL_BYTES);
    // One look-behind byte distinguishes a full first record from a fragment.
    let offset = start.saturating_sub(1);
    let mut tail = vec![0; (len - offset) as usize];
    file.read_exact_at(&mut tail, offset)?;
    let first = if start == 0 {
        0
    } else {
        tail.iter()
            .position(|&b| b == b'\n')
            .map_or(tail.len(), |i| i + 1)
    };
    let mut recent = RecentHistory {
        records: Vec::new(),
        tail_truncated: start > 0,
    };
    // Skip the bytes after the last newline, including any in-progress append.
    for line in tail[first..].rsplit(|&b| b == b'\n').skip(1) {
        if line.is_empty() || line.len() >= RECORD_BYTES {
            continue;
        }
        let Ok(record) = serde_json::from_slice::<CommandHistoryRecord>(line) else {
            continue;
        };
        if jterm_core::review_input::validate(&record.command).is_err()
            || record.cwd.as_deref().is_some_and(|cwd| {
                cwd.len() > CWD_BYTES
                    || cwd.chars().any(char::is_control)
                    || jterm_core::review_input::contains_visual_spoofing(cwd)
            })
        {
            continue;
        }
        if recent.records.len() == RECENT_RECORDS {
            recent.tail_truncated = true;
            break;
        }
        recent.records.push(record);
    }
    Ok(recent)
}

#[derive(Default)]
pub(crate) struct CommandHistory {
    catalog: Option<Catalog>,
}
struct Catalog {
    id: Uuid,
    owner: Attachment,
    prompt: Counter,
    records: Vec<CommandHistoryRecord>,
    spent: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryView {
    catalog_id: Uuid,
    rows: Vec<HistoryRow>,
    diagnostics: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryRow {
    id: u32,
    command: String,
    cwd: Option<String>,
    exit_code: i32,
    end_time_ms: Option<u64>,
}

#[tauri::command]
pub(crate) async fn read_command_history<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Arc<Mutex<CommandHistory>>>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    owner: Attachment,
    prompt: Counter,
) -> Result<HistoryView, String> {
    crate::require_terminal_window(&window)?;
    let state = state.inner().clone();
    let sessions = sessions.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut diagnostics = Vec::new();
        {
            let mut sessions = sessions
                .lock()
                .map_err(|_| "Terminal session unavailable.")?;
            sessions.input(&owner, |bridge, epoch| {
                if bridge.command_activity(epoch)?.prompt != Some(prompt) {
                    return Err("The original shell prompt changed. Reopen command history.".into());
                }
                Ok(())
            })?;
            if let Some(warning) = sessions.command_history_warning() {
                diagnostics.push(warning);
            }
        }
        // File I/O and writer synchronization never hold the live PTY registry.
        if let Err(error) = jterm_core::command_history::flush_pending(Duration::from_secs(2)) {
            diagnostics.push(format!("Latest metadata writes are pending: {error}"));
        }
        let recent = match read_history(&history_path()?) {
            Ok(recent) => recent,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => RecentHistory {
                records: Vec::new(),
                tail_truncated: false,
            },
            Err(error) => return Err(format!("Cannot read command history: {error}")),
        };
        if recent.tail_truncated {
            diagnostics.push(
                "Showing the bounded recent history tail. Older records were skipped.".into(),
            );
        }
        let id = Uuid::new_v4();
        let rows = recent
            .records
            .iter()
            .enumerate()
            .map(|(index, record)| HistoryRow {
                id: index as u32 + 1,
                command: record.command.clone(),
                cwd: record.cwd.clone(),
                exit_code: record.exit_code,
                end_time_ms: record.end_time_ms,
            })
            .collect();
        state
            .lock()
            .map_err(|_| "Command history unavailable.")?
            .catalog = Some(Catalog {
            id,
            owner,
            prompt,
            records: recent.records,
            spent: false,
        });
        Ok(HistoryView {
            catalog_id: id,
            rows,
            diagnostics,
        })
    })
    .await
    .map_err(|_| "Command history reader unavailable.".to_string())?
}

#[tauri::command]
pub(crate) async fn insert_command_history<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Arc<Mutex<CommandHistory>>>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    owner: Attachment,
    catalog_id: Uuid,
    record_id: u32,
) -> Result<Option<String>, String> {
    crate::require_terminal_window(&window)?;
    let state = state.inner().clone();
    let sessions = sessions.inner().clone();
    crate::run_bridge(state, move |history| {
        let result = history.insert(&owner, catalog_id, record_id, |prompt, command| {
            sessions
                .lock()
                .map_err(|_| "Terminal session unavailable.")?
                .input(&owner, |bridge, epoch| {
                    bridge.insert_prompt_history(epoch, prompt, command)
                })
        });
        Ok(result.err())
    })
    .await
}

impl CommandHistory {
    fn insert(
        &mut self,
        owner: &Attachment,
        id: Uuid,
        record: u32,
        insert: impl FnOnce(Counter, &str) -> Result<(), String>,
    ) -> Result<(), String> {
        let catalog = self
            .catalog
            .as_mut()
            .filter(|catalog| catalog.id == id && catalog.owner == *owner && !catalog.spent)
            .ok_or("Reopen command history for the current shell prompt.")?;
        let record = record
            .checked_sub(1)
            .and_then(|index| catalog.records.get(index as usize))
            .ok_or("Choose an available history record.")?;
        jterm_core::review_input::validate(&record.command).map_err(|error| error.to_string())?;
        insert(catalog.prompt, &record.command)?;
        catalog.spent = true;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{symlink, PermissionsExt},
    };

    fn fixture(data: &str) -> (tempfile::TempDir, PathBuf) {
        let directory = tempfile::tempdir().unwrap();
        let parent = directory.path().join("aether");
        fs::create_dir(&parent).unwrap();
        fs::set_permissions(&parent, fs::Permissions::from_mode(0o700)).unwrap();
        let path = parent.join("history.jsonl");
        fs::write(&path, data).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        (directory, path)
    }

    #[test]
    fn history_retains_repeated_commands_and_only_complete_safe_rows() {
        let mut lines = String::from(
            r#"{"command":"make","cwd":"/one","exit_code":2}
{"command":"make","cwd":"/two","exit_code":0}
{"command":"make","cwd":"/one","exit_code":0}
{"command":"echo\nexit","exit_code":0}
{"command":"echo\u202e","exit_code":0}
{"command":"echo","cwd":"/\u0007","exit_code":0}
{"command":"echo","cwd":"/\u200b","exit_code":0}
not JSON
"#,
        );
        lines.push_str(&format!(
            "{{\"command\":\"echo\",\"cwd\":\"{}\",\"exit_code\":0}}\n",
            "x".repeat(CWD_BYTES + 1)
        ));
        lines.push_str(&" ".repeat(RECORD_BYTES));
        lines.push_str("{\"command\":\"oversize\",\"exit_code\":0}\n");
        lines.push_str(r#"{"command":"partial","exit_code":0}"#);
        let (_directory, path) = fixture(&lines);
        let recent = read_history(&path).unwrap();
        assert!(!recent.tail_truncated);
        assert_eq!(
            recent
                .records
                .iter()
                .map(|r| (r.command.as_str(), r.cwd.as_deref(), r.exit_code))
                .collect::<Vec<_>>(),
            [
                ("make", Some("/one"), 0),
                ("make", Some("/two"), 0),
                ("make", Some("/one"), 2)
            ]
        );
    }

    #[test]
    fn bounded_history_distinguishes_complete_records_and_partial_prefixes() {
        let record = "{\"command\":\"true\",\"exit_code\":0}\n";
        let (_directory, path) = fixture(&record.repeat(RECENT_RECORDS + 1));
        let recent = read_history(&path).unwrap();
        assert!(recent.tail_truncated);
        assert_eq!(recent.records.len(), RECENT_RECORDS);

        for (boundary, count) in [('\n', 2), ('x', 1)] {
            let padding = "\n".repeat(TAIL_BYTES as usize - record.len() * 2);
            fs::write(&path, format!("{boundary}{record}{padding}{record}")).unwrap();
            let recent = read_history(&path).unwrap();
            assert!(recent.tail_truncated);
            assert_eq!(recent.records.len(), count);
        }
    }

    #[test]
    fn history_read_supports_relocated_state_and_rejects_unsafe_entries() {
        let (directory, path) = fixture("");
        let parent = path.parent().unwrap();
        let alias = directory.path().join("alias");
        symlink(directory.path(), &alias).unwrap();
        assert!(read_history(&alias.join("aether/history.jsonl")).is_ok());
        let parent_link = directory.path().join("parent-link");
        symlink(parent, &parent_link).unwrap();
        assert!(read_history(&parent_link.join("history.jsonl")).is_err());
        symlink(&path, parent.join("link")).unwrap();
        assert!(read_history(&parent.join("link")).is_err());
        let lock = parent.join("history.jsonl.lock");
        symlink(&path, &lock).unwrap();
        assert!(read_history(&path).is_err());
        fs::remove_file(lock).unwrap();
        let link = parent.join("hardlink");
        fs::hard_link(&path, &link).unwrap();
        assert!(read_history(&path).is_err());
        fs::remove_file(link).unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o620)).unwrap();
        assert!(read_history(&path).is_err());
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o620);
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
        fs::set_permissions(parent, fs::Permissions::from_mode(0o770)).unwrap();
        assert!(read_history(&path).is_err());
    }

    fn owner() -> Attachment {
        Attachment {
            session: "source".into(),
            epoch: 3,
            generation: 4,
        }
    }
    #[test]
    fn recall_uses_exact_catalog_record_source_and_prompt_once() {
        let id = Uuid::new_v4();
        let source = owner();
        let prompt = Counter::new(42).unwrap();
        let exact = "printf 'history command with spaces'";
        let mut history = CommandHistory {
            catalog: Some(Catalog {
                id,
                owner: source.clone(),
                prompt,
                records: vec![CommandHistoryRecord {
                    command: exact.into(),
                    cwd: Some("/project".into()),
                    exit_code: 0,
                    end_time_ms: Some(10),
                }],
                spent: false,
            }),
        };
        assert!(history
            .insert(&source, Uuid::new_v4(), 1, |_, _| panic!(
                "foreign catalog reached insertion"
            ))
            .is_err());
        let mut stale = source.clone();
        stale.generation += 1;
        assert!(history
            .insert(&stale, id, 1, |_, _| panic!(
                "foreign source reached insertion"
            ))
            .is_err());
        assert!(history
            .insert(&source, id, 0, |_, _| panic!(
                "invalid record reached insertion"
            ))
            .is_err());
        assert!(history
            .insert(&source, id, 1, |_, _| Err("prompt retired".into()))
            .is_err());
        history
            .insert(&source, id, 1, |actual_prompt, command| {
                assert_eq!(actual_prompt.get(), 42);
                assert_eq!(command, exact);
                Ok(())
            })
            .unwrap();
        assert!(history
            .insert(&source, id, 1, |_, _| panic!(
                "repeated selection reached insertion"
            ))
            .is_err());
    }
}
