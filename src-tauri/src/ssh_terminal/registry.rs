//! Window registry with independent, bounded SSH actors. No registry lock is
//! held while an actor connects, polls, acknowledges or mutates a remote PTY.
use super::*;
pub(crate) mod close_batch;
mod reload_snapshot;
use std::{
    collections::BTreeMap,
    sync::atomic::{AtomicBool, Ordering},
};

const MAX_VIEWS: usize = 8;

#[derive(Default)]
pub(crate) struct SshTerminal {
    views: BTreeMap<String, Entry>,
    legacy: Option<String>,
    activation: Option<(String, u64)>,
    serial: u64,
    reload_scope: Option<reload_snapshot::Scope>,
    reload_sequence: u64,
    close_batch_scope: Option<close_batch::Grant>,
    close_batch_committing: bool,
    close_batch_sequence: u64,
}
struct Entry {
    actor: Arc<Mutex<SessionActor>>,
    input: Arc<AtomicBool>,
    forgotten: Arc<AtomicBool>,
    summary: Summary,
    opening: bool,
    closing: bool,
    error: Option<String>,
    resize: Option<super::observe::ResizeAdmission>,
    identity_pending: usize,
}
#[derive(Clone, Default)]
struct Summary {
    operation_revision: u64,
    destination: Option<String>,
    instance: Option<String>,
    catalog_id: Option<String>,
    owner: Option<Attachment>,
    detached: bool,
    read_only: bool,
    input_uncertain: bool,
    input_ready: bool,
    pending_ticket: Option<String>,
    reload_metadata: bool,
}
impl Summary {
    fn capture(actor: &SessionActor) -> Self {
        let session = actor.session.as_ref();
        Self {
            operation_revision: actor.operation_revision,
            instance: session.and_then(|session| session.instance.clone()),
            destination: session.map(|session| session.endpoint.destination().to_owned()),
            catalog_id: session.and_then(|session| session.saved_id.clone()),
            owner: session.map(|session| session.owner.clone()),
            detached: session.is_some_and(|session| session.detached),
            read_only: session.is_none_or(|session| session.read_only),
            input_uncertain: session.is_some_and(|session| session.input_uncertain),
            input_ready: session.is_some_and(RemoteSession::input_allowed)
                && actor.pending_reload.is_none(),
            pending_ticket: actor
                .pending_reload
                .as_ref()
                .map(|pending| pending.ticket.clone()),
            reload_metadata: actor.retained_reload.is_some() || actor.pending_reload.is_some(),
        }
    }
}
struct Plan {
    id: String,
    actor: Arc<Mutex<SessionActor>>,
    input: Arc<AtomicBool>,
    forgotten: Arc<AtomicBool>,
    operation: Operation,
    wrapped: bool,
    activation: Option<u64>,
    opening: bool,
    closing: bool,
    had_session: bool,
    annotate: bool,
    reload_capture: Option<reload_snapshot::Scope>,
    changes_identity: bool,
}
enum Operation {
    Close(Attachment, bool),
    CloseWork(Attachment),
    Legacy(Action),
    Suspend(Attachment),
    Reactivate(Attachment),
}

impl SshTerminal {
    pub(super) fn resize_lease(
        &mut self,
        view: &str,
        owner: &Attachment,
        layout: u32,
        sequence: u32,
    ) -> Result<(super::observe::Lease, Arc<AtomicBool>), String> {
        let lease = self.observation_lease(view, owner)?;
        let entry = self.views.get_mut(view).unwrap();
        if let Some(previous) = &entry.resize {
            if previous.owner == *owner
                && (layout, sequence) <= (previous.layout, previous.sequence)
            {
                return Err("Stale SSH pane geometry.".into());
            }
            previous.current.store(false, Ordering::Release);
        }
        let current = Arc::new(AtomicBool::new(true));
        entry.resize = Some(super::observe::ResizeAdmission {
            owner: owner.clone(),
            layout,
            sequence,
            current: current.clone(),
        });
        Ok((lease, current))
    }
    pub(super) fn observation_lease(
        &self,
        view: &str,
        owner: &Attachment,
    ) -> Result<super::observe::Lease, String> {
        let entry = self.views.get(view).ok_or("SSH pane is no longer open.")?;
        if entry.opening
            || entry.closing
            || entry.summary.owner.as_ref() != Some(owner)
            || entry.summary.detached
            || entry.summary.pending_ticket.is_some()
        {
            return Err("SSH pane attachment changed before observation.".into());
        }
        Ok(super::observe::Lease {
            actor: entry.actor.clone(),
            forgotten: entry.forgotten.clone(),
        })
    }
    pub(super) fn validate_observation_lease(
        &self,
        view: &str,
        owner: &Attachment,
        lease: &super::observe::Lease,
    ) -> Result<(), String> {
        let current = self.observation_lease(view, owner)?;
        if !Arc::ptr_eq(&current.actor, &lease.actor) || lease.forgotten.load(Ordering::Acquire) {
            return Err("SSH pane was retired during observation.".into());
        }
        Ok(())
    }

