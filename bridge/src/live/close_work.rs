//! Bounded kernel evidence for close confirmation. Terminal text cannot mark
//! an explicit command or an exec-replaced shell as idle.
use super::*;
mod agy;
mod agy_cli;
#[cfg(target_os = "linux")]
mod running;
use std::{
    fs::{self, File},
    io::{self, Read},
    os::unix::fs::MetadataExt,
    path::PathBuf,
    time::{Duration, Instant},
};

pub const VERSION: u8 = 1;
/// An interrupt target in the current local PTY. The program is the
/// foreground group leader's executable basename, never its arguments.
#[derive(Clone, PartialEq, Eq, serde::Serialize)]
pub struct RunningCommand {
    token: String,
    program: String,
    started_at_ms: u64,
}

#[cfg(not(target_os = "linux"))]
impl LiveBridge {
    pub fn running_command(&self, _epoch: u32) -> Option<RunningCommand> {
        None
    }

    pub fn interrupt_running(&mut self, _epoch: u32, _token: &str) -> Result<bool, String> {
        Ok(false)
    }
}

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CloseWork {
    pub owner: Attachment,
    pub requires_confirmation: bool,
    pub reason: String,
    pub description: String,
}
#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CloseOutcome {
    pub closed: bool,
    pub work: CloseWork,
    pub cleanup_pending: bool,
}
#[derive(Default)]
pub(super) enum Profile {
    #[default]
    Unknown,
    Explicit,
    Interactive {
        executable: File,
        #[cfg(target_os = "linux")]
        running: running::Cache,
    },
}
impl Profile {
    fn with_executable(executable: File) -> Self {
        Self::Interactive {
            executable,
            #[cfg(target_os = "linux")]
            running: Default::default(),
        }
    }

    pub(super) fn custom_interactive(path: &std::path::Path) -> Self {
        File::open(path).map_or(Self::Unknown, Self::with_executable)
    }
    pub(super) fn interactive(integrated: bool) -> Self {
        let path = if integrated {
            std::env::var_os("PATH").and_then(|path| {
                std::env::split_paths(&path)
                    .map(|dir| dir.join("jsh"))
                    .find(|path| {
                        path.is_file() && fs::metadata(path).is_ok_and(|m| m.mode() & 0o111 != 0)
                    })
            })
        } else {
            Some(PathBuf::from("/bin/sh"))
        };
        path.and_then(|path| File::open(path).ok())
            .map_or(Self::Unknown, Self::with_executable)
    }
}
#[derive(Clone, Debug, PartialEq, Eq)]
struct Stat {
    state: char,
    group: i32,
    session: i32,
    tty: i64,
    foreground: i32,
    start: u64,
}
fn read(path: impl AsRef<std::path::Path>, limit: usize) -> io::Result<Vec<u8>> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::other("process metadata exceeds bound"));
    }
    Ok(bytes)
}
pub(super) fn start_tick(pid: i32) -> Option<u64> {
    stat(pid).ok().map(|value| value.start)
}
fn stat(pid: i32) -> io::Result<Stat> {
    let bytes = read(format!("/proc/{pid}/stat"), 16384)?;
    let text = std::str::from_utf8(&bytes).map_err(io::Error::other)?;
    parse_stat(text).ok_or_else(|| io::Error::other("invalid process metadata"))
}
fn parse_stat(text: &str) -> Option<Stat> {
    let fields: Vec<_> = text
        .get(text.rfind(')')? + 1..)?
        .split_whitespace()
        .collect();
    Some(Stat {
        state: fields.first()?.chars().next()?,
        group: fields.get(2)?.parse().ok()?,
        session: fields.get(3)?.parse().ok()?,
        tty: fields.get(4)?.parse().ok()?,
        foreground: fields.get(5)?.parse().ok()?,
        start: fields.get(19)?.parse().ok()?,
    })
}
// A /proc entry can disappear before open (ENOENT) or between open and
// read (ESRCH). Only the initial enumeration can skip such entries. Once
// we have identified a session member, its identity checks must still fail
// if the process disappears or changes.
fn vanished_during_scan(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::NotFound || error.raw_os_error() == Some(libc::ESRCH)
}

