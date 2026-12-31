use super::Companion;
use companion_host::{
    atlas,
    expressions::{Expression, Playback, StageFrame},
    CancelKeyAction, CancelKeyLease,
};
use gtk::{glib, pango, prelude::*};
use std::{
    cell::RefCell,
    rc::{Rc, Weak},
    sync::Arc,
    time::{Duration, Instant},
};

struct Playing {
    performance: Playback,
    layout: Option<CachedLayout>,
    started: Instant,
}

struct CachedLayout {
    frame: Arc<StageFrame>,
    context: pango::Context,
    serial: u32,
    scale: i32,
    layout: pango::Layout,
    width: i32,
    height: i32,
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
        resident: &gtk::DrawingArea,
        cancel: &gtk::Button,
        state: &Rc<RefCell<Companion>>,
    ) -> Rc<Self> {
        let overlay = gtk::Overlay::new();
        // Reparenting clears GTK's focus widget even when WebKit still
        // reports a focused text area. Keep the first key in the terminal.
        let focused = native.focused_widget();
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
        // One native drawing area, below the stage and transparent to WebKit input.
        overlay.add_overlay(resident);
        overlay.set_overlay_pass_through(resident, true);
        overlay.add_overlay(&cover);
        overlay.set_overlay_pass_through(&cover, false);
        overlay.add_overlay(cancel);
        overlay.show();
        if let Some(widget) = focused {
            widget.grab_focus();
        } else {
            container.child_focus(gtk::DirectionType::TabForward);
        }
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
        if let Some(settings) = stage.area.settings() {
            let weak = Rc::downgrade(&stage);
            settings.connect_gtk_enable_animations_notify(move |_| {
                if let Some(stage) = weak.upgrade() {
                    stage.refresh_motion();
                }
            });
        }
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

    pub(super) fn is_active(&self) -> bool {
        self.playing.borrow().is_some()
    }

    fn notify_body(&self) {
        super::MAIN_DRIVER.with_borrow(|slot| {
            if let Some(driver) = slot.upgrade() {
                driver.wake.notify();
            }
        });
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
        let performance = Playback::new(expression, skin, motion, false);
        drop(state);
        self.stop(false);
        *self.previous_focus.borrow_mut() = self
            .native
            .upgrade()
            .and_then(|native| native.focused_widget())
            .map(|focus| focus.downgrade());
        *self.playing.borrow_mut() = Some(Playing {
            performance,
            layout: None,
            started: Instant::now(),
        });
        self.cover.show();
        self.close.grab_focus();
        self.tick();
        self.notify_body();
        Ok(())
    }

    fn stop(&self, restore_focus: bool) {
        if let Some(timer) = self.timer.borrow_mut().take() {
            timer.remove();
        }
        let was_playing = self.playing.borrow_mut().take().is_some();
        self.cover.hide();
        if was_playing {
            self.notify_body();
        }
        if let Some(previous) = self.previous_focus.borrow_mut().take() {
            if restore_focus {
                if let Some(previous) = previous.upgrade() {
                    previous.grab_focus();
                }
            }
        }
    }

    pub(super) fn refresh_motion(self: &Rc<Self>) {
        if !self.is_active() {
            return;
        }
        let Some(state) = self.state.upgrade() else {
            return;
        };
        let state = state.borrow();
        let limit = if self
            .area
            .settings()
            .is_some_and(|settings| !settings.is_gtk_enable_animations())
            || state
                .client
                .as_ref()
                .is_some_and(|client| client.gate.motion() == "static")
        {
            atlas::Motion::Static
        } else if state.client.as_ref().is_some_and(|client| {
            client.gate.quiet() || client.gate.night() || client.gate.motion() == "calm"
        }) {
            atlas::Motion::Calm
        } else {
            atlas::Motion::Full
        };
        drop(state);
        let changed = self
            .playing
            .borrow_mut()
            .as_mut()
            .is_some_and(|playing| playing.performance.restrict_motion(limit));
        if changed {
            if let Some(timer) = self.timer.borrow_mut().take() {
                timer.remove();
            }
            self.tick();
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
            if admitted {
                playing
                    .performance
                    .next_wake(playing.started.elapsed())
                    .map(|delay| delay.max(Duration::from_millis(1)))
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
        let mut playing = self.playing.borrow_mut();
        let Some(playing) = playing.as_mut() else {
            return;
        };
        let available_width = f64::from(area.allocated_width());
        let available_height = f64::from(area.allocated_height());
        let Some(frame) = playing.performance.frame_for(
            playing.started.elapsed(),
            (available_width - 24.0).max(1.0) as f32,
            (available_height - 24.0).max(1.0) as f32,
        ) else {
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
        let context = area.pango_context();
        let serial = context.serial();
        let device_scale = area.scale_factor();
        if playing.layout.as_ref().is_none_or(|cached| {
            !Arc::ptr_eq(&cached.frame, &frame)
                || cached.context != context
                || cached.serial != serial
                || cached.scale != device_scale
        }) {
            let layout = area.create_pango_layout(None);
            layout.set_font_description(Some(&pango::FontDescription::from_string("Monospace 12")));
            let mut markup = String::new();
            for (index, row) in frame.rows().enumerate() {
                if index > 0 {
                    markup.push('\n');
                }
                for (text, [red, green, blue]) in row {
                    use std::fmt::Write;
                    let _ = write!(
                        markup,
                        "<span foreground=\"#{red:02x}{green:02x}{blue:02x}\">{}</span>",
                        glib::markup_escape_text(text)
                    );
                }
            }
            layout.set_markup(&markup);
            let (width, height) = layout.pixel_size();
            playing.layout = Some(CachedLayout {
                frame,
                context,
                serial,
                scale: device_scale,
                layout,
                width,
                height,
            });
        }
        let cached = playing.layout.as_ref().unwrap();
        let scale = ((available_width - 24.0) / f64::from(cached.width.max(1)))
            .min((available_height - 24.0) / f64::from(cached.height.max(1)))
            .max(0.01);
        if cr.save().is_err() {
            return;
        }
        cr.translate(
            (available_width - f64::from(cached.width) * scale) / 2.0,
            (available_height - f64::from(cached.height) * scale) / 2.0,
        );
        cr.scale(scale, scale);
        gtk::render_layout(&area.style_context(), cr, 0.0, 0.0, &cached.layout);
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
