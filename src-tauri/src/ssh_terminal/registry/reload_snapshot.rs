//! Browser hydration observes retained routes; it never attaches/reconnects a
//! parked actor or issues its writer grant.
use super::*;
use std::time::{Duration, Instant};
#[derive(Clone)]
pub(super) struct Scope {
    pub(super) active: String,
    sequence: u64,
    window: String,
    expires: Instant,
    members: Vec<Member>,
}
#[derive(Clone)]
struct Member {
    id: String,
    actor: Arc<Mutex<SessionActor>>,
    owner: Attachment,
    instance: Option<String>,
    destination: String,
}
impl SshTerminal {
    pub(super) fn prepare_reload_scope(
        &mut self,
        active: &str,
        owner: &Attachment,
        view: &reload::View,
    ) -> Result<Option<Scope>, String> {
        view.validate()?;
        self.reload_sequence = self
            .reload_sequence
            .checked_add(1)
            .ok_or("SSH reload sequence exhausted.")?;
        if !view.grouped() {
            self.reload_scope = None;
            return Ok(None);
        }
        let selected = view
            .active_remote()
            .ok_or("The reload group must select its current SSH writer.")?;
        if selected.view_id != active || selected.owner != *owner {
            return Err("The grouped reload selected a different SSH writer.".into());
        }
        let members = view
            .remotes()
            .iter()
            .filter_map(|remote| {
                let entry = self.views.get(&remote.view_id)?;
                if entry.opening
                    || entry.identity_pending > 0
                    || entry.closing
                    || entry.forgotten.load(Ordering::Acquire)
                    || entry.summary.owner.as_ref() != Some(&remote.owner)
                {
                    return None;
                }
                Some(Member {
                    id: remote.view_id.clone(),
                    actor: entry.actor.clone(),
                    owner: remote.owner.clone(),
                    instance: entry.summary.instance.clone(),
                    destination: entry.summary.destination.clone()?,
                })
            })
            .collect::<Vec<_>>();
        if !members.iter().any(|member| member.id == active) {
            return Err("The active SSH reload actor changed.".into());
        }
        Ok(Some(Scope {
            active: active.into(),
            sequence: self.reload_sequence,
            window: String::new(),
            expires: Instant::now() + Duration::from_secs(300),
            members,
        }))
    }
    pub(super) fn commit_reload_scope(&mut self, mut scope: Scope, id: &str, window: &str) {
        if scope.sequence != self.reload_sequence {
            return;
        }
        let Some(entry) = self.views.get(id) else {
            return;
        };
        if entry.summary.pending_ticket.is_none() {
            return;
        }
        // The active prepare operation alone advanced this attachment. All
        // other members remain fenced to the exact native routes captured above.
        if let Some(member) = scope.members.iter_mut().find(|member| member.id == id) {
            if let Some(owner) = &entry.summary.owner {
                member.owner = owner.clone();
                member.instance = entry.summary.instance.clone();
            }
        }
        scope.window = window.into();
        self.reload_scope = Some(scope);
    }
    pub(super) fn retained_reload_views(&self, id: &str, window: &str) -> Value {
        let Some(scope) = self.reload_scope.as_ref().filter(|scope| {
            scope.active == id && scope.window == window && Instant::now() < scope.expires
        }) else {
            return json!([]);
        };
        Value::Array(scope.members.iter().filter_map(|member| {
            let entry=self.views.get(&member.id)?;let owner=entry.summary.owner.as_ref()?;
            let same_owner=if member.id==scope.active {owner.session==member.owner.session&&owner.epoch==member.owner.epoch&&owner.generation>=member.owner.generation} else {*owner==member.owner};
            if entry.opening||entry.identity_pending>0||entry.closing||entry.forgotten.load(Ordering::Acquire)||!Arc::ptr_eq(&entry.actor,&member.actor)||!same_owner||entry.summary.instance!=member.instance||entry.summary.destination.as_deref()!=Some(&member.destination) {return None;}
            Some(json!({"view_id":member.id,"owner":owner,"destination":member.destination,"catalog_id":entry.summary.catalog_id,"instance":member.instance,"read_only":true,"input_allowed":false,"detached":entry.summary.detached}))
        }).collect())
    }
}
pub(super) fn grouped_response(response: &Response) -> bool {
    match response {
        Response::Json(value) | Response::Snapshot(SnapshotReply::Compatibility(value)) => {
            value
                .get("view")
                .and_then(|view| view.get("version"))
                .and_then(Value::as_u64)
                == Some(2)
        }
        Response::Snapshot(SnapshotReply::Packed {
            view: Some(view), ..
        }) => view.get("version").and_then(Value::as_u64) == Some(2),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn owner(which: u8) -> Attachment {
        Attachment {
            session: format!("{which:x}").repeat(32),
            epoch: 1,
            generation: 3,
        }
    }
    fn populated() -> (SshTerminal, String, String, reload::View) {
        let mut registry = SshTerminal::default();
        let a = registry.reserve(Some("host-a".into()), None).unwrap();
        let b = registry.reserve(Some("host-b".into()), None).unwrap();
        for (id, n) in [(&a, 1), (&b, 2)] {
            let mut actor = super::super::super::reload_tests::terminal(Duration::ZERO);
            actor.pending_reload = None;
            let session = actor.session.as_mut().unwrap();
            session.owner = owner(n);
            session.instance = Some(format!("{n:x}").repeat(32));
            session.endpoint =
                Endpoint::new(if n == 1 { "host-a" } else { "host-b" }, None, None).unwrap();
            let entry = registry.views.get_mut(id).unwrap();
            entry.summary = Summary::capture(&actor);
            *entry.actor.lock().unwrap() = actor;
        }
        registry.select_activation(&a);
        registry.views[&a].input.store(true, Ordering::Release);
        let view=serde_json::from_value(json!({"version":2,"tabs":[],"views":[{"id":"a".repeat(32),"kind":"ssh","viewId":a},{"id":"b".repeat(32),"kind":"ssh","viewId":b}],
            "remotes":[{"viewId":a,"owner":owner(1),"draft":"active unsent"},{"viewId":b,"owner":owner(2),"draft":"parked unsent"}],
            "groups":[{"id":"c".repeat(32),"active":"a".repeat(32),"tree":{"arrangement":"columns","share":650,"first":{"viewId":"a".repeat(32)},"second":{"viewId":"b".repeat(32)}},"mode":"nested"}],
            "activeGroup":"c".repeat(32),"detachedLocal":null,"remoteDraft":"active unsent"})).unwrap();
        (registry, a, b, view)
    }
    fn seal(registry: &mut SshTerminal, id: &str, view: reload::View) {
        let scope = registry
            .prepare_reload_scope(id, &owner(1), &view)
            .unwrap()
            .unwrap();
        let entry = registry.views.get_mut(id).unwrap();
        let mut actor = entry.actor.lock().unwrap();
        actor.pending_reload = Some(reload::Pending::new(owner(1), view, "main", Instant::now()));
        entry.summary = Summary::capture(&actor);
        drop(actor);
        registry.commit_reload_scope(scope, id, "main");
    }
    #[test]
    fn hydration_reads_parked_actor_metadata_without_locks_rpc_input_or_writer_recovery() {
        let (mut registry, a, b, view) = populated();
        seal(&mut registry, &a, view);
        let parked = registry.views[&b].actor.clone();
        let guard = parked.lock().unwrap(); // Any attempted actor lock/RPC would deadlock this test.
        let before = guard.operation_revision;
        let owner_before = guard.session.as_ref().unwrap().owner.clone();
        let roster = registry.retained_reload_views(&a, "main");
        assert_eq!(roster.as_array().unwrap().len(), 2);
        assert!(roster
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["read_only"] == true && row["input_allowed"] == false));
        assert_eq!(guard.operation_revision, before);
        assert_eq!(guard.session.as_ref().unwrap().owner, owner_before);
        assert!(guard.session.as_ref().unwrap().relay.is_none());
        assert!(!registry.views[&b].input.load(Ordering::Acquire));
        assert_eq!(registry.retained_reload_views(&a, "other"), json!([]));
    }
    #[test]
    fn stale_or_missing_parked_members_are_pruned_without_adopting_replacement_routes() {
        let (mut registry, a, b, view) = populated();
        registry
            .views
            .get_mut(&b)
            .unwrap()
            .summary
            .owner
            .as_mut()
            .unwrap()
            .generation += 1;
        seal(&mut registry, &a, view);
        assert_eq!(
            registry
                .retained_reload_views(&a, "main")
                .as_array()
                .unwrap()
                .len(),
            1
        );
        let (mut registry, a, b, view) = populated();
        seal(&mut registry, &a, view);
        registry.views.get_mut(&b).unwrap().summary.instance = Some("f".repeat(32));
        assert_eq!(
            registry
                .retained_reload_views(&a, "main")
                .as_array()
                .unwrap()
                .len(),
            1
        );
        registry.remove(&b);
        assert_eq!(registry.views.len(), 1);
        let roster = registry.retained_reload_views(&a, "main");
        assert_eq!(roster[0]["view_id"], a);
    }
    #[test]
    fn orphan_recovery_returns_same_group_scope_readonly_and_scrubs_every_remote_draft() {
        let (mut registry, a, b, view) = populated();
        seal(&mut registry, &a, view);
        {
            let entry = registry.views.get_mut(&a).unwrap();
            let mut actor = entry.actor.lock().unwrap();
            assert!(actor.claim_reload(&"f".repeat(32), "main").is_err()); // Rejected before host IO.
            assert!(actor.pending_reload.is_none());
            assert!(actor.session.as_ref().unwrap().read_only);
            assert!(actor.claim_reload(&"f".repeat(32), "main").is_err());
            entry.summary = Summary::capture(&actor);
        }
        let parked = registry.views[&b].actor.clone();
        let before = parked.lock().unwrap().operation_revision;
        let registry = Arc::new(Mutex::new(registry));
        let result = tauri::async_runtime::block_on(super::super::dispatch(
            registry.clone(),
            Action::RecoverReloadLayout,
            None,
            "main".into(),
        ))
        .unwrap();
        let body = serde_json::to_value(result).unwrap();
        assert_eq!(body["view_id"], a);
        assert_eq!(body["view"]["version"], 2);
        assert_eq!(body["view"]["remoteDraft"], "");
        assert!(body["view"]["remotes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|remote| remote["draft"] == ""));
        assert_eq!(body["retained_views"].as_array().unwrap().len(), 2);
        assert!(body["retained_views"]
            .as_array()
            .unwrap()
            .iter()
            .all(|row| row["read_only"] == true && row["input_allowed"] == false));
        assert_eq!(parked.lock().unwrap().operation_revision, before);
        assert!(parked
            .lock()
            .unwrap()
            .session
            .as_ref()
            .unwrap()
            .relay
            .is_none());
    }
    #[test]
    fn authoritative_roster_cannot_be_overridden_by_host_snapshot_fields() {
        let reply = Response::Snapshot(SnapshotReply::Compatibility(
            json!({"owner":owner(1),"view_id":"forged-view","catalog_id":"forged-catalog","retained_views":[{"forged":true}]}),
        ));
        let result = annotate_response_with_roster(
            reply,
            "native-view",
            Some("native-catalog"),
            Some(json!([])),
        )
        .unwrap();
        let body = serde_json::to_value(result).unwrap();
        assert_eq!(body["retained_views"], json!([]));
        assert_eq!(body["view_id"], "native-view");
        assert_eq!(body["catalog_id"], "native-catalog");
    }
    #[test]
    fn in_flight_owner_mutation_is_not_advertised_from_stale_summary() {
        let (mut registry, a, b, view) = populated();
        seal(&mut registry, &a, view);
        registry.views.get_mut(&b).unwrap().identity_pending = 1;
        let roster = registry.retained_reload_views(&a, "main");
        assert_eq!(roster.as_array().unwrap().len(), 1);
        assert_eq!(roster[0]["view_id"], a);
        registry.views.get_mut(&b).unwrap().identity_pending = 0;
        assert_eq!(
            registry
                .retained_reload_views(&a, "main")
                .as_array()
                .unwrap()
                .len(),
            2
        );
        registry.views.get_mut(&b).unwrap().actor = Arc::new(Mutex::new(SessionActor::default()));
        assert_eq!(
            registry
                .retained_reload_views(&a, "main")
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
    #[test]
    fn restricting_inactive_claim_precedes_roster_annotation() {
        let mut reply = Response::Snapshot(SnapshotReply::Compatibility(
            json!({"owner":owner(1),"input_allowed":true,"view":{"version":2}}),
        ));
        restrict_input(&mut reply);
        let body = serde_json::to_value(
            annotate_response_with_roster(reply, "native-view", None, Some(json!([]))).unwrap(),
        )
        .unwrap();
        assert_eq!(body["input_allowed"], false);
        assert_eq!(body["retained_views"], json!([]));
    }
    #[test]
    fn successful_claim_dispatch_composes_native_identity_and_roster_in_actual_wire() {
        use std::os::unix::fs::PermissionsExt;
        const CHILD: &str = "AETHER_TEST_SSH_RELOAD_COMPOSITION";
        if std::env::var_os(CHILD).is_none() {
            let fixture = tempfile::tempdir().unwrap();
            let ssh = fixture.path().join("ssh");
            std::fs::write(&ssh,r#"#!/usr/bin/python3
import json,os,sys
from pathlib import Path
root=Path(os.environ['AETHER_TEST_SSH_RELOAD_COMPOSITION'])
with (root/'calls').open('a') as log: log.write(json.dumps(sys.argv)+'\n')
for line in sys.stdin:
    request=json.loads(line);command=request['command']
    if command['kind']=='identify': result={'instance':'1'*32}
    elif command['kind']=='recover':
        old=command['owner'];owner=dict(old,generation=old['generation']+1)
        result={'owner':owner,'input_allowed':True,'frame':{'version':3,'session':owner['session'],'epoch':owner['epoch'],'revision':1},'view_id':'forged-view','catalog_id':'forged-catalog','retained_views':[{'forged':True}]}
    else: raise RuntimeError(command)
    print(json.dumps({'protocol':1,'request':request['request'],'result':{'Ok':result}}),flush=True)
"#).unwrap();
            std::fs::set_permissions(&ssh, std::fs::Permissions::from_mode(0o700)).unwrap();
            let path = std::env::join_paths(std::iter::once(fixture.path().to_path_buf()).chain(
                std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()),
            ))
            .unwrap();
            let status=std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact","ssh_terminal::registry::reload_snapshot::tests::successful_claim_dispatch_composes_native_identity_and_roster_in_actual_wire","--nocapture"])
                .env(CHILD,fixture.path()).env("PATH",path).status().unwrap();
            assert!(status.success());
            let calls = std::fs::read_to_string(fixture.path().join("calls")).unwrap();
            assert_eq!(calls.lines().count(), 2);
            assert!(!calls.contains("host-b"));
            return;
        }
        use tauri::ipc::{InvokeResponseBody, IpcResponse};
        for wrapped in [false, true] {
            let (registry, a, b, view) = populated();
            let parked = registry.views[&b].actor.clone();
            let guard = parked.lock().unwrap();
            let revision = guard.operation_revision;
            let registry = Arc::new(Mutex::new(registry));
            let locals = Arc::new(Mutex::new(crate::local_sessions::LocalSessions::default()));
            let prepare = if wrapped {
                Action::View {
                    view_id: a.clone(),
                    action: ViewAction::PrepareReload {
                        owner: owner(1),
                        view: Box::new(view),
                    },
                }
            } else {
                Action::PrepareReload {
                    owner: owner(1),
                    view: Box::new(view),
                }
            };
            let prepared =
                tauri::async_runtime::block_on(super::super::super::reload_local::dispatch(
                    registry.clone(),
                    locals.clone(),
                    prepare,
                    None,
                    "main".into(),
                ))
                .unwrap();
            let prepared = serde_json::to_value(prepared).unwrap();
            let ticket = if wrapped {
                prepared["response"]["ticket"].as_str()
            } else {
                prepared["ticket"].as_str()
            }
            .unwrap()
            .to_owned();
            let action = if wrapped {
                Action::View {
                    view_id: a.clone(),
                    action: ViewAction::ClaimReload { ticket },
                }
            } else {
                Action::ClaimReload { ticket }
            };
            let result =
                tauri::async_runtime::block_on(super::super::super::reload_local::dispatch(
                    registry,
                    locals,
                    action,
                    None,
                    "main".into(),
                ))
                .unwrap();
            let InvokeResponseBody::Json(wire) = result.body().unwrap() else {
                panic!("expected actual JSON IPC body")
            };
            let decoded: Value = serde_json::from_str(&wire).unwrap();
            assert_eq!(decoded["view_id"], a, "{wire}");
            let body = if wrapped {
                &decoded["response"]
            } else {
                &decoded
            };
            assert_eq!(body["view_id"], a, "{wire}");
            assert_eq!(body["retained_views"].as_array().unwrap().len(), 2);
            assert_eq!(body["owner"]["generation"], 5);
            assert_eq!(body["input_allowed"], true);
            assert!(!wire.contains("forged-view"));
            assert!(!wire.contains("forged-catalog"));
            assert!(!wire.contains("forged"));
            assert_eq!(guard.operation_revision, revision);
            assert!(guard.session.as_ref().unwrap().relay.is_none());
        }
    }
}
