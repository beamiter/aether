//! The WebView projects a bounded work card. Host authority, current context,
//! selection consent and operation bindings remain in the native process.
use super::{ShellView, MAIN_SLOT};
use crate::{
    agent_workspace::{
        eva_packet,
        eva_projects::{FailedOutputMission, VerifiedProject},
        EvaMaterialIdentity, EvaMaterialProof, Workspace,
    },
    local_sessions::FailedCaptureRequest,
    require_terminal_window, LocalSessions,
};
use companion_host::{
    conversation_switch::ProjectConversationSwitch,
    plan_draft::{self, PlanDraft, PlanDraftView},
    plan_work_card as plans,
    provider::{CloudMode, ConnectionPhase, ModelRole},
    work_card::{self, ConversationTransferView, DialogueState, DialogueStatus},
    workspace_review, AgentHandoff, ContextRef, ConversationAction, HistorySource, MemoryChange,
    MemoryManagementEntry, MemoryManagementKind, MemoryReview, MemoryScope, Presence,
    ProactivityAction, ProactivityView, Reply, Request, SelectionEvidence, SharedHost, TaskStatus,
};
use jterm_core::agent_workspace::{review_archived_failure, ConversationId};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri::{Manager, WebviewWindow};
use tauri_terminal_frame_bridge::{
    live::BlockSelection, protocol_v4::Counter, semantic::Attachment,
};

#[path = "work_card_conversation.rs"]
mod conversation;
#[path = "work_card_failed_output.rs"]
mod failed_output;
#[path = "work_card_progress.rs"]
pub(super) mod progress;

const MAX_LINES: usize = 8;
const MAX_SELECTION_BYTES: usize = 4096;
const SELECTION_WINDOW: Duration = Duration::from_secs(60);
const MEMORY_SOURCE_WINDOW: Duration = Duration::from_secs(30 * 60);
const MEMORY_REVIEW_WAIT: Duration = Duration::from_secs(5);

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Selection {
    owner: Attachment,
    revision: Counter,
    anchor: usize,
    active: usize,
}

#[derive(Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum FailureReviewTarget {
    CommandBlock {
        owner: Attachment,
        selection: BlockSelection,
    },
    Execution {
        id: String,
    },
    Archived {
        reference: String,
    },
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Scope {
    Task,
    Project,
    Global,
}

