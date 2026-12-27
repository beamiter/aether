//! Exact scoped remote closes. Probe phases never launch/reconnect a relay or
//! alter an input grant. Each irreversible host close rechecks kernel proof.
use super::*;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::{
    live::{CloseOutcome, CloseWork},
    terminal_transport::close_batch::WorkProof,
};
const LIFETIME: Duration = Duration::from_secs(120);
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Target {
    pub view_id: String,
    pub owner: Attachment,
}
#[derive(Clone)]
struct Bound {
    target: Target,
    actor: Arc<Mutex<SessionActor>>,
    forgotten: Arc<AtomicBool>,
    instance: String,
    destination: String,
    proof: Option<WorkProof>,
}
#[derive(Clone)]
pub(super) struct Grant {
    token: String,
    expires: Instant,
    members: Vec<Bound>,
    sequence: u64,
}
#[derive(Debug, Serialize)]
pub(crate) struct Prepared {
    pub token: String,
    pub targets: Vec<Target>,
    pub work: Vec<CloseWork>,
    pub requires_confirmation: bool,
}
#[derive(Serialize)]
pub(crate) struct Failure {
    pub target: Target,
    pub error: String,
}
#[derive(Default, Serialize)]
pub(crate) struct Outcome {
    pub closed: Vec<Target>,
    pub failures: Vec<Failure>,
    pub cleanup_pending: Vec<Target>,
    pub warnings: Vec<Failure>,
}
impl Grant {
    fn prepared(&self) -> Prepared {
        Prepared {
            token: self.token.clone(),
            targets: self
                .members
                .iter()
                .map(|member| member.target.clone())
                .collect(),
            work: self
                .members
                .iter()
                .map(|member| member.proof.as_ref().unwrap().work.clone())
                .collect(),
            requires_confirmation: self
                .members
                .iter()
                .any(|member| member.proof.as_ref().unwrap().work.requires_confirmation),
        }
    }
}
impl SshTerminal {
    fn batch_bindings(&self, targets: &[Target]) -> Result<Vec<Bound>, String> {
        if self.close_batch_committing {
            return Err("An SSH close batch is already committing.".into());
        }
        if targets.is_empty() || targets.len() > MAX_VIEWS {
            return Err("Select between one and eight SSH views.".into());
        }
        let mut ids = HashSet::new();
        let mut sessions = HashSet::new();
        targets.iter().map(|target| {
            if !reload::valid_view_id(&target.view_id)||!valid_identity(&target.owner.session)||target.owner.epoch==0||target.owner.generation==0||!ids.insert(target.view_id.as_str()) {return Err("Select unique exact SSH views.".into());}
            let entry=self.views.get(&target.view_id).ok_or("A selected SSH view is no longer retained.")?;
            if entry.opening||entry.closing||entry.identity_pending>0||entry.forgotten.load(Ordering::Acquire)||entry.summary.detached||entry.summary.pending_ticket.is_some()||entry.summary.owner.as_ref()!=Some(&target.owner) {return Err("The selected SSH attachment changed. Prepare again.".into());}
            let instance=entry.summary.instance.clone().filter(|value|valid_identity(value)).ok_or("The SSH daemon identity is unavailable; reconnect explicitly before grouped close.")?;
            if !sessions.insert((instance.clone(),target.owner.session.clone(),target.owner.epoch)) {return Err("Two selected SSH views address the same remote terminal.".into());}
            Ok(Bound {target:target.clone(),actor:entry.actor.clone(),forgotten:entry.forgotten.clone(),instance,destination:entry.summary.destination.clone().ok_or("The SSH route is unavailable.")?,proof:None})
        }).collect()
    }
    fn batch_validate_bindings(&self, members: &[Bound]) -> Result<(), String> {
        for member in members {
            let entry = self
                .views
                .get(&member.target.view_id)
                .ok_or("A selected SSH view closed. No additional terminals closed.")?;
            if !Arc::ptr_eq(&entry.actor, &member.actor)
                || entry.opening
                || entry.closing
                || entry.identity_pending > 0
                || entry.forgotten.load(Ordering::Acquire)
                || entry.summary.owner.as_ref() != Some(&member.target.owner)
                || entry.summary.instance.as_deref() != Some(&member.instance)
                || entry.summary.destination.as_deref() != Some(&member.destination)
                || entry.summary.detached
                || entry.summary.pending_ticket.is_some()
            {
                return Err("Selected SSH ownership or route changed. Prepare again.".into());
            }
        }
        Ok(())
    }
}
fn exact<'a>(member: &Bound, actor: &'a mut SessionActor) -> Result<&'a mut RemoteSession, String> {
    if member.forgotten.load(Ordering::Acquire) || actor.pending_reload.is_some() {
        return Err("The SSH view is retired or being replaced.".into());
    }
    let session = actor.session.as_mut().ok_or("The SSH session ended.")?;
    if session.owner != member.target.owner
        || session.instance.as_deref() != Some(&member.instance)
        || session.endpoint.destination() != member.destination
        || session.detached
    {
        return Err("The exact SSH close target changed.".into());
    }
    if !session
        .relay
        .as_ref()
        .is_some_and(Relay::supports_close_batch)
    {
        return Err(
            "Update and explicitly reconnect the SSH helper/relay for exact grouped close.".into(),
        );
    }
    Ok(session)
}
async fn probe(registry: Arc<Mutex<SshTerminal>>, member: Bound) -> Result<Bound, String> {
    let check = member.clone();
    let (proof, summary) = crate::run_bridge(member.actor.clone(), move |actor| {
        let result = {
            let session = exact(&check, actor)?;
            match session
                .relay
                .as_mut()
                .unwrap()
                .close_batch_work(check.target.owner.clone())
            {
                Ok(result) => result,
                Err(_) => {
                    session.relay = None;
                    session.clear_capabilities();
                    Err("SSH close inspection disconnected; no terminal closed.".into())
                }
            }
        };
        actor.operation_revision = actor.operation_revision.saturating_add(1);
        Ok((result, Summary::capture(actor)))
    })
    .await?;
    let update = member.clone();
    crate::run_bridge(registry, move |registry| {
        if let Some(entry) = registry.views.get_mut(&update.target.view_id) {
            if Arc::ptr_eq(&entry.actor, &update.actor)
                && summary.operation_revision >= entry.summary.operation_revision
            {
                entry.summary = summary;
            }
        }
        Ok(())
    })
    .await?;
    let mut proof = proof?;
    if !tauri_terminal_frame_bridge::terminal_transport::close_batch::valid_identity(
        &proof.identity,
    ) {
        return Err("Invalid SSH grouped-close process proof.".into());
    }
    proof.work = close_work::checked_work(proof.work, &member.target.owner)
        .ok_or("Invalid SSH grouped-close attachment receipt.")?;
    if let Some(before) = &member.proof {
        if before.identity != proof.identity
            || before.work.reason != proof.work.reason
            || before.work.requires_confirmation != proof.work.requires_confirmation
        {
            return Err("SSH work changed. No additional terminals closed; prepare again.".into());
        }
    }
    Ok(Bound {
        proof: Some(proof),
        ..member
    })
}
fn check_approval_deadline(expires: Instant) -> Result<(), String> {
    if Instant::now() >= expires {
        return Err("SSH close approval expired. Prepare again.".into());
    }
    Ok(())
}