    pub(crate) fn directory_lease(
        &self,
        owner: &Attachment,
    ) -> Result<super::directory::Lease, String> {
        let (view, activation) = self
            .activation
            .as_ref()
            .ok_or("Select an active SSH terminal to follow its directory.")?;
        let entry = self
            .views
            .get(view)
            .filter(|entry| {
                !entry.opening
                    && !entry.closing
                    && entry.summary.owner.as_ref() == Some(owner)
                    && !entry.forgotten.load(Ordering::Acquire)
            })
            .ok_or("The active SSH directory attachment changed.")?;
        Ok(super::directory::Lease {
            actor: entry.actor.clone(),
            forgotten: entry.forgotten.clone(),
            view: view.clone(),
            activation: *activation,
            owner: owner.clone(),
        })
    }
    pub(crate) fn validate_directory_lease(
        &self,
        lease: &super::directory::Lease,
    ) -> Result<(), String> {
        let current = self.directory_lease(&lease.owner)?;
        if current.view != lease.view
            || current.activation != lease.activation
            || !Arc::ptr_eq(&current.actor, &lease.actor)
        {
            return Err("The active SSH directory view changed.".into());
        }
        Ok(())
    }
    // The input flag can become true again when the user returns to the
    // original tab. An image read belongs to just one activation.
    pub(crate) fn image_lease(&self, view: &str) -> Result<(u64, super::clipboard::Lease), String> {
        let (_, activation) = self
            .activation
            .as_ref()
            .filter(|(id, _)| id == view)
            .ok_or("SSH image paste view changed")?;
        Ok((*activation, self.clipboard_lease(view)?))
    }

    pub(crate) fn clipboard_lease(&self, view: &str) -> Result<super::clipboard::Lease, String> {
        let entry = self
            .views
            .get(view)
            .ok_or("SSH clipboard view is no longer open.")?;
        if entry.closing || entry.opening {
            return Err("SSH clipboard view is changing.".into());
        }
        Ok(super::clipboard::Lease {
            actor: entry.actor.clone(),
            input: entry.input.clone(),
            forgotten: entry.forgotten.clone(),
        })
    }

