//! One volatile, offline companion per application window. Its input is a
//! small set of facts from the acknowledged local reader. It has no terminal
//! writer, agent proposal, transcript, file handle or external connection.
use crate::{local_sessions::LocalSessions, shell_agent::ShellAgent};
use jterm_core::{
    organism::{
        agent_pulse, sprite_frame_with_context, sticky_glyph_with_context, AgentPulse, AmbientMind,
        Behavior, BodyLanguage, CircadianPhase, CommandKind, NativeOrganism, Reaction,
        RenderContext,
    },
    organism_clock::WindowLife,
    organism_companion::{CompanionCare, CompanionIntent, CompanionSurface, CompanionVoice},
    organism_daily::{behavior_label, context_explanation, life_description, GentleInteraction},
    organism_motion::{resolve, Motion, SystemMotion},
    workflows::{DirSources, XdgEnvDirs},
};
use serde::{Deserialize, Serialize};
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::semantic::Attachment;

pub(crate) fn available() -> bool {
    #[cfg(target_os = "linux")]
    if crate::companion::startup().enabled() {
        return false;
    }
    !crate::cli::launch_options().safe_mode
}

#[derive(Clone, Copy, Default, PartialEq, Eq, Debug, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
enum Preference {
    #[default]
    Automatic,
    Full,
    Calm,
    Static,
}

impl Preference {
    fn motion(self, reduced: Option<bool>) -> Motion {
        let configured = match self {
            Self::Automatic => None,
            Self::Full => Some(Motion::Full),
            Self::Calm => Some(Motion::Calm),
            Self::Static => Some(Motion::Static),
        };
        let observed = match reduced {
            None => SystemMotion::Unavailable,
            Some(false) => SystemMotion::NoPreference,
            Some(true) => SystemMotion::Reduce,
        };
        resolve(configured, observed).effective
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Settings {
    enabled: bool,
    expanded: bool,
    motion: Preference,
    care: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            expanded: true,
            motion: Preference::Automatic,
            care: false,
        }
    }
}

