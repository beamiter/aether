//! Resolve a painted grid cell against the authenticated Vim buffer frame.
//! The WebView never supplies a buffer path, byte offset or window ID.
use jterm_core::vim9::{
    Vim9Command, Vim9CompletionAction, Vim9PointerPhase, Vim9RenderFrame, Vim9RenderUpdate,
};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Motion {
    Press { gesture: u32 },
    Drag { gesture: u32 },
    Release { gesture: u32 },
    Scroll { lines: i32 },
    Completion { action: Vim9CompletionAction },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Hit {
    generation: String,
    row: usize,
    column: usize,
    /// Inverse of the presented split translation at the clicked pixel.
    /// Always an integer count of display rows, never a buffer position.
    #[serde(default, rename = "sourceRowOffset")]
    source_row_offset: i32,
    motion: Motion,
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct Gesture {
    id: u64,
    window: i64,
    buffer: i64,
    changedtick: u64,
}

#[derive(Default)]
pub(super) struct Paint {
    pub(super) latest: Option<Vim9RenderUpdate>,
    previous: Option<Vim9RenderUpdate>,
    active: Option<Gesture>,
}

impl Paint {
    /// A picker action can confirm the selected row. Require the actual
    /// presented revision and popup, even for consecutive identical labels.
    pub(super) fn picker_hit(
        &self,
        generation: &str,
        row: usize,
        column: usize,
        current: &Vim9RenderFrame,
    ) -> bool {
        let Some(update) = &self.latest else {
            return false;
        };
        let Some(painted) = &update.frame else {
            return false;
        };
        let [picker] = painted.popups.as_slice() else {
            return false;
        };
        generation == update.generation.to_string()
            && painted.revision == current.revision
            && painted.columns == current.columns
            && painted.rows == current.rows
            && painted.window == current.window
            && painted.buffer == current.buffer
            && painted.changedtick == current.changedtick
            && picker.kind == "picker"
            && picker.view.contains(row, column)
            && [painted.as_ref(), current]
                .iter()
                .all(|frame| frame.supported && frame.mode == "n" && frame.completion.is_none())
            && painted.popups == current.popups
    }

    pub(super) fn tabline_hit(
        &self,
        generation: &str,
        column: usize,
        current: &Vim9RenderFrame,
    ) -> bool {
        let Some(update) = &self.latest else {
            return false;
        };
        let Some(painted) = &update.frame else {
            return false;
        };
        generation == update.generation.to_string()
            && painted.revision == current.revision
            && painted.columns == current.columns
            && painted.rows == current.rows
            && column < current.columns
            && [painted.as_ref(), current].iter().all(|frame| {
                frame.supported
                    && frame.mode == "n"
                    && !frame.has_overlays()
                    && frame.paint_views().map(|view| view.row).min() == Some(1)
            })
    }

    pub(super) fn cancel(&mut self) {
        self.active = None;
        self.previous = None;
    }

    pub(super) fn poll(&mut self, seen: Option<&str>, next: Option<Vim9RenderUpdate>) {
        // WebKit may still be dispatching a pointer event against the image
        // acknowledged by this poll. Retain only that image for one handoff.
        self.previous = None;
        if let Some(next) = next.filter(|update| update.generation > 0) {
            if next.frame.is_none() {
                self.cancel();
            }
            self.previous = self
                .latest
                .replace(next)
                .filter(|old| seen.is_some_and(|id| id == old.generation.to_string()));
        }
    }

    pub(super) fn command(
        &mut self,
        hit: Hit,
        current: Option<&Vim9RenderFrame>,
    ) -> Option<Vim9Command> {
        let active = self.active.take();
        let current = current?;
        let latest = self.latest.as_ref()?;
        let command = if let Some(command) = hit.command(latest, current) {
            self.previous = None;
            command
        } else {
            if !matches!(hit.motion, Motion::Drag { .. } | Motion::Release { .. })
                && !(active.is_none()
                    && matches!(hit.motion, Motion::Press { .. } | Motion::Completion { .. }))
            {
                return None;
            }
            let previous = self.previous.as_ref()?;
            // Both the outgoing frame and the live snapshot must agree with
            // the acknowledged frame down to the exact source byte.
            hit.command(previous, latest.frame.as_deref()?)?;
            hit.command(previous, current)?
        };
        if let Vim9Command::Pointer {
            window,
            buffer,
            changedtick,
            gesture,
            phase,
            ..
        } = command
        {
            let source = Gesture {
                id: gesture,
                window,
                buffer,
                changedtick,
            };
            if phase != Vim9PointerPhase::Press && active != Some(source) {
                return None;
            }
            if phase == Vim9PointerPhase::Release {
                self.previous = None;
            } else {
                self.active = Some(source);
            }
        }
        Some(command)
    }
}

impl Hit {
    fn command(
        &self,
        painted: &Vim9RenderUpdate,
        current: &Vim9RenderFrame,
    ) -> Option<Vim9Command> {
        let frame = painted.frame.as_ref()?;
        if self.generation != painted.generation.to_string()
            || !frame.supported
            || !current.supported
            || frame.rows != current.rows
            || frame.columns != current.columns
        {
            return None;
        }
        if let Motion::Completion { action } = self.motion {
            // Only the shared core can turn a candidate cell into a menu ID
            // and filtered item index. A repaint can add documentation, but
            // must never turn an old click into acceptance of another item.
            if self.source_row_offset != 0
                || frame.window != current.window
                || frame.buffer != current.buffer
                || frame.changedtick != current.changedtick
            {
                return None;
            }
            let resolve = |image: &Vim9RenderFrame| match image.completion_input(
                self.row,
                self.column,
                action,
            )? {
                Vim9Command::CompletionInput { menu_id, index, .. } => Some((menu_id, index)),
                _ => None,
            };
            let (painted_menu, painted_index) = resolve(frame)?;
            let (menu_id, index) = resolve(current)?;
            // A step is relative to Vim's selection, even if the previous
            // step just paged this menu beneath the stationary pointer.
            let step = matches!(
                action,
                Vim9CompletionAction::Previous | Vim9CompletionAction::Next
            );
            return (painted_menu == menu_id && (step || painted_index == index)).then_some(
                Vim9Command::CompletionInput {
                    menu_id,
                    index,
                    motion: action,
                },
            );
        }
        if frame.has_overlays() || current.has_overlays() {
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
        {
            return None;
        }
        // The key ahead of a wheel event may already have scrolled Vim
        // while WebKit is still showing the old first row. A relative
        // wheel step follows that keyboard movement within the sampled
        // range. Never rebase a pointer or replay an acknowledged wheel.
        if !live.same_first_row(window)
            && !(matches!(self.motion, Motion::Scroll { .. })
                && frame.mode == current.mode
                && frame.window == current.window
                && live.scroll_ack == window.scroll_ack
                && window
                    .topline_shift(live)
                    .is_some_and(|n| n.unsigned_abs() <= 8))
        {
            return None;
        }
        let (gesture, phase) = match self.motion {
            Motion::Scroll { lines } => {
                if self.source_row_offset != 0
                    || lines == 0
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
                    topline: live.topline,
                    leftcol: window.leftcol,
                    skipcol: live.skipcol,
                    lines,
                });
            }
            Motion::Press { gesture } => (gesture, Vim9PointerPhase::Press),
            Motion::Drag { gesture } => (gesture, Vim9PointerPhase::Drag),
            Motion::Release { gesture } => (gesture, Vim9PointerPhase::Release),
            Motion::Completion { .. } => return None,
        };
        if gesture == 0
            || gesture > i32::MAX as u32
            || !window.native_pointer
            || !live.native_pointer
            || !matches!(current.mode.as_str(), "n" | "v")
        {
            return None;
        }
        let resolve = |frame: &Vim9RenderFrame| {
            if self.source_row_offset == 0 && phase == Vim9PointerPhase::Press {
                return Some(frame.anchor_at_cell(self.row, self.column)?.position());
            }
            if self.source_row_offset.unsigned_abs() > 8
                || (phase == Vim9PointerPhase::Press
                    && (!window.native_scroll || !live.native_scroll))
            {
                return None;
            }
            // Use the same viewport resolver as the other hosts, in grid
            // units. It rejects unsampled margins and display-only cells.
            let view = jterm_core::vim9::Vim9Viewport::new(
                frame,
                window.window,
                super::METRICS,
                -(self.source_row_offset as f32) * super::METRICS.line_height,
            )?;
            let x = (self.column as f32 + 0.5) * super::METRICS.cell_width;
            let y = (self.row as f32 + 0.5) * super::METRICS.line_height;
            // A captured drag can cross the gutter or EOF. Characterwise
            // Visual mode keeps native_pointer but turns native_scroll off.
            let anchor = if phase == Vim9PointerPhase::Press {
                view.anchor_at(x, y)
            } else {
                view.drag_anchor_at(x, y)
            };
            Some(anchor?.position)
        };
        let target = resolve(frame)?;
        if target.window != window.window || resolve(current)? != target {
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
            botline: 13,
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
    fn picker_input_is_confined_to_one_current_vim_popup() {
        let (mut update, mut frame) = sample();
        frame.popups.push(jterm_core::vim9::Vim9RenderPopup {
            kind: "picker".into(),
            id: 27,
            view: Vim9RenderRect {
                row: 1,
                column: 2,
                rows: 2,
                columns: 5,
            },
            ..Default::default()
        });
        let mut paint = Paint::default();
        update.frame = Some(Arc::new(frame.clone()));
        paint.poll(None, Some(update));
        assert!(paint.picker_hit("7", 1, 2, &frame));
        assert!(!paint.picker_hit("6", 1, 2, &frame));
        assert!(!paint.picker_hit("7", 1, 7, &frame));
        assert!(!paint.picker_hit("7", 3, 2, &frame));
        let changes: &[fn(&mut Vim9RenderFrame)] = &[
            |f| f.revision += 1,
            |f| f.changedtick += 1,
            |f| f.mode = "i".into(),
            |f| f.supported = false,
            |f| f.completion = Some(Default::default()),
            |f| f.popups[0].id += 1,
            |f| f.popups[0].kind = "hover".into(),
            |f| f.popups.push(Default::default()),
            |f| f.popups.clear(),
        ];
        for change in changes {
            let mut current = frame.clone();
            change(&mut current);
            assert!(!paint.picker_hit("7", 1, 2, &current));
        }
    }

    #[test]
    fn tab_click_requires_the_same_exposed_top_row_and_generation() {
        let (mut update, mut frame) = sample();
        let mut paint = Paint::default();
        paint.poll(None, Some(update.clone()));
        assert!(!paint.tabline_hit("7", 0, &frame));
        frame.windows[0].view.row = 1;
        frame.view.row = 1;
        update.frame = Some(Arc::new(frame.clone()));
        paint.poll(None, Some(update));
        assert!(paint.tabline_hit("7", 7, &frame));
        assert!(!paint.tabline_hit("7", 8, &frame));
        assert!(!paint.tabline_hit("6", 0, &frame));
        let changes: &[fn(&mut Vim9RenderFrame)] = &[
            |f| f.windows[0].view.row = 0,
            |f| f.revision += 1,
            |f| f.mode = "i".into(),
            |f| f.supported = false,
            |f| f.completion = Some(Default::default()),
        ];
        for change in changes {
            let mut current = frame.clone();
            change(&mut current);
            assert!(!paint.tabline_hit("7", 0, &current));
        }
    }

    fn hit(generation: u64, motion: Motion) -> Hit {
        Hit {
            generation: generation.to_string(),
            row: 0,
            column: 1,
            source_row_offset: 0,
            motion,
        }
    }

    fn pressed() -> (Paint, Vim9RenderFrame) {
        let (mut update, mut frame) = sample();
        frame.runs.push(Vim9RenderRun {
            window: 2,
            line: 10,
            row: 0,
            column: 3,
            text: "X".into(),
            cells: 1,
            byte_start: 4,
            byte_end: 5,
            ..Default::default()
        });
        update.frame = Some(Arc::new(frame.clone()));
        let mut paint = Paint::default();
        paint.poll(None, Some(update));
        assert!(paint
            .command(hit(7, Motion::Press { gesture: 3 }), Some(&frame))
            .is_some());
        (paint, frame)
    }

    fn publish(paint: &mut Paint, seen: Option<&str>, frame: &Vim9RenderFrame) {
        paint.poll(
            seen,
            Some(Vim9RenderUpdate {
                generation: 8,
                frame: Some(Arc::new(frame.clone())),
                published_at: Instant::now(),
            }),
        );
    }

    #[test]
    fn cursor_repaint_allows_the_painted_drag_and_release_until_acknowledged() {
        let (mut paint, mut frame) = pressed();
        frame.revision += 1;
        publish(&mut paint, Some("7"), &frame);
        for (column, byte) in [(2, 1), (3, 4)] {
            let mut drag = hit(7, Motion::Drag { gesture: 3 });
            drag.column = column;
            assert!(matches!(paint.command(drag, Some(&frame)),
                Some(Vim9Command::Pointer { byte_column, phase: Vim9PointerPhase::Drag, .. }) if byte_column == byte));
        }
        let release = || Hit {
            column: 3,
            ..hit(7, Motion::Release { gesture: 3 })
        };
        assert!(matches!(
            paint.command(release(), Some(&frame)),
            Some(Vim9Command::Pointer {
                byte_column: 4,
                phase: Vim9PointerPhase::Release,
                ..
            })
        ));
        assert!(paint.command(release(), Some(&frame)).is_none());
        assert!(paint
            .command(hit(8, Motion::Drag { gesture: 3 }), Some(&frame))
            .is_none());
    }

    #[test]
    fn only_the_active_gesture_can_continue_during_one_acknowledged_handoff() {
        for stale in [
            hit(7, Motion::Press { gesture: 4 }),
            hit(7, Motion::Scroll { lines: 1 }),
            hit(7, Motion::Drag { gesture: 4 }),
            hit(8, Motion::Release { gesture: 4 }),
            hit(6, Motion::Release { gesture: 3 }),
        ] {
            let (mut paint, frame) = pressed();
            publish(&mut paint, Some("7"), &frame);
            assert!(paint.command(stale, Some(&frame)).is_none());
        }
        let release = |generation| hit(generation, Motion::Release { gesture: 3 });
        for seen in [None, Some("6"), Some("7")] {
            let (mut paint, frame) = pressed();
            publish(&mut paint, seen, &frame);
            if seen == Some("7") {
                paint.poll(Some("8"), None);
            }
            assert!(paint.command(release(7), Some(&frame)).is_none());
        }
        let (mut paint, frame) = pressed();
        publish(&mut paint, Some("7"), &frame);
        paint.poll(Some("8"), None);
        assert!(paint.command(release(8), Some(&frame)).is_some());
    }

    #[test]
    fn a_fresh_hit_cannot_continue_a_press_on_another_source() {
        let changes: &[fn(&mut Vim9RenderFrame)] = &[
            |f| {
                f.windows[0].window += 1;
                for run in &mut f.runs {
                    run.window += 1;
                }
            },
            |f| f.windows[0].buffer += 1,
            |f| f.windows[0].changedtick += 1,
        ];
        for change in changes {
            let (mut paint, mut frame) = pressed();
            change(&mut frame);
            publish(&mut paint, Some("7"), &frame);
            let drag = hit(8, Motion::Drag { gesture: 3 });
            assert!(drag
                .command(paint.latest.as_ref().unwrap(), &frame)
                .is_some());
            assert!(paint.command(drag, Some(&frame)).is_none());
        }
    }

    #[test]
    fn handoff_checks_the_source_on_both_the_new_publication_and_live_frame() {
        let changes: &[fn(&mut Vim9RenderFrame)] = &[
            |f| f.windows[0].window += 1,
            |f| f.windows[0].buffer += 1,
            |f| f.windows[0].changedtick += 1,
            |f| f.windows[0].topline += 1,
            |f| f.windows[0].native_pointer = false,
            |f| f.runs[0].byte_start += 1,
            |f| f.popups.push(Default::default()),
        ];
        for change in changes {
            let (mut paint, frame) = pressed();
            let mut other = frame.clone();
            change(&mut other);
            let drag = || hit(7, Motion::Drag { gesture: 3 });
            publish(&mut paint, Some("7"), &other);
            assert!(paint.command(drag(), Some(&frame)).is_none());
            let (mut paint, _) = pressed();
            publish(&mut paint, Some("7"), &frame);
            assert!(paint.command(drag(), Some(&other)).is_none());
        }
    }

    #[test]
    fn wide_cells_resolve_to_one_source_byte_and_stale_or_covered_cells_are_retired() {
        let (painted, mut current) = sample();
        let mut hit = Hit {
            generation: "7".into(),
            row: 0,
            column: 1,
            source_row_offset: 0,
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
    fn shifted_pointer_requires_the_same_real_margin_in_both_frames() {
        let (mut painted, mut current) = sample();
        let mut input = hit(7, Motion::Press { gesture: 3 });
        input.source_row_offset = -1;
        assert!(input.command(&painted, &current).is_none());
        let mut margin = jterm_core::vim9::Vim9RenderMarginRow {
            row: -1,
            line: 9,
            byte_length: 4,
            runs: current.runs.clone(),
            ..Default::default()
        };
        margin.runs[0].line = 9;
        current.windows[0].overscan.push(margin);
        painted.frame = Some(Arc::new(current.clone()));
        assert!(matches!(
            input.command(&painted, &current),
            Some(Vim9Command::Pointer {
                line: 9,
                byte_column: 1,
                ..
            })
        ));
        input.source_row_offset = -9;
        assert!(input.command(&painted, &current).is_none());
        input.source_row_offset = -1;
        current.windows[0].overscan.clear();
        assert!(input.command(&painted, &current).is_none());
        input.motion = Motion::Scroll { lines: 1 };
        assert!(input.command(&painted, &current).is_none());
    }

    #[test]
    fn visual_drag_uses_the_captured_split_even_in_the_gutter_or_below_eof() {
        let (mut update, mut frame) = sample();
        frame.mode = "v".into();
        frame.windows[0].native_scroll = false;
        frame.windows[0].botline = 10;
        frame.windows[0].line_lengths = vec![4];
        update.frame = Some(Arc::new(frame.clone()));
        let mut drag = hit(7, Motion::Drag { gesture: 3 });
        drag.column = 0;
        drag.row = 3;
        assert!(matches!(
            drag.command(&update, &frame),
            Some(Vim9Command::Pointer {
                line: 10,
                byte_column: 1,
                ..
            })
        ));
        drag.column = 7;
        assert!(matches!(
            drag.command(&update, &frame),
            Some(Vim9Command::Pointer {
                line: 10,
                byte_column: 4,
                ..
            })
        ));
        drag.source_row_offset = 1;
        assert!(drag.command(&update, &frame).is_none());
        let mut margin = frame.runs[0].clone();
        margin.line = 9;
        frame.windows[0]
            .overscan
            .push(jterm_core::vim9::Vim9RenderMarginRow {
                row: -1,
                line: 9,
                byte_length: 4,
                runs: vec![margin],
                ..Default::default()
            });
        drag.source_row_offset = -1;
        drag.column = 2;
        drag.row = 0;
        update.frame = Some(Arc::new(frame.clone()));
        assert!(matches!(
            drag.command(&update, &frame),
            Some(Vim9Command::Pointer {
                line: 9,
                byte_column: 1,
                ..
            })
        ));
        drag.motion = Motion::Press { gesture: 4 };
        assert!(drag.command(&update, &frame).is_none());
    }

    #[test]
    fn candidate_hit_must_name_the_same_live_filtered_item_on_both_frames() {
        use Vim9CompletionAction::*;
        let (mut update, mut frame) = sample();
        frame.mode = "ic".into();
        frame.completion = Some(jterm_core::vim9::Vim9RenderCompletion {
            menu_id: 81,
            first: 17,
            scrollbar: true,
            view: frame.view.clone(),
            ..Default::default()
        });
        update.frame = Some(Arc::new(frame.clone()));
        let mut click = hit(7, Motion::Completion { action: Accept });
        click.row = 2;
        assert!(matches!(
            click.command(&update, &frame),
            Some(Vim9Command::CompletionInput {
                menu_id: 81,
                index: 19,
                motion: Accept
            })
        ));
        for change in [
            (|f: &mut Vim9RenderFrame| f.completion.as_mut().unwrap().first += 1)
                as fn(&mut Vim9RenderFrame),
            |f| f.completion.as_mut().unwrap().menu_id += 1,
            |f| f.changedtick += 1,
            |f| f.completion = None,
            |f| {
                f.popups.push(jterm_core::vim9::Vim9RenderPopup {
                    zindex: 100,
                    view: f.view.clone(),
                    ..Default::default()
                })
            },
        ] {
            let mut live = frame.clone();
            change(&mut live);
            assert!(click.command(&update, &live).is_none());
        }
        assert!(hit(7, Motion::Press { gesture: 1 })
            .command(&update, &frame)
            .is_none());
        click.column = 7;
        assert!(click.command(&update, &frame).is_none());
        click.motion = Motion::Completion { action: Previous };
        assert!(click.command(&update, &frame).is_some());
        frame.completion.as_mut().unwrap().first += 1;
        assert!(matches!(
            click.command(&update, &frame),
            Some(Vim9Command::CompletionInput {
                menu_id: 81,
                index: 20,
                motion: Previous
            })
        ));
        frame.completion.as_mut().unwrap().menu_id += 1;
        assert!(click.command(&update, &frame).is_none());
        frame.completion.as_mut().unwrap().menu_id -= 1;
        click.source_row_offset = 1;
        assert!(click.command(&update, &frame).is_none());
    }

    #[test]
    fn wheel_only_moves_the_original_view_and_respects_the_shared_line_budget() {
        let (painted, mut current) = sample();
        let mut hit = Hit {
            generation: "7".into(),
            row: 1,
            column: 5,
            source_row_offset: 0,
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
        assert!(matches!(
            hit.command(&painted, &current),
            Some(Vim9Command::ScrollView {
                topline: 11,
                lines: 1,
                ..
            })
        ));
        current.windows[0].scroll_ack += 1;
        assert!(hit.command(&painted, &current).is_none());
        current.windows[0].scroll_ack = 0;
        current.windows[0].topline = 30;
        assert!(hit.command(&painted, &current).is_none());
        current.windows[0].topline = 10;
        hit.generation = "6".into();
        assert!(hit.command(&painted, &current).is_none());
    }
}
