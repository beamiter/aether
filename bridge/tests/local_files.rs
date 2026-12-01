#![cfg(target_os = "linux")]
//! Real self/helper process probes; the fixed CLI below mirrors desktop startup.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    collections::BTreeSet,
    fs,
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::{
    file_reference::{FileCommand, FileReply},
    remote_files::{
        self, ChangeOutcome, ManageEntry, SelectedEntry, SelectedFolder, TransferCommand,
        TransferReply,
    },
    terminal_transport::ssh::Endpoint,
};

fn wait(mut condition: impl FnMut() -> bool, label: &str) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !condition() {
        assert!(Instant::now() < deadline, "{label}");
        std::thread::sleep(Duration::from_millis(5));
    }
}
fn identity_names(path: &Path) -> BTreeSet<PathBuf> {
    fs::read_dir(path)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(".local-files-identity-")
        })
        .collect()
}
fn stages(path: &Path) -> Vec<PathBuf> {
    fs::read_dir(path)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .filter(|path| {
            path.file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with(".aether-upload-")
        })
        .collect()
}

fn child_files() -> std::io::Result<()> {
    let metadata = fs::metadata("/proc/self/exe")?;
    let identity = serde_json::json!({"pid":std::process::id(),"uid":unsafe{libc::geteuid()},"gid":unsafe{libc::getegid()},"exe_dev":metadata.dev(),"exe_ino":metadata.ino(),"args":std::env::args().skip(1).collect::<Vec<_>>()});
    let path =
        std::env::current_dir()?.join(format!(".local-files-identity-{}.json", std::process::id()));
    fs::write(path, serde_json::to_vec(&identity)?)?;
    remote_files::serve(std::io::stdin().lock(), std::io::stdout().lock())
}

