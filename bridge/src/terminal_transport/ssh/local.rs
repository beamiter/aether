//! Direct same-UID Files service. No user text reaches a command interpreter.
use super::{DeadlineStream, Endpoint, Relay};
use std::{
    fs::{File, OpenOptions},
    io::{BufReader, Read},
    os::{
        fd::{AsRawFd, OwnedFd},
        unix::{
            fs::{MetadataExt, OpenOptionsExt},
            net::UnixStream,
        },
    },
    path::Path,
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicUsize, Ordering},
        mpsc::{self, Receiver, SyncSender},
        OnceLock,
    },
    time::{Duration, Instant},
};

const MAX_LOCAL_SERVICES: usize = 64;
const GRACEFUL_CLEANUP: Duration = Duration::from_secs(30);
static LOCAL_SERVICES: AtomicUsize = AtomicUsize::new(0);
static REAPER: OnceLock<Result<SyncSender<Retired>, String>> = OnceLock::new();

struct Permit;
impl Drop for Permit {
    fn drop(&mut self) {
        LOCAL_SERVICES.fetch_sub(1, Ordering::Relaxed);
    }
}
struct Retired {
    child: Child,
    _permit: Permit,
    kill_at: Instant,
    killed: bool,
}
pub(super) struct LocalLease {
    sender: SyncSender<Retired>,
    permit: Permit,
}
impl LocalLease {
    fn acquire() -> Result<Self, String> {
        let sender = REAPER
            .get_or_init(|| {
                let (sender, receiver) = mpsc::sync_channel(MAX_LOCAL_SERVICES);
                std::thread::Builder::new()
                    .name("aether-local-files-reaper".into())
                    .spawn(move || reap(receiver))
                    .map(|_| sender)
                    .map_err(|error| format!("Cannot start local Files cleanup: {error}"))
            })
            .as_ref()
            .map_err(Clone::clone)?
            .clone();
        LOCAL_SERVICES
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |count| {
                (count < MAX_LOCAL_SERVICES).then_some(count + 1)
            })
            .map_err(|_| {
                "Local Files service capacity reached. Close an existing view and retry."
                    .to_string()
            })?;
        Ok(Self {
            sender,
            permit: Permit,
        })
    }
}
fn reap(receiver: Receiver<Retired>) {
    let mut children: Vec<Retired> = Vec::with_capacity(MAX_LOCAL_SERVICES);
    loop {
        while let Ok(child) = receiver.try_recv() {
            children.push(child);
        }
        for index in (0..children.len()).rev() {
            let child = &mut children[index];
            match child.child.try_wait() {
                Ok(Some(_)) => {
                    children.swap_remove(index);
                    continue;
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) if error.raw_os_error() == Some(libc::ECHILD) => {
                    children.swap_remove(index);
                    continue;
                }
                Err(_) => {
                    let _ = child.child.kill();
                    child.killed = true;
                }
                Ok(None) => {}
            }
            if !child.killed && Instant::now() >= child.kill_at {
                let _ = child.child.kill();
                child.killed = true;
            }
        }
        if children.is_empty() {
            match receiver.recv() {
                Ok(child) => children.push(child),
                Err(_) => break,
            }
        } else {
            match receiver.recv_timeout(Duration::from_millis(20)) {
                Ok(child) => children.push(child),
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    }
}

impl Endpoint {
    /// Spawn the actual currently executing desktop inode, even if an upgrade
    /// has renamed or removed its pathname. The early CLI serves Files only.
    pub fn local_files_self() -> Result<Relay, String> {
        // This kernel symlink is intrinsic; it is deliberately followed.
        let executable = File::open("/proc/self/exe")
            .map_err(|error| format!("Cannot pin the local Files process: {error}"))?;
        spawn(executable, "--jterm-files-rpc", false)
    }

    /// Explicit trusted helper form, also used by real helper pipe regressions.
    pub fn local_files(helper: &Path) -> Result<Relay, String> {
        if !helper.is_absolute() {
            return Err("Choose an absolute local Files helper path.".into());
        }
        let path = helper
            .canonicalize()
            .map_err(|error| format!("Cannot locate local Files helper: {error}"))?;
        let executable = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)
            .map_err(|error| format!("Cannot pin local Files helper: {error}"))?;
        spawn(executable, "files", true)
    }
}

fn spawn(mut executable: File, mode: &'static str, external: bool) -> Result<Relay, String> {
    let metadata = executable.metadata().map_err(|error| error.to_string())?;
    // SAFETY: geteuid reads only the current process identity.
    let uid = unsafe { libc::geteuid() };
    if !metadata.is_file()
        || metadata.mode() & 0o111 == 0
        || metadata.mode() & 0o6000 != 0
        || external
            && (metadata.uid() != uid && metadata.uid() != 0 || metadata.mode() & 0o022 != 0)
    {
        return Err("Local Files needs a trusted regular executable without set-ID bits.".into());
    }
    let mut signature = [0_u8; 4];
    executable
        .read_exact(&mut signature)
        .map_err(|error| format!("Cannot inspect local Files executable: {error}"))?;
    if signature != *b"\x7fELF" {
        return Err("Local Files needs a compiled Linux executable.".into());
    }
    let (channel, peer) = UnixStream::pair().map_err(|error| error.to_string())?;
    let stdin: OwnedFd = peer.try_clone().map_err(|error| error.to_string())?.into();
    let stdout: OwnedFd = peer.into();
    // Linux resolves this pinned descriptor before applying close-on-exec.
    // Only the fixed mode is an argument, and all stdio is owned explicitly.
    let program = format!("/proc/self/fd/{}", executable.as_raw_fd());
    let lease = LocalLease::acquire()?;
    let child = Command::new(program)
        .arg(mode)
        .stdin(Stdio::from(stdin))
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::null())
        .spawn()
        .map_err(|error| format!("Cannot start local Files: {error}"))?;
    Ok(Relay {
        child: Some(child),
        channel: BufReader::new(DeadlineStream {
            channel,
            deadline: Instant::now(),
            label: "Local Files",
            last_read_timeout: None,
            last_write_timeout: None,
        }),
        next_request: 1,
        host: None,
        packed_snapshots: false,
        clipboard_supported: false,
        observation_supported: false,
        close_work_supported: false,
        close_batch_supported: false,
        projected_history_supported: false,
        history_navigation_supported: false,
        directory_supported: false,
        files_broker_supported: false,
        files_scope: None,
        docker_container: None,
        local_files: Some(lease),
    })
}

