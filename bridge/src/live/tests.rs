use super::*;

mod jvide;

// The runtime releases a PTY slot only after its child has been reaped.
// Keep the ticket through teardown for fixtures that launch several shells.
#[track_caller]
fn close_shell_fixture(bridge: &mut LiveBridge, epoch: u32) {
    bridge.close_shell_fixture(epoch).unwrap();
}

#[test]
fn phone_input_tracks_only_a_healthy_explicitly_parked_writer() {
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_desktop_shell(24, 80, false, None, "test")
        .unwrap();
    let active = bridge.attachment(epoch).unwrap();
    assert!(bridge.phone_writable(&active));
    bridge.detach_local_tab(&active, true).unwrap();
    let parked = bridge.attachment(epoch).unwrap();
    assert!(!bridge.phone_writable(&active));
    assert!(bridge.validate_input(&parked).is_err());
    assert!(bridge.phone_writable(&parked));
    assert!(bridge
        .phone_input(&active, |_| panic!("retired phone generation"))
        .is_err());
    bridge
        .phone_input(&parked, |_| Some(b" ".to_vec()))
        .unwrap();
    assert!(
        !bridge.phone_writable(&parked),
        "a partial write cannot accept a second event"
    );
    let until = Instant::now() + Duration::from_secs(3);
    while !bridge.phone_writable(&parked) {
        bridge.pump_detached_retry().unwrap();
        assert!(Instant::now() < until);
        std::thread::sleep(Duration::from_millis(2));
    }
    let recovered = bridge.resume(None).unwrap().unwrap().owner;
    assert!(!bridge.phone_writable(&parked));
    assert!(!bridge.phone_writable(&recovered));
    bridge.detach_local_tab(&recovered, true).unwrap();
    assert!(!bridge.phone_writable(&bridge.attachment(epoch).unwrap()));
    close_shell_fixture(&mut bridge, epoch);

    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_desktop_shell(24, 80, false, None, "test")
        .unwrap();
    bridge.detach(&bridge.attachment(epoch).unwrap()).unwrap();
    let detached = bridge.attachment(epoch).unwrap();
    assert!(!bridge.phone_writable(&detached));
    assert!(bridge
        .phone_input(&detached, |_| panic!("explicitly detached"))
        .is_err());
    close_shell_fixture(&mut bridge, epoch);
}

