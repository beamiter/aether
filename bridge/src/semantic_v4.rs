//! Convert immutable engine paint state to bounded Channel frames.

use crate::{
    cell_width, cursor_shape, protocol_v4 as wire, semantic::validate_grid, DENSE_FRAME_VERSION,
};
use base64::{engine::general_purpose::STANDARD, Engine as _};
use jterm_engine::{
    colors::ColorState,
    frame::{CellFrame, Row, Screen},
    grid::UnderlineColorRun,
    history_reflow::HistoryAnchor,
    retained_bytes::{RetainedBytes, RetainedBytesBudget},
    terminal::{HistoryPage, InlineImage, InlineRaster, MAX_MEDIA_PIXELS_BYTES},
    HyperlinkId, UnderlineStyle, WrapMargin,
};
use jterm_protocol::{
    engine_projection::{paint_rgb, same_cell_colors},
    terminal::RgbColor,
};
use std::{
    collections::{btree_map::Entry, BTreeMap, BTreeSet},
    io::{self, Write},
    ops::Range,
    sync::{Arc, OnceLock},
};

const JSON_WORKSPACE_BYTES: usize = wire::MAX_ENCODED_FRAME_BYTES + wire::MAX_ENCODED_IMAGE_BYTES;
const PROCESS_JSON_WORKSPACE_BYTES: usize = 4 * JSON_WORKSPACE_BYTES;
pub(crate) const ENCODERS_BUSY: &str = "terminal channel encoders are temporarily busy";
const DENSE_CELL_BYTES: usize = 9;
const MAX_DIRECT_PENS: usize = 6;

/// Parts the native Channel can carry outside a frame's JSON.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct BinaryChannelParts {
    pub cells: bool,
    pub rasters: bool,
    /// Allow binary dense deltas to point at a smaller span in their base row.
    pub cell_spans: bool,
}

/// A bounded JSON frame and its separately carried cell and image bytes.
#[derive(Debug)]
pub struct EncodedChannelFrame {
    json: String,
    cells: Vec<u8>,
    rgba: Vec<u8>,
}

impl EncodedChannelFrame {
    pub fn as_json(&self) -> &str {
        &self.json
    }

    pub fn into_json(self) -> String {
        self.json
    }

    pub fn image_bytes(&self) -> usize {
        self.rgba.len()
    }

    pub fn cell_bytes(&self) -> usize {
        self.cells.len()
    }

    /// Consume the encoded frame without discarding its bounded JSON metadata.
    pub fn into_parts(self) -> (String, Vec<u8>, Vec<u8>) {
        (self.json, self.cells, self.rgba)
    }

    pub fn into_binary_parts(self) -> (Vec<u8>, Vec<u8>) {
        (self.cells, self.rgba)
    }

    pub fn into_image_bytes(self) -> Vec<u8> {
        self.rgba
    }
}

pub(crate) struct FrameScratch {
    _reservation: RetainedBytes,
}

impl FrameScratch {
    pub(crate) fn acquire() -> Option<Self> {
        static PROCESS: OnceLock<Arc<RetainedBytesBudget>> = OnceLock::new();
        let process = PROCESS
            .get_or_init(|| Arc::new(RetainedBytesBudget::new(PROCESS_JSON_WORKSPACE_BYTES)));
        Self::reserve_from(process)
    }

    fn reserve_from(process: &Arc<RetainedBytesBudget>) -> Option<Self> {
        Some(Self {
            _reservation: process.reserve(JSON_WORKSPACE_BYTES)?,
        })
    }

    pub(crate) fn encode(
        &self,
        previous: Option<&CellFrame>,
        frame: &CellFrame,
        session: &str,
        version: u8,
    ) -> Result<(wire::Counter, String), String> {
        self.encode_frame(
            previous,
            frame,
            session,
            version,
            BinaryChannelParts::default(),
        )
        .map(|(revision, frame)| (revision, frame.into_json()))
    }

    pub(crate) fn encode_frame(
        &self,
        previous: Option<&CellFrame>,
        frame: &CellFrame,
        session: &str,
        version: u8,
        binary: BinaryChannelParts,
    ) -> Result<(wire::Counter, EncodedChannelFrame), String> {
        self.encode_frame_for_epoch(
            previous,
            frame,
            session,
            version,
            binary,
            frame.stamp().epoch,
        )
    }
    /// A transport owner may use a fresh native runtime whose internal epoch
    /// begins at one. Publish its caller-owned epoch consistently for Channel
    /// snapshots, deltas and resource generations.
    pub(crate) fn encode_frame_for_epoch(
        &self,
        previous: Option<&CellFrame>,
        frame: &CellFrame,
        session: &str,
        version: u8,
        binary: BinaryChannelParts,
        epoch: u64,
    ) -> Result<(wire::Counter, EncodedChannelFrame), String> {
        let packed = version == DENSE_FRAME_VERSION || wire::supports_packed_rows(version);
        let mut cells = if binary.cells {
            let estimated_rows = if previous.is_some() {
                2
            } else {
                frame.rows().len()
            };
            Vec::with_capacity(
                (DENSE_CELL_BYTES * frame.cols() * estimated_rows)
                    .min(wire::MAX_ENCODED_FRAME_BYTES),
            )
        } else {
            Vec::new()
        };
        let mut projected = project_update(
            previous,
            frame,
            session,
            version,
            binary,
            &mut cells,
            |row| {
                if packed {
                    pack_row(row)
                } else {
                    EncodedRow::Cells(row)
                }
            },
        )?;
        let stamp = match &mut projected.update {
            wire::UpdateRows::Snapshot { stamp, .. } | wire::UpdateRows::Delta { stamp, .. } => {
                stamp
            }
        };
        stamp.epoch = counter(epoch)?;
        stamp.resource_generation = stamp.epoch;
        encode_update(projected, cells)
    }
}

fn encode_update(
    projected: ProjectedUpdate<'_>,
    cells: Vec<u8>,
) -> Result<(wire::Counter, EncodedChannelFrame), String> {
    let ProjectedUpdate {
        update,
        rasters,
        wrap_margins,
        wrap_copy_ends,
        hard_copy_ends,
    } = projected;
    let revision = update.revision();
    let frame_budget = wire::MAX_ENCODED_FRAME_BYTES
        .checked_sub(cells.len())
        .ok_or("terminal frame exceeds packed cell byte limit")?;
    let images = match &update {
        wire::UpdateRows::Snapshot { images, .. } | wire::UpdateRows::Delta { images, .. } => {
            images
        }
    };
    if rasters.is_empty()
        && wrap_margins.is_empty()
        && wrap_copy_ends.is_empty()
        && hard_copy_ends.is_empty()
    {
        return Ok((
            revision,
            EncodedChannelFrame {
                json: encode_json(&update, images, frame_budget)?,
                cells,
                rgba: Vec::new(),
            },
        ));
    }
    #[derive(serde::Serialize)]
    struct FrameMetadata<'a, R> {
        #[serde(flatten)]
        update: &'a wire::UpdateRows<R>,
        #[serde(skip_serializing_if = "Option::is_none")]
        images: Option<Vec<&'a RasterMetadata>>,
        #[serde(skip_serializing_if = "<[WrapMarginEntry]>::is_empty")]
        wrap_margins: &'a [WrapMarginEntry],
        #[serde(skip_serializing_if = "<[WrapCopyEnd]>::is_empty")]
        wrap_copy_ends: &'a [WrapCopyEnd],
        #[serde(skip_serializing_if = "<[WrapCopyEnd]>::is_empty")]
        hard_copy_ends: &'a [WrapCopyEnd],
    }
    let metadata = FrameMetadata {
        update: &update,
        images: (!rasters.is_empty())
            .then(|| rasters.iter().map(|image| &image.metadata).collect()),
        wrap_margins: &wrap_margins,
        wrap_copy_ends: &wrap_copy_ends,
        hard_copy_ends: &hard_copy_ends,
    };
    if rasters.is_empty() {
        return Ok((
            revision,
            EncodedChannelFrame {
                json: encode_json(&metadata, images, frame_budget)?,
                cells,
                rgba: Vec::new(),
            },
        ));
    }
    let json = encode_bounded_json(&metadata, frame_budget)?;
    let bytes = rasters
        .iter()
        .map(ProjectedRaster::binary_len)
        .sum::<usize>();
    if bytes > wire::MAX_IMAGE_BYTES + MAX_MEDIA_PIXELS_BYTES {
        return Err("terminal frame exceeds animation byte limit".into());
    }
    // Reserve space for the frame metadata and Channel envelope so delivery
    // can reuse this allocation when there is a single image-bearing frame.
    let mut rgba = Vec::with_capacity(bytes + json.len() + 1024);
    for image in rasters {
        if image.metadata.timeline.is_some() {
            for (pixels, _) in image.raster.frames() {
                rgba.extend_from_slice(pixels);
            }
        } else {
            rgba.extend_from_slice(image.raster.rgba());
        }
    }
    Ok((revision, EncodedChannelFrame { json, cells, rgba }))
}

pub(crate) fn encode(
    previous: Option<&CellFrame>,
    frame: &CellFrame,
    session: &str,
    version: u8,
) -> Result<(wire::Counter, String), String> {
    FrameScratch::acquire()
        .ok_or(ENCODERS_BUSY)?
        .encode(previous, frame, session, version)
}

pub(crate) fn encode_for_epoch(
    previous: Option<&CellFrame>,
    frame: &CellFrame,
    session: &str,
    version: u8,
    epoch: u32,
) -> Result<(wire::Counter, String), String> {
    if frame.stamp().epoch == u64::from(epoch) {
        return encode(previous, frame, session, version);
    }
    FrameScratch::acquire()
        .ok_or(ENCODERS_BUSY)?
        .encode_frame_for_epoch(
            previous,
            frame,
            session,
            version,
            BinaryChannelParts::default(),
            u64::from(epoch),
        )
        .map(|(revision, frame)| (revision, frame.into_json()))
}

fn encode_json(
    value: &impl serde::Serialize,
    images: &[wire::ImageResource],
    frame_budget: usize,
) -> Result<String, String> {
    let limit = frame_budget + images.iter().map(|image| image.rgba.len()).sum::<usize>();
    if limit > JSON_WORKSPACE_BYTES {
        return Err("terminal frame exceeds its encoding workspace".into());
    }
    encode_bounded_json(value, limit)
}

fn encode_bounded_json(value: &impl serde::Serialize, limit: usize) -> Result<String, String> {
    let mut data = BoundedJson {
        bytes: Vec::with_capacity(limit.min(4096)),
        limit,
    };
    let mut writer = serde_json::Serializer::with_formatter(&mut data, FrameFormatter);
    value
        .serialize(&mut writer)
        .map_err(|error| error.to_string())?;
    String::from_utf8(data.bytes).map_err(|_| "invalid frame encoding".into())
}

pub(crate) fn history_columns(page: &HistoryPage, minimum: usize) -> usize {
    (0..page.row_count)
        .filter_map(|index| page.row(index))
        .map(|row| row.cells.len())
        .fold(minimum, usize::max)
}

pub(crate) fn encode_history(
    owner: crate::semantic::Attachment,
    page: &HistoryPage,
    cols: usize,
    revision: u64,
    text: &str,
    source_at: impl Fn(usize) -> Option<HistoryAnchor>,
    (version, compact_offsets): (u8, bool),
) -> Result<String, String> {
    if (version != wire::IMAGE_VERSION && !wire::supports_packed_rows(version))
        || !(1..=wire::MAX_COLUMNS).contains(&cols)
        || page.row_count > wire::MAX_ROWS
        || page.total_rows > wire::MAX_PROJECTED_HISTORY_ROWS
        || page.offset + page.row_count > page.total_rows
        || text.len() > crate::protocol::MAX_HISTORY_SNAPSHOT_BYTES
        || !text.starts_with(&page.text)
    {
        return Err("invalid history projection bounds".into());
    }
    let _scratch = FrameScratch::acquire().ok_or(ENCODERS_BUSY)?;
    let history = HistoryEncoding {
        owner,
        page,
        cols,
        revision,
        text,
        version,
        compact_offsets,
    };
    if wire::supports_packed_rows(version) {
        encode_history_rows(history, source_at, pack_row)
    } else {
        encode_history_rows(history, source_at, std::convert::identity)
    }
}

#[derive(serde::Serialize)]
struct HistoryRowEncoding<R> {
    source: wire::HistorySource,
    paint: R,
    #[serde(skip_serializing_if = "Option::is_none")]
    text_offsets: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text_offset_runs: Option<Vec<[u32; 2]>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    uncertain_reference_boundary: Option<bool>,
}

#[derive(serde::Serialize)]
struct HistoryViewEncoding<R> {
    version: u8,
    owner: crate::semantic::Attachment,
    revision: wire::Counter,
    offset: u32,
    total_rows: u32,
    cols: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    default_background: Option<RgbColor>,
    text: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    reference_start_complete: Option<bool>,
    rows: Vec<HistoryRowEncoding<R>>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    hyperlinks: Vec<wire::Hyperlink>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    images: Vec<wire::ImageResource>,
}

fn compact_text_offsets(offsets: &[u32], start: u32) -> Option<Vec<[u32; 2]>> {
    if offsets.first().copied() != Some(start) {
        return None;
    }
    let mut runs: Vec<[u32; 2]> = Vec::new();
    for pair in offsets.windows(2) {
        let delta = pair[1].checked_sub(pair[0])?;
        if let Some(run) = runs.last_mut().filter(|run| run[1] == delta) {
            run[0] += 1;
        } else {
            runs.push([1, delta]);
        }
    }
    let digits = |number: u32| {
        if number == 0 {
            1
        } else {
            number.ilog10() as usize + 1
        }
    };
    let compact_size = "\"text_offset_runs\":[".len()
        + runs
            .iter()
            .map(|run| digits(run[0]) + digits(run[1]) + 3)
            .sum::<usize>()
        + runs.len().saturating_sub(1)
        + 1;
    // Each boundary needs at least one digit; commas and the closing bracket
    // add exactly one more byte per boundary. The start check proves nonempty.
    if compact_size < "\"text_offsets\":[".len() + 2 * offsets.len() {
        return Some(runs);
    }
    let legacy_size = "\"text_offsets\":[".len()
        + offsets.iter().copied().map(digits).sum::<usize>()
        + offsets.len().saturating_sub(1)
        + 1;
    (compact_size < legacy_size).then_some(runs)
}

struct HistoryEncoding<'a> {
    owner: crate::semantic::Attachment,
    page: &'a HistoryPage,
    cols: usize,
    revision: u64,
    text: &'a str,
    version: u8,
    compact_offsets: bool,
}

fn encode_history_rows<'a, R: serde::Serialize>(
    history: HistoryEncoding<'a>,
    source_at: impl Fn(usize) -> Option<HistoryAnchor>,
    mut encode_row: impl FnMut(wire::RowData<EncodedCell<'a>>) -> R,
) -> Result<String, String> {
    let HistoryEncoding {
        owner,
        page,
        cols,
        revision,
        text,
        version,
        compact_offsets,
    } = history;
    let mut projection = Projection {
        images_enabled: true,
        colors: page.paint_colors(),
        extended_rendition: version == wire::RENDITION_VERSION,
        ..Projection::default()
    };
    let mut next_start = 0;
    let rows = page
        .copy_offsets_utf16()?
        .into_iter()
        .enumerate()
        .map(|(index, text_offsets)| {
            let row = page.row(index).ok_or("missing history row")?;
            if row.cells.len() > cols {
                return Err("history row exceeds its viewport".into());
            }
            let cells = projection.cells(
                row,
                page.row_clusters(index),
                |id| page.hyperlink_target(id),
                page.underline_color_runs(index),
            )?;
            let image_slices = projection.image_slices(
                page.inline_images(index)
                    .filter(|(_, image, _)| image.raster().is_some()),
            )?;
            let source = source_at(index).ok_or("missing history source row")?;
            let row_id = source
                .row
                .checked_add(1)
                .ok_or("history source exhausted")?;
            let runs = compact_offsets
                .then(|| compact_text_offsets(&text_offsets, next_start))
                .flatten();
            next_start =
                text_offsets.last().copied().unwrap_or(next_start) + u32::from(!row.wrapped);
            Ok(HistoryRowEncoding {
                source: wire::HistorySource {
                    row: counter(row_id)?,
                    column: source.column,
                },
                paint: encode_row(wire::RowData {
                    wrapped: row.wrapped,
                    cells,
                    image_slices,
                }),
                text_offsets: runs.is_none().then_some(text_offsets),
                text_offset_runs: runs,
                uncertain_reference_boundary: (version == wire::RENDITION_VERSION)
                    .then(|| page.has_uncertain_reference_boundary(index)),
            })
        })
        .collect::<Result<_, String>>()?;
    let (hyperlinks, rasters) = projection.into_resources();
    let images = rasters.into_iter().map(ProjectedRaster::base64).collect();
    let view = HistoryViewEncoding {
        owner,
        revision: counter(revision)?,
        version,
        cols: cols as u16,
        offset: page.offset as u32,
        total_rows: page.total_rows as u32,
        rows,
        text: text.into(),
        reference_start_complete: (version == wire::RENDITION_VERSION)
            .then(|| page.reference_start_complete()),
        hyperlinks,
        images,
        default_background: page
            .paint_colors()
            .map(|colors| colors.effective_background().into()),
    };
    encode_json(&view, &view.images, wire::MAX_ENCODED_FRAME_BYTES)
}

type WrapMarginEntry = (u16, &'static str);
type WrapCopyEnd = (u16, u16);

struct ProjectedUpdate<'a> {
    update: wire::UpdateRows<EncodedRow<'a>>,
    rasters: Vec<ProjectedRaster<'a>>,
    wrap_margins: Vec<WrapMarginEntry>,
    wrap_copy_ends: Vec<WrapCopyEnd>,
    hard_copy_ends: Vec<WrapCopyEnd>,
}

/// Whole hard lines omit unwritten blanks when copied across a line break.
/// The frame still paints and hit-tests all physical cells.
fn hard_copy_end(frame: &CellFrame, index: usize) -> Option<u16> {
    let row = &frame.rows()[index];
    if row.wrapped {
        return None;
    }
    let content_end = row
        .cells
        .iter()
        .rposition(|cell| {
            if cell.character != ' ' || !cell.hyperlink_id.is_none() {
                return true;
            }
            // Untouched padding has neither explicit occupancy nor decorations.
            // Background color alone has no effect on copy extent.
            cell.flags != Default::default()
                && (cell.is_written_space()
                    || cell.flags.wide()
                    || cell.flags.wide_continuation()
                    || cell.flags.underline() != UnderlineStyle::None
                    || cell.flags.strikethrough()
                    || cell.flags.overline())
        })
        .map_or(0, |column| column + 1);
    let cluster_end = if frame.has_annotations() {
        frame
            .row_clusters(index)
            .last()
            .map_or(0, |(column, _)| column + 1)
    } else {
        0
    };
    let end = content_end.max(cluster_end);
    (end < row.cells.len()).then_some(end as u16)
}