    fn reserve(
        &mut self,
        destination: Option<String>,
        catalog_id: Option<String>,
    ) -> Result<String, String> {
        if self.views.len() >= MAX_VIEWS {
            return Err("At most eight SSH terminal views may be open in this window.".into());
        }
        let id = uuid::Uuid::new_v4().simple().to_string();
        self.views.insert(
            id.clone(),
            Entry {
                actor: Arc::new(Mutex::new(SessionActor::default())),
                input: Arc::new(AtomicBool::new(false)),
                forgotten: Arc::new(AtomicBool::new(false)),
                summary: Summary {
                    destination,
                    catalog_id,
                    ..Summary::default()
                },
                opening: false,
                closing: false,
                error: None,
                resize: None,
                identity_pending: 0,
            },
        );
        if self.legacy.is_none() {
            self.legacy = Some(id.clone());
        }
        Ok(id)
    }
    fn select_activation(&mut self, id: &str) -> u64 {
        self.serial = self
            .serial
            .checked_add(1)
            .expect("SSH view activation counter exhausted");
        for entry in self.views.values() {
            entry.input.store(false, Ordering::Release);
            if let Some(resize) = &entry.resize {
                resize.current.store(false, Ordering::Release);
            }
        }
        self.activation = Some((id.to_owned(), self.serial));
        self.legacy = Some(id.to_owned());
        self.serial
    }
    fn select_owner(&self, owner: &Attachment) -> Result<String, String> {
        let mut matches =
            self.views.iter().filter(|(_, entry)| {
                entry.summary.owner.as_ref().is_some_and(|known| {
                    known.session == owner.session && known.epoch == owner.epoch
                })
            });
        let first = matches
            .next()
            .ok_or("The SSH terminal attachment is no longer in this window.")?;
        if matches.next().is_some() {
            return Err("Choose an explicit SSH view for this attachment.".into());
        }
        Ok(first.0.clone())
    }
    fn legacy_id(&self) -> Result<String, String> {
        self.legacy
            .clone()
            .ok_or_else(|| "No SSH terminal is connected.".into())
    }
    fn prepare(&mut self, action: Action) -> Result<Plan, String> {
        let (id, operation, wrapped, activate, opening, closing, annotate) = match action {
            Action::OpenView {
                destination,
                activate,
            } => {
                endpoint(&destination)?;
                (
                    self.reserve(Some(destination.clone()), None)?,
                    Operation::Legacy(Action::Open { destination }),
                    true,
                    activate,
                    true,
                    false,
                    true,
                )
            }
            Action::RestoreView { id, activate } => {
                if !valid_identity(&id) {
                    return Err("Invalid saved SSH session identity.".into());
                }
                let view = self
                    .views
                    .iter()
                    .find(|(_, entry)| entry.summary.catalog_id.as_ref() == Some(&id))
                    .map(|(id, _)| id.clone());
                let view = match view {
                    Some(view) => view,
                    None => self.reserve(None, Some(id.clone()))?,
                };
                (
                    view,
                    Operation::Legacy(Action::RestoreSaved { id }),
                    true,
                    activate,
                    true,
                    false,
                    true,
                )
            }
            Action::View { view_id, action } => {
                let (operation, activate, annotate) = match action {
                    ViewAction::Suspend { owner } => (Operation::Suspend(owner), false, false),
                    ViewAction::Reactivate { owner } => (Operation::Reactivate(owner), true, true),
                    ViewAction::Attach => (Operation::Legacy(Action::Attach), true, true),
                    ViewAction::PrepareReload { owner, view } => (
                        Operation::Legacy(Action::PrepareReload { owner, view }),
                        false,
                        true,
                    ),
                    ViewAction::ClaimReload { ticket } => (
                        Operation::Legacy(Action::ClaimReload { ticket }),
                        true,
                        true,
                    ),
                    ViewAction::RecoverReloadLayout => {
                        (Operation::Legacy(Action::RecoverReloadLayout), false, true)
                    }
                    ViewAction::Request { command } => {
                        (Operation::Legacy(Action::Request { command }), false, false)
                    }
                };
                (view_id, operation, true, activate, false, false, annotate)
            }
            Action::CloseAttached { owner, confirmed } => (
                self.select_owner(&owner)?,
                Operation::Close(owner, confirmed),
                true,
                false,
                false,
                confirmed,
                false,
            ),
            Action::CloseWorkView { view_id, owner } => (
                view_id,
                Operation::CloseWork(owner),
                false,
                false,
                false,
                false,
                false,
            ),
            Action::CloseView {
                view_id,
                owner,
                confirmed,
            } => {
                let entry = self
                    .views
                    .get(&view_id)
                    .ok_or("The SSH view is no longer open.")?;
                if entry.opening || entry.closing {
                    return Err("Wait for the SSH view operation to finish.".into());
                }
                if entry.summary.owner.as_ref() != owner.as_ref() {
                    return Err("The SSH view attachment changed before close.".into());
                }
                let owner = match owner {
                    Some(owner) => owner,
                    None => {
                        self.remove(&view_id);
                        return Err("The unconfirmed SSH view was discarded. Its remote open outcome remains unconfirmed.".into());
                    }
                };
                (
                    view_id,
                    Operation::Close(owner, confirmed),
                    true,
                    false,
                    false,
                    confirmed,
                    false,
                )
            }
            Action::Open { destination } => {
                endpoint(&destination)?;
                if self
                    .legacy
                    .as_ref()
                    .and_then(|id| self.views.get(id))
                    .is_some_and(|entry| entry.summary.owner.is_some())
                {
                    return Err("Close the existing SSH terminal first.".into());
                }
                let id = match self.legacy.clone() {
                    Some(id) => id,
                    None => self.reserve(Some(destination.clone()), None)?,
                };
                (
                    id,
                    Operation::Legacy(Action::Open { destination }),
                    false,
                    true,
                    true,
                    false,
                    true,
                )
            }
            Action::RestoreSaved { id } => {
                if self
                    .legacy
                    .as_ref()
                    .and_then(|view| self.views.get(view))
                    .is_some_and(|entry| {
                        entry.summary.owner.is_some()
                            && !entry.summary.detached
                            && entry.summary.catalog_id.as_deref() != Some(id.as_str())
                    })
                {
                    return Err("Detach the current SSH terminal first.".into());
                }
                let view = match self.legacy.clone() {
                    Some(view) => view,
                    None => self.reserve(None, Some(id.clone()))?,
                };
                (
                    view,
                    Operation::Legacy(Action::RestoreSaved { id }),
                    false,
                    true,
                    true,
                    false,
                    true,
                )
            }
            Action::PrepareReload { owner, view } => (
                self.select_owner(&owner)?,
                Operation::Legacy(Action::PrepareReload { owner, view }),
                false,
                false,
                false,
                false,
                true,
            ),
            Action::ClaimReload { ticket } => {
                let id = self
                    .views
                    .iter()
                    .find(|(_, entry)| entry.summary.pending_ticket.as_ref() == Some(&ticket))
                    .map(|(id, _)| id.clone())
                    .or_else(|| self.legacy.clone())
                    .ok_or("No SSH reload handoff is available.")?;
                (
                    id,
                    Operation::Legacy(Action::ClaimReload { ticket }),
                    false,
                    true,
                    false,
                    false,
                    true,
                )
            }
            Action::RecoverReloadLayout => {
                let id = self
                    .reload_scope
                    .as_ref()
                    .map(|scope| scope.active.clone())
                    .filter(|id| self.views.contains_key(id))
                    .or_else(|| {
                        self.views
                            .iter()
                            .find(|(_, entry)| entry.summary.reload_metadata)
                            .map(|(id, _)| id.clone())
                    })
                    .or_else(|| self.legacy.clone())
                    .ok_or("No SSH reload handoff is available.")?;
                (
                    id,
                    Operation::Legacy(Action::RecoverReloadLayout),
                    false,
                    false,
                    false,
                    false,
                    true,
                )
            }
            Action::Attach => (
                self.legacy_id()?,
                Operation::Legacy(Action::Attach),
                false,
                true,
                false,
                false,
                true,
            ),
            Action::Request { command } => {
                let owner = command_owner(&command)
                    .ok_or("Use the SSH terminal's explicit open or attach action.")?;
                let id = self.select_owner(owner)?;
                let closing = false;
                (
                    id,
                    Operation::Legacy(Action::Request { command }),
                    false,
                    false,
                    false,
                    closing,
                    false,
                )
            }
            Action::ResizeView { .. }
            | Action::ObserveView { .. }
            | Action::ListSaved
            | Action::ForgetSaved { .. }
            | Action::ListViews => {
                unreachable!("catalog and discovery do not select actors")
            }
        };
        let entry = self
            .views
            .get(&id)
            .ok_or("The SSH view is no longer open.")?;
        if entry.opening || entry.closing {
            return Err("Wait for the SSH view operation to finish.".into());
        }
        if let Operation::Suspend(owner) | Operation::Reactivate(owner) = &operation {
            if entry.summary.owner.as_ref() != Some(owner) {
                return Err("The SSH view attachment changed.".into());
            }
        }
        if matches!(&operation, Operation::Legacy(Action::PrepareReload { .. }))
            && !entry.input.load(Ordering::Acquire)
        {
            return Err("Only the active SSH writer can replace its document.".into());
        }
        let reload_capture =
            if let Operation::Legacy(Action::PrepareReload { owner, view }) = &operation {
                self.prepare_reload_scope(&id, owner, view)?
            } else {
                None
            };
        let changes_identity = matches!(
            &operation,
            Operation::Close(..)
                | Operation::Reactivate(_)
                | Operation::Legacy(
                    Action::Attach
                        | Action::Open { .. }
                        | Action::RestoreSaved { .. }
                        | Action::PrepareReload { .. }
                        | Action::ClaimReload { .. }
                        | Action::Request {
                            command: Command::Recover { .. }
                                | Command::RecoverPacked { .. }
                                | Command::Detach { .. }
                                | Command::Close { .. }
                        }
                )
        );
        let activation = activate.then(|| self.select_activation(&id));
        let entry = self.views.get_mut(&id).unwrap();
        if matches!(
            operation,
            Operation::Suspend(_) | Operation::Legacy(Action::PrepareReload { .. })
        ) || closing
        {
            if let Some(resize) = &entry.resize {
                resize.current.store(false, Ordering::Release);
            }
        }
        if matches!(operation, Operation::Suspend(_)) || closing {
            entry.input.store(false, Ordering::Release);
            if self
                .activation
                .as_ref()
                .is_some_and(|(active, _)| active == &id)
            {
                self.activation = None;
            }
        }
        if changes_identity {
            entry.identity_pending = entry.identity_pending.saturating_add(1);
        }
        entry.opening = opening;
        entry.closing = closing;
        Ok(Plan {
            id,
            actor: entry.actor.clone(),
            input: entry.input.clone(),
            forgotten: entry.forgotten.clone(),
            operation,
            wrapped,
            activation,
            opening,
            closing,
            had_session: entry.summary.owner.is_some(),
            annotate,
            reload_capture,
            changes_identity,
        })
    }
    fn remove(&mut self, id: &str) {
        if let Some(entry) = self.views.remove(id) {
            entry.input.store(false, Ordering::Release);
            if let Some(resize) = &entry.resize {
                resize.current.store(false, Ordering::Release);
            }
        }
        if self.legacy.as_deref() == Some(id) {
            self.legacy = None;
        }
        if self
            .activation
            .as_ref()
            .is_some_and(|(active, _)| active == id)
        {
            self.activation = None;
        }
    }
    fn finish(
        &mut self,
        plan: &Plan,
        mut summary: Summary,
        error: Option<String>,
    ) -> (bool, Option<String>) {
        let Some(entry) = self.views.get_mut(&plan.id) else {
            return (false, None);
        };
        if plan.changes_identity {
            entry.identity_pending = entry.identity_pending.saturating_sub(1);
        }
        // Completion callbacks can reach the window registry out of actor
        // execution order. Control admission flags still belong to this plan,
        // but an older completion must never replace newer owner metadata.
        if plan.opening {
            entry.opening = false;
        }
        if plan.closing {
            entry.closing = false;
        }
        let fresh = summary.operation_revision >= entry.summary.operation_revision;
        let same_owner = summary.owner == entry.summary.owner;
        let has_owner = summary.owner.is_some();
        if fresh {
            if plan.forgotten.load(Ordering::Acquire) {
                summary.catalog_id = None;
            }
            if summary.destination.is_none() {
                summary.destination = entry.summary.destination.clone();
            }
            if !plan.had_session
                && summary.owner.is_none()
                && summary.catalog_id.is_none()
                && !plan.forgotten.load(Ordering::Acquire)
            {
                summary.catalog_id = entry.summary.catalog_id.clone();
            }
            entry.summary = summary;
            entry.error = error.clone();
        }
        if error.is_none()
            && has_owner
            && (fresh || same_owner)
            && plan
                .activation
                .is_some_and(|serial| self.activation.as_ref() == Some(&(plan.id.clone(), serial)))
        {
            entry.input.store(true, Ordering::Release);
        }
        let active = entry.input.load(Ordering::Acquire);
        let catalog = entry.summary.catalog_id.clone();
        let ended = fresh && plan.had_session && entry.summary.owner.is_none();
        let failed_legacy_open =
            fresh && plan.opening && !plan.wrapped && entry.summary.owner.is_none();
        if ended || failed_legacy_open {
            self.remove(&plan.id);
        }
        (active, catalog)
    }
    fn list(&self) -> Value {
        Value::Array(self.views.iter().map(|(id,entry)|json!({
            "view_id":id,
            "destination":entry.summary.destination,
            "catalog_id":entry.summary.catalog_id,
            "active":entry.input.load(Ordering::Acquire),
            "read_only":entry.summary.read_only,
            "detached":entry.summary.detached,
            "input_uncertain":entry.summary.input_uncertain,
            "input_allowed":entry.summary.input_ready&&entry.input.load(Ordering::Acquire),
            "reload_pending":entry.summary.pending_ticket.is_some(),
            "opening":entry.opening,
            "closing":entry.closing,
            "connected":entry.summary.owner.is_some(),
            "error":entry.error,
        })).collect())
    }
    fn discard_empty(&mut self, id: &str) -> Result<Response, String> {
        let entry = self
            .views
            .get(id)
            .ok_or("The SSH view is no longer open.")?;
        if entry.opening || entry.closing || entry.summary.owner.is_some() {
            return Err("Close a live SSH view with its exact attachment.".into());
        }
        self.remove(id);
        Ok(Response::Viewed {
            view_id: id.into(),
            active: false,
            catalog_id: None,
            destination: None,
            response: Some(Box::new(Response::Json(
                json!({"cleanup_pending":true,"unconfirmed_view_discarded":true}),
            ))),
            error: None,
        })
    }
    fn forget(&mut self, id: &str) {
        for entry in self.views.values_mut() {
            if entry.summary.catalog_id.as_deref() == Some(id) {
                entry.summary.catalog_id = None;
                entry.forgotten.store(true, Ordering::Release);
            }
        }
    }
}

