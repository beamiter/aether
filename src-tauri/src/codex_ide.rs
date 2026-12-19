//! Independent, window-owned local Codex app-server session.
use jterm_core::codex_ide::{Client, Snapshot};
use serde::Serialize;
use std::{
    fs::File,
    io::Read,
    path::{Component, Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::Runtime;

#[derive(Default)]
pub(crate) struct Ide {
    generation: u32,
    opening: bool,
    active: Option<Active>,
}
struct OpenGuard {
    shared: Shared,
    generation: u32,
}
impl Drop for OpenGuard {
    fn drop(&mut self) {
        if let Ok(mut state) = self.shared.lock() {
            if state.generation == self.generation {
                state.opening = false;
            }
        }
    }
}
struct Active {
    client: Client,
    root: PathBuf,
    directory: File,
}
type Shared = Arc<Mutex<Ide>>;

#[derive(Serialize)]
pub(crate) struct View {
    lease: u32,
    snapshot: Option<Snapshot>,
}
fn view(state: &Ide) -> View {
    View {
        lease: state.generation,
        snapshot: state
            .active
            .as_ref()
            .map(|s| (*s.client.snapshot()).clone()),
    }
}
fn checked(state: &Ide, lease: u32) -> Result<&Active, String> {
    if state.generation != lease {
        return Err("The Codex workspace changed. Reopen its current conversation.".into());
    }
    state
        .active
        .as_ref()
        .ok_or_else(|| "Select a Codex workspace first.".into())
}
fn lock(state: &Shared) -> Result<std::sync::MutexGuard<'_, Ide>, String> {
    state
        .lock()
        .map_err(|_| "Codex session state is unavailable.".into())
}
pub(crate) fn retire(state: &Shared) {
    let active = if let Ok(mut state) = state.lock() {
        state.generation = state.generation.saturating_add(1);
        state.opening = false;
        state.active.take()
    } else {
        None
    };
    // Process shutdown has its own bounded lifetime and must not block GTK.
    if let Some(active) = active {
        let _ = std::thread::Builder::new()
            .name("aether-codex-close".into())
            .spawn(move || drop(active));
    }
}

async fn select_root<R: Runtime>(window: tauri::WebviewWindow<R>) -> Result<PathBuf, String> {
    let (sender, receiver) = std::sync::mpsc::channel();
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            use gtk::prelude::*;
            let Some(parent) = target.gtk_window().ok() else {
                let _ = sender.send(None);
                return;
            };
            // A local Entry keeps authorization usable when optional file
            // monitor/portal services are unavailable. The page never supplies
            // this path. Only the native Accept response admits it.
            let dialog = gtk::Dialog::with_buttons(
                Some("Authorize Codex workspace"),
                Some(&parent),
                gtk::DialogFlags::MODAL,
                &[("Cancel", gtk::ResponseType::Cancel), ("Open workspace", gtk::ResponseType::Accept)],
            );
            dialog.set_default_size(620, 220);
            dialog.set_resizable(false);
            dialog.set_default_response(gtk::ResponseType::Accept);
            dialog.set_response_sensitive(gtk::ResponseType::Accept, false);
            let content = dialog.content_area();
            content.set_border_width(16);
            content.set_spacing(12);
            let notice = gtk::Label::new(Some(
                "Choose the local project to authorize. Codex can edit files within this workspace (workspace-write) and asks for approvals when required (on-request).",
            ));
            notice.set_line_wrap(true);
            notice.set_max_width_chars(72);
            notice.set_xalign(0.0);
            content.pack_start(&notice, false, false, 0);
            let label = gtk::Label::new(Some("Absolute local project directory"));
            label.set_xalign(0.0);
            content.pack_start(&label, false, false, 0);
            let entry = gtk::Entry::new();
            entry.set_placeholder_text(Some("/absolute/path/to/project"));
            entry.set_activates_default(true);
            content.pack_start(&entry, false, false, 0);
            let weak_dialog = dialog.downgrade();
            entry.connect_changed(move |entry| {
                if let Some(dialog) = weak_dialog.upgrade() {
                    let text = entry.text();
                    let path = Path::new(text.as_str());
                    dialog.set_response_sensitive(gtk::ResponseType::Accept, path.is_absolute());
                }
            });
            let browsing = std::rc::Rc::new(std::cell::RefCell::new(None::<gtk::FileChooserNative>));
            let browse = gtk::Button::with_label("Browse folders…");
            content.pack_start(&browse, false, false, 0);
            let weak_dialog = dialog.downgrade();
            let selected = entry.downgrade();
            let pending = browsing.clone();
            browse.connect_clicked(move |_| {
                let (Some(dialog), Some(entry)) = (weak_dialog.upgrade(), selected.upgrade()) else { return; };
                if pending.borrow().is_some() { return; }
                let picker = gtk::FileChooserNative::new(
                    Some("Select Codex workspace"), Some(&dialog),
                    gtk::FileChooserAction::SelectFolder, Some("Select folder"), Some("Cancel"),
                );
                picker.set_local_only(true);
                picker.set_modal(true);
                *pending.borrow_mut() = Some(picker.clone());
                let pending = pending.clone();
                picker.connect_response(move |picker, response| {
                    if response == gtk::ResponseType::Accept {
                        if let Some(path) = picker.filename().and_then(|p| p.to_str().map(str::to_owned)) {
                            entry.set_text(&path);
                        }
                    }
                    pending.borrow_mut().take();
                    picker.destroy();
                });
                picker.show();
            });
            dialog.connect_destroy(move |_| {
                if let Some(picker) = browsing.borrow_mut().take() { picker.destroy(); }
            });
            let sender = Arc::new(Mutex::new(Some(sender)));
            let cancel = sender.clone();
            let closing = dialog.clone();
            let handler = parent.connect_destroy(move |_| {
                if let Ok(mut send) = cancel.lock() {
                    if let Some(send) = send.take() {
                        let _ = send.send(None);
                    }
                }
                // GTK main-thread teardown. The chooser sender has been
                // retired and no subsequent callback uses this dialog.
                unsafe { closing.destroy(); }
            });
            let parent = parent.downgrade();
            let handler = std::cell::RefCell::new(Some(handler));
            dialog.connect_response(move |dialog, response| {
                if let Some(parent) = parent.upgrade() {
                    if let Some(id) = handler.take() {
                        parent.disconnect(id);
                    }
                }
                let text = entry.text();
                let path = Path::new(text.as_str());
                let selected = (response == gtk::ResponseType::Accept && path.is_absolute())
                    .then(|| path.to_path_buf());
                if let Ok(mut send) = sender.lock() {
                    if let Some(send) = send.take() {
                        let _ = send.send(selected);
                    }
                }
                // The response is consumed and the parent cleanup handler
                // disconnected. This is the final widget operation.
                unsafe { dialog.destroy(); }
            });
            dialog.show_all();
            // Focus the native path entry after mapping, before admitting input.
            if let Some(entry) = dialog.content_area().children().into_iter().find_map(|widget| widget.downcast::<gtk::Entry>().ok()) { entry.grab_focus(); }
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        receiver
            .recv()
            .map_err(|_| "Workspace selection was closed.".to_owned())?
            .ok_or_else(|| "Workspace selection cancelled.".into())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn codex_ide_open<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Shared>,
) -> Result<View, String> {
    super::require_terminal_window(&window)?;
    let shared = state.inner().clone();
    // A later open or close retires the chooser result before process launch.
    let generation = {
        let mut current = lock(&shared)?;
        if current.active.is_some() {
            return Err("Close the current Codex workspace before opening another.".into());
        }
        if current.opening {
            return Err("A workspace authorization dialog is already open.".into());
        }
        current.generation = current
            .generation
            .checked_add(1)
            .ok_or("Codex session limit reached")?;
        current.opening = true;
        current.generation
    };
    let _guard = OpenGuard {
        shared: shared.clone(),
        generation,
    };
    let selected = select_root(window).await?;
    tauri::async_runtime::spawn_blocking(move || {
        use std::os::unix::fs::OpenOptionsExt;
        let root = selected
            .canonicalize()
            .map_err(|e| format!("Cannot open workspace: {e}"))?;
        let directory = std::fs::OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(&root)
            .map_err(|e| e.to_string())?;
        let mut current = lock(&shared)?;
        if current.generation != generation {
            return Err("Workspace selection expired.".into());
        }
        let client = Client::launch(&root)?;
        current.opening = false;
        current.active = Some(Active {
            client,
            root,
            directory,
        });
        Ok(view(&current))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) fn codex_ide_snapshot<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Shared>,
    lease: u32,
    revision: Option<u64>,
) -> Result<Option<View>, String> {
    super::require_terminal_window(&window)?;
    let state = lock(state.inner())?;
    let active = checked(&state, lease)?;
    if revision == Some(active.client.snapshot().revision) {
        return Ok(None);
    }
    Ok(Some(view(&state)))
}

/// Bind each decision to exactly the payload required by its operation.
#[derive(serde::Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub(crate) enum Operation {
    Send {
        text: String,
    },
    Interrupt,
    New,
    Resume {
        thread: String,
    },
    Refresh,
    Older,
    Archive {
        thread: String,
    },
    Configure {
        model: Option<String>,
        effort: Option<String>,
    },
    Decide {
        token: u64,
        allow: bool,
    },
}

#[tauri::command]
pub(crate) fn codex_ide_action<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Shared>,
    lease: u32,
    operation: Operation,
) -> Result<View, String> {
    super::require_terminal_window(&window)?;
    let state = lock(state.inner())?;
    let active = checked(&state, lease)?;
    let snapshot = active.client.snapshot();
    match operation {
        Operation::Send { text } if snapshot.ready && !snapshot.running => {
            if text.trim().is_empty() || text.len() > 65536 {
                return Err("Message must contain 1 to 65536 bytes.".into());
            }
            active.client.send(&text)?;
        }
        Operation::Interrupt if snapshot.running => active.client.interrupt()?,
        Operation::New if snapshot.ready && !snapshot.running => active.client.new_thread()?,
        Operation::Resume { thread } if snapshot.ready && !snapshot.running => {
            if !snapshot.threads.iter().any(|t| t.id == thread) {
                return Err("Conversation is no longer listed for this workspace.".into());
            }
            active.client.resume(&thread)?;
        }
        Operation::Refresh if snapshot.ready && !snapshot.running => {
            active.client.refresh_threads()?;
        }
        Operation::Older if snapshot.ready && !snapshot.running && snapshot.has_more_turns => {
            active.client.load_older_turns()?;
        }
        Operation::Archive { thread } if snapshot.ready && !snapshot.running => {
            if !snapshot.threads.iter().any(|t| t.id == thread) {
                return Err("Conversation is no longer listed for this workspace.".into());
            }
            active.client.archive_thread(&thread)?;
        }
        Operation::Configure { model, effort } if snapshot.ready && !snapshot.running => {
            active.client.set_model(model, effort)?;
        }
        Operation::Decide { token, allow } => {
            if snapshot.approval.as_ref().map(|a| a.token) != Some(token) {
                return Err("Approval expired.".into());
            }
            active.client.decide(token, allow)?;
        }
        _ => return Err("That Codex action is unavailable in the current session.".into()),
    }
    Ok(view(&state))
}

