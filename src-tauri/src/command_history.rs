use crate::local_sessions::LocalSessions;
use jterm_core::command_history::{read_recent_with_status, CommandHistoryRecord};
use serde::Serialize;
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri_terminal_frame_bridge::{protocol_v4::Counter, semantic::Attachment};
use uuid::Uuid;

pub(crate) fn history_path() -> Result<PathBuf, String> {
    let state = std::env::var_os("XDG_STATE_HOME")
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .map(|path| path.join(".local/state"))
        })
        .ok_or("Cannot locate the user state directory for command history.")?;
    Ok(state.join("aether/history.jsonl"))
}

#[derive(Default)]
pub(crate) struct CommandHistory {
    catalog: Option<Catalog>,
}
struct Catalog {
    id: Uuid,
    owner: Attachment,
    prompt: Counter,
    records: Vec<CommandHistoryRecord>,
    spent: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct HistoryView {
    catalog_id: Uuid,
    rows: Vec<HistoryRow>,
    diagnostics: Vec<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct HistoryRow {
    id: u32,
    command: String,
    cwd: Option<String>,
    exit_code: i32,
    end_time_ms: Option<u64>,
}

#[tauri::command]
pub(crate) async fn read_command_history<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Arc<Mutex<CommandHistory>>>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    owner: Attachment,
    prompt: Counter,
) -> Result<HistoryView, String> {
    crate::require_terminal_window(&window)?;
    let state = state.inner().clone();
    let sessions = sessions.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut diagnostics = Vec::new();
        {
            let mut sessions = sessions
                .lock()
                .map_err(|_| "Terminal session unavailable.")?;
            sessions.input(&owner, |bridge, epoch| {
                if bridge.command_activity(epoch)?.prompt != Some(prompt) {
                    return Err("The original shell prompt changed. Reopen command history.".into());
                }
                Ok(())
            })?;
            if let Some(warning) = sessions.command_history_warning() {
                diagnostics.push(warning);
            }
        }
        // File I/O and writer synchronization never hold the live PTY registry.
        if let Err(error) = jterm_core::command_history::flush_pending(Duration::from_secs(2)) {
            diagnostics.push(format!("Latest metadata writes are pending: {error}"));
        }
        let recent = match read_recent_with_status(&history_path()?, 2000) {
            Ok(recent) => recent,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                jterm_core::command_history::RecentHistory {
                    records: Vec::new(),
                    tail_truncated: false,
                }
            }
            Err(error) => return Err(format!("Cannot read command history: {error}")),
        };
        if recent.tail_truncated {
            diagnostics.push(
                "Showing the bounded recent history tail. Older records were skipped.".into(),
            );
        }
        let id = Uuid::new_v4();
        let rows = recent
            .records
            .iter()
            .enumerate()
            .map(|(index, record)| HistoryRow {
                id: index as u32 + 1,
                command: record.command.clone(),
                cwd: record.cwd.clone(),
                exit_code: record.exit_code,
                end_time_ms: record.end_time_ms,
            })
            .collect();
        state
            .lock()
            .map_err(|_| "Command history unavailable.")?
            .catalog = Some(Catalog {
            id,
            owner,
            prompt,
            records: recent.records,
            spent: false,
        });
        Ok(HistoryView {
            catalog_id: id,
            rows,
            diagnostics,
        })
    })
    .await
    .map_err(|_| "Command history reader unavailable.".to_string())?
}

#[tauri::command]
pub(crate) async fn insert_command_history<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    state: tauri::State<'_, Arc<Mutex<CommandHistory>>>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    owner: Attachment,
    catalog_id: Uuid,
    record_id: u32,
) -> Result<Option<String>, String> {
    crate::require_terminal_window(&window)?;
    let state = state.inner().clone();
    let sessions = sessions.inner().clone();
    crate::run_bridge(state, move |history| {
        let result = history.insert(&owner, catalog_id, record_id, |prompt, command| {
            sessions
                .lock()
                .map_err(|_| "Terminal session unavailable.")?
                .input(&owner, |bridge, epoch| {
                    bridge.insert_prompt_history(epoch, prompt, command)
                })
        });
        Ok(result.err())
    })
    .await
}

impl CommandHistory {
    fn insert(
        &mut self,
        owner: &Attachment,
        id: Uuid,
        record: u32,
        insert: impl FnOnce(Counter, &str) -> Result<(), String>,
    ) -> Result<(), String> {
        let catalog = self
            .catalog
            .as_mut()
            .filter(|catalog| catalog.id == id && catalog.owner == *owner && !catalog.spent)
            .ok_or("Reopen command history for the current shell prompt.")?;
        let record = record
            .checked_sub(1)
            .and_then(|index| catalog.records.get(index as usize))
            .ok_or("Choose an available history record.")?;
        jterm_core::review_input::validate(&record.command).map_err(|error| error.to_string())?;
        insert(catalog.prompt, &record.command)?;
        catalog.spent = true;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn owner() -> Attachment {
        Attachment {
            session: "source".into(),
            epoch: 3,
            generation: 4,
        }
    }
    #[test]
    fn recall_uses_exact_catalog_record_source_and_prompt_once() {
        let id = Uuid::new_v4();
        let source = owner();
        let prompt = Counter::new(42).unwrap();
        let exact = "printf 'history command with spaces'";
        let mut history = CommandHistory {
            catalog: Some(Catalog {
                id,
                owner: source.clone(),
                prompt,
                records: vec![CommandHistoryRecord {
                    command: exact.into(),
                    cwd: Some("/project".into()),
                    exit_code: 0,
                    end_time_ms: Some(10),
                }],
                spent: false,
            }),
        };
        assert!(history
            .insert(&source, Uuid::new_v4(), 1, |_, _| panic!(
                "foreign catalog reached insertion"
            ))
            .is_err());
        let mut stale = source.clone();
        stale.generation += 1;
        assert!(history
            .insert(&stale, id, 1, |_, _| panic!(
                "foreign source reached insertion"
            ))
            .is_err());
        assert!(history
            .insert(&source, id, 0, |_, _| panic!(
                "invalid record reached insertion"
            ))
            .is_err());
        assert!(history
            .insert(&source, id, 1, |_, _| Err("prompt retired".into()))
            .is_err());
        history
            .insert(&source, id, 1, |actual_prompt, command| {
                assert_eq!(actual_prompt.get(), 42);
                assert_eq!(command, exact);
                Ok(())
            })
            .unwrap();
        assert!(history
            .insert(&source, id, 1, |_, _| panic!(
                "repeated selection reached insertion"
            ))
            .is_err());
    }
}
