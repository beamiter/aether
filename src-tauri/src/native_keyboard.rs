//! Match editable WebKit key events to the native layout that produced them.
use std::collections::VecDeque;
use tauri_terminal_frame_bridge::live::{KeyEvent, KeyPhase, NativeKeyState};

// Match the WebView's separate bounds for trusted presses and releases.
const SAMPLE_LIMIT: usize = 2 * (1024 + 128);
const MATCH_WINDOW_MS: u64 = 350;

/// Only complete ordinary strokes, never control keys, Enter, IME or
/// repeats. Validate the whole request before taking a sample or writing.
pub(crate) fn valid_text_strokes(events: &[[KeyEvent; 2]]) -> bool {
    (2..=32).contains(&events.len())
        && events.iter().all(|[press, release]| {
            press.phase == KeyPhase::Press
                && release.phase == KeyPhase::Release
                && press.text.as_deref() == Some(press.name.as_str())
                && release.text.is_none()
                && press.character().is_some()
                && press.hardware_code().is_some()
                && (press.code.starts_with("Key")
                    || press.code.starts_with("Digit")
                    || matches!(
                        press.code.as_str(),
                        "Space"
                            | "Minus"
                            | "Equal"
                            | "BracketLeft"
                            | "BracketRight"
                            | "Semicolon"
                            | "Quote"
                            | "Backquote"
                            | "Backslash"
                            | "Comma"
                            | "Period"
                            | "Slash"
                    ))
                && press.name == release.name
                && press.code == release.code
                && [press, release].into_iter().all(|event| {
                    event.focus_generation == events[0][0].focus_generation
                        && event.native_time.is_some()
                        && !event.shift
                        && !event.alt
                        && !event.ctrl
                        && !event.super_key
                })
        })
}

#[derive(Default)]
pub(crate) struct Samples {
    recent: VecDeque<Sample>,
}

struct Sample {
    hardware: u16,
    function: Option<u8>,
    down: bool,
    character: Option<char>,
    shift: bool,
    at_ms: u64,
    state: NativeKeyState,
}

impl Samples {
    fn remember(&mut self, sample: Sample) {
        if self.recent.len() == SAMPLE_LIMIT {
            self.recent.pop_front();
        }
        self.recent.push_back(sample);
    }

    fn matching_index(&self, event: &KeyEvent, start: usize) -> Option<usize> {
        let at_ms = event.native_time?;
        let hardware = event.hardware_code();
        // WebKitGTK exposes neither key nor code for F25–F35. Keep press
        // and release in the WebView's input queue, resolving only matching
        // native function symbols. Never turn arbitrary unknown keys into text.
        // A remapped key can retain an unrelated code such as BrowserSearch.
        let unidentified = event.name == "Unidentified" && hardware.is_none();
        let down = event.phase != KeyPhase::Release;
        let character = event.character();
        self.recent
            .iter()
            .skip(start)
            .position(|sample| {
                (if unidentified {
                    sample.function.is_some_and(|number| number >= 25)
                        && sample.shift == event.shift
                } else if let Some(number) = sample.function {
                    event.name.strip_prefix('F').and_then(|n| n.parse().ok()) == Some(number)
                } else {
                    Some(sample.hardware) == hardware
                }) && sample.down == down
                    && sample.character == character
                    && (character.is_none() || sample.shift == event.shift)
                    && at_ms.abs_diff(sample.at_ms) <= MATCH_WINDOW_MS
            })
            .map(|offset| start + offset)
    }

    pub(crate) fn take(&mut self, event: &mut KeyEvent) -> Option<NativeKeyState> {
        let unidentified = event.name == "Unidentified" && event.hardware_code().is_none();
        let best = self.matching_index(event, 0)?;
        let sample = self.recent.remove(best)?;
        if unidentified {
            event.name = format!("F{}", sample.function?);
            event.code.clone_from(&event.name);
        }
        Some(sample.state)
    }

    /// A validated packet may include another command. Stop at the first
    /// different key or unverified pair and leave its samples untouched.
    #[cfg(target_os = "linux")]
    pub(crate) fn take_adds(&mut self, events: &[[KeyEvent; 2]]) -> usize {
        let mut count = 0;
        for [press, release] in events {
            if press.name != "a" {
                break;
            }
            let Some(down) = self.matching_index(press, 0) else {
                break;
            };
            // An orphaned release can share the same key and timestamp
            // window. Retire only adjacent native press/release samples.
            let up = down + 1;
            if self.recent[down].state.base != Some('a')
                || self.matching_index(release, up) != Some(up)
            {
                break;
            }
            self.recent.remove(up);
            self.recent.remove(down);
            count += 1;
        }
        count
    }
}

