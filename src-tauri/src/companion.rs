//! The native Eva slot belongs to the main window. The terminal relay and
//! WebView never receive a companion body token or send command contents.
mod animation_trace;
mod body;
mod expression_stage;
mod presentation;
pub(crate) mod work_card;

use crate::LocalSessions;
use body::{Paint, Scene};
use companion_host::{atlas, Rect, Request, RetirementCapability, SharedHost, Token};
use gtk::{cairo, glib, prelude::*};
use presentation::{Presentation, Surface};
use std::{
    cell::{Cell, RefCell},
    rc::{Rc, Weak},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, OnceLock, TryLockError,
    },
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, Manager, WebviewWindow, Window, WindowEvent};

const FEEDBACK_DURATION: Duration = Duration::from_secs(2);
const COMPACT_EVA_WIDTH: i32 = 480;
const SMALL_BODY: (i32, i32) = (152, 70);

// Installing the GTK surface is part of window creation. Freeze this choice
// for the window lifetime so a later settings write cannot also wake the
// offline companion or make its current surface disappear.
#[derive(Clone, Copy, PartialEq, Eq, Debug, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Startup {
    SafeMode,
    LauncherOn,
    LauncherOff,
    Enabled,
    Disabled,
}

impl Startup {
    fn resolve(safe: bool, launcher: Option<bool>, saved: impl FnOnce() -> bool) -> Self {
        match (safe, launcher) {
            (true, _) => Self::SafeMode,
            (_, Some(true)) => Self::LauncherOn,
            (_, Some(false)) => Self::LauncherOff,
            (_, None) if saved() => Self::Enabled,
            (_, None) => Self::Disabled,
        }
    }

    pub(crate) fn enabled(self) -> bool {
        matches!(self, Self::LauncherOn | Self::Enabled)
    }
}

pub(crate) fn startup() -> Startup {
    static STARTUP: OnceLock<Startup> = OnceLock::new();
    *STARTUP.get_or_init(|| {
        Startup::resolve(
            crate::cli::launch_options().safe_mode,
            std::env::var_os("EVA_COMPANION_MODE").map(|_| companion_host::shared_mode_requested()),
            || crate::appearance::saved_preferences().shared_eva,
        )
    })
}

// Keep the full atlas out of the way of short windows and leave at least
// 398 logical pixels for the terminal. The user's choice survives resizes.
fn expanded_body(width: i32, height: i32) -> Option<(i32, i32)> {
    if width < 760 || height < 640 {
        return None;
    }
    let height = (height / 3).clamp(242, 338);
    // A wide minimum here would prevent the window manager from ever
    // shrinking past this breakpoint. Distribute spare width in the row.
    Some((SMALL_BODY.0, height))
}

fn resident_slot_width(window_width: i32) -> i32 {
    if window_width < 720 {
        88
    } else {
        SMALL_BODY.0
    }
}

thread_local! {
    static MAIN_SLOT: RefCell<Weak<RefCell<Companion>>> = const { RefCell::new(Weak::new()) };
    static MAIN_DRIVER: RefCell<Weak<Driver>> = const { RefCell::new(Weak::new()) };
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct ShellView {
    pub session: String,
    pub completed: Option<u64>,
    pub exit: Option<i32>,
    pub running: bool,
}

/// An edge from IPC or the local PTY owner, with at most one queued GTK wake.
#[derive(Default)]
pub(crate) struct Wake(AtomicBool);

impl Wake {
    pub(crate) fn notify(self: &Arc<Self>) {
        if self.0.swap(true, Ordering::AcqRel) {
            return;
        }
        let wake = self.clone();
        glib::idle_add_once(move || {
            wake.0.store(false, Ordering::Release);
            if let Some(driver) = MAIN_DRIVER.with_borrow(|slot| slot.upgrade()) {
                if Arc::ptr_eq(&wake, &driver.wake) {
                    driver.update();
                }
            }
        });
    }
}

struct Outcome {
    success: bool,
    since: Instant,
}

#[derive(Default)]
struct Feedback {
    session: Option<String>,
    last_completed: Option<u64>,
    running: bool,
    latest: Option<Outcome>,
}

impl Feedback {
    fn observe(&mut self, view: Option<ShellView>, now: Instant) {
        let Some(view) = view else {
            *self = Self::default();
            return;
        };
        self.running = view.running;
        if self.session.as_ref() != Some(&view.session) {
            self.session = Some(view.session);
            self.last_completed = view.completed;
            self.latest = None;
            return;
        }
        if view.completed > self.last_completed {
            self.last_completed = view.completed;
            self.latest = view.completed.zip(view.exit).map(|(_, code)| Outcome {
                success: code == 0,
                since: now,
            });
        }
        if self.running
            || self
                .latest
                .as_ref()
                .is_some_and(|outcome| now.duration_since(outcome.since) >= FEEDBACK_DURATION)
        {
            self.latest = None;
        }
    }

    fn status(&self) -> Option<&'static str> {
        if self.running {
            Some("Terminal command running")
        } else {
            self.latest.as_ref().map(|result| {
                if result.success {
                    "Command succeeded"
                } else {
                    "Command failed"
                }
            })
        }
    }
}

