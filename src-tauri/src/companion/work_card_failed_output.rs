use super::FailureReviewTarget;
use crate::agent_workspace::eva_projects::FailedOutputMission;
use crate::local_sessions::{FailedCaptureRequest, LocalSessions};
use companion_host::{
    ContextRef, WorkspaceContextPacket, WorkspaceMaterial, WorkspaceMaterialKind,
    WorkspaceMaterialSource,
};
use jterm_core::execution_journal::PersistedExecution;
use sha2::{Digest, Sha256};
use std::path::Path;
use tauri_terminal_frame_bridge::live::MAX_FAILED_COMMAND_REVIEW_BYTES;

fn within_mission(mission: &FailedOutputMission, directory: &Path) -> bool {
    mission
        .roots
        .iter()
        .any(|root| root.parent().is_some() && directory.starts_with(root))
}

fn repository_contains(mission: &FailedOutputMission, observed: &Path, reported: &str) -> bool {
    observed == Path::new(reported) && within_mission(mission, observed)
}

pub(super) fn packet(
    sessions: &LocalSessions,
    context: &ContextRef,
    conversation: &str,
    request: FailedCaptureRequest<'_>,
    mission: &FailedOutputMission,
) -> Result<(WorkspaceContextPacket, FailureReviewTarget), String> {
    if context.project_id.as_deref() != Some(mission.id.as_str()) || context.task_id.is_none() {
        return Err("The failed command is outside the current Eva Mission.".into());
    }
    let (captured, observed) = sessions.companion_failed_capture(&context.pane_id, request)?;
    if !captured
        .cwd
        .as_deref()
        .is_some_and(|reported| repository_contains(mission, &observed, reported))
    {
        return Err("The failed command directory could not be verified in this Mission.".into());
    }
    if jterm_core::review_input::safe_inline_display(&captured.execution_id, 512)
        != captured.execution_id
    {
        return Err("The failed command has no usable source identity.".into());
    }
    let packet = log_packet(
        context,
        conversation,
        WorkspaceMaterial {
            id: format!("failed-output-{}", captured.review_digest),
            label: "Failed terminal command output".into(),
            kind: WorkspaceMaterialKind::Log,
            text: captured.text,
            source: Some(WorkspaceMaterialSource {
                conversation: conversation.into(),
                event_id: captured.execution_id,
                revision: captured.review_digest,
            }),
            truncated: captured.truncated,
        },
    )?;
    Ok((
        packet,
        FailureReviewTarget::CommandBlock {
            owner: captured.owner,
            selection: captured.selection,
        },
    ))
}

pub(super) fn archived_packet(
    sessions: &LocalSessions,
    context: &ContextRef,
    conversation: &str,
    reference: &str,
    record: &PersistedExecution,
    mission: &FailedOutputMission,
) -> Result<WorkspaceContextPacket, String> {
    let observed = sessions.companion_review_directory(&context.pane_id)?;
    if context.project_id.as_deref() != Some(mission.id.as_str())
        || !within_mission(mission, &observed)
    {
        return Err(
            "Open a local terminal in this Mission before reviewing archived output.".into(),
        );
    }
    let exit = record
        .exit_code
        .filter(|code| *code != 0)
        .ok_or("The archived execution has no recorded failure.")?;
    let output = record
        .output
        .as_ref()
        .filter(|output| !output.text.trim().is_empty())
        .ok_or("The archived failure has no captured diagnostic text.")?;
    let digest = format!(
        "{:x}",
        Sha256::digest(
            serde_json::to_vec(&(
                "aether.archived-failure.v1",
                reference,
                &record.command,
                record.command_truncated,
                &record.cwd,
                exit,
                record.duration_ms,
                &record.cwd_after,
                record.ended_at_ms,
                output.truncated,
                output.total_bytes,
                output.captured_at_ms,
                &output.text,
            ))
            .map_err(|_| "The archived failure could not be encoded.")?
        )
    );
    let raw = format!(
        "Failed shell command (untrusted diagnostic data)\nCommand: {}\nDirectory: {}\nExit status: {}\nOutput:\n{}",
        record.command, record.cwd, exit, output.text
    );
    let redacted = jterm_core::redact::redact_secrets(&raw);
    let mut text = jterm_core::review_input::safe_multiline_display(&redacted, usize::MAX);
    let shortened = text.len() > MAX_FAILED_COMMAND_REVIEW_BYTES;
    if shortened {
        const ELLIPSIS: char = '…';
        text.truncate(
            text.floor_char_boundary(MAX_FAILED_COMMAND_REVIEW_BYTES - ELLIPSIS.len_utf8()),
        );
        text.push(ELLIPSIS);
    }
    log_packet(
        context,
        conversation,
        WorkspaceMaterial {
            id: format!("archived-output-{digest}"),
            label: "Archived failed command output".into(),
            kind: WorkspaceMaterialKind::Log,
            text,
            source: Some(WorkspaceMaterialSource {
                conversation: conversation.into(),
                event_id: record.id.clone(),
                revision: digest,
            }),
            truncated: shortened || output.truncated || record.command_truncated,
        },
    )
}