#[cfg(target_os = "linux")]
pub(crate) fn install(
    view: &webkit2gtk::WebView,
    samples: std::sync::Arc<std::sync::Mutex<Samples>>,
) {
    use gtk::prelude::WidgetExt;
    let Some(keymap) = gtk::gdk::Keymap::for_display(&view.display()) else {
        return;
    };
    let mut connections = [true, false].into_iter().map(|down| {
        let samples = samples.clone();
        let keymap = keymap.clone();
        move |_: &webkit2gtk::WebView, event: &gtk::gdk::EventKey| {
            if let Some(sample) = snapshot(event, &keymap, down) {
                if let Ok(mut samples) = samples.lock() {
                    samples.remember(sample);
                }
            }
            gtk::glib::Propagation::Proceed
        }
    });
    view.connect_key_press_event(connections.next().unwrap());
    view.connect_key_release_event(connections.next().unwrap());
}

#[cfg(target_os = "linux")]
fn snapshot(event: &gtk::gdk::EventKey, keymap: &gtk::gdk::Keymap, down: bool) -> Option<Sample> {
    use gtk::gdk::{
        keys::{
            constants::{F13, F35},
            Key,
        },
        ModifierType,
    };
    use jterm_engine::input::KeyboardLocks;
    use std::time::{SystemTime, UNIX_EPOCH};

    let at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()?
        .as_millis()
        .try_into()
        .ok()?;
    let hardware = event.hardware_keycode();
    let modifiers = event.state();
    let character = event.keyval().to_unicode().filter(|ch| !ch.is_control());
    // Ordinary printable input already carries the layout symbol. Translate
    // through GDK only when Shift or Caps Lock can change the primary key.
    let base = character.filter(|_| down).and_then(|ch| {
        if modifiers.intersects(ModifierType::SHIFT_MASK | ModifierType::LOCK_MASK) {
            keymap
                .translate_keyboard_state(
                    u32::from(hardware),
                    ModifierType::empty(),
                    i32::from(event.group()),
                )
                .and_then(|(key, _, _, _)| Key::from(key).to_unicode())
                .filter(|ch| !ch.is_control())
        } else {
            Some(ch)
        }
    });
    Some(Sample {
        hardware,
        function: (F13..=F35)
            .contains(&event.keyval())
            .then(|| (13 + *event.keyval() - *F13) as u8),
        down,
        character,
        shift: modifiers.contains(ModifierType::SHIFT_MASK),
        at_ms,
        state: NativeKeyState {
            base,
            locks: KeyboardLocks {
                caps_lock: modifiers.contains(ModifierType::LOCK_MASK),
                num_lock: modifiers.contains(ModifierType::MOD2_MASK),
            },
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_engine::input::KeyboardLocks;

    fn stroke() -> [KeyEvent; 2] {
        [KeyPhase::Press, KeyPhase::Release].map(|phase| KeyEvent {
            phase,
            name: "a".into(),
            code: "KeyA".into(),
            shift: false,
            alt: false,
            ctrl: false,
            super_key: false,
            caps_lock: false,
            num_lock: false,
            focus_generation: 1,
            text: (phase == KeyPhase::Press).then(|| "a".into()),
            native_time: Some(12),
        })
    }

    #[test]
    fn text_strokes_allow_physical_punctuation_but_not_keypad_or_modified_input() {
        for (code, character) in [
            ("Minus", "-"),
            ("Equal", "="),
            ("BracketLeft", "["),
            ("BracketRight", "]"),
            ("Semicolon", ";"),
            ("Quote", "'"),
            ("Backquote", "`"),
            ("Backslash", "\\"),
            ("Comma", ","),
            ("Period", "."),
            ("Slash", "/"),
        ] {
            let mut pair = stroke();
            for event in &mut pair {
                event.code = code.into();
                event.name = character.into();
            }
            pair[0].text = Some(character.into());
            assert!(valid_text_strokes(&[stroke(), pair]));
        }
        for (code, shift) in [
            ("NumpadDecimal", false),
            ("IntlBackslash", false),
            ("Period", true),
            ("Minus", true),
        ] {
            let mut pair = stroke();
            for event in &mut pair {
                event.code = code.into();
                event.shift = shift;
            }
            assert!(!valid_text_strokes(&[stroke(), pair]));
        }
    }

    #[test]
    fn text_strokes_are_bounded_and_never_include_commands_or_partial_keys() {
        for size in [0, 1, 2, 32, 33] {
            let events: Vec<_> = (0..size).map(|_| stroke()).collect();
            assert_eq!(valid_text_strokes(&events), (2..=32).contains(&size));
        }
        let invalid: [fn(&mut [KeyEvent; 2]); 9] = [
            |pair| pair[1].phase = KeyPhase::Repeat,
            |pair| pair[0].phase = KeyPhase::Repeat,
            |pair| pair[0].ctrl = true,
            |pair| pair[1].shift = true,
            |pair| pair[0].native_time = None,
            |pair| pair[1].code = "KeyB".into(),
            |pair| pair[1].focus_generation += 1,
            |pair| pair[0].text = None,
            |pair| {
                pair[0].text = Some("Enter".into());
                for event in pair {
                    event.code = "Enter".into();
                    event.name = "Enter".into();
                }
            },
        ];
        for edit in invalid {
            let mut pair = stroke();
            edit(&mut pair);
            assert!(!valid_text_strokes(&[stroke(), pair]));
        }
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn preview_add_never_borrows_an_earlier_release_or_crosses_another_press() {
        let mut samples = Samples::default();
        let sample = |down, at_ms| Sample {
            hardware: stroke()[0].hardware_code().unwrap(),
            function: None,
            down,
            character: Some('a'),
            shift: false,
            at_ms,
            state: NativeKeyState {
                base: down.then_some('a'),
                locks: KeyboardLocks::default(),
            },
        };
        samples.remember(sample(false, 10));
        samples.remember(sample(true, 11));
        assert_eq!(samples.take_adds(&[stroke()]), 0);
        assert_eq!(samples.recent.len(), 2);
        samples.remember(sample(false, 12));
        assert_eq!(samples.take_adds(&[stroke()]), 1);
        assert_eq!(samples.recent.len(), 1);
        assert_eq!(samples.recent[0].at_ms, 10);
        samples.recent.clear();
        samples.remember(sample(true, 13));
        samples.remember(sample(true, 14));
        samples.remember(sample(false, 15));
        assert_eq!(samples.take_adds(&[stroke()]), 0);
        assert_eq!(samples.recent.len(), 3);
    }

    #[test]
    #[cfg(target_os = "linux")]
    fn only_consecutive_native_add_pairs_can_retire_together() {
        let mut samples = Samples::default();
        for at_ms in [12, 14, 16] {
            for down in [true, false] {
                samples.remember(Sample {
                    hardware: stroke()[0].hardware_code().unwrap(),
                    function: None,
                    down,
                    character: Some('a'),
                    shift: false,
                    at_ms,
                    state: NativeKeyState {
                        base: down.then_some('a'),
                        locks: KeyboardLocks::default(),
                    },
                });
            }
        }
        let mut barrier = stroke();
        barrier[0].name = "z".into();
        assert_eq!(
            samples.take_adds(&[stroke(), stroke(), barrier, stroke()]),
            2
        );
        assert_eq!(samples.recent.len(), 2);
        let mut stale = stroke();
        stale[1].native_time = Some(367);
        assert_eq!(samples.take_adds(&[stale, stroke()]), 0);
        assert_eq!(samples.recent.len(), 2);
        assert_eq!(samples.take_adds(&[stroke()]), 1);
        assert!(samples.recent.is_empty());
    }

    #[test]
    fn webview_burst_keeps_the_first_stroke_and_overflow_evicts_only_the_first_press() {
        for overflow in [false, true] {
            let mut samples = Samples::default();
            // A single '3' followed by '2's distinguishes the oldest pair
            // even when the entire burst fits in one timestamp window.
            for index in 0..(SAMPLE_LIMIT + usize::from(overflow)) {
                let (hardware, ch) = if index < 2 { (12, '3') } else { (11, '2') };
                let down = index % 2 == 0;
                samples.remember(Sample {
                    hardware,
                    function: None,
                    down,
                    character: Some(ch),
                    shift: false,
                    at_ms: 500 + index as u64,
                    state: NativeKeyState {
                        base: down.then_some(ch),
                        locks: KeyboardLocks::default(),
                    },
                });
            }
            assert_eq!(samples.recent.len(), SAMPLE_LIMIT);
            let mut event = KeyEvent {
                phase: KeyPhase::Press,
                name: "3".into(),
                code: "Digit3".into(),
                shift: false,
                alt: false,
                ctrl: false,
                super_key: false,
                caps_lock: false,
                num_lock: false,
                focus_generation: 0,
                text: Some("3".into()),
                native_time: Some(500),
            };
            assert_eq!(samples.take(&mut event).is_some(), !overflow);
            event.phase = KeyPhase::Release;
            event.text = None;
            event.native_time = Some(501);
            assert!(samples.take(&mut event).is_some());
        }
    }

    #[test]
    fn native_keyboard_samples_match_phase_code_character_modifiers_and_time_in_order() {
        let mut samples = Samples::default();
        for (hardware, down, character, shift, at_ms, base) in [
            (11, true, Some('#'), true, 500, '2'),
            (12, true, Some('#'), true, 5, '2'),
            (12, false, Some('#'), true, 499, '2'),
            (12, true, Some('!'), true, 498, '2'),
            (12, true, Some('#'), false, 500, '2'),
            (12, true, Some('#'), true, 480, '3'),
            (12, true, Some('#'), true, 502, '2'),
        ] {
            samples.remember(Sample {
                hardware,
                function: None,
                down,
                character,
                shift,
                at_ms,
                state: NativeKeyState {
                    base: Some(base),
                    locks: KeyboardLocks::default(),
                },
            });
        }
        let mut event = KeyEvent {
            phase: KeyPhase::Press,
            name: "#".into(),
            code: "Digit3".into(),
            shift: true,
            alt: false,
            ctrl: false,
            super_key: false,
            caps_lock: false,
            num_lock: false,
            focus_generation: 0,
            text: Some("#".into()),
            native_time: Some(500),
        };
        assert_eq!(samples.take(&mut event).unwrap().base, Some('3'));
        assert_eq!(samples.take(&mut event).unwrap().base, Some('2'));
        assert!(samples.take(&mut event).is_none());
    }
}
