//! Retained primary-history projection, pagination, and search for `LiveBridge`.
use super::{LiveBridge, HISTORY_PAGE_ROWS, MAX_HISTORY_OFFSET, MIN_HISTORY_PAGE_ROWS};
use crate::{
    history_search::{HistorySearch, HistorySearchRequest, HistorySearchResponse},
    protocol::{HistorySnapshot, MAX_HISTORY_SNAPSHOT_BYTES},
    protocol_v4::{HistorySource, MAX_PROJECTED_HISTORY_ROWS},
    SnapshotFormat,
};
use jterm_engine::{
    history_reflow::HistoryAnchor,
    terminal::{HistoryPage, Terminal},
};

impl LiveBridge {
    /// Independent immutable history snapshot; does not consume or acknowledge a live frame.
    pub fn history(&self, epoch: u32, offset: usize) -> Result<HistorySnapshot, String> {
        self.check(epoch)?;
        let terminal = self.session.as_ref().unwrap().terminal();
        let page = bounded_history_page(terminal, offset)?;
        Ok(HistorySnapshot {
            epoch,
            revision: page.revision.to_string(),
            offset: page.offset,
            total_rows: page.total_rows.min(MAX_HISTORY_OFFSET),
            row_count: Some(page.row_count),
            text: page.text,
        })
    }

    /// Paint and copy one bounded page from the shared primary-history layout.
    pub(crate) fn history_search_for_copy(
        &self,
        epoch: u32,
        id: u32,
        position: u32,
        revision: crate::protocol_v4::Counter,
        start: u32,
        end: u32,
    ) -> Result<String, String> {
        self.check(epoch)?;
        self.history_search
            .as_ref()
            .ok_or("History search selection expired.")?
            .copy_window(
                self.session.as_ref().unwrap().terminal(),
                id,
                position,
                revision.get(),
                start,
                end,
            )
    }

    pub(crate) fn session_terminal_for_history(&self, epoch: u32) -> Result<&Terminal, String> {
        self.check(epoch)?;
        Ok(self.session.as_ref().unwrap().terminal())
    }

    pub fn history_projection(
        &self,
        epoch: u32,
        offset: usize,
        anchor: Option<HistorySource>,
        shift: i32,
    ) -> Result<String, String> {
        self.history_projection_at_version(
            epoch,
            offset,
            anchor,
            shift,
            crate::protocol_v4::IMAGE_VERSION,
        )
    }

    pub fn history_projection_at_version(
        &self,
        epoch: u32,
        offset: usize,
        anchor: Option<HistorySource>,
        shift: i32,
        version: u8,
    ) -> Result<String, String> {
        self.history_projection_at_version_with_compact_offsets(
            epoch, offset, anchor, shift, version, false,
        )
    }

    pub fn history_projection_at_version_with_compact_offsets(
        &self,
        epoch: u32,
        offset: usize,
        anchor: Option<HistorySource>,
        shift: i32,
        version: u8,
        compact_offsets: bool,
    ) -> Result<String, String> {
        let owner = self.attachment(epoch)?;
        let terminal = self.session.as_ref().unwrap().terminal();
        let (layout, first, page) = projected_history_page(terminal, offset, anchor, shift)?;
        crate::semantic_v4::encode_history(
            owner,
            &page,
            crate::semantic_v4::history_columns(&page, layout.columns()),
            page.revision,
            &page.text,
            |row| layout.anchor_at(first + row),
            (version, compact_offsets),
        )
    }

    /// Oldest accessible archive identity after eviction or explicit clear.
    pub fn history_oldest_row(
        &self,
        epoch: u32,
    ) -> Result<Option<crate::protocol_v4::Counter>, String> {
        self.check(epoch)?;
        let session = self.session.as_ref().unwrap();
        let terminal = session.terminal();
        if terminal.alternate_screen_active()
            || (!session.is_drained() && terminal.publication_held())
        {
            return Ok(None);
        }
        Ok(terminal
            .history_extent()
            .start
            .checked_add(1)
            .and_then(crate::protocol_v4::Counter::new))
    }

    pub fn fullscreen_codex(&self, epoch: u32) -> Result<bool, String> {
        self.check(epoch)?;
        let session = self.session.as_ref().unwrap();
        Ok(session.foreground_is_codex())
    }

