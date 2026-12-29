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
    Actual,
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
        _ => None,
    }
}

fn step(current: f64, command: Zoom) -> Option<u16> {
    match command {
        Zoom::In => STEPS.iter().copied().find(|&n| f64::from(n) > current),
        Zoom::Out => STEPS
            .iter()
            .rev()
            .copied()
            .find(|&n| f64::from(n) < current),
        Zoom::Actual => Some(100),
        Zoom::Fit => None,
    }
}

pub(super) struct Controls {
    pub bar: gtk::Box,
    pub smaller: gtk::Button,
    pub larger: gtk::Button,
    pub reset: gtk::Button,
    wheel: Cell<f64>,
}

impl Controls {
    pub fn new() -> Self {
        let bar = gtk::Box::new(gtk::Orientation::Horizontal, 0);
        bar.style_context().add_class("linked");
        let smaller = action("zoom-out-symbolic", "Zoom out (Ctrl+−)");
        let larger = action("zoom-in-symbolic", "Zoom in (Ctrl++)");
        let reset = gtk::Button::with_label("Fit");
        reset.set_tooltip_text(Some("Fit to panel (Ctrl+0)"));
        for button in [&smaller, &reset, &larger] {
            button.set_focus_on_click(false);
            bar.pack_start(button, false, false, 0);
        }
        Self {
            bar,
            smaller,
            larger,
            reset,
            wheel: Cell::new(0.),
        }
    }

    pub fn update(&self, percent: Option<u16>) {
        // Discard partial touchpad motion across pages or a keyboard zoom.
        self.wheel.set(0.);
        self.reset
            .set_label(&percent.map_or_else(|| "Fit".into(), |p| format!("{p}%")));
        // Reserve room for three digits so the minus button stays under
        // the pointer as the value crosses 100% or leaves Fit.
        if let Some(label) = self.reset.child().and_downcast::<gtk::Label>() {
            label.set_width_chars(5);
        }
        self.reset.set_sensitive(percent.is_some());
        self.smaller
            .set_sensitive(percent != STEPS.first().copied());
        self.larger.set_sensitive(percent != STEPS.last().copied());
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
    width: i32,
    height: i32,
    percent: Rc<Cell<Option<u16>>>,
    pending: Rc<Cell<Option<(f64, f64)>>>,
}

fn fit(w: i32, h: i32, width: i32, height: i32) -> f64 {
    (w as f64 / width as f64)
        .min(h as f64 / height as f64)
        .min(1.)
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
        let percent = Rc::new(Cell::new(None::<u16>));
        let zoom = percent.clone();
        area.connect_draw(move |area, cr| {
            let (w, h) = (area.allocated_width(), area.allocated_height());
            let scale = zoom
                .get()
                .map_or_else(|| fit(w, h, width, height), |p| f64::from(p) / 100.);
            cr.translate(
                ((w as f64 - width as f64 * scale) / 2.).floor(),
                ((h as f64 - height as f64 * scale) / 2.).floor(),
            );
            cr.scale(scale, scale);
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
        let pending = Rc::new(Cell::new(None::<(f64, f64)>));
        let anchor = pending.clone();
        area.connect_size_allocate(move |area, _| {
            let Some((x, y)) = anchor.take() else { return };
            let Some(port) = area.parent().and_downcast::<gtk::Viewport>() else {
                return;
            };
            for (axis, position) in [(port.hadjustment(), x), (port.vadjustment(), y)] {
                if let Some(axis) = axis {
                    axis.set_value(position * axis.upper() - axis.page_size() / 2.);
                }
            }
        });
        Self {
            area,
            width,
            height,
            percent,
            pending,
        }
    }

    pub fn percent(&self) -> Option<u16> {
        self.percent.get()
    }

    pub fn set(&self, percent: Option<u16>) {
        self.percent.set(percent);
        let size = |n: i32| percent.map_or(-1, |p| (n * i32::from(p) + 99) / 100);
        self.area
            .set_size_request(size(self.width), size(self.height));
        self.area.queue_draw();
    }

    pub fn restore(&self, previous: &Self, center: Option<(f64, f64)>) {
        if let Some(percent) = previous.percent() {
            self.pending
                .set(center.map(|p| previous.pending.get().unwrap_or(p)));
            self.set(Some(percent));
        }
    }

    pub fn apply(&self, command: Zoom, scroll: &gtk::ScrolledWindow) {
        let current = self.percent().map_or_else(
            || {
                // A rapid Fit followed by + can arrive before the old,
                // oversized drawing area has been reallocated.
                let extent = |adj: gtk::Adjustment, fallback| match adj.page_size() as i32 {
                    0 => fallback,
                    px => px,
                };
                fit(
                    extent(scroll.hadjustment(), self.area.allocated_width()),
                    extent(scroll.vadjustment(), self.area.allocated_height()),
                    self.width,
                    self.height,
                ) * 100.
            },
            f64::from,
        );
        let target = step(current, command);
        if (target.is_none() && command != Zoom::Fit) || self.percent() == target {
            return;
        }
        if command == Zoom::Fit {
            self.pending.set(Some((0.5, 0.5)));
        } else if self.pending.get().is_none() {
            self.pending.set(Some(viewport_center(scroll)));
        }
        self.set(target);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fit_is_bounded_and_steps_start_at_the_actual_fit_scale() {
        assert_eq!(fit(840, 720, 300, 280), 1.);
        assert_eq!(fit(320, 400, 640, 900), 400. / 900.);
        let current = fit(320, 400, 640, 900) * 100.;
        assert_eq!(step(current, Zoom::In), Some(50));
        assert_eq!(step(current, Zoom::Out), Some(33));
        assert_eq!(step(400., Zoom::In), None);
        assert_eq!(step(5., Zoom::Out), None);
        assert_eq!(step(400., Zoom::Actual), Some(100));
        assert_eq!(step(100., Zoom::Fit), None);
        for pair in STEPS.windows(2) {
            assert_eq!(step(pair[0].into(), Zoom::In), Some(pair[1]));
            assert_eq!(step(pair[1].into(), Zoom::Out), Some(pair[0]));
        }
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
        ] {
            assert_eq!(shortcut(key, ctrl), Some(cmd));
            assert_eq!(shortcut(key, Mods::empty()), None);
            assert_eq!(shortcut(key, ctrl | Mods::MOD1_MASK), None);
        }
        assert_eq!(shortcut(key::plus, ctrl | Mods::SHIFT_MASK), Some(Zoom::In));
        assert_eq!(shortcut(key::_1, ctrl | Mods::SHIFT_MASK), None);
    }
}
