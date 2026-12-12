//! One in-memory task bound to one exact local shell attachment. The provider
//! worker receives a conversation and a cancellation token, never a PTY handle.
use crate::local_sessions::LocalSessions;
use jterm_core::{
    agent::{
        is_dangerous, validate_command_text, AgentSession, AgentState, ModelRequestToken,
        ProposalId, ProposalStatus, Turn,
    },
    ai::{self, AiCancellationToken, AiClient, Provider},
};
use serde::{Deserialize, Serialize};
use std::sync::{mpsc, Arc, Mutex};
use tauri_terminal_frame_bridge::{protocol_v4::Counter, semantic::Attachment};
use uuid::Uuid;

const STALE: &str = "This Shell Agent task changed. Reopen it to review the latest proposal.";
const PROVIDER: &str = "Configure AETHER_AI_PROVIDER before asking Shell Agent.";
const PROMPT_CHANGED: &str =
    "The original prompt changed. Copy the command or request a new proposal.";

#[derive(Default)]
pub(crate) struct ShellAgent {
    task: Option<Task>,
}

struct Task {
    id: Uuid,
    version: u32,
    owner: Attachment,
    prompt: Option<(Counter, u64)>,
    session: AgentSession,
    job: Option<Job>,
}

struct Job {
    token: ModelRequestToken,
    cancel: AiCancellationToken,
    result: mpsc::Receiver<Result<String, &'static str>>,
}

