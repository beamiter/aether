mod ssh;
use crate::local_sessions::LocalSessions;
use gtk::prelude::*;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, Ordering},
    Arc, Mutex, OnceLock, TryLockError,
};
use tauri_terminal_frame_bridge::semantic::Attachment;

struct Authorization {
    scope: String,
    sequence: AtomicU32,
    current: AtomicBool,
    read: Mutex<Option<ReadContext>>,
    remote: Mutex<Option<Arc<ssh::Context>>>,
}
static AUTHORIZATION: OnceLock<Mutex<Option<Arc<Authorization>>>> = OnceLock::new();
fn install_authorization(scope: String) -> Result<(), String> {
    let mut slot = AUTHORIZATION
        .get_or_init(Mutex::default)
        .lock()
        .map_err(|_| "Clipboard authorization unavailable.")?;
    if let Some(previous) = slot.take() {
        previous.current.store(false, Ordering::Release);
        retire_read(&previous);
        ssh::retire(&previous);
    }
    *slot = Some(Arc::new(Authorization {
        scope,
        sequence: AtomicU32::new(0),
        current: AtomicBool::new(true),
        read: Mutex::new(None),
        remote: Mutex::new(None),
    }));
    Ok(())
}
fn admit(scope: &str, sequence: u32) -> Option<Arc<Authorization>> {
    let slot = AUTHORIZATION.get_or_init(Mutex::default).lock().ok()?;
    let authorization = slot.as_ref()?.clone();
    if authorization.scope != scope
        || sequence == 0
        || authorization.sequence.fetch_max(sequence, Ordering::AcqRel) >= sequence
    {
        return None;
    }
    Some(authorization)
}
fn current(authorization: &Authorization, sequence: u32) -> bool {
    authorization.current.load(Ordering::Acquire)
        && authorization.sequence.load(Ordering::Acquire) == sequence
}

struct ReadContext {
    owner: Attachment,
    fence: Arc<AtomicBool>,
}
static READ_IN_FLIGHT: AtomicBool = AtomicBool::new(false);
static READ_TIMES: OnceLock<Mutex<std::collections::VecDeque<std::time::Instant>>> =
    OnceLock::new();

