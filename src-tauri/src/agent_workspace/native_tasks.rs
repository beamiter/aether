//! Exact native task and approval views over the shared Workspace owner.
use jterm_core::{
    agent_task::{
        AgentProvider, ApprovalDecision, ApprovalId, CodexAppServerApproval, CreateWorktreeRequest,
        NativePromptPolicy, NewTask, TaskBrief, TaskManager, TaskStatus, TaskValidationRecipe,
        TaskValidationStatus, WorktreeService,
    },
    agent_workspace::{
        native_worktrees_directory, task_id, ConversationId, NativeAction, NativeControlLease,
        NativeDraft, NativeFollowUpText, NativeLaunch, NativeLaunchContext, NativeRepairEvidence,
        NativeRepairReceipt, NativeRepairResolutionOutcome, NativeRepairResolutionReview,
        NativeSnapshot, NativeTaskMutation, WorkspaceAttention, WorkspaceClient,
        WorkspaceCommand as Command, WorkspaceReply,
    },
};
use std::path::PathBuf;
use uuid::Uuid;

mod context;
#[cfg(target_os = "linux")]
pub(crate) use context::eva_packet;

const NAMESPACE: &str = "aether:workspace-native";
const PAGE_ROWS: usize = 24;
const VERIFICATION_SHELL: &str = "/bin/sh";

#[derive(Clone, Copy, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum VerificationShell {
    #[default]
    Posix,
    Jsh,
}

impl VerificationShell {
    fn recipe(
        self,
        command: Option<&str>,
        application_path: Option<&std::ffi::OsStr>,
    ) -> Result<Option<TaskValidationRecipe>, String> {
        let Some(command) = command else {
            return Ok(None);
        };
        let shell = match self {
            Self::Posix => VERIFICATION_SHELL.to_owned(),
            Self::Jsh => jterm_core::host::resolve_configured_program("jsh", application_path)
                .and_then(|path| path.canonicalize().ok())
                .filter(|path| path.file_name() == Some(std::ffi::OsStr::new("jsh")))
                .ok_or(
                    "Install a canonical jsh executable on the local application PATH before choosing jsh verification",
                )?
                .into_os_string()
                .into_string()
                .map_err(|_| "The local jsh executable path cannot be represented exactly")?,
        };
        TaskValidationRecipe::new(command, shell).map(Some)
    }
}

#[derive(Clone, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Identity {
    task: ConversationId,
    incarnation: String,
    generation: u32,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, tag = "operation", rename_all = "snake_case")]
pub(crate) enum Action {
    List {
        before: Option<String>,
    },
    Start {
        title: String,
        repository: String,
        goal: String,
        consent: bool,
        verification: Option<String>,
        #[serde(default)]
        verification_shell: VerificationShell,
    },
    SaveDraft {
        title: String,
        repository: String,
        goal: String,
        verification: Option<String>,
        #[serde(default)]
        verification_shell: VerificationShell,
    },
    #[cfg(target_os = "linux")]
    SaveEvaDraft {
        operation_id: String,
        title: String,
        repository: String,
        goal: String,
        verification: Option<String>,
        #[serde(default)]
        verification_shell: VerificationShell,
    },
    Open {
        task: ConversationId,
    },
    #[cfg(target_os = "linux")]
    OpenEvaAttention {
        ticket: Uuid,
    },
    Observe {
        identity: Identity,
    },
    Decide {
        identity: Identity,
        sequence: String,
        operation_id: String,
        decision: Decision,
    },
    Result {
        identity: Identity,
    },
    ReviewRepair {
        identity: Identity,
        source: ConversationId,
    },
    ApplyRepair {
        identity: Identity,
        review_digest: String,
    },
    ReviewRepairResolution {
        identity: Identity,
        repair_operation: String,
    },
    ResolveRepair {
        identity: Identity,
        repair_operation: String,
        review_digest: String,
    },
    Detach {
        identity: Identity,
    },
    Context {
        identity: Identity,
        choice: context::Choice,
    },
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, tag = "kind", rename_all = "snake_case")]
pub(crate) enum Decision {
    Decline {
        approval: ApprovalId,
    },
    Stop,
    Finish,
    FollowUp {
        text: String,
        consent: bool,
    },
    Verify,
    AcceptVerified,
    AcceptManual,
    LaunchDraft {
        queue_revision: String,
        consent: bool,
    },
}

#[derive(serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Reply {
    Catalog {
        rows: Vec<Row>,
        next_before: Option<String>,
    },
    Task {
        task: Box<TaskView>,
    },
    Result {
        result: Box<ResultView>,
    },
    RepairReview {
        review: serde_json::Value,
    },
    RepairApplied {
        receipt: serde_json::Value,
    },
    RepairResolutionReview {
        review: serde_json::Value,
    },
    RepairResolved {
        receipt: serde_json::Value,
        task: Box<TaskView>,
    },
    Context {
        context: Box<context::ContextView>,
    },
    ContextPreview {
        preview: Box<context::HandoffView>,
    },
    ContextDraft {
        draft: Box<context::HandoffView>,
    },
    Ack,
}

#[derive(serde::Serialize)]
pub(crate) struct Row {
    id: ConversationId,
    title: String,
}

#[derive(serde::Serialize)]
pub(crate) struct TaskView {
    identity: Identity,
    sequence: String,
    title: String,
    status: &'static str,
    worktree: PathBuf,
    branch: String,
    detail: Option<String>,
    output: String,
    truncated: bool,
    controlled: bool,
    can_stop: bool,
    can_finish: bool,
    can_inspect: bool,
    follow_up_ready: Option<bool>,
    draft_goal: Option<String>,
    approvals: Vec<CodexAppServerApproval>,
    verification: VerificationView,
    #[serde(skip_serializing_if = "Option::is_none")]
    pending_repair_operation: Option<String>,
    #[cfg(target_os = "linux")]
    #[serde(skip)]
    pub(super) eva_report: Option<crate::companion::work_card::TaskReport>,
}

#[derive(serde::Serialize)]
struct VerificationView {
    recipe: Option<String>,
    shell: Option<String>,
    status: &'static str,
    output: String,
    truncated: bool,
    can_start: bool,
}

#[derive(serde::Serialize)]
pub(crate) struct ResultView {
    identity: Identity,
    sequence: String,
    status: String,
    diff: String,
    truncated: bool,
    validation: String,
    can_accept: bool,
    can_accept_review: bool,
    can_review_repair: bool,
    detail: Option<String>,
}

enum Review {
    Verified(u64),
    Manual { sequence: u64, fingerprint: String },
}

struct ReviewedRepair {
    evidence: NativeRepairEvidence,
    digest: String,
}

struct View {
    identity: Identity,
    token: String,
    sequence: u64,
    confirmed: bool,
    runtime_epoch: Option<Uuid>,
    control: Option<NativeControlLease>,
    reviewed: Option<Review>,
    repair: Option<ReviewedRepair>,
    pending_repair_operation: Option<String>,
    resolution: Option<NativeRepairResolutionReview>,
    context_preview: Option<jterm_core::agent_workspace::WorkspaceHandoff>,
}

#[derive(PartialEq, Eq)]
struct Description {
    eva_operation: Option<String>,
    #[cfg(feature = "eva-handoff-recovery")]
    eva_binding: Option<jterm_core::agent_task::EvaTaskBinding>,
    title: String,
    repository: String,
    goal: String,
    verification: Option<String>,
    verification_shell: VerificationShell,
}

struct Prepared {
    description: Description,
    mode: Admission,
    launch: NativeLaunch,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Admission {
    Start,
    Draft,
}

#[derive(Default)]
pub(super) struct Tasks {
    client: Option<WorkspaceClient>,
    active: Option<View>,
    prepared: Option<Prepared>,
    generation: u32,
}

impl Tasks {
    #[cfg(target_os = "linux")]
    pub(super) fn check_material_selection(&self, identity: &Identity) -> Result<(), String> {
        self.selected_confirmed(identity).map(|_| ())
    }

