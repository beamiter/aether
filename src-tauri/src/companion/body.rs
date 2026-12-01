use super::animation_trace::BodyFrame;
use companion_host::{atlas, Token};
use gtk::{cairo, glib, pango, prelude::*};
use std::fmt::Write;
use std::time::{Duration, Instant};

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Scene {
    pub token: Token,
    pub skin: atlas::Skin,
    pub pose: atlas::Pose,
    pub motion: atlas::Motion,
    pub reduced_motion: bool,
}

pub(super) struct Paint {
    pub scene: Scene,
    started: Instant,
    frame: atlas::Frame,
    next: Option<Instant>,
    layout: Option<CachedLayout>,
}

struct CachedLayout {
    context: pango::Context,
    serial: u32,
    scale: i32,
    layout: pango::Layout,
    width: i32,
    height: i32,
}

impl Paint {
    pub fn new(scene: Scene, now: Instant) -> Self {
        let frame = Self::sample(&scene, Duration::ZERO);
        let next = Self::next_frame(&frame, now);
        Self {
            scene,
            started: now,
            frame,
            next,
            layout: None,
        }
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.next
    }

    pub fn animation_frame(&self) -> BodyFrame {
        BodyFrame {
            scene: self.scene.clone(),
            index: self.frame.frame_index,
        }
    }

    pub fn advance(&mut self, now: Instant) -> bool {
        if self.next.is_none_or(|deadline| now < deadline) {
            return false;
        }
        let frame = Self::sample(&self.scene, now.saturating_duration_since(self.started));
        self.next = Self::next_frame(&frame, now);
        if frame.cells == self.frame.cells {
            return false;
        }
        self.frame = frame;
        self.layout = None;
        true
    }

    fn sample(scene: &Scene, elapsed: Duration) -> atlas::Frame {
        let mut request = atlas::Request::new(scene.skin, scene.pose);
        request.motion = scene.motion;
        request.elapsed_ms = elapsed.as_millis().min(u64::MAX as u128) as u64;
        request.reduced_motion = scene.reduced_motion;
        atlas::sample(request).expect("visible native body frame")
    }

    fn next_frame(frame: &atlas::Frame, now: Instant) -> Option<Instant> {
        frame
            .next_frame_in_ms
            .map(|ms| now + Duration::from_millis(ms))
    }

    pub fn draw(
        &mut self,
        area: &gtk::DrawingArea,
        cr: &cairo::Context,
        width: f64,
        height: f64,
    ) -> bool {
        let context = area.pango_context();
        let serial = context.serial();
        let scale = area.scale_factor();
        if self.layout.as_ref().is_none_or(|cached| {
            cached.context != context || cached.serial != serial || cached.scale != scale
        }) {
            let layout = area.create_pango_layout(None);
            layout.set_font_description(Some(&pango::FontDescription::from_string("Monospace 9")));
            let mut markup = String::new();
            let palette = self.scene.skin.palette(false);
            for row in self.frame.cells.chunks(self.frame.width) {
                for cell in row {
                    if cell.glyph == ' ' {
                        markup.push(' ');
                        continue;
                    }
                    let [red, green, blue] = palette.color(cell.ink);
                    let glyph = glib::markup_escape_text(&cell.glyph.to_string());
                    let _ = write!(
                        markup,
                        "<span foreground=\"#{red:02x}{green:02x}{blue:02x}\">{glyph}</span>"
                    );
                }
                markup.push('\n');
            }
            layout.set_markup(markup.trim_end());
            let (width, height) = layout.pixel_size();
            self.layout = Some(CachedLayout {
                context,
                serial,
                scale,
                layout,
                width,
                height,
            });
        }
        let cached = self.layout.as_ref().expect("body layout was prepared");
        let scale = ((width - 8.0) / f64::from(cached.width.max(1)))
            .min((height - 8.0) / f64::from(cached.height.max(1)))
            .min(1.0);
        if scale <= 0.0 || cr.save().is_err() {
            return false;
        }
        cr.translate((width - f64::from(cached.width) * scale) / 2.0, 4.0);
        cr.scale(scale, scale);
        gtk::render_layout(&area.style_context(), cr, 0.0, 0.0, &cached.layout);
        cr.restore().is_ok()
    }
}
