#![cfg(target_os = "linux")]
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::{
    fs,
    io::Write,
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::terminal_transport::clipboard::CHUNK_BYTES;
const HOST: &str = env!("CARGO_BIN_EXE_aether-terminal-host");
struct Host {
    directory: tempfile::TempDir,
    child: Child,
    identity: String,
}
impl Host {
    fn start() -> Self {
        let directory = tempfile::tempdir().unwrap();
        fs::set_permissions(directory.path(), fs::Permissions::from_mode(0o700)).unwrap();
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(directory.path())
            .unwrap();
        let child = Command::new(HOST)
            .arg("serve")
            .arg(directory.path().join("owner.sock"))
            .stdin(Stdio::null())
            .spawn()
            .unwrap();
        let mut host = Self {
            directory,
            child,
            identity: String::new(),
        };
        wait("helper socket", || host.socket().exists());
        let caps = host
            .raw(json!({"kind":"identify"}), u32::MAX, None)
            .unwrap();
        assert_eq!(caps["osc52_clipboard_version"], 1);
        assert_eq!(caps["osc52_clipboard_relay_version"], 1);
        host.identity = caps["instance"].as_str().unwrap().into();
        host
    }
    fn socket(&self) -> PathBuf {
        self.directory.path().join("owner.sock")
    }
    fn raw(&self, command: Value, request: u32, host: Option<&str>) -> Result<Value, String> {
        let mut relay = Command::new(HOST)
            .arg("stdio")
            .arg(self.socket())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let mut input = relay.stdin.take().unwrap();
        let mut record = json!({"protocol":1,"request":request,"command":command});
        if let Some(host) = host {
            record["host"] = host.into();
        }
        serde_json::to_writer(&mut input, &record).unwrap();
        input.write_all(b"\n").unwrap();
        drop(input);
        let output = relay.wait_with_output().unwrap();
        assert!(output.status.success(), "relay failed {:?}", output.status);
        let reply: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(reply["request"], request);
        if let Some(error) = reply["result"]["Err"].as_str() {
            Err(error.into())
        } else {
            Ok(reply["result"]["Ok"].clone())
        }
    }
    fn call(&self, mut command: Value) -> Value {
        // Fixture teardown explicitly authorizes terminating its test job.
        if command["kind"] == "close" {
            command["kind"] = "close_guarded".into();
            command["confirmed"] = true.into();
        }
        self.raw(command, 1, Some(&self.identity)).unwrap()
    }
    fn clipboard(&self, owner: &Value, command: Value) -> Result<Value, String> {
        self.raw(
            json!({"kind":"clipboard","owner":owner,"command":command}),
            2,
            Some(&self.identity),
        )
    }
    fn grant(&self, owner: &Value, scope: &str, read: bool, write: bool) -> String {
        let probe=self.clipboard(owner,json!({"operation":"configure","scope":scope,"sequence":1,"expected":null,"read":read,"write":write,"refresh":true})).unwrap();
        assert_eq!(probe["applied"], false);
        let granted=self.clipboard(owner,json!({"operation":"configure","scope":scope,"sequence":1,"expected":probe["policy"],"read":read,"write":write,"refresh":true})).unwrap();
        assert_eq!(granted["applied"], true);
        granted["policy"].as_str().unwrap().into()
    }
    fn shell(&self) -> Value {
        self.call(json!({"kind":"open","rows":24,"cols":80}))
    }
    fn run(&self, owner: &Value, command: &str) {
        let count = self.call(json!({"kind":"write","owner":owner,"bytes":command.as_bytes()}));
        assert_eq!(count, command.len());
    }
    fn emitter(&self, label: &str) -> (PathBuf, PathBuf) {
        let script = self.directory.path().join(format!("{label}.py"));
        let done = self.directory.path().join(format!("{label}.done"));
        fs::write(
            &script,
            r#"import os,sys,tty,termios,select,time
from pathlib import Path
old=termios.tcgetattr(0);tty.setraw(0)
try:
 os.write(1,b'\x1b]52;c;?\x1b\\')
 reply=b'';until=time.monotonic()+12
 while time.monotonic()<until:
  if select.select([0],[],[],.1)[0]:
   reply+=os.read(0,8192)
   if reply.endswith((b'\x1b\\',b'\x07')):break
 Path(sys.argv[1]).write_bytes(reply)
finally:termios.tcsetattr(0,termios.TCSANOW,old)
"#,
        )
        .unwrap();
        (script, done)
    }
    fn ticket(&self, owner: &Value, scope: &str, policy: &str) -> Value {
        let mut ticket = None;
        wait("owned remote clipboard query", || {
            let effects = self
                .clipboard(
                    owner,
                    json!({"operation":"poll","scope":scope,"policy":policy}),
                )
                .unwrap();
            ticket = effects
                .get("read")
                .filter(|value| !value.is_null())
                .cloned();
            ticket.is_some()
        });
        ticket.unwrap()
    }
}
impl Drop for Host {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
fn wait(label: &str, mut ready: impl FnMut() -> bool) {
    let until = Instant::now() + Duration::from_secs(10);
    while !ready() {
        assert!(Instant::now() < until, "{label}");
        thread::sleep(Duration::from_millis(10));
    }
}
fn quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', "'\\''"))
}

#[test]
fn native_owner_stdio_collects_writes_and_streams_an_exact_owned_utf8_read() {
    let host = Host::start();
    let owner = host.shell();
    let scope = "a".repeat(32);
    let policy = host.grant(&owner, &scope, true, true);
    let payload = "remote write 中文\r\nline";
    let encoded = STANDARD.encode(payload);
    host.run(&owner, &format!("printf '\\033]52;c;{encoded}\\007'\n"));
    let mut written = None;
    wait("remote clipboard write", || {
        let effects = host
            .clipboard(
                &owner,
                json!({"operation":"poll","scope":scope,"policy":policy}),
            )
            .unwrap();
        written = effects["write"].as_str().map(str::to_owned);
        written.is_some()
    });
    assert_eq!(written.as_deref(), Some(payload));
    let (script, done) = host.emitter("read");
    host.run(
        &owner,
        &format!("/usr/bin/python3 {} {}\n", quote(&script), quote(&done)),
    );
    let ticket = host.ticket(&owner, &scope, &policy);
    let text = "中".repeat(30000) + "\r\nexact";
    assert!(text.len() > CHUNK_BYTES);
    let probe=host.clipboard(&owner,json!({"operation":"read_chunk","scope":scope,"policy":policy,"ticket":ticket["id"],"offset":0,"base64":""})).unwrap();
    assert_eq!(probe["next_offset"], 0);
    for (index, chunk) in text.as_bytes().chunks(CHUNK_BYTES).enumerate() {
        let progress=host.clipboard(&owner,json!({"operation":"read_chunk","scope":scope,"policy":policy,"ticket":ticket["id"],"offset":index*CHUNK_BYTES,"base64":STANDARD.encode(chunk)})).unwrap();
        assert_eq!(
            progress["next_offset"],
            (index * CHUNK_BYTES + chunk.len()) as u64
        );
    }
    let finished = host
        .clipboard(
            &owner,
            json!({"operation":"finish_read","scope":scope,"policy":policy,"ticket":ticket["id"]}),
        )
        .unwrap();
    assert_eq!(finished["accepted"], true);
    let expected = [
        b"\x1b]52;c;".as_slice(),
        STANDARD.encode(text).as_bytes(),
        b"\x1b\\",
    ]
    .concat();
    wait("complete OSC52 reply", || {
        fs::metadata(&done).is_ok_and(|metadata| metadata.len() == expected.len() as u64)
    });
    assert_eq!(fs::read(done).unwrap(), expected);
    assert!(host
        .clipboard(
            &owner,
            json!({"operation":"finish_read","scope":scope,"policy":policy,"ticket":ticket["id"]})
        )
        .is_err());
    host.call(json!({"kind":"close","owner":owner}));
}
#[test]
fn native_owner_rejects_unbound_stale_and_readonly_clipboard_grants() {
    let host = Host::start();
    let owner = host.shell();
    let scope = "a".repeat(32);
    let policy = host.grant(&owner, &scope, true, false);
    assert!(host.raw(json!({"kind":"clipboard","owner":owner,"command":{"operation":"poll","scope":scope,"policy":policy}}),3,None).unwrap_err().contains("changed"));
    let retired = host
        .clipboard(
            &owner,
            json!({"operation":"retire","scope":scope,"policy":policy}),
        )
        .unwrap();
    assert_eq!(retired["kind"], "retired");
    let stale=host.clipboard(&owner,json!({"operation":"configure","scope":scope,"sequence":2,"expected":policy,"read":true,"write":false,"refresh":true})).unwrap();
    assert_eq!(stale["applied"], false);
    assert_ne!(stale["policy"], policy);
    host.call(json!({"kind":"detach","owner":owner}));
    let resumed = host
        .call(json!({"kind":"attach_read_only","session":owner["session"],"epoch":owner["epoch"]}));
    let reader = &resumed["owner"];
    assert!(host.clipboard(reader,json!({"operation":"configure","scope":scope,"sequence":3,"expected":null,"read":true,"write":true,"refresh":true})).is_err());
    host.call(json!({"kind":"close","owner":reader}));
}
#[test]
fn expired_remote_policy_refuses_pending_query_and_cannot_be_revived_by_old_cas() {
    let host = Host::start();
    let owner = host.shell();
    let scope = "b".repeat(32);
    let policy = host.grant(&owner, &scope, true, false);
    let (script, done) = host.emitter("expiry");
    host.run(
        &owner,
        &format!("/usr/bin/python3 {} {}\n", quote(&script), quote(&done)),
    );
    let _ticket = host.ticket(&owner, &scope, &policy);
    wait("lease-expired query refusal", || {
        fs::metadata(&done).is_ok_and(|metadata| metadata.len() == 9)
    });
    assert_eq!(fs::read(done).unwrap(), b"\x1b]52;c;\x1b\\");
    let stale=host.clipboard(&owner,json!({"operation":"configure","scope":scope,"sequence":2,"expected":policy,"read":true,"write":false,"refresh":false})).unwrap();
    assert_eq!(stale["applied"], false);
    assert_ne!(stale["policy"], policy);
    host.call(json!({"kind":"close","owner":owner}));
}

#[test]
fn native_owner_rejects_read_chunks_after_terminal_reset_before_accepting_bytes() {
    let host = Host::start();
    let owner = host.shell();
    let scope = "a".repeat(32);
    let policy = host.grant(&owner, &scope, true, true);
    let script = host.directory.path().join("reset.py");
    let trigger = host.directory.path().join("reset.go");
    fs::write(
        &script,
        r#"import os,sys,tty,termios,time
from pathlib import Path
old=termios.tcgetattr(0);tty.setraw(0)
try:
 os.write(1,b'\x1b]52;c;?\x1b\\')
 until=time.monotonic()+10
 while not Path(sys.argv[1]).exists() and time.monotonic()<until:time.sleep(.01)
 os.write(1,b'\x1bc\x1b]52;c;cmVzZXQtcGFyc2Vk\x07')
 time.sleep(3)
finally:termios.tcsetattr(0,termios.TCSANOW,old)
"#,
    )
    .unwrap();
    host.run(
        &owner,
        &format!("/usr/bin/python3 {} {}\n", quote(&script), quote(&trigger)),
    );
    let ticket = host.ticket(&owner, &scope, &policy);
    fs::write(trigger, b"reset").unwrap();
    wait("parsed terminal reset", || {
        host.clipboard(
            &owner,
            json!({"operation":"poll","scope":scope,"policy":policy}),
        )
        .unwrap()["write"]
            == "reset-parsed"
    });
    let error = host
        .clipboard(
            &owner,
            json!({"operation":"read_chunk","scope":scope,"policy":policy,
        "ticket":ticket["id"],"offset":0,"base64":""}),
        )
        .unwrap_err();
    assert!(error.contains("query expired"), "{error}");
    assert!(host
        .clipboard(
            &owner,
            json!({"operation":"read_chunk","scope":scope,"policy":policy,
        "ticket":ticket["id"],"offset":0,"base64":STANDARD.encode("never accepted")})
        )
        .is_err());
    host.call(json!({"kind":"close","owner":owner}));
}

#[test]
fn passive_frame_observation_preserves_writer_receipt_and_rejects_stale_owners() {
    let host = Host::start();
    let owner = host.shell();
    let caps = host
        .raw(json!({"kind":"identify"}), u32::MAX, None)
        .unwrap();
    assert_eq!(caps["frame_observation_version"], 1);
    assert_eq!(caps["frame_observation_relay_version"], 1);
    let observed = host.call(json!({"kind":"observe_frame","owner":owner,"revision":null}));
    assert_eq!(observed["owner"], owner);
    assert_eq!(observed["frame"]["session"], owner["session"]);
    assert_eq!(observed["frame"]["epoch"], owner["epoch"]);
    assert!(host
        .raw(
            json!({"kind":"observe_frame","owner":owner,"revision":null}),
            9,
            None
        )
        .is_err());
    let recovered = host.call(json!({"kind":"recover","owner":owner}));
    let next = recovered["owner"].clone();
    assert_ne!(next["generation"], owner["generation"]);
    assert!(host
        .raw(
            json!({"kind":"observe_frame","owner":owner,"revision":null}),
            8,
            Some(&host.identity)
        )
        .is_err());
    let observed = host.call(json!({"kind":"observe_frame","owner":next,"revision":null}));
    assert_eq!(observed["owner"], next);
    // Observing does not replace or acknowledge the exact recovery publication.
    host.call(json!({"kind":"ack","owner":next,"revision":recovered["frame"]["revision"]}));
    host.run(&next, "printf 'PASSIVE-WRITER-UNCHANGED\\n'\n");
    host.call(json!({"kind":"close","owner":next}));
}

#[test]
fn terminal_files_claim_pins_owner_and_root_across_stdio_upgrade() {
    use std::io::{BufRead, BufReader};
    let host = Host::start();
    let other = Host::start();
    let owner = host.shell();
    let root = host.directory.path().join("files-root");
    fs::create_dir(&root).unwrap();
    fs::write(root.join("pinned-proof"), b"owner root").unwrap();
    host.run(&owner, &format!("cd {}\n", quote(&root)));
    wait("kernel cwd before Files grant", || {
        host.call(json!({"kind":"observe_directory","owner":owner}))["path"]
            == root.to_str().unwrap()
    });
    let mut stale = owner.clone();
    stale["generation"] = (owner["generation"].as_u64().unwrap() + 1).into();
    assert!(host
        .raw(
            json!({"kind":"prepare_files_grant","owner":stale,"root":null}),
            3,
            Some(&host.identity)
        )
        .is_err());
    let grant = host.call(json!({"kind":"prepare_files_grant","owner":owner,"root":null}));
    assert_eq!(grant["instance"], host.identity);
    // Re-resolving an endpoint to a replacement daemon cannot consume a grant:
    // exact host binding is rejected before any scope lookup.
    let refused = other.raw(
        json!({"kind":"claim_files_grant","token":grant["token"]}),
        2,
        Some(&host.identity),
    );
    assert!(refused.unwrap_err().contains("changed"));
    let renamed = host.directory.path().join("renamed-root");
    fs::rename(&root, &renamed).unwrap();
    fs::create_dir(&root).unwrap();
    fs::write(root.join("wrong-root"), b"replacement").unwrap();
    let mut relay = Command::new(HOST)
        .arg("stdio")
        .arg(host.socket())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    let mut input = relay.stdin.take().unwrap();
    let mut output = BufReader::new(relay.stdout.take().unwrap());
    let mut exchange = |record: Value| {
        serde_json::to_writer(&mut input, &record).unwrap();
        input.write_all(b"\n").unwrap();
        input.flush().unwrap();
        let mut line = String::new();
        output.read_line(&mut line).unwrap();
        serde_json::from_str::<Value>(&line).unwrap()
    };
    let claimed = exchange(
        json!({"protocol":1,"request":1,"host":host.identity,"command":{"kind":"claim_files_grant","token":grant["token"]}}),
    );
    assert_eq!(claimed["result"]["Ok"]["stamp"], grant["stamp"]);
    let listed =
        exchange(json!({"protocol":4,"request":2,"command":{"operation":"open","root":root}}));
    let text = listed.to_string();
    assert!(text.contains("pinned-proof"), "{text}");
    assert!(!text.contains("wrong-root"));
    // Dedicated Files IO does not hold the owner terminal polling loop.
    host.call(json!({"kind":"status","owner":owner}));
    drop(exchange);
    drop(input);
    drop(output);
    assert!(relay.wait().unwrap().success());
}

#[test]
fn owner_bound_close_requires_consent_for_jobs_background_work_and_exec_replacement() {
    let host = Host::start();
    for (label, command, reason) in [
        ("foreground", "sleep 30\n", "foreground_job"),
        ("builtin", "read close_test_value\n", "pending_input"),
        ("background", "sleep 30 &\n", "attached_job"),
        ("exec", "exec /usr/bin/sleep 30\n", "replaced_shell"),
    ] {
        let owner = host.shell();
        let work = || host.call(json!({"kind":"close_work","owner":owner}));
        wait("verified idle interactive shell", || {
            !work()["requires_confirmation"].as_bool().unwrap()
        });
        host.run(&owner, command);
        wait(label, || work()["reason"] == reason);
        let refused = host.call(json!({"kind":"close_guarded","owner":owner,"confirmed":false}));
        assert_eq!(refused["closed"], false);
        assert_eq!(refused["work"]["owner"], owner);
        assert!(host
            .raw(
                json!({"kind":"close","owner":owner}),
                22,
                Some(&host.identity)
            )
            .unwrap_err()
            .contains("confirmation required"));
        assert_eq!(
            host.call(json!({"kind":"status","owner":owner}))["exited"],
            false
        );
        let stale = serde_json::json!({"session":owner["session"],"epoch":owner["epoch"],"generation":owner["generation"].as_u64().unwrap()+1});
        assert!(host
            .raw(
                json!({"kind":"close_guarded","owner":stale,"confirmed":true}),
                23,
                Some(&host.identity)
            )
            .is_err());
        let closed = host.call(json!({"kind":"close_guarded","owner":owner,"confirmed":true}));
        assert_eq!(closed["closed"], true);
    }
    let owner = host.shell();
    wait("last idle shell", || {
        host.call(json!({"kind":"close_work","owner":owner}))["requires_confirmation"] == false
    });
    let closed = host.call(json!({"kind":"close_guarded","owner":owner,"confirmed":false}));
    assert_eq!(closed["closed"], true);
}

#[test]
fn grouped_close_checks_exact_kernel_proof_at_irreversible_guard() {
    let host = Host::start();
    let owner = host.shell();
    let survivor = host.shell();
    let work = || {
        host.raw(
            json!({"kind":"close_batch_work","owner":owner}),
            11,
            Some(&host.identity),
        )
    };
    let mut initial = None;
    wait("idle grouped-close kernel proof", || {
        initial = work().ok();
        initial
            .as_ref()
            .is_some_and(|proof| proof["work"]["reason"] == "idle")
    });
    let initial = initial.unwrap();
    assert_eq!(initial["identity"].as_str().unwrap().len(), 64);
    host.run(&owner, "sleep 20\n");
    let mut busy = None;
    wait("grouped foreground proof", || {
        busy = work().ok();
        busy.as_ref()
            .is_some_and(|proof| proof["work"]["reason"] == "foreground_job")
    });
    let busy = busy.unwrap();
    assert_ne!(busy["identity"], initial["identity"]);
    let stale=host.raw(json!({"kind":"close_batch_guarded","owner":owner,"identity":initial["identity"],"confirmed":true}),12,Some(&host.identity));
    assert!(stale.unwrap_err().contains("changed"));
    host.call(json!({"kind":"status","owner":owner}));
    host.run(&owner, "\u{3}");
    wait("stopped first foreground job", || {
        work()
            .ok()
            .is_some_and(|proof| proof["work"]["reason"] != "foreground_job")
    });
    host.run(&owner, "sleep 21\n");
    let mut replacement = None;
    wait("replacement foreground proof", || {
        replacement = work().ok();
        replacement
            .as_ref()
            .is_some_and(|proof| proof["work"]["reason"] == "foreground_job")
    });
    let replacement = replacement.unwrap();
    assert_ne!(busy["identity"], replacement["identity"]);
    assert!(host.raw(json!({"kind":"close_batch_guarded","owner":owner,"identity":busy["identity"],"confirmed":true}),13,Some(&host.identity)).is_err());
    let cancelled=host.call(json!({"kind":"close_batch_guarded","owner":owner,"identity":replacement["identity"],"confirmed":false}));
    assert_eq!(cancelled["closed"], false);
    host.call(json!({"kind":"status","owner":owner}));
    let closed=host.call(json!({"kind":"close_batch_guarded","owner":owner,"identity":replacement["identity"],"confirmed":true}));
    assert_eq!(closed["closed"], true);
    assert_eq!(closed["work"]["owner"], owner);
    host.call(json!({"kind":"status","owner":survivor}));
    host.call(json!({"kind":"close_guarded","owner":survivor,"confirmed":true}));
}