async fn revalidate(registry: Arc<Mutex<SshTerminal>>, grant: Grant) -> Result<Grant, String> {
    check_approval_deadline(grant.expires)?;
    let members = grant.members.clone();
    crate::run_bridge(registry.clone(), move |registry| {
        registry.batch_validate_bindings(&members)
    })
    .await?;
    let mut fresh = Vec::new();
    for member in grant.members {
        fresh.push(probe(registry.clone(), member).await?);
    }
    let members = fresh.clone();
    crate::run_bridge(registry, move |registry| {
        registry.batch_validate_bindings(&members)
    })
    .await?;
    // Probing several remote members can outlive the original approval.
    check_approval_deadline(grant.expires)?;
    Ok(Grant {
        members: fresh,
        ..grant
    })
}
#[allow(dead_code)] // Public native read-only preflight API; coordinator can use prepare directly.
pub(crate) async fn inspect(
    registry: Arc<Mutex<SshTerminal>>,
    targets: Vec<Target>,
) -> Result<Vec<CloseWork>, String> {
    let members = crate::run_bridge(registry.clone(), move |registry| {
        registry.batch_bindings(&targets)
    })
    .await?;
    let mut work = Vec::new();
    for member in members {
        work.push(probe(registry.clone(), member).await?.proof.unwrap().work);
    }
    Ok(work)
}
pub(crate) async fn prepare(
    registry: Arc<Mutex<SshTerminal>>,
    targets: Vec<Target>,
) -> Result<Prepared, String> {
    let (sequence, members) = crate::run_bridge(registry.clone(), move |registry| {
        let members = registry.batch_bindings(&targets)?;
        registry.close_batch_sequence = registry
            .close_batch_sequence
            .checked_add(1)
            .ok_or("SSH close sequence exhausted.")?;
        registry.close_batch_scope = None;
        Ok((registry.close_batch_sequence, members))
    })
    .await?;
    let grant = Grant {
        token: uuid::Uuid::new_v4().to_string(),
        expires: Instant::now() + LIFETIME,
        members,
        sequence,
    };
    let grant = revalidate(registry.clone(), grant).await?;
    let result = grant.prepared();
    crate::run_bridge(registry, move |registry| {
        registry.batch_validate_bindings(&grant.members)?;
        if registry.close_batch_sequence != grant.sequence {
            return Err("A newer SSH close preparation replaced this request.".into());
        }
        registry.close_batch_scope = Some(grant);
        Ok(())
    })
    .await?;
    Ok(result)
}
pub(crate) async fn validate(
    registry: Arc<Mutex<SshTerminal>>,
    token: &str,
) -> Result<Prepared, String> {
    let token = token.to_owned();
    let grant = crate::run_bridge(registry.clone(), move |registry| {
        registry
            .close_batch_scope
            .as_ref()
            .filter(|grant| grant.token == token)
            .cloned()
            .ok_or_else(|| "SSH close approval is unavailable.".to_owned())
    })
    .await?;
    let fresh = revalidate(registry.clone(), grant).await?;
    let result = fresh.prepared();
    let token = result.token.clone();
    crate::run_bridge(registry, move |registry| {
        if registry
            .close_batch_scope
            .as_ref()
            .is_some_and(|grant| grant.token == token)
        {
            Ok(())
        } else {
            Err("SSH close approval was replaced.".into())
        }
    })
    .await?;
    Ok(result)
}
pub(crate) async fn cancel(registry: Arc<Mutex<SshTerminal>>, token: &str) -> Result<bool, String> {
    let token = token.to_owned();
    crate::run_bridge(registry, move |registry| {
        let matched = registry
            .close_batch_scope
            .as_ref()
            .is_some_and(|grant| grant.token == token);
        if matched {
            registry.close_batch_scope = None;
        }
        Ok(matched)
    })
    .await
}
struct Committing(Arc<Mutex<SshTerminal>>);
impl Drop for Committing {
    fn drop(&mut self) {
        if let Ok(mut registry) = self.0.lock() {
            registry.close_batch_committing = false;
        }
    }
}
pub(crate) async fn commit(
    registry: Arc<Mutex<SshTerminal>>,
    token: &str,
    confirmed: bool,
    app_data: Option<PathBuf>,
) -> Result<Outcome, String> {
    let token = token.to_owned();
    let grant = crate::run_bridge(registry.clone(), move |registry| {
        if registry.close_batch_committing {
            return Err("An SSH close batch is already committing.".into());
        }
        if !registry
            .close_batch_scope
            .as_ref()
            .is_some_and(|grant| grant.token == token)
        {
            return Err("SSH close approval is unavailable.".into());
        }
        registry.close_batch_committing = true;
        Ok(registry.close_batch_scope.take().unwrap())
    })
    .await?;
    let _committing = Committing(registry.clone());
    let grant = revalidate(registry.clone(), grant).await?;
    if !confirmed
        && grant
            .members
            .iter()
            .any(|member| member.proof.as_ref().unwrap().work.requires_confirmation)
    {
        return Ok(Outcome::default());
    }
    let mut outcome = Outcome::default();
    let expires = grant.expires;
    for member in grant.members {
        let target = member.target.clone();
        let check = member.clone();
        let store = app_data.clone().map(Store::new);
        let result=crate::run_bridge(member.actor.clone(),move |actor| {
            let result:Result<(CloseOutcome,Option<String>),String>=(|| {
                // The actor can be queued behind an earlier close. Preserve
                // completed receipts and leave any expired target untouched.
                check_approval_deadline(expires)?;
                let session=exact(&check,actor)?;
                let proof=check.proof.as_ref().unwrap();
                let mut receipt=match session.relay.as_mut().unwrap().close_batch_guarded(check.target.owner.clone(),proof.identity.clone(),confirmed) {
                    Ok(result)=>result?,Err(_)=>{session.relay=None;session.clear_capabilities();return Err("SSH close outcome is unconfirmed; inspect this exact session before retrying.".into());}
                };
                receipt.work=close_work::checked_work(receipt.work,&check.target.owner).ok_or("The SSH close receipt identified a different attachment.")?;
                if receipt.closed&&receipt.work.requires_confirmation&&!confirmed {return Err("The SSH close receipt lacked required confirmation.".into());}
                let warning=if receipt.closed {session.forget_saved(store.as_ref()).err()} else {None};
                if receipt.closed {actor.session=None;actor.pending_reload=None;actor.retained_reload=None;}
                Ok((receipt,warning))
            })();actor.operation_revision=actor.operation_revision.saturating_add(1);Ok((result,Summary::capture(actor)))
        }).await;
        match result {
            Ok((receipt, summary)) => {
                let update = member.clone();
                let update_result = crate::run_bridge(registry.clone(), move |registry| {
                    if let Some(entry) = registry.views.get_mut(&update.target.view_id) {
                        if Arc::ptr_eq(&entry.actor, &update.actor)
                            && summary.operation_revision >= entry.summary.operation_revision
                        {
                            entry.summary = summary;
                        }
                    }
                    if registry
                        .views
                        .get(&update.target.view_id)
                        .is_some_and(|entry| {
                            Arc::ptr_eq(&entry.actor, &update.actor)
                                && entry.summary.owner.is_none()
                        })
                    {
                        registry.remove(&update.target.view_id);
                    }
                    Ok(())
                })
                .await;
                match receipt {
                    Ok((receipt, warning)) if receipt.closed => {
                        if receipt.cleanup_pending {
                            outcome.cleanup_pending.push(target.clone());
                        }
                        let mut warnings = Vec::new();
                        if let Some(warning) = warning {
                            warnings.push(warning);
                        }
                        if let Err(error) = update_result {
                            warnings.push(format!("SSH process closed, but native view reconciliation failed: {error}"));
                        }
                        if !warnings.is_empty() {
                            outcome.warnings.push(Failure {
                                target: target.clone(),
                                error: bounded_error(warnings.join("; ")),
                            });
                        }
                        outcome.closed.push(target);
                    }
                    Ok(_) => outcome.failures.push(Failure {
                        target,
                        error: "SSH work now requires confirmation; no close was applied.".into(),
                    }),
                    Err(error) => outcome.failures.push(Failure {
                        target,
                        error: bounded_error(error),
                    }),
                }
            }
            Err(error) => outcome.failures.push(Failure {
                target,
                error: bounded_error(error),
            }),
        }
    }
    Ok(outcome)
}

