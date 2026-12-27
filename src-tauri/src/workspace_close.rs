//! One review for an exact set of local and SSH workspace panes.
use crate::{local_sessions::LocalSessions, run_bridge, ssh_terminal::close_batch as ssh};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::{live::CloseWork, semantic::Attachment};

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Target {
    Local { owner: Attachment },
    Ssh { view_id: String, owner: Attachment },
}

impl From<Attachment> for Target {
    fn from(owner: Attachment) -> Self {
        Self::Local { owner }
    }
}

impl From<ssh::Target> for Target {
    fn from(target: ssh::Target) -> Self {
        Self::Ssh {
            view_id: target.view_id,
            owner: target.owner,
        }
    }
}

#[derive(Serialize)]
pub(crate) struct Prepared {
    token: String,
    targets: Vec<Target>,
    work: Vec<CloseWork>,
    requires_confirmation: bool,
}

#[derive(Serialize)]
struct Failure {
    target: Target,
    error: String,
}

impl Failure {
    fn new(target: Target, error: String) -> Self {
        Self {
            target,
            error: error.chars().take(512).collect(),
        }
    }
}

#[derive(Default, Serialize)]
pub(crate) struct Outcome {
    closed: Vec<Target>,
    failures: Vec<Failure>,
    cleanup_pending: Vec<Target>,
    warnings: Vec<Failure>,
}

struct Pending {
    token: String,
    expires: Instant,
    local: Option<String>,
    remote: Option<String>,
    local_owners: Vec<Attachment>,
    local_needs_confirmation: bool,
}

#[derive(Default)]
pub(crate) struct State {
    busy: bool,
    pending: Option<Pending>,
}

type Locals = Arc<Mutex<LocalSessions>>;
type Remotes = Arc<Mutex<crate::ssh_terminal::SshTerminal>>;

struct Operation(Arc<Mutex<State>>);

impl Operation {
    fn begin(shared: Arc<Mutex<State>>) -> Result<Self, String> {
        let mut state = shared
            .lock()
            .map_err(|_| "Workspace close state unavailable.")?;
        if state.busy {
            return Err("A workspace close operation is already running.".into());
        }
        state.busy = true;
        drop(state);
        Ok(Self(shared))
    }

    fn take(&self, token: Option<&str>) -> Result<Option<Pending>, String> {
        let mut state = self
            .0
            .lock()
            .map_err(|_| "Workspace close state unavailable.")?;
        if token.is_some_and(|token| {
            state
                .pending
                .as_ref()
                .is_none_or(|pending| pending.token != token)
        }) {
            return Err("The workspace close approval is no longer available.".into());
        }
        Ok(state.pending.take())
    }
}

impl Drop for Operation {
    fn drop(&mut self) {
        if let Ok(mut state) = self.0.lock() {
            state.busy = false;
        }
    }
}

async fn cancel_backends(pending: &Pending, local: &Locals, remote: &Remotes) {
    if let Some(token) = pending.local.clone() {
        let _ = run_bridge(local.clone(), move |local| {
            Ok(local.cancel_close_local_panes(&token))
        })
        .await;
    }
    if let Some(token) = pending.remote.as_deref() {
        let _ = ssh::cancel(remote.clone(), token).await;
    }
}

pub(crate) async fn prepare(
    state: Arc<Mutex<State>>,
    local: Locals,
    remote: Remotes,
    targets: Vec<Target>,
) -> Result<Prepared, String> {
    if targets.is_empty() || targets.len() > 16 {
        return Err("Select a bounded workspace pane group.".into());
    }
    let mut local_keys = HashSet::new();
    let mut remote_keys = HashSet::new();
    let mut locals = Vec::new();
    let mut remotes = Vec::new();
    let is_local = targets
        .iter()
        .map(|target| match target {
            Target::Local { owner } if local_keys.insert(owner.session.clone()) => {
                locals.push(owner.clone());
                Ok(true)
            }
            Target::Ssh { view_id, owner } if remote_keys.insert(view_id.clone()) => {
                remotes.push(ssh::Target {
                    view_id: view_id.clone(),
                    owner: owner.clone(),
                });
                Ok(false)
            }
            _ => Err("A pane was selected more than once.".to_owned()),
        })
        .collect::<Result<Vec<_>, _>>()?;
    let operation = Operation::begin(state)?;
    if let Some(previous) = operation.take(None)? {
        cancel_backends(&previous, &local, &remote).await;
    }
    let local_ready = if locals.is_empty() {
        None
    } else {
        Some(
            run_bridge(local.clone(), move |local| {
                let owners = local.resolve_close_local_panes(locals)?;
                local.prepare_close_local_panes(owners)
            })
            .await?,
        )
    };
    let remote_ready = if remotes.is_empty() {
        None
    } else {
        match ssh::prepare(remote.clone(), remotes).await {
            Ok(ready) => Some(ready),
            Err(error) => {
                if let Some(ready) = local_ready {
                    let _ = run_bridge(local, move |local| {
                        Ok(local.cancel_close_local_panes(&ready.token))
                    })
                    .await;
                }
                return Err(error);
            }
        }
    };
    let pending = Pending {
        token: uuid::Uuid::new_v4().to_string(),
        expires: Instant::now() + Duration::from_secs(120),
        local: local_ready.as_ref().map(|ready| ready.token.clone()),
        remote: remote_ready.as_ref().map(|ready| ready.token.clone()),
        local_needs_confirmation: local_ready
            .as_ref()
            .is_some_and(|ready| ready.requires_confirmation),
        local_owners: local_ready
            .as_ref()
            .map(|ready| ready.targets.clone())
            .unwrap_or_default(),
    };
    let token = pending.token.clone();
    let mut local_items = local_ready
        .into_iter()
        .flat_map(|ready| ready.targets.into_iter().map(Target::from).zip(ready.work));
    let mut remote_items = remote_ready
        .into_iter()
        .flat_map(|ready| ready.targets.into_iter().map(Target::from).zip(ready.work));
    let (targets, work): (Vec<_>, Vec<_>) = is_local
        .into_iter()
        .filter_map(|local| {
            if local {
                local_items.next()
            } else {
                remote_items.next()
            }
        })
        .unzip();
    let requires_confirmation = work.iter().any(|work| work.requires_confirmation);
    operation
        .0
        .lock()
        .map_err(|_| "Workspace close state unavailable.")?
        .pending = Some(pending);
    Ok(Prepared {
        token,
        targets,
        work,
        requires_confirmation,
    })
}

