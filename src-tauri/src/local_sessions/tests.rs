use super::{fixture::desktop, LocalSessions, Registry, MAX_LOCAL_SHELLS};
use std::{
    sync::{atomic::Ordering, Arc},
    thread,
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::SnapshotFormat;

fn fresh_options() -> super::TabActivation {
    super::TabActivation {
        preserve_input: false,
        integrated: false,
        remote_host: None,
        agent_cli: None,
        format: SnapshotFormat::Compatibility.into(),
        history: None,
        window_pixels: None,
        directory: None,
        initial_directory_grant: false,
    }
}

#[test]
fn agent_cli_requires_an_explicit_choice_and_clean_local_tab_request() {
    use super::AgentCli;
    for value in ["codex exec", "--help", "/opt/bin/agy", "sh", ""] {
        assert!(serde_json::from_value::<AgentCli>(value.into()).is_err());
    }
    for (name, cli) in [
        ("codex", AgentCli::Codex),
        ("agy", AgentCli::Agy),
        ("resume_codex", AgentCli::ResumeCodex),
        ("resume_agy", AgentCli::ResumeAgy),
    ] {
        assert_eq!(
            serde_json::from_value::<AgentCli>(name.into()).unwrap(),
            cli
        );
    }

    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let mut sessions = local.lock().unwrap();
    let request = || super::TabActivation {
        preserve_input: true,
        agent_cli: Some(AgentCli::Agy),
        ..fresh_options()
    };
    assert!(sessions
        .activate_tab(None, None, request(), shared.clone())
        .is_err());
    let owner = sessions
        .open(
            false,
            SnapshotFormat::Compatibility.into(),
            None,
            None,
            shared.clone(),
        )
        .unwrap()
        .owner;
    for options in [
        super::TabActivation {
            preserve_input: false,
            ..request()
        },
        super::TabActivation {
            directory: Some("/".into()),
            ..request()
        },
        super::TabActivation {
            integrated: true,
            ..request()
        },
        super::TabActivation {
            initial_directory_grant: true,
            ..request()
        },
    ] {
        assert!(sessions
            .activate_tab(Some(&owner), None, options, shared.clone())
            .is_err());
    }
    assert!(sessions
        .activate_tab(Some(&owner), Some(owner.epoch), request(), shared)
        .is_err());
    assert_eq!(sessions.list_epochs(), vec![owner.epoch]);
    sessions.close(&owner).unwrap();
}

#[cfg(target_os = "linux")]
#[test]
fn shared_session_uses_the_clicked_parked_portal_and_rejects_mirror_chains() {
    use super::AgentCli;
    use std::{fs, os::unix::fs::PermissionsExt};
    const CHILD: &str = "AETHER_SHARED_SESSION_TEST";
    let Some(home) = std::env::var_os(CHILD) else {
        let private = tempfile::tempdir().unwrap();
        let home = private.path();
        fs::set_permissions(home, fs::Permissions::from_mode(0o700)).unwrap();
        let program = home.join("jwm-remote");
        fs::write(
            &program,
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$HOME/args\"\nexec /bin/cat\n",
        )
        .unwrap();
        fs::set_permissions(program, fs::Permissions::from_mode(0o700)).unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "local_sessions::tests::shared_session_uses_the_clicked_parked_portal_and_rejects_mirror_chains", "--nocapture"])
            .env_clear()
            .env(CHILD, home).env("HOME", home).env("XDG_RUNTIME_DIR", home)
            .env("SHELL", "/bin/sh").env("PATH", home)
            .status().unwrap();
        assert!(status.success());
        return;
    };
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let mut sessions = local.lock().unwrap();
    let source = sessions
        .open(
            false,
            SnapshotFormat::Compatibility.into(),
            None,
            None,
            shared.clone(),
        )
        .unwrap()
        .owner;
    let pane = sessions
        .registry
        .reader(&source.session)
        .unwrap()
        .phone
        .id()
        .unwrap()
        .to_owned();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !sessions
        .registry
        .reader(&source.session)
        .unwrap()
        .bridge
        .matches_live_child(super::agent_cli::local_foreground)
    {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(5));
    }
    let mirror = sessions
        .activate_tab(
            Some(&source),
            None,
            super::TabActivation {
                preserve_input: true,
                agent_cli: Some(AgentCli::MirrorSession),
                ..fresh_options()
            },
            shared,
        )
        .unwrap()
        .view
        .owner;
    let manage: AgentCli =
        serde_json::from_value(serde_json::json!({"manage_session":source.epoch})).unwrap();
    let args = manage.prepare(&sessions).unwrap().argv;
    assert_eq!(&args[1..], ["terminal", "session", "manage", &pane]);
    assert!(sessions
        .registry
        .reader(&mirror.session)
        .unwrap()
        .phone
        .id()
        .is_none());
    assert!(AgentCli::ManageSession(mirror.epoch)
        .prepare(&sessions)
        .is_err());
    assert!(AgentCli::ManageSession(u32::MAX)
        .prepare(&sessions)
        .is_err());
    assert!(
        serde_json::from_value::<AgentCli>(serde_json::json!({"manage_session":pane})).is_err()
    );
    let output = std::path::PathBuf::from(home).join("args");
    while !output.exists() || output.metadata().unwrap().len() == 0 {
        assert!(Instant::now() < deadline);
        thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        fs::read_to_string(output).unwrap(),
        "terminal\nsession\nmirror\n--name\nAether\n"
    );
    sessions.close(&mirror).unwrap();
}

