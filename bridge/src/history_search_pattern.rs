//! Pattern search over one bounded immutable retained-history capture.
use std::{
    ops::Range,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant},
};

use jterm_engine::history_search::{HistoryMatch, HistorySearchProgress};
use jterm_engine::terminal::Terminal;
use regex::Regex;

// The engine retains at most 1024 archive rows for Aether. Both capture bytes
// and regex automata have independent limits; oversized archives fail visibly.
const MAX_CAPTURE_BYTES: usize = 8 * 1024 * 1024;
const MAX_CAPTURE_ROWS: usize = 1024;
const MAX_MATCHES: usize = 65_536;
const MAX_PATTERN_WORKERS: usize = 8;
const SCAN_BUDGET: Duration = Duration::from_millis(250);

static PATTERN_WORKERS: AtomicUsize = AtomicUsize::new(0);

struct ScanPermit;

impl ScanPermit {
    fn acquire() -> Result<Self, &'static str> {
        PATTERN_WORKERS
            .try_update(Ordering::Relaxed, Ordering::Relaxed, |active| {
                (active < MAX_PATTERN_WORKERS).then_some(active + 1)
            })
            .map(|_| Self)
            .map_err(|_| "History pattern workers are busy. Retry in a moment.")
    }
}

impl Drop for ScanPermit {
    fn drop(&mut self) {
        PATTERN_WORKERS.fetch_sub(1, Ordering::Relaxed);
    }
}

struct CachedMatch {
    bytes: Range<u32>,
    units: Range<u32>,
}

type ScanResult = Result<Vec<CachedMatch>, String>;

fn scan(
    pattern: Regex,
    overlapping: bool,
    text: Arc<str>,
    canceled: Arc<AtomicBool>,
) -> ScanResult {
    let deadline = Instant::now() + SCAN_BUDGET;
    let mut matches = Vec::new();
    let mut cursor = 0;
    let mut previous_start = 0;
    let mut start_units = 0;
    while cursor <= text.len() {
        if canceled.load(Ordering::Relaxed) {
            return Err("History search canceled.".into());
        }
        if Instant::now() >= deadline {
            return Err(
                "History pattern exceeded its scan time budget. Refine the expression.".into(),
            );
        }
        let Some(hit) = pattern.find_at(&text, cursor) else {
            break;
        };
        if !hit.is_empty() {
            if matches.len() == MAX_MATCHES {
                return Err(
                    "History pattern exceeds its 65,536-match limit. Refine the expression.".into(),
                );
            }
            start_units += text[previous_start..hit.start()].encode_utf16().count();
            let end_units = start_units + text[hit.range()].encode_utf16().count();
            matches.push(CachedMatch {
                bytes: hit.start() as u32..hit.end() as u32,
                units: start_units as u32..end_units as u32,
            });
            previous_start = hit.start();
        }
        if overlapping || hit.is_empty() {
            let Some(next) = text[hit.start()..].chars().next() else {
                break;
            };
            cursor = hit.start() + next.len_utf8();
        } else {
            cursor = hit.end();
        }
    }
    if Instant::now() >= deadline {
        return Err("History pattern exceeded its scan time budget. Refine the expression.".into());
    }
    Ok(matches)
}

struct Source {
    extent: Range<u64>,
    revision: u64,
    text: Arc<str>,
    row_offsets: Vec<usize>,
    matches: Option<Vec<CachedMatch>>,
    result: mpsc::Receiver<ScanResult>,
    canceled: Arc<AtomicBool>,
}

impl Drop for Source {
    fn drop(&mut self) {
        self.canceled.store(true, Ordering::Relaxed);
    }
}

pub struct HistorySearch {
    pattern: Regex,
    overlapping: bool,
    max_window_bytes: usize,
    source: Option<Source>,
}

impl HistorySearch {
    pub fn new(pattern: Regex, overlapping: bool, max_window_bytes: usize) -> Result<Self, String> {
        Ok(Self {
            pattern,
            overlapping,
            max_window_bytes,
            source: None,
        })
    }

