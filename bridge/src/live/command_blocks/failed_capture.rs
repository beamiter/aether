//! Read-only evidence from the current failed local command, never permission
//! to execute it or to read another pane's journal.
use super::*;

pub const MAX_FAILED_COMMAND_REVIEW_BYTES: usize = 8192;

#[derive(Clone, serde::Serialize)]
pub struct FailedCommandCapture {
    pub owner: Attachment,
    pub selection: BlockSelection,
    /// Raw live sequence used by the trusted host's current failure observation.
    pub sequence: u64,
    pub execution_id: String,
    /// Shell-reported correlation only, never an authorization identity.
    pub shell_session: Option<String>,
    pub shell_sequence: Option<String>,
    pub cwd: Option<String>,
    pub exit_code: i32,
    pub output_source: RetainedOutputSource,
    pub output_digest: String,
    /// The only diagnostic text returned: sanitized after the host's redactor.
    pub text: String,
    pub truncated: bool,
    pub review_digest: String,
}

impl LiveBridge {
    pub fn capture_failed_command(
        &self,
        owner: &Attachment,
        sequence: u64,
        capture_enabled: bool,
        redact: impl FnOnce(&str) -> String,
    ) -> Result<FailedCommandCapture, String> {
        if !capture_enabled {
            return Err("Sharing captured command output is disabled.".into());
        }
        let epoch = self.validate_attachment(owner)?;
        // This checks live newest sequence, explicit nonzero shell status,
        // stopped command/normal screen and nonempty captured text.
        self.failed_command_output(epoch, sequence)?;
        let stream = self
            .command_source_stream
            .as_deref()
            .filter(|_| self.local_desktop)
            .ok_or("The failed command has no local capture identity.")?;
        let projected = self
            .restored_commands
            .offset
            .checked_add(sequence)
            .ok_or("The failed command sequence is exhausted.")?
            .to_string();
        let snapshot = self.command_blocks(epoch)?;
        if snapshot.restored.contains(&projected) {
            return Err("Restored command history is not a live failure source.".into());
        }
        let record = snapshot
            .blocks
            .into_iter()
            .find(|record| record.sequence == projected)
            .ok_or("The failed command is no longer retained.")?;
        capture_record(owner, sequence, record, stream, redact)
    }
}