    #[cfg(target_os = "linux")]
    pub(super) fn reviewed_eva_materials(
        &mut self,
        identity: Identity,
        revision: u64,
        project: String,
        mission_revision: Option<u64>,
    ) -> Result<super::EvaMaterialProof, String> {
        let snapshot = self.inspect_selected(&identity)?;
        if snapshot.ownership_locked {
            return Err(
                "Open the selected local Workspace task before reviewing its materials.".into(),
            );
        }
        let mission_revision = match mission_revision {
            Some(revision) => revision,
            None => match self.request(Command::ReadMission {
                id: project.clone(),
            })? {
                WorkspaceReply::Mission { mission, .. }
                    if mission.id == project && super::eva_projects::eligible_mission(&mission) =>
                {
                    mission.revision
                }
                _ => return Err("Workspace did not verify the selected Eva project.".into()),
            },
        };
        let response = self.request(Command::ReadReviewedContext {
            id: identity.task.clone(),
            expected_revision: revision,
            expected_cwd: snapshot.row().cwd,
            expected_mission: project.clone(),
            expected_mission_revision: mission_revision,
            expected_incarnation: identity.incarnation.clone(),
        })?;
        let WorkspaceReply::Context { context } = response else {
            return Err("Workspace did not return the reviewed materials.".into());
        };
        if context.conversation != identity.task || context.revision != revision {
            return Err("The saved Workspace materials changed. Review again.".into());
        }
        let packet = eva_packet(project, context)?;
        Ok(super::EvaMaterialProof {
            identity,
            mission_revision,
            packet,
        })
    }

    pub(super) fn inspect_selected(
        &mut self,
        identity: &Identity,
    ) -> Result<NativeSnapshot, String> {
        self.selected_confirmed(identity)?;
        let snapshot = self.inspect(&identity.task)?;
        if snapshot.incarnation != identity.incarnation {
            return Err("The selected native task run changed".into());
        }
        Ok(snapshot)
    }

    pub(super) fn execute(&mut self, action: Action) -> Result<Reply, String> {
        #[cfg(feature = "eva-handoff-recovery")]
        return self.execute_with_eva_binding(action, None);
        #[cfg(not(feature = "eva-handoff-recovery"))]
        self.execute_with_eva_binding(action)
    }

    pub(super) fn execute_with_eva_binding(
        &mut self,
        action: Action,
        #[cfg(feature = "eva-handoff-recovery")] eva_binding: Option<
            jterm_core::agent_task::EvaTaskBinding,
        >,
    ) -> Result<Reply, String> {
        match action {
            Action::List { before } => self.list(before),
            Action::Start {
                title,
                repository,
                goal,
                consent,
                verification,
                verification_shell,
            } => {
                if !consent {
                    return Err(
                        "Confirm sharing the goal, optional verification command, and worktree with Codex".into(),
                    );
                }
                self.admit_task(
                    Description {
                        eva_operation: None,
                        #[cfg(feature = "eva-handoff-recovery")]
                        eva_binding: None,
                        title,
                        repository,
                        goal,
                        verification,
                        verification_shell,
                    },
                    Admission::Start,
                )
            }
            Action::SaveDraft {
                title,
                repository,
                goal,
                verification,
                verification_shell,
            } => self.admit_task(
                Description {
                    eva_operation: None,
                    #[cfg(feature = "eva-handoff-recovery")]
                    eva_binding: None,
                    title,
                    repository,
                    goal,
                    verification,
                    verification_shell,
                },
                Admission::Draft,
            ),
            #[cfg(target_os = "linux")]
            Action::SaveEvaDraft {
                operation_id,
                title,
                repository,
                goal,
                verification,
                verification_shell,
            } => {
                #[cfg(feature = "eva-handoff-recovery")]
                let eva_binding = {
                    let binding = eva_binding
                        .filter(|binding| binding.operation_id == operation_id)
                        .ok_or("The daemon did not confirm this handoff's original context")?;
                    // Reject malformed provenance before contacting Workspace or
                    // creating a worktree. Registration validates it again.
                    binding.validate().map_err(|error| error.to_string())?;
                    Some(binding)
                };
                self.admit_task(
                    Description {
                        #[cfg(feature = "eva-handoff-recovery")]
                        eva_binding,
                        eva_operation: Some(operation_id),
                        title,
                        repository,
                        goal,
                        verification,
                        verification_shell,
                    },
                    Admission::Draft,
                )
            }
            Action::Open { task } => self.open(task),
            #[cfg(target_os = "linux")]
            Action::OpenEvaAttention { .. } => {
                Err("Workspace must confirm the Eva attention item.".into())
            }
            Action::Observe { identity } => self.observe(&identity),
            Action::Decide {
                identity,
                sequence,
                operation_id,
                decision,
            } => self.decide(identity, sequence, operation_id, decision),
            Action::Result { identity } => self.result(identity),
            Action::ReviewRepair { identity, source } => self.review_repair(identity, source),
            Action::ApplyRepair {
                identity,
                review_digest,
            } => self.apply_repair(identity, review_digest),
            Action::ReviewRepairResolution {
                identity,
                repair_operation,
            } => self.review_repair_resolution(identity, repair_operation),
            Action::ResolveRepair {
                identity,
                repair_operation,
                review_digest,
            } => self.resolve_repair(identity, repair_operation, review_digest),
            Action::Detach { identity } => self.detach(&identity),
            Action::Context { identity, choice } => {
                self.selected_confirmed(&identity)?;
                if matches!(&choice, context::Choice::Use { .. }) && self.prepared.is_some() {
                    return Err(
                        "Resolve the previous task admission before opening a handoff".into(),
                    );
                }
                let view = self.active.as_mut().expect("selected task");
                let reply = context::execute(
                    &mut self.client,
                    &identity,
                    &mut view.context_preview,
                    choice,
                )?;
                if matches!(&reply, Reply::ContextDraft { .. }) {
                    self.detach(&identity)?;
                }
                Ok(reply)
            }
        }
    }

    fn detach(&mut self, identity: &Identity) -> Result<Reply, String> {
        let token = self.selected(identity)?.token.clone();
        match self.request(Command::DetachNativeView { view: token })? {
            WorkspaceReply::Ack => self.active = None,
            _ => return Err("Native task detach was not acknowledged".into()),
        }
        Ok(Reply::Ack)
    }

    fn list(&mut self, before: Option<String>) -> Result<Reply, String> {
        let before = before.as_deref().map(number).transpose()?;
        let WorkspaceReply::CatalogPage {
            rows, next_before, ..
        } = self.request(Command::CatalogPage {
            before,
            limit: PAGE_ROWS,
        })?
        else {
            return Err("Unexpected Workspace native task catalog".into());
        };
        Ok(Reply::Catalog {
            rows: rows
                .into_iter()
                .filter(|row| {
                    row.id.0.starts_with("jterm:task:") && row.facts.source_sequence.is_some()
                })
                .filter(|row| {
                    row.kind == jterm_core::agent_workspace::ConversationKind::Task && !row.archived
                })
                .map(|row| Row {
                    id: row.id,
                    title: row.title,
                })
                .collect(),
            next_before: next_before.map(|cursor| cursor.to_string()),
        })
    }

    fn available(&self) -> Result<(), String> {
        if self.active.is_some() {
            return Err("Detach the selected native task before opening another".into());
        }
        Ok(())
    }

