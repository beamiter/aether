//! Host-scoped OSC 52 clipboard authorization steps for `LocalSessions`.
use super::{ClipboardEffects, LocalSessions};
use std::sync::{atomic::AtomicBool, Arc};
use tauri_terminal_frame_bridge::semantic::Attachment;

type ImagePasteTarget = (jterm_core::ssh_image::Target, (u16, u64));

impl LocalSessions {
    pub(crate) fn image_target(
        &mut self,
        owner: &Attachment,
    ) -> Result<Option<ImagePasteTarget>, String> {
        let bridge = &self.registry.reader(&owner.session)?.bridge;
        let epoch = bridge.validate_logical_input(owner)?;
        let Some(context) = bridge.codex_image_context(epoch)? else {
            return Ok(None);
        };
        let mut target = None;
        if !bridge.matches_live_child(|pid| {
            target = jterm_core::ssh_image::Target::observe(pid);
            true
        }) {
            return Err("Image paste session ended".into());
        }
        Ok(target.map(|target| (target, context)))
    }

    pub(crate) fn begin_clipboard_scope(&mut self) -> String {
        for owned in self.registry.sessions.values_mut() {
            owned.bridge.retire_clipboard_write();
        }
        let scope = uuid::Uuid::new_v4().simple().to_string();
        self.clipboard_scope = Some((scope.clone(), 0));
        scope
    }

    pub(crate) fn clipboard_read_response(
        &mut self,
        scope: &str,
        owner: &Attachment,
        query: &jterm_engine::clipboard::ReadQuery,
        text: Option<&str>,
    ) -> Result<bool, String> {
        if self
            .clipboard_scope
            .as_ref()
            .is_none_or(|(current, _)| current != scope)
        {
            return Ok(false);
        }
        let owned = self.registry.reader(&owner.session)?;
        if owned.remote_shell {
            return Ok(false);
        }
        let result = owned.bridge.reply_clipboard_read(owner, query, text);
        self.wake_worker();
        result
    }

    pub(crate) fn clipboard_access_step(
        &mut self,
        scope: &str,
        sequence: u32,
        owner: Option<&Attachment>,
        write_enabled: bool,
        read_authorization: Option<Arc<AtomicBool>>,
        refresh: bool,
    ) -> Result<ClipboardEffects, String> {
        let Some((current, last)) = self.clipboard_scope.as_mut() else {
            return Ok(ClipboardEffects::default());
        };
        if current != scope || sequence <= *last {
            return Ok(ClipboardEffects::default());
        }
        *last = sequence;
        let selected = if write_enabled || read_authorization.is_some() {
            owner.and_then(|owner| {
                self.registry
                    .reader(&owner.session)
                    .ok()
                    .filter(|owned| {
                        !owned.remote_shell && owned.bridge.validate_input(owner).is_ok()
                    })
                    .map(|_| owner.session.clone())
            })
        } else {
            None
        };
        for (id, owned) in &mut self.registry.sessions {
            if refresh {
                owned.bridge.retire_clipboard_write();
            }
            owned.bridge.configure_clipboard_access(
                write_enabled && selected.as_ref() == Some(id),
                if selected.as_ref() == Some(id) {
                    read_authorization.clone()
                } else {
                    None
                },
                jterm_core::review_input::is_terminal_visual_spoofing_character,
            );
        }
        if let (Some(id), Some(owner)) = (selected, owner) {
            let bridge = &mut self.registry.sessions.get_mut(&id).unwrap().bridge;
            Ok(ClipboardEffects {
                write: bridge.take_clipboard_write(owner)?,
                query: bridge.take_clipboard_read(owner)?,
            })
        } else {
            Ok(ClipboardEffects::default())
        }
    }
}
