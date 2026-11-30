//! Read-only native task destinations for Eva's attention list.
use super::{eva_projects, request_host, Workspace};
use crate::{companion::work_card, eva_task_attention};
use companion_host::ContextRef;
use jterm_core::agent_workspace::{
    ConversationId, NativeSnapshot, WorkspaceClient, WorkspaceCommand, WorkspaceMissionTaskRef,
    WorkspaceReply,
};
use serde::Serialize;
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};
use tauri::WebviewWindow;
use uuid::Uuid;

const PAGE_ROWS: usize = 128;
const TICKET_WINDOW: Duration = Duration::from_secs(120);

#[derive(Serialize)]
pub(crate) struct List {
    scope_revision: u64,
    items: Vec<Choice>,
}

#[derive(Serialize)]
struct Choice {
    ticket: Uuid,
    title: String,
    reason: &'static str,
}

#[derive(Default)]
pub(super) struct Attention {
    client: Option<WorkspaceClient>,
    review: Option<Review>,
}

struct Review {
    context: ContextRef,
    deadline: Instant,
    tickets: HashMap<Uuid, Destination>,
}

struct Destination {
    item: eva_task_attention::Item,
    incarnation: String,
}

type ProjectLink = (String, WorkspaceMissionTaskRef);
type Bindings = HashMap<ConversationId, Vec<ProjectLink>>;

impl Attention {
    fn bindings(&mut self) -> Result<Bindings, String> {
        let WorkspaceReply::Missions { missions } =
            request_host(&mut self.client, WorkspaceCommand::MissionList)?
        else {
            return Err("Workspace could not verify project membership.".into());
        };
        let mut bindings = Bindings::new();
        for mission in missions.into_iter().filter(eva_projects::eligible_mission) {
            for link in mission.repositories.into_iter().flat_map(|repo| repo.tasks) {
                bindings
                    .entry(link.conversation.clone())
                    .or_default()
                    .push((mission.id.clone(), link));
            }
        }
        Ok(bindings)
    }

    fn inspect(&mut self, id: ConversationId) -> Result<NativeSnapshot, String> {
        let WorkspaceReply::Native { snapshot, .. } = request_host(
            &mut self.client,
            WorkspaceCommand::InspectNative { id: id.clone() },
        )?
        else {
            return Err("Workspace did not return the native task.".into());
        };
        if snapshot.id != id {
            return Err("Workspace returned a different native task.".into());
        }
        Ok(*snapshot)
    }

    fn list(&mut self, context: ContextRef) -> Result<List, String> {
        self.review = None;
        let bindings = self.bindings()?;
        let mut before = None;
        let mut items = Vec::new();
        let mut incarnations = HashMap::new();
        loop {
            let WorkspaceReply::CatalogPage {
                rows, next_before, ..
            } = request_host(
                &mut self.client,
                WorkspaceCommand::CatalogPage {
                    before,
                    limit: PAGE_ROWS,
                },
            )?
            else {
                return Err("Workspace did not return the native task catalog.".into());
            };
            for row in rows {
                if !row.id.0.starts_with("jterm:task:") || row.facts.source_sequence.is_none() {
                    continue;
                }
                let links = bindings.get(&row.id).map(Vec::as_slice);
                let project = project_for(links, context.project_id.as_deref());
                if eva_task_attention::for_row(&row, Some(&context), project).is_none() {
                    continue;
                }
                let Ok(snapshot) = self.inspect(row.id) else {
                    continue;
                };
                if let Some(item) = project_item(&snapshot, &context, links) {
                    incarnations.insert(snapshot.id, snapshot.incarnation);
                    items.push(item);
                }
            }
            if next_before.is_none() || next_before >= before && before.is_some() {
                break;
            }
            before = next_before;
        }
        let scope_revision = context.revision;
        let mut tickets = HashMap::new();
        let items = eva_task_attention::ordered(items)
            .into_iter()
            .filter_map(|item| {
                let incarnation = incarnations.remove(&item.conversation)?;
                let ticket = Uuid::new_v4();
                let choice = Choice {
                    ticket,
                    title: item.title.clone(),
                    reason: item.reason.label(),
                };
                tickets.insert(ticket, Destination { item, incarnation });
                Some(choice)
            })
            .collect();
        self.review = Some(Review {
            context,
            deadline: Instant::now() + TICKET_WINDOW,
            tickets,
        });
        Ok(List {
            scope_revision,
            items,
        })
    }

    pub(super) fn verify(
        &mut self,
        ticket: Uuid,
        context: &ContextRef,
    ) -> Result<NativeSnapshot, String> {
        let destination = self
            .review
            .as_mut()
            .filter(|review| &review.context == context && review.deadline > Instant::now())
            .and_then(|review| review.tickets.remove(&ticket))
            .ok_or("The task list or terminal scope changed. Refresh the list and choose again.")?;
        let snapshot = self.inspect(destination.item.conversation.clone())?;
        let bindings = self.bindings()?;
        if snapshot.incarnation != destination.incarnation
            || project_item(
                &snapshot,
                context,
                bindings.get(&snapshot.id).map(Vec::as_slice),
            )
            .is_none_or(|item| !destination.item.same_destination(&item))
        {
            return Err(
                "The native task or project membership changed. Refresh the list and choose again."
                    .into(),
            );
        }
        Ok(snapshot)
    }
}

fn project_for<'a>(links: Option<&'a [ProjectLink]>, current: Option<&str>) -> Option<&'a str> {
    let links = links?;
    links
        .iter()
        .map(|(id, _)| id.as_str())
        .find(|id| Some(*id) == current)
        .or_else(|| links.first().map(|(id, _)| id.as_str()))
}

fn project_item(
    snapshot: &NativeSnapshot,
    context: &ContextRef,
    links: Option<&[ProjectLink]>,
) -> Option<eva_task_attention::Item> {
    let project = project_for(links, context.project_id.as_deref());
    if let Some(project) = project {
        // A stale link is insufficient evidence for including a task in a different project.
        if !links?
            .iter()
            .any(|(id, link)| id == project && eva_projects::matches_source(snapshot, link))
        {
            return None;
        }
    }
    eva_task_attention::for_row(&snapshot.row(), Some(context), project)
}

#[tauri::command]
pub(crate) async fn eva_task_attention_list<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    workspace: tauri::State<'_, Workspace>,
) -> Result<List, String> {
    crate::require_terminal_window(&window)?;
    let context = work_card::attention_scope(&window).await?;
    let original = context.clone();
    let list = crate::run_bridge(workspace.eva_attention.clone(), move |attention| {
        attention.list(context)
    })
    .await?;
    work_card::with_attention_scope(&window, move |current| {
        if current != &original {
            return Err("The terminal scope changed while loading native tasks.".into());
        }
        Ok(list)
    })
    .await
}