    fn admit_task(&mut self, description: Description, mode: Admission) -> Result<Reply, String> {
        self.available()?;
        if self
            .prepared
            .as_ref()
            .is_some_and(|prepared| prepared.description != description || prepared.mode != mode)
        {
            return Err(
                "Retry the existing prepared task with its original fields and action".into(),
            );
        }
        if self.prepared.is_none() {
            // Verify the running host accepts native requests before creating a worktree.
            if !matches!(
                self.request(Command::NativeCatalog {
                    after: None,
                    limit: 1
                })?,
                WorkspaceReply::NativeCatalog { .. }
            ) {
                return Err("The Workspace host does not support native tasks".into());
            }
            let provider = AgentProvider::Codex;
            if description.title.trim().is_empty()
                || description.title.len() > 160
                || description.title.chars().any(char::is_control)
                || jterm_core::review_input::contains_visual_spoofing(&description.title)
            {
                return Err("Provide a visible task title of up to 160 bytes".into());
            }
            let verification = description.verification_shell.recipe(
                description.verification.as_deref(),
                std::env::var_os("PATH").as_deref(),
            )?;
            let brief = TaskBrief::new(&description.goal, verification)?;
            if mode == Admission::Draft
                && std::iter::once(description.title.as_str())
                    .chain(std::iter::once(brief.goal.as_str()))
                    .chain(
                        brief
                            .validation
                            .as_ref()
                            .map(|recipe| recipe.command.as_str()),
                    )
                    .any(|text| jterm_core::redact::redact_secrets(text) != text)
            {
                return Err("Remove credentials from the task title, goal or verification recipe before saving".into());
            }
            let context = NativeLaunchContext::capture(provider)?;
            let worktrees =
                WorktreeService::new(native_worktrees_directory()?).map_err(|e| e.to_string())?;
            let name = format!("aether-{}", Uuid::new_v4());
            let branch = format!("aether/{name}");
            let created = worktrees
                .create(&CreateWorktreeRequest::new(
                    &description.repository,
                    &name,
                    &branch,
                    "HEAD",
                ))
                .map_err(|e| e.to_string())?;
            let mut manager = TaskManager::new();
            let new_task = NewTask {
                title: description.title.clone(),
                provider,
                repo_root: created.repository,
                worktree_path: created.path,
                branch: created.branch,
                base_commit: created.head,
                source_context: None,
            };
            #[cfg(feature = "eva-handoff-recovery")]
            let id = match description.eva_binding.clone() {
                Some(binding) => manager.create_from_eva(new_task, brief, binding),
                None => manager.create_with_brief(new_task, brief),
            };
            #[cfg(not(feature = "eva-handoff-recovery"))]
            let id = manager.create_with_brief(new_task, brief);
            let id = id.map_err(|error| error.to_string())?;
            let task = manager
                .get(id)
                .ok_or("Prepared task was unavailable")?
                .clone();
            self.prepared = Some(Prepared {
                description,
                mode,
                launch: NativeLaunch {
                    namespace: NAMESPACE.into(),
                    task,
                    context,
                    view: Uuid::new_v4().to_string(),
                    policy: NativePromptPolicy {
                        share_command_context: true,
                        redact_secrets: true,
                    },
                },
            });
        }
        let launch = self
            .prepared
            .as_ref()
            .expect("prepared native task")
            .launch
            .clone();
        let expected = task_id(&launch.namespace, &launch.task.id.to_string())?;
        if mode == Admission::Draft {
            let source_profile = if launch.task.provider == AgentProvider::Codex {
                launch.context.codex_home
            } else {
                launch.context.claude_home
            };
            #[cfg(feature = "eva-handoff-recovery")]
            let original_binding = launch.task.eva_handoff.clone();
            let (snapshot, control) = native(self.request(Command::SaveNativeDraft {
                draft: Box::new(NativeDraft {
                    namespace: launch.namespace,
                    task: launch.task,
                    source_profile,
                }),
            })?)?;
            if snapshot.id != expected || control.is_some() {
                return Err("Workspace did not confirm the exact saved task draft".into());
            }
            #[cfg(feature = "eva-handoff-recovery")]
            if snapshot.task.eva_handoff != original_binding {
                return Err("The workspace host did not persist the Eva handoff origin".into());
            }
            return self.open(expected);
        }
        let token = launch.view.clone();
        let (snapshot, control) = native(self.request(Command::StartNative {
            launch: Box::new(launch),
        })?)?;
        if snapshot.id != expected {
            return Err("Workspace returned a different native task".into());
        }
        let result = self.install(snapshot, control, token)?;
        self.prepared = None;
        Ok(result)
    }

    fn open(&mut self, task: ConversationId) -> Result<Reply, String> {
        self.available()?;
        let original = self.inspect(&task)?;
        let token = Uuid::new_v4().to_string();
        let attach = match original.runtime_epoch {
            Some(epoch) => Command::AttachRunningNative {
                id: task.clone(),
                epoch,
                view: token.clone(),
            },
            None => Command::AttachNative {
                id: task.clone(),
                incarnation: original.incarnation.clone(),
                view: token.clone(),
            },
        };
        let (snapshot, control) = self
            .request(attach)
            .and_then(native)
            .unwrap_or((original.clone(), None));
        if snapshot.id != task || snapshot.incarnation != original.incarnation {
            return Err("Native task incarnation changed; reopen its current view".into());
        }
        let result = self.install(snapshot, control, token)?;
        if self.prepared.as_ref().is_some_and(|prepared| {
            task_id(NAMESPACE, &prepared.launch.task.id.to_string()).as_ref() == Ok(&task)
        }) {
            self.prepared = None;
        }
        Ok(result)
    }

    #[cfg(target_os = "linux")]
    pub(super) fn open_attention(&mut self, snapshot: NativeSnapshot) -> Result<Reply, String> {
        self.available()?;
        self.install(snapshot, None, Uuid::new_v4().to_string())
    }

    fn install(
        &mut self,
        snapshot: NativeSnapshot,
        control: Option<NativeControlLease>,
        token: String,
    ) -> Result<Reply, String> {
        let generation = self
            .generation
            .checked_add(1)
            .ok_or("Native task view exhausted")?;
        if control.as_ref().is_some_and(|lease| {
            lease.id != snapshot.id || lease.incarnation != snapshot.incarnation
        }) {
            return Err("Workspace returned a foreign native control lease".into());
        }
        let identity = Identity {
            task: snapshot.id.clone(),
            incarnation: snapshot.incarnation.clone(),
            generation,
        };
        self.active = Some(View {
            identity,
            token,
            sequence: snapshot.sequence,
            confirmed: true,
            runtime_epoch: snapshot.runtime_epoch,
            control,
            reviewed: None,
            repair: None,
            pending_repair_operation: None,
            resolution: None,
            context_preview: None,
        });
        self.generation = generation;
        self.project(snapshot)
    }

    fn observe(&mut self, identity: &Identity) -> Result<Reply, String> {
        self.selected(identity)?;
        let result = self.inspect(&identity.task).and_then(|snapshot| {
            if snapshot.incarnation == identity.incarnation {
                self.project(snapshot)
            } else {
                // A new incarnation is fresh evidence for the same task, with
                // a new view identity and no authority from the old host.
                self.install(snapshot, None, Uuid::new_v4().to_string())
            }
        });
        self.withdraw_after_error(&result);
        result
    }

    fn withdraw_after_error<T>(&mut self, result: &Result<T, String>) {
        if result.is_err() {
            if let Some(view) = &mut self.active {
                view.confirmed = false;
                view.reviewed = None;
                view.repair = None;
                view.resolution = None;
                view.context_preview = None;
            }
        }
    }

    fn host_action(&mut self, command: Command) -> Result<NativeSnapshot, String> {
        let result = self
            .request(command)
            .and_then(native)
            .map(|(snapshot, _)| snapshot);
        self.withdraw_after_error(&result);
        result
    }