fn activity_status(cognition: Option<&str>, terminal: Option<&str>) -> String {
    match (cognition, terminal) {
        (Some(cognition), Some(terminal)) => format!("{cognition} · {terminal}"),
        (Some(cognition), None) => cognition.into(),
        (None, Some(terminal)) => terminal.into(),
        (None, None) => "Eva ready".into(),
    }
}

#[derive(PartialEq)]
struct Advertised {
    admission: u64,
    viewport: Rect,
    session: Option<String>,
}

#[derive(Default)]
struct Companion {
    presentation: Presentation,
    client: Option<SharedHost>,
    feedback: Feedback,
    advertised: Option<Advertised>,
    revision: u64,
    scene: Option<Paint>,
    mouse_area: Option<Rect>,
    clearance_requested: Option<(Token, u64)>,
    closing: bool,
    close_ready: bool,
    card: work_card::Card,
    progress: work_card::progress::Monitor,
}

impl Companion {
    fn request_close(&mut self) -> bool {
        if self.close_ready {
            return false;
        }
        let Some(client) = &mut self.client else {
            return false;
        };
        client.poll();
        if !client.gate.has_connection()
            && client.gate.possible_body_token().is_none()
            && !self.presentation.holds_body()
        {
            return false;
        }
        if !self.closing {
            self.closing = true;
            client.send(Request::Withdraw);
        }
        true
    }

    fn cancel_close(&mut self) {
        if let Some(client) = &mut self.client {
            client.cancel_withdrawal();
        }
        self.closing = false;
        self.advertised = None;
    }

    fn update(
        &mut self,
        area: &gtk::DrawingArea,
        visible: bool,
        covered: bool,
        view: Option<ShellView>,
        wake: &Arc<Wake>,
    ) -> bool {
        let surface = Surface::for_area(area);
        if self
            .presentation
            .select(surface.clone(), self.client.is_some())
        {
            area.queue_draw();
        }
        let eligible = visible && self.presentation.matches(surface.as_ref()) && !self.closing;
        let received = self.client.as_mut().is_some_and(SharedHost::poll);
        self.presentation
            .presented(self.client.as_mut(), surface.as_ref());
        let connected = self.client.is_none() && self.presentation.proven();
        if connected {
            let ipc = wake.clone();
            let x11_window = if std::env::var("EVA_COMPANION_X11_LOSS").as_deref() == Ok("1") {
                surface.as_ref().and_then(Surface::x11_window_id)
            } else {
                None
            };
            self.client = Some(SharedHost::from_env_delegating_with_x11(
                "aether",
                RetirementCapability::NativePresented,
                x11_window,
                move || ipc.notify(),
            ));
        }
        let Some(client) = self.client.as_mut() else {
            self.scene = None;
            Paint::sync_label(area, None);
            if !self.closing && !self.presentation.proven() && self.presentation.needs_draw() {
                // The work card still needs admission when the window is too
                // narrow to show a body.
                area.queue_draw();
            }
            return false;
        };
        let card_changed = !self.closing && self.card.update(client, view.as_ref());
        let now = Instant::now();
        self.feedback.observe(view.filter(|_| eligible), now);
        if !self.closing && client.gate.has_connection() {
            let viewport = Rect {
                x: 0.0,
                y: 0.0,
                width: area.allocated_width().max(1).into(),
                height: area.allocated_height().max(1).into(),
            };
            let next = Advertised {
                admission: client.gate.admission_generation(),
                viewport,
                session: self.feedback.session.clone(),
            };
            if self.advertised.as_ref() != Some(&next) {
                self.revision += 1;
                let focused = next.session.is_some();
                client.send(Request::Geometry {
                    revision: self.revision,
                    viewport,
                    candidates: if focused { vec![viewport] } else { vec![] },
                    exclusions: vec![],
                });
                client.send(Request::Focus { focused });
                self.advertised = Some(next);
            }
        }
        let token = client.gate.token().filter(|token| {
            !covered && self.feedback.session.is_some() && self.presentation.can_draw(token)
        });
        let next_scene =
            token
                .zip(atlas::Pose::from_key(client.gate.pose()))
                .map(|(token, pose)| Scene {
                    token: token.clone(),
                    skin: atlas::Skin::from_key(client.gate.skin()).unwrap_or(atlas::Skin::Cat),
                    pose,
                    work_pose: client.gate.work_pose(),
                    local_calm_idle: client.gate.local_calm_idle(),
                    motion: match client.gate.motion() {
                        "full" if !client.gate.quiet() && !client.gate.night() => {
                            atlas::Motion::Full
                        }
                        "static" => atlas::Motion::Static,
                        _ => atlas::Motion::Calm,
                    },
                    reduced_motion: area
                        .settings()
                        .is_some_and(|settings| !settings.is_gtk_enable_animations()),
                });
        let mut paint_changed =
            if self.scene.as_ref().map(|paint| &paint.scene) != next_scene.as_ref() {
                self.scene = next_scene.map(|scene| Paint::new(scene, now));
                true
            } else {
                self.scene.as_mut().is_some_and(|paint| paint.advance(now))
            };
        if let Some(paint) = self.scene.as_mut() {
            paint_changed |= paint.resize(
                f64::from(area.allocated_width()),
                f64::from(area.allocated_height()),
                now,
            );
        }
        Paint::sync_label(area, self.scene.as_ref().filter(|_| eligible && !covered));
        let clearance = client
            .gate
            .pending_retirement_boundary()
            .map(|(token, after)| (token.clone(), after));
        if paint_changed || self.clearance_requested != clearance {
            self.clearance_requested = clearance;
            area.queue_draw();
        } else if self.presentation.matches(surface.as_ref())
            && self.presentation.needs_draw()
            && (self.clearance_requested.is_some()
                || (self.scene.is_some() && client.gate.body_presentation_pending()))
        {
            area.queue_draw();
        }
        if self.closing && client.gate.withdrawal_accepted() && !self.presentation.holds_body() {
            self.close_ready = true;
        }
        received || card_changed || connected
    }

