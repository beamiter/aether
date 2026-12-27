//! Explicitly parked conversations, never an automatic PTY checkpoint. Each
//! private file contains just the shared agent snapshot. The filename, owner,
//! prompt, local command edits, output review and delivery rights are separate.
use super::{Action, AgentSession, AgentState, Counter, ProposalStatus, Reply, Task, Turn, Uuid};
use jterm_core::{
    agent::{
        try_claim_session_file, write_snapshot_file, AgentSessionSnapshot, SessionClaim,
        MAX_AGENT_SNAPSHOT_JSON_BYTES,
    },
    snapshot_file::{ensure_private_directory, read_bounded_private},
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, OpenOptions},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    time::UNIX_EPOCH,
};

const CAPACITY: usize = 8;
const STORAGE: &str = "The private Shell Agent folder is unavailable.";
const CHANGED: &str = "This saved task changed or was already resumed. Refresh the list.";
const INVALID: &str = "Cannot resume this saved task. Its contents failed validation.";

#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Record {
    slot: Uuid,
    revision: String,
}

#[derive(Serialize)]
struct Summary {
    record: Record,
    title: String,
    modified: u64,
    used: u32,
    limit: u32,
    shortened: bool,
}

#[derive(Serialize)]
pub(crate) struct Catalog {
    saved: Vec<Summary>,
    unavailable: usize,
    capacity: usize,
}

fn lock(directory: &Path) -> Result<crate::directory_lock::DirectoryLock, String> {
    if !directory.try_exists().map_err(|_| STORAGE)? {
        ensure_private_directory(directory).map_err(|_| STORAGE)?;
    }
    let dir = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(directory)
        .map_err(|_| STORAGE)?;
    let metadata = dir.metadata().map_err(|_| STORAGE)?;
    // SAFETY: geteuid has no preconditions and only reads process credentials.
    if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o077 != 0 {
        return Err(STORAGE.into());
    }
    crate::directory_lock::DirectoryLock::try_acquire(dir)
        .map_err(|_| "Saved tasks are being updated in another window. Try again.".into())
}

fn path(directory: &Path, slot: Uuid) -> PathBuf {
    directory.join(format!("{slot}.json"))
}

fn digest(encoded: &str) -> String {
    format!("{:x}", Sha256::digest(encoded.as_bytes()))
}

fn supported(snapshot: &AgentSessionSnapshot) -> bool {
    !snapshot.transcript().is_empty()
        && (1..=100).contains(&snapshot.max_turns())
        && matches!(
            snapshot.state(),
            AgentState::Ready
                | AgentState::Completed
                | AgentState::AwaitingApproval { .. }
                | AgentState::TurnLimitReached
        )
        && !snapshot.transcript().iter().any(|turn| {
            matches!(
                turn,
                Turn::Observation { .. }
                    | Turn::AssistantProposed {
                        status: ProposalStatus::Approved,
                        ..
                    }
            )
        })
}

fn read(directory: &Path, slot: Uuid) -> Result<Summary, String> {
    let file = path(directory, slot);
    let encoded =
        read_bounded_private(&file, MAX_AGENT_SNAPSHOT_JSON_BYTES as u64).map_err(|_| CHANGED)?;
    let snapshot = AgentSessionSnapshot::from_json(&encoded).map_err(|_| INVALID)?;
    if !supported(&snapshot) {
        return Err(INVALID.into());
    }
    let shortened = snapshot.transcript_truncated();
    let restored = AgentSession::restore(snapshot).map_err(|_| INVALID)?;
    let title = restored
        .transcript()
        .iter()
        .find_map(|turn| match turn {
            Turn::User(text) => Some(
                crate::review_text::redact_output(text)
                    .split_whitespace()
                    .collect::<Vec<_>>()
                    .join(" ")
                    .chars()
                    .take(80)
                    .collect(),
            ),
            _ => None,
        })
        .unwrap_or_else(|| "Saved task".into());
    let modified = file
        .symlink_metadata()
        .and_then(|meta| meta.modified())
        .ok()
        .and_then(|time| time.duration_since(UNIX_EPOCH).ok())
        .map(|age| age.as_secs())
        .unwrap_or_default();
    Ok(Summary {
        record: Record {
            slot,
            revision: digest(&encoded),
        },
        title,
        modified,
        shortened,
        used: restored.turns_used(),
        limit: restored.max_turns(),
    })
}

fn catalog(directory: &Path) -> Result<Catalog, String> {
    let mut list = Catalog {
        saved: vec![],
        unavailable: 0,
        capacity: CAPACITY,
    };
    for (index, entry) in fs::read_dir(directory).map_err(|_| STORAGE)?.enumerate() {
        if index >= 64 {
            return Err("The private Shell Agent folder has too many files.".into());
        }
        let name = entry.map_err(|_| STORAGE)?.file_name();
        let Some(stem) = name.to_str().and_then(|name| name.strip_suffix(".json")) else {
            continue;
        };
        let Ok(slot) = Uuid::parse_str(stem) else {
            continue;
        };
        if slot.to_string() != stem {
            continue;
        }
        match read(directory, slot) {
            Ok(item) => list.saved.push(item),
            Err(_) => list.unavailable += 1,
        }
    }
    list.saved
        .sort_by_key(|item| std::cmp::Reverse((item.modified, item.record.slot)));
    list.saved.truncate(CAPACITY);
    Ok(list)
}