#[tauri::command]
pub(crate) fn codex_ide_close<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Shared>,
    lease: Option<u32>,
) -> Result<(), String> {
    super::require_terminal_window(&window)?;
    if let Some(lease) = lease {
        let current = lock(state.inner())?;
        if current.generation != lease {
            return Err("The Codex workspace changed.".into());
        }
    }
    retire(state.inner());
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct Preview {
    path: String,
    mime: String,
    text: Option<String>,
    base64: Option<String>,
    line: Option<usize>,
    bytes: Vec<u8>,
}

fn encode_base64(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = chunk.get(1).copied().unwrap_or(0) as u32;
        let b2 = chunk.get(2).copied().unwrap_or(0) as u32;
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 0x3f) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 0x3f) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn relative_file(root: &Path, path: &str) -> Result<(Vec<String>, Option<usize>), String> {
    if path.is_empty() || path.len() > 4096 || path.chars().any(char::is_control) {
        return Err("Invalid workspace file path.".into());
    }
    let (clean, line, _) = jterm_core::codex_conversation::strip_line_col(path);
    let path = Path::new(clean);
    let relative = if path.is_absolute() {
        path.strip_prefix(root)
            .map_err(|_| "File is outside the selected workspace.")?
    } else {
        path
    };
    let mut parts = Vec::new();
    for part in relative.components() {
        match part {
            Component::Normal(part) if part != ".git" => {
                parts.push(part.to_str().ok_or("File path is not UTF-8.")?.to_owned());
            }
            Component::CurDir => {}
            _ => return Err("File is outside the selected workspace.".into()),
        }
    }
    if parts.is_empty() || parts.len() > 64 {
        return Err("Invalid workspace file path.".into());
    }
    Ok((parts, line))
}

