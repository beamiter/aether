//! Explicit, existing-host-only project observation. No activation or launch.
use jterm_core::agent_workspace::{
    local_host_id, normalize_project_working_set_root, ProjectTerminalSnapshot, ProjectWorkingSet,
    WorkspaceClient, WorkspaceCommand, WorkspaceEvent, WorkspaceReply, WorkspaceSshHost,
};
use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};
use uuid::Uuid;

#[derive(Clone, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Source {
    Local,
    Remote { view: Uuid, host_id: String },
}

#[derive(Serialize)]
pub(crate) struct View {
    pub source: Source,
    pub query_root: String,
    pub expected_host_id: String,
    pub snapshot: Box<ProjectWorkingSet>,
}

pub(super) fn read(
    source: Source,
    root: String,
    remote: Option<WorkspaceSshHost>,
) -> Result<View, String> {
    let query_root = root;
    let root = normalize_project_working_set_root(&query_root)?;
    let (client, expected_host_id) = match (&source, remote) {
        (Source::Local, None) => (WorkspaceClient::existing(), local_host_id()),
        (Source::Remote { host_id, .. }, Some(host)) if &host.expected_host_id == host_id => {
            (WorkspaceClient::with_ssh_host(host)?, host_id.clone())
        }
        _ => return Err("The chosen Workspace host changed.".into()),
    };
    let request = client.send(WorkspaceCommand::InspectProjectWorkingSet { root: root.clone() })?;
    let deadline = Instant::now() + Duration::from_secs(85);
    while Instant::now() < deadline {
        for WorkspaceEvent::Reply { request_id, result } in client.poll() {
            if request_id != request {
                continue;
            }
            let WorkspaceReply::ProjectWorkingSet { snapshot } = result? else {
                return Err("The Workspace host did not return a project working set.".into());
            };
            snapshot.validate_for(&expected_host_id, &root)?;
            return Ok(View {
                source,
                query_root,
                expected_host_id,
                snapshot,
            });
        }
        std::thread::sleep(Duration::from_millis(8));
    }
    Err("Project working-set observation timed out. No session was opened or started.".into())
}

#[derive(Serialize)]
pub(crate) struct TerminalView {
    pub source: Source,
    pub expected_host_id: String,
    pub snapshot: Box<ProjectTerminalSnapshot>,
}

pub(super) fn read_terminal(
    source: Source,
    root: String,
    revision: String,
    conversation: jterm_core::agent_workspace::ConversationId,
    epoch: String,
    remote: Option<WorkspaceSshHost>,
) -> Result<TerminalView, String> {
    let root = normalize_project_working_set_root(&root)?;
    let (client, expected_host_id) = match (&source, remote) {
        (Source::Local, None) => (WorkspaceClient::existing(), local_host_id()),
        (Source::Remote { host_id, .. }, Some(host)) if &host.expected_host_id == host_id => {
            (WorkspaceClient::with_ssh_host(host)?, host_id.clone())
        }
        _ => return Err("The chosen Workspace host changed.".into()),
    };
    let request = client.send(WorkspaceCommand::InspectProjectTerminal {
        root: root.clone(),
        revision: revision.clone(),
        conversation: conversation.clone(),
        epoch: epoch.clone(),
    })?;
    let deadline = Instant::now() + Duration::from_secs(85);
    while Instant::now() < deadline {
        for WorkspaceEvent::Reply { request_id, result } in client.poll() {
            if request_id != request {
                continue;
            }
            let WorkspaceReply::ProjectTerminal { snapshot } = result? else {
                return Err("The Workspace host did not return a terminal screen.".into());
            };
            snapshot.validate_for(&expected_host_id, &root, &revision, &conversation, &epoch)?;
            return Ok(TerminalView {
                source,
                expected_host_id,
                snapshot,
            });
        }
        std::thread::sleep(Duration::from_millis(8));
    }
    Err("Terminal screen observation timed out.".into())
}
