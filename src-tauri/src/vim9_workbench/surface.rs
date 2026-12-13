//! Resolve a painted grid cell against the authenticated Vim buffer frame.
//! The WebView never supplies a buffer path, byte offset or window ID.
use jterm_core::vim9::{Vim9Command, Vim9PointerPhase, Vim9RenderFrame, Vim9RenderUpdate};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Motion {
    Press { gesture: u32 },
    Drag { gesture: u32 },
    Release { gesture: u32 },
    Scroll { lines: i32 },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Hit {
    generation: String,
    row: usize,
    column: usize,
    motion: Motion,
}

impl Hit {
    pub(super) fn command(
        &self,
        painted: &Vim9RenderUpdate,
        current: &Vim9RenderFrame,
    ) -> Option<Vim9Command> {
        let frame = painted.frame.as_ref()?;
        if self.generation != painted.generation.to_string()
            || !frame.supported
            || !current.supported
            || frame.has_overlays()
            || current.has_overlays()
            || frame.rows != current.rows
            || frame.columns != current.columns
        {
            return None;
        }
        let window = frame
            .windows
            .iter()
            .find(|win| win.view.contains(self.row, self.column))?;
        let live = current
            .windows
            .iter()
            .find(|win| win.window == window.window)?;
        if live.buffer != window.buffer
            || live.changedtick != window.changedtick
            || live.view != window.view
            || live.leftcol != window.leftcol
            || live.textoff != window.textoff
            || !live.same_first_row(window)
        {
            return None;
        }
        let (gesture, phase) = match self.motion {
            Motion::Scroll { lines } => {
                if lines == 0
                    || lines.unsigned_abs() > 120
                    || !window.native_scroll
                    || !live.native_scroll
                {
                    return None;
                }
                return Some(Vim9Command::ScrollView {
                    window: window.window,
                    buffer: window.buffer,
                    changedtick: window.changedtick,
                    topline: window.topline,
                    leftcol: window.leftcol,
                    skipcol: window.skipcol,
                    lines,
                });
            }
            Motion::Press { gesture } => (gesture, Vim9PointerPhase::Press),
            Motion::Drag { gesture } => (gesture, Vim9PointerPhase::Drag),
            Motion::Release { gesture } => (gesture, Vim9PointerPhase::Release),
        };
        if gesture == 0
            || gesture > i32::MAX as u32
            || !window.native_pointer
            || !live.native_pointer
            || !matches!(current.mode.as_str(), "n" | "v")
        {
            return None;
        }
        let target = frame.anchor_at_cell(self.row, self.column)?.position();
        if target.window != window.window
            || current.anchor_at_cell(self.row, self.column)?.position() != target
        {
            return None;
        }
        Some(Vim9Command::Pointer {
            window: target.window,
            buffer: target.buffer,
            changedtick: target.changedtick,
            line: target.line,
            byte_column: target.byte_column,
            gesture: u64::from(gesture),
            phase,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_core::vim9::{Vim9RenderRect, Vim9RenderRun, Vim9RenderWindow};
    use std::{sync::Arc, time::Instant};

    fn sample() -> (Vim9RenderUpdate, Vim9RenderFrame) {
        let view = Vim9RenderRect {
            row: 0,
            column: 0,
            rows: 4,
            columns: 8,
        };
        let window = Vim9RenderWindow {
            view: view.clone(),
            window: 2,
            buffer: 4,
            changedtick: 5,
            topline: 10,
            native_pointer: true,
            native_scroll: true,
            ..Default::default()
        };
        let run = Vim9RenderRun {
            window: 2,
            line: 10,
            row: 0,
            column: 1,
            text: "中".into(),
            cells: 2,
            byte_start: 1,
            byte_end: 4,
            ..Default::default()
        };
        let frame = Vim9RenderFrame {
            supported: true,
            rows: 5,
            columns: 8,
            mode: "n".into(),
            revision: 44,
            view,
            windows: vec![window],
            runs: vec![run],
            ..Default::default()
        };
        let update = Vim9RenderUpdate {
            generation: 7,
            frame: Some(Arc::new(frame.clone())),
            published_at: Instant::now(),
        };
        (update, frame)
    }
    #[test]
    fn wide_cells_resolve_to_one_source_byte_and_stale_or_covered_cells_are_retired() {
        let (painted, mut current) = sample();
        let mut hit = Hit {
            generation: "7".into(),
            row: 0,
            column: 1,
            motion: Motion::Press { gesture: 3 },
        };
        for column in [1, 2] {
            hit.column = column;
            assert!(matches!(
                hit.command(&painted, &current),
                Some(Vim9Command::Pointer {
                    window: 2,
                    buffer: 4,
                    changedtick: 5,
                    line: 10,
                    byte_column: 1,
                    gesture: 3,
                    phase: Vim9PointerPhase::Press
                })
            ));
        }
        hit.column = 0;
        assert!(hit.command(&painted, &current).is_none());
        hit.column = 1;
        current.popups.push(Default::default());
        assert!(hit.command(&painted, &current).is_none());
        current.popups.clear();
        current.windows[0].changedtick += 1;
        assert!(hit.command(&painted, &current).is_none());
    }
    #[test]
    fn wheel_only_moves_the_original_view_and_respects_the_shared_line_budget() {
        let (painted, mut current) = sample();
        let mut hit = Hit {
            generation: "7".into(),
            row: 1,
            column: 5,
            motion: Motion::Scroll { lines: -4 },
        };
        assert!(matches!(
            hit.command(&painted, &current),
            Some(Vim9Command::ScrollView {
                window: 2,
                topline: 10,
                lines: -4,
                ..
            })
        ));
        hit.motion = Motion::Scroll { lines: 121 };
        assert!(hit.command(&painted, &current).is_none());
        hit.motion = Motion::Scroll { lines: 1 };
        current.windows[0].topline += 1;
        assert!(hit.command(&painted, &current).is_none());
        current.windows[0].topline = 10;
        hit.generation = "6".into();
        assert!(hit.command(&painted, &current).is_none());
    }
}
