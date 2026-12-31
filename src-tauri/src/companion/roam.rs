//! Move one admitted GTK resident inside the terminal's free rectangle.
//! Only local drawing coordinates change during a walk.
use companion_host::{atlas::Motion, mouse_follow::MouseFollow, Rect};
use gtk::glib::random_double;
use std::time::{Duration, Instant};

const COMPACT: (f64, f64) = (120., 78.);
const MINI: (f64, f64) = (84., 54.);

/// Reserve a small gutter at the edges, even for fractional WebKit bounds.
pub(super) fn playground(
    mut area: Rect,
    expanded: bool,
    window: (i32, i32),
) -> Option<(Rect, (f64, f64))> {
    let (left, top) = (area.x.ceil() + 6., area.y.ceil() + 6.);
    area.width = (area.x + area.width).floor() - left - 6.;
    area.height = (area.y + area.height).floor() - top - 6.;
    area.x = left;
    area.y = top;
    let fits = |(w, h)| area.width >= w && area.height >= h;
    let size = if expanded && window.0 >= 760 && window.1 >= 640 && fits((260., 242.)) {
        (300_f64.min(area.width), 330_f64.min(area.height))
    } else if window.0 >= 720 && fits(COMPACT) {
        COMPACT
    } else if fits(MINI) {
        MINI
    } else {
        return None;
    };
    Some((area, size))
}

struct Walk {
    from: (f64, f64),
    to: (f64, f64),
    start: Instant,
    duration: Duration,
}

#[derive(Default)]
pub(super) struct Roam {
    follow: MouseFollow,
    pointer: Option<(f64, f64)>,
    position: Option<Rect>,
    walk: Option<Walk>,
    next: Option<Instant>,
}

fn nearby(position: Rect, pointer: Option<(f64, f64)>) -> bool {
    pointer.is_some_and(|(x, y)| {
        x >= position.x - 16.
            && x <= position.x + position.width + 16.
            && y >= position.y - 16.
            && y <= position.y + position.height + 16.
    })
}

impl Roam {
    pub fn set_follow(&mut self, enabled: bool) {
        if self.follow.enabled() != enabled {
            self.follow.set_enabled(enabled);
            self.follow.observe(self.pointer);
        }
    }

    pub fn observe(&mut self, pointer: Option<(f64, f64)>) -> bool {
        let old = std::mem::replace(&mut self.pointer, pointer);
        if self.follow.enabled() {
            return self.follow.observe(pointer) && self.follow.deadline().is_none();
        }
        self.position
            .is_some_and(|p| nearby(p, old) != nearby(p, pointer))
    }

    pub fn park(&mut self) {
        self.follow.park();
        self.next = None;
        self.walk = None;
        self.position = None;
    }

    pub fn deadline(&self) -> Option<Instant> {
        self.next.or(self.follow.deadline())
    }

