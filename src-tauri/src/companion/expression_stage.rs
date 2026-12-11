use super::Companion;
use companion_host::{
    atlas,
    expressions::{Expression, Performance},
    CancelKeyAction, CancelKeyLease,
};
use gtk::{glib, pango, prelude::*};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
    time::{Duration, Instant},
};

struct Playing {
    performance: Performance,
    started: Instant,
}

pub(super) struct Stage {
    native: glib::WeakRef<gtk::ApplicationWindow>,
    cover: gtk::EventBox,
    area: gtk::DrawingArea,
    close: gtk::Button,
    state: Weak<RefCell<Companion>>,
    playing: RefCell<Option<Playing>>,
    timer: RefCell<Option<glib::SourceId>>,
    previous_focus: RefCell<Option<glib::WeakRef<gtk::Widget>>>,
    cancel_key: RefCell<CancelKeyLease>,
}

impl Stage {
    pub fn install(
        native: &gtk::ApplicationWindow,
        container: &gtk::Box,
        state: &Rc<RefCell<Companion>>,
    ) -> Rc<Self> {
        let overlay = gtk::Overlay::new();
        native.remove(container);
        overlay.add(container);
        native.add(&overlay);

        let cover = gtk::EventBox::new();
        cover.set_no_show_all(true);
        cover.set_hexpand(true);
        cover.set_vexpand(true);
        cover.set_halign(gtk::Align::Fill);
        cover.set_valign(gtk::Align::Fill);
        cover.style_context().add_class("eva-expression-stage");
        let css = gtk::CssProvider::new();
        let _ = css.load_from_data(b".eva-expression-stage { background-color: #0b1118; }");
        cover
            .style_context()
            .add_provider(&css, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        let content = gtk::Box::new(gtk::Orientation::Vertical, 0);
        let close = gtk::Button::with_label("Close · Esc");
        close.set_halign(gtk::Align::End);
        close.set_margin_top(12);
        close.set_margin_end(12);
        let area = gtk::DrawingArea::new();
        area.set_can_focus(true);
        content.pack_start(&close, false, false, 0);
        content.pack_start(&area, true, true, 0);
        cover.add(&content);
        overlay.add_overlay(&cover);
        overlay.set_overlay_pass_through(&cover, false);
        overlay.show();
        content.show_all();
        let stage = Rc::new(Self {
            native: native.downgrade(),
            cover,
            area,
            close: close.clone(),
            state: Rc::downgrade(state),
            playing: RefCell::new(None),
            timer: RefCell::new(None),
            previous_focus: RefCell::new(None),
            cancel_key: RefCell::new(CancelKeyLease::default()),
        });
        let weak = Rc::downgrade(&stage);
        stage.area.connect_draw(move |area, cr| {
            if let Some(stage) = weak.upgrade() {
                stage.draw(area, cr);
            }
            glib::Propagation::Stop
        });
        let weak = Rc::downgrade(&stage);
        close.connect_clicked(move |_| {
            if let Some(stage) = weak.upgrade() {
                stage.stop(true);
            }
        });
        let weak = Rc::downgrade(&stage);
        native.connect_key_press_event(move |_, event| {
            if let Some(stage) = weak.upgrade() {
                if event.keyval() == gtk::gdk::keys::constants::Escape {
                    let action = stage
                        .cancel_key
                        .borrow_mut()
                        .press(stage.cover.is_visible(), false);
                    if action == CancelKeyAction::Cancel {
                        stage.stop(true);
                    }
                    if action != CancelKeyAction::Pass {
                        return glib::Propagation::Stop;
                    }
                } else {
                    stage.cancel_key.borrow_mut().other_input();
                }
                if stage.cover.is_visible() {
                    stage.close.grab_focus();
                    return glib::Propagation::Stop;
                }
            }
            glib::Propagation::Proceed
        });
        let weak = Rc::downgrade(&stage);
        native.connect_key_release_event(move |native, event| {
            if let Some(stage) = weak.upgrade() {
                if event.keyval() == gtk::gdk::keys::constants::Escape
                    && stage.cancel_key.borrow_mut().release(native.is_active())
                {
                    return glib::Propagation::Stop;
                }
                if stage.cover.is_visible() {
                    if [
                        gtk::gdk::keys::constants::Return,
                        gtk::gdk::keys::constants::KP_Enter,
                        gtk::gdk::keys::constants::space,
                    ]
                    .contains(&event.keyval())
                    {
                        stage.close.clicked();
                    }
                    return glib::Propagation::Stop;
                }
            }
            glib::Propagation::Proceed
        });
        let weak = Rc::downgrade(&stage);
        native.connect_is_active_notify(move |native| {
            if !native.is_active() {
                if let Some(stage) = weak.upgrade() {
                    stage.cancel_key.borrow_mut().focus_lost();
                    stage.stop(false);
                }
            }
        });
        let weak = Rc::downgrade(&stage);
        native.connect_unmap(move |_| {
            if let Some(stage) = weak.upgrade() {
                stage.cancel_key.borrow_mut().focus_lost();
                stage.stop(false);
            }
        });
        stage
    }

    pub fn start(self: &Rc<Self>, expression: Expression) -> Result<(), &'static str> {
        let state = self.state.upgrade().ok_or("Shared Eva is unavailable.")?;
        let state = state.borrow();
        if state.closing {
            return Err("Eva is leaving this window.");
        }
        let skin = state
            .client
            .as_ref()
            .and_then(|client| atlas::Skin::from_key(client.gate.skin()))
            .unwrap_or(atlas::Skin::Cat);
        let quiet = state
            .client
            .as_ref()
            .is_some_and(|client| client.gate.quiet() || client.gate.night());
        let requested_motion = match state.client.as_ref().map(|client| client.gate.motion()) {
            Some("static") => atlas::Motion::Static,
            _ if quiet => atlas::Motion::Calm,
            Some("calm") => atlas::Motion::Calm,
            _ => atlas::Motion::Full,
        };
        let animations = self
            .area
            .settings()
            .is_none_or(|settings| settings.is_gtk_enable_animations());
        let motion = if animations {
            requested_motion
        } else {
            atlas::Motion::Static
        };
        let performance = Performance::new(expression, skin, motion, false);
        drop(state);
        self.stop(false);
        *self.previous_focus.borrow_mut() = self
            .native
            .upgrade()
            .and_then(|native| native.focused_widget())
            .map(|focus| focus.downgrade());
        *self.playing.borrow_mut() = Some(Playing {
            performance,
            started: Instant::now(),
        });
        self.cover.show();
        self.close.grab_focus();
        self.tick();
        Ok(())
    }

