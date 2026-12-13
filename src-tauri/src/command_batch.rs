//! One in-memory exact review; a matching insertion attempt spends its ticket.
use crate::{command_confirmation, local_sessions::LocalSessions};
use serde::Serialize;
use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::{
    live::{BlockSelection, CommandBatch},
    semantic::Attachment,
};
use uuid::Uuid;

/// No command text or approval can be supplied by the renderer. Resolve the
/// exact visible revision twice, without holding the terminal lock over GTK.
#[tauri::command]
pub(crate) async fn review_local_rerun<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    selection: BlockSelection,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<bool, String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Err("Command replay is disabled in safe mode.".into());
    }
    let guard = command_confirmation::Guard::claim()?;
    let target = owner.clone();
    let record = selection.clone();
    let (prompt, revision, line) = crate::run_bridge(sessions.inner().clone(), move |terminals| {
        let (prompt, revision) = terminals.agent_prompt(&target)?;
        let line = terminals.input(&target, |bridge, epoch| {
            bridge.live_command_line(epoch, &record)
        })?;
        jterm_core::agent::validate_command_text(&line).map_err(|error| error.to_string())?;
        Ok((prompt, revision, line))
    })
    .await?;
    let Some(approval) = command_confirmation::ask(
        &guard,
        window,
        owner.epoch,
        command_confirmation::Purpose::History(selection.sequence.clone()),
        line,
    )
    .await?
    else {
        return Ok(false);
    };
    crate::run_bridge(sessions.inner().clone(), move |terminals| {
        terminals.input(&owner, |bridge, epoch| {
            if bridge.live_command_line(epoch, &selection)? != approval.line() {
                return Err("The selected command changed during review.".into());
            }
            bridge.submit_confirmed_line(&owner, prompt, revision, approval.line())?;
            Ok(true)
        })
    })
    .await
}

