use super::{LiveBridge, ViewportPixels};
use crate::protocol_v4::Counter;
use jterm_engine::{
    frame::Stamp,
    mouse::{MouseEncoding, MouseInput, MouseTracking},
    terminal::Terminal,
};
use std::time::{Duration, Instant};

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Tracking {
    PressOnly,
    Button,
    Drag,
    Any,
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct MouseView {
    layout: Counter,
    revision: Counter,
    generation: u32,
    tracking: Tracking,
    #[serde(skip_serializing_if = "Option::is_none")]
    pixels: Option<ViewportPixels>,
}

/// Wheel-only alternate-screen scrolling; separate from negotiated mouse tracking.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct AlternateScrollView {
    layout: Counter,
    revision: Counter,
    generation: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Button {
    Left,
    Middle,
    Right,
}

impl Button {
    fn code(self) -> u8 {
        match self {
            Self::Left => 0,
            Self::Middle => 1,
            Self::Right => 2,
        }
    }
}

#[derive(Debug, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Press,
    Release,
    Motion,
    WheelUp,
    WheelDown,
}

#[derive(Debug, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
struct PointerPixels {
    x: u32,
    y: u32,
}

#[derive(Debug, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct MouseReport {
    layout: Counter,
    revision: Counter,
    generation: u32,
    row: usize,
    col: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pixels: Option<PointerPixels>,
    kind: Action,
    button: Option<Button>,
    alt: bool,
    ctrl: bool,
}

#[derive(Clone, Copy)]
pub struct PrimaryPress {
    row: usize,
    col: usize,
    revision: u64,
    layout: u64,
    generation: u32,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum LinkGesture {
    Press,
    Release,
    Motion,
    Cancel,
}

impl MouseReport {
    /// Native observers may inspect gestures without accepting a renderer path.
    pub fn local_link_gesture(&self) -> (LinkGesture, usize, usize, u32, u64) {
        let kind = if self.alt || self.ctrl {
            LinkGesture::Cancel
        } else {
            match (&self.kind, &self.button) {
                (Action::Press, Some(Button::Left)) => LinkGesture::Press,
                (Action::Release, Some(Button::Left)) => LinkGesture::Release,
                (Action::Motion, _) => LinkGesture::Motion,
                _ => LinkGesture::Cancel,
            }
        };
        (kind, self.row, self.col, self.generation, self.layout.get())
    }

    /// Only a plain primary press can activate a native terminal action.
    pub fn plain_left_press(&self) -> Option<PrimaryPress> {
        (matches!(self.kind, Action::Press)
            && self.button == Some(Button::Left)
            && !self.alt
            && !self.ctrl)
            .then_some(PrimaryPress {
                row: self.row,
                col: self.col,
                revision: self.revision.get(),
                layout: self.layout.get(),
                generation: self.generation,
            })
    }
}

#[derive(Default)]
pub(super) struct Mouse {
    pressed: Option<Pressed>,
    primary_press: Option<(Instant, PrimaryPress)>,
}

#[derive(Clone, Copy)]
struct Pressed {
    stamp: Stamp,
    generation: u32,
    button: Button,
}

/// Vim resolves the row and double-click timing. The WebView may only
/// request a complete primary click or one wheel notch on the observed grid.
#[derive(Clone, Copy, Debug, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EditorMouse {
    Click,
    WheelUp,
    WheelDown,
}

