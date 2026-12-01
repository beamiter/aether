//! Per-attachment close checks. Unknown/legacy helpers need explicit consent.
use super::*;
use tauri_terminal_frame_bridge::live::{CloseOutcome, CloseWork};
fn unknown(owner: Attachment) -> CloseWork {
    CloseWork {
        owner,
        requires_confirmation: true,
        reason: "unknown".into(),
        description: "Cannot verify remote work. Closing will stop this SSH terminal session."
            .into(),
    }
}
pub(super) fn checked_work(work: CloseWork, owner: &Attachment) -> Option<CloseWork> {
    if &work.owner != owner {
        return None;
    }
    let (requires, description) = match work.reason.as_str() {
        "idle" => (false, "The interactive shell is idle."),
        "exited" => (false, "The terminal process has exited."),
        "foreground_job" => (true, "A foreground process is still running."),
        "attached_job" => (
            true,
            "Another process remains attached to this shell session.",
        ),
        "explicit_command" => (true, "An explicitly launched command is still running."),
        "replaced_shell" => (
            true,
            "The interactive shell was replaced by another program.",
        ),
        "pending_input" => (
            true,
            "The terminal has pending or unverified command input.",
        ),
        _ => return Some(unknown(owner.clone())),
    };
    if requires != work.requires_confirmation {
        return Some(unknown(owner.clone()));
    }
    Some(CloseWork {
        owner: owner.clone(),
        requires_confirmation: requires,
        reason: work.reason,
        description: description.into(),
    })
}
impl SessionActor {
    pub(super) fn close_with_work(
        &mut self,
        owner: Attachment,
        confirmed: bool,
        store: Option<&Store>,
    ) -> Result<Response, String> {
        let session = self
            .session
            .as_mut()
            .ok_or("No SSH terminal is connected.")?;
        if session.owner != owner {
            return Err("The SSH terminal attachment changed.".into());
        }
        if confirmed && session.relay.is_none() {
            session.ensure_relay()?;
        }
        let supported = session
            .relay
            .as_ref()
            .is_some_and(Relay::supports_close_work);
        let mut outcome = if supported {
            match session
                .relay
                .as_mut()
                .unwrap()
                .close_guarded(owner.clone(), confirmed)
            {
                Ok(result) => result?,
                Err(_) => {
                    session.relay = None;
                    session.clear_capabilities();
                    return Err(
                        "SSH close outcome is unconfirmed. Check the session before retrying."
                            .into(),
                    );
                }
            }
        } else if !confirmed {
            CloseOutcome {
                closed: false,
                work: unknown(owner.clone()),
                cleanup_pending: false,
            }
        } else {
            // Compatibility path sends the original Close record unchanged.
            let result = match session.exchange(
                Command::Close {
                    owner: owner.clone(),
                },
                true,
            ) {
                Err(reason) if reason == SESSION_UNAVAILABLE => json!({"cleanup_pending":true}),
                other => other?,
            };
            CloseOutcome {
                closed: true,
                work: unknown(owner.clone()),
                cleanup_pending: result
                    .get("cleanup_pending")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
            }
        };
        outcome.work =
            checked_work(outcome.work, &owner).ok_or("Invalid SSH close owner receipt.")?;
        if (!outcome.closed && !outcome.work.requires_confirmation)
            || (outcome.closed && outcome.work.requires_confirmation && !confirmed)
        {
            return Err("Invalid SSH close confirmation receipt.".into());
        }
        let mut value = serde_json::to_value(&outcome).map_err(|error| error.to_string())?;
        if outcome.closed {
            if let Err(reason) = session.forget_saved(store) {
                value["save_warning"] = reason.into();
            }
            self.session = None;
            self.retained_reload = None;
            self.pending_reload = None;
        }
        Ok(Response::Json(value))
    }
    pub(super) fn close_work(&mut self, owner: Attachment) -> Result<Response, String> {
        let session = self
            .session
            .as_mut()
            .ok_or("No SSH terminal is connected.")?;
        if session.owner != owner {
            return Err("The SSH terminal attachment changed.".into());
        }
        let work = if let Some(relay) = session
            .relay
            .as_mut()
            .filter(|relay| relay.supports_close_work())
        {
            match relay.close_work(owner.clone()) {
                Ok(Ok(work)) => {
                    checked_work(work, &owner).unwrap_or_else(|| unknown(owner.clone()))
                }
                _ => unknown(owner),
            }
        } else {
            unknown(owner)
        };
        Ok(Response::Json(
            serde_json::to_value(work).map_err(|error| error.to_string())?,
        ))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_or_disconnected_owner_requires_confirmation_without_retiring_session() {
        let mut actor = super::super::reload_tests::terminal(std::time::Duration::ZERO);
        actor.pending_reload = None;
        let owner = actor.session.as_ref().unwrap().owner.clone();
        let response = actor.close_with_work(owner.clone(), false, None).unwrap();
        let Response::Json(receipt) = response else {
            panic!("close receipt");
        };
        assert_eq!(receipt["closed"], false);
        assert_eq!(receipt["work"]["reason"], "unknown");
        assert_eq!(
            receipt["work"]["owner"],
            serde_json::to_value(&owner).unwrap()
        );
        assert_eq!(actor.session.as_ref().unwrap().owner, owner);
        let mut stale = owner.clone();
        stale.generation += 1;
        assert!(actor.close_with_work(stale, true, None).is_err());
        assert!(actor.session.is_some());
    }
}