#[cfg(target_os = "linux")]
#[test]
fn agent_cli_uses_the_live_directory_and_replays_only_the_same_launch() {
    use super::AgentCli;
    use std::{fs, os::unix::fs::PermissionsExt};
    // Keep the mocked desktop PATH and the one-shot launch setting local to
    // a child test process. No installed agent or user account is needed.
    const CHILD: &str = "AETHER_CLI_TAB_TEST";
    let Some(home) = std::env::var_os(CHILD) else {
        let temp = tempfile::tempdir().unwrap();
        let home = temp.path();
        for name in ["codex", "agy"] {
            let path = home.join(name);
            fs::write(&path, "#!/bin/sh\nprintf '%s|%s|%s\\n' \"$PWD\" \"$#\" \"$*\" >> \"${0##*/}.log\"\nexec /bin/cat\n").unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
        }
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "local_sessions::tests::agent_cli_uses_the_live_directory_and_replays_only_the_same_launch", "--nocapture"])
            .env(CHILD, home)
            .env("HOME", home)
            .env("XDG_CONFIG_HOME", home)
            .env("PATH", home)
            .env("JTERM_AGENT_SCROLLBACK", "1")
            .status().unwrap();
        assert!(status.success());
        return;
    };
    assert_eq!(std::env::var_os("PATH"), Some(home.clone()));
    let home = std::path::PathBuf::from(home);
    let project = home.join("project 目录");
    fs::create_dir(&project).unwrap();
    for (provider, name, flags) in [
        (AgentCli::Codex, "codex", "1|--no-alt-screen"),
        (AgentCli::Agy, "agy", "0|"),
        (
            AgentCli::ResumeCodex,
            "codex",
            "3|--no-alt-screen resume --last",
        ),
        (AgentCli::ResumeAgy, "agy", "1|--continue"),
    ] {
        let (_slot, local) = desktop();
        let shared = Arc::downgrade(&local);
        let mut sessions = local.lock().unwrap();
        let owner = sessions
            .open_in_directory(
                false,
                SnapshotFormat::Compatibility.into(),
                None,
                None,
                Some(project.clone()),
                shared.clone(),
            )
            .unwrap()
            .owner;
        let request = |cli| super::TabActivation {
            preserve_input: true,
            agent_cli: Some(cli),
            ..fresh_options()
        };
        let deadline = Instant::now() + Duration::from_secs(5);
        while !sessions
            .registry
            .reader(&owner.session)
            .unwrap()
            .bridge
            .matches_live_child(super::agent_cli::local_foreground)
        {
            assert!(Instant::now() < deadline, "waiting for the local shell");
            thread::sleep(Duration::from_millis(5));
        }
        // A missing binary should leave the original attachment writable
        // and permit a retry without consuming an epoch or a tab slot.
        let executable = home.join(name);
        let hidden = home.join("unavailable");
        fs::rename(&executable, &hidden).unwrap();
        let error = sessions
            .activate_tab(Some(&owner), None, request(provider), shared.clone())
            .err()
            .expect("missing executable must fail");
        assert!(error.contains(&format!("Cannot find {name}")));
        assert_eq!(sessions.list_epochs(), vec![owner.epoch]);
        sessions
            .registry
            .reader(&owner.session)
            .unwrap()
            .bridge
            .validate_input(&owner)
            .unwrap();
        fs::rename(hidden, executable).unwrap();
        let view = sessions
            .activate_tab(Some(&owner), None, request(provider), shared.clone())
            .unwrap();
        let replay = sessions
            .activate_tab(Some(&owner), None, request(provider), shared.clone())
            .unwrap();
        assert_eq!(view.view.owner, replay.view.owner);
        let other = match provider {
            AgentCli::Agy => AgentCli::ResumeAgy,
            AgentCli::ResumeAgy => AgentCli::Agy,
            AgentCli::Codex => AgentCli::ResumeCodex,
            AgentCli::ResumeCodex => AgentCli::Codex,
            AgentCli::ManageSession(_) | AgentCli::MirrorSession => unreachable!(),
        };
        assert!(sessions
            .activate_tab(Some(&owner), None, request(other), shared)
            .is_err());
        assert_eq!(sessions.list_epochs().len(), 2);
        let output = project.join(format!("{name}.log"));
        while !output.exists() || output.metadata().unwrap().len() == 0 {
            assert!(Instant::now() < deadline, "missing {name} output");
            thread::sleep(Duration::from_millis(5));
        }
        assert_eq!(
            fs::read_to_string(&output).unwrap(),
            format!("{}|{flags}\n", project.display())
        );
        fs::remove_file(output).unwrap();
        sessions.close(&view.view.owner).unwrap();
    }
}

fn clipboard_probe(
    sessions: &mut LocalSessions,
    owner: &super::Attachment,
) -> super::ClipboardEffects {
    let scope = sessions.begin_clipboard_scope();
    let fence = Arc::new(std::sync::atomic::AtomicBool::new(true));
    sessions
        .clipboard_access_step(&scope, 1, Some(owner), true, Some(fence.clone()), true)
        .unwrap();
    // The echoed command cannot contain the literal completion marker.
    let probe = b"printf '\\033]52;c;dGVzdA==\\007\\033]52;c;?\\007\\n%s%s\\n' OSC52_ DONE\n";
    sessions.write_raw(owner.clone(), probe.to_vec()).unwrap();
    let bridge = &mut sessions.registry.reader(&owner.session).unwrap().bridge;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(frame) = bridge.poll(owner.epoch).unwrap() {
            bridge.acknowledge(owner.epoch, frame.revision).unwrap();
            if frame.rows.iter().any(|row| {
                row.iter()
                    .map(|cell| cell.text.as_str())
                    .collect::<String>()
                    .contains("OSC52_DONE")
            }) {
                break;
            }
        }
        assert!(Instant::now() < deadline, "clipboard probe timed out");
        thread::sleep(Duration::from_millis(5));
    }
    sessions
        .clipboard_access_step(&scope, 2, Some(owner), true, Some(fence), false)
        .unwrap()
}

