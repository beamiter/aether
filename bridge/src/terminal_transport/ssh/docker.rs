//! Ephemeral Files service for an ordinary running Linux container.
use super::{DeadlineStream, Endpoint, Relay, REQUEST_TIMEOUT};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, BufRead, BufReader, Read, Seek, SeekFrom, Write},
    os::{
        fd::OwnedFd,
        unix::{
            fs::{MetadataExt, OpenOptionsExt},
            net::UnixStream,
        },
    },
    path::Path,
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

const MAX_HELPER_BYTES: u64 = 32 * 1024 * 1024;
const BOOTSTRAP_TIMEOUT: Duration = Duration::from_secs(30);
const READY: &[u8] = b"AETHER_FILES_READY\n";
const BOOTSTRAP: &str = r#"set -eu
umask 077
dir=$(mktemp -d "${TMPDIR:-/tmp}/aether-files.XXXXXXXXXX")
trap 'rm -f -- "$dir/host"; rmdir -- "$dir" 2>/dev/null || :' EXIT HUP INT TERM
IFS= read -r size
case "$size" in ''|*[!0-9]*) exit 64;; esac
[ "$size" -ge 1 ] && [ "$size" -le 33554432 ]
head -c "$size" > "$dir/host"
[ "$(wc -c < "$dir/host")" -eq "$size" ]
chmod 700 "$dir/host"
"$dir/host" files-ephemeral "$dir"
"#;

impl Endpoint {
    /// Copy the trusted static helper through an authenticated Docker exec
    /// channel. The container's configured user owns bootstrap and file IO.
    pub fn docker_files(container: &str, trusted_helper: &Path) -> Result<Relay, String> {
        let container = container.trim();
        if container.is_empty()
            || container.len() > 255
            || !container.as_bytes()[0].is_ascii_alphanumeric()
            || !container
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'.' | b'-' | b'_'))
        {
            return Err("Choose a running Docker container name or ID.".into());
        }
        if !trusted_helper.is_absolute() {
            return Err("Choose an absolute trusted static helper path.".into());
        }
        let path = trusted_helper
            .canonicalize()
            .map_err(|error| format!("Cannot open Docker Files helper: {error}"))?;
        let mut helper = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)
            .map_err(|error| format!("Cannot open Docker Files helper: {error}"))?;
        let size = helper.metadata().map_err(|error| error.to_string())?.len();
        let machine = static_elf_machine(&mut helper).map_err(|error| {
            format!("Docker Files needs a trusted static Linux helper: {error}")
        })?;
        let server = docker_output(&["version", "--format", "{{.Server.Os}}/{{.Server.Arch}}"])
            .map_err(|error| format!("Docker daemon is unavailable: {error}"))?;
        let expected = match server.trim() {
            "linux/amd64" => 62,
            "linux/arm64" => 183,
            _ => {
                return Err("Docker Files requires a supported Linux amd64 or arm64 daemon.".into())
            }
        };
        if machine != expected {
            return Err(
                "The Docker Files helper architecture does not match the Docker daemon.".into(),
            );
        }
        let identity = docker_output(&[
            "container",
            "inspect",
            "--format",
            "{{.Id}} {{.State.Running}}",
            "--",
            container,
        ])
        .map_err(|error| format!("Cannot inspect the selected Docker container: {error}"))?;
        let fields = identity.split_whitespace().collect::<Vec<_>>();
        if fields.len() != 2
            || fields[1] != "true"
            || fields[0].len() != 64
            || !fields[0].bytes().all(|byte| byte.is_ascii_hexdigit())
        {
            return Err("The selected Docker container is not running.".into());
        }
        // All later execs use this immutable ID, even if its display name is reused.
        let id = fields[0].to_owned();
        let (channel, peer) = UnixStream::pair().map_err(|error| error.to_string())?;
        let stdin: OwnedFd = peer.try_clone().map_err(|error| error.to_string())?.into();
        let stdout: OwnedFd = peer.into();
        let child = Command::new("docker")
            .args(["exec", "-i", "--", &id, "/bin/sh", "-c", BOOTSTRAP])
            .stdin(Stdio::from(stdin))
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::null())
            .spawn()
            .map_err(|error| format!("Cannot start Docker Files: {error}"))?;
        let mut relay = Relay {
            child: Some(child),
            channel: BufReader::new(DeadlineStream {
                channel,
                deadline: Instant::now() + BOOTSTRAP_TIMEOUT,
                label: "Docker Files",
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
            docker_container: Some(id),
            local_files: None,
        };
        let deploy = (|| -> io::Result<()> {
            helper.seek(SeekFrom::Start(0))?;
            writeln!(relay.channel.get_mut(), "{size}")?;
            let copied = io::copy(&mut helper.take(size), relay.channel.get_mut())?;
            if copied != size {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "Helper changed while copying",
                ));
            }
            relay.channel.get_mut().flush()?;
            let mut ready = Vec::new();
            relay
                .channel
                .by_ref()
                .take(READY.len() as u64 + 1)
                .read_until(b'\n', &mut ready)?;
            if ready != READY {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "Invalid Docker Files startup reply",
                ));
            }
            Ok(())
        })();
        deploy.map_err(|error|format!("Cannot bootstrap Docker Files (requires sh, mktemp, head, wc, chmod and an executable temporary directory): {error}"))?;
        Ok(relay)
    }
}

impl Relay {
    pub fn docker_container_id(&self) -> Option<&str> {
        self.docker_container.as_deref()
    }
}