fn project_update<'a>(
    previous: Option<&CellFrame>,
    frame: &'a CellFrame,
    session: &str,
    version: u8,
    binary: BinaryChannelParts,
    cells: &mut Vec<u8>,
    mut prepare_row: impl FnMut(wire::RowData<EncodedCell<'a>>) -> EncodedRow<'a>,
) -> Result<ProjectedUpdate<'a>, String> {
    validate_grid(frame)?;
    let engine_stamp = frame.stamp();
    let cursor = frame.cursor();
    let colors = frame.paint_colors();
    let stamp = wire::Stamp {
        version,
        session: session.into(),
        epoch: counter(engine_stamp.epoch)?,
        revision: counter(engine_stamp.revision)?,
        layout: counter(engine_stamp.layout)?,
        resource_generation: counter(engine_stamp.epoch)?,
        screen: match engine_stamp.screen {
            Screen::Primary => wire::Screen::Primary,
            Screen::Alternate => wire::Screen::Alternate,
        },
        cursor_row: cursor.row as u16,
        cursor_col: cursor.col as u16,
        cursor_visible: cursor.visible,
        cursor_shape: cursor_shape(cursor.shape),
        cursor_color: colors.map(|colors| colors.effective_cursor().into()),
        pending_wrap: cursor.pending_wrap,
    };
    let row_moves = version == DENSE_FRAME_VERSION || wire::supports_row_moves(version);
    let mut projection = Projection {
        images_enabled: version == wire::IMAGE_VERSION || row_moves,
        timelines: binary.rasters && version == DENSE_FRAME_VERSION,
        colors,
        extended_rendition: version == wire::RENDITION_VERSION || version == DENSE_FRAME_VERSION,
        ..Projection::default()
    };
    let dense = version == DENSE_FRAME_VERSION;
    // These proofs belong to the current frame, even when a row's paint is
    // retained from the base. Every v9 update carries all of its known margins.
    let mut wrap_margins = Vec::new();
    let mut wrap_copy_ends = Vec::new();
    let mut hard_copy_ends = if dense {
        Vec::with_capacity(frame.rows().len())
    } else {
        Vec::new()
    };
    if dense {
        for index in 0..frame.rows().len() {
            if let Some(end) = hard_copy_end(frame, index) {
                hard_copy_ends.push((index as u16, end));
            }
            if let Some(end) = frame.synthetic_copy_suffix_start(index) {
                wrap_copy_ends.push((index as u16, end as u16));
            }
            let kind = match frame.wrap_margin(index) {
                WrapMargin::Unknown => continue,
                WrapMargin::WrittenSpace => "written_space",
                WrapMargin::SyntheticGap => "synthetic_gap",
                WrapMargin::Resized => "resized",
            };
            wrap_margins.push((index as u16, kind));
        }
    }
    let cell_spans = dense && binary.cells && binary.cell_spans;
    // Stop probing after consecutive misses, so complex screens pay a
    // bounded cost whether we're encoding a snapshot or a scrolling delta.
    let mut misses = 0;
    let mut try_direct = |index: usize,
                          projection: &mut Projection<'a>,
                          bytes: Option<&mut Vec<u8>>,
                          span: Option<&Range<usize>>| {
        if !dense || !binary.cells || misses >= 4 {
            return Ok::<_, String>(None);
        }
        let row = try_direct_row(frame, index, projection, bytes, span)?;
        misses = if row.is_some() { 0 } else { misses + 1 };
        Ok(row)
    };
    // Oversized combinations of independent graphics protocols can exhaust
    // the poster budget. Rebuild their resource table as a snapshot instead
    // of issuing deltas that reference images omitted in the previous frame.
    let previous = previous
        .filter(|base| admitted_posters(base).is_none() && admitted_posters(frame).is_none());
    let mut full_delta_base = None;
    if let Some((base, changed)) = previous
        .filter(|base| same_cell_colors(base.paint_colors(), colors))
        .and_then(|base| {
            base.changed_row_indices(frame)
                .ok()
                .map(|changed| (base, changed))
        })
    {
        let (rows, moves) = if row_moves && changed.len() > 1 {
            split_row_moves(base, frame, changed)
        } else {
            (changed, Vec::new())
        };
        if rows.len() < frame.rows().len() {
            if projection.images_enabled
                && rows
                    .iter()
                    .any(|&index| row_images(frame, index).next().is_some())
            {
                projection.base_images = frame_image_ids(base);
            }
            let rows = rows
                .into_iter()
                .map(|index| {
                    let span = if cell_spans {
                        changed_cell_span(base, frame, index)
                    } else {
                        None
                    };
                    // Short edits may use binary spans even on a packable row.
                    // Let the existing cell-level checks decide those cases.
                    let direct = if let Some(short) = span
                        .as_ref()
                        .filter(|part| plain_span_fits(part, frame.rows()[index].cells.len()))
                    {
                        try_plain_dense_span(frame, index, Some(short), &mut projection, cells)?
                    } else {
                        try_direct(index, &mut projection, Some(cells), span.as_ref())?
                    };
                    if let Some(row) = direct {
                        return Ok(wire::ChangedRowWith {
                            index: index as u16,
                            row,
                        });
                    }
                    let row = wire_row(frame, index, &mut projection)?;
                    let row = if span
                        .as_ref()
                        .is_some_and(|span| packed_row_prefers_cell_span(&row.cells, span))
                    {
                        EncodedRow::Cells(row)
                    } else {
                        prepare_row(row)
                    };
                    let span = if matches!(row, EncodedRow::Cells(_)) {
                        span
                    } else {
                        None
                    };
                    Ok(wire::ChangedRowWith {
                        index: index as u16,
                        row: if dense {
                            encode_dense_row(row, binary.cells.then_some(&mut *cells), span)
                        } else {
                            row
                        },
                    })
                })
                .collect::<Result<_, String>>()?;
            let (hyperlinks, images, rasters) = projection.into_update_resources(binary.rasters);
            return Ok(ProjectedUpdate {
                update: wire::UpdateRows::Delta {
                    stamp,
                    base_revision: counter(base.stamp().revision)?,
                    rows,
                    moves,
                    hyperlinks,
                    images,
                },
                rasters,
                wrap_margins,
                wrap_copy_ends,
                hard_copy_ends,
            });
        }
        full_delta_base = cell_spans.then_some(base);
    }

    // Prepare the row encodings once. The exact base may still be cheaper
    // even when every row changed, for example when only one column changed.
    let rows: Vec<_> = (0..frame.rows().len())
        .map(|index| {
            let row = match try_direct(
                index,
                &mut projection,
                full_delta_base.is_none().then_some(&mut *cells),
                None,
            )? {
                Some(row) => row,
                None => prepare_row(wire_row(frame, index, &mut projection)?),
            };
            Ok::<_, String>(if full_delta_base.is_some() || !dense {
                row
            } else {
                encode_dense_row(row, binary.cells.then_some(&mut *cells), None)
            })
        })
        .collect::<Result<_, _>>()?;
    let full_delta = full_delta_base.and_then(|base| {
        full_delta_spans(base, frame, &rows, &mut projection)
            .map(|spans| (base.stamp().revision, spans))
    });
    let (hyperlinks, images, rasters) = projection.into_update_resources(binary.rasters);
    // Only a negotiated binary delta can defer writing cells until the
    // full-height comparison chooses between spans and a snapshot.
    let mut encode_row = |row, span| encode_dense_row(row, Some(cells), span);
    let update = if let Some((base_revision, spans)) = full_delta {
        let rows = rows
            .into_iter()
            .zip(spans)
            .enumerate()
            .map(|(index, (row, span))| wire::ChangedRowWith {
                index: index as u16,
                row: encode_row(row, span),
            })
            .collect();
        wire::UpdateRows::Delta {
            stamp,
            base_revision: counter(base_revision)?,
            rows,
            moves: Vec::new(),
            hyperlinks,
            images,
        }
    } else {
        let rows = if full_delta_base.is_some() {
            rows.into_iter().map(|row| encode_row(row, None)).collect()
        } else {
            rows
        };
        wire::UpdateRows::Snapshot {
            stamp,
            cols: frame.cols() as u16,
            rows,
            hyperlinks,
            images,
        }
    };
    Ok(ProjectedUpdate {
        update,
        rasters,
        wrap_margins,
        wrap_copy_ends,
        hard_copy_ends,
    })
}

fn full_delta_spans(
    base: &CellFrame,
    frame: &CellFrame,
    rows: &[EncodedRow<'_>],
    projection: &mut Projection<'_>,
) -> Option<Vec<Option<Range<usize>>>> {
    // Bound the added JSON for base_revision and the row wrappers. Count
    // only guaranteed byte savings; cropped text and attributes save more.
    let row_wrapper = r#"{"index":127,"row":}"#.len();
    let span_field = r#","cell_span":[255,256]"#.len();
    let overhead = 64 + rows.len() * row_wrapper;
    let mut saved = 0;
    let spans = rows
        .iter()
        .enumerate()
        .map(|(index, row)| {
            if !matches!(row, EncodedRow::Cells(_)) {
                return None;
            }
            let span = changed_cell_span(base, frame, index)?;
            saved += (frame.cols() - span.len()) * DENSE_CELL_BYTES - span_field;
            Some(span)
        })
        .collect();
    let retained = if projection.images.is_empty() {
        BTreeSet::new()
    } else {
        frame_image_ids(base)
    };
    saved += projection
        .images
        .values()
        .filter(|image| retained.contains(&image.metadata.id.get()))
        .map(ProjectedRaster::binary_len)
        .sum::<usize>();
    if saved <= overhead {
        return None;
    }
    projection.images.retain(|id, _| !retained.contains(id));
    Some(spans)
}

#[inline(never)]
fn split_row_moves(
    base: &CellFrame,
    frame: &CellFrame,
    mut rows: Vec<usize>,
) -> (Vec<usize>, Vec<wire::RowMove>) {
    let mut sources = None;
    let mut linear_probes = 2;
    let mut moves: Vec<wire::RowMove> = Vec::new();
    rows.retain(|&to| {
        let matches = |from: usize| from != to && base.shares_row_paint_with(from, frame, to);
        // A region can contain unchanged rows between two moved runs.
        // Try the last displacement even across one of those gaps.
        if let Some(last) = moves.last_mut() {
            if let Some(offset) = to.checked_sub(usize::from(last.to)) {
                let from = usize::from(last.from) + offset;
                if matches(from) {
                    if offset == usize::from(last.count) {
                        last.count += 1;
                    } else {
                        moves.push(wire::RowMove {
                            from: from as u16,
                            to: to as u16,
                            count: 1,
                        });
                    }
                    return false;
                }
            }
        }

        let address = frame.rows()[to].cells.as_ptr();
        // A scroll usually needs one lookup to start its run and one miss
        // at the newly exposed row. Small deltas also avoid sorting the base.
        let from = if linear_probes > 0 {
            linear_probes -= 1;
            base.rows()
                .iter()
                .enumerate()
                .filter(|(_, row)| row.cells.as_ptr() == address)
                .map(|(index, _)| index)
                .find(|&from| matches(from))
        } else {
            let sources = sources.get_or_insert_with(|| {
                let mut entries: Vec<_> = base
                    .rows()
                    .iter()
                    .enumerate()
                    .map(|(index, row)| (row.cells.as_ptr(), index))
                    .collect();
                entries.sort_unstable_by_key(|&(address, _)| address);
                entries
            });
            let start = sources.partition_point(|&(candidate, _)| candidate < address);
            sources[start..]
                .iter()
                .take_while(|&&(candidate, _)| candidate == address)
                .map(|&(_, index)| index)
                .find(|&from| matches(from))
        };
        let Some(from) = from else {
            return true;
        };
        moves.push(wire::RowMove {
            from: from as u16,
            to: to as u16,
            count: 1,
        });
        false
    });
    (rows, moves)
}

#[derive(serde::Serialize)]
#[serde(untagged)]
enum EncodedText<'a> {
    Scalar(char),
    Cluster(&'a str),
}

impl EncodedText<'_> {
    fn len(&self) -> usize {
        match self {
            Self::Scalar(character) => character.len_utf8(),
            Self::Cluster(cluster) => cluster.len(),
        }
    }
}

type EncodedCell<'a> = wire::CellData<EncodedText<'a>, RgbColor>;

#[derive(serde::Serialize)]
#[serde(untagged)]
enum EncodedRow<'a> {
    Packed(wire::PackedRow<EncodedText<'a>, RgbColor>),
    Cells(wire::RowData<EncodedCell<'a>>),
    Dense(DenseRow),
}

#[derive(serde::Serialize)]
struct DenseRow {
    wrapped: bool,
    columns: u16,
    // Null on a binary row. Its bytes appear in row order in the Channel.
    cell_bytes: Option<String>,
    // Local delta only. An absent span carries the complete row as before.
    #[serde(skip_serializing_if = "Option::is_none")]
    cell_span: Option<[u16; 2]>,
    text: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    attributes: Vec<DenseAttributes>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    image_slices: Vec<wire::ImageSlice>,
}

#[derive(serde::Serialize)]
struct DenseAttributes {
    column: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    underline: Option<wire::Underline>,
    #[serde(skip_serializing_if = "Option::is_none")]
    underline_color: Option<RgbColor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    hyperlink_id: Option<u16>,
}

fn changed_cell_span(base: &CellFrame, next: &CellFrame, row: usize) -> Option<Range<usize>> {
    let before = &base.rows()[row].cells;
    let after = &next.rows()[row].cells;
    let same_underlines = base.underline_color_runs(row) == next.underline_color_runs(row);
    // Immutable frames without annotations cannot have per-cell cluster text.
    // Keep the original lookup path whenever either frame has annotations.
    let no_annotations = !base.has_annotations() && !next.has_annotations();
    let differs = |column: usize| {
        let cell = &before[column];
        cell != &after[column]
            || (!no_annotations && base.cluster_text(row, column) != next.cluster_text(row, column))
            || (!same_underlines
                && base.underline_color(row, column) != next.underline_color(row, column))
            || (!cell.hyperlink_id.is_none()
                && base.hyperlink_target(cell.hyperlink_id)
                    != next.hyperlink_target(cell.hyperlink_id))
    };
    let columns = after.len();
    let mut first = (0..columns).find(|&column| differs(column))?;
    let mut end = (first + 1..columns)
        .rfind(|&column| differs(column))
        .map_or(first + 1, |column| column + 1);
    let continues_wide = |column: usize| {
        before[column].flags.wide_continuation() || after[column].flags.wide_continuation()
    };
    while first > 0 && continues_wide(first) {
        first -= 1;
    }
    while end < columns && continues_wide(end) {
        end += 1;
    }
    // Omitting eight cells saves at least 72 bytes, even before their text.
    (end - first + 8 <= columns).then_some(first..end)
}

fn plain_span_fits(span: &Range<usize>, columns: usize) -> bool {
    // The packed row carries at least one byte of text per cell. Reserve
    // space for the span metadata and use this bound for unescaped ASCII.
    span.len() * (DENSE_CELL_BYTES + 1) + 32 <= columns
}

fn packed_row_prefers_cell_span(cells: &[EncodedCell<'_>], span: &Range<usize>) -> bool {
    plain_span_fits(span, cells.len())
        && cells[span.clone()].iter().all(|cell| {
            matches!(cell.text, EncodedText::Scalar(' '..='~'))
                && !matches!(cell.text, EncodedText::Scalar('"' | '\\'))
                && cell.width == 1
                && cell.style == 0
                && cell.underline.is_none()
                && cell.underline_color.is_none()
                && cell.hyperlink_id.is_none()
        })
}

// Short edits and high-color gradients can write their bytes directly.
#[inline(never)]
fn try_plain_dense_span<'a>(
    frame: &'a CellFrame,
    index: usize,
    cell_span: Option<&Range<usize>>,
    projection: &mut Projection<'a>,
    bytes: &mut Vec<u8>,
) -> Result<Option<EncodedRow<'a>>, String> {
    #[cfg(test)]
    if tests::LEGACY_DENSE_SPAN.with(|legacy| legacy.get()) {
        return Ok(None);
    }
    let row = &frame.rows()[index];
    let columns = row.cells.len();
    let full = 0..columns;
    let span = cell_span.unwrap_or(&full);
    if span.start >= span.end
        || span.end > columns
        || !frame.underline_color_runs(index).is_empty()
        || frame.inline_image_rows(index).next().is_some()
    {
        return Ok(None);
    }
    // A short, plain ASCII edit wins even on a packable row. Otherwise
    // require pack_row's exact rejection, using resolved colors so aliases,
    // inverse and long uniform spans still select the same wire format.
    let short = plain_span_fits(span, columns);
    if !short
        && row_styles_repeat(columns, |column| {
            projection.scalar_style(&row.cells[column])
        })
    {
        return Ok(None);
    }
    let selected = &row.cells[span.clone()];
    let mut selected_bytes = 0;
    for cell in selected {
        // Inverse is represented by swapping the resolved colors below.
        let mut flags = cell.flags;
        flags.set_inverse(false);
        if !flags.is_plain_text() || !cell.hyperlink_id.is_none() {
            return Ok(None);
        }
        // Only the short-span comparison assumes unescaped ASCII. Color
        // gradients can include box drawing, half blocks and braille.
        if short && (!matches!(cell.character, ' '..='~') || matches!(cell.character, '"' | '\\')) {
            return Ok(None);
        }
        selected_bytes += cell.character.len_utf8();
    }
    // Charge the backing scalars before replacing omitted cluster heads.
    // cell_width returns zero exactly for wide continuations; those project
    // a scalar space (one byte), irrespective of their stored character.
    const _: () = assert!(wire::MAX_CLUSTER_BYTES >= 4);
    let mut row_text_bytes = selected_bytes;
    for cell in row.cells[..span.start].iter().chain(&row.cells[span.end..]) {
        if !cell.hyperlink_id.is_none() {
            return Ok(None);
        }
        row_text_bytes += if cell.flags.wide_continuation() {
            1
        } else {
            cell.character.len_utf8()
        };
    }
    // A cluster inside the edit still needs the general projection. Outside
    // it, only the text budget changes. Continuations remain scalar blanks.
    for (column, text) in frame.row_clusters(index) {
        if span.contains(&column) {
            return Ok(None);
        }
        let cell = &row.cells[column];
        if !cell.flags.wide_continuation() {
            if text.len() > wire::MAX_CLUSTER_BYTES {
                return Err("terminal frame exceeds text limit".into());
            }
            row_text_bytes = row_text_bytes - cell.character.len_utf8() + text.len();
        }
    }
    let text_bytes = projection.text_bytes + row_text_bytes;
    if text_bytes > wire::MAX_TEXT_BYTES {
        return Err("terminal frame exceeds text limit".into());
    }
    projection.text_bytes = text_bytes;
    bytes.reserve(DENSE_CELL_BYTES * span.len());
    let mut text = String::with_capacity(selected_bytes);
    for cell in selected {
        let mut foreground = paint_rgb(cell.foreground, true, projection.colors);
        let mut background = paint_rgb(cell.background, false, projection.colors);
        if cell.flags.inverse() {
            std::mem::swap(&mut foreground, &mut background);
        }
        let RgbColor(fr, fg, fb) = foreground;
        let RgbColor(br, bg, bb) = background;
        bytes.extend_from_slice(&[
            fr,
            fg,
            fb,
            br,
            bg,
            bb,
            0,
            1,
            cell.character.len_utf16() as u8,
        ]);
        text.push(cell.character);
    }
    Ok(Some(EncodedRow::Dense(DenseRow {
        wrapped: row.wrapped,
        columns: columns as u16,
        cell_bytes: None,
        cell_span: cell_span.map(|part| [part.start as u16, part.len() as u16]),
        text,
        attributes: Vec::new(),
        image_slices: Vec::new(),
    })))
}

