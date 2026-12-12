//! Local foreground evidence for a single immediate Ctrl+C. Shell markers
//! select the presentation surface. They cannot identify a foreground job.
use super::{stat, LiveBridge, Profile, RunningCommand, Stat};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    os::{
        fd::AsRawFd,
        unix::fs::{FileTypeExt, MetadataExt, OpenOptionsExt},
    },
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

// Coalesce probes while output streams. A click always samples the kernel
// again, even if the cached display information is only a microsecond old.
#[derive(Default)]
pub(in crate::live) struct Cache(Mutex<Option<Sample>>);

struct Sample {
    scope: Scope,
    at: Instant,
    command: Option<RunningCommand>,
}

#[derive(PartialEq, Eq)]
struct Scope {
    generation: u32,
    completed: u64,
    keyboard: u64,
}

fn program_name(path: &std::path::Path) -> String {
    path.file_name()
        .and_then(|name| name.to_str())
        .filter(|name| {
            (1..=64).contains(&name.len())
                && name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._+-".contains(&c))
        })
        .unwrap_or("Process")
        .to_owned()
}

fn started_at_ms(ticks: u64) -> Option<u64> {
    // /proc stat reports clock ticks since boot, including suspended time.
    // Keep a stable wall clock origin so identical samples compare equal.
    static CLOCK: OnceLock<Option<(u64, u64)>> = OnceLock::new();
    let &(boot_ms, hz) = CLOCK
        .get_or_init(|| {
            let mut uptime = std::mem::MaybeUninit::uninit();
            // SAFETY: clock_gettime initializes the supplied timespec on success.
            if unsafe { libc::clock_gettime(libc::CLOCK_BOOTTIME, uptime.as_mut_ptr()) } != 0 {
                return None;
            }
            let uptime = unsafe { uptime.assume_init() };
            let elapsed = Duration::new(
                uptime.tv_sec.try_into().ok()?,
                uptime.tv_nsec.try_into().ok()?,
            );
            let now = SystemTime::now().duration_since(UNIX_EPOCH).ok()?;
            let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) };
            Some((
                now.checked_sub(elapsed)?.as_millis().try_into().ok()?,
                hz.try_into().ok()?,
            ))
        })
        .as_ref()?;
    boot_ms.checked_add(ticks.checked_mul(1000)?.checked_div(hz)?)
}

fn active(record: &Stat) -> bool {
    matches!(record.state, 'R' | 'S' | 'D')
}

fn same_foreground(pid: i32, shell: &Stat, leader: &Stat) -> bool {
    active(shell)
        && shell.group == pid
        && shell.session == pid
        && shell.tty > 0
        && shell.foreground > 0
        && shell.foreground != pid
        && active(leader)
        && leader.session == pid
        && leader.tty == shell.tty
        && leader.group == shell.foreground
        && leader.foreground == shell.foreground
        && leader.start >= shell.start
}

// Only open a numbered PTY slave, never a process's arbitrary redirected
// stdin. Do not retain a slave descriptor after probing.
fn terminal_slave(pid: i32, tty: i64) -> Option<File> {
    let path = fs::read_link(format!("/proc/{pid}/fd/0")).ok()?;
    let name = path.strip_prefix("/dev/pts").ok()?.to_str()?;
    if name.is_empty() || !name.bytes().all(|c| c.is_ascii_digit()) {
        return None;
    }
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOCTTY | libc::O_NONBLOCK | libc::O_NOFOLLOW)
        .open(path)
        .ok()?;
    let metadata = file.metadata().ok()?;
    if !metadata.file_type().is_char_device() || metadata.rdev() != u64::try_from(tty).ok()? {
        return None;
    }
    Some(file)
}

// Verify that 0x03 is still the interrupt character, not ordinary data for
// a raw-mode application.
fn interrupt_enabled(pid: i32, tty: i64) -> Option<bool> {
    let file = terminal_slave(pid, tty)?;
    let mut modes = std::mem::MaybeUninit::uninit();
    // SAFETY: the descriptor stays open and tcgetattr initializes on success.
    if unsafe { libc::tcgetattr(file.as_raw_fd(), modes.as_mut_ptr()) } != 0 {
        return None;
    }
    let modes = unsafe { modes.assume_init() };
    Some(modes.c_lflag & libc::ISIG != 0 && modes.c_cc[libc::VINTR] == 3)
}

impl LiveBridge {
    fn running_scope(&self, epoch: u32) -> Option<Scope> {
        let session = self.session.as_ref()?;
        let terminal = session.terminal();
        let (flags, keyboard) = terminal.keyboard_report_state();
        if self.epoch != epoch
            || !self.local_desktop
            || !self.input_attached
            || self.journal_session_id.as_ref() != Some(&self.id)
            || session.is_exited()
            || session.write_error().is_some()
            || !terminal.command_running()
            || terminal.alternate_screen_active()
            || flags != 0
        {
            return None;
        }
        Some(Scope {
            generation: self.generation,
            completed: terminal
                .completed_command_blocks()?
                .back()
                .map_or(0, |block| block.sequence),
            keyboard,
        })
    }

