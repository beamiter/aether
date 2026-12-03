//! GTK clipboard effects for one exact managed SSH attachment.
use super::*;
use crate::ssh_terminal::{clipboard::Lease, SshTerminal};
use tauri_terminal_frame_bridge::{
    remote_files::encode_transfer,
    terminal_transport::clipboard::{self as wire, Command, ReadTicket, Reply},
};

pub(super) struct Context {
    view: String,
    owner: Attachment,
    scope: String,
    lease: Lease,
    fence: Arc<AtomicBool>,
    policy: Mutex<Option<String>>,
    read: bool,
    write: bool,
}
impl Context {
    fn allowed(&self, authorization: &Authorization) -> bool {
        authorization.current.load(Ordering::Acquire)
            && self.fence.load(Ordering::Acquire)
            && self.lease.allowed()
    }
    fn request(&self, command: Command) -> Result<Reply, String> {
        self.lease.call_guarded(&self.owner, command, &self.fence)
    }
    fn policy(&self) -> Option<String> {
        self.policy.lock().ok()?.clone()
    }
    fn retire(self: Arc<Self>) {
        self.fence.store(false, Ordering::Release);
        tauri::async_runtime::spawn_blocking(move || {
            if let Some(policy) = self.policy() {
                let _ = self.lease.call(
                    &self.owner,
                    Command::Retire {
                        scope: self.scope.clone(),
                        policy,
                    },
                );
            }
        });
    }
}
pub(super) fn revoke(authorization: &Authorization) {
    if let Ok(slot) = authorization.remote.lock() {
        if let Some(context) = slot.as_ref() {
            context.clone().retire();
        }
    }
}
pub(super) fn retire(authorization: &Authorization) {
    if let Ok(mut slot) = authorization.remote.lock() {
        if let Some(context) = slot.take() {
            context.retire();
        }
    }
}

// A tick may finish GTK preflight after a newer presentation was admitted.
// Only that tick's current sequence may retire the shared context slot.
pub(super) fn retire_current(authorization: &Authorization, sequence: u32) {
    if let Ok(mut slot) = authorization.remote.lock() {
        if current(authorization, sequence) {
            if let Some(context) = slot.take() {
                context.retire();
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn tick<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    terminal: Arc<Mutex<SshTerminal>>,
    authorization: Arc<Authorization>,
    scope: String,
    sequence: u32,
    view: String,
    owner: Option<Attachment>,
    write: bool,
    read: bool,
    refresh: bool,
) -> Result<bool, String> {
    if !tauri_terminal_frame_bridge::terminal_transport::valid_identity(&view) {
        retire_current(&authorization, sequence);
        return Err("Invalid SSH clipboard view.".into());
    }
    // Consent and presentation changes revoke immediately even if a caller
    // omitted its refresh hint. Do this before GTK dispatch or actor waiting.
    {
        let mut slot = authorization
            .remote
            .lock()
            .map_err(|_| "SSH clipboard unavailable.")?;
        if !current(&authorization, sequence) {
            return Ok(false);
        }
        let changed = slot.as_ref().is_some_and(|context| {
            refresh
                || context.view != view
                || Some(&context.owner) != owner.as_ref()
                || context.read != read
                || context.write != write
                || (!read && !write)
        });
        if changed {
            if let Some(context) = slot.take() {
                context.retire();
            }
        }
    }
    let Some(owner) = owner else {
        retire_current(&authorization, sequence);
        return Ok(false);
    };
    let target = window.clone();
    let auth = authorization.clone();
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let focused = target.gtk_window().is_ok_and(|native| {
                install_focus_watch(&native);
                native.is_active() && native.is_visible()
            });
            let _ = sender.try_send(focused && current(&auth, sequence));
        })
        .map_err(|error| error.to_string())?;
    if !receiver.recv().await.unwrap_or(false) || (!read && !write) {
        retire_current(&authorization, sequence);
        return Ok(false);
    }
    let context = {
        let mut slot = authorization
            .remote
            .lock()
            .map_err(|_| "SSH clipboard unavailable.")?;
        if !current(&authorization, sequence) {
            return Ok(false);
        }
        let same = slot.as_ref().is_some_and(|context| {
            context.view == view && context.owner == owner && context.fence.load(Ordering::Acquire)
        });
        if !same {
            if let Some(old) = slot.take() {
                old.retire();
            }
            let lease = terminal
                .lock()
                .map_err(|_| "SSH views unavailable.")?
                .clipboard_lease(&view)?;
            *slot = Some(Arc::new(Context {
                view,
                owner,
                scope,
                lease,
                fence: Arc::new(AtomicBool::new(true)),
                policy: Mutex::new(None),
                read,
                write,
            }));
        }
        slot.as_ref().unwrap().clone()
    };
    let remote = context.clone();
    let auth = authorization.clone();
    let effects = tauri::async_runtime::spawn_blocking(move || {
        if !remote.allowed(&auth) || !current(&auth, sequence) {
            return Ok(None);
        }
        let configure = |expected| Command::Configure {
            scope: remote.scope.clone(),
            sequence,
            expected,
            read,
            write,
            refresh,
        };
        let reply = remote.request(configure(remote.policy()))?;
        let Reply::Policy { policy, applied } = reply else {
            return Err("Invalid SSH clipboard policy reply.".into());
        };
        *remote
            .policy
            .lock()
            .map_err(|_| "SSH clipboard unavailable.")? = Some(policy.clone());
        if !applied {
            if !remote.allowed(&auth) || !current(&auth, sequence) {
                return Ok(None);
            }
            let reply = remote.request(configure(Some(policy.clone())))?;
            let Reply::Policy {
                policy: granted,
                applied: true,
            } = reply
            else {
                return Ok(None);
            };
            *remote
                .policy
                .lock()
                .map_err(|_| "SSH clipboard unavailable.")? = Some(granted);
        }
        if !remote.allowed(&auth) || !current(&auth, sequence) {
            remote.clone().retire();
            return Ok(None);
        }
        remote
            .request(Command::Poll {
                scope: remote.scope.clone(),
                policy: remote.policy().ok_or("SSH clipboard policy unavailable.")?,
            })
            .map(Some)
    })
    .await
    .map_err(|_| "SSH clipboard worker ended.")??;
    let Some(Reply::Effects {
        policy,
        write: text,
        read: ticket,
    }) = effects
    else {
        return Ok(false);
    };
    if !tauri_terminal_frame_bridge::terminal_transport::valid_identity(&policy) {
        return Err("Invalid SSH clipboard policy.".into());
    }
    if ticket.as_ref().is_some_and(|ticket| !valid_ticket(ticket)) {
        context.clone().retire();
        return Err("Invalid SSH clipboard read limit.".into());
    }
    if context.policy().as_ref() != Some(&policy) {
        return Ok(false);
    }
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let target = window.clone();
    window
        .run_on_main_thread(move || {
            let result = (|| {
                let native = target.gtk_window().map_err(|error| error.to_string())?;
                if !context.allowed(&authorization)
                    || !current(&authorization, sequence)
                    || !native.is_active()
                    || !native.is_visible()
                {
                    if let Some(ticket) = ticket {
                        respond(context, authorization, policy, ticket, None);
                    }
                    return Ok(false);
                }
                let mut applied = false;
                if let Some(text) = text.filter(|text| write && valid_write(text)) {
                    set_display_clipboard(&native.display(), text)?;
                    applied = true;
                }
                if read {
                    if let Some(ticket) = ticket {
                        begin_read(&native, context, authorization, policy, ticket);
                    }
                }
                Ok(applied)
            })();
            let _ = sender.try_send(result);
        })
        .map_err(|error| error.to_string())?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "SSH clipboard callback cancelled.".to_owned())?
}