impl Scope {
    fn resolve(self, context: &ContextRef) -> Result<MemoryScope, String> {
        match self {
            Self::Task => context.task_id.clone().map(MemoryScope::Task),
            Self::Project => context.project_id.clone().map(MemoryScope::Project),
            Self::Global => Some(MemoryScope::Global),
        }
        .ok_or_else(|| "Choose a memory scope available in this conversation.".into())
    }
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    Snapshot {},
    LocatePreviousOwner {},
    Presence {
        mode: PresenceMode,
    },
    Appearance {
        expected: SharedAppearance,
        skin: String,
        motion: String,
    },
    ReviewSelection {
        selection: Selection,
    },
    ReviewFailedCommand {},
    ReviewFailedOutput {
        scope_revision: u64,
        target: Option<FailureReviewTarget>,
    },
    DiscardSelection {},
    ReviewWorkspaceContext {
        scope_revision: u64,
        identity: EvaMaterialIdentity,
        revision: String,
    },
    SubmitWorkspaceContext {
        scope_revision: u64,
        packet_id: String,
        text: String,
    },
    CancelWorkspaceContext {
        scope_revision: u64,
        packet_id: String,
    },
    Plans {
        scope_revision: u64,
        action: plans::Action,
    },
    DraftPlan {
        scope_revision: u64,
        goal: String,
    },
    EditAndResend {
        id: String,
        scope: EditScope,
    },
    Send {
        text: String,
        share: Option<Share>,
        role: Option<ModelRole>,
        #[serde(default)]
        edit_scope: Option<EditScope>,
    },
    Cancel {},
    Displayed {
        id: String,
    },
    Conversation {
        action: ConversationAction,
    },
    ContinueOriginalConversation {
        scope_revision: u64,
    },
    StartProjectConversation {
        scope_revision: u64,
    },
    OriginalConversationUnavailable {
        scope_revision: u64,
    },
    Transfer {
        action: TransferAction,
    },
    Provider {
        action: ProviderAction,
    },
    Proactivity {
        action: ProactivityAction,
    },
    History {
        older: bool,
    },
    ListMemory {
        scope: Scope,
        older: bool,
    },
    OpenMemoryReportSource {
        scope_revision: u64,
        id: i64,
        entry_revision: String,
    },
    UseMemory {
        scopes: Vec<Scope>,
    },
    PauseMemory {
        paused: bool,
    },
    EditMemory {
        scope: Scope,
        id: Option<i64>,
        key: String,
        value: String,
        kind: Option<MemoryManagementKind>,
    },
    DeleteMemory {
        id: i64,
    },
    AssessMemory {
        scope_revision: u64,
        id: i64,
        assessment: String,
        half_life_days: String,
    },
    ReviewMemory {
        approve: bool,
    },
    Watch {},
    StopWatching {
        id: String,
    },
    ReviewProposal {
        id: String,
        approve: bool,
    },
    DismissNotice {
        id: String,
    },
    NoticeDisplayed {
        id: String,
    },
    HandoffOpened {
        id: String,
    },
    HandoffClosed {
        id: String,
    },
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PresenceMode {
    FollowMe,
    StayHere,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum TransferAction {
    Export {},
    Import { code: String },
    Revoke {},
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum ProviderAction {
    Inspect {},
    Mode { mode: CloudMode },
    Check { role: ModelRole, live: bool },
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Share {
    Once,
    Conversation,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct EditScope {
    scope_revision: u64,
    conversation_id: String,
}

enum SelectionOrigin {
    Terminal(Selection),
    FailedCommand { sequence: u64 },
}

struct SelectionReview {
    origin: SelectionOrigin,
    started: Instant,
    source: String,
    text: String,
    received: Option<SelectionEvidence>,
}

#[derive(Clone, PartialEq, Eq)]
enum WorkspaceReviewOrigin {
    Saved {
        identity: EvaMaterialIdentity,
        mission_revision: u64,
    },
    FailedOutput {
        mission_revision: u64,
        target: Option<FailureReviewTarget>,
    },
    ArchivedFailure {
        mission_revision: u64,
        reference: String,
        terminal: (Attachment, PathBuf),
    },
}

enum VerifiedMaterials {
    Saved(EvaMaterialProof),
    FailedOutput {
        mission: FailedOutputMission,
        target: Option<FailureReviewTarget>,
    },
    ArchivedFailure {
        mission_revision: u64,
        reference: String,
        terminal: (Attachment, PathBuf),
        packet: companion_host::WorkspaceContextPacket,
    },
}

struct WorkspaceReview {
    origin: WorkspaceReviewOrigin,
    review: workspace_review::Review,
}

#[derive(Clone, Serialize)]
struct Line {
    id: String,
    user: String,
    reply: Option<String>,
    reply_parts: Vec<DisplayPart>,
    status: &'static str,
    pending: bool,
    editable_failure: bool,
    #[serde(skip)]
    phase: DialogueState,
    #[serde(skip)]
    displayed: bool,
}

impl Line {
    fn set_status(&mut self, status: DialogueStatus) {
        self.status = status.text;
        self.pending = status.pending();
        self.phase = status.state;
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", content = "text", rename_all = "snake_case")]
enum DisplayPart {
    Text(String),
    Code(String),
}

#[derive(Serialize)]
struct Item {
    id: String,
    text: String,
}

#[derive(Serialize)]
struct ProposalItem {
    id: String,
    text: String,
    bound_to_plan: bool,
}

#[derive(Serialize)]
struct SelectionView {
    text: String,
    bytes: usize,
    source: &'static str,
}

#[derive(Serialize)]
struct HandoffView {
    id: String,
    title: String,
    goal: String,
}

#[derive(Serialize)]
struct MemoryView {
    id: i64,
    key: String,
    value: String,
    details: Vec<String>,
    kind: Option<MemoryManagementKind>,
    #[serde(skip_serializing_if = "Option::is_none")]
    report_source_revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    report_source: Option<plans::MemoryReportSourceView>,
}

#[derive(Serialize)]
struct ProviderView {
    summary: String,
    mode: CloudMode,
    modes: Vec<(CloudMode, &'static str)>,
    models: Vec<(ModelRole, String)>,
    connection_check: String,
    checking: bool,
    connection_test_label: Option<String>,
}

/// Only public display choices cross the WebView boundary. Compare
/// against the latest native view before sending a global preference.
#[derive(Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct SharedAppearance {
    skin: String,
    motion: String,
    quiet: bool,
    night: bool,
}

impl SharedAppearance {
    fn current(host: &SharedHost) -> Self {
        Self {
            skin: host.gate.skin().to_owned(),
            motion: host.gate.motion().to_owned(),
            quiet: host.gate.quiet(),
            night: host.gate.night(),
        }
    }

    fn change(
        &self,
        expected: &Self,
        skin: String,
        motion: String,
    ) -> Result<Option<Request>, String> {
        if self != expected {
            return Err("Eva's appearance changed in another window. Review it again.".into());
        }
        if !companion_host::atlas::Skin::ALL
            .iter()
            .any(|s| s.key() == skin)
            || !matches!(motion.as_str(), "full" | "calm" | "static")
        {
            return Err("Choose an available Eva skin and motion setting.".into());
        }
        if self.skin == skin && self.motion == motion {
            return Ok(None);
        }
        Ok(Some(Request::Appearance { skin, motion }))
    }
}

#[derive(Default, Serialize)]
pub struct View {
    available: bool,
    resident_status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    appearance: Option<SharedAppearance>,
    connected: bool,
    status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    owner_wait: Option<OwnerWaitView>,
    pane: Option<String>,
    scope_revision: Option<u64>,
    lines: Vec<Line>,
    selection: Option<SelectionView>,
    selection_pending: bool,
    failed_command_available: bool,
    failed_output_available: bool,
    workspace_context_supported: bool,
    workspace_review: Option<workspace_review::View>,
    workspace_status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    plan_draft: Option<PlanDraftView>,
    conversation_controls: bool,
    conversation_reset_available: bool,
    conversation_reset_pending: bool,
    conversation_id: Option<String>,
    project_conversation_choice: bool,
    project_conversation_pending: bool,
    project_conversation_status: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    project_conversation_target: Option<ConversationPane>,
    history_paused: bool,
    selection_granted: bool,
    history_sources: usize,
    history_turns: Vec<HistorySource>,
    history_compacted_turn_ids: Vec<String>,
    transfer_available: bool,
    transfer_status: &'static str,
    transfer_code: Option<String>,
    provider: Option<ProviderView>,
    proactivity: Option<ProactivityView>,
    history: String,
    history_more: bool,
    task_scope: bool,
    project_scope: bool,
    project_title: Option<String>,
    can_choose_project: bool,
    watching_available: bool,
    goals: Vec<Item>,
    proposals: Vec<ProposalItem>,
    notice: Option<Item>,
    proposal_status: String,
    memory_entries: Vec<MemoryView>,
    memory_status: String,
    memory_sources: Vec<Scope>,
    memory_sources_pending: bool,
    memory_more: bool,
    memory_paused: bool,
    memory_typed: bool,
    memory_review: Option<String>,
    plans: Option<plans::View>,
    handoff: Option<HandoffView>,
}

#[derive(Serialize)]
struct OwnerWaitView {
    status: &'static str,
    locator_available: bool,
    can_locate: bool,
    location: Option<String>,
}

#[derive(Serialize)]
struct ConversationPane {
    session: String,
    epoch: u32,
}

#[derive(Default)]
pub(super) struct Card {
    pub(super) resident_status: String,
    generation: (u64, u64),
    context: Option<ContextRef>,
    revision: u64,
    task: Option<(String, u64, TaskStatus)>,
    projects: BTreeMap<String, PaneProject>,
    lines: VecDeque<Line>,
    selection: Option<SelectionReview>,
    workspace_review: Option<WorkspaceReview>,
    workspace_status: Option<String>,
    workspace_turn: Option<String>,
    conversation: conversation::Conversation,
    project_conversation: ProjectConversationSwitch,
    project_return_revision: Option<u64>,
    history_paused: bool,
    selection_granted: bool,
    selection_grant_pending: Option<String>,
    history_sources: usize,
    history_turns: Vec<HistorySource>,
    history_compacted_turn_ids: Vec<String>,
    transfer: ConversationTransferView,
    memory_scope: Option<MemoryScope>,
    memory_entries: Vec<MemoryManagementEntry>,
    memory_next: Option<i64>,
    memory_review: Option<(MemoryReview, Option<MemoryManagementKind>)>,
    memory_change: Option<(MemoryChange, Option<MemoryManagementKind>)>,
    memory_status: String,
    memory_sources: Option<(Vec<Scope>, Instant)>,
    memory_sources_pending: Option<MemorySourceChange>,
    memory_paused: bool,
    plans: plans::PlanWorkCard,
    plan_draft: Option<PlanDraft>,
    handoff: Option<AgentHandoff>,
    handoff_opened: bool,
    handoff_saving: Option<String>,
}

struct PaneProject {
    project: Option<VerifiedProject>,
    // Previous work stays in its original daemon task scope.
    commands_before_switch: u64,
}

struct MemorySourceChange {
    context: ContextRef,
    scopes: Vec<Scope>,
    expires: Instant,
    deadline: Option<Instant>,
    replies_remaining: u8,
}

impl Card {
    fn accept_memory_review(
        &mut self,
        context: ContextRef,
        review: MemoryReview,
        kind: Option<MemoryManagementKind>,
    ) {
        if self.context.as_ref() == Some(&context)
            && self
                .memory_change
                .as_ref()
                .is_some_and(|(change, expected_kind)| {
                    change == &review.change && expected_kind == &kind
                })
        {
            self.memory_change = None;
            self.memory_review = Some((review, kind));
            self.memory_status = "Review the exact change before applying it.".into();
        }
    }

    pub(super) fn activity_status(&self) -> Option<&'static str> {
        self.context.as_ref()?;
        if let Some(status) = self.conversation.reset_status() {
            return Some(status);
        }
        let line = self.lines.back()?;
        match line.phase {
            DialogueState::Preparing
            | DialogueState::WaitingProvider
            | DialogueState::UsingTool
            | DialogueState::NeedsYou
            | DialogueState::Unavailable
            | DialogueState::Offline => Some(line.status),
            DialogueState::ReplyAvailable if !line.displayed => Some(line.status),
            _ => None,
        }
    }
    pub(super) fn work_card_deadline(&self) -> Option<Instant> {
        self.selection
            .as_ref()
            .map(|selection| selection.started + SELECTION_WINDOW)
            .into_iter()
            .chain(
                self.workspace_review
                    .as_ref()
                    .map(|pending| pending.review.deadline()),
            )
            .chain(self.memory_sources.as_ref().map(|(_, expires)| *expires))
            .chain(
                self.memory_sources_pending
                    .as_ref()
                    .and_then(|change| change.deadline),
            )
            .chain(self.conversation.deadline())
            .chain(self.project_conversation.return_deadline())
            .chain(self.plans.deadline())
            .min()
    }

    pub(super) fn update(&mut self, host: &mut SharedHost, shell: Option<&ShellView>) -> bool {
        let generation = (
            host.gate.admission_generation(),
            host.work_card_withdrawal_generation(),
        );
        let admission_changed = self.generation != generation;
        if admission_changed {
            self.generation = generation;
            self.context = None;
            self.task = None;
            self.clear_context(host);
            self.memory_sources_pending = None;
            host.inspect_provider();
        }
        if admission_changed || !host.gate.conversation_supported() {
            self.project_conversation.clear();
            self.project_return_revision = None;
        }
        if !host.gate.admits_work_card() {
            return admission_changed;
        }
        let now = Instant::now();
        let expired = self
            .work_card_deadline()
            .is_some_and(|deadline| deadline <= now);
        self.project_conversation.expire(now);
        let pane = shell.map_or("companion-card", |shell| shell.session.as_str());
        let same_pane = self
            .context
            .as_ref()
            .is_some_and(|known| known.pane_id == pane);
        let task = shell.and_then(|shell| self.observed_task(shell));
        let (project_id, task_id) = self.scope_ids(host.gate.host_id(), pane, task.as_ref());
        let changed = self.context.as_ref().is_none_or(|known| {
            known.pane_id != pane || known.task_id != task_id || known.project_id != project_id
        });
        if changed {
            self.clear_context(host);
            self.revision = self.revision.saturating_add(1);
            let context = ContextRef {
                pane_id: pane.into(),
                host_id: host.gate.host_id().into(),
                task_id: task_id.clone(),
                project_id,
                revision: self.revision,
            };
            host.send(Request::ContextObserved {
                context: context.clone(),
            });
            // Memory retrieval is separate from inspecting stored entries.
            if host.gate.conversation_supported() {
                // A tab switching readers may have no acknowledged frame yet.
                // The placeholder is never an eligible conversation origin.
                self.project_conversation
                    .observe_context(shell.map(|_| &context));
                host.send(Request::ConversationControl {
                    context: context.clone(),
                    action: ConversationAction::Inspect,
                });
            }
            self.context = Some(context);
        }
        if self.task != task {
            let observation_id = task_id.or_else(|| {
                // A project change may hide a running command. Its completion
                // still belongs to the daemon's original task binding.
                let (origin, previous, TaskStatus::Running) = self.task.as_ref()? else {
                    return None;
                };
                let (current, sequence, status) = task.as_ref()?;
                (origin == current && previous == sequence && *status != TaskStatus::Running).then(
                    || companion_host::host_scoped_task_id(host.gate.host_id(), origin, *previous),
                )
            });
            if let (Some(id), Some((_, _, status))) = (observation_id, task.as_ref()) {
                // Adopt running or newly observed outcomes. A completed block
                // already present when switching panes is just a baseline.
                if *status == TaskStatus::Running || same_pane {
                    host.send(Request::TaskObservation {
                        task_id: id,
                        context_revision: self.revision,
                        status: *status,
                    });
                }
            }
            self.task = task;
        }
        self.drain(host);
        if self.project_conversation.return_deadline().is_none() {
            self.project_return_revision = None;
        }
        if self.conversation.inspect_if_due(Instant::now()) {
            if let Some(context) = self.context.clone() {
                host.send(Request::ConversationControl {
                    context,
                    action: ConversationAction::Inspect,
                });
            }
        }
        admission_changed || changed || expired
    }

    fn observed_task(&self, shell: &ShellView) -> Option<(String, u64, TaskStatus)> {
        let pane = &shell.session;
        let latest = shell.completed.unwrap_or(0);
        if shell.running {
            return Some((pane.clone(), latest.checked_add(1)?, TaskStatus::Running));
        }
        let status = match (shell.exit, &self.task) {
            (Some(0), _) => TaskStatus::Succeeded,
            (Some(_), _) => TaskStatus::Failed,
            (None, Some((known_pane, seq, TaskStatus::Running)))
                if known_pane == pane && *seq > latest =>
            {
                return Some((pane.clone(), *seq, TaskStatus::Unknown));
            }
            _ => TaskStatus::Unknown,
        };
        (latest > 0).then(|| (pane.clone(), latest, status))
    }

    fn scope_ids(
        &self,
        host: &str,
        pane: &str,
        task: Option<&(String, u64, TaskStatus)>,
    ) -> (Option<String>, Option<String>) {
        let binding = self.projects.get(pane);
        let project_id = binding
            .and_then(|binding| binding.project.as_ref())
            .map(|project| project.id.clone());
        let task_id = task
            .filter(|(_, sequence, _)| {
                binding.is_none_or(|binding| sequence > &binding.commands_before_switch)
            })
            .map(|(_, sequence, _)| companion_host::host_scoped_task_id(host, pane, *sequence));
        (project_id, task_id)
    }

    fn clear_history_sources(&mut self) {
        self.history_sources = 0;
        self.history_turns.clear();
        self.history_compacted_turn_ids.clear();
    }

    fn discard_workspace_review(&mut self, host: &mut SharedHost) {
        if let Some(review) = self
            .workspace_review
            .take()
            .filter(|_| host.gate.admits_work_card() && host.gate.workspace_context_supported())
        {
            host.send(review.review.cancel());
        }
        self.workspace_status = None;
    }

    fn clear_selection_grant(&mut self) {
        self.selection_granted = false;
        self.selection_grant_pending = None;
    }

    fn observe_selection_grant(&mut self, expires_in_ms: Option<u64>, turn_id: Option<&str>) {
        let active = expires_in_ms.is_some_and(|ms| ms > 0);
        if active {
            self.selection_granted = true;
            // A status for an older turn or a standalone grant acknowledgement
            // cannot settle the grant sent immediately before this Send.
            if self.selection_grant_pending.as_deref() == turn_id {
                self.selection_grant_pending = None;
            }
        } else if self.selection_grant_pending.is_none() {
            self.selection_granted = false;
        }
    }

    fn plan_draft_consent(&self) -> Result<(), String> {
        if self.selection_granted || self.selection_grant_pending.is_some() {
            return Err("Revoke the conversation's selected-text sharing before drafting a plan with Eva. Ordinary Send can still use your reviewed selection.".into());
        }
        Ok(())
    }

    fn clear_context(&mut self, host: &mut SharedHost) {
        if let Some(handoff) = self
            .handoff
            .take()
            .filter(|_| self.handoff_saving.is_none())
        {
            host.handoff_closed(&handoff.operation_id);
        }
        self.handoff_opened = false;
        self.lines.clear();
        self.selection = None;
        self.discard_workspace_review(host);
        self.workspace_turn = None;
        self.conversation = conversation::Conversation::default();
        self.history_paused = false;
        self.clear_selection_grant();
        self.clear_history_sources();
        self.transfer.clear();
        host.history.clear();
        self.memory_scope = None;
        self.memory_entries.clear();
        self.memory_next = None;
        self.memory_review = None;
        self.memory_change = None;
        self.memory_status.clear();
        self.memory_sources = None;
        self.plans = plans::PlanWorkCard::default();
        self.plan_draft = None;
    }

    fn request_memory_sources(
        &mut self,
        host: &mut SharedHost,
        context: ContextRef,
        scopes: Vec<Scope>,
        approved: Vec<MemoryScope>,
    ) {
        let now = Instant::now();
        self.memory_sources_pending = Some(MemorySourceChange {
            context: context.clone(),
            scopes,
            expires: now + MEMORY_SOURCE_WINDOW,
            deadline: Some(now + MEMORY_REVIEW_WAIT),
            replies_remaining: 1,
        });
        host.send(Request::MemoryUse {
            context,
            scopes: approved,
        });
    }

    fn clear_conversation_memory_sources(&mut self, host: &mut SharedHost) {
        let had_sources = self.memory_sources.take().is_some();
        let Some(context) = self.context.clone() else {
            return;
        };
        if let Some(change) = self.memory_sources_pending.as_mut() {
            if change.context == context
                && change.deadline.take().is_some()
                && !change.scopes.is_empty()
            {
                change.replies_remaining += 1;
                host.send(Request::MemoryUse {
                    context,
                    scopes: Vec::new(),
                });
            }
        } else if had_sources {
            self.request_memory_sources(host, context, Vec::new(), Vec::new());
        }
    }

    fn drain(&mut self, host: &mut SharedHost) {
        let now = Instant::now();
        self.plans.drain(host, self.context.as_ref(), now);
        if self
            .memory_sources
            .as_ref()
            .is_some_and(|(_, expires)| *expires <= now)
        {
            self.memory_sources = None;
            self.memory_status = "Memory sources expired for this conversation.".into();
            if let Some(context) = self
                .context
                .clone()
                .filter(|_| self.memory_sources_pending.is_none())
            {
                self.request_memory_sources(host, context, Vec::new(), Vec::new());
            }
        }
        if let Some(change) = self
            .memory_sources_pending
            .as_mut()
            .filter(|change| change.deadline.is_some_and(|deadline| deadline <= now))
        {
            change.deadline = None;
            if self.context.as_ref() == Some(&change.context) {
                self.memory_sources = None;
                self.memory_status = "Eva has not confirmed the memory source change.".into();
                if !change.scopes.is_empty() {
                    // The wire acknowledgements have no context field. Drain both
                    // in order before allowing another change, even if focus moves.
                    change.replies_remaining += 1;
                    host.send(Request::MemoryUse {
                        context: change.context.clone(),
                        scopes: Vec::new(),
                    });
                }
            }
        }
        if self
            .selection
            .as_ref()
            .is_some_and(|s| s.started.elapsed() >= SELECTION_WINDOW)
        {
            self.selection = None;
        }
        if self
            .workspace_review
            .as_ref()
            .is_some_and(|pending| now >= pending.review.deadline())
        {
            self.discard_workspace_review(host);
            self.workspace_status =
                Some("The Workspace materials review expired. Review again.".into());
        }
        while let Some(reply) = host.take_context_access() {
            match reply {
                Reply::ContextAccessReview { evidence } => {
                    if let Some(review) = self.selection.as_mut().filter(|review| {
                        self.context.as_ref() == Some(&evidence.context)
                            && review.source == evidence.source_event_id
                            && review.text == evidence.text
                    }) {
                        review.received = Some(evidence);
                    }
                }
                reply => {
                    if let Some(review) = self.workspace_review.as_mut() {
                        match review.review.advance(reply) {
                            Ok(Some(request)) => host.send(request),
                            Ok(None) => {}
                            Err(reason) => {
                                self.discard_workspace_review(host);
                                self.workspace_status = Some(reason.into());
                            }
                        }
                    }
                }
            }
        }
        while let Some(Reply::Dialogue {
            turn_id,
            context,
            status,
            mut reply,
        }) = host.take_dialogue()
        {
            if self.context.as_ref() == Some(&context) {
                if let Some(line) = self
                    .lines
                    .iter_mut()
                    .find(|line| line.id == turn_id && line.pending)
                {
                    let workspace_turn = self.workspace_turn.as_ref() == Some(&turn_id);
                    let plan_turn = self
                        .plan_draft
                        .as_mut()
                        .filter(|draft| draft.matches(&context, &turn_id));
                    line.editable_failure = !workspace_turn
                        && plan_turn.is_none()
                        && reply.is_none()
                        && work_card::editable_dialogue_failure(&status);
                    if workspace_turn
                        && reply.is_none()
                        && work_card::editable_dialogue_failure(&status)
                    {
                        self.workspace_status =
                            Some("Review the saved materials again before retrying.".into());
                    }
                    let generated = status == "generated";
                    let status = DialogueStatus::from_wire(&status);
                    line.set_status(status);
                    if !line.pending {
                        if let Some(draft) = plan_turn {
                            let proposal = reply.take();
                            reply = draft
                                .finish(
                                    &context,
                                    &turn_id,
                                    proposal.as_deref().filter(|_| generated),
                                    jterm_core::review_input::contains_noncontrol_visual_spoofing,
                                )
                                .map(str::to_owned);
                        }
                        line.reply_parts = reply.as_deref().map_or_else(Vec::new, |text| {
                            work_card::reply_parts(text)
                                .into_iter()
                                .map(|part| match part {
                                    work_card::ReplyPart::Text(text) => {
                                        DisplayPart::Text(text.to_owned())
                                    }
                                    work_card::ReplyPart::Code(text) => {
                                        DisplayPart::Code(text.to_owned())
                                    }
                                })
                                .collect()
                        });
                        line.reply = reply;
                    }
                }
            }
        }
        if let Some(Reply::ConversationContext {
            context,
            conversation_id,
            paused,
            selection_expires_in_ms,
            turn_id,
            used_turn_ids,
            used_turns,
            used_compacted_turn_ids,
        }) = host.take_conversation()
        {
            if self.context.as_ref() == Some(&context) {
                let adoption = self
                    .conversation
                    .observe(conversation_id, turn_id.is_some());
                if adoption == conversation::Status::Replaced {
                    self.clear_selection_grant();
                    self.plan_draft = None;
                    self.lines.clear();
                    self.clear_history_sources();
                    self.clear_conversation_memory_sources(host);
                }
                if adoption != conversation::Status::Ignored {
                    if let Some(id) = self.conversation.id() {
                        self.project_conversation.acknowledge(&context, id);
                    }
                    self.history_paused = paused;
                    self.observe_selection_grant(selection_expires_in_ms, turn_id.as_deref());
                    if turn_id.is_none() {
                        self.clear_history_sources();
                    } else if turn_id
                        .as_ref()
                        .zip(self.lines.back())
                        .is_some_and(|(id, line)| {
                            id == &line.id && (line.pending || line.reply.is_some())
                        })
                    {
                        self.history_sources = used_turn_ids.len();
                        self.history_turns = used_turns;
                        self.history_compacted_turn_ids = used_compacted_turn_ids;
                    }
                }
            }
        }
        if let Some(reply) = host.take_conversation_transfer() {
            if self.transfer.observe(reply, self.context.as_ref()) {
                self.lines.clear();
                self.selection = None;
                self.clear_selection_grant();
                self.clear_history_sources();
                host.history.clear();
                self.clear_conversation_memory_sources(host);
            }
        }
        while let Some(reply) = host.take_memory() {
            match reply {
                page @ (Reply::MemoryList { .. } | Reply::MemoryListWithMetadata { .. }) => {
                    if let Some(page) = work_card::memory_management_page(page) {
                        if self.context.as_ref() == Some(&page.context)
                            && self.memory_scope.as_ref() == Some(&page.scope)
                        {
                            self.memory_entries = page.entries;
                            self.memory_next = page.next_before_id;
                            self.memory_paused = page.paused;
                            self.memory_status = "Stored memories loaded.".into();
                        }
                    }
                }
                Reply::MemoryReview { context, review } => {
                    self.accept_memory_review(context, review, None);
                }
                Reply::MemoryTypedReview {
                    context,
                    kind,
                    review,
                } => self.accept_memory_review(context, review, Some(kind)),
                Reply::MemoryResult { status, .. }
                    if matches!(
                        status.as_str(),
                        "retrieval_scopes_updated" | "scope_or_context_denied"
                    ) =>
                {
                    if let Some(mut change) = self.memory_sources_pending.take() {
                        change.replies_remaining -= 1;
                        if change.replies_remaining > 0 {
                            self.memory_sources_pending = Some(change);
                        } else if self.context.as_ref() == Some(&change.context) {
                            self.memory_status = memory_status(&status).into();
                            if status == "retrieval_scopes_updated" {
                                self.memory_sources = (change.deadline.is_some()
                                    && !change.scopes.is_empty())
                                .then_some((change.scopes, change.expires));
                            }
                        }
                    }
                }
                Reply::MemoryResult { status, .. } => {
                    self.memory_status = memory_status(&status).into();
                    if status == "committed" {
                        if let (Some(context), Some(scope)) = (&self.context, &self.memory_scope) {
                            host.send(Request::MemoryList {
                                context: context.clone(),
                                scope: scope.clone(),
                                query: String::new(),
                                before_id: None,
                            });
                        }
                    }
                }
                _ => {}
            }
        }
        while let Some(handoff) = host.take_handoff() {
            if self.context.as_ref() == Some(&handoff.context)
                && self.handoff.is_none()
                && self.handoff_saving.is_none()
            {
                self.handoff = Some(handoff);
                self.handoff_opened = false;
            } else {
                host.handoff_unavailable(&handoff.operation_id, "composer_busy_or_context_changed");
            }
        }
    }

    fn view(&self, host: &SharedHost) -> View {
        if !host.gate.admits_work_card() {
            return View {
                available: true,
                status: host.gate.status().into(),
                resident_status: self.resident_status.clone(),
                ..View::default()
            };
        }
        let owner_wait = host.owner_diagnostics().map(|owner| OwnerWaitView {
            status: owner.status(),
            locator_available: owner.locator_available(),
            can_locate: owner.can_locate(),
            location: owner.location_text(),
        });
        let selection = self.selection.as_ref().and_then(|review| {
            review.received.as_ref().map(|evidence| SelectionView {
                text: evidence.text.clone(),
                bytes: evidence.text.len(),
                source: match review.origin {
                    SelectionOrigin::Terminal(_) => "Selected terminal text",
                    SelectionOrigin::FailedCommand { .. } => "Failed command output excerpt",
                },
            })
        });
        let resetting = self.conversation.reset_pending();
        View {
            available: true,
            resident_status: self.resident_status.clone(),
            connected: true,
            appearance: Some(SharedAppearance::current(host)),
            owner_wait,
            status: self
                .conversation
                .reset_status()
                .unwrap_or(DialogueStatus::READY.text)
                .into(),
            pane: self.context.as_ref().map(|context| context.pane_id.clone()),
            scope_revision: self.context.as_ref().map(|context| context.revision),
            lines: self.lines.iter().cloned().collect(),
            selection_pending: self.selection.is_some() && selection.is_none(),
            selection,
            failed_command_available: self.failed_command_sequence().is_some(),
            failed_output_available: self.failed_command_sequence().is_some()
                && self.conversation.id().is_some()
                && self
                    .context
                    .as_ref()
                    .is_some_and(|context| context.project_id.is_some()),
            workspace_context_supported: host.gate.workspace_context_supported()
                && self
                    .context
                    .as_ref()
                    .is_some_and(|context| context.project_id.is_some()),
            workspace_review: self
                .workspace_review
                .as_ref()
                .map(|pending| pending.review.view()),
            workspace_status: self.workspace_status.clone(),
            plan_draft: self.plan_draft.as_ref().and_then(|draft| {
                self.context
                    .as_ref()
                    .and_then(|context| draft.view(context))
                    .cloned()
            }),
            conversation_controls: host.gate.conversation_supported(),
            conversation_reset_available: host.gate.conversation_supported()
                && self.conversation.can_reset(),
            conversation_reset_pending: resetting,
            conversation_id: self.conversation.id().map(str::to_owned),
            project_conversation_choice: host.gate.conversation_supported()
                && self
                    .context
                    .as_ref()
                    .is_some_and(|context| self.project_conversation.previous(context).is_some()),
            project_conversation_pending: self.project_conversation.return_deadline().is_some(),
            project_conversation_status: self.project_conversation.status(),
            project_conversation_target: None,
            history_paused: self.history_paused,
            selection_granted: self.selection_granted || self.selection_grant_pending.is_some(),
            history_sources: self.history_sources,
            history_turns: self.history_turns.clone(),
            history_compacted_turn_ids: self.history_compacted_turn_ids.clone(),
            transfer_available: host.gate.conversation_transfer_supported(),
            transfer_status: self.transfer.status(),
            transfer_code: self.transfer.code().map(str::to_owned),
            proactivity: self
                .context
                .as_ref()
                .and_then(|context| host.proactivity(context))
                .cloned(),
            provider: host.provider_card.view().map(|view| {
                let test = host.provider_card.test();
                ProviderView {
                    summary: work_card::provider_summary(view),
                    mode: view.mode,
                    modes: [CloudMode::Local, CloudMode::OnDemand, CloudMode::Limited]
                        .into_iter()
                        .filter(|mode| *mode <= view.maximum_mode)
                        .map(|mode| (mode, work_card::mode_label(mode)))
                        .collect(),
                    models: view
                        .models
                        .iter()
                        .map(|model| (model.role, work_card::model_label(model)))
                        .collect(),
                    connection_check: test.map(work_card::connection_summary).unwrap_or_default(),
                    checking: test.is_some_and(|test| test.phase == ConnectionPhase::Checking),
                    connection_test_label: (view.mode != CloudMode::Local
                        && view.connection_test_limit_micro_usd > 0)
                        .then(|| {
                            format!(
                                "Run paid connection test (up to ${:.4})",
                                view.connection_test_limit_micro_usd as f64 / 1_000_000.
                            )
                        }),
                }
            }),
            history: host.history.text(self.context.as_ref()),
            history_more: host.history.can_load_older(),
            task_scope: self
                .context
                .as_ref()
                .is_some_and(|context| context.task_id.is_some()),
            project_scope: self
                .context
                .as_ref()
                .is_some_and(|context| context.project_id.is_some()),
            project_title: self
                .context
                .as_ref()
                .and_then(|context| self.projects.get(&context.pane_id))
                .and_then(|binding| binding.project.as_ref())
                .map(|project| project.title.clone()),
            can_choose_project: self
                .context
                .as_ref()
                .is_some_and(|context| context.pane_id != "companion-card"),
            watching_available: host.gate.proposals_supported()
                && self
                    .context
                    .as_ref()
                    .is_some_and(|context| context.task_id.is_some())
                && self
                    .task
                    .as_ref()
                    .is_some_and(|(_, _, status)| *status == TaskStatus::Running),
            goals: host
                .proposals
                .goals()
                .iter()
                .map(|goal| Item {
                    id: goal.goal_id.clone(),
                    text: companion_host::proposal::goal_line(goal),
                })
                .collect(),
            proposals: host
                .proposals
                .proposals()
                .map(|proposal| ProposalItem {
                    id: proposal.proposal_id.clone(),
                    text: companion_host::proposal::card_text(proposal),
                    bound_to_plan: self.plans.manages_proposal(&proposal.proposal_id)
                        || host.proposals.is_plan_bound(&proposal.proposal_id),
                })
                .collect(),
            notice: host.notices.latest().map(|notice| Item {
                id: notice.notice_id.clone(),
                text: notice.text.clone(),
            }),
            proposal_status: host.proposals.status().into(),
            memory_entries: self
                .memory_entries
                .iter()
                .map(|row| MemoryView {
                    id: row.entry.id,
                    key: row.entry.key.clone(),
                    value: row.entry.value.clone(),
                    details: work_card::memory_detail_lines(row),
                    kind: row.metadata.as_ref().map(|metadata| metadata.kind),
                    report_source_revision: self
                        .context
                        .as_ref()
                        .filter(|context| {
                            self.plans.can_open_memory_report_source(host, context, row)
                        })
                        .map(|_| row.entry.revision.to_string()),
                    report_source: self
                        .context
                        .as_ref()
                        .and_then(|context| {
                            self.plans.memory_report_source_view(host, context, row)
                        })
                        .cloned(),
                })
                .collect(),
            memory_status: self.memory_status.clone(),
            memory_sources: self
                .memory_sources
                .as_ref()
                .map(|(scopes, _)| scopes.clone())
                .unwrap_or_default(),
            memory_sources_pending: self.memory_sources_pending.is_some(),
            memory_more: self.memory_next.is_some(),
            memory_paused: self.memory_paused,
            memory_typed: host.gate.memory_typed_supported(),
            memory_review: self.memory_review.as_ref().map(|(review, kind)| {
                if let Some(kind) = kind {
                    return work_card::typed_memory_review_text(*kind, review);
                }
                match &review.change {
                    MemoryChange::Put { key, value, .. } => format!("{key}\n{value}"),
                    MemoryChange::Delete { id, .. } => self
                        .memory_entries
                        .iter()
                        .map(|row| &row.entry)
                        .find(|entry| entry.id == *id)
                        .map_or_else(
                            || "Delete the selected memory?".into(),
                            |entry| format!("Delete {}?\n{}", entry.key, entry.value),
                        ),
                    MemoryChange::Clear { .. } => "Clear all memories in this scope?".into(),
                    MemoryChange::SetConfidence { .. } => work_card::memory_review_text(review),
                }
            }),
            plans: self
                .context
                .as_ref()
                .and_then(|context| self.plans.view(host, context)),
            handoff: self
                .handoff
                .as_ref()
                .filter(|_| !self.handoff_opened)
                .map(|draft| HandoffView {
                    id: draft.operation_id.clone(),
                    title: draft.title.clone(),
                    goal: draft.goal.clone(),
                }),
        }
    }

    fn failed_command_sequence(&self) -> Option<u64> {
        let context = self
            .context
            .as_ref()
            .filter(|context| context.task_id.is_some())?;
        let (pane, sequence, status) = self.task.as_ref()?;
        (pane == &context.pane_id && *status == TaskStatus::Failed).then_some(*sequence)
    }

    fn matches_edit_scope(&self, scope: &EditScope) -> bool {
        self.context
            .as_ref()
            .is_some_and(|origin| origin.revision == scope.scope_revision)
            && self.conversation.id() == Some(scope.conversation_id.as_str())
    }

    fn can_edit_failure(&self, id: &str, scope: &EditScope) -> bool {
        self.matches_edit_scope(scope)
            && !self.conversation.reset_pending()
            && self.selection.is_none()
            && !self.lines.back().is_some_and(|line| line.pending)
            && self
                .lines
                .iter()
                .any(|line| line.id == id && line.editable_failure)
    }

    fn continue_original(
        &mut self,
        host: &SharedHost,
        sessions: &LocalSessions,
        context: &ContextRef,
        scope_revision: u64,
    ) -> Result<View, String> {
        let origin = (context.revision == scope_revision)
            .then(|| self.project_conversation.begin_return(context))
            .flatten()
            .ok_or("The Eva project conversation choice has changed.")?;
        let target =
            sessions
                .retained_companion_shell(&origin.pane_id)
                .and_then(|(epoch, shell)| {
                    let task = self.observed_task(&shell);
                    let (project, task) =
                        self.scope_ids(host.gate.host_id(), &shell.session, task.as_ref());
                    (origin.host_id == host.gate.host_id()
                        && origin.project_id == project
                        && origin.task_id == task)
                        .then_some(ConversationPane {
                            session: shell.session,
                            epoch,
                        })
                });
        if target.is_some() {
            self.project_return_revision = Some(scope_revision);
        } else {
            self.project_conversation.unavailable();
        }
        Ok(View {
            project_conversation_target: target,
            ..self.view(host)
        })
    }

    fn material_packet(
        &self,
        sessions: &LocalSessions,
        context: &ContextRef,
        verified: Option<VerifiedMaterials>,
    ) -> Result<
        (
            WorkspaceReviewOrigin,
            companion_host::WorkspaceContextPacket,
        ),
        String,
    > {
        match verified.ok_or("Workspace did not verify the materials.")? {
            VerifiedMaterials::Saved(proof) => Ok((
                WorkspaceReviewOrigin::Saved {
                    identity: proof.identity,
                    mission_revision: proof.mission_revision,
                },
                proof.packet,
            )),
            VerifiedMaterials::FailedOutput { mission, target } => {
                let conversation = self
                    .conversation
                    .id()
                    .ok_or("Wait for Eva to identify this conversation.")?;
                let request = match &target {
                    None => FailedCaptureRequest::Latest(
                        self.failed_command_sequence()
                            .ok_or("No failed command is available in this terminal.")?,
                    ),
                    Some(FailureReviewTarget::CommandBlock { owner, selection }) => {
                        FailedCaptureRequest::CommandBlock { owner, selection }
                    }
                    Some(FailureReviewTarget::Execution { id }) => {
                        FailedCaptureRequest::Execution(id)
                    }
                    Some(FailureReviewTarget::Archived { .. }) => {
                        return Err("Review the archived execution again.".into());
                    }
                };
                let (packet, selected) =
                    failed_output::packet(sessions, context, conversation, request, &mission)?;
                Ok((
                    WorkspaceReviewOrigin::FailedOutput {
                        mission_revision: mission.revision,
                        target: target.map(|_| selected),
                    },
                    packet,
                ))
            }
            VerifiedMaterials::ArchivedFailure {
                mission_revision,
                reference,
                terminal,
                packet,
            } => {
                if context.project_id.as_deref() != Some(packet.project_id.as_str())
                    || context.revision != packet.revision
                    || self.conversation.id() != Some(packet.conversation.as_str())
                    || sessions.companion_review_terminal(&context.pane_id)? != terminal
                {
                    return Err(
                        "The active terminal changed. Review the archived failure again.".into(),
                    );
                }
                Ok((
                    WorkspaceReviewOrigin::ArchivedFailure {
                        mission_revision,
                        reference,
                        terminal,
                    },
                    packet,
                ))
            }
        }
    }

    fn execute(
        &mut self,
        host: &mut SharedHost,
        sessions: &mut LocalSessions,
        action: Action,
        verified_materials: Option<VerifiedMaterials>,
    ) -> Result<View, String> {
        let shell = sessions.companion_shell();
        self.update(host, shell.as_ref());
        if matches!(action, Action::Snapshot {}) {
            return Ok(self.view(host));
        }
        if !host.gate.admits_work_card() {
            return Err("Eva is not connected.".into());
        }
        if self.conversation.reset_pending()
            && matches!(
                action,
                Action::Send { .. }
                    | Action::DraftPlan { .. }
                    | Action::ReviewFailedOutput { .. }
                    | Action::ReviewWorkspaceContext { .. }
                    | Action::SubmitWorkspaceContext { .. }
                    | Action::Transfer { .. }
            )
        {
            return Err("Wait for Eva to confirm the new conversation.".into());
        }
        if self.project_conversation.return_deadline().is_some()
            && matches!(
                action,
                Action::Send { .. }
                    | Action::DraftPlan { .. }
                    | Action::ReviewFailedOutput { .. }
                    | Action::ReviewWorkspaceContext { .. }
                    | Action::SubmitWorkspaceContext { .. }
                    | Action::EditAndResend { .. }
                    | Action::Transfer { .. }
                    | Action::Conversation {
                        action: ConversationAction::New | ConversationAction::Clear,
                    }
            )
        {
            return Err("Wait for Eva to confirm the original conversation.".into());
        }
        let context = self.context.clone().ok_or("Eva is not connected.")?;
        let action = match action {
            Action::ContinueOriginalConversation { scope_revision } => {
                return self.continue_original(host, sessions, &context, scope_revision);
            }
            Action::StartProjectConversation { scope_revision } => {
                if !self.conversation.can_reset() {
                    return Err(
                        "Wait for Eva to confirm the conversation before resetting it.".into(),
                    );
                }
                if context.revision != scope_revision
                    || !self.project_conversation.start_here(&context)
                {
                    return Err("The Eva project conversation choice has changed.".into());
                }
                Action::Conversation {
                    action: ConversationAction::New,
                }
            }
            Action::OriginalConversationUnavailable { scope_revision } => {
                if self.project_return_revision == Some(scope_revision) {
                    self.project_conversation.unavailable();
                    self.project_return_revision = None;
                }
                return Ok(self.view(host));
            }
            action => action,
        };
        match action {
            Action::Snapshot {}
            | Action::LocatePreviousOwner {}
            | Action::ContinueOriginalConversation { .. }
            | Action::StartProjectConversation { .. }
            | Action::OriginalConversationUnavailable { .. } => unreachable!(),
            Action::ReviewWorkspaceContext { scope_revision, .. }
            | Action::ReviewFailedOutput { scope_revision, .. } => {
                if scope_revision != context.revision || !host.gate.workspace_context_supported() {
                    return Err("The selected Eva project or materials capability changed.".into());
                }
                if self.lines.back().is_some_and(|line| line.pending) {
                    return Err("Wait for the reply or stop it before reviewing materials.".into());
                }
                let (origin, packet) =
                    self.material_packet(sessions, &context, verified_materials)?;
                let (review, request) =
                    workspace_review::Review::begin(packet, context, Instant::now())?;
                self.discard_workspace_review(host);
                self.selection = None;
                self.workspace_review = Some(WorkspaceReview { origin, review });
                host.send(request);
            }
            Action::SubmitWorkspaceContext {
                scope_revision,
                packet_id,
                text,
            } => {
                if scope_revision != context.revision
                    || !host.gate.workspace_context_supported()
                    || !self.workspace_review.as_ref().is_some_and(|pending| {
                        pending.review.ready(&context, &packet_id, Instant::now())
                    })
                {
                    return Err("The selected Workspace review is no longer current.".into());
                }
                if self.memory_sources_pending.is_some() {
                    return Err("Wait for Eva to confirm the memory sources before sending.".into());
                }
                if self.lines.back().is_some_and(|line| line.pending) {
                    return Err("Wait for the reply or stop it before sending again.".into());
                }
                if text.trim().is_empty() || text.len() > 8192 {
                    return Err("Enter a message of at most 8192 UTF-8 bytes.".into());
                }
                let reviewed = self
                    .workspace_review
                    .take()
                    .ok_or("The selected Workspace review is no longer current.")?;
                match self.material_packet(sessions, &context, verified_materials) {
                    Ok((origin, packet))
                        if origin == reviewed.origin && &packet == reviewed.review.packet() => {}
                    result => {
                        host.send(reviewed.review.cancel());
                        return Err(result.err().unwrap_or_else(|| {
                            "The reviewed materials changed. Review again.".into()
                        }));
                    }
                }
                let turn_id = uuid::Uuid::new_v4().to_string();
                let request = reviewed.review.submit(turn_id.clone(), text.clone())?;
                self.workspace_turn = Some(turn_id.clone());
                self.workspace_status = None;
                self.remember_send(turn_id, text);
                host.send(request);
            }
            Action::CancelWorkspaceContext {
                scope_revision,
                packet_id,
            } => {
                if scope_revision == context.revision
                    && self
                        .workspace_review
                        .as_ref()
                        .is_some_and(|pending| pending.review.matches(&context, &packet_id))
                {
                    self.discard_workspace_review(host);
                }
            }
            Action::Plans {
                scope_revision,
                action,
            } => {
                if scope_revision != context.revision {
                    return Err("The project context changed. Load its plans again.".into());
                }
                self.plans.begin(host, context, action)?;
            }
            Action::DraftPlan {
                scope_revision,
                goal,
            } => {
                if scope_revision != context.revision || self.plans.view(host, &context).is_none() {
                    return Err("Choose the current Mission before drafting a plan.".into());
                }
                if self.memory_sources_pending.is_some()
                    || self.lines.back().is_some_and(|line| line.pending)
                {
                    return Err(
                        "Wait for Eva to finish the current request before drafting a plan.".into(),
                    );
                }
                self.plan_draft_consent()?;
                let prompt = plan_draft::prompt(
                    &goal,
                    jterm_core::review_input::contains_noncontrol_visual_spoofing,
                )?;
                let turn_id = uuid::Uuid::new_v4().to_string();
                let request = host.provider_card.dialogue(
                    ModelRole::default(),
                    turn_id.clone(),
                    context.clone(),
                    prompt,
                    None,
                )?;
                self.discard_workspace_review(host);
                self.workspace_turn = None;
                self.plan_draft = Some(PlanDraft::pending(context, turn_id.clone()));
                self.remember_send(turn_id, goal);
                host.send(request);
            }
            Action::Appearance {
                expected,
                skin,
                motion,
            } => {
                if let Some(request) =
                    SharedAppearance::current(host).change(&expected, skin, motion)?
                {
                    host.send(request);
                }
            }
            Action::Presence { mode } => host.send(Request::Presence {
                mode: match mode {
                    PresenceMode::FollowMe => Presence::FollowMe,
                    PresenceMode::StayHere => Presence::StayHere,
                },
            }),
            Action::ReviewSelection { .. } | Action::ReviewFailedCommand {} => {
                let origin = match action {
                    Action::ReviewSelection { selection } => SelectionOrigin::Terminal(selection),
                    _ => SelectionOrigin::FailedCommand {
                        sequence: self
                            .failed_command_sequence()
                            .ok_or("No failed command is available in this terminal.")?,
                    },
                };
                let text = capture(sessions, &context, &origin)?;
                self.discard_workspace_review(host);
                let source = uuid::Uuid::new_v4().to_string();
                host.send(Request::ContextAccessRequested {
                    context,
                    text: text.clone(),
                    source_event_id: source.clone(),
                    captured_at_ms: now_ms(),
                });
                self.selection = Some(SelectionReview {
                    origin,
                    started: Instant::now(),
                    source,
                    text,
                    received: None,
                });
            }
            Action::DiscardSelection {} => self.selection = None,
            Action::EditAndResend { id, scope } => {
                if !self.can_edit_failure(&id, &scope) {
                    return Err("This failed message can no longer be edited here.".into());
                }
                // The returned view only authorizes copying the original user text into the editor.
            }
            Action::Send {
                text,
                share,
                role,
                edit_scope,
            } => {
                if edit_scope
                    .as_ref()
                    .is_some_and(|scope| !self.matches_edit_scope(scope))
                {
                    return Err("This draft belongs to an earlier Eva conversation.".into());
                }
                if self.memory_sources_pending.is_some() {
                    return Err("Wait for Eva to confirm the memory sources before sending.".into());
                }
                if self.lines.back().is_some_and(|line| line.pending) {
                    return Err("Wait for the reply or stop it before sending again.".into());
                }
                if text.trim().is_empty() || text.len() > 8192 {
                    return Err("Enter a message of at most 8192 UTF-8 bytes.".into());
                }
                let reviewed_selection = if let Some(share) = share {
                    let review = self
                        .selection
                        .as_ref()
                        .and_then(|review| {
                            review.received.as_ref().map(|evidence| (review, evidence))
                        })
                        .ok_or("Review the selected text before sending it.")?;
                    if capture(sessions, &context, &review.0.origin)? != review.1.text {
                        return Err("The selection changed. Review it again.".into());
                    }
                    let evidence = review.1.clone();
                    let request = match share {
                        Share::Once => Request::ContextAccessGranted {
                            context: context.clone(),
                            consent_id: evidence.consent_id.clone(),
                        },
                        Share::Conversation if host.gate.conversation_supported() => {
                            Request::ConversationSelectionGrant {
                                context: context.clone(),
                                consent_id: evidence.consent_id.clone(),
                            }
                        }
                        Share::Conversation => {
                            return Err("This coordinator supports sharing a selection once.".into())
                        }
                    };
                    Some((request, evidence))
                } else {
                    None
                };
                let turn_id = uuid::Uuid::new_v4().to_string();
                let request = host.provider_card.dialogue(
                    role.unwrap_or_default(),
                    turn_id.clone(),
                    context,
                    text.clone(),
                    reviewed_selection
                        .as_ref()
                        .map(|(_, evidence)| evidence.clone()),
                )?;
                if let Some((grant, _)) = reviewed_selection {
                    if matches!(grant, Request::ConversationSelectionGrant { .. }) {
                        self.selection_grant_pending = Some(turn_id.clone());
                    }
                    host.send(grant);
                }
                self.discard_workspace_review(host);
                self.workspace_turn = None;
                self.remember_send(turn_id, text);
                host.send(request);
            }
            Action::Cancel {} => {
                if let Some(line) = self.lines.back_mut().filter(|line| line.pending) {
                    line.set_status(DialogueStatus::from_wire("cancelled"));
                    if let Some(draft) = self.plan_draft.as_mut() {
                        draft.cancel(&context, &line.id);
                    }
                    host.send(Request::DialogueCancel {
                        turn_id: line.id.clone(),
                    });
                }
                self.clear_history_sources();
            }
            Action::Displayed { id } => {
                if let Some(line) = self
                    .lines
                    .iter_mut()
                    .find(|line| line.id == id && line.reply.is_some() && !line.displayed)
                {
                    line.displayed = true;
                    host.send(Request::DialogueDisplayed { turn_id: id });
                }
            }
            Action::Conversation { action } => {
                if !host.gate.conversation_supported() {
                    return Err("Update the Eva coordinator to manage conversation context.".into());
                }
                let resetting =
                    matches!(action, ConversationAction::New | ConversationAction::Clear);
                if resetting {
                    self.conversation.begin_reset(Instant::now())?;
                    self.plan_draft = None;
                }
                if matches!(
                    action,
                    ConversationAction::New
                        | ConversationAction::Clear
                        | ConversationAction::Pause
                        | ConversationAction::RevokeSelection
                ) {
                    self.discard_workspace_review(host);
                    if let Some(line) = self.lines.back_mut().filter(|line| line.pending) {
                        line.set_status(DialogueStatus::from_wire("cancelled"));
                        host.send(Request::DialogueCancel {
                            turn_id: line.id.clone(),
                        });
                    }
                    self.clear_history_sources();
                }
                if resetting {
                    self.lines.clear();
                    self.workspace_turn = None;
                    self.selection = None;
                    self.clear_selection_grant();
                    host.history.clear();
                    self.clear_conversation_memory_sources(host);
                }
                if matches!(action, ConversationAction::RevokeSelection) {
                    self.selection = None;
                    self.clear_selection_grant();
                }
                host.send(Request::ConversationControl { context, action });
            }
            Action::Transfer { action } => {
                if !host.gate.conversation_transfer_supported() {
                    return Err("Conversation continuation is unavailable.".into());
                }
                let request = match action {
                    TransferAction::Export {} => Request::ConversationTransferExport { context },
                    TransferAction::Import { code } => {
                        if code.len() > 128 {
                            return Err("Enter a valid continuation code.".into());
                        }
                        self.discard_workspace_review(host);
                        self.transfer.set_input(&code);
                        self.transfer
                            .import(context)
                            .ok_or("Enter a valid continuation code.")?
                    }
                    TransferAction::Revoke {} => Request::ConversationTransferRevoke { context },
                };
                host.send(request);
            }
            Action::Provider { action } => match action {
                ProviderAction::Inspect {} => host.inspect_provider(),
                ProviderAction::Mode { mode } => host.set_cloud_mode(mode)?,
                ProviderAction::Check { role, live } => host.check_provider(role, live)?,
            },
            Action::Proactivity { action } => host.control_proactivity(&context, action)?,
            Action::History { older } => host.request_history(&context, older)?,
            Action::ListMemory { scope, older } => {
                let scope = scope.resolve(&context)?;
                let before_id = if older && self.memory_scope.as_ref() == Some(&scope) {
                    self.memory_next
                } else {
                    None
                };
                self.memory_scope = Some(scope.clone());
                self.memory_entries.clear();
                self.memory_review = None;
                self.memory_change = None;
                self.memory_next = None;
                self.memory_status = "Loading stored memories…".into();
                host.send(Request::MemoryList {
                    context,
                    scope,
                    query: String::new(),
                    before_id,
                });
            }
            Action::OpenMemoryReportSource {
                scope_revision,
                id,
                entry_revision,
            } => {
                let row = self
                    .memory_entries
                    .iter()
                    .find(|row| {
                        scope_revision == context.revision
                            && row.entry.id == id
                            && row.entry.revision.to_string() == entry_revision
                    })
                    .ok_or("The selected memory changed. Reload its scope.")?;
                self.plans
                    .open_memory_report_source(host, &context, row, Instant::now())?;
            }
            Action::UseMemory { scopes } => {
                if self.memory_sources_pending.is_some() {
                    return Err("Wait for Eva to confirm the previous memory source change.".into());
                }
                if scopes.len() > 3
                    || scopes
                        .iter()
                        .enumerate()
                        .any(|(index, scope)| scopes[..index].contains(scope))
                {
                    return Err(
                        "Choose distinct memory sources from the current conversation.".into(),
                    );
                }
                let approved = scopes
                    .iter()
                    .map(|scope| scope.resolve(&context))
                    .collect::<Result<Vec<_>, _>>()?;
                self.memory_status = "Reviewing the selected memory sources…".into();
                self.request_memory_sources(host, context, scopes, approved);
            }
            Action::PauseMemory { paused } => {
                host.send(Request::MemoryPause { paused });
                self.memory_paused = paused;
            }
            Action::EditMemory {
                scope,
                id,
                key,
                value,
                kind,
            } => {
                let scope = scope.resolve(&context)?;
                if !companion_host::identifier(&key) {
                    return Err("Use a memory name of up to 128 ASCII letters, digits, hyphens, underscores, periods or colons.".into());
                }
                if value.trim().is_empty()
                    || value.len() > 8192
                    || [&key, &value]
                        .into_iter()
                        .any(|text| jterm_core::redact::redact_secrets(text) != *text)
                {
                    return Err("Enter a memory name and bounded text without credentials.".into());
                }
                let previous = id
                    .map(|id| {
                        self.memory_entries
                            .iter()
                            .find(|row| {
                                row.entry.id == id
                                    && row.entry.scope == scope
                                    && row.entry.key == key
                            })
                            .ok_or("The selected memory changed. Reload its scope.")
                    })
                    .transpose()?;
                let kind = match previous {
                    Some(row) => row.metadata.as_ref().map(|metadata| metadata.kind),
                    None => kind,
                }
                .filter(|kind| *kind != MemoryManagementKind::Note);
                if kind.is_some() && !host.gate.memory_typed_supported() {
                    return Err("Update the Eva coordinator to edit this memory kind.".into());
                }
                let expected_revision = previous.map(|row| row.entry.revision);
                let expires_at = previous.and_then(|row| row.entry.expires_at);
                if self.memory_scope.as_ref() != Some(&scope) {
                    self.memory_entries.clear();
                }
                self.memory_scope = Some(scope.clone());
                self.memory_next = None;
                let change = MemoryChange::Put {
                    scope,
                    key,
                    value,
                    source_event_id: uuid::Uuid::new_v4().to_string(),
                    expected_revision,
                    expires_at,
                };
                self.memory_review = None;
                self.memory_change = Some((change.clone(), kind));
                host.send(match kind {
                    Some(kind) => Request::MemoryProposeTyped {
                        context,
                        change,
                        kind,
                    },
                    None => Request::MemoryPropose { context, change },
                });
            }
            Action::AssessMemory {
                scope_revision,
                id,
                assessment,
                half_life_days,
            } => {
                if scope_revision != context.revision {
                    return Err("The memory context changed. Reload its entries.".into());
                }
                if !host.gate.memory_confidence_supported() {
                    return Err(
                        "This coordinator does not support memory confidence reviews.".into(),
                    );
                }
                let entry = self
                    .memory_entries
                    .iter()
                    .map(|row| &row.entry)
                    .find(|entry| entry.id == id)
                    .ok_or("Reload this memory before assessing it.")?;
                let change =
                    work_card::memory_confidence_change(entry, &assessment, &half_life_days)?;
                self.memory_review = None;
                self.memory_change = Some((change.clone(), None));
                host.send(Request::MemoryPropose { context, change });
            }
            Action::DeleteMemory { id } => {
                let entry = self
                    .memory_entries
                    .iter()
                    .map(|row| &row.entry)
                    .find(|entry| entry.id == id)
                    .ok_or("The selected memory changed. Reload its scope.")?;
                let change = MemoryChange::Delete {
                    id,
                    expected_revision: entry.revision,
                };
                self.memory_review = None;
                self.memory_change = Some((change.clone(), None));
                host.send(Request::MemoryPropose { context, change });
            }
            Action::ReviewMemory { approve } => {
                let (review, _) = self
                    .memory_review
                    .take()
                    .ok_or("Review the memory change first.")?;
                if approve {
                    host.send(Request::MemoryApprove {
                        context,
                        review_id: review.id,
                        digest: review.digest,
                    });
                } else {
                    host.send(Request::MemoryCancel {
                        review_id: review.id,
                    });
                }
            }
            Action::Watch {} => {
                if !self
                    .task
                    .as_ref()
                    .is_some_and(|(_, _, status)| *status == TaskStatus::Running)
                {
                    return Err("Select a local shell with a running command.".into());
                }
                host.watch_task(&context)?;
            }
            Action::StopWatching { id } => host.cancel_goal(&id),
            Action::ReviewProposal { id, approve } => {
                if approve {
                    if self.plans.manages_proposal(&id) || host.proposals.is_plan_bound(&id) {
                        return Err("Approve this suggestion from its bound plan node.".into());
                    }
                    host.approve_proposal(&id);
                } else {
                    host.decline_proposal(&id);
                }
            }
            Action::DismissNotice { id } => host.dismiss_notice(&id),
            Action::NoticeDisplayed { id } => host.notice_displayed(&id),
            Action::HandoffOpened { id } => {
                self.exact_handoff(&id)?;
                if !self.handoff_opened {
                    host.handoff_opened(&id);
                    self.handoff_opened = true;
                }
            }
            Action::HandoffClosed { id } => {
                self.exact_handoff(&id)?;
                if self.handoff_saving.is_some() {
                    return Err("The task composer is saving this draft.".into());
                }
                host.handoff_closed(&id);
                self.handoff = None;
                self.handoff_opened = false;
            }
        }
        Ok(self.view(host))
    }

    fn remember_send(&mut self, turn_id: String, text: String) {
        self.selection = None;
        self.clear_history_sources();
        if self.lines.len() >= MAX_LINES {
            self.lines.pop_front();
        }
        self.lines.push_back(Line {
            id: turn_id,
            user: text,
            reply: None,
            reply_parts: Vec::new(),
            status: DialogueStatus::PREPARING.text,
            pending: true,
            editable_failure: false,
            phase: DialogueStatus::PREPARING.state,
            displayed: false,
        });
    }

    fn exact_handoff(&self, id: &str) -> Result<&AgentHandoff, String> {
        self.handoff
            .as_ref()
            .filter(|handoff| {
                handoff.operation_id == id && self.context.as_ref() == Some(&handoff.context)
            })
            .ok_or_else(|| "The Eva task draft is no longer available in this conversation.".into())
    }
}

fn memory_status(status: &str) -> &'static str {
    match status {
        "committed" => "Memory updated.",
        "cancelled" => "Memory change discarded.",
        "retrieval_scopes_updated" => "Memory sources updated for this conversation.",
        "scope_or_context_denied" => {
            "The selected memory sources are unavailable in this conversation."
        }
        "paused" => "Memory use paused.",
        "resumed" => "Memory use resumed.",
        "memory_conflict" => "The memory changed. Reload it before editing.",
        _ => "Eva could not complete that memory request.",
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn capture(
    sessions: &mut LocalSessions,
    context: &ContextRef,
    origin: &SelectionOrigin,
) -> Result<String, String> {
    let text = match origin {
        SelectionOrigin::Terminal(selection) => {
            if selection.owner.session != context.pane_id {
                return Err(
                    "Only a selection from the current local terminal is available.".into(),
                );
            }
            sessions.attached(&selection.owner, |bridge, _| {
                bridge.acknowledged_selection(
                    selection.revision.get(),
                    selection.anchor,
                    selection.active,
                )
            })?
        }
        SelectionOrigin::FailedCommand { sequence } => {
            let output = sessions.companion_failed_output(&context.pane_id, *sequence)?;
            if jterm_core::redact::redact_secrets(output) != output {
                return Err("Choose a selection without credentials.".into());
            }
            return Ok(bounded_tail(output).to_owned());
        }
    };
    if jterm_core::redact::redact_secrets(&text) != text {
        return Err("Choose a selection without credentials.".into());
    }
    Ok(text)
}

fn bounded_tail(text: &str) -> &str {
    let mut start = text.len().saturating_sub(MAX_SELECTION_BYTES);
    while !text.is_char_boundary(start) {
        start += 1;
    }
    &text[start..]
}

/// The notification carries no content. Each redraw reads the current native scope.
#[tauri::command]
pub(crate) async fn eva_work_card_watch<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    stream: tauri::ipc::Channel<()>,
) -> Result<(), String> {
    require_terminal_window(&window)?;
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    window
        .run_on_main_thread(move || {
            let result: Result<(), &str> = super::MAIN_DRIVER.with_borrow(|slot| {
                let driver = slot.upgrade().ok_or("Shared Eva is unavailable.")?;
                *driver.work_card_subscriber.borrow_mut() = Some(stream);
                driver.notify_work_card();
                Ok(())
            });
            let _ = sender.try_send(result);
        })
        .map_err(|_| "Eva could not reach the window.")?;
    receiver
        .recv()
        .await
        .ok_or("Eva could not reach the window.")??;
    Ok(())
}

/// Dispatch only bounded local actions to the GTK owner. The main thread does
/// not wait for terminal worker locks, network, daemon I/O or task execution.
#[tauri::command]
pub(crate) async fn eva_work_card<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    action: Action,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    workspace: tauri::State<'_, Workspace>,
) -> Result<View, String> {
    require_terminal_window(&window)?;
    let verification = prepare_workspace_materials(&window, &workspace, &action).await;
    if let Err(error) = &verification {
        if !matches!(action, Action::SubmitWorkspaceContext { .. }) {
            return Err(error.clone());
        }
    }
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let sessions = sessions.inner().clone();
    let desktop = window.clone();
    window
        .run_on_main_thread(move || {
            let result = (|| {
                if !matches!(action, Action::Snapshot {}) && !desktop.is_focused().unwrap_or(false)
                {
                    return Err("Focus the Aether window to use Eva.".into());
                }
                let Some(state) = MAIN_SLOT.with_borrow(|slot| slot.upgrade()) else {
                    return if matches!(action, Action::Snapshot {}) {
                        Ok(View::default())
                    } else {
                        Err("Shared Eva is unavailable.".into())
                    };
                };
                let mut state = state.borrow_mut();
                if state.closing {
                    return Err("Eva is leaving this window.".into());
                }
                let super::Companion { client, card, .. } = &mut *state;
                let Some(host) = client else {
                    if !matches!(action, Action::Snapshot {}) {
                        return Err("Eva is connecting. Try again in a moment.".into());
                    }
                    return Ok(View {
                        available: true,
                        status: card.resident_status.clone(),
                        resident_status: card.resident_status.clone(),
                        ..Default::default()
                    });
                };
                if matches!(action, Action::Snapshot {}) {
                    return Ok(card.view(host));
                }
                if matches!(action, Action::LocatePreviousOwner {}) {
                    if !host.gate.admits_work_card() {
                        return Err("Eva is not connected.".into());
                    }
                    host.locate_previous_owner()?;
                    return Ok(card.view(host));
                }
                let mut sessions = sessions
                    .try_lock()
                    .map_err(|_| "The terminal is busy. Try again.")?;
                let result = match verification {
                    Ok(Some(VerifiedMaterials::Saved(proof))) => {
                        let identity = proof.identity.clone();
                        desktop
                            .state::<Workspace>()
                            .with_eva_material_owner(&identity, || {
                                card.execute(
                                    host,
                                    &mut sessions,
                                    action,
                                    Some(VerifiedMaterials::Saved(proof)),
                                )
                            })
                    }
                    Ok(proof) => card.execute(host, &mut sessions, action, proof),
                    Err(error) => {
                        if let Action::SubmitWorkspaceContext {
                            scope_revision,
                            packet_id,
                            ..
                        } = action
                        {
                            let _ = card.execute(
                                host,
                                &mut sessions,
                                Action::CancelWorkspaceContext {
                                    scope_revision,
                                    packet_id,
                                },
                                None,
                            );
                        }
                        Err(error)
                    }
                };
                if result.is_ok() {
                    // Local review and consent deadlines also advance when the
                    // daemon has no response yet.
                    super::MAIN_DRIVER.with_borrow(|slot| {
                        if let Some(driver) = slot.upgrade() {
                            driver.wake.notify();
                        }
                    });
                }
                result
            })();
            let _ = sender.try_send(result);
        })
        .map_err(|_| "Eva could not reach the window.")?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "Eva could not reach the window.".to_owned())?
}

#[derive(Clone)]
pub(crate) struct TaskReport {
    id: String,
    state: companion_host::AgentTaskState,
    validation: companion_host::AgentValidation,
    binding: Option<jterm_core::agent_task::EvaTaskBinding>,
    progress: Option<(String, u64, u64)>,
    received_at: Instant,
}

impl TaskReport {
    fn new(
        id: String,
        state: jterm_core::agent_task::TaskStatus,
        validation: jterm_core::agent_task::TaskValidationStatus,
    ) -> Self {
        use companion_host::{AgentTaskState as S, AgentValidation as V};
        use jterm_core::agent_task::{TaskStatus, TaskValidationStatus};
        Self {
            id,
            binding: None,
            progress: None,
            received_at: Instant::now(),
            state: match state {
                TaskStatus::Created => S::Created,
                TaskStatus::Starting => S::Starting,
                TaskStatus::Working => S::Working,
                TaskStatus::WaitingForApproval => S::WaitingForApproval,
                TaskStatus::WaitingForHuman => S::WaitingForHuman,
                TaskStatus::ReadyForReview => S::ReadyForReview,
                TaskStatus::Completed => S::Completed,
                TaskStatus::Failed => S::Failed,
                TaskStatus::Cancelled => S::Cancelled,
                TaskStatus::Archived => S::Archived,
            },
            validation: match validation {
                TaskValidationStatus::NotRun => V::NotRun,
                TaskValidationStatus::Running => V::Running,
                TaskValidationStatus::Passed => V::Passed,
                TaskValidationStatus::Failed => V::Failed,
                TaskValidationStatus::Inconclusive => V::Inconclusive,
                TaskValidationStatus::Cancelled => V::Cancelled,
            },
        }
    }

    pub(crate) fn from_snapshot(
        snapshot: &jterm_core::agent_workspace::NativeSnapshot,
    ) -> Option<Self> {
        if snapshot.interrupted || snapshot.namespace != "aether:workspace-native" {
            return None;
        }
        let mut report = Self::new(
            snapshot.task.id.to_string(),
            snapshot.task.status,
            snapshot.task.validation.status,
        );
        report.binding = snapshot.task.eva_handoff.clone();
        if snapshot.is_running_native()
            && snapshot.task.status == jterm_core::agent_task::TaskStatus::Working
            && snapshot.task.validation.status
                != jterm_core::agent_task::TaskValidationStatus::Running
        {
            report.progress = snapshot
                .runtime_epoch
                .zip(snapshot.native_progress)
                .filter(|(_, cursor)| cursor.task_id == snapshot.task.id)
                .map(|(runtime, cursor)| {
                    (runtime.to_string(), cursor.epoch.get(), cursor.sequence)
                });
        }
        Some(report)
    }

    fn publish(&self, host: &mut SharedHost) {
        if !progress::receipt_current(self.received_at, Instant::now()) {
            return;
        }
        if let Some(binding) = &self.binding {
            let Some(operation) = host.handoffs.operation_for_task(&self.id) else {
                return;
            };
            let Some(origin) = host.handoffs.origin(operation) else {
                return;
            };
            if !progress::matches_binding(binding, operation, origin, host.gate.host_id()) {
                return;
            }
        }
        host.agent_task_status(&self.id, self.state, self.validation);
        if self.binding.is_some() {
            if let Some((runtime, epoch, sequence)) = &self.progress {
                host.agent_task_progress(&self.id, runtime, *epoch, *sequence);
            }
        }
    }
}

pub(crate) async fn reserve_handoff<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    operation: String,
) -> Result<ContextRef, String> {
    let sessions = window.state::<Arc<Mutex<LocalSessions>>>().inner().clone();
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let result = (|| {
                if !owner.is_focused().unwrap_or(false) || !companion_host::identifier(&operation) {
                    return Err("Focus the task composer and open the current Eva draft.".into());
                }
                let state = MAIN_SLOT
                    .with_borrow(|slot| slot.upgrade())
                    .ok_or("Eva is not connected.")?;
                let mut state = state.borrow_mut();
                if state.closing {
                    return Err("Eva is leaving this window.".into());
                }
                let super::Companion { client, card, .. } = &mut *state;
                let host = client.as_mut().ok_or("Eva is not connected.")?;
                let shell = sessions
                    .try_lock()
                    .map_err(|_| "The terminal is busy. Try again.")?
                    .companion_shell();
                card.update(host, shell.as_ref());
                let origin = card.exact_handoff(&operation)?.context.clone();
                if !card.handoff_opened
                    || card.handoff_saving.is_some()
                    || !host.gate.admits_work_card()
                {
                    return Err(
                        "Open the current Eva task composer before saving its draft.".into(),
                    );
                }
                card.handoff_saving = Some(operation);
                Ok(origin)
            })();
            let _ = sender.try_send(result);
        })
        .map_err(|_| "Eva could not reach the task composer.")?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "Eva could not reach the task composer.".to_owned())?
}