    fn probe_foreground(&self, scope: &Scope, executable: &File) -> Option<RunningCommand> {
        let pid = self.session.as_ref()?.child_pid()?;
        let shell = stat(pid).ok()?;
        if self.close_pid != Some(pid)
            || self.close_start != Some(shell.start)
            || shell.foreground <= 0
            || shell.foreground == pid
        {
            return None;
        }
        let expected = executable.metadata().ok()?;
        let actual = fs::metadata(format!("/proc/{pid}/exe")).ok()?;
        let group = shell.foreground;
        let leader = stat(group).ok()?;
        if expected.dev() != actual.dev()
            || expected.ino() != actual.ino()
            || !same_foreground(pid, &shell, &leader)
            || !interrupt_enabled(pid, shell.tty)?
        {
            return None;
        }
        let path = format!("/proc/{group}/exe");
        let binary = fs::metadata(&path).ok()?;
        let program = program_name(&fs::read_link(&path).ok()?);
        let started_at_ms = started_at_ms(leader.start)?;
        let mut digest = Sha256::new();
        digest.update(b"Aether local foreground v1\0");
        digest.update(self.id.as_bytes());
        digest.update(self.epoch.to_be_bytes());
        digest.update(scope.generation.to_be_bytes());
        digest.update(scope.completed.to_be_bytes());
        digest.update(scope.keyboard.to_be_bytes());
        digest.update(pid.to_be_bytes());
        digest.update(shell.start.to_be_bytes());
        digest.update(shell.tty.to_be_bytes());
        digest.update(group.to_be_bytes());
        digest.update(leader.start.to_be_bytes());
        digest.update(binary.dev().to_be_bytes());
        digest.update(binary.ino().to_be_bytes());
        let token = format!("{:x}", digest.finalize());
        // Detect a foreground transition or exit during the probe. Never
        // signal this sampled PID: a Ctrl+C goes only to the owner's PTY.
        let current_binary = fs::metadata(path).ok()?;
        let current = stat(group).ok()?;
        let parent = stat(pid).ok()?;
        (parent.start == shell.start
            && parent.foreground == group
            && parent.tty == shell.tty
            && current.start == leader.start
            && current_binary.dev() == binary.dev()
            && current_binary.ino() == binary.ino()
            && same_foreground(pid, &parent, &current))
        .then_some(RunningCommand {
            token,
            program,
            started_at_ms,
        })
    }

    pub fn running_command(&self, epoch: u32) -> Option<RunningCommand> {
        let scope = self.running_scope(epoch)?;
        let Profile::Interactive {
            executable,
            running,
        } = &self.close_profile
        else {
            return None;
        };
        let mut cache = running.0.lock().ok()?;
        if let Some(sample) = cache.as_ref() {
            if sample.scope == scope && sample.at.elapsed() < Duration::from_millis(200) {
                return sample.command.clone();
            }
        }
        let command = self.probe_foreground(&scope, executable);
        *cache = Some(Sample {
            scope,
            at: Instant::now(),
            command: command.clone(),
        });
        command
    }

