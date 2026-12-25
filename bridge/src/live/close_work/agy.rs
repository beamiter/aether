//! Main-screen paging for a local Antigravity conversation. Only a boolean
//! leaves the PTY owner. No command text, prompt, or path goes to the WebView.
use super::{agy_cli, read, stat, LiveBridge};
use std::fs;

fn inline_args(argv: &[u8]) -> bool {
    let Some(args) = std::str::from_utf8(argv)
        .ok()
        .and_then(|text| text.strip_suffix('\0'))
    else {
        return false;
    };
    let mut args = args.split('\0');
    args.next().is_some_and(|name| !name.is_empty())
        && agy_cli::mode(args) == Some(agy_cli::Mode::Inline)
}

fn foreground(child: i32, start: u64) -> Option<bool> {
    let shell = stat(child).ok()?;
    let group = shell.foreground;
    if shell.start != start || shell.session != child || shell.tty <= 0 || group <= 1 {
        return None;
    }
    let exe = format!("/proc/{group}/exe");
    let binary = fs::read_link(&exe).ok()?;
    if binary.file_name()? != "agy" {
        return None;
    }
    let leader = stat(group).ok()?;
    if leader.session != child
        || leader.group != group
        || leader.foreground != group
        || leader.tty != shell.tty
        || !matches!(leader.state, 'R' | 'S' | 'D')
        || !inline_args(&read(format!("/proc/{group}/cmdline"), 16 * 1024).ok()?)
    {
        return None;
    }
    // A child may exec, exit, or hand the terminal back while being observed.
    let current = stat(child).ok()?;
    Some(
        current.start == start
            && current.foreground == group
            && stat(group).ok()?.start == leader.start
            && fs::read_link(exe).ok()? == binary,
    )
}

impl LiveBridge {
    pub fn enable_agy_history(&mut self) {
        self.agy_history = self.local_desktop;
    }

    pub fn inline_agy_history(&self, epoch: u32) -> Result<bool, String> {
        self.check(epoch)?;
        let session = self.session.as_ref().unwrap();
        let terminal = session.terminal();
        if !self.agy_history
            || !self.input_attached
            || session.is_exited()
            || terminal.alternate_screen_active()
            || terminal.publication_held()
            || terminal.history_rows() == 0
            || terminal.mouse_report_profile().is_some()
        {
            return Ok(false);
        }
        Ok(self
            .close_pid
            .zip(self.close_start)
            .is_some_and(|(pid, start)| {
                session.child_pid() == Some(pid) && foreground(pid, start) == Some(true)
            }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn argv_requires_complete_interactive_launch() {
        assert!(inline_args(b"/opt/my cli/agy\0-i\0hello; --print\0"));
        assert!(inline_args(b"agy\0-resume=abc\0"));
        assert!(!inline_args(b"agy\0--continue\0--print=task\0"));
        assert!(!inline_args(b"agy\0agentview\0--needs-you=true\0"));
        assert!(!inline_args(b"agy\0--print=task\0"));
        assert!(!inline_args(b"agy\0--prom"));
        assert!(!inline_args(b"agy\0-i\0bad\xff\0"));
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn live_pty_yields_on_mouse_and_alternate_screen_takeover() {
        use std::{
            os::fd::AsFd,
            time::{Duration, Instant},
        };

        let directory = tempfile::tempdir().unwrap();
        // A local echo client provides a real foreground process and PTY,
        // with no agent installation, account, or network access.
        let program = directory.path().join("agy");
        fs::copy("/bin/cat", &program).unwrap();
        let mut bridge = LiveBridge::local_desktop_after(4);
        let cwd = fs::File::open(directory.path()).unwrap();
        bridge.enable_agy_history();
        let epoch = bridge
            .open_pinned_desktop_command(
                8,
                40,
                &[program.into_os_string()],
                cwd.as_fd(),
                None,
                "test",
            )
            .unwrap();
        assert_eq!(epoch, 5);
        assert!(!bridge.inline_agy_history(epoch).unwrap());
        assert!(bridge.inline_agy_history(epoch + 1).is_err());
        for (bytes, enabled) in [
            ("line\n".repeat(12), true),
            ("\x1b[?1000h\n".into(), false),
            ("\x1b[?1000l\n".into(), true),
            ("\x1b[?1049h\n".into(), false),
            ("\x1b[?1049l\n".into(), true),
        ] {
            bridge
                .session
                .as_mut()
                .unwrap()
                .write(bytes.as_bytes())
                .unwrap();
            let deadline = Instant::now() + Duration::from_secs(3);
            loop {
                if let Some(frame) = bridge.poll(epoch).unwrap() {
                    bridge.acknowledge(epoch, frame.revision).unwrap();
                }
                if bridge.inline_agy_history(epoch).unwrap() == enabled {
                    break;
                }
                assert!(Instant::now() < deadline, "did not handle {bytes:?}");
                std::thread::sleep(Duration::from_millis(5));
            }
            assert!(!bridge.inline_codex_history(epoch).unwrap());
        }
        let owner = bridge.attachment(epoch).unwrap();
        assert!(bridge.close_guarded(&owner, true).unwrap().closed);
    }
}
