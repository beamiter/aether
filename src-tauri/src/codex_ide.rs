//! Independent, window-owned local Codex app-server session.
use jterm_core::codex_ide::{Attachment, Client, PastedImage, Permission, Snapshot};
use serde::Serialize;
use sha2::{Digest, Sha256};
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
    let _ = retire_lease(state, None);
}

fn retire_lease(shared: &Shared, lease: Option<u32>) -> Result<(), String> {
    // A delayed close must not retire a newer session between checking the
    // lease and taking ownership of the client.
    let active = {
        let mut state = lock(shared)?;
        if lease.is_some_and(|lease| state.generation != lease) {
            return Err("The Codex workspace changed.".into());
        }
        state.generation = state.generation.saturating_add(1);
        state.opening = false;
        state.active.take()
    };
    // Process shutdown has its own bounded lifetime and must not block GTK.
    if let Some(active) = active {
        let _ = std::thread::Builder::new()
            .name("aether-codex-close".into())
            .spawn(move || drop(active));
    }
    Ok(())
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
        thread: Option<String>,
    },
    Steer {
        text: String,
        thread: String,
        token: u64,
    },
    SendImages {
        text: String,
        thread: Option<String>,
        images: Vec<ImageInput>,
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
    Permission {
        mode: Permission,
        revision: u64,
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

// Escalation must originate from the native modal, never just a WebView request.
async fn confirm_full<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    project: String,
) -> Result<(), String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let target = window.clone();
    window.run_on_main_thread(move || {
        use gtk::prelude::*;
        let Ok(parent) = target.gtk_window() else {return};
        let dialog = gtk::MessageDialog::new(Some(&parent),
            gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
            gtk::MessageType::Warning, gtk::ButtonsType::None,
            "Allow full access for this conversation?");
        dialog.set_secondary_text(Some(&format!("{project}\n\nCodex can edit files outside the project, use the network and run commands without prompting. Switching conversations resets full access.")));
        dialog.add_buttons(&[("Cancel",gtk::ResponseType::Cancel),("Allow full access",gtk::ResponseType::Accept)]);
        dialog.set_default_response(gtk::ResponseType::Cancel);
        dialog.connect_response(move |dialog, response| {
            let _ = tx.send(response == gtk::ResponseType::Accept);
            dialog.close();
        });
        dialog.show_all();
    }).map_err(|e| e.to_string())?;
    let accepted = tauri::async_runtime::spawn_blocking(move || rx.recv().unwrap_or(false))
        .await
        .map_err(|e| e.to_string())?;
    if !accepted {
        return Err("Full access cancelled.".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn codex_ide_action<R: Runtime>(
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Shared>,
    lease: u32,
    operation: Operation,
) -> Result<View, String> {
    super::require_terminal_window(&window)?;
    if let Operation::Permission {
        mode: Permission::Full,
        revision,
    } = &operation
    {
        let before = checked(&*lock(state.inner())?, lease)?.client.snapshot();
        if !before.ready || before.running || before.revision != *revision {
            return Err("Conversation changed. Review the permissions again.".into());
        }
        confirm_full(window, before.root.clone()).await?;
    }
    if let Operation::SendImages {
        text,
        thread,
        images,
    } = operation
    {
        let shared = state.inner().clone();
        return tauri::async_runtime::spawn_blocking(move || {
            send_images(&shared, lease, thread, text, images)
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    let state = lock(state.inner())?;
    let active = checked(&state, lease)?;
    let snapshot = active.client.snapshot();
    match operation {
        Operation::Send { text, thread } if snapshot.ready && !snapshot.running => {
            if snapshot.thread_id != thread {
                return Err("Return to the conversation containing this draft.".into());
            }
            check_message(&text)?;
            active.client.send(&text)?;
        }
        Operation::Steer {
            text,
            thread,
            token,
        } => {
            check_steer(&snapshot, &thread, token, &text)?;
            active.client.steer(token, &text)?;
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
        Operation::Permission { mode, revision }
            if snapshot.ready && !snapshot.running && revision == snapshot.revision =>
        {
            active.client.set_permission(mode)?;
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
    retire_lease(state.inner(), lease)
}

#[derive(Serialize)]
pub(crate) struct Preview {
    path: String,
    mime: String,
    text: Option<String>,
    base64: Option<String>,
    digest: Option<String>,
    line: Option<usize>,
    column: Option<usize>,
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

struct FileReference {
    parts: Vec<String>,
    line: Option<usize>,
    column: Option<usize>,
}

fn relative_file(root: &Path, path: &str) -> Result<FileReference, String> {
    if path.is_empty() || path.len() > 4096 || path.chars().any(char::is_control) {
        return Err("Invalid workspace file path.".into());
    }
    let (clean, line, column) = jterm_core::codex_conversation::strip_line_col(path);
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
    Ok(FileReference {
        parts,
        line,
        column,
    })
}

struct WorkspaceFile {
    path: String,
    line: Option<usize>,
    column: Option<usize>,
    bytes: Vec<u8>,
}

fn read_file(root: &Path, authorized: &File, path: &str) -> Result<WorkspaceFile, String> {
    use std::{
        ffi::CString,
        os::fd::{AsRawFd, FromRawFd},
    };
    let FileReference {
        parts,
        line,
        column,
    } = relative_file(root, path)?;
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
    Ok(WorkspaceFile {
        path: parts.join("/"),
        line,
        column,
        bytes,
    })
}

fn image_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        Some("image/png")
    } else if bytes.starts_with(b"\xff\xd8\xff") {
        Some("image/jpeg")
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        Some("image/gif")
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        Some("image/webp")
    } else {
        None
    }
}

// A preview can display a file without a suffix. Only enable attachment for
// paths accepted by the app-server client and consistent with the image bytes.
fn attachment_digest(root: &Path, path: &str, mime: &str, bytes: &[u8]) -> Option<String> {
    if root.join(path).to_str()?.len() > 2048 {
        return None;
    }
    let suffix = Path::new(path).extension()?.to_str()?.to_ascii_lowercase();
    match (suffix.as_str(), mime) {
        ("png", "image/png")
        | ("jpg" | "jpeg", "image/jpeg")
        | ("gif", "image/gif")
        | ("webp", "image/webp") => Some(format!("{:x}", Sha256::digest(bytes))),
        _ => None,
    }
}

fn read_workspace(root: &Path, authorized: &File, path: &str) -> Result<Preview, String> {
    let WorkspaceFile {
        path,
        line,
        column,
        bytes,
    } = read_file(root, authorized, path)?;
    let mime = image_mime(&bytes);
    let digest = mime.and_then(|m| attachment_digest(root, &path, m, &bytes));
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
        path,
        digest,
        mime: mime.into(),
        text,
        base64,
        line,
        column,
        bytes: Vec::new(),
    })
}

#[derive(serde::Deserialize)]
#[serde(untagged, deny_unknown_fields)]
pub(crate) enum ImageInput {
    Workspace(ImageAttachment),
    Clipboard { paste: String },
}

#[derive(Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ImageAttachment {
    path: String,
    digest: String,
}

fn check_steer(snapshot: &Snapshot, thread: &str, token: u64, text: &str) -> Result<(), String> {
    if !snapshot.ready
        || !snapshot.running
        || thread.is_empty()
        || snapshot.thread_id.as_deref() != Some(thread)
        || snapshot.approval.is_some()
        || snapshot.approvals_pending != 0
        || !(1..(1_u64 << 53)).contains(&token)
        || snapshot.steer_token != Some(token)
    {
        return Err(
            "The current turn cannot accept this instruction. Check the conversation.".into(),
        );
    }
    check_message(text)
}

fn check_message(text: &str) -> Result<(), String> {
    if text.trim().is_empty() || text.len() > 65536 {
        return Err("Message must contain 1 to 65536 bytes.".into());
    }
    Ok(())
}

fn checked_images(
    root: &Path,
    directory: &File,
    images: &[ImageAttachment],
) -> Result<Vec<String>, String> {
    use std::os::unix::fs::MetadataExt;
    if !(1..=8).contains(&images.len()) {
        return Err("Attach between one and eight workspace images.".into());
    }
    let mut paths = Vec::with_capacity(images.len());
    for image in images {
        let file = read_file(root, directory, &image.path)?;
        if file.path != image.path || file.line.is_some() || paths.contains(&file.path) {
            return Err("Choose each previewed workspace image once.".into());
        }
        let digest = image_mime(&file.bytes)
            .and_then(|m| attachment_digest(root, &file.path, m, &file.bytes));
        if digest.as_ref() != Some(&image.digest) {
            return Err("An attached image changed. Preview and attach it again.".into());
        }
        paths.push(file.path);
    }
    // The app-server consumes paths. Confirm the name still resolves to
    // the directory we authorized, including after a rename or replacement.
    let original = directory.metadata().map_err(|e| e.to_string())?;
    let current = root.symlink_metadata().map_err(|e| e.to_string())?;
    if !current.is_dir() || (current.dev(), current.ino()) != (original.dev(), original.ino()) {
        return Err("The Codex project moved. Reopen it before attaching files.".into());
    }
    paths
        .into_iter()
        .map(|path| {
            root.join(path)
                .into_os_string()
                .into_string()
                .map_err(|_| "Workspace image path must be UTF-8.".to_owned())
        })
        .collect()
}

fn send_images(
    shared: &Shared,
    lease: u32,
    thread: Option<String>,
    text: String,
    images: Vec<ImageInput>,
) -> Result<View, String> {
    if images.is_empty() || images.len() > 8 || text.len() > 65536 {
        return Err("Attach 1–8 images with at most 64 KiB of text.".into());
    }
    if images
        .iter()
        .all(|item| matches!(item, ImageInput::Workspace(_)))
    {
        check_message(&text)?;
    }
    let (root, directory, revision) = {
        let state = lock(shared)?;
        let active = checked(&state, lease)?;
        let snapshot = active.client.snapshot();
        if !snapshot.ready || snapshot.running || snapshot.thread_id != thread {
            return Err("Return to the conversation containing this draft.".into());
        }
        (
            active.root.clone(),
            active.directory.try_clone().map_err(|e| e.to_string())?,
            snapshot.revision,
        )
    };
    // Recheck the preview bytes on a blocking worker, without holding the
    // session lock or taking authority from a path supplied by the webview.
    let files: Vec<_> = images
        .iter()
        .filter_map(|image| match image {
            ImageInput::Workspace(file) => Some(file.clone()),
            _ => None,
        })
        .collect();
    let mut paths = if files.is_empty() {
        Vec::new()
    } else {
        checked_images(&root, &directory, &files)?
    }
    .into_iter();
    let mut attachments = Vec::new();
    for image in images {
        match image {
            ImageInput::Workspace(_) => attachments.push(Attachment::File(
                paths.next().ok_or("Missing workspace image")?,
            )),
            ImageInput::Clipboard { paste } => {
                Attachment::paste_into(&mut attachments, PastedImage::from_data_url(&paste)?)?
            }
        }
    }
    let state = lock(shared)?;
    let active = checked(&state, lease)?;
    let snapshot = active.client.snapshot();
    if snapshot.revision != revision || snapshot.thread_id != thread {
        return Err("The conversation changed. Review the draft before sending.".into());
    }
    active.client.send_with_attachments(&text, attachments)?;
    Ok(view(&state))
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
        let preview = read_workspace(&root, &directory, &path)?;
        // Closing or switching projects can invalidate an in-flight read.
        let state = lock(&shared)?;
        checked(&state, lease)?;
        Ok(preview)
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
        let image = relative_file(root, "/work/project/images/a.png").unwrap();
        assert_eq!(image.parts, ["images", "a.png"]);
        assert_eq!((image.line, image.column), (None, None));
        let source = relative_file(root, "./src/main.rs:42:7").unwrap();
        assert_eq!(source.parts, ["src", "main.rs"]);
        assert_eq!((source.line, source.column), (Some(42), Some(7)));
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
        let marked = read("./notes.txt:1:6").unwrap();
        assert_eq!(marked.path, "notes.txt");
        assert_eq!((marked.line, marked.column), (Some(1), Some(6)));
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

    #[test]
    fn steering_binds_plain_text_to_an_active_conversation_and_token() {
        use serde_json::{from_value, json};
        let request =
            json!({"action":"steer","thread":"active","token":11,"text":"Please run tests"});
        let Operation::Steer {
            text,
            thread,
            token,
        } = from_value(request).unwrap()
        else {
            panic!("wrong Codex action")
        };
        for wrong in [
            json!({"action":"steer","text":"Go","token":11}),
            json!({"action":"steer","thread":"active","text":"Go"}),
            json!({"action":"steer","thread":"active","token":11,"text":"Go","images":[]}),
            json!({"action":"steer","thread":"active","token":11,"text":"Go","allow":true}),
        ] {
            assert!(from_value::<Operation>(wrong).is_err());
        }
        let mut snapshot = Snapshot {
            ready: true,
            running: true,
            thread_id: Some("active".into()),
            steer_token: Some(11),
            ..Default::default()
        };
        assert!(check_steer(&snapshot, &thread, token, &text).is_ok());
        assert!(check_steer(&snapshot, &thread, token, &"a".repeat(65536)).is_ok());
        assert!(check_steer(&snapshot, &thread, token, &"界".repeat(22000)).is_err());
        assert!(check_steer(&snapshot, &thread, token, "  ").is_err());
        assert!(check_steer(&snapshot, "other", token, &text).is_err());
        assert!(check_steer(&snapshot, &thread, 12, &text).is_err());
        snapshot.approvals_pending = 1;
        assert!(check_steer(&snapshot, &thread, token, &text).is_err());
        snapshot.approvals_pending = 0;
        snapshot.running = false;
        assert!(check_steer(&snapshot, &thread, token, &text).is_err());
        snapshot.running = true;
        for invalid in [0, 1 << 53] {
            snapshot.steer_token = Some(invalid);
            assert!(check_steer(&snapshot, &thread, invalid, &text).is_err());
        }
    }

    #[test]
    fn attachments_require_an_explicit_image_operation() {
        use serde_json::{from_value, json};
        let file = json!({"path":"src/ui.png","digest":"preview"});
        let request = json!({"action":"sendimages","thread":"a","text":"Review","images":[file]});
        let Operation::SendImages { thread, images, .. } = from_value(request).unwrap() else {
            panic!("wrong Codex action")
        };
        assert_eq!(thread.as_deref(), Some("a"));
        assert_eq!(images.len(), 1);
        assert!(matches!(&images[0], ImageInput::Workspace(file) if file.path == "src/ui.png"));
        for wrong in [
            json!({"action":"send","text":"Review","images":[file]}),
            json!({"action":"sendimages","text":"Review","images":[{"path":"a.png"}]}),
            json!({"action":"sendimages","thread":"a","text":"Review","images":[file],"allow":true}),
            json!({"action":"sendimages","text":"Review","images":[{"path":"a.png","digest":"x","url":"https://example.org"}]}),
        ] {
            assert!(from_value::<Operation>(wrong).is_err());
        }
        assert!(check_message("  ").is_err());
        assert!(check_message(&"界".repeat(22000)).is_err());
        assert!(check_message("Review").is_ok());
    }

    #[test]
    fn attached_images_are_checked_against_preview_content_and_project_identity() {
        use std::os::unix::fs::symlink;
        let parent = tempfile::tempdir().unwrap();
        let root = parent.path().join("project");
        std::fs::create_dir(&root).unwrap();
        let directory = File::open(&root).unwrap();
        let path = root.join("图.png");
        let png = b"\x89PNG\r\n\x1a\nexample";
        std::fs::write(&path, png).unwrap();
        let preview = read_workspace(&root, &directory, "./图.png").unwrap();
        let digest = preview.digest.unwrap();
        assert_eq!(digest.len(), 64);
        assert_eq!(preview.mime, "image/png");
        let attachment = || ImageAttachment {
            path: preview.path.clone(),
            digest: digest.clone(),
        };
        let valid = |files: &[ImageAttachment]| checked_images(&root, &directory, files);
        assert_eq!(valid(&[attachment()]).unwrap(), [path.to_str().unwrap()]);
        assert!(valid(&[]).is_err());
        assert!(valid(&[attachment(), attachment()]).is_err());
        assert!(valid(&[ImageAttachment {
            path: "图.png:1".into(),
            digest: digest.clone()
        }])
        .is_err());
        let mut many = Vec::new();
        for n in 0..9 {
            let name = format!("image-{n}.png");
            std::fs::write(root.join(&name), png).unwrap();
            many.push(ImageAttachment {
                path: name,
                digest: digest.clone(),
            });
        }
        assert_eq!(valid(&many[..8]).unwrap().len(), 8);
        assert!(valid(&many).is_err());
        for name in ["图.png ", "图.jpg", "图", "图.bin"] {
            std::fs::write(root.join(name), png).unwrap();
            let preview = read_workspace(&root, &directory, name).unwrap();
            assert_eq!(preview.mime, "image/png");
            assert!(preview.digest.is_none());
            assert!(valid(&[ImageAttachment {
                path: name.into(),
                ..attachment()
            }])
            .is_err());
        }
        std::fs::write(&path, b"\x89PNG\r\n\x1a\nchanged").unwrap();
        assert!(valid(&[attachment()]).is_err());
        std::fs::write(&path, b"ordinary text").unwrap();
        assert!(read_workspace(&root, &directory, "图.png")
            .unwrap()
            .digest
            .is_none());
        assert!(valid(&[attachment()]).is_err());
        std::fs::remove_file(&path).unwrap();
        symlink(root.join("image-0.png"), &path).unwrap();
        assert!(valid(&[attachment()]).is_err());
        std::fs::remove_file(&path).unwrap();
        std::fs::write(&path, png).unwrap();
        std::fs::rename(&root, parent.path().join("old")).unwrap();
        std::fs::create_dir(&root).unwrap();
        std::fs::write(&path, png).unwrap();
        assert!(valid(&[attachment()]).is_err());
    }

    #[test]
    fn delayed_close_preserves_a_newer_workspace_lease() {
        let state = Arc::new(Mutex::new(Ide {
            generation: 3,
            opening: true,
            active: None,
        }));
        assert!(retire_lease(&state, Some(2)).is_err());
        assert!(lock(&state).unwrap().opening);
        retire_lease(&state, Some(3)).unwrap();
        let state = lock(&state).unwrap();
        assert!(!state.opening);
        assert_eq!(state.generation, 4);
    }
}
