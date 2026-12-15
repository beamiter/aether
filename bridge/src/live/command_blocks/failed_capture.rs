//! Read-only evidence from exact retained local commands, never permission
//! to execute it or to read another pane's journal.
use super::*;

pub const MAX_FAILED_COMMAND_REVIEW_BYTES: usize = 8192;

#[derive(Clone, Copy)]
enum Review {
    Failure,
    Chat,
}

impl Review {
    fn command(self) -> &'static str {
        match self {
            Self::Failure => "The failed command",
            Self::Chat => "The selected command",
        }
    }

    fn missing_stream(self) -> String {
        format!("{} has no local capture identity.", self.command())
    }
}

#[derive(Clone, serde::Serialize)]
pub struct FailedCommandCapture {
    pub owner: Attachment,
    pub selection: BlockSelection,
    /// Raw live sequence of the captured completed command.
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
    /// Resolve an exact live command for a local chat review. The returned
    /// record is untrusted and unredacted. The caller must bound and sanitize
    /// the preview and recheck this same selection before sharing it.
    pub fn review_chat_block(
        &self,
        owner: &Attachment,
        selection: &BlockSelection,
        capture_enabled: bool,
    ) -> Result<RetainedBlock, String> {
        let snapshot = self.review_snapshot(owner, capture_enabled, Review::Chat)?;
        let (sequence, record, stream) =
            self.selected_live_record(selection, snapshot, Review::Chat)?;
        verified_source(&record, stream, sequence, Review::Chat)?;
        Ok(record)
    }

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
            .ok_or_else(|| Review::Failure.missing_stream())?;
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

    /// Capture one explicitly selected live failure, including an older retained one.
    pub fn capture_selected_failed_command(
        &self,
        owner: &Attachment,
        selection: &BlockSelection,
        capture_enabled: bool,
        redact: impl FnOnce(&str) -> String,
    ) -> Result<FailedCommandCapture, String> {
        let snapshot = self.review_snapshot(owner, capture_enabled, Review::Failure)?;
        self.capture_selected_failure_snapshot(owner, selection, snapshot, redact)
    }

    /// Resolve a typed journal execution ID only inside the current live pane.
    pub fn capture_failed_execution(
        &self,
        owner: &Attachment,
        execution_id: &str,
        capture_enabled: bool,
        redact: impl FnOnce(&str) -> String,
    ) -> Result<FailedCommandCapture, String> {
        if execution_id.is_empty()
            || execution_id.len() > shell_markers::MAX_OSC133_ID_BYTES
            || execution_id.trim() != execution_id
            || execution_id.chars().any(char::is_control)
        {
            return Err("The selected execution identity is invalid.".into());
        }
        let snapshot = self.review_snapshot(owner, capture_enabled, Review::Failure)?;
        let mut matches = snapshot
            .blocks
            .iter()
            .filter(|record| record.execution_id == execution_id);
        let record = matches
            .next()
            .ok_or("The selected execution is no longer retained in this pane.")?;
        if matches.next().is_some() {
            return Err("The selected execution identity is ambiguous in this pane.".into());
        }
        let selection = BlockSelection {
            sequence: record.sequence.clone(),
            revision: record.revision.clone(),
        };
        self.capture_selected_failure_snapshot(owner, &selection, snapshot, redact)
    }

    fn review_snapshot(
        &self,
        owner: &Attachment,
        capture_enabled: bool,
        review: Review,
    ) -> Result<CommandBlockSnapshot, String> {
        if !capture_enabled {
            return Err("Sharing captured command output is disabled.".into());
        }
        let epoch = self.validate_attachment(owner)?;
        let activity = self.command_activity(epoch)?;
        if activity.running
            || activity.alternate_screen
            || activity.prompt.is_none()
            || (matches!(review, Review::Chat)
                && self
                    .session
                    .as_ref()
                    .is_none_or(|session| session.is_exited() || !session.at_shell_prompt()))
        {
            return Err(match review {
                Review::Failure => "Review a completed failure from an idle normal terminal.",
                Review::Chat => "Review a completed command from an idle normal terminal.",
            }
            .into());
        }
        if !self.local_desktop || self.command_source_stream.is_none() {
            return Err(review.missing_stream());
        }
        self.command_blocks(epoch)
    }

    fn capture_selected_failure_snapshot(
        &self,
        owner: &Attachment,
        selection: &BlockSelection,
        snapshot: CommandBlockSnapshot,
        redact: impl FnOnce(&str) -> String,
    ) -> Result<FailedCommandCapture, String> {
        let (sequence, record, stream) =
            self.selected_live_record(selection, snapshot, Review::Failure)?;
        capture_record(owner, sequence, record, stream, redact)
    }