    /// The caller holds the local input lease. A true receipt means the PTY
    /// accepted a byte, never that a command completed or even handled it.
    pub fn interrupt_running(&mut self, epoch: u32, token: &str) -> Result<bool, String> {
        self.check(epoch)?;
        if token.len() != 64 || !self.local_input_idle() || !self.has_acknowledged_frame() {
            return Ok(false);
        }
        if self.flight.is_some() {
            self.pump_attached_io(epoch)?;
        } else {
            self.pump_unpublished()?;
        }
        let Some(scope) = self.running_scope(epoch) else {
            return Ok(false);
        };
        let Profile::Interactive { executable, .. } = &self.close_profile else {
            return Ok(false);
        };
        if self
            .probe_foreground(&scope, executable)
            .is_none_or(|target| target.token != token)
        {
            return Ok(false);
        }
        let session = self.session.as_mut().expect("checked foreground PTY");
        if !session.input_idle()
            || session.needs_write_retry()
            || session.needs_immediate_read_retry()
            || session.terminal().publication_held()
            || session.terminal().encode_key("c", false, false, true)? != [3]
        {
            return Ok(false);
        }
        // Session::write tries the owner write immediately. Never enqueue a
        // retry that could reach the next foreground job or a fresh prompt.
        if session.write(&[3])? != 1 {
            return Ok(false);
        }
        self.close_touched = true;
        self.note_command_batch_input(true);
        Ok(true)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{path::Path, process::Command, thread};

    #[test]
    fn only_a_live_distinct_group_on_the_same_tty_and_session_qualifies() {
        let shell = Stat {
            state: 'S',
            group: 10,
            session: 10,
            tty: 135,
            foreground: 12,
            start: 5,
        };
        let job = Stat {
            group: 12,
            start: 6,
            ..shell.clone()
        };
        assert!(same_foreground(10, &shell, &job));
        for other in [
            Stat {
                state: 'Z',
                ..job.clone()
            },
            Stat {
                state: 'T',
                ..job.clone()
            },
            Stat {
                group: 11,
                ..job.clone()
            },
            Stat {
                foreground: 20,
                ..job.clone()
            },
            Stat {
                session: 100,
                ..job.clone()
            },
            Stat {
                tty: 136,
                ..job.clone()
            },
            Stat {
                start: 4,
                ..job.clone()
            },
        ] {
            assert!(!same_foreground(10, &shell, &other));
        }
        let idle = Stat {
            foreground: 10,
            ..shell
        };
        assert!(!same_foreground(10, &idle, &idle));
    }

    #[test]
    fn status_never_exposes_paths_controls_or_unbounded_names() {
        assert_eq!(program_name(Path::new("/private/file-1.0")), "file-1.0");
        for name in ["bad\nname", "a\u{202e}b", "bad name", &"a".repeat(65)] {
            assert_eq!(program_name(Path::new(name)), "Process");
        }
        assert!(started_at_ms(u64::MAX).is_none());
    }

    fn wait<T>(
        bridge: &mut LiveBridge,
        epoch: u32,
        mut ready: impl FnMut(&LiveBridge) -> Option<T>,
    ) -> T {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                bridge.acknowledge(epoch, frame.revision).unwrap();
            }
            if let Some(value) = ready(bridge) {
                return value;
            }
            assert!(Instant::now() < deadline, "timed out waiting for PTY state");
            thread::sleep(Duration::from_millis(5));
        }
    }

    #[test]
    fn interrupt_writes_only_to_the_displayed_real_jsh_foreground() {
        if !matches!(Profile::interactive(true), Profile::Interactive { .. }) {
            return;
        }
        let mut bridge = LiveBridge::local_desktop();
        let home = tempfile::tempdir().unwrap();
        let path = home.path().to_str().unwrap();
        let epoch = bridge
            .open_shell(
                12,
                72,
                true,
                None,
                &[
                    ("HOME", path),
                    ("XDG_CONFIG_HOME", path),
                    ("XDG_DATA_HOME", path),
                    ("XDG_STATE_HOME", path),
                    ("TERM_PROGRAM", "aether"),
                ],
            )
            .unwrap();
        wait(&mut bridge, epoch, |b| {
            b.command_activity(epoch).unwrap().prompt
        });
        assert!(bridge.running_command(epoch).is_none());
        let mut previous = String::new();
        for completed in 1..=2 {
            bridge.text(epoch, "/bin/sleep 20").unwrap();
            bridge.key(epoch, "Enter", false, false, false).unwrap();
            let target = wait(&mut bridge, epoch, |b| {
                b.running_command(epoch)
                    .filter(|target| target.program == "sleep")
            });
            assert_eq!(target.token.len(), 64);
            assert_ne!(target.token, previous);
            let now = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_millis() as u64;
            assert!(target.started_at_ms.abs_diff(now) < 10_000);
            let json = serde_json::to_value(&target).unwrap();
            assert_eq!(json.as_object().unwrap().len(), 3);
            assert_eq!(json["program"], "sleep");
            assert_eq!(json["started_at_ms"], target.started_at_ms);
            assert_eq!(json["token"], target.token);
            assert!(!bridge.interrupt_running(epoch, &previous).unwrap());
            assert!(!bridge.interrupt_running(epoch, &"0".repeat(64)).unwrap());
            assert!(bridge.interrupt_running(epoch + 1, &target.token).is_err());
            if completed == 1 {
                // Change only the terminal's mode. Even a fresh cached target
                // cannot send an ordinary byte to a raw-mode foreground.
                let pid = bridge.close_pid.unwrap();
                let tty = stat(pid).unwrap().tty;
                let mode = |value| {
                    assert!(Command::new("stty")
                        .arg(value)
                        .stdin(terminal_slave(pid, tty).unwrap())
                        .status()
                        .unwrap()
                        .success());
                };
                mode("-isig");
                assert!(!bridge.interrupt_running(epoch, &target.token).unwrap());
                mode("isig");
                bridge.text(epoch, "z").unwrap();
                assert!(!bridge.interrupt_running(epoch, &target.token).unwrap());
                assert!(!bridge.local_input_idle());
                bridge.session.as_mut().unwrap().retire_pending_input();
            }
            assert!(bridge.interrupt_running(epoch, &target.token).unwrap());
            let exit = wait(&mut bridge, epoch, |b| {
                let activity = b.command_activity(epoch).unwrap();
                (activity.prompt.is_some() && activity.newest_completed?.get() == completed)
                    .then_some(activity.newest_exit)
            });
            assert_eq!(exit, Some(130));
            assert!(!bridge.interrupt_running(epoch, &target.token).unwrap());
            previous = target.token;
        }
    }
}
