//! Read-only managed terminal directory authority, retained entirely natively.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri_terminal_frame_bridge::terminal_transport::directory::Observation;

#[derive(Clone)]
pub(crate) struct Lease {
    pub(super) actor: Arc<Mutex<SessionActor>>,
    pub(super) forgotten: Arc<AtomicBool>,
    pub(super) view: String,
    pub(super) activation: u64,
    pub(super) owner: Attachment,
}
pub(crate) struct ObservedDirectory {
    pub lease: Lease,
    pub directory: Observation,
    pub endpoint: Endpoint,
    pub instance: String,
}
impl Lease {
    fn observe(&self) -> Result<(Observation, Endpoint, String), String> {
        if self.forgotten.load(Ordering::Acquire) {
            return Err("The SSH directory view closed.".into());
        }
        let mut actor = self
            .actor
            .lock()
            .map_err(|_| "The SSH directory actor is unavailable.")?;
        if actor.pending_reload.is_some() {
            return Err("The SSH document is being replaced.".into());
        }
        let session = actor
            .session
            .as_mut()
            .ok_or("The SSH directory session ended.")?;
        if session.owner != self.owner || session.detached {
            return Err("The SSH directory attachment changed.".into());
        }
        let instance = session
            .instance
            .clone()
            .filter(|value| valid_identity(value))
            .ok_or("The SSH daemon identity is unavailable.")?;
        let endpoint = session.endpoint.clone();
        let relay = session
            .relay
            .as_mut()
            .ok_or("Reconnect the SSH terminal before following its directory.")?;
        let result = match relay.call_directory(self.owner.clone()) {
            Ok(result) => result,
            Err(_) => {
                session.relay = None;
                session.clear_capabilities();
                return Err("The SSH directory connection ended. Reconnect explicitly.".into());
            }
        }?;
        if self.forgotten.load(Ordering::Acquire) {
            return Err("The SSH directory view closed during observation.".into());
        }
        Ok((result, endpoint, instance))
    }
}
pub(crate) fn observe(
    registry: &Arc<Mutex<SshTerminal>>,
    owner: &Attachment,
) -> Result<ObservedDirectory, String> {
    let lease = registry
        .lock()
        .map_err(|_| "SSH terminal registry unavailable.")?
        .directory_lease(owner)?;
    let (directory, endpoint, instance) = lease.observe()?;
    registry
        .lock()
        .map_err(|_| "SSH terminal registry unavailable.")?
        .validate_directory_lease(&lease)?;
    Ok(ObservedDirectory {
        lease,
        directory,
        endpoint,
        instance,
    })
}
impl ObservedDirectory {
    pub(crate) fn revalidate(&self, registry: &Arc<Mutex<SshTerminal>>) -> Result<(), String> {
        registry
            .lock()
            .map_err(|_| "SSH terminal registry unavailable.")?
            .validate_directory_lease(&self.lease)?;
        let (directory, _, instance) = self.lease.observe()?;
        if instance != self.instance || directory != self.directory {
            return Err("The SSH terminal directory changed while Files was loading.".into());
        }
        registry
            .lock()
            .map_err(|_| "SSH terminal registry unavailable.")?
            .validate_directory_lease(&self.lease)
    }
}

/// A native-only route. Re-resolution of the SSH alias cannot replace its
/// authenticated owner: the expected daemon nonce is checked before the scope
/// token is sent. The owner keeps the root descriptor while any worker lives.
#[derive(Clone)]
pub(crate) struct FilesRoute {
    endpoint: Endpoint,
    pub(crate) instance: String,
    pub(crate) destination: String,
    token: String,
    pub(crate) root: String,
    pub(crate) stamp: String,
}
impl FilesRoute {
    pub(crate) fn connect(
        &self,
    ) -> Result<tauri_terminal_frame_bridge::terminal_transport::ssh::Relay, String> {
        let mut relay = self
            .endpoint
            .connect()
            .map_err(|_| "Could not reach the terminal Files owner.")?;
        relay.bind_host(Some(&self.instance))?;
        let claim = relay
            .claim_files_grant(&self.token)
            .map_err(|_| "The terminal Files owner disconnected.")??;
        if claim.instance != self.instance || claim.root != self.root || claim.stamp != self.stamp {
            return Err("The terminal Files scope changed.".into());
        }
        Ok(relay)
    }
}
impl ObservedDirectory {
    pub(crate) fn files_route(
        &self,
        registry: &Arc<Mutex<SshTerminal>>,
    ) -> Result<FilesRoute, String> {
        self.revalidate(registry)?;
        let mut actor = self
            .lease
            .actor
            .lock()
            .map_err(|_| "SSH terminal actor unavailable.")?;
        let session = actor
            .session
            .as_mut()
            .ok_or("The SSH directory session ended.")?;
        if session.owner != self.lease.owner
            || session.detached
            || session.instance.as_deref() != Some(&self.instance)
        {
            return Err("The SSH directory owner changed.".into());
        }
        let relay = session
            .relay
            .as_mut()
            .ok_or("Reconnect the SSH terminal before following its directory.")?;
        let grant = match relay.prepare_files_grant(self.lease.owner.clone(), None) {
            Ok(result) => result?,
            Err(_) => {
                session.relay = None;
                session.clear_capabilities();
                return Err("The SSH directory connection ended. Reconnect explicitly.".into());
            }
        };
        if grant.directory != self.directory
            || grant.instance != self.instance
            || grant.root != self.directory.path
            || grant.stamp != self.directory.stamp
        {
            return Err("The SSH directory changed while preparing Files.".into());
        }
        drop(actor);
        registry
            .lock()
            .map_err(|_| "SSH terminal registry unavailable.")?
            .validate_directory_lease(&self.lease)?;
        Ok(FilesRoute {
            endpoint: self.endpoint.clone(),
            destination: self.endpoint.destination().to_string(),
            instance: grant.instance,
            token: grant.token,
            root: grant.root,
            stamp: grant.stamp,
        })
    }
}