    fn selected_live_record(
        &self,
        selection: &BlockSelection,
        mut snapshot: CommandBlockSnapshot,
        review: Review,
    ) -> Result<(u64, RetainedBlock, &str), String> {
        let mut matches = snapshot
            .blocks
            .iter()
            .enumerate()
            .filter(|(_, record)| record.sequence == selection.sequence);
        let (index, record) = matches
            .next()
            .ok_or("The selected command is no longer retained.")?;
        if matches.next().is_some() || !selection.matches(record) {
            return Err("The selected command revision changed. Review it again.".into());
        }
        let restored = match review {
            Review::Failure => "Restored command history is not a live failure source.",
            Review::Chat => "Restored command history is not a live chat source.",
        };
        if snapshot.restored.contains(&record.sequence) {
            return Err(restored.into());
        }
        if snapshot
            .blocks
            .iter()
            .filter(|other| other.execution_id == record.execution_id)
            .count()
            != 1
        {
            return Err("The selected execution identity is ambiguous in this pane.".into());
        }
        let sequence = canonical_number(&record.sequence)
            .and_then(|sequence| sequence.checked_sub(self.restored_commands.offset))
            .filter(|sequence| *sequence > 0)
            .ok_or(restored)?;
        let stream = self
            .command_source_stream
            .as_deref()
            .ok_or_else(|| review.missing_stream())?;
        Ok((sequence, snapshot.blocks.swap_remove(index), stream))
    }
}

fn verified_source<'a>(
    record: &'a RetainedBlock,
    stream: &str,
    sequence: u64,
    review: Review,
) -> Result<&'a RetainedOutputSource, String> {
    let command = review.command();
    // Checkpoint validation also verifies shell_reported provenance and the
    // digest of every field, including the output and its availability.
    if !record.valid_checkpoint_fields()
        || record.output_truncated()
        || record.exit.is_none()
        || (matches!(review, Review::Failure) && !record.exit.is_some_and(is_command_failure))
    {
        return Err(format!("{command} has no exact completed source."));
    }
    let source = record
        .output_source
        .as_ref()
        .filter(|source| source.valid())
        .filter(|source| {
            source
                .identity
                .as_ref()
                .is_some_and(|identity| identity.stream_id == stream)
        })
        .ok_or_else(|| format!("{command} has no verified local capture identity."))?;
    if matches!(review, Review::Chat) {
        let expected = OutputSourceIdentity::new(stream, sequence);
        if source
            .identity
            .as_ref()
            .is_none_or(|id| id.execution_id != expected.execution_id)
        {
            return Err("The selected command has no matching local execution identity.".into());
        }
        if record.captured_output().is_none() {
            return Err("The selected command has no complete text capture.".into());
        }
    }
    Ok(source)
}

