use crate::local_sessions::LocalSessions;
use jterm_core::{
    ai::{AiCancellationToken, AiClient},
    command_correction::{
        self as engine, Candidate, CompletionFacts, ContextSharing, CorrectionCandidate,
        CorrectionPolicy, HelperStrategy, LocalEvidence, Original,
    },
};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Instant,
};
use tauri_terminal_frame_bridge::{
    live::{BlockSelection, RetainedBlock},
    protocol_v4::Counter,
    semantic::Attachment,
};
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct Corrections {
    enabled: bool,
    share: bool,
    policy: Uuid,
    job: Option<(Uuid, AiCancellationToken)>,
    proposal: Option<Proposal>,
}

struct Source {
    owner: Attachment,
    selection: BlockSelection,
    block: RetainedBlock,
    prompt: Counter,
    observed: Option<PathBuf>,
}

struct Proposal {
    id: Uuid,
    source: Source,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CorrectionReview {
    id: Uuid,
    command: String,
    title: String,
    message: String,
    evidence: String,
    risk: Option<String>,
}

impl Corrections {
    fn configure(&mut self, enabled: bool, share: bool) {
        self.enabled = enabled;
        self.share = enabled && share;
        self.policy = Uuid::new_v4();
        self.proposal = None;
        if let Some((_, cancellation)) = &self.job {
            cancellation.cancel();
        }
    }

    fn begin(&mut self) -> Result<(Uuid, Uuid, AiCancellationToken, bool), String> {
        if !self.enabled {
            return Err("Enable command corrections before requesting a suggestion.".into());
        }
        if self.job.is_some() {
            return Err("A correction is already being resolved. Wait for it to finish.".into());
        }
        let id = Uuid::new_v4();
        let cancellation = AiCancellationToken::new();
        self.proposal = None;
        self.job = Some((id, cancellation.clone()));
        Ok((id, self.policy, cancellation, self.share))
    }
}

#[tauri::command]
pub(crate) async fn configure_command_corrections<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    enabled: bool,
    share: bool,
    state: tauri::State<'_, Arc<Mutex<Corrections>>>,
) -> Result<(), String> {
    crate::require_terminal_window(&window)?;
    crate::run_bridge(state.inner().clone(), move |state| {
        state.configure(enabled, share);
        Ok(())
    })
    .await
}

fn policy(source: &Source, share: bool) -> CorrectionPolicy {
    let evidence = if source.block.cwd.as_deref().map(std::path::Path::new)
        == source.observed.as_deref()
        && source.observed.is_some()
    {
        LocalEvidence::SameNamespace {
            search_path: std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default())
                .collect(),
            helpers: HelperStrategy::FixedCandidates,
        }
    } else {
        LocalEvidence::Unavailable
    };
    CorrectionPolicy::new(
        evidence,
        if share {
            ContextSharing::Consented
        } else {
            ContextSharing::Withheld
        },
        "aether-command-correction",
    )
}

fn resolve(
    source: &Source,
    share: bool,
    cancellation: &AiCancellationToken,
) -> Result<Option<CorrectionCandidate>, String> {
    let output = source
        .block
        .captured_output()
        .ok_or("This failed command has no complete captured text output.")?;
    let request = engine::should_start(
        true,
        CompletionFacts {
            command: source.block.command.clone(),
            exit_code: source.block.exit,
            output,
            cwd: source.block.cwd.clone(),
            remote: false,
            agent_issued: false,
            trusted_completion: source.block.provenance == "shell_reported",
        },
    )
    .ok_or("No supported command failure was identified in the selected output.")?;
    let policy = policy(source, share);
    let deadline = Instant::now() + engine::CORRECTION_REQUEST_TIMEOUT;
    // Provider configuration is read only after explicit context-sharing
    // consent. The shared resolver always tries local evidence before AI.
    let client = share.then(AiClient::from_env).and_then(Result::ok);
    engine::resolve_correction_blocking(&policy, &request, client.as_ref(), cancellation, deadline)
}

#[tauri::command]
pub(crate) async fn request_command_correction<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    selection: BlockSelection,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    state: tauri::State<'_, Arc<Mutex<Corrections>>>,
) -> Result<Option<CorrectionReview>, String> {
    crate::require_terminal_window(&window)?;
    let source_owner = owner.clone();
    let source = crate::run_attached(sessions.inner().clone(), owner, move |bridge, epoch| {
        let (block, prompt) = bridge.correction_block(epoch, &selection)?;
        Ok(Source {
            owner: source_owner,
            selection,
            block,
            prompt,
            observed: bridge.observed_shell_directory(epoch)?,
        })
    })
    .await?;
    let shared = state.inner().clone();
    let (id, policy_id, cancellation, share) =
        crate::run_bridge(shared.clone(), |state| state.begin()).await?;
    let resolved = tauri::async_runtime::spawn_blocking(move || {
        let result = resolve(&source, share, &cancellation);
        (source, result)
    })
    .await;
    crate::run_bridge(shared, move |state| {
        if state.job.as_ref().map(|(job, _)| *job) != Some(id) {
            return Err("The correction request expired.".into());
        }
        state.job = None;
        if state.policy != policy_id || !state.enabled {
            return Err(
                "Command correction preferences changed. Request a fresh suggestion.".into(),
            );
        }
        let (source, result) = resolved.map_err(|_| "The command correction worker stopped.")?;
        let Some(candidate) = result? else {
            return Ok(None);
        };
        let review = CorrectionReview {
            id,
            command: candidate.command().into(),
            title: candidate.display_title().into(),
            message: candidate.display_message().into(),
            evidence: candidate.evidence().label().into(),
            risk: candidate.risk(candidate.command()).map(str::to_owned),
        };
        state.proposal = Some(Proposal { id, source });
        Ok(Some(review))
    })
    .await
}

