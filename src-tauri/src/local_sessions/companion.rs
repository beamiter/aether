//! Companion shell observation and failed-command capture for `LocalSessions`.
#![cfg(target_os = "linux")]

use super::{FailedCaptureRequest, LocalSessions, OwnedLocalPty};
use std::sync::Arc;
use tauri_terminal_frame_bridge::{live::FailedCommandCapture, semantic::Attachment};

impl LocalSessions {
    pub(crate) fn retains_companion_shell(&self, session: &str) -> bool {
        self.registry
            .sessions
            .get(session)
            .is_some_and(|pty| !pty.remote_shell)
    }

    pub(crate) fn notify_companion(&mut self, wake: Arc<crate::companion::Wake>) {
        self.companion = Some((wake.clone(), self.companion_shell()));
        wake.notify();
    }

    pub(super) fn publish_companion_shell(&mut self) {
        if self.companion.is_none() {
            return;
        }
        let next = self.companion_shell();
        if let Some((wake, published)) = self.companion.as_mut().filter(|(_, old)| *old != next) {
            *published = next;
            wake.notify();
        }
    }

    pub(crate) fn companion_shell(&self) -> Option<crate::companion::ShellView> {
        let id = self.registry.reader.as_ref()?;
        let pty = self.registry.sessions.get(id)?;
        if !pty.bridge.has_acknowledged_frame() {
            return None;
        }
        Self::observe_companion_shell(pty)
    }

    pub(crate) fn retained_companion_shell(
        &self,
        session: &str,
    ) -> Option<(u32, crate::companion::ShellView)> {
        let pty = self.registry.sessions.get(session)?;
        Some((pty.target.epoch, Self::observe_companion_shell(pty)?))
    }

    fn observe_companion_shell(pty: &OwnedLocalPty) -> Option<crate::companion::ShellView> {
        if pty.remote_shell {
            return None;
        }
        let activity = pty.bridge.command_activity(pty.target.epoch).ok()?;
        if activity.alternate_screen {
            return None;
        }
        Some(crate::companion::ShellView {
            session: pty.target.session.clone(),
            completed: activity.newest_completed.map(|sequence| sequence.get()),
            exit: activity.newest_exit,
            running: activity.running,
        })
    }

    pub(crate) fn companion_failed_output(
        &self,
        pane: &str,
        sequence: u64,
    ) -> Result<&str, String> {
        let id = self
            .registry
            .reader
            .as_ref()
            .filter(|id| id.as_str() == pane);
        let pty = id
            .and_then(|id| self.registry.sessions.get(id))
            .filter(|pty| !pty.remote_shell && pty.bridge.has_acknowledged_frame())
            .ok_or("Use a failed command from the current local terminal.")?;
        pty.bridge.failed_command_output(pty.target.epoch, sequence)
    }

    pub(crate) fn companion_review_terminal(
        &self,
        pane: &str,
    ) -> Result<(Attachment, std::path::PathBuf), String> {
        let pty = self
            .registry
            .reader
            .as_ref()
            .filter(|id| id.as_str() == pane)
            .and_then(|id| self.registry.sessions.get(id))
            .filter(|pty| !pty.remote_shell && pty.bridge.has_acknowledged_frame())
            .ok_or("Use the acknowledged current local terminal to review archived output.")?;
        let activity = pty.bridge.command_activity(pty.target.epoch)?;
        if activity.running || activity.alternate_screen || activity.prompt.is_none() {
            return Err("Review archived output from an idle normal local terminal.".into());
        }
        let directory = pty
            .local_directory()?
            .ok_or("The current local terminal directory could not be verified.")?;
        Ok((pty.bridge.attachment(pty.target.epoch)?, directory))
    }

    pub(crate) fn companion_failed_capture(
        &self,
        pane: &str,
        request: FailedCaptureRequest<'_>,
    ) -> Result<(FailedCommandCapture, std::path::PathBuf), String> {
        let pty = self
            .registry
            .reader
            .as_ref()
            .filter(|id| id.as_str() == pane)
            .and_then(|id| self.registry.sessions.get(id))
            .filter(|pty| !pty.remote_shell && pty.bridge.has_acknowledged_frame())
            .ok_or("Use a failed command from the current local terminal.")?;
        let epoch = pty.target.epoch;
        let owner = pty.bridge.attachment(epoch)?;
        let capture_enabled = jterm_core::execution_journal::output_capture_enabled();
        let redact = |text: &str| {
            let redacted = jterm_core::redact::redact_secrets(text);
            jterm_core::review_input::safe_multiline_display(&redacted, usize::MAX)
        };
        let captured = match request {
            FailedCaptureRequest::Latest(sequence) => {
                pty.bridge
                    .capture_failed_command(&owner, sequence, capture_enabled, redact)
            }
            FailedCaptureRequest::CommandBlock {
                owner: requested,
                selection,
            } => {
                if requested != &owner {
                    return Err("The failed command belongs to another terminal attachment.".into());
                }
                pty.bridge.capture_selected_failed_command(
                    &owner,
                    selection,
                    capture_enabled,
                    redact,
                )
            }
            FailedCaptureRequest::Execution(id) => {
                if !jterm_core::execution_journal::is_valid_jsh_execution_id(id) {
                    return Err("Enter a valid jsh execution ID.".into());
                }
                pty.bridge
                    .capture_failed_execution(&owner, id, capture_enabled, redact)
            }
        }?;
        let cwd = pty
            .local_directory()?
            .ok_or("The current local terminal directory could not be verified.")?;
        Ok((captured, cwd))
    }
}
