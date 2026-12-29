#[path = "history_search_pattern.rs"]
mod pattern;
// Aether transport for shared retained-history search.
use crate::{
    live::HistorySnapshot, protocol::MAX_HISTORY_SNAPSHOT_BYTES, semantic::Attachment, semantic_v4,
};
use jterm_engine::{
    history_reflow::HistoryAnchor,
    history_search::{
        validate_query, HistoryMatch, HistorySearch as EngineSearch, HistorySearchProgress,
    },
    terminal::Terminal,
};
use std::{
    collections::BTreeMap,
    num::NonZeroU32,
    ops::Range,
    sync::Arc,
    time::{Duration, Instant},
};

#[derive(Debug, Clone, Copy, Default, serde::Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum SearchDirection {
    #[default]
    Older,
    Newer,
    Oldest,
    Newest,
}

impl SearchDirection {
    pub(crate) fn seeks_edge(self) -> bool {
        matches!(self, Self::Oldest | Self::Newest)
    }
}

#[derive(Debug, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct HistorySearchRequest {
    pub(crate) id: u32,
    pub(crate) query: String,
    pub(crate) restart: bool,
    #[serde(default)]
    pub(crate) direction: SearchDirection,
    #[serde(default = "default_match_case")]
    pub(crate) match_case: bool,
    #[serde(default)]
    pub(crate) regex: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub(crate) whole_word: bool,
    /// The one projected window already validated for this search, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) reuse_page: Option<NonZeroU32>,
}

fn default_match_case() -> bool {
    true
}

impl HistorySearchRequest {
    pub(crate) fn validate(&self) -> Result<(), String> {
        if self.id == 0 {
            return Err("history search id must be positive".into());
        }
        if self.restart && self.reuse_page.is_some() {
            return Err("a new history search cannot reuse a previous page".into());
        }
        if self.restart && self.direction.seeks_edge() {
            return Err("select a history match before jumping".into());
        }
        validate_query(&self.query)?;
        Ok(())
    }
}

#[derive(Debug, serde::Serialize, serde::Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum HistorySearchResponse {
    Match {
        id: u32,
        epoch: u32,
        snapshot: HistorySnapshot,
        #[serde(skip_serializing_if = "Option::is_none")]
        projection: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        page_id: Option<NonZeroU32>,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        can_seek: bool,
        start: usize,
        end: usize,
        position: usize,
        found: usize,
        complete: bool,
    },
    PageMatch {
        id: u32,
        epoch: u32,
        owner: Attachment,
        page_id: NonZeroU32,
        start: usize,
        end: usize,
        position: usize,
        found: usize,
        complete: bool,
    },
    More {
        id: u32,
        epoch: u32,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        pending: bool,
    },
    End {
        id: u32,
        epoch: u32,
        found: usize,
        complete: bool,
    },
}

// A page can supply thousands of hits. Keep its absolute physical rows,
// revision and text only once, even if output arrives between those hits.
struct MatchWindow {
    first: u64,
    row_count: usize,
    revision: u64,
    text: Arc<str>,
}

#[derive(Default)]
struct SearchWindows {
    pages: Vec<MatchWindow>,
    by_rows: BTreeMap<(u64, usize), u32>,
}

impl SearchWindows {
    fn index(&self, key: (u64, usize)) -> Option<u32> {
        // Consecutive hits on one page don't need another tree lookup.
        if let Some(page) = self.pages.last() {
            if (page.first, page.row_count) == key {
                return Some((self.pages.len() - 1) as u32);
            }
        }
        self.by_rows.get(&key).copied()
    }

    fn insert(&mut self, page: MatchWindow) -> u32 {
        let id = self.pages.len() as u32;
        self.by_rows.insert((page.first, page.row_count), id);
        self.pages.push(page);
        id
    }
}

// There are at most 65,536 pages. Byte offsets are bounded by the
// snapshot limit, including any literal cross-window lookahead.
const _: () = assert!(MAX_HISTORY_SNAPSHOT_BYTES <= u32::MAX as usize);
struct SavedMatch {
    page: u32,
    start: u32,
    end: u32,
}

impl SavedMatch {
    fn range(&self) -> Range<usize> {
        self.start as usize..self.end as usize
    }
}

const HISTORY_CHANGED: &str = "History changed. Start a new search.";
const MAX_NAVIGATION_BYTES: usize = 8 * 1024 * 1024;
// Use only spare navigation space. Larger projections bypass the cache.
const MAX_CACHED_PROJECTION_BYTES: usize = 256 * 1024;

#[derive(PartialEq)]
struct ProjectionKey {
    owner: Attachment,
    version: u8,
    compact_offsets: bool,
    search_revision: u64,
    paint_revision: u64,
    offset: usize,
    row_count: usize,
    total_rows: usize,
}

enum Delivery {
    Full(String, Option<NonZeroU32>),
    Reuse(Attachment, NonZeroU32),
}

#[derive(Clone, Copy)]
struct Selection {
    index: usize,
    utf16_start: usize,
    utf16_end: usize,
}

pub(crate) struct HistorySearch {
    pub(crate) id: u32,
    query: String,
    match_case: bool,
    regex: bool,
    whole_word: bool,
    search: SearchCursor,
    matches: Vec<SavedMatch>,
    windows: SearchWindows,
    projection: Option<(ProjectionKey, Arc<str>)>,
    // Never rewind when a window is evicted. IDs belong to one search and
    // a late acknowledgement must not identify a different painted page.
    page_sequence: u32,
    retained_bytes: usize,
    source: Option<std::ops::Range<u64>>,
    selected: Option<Selection>,
}

enum SearchCursor {
    Literal(EngineSearch),
    Pattern(pattern::HistorySearch),
    // The scanner consumed a hit we cannot retain. Never step past it
    // or report this truncated set as complete, even after a retry.
    Limited(&'static str),
    Expired,
    Complete,
}

enum Target {
    Index(usize),
    More { pending: bool },
    End,
}

// Bound each RPC, even if the cached text is very dense or the query is
// absent. Poll workers separately. Never spin on a pending regex scan.
const SCAN_WINDOWS: usize = 8;
const SEEK_BATCH: usize = 256;
const SEEK_QUANTUM: usize = 16;
const SCAN_BUDGET: Duration = Duration::from_millis(4);

fn utf16_len(text: &str) -> usize {
    if text.is_ascii() {
        text.len()
    } else {
        text.encode_utf16().count()
    }
}

/// Resolve a browser offset without materializing UTF-16 or splitting a scalar.
fn byte_at_utf16(text: &str, mut units: usize) -> Option<usize> {
    if text.as_bytes().get(..units)?.is_ascii() {
        return Some(units);
    }
    let mut chars = text.char_indices();
    while units != 0 {
        units = units.checked_sub(chars.next()?.1.len_utf16())?;
    }
    Some(chars.offset())
}

fn compile_pattern(request: &HistorySearchRequest) -> Result<regex::Regex, String> {
    let compile = |pattern: &str| {
        regex::RegexBuilder::new(pattern)
            .case_insensitive(!request.match_case)
            .size_limit(1 << 20)
            .dfa_size_limit(1 << 20)
            .build()
            .map_err(|error| format!("Invalid history search pattern: {error}"))
    };
    let expression = if request.regex {
        request.query.clone()
    } else {
        regex::escape(&request.query)
    };
    if !request.whole_word {
        return compile(&expression);
    }
    // Match completed-command search on the original Unicode text. Validate
    // groups before wrapping, so an unmatched ')' cannot close our group.
    if request.regex {
        compile(&expression)?;
    }
    compile(&format!(r"\b(?:{expression})\b"))
}

impl HistorySearch {
    #[cfg(test)]
    pub(crate) fn first_page_weak(&self) -> std::sync::Weak<str> {
        Arc::downgrade(&self.windows.pages[0].text)
    }

    #[cfg(test)]
    pub(crate) fn new(id: u32, query: String) -> Result<Self, String> {
        Self::with_options(id, query, true, false)
    }

    #[cfg(test)]
    fn with_options(id: u32, query: String, match_case: bool, regex: bool) -> Result<Self, String> {
        Self::start(&HistorySearchRequest {
            id,
            query,
            match_case,
            regex,
            whole_word: false,
            restart: true,
            direction: SearchDirection::Older,
            reuse_page: None,
        })
    }

    pub(crate) fn start(request: &HistorySearchRequest) -> Result<Self, String> {
        request.validate()?;
        let search = if request.match_case && !request.regex && !request.whole_word {
            SearchCursor::Literal(EngineSearch::new(
                request.query.clone(),
                MAX_HISTORY_SNAPSHOT_BYTES,
            )?)
        } else {
            SearchCursor::Pattern(pattern::HistorySearch::new(
                compile_pattern(request)?,
                !request.regex,
                MAX_HISTORY_SNAPSHOT_BYTES,
            )?)
        };
        Ok(Self {
            id: request.id,
            query: request.query.clone(),
            match_case: request.match_case,
            regex: request.regex,
            whole_word: request.whole_word,
            search,
            matches: Vec::new(),
            windows: SearchWindows::default(),
            projection: None,
            page_sequence: 0,
            retained_bytes: 0,
            source: None,
            selected: None,
        })
    }

    // Each shared window is immutable. Use the last delivered match as a
    // checkpoint so dense navigation walks the gaps, not the whole prefix.
    fn utf16_range(&self, found: &HistoryMatch) -> (usize, usize) {
        let byte = found.range.start;
        let (base, units) = self
            .selected
            .and_then(|selection| {
                let old = &self.matches[selection.index];
                let previous = old.start as usize;
                (Arc::ptr_eq(&self.windows.pages[old.page as usize].text, &found.text)
                    && previous.abs_diff(byte) < byte)
                    .then_some((previous, selection.utf16_start))
            })
            .unwrap_or((0, 0));
        let start = if byte >= base {
            units + utf16_len(&found.text[base..byte])
        } else {
            units - utf16_len(&found.text[byte..base])
        };
        (start, start + utf16_len(&found.text[found.range.clone()]))
    }