    pub fn step(
        &mut self,
        now: Instant,
        area: Rect,
        size: (f64, f64),
        motion: Motion,
    ) -> Option<Rect> {
        if let Some(rect) = self.follow.step(now, area, size, motion) {
            self.next = None;
            self.walk = None;
            self.position = Some(rect);
            return Some(rect);
        }
        let (width, height) = size;
        let dx = area.width - width;
        let dy = area.height - height;
        let point = |x: f64, y: f64| Rect {
            x: area.x + (dx * x).round(),
            y: area.y + (dy * y).round(),
            width,
            height,
        };
        let still = motion == Motion::Static || dx.hypot(dy) < 8.;
        let position = if still {
            self.walk = None;
            self.next = None;
            point(0.94, 0.86)
        } else {
            let calm = motion == Motion::Calm;
            let walk = self.walk.get_or_insert_with(|| {
                let from = (random_double(), random_double());
                Walk {
                    from,
                    to: from,
                    start: now,
                    duration: Duration::ZERO,
                }
            });
            if now >= walk.start + walk.duration {
                walk.from = walk.to;
                walk.to = (random_double(), random_double());
                let distance =
                    (dx * (walk.to.0 - walk.from.0)).hypot(dy * (walk.to.1 - walk.from.1));
                let speed = if calm { 55. } else { 105. };
                walk.start = now
                    + Duration::from_secs_f64(
                        (1.5 + random_double() * 3.) * if calm { 2. } else { 1. },
                    );
                walk.duration = Duration::from_secs_f64((distance / speed).max(0.8));
            }
            // Relative endpoints also stay inside the pane throughout a resize.
            let t = now.saturating_duration_since(walk.start).as_secs_f64()
                / walk.duration.as_secs_f64();
            let ease = t * t * (3. - 2. * t);
            self.next = Some(if now < walk.start {
                walk.start
            } else {
                now + Duration::from_millis(if calm { 60 } else { 33 })
            });
            point(
                walk.from.0 + ease * (walk.to.0 - walk.from.0),
                walk.from.1 + ease * (walk.to.1 - walk.from.1),
            )
        };
        self.position = Some(position);
        (!nearby(position, self.pointer)).then_some(position)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const AREA: Rect = Rect {
        x: 30.25,
        y: 100.25,
        width: 912.5,
        height: 456.5,
    };

    #[test]
    fn shrinks_and_parks_without_requesting_terminal_space() {
        let window = (1200, 800);
        assert_eq!(playground(AREA, true, window).unwrap().1, (300., 330.));
        assert_eq!(playground(AREA, true, (760, 639)).unwrap().1, COMPACT);
        assert_eq!(playground(AREA, false, (710, 720)).unwrap().1, MINI);
        assert_eq!(
            playground(
                Rect {
                    height: 80.,
                    ..AREA
                },
                true,
                window
            )
            .unwrap()
            .1,
            MINI
        );
        assert!(playground(
            Rect {
                height: 60.,
                ..AREA
            },
            false,
            window
        )
        .is_none());
    }

    #[test]
    fn moving_resident_stays_inside_the_new_bounds_and_parks_without_a_timer() {
        let (area, size) = playground(AREA, false, (1200, 800)).unwrap();
        let mut roam = Roam::default();
        let now = Instant::now();
        roam.step(now, area, size, Motion::Full).unwrap();
        // Set known waypoints to check the actual path independent of randomness.
        roam.walk = Some(Walk {
            from: (0., 0.),
            to: (1., 1.),
            start: now,
            duration: Duration::from_secs(4),
        });
        let mut previous = (0., 0.);
        for i in 0..4 {
            let at = now + Duration::from_secs(i);
            let body = roam.step(at, area, size, Motion::Full).unwrap();
            assert!(AREA.contains(body) && body.x > previous.0 && body.y > previous.1);
            assert!(roam.deadline().unwrap() > at);
            previous = (body.x, body.y);
        }
        let small = Rect {
            x: 500.,
            width: 145.,
            height: 98.,
            ..area
        };
        assert!(small.contains(
            roam.step(now + Duration::from_secs(3), small, size, Motion::Full)
                .unwrap()
        ));
        roam.park();
        assert!(roam.deadline().is_none());
    }

    #[test]
    fn static_resident_yields_to_pointer_unless_explicitly_following() {
        let (area, size) = playground(AREA, false, (1200, 800)).unwrap();
        let mut roam = Roam::default();
        let now = Instant::now();
        let body = roam.step(now, area, size, Motion::Static).unwrap();
        assert!(roam.deadline().is_none());
        assert!(roam.observe(Some((body.x + 0.5 * body.width, body.y))));
        assert!(roam.step(now, area, size, Motion::Static).is_none());
        roam.set_follow(true);
        let followed = roam.step(now, area, size, Motion::Static).unwrap();
        assert!(area.contains(followed) && followed.x < body.x);
        roam.observe(None);
        assert_eq!(roam.step(now, area, size, Motion::Static), Some(body));
        assert!(roam.deadline().is_none());
    }
}