fn retire_read(authorization: &Authorization) {
    if let Some(context) = authorization
        .read
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
        .take()
    {
        context.fence.store(false, Ordering::Release);
    }
}
fn revoke_native_reads() {
    let slot = AUTHORIZATION
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if let Some(authorization) = &*slot {
        retire_read(authorization);
        ssh::revoke(authorization);
    }
}
fn read_context(
    authorization: &Authorization,
    owner: Option<&Attachment>,
    allowed: bool,
    refresh: bool,
) -> Option<Arc<AtomicBool>> {
    let mut slot = authorization
        .read
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    let same = slot.as_ref().is_some_and(|context| {
        Some(&context.owner) == owner && context.fence.load(Ordering::Acquire)
    });
    if refresh || !allowed || !same {
        if let Some(previous) = slot.take() {
            previous.fence.store(false, Ordering::Release);
        }
        if allowed {
            if let Some(owner) = owner {
                *slot = Some(ReadContext {
                    owner: owner.clone(),
                    fence: Arc::new(AtomicBool::new(true)),
                });
            }
        }
    }
    slot.as_ref().map(|context| context.fence.clone())
}
fn install_focus_watch(window: &gtk::ApplicationWindow) {
    thread_local! { static INSTALLED: std::cell::Cell<bool> = const { std::cell::Cell::new(false) }; }
    if INSTALLED.with(|installed| installed.replace(true)) {
        return;
    }
    window.connect_is_active_notify(|window| {
        if !window.is_active() || !window.is_visible() {
            revoke_native_reads();
        }
    });
    window.connect_visible_notify(|window| {
        if !window.is_active() || !window.is_visible() {
            revoke_native_reads();
        }
    });
}
fn rate_allows_read() -> bool {
    let now = std::time::Instant::now();
    let mut times = READ_TIMES
        .get_or_init(Mutex::default)
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    while times
        .front()
        .is_some_and(|last| now.duration_since(*last) >= std::time::Duration::from_secs(1))
    {
        times.pop_front();
    }
    if times.len() >= 4 {
        return false;
    }
    times.push_back(now);
    true
}
fn respond_read(
    shared: Arc<Mutex<LocalSessions>>,
    authorization: Arc<Authorization>,
    scope: String,
    owner: Attachment,
    query: jterm_engine::clipboard::ReadQuery,
    fence: Arc<AtomicBool>,
    text: Option<String>,
) {
    tauri::async_runtime::spawn(async move {
        let _ = crate::run_bridge(shared, move |sessions| {
            let allowed =
                authorization.current.load(Ordering::Acquire) && fence.load(Ordering::Acquire);
            sessions.clipboard_read_response(
                &scope,
                &owner,
                &query,
                if allowed { text.as_deref() } else { None },
            )
        })
        .await;
    });
}
fn begin_read(
    native: &gtk::ApplicationWindow,
    shared: Arc<Mutex<LocalSessions>>,
    authorization: Arc<Authorization>,
    scope: String,
    owner: Attachment,
    query: jterm_engine::clipboard::ReadQuery,
    fence: Arc<AtomicBool>,
) {
    if !native.is_active()
        || !native.is_visible()
        || !fence.load(Ordering::Acquire)
        || READ_IN_FLIGHT
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
    {
        respond_read(shared, authorization, scope, owner, query, fence, None);
        return;
    }
    if !rate_allows_read() {
        READ_IN_FLIGHT.store(false, Ordering::Release);
        respond_read(shared, authorization, scope, owner, query, fence, None);
        return;
    }
    let Some(clipboard) = gtk::Clipboard::default(&native.display()) else {
        READ_IN_FLIGHT.store(false, Ordering::Release);
        respond_read(shared, authorization, scope, owner, query, fence, None);
        return;
    };
    let finished = std::rc::Rc::new(std::cell::Cell::new(false));
    let timeout_finished = finished.clone();
    let timeout_shared = shared.clone();
    let timeout_authorization = authorization.clone();
    let timeout_scope = scope.clone();
    let timeout_owner = owner.clone();
    let timeout_query = query.clone();
    let timeout_fence = fence.clone();
    gtk::glib::timeout_add_local_once(std::time::Duration::from_secs(2), move || {
        if !timeout_finished.replace(true) {
            // Keep the single GTK request reserved until its actual callback.
            // A hung provider cannot accumulate native selection requests.
            respond_read(
                timeout_shared,
                timeout_authorization,
                timeout_scope,
                timeout_owner,
                timeout_query,
                timeout_fence,
                None,
            );
        }
    });
    let native = native.downgrade();
    clipboard.request_contents(
        &gtk::gdk::Atom::intern("UTF8_STRING"),
        move |_, selection| {
            READ_IN_FLIGHT.store(false, Ordering::Release);
            if finished.replace(true) {
                return;
            }
            let authorized = authorization.current.load(Ordering::Acquire)
                && fence.load(Ordering::Acquire)
                && native
                    .upgrade()
                    .is_some_and(|window| window.is_active() && window.is_visible());
            let text = if authorized
                && selection.format() == 8
                && (0..=jterm_engine::clipboard::max_read_text_bytes(query.terminator()) as i32)
                    .contains(&selection.length())
            {
                String::from_utf8(selection.data()).ok()
            } else {
                None
            };
            respond_read(shared, authorization, scope, owner, query, fence, text);
        },
    );
}

// Both explicit selection copy and approved OSC52 effects publish exact bytes
// under the same UTF-8 targets on X11 and Wayland.
pub(crate) fn set_display_clipboard(
    display: &gtk::gdk::Display,
    text: String,
) -> Result<(), String> {
    let clipboard = gtk::Clipboard::default(display)
        .ok_or_else(|| "The system clipboard is unavailable.".to_owned())?;
    let targets = ["UTF8_STRING", "text/plain;charset=utf-8", "text/plain"]
        .map(|mime| gtk::TargetEntry::new(mime, gtk::TargetFlags::empty(), 0));
    if clipboard.set_with_data(&targets, move |_, data, _| {
        data.set(&data.target(), 8, text.as_bytes());
    }) {
        Ok(())
    } else {
        Err("The system clipboard refused the text.".into())
    }
}

