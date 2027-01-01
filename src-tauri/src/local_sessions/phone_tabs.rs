//! Hand the request to Aether's normal tab activation. Only the main WebView
//! can park the active view and install its replacement. No window focus,
//! desktop key event or terminal input is used to request the tab.
use super::{
    AgentCli, AttachedView, Attachment, Channel, LocalSessions, Mutex, TabActivation, TabOrigin,
    Weak,
};
use crate::terminal_remote::{wire::Start, Job, Reply};

#[derive(serde::Serialize)]
pub(crate) struct Intent {
    id: String,
    epoch: u32,
    start: Start,
}

#[derive(Default)]
pub(super) struct PhoneTabs {
    channel: Option<Channel<Intent>>,
    pending: Option<(String, Job)>,
}

impl PhoneTabs {
    pub(super) fn offer(&mut self, job: Job, epoch: u32) {
        let Some(channel) = &self.channel else {
            return job.reject(Reply::Unavailable);
        };
        let Some((_, start)) = job.tab() else {
            return job.reject(Reply::Invalid);
        };
        let id = uuid::Uuid::new_v4().simple().to_string();
        if channel
            .send(Intent {
                id: id.clone(),
                epoch,
                start,
            })
            .is_err()
        {
            return job.reject(Reply::Busy);
        }
        // Exactly one request per connection. A delayed or retired renderer
        // cannot claim a later request with the previous id.
        if let Some((_, old)) = self.pending.replace((id, job)) {
            old.reject(Reply::Gone);
        }
    }

    fn take(&mut self, id: &str) -> Option<Job> {
        self.pending
            .take_if(|(pending, _)| pending == id)
            .map(|(_, job)| job)
    }

    pub(super) fn clear(&mut self) {
        self.channel = None;
        if let Some((_, job)) = self.pending.take() {
            job.reject(Reply::Gone);
        }
    }
}

impl LocalSessions {
    pub(crate) fn watch_phone_tabs(&mut self, stream: Channel<Intent>) {
        self.phone_tabs.clear();
        self.phone_tabs.channel = Some(stream);
    }

    pub(crate) fn decline_phone_tab(&mut self, id: &str, unavailable: bool) {
        if let Some(job) = self.phone_tabs.take(id) {
            job.reject(if unavailable {
                Reply::Unavailable
            } else {
                Reply::Busy
            });
        }
    }

    pub(crate) fn activate_phone_tab(
        &mut self,
        id: &str,
        owner: &Attachment,
        mut options: TabActivation,
        shared: Weak<Mutex<Self>>,
    ) -> Result<AttachedView, String> {
        let job = self
            .phone_tabs
            .take(id)
            .ok_or("This tab request is no longer active.")?;
        let mut result = None;
        job.open_tab(|pane, start| {
            // pending_tab is the previous activation receipt, not a lock.
            // A new launch must present the exact current reader, never
            // the retired source of that earlier activation.
            if self.registry.reader.as_ref() != Some(&owner.session)
                || !options.preserve_input
                || options.agent_cli.is_some()
                || options.remote_host.is_some()
                || options.directory.is_some()
                || options.initial_directory_grant
                || options.integrated != start.integrated()
            {
                return Err(Reply::Busy);
            }
            let source = self
                .registry
                .sessions
                .values()
                .find(|s| s.phone.id() == Some(pane))
                .ok_or(Reply::Gone)?;
            let target = source
                .bridge
                .attachment(source.target.epoch)
                .map_err(|_| Reply::Gone)?;
            if source.remote_shell
                || !source.bridge.phone_writable(&target)
                || (self.registry.reader.as_ref() != Some(&target.session) && !source.parked_input)
            {
                return Err(Reply::ReadOnly);
            }
            if matches!(start, Start::Codex | Start::Agy) {
                if !source
                    .bridge
                    .matches_live_child(super::agent_cli::local_foreground)
                {
                    return Err(Reply::ReadOnly);
                }
                options.agent_cli = Some(if start == Start::Codex {
                    AgentCli::Codex
                } else {
                    AgentCli::Agy
                });
            }
            // Pin the original child, including when another tab in this
            // window currently owns the desktop reader.
            let folder = source
                .bridge
                .pin_shell_directory(&target)
                .map_err(|_| Reply::Gone)?;
            let view = self
                .activate_tab_inner(Some(owner), None, options, shared, TabOrigin::Phone(folder))
                .map_err(|_| Reply::Unavailable)?;
            let receipt = self
                .registry
                .sessions
                .get(&view.view.owner.session)
                .and_then(|s| s.phone.id())
                .map(str::to_owned);
            result = Some(view);
            receipt.ok_or(Reply::Unconfirmed)
        });
        result.ok_or_else(|| {
            "Could not open the requested phone tab. Check the original session.".into()
        })
    }
}