fn verify(directory: &Path, record: &Record) -> Result<PathBuf, String> {
    if read(directory, record.slot)?.record.revision != record.revision {
        return Err(CHANGED.into());
    }
    Ok(path(directory, record.slot))
}

impl Task {
    pub(super) fn saved_action(
        &mut self,
        action: Action,
        prompt: (Counter, u64),
        directory: &Path,
    ) -> Result<Reply, String> {
        if self.parked || self.job.is_some() {
            return Err("Finish or stop the current request first.".into());
        }
        let dir = lock(directory)?;
        let mut next = Task::new(self.owner.clone(), prompt);
        let message = match action {
            Action::Saved => return Ok(Reply::Saved(catalog(directory)?)),
            Action::Shelve => {
                let snapshot = self
                    .session
                    .snapshot()
                    .filter(supported)
                    .ok_or("There is no resumable conversation to save.")?;
                if catalog(directory)?.saved.len() >= CAPACITY {
                    return Err("Resume or remove a saved task before saving another.".into());
                }
                let file = path(directory, Uuid::new_v4());
                if file.symlink_metadata().is_ok() {
                    return Err(STORAGE.into());
                }
                write_snapshot_file(&file,&snapshot)
                    .map_err(|_| "Save could not be confirmed. Refresh saved tasks. Your current task is unchanged.")?;
                if snapshot.transcript_truncated() {
                    "Saved the most recent part of the task. Earlier messages were omitted."
                } else {
                    "Saved locally. Open Saved tasks to resume in this or another shell."
                }
            }
            Action::Resume { record } => {
                if !self.session.transcript().is_empty() {
                    return Err(
                        "Save the current task or start an empty task before resuming.".into(),
                    );
                }
                let file = verify(directory, &record)?;
                next.session = match try_claim_session_file(&file).map_err(|_| CHANGED)? {
                    SessionClaim::Restored(session) => session,
                    SessionClaim::Vacant => return Err(CHANGED.into()),
                    SessionClaim::Quarantined { .. } => return Err(INVALID.into()),
                };
                let snapshot = next.session.snapshot().filter(supported).ok_or(INVALID)?;
                if digest(&snapshot.to_json().map_err(|_| INVALID)?) != record.revision {
                    return Err(CHANGED.into());
                }
                // This new attachment has no right to insert, run, observe,
                // or infer the outcome of an earlier shell's proposal.
                next.prompt = None;
                next.prior_reviews = next
                    .session
                    .transcript()
                    .iter()
                    .filter_map(|turn| match turn {
                        Turn::AssistantProposed {
                            id,
                            status: ProposalStatus::ManualReview,
                            ..
                        } => Some(*id),
                        _ => None,
                    })
                    .collect();
                if next.proposal().is_ok() {
                    "Resumed locally. The previous shell's proposal can only be copied or rejected."
                } else {
                    "Resumed locally. Review the conversation before sending it to the current provider."
                }
            }
            Action::Delete { record } => {
                fs::remove_file(verify(directory, &record)?).map_err(|_| CHANGED)?;
                dir.sync_all()
                    .map_err(|_| "Removal could not be confirmed. Refresh saved tasks.")?;
                return Ok(Reply::Saved(catalog(directory)?));
            }
            _ => return Err(super::STALE.into()),
        };
        *self = next;
        let mut reply = self.view();
        if let Reply::View(view) = &mut reply {
            view.message = Some(message);
        }
        Ok(reply)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        os::unix::fs::{symlink, PermissionsExt},
        sync::{Arc, Barrier},
    };
    use tauri_terminal_frame_bridge::semantic::Attachment;

