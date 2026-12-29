//! Child-local, explicit Vim entry. Only the shared host receives expanded
//! argv. The WebView gets a notification, never an executable or a token.
use super::{Request, Workbench};
use crate::local_sessions::LocalSessions;
use jterm_core::{
    runtime_wake::WakeSink,
    vim9::{
        set_shell_vim_wake, shell_argv_eligible, take_shell_vim_requests, Vim9EntryRequest,
        Vim9ShellCompletion, Vim9ShellIntegration,
    },
};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{ipc::Channel, WebviewWindow};

pub(crate) struct Source {
    pub session: String,
    pub completion: Option<Vim9ShellCompletion>,
    #[cfg(target_os = "linux")]
    pub start: Option<crate::codex_preview::VimStart>,
}

#[derive(Clone, Serialize)]
#[serde(untagged)]
pub(crate) enum Notice {
    Editor {
        session: String,
        error: Option<&'static str>,
    },
    #[cfg(target_os = "linux")]
    Preview {
        session: String,
        preview: &'static str,
    },
    #[cfg(target_os = "linux")]
    PreviewWait {
        #[serde(flatten)]
        owner: crate::Attachment,
        wait_id: u32,
        preview: &'static str,
    },
}

// The wait belongs to one native receipt, including its cancellation paths.
// A later error or unrelated notification must survive its cleanup.
#[cfg(target_os = "linux")]
pub(crate) struct PreviewWait {
    stream: Channel<Notice>,
    owner: crate::Attachment,
    id: u32,
}

#[cfg(target_os = "linux")]
impl PreviewWait {
    fn send(&self, preview: &'static str) {
        let _ = self.stream.send(Notice::PreviewWait {
            owner: self.owner.clone(),
            wait_id: self.id,
            preview,
        });
    }
}

#[cfg(target_os = "linux")]
impl Drop for PreviewWait {
    fn drop(&mut self) {
        self.send("");
    }
}

#[derive(Default)]
struct Notifications {
    wake: Option<WakeSink>,
    started: bool,
    #[cfg(target_os = "linux")]
    terminal: Option<TerminalHost>,
}

#[derive(Clone)]
pub(crate) struct TerminalHost {
    workbench: std::sync::Weak<Mutex<Workbench>>,
    stream: Channel<Notice>,
}

// Registering a WebView does not open a socket or modify the environment.
// Materialize the shared shim only when an eligible local shell opts in.
static NOTIFICATIONS: Mutex<Notifications> = Mutex::new(Notifications {
    wake: None,
    started: false,
    #[cfg(target_os = "linux")]
    terminal: None,
});

pub(crate) fn environment(
    program: &str,
    enabled: bool,
    terminal_only: bool,
) -> Vec<(String, String)> {
    if terminal_only {
        return terminal_environment();
    }
    let disabled = || unmanaged_environment(std::env::var_os("JTERM_VIM9_FRONTEND").is_some());
    if !enabled
        || jterm_core::host::is_flatpak()
        || !shell_argv_eligible(&[program.to_owned(), "-i".into()])
    {
        return disabled();
    }
    let Ok(mut listener) = NOTIFICATIONS.lock() else {
        return disabled();
    };
    let Some(wake) = listener.wake.clone() else {
        return disabled();
    };
    let prepared =
        std::env::current_exe().and_then(|binary| Vim9ShellIntegration::prepare(&binary));
    let Ok(integration) = prepared else {
        return disabled();
    };
    if !listener.started {
        if set_shell_vim_wake(wake).is_err() {
            return disabled();
        }
        listener.started = true;
    }
    integration.env()
}

// Do not inject a permanent opt-out into an ordinary terminal's descendants.
// Only suppress an actual shim inherited from another frontend.
fn unmanaged_environment(inherited: bool) -> Vec<(String, String)> {
    if inherited {
        terminal_environment()
    } else {
        Vec::new()
    }
}

fn terminal_environment() -> Vec<(String, String)> {
    vec![("JTERM_VIM9_AUTO_GUI".into(), "0".into())]
}

impl Workbench {
    fn ready_for_shell(&mut self) -> bool {
        if self.choosing {
            return false;
        }
        let Some(editor) = &self.editor else {
            return true;
        };
        // The native drain worker unblocks the parent shell independently of
        // WebKit. With "vim a && vim b" the next invocation can beat the next
        // WebView poll. Retire only a drained, shell-owned editor. Release
        // rechecks the ID and PTY state before it takes anything away.
        let entry_id = {
            let Ok(editor) = editor.lock() else {
                return false;
            };
            if editor.shell.is_none() {
                return false;
            }
            editor.vim.entry_id()
        };
        self.apply(Request::Release { entry_id }, None).is_ok()
    }
}

impl TerminalHost {
    pub(crate) fn start(&self, request: Vim9EntryRequest, source: Source) {
        let Some(workbench) = self.workbench.upgrade() else {
            return;
        };
        let Ok(mut host) = workbench.lock() else {
            return;
        };
        let session = source.session.clone();
        let error = if !host.ready_for_shell() {
            Some("Vim9 is busy. Finish the current editor first.")
        } else {
            host.start_with_source(request, None, Some(source))
                .err()
                .map(|_| "Could not start Vim9 for this local shell.")
        };
        drop(host);
        self.notify(session, error);
    }