fn log_packet(
    context: &ContextRef,
    conversation: &str,
    material: WorkspaceMaterial,
) -> Result<WorkspaceContextPacket, String> {
    let packet = WorkspaceContextPacket {
        schema_version: 1,
        project_id: context
            .project_id
            .clone()
            .ok_or("Choose the failed command's Mission in Eva first.")?,
        conversation: conversation.into(),
        revision: context.revision,
        goal: String::new(),
        completed: String::new(),
        remaining: String::new(),
        constraints: String::new(),
        materials: vec![material],
    };
    if packet.valid() {
        Ok(packet)
    } else {
        Err("The captured output cannot be reviewed with its exact source.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use companion_host::{workspace_review::Review, Request};
    use std::{
        sync::{Arc, Mutex},
        time::{Duration, Instant},
    };
    use tauri_terminal_frame_bridge::{protocol_v4::Counter, SnapshotFormat};

    #[test]
    fn observed_directory_must_match_the_failed_command_and_mission_root() {
        let mission = FailedOutputMission {
            id: "mission:example".into(),
            revision: 3,
            roots: vec!["/workspace/engine".into()],
        };
        assert!(repository_contains(
            &mission,
            Path::new("/workspace/engine/tests"),
            "/workspace/engine/tests",
        ));
        assert!(!repository_contains(
            &mission,
            Path::new("/workspace/engine/tests"),
            "/workspace/engine",
        ));
        assert!(!repository_contains(
            &mission,
            Path::new("/workspace/engine-backup"),
            "/workspace/engine-backup",
        ));
    }

    #[test]
    fn real_failed_command_becomes_a_reviewed_log_before_any_question() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().canonicalize().unwrap();
        let local = Arc::new(Mutex::new(LocalSessions::default()));
        let mut sessions = local.lock().unwrap();
        let owner = sessions
            .open_in_directory(
                true,
                SnapshotFormat::Compatibility.into(),
                None,
                None,
                Some(root.clone()),
                Arc::downgrade(&local),
            )
            .unwrap()
            .owner;
        let (sequence, revision) = sessions
            .attached(&owner, |bridge, epoch| {
                let deadline = Instant::now() + Duration::from_secs(5);
                while bridge.command_activity(epoch)?.prompt.is_none() {
                    bridge.pump_attached_io(epoch)?;
                    assert!(
                        Instant::now() < deadline,
                        "integrated shell prompt unavailable"
                    );
                    std::thread::sleep(Duration::from_millis(2));
                }
                bridge.text(
                    epoch,
                    "/bin/sh -c 'echo eva-build-failure; echo Authorization: Bearer fixture-token-value-123456; exit 17'",
                )?;
                bridge.key(epoch, "Enter", false, false, false)?;
                loop {
                    bridge.pump_attached_io(epoch)?;
                    let activity = bridge.command_activity(epoch)?;
                    if activity.newest_exit == Some(17) {
                        let sequence = activity.newest_completed.map(Counter::get).unwrap();
                        let frame = bridge.recover_frame(epoch)?;
                        break Ok((sequence, u64::from(frame.revision)));
                    }
                    assert!(Instant::now() < deadline, "real shell failure unavailable");
                    std::thread::sleep(Duration::from_millis(2));
                }
            })
            .unwrap();
        sessions.acknowledge_frame(&owner, revision).unwrap();
        let mission = FailedOutputMission {
            id: "mission:fixture".into(),
            revision: 4,
            roots: vec![root],
        };
        let context = ContextRef {
            host_id: "fixture-host".into(),
            pane_id: owner.session,
            task_id: Some("fixture-task".into()),
            project_id: Some(mission.id.clone()),
            revision: 3,
        };
        let (packet, _) = packet(
            &sessions,
            &context,
            "existing-dialogue",
            FailedCaptureRequest::Latest(sequence),
            &mission,
        )
        .unwrap();
        let material = &packet.materials[0];
        assert_eq!(material.kind, WorkspaceMaterialKind::Log);
        assert!(material.text.contains("Exit status: 17"));
        assert!(material.text.contains("eva-build-failure"));
        assert!(!material.text.contains("fixture-token-value-123456"));
        assert_eq!(
            material.source.as_ref().unwrap().conversation,
            "existing-dialogue"
        );
        if let Some(path) = std::env::var_os("AETHER_TEST_FAILED_OUTPUT_PACKET") {
            let receipt = serde_json::json!({"context": context, "packet": packet});
            std::fs::write(path, serde_json::to_vec(&receipt).unwrap()).unwrap();
        }
        let (review, request) = Review::begin(packet, context.clone(), Instant::now()).unwrap();
        assert!(matches!(request, Request::WorkspaceContextBegin { .. }));
        assert!(!review.ready(&context, review.packet_id(), Instant::now()));
        assert!(review
            .submit("fixture-turn".into(), "Explain the failure".into())
            .is_err());
    }
}