fn command_owner(command: &Command) -> Option<&Attachment> {
    match command {
        Command::HistoryProjected { owner, .. }
        | Command::SearchHistory { owner, .. }
        | Command::HistoryCopy { owner, .. }
        | Command::Recover { owner }
        | Command::RecoverPacked { owner }
        | Command::Detach { owner }
        | Command::Poll { owner }
        | Command::PollWithStatus { owner, .. }
        | Command::PollPacked { owner, .. }
        | Command::Ack { owner, .. }
        | Command::AckPacked { owner, .. }
        | Command::Status { owner }
        | Command::History { owner, .. }
        | Command::Write { owner, .. }
        | Command::Mouse { owner, .. }
        | Command::Focus { owner, .. }
        | Command::Key { owner, .. }
        | Command::KeyEvent { owner, .. }
        | Command::Text { owner, .. }
        | Command::Paste { owner, .. }
        | Command::Resize { owner, .. }
        | Command::Close { owner }
        | Command::EnableKeyboardEvents { owner } => Some(owner),
        _ => None,
    }
}
fn exact_session<'a>(
    actor: &'a mut SessionActor,
    owner: &Attachment,
) -> Result<&'a mut RemoteSession, String> {
    let session = actor
        .session
        .as_mut()
        .ok_or("No SSH terminal is connected.")?;
    if session.owner != *owner || session.detached {
        return Err("The SSH view attachment changed.".into());
    }
    Ok(session)
}
fn run_operation(
    actor: &mut SessionActor,
    operation: Operation,
    store: Option<&Store>,
    window: &str,
    input: &AtomicBool,
) -> Result<Response, String> {
    match operation {
        Operation::Close(owner, confirmed) => actor.close_with_work(owner, confirmed, store),
        Operation::CloseWork(owner) => actor.close_work(owner),
        Operation::Legacy(action) => {
            if matches!(&action,Action::Request{command} if is_input(command))
                && !input.load(Ordering::Acquire)
            {
                return Err(
                    "The SSH view is suspended. Reactivate its exact attachment before input."
                        .into(),
                );
            }
            actor.dispatch(action, store, window)
        }
        Operation::Suspend(owner) => {
            let session = exact_session(actor, &owner)?;
            if session.focus_reporting && session.input_allowed() {
                let _ = session.exchange(
                    Command::Focus {
                        owner,
                        focused: false,
                    },
                    false,
                );
            }
            Ok(Response::Json(json!({"suspended":true})))
        }
        Operation::Reactivate(owner) => {
            if actor.pending_reload.is_some() {
                return Err("The SSH document handoff is still pending.".into());
            }
            exact_session(actor, &owner)?
                .recover_with_grant(owner, true)
                .map(Response::Snapshot)
        }
    }
}
fn restrict_input(response: &mut Response) {
    match response {
        Response::Json(value) => {
            if let Some(object) = value.as_object_mut() {
                if object.contains_key("input_allowed") || object.contains_key("owner") {
                    object.insert("input_allowed".into(), Value::Bool(false));
                }
            }
        }
        Response::Packed { poll, .. } | Response::Polled(poll) => {
            if let Some(object) = poll.status.as_object_mut() {
                object.insert("input_allowed".into(), Value::Bool(false));
            }
        }
        Response::Snapshot(snapshot) => {
            let _ = snapshot.set_recovery_grant(false, false);
        }
        _ => {}
    }
}