fn read_workspace(root: &Path, authorized: &File, path: &str) -> Result<Preview, String> {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };
    let (parts, line) = relative_file(root, path)?;
    let mut directory = authorized.try_clone().map_err(|e| e.to_string())?;
    for (index, part) in parts.iter().enumerate() {
        let name = CString::new(part.as_bytes()).map_err(|_| "Invalid file name.")?;
        let last = index == parts.len() - 1;
        let flags = libc::O_RDONLY
            | libc::O_CLOEXEC
            | libc::O_NOFOLLOW
            | libc::O_NONBLOCK
            | if last { 0 } else { libc::O_DIRECTORY };
        // Each component is opened relative to the pinned authorized directory.
        // O_NOFOLLOW applies to every component, including the final file.
        let fd = unsafe { libc::openat(directory.as_raw_fd(), name.as_ptr(), flags) };
        if fd < 0 {
            return Err(format!(
                "Cannot preview workspace file: {}",
                std::io::Error::last_os_error()
            ));
        }
        directory = unsafe { File::from_raw_fd(fd) };
    }
    let meta = directory.metadata().map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > 8 * 1024 * 1024 {
        return Err("Preview requires a regular file smaller than 8 MiB.".into());
    }
    let mut bytes = Vec::new();
    directory
        .take(8 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("Preview file grew beyond 8 MiB.".into());
    }
    let mime = if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    };
    let (mime, text, base64) = if let Some(mime) = mime {
        (mime, None, Some(encode_base64(&bytes)))
    } else {
        if bytes.len() > 2 * 1024 * 1024 {
            return Err("Text preview is limited to 2 MiB.".into());
        }
        let text = String::from_utf8(bytes)
            .map_err(|_| "This file is not UTF-8 text or a supported image.")?;
        if text.contains('\0') {
            return Err("Binary file preview is unavailable.".into());
        }
        ("text/plain", Some(text), None)
    };
    Ok(Preview {
        path: parts.join("/"),
        mime: mime.into(),
        text,
        base64,
        line,
        bytes: Vec::new(),
    })
}