impl LiveBridge {
    /// A cursor repaint changes the PTY revision even when the clicked row is
    /// identical. Compare the observed row, including composed characters,
    /// and enqueue both click phases before Vim can switch buffers.
    pub fn editor_pointer(
        &mut self,
        owner: &crate::semantic::Attachment,
        observed: &[Option<super::ObserverFrame>],
        revision: Counter,
        (rows, columns): (usize, usize),
        (row, column): (usize, usize),
        motion: EditorMouse,
    ) -> Result<(), String> {
        self.flush_editor_input(owner)?;
        self.pump_unpublished()?;
        if self.resize_held(Instant::now()) || self.mouse.pressed.is_some() {
            return Ok(());
        }
        let terminal = self.session.as_ref().unwrap().terminal();
        let frame = terminal.frame()?;
        if terminal.publication_held()
            || !terminal.alternate_screen_active()
            || frame.cols() != columns
            || frame.rows().len() != rows
            || row >= rows
            || column >= columns
            || !observed.iter().flatten().any(|view| {
                view.session == self.id
                    && view.frame.stamp().revision == revision.get()
                    && same_surface(view.frame.stamp(), frame.stamp())
                    && view.frame.rows().get(row) == frame.rows().get(row)
                    && view.frame.row_clusters(row).eq(frame.row_clusters(row))
            })
        {
            return Ok(());
        }
        let input = match motion {
            EditorMouse::Click => MouseInput::Press(0),
            EditorMouse::WheelUp => MouseInput::WheelUp,
            EditorMouse::WheelDown => MouseInput::WheelDown,
        };
        let Some(mut bytes) = terminal.encode_mouse(input, column, row, 0) else {
            return Ok(());
        };
        if matches!(motion, EditorMouse::Click) {
            if let Some(release) = terminal.encode_mouse(MouseInput::Release(0), column, row, 0) {
                bytes.extend(release);
            }
        }
        self.enqueue(owner.epoch, bytes)
    }

    /// Resolve a current press, counting it as a double click only after the
    /// PTY received a press on this cell and the button was released.
    pub fn native_press_cell(&mut self, press: PrimaryPress) -> Option<(usize, usize, bool)> {
        let view = self.mouse_view(self.epoch).ok()??;
        if view.layout.get() != press.layout
            || view.revision.get() != press.revision
            || view.generation != press.generation
            || self.mouse.pressed.is_some()
        {
            return None;
        }
        let double = self
            .mouse
            .primary_press
            .take()
            .is_some_and(|(at, previous)| {
                previous.row == press.row
                    && previous.col == press.col
                    && previous.generation == press.generation
                    && previous.layout == press.layout
                    && at.elapsed() <= Duration::from_millis(450)
            });
        Some((press.row, press.col, double))
    }
}

impl Mouse {
    pub(super) fn retire(&mut self) {
        self.primary_press = None;
        self.pressed = None;
    }

    pub(super) fn view(&self, terminal: &Terminal, presented: Stamp) -> Option<MouseView> {
        let profile = terminal.mouse_report_profile()?;
        let tracking = match profile.tracking {
            MouseTracking::PressOnly => Tracking::PressOnly,
            MouseTracking::Button => Tracking::Button,
            MouseTracking::Drag => Tracking::Drag,
            MouseTracking::Any => Tracking::Any,
        };
        let current = terminal.frame().ok()?.stamp();
        if presented != current || terminal.publication_held() {
            return None;
        }
        let pixels = if profile.encoding == MouseEncoding::SgrPixels {
            let (width, height) = terminal.mouse_pixel_extent()?;
            Some(ViewportPixels { width, height })
        } else {
            None
        };
        Some(MouseView {
            layout: Counter::new(presented.layout)?,
            revision: Counter::new(presented.revision)?,
            generation: generation(terminal)?,
            tracking,
            pixels,
        })
    }

    pub(super) fn alternate_view(
        &self,
        terminal: &Terminal,
        presented: Stamp,
    ) -> Option<AlternateScrollView> {
        if !terminal.alternate_scroll_active()
            || terminal.publication_held()
            || terminal.frame().ok()?.stamp() != presented
        {
            return None;
        }
        Some(AlternateScrollView {
            layout: Counter::new(presented.layout)?,
            revision: Counter::new(presented.revision)?,
            generation: generation(terminal)?,
        })
    }

    pub(super) fn presented_stamp(
        &self,
        report: &MouseReport,
        mut published: impl Iterator<Item = Stamp>,
    ) -> Option<Stamp> {
        let matches = |stamp: &Stamp| {
            report.revision.get() == stamp.revision && report.layout.get() == stamp.layout
        };
        // A release may refer to the surface that accepted its press even
        // after that exact publication leaves the bounded frame ledger.
        if let Some(held) = self.pressed.filter(|held| {
            matches!(report.kind, Action::Release)
                && report.button == Some(held.button)
                && report.generation == held.generation
                && matches(&held.stamp)
        }) {
            return Some(held.stamp);
        }
        published.find(matches)
    }

