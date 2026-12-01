//! Exact, passive snapshots for mixed split panes. This never grants a writer.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri_terminal_frame_bridge::WireFrame;

#[derive(Clone)]
pub(super) struct Lease {
    pub(super) actor: Arc<Mutex<SessionActor>>,
    pub(super) forgotten: Arc<AtomicBool>,
}
#[derive(Debug, Serialize)]
pub(crate) struct Receipt {
    view_id: String,
    owner: Attachment,
    layout: u32,
    frame: Option<WireFrame>,
    read_only: bool,
}
fn exact(actor: &SessionActor, owner: &Attachment) -> Result<(), String> {
    let session = actor
        .session
        .as_ref()
        .ok_or("SSH pane is no longer connected.")?;
    if session.owner != *owner || session.detached || actor.pending_reload.is_some() {
        return Err("SSH pane attachment changed before observation.".into());
    }
    Ok(())
}
fn validate_frame(frame: &WireFrame, owner: &Attachment) -> Result<(), String> {
    if frame.session != owner.session
        || frame.epoch != owner.epoch
        || frame.version != 3
        || frame.cols == 0
        || frame.cols > 256
        || frame.rows.is_empty()
        || frame.rows.len() > 128
        || frame.rows.iter().any(|row| row.len() != frame.cols)
        || frame.cursor_row >= frame.rows.len()
        || frame.cursor_col >= frame.cols
    {
        return Err("Invalid passive SSH pane snapshot.".into());
    }
    Ok(())
}
pub(super) async fn dispatch(
    registry: Arc<Mutex<SshTerminal>>,
    view: String,
    owner: Attachment,
    layout: u32,
    revision: Option<u32>,
) -> Result<Response, String> {
    if !valid_identity(&view)
        || !valid_identity(&owner.session)
        || owner.epoch == 0
        || owner.generation == 0
        || layout == 0
    {
        return Err("Invalid passive SSH pane binding.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let lease = registry
            .lock()
            .map_err(|_| "SSH views unavailable.")?
            .observation_lease(&view, &owner)?;
        let observed = {
            let mut actor = lease.actor.lock().map_err(|_| "SSH pane unavailable.")?;
            if lease.forgotten.load(Ordering::Acquire) {
                return Err("SSH pane was retired.".into());
            }
            exact(&actor, &owner)?;
            let session = actor.session.as_mut().unwrap();
            let relay = session
                .relay
                .as_mut()
                .ok_or("SSH pane connection ended. Reconnect explicitly.")?;
            let reply = relay.call_observation(owner.clone(), revision);
            let observed = match reply {
                Ok(result) => result?,
                Err(_) => {
                    session.relay = None;
                    session.clear_capabilities();
                    return Err(
                        "SSH pane observation connection ended. Reconnect explicitly.".into(),
                    );
                }
            };
            if observed.owner != owner {
                return Err("SSH pane observation owner changed.".into());
            }
            if let Some(frame) = &observed.frame {
                validate_frame(frame, &owner)?;
            }
            exact(&actor, &owner)?;
            observed
        };
        // A close, reload or writer replacement admitted while the RPC was
        // outstanding cannot publish this old frame into a new pane binding.
        registry
            .lock()
            .map_err(|_| "SSH views unavailable.")?
            .validate_observation_lease(&view, &owner, &lease)?;
        let actor = lease.actor.lock().map_err(|_| "SSH pane unavailable.")?;
        exact(&actor, &owner)?;
        if lease.forgotten.load(Ordering::Acquire) {
            return Err("SSH pane was retired.".into());
        }
        Ok(Response::Observed(Receipt {
            view_id: view,
            owner,
            layout,
            frame: observed.frame,
            read_only: true,
        }))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn passive_resize_cannot_promote_readonly_or_uncertain_recovery_owner() {
        let mut actor = super::super::reload_tests::terminal(std::time::Duration::ZERO);
        let owner = actor.session.as_ref().unwrap().owner.clone();
        assert!(resize_allowed(&actor, &owner).is_err());
        actor.pending_reload = None;
        resize_allowed(&actor, &owner).unwrap();
        actor.session.as_mut().unwrap().read_only = true;
        assert!(resize_allowed(&actor, &owner).is_err());
        actor.session.as_mut().unwrap().read_only = false;
        actor.session.as_mut().unwrap().input_uncertain = true;
        assert!(resize_allowed(&actor, &owner).is_err());
        assert_eq!(actor.session.as_ref().unwrap().owner, owner);
        assert!(actor.session.as_ref().unwrap().pending_snapshot.is_none());
    }
    #[test]
    fn passive_frame_must_belong_to_exact_session_epoch_and_bounded_grid() {
        let mut frame = tauri_terminal_frame_bridge::DemoBridge::default()
            .next_frame()
            .unwrap();
        let owner = Attachment {
            session: frame.session.clone(),
            epoch: frame.epoch,
            generation: 1,
        };
        validate_frame(&frame, &owner).unwrap();
        frame.epoch += 1;
        assert!(validate_frame(&frame, &owner).is_err());
        frame.epoch = owner.epoch;
        frame.cols = 257;
        assert!(validate_frame(&frame, &owner).is_err());
    }
    #[test]
    fn passive_exact_actor_check_rejects_detach_reload_and_replaced_attachment() {
        let mut actor = super::super::reload_tests::terminal(std::time::Duration::ZERO);
        let owner = actor.session.as_ref().unwrap().owner.clone();
        assert!(exact(&actor, &owner).is_err());
        actor.pending_reload = None;
        exact(&actor, &owner).unwrap();
        actor.session.as_mut().unwrap().read_only = true;
        exact(&actor, &owner).unwrap();
        actor.session.as_mut().unwrap().detached = true;
        assert!(exact(&actor, &owner).is_err());
        actor.session.as_mut().unwrap().detached = false;
        actor.session.as_mut().unwrap().owner.generation += 1;
        assert!(exact(&actor, &owner).is_err());
    }
}

pub(super) struct ResizeAdmission {
    pub(super) owner: Attachment,
    pub(super) layout: u32,
    pub(super) sequence: u32,
    pub(super) current: Arc<AtomicBool>,
}
#[derive(Debug, Serialize)]
pub(crate) struct ResizeReceipt {
    view_id: String,
    owner: Attachment,
    layout: u32,
    sequence: u32,
    resized: bool,
    read_only: bool,
}
fn resize_allowed(actor: &SessionActor, owner: &Attachment) -> Result<(), String> {
    exact(actor, owner)?;
    if !actor.session.as_ref().unwrap().input_allowed() {
        return Err("Read-only SSH panes cannot resize the remote PTY.".into());
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn resize(
    registry: Arc<Mutex<SshTerminal>>,
    view: String,
    owner: Attachment,
    layout: u32,
    sequence: u32,
    rows: usize,
    cols: usize,
) -> Result<Response, String> {
    if !valid_identity(&view)
        || !valid_identity(&owner.session)
        || owner.epoch == 0
        || owner.generation == 0
        || layout == 0
        || sequence == 0
        || !(1..=128).contains(&rows)
        || !(1..=256).contains(&cols)
    {
        return Err("Invalid SSH pane geometry binding.".into());
    }
    // Admit order before taking the remote actor lock. A newer geometry fence
    // prevents an older queued request from becoming the final PTY size.
    let (lease, current) = registry
        .lock()
        .map_err(|_| "SSH views unavailable.")?
        .resize_lease(&view, &owner, layout, sequence)?;
    tauri::async_runtime::spawn_blocking(move || {
        {
            let mut actor = lease.actor.lock().map_err(|_| "SSH pane unavailable.")?;
            resize_allowed(&actor, &owner)?;
            if !current.load(Ordering::Acquire) || lease.forgotten.load(Ordering::Acquire) {
                return Err("SSH pane geometry was superseded.".into());
            }
            let session = actor.session.as_mut().unwrap();
            // Owning a passive viewport never grants a read-only observer input.
            let relay = session
                .relay
                .as_mut()
                .ok_or("SSH pane connection ended. Reconnect explicitly.")?;
            match relay.call(Command::Resize {
                owner: owner.clone(),
                rows,
                cols,
            }) {
                Ok(Ok(value)) if value.is_null() => {}
                Ok(Ok(_)) => return Err("Invalid SSH pane resize receipt.".into()),
                Ok(Err(reason)) => return Err(reason),
                Err(_) => {
                    session.relay = None;
                    session.clear_capabilities();
                    return Err("SSH pane resize connection ended. Reconnect explicitly.".into());
                }
            }
        }
        registry
            .lock()
            .map_err(|_| "SSH views unavailable.")?
            .validate_observation_lease(&view, &owner, &lease)?;
        let actor = lease.actor.lock().map_err(|_| "SSH pane unavailable.")?;
        exact(&actor, &owner)?;
        if !current.load(Ordering::Acquire) || lease.forgotten.load(Ordering::Acquire) {
            return Err("SSH pane geometry was superseded.".into());
        }
        Ok(Response::Resized(ResizeReceipt {
            view_id: view,
            owner,
            layout,
            sequence,
            resized: true,
            read_only: true,
        }))
    })
    .await
    .map_err(|error| error.to_string())?
}