impl Settings {
    pub(crate) fn disabled() -> Self {
        Self {
            enabled: false,
            ..Self::default()
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Action {
    Configure,
    Observe,
    Hover,
    Hello,
    Company,
    Story,
    Rest,
    Snooze,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    action: Action,
    owner: Option<Attachment>,
    reduced: Option<bool>,
    #[serde(default)]
    input: bool,
    #[serde(default)]
    engaged: bool,
    #[serde(default)]
    quiet: bool,
    #[serde(default)]
    room: bool,
}

#[derive(Serialize)]
pub(crate) struct View {
    label: &'static str,
    explanation: &'static str,
    life: &'static str,
    temperament: &'static str,
    motion: &'static str,
    pose: String,
    expanded: bool,
    reply: Option<&'static str>,
    reminder: Option<&'static str>,
    wake_ms: Option<u64>,
}

#[derive(Clone, Copy, Default)]
pub(crate) struct Activity {
    pub sequence: u64,
    pub running: bool,
    pub completed: Option<(CommandKind, i32)>,
}

struct Presence {
    owner: Attachment,
    sequence: u64,
    running: bool,
    pulse: Option<AgentPulse>,
}

struct Companion {
    since: Instant,
    clock: WindowLife,
    reducer: NativeOrganism,
    ambient: AmbientMind,
    voice: CompanionVoice,
    care: CompanionCare,
    greeting: GentleInteraction,
    current: Option<Presence>,
    reaction: Option<(Duration, Reaction)>,
}

impl Companion {
    fn new(seed: u64) -> Self {
        Self {
            since: Instant::now(),
            clock: WindowLife::new_at(Duration::ZERO),
            reducer: NativeOrganism::default(),
            ambient: AmbientMind::seeded(seed),
            voice: CompanionVoice::new(seed),
            care: CompanionCare::default(),
            greeting: GentleInteraction::default(),
            current: None,
            reaction: None,
        }
    }

    fn pause(&mut self, now: Duration) {
        self.current = None;
        self.reaction = None;
        self.greeting.cancel();
        self.ambient.interrupt();
        self.reducer.discard_active_command();
        self.reducer.restore_build_failures(0);
        self.clock
            .advance(now, false, false, CircadianPhase::Unlearned);
        self.care.observe(now, false, false);
    }

    fn observe(
        &mut self,
        now: Duration,
        request: &Request,
        settings: Settings,
        activity: Activity,
        pulse: Option<AgentPulse>,
    ) -> View {
        let owner = request.owner.as_ref().expect("checked local attachment");
        if self.current.as_ref().is_some_and(|p| &p.owner != owner) {
            self.pause(now);
        }
        let motion = settings.motion.motion(request.reduced);
        let agent = matches!(pulse, Some(AgentPulse::Working | AgentPulse::AskingReview));
        if request.input {
            self.clock.note_input(now);
            self.greeting.cancel();
            self.reaction = None;
        }
        let dt = self.clock.advance(
            now,
            true,
            activity.running || agent,
            CircadianPhase::Unlearned,
        );
        self.reducer.sync_state(self.clock.state());
        let previous = self.current.replace(Presence {
            owner: owner.clone(),
            sequence: activity.sequence,
            running: activity.running,
            pulse,
        });
        if previous.as_ref().and_then(|p| p.pulse) != pulse {
            if let Some(pulse) = pulse {
                self.reducer
                    .sync_state(agent_pulse(self.reducer.state(), pulse));
            }
        }
        // Establish a neutral baseline after every handoff. Old results and
        // reattachment to the same live shell never count as a completion.
        if previous
            .as_ref()
            .is_some_and(|p| activity.sequence > p.sequence)
        {
            let (kind, exit) = activity
                .completed
                .map(|(k, e)| (k, Some(e)))
                .unwrap_or((CommandKind::Other, None));
            let reaction = self.reducer.command_finished(kind, exit, None);
            self.reaction = Some((now + reaction.hold_duration(), reaction));
            self.clock.note_output(now);
        }
        if activity.running
            && !previous.is_some_and(|p| p.running && p.sequence == activity.sequence)
        {
            self.reducer.command_started(CommandKind::Other);
        }
        self.clock.replace_state(self.reducer.state());
        if activity.running
            || agent
            || self
                .reaction
                .as_ref()
                .is_some_and(|(until, _)| now >= *until)
        {
            self.reaction = None;
        }
        let work = if activity.running {
            Some(Behavior::WatchCommand)
        } else if agent {
            Some(Behavior::WatchAgent)
        } else {
            self.reaction.as_ref().map(|(_, r)| r.behavior)
        };
        let behavior = if let Some(work) = work {
            self.ambient.interrupt();
            work
        } else {
            self.ambient
                .step(
                    self.clock.state(),
                    self.clock.idle_for(now).as_secs_f32(),
                    dt,
                    self.reducer.repo_vigil(),
                )
                .display()
        };
        let base = RenderContext::new(
            behavior,
            BodyLanguage::from_state(self.clock.state()),
            false,
        );
        if motion == Motion::Static {
            self.greeting.cancel();
        } else if request.action == Action::Hover && request.quiet {
            let _ = self.greeting.request(now, base);
        }
        let context = self.greeting.apply(now, base);
        let intent = match request.action {
            Action::Hello => Some(CompanionIntent::Hello),
            Action::Company => Some(CompanionIntent::Company),
            Action::Story => Some(CompanionIntent::Story),
            Action::Rest => {
                self.care.rested(now);
                Some(CompanionIntent::Rest)
            }
            Action::Snooze => {
                self.care.snooze(now);
                None
            }
            _ => None,
        };
        if let Some(intent) = intent {
            self.voice.respond(intent, context);
        }
        let reminder = self.care.observe(
            now,
            request.engaged,
            request.quiet && work.is_none() && request.action == Action::Observe,
        );
        let frame = if motion == Motion::Full {
            now.as_millis() as u64 / 500
        } else {
            0
        };
        let expanded = CompanionSurface::choose(
            settings.enabled,
            true,
            true,
            false,
            settings.expanded && request.room,
            true,
        ) == CompanionSurface::Body;
        let pose = if expanded {
            sprite_frame_with_context(context, frame)
        } else {
            sticky_glyph_with_context(context, frame)
        };
        let mut wake_ms = match motion {
            Motion::Full => Some(500),
            Motion::Calm => Some(3_000),
            Motion::Static if self.care.enabled() => Some(5_000),
            Motion::Static => None,
        };
        for deadline in [
            self.greeting.active_deadline(now),
            self.reaction.as_ref().map(|(until, _)| *until),
        ]
        .into_iter()
        .flatten()
        {
            let delay = (deadline.saturating_sub(now).as_millis() as u64).max(10);
            wake_ms = Some(wake_ms.unwrap_or(delay).min(delay));
        }
        View {
            label: behavior_label(context.behavior),
            explanation: context_explanation(context),
            life: life_description(self.clock.state()),
            temperament: self.voice.temperament().label(),
            motion: match motion {
                Motion::Full => "Full",
                Motion::Calm => "Calm",
                Motion::Static => "Static",
            },
            pose: pose.into_owned(),
            expanded,
            reply: self.voice.last_reply(),
            reminder: reminder.map(|p| p.text()),
            wake_ms,
        }
    }
}

#[derive(Default)]
pub(crate) struct Window {
    settings: Settings,
    companion: Option<Companion>,
}

impl Window {
    fn configure(&mut self, settings: Settings) {
        self.settings = settings;
        if !settings.enabled {
            self.companion = None;
            return;
        }
        let companion = self.companion.get_or_insert_with(|| {
            let config = XdgEnvDirs
                .user_config_dir()
                .unwrap_or_default()
                .join("aether");
            Companion::new(CompanionVoice::seed_for_key(&config.to_string_lossy()))
        });
        companion.care.set_enabled(settings.care);
    }
}

#[tauri::command]
pub(crate) async fn organism_event<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: Request,
    state: tauri::State<'_, Arc<Mutex<Window>>>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    agent: tauri::State<'_, Arc<Mutex<ShellAgent>>>,
) -> Result<Option<View>, String> {
    crate::require_terminal_window(&window)?;
    if !available() {
        return Ok(None);
    }
    let sessions = sessions.inner().clone();
    let agent = agent.inner().clone();
    crate::run_bridge(state.inner().clone(), move |state| {
        if request.action == Action::Configure {
            state.configure(crate::appearance::saved_preferences().organism);
            return Ok(None);
        }
        let Some(companion) = &mut state.companion else {
            return Ok(None);
        };
        let now = companion.since.elapsed();
        let Some(owner) = &request.owner else {
            companion.pause(now);
            return Ok(None);
        };
        let last = companion
            .current
            .as_ref()
            .filter(|p| &p.owner == owner)
            .map(|p| p.sequence);
        let activity = sessions
            .lock()
            .map_err(|_| "Session unavailable.")?
            .organism_activity(owner, last);
        let Some(activity) = activity else {
            companion.pause(now);
            return Ok(None);
        };
        let pulse = agent
            .try_lock()
            .map(|agent| agent.organism_pulse(owner))
            .unwrap_or_else(|_| {
                companion
                    .current
                    .as_ref()
                    .filter(|p| &p.owner == owner)
                    .and_then(|p| p.pulse)
            });
        Ok(Some(companion.observe(
            now,
            &request,
            state.settings,
            activity,
            pulse,
        )))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(action: Action) -> Request {
        Request {
            action,
            owner: Some(Attachment {
                session: "a".repeat(32),
                epoch: 1,
                generation: 1,
            }),
            reduced: None,
            input: false,
            engaged: true,
            quiet: true,
            room: true,
        }
    }

    fn settings() -> Settings {
        Settings {
            enabled: true,
            motion: Preference::Static,
            ..Settings::default()
        }
    }

    #[test]
    fn a_fresh_profile_has_a_local_companion_when_shared_is_off_and_respects_motion() {
        let prefs: crate::terminal_preferences::Preferences = serde_json::from_str("{}").unwrap();
        assert_eq!(prefs.shared_eva, cfg!(target_os = "linux"));
        assert!(prefs.organism.enabled && prefs.organism.expanded && !prefs.organism.care);
        let json = serde_json::to_value(prefs).unwrap();
        assert_eq!(json["organism"]["enabled"], true);
        let off: Settings = serde_json::from_str(r#"{"enabled":false}"#).unwrap();
        assert_eq!(off, Settings::disabled());
        assert!(serde_json::from_str::<Settings>(r#"{"motion":"fast"}"#).is_err());
        assert!(serde_json::from_str::<Settings>(r#"{"care":1}"#).is_err());
        assert_eq!(Preference::Automatic.motion(None), Motion::Calm);
        assert_eq!(Preference::Automatic.motion(Some(true)), Motion::Calm);
        assert_eq!(Preference::Automatic.motion(Some(false)), Motion::Full);
        assert_eq!(Preference::Static.motion(Some(false)), Motion::Static);
    }
    #[test]
    fn handoff_resets_observations_and_unrelated_owners_never_inherit_reactions() {
        let mut companion = Companion::new(1);
        let mut req = request(Action::Observe);
        let mut sample = Activity {
            sequence: 4,
            running: false,
            completed: Some((CommandKind::Other, 1)),
        };
        let step = |c: &mut Companion, t, req: &Request, a| {
            c.observe(Duration::from_secs(t), req, settings(), a, None)
        };
        step(&mut companion, 0, &req, sample);
        assert!(companion.reaction.is_none());
        sample.sequence = 5;
        step(&mut companion, 1, &req, sample);
        let deadline = companion.reaction.as_ref().unwrap().0;
        step(&mut companion, 2, &req, sample);
        assert_eq!(companion.reaction.as_ref().unwrap().0, deadline);
        req.owner.as_mut().unwrap().generation += 1;
        step(&mut companion, 3, &req, sample);
        assert!(companion.reaction.is_none());
        sample.sequence = 6;
        sample.completed = None;
        assert_eq!(
            step(&mut companion, 4, &req, sample).label,
            "Outcome unknown"
        );
        sample.running = true;
        let view = step(&mut companion, 5, &req, sample);
        assert_eq!(view.label, "Watching command");
        assert!(view.wake_ms.is_none());
        assert!(companion.reaction.is_none());
        let view = companion.observe(
            Duration::from_secs(6),
            &req,
            settings(),
            Activity {
                running: false,
                ..sample
            },
            Some(AgentPulse::AskingReview),
        );
        assert_eq!(view.label, "Watching Shell Agent");
    }
    #[test]
    fn one_window_voice_has_static_and_compact_forms_and_rotates_stories_across_panes() {
        let mut companion = Companion::new(2);
        let mut req = request(Action::Story);
        let mut stories = Vec::new();
        for i in 0..4 {
            req.owner.as_mut().unwrap().session = format!("{i:032x}");
            req.room = i % 2 == 0;
            let view = companion.observe(
                Duration::from_secs(i),
                &req,
                settings(),
                Activity::default(),
                None,
            );
            assert_eq!(view.expanded, req.room);
            assert_eq!(view.pose.contains('\n'), view.expanded);
            assert!(view.wake_ms.is_none());
            assert_eq!(view.motion, "Static");
            stories.push(view.reply.unwrap());
        }
        assert_eq!(stories[0], stories[3]);
        assert_ne!(stories[0], stories[1]);
        assert_ne!(stories[1], stories[2]);
    }
    #[test]
    fn care_requires_opt_in_and_counts_focused_use_without_interrupting_a_running_command() {
        let clock = |s| Duration::from_secs(s);
        let mut req = request(Action::Observe);
        let mut companion = Companion::new(3);
        let busy = Activity {
            running: true,
            ..Activity::default()
        };
        let mut settings = settings();
        for s in (0..=2700).step_by(5) {
            let view = companion.observe(clock(s), &req, settings, Activity::default(), None);
            assert!(view.reminder.is_none());
        }
        settings.care = true;
        companion.care.set_enabled(true);
        for s in (2705..=5410).step_by(5) {
            let view = companion.observe(clock(s), &req, settings, busy, None);
            assert!(view.reminder.is_none());
        }
        req.quiet = false;
        assert!(companion
            .observe(clock(5411), &req, settings, Activity::default(), None)
            .reminder
            .is_none());
        req.quiet = true;
        assert!(companion
            .observe(clock(5412), &req, settings, Activity::default(), None)
            .reminder
            .is_some());
        assert!(companion
            .observe(clock(5413), &req, settings, Activity::default(), None)
            .reminder
            .is_none());
    }
}