    fn decide(
        &mut self,
        identity: Identity,
        sequence: String,
        operation_id: String,
        decision: Decision,
    ) -> Result<Reply, String> {
        let view = self.selected_confirmed(&identity)?;
        let sequence = number(&sequence)?;
        if sequence != view.sequence || Uuid::parse_str(&operation_id).is_err() {
            return Err("Native task evidence changed; review the current snapshot".into());
        }
        let control = view
            .control
            .clone()
            .ok_or("This view does not own native task control")?;
        let runtime_epoch = view.runtime_epoch;
        let acceptance = match (&decision, &view.reviewed) {
            (Decision::AcceptVerified, Some(Review::Verified(reviewed)))
                if *reviewed == sequence =>
            {
                Some(NativeAction::MutateTask {
                    expected_sequence: sequence,
                    mutation: NativeTaskMutation::Complete,
                })
            }
            (
                Decision::AcceptManual,
                Some(Review::Manual {
                    sequence: reviewed,
                    fingerprint,
                }),
            ) if *reviewed == sequence => Some(NativeAction::AcceptReviewedAt {
                expected_sequence: sequence,
                fingerprint: fingerprint.clone(),
            }),
            (Decision::AcceptVerified | Decision::AcceptManual, _) => {
                return Err("Inspect the current worktree before accepting it".into());
            }
            _ => None,
        };
        let accepting = acceptance.is_some();
        let current = self.inspect_selected(&identity);
        self.withdraw_after_error(&current);
        let current = current?;
        if current.incarnation != identity.incarnation {
            return Err("Native task incarnation changed".into());
        }
        let action = match decision {
            Decision::Decline { approval } => {
                if !current.live
                    || !current.view.as_ref().is_some_and(|view| {
                        view.pending_approvals
                            .iter()
                            .any(|pending| pending.id == approval)
                    })
                {
                    return Err("This approval request is no longer pending".into());
                }
                NativeAction::Approval {
                    id: approval,
                    decision: ApprovalDecision::Deny { reason: None },
                }
            }
            Decision::Stop if can_stop(&current) => NativeAction::Cancel,
            Decision::Finish if current.live && current.can_prompt => NativeAction::Finish,
            Decision::FollowUp { text, consent } => {
                if !consent {
                    return Err("Confirm sharing this follow-up with the Agent".into());
                }
                let epoch = runtime_epoch
                    .filter(|epoch| Some(*epoch) == current.runtime_epoch)
                    .filter(|_| current.sequence == sequence && current.can_prompt)
                    .ok_or(
                        "The native turn changed or is still busy. Review the current snapshot.",
                    )?;
                let snapshot = self.host_action(Command::PromptRunningNative {
                    control,
                    epoch,
                    sequence,
                    operation: operation_id,
                    text: NativeFollowUpText(text),
                })?;
                return self.project(snapshot);
            }
            Decision::Verify if current.sequence == sequence && can_verify(&current) => {
                NativeAction::Validate {
                    expected_sequence: sequence,
                }
            }
            Decision::LaunchDraft {
                queue_revision,
                consent,
            } if current.sequence == sequence && current.can_launch_authored_draft() => {
                if !consent {
                    return Err("Confirm sharing before starting the saved task".into());
                }
                NativeAction::LaunchDraft {
                    expected_sequence: sequence,
                    expected_queue_revision: number(&queue_revision)?,
                    context: NativeLaunchContext::capture(current.task.provider)?,
                    policy: NativePromptPolicy {
                        share_command_context: true,
                        redact_secrets: true,
                    },
                }
            }
            Decision::AcceptVerified
                if current.sequence == sequence && can_accept_verified(&current) =>
            {
                acceptance.expect("verified review receipt")
            }
            Decision::AcceptManual
                if current.sequence == sequence && can_accept_manual(&current) =>
            {
                acceptance.expect("manual review receipt")
            }
            _ => return Err("This native task action is no longer available".into()),
        };
        if accepting {
            self.active.as_mut().expect("selected task").reviewed = None;
        }
        let snapshot = self.host_action(Command::ControlNative {
            control,
            operation: operation_id,
            action: Box::new(action),
        })?;
        if accepting && snapshot.task.status != TaskStatus::Completed {
            return Err("The Workspace host did not confirm task acceptance".into());
        }
        self.project(snapshot)
    }

    fn result(&mut self, identity: Identity) -> Result<Reply, String> {
        let view = self.selected_confirmed(&identity)?;
        let sequence = view.sequence;
        let controlled = view.control.is_some();
        self.active.as_mut().expect("selected task").reviewed = None;
        let current = self.inspect_selected(&identity);
        self.withdraw_after_error(&current);
        let current = current?;
        if current.ownership_locked {
            return Err(
                "Finish the native session and verification before inspecting its worktree".into(),
            );
        }
        let WorkspaceReply::Result { report } = self.request(Command::InspectResult {
            id: identity.task.clone(),
        })?
        else {
            return Err("Missing native result inspection receipt".into());
        };
        if report.conversation != identity.task
            || report.run_id != identity.incarnation
            || report.task_id != current.task.id
        {
            return Err("Native result came from another execution".into());
        }
        if report.source_sequence != current.sequence || report.source_sequence != sequence {
            return Err("Task changed during inspection; inspect the current result again".into());
        }
        let can_accept = controlled && can_accept_verified(&current) && report.validation_current;
        let manual_review = report
            .current
            .as_ref()
            .filter(|_| controlled && can_accept_manual(&current))
            .map(|worktree| Review::Manual {
                sequence: report.source_sequence,
                fingerprint: worktree.fingerprint.clone(),
            });
        let can_accept_review = manual_review.is_some();
        self.active.as_mut().expect("selected task").reviewed = if can_accept {
            Some(Review::Verified(report.source_sequence))
        } else {
            manual_review
        };
        let (status, diff, truncated) = report.current.map_or_else(
            || (String::new(), String::new(), false),
            |current| {
                (
                    current.status,
                    current.diff,
                    current.diff_truncated || current.status_truncated,
                )
            },
        );
        Ok(Reply::Result {
            result: Box::new(ResultView {
                identity,
                sequence: report.source_sequence.to_string(),
                status,
                diff,
                truncated,
                validation: report.validation_status,
                can_accept,
                can_accept_review,
                can_review_repair: report.can_review_repair,
                detail: report.error,
            }),
        })
    }

    fn review_repair(
        &mut self,
        identity: Identity,
        source: ConversationId,
    ) -> Result<Reply, String> {
        let sequence = self.selected_confirmed(&identity)?.sequence;
        self.active.as_mut().expect("selected task").repair = None;
        let WorkspaceReply::NativeRepairReview { review } =
            self.request(Command::InspectNativeRepair {
                target: identity.task.clone(),
                source: source.clone(),
            })?
        else {
            return Err("The Workspace host did not return a repair review.".into());
        };
        let evidence = &review.evidence;
        if evidence.target != identity.task
            || evidence.source != source
            || evidence.target_sequence != sequence
            || evidence.target_incarnation != identity.incarnation
        {
            return Err("The selected repair or target task changed. Review again.".into());
        }
        let displayed = repair_sequences(&review, evidence)?;
        self.active.as_mut().expect("selected task").repair = Some(ReviewedRepair {
            evidence: review.evidence,
            digest: review.digest,
        });
        Ok(Reply::RepairReview { review: displayed })
    }

    fn apply_repair(&mut self, identity: Identity, review_digest: String) -> Result<Reply, String> {
        let view = self.selected_confirmed(&identity)?;
        let control = view
            .control
            .clone()
            .ok_or("This view does not own the repair target.")?;
        if !view.repair.as_ref().is_some_and(|review| {
            review.digest == review_digest
                && review.evidence.target == identity.task
                && review.evidence.target_incarnation == identity.incarnation
                && review.evidence.target_sequence == view.sequence
        }) {
            return Err("Review the exact repair on the current task before applying it.".into());
        }
        let view = self.active.as_mut().expect("selected task");
        let reviewed = view.repair.take().expect("matching repair review");
        view.reviewed = None;
        let operation = Uuid::new_v4().to_string();
        let response = self.request(Command::ControlNative {
            control,
            operation: operation.clone(),
            action: Box::new(NativeAction::ApplyReviewedRepair {
                source: reviewed.evidence.source.clone(),
                expected_sequence: reviewed.evidence.target_sequence,
                review_digest: reviewed.digest.clone(),
            }),
        });
        let response = match response {
            Ok(reply) => reply,
            Err(error) => match self.request(Command::InspectNativeRepairReceipt {
                target: identity.task,
                operation: operation.clone(),
            }) {
                Ok(reply @ WorkspaceReply::NativeRepairReceipt { receipt: Some(_) }) => reply,
                _ => return Err(error),
            },
        };
        let WorkspaceReply::NativeRepairReceipt {
            receipt: Some(receipt),
        } = response
        else {
            return Err("The Workspace host did not return the reviewed repair receipt.".into());
        };
        if receipt.operation != operation
            || receipt.evidence != reviewed.evidence
            || receipt.digest != reviewed.digest
        {
            return Err("The Workspace host returned a different repair receipt.".into());
        }
        self.active.as_mut().expect("selected task").confirmed = false;
        if !receipt.applied {
            return Err(format!(
                "Repair outcome is unconfirmed. Inspect operation {operation} and the worktree."
            ));
        }
        Ok(Reply::RepairApplied {
            receipt: repair_sequences(&receipt, &receipt.evidence)?,
        })
    }