    fn status(&self, enabled: bool) -> String {
        let status = if self.closing {
            "Waiting for Eva to leave this window before closing."
        } else if !enabled {
            ""
        } else if !self.presentation.supported_backend() {
            "Native presentation feedback is unavailable on this display."
        } else if !self.presentation.proven() {
            "Waiting for native presentation feedback."
        } else if self.feedback.session.is_none() {
            "Eva follows the focused local shell."
        } else if let Some(client) = &self.client {
            if self.scene.is_some() && !client.gate.body_presentation_pending() {
                let cognition = client
                    .gate
                    .admits_work_card()
                    .then(|| self.card.activity_status())
                    .flatten();
                return activity_status(cognition, self.feedback.status());
            } else {
                client.gate.status()
            }
        } else {
            "Connecting to Eva."
        };
        status.into()
    }

    fn draw(&mut self, area: &gtk::DrawingArea, cr: &cairo::Context) {
        if !self.presentation.matches(Surface::for_area(area).as_ref()) {
            return;
        }
        let width = f64::from(area.allocated_width());
        let height = f64::from(area.allocated_height());
        let whole_surface = cr.copy_clip_rectangle_list().is_ok_and(|rects| {
            rects.iter().any(|rect| {
                rect.x() <= 0.0
                    && rect.y() <= 0.0
                    && rect.x() + rect.width() >= width
                    && rect.y() + rect.height() >= height
            })
        });
        cr.set_source_rgb(0.043, 0.067, 0.094);
        if cr.paint().is_err() {
            self.presentation.discard_current_frame();
            return;
        }
        let allowed = self.client.as_ref().and_then(|client| client.gate.token());
        let body = self
            .scene
            .as_mut()
            .filter(|paint| !self.closing && allowed == Some(&paint.scene.token))
            .and_then(|paint| {
                // Record possible pixels before drawing, even if Cairo fails or
                // this damage is smaller than the dedicated native slot.
                self.presentation.mark_body_drawn(&paint.scene.token);
                paint
                    .draw(area, cr, width, height)
                    .then(|| paint.scene.token.clone())
            });
        if whole_surface && cr.status().is_ok() {
            let animation = if body.is_some() && self.presentation.traces_animation() {
                self.scene.as_ref().map(Paint::animation_frame)
            } else {
                None
            };
            self.presentation
                .painted(self.client.as_mut(), body, animation);
        } else {
            self.presentation.discard_current_frame();
        }
    }
}

const INITIAL_PRESENTATION_RETRY: Duration = Duration::from_millis(16);
const MAX_PRESENTATION_RETRY: Duration = Duration::from_secs(1);

struct Driver {
    window: WebviewWindow,
    native: glib::WeakRef<gtk::ApplicationWindow>,
    row: glib::WeakRef<gtk::Box>,
    area: glib::WeakRef<gtk::DrawingArea>,
    home: glib::WeakRef<gtk::DrawingArea>,
    _pointer: gtk::EventControllerMotion,
    toggle: glib::WeakRef<gtk::ToggleButton>,
    expand: glib::WeakRef<gtk::ToggleButton>,
    status: glib::WeakRef<gtk::Label>,
    cancel: glib::WeakRef<gtk::Button>,
    state: Rc<RefCell<Companion>>,
    sessions: Arc<Mutex<LocalSessions>>,
    wake: Arc<Wake>,
    watching_shell: Cell<bool>,
    timer: RefCell<Option<(Instant, glib::SourceId)>>,
    receipt_retry: Cell<Duration>,
    discovery_until: Instant,
    work_card_subscriber: RefCell<Option<Channel<()>>>,
    expression_stage: Rc<expression_stage::Stage>,
}

