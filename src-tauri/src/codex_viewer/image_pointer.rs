//! Pointer gestures for the currently mounted image only.
use super::{image_zoom::Snapshot, Reader, Zoom};
use gtk::{gdk, glib::Propagation, prelude::*};
use std::{cell::Cell, rc::Rc};

fn scrollable(scroll: &gtk::ScrolledWindow) -> bool {
    [scroll.hadjustment(), scroll.vadjustment()]
        .iter()
        .any(|axis| axis.upper() > axis.page_size())
}

fn cursor(area: &gtk::DrawingArea, icon: &str) {
    if let Some(window) = area.window() {
        window.set_cursor(gdk::Cursor::from_name(&window.display(), icon).as_ref());
    }
}

#[derive(Default)]
pub(super) struct Drag {
    origin: Cell<Option<(f64, f64)>>,
}

impl Drag {
    pub fn begin(&self, area: &gtk::DrawingArea, origin: (f64, f64)) {
        self.origin.set(Some(origin));
        cursor(area, "grabbing");
    }

    pub fn finish(&self, area: &gtk::DrawingArea) -> bool {
        if self.origin.take().is_none() {
            return false;
        }
        cursor(area, "grab");
        true
    }
}

pub(super) fn bind(reader: &Rc<Reader>, pic: &Snapshot) {
    use gdk::{EventMask, EventType, ModifierType};
    let area = &pic.area;
    area.add_events(
        EventMask::BUTTON_PRESS_MASK
            | EventMask::BUTTON_RELEASE_MASK
            | EventMask::BUTTON1_MOTION_MASK
            | EventMask::SCROLL_MASK
            | EventMask::SMOOTH_SCROLL_MASK,
    );
    // Root coordinates stay fixed as the drawing area moves underneath the
    // pointer. GTK's implicit grab keeps motion flowing outside the image.
    let drag = pic.drag.clone();
    let weak = Rc::downgrade(reader);
    let start = drag.clone();
    area.connect_button_press_event(move |area, event| {
        let Some(reader) = weak.upgrade() else {
            return Propagation::Proceed;
        };
        if event.button() != 1
            || !(event.state() & gtk::accelerator_get_default_mod_mask()).is_empty()
        {
            return Propagation::Proceed;
        }
        reader.scroll.grab_focus();
        if event.event_type() == EventType::DoubleButtonPress {
            start.finish(area);
            reader.zoom_at(Zoom::DoubleClick, Some(event.position()));
        } else if event.event_type() == EventType::ButtonPress && scrollable(&reader.scroll) {
            let (x, y) = event.root();
            start.begin(
                area,
                (
                    x + reader.scroll.hadjustment().value(),
                    y + reader.scroll.vadjustment().value(),
                ),
            );
        }
        Propagation::Stop
    });

    let weak = Rc::downgrade(reader);
    let motion = drag.clone();
    area.connect_motion_notify_event(move |_, event| {
        let (Some((x, y)), Some(reader)) = (motion.origin.get(), weak.upgrade()) else {
            return Propagation::Proceed;
        };
        let (px, py) = event.root();
        reader.scroll.hadjustment().set_value(x - px);
        reader.scroll.vadjustment().set_value(y - py);
        Propagation::Stop
    });

    let end = drag.clone();
    area.connect_button_release_event(move |area, event| {
        if event.button() == 1 && end.finish(area) {
            return Propagation::Stop;
        }
        Propagation::Proceed
    });
    let cancel = drag.clone();
    area.connect_grab_broken_event(move |area, _| {
        cancel.finish(area);
        Propagation::Proceed
    });
    let weak = Rc::downgrade(reader);
    area.connect_size_allocate(move |area, _| {
        drag.origin.set(None);
        if let Some(reader) = weak.upgrade() {
            cursor(
                area,
                if scrollable(&reader.scroll) {
                    "grab"
                } else {
                    "default"
                },
            );
        }
    });

    let weak = Rc::downgrade(reader);
    area.connect_scroll_event(move |_, event| {
        let mods = event.state() & gtk::accelerator_get_default_mod_mask();
        if mods != ModifierType::CONTROL_MASK {
            return Propagation::Proceed;
        }
        if let Some(reader) = weak.upgrade() {
            if let Some(command) = reader.zoom.wheel(event) {
                reader.zoom_at(command, Some(event.position()));
            }
        }
        Propagation::Stop
    });
}
