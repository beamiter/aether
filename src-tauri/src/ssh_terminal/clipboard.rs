//! Native-only clipboard access. Browser request commands cannot reach this API.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri_terminal_frame_bridge::terminal_transport::clipboard::{Command, Reply};

#[derive(PartialEq, Eq)]
pub(crate) struct ImageTarget {
    pub(crate) host: String,
    pub(crate) port: Option<u16>,
    pub(crate) generation: Counter,
    instance: String,
}

fn guarded_generation(status: &Value) -> Result<Option<Counter>, String> {
    let Some(value) = status.get("codex_image_generation") else {
        return Ok(None);
    };
    if status["codex_image_receipt"] != true || status["codex_image_guard_relay"] != true {
        return Err("Update the remote terminal host for guarded image paste".into());
    }
    serde_json::from_value(value.clone())
        .map(Some)
        .map_err(|_| "Invalid Codex image generation".into())
}

#[derive(Clone)]
pub(crate) struct Lease {
    pub(super) actor: Arc<Mutex<SessionActor>>,
    pub(super) input: Arc<AtomicBool>,
    pub(super) forgotten: Arc<AtomicBool>,
}
impl Lease {
    pub(crate) fn image_target(&self, owner: &Attachment) -> Result<Option<ImageTarget>, String> {
        let mut actor = self.actor.lock().map_err(|_| "SSH clipboard unavailable")?;
        if !self.allowed() || actor.pending_reload.is_some() {
            return Err("SSH view is no longer active".into());
        }
        let session = actor
            .session
            .as_mut()
            .filter(|s| &s.owner == owner && !s.detached && s.input_allowed() && s.relay.is_some())
            .ok_or("SSH image paste target changed")?;
        let status = session.exchange(
            super::Command::Status {
                owner: owner.clone(),
            },
            false,
        )?;
        let Some(generation) = guarded_generation(&status)? else {
            return Ok(None);
        };
        let (host, port) = session.endpoint.ssh_address()?;
        let instance = session
            .instance
            .as_deref()
            .filter(|id| valid_identity(id))
            .ok_or("Missing SSH terminal host identity")?;
        Ok(Some(ImageTarget {
            host,
            port,
            generation,
            instance: instance.to_owned(),
        }))
    }

    pub(crate) fn allowed(&self) -> bool {
        self.input.load(Ordering::Acquire) && !self.forgotten.load(Ordering::Acquire)
    }
    pub(crate) fn call(&self, owner: &Attachment, command: Command) -> Result<Reply, String> {
        self.call_guarded(owner, command, &AtomicBool::new(true))
    }
    pub(crate) fn call_guarded(
        &self,
        owner: &Attachment,
        command: Command,
        fence: &AtomicBool,
    ) -> Result<Reply, String> {
        let retiring = matches!(
            command,
            Command::Retire { .. }
                | Command::DenyRead { .. }
                | Command::Configure {
                    read: false,
                    write: false,
                    ..
                }
        );
        let mut actor = self
            .actor
            .lock()
            .map_err(|_| "SSH clipboard owner unavailable.")?;
        if !retiring
            && (!fence.load(Ordering::Acquire) || !self.allowed() || actor.pending_reload.is_some())
        {
            return Err("SSH clipboard view is no longer active.".into());
        }
        let session = actor
            .session
            .as_mut()
            .ok_or("SSH clipboard session ended.")?;
        if &session.owner != owner || session.detached || (!retiring && !session.input_allowed()) {
            return Err("SSH clipboard attachment changed.".into());
        }
        // Never reconnect or replay clipboard requests on a replacement relay.
        let relay = session
            .relay
            .as_mut()
            .ok_or("SSH clipboard connection ended.")?;
        match relay.call_clipboard(owner.clone(), command) {
            Ok(result) => result,
            Err(_) => {
                session.relay = None;
                session.clear_capabilities();
                Err("SSH clipboard connection ended. Reconnect explicitly.".into())
            }
        }
    }
}