#[tauri::command]
pub(crate) async fn insert_command_correction<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    id: Uuid,
    draft: String,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    state: tauri::State<'_, Arc<Mutex<Corrections>>>,
) -> Result<(), String> {
    crate::require_terminal_window(&window)?;
    let sessions = sessions.inner().clone();
    crate::run_bridge(state.inner().clone(), move |state| {
        if !state.enabled { return Err("Command corrections are disabled.".into()); }
        let proposal = state.proposal.as_ref().filter(|proposal| proposal.id == id && proposal.source.owner == owner)
            .ok_or("This correction belongs to an expired terminal review.")?;
        let source = &proposal.source;
        let draft = engine::validate_edited_command(&draft).map_err(|error| error.to_string())?;
        let draft = engine::validate_candidate(Original(&source.block.command), Candidate(&draft)).map_err(|error| error.to_string())?;
        sessions.lock().map_err(|_| "Terminal session unavailable.")?.input(&owner, |bridge, epoch| {
            let (block, prompt) = bridge.correction_block(epoch, &source.selection)?;
            if prompt != source.prompt || block.cwd != source.block.cwd { return Err("The original shell prompt changed. Request a fresh correction.".into()); }
            let directory = bridge.observed_shell_directory(epoch)?;
            if directory.is_none() || directory.as_deref() != source.block.cwd.as_deref().map(std::path::Path::new) { return Err("Return the local shell to the failed command's directory before inserting this correction.".into()); }
            bridge.insert_prompt_workflow(epoch, source.prompt, &draft)
        })?;
        state.proposal = None;
        Ok(())
    }).await
}

#[derive(Serialize)]
pub(crate) struct DraftReview {
    risk: Option<String>,
}

#[tauri::command]
pub(crate) async fn inspect_correction_draft<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    id: Uuid,
    draft: String,
    state: tauri::State<'_, Arc<Mutex<Corrections>>>,
) -> Result<DraftReview, String> {
    crate::require_terminal_window(&window)?;
    crate::run_bridge(state.inner().clone(), move |state| {
        let proposal = state
            .proposal
            .as_ref()
            .filter(|proposal| state.enabled && proposal.id == id && proposal.source.owner == owner)
            .ok_or("This correction review has expired.")?;
        let draft = engine::validate_edited_command(&draft).map_err(|error| error.to_string())?;
        engine::validate_candidate(Original(&proposal.source.block.command), Candidate(&draft))
            .map_err(|error| error.to_string())?;
        Ok(DraftReview {
            risk: jterm_core::agent::is_dangerous(&draft).map(str::to_owned),
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn source() -> Source {
        Source {
            owner: Attachment { session: "fixture".into(), epoch: 1, generation: 1 },
            selection: BlockSelection { sequence: "1".into(), revision: "a".repeat(64) },
            block: serde_json::from_value(serde_json::json!({
                "sequence":"1", "execution_id":"fixture", "command":"git statsu", "cwd":"/tmp", "exit":1,
                "provenance":"shell_reported", "revision":"a".repeat(64),
                "output":{"kind":"text","text":"git: 'statsu' is not a git command.\n\nThe most similar command is\n\tstatus"}
            })).unwrap(),
            prompt: Counter::new(1).unwrap(),
            observed: Some(PathBuf::from("/tmp")),
        }
    }
    #[test]
    fn target_output_can_be_reviewed_offline_for_an_earlier_directory() {
        let mut source = source();
        source.observed = Some(PathBuf::from("/elsewhere"));
        assert!(matches!(
            policy(&source, false).evidence(),
            LocalEvidence::Unavailable
        ));
        assert_eq!(
            policy(&source, false).context_sharing(),
            ContextSharing::Withheld
        );
        let candidate = resolve(&source, false, &AiCancellationToken::new())
            .unwrap()
            .unwrap();
        assert_eq!(candidate.command(), "git status");
        assert_eq!(
            candidate.evidence(),
            engine::CorrectionEvidence::TargetOutput
        );
    }
    #[test]
    fn opt_in_is_required_and_changed_preferences_cancel_pending_work() {
        let mut state = Corrections::default();
        assert!(state.begin().is_err());
        state.configure(true, false);
        let (_, policy_id, cancellation, share) = state.begin().unwrap();
        assert!(!share);
        assert!(state.begin().is_err());
        state.configure(false, true);
        assert!(cancellation.is_cancelled());
        assert_ne!(state.policy, policy_id);
        assert!(!state.share);
        assert!(state.proposal.is_none());
    }
}