#[test]
fn remote_shell_keeps_its_identity_and_never_grants_local_access() {
    use sha2::{Digest, Sha256};
    use std::{fs, os::unix::fs::PermissionsExt};
    const CHILD: &str = "AETHER_REMOTE_SHELL_TEST_HOME";
    const CONFIG: &str = "[[remote_hosts]]\nhost = 'fixture.invalid'\nconnection = 'jsh'\n";
    // Launch a real PTY with only a local stand-in on PATH. The test
    // process owns the environment so concurrent tests are unaffected.
    let Some(home) = std::env::var_os(CHILD) else {
        let private = tempfile::tempdir_in("/tmp").unwrap();
        let home = private.path();
        fs::create_dir(home.join("aether")).unwrap();
        fs::write(home.join("aether/remote-hosts.toml"), CONFIG).unwrap();
        fs::write(home.join("ssh"), "#!/bin/sh\nexec /bin/sh -i\n").unwrap();
        fs::set_permissions(home.join("ssh"), fs::Permissions::from_mode(0o700)).unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "local_sessions::tests::remote_shell_keeps_its_identity_and_never_grants_local_access", "--nocapture"])
                .env_clear()
                .env(CHILD, home)
                .env("HOME", home)
                .env("XDG_CONFIG_HOME", home)
                .env("SHELL", "/bin/sh")
                .env("PATH", home)
                .status()
                .unwrap();
        assert!(status.success());
        return;
    };
    assert_eq!(std::env::var_os("PATH").as_ref(), Some(&home));
    let home = std::path::PathBuf::from(home);
    let revision = format!("{:x}", Sha256::digest(CONFIG.as_bytes()));
    let host = |index, revision: &str| crate::remote_hosts::Selection {
        index,
        revision: revision.to_owned(),
    };
    let options = || super::TabActivation {
        remote_host: Some(host(0, &revision)),
        ..fresh_options()
    };
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let mut sessions = local.lock().unwrap();
    let original = sessions
        .activate_fresh_local(options(), shared.clone())
        .unwrap();
    assert!(original.remote_shell && !original.pointer_file_ready);
    // Replaying the same pending activation must not resolve the host again.
    fs::remove_file(home.join("aether/remote-hosts.toml")).unwrap();
    for remote_host in [
        None,
        Some(host(1, &revision)),
        Some(host(0, &"b".repeat(64))),
    ] {
        let options = super::TabActivation {
            remote_host,
            ..fresh_options()
        };
        assert!(sessions
            .activate_fresh_local(options, shared.clone())
            .is_err());
    }
    let replay = sessions
        .activate_fresh_local(options(), shared.clone())
        .unwrap();
    assert_eq!(replay.view.owner, original.view.owner);
    assert!(replay.remote_shell && !replay.pointer_file_ready);
    assert_eq!(sessions.registry.sessions.len(), 1);
    let acknowledge = |sessions: &mut LocalSessions, attached: super::AttachedView| {
        let super::LocalSnapshot::Compatibility(frame) = attached.view.frame else {
            panic!("compatibility frame")
        };
        sessions
            .acknowledge_frame(&attached.view.owner, u64::from(frame.revision))
            .unwrap();
        attached.view.owner
    };
    let remote = acknowledge(&mut sessions, original);
    assert!(sessions
        .agent_prompt(&remote)
        .unwrap_err()
        .contains("Remote"));
    assert!(sessions
        .deliver_agent_command(
            &remote,
            super::Counter::new(1).unwrap(),
            0,
            &crate::shell_agent::Delivery::Edit("echo test")
        )
        .unwrap_err()
        .contains("Remote"));
    let options = super::TabActivation {
        preserve_input: true,
        agent_cli: Some(super::AgentCli::Codex),
        ..fresh_options()
    };
    assert!(sessions
        .activate_tab(Some(&remote), None, options, shared.clone())
        .err()
        .unwrap()
        .contains("verified local"));
    let effects = clipboard_probe(&mut sessions, &remote);
    assert!(effects.write.is_none() && effects.query.is_none());
    assert!(sessions.check_folder_source(Some(&remote)).is_err());
    assert!(sessions.check_folder_source(None).is_err());
    assert!(sessions.pin_active_files_directory(&remote).is_err());
    assert!(sessions.pane_directories(&remote, None).unwrap().is_empty());
    assert!(sessions.companion_shell().is_none());
    assert!(!sessions.retains_companion_shell(&remote.session));
    for initial_directory_grant in [false, true] {
        let launch = super::TabActivation {
            initial_directory_grant,
            directory: Some(home.clone()),
            ..fresh_options()
        };
        assert!(sessions
            .activate_tab(Some(&remote), None, launch, shared.clone())
            .is_err());
    }
    let new_local = sessions
        .activate_tab(Some(&remote), None, fresh_options(), shared.clone())
        .unwrap();
    assert!(!new_local.remote_shell);
    let local_owner = acknowledge(&mut sessions, new_local);
    assert!(sessions
        .agent_prompt(&local_owner)
        .unwrap_err()
        .contains("jsh"));
    assert!(sessions.agent_prompt(&remote).is_err());
    let targets =
        [remote.epoch, local_owner.epoch].map(|epoch| sessions.target_for_epoch(epoch).unwrap());
    let dirs = sessions
        .working_directories(Some(&local_owner), targets.into())
        .unwrap();
    assert!(dirs[0].cwd.is_none());
    assert_eq!(dirs[1].cwd.as_deref(), home.to_str());
    assert!(sessions.check_folder_source(Some(&local_owner)).is_ok());
    assert!(sessions.check_folder_source(None).is_err());
    assert!(sessions.pin_active_files_directory(&local_owner).is_ok());
    let effects = clipboard_probe(&mut sessions, &local_owner);
    assert_eq!(effects.write.as_deref(), Some("test"));
    assert!(effects.query.is_some());
    let returned = sessions
        .activate_tab(
            Some(&local_owner),
            Some(remote.epoch),
            fresh_options(),
            shared.clone(),
        )
        .unwrap();
    assert!(returned.remote_shell && !returned.pointer_file_ready);
    let current = acknowledge(&mut sessions, returned);
    let recovered = sessions.recover(&current, fresh_options().format).unwrap();
    assert!(recovered.remote_shell && !recovered.pointer_file_ready);
    let current = acknowledge(&mut sessions, recovered);
    sessions.detach(&current, shared).unwrap();
    let attached = sessions
        .attach_selected(remote.epoch, fresh_options().format)
        .unwrap()
        .unwrap();
    assert!(attached.remote_shell && !attached.input_allowed && !attached.pointer_file_ready);
    let wire = serde_json::to_value(attached).unwrap();
    assert_eq!(wire["remote_shell"], true);
    assert_eq!(wire["owner"]["session"], remote.session);
    assert!(wire["frame"].is_object());
}

#[test]
fn pane_directory_queries_can_skip_parked_shells() {
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let parked_directory = tempfile::tempdir().unwrap();
    let visible_directory = tempfile::tempdir().unwrap();
    let format = SnapshotFormat::Compatibility.into();
    let mut sessions = local.lock().unwrap();
    let parked = sessions
        .open_in_directory(
            false,
            format,
            None,
            None,
            Some(parked_directory.path().to_owned()),
            shared.clone(),
        )
        .unwrap()
        .owner;
    sessions.detach(&parked, shared.clone()).unwrap();
    let visible = sessions
        .open_fresh(
            false,
            format,
            None,
            None,
            Some(visible_directory.path().to_owned()),
            shared,
        )
        .unwrap();

    let all = sessions.pane_directories(&visible, None).unwrap();
    assert_eq!(all.len(), 2);
    assert!(all.contains(&(parked.epoch, parked_directory.path().to_owned())));
    assert_eq!(
        sessions
            .pane_directories(&visible, Some(&[visible.epoch]))
            .unwrap(),
        vec![(visible.epoch, visible_directory.path().to_owned())]
    );
    assert!(sessions
        .pane_directories(&parked, Some(&[parked.epoch]))
        .is_err());
    assert!(sessions
        .pane_directories(&visible, Some(&[visible.epoch; MAX_LOCAL_SHELLS + 1]))
        .is_err());
}

