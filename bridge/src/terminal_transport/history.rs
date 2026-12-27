//! Anchored, read-only history projection, search and exact copy for SSH.
use crate::{
    live::LiveBridge, protocol::MAX_HISTORY_SNAPSHOT_BYTES, protocol_v4::HistorySource,
    semantic::Attachment,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
pub const VERSION: u8 = 1;
pub const NAVIGATION_VERSION: u8 = 1;
pub const DEFAULT_RETAINED_ROWS: usize = 10_000;
pub(crate) fn negotiated(reply: &serde_json::Value) -> bool {
    reply
        .get("projected_history_version")
        .and_then(serde_json::Value::as_u64)
        == Some(u64::from(VERSION))
        && reply
            .get("projected_history_relay_version")
            .and_then(serde_json::Value::as_u64)
            == Some(u64::from(VERSION))
}
pub(crate) fn navigation_negotiated(reply: &serde_json::Value) -> bool {
    let version = Some(u64::from(NAVIGATION_VERSION));
    negotiated(reply)
        && reply
            .get("history_navigation_version")
            .and_then(serde_json::Value::as_u64)
            == version
        && reply
            .get("history_navigation_relay_version")
            .and_then(serde_json::Value::as_u64)
            == version
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CellSelection {
    pub anchor: HistorySource,
    pub columns: u16,
    pub start_row: u16,
    pub start_col: u16,
    pub end_row: u16,
    pub end_col: u16,
    #[serde(default)]
    pub expected: Option<String>,
    #[serde(default, alias = "expectedSha256")]
    pub expected_sha256: Option<String>,
    #[serde(default, alias = "rawRows")]
    pub raw_rows: bool,
    #[serde(default, alias = "rowCount")]
    pub row_count: Option<u16>,
    #[serde(default)]
    pub rectangular: bool,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub enum Selection {
    Search(SearchSelection),
    Cells(CellSelection),
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SearchSelection {
    pub search_id: u32,
    pub position: u32,
    pub revision: crate::protocol_v4::Counter,
    pub start: u32,
    pub end: u32,
    #[serde(default)]
    pub expected: Option<String>,
    #[serde(default, alias = "expectedSha256")]
    pub expected_sha256: Option<String>,
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct CopyReceipt {
    pub owner: Attachment,
    pub text: String,
}
impl LiveBridge {
    pub fn copy_projected_history(
        &self,
        owner: &Attachment,
        selection: Selection,
    ) -> Result<CopyReceipt, String> {
        let epoch = self.validate_attachment(owner)?;
        match &selection {
            Selection::Search(selection) => {
                validate_proof(&selection.expected, &selection.expected_sha256)?;
                let text = self.history_search_for_copy(
                    epoch,
                    selection.search_id,
                    selection.position,
                    selection.revision,
                    selection.start,
                    selection.end,
                )?;
                verify_proof(&text, &selection.expected, &selection.expected_sha256)?;
                return Ok(CopyReceipt {
                    owner: owner.clone(),
                    text,
                });
            }
            Selection::Cells(selection) => {
                validate_proof(&selection.expected, &selection.expected_sha256)?;
                if selection.columns == 0 || selection.columns > 256 {
                    return Err("Invalid history columns.".into());
                }
            }
        }
        let Selection::Cells(selection) = selection else {
            unreachable!()
        };
        let terminal = self.session_terminal_for_history(epoch)?;
        let (page, columns) = if selection.raw_rows {
            let count = selection
                .row_count
                .filter(|count| (1..=128).contains(count))
                .ok_or("Choose a bounded raw history window.")?;
            if selection.anchor.column != 0 {
                return Err("Raw history windows start at a physical row.".into());
            }
            let start = selection.anchor.row.get() - 1;
            let extent = terminal.history_extent();
            let end = start
                .checked_add(u64::from(count))
                .ok_or("Invalid history source.")?;
            if start < extent.start || end > extent.end {
                return Err("History source expired. Refresh to copy retained rows.".into());
            }
            let offset = usize::try_from(extent.end - end)
                .map_err(|_| "History offset exceeds its bound.")?;
            let page = terminal.history_page(offset, usize::from(count))?;
            let columns = crate::semantic_v4::history_columns(&page, 1);
            (page, columns)
        } else {
            let (layout, first, page) =
                crate::live::projected_history_page(terminal, 0, Some(selection.anchor), 0)?;
            if !layout.anchor_at(first).is_some_and(|source| {
                source.row.checked_add(1) == Some(selection.anchor.row.get())
                    && source.column == selection.anchor.column
            }) {
                return Err(
                    "History selection source changed. Refresh to copy its current text.".into(),
                );
            }
            let columns = crate::semantic_v4::history_columns(&page, layout.columns());
            (page, columns)
        };
        if columns != usize::from(selection.columns) {
            return Err("History selection changed. Refresh to copy its current text.".into());
        }
        let text = if selection.rectangular {
            rectangle_text(&page, &selection)?
        } else {
            page.selection_text(
                usize::from(selection.start_row),
                usize::from(selection.start_col),
                usize::from(selection.end_row),
                usize::from(selection.end_col),
            )?
        };
        verify_proof(&text, &selection.expected, &selection.expected_sha256)?;
        Ok(CopyReceipt {
            owner: owner.clone(),
            text,
        })
    }
}

fn rectangle_text(
    page: &jterm_engine::terminal::HistoryPage,
    selection: &CellSelection,
) -> Result<String, String> {
    let (top, bottom, left, right) = (
        usize::from(selection.start_row),
        usize::from(selection.end_row),
        usize::from(selection.start_col),
        usize::from(selection.end_col),
    );
    let columns = usize::from(selection.columns);
    if top >= bottom || bottom > page.row_count || left >= right || right > columns {
        return Err("Invalid rectangular history selection.".into());
    }
    let mut text = String::new();
    for row in top..bottom {
        if row > top {
            text.push('\n');
        }
        let cells = &page.row(row).ok_or("History source expired.")?.cells;
        let mut first = left;
        let mut last = right;
        if first > 0
            && cells
                .get(first)
                .is_some_and(|cell| cell.flags.wide_continuation())
        {
            first -= 1;
        }
        if last < columns
            && cells.get(last - 1).is_some_and(|cell| {
                jterm_protocol::engine_projection::cell_width(cell.flags, last - 1, columns) == 2
            })
        {
            last += 1;
        }
        for column in first..last {
            match cells.get(column) {
                Some(cell) if cell.flags.wide_continuation() => {}
                Some(cell) => {
                    if let Some(cluster) = page.cluster_text(row, column) {
                        text.push_str(cluster);
                    } else {
                        text.push(cell.character);
                    }
                }
                None => text.push(' '),
            }
            if text.len() > MAX_HISTORY_SNAPSHOT_BYTES {
                return Err("History selection exceeds its bound.".into());
            }
        }
    }
    Ok(text)
}

fn validate_proof(expected: &Option<String>, digest: &Option<String>) -> Result<(), String> {
    if expected.is_some() == digest.is_some()
        || expected.as_ref().is_some_and(|text| text.len() > 16384)
        || digest.as_ref().is_some_and(|digest| {
            digest.len() != 64
                || !digest
                    .bytes()
                    .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
    {
        return Err("Provide one bounded history selection text or SHA-256 digest.".into());
    }
    Ok(())
}
fn verify_proof(
    text: &str,
    expected: &Option<String>,
    digest: &Option<String>,
) -> Result<(), String> {
    let matches = expected.as_ref().map_or_else(
        || Some(format!("{:x}", Sha256::digest(text.as_bytes()))).as_ref() == digest.as_ref(),
        |expected| expected == text,
    );
    if text.len() > MAX_HISTORY_SNAPSHOT_BYTES || !matches {
        return Err("History selection changed. Refresh to copy its current text.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn capability_requires_both_current_owner_and_relay_without_changing_legacy_history() {
        for value in [
            json!("old-id"),
            json!({}),
            json!({"projected_history_version":1}),
            json!({"projected_history_relay_version":1}),
            json!({"projected_history_version":2,"projected_history_relay_version":1}),
        ] {
            assert!(!negotiated(&value));
        }
        assert!(negotiated(
            &json!({"projected_history_version":1,"projected_history_relay_version":1})
        ));
        let owner = json!({"session":"a".repeat(32),"epoch":1,"generation":1});
        assert!(serde_json::from_value::<super::super::Command>(
            json!({"kind":"history","owner":owner,"offset":0,"frameVersion":8})
        )
        .is_err());
        assert!(serde_json::from_value::<super::super::Command>(json!({"kind":"history_projected","owner":owner,"offset":0,"frameVersion":8,"compactOffsets":true})).is_ok());
    }
    #[test]
    fn extended_navigation_needs_matching_host_and_relay_capabilities() {
        let mut caps = json!({"projected_history_version":1,"projected_history_relay_version":1});
        assert!(!navigation_negotiated(&caps));
        caps["history_navigation_version"] = NAVIGATION_VERSION.into();
        assert!(!navigation_negotiated(&caps));
        caps["history_navigation_relay_version"] = NAVIGATION_VERSION.into();
        assert!(navigation_negotiated(&caps));
        for field in [
            "projected_history_version",
            "projected_history_relay_version",
            "history_navigation_version",
            "history_navigation_relay_version",
        ] {
            let mut changed = caps.clone();
            changed[field] = 2.into();
            assert!(!navigation_negotiated(&changed));
        }
    }

    #[test]
    fn rectangle_copy_preserves_clusters_wide_boundaries_and_padding() {
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 8).unwrap();
        terminal.enable_grapheme_clusters();
        terminal
            .feed("中e\u{301}🙂\r\nA\r\n\r\n".as_bytes())
            .unwrap();
        let page = terminal.history_page(0, 2).unwrap();
        let selection:CellSelection=serde_json::from_value(json!({"anchor":{"row":"1","column":0},"columns":8,
            "start_row":0,"start_col":1,"end_row":2,"end_col":5,"rectangular":true,"expected":"中é🙂\n    "})).unwrap();
        assert_eq!(rectangle_text(&page, &selection).unwrap(), "中é🙂\n    ");
        let text = "中é🙂";
        let hash = format!("{:x}", Sha256::digest(text.as_bytes()));
        validate_proof(&None, &Some(hash.clone())).unwrap();
        verify_proof(text, &None, &Some(hash)).unwrap();
        assert!(verify_proof(text, &Some("different".into()), &None).is_err());
        assert!(validate_proof(&Some(text.into()), &Some("0".repeat(64))).is_err());
    }
}
