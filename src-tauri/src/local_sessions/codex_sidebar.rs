//! Resolve native Codex file actions entirely on the local PTY owner. Never
//! accept a renderer-supplied path or read the desktop clipboard.
use super::{Attachment, LocalSessions};
use crate::codex_preview::{
    open_system, Action, Feedback, Poll, Preview, Resume, Target, ZoomProfile,
};
use crate::vim9_workbench::shell;
use jterm_engine::{frame::CellFrame, grid::Color};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri_terminal_frame_bridge::live::{
    KeyEvent, KeyPhase, LinkGesture, NativeKeyState, PrimaryPress,
};

pub(crate) enum Gesture {
    Key(Action),
    Press(PrimaryPress),
}

pub(crate) fn open_key(event: &KeyEvent, native: Option<NativeKeyState>) -> Option<Gesture> {
    let native = native?;
    if event.phase != KeyPhase::Press || event.shift || event.alt || event.ctrl || event.super_key {
        return None;
    }
    let ch = event.character()?;
    if event.text.as_deref() != Some(event.name.as_str()) || native.base != Some(ch) {
        return None;
    }
    Action::key(ch).map(Gesture::Key)
}

fn cell_style(frame: &CellFrame, row: usize, col: usize) -> Option<(bool, bool, bool)> {
    let cell = frame.rows().get(row)?.cells.get(col)?;
    Some((
        cell.flags.dim(),
        cell.background != Color::Default,
        cell.flags.inverse(),
    ))
}

fn screen(frame: &CellFrame) -> Option<String> {
    let mut text = String::new();
    for (row, line) in frame.rows().iter().enumerate() {
        if row > 0 {
            text.push('\n');
        }
        let mut clusters = frame.row_clusters(row).peekable();
        for (col, cell) in line.cells.iter().enumerate() {
            if cell.flags.concealed() {
                return None;
            }
            if cell.flags.wide_continuation() {
                continue;
            }
            if let Some((_, cluster)) = clusters.next_if(|(at, _)| *at == col) {
                text.push_str(cluster);
            } else {
                text.push(cell.character);
            }
        }
    }
    Some(text)
}

enum Receipt {
    Pass,
    Handled(usize),
    Document {
        host: shell::TerminalHost,
        owner: Attachment,
        path: std::path::PathBuf,
    },
    Feedback {
        host: shell::TerminalHost,
        session: String,
        feedback: Feedback,
    },
}

// The WebView serializes focus_shell behind the current key receipt. A
// native window blur reaches LocalSessions independently, so check it under
// the same lock as the attachment and frame on every step of the request.
// A blur and refocus can both happen between two worker probes.
fn with_active_window<T>(
    sessions: &Mutex<LocalSessions>,
    blurs: &mut Option<u64>,
    operation: impl FnOnce(&mut LocalSessions) -> Result<T, String>,
) -> Result<T, String> {
    LocalSessions::with_lock(sessions, |local| {
        let current = local.notifications.window_blurs;
        if !local.notifications.window_active || *blurs.get_or_insert(current) != current {
            return Err("Codex preview lost window focus".into());
        }
        operation(local)
    })
}

pub(crate) async fn try_open<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    sessions: &Arc<Mutex<LocalSessions>>,
    owner: &Attachment,
    gesture: Gesture,
) -> bool {
    try_open_count(window, sessions, owner, gesture, None, None).await != 0
}

type AddStrokes = (
    Arc<Mutex<crate::native_keyboard::Samples>>,
    Vec<[KeyEvent; 2]>,
);

// A completed Add may end at a WebView packet boundary. Remember only
// the identity of its restored frame on this PTY, never a path or payload.
// Any other gesture takes the marker, including clear, undo and copy.
pub(super) struct CapturedAdd {
    epoch: u32,
    focus: u32,
    at: u64,
    job: i32,
    stamp: jterm_engine::frame::Stamp,
    completed: std::time::Instant,
}