fn capture_record(
    owner: &Attachment,
    sequence: u64,
    record: RetainedBlock,
    stream: &str,
    redact: impl FnOnce(&str) -> String,
) -> Result<FailedCommandCapture, String> {
    if !record.valid_revision()
        || !record.valid_checkpoint_fields()
        || record.provenance != "shell_reported"
        || !record.exit.is_some_and(|exit| exit != 0)
    {
        return Err("The failed command has no exact completed source.".into());
    }
    let output_source = record
        .output_source
        .as_ref()
        .filter(|source| source.valid())
        .filter(|source| {
            source
                .identity
                .as_ref()
                .is_some_and(|identity| identity.stream_id == stream)
        })
        .cloned()
        .ok_or("The failed command has no verified local capture identity.")?;
    let output = record
        .captured_output()
        .filter(|text| !text.trim().is_empty())
        .ok_or("The failed command has no captured diagnostic text.")?;
    let output_digest = format!("{:x}", Sha256::digest(output.as_bytes()));
    let raw = format!("Failed shell command (untrusted diagnostic data)\nCommand: {}\nExit status: {}\nOutput:\n{}",
        record.command, record.exit.unwrap(), output);
    let redacted = redact(&raw);
    // The host may apply its shared Unicode review sanitizer in the closure.
    // Defend the bridge boundary against terminal controls even if it does not.
    let mut text = String::new();
    for ch in redacted.chars() {
        if (ch.is_control() && !matches!(ch, '\n' | '\t'))
            || matches!(ch, '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}')
        {
            use std::fmt::Write;
            write!(text, "\\u{{{:x}}}", u32::from(ch)).expect("String writes cannot fail");
        } else {
            text.push(ch);
        }
    }
    let truncated = text.len() > MAX_FAILED_COMMAND_REVIEW_BYTES;
    if truncated {
        const MARKER: &str = "\n[review excerpt truncated]\n";
        let budget = MAX_FAILED_COMMAND_REVIEW_BYTES - MARKER.len();
        let mut head = budget / 2;
        while !text.is_char_boundary(head) {
            head -= 1;
        }
        let mut tail = text.len() - (budget - budget / 2);
        while !text.is_char_boundary(tail) {
            tail += 1;
        }
        text = format!("{}{MARKER}{}", &text[..head], &text[tail..]);
    }
    let mut result = FailedCommandCapture {
        owner: owner.clone(),
        selection: BlockSelection {
            sequence: record.sequence,
            revision: record.revision,
        },
        sequence,
        execution_id: record.execution_id,
        shell_session: record.shell_session,
        shell_sequence: record.shell_sequence,
        cwd: record.cwd,
        exit_code: record.exit.unwrap(),
        output_source,
        output_digest,
        text,
        truncated,
        review_digest: String::new(),
    };
    let payload = serde_json::to_vec(&("aether.failed-command-review.v1", &result))
        .map_err(|_| "The failed command review cannot be encoded.")?;
    result.review_digest = format!("{:x}", Sha256::digest(payload));
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    fn owner() -> Attachment {
        serde_json::from_value(serde_json::json!({
            "session":"11111111111111111111111111111111", "epoch":1, "generation":1
        }))
        .unwrap()
    }
    fn captured_record(text: &str) -> RetainedBlock {
        let mut terminal = jterm_engine::terminal::Terminal::new(24, 80).unwrap();
        terminal.observe_command_blocks();
        terminal.feed(b"\x1b]133;A\x07$ \x1b]133;B\x07\x1b]133;C;id=failed-run;command=build%20fixture;cwd=/project\x07").unwrap();
        terminal.feed(text.as_bytes()).unwrap();
        terminal.feed(b"\x1b]133;D;7;id=failed-run\x07").unwrap();
        let record = terminal.completed_command_blocks().unwrap().back().unwrap();
        RetainedBlock::project(
            record,
            record.sequence,
            Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
        )
    }
    fn capture(record: RetainedBlock) -> Result<FailedCommandCapture, String> {
        capture_record(
            &owner(),
            1,
            record,
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            |text| text.replace("fixture-secret", "[redacted]"),
        )
    }
    #[test]
    fn captured_review_binds_original_source_and_redacted_bounded_utf8_text() {
        let record = captured_record(&format!("fixture-secret\n{}tail\n", "界".repeat(3500)));
        let original = record.captured_output().unwrap().to_owned();
        let selection = record.revision.clone();
        let review = capture(record.clone()).unwrap();
        assert_eq!(review.selection.revision, selection);
        assert_eq!(
            review.output_digest,
            format!("{:x}", Sha256::digest(original.as_bytes()))
        );
        assert!(review.text.len() <= MAX_FAILED_COMMAND_REVIEW_BYTES);
        assert!(review.truncated);
        assert!(!review.text.contains("fixture-secret"));
        assert!(review.text.contains("[redacted]"));
        assert!(review.text.contains("tail"));
        assert_eq!(review.review_digest, capture(record).unwrap().review_digest);
        let mut altered = captured_record("changed\n");
        assert_ne!(
            capture(altered.clone()).unwrap().review_digest,
            review.review_digest
        );
        altered.revision = selection;
        assert!(
            capture(altered).is_err(),
            "changed bytes cannot retain the reviewed source revision"
        );
    }
    #[test]
    fn missing_status_identity_and_unavailable_output_fail_before_redaction() {
        let original = captured_record("diagnostic\n");
        for kind in 0..4 {
            let mut record = original.clone();
            match kind {
                0 => record.exit = Some(0),
                1 => record.exit = None,
                2 => record.output_source = None,
                _ => record.output = Output::ByteLimit,
            }
            record.revision.clear();
            record.revision = record.digest_without_revision();
            assert!(capture_record(
                &owner(),
                1,
                record,
                "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                |_| panic!("invalid source cannot reach the redactor")
            )
            .is_err());
        }
        let safe = capture_record(
            &owner(),
            1,
            original,
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
            |_| "before\u{1b}[31m\u{202e}after".into(),
        )
        .unwrap();
        assert!(!safe.text.contains('\u{1b}'));
        assert!(!safe.text.contains('\u{202e}'));
        assert!(safe.text.contains("\\u{1b}"));
    }
    #[test]
    fn real_local_capture_requires_exact_attachment_current_failure_and_explicit_sharing() {
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_shell(24, 80, true, None, "test")
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        let wait = |bridge: &mut LiveBridge, sequence| {
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                bridge.pump_attached_io(epoch).unwrap();
                let activity = bridge.command_activity(epoch).unwrap();
                if activity.newest_completed.map(Counter::get) == Some(sequence)
                    && activity.prompt.is_some()
                    && !activity.running
                {
                    break;
                }
                if Instant::now() >= deadline {
                    let activity = bridge.command_activity(epoch).unwrap();
                    panic!("real PTY failure {sequence} not captured: latest={:?}, exit={:?}, running={}, prompt={:?}",
                        activity.newest_completed.map(Counter::get), activity.newest_exit, activity.running, activity.prompt.map(Counter::get));
                }
                std::thread::sleep(Duration::from_millis(2));
            }
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        while bridge.command_activity(epoch).unwrap().prompt.is_none() {
            bridge.pump_attached_io(epoch).unwrap();
            assert!(
                Instant::now() < deadline,
                "integrated jsh prompt unavailable"
            );
            std::thread::sleep(Duration::from_millis(2));
        }
        bridge
            .text(epoch, "printf fixture-secret; /bin/sh -c 'exit 7'")
            .unwrap();
        bridge.key(epoch, "Enter", false, false, false).unwrap();
        wait(&mut bridge, 1);
        assert!(bridge
            .capture_failed_command(&owner, 1, false, |_| panic!("private output read"))
            .is_err());
        let stale = Attachment {
            generation: owner.generation + 1,
            ..owner.clone()
        };
        assert!(bridge
            .capture_failed_command(&stale, 1, true, |_| panic!("stale attachment read"))
            .is_err());
        let first = bridge
            .capture_failed_command(&owner, 1, true, |text| {
                text.replace("fixture-secret", "[redacted]")
            })
            .unwrap();
        assert_eq!(first.exit_code, 7);
        assert!(!first.execution_id.is_empty());
        assert!(first.text.contains("[redacted]"));
        bridge
            .text(epoch, "/bin/sh -c 'echo new-failure; exit 9'")
            .unwrap();
        bridge.key(epoch, "Enter", false, false, false).unwrap();
        wait(&mut bridge, 2);
        assert!(bridge
            .capture_failed_command(&owner, 1, true, |_| panic!("old failure read"))
            .is_err());
        let second = bridge
            .capture_failed_command(&owner, 2, true, str::to_owned)
            .unwrap();
        assert_ne!(first.review_digest, second.review_digest);
        assert_eq!(second.exit_code, 9);
    }
}
