use std::{collections::BTreeMap, time::Instant};
use tauri_terminal_frame_bridge::live::CommandActivity;

#[derive(Default)]
struct CommandTimer {
    initialized: bool,
    completed: Option<u64>,
    started: Option<Instant>,
}

impl CommandTimer {
    fn observe(&mut self, activity: &CommandActivity, now: Instant) -> Option<(u64, u64)> {
        let completed = activity.newest_completed.map(|sequence| sequence.get());
        let mut finished = None;
        if self.initialized && completed != self.completed {
            // A skipped completion may include a different running command.
            // Its duration cannot be attributed to the newest completion.
            if completed == self.completed.unwrap_or(0).checked_add(1) {
                finished = self.started.take().zip(completed).map(|(start, sequence)| {
                    (
                        sequence,
                        now.saturating_duration_since(start)
                            .as_millis()
                            .min(u64::MAX as u128) as u64,
                    )
                });
            }
            self.started = activity.running.then_some(now);
        } else if activity.running {
            self.started.get_or_insert(now);
        } else {
            self.started = None;
        }
        self.completed = completed;
        self.initialized = true;
        finished
    }
}

pub(super) struct Notifications {
    timers: BTreeMap<String, CommandTimer>,
    enabled: bool,
    threshold_ms: u64,
    pub(super) window_active: bool,
    #[cfg(target_os = "linux")]
    pub(super) window_blurs: u64,
}

impl Default for Notifications {
    fn default() -> Self {
        Self {
            timers: BTreeMap::new(),
            enabled: true,
            threshold_ms: 10_000,
            window_active: true,
            #[cfg(target_os = "linux")]
            window_blurs: 0,
        }
    }
}

impl super::LocalSessions {
    pub(crate) fn configure_notifications(
        &mut self,
        enabled: bool,
        threshold_ms: u64,
    ) -> Result<(), String> {
        if !(1_000..=86_400_000).contains(&threshold_ms) {
            return Err("Notification threshold must be between 1 second and 24 hours.".into());
        }
        self.notifications.enabled = enabled;
        self.notifications.threshold_ms = threshold_ms;
        self.notifications.timers.clear();
        Ok(())
    }

    pub(crate) fn notification_window_focus(&mut self, active: bool) {
        self.notifications.window_active = active;
        #[cfg(target_os = "linux")]
        if !active {
            self.notifications.window_blurs = self.notifications.window_blurs.wrapping_add(1);
            for owned in self.registry.sessions.values_mut() {
                owned.captured_add = None;
                owned.sandbox_click = None;
            }
        }
    }

    pub(super) fn notify_completed_commands(&mut self) {
        let state = &mut self.notifications;
        state
            .timers
            .retain(|session, _| self.registry.sessions.contains_key(session));
        if !state.enabled {
            return;
        }
        let now = Instant::now();
        for (session, pane) in &self.registry.sessions {
            let Ok(activity) = pane.bridge.command_activity(pane.target.epoch) else {
                continue;
            };
            let observation = if let Some(timer) = state.timers.get_mut(session) {
                timer.observe(&activity, now)
            } else {
                state
                    .timers
                    .entry(session.clone())
                    .or_default()
                    .observe(&activity, now)
            };
            let Some((sequence, duration)) = observation else {
                continue;
            };
            let active = self.registry.reader.as_ref() == Some(session);
            if !jterm_core::notify::long_block_should_notify(
                duration,
                state.threshold_ms,
                state.window_active,
                active,
            ) {
                continue;
            }
            if let Ok(Some((command, exit))) = pane
                .bridge
                .notification_completion(pane.target.epoch, sequence)
            {
                jterm_core::notify::long_block_finished(&command, exit, duration);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tauri_terminal_frame_bridge::protocol_v4::Counter;
    fn activity(completed: u64, running: bool) -> CommandActivity {
        CommandActivity {
            alternate_screen: false,
            prompt: None,
            running,
            newest_completed: Counter::new(completed),
            newest_exit: Some(0),
        }
    }
    #[test]
    fn only_observed_running_time_of_the_exact_next_completion_is_used() {
        let now = Instant::now();
        let mut timer = CommandTimer::default();
        assert_eq!(timer.observe(&activity(4, false), now), None);
        assert_eq!(timer.observe(&activity(4, true), now), None);
        assert_eq!(
            timer.observe(&activity(5, true), now + Duration::from_secs(12)),
            Some((5, 12_000))
        );
        assert_eq!(
            timer.observe(&activity(5, true), now + Duration::from_secs(20)),
            None
        );
        assert_eq!(
            timer.observe(&activity(6, false), now + Duration::from_secs(21)),
            Some((6, 9_000))
        );
        assert_eq!(
            timer.observe(&activity(6, false), now + Duration::from_secs(30)),
            None
        );
    }
    #[test]
    fn a_missed_start_uses_only_the_observed_lower_bound_and_new_panes_have_no_timer() {
        let now = Instant::now();
        let mut timer = CommandTimer::default();
        // Attaching during an already running command starts a fresh local
        // observation, regardless of how long the shell says it has run.
        assert_eq!(timer.observe(&activity(7, true), now), None);
        assert_eq!(
            timer.observe(&activity(8, false), now + Duration::from_millis(250)),
            Some((8, 250))
        );
        let mut replacement = CommandTimer::default();
        assert_eq!(
            replacement.observe(&activity(0, false), now + Duration::from_secs(50)),
            None
        );
        assert_eq!(
            replacement.observe(&activity(1, false), now + Duration::from_secs(60)),
            None
        );
    }

    #[test]
    fn restored_and_skipped_completions_cannot_borrow_a_previous_timer() {
        let now = Instant::now();
        let mut timer = CommandTimer::default();
        assert_eq!(timer.observe(&activity(99, false), now), None);
        timer.observe(&activity(99, true), now);
        assert_eq!(
            timer.observe(&activity(102, true), now + Duration::from_secs(60)),
            None
        );
        assert_eq!(
            timer.observe(&activity(103, false), now + Duration::from_secs(62)),
            Some((103, 2_000))
        );
    }
}
