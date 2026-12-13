//! Child-local, explicit Vim entry. Only the shared host receives expanded
//! argv. The WebView gets a notification, never an executable or a token.
use super::{Request, Workbench};
use crate::local_sessions::LocalSessions;
use jterm_core::{
    runtime_wake::WakeSink,
    vim9::{
        set_shell_vim_wake, shell_argv_eligible, take_shell_vim_requests, Vim9ShellCompletion,
        Vim9ShellIntegration,
    },
};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::{ipc::Channel, WebviewWindow};

pub(super) struct Source {
    pub session: String,
    pub completion: Option<Vim9ShellCompletion>,
}

#[derive(Clone, Serialize)]
pub(crate) struct Notice {
    session: String,
    error: Option<&'static str>,
}

#[derive(Default)]
struct Notifications {
    wake: Option<WakeSink>,
    started: bool,
}

// Registering a WebView does not open a socket or modify the environment.
// Materialize the shared shim only when an eligible local shell opts in.
static NOTIFICATIONS: Mutex<Notifications> = Mutex::new(Notifications {
    wake: None,
    started: false,
});

pub(crate) fn environment(program: &str, enabled: bool) -> Vec<(String, String)> {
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
        vec![("JTERM_VIM9_AUTO_GUI".into(), "0".into())]
    } else {
        Vec::new()
    }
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
    let workbench = Arc::downgrade(workbench.inner());
    let wake = WakeSink::new(move || {
        let (sessions, workbench, stream) = (sessions.clone(), workbench.clone(), stream.clone());
        tauri::async_runtime::spawn_blocking(move || {
            for invocation in take_shell_vim_requests() {
                let Some(session) = sessions
                    .upgrade()
                    .and_then(|sessions| sessions.lock().ok()?.vim_shell_source(&invocation))
                else {
                    continue;
                };
                let Some(workbench) = workbench.upgrade() else {
                    continue;
                };
                let Ok(mut host) = workbench.lock() else {
                    continue;
                };
                let error = if !host.ready_for_shell() {
                    Some("Vim9 is busy. Finish the current editor first.")
                } else {
                    let source = Source {
                        session: session.clone(),
                        completion: Some(invocation.completion),
                    };
                    host.start_with_source(invocation.request, None, Some(source))
                        .err()
                        .map(|_| "Could not start Vim9 for this local shell.")
                };
                drop(host);
                let _ = stream.send(Notice { session, error });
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
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn an_unmanaged_shell_never_inherits_a_parent_workbench() {
        for (program, enabled) in [
            ("/bin/sh", false),
            ("jsh", false),
            ("/bin/echo", true),
            ("ssh", true),
        ] {
            assert_eq!(
                environment(program, enabled),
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
