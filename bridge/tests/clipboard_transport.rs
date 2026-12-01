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
    fn call(&self, command: Value) -> Value {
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