impl Drop for Driver {
    fn drop(&mut self) {
        let stream = self.work_card_subscriber.get_mut().take();
        // GTK may release the draw callback while Tauri destroys its window.
        // The channel's end callback must wait until that borrow has ended.
        glib::idle_add_local_once(move || drop(stream));
    }
}

impl Driver {
    fn update(self: &Rc<Self>) {
        let (
            Some(native),
            Some(row),
            Some(area),
            Some(home),
            Some(toggle),
            Some(expand),
            Some(status),
            Some(cancel),
        ) = (
            self.native.upgrade(),
            self.row.upgrade(),
            self.area.upgrade(),
            self.home.upgrade(),
            self.toggle.upgrade(),
            self.expand.upgrade(),
            self.status.upgrade(),
            self.cancel.upgrade(),
        )
        else {
            return;
        };
        let view = match self.sessions.try_lock() {
            Ok(mut sessions) => {
                if !self.watching_shell.replace(true) {
                    sessions.notify_companion(self.wake.clone());
                }
                sessions.companion_shell()
            }
            Err(TryLockError::WouldBlock) => {
                self.schedule(Some(Instant::now() + Duration::from_millis(4)));
                return;
            }
            Err(TryLockError::Poisoned(_)) => return,
        };
        let mut state = self.state.borrow_mut();
        let enabled = toggle.is_active();
        let compact = native.allocated_width() < COMPACT_EVA_WIDTH;
        let large = expanded_body(native.allocated_width(), native.allocated_height())
            .filter(|_| enabled && !state.closing);
        if expand.is_visible() != large.is_some() {
            expand.set_visible(large.is_some());
        }
        let expanded = large.filter(|_| expand.is_active());
        let body = expanded
            .unwrap_or_else(|| (resident_slot_width(native.allocated_width()), SMALL_BODY.1));
        if home.size_request() != body {
            row.set_child_expand(&home, expanded.is_some());
            home.set_size_request(body.0, body.1);
        }
        let card_changed = state.update(
            &area,
            enabled && native.is_active() && !compact,
            self.expression_stage.is_active(),
            view,
            &self.wake,
        );
        let toplevel = native.is_mapped().then(|| native.window()).flatten();
        let owner_retry = {
            let Companion {
                client,
                presentation,
                ..
            } = &mut *state;
            presentation.register_wayland_owner(client.as_mut(), toplevel.as_ref())
        };
        let progress_deadline = {
            let Companion {
                client,
                progress,
                closing,
                ..
            } = &mut *state;
            client
                .as_mut()
                .and_then(|host| progress.update(host, *closing))
        };
        // Narrowing parks eligibility without withdrawing the work card. If
        // the lease is revoked, remap the original slot so the compositor can
        // confirm a full blank paint on the same native surface.
        let hide_row = compact
            && !state.closing
            && state.clearance_requested.is_none()
            && state
                .client
                .as_ref()
                .is_some_and(|client| client.gate.admits_work_card());
        if row.is_visible() == hide_row {
            row.set_visible(!hide_row);
            if !hide_row {
                area.queue_draw();
            }
        }
        // Keep the footer allocation stable. Only move the original resident
        // after admission, never create a WebView copy or forward a pointer.
        let now = Instant::now();
        let motion = state.scene.as_ref().map(|paint| {
            if paint.scene.reduced_motion {
                atlas::Motion::Static
            } else {
                paint.scene.motion
            }
        });
        if !native.is_active() || !enabled || state.closing || self.expression_stage.is_active() {
            state.card.mouse_follow.observe(None);
        }
        let origin = home.translate_coordinates(&native, 0, 0);
        let walk = motion.and_then(|motion| {
            let (_, bottom) = row.translate_coordinates(&native, 0, 0)?;
            let bounds = play_bounds(state.mouse_area?, native.allocated_width(), bottom)?;
            state
                .card
                .mouse_follow
                .step(now, bounds, (120., 78.), motion)
        });
        if walk.is_none() {
            state.card.mouse_follow.park();
        }
        if let Some((x, y)) = origin {
            let r = walk.unwrap_or(Rect {
                x: x as f64,
                y: y as f64,
                width: home.allocated_width() as f64,
                height: home.allocated_height() as f64,
            });
            if area.size_request() != (r.width as i32, r.height as i32) {
                area.set_size_request(r.width as i32, r.height as i32);
            }
            area.set_margin_start(r.x.max(0.) as i32);
            area.set_margin_top(r.y.max(0.) as i32);
        }
        area.set_visible(!hide_row && origin.is_some());
        let message = state.status(enabled);
        let status_changed = status.text().as_str() != message;
        if status_changed {
            status.set_text(&message);
            status.set_tooltip_text((!message.is_empty()).then_some(&message));
        }
        if cancel.is_visible() != state.closing {
            cancel.set_visible(state.closing);
        }
        if state.close_ready {
            state.presentation.clear_wayland_owner();
            drop(state);
            self.schedule(None);
            let _ = self.window.close();
            return;
        }

        let now = Instant::now();
        let retry = if state.presentation.receipt_pending() {
            // An absent or late compositor receipt never grants residence.
            // Query with bounded backoff until the part of the surface involved
            // supplies evidence or the protocol explicitly discards the frame.
            let wait = self.receipt_retry.get();
            self.receipt_retry
                .set((wait * 2).min(MAX_PRESENTATION_RETRY));
            Some(now + wait)
        } else {
            self.receipt_retry.set(INITIAL_PRESENTATION_RETRY);
            (now < self.discovery_until && state.presentation.discovering_wayland())
                .then_some(now + INITIAL_PRESENTATION_RETRY)
        };
        let outcome = state
            .feedback
            .latest
            .as_ref()
            .map(|outcome| outcome.since + FEEDBACK_DURATION);
        let deadline = retry
            .into_iter()
            .chain(owner_retry)
            .chain(progress_deadline)
            .chain(outcome)
            .chain(state.scene.as_ref().and_then(Paint::deadline))
            .chain(state.card.mouse_follow.deadline())
            .chain(state.card.work_card_deadline())
            .min();
        drop(state);
        self.expression_stage.refresh_motion();
        if card_changed || status_changed {
            self.notify_work_card();
        }
        self.schedule(deadline);
    }

