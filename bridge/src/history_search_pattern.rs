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

// Keep the original physical row number in the padding beside the wrap
// flag. After compaction, adjacent entries may be far apart in history.
const _: () = assert!(MAX_CAPTURE_ROWS <= u16::MAX as usize + 1);
const _: () = assert!(std::mem::size_of::<RowStart>() == 8);
#[derive(Debug)]
struct RowStart {
    byte: u32,
    physical: u16,
    wrapped: bool,
}

fn append_row_starts(
    page: &HistoryPage,
    base: usize,
    offsets: &mut Vec<RowStart>,
) -> Result<(), String> {
    // Hard lines have one separator per row boundary. Skip constructing a
    // full cell offset table for the usual case of unwrapped terminal logs.
    if (0..page.row_count).all(|i| page.row(i).is_some_and(|row| !row.wrapped)) {
        let before = offsets.len();
        let hard = |index: usize, byte: usize| RowStart {
            physical: (before + index) as u16,
            byte: byte as u32,
            wrapped: false,
        };
        offsets.push(hard(0, base));
        offsets.extend(
            page.text
                .match_indices('\n')
                .take(page.row_count)
                .enumerate()
                .map(|(row, (i, _))| hard(row + 1, base + i + 1)),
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
    for (index, row) in page.copy_offsets_utf16()?.into_iter().enumerate() {
        let start = *row.first().ok_or(invalid)? as usize;
        let delta = start.checked_sub(units).ok_or(invalid)?;
        bytes += byte_at_utf16(&page.text[bytes..], delta).ok_or(invalid)?;
        offsets.push(RowStart {
            byte: (base + bytes) as u32,
            physical: offsets.len() as u16,
            wrapped: page.row(index).ok_or(invalid)?.wrapped,
        });
        units = start;
    }
    Ok(())
}

fn capture(
    terminal: &Terminal,
    rows: usize,
    mut now: impl FnMut() -> Instant,
) -> Result<(u64, String, Vec<RowStart>), String> {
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
        // A single bounded page already owns the complete capture.
        if count == rows {
            text = page.text;
        } else {
            text.push_str(&page.text);
        }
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
    // Validate against the original snapshot even after dropping unrelated rows.
    extent: Range<u64>,
    revision: u64,
    text: Arc<str>,
    row_offsets: Vec<RowStart>,
    matches: Option<Vec<CachedMatch>>,
    result: mpsc::Receiver<ScanResult>,
    canceled: Arc<AtomicBool>,
}

impl Source {
    // Keep complete logical lines, including the row after a hard newline
    // at the end of a match. No hit can cross a gap between retained spans.
    fn logical_rows(&self, start: u32, end: u32) -> Range<usize> {
        let mut first = self.row_offsets.partition_point(|row| row.byte <= start) - 1;
        while first > 0 && self.row_offsets[first - 1].wrapped {
            first -= 1;
        }
        let mut after = self.row_offsets.partition_point(|row| row.byte <= end);
        while after < self.row_offsets.len() && self.row_offsets[after - 1].wrapped {
            after += 1;
        }
        first..after
    }

    fn span_bytes(&self, rows: &Range<usize>) -> Range<usize> {
        let start = self.row_offsets[rows.start].byte as usize;
        let end = self
            .row_offsets
            .get(rows.end)
            .map_or(self.text.len(), |row| row.byte as usize - 1);
        start..end
    }

    fn compact(&mut self, mut matches: &mut [CachedMatch]) {
        const BUDGET: usize = 64 * 1024;
        let original = self.text.len() + std::mem::size_of_val(&self.row_offsets[..]);
        if matches.len() < 2 || original <= BUDGET || std::mem::size_of_val(matches) > BUDGET {
            return;
        }
        // Bound row lookups on the RPC thread. Dense results still use just
        // two lookups for their enclosing span, even for overlapping matches.
        let mut spans: Vec<Range<usize>> = Vec::new();
        if matches.len() > 256 {
            let end = matches.iter().map(|m| m.end).max().unwrap();
            spans.push(self.logical_rows(matches[0].start, end));
        } else {
            for hit in matches.iter() {
                let span = self.logical_rows(hit.start, hit.end);
                if let Some(last) = spans.last_mut().filter(|last| span.start <= last.end) {
                    last.end = last.end.max(span.end);
                } else {
                    spans.push(span);
                }
            }
        }
        // Join nonadjacent spans at hard breaks only after the scan ends.
        // The separator keeps the same trimming rules for the last row of
        // every span. It is never searched or shown across a gap.
        let row_count: usize = spans.iter().map(Range::len).sum();
        let text_len = spans
            .iter()
            .map(|s| self.span_bytes(s).len())
            .sum::<usize>()
            + spans.len()
            - 1;
        let kept = text_len + row_count * std::mem::size_of::<RowStart>();
        if kept > BUDGET || original - kept < BUDGET {
            return;
        }
        let mut text = String::with_capacity(text_len);
        let mut rows = Vec::with_capacity(row_count);
        for span in spans {
            if !rows.is_empty() {
                text.push('\n');
            }
            let bytes = self.span_bytes(&span);
            let removed = (bytes.start - text.len()) as u32;
            let count = matches.partition_point(|hit| hit.start < bytes.end as u32);
            let (here, rest) = matches.split_at_mut(count);
            for hit in here {
                hit.start -= removed;
                hit.end -= removed;
            }
            matches = rest;
            rows.extend(self.row_offsets[span].iter().map(|row| RowStart {
                byte: row.byte - removed,
                ..*row
            }));
            text.push_str(&self.text[bytes]);
        }
        debug_assert!(matches.is_empty());
        self.text = Arc::from(text);
        self.row_offsets = rows;
    }

    // Row starts are the core's copy boundaries *after* trimming. A hard
    // break contributes one separator outside this window. A soft break
    // contributes none, but its trailing padding may have been trimmed by
    // a later hard break. Reuse that boundary only if the continuation
    // retained text on the same logical line. Otherwise ask the core for
    // the independently cut page.
    fn captured_window(&self, first: usize, last: usize) -> Option<&str> {
        let start = self.row_offsets[first].byte as usize;
        let Some(next) = self.row_offsets.get(last + 1) else {
            return self.text.get(start..);
        };
        let end = next.byte as usize;
        if !self.row_offsets[last].wrapped {
            return self.text.get(start..end)?.strip_suffix('\n');
        }
        if *self.text.as_bytes().get(end)? == b'\n' {
            return None;
        }
        self.text.get(start..end)
    }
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
    worker_error: Option<String>,
}

impl HistorySearch {
    pub fn new(pattern: Regex, overlapping: bool, max_window_bytes: usize) -> Result<Self, String> {
        Ok(Self {
            pattern,
            overlapping,
            max_window_bytes,
            source: None,
            worker_error: None,
        })
    }

    // The worker returns all ranges together. A pending worker and a
    // declined, unconsumed range must never look like a finished scan.
    pub(super) fn exhausted(&self) -> bool {
        self.source
            .as_ref()
            .and_then(|source| source.matches.as_ref())
            .is_some_and(Vec::is_empty)
    }

    pub fn step(
        &mut self,
        terminal: &Terminal,
        windows: &SearchWindows,
    ) -> Result<HistorySearchProgress, String> {
        let extent = terminal.history_extent();
        if self.source.is_none() {
            if let Some(error) = &self.worker_error {
                return Err(error.clone());
            }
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
            let result = match source.result.try_recv() {
                Ok(result) => result,
                Err(mpsc::TryRecvError::Empty) => return Ok(HistorySearchProgress::More),
                Err(mpsc::TryRecvError::Disconnected) => {
                    Err("History search worker stopped.".into())
                }
            };
            match result {
                Ok(mut matches) => {
                    source.compact(&mut matches);
                    source.matches = Some(matches);
                }
                Err(error) => {
                    // The worker sends exactly one result. Preserve its refusal
                    // for this query, but release the capture and row index.
                    self.source = None;
                    self.worker_error = Some(error.clone());
                    return Err(error);
                }
            }
        }
        // A refused window cannot silently drop this hit on the next F3.
        // Consume it only after its page and byte range are both valid.
        let Some(found) = source.matches.as_ref().unwrap().last() else {
            return Ok(HistorySearchProgress::End);
        };
        let range = found.start as usize..found.end as usize;
        let first = source
            .row_offsets
            .partition_point(|row| row.byte <= found.start)
            .saturating_sub(1);
        let mut last = source
            .row_offsets
            .partition_point(|row| row.byte < found.end)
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
        let physical = source.row_offsets[first].physical as u64;
        debug_assert_eq!(
            source.row_offsets[last].physical as u64,
            physical + row_count as u64 - 1
        );
        let key = (source.extent.start + physical, row_count);
        let offset = (extent.end - key.0) as usize - row_count;
        let text = if let Some(id) = windows.index(key) {
            Arc::clone(&windows.pages[id as usize].text)
        } else if let Some(window) = source.captured_window(first, last) {
            if window.len() > self.max_window_bytes {
                return Err("History match exceeds its display byte limit.".into());
            }
            Arc::from(window)
        } else {
            let page = terminal
                .history_page_with_text_limit(offset, row_count, self.max_window_bytes)?
                .ok_or("History match exceeds its display byte limit.")?;
            Arc::from(page.text)
        };
        let base = source.row_offsets[first].byte as usize;
        let local = range.start - base..range.end - base;
        if text.get(local.clone()) != Some(&source.text[range]) {
            return Err("History match changed. Start a new search.".into());
        }
        source.matches.as_mut().unwrap().pop();
        Ok(HistorySearchProgress::Match(HistoryMatch {
            revision: source.revision,
            offset,
            total_rows: (extent.end - extent.start) as usize,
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
        for (index, row) in offsets.iter().enumerate() {
            assert_eq!(row.wrapped, core.row(index).unwrap().wrapped);
        }
        assert_eq!(text, core.text);
        assert_eq!(
            offsets
                .iter()
                .map(|row| text[..row.byte as usize].encode_utf16().count())
                .collect::<Vec<_>>(),
            core.copy_offsets_utf16()
                .unwrap()
                .iter()
                .map(|row| row.first().copied().unwrap_or(0) as usize)
                .collect::<Vec<_>>()
        );
    }
    #[test]
    fn one_page_and_first_spill_keep_exact_separators_and_unicode_offsets() {
        for rows in [1, 127, 128, 129] {
            let mut terminal = Terminal::new(2, 32).unwrap();
            let lines: Vec<_> = (0..rows)
                .map(|i| if i % 2 == 0 { "" } else { "雪🙂" })
                .collect();
            terminal
                .feed(format!("{}\r\n\r\n", lines.join("\r\n")).as_bytes())
                .unwrap();
            assert_eq!(terminal.history_rows(), rows);
            let (revision, text, offsets) = capture(&terminal, rows, Instant::now).unwrap();
            assert_eq!(revision, terminal.history_page(0, 1).unwrap().revision);
            assert_eq!(text, lines.join("\n"));
            assert_eq!(offsets.len(), rows);
            let mut byte = 0;
            for (row, line) in offsets.iter().zip(lines) {
                assert_eq!(row.byte as usize, byte);
                assert!(!row.wrapped);
                byte += line.len() + 1;
            }
        }
    }

    #[test]
    fn hard_windows_match_core_pages_across_capture_boundaries_and_after_append() {
        let mut terminal = Terminal::new(2, 48).unwrap();
        terminal.enable_grapheme_clusters();
        for i in 0..259 {
            let line = match i % 4 {
                0 => "  cache🙂雪\t e\u{301}  ",
                1 => "",
                2 => "\x1b[32mhello\x1b[0m\tend",
                _ => "cache   ",
            };
            terminal.feed(format!("{line}\r\n").as_bytes()).unwrap();
        }
        terminal.feed(b"\r\n").unwrap();
        let mut search = HistorySearch::new(Regex::new("cache").unwrap(), false, 65536).unwrap();
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchProgress::Match(_)
        ));
        terminal.feed(b"appended\r\n").unwrap();
        terminal.resize(3, 12).unwrap();
        let source = search.source.as_ref().unwrap();
        assert_eq!(source.row_offsets.len(), 259);
        check_windows(source, &terminal);
    }

    fn check_windows(source: &Source, terminal: &Terminal) {
        let rows = source.row_offsets.len();
        for first in 0..rows {
            for count in [1, 2, 3, 4, 128] {
                if first + count > rows {
                    continue;
                }
                let offset = terminal.history_rows() - (first + count);
                let page = terminal.history_page(offset, count).unwrap();
                assert_eq!(
                    source.captured_window(first, first + count - 1),
                    Some(page.text.as_str()),
                    "first={first} count={count}"
                );
            }
        }
    }

    #[test]
    fn captured_wrap_boundaries_match_core_pages_after_append_and_resize() {
        let mut terminal = Terminal::new(2, 12).unwrap();
        terminal.enable_grapheme_clusters();
        for _ in 0..26 {
            terminal
                .feed(
                    concat!(
                        "\x1b[32m12345678901\x1b[0m🙂 leading-wide\r\n",
                        "a\tb  \t中文  \r\n",
                        "e\u{301}雪🚀  status folded   tail  \r\n",
                        "\r\n",
                        "single row\r\n",
                    )
                    .as_bytes(),
                )
                .unwrap();
        }
        terminal.feed(b"\r\n").unwrap();
        let mut search = HistorySearch::new(Regex::new("status").unwrap(), false, 65536).unwrap();
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchProgress::Match(_)
        ));
        terminal.feed(b"later\r\n").unwrap();
        terminal.resize(3, 7).unwrap();
        let source = search.source.as_ref().unwrap();
        assert!(source.row_offsets.len() > 128);
        check_windows(source, &terminal);
    }

    #[test]
    fn erased_continuations_require_the_core_page_at_a_soft_boundary() {
        // The wide glyph wraps after a tab. Erasing that continuation
        // lets the hard break trim five spaces off the preceding row,
        // but the one-row search page still needs all five spaces.
        let pattern = Regex::new("123").unwrap();
        for suffix in ["", "later\r\n"] {
            let mut terminal = Terminal::new(2, 9).unwrap();
            terminal
                .feed(format!("123\t雪\r\x1b[2K\r\n{suffix}\r\n").as_bytes())
                .unwrap();
            let mut search = HistorySearch::new(pattern.clone(), false, 65536).unwrap();
            let HistorySearchProgress::Match(hit) = ready(&mut search, &terminal) else {
                panic!("missing soft-wrap match")
            };
            let source = search.source.as_ref().unwrap();
            assert!(source.row_offsets[0].wrapped);
            assert_eq!(source.captured_window(0, 1), Some("123"));
            assert_eq!(source.captured_window(0, 0), None);
            assert_eq!(&*hit.text, "123     ");
        }
    }

    #[test]
    fn refused_window_remains_next_until_its_entire_original_text_fits() {
        let mut terminal = Terminal::new(2, 32).unwrap();
        terminal.feed("hit\r\nhit 雪\r\n\r\n".as_bytes()).unwrap();
        let expected = "hit 雪";
        let mut search =
            HistorySearch::new(Regex::new("hit").unwrap(), false, expected.len() - 1).unwrap();
        let next = |search: &mut HistorySearch| {
            for _ in 0..1000 {
                match search.step(&terminal, &SearchWindows::default()) {
                    Ok(HistorySearchProgress::More) => std::thread::sleep(Duration::from_millis(1)),
                    result => return result,
                }
            }
            panic!("pattern worker deadline")
        };
        for _ in 0..2 {
            assert!(
                matches!(next(&mut search), Err(error) if error.contains("display byte limit"))
            );
        }
        search.max_window_bytes = expected.len();
        assert!(
            matches!(next(&mut search), Ok(HistorySearchProgress::Match(hit)) if &*hit.text == expected)
        );
        assert!(
            matches!(next(&mut search), Ok(HistorySearchProgress::Match(hit)) if &*hit.text == "hit")
        );
    }

    #[test]
    fn clustered_matches_release_unrelated_lines_and_keep_absolute_coordinates() {
        let pattern = Regex::new(r"needle\n").unwrap();
        for prefix in [0, 1200, 2400] {
            let mut terminal = Terminal::new(2, 32).unwrap();
            terminal.set_history_row_limit(4096);
            let filler = b"ordinary output record\r\n";
            terminal.feed(&filler.repeat(prefix)).unwrap();
            terminal
                .feed("🙂 needle\r\nfirst\r\nsecond needle\r\nlast\r\n".as_bytes())
                .unwrap();
            terminal.feed(&filler.repeat(2400 - prefix)).unwrap();
            terminal.feed(b"\r\n").unwrap();
            assert_eq!(terminal.history_rows(), 2404);
            let mut search = HistorySearch::new(pattern.clone(), false, 65536).unwrap();
            for (row, expected) in [
                (prefix + 2, "second needle\nlast"),
                (prefix, "🙂 needle\nfirst"),
            ] {
                let HistorySearchProgress::Match(hit) = ready(&mut search, &terminal) else {
                    panic!("missing clustered result")
                };
                assert_eq!(&*hit.text, expected);
                assert_eq!(&hit.text[hit.range], "needle\n");
                assert_eq!(hit.total_rows, terminal.history_rows());
                assert_eq!(hit.offset, terminal.history_rows() - row - 2);
                let source = search.source.as_ref().unwrap();
                assert_eq!(source.row_offsets.len(), 4);
                assert_eq!(&*source.text, "🙂 needle\nfirst\nsecond needle\nlast");
                terminal.feed(b"appended needle\r\n").unwrap();
            }
            assert!(matches!(
                ready(&mut search, &terminal),
                HistorySearchProgress::End
            ));
        }
    }

    #[test]
    fn clustered_soft_wrap_keeps_its_complete_logical_line_and_expiry_guard() {
        let mut terminal = Terminal::new(2, 8).unwrap();
        terminal.set_history_row_limit(10000);
        terminal.feed(&b"plain\r\n".repeat(6000)).unwrap();
        terminal.feed(b"12345678abc abc\r\n\r\n").unwrap();
        let mut search = HistorySearch::new(Regex::new("abc").unwrap(), false, 65536).unwrap();
        let HistorySearchProgress::Match(hit) = ready(&mut search, &terminal) else {
            panic!("missing wrapped result")
        };
        assert_eq!(&*hit.text, "abc abc");
        assert_eq!(hit.range, 4..7);
        let source = search.source.as_ref().unwrap();
        assert_eq!(source.row_offsets.len(), 2);
        assert_eq!(&*source.text, "12345678abc abc");
        terminal.set_history_row_limit(6001);
        assert!(search.step(&terminal, &SearchWindows::default()).is_err());
    }

    #[test]
    fn scattered_matches_preserve_hard_breaks_and_original_rows_after_append() {
        let mut terminal = Terminal::new(2, 32).unwrap();
        terminal.set_history_row_limit(4096);
        let gap = b"ordinary output record\r\n".repeat(1200);
        for _ in 0..2 {
            terminal.feed("🙂 needle\r\nend\r\n".as_bytes()).unwrap();
            terminal.feed(&gap).unwrap();
        }
        terminal.feed(b"needle\r\n\r\n\r\n").unwrap();
        assert_eq!(terminal.history_rows(), 2406);
        let mut search =
            HistorySearch::new(Regex::new(r"needle\n").unwrap(), false, 65536).unwrap();
        for row in [2404, 1202, 0] {
            let HistorySearchProgress::Match(hit) = ready(&mut search, &terminal) else {
                panic!("missing scattered result")
            };
            assert_eq!(hit.row_count, 2);
            assert_eq!(hit.offset, terminal.history_rows() - row - 2);
            assert_eq!(
                &*hit.text,
                if row == 2404 {
                    "needle\n"
                } else {
                    "🙂 needle\nend"
                }
            );
            assert_eq!(&hit.text[hit.range], "needle\n");
            let source = search.source.as_ref().unwrap();
            assert_eq!(source.row_offsets.len(), 6);
            assert_eq!(&*source.text, "🙂 needle\nend\n🙂 needle\nend\nneedle\n");
            terminal.feed(b"appended needle\r\n").unwrap();
        }
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchProgress::End
        ));
    }

    #[test]
    fn scattered_overlapping_matches_keep_soft_wraps_and_expire_on_eviction() {
        let mut terminal = Terminal::new(2, 8).unwrap();
        terminal.set_history_row_limit(10000);
        terminal.feed(b"123456aaaa\r\n").unwrap();
        terminal.feed(&b"plain\r\n".repeat(6000)).unwrap();
        terminal.feed(b"123456aaaa\r\n\r\n").unwrap();
        let mut search = HistorySearch::new(Regex::new("aaa").unwrap(), true, 65536).unwrap();
        for (offset, start) in [(0, 7), (0, 6), (6002, 7)] {
            let HistorySearchProgress::Match(hit) = ready(&mut search, &terminal) else {
                panic!("missing wrapped result")
            };
            assert_eq!(hit.row_count, 2);
            assert_eq!(hit.offset, offset);
            assert_eq!(&*hit.text, "123456aaaa");
            assert_eq!(hit.range, start..start + 3);
            let source = search.source.as_ref().unwrap();
            assert_eq!(source.row_offsets.len(), 4);
            assert_eq!(&*source.text, "123456aaaa\n123456aaaa");
        }
        terminal.set_history_row_limit(6003);
        assert!(search.step(&terminal, &SearchWindows::default()).is_err());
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
            let progress = search.step(terminal, &SearchWindows::default()).unwrap();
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
        let mut windows = SearchWindows::default();
        windows.insert(super::super::MatchWindow {
            first: terminal.history_extent().start,
            row_count: 1,
            revision: newer.revision,
            text: Arc::clone(&newer.text),
        });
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
    fn failed_worker_releases_capture_and_repeats_the_original_error_after_append() {
        let mut terminal = Terminal::new(2, 32).unwrap();
        terminal.feed(b"before\r\n\r\n").unwrap();
        let windows = SearchWindows::default();
        let pattern = Regex::new("after").unwrap();
        for failure in [
            Some("History pattern exceeded its scan time budget. Refine the expression."),
            Some("History pattern exceeds its 65,536-match limit. Refine the expression."),
            None,
        ] {
            let mut search = HistorySearch::new(pattern.clone(), false, 65536).unwrap();
            // Hold the sender to exercise a pending poll, then terminate it
            // deterministically with a refusal or an unexpected disconnect.
            let (sender, result) = mpsc::sync_channel(1);
            let (revision, text, row_offsets) =
                capture(&terminal, terminal.history_rows(), Instant::now).unwrap();
            let text: Arc<str> = Arc::from(text);
            let retained = Arc::downgrade(&text);
            search.source = Some(Source {
                extent: terminal.history_extent(),
                revision,
                text,
                row_offsets,
                matches: None,
                result,
                canceled: Arc::new(AtomicBool::new(false)),
            });
            assert!(matches!(
                search.step(&terminal, &windows).unwrap(),
                HistorySearchProgress::More
            ));
            if let Some(reason) = failure {
                sender.send(Err(reason.into())).unwrap();
            }
            drop(sender);
            let expected = failure.unwrap_or("History search worker stopped.");
            assert_eq!(search.step(&terminal, &windows).unwrap_err(), expected);
            terminal.feed(b"after\r\n").unwrap();
            for _ in 0..2 {
                assert_eq!(search.step(&terminal, &windows).unwrap_err(), expected);
            }
            assert!(retained.upgrade().is_none());
        }
        let mut fresh = HistorySearch::new(pattern, false, 65536).unwrap();
        assert!(matches!(
            ready(&mut fresh, &terminal),
            HistorySearchProgress::Match(hit) if &hit.text[hit.range.clone()] == "after"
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
