use std::time::{Duration, Instant};

const RESET_WAIT: Duration = Duration::from_secs(5);

#[derive(Default)]
pub(super) struct Conversation {
    id: Option<String>,
    reset: Option<Reset>,
}

enum Reset {
    Waiting(Instant),
    Inspecting(Instant),
    Unconfirmed,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum Status {
    Ignored,
    Current,
    Replaced,
}

impl Conversation {
    pub(super) fn id(&self) -> Option<&str> {
        self.id.as_deref()
    }

    pub(super) fn reset_pending(&self) -> bool {
        self.reset.is_some()
    }

    pub(super) fn can_reset(&self) -> bool {
        self.id.is_some() && !self.reset_pending()
    }

    pub(super) fn begin_reset(&mut self, now: Instant) -> Result<(), &'static str> {
        if !self.can_reset() {
            return Err("Wait for Eva to confirm the conversation before resetting it.");
        }
        self.reset = Some(Reset::Waiting(now + RESET_WAIT));
        Ok(())
    }

    pub(super) fn deadline(&self) -> Option<Instant> {
        match self.reset {
            Some(Reset::Waiting(deadline) | Reset::Inspecting(deadline)) => Some(deadline),
            _ => None,
        }
    }

    /// A lost confirmation can be recovered with a single read-only query.
    /// A second mutation could be confused with the original acknowledgement.
    pub(super) fn inspect_if_due(&mut self, now: Instant) -> bool {
        match self.reset {
            Some(Reset::Waiting(deadline)) if now >= deadline => {
                self.reset = Some(Reset::Inspecting(now + RESET_WAIT));
                true
            }
            Some(Reset::Inspecting(deadline)) if now >= deadline => {
                self.reset = Some(Reset::Unconfirmed);
                false
            }
            _ => false,
        }
    }

    pub(super) fn reset_status(&self) -> Option<&'static str> {
        self.reset.as_ref().map(|reset| match reset {
            Reset::Waiting(_) => "Starting a new conversation…",
            Reset::Inspecting(_) => "Checking the new conversation…",
            Reset::Unconfirmed => {
                "Eva could not confirm the reset. Reconnect before starting a new conversation."
            }
        })
    }

    pub(super) fn observe(&mut self, id: String, has_turn: bool) -> Status {
        let changed = self.id.as_ref().is_some_and(|known| known != &id);
        if self.reset_pending() {
            // The coordinator confirms New/Clear with a fresh id and no turn.
            // Replies for a preceding turn can still be queued on this scope.
            if !changed || has_turn {
                return Status::Ignored;
            }
            self.reset = None;
            self.id = Some(id);
            return Status::Current;
        }
        self.id = Some(id);
        if changed {
            Status::Replaced
        } else {
            Status::Current
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn send_stays_blocked_until_the_new_id_is_confirmed_without_a_turn() {
        let mut conversation = Conversation::default();
        let now = Instant::now();
        assert!(conversation.begin_reset(now).is_err());
        assert_eq!(conversation.observe("old".into(), false), Status::Current);
        conversation.begin_reset(now).unwrap();
        assert!(conversation.reset_pending());
        assert!(conversation.begin_reset(now).is_err());
        assert_eq!(conversation.observe("old".into(), false), Status::Ignored);
        assert_eq!(conversation.observe("old".into(), true), Status::Ignored);
        assert_eq!(conversation.observe("new".into(), true), Status::Ignored);
        assert_eq!(conversation.id(), Some("old"));
        assert_eq!(conversation.observe("new".into(), false), Status::Current);
        assert!(!conversation.reset_pending());
        assert_eq!(conversation.id(), Some("new"));
        assert_eq!(conversation.observe("new".into(), true), Status::Current);
    }

    #[test]
    fn replacement_and_scope_switch_do_not_adopt_the_old_reset() {
        let mut conversation = Conversation::default();
        conversation.observe("old".into(), false);
        assert_eq!(
            conversation.observe("external".into(), false),
            Status::Replaced
        );
        conversation.begin_reset(Instant::now()).unwrap();
        assert!(conversation.reset_pending());
        conversation = Conversation::default();
        assert_eq!(conversation.id(), None);
        assert!(!conversation.reset_pending());
        assert_eq!(
            conversation.observe("different_scope".into(), false),
            Status::Current
        );
    }

    #[test]
    fn missing_confirmation_queries_once_and_never_reopens_the_old_id() {
        let mut conversation = Conversation::default();
        conversation.observe("old".into(), false);
        let now = Instant::now();
        conversation.begin_reset(now).unwrap();
        assert!(!conversation.inspect_if_due(now));
        assert!(conversation.inspect_if_due(now + RESET_WAIT));
        assert!(!conversation.inspect_if_due(now + RESET_WAIT));
        assert_eq!(conversation.observe("old".into(), false), Status::Ignored);
        assert!(!conversation.inspect_if_due(now + RESET_WAIT * 2));
        assert!(conversation.reset_pending());
        assert!(conversation
            .reset_status()
            .unwrap()
            .contains("could not confirm"));
        assert_eq!(conversation.deadline(), None);
        assert!(!conversation.inspect_if_due(now + RESET_WAIT * 3));
        assert_eq!(conversation.observe("old".into(), false), Status::Ignored);
        assert_eq!(conversation.observe("new".into(), false), Status::Current);
        assert!(!conversation.reset_pending());
    }

    #[test]
    fn an_inspected_new_id_releases_send_after_a_lost_confirmation() {
        let mut conversation = Conversation::default();
        conversation.observe("old".into(), false);
        let now = Instant::now();
        conversation.begin_reset(now).unwrap();
        assert!(conversation.inspect_if_due(now + RESET_WAIT));
        assert_eq!(
            conversation.observe("renewed".into(), false),
            Status::Current
        );
        assert!(!conversation.reset_pending());
        assert_eq!(conversation.deadline(), None);
        assert!(!conversation.inspect_if_due(now + RESET_WAIT * 2));
    }
}