pub(crate) async fn commit(
    state: Arc<Mutex<State>>,
    local: Locals,
    remote: Remotes,
    token: String,
    confirmed: bool,
    app_data: Option<std::path::PathBuf>,
) -> Result<Outcome, String> {
    let operation = Operation::begin(state)?;
    let pending = operation
        .take(Some(&token))?
        .ok_or("The workspace close approval is no longer available.")?;
    let preflight = async {
        if Instant::now() >= pending.expires {
            return Err("The workspace close approval expired.".into());
        }
        if let Some(token) = pending.remote.as_deref() {
            let ready = ssh::validate(remote.clone(), token).await?;
            if ready.requires_confirmation && !confirmed {
                return Err("Selected SSH terminals require confirmation.".into());
            }
            // Validate local jobs before any irreversible remote action.
            // Local-only groups do this once, inside the commit lock below.
            if let Some(token) = pending.local.clone() {
                run_bridge(local.clone(), move |local| {
                    local.validate_close_local_panes(&token, confirmed)
                })
                .await?;
            }
        } else if pending.local_needs_confirmation && !confirmed {
            return Err("Selected local terminals require confirmation.".into());
        }
        if Instant::now() >= pending.expires {
            return Err("The workspace close approval expired.".into());
        }
        Ok(())
    }
    .await;
    if let Err(error) = preflight {
        cancel_backends(&pending, &local, &remote).await;
        return Err(error);
    }
    let mut outcome = Outcome::default();
    // The native owners recheck their own exact work immediately before each
    // irreversible close. A process can still change between machines, so a
    // partial result must report the receipts already obtained.
    if let Some(token) = pending.remote.as_deref() {
        match ssh::commit(remote.clone(), token, confirmed, app_data).await {
            Ok(result) => {
                outcome
                    .closed
                    .extend(result.closed.into_iter().map(Target::from));
                outcome
                    .cleanup_pending
                    .extend(result.cleanup_pending.into_iter().map(Target::from));
                outcome.failures.extend(
                    result
                        .failures
                        .into_iter()
                        .map(|failure| Failure::new(failure.target.into(), failure.error)),
                );
                outcome.warnings.extend(
                    result
                        .warnings
                        .into_iter()
                        .map(|warning| Failure::new(warning.target.into(), warning.error)),
                );
            }
            Err(error) => {
                cancel_backends(&pending, &local, &remote).await;
                return Err(error);
            }
        }
    }
    if let Some(token) = pending.local {
        match run_bridge(local, move |local| {
            local.commit_close_local_panes(&token, confirmed)
        })
        .await
        {
            Ok(result) => {
                outcome
                    .closed
                    .extend(result.closed.into_iter().map(Target::from));
                outcome
                    .cleanup_pending
                    .extend(result.cleanup_pending.into_iter().map(Target::from));
                outcome.failures.extend(
                    result
                        .failures
                        .into_iter()
                        .map(|failure| Failure::new(failure.owner.into(), failure.error)),
                );
            }
            Err(error) if outcome.closed.is_empty() && outcome.failures.is_empty() => {
                return Err(error)
            }
            Err(error) => outcome.failures.extend(
                pending
                    .local_owners
                    .into_iter()
                    .map(|owner| Failure::new(owner.into(), error.clone())),
            ),
        }
    }
    Ok(outcome)
}