pub(super) async fn dispatch(
    registry: Arc<Mutex<SshTerminal>>,
    action: Action,
    store: Option<Store>,
    window: String,
) -> Result<Response, String> {
    match action {
        Action::ResizeView {
            view_id,
            owner,
            layout,
            sequence,
            rows,
            cols,
        } => {
            return super::observe::resize(registry, view_id, owner, layout, sequence, rows, cols)
                .await;
        }
        Action::ObserveView {
            view_id,
            owner,
            layout,
            revision,
        } => {
            return super::observe::dispatch(registry, view_id, owner, layout, revision).await;
        }
        Action::CloseView {
            view_id,
            owner: None,
            ..
        } => {
            return super::super::run_bridge(registry, move |registry| {
                registry.discard_empty(&view_id)
            })
            .await
        }
        Action::ListViews => {
            return super::super::run_bridge(registry, |registry| {
                Ok(Response::Json(registry.list()))
            })
            .await
        }
        Action::ListSaved => {
            return tauri::async_runtime::spawn_blocking(move || {
                store.ok_or(NO_STORE)?.list().map(Response::Json)
            })
            .await
            .map_err(|error| error.to_string())?
        }
        Action::ForgetSaved { id } => {
            let remove = id.clone();
            tauri::async_runtime::spawn_blocking(move || store.ok_or(NO_STORE)?.forget(&remove))
                .await
                .map_err(|error| error.to_string())??;
            return super::super::run_bridge(registry, move |registry| {
                registry.forget(&id);
                Ok(Response::Json(Value::Null))
            })
            .await;
        }
        _ => {}
    }
    if matches!(&action, Action::Attach | Action::RecoverReloadLayout) {
        let empty =
            super::super::run_bridge(registry.clone(), |registry| Ok(registry.views.is_empty()))
                .await?;
        if empty {
            return Ok(Response::Json(Value::Null));
        }
    }
    let plan = super::super::run_bridge(registry.clone(), move |registry| registry.prepare(action))
        .await?;
    let actor = plan.actor.clone();
    let input = plan.input.clone();
    let forgotten = plan.forgotten.clone();
    execute_plan(registry, plan, actor, input, forgotten, store, window).await
}
// Keep the ownership move explicit: the window registry retains no operation body.
async fn execute_plan(
    registry: Arc<Mutex<SshTerminal>>,
    mut plan: Plan,
    actor: Arc<Mutex<SessionActor>>,
    input: Arc<AtomicBool>,
    forgotten: Arc<AtomicBool>,
    store: Option<Store>,
    window: String,
) -> Result<Response, String> {
    let operation = std::mem::replace(&mut plan.operation, Operation::Legacy(Action::ListSaved));
    let window_scope = window.clone();
    let reload_reply = matches!(
        &operation,
        Operation::Legacy(Action::ClaimReload { .. } | Action::RecoverReloadLayout)
    );
    let (mut response, summary) = super::super::run_bridge(actor, move |actor| {
        if forgotten.load(Ordering::Acquire) {
            if let Some(session) = actor.session.as_mut() {
                session.saved_id = None;
            }
        }
        let result = run_operation(actor, operation, store.as_ref(), &window, &input);
        if forgotten.load(Ordering::Acquire) {
            if let Some(session) = actor.session.as_mut() {
                session.saved_id = None;
            }
        }
        actor.operation_revision = actor.operation_revision.saturating_add(1);
        Ok((result, Summary::capture(actor)))
    })
    .await?;
    let error = response.as_ref().err().cloned();
    let id = plan.id.clone();
    let wrapped = plan.wrapped;
    let annotate = plan.annotate;
    let grouped_reply = response
        .as_ref()
        .is_ok_and(reload_snapshot::grouped_response);
    let response_ok = response.is_ok();
    let (active, catalog_id, destination, retained_views) =
        super::super::run_bridge(registry, move |registry| {
            let (active, catalog) = registry.finish(&plan, summary, error);
            let destination = registry
                .views
                .get(&plan.id)
                .and_then(|entry| entry.summary.destination.clone());
            if response_ok {
                if let Some(scope) = plan.reload_capture {
                    registry.commit_reload_scope(scope, &plan.id, &window_scope);
                }
            }
            let roster = (reload_reply && grouped_reply)
                .then(|| registry.retained_reload_views(&plan.id, &window_scope));
            Ok((active, catalog, destination, roster))
        })
        .await?;
    if let Ok(reply) = response.as_mut() {
        if !active {
            restrict_input(reply);
        }
    }
    if retained_views.is_some() {
        response = response.and_then(|reply| {
            annotate_response_with_roster(reply, &id, catalog_id.as_deref(), retained_views)
        });
    }
    if wrapped {
        Ok(match response {
            Ok(reply) => Response::Viewed {
                view_id: id,
                active,
                catalog_id,
                destination,
                response: Some(Box::new(reply)),
                error: None,
            },
            Err(error) => Response::Viewed {
                view_id: id,
                active,
                catalog_id,
                destination,
                response: None,
                error: Some(error),
            },
        })
    } else {
        let reply = response?;
        if annotate
            && matches!(
                &reply,
                Response::Json(Value::Object(_)) | Response::Snapshot(_)
            )
        {
            annotate_response(reply, &id, catalog_id.as_deref())
        } else {
            Ok(reply)
        }
    }
}