impl CapturedAdd {
    fn matches(&self, epoch: u32, focus: u32, at: u64, stamp: jterm_engine::frame::Stamp) -> bool {
        self.epoch == epoch
            && self.focus == focus
            && self.stamp == stamp
            && at.checked_sub(self.at).is_some_and(|gap| gap <= 100)
            && self.completed.elapsed() <= Duration::from_millis(350)
    }
}

fn take_remaining_adds(strokes: Option<&AddStrokes>) -> usize {
    strokes
        .and_then(|(keyboard, events)| {
            keyboard
                .lock()
                .ok()
                .map(|mut samples| samples.take_adds(&events[1..]))
        })
        .unwrap_or(0)
}

// A short synchronized redraw can begin between an Add receipt and the next
// physical key. Keep the receipt in the WebView FIFO until the current grid
// is complete. No key, collection operation or path toggle has run yet.
#[derive(Default)]
struct SyncWait {
    owner: Option<(i32, i32, Instant)>,
}

impl SyncWait {
    // The hosted terminal's synchronized-output watchdog is 250 ms. Bound
    // even a stream of back-to-back updates by the first observation.
    const LIMIT: Duration = Duration::from_millis(275);

    fn observe(&mut self, pid: i32, job: i32, now: Instant) -> bool {
        let (child, foreground, first) = *self.owner.get_or_insert((pid, job, now));
        child == pid && foreground == job && now.saturating_duration_since(first) < Self::LIMIT
    }
}

fn with_shortcut_frame<T>(
    sessions: &Mutex<LocalSessions>,
    blurs: &mut Option<u64>,
    owner: &Attachment,
    queueable: bool,
    mut start: impl FnMut(&mut super::OwnedLocalPty, u32, CellFrame, i32) -> Result<Option<T>, String>,
) -> Result<Option<T>, String> {
    let mut sync = SyncWait::default();
    loop {
        let mut waiting = false;
        let result = with_active_window(sessions, blurs, |local| {
            local.check_folder_source(Some(owner))?;
            local.input_pty(owner, |owned, epoch| {
                let mut held = None;
                let frame = owned
                    .bridge
                    .focused_alternate_frame_with_sync(|pid| held = Some(pid));
                if queueable {
                    if let Some(pid) = held {
                        waiting = crate::codex_preview::foreground_codex(pid)
                            .is_some_and(|job| sync.observe(pid, job, Instant::now()));
                    }
                }
                let Some((frame, pid)) = frame else {
                    if !waiting {
                        owned.captured_add = None;
                    }
                    return Ok(None);
                };
                if sync.owner.is_some()
                    && !crate::codex_preview::foreground_codex(pid)
                        .is_some_and(|job| sync.observe(pid, job, Instant::now()))
                {
                    owned.captured_add = None;
                    return Ok(None);
                }
                start(owned, epoch, frame, pid)
            })
        });
        if !waiting || result.is_err() {
            return result;
        }
        // Let the PTY worker and GTK focus notifications run between probes.
        std::thread::sleep(Duration::from_millis(2));
    }
}

fn wait_notice_due(action: Action, elapsed: Duration) -> bool {
    crate::codex_document::native_open(action) && elapsed >= Duration::from_millis(600)
}

// The core's extended wait and the final dispatch must agree. HTML uses a
// separate WebKit process, so it stays on the ordinary launch deadline.
fn native_viewer(action: Action) -> Option<fn(&std::path::Path) -> bool> {
    if !crate::codex_document::native_open(action) {
        return None;
    }
    Some(|path| !crate::codex_document::is_html(path))
}

