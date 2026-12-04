//! Read-only observation of linked Eva tasks, independent of the native view.
use super::TaskReport;
use companion_host::{ContextRef, SharedHost};
use jterm_core::{
    agent_task::EvaTaskBinding,
    agent_workspace::{task_id, WorkspaceClient, WorkspaceCommand, WorkspaceEvent, WorkspaceReply},
};
use std::{
    collections::HashMap,
    time::{Duration, Instant},
};

const INTERVAL: Duration = Duration::from_secs(5);
const RECEIPT_WINDOW: Duration = Duration::from_secs(10);
const POLL_INTERVAL: Duration = Duration::from_millis(100);
const BATCH_TASKS: usize = 4;
const NAMESPACE: &str = "aether:workspace-native";

#[derive(Default)]
pub(crate) struct Monitor {
    client: Option<WorkspaceClient>,
    pending: HashMap<u64, (String, Instant)>,
    admission: Option<(u64, u64)>,
    next: Option<Instant>,
    offset: usize,
}

pub(super) fn matches_binding(
    binding: &EvaTaskBinding,
    operation: &str,
    origin: &ContextRef,
    host: &str,
) -> bool {
    binding.operation_id == operation
        && binding.origin_host_id == host
        && origin.host_id == host
        && binding.project_id == origin.project_id
        && binding.origin_revision == origin.revision
}

pub(super) fn receipt_current(received_at: Instant, now: Instant) -> bool {
    now.saturating_duration_since(received_at) < RECEIPT_WINDOW
}

impl Monitor {
    pub(crate) fn update(&mut self, host: &mut SharedHost, closing: bool) -> Option<Instant> {
        let now = Instant::now();
        let admission = (
            host.gate.connection_generation(),
            host.gate.admission_generation(),
        );
        if self.admission != Some(admission) {
            *self = Self::default();
            self.admission = Some(admission);
        }
        if closing || !host.gate.admits_work_card() || !host.gate.agent_task_progress_supported() {
            self.client = None;
            self.pending.clear();
            self.next = None;
            return None;
        }
        let tasks: Vec<String> = host
            .handoffs
            .observable_tasks()
            .map(str::to_owned)
            .collect();
        if tasks.is_empty() {
            self.client = None;
            self.pending.clear();
            self.next = None;
            return None;
        }
        if let Some(client) = &self.client {
            for WorkspaceEvent::Reply { request_id, result } in client.poll() {
                let Some((task, requested)) = self.pending.remove(&request_id) else {
                    continue;
                };
                if !receipt_current(requested, now) || !tasks.contains(&task) {
                    continue;
                }
                let Ok(WorkspaceReply::Native { snapshot, .. }) = result else {
                    continue;
                };
                let expected = task_id(NAMESPACE, &task);
                if expected.as_ref().ok() != Some(&snapshot.id)
                    || snapshot.task.id.to_string() != task
                {
                    continue;
                }
                let Some(report) = TaskReport::from_snapshot(&snapshot) else {
                    continue;
                };
                // Background observation requires the task's durable handoff
                // binding. The current host mapping is checked again at publish.
                if report.binding.is_some() {
                    report.publish(host);
                }
            }
        }
        self.pending
            .retain(|_, (_, requested)| receipt_current(*requested, now));
        if self.next.is_none_or(|deadline| now >= deadline) {
            let client = self
                .client
                .get_or_insert_with(WorkspaceClient::existing_native_observer);
            let batch = tasks.len().min(BATCH_TASKS);
            for index in 0..batch {
                let task = tasks[(self.offset + index) % tasks.len()].clone();
                if self.pending.values().any(|(pending, _)| pending == &task) {
                    continue;
                }
                let Ok(id) = task_id(NAMESPACE, &task) else {
                    continue;
                };
                if let Ok(request) = client.send(WorkspaceCommand::InspectNative { id }) {
                    self.pending.insert(request, (task, now));
                }
            }
            self.offset = (self.offset + batch) % tasks.len();
            self.next = Some(now + INTERVAL);
        }
        self.next
            .into_iter()
            .chain((!self.pending.is_empty()).then_some(now + POLL_INTERVAL))
            .min()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn progress_binding_requires_the_current_operation_host_project_and_revision() {
        let origin = ContextRef {
            host_id: "host".into(),
            pane_id: "pane".into(),
            task_id: None,
            project_id: Some("project".into()),
            revision: 7,
        };
        let binding = EvaTaskBinding {
            operation_id: "operation".into(),
            origin_host_id: "host".into(),
            project_id: Some("project".into()),
            origin_revision: 7,
        };
        assert!(matches_binding(&binding, "operation", &origin, "host"));
        assert!(!matches_binding(
            &binding,
            "retired-operation",
            &origin,
            "host"
        ));
        assert!(!matches_binding(
            &binding,
            "operation",
            &origin,
            "other-host"
        ));
        let changed_project = ContextRef {
            project_id: Some("other-project".into()),
            ..origin.clone()
        };
        assert!(!matches_binding(
            &binding,
            "operation",
            &changed_project,
            "host"
        ));
        let changed_revision = ContextRef {
            revision: 8,
            ..origin
        };
        assert!(!matches_binding(
            &binding,
            "operation",
            &changed_revision,
            "host"
        ));
    }

    #[test]
    fn an_idle_monitor_creates_no_workspace_observer() {
        let monitor = Monitor::default();
        assert!(monitor.client.is_none());
        assert!(monitor.pending.is_empty());
        assert!(monitor.next.is_none());
    }

    #[test]
    fn a_queued_receipt_expires_without_being_renewed_by_observation() {
        let received = Instant::now();
        assert!(receipt_current(
            received,
            received + RECEIPT_WINDOW - Duration::from_millis(1)
        ));
        assert!(!receipt_current(received, received + RECEIPT_WINDOW));
        assert!(!receipt_current(
            received,
            received + RECEIPT_WINDOW + INTERVAL
        ));
    }
}
