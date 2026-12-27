//! Pattern search over one bounded immutable retained-history capture.
use std::{
    ops::Range,
    sync::{
        atomic::{AtomicBool, AtomicUsize, Ordering},
        mpsc, Arc,
    },
    time::{Duration, Instant},
};

use super::{byte_at_utf16, SearchWindows};
use jterm_engine::history_search::{HistoryMatch, HistorySearchProgress};
use jterm_engine::terminal::{HistoryPage, Terminal};
use regex::Regex;

// Capture rows, bytes, wall time and regex automata have independent bounds.
// Pages stay within the core 128-row guard. All scan offsets are UTF-8 bytes.
const MAX_CAPTURE_BYTES: usize = 8 * 1024 * 1024;
const MAX_CAPTURE_ROWS: usize = crate::protocol_v4::MAX_PROJECTED_HISTORY_ROWS;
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

fn append_row_starts(
    page: &HistoryPage,
    base: usize,
    offsets: &mut Vec<usize>,
) -> Result<(), String> {
    // Hard lines have one separator per row boundary. Skip constructing a
    // full cell offset table for the usual case of unwrapped terminal logs.
    if (0..page.row_count).all(|i| page.row(i).is_some_and(|row| !row.wrapped)) {
        let before = offsets.len();
        offsets.push(base);
        offsets.extend(
            page.text
                .match_indices('\n')
                .take(page.row_count)
                .map(|(i, _)| base + i + 1),
        );
        if offsets.len() - before == page.row_count {
            return Ok(());
        }
        offsets.truncate(before);
    }

    // Wrapped rows can have trimmed padding, wide glyphs and synthetic gaps.
    // Use the engine's copy boundaries, advancing once through the page.
    let (mut units, mut bytes) = (0, 0);
    let invalid = "Invalid history row offset.";
    for row in page.copy_offsets_utf16()? {
        let start = *row.first().ok_or(invalid)? as usize;
        let delta = start.checked_sub(units).ok_or(invalid)?;
        bytes += byte_at_utf16(&page.text[bytes..], delta).ok_or(invalid)?;
        offsets.push(base + bytes);
        units = start;
    }
    Ok(())
}

fn capture(
    terminal: &Terminal,
    rows: usize,
    mut now: impl FnMut() -> Instant,
) -> Result<(u64, String, Vec<usize>), String> {
    let until = now() + SCAN_BUDGET;
    let mut text = String::new();
    let mut offsets = Vec::with_capacity(rows);
    let mut revision = 0;
    let mut first = 0;
    loop {
        // Check after the last page too, before handing the capture to a worker.
        if now() >= until {
            return Err("History capture exceeded its time budget.".into());
        }
        if first == rows {
            break;
        }
        let mut count = (rows - first).min(128);
        let mut page = terminal
            .history_page_with_text_limit(rows - first - count, count, MAX_CAPTURE_BYTES)?
            .ok_or("History search exceeds its 8 MiB capture limit.")?;
        // The public core copy API owns trimming of printed/tab padding and
        // synthetic gaps. End batches only at a hard break so no soft-wrap
        // suffix is independently trimmed or assigned the wrong row offset.
        if first + count < rows && page.row(count - 1).is_some_and(|row| row.wrapped) {
            count = (0..count)
                .rfind(|&index| page.row(index).is_some_and(|row| !row.wrapped))
                .map(|index| index + 1)
                .ok_or(concat!(
                    "History pattern capture reached a logical line longer than ",
                    "128 physical rows. Use literal search."
                ))?;
            page = terminal
                .history_page_with_text_limit(rows - first - count, count, MAX_CAPTURE_BYTES)?
                .ok_or("History search exceeds its 8 MiB capture limit.")?;
        }
        if text
            .len()
            .checked_add(page.text.len())
            .and_then(|size| size.checked_add(usize::from(first + count < rows)))
            .is_none_or(|size| size > MAX_CAPTURE_BYTES)
        {
            return Err("History search exceeds its 8 MiB capture limit.".into());
        }
        append_row_starts(&page, text.len(), &mut offsets)?;
        text.push_str(&page.text);
        revision = page.revision;
        first += count;
        if first < rows {
            text.push('\n');
        }
    }
    Ok((revision, text, offsets))
}