fn valid_ticket(ticket: &ReadTicket) -> bool {
    tauri_terminal_frame_bridge::terminal_transport::valid_identity(&ticket.id)
        && ticket.max_bytes > 0
        && ticket.max_bytes as usize <= jterm_engine::clipboard::MAX_CLIPBOARD_READ_BYTES
}
fn valid_write(text: &str) -> bool {
    text.len() <= jterm_engine::clipboard::MAX_CLIPBOARD_BYTES
        && !text.chars().any(|ch| {
            !matches!(ch, '\r' | '\n' | '\t')
                && (ch.is_control()
                    || ch == '\u{fffd}'
                    || jterm_core::review_input::is_terminal_visual_spoofing_character(ch))
        })
}

fn respond(
    context: Arc<Context>,
    authorization: Arc<Authorization>,
    policy: String,
    ticket: ReadTicket,
    text: Option<String>,
) {
    tauri::async_runtime::spawn_blocking(move || {
        let command = |data, offset| Command::ReadChunk {
            scope: context.scope.clone(),
            policy: policy.clone(),
            ticket: ticket.id.clone(),
            offset,
            base64: encode_transfer(data),
        };
        let result = (|| -> Result<(), String> {
            if !context.allowed(&authorization) {
                return Err("SSH clipboard permission expired.".into());
            }
            let text = text.as_ref().ok_or("Native clipboard text unavailable.")?;
            if text.len() > ticket.max_bytes as usize {
                return Err("Native clipboard text too large.".into());
            }
            // Check the original opaque query before revealing any selection bytes.
            let reply = context.request(command(&[], 0))?;
            match reply {
                Reply::Progress {
                    ticket: id,
                    next_offset: 0,
                } if id == ticket.id => {}
                _ => return Err("SSH clipboard query changed.".into()),
            }
            let mut offset = 0u32;
            for chunk in text.as_bytes().chunks(wire::CHUNK_BYTES) {
                if !context.allowed(&authorization) {
                    return Err("SSH clipboard permission expired.".into());
                }
                let reply = context.request(command(chunk, offset))?;
                offset += chunk.len() as u32;
                if !matches!(reply, Reply::Progress {ticket: id, next_offset} if id == ticket.id && next_offset == offset)
                {
                    return Err("Invalid SSH clipboard offset.".into());
                }
            }
            if !context.allowed(&authorization) {
                return Err("SSH clipboard permission expired.".into());
            }
            match context.request(Command::FinishRead {
                scope: context.scope.clone(),
                policy: policy.clone(),
                ticket: ticket.id.clone(),
            })? {
                Reply::Completed {
                    ticket: id,
                    accepted: true,
                } if id == ticket.id => Ok(()),
                _ => Err("SSH clipboard query expired.".into()),
            }
        })();
        if result.is_err() {
            let _ = context.request(Command::DenyRead {
                scope: context.scope.clone(),
                policy,
                ticket: ticket.id,
            });
        }
    });
}