fn docker_output(arguments: &[&str]) -> io::Result<String> {
    let (channel, peer) = UnixStream::pair()?;
    let stdout: OwnedFd = peer.into();
    let mut child = Command::new("docker")
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::from(stdout))
        .stderr(Stdio::null())
        .spawn()?;
    let deadline = Instant::now() + REQUEST_TIMEOUT;
    let mut stream = DeadlineStream {
        channel,
        deadline,
        label: "Docker Files",
        last_read_timeout: None,
        last_write_timeout: None,
    };
    let mut output = Vec::new();
    let result = (|| {
        Read::by_ref(&mut stream)
            .take(1025)
            .read_to_end(&mut output)?;
        if output.len() > 1024 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Docker metadata exceeds limit",
            ));
        }
        wait_child(&mut child, deadline)?;
        String::from_utf8(output).map_err(io::Error::other)
    })();
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}
fn wait_child(child: &mut Child, deadline: Instant) -> io::Result<()> {
    loop {
        if let Some(status) = child.try_wait()? {
            return if status.success() {
                Ok(())
            } else {
                Err(io::Error::other("Docker command failed"))
            };
        }
        if Instant::now() >= deadline {
            return Err(io::Error::new(
                io::ErrorKind::TimedOut,
                "Docker command timed out",
            ));
        }
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn invalid(message: &str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message)
}
fn static_elf_machine(file: &mut File) -> io::Result<u16> {
    let metadata = file.metadata()?;
    if !metadata.is_file() || !(64..=MAX_HELPER_BYTES).contains(&metadata.len()) {
        return Err(invalid(
            "Helper must be a regular ELF executable of at most 32 MiB",
        ));
    }
    let mut header = [0; 64];
    file.read_exact(&mut header)?;
    if &header[..4] != b"\x7fELF"
        || header[4] != 2
        || header[5] != 1
        || header[6] != 1
        || !matches!(
            u16::from_le_bytes(header[16..18].try_into().unwrap()),
            2 | 3
        )
    {
        return Err(invalid(
            "Expected a little-endian 64-bit Linux ELF executable",
        ));
    }
    let machine = u16::from_le_bytes(header[18..20].try_into().unwrap());
    let offset = u64::from_le_bytes(header[32..40].try_into().unwrap());
    let entry_size = u16::from_le_bytes(header[54..56].try_into().unwrap());
    let count = u16::from_le_bytes(header[56..58].try_into().unwrap());
    if entry_size != 56
        || count == 0
        || count > 128
        || offset
            .checked_add(u64::from(count) * 56)
            .is_none_or(|end| end > metadata.len())
    {
        return Err(invalid("Invalid ELF program headers"));
    }
    for index in 0..count {
        file.seek(SeekFrom::Start(offset + u64::from(index) * 56))?;
        let mut entry = [0; 56];
        file.read_exact(&mut entry)?;
        match u32::from_le_bytes(entry[..4].try_into().unwrap()) {
            3 => return Err(invalid("Helper requires a dynamic ELF interpreter")),
            2 => {
                let dynamic_offset = u64::from_le_bytes(entry[8..16].try_into().unwrap());
                let size = u64::from_le_bytes(entry[32..40].try_into().unwrap());
                if size > 65536
                    || size % 16 != 0
                    || dynamic_offset
                        .checked_add(size)
                        .is_none_or(|end| end > metadata.len())
                {
                    return Err(invalid("Invalid ELF dynamic metadata"));
                }
                file.seek(SeekFrom::Start(dynamic_offset))?;
                for _ in 0..size / 16 {
                    let mut tag = [0; 16];
                    file.read_exact(&mut tag)?;
                    match u64::from_le_bytes(tag[..8].try_into().unwrap()) {
                        0 => break,
                        1 => return Err(invalid("Helper requires shared libraries")),
                        _ => {}
                    }
                }
            }
            _ => {}
        }
    }
    Ok(machine)
}

/// Internal bootstrap entry. Remove only this process's private executable
/// and now-empty directory before acknowledging readiness or accepting RPCs.
pub fn serve_ephemeral_files(directory: &Path) -> io::Result<()> {
    let executable = std::env::current_exe()?;
    let directory = directory.canonicalize()?;
    if executable.file_name() != Some(std::ffi::OsStr::new("host"))
        || executable.parent() != Some(directory.as_path())
        || !directory
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with("aether-files."))
    {
        return Err(invalid("Invalid ephemeral Files directory"));
    }
    let metadata = fs::symlink_metadata(&directory)?;
    let binary = fs::symlink_metadata(&executable)?;
    let running = fs::metadata("/proc/self/exe")?;
    if !metadata.is_dir()
        || metadata.mode() & 0o077 != 0
        || metadata.uid() != unsafe { libc::geteuid() }
        || !binary.is_file()
        || binary.dev() != running.dev()
        || binary.ino() != running.ino()
    {
        return Err(invalid("Ephemeral Files identity changed"));
    }
    fs::remove_file(executable)?;
    fs::remove_dir(directory)?;
    let mut output = io::stdout().lock();
    output.write_all(READY)?;
    output.flush()?;
    crate::remote_files::serve(io::stdin().lock(), output)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn invalid_container_and_dynamic_helper_never_start_docker() {
        for container in ["", "-x", "name;id", "name space", "../name"] {
            assert!(Endpoint::docker_files(container, Path::new("/bin/sh")).is_err());
        }
        let mut dynamic = File::open("/bin/sh").unwrap();
        assert!(static_elf_machine(&mut dynamic).is_err());
    }
    #[test]
    fn malformed_elf_headers_fail_before_deployment() {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(&[0; 64]).unwrap();
        file.seek(SeekFrom::Start(0)).unwrap();
        assert!(static_elf_machine(&mut file).is_err());
    }
}
