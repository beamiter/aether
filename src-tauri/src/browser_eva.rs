//! Private same-user coordinator pipe. HTTP authority lives outside this process.
use companion_client::Client;
use companion_host::{
    history, valid_conversation_transfer_code, ContextRef, Host, HostFeature, HostMetadata, Reply,
    Request, RetirementCapability,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Read, Write},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

const MAX_INPUT: usize = 16 * 1024;
const FEATURES: &[HostFeature] = &[
    HostFeature::WithdrawalResumeV1,
    HostFeature::DialogueHistoryV1,
    HostFeature::VoiceTextV1,
    HostFeature::CognitionNoticeV1,
    HostFeature::CognitionProposalV1,
    HostFeature::ConversationContextV1,
    HostFeature::DialogueProgressV1,
    HostFeature::ConversationTransferV1,
    HostFeature::TransferredDialogueHistoryV1,
];
#[derive(Debug, Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
enum Operation {
    Poll,
    History { before: Option<String> },
    Import { code: String },
    Export,
    RevokeTransfer,
    Ask { text: String },
    Cancel,
    Detach,
}
fn parse(bytes: &[u8]) -> Result<Operation, &'static str> {
    if bytes.len() > MAX_INPUT {
        return Err("request_limit");
    }
    let value: Value = serde_json::from_slice(bytes).map_err(|_| "invalid_request")?;
    let object = value.as_object().ok_or("invalid_request")?;
    let fields: &[&str] = match object.get("operation").and_then(Value::as_str) {
        Some("poll" | "cancel" | "detach" | "export" | "revoke_transfer") => &["operation"],
        Some("history") => &["operation", "before"],
        Some("import") => &["operation", "code"],
        Some("ask") => &["operation", "text"],
        _ => return Err("invalid_request"),
    };
    if object.len() != fields.len() || object.keys().any(|key| !fields.contains(&key.as_str())) {
        return Err("invalid_request");
    }
    let operation: Operation = serde_json::from_value(value).map_err(|_| "invalid_request")?;
    match &operation {
        Operation::Ask { text }
            if text.trim().is_empty()
                || text.len() > 8192
                || text
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) =>
        {
            Err("invalid_text")
        }
        Operation::Import { code } if !valid_conversation_transfer_code(code) => {
            Err("invalid_code")
        }
        Operation::History {
            before: Some(cursor),
        } if cursor.len() != 64
            || !cursor
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) =>
        {
            Err("invalid_cursor")
        }
        _ => Ok(operation),
    }
}
fn failure(message: &'static str) -> io::Error {
    io::Error::other(message)
}
fn emit(output: &mut impl Write, value: &Value) -> io::Result<()> {
    serde_json::to_writer(&mut *output, value)?;
    output.write_all(b"\n")?;
    output.flush()
}
fn mission(state: &Path, id: &str) -> io::Result<jterm_core::agent_workspace::WorkspaceMission> {
    jterm_core::agent_workspace::WorkspaceClient::read_existing_mission(state, id)
        .map_err(|_| failure("saved_mission_unavailable"))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum PendingTransfer {
    Import,
    Export,
    Revoke,
}

fn transfer_event(
    pending: &mut Option<PendingTransfer>,
    status: &str,
    code: Option<String>,
) -> Option<Value> {
    let status = match status {
        "exported" if *pending == Some(PendingTransfer::Export) => {
            *pending = None;
            if let Some(code) = code.filter(|value| valid_conversation_transfer_code(value)) {
                return Some(
                    json!({"type":"conversation_transfer","status":"exported","code":code}),
                );
            }
            "transfer_unavailable"
        }
        "imported" if *pending == Some(PendingTransfer::Import) => "imported",
        "revoked" if *pending == Some(PendingTransfer::Revoke) => "revoked",
        "moved" => "moved",
        "exported" | "imported" | "revoked" => return None,
        _ if pending.is_none() => return None,
        "transfer_busy" => "transfer_busy",
        "transfer_destination_has_history" => "transfer_destination_has_history",
        "transfer_no_conversation" => "transfer_no_conversation",
        _ => "transfer_unavailable",
    };
    *pending = None;
    Some(json!({"type":"conversation_transfer","status":status}))
}

fn drain(
    client: &mut Client,
    context: &ContextRef,
    active: &mut Option<String>,
    transfer: &mut Option<PendingTransfer>,
) -> io::Result<Vec<Value>> {
    let mut events = Vec::new();
    for reply in client.poll()? {
        let value = match reply {
            Reply::Dialogue {
                context: c,
                turn_id,
                status,
                reply,
            } if c == *context && active.as_ref() == Some(&turn_id) => {
                let pending = matches!(status.as_str(), "generating" | "waiting_provider")
                    || status.starts_with("using_tool");
                if !pending {
                    *active = None;
                }
                let status = if pending {
                    "pending"
                } else if matches!(status.as_str(), "generated" | "offline") {
                    "complete"
                } else if matches!(status.as_str(), "cancelled" | "provider_Cancelled") {
                    "cancelled"
                } else {
                    "unavailable"
                };
                Some(
                    json!({"type":"dialogue","turn_id":turn_id,"status":status,"reply":reply.filter(|_| status == "complete")}),
                )
            }
            Reply::DialogueProgress {
                context: c,
                turn_id,
                ..
            } if c == *context && active.as_ref() == Some(&turn_id) => {
                Some(json!({"type":"dialogue_progress","turn_id":turn_id,"status":"pending"}))
            }
            Reply::ConversationContext {
                context: c, paused, ..
            } if c == *context => Some(json!({"type":"conversation_context","paused":paused})),
            Reply::ConversationTransfer {
                context: c,
                status,
                code,
            } if c == *context => transfer_event(transfer, &status, code),
            Reply::DialogueHistory {
                context: c,
                status,
                entries,
                next_before,
                ..
            } if c == *context => {
                let entries: Vec<_> = entries.into_iter().map(|entry| json!({"turn_id":entry.turn_id,"input":entry.input,"reply":entry.reply,"text":entry.text,"interrupted":entry.interrupted,"finished":entry.finished})).collect();
                Some(
                    json!({"type":"dialogue_history","status":if status == "ok" { "ok" } else { "unavailable" },"entries":entries,"next_before":next_before}),
                )
            }
            Reply::OperationError { .. } => {
                Some(json!({"type":"operation_error","status":"unavailable"}))
            }
            Reply::DialogueHistoryWithdrawn { .. } => return Err(failure("observation_withdrawn")),
            Reply::Rejected { .. } => return Err(failure("coordinator_rejected")),
            _ => None,
        };
        if let Some(value) = value {
            events.push(value);
        }
    }
    Ok(events)
}
fn serve(state: PathBuf, id: String) -> io::Result<()> {
    if !state.is_absolute() || std::fs::canonicalize(&state)? != state {
        return Err(failure("invalid_state_directory"));
    }
    let uuid = id
        .strip_prefix("mission:")
        .and_then(|s| uuid::Uuid::parse_str(s).ok())
        .ok_or_else(|| failure("invalid_mission"))?;
    if id != format!("mission:{uuid}") {
        return Err(failure("invalid_mission"));
    }
    let saved = mission(&state, &id)?;
    let host_id = format!("aether-browser-{}", uuid::Uuid::new_v4());
    let context = ContextRef {
        host_id: host_id.clone(),
        pane_id: "browser-eva".into(),
        task_id: None,
        project_id: Some(id.clone()),
        revision: saved.revision,
    };
    let host = Host {
        id: host_id,
        incarnation: 1,
        surface_id: "browser-eva".into(),
        retirement: RetirementCapability::None,
    };
    let socket = std::env::var_os("EVA_COMPANION_SOCKET")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(std::env::var_os("XDG_RUNTIME_DIR").unwrap_or_default())
                .join("jcompanion/eva.sock")
        });
    if !socket.is_absolute() {
        return Err(failure("invalid_coordinator_socket"));
    }
    let session =
        std::env::var("XDG_SESSION_ID").map_err(|_| failure("desktop_session_required"))?;
    if session.is_empty() {
        return Err(failure("desktop_session_required"));
    }
    let mut client =
        Client::connect_with_features(socket, session, host.clone(), FEATURES.to_vec())?;
    let deadline = Instant::now() + Duration::from_secs(6);
    let mut requested_nonce = None;
    let mut admission = None;
    while Instant::now() < deadline && admission.is_none() {
        for reply in client.poll()? {
            match reply {
                Reply::HostAccepted {
                    features: accepted,
                    connection_nonce,
                    ..
                } if requested_nonce.is_none() && FEATURES.iter().all(|f| accepted.contains(f)) => {
                    client.send(Request::ActivateHost {
                        connection_nonce: connection_nonce.clone(),
                    })?;
                    requested_nonce = Some(connection_nonce);
                }
                Reply::HostActivated {
                    connection_nonce,
                    host_id,
                    incarnation,
                    surface_id,
                    admission_epoch,
                } if requested_nonce.as_ref() == Some(&connection_nonce)
                    && host_id == host.id
                    && incarnation == host.incarnation
                    && surface_id == host.surface_id
                    && admission_epoch > 0 =>
                {
                    admission = Some((connection_nonce, admission_epoch));
                }
                Reply::Rejected { .. } => return Err(failure("coordinator_admission_rejected")),
                _ => {}
            }
        }
        if admission.is_none() {
            std::thread::sleep(Duration::from_millis(10));
        }
    }
    let (connection_nonce, admission_epoch) =
        admission.ok_or_else(|| failure("coordinator_admission_timeout"))?;
    if mission(&state, &id)? != saved {
        return Err(failure("mission_changed"));
    }
    client.send(Request::HostMetadata {
        connection_nonce,
        admission_epoch,
        metadata: HostMetadata::ContextObserved {
            context: context.clone(),
        },
    })?;
    let mut output = io::stdout().lock();
    emit(
        &mut output,
        &json!({"schema":"jterm-workspace-eva/v1","kind":"attached","conversation":{"mission_id":id,"revision":saved.revision.to_string()}}),
    )?;
    let mut input = io::stdin().lock();
    let mut active = None;
    let mut transfer = None;
    let mut request_id = 0u64;
    let mut pipe_request_id = 0u64;
    loop {
        let mut line = Vec::new();
        // Take bounds allocation even for an adversarial private pipe peer.
        let n = input
            .by_ref()
            .take((MAX_INPUT + 1) as u64)
            .read_until(b'\n', &mut line)?;
        if n == 0 {
            break;
        }
        let mut envelope: Value =
            serde_json::from_slice(&line).map_err(|_| failure("invalid_request"))?;
        let incoming = envelope
            .as_object_mut()
            .and_then(|o| o.remove("request_id"))
            .and_then(|v| v.as_u64())
            .filter(|n| *n > pipe_request_id && *n <= 9_007_199_254_740_991)
            .ok_or_else(|| failure("invalid_request_id"))?;
        pipe_request_id = incoming;
        let operation = parse(&serde_json::to_vec(&envelope)?).map_err(failure)?;
        if mission(&state, &id)? != saved {
            return Err(failure("mission_changed"));
        }
        let mut events = drain(&mut client, &context, &mut active, &mut transfer)?;
        let detach = matches!(operation, Operation::Detach);
        match operation {
            Operation::Ask { text } => {
                if active.is_some() || transfer.is_some() {
                    return Err(failure("conversation_already_busy"));
                }
                let turn_id = format!("browser-{}", uuid::Uuid::new_v4());
                client.send(Request::DialogueStart {
                    turn_id: turn_id.clone(),
                    context: context.clone(),
                    text,
                    approved_selection: None,
                })?;
                active = Some(turn_id);
            }
            Operation::Cancel | Operation::Detach => {
                if let Some(turn_id) = active.as_ref() {
                    client.send(Request::DialogueCancel {
                        turn_id: turn_id.clone(),
                    })?;
                }
            }
            Operation::History { before } => {
                request_id = request_id
                    .checked_add(1)
                    .ok_or_else(|| failure("request_exhausted"))?;
                client.send(Request::DialogueHistory {
                    request_id,
                    context: context.clone(),
                    scope: history::SCOPES[0],
                    before,
                })?;
            }
            Operation::Import { code } => {
                if active.is_some() || transfer.is_some() {
                    return Err(failure("conversation_already_busy"));
                }
                client.send(Request::ConversationTransferImport {
                    context: context.clone(),
                    code,
                })?;
                transfer = Some(PendingTransfer::Import);
            }
            Operation::Export => {
                if active.is_some() || transfer.is_some() {
                    return Err(failure("conversation_already_busy"));
                }
                client.send(Request::ConversationTransferExport {
                    context: context.clone(),
                })?;
                transfer = Some(PendingTransfer::Export);
            }
            Operation::RevokeTransfer => {
                if transfer.is_some() {
                    return Err(failure("conversation_already_busy"));
                }
                client.send(Request::ConversationTransferRevoke {
                    context: context.clone(),
                })?;
                transfer = Some(PendingTransfer::Revoke);
            }
            Operation::Poll => {}
        }
        std::thread::sleep(Duration::from_millis(20));
        events.extend(drain(&mut client, &context, &mut active, &mut transfer)?);
        if mission(&state, &id)? != saved {
            return Err(failure("mission_changed"));
        }
        let result = if detach {
            json!({"kind":"receipt"})
        } else {
            json!({"kind":"snapshot","events":events})
        };
        emit(
            &mut output,
            &json!({"schema":"jterm-workspace-eva/v1","request_id":incoming,"result":result}),
        )?;
        if detach {
            break;
        }
    }
    if let Some(turn_id) = active {
        let _ = client.send(Request::DialogueCancel { turn_id });
    }
    Ok(())
}
pub fn run_if_requested() -> Option<i32> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    if args.first().map(|s| s.as_os_str()) != Some(std::ffi::OsStr::new("--browser-eva-rpc")) {
        return None;
    }
    let result = if args.len() == 3 {
        args[2]
            .to_str()
            .ok_or_else(|| failure("invalid_mission"))
            .and_then(|id| serve(PathBuf::from(&args[1]), id.into()))
    } else {
        Err(failure(
            "usage: --browser-eva-rpc ABSOLUTE_STATE_DIR MISSION_ID",
        ))
    };
    Some(match result {
        Ok(()) => 0,
        Err(_) => {
            eprintln!("aether browser Eva: adapter unavailable; connection closed");
            1
        }
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn browser_features_form_an_admissible_ordered_set() {
        assert!(companion_host::valid_host_features(FEATURES));
    }
    #[test]
    fn narrow_operations_reject_authority_and_credential_fields() {
        assert!(parse(br#"{"operation":"poll","context":{}}"#).is_err());
        assert!(parse(br#"{"operation":"ask","text":"hello","provider":"cloud"}"#).is_err());
        assert!(parse(br#"{"operation":"import","code":"ABC"}"#).is_err());
        assert!(parse(br#"{"operation":"ask","text":"\u001b[31m"}"#).is_err());
        assert!(parse(br#"{"operation":"history","before":null}"#).is_ok());
        assert!(parse(br#"{"operation":"history","before":"arbitrary"}"#).is_err());
        assert!(parse(br#"{"operation":"history","before":"0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"}"#).is_ok());
        assert!(
            parse(br#"{"operation":"import","code":"0123456789abcdef0123456789abcdef"}"#).is_ok()
        );
        assert!(parse(br#"{"operation":"export","project_id":"mission:other"}"#).is_err());
        assert!(parse(
            br#"{"operation":"revoke_transfer","code":"0123456789abcdef0123456789abcdef"}"#
        )
        .is_err());
        assert!(matches!(
            parse(br#"{"operation":"export"}"#),
            Ok(Operation::Export)
        ));
        assert!(matches!(
            parse(br#"{"operation":"revoke_transfer"}"#),
            Ok(Operation::RevokeTransfer)
        ));
    }

    #[test]
    fn transfer_codes_are_exposed_only_for_the_matching_explicit_export() {
        const CODE: &str = "0123456789abcdef0123456789abcdef";
        let mut transfer = Some(PendingTransfer::Import);
        assert!(transfer_event(&mut transfer, "exported", Some(CODE.into())).is_none());
        assert_eq!(
            transfer_event(&mut transfer, "imported", Some(CODE.into())).unwrap(),
            json!({"type":"conversation_transfer","status":"imported"})
        );
        transfer = Some(PendingTransfer::Export);
        assert_eq!(
            transfer_event(&mut transfer, "exported", Some(CODE.into())).unwrap(),
            json!({"type":"conversation_transfer","status":"exported","code":CODE})
        );
        assert!(transfer_event(&mut transfer, "exported", Some(CODE.into())).is_none());
        transfer = Some(PendingTransfer::Export);
        assert_eq!(
            transfer_event(&mut transfer, "exported", Some(CODE.to_uppercase())).unwrap(),
            json!({"type":"conversation_transfer","status":"transfer_unavailable"})
        );
        transfer = Some(PendingTransfer::Revoke);
        assert_eq!(
            transfer_event(&mut transfer, "revoked", Some(CODE.into())).unwrap(),
            json!({"type":"conversation_transfer","status":"revoked"})
        );
    }
}
