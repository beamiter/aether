use crate::{command_confirmation, local_sessions::LocalSessions};
use jterm_core::{
    ai::AiCancellationToken,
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
    live::{BlockSelection, LiveBridge, RetainedBlock},
    protocol_v4::Counter,
    semantic::Attachment,
};
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct Corrections {
    enabled: bool,
    share: Option<Uuid>,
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

impl Source {
    fn check(&self, bridge: &LiveBridge, epoch: u32) -> Result<(), String> {
        let (block, prompt) = bridge.correction_block(epoch, &self.selection)?;
        if prompt != self.prompt || block.cwd != self.block.cwd {
            return Err("The original shell prompt changed. Request a fresh correction.".into());
        }
        let directory = bridge.observed_shell_directory(epoch)?;
        if directory.is_none()
            || directory.as_deref() != self.block.cwd.as_deref().map(std::path::Path::new)
        {
            return Err(
                "Return to the failed command's directory before using this correction.".into(),
            );
        }
        Ok(())
    }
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
    fn validated(
        &self,
        owner: &Attachment,
        id: Uuid,
        draft: &str,
    ) -> Result<(&Source, String), String> {
        let proposal = self
            .proposal
            .as_ref()
            .filter(|item| self.enabled && item.id == id && &item.source.owner == owner)
            .ok_or("This correction belongs to an expired terminal review.")?;
        let source = &proposal.source;
        let draft = engine::validate_edited_command(draft).map_err(|error| error.to_string())?;
        let line = engine::validate_candidate(Original(&source.block.command), Candidate(&draft))
            .map_err(|error| error.to_string())?;
        Ok((source, line))
    }

    fn configure(&mut self, enabled: bool, share: Option<Uuid>) {
        self.enabled = enabled;
        self.share = share.filter(|_| enabled);
        self.policy = Uuid::new_v4();
        self.proposal = None;
        if let Some((_, cancellation)) = &self.job {
            cancellation.cancel();
        }
    }

    fn begin(&mut self) -> Result<(Uuid, Uuid, AiCancellationToken, Option<Uuid>), String> {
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
    provider_version: Option<Uuid>,
    state: tauri::State<'_, Arc<Mutex<Corrections>>>,
) -> Result<crate::ai_settings::Target, String> {
    crate::require_terminal_window(&window)?;
    if enabled && crate::cli::launch_options().safe_mode {
        return Err("Command corrections are disabled in safe mode.".into());
    }
    crate::run_bridge(state.inner().clone(), move |state| {
        let target = crate::ai_settings::target();
        let consent = enabled
            && share
            && target.provider.is_some()
            && provider_version == Some(target.provider_version);
        state.configure(enabled, consent.then_some(target.provider_version));
        if enabled && share && !consent {
            return Err("Review the selected AI provider before sharing this command.".into());
        }
        Ok(target)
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
    share: Option<Uuid>,
    cancellation: &AiCancellationToken,
) -> Result<Option<CorrectionCandidate>, String> {
    let output = source
        .block
        .captured_output()
        .filter(|_| !source.block.output_truncated())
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
    let policy = policy(source, share.is_some());
    let deadline = Instant::now() + engine::CORRECTION_REQUEST_TIMEOUT;
    // Provider configuration is read only after explicit context-sharing
    // consent. The shared resolver always tries local evidence before AI.
    let client = share.and_then(|version| crate::ai_settings::client(version).ok());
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
        let (source, draft) = state.validated(&owner, id, &draft)?;
        sessions
            .lock()
            .map_err(|_| "Terminal session unavailable.")?
            .input(&owner, |bridge, epoch| {
                source.check(bridge, epoch)?;
                bridge.insert_prompt_workflow(epoch, source.prompt, &draft)
            })?;
        state.proposal = None;
        Ok(())
    })
    .await
}

/// The renderer can request a review but cannot approve it. Both the
/// correction and the input revision are rechecked after the GTK response.
#[tauri::command]
pub(crate) async fn review_command_correction<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    id: Uuid,
    draft: String,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    state: tauri::State<'_, Arc<Mutex<Corrections>>>,
) -> Result<bool, String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Err("Command corrections are disabled in safe mode.".into());
    }
    let guard = command_confirmation::Guard::claim()?;
    let target = owner.clone();
    let terminals = sessions.inner().clone();
    let (line, sequence, prompt, revision) =
        crate::run_bridge(state.inner().clone(), move |state| {
            let (source, line) = state.validated(&target, id, &draft)?;
            jterm_core::agent::validate_command_text(&line).map_err(|error| error.to_string())?;
            let mut terminals = terminals
                .lock()
                .map_err(|_| "Terminal session unavailable.")?;
            let (prompt, revision) = terminals.agent_prompt(&target)?;
            terminals.attached(&target, |bridge, epoch| source.check(bridge, epoch))?;
            Ok((line, source.selection.sequence.clone(), prompt, revision))
        })
        .await?;
    let purpose = command_confirmation::Purpose::Correction(sequence);
    let Some(approval) =
        command_confirmation::ask(&guard, window, owner.epoch, purpose, line).await?
    else {
        return Ok(false);
    };
    let terminals = sessions.inner().clone();
    crate::run_bridge(state.inner().clone(), move |state| {
        let (source, checked) = state.validated(&owner, id, approval.line())?;
        if approval.line() != checked || source.prompt != prompt {
            return Err("The correction changed during review.".into());
        }
        terminals
            .lock()
            .map_err(|_| "Terminal session unavailable.")?
            .input(&owner, |bridge, epoch| {
                if bridge.agent_prompt(&owner)? != (prompt, revision) {
                    return Err("The shell input changed during review.".into());
                }
                source.check(bridge, epoch)?;
                bridge.submit_confirmed_line(&owner, prompt, revision, approval.line())
            })?;
        state.proposal = None;
        Ok(true)
    })
    .await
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
        let (_, draft) = state.validated(&owner, id, &draft)?;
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
        let candidate = resolve(&source, None, &AiCancellationToken::new())
            .unwrap()
            .unwrap();
        assert_eq!(candidate.command(), "git status");
        assert_eq!(
            candidate.evidence(),
            engine::CorrectionEvidence::TargetOutput
        );
    }
    #[test]
    fn both_delivery_paths_require_the_original_approval_scope_and_a_supported_edit() {
        let mut state = Corrections::default();
        state.configure(true, None);
        let id = Uuid::new_v4();
        let source = source();
        let owner = source.owner.clone();
        state.proposal = Some(Proposal { id, source });
        let (_, normalized) = state.validated(&owner, id, "git status ").unwrap();
        assert_eq!(normalized, "git status");
        assert!(state.validated(&owner, id, "git statsu").is_err());
        assert!(state.validated(&owner, id, "git status\npwd").is_err());
        assert!(state.validated(&owner, id, "git status && pwd").is_err());
        assert!(state
            .validated(&owner, Uuid::new_v4(), "git status")
            .is_err());
        let mut next = owner.clone();
        next.generation += 1;
        assert!(state.validated(&next, id, "git status").is_err());
        state.configure(true, Some(Uuid::new_v4()));
        assert!(state.validated(&owner, id, "git status").is_err());
    }

    #[test]
    fn opt_in_is_required_and_changed_preferences_cancel_pending_work() {
        let mut state = Corrections::default();
        assert!(state.begin().is_err());
        state.configure(true, None);
        let (_, policy_id, cancellation, share) = state.begin().unwrap();
        assert!(share.is_none());
        assert!(state.begin().is_err());
        state.configure(false, Some(Uuid::new_v4()));
        assert!(cancellation.is_cancelled());
        assert_ne!(state.policy, policy_id);
        assert!(state.share.is_none());
        assert!(state.proposal.is_none());
    }
}
