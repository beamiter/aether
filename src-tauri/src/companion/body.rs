use super::animation_trace::BodyFrame;
use companion_host::{atlas, expressions::BodyGrid, TaskStatus, Token};
use gtk::{cairo, glib, pango, prelude::*};
use std::fmt::Write;
use std::time::{Duration, Instant};

// A scene owns the palette. Keep a few repeated poses, bounded even when
// a long animation has a different drawing for every frame.
const LAYOUT_LIMIT: usize = 8;

#[derive(Clone, PartialEq, Eq)]
pub(super) struct Scene {
    pub token: Token,
    pub skin: atlas::Skin,
    pub pose: atlas::Pose,
    pub work_pose: Option<TaskStatus>,
    pub local_calm_idle: bool,
    pub motion: atlas::Motion,
    pub reduced_motion: bool,
}

pub(super) struct Paint {
    pub scene: Scene,
    started: Instant,
    frame: atlas::Frame,
    next: Option<Instant>,
    grid: BodyGrid,
    light: bool,
    layouts: Vec<CachedLayout>,
}

struct CachedLayout {
    cells: Vec<atlas::Cell>,
    columns: usize,
    context: pango::Context,
    serial: u32,
    scale: i32,
    layout: pango::Layout,
    width: i32,
    height: i32,
}

impl Paint {
    pub fn new(scene: Scene, now: Instant) -> Self {
        let frame = Self::sample(&scene, Duration::ZERO, BodyGrid::Compact);
        let next = Self::next_frame(&frame, now);
        Self {
            scene,
            started: now,
            frame,
            next,
            grid: BodyGrid::Compact,
            light: false,
            layouts: Vec::new(),
        }
    }

    pub fn accessible_label(&self) -> &str {
        companion_host::expressions::display_label(&self.frame)
    }