fn begin_read(
    native: &gtk::ApplicationWindow,
    context: Arc<Context>,
    authorization: Arc<Authorization>,
    policy: String,
    ticket: ReadTicket,
) {
    if !context.allowed(&authorization)
        || !native.is_active()
        || !native.is_visible()
        || READ_IN_FLIGHT
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
    {
        respond(context, authorization, policy, ticket, None);
        return;
    }
    if !rate_allows_read() {
        READ_IN_FLIGHT.store(false, Ordering::Release);
        respond(context, authorization, policy, ticket, None);
        return;
    }
    let Some(clipboard) = gtk::Clipboard::default(&native.display()) else {
        READ_IN_FLIGHT.store(false, Ordering::Release);
        respond(context, authorization, policy, ticket, None);
        return;
    };
    let finished = std::rc::Rc::new(std::cell::Cell::new(false));
    let timeout_finished = finished.clone();
    let timeout_context = context.clone();
    let timeout_auth = authorization.clone();
    let timeout_policy = policy.clone();
    let timeout_ticket = ticket.clone();
    gtk::glib::timeout_add_local_once(std::time::Duration::from_secs(2), move || {
        if !timeout_finished.replace(true) {
            respond(
                timeout_context,
                timeout_auth,
                timeout_policy,
                timeout_ticket,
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
            let text = if context.allowed(&authorization)
                && native
                    .upgrade()
                    .is_some_and(|window| window.is_active() && window.is_visible())
                && selection.format() == 8
                && (0..=ticket.max_bytes as i32).contains(&selection.length())
            {
                String::from_utf8(selection.data()).ok()
            } else {
                None
            };
            respond(context, authorization, policy, ticket, text);
        },
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stale_gtk_preflight_cannot_retire_a_successor_approval() {
        let (lease, owner) = Lease::test_lease();
        let context = Arc::new(Context {
            view: "a".repeat(32),
            owner,
            scope: "b".repeat(32),
            lease,
            fence: Arc::new(AtomicBool::new(true)),
            policy: Mutex::new(None),
            read: false,
            write: true,
        });
        let authorization = Authorization {
            scope: "b".repeat(32),
            sequence: AtomicU32::new(2),
            current: AtomicBool::new(true),
            read: Mutex::new(None),
            remote: Mutex::new(Some(context.clone())),
        };
        // Sequence 1 was suspended in GTK before sequence 2 installed its
        // approved context. Its late refusal must leave the successor intact.
        retire_current(&authorization, 1);
        assert!(Arc::ptr_eq(
            authorization.remote.lock().unwrap().as_ref().unwrap(),
            &context
        ));
        assert!(context.fence.load(Ordering::Acquire));
        assert!(context.allowed(&authorization));
        // The current presentation still revokes immediately, including its
        // native effect fence. No transport is issued by this fixture.
        retire_current(&authorization, 2);
        assert!(authorization.remote.lock().unwrap().is_none());
        assert!(!context.fence.load(Ordering::Acquire));
        assert!(!context.allowed(&authorization));
    }
    #[test]
    fn remote_limits_cannot_expand_native_selection_copy() {
        let maximum = jterm_engine::clipboard::MAX_CLIPBOARD_READ_BYTES as u32;
        let mut ticket = ReadTicket {
            id: "a".repeat(32),
            max_bytes: maximum,
        };
        assert!(valid_ticket(&ticket));
        ticket.max_bytes = maximum + 1;
        assert!(!valid_ticket(&ticket));
        ticket.max_bytes = u32::MAX;
        assert!(!valid_ticket(&ticket));
        ticket.max_bytes = 0;
        assert!(!valid_ticket(&ticket));
        ticket.max_bytes = 1;
        ticket.id = "not-an-identity".into();
        assert!(!valid_ticket(&ticket));
    }
    #[test]
    fn native_validates_remote_writes_using_current_core_policy() {
        assert!(valid_write("Unicode 雪\r\n\tplain"));
        for text in [
            "\u{202e}override",
            "\u{1b}control",
            "\u{fffd}",
            "\u{fff9}annotation",
        ] {
            assert!(!valid_write(text));
        }
        assert!(valid_write(
            &"x".repeat(jterm_engine::clipboard::MAX_CLIPBOARD_BYTES)
        ));
        assert!(!valid_write(
            &"x".repeat(jterm_engine::clipboard::MAX_CLIPBOARD_BYTES + 1)
        ));
    }
}