/// Queue ownership without blocking the view owner. A reserved slot ensures
/// all queued/running/retiring local children remain bounded by one limit.
pub(super) fn retire(child: Child, lease: LocalLease) {
    let LocalLease { sender, permit } = lease;
    let retired = Retired {
        child,
        _permit: permit,
        kill_at: Instant::now() + GRACEFUL_CLEANUP,
        killed: false,
    };
    if let Err(error) = sender.try_send(retired) {
        // Full cannot occur while each child owns a reserved slot. If the
        // process-wide reaper has failed, stop this child without blocking IO.
        let mut retired = match error {
            mpsc::TrySendError::Full(child) | mpsc::TrySendError::Disconnected(child) => child,
        };
        let _ = retired.child.kill();
        let _ = retired.child.try_wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;
    #[test]
    fn reaper_capacity_is_reserved_before_spawn_and_released_on_failed_start() {
        let leases = (0..MAX_LOCAL_SERVICES)
            .map(|_| LocalLease::acquire().unwrap())
            .collect::<Vec<_>>();
        assert!(LocalLease::acquire().is_err());
        drop(leases);
        assert!(LocalLease::acquire().is_ok());
    }

    #[test]
    fn explicit_helper_refuses_relative_nonexecutable_writable_and_script_paths() {
        assert!(Endpoint::local_files(Path::new("relative")).is_err());
        let temporary = tempfile::tempdir().unwrap();
        let script = temporary.path().join("helper");
        std::fs::write(&script, b"#!/bin/sh\nexit 0\n").unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(Endpoint::local_files(&script).is_err());
        std::fs::write(&script, b"\x7fELF").unwrap();
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o600)).unwrap();
        assert!(Endpoint::local_files(&script).is_err());
        std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o777)).unwrap();
        assert!(Endpoint::local_files(&script).is_err());
    }
}