fn encode_dense_row<'a>(
    row: EncodedRow<'a>,
    binary_cells: Option<&mut Vec<u8>>,
    cell_span: Option<Range<usize>>,
) -> EncodedRow<'a> {
    let EncodedRow::Cells(row) = row else {
        return row;
    };
    let columns = row.cells.len();
    let binary = binary_cells.is_some();
    debug_assert!(binary || cell_span.is_none());
    let span = cell_span.clone().unwrap_or(0..columns);
    let mut base64_input = Vec::new();
    let bytes = binary_cells.unwrap_or(&mut base64_input);
    bytes.reserve(DENSE_CELL_BYTES * span.len());
    let mut text = String::with_capacity(span.len());
    let mut attributes = Vec::new();
    for (column, cell) in row
        .cells
        .into_iter()
        .enumerate()
        .skip(span.start)
        .take(span.len())
    {
        let text_units = match cell.text {
            EncodedText::Scalar(character) => {
                text.push(character);
                character.len_utf16()
            }
            EncodedText::Cluster(cluster) => {
                text.push_str(cluster);
                cluster.encode_utf16().count()
            }
        };
        let RgbColor(fr, fg, fb) = cell.foreground;
        let RgbColor(br, bg, bb) = cell.background;
        // RGB foreground and background, rendition, width, and the number
        // of UTF-16 code units in the cell's glyph.
        bytes.extend_from_slice(&[
            fr,
            fg,
            fb,
            br,
            bg,
            bb,
            cell.style,
            cell.width,
            text_units as u8,
        ]);
        if cell.underline.is_some() || cell.underline_color.is_some() || cell.hyperlink_id.is_some()
        {
            attributes.push(DenseAttributes {
                column: column as u16,
                underline: cell.underline,
                underline_color: cell.underline_color,
                hyperlink_id: cell.hyperlink_id,
            });
        }
    }
    EncodedRow::Dense(DenseRow {
        wrapped: row.wrapped,
        columns: columns as u16,
        cell_bytes: (!binary).then(|| STANDARD.encode(base64_input)),
        cell_span: cell_span.map(|span| [span.start as u16, span.len() as u16]),
        text,
        attributes,
        image_slices: row.image_slices,
    })
}

#[inline(never)]
fn try_direct_row<'a>(
    frame: &'a CellFrame,
    index: usize,
    projection: &mut Projection<'a>,
    bytes: Option<&mut Vec<u8>>,
    span: Option<&Range<usize>>,
) -> Result<Option<EncodedRow<'a>>, String> {
    let row = &frame.rows()[index];
    let columns = row.cells.len();
    if columns < 2
        || !frame.underline_color_runs(index).is_empty()
        || (frame.has_annotations() && frame.inline_image_rows(index).next().is_some())
    {
        return Ok(None);
    }
    // A gradient can exhaust the pen limit in its first cells. Project only
    // the palette samples before committing to the ordinary cell vector.
    if columns > MAX_DIRECT_PENS
        && row.cells[..=MAX_DIRECT_PENS].windows(2).all(|pair| {
            pair[0].foreground != pair[1].foreground || pair[0].background != pair[1].background
        })
    {
        return match bytes {
            Some(bytes) => try_plain_dense_span(frame, index, span, projection, bytes),
            None => Ok(None),
        };
    }
    // The empty iterator lets the compiler omit all cluster handling
    // for scalar-only rows, even when other rows carry annotations.
    if frame.has_annotations() && frame.row_clusters(index).next().is_some() {
        return try_cluster_row(frame, index, projection);
    }
    try_text_runs(row, projection, std::iter::empty)
}

#[inline(never)]
fn try_cluster_row<'a>(
    frame: &'a CellFrame,
    index: usize,
    projection: &mut Projection<'a>,
) -> Result<Option<EncodedRow<'a>>, String> {
    try_text_runs(&frame.rows()[index], projection, || {
        frame.row_clusters(index)
    })
}

#[inline(always)]
fn try_text_runs<'a, I: Iterator<Item = (usize, &'a str)>>(
    row: &Row,
    projection: &mut Projection<'a>,
    clusters: impl Fn() -> I,
) -> Result<Option<EncodedRow<'a>>, String> {
    // After masking width, the copy-only printed-space/tab bits can still
    // differ. Compare the remaining wire properties in that case.
    let pen = |flags: jterm_engine::grid::StyleFlags| {
        (
            flags.bold(),
            flags.italic(),
            flags.strikethrough(),
            flags.dim(),
            flags.blink(),
            flags.protected(),
            flags.concealed(),
            flags.overline(),
            flags.underline(),
            flags.inverse(),
        )
    };
    // Common log lines alternate a status prefix, its text and padding.
    // Stay within pack_row's palette and below the number of probes in
    // row_styles_repeat. At least one sampled style must then repeat.
    let columns = row.cells.len();
    let mut starts = [0; MAX_DIRECT_PENS];
    let samples = columns.div_ceil(columns.div_ceil(STYLE_SAMPLES));
    let limit = (columns / 4).clamp(1, starts.len()).min(samples - 1);
    let mut count = 1;
    let mut head = &row.cells[0];
    let mut heads = clusters().fuse().peekable();
    let mut isolated_end = 0;
    let mut previous_isolated = true; // The first cell starts a run.
    let mut run_count = 0;
    let narrow_flags = |mut flags: jterm_engine::grid::StyleFlags| {
        flags.set_wide(false);
        flags.set_wide_continuation(false);
        flags
    };
    for (column, cell) in row.cells.iter().enumerate() {
        // Inverse wide glyphs need the preceding cell's resolved paint on
        // their continuation. A run head alone cannot supply that context.
        if !cell.hyperlink_id.is_none() || (cell.flags.wide() && cell.flags.inverse()) {
            return Ok(None);
        }
        let isolated = heads.next_if(|&(at, _)| at == column).is_some()
            || cell.flags.wide()
            || cell.flags.wide_continuation();
        if isolated {
            isolated_end = column + 1;
        }
        let changed = cell.foreground != head.foreground
            || cell.background != head.background
            || (narrow_flags(cell.flags) != narrow_flags(head.flags)
                && pen(cell.flags) != pen(head.flags));
        // Each cluster or wide cell and the first scalar following it
        // start separate runs even when they share the same pen.
        run_count += usize::from(isolated || previous_isolated || changed);
        previous_isolated = isolated;
        if changed {
            if count == limit {
                return Ok(None);
            }
            starts[count] = column;
            count += 1;
            head = cell;
        }
    }

    // Only project the run heads. Distinct terminal pens can resolve to
    // identical RGB values, in which case adjacent runs must coalesce.
    let style_at = |column: usize| projection.scalar_style(&row.cells[column]);
    let mut styles = Vec::with_capacity(count);
    // Color aliases and clipped wide heads can merge runs but cannot
    // create extra ones. Reserve once, bounded by the physical width.
    let mut runs = Vec::with_capacity(run_count);
    let mut heads = clusters().fuse().peekable();
    styles.push(style_at(0));
    let (mut start, mut style) = (0, 0);
    let mut text_bytes = projection.text_bytes;
    const _: () = assert!(wire::MAX_CLUSTER_BYTES >= 4);
    for end in starts[1..count].iter().copied().chain([columns]) {
        let next = (end < columns).then(|| style_at(end));
        if next == Some(styles[style]) {
            continue;
        }
        let mut narrow_start = start;
        // Trailing narrow text and padding cannot contain any isolated run.
        // Keep their paint boundaries, but skip a second per-column probe.
        for column in start..end.min(isolated_end) {
            let cell = &row.cells[column];
            let width = cell_width(cell.flags, column, columns);
            let cluster = heads.next_if(|&(at, _)| at == column);
            if width == 1 && cluster.is_none() {
                continue;
            }
            if narrow_start < column {
                text_bytes +=
                    push_narrow(&mut runs, style as u16, &row.cells[narrow_start..column]);
            }
            // Keep the continuation's own style and one scalar blank,
            // exactly as in Projection::cells.
            let text = if width == 0 {
                EncodedText::Scalar(' ')
            } else if let Some((_, text)) = cluster {
                if text.len() > wire::MAX_CLUSTER_BYTES {
                    return Err("terminal frame exceeds text limit".into());
                }
                EncodedText::Cluster(text)
            } else {
                EncodedText::Scalar(cell.character)
            };
            text_bytes += text.len();
            runs.push(wire::PackedRun::Cell(style as u16, text, width));
            narrow_start = column + 1;
        }
        if narrow_start < end {
            text_bytes += push_narrow(&mut runs, style as u16, &row.cells[narrow_start..end]);
        }
        if let Some(next) = next {
            style = styles.iter().position(|&s| s == next).unwrap_or_else(|| {
                styles.push(next);
                styles.len() - 1
            });
            start = end;
        }
    }
    debug_assert!(runs.len() <= run_count);
    if text_bytes > wire::MAX_TEXT_BYTES {
        return Err("terminal frame exceeds text limit".into());
    }
    projection.text_bytes = text_bytes;
    Ok(Some(EncodedRow::Packed(wire::PackedRow {
        wrapped: row.wrapped,
        columns: columns as u16,
        styles,
        runs,
        image_slices: Vec::new(),
    })))
}

fn push_narrow(
    runs: &mut Vec<wire::PackedRun<EncodedText<'_>>>,
    style: u16,
    cells: &[jterm_engine::grid::TerminalCell],
) -> usize {
    if let [cell] = cells {
        runs.push(wire::PackedRun::Cell(
            style,
            EncodedText::Scalar(cell.character),
            1,
        ));
        return cell.character.len_utf8();
    }
    let mut text = String::with_capacity(cells.len());
    for cell in cells {
        text.push(cell.character);
    }
    let len = text.len();
    runs.push(wire::PackedRun::Scalars(style, text));
    len
}

fn packed_style(cell: &EncodedCell<'_>) -> wire::PackedStyle<RgbColor> {
    wire::PackedStyle {
        foreground: cell.foreground,
        background: cell.background,
        style: cell.style,
        underline: cell.underline,
        underline_color: cell.underline_color,
        hyperlink_id: cell.hyperlink_id,
    }
}

const STYLE_SAMPLES: usize = 8;

fn row_styles_repeat(
    columns: usize,
    style_at: impl Fn(usize) -> wire::PackedStyle<RgbColor>,
) -> bool {
    let mut sample = [None; STYLE_SAMPLES];
    let stride = columns.div_ceil(sample.len()).max(1);
    for (index, column) in (0..columns).step_by(stride).enumerate() {
        let style = Some(style_at(column));
        if sample[..index].contains(&style) {
            return true;
        }
        sample[index] = style;
    }
    // Striding can hit a different style in each long, uniform span. Probe
    // one neighbor per sample before rejecting that kind of row.
    let mut adjacent = 0;
    for (column, style) in (1..columns).step_by(stride).zip(sample) {
        adjacent += usize::from(style == Some(style_at(column)));
    }
    adjacent != 0 && 2 * adjacent >= columns.div_ceil(stride)
}

fn pack_row(row: wire::RowData<EncodedCell<'_>>) -> EncodedRow<'_> {
    if !row_styles_repeat(row.cells.len(), |column| packed_style(&row.cells[column])) {
        return EncodedRow::Cells(row);
    }
    let columns = row.cells.len() as u16;
    // Dense true-color rows benefit less from a palette. Stop collecting
    // early and send the ordinary cell shape for such rows.
    let max_styles = (row.cells.len() / 4).max(1);
    let mut styles = Vec::new();
    let mut last = None;
    // Validated rows fit in the stack buffer. The bounded palette also
    // serves as the lookup table for styles that recur in separate runs.
    let mut indices = [0u16; wire::MAX_COLUMNS];
    let Some(indices) = indices.get_mut(..row.cells.len()) else {
        return EncodedRow::Cells(row);
    };
    for (cell, index) in row.cells.iter().zip(indices.iter_mut()) {
        let paint = packed_style(cell);
        *index = match last {
            Some((previous, index)) if previous == paint => index,
            _ => {
                let index = if let Some(index) = styles.iter().position(|style| *style == paint) {
                    index as u16
                } else {
                    if styles.len() == max_styles {
                        return EncodedRow::Cells(row);
                    }
                    let index = styles.len() as u16;
                    styles.push(paint);
                    index
                };
                last = Some((paint, index));
                index
            }
        };
    }
    let mut runs = Vec::new();
    let mut remaining = row.cells.into_iter();
    let mut column = 0;
    while let Some(cell) = remaining.next() {
        let index = indices[column];
        column += 1;
        if let (1, EncodedText::Scalar(character), Some(last)) =
            (cell.width, &cell.text, runs.last_mut())
        {
            match last {
                wire::PackedRun::Scalars(style, text) if *style == index => {
                    let reserve_tail = text.capacity() - text.len() < character.len_utf8();
                    #[cfg(test)]
                    let reserve_tail =
                        reserve_tail && !tests::LEGACY_PACK_GROWTH.with(|legacy| legacy.get());
                    if reserve_tail {
                        reserve_scalar_tail(
                            text,
                            *character,
                            remaining.as_slice(),
                            &indices[column..],
                            index,
                        );
                    }
                    text.push(*character);
                    continue;
                }
                wire::PackedRun::Cell(style, EncodedText::Scalar(first), 1) if *style == index => {
                    let mut text = String::with_capacity(8);
                    text.push(*first);
                    text.push(*character);
                    *last = wire::PackedRun::Scalars(index, text);
                    continue;
                }
                _ => {}
            }
        }
        runs.push(wire::PackedRun::Cell(index, cell.text, cell.width));
    }
    EncodedRow::Packed(wire::PackedRow {
        wrapped: row.wrapped,
        columns,
        styles,
        runs,
        image_slices: row.image_slices,
    })
}

// Only entered at an existing String growth boundary. Count precisely the
// remaining bytes in this same narrow-scalar run; clusters, widths and palette
// transitions retain their original separate PackedRun shape.
#[cold]
fn reserve_scalar_tail(
    text: &mut String,
    current: char,
    remaining: &[EncodedCell<'_>],
    indices: &[u16],
    style: u16,
) {
    let mut additional = current.len_utf8();
    for (cell, &index) in remaining.iter().zip(indices) {
        match (index == style, cell.width, &cell.text) {
            (true, 1, EncodedText::Scalar(character)) => additional += character.len_utf8(),
            _ => break,
        }
    }
    text.reserve_exact(additional);
}

#[derive(serde::Serialize)]
struct RasterMetadata {
    id: wire::Counter,
    width: u32,
    height: u32,
    columns: u16,
    rows: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    timeline: Option<Timeline>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stream: Option<bool>,
}

// Only the v9 binary desktop stream carries additional, fully composited
// frames. JSON snapshots, scrollback and older clients get a single poster.
#[derive(serde::Serialize)]
struct Timeline {
    durations_ms: Vec<f64>,
    plays: u32, // zero means infinite
}

struct ProjectedRaster<'a> {
    metadata: RasterMetadata,
    raster: &'a InlineRaster,
}

impl ProjectedRaster<'_> {
    fn binary_len(&self) -> usize {
        let frames = self
            .metadata
            .timeline
            .as_ref()
            .map_or(1, |t| t.durations_ms.len());
        self.raster.rgba().len() * frames
    }

    fn base64(self) -> wire::ImageResource {
        let RasterMetadata {
            id,
            width,
            height,
            columns,
            rows,
            ..
        } = self.metadata;
        wire::ImageResource {
            id,
            width,
            height,
            columns,
            rows,
            rgba: STANDARD.encode(self.raster.rgba()),
        }
    }
}

#[derive(Default)]
struct Projection<'a> {
    colors: Option<&'a ColorState>,
    text_bytes: usize,
    hyperlink_bytes: usize,
    last_hyperlink: Option<u16>,
    hyperlinks: BTreeMap<u16, &'a str>,
    images_enabled: bool,
    timelines: bool,
    extended_rendition: bool,
    image_bytes: usize,
    base_images: BTreeSet<u64>,
    images: BTreeMap<u64, ProjectedRaster<'a>>,
}

impl<'a> Projection<'a> {
    fn into_resources(self) -> (Vec<wire::Hyperlink>, Vec<ProjectedRaster<'a>>) {
        let hyperlinks = self
            .hyperlinks
            .into_iter()
            .map(|(id, target)| wire::Hyperlink {
                id,
                target: target.into(),
            })
            .collect();
        (hyperlinks, self.images.into_values().collect())
    }

    fn into_update_resources(
        self,
        binary_rasters: bool,
    ) -> (
        Vec<wire::Hyperlink>,
        Vec<wire::ImageResource>,
        Vec<ProjectedRaster<'a>>,
    ) {
        let (links, rasters) = self.into_resources();
        if binary_rasters {
            (links, Vec::new(), rasters)
        } else {
            (
                links,
                rasters.into_iter().map(ProjectedRaster::base64).collect(),
                Vec::new(),
            )
        }
    }

