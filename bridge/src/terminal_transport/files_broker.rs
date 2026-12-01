//! Bounded Files scopes rooted in an owner-daemon directory descriptor. Each
//! claimed connection serves independently from the terminal polling loop.
use super::{directory, read_record, write_record, Reply, VERSION};
use crate::{remote_files, semantic::Attachment};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, BufRead, BufReader, Write},
    os::unix::net::UnixStream,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

pub const BROKER_VERSION: u8 = 1;
const MAX_SCOPES: usize = 32;
const MAX_WORKERS: usize = 64;
const GRANT_TIMEOUT: Duration = Duration::from_secs(30);
const RECORD_LIMIT: usize =
    crate::file_reference::MAX_FILE_TRANSFER_BYTES.div_ceil(3) * 4 + 32 * 1024;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    pub instance: String,
    pub token: String,
    pub owner: Attachment,
    pub directory: directory::Observation,
    pub root: String,
    pub stamp: String,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Claim {
    pub instance: String,
    pub token: String,
    pub root: String,
    pub stamp: String,
}
struct Scope {
    root: Arc<File>,
    grant: Grant,
    clients: usize,
    pending_until: Option<Instant>,
}
pub(super) struct Broker {
    instance: String,
    scopes: HashMap<String, Scope>,
    workers: usize,
}
pub(super) type Shared = Arc<Mutex<Broker>>;
pub(super) struct Lease {
    broker: Shared,
    token: String,
    root: Arc<File>,
    claim: Claim,
}
impl Broker {
    pub(super) fn new(instance: String) -> Shared {
        Arc::new(Mutex::new(Self {
            instance,
            scopes: HashMap::new(),
            workers: 0,
        }))
    }
    pub(super) fn expire(&mut self, now: Instant) {
        self.scopes.retain(|_, scope| {
            scope.clients > 0 || scope.pending_until.is_some_and(|until| now < until)
        });
    }
    pub(super) fn next_deadline(&self) -> Option<Instant> {
        self.scopes
            .values()
            .filter_map(|scope| scope.pending_until)
            .min()
    }
    pub(super) fn prepare(
        &mut self,
        root: File,
        label: String,
        owner: Attachment,
        directory: directory::Observation,
    ) -> Result<Grant, String> {
        self.expire(Instant::now());
        if self.scopes.len() >= MAX_SCOPES {
            return Err(
                "Terminal Files scope capacity reached. Close a file project and retry.".into(),
            );
        }
        let token = crate::semantic::session_id()?;
        let grant = Grant {
            instance: self.instance.clone(),
            token: token.clone(),
            owner,
            directory,
            root: label,
            stamp: remote_files::local_folder_stamp(&root)?,
        };
        self.scopes.insert(
            token,
            Scope {
                root: Arc::new(root),
                grant: grant.clone(),
                clients: 0,
                pending_until: Some(Instant::now() + GRANT_TIMEOUT),
            },
        );
        Ok(grant)
    }
}
pub(super) fn claim(broker: &Shared, token: &str) -> Result<Lease, String> {
    let mut state = broker
        .lock()
        .map_err(|_| "Terminal Files broker unavailable.")?;
    state.expire(Instant::now());
    if state.workers >= MAX_WORKERS {
        return Err(
            "Terminal Files worker capacity reached. Close a file project and retry.".into(),
        );
    }
    let scope = state
        .scopes
        .get_mut(token)
        .ok_or("Terminal Files scope expired. Follow the terminal directory again.")?;
    scope.clients += 1;
    scope.pending_until = None;
    let root = scope.root.clone();
    let response = Claim {
        instance: scope.grant.instance.clone(),
        token: token.into(),
        root: scope.grant.root.clone(),
        stamp: scope.grant.stamp.clone(),
    };
    state.workers += 1;
    Ok(Lease {
        broker: broker.clone(),
        token: token.into(),
        root,
        claim: response,
    })
}
impl Drop for Lease {
    fn drop(&mut self) {
        if let Ok(mut broker) = self.broker.lock() {
            broker.workers = broker.workers.saturating_sub(1);
            if let Some(scope) = broker.scopes.get_mut(&self.token) {
                scope.clients = scope.clients.saturating_sub(1);
                if scope.clients == 0 {
                    broker.scopes.remove(&self.token);
                }
            }
        }
    }
}
pub(super) fn serve(mut peer: UnixStream, request: u32, lease: Lease) -> io::Result<()> {
    peer.set_read_timeout(None)?;
    write_record(
        &mut peer,
        &Reply {
            protocol: VERSION,
            request,
            result: Ok::<_, String>(&lease.claim),
        },
        super::MAX_REPLY,
    )?;
    let input = BufReader::new(peer.try_clone()?);
    remote_files::serve_pinned(
        input,
        peer,
        lease.root.try_clone()?,
        lease.claim.root.clone(),
    )
}
/// The stdio relay changes framing only after the owner accepted a scope claim.
pub(super) fn proxy(
    peer: UnixStream,
    reader: &mut impl BufRead,
    writer: &mut impl Write,
) -> io::Result<()> {
    let mut input = BufReader::new(peer.try_clone()?);
    let mut output = peer;
    while let Some(request) = read_record::<serde_json::Value>(reader, RECORD_LIMIT)? {
        write_record(&mut output, &request, RECORD_LIMIT)?;
        let reply =
            read_record::<serde_json::Value>(&mut input, RECORD_LIMIT)?.ok_or_else(|| {
                io::Error::new(io::ErrorKind::UnexpectedEof, "Terminal Files scope closed")
            })?;
        write_record(writer, &reply, RECORD_LIMIT)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn prepare_grant(broker: &Shared, path: &std::path::Path) -> Grant {
        let root = File::open(path).unwrap();
        let owner = Attachment {
            session: "a".repeat(32),
            epoch: 1,
            generation: 1,
        };
        let observed = directory::from_pin(&owner, &root).unwrap();
        broker
            .lock()
            .unwrap()
            .prepare(root, path.to_str().unwrap().into(), owner, observed)
            .unwrap()
    }
    #[test]
    fn scope_clones_are_bounded_and_final_disconnect_retires_authority() {
        let folder = tempfile::tempdir().unwrap();
        let broker = Broker::new("b".repeat(32));
        let grant = prepare_grant(&broker, folder.path());
        let a = claim(&broker, &grant.token).unwrap();
        let b = claim(&broker, &grant.token).unwrap();
        drop(a);
        assert!(broker.lock().unwrap().scopes.contains_key(&grant.token));
        drop(b);
        assert!(claim(&broker, &grant.token).is_err());
        let grant = prepare_grant(&broker, folder.path());
        broker
            .lock()
            .unwrap()
            .expire(Instant::now() + GRANT_TIMEOUT);
        assert!(claim(&broker, &grant.token).is_err());
    }
    #[test]
    fn scope_and_worker_caps_do_not_discard_live_authority() {
        let folder = tempfile::tempdir().unwrap();
        let broker = Broker::new("b".repeat(32));
        let first = prepare_grant(&broker, folder.path());
        let mut workers = Vec::new();
        for _ in 0..MAX_WORKERS {
            workers.push(claim(&broker, &first.token).unwrap());
        }
        assert!(claim(&broker, &first.token).is_err());
        drop(workers);
        for _ in 0..MAX_SCOPES {
            prepare_grant(&broker, folder.path());
        }
        let root = File::open(folder.path()).unwrap();
        let owner = Attachment {
            session: "a".repeat(32),
            epoch: 1,
            generation: 1,
        };
        let observed = directory::from_pin(&owner, &root).unwrap();
        assert!(broker
            .lock()
            .unwrap()
            .prepare(
                root,
                folder.path().to_str().unwrap().into(),
                owner,
                observed
            )
            .is_err());
        assert_eq!(broker.lock().unwrap().scopes.len(), MAX_SCOPES);
    }
    #[test]
    fn pipe_serves_original_root_after_rename_and_never_widens_it() {
        let folder = tempfile::tempdir().unwrap();
        let old = folder.path().join("root");
        std::fs::create_dir(&old).unwrap();
        std::fs::write(old.join("original"), b"owner file").unwrap();
        let broker = Broker::new("b".repeat(32));
        let grant = prepare_grant(&broker, &old);
        let lease = claim(&broker, &grant.token).unwrap();
        std::fs::rename(&old, folder.path().join("renamed")).unwrap();
        std::fs::create_dir(&old).unwrap();
        std::fs::write(old.join("replacement"), b"wrong file").unwrap();
        let (mut client, server) = UnixStream::pair().unwrap();
        client
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let worker = std::thread::spawn(move || serve(server, 7, lease).unwrap());
        let mut input = BufReader::new(client.try_clone().unwrap());
        let ack: serde_json::Value = read_record(&mut input, super::super::MAX_REPLY)
            .unwrap()
            .unwrap();
        assert_eq!(ack["result"]["Ok"]["token"], grant.token);
        for (id, root, ok) in [
            (1, "/".into(), false),
            (2, grant.root.clone(), true),
            (3, grant.root.clone(), false),
        ] {
            write_record(&mut client,&serde_json::json!({"protocol":4,"request":id,"command":{"operation":"open","root":root}}),RECORD_LIMIT).unwrap();
            let response: serde_json::Value =
                read_record(&mut input, RECORD_LIMIT).unwrap().unwrap();
            if ok {
                let text = response.to_string();
                assert!(text.contains("original"), "{text}");
                assert!(!text.contains("replacement"));
            } else {
                assert!(response["result"].get("Err").is_some(), "{response}");
            }
        }
        drop(input);
        drop(client);
        worker.join().unwrap();
        assert!(claim(&broker, &grant.token).is_err());
    }
}
