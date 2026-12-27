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

// Resolve a process to at most one selected PTY. A failed getsid lookup
// still requires stat, and a candidate's actual session comes from stat.
fn session_member(other: i32, sessions: &[i32]) -> io::Result<Option<(usize, Stat)>> {
    // SAFETY: getsid takes only the numeric PID read from /proc.
    let sid = unsafe { libc::getsid(other) };
    if sid > 0 && !sessions.contains(&sid) {
        return Ok(None);
    }
    match stat(other) {
        Ok(value) if !matches!(value.state, 'Z' | 'X' | 'x') => Ok(sessions
            .iter()
            .position(|&pid| pid == value.session)
            .map(|index| (index, value))),
        Ok(_) => Ok(None),
        Err(error) if vanished_during_scan(&error) => Ok(None),
        Err(error) => Err(error),
    }
}

// Share enumeration only *within* a phase. Nothing survives a call, and
// the two work observations never use the identity pass as their evidence.
fn scan_members(
    sessions: &[i32],
    budget: Duration,
    mut visit: impl FnMut(usize, i32, Stat) -> Result<bool, String>,
) -> Result<(), String> {
    if sessions.is_empty() {
        return Ok(());
    }
    let until = Instant::now() + budget;
    for (count, entry) in fs::read_dir("/proc")
        .map_err(|e| e.to_string())?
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
        if let Some((index, member)) = session_member(other, sessions).map_err(|e| e.to_string())? {
            if visit(index, other, member)? {
                break;
            }
        }
    }
    Ok(())
}