    fn image_slices(
        &mut self,
        images: impl Iterator<Item = (usize, &'a InlineImage, u16)>,
    ) -> Result<Vec<wire::ImageSlice>, String> {
        if !self.images_enabled {
            return Ok(Vec::new());
        }
        let mut slices = Vec::new();
        for (column, image, slice) in images {
            let key = image.id().get();
            let id = counter(key)?;
            if !self.base_images.contains(&key) && !self.images.contains_key(&key) {
                let raster = image.raster().ok_or("missing inline raster")?;
                if !fits_poster(self.images.len(), self.image_bytes, raster) {
                    continue;
                }
                self.image_bytes += raster.rgba().len();
                self.images.insert(
                    key,
                    ProjectedRaster {
                        metadata: RasterMetadata {
                            id,
                            width: raster.width(),
                            height: raster.height(),
                            columns: image.columns(),
                            rows: image.rows(),
                            stream: (self.timelines && raster.is_stream()).then_some(true),
                            timeline: (self.timelines && raster.frame_count() > 1).then(|| {
                                Timeline {
                                    durations_ms: raster
                                        .frames()
                                        .map(|(_, d)| d.as_secs_f64() * 1000.0)
                                        .collect(),
                                    plays: raster.plays().map_or(0, |n| n.get()),
                                }
                            }),
                        },
                        raster,
                    },
                );
            }
            slices.push(wire::ImageSlice {
                column: column as u16,
                id,
                slice,
            });
        }
        Ok(slices)
    }
    #[inline]
    fn scalar_style(&self, cell: &jterm_engine::grid::TerminalCell) -> wire::PackedStyle<RgbColor> {
        packed_style(&self.paint_cell(
            cell,
            EncodedText::Scalar(cell.character),
            1,
            None,
            None,
            None,
        ))
    }

    #[inline]
    fn paint_cell(
        &self,
        cell: &jterm_engine::grid::TerminalCell,
        text: EncodedText<'a>,
        width: u8,
        underline_color: Option<RgbColor>,
        hyperlink_id: Option<u16>,
        painted_pair: Option<(RgbColor, RgbColor)>,
    ) -> EncodedCell<'a> {
        let flags = cell.flags;
        let (mut foreground, mut background) = painted_pair.unwrap_or_else(|| {
            (
                paint_rgb(cell.foreground, true, self.colors),
                paint_rgb(cell.background, false, self.colors),
            )
        });
        if flags.inverse() {
            std::mem::swap(&mut foreground, &mut background);
        }
        let rendition = if self.extended_rendition {
            (u8::from(flags.concealed()) * wire::STYLE_CONCEALED)
                | (u8::from(flags.overline()) * wire::STYLE_OVERLINE)
        } else {
            0
        };
        wire::CellData {
            text,
            foreground,
            background,
            width,
            style: u8::from(flags.bold())
                | (u8::from(flags.italic()) << 1)
                | (u8::from(flags.strikethrough()) << 3)
                | (u8::from(flags.dim()) << 4)
                | (u8::from(flags.blink()) << 5)
                | (u8::from(flags.protected()) << 6)
                | rendition,
            underline: match flags.underline() {
                UnderlineStyle::None => None,
                UnderlineStyle::Single => Some(wire::Underline::Single),
                UnderlineStyle::Double => Some(wire::Underline::Double),
                UnderlineStyle::Curly => Some(wire::Underline::Curly),
                UnderlineStyle::Dotted => Some(wire::Underline::Dotted),
                UnderlineStyle::Dashed => Some(wire::Underline::Dashed),
            },
            underline_color,
            hyperlink_id,
        }
    }

    fn cells(
        &mut self,
        row: &Row,
        mut clusters: impl Iterator<Item = (usize, &'a str)>,
        hyperlink: impl Fn(HyperlinkId) -> Option<&'a str>,
        mut underline_runs: &[UnderlineColorRun],
    ) -> Result<Vec<EncodedCell<'a>>, String> {
        let columns = row.cells.len();
        let mut cells = Vec::with_capacity(columns);
        let mut next_cluster = clusters.next();
        // Probe only a fixed prefix: alternating palettes/truecolor should
        // retain ordinary painting rather than pay a cache check per cell.
        let reuse_pairs = columns >= 16
            && row
                .cells
                .windows(2)
                .take(8)
                .filter(|pair| {
                    pair[0].foreground == pair[1].foreground
                        && pair[0].background == pair[1].background
                })
                .take(3)
                .count()
                == 3;
        #[cfg(test)]
        let reuse_pairs = reuse_pairs && !tests::LEGACY_RGB_PAIR.with(|legacy| legacy.get());
        let mut previous_pair = None;
        for (column, cell) in row.cells.iter().enumerate() {
            // Columns are visited in order, so each color run only
            // needs to be found once per row.
            while underline_runs
                .first()
                .is_some_and(|run| usize::from(run.end) <= column)
            {
                underline_runs = &underline_runs[1..];
            }
            let underline_color = underline_runs
                .first()
                .filter(|run| usize::from(run.start) <= column)
                .map(|run| paint_rgb(run.color, true, self.colors));
            let flags = cell.flags;
            let width = cell_width(flags, column, columns);
            // Sorted heads are visited once, including any ignored head on a
            // continuation cell, which must retain its scalar blank on wire.
            let cluster = next_cluster
                .filter(|(at, _)| *at == column)
                .map(|(_, text)| text);
            if cluster.is_some() {
                next_cluster = clusters.next();
            }
            let text = if width == 0 {
                EncodedText::Scalar(' ')
            } else {
                cluster.map_or(EncodedText::Scalar(cell.character), EncodedText::Cluster)
            };
            self.text_bytes += text.len();
            if text.len() > wire::MAX_CLUSTER_BYTES || self.text_bytes > wire::MAX_TEXT_BYTES {
                return Err("terminal frame exceeds text limit".into());
            }
            let hyperlink_id = if cell.hyperlink_id.is_none() {
                None
            } else {
                let id = cell.hyperlink_id.as_raw();
                if usize::from(id) > wire::MAX_HYPERLINKS {
                    return Err("terminal hyperlink ID exceeds limit".into());
                }
                if self.last_hyperlink != Some(id) {
                    if let Entry::Vacant(entry) = self.hyperlinks.entry(id) {
                        let target = hyperlink(cell.hyperlink_id)
                            .ok_or("terminal frame has an unresolved hyperlink")?;
                        self.hyperlink_bytes += target.len();
                        if target.len() > wire::MAX_HYPERLINK_TARGET_BYTES
                            || self.hyperlink_bytes > wire::MAX_HYPERLINK_BYTES
                        {
                            return Err("terminal frame exceeds hyperlink byte limit".into());
                        }
                        entry.insert(target);
                    }
                    self.last_hyperlink = Some(id);
                }
                Some(id)
            };
            if reuse_pairs {
                let raw = (cell.foreground, cell.background);
                let painted = previous_pair
                    .filter(|(key, _)| *key == raw)
                    .map(|(_, pair)| pair);
                let projected =
                    self.paint_cell(cell, text, width, underline_color, hyperlink_id, painted);
                if painted.is_none() {
                    // Cache before inverse, which may change independently
                    // while raw colors stay equal across adjacent cells.
                    let mut pair = (projected.foreground, projected.background);
                    if cell.flags.inverse() {
                        pair = (pair.1, pair.0);
                    }
                    previous_pair = Some((raw, pair));
                }
                cells.push(projected);
            } else {
                cells.push(self.paint_cell(cell, text, width, underline_color, hyperlink_id, None));
            }
            // Codex draws selections with SGR 7. The engine stores the
            // inverse flag on the glyph but writes an erase blank for its
            // second column. Extend only the background of that pair,
            // preserving independently painted tails and the blank text.
            if width == 0 && column > 0 && !flags.inverse() {
                let lead = &row.cells[column - 1];
                if lead.flags.wide() && lead.flags.inverse() && lead.background == cell.background {
                    cells[column].background = cells[column - 1].background;
                }
            }
        }
        Ok(cells)
    }
}

pub(crate) fn row_images(
    frame: &CellFrame,
    index: usize,
) -> impl Iterator<Item = (usize, &InlineImage, u16)> {
    frame.inline_images(index).filter(|(column, image, _)| {
        image.raster().is_some() && column + usize::from(image.columns()) <= frame.cols()
    })
}

/// If graphics exceed the snapshot budget, return exactly the IDs that
/// image_slices admits in paint order. Input and audio must see the same set.
pub(crate) fn admitted_posters(frame: &CellFrame) -> Option<BTreeSet<u64>> {
    if !frame.has_annotations() {
        return None;
    }
    let mut accepted = BTreeSet::new();
    let mut bytes = 0;
    let mut clipped = false;
    for row in 0..frame.rows().len() {
        for (_, image, _) in row_images(frame, row) {
            let id = image.id().get();
            if accepted.contains(&id) {
                continue;
            }
            let raster = image.raster()?;
            if fits_poster(accepted.len(), bytes, raster) {
                bytes += raster.rgba().len();
                accepted.insert(id);
            } else {
                clipped = true;
            }
        }
    }
    clipped.then_some(accepted)
}

fn fits_poster(count: usize, bytes: usize, raster: &InlineRaster) -> bool {
    count < wire::MAX_IMAGES
        && bytes + raster.rgba().len() <= wire::MAX_IMAGE_BYTES
        && raster.width().max(raster.height()) <= wire::MAX_IMAGE_DIMENSION
}

fn frame_image_ids(frame: &CellFrame) -> BTreeSet<u64> {
    (0..frame.rows().len())
        .flat_map(|index| row_images(frame, index))
        .map(|(_, image, _)| image.id().get())
        .collect()
}

fn wire_row<'a>(
    frame: &'a CellFrame,
    index: usize,
    projection: &mut Projection<'a>,
) -> Result<wire::RowData<EncodedCell<'a>>, String> {
    let row = &frame.rows()[index];
    Ok(wire::RowData {
        wrapped: row.wrapped,
        cells: projection.cells(
            row,
            frame.row_clusters(index),
            |id| frame.hyperlink_target(id),
            frame.underline_color_runs(index),
        )?,
        image_slices: projection.image_slices(row_images(frame, index))?,
    })
}

fn counter(value: u64) -> Result<wire::Counter, String> {
    wire::Counter::new(value).ok_or_else(|| "invalid terminal frame counter".into())
}

// Each wide head and continuation writes a palette index (u16) and a
// width (u8). The common one-digit values need no decimal conversion.
struct FrameFormatter;

impl serde_json::ser::Formatter for FrameFormatter {
    #[inline]
    fn write_u8<W: ?Sized + Write>(&mut self, writer: &mut W, value: u8) -> io::Result<()> {
        if value < 10 {
            writer.write_all(&[b'0' + value])
        } else {
            serde_json::ser::CompactFormatter.write_u8(writer, value)
        }
    }

    #[inline]
    fn write_u16<W: ?Sized + Write>(&mut self, writer: &mut W, value: u16) -> io::Result<()> {
        if value < 10 {
            writer.write_all(&[b'0' + value as u8])
        } else {
            serde_json::ser::CompactFormatter.write_u16(writer, value)
        }
    }
}

struct BoundedJson {
    bytes: Vec<u8>,
    limit: usize,
}

impl BoundedJson {
    #[cold]
    fn reserve_fragment(&mut self, additional: usize) -> io::Result<()> {
        let len = self.bytes.len();
        if additional > self.limit - len {
            return Err(io::Error::other("terminal frame exceeds JSON byte limit"));
        }
        let target = (len + additional)
            .max(self.bytes.capacity().saturating_mul(2))
            .min(self.limit);
        self.bytes
            .try_reserve_exact(target - len)
            .map_err(io::Error::other)
    }
}

