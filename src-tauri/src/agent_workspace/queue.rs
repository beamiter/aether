//! Native view over the shared Workspace dependency queue and its typed receipts.
use super::native_tasks;
use jterm_core::agent_workspace::{
    ConversationId, ConversationKind, WorkspaceClient, WorkspaceCommand as Command,
    WorkspaceExecutionLocation, WorkspaceQueueChange, WorkspaceQueueIntent, WorkspaceQueueSnapshot,
    WorkspaceQueueState, WorkspaceQueueUpdate, WorkspaceReply,
};
use jterm_core::review_input::safe_inline_display;

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields, tag = "operation", rename_all = "snake_case")]
pub(crate) enum Choice {
    Read,
    Save {
        source: native_tasks::Identity,
        revision: String,
        dependencies: Vec<ConversationId>,
    },
    Remove {
        source: native_tasks::Identity,
        revision: String,
    },
}

impl Choice {
    pub(super) fn source(&self) -> Option<&native_tasks::Identity> {
        match self {
            Self::Read => None,
            Self::Save { source, .. } | Self::Remove { source, .. } => Some(source),
        }
    }
}

#[derive(serde::Serialize)]
pub(crate) struct View {
    revision: String,
    rows: Vec<Row>,
    tasks: Vec<Task>,
}

#[derive(serde::Serialize)]
struct Row {
    id: ConversationId,
    title: String,
    state: &'static str,
    status: &'static str,
    ready: bool,
    waiting: usize,
    reason: Option<String>,
    location: String,
    dependencies: Vec<ConversationId>,
}

#[derive(serde::Serialize)]
struct Task {
    id: ConversationId,
    title: String,
    provider: String,
    directory: String,
    available: bool,
}

// Filters use a stable category, never the translated display label. Preserve
// the host's distinction between a review and a draft ready to launch.
fn category(state: WorkspaceQueueState, complete: bool) -> &'static str {
    use WorkspaceQueueState::*;
    match state {
        Ready if complete => "ready",
        Ready | Interrupted => "unconfirmed",
        WaitingDependencies => "waiting",
        Active => "running",
        Review => "review",
        Completed => "accepted",
        Blocked => "blocked",
        Unavailable => "unavailable",
    }
}

#[derive(Default)]
pub(super) struct Queue {
    client: Option<WorkspaceClient>,
    observed: Option<u64>,
}

impl Queue {
    pub(super) fn execute(
        &mut self,
        choice: Choice,
        source: Option<ConversationId>,
    ) -> Result<View, String> {
        let current = self.read()?;
        let change = match choice {
            Choice::Read => return self.project(current),
            Choice::Save {
                revision,
                dependencies,
                ..
            } => {
                self.require_current(&revision, &current)?;
                let id =
                    source.ok_or("Select the exact native task before saving its queue plan")?;
                let location = current
                    .entries
                    .iter()
                    .find(|entry| entry.intent.id == id)
                    .map_or(WorkspaceExecutionLocation::Local, |entry| {
                        entry.intent.location.clone()
                    });
                let intent = WorkspaceQueueIntent {
                    id,
                    dependencies,
                    location,
                };
                intent.validate()?;
                WorkspaceQueueChange::Upsert { intent }
            }
            Choice::Remove { revision, .. } => {
                self.require_current(&revision, &current)?;
                let id =
                    source.ok_or("Select the exact native task before removing its queue plan")?;
                WorkspaceQueueChange::Remove { id }
            }
        };

        let expected = current
            .revision
            .checked_add(1)
            .ok_or("Task queue revision exhausted")?;
        let WorkspaceReply::Queue { snapshot } = super::request_host(
            &mut self.client,
            Command::QueueUpdate {
                update: WorkspaceQueueUpdate {
                    expected_revision: current.revision,
                    change,
                },
            },
        )?
        else {
            return Err("Missing shared queue update receipt".into());
        };
        if snapshot.revision != expected {
            return Err("Unexpected shared queue revision".into());
        }
        self.project(snapshot).map_err(|error| {
            format!("Queue revision {expected} was saved. Refresh to read readiness: {error}")
        })
    }

    fn require_current(
        &self,
        revision: &str,
        snapshot: &WorkspaceQueueSnapshot,
    ) -> Result<(), String> {
        if self.observed != Some(snapshot.revision) || snapshot.revision.to_string() != revision {
            return Err("The task queue changed in another view; refresh before retrying".into());
        }
        Ok(())
    }

    fn read(&mut self) -> Result<WorkspaceQueueSnapshot, String> {
        match super::request_host(&mut self.client, Command::QueueSnapshot)? {
            WorkspaceReply::Queue { snapshot } => Ok(snapshot),
            _ => Err("Missing shared queue snapshot".into()),
        }
    }

    fn project(&mut self, snapshot: WorkspaceQueueSnapshot) -> Result<View, String> {
        let WorkspaceReply::Catalog { rows } =
            super::request_host(&mut self.client, Command::Refresh)?
        else {
            return Err("Missing Workspace task catalog".into());
        };
        let complete = rows.len() < 4096;
        let queue_rows = snapshot
            .project(&rows)
            .into_iter()
            .zip(snapshot.entries.iter())
            .map(|(row, entry)| {
                let verified = row.state != WorkspaceQueueState::Ready || complete;
                Row {
                    id: row.id,
                    title: safe_inline_display(&row.title, 512),
                    state: if verified {
                        row.state.label()
                    } else {
                        "Readiness unconfirmed"
                    },
                    ready: complete && row.state == WorkspaceQueueState::Ready,
                    status: category(row.state, complete),
                    waiting: row.blocked_by.len(),
                    reason: row.reason.map(|reason| safe_inline_display(&reason, 1024)),
                    location: safe_inline_display(&row.location.label(), 1024),
                    dependencies: entry.intent.dependencies.clone(),
                }
            })
            .collect();
        let tasks = rows
            .into_iter()
            .filter(|row| row.kind == ConversationKind::Task && !row.archived)
            .map(|row| Task {
                available: row.facts.source_sequence.is_some() && row.id.0.len() <= 16384,
                id: row.id,
                title: safe_inline_display(&row.title, 512),
                provider: safe_inline_display(&row.provider, 128),
                directory: safe_inline_display(&row.cwd, 512),
            })
            .collect();
        self.observed = Some(snapshot.revision);
        Ok(View {
            rows: queue_rows,
            tasks,
            revision: snapshot.revision.to_string(),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_ready_draft_from_a_complete_catalog_is_in_the_ready_filter() {
        use WorkspaceQueueState::*;
        assert_eq!(category(Ready, true), "ready");
        assert_eq!(category(Ready, false), "unconfirmed");
        assert_eq!(category(Review, true), "review");
        assert_eq!(category(WaitingDependencies, true), "waiting");
        assert_eq!(category(Completed, false), "accepted");
        for state in [Review, Unavailable, Blocked, Active, Interrupted] {
            assert_ne!(category(state, true), "ready");
        }
    }
}