pub(crate) fn report_task<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    operation: Option<String>,
    report: Option<TaskReport>,
) {
    if operation.is_none() && report.is_none() {
        return;
    }
    let _ = window.run_on_main_thread(move || {
        let Some(state) = MAIN_SLOT.with_borrow(|slot| slot.upgrade()) else {
            return;
        };
        let mut state = state.borrow_mut();
        let super::Companion { client, card, .. } = &mut *state;
        let Some(host) = client.as_mut() else {
            return;
        };
        if let Some(operation) = operation {
            if card.handoff_saving.as_ref() != Some(&operation) {
                return;
            }
            card.handoff_saving = None;
            if let Some(report) = &report {
                host.handoff_created(&operation, &report.id);
                card.handoff = None;
                card.handoff_opened = false;
            } else if card.handoff.is_none() {
                host.handoff_unavailable(&operation, "task_draft_unconfirmed");
            }
        }
        if let Some(report) = report {
            report.publish(host);
        }
        // A new task can be the only reason to schedule the background
        // observer after its native view has been closed.
        if let Some(driver) = super::MAIN_DRIVER.with_borrow(|slot| slot.upgrade()) {
            driver.wake.notify();
        }
    });
}

pub(crate) async fn project_scope<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
) -> Result<ContextRef, String> {
    project_change(window, true, None, |scope, _| Ok(scope.clone())).await
}