    pub(crate) fn copy_window(
        &self,
        terminal: &Terminal,
        id: u32,
        position: u32,
        revision: u64,
        start: u32,
        end: u32,
    ) -> Result<String, String> {
        let extent = terminal.history_extent();
        let source = self
            .source
            .as_ref()
            .ok_or("History search selection expired.")?;
        let selection = self.selected.ok_or("History search selection expired.")?;
        if id != self.id
            || position == 0
            || selection.index != (position - 1) as usize
            || source.start != extent.start
            || extent.end < source.end
        {
            return Err("History search selection changed. Start a new search.".into());
        }
        let hit = self
            .matches
            .get(selection.index)
            .ok_or("History search selection expired.")?;
        let found = &self.windows.pages[hit.page as usize];
        if found.revision != revision || start >= end || end as usize > found.text.len() {
            return Err("History search selection changed. Refresh its current text.".into());
        }
        if (start as usize, end as usize) == (selection.utf16_start, selection.utf16_end) {
            return Ok(found.text[hit.range()].to_owned());
        }
        let length = (end - start) as usize;
        let invalid = "Select complete history characters.";
        let start = byte_at_utf16(&found.text, start as usize).ok_or(invalid)?;
        let selected = &found.text[start..];
        let bytes = byte_at_utf16(selected, length).ok_or(invalid)?;
        Ok(selected[..bytes].to_owned())
    }

    pub(crate) fn matches(&self, request: &HistorySearchRequest) -> bool {
        self.id == request.id
            && self.query == request.query
            && self.match_case == request.match_case
            && self.regex == request.regex
            && self.whole_word == request.whole_word
    }

    fn project_match(
        &mut self,
        terminal: &Terminal,
        found: &HistoryMatch,
        (owner, version, compact_offsets): (Attachment, u8, bool),
        reuse_page: Option<NonZeroU32>,
    ) -> Result<Delivery, String> {
        // navigate checks the original retained extent before each step.
        // A palette change can leave all the source coordinates intact.
        let key = ProjectionKey {
            owner,
            version,
            compact_offsets,
            search_revision: found.revision,
            paint_revision: terminal.history_paint_revision(),
            offset: found.offset,
            row_count: found.row_count,
            total_rows: found.total_rows,
        };
        if let Some((_, json)) = self
            .projection
            .as_ref()
            .filter(|(stored, _)| *stored == key)
        {
            let page_id = NonZeroU32::new(self.page_sequence);
            if let Some(id) = reuse_page.filter(|id| Some(*id) == page_id) {
                return Ok(Delivery::Reuse(key.owner, id));
            }
            let _scratch =
                semantic_v4::FrameScratch::acquire().ok_or(semantic_v4::ENCODERS_BUSY)?;
            return Ok(Delivery::Full(json.to_string(), page_id));
        }
        self.projection = None;
        let page = terminal.history_page(found.offset, found.row_count)?;
        if (page.offset, page.row_count, page.total_rows)
            != (key.offset, key.row_count, key.total_rows)
        {
            return Err("History match changed. Start a new search.".into());
        }
        let first = terminal.history_extent().end - (found.offset + found.row_count) as u64;
        let json = semantic_v4::encode_history(
            key.owner.clone(),
            &page,
            semantic_v4::history_columns(&page, 1),
            found.revision,
            &found.text,
            |index| {
                Some(HistoryAnchor {
                    row: first + index as u64,
                    column: 0,
                })
            },
            (version, compact_offsets),
        )?;
        let remaining = MAX_NAVIGATION_BYTES - self.retained_bytes;
        let page_id = self
            .page_sequence
            .checked_add(1)
            .and_then(NonZeroU32::new)
            .filter(|_| {
                json.len() + key.owner.session.capacity()
                    <= remaining.min(MAX_CACHED_PROJECTION_BYTES)
            });
        if let Some(id) = page_id {
            self.page_sequence = id.get();
            self.projection = Some((key, Arc::from(json.as_str())));
        }
        Ok(Delivery::Full(json, page_id))
    }

    #[cfg(test)]
    pub(crate) fn step(
        &mut self,
        terminal: &Terminal,
        epoch: u32,
        projection: Option<(Attachment, u8, bool)>,
    ) -> Result<HistorySearchResponse, String> {
        self.navigate(terminal, epoch, projection, SearchDirection::Older, None)
    }

    /// Advance the native cursor once. Only navigate commits the visible
    /// selection, so stopping a multi-step jump keeps the last copy receipt.
    fn scan_next(&mut self, terminal: &Terminal, source_end: u64) -> Result<Target, String> {
        let progress = match &mut self.search {
            SearchCursor::Literal(search) => search.step(terminal)?,
            SearchCursor::Pattern(search) => search.step(terminal, &self.windows)?,
            SearchCursor::Limited(message) => return Err((*message).into()),
            SearchCursor::Expired => return Err(HISTORY_CHANGED.into()),
            SearchCursor::Complete => return Ok(Target::End),
        };
        let found = match progress {
            HistorySearchProgress::More => {
                return Ok(Target::More {
                    pending: matches!(self.search, SearchCursor::Pattern(_)),
                })
            }
            HistorySearchProgress::End => {
                // Drop the scan's capture, worker state and match buffer.
                self.search = SearchCursor::Complete;
                return Ok(Target::End);
            }
            HistorySearchProgress::Match(found) => found,
        };
        let index = self.matches.len();
        if index >= 65_536 {
            let message = "History navigation exceeds its 65,536-match limit. Refine the query.";
            self.search = SearchCursor::Limited(message);
            return Err(message.into());
        }
        let key = (
            source_end - (found.offset + found.row_count) as u64,
            found.row_count,
        );
        let page = if let Some(id) = self.windows.index(key) {
            let saved = &self.windows.pages[id as usize];
            if saved.revision != found.revision
                || (!Arc::ptr_eq(&saved.text, &found.text) && *saved.text != *found.text)
            {
                return Err("History match changed. Start a new search.".into());
            }
            id
        } else {
            if self.retained_bytes + found.text.len() > MAX_NAVIGATION_BYTES {
                let message = "History navigation exceeds its 8 MiB text limit. Refine the query.";
                self.search = SearchCursor::Limited(message);
                return Err(message.into());
            }
            // A new window always takes priority over cached paint.
            self.projection = None;
            self.retained_bytes += found.text.len();
            self.windows.insert(MatchWindow {
                first: key.0,
                row_count: found.row_count,
                revision: found.revision,
                text: found.text,
            })
        };
        self.matches.push(SavedMatch {
            page,
            start: found.range.start as u32,
            end: found.range.end as u32,
        });
        // Once the final range is safely indexed, navigation and projection
        // retries only need the saved pages. Don't hold the full capture
        // until an extra request past the last match.
        if matches!(&self.search, SearchCursor::Pattern(scan) if scan.exhausted()) {
            self.search = SearchCursor::Complete;
        }
        Ok(Target::Index(index))
    }

    fn target(
        &mut self,
        terminal: &Terminal,
        source_end: u64,
        direction: SearchDirection,
        max_windows: usize,
    ) -> Result<Target, String> {
        if direction.seeks_edge() && self.selected.is_none() {
            return Err("Select a history match before jumping.".into());
        }
        match direction {
            SearchDirection::Newest => return Ok(Target::Index(0)),
            SearchDirection::Newer => {
                return Ok(self
                    .selected
                    .and_then(|s| s.index.checked_sub(1))
                    .map_or(Target::End, Target::Index))
            }
            SearchDirection::Older => {
                let index = self.selected.map_or(0, |s| s.index + 1);
                if index < self.matches.len() {
                    return Ok(Target::Index(index));
                }
            }
            SearchDirection::Oldest => {}
        }

        // A sparse literal miss used to cost a desktop and SSH round trip
        // for every 64 rows. Yield on the work or time budget instead.
        let oldest = matches!(direction, SearchDirection::Oldest);
        let started = Instant::now();
        let mut windows = 0;
        for step in 1..=SEEK_BATCH {
            match self.scan_next(terminal, source_end)? {
                Target::More { pending: false } => {
                    windows += 1;
                    if windows >= max_windows || started.elapsed() >= SCAN_BUDGET {
                        break;
                    }
                }
                Target::End if oldest => return Ok(Target::Index(self.matches.len() - 1)),
                Target::Index(_) if oldest && !matches!(self.search, SearchCursor::Complete) => {
                    if step % SEEK_QUANTUM == 0 && started.elapsed() >= SCAN_BUDGET {
                        break;
                    }
                }
                target => return Ok(target),
            }
        }
        Ok(Target::More { pending: false })
    }

    /// Keep the query ID to reject stale restarts. Once a primary row is
    /// lost, drop the scanner (canceling its worker) and all cached pages
    /// even when the user never asks for another hit.
    pub(crate) fn refresh_source(&mut self, terminal: &Terminal) -> bool {
        if matches!(self.search, SearchCursor::Expired) {
            return false;
        }
        let Some(source) = &self.source else {
            return true;
        };
        let extent = terminal.history_extent();
        if source.start == extent.start && extent.end >= source.end {
            return true;
        }
        self.projection = None;
        // The alternate screen hides primary history without evicting it.
        if !terminal.alternate_screen_active() {
            self.search = SearchCursor::Expired;
            self.matches = Vec::new();
            self.windows = SearchWindows::default();
            self.retained_bytes = 0;
            self.selected = None;
        }
        false
    }