#[tauri::command]
pub(crate) async fn begin_terminal_clipboard_scope<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<String, String> {
    crate::require_terminal_window(&window)?;
    let scope = crate::run_bridge(sessions.inner().clone(), |sessions| {
        Ok(sessions.begin_clipboard_scope())
    })
    .await?;
    install_authorization(scope.clone())?;
    Ok(scope)
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri binds scope, owner and independent consent fields.
pub(crate) async fn tick_terminal_clipboard<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    scope: String,
    sequence: u32,
    owner: Option<Attachment>,
    enabled: bool,
    read_enabled: Option<bool>,
    refresh: bool,
    ssh_view: Option<String>,
    terminal: tauri::State<'_, Arc<Mutex<crate::ssh_terminal::SshTerminal>>>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<bool, String> {
    crate::require_terminal_window(&window)?;
    if scope.len() != 32 {
        return Err("Invalid clipboard scope.".into());
    }
    let Some(authorization) = admit(&scope, sequence) else {
        return Ok(false);
    };
    // Revoke the previous read fence as soon as a newer presentation boundary
    // is admitted, before waiting for GTK or the session registry.
    if refresh {
        retire_read(&authorization);
    }
    if let Some(view) = ssh_view {
        retire_read(&authorization);
        return ssh::tick(
            window,
            terminal.inner().clone(),
            authorization,
            scope,
            sequence,
            view,
            owner,
            enabled,
            read_enabled.unwrap_or(false),
            refresh,
        )
        .await;
    }
    ssh::retire_current(&authorization, sequence);
    let shared = sessions.inner().clone();
    let target = window.clone();
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let result = (|| {
                if !current(&authorization, sequence) {
                    return Ok(false);
                }
                let native = target.gtk_window().map_err(|error| error.to_string())?;
                install_focus_watch(&native);
                let focused = native.is_active() && native.is_visible();
                let read_fence = read_context(
                    &authorization,
                    owner.as_ref(),
                    read_enabled.unwrap_or(false) && focused,
                    refresh,
                );
                let effects = {
                    let mut sessions = match shared.try_lock() {
                        Ok(sessions) => sessions,
                        Err(TryLockError::WouldBlock) => return Ok(false),
                        Err(TryLockError::Poisoned(_)) => {
                            return Err("Terminal clipboard owner is unavailable.".into())
                        }
                    };
                    sessions.clipboard_access_step(
                        &scope,
                        sequence,
                        owner.as_ref(),
                        enabled && focused,
                        read_fence.clone(),
                        refresh,
                    )?
                };
                let mut applied = false;
                if let Some(text) = effects.write {
                    if current(&authorization, sequence)
                        && native.is_active()
                        && native.is_visible()
                    {
                        set_display_clipboard(&native.display(), text)?;
                        applied = true;
                    }
                }
                if let (Some(query), Some(owner), Some(fence)) = (effects.query, owner, read_fence)
                {
                    begin_read(
                        &native,
                        shared.clone(),
                        authorization.clone(),
                        scope,
                        owner,
                        query,
                        fence,
                    );
                }
                Ok(applied)
            })();
            let _ = sender.try_send(result);
        })
        .map_err(|error| error.to_string())?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "Terminal clipboard callback was cancelled.".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn read_fences_survive_ordinary_ticks_but_not_owner_or_document_boundaries() {
        let authorization = Authorization {
            scope: "local".into(),
            sequence: AtomicU32::new(1),
            current: AtomicBool::new(true),
            read: Mutex::new(None),
            remote: Mutex::new(None),
        };
        let owner = Attachment {
            session: "a".repeat(32),
            epoch: 1,
            generation: 1,
        };
        assert!(read_context(&authorization, Some(&owner), false, true).is_none());
        let first = read_context(&authorization, Some(&owner), true, true).unwrap();
        authorization.sequence.store(2, Ordering::Release);
        assert!(Arc::ptr_eq(
            &first,
            &read_context(&authorization, Some(&owner), true, false).unwrap()
        ));
        let next = Attachment {
            generation: 2,
            ..owner.clone()
        };
        let second = read_context(&authorization, Some(&next), true, false).unwrap();
        assert!(!first.load(Ordering::Acquire));
        assert!(second.load(Ordering::Acquire));
        retire_read(&authorization);
        assert!(!second.load(Ordering::Acquire));
    }
    #[test]
    fn newer_request_and_document_scope_retire_deferred_provider_commits() {
        let first = "a".repeat(32);
        install_authorization(first.clone()).unwrap();
        let old = admit(&first, 1).unwrap();
        assert!(current(&old, 1));
        let newer = admit(&first, 2).unwrap();
        assert!(!current(&old, 1));
        assert!(current(&newer, 2));
        assert!(admit(&first, 1).is_none());
        assert!(admit(&first, 2).is_none());
        let second = "b".repeat(32);
        install_authorization(second.clone()).unwrap();
        assert!(!current(&newer, 2));
        assert!(admit(&first, 3).is_none());
        assert!(current(&admit(&second, 1).unwrap(), 1));
    }
}