#[cfg(test)]
impl Lease {
    pub(crate) fn test_lease() -> (Lease, Attachment) {
        let mut actor = super::reload_tests::terminal(std::time::Duration::ZERO);
        actor.pending_reload = None;
        let owner = actor.session.as_ref().unwrap().owner.clone();
        (
            Lease {
                actor: Arc::new(Mutex::new(actor)),
                input: Arc::new(AtomicBool::new(true)),
                forgotten: Arc::new(AtomicBool::new(false)),
            },
            owner,
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn image_upload_requires_both_ends_to_support_guarded_paste() {
        let mut status = json!({});
        assert_eq!(guarded_generation(&status).unwrap(), None);
        status["codex_image_generation"] = "1".into();
        assert!(guarded_generation(&status).is_err());
        // An older guard can reject the operation but returns no receipt.
        status["codex_image_guard"] = true.into();
        status["codex_image_guard_relay"] = true.into();
        assert!(guarded_generation(&status).is_err());
        status["codex_image_receipt"] = true.into();
        status["codex_image_guard_relay"] = false.into();
        assert!(guarded_generation(&status).is_err());
        status["codex_image_guard_relay"] = true.into();
        assert_eq!(guarded_generation(&status).unwrap(), Counter::new(1));
        status["codex_image_generation"] = "0".into();
        assert!(guarded_generation(&status).is_err());
    }

    fn lease() -> (Lease, Attachment) {
        Lease::test_lease()
    }
    fn poll() -> Command {
        Command::Poll {
            scope: "b".repeat(32),
            policy: "c".repeat(32),
        }
    }
    #[test]
    fn parked_forgotten_and_reloaded_views_cannot_request_effects() {
        let (lease, owner) = lease();
        lease.input.store(false, Ordering::Release);
        assert_eq!(
            lease.call(&owner, poll()).unwrap_err(),
            "SSH clipboard view is no longer active."
        );
        lease.input.store(true, Ordering::Release);
        lease.forgotten.store(true, Ordering::Release);
        assert_eq!(
            lease.call(&owner, poll()).unwrap_err(),
            "SSH clipboard view is no longer active."
        );
        lease.forgotten.store(false, Ordering::Release);
        *lease.actor.lock().unwrap() =
            super::super::reload_tests::terminal(std::time::Duration::ZERO);
        assert_eq!(
            lease.call(&owner, poll()).unwrap_err(),
            "SSH clipboard view is no longer active."
        );
    }
    #[test]
    fn delayed_actor_lock_rechecks_native_focus_fence() {
        let (lease, owner) = lease();
        let fence = Arc::new(AtomicBool::new(true));
        let actor_handle = lease.actor.clone();
        let actor = actor_handle.lock().unwrap();
        let worker_fence = fence.clone();
        let worker = std::thread::spawn(move || lease.call_guarded(&owner, poll(), &worker_fence));
        fence.store(false, Ordering::Release);
        drop(actor);
        assert_eq!(
            worker.join().unwrap().unwrap_err(),
            "SSH clipboard view is no longer active."
        );
    }
    #[test]
    fn exact_generation_and_writable_owner_required_without_reconnection() {
        let (lease, owner) = lease();
        let stale = Attachment {
            generation: owner.generation - 1,
            ..owner.clone()
        };
        assert_eq!(
            lease.call(&stale, poll()).unwrap_err(),
            "SSH clipboard attachment changed."
        );
        for field in 0..3 {
            let mut actor = lease.actor.lock().unwrap();
            let session = actor.session.as_mut().unwrap();
            session.read_only = field == 0;
            session.input_uncertain = field == 1;
            session.detached = field == 2;
            drop(actor);
            assert_eq!(
                lease.call(&owner, poll()).unwrap_err(),
                "SSH clipboard attachment changed."
            );
        }
        lease
            .actor
            .lock()
            .unwrap()
            .session
            .as_mut()
            .unwrap()
            .detached = false;
        assert_eq!(
            lease.call(&owner, poll()).unwrap_err(),
            "SSH clipboard connection ended."
        );
        assert!(lease
            .actor
            .lock()
            .unwrap()
            .session
            .as_ref()
            .unwrap()
            .relay
            .is_none());
    }
}