#[derive(Default)]
pub(crate) struct Reviews {
    review: Option<Review>,
}
struct Review {
    ticket: Uuid,
    owner: Attachment,
    batch: CommandBatch,
    expires: Instant,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    ticket: Uuid,
    owner: Attachment,
    records: Vec<BlockSelection>,
    commands: Vec<String>,
    text: String,
    insert_mode: &'static str,
    can_insert: bool,
    reason: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Inserted {
    inserted: bool,
    reason: Option<String>,
    insert_mode: &'static str,
}
impl Reviews {
    fn prepare(&mut self, owner: Attachment, batch: CommandBatch) -> Preview {
        let ticket = Uuid::new_v4();
        let insert_mode = batch.insert_mode();
        let preview = Preview {
            ticket,
            owner: owner.clone(),
            records: batch.records.clone(),
            commands: batch.commands.clone(),
            text: batch.text.clone(),
            insert_mode,
            can_insert: batch.refusal.is_none(),
            reason: batch.refusal.clone(),
        };
        self.review = Some(Review {
            ticket,
            owner,
            batch,
            expires: Instant::now() + Duration::from_secs(120),
        });
        preview
    }
    fn insert(
        &mut self,
        owner: &Attachment,
        ticket: Uuid,
        deliver: impl FnOnce(&CommandBatch) -> Result<(), String>,
    ) -> Inserted {
        let Some(review) = self
            .review
            .as_ref()
            .filter(|review| review.ticket == ticket)
        else {
            return Inserted {
                inserted: false,
                reason: Some(
                    "This review is unavailable or already used. Reopen selected commands.".into(),
                ),
                insert_mode: "first",
            };
        };
        let mode = review.batch.insert_mode();
        let review = self.review.take().unwrap();
        let result = if review.owner != *owner {
            Err("The selected terminal changed. Nothing was inserted.".into())
        } else if Instant::now() >= review.expires {
            Err("The review expired. Nothing was inserted.".into())
        } else if let Some(reason) = &review.batch.refusal {
            Err(reason.clone())
        } else {
            deliver(&review.batch)
        };
        Inserted {
            inserted: result.is_ok(),
            reason: result.err(),
            insert_mode: mode,
        }
    }
}
#[tauri::command]
pub(crate) async fn prepare_local_command_batch<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    selections: Vec<BlockSelection>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    reviews: tauri::State<'_, Arc<Mutex<Reviews>>>,
) -> Result<Preview, String> {
    crate::require_terminal_window(&window)?;
    let batch = crate::run_attached(
        sessions.inner().clone(),
        owner.clone(),
        move |bridge, epoch| bridge.prepare_command_batch(epoch, &selections),
    )
    .await?;
    crate::run_bridge(reviews.inner().clone(), move |reviews| {
        Ok(reviews.prepare(owner, batch))
    })
    .await
}
#[tauri::command]
pub(crate) async fn insert_local_command_batch<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    owner: Attachment,
    ticket: Uuid,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    reviews: tauri::State<'_, Arc<Mutex<Reviews>>>,
) -> Result<Inserted, String> {
    crate::require_terminal_window(&window)?;
    let sessions = sessions.inner().clone();
    crate::run_bridge(reviews.inner().clone(), move |reviews| {
        Ok(reviews.insert(&owner, ticket, |batch| {
            let prompt = batch
                .prompt
                .ok_or("The original shell prompt is unavailable.")?;
            let revision = batch
                .input_revision
                .ok_or("The original input lease is unavailable.")?;
            sessions
                .lock()
                .map_err(|_| "Terminal session unavailable.")?
                .input(&owner, |bridge, epoch| {
                    bridge.insert_command_batch(epoch, &batch.records, prompt, revision)
                })
        }))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    fn owner() -> Attachment {
        Attachment {
            session: "a".repeat(32),
            epoch: 2,
            generation: 3,
        }
    }
    fn batch() -> CommandBatch {
        CommandBatch {
            records: vec![
                BlockSelection {
                    sequence: "1".into(),
                    revision: "1".repeat(64),
                },
                BlockSelection {
                    sequence: "2".into(),
                    revision: "2".repeat(64),
                },
            ],
            commands: vec!["echo first".into(), "echo second".into()],
            text: "echo first\necho second".into(),
            prompt: Some(tauri_terminal_frame_bridge::protocol_v4::Counter::new(4).unwrap()),
            input_revision: Some(9),
            refusal: None,
        }
    }
    #[test]
    fn review_is_exact_one_use_and_only_delivery_spends_first_selection() {
        let mut reviews = Reviews::default();
        let preview = reviews.prepare(owner(), batch());
        assert_eq!(preview.text, "echo first\necho second");
        assert_eq!(preview.commands, ["echo first", "echo second"]);
        assert_eq!(preview.insert_mode, "first");
        assert!(preview.can_insert);
        let mut deliveries = 0;
        let inserted = reviews.insert(&owner(), preview.ticket, |batch| {
            deliveries += 1;
            assert_eq!(batch.commands[0], "echo first");
            Ok(())
        });
        assert!(inserted.inserted);
        assert_eq!(deliveries, 1);
        let replay = reviews.insert(&owner(), preview.ticket, |_| panic!("duplicate delivery"));
        assert!(!replay.inserted);
    }
    #[test]
    fn stale_owner_prompt_refusal_expiry_and_replaced_ticket_are_normal_no_write_outcomes() {
        let mut reviews = Reviews::default();
        let old = reviews.prepare(owner(), batch());
        let fresh = reviews.prepare(owner(), batch());
        assert!(
            !reviews
                .insert(&owner(), old.ticket, |_| panic!("old ticket"))
                .inserted
        );
        assert_eq!(reviews.review.as_ref().unwrap().ticket, fresh.ticket);
        let other = Attachment {
            generation: 4,
            ..owner()
        };
        assert!(
            !reviews
                .insert(&other, fresh.ticket, |_| panic!("foreign owner"))
                .inserted
        );
        assert!(reviews.review.is_none());
        let mut refused = batch();
        refused.refusal = Some("existing prompt draft".into());
        let preview = reviews.prepare(owner(), refused);
        assert!(!preview.can_insert);
        assert!(
            !reviews
                .insert(&owner(), preview.ticket, |_| panic!("refused prompt"))
                .inserted
        );
        let preview = reviews.prepare(owner(), batch());
        reviews.review.as_mut().unwrap().expires = Instant::now();
        assert!(
            !reviews
                .insert(&owner(), preview.ticket, |_| panic!("expired"))
                .inserted
        );
        let preview = reviews.prepare(owner(), batch());
        let failed = reviews.insert(&owner(), preview.ticket, |_| {
            Err("input changed after review".into())
        });
        assert!(!failed.inserted);
        assert!(failed.reason.unwrap().contains("input changed"));
        assert!(reviews.review.is_none());
    }
}