fn annotate_response(reply: Response, id: &str, catalog: Option<&str>) -> Result<Response, String> {
    annotate_response_with_roster(reply, id, catalog, None)
}
fn annotate_response_with_roster(
    mut reply: Response,
    id: &str,
    catalog: Option<&str>,
    roster: Option<Value>,
) -> Result<Response, String> {
    // Preserve the already validated packed frame verbatim. Adding top-level
    // metadata never materializes the frame as a serde_json::Value tree.
    match &mut reply {
        Response::Json(Value::Object(object))
        | Response::Snapshot(SnapshotReply::Compatibility(Value::Object(object))) => {
            object.remove("view_id");
            object.remove("catalog_id");
            object.remove("retained_views");
        }
        _ => {}
    }
    let body = serde_json::to_string(&reply).map_err(|error| error.to_string())?;
    let tail = body
        .strip_prefix('{')
        .ok_or("SSH view metadata requires an object response.")?;
    let mut prefix = format!(
        "{{\"view_id\":{}",
        serde_json::to_string(id).map_err(|error| error.to_string())?
    );
    if let Some(catalog) = catalog {
        prefix.push_str(&format!(
            ",\"catalog_id\":{}",
            serde_json::to_string(catalog).map_err(|error| error.to_string())?
        ));
    }
    if let Some(roster) = roster {
        prefix.push_str(&format!(
            ",\"retained_views\":{}",
            serde_json::to_string(&roster).map_err(|error| error.to_string())?
        ));
    }
    if tail != "}" {
        prefix.push(',');
    }
    prefix.push_str(tail);
    RawValue::from_string(prefix)
        .map(Response::Annotated)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;
    use tauri::ipc::{InvokeResponseBody, IpcResponse};
    fn owner(which: u8) -> Attachment {
        Attachment {
            session: format!("{which:x}").repeat(32),
            epoch: 1,
            generation: 7,
        }
    }
    fn actor(which: u8) -> SessionActor {
        let mut actor = super::super::reload_tests::terminal(Duration::ZERO);
        actor.pending_reload = None;
        actor.session.as_mut().unwrap().owner = owner(which);
        actor
    }
    fn populated() -> (SshTerminal, String, String) {
        let mut registry = SshTerminal::default();
        let mut ids = Vec::new();
        for which in [1, 2] {
            let id = registry.reserve(Some("localhost".into()), None).unwrap();
            let entry = registry.views.get_mut(&id).unwrap();
            let value = actor(which);
            entry.summary = Summary::capture(&value);
            *entry.actor.lock().unwrap() = value;
            ids.push(id);
        }
        registry.select_activation(&ids[1]);
        registry.views[&ids[1]].input.store(true, Ordering::Release);
        (registry, ids[0].clone(), ids[1].clone())
    }
    #[test]
    fn same_numeric_epoch_routes_by_exact_session_and_rejects_cross_view_input() {
        let (mut registry, a, b) = populated();
        let plan = registry
            .prepare(Action::Request {
                command: Command::Write {
                    owner: owner(2),
                    bytes: vec![1],
                },
            })
            .unwrap();
        assert_eq!(plan.id, b);
        let mut wrong_actor = actor(1);
        let result = run_operation(
            &mut wrong_actor,
            Operation::Legacy(Action::Request {
                command: Command::Write {
                    owner: owner(2),
                    bytes: vec![1],
                },
            }),
            None,
            "main",
            &AtomicBool::new(true),
        );
        assert!(result.err().unwrap().contains("attachment changed"));
        assert!(wrong_actor.session.as_ref().unwrap().relay.is_none());
        assert!(registry
            .prepare(Action::CloseView {
                view_id: a,
                owner: Some(owner(2)),
                confirmed: true,
            })
            .is_err());
        assert!(registry.views[&b].input.load(Ordering::Acquire));
    }
    #[test]
    fn a_slow_actor_does_not_lock_the_window_or_another_actor() {
        let (mut registry, a, b) = populated();
        let slow = registry.views[&a].actor.clone();
        let _held = slow.lock().unwrap();
        let plan = registry
            .prepare(Action::View {
                view_id: b.clone(),
                action: ViewAction::Request {
                    command: Command::Status { owner: owner(2) },
                },
            })
            .unwrap();
        assert_eq!(plan.id, b);
        assert!(plan.actor.try_lock().is_ok());
        assert_eq!(registry.list().as_array().unwrap().len(), 2);
    }
    #[test]
    fn late_open_completion_cannot_steal_active_view_and_close_is_targeted() {
        let mut registry = SshTerminal::default();
        let first = registry
            .prepare(Action::OpenView {
                destination: "host-a".into(),
                activate: true,
            })
            .unwrap();
        let second = registry
            .prepare(Action::OpenView {
                destination: "host-b".into(),
                activate: true,
            })
            .unwrap();
        registry.finish(&second, Summary::capture(&actor(2)), None);
        registry.finish(&first, Summary::capture(&actor(1)), None);
        assert!(!registry.views[&first.id].input.load(Ordering::Acquire));
        assert!(registry.views[&second.id].input.load(Ordering::Acquire));
        let close = registry
            .prepare(Action::CloseView {
                view_id: first.id.clone(),
                owner: Some(owner(1)),
                confirmed: true,
            })
            .unwrap();
        registry.finish(&close, Summary::default(), None);
        assert!(!registry.views.contains_key(&first.id));
        assert!(registry.views.contains_key(&second.id));
        assert!(registry.views[&second.id].input.load(Ordering::Acquire));
    }
    #[test]
    fn suspended_input_is_denied_and_bounded_discovery_never_reveals_owner() {
        let (mut registry, a, b) = populated();
        let plan = registry
            .prepare(Action::View {
                view_id: b,
                action: ViewAction::Suspend { owner: owner(2) },
            })
            .unwrap();
        assert!(!plan.input.load(Ordering::Acquire));
        let mut session = actor(2);
        assert!(run_operation(
            &mut session,
            Operation::Legacy(Action::Request {
                command: Command::Write {
                    owner: owner(2),
                    bytes: vec![1]
                }
            }),
            None,
            "main",
            &plan.input
        )
        .err()
        .unwrap()
        .contains("suspended"));
        assert!(registry
            .list()
            .as_array()
            .unwrap()
            .iter()
            .all(|value| value.get("owner").is_none()));
        while registry.views.len() < MAX_VIEWS {
            registry.reserve(None, None).unwrap();
        }
        assert!(registry.reserve(None, None).is_err());
        assert!(registry.views.contains_key(&a));
    }
    #[test]
    fn delayed_completion_cannot_regress_the_same_actors_owner_or_snapshot_state() {
        let (mut registry, a, _) = populated();
        let old_plan = registry
            .prepare(Action::View {
                view_id: a.clone(),
                action: ViewAction::Request {
                    command: Command::Status { owner: owner(1) },
                },
            })
            .unwrap();
        let new_plan = registry
            .prepare(Action::View {
                view_id: a.clone(),
                action: ViewAction::Request {
                    command: Command::Status { owner: owner(1) },
                },
            })
            .unwrap();
        let mut older = Summary::capture(&actor(1));
        older.operation_revision = 1;
        let mut newer = older.clone();
        newer.operation_revision = 2;
        newer.owner.as_mut().unwrap().generation += 1;
        newer.input_ready = false;
        let expected = newer.owner.clone();
        registry.finish(&new_plan, newer, None);
        registry.finish(&old_plan, older, Some("older operation error".into()));
        assert!(registry.views[&a].summary.owner == expected);
        assert!(!registry.views[&a].summary.input_ready);
        assert!(registry.views[&a].error.is_none());
        assert!(registry
            .prepare(Action::CloseView {
                view_id: a,
                owner: expected,
                confirmed: true,
            })
            .is_ok());
    }

    #[test]
    fn annotation_keeps_raw_packed_frame_and_receipt_fields() {
        let frame = r#"{ "kind":"snapshot","stamp":{"revision":"8"},"sample":"雪" }"#;
        let snapshot = SnapshotReply::packed(RawPackedResume {
            owner: owner(1),
            frame: RawValue::from_string(frame.into()).unwrap(),
            input_allowed: Some(true),
            keyboard_events_enabled: None,
        })
        .unwrap();
        let response = annotate_response(
            Response::Snapshot(snapshot),
            &"c".repeat(32),
            Some(&"d".repeat(32)),
        )
        .unwrap();
        let InvokeResponseBody::Json(wire) = response.body().unwrap() else {
            panic!("JSON response")
        };
        assert!(wire.contains(frame));
        let value: Value = serde_json::from_str(&wire).unwrap();
        assert_eq!(value["view_id"], "c".repeat(32));
        assert_eq!(value["frame_bytes"], frame.len());
        assert_eq!(value["frame"]["sample"], "雪");
        assert_eq!(value["input_allowed"], true);
    }
}