pub(crate) async fn try_open_count<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    sessions: &Arc<Mutex<LocalSessions>>,
    owner: &Attachment,
    gesture: Gesture,
    strokes: Option<AddStrokes>,
    single: Option<&KeyEvent>,
) -> usize {
    let press = single.or_else(|| strokes.as_ref().map(|(_, events)| &events[0][0]));
    let add = press
        .filter(|event| event.name == "a")
        .and_then(|event| Some((event.focus_generation, event.native_time?)));
    if crate::cli::launch_options().safe_mode {
        return 0;
    }
    let Some(host) = shell::terminal_host() else {
        return 0;
    };
    let sessions = sessions.clone();
    let owner = owner.clone();
    // The existing per-attachment input queue waits for this receipt. Leave
    // GTK, the PTY worker and the other tabs free between observations.
    let receipt = tauri::async_runtime::spawn_blocking(move || {
        let mut reused = 0;
        let mut blurs = None;
        let queueable = matches!(gesture, Gesture::Key(action) if action.queueable());
        let start = with_shortcut_frame(
            &sessions,
            &mut blurs,
            &owner,
            queueable,
            |owned, epoch, frame, pid| {
                let previous = owned.captured_add.take();
                let bridge = &mut owned.bridge;
                let action = match gesture {
                    Gesture::Key(action) => action,
                    Gesture::Press(press) => {
                        let Some((row, col, double)) = bridge.native_press_cell(press) else {
                            return Ok(None);
                        };
                        // Single clicks outside the footer belong to the TUI.
                        if !double && (row == 0 || row < frame.rows().len().saturating_sub(8)) {
                            return Ok(None);
                        }
                        Action::Click { row, col, double }
                    }
                };
                // Command Center also hides the cursor. Skip the full text
                // projection unless a tab or the chooser's + is present.
                if !frame.rows().first().is_some_and(|row| {
                    row.cells.iter().any(|c| {
                        c.character == '×' || (action == Action::Edit && c.character == '+')
                    })
                }) {
                    return Ok(None);
                }
                let Some(mut preview) = screen(&frame).and_then(|text| match native_viewer(action) {
                    Some(viewer) => Preview::begin_with_viewer(&text, pid, action, viewer),
                    None => Preview::begin(&text, pid, action),
                }) else {
                    return Ok(None);
                };
                if !preview.capture(|row, col| cell_style(&frame, row, col)) {
                    return Ok(None);
                }
                if let Some((keyboard, events)) = &strokes {
                    if keyboard
                        .lock()
                        .map_err(|_| "keyboard unavailable")?
                        .take_adds(&events[..1])
                        != 1
                    {
                        return Ok(None);
                    }
                }
                // Local collection actions and help leave the path view alone.
                let feedback = owned.codex_collection.local(&preview);
                if feedback.is_none() {
                    if let (Some(previous), Some((focus, at))) = (previous, add) {
                        if previous.matches(epoch, focus, at, frame.stamp())
                            && crate::codex_preview::foreground_codex(pid) == Some(previous.job)
                        {
                            reused = 1 + take_remaining_adds(strokes.as_ref());
                            owned.captured_add = Some(previous);
                            return Ok(None);
                        }
                    }
                    if preview.initial_byte() == b'\r' {
                        bridge.key(epoch, "Enter", false, false, false)?;
                    } else {
                        bridge.text(epoch, "p")?;
                    }
                }
                Ok(Some((preview, feedback, frame, action, pid)))
            },
        );
        if reused != 0 {
            return Receipt::Handled(reused);
        }
        let Ok(Some((mut preview, feedback, initial, action, child))) = start else {
            return Receipt::Pass;
        };
        if let Some(feedback) = feedback {
            return Receipt::Feedback {
                host,
                session: owner.session,
                feedback,
            };
        }

        // Once Enter or the first p is admitted, never replay the original key/click
        // into a different tab, into the composer, or after a late response.
        // The WebView's bounded per-attachment FIFO waits on this receipt.
        // Keep that ordering fence until the reader has actually returned:
        // the next key must not be interpreted on the temporary path page.
        let mut restoring = false;
        let mut staged = None;
        let mut consumed = 1;
        let started = Instant::now();
        let mut notice = None;
        while !preview.expired() {
            std::thread::sleep(Duration::from_millis(10));
            let mut announce = false;
            let result = with_active_window(&sessions, &mut blurs, |local| {
                let due = notice.is_none()
                    && wait_notice_due(action, started.elapsed())
                    && local.check_folder_source(Some(&owner)).is_ok();
                local.input_pty(&owner, |owned, epoch| {
                    let bridge = &mut owned.bridge;
                    let Some((frame, pid)) = bridge.focused_alternate_frame() else {
                        return Ok(Poll::Waiting);
                    };
                    // Only a live poll/restore on a complete frame may announce
                    // a wait. A missing frame alone cannot verify the job.
                    announce = due;
                    let Some(text) = screen(&frame) else {
                        return Ok(Poll::Cancel);
                    };
                    let target = if restoring {
                        match preview.restored(&text, pid) {
                            Resume::Waiting => return Ok(Poll::Waiting),
                            Resume::Cancel => return Ok(Poll::Cancel),
                            Resume::Ready => staged.take(),
                        }
                    } else {
                        let target = match preview
                            .poll(&text, pid, |row, col| cell_style(&frame, row, col))
                        {
                            Poll::ShowPath => {
                                bridge.text(epoch, "p")?;
                                return Ok(Poll::Waiting);
                            }
                            Poll::Restore(target) => target,
                            other => return Ok(other),
                        };
                        bridge.text(epoch, "p")?;
                        // An editor or viewer can steal focus too. Keep its
                        // launch behind the same confirmed return as copy.
                        staged = target;
                        restoring = true;
                        return Ok(Poll::Waiting);
                    };
                    Ok(Poll::Restore(match target {
                        Some(Target::Collect(excerpt)) => {
                            let notice = owned.codex_collection.add(excerpt);
                            // Only after a successful capture and a verified
                            // return to this same selection. Never cross z/u,
                            // a missing native sample, or a packet boundary.
                            if initial.rows() == frame.rows() {
                                consumed += take_remaining_adds(strokes.as_ref());
                                if let (Some((focus, at)), Some(job)) =
                                    (add, crate::codex_preview::foreground_codex(pid))
                                {
                                    owned.captured_add = Some(CapturedAdd {
                                        epoch,
                                        focus,
                                        at,
                                        job,
                                        stamp: frame.stamp(),
                                        completed: std::time::Instant::now(),
                                    });
                                }
                            }
                            Some(Target::Notice(notice))
                        }
                        other => other,
                    }))
                })
            });
            match result {
                Ok(Poll::Waiting) => {
                    if announce && !preview.expired() {
                        notice = Some(host.preview_wait(&owner));
                    }
                    continue;
                }
                // Core routes source files to Vim and media to the desktop.
                // Only the original Open gesture opts into the native panel.
                Ok(Poll::Restore(Some(Target::System(path) | Target::Vim(path, _))))
                    if native_viewer(action).is_some_and(|accept| accept(&path)) =>
                {
                    return Receipt::Document { host, owner, path };
                }
                Ok(Poll::Restore(Some(Target::Vim(path, start)))) => {
                    host.start(
                        jterm_core::vim9::Vim9EntryRequest::user_action(path),
                        shell::Source {
                            session: owner.session,
                            completion: None,
                            start,
                        },
                    );
                }
                Ok(Poll::Restore(Some(Target::System(path)))) => {
                    if open_system(&path, ZoomProfile::Percent).is_err() {
                        host.notify(owner.session, Some("Could not open the system viewer."));
                    }
                }
                Ok(Poll::Restore(Some(Target::Notice(message)))) => {
                    host.preview_notice(owner.session, message);
                }
                Ok(Poll::Restore(None)) => {
                    host.preview_notice(owner.session, "Could not verify the Codex file path. Reopen the file and try again.");
                }
                Ok(Poll::Restore(Some(Target::Copy { text, message }))) => {
                    return Receipt::Feedback {
                        host,
                        session: owner.session,
                        feedback: Feedback::Copy { text, message },
                    };
                }
                // The deadline can also elapse inside poll() or restored().
                Ok(Poll::Cancel) if preview.expired() => break,
                _ => {}
            }
            return Receipt::Handled(consumed);
        }

        // Never try a blind path toggle after a timeout. A slow Codex may
        // still process the initial key. Only advise the originating reader
        // while the same window, attachment, child and job are still active.
        if crate::codex_document::native_open(action)
            && with_active_window(&sessions, &mut blurs, |local| {
                local.check_folder_source(Some(&owner))?;
                local.input_pty(&owner, |owned, _| {
                    Ok(owned.bridge.focused_alternate_frame().is_some_and(|(_, pid)| {
                        pid == child && crate::codex_preview::foreground_codex(pid)
                            .is_some_and(|job| preview.matches_foreground(job))
                    }))
                })
            }).unwrap_or(false)
        {
            host.preview_notice(owner.session,
                "Codex preview timed out. If the file path is showing, press p to return, then retry with o.");
        }
        Receipt::Handled(consumed)
    })
    .await;
    match receipt {
        Ok(Receipt::Pass) => 0,
        Ok(Receipt::Handled(count)) => count,
        Ok(Receipt::Document { host, owner, path }) => {
            if let Err(error) = crate::codex_viewer::present(window, owner.clone(), path) {
                host.preview_notice(owner.session, error);
            }
            1
        }
        Err(_) => 1,
        Ok(Receipt::Feedback {
            host,
            session,
            feedback: Feedback::Notice(message),
        }) => {
            host.preview_notice(session, message);
            1
        }
        Ok(Receipt::Feedback {
            host,
            session,
            feedback: Feedback::Copy { text, message },
        }) => {
            // Same GTK write path as explicit selection copy. Keep the text
            // in the native process and finish the write before the next key.
            let result = crate::copy_terminal_text(window.clone(), text).await;
            host.preview_notice(
                session,
                if result.is_ok() {
                    message
                } else {
                    "Could not copy the Codex preview to the clipboard."
                },
            );
            1
        }
    }
}

