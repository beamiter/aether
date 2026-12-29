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

// Click the painted control on the requested panel. A title can arrive
// before the status row, and a wide glyph still occupies two wire cells.
fn click_bar(bridge: &mut LiveBridge, epoch: u32, panel: &str, position: &str, button: &str) {
    let deadline = Instant::now() + Duration::from_secs(10);
    let mut target = None;
    let (row, col, view) = loop {
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
            target = frame.rows.iter().enumerate().find_map(|(row, cells)| {
                let text: String = cells
                    .iter()
                    .filter(|cell| cell.width != 0)
                    .map(|cell| cell.text.as_str())
                    .collect();
                if !text.contains(panel) || !text.contains(position) {
                    return None;
                }
                // Use the exact caption, even when its first character
                // occurs earlier on the same line or is a space.
                let start = text.find(button)?;
                let mut offset = 0;
                let col = cells.iter().position(|cell| {
                    if cell.width == 0 {
                        return false;
                    }
                    let hit = offset == start;
                    offset += cell.text.len();
                    hit
                })?;
                Some((row, col))
            });
        }
        if let (Some((row, col)), Some(view)) = (target, bridge.mouse_view(epoch).unwrap()) {
            break (row, col, serde_json::to_value(view).unwrap());
        }
        assert!(
            Instant::now() < deadline,
            "missing clickable {panel} {position} {button}"
        );
        std::thread::sleep(Duration::from_millis(5));
    };
    for kind in ["press", "release"] {
        let report = serde_json::from_value(serde_json::json!({
            "layout": view["layout"], "revision": view["revision"],
            "generation": view["generation"], "row": row, "col": col,
            "kind": kind, "button": "left", "alt": false, "ctrl": false,
        }))
        .unwrap();
        assert!(bridge.mouse(epoch, report).unwrap(), "{kind} on {button}");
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
                b"printf '\\033]2;%s %s %s\\007' \"$TERM_PROGRAM\" \"$JTERM_JVIDE_TUI\" \"$JTERM_JVIDE_BACKGROUND\"\n",
            )
            .unwrap();
        wait_title(&mut bridge, epoch, "aether title-v1 dark");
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
        wait_title(&mut bridge, epoch, "aether title-v1 dark");
        assert_ne!(bridge.title_revision(epoch).unwrap(), edited);
        close_shell_fixture(&mut bridge, epoch);
    }
}

#[test]
fn desktop_shell_background_matches_first_paint_and_respects_opt_out() {
    let light = jterm_engine::colors::TerminalDefaultColors {
        background: (0, 210, 0), // light by the engine's CSI ?997 report
        ..crate::WIRE_COLOR_DEFAULTS
    };
    for custom in [false, true] {
        for decline in [false, true] {
            let mut bridge = LiveBridge::local_desktop();
            bridge.set_color_defaults(Some(light));
            let mut env = vec![("JTERM_JVIDE_BACKGROUND".into(), "dark".into())];
            if decline {
                env.push(("JTERM_JVIDE_TUI".into(), String::new()));
            }
            let epoch = if custom {
                bridge.open_desktop_custom_shell_with_environment(
                    12,
                    100,
                    Path::new("/bin/sh"),
                    None,
                    "test",
                    None,
                    &env,
                )
            } else {
                bridge.open_desktop_shell_with_environment(12, 100, false, None, "test", None, &env)
            }
            .unwrap();
            let frame = bridge.recover_frame(epoch).unwrap();
            assert_eq!(frame.rows[0][0].background, "#00d200");
            write_owned_line(
                &mut bridge,
                epoch,
                b"printf '\\033]2;offer:%s:%s\\007' \"$JTERM_JVIDE_TUI\" \"$JTERM_JVIDE_BACKGROUND\"\n",
            );
            wait_title(
                &mut bridge,
                epoch,
                if decline {
                    "offer::"
                } else {
                    "offer:title-v1:light"
                },
            );
            close_shell_fixture(&mut bridge, epoch);
        }
    }
}

