//! One-message evidence. Only a source reference is kept in the active view.
//! The Workspace draft and conversation history contain the user's question.
use crate::LocalSessions;
use jterm_core::{
    ai::BlockContext, execution_journal::output_capture_enabled, redact::redact_secrets,
    review_input::is_terminal_visual_spoofing_character,
};
use std::sync::Mutex;
use tauri_terminal_frame_bridge::{live::BlockSelection, semantic::Attachment};
use uuid::Uuid;

const COMMAND_BYTES: usize = 4096;
const OUTPUT_BYTES: usize = 8192;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Source {
    owner: Attachment,
    selection: BlockSelection,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Choice {
    review_id: Uuid,
    include_output: bool,
}

#[derive(serde::Serialize)]
pub(crate) struct Preview {
    review_id: Uuid,
    command: String,
    output: String,
    exit: i32,
    truncated: bool,
    redacted: bool,
}

pub(super) struct Review {
    id: Uuid,
    source: Source,
}

impl Review {
    pub(super) fn prepare(
        sessions: &Mutex<LocalSessions>,
        source: Source,
    ) -> Result<(Self, Preview), String> {
        let review = Self {
            id: Uuid::new_v4(),
            source,
        };
        let shown = review.read(sessions)?;
        Ok((review, shown))
    }

    fn read(&self, sessions: &Mutex<LocalSessions>) -> Result<Preview, String> {
        let Source { owner, selection } = &self.source;
        let record = sessions
            .lock()
            .map_err(|_| "Terminal unavailable.")?
            .attached(owner, |bridge, _| {
                if !bridge.has_acknowledged_frame() {
                    return Err("Wait for the local terminal to finish loading.".into());
                }
                bridge.review_chat_block(owner, selection, output_capture_enabled())
            })?;
        preview(
            self.id,
            &record.command,
            record
                .captured_output()
                .ok_or("Command output unavailable.")?,
            record.exit.ok_or("Missing command exit status.")?,
        )
    }

    pub(super) fn confirm(
        &self,
        sessions: &Mutex<LocalSessions>,
        choice: Choice,
    ) -> Result<BlockContext, String> {
        if self.id != choice.review_id {
            return Err("The command review changed. Select the command again.".into());
        }
        // Recheck the exact attachment, revision and capture policy at Send.
        Ok(self.read(sessions)?.for_message(choice.include_output))
    }
}

fn preview(review_id: Uuid, command: &str, output: &str, exit: i32) -> Result<Preview, String> {
    if command.trim().is_empty()
        || command.chars().chain(output.chars()).any(|c| {
            !matches!(c, '\n' | '\t')
                && (c.is_control() || is_terminal_visual_spoofing_character(c))
        })
    {
        return Err("This command contains text that cannot be safely reviewed.".into());
    }
    // Redact the complete record before clipping. A byte boundary can fall
    // inside both a credential and a multibyte character.
    let cmd = redact_secrets(command);
    let mut text = crate::review_text::redact_output(output);
    if cmd.len() > COMMAND_BYTES {
        return Err("Choose a command no longer than 4 KiB for review.".into());
    }
    let redacted = cmd != command || text != output;
    let truncated = text.len() > OUTPUT_BYTES;
    if truncated {
        let mut end = OUTPUT_BYTES;
        while !text.is_char_boundary(end) {
            end -= 1;
        }
        text.truncate(end);
    }
    Ok(Preview {
        review_id,
        command: cmd,
        output: text,
        exit,
        truncated,
        redacted,
    })
}

impl Preview {
    fn for_message(self, include_output: bool) -> BlockContext {
        BlockContext {
            cmd: self.command,
            cwd: None,
            exit_code: self.exit,
            truncated: self.truncated || (!include_output && !self.output.is_empty()),
            output: if include_output {
                self.output
            } else {
                String::new()
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_shot_preview_omits_directory_and_output_unless_selected() {
        let id = Uuid::new_v4();
        let data = || preview(id, "git status", "private line\n", 1).unwrap();
        let command = data().for_message(false);
        assert!(command.cwd.is_none() && command.output.is_empty() && command.truncated);
        assert_eq!(command.exit_code, 1);
        let full = data().for_message(true);
        assert_eq!(full.output, "private line\n");
        assert!(!full.truncated);
    }

    #[test]
    fn review_filters_entire_records_before_limiting_output() {
        let id = Uuid::new_v4();
        let secret = "Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345";
        let result = preview(id, secret, secret, 0).unwrap();
        assert!(result.redacted);
        assert!(
            !result.command.contains("abcdefghijkl") && !result.output.contains("abcdefghijkl")
        );
        let output = "x".repeat(OUTPUT_BYTES - 1) + "中文";
        let result = preview(id, "echo hello", &output, 0).unwrap();
        assert!(result.truncated && result.output.len() == OUTPUT_BYTES - 1);
        assert!(preview(id, "ls", &(output + "\u{202e}"), 0).is_err());
        assert!(preview(id, &"x".repeat(COMMAND_BYTES + 1), "", 0).is_err());
        assert!(preview(id, "x\0", "", 0).is_err());
    }
}
