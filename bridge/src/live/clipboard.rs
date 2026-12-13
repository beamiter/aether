//! Host-authorized OSC 52 clipboard read/write access for `LiveBridge`.
use super::LiveBridge;
use crate::semantic::Attachment;
use jterm_headless_session_spike::Session;

impl LiveBridge {
    pub fn configure_clipboard_write(&mut self, allowed: bool, filter: fn(char) -> bool) {
        self.configure_clipboard_access(allowed, None, filter);
    }

    pub fn configure_clipboard_access(
        &mut self,
        write_allowed: bool,
        read_authorization: Option<std::sync::Arc<std::sync::atomic::AtomicBool>>,
        filter: fn(char) -> bool,
    ) {
        let same_read = match (&self.clipboard_read_authorization, &read_authorization) {
            (None, None) => true,
            (Some(a), Some(b)) => std::sync::Arc::ptr_eq(a, b),
            _ => false,
        };
        if self.clipboard_filter.is_none() || self.clipboard_allowed != write_allowed || !same_read
        {
            if let Some(session) = self.session.as_mut() {
                session.set_remote_clipboard_access(
                    read_authorization.clone(),
                    write_allowed,
                    filter,
                );
            }
        }
        self.clipboard_filter = Some(filter);
        self.clipboard_allowed = write_allowed;
        self.clipboard_read_authorization = read_authorization;
    }

    pub fn retire_clipboard_write(&mut self) {
        if let Some(authorization) = self.clipboard_read_authorization.take() {
            authorization.store(false, std::sync::atomic::Ordering::Release);
        }
        if let (Some(session), Some(filter)) = (self.session.as_mut(), self.clipboard_filter) {
            session.set_remote_clipboard_access(None, false, filter);
        }
        self.clipboard_allowed = false;
    }

    pub fn take_clipboard_read(
        &mut self,
        owner: &Attachment,
    ) -> Result<Option<jterm_engine::clipboard::ReadQuery>, String> {
        self.validate_input(owner)?;
        Ok(self
            .session
            .as_mut()
            .and_then(Session::take_remote_clipboard_query))
    }

    pub fn clipboard_read_is_current(
        &self,
        owner: &Attachment,
        query: &jterm_engine::clipboard::ReadQuery,
    ) -> bool {
        self.validate_input(owner).is_ok()
            && self.session.as_ref().is_some_and(|session| {
                session.terminal().remote_clipboard_read_generation() == query.generation()
            })
    }

    pub fn reply_clipboard_read(
        &mut self,
        owner: &Attachment,
        query: &jterm_engine::clipboard::ReadQuery,
        text: Option<&str>,
    ) -> Result<bool, String> {
        self.validate_input(owner)?;
        self.session
            .as_mut()
            .ok_or("session unavailable")?
            .reply_remote_clipboard_query(query, text)
    }

    pub fn take_clipboard_write(&mut self, owner: &Attachment) -> Result<Option<String>, String> {
        self.validate_input(owner)?;
        Ok(self
            .session
            .as_mut()
            .and_then(Session::take_remote_clipboard_write))
    }
}