    pub(crate) fn notify(&self, session: String, error: Option<&'static str>) {
        let _ = self.stream.send(Notice::Editor { session, error });
    }

    #[cfg(target_os = "linux")]
    // Only fixed feedback crosses the WebView boundary. Never send a path,
    // a snippet, or a platform clipboard error to the renderer.
    pub(crate) fn preview_notice(&self, session: String, preview: &'static str) {
        let _ = self.stream.send(Notice::Preview { session, preview });
    }

    #[cfg(target_os = "linux")]
    pub(crate) fn preview_wait(&self, owner: &crate::Attachment) -> PreviewWait {
        use std::sync::atomic::{AtomicU32, Ordering};
        static NEXT: AtomicU32 = AtomicU32::new(1);
        let wait = PreviewWait {
            stream: self.stream.clone(),
            owner: owner.clone(),
            id: NEXT.fetch_add(1, Ordering::Relaxed),
        };
        wait.send("Waiting for Codex to confirm the file path…");
        wait
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn terminal_host() -> Option<TerminalHost> {
    NOTIFICATIONS.lock().ok()?.terminal.clone()
}

#[tauri::command]
pub(crate) fn watch_vim9_shell<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    stream: Channel<Notice>,
    workbench: tauri::State<'_, Arc<Mutex<Workbench>>>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Ok(());
    }
    let sessions = Arc::downgrade(sessions.inner());
    let host = TerminalHost {
        workbench: Arc::downgrade(workbench.inner()),
        stream,
    };
    #[cfg(target_os = "linux")]
    let terminal = host.clone();
    let wake = WakeSink::new(move || {
        let (sessions, host) = (sessions.clone(), host.clone());
        tauri::async_runtime::spawn_blocking(move || {
            for invocation in take_shell_vim_requests() {
                let Some(session) = sessions
                    .upgrade()
                    .and_then(|sessions| sessions.lock().ok()?.vim_shell_source(&invocation))
                else {
                    continue;
                };
                host.start(
                    invocation.request,
                    Source {
                        session,
                        completion: Some(invocation.completion),
                        #[cfg(target_os = "linux")]
                        start: None,
                    },
                );
            }
        });
    });
    let mut listener = NOTIFICATIONS
        .lock()
        .map_err(|_| "Vim9 notifications unavailable.")?;
    if listener.started {
        set_shell_vim_wake(wake.clone()).map_err(|error| error.to_string())?;
    }
    listener.wake = Some(wake);
    #[cfg(target_os = "linux")]
    {
        listener.terminal = Some(terminal);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[cfg(target_os = "linux")]
    fn preview_notice_reports_only_the_owner_and_static_feedback() {
        let notice = Notice::Preview {
            session: "tab".into(),
            preview: "Code copied.",
        };
        assert_eq!(
            serde_json::to_value(notice).unwrap(),
            serde_json::json!({"session":"tab","preview":"Code copied."}),
        );
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn dropping_a_preview_wait_clears_only_that_receipt() {
        let (tx, rx) = std::sync::mpsc::channel();
        let host = TerminalHost {
            workbench: std::sync::Weak::new(),
            stream: Channel::new(move |body| {
                tx.send(body).unwrap();
                Ok(())
            }),
        };
        let owner = crate::Attachment {
            session: "tab".into(),
            epoch: 4,
            generation: 7,
        };
        let wait = host.preview_wait(&owner);
        let id = wait.id;
        drop(wait);
        for text in ["Waiting for Codex to confirm the file path…", ""] {
            let tauri::ipc::InvokeResponseBody::Json(body) = rx.try_recv().unwrap() else {
                panic!("expected JSON");
            };
            assert_eq!(
                serde_json::from_str::<serde_json::Value>(&body).unwrap(),
                serde_json::json!({"session":"tab","epoch":4,"generation":7,"wait_id":id,"preview":text}),
            );
        }
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn terminal_launch_overrides_saved_vim_integration_without_a_shim() {
        for enabled in [true, false] {
            assert_eq!(
                environment("/bin/bash", enabled, true),
                [("JTERM_VIM9_AUTO_GUI".into(), "0".into())]
            );
        }
    }

    #[test]
    fn an_unmanaged_shell_never_inherits_a_parent_workbench() {
        for (program, enabled) in [
            ("/bin/sh", false),
            ("jsh", false),
            ("/bin/echo", true),
            ("ssh", true),
        ] {
            assert_eq!(
                environment(program, enabled, false),
                unmanaged_environment(std::env::var_os("JTERM_VIM9_FRONTEND").is_some())
            );
        }
        assert!(unmanaged_environment(false).is_empty());
        assert_eq!(
            unmanaged_environment(true),
            [("JTERM_VIM9_AUTO_GUI".into(), "0".into())]
        );
    }
}