    pub fn inline_codex_history(&self, epoch: u32) -> Result<bool, String> {
        self.check(epoch)?;
        let session = self.session.as_ref().unwrap();
        Ok(session.terminal().history_rows() != 0 && session.foreground_is_codex())
    }

    pub fn search_history(
        &mut self,
        epoch: u32,
        request: HistorySearchRequest,
        format: SnapshotFormat,
    ) -> Result<HistorySearchResponse, String> {
        self.search_history_with_compact_offsets(epoch, request, format, false)
    }

    pub fn search_history_with_compact_offsets(
        &mut self,
        epoch: u32,
        request: HistorySearchRequest,
        format: SnapshotFormat,
        compact_offsets: bool,
    ) -> Result<HistorySearchResponse, String> {
        self.check(epoch)?;
        request.validate()?;
        let projection = format
            .history_version()
            .map(|version| {
                self.attachment(epoch)
                    .map(|owner| (owner, version, compact_offsets))
            })
            .transpose()?;
        if request.restart {
            if self
                .history_search
                .as_ref()
                .is_some_and(|search| search.id >= request.id)
            {
                return Err("stale history search".into());
            }
            self.history_search = Some(HistorySearch::with_options(
                request.id,
                request.query.clone(),
                request.match_case,
                request.regex,
            )?);
        }
        let search = self
            .history_search
            .as_mut()
            .filter(|search| search.matches(&request))
            .ok_or("start a new history search")?;
        search.navigate(
            self.session.as_ref().unwrap().terminal(),
            epoch,
            projection,
            request.direction,
            request.reuse_page,
        )
    }
}

pub(crate) fn projected_history_page(
    terminal: &Terminal,
    offset: usize,
    anchor: Option<HistorySource>,
    shift: i32,
) -> Result<
    (
        std::sync::Arc<jterm_engine::history_reflow::HistoryLayout>,
        usize,
        HistoryPage,
    ),
    String,
> {
    if offset > MAX_PROJECTED_HISTORY_ROWS
        || shift.unsigned_abs() as usize > MAX_PROJECTED_HISTORY_ROWS
        || (anchor.is_none() && shift != 0)
    {
        return Err("history page out of bounds".into());
    }
    let anchor = anchor
        .map(|source| {
            let anchor = HistoryAnchor {
                row: source.row.get() - 1,
                column: source.column,
            };
            if !terminal.retains_history_anchor(anchor) {
                return Err("History source expired. Refresh to view retained rows.");
            }
            Ok(anchor)
        })
        .transpose()?;
    let layout = terminal.history_layout_for_viewport()?;
    let start = anchor.map(|anchor| layout.row_at(anchor).saturating_add_signed(shift as isize));
    let mut limit = HISTORY_PAGE_ROWS;
    loop {
        let latest = layout.len().saturating_sub(limit);
        let first = start.map_or_else(|| latest.saturating_sub(offset), |start| start.min(latest));
        if let Some(page) = terminal.projected_history_viewport_page_with_text_limit(
            &layout,
            first,
            limit,
            MAX_HISTORY_SNAPSHOT_BYTES,
        )? {
            return Ok((layout, first, page));
        }
        if limit <= MIN_HISTORY_PAGE_ROWS {
            return Err("history snapshot exceeds its byte limit".into());
        }
        limit /= 2;
    }
}

pub(super) fn bounded_history_page(
    terminal: &Terminal,
    offset: usize,
) -> Result<HistoryPage, String> {
    if offset > MAX_HISTORY_OFFSET {
        return Err("history page out of bounds".into());
    }
    let rows = terminal.history_rows().min(MAX_HISTORY_OFFSET);
    let mut limit = HISTORY_PAGE_ROWS;
    loop {
        let oldest_offset = rows.saturating_sub(limit);
        if let Some(page) = terminal.history_page_with_text_limit(
            offset.min(oldest_offset),
            limit,
            MAX_HISTORY_SNAPSHOT_BYTES,
        )? {
            return Ok(page);
        }
        if limit <= MIN_HISTORY_PAGE_ROWS {
            return Err("history snapshot exceeds its byte limit".into());
        }
        limit /= 2;
    }
}