enum WorkProbe {
    Known(&'static str),
    Exited(i32),
    Interactive(i32, Stat),
}

impl WorkProbe {
    fn session(&self) -> Option<i32> {
        match self {
            Self::Known(_) => None,
            Self::Exited(pid) | Self::Interactive(pid, _) => Some(*pid),
        }
    }
}

type Target<'a> = (&'a LiveBridge, &'a Attachment);
type Member = (i32, [u8; 32]);

fn observe_work(targets: &[Target<'_>]) -> Vec<CloseWork> {
    let probes: Vec<_> = targets
        .iter()
        .map(|(bridge, _)| bridge.probe_work())
        .collect();
    let sessions: Vec<_> = probes.iter().filter_map(WorkProbe::session).collect();
    let mut attached = Vec::with_capacity(sessions.len());
    let complete = scan_members(&sessions, Duration::from_millis(100), |index, other, _| {
        let sid = sessions[index];
        if other != sid && !attached.contains(&sid) {
            attached.push(sid);
        }
        Ok(attached.len() == sessions.len())
    })
    .is_ok();
    targets
        .iter()
        .zip(probes)
        .map(|(&(bridge, owner), probe)| {
            let reason = match probe {
                WorkProbe::Known(reason) => Some(reason),
                WorkProbe::Exited(pid) | WorkProbe::Interactive(pid, _)
                    if attached.contains(&pid) =>
                {
                    Some("background")
                }
                _ if !complete => Some("unknown"),
                WorkProbe::Exited(_) => Some("exited"),
                WorkProbe::Interactive(pid, first) => bridge.verify_idle(pid, first),
            };
            CloseWork::from_reason(owner, reason)
        })
        .collect()
}

fn work_identities(targets: &[Target<'_>]) -> Result<Vec<String>, String> {
    use sha2::{Digest, Sha256};
    let mut sessions = Vec::with_capacity(targets.len());
    for &(bridge, owner) in targets {
        bridge.validate_attachment(owner)?;
        let pid = bridge
            .close_pid
            .ok_or("Cannot identify the terminal process.")?;
        if sessions.contains(&pid) {
            return Err("Duplicate terminal process in close inspection.".into());
        }
        sessions.push(pid);
    }
    let mut all = vec![Vec::<Member>::new(); targets.len()];
    scan_members(
        &sessions,
        Duration::from_millis(200),
        |index, other, before| {
            let identities = &mut all[index];
            let pid = sessions[index];
            let (bridge, _) = targets[index];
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
            if other == pid && bridge.close_start != Some(before.start) {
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
            identities.push((other, identity.finalize().into()));

            Ok(false)
        },
    )?;
    targets
        .iter()
        .zip(sessions)
        .zip(all)
        .map(|((&(bridge, owner), pid), mut identities)| {
            identities.sort_unstable_by_key(|(pid, _)| *pid);
            if !identities.iter().any(|(other, _)| *other == pid)
                && !bridge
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
            digest.update(bridge.close_start.unwrap_or_default().to_ne_bytes());
            for (_, identity) in identities {
                digest.update(identity);
            }
            Ok(format!("{:x}", digest.finalize()))
        })
        .collect()
}

impl CloseWork {
    fn from_reason(owner: &Attachment, reason: Option<&'static str>) -> Self {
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
        Self {
            owner: owner.clone(),
            requires_confirmation: !matches!(code, "idle" | "exited"),
            reason: code.into(),
            description: description.into(),
        }
    }
}

impl LiveBridge {
    /// Inspect one group in caller order. Recheck the exact attachments
    /// before admission. Never reuse evidence across prepare and commit.
    pub fn inspect_close_batch(
        targets: &[(&Self, &Attachment)],
    ) -> Result<Vec<(CloseWork, String)>, String> {
        if targets.is_empty() || targets.len() > 8 {
            return Err("Select between one and eight local terminals.".into());
        }
        for &(bridge, owner) in targets {
            bridge.validate_attachment(owner)?;
        }
        let before = observe_work(targets);
        let identities = work_identities(targets)?;
        let after = observe_work(targets);
        if before.iter().zip(&after).any(|(a, b)| {
            a.reason != b.reason || a.requires_confirmation != b.requires_confirmation
        }) {
            return Err("Terminal activity changed during close inspection. Prepare again.".into());
        }
        Ok(after.into_iter().zip(identities).collect())
    }

    pub fn close_work_identity(&self, owner: &Attachment) -> Result<String, String> {
        Ok(work_identities(&[(self, owner)])?.remove(0))
    }
    pub fn close_work(&self, owner: &Attachment) -> Result<CloseWork, String> {
        self.validate_attachment(owner)?;
        Ok(observe_work(&[(self, owner)]).remove(0))
    }
    fn probe_work(&self) -> WorkProbe {
        let Some(session) = self.session.as_ref() else {
            return WorkProbe::Known("unknown");
        };
        let Some(pid) = self.close_pid else {
            return WorkProbe::Known("unknown");
        };
        if session.is_exited() {
            return WorkProbe::Exited(pid);
        }
        let first = match stat(pid) {
            Ok(value) => value,
            Err(_) => return WorkProbe::Known("unknown"),
        };
        if matches!(first.state, 'Z' | 'X' | 'x') {
            return WorkProbe::Exited(pid);
        }
        if self.close_start != Some(first.start) {
            return WorkProbe::Known("unknown");
        }
        if matches!(self.close_profile, Profile::Explicit) {
            return WorkProbe::Known("explicit");
        }
        if first.foreground <= 0 || first.tty == 0 || first.group != pid || first.session != pid {
            return WorkProbe::Known("unknown");
        }
        if first.foreground != pid {
            return WorkProbe::Known("foreground");
        }
        if first.state != 'S' {
            return WorkProbe::Known("unknown");
        }

        match self.same_program(pid) {
            Ok(true) => {}
            Ok(false) => return WorkProbe::Known("replaced"),
            Err(_) => return WorkProbe::Known("unknown"),
        }
        if !session.input_idle()
            || (session.terminal().completed_command_blocks().is_some()
                && !session.terminal().command_prompt_ready())
            || session.terminal().command_running()
            || session.terminal().alternate_screen_active()
        {
            return WorkProbe::Known("input");
        }

        WorkProbe::Interactive(pid, first)
    }
    fn same_program(&self, pid: i32) -> io::Result<bool> {
        let Profile::Interactive { executable, .. } = &self.close_profile else {
            return Err(io::Error::other("unknown shell executable"));
        };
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
    }
    fn verify_idle(&self, pid: i32, first: Stat) -> Option<&'static str> {
        let Some(session) = self.session.as_ref() else {
            return Some("unknown");
        };
        if stat(pid).ok().as_ref() != Some(&first) || self.same_program(pid).ok() != Some(true) {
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
        let (index, member) = session_member(pid, &[current.session + 1, current.session])
            .unwrap()
            .unwrap();
        assert_eq!(index, 1);
        assert_eq!(member.start, current.start);
        assert_eq!(member.session, current.session);
        assert!(session_member(pid, &[current.session + 1])
            .unwrap()
            .is_none());
    }

    #[test]
    fn empty_and_expired_close_scans_never_report_an_idle_session() {
        assert!(scan_members(&[], Duration::ZERO, |_, _, _| unreachable!()).is_ok());
        assert!(scan_members(&[1], Duration::ZERO, |_, _, _| unreachable!()).is_err());
        assert!(LiveBridge::inspect_close_batch(&[]).is_err());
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
