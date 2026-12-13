use std::time::{SystemTime, UNIX_EPOCH};

impl super::LocalSessions {
    pub(super) fn record_command_metadata(&mut self) -> bool {
        let mut path = None;
        let mut retry = false;
        for pane in self.registry.sessions.values_mut() {
            let Ok(records) = pane
                .bridge
                .command_history_completions(pane.target.epoch, pane.history_recorded)
            else {
                continue;
            };
            if records.is_empty() {
                continue;
            }
            let target = match path.as_ref() {
                Some(path) => path,
                None => match crate::command_history::history_path() {
                    Ok(resolved) => path.insert(resolved),
                    Err(error) => {
                        self.command_history_warning = Some(error);
                        return false;
                    }
                },
            };
            if records
                .first()
                .is_some_and(|record| record.sequence > pane.history_recorded.saturating_add(1))
            {
                self.command_history_warning = Some("Some commands completed faster than the retained completion window. Older command metadata is unavailable.".into());
            }
            for record in records {
                let completed = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .ok()
                    .map(|time| time.as_millis().min(u64::MAX as u128) as u64);
                match jterm_core::command_history::enqueue(
                    target,
                    10_000,
                    &record.command,
                    record.cwd.as_deref(),
                    record.exit,
                    completed,
                ) {
                    Ok(()) => pane.history_recorded = record.sequence,
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        self.command_history_warning =
                            Some("Command history writer is busy. Retrying metadata save.".into());
                        retry = true;
                        break;
                    }
                    Err(error) => {
                        pane.history_recorded = record.sequence;
                        self.command_history_warning =
                            Some(format!("Command metadata could not be saved: {error}"));
                    }
                }
            }
        }
        retry
    }

    pub(crate) fn command_history_warning(&self) -> Option<String> {
        self.command_history_warning.clone()
    }
}
