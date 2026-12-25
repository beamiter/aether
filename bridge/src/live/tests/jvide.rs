use super::*;
use std::path::Path;

fn wait_title(bridge: &mut LiveBridge, epoch: u32, expected: &str) {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        bridge.pump_unpublished().unwrap();
        let title = bridge.reported_title(epoch).unwrap();
        if title == expected {
            return;
        }
        assert!(
            Instant::now() < deadline,
            "expected {expected:?}, got {title:?}"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn desktop_title_offer_and_stack_round_trip_on_both_shell_paths() {
    for custom in [false, true] {
        let mut bridge = LiveBridge::local_desktop();
        let epoch = if custom {
            bridge.open_desktop_custom_shell(12, 100, Path::new("/bin/sh"), None, "test", None)
        } else {
            bridge.open_desktop_shell(12, 100, false, None, "test")
        }
        .unwrap();
        bridge
            .write(
                epoch,
                b"printf '\\033]2;%s %s\\007' \"$TERM_PROGRAM\" \"$JTERM_JVIDE_TUI\"\n",
            )
            .unwrap();
        wait_title(&mut bridge, epoch, "aether title-v1");
        let original = bridge.title_revision(epoch).unwrap();
        assert_ne!(original, 0);
        assert!(bridge.title_revision(epoch + 1).is_err());
        bridge
            .write(
                epoch,
                "printf '\\033[22;2t\\033]2;JVide [+] · 项目.rs\\033\\\\'\n".as_bytes(),
            )
            .unwrap();
        wait_title(&mut bridge, epoch, "JVide [+] · 项目.rs");
        let edited = bridge.title_revision(epoch).unwrap();
        assert_ne!(edited, original);
        bridge.pump_unpublished().unwrap();
        assert_eq!(bridge.title_revision(epoch).unwrap(), edited);
        bridge.write(epoch, b"printf '\\033[23;2t'\n").unwrap();
        wait_title(&mut bridge, epoch, "aether title-v1");
        assert_ne!(bridge.title_revision(epoch).unwrap(), edited);
        bridge.close(epoch).unwrap();
    }
}

#[test]
fn desktop_can_decline_title_integration() {
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_desktop_shell_with_environment(
            12,
            100,
            false,
            None,
            "test",
            None,
            &[("JTERM_JVIDE_TUI".into(), String::new())],
        )
        .unwrap();
    bridge
        .write(
            epoch,
            b"printf '\\033]2;safe:%s\\007' \"$JTERM_JVIDE_TUI\"\n",
        )
        .unwrap();
    wait_title(&mut bridge, epoch, "safe:");
    bridge.close(epoch).unwrap();
}

// Exercises the real PTY, terminal parser and ordered focus writer with a
// separate checkout. Never execute a user's vimrc or edit a project file.
#[test]
#[ignore = "set JVIDE_ROOT to a matching JVide checkout and put Vim 9.1+ on PATH"]
fn desktop_jvide_focus_edit_save_and_return() {
    let root = std::env::var("JVIDE_ROOT").unwrap();
    let home = tempfile::Builder::new().prefix("jvide-").tempdir().unwrap();
    std::fs::write(home.path().join("test.txt"), "one\n").unwrap();
    std::fs::write(
        home.path().join(".vimrc.before"),
        "set t_u7= t_RV= t_RF= t_RB=\n",
    )
    .unwrap();
    let env = [
        ("HOME".into(), home.path().to_str().unwrap().into()),
        ("JVIDE_ROOT".into(), root),
        ("JTERM_VIM9_AUTO_GUI".into(), "0".into()),
        ("VIMRC_SKIP_UPDATE_CHECK".into(), "1".into()),
        ("VIMRC_SKIP_PLUGINS".into(), "1".into()),
    ];
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_desktop_shell_with_environment(24, 100, false, None, "test", None, &env)
        .unwrap();
    bridge
        .write(
            epoch,
            b"printf '\\033]2;project\\007'; \"$JVIDE_ROOT/utils/jvide\" test.txt\n",
        )
        .unwrap();
    wait_title(&mut bridge, epoch, "JVide · test.txt");
    assert!(bridge.focus(epoch, false).unwrap());
    std::fs::write(home.path().join("test.txt"), "changed outside\n").unwrap();
    assert!(bridge.focus(epoch, true).unwrap());
    let deadline = Instant::now() + Duration::from_secs(10);
    while !bridge
        .session
        .as_ref()
        .unwrap()
        .terminal()
        .visible_text()
        .contains("changed outside")
    {
        assert!(
            Instant::now() < deadline,
            "Vim did not refresh the clean buffer"
        );
        bridge.pump_unpublished().unwrap();
        std::thread::sleep(Duration::from_millis(5));
    }
    bridge.write(epoch, b"A!\x1b").unwrap();
    wait_title(&mut bridge, epoch, "JVide [+] · test.txt");
    bridge.write(epoch, b":write\r").unwrap();
    wait_title(&mut bridge, epoch, "JVide · test.txt");
    assert_eq!(
        std::fs::read_to_string(home.path().join("test.txt")).unwrap(),
        "changed outside!\n"
    );
    bridge.write(epoch, b":quit\r").unwrap();
    wait_title(&mut bridge, epoch, "project");
    bridge.close(epoch).unwrap();
}