    fn review_repair_resolution(
        &mut self,
        identity: Identity,
        operation: String,
    ) -> Result<Reply, String> {
        let view = self.selected_confirmed(&identity)?;
        let sequence = view.sequence;
        if view.pending_repair_operation.as_deref() != Some(operation.as_str())
            || Uuid::parse_str(&operation).is_err()
        {
            return Err("Review the pending repair on this protected task.".into());
        }
        self.active.as_mut().expect("selected task").resolution = None;
        let WorkspaceReply::NativeRepairResolution { review } =
            self.request(Command::InspectNativeRepairResolution {
                target: identity.task.clone(),
                operation: Some(operation.clone()),
            })?
        else {
            return Err("The Workspace host did not return a repair resolution review.".into());
        };
        if !resolution_matches(&review, &identity, sequence, &operation) {
            return Err(
                "The protected task or observed repair outcome changed. Review again.".into(),
            );
        }
        let displayed = resolution_sequences(&review)?;
        self.active.as_mut().expect("selected task").resolution = Some(*review);
        Ok(Reply::RepairResolutionReview { review: displayed })
    }

    fn resolve_repair(
        &mut self,
        identity: Identity,
        operation: String,
        review_digest: String,
    ) -> Result<Reply, String> {
        let view = self.selected_confirmed(&identity)?;
        let reviewed = view
            .resolution
            .as_ref()
            .filter(|review| {
                view.pending_repair_operation.as_deref() == Some(operation.as_str())
                    && review.digest == review_digest
                    && resolution_matches(review, &identity, view.sequence, &operation)
            })
            .cloned()
            .ok_or("Review the exact observed repair outcome before confirming it.")?;
        let view = self.active.as_mut().expect("selected task");
        view.resolution = None;
        view.reviewed = None;
        view.repair = None;
        view.confirmed = false;
        let WorkspaceReply::NativeRepairReceipt {
            receipt: Some(receipt),
        } = self.request(Command::ResolveNativeRepair {
            target: identity.task.clone(),
            operation,
            review_digest,
        })?
        else {
            return Err("The Workspace host did not confirm the repair resolution.".into());
        };
        if !resolved_receipt_matches(&receipt, &reviewed) {
            return Err(
                "The Workspace host returned a different repair resolution receipt.".into(),
            );
        }
        let displayed = repair_sequences(&receipt, &receipt.evidence)?;
        // The old read-only identity never becomes a control lease. Only a
        // successful resolution may open a new, independently attached view.
        let previous = self.active.take().expect("selected task");
        let generation = self.generation;
        let reopened = self.open(identity.task.clone());
        if let Ok(Reply::Task { task }) = reopened {
            if task.identity.task == identity.task
                && task.identity.incarnation == reviewed.current_incarnation
                && task.identity.generation == identity.generation.saturating_add(1)
                && number(&task.sequence).is_ok_and(|sequence| sequence > reviewed.current_sequence)
                && task.pending_repair_operation.is_none()
            {
                return Ok(Reply::RepairResolved {
                    receipt: displayed,
                    task,
                });
            }
        }
        if let Some(unpublished) = self.active.take() {
            let _ = self.request(Command::DetachNativeView {
                view: unpublished.token,
            });
        }
        self.generation = generation;
        self.active = Some(previous);
        Err("The outcome was recorded, but the fresh task view was not confirmed. Reopen it before acting.".into())
    }

    fn project(&mut self, mut snapshot: NativeSnapshot) -> Result<Reply, String> {
        let view = self.active.as_mut().ok_or("Select a native task")?;
        if view.identity.task != snapshot.id
            || view.identity.incarnation != snapshot.incarnation
            || snapshot.sequence < view.sequence
        {
            return Err("Stale or foreign native task projection".into());
        }
        let pending = snapshot.pending_repair_operation.clone();
        if pending.as_ref().is_some_and(|operation| {
            Uuid::parse_str(operation).is_err()
                || !snapshot.interrupted
                || !snapshot.ownership_locked
                || snapshot.live
                || snapshot.preparing
                || snapshot.handoff_pending
        }) {
            return Err("Invalid protected repair task projection.".into());
        }
        if view.sequence != snapshot.sequence || view.pending_repair_operation != pending {
            view.reviewed = None;
            view.repair = None;
            view.resolution = None;
            view.sequence = snapshot.sequence;
        }
        view.pending_repair_operation = pending;
        if view.pending_repair_operation.is_some() {
            view.control = None;
        }
        view.confirmed = true;
        view.runtime_epoch = snapshot.runtime_epoch;
        let launchable_draft = snapshot.can_launch_authored_draft();
        let controlled = view.control.is_some();
        let can_stop = controlled && can_stop(&snapshot);
        let can_verify = controlled && can_verify(&snapshot);
        let status = if snapshot.interrupted {
            WorkspaceAttention::Interrupted.label()
        } else {
            snapshot.task.status.label()
        };
        // Recovery records interruption with an unknown outcome. Publishing
        // the stored Failed sentinel would present it as observed evidence.
        #[cfg(target_os = "linux")]
        let eva_report = crate::companion::work_card::TaskReport::from_snapshot(&snapshot);
        let mut output = String::new();
        let mut approvals = Vec::new();
        let mut truncated = false;
        let mut detail = snapshot.task.status_detail.take();
        if let Some(provider) = snapshot.view {
            output = provider.agent_text;
            if snapshot.live {
                approvals = provider.pending_approvals;
            }
            truncated = provider.agent_text_truncated;
            detail = provider.last_error.or(detail);
        }
        if detail.is_none() {
            detail = snapshot.exit.and_then(|exit| exit.detail);
        }
        let (verification_output, verification_truncated) = snapshot.validation.map_or_else(
            || (String::new(), false),
            |validation| (validation.output, validation.output_truncated),
        );
        let verification = VerificationView {
            recipe: snapshot.task.validation_command().map(str::to_owned),
            shell: snapshot.task.validation_shell().map(str::to_owned),
            status: snapshot.task.validation.status.label(),
            output: verification_output,
            truncated: verification_truncated,
            can_start: can_verify,
        };
        let draft_goal = snapshot
            .task
            .brief
            .as_ref()
            .filter(|_| launchable_draft)
            .map(|brief| brief.goal.clone());
        Ok(Reply::Task {
            task: Box::new(TaskView {
                identity: view.identity.clone(),
                sequence: snapshot.sequence.to_string(),
                title: snapshot.task.title,
                status,
                worktree: snapshot.task.worktree_path,
                branch: snapshot.task.branch,
                detail,
                output,
                truncated,
                controlled,
                can_stop,
                can_finish: controlled && snapshot.live && snapshot.can_prompt,
                can_inspect: !snapshot.ownership_locked,
                follow_up_ready: (controlled && snapshot.runtime_epoch.is_some())
                    .then_some(snapshot.can_prompt),
                draft_goal,
                approvals,
                verification,
                pending_repair_operation: view.pending_repair_operation.clone(),
                #[cfg(target_os = "linux")]
                eva_report,
            }),
        })
    }

    fn selected(&self, identity: &Identity) -> Result<&View, String> {
        self.active
            .as_ref()
            .filter(|view| &view.identity == identity)
            .ok_or_else(|| "Stale native task view".into())
    }

    fn selected_confirmed(&self, identity: &Identity) -> Result<&View, String> {
        let view = self.selected(identity)?;
        if !view.confirmed {
            return Err("Host runtime state is unconfirmed. Wait for a fresh observation.".into());
        }
        Ok(view)
    }

    fn inspect(&mut self, id: &ConversationId) -> Result<NativeSnapshot, String> {
        let (snapshot, _) = native(self.request(Command::InspectNative { id: id.clone() })?)?;
        if snapshot.id != *id {
            return Err("Workspace returned a different native task".into());
        }
        Ok(snapshot)
    }