    pub(super) fn send(
        &mut self,
        session: &mut jterm_headless_session_spike::Session,
        presented: Stamp,
        report: MouseReport,
    ) -> Result<bool, String> {
        let terminal = session.terminal();
        let profile = terminal.mouse_report_profile();
        if profile.is_none()
            && (!terminal.alternate_scroll_active()
                || !matches!(report.kind, Action::WheelUp | Action::WheelDown)
                || report.button.is_some())
        {
            return Ok(false);
        }
        if generation(terminal) != Some(report.generation) {
            return Ok(false);
        }
        let current = terminal.frame()?.stamp();
        if !same_surface(presented, current) {
            return Ok(false);
        }
        let held = self.pressed.filter(|held| {
            held.generation == report.generation && same_surface(held.stamp, presented)
        });
        let primary = report
            .plain_left_press()
            .filter(|_| terminal.alternate_screen_active());
        let input = match (report.kind, report.button) {
            (Action::Press, Some(button)) if held.is_none() => MouseInput::Press(button.code()),
            (Action::Release, Some(button)) if held.is_some_and(|held| held.button == button) => {
                MouseInput::Release(button.code())
            }
            (Action::Motion, button) if held.map(|held| held.button) == button => {
                MouseInput::Motion(button.map(Button::code))
            }
            (Action::WheelUp, None) => MouseInput::WheelUp,
            (Action::WheelDown, None) => MouseInput::WheelDown,
            _ => return Ok(false),
        };
        if terminal.publication_held() && !matches!(input, MouseInput::Release(_)) {
            return Ok(false);
        }
        let modifiers = (u8::from(report.alt) << 3) | (u8::from(report.ctrl) << 4);
        let pixels = report.pixels.map(|point| (point.x, point.y));
        let Some(bytes) =
            terminal.encode_mouse_with_pixels(input, report.col, report.row, modifiers, pixels)
        else {
            return Ok(false);
        };
        session.submit_input(bytes)?;
        match input {
            MouseInput::Press(_) => self.primary_press = primary.map(|p| (Instant::now(), p)),
            MouseInput::WheelUp | MouseInput::WheelDown => self.primary_press = None,
            MouseInput::Release(_) | MouseInput::Motion(Some(_))
                if self
                    .primary_press
                    .is_some_and(|(_, p)| p.row != report.row || p.col != report.col) =>
            {
                self.primary_press = None;
            }
            _ => {}
        }
        match input {
            MouseInput::Press(_)
                if profile.is_some_and(|profile| profile.tracking != MouseTracking::PressOnly) =>
            {
                self.pressed = report.button.map(|button| Pressed {
                    stamp: presented,
                    generation: report.generation,
                    button,
                });
            }
            MouseInput::Press(_) | MouseInput::Release(_) => self.pressed = None,
            _ => {}
        }
        Ok(true)
    }
}

fn generation(terminal: &Terminal) -> Option<u32> {
    u32::try_from(terminal.mouse_report_generation()).ok()
}

fn same_surface(left: Stamp, right: Stamp) -> bool {
    left.epoch == right.epoch && left.layout == right.layout && left.screen == right.screen
}

#[cfg(test)]
mod link_observer_tests {
    use super::*;
    #[test]
    fn native_link_observer_requires_unmodified_primary_button_and_keeps_layout() {
        let make = |kind: &str, button: &str, ctrl: bool| {
            serde_json::from_value::<MouseReport>(serde_json::json!({
                "layout":"7","revision":"11","generation":9,"row":2,"col":3,
                "kind":kind,"button":button,"alt":false,"ctrl":ctrl
            }))
            .unwrap()
        };
        assert_eq!(
            make("press", "left", false).local_link_gesture(),
            (LinkGesture::Press, 2, 3, 9, 7)
        );
        assert_eq!(
            make("release", "left", false).local_link_gesture().0,
            LinkGesture::Release
        );
        assert_eq!(
            make("motion", "left", false).local_link_gesture().0,
            LinkGesture::Motion
        );
        for (kind, button, ctrl) in [
            ("press", "left", true),
            ("press", "right", false),
            ("wheel_up", "left", false),
        ] {
            assert_eq!(
                make(kind, button, ctrl).local_link_gesture().0,
                LinkGesture::Cancel
            );
        }
    }
}
