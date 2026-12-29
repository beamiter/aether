//! One-use local tab batch close. No child is closed before the entire immutable
//! target set passes current attachment and process admission checks.
use super::*;
use serde::Serialize;
use std::{collections::HashSet, time::Instant};
use tauri_terminal_frame_bridge::live::CloseWork;
const DEADLINE: Duration = Duration::from_secs(120);

pub(super) struct Grant {
    token: String,
    expires: Instant,
    targets: Vec<Target>,
}
struct Target {
    work: CloseWork,
    identity: String,
}
#[derive(Serialize)]
pub(crate) struct Prepared {
    pub token: String,
    pub targets: Vec<Attachment>,
    pub work: Vec<CloseWork>,
    pub requires_confirmation: bool,
}
#[derive(Serialize)]
pub(crate) struct Failure {
    pub owner: Attachment,
    pub error: String,
}
#[derive(Default, Serialize)]
pub(crate) struct Outcome {
    pub closed: Vec<Attachment>,
    pub failures: Vec<Failure>,
    pub cleanup_pending: Vec<Attachment>,
}
impl LocalSessions {
    fn inspect_close_targets<'a>(
        &self,
        owners: impl Iterator<Item = &'a Attachment>,
    ) -> Result<Vec<Target>, String> {
        // Stable session lookup, never an epoch search or active-view lookup.
        let targets = owners
            .map(|owner| {
                let owned = self
                    .registry
                    .sessions
                    .get(&owner.session)
                    .ok_or("A selected local terminal is no longer retained.")?;
                Ok((&owned.bridge, owner))
            })
            .collect::<Result<Vec<_>, String>>()?;
        Ok(LiveBridge::inspect_close_batch(&targets)?
            .into_iter()
            .map(|(work, identity)| Target { work, identity })
            .collect())
    }
    /// Refresh only a known retained stable identity. This never activates a
    /// view or grants input; the later preparation still requires exact leases.
    pub(crate) fn resolve_close_local_panes(
        &self,
        owners: Vec<Attachment>,
    ) -> Result<Vec<Attachment>, String> {
        if owners.is_empty() || owners.len() > MAX_LOCAL_SHELLS {
            return Err("Select between one and eight local terminals.".into());
        }
        let mut seen = HashSet::new();
        owners
            .iter()
            .map(|owner| {
                if owner.epoch == 0
                    || owner.generation == 0
                    || !tauri_terminal_frame_bridge::terminal_transport::valid_identity(
                        &owner.session,
                    )
                    || !seen.insert(owner.session.clone())
                {
                    return Err("Select unique valid local terminal attachments.".into());
                }
                self.refresh_retained_attachment(owner)
            })
            .collect()
    }
    pub(crate) fn prepare_close_local_panes(
        &mut self,
        owners: Vec<Attachment>,
    ) -> Result<Prepared, String> {
        self.pending_close_batch = None;
        if owners.is_empty() || owners.len() > MAX_LOCAL_SHELLS {
            return Err("Select between one and eight local terminals.".into());
        }
        if owners.iter().any(|owner| {
            owner.epoch == 0
                || owner.generation == 0
                || !tauri_terminal_frame_bridge::terminal_transport::valid_identity(&owner.session)
        }) {
            return Err("Select valid current local terminal attachments.".into());
        }
        let mut seen = HashSet::new();
        if owners
            .iter()
            .any(|owner| !seen.insert(owner.session.clone()))
        {
            return Err("Select each local terminal once.".into());
        }
        let targets = self.inspect_close_targets(owners.iter())?;
        let token = uuid::Uuid::new_v4().to_string();
        let result = Prepared {
            token: token.clone(),
            targets: owners,
            work: targets.iter().map(|target| target.work.clone()).collect(),
            requires_confirmation: targets
                .iter()
                .any(|target| target.work.requires_confirmation),
        };
        self.pending_close_batch = Some(Grant {
            token,
            expires: Instant::now() + DEADLINE,
            targets,
        });
        Ok(result)
    }
    pub(crate) fn cancel_close_local_panes(&mut self, token: &str) -> bool {
        if self
            .pending_close_batch
            .as_ref()
            .is_some_and(|grant| grant.token == token)
        {
            self.pending_close_batch = None;
            true
        } else {
            false
        }
    }
    pub(crate) fn commit_close_local_panes(
        &mut self,
        token: &str,
        confirmed: bool,
    ) -> Result<Outcome, String> {
        if !self
            .pending_close_batch
            .as_ref()
            .is_some_and(|grant| grant.token == token)
        {
            return Err("The close approval is no longer available. Prepare again.".into());
        }
        let requires_confirmation = self.reinspect_close_local_panes(token);
        let grant = self.pending_close_batch.take().unwrap();
        if requires_confirmation? && !confirmed {
            return Ok(Outcome::default());
        }
        // Entire-set admission above holds the registry mutex supplied by the
        // IPC worker. Kernel processes may still exit; report actual cleanup.
        Ok(finish_admitted(grant.targets, |target| {
            self.close_reviewed_pane(target)
        }))
    }

    // The registry lock cannot freeze jobs in the kernel. If a later pane
    // changes while an earlier one is closing, retain it for a fresh review.
    fn close_reviewed_pane(
        &mut self,
        target: &Target,
    ) -> Result<tauri_terminal_frame_bridge::live::CloseOutcome, String> {
        self.close_pane_after_review(
            &target.work.owner,
            target.work.requires_confirmation,
            |bridge| {
                let work = bridge.close_work_for_batch(&target.work.owner)?;
                if work.reason != target.work.reason
                    || work.requires_confirmation != target.work.requires_confirmation
                    || (work.requires_confirmation
                        && bridge.close_work_identity(&work.owner)? != target.identity)
                {
                    return Err(
                        "Terminal work changed during close. Review this pane again.".into(),
                    );
                }
                Ok(work)
            },
        )
    }

    pub(crate) fn validate_close_local_panes(
        &self,
        token: &str,
        confirmed: bool,
    ) -> Result<(), String> {
        if self.reinspect_close_local_panes(token)? && !confirmed {
            return Err("Selected local terminals require confirmation.".into());
        }
        Ok(())
    }

    fn reinspect_close_local_panes(&self, token: &str) -> Result<bool, String> {
        let grant = self
            .pending_close_batch
            .as_ref()
            .filter(|grant| grant.token == token)
            .ok_or("The close approval is no longer available. Prepare again.")?;
        if Instant::now() >= grant.expires {
            return Err("The close approval expired. Prepare again.".into());
        }
        let fresh =
            self.inspect_close_targets(grant.targets.iter().map(|target| &target.work.owner))?;
        // A grant can expire while the process inspection is running.
        if Instant::now() >= grant.expires {
            return Err("The close approval expired. Prepare again.".into());
        }
        for (before, after) in grant.targets.iter().zip(&fresh) {
            if before.identity != after.identity
                || before.work.reason != after.work.reason
                || before.work.requires_confirmation != after.work.requires_confirmation
            {
                return Err(
                    "Selected terminal work changed. No terminals closed; prepare again.".into(),
                );
            }
        }
        Ok(fresh.iter().any(|target| target.work.requires_confirmation))
    }
}