#[test]
fn explicit_fresh_local_preserves_default_files_guards_and_has_one_pending_receipt() {
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let directory = tempfile::tempdir().unwrap();
    let mut sessions = local.lock().unwrap();
    let first = sessions
        .open_in_directory(
            false,
            SnapshotFormat::Compatibility.into(),
            None,
            None,
            Some(directory.path().to_owned()),
            shared.clone(),
        )
        .unwrap()
        .owner;
    let frame = sessions
        .registry
        .sessions
        .get_mut(&first.session)
        .unwrap()
        .bridge
        .recover_frame(first.epoch)
        .unwrap();
    sessions
        .acknowledge_frame(&first, u64::from(frame.revision))
        .unwrap();
    assert!(sessions
        .activate_fresh_local(fresh_options(), shared.clone())
        .err()
        .unwrap()
        .contains("already active"));
    sessions
        .park_for_ssh(&first, false, shared.clone())
        .unwrap();
    assert!(
        sessions
            .activate_tab(None, None, fresh_options(), shared.clone())
            .is_err(),
        "legacy no-source open must remain denied"
    );
    let mut forbidden = fresh_options();
    forbidden.directory = Some(directory.path().to_owned());
    assert!(sessions
        .activate_fresh_local(forbidden, shared.clone())
        .is_err());
    let mut files = fresh_options();
    files.directory = Some(directory.path().to_owned());
    files.initial_directory_grant = true;
    assert!(
        sessions
            .activate_fresh_local(files, shared.clone())
            .is_err(),
        "Files grant is not a fresh-local option"
    );
    let mut files = fresh_options();
    files.directory = Some(directory.path().to_owned());
    files.initial_directory_grant = true;
    let file_view = sessions
        .activate_tab(None, None, files, shared.clone())
        .unwrap()
        .view;
    let super::LocalSnapshot::Compatibility(frame) = file_view.frame else {
        panic!("compatibility frame")
    };
    sessions
        .acknowledge_frame(&file_view.owner, u64::from(frame.revision))
        .unwrap();
    sessions
        .park_for_ssh(&file_view.owner, false, shared.clone())
        .unwrap();
    let opened = sessions
        .activate_fresh_local(fresh_options(), shared.clone())
        .unwrap()
        .view;
    assert!(opened.owner.epoch > file_view.owner.epoch);
    assert_ne!(opened.owner.session, first.session);
    let replay = sessions
        .activate_fresh_local(fresh_options(), shared.clone())
        .unwrap()
        .view;
    assert_eq!(replay.owner, opened.owner);
    assert_eq!(sessions.registry.sessions.len(), 3);
    let cwd = sessions.registry.sessions[&opened.owner.session]
        .bridge
        .observed_shell_directory(opened.owner.epoch)
        .unwrap()
        .unwrap();
    assert_ne!(
        cwd,
        directory.path(),
        "source-less local launch must not inherit a parked source cwd"
    );
    let super::LocalSnapshot::Compatibility(frame) = opened.frame else {
        panic!("compatibility frame")
    };
    sessions
        .acknowledge_frame(&opened.owner, u64::from(frame.revision))
        .unwrap();
    assert!(sessions.registry.sessions[&opened.owner.session]
        .bridge
        .validate_input(&opened.owner)
        .is_ok());
    assert!(sessions
        .activate_fresh_local(fresh_options(), shared)
        .err()
        .unwrap()
        .contains("already active"));
    assert_eq!(sessions.registry.sessions.len(), 3);
    sessions
        .write_raw(opened.owner.clone(), b"exit\n".to_vec())
        .unwrap();
    let until = Instant::now() + Duration::from_secs(5);
    while !sessions.registry.sessions[&opened.owner.session]
        .bridge
        .status(opened.owner.epoch)
        .unwrap()
        .exited
    {
        let _ = sessions
            .registry
            .sessions
            .get_mut(&opened.owner.session)
            .unwrap()
            .bridge
            .poll(opened.owner.epoch);
        assert!(Instant::now() < until);
        thread::sleep(Duration::from_millis(5));
    }
    assert!(sessions
        .activate_fresh_local(fresh_options(), Arc::downgrade(&local))
        .is_err());
    assert_eq!(
        sessions.registry.sessions.len(),
        3,
        "an acknowledged, finished reader is never an allocation retry"
    );
}

#[test]
fn fresh_activation_replays_only_for_the_current_reader() {
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let mut sessions = local.lock().unwrap();
    let open = |sessions: &mut LocalSessions| {
        sessions
            .activate_fresh_local(fresh_options(), shared.clone())
            .unwrap()
            .view
            .owner
    };
    assert!(sessions.check_folder_source(None).is_ok());
    let first = open(&mut sessions);
    sessions.detach(&first, shared.clone()).unwrap();
    assert!(sessions.check_folder_source(Some(&first)).is_err());
    assert!(sessions.check_folder_source(None).is_ok());
    let second = open(&mut sessions);
    assert_ne!(first.session, second.session);
    sessions.close(&first).unwrap();
    assert_eq!(open(&mut sessions), second);
    sessions.close(&second).unwrap();
    let third = open(&mut sessions);
    assert_ne!(second.session, third.session);
    assert_eq!(sessions.registry.sessions.len(), 1);
    sessions.close(&third).unwrap();
}

#[test]
fn fresh_local_capacity_and_invalid_directory_request_never_allocate_a_target() {
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let mut sessions = local.lock().unwrap();
    for epoch in 1..=MAX_LOCAL_SHELLS as u32 {
        sessions.registry.sessions.insert(
            format!("{epoch:032x}"),
            super::OwnedLocalPty {
                #[cfg(target_os = "linux")]
                shared_session_helper: false,
                #[cfg(target_os = "linux")]
                phone: Default::default(),
                bridge: tauri_terminal_frame_bridge::live::LiveBridge::local_desktop(),
                #[cfg(target_os = "linux")]
                codex_collection: Default::default(),
                #[cfg(target_os = "linux")]
                captured_add: None,
                #[cfg(target_os = "linux")]
                sandbox_click: None,
                vim_shell: false,
                remote_shell: false,
                history: None,
                target: tauri_terminal_frame_bridge::semantic::SessionSelector {
                    session: format!("{epoch:032x}"),
                    epoch,
                },
                output_ready: Arc::new(std::sync::atomic::AtomicBool::new(false)),
                parked_input: false,
                passive_owner: None,
                passive_resize_allowed: false,
                passive_resize: None,
                history_recorded: 0,
                journal_recorded: 0,
            },
        );
    }
    assert!(sessions
        .activate_fresh_local(fresh_options(), shared.clone())
        .err()
        .unwrap()
        .contains("capacity"));
    assert_eq!(sessions.registry.sessions.len(), MAX_LOCAL_SHELLS);
    assert!(sessions.registry.reader.is_none());
    assert!(sessions.pending_tab.is_none());
    sessions.registry.sessions.clear();
    let directory = tempfile::tempdir().unwrap();
    let file = directory.path().join("not-a-directory");
    std::fs::write(&file, b"fixture").unwrap();
    let mut options = fresh_options();
    options.directory = Some(file);
    assert!(sessions
        .activate_fresh_local(options, shared.clone())
        .err()
        .unwrap()
        .contains("directory"));
    assert!(sessions.registry.sessions.is_empty());
    assert!(sessions.registry.reader.is_none());
    assert!(sessions.pending_tab.is_none());
    assert!(sessions
        .activate_fresh_local(fresh_options(), shared)
        .is_ok());
    assert_eq!(sessions.registry.sessions.len(), 1);
}