    pub fn step(&mut self, terminal: &Terminal) -> Result<HistorySearchProgress, String> {
        let extent = terminal.history_extent();
        if self.source.is_none() {
            let rows = terminal.history_rows();
            if rows == 0 {
                return Ok(HistorySearchProgress::End);
            }
            if rows > MAX_CAPTURE_ROWS {
                return Err("History search exceeds its retained-row limit.".into());
            }
            let permit = ScanPermit::acquire()?;
            let page = terminal
                .history_page_with_text_limit(0, rows, MAX_CAPTURE_BYTES)?
                .ok_or("History search exceeds its 8 MiB capture limit.")?;
            let row_offsets = page
                .copy_offsets_utf16()?
                .iter()
                .map(|row| row.first().copied().unwrap_or(0) as usize)
                .collect();
            let text: Arc<str> = Arc::from(page.text);
            let canceled = Arc::new(AtomicBool::new(false));
            let (sender, result) = mpsc::sync_channel(1);
            let scan_text = text.clone();
            let scan_canceled = canceled.clone();
            let pattern = self.pattern.clone();
            let overlapping = self.overlapping;
            std::thread::Builder::new()
                .name("history-pattern-search".into())
                .spawn(move || {
                    let _permit = permit;
                    let _ = sender.send(scan(pattern, overlapping, scan_text, scan_canceled));
                })
                .map_err(|error| format!("Unable to start history search: {error}"))?;
            self.source = Some(Source {
                extent: extent.clone(),
                revision: page.revision,
                text,
                row_offsets,
                matches: None,
                result,
                canceled,
            });
        }
        let source = self.source.as_mut().unwrap();
        if extent.start != source.extent.start || extent.end < source.extent.end {
            return Err("History changed. Start a new search.".into());
        }
        if source.matches.is_none() {
            match source.result.try_recv() {
                Ok(result) => source.matches = Some(result?),
                Err(mpsc::TryRecvError::Empty) => return Ok(HistorySearchProgress::More),
                Err(mpsc::TryRecvError::Disconnected) => {
                    return Err("History search worker stopped.".into())
                }
            }
        }
        let Some(found) = source.matches.as_mut().unwrap().pop() else {
            return Ok(HistorySearchProgress::End);
        };
        let range = found.bytes.start as usize..found.bytes.end as usize;
        let start_units = found.units.start as usize;
        let end_units = found.units.end as usize;
        let first = source
            .row_offsets
            .partition_point(|offset| *offset <= start_units)
            .saturating_sub(1);
        let last = source
            .row_offsets
            .partition_point(|offset| *offset < end_units)
            .saturating_sub(1)
            .max(first);
        let row_count = last - first + 1;
        let newer_rows = (extent.end - source.extent.end) as usize;
        let offset = source.row_offsets.len() - last - 1 + newer_rows;
        let page = terminal
            .history_page_with_text_limit(offset, row_count, self.max_window_bytes)?
            .ok_or("History match exceeds its display byte limit.")?;
        let start = start_units - source.row_offsets[first];
        let end = end_units - source.row_offsets[first];
        let units: Vec<_> = page.text.encode_utf16().collect();
        if units
            .get(start..end)
            .and_then(|matched| String::from_utf16(matched).ok())
            .as_deref()
            != Some(&source.text[range])
        {
            return Err("History match changed. Start a new search.".into());
        }
        // Transport byte ranges are converted to UTF-16 by the adapter.
        let byte_start = String::from_utf16(&units[..start])
            .map_err(|_| "invalid history match")?
            .len();
        let byte_end = byte_start
            + String::from_utf16(&units[start..end])
                .map_err(|_| "invalid history match")?
                .len();
        Ok(HistorySearchProgress::Match(HistoryMatch {
            revision: source.revision,
            offset,
            total_rows: source.row_offsets.len() + newer_rows,
            row_count,
            text: Arc::from(page.text),
            range: byte_start..byte_end,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ready(search: &mut HistorySearch, terminal: &Terminal) -> HistorySearchProgress {
        for _ in 0..1000 {
            let progress = search.step(terminal).unwrap();
            if !matches!(progress, HistorySearchProgress::More) {
                return progress;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        panic!("worker deadline");
    }

    #[test]
    fn many_matches_are_cached_once_and_older_navigation_does_not_rescan() {
        let mut terminal = Terminal::new(2, 64).unwrap();
        terminal
            .feed(format!("{}\r\n\r\n", "a ".repeat(512)).as_bytes())
            .unwrap();
        let mut search = HistorySearch::new(Regex::new("a").unwrap(), false, 65536).unwrap();
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchProgress::Match(_)
        ));
        assert_eq!(
            search
                .source
                .as_ref()
                .unwrap()
                .matches
                .as_ref()
                .unwrap()
                .len(),
            511
        );
        // Any accidental rescan would now lose every remaining match.
        search.pattern = Regex::new("absent").unwrap();
        for remaining in (0..511).rev() {
            assert!(matches!(
                ready(&mut search, &terminal),
                HistorySearchProgress::Match(_)
            ));
            assert_eq!(
                search
                    .source
                    .as_ref()
                    .unwrap()
                    .matches
                    .as_ref()
                    .unwrap()
                    .len(),
                remaining
            );
        }
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchProgress::End
        ));
    }

    #[test]
    fn scan_preserves_hard_newlines_and_reports_cache_overflow() {
        let canceled = Arc::new(AtomicBool::new(false));
        let text: Arc<str> = Arc::from("error\ncode");
        let matches = scan(
            Regex::new(r"error\s+code").unwrap(),
            false,
            text,
            canceled.clone(),
        )
        .unwrap();
        assert_eq!(matches[0].bytes, 0..10);
        let result = scan(
            Regex::new("a").unwrap(),
            false,
            Arc::from("a".repeat(MAX_MATCHES + 1)),
            canceled,
        );
        assert!(result.err().unwrap().contains("65,536-match limit"));
    }
}