#[cfg(test)]
mod observation_tests {
    use super::*;
    #[test]
    fn close_work_refusal_preserves_active_view_and_native_input_permit() {
        let mut registry = SshTerminal::default();
        let id = registry.reserve(None, None).unwrap();
        let mut actor = super::super::reload_tests::terminal(std::time::Duration::ZERO);
        actor.pending_reload = None;
        let owner = actor.session.as_ref().unwrap().owner.clone();
        let entry = registry.views.get_mut(&id).unwrap();
        entry.summary = Summary::capture(&actor);
        *entry.actor.lock().unwrap() = actor;
        entry.input.store(true, Ordering::Release);
        registry.activation = Some((id.clone(), 1));
        let plan = registry
            .prepare(Action::CloseView {
                view_id: id.clone(),
                owner: Some(owner.clone()),
                confirmed: false,
            })
            .unwrap();
        assert!(!plan.closing);
        assert!(registry.views[&id].input.load(Ordering::Acquire));
        let mut actor = plan.actor.lock().unwrap();
        let response = actor.close_with_work(owner, false, None).unwrap();
        let Response::Json(receipt) = response else {
            panic!("receipt");
        };
        assert_eq!(receipt["closed"], false);
        let summary = Summary::capture(&actor);
        drop(actor);
        registry.finish(&plan, summary, None);
        assert!(registry.views[&id].input.load(Ordering::Acquire));
        assert!(registry.activation.is_some());
    }
    #[test]
    fn passive_resize_admission_coalesces_old_geometry_without_granting_input() {
        let mut registry = SshTerminal::default();
        let id = registry.reserve(None, None).unwrap();
        let mut actor = super::super::reload_tests::terminal(std::time::Duration::ZERO);
        actor.pending_reload = None;
        let owner = actor.session.as_ref().unwrap().owner.clone();
        let entry = registry.views.get_mut(&id).unwrap();
        entry.summary = Summary::capture(&actor);
        *entry.actor.lock().unwrap() = actor;
        let (_, first) = registry.resize_lease(&id, &owner, 1, 1).unwrap();
        let (_, second) = registry.resize_lease(&id, &owner, 1, 2).unwrap();
        assert!(!first.load(Ordering::Acquire));
        assert!(second.load(Ordering::Acquire));
        assert!(registry.resize_lease(&id, &owner, 1, 1).is_err());
        let (_, next_layout) = registry.resize_lease(&id, &owner, 2, 1).unwrap();
        assert!(!second.load(Ordering::Acquire));
        assert!(next_layout.load(Ordering::Acquire));
        assert!(!registry.views[&id].input.load(Ordering::Acquire));
        assert!(registry.activation.is_none());
        assert_eq!(registry.views[&id].summary.owner.as_ref(), Some(&owner));
        registry.select_activation(&id);
        assert!(!next_layout.load(Ordering::Acquire));
    }
    #[test]
    fn passive_observation_requires_exact_membership_without_activating_writer() {
        let mut registry = SshTerminal::default();
        let id = registry.reserve(None, None).unwrap();
        let mut actor = super::super::reload_tests::terminal(std::time::Duration::ZERO);
        actor.pending_reload = None;
        let owner = actor.session.as_ref().unwrap().owner.clone();
        let entry = registry.views.get_mut(&id).unwrap();
        entry.summary = Summary::capture(&actor);
        *entry.actor.lock().unwrap() = actor;
        let lease = registry.observation_lease(&id, &owner).unwrap();
        assert!(!registry.views[&id].input.load(Ordering::Acquire));
        assert!(registry.activation.is_none());
        registry
            .validate_observation_lease(&id, &owner, &lease)
            .unwrap();
        registry.views.get_mut(&id).unwrap().closing = true;
        assert!(registry
            .validate_observation_lease(&id, &owner, &lease)
            .is_err());
        registry.views.get_mut(&id).unwrap().closing = false;
        let stale = Attachment {
            generation: owner.generation + 1,
            ..owner.clone()
        };
        assert!(registry.observation_lease(&id, &stale).is_err());
        registry.views.get_mut(&id).unwrap().actor = Arc::new(Mutex::new(SessionActor::default()));
        assert!(registry
            .validate_observation_lease(&id, &owner, &lease)
            .is_err());
        registry.remove(&id);
        assert!(registry
            .validate_observation_lease(&id, &owner, &lease)
            .is_err());
    }
    #[test]
    fn image_paste_cannot_reuse_a_reactivated_view() {
        let mut registry = SshTerminal::default();
        let a = registry.reserve(None, None).unwrap();
        let b = registry.reserve(None, None).unwrap();
        registry.select_activation(&a);
        let (original, _) = registry.image_lease(&a).unwrap();
        registry.select_activation(&b);
        assert!(registry.image_lease(&a).is_err());
        registry.select_activation(&a);
        assert_ne!(registry.image_lease(&a).unwrap().0, original);
    }
    #[test]
    fn directory_follow_lease_retires_on_activation_generation_and_actor_changes() {
        let mut registry = SshTerminal::default();
        let id = registry.reserve(None, None).unwrap();
        let owner = Attachment {
            session: "a".repeat(32),
            epoch: 1,
            generation: 1,
        };
        registry.views.get_mut(&id).unwrap().summary.owner = Some(owner.clone());
        assert!(registry.directory_lease(&owner).is_err());
        registry.select_activation(&id);
        let lease = registry.directory_lease(&owner).unwrap();
        registry.validate_directory_lease(&lease).unwrap();
        let stale = Attachment {
            generation: owner.generation + 1,
            ..owner.clone()
        };
        assert!(registry.directory_lease(&stale).is_err());
        registry.select_activation(&id);
        assert!(registry.validate_directory_lease(&lease).is_err());
        let lease = registry.directory_lease(&owner).unwrap();
        registry.views.get_mut(&id).unwrap().actor = Arc::new(Mutex::new(SessionActor::default()));
        assert!(registry.validate_directory_lease(&lease).is_err());
        let lease = registry.directory_lease(&owner).unwrap();
        registry.views[&id].forgotten.store(true, Ordering::Release);
        assert!(registry.validate_directory_lease(&lease).is_err());
    }
}