#[test]
fn grouped_reload_is_one_use_and_only_restores_native_parked_permissions() {
    for confirmed in [false, true] {
        let (_slot, shared) = desktop();
        let mut sessions = shared.lock().unwrap();
        let owner = sessions
            .open(
                false,
                SnapshotFormat::Channel.into(),
                None,
                None,
                Arc::downgrade(&shared),
            )
            .unwrap()
            .owner;
        sessions
            .park_for_ssh(&owner, true, Arc::downgrade(&shared))
            .unwrap();
        assert!(sessions.registry.sessions[&owner.session].parked_input);
        sessions.seal_group_reload_writers("handoff", std::slice::from_ref(&owner));
        sessions.retire_renderer().unwrap();
        assert!(!sessions.registry.sessions[&owner.session].parked_input);
        sessions.finish_group_reload_writers("other", true);
        assert!(!sessions.registry.sessions[&owner.session].parked_input);
        sessions.finish_group_reload_writers("handoff", confirmed);
        assert_eq!(
            sessions.registry.sessions[&owner.session].parked_input,
            confirmed
        );
        assert!(sessions.registry.reader.is_none());
        sessions.retire_renderer().unwrap();
        sessions.finish_group_reload_writers("handoff", true);
        assert!(!sessions.registry.sessions[&owner.session].parked_input);
        let retained = sessions.refresh_retained_attachment(&owner).unwrap();
        sessions.close_pane(&retained, true).unwrap();
    }
}

#[test]
fn pty_local_actions_require_the_current_writable_attachment() {
    let (_slot, shared) = desktop();
    let mut sessions = shared.lock().unwrap();
    let format = SnapshotFormat::Channel;
    let owner = sessions
        .open(false, format.into(), None, None, Arc::downgrade(&shared))
        .unwrap()
        .owner;
    let mut stale = owner.clone();
    stale.generation += 1;
    assert!(sessions
        .input_pty::<()>(&stale, |_, _| panic!("stale generation"))
        .is_err());
    sessions.detach(&owner, Arc::downgrade(&shared)).unwrap();
    assert!(sessions
        .input_pty::<()>(&owner, |_, _| panic!("detached reader"))
        .is_err());
    let view = sessions
        .attach_selected(owner.epoch, format.into())
        .unwrap()
        .unwrap();
    assert!(!view.input_allowed);
    assert!(sessions
        .input_pty::<()>(&view.view.owner, |_, _| panic!("read-only reader"))
        .is_err());
    sessions.close(&view.view.owner).unwrap();
}

#[test]
fn reload_inventory_keeps_exact_retained_local_identity_only() {
    let (_slot, shared) = desktop();
    let mut sessions = shared.lock().unwrap();
    let owner = sessions
        .open(
            false,
            SnapshotFormat::Channel.into(),
            None,
            None,
            Arc::downgrade(&shared),
        )
        .unwrap()
        .owner;
    let foreign = super::Attachment {
        session: "f".repeat(32),
        ..owner.clone()
    };
    assert_eq!(
        sessions
            .retained_reload_owners(vec![foreign, owner.clone()])
            .unwrap()
            .as_slice(),
        std::slice::from_ref(&owner)
    );
    let future = super::Attachment {
        generation: owner.generation + 1,
        ..owner.clone()
    };
    assert!(sessions
        .retained_reload_owners(vec![future])
        .unwrap()
        .is_empty());
    assert!(sessions
        .retained_reload_owners(vec![owner.clone(), owner.clone()])
        .is_err());
    assert!(sessions.attached(&owner, |_, _| Ok(())).is_ok());
    sessions.close_pane(&owner, true).unwrap();
    assert!(sessions
        .retained_reload_owners(vec![owner])
        .unwrap()
        .is_empty());
}

#[test]
fn first_editor_input_waits_for_raw_mode_and_rechecks_its_attachment() {
    use std::{fs, os::unix::fs::PermissionsExt, path::PathBuf};
    const CHILD: &str = "AETHER_TEST_EDITOR_START";
    let Some(path) = std::env::var_os(CHILD) else {
        let private = tempfile::tempdir_in("/tmp").unwrap();
        let shell = private.path().join("jsh");
        fs::write(
            &shell,
            br#"#!/bin/sh
set -e
printf '\033]133;A\007prompt \033]133;B\007'
: > "$HOME/waiting"
while [ ! -e "$HOME/release" ]; do sleep .01; done
stty raw -echo
printf '\033[?2004h'
head -c 3 > "$HOME/read"
"#,
        )
        .unwrap();
        fs::set_permissions(&shell, fs::Permissions::from_mode(0o700)).unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "local_sessions::tests::first_editor_input_waits_for_raw_mode_and_rechecks_its_attachment",
                    "--nocapture",
                ])
                .env(CHILD, private.path())
                .env("HOME", private.path())
                .env("XDG_CONFIG_HOME", private.path())
                .env("PATH", format!("{}:/usr/bin:/bin", private.path().display()))
                .status()
                .unwrap();
        assert!(status.success());
        return;
    };
    let home = PathBuf::from(path);
    for (detach, raw) in [(true, false), (false, true), (false, false)] {
        let (_slot, local) = desktop();
        let shared = Arc::downgrade(&local);
        let owner = local
            .lock()
            .unwrap()
            .open(
                true,
                SnapshotFormat::Channel.into(),
                None,
                None,
                shared.clone(),
            )
            .unwrap()
            .owner;
        let keyboard = local.clone();
        let target = owner.clone();
        let queued = thread::spawn(move || {
            LocalSessions::editor_input(&keyboard, target, |sessions, owner| {
                if raw {
                    assert_eq!(sessions.write_raw(owner, b"ab\r".to_vec())?, 3);
                    return Ok(());
                }
                sessions.input(&owner, |bridge, epoch| {
                    bridge.text(epoch, "ab")?;
                    bridge.key(epoch, "Enter", false, false, false)
                })
            })
        });
        let until = Instant::now() + Duration::from_secs(5);
        while !home.join("waiting").exists() || local.lock().unwrap().first_input_waiter.is_none() {
            assert!(Instant::now() < until && !queued.is_finished());
            thread::sleep(Duration::from_millis(2));
        }
        if detach {
            local.lock().unwrap().detach(&owner, shared).unwrap();
            assert_eq!(
                queued.join().unwrap().unwrap_err(),
                "stale terminal attachment"
            );
        } else {
            fs::write(home.join("release"), b"").unwrap();
            queued.join().unwrap().unwrap();
            // A premature Return would have become a line feed.
            while fs::read(home.join("read")).unwrap_or_default() != b"ab\r" {
                assert!(Instant::now() < until, "missing or translated input");
                thread::sleep(Duration::from_millis(2));
            }
            fs::remove_file(home.join("read")).unwrap();
            fs::remove_file(home.join("release")).unwrap();
        }
        fs::remove_file(home.join("waiting")).unwrap();
    }
}