    fn stop(&self, restore_focus: bool) {
        if let Some(timer) = self.timer.borrow_mut().take() {
            timer.remove();
        }
        self.playing.borrow_mut().take();
        self.cover.hide();
        if let Some(previous) = self.previous_focus.borrow_mut().take() {
            if restore_focus {
                if let Some(previous) = previous.upgrade() {
                    previous.grab_focus();
                }
            }
        }
    }

    fn tick(self: &Rc<Self>) {
        let next = {
            let playing = self.playing.borrow();
            let Some(playing) = playing.as_ref() else {
                return;
            };
            let admitted = self.state.upgrade().is_some_and(|state| {
                let state = state.borrow();
                !state.closing
            });
            let remaining = playing
                .performance
                .duration()
                .saturating_sub(playing.started.elapsed());
            if admitted && !remaining.is_zero() {
                Some(
                    playing
                        .performance
                        .frame_interval()
                        .unwrap_or(remaining)
                        .max(Duration::from_millis(16))
                        .min(remaining),
                )
            } else {
                None
            }
        };
        let Some(delay) = next else {
            self.stop(true);
            return;
        };
        self.area.queue_draw();
        let weak = Rc::downgrade(self);
        *self.timer.borrow_mut() = Some(glib::timeout_add_local_once(delay, move || {
            if let Some(stage) = weak.upgrade() {
                stage.timer.borrow_mut().take();
                stage.tick();
            }
        }));
    }

    fn draw(&self, area: &gtk::DrawingArea, cr: &gtk::cairo::Context) {
        let playing = self.playing.borrow();
        let Some(frame) = playing
            .as_ref()
            .and_then(|playing| playing.performance.sample(playing.started.elapsed()))
        else {
            return;
        };
        let color = |[red, green, blue]: [u8; 3]| {
            (
                f64::from(red) / 255.0,
                f64::from(green) / 255.0,
                f64::from(blue) / 255.0,
            )
        };
        let (red, green, blue) = color(frame.background);
        cr.set_source_rgb(red, green, blue);
        if cr.paint().is_err() {
            return;
        }
        let layout = area.create_pango_layout(Some(&frame.art));
        layout.set_font_description(Some(&pango::FontDescription::from_string("Monospace 12")));
        let (width, height) = layout.pixel_size();
        let available_width = f64::from(area.allocated_width());
        let available_height = f64::from(area.allocated_height());
        let scale = ((available_width - 24.0) / f64::from(width.max(1)))
            .min((available_height - 24.0) / f64::from(height.max(1)))
            .max(0.01);
        if cr.save().is_err() {
            return;
        }
        cr.translate(
            (available_width - f64::from(width) * scale) / 2.0,
            (available_height - f64::from(height) * scale) / 2.0,
        );
        cr.scale(scale, scale);
        let (red, green, blue) = color(frame.foreground);
        layout.set_markup(&format!(
            "<span foreground=\"#{:02x}{:02x}{:02x}\">{}</span>",
            (red * 255.0) as u8,
            (green * 255.0) as u8,
            (blue * 255.0) as u8,
            glib::markup_escape_text(&frame.art)
        ));
        gtk::render_layout(&area.style_context(), cr, 0.0, 0.0, &layout);
        let _ = cr.restore();
    }
}

impl Drop for Stage {
    fn drop(&mut self) {
        if let Some(timer) = self.timer.get_mut().take() {
            timer.remove();
        }
    }
}
