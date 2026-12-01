//! Native confirmation for ending retained local PTYs when the window closes.
use crate::local_sessions::LocalSessions;
use gtk::prelude::*;
use std::sync::{Arc, Mutex, TryLockError};
use tauri::{Manager, Runtime, Window, WindowEvent};

// Session IDs and epochs identify the PTYs. A view generation can rotate while
// the same PTY is retained. None represents an unavailable native inspection.
type Scope = Option<Vec<(String, u32)>>;

#[derive(Default)]
enum Phase {
    #[default]
    Idle,
    Checking(u64),
    Confirming(u64),
    Approved(Scope),
}

#[derive(Default)]
struct State {
    sequence: u64,
    phase: Phase,
}

impl State {
    fn permits(&self, scope: &Scope) -> bool {
        scope.as_ref().is_some_and(Vec::is_empty)
            || matches!(&self.phase, Phase::Approved(approved) if scope == approved)
    }

    fn begin(&mut self) -> Option<(u64, Option<Scope>)> {
        if matches!(self.phase, Phase::Checking(_) | Phase::Confirming(_)) {
            return None;
        }
        self.sequence = self.sequence.checked_add(1)?;
        let previous = match std::mem::replace(&mut self.phase, Phase::Checking(self.sequence)) {
            Phase::Approved(scope) => Some(scope),
            _ => None,
        };
        Some((self.sequence, previous))
    }
}

#[derive(Clone, Default)]
pub(crate) struct Guard(Arc<Mutex<State>>);

impl Guard {
    pub(crate) fn reset(&self) {
        if let Ok(mut state) = self.0.lock() {
            state.phase = Phase::Idle;
        }
    }
}

pub(crate) fn window_event<R: Runtime>(window: &Window<R>, event: &WindowEvent) -> bool {
    if window.label() != "main" {
        return false;
    }
    let Some(state) = window.try_state::<Guard>() else {
        return false;
    };
    let WindowEvent::CloseRequested { api, .. } = event else {
        if matches!(event, WindowEvent::Destroyed) {
            state.reset();
        }
        return false;
    };
    let Some(sessions) = window.try_state::<Arc<Mutex<LocalSessions>>>() else {
        return false;
    };
    let guard = state.inner().clone();
    let sessions = sessions.inner().clone();
    let Ok(mut phase) = guard.0.lock() else {
        api.prevent_close();
        return true;
    };
    let scope = match sessions.try_lock() {
        Ok(sessions) => Some(Some(sessions.window_close_roster())),
        Err(TryLockError::Poisoned(_)) => Some(None),
        Err(TryLockError::WouldBlock) => None,
    };
    if scope.as_ref().is_some_and(|scope| phase.permits(scope)) {
        return false;
    }
    api.prevent_close();
    let Some((request, previous)) = phase.begin() else {
        return true;
    };
    drop(phase);
    let window = window.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let (scope, blocked) = match sessions.lock() {
            Ok(sessions) => (
                Some(sessions.window_close_roster()),
                sessions
                    .window_close_work()
                    .iter()
                    .filter(|work| work.requires_confirmation)
                    .count(),
            ),
            Err(_) => (None, 1),
        };
        let target = window.clone();
        let approval = previous.as_ref() == Some(&scope) || blocked == 0;
        let reset_guard = guard.clone();
        if window
            .run_on_main_thread(move || {
                finish_check(target, guard, request, scope, blocked, approval)
            })
            .is_err()
        {
            reset_guard.reset();
        }
    });
    true
}

fn finish_check<R: Runtime>(
    window: Window<R>,
    guard: Guard,
    request: u64,
    scope: Scope,
    blocked: usize,
    approved: bool,
) {
    {
        let Ok(mut state) = guard.0.lock() else {
            return;
        };
        if !matches!(state.phase, Phase::Checking(current) if current == request) {
            return;
        }
        state.phase = if approved {
            Phase::Approved(scope.clone())
        } else {
            Phase::Confirming(request)
        };
    }
    if approved {
        close_approved(&window, &guard);
        return;
    }
    let Ok(parent) = window.gtk_window() else {
        guard.reset();
        return;
    };
    let dialog = gtk::MessageDialog::new(
        Some(&parent),
        gtk::DialogFlags::MODAL | gtk::DialogFlags::DESTROY_WITH_PARENT,
        gtk::MessageType::Warning,
        gtk::ButtonsType::None,
        "Close Aether with terminal work pending?",
    );
    dialog.set_title("Close Aether");
    let description = match (&scope, blocked) {
        (None, _) => "Aether could not verify the local terminals. Closing the window ends its local shells.".into(),
        (_, 1) => "A local terminal has running work or could not be verified as idle. Closing the window ends its local shells.".into(),
        _ => format!("{blocked} local terminals have running work or could not be verified as idle. Closing the window ends its local shells."),
    };
    dialog.set_secondary_text(Some(&description));
    let cancel = dialog.add_button("Cancel", gtk::ResponseType::Cancel);
    let close = dialog.add_button("_Close window", gtk::ResponseType::Accept);
    close.style_context().add_class("destructive-action");
    dialog.set_default_response(gtk::ResponseType::Cancel);
    dialog.connect_response(move |dialog, response| {
        let accepted = response == gtk::ResponseType::Accept;
        {
            let Ok(mut state) = guard.0.lock() else {
                return;
            };
            if !matches!(state.phase, Phase::Confirming(current) if current == request) {
                return;
            }
            state.phase = if accepted {
                Phase::Approved(scope.clone())
            } else {
                Phase::Idle
            };
        }
        dialog.close();
        if accepted {
            close_approved(&window, &guard);
        } else {
            crate::remote_desktop::cancel_window_close(&window);
        }
    });
    dialog.show_all();
    cancel.grab_focus();
    dialog.present();
}

fn close_approved<R: Runtime>(window: &Window<R>, guard: &Guard) {
    // Companion withdrawal may request another close on the same window.
    // Its attempt can reuse this approval only for the same retained PTYs.
    if let Err(error) = window.close() {
        guard.reset();
        eprintln!("Cannot finish closing the terminal window: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn approval_is_bound_to_exact_retained_pty_roster() {
        let granted = Some(vec![("a".repeat(32), 1)]);
        let replaced = Some(vec![("b".repeat(32), 1)]);
        let state = State {
            phase: Phase::Approved(granted.clone()),
            ..State::default()
        };
        assert!(state.permits(&granted));
        assert!(!state.permits(&replaced));
        assert!(!state.permits(&None));
        assert!(state.permits(&Some(vec![])));
    }

    #[test]
    fn repeated_close_during_inspection_or_prompt_starts_no_new_request() {
        let mut state = State::default();
        let (first, previous) = state.begin().unwrap();
        assert!(previous.is_none());
        assert!(state.begin().is_none());
        state.phase = Phase::Confirming(first);
        assert!(state.begin().is_none());
        state.phase = Phase::Idle;
        assert!(state.begin().unwrap().0 > first);
    }
}