#[test]
fn saved_preferences_apply_to_each_fresh_local_pty() {
    use std::os::unix::fs::PermissionsExt;
    const CHILD: &str = "AETHER_TEST_SAVED_PREFS_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let private = tempfile::tempdir_in("/tmp").unwrap();
        std::fs::set_permissions(private.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let config = private.path().join("aether");
        jterm_core::snapshot_file::ensure_private_directory(&config).unwrap();
        let shell = private.path().join("selected-shell");
        std::fs::write(&shell,b"#!/bin/sh\nprintf 'SELECTED_SHELL=%s\\n' \"$SHELL\" > \"$AETHER_TEST_SAVED_PREFS_CHILD\"\nprintf '1\\n2\\n3\\n4\\n5\\n6\\n7\\n8\\n9\\n10\\n11\\n12\\n13\\n14\\n15\\n16\\n17\\n18\\n19\\n20\\n21\\n22\\n23\\n24\\n25\\n26\\n27\\n28\\n29\\nPREF_DONE\\n'\nexec /bin/sh -i\n").unwrap();
        std::fs::set_permissions(&shell, std::fs::Permissions::from_mode(0o700)).unwrap();
        let saved = serde_json::json!({"theme":"aether-default","preferences":{"font_family":"monospace","font_size":22,"local_shell":shell,"scrollback_rows":0}});
        jterm_core::snapshot_file::write_atomic_private(
            &config.join("appearance.json"),
            &serde_json::to_vec(&saved).unwrap(),
        )
        .unwrap();
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "local_sessions::tests::saved_preferences_apply_to_each_fresh_local_pty",
                "--nocapture",
            ])
            .env("XDG_CONFIG_HOME", private.path())
            .env(CHILD, private.path().join("proof"))
            .status()
            .unwrap();
        assert!(status.success());
        return;
    }
    assert_eq!(crate::appearance::saved_preferences().font_size, 22);
    let (_slot, local) = desktop();
    let mut sessions = local.lock().unwrap();
    for _ in 0..2 {
        let owner = sessions
            .open(
                false,
                SnapshotFormat::Channel.into(),
                None,
                None,
                Arc::downgrade(&local),
            )
            .unwrap()
            .owner;
        let until = Instant::now() + Duration::from_secs(5);
        loop {
            let bridge = &mut sessions
                .registry
                .sessions
                .get_mut(&owner.session)
                .unwrap()
                .bridge;
            if let Some(frame) = bridge.poll(owner.epoch).unwrap() {
                bridge.acknowledge(owner.epoch, frame.revision).unwrap();
            }
            let frame = bridge.recover_frame(owner.epoch).unwrap();
            bridge.acknowledge(owner.epoch, frame.revision).unwrap();
            let text = frame
                .rows
                .iter()
                .flatten()
                .map(|cell| cell.text.as_str())
                .collect::<String>();
            if text.contains("PREF_DONE") {
                assert_eq!(bridge.history(owner.epoch, 0).unwrap().total_rows, 0);
                break;
            }
            assert!(Instant::now() < until, "{text}");
            thread::sleep(Duration::from_millis(5));
        }
        assert!(std::fs::read_to_string(std::env::var_os(CHILD).unwrap())
            .unwrap()
            .contains("selected-shell"));
        sessions.close(&owner).unwrap();
    }
}

#[test]
fn close_work_roster_and_guard_cover_real_exec_replaced_local_shell() {
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let mut sessions = local.lock().unwrap();
    let owner = sessions
        .open(false, SnapshotFormat::Channel.into(), None, None, shared)
        .unwrap()
        .owner;
    assert_eq!(
        sessions.window_close_roster(),
        vec![(owner.session.clone(), owner.epoch)]
    );
    let until = Instant::now() + Duration::from_secs(5);
    while sessions.window_close_work()[0].requires_confirmation {
        assert!(Instant::now() < until);
        thread::sleep(Duration::from_millis(5));
    }
    let bridge = &mut sessions
        .registry
        .sessions
        .get_mut(&owner.session)
        .unwrap()
        .bridge;
    let snapshot = bridge.recover_frame(owner.epoch).unwrap();
    bridge.acknowledge(owner.epoch, snapshot.revision).unwrap();
    sessions
        .write_raw(owner.clone(), b"exec /usr/bin/sleep 30\n".to_vec())
        .unwrap();
    let until = Instant::now() + Duration::from_secs(5);
    while sessions.window_close_work()[0].reason != "replaced_shell" {
        let _ = sessions
            .registry
            .sessions
            .get_mut(&owner.session)
            .unwrap()
            .bridge
            .pump_detached_retry();
        assert!(Instant::now() < until);
        thread::sleep(Duration::from_millis(5));
    }
    let outcome = sessions.close_pane(&owner, false).unwrap();
    assert!(!outcome.closed);
    assert_eq!(outcome.work.reason, "replaced_shell");
    assert_eq!(sessions.window_close_roster().len(), 1);
    let stale = tauri_terminal_frame_bridge::semantic::Attachment {
        generation: owner.generation + 1,
        ..owner.clone()
    };
    assert!(sessions.close_pane(&stale, true).is_err());
    assert!(sessions.close_pane(&owner, true).unwrap().closed);
    assert!(sessions.close_pane(&owner, false).unwrap().closed);
    assert!(sessions.window_close_roster().is_empty());
}