#[tauri::command]
pub(crate) async fn codex_ide_preview<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Shared>,
    lease: u32,
    path: String,
) -> Result<Preview, String> {
    super::require_terminal_window(&window)?;
    let shared = state.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Clone the pinned directory descriptor before releasing the session lock
        // so disk I/O never stalls snapshot polling, actions, or close.
        let (root, directory) = {
            let state = lock(&shared)?;
            let active = checked(&state, lease)?;
            (
                active.root.clone(),
                active.directory.try_clone().map_err(|e| e.to_string())?,
            )
        };
        read_workspace(&root, &directory, &path)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn workspace_paths_require_all_components_under_the_chosen_root() {
        let root = Path::new("/work/project");
        assert_eq!(
            relative_file(root, "/work/project/images/a.png").unwrap(),
            (vec!["images".to_owned(), "a.png".to_owned()], None)
        );
        assert_eq!(
            relative_file(root, "./src/main.rs:42:7").unwrap(),
            (vec!["src".to_owned(), "main.rs".to_owned()], Some(42))
        );
        assert_eq!(encode_base64(b"hello"), "aGVsbG8=");
        for path in [
            "../secret",
            "src/../../secret",
            "/work/project2/a",
            "/etc/passwd",
            ".git/config",
            "a\0b",
            "",
        ] {
            assert!(relative_file(root, path).is_err(), "{path}");
        }
    }
    #[test]
    fn file_preview_refuses_symlinks_and_does_not_escape_the_pinned_directory() {
        use std::os::unix::{
            ffi::OsStrExt,
            fs::{symlink, OpenOptionsExt},
        };
        let folder = tempfile::tempdir().unwrap();
        let root = folder.path().join("project");
        std::fs::create_dir(&root).unwrap();
        std::fs::create_dir(root.join("images")).unwrap();
        std::fs::write(root.join("notes.txt"), "safe workspace bytes").unwrap();
        std::fs::write(folder.path().join("outside.txt"), "private").unwrap();
        let directory = File::open(&root).unwrap();
        let read = |path: &str| read_workspace(&root, &directory, path);
        assert_eq!(
            read("notes.txt").unwrap().text.as_deref(),
            Some("safe workspace bytes")
        );
        assert_eq!(
            read(root.join("notes.txt").to_str().unwrap())
                .unwrap()
                .text
                .as_deref(),
            Some("safe workspace bytes")
        );
        symlink(folder.path().join("outside.txt"), root.join("linked.txt")).unwrap();
        symlink(folder.path(), root.join("linked-dir")).unwrap();
        for path in [
            "linked.txt",
            "linked-dir/outside.txt",
            "../outside.txt",
            "images",
            ".git/config",
        ] {
            assert!(read(path).is_err(), "{path}");
        }
        let fifo = std::ffi::CString::new(root.join("fifo").as_os_str().as_bytes()).unwrap();
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        assert!(read("fifo").is_err());
        let big = std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .custom_flags(libc::O_NOFOLLOW)
            .open(root.join("large.txt"))
            .unwrap();
        big.set_len(8 * 1024 * 1024 + 1).unwrap();
        assert!(read("large.txt").is_err());
    }
}
