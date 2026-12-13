//! Filter only one exact retained output. Match complete lines with the
//! bounded, linear-time Rust regex engine, outside the PTY registry lock.
use super::{expression, validate_query, Permit, SearchOptions};
use crate::local_sessions::LocalSessions;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};
use tauri::WebviewWindow;
use tauri_terminal_frame_bridge::{live::BlockSelection, semantic::Attachment};

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Options {
    regex: bool,
    match_case: bool,
    whole_word: bool,
}

#[derive(Serialize)]
pub(crate) struct LineMatches {
    record: BlockSelection,
    // Sorted, disjoint half-open ranges of zero-based line numbers. No
    // terminal bytes need to make another round trip through the WebView.
    ranges: Vec<(usize, usize)>,
}

fn matching_lines(
    text: &str,
    query: &str,
    options: Options,
) -> Result<Vec<(usize, usize)>, String> {
    let pattern = expression(
        query,
        SearchOptions {
            regex: options.regex,
            match_case: options.match_case,
            whole_word: options.whole_word,
            ..Default::default()
        },
    )?;
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for (i, line) in text.lines().enumerate() {
        if pattern.as_ref().is_some_and(|re| !re.is_match(line)) {
            continue;
        }
        if let Some((_, end)) = ranges.last_mut().filter(|(_, end)| *end == i) {
            *end += 1;
        } else {
            ranges.push((i, i + 1));
        }
    }
    Ok(ranges)
}

#[tauri::command]
pub(crate) async fn filter_local_block_output<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    owner: Attachment,
    selection: BlockSelection,
    query: String,
    options: Options,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<LineMatches, String> {
    crate::require_terminal_window(&window)?;
    validate_query(&query)?;
    let permit = Permit::acquire()?;
    let (record, block) =
        crate::run_attached(bridge.inner().clone(), owner, move |bridge, epoch| {
            let block = bridge.retained_command(epoch, &selection)?;
            Ok((selection, block))
        })
        .await?;
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        let text = block
            .captured_output()
            .ok_or("This output has no retained text.")?;
        let ranges = matching_lines(text, &query, options)?;
        Ok(LineMatches { record, ranges })
    })
    .await
    .map_err(|_| "The output filter worker is unavailable.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filter_uses_physical_lines_unicode_case_regex_and_exact_boundaries() {
        let text = "α\nΑ\n\nbeta αβ\nalpha\nα\n";
        assert_eq!(
            matching_lines(text, "α", Options::default()).unwrap(),
            [(0, 2), (3, 4), (5, 6)]
        );
        assert_eq!(
            matching_lines(
                text,
                "α",
                Options {
                    whole_word: true,
                    ..Default::default()
                }
            )
            .unwrap(),
            [(0, 2), (5, 6)]
        );
        assert_eq!(
            matching_lines(
                text,
                "α",
                Options {
                    match_case: true,
                    ..Default::default()
                }
            )
            .unwrap(),
            [(0, 1), (3, 4), (5, 6)]
        );
        let regex = Options {
            regex: true,
            ..Default::default()
        };
        assert_eq!(matching_lines(text, "^$", regex).unwrap(), [(2, 3)]);
        assert_eq!(matching_lines(text, "", regex).unwrap(), [(0, 6)]);
        assert!(matching_lines(text, "[", regex).is_err());
        assert!(matching_lines(text, r"α\nΑ", regex).unwrap().is_empty());
        assert!(matching_lines(text, "a\nb", regex).is_err());
        assert_eq!(
            matching_lines(&"\n".repeat(16_384), "^$", regex).unwrap(),
            [(0, 16_384)]
        );
    }
}