#[test]
fn passive_mixed_pane_observation_uses_only_exact_retired_writer_receipt() {
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let mut sessions = local.lock().unwrap();
    let owner = sessions
        .open(
            false,
            SnapshotFormat::Channel.into(),
            None,
            None,
            shared.clone(),
        )
        .unwrap()
        .owner;
    let observed = sessions.observe_pane(&owner, 7, None).unwrap();
    assert_eq!(observed.owner, owner);
    assert_eq!(observed.layout, 7);
    assert!(observed.frame.is_some());
    let bridge = &mut sessions
        .registry
        .sessions
        .get_mut(&owner.session)
        .unwrap()
        .bridge;
    let snapshot = bridge.recover_frame(owner.epoch).unwrap();
    bridge.acknowledge(owner.epoch, snapshot.revision).unwrap();
    sessions.park_for_ssh(&owner, false, shared).unwrap();
    assert!(sessions.registry.reader.is_none());
    let accepted = sessions.registry.sessions[&owner.session]
        .bridge
        .has_acknowledged_frame();
    assert!(sessions
        .observe_pane(&owner, 8, None)
        .unwrap()
        .frame
        .is_some());
    assert_eq!(
        sessions.registry.sessions[&owner.session]
            .bridge
            .has_acknowledged_frame(),
        accepted
    );
    sessions.resize_pane(&owner, 8, 1, 20, 60, None).unwrap();
    assert!(sessions.resize_pane(&owner, 8, 1, 22, 62, None).is_err());
    sessions.resize_pane(&owner, 8, 2, 22, 62, None).unwrap();
    assert!(sessions.registry.reader.is_none());
    assert_eq!(
        sessions.registry.sessions[&owner.session]
            .bridge
            .has_acknowledged_frame(),
        accepted
    );
    let stale = tauri_terminal_frame_bridge::semantic::Attachment {
        generation: owner.generation + 8,
        ..owner.clone()
    };
    assert!(sessions.observe_pane(&stale, 8, None).is_err());
    assert!(sessions.observe_pane(&owner, 0, None).is_err());
    sessions
        .registry
        .sessions
        .get_mut(&owner.session)
        .unwrap()
        .passive_resize_allowed = false;
    assert!(sessions.resize_pane(&owner, 8, 3, 24, 80, None).is_err());
    sessions.retire_renderer().unwrap();
    assert!(sessions.observe_pane(&owner, 8, None).is_err());
    let current = sessions.registry.sessions[&owner.session]
        .bridge
        .attachment(owner.epoch)
        .unwrap();
    sessions.close(&current).unwrap();
}

#[test]
fn theme_defaults_apply_to_retained_and_future_local_ptys() {
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let format = SnapshotFormat::Channel.into();
    let colors = crate::appearance::colors(&jterm_core::theme::Theme::builtin_dracula());
    let mut sessions = local.lock().unwrap();
    sessions.set_terminal_colors(Some(colors));
    let first = sessions
        .open(false, format, None, None, shared.clone())
        .unwrap()
        .owner;
    let frame = sessions
        .registry
        .sessions
        .get_mut(&first.session)
        .unwrap()
        .bridge
        .recover_frame(first.epoch)
        .unwrap();
    assert_eq!(frame.rows[0][0].background, "#282a36");
    sessions.detach(&first, shared.clone()).unwrap();
    let second = sessions
        .open_second(first.epoch, format, None, shared.clone())
        .unwrap();
    let frame = sessions
        .registry
        .sessions
        .get_mut(&second.session)
        .unwrap()
        .bridge
        .recover_frame(second.epoch)
        .unwrap();
    assert_eq!(frame.rows[0][0].background, "#282a36");
    let third = sessions
        .activate_tab(
            Some(&second),
            None,
            super::TabActivation {
                initial_directory_grant: false,
                remote_host: None,
                agent_cli: None,
                directory: None,
                preserve_input: false,
                integrated: false,
                format,
                history: None,
                window_pixels: None,
            },
            shared,
        )
        .unwrap()
        .view
        .owner;
    let frame = sessions
        .registry
        .sessions
        .get_mut(&third.session)
        .unwrap()
        .bridge
        .recover_frame(third.epoch)
        .unwrap();
    assert_eq!(frame.rows[0][0].background, "#282a36");
    sessions.set_terminal_colors(None);
    for pty in sessions.registry.sessions.values_mut() {
        let frame = pty.bridge.recover_frame(pty.target.epoch).unwrap();
        assert_eq!(frame.rows[0][0].background, "#111820");
    }
}

#[test]
fn idle_detached_pty_wakes_to_deliver_output_and_exit() {
    let fixture = tempfile::tempdir().unwrap();
    let release = fixture.path().join("release");
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let format = SnapshotFormat::Channel.into();
    let owner = {
        let mut sessions = local.lock().unwrap();
        let owner = sessions
            .open(false, format, None, None, shared.clone())
            .unwrap()
            .owner;
        let path = jterm_core::process::shell_quote_path(release.to_str().unwrap());
        let command = format!("stty -echo; while [ ! -f {path} ]; do sleep 0.01; done; printf '\\n%s%s\\n' DETACHED_ WAKE; exit\n");
        assert_eq!(
            sessions
                .write_raw(owner.clone(), command.as_bytes().to_vec())
                .unwrap(),
            command.len()
        );
        sessions.detach(&owner, shared).unwrap();
        owner
    };
    let wait_for = |predicate: &dyn Fn(&LocalSessions) -> bool| {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !predicate(&local.lock().unwrap()) {
            assert!(Instant::now() < deadline);
            thread::sleep(Duration::from_millis(5));
        }
    };
    wait_for(&|sessions| {
        let pane = &sessions.registry.sessions[&owner.session];
        !pane.output_ready.load(Ordering::Relaxed)
            && !pane.bridge.status(owner.epoch).unwrap().drained
    });
    std::fs::write(release, b"").unwrap();
    wait_for(&|sessions| {
        let pane = &sessions.registry.sessions[&owner.session];
        pane.bridge.status(owner.epoch).unwrap().drained
    });
    let mut sessions = local.lock().unwrap();
    let frame = sessions
        .observe_snapshot(owner.epoch, None)
        .unwrap()
        .unwrap();
    assert!(frame.rows.iter().any(|row| {
        row.iter()
            .map(|cell| cell.text.as_str())
            .collect::<String>()
            .contains("DETACHED_WAKE")
    }));
    sessions.close(&owner).unwrap();
}

#[test]
fn bounded_tab_registry_admits_three_without_changing_single_reader_rules() {
    let mut table = Registry::<u8, MAX_LOCAL_SHELLS>::default();
    for index in 0..MAX_LOCAL_SHELLS {
        let name = format!("tab-{index}");
        table.open(|| Ok((name.clone(), index as u8, ()))).unwrap();
        table.detach(&name, |_| Ok(())).unwrap();
    }
    let mut attempted = false;
    assert!(table
        .open(|| {
            attempted = true;
            Ok(("overflow".into(), 0, ()))
        })
        .is_err());
    assert!(
        !attempted,
        "capacity rejection must happen before process creation"
    );
    assert!(table
        .attach(None, |_| Ok(()))
        .unwrap_err()
        .contains("select"));
    table.attach(Some("tab-2"), |_| Ok(())).unwrap();
    assert!(table.reader("tab-1").is_err());
    assert_eq!(*table.reader("tab-2").unwrap(), 2);
}