#[test]
fn idle_shortcut_probe_leaves_output_for_the_worker_and_the_real_key_still_flushes() {
    let mut bridge = LiveBridge::local_desktop();
    let argv = [
        "/bin/sh",
        "-c",
        r#"printf READY; read -r line && [ "$line" = K ]"#,
    ]
    .map(std::ffi::OsString::from);
    let epoch = bridge
        .open_prepared_editor(4, 40, &argv, &std::env::temp_dir(), &[])
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    while !bridge.needs_immediate_read_retry() {
        assert!(Instant::now() < deadline, "PTY output did not arrive");
        std::thread::sleep(Duration::from_millis(2));
    }

    let revision = |bridge: &LiveBridge| {
        bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .history_paint_revision()
    };
    let before = revision(&bridge);
    assert!(bridge.flush_attached_input(epoch + 1).is_err());
    assert!(bridge.flush_attached_input(epoch).unwrap());
    assert_eq!(revision(&bridge), before);
    assert!(bridge.needs_immediate_read_retry());

    bridge.text(epoch, "K").unwrap();
    bridge.key(epoch, "Enter", false, false, false).unwrap();
    assert!(bridge.flush_attached_input(epoch).unwrap());
    assert_ne!(revision(&bridge), before);
    assert!(bridge.session.as_ref().unwrap().input_idle());
    while bridge.drained_exit_code(epoch).is_none() {
        assert!(Instant::now() < deadline, "PTY did not receive the key");
        bridge.pump_attached_retry(epoch).unwrap();
        std::thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(bridge.drained_exit_code(epoch), Some(0));
    close_shell_fixture(&mut bridge, epoch);
}

#[test]
fn editor_startup_wait_expires_and_does_not_apply_to_a_plain_shell() {
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_desktop_shell(24, 80, false, None, "test")
        .unwrap();
    assert!(bridge.first_editor_deadline.is_none());
    assert!(bridge.first_editor_wait().is_none());
    bridge.first_editor_deadline = Some(Instant::now());
    assert!(bridge.first_editor_wait().is_none());
    assert!(bridge.first_editor_deadline.is_none());
    bridge.first_editor_deadline = Some(Instant::now() + Duration::from_secs(5));
    bridge.key(epoch, "c", false, false, true).unwrap();
    assert!(
        bridge.first_editor_wait().is_none(),
        "prior input ends startup"
    );
    bridge.close(epoch).unwrap();
}

#[test]
fn projected_history_reuses_viewport_rows_until_the_archive_changes() {
    use std::sync::Arc;

    let mut terminal = Terminal::new(2, 20).unwrap();
    for row in 0..150 {
        terminal
            .feed(format!("{row:03} 界\r\n").as_bytes())
            .unwrap();
    }
    let (layout, first, page) = projected_history_page(&terminal, 0, None, 0).unwrap();
    let weak = Arc::downgrade(&layout);
    drop(layout);
    let (older, earlier, overlap) = projected_history_page(&terminal, 1, None, 0).unwrap();
    assert_eq!(earlier + 1, first);
    assert!(Arc::ptr_eq(&weak.upgrade().unwrap(), &older));
    assert!(Arc::ptr_eq(
        &page.row(0).unwrap().cells,
        &overlap.row(1).unwrap().cells
    ));
    let source = older.anchor_at(first).unwrap();
    let anchor = HistorySource {
        row: crate::protocol_v4::Counter::new(source.row + 1).unwrap(),
        column: source.column,
    };

    drop(older);
    terminal.feed(b"new row\r\n").unwrap();
    assert!(
        weak.upgrade().is_none(),
        "append must release the old index"
    );
    let (updated, position, updated_page) =
        projected_history_page(&terminal, 0, Some(anchor), 0).unwrap();
    assert_eq!(updated.anchor_at(position), Some(source));
    assert_eq!(updated_page.total_rows, page.total_rows + 1);
    assert_eq!(updated_page.text, page.text);

    terminal.release_history_viewport();
    let released = Arc::downgrade(&updated);
    drop(updated);
    assert!(released.upgrade().is_none());
}

#[test]
fn desktop_link_requires_a_visible_lead_cell_at_the_acknowledged_revision() {
    let mut terminal = Terminal::new(2, 16).unwrap();
    terminal.enable_hyperlinks(|_, _| true);
    terminal
        .feed("\x1b]8;;https://aether.test/\x07\x1b[8m界X\x1b[28m界\x1b]8;;\x07".as_bytes())
        .unwrap();
    let frame = terminal.frame().unwrap();
    let revision = frame.stamp().revision;
    let mut bridge = LiveBridge::local_desktop();
    bridge.accepted = bridge.reserve_publication(frame);
    for col in [0, 1, 2, 5] {
        assert!(bridge.acknowledged_hyperlink(revision, 0, col).is_err());
    }
    for col in [3, 4] {
        assert_eq!(
            bridge.acknowledged_hyperlink(revision, 0, col).unwrap(),
            "https://aether.test/"
        );
    }
    assert!(bridge.acknowledged_hyperlink(revision + 1, 0, 4).is_err());
}

#[test]
fn desktop_image_requires_a_visible_slice_at_the_acknowledged_revision() {
    let mut terminal = Terminal::new(4, 10).unwrap();
    terminal.enable_inline_graphics((12, 24), |_, _, _| None);
    terminal
        .feed(b"ab\x1b_Ga=T,i=51,f=24,s=1,v=1,c=3,r=2,C=1;/wAA\x1b\\")
        .unwrap();
    let mut bridge = LiveBridge::local_desktop();
    let frame = terminal.frame().unwrap();
    let revision = frame.stamp().revision;
    assert!(bridge.acknowledged_image(revision, 0, 2).is_err());
    bridge.accepted = bridge.reserve_publication(frame);
    assert_eq!(
        bridge.acknowledged_image(revision, 1, 4).unwrap().rgba(),
        &[255, 0, 0, 255]
    );
    for (row, col) in [(0, 1), (0, 5), (2, 2), (4, 3)] {
        assert!(bridge.acknowledged_image(revision, row, col).is_err());
    }
    assert!(bridge.acknowledged_image(revision + 1, 1, 4).is_err());
}

#[test]
fn projected_history_moves_raster_coordinates_and_rejects_evicted_anchors() {
    let mut terminal = Terminal::new(4, 10).unwrap();
    terminal.enable_inline_graphics((12, 24), |_, _, _| None);
    terminal
        .feed(b"abcdefghijxy\x1b_Ga=T,i=51,f=24,s=1,v=1,c=2,r=1,C=1;/wAA\x1b\\\x1b[4S")
        .unwrap();
    let (layout, first, before) = projected_history_page(&terminal, 0, None, 0).unwrap();
    let origin = layout.anchor_at(first).unwrap();
    let anchor = HistorySource {
        row: crate::protocol_v4::Counter::new(origin.row + 1).unwrap(),
        column: origin.column,
    };
    let (start_col, image, _) = before.inline_images(1).next().unwrap();
    assert_eq!(start_col, 2);
    let id = image.id();
    terminal.resize(4, 8).unwrap();
    let (_, _, after) = projected_history_page(&terminal, 0, Some(anchor), 0).unwrap();
    let (reflowed_col, image, _) = after.inline_images(1).next().unwrap();
    assert_eq!(reflowed_col, 4);
    assert_eq!(image.id(), id);
    assert_eq!(image.raster().unwrap().rgba(), &[255, 0, 0, 255]);
    assert_eq!(before.text, after.text);
    terminal.feed(b"\x1b[3J").unwrap();
    assert_eq!(
        projected_history_page(&terminal, 0, Some(anchor), 0)
            .err()
            .as_deref(),
        Some("History source expired. Refresh to view retained rows.")
    );
}

#[test]
fn dense_unicode_history_respects_the_wire_budget_and_reaches_the_oldest_row() {
    let mut terminal = Terminal::new(2, 256).unwrap();
    terminal.enable_grapheme_clusters();
    let cluster = "e\u{301}\u{302}\u{303}\u{304}\u{305}";
    let body = cluster.repeat(248);
    for row in 0..170 {
        terminal
            .feed(format!("{row:03} {body}\r\n").as_bytes())
            .unwrap();
    }
    let newest = bounded_history_page(&terminal, 0).unwrap();
    assert_eq!(newest.row_count, 32);
    assert!(newest.text.len() <= MAX_HISTORY_SNAPSHOT_BYTES);
    assert!(newest.text.ends_with(&body));
    let (_, _, projected) = projected_history_page(&terminal, 0, None, 0).unwrap();
    assert_eq!(projected.row_count, newest.row_count);
    assert_eq!(projected.text, newest.text);

    let oldest = bounded_history_page(&terminal, MAX_HISTORY_OFFSET).unwrap();
    assert_eq!(oldest.offset + oldest.row_count, oldest.total_rows);
    assert_eq!(
        oldest.text.lines().next(),
        Some(format!("000 {body}").as_str())
    );
}

#[test]
fn prepared_editor_launch_has_its_own_epoch_and_uses_exact_argv() {
    use std::ffi::OsString;
    let cwd = std::env::temp_dir();
    let argv = [
        "/bin/sh",
        "-c",
        "printf '%s' \"$1\"",
        "sh",
        "AETHER PREPARED; EDITOR",
    ]
    .map(OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(4, 32, &argv, &cwd, &[])
        .unwrap();
    let owner = bridge.attachment(epoch).unwrap();
    assert_eq!(owner.epoch, 1);
    let until = std::time::Instant::now() + std::time::Duration::from_secs(3);
    loop {
        let active = bridge.pump_unpublished().unwrap();
        if !active {
            break;
        }
        assert!(std::time::Instant::now() < until);
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    let (_, frame) = bridge
        .observe_channel_frame(epoch, None, SnapshotFormat::Channel)
        .unwrap()
        .unwrap();
    let json: serde_json::Value = serde_json::from_str(&frame).unwrap();
    assert_eq!(json["stamp"]["epoch"], "1");
    assert_eq!(json["stamp"]["session"], owner.session);
    let first_row: String = json["rows"][0]["cells"]
        .as_array()
        .unwrap()
        .iter()
        .map(|cell| cell["text"].as_str().unwrap())
        .collect();
    assert!(first_row.starts_with("AETHER PREPARED; EDITOR"));
    bridge.close(epoch).unwrap();
    assert!(bridge
        .open_prepared_editor(4, 32, &argv, &cwd, &[])
        .is_err());
}

#[test]
fn busy_channel_encoder_defers_first_publication_but_drains_the_real_pty() {
    use std::{
        ffi::OsString,
        thread,
        time::{Duration, Instant},
    };

    let argv = ["/bin/sh", "-c", "printf 'OWNED WHILE CHANNEL IS BUSY'"].map(OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(4, 40, &argv, &std::env::temp_dir(), &[])
        .unwrap();
    let owner = bridge.attachment(epoch).unwrap();
    let timeout = Instant::now() + Duration::from_secs(3);
    loop {
        let scheduled = bridge
            .poll_channel_with_version_scheduled(
                epoch,
                true,
                SnapshotFormat::Channel.channel_version().unwrap(),
                BinaryChannelParts::default(),
                None,
            )
            .unwrap();
        assert!(scheduled.timed_publication_retry);
        let publication = scheduled.publication;
        assert!(publication.frame.is_none() && publication.retry);
        assert!(!bridge.has_unacknowledged_frame());
        if bridge.session.as_ref().unwrap().is_drained() {
            break;
        }
        assert!(Instant::now() < timeout);
        thread::sleep(Duration::from_millis(10));
    }
    let (_, frame) = loop {
        if let Some(publication) = bridge
            .poll_channel_frame(epoch, true, SnapshotFormat::Channel)
            .unwrap()
        {
            break publication;
        }
        assert!(Instant::now() < timeout, "Channel scratch stayed busy");
        thread::sleep(Duration::from_millis(10));
    };
    let json: serde_json::Value = serde_json::from_str(&frame).unwrap();
    assert_eq!(json["stamp"]["session"], owner.session);
    let line: String = json["rows"][0]["cells"]
        .as_array()
        .unwrap()
        .iter()
        .map(|cell| cell["text"].as_str().unwrap())
        .collect();
    assert!(line.starts_with("OWNED WHILE CHANNEL IS BUSY"));
    assert!(bridge.has_unacknowledged_frame());
    bridge.close(epoch).unwrap();
}

#[test]
fn decoded_frame_pressure_drains_the_real_pty_and_recovers_the_same_attachment() {
    use jterm_engine::retained_bytes::RetainedBytesBudget;
    use std::{
        ffi::OsString,
        sync::Arc,
        thread,
        time::{Duration, Instant},
    };

    let capacity = 1024 * 1024;
    let budget = Arc::new(RetainedBytesBudget::new(capacity));
    let busy = budget.reserve(capacity).unwrap();
    let mut bridge = LiveBridge {
        frame_budget_override: Some(Arc::clone(&budget)),
        ..LiveBridge::local_desktop()
    };
    let argv = ["/bin/sh", "-c", "printf 'AFTER FRAME PRESSURE'"].map(OsString::from);
    let epoch = bridge
        .open_prepared_editor(4, 40, &argv, &std::env::temp_dir(), &[])
        .unwrap();
    let owner = bridge.attachment(epoch).unwrap();
    assert!(bridge.resume(Some(&owner)).is_err());
    assert_eq!(bridge.attachment(epoch).unwrap(), owner);
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let scheduled = bridge
            .poll_encoded_channel_frame_scheduled(
                epoch,
                true,
                SnapshotFormat::Channel,
                BinaryChannelParts::default(),
            )
            .unwrap();
        assert!(scheduled.publication.frame.is_none());
        assert!(scheduled.publication.retry && scheduled.timed_publication_retry);
        assert!(!bridge.has_unacknowledged_frame());
        if bridge.status(epoch).unwrap().drained {
            break;
        }
        assert!(Instant::now() < deadline, "PTY did not drain");
        thread::sleep(Duration::from_millis(10));
    }
    drop(busy);
    let (revision, frame) = bridge
        .poll_channel_frame(epoch, true, SnapshotFormat::Channel)
        .unwrap()
        .unwrap();
    let frame: serde_json::Value = serde_json::from_str(&frame).unwrap();
    assert_eq!(frame["stamp"]["session"], owner.session);
    let line: String = frame["rows"][0]["cells"]
        .as_array()
        .unwrap()
        .iter()
        .map(|cell| cell["text"].as_str().unwrap())
        .collect();
    assert!(line.starts_with("AFTER FRAME PRESSURE"));
    let published_bytes = budget.usage().retained_bytes;
    assert!(published_bytes > 0);
    bridge
        .acknowledge_publication(epoch, revision.get())
        .unwrap();
    assert_eq!(bridge.attachment(epoch).unwrap(), owner);
    assert_eq!(budget.usage().retained_bytes, published_bytes);
    bridge.close(epoch).unwrap();
    assert_eq!(budget.usage().retained_bytes, 0);
}

#[test]
fn semantic_stream_reconnects_to_the_same_pty_after_lost_delta_and_ack() {
    let mut bridge = LiveBridge::default();
    let epoch = bridge.open(16, 80).unwrap();
    let original = bridge.attachment(epoch).unwrap();
    let Some(Update::Snapshot { frame }) = bridge.poll_update(epoch).unwrap() else {
        panic!("missing initial snapshot");
    };
    bridge.acknowledge(epoch, frame.revision).unwrap();
    write_owned_line(
        &mut bridge,
        epoch,
        b"TOKEN=STILL_RUNNING; stty -echo; printf '\\033[10;1H%s\\r\\n' INITIAL_DELTA\n",
    );

    let mut accepted = frame.revision;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    let unacknowledged = loop {
        assert!(
            std::time::Instant::now() < deadline,
            "visible delta missing"
        );
        match bridge.poll_update(epoch).unwrap() {
            Some(Update::Delta { frame }) => {
                assert_eq!(frame.base_revision, accepted);
                assert_eq!(frame.session, original.session);
                assert!(frame.rows.len() < 16);
                if frame.rows.iter().any(|row| {
                    row.cells
                        .iter()
                        .map(|cell| cell.text.as_str())
                        .collect::<String>()
                        .trim()
                        == "INITIAL_DELTA"
                }) {
                    let revision = frame.revision;
                    let delta_len = serde_json::to_vec(&Update::Delta { frame }).unwrap().len();
                    let current = bridge.flight.as_ref().unwrap();
                    let snapshot_len = serde_json::to_vec(&Update::Snapshot {
                        frame: from_engine(current, &original.session, epoch).unwrap(),
                    })
                    .unwrap()
                    .len();
                    assert!(delta_len < snapshot_len);
                    println!("{{\"delta_bytes\":{delta_len},\"snapshot_bytes\":{snapshot_len}}}");
                    break revision;
                }
                accepted = frame.revision;
                bridge.acknowledge(epoch, accepted).unwrap();
            }
            Some(Update::Snapshot { frame }) => {
                accepted = frame.revision;
                bridge.acknowledge(epoch, accepted).unwrap();
            }
            None => std::thread::sleep(std::time::Duration::from_millis(2)),
        }
    };
    assert!(bridge.poll_update(epoch).unwrap().is_none());

    let resumed = bridge.resume(Some(&original)).unwrap().unwrap();
    assert_eq!(resumed.owner.session, original.session);
    assert_eq!(resumed.owner.epoch, original.epoch);
    assert_ne!(resumed.owner.generation, original.generation);
    assert!(resumed.frame.revision >= unacknowledged);
    let retry = bridge.resume(Some(&original)).unwrap().unwrap();
    assert_eq!(retry.owner, resumed.owner);
    assert_eq!(retry.frame.revision, resumed.frame.revision);
    assert!(bridge.validate_attachment(&original).is_err());
    assert!(bridge.validate_input(&original).is_err());
    bridge.acknowledge(epoch, resumed.frame.revision).unwrap();
    assert!(bridge.resume(Some(&original)).is_err());

    assert_eq!(bridge.validate_input(&resumed.owner).unwrap(), epoch);
    write_owned_line(
        &mut bridge,
        epoch,
        b"printf '\\033[12;1H%s\\r\\n' \"$TOKEN\"\n",
    );
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
    loop {
        assert!(
            std::time::Instant::now() < deadline,
            "shell variable did not survive"
        );
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
            if frame.rows.iter().any(|row| {
                row.iter()
                    .map(|cell| cell.text.as_str())
                    .collect::<String>()
                    .trim()
                    == "STILL_RUNNING"
            }) {
                break;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(2));
    }

    bridge.resize(epoch, 12, 72).unwrap();
    let Some(Update::Snapshot { frame }) = bridge.poll_update(epoch).unwrap() else {
        panic!("layout change must send a snapshot");
    };
    assert_eq!((frame.rows.len(), frame.cols), (12, 72));
    bridge.detach(&resumed.owner).unwrap();
    assert!(bridge.validate_attachment(&resumed.owner).is_err());
    let view_only = bridge.resume(None).unwrap().unwrap();
    assert_eq!(view_only.owner.session, original.session);
    assert!(bridge.validate_input(&view_only.owner).is_err());
    assert_eq!(bridge.validate_attachment(&view_only.owner).unwrap(), epoch);
    bridge.close(epoch).unwrap();
}

fn write_owned_line(bridge: &mut LiveBridge, epoch: u32, line: &[u8]) {
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(3);
    let mut remaining = line;
    while !remaining.is_empty() {
        assert!(
            std::time::Instant::now() < deadline,
            "test PTY write stalled"
        );
        let written = bridge.write(epoch, remaining).unwrap();
        remaining = &remaining[written..];
        if written == 0 {
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
    }
}
#[test]
fn resize_repaint_updates_the_pty_before_publishing_and_caps_the_hold() {
    let start = Instant::now();
    let mut repaint = ResizeRepaint::new(start);
    repaint.extend(start + RESIZE_LIMIT - Duration::from_millis(1));
    assert!(repaint.held(start + RESIZE_LIMIT - Duration::from_millis(1)));
    assert!(!repaint.held(start + RESIZE_LIMIT));

    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge.open(4, 80).unwrap();
    let initial = bridge.recover_frame(epoch).unwrap();
    bridge.acknowledge(epoch, initial.revision).unwrap();
    bridge.resize(epoch, 8, 100).unwrap();
    let live = bridge.session.as_ref().unwrap().terminal().frame().unwrap();
    assert_eq!((live.rows().len(), live.cols()), (8, 100));

    // Use an explicit deadline so scheduler pauses do not change the test.
    bridge.resize_repaint.as_mut().unwrap().quiet_at = Instant::now() + Duration::from_secs(10);
    assert_eq!(
        bridge.current_snapshot().unwrap().stamp().revision,
        u64::from(initial.revision)
    );
    assert!(bridge.poll(epoch).unwrap().is_none());
    bridge.resize_repaint.as_mut().unwrap().quiet_at = Instant::now();

    let repainted = bridge.poll(epoch).unwrap().unwrap();
    assert_eq!((repainted.rows.len(), repainted.cols), (8, 100));
    bridge.close(epoch).unwrap();
}

#[test]
fn clipboard_writes_follow_exact_authorized_owner_and_retire_pending_effects() {
    fn spoofing(ch: char) -> bool {
        ch == '\u{202e}'
    }
    fn emit(bridge: &mut LiveBridge, bytes: &[u8], marker: &str) {
        let session = bridge.session.as_mut().unwrap();
        session.submit_input(bytes.to_vec()).unwrap();
        let deadline = Instant::now() + Duration::from_secs(5);
        while !session.terminal().visible_text().contains(marker) {
            assert!(
                Instant::now() < deadline,
                "clipboard fixture did not execute"
            );
            session.drive().unwrap();
            std::thread::sleep(Duration::from_millis(2));
        }
    }
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge.open(12, 100).unwrap();
    bridge.configure_clipboard_write(false, spoofing);
    let frame = bridge.recover_frame(epoch).unwrap();
    bridge.acknowledge(epoch, frame.revision).unwrap();
    let owner = bridge.attachment(epoch).unwrap();
    emit(
        &mut bridge,
        b"printf '\\033]52;c;QkxPQ0tFRA==\\007'; printf 'DENIED_%s\\n' DONE\n",
        "DENIED_DONE",
    );
    assert!(bridge.take_clipboard_write(&owner).unwrap().is_none());
    bridge.configure_clipboard_write(true, spoofing);
    emit(
        &mut bridge,
        b"printf '\\033]52;c;YXBwcm92ZWQg5Lit5paH\\007'; printf 'ALLOWED_%s\\n' DONE\n",
        "ALLOWED_DONE",
    );
    assert_eq!(
        bridge.take_clipboard_write(&owner).unwrap().as_deref(),
        Some("approved 中文")
    );
    assert!(bridge.take_clipboard_write(&owner).unwrap().is_none());
    emit(
        &mut bridge,
        b"printf '\\033]52;c;TEFURQ==\\007'; printf 'PENDING_%s\\n' DONE\n",
        "PENDING_DONE",
    );
    bridge.retire_clipboard_write();
    bridge.configure_clipboard_write(true, spoofing);
    assert!(bridge.take_clipboard_write(&owner).unwrap().is_none());
    bridge.detach(&owner).unwrap();
    assert!(bridge.take_clipboard_write(&owner).is_err());
    bridge.close(epoch).unwrap();
}

#[test]
fn desktop_startup_command_preserves_exact_argv_cwd_and_environment() {
    use std::ffi::OsString;
    let owned = tempfile::tempdir().unwrap();
    let directory = owned.path().join("working directory");
    std::fs::create_dir(&directory).unwrap();
    let report = owned.path().join("report.txt");
    let literal = "literal ; $(never execute) 中文";
    let argv = vec![
        OsString::from("/bin/sh"),
        OsString::from("-c"),
        OsString::from(
            r#"test -z "$JTERM_JVIDE_TUI$JTERM_JVIDE_BACKGROUND" || exit 9
printf '%s\n' "$PWD" "$HOME" "$1" "$TERM_PROGRAM" "$TERM_PROGRAM_VERSION" > "$2"
IFS= read -r release && [ "$release" = release ] || exit 8
exit 7"#,
        ),
        OsString::from("aether-explicit"),
        OsString::from(literal),
        report.clone().into_os_string(),
    ];
    let mut bridge = LiveBridge::local_desktop();
    assert!(bridge
        .open_desktop_command(
            8,
            80,
            &["/nonexistent/aether-command".into()],
            &directory,
            None,
            "test"
        )
        .is_err());
    let epoch = bridge
        .open_desktop_command(8, 80, &argv, &directory, None, "test")
        .unwrap();
    assert_eq!(epoch, 1);
    let session = bridge.session.as_mut().unwrap();
    // Keep the child running until its PID has been observed.
    let pid = session.child_pid().unwrap();
    assert!(pid > 0);
    assert_eq!(session.write(b"release\n").unwrap(), b"release\n".len());
    let deadline = Instant::now() + Duration::from_secs(5);
    while !session.is_drained() {
        assert!(Instant::now() < deadline, "startup command did not finish");
        session.drive().unwrap();
        std::thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(session.exit_code(), Some(7));
    let lines = std::fs::read_to_string(&report).unwrap();
    assert_eq!(
        lines.lines().collect::<Vec<_>>(),
        vec![
            directory.to_str().unwrap(),
            &std::env::var("HOME").unwrap(),
            literal,
            "aether",
            "test"
        ]
    );
    bridge.close(epoch).unwrap();
    assert!(bridge
        .open_desktop_command(8, 80, &argv, &directory, None, "test")
        .is_err());
}

#[test]
fn remote_launcher_uses_the_next_tab_epoch_without_local_shell_integration() {
    let mut bridge = LiveBridge::local_desktop_after(7);
    // A local stand-in emits plausible remote cwd and command markers.
    let argv = [
            "/bin/sh",
            "-c",
            r#"test -z "$JTERM_JVIDE_TUI$JTERM_JVIDE_BACKGROUND" || exit 9
printf '\033]7;file://localhost/remote\007\033]133;A\007$ \033]133;B\007\033]133;C;id=fake;command=remote\007\033]133;D;0;id=fake\007\n'
printf 'REMOTE:%s:%s:%s:%s\n' "$PWD" "$JSH_SESSION_ID" "$1" "$TERM_PROGRAM"
IFS= read -r reply"#,
            "fixture",
            "literal ; argument",
        ].map(std::ffi::OsString::from);
    assert!(bridge
        .open_desktop_command(8, 80, &argv, std::path::Path::new("/"), None, "test")
        .is_err());
    let epoch = bridge
        .open_remote_command(8, 80, &argv, None, "test")
        .unwrap();
    assert_eq!(epoch, 8);
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        bridge.pump_attached_io(epoch).unwrap();
        if bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .visible_text()
            .contains("REMOTE:/::literal ; argument:aether")
        {
            break;
        }
        assert!(
            Instant::now() < deadline,
            "remote fixture did not report its launch"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    let owner = bridge.attachment(epoch).unwrap();
    assert_eq!(
        bridge.close_work(&owner).unwrap().reason,
        "explicit_command"
    );
    assert_eq!(
        bridge.observed_shell_directory(epoch).unwrap().as_deref(),
        Some(std::path::Path::new("/"))
    );
    assert!(!bridge.status(epoch).unwrap().command_blocks_enabled);
    assert!(bridge.command_activity(epoch).unwrap().prompt.is_none());
    assert!(bridge
        .journal_completed_commands(epoch, 0)
        .unwrap()
        .is_empty());
    let (_, frame) = bridge
        .poll_channel_frame(epoch, true, SnapshotFormat::Channel)
        .unwrap()
        .unwrap();
    let wire: serde_json::Value = serde_json::from_str(&frame).unwrap();
    assert_eq!(wire["stamp"]["epoch"], "8");
    bridge.close(epoch).unwrap();
}

#[test]
fn local_alternate_scroll_wheel_uses_current_key_modes_and_painted_stamp() {
    use std::{ffi::OsString, path::Path};
    let argv = [
        "/usr/bin/python3",
        "-c",
        r#"
import os,tty
tty.setraw(0)
def expect(want):
 got=b''
 while len(got)<len(want): got+=os.read(0,len(want)-len(got))
 assert got==want,got
os.write(1,b'\x1b[?1049h\x1b[?1007hALT')
expect(b'\x1b[A\x1b[B')
os.write(1,b'\x1b[?1hMODE')
expect(b'\x1bOA')
os.write(1,b'\x1b[?1007lOFF')
expect(b'!')
os.write(1,b'\x1b[?1007h\x1b[?1002;1006hTRACK')
expect(b'\x1b[<64;3;2M')
os.write(1,b'\x1b[?1002;1006l\x1b[?1049lPRIMARY')
expect(b'.')
"#,
    ]
    .map(OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(4, 40, &argv, Path::new("/"), &[])
        .unwrap();
    let wait = |bridge: &mut LiveBridge, marker: &str| {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            bridge.pump_unpublished().unwrap();
            let frame = bridge.recover_frame(epoch).unwrap();
            bridge.acknowledge(epoch, frame.revision).unwrap();
            if bridge
                .session
                .as_ref()
                .unwrap()
                .terminal()
                .visible_text()
                .contains(marker)
            {
                break;
            }
            assert!(Instant::now() < deadline, "missing {marker}");
            std::thread::sleep(Duration::from_millis(2));
        }
    };
    let report = |view: &serde_json::Value, kind: &str, button: Option<&str>| {
        serde_json::from_value::<MouseReport>(serde_json::json!({"layout":view["layout"],"revision":view["revision"],"generation":view["generation"],"row":1,"col":2,"kind":kind,"button":button,"alt":false,"ctrl":false})).unwrap()
    };
    wait(&mut bridge, "ALT");
    assert!(bridge.mouse_view(epoch).unwrap().is_none());
    let view = serde_json::to_value(bridge.alternate_scroll_view(epoch).unwrap().unwrap()).unwrap();
    assert_eq!(view.as_object().unwrap().len(), 3);
    assert!(!bridge
        .mouse(epoch, report(&view, "press", Some("left")))
        .unwrap());
    assert!(bridge
        .mouse(epoch, report(&view, "wheel_up", None))
        .unwrap());
    assert!(bridge
        .mouse(epoch, report(&view, "wheel_down", None))
        .unwrap());
    wait(&mut bridge, "MODE");
    assert!(!bridge
        .mouse(epoch, report(&view, "wheel_up", None))
        .unwrap());
    let current =
        serde_json::to_value(bridge.alternate_scroll_view(epoch).unwrap().unwrap()).unwrap();
    assert_ne!(view["generation"], current["generation"]);
    assert!(bridge
        .mouse(epoch, report(&current, "wheel_up", None))
        .unwrap());
    wait(&mut bridge, "OFF");
    assert!(bridge.alternate_scroll_view(epoch).unwrap().is_none());
    assert!(!bridge
        .mouse(epoch, report(&current, "wheel_up", None))
        .unwrap());
    bridge.text(epoch, "!").unwrap();
    wait(&mut bridge, "TRACK");
    assert!(bridge.alternate_scroll_view(epoch).unwrap().is_none());
    let mouse = serde_json::to_value(bridge.mouse_view(epoch).unwrap().unwrap()).unwrap();
    assert!(bridge
        .mouse(epoch, report(&mouse, "wheel_up", None))
        .unwrap());
    wait(&mut bridge, "PRIMARY");
    assert!(bridge.alternate_scroll_view(epoch).unwrap().is_none());
    assert!(!bridge
        .mouse(epoch, report(&view, "wheel_up", None))
        .unwrap());
    bridge.close(epoch).unwrap();
}

#[test]
fn editor_tab_and_picker_reports_match_the_observed_row_and_use_the_negotiated_encoding() {
    let argv = [
        "/bin/sh",
        "-c",
        "stty raw -echo; printf '\\033[?1049h\\033[?1002;1006hA'; \
         dd bs=1 count=1 >/dev/null 2>&1; printf '\\033[HB'; \
         dd bs=1 count=1 >/dev/null 2>&1; printf '\\033[2;1HC'; \
         od -An -v -tx1 -N74 | tr -d ' \\n'",
    ]
    .map(std::ffi::OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(6, 100, &argv, &std::env::temp_dir(), &[])
        .unwrap();
    let owner = bridge.attachment(epoch).unwrap();
    let until = Instant::now() + Duration::from_secs(4);
    let observe = |bridge: &mut LiveBridge, row: usize, marker: &str| loop {
        assert!(Instant::now() < until);
        bridge.pump_unpublished().unwrap();
        if bridge.observe_frame(epoch, None).unwrap().unwrap().rows[row][0].text == marker {
            break bridge
                .observe_channel_with_base(
                    epoch,
                    None,
                    SnapshotFormat::Channel,
                    Default::default(),
                    true,
                    None,
                )
                .unwrap();
        }
        std::thread::sleep(Duration::from_millis(5));
    };
    let (first, old) = observe(&mut bridge, 0, "A");
    bridge.text(epoch, "x").unwrap();
    let (second, view) = observe(&mut bridge, 0, "B");
    let observed = [view, old];
    let stale = first.frame.unwrap().0;
    let revision = second.frame.unwrap().0;
    // The old top row must be rejected even if still in flight. An unrelated
    // repaint below the new tabline must leave the new target usable.
    bridge.text(epoch, "y").unwrap();
    let (third, live) = observe(&mut bridge, 1, "C");
    // The picker row changed while the same tabline stayed usable.
    for (stamp, size, cell, motion) in [
        (stale, (6, 100), (0, 0), EditorMouse::Click),
        (revision, (6, 99), (0, 1), EditorMouse::Click),
        (revision, (6, 100), (1, 3), EditorMouse::WheelDown),
        (revision, (6, 100), (0, 2), EditorMouse::Click),
    ] {
        bridge
            .editor_pointer(&owner, &observed, stamp, size, cell, motion)
            .unwrap();
    }
    let current = third.frame.unwrap().0;
    let shown = [live];
    for motion in [
        EditorMouse::Click,
        EditorMouse::Click,
        EditorMouse::WheelUp,
        EditorMouse::WheelDown,
    ] {
        bridge
            .editor_pointer(&owner, &shown, current, (6, 100), (1, 3), motion)
            .unwrap();
    }
    while bridge.pump_unpublished().unwrap() {
        assert!(Instant::now() < until);
        std::thread::sleep(Duration::from_millis(5));
    }
    let report = bridge.observe_frame(epoch, None).unwrap().unwrap();
    let output: String = report
        .rows
        .iter()
        .flatten()
        .map(|cell| cell.text.trim())
        .collect();
    let expected: String = concat!(
        "\x1b[<0;3;1M\x1b[<0;3;1m",
        "\x1b[<0;4;2M\x1b[<0;4;2m",
        "\x1b[<0;4;2M\x1b[<0;4;2m",
        "\x1b[<64;4;2M\x1b[<65;4;2M",
    )
    .bytes()
    .map(|byte| format!("{byte:02x}"))
    .collect();
    assert!(output.contains(&expected), "{output}");
    bridge.close(epoch).unwrap();
}

#[test]
fn local_mouse_uses_the_published_surface_and_delivers_real_pty_reports() {
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge.open(6, 100).unwrap();
    let command =
        b"stty -echo -icanon min 1 time 0; printf '\\033[?1002;1006h'; od -An -v -w18 -tx1 -N18\n";
    write_owned_line(&mut bridge, epoch, command);
    let deadline = Instant::now() + Duration::from_secs(4);
    let view = loop {
        assert!(Instant::now() < deadline, "mouse mode never appeared");
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        if let Some(view) = bridge.mouse_view(epoch).unwrap() {
            break serde_json::to_value(view).unwrap();
        }
        std::thread::sleep(Duration::from_millis(2));
    };
    assert_eq!(view["tracking"], "drag");
    let report = |kind: &str, layout: &serde_json::Value, generation: u64| {
        serde_json::from_value::<MouseReport>(serde_json::json!({
            "layout": layout, "revision": view["revision"], "generation": generation,
            "row": 1, "col": 2, "kind": kind, "button": "left", "alt": false, "ctrl": false,
        }))
        .unwrap()
    };
    let generation = view["generation"].as_u64().unwrap();
    assert!(!bridge
        .mouse(epoch, report("press", &view["layout"], generation + 1))
        .unwrap());
    assert!(!bridge
        .mouse(epoch, report("release", &view["layout"], generation))
        .unwrap());
    assert!(bridge
        .mouse(epoch, report("press", &view["layout"], generation))
        .unwrap());
    assert!(bridge
        .mouse(epoch, report("release", &view["layout"], generation))
        .unwrap());

    let expected = "1b 5b 3c 30 3b 33 3b 32 4d 1b 5b 3c 30 3b 33 3b 32 6d";
    loop {
        assert!(
            Instant::now() < deadline,
            "mouse reports did not reach the real PTY"
        );
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
            if frame.rows.iter().any(|row| {
                row.iter()
                    .map(|cell| cell.text.as_str())
                    .collect::<String>()
                    .contains(expected)
            }) {
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    bridge.resize(epoch, 8, 100).unwrap();
    assert!(!bridge
        .mouse(epoch, report("press", &view["layout"], generation))
        .unwrap());
    bridge.close(epoch).unwrap();
}

#[test]
fn pixel_mouse_validates_positions_and_retires_a_held_button_on_pixel_resize() {
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_with_window_pixels(
            6,
            128,
            false,
            Some(ViewportPixels {
                width: 1536,
                height: 144,
            }),
        )
        .unwrap();
    let expected_bytes = b"\x1b[<0;1;1M\x1b[<0;3072;288M\x1b[<0;3072;288m";
    let command = format!(
        "stty -echo -icanon min 1 time 0; printf '\\033[?1002;1016h'; od -An -v -w{0} -tx1 -N{0}\n",
        expected_bytes.len()
    );
    write_owned_line(&mut bridge, epoch, command.as_bytes());
    let deadline = Instant::now() + Duration::from_secs(4);
    let poll_view = |bridge: &mut LiveBridge| loop {
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        if let Some(view) = bridge.mouse_view(epoch).unwrap() {
            break serde_json::to_value(view).unwrap();
        }
        assert!(Instant::now() < deadline, "missing pixel mouse view");
        std::thread::sleep(Duration::from_millis(2));
    };
    let before = poll_view(&mut bridge);
    assert_eq!(
        before["pixels"],
        serde_json::json!({"width":1536,"height":144})
    );
    let report = |view: &serde_json::Value, kind: &str, position: serde_json::Value| {
        serde_json::from_value::<MouseReport>(serde_json::json!({
                "layout": view["layout"], "revision": view["revision"], "generation": view["generation"],
                "row": 0, "col": 0, "kind": kind, "button": "left", "alt": false, "ctrl": false,
                "pixels": position,
            }))
            .unwrap()
    };
    let origin = serde_json::json!({"x":0,"y":0});
    assert!(!bridge
        .mouse(epoch, report(&before, "press", serde_json::Value::Null))
        .unwrap());
    assert!(!bridge
        .mouse(
            epoch,
            report(&before, "press", serde_json::json!({"x":1536,"y":0}))
        )
        .unwrap());
    assert!(bridge
        .mouse(epoch, report(&before, "press", origin.clone()))
        .unwrap());
    bridge
        .set_window_pixels(
            epoch,
            before["layout"].as_str().unwrap().parse().unwrap(),
            6,
            128,
            ViewportPixels {
                width: 3072,
                height: 288,
            },
        )
        .unwrap();
    let after = poll_view(&mut bridge);
    assert_eq!(after["layout"], before["layout"]);
    assert_ne!(after["generation"], before["generation"]);
    assert_eq!(
        after["pixels"],
        serde_json::json!({"width":3072,"height":288})
    );
    assert!(!bridge
        .mouse(epoch, report(&before, "release", origin))
        .unwrap());
    let corner = serde_json::json!({"x":3071,"y":287});
    assert!(bridge
        .mouse(epoch, report(&after, "press", corner.clone()))
        .unwrap());
    assert!(bridge
        .mouse(epoch, report(&after, "release", corner))
        .unwrap());
    let expected = expected_bytes
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<Vec<_>>()
        .join(" ");
    loop {
        assert!(
            Instant::now() < deadline,
            "missing pointer reports from the PTY"
        );
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        if bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .visible_text()
            .contains(&expected)
        {
            break;
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    bridge.close(epoch).unwrap();
}

#[test]
fn x10_clicks_reach_the_pty_without_a_held_button() {
    use std::{ffi::OsString, path::Path};

    let child = r#"
import os, tty
tty.setraw(0)
def expect(expected):
    got = b''
    while len(got) < len(expected):
        chunk = os.read(0, len(expected) - len(got))
        assert chunk
        got += chunk
    assert got == expected, got
os.write(1, b'\x1b[?9hREADY')
expect(b'\x1b[M\x20\x23\x22\x1b[M\x22\x23\x22')
os.write(1, b'\x1b[?1000;1006h\rNORMAL')
expect(b'\x1b[<16;3;2M\x1b[<16;3;2m')
# Reenable X10 after clearing normal mouse tracking.
os.write(1, b'\x1b[?1000l\x1b[?9h\rX10 AGAIN')
expect(b'\x1b[<1;3;2M')
"#;
    let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(4, 24, &argv, Path::new("/"), &[])
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let poll_view = |bridge: &mut LiveBridge, marker: &str| loop {
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        if bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .visible_text()
            .contains(marker)
        {
            if let Some(view) = bridge.mouse_view(epoch).unwrap() {
                break serde_json::to_value(view).unwrap();
            }
        }
        assert!(
            Instant::now() < deadline,
            "mouse view did not reach {marker}"
        );
        std::thread::sleep(Duration::from_millis(1));
    };
    let send = |bridge: &mut LiveBridge,
                view: &serde_json::Value,
                kind: &str,
                button: Option<&str>| {
        let report = serde_json::from_value::<MouseReport>(serde_json::json!({
                "layout": view["layout"], "revision": view["revision"], "generation": view["generation"],
                "row": 1, "col": 2, "kind": kind, "button": button, "alt": false, "ctrl": true,
            })).unwrap();
        bridge.mouse(epoch, report).unwrap()
    };
    let initial = poll_view(&mut bridge, "READY");
    assert_eq!(initial["tracking"], "press_only");
    assert!(send(&mut bridge, &initial, "press", Some("left")));
    assert!(!send(&mut bridge, &initial, "release", Some("left")));
    assert!(!send(&mut bridge, &initial, "motion", None));
    assert!(!send(&mut bridge, &initial, "wheel_down", None));
    assert!(send(&mut bridge, &initial, "press", Some("right")));

    let normal = poll_view(&mut bridge, "NORMAL");
    assert_eq!(normal["tracking"], "button");
    assert_ne!(normal["generation"], initial["generation"]);
    assert!(send(&mut bridge, &normal, "press", Some("left")));
    assert!(send(&mut bridge, &normal, "release", Some("left")));

    let restored = poll_view(&mut bridge, "X10 AGAIN");
    assert_eq!(restored["tracking"], "press_only");
    assert_ne!(restored["generation"], normal["generation"]);
    assert!(send(&mut bridge, &restored, "press", Some("middle")));
    while bridge.pump_attached_io(epoch).unwrap() {
        assert!(Instant::now() < deadline, "X10 round trip did not finish");
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(bridge.session.as_ref().unwrap().exit_code(), Some(0));
}

#[test]
fn held_mouse_release_reaches_pty_and_mode_round_trip_retires_old_gesture() {
    use std::{ffi::OsString, path::Path};

    let child = r#"
import os, tty
tty.setraw(0)
def expect(expected):
    got = b''
    while len(got) < len(expected):
        chunk = os.read(0, len(expected) - len(got))
        assert chunk
        got += chunk
    assert got == expected, got
press = b'\x1b[<0;3;2M'
release = b'\x1b[<0;3;2m'
os.write(1, b'\x1b[?1002;1006hREADY')
expect(press)
os.write(1, b'\rNEWER')
expect(b'!')
os.write(1, b'\x1b[?2026h')
expect(release)
os.write(1, b'\x1b[?2026l\rAFTER')
expect(press)
os.write(1, b'\x1b[?1006l\x1b[?1006h')
expect(press)
expect(release)
"#;
    let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(4, 24, &argv, Path::new("/"), &[])
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let report = |view: &serde_json::Value, kind: &str, button: &str| {
        serde_json::from_value::<MouseReport>(serde_json::json!({
                "layout": view["layout"], "revision": view["revision"], "generation": view["generation"],
                "row": 1, "col": 2, "kind": kind, "button": button, "alt": false, "ctrl": false,
            }))
            .unwrap()
    };
    let poll_view = |bridge: &mut LiveBridge, marker: &str| loop {
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        if bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .visible_text()
            .contains(marker)
        {
            if let Some(view) = bridge.mouse_view(epoch).unwrap() {
                break serde_json::to_value(view).unwrap();
            }
        }
        assert!(
            Instant::now() < deadline,
            "mouse view did not reach {marker}"
        );
        std::thread::sleep(Duration::from_millis(1));
    };

    let pressed = poll_view(&mut bridge, "READY");
    assert!(bridge
        .mouse(epoch, report(&pressed, "press", "left"))
        .unwrap());
    let newer = poll_view(&mut bridge, "NEWER");
    assert_ne!(pressed["revision"], newer["revision"]);
    bridge
        .session
        .as_mut()
        .unwrap()
        .submit_input(vec![b'!'])
        .unwrap();
    while !bridge
        .session
        .as_ref()
        .unwrap()
        .terminal()
        .publication_held()
    {
        bridge.pump_attached_io(epoch).unwrap();
        assert!(
            Instant::now() < deadline,
            "missing synchronized output hold"
        );
        std::thread::sleep(Duration::from_millis(1));
    }
    assert!(bridge.mouse_view(epoch).unwrap().is_none());
    assert!(!bridge
        .mouse(epoch, report(&newer, "motion", "left"))
        .unwrap());
    assert!(!bridge
        .mouse(epoch, report(&pressed, "release", "right"))
        .unwrap());
    assert!(bridge
        .mouse(epoch, report(&pressed, "release", "left"))
        .unwrap());

    let after = poll_view(&mut bridge, "AFTER");
    assert!(bridge
        .mouse(epoch, report(&after, "press", "left"))
        .unwrap());
    let next = loop {
        let view = poll_view(&mut bridge, "AFTER");
        if view["generation"] != after["generation"] {
            break view;
        }
        assert!(Instant::now() < deadline, "missing in-batch mode change");
        std::thread::sleep(Duration::from_millis(1));
    };
    assert_eq!(after["revision"], next["revision"]);
    assert_eq!(after["tracking"], next["tracking"]);
    assert!(!bridge
        .mouse(epoch, report(&after, "release", "left"))
        .unwrap());
    assert!(bridge.mouse(epoch, report(&next, "press", "left")).unwrap());
    assert!(bridge
        .mouse(epoch, report(&next, "release", "left"))
        .unwrap());
    while bridge.pump_attached_io(epoch).unwrap() {
        assert!(Instant::now() < deadline, "mouse round trip did not finish");
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(bridge.session.as_ref().unwrap().exit_code(), Some(0));
}

#[test]
fn local_focus_reports_follow_live_modes_and_the_attachment_lease() {
    use std::{ffi::OsString, path::Path};
    let child = r#"
import os, tty
tty.setraw(0)
def expect(want):
    got = b''
    while len(got) < len(want):
        got += os.read(0, len(want) - len(got))
    assert got == want, got
os.write(1, b'\x1b[?1004hREADY')
expect(b'\x1b[I\x1b[O')
os.write(1, b'\x1b[?1004lDISABLED')
expect(b'!')
os.write(1, b'\x1b[?1004hENABLED')
expect(b'\x1b[I')
os.write(1, b'DONE')
expect(b'\x1b[O')
os.write(1, b'RECOVERED')
expect(b'\x1b[I')
os.write(1, b'REFOCUSED')
expect(b'\x1b[O')
os.write(1, b'RETIRED')
"#;
    let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(4, 80, &argv, Path::new("/"), &[])
        .unwrap();
    let owner = bridge.attachment(epoch).unwrap();
    let wait = |bridge: &mut LiveBridge, marker: &str| {
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            bridge.pump_unpublished().unwrap();
            if bridge
                .session
                .as_ref()
                .unwrap()
                .terminal()
                .visible_text()
                .contains(marker)
            {
                break;
            }
            assert!(Instant::now() < deadline, "missing {marker}");
            std::thread::sleep(Duration::from_millis(2));
        }
    };
    wait(&mut bridge, "READY");
    let snapshot = bridge.recover_frame(epoch).unwrap();
    bridge.acknowledge(epoch, snapshot.revision).unwrap();
    bridge
        .raw
        .write(owner.clone(), b"raw".to_vec(), |_| Ok(0))
        .unwrap();
    assert!(bridge.focus(epoch, true).unwrap_err().contains("raw input"));
    bridge.raw = RawSuffix::default();
    assert!(bridge.focus(epoch, true).unwrap());
    assert!(!bridge.focus(epoch, true).unwrap());
    assert!(bridge.focus(epoch, false).unwrap());
    wait(&mut bridge, "DISABLED");
    assert!(!bridge.focus(epoch, true).unwrap());
    assert!(!bridge.focus(epoch, false).unwrap());
    bridge.text(epoch, "!").unwrap();
    wait(&mut bridge, "ENABLED");
    assert!(bridge.focus(epoch, true).unwrap());
    wait(&mut bridge, "DONE");
    // Focus drains must leave the child output available for publication.
    let frame = bridge.recover_frame(epoch).unwrap();
    assert!(frame.rows.iter().flatten().any(|cell| cell.text == "D"));
    let resumed = bridge.resume(Some(&owner)).unwrap().unwrap();
    assert!(bridge.validate_logical_input(&owner).is_err());
    wait(&mut bridge, "RECOVERED");
    bridge.acknowledge(epoch, resumed.frame.revision).unwrap();
    assert!(bridge.focus(epoch, true).unwrap());
    wait(&mut bridge, "REFOCUSED");
    bridge.detach(&resumed.owner).unwrap();
    assert!(bridge.validate_logical_input(&owner).is_err());
    assert!(bridge.focus(epoch, false).is_err());
    wait(&mut bridge, "RETIRED");
    bridge.close(epoch).unwrap();
    assert!(bridge.focus(epoch, true).is_err());
}

#[test]
fn local_osc_colors_reach_pty_channel_history_and_held_recovery() {
    use crate::protocol_v4::{HistoryView, Update as ChannelUpdate};
    use std::{ffi::OsString, path::Path};

    let child = r#"
import os, tty
tty.setraw(0)
def expect(expected):
    got = b''
    while len(got) < len(expected):
        chunk = os.read(0, len(expected) - len(got))
        assert chunk
        got += chunk
    assert got == expected, got
os.write(1, b'\x1b[31mH\x1b[0m' + b'\r\n' * 4 + b'\x1b[H\x1b[31;4:2;58:5:1mA\x1b[0mB')
expect(b'!')
os.write(1, b'\x1b]10;#112233;#445566;#778899\x07\x1b]4;1;#abcdef\x07\x1b]10;?;?;?\x07')
expect(b'\x1b]10;rgb:1111/2222/3333\x07\x1b]11;rgb:4444/5555/6666\x07\x1b]12;rgb:7777/8888/9999\x07')
expect(b'+')
os.write(1, b'\x1b[?2026h\x1b]112\x07')
expect(b'-')
os.write(1, b'\x1b[?2026l')
"#;
    let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(4, 24, &argv, Path::new("/"), &[])
        .unwrap();
    let format = SnapshotFormat::ChannelImages;
    let deadline = Instant::now() + Duration::from_secs(5);
    let poll = |bridge: &mut LiveBridge| loop {
        if let Some((revision, json)) = bridge.poll_channel_frame(epoch, false, format).unwrap() {
            bridge.acknowledge(epoch, revision.get() as u32).unwrap();
            break serde_json::from_str::<ChannelUpdate>(&json).unwrap();
        }
        assert!(Instant::now() < deadline, "missing terminal Channel update");
        std::thread::sleep(Duration::from_millis(1));
    };
    while !bridge
        .session
        .as_ref()
        .unwrap()
        .terminal()
        .visible_text()
        .contains("AB")
    {
        poll(&mut bridge);
    }
    let initial = bridge.current_snapshot().unwrap();
    assert_eq!(
        initial.paint_colors().unwrap().effective_background(),
        (0x11, 0x18, 0x20)
    );
    bridge
        .session
        .as_mut()
        .unwrap()
        .submit_input(vec![b'!'])
        .unwrap();
    let (stamp, rows) = loop {
        let update = poll(&mut bridge);
        if let ChannelUpdate::Snapshot { stamp, rows, .. } = update {
            if stamp.cursor_color == Some((0x77, 0x88, 0x99).into()) {
                break (stamp, rows);
            }
        }
    };
    assert_eq!(rows[0].cells[0].text, "A");
    assert_eq!(rows[0].cells[0].foreground, "#abcdef");
    assert_eq!(rows[0].cells[0].underline_color.as_deref(), Some("#abcdef"));
    assert_eq!(rows[0].cells[1].foreground, "#112233");
    assert_eq!(rows[0].cells[1].background, "#445566");
    let history: HistoryView =
        serde_json::from_str(&bridge.history_projection(epoch, 0, None, 0).unwrap()).unwrap();
    assert_eq!(history.default_background, Some((0x44, 0x55, 0x66).into()));
    assert_eq!(history.rows[0].paint.cells[0].text, "H");
    assert_eq!(history.rows[0].paint.cells[0].foreground, "#abcdef");

    bridge
        .session
        .as_mut()
        .unwrap()
        .submit_input(vec![b'+'])
        .unwrap();
    while !bridge
        .session
        .as_ref()
        .unwrap()
        .terminal()
        .publication_held()
    {
        bridge.pump_attached_io(epoch).unwrap();
        assert!(
            Instant::now() < deadline,
            "application never entered synchronized output"
        );
        std::thread::sleep(Duration::from_millis(1));
    }
    let held = bridge
        .observe_channel_frame(epoch, None, format)
        .unwrap()
        .unwrap();
    assert_eq!(held.0, stamp.revision);
    let ChannelUpdate::Snapshot {
        stamp: held_stamp, ..
    } = serde_json::from_str(&held.1).unwrap()
    else {
        panic!("read-only recovery must return a snapshot");
    };
    assert_eq!(held_stamp.cursor_color, Some((0x77, 0x88, 0x99).into()));
    bridge
        .session
        .as_mut()
        .unwrap()
        .submit_input(vec![b'-'])
        .unwrap();
    let ChannelUpdate::Delta {
        stamp: next, rows, ..
    } = poll(&mut bridge)
    else {
        panic!("cursor-only reset must keep the accepted rows");
    };
    assert_eq!(next.cursor_color, Some((0x9a, 0xc6, 0xff).into()));
    assert!(rows.is_empty());
    while bridge.pump_attached_io(epoch).unwrap() {
        assert!(Instant::now() < deadline, "color round trip did not finish");
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(bridge.session.as_ref().unwrap().exit_code(), Some(0));
}

#[test]
fn local_theme_changes_authoritative_palette_and_preserves_osc_overrides() {
    use std::{
        ffi::OsString,
        path::Path,
        time::{Duration, Instant},
    };
    let child = "import os,time; os.write(1,b'\\x1b]4;1;#abcdef\\x07THEME_READY'); time.sleep(2)";
    let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(4, 24, &argv, Path::new("/"), &[])
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    while !bridge
        .session
        .as_ref()
        .unwrap()
        .terminal()
        .visible_text()
        .contains("THEME_READY")
    {
        bridge.pump_attached_io(epoch).unwrap();
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(1));
    }
    let before = bridge.session.as_ref().unwrap().terminal().frame().unwrap();
    let defaults = jterm_engine::colors::TerminalDefaultColors {
        foreground: (1, 2, 3),
        background: (4, 5, 6),
        cursor: (7, 8, 9),
        ansi: [(10, 11, 12); 16],
    };
    bridge.set_color_defaults(Some(defaults));
    let after = bridge.session.as_ref().unwrap().terminal().frame().unwrap();
    assert!(after.stamp().revision > before.stamp().revision);
    let colors = after.paint_colors().unwrap();
    assert_eq!(colors.effective_foreground(), (1, 2, 3));
    assert_eq!(colors.effective_background(), (4, 5, 6));
    assert_eq!(colors.palette_color(1), (0xab, 0xcd, 0xef));
    assert_eq!(colors.palette_color(2), (10, 11, 12));
    bridge.set_color_defaults(None);
    let reset = bridge.session.as_ref().unwrap().terminal().frame().unwrap();
    assert_eq!(
        reset.paint_colors().unwrap().effective_background(),
        (0x11, 0x18, 0x20)
    );
    assert_eq!(
        reset.paint_colors().unwrap().palette_color(1),
        (0xab, 0xcd, 0xef)
    );
    bridge.close(epoch).unwrap();
}

#[test]
fn real_pty_completed_cycle_publishes_before_next_hold_timeout() {
    use std::time::{Duration, Instant};
    let mut bridge = LiveBridge::default();
    let epoch = bridge.open(4, 80).unwrap();
    let first = bridge.poll(epoch).unwrap().unwrap();
    bridge.acknowledge(epoch, first.revision).unwrap();
    let command=b"stty -echo; printf '\\033[2J\\033[H\\033[?2026h\\101\\033[?2026l\\033[?2026h\\102'; read release; exit\n";
    write_owned_line(&mut bridge, epoch, command);
    let deadline = Instant::now() + Duration::from_secs(3);
    let complete = loop {
        assert!(Instant::now() < deadline);
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            if bridge
                .session
                .as_ref()
                .unwrap()
                .terminal()
                .publication_held()
            {
                break frame;
            }
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        std::thread::sleep(Duration::from_millis(1));
    };
    assert_eq!(complete.rows[0][0].text, "A");
    assert_eq!(complete.rows[0][1].text, " ");
    assert!(bridge
        .session
        .as_ref()
        .unwrap()
        .terminal()
        .visible_text()
        .contains("AB"));
    assert!(bridge.poll(epoch).unwrap().is_none());
    let recovered = bridge.recover_frame(epoch).unwrap();
    assert_eq!(complete.revision, recovered.revision);
    bridge.acknowledge(epoch, recovered.revision).unwrap();
    let live = loop {
        assert!(Instant::now() < deadline);
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            break frame;
        }
        std::thread::sleep(Duration::from_millis(1));
    };
    assert!(live.revision > complete.revision);
    assert_eq!(live.rows[0][1].text, "B");
    assert!(bridge.acknowledge(epoch, complete.revision).is_err());
    bridge.acknowledge(epoch, live.revision).unwrap();
    bridge.close(epoch).unwrap();
}
#[test]
fn real_pty_sync_holds_publication_but_drains_and_recovers_stable() {
    use std::time::{Duration, Instant};
    let mut bridge = LiveBridge::default();
    let epoch = bridge.open(8, 64).unwrap();
    let first = bridge.poll(epoch).unwrap().unwrap();
    bridge.acknowledge(epoch, first.revision).unwrap();
    let command =
            b"stty -echo; printf '\\033[?2026h\\123\\131\\116\\103\\137\\120\\101\\122\\124'; read release; printf '\\123\\131\\116\\103\\137\\105\\116\\104\\033[?2026l'; exit\n";
    write_owned_line(&mut bridge, epoch, command);
    let deadline = Instant::now() + Duration::from_secs(3);
    while !bridge
        .session
        .as_ref()
        .unwrap()
        .terminal()
        .publication_held()
    {
        assert!(Instant::now() < deadline);
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    assert!(bridge
        .session
        .as_ref()
        .unwrap()
        .terminal()
        .visible_text()
        .contains("SYNC_PART"));
    let stable = bridge.stable.as_ref().unwrap().stamp().revision as u32;
    assert!(bridge.poll(epoch).unwrap().is_none());
    let recovered = bridge.recover_frame(epoch).unwrap();
    assert_eq!(recovered.revision, stable);
    assert!(!recovered.rows.iter().any(|r| r
        .iter()
        .map(|c| c.text.as_str())
        .collect::<String>()
        .contains("SYNC_PART")));
    bridge.acknowledge(epoch, recovered.revision).unwrap();
    assert!(bridge.recover_frame(epoch + 1).is_err());
    write_owned_line(&mut bridge, epoch, b"done\n");
    let mut released = false;
    while !bridge.status(epoch).unwrap().drained {
        assert!(Instant::now() < deadline);
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            released |= frame.rows.iter().any(|r| {
                r.iter()
                    .map(|c| c.text.as_str())
                    .collect::<String>()
                    .contains("SYNC_PARTSYNC_END")
            });
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    assert!(released);
    bridge.close(epoch).unwrap();
}
#[test]
fn real_pty_pressure_lost_ack_and_full_recovery() {
    use std::time::{Duration, Instant};
    let mut bridge = LiveBridge::default();
    let epoch = bridge.open(8, 64).unwrap();
    let first = bridge.poll(epoch).unwrap().unwrap();
    let command = b"i=0; while [ $i -lt 1400 ]; do printf 'PRESSURE_%s\\n' \"$i\"; i=$((i+1)); done; printf 'FINAL_SENTINEL\\n'; exit\n";
    let mut at = 0;
    let deadline = Instant::now() + Duration::from_secs(15);
    while !bridge.status(epoch).unwrap().drained {
        assert!(Instant::now() < deadline, "PTY did not drain");
        if at < command.len() {
            at += bridge.write(epoch, &command[at..]).unwrap();
        }
        // Withheld ACK never stops bounded PTY draining or allocates queued frames.
        assert!(bridge.poll(epoch).unwrap().is_none());
        std::thread::sleep(Duration::from_millis(1));
    }
    assert_eq!(at, command.len());
    let recovered = bridge.recover_frame(epoch).unwrap();
    assert!(recovered.revision > first.revision);
    assert!(recovered.rows.iter().any(|row| row
        .iter()
        .map(|c| c.text.as_str())
        .collect::<String>()
        .contains("FINAL_SENTINEL")));
    assert_eq!(bridge.history(epoch, 0).unwrap().total_rows, 1024);
    assert!(bridge.acknowledge(epoch, first.revision).is_err());
    bridge.acknowledge(epoch, recovered.revision).unwrap();
    bridge.acknowledge(epoch, recovered.revision).unwrap();
    assert!(bridge.poll(epoch).unwrap().is_none());
    assert!(bridge.recover_frame(epoch + 1).is_err());
    bridge.close(epoch).unwrap();
}
#[test]
fn real_pty_begin_before_first_publication_recovers_initial_frame() {
    use std::time::{Duration, Instant};
    let mut bridge = LiveBridge::default();
    let epoch = bridge.open(4, 40).unwrap();
    let cmd = b"printf '\\033[?2026h'; read release; exit\n";
    write_owned_line(&mut bridge, epoch, cmd);
    let deadline = Instant::now() + Duration::from_secs(3);
    while !bridge
        .session
        .as_ref()
        .unwrap()
        .terminal()
        .publication_held()
    {
        assert!(Instant::now() < deadline);
        bridge.session.as_mut().unwrap().poll().unwrap();
        std::thread::sleep(Duration::from_millis(1));
    }
    assert!(bridge.poll(epoch).unwrap().is_none());
    let frame = bridge.recover_frame(epoch).unwrap();
    assert_eq!(frame.revision, 1);
    bridge.acknowledge(epoch, frame.revision).unwrap();
    bridge.close(epoch).unwrap();
}
#[test]
fn real_pty_final_drain_releases_unclosed_hold() {
    use std::time::{Duration, Instant};
    let mut bridge = LiveBridge::default();
    let epoch = bridge.open(4, 40).unwrap();
    let command = b"printf '\\033[?2026h\\104\\122\\101\\111\\116'; exit\n";
    write_owned_line(&mut bridge, epoch, command);
    let deadline = Instant::now() + Duration::from_secs(3);
    let mut drain_published = false;
    while !bridge.status(epoch).unwrap().drained {
        assert!(Instant::now() < deadline);
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            let has_final = frame.rows.iter().any(|r| {
                r.iter()
                    .map(|c| c.text.as_str())
                    .collect::<String>()
                    .contains("DRAIN")
            });
            if has_final {
                let status = bridge.status(epoch).unwrap();
                assert!(status.exited && status.drained);
                drain_published = true;
            }
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        std::thread::sleep(Duration::from_millis(1));
    }
    assert!(
        drain_published,
        "the final poll must paint before the client stops polling"
    );
    bridge.close(epoch).unwrap();
}
#[test]
fn real_pty_missing_end_releases_while_child_still_running() {
    use std::time::{Duration, Instant};
    let mut bridge = LiveBridge::default();
    let epoch = bridge.open(4, 48).unwrap();
    let start = Instant::now();
    write_owned_line(
        &mut bridge,
        epoch,
        b"printf '\\033[?2026h\\124\\111\\115\\105\\117\\125\\124'; read release; exit\n",
    );
    let mut saw_held = false;
    let retained_revision = loop {
        assert!(start.elapsed() < Duration::from_secs(3));
        let activity = bridge.pump_unpublished_with_activity().unwrap();
        if bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .publication_held()
        {
            saw_held = true;
            assert!(activity.retry);
        }
        let stable = bridge.stable.as_ref().unwrap();
        let frame = from_engine(stable, &bridge.id, epoch).unwrap();
        if frame.rows.iter().any(|row| {
            row.iter()
                .map(|cell| cell.text.as_str())
                .collect::<String>()
                .contains("TIMEOUT")
        }) {
            assert!(!activity.retry);
            break frame.revision;
        }
        std::thread::sleep(Duration::from_millis(1));
    };
    assert!(saw_held);
    assert!(start.elapsed() >= Duration::from_millis(250));
    assert!(!bridge.status(epoch).unwrap().exited);
    let frame = bridge.poll(epoch).unwrap().unwrap();
    assert_eq!(frame.revision, retained_revision);
    bridge.acknowledge(epoch, frame.revision).unwrap();
    bridge.close(epoch).unwrap();
}
#[test]
fn queue_admission_is_bounded_atomic_and_epoch_scoped() {
    let mut bridge = LiveBridge::default();
    let epoch = bridge.open(8, 64).unwrap();
    bridge.enqueue(epoch, vec![b'a'; 16384]).unwrap();
    assert!(bridge.key(epoch, "a", false, false, false).is_err());
    assert!(!bridge.session.as_ref().unwrap().input_idle());
    assert!(bridge.paste(epoch + 1, "hello").is_err());
    bridge.detach(&bridge.attachment(epoch).unwrap()).unwrap();
    assert!(bridge.session.as_ref().unwrap().input_idle());
    assert!(bridge.status(epoch).unwrap().write_error.is_none());
    bridge.close(epoch).unwrap();
    let next = bridge.open(8, 64).unwrap();
    assert!(bridge.session.as_ref().unwrap().input_idle());
    assert!(bridge.key(epoch, "a", false, false, false).is_err());
    bridge.key(next, "ArrowUp", false, false, false).unwrap();
    assert!(!bridge.session.as_ref().unwrap().input_idle());
    close_shell_fixture(&mut bridge, next);
}
#[test]
fn lifecycle_epoch_and_one_flight() {
    let mut bridge = LiveBridge::default();
    let epoch = bridge.open(8, 64).unwrap();
    assert!(bridge.open(8, 64).is_err());
    assert!(bridge.write(epoch + 1, b"x").is_err());
    assert!(bridge.status(epoch + 1).is_err());
    assert!(bridge.history(epoch + 1, 0).is_err());
    assert!(bridge.history(epoch, usize::MAX).is_err());
    assert_eq!(bridge.history(epoch, 0).unwrap().epoch, epoch);
    assert_eq!(bridge.status(epoch).unwrap().unsupported, "0");
    let frame = bridge.poll(epoch).unwrap().unwrap();
    assert_eq!(frame.session, bridge.attachment(epoch).unwrap().session);
    assert!(bridge.poll(epoch).unwrap().is_none());
    bridge.history(epoch, 0).unwrap();
    assert!(bridge.poll(epoch).unwrap().is_none());
    assert!(bridge.acknowledge(epoch, frame.revision + 1).is_err());
    bridge.acknowledge(epoch, frame.revision).unwrap();
    bridge.close(epoch).unwrap();
    assert!(bridge.write(epoch, b"x").is_err());
    let next = bridge.open(8, 64).unwrap();
    assert!(next > epoch);
    assert!(bridge.poll(epoch).is_err());
    close_shell_fixture(&mut bridge, next);
}
#[test]
fn shrinking_a_quiet_terminal_releases_search_pages_only_on_history_eviction() {
    let argv = [
        "/bin/sh",
        "-c",
        "printf '%s\\n' needle second third fourth fifth; read -r line",
    ]
    .map(std::ffi::OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(4, 40, &argv, std::path::Path::new("/"), &[])
        .unwrap();
    bridge.set_history_row_limit(3).unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while bridge.session.as_ref().unwrap().terminal().history_rows() < 2 {
        assert!(bridge.pump_attached_io(epoch).unwrap());
        assert!(Instant::now() < deadline, "history did not arrive");
        std::thread::sleep(Duration::from_millis(1));
    }
    let request = HistorySearchRequest {
        id: 1,
        query: "needle".into(),
        restart: true,
        match_case: true,
        regex: false,
        whole_word: false,
        direction: crate::history_search::SearchDirection::Older,
        reuse_page: None,
    };
    let hit = bridge
        .search_history(epoch, request, SnapshotFormat::ChannelImages)
        .unwrap();
    assert!(matches!(hit, HistorySearchResponse::Match { .. }));
    let page = bridge.history_search.as_ref().unwrap().first_page_weak();

    // Each shrink archives one more row. No poll or navigation may be
    // needed to release the page when the second shrink displaces needle.
    bridge.resize(epoch, 3, 40).unwrap();
    assert!(page.upgrade().is_some());
    bridge.resize(epoch, 2, 40).unwrap();
    assert!(page.upgrade().is_none());
    close_shell_fixture(&mut bridge, epoch);
}

#[test]
fn local_history_compact_offsets_are_opt_in_for_pagination_and_each_search_request() {
    use std::ffi::OsString;
    let argv = ["/bin/sh", "-c", "printf '%s\r\n' 'needle needle abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyz' tail tail tail"].map(OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(2, 80, &argv, std::path::Path::new("/"), &[])
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(3);
    while bridge.pump_attached_io(epoch).unwrap() {
        assert!(Instant::now() < deadline, "history child did not drain");
        std::thread::sleep(Duration::from_millis(1));
    }
    let version = crate::protocol_v4::IMAGE_VERSION;
    let legacy = bridge
        .history_projection_at_version(epoch, 0, None, 0, version)
        .unwrap();
    assert_eq!(
        legacy,
        bridge
            .history_projection_at_version_with_compact_offsets(epoch, 0, None, 0, version, false)
            .unwrap()
    );
    let compact = bridge
        .history_projection_at_version_with_compact_offsets(epoch, 0, None, 0, version, true)
        .unwrap();
    let legacy_value: serde_json::Value = serde_json::from_str(&legacy).unwrap();
    let compact_value: serde_json::Value = serde_json::from_str(&compact).unwrap();
    assert_eq!(legacy_value["text"], compact_value["text"]);
    assert!(legacy_value["rows"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row.get("text_offsets").is_some() && row.get("text_offset_runs").is_none()));
    assert!(compact_value["rows"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row.get("text_offset_runs").is_some()));
    for (restart, compact) in [(true, true), (false, false)] {
        let request = HistorySearchRequest {
            id: 1,
            query: "needle".into(),
            restart,
            match_case: true,
            regex: false,
            whole_word: false,
            direction: crate::history_search::SearchDirection::Older,
            reuse_page: None,
        };
        let response = if compact {
            bridge.search_history_with_compact_offsets(
                epoch,
                request,
                SnapshotFormat::ChannelImages,
                true,
            )
        } else {
            bridge.search_history(epoch, request, SnapshotFormat::ChannelImages)
        }
        .unwrap();
        let HistorySearchResponse::Match {
            projection: Some(projection),
            ..
        } = response
        else {
            panic!("missing match");
        };
        let value: serde_json::Value = serde_json::from_str(&projection).unwrap();
        assert_eq!(
            value["rows"]
                .as_array()
                .unwrap()
                .iter()
                .any(|row| row.get("text_offset_runs").is_some()),
            compact
        );
    }
}

#[test]
#[cfg(target_os = "linux")]
fn native_sidebar_double_click_requires_a_delivered_press_on_the_same_cell() {
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge.open(6, 80).unwrap();
    write_owned_line(
        &mut bridge,
        epoch,
        b"stty -echo -icanon; printf '\\033[?1049h\\033[?25l\\033[?1002;1006h'; cat >/dev/null\n",
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    let view = loop {
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        if let Some(view) = bridge.mouse_view(epoch).unwrap() {
            break serde_json::to_value(view).unwrap();
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(2));
    };
    assert!(bridge.focused_alternate_frame().is_none());
    bridge.focus(epoch, true).unwrap();
    assert!(bridge.focused_alternate_frame().is_some());
    let report = |kind: &str, row: usize, col: usize, ctrl: bool| {
        serde_json::from_value::<MouseReport>(serde_json::json!({
            "layout":view["layout"],"revision":view["revision"],"generation":view["generation"],
            "row":row,"col":col,"kind":kind,"button":"left","alt":false,"ctrl":ctrl,
        }))
        .unwrap()
    };
    assert!(report("press", 0, 3, true).plain_left_press().is_none());
    assert!(report("release", 0, 3, false).plain_left_press().is_none());
    for (row, next_row, next_col, double) in [
        (0, 0, 3, true),
        (2, 2, 3, true),
        (2, 3, 3, false),
        (2, 2, 4, false),
    ] {
        let press = report("press", row, 3, false).plain_left_press().unwrap();
        assert_eq!(bridge.native_press_cell(press), Some((row, 3, false)));
        assert!(bridge.mouse(epoch, report("press", row, 3, false)).unwrap());
        assert!(bridge.native_press_cell(press).is_none());
        assert!(bridge
            .mouse(epoch, report("release", row, 3, false))
            .unwrap());
        let next = report("press", next_row, next_col, false)
            .plain_left_press()
            .unwrap();
        assert_eq!(
            bridge.native_press_cell(next),
            Some((next_row, next_col, double))
        );
        assert_eq!(
            bridge.native_press_cell(next),
            Some((next_row, next_col, false))
        );
    }
    bridge.focus(epoch, false).unwrap();
    assert!(bridge.focused_alternate_frame().is_none());
    bridge.close(epoch).unwrap();
}

#[test]
#[cfg(target_os = "linux")]
fn preview_key_waits_only_for_a_live_focused_synchronized_redraw() {
    use std::{ffi::OsString, path::Path};

    // The child does not finish its redraw until the test observes the hold.
    let child = r#"
import os, tty
tty.setraw(0)
os.write(1, b'\x1b[?1049h\x1b[?25lA')
assert os.read(0, 1) == b'!'
os.write(1, b'\x1b[?2026h\rB')
assert os.read(0, 1) == b'+'
os.write(1, b'\rC\x1b[?2026l')
os.read(0, 1)
"#;
    let argv = ["/usr/bin/python3", "-c", child].map(OsString::from);
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge
        .open_prepared_editor(4, 24, &argv, Path::new("/"), &[])
        .unwrap();
    bridge.focus(epoch, true).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    let wait = || {
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(1));
    };
    let pid = loop {
        bridge.pump_attached_io(epoch).unwrap();
        if let Some((frame, pid)) = bridge.focused_alternate_frame() {
            assert_eq!(frame.rows()[0].cells[0].character, 'A');
            break pid;
        }
        wait();
    };
    bridge.text(epoch, "!").unwrap();
    let mut held = None;
    loop {
        let result = bridge.focused_alternate_frame_with_sync(|child| held = Some(child));
        if let Some(child) = held {
            assert_eq!(child, pid);
            assert!(
                result.is_none(),
                "a partial grid cannot authorize a shortcut"
            );
            break;
        }
        if let Some((frame, _)) = result {
            assert_eq!(frame.rows()[0].cells[0].character, 'A');
        }
        wait();
    }
    bridge.focus(epoch, false).unwrap();
    assert!(bridge
        .focused_alternate_frame_with_sync(|_| panic!("lost focus must cancel the wait"))
        .is_none());
    bridge.focus(epoch, true).unwrap();
    bridge.text(epoch, "+").unwrap();
    loop {
        if let Some((frame, child)) = bridge.focused_alternate_frame() {
            assert_eq!(child, pid);
            assert_eq!(frame.rows()[0].cells[0].character, 'C');
            break;
        }
        wait();
    }
    bridge.close(epoch).unwrap();
}

#[test]
fn transcript_link_frame_allows_composer_caret_but_requires_native_focus() {
    let mut bridge = LiveBridge::local_desktop();
    let epoch = bridge.open(6, 80).unwrap();
    write_owned_line(
        &mut bridge,
        epoch,
        b"stty -echo -icanon; printf '\\033[?1049h\\033[?25h\\033[?1002;1006h'; cat >/dev/null\n",
    );
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(frame) = bridge.poll(epoch).unwrap() {
            bridge.acknowledge(epoch, frame.revision).unwrap();
        }
        if bridge.mouse_view(epoch).unwrap().is_some() {
            break;
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(2));
    }
    assert!(bridge.focused_link_frame().is_none());
    bridge.focus(epoch, true).unwrap();
    assert!(bridge.focused_link_frame().is_some());
    assert!(bridge.focused_alternate_frame().is_none());
    bridge.focus(epoch, false).unwrap();
    assert!(bridge.focused_link_frame().is_none());
    bridge.close(epoch).unwrap();
}