impl Drop for Job {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

#[derive(Deserialize)]
pub(crate) struct Request {
    task: Option<Uuid>,
    version: Option<u32>,
    #[serde(flatten)]
    action: Action,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Action {
    Open,
    Send { text: String },
    Refresh,
    Retry,
    Stop,
    Reset,
    Discard,
    Reject { feedback: String },
    Inspect { draft: String },
    Insert { draft: String },
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Reply {
    View(View),
    Inspection { risk: Option<&'static str> },
    Discarded,
}

#[derive(Serialize)]
pub(crate) struct View {
    task: Uuid,
    version: u32,
    phase: &'static str,
    used: u32,
    limit: u32,
    provider: Option<&'static str>,
    retry: bool,
    turns: Vec<Entry>,
    proposal: Option<Proposal>,
    message: Option<&'static str>,
}

#[derive(Serialize)]
struct Entry {
    role: &'static str,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<&'static str>,
}

#[derive(Serialize)]
struct Proposal {
    command: String,
    risk: Option<&'static str>,
    stale: bool,
}

// Never implicitly select a provider based on unrelated credentials. Only the
// three explicit request actions below construct a client or read a key file.
fn provider() -> Option<&'static str> {
    let name = std::env::var("AETHER_AI_PROVIDER").ok()?;
    Some(name.trim().parse::<Provider>().ok()?.display_name())
}

fn turn_limit() -> u32 {
    std::env::var("AETHER_AGENT_MAX_TURNS")
        .ok()
        .and_then(|value| value.parse::<u32>().ok())
        .unwrap_or(20)
        .clamp(1, 100)
}

fn check_draft(text: &str) -> Result<(), String> {
    validate_command_text(text)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

impl Task {
    fn new(owner: Attachment, prompt: (Counter, u64)) -> Self {
        Self {
            id: Uuid::new_v4(),
            version: 0,
            owner,
            prompt: Some(prompt),
            session: AgentSession::new(turn_limit()),
            job: None,
        }
    }

    fn proposal(&self) -> Result<(ProposalId, &str), String> {
        let AgentState::AwaitingApproval { proposal_id } = self.session.state() else {
            return Err(STALE.into());
        };
        match self.session.transcript().last() {
            Some(Turn::AssistantProposed {
                id,
                command,
                status: ProposalStatus::Pending,
            }) if *id == proposal_id => Ok((*id, command)),
            _ => Err(STALE.into()),
        }
    }

    fn view(&self) -> Reply {
        let phase = match self.session.state() {
            AgentState::Ready => "ready",
            AgentState::AwaitingModel => "pending",
            AgentState::AwaitingApproval { .. } => "review",
            AgentState::Completed if self.session.can_continue_after_completion() => "completed",
            _ => "limit",
        };
        let turns = self
            .session
            .transcript()
            .iter()
            .filter_map(|turn| {
                let (role, text, status) = match turn {
                    Turn::User(text) => ("user", text, None),
                    Turn::AssistantSay(text) => ("assistant", text, None),
                    Turn::AssistantProposed {
                        command, status, ..
                    } => (
                        "command",
                        command,
                        Some(match status {
                            ProposalStatus::Pending => "pending",
                            ProposalStatus::Rejected => "rejected",
                            ProposalStatus::ManualReview => "inserted",
                            ProposalStatus::Approved => return None,
                        }),
                    ),
                    Turn::ProtocolError(text) => ("error", text, None),
                    Turn::AssistantThought(_) | Turn::Observation { .. } => return None,
                };
                Some(Entry {
                    role,
                    text: text.clone(),
                    status,
                })
            })
            .collect();
        let proposal = self.proposal().ok().map(|(_, command)| Proposal {
            risk: is_dangerous(command),
            command: command.to_owned(),
            stale: self.prompt.is_none(),
        });
        let message = (proposal.is_some() && self.prompt.is_none()).then_some(PROMPT_CHANGED);
        Reply::View(View {
            task: self.id,
            version: self.version,
            phase,
            used: self.session.turns_used(),
            limit: self.session.max_turns(),
            provider: provider(),
            retry: self.session.can_retry_model(),
            turns,
            proposal,
            message,
        })
    }

    fn start(&mut self, action: Action, prompt: (Counter, u64)) -> Result<(), String> {
        if self.job.is_some() {
            return Err("A Shell Agent request is already in progress.".into());
        }
        provider().ok_or(PROVIDER)?;
        let client = AiClient::from_env()
            .map_err(|_| "Check the configured AI provider, model and credentials.")?;
        match action {
            Action::Send { text } => {
                if text.trim().is_empty() || text.len() > 16 * 1024 {
                    return Err("Enter a question of at most 16 KiB.".into());
                }
                if self.session.can_continue_after_completion() {
                    self.session
                        .continue_after_completion()
                        .map_err(|e| e.to_string())?;
                }
                self.session.submit_user(text)
            }
            Action::Reject { feedback } => {
                let (id, _) = self.proposal()?;
                if feedback.trim().is_empty() {
                    self.session.reject(id)
                } else {
                    self.session.reject_with_feedback(id, feedback)
                }
            }
            Action::Retry => self.session.retry_model(),
            _ => return Err(STALE.into()),
        }
        .map_err(|e| e.to_string())?;
        self.prompt = Some(prompt);
        self.version += 1;
        // Rejecting the final turn may exhaust the task without another call.
        let Some(token) = self.session.model_request_token() else {
            return Ok(());
        };
        let prompt = self.session.build_user_prompt();
        let cancel = AiCancellationToken::new();
        let cancellation = cancel.clone();
        let (sender, result) = mpsc::channel();
        tauri::async_runtime::spawn_blocking(move || {
            let system = ai::build_agent_system_prompt() + "\nThe user runs commands manually. No output is shared automatically. Ask the user for any needed results.";
            let reply = client
                .send_turns_blocking_cancellable(
                    Some(&system),
                    &[ai::Turn {
                        role: ai::Role::User,
                        text: prompt,
                    }],
                    &cancellation,
                )
                .map_err(|_| {
                    "The provider request failed. Check your connection and provider settings."
                });
            let _ = sender.send(reply);
        });
        self.job = Some(Job {
            token,
            cancel,
            result,
        });
        Ok(())
    }

    fn finish(&mut self, stop: bool) {
        let Some(job) = &self.job else { return };
        let outcome = if stop {
            Err("Request stopped.")
        } else {
            match job.result.try_recv() {
                Ok(result) => result,
                Err(mpsc::TryRecvError::Empty) => return,
                Err(mpsc::TryRecvError::Disconnected) => Err("The provider worker stopped."),
            }
        };
        // The shared session records malformed replies as retryable protocol
        // errors. Never turn unparsed provider output into a command.
        match outcome {
            Ok(raw) => {
                let _ = self.session.accept_model_reply_for(&job.token, &raw);
            }
            Err(message) => {
                let _ = self.session.model_failed_for(&job.token, message);
            }
        }
        self.job = None;
        self.version += 1;
    }

    fn insert(&mut self, draft: &str, sessions: &mut LocalSessions) -> Result<(), String> {
        check_draft(draft)?;
        let (id, original) = self.proposal()?;
        let original = original.to_owned();
        let (prompt, revision) = self.prompt.ok_or(PROMPT_CHANGED)?;
        sessions.insert_agent_command(&self.owner, prompt, revision, draft)?;
        // Local edits may contain private values. Only the original suggestion
        // and its manual-review status belong to future provider requests.
        self.session
            .edit_for_manual_review(id, original)
            .map_err(|e| e.to_string())?;
        self.version += 1;
        Ok(())
    }
}

impl ShellAgent {
    pub(crate) fn retire(&mut self) {
        self.task = None;
    }

    fn handle(
        &mut self,
        owner: Attachment,
        request: Request,
        sessions: &Mutex<LocalSessions>,
    ) -> Result<Reply, String> {
        let Request {
            task,
            version,
            action,
        } = request;
        let lock = || sessions.lock().map_err(|_| "Local terminals unavailable.");
        let matches = self
            .task
            .as_ref()
            .is_some_and(|t| t.owner == owner && task == Some(t.id));
        if matches!(action, Action::Discard) {
            if matches {
                self.retire();
            }
            return Ok(Reply::Discarded);
        }
        if matches!(action, Action::Open) {
            let prompt = lock()?.agent_prompt(&owner)?;
            if self.task.as_ref().is_none_or(|task| task.owner != owner) {
                self.task = Some(Task::new(owner, prompt));
            }
            let current = self.task.as_mut().unwrap();
            // Reopening never rebinds an old proposal to a fresh prompt.
            if current.prompt != Some(prompt) {
                current.prompt = None;
            }
            current.finish(false);
            return Ok(current.view());
        }
        let current = self.task.as_mut().filter(|_| matches).ok_or(STALE)?;
        if version != Some(current.version) {
            // A refresh may have completed while Stop was in flight. Return
            // the current state without cancelling a later request.
            if matches!(action, Action::Stop | Action::Refresh)
                && version.is_some_and(|seen| seen < current.version)
            {
                return Ok(current.view());
            }
            return Err(STALE.into());
        }
        match action {
            Action::Refresh => current.finish(false),
            Action::Stop => current.finish(true),
            Action::Reset => *current = Task::new(owner, lock()?.agent_prompt(&current.owner)?),
            Action::Send { .. } | Action::Reject { .. } | Action::Retry => {
                let prompt = lock()?.agent_prompt(&owner)?;
                current.start(action, prompt)?;
            }
            Action::Inspect { draft } => {
                current.proposal()?;
                check_draft(&draft)?;
                // Editing and copying remain available even if the original
                // prompt changed. Only insertion requires that exact prompt.
                return Ok(Reply::Inspection {
                    risk: is_dangerous(&draft),
                });
            }
            Action::Insert { draft } => current.insert(&draft, &mut *lock()?)?,
            Action::Discard | Action::Open => unreachable!(),
        }
        Ok(current.view())
    }
}

#[tauri::command]
pub(crate) async fn shell_agent<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    action: Request,
    agent: tauri::State<'_, Arc<Mutex<ShellAgent>>>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<Reply, String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Err("Shell Agent is disabled in safe mode.".into());
    }
    let sessions = sessions.inner().clone();
    crate::run_bridge(agent.inner().clone(), move |agent| {
        agent.handle(owner, action, &sessions)
    })
    .await
}

#[cfg(test)]
mod tests;
