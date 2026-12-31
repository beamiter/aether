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
    bounds: Option<Rect>,
    yielding: bool,
    walk: Option<Walk>,
    next: Option<Instant>,
}

fn nearby(position: Rect, pointer: Option<(f64, f64)>, gap: f64) -> bool {
    pointer.is_some_and(|(x, y)| {
        x >= position.x - gap
            && x <= position.x + position.width + gap
            && y >= position.y - gap
            && y <= position.y + position.height + gap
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
        self.pointer = pointer;
        if self.follow.enabled() {
            return self.follow.observe(pointer) && self.follow.deadline().is_none();
        }
        self.bounds.is_some()
            && self
                .position
                .is_some_and(|p| self.should_yield(p) != self.yielding)
    }

    fn should_yield(&self, position: Rect) -> bool {
        // A little extra room on the way back keeps a resting pointer at
        // the edge from repeatedly toggling the resident on and off.
        nearby(
            position,
            self.pointer,
            if self.yielding { 28. } else { 16. },
        )
    }

    pub fn park(&mut self) {
        self.follow.park();
        self.next = None;
        self.walk = None;
        // Retain only the last drawing coordinates, never a timer or path.
        // A short input/selection retreat must not roll a new starting point.
        self.bounds = None;
        self.yielding = false;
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
        if self.bounds.replace(area) != Some(area) {
            self.walk = None;
        }
        if let Some(rect) = self.follow.step(now, area, size, motion) {
            self.yielding = false;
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
        let previous = self.position;
        if previous.is_some_and(|p| (p.width, p.height) != size) {
            self.walk = None;
        }
        // Rebase at the same screen location when the free rectangle
        // changes. Clamp only the axes that no longer fit the current pose.
        let anchor = || {
            previous.map(|p| {
                let x = p.x + (p.width - width) / 2. - area.x;
                let y = p.y + (p.height - height) / 2. - area.y;
                (
                    (x / dx.max(1.)).clamp(0., 1.),
                    (y / dy.max(1.)).clamp(0., 1.),
                )
            })
        };
        let still = motion == Motion::Static || dx.hypot(dy) < 8.;
        let position = if still {
            self.walk = None;
            self.next = None;
            // Static motion should not drift with every prompt character.
            // On leaving mouse-follow, return to the usual resting corner.
            let home = (0.94, 0.86);
            let (x, y) = if self.follow.enabled() {
                home
            } else {
                anchor().unwrap_or(home)
            };
            point(x, y)
        } else {
            let calm = motion == Motion::Calm;
            let walk = self.walk.get_or_insert_with(|| {
                let from = anchor().unwrap_or_else(|| (random_double(), random_double()));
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
            // Interpolate within this particular free rectangle.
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
        // If our own walk would pass under a stationary pointer, pause on
        // the last safe pixel and choose a fresh leg instead of blinking out.
        // A pointer that actually approaches the body still wins immediately.
        if !still && !self.yielding && self.should_yield(position) {
            if let Some(safe) = previous.filter(|p| {
                (p.width, p.height) == size && area.contains(*p) && !self.should_yield(*p)
            }) {
                self.walk = None;
                self.next = Some(now + Duration::from_secs(1));
                return Some(safe);
            }
        }
        self.position = Some(position);
        self.yielding = self.should_yield(position);
        (!self.yielding).then_some(position)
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
    fn returning_from_input_or_resizing_does_not_randomize_a_safe_position() {
        let (area, size) = playground(AREA, false, (1200, 800)).unwrap();
        let now = Instant::now();
        let mut roam = Roam::default();
        let first = roam.step(now, area, size, Motion::Full).unwrap();
        roam.park();
        assert!(!roam.observe(Some((first.x, first.y))));
        roam.observe(None);
        let later = now + Duration::from_secs(30);
        assert_eq!(roam.step(later, area, size, Motion::Full), Some(first));
        let wider = Rect {
            width: area.width + 200.,
            ..area
        };
        assert_eq!(roam.step(later, wider, size, Motion::Full), Some(first));
        let narrow = Rect {
            x: first.x + 20.,
            width: size.0,
            ..area
        };
        let clamped = roam.step(later, narrow, size, Motion::Full).unwrap();
        assert_eq!(clamped.x, narrow.x);
        assert_eq!(clamped.y, first.y);
        assert!(narrow.contains(clamped));
    }

    #[test]
    fn static_resident_does_not_drift_with_each_character_of_input() {
        let (area, size) = playground(AREA, false, (1200, 800)).unwrap();
        let mut roam = Roam::default();
        let now = Instant::now();
        let first = roam.step(now, area, size, Motion::Static).unwrap();
        for column in 1..60 {
            let used = f64::from(column * 10);
            let space = Rect {
                x: area.x + used,
                width: area.width - used,
                ..area
            };
            assert_eq!(roam.step(now, space, size, Motion::Static), Some(first));
            assert!(roam.deadline().is_none());
        }
    }

    #[test]
    fn pointer_edge_has_a_dead_band_and_does_not_pulse() {
        let (area, size) = playground(AREA, false, (1200, 800)).unwrap();
        let now = Instant::now();
        let mut roam = Roam::default();
        let first = roam.step(now, area, size, Motion::Static).unwrap();
        assert!(roam.observe(Some((first.x - 15., first.y))));
        assert!(roam.step(now, area, size, Motion::Static).is_none());
        for distance in [17., 15., 22., 18.] {
            assert!(!roam.observe(Some((first.x - distance, first.y))));
            assert!(roam.step(now, area, size, Motion::Static).is_none());
        }
        assert!(roam.observe(Some((first.x - 30., first.y))));
        assert_eq!(roam.step(now, area, size, Motion::Static), Some(first));
    }

    #[test]
    fn walking_toward_a_resting_pointer_stops_at_a_safe_point() {
        let (area, size) = playground(AREA, false, (1200, 800)).unwrap();
        let now = Instant::now();
        let mut roam = Roam::default();
        roam.step(now, area, size, Motion::Full);
        roam.walk = Some(Walk {
            from: (0., 0.),
            to: (1., 0.),
            start: now,
            duration: Duration::from_secs(4),
        });
        let first = roam.step(now, area, size, Motion::Full).unwrap();
        roam.observe(Some((first.x + first.width + 20., first.y)));
        let at = now + Duration::from_millis(400);
        assert_eq!(roam.step(at, area, size, Motion::Full), Some(first));
        assert!(roam.walk.is_none());
        assert!(roam.deadline().unwrap() > at);
        assert!(roam.observe(Some((first.x, first.y))));
        assert!(roam.step(at, area, size, Motion::Full).is_none());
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
