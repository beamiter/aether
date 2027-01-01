//! The local terminal worker submits observed live output to the existing
//! bounded journal writer. UI frames and pane checkpoint restoration do not
//! manufacture execution lifecycle identities or enqueue output.
use jterm_core::execution_journal::{self, CompletedExecution, ExecutionLifecycle};
use jterm_engine::{block_contract::CompletionProvenance, command_blocks::CommandBlock};

impl super::LocalSessions {
    pub(super) fn record_execution_outputs(&mut self) -> bool {
        let enabled = execution_journal::output_capture_enabled();
        let mut retry = false;
        for pane in self.registry.sessions.values_mut() {
            let Ok(records) = pane
                .bridge
                .journal_completed_since(pane.target.epoch, pane.journal_recorded)
            else {
                continue;
            };
            let (pending, failed) = submit_records(
                records,
                &pane.target.session,
                enabled,
                &mut pane.journal_recorded,
                execution_journal::submit,
            );
            retry |= pending;
            if failed {
                self.command_history_warning = Some(
                    "Some completed command output could not be saved to the execution journal."
                        .into(),
                );
            }
        }
        retry
    }
}

fn submit_records<'a>(
    records: impl IntoIterator<Item = &'a CommandBlock>,
    session: &str,
    enabled: bool,
    cursor: &mut u64,
    mut submit: impl FnMut(CompletedExecution) -> Result<(), execution_journal::SubmitError>,
) -> (bool, bool) {
    for record in records {
        if record.sequence <= *cursor {
            continue;
        }
        let Some(completed) = completed_output(record, session, enabled) else {
            *cursor = record.sequence;
            continue;
        };
        match submit(completed) {
            Ok(()) => *cursor = record.sequence,
            // Full means definitely not queued. Keep this observation eligible
            // for the existing bounded worker tick while the engine retains it.
            Err(execution_journal::SubmitError::Full) => return (true, false),
            // A closed writer cannot recover by replay. Accepted writes are
            // likewise never repeated after an asynchronous storage failure.
            Err(execution_journal::SubmitError::Closed) => {
                *cursor = record.sequence;
                return (false, true);
            }
        }
    }
    (false, false)
}