fn capture_record(
    owner: &Attachment,
    sequence: u64,
    record: RetainedBlock,
    stream: &str,
    redact: impl FnOnce(&str) -> String,
) -> Result<FailedCommandCapture, String> {
    let output_source = verified_source(&record, stream, sequence, Review::Failure)?.clone();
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
    fn chat_review_rejects_bad_sources_even_with_a_recomputed_revision() {
        let stream = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let original = captured_record("diagnostic\n");
        assert!(verified_source(&original, stream, 1, Review::Chat).is_ok());
        assert!(verified_source(&original, stream, 2, Review::Chat).is_err());
        assert!(verified_source(
            &original,
            "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
            1,
            Review::Chat
        )
        .is_err());
        let mut altered = original.clone();
        altered.command = "another command".into();
        assert!(verified_source(&altered, stream, 1, Review::Chat).is_err());
        for kind in 0..6 {
            let mut record = original.clone();
            match kind {
                0 => record.exit = None,
                1 => record.provenance = "inferred".into(),
                2 => record.output_source = None,
                3 => record.output_source.as_mut().unwrap().identity = None,
                4 => record.output = Output::ScreenOperation,
                _ => record.output = Output::ByteLimit,
            }
            record.revision.clear();
            record.revision = record.digest_without_revision();
            assert!(verified_source(&record, stream, 1, Review::Chat).is_err());
        }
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

        let selected = bridge
            .capture_failed_execution(&owner, &first.execution_id, true, |text| {
                text.replace("fixture-secret", "[redacted]")
            })
            .unwrap();
        assert_eq!(selected.execution_id, first.execution_id);
        assert_eq!(selected.exit_code, 7);
        assert_eq!(selected.output_digest, first.output_digest);
        assert!(!selected.text.contains("new-failure"));
        assert!(selected.text.contains("[redacted]"));
        let exact = bridge
            .capture_selected_failed_command(&owner, &selected.selection, true, |text| {
                text.replace("fixture-secret", "[redacted]")
            })
            .unwrap();
        assert_eq!(exact.review_digest, selected.review_digest);
        assert_eq!(exact.selection.sequence, first.selection.sequence);
        let review = bridge
            .review_chat_block(&owner, &selected.selection, true)
            .unwrap();
        assert_eq!(review.exit, Some(7));
        assert_eq!(review.captured_output(), Some("fixture-secret"));
        let wrong = BlockSelection {
            revision: "0".repeat(64),
            ..selected.selection.clone()
        };
        assert!(bridge
            .capture_selected_failed_command(&owner, &wrong, true, |_| panic!(
                "wrong revision read"
            ))
            .is_err());
        assert!(bridge
            .capture_selected_failed_command(&stale, &selected.selection, true, |_| panic!(
                "stale owner read"
            ))
            .is_err());
        assert!(bridge.capture_selected_failed_command(&serde_json::from_value::<Attachment>(serde_json::json!({"session":"11111111111111111111111111111111","epoch":1,"generation":1})).unwrap(), &selected.selection, true,
            |_| panic!("foreign owner read")).is_err());
        assert!(bridge
            .capture_selected_failed_command(&owner, &selected.selection, false, |_| panic!(
                "private selected read"
            ))
            .is_err());
        assert!(bridge
            .capture_failed_execution(&owner, &first.execution_id, false, |_| panic!(
                "private ID read"
            ))
            .is_err());
        assert!(bridge
            .capture_failed_execution(&owner, "missing-execution", true, |_| panic!(
                "ID lookup must not fall back"
            ))
            .is_err());
        for invalid in [
            "",
            "bad\nid",
            "x".repeat(shell_markers::MAX_OSC133_ID_BYTES + 1).as_str(),
        ] {
            assert!(bridge
                .capture_failed_execution(&owner, invalid, true, |_| panic!(
                    "invalid generic identity read"
                ))
                .is_err());
        }
        let mut ambiguous = bridge.command_blocks(epoch).unwrap();
        let mut duplicate = ambiguous
            .blocks
            .iter()
            .find(|record| record.execution_id == first.execution_id)
            .unwrap()
            .clone();
        duplicate.sequence = "999".into();
        duplicate.revision.clear();
        duplicate.revision = duplicate.digest_without_revision();
        ambiguous.blocks.push(duplicate);
        assert!(bridge
            .capture_selected_failure_snapshot(&owner, &selected.selection, ambiguous, |_| panic!(
                "ambiguous ID read"
            ))
            .is_err());

        bridge
            .text(
                epoch,
                "/bin/sh -c 'echo waiting; read answer; echo successful-command'",
            )
            .unwrap();
        bridge.key(epoch, "Enter", false, false, false).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !bridge.command_activity(epoch).unwrap().running {
            bridge.pump_attached_io(epoch).unwrap();
            assert!(Instant::now() < deadline, "third command never became live");
            std::thread::sleep(Duration::from_millis(2));
        }
        assert!(bridge
            .capture_selected_failed_command(&owner, &selected.selection, true, |_| panic!(
                "running pane source read"
            ))
            .is_err());
        assert!(bridge
            .review_chat_block(&owner, &selected.selection, true)
            .is_err());
        bridge.key(epoch, "Enter", false, false, false).unwrap();
        wait(&mut bridge, 3);
        let success = bridge
            .command_blocks(epoch)
            .unwrap()
            .blocks
            .into_iter()
            .find(|record| record.sequence == "3")
            .unwrap();
        assert!(bridge
            .capture_failed_execution(&owner, &success.execution_id, true, |_| panic!(
                "successful command is not a failure"
            ))
            .is_err());
        assert!(bridge
            .capture_failed_execution(&owner, &first.execution_id, true, str::to_owned)
            .is_ok());
        let history = bridge.completed_pane_history(epoch).unwrap();
        bridge.close_guarded(&owner, true).unwrap();
        let mut restored = LiveBridge::local_desktop();
        let restored_epoch = restored
            .open_desktop_shell(24, 80, true, None, "test")
            .unwrap();
        restored
            .restore_completed_pane(
                restored_epoch,
                "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into(),
                Some(history),
            )
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while restored
            .command_activity(restored_epoch)
            .unwrap()
            .prompt
            .is_none()
        {
            restored.pump_attached_io(restored_epoch).unwrap();
            assert!(
                Instant::now() < deadline,
                "restored shell prompt unavailable"
            );
            std::thread::sleep(Duration::from_millis(2));
        }
        let restored_owner = restored.attachment(restored_epoch).unwrap();
        let rejected = restored
            .capture_selected_failed_command(&restored_owner, &selected.selection, true, |_| {
                panic!("restored source read")
            })
            .err()
            .unwrap();
        assert!(rejected.contains("Restored"), "{rejected}");
        assert!(restored
            .capture_failed_execution(&restored_owner, &first.execution_id, true, |_| panic!(
                "restored ID source read"
            ))
            .is_err());
        restored.close_guarded(&restored_owner, true).unwrap();
    }
}
