//! Read-only search over an explicit list of retained local sessions.
//! Never enumerate the registry or acquire the keyboard/reader lease here.
use super::{
    expression, scan_records, validate_query, BlockHit, FindScanBudget, LocalSessions, Permit,
    SearchOptions, Surface,
};
use crate::local_sessions::MAX_LOCAL_SHELLS;
use serde::Serialize;
use std::{
    collections::BTreeSet,
    sync::{Arc, Mutex},
};
use tauri::WebviewWindow;
use tauri_terminal_frame_bridge::semantic::SessionSelector;

const MAX_HITS: usize = 200;
const MAX_MATCH_BYTES: usize = 512 * 1024;

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WorkspaceMatches {
    hits: Vec<WorkspaceHit>,
    scanned_panes: usize,
    unavailable_outputs: usize,
    scan_limited: bool,
    capped: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceHit {
    target: SessionSelector,
    #[serde(flatten)]
    hit: BlockHit,
    before: String,
    after: String,
    exit: Option<i32>,
    duration_ms: Option<u32>,
}

fn validate_targets(targets: &[SessionSelector]) -> Result<(), String> {
    let mut seen = BTreeSet::new();
    if targets.is_empty()
        || targets.len() > MAX_LOCAL_SHELLS
        || targets.iter().any(|target| {
            target.epoch == 0
                || target.session.is_empty()
                || target.session.len() > 128
                || !seen.insert(&target.session)
        })
    {
        return Err("Select distinct local command panes to search.".into());
    }
    Ok(())
}

// Keep nearby characters on this line for the picker. Offsets refer to
// the original UTF-16 text, even when the rendered preview is shortened.
fn context(text: &str, start: usize, matched: &str) -> Option<(String, String)> {
    let mut offset = 0;
    let byte = text.char_indices().find_map(|(byte, ch)| {
        let current = offset;
        offset += ch.len_utf16();
        (current == start).then_some(byte)
    })?;
    let after = text[byte..].strip_prefix(matched)?;
    let before = text[..byte].rsplit('\n').next().unwrap_or_default();
    let cut = before
        .char_indices()
        .rev()
        .nth(43)
        .map_or(0, |(index, _)| index);
    Some((
        before[cut..].to_string(),
        after
            .chars()
            .take_while(|ch| *ch != '\n')
            .take(72)
            .collect(),
    ))
}

#[tauri::command]
pub(crate) async fn search_workspace_blocks<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    targets: Vec<SessionSelector>,
    query: String,
    options: SearchOptions,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<WorkspaceMatches, String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Err("Workspace command search is unavailable in safe mode.".into());
    }
    validate_targets(&targets)?;
    validate_query(&query)?;
    let permit = Permit::acquire()?;
    let sessions = bridge.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let pattern = expression(&query, options)?;
        let mut result = WorkspaceMatches::default();
        let mut remaining = MAX_MATCH_BYTES;
        let mut budget = FindScanBudget::for_cross_block();
        // A shared byte cap and at most one time slice per requested pane.
        // The worker never runs the regex while holding the registry lock.
        budget.time_limit *= targets.len() as u32;
        for target in targets {
            let snapshot = sessions
                .lock()
                .map_err(|_| "Local command panes are unavailable.")?
                .workspace_commands(&target)?;
            let rows = snapshot.retained_blocks();
            let pane = scan_records(
                rows,
                |sequence| snapshot.bookmarked(sequence),
                pattern.as_ref(),
                options,
                &mut budget,
                MAX_HITS - result.hits.len(),
                true,
            );
            result.scanned_panes += 1;
            result.unavailable_outputs += pane.unavailable_outputs;
            result.scan_limited = pane.scan_limited;
            result.capped = pane.capped;
            for hit in pane.hits {
                if hit.text.len() > remaining {
                    result.capped = true;
                    break;
                }
                remaining -= hit.text.len();
                let row = rows
                    .iter()
                    .find(|row| row.revision == hit.record.revision)
                    .ok_or("The command result is no longer available.")?;
                let text = match hit.surface {
                    Surface::Command => row.command.as_str(),
                    Surface::Output => row.captured_output().ok_or("The output is unavailable.")?,
                };
                let (before, after) = context(text, hit.start, &hit.text)
                    .ok_or("The command result changed. Search again.")?;
                result.hits.push(WorkspaceHit {
                    target: target.clone(),
                    before,
                    after,
                    exit: row.exit,
                    duration_ms: snapshot.duration_ms(&row.sequence),
                    hit,
                });
            }
            if result.capped || result.scan_limited {
                break;
            }
        }
        Ok(result)
    })
    .await
    .map_err(|_| "Workspace command search stopped.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_is_line_local_and_matches_original_utf16_offsets() {
        let source = "skip\n🧪文 target 后缀\nskip";
        assert_eq!(
            context(source, 9, "target"),
            Some(("🧪文 ".to_string(), " 后缀".to_string()))
        );
        assert_eq!(context(source, 6, "文"), None);
        assert_eq!(context(source, 9, "other"), None);
        let long = format!("{}hit{}", "文".repeat(90), "👋".repeat(100));
        let (left, right) = context(&long, 90, "hit").unwrap();
        assert_eq!(left.chars().count(), 44);
        assert_eq!(right.chars().count(), 72);
    }

    #[test]
    fn only_a_bounded_explicit_set_of_distinct_panes_is_accepted() {
        let target = SessionSelector {
            session: "target".into(),
            epoch: 1,
        };
        assert!(validate_targets(&[]).is_err());
        assert!(validate_targets(std::slice::from_ref(&target)).is_ok());
        assert!(
            validate_targets(&[target.clone(), SessionSelector { epoch: 2, ..target }]).is_err()
        );
        let targets = (0..=MAX_LOCAL_SHELLS)
            .map(|id| SessionSelector {
                session: id.to_string(),
                epoch: 1,
            })
            .collect::<Vec<_>>();
        assert!(validate_targets(&targets).is_err());
    }
}
