//! Scale one decoded snapshot in Cairo. No second, zoom-sized bitmap or
//! document read is needed when stepping between levels.
use super::action;
use gtk::{gdk, gdk_pixbuf, glib, prelude::*};
use std::{cell::Cell, rc::Rc};

const STEPS: &[u16] = &[
    5, 10, 15, 20, 25, 33, 50, 67, 75, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400,
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Zoom {
    In,
    Out,
    Fit,
    Width,
    ToggleFit,
    Actual,
    DoubleClick,
}

pub(super) fn shortcut(key: gdk::keys::Key, mods: gdk::ModifierType) -> Option<Zoom> {
    use gdk::{keys::constants as key, ModifierType as Mods};
    if mods == Mods::CONTROL_MASK | Mods::SHIFT_MASK && key == key::plus {
        return Some(Zoom::In);
    }
    if mods != Mods::CONTROL_MASK {
        return None;
    }
    match key {
        key::plus | key::equal | key::KP_Add => Some(Zoom::In),
        key::minus | key::KP_Subtract => Some(Zoom::Out),
        key::_0 | key::KP_0 => Some(Zoom::Fit),
        key::_1 | key::KP_1 => Some(Zoom::Actual),
        key::_2 | key::KP_2 => Some(Zoom::Width),
        _ => None,
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Scale {
    Fit,
    Width,
    Percent(u16),
}

impl Scale {
    fn factor(self, w: i32, h: i32, width: i32, height: i32) -> f64 {
        match self {
            Self::Fit => fit(w, h, width, height),
            Self::Width => (w as f64 / width as f64).min(4.),
            Self::Percent(p) => f64::from(p) / 100.,
        }
    }

    fn request(self, panel: i32, width: i32, height: i32) -> (i32, i32) {
        match self {
            Self::Fit => (-1, -1),
            // Only request a height. The viewport always controls our width,
            // even when it shrinks or a scrollbar takes up part of the panel.
            Self::Width => (-1, height_at_width(panel, width, height)),
            Self::Percent(p) => {
                let size = |n| (n * i32::from(p) + 99) / 100;
                (size(width), size(height))
            }
        }
    }

    fn target(self, current: f64, command: Zoom) -> Self {
        match command {
            Zoom::In | Zoom::Out => {
                // Compare scale factors directly. Converting the current
                // scale back to a percentage can miss a step at 110%.
                let mut levels = STEPS.iter().copied();
                let step = if command == Zoom::In {
                    levels.find(|&p| f64::from(p) / 100. > current)
                } else {
                    levels.rfind(|&p| f64::from(p) / 100. < current)
                };
                step.map_or(self, Self::Percent)
            }
            Zoom::Actual => Self::Percent(100),
            Zoom::DoubleClick if self == Self::Fit => {
                Self::Percent(if current >= 1. { 200 } else { 100 })
            }
            Zoom::ToggleFit if self == Self::Fit => Self::Width,
            Zoom::Width => Self::Width,
            Zoom::DoubleClick | Zoom::ToggleFit | Zoom::Fit => Self::Fit,
        }
    }
}

fn height_at_width(panel: i32, width: i32, height: i32) -> i32 {
    // Round up so that the last row of the image is reachable.
    (panel.clamp(1, width * 4) * height + width - 1) / width
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Turn {
    Right,
    Left,
}

impl Turn {
    pub fn from_modifiers(mods: gdk::ModifierType) -> Self {
        if mods.contains(gdk::ModifierType::SHIFT_MASK) {
            Self::Left
        } else {
            Self::Right
        }
    }

    pub fn shortcut(key: gdk::keys::Key, mods: gdk::ModifierType) -> Option<Self> {
        use gdk::keys::constants as key;
        (matches!(key, key::r | key::R)
            && (mods.is_empty() || mods == gdk::ModifierType::SHIFT_MASK))
            .then(|| Self::from_modifiers(mods))
    }

    fn point(self, (x, y): (f64, f64)) -> (f64, f64) {
        match self {
            Self::Right => (1. - y, x),
            Self::Left => (y, 1. - x),
        }
    }
}

// Quarter turns clockwise. Use exact axes so a 1:1 view stays pixel aligned.
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
struct Rotation(u8);

impl Rotation {
    fn turned(self, turn: Turn) -> Self {
        let delta = match turn {
            Turn::Right => 1,
            Turn::Left => 3,
        };
        Self((self.0 + delta) % 4)
    }

    fn dimensions(self, width: i32, height: i32) -> (i32, i32) {
        if self.0 % 2 == 1 {
            (height, width)
        } else {
            (width, height)
        }
    }

    fn matrix(self, width: i32, height: i32) -> gtk::cairo::Matrix {
        use gtk::cairo::Matrix;
        let (w, h) = (f64::from(width), f64::from(height));
        match self.0 {
            1 => Matrix::new(0., 1., -1., 0., h, 0.),
            2 => Matrix::new(-1., 0., 0., -1., w, h),
            3 => Matrix::new(0., -1., 1., 0., 0., w),
            _ => Matrix::identity(),
        }
    }
}

pub(super) struct Controls {
    pub bar: gtk::Box,
    pub rotate: gtk::Button,
    pub smaller: gtk::Button,
    pub larger: gtk::Button,
    pub reset: gtk::Button,
    wheel: Cell<f64>,
}

impl Controls {
    pub fn new() -> Self {
        let bar = gtk::Box::new(gtk::Orientation::Horizontal, 0);
        bar.style_context().add_class("linked");
        let rotate = action(
            "object-rotate-right-symbolic",
            "Rotate right (R) · Shift+click to rotate left (Shift+R)",
        );
        rotate.set_focus_on_click(false);
        let smaller = action("zoom-out-symbolic", "Zoom out (Ctrl+−)");
        let larger = action("zoom-in-symbolic", "Zoom in (Ctrl++)");
        let reset = gtk::Button::with_label("Fit");
        for button in [&smaller, &reset, &larger] {
            button.set_focus_on_click(false);
            bar.pack_start(button, false, false, 0);
        }
        Self {
            bar,
            rotate,
            smaller,
            larger,
            reset,
            wheel: Cell::new(0.),
        }
    }

    pub fn update(&self, pic: &Snapshot) {
        let scale = pic.scale();
        // Discard partial touchpad motion across pages or a keyboard zoom.
        self.wheel.set(0.);
        let label = match scale {
            Scale::Fit => "Fit".into(),
            Scale::Width => "Width".into(),
            Scale::Percent(p) => format!("{p}%"),
        };
        self.reset.set_label(&label);
        self.reset.set_tooltip_text(Some(if scale == Scale::Fit {
            "Fit to width (Ctrl+2) · Scroll to read tall pages"
        } else {
            "Fit to panel (Ctrl+0) · Fit to width (Ctrl+2)"
        }));
        // Reserve room for three digits so the minus button stays under
        // the pointer as the value crosses 100% or leaves Fit.
        if let Some(label) = self.reset.child().and_downcast::<gtk::Label>() {
            label.set_width_chars(5);
        }
        self.smaller
            .set_sensitive(scale != Scale::Percent(STEPS[0]));
        self.update_limit(pic);
    }

    pub fn update_limit(&self, pic: &Snapshot) {
        let can_enlarge = match pic.scale() {
            Scale::Width => pic.area.allocated_width() < pic.dimensions().0 * 4,
            Scale::Percent(p) => p < STEPS[STEPS.len() - 1],
            Scale::Fit => true,
        };
        self.larger.set_sensitive(can_enlarge);
    }

    pub fn wheel(&self, event: &gdk::EventScroll) -> Option<Zoom> {
        use gdk::ScrollDirection as Direction;
        let delta = match event.direction() {
            Direction::Up => -1.,
            Direction::Down => 1.,
            Direction::Smooth if !event.is_stop() => event.delta().1,
            _ => {
                self.wheel.set(0.);
                return None;
            }
        };
        let sum = if delta * self.wheel.get() < 0. {
            delta
        } else {
            delta + self.wheel.get()
        };
        if sum.abs() < 1. {
            self.wheel.set(sum);
            return None;
        }
        self.wheel.set(0.);
        Some(if sum < 0. { Zoom::In } else { Zoom::Out })
    }
}

pub(super) struct Snapshot {
    pub area: gtk::DrawingArea,
    pub drag: Rc<super::image_pointer::Drag>,
    width: i32,
    height: i32,
    rotation: Rc<Cell<Rotation>>,
    scale: Rc<Cell<Scale>>,
    pending: Rc<Cell<Option<Anchor>>>,
}

fn fit(w: i32, h: i32, width: i32, height: i32) -> f64 {
    (w as f64 / width as f64)
        .min(h as f64 / height as f64)
        .min(1.)
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Anchor {
    // Coordinates are normalized separately. A point one third of the way
    // across the image need not be one third of the way across the viewport.
    image: (f64, f64),
    viewport: (f64, f64),
}

impl Anchor {
    fn centered(image: (f64, f64)) -> Self {
        Self {
            image,
            viewport: (0.5, 0.5),
        }
    }

    fn place(self, x: &gtk::Adjustment, y: &gtk::Adjustment) {
        for (axis, fraction, target) in [
            (x, self.image.0, self.viewport.0),
            (y, self.image.1, self.viewport.1),
        ] {
            axis.set_value(fraction * axis.upper() - target * axis.page_size());
        }
    }

    fn at_pointer(
        point: (f64, f64),
        canvas: (f64, f64),
        scaled: (f64, f64),
        offset: (f64, f64),
        page: (f64, f64),
    ) -> Option<Self> {
        // Use the same rounded margins as the Cairo drawing code. Empty
        // space outside the image falls back to centered zoom.
        let axis = |p: f64, extent: f64, size: f64, start: f64, visible: f64| {
            let image = (p - margin(extent, size)) / size;
            let viewport = (p - start) / visible;
            ((0.0..=1.0).contains(&image) && (0.0..=1.0).contains(&viewport))
                .then_some((image, viewport))
        };
        let (x, u) = axis(point.0, canvas.0, scaled.0, offset.0, page.0)?;
        let (y, v) = axis(point.1, canvas.1, scaled.1, offset.1, page.1)?;
        Some(Self {
            image: (x, y),
            viewport: (u, v),
        })
    }
}

// Avoid shifting an edge by one pixel when width * scale overshoots
// the integer canvas width by a floating point rounding error.
fn margin(extent: f64, size: f64) -> f64 {
    ((extent - size).max(0.) / 2.).floor()
}

fn center(adj: &gtk::Adjustment) -> f64 {
    if adj.upper() <= adj.page_size() {
        0.5
    } else {
        (adj.value() + adj.page_size() / 2.) / adj.upper()
    }
}

pub(super) fn viewport_center(scroll: &gtk::ScrolledWindow) -> (f64, f64) {
    (center(&scroll.hadjustment()), center(&scroll.vadjustment()))
}

impl Snapshot {
    pub fn new(width: i32, height: i32, rgba: Vec<u8>) -> Self {
        let pixels = gdk_pixbuf::Pixbuf::from_mut_slice(
            rgba,
            gdk_pixbuf::Colorspace::Rgb,
            true,
            8,
            width,
            height,
            4 * width,
        );
        // Convert once at snapshot size. Keep the pixbuf only if GDK
        // could not create a Cairo surface for this display.
        let source = pixels.create_surface(1, None::<&gdk::Window>).ok_or(pixels);
        let area = gtk::DrawingArea::new();
        let scale = Rc::new(Cell::new(Scale::Fit));
        let zoom = scale.clone();
        let rotation = Rc::new(Cell::new(Rotation::default()));
        let angle = rotation.clone();
        area.connect_draw(move |area, cr| {
            let (w, h) = (area.allocated_width(), area.allocated_height());
            let (rw, rh) = angle.get().dimensions(width, height);
            let scale = zoom.get().factor(w, h, rw, rh);
            cr.translate(
                margin(w as f64, rw as f64 * scale),
                margin(h as f64, rh as f64 * scale),
            );
            cr.scale(scale, scale);
            cr.transform(angle.get().matrix(width, height));
            match &source {
                Ok(surface) => {
                    let _ = cr.set_source_surface(surface, 0., 0.);
                }
                Err(pixels) => cr.set_source_pixbuf(pixels, 0., 0.),
            }
            let _ = cr.paint();
            glib::Propagation::Stop
        });

        // GtkViewport updates both adjustments during allocation. A burst
        // of zoom keys before that allocation shares the same focal point.
        let pending = Rc::new(Cell::new(None::<Anchor>));
        let anchor = pending.clone();
        let sizing = scale.clone();
        let angle = rotation.clone();
        area.connect_size_allocate(move |area, _| {
            let Some(port) = area.parent().and_downcast::<gtk::Viewport>() else {
                return;
            };
            let (Some(x), Some(y)) = (port.hadjustment(), port.vadjustment()) else {
                return;
            };
            if sizing.get() == Scale::Width {
                let (rw, rh) = angle.get().dimensions(width, height);
                let height = height_at_width(area.allocated_width(), rw, rh);
                if area.height_request() != height {
                    if anchor.get().is_none() {
                        // Keep the top and bottom pinned when already there.
                        let focus = if y.value() == 0. {
                            0.
                        } else if y.value() + y.page_size() >= y.upper() {
                            1.
                        } else {
                            center(&y)
                        };
                        anchor.set(Some(Anchor::centered((0.5, focus))));
                    }
                    area.set_height_request(height);
                    // GTK ignores a resize queued during allocation. Schedule
                    // the new height for the next layout, after this pass.
                    let weak = area.downgrade();
                    glib::idle_add_local_once(move || {
                        if let Some(area) = weak.upgrade() {
                            area.queue_resize();
                        }
                    });
                    return;
                }
            }
            if let Some(point) = anchor.take() {
                point.place(&x, &y);
            }
        });
        Self {
            area,
            drag: Rc::default(),
            width,
            height,
            rotation,
            scale,
            pending,
        }
    }

    pub fn scale(&self) -> Scale {
        self.scale.get()
    }

    fn dimensions(&self) -> (i32, i32) {
        self.rotation.get().dimensions(self.width, self.height)
    }

    // Ctrl+2 and the next transform can arrive in one frame. Resolve the
    // actual width (including any scrollbar) and the new height before
    // reading the scale or center. At most one height correction is needed.
    fn settle_width(&self, scroll: &gtk::ScrolledWindow) {
        if self.scale() == Scale::Width && self.pending.get().is_some() && scroll.is_mapped() {
            scroll.check_resize();
            if self.pending.get().is_some() {
                self.area.queue_resize();
                scroll.check_resize();
            }
        }
    }

    pub fn rotate(&self, turn: Turn, scroll: &gtk::ScrolledWindow) {
        self.settle_width(scroll);
        let before = self.area.size_request();
        let pending = self.pending.take();
        self.rotation.set(self.rotation.get().turned(turn));
        self.set(self.scale(), scroll.hadjustment().page_size() as i32);
        if self.scale() == Scale::Fit {
            return;
        }
        let mut point = pending.unwrap_or_else(|| Anchor::centered(viewport_center(scroll)));
        point.image = turn.point(point.image);
        if before == self.area.size_request() && pending.is_none() {
            // A square image has no allocation change to trigger the callback.
            point.place(&scroll.hadjustment(), &scroll.vadjustment());
        } else {
            self.pending.set(Some(point));
        }
    }

    pub fn set(&self, scale: Scale, panel: i32) {
        // Any transform invalidates the drag origin, even if the canvas
        // keeps its size (for example, rotating a square snapshot).
        self.drag.finish(&self.area);
        self.scale.set(scale);
        let (width, height) = self.dimensions();
        let (w, h) = scale.request(panel, width, height);
        self.area.set_size_request(w, h);
        self.area.queue_draw();
    }

    pub fn restore(&self, previous: &Self, center: Option<(f64, f64)>) {
        self.rotation.set(previous.rotation.get());
        if previous.scale() != Scale::Fit {
            self.pending.set(center.map(|p| {
                previous
                    .pending
                    .get()
                    .unwrap_or_else(|| Anchor::centered(p))
            }));
            self.set(previous.scale(), previous.area.allocated_width());
        }
    }

    pub fn apply(&self, command: Zoom, scroll: &gtk::ScrolledWindow, pointer: Option<(f64, f64)>) {
        self.settle_width(scroll);
        let (width, height) = self.dimensions();
        // A rapid Fit followed by + can arrive before the old,
        // oversized drawing area has been reallocated.
        let extent = |adj: gtk::Adjustment, fallback| match adj.page_size() as i32 {
            0 => fallback,
            px => px,
        };
        let panel = extent(scroll.hadjustment(), self.area.allocated_width());
        let visible = extent(scroll.vadjustment(), self.area.allocated_height());
        let current = self.scale().factor(panel, visible, width, height);
        let target = self.scale().target(current, command);
        if self.scale() == target {
            return;
        }
        if target == Scale::Fit {
            self.pending.set(Some(Anchor::centered((0.5, 0.5))));
        } else if target == Scale::Width && self.scale() == Scale::Fit {
            // Start a tall page at the top, not halfway down.
            self.pending.set(Some(Anchor::centered((0.5, 0.))));
        } else if self.pending.get().is_none() {
            let anchor = pointer
                .and_then(|point| {
                    let (x, y) = (scroll.hadjustment(), scroll.vadjustment());
                    Anchor::at_pointer(
                        point,
                        (x.upper(), y.upper()),
                        (width as f64 * current, height as f64 * current),
                        (x.value(), y.value()),
                        (x.page_size(), y.page_size()),
                    )
                })
                .unwrap_or_else(|| Anchor::centered(viewport_center(scroll)));
            self.pending.set(Some(anchor));
        }
        // A non-overlay scrollbar consumes width. Letting it disappear when
        // the narrower page fits would make the taller page bring it back
        // every other frame. Reserve the gutter only in Width mode.
        scroll.set_vscrollbar_policy(if target == Scale::Width {
            gtk::PolicyType::Always
        } else {
            gtk::PolicyType::Automatic
        });
        self.set(target, panel);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_quarter_turns_keep_pixel_and_anchor_coordinates_in_sync() {
        for turn in [Turn::Right, Turn::Left] {
            let mut rotation = Rotation::default();
            let mut point = (0.25, 0.75);
            for step in 1..=4 {
                rotation = rotation.turned(turn);
                point = turn.point(point);
                let (w, h) = rotation.dimensions(800, 500);
                assert_eq!(
                    (w, h),
                    if step % 2 == 1 {
                        (500, 800)
                    } else {
                        (800, 500)
                    }
                );
                let m = rotation.matrix(800, 500);
                assert_eq!(
                    m.transform_point(200., 375.),
                    (point.0 * f64::from(w), point.1 * f64::from(h))
                );
                for (x, y) in [(0., 0.), (800., 0.), (0., 500.), (800., 500.)] {
                    let (u, v) = m.transform_point(x, y);
                    assert!(u == 0. || u == f64::from(w));
                    assert!(v == 0. || v == f64::from(h));
                }
            }
            assert_eq!(rotation, Rotation::default());
            assert_eq!(point, (0.25, 0.75));
        }
    }

    #[test]
    fn rotation_shortcuts_leave_reload_and_other_chords_alone() {
        use gdk::{keys::constants as key, ModifierType as Mods};
        for k in [key::r, key::R] {
            assert_eq!(Turn::shortcut(k, Mods::empty()), Some(Turn::Right));
            assert_eq!(Turn::shortcut(k, Mods::SHIFT_MASK), Some(Turn::Left));
            for other in [Mods::CONTROL_MASK, Mods::MOD1_MASK, Mods::SUPER_MASK] {
                assert_eq!(Turn::shortcut(k, other), None);
                assert_eq!(Turn::shortcut(k, other | Mods::SHIFT_MASK), None);
            }
        }
        assert_eq!(Turn::shortcut(key::t, Mods::empty()), None);
    }

    #[test]
    fn fit_is_bounded_and_steps_start_at_the_actual_fit_scale() {
        assert_eq!(fit(840, 720, 300, 280), 1.);
        assert_eq!(fit(320, 400, 640, 900), 400. / 900.);
        let current = fit(320, 400, 640, 900);
        use Scale::{Fit, Percent, Width};
        assert_eq!(Fit.target(current, Zoom::In), Percent(50));
        assert_eq!(Fit.target(current, Zoom::Out), Percent(33));
        assert_eq!(Percent(400).target(4.0, Zoom::In), Percent(400));
        assert_eq!(Percent(5).target(0.05, Zoom::Out), Percent(5));
        assert_eq!(Percent(400).target(4.0, Zoom::Actual), Percent(100));
        assert_eq!(Percent(100).target(1.0, Zoom::Fit), Fit);
        for pair in STEPS.windows(2) {
            assert_eq!(
                Width.target(f64::from(pair[0]) / 100., Zoom::In),
                Percent(pair[1])
            );
            assert_eq!(
                Width.target(f64::from(pair[1]) / 100., Zoom::Out),
                Percent(pair[0])
            );
        }
    }

    #[test]
    fn fit_width_tracks_the_viewport_and_never_requests_horizontal_space() {
        use Scale::{Fit, Percent, Width};
        assert_eq!(Fit.target(0.35, Zoom::ToggleFit), Width);
        assert_eq!(Width.target(0.5, Zoom::ToggleFit), Fit);
        assert_eq!(Width.target(0.5, Zoom::DoubleClick), Fit);
        assert_eq!(Percent(150).target(1.5, Zoom::Width), Width);
        assert_eq!(Width.request(300, 601, 1440), (-1, 719));
        assert_eq!(Width.request(300, 32, 96), (-1, 384));
        assert_eq!(Width.factor(300, 90, 32, 96), 4.);
        assert_eq!(Width.factor(300, 90, 600, 1440), 0.5);
        assert_eq!(Width.target(0.5, Zoom::Out), Percent(33));
        let current = Width.factor(330, 150, 300, 1000);
        assert_eq!(Width.target(current, Zoom::Out), Percent(100));
        assert_eq!(Width.target(0.5, Zoom::In), Percent(67));
        assert_eq!(margin(300., 300.00000000000006), 0.);
    }

    #[test]
    fn pointer_zoom_distinguishes_the_image_from_the_viewport() {
        // A scrolled image with the pointer in the upper right of the view.
        let anchor = Anchor::at_pointer(
            (800., 400.),
            (1000., 800.),
            (1000., 800.),
            (500., 350.),
            (400., 200.),
        )
        .unwrap();
        assert_eq!(anchor.image, (0.8, 0.5));
        assert_eq!(anchor.viewport, (0.75, 0.25));
        // The same source pixel must land back under the pointer at 150%.
        assert_eq!(anchor.image.0 * 1500. - anchor.viewport.0 * 400., 900.);
        assert_eq!(anchor.image.1 * 1200. - anchor.viewport.1 * 200., 550.);
    }

    #[test]
    fn pointer_zoom_accounts_for_rounded_margins_and_unallocated_pages() {
        let locate =
            |point| Anchor::at_pointer(point, (320., 401.), (320., 180.), (0., 0.), (320., 401.));
        let hit = locate((80., 155.)).unwrap();
        assert_eq!(hit.image, (0.25, 0.25));
        assert_eq!(hit.viewport, (0.25, 155. / 401.));
        assert!(locate((80., 109.)).is_none());
        assert!(locate((80., 291.)).is_none());
        assert!(Anchor::at_pointer((0., 0.), (1., 1.), (1., 1.), (0., 0.), (0., 0.)).is_none());
        assert_eq!(
            Scale::Fit.target(0.33, Zoom::DoubleClick),
            Scale::Percent(100)
        );
        assert_eq!(
            Scale::Fit.target(1.0, Zoom::DoubleClick),
            Scale::Percent(200)
        );
    }

    #[test]
    fn zoom_keys_allow_keyboard_and_keypad_without_claiming_other_modifiers() {
        use gdk::{keys::constants as key, ModifierType as Mods};
        let ctrl = Mods::CONTROL_MASK;
        for (key, cmd) in [
            (key::equal, Zoom::In),
            (key::KP_Add, Zoom::In),
            (key::minus, Zoom::Out),
            (key::KP_Subtract, Zoom::Out),
            (key::_0, Zoom::Fit),
            (key::KP_1, Zoom::Actual),
            (key::_2, Zoom::Width),
            (key::KP_2, Zoom::Width),
        ] {
            assert_eq!(shortcut(key, ctrl), Some(cmd));
            assert_eq!(shortcut(key, Mods::empty()), None);
            assert_eq!(shortcut(key, ctrl | Mods::MOD1_MASK), None);
        }
        assert_eq!(shortcut(key::plus, ctrl | Mods::SHIFT_MASK), Some(Zoom::In));
        assert_eq!(shortcut(key::_1, ctrl | Mods::SHIFT_MASK), None);
    }
}
