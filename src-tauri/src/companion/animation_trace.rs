use super::body::Scene;
use companion_host::atlas;

pub(super) struct BodyFrame {
    pub scene: Scene,
    pub index: usize,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Motion {
    Hidden,
    Static,
    Animated,
}

impl Motion {
    fn for_body(body: Option<&BodyFrame>) -> Self {
        match body {
            None => Self::Hidden,
            Some(body)
                if body.scene.reduced_motion || body.scene.motion == atlas::Motion::Static =>
            {
                Self::Static
            }
            Some(_) => Self::Animated,
        }
    }

    fn key(self) -> &'static str {
        match self {
            Self::Hidden => "hidden",
            Self::Static => "static",
            Self::Animated => "animated",
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) struct Snapshot {
    mode: Motion,
    submissions: u64,
}

#[derive(Default)]
pub(super) struct Trace {
    counter: Option<i64>,
    body: Option<BodyFrame>,
    submissions: u64,
    reported: Option<Snapshot>,
    reported_serial: u64,
}

impl Trace {
    pub fn from_env() -> Option<Self> {
        (std::env::var_os("EVA_COMPANION_NATIVE_TRACE").as_deref() == Some("1".as_ref()))
            .then(Self::default)
    }

    pub fn reset_surface(&mut self) {
        *self = Self::default();
    }

    pub fn painted(&mut self, counter: i64, body: Option<BodyFrame>) -> Option<Snapshot> {
        if self.counter != Some(counter)
            && self
                .body
                .as_ref()
                .zip(body.as_ref())
                .is_some_and(|(before, after)| {
                    before.scene == after.scene && before.index != after.index
                })
        {
            // The native Cairo pass accepted different cells for the same
            // body, not a pose/lease change or a repeated GTK draw.
            self.submissions = self.submissions.saturating_add(1);
        }
        let sample = Snapshot {
            mode: Motion::for_body(body.as_ref()),
            submissions: self.submissions,
        };
        self.counter = Some(counter);
        self.body = body;
        (self.reported != Some(sample)).then_some(sample)
    }

    pub fn presented(&mut self, sample: Snapshot, serial: u64, counter: i64, xid: u32, at_ns: u64) {
        if serial <= self.reported_serial {
            return;
        }
        self.reported_serial = serial;
        if self.reported == Some(sample) {
            return;
        }
        let previous = self.reported.replace(sample).map(|item| item.mode.key());
        eprintln!(
            "AETHER_EVA_ANIMATION {}",
            serde_json::json!({
                "mode": sample.mode.key(),
                "previous": previous,
                "submissions": sample.submissions,
                "serial": serial,
                "frame_counter": counter,
                "x11_window": xid,
                "presented_ns": at_ns,
                "protocol": "_NET_WM_FRAME_TIMINGS",
            })
        );
    }
}