async fn archived_failure<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    context: ContextRef,
    conversation: String,
    reference: String,
    expected_mission_revision: Option<u64>,
) -> Result<VerifiedMaterials, String> {
    let project = context
        .project_id
        .ok_or("Choose the failed command's Mission in Eva first.")?;
    let sessions = window.state::<Arc<Mutex<LocalSessions>>>().inner().clone();
    let terminal = crate::run_bridge(sessions, move |sessions| {
        sessions.companion_review_terminal(&context.pane_id)
    })
    .await?;
    tauri::async_runtime::spawn_blocking(move || {
        let review = review_archived_failure(
            &project,
            ConversationId(conversation),
            context.revision,
            &terminal.1,
            &reference,
            expected_mission_revision,
        )?;
        Ok(VerifiedMaterials::ArchivedFailure {
            mission_revision: review.mission_revision,
            reference,
            terminal,
            packet: eva_packet(project, review.context)?,
        })
    })
    .await
    .map_err(|_| "The execution journal reader stopped.".to_owned())?
}

async fn prepare_workspace_materials<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    workspace: &Workspace,
    action: &Action,
) -> Result<Option<VerifiedMaterials>, String> {
    let (context, origin, revision, conversation) = match action {
        Action::ReviewFailedOutput {
            scope_revision,
            target: Some(FailureReviewTarget::Archived { reference }),
        } => {
            let scope_revision = *scope_revision;
            let (context, conversation) =
                project_change(window, true, None, move |context, card| {
                    if context.revision != scope_revision {
                        return Err("The selected Eva project changed. Review again.".into());
                    }
                    let conversation = card
                        .conversation
                        .id()
                        .ok_or("Wait for Eva to identify this conversation.")?;
                    Ok((context.clone(), conversation.to_owned()))
                })
                .await?;
            return archived_failure(window, context, conversation, reference.clone(), None)
                .await
                .map(Some);
        }
        Action::ReviewFailedOutput {
            scope_revision,
            target,
        } => {
            let context = project_scope(window).await?;
            if context.revision != *scope_revision {
                return Err("The selected Eva project changed. Review again.".into());
            }
            let project = context
                .project_id
                .ok_or("Choose the failed command's Mission in Eva first.")?;
            let mission = workspace.eva_failed_output_mission(project).await?;
            return Ok(Some(VerifiedMaterials::FailedOutput {
                mission,
                target: target.clone(),
            }));
        }
        Action::ReviewWorkspaceContext {
            scope_revision,
            identity,
            revision,
        } => {
            let context = project_scope(window).await?;
            if context.revision != *scope_revision {
                return Err("The selected Eva project changed. Review again.".into());
            }
            let number = revision
                .parse::<u64>()
                .ok()
                .filter(|number| *number > 0 && number.to_string() == *revision)
                .ok_or("Save the current Workspace context before reviewing it.")?;
            let project = context
                .project_id
                .ok_or("Choose the task's project in Eva first.")?;
            return workspace
                .reviewed_eva_materials(identity.clone(), number, project, None)
                .await
                .map(|proof| Some(VerifiedMaterials::Saved(proof)));
        }
        Action::SubmitWorkspaceContext {
            scope_revision,
            packet_id,
            ..
        } => {
            let revision = *scope_revision;
            let packet_id = packet_id.clone();
            project_change(window, true, None, move |context, card| {
                let review = card
                    .workspace_review
                    .as_ref()
                    .filter(|pending| {
                        context.revision == revision
                            && pending.review.ready(context, &packet_id, Instant::now())
                    })
                    .ok_or("The selected Workspace review is no longer current.")?;
                Ok((
                    context.clone(),
                    review.origin.clone(),
                    review.review.packet().revision,
                    review.review.packet().conversation.clone(),
                ))
            })
            .await?
        }
        _ => return Ok(None),
    };
    let project = context
        .project_id
        .clone()
        .ok_or("Choose the task's project in Eva first.")?;
    match origin {
        WorkspaceReviewOrigin::Saved {
            identity,
            mission_revision,
        } => workspace
            .reviewed_eva_materials(identity, revision, project, Some(mission_revision))
            .await
            .map(|proof| Some(VerifiedMaterials::Saved(proof))),
        WorkspaceReviewOrigin::FailedOutput {
            mission_revision,
            target,
        } => {
            let mission = workspace.eva_failed_output_mission(project).await?;
            if mission.revision != mission_revision {
                return Err("The saved Mission changed. Review the failed output again.".into());
            }
            Ok(Some(VerifiedMaterials::FailedOutput { mission, target }))
        }
        WorkspaceReviewOrigin::ArchivedFailure {
            mission_revision,
            reference,
            ..
        } => archived_failure(
            window,
            context,
            conversation,
            reference,
            Some(mission_revision),
        )
        .await
        .map(Some),
    }
}