    fn prompt() -> (Counter, u64) {
        (Counter::new(1).unwrap(), 1)
    }
    fn empty() -> Task {
        Task::new(
            Attachment {
                session: Uuid::new_v4().simple().to_string(),
                epoch: 2,
                generation: 4,
            },
            prompt(),
        )
    }
    fn proposed() -> Task {
        let mut task = empty();
        task.session
            .submit_user("list\npassword=private_value")
            .unwrap();
        task.session
            .accept_model_reply(r#"{"action":"run","command":"pwd"}"#)
            .unwrap();
        task
    }
    fn save(dir: &Path) -> Record {
        let mut task = proposed();
        let original = task.id;
        task.saved_action(Action::Shelve, prompt(), dir).unwrap();
        assert_ne!(task.id, original);
        assert!(task.session.transcript().is_empty());
        catalog(dir).unwrap().saved.remove(0).record
    }

    #[test]
    fn save_restores_only_core_history_into_one_empty_task_without_any_prompt_authority() {
        let scratch = tempfile::tempdir().unwrap();
        let dir = scratch.path().join("tasks");
        let record = save(&dir);
        let file = path(&dir, record.slot);
        assert_eq!(dir.metadata().unwrap().permissions().mode() & 0o777, 0o700);
        assert_eq!(file.metadata().unwrap().permissions().mode() & 0o777, 0o600);
        let json = fs::read_to_string(&file).unwrap();
        assert!(!json.contains("generation") && !json.contains("prompt"));
        let list = catalog(&dir).unwrap();
        assert_eq!(list.saved.len(), 1);
        assert!(!list.saved[0].title.contains("private_value"));
        let mut busy = proposed();
        let old = busy.id;
        assert!(busy
            .saved_action(
                Action::Resume {
                    record: record.clone()
                },
                prompt(),
                &dir
            )
            .is_err());
        assert_eq!(old, busy.id);
        assert!(file.is_file());
        let mut target = empty();
        let owner = target.owner.clone();
        let Reply::View(view) = target
            .saved_action(
                Action::Resume {
                    record: record.clone(),
                },
                prompt(),
                &dir,
            )
            .unwrap()
        else {
            panic!("missing resumed view")
        };
        assert!(view.proposal.unwrap().stale);
        assert_eq!(view.phase, "review");
        assert_eq!(target.owner, owner);
        assert!(target.prompt.is_none() && target.result.is_none() && target.job.is_none());
        target.reopen(owner, prompt());
        assert!(target.prompt.is_none());
        assert!(!file.exists());
        assert!(empty()
            .saved_action(Action::Resume { record }, prompt(), &dir)
            .is_err());
    }

    #[test]
    fn changed_private_corrupt_and_linked_files_never_replace_a_task_or_delete_a_new_revision() {
        let scratch = tempfile::tempdir().unwrap();
        let dir = scratch.path().join("tasks");
        let record = save(&dir);
        let file = path(&dir, record.slot);
        let mut target = empty();
        let old = target.id;
        let bytes = fs::read_to_string(&file).unwrap();
        fs::write(&file, bytes.replace("private_value", "new_value")).unwrap();
        assert!(target
            .saved_action(
                Action::Resume {
                    record: record.clone()
                },
                prompt(),
                &dir
            )
            .is_err());
        assert!(target
            .saved_action(
                Action::Delete {
                    record: record.clone()
                },
                prompt(),
                &dir
            )
            .is_err());
        assert!(file.exists());
        fs::write(&file, "{}").unwrap();
        assert_eq!(catalog(&dir).unwrap().unavailable, 1);
        fs::write(&file, &bytes).unwrap();
        fs::set_permissions(&file, fs::Permissions::from_mode(0o644)).unwrap();
        assert!(target
            .saved_action(
                Action::Resume {
                    record: record.clone()
                },
                prompt(),
                &dir
            )
            .is_err());
        let real = scratch.path().join("real");
        fs::rename(&file, &real).unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&real, &file).unwrap();
        assert!(target
            .saved_action(
                Action::Delete {
                    record: record.clone()
                },
                prompt(),
                &dir
            )
            .is_err());
        assert!(target
            .saved_action(Action::Resume { record }, prompt(), &dir)
            .is_err());
        assert_eq!(fs::read_to_string(real).unwrap(), bytes);
        assert_eq!(target.id, old);
    }

    #[test]
    fn two_windows_cannot_claim_the_same_conversation() {
        let scratch = tempfile::tempdir().unwrap();
        let dir = scratch.path().join("tasks");
        let record = save(&dir);
        let barrier = Arc::new(Barrier::new(2));
        let workers = (0..2)
            .map(|_| {
                let (dir, record, gate) = (dir.clone(), record.clone(), barrier.clone());
                std::thread::spawn(move || {
                    let mut task = empty();
                    gate.wait();
                    task.saved_action(Action::Resume { record }, prompt(), &dir)
                        .is_ok()
                })
            })
            .collect::<Vec<_>>();
        assert_eq!(
            workers
                .into_iter()
                .map(|worker| worker.join().unwrap())
                .filter(|ok| *ok)
                .count(),
            1
        );
        assert!(catalog(&dir).unwrap().saved.is_empty());
    }

    #[test]
    fn full_shelf_retains_both_live_and_saved_tasks_until_explicit_removal() {
        let scratch = tempfile::tempdir().unwrap();
        let dir = scratch.path().join("tasks");
        for _ in 0..CAPACITY {
            save(&dir);
        }
        let mut task = proposed();
        let old = task.id;
        assert!(task.saved_action(Action::Shelve, prompt(), &dir).is_err());
        assert_eq!(task.id, old);
        assert!(task.proposal().is_ok());
        let mut list = catalog(&dir).unwrap();
        assert_eq!(list.saved.len(), CAPACITY);
        let record = list.saved.pop().unwrap().record;
        task.saved_action(Action::Delete { record }, prompt(), &dir)
            .unwrap();
        task.saved_action(Action::Shelve, prompt(), &dir).unwrap();
        assert_eq!(catalog(&dir).unwrap().saved.len(), CAPACITY);
    }
}