    fn notify_work_card(&self) {
        let mut subscriber = self.work_card_subscriber.borrow_mut();
        if subscriber
            .as_ref()
            .is_some_and(|stream| stream.send(()).is_err())
        {
            subscriber.take();
        }
    }

    fn schedule(self: &Rc<Self>, deadline: Option<Instant>) {
        let mut timer = self.timer.borrow_mut();
        if timer
            .as_ref()
            .zip(deadline)
            .is_some_and(|((existing, _), wanted)| *existing <= wanted)
        {
            return;
        }
        if let Some((_, old)) = timer.take() {
            old.remove();
        }
        if let Some(deadline) = deadline {
            let driver = Rc::downgrade(self);
            let delay = deadline
                .saturating_duration_since(Instant::now())
                .max(Duration::from_millis(1));
            let source = glib::timeout_add_local_once(delay, move || {
                if let Some(driver) = driver.upgrade() {
                    driver.timer.borrow_mut().take();
                    driver.update();
                }
            });
            *timer = Some((deadline, source));
        }
    }
}

pub(crate) fn install(window: &WebviewWindow) -> tauri::Result<()> {
    let native = window.gtk_window()?;
    #[cfg(feature = "eva-handoff-recovery")]
    window
        .state::<crate::agent_workspace::Workspace>()
        .monitor_attention(&native);
    let container = window.default_vbox()?;
    let sessions = window.state::<Arc<Mutex<LocalSessions>>>().inner().clone();
    let state = Rc::new(RefCell::new(Companion {
        presentation: Presentation::new(native.display()),
        ..Companion::default()
    }));
    MAIN_SLOT.with_borrow_mut(|slot| *slot = Rc::downgrade(&state));
    let area = gtk::DrawingArea::new();
    area.set_has_window(false);
    area.set_halign(gtk::Align::Start);
    area.set_valign(gtk::Align::Start);
    area.set_no_show_all(true);
    let expression_stage = expression_stage::Stage::install(&native, &container, &area, &state);

    let row = gtk::Box::new(gtk::Orientation::Horizontal, 6);
    let toggle = gtk::ToggleButton::with_label("Eva");
    toggle.set_active(true);
    toggle.set_valign(gtk::Align::Center);
    toggle.set_focus_on_click(false);
    let expand = gtk::ToggleButton::with_label("Expand Eva");
    expand.set_tooltip_text(Some("Show the full character when the window has room"));
    expand.set_valign(gtk::Align::Center);
    expand.set_focus_on_click(false);
    expand.set_no_show_all(true);
    let home = gtk::DrawingArea::new();
    home.set_has_window(false);
    home.set_size_request(SMALL_BODY.0, SMALL_BODY.1);
    let follow = gtk::ToggleButton::with_label("Follow mouse");
    follow.set_tooltip_text(Some("Walk beside the pointer in this terminal window"));
    follow.set_valign(gtk::Align::Center);
    follow.set_focus_on_click(false);
    let status = gtk::Label::new(None);
    status.set_line_wrap(true);
    // The width hint is computed before the resize hides the footer. A
    // long status word must not raise the window's minimum above 360px.
    status.set_line_wrap_mode(gtk::pango::WrapMode::WordChar);
    status.set_width_chars(1);
    status.set_max_width_chars(28);
    status.set_lines(3);
    status.set_ellipsize(gtk::pango::EllipsizeMode::End);
    let cancel = gtk::Button::with_label("Cancel close");
    // The slot and stage have a dark Cairo backing even under a light GTK
    // theme. Scope matching, readable chrome to this footer only.
    let style = gtk::CssProvider::new();
    if style
        .load_from_data(include_bytes!("companion/footer.css"))
        .is_ok()
    {
        for widget in [
            row.upcast_ref::<gtk::Widget>(),
            status.upcast_ref(),
            toggle.upcast_ref(),
            expand.upcast_ref(),
            follow.upcast_ref(),
            cancel.upcast_ref(),
        ] {
            widget
                .style_context()
                .add_provider(&style, gtk::STYLE_PROVIDER_PRIORITY_APPLICATION);
        }
    }
    cancel.set_valign(gtk::Align::Center);
    status.set_xalign(0.0);
    row.pack_start(&toggle, false, false, 4);
    row.pack_start(&home, false, false, 0);
    row.pack_start(&status, true, true, 0);
    row.pack_end(&expand, false, false, 4);
    row.pack_end(&follow, false, false, 4);
    row.pack_end(&cancel, false, false, 4);
    container.pack_end(&row, false, false, 0);
    row.show_all();
    cancel.hide();

    let wake = Arc::new(Wake::default());
    let pointer = gtk::EventControllerMotion::new(&native);
    pointer.set_propagation_phase(gtk::PropagationPhase::Capture);
    let follow_state = Rc::downgrade(&state);
    let follow_wake = wake.clone();
    follow.connect_toggled(move |button| {
        if let Some(state) = follow_state.upgrade() {
            let mut state = state.borrow_mut();
            state.card.mouse_follow.set_enabled(button.is_active());
            state.mouse_area = None;
            drop(state);
            MAIN_DRIVER.with_borrow(|slot| {
                if let Some(driver) = slot.upgrade() {
                    driver.notify_work_card();
                }
            });
            follow_wake.notify();
        }
    });
    let observe = {
        let state = Rc::downgrade(&state);
        let wake = wake.clone();
        move |position| {
            let Some(state) = state.upgrade() else { return };
            let Ok(mut s) = state.try_borrow_mut() else {
                return;
            };
            if s.card.mouse_follow.observe(position) && s.card.mouse_follow.deadline().is_none() {
                wake.notify();
            }
        }
    };
    let motion = observe.clone();
    let moved = move |_: &gtk::EventControllerMotion, x, y| {
        use gtk::gdk::ModifierType as M;
        let dragging = gtk::current_event_state().is_some_and(|mask| {
            mask.intersects(M::BUTTON1_MASK | M::BUTTON2_MASK | M::BUTTON3_MASK)
        });
        motion((!dragging).then_some((x, y)));
    };
    pointer.connect_enter(moved.clone());
    pointer.connect_motion(moved);
    let leave = observe.clone();
    pointer.connect_leave(move |_| leave(None));
    native.connect_key_press_event(move |_, _| {
        observe(None);
        glib::Propagation::Proceed
    });
    let driver = Rc::new(Driver {
        window: window.clone(),
        native: native.downgrade(),
        row: row.downgrade(),
        area: area.downgrade(),
        home: home.downgrade(),
        _pointer: pointer,
        toggle: toggle.downgrade(),
        expand: expand.downgrade(),
        status: status.downgrade(),
        cancel: cancel.downgrade(),
        state: state.clone(),
        sessions,
        wake: wake.clone(),
        watching_shell: Cell::new(false),
        timer: RefCell::new(None),
        receipt_retry: Cell::new(INITIAL_PRESENTATION_RETRY),
        discovery_until: Instant::now() + Duration::from_secs(2),
        work_card_subscriber: RefCell::new(None),
        expression_stage,
    });
    MAIN_DRIVER.with_borrow_mut(|slot| *slot = Rc::downgrade(&driver));
    area.connect_draw(move |area, cr| {
        let mut state = driver.state.borrow_mut();
        let previously_pending = state.presentation.receipt_pending();
        state.draw(area, cr);
        if !previously_pending && state.presentation.receipt_pending() {
            driver.wake.notify();
        }
        glib::Propagation::Proceed
    });
    let cancel_state = Rc::downgrade(&state);
    let button_wake = wake.clone();
    let close_guard = window
        .try_state::<crate::window_close::Guard>()
        .map(|state| state.inner().clone());
    cancel.connect_clicked(move |_| {
        if let Some(state) = cancel_state.upgrade() {
            if let Some(guard) = &close_guard {
                guard.reset();
            }
            state.borrow_mut().cancel_close();
            button_wake.notify();
        }
    });

    let toggled = wake.clone();
    toggle.connect_toggled(move |_| toggled.notify());
    let expanded = wake.clone();
    expand.connect_toggled(move |_| expanded.notify());
    let focus = wake.clone();
    native.connect_is_active_notify(move |_| focus.notify());
    let mapped = wake.clone();
    area.connect_map(move |_| mapped.notify());
    let unmapped = wake.clone();
    area.connect_unmap(move |_| unmapped.notify());
    let owner_state = Rc::downgrade(&state);
    let owner_unmapped = wake.clone();
    native.connect_unmap(move |_| {
        if let Some(state) = owner_state.upgrade() {
            if let Ok(mut state) = state.try_borrow_mut() {
                state.presentation.clear_wayland_owner();
            }
        }
        owner_unmapped.notify();
    });
    let geometry = wake.clone();
    home.connect_size_allocate(move |_, _| geometry.notify());
    let window_size = wake.clone();
    native.connect_size_allocate(move |_, _| window_size.notify());
    let scale = wake.clone();
    area.connect_scale_factor_notify(move |_| scale.notify());
    if let Some(settings) = area.settings() {
        let motion = wake.clone();
        let handler = RefCell::new(Some(
            settings.connect_gtk_enable_animations_notify(move |_| motion.notify()),
        ));
        area.connect_destroy(move |_| {
            if let Some(handler) = handler.borrow_mut().take() {
                settings.disconnect(handler);
            }
        });
    }
    if let Some(screen) = gtk::prelude::WidgetExt::screen(&native) {
        let composited = wake.clone();
        screen.connect_composited_changed(move |_| composited.notify());
    }
    wake.notify();
    Ok(())
}