pub(crate) async fn attention_scope<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
) -> Result<ContextRef, String> {
    with_attention_scope(window, |scope| Ok(scope.clone())).await
}

pub(crate) async fn with_attention_scope<R: tauri::Runtime, T: Send + 'static>(
    window: &WebviewWindow<R>,
    finish: impl FnOnce(&ContextRef) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    project_change(window, false, None, move |scope, _| finish(scope)).await
}

pub(crate) async fn apply_project<R: tauri::Runtime>(
    window: &WebviewWindow<R>,
    original: ContextRef,
    project: Option<VerifiedProject>,
) -> Result<(), String> {
    project_change(window, true, Some((original, project)), |_, _| Ok(())).await
}

async fn project_change<R: tauri::Runtime, T: Send + 'static>(
    window: &WebviewWindow<R>,
    require_shell: bool,
    change: Option<(ContextRef, Option<VerifiedProject>)>,
    finish: impl FnOnce(&ContextRef, &Card) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let sessions = window.state::<Arc<Mutex<LocalSessions>>>().inner().clone();
    let owner = window.clone();
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    window.run_on_main_thread(move || {
        let result = (|| {
            if !owner.is_focused().unwrap_or(false) {
                return Err("Focus the Aether window to review Eva's workspace context.".into());
            }
            let slot = MAIN_SLOT.with_borrow(|slot| slot.upgrade()).ok_or("Eva is not connected.")?;
            let mut state = slot.borrow_mut();
            if state.closing {
                return Err("Eva is leaving this window.".into());
            }
            let super::Companion { client, card, .. } = &mut *state;
            let host = client.as_mut().filter(|host| host.gate.admits_work_card()).ok_or("Eva is not connected.")?;
            let sessions = sessions.try_lock().map_err(|_| "The terminal is busy. Try again.")?;
            let shell = sessions.companion_shell();
            if require_shell && shell.is_none() {
                return Err("Open a local shell to select an Eva project.".into());
            }
            card.update(host, shell.as_ref());
            let scope = card.context.as_ref().cloned().ok_or("The active terminal changed.")?;
            if let Some((original, project)) = change {
                let shell = shell.as_ref().ok_or("The active terminal changed.")?;
                if scope != original {
                    return Err("The terminal changed while Workspace verified the project. Choose again.".into());
                }
                let new_id = project.as_ref().map(|project| project.id.as_str());
                if scope.project_id.as_deref() != new_id {
                    card.projects.retain(|pane, _| sessions.retains_companion_shell(pane));
                    let commands_before_switch = card.task.as_ref().map_or(0, |(_, sequence, _)| *sequence);
                    if let Some(line) = card.lines.back().filter(|line| line.pending) {
                        host.send(Request::DialogueCancel { turn_id: line.id.clone() });
                    }
                    card.projects.insert(shell.session.clone(), PaneProject { project, commands_before_switch });
                    card.update(host, Some(shell));
                }
            }
            finish(&scope, card)
        })();
        let _ = sender.try_send(result);
    }).map_err(|_| "Eva could not reach the window.")?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "Eva could not reach the window.".to_owned())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plan_draft_never_inherits_active_or_unconfirmed_conversation_selection() {
        let mut card = Card::default();
        assert!(card.plan_draft_consent().is_ok());
        card.selection_grant_pending = Some("grant-turn".into());
        assert!(card.plan_draft_consent().is_err());
        // Status queued before the 30-minute grant cannot make the following
        // goal-only action inherit that material, even after an older grant.
        card.observe_selection_grant(None, None);
        assert!(card.selection_grant_pending.is_some());
        card.observe_selection_grant(Some(30 * 60 * 1000), Some("older-turn"));
        card.observe_selection_grant(None, None);
        assert!(card.selection_grant_pending.is_some());
        assert!(card.plan_draft_consent().is_err());
        card.observe_selection_grant(Some(30 * 60 * 1000), Some("grant-turn"));
        assert!(card.selection_grant_pending.is_none() && card.selection_granted);
        assert!(card.plan_draft_consent().is_err());
        // The check itself neither revokes nor consumes ordinary Send consent.
        assert!(card.selection_granted);
        card.clear_selection_grant();
        assert!(card.plan_draft_consent().is_ok());
        card.observe_selection_grant(Some(1), None);
        card.observe_selection_grant(None, None);
        assert!(card.plan_draft_consent().is_ok());
    }

    #[test]
    fn plan_draft_review_accepts_only_its_own_completed_turn_and_scope() {
        let context = ContextRef {
            host_id: "fixture-host".into(),
            pane_id: "fixture-pane".into(),
            task_id: None,
            project_id: Some("mission:fixture".into()),
            revision: 2,
        };
        let goal = "Check the build and repair verified regressions";
        let prompt = plan_draft::prompt(
            goal,
            jterm_core::review_input::contains_noncontrol_visual_spoofing,
        )
        .unwrap();
        let reply = r#"{"tasks":[{"id":"inspect","role":"testing","description":"Record the failing build evidence","dependencies":[]},{"id":"repair","role":"coding","description":"Repair the verified failure","dependencies":["inspect"]}]}"#;
        let rendered =
            format!("{reply}\n\n理由：Untrusted plan draft for explicit human review only.");
        let stale = ContextRef {
            revision: 3,
            ..context.clone()
        };
        let mut draft = PlanDraft::pending(context.clone(), "fixture-draft-turn".into());
        assert!(draft
            .finish(
                &stale,
                "fixture-draft-turn",
                Some(reply),
                jterm_core::review_input::contains_noncontrol_visual_spoofing
            )
            .is_none());
        assert!(draft
            .finish(
                &context,
                "other-turn",
                Some(reply),
                jterm_core::review_input::contains_noncontrol_visual_spoofing
            )
            .is_none());
        assert!(draft.view(&context).unwrap().pending);
        assert!(draft.view(&context).unwrap().tasks.is_empty());
        assert!(draft
            .finish(
                &context,
                "fixture-draft-turn",
                Some(&rendered),
                jterm_core::review_input::contains_noncontrol_visual_spoofing
            )
            .is_some());
        assert_eq!(draft.view(&context).unwrap().tasks.len(), 2);
        assert_eq!(
            draft.view(&context).unwrap().tasks[1].dependencies,
            ["inspect"]
        );
        assert!(draft
            .finish(
                &context,
                "fixture-draft-turn",
                None,
                jterm_core::review_input::contains_noncontrol_visual_spoofing
            )
            .is_none());
        if let Some(path) = std::env::var_os("AETHER_TEST_PLAN_DRAFT_RECEIPT") {
            use std::io::Write;
            let receipt = serde_json::json!({
                "goal": goal,
                "prompt": prompt,
                "provider_reply": reply,
                "rendered_reply": rendered,
                "tasks": draft.view(&context).unwrap().tasks
            });
            std::fs::OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(path)
                .unwrap()
                .write_all(&serde_json::to_vec(&receipt).unwrap())
                .unwrap();
        }
        let mut failed = PlanDraft::pending(context.clone(), "failed".into());
        assert!(failed
            .finish(
                &context,
                "failed",
                Some("Unstructured text"),
                jterm_core::review_input::contains_noncontrol_visual_spoofing
            )
            .is_some());
        assert!(!failed.view(&context).unwrap().pending);
        assert!(failed.view(&context).unwrap().tasks.is_empty());
    }

    #[test]
    fn native_activity_uses_current_scope_status_and_retires_displayed_replies() {
        let mut card = Card::default();
        card.lines.push_back(Line {
            id: "current-turn".into(),
            user: "private user text".into(),
            reply: None,
            reply_parts: Vec::new(),
            status: DialogueStatus::PREPARING.text,
            pending: true,
            editable_failure: false,
            phase: DialogueStatus::PREPARING.state,
            displayed: false,
        });
        assert_eq!(card.activity_status(), None);
        card.context = Some(ContextRef {
            host_id: "aether".into(),
            pane_id: "pane".into(),
            task_id: None,
            project_id: None,
            revision: 1,
        });
        assert_eq!(card.activity_status(), Some("Preparing your message…"));
        for wire in [
            "waiting_provider",
            "using_tool_search_memory",
            "provider_Timeout",
            "stale_context",
            "provider_CredentialMissing",
        ] {
            let status = DialogueStatus::from_wire(wire);
            card.lines.back_mut().unwrap().set_status(status);
            assert_eq!(card.activity_status(), Some(status.text));
            assert!(!card
                .activity_status()
                .unwrap()
                .contains("private user text"));
        }
        card.lines
            .back_mut()
            .unwrap()
            .set_status(DialogueStatus::from_wire("generated"));
        assert_eq!(card.activity_status(), Some("Reply ready"));
        card.lines.back_mut().unwrap().displayed = true;
        assert_eq!(card.activity_status(), None);
        card.lines
            .back_mut()
            .unwrap()
            .set_status(DialogueStatus::from_wire("cancelled"));
        assert_eq!(card.activity_status(), None);
        card.context = None;
        assert_eq!(card.activity_status(), None);
    }

    #[test]
    fn appearance_changes_are_explicit_validated_and_reject_stale_controls() {
        let view = SharedAppearance {
            skin: "cat".into(),
            motion: "calm".into(),
            quiet: false,
            night: false,
        };
        assert!(view
            .change(&view, "cat".into(), "calm".into())
            .unwrap()
            .is_none());
        for skin in companion_host::atlas::Skin::ALL {
            for motion in ["static", "calm", "full"] {
                let request = view
                    .change(&view, skin.key().into(), motion.into())
                    .unwrap();
                if skin.key() == "cat" && motion == "calm" {
                    continue;
                }
                assert!(
                    matches!(request, Some(Request::Appearance { skin:s,motion:m }) if s==skin.key() && m==motion)
                );
            }
        }
        for (skin, motion) in [
            ("dog", "calm"),
            ("cat", "fast"),
            ("night_cat", "full"),
            ("fox", ""),
        ] {
            assert!(view.change(&view, skin.into(), motion.into()).is_err());
        }
        let mut previous: SharedAppearance =
            serde_json::from_value(serde_json::to_value(&view).unwrap()).unwrap();
        previous.night = true;
        assert!(view.change(&previous, "fox".into(), "full".into()).is_err());
        let mut value = serde_json::json!({"operation":"appearance","expected":view,"skin":"ghost","motion":"static"});
        assert!(serde_json::from_value::<Action>(value.clone()).is_ok());
        value["expected"]["pane"] = serde_json::json!("not allowed");
        assert!(serde_json::from_value::<Action>(value).is_err());
    }

    #[test]
    fn owner_location_action_can_only_request_the_current_native_diagnostic() {
        let command = serde_json::json!({"operation": "locate_previous_owner"});
        assert!(matches!(
            serde_json::from_value::<Action>(command.clone()),
            Ok(Action::LocatePreviousOwner {})
        ));
        for field in ["owner", "workspace", "revision", "output"] {
            let mut untrusted = command.clone();
            untrusted[field] = serde_json::json!("injected");
            assert!(serde_json::from_value::<Action>(untrusted).is_err());
        }
    }

    #[test]
    fn work_card_presence_accepts_only_follow_and_stay() {
        let parse = |value| serde_json::from_value::<Action>(value);
        assert!(matches!(
            parse(serde_json::json!({"operation": "presence", "mode": "follow_me"})),
            Ok(Action::Presence {
                mode: PresenceMode::FollowMe
            })
        ));
        assert!(matches!(
            parse(serde_json::json!({"operation": "presence", "mode": "stay_here"})),
            Ok(Action::Presence {
                mode: PresenceMode::StayHere
            })
        ));
        assert!(parse(serde_json::json!({"operation": "presence", "mode": "hidden"})).is_err());
        assert!(parse(serde_json::json!({
            "operation": "presence", "mode": "stay_here", "owner": "untrusted"
        }))
        .is_err());
    }

    #[test]
    fn project_conversation_choices_cannot_supply_native_identity() {
        for operation in [
            "continue_original_conversation",
            "start_project_conversation",
            "original_conversation_unavailable",
        ] {
            let valid = serde_json::json!({"operation": operation, "scope_revision": 4});
            assert!(serde_json::from_value::<Action>(valid.clone()).is_ok());
            for field in ["pane", "epoch", "project", "conversation_id"] {
                let mut invalid = valid.clone();
                invalid[field] = serde_json::json!("substituted");
                assert!(serde_json::from_value::<Action>(invalid).is_err());
            }
        }
    }

    #[test]
    fn failed_message_edit_is_bound_to_the_visible_turn_and_current_scope() {
        let mut card = Card {
            context: Some(ContextRef {
                host_id: "aether".into(),
                pane_id: "pane".into(),
                task_id: Some("task".into()),
                project_id: Some("project".into()),
                revision: 4,
            }),
            ..Card::default()
        };
        card.conversation.observe("dialog".into(), false);
        card.lines.push_back(Line {
            id: "failed".into(),
            user: "Original question".into(),
            reply: None,
            reply_parts: Vec::new(),
            status: DialogueStatus::from_wire("provider_Timeout").text,
            pending: false,
            editable_failure: work_card::editable_dialogue_failure("provider_Timeout"),
            phase: DialogueStatus::from_wire("provider_Timeout").state,
            displayed: false,
        });
        let scope = EditScope {
            scope_revision: 4,
            conversation_id: "dialog".into(),
        };
        assert!(card.can_edit_failure("failed", &scope));
        assert!(!card.can_edit_failure("another-turn", &scope));
        for status in [
            "waiting_provider",
            "generated",
            "cancelled",
            "stale_context",
        ] {
            assert!(!work_card::editable_dialogue_failure(status));
        }
        card.selection = Some(SelectionReview {
            origin: SelectionOrigin::FailedCommand { sequence: 7 },
            started: Instant::now(),
            source: "review".into(),
            text: "separately reviewed".into(),
            received: None,
        });
        assert!(!card.can_edit_failure("failed", &scope));
        card.selection = None;
        card.context.as_mut().unwrap().revision = 5;
        assert!(!card.can_edit_failure("failed", &scope));
        card.context.as_mut().unwrap().revision = 4;
        card.conversation.begin_reset(Instant::now()).unwrap();
        assert!(!card.can_edit_failure("failed", &scope));
        card.conversation.observe("next-dialog".into(), false);
        assert!(!card.can_edit_failure("failed", &scope));
    }

    #[test]
    fn failed_message_edit_bridge_can_only_select_the_turn_and_scope() {
        let valid = serde_json::json!({
            "operation": "edit_and_resend",
            "id": "failed",
            "scope": {"scope_revision": 4, "conversation_id": "dialog"},
        });
        assert!(matches!(
            serde_json::from_value::<Action>(valid.clone()),
            Ok(Action::EditAndResend { .. })
        ));
        for field in ["text", "share", "model", "context"] {
            let mut invalid = valid.clone();
            invalid[field] = serde_json::json!("cannot be supplied by the webview");
            assert!(serde_json::from_value::<Action>(invalid).is_err());
        }
        assert!(matches!(
            serde_json::from_value::<Action>(serde_json::json!({
                "operation":"send", "text":"normal manual send",
            })),
            Ok(Action::Send {
                edit_scope: None,
                ..
            })
        ));
    }

    #[test]
    fn webview_has_no_raw_context_credential_or_shell_action() {
        for data in [
            serde_json::json!({"operation":"run_shell","text":"printf fake"}),
            serde_json::json!({"operation":"get_credential"}),
            serde_json::json!({"operation":"send","text":"hello","share":null,"context":{"task_id":"other"}}),
            serde_json::json!({"operation":"review_selection","selection":{
                "owner":{"session":"window","epoch":1,"generation":1},
                "revision":"1","anchor":1,"active":4,"text":"substituted"
            }}),
        ] {
            assert!(serde_json::from_value::<Action>(data).is_err());
        }
        let valid = serde_json::json!({"operation":"review_selection","selection":{
            "owner":{"session":"window","epoch":1,"generation":1},
            "revision":"1","anchor":1,"active":4
        }});
        assert!(matches!(
            serde_json::from_value::<Action>(valid),
            Ok(Action::ReviewSelection { .. })
        ));
    }
}