    fn request(&mut self, command: Command) -> Result<WorkspaceReply, String> {
        super::request_host(&mut self.client, command)
    }
}

fn repair_sequences(
    value: impl serde::Serialize,
    evidence: &NativeRepairEvidence,
) -> Result<serde_json::Value, String> {
    let mut value = serde_json::to_value(value).map_err(|error| error.to_string())?;
    let fields = value
        .get_mut("evidence")
        .and_then(serde_json::Value::as_object_mut)
        .ok_or("The repair evidence could not be displayed.")?;
    fields.insert(
        "target_sequence".into(),
        evidence.target_sequence.to_string().into(),
    );
    fields.insert(
        "source_sequence".into(),
        evidence.source_sequence.to_string().into(),
    );
    Ok(value)
}

fn resolution_matches(
    review: &NativeRepairResolutionReview,
    identity: &Identity,
    sequence: u64,
    operation: &str,
) -> bool {
    let head = match review.outcome {
        NativeRepairResolutionOutcome::Applied => &review.receipt.evidence.repair_head,
        NativeRepairResolutionOutcome::NotApplied => &review.receipt.evidence.target_head,
    };
    review.receipt.operation == operation
        && review.receipt.evidence.target == identity.task
        && review.receipt.is_pending()
        && review.current_incarnation == identity.incarnation
        && review.current_sequence == sequence
        && sequence > review.receipt.evidence.target_sequence
        && review.observed_head == *head
        && valid_sha256_digest(&review.digest)
        && review
            .observed_fingerprint
            .strip_prefix("sha256:")
            .is_some_and(valid_sha256_digest)
}

fn valid_sha256_digest(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}

fn resolved_receipt_matches(
    receipt: &NativeRepairReceipt,
    review: &NativeRepairResolutionReview,
) -> bool {
    let applied = review.outcome == NativeRepairResolutionOutcome::Applied;
    receipt.operation == review.receipt.operation
        && receipt.evidence == review.receipt.evidence
        && receipt.digest == review.receipt.digest
        && receipt.resolution_digest.as_deref() == Some(review.digest.as_str())
        && receipt.applied == applied
        && receipt.resolved_unapplied != applied
}

fn resolution_sequences(
    review: &NativeRepairResolutionReview,
) -> Result<serde_json::Value, String> {
    let mut value = serde_json::to_value(review).map_err(|error| error.to_string())?;
    value["receipt"] = repair_sequences(&review.receipt, &review.receipt.evidence)?;
    value["current_sequence"] = review.current_sequence.to_string().into();
    Ok(value)
}

fn can_stop(snapshot: &NativeSnapshot) -> bool {
    snapshot.live
        || snapshot.preparing
        || (snapshot.ownership_locked
            && snapshot.task.validation.status == TaskValidationStatus::Running)
}

fn can_verify(snapshot: &NativeSnapshot) -> bool {
    !snapshot.ownership_locked
        && snapshot.can_start_validation
        && !snapshot.validation_evidence_redacted
        && snapshot.task.validation_command().is_some()
        && snapshot.task.validation_shell().is_some()
}

fn can_accept_verified(snapshot: &NativeSnapshot) -> bool {
    !snapshot.ownership_locked
        && !snapshot.validation_evidence_redacted
        && snapshot.task.status == TaskStatus::ReadyForReview
        && snapshot.task.validation.status == TaskValidationStatus::Passed
}

fn can_accept_manual(snapshot: &NativeSnapshot) -> bool {
    !snapshot.ownership_locked
        && snapshot.task.status == TaskStatus::ReadyForReview
        && snapshot.task.requires_manual_review()
        && snapshot.task.validation.status == TaskValidationStatus::NotRun
}

fn number(value: &str) -> Result<u64, String> {
    if value.len() > 20 || !value.bytes().all(|byte| byte.is_ascii_digit()) {
        return Err("Invalid native task sequence or cursor".into());
    }
    value
        .parse()
        .map_err(|_| "Invalid native task sequence or cursor".into())
}

fn native(reply: WorkspaceReply) -> Result<(NativeSnapshot, Option<NativeControlLease>), String> {
    match reply {
        WorkspaceReply::Native { snapshot, control } => Ok((*snapshot, control)),
        _ => Err("Workspace did not return native task state".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(target_os = "linux")]
    #[test]
    fn old_authoring_wire_keeps_posix_verification() {
        for operation in ["start", "save_draft", "save_eva_draft"] {
            let mut payload = serde_json::json!({"operation":operation,
                "title":"Authored task", "repository":"/tmp/project", "goal":"Review the work",
                "verification":"printf authored"});
            if operation == "start" {
                payload["consent"] = true.into();
            }
            if operation == "save_eva_draft" {
                payload["operation_id"] = "op-0123456789abcdef0123456789abcdef".into();
            }
            let action: Action = serde_json::from_value(payload).unwrap();
            let shell = match action {
                Action::Start {
                    verification_shell, ..
                }
                | Action::SaveDraft {
                    verification_shell, ..
                }
                | Action::SaveEvaDraft {
                    verification_shell, ..
                } => verification_shell,
                _ => panic!("authoring action"),
            };
            let recipe = shell
                .recipe(Some("printf authored"), None)
                .unwrap()
                .unwrap();
            assert_eq!(recipe.shell, "/bin/sh");
            assert_eq!(recipe.command, "printf authored");
        }
    }

    #[cfg(unix)]
    #[test]
    fn chosen_jsh_uses_the_canonical_local_application_executable() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let directory = tempfile::tempdir().unwrap();
        let installed = directory.path().join("installed/bin");
        std::fs::create_dir_all(&installed).unwrap();
        let binary = installed.join("jsh");
        std::fs::write(&binary, "#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&binary, std::fs::Permissions::from_mode(0o700)).unwrap();
        symlink(&binary, directory.path().join("jsh")).unwrap();
        let path = std::env::join_paths([std::path::Path::new("."), directory.path()]).unwrap();
        let recipe = VerificationShell::Jsh
            .recipe(Some("printf authored"), Some(&path))
            .unwrap()
            .unwrap();
        assert_eq!(
            recipe.shell,
            binary.canonicalize().unwrap().to_str().unwrap()
        );
        assert_eq!(recipe.command, "printf authored");
        assert!(VerificationShell::Jsh
            .recipe(Some("printf authored"), Some(std::ffi::OsStr::new(".")))
            .is_err());
        assert!(VerificationShell::Jsh
            .recipe(Some("printf authored"), None)
            .is_err());
        assert!(VerificationShell::Jsh.recipe(None, None).unwrap().is_none());
        let unsupported = installed.join("other-shell");
        std::fs::copy(&binary, &unsupported).unwrap();
        std::fs::remove_file(directory.path().join("jsh")).unwrap();
        symlink(&unsupported, directory.path().join("jsh")).unwrap();
        assert!(VerificationShell::Jsh
            .recipe(Some("printf authored"), Some(&path))
            .is_err());
    }

    #[test]
    fn prepared_retry_requires_the_same_verification_shell_choice() {
        let description = |verification_shell| Description {
            eva_operation: None,
            #[cfg(feature = "eva-handoff-recovery")]
            eva_binding: None,
            title: "Authored task".into(),
            repository: "/tmp/project".into(),
            goal: "Review the work".into(),
            verification: Some("printf authored".into()),
            verification_shell,
        };
        let mut manager = TaskManager::new();
        let id = manager
            .create_with_brief(
                NewTask {
                    title: "Authored task".into(),
                    provider: AgentProvider::Codex,
                    repo_root: "/tmp/project".into(),
                    worktree_path: "/tmp/worktree".into(),
                    branch: "fixture".into(),
                    base_commit: "a".repeat(40),
                    source_context: None,
                },
                TaskBrief::new(
                    "Review the work",
                    Some(
                        TaskValidationRecipe::new("printf authored", "/opt/approved/jsh").unwrap(),
                    ),
                )
                .unwrap(),
            )
            .unwrap();
        let mut tasks = Tasks {
            prepared: Some(Prepared {
                description: description(VerificationShell::Jsh),
                mode: Admission::Draft,
                launch: NativeLaunch {
                    namespace: NAMESPACE.into(),
                    task: manager.get(id).unwrap().clone(),
                    view: Uuid::new_v4().to_string(),
                    policy: NativePromptPolicy {
                        share_command_context: true,
                        redact_secrets: true,
                    },
                    context: serde_json::from_value(serde_json::json!({"search_path":null,
                        "codex_home":"/tmp/codex", "claude_home":"/tmp/claude", "environment":[]}))
                    .unwrap(),
                },
            }),
            ..Tasks::default()
        };
        assert!(
            tasks.prepared.as_ref().unwrap().description == description(VerificationShell::Jsh)
        );
        let result = tasks.admit_task(description(VerificationShell::Posix), Admission::Draft);
        assert!(matches!(result, Err(error) if error.contains("original fields")));
        assert!(tasks.client.is_none());
        assert_eq!(
            tasks
                .prepared
                .as_ref()
                .unwrap()
                .launch
                .task
                .validation_shell(),
            Some("/opt/approved/jsh")
        );
    }

    #[test]
    fn native_history_distinguishes_an_authored_draft_from_an_interrupted_run() {
        let id = ConversationId("jterm:task:cross-surface-fixture".into());
        let incarnation = Uuid::new_v4().to_string();
        let snapshot: NativeSnapshot = serde_json::from_value(serde_json::json!({
            "saved_draft": false,
            "id": id,
            "namespace": NAMESPACE,
            "incarnation": incarnation,
            "sequence": 1,
            "task": {
                "id": Uuid::new_v4(), "title": "Imported Eva draft", "provider": "claude",
                "status": "created", "repo_root": "/tmp/fixture-repo",
                "worktree_path": "/tmp/fixture-worktree", "branch": "fixture",
                "base_commit": "fixture-base", "source": null, "source_context": null,
                "brief": TaskBrief::new("Review this authored goal", None).unwrap(),
                "eva_handoff": { "operation_id": "op-55555555555555555555555555555555",
                    "origin_host_id": "gtk-origin", "project_id": "fixture", "origin_revision": 3 },
                "runtime_kind": "unassigned", "terminal_session_id": null,
                "exit_code": null, "status_detail": null, "created_at_ms": 1, "updated_at_ms": 1
            },
            "view": null, "preparing": false, "live": false, "ownership_locked": false,
            "interrupted": false, "can_prompt": false, "can_resume": true,
            "can_continue_in_terminal": false, "exit": null, "events": [],
            "native_home": null, "provider_home": "/tmp/fixture-profile",
            "source_profile": "/tmp/fixture-profile", "handoff_pending": false,
            "terminal": null, "operations": [],
            "review_baseline": { "head": "fixture-head", "branch": "fixture",
                "base_commit": "fixture-base", "fingerprint": "fixture-review",
                "status": "", "diff": "", "untracked_files": 0,
                "captured_at_ms": 1, "attribution": "fixture" }
        }))
        .unwrap();
        assert!(!snapshot.saved_draft);
        assert!(snapshot.can_launch_authored_draft());
        let mut tasks = Tasks {
            active: Some(View {
                identity: Identity {
                    task: id,
                    incarnation,
                    generation: 1,
                },
                token: "fixture".into(),
                sequence: 1,
                confirmed: true,
                runtime_epoch: None,
                control: None,
                reviewed: None,
                repair: None,
                pending_repair_operation: None,
                resolution: None,
                context_preview: None,
            }),
            ..Tasks::default()
        };
        let Reply::Task { task } = tasks.project(snapshot.clone()).unwrap() else {
            panic!("native task view");
        };
        assert_eq!(
            task.draft_goal.as_deref(),
            Some("Review this authored goal")
        );
        let mut consumed = snapshot;
        consumed.task.runtime_kind = jterm_core::agent_task::TaskRuntimeKind::Native;
        assert!(!consumed.can_launch_authored_draft());
        let Reply::Task { task } = tasks.project(consumed.clone()).unwrap() else {
            panic!("native task view");
        };
        assert!(task.draft_goal.is_none());
        #[cfg(target_os = "linux")]
        assert!(task.eva_report.is_some());
        #[cfg(target_os = "linux")]
        {
            let mut foreign = consumed.clone();
            foreign.namespace = "fixture".into();
            let Reply::Task { task } = tasks.project(foreign).unwrap() else {
                panic!("foreign namespace native task view");
            };
            assert!(task.eva_report.is_none());
        }

        consumed.interrupted = true;
        consumed.task.status = TaskStatus::Failed;
        consumed.task.status_detail = Some("Previous outcome is unknown".into());
        let Reply::Task { task } = tasks.project(consumed).unwrap() else {
            panic!("historical native task view");
        };
        assert_eq!(task.status, "Result unconfirmed");
        assert_eq!(task.detail.as_deref(), Some("Previous outcome is unknown"));
        assert!(task.draft_goal.is_none());
        assert!(!task.can_stop && !task.can_finish && !task.verification.can_start);
        assert!(task.follow_up_ready.is_none() && task.approvals.is_empty());
        #[cfg(target_os = "linux")]
        assert!(task.eva_report.is_none());
    }

    #[cfg(all(target_os = "linux", feature = "eva-handoff-recovery"))]
    #[test]
    fn eva_draft_rejects_invalid_origin_before_host_or_worktree() {
        use jterm_core::agent_task::EvaTaskBinding;

        let operation = "op-0123456789abcdef0123456789abcdef";
        let origin = EvaTaskBinding {
            operation_id: operation.into(),
            origin_host_id: "aether-fixture".into(),
            project_id: Some("project-a".into()),
            origin_revision: 1,
        };
        let mut wrong_operation = origin.clone();
        wrong_operation.operation_id = "op-fedcba9876543210fedcba9876543210".into();
        let mut malformed_operation = origin.clone();
        malformed_operation.operation_id = "not-a-durable-operation".into();
        let mut malformed_host = origin.clone();
        malformed_host.origin_host_id = "wrong/host".into();
        let mut malformed_project = origin.clone();
        malformed_project.project_id = Some("wrong/project".into());
        let cases = [
            (operation, None, "original context"),
            (operation, Some(wrong_operation), "original context"),
            (
                "not-a-durable-operation",
                Some(malformed_operation),
                "invalid Eva handoff identity",
            ),
            (
                operation,
                Some(malformed_host),
                "invalid Eva handoff identity",
            ),
            (
                operation,
                Some(malformed_project),
                "invalid Eva handoff identity",
            ),
        ];
        for (operation_id, binding, expected) in cases {
            let mut tasks = Tasks::default();
            let result = tasks.execute_with_eva_binding(
                Action::SaveEvaDraft {
                    operation_id: operation_id.into(),
                    title: "Recover a reviewed draft".into(),
                    repository: "/tmp/eva-recovery-fixture".into(),
                    goal: "Keep the original project association".into(),
                    verification: None,
                    verification_shell: VerificationShell::Posix,
                },
                binding,
            );
            assert!(matches!(result, Err(error) if error.contains(expected)));
            assert!(
                tasks.client.is_none(),
                "invalid provenance contacted Workspace"
            );
            assert!(
                tasks.prepared.is_none(),
                "invalid provenance prepared a worktree"
            );
            assert!(tasks.active.is_none());
        }
    }

    #[test]
    fn ordinary_draft_without_eva_origin_reaches_native_admission() {
        // An ordinary unsent task is valid without any Eva provenance. The
        // existing view gate lets us prove it reaches admission without I/O.
        let mut tasks = Tasks {
            active: Some(View {
                identity: Identity {
                    task: ConversationId("jterm:task:fixture".into()),
                    incarnation: Uuid::new_v4().to_string(),
                    generation: 1,
                },
                token: "fixture".into(),
                sequence: 1,
                confirmed: true,
                runtime_epoch: None,
                control: None,
                reviewed: None,
                repair: None,
                pending_repair_operation: None,
                resolution: None,
                context_preview: None,
            }),
            ..Tasks::default()
        };
        let result = tasks.execute(Action::SaveDraft {
            title: "Ordinary draft".into(),
            repository: "/tmp/eva-recovery-fixture".into(),
            goal: "Do not require an unrelated Eva operation".into(),
            verification: None,
            verification_shell: VerificationShell::Posix,
        });
        assert!(matches!(result, Err(error) if error.contains("Detach the selected native task")));
        assert!(tasks.client.is_none() && tasks.prepared.is_none());

        #[cfg(all(target_os = "linux", feature = "eva-handoff-recovery"))]
        {
            let operation = "op-0123456789abcdef0123456789abcdef";
            let result = tasks.execute_with_eva_binding(
                Action::SaveEvaDraft {
                    operation_id: operation.into(),
                    title: "Valid Eva draft".into(),
                    repository: "/tmp/eva-recovery-fixture".into(),
                    goal: "Keep an exact valid origin".into(),
                    verification: None,
                    verification_shell: VerificationShell::Posix,
                },
                Some(jterm_core::agent_task::EvaTaskBinding {
                    operation_id: operation.into(),
                    origin_host_id: "aether-fixture".into(),
                    project_id: None,
                    origin_revision: 1,
                }),
            );
            assert!(
                matches!(result, Err(error) if error.contains("Detach the selected native task"))
            );
            assert!(tasks.client.is_none() && tasks.prepared.is_none());
        }
    }

    #[test]
    fn consent_and_exact_view_precede_any_native_host_command() {
        let mut tasks = Tasks::default();
        let refused = tasks.execute(Action::Start {
            title: "Fixture".into(),
            repository: "/tmp/fixture".into(),
            goal: "Inspect fixture".into(),
            consent: false,
            verification: None,
            verification_shell: VerificationShell::Posix,
        });
        assert!(matches!(refused, Err(error) if error.contains("Confirm sharing")));
        let id = Identity {
            task: ConversationId("jterm:task:fixture".into()),
            incarnation: Uuid::new_v4().to_string(),
            generation: 7,
        };
        tasks.active = Some(View {
            identity: id.clone(),
            token: "fixture".into(),
            sequence: 3,
            confirmed: true,
            runtime_epoch: None,
            control: None,
            reviewed: None,
            repair: None,
            pending_repair_operation: None,
            resolution: None,
            context_preview: None,
        });
        let mut stale = id.clone();
        stale.generation = 6;
        assert!(tasks
            .execute(Action::Observe {
                identity: stale.clone()
            })
            .is_err());
        assert!(tasks
            .execute(Action::Context {
                identity: stale,
                choice: context::Choice::Read,
            })
            .is_err());
        let unreviewed = tasks.execute(Action::Context {
            identity: id.clone(),
            choice: context::Choice::Use {
                revision: "1".into(),
            },
        });
        assert!(matches!(unreviewed, Err(error) if error.contains("Preview the current context")));
        assert!(tasks
            .execute(Action::Decide {
                identity: id,
                sequence: "3".into(),
                operation_id: Uuid::new_v4().to_string(),
                decision: Decision::Decline {
                    approval: ApprovalId::new()
                },
            })
            .is_err());
        assert!(tasks.client.is_none() && tasks.prepared.is_none());
    }

    #[test]
    fn task_acceptance_requires_a_matching_result_receipt_from_this_view() {
        let identity = Identity {
            task: ConversationId("jterm:task:fixture".into()),
            incarnation: Uuid::new_v4().to_string(),
            generation: 7,
        };
        let mut tasks = Tasks {
            active: Some(View {
                identity: identity.clone(),
                token: "fixture".into(),
                sequence: 4,
                confirmed: true,
                runtime_epoch: None,
                control: Some(NativeControlLease {
                    id: identity.task.clone(),
                    incarnation: identity.incarnation.clone(),
                    generation: Uuid::new_v4().to_string(),
                }),
                reviewed: Some(Review::Verified(3)),
                repair: None,
                pending_repair_operation: None,
                resolution: None,
                context_preview: None,
            }),
            ..Tasks::default()
        };
        let result = tasks.execute(Action::Decide {
            identity: identity.clone(),
            sequence: "4".into(),
            operation_id: Uuid::new_v4().to_string(),
            decision: Decision::AcceptVerified,
        });
        assert!(matches!(result, Err(error) if error.contains("Inspect the current")));
        tasks.active.as_mut().unwrap().reviewed = Some(Review::Verified(4));
        let manual = tasks.execute(Action::Decide {
            identity,
            sequence: "4".into(),
            operation_id: Uuid::new_v4().to_string(),
            decision: Decision::AcceptManual,
        });
        assert!(matches!(manual, Err(error) if error.contains("Inspect the current")));
        assert!(tasks.client.is_none());
    }
}

#[cfg(test)]
mod repair_resolution_tests {
    use super::*;

    fn review() -> NativeRepairResolutionReview {
        serde_json::from_value(serde_json::json!({
            "receipt": {"operation":"22222222-2222-4222-8222-222222222222",
                "evidence": {"target":"jterm:task:original", "source":"jterm:task:repair",
                    "target_sequence":6,"source_sequence":4,
                    "target_incarnation":"44444444-4444-4444-8444-444444444444",
                    "source_incarnation":"33333333-3333-4333-8333-333333333333",
                    "target_head":"b".repeat(40),"repair_head":"c".repeat(40),
                    "target_fingerprint":format!("sha256:{}","a".repeat(64)),
                    "source_fingerprint":format!("sha256:{}","d".repeat(64)),
                    "target_validation_run_id":"validation-original", "source_validation_run_id":"validation-repair",
                    "target_validation_attempt":1,"source_validation_attempt":1},
                "digest":"e".repeat(64),"applied":false},
            "observed_head":"b".repeat(40),"observed_fingerprint":format!("sha256:{}","a".repeat(64)),
            "current_incarnation":"11111111-1111-4111-8111-111111111111", "current_sequence":7,
            "outcome":"not_applied", "digest":"f".repeat(64)
        })).unwrap()
    }

    #[test]
    fn resolution_review_uses_current_identity_not_the_pre_crash_incarnation() {
        let review = review();
        let identity = Identity {
            task: review.receipt.evidence.target.clone(),
            incarnation: review.current_incarnation.clone(),
            generation: 4,
        };
        assert!(resolution_matches(
            &review,
            &identity,
            7,
            &review.receipt.operation
        ));
        assert!(!resolution_matches(
            &review,
            &identity,
            8,
            &review.receipt.operation
        ));
        assert!(!resolution_matches(
            &review,
            &identity,
            7,
            "another-operation"
        ));
        let mut stale = identity;
        stale.incarnation = review.receipt.evidence.target_incarnation.clone();
        assert!(!resolution_matches(
            &review,
            &stale,
            7,
            &review.receipt.operation
        ));
        let displayed = resolution_sequences(&review).unwrap();
        assert_eq!(displayed["current_sequence"], "7");
        assert_eq!(displayed["receipt"]["evidence"]["target_sequence"], "6");
        assert_eq!(displayed["receipt"]["evidence"]["source_sequence"], "4");
    }

    #[test]
    fn final_resolution_receipt_must_match_operation_evidence_digest_and_outcome() {
        let review = review();
        let mut receipt = review.receipt.clone();
        receipt.resolved_unapplied = true;
        receipt.resolution_digest = Some(review.digest.clone());
        assert!(resolved_receipt_matches(&receipt, &review));
        receipt.resolution_digest = None;
        assert!(!resolved_receipt_matches(&receipt, &review));
        receipt.resolution_digest = Some(review.digest.clone());
        receipt.applied = true;
        assert!(!resolved_receipt_matches(&receipt, &review));
        let mut applied = review.clone();
        applied.outcome = NativeRepairResolutionOutcome::Applied;
        receipt.resolved_unapplied = false;
        assert!(resolved_receipt_matches(&receipt, &applied));
        receipt.evidence.target_sequence += 1;
        assert!(!resolved_receipt_matches(&receipt, &applied));
    }

    #[test]
    fn resolution_action_keeps_discriminator_and_repair_operation_separate() {
        let review = review();
        let identity = Identity {
            task: review.receipt.evidence.target.clone(),
            incarnation: review.current_incarnation,
            generation: 4,
        };
        let wire = serde_json::json!({"operation":"resolve_repair","identity":identity,
            "repair_operation":review.receipt.operation,"review_digest":review.digest});
        assert!(matches!(
            serde_json::from_value::<Action>(wire).unwrap(),
            Action::ResolveRepair { .. }
        ));
    }
}