#[cfg(test)]
mod burst_tests {
    use super::{CapturedAdd, SyncWait};
    use jterm_engine::frame::{Screen, Stamp};
    use std::time::{Duration, Instant};

    #[test]
    fn sync_wait_never_crosses_a_child_or_foreground_change_or_slides_its_deadline() {
        let mut wait = SyncWait::default();
        let first = Instant::now();
        assert!(wait.observe(7, 11, first));
        assert!(wait.observe(7, 11, first + Duration::from_millis(45)));
        assert!(!wait.observe(8, 11, first + Duration::from_millis(46)));
        assert!(!wait.observe(7, 12, first + Duration::from_millis(46)));
        assert!(wait.observe(7, 11, first + Duration::from_millis(250)));
        assert!(!wait.observe(7, 11, first + SyncWait::LIMIT));
    }

    #[test]
    fn adjacent_add_reuses_only_the_live_restored_frame_for_one_short_burst() {
        let stamp = Stamp {
            epoch: 2,
            revision: 17,
            layout: 1,
            screen: Screen::Alternate,
        };
        let mut saved = CapturedAdd {
            epoch: 4,
            focus: 3,
            at: 1000,
            job: 7,
            stamp,
            completed: Instant::now(),
        };
        assert!(saved.matches(4, 3, 1000, stamp));
        assert!(saved.matches(4, 3, 1100, stamp));
        for (owner, focus, at) in [(5, 3, 1000), (4, 4, 1000), (4, 3, 999), (4, 3, 1101)] {
            assert!(!saved.matches(owner, focus, at, stamp));
        }
        assert!(!saved.matches(
            4,
            3,
            1001,
            Stamp {
                revision: 18,
                ..stamp
            }
        ));
        assert!(!saved.matches(4, 3, 1001, Stamp { layout: 2, ..stamp }));
        saved.completed -= Duration::from_millis(351);
        assert!(!saved.matches(4, 3, 1000, stamp));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_engine::terminal::Terminal;

    #[test]
    fn extended_wait_only_covers_files_opened_in_the_read_only_sheet() {
        use std::path::Path;
        for action in [
            Action::Open,
            Action::Click {
                row: 0,
                col: 2,
                double: true,
            },
            Action::Click {
                row: 9,
                col: 4,
                double: false,
            },
        ] {
            let accepts = native_viewer(action).unwrap();
            for file in ["code.rs", "figure.png", "book.cbz", "index.html.txt"] {
                assert!(accepts(Path::new(file)), "{file}");
            }
            for file in ["site.HTML", "index.HtM", "doc.xhtml"] {
                assert!(!accepts(Path::new(file)), "{file}");
            }
        }
        for action in [
            Action::Edit,
            Action::EditSelection,
            Action::Folder,
            Action::Reference,
            Action::Add,
            Action::Raw,
            Action::Quote,
            Action::Click {
                row: 9,
                col: 4,
                double: true,
            },
        ] {
            assert!(native_viewer(action).is_none(), "{action:?}");
        }
    }

    #[test]
    fn wait_feedback_is_delayed_and_only_for_native_open_gestures() {
        let delay = Duration::from_millis(600);
        assert!(!wait_notice_due(Action::Open, Duration::from_millis(599)));
        assert!(wait_notice_due(Action::Open, delay));
        assert!(wait_notice_due(
            Action::Click {
                row: 0,
                col: 3,
                double: true
            },
            delay,
        ));
        for action in [
            Action::Add,
            Action::Edit,
            Action::Folder,
            Action::EditSelection,
        ] {
            assert!(!wait_notice_due(action, delay));
        }
    }

    #[test]
    fn native_blur_blocks_a_preview_step_before_the_queued_focus_report() {
        let sessions = Mutex::new(LocalSessions::default());
        let mut blurs = None;
        assert!(with_active_window(&sessions, &mut blurs, |_| Ok(())).is_ok());
        sessions.lock().unwrap().notification_window_focus(false);
        assert!(with_active_window::<()>(&sessions, &mut blurs, |_| {
            panic!("a blurred preview must not touch the PTY or clipboard")
        })
        .is_err());
        sessions.lock().unwrap().notification_window_focus(true);
        assert!(with_active_window::<()>(&sessions, &mut blurs, |_| {
            panic!("refocusing must not revive the original request")
        })
        .is_err());
        assert!(with_active_window(&sessions, &mut None, |_| Ok(())).is_ok());
    }

    #[test]
    fn only_a_physical_plain_press_is_a_preview_request() {
        let mut event = KeyEvent {
            name: "o".into(),
            code: "KeyO".into(),
            phase: KeyPhase::Press,
            text: Some("o".into()),
            shift: false,
            alt: false,
            ctrl: false,
            super_key: false,
            caps_lock: false,
            num_lock: false,
            focus_generation: 1,
            native_time: Some(12),
        };
        let sample = Some(NativeKeyState {
            base: Some('o'),
            locks: Default::default(),
        });
        assert!(matches!(
            open_key(&event, sample),
            Some(Gesture::Key(Action::Open))
        ));
        assert!(open_key(&event, None).is_none());
        event.ctrl = true;
        assert!(open_key(&event, sample).is_none());
        event.ctrl = false;
        event.phase = KeyPhase::Repeat;
        assert!(open_key(&event, sample).is_none());
        event.phase = KeyPhase::Release;
        assert!(open_key(&event, sample).is_none());
        event.phase = KeyPhase::Press;
        event.name = "O".into();
        assert!(open_key(&event, sample).is_none());
        for (ch, action) in [
            ('e', Some(Action::Edit)),
            ('f', Some(Action::Folder)),
            ('x', Some(Action::Quote)),
            ('r', Some(Action::Raw)),
            ('h', Some(Action::Help)),
            ('a', Some(Action::Add)),
            ('w', Some(Action::Bundle)),
            ('l', Some(Action::Links)),
            ('0', Some(Action::Portable(None))),
            ('1', Some(Action::Portable(Some(0)))),
            ('8', Some(Action::Portable(Some(7)))),
            ('9', Some(Action::Merge)),
            ('m', None),
            ('i', Some(Action::Check)),
            ('n', Some(Action::Relocate)),
            ('g', Some(Action::Prune)),
            ('u', Some(Action::Undo)),
            ('z', Some(Action::Clear)),
            ('p', None),
        ] {
            event.name = ch.into();
            event.text = Some(ch.into());
            assert!(open_key(&event, sample).is_none());
            let matched = Some(NativeKeyState {
                base: Some(ch),
                locks: Default::default(),
            });
            let actual = open_key(&event, matched).map(|key| match key {
                Gesture::Key(action) => action,
                Gesture::Press(_) => unreachable!(),
            });
            assert_eq!(actual, action);
        }
        for ch in [
            'v', 't', 's', 'b', 'd', 'y', 'x', 'r', 'h', 'a', 'w', 'l', 'i', 'n', 'g', 'u', 'z',
            '0', '1', '8', '9',
        ] {
            let native = Some(NativeKeyState {
                base: Some(ch),
                locks: Default::default(),
            });
            event.name = ch.into();
            event.text = Some(ch.into());
            assert!(matches!(open_key(&event, native), Some(Gesture::Key(_))));
            event.alt = true;
            assert!(open_key(&event, native).is_none());
            event.alt = false;
        }
    }

    #[test]
    fn preview_captures_dim_gutter_highlight_and_inverse_column_in_physical_cells() {
        let mut terminal = Terminal::new(4, 24).unwrap();
        terminal
            .feed(
                "文│ \x1b[2m42\x1b[22m \x1b[7;48;5;234mX\x1b[27mY\x1b[0m\r\n\x1b[48;2;30;30;30m "
                    .as_bytes(),
            )
            .unwrap();
        let frame = terminal.frame().unwrap();
        assert_eq!(cell_style(&frame, 0, 4), Some((true, false, false)));
        assert_eq!(cell_style(&frame, 0, 6), Some((false, false, false)));
        assert_eq!(cell_style(&frame, 0, 7), Some((false, true, true)));
        assert_eq!(cell_style(&frame, 0, 8), Some((false, true, false)));
        assert_eq!(cell_style(&frame, 1, 0), Some((false, true, false)));
        assert!(cell_style(&frame, 0, 24).is_none());
    }

    #[test]
    fn physical_rows_keep_blank_lines_padding_clusters_and_wide_paths() {
        let mut terminal = Terminal::new(4, 24).unwrap();
        terminal.enable_grapheme_clusters();
        terminal
            .feed("  文│ File path\r\n\r\n    │ /tmp/文 档/e\u{301}.rs".as_bytes())
            .unwrap();
        let text = screen(&terminal.frame().unwrap()).unwrap();
        let rows: Vec<_> = text.lines().map(str::trim_end).collect();
        assert_eq!(
            rows,
            ["  文│ File path", "", "    │ /tmp/文 档/e\u{301}.rs", ""]
        );
        terminal.feed(b"\x1b[8mX").unwrap();
        assert!(screen(&terminal.frame().unwrap()).is_none());
    }
}

pub(super) struct SandboxClick {
    at: std::time::Instant,
    point: (usize, usize, u32, u64),
    uri: String,
    foreground: i32,
}

fn sandbox_link(frame: &CellFrame, row: usize, col: usize) -> Option<String> {
    let cells = &frame.rows().get(row)?.cells;
    let cell = cells.get(col)?;
    if cell.flags.concealed() {
        return None;
    }
    let lead = if cell.flags.wide_continuation() {
        col.checked_sub(1)?
    } else {
        col
    };
    let mut line = String::new();
    let mut index = None;
    for (x, cell) in cells.iter().enumerate() {
        if cell.flags.wide_continuation() {
            continue;
        }
        if cell.flags.concealed() {
            return None;
        }
        if x == lead {
            index = Some(line.chars().count());
        }
        if let Some(text) = frame.cluster_text(row, x) {
            line.push_str(text);
        } else {
            line.push(cell.character);
        }
    }
    crate::codex_preview::sandbox::link_at(&line, index?).map(str::to_owned)
}

impl LocalSessions {
    pub(crate) fn sandbox_mouse(
        &mut self,
        owner: &Attachment,
        report: tauri_terminal_frame_bridge::live::MouseReport,
    ) -> Result<(bool, Option<String>), String> {
        // A delayed WebView focus report can still describe the old reader
        // after a native blur. Keep forwarding the mouse report to the PTY.
        let active = self.notifications.window_active;
        self.input_pty(owner, |owned, epoch| {
            let (kind, row, col, generation, layout) = report.local_link_gesture();
            if kind != LinkGesture::Motion {
                owned.captured_add = None;
            }
            let point = (row, col, generation, layout);
            let pending = owned.sandbox_click.take();
            let current = if (kind == LinkGesture::Press
                || (kind == LinkGesture::Release && pending.is_some()))
                && active
                && !owned.remote_shell
                && !crate::cli::launch_options().safe_mode
            {
                owned.bridge.focused_link_frame().and_then(|(frame, pid)| {
                    crate::codex_preview::foreground_codex(pid).and_then(|foreground| {
                        sandbox_link(&frame, row, col).map(|uri| (uri, foreground))
                    })
                })
            } else {
                None
            };
            // Forward both halves of the physical gesture before opening.
            let accepted = owned.bridge.mouse(epoch, report)?;
            let mut open = None;
            if accepted {
                match (kind, current, pending) {
                    (LinkGesture::Press, Some((uri, foreground)), _) => {
                        owned.sandbox_click = Some(SandboxClick {
                            at: std::time::Instant::now(),
                            point,
                            uri,
                            foreground,
                        });
                    }
                    (LinkGesture::Release, Some((uri, foreground)), Some(prior))
                        if prior.point == point
                            && prior.uri == uri
                            && prior.foreground == foreground
                            && prior.at.elapsed() < Duration::from_millis(600) =>
                    {
                        open = Some(uri);
                    }
                    (LinkGesture::Motion, _, Some(prior)) if active && prior.point == point => {
                        owned.sandbox_click = Some(prior)
                    }
                    _ => {}
                }
            }
            Ok((accepted, open))
        })
    }

    pub(crate) fn cancel_sandbox_click(&mut self, owner: &Attachment) -> Result<(), String> {
        self.input_pty(owner, |owned, _| {
            owned.sandbox_click = None;
            Ok(())
        })
    }
}

#[cfg(test)]
mod sandbox_tests {
    use super::*;
    use jterm_engine::terminal::Terminal;

    #[test]
    fn sandbox_hit_testing_uses_unicode_scalars_after_cjk_and_wide_continuations() {
        let mut terminal = Terminal::new(3, 100).unwrap();
        terminal.enable_grapheme_clusters();
        terminal
            .feed("中文图片 sandbox:/mnt/data/preview.jpg".as_bytes())
            .unwrap();
        let frame = terminal.frame().unwrap();
        assert_eq!(
            sandbox_link(&frame, 0, 10).as_deref(),
            Some("sandbox:/mnt/data/preview.jpg")
        );
        assert!(sandbox_link(&frame, 0, 0).is_none());
        assert!(sandbox_link(&frame, 0, 100).is_none());
    }
}