// The capture limit is below u32::MAX. Keep only the regex engine's byte
// range and convert to browser coordinates for the selected window.
type CachedMatch = Range<u32>;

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
            matches.push(hit.start() as u32..hit.end() as u32);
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

    pub fn step(
        &mut self,
        terminal: &Terminal,
        windows: &SearchWindows,
    ) -> Result<HistorySearchProgress, String> {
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
            let (revision, text, row_offsets) = capture(terminal, rows, Instant::now)?;
            let text: Arc<str> = Arc::from(text);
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
                revision,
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
        let range = found.start as usize..found.end as usize;
        let first = source
            .row_offsets
            .partition_point(|offset| *offset <= range.start)
            .saturating_sub(1);
        let mut last = source
            .row_offsets
            .partition_point(|offset| *offset < range.end)
            .saturating_sub(1)
            .max(first);
        // The engine only emits a hard newline *between* captured rows.
        // Include its following row, but never extend a soft-wrap match.
        if source.text[..range.end].ends_with('\n') && last + 1 < source.row_offsets.len() {
            last += 1;
        }
        let row_count = last - first + 1;
        if row_count > 128 {
            return Err(
                "History match exceeds its 128-row display limit. Refine the expression.".into(),
            );
        }
        let newer_rows = (extent.end - source.extent.end) as usize;
        let offset = source.row_offsets.len() - last - 1 + newer_rows;
        let key = (source.extent.start + first as u64, row_count);
        let text = if let Some(text) = windows.get(&key) {
            Arc::clone(text)
        } else {
            let page = terminal
                .history_page_with_text_limit(offset, row_count, self.max_window_bytes)?
                .ok_or("History match exceeds its display byte limit.")?;
            Arc::from(page.text)
        };
        let base = source.row_offsets[first];
        let local = range.start - base..range.end - base;
        if text.get(local.clone()) != Some(&source.text[range]) {
            return Err("History match changed. Start a new search.".into());
        }
        Ok(HistorySearchProgress::Match(HistoryMatch {
            revision: source.revision,
            offset,
            total_rows: source.row_offsets.len() + newer_rows,
            row_count,
            text,
            range: local,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_checks_its_deadline_after_the_final_page() {
        let mut terminal = Terminal::new(2, 8).unwrap();
        terminal.feed(b"log\r\n\r\n").unwrap();
        assert_eq!(terminal.history_rows(), 1);
        let start = Instant::now();
        let mut clock = [start, start, start + SCAN_BUDGET].into_iter();
        assert_eq!(
            capture(&terminal, 1, || clock.next().unwrap()).unwrap_err(),
            "History capture exceeded its time budget."
        );
    }

    #[test]
    fn bounded_batch_capture_matches_core_copy_with_tabs_clusters_and_wrapped_padding() {
        let mut terminal = Terminal::new(2, 8).unwrap();
        terminal.enable_grapheme_clusters();
        terminal
            .feed("中e\u{301}🙂  \r\nab\t \r\nlong-line-wrap-tail\r\n\r\n".as_bytes())
            .unwrap();
        let rows = terminal.history_rows();
        let core = terminal.history_page(0, rows).unwrap();
        let (_, text, offsets) = capture(&terminal, rows, Instant::now).unwrap();
        assert_eq!(text, core.text);
        assert_eq!(
            offsets
                .iter()
                .map(|&byte| text[..byte].encode_utf16().count())
                .collect::<Vec<_>>(),
            core.copy_offsets_utf16()
                .unwrap()
                .iter()
                .map(|row| row.first().copied().unwrap_or(0) as usize)
                .collect::<Vec<_>>()
        );
    }
    #[test]
    fn regex_capture_reaches_older_than1024_rows_with_core_bounded_pages() {
        let mut terminal = Terminal::new(2, 32).unwrap();
        terminal.set_history_row_limit(4096);
        terminal.feed(b"OLDEST-NEEDLE\r\n").unwrap();
        for index in 0..1300 {
            terminal
                .feed(format!("ordinary-{index:04}\r\n").as_bytes())
                .unwrap();
        }
        assert!(terminal.history_rows() > 1024);
        let mut search = HistorySearch::new(
            Regex::new("OLDEST.NEEDLE").unwrap(),
            false,
            crate::protocol::MAX_HISTORY_SNAPSHOT_BYTES,
        )
        .unwrap();
        let HistorySearchProgress::Match(found) = ready(&mut search, &terminal) else {
            panic!("oldest regex match missing");
        };
        assert_eq!(&found.text[found.range], "OLDEST-NEEDLE");
        assert!(found.offset > 1024);
    }

    fn ready(search: &mut HistorySearch, terminal: &Terminal) -> HistorySearchProgress {
        for _ in 0..1000 {
            let progress = search.step(terminal, &SearchWindows::new()).unwrap();
            if !matches!(progress, HistorySearchProgress::More) {
                return progress;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        panic!("worker deadline");
    }

    #[test]
    fn same_row_hits_reuse_the_cached_text_after_append_and_expire_on_clear() {
        let mut terminal = Terminal::new(2, 9).unwrap();
        terminal.feed("🙂雪ab雪cd尾\r\n\r\n".as_bytes()).unwrap();
        let mut search = HistorySearch::new(Regex::new("雪.").unwrap(), false, 65536).unwrap();
        let HistorySearchProgress::Match(newer) = ready(&mut search, &terminal) else {
            panic!("missing newer hit");
        };
        assert_eq!(&newer.text[newer.range], "雪c");
        // A match ending exactly at a soft wrap needs just the original row.
        assert_eq!(newer.row_count, 1);
        let key = (terminal.history_extent().start, 1);
        let windows = SearchWindows::from([(key, Arc::clone(&newer.text))]);
        terminal.feed(b"added\r\n").unwrap();
        let HistorySearchProgress::Match(older) = search.step(&terminal, &windows).unwrap() else {
            panic!("missing older hit");
        };
        assert_eq!(older.offset, newer.offset + 1);
        assert_eq!(&older.text[older.range], "雪a");
        assert!(Arc::ptr_eq(&older.text, &newer.text));
        terminal.feed(b"\x1b[3J").unwrap();
        assert!(search.step(&terminal, &windows).is_err());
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
        assert_eq!(matches[0], 0..10);
        let result = scan(
            Regex::new("a").unwrap(),
            false,
            Arc::from("a".repeat(MAX_MATCHES + 1)),
            canceled,
        );
        assert!(result.err().unwrap().contains("65,536-match limit"));
    }
}
