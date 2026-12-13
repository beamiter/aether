//! WebView reload writer handoff and window-close inventory for `LocalSessions`.
use super::{LocalSessions, MAX_LOCAL_SHELLS};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::{live::CloseWork, semantic::Attachment};

pub(super) struct GroupReloadWriters {
    ticket: String,
    expires: Instant,
    pub(super) retired: bool,
    panes: Vec<(Attachment, bool)>,
}

impl LocalSessions {
    /// Seal only permissions previously parked by the native manager. The
    /// submitting document supplies identities, never permission flags.
    pub(crate) fn seal_group_reload_writers(&mut self, ticket: &str, owners: &[Attachment]) {
        self.discard_group_reload_writers();
        if self.registry.reader.is_some() || owners.len() > MAX_LOCAL_SHELLS {
            return;
        }
        let panes = owners
            .iter()
            .filter_map(|submitted| {
                let owned = self.registry.sessions.get(&submitted.session)?;
                if !owned.parked_input {
                    return None;
                }
                let current = self.refresh_retained_attachment(submitted).ok()?;
                if current != *submitted && owned.passive_owner.as_ref() != Some(submitted) {
                    return None;
                }
                Some((current, owned.passive_resize_allowed))
            })
            .collect::<Vec<_>>();
        if !panes.is_empty() {
            self.group_reload_writers = Some(GroupReloadWriters {
                ticket: ticket.to_owned(),
                expires: Instant::now() + Duration::from_secs(30),
                retired: false,
                panes,
            });
        }
    }

    pub(crate) fn finish_group_reload_writers(&mut self, ticket: &str, confirmed: bool) {
        if !self
            .group_reload_writers
            .as_ref()
            .is_some_and(|pending| pending.ticket == ticket)
        {
            return;
        }
        let pending = self.group_reload_writers.take().unwrap();
        if !confirmed
            || !pending.retired
            || Instant::now() >= pending.expires
            || self.registry.reader.is_some()
        {
            return;
        }
        for (owner, resize) in pending.panes {
            if let Some(owned) = self.registry.sessions.get_mut(&owner.session) {
                if owned.bridge.attachment(owner.epoch).as_ref() == Ok(&owner) {
                    owned.parked_input = true;
                    owned.passive_owner = Some(owner);
                    owned.passive_resize_allowed = resize;
                    owned.passive_resize = None;
                }
            }
        }
    }

    pub(crate) fn discard_group_reload_writers(&mut self) {
        self.group_reload_writers = None;
    }

    pub(crate) fn window_close_roster(&self) -> Vec<(String, u32)> {
        self.registry
            .sessions
            .values()
            .map(|owned| (owned.target.session.clone(), owned.target.epoch))
            .collect()
    }

    pub(super) fn refresh_retained_attachment(
        &self,
        owner: &Attachment,
    ) -> Result<Attachment, String> {
        let owned = self
            .registry
            .sessions
            .get(&owner.session)
            .ok_or("A selected local terminal is no longer retained.")?;
        owned.bridge.validate_session(owner)?;
        let current = owned.bridge.attachment(owner.epoch)?;
        if owner.generation > current.generation {
            return Err("The requested terminal generation is not current.".into());
        }
        Ok(current)
    }

    /// A document reload may remember a pane that exited or changed while its
    /// renderer was replaced. Recover presentation for exact surviving identities.
    pub(crate) fn retained_reload_owners(
        &self,
        owners: Vec<Attachment>,
    ) -> Result<Vec<Attachment>, String> {
        let mut seen = HashSet::new();
        if owners.len() > MAX_LOCAL_SHELLS
            || owners.iter().any(|owner| {
                owner.epoch == 0
                    || owner.generation == 0
                    || !tauri_terminal_frame_bridge::terminal_transport::valid_identity(
                        &owner.session,
                    )
                    || !seen.insert(owner.session.as_str())
            })
        {
            return Err("Invalid retained local reload roster.".into());
        }
        Ok(owners
            .iter()
            .filter_map(|owner| self.refresh_retained_attachment(owner).ok())
            .collect())
    }

    pub(crate) fn window_close_work(&self) -> Vec<CloseWork> {
        self.registry
            .sessions
            .values()
            .map(|owned| {
                let owner = owned
                    .bridge
                    .attachment(owned.target.epoch)
                    .unwrap_or(Attachment {
                        session: owned.target.session.clone(),
                        epoch: owned.target.epoch,
                        generation: 0,
                    });
                owned.bridge.close_work(&owner).unwrap_or(CloseWork {
                    owner,
                    requires_confirmation: true,
                    reason: "unknown".into(),
                    description: "Cannot verify retained terminal work.".into(),
                })
            })
            .collect()
    }
}