#[test]
fn transport_shell_discards_foreign_desktop_hints() {
    let mut bridge = LiveBridge::default();
    let epoch = bridge
        .open_shell(
            4,
            80,
            false,
            None,
            &[
                ("JTERM_JVIDE_TUI", "title-v1"),
                ("JTERM_JVIDE_BACKGROUND", "light"),
            ],
        )
        .unwrap();
    write_owned_line(
        &mut bridge,
        epoch,
        b"test -z \"$JTERM_JVIDE_TUI$JTERM_JVIDE_BACKGROUND\" || exit 9; exit 0\n",
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while bridge.pump_attached_io(epoch).unwrap() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(bridge.session.as_ref().unwrap().exit_code(), Some(0));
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
        "set t_u7= t_RV= t_RF= t_RB= mousetime=0\n",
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
    bridge.set_color_defaults(Some(jterm_engine::colors::TerminalDefaultColors {
        background: (240, 245, 250),
        ..crate::WIRE_COLOR_DEFAULTS
    }));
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
    bridge.write(epoch, b":vsplit preview.txt\r").unwrap();
    wait_title(&mut bridge, epoch, "JVide [*] · preview.txt");
    bridge.write(epoch, b":close\r").unwrap();
    wait_title(&mut bridge, epoch, "JVide [+] · test.txt");
    bridge
        .write(
            epoch,
            b":call writefile([&background, exists('##KeyInputPre')], 'vim.txt')\r:write\r",
        )
        .unwrap();
    wait_title(&mut bridge, epoch, "JVide · test.txt");
    let probe = std::fs::read_to_string(home.path().join("vim.txt")).unwrap();
    let (background, key_input) = probe.trim_end().split_once('\n').unwrap();
    assert_eq!(background, "light");
    assert_eq!(
        std::fs::read_to_string(home.path().join("test.txt")).unwrap(),
        "changed outside!\n"
    );
    bridge.write(epoch, b":setlocal readonly\r").unwrap();
    wait_title(&mut bridge, epoch, "JVide [RO] · test.txt");
    bridge.write(epoch, b":setlocal noreadonly\r").unwrap();
    wait_title(&mut bridge, epoch, "JVide · test.txt");
    bridge.write(epoch, b":quit\r").unwrap();
    wait_title(&mut bridge, epoch, "project");

    // The same PTY must accept keys after reading a pipe. Only fixed
    // panel names may reach the title, never the build command or output.
    std::fs::write(home.path().join("preview.txt"), "preview\n").unwrap();
    write_owned_line(
        &mut bridge,
        epoch,
        b"printf '%s\\n' 'test.txt:1:2: error: first' 'preview.txt:1:1: warning: next' \
          | VIMRC_SKIP_PLUGINS=0 \"$JVIDE_ROOT/utils/jvide\" --diagnostics -\n",
    );
    wait_title(&mut bridge, epoch, "JVide [E] · test.txt");
    // Older Vim 9.1 builds without KeyInputPre retain the keyboard guide.
    if key_input == "1" {
        // Keep both pieces of status across an unsaved switch. Cancelling
        // the preview restores the original selection and modified buffer.
        bridge.write(epoch, b"A!\x1b").unwrap();
        wait_title(&mut bridge, epoch, "JVide [E+] · test.txt");
        click_bar(&mut bridge, epoch, "终端诊断", "1/2", "[关闭]");
        click_bar(&mut bridge, epoch, "[诊断 2]", "[终端]", "[诊断 2]");
        click_bar(&mut bridge, epoch, "终端诊断", "1/2", "[预览]");
        click_bar(&mut bridge, epoch, "[返回]", "1/2", "›");
        click_bar(&mut bridge, epoch, "预览", "2/2", "[返回]");
        click_bar(&mut bridge, epoch, "终端诊断", "1/2", "[W 1]");
        wait_title(&mut bridge, epoch, "JVide [W*] · preview.txt");
        click_bar(&mut bridge, epoch, "终端诊断", "2/2", "[E 1]");
        wait_title(&mut bridge, epoch, "JVide [E+] · test.txt");
        bridge.write(epoch, b"u").unwrap();
        wait_title(&mut bridge, epoch, "JVide [E] · test.txt");
        click_bar(&mut bridge, epoch, "终端诊断", "1/2", "›");
        wait_title(&mut bridge, epoch, "JVide [W] · preview.txt");
        click_bar(&mut bridge, epoch, "终端诊断", "2/2", "‹");
        wait_title(&mut bridge, epoch, "JVide [E] · test.txt");
        click_bar(&mut bridge, epoch, "终端诊断", "1/2", "[日志]");
        wait_title(&mut bridge, epoch, "JVide [RO] · 构建日志");
        click_bar(&mut bridge, epoch, "构建日志", "1/2", "›");
        click_bar(&mut bridge, epoch, "构建日志", "2/2", "[返回]");
        wait_title(&mut bridge, epoch, "JVide [E] · test.txt");
    }
    write_owned_line(&mut bridge, epoch, b":JVideBuildLog\r");
    wait_title(&mut bridge, epoch, "JVide [RO] · 构建日志");
    bridge.write(epoch, b"\x17j").unwrap();
    wait_title(&mut bridge, epoch, "JVide [RO] · 终端诊断");
    bridge.write(epoch, b"\x17k").unwrap();
    wait_title(&mut bridge, epoch, "JVide [RO] · 构建日志");
    bridge.write(epoch, b"]qq").unwrap();
    wait_title(&mut bridge, epoch, "JVide [E] · test.txt");
    // Browse the next entry from the list without selecting it until Enter.
    bridge.write(epoch, b"\x17j").unwrap();
    wait_title(&mut bridge, epoch, "JVide [RO] · 终端诊断");
    write_owned_line(&mut bridge, epoch, b"P]\r");
    wait_title(&mut bridge, epoch, "JVide [W] · preview.txt");
    bridge.write(epoch, b" vx").unwrap();
    wait_title(&mut bridge, epoch, "JVide · preview.txt");
    write_owned_line(&mut bridge, epoch, b":colder\r");
    wait_title(&mut bridge, epoch, "JVide [W] · preview.txt");
    write_owned_line(&mut bridge, epoch, b":qa\r");
    wait_title(&mut bridge, epoch, "project");

    // The nested shell owns an inner PTY. Hiding it and exiting it must
    // both restore the editor, then quitting Vim restores the outer shell.
    write_owned_line(
        &mut bridge,
        epoch,
        b"VIMRC_SKIP_PLUGINS=0 \"$JVIDE_ROOT/utils/jvide\" --tui test.txt\n",
    );
    wait_title(&mut bridge, epoch, "JVide · test.txt");
    if key_input == "1" {
        click_bar(&mut bridge, epoch, "[导航]", "[动作]", "[终端]");
        click_bar(&mut bridge, epoch, "项目根目录", "[新窗]", "[内嵌]");
    } else {
        bridge.write(epoch, b" vTs").unwrap();
    }
    wait_title(&mut bridge, epoch, "JVide [SH]");
    if key_input == "1" {
        click_bar(&mut bridge, epoch, "启动", "[导入报错]", "[ F8 隐藏 ]");
    } else {
        bridge.write(epoch, b"\x1b[19~").unwrap();
    }
    wait_title(&mut bridge, epoch, "JVide · test.txt");
    bridge.write(epoch, b"A!\x1b").unwrap();
    wait_title(&mut bridge, epoch, "JVide [+] · test.txt");
    if key_input == "1" {
        click_bar(&mut bridge, epoch, "[导航]", "[终端]", "[继续]");
    } else {
        bridge.write(epoch, b"\x1b[19~").unwrap();
    }
    wait_title(&mut bridge, epoch, "JVide [SH*]");
    write_owned_line(&mut bridge, epoch, b"exit 0\r");
    wait_title(&mut bridge, epoch, "JVide [+] · test.txt");
    write_owned_line(&mut bridge, epoch, b":qa!\r");
    wait_title(&mut bridge, epoch, "project");
    bridge.close(epoch).unwrap();
}

// Capture JVide's actual --view command in an isolated checkout, then give
// its argv to the same fresh PTY owner as Aether's native --execute route.
// An explicit command gets no shell title offer and no shell interpolation.
#[test]
#[ignore = "set JVIDE_ROOT to a matching JVide checkout and put Vim 9.1+ on PATH"]
fn desktop_jvide_view_opens_the_disk_copy_at_a_utf8_byte_column() {
    use std::os::unix::{
        ffi::OsStringExt,
        fs::{symlink, PermissionsExt},
    };
    let root = std::fs::canonicalize(std::env::var_os("JVIDE_ROOT").unwrap()).unwrap();
    let home = tempfile::Builder::new()
        .prefix("jvide-view-")
        .tempdir()
        .unwrap();
    let project = home.path().join("shop # $(touch BAD)");
    std::fs::create_dir(&project).unwrap();
    let file = project.join("单价.txt");
    let contents = "first\n中value\n";
    std::fs::write(&file, contents).unwrap();
    std::fs::write(
        home.path().join(".vimrc.before"),
        "set t_u7= t_RV= t_RF= t_RB= nomore\n",
    )
    .unwrap();
    let utils = home.path().join("utils");
    std::fs::create_dir(&utils).unwrap();
    let launcher = utils.join("jvide");
    std::fs::copy(root.join("utils/jvide"), &launcher).unwrap();
    symlink(root.join(".vimrc"), home.path().join(".vimrc")).unwrap();
    let host = utils.join("aether");
    std::fs::write(&host, "#!/bin/sh\nprintf '%s\\0' \"$@\"\n").unwrap();
    std::fs::set_permissions(host, std::fs::Permissions::from_mode(0o700)).unwrap();
    let output = std::process::Command::new(launcher)
        .args([
            "--host",
            "aether",
            "--view",
            "--at",
            "2:4",
            "--",
            "单价.txt",
        ])
        .current_dir(&project)
        .env("HOME", home.path())
        .env(
            "PATH",
            format!("{}:{}", utils.display(), std::env::var("PATH").unwrap()),
        )
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let args: Vec<_> = output
        .stdout
        .strip_suffix(&[0])
        .unwrap()
        .split(|c| *c == 0)
        .map(|value| std::ffi::OsString::from_vec(value.to_vec()))
        .collect();
    assert_eq!(&args[..2], ["--no-restore", "--working-directory"]);
    assert_eq!(Path::new(&args[2]), project);
    assert_eq!(args[3], "--execute");
    let mut command = vec![
        "/usr/bin/env".into(),
        format!("HOME={}", home.path().display()).into(),
        "JTERM_VIM9_AUTO_GUI=0".into(),
        "VIMRC_SKIP_UPDATE_CHECK=1".into(),
    ];
    command.extend_from_slice(&args[4..]);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_desktop_command(24, 100, &command, &project, None, "test")
        .unwrap();
    wait_title(&mut bridge, epoch, "JVide [RO] · 单价.txt");
    write_owned_line(
        &mut bridge,
        epoch,
        b":call writefile([line('.'),col('.'),&readonly,&modifiable,&swapfile,\
          !!VimrcLocalTerminal(),!!VimrcNativeIde()], 'view.txt')\r:qa!\r",
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    while bridge.pump_attached_io(epoch).unwrap() {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(2));
    }
    bridge.close(epoch).unwrap();
    assert_eq!(
        std::fs::read_to_string(project.join("view.txt")).unwrap(),
        "2\n4\n1\n0\n0\n1\n0\n"
    );
    assert_eq!(std::fs::read_to_string(file).unwrap(), contents);
    assert!(!project.join("BAD").exists());
}