fn bounded_error(error: String) -> String {
    if error.len() <= 1024 {
        return error;
    }
    let mut end = 980;
    while !error.is_char_boundary(end) {
        end -= 1;
    }
    format!("{} … (details truncated)", &error[..end])
}

#[cfg(test)]
mod tests {
    use super::*;
    fn actor_registry() -> (Arc<Mutex<SshTerminal>>, Vec<Target>) {
        let mut registry = SshTerminal::default();
        let mut targets = Vec::new();
        for (index, host) in [(1, "host-a"), (2, "host-b")] {
            let id = registry.reserve(Some(host.into()), None).unwrap();
            let mut actor = super::super::super::reload_tests::terminal(Duration::ZERO);
            actor.pending_reload = None;
            let session = actor.session.as_mut().unwrap();
            session.owner = Attachment {
                session: format!("{index}").repeat(32),
                epoch: 1,
                generation: 3,
            };
            session.instance = Some(format!("{index}").repeat(32));
            session.endpoint = Endpoint::new(host, None, None).unwrap();
            let mut relay = session.endpoint.connect().unwrap();
            relay.bind_host(session.instance.as_deref()).unwrap();
            session.relay = Some(relay);
            let target = Target {
                view_id: id.clone(),
                owner: session.owner.clone(),
            };
            let entry = registry.views.get_mut(&id).unwrap();
            entry.summary = Summary::capture(&actor);
            *entry.actor.lock().unwrap() = actor;
            targets.push(target);
        }
        registry.select_activation(&targets[0].view_id);
        registry.views[&targets[0].view_id]
            .input
            .store(true, Ordering::Release);
        (Arc::new(Mutex::new(registry)), targets)
    }
    #[test]
    fn connected_remote_batches_cancel_fence_process_changes_and_report_partial_closures() {
        use std::os::unix::fs::PermissionsExt;
        const CHILD: &str = "AETHER_TEST_SSH_BATCH";
        if std::env::var_os(CHILD).is_none() {
            let fixture = tempfile::tempdir().unwrap();
            let ssh = fixture.path().join("ssh");
            std::fs::write(&ssh,r#"#!/usr/bin/python3
import json,os,sys
from pathlib import Path
root=Path(os.environ['AETHER_TEST_SSH_BATCH'])
host=next(arg for arg in sys.argv if arg in ('host-a','host-b'))
with (root/'connections').open('a') as log: log.write(host+'\n')
for line in sys.stdin:
    request=json.loads(line);command=request['command'];kind=command['kind']
    with (root/'commands').open('a') as log: log.write(json.dumps({'host':host,'kind':kind})+'\n')
    state=json.loads((root/(host+'.json')).read_text())
    if kind=='identify':
        result={'instance':('1' if host=='host-a' else '2')*32}
        if not (root/(host+'.legacy')).exists(): result.update(close_batch_version=1,close_batch_relay_version=1)
    else:
        work={'owner':command['owner'],'requires_confirmation':state['busy'],'reason':'foreground_job' if state['busy'] else 'idle','description':'kernel observed fixture'}
        if kind=='close_batch_work': result={'work':work,'identity':state['identity']}
        elif kind=='close_batch_guarded':
            if command['identity']!=state['identity']:
                print(json.dumps({'protocol':1,'request':request['request'],'result':{'Err':'remote process identity changed'}}),flush=True);continue
            closed=command['confirmed'] or not state['busy'];result={'work':work,'closed':closed,'cleanup_pending':False}
            if closed:
                (root/(host+'.closed')).write_text('closed')
                if host=='host-a' and (root/'mutate-on-a').exists():
                    changed=json.loads((root/'host-b.json').read_text());changed['identity']='f'*64;(root/'host-b.json').write_text(json.dumps(changed))
        else: raise RuntimeError(command)
    print(json.dumps({'protocol':1,'request':request['request'],'result':{'Ok':result}}),flush=True)
"#).unwrap();
            std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o700)).unwrap();
            let path = std::env::join_paths(std::iter::once(fixture.path().to_owned()).chain(
                std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()),
            ))
            .unwrap();
            let status=std::process::Command::new(std::env::current_exe().unwrap()).args(["--exact","ssh_terminal::registry::close_batch::tests::connected_remote_batches_cancel_fence_process_changes_and_report_partial_closures","--nocapture"])
                .env(CHILD,fixture.path()).env("PATH",path).status().unwrap();
            assert!(status.success());
            return;
        }
        let root = PathBuf::from(std::env::var_os(CHILD).unwrap());
        let state = |host: &str, identity: &str, busy: bool| {
            std::fs::write(
                root.join(format!("{host}.json")),
                json!({"identity":identity.repeat(64),"busy":busy}).to_string(),
            )
            .unwrap()
        };
        let connections = || {
            std::fs::read_to_string(root.join("connections"))
                .unwrap_or_default()
                .lines()
                .count()
        };
        tauri::async_runtime::block_on(async {
            state("host-a", "a", false);
            state("host-b", "b", false);
            let (registry, targets) = actor_registry();
            let connected = connections();
            assert_eq!(
                inspect(registry.clone(), targets.clone())
                    .await
                    .unwrap()
                    .len(),
                2
            );
            let prepared = prepare(registry.clone(), targets.clone()).await.unwrap();
            assert!(!prepared.requires_confirmation);
            assert!(cancel(registry.clone(), &prepared.token).await.unwrap());
            assert!(commit(registry.clone(), &prepared.token, true, None)
                .await
                .is_err());
            assert_eq!(registry.lock().unwrap().views.len(), 2);
            assert!(!root.join("host-a.closed").exists());
            assert_eq!(connections(), connected);
            let expired = prepare(registry.clone(), targets.clone()).await.unwrap();
            registry
                .lock()
                .unwrap()
                .close_batch_scope
                .as_mut()
                .unwrap()
                .expires = Instant::now();
            assert_eq!(
                commit(registry.clone(), &expired.token, true, None)
                    .await
                    .err()
                    .as_deref(),
                Some("SSH close approval expired. Prepare again.")
            );
            assert!(!cancel(registry.clone(), &expired.token).await.unwrap());
            assert!(!root.join("host-a.closed").exists());
            assert!(!root.join("host-b.closed").exists());
            assert_eq!(registry.lock().unwrap().views.len(), 2);

            let prepared = prepare(registry.clone(), targets.clone()).await.unwrap();
            state("host-b", "c", true);
            assert!(validate(registry.clone(), &prepared.token).await.is_err());
            assert!(commit(registry.clone(), &prepared.token, true, None)
                .await
                .is_err());
            assert!(!root.join("host-a.closed").exists());
            let prepared = prepare(registry.clone(), targets.clone()).await.unwrap();
            assert!(prepared.requires_confirmation);
            assert!(commit(registry.clone(), &prepared.token, false, None)
                .await
                .unwrap()
                .closed
                .is_empty());
            assert_eq!(registry.lock().unwrap().views.len(), 2);
            let prepared = prepare(registry.clone(), targets.clone()).await.unwrap();
            // Model a late process replacement after the first irreversible host
            // close. The second guard must refuse without lying about the first.
            std::fs::write(root.join("mutate-on-a"), b"yes").unwrap();
            let outcome = commit(registry.clone(), &prepared.token, true, None)
                .await
                .unwrap();
            assert_eq!(outcome.closed, vec![targets[0].clone()]);
            assert_eq!(outcome.failures.len(), 1);
            assert_eq!(outcome.failures[0].target, targets[1]);
            assert!(root.join("host-a.closed").exists());
            assert!(!root.join("host-b.closed").exists());
            assert_eq!(registry.lock().unwrap().views.len(), 1);
            assert_eq!(connections(), connected);
            let prepared = prepare(registry.clone(), vec![targets[1].clone()])
                .await
                .unwrap();
            assert_eq!(
                commit(registry.clone(), &prepared.token, true, None)
                    .await
                    .unwrap()
                    .closed,
                vec![targets[1].clone()]
            );
            assert!(registry.lock().unwrap().views.is_empty());
            // A legacy cached relay is refused rather than reconnected/upgraded.
            std::fs::write(root.join("host-b.legacy"), b"old").unwrap();
            let (registry, targets) = actor_registry();
            let connected = connections();
            assert!(prepare(registry.clone(), targets.clone())
                .await
                .unwrap_err()
                .contains("Update"));
            assert_eq!(connections(), connected);
            assert_eq!(registry.lock().unwrap().views.len(), 2);
        });
    }
}