// Only the terminal's normalized layout crosses the WebView boundary.
// Mouse events and the resident token both stay on the GTK side.
fn play_bounds(area: Rect, width: i32, height: i32) -> Option<Rect> {
    if !area.valid()
        || area.x < 0.
        || area.y < 0.
        || area.x + area.width > 1.000001
        || area.y + area.height > 1.000001
        || width <= 0
        || height <= 0
    {
        return None;
    }
    let (w, h) = (width as f64, height as f64);
    Some(Rect {
        x: area.x * w,
        y: area.y * h,
        width: area.width * w,
        height: area.height * h,
    })
}

#[tauri::command]
pub(crate) fn eva_mouse_area<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    area: Option<Rect>,
) -> Result<(), String> {
    crate::require_terminal_window(&window)?;
    window
        .run_on_main_thread(move || {
            MAIN_DRIVER.with_borrow(|slot| {
                if let Some(driver) = slot.upgrade() {
                    let mut state = driver.state.borrow_mut();
                    if state.card.mouse_follow.enabled() && state.mouse_area != area {
                        state.mouse_area = area;
                        driver.wake.notify();
                    }
                }
            });
        })
        .map_err(|_| "Eva could not reach the window.".to_owned())
}

pub(crate) fn reset_work_card_subscriber() {
    MAIN_DRIVER.with_borrow(|slot| {
        if let Some(driver) = slot.upgrade() {
            driver.work_card_subscriber.borrow_mut().take();
            driver.state.borrow_mut().mouse_area = None;
            driver.wake.notify();
        }
    });
}

