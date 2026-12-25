#![cfg(target_os = "linux")]
//! Opt-in smoke test of the real Antigravity 1.6 login picker. No account,
//! browser, external network, or stored conversation is needed.
use jterm_protocol::terminal::Screen;
use std::{
    env,
    ffi::OsString,
    fs::File,
    os::fd::AsFd,
    path::Path,
    process::Command,
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::live::{KeyEvent, KeyPhase, LiveBridge};

#[test]
#[ignore = "requires bubblewrap, user namespaces and AGY_TEST_BIN pointing to agy 1.6.4"]
fn agy_offline_keyboard_and_resize() {
    // Put the bridge and its PTY child together in a private namespace. The
    // CLI must be the actual foreground process observed by the bridge.
    let test = env::current_exe().unwrap();
    if test != Path::new("/test") {
        let agy = env::var_os("AGY_TEST_BIN").expect("set AGY_TEST_BIN to the agy executable");
        let status = Command::new("bwrap")
            .args([
                "--unshare-user",
                "--unshare-net",
                "--unshare-pid",
                "--die-with-parent",
            ])
            .args(["--ro-bind", "/usr", "/usr", "--symlink", "usr/bin", "/bin"])
            .args([
                "--symlink",
                "usr/lib",
                "/lib",
                "--symlink",
                "usr/lib64",
                "/lib64",
            ])
            .args(["--proc", "/proc", "--dev", "/dev", "--tmpfs", "/tmp"])
            .args([
                "--dir",
                "/home/agent/project 目录",
                "--chdir",
                "/home/agent/project 目录",
            ])
            .arg("--ro-bind")
            .arg(agy)
            .arg("/opt/bin/agy")
            .arg("--ro-bind")
            .arg(test)
            .arg("/test")
            .args([
                "--clearenv",
                "--setenv",
                "HOME",
                "/home/agent",
                "--setenv",
                "USER",
                "agent",
            ])
            .args([
                "--setenv",
                "BROWSER",
                "/bin/false",
                "--setenv",
                "LANG",
                "C.UTF-8",
            ])
            .args([
                "--setenv",
                "PATH",
                "/opt/bin:/usr/bin:/bin",
                "--setenv",
                "TERM",
                "xterm-256color",
            ])
            .args([
                "--",
                "/test",
                "--ignored",
                "--exact",
                "agy_offline_keyboard_and_resize",
            ])
            .status()
            .unwrap();
        assert!(status.success(), "isolated agy probe failed: {status}");
        return;
    }
    for args in [
        &["--continue"][..],
        &[
            "--no-server",
            "--resume=00000000-0000-0000-0000-000000000000",
        ],
        &["agentview", "--needs-you=true"],
    ] {
        probe(args);
    }
}

fn probe(args: &[&str]) {
    let mut bridge = LiveBridge::local_desktop_after(0);
    bridge.enable_agy_history();
    let cwd = File::open(".").unwrap();
    let argv: Vec<OsString> = std::iter::once("/opt/bin/agy")
        .chain(args.iter().copied())
        .map(Into::into)
        .collect();
    let epoch = bridge
        .open_pinned_desktop_command(32, 110, &argv, cwd.as_fd(), None, "test")
        .unwrap();
    let wait = |bridge: &mut LiveBridge, screen, rows, cols, needle: &str| {
        let deadline = Instant::now() + Duration::from_secs(8);
        while Instant::now() < deadline {
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                bridge.acknowledge(epoch, frame.revision).unwrap();
                assert!(!bridge.inline_agy_history(epoch).unwrap());
                if frame.screen == Some(screen)
                    && frame.rows.len() == rows
                    && frame.cols == cols
                    && frame.rows.iter().any(|line| {
                        line.iter()
                            .map(|cell| cell.text.as_str())
                            .collect::<String>()
                            .contains(needle)
                    })
                {
                    return;
                }
            }
            std::thread::sleep(Duration::from_millis(12));
        }
        panic!("agy {args:?} missing {needle:?} on {screen:?} at {cols}x{rows}");
    };
    let key = |bridge: &mut LiveBridge, name: &str, code: &str, ctrl| {
        let mut event = KeyEvent {
            phase: KeyPhase::Press,
            name: name.into(),
            code: code.into(),
            shift: false,
            alt: false,
            ctrl,
            super_key: false,
            caps_lock: false,
            num_lock: false,
            focus_generation: 1,
            text: None,
            native_time: None,
        };
        if bridge.key_event(epoch, &event, None).unwrap() {
            event.phase = KeyPhase::Release;
            bridge.key_event(epoch, &event, None).unwrap();
        }
    };
    wait(&mut bridge, Screen::Alternate, 32, 110, "> 1.");
    key(&mut bridge, "ArrowDown", "ArrowDown", false);
    wait(&mut bridge, Screen::Alternate, 32, 110, "> 2.");
    for (rows, cols) in [(20, 57), (15, 32), (45, 130), (24, 80)] {
        bridge.resize(epoch, rows, cols).unwrap();
        wait(&mut bridge, Screen::Alternate, rows, cols, "> 2.");
    }
    key(&mut bridge, "ArrowUp", "ArrowUp", false);
    wait(&mut bridge, Screen::Alternate, 24, 80, "> 1.");
    key(&mut bridge, "c", "KeyC", true);
    wait(&mut bridge, Screen::Alternate, 24, 80, "ctrl+c");
    key(&mut bridge, "c", "KeyC", true);
    wait(&mut bridge, Screen::Primary, 24, 80, "");
    let owner = bridge.attachment(epoch).unwrap();
    assert!(bridge.close_guarded(&owner, true).unwrap().closed);
}