#[test]
fn two_retained_owners_have_only_one_reader_and_implicit_attach_is_ambiguous() {
    let mut table = Registry::<u8, 2>::default();
    table.open(|| Ok(("a".into(), 11, ()))).unwrap();
    table.detach("a", |_| Ok(())).unwrap();
    table.open(|| Ok(("b".into(), 22, ()))).unwrap();
    assert!(table.reader("a").is_err());
    assert_eq!(table.reader("b"), Ok(&mut 22));
    assert!(table
        .attach::<()>(Some("a"), |_| panic!("must not run"))
        .is_err());
    assert!(table
        .attach::<()>(None, |_| panic!("must not infer"))
        .is_err());
    table.detach("b", |_| Ok(())).unwrap();
    assert_eq!(table.attach(Some("a"), |v| Ok(*v)), Ok(Some(11)));
    assert!(table.reader("b").is_err());
    assert_eq!(table.close("b", |v| Ok(*v)), Ok((22, 22)));
    assert_eq!(table.reader("a"), Ok(&mut 11));
}

#[test]
fn unsuccessful_transitions_leave_reader_and_owned_entry_unchanged() {
    let mut table = Registry::<u8, 1>::default();
    table.open(|| Ok(("a".into(), 11, ()))).unwrap();
    assert!(table
        .open::<()>(|| panic!("must not spawn at capacity"))
        .is_err());
    assert!(table
        .detach("a", |_| Err("stale generation".into()))
        .is_err());
    assert!(table.close::<()>("a", |_| Err("old epoch".into())).is_err());
    assert_eq!(table.reader("a"), Ok(&mut 11));
    table.detach("a", |_| Ok(())).unwrap();
    assert!(table
        .attach::<()>(Some("a"), |_| Err("wrong epoch".into()))
        .is_err());
    assert!(table.reader("a").is_err());
    assert_eq!(table.attach(None, |v| Ok(*v)), Ok(Some(11)));
    assert_eq!(table.close("a", |v| Ok(*v)), Ok((11, 11)));
    table.open(|| Ok(("b".into(), 22, ()))).unwrap();
    assert!(table.close::<()>("a", |_| panic!("wrong PTY")).is_err());
    assert_eq!(table.reader("b"), Ok(&mut 22));
}

#[test]
fn initial_shell_grid_validates_bounds_and_preserves_legacy_default() {
    use super::{InitialGrid, OpeningViewport, ViewportPixels};
    let pixels = ViewportPixels {
        width: 744,
        height: 504,
    };
    let hint = |rows, cols| OpeningViewport {
        pixels,
        grid: Some(InitialGrid { rows, cols }),
        confirm_grid: false,
    };
    assert_eq!(
        OpeningViewport::legacy(pixels).grid_size().unwrap(),
        (24, 80)
    );
    assert_eq!(hint(128, 256).grid_size().unwrap(), (128, 256));
    for (rows, cols) in [(0, 1), (1, 0), (129, 1), (1, 257), (usize::MAX, 1)] {
        assert!(hint(rows, cols).grid_size().is_err());
    }
    for (width, height) in [(0, 1), (1, 0), (4096, 4097), (u32::MAX, u32::MAX)] {
        let mut value = hint(21, 62);
        value.pixels = ViewportPixels { width, height };
        assert!(value.grid_size().is_err());
    }
}

#[test]
fn initial_shell_grid_is_applied_before_the_first_snapshot_only() {
    use super::{InitialGrid, OpeningViewport, ViewportPixels};
    let (_slot, local) = desktop();
    let shared = Arc::downgrade(&local);
    let mut sessions = local.lock().unwrap();
    let viewport = Some(OpeningViewport {
        pixels: ViewportPixels {
            width: 744,
            height: 504,
        },
        grid: Some(InitialGrid { rows: 21, cols: 62 }),
        confirm_grid: true,
    });
    let format = SnapshotFormat::Compatibility.into();
    assert!(sessions
        .open_in_directory(true, format, None, viewport, None, shared.clone())
        .is_err());
    let opened = sessions
        .open_in_directory(false, format, None, viewport, None, shared.clone())
        .unwrap();
    let receipt = serde_json::to_value(&opened).unwrap();
    assert_eq!(
        receipt["initial_grid"],
        serde_json::json!({"rows": 21, "cols": 62})
    );
    let owner = opened.owner;
    let bridge = sessions.retained_bridge(owner.epoch).unwrap();
    assert!(!bridge.has_acknowledged_frame());
    let mut stale = owner.clone();
    stale.generation += 1;
    assert_eq!(bridge.retained_grid_size(&stale), None);
    let frame = sessions
        .registry
        .sessions
        .get_mut(&owner.session)
        .unwrap()
        .bridge
        .recover_frame(owner.epoch)
        .unwrap();
    assert_eq!((frame.rows.len(), frame.cols), (21, 62));
    sessions
        .acknowledge_frame(&owner, u64::from(frame.revision))
        .unwrap();
    sessions.close(&owner).unwrap();
    assert!(sessions
        .open_in_directory(false, format, None, viewport, None, shared)
        .is_err());
    let legacy = sessions
        .open(false, format, None, None, Arc::downgrade(&local))
        .unwrap();
    assert!(serde_json::to_value(&legacy)
        .unwrap()
        .get("initial_grid")
        .is_none());
    sessions.close(&legacy.owner).unwrap();
}

#[test]
fn initial_shell_grid_without_opt_in_preserves_strict_attachment() {
    use super::{InitialGrid, OpeningViewport, ViewportPixels};
    let (_slot, local) = desktop();
    let mut sessions = local.lock().unwrap();
    let viewport = OpeningViewport {
        pixels: ViewportPixels {
            width: 744,
            height: 504,
        },
        grid: Some(InitialGrid { rows: 21, cols: 62 }),
        confirm_grid: false,
    };
    let opened = sessions
        .open_in_directory(
            false,
            SnapshotFormat::Compatibility.into(),
            None,
            Some(viewport),
            None,
            Arc::downgrade(&local),
        )
        .unwrap();
    let receipt = serde_json::to_value(&opened).unwrap();
    let owner: super::Attachment = serde_json::from_value(receipt).unwrap();
    assert_eq!(owner, opened.owner);
    sessions.close(&owner).unwrap();
}