fn finish_admitted(
    targets: Vec<Target>,
    mut close: impl FnMut(&Target) -> Result<tauri_terminal_frame_bridge::live::CloseOutcome, String>,
) -> Outcome {
    let mut result = Outcome::default();
    for target in targets {
        let receipt = close(&target);
        let owner = target.work.owner;
        match receipt {
            Ok(receipt) if receipt.closed => {
                if receipt.cleanup_pending {
                    result.cleanup_pending.push(owner.clone());
                }
                result.closed.push(owner);
            }
            Ok(_) => result.failures.push(Failure {
                owner,
                error: "Terminal closure was not confirmed.".into(),
            }),
            Err(error) => result.failures.push(Failure { owner, error }),
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use tauri_terminal_frame_bridge::SnapshotFormat;
    fn terminal(sessions: &mut LocalSessions, local: &Arc<Mutex<LocalSessions>>) -> Attachment {
        // The test explicitly parks the native reader so a second retained PTY
        // can be created without changing/recovering the first attachment.
        sessions.registry.reader = None;
        sessions
            .open_fresh(
                false,
                SnapshotFormat::Channel.into(),
                None,
                None,
                None,
                Arc::downgrade(local),
            )
            .unwrap()
    }
    fn idle(sessions: &mut LocalSessions, owner: &Attachment) {
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            let bridge = &mut sessions
                .registry
                .sessions
                .get_mut(&owner.session)
                .unwrap()
                .bridge;
            bridge.poll(owner.epoch).unwrap();
            if !bridge.close_work(owner).unwrap().requires_confirmation {
                break;
            }
            assert!(Instant::now() < until);
            thread::sleep(Duration::from_millis(5));
        }
    }
    #[test]
    fn grouped_close_keeps_the_identity_of_each_parked_terminal_in_caller_order() {
        let (_slot, local) = crate::local_sessions::fixture::desktop();
        let mut sessions = local.lock().unwrap();
        let first = terminal(&mut sessions, &local);
        let second = terminal(&mut sessions, &local);
        idle(&mut sessions, &first);
        idle(&mut sessions, &second);
        let order = [&second, &first];
        let group = sessions.inspect_close_targets(order.into_iter()).unwrap();
        assert_eq!(group.len(), order.len());
        for (target, owner) in group.iter().zip(order) {
            let bridge = &sessions.registry.sessions[&owner.session].bridge;
            assert_eq!(&target.work.owner, owner);
            assert_eq!(target.work.reason, bridge.close_work(owner).unwrap().reason);
            assert_eq!(target.identity, bridge.close_work_identity(owner).unwrap());
        }
        let bridge = &sessions.registry.sessions[&first.session].bridge;
        assert!(LiveBridge::inspect_close_batch(&[(bridge, &first); 2]).is_err());
        assert!(LiveBridge::inspect_close_batch(&[(bridge, &first); 9]).is_err());
        assert!(LiveBridge::inspect_close_batch(&[(bridge, &second)]).is_err());
        for owner in order {
            assert!(sessions.close_pane(owner, true).unwrap().closed);
        }
    }
    #[test]
    fn cancellation_and_one_use_commit_keep_exact_parked_targets() {
        let (_slot, local) = crate::local_sessions::fixture::desktop();
        let mut sessions = local.lock().unwrap();
        let first = terminal(&mut sessions, &local);
        let second = terminal(&mut sessions, &local);
        idle(&mut sessions, &first);
        idle(&mut sessions, &second);
        sessions.registry.reader = None; // Active source may be SSH; no activation is required.
        let prepared = sessions
            .prepare_close_local_panes(vec![second.clone(), first.clone()])
            .unwrap();
        assert_eq!(prepared.targets, vec![second.clone(), first.clone()]);
        assert!(sessions.cancel_close_local_panes(&prepared.token));
        assert!(sessions
            .commit_close_local_panes(&prepared.token, true)
            .is_err());
        assert_eq!(sessions.registry.sessions.len(), 2);
        let prepared = sessions
            .prepare_close_local_panes(vec![second.clone(), first.clone()])
            .unwrap();
        assert!(!prepared.requires_confirmation);
        let result = sessions
            .commit_close_local_panes(&prepared.token, false)
            .unwrap();
        assert_eq!(result.closed, vec![second, first]);
        assert!(result.failures.is_empty());
        assert!(sessions.registry.sessions.is_empty());
        assert!(sessions
            .commit_close_local_panes(&prepared.token, true)
            .is_err());
    }
    #[test]
    fn stale_target_and_idle_becoming_busy_close_none() {
        let (_slot, local) = crate::local_sessions::fixture::desktop();
        let mut sessions = local.lock().unwrap();
        let first = terminal(&mut sessions, &local);
        let second = terminal(&mut sessions, &local);
        idle(&mut sessions, &first);
        idle(&mut sessions, &second);
        assert!(sessions
            .prepare_close_local_panes(vec![first.clone(), first.clone()])
            .is_err());
        let foreign = Attachment {
            session: "f".repeat(32),
            ..first.clone()
        };
        assert!(sessions
            .prepare_close_local_panes(vec![first.clone(), foreign])
            .is_err());
        let wrong_epoch = Attachment {
            epoch: first.epoch,
            ..second.clone()
        };
        assert!(sessions
            .prepare_close_local_panes(vec![first.clone(), wrong_epoch])
            .is_err());
        assert_eq!(sessions.registry.sessions.len(), 2);
        let prepared = sessions
            .prepare_close_local_panes(vec![first.clone(), second.clone()])
            .unwrap();
        sessions
            .registry
            .sessions
            .get_mut(&second.session)
            .unwrap()
            .bridge
            .resume(Some(&second))
            .unwrap();
        assert!(sessions
            .commit_close_local_panes(&prepared.token, true)
            .is_err());
        assert_eq!(sessions.registry.sessions.len(), 2);
        let second = sessions.registry.sessions[&second.session]
            .bridge
            .attachment(second.epoch)
            .unwrap();
        let prepared = sessions
            .prepare_close_local_panes(vec![first.clone(), second.clone()])
            .unwrap();
        let bridge = &mut sessions
            .registry
            .sessions
            .get_mut(&second.session)
            .unwrap()
            .bridge;
        let frame = bridge.recover_frame(second.epoch).unwrap();
        bridge.acknowledge(second.epoch, frame.revision).unwrap();
        bridge
            .write_owned_raw(second.clone(), b"sleep 20\n".to_vec())
            .unwrap();
        let until = Instant::now() + Duration::from_secs(5);
        // Pending input already needs confirmation. Wait for the shell to
        // hand off the foreground before inspecting the running job.
        while bridge.close_work(&second).unwrap().reason != "foreground_job" {
            bridge.poll(second.epoch).unwrap();
            assert!(Instant::now() < until);
            thread::sleep(Duration::from_millis(5));
        }
        assert!(sessions
            .commit_close_local_panes(&prepared.token, true)
            .is_err());
        assert_eq!(sessions.registry.sessions.len(), 2);
        let prepared = sessions
            .prepare_close_local_panes(vec![first.clone(), second.clone()])
            .unwrap();
        assert!(prepared.requires_confirmation);
        let rejected = sessions
            .commit_close_local_panes(&prepared.token, false)
            .unwrap();
        assert!(rejected.closed.is_empty());
        assert_eq!(sessions.registry.sessions.len(), 2);
        let prepared = sessions
            .prepare_close_local_panes(vec![first, second])
            .unwrap();
        let closed = sessions
            .commit_close_local_panes(&prepared.token, true)
            .unwrap();
        assert_eq!(closed.closed.len(), 2);
    }
    #[test]
    fn vanished_target_expiry_and_old_tokens_never_consume_new_approval() {
        let (_slot, local) = crate::local_sessions::fixture::desktop();
        let mut sessions = local.lock().unwrap();
        let first = terminal(&mut sessions, &local);
        let second = terminal(&mut sessions, &local);
        idle(&mut sessions, &first);
        idle(&mut sessions, &second);
        let old = sessions
            .prepare_close_local_panes(vec![first.clone()])
            .unwrap();
        let fresh = sessions
            .prepare_close_local_panes(vec![first.clone(), second.clone()])
            .unwrap();
        assert!(!sessions.cancel_close_local_panes(&old.token));
        assert!(sessions.commit_close_local_panes(&old.token, true).is_err());
        assert_eq!(
            sessions.pending_close_batch.as_ref().unwrap().token,
            fresh.token
        );
        sessions.close(&second).unwrap();
        assert!(sessions
            .commit_close_local_panes(&fresh.token, true)
            .is_err());
        assert!(sessions.registry.sessions.contains_key(&first.session));
        let prepared = sessions
            .prepare_close_local_panes(vec![first.clone()])
            .unwrap();
        sessions.pending_close_batch.as_mut().unwrap().expires = Instant::now();
        assert!(sessions
            .commit_close_local_panes(&prepared.token, true)
            .is_err());
        assert!(sessions.registry.sessions.contains_key(&first.session));
    }
    #[test]
    fn confirmed_foreground_job_replacement_invalidates_whole_batch() {
        let (_slot, local) = crate::local_sessions::fixture::desktop();
        let mut sessions = local.lock().unwrap();
        let first = terminal(&mut sessions, &local);
        let second = terminal(&mut sessions, &local);
        idle(&mut sessions, &first);
        idle(&mut sessions, &second);
        let send = |sessions: &mut LocalSessions, bytes: Vec<u8>| {
            let bridge = &mut sessions
                .registry
                .sessions
                .get_mut(&second.session)
                .unwrap()
                .bridge;
            let frame = bridge.recover_frame(second.epoch).unwrap();
            bridge.acknowledge(second.epoch, frame.revision).unwrap();
            bridge.write_owned_raw(second.clone(), bytes).unwrap();
        };
        let wait_reason = |sessions: &mut LocalSessions, reason: &str| {
            let until = Instant::now() + Duration::from_secs(5);
            loop {
                let bridge = &mut sessions
                    .registry
                    .sessions
                    .get_mut(&second.session)
                    .unwrap()
                    .bridge;
                bridge.poll(second.epoch).unwrap();
                if bridge.close_work(&second).unwrap().reason == reason {
                    break;
                }
                assert!(Instant::now() < until);
                thread::sleep(Duration::from_millis(5));
            }
        };
        send(&mut sessions, b"sleep 20\n".to_vec());
        wait_reason(&mut sessions, "foreground_job");
        let prepared = sessions
            .prepare_close_local_panes(vec![first.clone(), second.clone()])
            .unwrap();
        let reviewed = sessions
            .inspect_close_targets([&second].into_iter())
            .unwrap();
        send(&mut sessions, vec![3]);
        wait_reason(&mut sessions, "pending_input");
        send(&mut sessions, b"sleep 21\n".to_vec());
        wait_reason(&mut sessions, "foreground_job");
        assert!(sessions.close_reviewed_pane(&reviewed[0]).is_err());
        assert!(sessions
            .commit_close_local_panes(&prepared.token, true)
            .is_err());
        assert_eq!(sessions.registry.sessions.len(), 2);
        let prepared = sessions
            .prepare_close_local_panes(vec![first, second])
            .unwrap();
        assert_eq!(
            sessions
                .commit_close_local_panes(&prepared.token, true)
                .unwrap()
                .closed
                .len(),
            2
        );
    }
    #[test]
    fn same_foreground_job_gaining_a_child_invalidates_the_whole_batch() {
        let (_slot, local) = crate::local_sessions::fixture::desktop();
        let mut sessions = local.lock().unwrap();
        let first = terminal(&mut sessions, &local);
        let second = terminal(&mut sessions, &local);
        idle(&mut sessions, &first);
        idle(&mut sessions, &second);

        let idle_targets = sessions
            .inspect_close_targets([&first, &second].into_iter())
            .unwrap();
        let send_until = |sessions: &mut LocalSessions, bytes: &[u8], phase: &str| {
            let bridge = &mut sessions
                .registry
                .sessions
                .get_mut(&second.session)
                .unwrap()
                .bridge;
            let frame = bridge.recover_frame(second.epoch).unwrap();
            bridge.acknowledge(second.epoch, frame.revision).unwrap();
            assert_eq!(
                bridge
                    .write_owned_raw(second.clone(), bytes.to_vec())
                    .unwrap(),
                bytes.len()
            );
            let deadline = Instant::now() + Duration::from_secs(5);
            loop {
                bridge.pump_unpublished().unwrap();
                let title = bridge.reported_title(second.epoch).unwrap();
                if let Some(pid) = title.strip_prefix(phase) {
                    assert_eq!(bridge.close_work(&second).unwrap().reason, "foreground_job");
                    break pid.parse::<u32>().unwrap();
                }
                assert!(
                    Instant::now() < deadline,
                    "waiting for {phase}, got {title:?}"
                );
                thread::sleep(Duration::from_millis(5));
            }
        };
        // The same foreground sh stays in wait while a new subshell blocks
        // on the PTY. POSIX $$ in the subshell still names its parent shell.
        let command = br#"/bin/sh -c 'printf "\033]2;alone-%s\007" "$$"; read -r go; (printf "\033]2;paired-%s\007" "$$"; read -r done) </dev/tty & wait'
"#;
        let pid = send_until(&mut sessions, command, "alone-");
        let prepared = sessions
            .prepare_close_local_panes(vec![first.clone(), second.clone()])
            .unwrap();
        assert!(prepared.requires_confirmation);
        assert_eq!(send_until(&mut sessions, b"go\n", "paired-"), pid);
        let grant = sessions.pending_close_batch.as_ref().unwrap();
        let bridge = &sessions.registry.sessions[&second.session].bridge;
        assert_eq!(grant.targets[1].work.reason, "foreground_job");
        assert_ne!(
            grant.targets[1].identity,
            bridge.close_work_identity(&second).unwrap()
        );

        assert!(sessions
            .commit_close_local_panes(&prepared.token, true)
            .is_err());
        assert!(sessions.pending_close_batch.is_none());
        for owner in [&first, &second] {
            sessions.registry.sessions[&owner.session]
                .bridge
                .validate_attachment(owner)
                .unwrap();
        }
        // Simulate this job starting after the group passed admission. The
        // last per-pane check must leave the new job running.
        let outcome = finish_admitted(idle_targets, |target| sessions.close_reviewed_pane(target));
        assert_eq!(outcome.closed, vec![first]);
        assert_eq!(outcome.failures.len(), 1);
        assert_eq!(outcome.failures[0].owner, second);
        let remaining = &sessions.registry.sessions[&second.session].bridge;
        assert_eq!(
            remaining.close_work(&second).unwrap().reason,
            "foreground_job"
        );
        assert!(sessions.close_pane(&second, true).unwrap().closed);
    }
    #[test]
    fn admitted_cleanup_reports_exact_partial_results_and_continues() {
        let owners = (1..=3)
            .map(|epoch| Attachment {
                session: format!("{epoch:032x}"),
                epoch,
                generation: 1,
            })
            .collect::<Vec<_>>();
        let targets = owners
            .iter()
            .map(|owner| Target {
                work: CloseWork {
                    owner: owner.clone(),
                    requires_confirmation: false,
                    reason: "idle".into(),
                    description: "test".into(),
                },
                identity: String::new(),
            })
            .collect();
        let mut visited = Vec::new();
        let result = finish_admitted(targets, |target| {
            let owner = &target.work.owner;
            visited.push(owner.clone());
            if owner.epoch == 2 {
                return Err("injected cleanup failure".into());
            }
            Ok(tauri_terminal_frame_bridge::live::CloseOutcome {
                closed: true,
                cleanup_pending: owner.epoch == 1,
                work: target.work.clone(),
            })
        });
        assert_eq!(visited, owners);
        assert_eq!(result.closed, vec![owners[0].clone(), owners[2].clone()]);
        assert_eq!(result.cleanup_pending, vec![owners[0].clone()]);
        assert_eq!(result.failures.len(), 1);
        assert_eq!(result.failures[0].owner, owners[1]);
        assert_eq!(result.failures[0].error, "injected cleanup failure");
    }
    #[test]
    fn resolver_refreshes_parked_generations_without_activation_or_grant_mutation() {
        let (_slot, local) = crate::local_sessions::fixture::desktop();
        let mut sessions = local.lock().unwrap();
        let first = terminal(&mut sessions, &local);
        let second = terminal(&mut sessions, &local);
        idle(&mut sessions, &first);
        idle(&mut sessions, &second);
        let pending = sessions
            .prepare_close_local_panes(vec![first.clone()])
            .unwrap();
        let rotated = sessions
            .registry
            .sessions
            .get_mut(&second.session)
            .unwrap()
            .bridge
            .resume(Some(&second))
            .unwrap()
            .unwrap()
            .owner;
        sessions.registry.reader = None;
        let resolved = sessions
            .resolve_close_local_panes(vec![second.clone(), first.clone()])
            .unwrap();
        assert_eq!(resolved, vec![rotated.clone(), first.clone()]);
        assert!(sessions.registry.reader.is_none());
        assert_eq!(
            sessions.pending_close_batch.as_ref().unwrap().token,
            pending.token
        );
        assert!(sessions
            .prepare_close_local_panes(vec![second.clone()])
            .is_err());
        let future = Attachment {
            generation: rotated.generation + 1,
            ..rotated.clone()
        };
        assert!(sessions
            .resolve_close_local_panes(vec![first.clone(), future])
            .is_err());
        let foreign = Attachment {
            session: "f".repeat(32),
            ..first.clone()
        };
        assert!(sessions.resolve_close_local_panes(vec![foreign]).is_err());
        let wrong_epoch = Attachment {
            epoch: first.epoch,
            ..rotated.clone()
        };
        assert!(sessions
            .resolve_close_local_panes(vec![wrong_epoch])
            .is_err());
        assert!(sessions
            .resolve_close_local_panes(vec![first.clone(), first])
            .is_err());
        assert_eq!(sessions.registry.sessions.len(), 2);
        let prepared = sessions
            .prepare_close_local_panes(resolved.clone())
            .expect("prepare close with refreshed parked attachments");
        assert_eq!(prepared.targets, resolved);
        assert!(sessions.registry.reader.is_none());
    }
}