impl Write for BoundedJson {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.write_all(bytes)?;
        Ok(bytes.len())
    }

    // The serializer emits several punctuation fragments for every wide
    // cell. Inline those small writes, leaving growth and errors out of line.
    #[inline(always)]
    fn write_all(&mut self, bytes: &[u8]) -> io::Result<()> {
        if bytes.len() > self.bytes.capacity().min(self.limit) - self.bytes.len() {
            self.reserve_fragment(bytes.len())?;
        }
        self.bytes.extend_from_slice(bytes);
        Ok(())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_engine::{
        frame::{Cursor, Limits, Row, Stamp},
        CursorShape, TerminalCell,
    };
    use std::{fmt::Write as _, sync::Arc};

    std::thread_local! {
        pub(super) static LEGACY_DENSE_SPAN: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    std::thread_local! {
        pub(super) static LEGACY_RGB_PAIR: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    std::thread_local! {
        pub(super) static LEGACY_PACK_GROWTH: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    }

    #[test]
    fn packed_growth_lookahead_keeps_utf8_and_run_boundaries() {
        for length in [2, 7, 8, 9, 16, 33, 64] {
            for tail in ["", "\x1b[32mB", "中", "e\u{301}"] {
                for glyph in ["A", "é"] {
                    let mut t = jterm_engine::terminal::Terminal::new(2, 120).unwrap();
                    t.enable_grapheme_clusters();
                    t.feed("X".repeat(120).as_bytes()).unwrap();
                    t.feed(
                        format!("\x1b[1;2H\x1b[31m{}{tail}\x1b[m", glyph.repeat(length)).as_bytes(),
                    )
                    .unwrap();
                    let frame = t.frame().unwrap();
                    let encode = || {
                        let mut projection = Projection {
                            extended_rendition: true,
                            ..Projection::default()
                        };
                        pack_row(wire_row(&frame, 0, &mut projection).unwrap())
                    };
                    LEGACY_PACK_GROWTH.set(true);
                    let old = encode();
                    LEGACY_PACK_GROWTH.set(false);
                    let direct = encode();
                    assert_eq!(
                        serde_json::to_vec(&old).unwrap(),
                        serde_json::to_vec(&direct).unwrap(),
                        "{length}/{glyph}/{tail:?}"
                    );
                    if let (EncodedRow::Packed(old), EncodedRow::Packed(direct)) = (&old, &direct) {
                        for (old, direct) in old.runs.iter().zip(&direct.runs) {
                            if let (
                                wire::PackedRun::Scalars(_, old),
                                wire::PackedRun::Scalars(_, direct),
                            ) = (old, direct)
                            {
                                assert!(direct.capacity() <= old.capacity());
                                if old.len() <= 8 {
                                    assert_eq!(old.capacity(), direct.capacity());
                                }
                            }
                        }
                    } else {
                        panic!("mixed two-pen row must pack");
                    }
                }
            }
        }
    }

    #[test]
    fn consecutive_rgb_pairs_keep_inverse_palette_and_resource_bytes() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let binary = BinaryChannelParts {
            cells: true,
            rasters: true,
            cell_spans: true,
        };
        let mut t = jterm_engine::terminal::Terminal::new(2, 120).unwrap();
        t.enable_grapheme_clusters();
        t.enable_underline_colors();
        t.enable_hyperlinks(|_, _| true);
        t.feed("A".repeat(120).as_bytes()).unwrap();
        for update in [
            "\x1b[1;1HAAAA\x1b[7mBBBB\x1b[27;4:3;58;2;17;34;51mCCCC\x1b[m",
            "\x1b[1;20H\x1b]8;;https://example.test\x07link\x1b]8;;\x07中e\u{301}",
            "\x1b]4;1;rgb:12/34/56\x07\x1b[1;40H\x1b[31mred\x1b[7minverse\x1b[m",
        ] {
            t.feed(update.as_bytes()).unwrap();
            let frame = t.frame().unwrap();
            LEGACY_RGB_PAIR.set(true);
            let (_, old) = scratch
                .encode_frame(None, &frame, "rgb-test", DENSE_FRAME_VERSION, binary)
                .unwrap();
            LEGACY_RGB_PAIR.set(false);
            let (_, direct) = scratch
                .encode_frame(None, &frame, "rgb-test", DENSE_FRAME_VERSION, binary)
                .unwrap();
            assert_eq!(old.as_json(), direct.as_json());
            assert_eq!(old.into_binary_parts(), direct.into_binary_parts());
        }
    }

    #[test]
    fn uniform_ascii_packed_rows_keep_legacy_shape_styles_and_budget() {
        for columns in [1, 2, 3, 120] {
            for pen in [
                "",
                "\x1b[1;3;4;5;7;8;9;53m",
                "\x1b[4:3;38;2;17;34;51;48;2;68;85;102m",
            ] {
                let mut t = jterm_engine::terminal::Terminal::new(2, columns).unwrap();
                t.enable_grapheme_clusters();
                t.feed(format!("{pen}{}", "A".repeat(columns)).as_bytes())
                    .unwrap();
                // Mix printed space/tab flags with ordinary cells without
                // changing the wire pen. Quotes retain normal JSON escaping.
                if columns == 120 {
                    t.feed(b"\x1b[1;1HA B\t\"\\").unwrap();
                }
                let frame = t.frame().unwrap();
                let mut direct_projection = Projection {
                    extended_rendition: true,
                    ..Projection::default()
                };
                let direct = try_direct_row(&frame, 0, &mut direct_projection, None, None).unwrap();
                if columns == 1 {
                    assert!(direct.is_none());
                    continue;
                }
                let mut old_projection = Projection {
                    extended_rendition: true,
                    ..Projection::default()
                };
                let old = pack_row(wire_row(&frame, 0, &mut old_projection).unwrap());
                assert_eq!(
                    serde_json::to_vec(&direct.unwrap()).unwrap(),
                    serde_json::to_vec(&old).unwrap()
                );
                assert_eq!(direct_projection.text_bytes, old_projection.text_bytes);
                let mut limited = Projection {
                    text_bytes: wire::MAX_TEXT_BYTES - columns + 1,
                    ..Projection::default()
                };
                assert_eq!(
                    try_direct_row(&frame, 0, &mut limited, None, None)
                        .err()
                        .as_deref(),
                    Some("terminal frame exceeds text limit")
                );
            }
        }
        for text in [
            "\x1b[31mB\x1b[32mC\x1b[33mD\x1b[34mE\x1b[35mF",
            "\x1b[4;58;2;17;34;51mB",
            "\x1b]8;;https://example.test\x07L\x1b]8;;\x07",
        ] {
            let mut t = jterm_engine::terminal::Terminal::new(2, 120).unwrap();
            t.enable_grapheme_clusters();
            t.enable_underline_colors();
            t.enable_hyperlinks(|_, _| true);
            t.feed("A".repeat(120).as_bytes()).unwrap();
            t.feed(format!("\x1b[1;60H{text}").as_bytes()).unwrap();
            let frame = t.frame().unwrap();
            let mut projection = Projection::default();
            assert!(try_direct_row(&frame, 0, &mut projection, None, None)
                .unwrap()
                .is_none());
            assert_eq!(projection.text_bytes, 0);
        }
    }

    #[test]
    fn text_runs_match_general_projection_for_short_rows_aliases_and_utf8() {
        for (columns, text, admitted) in [
            (2, "中", true),
            (16, "中", true),
            (16, "A中é雪🙂Z", true),
            (120, "中\u{301}", true),
            (120, "e\u{301}", true),
            (120, "before中\u{301}e\u{301}👩‍🔧🧑🏻after", true),
            // After the final isolated cell, keep scalar runs on both sides
            // of real and aliased paint changes, including a colored blank.
            (
                256,
                "X中\x1b[32mé\x1b[38;5;196mY\x1b[38;2;255;0;0mZ\x1b[m ",
                true,
            ),
            (256, "X中e\u{301}é\x1b[32mA\x1b[31m B\x1b[44m \x1b[m", true),
            (120, "\x1b[31me\u{301}\x1b[32m👩‍🔧\x1b[m e\u{301}👩‍🔧", true),
            (
                120,
                "\x1b[38;2;255;0;0me\u{301}\x1b[38;5;196ma\u{302}Z",
                true,
            ),
            (120, "\x1b[32;1m完成\x1b[m 项目 alpha 通过测试", true),
            (24, "\x1b[38;5;196mAB\x1b[38;2;255;0;0m界cd", true),
            (
                16,
                "\x1b[31mA\x1b[32mB\x1b[33mC\x1b[34mD\x1b[35mE\x1b[36mF",
                false,
            ),
            (7, "\x1b[31mB", false),
            (8, "\x1b[31mB", true),
            (9, "\x1b[31mB\x1b[32mC", false),
            (12, "\x1b[31mB\x1b[32mC", true),
            (16, "a\x1b[7mB\x1b[27mC\x1b[31mé", false),
            (16, "a\x1b[7mB\x1b[27mC\x1b[31mé123456789012", true),
            (24, "a\x1b[1mB\x1b[0mC\x1b[31mD\x1b[32mE", true),
            (120, "é", true),
            (120, "abc\x1b[31mB", true),
            (256, "é\x1b[1;4:3;8;53mRésumé\t\"\\\x1b[0m!", true),
            // Palette red and the following explicit RGB are one wire run.
            (120, "\x1b[38;5;196mA\x1b[38;2;255;0;0mB", true),
        ] {
            let mut t = jterm_engine::terminal::Terminal::new(2, columns).unwrap();
            t.enable_grapheme_clusters();
            t.feed(text.as_bytes()).unwrap();
            let frame = t.frame().unwrap();
            let projection = || Projection {
                colors: frame.paint_colors(),
                extended_rendition: true,
                ..Projection::default()
            };
            let mut direct = projection();
            let packed = try_direct_row(&frame, 0, &mut direct, None, None).unwrap();
            assert_eq!(packed.is_some(), admitted, "{columns} columns: {text:?}");
            let Some(packed) = packed else {
                assert_eq!(direct.text_bytes, 0);
                continue;
            };
            let mut reference = projection();
            let old = pack_row(wire_row(&frame, 0, &mut reference).unwrap());
            if text.starts_with("\x1b[38;5;196m") {
                let EncodedRow::Packed(row) = &packed else {
                    unreachable!()
                };
                assert!(matches!(&row.runs[0], wire::PackedRun::Scalars(0, text) if text == "AB"));
            }
            assert_eq!(
                serde_json::to_vec(&packed).unwrap(),
                serde_json::to_vec(&old).unwrap()
            );
            assert_eq!(direct.text_bytes, reference.text_bytes);
            let mut limited = projection();
            limited.text_bytes = wire::MAX_TEXT_BYTES - reference.text_bytes + 1;
            assert_eq!(
                try_direct_row(&frame, 0, &mut limited, None, None)
                    .err()
                    .as_deref(),
                Some("terminal frame exceeds text limit")
            );
        }
    }

    #[test]
    fn direct_cluster_runs_enforce_limit_and_keep_continuation_blanks() {
        let mut cells = [TerminalCell::default(); 16];
        cells[1].flags.set_wide(true);
        cells[2].flags.set_wide_continuation(true);
        let row = Row {
            wrapped: true,
            cells: Arc::from(cells),
        };
        let full = "a".repeat(wire::MAX_CLUSTER_BYTES);
        let oversized = format!("{full}b");
        // An annotation on a continuation is ignored and must not prevent
        // the following cluster from being consumed at the right column.
        let clusters = [
            (0, full.as_str()),
            (1, "👩‍🔧"),
            (2, oversized.as_str()),
            (3, "e\u{301}"),
        ];
        let mut reference = Projection::default();
        let old = pack_row(wire::RowData {
            wrapped: row.wrapped,
            cells: reference
                .cells(&row, clusters.into_iter(), |_| None, &[])
                .unwrap(),
            image_slices: Vec::new(),
        });
        let mut direct = Projection {
            text_bytes: wire::MAX_TEXT_BYTES - reference.text_bytes,
            ..Projection::default()
        };
        let actual = try_text_runs(&row, &mut direct, || clusters.into_iter())
            .unwrap()
            .unwrap();
        assert_eq!(
            serde_json::to_vec(&actual).unwrap(),
            serde_json::to_vec(&old).unwrap()
        );
        assert_eq!(direct.text_bytes, wire::MAX_TEXT_BYTES);

        let mut rejected = Projection::default();
        assert_eq!(
            try_text_runs(&row, &mut rejected, || [(3, oversized.as_str())]
                .into_iter())
            .err()
            .as_deref(),
            Some("terminal frame exceeds text limit")
        );
        assert_eq!(rejected.text_bytes, 0);
    }

    #[test]
    fn codex_reverse_video_covers_both_columns_of_selected_text() {
        let mut terminal = jterm_engine::terminal::Terminal::new(3, 80).unwrap();
        terminal.enable_grapheme_clusters();
        terminal
            .feed("\x1b[?1049h\x1b[7m中A\x1b[31m文\x1b[27m尾".as_bytes())
            .unwrap();
        let frame = terminal.frame().unwrap();
        let projection = || Projection {
            colors: frame.paint_colors(),
            ..Projection::default()
        };
        let row = wire_row(&frame, 0, &mut projection()).unwrap();
        let cells = &row.cells;
        for col in [0, 3] {
            assert_eq!(cells[col].width, 2);
            assert_eq!(cells[col + 1].width, 0);
            assert_eq!(cells[col].background, cells[col + 1].background);
            assert_ne!(cells[col].background, cells[5].background);
        }
        assert_eq!(cells[0].background, cells[2].background);
        assert_ne!(cells[0].background, cells[3].background);
        assert_eq!(cells[5].background, cells[6].background);
        if let Some(direct) = try_direct_row(&frame, 0, &mut projection(), None, None).unwrap() {
            assert_eq!(
                serde_json::to_vec(&direct).unwrap(),
                serde_json::to_vec(&pack_row(row)).unwrap()
            );
        }
    }

    #[test]
    fn wide_runs_keep_independent_tail_paint_and_clipped_edge_widths() {
        let base = sample(1, Screen::Primary, false);
        let lead = base.rows()[0].cells[0];
        let mut tail = base.rows()[0].cells[1];
        tail.character = '雪'; // A continuation always projects a single blank.
        let mut cells = [TerminalCell::default(); 16];
        cells[0] = tail;
        cells[2] = lead;
        cells[3] = tail;
        cells[15] = lead; // A wide head without room for its tail is narrow.
        let frame = CellFrame::new(
            base.stamp(),
            cells.len(),
            Arc::from([Row {
                cells: Arc::from(cells),
                wrapped: false,
            }]),
            base.cursor(),
            Limits {
                max_rows: 1,
                max_cols: 16,
                max_cells: 16,
            },
        )
        .unwrap();
        let mut direct = Projection::default();
        let mut reference = Projection::default();
        let packed = try_direct_row(&frame, 0, &mut direct, None, None)
            .unwrap()
            .unwrap();
        let old = pack_row(wire_row(&frame, 0, &mut reference).unwrap());
        assert_eq!(
            serde_json::to_vec(&packed).unwrap(),
            serde_json::to_vec(&old).unwrap()
        );
        assert_eq!(direct.text_bytes, reference.text_bytes);
        assert_eq!(direct.text_bytes, 20);
    }

    #[test]
    fn scrolling_ansi_lines_pack_directly_and_preserve_the_legacy_delta() {
        let mut terminal = jterm_engine::terminal::Terminal::new(8, 100).unwrap();
        terminal.enable_grapheme_clusters();
        for number in 0..8 {
            terminal
                .feed(format!("old log {number}\r\n").as_bytes())
                .unwrap();
        }
        let base = terminal.frame().unwrap();
        terminal
            .feed(
                "\x1b[32mOK\x1b[m loaded file résumé.txt\r\n\x1b[1m警告\x1b[m compiler output 🦀\r\n\x1b[34m👩‍🔧\x1b[m re\u{301}sume\u{301}.rs\r\n"
                    .as_bytes(),
            )
            .unwrap();
        let frame = terminal.frame().unwrap();
        let binary = BinaryChannelParts {
            cells: true,
            cell_spans: true,
            rasters: true,
        };
        let mut cells = Vec::new();
        let direct = project_update(
            Some(&base),
            &frame,
            "scroll",
            DENSE_FRAME_VERSION,
            binary,
            &mut cells,
            |_| panic!("simple scrolling rows should bypass the cell vector"),
        )
        .unwrap();
        let wire::UpdateRows::Delta { rows, moves, .. } = &direct.update else {
            panic!("expected a scrolling delta")
        };
        assert!(!moves.is_empty());
        assert_eq!(rows.len(), 3);
        assert!(frame.row_clusters(6).next().is_some());
        assert!(cells.is_empty());
        let (_, packed) = encode_update(direct, cells).unwrap();
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let (_, reference) = scratch
            .encode(Some(&base), &frame, "scroll", DENSE_FRAME_VERSION)
            .unwrap();
        assert_eq!(packed.as_json(), reference);
    }

    #[test]
    fn sparse_spans_preserve_unicode_cluster_and_link_changes() {
        for (before, after, expected, annotated) in [
            ("", "\x1b[1;60HZZZZ", 59..63, false),
            ("\x1b[1;1H中é🙂", "\x1b[1;60HZ", 59..60, false),
            ("\x1b[1;1He\u{301}", "\x1b[1;1He\u{300}", 0..1, true),
            ("\x1b[1;1He\u{301}", "\x1b[1;60HZZZZ", 59..63, true),
            (
                "\x1b[1;60H\x1b]8;;https://example.test/a\x07L\x1b]8;;\x07",
                "\x1b[1;60H\x1b]8;;https://example.test/b\x07L\x1b]8;;\x07",
                59..60,
                false,
            ),
        ] {
            let mut terminal = jterm_engine::terminal::Terminal::new(2, 120).unwrap();
            terminal.enable_grapheme_clusters();
            terminal.enable_hyperlinks(|_, _| true);
            terminal.feed("A".repeat(120).as_bytes()).unwrap();
            terminal.feed(before.as_bytes()).unwrap();
            let base = terminal.frame().unwrap();
            terminal.feed(after.as_bytes()).unwrap();
            let next = terminal.frame().unwrap();
            assert_eq!(base.has_annotations() || next.has_annotations(), annotated);
            assert_eq!(
                changed_cell_span(&base, &next, 0),
                Some(expected),
                "{before:?} -> {after:?}"
            );
        }
    }

    #[test]
    fn absent_copy_suffix_keeps_exact_existing_v9_body() {
        #[derive(serde::Serialize)]
        struct PreviousMetadata<'a, R> {
            #[serde(flatten)]
            update: &'a wire::UpdateRows<R>,
            #[serde(skip_serializing_if = "<[WrapMarginEntry]>::is_empty")]
            wrap_margins: &'a [WrapMarginEntry],
        }
        for input in [
            b"ABCDEF\r\nGHIJKL\r\nMNOPQR".as_slice(),
            b"ABCDEFGHIJKLMNOPQR".as_slice(),
        ] {
            let mut terminal = jterm_engine::terminal::Terminal::new(3, 6).unwrap();
            terminal.feed(input).unwrap();
            let frame = terminal.frame().unwrap();
            let mut cells = Vec::new();
            let projected = project_update(
                None,
                &frame,
                "copy",
                DENSE_FRAME_VERSION,
                BinaryChannelParts::default(),
                &mut cells,
                pack_row,
            )
            .unwrap();
            assert!(projected.wrap_copy_ends.is_empty());
            assert!(projected.hard_copy_ends.is_empty());
            assert!(projected.rasters.is_empty());
            let images = match &projected.update {
                wire::UpdateRows::Snapshot { images, .. }
                | wire::UpdateRows::Delta { images, .. } => images,
            };
            let expected = encode_json(
                &PreviousMetadata {
                    update: &projected.update,
                    wrap_margins: &projected.wrap_margins,
                },
                images,
                wire::MAX_ENCODED_FRAME_BYTES,
            )
            .unwrap();
            let actual = encode_update(projected, cells).unwrap().1.into_json();
            assert_eq!(actual, expected);
            assert!(!actual.contains("wrap_copy_ends"));
        }
    }

    #[test]
    fn hard_copy_ends_distinguish_written_spaces_from_structural_padding() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(3, 8).unwrap();
        terminal.track_printed_spaces();
        terminal.feed("ABC  \r\nDE界".as_bytes()).unwrap();
        let first = terminal.frame().unwrap();
        let (_, snapshot) = scratch
            .encode(None, &first, "copy", DENSE_FRAME_VERSION)
            .unwrap();
        let snapshot: serde_json::Value = serde_json::from_str(&snapshot).unwrap();
        assert_eq!(
            snapshot["hard_copy_ends"],
            serde_json::json!([[0, 5], [1, 4], [2, 0]])
        );
        terminal.feed(b"\x1b[2;1H").unwrap();
        let moved = terminal.frame().unwrap();
        let (_, delta) = scratch
            .encode(Some(&first), &moved, "copy", DENSE_FRAME_VERSION)
            .unwrap();
        let delta: serde_json::Value = serde_json::from_str(&delta).unwrap();
        assert_eq!(delta["rows"], serde_json::json!([]));
        assert_eq!(delta["hard_copy_ends"], snapshot["hard_copy_ends"]);
        let (_, legacy) = scratch
            .encode(None, &moved, "copy", wire::RENDITION_VERSION)
            .unwrap();
        assert!(!legacy.contains("hard_copy_ends"));
    }

    #[test]
    fn hard_copy_ends_skip_erased_color_but_keep_drawn_or_linked_spaces() {
        let mut terminal = jterm_engine::terminal::Terminal::new(3, 160).unwrap();
        // Background erase paints the remainder without drawing text.
        terminal
            .feed("中\x1b[44m\x1b[K\x1b[m\r\n".as_bytes())
            .unwrap();
        terminal.feed(b"\x1b[4m  \x1b[m\r\n").unwrap();
        terminal
            .feed(b"\x1b]8;;https://example.com\x07   \x1b]8;;\x07")
            .unwrap();
        let frame = terminal.frame().unwrap();
        assert_eq!(hard_copy_end(&frame, 0), Some(2));
        assert_eq!(hard_copy_end(&frame, 1), Some(2));
        assert_eq!(hard_copy_end(&frame, 2), Some(3));
    }

    #[test]
    fn width_growth_copy_ends_are_complete_v9_metadata_and_preserve_paint() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(3, 6).unwrap();
        terminal.feed(b"\x1b[?1049habcd  ").unwrap();
        terminal.resize(3, 10).unwrap();
        terminal.feed(b"X").unwrap();
        let grown = terminal.frame().unwrap();
        assert_eq!(grown.synthetic_copy_suffix_start(0), Some(6));
        let (_, encoded) = scratch
            .encode(None, &grown, "copy", DENSE_FRAME_VERSION)
            .unwrap();
        let encoded: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        assert_eq!(encoded["wrap_copy_ends"], serde_json::json!([[0, 6]]));
        assert_eq!(encoded["wrap_margins"], serde_json::json!([[0, "resized"]]));
        terminal.feed(b"\x1b[2;4H").unwrap();
        let moved = terminal.frame().unwrap();
        let (_, delta) = scratch
            .encode(Some(&grown), &moved, "copy", DENSE_FRAME_VERSION)
            .unwrap();
        let delta: serde_json::Value = serde_json::from_str(&delta).unwrap();
        assert_eq!(delta["rows"], serde_json::json!([]));
        assert_eq!(delta["wrap_copy_ends"], serde_json::json!([[0, 6]]));
        let (_, legacy) = scratch
            .encode(None, &moved, "copy", wire::RENDITION_VERSION)
            .unwrap();
        let legacy: serde_json::Value = serde_json::from_str(&legacy).unwrap();
        assert!(legacy.get("wrap_copy_ends").is_none());
        let (_, pixels) = scratch
            .encode(None, &moved, "copy", DENSE_FRAME_VERSION)
            .unwrap();
        let pixels: serde_json::Value = serde_json::from_str(&pixels).unwrap();
        assert_eq!(pixels["rows"], encoded["rows"]);
    }

    #[test]
    fn dense_snapshots_and_cursor_deltas_carry_wrap_margin_proof() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(4, 6).unwrap();
        terminal
            .feed("abcde界Z\x1b[3;1Habcde 界Z".as_bytes())
            .unwrap();
        let frame = terminal.frame().unwrap();
        let expected = serde_json::json!([[0, "synthetic_gap"], [2, "written_space"]]);
        let (_, snapshot) = scratch
            .encode(None, &frame, "wrap", DENSE_FRAME_VERSION)
            .unwrap();
        let snapshot: serde_json::Value = serde_json::from_str(&snapshot).unwrap();
        assert_eq!(snapshot["wrap_margins"], expected);

        terminal.feed(b"\x1b[4;5H").unwrap();
        let later = terminal.frame().unwrap();
        let (_, delta) = scratch
            .encode(Some(&frame), &later, "wrap", DENSE_FRAME_VERSION)
            .unwrap();
        let delta: serde_json::Value = serde_json::from_str(&delta).unwrap();
        assert_eq!(delta["rows"], serde_json::json!([]));
        assert_eq!(delta["wrap_margins"], expected);

        let (_, legacy) = scratch
            .encode(None, &later, "wrap", wire::RENDITION_VERSION)
            .unwrap();
        let legacy: serde_json::Value = serde_json::from_str(&legacy).unwrap();
        assert!(legacy.get("wrap_margins").is_none());

        terminal.resize(4, 5).unwrap();
        let resized = terminal.frame().unwrap();
        let (_, snapshot) = scratch
            .encode(None, &resized, "wrap", DENSE_FRAME_VERSION)
            .unwrap();
        let snapshot: serde_json::Value = serde_json::from_str(&snapshot).unwrap();
        assert_eq!(
            snapshot["wrap_margins"],
            serde_json::json!([[0, "resized"], [2, "resized"]])
        );
    }

    fn gradient(columns: u8) -> String {
        let mut s = String::new();
        for column in 0..columns {
            write!(s, "\x1b[38;2;11;{column};88mR").unwrap();
        }
        s
    }

    #[test]
    fn gradient_snapshots_and_long_binary_spans_match_general_projection() {
        let mut t = jterm_engine::terminal::Terminal::new(8, 128).unwrap();
        let before = t.frame().unwrap();
        for row in 1..=7 {
            let inverse = if row % 2 == 0 { 7 } else { 27 };
            let glyph = ["R", "▀", "⣿", "𝔸", "é", "\"", "\\"][row - 1];
            let line = gradient(112).replace('R', glyph);
            t.feed(format!("\x1b[{row};1H\x1b[{inverse}m{line}\x1b[m").as_bytes())
                .unwrap();
        }
        let frame = t.frame().unwrap();
        let scratch =
            FrameScratch::reserve_from(&Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES)))
                .unwrap();
        for (base, spans, expected_columns) in [
            (None, true, 128),
            (Some(&before), false, 128),
            (Some(&before), true, 112),
        ] {
            let binary = BinaryChannelParts {
                cells: true,
                cell_spans: spans,
                rasters: false,
            };
            let mut bytes = Vec::new();
            let update = project_update(
                base,
                &frame,
                "gradient",
                DENSE_FRAME_VERSION,
                binary,
                &mut bytes,
                |_| panic!("a plain gradient should bypass per-cell allocation"),
            )
            .unwrap();
            assert_eq!(bytes.len(), 7 * expected_columns * DENSE_CELL_BYTES);
            let (_, direct) = encode_update(update, bytes).unwrap();
            LEGACY_DENSE_SPAN.set(true);
            let old = scratch.encode_frame(base, &frame, "gradient", DENSE_FRAME_VERSION, binary);
            LEGACY_DENSE_SPAN.set(false);
            assert_eq!(direct.into_parts(), old.unwrap().1.into_parts());
        }
        let mut limited = Projection {
            text_bytes: wire::MAX_TEXT_BYTES - 127,
            ..Projection::default()
        };
        let mut bytes = vec![3, 2, 1];
        assert_eq!(
            try_direct_row(&frame, 0, &mut limited, Some(&mut bytes), Some(&(0..112)))
                .err()
                .as_deref(),
            Some("terminal frame exceeds text limit")
        );
        assert_eq!(bytes, [3, 2, 1]);
    }

    #[test]
    fn cropped_gradient_charges_unchanged_unicode_on_both_sides() {
        let mut t = jterm_engine::terminal::Terminal::new(2, 128).unwrap();
        t.enable_grapheme_clusters();
        let line = format!("{}中é{}🙂", gradient(16), gradient(100));
        t.feed(line.as_bytes()).unwrap();
        let before = t.frame().unwrap();
        let replacement = gradient(100).replace('R', "▀");
        t.feed(format!("\x1b[1;20H{replacement}").as_bytes())
            .unwrap();
        let frame = t.frame().unwrap();
        let span = changed_cell_span(&before, &frame, 0).unwrap();
        assert_eq!(span, 19..119);

        let projection = || Projection {
            colors: frame.paint_colors(),
            extended_rendition: true,
            ..Projection::default()
        };
        let mut general = projection();
        let row = pack_row(wire_row(&frame, 0, &mut general).unwrap());
        let mut expected_bytes = vec![7, 8];
        let expected = encode_dense_row(row, Some(&mut expected_bytes), Some(span.clone()));
        let mut direct = projection();
        let mut bytes = vec![7, 8];
        let actual = try_direct_row(&frame, 0, &mut direct, Some(&mut bytes), Some(&span))
            .unwrap()
            .unwrap();
        assert_eq!(bytes.len(), 2 + span.len() * DENSE_CELL_BYTES);
        assert_eq!(bytes, expected_bytes);
        assert_eq!(
            serde_json::to_vec(&actual).unwrap(),
            serde_json::to_vec(&expected).unwrap()
        );
        // A continuation occupies one blank on the wire, even when omitted.
        assert_eq!(
            direct.text_bytes,
            16 + "中 é".len() + span.len() * '▀'.len_utf8() + "🙂 ".len() + 7
        );
        assert_eq!(direct.text_bytes, general.text_bytes);
    }

    #[test]
    fn gradient_prefix_does_not_override_palette_or_annotated_rows() {
        // Stride 16 samples distinct colors with distinct neighbors except
        // for columns 0 and 16: palette red resolves to the explicit red.
        let mut alias = String::new();
        for i in 0..128 {
            match i {
                0 => alias.push_str("\x1b[38;5;196mR"),
                16 => alias.push_str("\x1b[38;2;255;0;0mR"),
                _ => write!(alias, "\x1b[38;2;11;{};88mR", i % 13).unwrap(),
            }
        }
        for text in [
            alias,
            format!("{}\x1b[1mB", gradient(112)),
            format!("{}e\u{301}", gradient(112)),
            format!(
                "{}\x1b]8;;https://example.test\x07L\x1b]8;;\x07",
                gradient(112)
            ),
            format!("{}\x1b[4;58;2;7;8;9mU", gradient(112)),
        ] {
            let mut t = jterm_engine::terminal::Terminal::new(2, 128).unwrap();
            t.enable_grapheme_clusters();
            t.enable_underline_colors();
            t.enable_hyperlinks(|_, _| true);
            t.feed(text.as_bytes()).unwrap();
            let frame = t.frame().unwrap();
            let mut projection = Projection {
                colors: frame.paint_colors(),
                extended_rendition: true,
                ..Projection::default()
            };
            let mut bytes = vec![3, 2, 1];
            assert!(
                try_direct_row(&frame, 0, &mut projection, Some(&mut bytes), None)
                    .unwrap()
                    .is_none()
            );
            assert_eq!(bytes, [3, 2, 1]);
            assert_eq!(projection.text_bytes, 0);
            if text.starts_with("\x1b[38;5;") {
                assert!(matches!(
                    pack_row(wire_row(&frame, 0, &mut projection).unwrap()),
                    EncodedRow::Packed(_)
                ));
            }
        }
    }

    #[test]
    fn unicode_outside_plain_span_keeps_full_scalar_budget_and_legacy_bytes() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let options = BinaryChannelParts {
            cells: true,
            cell_spans: true,
            rasters: true,
        };
        for outside in [
            "é",
            "中",
            "🙂",
            "\x1b[1m中é🙂\x1b[m",
            "e\u{301}",
            "👩‍🔧中\u{301}",
        ] {
            for width in [1, 4, 8] {
                let mut terminal = jterm_engine::terminal::Terminal::new(2, 120).unwrap();
                terminal.enable_grapheme_clusters();
                terminal.feed("A".repeat(121).as_bytes()).unwrap();
                terminal
                    .feed(format!("\x1b[1;1H{outside}\x1b[1;90H{outside}").as_bytes())
                    .unwrap();
                let before = terminal.frame().unwrap();
                terminal
                    .feed(format!("\x1b[1;60H{}", "Z".repeat(width)).as_bytes())
                    .unwrap();
                let after = terminal.frame().unwrap();
                if outside.contains('\u{301}') {
                    assert!(after.row_clusters(0).count() >= 2);
                }
                let span = changed_cell_span(&before, &after, 0).unwrap();
                let mut old_projection = Projection {
                    extended_rendition: true,
                    ..Projection::default()
                };
                let old = wire_row(&after, 0, &mut old_projection).unwrap();
                assert!(packed_row_prefers_cell_span(&old.cells, &span));
                for (column, (raw, projected)) in
                    after.rows()[0].cells.iter().zip(&old.cells).enumerate()
                {
                    assert_eq!(
                        cell_width(raw.flags, column, 120) == 0,
                        raw.flags.wide_continuation()
                    );
                    assert_eq!(
                        projected.text.len(),
                        if raw.flags.wide_continuation() {
                            1
                        } else {
                            after
                                .cluster_text(0, column)
                                .map_or_else(|| raw.character.len_utf8(), str::len)
                        }
                    );
                }
                let expected_bytes = old_projection.text_bytes;
                assert!(expected_bytes > 120);
                let mut projection = Projection {
                    text_bytes: 17,
                    extended_rendition: true,
                    ..Projection::default()
                };
                let mut bytes = Vec::new();
                assert!(
                    try_plain_dense_span(&after, 0, Some(&span), &mut projection, &mut bytes)
                        .unwrap()
                        .is_some()
                );
                assert_eq!(projection.text_bytes, 17 + expected_bytes);
                let (_, direct) = scratch
                    .encode_frame(Some(&before), &after, "test", DENSE_FRAME_VERSION, options)
                    .unwrap();
                LEGACY_DENSE_SPAN.set(true);
                let legacy = scratch.encode_frame(
                    Some(&before),
                    &after,
                    "test",
                    DENSE_FRAME_VERSION,
                    options,
                );
                LEGACY_DENSE_SPAN.set(false);
                let (_, legacy) = legacy.unwrap();
                assert_eq!(direct.as_json(), legacy.as_json());
                assert_eq!(direct.into_binary_parts(), legacy.into_binary_parts());

                let near_limit = wire::MAX_TEXT_BYTES - expected_bytes + 1;
                let mut old_limit = Projection {
                    text_bytes: near_limit,
                    extended_rendition: true,
                    ..Projection::default()
                };
                let expected_error = wire_row(&after, 0, &mut old_limit).err().unwrap();
                let mut new_limit = Projection {
                    text_bytes: near_limit,
                    extended_rendition: true,
                    ..Projection::default()
                };
                let mut untouched = vec![1, 2, 3];
                assert_eq!(
                    try_plain_dense_span(&after, 0, Some(&span), &mut new_limit, &mut untouched)
                        .err(),
                    Some(expected_error)
                );
                assert_eq!(untouched, [1, 2, 3]);
            }
        }
    }

    #[test]
    fn plain_binary_spans_keep_legacy_json_rgb_and_admission() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let options = BinaryChannelParts {
            cells: true,
            cell_spans: true,
            rasters: true,
        };
        for width in [1, 4, 8] {
            for inverse in [false, true] {
                let mut terminal = jterm_engine::terminal::Terminal::new(2, 120).unwrap();
                terminal.enable_grapheme_clusters();
                let pen = "\x1b[38;2;17;34;51;48;2;68;85;102m";
                terminal
                    .feed(
                        format!(
                            "{pen}{}{}\x1b[1;1H",
                            if inverse { "\x1b[7m" } else { "" },
                            "A".repeat(121)
                        )
                        .as_bytes(),
                    )
                    .unwrap();
                let before = terminal.frame().unwrap();
                terminal
                    .feed(format!("\x1b[1;60H{}", "Z".repeat(width)).as_bytes())
                    .unwrap();
                let after = terminal.frame().unwrap();
                assert!(after.rows()[0].wrapped);
                let span = changed_cell_span(&before, &after, 0).unwrap();
                let mut projection = Projection {
                    colors: after.paint_colors(),
                    extended_rendition: true,
                    ..Projection::default()
                };
                let mut bytes = vec![9, 8, 7];
                assert!(
                    try_plain_dense_span(&after, 0, Some(&span), &mut projection, &mut bytes)
                        .unwrap()
                        .is_some()
                );
                assert_eq!(projection.text_bytes, 120, "the omitted cells still count");
                let rgb = if inverse {
                    [68, 85, 102, 17, 34, 51, 0, 1, 1]
                } else {
                    [17, 34, 51, 68, 85, 102, 0, 1, 1]
                };
                assert_eq!(bytes[3..], rgb.repeat(width));
                let (_, direct) = scratch
                    .encode_frame(Some(&before), &after, "test", DENSE_FRAME_VERSION, options)
                    .unwrap();
                LEGACY_DENSE_SPAN.set(true);
                let legacy = scratch.encode_frame(
                    Some(&before),
                    &after,
                    "test",
                    DENSE_FRAME_VERSION,
                    options,
                );
                LEGACY_DENSE_SPAN.set(false);
                let (_, legacy) = legacy.unwrap();
                assert_eq!(direct.as_json(), legacy.as_json());
                assert_eq!(direct.into_binary_parts(), legacy.into_binary_parts());

                let mut limited = Projection {
                    text_bytes: wire::MAX_TEXT_BYTES - 1,
                    ..Projection::default()
                };
                let mut untouched = vec![1, 2, 3];
                assert_eq!(
                    try_plain_dense_span(&after, 0, Some(&span), &mut limited, &mut untouched)
                        .err()
                        .as_deref(),
                    Some("terminal frame exceeds text limit")
                );
                assert_eq!(untouched, [1, 2, 3]);
            }
        }
        for rich in [
            "é",
            "中",
            "e\u{301}",
            "\x1b[1mB\x1b[m",
            "\x1b]8;;https://example.test\x07L\x1b]8;;\x07",
        ] {
            let mut terminal = jterm_engine::terminal::Terminal::new(2, 120).unwrap();
            terminal.enable_grapheme_clusters();
            terminal.enable_hyperlinks(|_, _| true);
            terminal.feed("A".repeat(100).as_bytes()).unwrap();
            let before = terminal.frame().unwrap();
            terminal
                .feed(format!("\x1b[1;60H{rich}").as_bytes())
                .unwrap();
            let frame = terminal.frame().unwrap();
            let mut projection = Projection::default();
            let mut bytes = vec![1, 2, 3];
            assert!(
                try_plain_dense_span(&frame, 0, Some(&(59..60)), &mut projection, &mut bytes)
                    .unwrap()
                    .is_none()
            );
            assert_eq!(projection.text_bytes, 0);
            assert_eq!(bytes, [1, 2, 3]);
            let (_, direct) = scratch
                .encode_frame(Some(&before), &frame, "test", DENSE_FRAME_VERSION, options)
                .unwrap();
            LEGACY_DENSE_SPAN.set(true);
            let legacy =
                scratch.encode_frame(Some(&before), &frame, "test", DENSE_FRAME_VERSION, options);
            LEGACY_DENSE_SPAN.set(false);
            let (_, legacy) = legacy.unwrap();
            assert_eq!(direct.as_json(), legacy.as_json());
            assert_eq!(direct.into_binary_parts(), legacy.into_binary_parts());
        }
    }

    #[test]
    fn compact_offset_admission_matches_exact_json_sizes() {
        for start in [0u32, 9, 99, 10_000, 4_000_000_000] {
            for width in [0, 1, 2, 7, 8, 32, 120, 256] {
                for pattern in 0..6 {
                    let mut offsets = vec![start];
                    let mut reference: Vec<[u32; 2]> = Vec::new();
                    for column in 0..width {
                        let delta = match pattern {
                            0 => 0,
                            1 => 1,
                            2 => 2,
                            3 => column % 2,
                            4 => {
                                if column % 2 == 0 {
                                    4096
                                } else {
                                    0
                                }
                            }
                            _ => 1_000_000,
                        };
                        let Some(next) = offsets.last().unwrap().checked_add(delta) else {
                            break;
                        };
                        offsets.push(next);
                        match reference.last_mut() {
                            Some(run) if run[1] == delta => run[0] += 1,
                            _ => reference.push([1, delta]),
                        }
                    }
                    let legacy = serde_json::json!({"text_offsets": offsets});
                    let compact = serde_json::json!({"text_offset_runs": reference});
                    let smaller = serde_json::to_vec(&compact).unwrap().len()
                        < serde_json::to_vec(&legacy).unwrap().len();
                    let actual = compact_text_offsets(&offsets, start);
                    assert_eq!(actual.as_ref(), smaller.then_some(&reference));
                    let encoded =
                        actual.map_or(legacy, |runs| serde_json::json!({"text_offset_runs": runs}));
                    if smaller {
                        assert_eq!(encoded, compact);
                    }
                }
            }
        }
        assert!(compact_text_offsets(&[], 0).is_none());
        assert!(compact_text_offsets(&[0, 2, 1], 0).is_none());
    }

    #[test]
    fn history_offset_runs_preserve_utf16_boundaries_and_legacy_json() {
        let mut start = 0;
        for (deltas, wrapped) in [
            (vec![1; 80], true),
            ([vec![2; 20], vec![0; 20], vec![3; 20]].concat(), false),
            (vec![0; 80], false),
        ] {
            let mut offsets = vec![start];
            for delta in deltas {
                offsets.push(offsets.last().unwrap() + delta);
            }
            let runs = compact_text_offsets(&offsets, start).unwrap();
            let mut restored = vec![start];
            for [count, delta] in runs {
                for _ in 0..count {
                    restored.push(restored.last().unwrap() + delta);
                }
            }
            assert_eq!(restored, offsets);
            let source = || wire::HistorySource {
                row: counter(1).unwrap(),
                column: 0,
            };
            let legacy = wire::HistoryRowWith {
                source: source(),
                paint: serde_json::json!({"wrapped": wrapped}),
                text_offsets: offsets.clone(),
            };
            let encoded = HistoryRowEncoding {
                source: source(),
                paint: serde_json::json!({"wrapped": wrapped}),
                text_offsets: Some(offsets.clone()),
                text_offset_runs: None,
                uncertain_reference_boundary: None,
            };
            assert_eq!(
                serde_json::to_string(&legacy).unwrap(),
                serde_json::to_string(&encoded).unwrap()
            );
            start = offsets.last().unwrap() + u32::from(!wrapped);
        }
        assert!(compact_text_offsets(&[0, 1], 0).is_none());
        assert!(compact_text_offsets(&[1, 2, 3], 0).is_none());
        assert!(compact_text_offsets(&[0, 2, 1], 0).is_none());
        let row = HistoryRowEncoding {
            source: wire::HistorySource {
                row: counter(1).unwrap(),
                column: 0,
            },
            paint: (),
            text_offsets: None,
            text_offset_runs: Some(vec![[80, 1]]),
            uncertain_reference_boundary: Some(true),
        };
        let value = serde_json::to_value(row).unwrap();
        assert!(value.get("text_offsets").is_none());
        assert_eq!(value["text_offset_runs"], serde_json::json!([[80, 1]]));
        assert_eq!(value["uncertain_reference_boundary"], true);
    }

    fn update(
        previous: Option<&CellFrame>,
        frame: &CellFrame,
        session: &str,
        version: u8,
    ) -> Result<wire::Update, String> {
        let projected = project_update(
            previous,
            frame,
            session,
            version,
            BinaryChannelParts::default(),
            &mut Vec::new(),
            EncodedRow::Cells,
        )?;
        let data = serde_json::to_vec(&projected.update).map_err(|error| error.to_string())?;
        serde_json::from_slice(&data).map_err(|error| error.to_string())
    }

    #[test]
    fn process_encoding_workspace_defers_new_encoders_until_reservations_are_released() {
        let budget = Arc::new(RetainedBytesBudget::new(2 * JSON_WORKSPACE_BYTES));
        let a = FrameScratch::reserve_from(&budget).unwrap();
        let b = FrameScratch::reserve_from(&budget).unwrap();
        assert!(FrameScratch::reserve_from(&budget).is_none());
        assert_eq!(budget.usage().retained_bytes, 2 * JSON_WORKSPACE_BYTES);
        drop(a);
        let c = FrameScratch::reserve_from(&budget).unwrap();
        drop(b);
        drop(c);
        assert_eq!(budget.usage().retained_bytes, 0);
    }

    #[test]
    fn incremental_json_writes_do_not_grow_past_the_reserved_workspace() {
        let mut writer = BoundedJson {
            bytes: Vec::new(),
            limit: 19,
        };
        writer.write_all(b"1234567890").unwrap();
        let capacity = writer.bytes.capacity();
        assert!(writer.write_all(b"abcdefghij").is_err());
        assert_eq!(writer.bytes, b"1234567890");
        assert_eq!(writer.bytes.capacity(), capacity);
        writer.write_all(b"abcdefghi").unwrap();
        assert_eq!(writer.bytes, b"1234567890abcdefghi");
        assert_eq!(writer.bytes.capacity(), 19);
        assert!(writer.write_all(b"x").is_err());
        assert_eq!(writer.bytes.len(), 19);
    }

    #[test]
    fn bounded_json_matches_compact_decimal_encoding_across_digit_boundaries() {
        let values: Vec<_> = (0..=u16::MAX).map(|n| (n, n as u8)).collect();
        let expected = serde_json::to_string(&values).unwrap();
        assert_eq!(
            encode_bounded_json(&values, expected.len()).unwrap(),
            expected
        );
        assert!(encode_bounded_json(&values, expected.len() - 1).is_err());
    }

    #[test]
    fn bounded_json_honors_exact_limits_for_spare_capacity_and_escaped_runs() {
        // Allocator capacity can exceed the logical budget.
        let mut writer = BoundedJson {
            bytes: Vec::with_capacity(32),
            limit: 3,
        };
        assert_eq!(writer.write(b"ab").unwrap(), 2);
        assert!(writer.write(b"cd").is_err());
        writer.write_all(b"c").unwrap();
        writer.write_all(b"").unwrap();
        assert!(writer.write_all(b"d").is_err());
        assert_eq!(writer.bytes, b"abc");

        let runs = [(0u16, "中", 2u8), (0, " ", 0), (1, "🙂\"\\\n", 1)].repeat(256);
        let expected = serde_json::to_string(&runs).unwrap();
        assert!(expected.len() > 4096);
        assert_eq!(
            encode_bounded_json(&runs, expected.len()).unwrap(),
            expected
        );
        assert!(encode_bounded_json(&runs, expected.len() - 1).is_err());
        assert!(encode_bounded_json(&runs, 0).is_err());
    }

    #[test]
    fn packed_snapshots_group_scalar_runs_and_fall_back_for_dense_colors() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 8).unwrap();
        terminal
            .feed(b"ABCDEFGH\x1b[2;1H\x1b[31mR\x1b[32mG\x1b[33mY\x1b[0m")
            .unwrap();
        let frame = terminal.frame().unwrap();
        let (_, packed) = scratch
            .encode(None, &frame, "packed", wire::PACKED_VERSION)
            .unwrap();
        let packed: serde_json::Value = serde_json::from_str(&packed).unwrap();
        assert_eq!(
            packed["rows"][0]["runs"],
            serde_json::json!([[0, "ABCDEFGH"]])
        );
        assert_eq!(packed["rows"][0]["styles"].as_array().unwrap().len(), 1);
        let (_, old) = scratch
            .encode(None, &frame, "packed", wire::ROW_MOVE_VERSION)
            .unwrap();
        let old: serde_json::Value = serde_json::from_str(&old).unwrap();
        assert_eq!(packed["rows"][1], old["rows"][1]);
    }

    #[test]
    fn packed_runs_reuse_styles_across_nonadjacent_cells() {
        let mut terminal = jterm_engine::terminal::Terminal::new(1, 16).unwrap();
        terminal
            .feed(b"\x1b[31mABCD\x1b[32mEFGH\x1b[31mIJKL\x1b[32mMNOP")
            .unwrap();
        let (_, encoded) = encode(
            None,
            &terminal.frame().unwrap(),
            "alternating",
            wire::RENDITION_VERSION,
        )
        .unwrap();
        let packed: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        let row = &packed["rows"][0];
        assert_eq!(row["styles"].as_array().unwrap().len(), 2);
        assert_eq!(
            row["runs"],
            serde_json::json!([[0, "ABCD"], [1, "EFGH"], [0, "IJKL"], [1, "MNOP"]])
        );
    }

    #[test]
    fn packed_rows_admit_uniform_spans_with_distinct_sampled_styles() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 128).unwrap();
        for green in 0..16 {
            terminal
                .feed(format!("\x1b[38;2;75;{green};123mABCDEFGH").as_bytes())
                .unwrap();
        }
        let frame = terminal.frame().unwrap();
        let (_, encoded) = scratch
            .encode(None, &frame, "bands", wire::RENDITION_VERSION)
            .unwrap();
        let packed: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        let row = &packed["rows"][0];
        assert_eq!(row["styles"].as_array().unwrap().len(), 16);
        assert_eq!(row["runs"].as_array().unwrap().len(), 16);
        assert_eq!(row["runs"][0], serde_json::json!([0, "ABCDEFGH"]));

        // A uniform prefix can pass sampling and then exceed the palette.
        for uniform_prefix in [0, 88] {
            terminal.feed(b"\x1b[H").unwrap();
            for column in 0..128usize {
                let green = column.saturating_sub(uniform_prefix);
                terminal
                    .feed(format!("\x1b[38;2;75;{green};123mA").as_bytes())
                    .unwrap();
            }
            let (_, encoded) = scratch
                .encode(
                    None,
                    &terminal.frame().unwrap(),
                    "pixels",
                    wire::RENDITION_VERSION,
                )
                .unwrap();
            let ordinary: serde_json::Value = serde_json::from_str(&encoded).unwrap();
            assert_eq!(ordinary["rows"][0]["cells"].as_array().unwrap().len(), 128);
        }
    }

    #[test]
    fn dense_rows_preserve_glyph_boundaries_colors_and_attributes() {
        let row = || wire::RowData {
            wrapped: true,
            cells: vec![
                EncodedCell {
                    text: EncodedText::Cluster("🙂\u{301}"),
                    foreground: RgbColor(1, 2, 3),
                    background: RgbColor(4, 5, 6),
                    width: 2,
                    style: wire::STYLE_CONCEALED,
                    underline: Some(wire::Underline::Curly),
                    underline_color: Some(RgbColor(7, 8, 9)),
                    hyperlink_id: Some(17),
                },
                EncodedCell {
                    text: EncodedText::Scalar(' '),
                    foreground: RgbColor(10, 11, 12),
                    background: RgbColor(4, 5, 6),
                    width: 0,
                    style: 0,
                    underline: None,
                    underline_color: None,
                    hyperlink_id: None,
                },
            ],
            image_slices: Vec::new(),
        };
        let encoded = serde_json::to_value(encode_dense_row(pack_row(row()), None, None)).unwrap();
        let bytes = STANDARD
            .decode(encoded["cell_bytes"].as_str().unwrap())
            .unwrap();
        assert_eq!(
            bytes,
            [
                1,
                2,
                3,
                4,
                5,
                6,
                wire::STYLE_CONCEALED,
                2,
                3,
                10,
                11,
                12,
                4,
                5,
                6,
                0,
                0,
                1
            ]
        );
        assert_eq!(encoded["text"], "🙂\u{301} ");
        assert_eq!(encoded["wrapped"], true);
        assert_eq!(encoded["columns"], 2);
        assert_eq!(
            encoded["attributes"],
            serde_json::json!([{"column":0,"underline":"curly","underline_color":"#070809","hyperlink_id":17}])
        );
        let mut raw = Vec::new();
        let direct =
            serde_json::to_value(encode_dense_row(pack_row(row()), Some(&mut raw), None)).unwrap();
        assert_eq!(raw, bytes);
        let mut expected = encoded;
        expected["cell_bytes"] = serde_json::Value::Null;
        assert_eq!(direct, expected);
    }

    #[test]
    fn a_wide_row_can_pack_more_than_thirty_two_reused_styles() {
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 256).unwrap();
        for green in 0..40 {
            terminal
                .feed(format!("\x1b[38;2;75;{green};123mABCDE").as_bytes())
                .unwrap();
        }
        let (_, encoded) = encode(
            None,
            &terminal.frame().unwrap(),
            "bands",
            wire::RENDITION_VERSION,
        )
        .unwrap();
        let packed: serde_json::Value = serde_json::from_str(&encoded).unwrap();
        let row = &packed["rows"][0];
        assert_eq!(row["styles"].as_array().unwrap().len(), 41);
        assert_eq!(row["columns"], 256);
        assert_eq!(row["runs"][39], serde_json::json!([39, "ABCDE"]));
    }

    #[test]
    fn rendition_bits_are_negotiated_for_channel_and_optional_for_compatibility() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 16).unwrap();
        terminal.feed(b"\x1b[8;53mX\x1b[28mY\x1b[55mZ").unwrap();
        let frame = terminal.frame().unwrap();
        let versioned = |version| {
            let (_, packed) = scratch.encode(None, &frame, "rendition", version).unwrap();
            let packed: serde_json::Value = serde_json::from_str(&packed).unwrap();
            let styles = packed["rows"][0]["styles"].as_array().unwrap();
            styles
                .iter()
                .map(|paint| paint["style"].as_u64().unwrap() as u8)
                .collect::<Vec<_>>()
        };
        assert_eq!(versioned(wire::PACKED_VERSION), [0]);
        assert_eq!(
            versioned(wire::RENDITION_VERSION),
            [
                wire::STYLE_CONCEALED | wire::STYLE_OVERLINE,
                wire::STYLE_OVERLINE,
                0
            ]
        );
        let legacy =
            jterm_protocol::engine_projection::from_engine(&frame, "rendition", 1).unwrap();
        let legacy = serde_json::to_value(legacy).unwrap();
        assert_eq!(legacy["rows"][0][0]["rendition"], 3);
        assert_eq!(legacy["rows"][0][1]["rendition"], 2);
        assert!(legacy["rows"][0][2].get("rendition").is_none());
    }

    fn sample(revision: u64, screen: Screen, wrapped: bool) -> CellFrame {
        let mut cell = TerminalCell {
            character: '中',
            ..TerminalCell::default()
        };
        cell.flags.set_wide(true);
        cell.flags.set_underline(UnderlineStyle::Curly);
        cell.flags.set_blink(true);
        let mut continuation = TerminalCell::default();
        continuation.flags.set_wide_continuation(true);
        CellFrame::new(
            Stamp {
                epoch: 7,
                revision,
                layout: u64::MAX,
                screen,
            },
            2,
            Arc::from([
                Row {
                    cells: Arc::from([cell, continuation]),
                    wrapped,
                },
                Row {
                    cells: Arc::from([TerminalCell::default(); 2]),
                    wrapped: false,
                },
            ]),
            Cursor {
                row: 0,
                col: 1,
                pending_wrap: true,
                visible: true,
                shape: CursorShape::Beam,
            },
            Limits {
                max_rows: 2,
                max_cols: 2,
                max_cells: 4,
            },
        )
        .unwrap()
    }

    #[test]
    fn dense_binary_sends_the_timeline_once_and_json_keeps_the_poster() {
        use std::time::Duration;
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(5, 8).unwrap();
        terminal.enable_inline_media((12, 24), |_, _| {
            InlineRaster::from_frames(
                1,
                1,
                vec![
                    (vec![255, 0, 0, 255], Duration::from_millis(20)),
                    (vec![0, 0, 255, 255], Duration::from_millis(30)),
                ],
                std::num::NonZeroU32::new(3),
            )
        });
        terminal
            .feed(b"\x1b]1337;File=inline=1;width=1:QQ==\x07")
            .unwrap();
        let displayed = terminal.frame().unwrap();
        let binary = BinaryChannelParts {
            rasters: true,
            ..Default::default()
        };
        let (_, frame) = scratch
            .encode_frame(None, &displayed, "test", DENSE_FRAME_VERSION, binary)
            .unwrap();
        let json: serde_json::Value = serde_json::from_str(frame.as_json()).unwrap();
        assert_eq!(
            json["images"][0]["timeline"],
            serde_json::json!({"durations_ms":[20.0,30.0],"plays":3})
        );
        assert_eq!(frame.into_image_bytes(), [255, 0, 0, 255, 0, 0, 255, 255]);
        let (_, data) = scratch
            .encode(None, &displayed, "test", DENSE_FRAME_VERSION)
            .unwrap();
        let poster: serde_json::Value = serde_json::from_str(&data).unwrap();
        assert!(poster["images"][0].get("timeline").is_none());
        assert_eq!(poster["images"][0]["rgba"], "/wAA/w==");
        terminal.feed(b"\x1b[3;1HX").unwrap();
        let changed = terminal.frame().unwrap();
        let (_, delta) = scratch
            .encode_frame(
                Some(&displayed),
                &changed,
                "test",
                DENSE_FRAME_VERSION,
                binary,
            )
            .unwrap();
        assert_eq!(delta.image_bytes(), 0);
    }

    #[test]
    fn mixed_protocols_keep_poster_and_delta_references_within_the_budget() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(5, 8).unwrap();
        terminal.enable_inline_media((12, 24), |_, _| {
            InlineRaster::new(1024, 1024, vec![255; 4 * 1024 * 1024])
        });
        terminal.enable_inline_graphics((12, 24), |_, _, _| None);
        terminal
            .feed(b"\x1b]1337;File=inline=1;width=1;height=1:QQ==\x07")
            .unwrap();
        let first = terminal.frame().unwrap();
        terminal
            .feed(b"\x1b[3;2H\x1b_Ga=T,i=3,s=1,v=1,c=2,r=1,f=24,C=1;/wAA\x1b\\")
            .unwrap();
        let mixed = terminal.frame().unwrap();
        let binary = BinaryChannelParts {
            rasters: true,
            ..Default::default()
        };
        let (_, clipped) = scratch
            .encode_frame(Some(&first), &mixed, "test", DENSE_FRAME_VERSION, binary)
            .unwrap();
        let metadata: serde_json::Value = serde_json::from_str(clipped.as_json()).unwrap();
        assert_eq!(metadata["kind"], "snapshot");
        assert_eq!(metadata["images"].as_array().unwrap().len(), 1);
        assert_eq!(clipped.image_bytes(), wire::MAX_IMAGE_BYTES);
        assert_eq!(admitted_posters(&mixed).unwrap().len(), 1);
        terminal.feed(b"\x1b[1S").unwrap();
        let scrolled = terminal.frame().unwrap();
        let (_, visible) = scratch
            .encode_frame(Some(&mixed), &scrolled, "test", DENSE_FRAME_VERSION, binary)
            .unwrap();
        assert_eq!(visible.into_image_bytes(), [255, 0, 0, 255]);
    }

    #[test]
    fn v5_deltas_reuse_the_visible_resource_and_v4_omits_rasters() {
        // Encoding assertions own their workspace independently of parallel PTY publishers.
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(5, 8).unwrap();
        terminal.enable_inline_graphics((12, 24), |_, _, _| None);
        let before = terminal.frame().unwrap();
        let command = b"\x1b[3;2H\x1b_Ga=T,i=3,s=1,v=1,c=2,r=1,f=24,C=1;/wAA\x1b\\";
        assert_eq!(terminal.feed(command).unwrap(), b"\x1b_Gi=3;OK\x1b\\");
        let displayed = terminal.frame().unwrap();
        let (_, data) = scratch
            .encode(Some(&before), &displayed, "test", wire::IMAGE_VERSION)
            .unwrap();
        let wire::Update::Delta {
            stamp,
            rows,
            images,
            ..
        } = serde_json::from_str(&data).unwrap()
        else {
            panic!("new image must arrive in its changed row");
        };
        assert_eq!(stamp.version, wire::IMAGE_VERSION);
        assert_eq!(images.len(), 1);
        assert_eq!(rows[0].row.image_slices[0].id, images[0].id);
        assert_eq!(images[0].rgba, "/wAA/w==");
        let (_, binary) = scratch
            .encode_frame(
                Some(&before),
                &displayed,
                "test",
                wire::IMAGE_VERSION,
                BinaryChannelParts {
                    rasters: true,
                    ..BinaryChannelParts::default()
                },
            )
            .unwrap();
        let metadata: serde_json::Value = serde_json::from_str(binary.as_json()).unwrap();
        assert_eq!(metadata["kind"], "delta");
        assert_eq!(metadata["images"][0]["id"], images[0].id.get().to_string());
        assert!(metadata["images"][0].get("rgba").is_none());
        assert_eq!(binary.into_image_bytes(), [255, 0, 0, 255]);
        terminal.feed(b"\x1b[1S").unwrap();
        let moved = terminal.frame().unwrap();
        assert_eq!(
            scratch
                .encode_frame(
                    Some(&displayed),
                    &moved,
                    "test",
                    wire::IMAGE_VERSION,
                    BinaryChannelParts {
                        rasters: true,
                        ..BinaryChannelParts::default()
                    }
                )
                .unwrap()
                .1
                .image_bytes(),
            0,
        );
        let wire::Update::Delta { rows, images, .. } =
            update(Some(&displayed), &moved, "test", wire::IMAGE_VERSION).unwrap()
        else {
            panic!("scroll must move the image in the delta");
        };
        assert!(images.is_empty());
        assert!(rows
            .iter()
            .any(|row| row.index == 1 && row.row.image_slices.len() == 1));
        let wire::Update::Delta {
            moves,
            rows,
            images,
            ..
        } = update(Some(&displayed), &moved, "test", wire::ROW_MOVE_VERSION).unwrap()
        else {
            panic!("the image should move from the acknowledged frame");
        };
        assert!(moves.iter().any(|part| part.to == 1 && part.from == 2));
        assert!(rows.iter().all(|row| row.row.image_slices.is_empty()));
        assert!(images.is_empty());
        let (_, data) = scratch.encode(None, &moved, "test", wire::VERSION).unwrap();
        let text_frame: serde_json::Value = serde_json::from_str(&data).unwrap();
        assert!(text_frame.get("images").is_none());
        assert!(text_frame["rows"][1].get("image_slices").is_none());
    }

    #[test]
    fn v6_scroll_moves_preserve_full_paint_and_leave_legacy_frames_compatible() {
        let mut terminal = jterm_engine::terminal::Terminal::new(6, 12).unwrap();
        terminal.enable_hyperlinks(|_, _| true);
        terminal.enable_underline_colors();
        terminal.enable_grapheme_clusters();
        terminal
            .feed(
                concat!(
                    "A\r\n\x1b]8;;https://example.test/link\x07\x1b[4;58;5;33mBe\u{301}",
                    "\x1b[0m\x1b]8;;\x07\r\nC\r\nD\r\nE\r\nF",
                )
                .as_bytes(),
            )
            .unwrap();
        let before = terminal.frame().unwrap();
        terminal.feed(b"\x1b[S\x1b[6;1Hnew").unwrap();
        let after = terminal.frame().unwrap();
        let snapshot = |frame| update(None, frame, "test", wire::ROW_MOVE_VERSION).unwrap();
        let wire::Update::Snapshot {
            rows: base,
            hyperlinks: base_links,
            ..
        } = snapshot(&before)
        else {
            unreachable!()
        };
        let wire::Update::Snapshot {
            rows: full,
            hyperlinks: full_links,
            ..
        } = snapshot(&after)
        else {
            unreachable!()
        };
        let wire::Update::Delta {
            base_revision,
            rows,
            moves,
            hyperlinks,
            ..
        } = update(Some(&before), &after, "test", wire::ROW_MOVE_VERSION).unwrap()
        else {
            panic!("full-screen scrolling should use a row move")
        };
        assert_eq!(base_revision.get(), before.stamp().revision);
        assert_eq!(
            moves,
            [wire::RowMove {
                from: 1,
                to: 0,
                count: 5
            }]
        );
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].index, 5);
        assert_eq!(&base[1..], &full[..5]);
        assert_eq!(rows[0].row, full[5]);
        assert_eq!(base_links, full_links);
        assert!(hyperlinks.is_empty());

        for version in [wire::VERSION, wire::IMAGE_VERSION] {
            let legacy = update(Some(&before), &after, "test", version).unwrap();
            assert!(matches!(legacy, wire::Update::Snapshot { .. }));
            assert!(serde_json::to_value(legacy).unwrap().get("moves").is_none());
        }
    }

    #[test]
    fn separated_move_runs_and_aliased_sources_replay_to_the_full_frame() {
        let mut rows: Vec<_> = ('a'..='p')
            .map(|character| Row {
                cells: Arc::from([TerminalCell {
                    character,
                    ..TerminalCell::default()
                }]),
                wrapped: false,
            })
            .collect();
        rows[6] = rows[2].clone();
        rows[10] = rows[2].clone();
        rows[10].wrapped = true;
        let updated_rows: Vec<_> = [1, 2, 3, 0, 4, 6, 7, 8, 9, 10, 12, 13, 14, 15, 11, 5]
            .iter()
            .map(|&i| rows[i].clone())
            .collect();
        let frame = |revision, rows: Vec<Row>| {
            CellFrame::new(
                Stamp {
                    epoch: 1,
                    revision,
                    layout: 1,
                    screen: Screen::Primary,
                },
                1,
                rows.into(),
                Cursor {
                    row: 0,
                    col: 0,
                    pending_wrap: false,
                    visible: true,
                    shape: CursorShape::Block,
                },
                Limits {
                    max_rows: 16,
                    max_cols: 1,
                    max_cells: 16,
                },
            )
            .unwrap()
        };
        let base = frame(1, rows);
        let next = frame(2, updated_rows);
        let snapshot = |frame| match update(None, frame, "test", wire::ROW_MOVE_VERSION).unwrap() {
            wire::Update::Snapshot { rows, .. } => rows,
            _ => unreachable!(),
        };
        let wire::Update::Delta { rows, moves, .. } =
            update(Some(&base), &next, "test", wire::ROW_MOVE_VERSION).unwrap()
        else {
            panic!("separated runs should still produce a delta");
        };
        assert!(moves.len() > 2);
        let original = snapshot(&base);
        let mut replayed = original.clone();
        for movement in moves {
            let from = movement.from as usize;
            let to = movement.to as usize;
            let count = movement.count as usize;
            replayed[to..to + count].clone_from_slice(&original[from..from + count]);
        }
        for patch in rows {
            replayed[patch.index as usize] = patch.row;
        }
        assert_eq!(replayed, snapshot(&next));
    }

    #[test]
    fn projected_underline_colors_cover_runs_and_the_gaps_between_them() {
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 8).unwrap();
        terminal.enable_underline_colors();
        terminal
            .feed(b"\x1b[4;58;2;1;2;3mAB\x1b[mCD\x1b[4;58;2;4;5;6mE\x1b[58;2;7;8;9mFG\x1b[m")
            .unwrap();
        let frame = terminal.frame().unwrap();
        let wire::Update::Snapshot { rows, .. } =
            update(None, &frame, "test", wire::VERSION).unwrap()
        else {
            unreachable!();
        };
        let colors: Vec<_> = rows[0]
            .cells
            .iter()
            .map(|cell| cell.underline_color.as_deref())
            .collect();
        assert_eq!(
            colors,
            [
                Some("#010203"),
                Some("#010203"),
                None,
                None,
                Some("#040506"),
                Some("#070809"),
                Some("#070809"),
                None,
            ]
        );
    }

    #[test]
    fn snapshot_and_exact_delta_preserve_the_same_paint_data_at_u64_width() {
        // Encoding assertions own their workspace independently of parallel PTY publishers.
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let revision = 9_007_199_254_740_992;
        let base = sample(revision, Screen::Primary, false);
        let next = sample(revision + 1, Screen::Primary, true);
        let (_, snapshot) = scratch.encode(None, &next, "test", wire::VERSION).unwrap();
        let (_, delta) = scratch
            .encode(Some(&base), &next, "test", wire::VERSION)
            .unwrap();
        let wire::Update::Snapshot { stamp, rows, .. } = serde_json::from_str(&snapshot).unwrap()
        else {
            panic!("expected snapshot");
        };
        assert_eq!(stamp.revision.get(), revision + 1);
        assert_eq!(stamp.layout.get(), u64::MAX);
        assert_eq!(rows[0].cells[0].underline, Some(wire::Underline::Curly));
        assert_eq!(rows[0].cells[0].underline_color, None);
        assert_eq!(rows[0].cells[0].style, 32);
        assert_eq!(rows[0].cells[0].hyperlink_id, None);
        assert_eq!(rows[0].cells[0].width, 2);
        assert_eq!(rows[0].cells[1].width, 0);
        assert!(rows[0].wrapped);
        let wire::Update::Delta {
            stamp: delta_stamp,
            base_revision,
            rows: edits,
            hyperlinks,
            images,
            moves,
        } = serde_json::from_str(&delta).unwrap()
        else {
            panic!("expected partial delta");
        };
        assert_eq!(delta_stamp, stamp);
        assert_eq!(base_revision.get(), revision);
        assert_eq!(edits.len(), 1);
        assert_eq!(edits[0].index, 0);
        assert_eq!(edits[0].row, rows[0]);
        assert!(moves.is_empty());
        assert!(hyperlinks.is_empty());
        assert!(images.is_empty());
        let alternate = sample(revision + 2, Screen::Alternate, false);
        assert!(matches!(
            update(Some(&next), &alternate, "test", wire::VERSION).unwrap(),
            wire::Update::Snapshot { stamp, .. } if stamp.screen == wire::Screen::Alternate
        ));
    }

    #[test]
    fn color_only_engine_change_survives_a_delta_and_explicit_reset() {
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 4).unwrap();
        terminal.enable_underline_colors();
        terminal.feed(b"\x1b[4:2;58:2::1:2:3mX").unwrap();
        let base = terminal.frame().unwrap();
        let wire::Update::Snapshot { rows, .. } =
            update(None, &base, "test", wire::VERSION).unwrap()
        else {
            panic!("expected color snapshot");
        };
        assert_eq!(rows[0].cells[0].underline_color.as_deref(), Some("#010203"));
        terminal.feed(b"\r\x1b[58:5:42mX").unwrap();
        let next = terminal.frame().unwrap();
        assert_eq!(
            base.rows(),
            next.rows(),
            "only the color sidecar should differ"
        );
        let wire::Update::Delta { rows, .. } =
            update(Some(&base), &next, "test", wire::VERSION).unwrap()
        else {
            panic!("expected color-only delta");
        };
        assert_eq!(rows.len(), 1);
        assert_eq!(
            rows[0].row.cells[0].underline_color.as_deref(),
            Some("#00d787")
        );
        terminal.feed(b"\r\x1b[59mX").unwrap();
        let reset = terminal.frame().unwrap();
        let wire::Update::Delta { rows, .. } =
            update(Some(&next), &reset, "test", wire::VERSION).unwrap()
        else {
            panic!("expected color reset delta");
        };
        assert_eq!(rows[0].row.cells[0].underline_color, None);
        assert_eq!(
            rows[0].row.cells[0].underline,
            Some(wire::Underline::Double)
        );
    }

    #[test]
    fn only_links_referenced_by_emitted_rows_enter_the_resource_payload() {
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 8).unwrap();
        terminal.enable_hyperlinks(|_, target| target.starts_with("https://"));
        terminal.feed(b"\x1b]8;;https://first.test\x07A\x1b]8;;\x07\r\n\x1b]8;;https://second.test\x07B\x1b]8;;\x07").unwrap();
        let base = terminal.frame().unwrap();
        let wire::Update::Snapshot {
            stamp,
            rows,
            hyperlinks,
            ..
        } = update(None, &base, "test", wire::VERSION).unwrap()
        else {
            panic!("expected link snapshot");
        };
        assert_eq!(stamp.resource_generation, stamp.epoch);
        assert_eq!(hyperlinks.len(), 2);
        assert_eq!(rows[0].cells[0].hyperlink_id, Some(hyperlinks[0].id));
        assert_eq!(hyperlinks[0].target, "https://first.test");
        assert_eq!(hyperlinks[1].target, "https://second.test");
        terminal
            .feed(b"\x1b[H\x1b]8;;https://second.test\x07A\x1b]8;;\x07")
            .unwrap();
        let next = terminal.frame().unwrap();
        let wire::Update::Delta {
            rows, hyperlinks, ..
        } = update(Some(&base), &next, "test", wire::VERSION).unwrap()
        else {
            panic!("expected link delta");
        };
        assert_eq!(hyperlinks.len(), 1);
        assert_eq!(hyperlinks[0].target, "https://second.test");
        assert_eq!(rows[0].row.cells[0].hyperlink_id, Some(hyperlinks[0].id));
    }

    #[test]
    fn packed_row_uses_a_short_binary_span_when_negotiated() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 120).unwrap();
        terminal.enable_hyperlinks(|_, target| target.starts_with("https://"));
        terminal.feed("A".repeat(100).as_bytes()).unwrap();
        terminal
            .feed(b"\x1b[1;40H\x1b]8;;https://retained.test\x07L\x1b]8;;\x07")
            .unwrap();
        let before = terminal.frame().unwrap();
        terminal.feed(b"\x1b[1;16HXY").unwrap();
        let after = terminal.frame().unwrap();

        let binary = BinaryChannelParts {
            cells: true,
            cell_spans: true,
            ..BinaryChannelParts::default()
        };
        let encode = |base, options| {
            scratch
                .encode_frame(base, &after, "packed-span", DENSE_FRAME_VERSION, options)
                .unwrap()
                .1
        };
        let snapshot = encode(None, binary);
        let snapshot: serde_json::Value = serde_json::from_str(snapshot.as_json()).unwrap();
        assert!(snapshot["rows"][0]["runs"].is_array());

        let delta = encode(Some(&before), binary);
        let patch: serde_json::Value = serde_json::from_str(delta.as_json()).unwrap();
        let row = &patch["rows"][0]["row"];
        assert_eq!(patch["kind"], "delta");
        assert_eq!(patch["rows"][0]["index"], 0);
        assert_eq!(row["cell_span"], serde_json::json!([15, 2]));
        assert_eq!(row["text"], "XY");
        assert!(row["cell_bytes"].is_null());
        assert_eq!(delta.cell_bytes(), 2 * DENSE_CELL_BYTES);
        assert_eq!(patch["hyperlinks"][0]["target"], "https://retained.test");

        let full = encode(
            Some(&before),
            BinaryChannelParts {
                cell_spans: false,
                ..binary
            },
        );
        let full_row: serde_json::Value = serde_json::from_str(full.as_json()).unwrap();
        assert!(full_row["rows"][0]["row"]["runs"].is_array());
        assert_eq!(full.cell_bytes(), 0);
        assert!(delta.as_json().len() + delta.cell_bytes() < full.as_json().len());
    }

    #[test]
    fn binary_dense_delta_spans_preserve_wide_clusters_and_require_opt_in() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 64).unwrap();
        terminal.enable_grapheme_clusters();
        let mut output = String::new();
        for column in 0..64 {
            write!(output, "\x1b[38;2;{column};9;17mX").unwrap();
        }
        output.push_str("\x1b[1;9H\x1b[38;2;8;9;17m中");
        terminal.feed(output.as_bytes()).unwrap();
        let before = terminal.frame().unwrap();
        terminal.feed("\u{0301}".as_bytes()).unwrap();
        let after = terminal.frame().unwrap();
        assert_eq!(before.rows(), after.rows(), "only the wide cluster changed");

        let encode = |base, binary| {
            let (_, frame) = scratch
                .encode_frame(base, &after, "test", DENSE_FRAME_VERSION, binary)
                .unwrap();
            let meta: serde_json::Value = serde_json::from_str(frame.as_json()).unwrap();
            (meta, frame.into_binary_parts().0)
        };
        let options = BinaryChannelParts {
            cell_spans: true,
            cells: true,
            ..BinaryChannelParts::default()
        };
        let (snapshot, snapshot_cells) = encode(None, options);
        assert_eq!(snapshot["kind"], "snapshot");
        assert!(snapshot["rows"][0].get("cell_span").is_none());
        let (delta, cells) = encode(Some(&before), options);
        assert_eq!(delta["kind"], "delta");
        assert_eq!(delta["rows"][0]["index"], 0);
        let row = &delta["rows"][0]["row"];
        assert_eq!(row["columns"], 64);
        assert_eq!(row["cell_span"], serde_json::json!([8, 2]));
        assert_eq!(row["text"], "中\u{0301} ");
        assert_eq!(cells, snapshot_cells[8 * 9..10 * 9]);

        let (unnegotiated, full_row) = encode(
            Some(&before),
            BinaryChannelParts {
                cell_spans: false,
                ..options
            },
        );
        assert!(unnegotiated["rows"][0]["row"].get("cell_span").is_none());
        assert_eq!(full_row, snapshot_cells);
        let (json, no_cells) = encode(
            Some(&before),
            BinaryChannelParts {
                cells: false,
                ..options
            },
        );
        assert!(json["rows"][0]["row"].get("cell_span").is_none());
        assert!(json["rows"][0]["row"]["cell_bytes"].is_string());
        assert!(no_cells.is_empty());
    }

    #[test]
    fn full_height_dense_edits_use_spans_when_they_save_wire_bytes() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let (rows, cols) = (4, 64);
        let mut terminal = jterm_engine::terminal::Terminal::new(rows, cols).unwrap();
        let fill = |glyph| {
            let mut output = String::new();
            for row in 1..=rows {
                write!(output, "\x1b[{row};1H").unwrap();
                for column in 0..cols {
                    write!(output, "\x1b[38;2;{column};9;17m{glyph}").unwrap();
                }
            }
            output
        };
        terminal.feed(fill('X').as_bytes()).unwrap();
        let before = terminal.frame().unwrap();
        let mut update = String::new();
        for row in 1..=rows {
            write!(update, "\x1b[{row};17H\x1b[38;2;16;9;17mY").unwrap();
        }
        terminal.feed(update.as_bytes()).unwrap();
        let after = terminal.frame().unwrap();
        assert_eq!(before.changed_row_indices(&after).unwrap().len(), rows);

        let options = BinaryChannelParts {
            cells: true,
            cell_spans: true,
            ..BinaryChannelParts::default()
        };
        let encode = |base, frame, binary| {
            scratch
                .encode_frame(base, frame, "test", DENSE_FRAME_VERSION, binary)
                .unwrap()
                .1
        };
        let snapshot = encode(None, &after, options);
        let full = encode(
            Some(&before),
            &after,
            BinaryChannelParts {
                cell_spans: false,
                ..options
            },
        );
        assert_eq!(full.as_json(), snapshot.as_json());
        assert_eq!(full.cell_bytes(), rows * cols * DENSE_CELL_BYTES);

        let delta = encode(Some(&before), &after, options);
        let metadata: serde_json::Value = serde_json::from_str(delta.as_json()).unwrap();
        assert_eq!(metadata["kind"], "delta");
        assert_eq!(
            metadata["base_revision"],
            before.stamp().revision.to_string()
        );
        assert_eq!(metadata["rows"].as_array().unwrap().len(), rows);
        for (index, entry) in metadata["rows"].as_array().unwrap().iter().enumerate() {
            assert_eq!(entry["index"], index);
            assert_eq!(entry["row"]["cell_span"], serde_json::json!([16, 1]));
            assert_eq!(entry["row"]["text"], "Y");
        }
        assert_eq!(delta.cell_bytes(), rows * DENSE_CELL_BYTES);
        assert!(
            delta.as_json().len() + delta.cell_bytes() < full.as_json().len() + full.cell_bytes()
        );
        let snapshot_cells = snapshot.into_binary_parts().0;
        let delta_cells = delta.into_binary_parts().0;
        for (row, chunk) in delta_cells
            .as_chunks::<DENSE_CELL_BYTES>()
            .0
            .iter()
            .enumerate()
        {
            let start = (row * cols + 16) * DENSE_CELL_BYTES;
            assert_eq!(chunk, &snapshot_cells[start..start + DENSE_CELL_BYTES]);
        }

        terminal.feed(fill('Z').as_bytes()).unwrap();
        let redraw = terminal.frame().unwrap();
        assert_eq!(after.changed_row_indices(&redraw).unwrap().len(), rows);
        let output = encode(Some(&after), &redraw, options);
        let cold = encode(None, &redraw, options);
        assert_eq!(output.as_json(), cold.as_json());
        assert_eq!(output.into_binary_parts(), cold.into_binary_parts());
    }

    #[test]
    fn full_height_delta_retains_an_acknowledged_inline_raster() {
        let budget = Arc::new(RetainedBytesBudget::new(JSON_WORKSPACE_BYTES));
        let scratch = FrameScratch::reserve_from(&budget).unwrap();
        let mut terminal = jterm_engine::terminal::Terminal::new(4, 24).unwrap();
        terminal.enable_inline_graphics((12, 24), |_, _, _| None);
        let pixels = STANDARD.encode(vec![0x81; 32 * 32 * 3]);
        let command = format!("\x1b[1;20H\x1b_Ga=T,i=3,f=24,s=32,v=32,c=2,r=2,C=1;{pixels}\x1b\\");
        assert_eq!(
            terminal.feed(command.as_bytes()).unwrap(),
            b"\x1b_Gi=3;OK\x1b\\"
        );
        let before = terminal.frame().unwrap();
        terminal
            .feed(b"\x1b[1;1HX\x1b[2;1HX\x1b[3;1HX\x1b[4;1HX")
            .unwrap();
        let after = terminal.frame().unwrap();
        assert_eq!(before.changed_row_indices(&after).unwrap().len(), 4);

        let options = BinaryChannelParts {
            cells: true,
            rasters: true,
            cell_spans: true,
        };
        let encode = |base| {
            scratch
                .encode_frame(base, &after, "test", DENSE_FRAME_VERSION, options)
                .unwrap()
                .1
        };
        let snapshot = encode(None);
        assert_eq!(snapshot.image_bytes(), 32 * 32 * 4);
        let delta = encode(Some(&before));
        assert_eq!(delta.image_bytes(), 0);
        assert_eq!(
            delta.cell_bytes(),
            0,
            "text rows fit in their packed palette"
        );
        let complete: serde_json::Value = serde_json::from_str(snapshot.as_json()).unwrap();
        let metadata: serde_json::Value = serde_json::from_str(delta.as_json()).unwrap();
        assert_eq!(metadata["kind"], "delta");
        assert!(metadata.get("images").is_none());
        assert_eq!(
            metadata["rows"][0]["row"]["image_slices"][0]["id"],
            complete["images"][0]["id"]
        );
        for (index, entry) in metadata["rows"].as_array().unwrap().iter().enumerate() {
            assert_eq!(entry["row"], complete["rows"][index]);
        }
    }

    #[test]
    fn combining_only_delta_and_a_wide_joined_cluster_survive_encoding() {
        let mut terminal = jterm_engine::terminal::Terminal::new(2, 8).unwrap();
        terminal.enable_grapheme_clusters();
        terminal.feed(b"e").unwrap();
        let base = terminal.frame().unwrap();
        terminal.feed("\u{0301}".as_bytes()).unwrap();
        let composed = terminal.frame().unwrap();
        assert_eq!(base.rows(), composed.rows());
        let wire::Update::Delta { rows, .. } =
            update(Some(&base), &composed, "test", wire::VERSION).unwrap()
        else {
            panic!("expected cluster-only delta");
        };
        assert_eq!(rows[0].row.cells[0].text, "e\u{0301}");
        for chunk in ["👩", "\u{200d}", "💻"] {
            terminal.feed(chunk.as_bytes()).unwrap();
        }
        let frame = terminal.frame().unwrap();
        let wire::Update::Snapshot { rows, .. } =
            update(None, &frame, "test", wire::VERSION).unwrap()
        else {
            panic!("expected full cluster frame");
        };
        assert_eq!(rows[0].cells[1].text, "👩‍💻");
        assert_eq!(rows[0].cells[1].width, 2);
        assert_eq!(rows[0].cells[2].width, 0);
    }
}
