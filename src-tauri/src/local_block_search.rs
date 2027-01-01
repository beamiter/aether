//! Search immutable captured command records without holding the PTY registry.
pub(crate) mod lines;
pub(crate) mod replace;
pub(crate) mod workspace;
use crate::local_sessions::LocalSessions;
use jterm_core::cross_block_search::{utf8_prefix, FindScanBudget, CROSS_BLOCK_REGEX_SIZE_LIMIT};
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex,
};
use tauri::WebviewWindow;
use tauri_terminal_frame_bridge::{
    live::{BlockSelection, CommandBlockSnapshot, RetainedBlock},
    semantic::Attachment,
};
const HIT_LIMIT: usize = 500;
const MAX_WORKERS: usize = 8;
static WORKERS: AtomicUsize = AtomicUsize::new(0);
struct Permit;
impl Permit {
    fn acquire() -> Result<Self, String> {
        let mut active = WORKERS.load(Ordering::Acquire);
        loop {
            if active >= MAX_WORKERS {
                return Err("Command search workers are busy. Retry in a moment.".into());
            }
            match WORKERS.compare_exchange_weak(
                active,
                active + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return Ok(Self),
                Err(current) => active = current,
            }
        }
    }
}
impl Drop for Permit {
    fn drop(&mut self) {
        WORKERS.fetch_sub(1, Ordering::AcqRel);
    }
}
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(default, deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct SearchOptions {
    match_case: bool,
    regex: bool,
    whole_word: bool,
    scope: Scope,
    failed: bool,
    bookmarked: bool,
}
impl SearchOptions {
    fn legacy() -> Self {
        Self {
            match_case: true,
            ..Self::default()
        }
    }
}
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Scope {
    #[default]
    All,
    #[serde(alias = "cmd")]
    Command,
    #[serde(alias = "out")]
    Output,
}
#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct BlockMatches {
    hits: Vec<BlockHit>,
    scan_incomplete: bool,
    capped: bool,
    scanned_bytes: usize,
    scan_limited: bool,
    unavailable_outputs: usize,
    hit_limit: usize,
}
#[derive(Serialize)]
struct BlockHit {
    record: BlockSelection,
    label: String,
    surface: Surface,
    // Workspace snippets slice the same snapshot. The WebView uses UTF-16.
    #[serde(skip)]
    byte_start: usize,
    start: usize,
    end: usize,
    text: String,
    bookmarked: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Surface {
    Command,
    Output,
}

#[tauri::command]
pub(crate) async fn search_local_blocks<R: tauri::Runtime>(
    window: WebviewWindow<R>,
    owner: Attachment,
    query: String,
    options: Option<SearchOptions>,
    bridge: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<BlockMatches, String> {
    crate::require_terminal_window(&window)?;
    validate_query(&query)?;
    let permit = Permit::acquire()?;
    let snapshot = crate::run_attached(bridge.inner().clone(), owner, |bridge, epoch| {
        bridge.command_blocks(epoch)
    })
    .await?;
    let options = options.unwrap_or_else(SearchOptions::legacy);
    tauri::async_runtime::spawn_blocking(move || {
        let _permit = permit;
        search(&snapshot, &query, options)
    })
    .await
    .map_err(|_| "The command search worker is unavailable.".to_string())?
}
fn validate_query(query: &str) -> Result<(), String> {
    if query.len() > 8 * 1024 || query.chars().any(char::is_control) {
        return Err("Enter a query of at most 8 KiB UTF-8 without control characters.".into());
    }
    Ok(())
}

fn expression(query: &str, options: SearchOptions) -> Result<Option<Regex>, String> {
    validate_query(query)?;
    if query.is_empty() {
        return Ok(None);
    }
    let pattern = if options.regex {
        query.to_owned()
    } else {
        regex::escape(query)
    };
    let pattern = if options.whole_word {
        format!(r"\b(?:{pattern})\b")
    } else {
        pattern
    };
    RegexBuilder::new(&pattern)
        .case_insensitive(!options.match_case)
        .multi_line(true)
        .size_limit(CROSS_BLOCK_REGEX_SIZE_LIMIT)
        .dfa_size_limit(CROSS_BLOCK_REGEX_SIZE_LIMIT)
        .build()
        .map(Some)
        .map_err(|error| {
            let message = error.to_string();
            let detail = message.lines().next_back().unwrap_or(&message);
            format!(
                "Invalid regular expression: {}",
                jterm_core::review_input::safe_inline_display(
                    detail.strip_prefix("error: ").unwrap_or(detail),
                    1024
                )
            )
        })
}
fn search(
    snapshot: &CommandBlockSnapshot,
    query: &str,
    options: SearchOptions,
) -> Result<BlockMatches, String> {
    search_records(
        snapshot.retained_blocks(),
        |sequence| snapshot.bookmarked(sequence),
        query,
        options,
        FindScanBudget::for_cross_block(),
        HIT_LIMIT,
    )
}
fn representative(text: &str) -> Option<std::ops::Range<usize>> {
    let start = text.find(|character: char| !character.is_whitespace())?;
    let line = text[start..]
        .split('\n')
        .next()
        .unwrap_or_default()
        .trim_end();
    let length = utf8_prefix(line, 160).len();
    (length > 0).then_some(start..start + length)
}
fn utf16_len(text: &str) -> usize {
    if text.is_ascii() {
        text.len()
    } else {
        text.encode_utf16().count()
    }
}
fn search_records(
    records: &[RetainedBlock],
    bookmarked: impl Fn(&str) -> bool,
    query: &str,
    options: SearchOptions,
    mut budget: FindScanBudget,
    hit_limit: usize,
) -> Result<BlockMatches, String> {
    let expression = expression(query, options)?;
    // Compilation has its own size limit. Start the shared cooperative scan
    // clock afterwards, so valid Unicode automata do not consume scan time.
    budget.started = std::time::Instant::now();
    Ok(scan_records(
        records,
        bookmarked,
        expression.as_ref(),
        options,
        &mut budget,
        hit_limit,
        false,
    ))
}

// Per-pane search lists every occurrence. The workspace picker chooses a
// representative hit for each record so one verbose command cannot fill it.
fn scan_records(
    records: &[RetainedBlock],
    bookmarked: impl Fn(&str) -> bool,
    expression: Option<&Regex>,
    options: SearchOptions,
    budget: &mut FindScanBudget,
    hit_limit: usize,
    first_per_record: bool,
) -> BlockMatches {
    let mut result = BlockMatches {
        hit_limit,
        ..BlockMatches::default()
    };
    'records: for block in records {
        let is_bookmarked = bookmarked(&block.sequence);
        // The failure filter uses the same shell convention as corrections.
        if options.failed
            && !block
                .exit
                .is_some_and(tauri_terminal_frame_bridge::live::is_command_failure)
            || options.bookmarked && !is_bookmarked
        {
            continue;
        }
        let first_line = block
            .command
            .lines()
            .find(|line| !line.trim().is_empty())
            .unwrap_or_default();
        let mut label = utf8_prefix(first_line, 160).to_owned();
        if label.len() < first_line.len() {
            label.push('…');
        }
        let surfaces = match options.scope {
            Scope::All => [
                (Surface::Command, Some(block.command.as_str())),
                (Surface::Output, block.captured_output()),
            ]
            .to_vec(),
            Scope::Command => vec![(Surface::Command, Some(block.command.as_str()))],
            Scope::Output => vec![(Surface::Output, block.captured_output())],
        };
        for (surface, text) in surfaces {
            if surface == Surface::Output && block.output_truncated() {
                result.scan_incomplete = true;
            }
            let Some(text) = text else {
                result.unavailable_outputs += 1;
                result.scan_incomplete = true;
                continue;
            };
            if text.is_empty() {
                continue;
            }
            // Never run regex against a truncated prefix: that would invent a
            // false EOF for $, \z and Unicode word boundaries.
            if budget.time_exhausted() || text.len() > budget.remaining_bytes() {
                result.scan_limited = true;
                result.scan_incomplete = true;
                return result;
            }
            budget.consume_bytes(text.len());
            result.scanned_bytes += text.len();
            let make_hit = |byte_start, start, matched: &str| BlockHit {
                record: BlockSelection {
                    sequence: block.sequence.clone(),
                    revision: block.revision.clone(),
                },
                label: label.clone(),
                surface,
                byte_start,
                start,
                end: start + utf16_len(matched),
                text: matched.into(),
                bookmarked: is_bookmarked,
            };
            let Some(expression) = expression else {
                if let Some(range) = representative(text) {
                    if result.hits.len() == hit_limit {
                        result.capped = true;
                        return result;
                    }
                    let start = utf16_len(&text[..range.start]);
                    result.hits.push(make_hit(range.start, start, &text[range]));
                    break; // Browse is one representative per eligible block.
                }
                continue;
            };
            let (mut byte_cursor, mut utf16_cursor) = (0, 0);
            for found in expression.find_iter(text) {
                if budget.time_exhausted() {
                    result.scan_limited = true;
                    result.scan_incomplete = true;
                    return result;
                }
                if found.is_empty() {
                    continue;
                }
                if result.hits.len() == hit_limit {
                    result.capped = true;
                    return result;
                }
                let start = utf16_cursor + utf16_len(&text[byte_cursor..found.start()]);
                let hit = make_hit(found.start(), start, found.as_str());
                utf16_cursor = hit.end;
                byte_cursor = found.end();
                result.hits.push(hit);
                if first_per_record {
                    continue 'records;
                }
            }
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};
    fn record(
        sequence: u64,
        command: &str,
        output: Option<&str>,
        exit: Option<i32>,
    ) -> RetainedBlock {
        serde_json::from_value(serde_json::json!({"sequence":sequence.to_string(),"execution_id":format!("execution-{sequence}"),"shell_session":null,"shell_sequence":null,"command":command,"cwd":null,"exit":exit,"provenance":"shell_reported","revision":format!("{sequence:064x}"),"output":output.map_or(serde_json::json!({"kind":"screen_operation"}),|text|serde_json::json!({"kind":"text","text":text}))})).unwrap()
    }
    fn budget(bytes: usize) -> FindScanBudget {
        FindScanBudget {
            remaining_bytes: bytes,
            started: Instant::now(),
            time_limit: Duration::from_secs(5),
        }
    }
    fn scan(records: &[RetainedBlock], query: &str, options: SearchOptions) -> BlockMatches {
        search_records(
            records,
            |sequence| sequence == "2",
            query,
            options,
            budget(8 * 1024 * 1024),
            HIT_LIMIT,
        )
        .unwrap()
    }
    #[test]
    fn omitted_options_keep_literal_case_while_explicit_peer_defaults_match_every_occurrence() {
        let rows = [record(
            1,
            "echo ERROR error",
            Some("ERROR error ERROR"),
            Some(0),
        )];
        let old = scan(&rows, "error", SearchOptions::legacy());
        assert_eq!(old.hits.len(), 2);
        let result = scan(&rows, "error", SearchOptions::default());
        assert_eq!(result.hits.len(), 5);
        assert_eq!(
            result
                .hits
                .iter()
                .map(|hit| hit.text.as_str())
                .collect::<Vec<_>>(),
            ["ERROR", "error", "ERROR", "error", "ERROR"]
        );
        assert!(!result.capped && !result.scan_incomplete);
        let literal = [record(1, "a+b aaab", Some("a+b"), Some(0))];
        assert_eq!(
            scan(&literal, "a+b", SearchOptions::default()).hits.len(),
            2
        );
        assert_eq!(
            scan(
                &literal,
                "a+b",
                SearchOptions {
                    regex: true,
                    ..SearchOptions::default()
                }
            )
            .hits
            .len(),
            1
        );
        let parsed: SearchOptions =
            serde_json::from_value(serde_json::json!({"matchCase":true,"scope":"output"})).unwrap();
        assert_eq!(scan(&rows, "error", parsed).hits.len(), 1);
    }
    #[test]
    fn unicode_case_matches_and_utf16_ranges_retain_actual_text_without_lowercasing() {
        let text = "😀 K k 𐐀 𐐨";
        let rows = [record(1, "noop", Some(text), None)];
        let result = scan(
            &rows,
            "k",
            SearchOptions {
                scope: Scope::Output,
                ..SearchOptions::default()
            },
        );
        assert_eq!(
            result
                .hits
                .iter()
                .map(|hit| (hit.start, hit.end, hit.text.as_str()))
                .collect::<Vec<_>>(),
            [(3, 4, "K"), (5, 6, "k")]
        );
        let result = scan(&rows, "𐐨", SearchOptions::default());
        assert_eq!(result.hits.len(), 2);
        assert_eq!((result.hits[0].start, result.hits[0].end), (7, 9));
        assert_eq!((result.hits[1].start, result.hits[1].end), (10, 12));
        let utf16 = text.encode_utf16().collect::<Vec<_>>();
        for hit in result.hits {
            assert!(text[hit.byte_start..].starts_with(&hit.text));
            let wire = serde_json::to_value(&hit).unwrap();
            assert!(wire.get("byte_start").is_none());
            assert_eq!(wire["start"], hit.start);
            assert_eq!(
                String::from_utf16(&utf16[hit.start..hit.end]).unwrap(),
                hit.text
            );
        }
    }
    #[test]
    fn whole_words_use_unicode_boundaries_on_original_surface_including_combining_marks() {
        let rows = [record(
            1,
            "foo foo_bar 文foo文 cafe\u{301} cafe",
            None,
            Some(0),
        )];
        let options = SearchOptions {
            whole_word: true,
            scope: Scope::Command,
            ..SearchOptions::default()
        };
        assert_eq!(scan(&rows, "foo", options).hits.len(), 1);
        assert_eq!(scan(&rows, "cafe", options).hits.len(), 1);
        assert_eq!(scan(&rows, "cafe\u{301}", options).hits.len(), 1);
    }
    #[test]
    fn regex_supports_unbounded_patterns_lines_and_actual_multiline_match_spans() {
        let rows = [record(
            1,
            "noop",
            Some("foo X bar\nERROR\ncode 4\nfoo bar"),
            Some(1),
        )];
        let options = SearchOptions {
            regex: true,
            scope: Scope::Output,
            ..SearchOptions::default()
        };
        let result = scan(&rows, "foo.*bar", options);
        assert_eq!(result.hits.len(), 2);
        assert_eq!(result.hits[0].text, "foo X bar");
        assert_eq!(
            scan(&rows, r"error\s+code", options).hits[0].text,
            "ERROR\ncode"
        );
        assert_eq!(scan(&rows, "^foo", options).hits.len(), 2);
        assert!(
            scan(&rows, "^", options).hits.is_empty(),
            "empty occurrences are never returned"
        );
        assert_eq!(
            expression("[", options).unwrap_err(),
            "Invalid regular expression: unclosed character class"
        );
    }
    #[test]
    fn scopes_and_real_metadata_filters_apply_before_budget_and_hit_caps() {
        let rows = [
            record(10, "foo", Some("foo"), Some(150)),
            record(9, "foo", Some("foo"), Some(149)),
            record(8, "foo", Some("foo"), Some(148)),
            record(7, "foo", Some("foo"), Some(147)),
            record(6, "foo", Some("foo"), Some(143)),
            record(5, "foo", Some("foo"), Some(141)),
            record(4, "foo", Some("foo"), Some(0)),
            record(3, "foo", Some("foo"), Some(130)),
            record(2, "foo foo", Some("foo foo"), Some(2)),
            record(1, "foo", Some("foo"), None),
        ];
        let options = SearchOptions {
            failed: true,
            bookmarked: true,
            scope: Scope::Output,
            ..SearchOptions::default()
        };
        let result = scan(&rows, "foo", options);
        assert_eq!(result.hits.len(), 2);
        assert!(result.hits.iter().all(|hit| hit.bookmarked
            && hit.record.sequence == "2"
            && hit.surface == Surface::Output));
        let result = search_records(
            &rows,
            |sequence| sequence == "2",
            "foo",
            options,
            budget(7),
            HIT_LIMIT,
        )
        .unwrap();
        assert_eq!(result.hits.len(), 2);
        assert!(!result.scan_incomplete);
        assert_eq!(result.scanned_bytes, 7);
        assert_eq!(
            scan(
                &rows,
                "foo",
                SearchOptions {
                    failed: true,
                    ..SearchOptions::default()
                }
            )
            .hits
            .len(),
            4
        );
    }
    #[test]
    fn empty_query_browses_once_per_eligible_record_with_exact_meaningful_scope_slice() {
        let rows = [
            record(
                2,
                " \n  echo 文  \nsecond",
                Some("\u{3000}😀 result\nother"),
                Some(1),
            ),
            record(1, "other", None, Some(0)),
        ];
        let all = scan(&rows, "", SearchOptions::default());
        assert_eq!(all.hits.len(), 2);
        assert_eq!(all.hits[0].text, "echo 文");
        assert_eq!((all.hits[0].start, all.hits[0].end), (4, 10));
        assert!(all.hits[0].bookmarked);
        let output = scan(
            &rows,
            "",
            SearchOptions {
                scope: Scope::Output,
                ..SearchOptions::default()
            },
        );
        assert_eq!(output.hits.len(), 1);
        assert_eq!(output.hits[0].text, "😀 result");
        assert_eq!(output.hits[0].byte_start, 3);
        assert_eq!((output.hits[0].start, output.hits[0].end), (1, 10));
        assert!(output.scan_incomplete);
        assert_eq!(output.unavailable_outputs, 1);
    }
    #[test]
    fn cap_is_separate_from_incomplete_scan_and_does_not_claim_an_exact_cap_is_truncated() {
        let options = SearchOptions {
            scope: Scope::Output,
            ..SearchOptions::default()
        };
        let exact = [record(1, "noop", Some(&"a".repeat(HIT_LIMIT)), None)];
        let result = scan(&exact, "a", options);
        assert_eq!(result.hits.len(), HIT_LIMIT);
        assert!(!result.capped && !result.scan_incomplete);
        let extra = [record(1, "noop", Some(&"a".repeat(HIT_LIMIT + 1)), None)];
        let result = scan(&extra, "a", options);
        assert_eq!(result.hits.len(), HIT_LIMIT);
        assert!(result.capped);
        assert!(!result.scan_incomplete);
    }
    #[test]
    fn byte_and_time_limits_never_invent_truncated_end_or_word_boundary_hits() {
        let rows = [record(1, "foobar", Some("foo bar"), None)];
        for (query, options) in [
            (
                "foo$",
                SearchOptions {
                    regex: true,
                    scope: Scope::Command,
                    ..SearchOptions::default()
                },
            ),
            (
                "foo",
                SearchOptions {
                    whole_word: true,
                    scope: Scope::Command,
                    ..SearchOptions::default()
                },
            ),
        ] {
            let result =
                search_records(&rows, |_| false, query, options, budget(3), HIT_LIMIT).unwrap();
            assert!(result.hits.is_empty());
            assert!(result.scan_incomplete && result.scan_limited);
            assert!(!result.capped);
        }
        let mut expired = budget(1024);
        expired.time_limit = Duration::ZERO;
        let result = search_records(
            &rows,
            |_| false,
            "foo",
            SearchOptions::default(),
            expired,
            HIT_LIMIT,
        )
        .unwrap();
        assert!(result.scan_limited && result.hits.is_empty());
        let cmd = scan(
            &[record(1, "foo", None, None)],
            "foo",
            SearchOptions {
                scope: Scope::Command,
                ..SearchOptions::default()
            },
        );
        assert!(!cmd.scan_incomplete);
        assert_eq!(cmd.unavailable_outputs, 0);
    }
}
