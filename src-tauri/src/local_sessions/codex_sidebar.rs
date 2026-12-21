//! Resolve native Codex file actions entirely on the local PTY owner. Never
//! accept a renderer-supplied path or read the desktop clipboard.
use super::{Attachment, LocalSessions};
use crate::codex_preview::{open_system, Action, Feedback, Poll, Preview, Target};
use crate::vim9_workbench::shell;
use jterm_engine::{frame::CellFrame, grid::Color};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri_terminal_frame_bridge::live::{KeyEvent, KeyPhase, NativeKeyState, PrimaryPress};

pub(crate) enum Gesture {
    Key(Action),
    Press(PrimaryPress),
}

pub(crate) fn open_key(event: &KeyEvent, native: Option<NativeKeyState>) -> Option<Gesture> {
    let ch = event.character()?;
    if event.phase != KeyPhase::Press
        || event.text.as_deref() != Some(event.name.as_str())
        || event.shift
        || event.alt
        || event.ctrl
        || event.super_key
        || native?.base != Some(ch)
    {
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
    Handled,
    Feedback {
        host: shell::TerminalHost,
        session: String,
        feedback: Feedback,
    },
}

pub(crate) async fn try_open<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    sessions: &Arc<Mutex<LocalSessions>>,
    owner: &Attachment,
    gesture: Gesture,
) -> bool {
    if crate::cli::launch_options().safe_mode {
        return false;
    }
    let Some(host) = shell::terminal_host() else {
        return false;
    };
    let sessions = sessions.clone();
    let owner = owner.clone();
    // The existing per-attachment input queue waits for this receipt. Leave
    // GTK, the PTY worker and the other tabs free between observations.
    let receipt = tauri::async_runtime::spawn_blocking(move || {
        let start = LocalSessions::with_lock(&sessions, |local| {
            local.check_folder_source(Some(&owner))?;
            local.input_pty(&owner, |owned, epoch| {
                let bridge = &mut owned.bridge;
                let Some((frame, pid)) = bridge.focused_alternate_frame() else {
                    return Ok(None);
                };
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
                let Some(mut preview) =
                    screen(&frame).and_then(|text| Preview::begin(&text, pid, action))
                else {
                    return Ok(None);
                };
                if !preview.capture(|row, col| cell_style(&frame, row, col)) {
                    return Ok(None);
                }
                // Local collection actions and help leave the path view alone.
                let feedback = owned.codex_collection.local(&preview);
                if feedback.is_none() {
                    bridge.text(epoch, "p")?;
                }
                Ok(Some((preview, feedback)))
            })
        });
        let Ok(Some((preview, feedback))) = start else {
            return Receipt::Pass;
        };
        if let Some(feedback) = feedback {
            return Receipt::Feedback {
                host,
                session: owner.session,
                feedback,
            };
        }

        // Once the first p is admitted, never replay the original key/click
        // into a different tab, into the composer, or after a late response.
        for _ in 0..100 {
            std::thread::sleep(Duration::from_millis(10));
            let result = LocalSessions::with_lock(&sessions, |local| {
                local.input_pty(&owner, |owned, epoch| {
                    let bridge = &mut owned.bridge;
                    let Some((frame, pid)) = bridge.focused_alternate_frame() else {
                        return Ok(Poll::Waiting);
                    };
                    let Some(text) = screen(&frame) else {
                        return Ok(Poll::Cancel);
                    };
                    let result = preview.poll(&text, pid);
                    let Poll::Restore(target) = result else {
                        return Ok(result);
                    };
                    // Admit the restore for the same live lease before adding.
                    bridge.text(epoch, "p")?;
                    Ok(Poll::Restore(match target {
                        Some(Target::Collect(excerpt)) => {
                            Some(Target::Notice(owned.codex_collection.add(excerpt)))
                        }
                        other => other,
                    }))
                })
            });
            match result {
                Ok(Poll::Waiting) => continue,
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
                    if open_system(&path).is_err() {
                        host.notify(owner.session, Some("Could not open the system viewer."));
                    }
                }
                Ok(Poll::Restore(Some(Target::Notice(message)))) => {
                    host.preview_notice(owner.session, message);
                }
                Ok(Poll::Restore(None)) => {
                    host.preview_notice(owner.session, "Could not verify the Codex file path.");
                }
                Ok(Poll::Restore(Some(Target::Copy { text, message }))) => {
                    return Receipt::Feedback {
                        host,
                        session: owner.session,
                        feedback: Feedback::Copy { text, message },
                    };
                }
                _ => {}
            }
            break;
        }
        Receipt::Handled
    })
    .await;
    match receipt {
        Ok(Receipt::Pass) | Err(_) => false,
        Ok(Receipt::Handled) => true,
        Ok(Receipt::Feedback {
            host,
            session,
            feedback: Feedback::Notice(message),
        }) => {
            host.preview_notice(session, message);
            true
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
            true
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_engine::terminal::Terminal;

    #[test]
    fn only_a_physical_plain_lowercase_press_is_an_open_request() {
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
            ('i', Some(Action::Check)),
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
            'v', 't', 's', 'b', 'd', 'y', 'x', 'r', 'h', 'a', 'w', 'l', 'i', 'g', 'u', 'z',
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