    pub(crate) fn navigate(
        &mut self,
        terminal: &Terminal,
        epoch: u32,
        projection: Option<(Attachment, u8, bool)>,
        direction: SearchDirection,
        reuse_page: Option<NonZeroU32>,
    ) -> Result<HistorySearchResponse, String> {
        self.navigate_with_limit(
            terminal,
            epoch,
            projection,
            direction,
            reuse_page,
            SCAN_WINDOWS,
        )
    }

    fn navigate_with_limit(
        &mut self,
        terminal: &Terminal,
        epoch: u32,
        projection: Option<(Attachment, u8, bool)>,
        direction: SearchDirection,
        reuse_page: Option<NonZeroU32>,
        max_windows: usize,
    ) -> Result<HistorySearchResponse, String> {
        let id = self.id;
        if !self.refresh_source(terminal) {
            return Err(HISTORY_CHANGED.into());
        }
        let extent = terminal.history_extent();
        self.source.get_or_insert_with(|| extent.clone());
        let target = self.target(terminal, extent.end, direction, max_windows)?;
        let complete = matches!(self.search, SearchCursor::Complete);
        let index = match target {
            Target::Index(index) => index,
            Target::More { pending } => {
                return Ok(HistorySearchResponse::More { id, epoch, pending })
            }
            Target::End => {
                return Ok(HistorySearchResponse::End {
                    id,
                    epoch,
                    found: self.matches.len(),
                    complete,
                })
            }
        };
        let hit = &self.matches[index];
        let cached = &self.windows.pages[hit.page as usize];
        let found = HistoryMatch {
            revision: cached.revision,
            offset: (extent.end - cached.first) as usize - cached.row_count,
            total_rows: (extent.end - extent.start) as usize,
            row_count: cached.row_count,
            text: cached.text.clone(),
            range: hit.range(),
        };
        let delivery = projection
            .map(|request| self.project_match(terminal, &found, request, reuse_page))
            .transpose()?;
        // Commit only after projection succeeds. A busy encoder must
        // leave the previous selection copyable and this hit retryable.
        let (start, end) = self.utf16_range(&found);
        self.selected = Some(Selection {
            index,
            utf16_start: start,
            utf16_end: end,
        });
        let (projection, page_id) = match delivery {
            Some(Delivery::Reuse(owner, page_id)) => {
                return Ok(HistorySearchResponse::PageMatch {
                    id,
                    epoch,
                    owner,
                    page_id,
                    start,
                    end,
                    position: index + 1,
                    found: self.matches.len(),
                    complete,
                });
            }
            Some(Delivery::Full(json, page_id)) => (Some(json), page_id),
            None => (None, None),
        };
        Ok(HistorySearchResponse::Match {
            id,
            epoch,
            snapshot: HistorySnapshot {
                epoch,
                revision: found.revision.to_string(),
                offset: found.offset,
                total_rows: found.total_rows,
                row_count: Some(found.row_count),
                text: found.text.to_string(),
            },
            projection,
            page_id,
            can_seek: true,
            start,
            end,
            position: index + 1,
            found: self.matches.len(),
            complete,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ready(search: &mut HistorySearch, terminal: &Terminal) -> HistorySearchResponse {
        ready_with_projection(search, terminal, None)
    }

    fn ready_with_projection(
        search: &mut HistorySearch,
        terminal: &Terminal,
        projection: Option<(Attachment, u8, bool)>,
    ) -> HistorySearchResponse {
        for _ in 0..1000 {
            let response = search.step(terminal, 1, projection.clone()).unwrap();
            if !matches!(response, HistorySearchResponse::More { .. }) {
                return response;
            }
            std::thread::sleep(std::time::Duration::from_millis(1));
        }
        panic!("history search worker did not complete");
    }

    #[test]
    fn jumping_requires_a_delivered_hit_and_legacy_matches_never_advertise_it() {
        let mut terminal = Terminal::new(2, 32).unwrap();
        terminal.feed(b"needle\r\n\r\n").unwrap();
        let mut search = HistorySearch::new(1, "needle".into()).unwrap();
        for direction in [SearchDirection::Newest, SearchDirection::Oldest] {
            let request = HistorySearchRequest {
                id: 1,
                query: "needle".into(),
                restart: true,
                direction,
                match_case: true,
                regex: false,
                whole_word: false,
                reuse_page: None,
            };
            assert!(request.validate().is_err());
            assert!(search
                .navigate(&terminal, 1, None, direction, None)
                .is_err());
        }
        let mut value = serde_json::to_value(ready(&mut search, &terminal)).unwrap();
        assert_eq!(value["can_seek"], true);
        value.as_object_mut().unwrap().remove("can_seek");
        let legacy: HistorySearchResponse = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(legacy).unwrap(), value);
    }

    #[test]
    fn oldest_yields_without_moving_the_copy_receipt_and_resumes_after_append() {
        for regex in [false, true] {
            let mut terminal = Terminal::new(2, 80).unwrap();
            for i in 0..400 {
                terminal
                    .feed(format!("🙂雪 row-{i:04}\r\n").as_bytes())
                    .unwrap();
            }
            terminal.feed(b"\r\n").unwrap();
            let mut search = HistorySearch::with_options(1, "🙂雪".into(), true, regex).unwrap();
            let HistorySearchResponse::Match {
                snapshot,
                start,
                end,
                position: 1,
                ..
            } = ready(&mut search, &terminal)
            else {
                panic!("missing newest match")
            };
            let revision = snapshot.revision.parse().unwrap();
            assert!(snapshot.text.contains("row-0399"));
            let receipt = |search: &HistorySearch, terminal: &Terminal| {
                search.copy_window(terminal, 1, 1, revision, start as u32, end as u32)
            };
            let jump = |search: &mut HistorySearch, terminal: &Terminal| {
                search.navigate(terminal, 1, None, SearchDirection::Oldest, None)
            };
            assert!(matches!(
                jump(&mut search, &terminal).unwrap(),
                HistorySearchResponse::More { pending: false, .. }
            ));
            assert!((2..=SEEK_BATCH + 1).contains(&search.matches.len()));
            assert_eq!(receipt(&search, &terminal).unwrap(), "🙂雪");
            // Canceling the jump and using an ordinary step still selects #2.
            assert!(matches!(
                ready(&mut search, &terminal),
                HistorySearchResponse::Match { position: 2, .. }
            ));
            terminal.feed("🙂雪 appended\r\n".as_bytes()).unwrap();
            terminal.resize(3, 32).unwrap();
            let mut reply = jump(&mut search, &terminal).unwrap();
            for _ in 0..100 {
                if !matches!(reply, HistorySearchResponse::More { .. }) {
                    break;
                }
                reply = jump(&mut search, &terminal).unwrap();
            }
            let HistorySearchResponse::Match {
                snapshot,
                position: 400,
                found: 400,
                complete: true,
                start: 0,
                end: 3,
                ..
            } = reply
            else {
                panic!("missing oldest match")
            };
            assert!(snapshot.text.starts_with("🙂雪 row-0000"));
            assert_eq!(snapshot.total_rows, terminal.history_rows());
            assert_eq!(
                search
                    .copy_window(&terminal, 1, 400, revision, 0, 3)
                    .unwrap(),
                "🙂雪"
            );
            assert!(receipt(&search, &terminal).is_err());
            let HistorySearchResponse::Match {
                position: 1,
                found: 400,
                complete: true,
                snapshot,
                ..
            } = search
                .navigate(&terminal, 1, None, SearchDirection::Newest, None)
                .unwrap()
            else {
                panic!("missing original newest match")
            };
            assert!(snapshot.text.contains("row-0399"));
            assert!(!snapshot.text.contains("appended"));
            assert_eq!(receipt(&search, &terminal).unwrap(), "🙂雪");
            terminal.feed(b"\x1b[3J").unwrap();
            assert!(jump(&mut search, &terminal).is_err());
            assert!(receipt(&search, &terminal).is_err());
        }
    }

    #[test]
    fn failed_jump_is_retryable_and_singletons_acknowledge_the_same_page() {
        for (text, count) in [("ab", 1), ("ab 🙂ab 🙂ab", 3)] {
            let mut terminal = Terminal::new(2, 32).unwrap();
            terminal.feed(format!("{text}\r\n\r\n").as_bytes()).unwrap();
            let mut search = HistorySearch::new(1, "ab".into()).unwrap();
            let owner = Attachment {
                session: "seek".into(),
                epoch: 1,
                generation: 1,
            };
            let format = Some((owner.clone(), crate::protocol_v4::RENDITION_VERSION, true));
            let HistorySearchResponse::Match {
                snapshot,
                page_id: Some(id),
                start,
                end,
                ..
            } = ready_with_projection(&mut search, &terminal, format.clone())
            else {
                panic!("missing projected match")
            };
            let revision = snapshot.revision.parse().unwrap();
            if count > 1 {
                let invalid = Some((owner, crate::protocol_v4::VERSION, false));
                assert!(search
                    .navigate(&terminal, 1, invalid, SearchDirection::Oldest, Some(id))
                    .is_err());
                assert_eq!(
                    search
                        .copy_window(&terminal, 1, 1, revision, start as u32, end as u32)
                        .unwrap(),
                    "ab"
                );
            }
            let edge = search
                .navigate(
                    &terminal,
                    1,
                    format.clone(),
                    SearchDirection::Oldest,
                    Some(id),
                )
                .unwrap();
            let page = match edge {
                HistorySearchResponse::PageMatch {
                    page_id,
                    start: 0,
                    end: 2,
                    position: 1,
                    found: 1,
                    complete: true,
                    ..
                } if count == 1 => {
                    assert_eq!(page_id, id);
                    id
                }
                HistorySearchResponse::Match {
                    page_id: Some(new),
                    start: 0,
                    end: 2,
                    position: 3,
                    found: 3,
                    complete: true,
                    ..
                } if count == 3 => {
                    assert_ne!(new, id);
                    new
                }
                _ => panic!("incorrect edge match"),
            };
            assert!(matches!(
                search.navigate(&terminal, 1, format, SearchDirection::Newest, Some(page)).unwrap(),
                HistorySearchResponse::PageMatch {
                    page_id, position: 1, found, complete: true, ..
                } if page_id == page && found == count
            ));
        }
    }

    #[test]
    fn final_pattern_match_drops_scanner_and_keeps_cached_navigation() {
        let mut terminal = Terminal::new(2, 64).unwrap();
        terminal.feed(&b"filler\r\n".repeat(257)).unwrap();
        terminal.feed("🙂 step step\r\n\r\n".as_bytes()).unwrap();
        let owner = Attachment {
            session: "final".into(),
            epoch: 1,
            generation: 1,
        };
        let projection = Some((owner, crate::protocol_v4::IMAGE_VERSION, true));
        for (match_case, regex, whole_word) in [
            (true, true, false),
            (false, false, false),
            (true, false, true),
        ] {
            let mut search = HistorySearch::start(&HistorySearchRequest {
                id: 1,
                query: "step".into(),
                restart: true,
                direction: SearchDirection::Older,
                match_case,
                regex,
                whole_word,
                reuse_page: None,
            })
            .unwrap();
            let HistorySearchResponse::Match {
                snapshot,
                page_id: Some(page),
                position: 1,
                found: 1,
                complete: false,
                ..
            } = ready_with_projection(&mut search, &terminal, projection.clone())
            else {
                panic!("missing newest result")
            };
            assert!(matches!(search.search, SearchCursor::Pattern(_)));
            for (direction, position, start) in [
                (SearchDirection::Older, 2, 3),
                (SearchDirection::Newer, 1, 8),
                (SearchDirection::Oldest, 2, 3),
            ] {
                let hit = search
                    .navigate(&terminal, 1, projection.clone(), direction, Some(page))
                    .unwrap();
                assert!(matches!(search.search, SearchCursor::Complete));
                assert!(matches!(hit, HistorySearchResponse::PageMatch {
                    page_id, position: index, start: from, end: to, found: 2, complete: true, ..
                } if page_id == page && index == position && (from, to) == (start, start + 4)));
                assert_eq!(
                    search
                        .copy_window(
                            &terminal,
                            1,
                            position as u32,
                            snapshot.revision.parse().unwrap(),
                            start as u32,
                            start as u32 + 4
                        )
                        .unwrap(),
                    "step"
                );
            }
        }
    }

    #[test]
    fn sole_pattern_match_reports_a_final_count_without_an_extra_request() {
        let mut terminal = Terminal::new(2, 32).unwrap();
        terminal.feed(b"one\r\n\r\n").unwrap();
        let mut search = HistorySearch::with_options(1, "one".into(), false, false).unwrap();
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchResponse::Match {
                position: 1,
                found: 1,
                complete: true,
                ..
            }
        ));
        terminal.feed(b"one\r\n").unwrap();
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchResponse::End {
                found: 1,
                complete: true,
                ..
            }
        ));
        terminal.feed(b"\x1b[3J").unwrap();
        assert_eq!(
            search.step(&terminal, 1, None).unwrap_err(),
            HISTORY_CHANGED
        );
    }

    #[test]
    fn bidirectional_matches_keep_source_coordinates_counts_and_expiry_guards() {
        let mut terminal = Terminal::new(2, 64).unwrap();
        terminal.feed(b"needle1 needle2 needle3\r\n\r\n").unwrap();
        for regex in [false, true] {
            let query = if regex { "needle[0-9]" } else { "needle" };
            let mut search = HistorySearch::with_options(1, query.into(), true, regex).unwrap();
            let newest = ready(&mut search, &terminal);
            let HistorySearchResponse::Match {
                start: newest_start,
                position: 1,
                found: 1,
                ..
            } = newest
            else {
                panic!("missing newest")
            };
            assert!(matches!(
                ready(&mut search, &terminal),
                HistorySearchResponse::Match {
                    position: 2,
                    found: 2,
                    ..
                }
            ));
            terminal.feed(b"appended\r\n").unwrap();
            terminal.resize(3, 20).unwrap();
            let HistorySearchResponse::Match {
                start,
                position: 1,
                found: 2,
                ..
            } = search
                .navigate(&terminal, 1, None, SearchDirection::Newer, None)
                .unwrap()
            else {
                panic!("missing newer cached match")
            };
            assert_eq!(start, newest_start);
            assert!(matches!(
                ready(&mut search, &terminal),
                HistorySearchResponse::Match {
                    position: 2,
                    found: 2,
                    ..
                }
            ));
            assert!(matches!(
                ready(&mut search, &terminal),
                HistorySearchResponse::Match {
                    position: 3,
                    found: 3,
                    ..
                }
            ));
            assert!(matches!(
                ready(&mut search, &terminal),
                HistorySearchResponse::End {
                    found: 3,
                    complete: true,
                    ..
                }
            ));
            assert!(matches!(
                search
                    .navigate(&terminal, 1, None, SearchDirection::Newer, None)
                    .unwrap(),
                HistorySearchResponse::Match {
                    position: 2,
                    found: 3,
                    complete: true,
                    ..
                }
            ));
        }
        let mut search = HistorySearch::new(2, "needle".into()).unwrap();
        ready(&mut search, &terminal);
        ready(&mut search, &terminal);
        assert_eq!(search.matches[0].page, search.matches[1].page);
        assert_eq!(search.windows.pages.len(), 1);
        terminal.feed(b"\x1b[3J").unwrap();
        assert!(search
            .navigate(&terminal, 1, None, SearchDirection::Newer, None)
            .is_err());
    }

    #[test]
    fn primary_history_eviction_releases_search_buffers_but_alternate_screen_does_not() {
        for regex in [false, true] {
            for erase in [false, true] {
                let mut terminal = Terminal::new(2, 32).unwrap();
                terminal.feed(b"needle one\r\nneedle two\r\n\r\n").unwrap();
                let owner = Attachment {
                    session: "history".into(),
                    epoch: 1,
                    generation: 1,
                };
                let format = Some((owner, crate::protocol_v4::IMAGE_VERSION, true));
                let mut search =
                    HistorySearch::with_options(1, "needle".into(), true, regex).unwrap();
                let HistorySearchResponse::Match {
                    snapshot,
                    start,
                    end,
                    ..
                } = ready_with_projection(&mut search, &terminal, format.clone())
                else {
                    panic!("missing newest hit")
                };
                let revision = snapshot.revision.parse().unwrap();
                let copy = |search: &HistorySearch, terminal: &Terminal| {
                    search.copy_window(terminal, 1, 1, revision, start as u32, end as u32)
                };
                assert!(search.projection.is_some());
                let saved = Arc::downgrade(&search.windows.pages[0].text);
                terminal.feed(b"\x1b[?1049h").unwrap();
                assert!(search.step(&terminal, 1, None).is_err());
                assert!(copy(&search, &terminal).is_err());
                assert!(saved.upgrade().is_some());
                terminal.feed(b"\x1b[?1049l").unwrap();
                assert_eq!(copy(&search, &terminal).unwrap(), "needle");
                assert!(matches!(
                    ready_with_projection(&mut search, &terminal, format),
                    HistorySearchResponse::Match { position: 2, .. }
                ));
                if erase {
                    terminal.feed(b"\x1b[3J").unwrap();
                } else {
                    terminal.set_history_row_limit(1);
                }
                for direction in [
                    SearchDirection::Newer,
                    SearchDirection::Older,
                    SearchDirection::Oldest,
                ] {
                    assert_eq!(
                        search
                            .navigate(&terminal, 1, None, direction, None)
                            .unwrap_err(),
                        "History changed. Start a new search."
                    );
                }
                assert!(copy(&search, &terminal).is_err());
                assert!(saved.upgrade().is_none());
                assert_eq!(search.matches.capacity(), 0);
                assert_eq!(search.windows.pages.capacity(), 0);
                assert!(search.windows.by_rows.is_empty());
                assert_eq!(search.retained_bytes, 0);
                assert!(search.selected.is_none());
                assert!(search.projection.is_none());
            }
        }
    }

    #[test]
    fn unicode_selection_tracks_both_directions_across_distinct_windows() {
        let mut terminal = Terminal::new(2, 64).unwrap();
        let needle = "🙂雪";
        terminal.feed("🙂雪 一🙂雪two🙂雪\r\n".as_bytes()).unwrap();
        terminal.feed(&b"filler\r\n".repeat(130)).unwrap();
        terminal
            .feed("🦀longer prefix 🙂雪🙂雪🚀🙂雪\r\n\r\n".as_bytes())
            .unwrap();
        for regex in [false, true] {
            let mut search = HistorySearch::with_options(1, needle.into(), true, regex).unwrap();
            for step in 1..=11 {
                let response = if step <= 6 {
                    ready(&mut search, &terminal)
                } else {
                    search
                        .navigate(&terminal, 1, None, SearchDirection::Newer, None)
                        .unwrap()
                };
                let HistorySearchResponse::Match {
                    snapshot,
                    position,
                    start,
                    end,
                    ..
                } = response
                else {
                    panic!("missing Unicode match")
                };
                assert_eq!(position, step.min(12 - step));
                let (byte, _) = snapshot
                    .text
                    .rmatch_indices(needle)
                    .nth((position - 1) % 3)
                    .unwrap();
                assert_eq!(start, snapshot.text[..byte].encode_utf16().count());
                assert_eq!(end, start + 3);
                let revision = snapshot.revision.parse().unwrap();
                assert_eq!(
                    search
                        .copy_window(
                            &terminal,
                            1,
                            position as u32,
                            revision,
                            start as u32,
                            end as u32
                        )
                        .unwrap(),
                    needle
                );
            }
        }
    }

    #[test]
    fn failed_projection_keeps_the_delivered_selection_and_retries_the_same_match() {
        let mut terminal = Terminal::new(2, 64).unwrap();
        terminal.feed("🙂ab 🙂ab\r\n\r\n".as_bytes()).unwrap();
        let mut search = HistorySearch::new(1, "ab".into()).unwrap();
        let owner = Attachment {
            session: "retry".into(),
            epoch: 1,
            generation: 1,
        };
        let unsupported = Some((owner, crate::protocol_v4::VERSION, false));
        let HistorySearchResponse::Match {
            snapshot,
            position: 1,
            start: 7,
            end: 9,
            ..
        } = ready(&mut search, &terminal)
        else {
            panic!("missing newest match")
        };
        assert!(search.step(&terminal, 1, unsupported.clone()).is_err());
        let revision = snapshot.revision.parse().unwrap();
        assert_eq!(
            search.copy_window(&terminal, 1, 1, revision, 7, 9).unwrap(),
            "ab"
        );
        assert!(search
            .copy_window(&terminal, 1, 1, revision + 1, 7, 9)
            .is_err());
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchResponse::Match {
                position: 2,
                start: 2,
                end: 4,
                ..
            }
        ));
        assert!(search
            .navigate(&terminal, 1, unsupported, SearchDirection::Newer, None)
            .is_err());
        assert!(matches!(
            search
                .navigate(&terminal, 1, None, SearchDirection::Newer, None)
                .unwrap(),
            HistorySearchResponse::Match {
                position: 1,
                start: 7,
                end: 9,
                ..
            }
        ));
    }

    #[test]
    fn literal_more_reply_roundtrips_with_omitted_false_pending() {
        let response = HistorySearchResponse::More {
            id: 17,
            epoch: 2,
            pending: false,
        };
        let value = serde_json::to_value(response).unwrap();
        assert!(value.get("pending").is_none());
        assert!(matches!(
            serde_json::from_value::<HistorySearchResponse>(value).unwrap(),
            HistorySearchResponse::More { pending: false, .. }
        ));
    }
    #[test]
    fn retained_literal_copy_includes_cross_window_prefix_beyond_painted_rows() {
        let mut probe = Terminal::new(2, 32).unwrap();
        for _ in 0..260 {
            probe.feed(b"ordinary\r\n").unwrap();
        }
        probe.feed(b"\r\n\r\n").unwrap();
        let boundary = probe.history_rows() - 128;
        let mut terminal = Terminal::new(2, 32).unwrap();
        for index in 0..260 {
            if index == boundary - 1 {
                terminal
                    .feed(format!("{}LEFT", "x".repeat(28)).as_bytes())
                    .unwrap();
            } else {
                let line = if index == boundary {
                    "RIGHT"
                } else {
                    "ordinary"
                };
                terminal.feed(format!("{line}\r\n").as_bytes()).unwrap();
            }
        }
        terminal.feed(b"\r\n\r\n").unwrap();
        let mut search = HistorySearch::new(19, "LEFTRIGHT".into()).unwrap();
        let HistorySearchResponse::Match {
            snapshot,
            start,
            end,
            position,
            ..
        } = ready(&mut search, &terminal)
        else {
            panic!("cross-window match");
        };
        let revision = snapshot.revision.parse().unwrap();
        assert_eq!(
            search
                .copy_window(
                    &terminal,
                    19,
                    position as u32,
                    revision,
                    start as u32,
                    end as u32
                )
                .unwrap(),
            "LEFTRIGHT"
        );
        assert!(snapshot.row_count.unwrap() <= 128);
    }

    #[test]
    fn retained_search_copy_preserves_utf16_scope_after_append_and_rejects_surrogate_splits() {
        let mut terminal = Terminal::new(2, 32).unwrap();
        terminal.feed("🙂 needle\r\n\r\n".as_bytes()).unwrap();
        let mut search = HistorySearch::new(9, "needle".into()).unwrap();
        let HistorySearchResponse::Match {
            snapshot, position, ..
        } = ready(&mut search, &terminal)
        else {
            panic!("match");
        };
        let revision = snapshot.revision.parse().unwrap();
        assert_eq!(
            search
                .copy_window(&terminal, 9, position as u32, revision, 0, 2)
                .unwrap(),
            "🙂"
        );
        assert!(search
            .copy_window(&terminal, 9, position as u32, revision, 1, 2)
            .is_err());
        assert!(search
            .copy_window(&terminal, 9, position as u32, revision, 0, 1)
            .is_err());
        assert!(search
            .copy_window(&terminal, 9, position as u32, revision, 2, 10)
            .is_err());
        assert!(search
            .copy_window(&terminal, 9, position as u32, revision, 0, u32::MAX)
            .is_err());
        assert!(search
            .copy_window(&terminal, 9, position as u32 + 1, revision, 0, 2)
            .is_err());
        terminal.feed(b"appended\r\n\r\n").unwrap();
        assert_eq!(
            search
                .copy_window(&terminal, 9, position as u32, revision, 0, 2)
                .unwrap(),
            "🙂"
        );
        terminal.feed(b"\x1b[3J").unwrap();
        assert!(search
            .copy_window(&terminal, 9, position as u32, revision, 0, 2)
            .is_err());
    }

    #[test]
    fn request_defaults_and_common_patterns_are_supported() {
        let request: HistorySearchRequest =
            serde_json::from_str(r#"{"id":1,"query":"needle","restart":true}"#).unwrap();
        assert!(request.match_case);
        assert!(!request.regex);
        assert!(!request.whole_word);
        assert!(serde_json::to_value(&request)
            .unwrap()
            .get("whole_word")
            .is_none());
        assert!(request.reuse_page.is_none());
        assert!(serde_json::to_value(&request)
            .unwrap()
            .get("reuse_page")
            .is_none());
        assert!(request.validate().is_ok());
        let mut record = serde_json::to_value(&request).unwrap();
        record["reuse_page"] = 0.into();
        assert!(serde_json::from_value::<HistorySearchRequest>(record.clone()).is_err());
        record["reuse_page"] = 1.into();
        assert!(serde_json::from_value::<HistorySearchRequest>(record)
            .unwrap()
            .validate()
            .is_err());
        for query in ["foo.*bar", r"error\s+code", "a+"] {
            assert!(HistorySearch::with_options(1, query.into(), true, true).is_ok());
        }
    }

    #[test]
    fn whole_words_keep_original_scalars_and_match_both_sides_of_each_alternative() {
        let mut terminal = Terminal::new(2, 128).unwrap();
        terminal.enable_grapheme_clusters();
        terminal
            .feed(
                "🙂 task task_1 _task taskx XTask (Task) e e\u{301} 雪雪 雪 a+b aab\r\n\r\n"
                    .as_bytes(),
            )
            .unwrap();
        for (query, regex, match_case, hits) in [
            ("task", false, true, vec!["task"]),
            ("task", false, false, vec!["Task", "task"]),
            ("task|雪", true, false, vec!["雪", "Task", "task"]),
            ("e", false, true, vec!["e"]),
            ("e\u{301}", false, true, vec!["e\u{301}"]),
            ("a+b", false, true, vec!["a+b"]),
            ("a+b", true, true, vec!["aab"]),
        ] {
            let mut request: HistorySearchRequest = serde_json::from_value(serde_json::json!({
                "id": 13, "query": query, "restart": true, "whole_word": true,
                "regex": regex, "match_case": match_case
            }))
            .unwrap();
            let mut search = HistorySearch::start(&request).unwrap();
            assert!(search.matches(&request));
            request.whole_word = false;
            assert!(!search.matches(&request));
            for (index, hit) in hits.iter().enumerate() {
                let HistorySearchResponse::Match {
                    position,
                    start,
                    end,
                    snapshot,
                    ..
                } = ready(&mut search, &terminal)
                else {
                    panic!("missing whole-word hit for {query:?}");
                };
                assert_eq!(position, index + 1);
                let revision = snapshot.revision.parse().unwrap();
                assert_eq!(
                    search
                        .copy_window(
                            &terminal,
                            13,
                            position as u32,
                            revision,
                            start as u32,
                            end as u32
                        )
                        .unwrap(),
                    *hit
                );
            }
            let end = ready(&mut search, &terminal);
            assert!(
                matches!(end,
                HistorySearchResponse::End { found, complete: true, .. } if found == hits.len()),
                "unexpected last result for {query:?}: {end:?}"
            );
        }
    }

    #[test]
    fn whole_words_consider_soft_neighbors_and_hard_breaks_in_the_original_archive() {
        let soft = history_with_boundary(b"ABCDWXYZ\r\n");
        let hard = history_with_boundary(b"ABCD\r\nWXYZ\r\n");
        for (terminal, query, expected) in [
            (&soft, "ABCD", None),
            (&soft, "WXYZ", None),
            (&hard, "ABCD", Some("ABCD")),
            (&hard, "WXYZ", Some("WXYZ")),
            (&soft, "ABCDWXYZ", Some("ABCDWXYZ")),
            (&hard, r"ABCD\nWXYZ", Some("ABCD\nWXYZ")),
        ] {
            let request: HistorySearchRequest = serde_json::from_value(serde_json::json!({
                "id": 1, "query": query, "restart": true, "whole_word": true, "regex": true
            }))
            .unwrap();
            let mut search = HistorySearch::start(&request).unwrap();
            match ready(&mut search, terminal) {
                HistorySearchResponse::Match {
                    snapshot,
                    start,
                    end,
                    ..
                } => {
                    assert_eq!(Some(&snapshot.text[start..end]), expected);
                }
                HistorySearchResponse::End { found: 0, .. } => assert_eq!(expected, None),
                _ => panic!("unexpected whole-word result"),
            }
        }
        let malformed: HistorySearchRequest = serde_json::from_value(serde_json::json!({
            "id": 2, "query": "abc)|(?:xyz", "restart": true, "whole_word": true, "regex": true
        }))
        .unwrap();
        assert!(HistorySearch::start(&malformed).is_err());
    }

    #[test]
    fn pattern_options_keep_original_unicode_ranges_and_overlap() {
        let mut terminal = Terminal::new(2, 32).unwrap();
        terminal.feed("🐍 AaAa 中尾\r\n\r\n".as_bytes()).unwrap();
        let mut search = HistorySearch::with_options(1, "aa".into(), false, false).unwrap();
        for expected in [5, 4, 3] {
            let HistorySearchResponse::Match { start, end, .. } = ready(&mut search, &terminal)
            else {
                panic!("missing case-insensitive match")
            };
            assert_eq!((start, end), (expected, expected + 2));
        }
        let mut search = HistorySearch::with_options(2, "中.".into(), true, true).unwrap();
        let HistorySearchResponse::Match {
            snapshot,
            start,
            end,
            ..
        } = ready(&mut search, &terminal)
        else {
            panic!("missing regex match")
        };
        assert_eq!(
            String::from_utf16(&snapshot.text.encode_utf16().collect::<Vec<_>>()[start..end])
                .unwrap(),
            "中尾"
        );
        assert!(HistorySearch::with_options(3, "[".into(), true, true).is_err());
    }

    #[test]
    fn unbounded_regex_searches_complete_soft_wrapped_source_and_survives_append_resize() {
        let mut terminal = Terminal::new(2, 64).unwrap();
        let command = format!("foo{}bar", "x".repeat(5000));
        terminal
            .feed(format!("{command}\r\nerror   code\r\n\r\n").as_bytes())
            .unwrap();
        let mut search =
            HistorySearch::with_options(1, "foo.*bar|error\\s+code".into(), true, true).unwrap();
        let HistorySearchResponse::Match {
            snapshot,
            start,
            end,
            ..
        } = ready(&mut search, &terminal)
        else {
            panic!("missing latest regex")
        };
        assert_eq!(&snapshot.text[start..end], "error   code");
        terminal.feed(b"new output\r\n").unwrap();
        terminal.resize(3, 20).unwrap();
        let HistorySearchResponse::Match {
            snapshot,
            start,
            end,
            ..
        } = ready(&mut search, &terminal)
        else {
            panic!("lost cross-window regex")
        };
        assert_eq!(&snapshot.text[start..end], command);
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchResponse::End { .. }
        ));
    }

    #[test]
    fn pattern_search_preserves_soft_wrap_boundary_and_source_invalidation() {
        let mut terminal = history_with_boundary(b"ABCDWXYZ\r\n");
        let mut search = HistorySearch::with_options(1, "cdwx".into(), false, false).unwrap();
        let HistorySearchResponse::Match {
            snapshot,
            start,
            end,
            ..
        } = ready(&mut search, &terminal)
        else {
            panic!("missing boundary match")
        };
        assert_eq!(&snapshot.text[start..end], "CDWX");
        terminal.feed(b"\x1b[3J").unwrap();
        assert!(search.step(&terminal, 1, None).is_err());
    }

    #[test]
    fn regex_ending_in_hard_break_can_be_projected_and_copied_across_capture_batches() {
        let mut terminal = Terminal::new(2, 32).unwrap();
        terminal.feed(&b"filler\r\n".repeat(127)).unwrap();
        terminal
            .feed("🙂雪\r\n\r\ntail\r\n\r\n".as_bytes())
            .unwrap();
        let owner = Attachment {
            session: "regex".into(),
            epoch: 1,
            generation: 1,
        };
        let mut search = HistorySearch::with_options(1, r"雪\n\n".into(), true, true).unwrap();
        let response = ready_with_projection(
            &mut search,
            &terminal,
            Some((owner, crate::protocol_v4::IMAGE_VERSION, true)),
        );
        let HistorySearchResponse::Match {
            snapshot,
            projection: Some(projection),
            start,
            end,
            ..
        } = response
        else {
            panic!("missing trailing newline match");
        };
        assert_eq!(snapshot.row_count, Some(3));
        assert_eq!(snapshot.text, "🙂雪\n\ntail");
        assert_eq!((start, end), (2, 5));
        let view: serde_json::Value = serde_json::from_str(&projection).unwrap();
        assert_eq!(view["text"], snapshot.text);
        assert_eq!(view["rows"].as_array().unwrap().len(), 3);
        let revision = snapshot.revision.parse().unwrap();
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchResponse::End { complete: true, .. }
        ));
        assert!(matches!(search.search, SearchCursor::Complete));
        terminal.feed(b"more\r\n").unwrap();
        assert_eq!(
            search
                .copy_window(&terminal, 1, 1, revision, start as u32, end as u32)
                .unwrap(),
            "雪\n\n"
        );
    }

    fn history_with_boundary(first_rows: &[u8]) -> Terminal {
        let mut terminal = Terminal::new(2, 4).unwrap();
        terminal.feed(first_rows).unwrap();
        assert_eq!(terminal.history_rows(), 1);
        terminal.feed(&b"k\r\n".repeat(64)).unwrap();
        assert_eq!(terminal.history_rows(), 65);
        terminal
    }

    #[test]
    fn sparse_batches_bound_work_and_preserve_cross_window_matches_during_appends() {
        // 17 full 64-row windows and one partial window to finish or match.
        // "CDWX" spans the two oldest windows, crossing a soft wrap.
        for limit in [1, SCAN_WINDOWS] {
            for query in ["CDWX", "miss"] {
                let mut terminal = history_with_boundary(b"ABCDWXYZ\r\n");
                terminal.set_history_row_limit(2048);
                terminal.feed(&b"n\r\n".repeat(1024)).unwrap();
                let mut search = HistorySearch::new(1, query.into()).unwrap();
                let mut calls = 0usize;
                let response = loop {
                    let reply = search
                        .navigate_with_limit(
                            &terminal,
                            1,
                            None,
                            SearchDirection::Older,
                            None,
                            limit,
                        )
                        .unwrap();
                    calls += 1;
                    if !matches!(reply, HistorySearchResponse::More { pending: false, .. }) {
                        break reply;
                    }
                    assert!(calls < 18);
                    assert!(search.selected.is_none());
                    assert!(search.matches.is_empty());
                    terminal.feed(format!("{query}\r\n").as_bytes()).unwrap();
                };
                assert!(calls >= 18usize.div_ceil(limit));
                match response {
                    HistorySearchResponse::Match {
                        snapshot,
                        position: 1,
                        start,
                        end,
                        ..
                    } if query == "CDWX" => {
                        assert_eq!(&snapshot.text[start..end], query);
                        assert_eq!(snapshot.total_rows, terminal.history_rows());
                        assert_eq!(snapshot.offset, terminal.history_rows() - 1);
                    }
                    HistorySearchResponse::End {
                        found: 0,
                        complete: true,
                        ..
                    } if query == "miss" => {}
                    _ => panic!("a sparse scan left the original archive"),
                }
            }
        }
    }

    #[test]
    fn projected_match_carries_the_raster_from_the_same_immutable_raw_window() {
        let mut terminal = Terminal::new(3, 20).unwrap();
        terminal.enable_inline_graphics((12, 24), |_, _, _| None);
        terminal
            .feed(b"\x1b_Ga=T,i=51,f=24,s=1,v=1,c=2,r=1,C=1;/wAA\x1b\\\x1b[1;6H")
            .unwrap();
        terminal.feed("🐍 needle\x1b[3S".as_bytes()).unwrap();
        terminal.resize(3, 12).unwrap();
        let owner = Attachment {
            session: "test".into(),
            epoch: 1,
            generation: 2,
        };
        let mut search = HistorySearch::new(1, "needle".into()).unwrap();
        let HistorySearchResponse::Match {
            snapshot,
            projection: Some(projection),
            start,
            end,
            ..
        } = search
            .step(
                &terminal,
                1,
                Some((owner.clone(), crate::protocol_v4::IMAGE_VERSION, false)),
            )
            .unwrap()
        else {
            panic!("history match missing");
        };
        let projection: crate::protocol_v4::HistoryView =
            serde_json::from_str(&projection).unwrap();
        assert_eq!(projection.owner, owner);
        assert_eq!(projection.cols, 20);
        assert_eq!(projection.text, snapshot.text);
        assert_eq!(projection.rows[0].source.row.get(), 1);
        assert_eq!(
            projection.rows[0].paint.image_slices[0].id,
            projection.images[0].id
        );
        assert_eq!(projection.images[0].rgba, "/wAA/w==");
        assert_eq!(
            String::from_utf16(&projection.text.encode_utf16().collect::<Vec<_>>()[start..end])
                .unwrap(),
            "needle"
        );
    }

    #[test]
    fn search_windows_join_soft_wraps_and_preserve_hard_newlines() {
        let mut soft = history_with_boundary(b"ABCDWXYZ\r\n");
        let hard = history_with_boundary(b"ABCD\r\nWXYZ\r\n");
        let mut wraps = HistorySearch::new(1, "CDWX".into()).unwrap();
        assert!(matches!(
            wraps
                .navigate_with_limit(&soft, 2, None, SearchDirection::Older, None, 1)
                .unwrap(),
            HistorySearchResponse::More { .. }
        ));
        soft.feed(b"newer\r\n").unwrap();
        let HistorySearchResponse::Match {
            snapshot,
            start,
            end,
            ..
        } = wraps.step(&soft, 2, None).unwrap()
        else {
            panic!("a soft-wrap match was lost at the search boundary");
        };
        assert_eq!(snapshot.offset, 66);
        assert_eq!(&snapshot.text[start..end], "CDWX");
        let mut preserves_newline = HistorySearch::new(1, "CDWX".into()).unwrap();
        assert!(matches!(
            preserves_newline
                .navigate_with_limit(&hard, 2, None, SearchDirection::Older, None, 1)
                .unwrap(),
            HistorySearchResponse::More { .. }
        ));
        assert!(matches!(
            preserves_newline.step(&hard, 2, None).unwrap(),
            HistorySearchResponse::End { .. }
        ));
    }

    #[test]
    fn search_ranges_use_utf16_and_keep_the_same_archive_across_resize() {
        let mut terminal = Terminal::new(2, 16).unwrap();
        terminal.feed("🐍 中尾 中尾\r\n\r\n".as_bytes()).unwrap();
        let mut search = HistorySearch::new(3, "中尾".into()).unwrap();
        let HistorySearchResponse::Match {
            snapshot,
            start,
            end,
            ..
        } = search.step(&terminal, 9, None).unwrap()
        else {
            panic!("missing match");
        };
        assert_eq!(start, 6);
        let units: Vec<_> = snapshot.text.encode_utf16().collect();
        assert_eq!(String::from_utf16(&units[start..end]).unwrap(), "中尾");
        terminal.resize(3, 10).unwrap();
        let HistorySearchResponse::Match {
            snapshot: older,
            start,
            ..
        } = search.step(&terminal, 9, None).unwrap()
        else {
            panic!("resize lost the older match in the immutable source");
        };
        assert_eq!(start, 3);
        assert_eq!(older.revision, snapshot.revision);
        terminal.feed(b"\x1b[3J").unwrap();
        assert_eq!(
            search.step(&terminal, 9, None).unwrap_err(),
            "History changed. Start a new search."
        );
    }

    #[test]
    fn overlapping_occurrences_remain_ordered_by_start() {
        let mut terminal = Terminal::new(2, 8).unwrap();
        terminal.feed(b"aaaa\r\n\r\n").unwrap();
        let mut search = HistorySearch::new(1, "aa".into()).unwrap();
        for expected in [2, 1, 0] {
            let HistorySearchResponse::Match { start, .. } = ready(&mut search, &terminal) else {
                panic!("older match missing");
            };
            assert_eq!(start, expected);
        }
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchResponse::End { .. }
        ));
    }

    #[test]
    fn search_pages_dense_unicode_without_emitting_an_oversized_snapshot() {
        let mut terminal = Terminal::new(2, 256).unwrap();
        terminal.enable_grapheme_clusters();
        let body = "e\u{301}\u{302}\u{303}\u{304}\u{305}".repeat(240);
        terminal
            .feed(format!("{body} needle\r\n").as_bytes())
            .unwrap();
        for _ in 1..85 {
            terminal.feed(format!("{body}\r\n").as_bytes()).unwrap();
        }
        let mut search = HistorySearch::new(7, "needle".into()).unwrap();
        for _ in 0..2 {
            assert!(matches!(
                search
                    .navigate_with_limit(&terminal, 4, None, SearchDirection::Older, None, 1)
                    .unwrap(),
                HistorySearchResponse::More { .. }
            ));
        }
        let HistorySearchResponse::Match {
            snapshot,
            start,
            end,
            ..
        } = search.step(&terminal, 4, None).unwrap()
        else {
            panic!("oldest dense window was lost");
        };
        assert_eq!(snapshot.offset, 64);
        assert!(snapshot.text.len() <= MAX_HISTORY_SNAPSHOT_BYTES);
        let units: Vec<_> = snapshot.text.encode_utf16().collect();
        assert_eq!(String::from_utf16(&units[start..end]).unwrap(), "needle");
    }
    #[test]
    fn compact_offsets_is_selected_per_search_step_without_changing_search_progress() {
        let mut terminal = Terminal::new(2, 160).unwrap();
        terminal
            .feed(format!("needle needle {}\r\n", "x".repeat(80)).as_bytes())
            .unwrap();
        terminal.feed(&b"filler\r\n".repeat(65)).unwrap();
        let owner = Attachment {
            session: "compact-search".into(),
            epoch: 1,
            generation: 1,
        };
        let mut search = HistorySearch::new(1, "needle".into()).unwrap();
        assert!(matches!(
            search
                .navigate_with_limit(
                    &terminal,
                    1,
                    Some((owner.clone(), crate::protocol_v4::IMAGE_VERSION, true)),
                    SearchDirection::Older,
                    None,
                    1,
                )
                .unwrap(),
            HistorySearchResponse::More { .. }
        ));
        let mut starts = Vec::new();
        for compact in [false, true] {
            let response = loop {
                let response = search
                    .step(
                        &terminal,
                        1,
                        Some((owner.clone(), crate::protocol_v4::IMAGE_VERSION, compact)),
                    )
                    .unwrap();
                if !matches!(response, HistorySearchResponse::More { .. }) {
                    break response;
                }
            };
            let HistorySearchResponse::Match {
                projection: Some(projection),
                start,
                ..
            } = response
            else {
                panic!("missing match");
            };
            starts.push(start);
            let value: serde_json::Value = serde_json::from_str(&projection).unwrap();
            let rows = value["rows"].as_array().unwrap();
            assert_eq!(
                rows.iter().any(|row| row.get("text_offset_runs").is_some()),
                compact
            );
            if !compact {
                assert!(rows.iter().all(|row| row.get("text_offsets").is_some()));
                let _: crate::protocol_v4::HistoryView = serde_json::from_str(&projection).unwrap();
            }
        }
        assert!(starts[1] < starts[0]);
    }

    #[test]
    fn same_window_reuses_only_matching_paint_revision_owner_and_format() {
        let mut terminal = Terminal::new(2, 128).unwrap();
        terminal
            .feed(format!("🙂 {}\r\n\r\n", "needle ".repeat(6)).as_bytes())
            .unwrap();
        let mut search = HistorySearch::with_options(1, "needle".into(), true, true).unwrap();
        let mut owner = Attachment {
            session: "projected".into(),
            epoch: 1,
            generation: 1,
        };
        let next =
            |search: &mut HistorySearch, terminal: &Terminal, owner: &Attachment, version| {
                let HistorySearchResponse::Match {
                    start,
                    projection: Some(json),
                    ..
                } = ready_with_projection(search, terminal, Some((owner.clone(), version, true)))
                else {
                    panic!("missing projected match");
                };
                (
                    start,
                    serde_json::from_str::<serde_json::Value>(&json).unwrap(),
                )
            };
        let version = crate::protocol_v4::RENDITION_VERSION;
        let (first_start, first) = next(&mut search, &terminal, &owner, version);
        let cached = Arc::clone(&search.projection.as_ref().unwrap().1);
        let (second_start, second) = next(&mut search, &terminal, &owner, version);
        assert!(second_start < first_start);
        assert_eq!(first, second);
        assert!(Arc::ptr_eq(&cached, &search.projection.as_ref().unwrap().1));

        terminal.set_color_defaults(jterm_engine::colors::TerminalDefaultColors {
            foreground: (1, 2, 3),
            background: (4, 5, 6),
            cursor: (7, 8, 9),
            ansi: [(10, 11, 12); 16],
        });
        let (_, themed) = next(&mut search, &terminal, &owner, version);
        assert_eq!(themed["revision"], first["revision"]);
        assert_eq!(themed["default_background"], "#040506");
        owner.generation += 1;
        let (_, rebound) = next(&mut search, &terminal, &owner, version);
        assert_eq!(rebound["owner"]["generation"], 2);
        let version = crate::protocol_v4::PACKED_VERSION;
        let (_, packed) = next(&mut search, &terminal, &owner, version);
        assert_eq!(packed["version"], version);
        terminal.feed(b"appended\r\n").unwrap();
        terminal.resize(2, 32).unwrap();
        let (_, appended) = next(&mut search, &terminal, &owner, version);
        assert_eq!(appended["cols"], 128);
        assert_eq!(appended["offset"], 1);
        assert_eq!(appended["rows"], packed["rows"]);
        terminal.feed(b"\x1b[3J").unwrap();
        assert!(search.step(&terminal, 1, None).is_err());
        assert!(search.projection.is_none());
    }

    #[test]
    fn acknowledged_page_advances_selection_and_copy_without_repeating_the_text() {
        let mut terminal = Terminal::new(2, 128).unwrap();
        terminal.feed("🙂ab 🙂ab 🙂ab\r\n\r\n".as_bytes()).unwrap();
        let owner = Attachment {
            session: "dense".into(),
            epoch: 1,
            generation: 1,
        };
        let format = Some((owner.clone(), crate::protocol_v4::RENDITION_VERSION, true));
        for regex in [false, true] {
            let mut search = HistorySearch::with_options(5, "ab".into(), true, regex).unwrap();
            let first = ready_with_projection(&mut search, &terminal, format.clone());
            let full_bytes = serde_json::to_vec(&first).unwrap().len();
            let HistorySearchResponse::Match {
                snapshot,
                page_id: Some(id),
                start: 12,
                end: 14,
                ..
            } = first
            else {
                panic!("missing full page")
            };
            let revision = snapshot.revision.parse().unwrap();
            for (direction, position, start) in [
                (SearchDirection::Older, 2, 7),
                (SearchDirection::Older, 3, 2),
                (SearchDirection::Newer, 2, 7),
                (SearchDirection::Newer, 1, 12),
            ] {
                let reply = search
                    .navigate(&terminal, 1, format.clone(), direction, Some(id))
                    .unwrap();
                let encoded = serde_json::to_vec(&reply).unwrap();
                assert!(encoded.len() < full_bytes / 2);
                let decoded: HistorySearchResponse = serde_json::from_slice(&encoded).unwrap();
                let HistorySearchResponse::PageMatch {
                    owner: source,
                    page_id,
                    start: from,
                    end: to,
                    position: index,
                    ..
                } = decoded
                else {
                    panic!("expected a compact result")
                };
                assert_eq!(
                    (&source, page_id, index, from, to),
                    (&owner, id, position, start, start + 2)
                );
                assert_eq!(
                    search
                        .copy_window(&terminal, 5, index as u32, revision, from as u32, to as u32)
                        .unwrap(),
                    "ab"
                );
                assert!(search
                    .copy_window(
                        &terminal,
                        5,
                        index as u32 + 1,
                        revision,
                        from as u32,
                        to as u32
                    )
                    .is_err());
            }
        }
    }

    #[test]
    fn stale_identity_or_changed_rendering_gets_a_full_page_and_ids_never_wrap() {
        let mut terminal = Terminal::new(2, 80).unwrap();
        terminal
            .feed(b"needle needle needle needle needle needle needle needle needle\r\n\r\n")
            .unwrap();
        let mut owner = Attachment {
            session: "page".into(),
            epoch: 1,
            generation: 1,
        };
        let mut search = HistorySearch::new(1, "needle".into()).unwrap();
        let full =
            |search: &mut HistorySearch, terminal: &Terminal, owner: &Attachment, compact, id| {
                let request = Some((
                    owner.clone(),
                    crate::protocol_v4::RENDITION_VERSION,
                    compact,
                ));
                let reply = search
                    .navigate(terminal, 1, request, SearchDirection::Older, id)
                    .unwrap();
                let HistorySearchResponse::Match {
                    projection: Some(_),
                    page_id,
                    ..
                } = reply
                else {
                    panic!("expected a full page")
                };
                page_id
            };
        let first = full(&mut search, &terminal, &owner, true, None).unwrap();
        let wrong = NonZeroU32::new(first.get() + 1);
        assert_eq!(
            full(&mut search, &terminal, &owner, true, wrong),
            Some(first)
        );
        let dense = full(&mut search, &terminal, &owner, false, Some(first)).unwrap();
        assert_ne!(dense, first);
        owner.generation += 1;
        let rebound = full(&mut search, &terminal, &owner, false, Some(dense)).unwrap();
        assert_ne!(rebound, dense);
        terminal.set_color_defaults(jterm_engine::colors::TerminalDefaultColors::default());
        let themed = full(&mut search, &terminal, &owner, false, Some(rebound)).unwrap();
        assert_ne!(themed, rebound);
        terminal.feed(b"append\r\n").unwrap();
        let appended = full(&mut search, &terminal, &owner, false, Some(themed)).unwrap();
        assert_ne!(appended, themed);
        search.page_sequence = u32::MAX;
        assert!(full(&mut search, &terminal, &owner, true, Some(appended)).is_none());
        assert!(full(&mut search, &terminal, &owner, true, Some(first)).is_none());
        terminal.set_history_row_limit(1);
        assert!(search.step(&terminal, 1, None).is_err());
    }

    #[test]
    fn dense_unicode_hits_preserve_absolute_rows_during_appends_and_reverse_navigation() {
        let mut terminal = Terminal::new(2, 16).unwrap();
        for regex in [false, true] {
            terminal.feed(b"\x1b[3J").unwrap();
            terminal.feed("雪🙂xx\r\n".repeat(129).as_bytes()).unwrap();
            terminal.feed(b"\r\n").unwrap();
            let rows = terminal.history_rows();
            let mut search = HistorySearch::with_options(1, "x".into(), true, regex).unwrap();
            for i in (0..258).chain((0..257).rev()) {
                let forward = search.selected.is_none_or(|old| i > old.index);
                if forward && (i == 1 || i == 130) {
                    terminal.feed(b"new x\r\n").unwrap();
                }
                let reply = if forward {
                    ready(&mut search, &terminal)
                } else {
                    search
                        .navigate(&terminal, 1, None, SearchDirection::Newer, None)
                        .unwrap()
                };
                let HistorySearchResponse::Match {
                    snapshot,
                    position,
                    start,
                    end,
                    ..
                } = reply
                else {
                    panic!("missing hit {i}");
                };
                assert_eq!(position, i + 1);
                assert_eq!(snapshot.total_rows, terminal.history_rows());
                let offset = i / 2 + terminal.history_rows() - rows;
                let last = snapshot.offset + snapshot.row_count.unwrap() - 1;
                assert!((snapshot.offset..=last).contains(&offset));
                // Six UTF-16 units per complete line including the hard break.
                let expected = (last - offset) * 6 + 4 - i % 2;
                assert_eq!((start, end), (expected, expected + 1));
                assert_eq!(
                    search
                        .copy_window(
                            &terminal,
                            1,
                            position as u32,
                            snapshot.revision.parse().unwrap(),
                            start as u32,
                            end as u32
                        )
                        .unwrap(),
                    "x"
                );
            }
            assert_eq!(search.matches.len(), 258);
            assert_eq!(search.windows.pages.len(), if regex { 129 } else { 3 });
        }
    }

    #[test]
    fn retrying_oldest_never_reports_a_truncated_navigation_as_complete() {
        let mut terminal = Terminal::new(2, 128).unwrap();
        terminal.feed(b"x\r\n").unwrap();
        for _ in 0..512 {
            terminal.feed(&[b'x'; 128]).unwrap();
            terminal.feed(b"\r\n").unwrap();
        }
        terminal.feed(b"\r\n").unwrap();
        let mut search = HistorySearch::new(1, "x".into()).unwrap();
        let HistorySearchResponse::Match {
            snapshot,
            start,
            end,
            ..
        } = ready(&mut search, &terminal)
        else {
            panic!("newest match not found");
        };
        let oldest = |search: &mut HistorySearch| loop {
            let answer = search.navigate(&terminal, 1, None, SearchDirection::Oldest, None);
            if !matches!(answer, Ok(HistorySearchResponse::More { .. })) {
                break answer;
            }
        };
        for _ in 0..2 {
            assert!(matches!(oldest(&mut search), Err(error) if error.contains("65,536-match")));
        }
        assert_eq!(search.matches.len(), 65_536);
        assert!(
            std::mem::size_of_val(search.matches.as_slice()) <= 768 * 1024,
            "dense hit index consumes {} bytes",
            std::mem::size_of_val(search.matches.as_slice())
        );
        assert_eq!(
            search
                .copy_window(
                    &terminal,
                    1,
                    1,
                    snapshot.revision.parse().unwrap(),
                    start as u32,
                    end as u32
                )
                .unwrap(),
            "x"
        );
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchResponse::Match {
                position: 2,
                complete: false,
                ..
            }
        ));
    }

    #[test]
    fn over_budget_window_cannot_be_skipped_by_another_step() {
        let mut terminal = Terminal::new(2, 32).unwrap();
        terminal.feed(b"x\r\nx oversized\r\nx\r\n\r\n").unwrap();
        let mut search = HistorySearch::with_options(1, "x".into(), true, true).unwrap();
        assert!(matches!(
            ready(&mut search, &terminal),
            HistorySearchResponse::Match { position: 1, .. }
        ));
        search.retained_bytes = MAX_NAVIGATION_BYTES - 1;
        for _ in 0..2 {
            assert!(
                matches!(search.step(&terminal, 1, None), Err(error) if error.contains("8 MiB"))
            );
        }
        assert_eq!(search.matches.len(), 1);
    }

    #[test]
    fn projection_cache_never_reduces_navigation_space_or_limits_delivery() {
        let owner = Attachment {
            session: "budget".into(),
            epoch: 1,
            generation: 1,
        };
        let format = Some((owner, crate::protocol_v4::IMAGE_VERSION, false));
        let mut terminal = Terminal::new(2, 128).unwrap();
        terminal.feed(b"needle\r\n\r\n").unwrap();
        let mut search = HistorySearch::new(1, "needle".into()).unwrap();
        search.retained_bytes = MAX_NAVIGATION_BYTES - "needle".len();
        assert!(matches!(
            ready_with_projection(&mut search, &terminal, format.clone()),
            HistorySearchResponse::Match {
                projection: Some(_),
                page_id: None,
                ..
            }
        ));
        assert_eq!(search.retained_bytes, MAX_NAVIGATION_BYTES);
        assert!(search.projection.is_none());

        terminal.feed(&b"needle\r\n".repeat(64)).unwrap();
        let mut search = HistorySearch::new(2, "needle".into()).unwrap();
        let HistorySearchResponse::Match {
            projection: Some(json),
            page_id: None,
            ..
        } = ready_with_projection(&mut search, &terminal, format)
        else {
            panic!("missing large projection");
        };
        assert!(json.len() > MAX_CACHED_PROJECTION_BYTES);
        assert!(search.projection.is_none());
    }
}