pub(crate) async fn cancel(
    state: Arc<Mutex<State>>,
    local: Locals,
    remote: Remotes,
    token: String,
) -> Result<(), String> {
    let operation = Operation::begin(state)?;
    if let Some(pending) = operation.take(Some(&token))? {
        cancel_backends(&pending, &local, &remote).await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use tauri_terminal_frame_bridge::SnapshotFormat;

    #[test]
    fn local_only_commit_rechecks_new_input_and_consumes_denied_approvals() {
        tauri::async_runtime::block_on(async {
            let state = Arc::new(Mutex::new(State::default()));
            let (_slot, local) = crate::local_sessions::fixture::desktop();
            let remote = Arc::new(Mutex::new(crate::ssh_terminal::SshTerminal::default()));
            let owner = local
                .lock()
                .unwrap()
                .open(
                    false,
                    SnapshotFormat::Channel.into(),
                    None,
                    None,
                    Arc::downgrade(&local),
                )
                .unwrap()
                .owner;
            let wait_for = |reason: &str| {
                let deadline = Instant::now() + Duration::from_secs(5);
                loop {
                    let work = local
                        .lock()
                        .unwrap()
                        .attached(&owner, |bridge, epoch| {
                            bridge.pump_attached_io(epoch)?;
                            bridge.close_work_for_batch(&owner)
                        })
                        .unwrap();
                    if work.reason == reason {
                        break;
                    }
                    assert!(
                        Instant::now() < deadline,
                        "expected {reason}, got {}",
                        work.reason
                    );
                    std::thread::sleep(Duration::from_millis(5));
                }
            };
            let review = || {
                prepare(
                    state.clone(),
                    local.clone(),
                    remote.clone(),
                    vec![owner.clone().into()],
                )
            };
            let finish = |token, confirmed| {
                commit(
                    state.clone(),
                    local.clone(),
                    remote.clone(),
                    token,
                    confirmed,
                    None,
                )
            };
            wait_for("idle");
            let clear = review().await.unwrap();
            assert!(!clear.requires_confirmation);
            local
                .lock()
                .unwrap()
                .attached(&owner, |bridge, epoch| {
                    let frame = bridge.recover_frame(epoch)?;
                    bridge.acknowledge(epoch, frame.revision)?;
                    bridge.write_owned_raw(owner.clone(), b"unfinished".to_vec())
                })
                .unwrap();
            wait_for("pending_input");
            assert!(finish(clear.token.clone(), true).await.is_err());
            assert!(finish(clear.token, true).await.is_err());
            assert_eq!(local.lock().unwrap().list_epochs(), [owner.epoch]);

            let busy = review().await.unwrap();
            assert!(busy.requires_confirmation);
            assert_eq!(
                finish(busy.token.clone(), false).await.err().as_deref(),
                Some("Selected local terminals require confirmation.")
            );
            assert!(finish(busy.token, true).await.is_err());
            assert_eq!(local.lock().unwrap().list_epochs(), [owner.epoch]);

            let approved = review().await.unwrap();
            let result = finish(approved.token, true).await.unwrap();
            assert!(
                matches!(&result.closed[..], [Target::Local {owner: closed}] if closed == &owner)
            );
            assert!(result.failures.is_empty());
        });
    }

    #[test]
    fn a_missing_ssh_target_leaves_local_owner_live_and_local_commit_is_one_use() {
        tauri::async_runtime::block_on(async {
            let state = Arc::new(Mutex::new(State::default()));
            let (_slot, local) = crate::local_sessions::fixture::desktop();
            let remote = Arc::new(Mutex::new(crate::ssh_terminal::SshTerminal::default()));
            let weak = Arc::downgrade(&local);
            let owner = run_bridge(local.clone(), move |local| {
                Ok(local
                    .open(false, SnapshotFormat::Channel.into(), None, None, weak)?
                    .owner)
            })
            .await
            .unwrap();
            let missing = Target::Ssh {
                view_id: "a".repeat(32),
                owner: owner.clone(),
            };
            assert!(prepare(
                state.clone(),
                local.clone(),
                remote.clone(),
                vec![owner.clone().into(), missing]
            )
            .await
            .is_err());
            assert_eq!(local.lock().unwrap().list_epochs(), [owner.epoch]);
            let ready = prepare(
                state.clone(),
                local.clone(),
                remote.clone(),
                vec![owner.clone().into()],
            )
            .await
            .unwrap();
            cancel(
                state.clone(),
                local.clone(),
                remote.clone(),
                ready.token.clone(),
            )
            .await
            .unwrap();
            assert!(commit(
                state.clone(),
                local.clone(),
                remote.clone(),
                ready.token,
                true,
                None
            )
            .await
            .is_err());
            assert_eq!(local.lock().unwrap().list_epochs(), [owner.epoch]);
            let ready = prepare(
                state.clone(),
                local.clone(),
                remote.clone(),
                vec![owner.clone().into()],
            )
            .await
            .unwrap();
            let outcome = commit(
                state.clone(),
                local.clone(),
                remote.clone(),
                ready.token.clone(),
                true,
                None,
            )
            .await
            .unwrap();
            assert!(
                matches!(&outcome.closed[..], [Target::Local { owner: closed }] if closed == &owner)
            );
            assert!(outcome.failures.is_empty());
            assert!(
                commit(state, local.clone(), remote, ready.token, true, None)
                    .await
                    .is_err()
            );
            assert!(local.lock().unwrap().list_epochs().is_empty());
        });
    }
}