fn completed_output(
    record: &CommandBlock,
    session: &str,
    enabled: bool,
) -> Option<CompletedExecution> {
    if !enabled
        || record.provenance != CompletionProvenance::ShellReported
        || record.outcome.reported_exit_code().is_none()
    {
        return None;
    }
    let lifecycle = ExecutionLifecycle::from_command_meta(&record.start_metadata())?;
    if lifecycle.session_id() != session {
        return None;
    }
    let source = record.output_source.as_ref()?;
    if source.bytes.end < source.bytes.start || source.end_event <= source.start_event {
        return None;
    }
    let output = record.output.as_ref().ok()?;
    Some(CompletedExecution {
        lifecycle,
        output: output.clone(),
        output_available: true,
        truncated: record.output_omitted_bytes != 0,
        total_bytes: output.len().saturating_add(record.output_omitted_bytes),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_engine::{
        block_contract::CompletedBlockOutcome,
        command_blocks::{CommandOutputSource, OutputUnavailable},
    };
    fn record() -> CommandBlock {
        CommandBlock {
            sequence: 1,
            execution_id: "jsh-fixture-one".into(),
            shell_session: Some("owned-session".into()),
            shell_sequence: Some(7),
            shell_started_at_ms: Some(123),
            command: "false".into(),
            cwd: Some("/fixture/project".into()),
            outcome: CompletedBlockOutcome::Failed(17),
            provenance: CompletionProvenance::ShellReported,
            output: Ok("Actual retained diagnostic\n".into()),
            output_omitted_bytes: 0,
            output_annotations: None,
            output_source: Some(CommandOutputSource {
                bytes: 100..127,
                start_event: 1,
                end_event: 2,
                start_size: (80, 24),
                end_size: (80, 24),
                resized: false,
            }),
        }
    }
    #[test]
    fn complete_live_start_metadata_and_actual_output_are_preserved() {
        let record = record();
        let output = completed_output(&record, "owned-session", true).unwrap();
        assert_eq!(output.lifecycle.id(), record.execution_id);
        assert_eq!(output.lifecycle.session_id(), "owned-session");
        assert_eq!(output.lifecycle.seq(), 7);
        assert_eq!(output.lifecycle.started_at_ms(), 123);
        assert_eq!(output.output, "Actual retained diagnostic\n");
        assert_eq!(output.total_bytes, output.output.len());
        assert!(!output.truncated);
        let mut tail = record;
        tail.output_omitted_bytes = 8123;
        let output = completed_output(&tail, "owned-session", true).unwrap();
        assert!(output.truncated);
        assert_eq!(output.total_bytes, 8123 + output.output.len());
    }
    #[test]
    fn backpressure_retries_only_unqueued_observations_without_duplicate_submission() {
        let record = record();
        let mut cursor = 0;
        assert_eq!(
            submit_records([&record], "owned-session", true, &mut cursor, |_| Err(
                execution_journal::SubmitError::Full
            )),
            (true, false)
        );
        assert_eq!(cursor, 0);
        let mut accepted = 0;
        assert_eq!(
            submit_records([&record], "owned-session", true, &mut cursor, |_| {
                accepted += 1;
                Ok(())
            }),
            (false, false)
        );
        assert_eq!(cursor, 1);
        submit_records([&record], "owned-session", true, &mut cursor, |_| {
            accepted += 1;
            Ok(())
        });
        assert_eq!(accepted, 1);
        let mut closed = 0;
        assert_eq!(
            submit_records([&record], "owned-session", true, &mut closed, |_| Err(
                execution_journal::SubmitError::Closed
            )),
            (false, true)
        );
        assert_eq!(closed, 1);
        let mut disabled = 0;
        submit_records([&record], "owned-session", false, &mut disabled, |_| {
            panic!("disabled capture reached the writer")
        });
        assert_eq!(disabled, 1);
    }

    #[test]
    fn disabled_records_are_not_replayed_and_backpressure_stops_iteration() {
        let records = [1, 2, 3].map(|sequence| CommandBlock {
            sequence,
            shell_sequence: Some(sequence),
            ..record()
        });
        let mut cursor = 0;
        let status = submit_records(&records[..1], "owned-session", false, &mut cursor, |_| {
            panic!("disabled output reached the writer")
        });
        assert_eq!((status, cursor), ((false, false), 1));
        let mut pending = records.iter();
        let status = submit_records(&mut pending, "owned-session", true, &mut cursor, |entry| {
            assert_eq!(entry.lifecycle.seq(), 2);
            Err(execution_journal::SubmitError::Full)
        });
        assert_eq!((status, cursor, pending.len()), ((true, false), 1, 1));
        let mut pending = records.iter();
        let status = submit_records(&mut pending, "owned-session", true, &mut cursor, |entry| {
            assert_eq!(entry.lifecycle.seq(), 2);
            Err(execution_journal::SubmitError::Closed)
        });
        assert_eq!((status, cursor, pending.len()), ((false, true), 2, 1));
        let status = submit_records(&records, "owned-session", true, &mut cursor, |entry| {
            assert_eq!(entry.lifecycle.seq(), 3);
            Ok(())
        });
        assert_eq!((status, cursor), ((false, false), 3));
    }

    #[test]
    fn unbound_foreign_disabled_unavailable_or_inferred_output_is_never_submitted() {
        let record = record();
        assert!(completed_output(&record, "another-session", true).is_none());
        assert!(completed_output(&record, "owned-session", false).is_none());
        for invalid in 0..7 {
            let mut record = record.clone();
            match invalid {
                0 => record.shell_session = None,
                1 => record.shell_sequence = None,
                2 => record.shell_started_at_ms = None,
                3 => record.provenance = CompletionProvenance::JournalRecovered,
                4 => record.output = Err(OutputUnavailable::ByteLimit),
                5 => record.output_source = None,
                _ => record.output_source.as_mut().unwrap().end_event = 1,
            };
            assert!(
                completed_output(&record, "owned-session", true).is_none(),
                "case {invalid}"
            );
        }
    }
}