fn run() {
    let fixture = tempfile::Builder::new()
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir()
        .unwrap();
    let previous = std::env::current_dir().unwrap();
    std::env::set_current_dir(fixture.path()).unwrap();
    let project = fixture.path().join("project");
    fs::create_dir(&project).unwrap();
    fs::write(project.join("data"), b"retained root").unwrap();
    let outside = fixture.path().join("outside");
    fs::write(&outside, b"outside root").unwrap();
    std::os::unix::fs::symlink(&outside, project.join("escape")).unwrap();
    let before = identity_names(fixture.path());
    let mut relay = Endpoint::local_files_self().unwrap();
    let page = remote_files::open_project(&mut relay, project.to_str().unwrap().into())
        .unwrap()
        .unwrap();
    assert!(page.stream.is_some() && page.directory_stream.is_some());
    wait(
        || {
            identity_names(fixture.path())
                .difference(&before)
                .next()
                .is_some()
        },
        "self child did not report its identity",
    );
    let identities = identity_names(fixture.path());
    let identity = identities.difference(&before).next().unwrap();
    let identity: serde_json::Value = serde_json::from_slice(&fs::read(identity).unwrap()).unwrap();
    // SAFETY: these calls read only the probe's effective process credentials.
    assert_eq!(identity["uid"], unsafe { libc::geteuid() });
    assert_eq!(identity["gid"], unsafe { libc::getegid() });
    let executable = fs::metadata("/proc/self/exe").unwrap();
    assert_eq!(identity["exe_dev"], executable.dev());
    assert_eq!(identity["exe_ino"], executable.ino());
    assert_eq!(identity["args"], serde_json::json!(["--jterm-files-rpc"]));
    let pid = identity["pid"].as_u64().unwrap();
    let moved = fixture.path().join("moved");
    fs::rename(&project, &moved).unwrap();
    fs::create_dir(&project).unwrap();
    fs::write(project.join("data"), b"replacement").unwrap();
    let reply = remote_files::exchange(
        &mut relay,
        FileCommand::Read {
            path: "data".into(),
            preview: true,
        },
    )
    .unwrap()
    .unwrap();
    let FileReply::Contents { base64, .. } = reply else {
        panic!("pinned read missing")
    };
    assert_eq!(STANDARD.decode(base64).unwrap(), b"retained root");
    assert!(remote_files::exchange(
        &mut relay,
        FileCommand::Read {
            path: "escape".into(),
            preview: true
        }
    )
    .unwrap()
    .is_err());
    let current = remote_files::list_page(
        &mut relay,
        true,
        FileCommand::List {
            path: String::new(),
        },
    )
    .unwrap()
    .unwrap();
    let stale = current
        .entries
        .iter()
        .find(|entry| entry.name == "data")
        .unwrap()
        .stamp
        .clone()
        .unwrap();
    fs::write(moved.join("data"), b"changed longer").unwrap();
    assert!(matches!(
        remote_files::change(
            &mut relay,
            ManageEntry::MoveEntry {
                source: SelectedEntry {
                    path: "data".into(),
                    stamp: stale
                },
                folder: SelectedFolder {
                    path: String::new(),
                    stamp: page.folder_stamp.clone().unwrap()
                },
                name: "unexpected".into()
            }
        )
        .unwrap()
        .unwrap(),
        ChangeOutcome::Rejected(_)
    ));
    assert_eq!(fs::read(moved.join("data")).unwrap(), b"changed longer");
    assert!(!moved.join("unexpected").exists());
    let folder = SelectedFolder {
        path: String::new(),
        stamp: page.folder_stamp.unwrap(),
    };
    let reply = remote_files::transfer(
        &mut relay,
        TransferCommand::BeginUpload {
            folder,
            name: "partial".into(),
            bytes: 32,
        },
    )
    .unwrap()
    .unwrap();
    let TransferReply::UploadReady { id, .. } = reply else {
        panic!()
    };
    remote_files::transfer(
        &mut relay,
        TransferCommand::UploadChunk {
            id,
            offset: 0,
            base64: STANDARD.encode(b"partial"),
        },
    )
    .unwrap()
    .unwrap();
    assert!(!stages(&moved).is_empty());
    let start = Instant::now();
    drop(relay);
    assert!(
        start.elapsed() < Duration::from_secs(1),
        "local relay drop blocked its owner"
    );
    wait(
        || stages(&moved).is_empty(),
        "EOF did not clean active upload staging",
    );
    wait(
        || !Path::new(&format!("/proc/{pid}")).exists(),
        "local helper was not reaped",
    );
    assert!(!moved.join("partial").exists());
    assert_eq!(fs::read(project.join("data")).unwrap(), b"replacement");

    let helper = fixture.path().join("trusted helper ' $(touch injected)");
    fs::copy(
        Path::new(env!("CARGO_BIN_EXE_aether-terminal-host")),
        &helper,
    )
    .unwrap();
    fs::set_permissions(&helper, fs::Permissions::from_mode(0o700)).unwrap();
    let mut relay = Endpoint::local_files(&helper).unwrap();
    assert!(!fixture.path().join("injected").exists());
    let page = remote_files::open_project(&mut relay, moved.to_str().unwrap().into())
        .unwrap()
        .unwrap();
    let bytes = b"direct helper bytes";
    let reply = remote_files::transfer(
        &mut relay,
        TransferCommand::BeginUpload {
            folder: SelectedFolder {
                path: String::new(),
                stamp: page.folder_stamp.unwrap(),
            },
            name: "helper-output".into(),
            bytes: bytes.len() as u64,
        },
    )
    .unwrap()
    .unwrap();
    let TransferReply::UploadReady { id, .. } = reply else {
        panic!()
    };
    remote_files::transfer(
        &mut relay,
        TransferCommand::UploadChunk {
            id: id.clone(),
            offset: 0,
            base64: STANDARD.encode(bytes),
        },
    )
    .unwrap()
    .unwrap();
    let version = remote_files::file_version(bytes);
    assert!(
        matches!(remote_files::transfer(&mut relay,TransferCommand::FinishUpload{id,sha256:version.sha256.clone()}).unwrap().unwrap(),TransferReply::Uploaded{version:actual,..} if actual==version)
    );
    assert_eq!(fs::read(moved.join("helper-output")).unwrap(), bytes);
    drop(relay);
    std::env::set_current_dir(previous).unwrap();
    println!("local_files_native=passed self_inode_uid_argv root_pin stale_stamp nofollow drop_cleanup_reap explicit_helper_v4");
}

fn main() {
    let arguments = std::env::args_os().skip(1).collect::<Vec<_>>();
    if arguments == [std::ffi::OsString::from("--jterm-files-rpc")] {
        child_files().unwrap();
        return;
    }
    let filter = arguments
        .iter()
        .find(|argument| !argument.to_string_lossy().starts_with('-'));
    if filter
        .is_some_and(|filter| !"local_files_native".contains(filter.to_string_lossy().as_ref()))
    {
        return;
    }
    run();
}
