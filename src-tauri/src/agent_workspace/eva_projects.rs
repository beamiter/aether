//! Project choices originate in the local Workspace owner's durable Mission catalog.
use super::{request_host, Workspace};
use crate::companion::work_card;
use companion_host::ContextRef;
use jterm_core::agent_workspace::{
    NativeSnapshot, WorkspaceClient, WorkspaceCommand, WorkspaceMission, WorkspaceReply,
};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    path::PathBuf,
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use uuid::Uuid;

const REVIEW_LIFETIME: Duration = Duration::from_secs(120);

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Action {
    List {},
    Bind { ticket: Uuid },
    Clear {},
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum Reply {
    Choices { projects: Vec<Choice> },
    Applied { project: Option<String> },
}

#[derive(Serialize)]
pub(crate) struct Choice {
    ticket: Uuid,
    title: String,
    last_updated_ms: u64,
}

#[derive(Clone)]
pub(crate) struct VerifiedProject {
    pub id: String,
    pub title: String,
}

pub(crate) struct FailedOutputMission {
    pub id: String,
    pub revision: u64,
    pub roots: Vec<PathBuf>,
}

struct Review {
    scope: ContextRef,
    deadline: Instant,
    choices: BTreeMap<Uuid, (String, u64)>,
}

#[derive(Default)]
pub(super) struct Projects {
    client: Option<WorkspaceClient>,
    review: Option<Review>,
}

impl Projects {
    fn failed_output_mission(&mut self, id: String) -> Result<FailedOutputMission, String> {
        let WorkspaceReply::Mission { mission, .. } = request_host(
            &mut self.client,
            WorkspaceCommand::ReadMission { id: id.clone() },
        )?
        else {
            return Err("Workspace did not return that saved Mission.".into());
        };
        if mission.id != id || !eligible_mission(&mission) {
            return Err("The saved Mission changed. Choose it again in Eva.".into());
        }
        let roots: Vec<_> = mission
            .repositories
            .iter()
            .filter_map(|repository| repository.path.canonicalize().ok())
            .filter(|path| path.is_dir() && path.parent().is_some())
            .collect();
        if roots.is_empty() {
            return Err("The saved Mission has no available local repository.".into());
        }
        Ok(FailedOutputMission {
            id,
            revision: mission.revision,
            roots,
        })
    }

    fn list(&mut self, scope: ContextRef) -> Result<Vec<Choice>, String> {
        self.review = None;
        let WorkspaceReply::Missions { missions } =
            request_host(&mut self.client, WorkspaceCommand::MissionList)?
        else {
            return Err("Workspace did not return its saved projects.".into());
        };
        let mut review = Review {
            scope,
            deadline: Instant::now() + REVIEW_LIFETIME,
            choices: BTreeMap::new(),
        };
        let mut result = Vec::new();
        for mission in missions {
            if !eligible_mission(&mission) {
                continue;
            }
            let ticket = Uuid::new_v4();
            review
                .choices
                .insert(ticket, (mission.id, mission.revision));
            result.push(Choice {
                ticket,
                title: mission.title,
                last_updated_ms: mission.updated_at_ms,
            });
        }
        result.sort_by(|left, right| {
            right
                .last_updated_ms
                .cmp(&left.last_updated_ms)
                .then(left.title.cmp(&right.title))
        });
        self.review = Some(review);
        Ok(result)
    }

    fn verify(&mut self, ticket: Uuid, scope: &ContextRef) -> Result<VerifiedProject, String> {
        let review = self
            .review
            .as_mut()
            .filter(|review| review.deadline > Instant::now() && &review.scope == scope)
            .ok_or("The terminal or project list changed. Load the available projects again.")?;
        let (id, revision) = review
            .choices
            .remove(&ticket)
            .ok_or("Choose a project from the current Workspace list.")?;
        let WorkspaceReply::Mission { mission, .. } = request_host(
            &mut self.client,
            WorkspaceCommand::ReadMission { id: id.clone() },
        )?
        else {
            return Err("Workspace did not return that saved project.".into());
        };
        if mission.id != id || mission.revision != revision || !eligible_mission(&mission) {
            return Err("The saved project changed. Load the available projects again.".into());
        }

        // Mission writes validate these links against the durable task catalog.
        // Reinspect a bounded set so a replaced run cannot prove current membership.
        for link in mission
            .repositories
            .iter()
            .flat_map(|repository| &repository.tasks)
            .take(4)
        {
            let response = request_host(
                &mut self.client,
                WorkspaceCommand::InspectNative {
                    id: link.conversation.clone(),
                },
            );
            if let Ok(WorkspaceReply::Native { snapshot, .. }) = response {
                if matches_source(&snapshot, link) {
                    return Ok(VerifiedProject {
                        id,
                        title: mission.title,
                    });
                }
            }
        }
        Err("Workspace could not verify a current local task run linked to this project.".into())
    }
}

impl Workspace {
    pub(crate) async fn eva_failed_output_mission(
        &self,
        id: String,
    ) -> Result<FailedOutputMission, String> {
        crate::run_bridge(self.eva_projects.clone(), move |catalog| {
            catalog.failed_output_mission(id)
        })
        .await
    }
}

pub(super) fn eligible_mission(mission: &WorkspaceMission) -> bool {
    mission.revision > 0
        && mission
            .id
            .strip_prefix("mission:")
            .and_then(|id| Uuid::parse_str(id).ok())
            .is_some_and(|id| mission.id == format!("mission:{id}"))
        && mission
            .repositories
            .iter()
            .flat_map(|repository| &repository.tasks)
            .next()
            .is_some()
}

pub(super) fn matches_source(
    snapshot: &NativeSnapshot,
    link: &jterm_core::agent_workspace::WorkspaceMissionTaskRef,
) -> bool {
    snapshot.id == link.conversation
        && snapshot.task.id == link.task_id
        && snapshot.incarnation == link.run_id
        && snapshot.sequence >= link.source_sequence
}

#[tauri::command]
pub(crate) async fn eva_workspace_projects<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    action: Action,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Reply, String> {
    crate::require_terminal_window(&window)?;
    let scope = work_card::project_scope(&window).await?;
    match action {
        Action::List {} => {
            let projects = crate::run_bridge(workspace.eva_projects.clone(), move |catalog| {
                catalog.list(scope)
            })
            .await?;
            Ok(Reply::Choices { projects })
        }
        Action::Bind { ticket } => {
            let original = scope.clone();
            let project = crate::run_bridge(workspace.eva_projects.clone(), move |catalog| {
                catalog.verify(ticket, &original)
            })
            .await?;
            let title = project.title.clone();
            work_card::apply_project(&window, scope, Some(project)).await?;
            Ok(Reply::Applied {
                project: Some(title),
            })
        }
        Action::Clear {} => {
            work_card::apply_project(&window, scope, None).await?;
            Ok(Reply::Applied { project: None })
        }
    }
}
