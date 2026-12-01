#![cfg(target_os = "linux")]
//! Explicit Docker integration gate. Ordinary cargo test never starts containers.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    path::PathBuf,
    process::Command,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tauri_terminal_frame_bridge::{
    file_reference::{FileCommand, FileReply},
    remote_files::{
        self, ChangeOutcome, ManageEntry, SelectedEntry, SelectedFolder, TransferCommand,
        TransferReply,
    },
    terminal_transport::ssh::Endpoint,
};

struct Container {
    id: String,
}
impl Container {
    fn start(image: &str, user: &str, name: &str) -> Self {
        let output = Command::new("docker")
            .args([
                "run",
                "--pull=never",
                "--detach",
                "--rm",
                "--network=none",
                "--read-only",
                "--tmpfs",
                "/tmp:rw,exec,nosuid,nodev,mode=1777",
                "--user",
                user,
                "--name",
                name,
                image,
                "/bin/sh",
                "-c",
                "exec sleep 600",
            ])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "container fixture failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        let id = String::from_utf8(output.stdout).unwrap().trim().to_owned();
        assert_eq!(id.len(), 64);
        Self { id }
    }
    fn exec(&self, script: &str) -> String {
        let output = Command::new("docker")
            .args(["exec", "--", &self.id, "/bin/sh", "-c", script])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "fixture command failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    }
    fn top(&self) -> String {
        let output = Command::new("docker")
            .args(["top", &self.id, "-eo", "pid,args"])
            .output()
            .unwrap();
        assert!(output.status.success());
        String::from_utf8(output.stdout).unwrap()
    }
}
impl Drop for Container {
    fn drop(&mut self) {
        let _ = Command::new("docker")
            .args(["rm", "--force", "--", &self.id])
            .output();
    }
}
fn selected(page: &remote_files::ManagedPage, name: &str) -> SelectedEntry {
    let entry = page
        .entries
        .iter()
        .find(|entry| entry.name == name)
        .unwrap();
    SelectedEntry {
        path: if page.path.is_empty() {
            name.into()
        } else {
            format!("{}/{name}", page.path)
        },
        stamp: entry.stamp.clone().unwrap(),
    }
}
fn folder(page: &remote_files::ManagedPage) -> SelectedFolder {
    SelectedFolder {
        path: page.path.clone(),
        stamp: page.folder_stamp.clone().unwrap(),
    }
}
fn refresh(
    relay: &mut tauri_terminal_frame_bridge::terminal_transport::ssh::Relay,
    path: &str,
) -> remote_files::ManagedPage {
    remote_files::list_page(relay, true, FileCommand::List { path: path.into() })
        .unwrap()
        .unwrap()
}
fn wait(mut condition: impl FnMut() -> bool, label: &str) {
    let deadline = Instant::now() + Duration::from_secs(8);
    while !condition() {
        assert!(Instant::now() < deadline, "{label}");
        std::thread::sleep(Duration::from_millis(30));
    }
}

#[test]
#[ignore = "requires Docker daemon, cached ubuntu:24.04/debian:trixie-slim and AETHER_DOCKER_STATIC_HELPER"]
fn running_containers_need_no_preinstalled_helper_and_keep_their_configured_uid() {
    let helper =
        PathBuf::from(std::env::var_os("AETHER_DOCKER_STATIC_HELPER").expect("static helper path"));
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    for (index, (image, user, uid)) in [
        ("ubuntu:24.04", "0:0", "0"),
        ("ubuntu:24.04", "1000:1000", "1000"),
        ("debian:trixie-slim", "1000:1000", "1000"),
    ]
    .iter()
    .enumerate()
    {
        let name = format!("aether-files-test-{}-{nonce}-{index}", std::process::id());
        let container = Container::start(image, user, &name);
        let absent = Command::new("docker")
            .args([
                "exec",
                "--",
                &container.id,
                "/bin/sh",
                "-c",
                "command -v aether-terminal-host",
            ])
            .output()
            .unwrap();
        assert!(
            !absent.status.success(),
            "fixture already has Aether installed"
        );
        container.exec("mkdir /tmp/project; printf 'original seed' >/tmp/project/seed.txt; ln -s /etc/passwd /tmp/project/escape-link");
        let mut relay = Endpoint::docker_files(&name, &helper).unwrap();
        assert_eq!(relay.docker_container_id(), Some(container.id.as_str()));
        let page = remote_files::open_project(&mut relay, "/tmp/project".into())
            .unwrap()
            .unwrap();
        assert!(page.stream.is_some());
        assert!(page.entries.iter().any(|entry| entry.name == "seed.txt"));
        assert!(!page.entries.iter().any(|entry| entry.name == "escape-link"));
        container.exec("for path in /tmp/aether-files.*; do [ ! -e \"$path\" ] || exit 4; done");
        let data = b"Docker file bytes\0with Unicode \xe4\xb8\xad\xe6\x96\x87\r\n";
        assert!(matches!(
            remote_files::exchange(
                &mut relay,
                FileCommand::Upload {
                    path: "new.txt".into(),
                    base64: STANDARD.encode(data)
                }
            )
            .unwrap()
            .unwrap(),
            FileReply::Uploaded { .. }
        ));
        assert!(remote_files::exchange(
            &mut relay,
            FileCommand::Upload {
                path: "new.txt".into(),
                base64: STANDARD.encode(b"overwrite")
            }
        )
        .unwrap()
        .is_err());
        let FileReply::Contents { base64, .. } = remote_files::exchange(
            &mut relay,
            FileCommand::Read {
                path: "new.txt".into(),
                preview: false,
            },
        )
        .unwrap()
        .unwrap() else {
            panic!("file reply")
        };
        assert_eq!(STANDARD.decode(base64).unwrap(), data);
        assert_eq!(
            container.exec("stat -c '%u' /tmp/project/new.txt").trim(),
            *uid
        );
        remote_files::exchange(
            &mut relay,
            FileCommand::CreateDirectory {
                path: "nested space".into(),
            },
        )
        .unwrap()
        .unwrap();
        let page = refresh(&mut relay, "");
        let nested = refresh(&mut relay, "nested space");
        assert!(matches!(
            remote_files::change(
                &mut relay,
                ManageEntry::CopyEntry {
                    source: selected(&page, "new.txt"),
                    folder: folder(&nested)
                }
            )
            .unwrap()
            .unwrap(),
            ChangeOutcome::Changed(_)
        ));
        let nested = refresh(&mut relay, "nested space");
        assert!(matches!(
            remote_files::change(
                &mut relay,
                ManageEntry::MoveEntry {
                    source: selected(&nested, "new.txt"),
                    folder: folder(&page),
                    name: "renamed.txt".into()
                }
            )
            .unwrap()
            .unwrap(),
            ChangeOutcome::Changed(_)
        ));
        let page = refresh(&mut relay, "");
        assert!(matches!(
            remote_files::change(
                &mut relay,
                ManageEntry::DeleteEntry {
                    source: selected(&page, "renamed.txt")
                }
            )
            .unwrap()
            .unwrap(),
            ChangeOutcome::Changed(_)
        ));
        let payload = (0..3 * 1024 * 1024 + 123)
            .map(|index| (index % 251) as u8)
            .collect::<Vec<_>>();
        let TransferReply::UploadReady { id, .. } = remote_files::transfer(
            &mut relay,
            TransferCommand::BeginUpload {
                folder: folder(&page),
                name: "large.bin".into(),
                bytes: payload.len() as u64,
            },
        )
        .unwrap()
        .unwrap() else {
            panic!("upload ready")
        };
        let mut offset = 0;
        for chunk in payload.chunks(remote_files::STREAM_CHUNK_BYTES) {
            let TransferReply::UploadProgress { next_offset, .. } = remote_files::transfer(
                &mut relay,
                TransferCommand::UploadChunk {
                    id: id.clone(),
                    offset,
                    base64: STANDARD.encode(chunk),
                },
            )
            .unwrap()
            .unwrap() else {
                panic!("upload progress")
            };
            offset = next_offset;
        }
        let expected = remote_files::file_version(&payload);
        assert!(matches!(
            remote_files::transfer(
                &mut relay,
                TransferCommand::FinishUpload {
                    id,
                    sha256: expected.sha256.clone()
                }
            )
            .unwrap()
            .unwrap(),
            TransferReply::Uploaded { .. }
        ));
        let page = refresh(&mut relay, "");
        let TransferReply::DownloadReady { id, .. } = remote_files::transfer(
            &mut relay,
            TransferCommand::BeginDownload {
                source: selected(&page, "large.bin"),
                expected: Some(expected.clone()),
            },
        )
        .unwrap()
        .unwrap() else {
            panic!("download ready")
        };
        let mut received = Vec::new();
        while received.len() < payload.len() {
            let TransferReply::DownloadChunk {
                base64, version, ..
            } = remote_files::transfer(
                &mut relay,
                TransferCommand::DownloadChunk {
                    id: id.clone(),
                    offset: received.len() as u64,
                },
            )
            .unwrap()
            .unwrap()
            else {
                panic!("download chunk")
            };
            received.extend(STANDARD.decode(base64).unwrap());
            if let Some(version) = version {
                assert_eq!(version, expected);
            }
        }
        assert_eq!(received, payload);
        // An immutable ID keeps a live relay on its original container after name reuse.
        if index == 0 {
            assert!(Command::new("docker")
                .args(["rename", &container.id, &format!("{name}-old")])
                .status()
                .unwrap()
                .success());
            let replacement = Container::start(image, user, &name);
            replacement.exec("mkdir /tmp/project; printf replacement >/tmp/project/seed.txt");
            let FileReply::Contents { base64, .. } = remote_files::exchange(
                &mut relay,
                FileCommand::Read {
                    path: "seed.txt".into(),
                    preview: false,
                },
            )
            .unwrap()
            .unwrap() else {
                panic!("pinned read")
            };
            assert_eq!(STANDARD.decode(base64).unwrap(), b"original seed");
            let mut other = Endpoint::docker_files(&name, &helper).unwrap();
            assert_eq!(other.docker_container_id(), Some(replacement.id.as_str()));
            remote_files::open_project(&mut other, "/tmp/project".into())
                .unwrap()
                .unwrap();
            drop(other);
        }
        let page = refresh(&mut relay, "");
        let TransferReply::UploadReady { id, .. } = remote_files::transfer(
            &mut relay,
            TransferCommand::BeginUpload {
                folder: folder(&page),
                name: "cancelled.bin".into(),
                bytes: 10,
            },
        )
        .unwrap()
        .unwrap() else {
            panic!("cancel upload")
        };
        remote_files::transfer(
            &mut relay,
            TransferCommand::UploadChunk {
                id: id.clone(),
                offset: 0,
                base64: STANDARD.encode(b"partial"),
            },
        )
        .unwrap()
        .unwrap();
        remote_files::transfer(&mut relay, TransferCommand::CancelTransfer { id })
            .unwrap()
            .unwrap();
        assert!(!refresh(&mut relay, "")
            .entries
            .iter()
            .any(|entry| entry.name == "cancelled.bin"));
        let TransferReply::UploadReady { id, .. } = remote_files::transfer(
            &mut relay,
            TransferCommand::BeginUpload {
                folder: folder(&page),
                name: "interrupted.bin".into(),
                bytes: 10,
            },
        )
        .unwrap()
        .unwrap() else {
            panic!("interrupted upload")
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
        drop(relay);
        wait(
            || !container.top().contains("files-ephemeral"),
            "Docker Files helper survived connection close",
        );
        container.exec("for path in /tmp/aether-files.*; do [ ! -e \"$path\" ] || exit 4; done; [ \"$(cat /tmp/project/seed.txt)\" = 'original seed' ]");
        container.exec("[ ! -e /tmp/project/interrupted.bin ]; for path in /tmp/project/.aether-upload-*; do [ ! -e \"$path\" ] || exit 7; done");
        println!("DOCKER_FILES_PASS image={image} configured_uid={uid} container={} streamed_bytes={} ephemeral_artifacts=0",container.id,payload.len());
    }
}

#[test]
#[ignore = "requires Docker daemon, cached ubuntu:24.04 and a static-capable C toolchain"]
fn a_helper_rejecting_the_bootstrap_mode_leaves_no_container_file() {
    let owned = tempfile::tempdir().unwrap();
    let source = owned.path().join("old-helper.c");
    let executable = owned.path().join("old-helper");
    std::fs::write(&source, "int main(void) { return 64; }\n").unwrap();
    assert!(Command::new("cc")
        .args(["-static", "-O2"])
        .arg(&source)
        .arg("-o")
        .arg(&executable)
        .status()
        .unwrap()
        .success());
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let name = format!("aether-files-old-helper-{}-{nonce}", std::process::id());
    let container = Container::start("ubuntu:24.04", "1000:1000", &name);
    assert!(Endpoint::docker_files(&name, &executable).is_err());
    container.exec("for path in /tmp/aether-files.*; do [ ! -e \"$path\" ] || exit 4; done");
}