// Inspecting every unrelated process's stat file can exhaust the close
// deadline on busy hosts. Only a successful negative lookup can skip it.
// Always inspect prospective members, including when getsid is unavailable.
fn session_member(other: i32, session: i32) -> io::Result<Option<Stat>> {
    // SAFETY: getsid takes only the numeric PID read from /proc.
    let sid = unsafe { libc::getsid(other) };
    if sid > 0 && sid != session {
        return Ok(None);
    }
    match stat(other) {
        Ok(value) if value.session == session && !matches!(value.state, 'Z' | 'X' | 'x') => {
            Ok(Some(value))
        }
        Ok(_) => Ok(None),
        Err(error) if vanished_during_scan(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

fn attached_processes(pid: i32) -> Result<bool, ()> {
    let until = Instant::now() + Duration::from_millis(100);
    let entries = match fs::read_dir("/proc") {
        Ok(entries) => entries,
        Err(_) => return Err(()),
    };
    let mut count = 0;
    for entry in entries {
        count += 1;
        if count > 32768 || Instant::now() > until {
            return Err(());
        }
        let Ok(entry) = entry else {
            return Err(());
        };
        let Some(other) = entry
            .file_name()
            .to_str()
            .and_then(|value| value.parse::<i32>().ok())
        else {
            continue;
        };
        if other == pid {
            continue;
        }
        if session_member(other, pid).map_err(|_| ())?.is_some() {
            return Ok(true);
        }
    }
    Ok(false)
}
impl LiveBridge {
    /// Native close approval evidence. This is an opaque, bounded snapshot of
    /// the owned PTY's process identities, never authority supplied by output.
    pub fn close_work_identity(&self, owner: &Attachment) -> Result<String, String> {
        use sha2::{Digest, Sha256};
        self.validate_attachment(owner)?;
        let pid = self
            .close_pid
            .ok_or("Cannot identify the terminal process.")?;
        let until = Instant::now() + Duration::from_millis(200);
        let mut identities = Vec::new();
        for (count, entry) in fs::read_dir("/proc")
            .map_err(|error| error.to_string())?
            .enumerate()
        {
            if count >= 32768 || Instant::now() > until {
                return Err("Terminal process inspection exceeded its budget.".into());
            }
            let entry = entry.map_err(|error| error.to_string())?;
            let Some(other) = entry
                .file_name()
                .to_str()
                .and_then(|name| name.parse::<i32>().ok())
            else {
                continue;
            };
            let Some(before) = session_member(other, pid).map_err(|error| error.to_string())?
            else {
                continue;
            };
            if identities.len() >= 256 {
                return Err("Too many attached processes to prepare a close.".into());
            }
            let executable =
                fs::metadata(format!("/proc/{other}/exe")).map_err(|error| error.to_string())?;
            let argv =
                read(format!("/proc/{other}/cmdline"), 65536).map_err(|error| error.to_string())?;
            let after = stat(other).map_err(|error| error.to_string())?;
            if before.start != after.start
                || before.group != after.group
                || before.session != after.session
                || before.foreground != after.foreground
            {
                return Err("Terminal processes changed during close inspection.".into());
            }
            if other == pid && self.close_start != Some(before.start) {
                return Err("Terminal process identity changed.".into());
            }
            let mut identity = Sha256::new();
            identity.update(other.to_ne_bytes());
            identity.update(before.start.to_ne_bytes());
            identity.update(before.group.to_ne_bytes());
            identity.update(before.session.to_ne_bytes());
            identity.update(before.foreground.to_ne_bytes());
            identity.update(executable.dev().to_ne_bytes());
            identity.update(executable.ino().to_ne_bytes());
            identity.update(argv);
            identities.push((other, identity.finalize()));
        }
        identities.sort_unstable_by_key(|(pid, _)| *pid);
        if !identities.iter().any(|(other, _)| *other == pid)
            && !self
                .session
                .as_ref()
                .is_some_and(|session| session.is_exited())
        {
            return Err("The terminal process disappeared during close inspection.".into());
        }
        let mut digest = Sha256::new();
        digest.update(b"Aether local close scope v1");
        digest.update(owner.session.as_bytes());
        digest.update(owner.epoch.to_ne_bytes());
        digest.update(owner.generation.to_ne_bytes());
        digest.update(pid.to_ne_bytes());
        digest.update(self.close_start.unwrap_or_default().to_ne_bytes());
        for (_, identity) in identities {
            digest.update(identity);
        }
        Ok(format!("{:x}", digest.finalize()))
    }
    pub fn close_work(&self, owner: &Attachment) -> Result<CloseWork, String> {
        self.validate_attachment(owner)?;
        let reason = self.classify_close_work();
        let (code, description) = match reason {
            None => ("idle", "The interactive shell is idle."),
            Some("exited") => ("exited", "The terminal process has exited."),
            Some("explicit") => (
                "explicit_command",
                "An explicitly launched command is still running.",
            ),
            Some("foreground") => ("foreground_job", "A foreground process is still running."),
            Some("background") => (
                "attached_job",
                "Another process remains attached to this shell session.",
            ),
            Some("replaced") => (
                "replaced_shell",
                "The interactive shell was replaced by another program.",
            ),
            Some("input") => (
                "pending_input",
                "The terminal has pending or unverified command input.",
            ),
            _ => (
                "unknown",
                "Cannot verify whether terminal work is still running.",
            ),
        };
        Ok(CloseWork {
            owner: owner.clone(),
            requires_confirmation: !matches!(code, "idle" | "exited"),
            reason: code.into(),
            description: description.into(),
        })
    }
    fn classify_close_work(&self) -> Option<&'static str> {
        let Some(session) = self.session.as_ref() else {
            return Some("unknown");
        };
        let Some(pid) = self.close_pid else {
            return Some("unknown");
        };
        if session.is_exited() {
            return match attached_processes(pid) {
                Ok(true) => Some("background"),
                Ok(false) => Some("exited"),
                Err(()) => Some("unknown"),
            };
        }
        let first = match stat(pid) {
            Ok(value) => value,
            Err(_) => return Some("unknown"),
        };
        if matches!(first.state, 'Z' | 'X' | 'x') {
            return match attached_processes(pid) {
                Ok(true) => Some("background"),
                Ok(false) => Some("exited"),
                Err(()) => Some("unknown"),
            };
        }
        if self.close_start != Some(first.start) {
            return Some("unknown");
        }
        if matches!(self.close_profile, Profile::Explicit) {
            return Some("explicit");
        }
        if first.foreground <= 0 || first.tty == 0 || first.group != pid || first.session != pid {
            return Some("unknown");
        }
        if first.foreground != pid {
            return Some("foreground");
        }
        if first.state != 'S' {
            return Some("unknown");
        }

        let Profile::Interactive { executable, .. } = &self.close_profile else {
            return Some("unknown");
        };
        let same_program = || -> io::Result<bool> {
            let expected = executable.metadata()?;
            let actual = fs::metadata(format!("/proc/{pid}/exe"))?;
            let argv = read(format!("/proc/{pid}/cmdline"), 65536)?;
            let args: Vec<_> = argv
                .split(|b| *b == 0)
                .filter(|arg| !arg.is_empty())
                .collect();
            Ok(expected.dev() == actual.dev()
                && expected.ino() == actual.ino()
                && args.len() == 2
                && args[1] == b"-i")
        };
        match same_program() {
            Ok(true) => {}
            Ok(false) => return Some("replaced"),
            Err(_) => return Some("unknown"),
        }
        if !session.input_idle()
            || (session.terminal().completed_command_blocks().is_some()
                && !session.terminal().command_prompt_ready())
            || session.terminal().command_running()
            || session.terminal().alternate_screen_active()
        {
            return Some("input");
        }
        match attached_processes(pid) {
            Ok(true) => return Some("background"),
            Err(()) => return Some("unknown"),
            Ok(false) => {}
        }
        if stat(pid).ok().as_ref() != Some(&first) || same_program().ok() != Some(true) {
            return Some("unknown");
        }
        if self.close_touched && session.terminal().completed_command_blocks().is_none() {
            return Some("input");
        }
        None
    }
    pub fn close_guarded(
        &mut self,
        owner: &Attachment,
        confirmed: bool,
    ) -> Result<CloseOutcome, String> {
        let work = self.close_work(owner)?;
        if work.requires_confirmation && !confirmed {
            return Ok(CloseOutcome {
                closed: false,
                work,
                cleanup_pending: false,
            });
        }
        let status = self.close(owner.epoch)?;
        Ok(CloseOutcome {
            closed: true,
            work,
            cleanup_pending: status.cleanup_pending,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn process_scan_only_skips_vanished_entries() {
        for errno in [libc::ENOENT, libc::ESRCH] {
            assert!(vanished_during_scan(&io::Error::from_raw_os_error(errno)));
        }
        for errno in [libc::EACCES, libc::EPERM, libc::EIO] {
            assert!(!vanished_during_scan(&io::Error::from_raw_os_error(errno)));
        }
        assert!(!vanished_during_scan(&io::Error::other(
            "invalid process metadata"
        )));
    }

    #[test]
    fn close_scan_keeps_live_session_members_and_skips_unrelated_processes() {
        let pid = std::process::id() as i32;
        let current = stat(pid).unwrap();
        let member = session_member(pid, current.session).unwrap().unwrap();
        assert_eq!(member.start, current.start);
        assert_eq!(member.session, current.session);
        assert!(session_member(pid, current.session + 1).unwrap().is_none());
    }

    #[test]
    fn proc_parser_binds_start_tick_and_ignores_parentheses_in_comm() {
        let mut fields = vec!["S", "1", "99", "99", "42", "99"];
        fields.extend(std::iter::repeat_n("0", 13));
        fields.push("12345");
        let parsed = parse_stat(&format!("99 (name ) with spaces) {}", fields.join(" "))).unwrap();
        assert_eq!(parsed.start, 12345);
        assert_eq!(parsed.foreground, 99);
        assert_eq!(parsed.tty, 42);
        assert!(parse_stat("invalid").is_none());
    }
    #[test]
    fn observed_jsh_idle_prompt_preserves_unconfirmed_fast_path() {
        if !matches!(Profile::interactive(true), Profile::Interactive { .. }) {
            return;
        }
        let mut bridge = LiveBridge::local_desktop();
        bridge
            .open_desktop_shell(24, 80, true, None, "test")
            .unwrap();
        let owner = bridge.attachment(1).unwrap();
        let until = Instant::now() + Duration::from_secs(10);
        loop {
            bridge.pump_attached_io(owner.epoch).unwrap();
            let work = bridge.close_work(&owner).unwrap();
            if !work.requires_confirmation {
                break;
            }
            assert!(
                Instant::now() < until,
                "{} idle={} running={} alt={} prompt={} blocks={}",
                work.description,
                bridge.session.as_ref().unwrap().input_idle(),
                bridge
                    .session
                    .as_ref()
                    .unwrap()
                    .terminal()
                    .command_running(),
                bridge
                    .session
                    .as_ref()
                    .unwrap()
                    .terminal()
                    .alternate_screen_active(),
                bridge
                    .session
                    .as_ref()
                    .unwrap()
                    .terminal()
                    .command_prompt_ready(),
                bridge
                    .session
                    .as_ref()
                    .unwrap()
                    .terminal()
                    .completed_command_blocks()
                    .is_some()
            );
            std::thread::sleep(Duration::from_millis(5));
        }
        assert!(bridge.close_guarded(&owner, false).unwrap().closed);
    }
    #[test]
    fn exited_root_does_not_hide_a_surviving_redirected_session_job() {
        let directory = tempfile::tempdir().unwrap();
        let marker = directory.path().join("background");
        let mut bridge = LiveBridge::local_desktop();
        bridge
            .open_desktop_command(
                8,
                20,
                &[
                    "/bin/sh".into(),
                    "-c".into(),
                    // The core intentionally kills the exited root's process group.
                    // A survivor must use another group in that same PTY session.
                    "read -r release || exit 1; set -m; (trap '' HUP; printf ready > \"$1.ready\"; exec sleep 30) </dev/null >/dev/null 2>&1 & child=$!; while [ ! -e \"$1.ready\" ]; do sleep 0.01; done; printf '%s' \"$child\" > \"$1\"; exit 0"
                        .into(),
                    "close-work".into(),
                    marker.clone().into_os_string(),
                ],
                directory.path(),
                None,
                "test",
            )
            .unwrap();
        let owner = bridge.attachment(1).unwrap();
        // Keep the root alive until the bridge has recorded its session ID.
        let session_id = bridge.close_pid.expect("live session leader");
        let session = bridge.session.as_mut().unwrap();
        assert_eq!(session.write(b"release\n").unwrap(), b"release\n".len());
        let until = Instant::now() + Duration::from_secs(5);
        while !bridge.session.as_ref().unwrap().is_exited() {
            bridge.pump_attached_io(owner.epoch).unwrap();
            assert!(Instant::now() < until);
            std::thread::sleep(Duration::from_millis(2));
        }
        let background = fs::read_to_string(marker).unwrap().parse::<i32>().unwrap();
        struct Background(i32);
        impl Drop for Background {
            fn drop(&mut self) {
                // Reap the synthetic survivor even if an assertion fails.
                unsafe { libc::kill(self.0, libc::SIGKILL) };
            }
        }
        let _cleanup = Background(background);
        let survivor = stat(background).expect("fixture job must survive the exited root");
        assert!(!matches!(survivor.state, 'Z' | 'X' | 'x'));
        assert_eq!(survivor.session, session_id);
        assert_ne!(survivor.group, survivor.session);
        let work = bridge.close_work(&owner).unwrap();
        assert!(work.requires_confirmation, "{work:?}");
        assert_eq!(work.reason, "attached_job");
        assert!(!bridge.close_guarded(&owner, false).unwrap().closed);
        bridge.close_guarded(&owner, true).unwrap();
    }
    #[test]
    fn explicit_shell_argv_stays_explicit_and_requires_confirmation() {
        let mut bridge = LiveBridge::local_desktop();
        bridge
            .open_desktop_command(
                8,
                20,
                &["/bin/sh".into(), "-c".into(), "sleep 30".into()],
                std::path::Path::new("/tmp"),
                None,
                "test",
            )
            .unwrap();
        let owner = bridge.attachment(1).unwrap();
        assert_eq!(
            bridge.close_work(&owner).unwrap().reason,
            "explicit_command"
        );
        assert!(!bridge.close_guarded(&owner, false).unwrap().closed);
        assert!(bridge.close_guarded(&owner, true).unwrap().closed);
    }
}
