//! Correlate a reviewed line with one specific shell-reported completion.
//! Keep only a digest of the local edit. A user must explicitly request the
//! local preview before any output can enter their editable message.
use super::{Attachment, BlockSelection, Counter, LocalSessions};
use jterm_core::{
    execution_journal::output_capture_enabled, review_input::is_terminal_visual_spoofing_character,
};
use serde::Serialize;
use sha2::{Digest, Sha256};

const PREVIEW_BYTES: usize = 4096;
const EXPIRED: &str = "This command result has changed or expired. Review it in the terminal.";

pub(super) struct PendingResult {
    submitted: bool,
    sequence: u64,
    prompt: Counter,
    digest: [u8; 32],
    review: Option<(uuid::Uuid, BlockSelection, [u8; 32])>,
}

#[derive(Serialize)]
pub(super) struct CommandResult {
    submitted: bool,
    selection: BlockSelection,
    exit: i32,
    duration_ms: Option<u32>,
    preview: bool,
}

#[derive(Serialize)]
pub(crate) struct ResultPreview {
    review_id: uuid::Uuid,
    selection: BlockSelection,
    text: String,
    truncated: bool,
    redacted: bool,
}

impl PendingResult {
    pub(super) fn new(sequence: u64, prompt: Counter, command: &str, submitted: bool) -> Self {
        Self {
            submitted,
            sequence,
            prompt,
            digest: Sha256::digest(command.as_bytes()).into(),
            review: None,
        }
    }

    fn matches(&self, prompt: Counter, sequence: &str, command: &str) -> bool {
        self.prompt.get().checked_add(1) == Some(prompt.get())
            && sequence == self.sequence.to_string()
            && self.digest == <[u8; 32]>::from(Sha256::digest(command.as_bytes()))
    }

    pub(super) fn resolve(
        &self,
        sessions: &mut LocalSessions,
        owner: &Attachment,
        prompt: Counter,
    ) -> Result<CommandResult, String> {
        sessions.attached(owner, |bridge, epoch| {
            if bridge.completed_pane_cursor(epoch)?.map(Counter::get) != Some(self.sequence) {
                return Err(EXPIRED.into());
            }
            let snapshot = bridge.command_blocks(epoch)?;
            let row = snapshot.retained_blocks().first().ok_or(EXPIRED)?;
            if !self.matches(prompt, &row.sequence, &row.command)
                || row.provenance != "shell_reported"
            {
                return Err(EXPIRED.into());
            }
            Ok(CommandResult {
                submitted: self.submitted,
                selection: BlockSelection {
                    sequence: row.sequence.clone(),
                    revision: row.revision.clone(),
                },
                exit: row.exit.ok_or(EXPIRED)?,
                duration_ms: snapshot.duration_ms(&row.sequence),
                preview: output_capture_enabled()
                    && !row.output_truncated()
                    && row.captured_output().is_some_and(|text| !text.is_empty()),
            })
        })
    }

    pub(super) fn clear_review(&mut self) {
        self.review = None;
    }

    pub(super) fn preview(
        &mut self,
        sessions: &mut LocalSessions,
        owner: &Attachment,
        prompt: Counter,
        selection: &BlockSelection,
    ) -> Result<ResultPreview, String> {
        self.clear_review();
        let preview = self.read(sessions, owner, prompt, selection)?;
        self.review = Some((
            preview.review_id,
            selection.clone(),
            Sha256::digest(preview.text.as_bytes()).into(),
        ));
        Ok(preview)
    }

    pub(super) fn reviewed(
        &self,
        sessions: &mut LocalSessions,
        owner: &Attachment,
        prompt: Counter,
        id: uuid::Uuid,
    ) -> Result<String, String> {
        let (_, selection, digest) = self
            .review
            .as_ref()
            .filter(|(token, _, _)| *token == id)
            .ok_or(EXPIRED)?;
        let preview = self.read(sessions, owner, prompt, selection)?;
        if *digest != <[u8; 32]>::from(Sha256::digest(preview.text.as_bytes())) {
            return Err(EXPIRED.into());
        }
        Ok(serde_json::json!({"output":preview.text,"truncated":preview.truncated}).to_string())
    }

    fn read(
        &self,
        sessions: &mut LocalSessions,
        owner: &Attachment,
        prompt: Counter,
        selection: &BlockSelection,
    ) -> Result<ResultPreview, String> {
        let current = self.resolve(sessions, owner, prompt)?;
        if current.selection != *selection || !current.preview {
            return Err(EXPIRED.into());
        }
        let record = sessions.attached(owner, |bridge, _| {
            bridge.review_chat_block(owner, selection, output_capture_enabled())
        })?;
        sanitize(selection, record.captured_output().ok_or(EXPIRED)?)
    }
}

fn sanitize(selection: &BlockSelection, output: &str) -> Result<ResultPreview, String> {
    if output.chars().any(|ch| {
        !matches!(ch, '\t' | '\n') && (ch.is_control() || is_terminal_visual_spoofing_character(ch))
    }) {
        return Err("The command output contains controls that cannot be safely reviewed.".into());
    }
    // Redact the whole match before clipping, including secrets which cross
    // the byte boundary. Never return the command, directory or raw capture.
    let mut text = crate::review_text::redact_output(output);
    let redacted = text != output;
    let truncated = text.len() > PREVIEW_BYTES;
    if truncated {
        let mut end = PREVIEW_BYTES;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
    Ok(ResultPreview {
        review_id: uuid::Uuid::new_v4(),
        selection: selection.clone(),
        text,
        truncated,
        redacted,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_the_first_matching_prompt_and_unchanged_edit_are_eligible() {
        let prompt = |n| Counter::new(n).unwrap();
        let result = PendingResult::new(9, prompt(6), "printf '文🧪'", false);
        assert!(result.matches(prompt(7), "9", "printf '文🧪'"));
        assert!(!result.matches(prompt(8), "9", "printf '文🧪'"));
        assert!(!result.matches(prompt(7), "10", "printf '文🧪'"));
        assert!(!result.matches(prompt(7), "9", "printf '文🧪' "));
        assert!(!result.matches(prompt(7), "9", "printf '文🧪'; echo later"));
    }

    #[test]
    fn previews_sanitize_before_clipping_without_splitting_unicode() {
        let selection = BlockSelection {
            sequence: "3".into(),
            revision: "a".repeat(64),
        };
        let text = format!("token=abcdef1234567890\n{}", "文".repeat(2000));
        let preview = sanitize(&selection, &text).unwrap();
        assert!(preview.redacted && preview.truncated);
        assert!(!preview.text.contains("abcdef1234567890"));
        assert!(preview.text.len() <= PREVIEW_BYTES && preview.text.ends_with('文'));
        for unsafe_output in ["left\u{202e}right", "output\x1b[2J", "text\rrewrite"] {
            assert!(sanitize(&selection, unsafe_output).is_err());
        }
    }
}