#[tauri::command]
pub(crate) async fn eva_expression<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    expression: String,
) -> Result<(), String> {
    crate::require_terminal_window(&window)?;
    let expression = companion_host::expressions::Expression::from_key(&expression)
        .ok_or("Choose one of Eva's available expressions.")?;
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let desktop = window.clone();
    window
        .run_on_main_thread(move || {
            let result = MAIN_DRIVER.with_borrow(|slot| {
                let driver = slot.upgrade().ok_or("Shared Eva is unavailable.")?;
                if !desktop.is_focused().unwrap_or(false) {
                    return Err("Focus the Aether window to use Eva.");
                }
                driver.expression_stage.start(expression)
            });
            let _ = sender.try_send(result);
        })
        .map_err(|_| "Eva could not reach the window.")?;
    receiver
        .recv()
        .await
        .ok_or("Eva could not reach the window.")??;
    Ok(())
}

pub(crate) fn window_event<R: tauri::Runtime>(window: &Window<R>, event: &WindowEvent) -> bool {
    if window.label() != "main" {
        return false;
    }
    let WindowEvent::CloseRequested { api, .. } = event else {
        return false;
    };
    if MAIN_SLOT
        .with_borrow(|slot| slot.upgrade())
        .is_some_and(|state| state.borrow_mut().request_close())
    {
        api.prevent_close();
        MAIN_DRIVER.with_borrow(|slot| {
            if let Some(driver) = slot.upgrade() {
                driver.wake.notify();
            }
        });
        true
    } else {
        false
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn safe_mode_and_explicit_launchers_take_precedence_over_shared_eva_settings() {
        let unread = || panic!("settings must not override this startup");
        for launcher in [None, Some(true), Some(false)] {
            assert_eq!(Startup::resolve(true, launcher, unread), Startup::SafeMode);
        }
        assert!(!Startup::SafeMode.enabled());
        assert!(Startup::resolve(false, Some(true), unread).enabled());
        assert!(!Startup::resolve(false, Some(false), unread).enabled());
        assert!(Startup::resolve(false, None, || true).enabled());
        assert!(!Startup::resolve(false, None, || false).enabled());
    }

    #[test]
    fn play_area_scales_with_webview_and_rejects_invalid_geometry() {
        let area = Rect {
            x: 0.25,
            y: 0.1,
            width: 0.75,
            height: 0.6,
        };
        assert_eq!(
            play_bounds(area, 1200, 800),
            Some(Rect {
                x: 300.,
                y: 80.,
                width: 900.,
                height: 480.
            })
        );
        assert!(play_bounds(area, 0, 800).is_none());
        assert!(play_bounds(Rect { x: -0.1, ..area }, 1200, 800).is_none());
        assert!(play_bounds(Rect { width: 1., ..area }, 1200, 800).is_none());
        assert!(play_bounds(
            Rect {
                height: f64::NAN,
                ..area
            },
            1200,
            800
        )
        .is_none());
    }

    #[test]
    fn resident_body_shrinks_before_the_footer_parks() {
        assert_eq!(resident_slot_width(COMPACT_EVA_WIDTH), 88);
        assert_eq!(resident_slot_width(719), 88);
        assert_eq!(resident_slot_width(720), SMALL_BODY.0);
    }

    #[test]
    fn full_body_respects_terminal_space_and_atlas_bounds() {
        assert_eq!(super::expanded_body(759, 900), None);
        assert_eq!(super::expanded_body(1080, 639), None);
        for height in [640, 720, 780, 960, 1200, 2160] {
            let (w, h) = super::expanded_body(760, height).unwrap();
            assert!((242..=338).contains(&h));
            assert_eq!(w, super::SMALL_BODY.0);
            assert!(height - h >= 398);
        }
    }
    use super::*;

    fn view(session: &str, completed: u64, exit: Option<i32>) -> Option<ShellView> {
        Some(ShellView {
            session: session.into(),
            completed: Some(completed),
            exit,
            running: false,
        })
    }

    #[test]
    fn shell_switch_and_detach_baseline_old_results() {
        let now = Instant::now();
        let mut feedback = Feedback::default();
        feedback.observe(view("left", 1, Some(1)), now);
        assert!(feedback.latest.is_none());
        feedback.observe(view("left", 2, Some(0)), now);
        assert!(feedback.latest.as_ref().unwrap().success);

        feedback.observe(view("right", 2, Some(0)), now);
        assert!(feedback.latest.is_none());
        feedback.observe(view("right", 3, Some(2)), now);
        assert!(!feedback.latest.as_ref().unwrap().success);
        feedback.observe(None, now);
        feedback.observe(view("right", 3, Some(2)), now);
        assert!(feedback.latest.is_none());
    }

    #[test]
    fn only_reported_exit_codes_produce_live_feedback() {
        let now = Instant::now();
        let mut feedback = Feedback::default();
        feedback.observe(view("left", 1, Some(0)), now);
        feedback.observe(view("left", 2, None), now);
        assert!(feedback.latest.is_none());
        feedback.observe(view("left", 3, Some(0)), now);
        assert!(feedback.latest.is_some());
        feedback.observe(view("left", 3, Some(0)), now + FEEDBACK_DURATION);
        assert!(feedback.latest.is_none());
    }

    #[test]
    fn running_shell_edges_replace_old_completion_and_detach_clears_activity() {
        let now = Instant::now();
        let mut feedback = Feedback::default();
        feedback.observe(view("left", 1, Some(0)), now);
        feedback.observe(view("left", 2, Some(0)), now);
        assert_eq!(feedback.status(), Some("Command succeeded"));
        let mut running = view("left", 2, Some(0)).unwrap();
        running.running = true;
        feedback.observe(Some(running), now);
        assert_eq!(feedback.status(), Some("Terminal command running"));
        assert!(feedback.latest.is_none());
        feedback.observe(view("left", 3, None), now);
        assert_eq!(feedback.status(), None);
        feedback.observe(None, now);
        assert_eq!(feedback.status(), None);
    }

    #[test]
    fn footer_preserves_concurrent_cognition_and_terminal_facts() {
        assert_eq!(activity_status(None, None), "Eva ready");
        assert_eq!(
            activity_status(Some("Waiting for a reply…"), None),
            "Waiting for a reply…"
        );
        assert_eq!(
            activity_status(None, Some("Terminal command running")),
            "Terminal command running"
        );
        assert_eq!(
            activity_status(
                Some("Checking approved memories…"),
                Some("Terminal command running")
            ),
            "Checking approved memories… · Terminal command running"
        );
    }
}