    pub fn sync_label(area: &gtk::DrawingArea, paint: Option<&Self>) {
        let label = paint.map(Self::accessible_label);
        // The resident is pointer-transparent. A native tooltip can leave
        // a theme-colored rectangle behind as the body moves underneath it.
        // Keep AT-SPI names live and leave hover feedback to Ask Eva.
        if let Some(accessible) = area.accessible() {
            let label = label.unwrap_or("");
            if accessible.name().as_deref() != Some(label) {
                accessible.set_name(label);
            }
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
        let frame = Self::sample(
            &self.scene,
            now.saturating_duration_since(self.started),
            self.grid,
        );
        self.next = Self::next_frame(&frame, now);
        if frame.cells == self.frame.cells {
            // The trace index describes the last changed image.
            self.frame.accessible_label = frame.accessible_label;
            return false;
        }
        self.frame = frame;
        true
    }

    // The layouts contain foreground colors. Rebuild them on a theme switch
    // while retaining the current pose, its deadline and its ownership.
    pub fn set_light(&mut self, light: bool) -> bool {
        if self.light == light {
            return false;
        }
        self.light = light;
        self.layouts.clear();
        true
    }

    fn palette(&self) -> atlas::Palette {
        let mut palette = self.scene.skin.palette(false);
        if self.light {
            // Keep each skin's hues and cap every channel at 85 on pale paper.
            for channel in palette.colors.iter_mut().flatten() {
                *channel /= 3;
            }
        }
        palette
    }

    pub fn resize(&mut self, width: f64, height: f64, now: Instant) -> bool {
        let grid = if width >= 240. && height >= 242. {
            BodyGrid::Full
        } else if width >= 106. && height >= 66. {
            BodyGrid::Compact
        } else {
            BodyGrid::Mini
        };
        if self.grid == grid {
            return false;
        }
        self.grid = grid;
        self.frame = Self::sample(
            &self.scene,
            now.saturating_duration_since(self.started),
            grid,
        );
        self.next = Self::next_frame(&self.frame, now);
        true
    }

    fn sample(scene: &Scene, elapsed: Duration, grid: BodyGrid) -> atlas::Frame {
        let mut request = atlas::Request::new(scene.skin, scene.pose);
        request.motion = scene.motion;
        request.elapsed_ms = elapsed.as_millis().min(u64::MAX as u128) as u64;
        request.reduced_motion = scene.reduced_motion;
        companion_host::expressions::sample_grid(
            request,
            scene.work_pose,
            grid,
            scene.local_calm_idle,
        )
        .expect("visible native body frame")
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
        self.resize(width, height, Instant::now());
        let context = area.pango_context();
        let serial = context.serial();
        let scale = area.scale_factor();
        if self.layouts.last().is_some_and(|cached| {
            cached.context != context || cached.serial != serial || cached.scale != scale
        }) {
            self.layouts.clear();
        }
        if let Some(hit) = self.layouts.iter().rposition(|cached| {
            cached.columns == self.frame.width && cached.cells == self.frame.cells
        }) {
            self.layouts[hit..].rotate_left(1);
        } else {
            let layout = area.create_pango_layout(None);
            layout.set_font_description(Some(&pango::FontDescription::from_string("Monospace 9")));
            let mut markup = String::new();
            let palette = self.palette();
            let mut glyphs = String::with_capacity(self.frame.width);
            for (index, row) in self.frame.cells.chunks(self.frame.width).enumerate() {
                if index > 0 {
                    markup.push('\n');
                }
                for run in
                    row.chunk_by(|a, b| a.ink == b.ink && (a.glyph == ' ') == (b.glyph == ' '))
                {
                    if run[0].glyph == ' ' {
                        markup.extend(std::iter::repeat_n(' ', run.len()));
                        continue;
                    }
                    glyphs.clear();
                    glyphs.extend(run.iter().map(|cell| cell.glyph));
                    let [red, green, blue] = palette.color(run[0].ink);
                    let _ = write!(
                        markup,
                        "<span foreground=\"#{red:02x}{green:02x}{blue:02x}\">{}</span>",
                        glib::markup_escape_text(&glyphs)
                    );
                }
            }
            layout.set_markup(&markup);
            let (width, height) = layout.pixel_size();
            if self.layouts.len() == LAYOUT_LIMIT {
                self.layouts.remove(0);
            }
            self.layouts.push(CachedLayout {
                columns: self.frame.width,
                cells: self.frame.cells.clone(),
                context,
                serial,
                scale,
                layout,
                width,
                height,
            });
        }
        let cached = self.layouts.last().expect("body layout was prepared");
        let scale = ((width - 8.0) / f64::from(cached.width.max(1)))
            .min((height - 8.0) / f64::from(cached.height.max(1)))
            .min(1.0);
        if scale <= 0.0 || cr.save().is_err() {
            return false;
        }
        cr.translate(
            (width - f64::from(cached.width) * scale) / 2.0,
            (height - f64::from(cached.height) * scale) / 2.0,
        );
        cr.scale(scale, scale);
        gtk::render_layout(&area.style_context(), cr, 0.0, 0.0, &cached.layout);
        cr.restore().is_ok()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scene(work_pose: Option<TaskStatus>) -> Scene {
        Scene {
            token: Token {
                companion_id: "eva".into(),
                host_id: "aether".into(),
                incarnation: 1,
                boot_id: "boot".into(),
                epoch: 1,
                surface_id: "body".into(),
            },
            skin: atlas::Skin::Cat,
            pose: atlas::Pose::Idle,
            work_pose,
            local_calm_idle: false,
            motion: atlas::Motion::Full,
            reduced_motion: false,
        }
    }

    #[test]
    fn work_hint_changes_retarget_the_body_even_with_the_same_atlas_pose() {
        let idle = scene(None);
        for status in [
            TaskStatus::Running,
            TaskStatus::NeedsReview,
            TaskStatus::Succeeded,
            TaskStatus::Failed,
            TaskStatus::Unknown,
        ] {
            assert!(scene(Some(status)) != idle);
        }
        assert!(scene(Some(TaskStatus::Running)) != scene(Some(TaskStatus::Failed)));
    }

    #[test]
    fn new_work_scene_replaces_previous_accessible_description() {
        let now = Instant::now();
        let idle = Paint::new(scene(None), now);
        let mut work = scene(Some(TaskStatus::Running));
        work.pose = atlas::Pose::LookAt;
        let running = Paint::new(work, now);
        let mut work = scene(Some(TaskStatus::Failed));
        work.pose = atlas::Pose::GuardFailure;
        let failed = Paint::new(work, now);
        let unsupported = Paint::new(scene(Some(TaskStatus::Running)), now);
        assert_eq!(unsupported.accessible_label(), idle.accessible_label());
        assert_ne!(idle.accessible_label(), running.accessible_label());
        assert_ne!(running.accessible_label(), failed.accessible_label());
        assert_eq!(running.started, now);
        assert!(running.layouts.is_empty());
    }

    #[test]
    fn changing_paper_preserves_the_pose_and_restores_original_skin_colors() {
        let now = Instant::now();
        for skin in atlas::Skin::ALL {
            let mut idle = scene(None);
            idle.skin = skin;
            let mut paint = Paint::new(idle, now);
            paint.advance(paint.deadline().expect("animated idle"));
            let deadline = paint.deadline();
            let cells = paint.frame.cells.clone();
            assert_eq!(paint.palette(), skin.palette(false));
            assert!(paint.set_light(true));
            assert!(!paint.set_light(true));
            let colors = paint.palette().colors;
            assert!(colors.iter().flatten().all(|channel| *channel <= 85));
            assert!(colors.iter().all(|color| *color != [0; 3]));
            assert!(paint.set_light(false));
            assert_eq!(paint.palette(), skin.palette(false));
            assert_eq!(paint.started, now);
            assert_eq!(paint.deadline(), deadline);
            assert_eq!(paint.frame.cells, cells);
        }
    }

    #[test]
    fn resident_size_selects_fixed_grid_without_restarting_the_pose() {
        let now = Instant::now();
        let mut paint = Paint::new(scene(None), now);
        assert_eq!((paint.frame.width, paint.frame.height), (16, 6));
        assert!(!paint.resize(152.0, 70.0, now));
        assert!(!paint.resize(400.0, 70.0, now));
        assert!(paint.resize(88., 70., now + Duration::from_millis(75)));
        assert_eq!((paint.frame.width, paint.frame.height), (9, 4));
        assert_eq!(paint.started, now);
        assert!(paint.resize(300.0, 260.0, now + Duration::from_millis(100)));
        assert_eq!(
            (paint.frame.width, paint.frame.height),
            (atlas::WIDTH, atlas::HEIGHT)
        );
        assert_eq!(paint.started, now);
        assert!(paint.resize(152.0, 70.0, now + Duration::from_millis(200)));
        assert_eq!((paint.frame.width, paint.frame.height), (16, 6));
        assert_eq!(paint.started, now);
        assert!(paint.layouts.is_empty());
    }
    #[test]
    fn negotiated_calm_idle_uses_local_deadlines_without_restarting_the_clock() {
        let now = Instant::now();
        let mut calm = scene(None);
        calm.motion = atlas::Motion::Calm;
        let legacy = Paint::new(calm.clone(), now);
        assert!(legacy.deadline().is_none());
        calm.local_calm_idle = true;
        let mut local = Paint::new(calm.clone(), now);
        let deadline = local
            .deadline()
            .expect("negotiated local Calm schedules its next gesture");
        assert!(deadline > now);
        assert!(!local.advance(deadline - Duration::from_nanos(1)));
        assert!(local.advance(deadline));
        assert_eq!(local.started, now);
        assert_eq!(local.accessible_label(), legacy.accessible_label());

        calm.reduced_motion = true;
        assert!(Paint::new(calm.clone(), now).deadline().is_none());
        calm.reduced_motion = false;
        calm.motion = atlas::Motion::Static;
        assert!(Paint::new(calm, now).deadline().is_none());
    }
}
