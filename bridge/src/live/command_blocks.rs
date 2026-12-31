mod failed_capture;
pub use failed_capture::{FailedCommandCapture, MAX_FAILED_COMMAND_REVIEW_BYTES};

use super::{is_command_failure, LiveBridge};
use crate::{protocol_v4::Counter, semantic::Attachment};
use jterm_engine::{
    command_blocks::{CommandBlock, CommandOutputSource, OutputUnavailable, MAX_OUTPUT_BYTES},
    shell_markers,
};
use jterm_protocol::finished_output::OutputAnnotations;
use sha2::{Digest, Sha256};
use std::{
    borrow::Cow,
    collections::{BTreeMap, BTreeSet, VecDeque},
    ops::Range,
    time::Instant,
};

const MAX_BLOCKS: usize = 64;
const CHECKPOINT_BLOCKS: usize = 8;
const MAX_CACHED_BYTES: usize = 1024 * 1024;
const MAX_BATCH_BYTES: usize = 8 * shell_markers::MAX_OSC133_COMMAND_BYTES + 7;

#[derive(serde::Serialize)]
pub struct CommandBlockSnapshot {
    owner: Attachment,
    enabled: bool,
    blocks: Vec<RetainedBlock>,
    bookmarked: Vec<String>,
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    durations_ms: BTreeMap<String, u32>,
    can_undo_clear: bool,
    visibility_revision: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    restored: Vec<String>,
}

/// Display-only delta. Consumers of commands (copy, review, persistence)
/// continue to request a complete authoritative snapshot. Omitted records
/// are reusable only for the exact sequence and revision sent on this read.
#[derive(serde::Serialize)]
pub struct CommandBlockRefresh {
    #[serde(flatten)]
    changes: CommandBlockSnapshot,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    reused: Vec<String>,
}

pub struct CommandHistoryMetadata {
    pub sequence: u64,
    pub command: String,
    pub cwd: Option<String>,
    pub exit: i32,
}

pub struct CommandActivity {
    pub alternate_screen: bool,
    pub prompt: Option<Counter>,
    pub running: bool,
    pub newest_completed: Option<Counter>,
    pub newest_exit: Option<i32>,
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct RetainedBlock {
    pub sequence: String,
    pub execution_id: String,
    pub shell_session: Option<String>,
    pub shell_sequence: Option<String>,
    pub command: String,
    pub cwd: Option<String>,
    pub exit: Option<i32>,
    pub provenance: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_source: Option<RetainedOutputSource>,
    output: Output,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    output_annotations: Option<OutputAnnotations>,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub revision: String,
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
pub struct RetainedOutputSource {
    #[serde(flatten, skip_serializing_if = "Option::is_none")]
    pub identity: Option<OutputSourceIdentity>,
    pub byte_start: String,
    pub byte_end: String,
    pub start_event: String,
    pub end_event: String,
    pub start_size: (usize, usize),
    pub end_size: (usize, usize),
    pub resized: bool,
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
pub struct OutputSourceIdentity {
    pub stream_id: String,
    pub execution_id: String,
}

impl OutputSourceIdentity {
    fn new(stream: &str, sequence: u64) -> Self {
        let mut identity = Sha256::new();
        identity.update(b"aether.command-output-source.v1\0");
        identity.update(stream.as_bytes());
        identity.update(sequence.to_be_bytes());
        Self {
            stream_id: stream.to_owned(),
            execution_id: format!("{:x}", identity.finalize()),
        }
    }
}

impl From<&CommandOutputSource> for RetainedOutputSource {
    fn from(source: &CommandOutputSource) -> Self {
        Self {
            identity: None,
            byte_start: source.bytes.start.to_string(),
            byte_end: source.bytes.end.to_string(),
            start_event: source.start_event.to_string(),
            end_event: source.end_event.to_string(),
            start_size: source.start_size,
            end_size: source.end_size,
            resized: source.resized,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct BlockSelection {
    pub sequence: String,
    pub revision: String,
}

pub enum CompletedEdit<'a> {
    Clear,
    Remove(&'a [BlockSelection]),
    Undo,
}

/// Immutable exact review text. Native baseline insertion is deliberately the
/// first command only until the runtime can preserve LF in bracketed paste.
pub struct CommandBatch {
    pub records: Vec<BlockSelection>,
    pub commands: Vec<String>,
    pub text: String,
    pub prompt: Option<Counter>,
    pub input_revision: Option<u64>,
    pub refusal: Option<String>,
}
impl CommandBatch {
    pub fn insert_mode(&self) -> &'static str {
        if self.records.len() == 1 {
            "full"
        } else {
            "first"
        }
    }
}

fn command_batch_payload(
    snapshot: CommandBlockSnapshot,
    selected: &[BlockSelection],
) -> Result<(Vec<BlockSelection>, Vec<String>, String), String> {
    let records = snapshot.select_records(selected)?;
    if records.iter().any(|record| {
        record.command.trim().is_empty()
            || record.provenance != "shell_reported"
            || record.execution_id.is_empty()
    }) {
        return Err("Choose real completed command records, not background output.".into());
    }
    let commands = records
        .iter()
        .map(|record| record.command.clone())
        .collect::<Vec<_>>();
    if commands
        .iter()
        .any(|command| command.len() > shell_markers::MAX_OSC133_COMMAND_BYTES)
    {
        return Err("A selected command exceeds the review byte limit.".into());
    }
    let text = commands.join("\n");
    if text.len() > MAX_BATCH_BYTES {
        return Err("Selected commands exceed the batch review byte limit.".into());
    }
    let choices = records
        .iter()
        .map(|record| BlockSelection {
            sequence: record.sequence.clone(),
            revision: record.revision.clone(),
        })
        .collect();
    Ok((choices, commands, text))
}

fn ambiguous_editor_text(text: &str) -> bool {
    text.chars()
        .any(|ch| ch.is_control() || crate::terminal_transport::clipboard::is_spoofing(ch))
}

impl BlockSelection {
    fn matches(&self, block: &RetainedBlock) -> bool {
        self.sequence == block.sequence && self.revision == block.revision
    }
}

#[derive(Clone, serde::Deserialize, serde::Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
enum Output {
    Text {
        text: String,
        // Omit this on complete captures to preserve existing checkpoint digests.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        truncated: bool,
        // A saved record has no live style provenance. Keep this out of
        // both the wire schema and the stable checkpoint digest.
        #[serde(skip)]
        live_hidden: Option<Box<[Range<usize>]>>,
    },
    ScreenOperation,
    ByteLimit,
}

fn has_concealed_output(record: &CommandBlock) -> bool {
    record
        .output_annotations
        .as_ref()
        .is_some_and(|annotations| {
            annotations
                .spans
                .iter()
                .any(|span| span.style.flags.concealed())
        })
}

impl Output {
    fn project(record: &CommandBlock) -> (Self, Option<OutputAnnotations>) {
        let source = match &record.output {
            Ok(text) => text,
            Err(OutputUnavailable::ScreenOperation) => return (Self::ScreenOperation, None),
            Err(OutputUnavailable::ByteLimit) => return (Self::ByteLimit, None),
        };
        let mut hidden = Vec::new();
        let annotations = record.output_annotations.as_ref();
        let (text, styles) =
            if let Some(annotations) = annotations.filter(|_| has_concealed_output(record)) {
                // The wire's text styles cannot express SGR 8. Mask those bytes
                // before serializing, searching or retaining the command. Keep
                // the offsets of subsequent visible UTF-8 text and links exact.
                if !annotations.valid_for(source) {
                    return (Self::ScreenOperation, None);
                }
                let mut bytes = source.as_bytes().to_vec();
                let mut visible = annotations.clone();
                visible.spans.retain(|span| {
                    if !span.style.flags.concealed() {
                        return true;
                    }
                    let range = span.bytes.clone();
                    bytes[range.clone()].fill(b' ');
                    hidden.push(range);
                    false
                });
                visible.links.retain(|link| {
                    let next = hidden.partition_point(|range| range.end <= link.bytes.start);
                    hidden
                        .get(next)
                        .is_none_or(|range| range.start >= link.bytes.end)
                });
                let text = String::from_utf8(bytes).expect("masked whole UTF-8 ranges");
                let styles = OutputAnnotations::new(&text, &visible);
                (text, styles)
            } else {
                let styles = annotations.and_then(|styles| OutputAnnotations::new(source, styles));
                (source.clone(), styles)
            };
        let output = Self::Text {
            text,
            truncated: record.output_omitted_bytes != 0,
            live_hidden: Some(hidden.into_boxed_slice()),
        };
        (output, styles)
    }
}

impl From<&CommandBlock> for RetainedBlock {
    fn from(record: &CommandBlock) -> Self {
        Self::project(record, record.sequence, None)
    }
}

impl RetainedBlock {
    fn project(record: &CommandBlock, sequence: u64, stream: Option<&str>) -> Self {
        Self::project_sized(record, sequence, stream).0
    }

    fn project_sized(record: &CommandBlock, sequence: u64, stream: Option<&str>) -> (Self, usize) {
        let (output, output_annotations) = Output::project(record);
        let output_source = record.output_source.as_ref().map(|source| {
            let mut source = RetainedOutputSource::from(source);
            source.identity =
                stream.map(|stream| OutputSourceIdentity::new(stream, record.sequence));
            source
        });
        let mut block = Self {
            sequence: sequence.to_string(),
            execution_id: record.execution_id.clone(),
            shell_session: record.shell_session.clone(),
            shell_sequence: record.shell_sequence.map(|sequence| sequence.to_string()),
            command: record.command.clone(),
            cwd: record.cwd.clone(),
            exit: record.outcome.reported_exit_code(),
            provenance: record.provenance.schema_name().to_owned(),
            output_source,
            output,
            output_annotations,
            revision: String::new(),
        };
        // Include every retained field, including capture availability.
        // The empty revision is omitted from this stable wire projection.
        let (revision, bytes) = block.digest_and_size();
        let wire_bytes = bytes + r#","revision":"""#.len() + revision.len();
        // The live-only ranges do not enter the wire digest. Charge their
        // allocation to the cache as well, even for many tiny hidden spans.
        let extra = match &block.output {
            Output::Text {
                live_hidden: Some(ranges),
                ..
            } => std::mem::size_of_val(&**ranges),
            _ => 0,
        };
        block.revision = revision;
        (block, wire_bytes + extra)
    }

    fn digest_without_revision(&self) -> String {
        self.digest_and_size().0
    }

    fn digest_and_size(&self) -> (String, usize) {
        debug_assert!(self.revision.is_empty());
        let wire = serde_json::to_vec(self).expect("command block projection is JSON");
        (format!("{:x}", Sha256::digest(&wire)), wire.len())
    }

    fn valid_revision(&self) -> bool {
        let mut record = self.clone();
        let revision = std::mem::take(&mut record.revision);
        revision == record.digest_without_revision()
    }

    pub fn captured_output(&self) -> Option<&str> {
        match &self.output {
            Output::Text { text, .. } => Some(text),
            Output::ScreenOperation | Output::ByteLimit => None,
        }
    }

    /// Only complete live captures retain enough information to tell
    /// literal whitespace from concealed bytes in a Quick Select row.
    pub fn selectable_output(&self) -> Option<(&str, &[Range<usize>])> {
        match &self.output {
            Output::Text {
                text,
                truncated: false,
                live_hidden: Some(hidden),
            } => Some((text, hidden)),
            _ => None,
        }
    }

    pub fn output_truncated(&self) -> bool {
        matches!(
            self.output,
            Output::Text {
                truncated: true,
                ..
            }
        )
    }

    pub fn unavailable_output_reason(&self) -> Option<&'static str> {
        match self.output {
            Output::Text { .. } => None,
            Output::ScreenOperation => Some("Output used live screen operations."),
            Output::ByteLimit => Some("Output exceeded the capture limit."),
        }
    }
}

fn canonical_number(value: &str) -> Option<u64> {
    value
        .parse::<u64>()
        .ok()
        .filter(|number| number.to_string() == value)
}

fn lowercase_hex(value: &str, length: usize) -> bool {
    value.len() == length
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

/// Immutable Aether records and the next sequence visible in a restored pane.
#[derive(serde::Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields)]
pub struct CompletedPaneHistory {
    next_sequence: u64,
    records: Vec<RetainedBlock>,
    #[serde(default, skip_serializing_if = "is_zero")]
    visibility_revision: u64,
}
fn is_zero(value: &u64) -> bool {
    *value == 0
}

impl CompletedPaneHistory {
    pub fn visibility_revision(&self) -> u64 {
        self.visibility_revision
    }
    pub fn cursor(&self) -> u64 {
        self.next_sequence.saturating_sub(1)
    }

    /// Make room in a size-limited checkpoint without changing a revision or
    /// advancing the cursor. Records are ordered from newest to oldest.
    pub fn remove_oldest(&mut self) -> bool {
        self.records.len() > 1 && self.records.pop().is_some()
    }

    pub fn has_output_annotations(&self) -> bool {
        self.records
            .iter()
            .any(|record| record.output_annotations.is_some())
    }

    pub fn validate(&self) -> Result<(), String> {
        let mut previous = self.next_sequence;
        let mut executions = std::collections::HashSet::new();
        if previous == 0
            || self.records.len() > CHECKPOINT_BLOCKS
            || self.visibility_revision == u64::MAX
        {
            return Err("Invalid completed command history.".into());
        }
        for block in &self.records {
            let sequence = canonical_number(&block.sequence)
                .filter(|&sequence| sequence > 0 && sequence < previous);
            let identity = block
                .output_source
                .as_ref()
                .filter(|source| source.valid())
                .and_then(|source| source.identity.as_ref());
            let valid = sequence.is_some()
                && identity.is_some_and(|identity| executions.insert(&identity.execution_id))
                && block.valid_checkpoint_fields();
            if !valid {
                return Err("Invalid completed command history record.".into());
            }
            previous = sequence.unwrap();
        }
        Ok(())
    }
}

impl RetainedOutputSource {
    fn valid(&self) -> bool {
        let range = canonical_number(&self.byte_start).zip(canonical_number(&self.byte_end));
        let events = canonical_number(&self.start_event).zip(canonical_number(&self.end_event));
        let size = |(cols, rows): (usize, usize)| {
            cols > 0 && rows > 0 && cols <= usize::from(u16::MAX) && rows <= usize::from(u16::MAX)
        };
        range.is_some_and(|(start, end)| start <= end)
            && events.is_some_and(|(start, end)| start > 0 && start < end)
            && size(self.start_size)
            && size(self.end_size)
            && (self.resized || self.start_size == self.end_size)
            && self.identity.as_ref().is_some_and(|identity| {
                lowercase_hex(&identity.stream_id, 32) && lowercase_hex(&identity.execution_id, 64)
            })
    }
}

impl RetainedBlock {
    fn valid_checkpoint_fields(&self) -> bool {
        let invisible = |character: char| character.is_whitespace() && character != ' ';
        !self.execution_id.is_empty()
            && self.execution_id.len() <= shell_markers::MAX_OSC133_ID_BYTES
            && !self.execution_id.chars().any(char::is_control)
            && !self.command.trim().is_empty()
            && shell_markers::valid_command(
                &self.command,
                shell_markers::MAX_OSC133_COMMAND_BYTES,
                invisible,
            )
            && self
                .cwd
                .as_deref()
                .is_none_or(|cwd| shell_markers::valid_cwd(cwd, invisible))
            && self
                .shell_session
                .as_deref()
                .is_none_or(shell_markers::is_valid_jsh_session_id)
            && self
                .shell_sequence
                .as_deref()
                .is_none_or(|value| canonical_number(value).is_some())
            && self.provenance == "shell_reported"
            && self.captured_output().is_none_or(|text| {
                text.len() <= MAX_OUTPUT_BYTES
                    && !text.chars().any(|character| {
                        character.is_control() && !matches!(character, '\n' | '\t')
                    })
            })
            && self.output_annotations.as_ref().is_none_or(|annotations| {
                !self.output_truncated()
                    && self
                        .captured_output()
                        .is_some_and(|text| annotations.clone().restore(text).is_some())
            })
            && self.valid_revision()
    }
}

#[derive(Clone, Default)]
pub(super) struct CompletedVisibility {
    revision: u64,
    hidden_through: u64,
    hidden: BTreeSet<u64>,
    recovered: Vec<RetainedBlock>,
    undo: Option<ClearUndo>,
}
#[derive(Clone)]
struct ClearUndo {
    hidden_through: u64,
    hidden: BTreeSet<u64>,
    records: Vec<RetainedBlock>,
}

#[derive(Default)]
pub(super) struct RestoredCommands {
    pane: Option<String>,
    offset: u64,
    records: Vec<RetainedBlock>,
}

// jterm_engine owns the most recent eight marker captures. Keep an additional
// bounded window per *local* PTY, projecting each immutable completion once.
// Neither the execution journal nor persisted checkpoints inherit this limit.
#[derive(Default)]
pub(super) struct RecentCommands {
    records: VecDeque<CachedCommand>,
    bytes: usize,
    newest: u64,
    started: Option<Instant>,
}

struct CachedCommand {
    sequence: u64,
    block: RetainedBlock,
    bytes: usize,
    duration_ms: Option<u32>,
}

impl RecentCommands {
    fn observe(
        &mut self,
        blocks: &VecDeque<CommandBlock>,
        running: bool,
        stream: &str,
        offset: u64,
        now: Instant,
    ) {
        let latest = blocks.back().map_or(0, |block| block.sequence);
        if latest > self.newest {
            let since = self.newest;
            for record in blocks.iter().filter(|block| block.sequence > since) {
                let Some(sequence) = offset.checked_add(record.sequence) else {
                    break;
                };
                // Duration is a local monotonic observation. Do not assign a
                // skipped command's timer to a later completion or trust OSC time.
                let duration_ms = self
                    .started
                    .take()
                    .filter(|_| since.checked_add(1) == Some(record.sequence))
                    .and_then(|start| {
                        u32::try_from(now.saturating_duration_since(start).as_millis()).ok()
                    });
                let (block, bytes) = RetainedBlock::project_sized(record, sequence, Some(stream));
                self.bytes += bytes;
                self.records.push_back(CachedCommand {
                    sequence,
                    block,
                    bytes,
                    duration_ms,
                });
                while self.records.len() > MAX_BLOCKS || self.bytes > MAX_CACHED_BYTES {
                    self.bytes -= self.records.pop_front().unwrap().bytes;
                }
            }
            self.newest = latest;
        }
        if running {
            self.started.get_or_insert(now);
        } else {
            self.started = None;
        }
    }
}

impl CommandBlockSnapshot {
    pub fn retained_blocks(&self) -> &[RetainedBlock] {
        &self.blocks
    }

    pub fn bookmarked(&self, sequence: &str) -> bool {
        self.bookmarked.iter().any(|entry| entry == sequence)
    }

    pub fn duration_ms(&self, sequence: &str) -> Option<u32> {
        self.durations_ms.get(sequence).copied()
    }

    /// Project exactly the selected revisions, oldest first, from one attachment.
    pub fn select_records(
        mut self,
        selected: &[BlockSelection],
    ) -> Result<Vec<RetainedBlock>, String> {
        if selected.is_empty() || selected.len() > MAX_BLOCKS {
            return Err("Choose at least one retained command.".into());
        }
        self.blocks
            .retain(|record| selected.iter().any(|choice| choice.matches(record)));
        if self.blocks.len() != selected.len() {
            return Err("A selected command revision is duplicated or no longer retained. Review the selection.".into());
        }
        self.blocks.reverse();
        Ok(self.blocks)
    }

    /// Take two exact complete records from one already-validated attachment.
    pub fn select_pair(
        self,
        before: &BlockSelection,
        after: &BlockSelection,
    ) -> Result<(RetainedBlock, RetainedBlock), String> {
        if before.sequence == after.sequence {
            return Err("Choose two different completed commands.".into());
        }
        let mut blocks = self.blocks;
        let mut select = |choice: &BlockSelection| {
            let index = blocks
                .iter()
                .position(|record| choice.matches(record))
                .ok_or(
                    "A selected command revision is no longer retained. Refresh the command list.",
                )?;
            let record = blocks.swap_remove(index);
            record
                .captured_output()
                .ok_or("A selected command has no retained plain output.")?;
            Ok::<_, String>(record)
        };
        Ok((select(before)?, select(after)?))
    }
}

impl LiveBridge {
    pub(super) fn retain_completions(&mut self) {
        let (Some(stream), Some(session)) =
            (self.command_source_stream.as_deref(), self.session.as_ref())
        else {
            return;
        };
        let terminal = session.terminal();
        if let Some(blocks) = terminal.completed_command_blocks() {
            self.recent_commands.observe(
                blocks,
                terminal.command_running(),
                stream,
                self.restored_commands.offset,
                Instant::now(),
            );
        }
    }

    pub fn restore_completed_pane(
        &mut self,
        epoch: u32,
        pane: String,
        history: Option<CompletedPaneHistory>,
    ) -> Result<(), String> {
        self.check(epoch)?;
        let live = self
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .completed_command_blocks();
        if !self.local_desktop
            || live.is_none_or(|records| !records.is_empty())
            || self.restored_commands.pane.is_some()
        {
            return Err("Completed history requires a fresh integrated local shell.".into());
        }
        let (offset, records, revision) = match history {
            Some(history) => {
                history.validate()?;
                (
                    history.cursor(),
                    history.records,
                    history.visibility_revision,
                )
            }
            None => (0, Vec::new(), 0),
        };
        self.completed_visibility = CompletedVisibility {
            revision,
            ..Default::default()
        };
        self.restored_commands = RestoredCommands {
            pane: Some(pane),
            offset,
            records,
        };
        Ok(())
    }

    pub fn completed_pane_id(&self) -> Option<&str> {
        self.restored_commands.pane.as_deref()
    }

    pub fn completed_pane_cursor(&self, epoch: u32) -> Result<Option<Counter>, String> {
        self.check(epoch)?;
        let live = self
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .completed_command_blocks();
        let live = live
            .and_then(|records| records.back())
            .map_or(0, |record| record.sequence);
        Ok(live
            .checked_add(self.restored_commands.offset)
            .and_then(Counter::new))
    }

    pub fn completed_pane_history(&self, epoch: u32) -> Result<CompletedPaneHistory, String> {
        let next_sequence = self
            .completed_pane_cursor(epoch)?
            .map_or(0, Counter::get)
            .checked_add(1)
            .ok_or("Completed history sequence exhausted.")?;
        let records = self
            .command_snapshot(epoch, CHECKPOINT_BLOCKS)?
            .blocks
            .into_iter()
            .filter(|block| {
                block
                    .output_source
                    .as_ref()
                    .is_some_and(|source| source.identity.is_some())
            })
            .collect();
        let history = CompletedPaneHistory {
            next_sequence,
            records,
            visibility_revision: self.completed_visibility.revision,
        };
        history.validate()?;
        Ok(history)
    }

    /// A UI hint only. No command text crosses the status channel and no
    /// terminal output is interpreted as a request to access the filesystem.
    pub fn offer_git_review(&self) -> bool {
        let Some(block) = self
            .session
            .as_ref()
            .and_then(|s| s.terminal().completed_command_blocks())
            .and_then(|records| records.back())
        else {
            return false;
        };
        let Some(sequence) = self.restored_commands.offset.checked_add(block.sequence) else {
            return false;
        };
        sequence > self.completed_visibility.hidden_through
            && !self.completed_visibility.hidden.contains(&sequence)
            && block.outcome.reported_exit_code() == Some(0)
            && block.command.len() <= 80
            && matches!(
                block.command.trim(),
                "git diff" | "git diff ." | "git diff --"
            )
            // A pager may redraw the screen even for zero changes. That
            // output isn't a reliable empty patch. Only offer a fresh review.
            && !matches!(&block.output, Ok(output) if !output.trim().is_empty())
    }

    pub fn command_activity(&self, epoch: u32) -> Result<CommandActivity, String> {
        self.check(epoch)?;
        let terminal = self
            .session
            .as_ref()
            .expect("validated local PTY")
            .terminal();
        let latest = terminal
            .completed_command_blocks()
            .and_then(|blocks| blocks.back());
        Ok(CommandActivity {
            alternate_screen: terminal.alternate_screen_active(),
            prompt: terminal.command_prompt_generation().and_then(Counter::new),
            running: terminal.command_running(),
            newest_completed: latest.and_then(|block| Counter::new(block.sequence)),
            newest_exit: latest.and_then(|block| block.outcome.reported_exit_code()),
        })
    }

    /// Select a live failed revision while binding its review to the current prompt.
    pub fn correction_block(
        &self,
        epoch: u32,
        selection: &BlockSelection,
    ) -> Result<(RetainedBlock, Counter), String> {
        let activity = self.command_activity(epoch)?;
        let prompt = activity
            .prompt
            .filter(|_| !activity.running && !activity.alternate_screen)
            .ok_or("Wait for the integrated shell prompt before reviewing a correction.")?;
        let snapshot = self.command_blocks(epoch)?;
        let block = snapshot
            .blocks
            .into_iter()
            .find(|block| {
                selection.matches(block)
                    && !snapshot.restored.contains(&block.sequence)
                    && block.provenance == "shell_reported"
                    && block.exit.is_some_and(is_command_failure)
            })
            .ok_or(
                "The selected live failed command revision has expired. Refresh the commands.",
            )?;
        Ok((block, prompt))
    }

    /// Metadata from newly observed live completions only. Restored cards are
    /// stored separately and never enter the default command-history index.
    pub fn command_history_completions(
        &self,
        epoch: u32,
        after: u64,
    ) -> Result<Vec<CommandHistoryMetadata>, String> {
        self.check(epoch)?;
        let Some(blocks) = self
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .completed_command_blocks()
        else {
            return Ok(Vec::new());
        };
        if blocks.back().is_none_or(|block| block.sequence <= after) {
            return Ok(Vec::new());
        }
        Ok(blocks
            .iter()
            .filter(|block| {
                block.sequence > after
                    && block.provenance
                        == jterm_engine::block_contract::CompletionProvenance::ShellReported
            })
            .filter_map(|block| {
                block
                    .outcome
                    .reported_exit_code()
                    .map(|exit| CommandHistoryMetadata {
                        sequence: block.sequence,
                        command: block.command.clone(),
                        cwd: block.cwd.clone(),
                        exit,
                    })
            })
            .collect())
    }

    /// Copy a single exact live shell completion for a host notification.
    pub fn notification_completion(
        &self,
        epoch: u32,
        sequence: u64,
    ) -> Result<Option<(String, i32)>, String> {
        self.check(epoch)?;
        let completed = self
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .completed_command_blocks();
        Ok(completed
            .and_then(|blocks| blocks.back())
            .filter(|block| {
                block.sequence == sequence
                    && block.provenance
                        == jterm_engine::block_contract::CompletionProvenance::ShellReported
            })
            .and_then(|block| {
                block
                    .outcome
                    .reported_exit_code()
                    .map(|exit| (block.command.clone(), exit))
            }))
    }

    /// The caller holds the attachment's writable input lease. Advance PTY
    /// state before checking the displayed prompt and its foreground group.
    pub fn submit_prompt_enter(&mut self, epoch: u32, prompt: Counter) -> Result<bool, String> {
        if !self.prompt_accepts_input(epoch, prompt)? {
            return Ok(false);
        }
        self.key(epoch, "Enter", false, false, false)?;
        // Keep an accepted action spent even if its receipt is lost or the
        // shell's keyboard encoding does not contain a literal carriage return.
        self.submitted_chat_prompt = Some(prompt);
        Ok(true)
    }

    pub(super) fn note_command_batch_input(&mut self, touched: bool) {
        if !touched {
            return;
        }
        self.command_batch_edits = self
            .command_batch_edits
            .and_then(|value| value.checked_add(1));
        if let Some(prompt) = self
            .session
            .as_ref()
            .and_then(|session| session.terminal().command_prompt_generation())
        {
            self.command_batch_dirty_prompt = Some(prompt);
        }
    }
    fn command_batch_records(
        &self,
        epoch: u32,
        selected: &[BlockSelection],
    ) -> Result<(Vec<BlockSelection>, Vec<String>, String), String> {
        command_batch_payload(self.command_blocks(epoch)?, selected)
    }

    fn command_batch_refusal(
        &mut self,
        epoch: u32,
        prompt: Option<Counter>,
        first: &str,
    ) -> Result<Option<String>, String> {
        if ambiguous_editor_text(first) {
            return Ok(Some("The first reviewed command is multiline or contains editor-ambiguous text. Copy the reviewed batch instead.".into()));
        }
        let Some(prompt) = prompt else {
            return Ok(Some(
                "Wait for an acknowledged integrated shell prompt, then reopen the review.".into(),
            ));
        };
        self.editable_prompt_refusal(epoch, prompt)
    }

    fn editable_prompt_refusal(
        &mut self,
        epoch: u32,
        prompt: Counter,
    ) -> Result<Option<String>, String> {
        let owner = self.attachment(epoch)?;
        if self.validate_logical_input(&owner).is_err()
            || !self.prompt_accepts_input(epoch, prompt)?
        {
            return Ok(Some(
                "The original writable shell prompt is no longer ready. Reopen the review.".into(),
            ));
        }
        if self.command_batch_edits.is_none()
            || self.command_batch_dirty_prompt == Some(prompt.get())
        {
            return Ok(Some(
                "The shell prompt has received input. Start a fresh prompt (for example Ctrl+C), then reopen the review."
                    .into(),
            ));
        }
        if !self
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .bracketed_paste_active()
        {
            return Ok(Some(
                "The shell prompt must support bracketed paste for editable insertion.".into(),
            ));
        }
        Ok(None)
    }

    fn refresh_prompt_input(&mut self, epoch: u32) -> Result<(), String> {
        self.check(epoch)?;
        if self.flight.is_some() {
            self.pump_attached_io(epoch)?;
        } else {
            self.pump_unpublished()?;
        }
        Ok(())
    }

    /// Only the integrated desktop launcher binds this native PTY identity.
    /// Neither a shell marker nor restored command history can supply it.
    pub fn agent_prompt(&mut self, owner: &Attachment) -> Result<(Counter, u64), String> {
        let epoch = self.validate_logical_input(owner)?;
        if !self.local_desktop || self.journal_session_id.as_deref() != Some(self.id.as_str()) {
            return Err("Choose a local integrated jsh terminal to insert a proposal.".into());
        }
        if !self.has_acknowledged_frame() {
            return Err("Wait for the local jsh prompt to be displayed.".into());
        }
        self.refresh_prompt_input(epoch)?;
        let prompt = self
            .command_activity(epoch)?
            .prompt
            .ok_or("Wait for an idle jsh prompt.")?;
        if let Some(reason) = self.editable_prompt_refusal(epoch, prompt)? {
            return Err(reason);
        }
        let revision = self
            .command_batch_edits
            .ok_or("The input revision is unavailable.")?;
        Ok((prompt, revision))
    }

    /// One reviewed line, delivered as an editable paste. The user submits it.
    pub fn insert_agent_command(
        &mut self,
        owner: &Attachment,
        prompt: Counter,
        input_revision: u64,
        command: &str,
    ) -> Result<(), String> {
        self.check_reviewed_line(owner, prompt, input_revision, command)?;
        self.insert_prompt_workflow(owner.epoch, prompt, command)
    }

    fn check_reviewed_line(
        &mut self,
        owner: &Attachment,
        prompt: Counter,
        input_revision: u64,
        command: &str,
    ) -> Result<(), String> {
        if command.len() > shell_markers::MAX_OSC133_COMMAND_BYTES
            || command.trim().is_empty()
            || ambiguous_editor_text(command)
        {
            return Err("Use a single visible command line of at most 16 KiB.".into());
        }
        if self.agent_prompt(owner)? != (prompt, input_revision) {
            return Err("The original prompt or input changed. Review the proposal again.".into());
        }
        Ok(())
    }

    /// Only the desktop's native confirmation callback can request this.
    /// Admit the exact bracketed line and Enter as one logical input event.
    /// A queue refusal cannot leave a draft or a deferred Enter behind.
    pub fn submit_confirmed_line(
        &mut self,
        owner: &Attachment,
        prompt: Counter,
        input_revision: u64,
        command: &str,
    ) -> Result<(), String> {
        self.check_reviewed_line(owner, prompt, input_revision, command)?;
        let terminal = self
            .session
            .as_ref()
            .expect("verified local PTY")
            .terminal();
        let framing = terminal
            .bracketed_paste_framing()
            .ok_or("Bracketed paste is no longer available.")?;
        let mut bytes = terminal.encode_paste(command)?;
        let contents = bytes
            .strip_prefix(framing.opening())
            .and_then(|line| line.strip_suffix(framing.closing()));
        if contents != Some(command.as_bytes()) {
            return Err("The approved line could not be encoded exactly.".into());
        }
        let enter = terminal.encode_key("Enter", false, false, false)?;
        if enter.is_empty() {
            return Err("The shell cannot receive Enter.".into());
        }
        bytes.extend(enter);
        self.enqueue(owner.epoch, bytes)?;
        self.submitted_chat_prompt = Some(prompt);
        Ok(())
    }

    pub fn prepare_command_batch(
        &mut self,
        epoch: u32,
        selected: &[BlockSelection],
    ) -> Result<CommandBatch, String> {
        self.refresh_prompt_input(epoch)?;
        let (records, commands, text) = self.command_batch_records(epoch, selected)?;
        let prompt = self.command_activity(epoch)?.prompt;
        let refusal = self.command_batch_refusal(epoch, prompt, &commands[0])?;
        Ok(CommandBatch {
            records,
            commands,
            text,
            prompt,
            input_revision: self.command_batch_edits,
            refusal,
        })
    }
    /// Revalidate every selected capture and the exact unchanged prompt lease;
    /// admit one single-line ordered bracketed paste and never an Enter.
    pub fn insert_command_batch(
        &mut self,
        epoch: u32,
        selected: &[BlockSelection],
        prompt: Counter,
        input_revision: u64,
    ) -> Result<(), String> {
        self.refresh_prompt_input(epoch)?;
        if self.command_batch_edits != Some(input_revision) {
            return Err(
                "Input changed after this review. Nothing was inserted; reopen the review.".into(),
            );
        }
        let (_, commands, _) = self.command_batch_records(epoch, selected)?;
        if let Some(reason) = self.command_batch_refusal(epoch, Some(prompt), &commands[0])? {
            return Err(reason);
        }
        self.insert_prompt_workflow(epoch, prompt, &commands[0])
    }

    /// Review-only recall uses the shared input boundary and the exact prompt.
    pub fn insert_prompt_history(
        &mut self,
        epoch: u32,
        prompt: Counter,
        command: &str,
    ) -> Result<(), String> {
        self.insert_prompt_workflow(epoch, prompt, command)
    }

    /// Insert a rendered workflow at the live cursor using one ordered paste event.
    pub fn insert_prompt_workflow(
        &mut self,
        epoch: u32,
        prompt: Counter,
        command: &str,
    ) -> Result<(), String> {
        if command.trim().is_empty() || command.chars().any(char::is_control) {
            return Err("Workflow insertion requires a single line of text.".into());
        }
        if !self.prompt_accepts_input(epoch, prompt)? {
            return Err("The original shell prompt can no longer receive this workflow.".into());
        }
        let session = self.session.as_mut().expect("validated local PTY");
        if !session.terminal().bracketed_paste_active() {
            return Err(
                "The shell prompt must support bracketed paste for workflow insertion.".into(),
            );
        }
        session.submit_native_paste(command)?;
        self.note_command_batch_input(true);
        Ok(())
    }

    fn prompt_accepts_input(&mut self, epoch: u32, prompt: Counter) -> Result<bool, String> {
        self.check(epoch)?;
        if !self.input_attached || self.submitted_chat_prompt == Some(prompt) {
            return Ok(false);
        }
        self.refresh_prompt_input(epoch)?;
        let session = self.session.as_ref().expect("validated local PTY");
        Ok(!session.is_exited()
            && session.terminal().command_prompt_generation() == Some(prompt.get())
            && session.at_shell_prompt())
    }

    /// Resolve the displayed revision at delivery, while holding the same session
    /// owner as ordinary paste. A stale card or a foreground program receives no input.
    pub fn recall_command(
        &mut self,
        epoch: u32,
        choice: &BlockSelection,
    ) -> Result<Option<&'static str>, String> {
        self.check(epoch)?;
        let session = self.session.as_ref().expect("validated local PTY");
        if !session.at_shell_prompt() {
            return Ok(Some(
                "Wait for the integrated shell prompt before inserting a command.",
            ));
        }
        let snapshot = self.command_blocks(epoch)?;
        let Some(command) = snapshot
            .blocks
            .into_iter()
            .find(|block| choice.matches(block) && !snapshot.restored.contains(&block.sequence))
            .map(|block| block.command)
        else {
            return Ok(Some(
                "The selected command revision has expired. Refresh the command list.",
            ));
        };
        self.paste(epoch, &command)?;
        Ok(None)
    }

    /// Modify presentation metadata for an exact retained command in this PTY.
    pub fn set_command_bookmark(
        &mut self,
        epoch: u32,
        choice: BlockSelection,
        bookmarked: bool,
    ) -> Result<(), String> {
        let snapshot = self.command_blocks(epoch)?;
        if !snapshot.blocks.iter().any(|block| choice.matches(block)) {
            return Err(
                "The selected command revision has expired. Refresh the command list.".into(),
            );
        }
        self.command_bookmarks.retain(|sequence, revision| {
            snapshot
                .blocks
                .iter()
                .any(|block| &block.sequence == sequence && &block.revision == revision)
        });
        if bookmarked {
            self.command_bookmarks
                .insert(choice.sequence, choice.revision);
        } else {
            self.command_bookmarks.remove(&choice.sequence);
        }
        Ok(())
    }

    /// Independent read-only projection of the current session's bounded records.
    pub fn completed_visibility_revision(&self, epoch: u32) -> Result<u64, String> {
        self.check(epoch)?;
        Ok(self.completed_visibility.revision)
    }

    /// Atomic presentation mutation with an optional durable commit. The raw
    /// engine completion cursor and metadata stream are never changed.
    pub fn edit_completed_history(
        &mut self,
        owner: &Attachment,
        edit: CompletedEdit<'_>,
        persist: impl FnOnce(CompletedPaneHistory) -> Result<(), String>,
    ) -> Result<CommandBlockSnapshot, String> {
        let epoch = self.validate_attachment(owner)?;
        let terminal = self.session.as_ref().unwrap().terminal();
        if terminal.alternate_screen_active() {
            return Err(
                "Completed output cannot be cleared or restored during an alternate screen.".into(),
            );
        }
        if terminal.completed_command_blocks().is_none() {
            return Err("Completed command observation is unavailable for this pane.".into());
        }
        let before = self.completed_visibility.clone();
        if matches!(edit, CompletedEdit::Undo) {
            let saved = self
                .completed_visibility
                .undo
                .take()
                .ok_or("No completed-output clear is available to undo.")?;
            self.completed_visibility.hidden_through = saved.hidden_through;
            self.completed_visibility.hidden = saved.hidden;
            self.completed_visibility.recovered = saved.records;
        } else {
            let snapshot = self.command_blocks(epoch)?;
            // Validate the entire requested set before changing visibility.
            // The sequence alone is never authority to remove a command.
            let remove = if let CompletedEdit::Remove(selected) = edit {
                if selected.is_empty() || selected.len() > MAX_BLOCKS {
                    return Err("Select retained commands to remove.".into());
                }
                let sequences: BTreeSet<u64> = snapshot
                    .blocks
                    .iter()
                    .filter(|record| selected.iter().any(|selection| selection.matches(record)))
                    .filter_map(|record| canonical_number(&record.sequence))
                    .collect();
                if sequences.len() != selected.len() {
                    return Err(
                        "A selected command changed or expired. Refresh and select it again."
                            .into(),
                    );
                }
                Some(sequences)
            } else {
                None
            };
            let visible = snapshot.blocks;
            if visible.is_empty() {
                return self.command_blocks(epoch);
            }
            let cursor = self.completed_pane_cursor(epoch)?.map_or(0, Counter::get);
            self.completed_visibility.undo = Some(ClearUndo {
                hidden_through: self.completed_visibility.hidden_through,
                hidden: self.completed_visibility.hidden.clone(),
                records: visible,
            });
            if let Some(remove) = remove {
                let hidden = &mut self.completed_visibility.hidden;
                hidden.extend(remove);
                // Only a live cache entry, an engine record, or the immutable
                // startup checkpoint can reappear. Recovered records are
                // trimmed below. Tombstones cannot grow with shell lifetime.
                let offset = self.restored_commands.offset;
                let retained = self
                    .recent_commands
                    .records
                    .iter()
                    .map(|r| r.sequence)
                    .chain(
                        terminal
                            .completed_command_blocks()
                            .into_iter()
                            .flatten()
                            .filter_map(|record| offset.checked_add(record.sequence)),
                    )
                    .chain(
                        self.restored_commands
                            .records
                            .iter()
                            .filter_map(|r| canonical_number(&r.sequence)),
                    )
                    .chain(
                        self.completed_visibility
                            .recovered
                            .iter()
                            .filter_map(|r| canonical_number(&r.sequence)),
                    )
                    .collect::<BTreeSet<_>>();
                hidden.retain(|number| retained.contains(number));
            } else {
                self.completed_visibility.hidden_through = cursor;
                self.completed_visibility.hidden.clear();
                self.completed_visibility.recovered.clear();
            }
        }
        let result = (|| {
            self.completed_visibility.revision = self
                .completed_visibility
                .revision
                .checked_add(1)
                .filter(|revision| *revision < u64::MAX)
                .ok_or("Completed output visibility revision exhausted.")?;
            let snapshot = self.command_blocks(epoch)?;
            let retained: std::collections::HashSet<_> = snapshot
                .blocks
                .iter()
                .map(|record| record.sequence.clone())
                .collect();
            self.completed_visibility
                .recovered
                .retain(|record| retained.contains(&record.sequence));
            persist(self.completed_pane_history(epoch)?)?;
            self.command_blocks(epoch)
        })();
        if result.is_err() {
            self.completed_visibility = before;
        }
        result
    }

    pub fn command_blocks(&self, epoch: u32) -> Result<CommandBlockSnapshot, String> {
        self.command_snapshot(epoch, MAX_BLOCKS)
    }

    pub fn refresh_commands(
        &self,
        epoch: u32,
        known: &[BlockSelection],
    ) -> Result<CommandBlockRefresh, String> {
        let mut revisions = BTreeMap::new();
        if known.len() > MAX_BLOCKS
            || known.iter().any(|entry| {
                entry.sequence.len() > 20
                    || canonical_number(&entry.sequence).is_none_or(|n| n == 0)
                    || !lowercase_hex(&entry.revision, 64)
                    || revisions
                        .insert(entry.sequence.as_str(), entry.revision.as_str())
                        .is_some()
            })
        {
            return Err("Invalid retained command window.".into());
        }
        let mut reused = Vec::with_capacity(known.len());
        let changes = self.command_window(epoch, MAX_BLOCKS, |record| {
            if revisions.get(record.sequence.as_str()).copied() == Some(record.revision.as_str()) {
                reused.push(record.sequence.clone());
                return false;
            }
            true
        })?;
        Ok(CommandBlockRefresh { changes, reused })
    }

    pub fn retained_command(
        &self,
        epoch: u32,
        selection: &BlockSelection,
    ) -> Result<RetainedBlock, String> {
        self.command_window(epoch, MAX_BLOCKS, |record| selection.matches(record))?
            .blocks
            .pop()
            .ok_or_else(|| "The selected command revision is no longer retained.".into())
    }

    /// Resolve a single, live shell record. Recovered records are fine to
    /// inspect and copy, but never a source for one-step submission.
    pub fn live_command_line(
        &self,
        epoch: u32,
        selection: &BlockSelection,
    ) -> Result<String, String> {
        let snapshot =
            self.command_window(epoch, MAX_BLOCKS, |record| selection.matches(record))?;
        if snapshot.restored.contains(&selection.sequence) {
            return Err("Restored commands are available for inspection and copying only.".into());
        }
        let (_, _, command) = command_batch_payload(snapshot, std::slice::from_ref(selection))?;
        if ambiguous_editor_text(&command) {
            return Err("Review a single visible command line.".into());
        }
        Ok(command)
    }

    fn command_snapshot(&self, epoch: u32, limit: usize) -> Result<CommandBlockSnapshot, String> {
        self.command_window(epoch, limit, |_| true)
    }

    fn command_window(
        &self,
        epoch: u32,
        limit: usize,
        mut include: impl FnMut(&RetainedBlock) -> bool,
    ) -> Result<CommandBlockSnapshot, String> {
        let owner = self.attachment(epoch)?;
        let records = self
            .session
            .as_ref()
            .expect("validated local PTY")
            .terminal()
            .completed_command_blocks();
        let stream = self.command_source_stream.as_deref();
        let offset = self.restored_commands.offset;
        let hidden = self.completed_visibility.hidden_through;
        let removed = &self.completed_visibility.hidden;
        let mut entries = BTreeMap::new();
        // Prefer live revisions. Borrow candidates so checkpointing eight
        // records never duplicates the larger interactive window.
        for item in self
            .recent_commands
            .records
            .iter()
            .rev()
            .take_while(|r| r.sequence > hidden)
            .take((limit + removed.len()).min(MAX_BLOCKS))
        {
            entries.insert(
                item.sequence,
                (Cow::Borrowed(&item.block), false, item.duration_ms),
            );
        }
        // The engine remains authoritative if a capture was too large to
        // cache, or if the caller drove the PTY outside the desktop pump.
        for record in records.into_iter().flatten().rev() {
            if let Some(sequence) = offset.checked_add(record.sequence).filter(|n| *n > hidden) {
                entries.entry(sequence).or_insert_with(|| {
                    (
                        Cow::Owned(RetainedBlock::project(record, sequence, stream)),
                        false,
                        None,
                    )
                });
            }
        }
        for record in self
            .completed_visibility
            .recovered
            .iter()
            .chain(self.restored_commands.records.iter())
        {
            if let Some(sequence) = canonical_number(&record.sequence).filter(|n| *n > hidden) {
                entries
                    .entry(sequence)
                    .or_insert((Cow::Borrowed(record), true, None));
            }
        }
        let mut blocks = Vec::with_capacity(entries.len().min(limit));
        let mut durations_ms = BTreeMap::new();
        let mut restored = Vec::new();
        let mut bookmarked = Vec::new();
        // Truncate before filtering so deleting a card never resurrects an
        // older record outside the interactive retention window.
        for (_, (block, recovered, duration)) in entries
            .into_iter()
            .rev()
            .take(MAX_BLOCKS)
            .filter(|(sequence, _)| !removed.contains(sequence))
            .take(limit)
        {
            if recovered {
                restored.push(block.sequence.clone());
            }
            if let Some(duration) = duration {
                durations_ms.insert(block.sequence.clone(), duration);
            }
            if self.command_bookmarks.get(&block.sequence) == Some(&block.revision) {
                bookmarked.push(block.sequence.clone());
            }
            if include(&block) {
                let mut block = block.into_owned();
                if recovered {
                    // In-memory restore and Undo bypass deserialization. The
                    // snapshot must carry the same provenance as a disk load.
                    if let Output::Text { live_hidden, .. } = &mut block.output {
                        *live_hidden = None;
                    }
                }
                blocks.push(block);
            }
        }
        Ok(CommandBlockSnapshot {
            owner,
            enabled: records.is_some(),
            blocks,
            bookmarked,
            durations_ms,
            restored,
            can_undo_clear: self.completed_visibility.undo.is_some(),
            visibility_revision: (self.completed_visibility.revision + 1).to_string(),
        })
    }

    /// Captured output of the currently observed failure, excluding restored records.
    pub fn failed_command_output(&self, epoch: u32, sequence: u64) -> Result<&str, String> {
        let activity = self.command_activity(epoch)?;
        let displayed = self
            .restored_commands
            .offset
            .checked_add(sequence)
            .ok_or("The failed command sequence is exhausted.")?;
        if activity.running
            || activity.alternate_screen
            || displayed <= self.completed_visibility.hidden_through
            || self.completed_visibility.hidden.contains(&displayed)
            || activity.newest_completed.map(Counter::get) != Some(sequence)
            || !activity.newest_exit.is_some_and(is_command_failure)
        {
            return Err("The failed command changed. Choose a new source.".into());
        }
        let record = self
            .session
            .as_ref()
            .and_then(|session| session.terminal().completed_command_blocks())
            .and_then(|records| records.back())
            .filter(|record| record.sequence == sequence && record.output_omitted_bytes == 0)
            // This path borrows raw engine text and cannot substitute the
            // masked projection. Do not return an unmasked failure excerpt.
            .filter(|record| !has_concealed_output(record));
        record
            .and_then(|record| record.output.as_ref().ok())
            .filter(|output| !output.trim().is_empty())
            .map(String::as_str)
            .ok_or_else(|| {
                "The failed command has no available text. Select terminal output to review.".into()
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_engine::block_contract::{CompletedBlockOutcome, CompletionProvenance};

    fn record(sequence: u64, output: Result<&str, OutputUnavailable>) -> RetainedBlock {
        RetainedBlock::from(&raw_record(sequence, output))
    }

    fn raw_record(sequence: u64, output: Result<&str, OutputUnavailable>) -> CommandBlock {
        CommandBlock {
            sequence,
            execution_id: format!("run-{sequence}"),
            shell_session: None,
            shell_sequence: None,
            shell_started_at_ms: None,
            command: "printf fixture".into(),
            cwd: None,
            outcome: CompletedBlockOutcome::Success,
            provenance: CompletionProvenance::ShellReported,
            output: output.map(ToOwned::to_owned),
            output_omitted_bytes: 0,
            output_annotations: None,
            output_source: None,
        }
    }

    #[test]
    fn recent_commands_follow_exact_offsets_and_bound_both_count_and_bytes() {
        let now = Instant::now();
        let mut recent = RecentCommands::default();
        let mut window = VecDeque::new();
        let stream = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        for number in 1..=76 {
            window.push_back(raw_record(number, Ok("a\n")));
            if window.len() > CHECKPOINT_BLOCKS {
                window.pop_front();
            }
            recent.observe(&window, false, stream, 8, now);
            recent.observe(&window, false, stream, 8, now);
        }
        assert_eq!(recent.records.len(), MAX_BLOCKS);
        assert_eq!(recent.records[0].sequence, 21);
        assert_eq!(recent.records.back().unwrap().sequence, 84);
        // Escapes count against the wire size even for a valid plain capture.
        let large = "\t".repeat(MAX_OUTPUT_BYTES);
        for number in 77..=120 {
            window.pop_front();
            window.push_back(raw_record(number, Ok(&large)));
            recent.observe(&window, false, stream, 8, now);
        }
        assert!(recent.records.len() < MAX_BLOCKS);
        assert_eq!(recent.records.back().unwrap().sequence, 128);
        assert!(recent.bytes <= MAX_CACHED_BYTES);
        assert!(recent.bytes + recent.records[0].bytes > MAX_CACHED_BYTES);
        assert_eq!(
            recent.bytes,
            recent
                .records
                .iter()
                .map(|r| {
                    assert!(r.block.valid_revision());
                    serde_json::to_vec(&r.block).unwrap().len()
                })
                .sum::<usize>()
        );
    }

    #[test]
    fn command_duration_requires_a_matching_observed_start_and_never_moves_to_a_later_record() {
        let now = Instant::now();
        let mut recent = RecentCommands::default();
        let stream = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
        let mut window = VecDeque::new();
        recent.observe(&window, true, stream, 0, now);
        let later = now + std::time::Duration::from_millis(1543);
        recent.observe(&window, true, stream, 0, later);
        window.push_back(raw_record(1, Ok("")));
        window.push_back(raw_record(2, Ok("")));
        recent.observe(&window, true, stream, 0, later);
        assert_eq!(recent.records[0].duration_ms, Some(1543));
        assert_eq!(recent.records[1].duration_ms, None);
        window.push_back(raw_record(11, Ok("")));
        recent.observe(&window, false, stream, 0, later);
        assert_eq!(recent.records[2].duration_ms, None);
        assert!(recent.started.is_none());
    }

    fn checkpoint_record(sequence: u64) -> RetainedBlock {
        let mut terminal = jterm_engine::terminal::Terminal::new(4, 40).unwrap();
        terminal.observe_command_blocks();
        terminal.feed(format!("\x1b]133;A\x07$ \x1b]133;B\x07\x1b]133;C;id=run-{sequence};command=fixture{sequence}\x07restored-{sequence}\r\n\x1b]133;D;0;id=run-{sequence}\x07").as_bytes()).unwrap();
        let mut record = terminal
            .completed_command_blocks()
            .unwrap()
            .back()
            .unwrap()
            .clone();
        record.sequence = sequence;
        RetainedBlock::project(&record, sequence, Some("aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"))
    }
    fn wait_prompt(bridge: &mut LiveBridge, epoch: u32, completed: u64) {
        let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
        loop {
            bridge.pump_attached_io(epoch).unwrap();
            let activity = bridge.command_activity(epoch).unwrap();
            if activity.prompt.is_some()
                && !activity.running
                && activity.newest_completed.map_or(0, Counter::get) >= completed
            {
                return;
            }
            assert!(std::time::Instant::now() < until, "jsh prompt timeout");
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    // The jsh prompt marker can arrive in a different PTY read from the
    // bracketed-paste enable sequence. Wait for both before editing.
    fn wait_agent_prompt(bridge: &mut LiveBridge, owner: &Attachment) -> (Counter, u64) {
        let until = Instant::now() + std::time::Duration::from_secs(5);
        loop {
            match bridge.agent_prompt(owner) {
                Ok(lease) => return lease,
                Err(reason) => assert!(Instant::now() < until, "{reason}"),
            }
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
    }

    #[test]
    fn a_refresh_reuses_only_exact_visible_revisions_and_avoids_retransmitting_output() {
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_shell(5, 50, false, None, "test")
            .unwrap();
        let output = "x".repeat(12 * 1024);
        let window = (1..=64).map(|id| raw_record(id, Ok(&output))).collect();
        bridge
            .recent_commands
            .observe(&window, false, &"a".repeat(32), 0, Instant::now());
        let initial = bridge.command_blocks(epoch).unwrap();
        let full = serde_json::to_vec(&initial).unwrap();
        assert_eq!(
            serde_json::to_vec(&bridge.refresh_commands(epoch, &[]).unwrap()).unwrap(),
            full
        );
        let mut known = initial
            .blocks
            .iter()
            .map(|block| BlockSelection {
                sequence: block.sequence.clone(),
                revision: block.revision.clone(),
            })
            .collect::<Vec<_>>();
        assert_eq!(known.len(), 64);
        assert!(bridge
            .refresh_commands(epoch, &[known[0].clone(), known[0].clone()])
            .is_err());
        assert_eq!(
            bridge
                .retained_command(epoch, &known[3])
                .unwrap()
                .captured_output(),
            Some(output.as_str())
        );
        bridge.completed_visibility.hidden.insert(1);
        assert!(bridge
            .retained_command(epoch, known.last().unwrap())
            .is_err());
        bridge
            .command_bookmarks
            .insert(known[3].sequence.clone(), known[3].revision.clone());
        known[1].revision = "d".repeat(64);
        let delta = bridge.refresh_commands(epoch, &known).unwrap();
        assert_eq!(delta.changes.blocks.len(), 1);
        assert_eq!(delta.changes.blocks[0].sequence, "63");
        assert_eq!(delta.changes.bookmarked, ["61"]);
        assert_eq!(delta.reused.len(), 62);
        assert_eq!(delta.reused.last().unwrap(), "2");
        let bytes = serde_json::to_vec(&delta).unwrap().len();
        eprintln!(
            "retained window: {} bytes, one changed block and one removal: {} bytes",
            full.len(),
            bytes
        );
        assert!(bytes * 50 < full.len());
        bridge.close(epoch).unwrap();
    }

    fn jsh_available() -> bool {
        std::env::var_os("PATH")
            .is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join("jsh").is_file()))
    }

    #[test]
    fn git_branch_retains_the_real_colored_listing_in_an_integrated_shell() {
        use std::{os::fd::AsFd, process::Command};
        if !jsh_available() {
            return;
        }
        // Exercise the default in a private environment, even on CI where
        // GIT_PAGER=cat would mask a regression.
        const CHILD: &str = "AETHER_TEST_BRANCH_PAGER";
        if std::env::var_os(CHILD).is_none() {
            let home = tempfile::tempdir().unwrap();
            let status = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", std::thread::current().name().unwrap()])
                .env_clear()
                .env("PATH", std::env::var_os("PATH").unwrap())
                .env("HOME", home.path())
                .env("LESS", "FR")
                .env(CHILD, "1")
                .status()
                .unwrap();
            assert!(status.success());
            return;
        }
        let repo = tempfile::tempdir().unwrap();
        for args in [
            &["init", "-q", "-b", "main"][..],
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.org",
                "commit",
                "--allow-empty",
                "-qm",
                "initial",
            ],
            &["branch", "topic"],
        ] {
            assert!(Command::new("git")
                .current_dir(repo.path())
                .args(args)
                .status()
                .unwrap()
                .success());
        }
        let dir = std::fs::File::open(repo.path()).unwrap();
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_shell_in_directory(24, 100, true, None, "test", Some(dir.as_fd()))
            .unwrap();
        wait_prompt(&mut bridge, epoch, 0);
        bridge.text(epoch, "git branch").unwrap();
        bridge.key(epoch, "Enter", false, false, false).unwrap();
        wait_prompt(&mut bridge, epoch, 1);
        let snapshot = bridge.command_blocks(epoch).unwrap();
        let block = snapshot.blocks.last().unwrap();
        assert_eq!(block.command, "git branch");
        assert_eq!(block.captured_output(), Some("* main\n  topic\n"));
        assert!(block.output_annotations.is_some());
        bridge.close_shell_fixture(epoch).unwrap();
    }

    #[test]
    fn long_jsh_output_keeps_the_result_and_round_trips_the_tail_flag() {
        if !jsh_available() {
            return;
        }
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_shell(12, 120, true, None, "test")
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        wait_prompt(&mut bridge, epoch, 0);
        for (index, line) in ["seq 1 6000", "seq 1 60000; echo 完成"].iter().enumerate() {
            bridge.text(epoch, line).unwrap();
            bridge.key(epoch, "Enter", false, false, false).unwrap();
            wait_prompt(&mut bridge, epoch, index as u64 + 1);
        }
        let history = bridge.completed_pane_history(epoch).unwrap();
        let wire = serde_json::to_vec(&history).unwrap();
        let mut restored: CompletedPaneHistory = serde_json::from_slice(&wire).unwrap();
        restored.validate().unwrap();
        assert_eq!(restored.records.len(), 2);
        let full = &restored.records[1];
        assert!(!full.output_truncated());
        assert!(serde_json::to_value(full).unwrap()["output"]
            .get("truncated")
            .is_none());
        let expected: String = (1..=6000).map(|n| format!("{n}\n")).collect();
        assert_eq!(full.captured_output(), Some(expected.as_str()));
        let tail = &restored.records[0];
        assert!(tail.output_truncated());
        let text = tail.captured_output().unwrap();
        assert_eq!(text.len(), MAX_OUTPUT_BYTES);
        assert!(text.ends_with("59999\n60000\n完成\n"));
        let selection = BlockSelection {
            sequence: tail.sequence.clone(),
            revision: tail.revision.clone(),
        };
        assert!(bridge.review_chat_block(&owner, &selection, true).is_err());
        assert!(restored.remove_oldest());
        assert!(!restored.remove_oldest());
        assert_eq!(restored.cursor(), 2);
        assert!(selection.matches(&restored.records[0]));
        restored.validate().unwrap();
        bridge.close_guarded(&owner, true).unwrap();
    }

    #[test]
    fn a_confirmed_line_is_spent_once_and_never_admits_a_partial_edit() {
        if !jsh_available() {
            return;
        }
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_shell(12, 160, true, None, "test")
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        wait_prompt(&mut bridge, epoch, 0);
        let frame = bridge.recover_frame(epoch).unwrap();
        bridge.acknowledge(epoch, frame.revision).unwrap();
        let (prompt, revision) = wait_agent_prompt(&mut bridge, &owner);
        let line = "echo 确认_once";
        for invalid in ["", "false\ntrue", "one\ttwo", "\u{202e}echo", "a\x1b[201~"] {
            assert!(bridge
                .submit_confirmed_line(&owner, prompt, revision, invalid)
                .is_err());
        }
        let mut stale = owner.clone();
        stale.generation += 1;
        assert!(bridge
            .submit_confirmed_line(&stale, prompt, revision, line)
            .is_err());
        assert!(bridge
            .submit_confirmed_line(&owner, prompt, revision + 1, line)
            .is_err());
        assert_eq!(bridge.agent_prompt(&owner).unwrap(), (prompt, revision));
        bridge
            .submit_confirmed_line(&owner, prompt, revision, line)
            .unwrap();
        assert!(bridge
            .submit_confirmed_line(&owner, prompt, revision, line)
            .is_err());
        wait_prompt(&mut bridge, epoch, 1);
        let snapshot = bridge.command_blocks(epoch).unwrap();
        let blocks = snapshot.retained_blocks();
        assert_eq!(blocks.len(), 1);
        assert_eq!(blocks[0].command, line);
        assert_eq!(blocks[0].exit, Some(0));
        assert_eq!(blocks[0].captured_output(), Some("确认_once\n"));
        let mut selected = BlockSelection {
            sequence: blocks[0].sequence.clone(),
            revision: blocks[0].revision.clone(),
        };
        assert_eq!(bridge.live_command_line(epoch, &selected).unwrap(), line);
        selected.revision.push('0');
        assert!(bridge.live_command_line(epoch, &selected).is_err());
        assert!(bridge
            .submit_confirmed_line(&owner, prompt, revision, line)
            .is_err());
        bridge.close_guarded(&owner, true).unwrap();
    }

    #[test]
    fn agent_insert_requires_the_same_clean_jsh_prompt_and_never_submits() {
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_shell(12, 160, true, None, "test")
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        wait_prompt(&mut bridge, epoch, 0);
        assert!(bridge.agent_prompt(&owner).is_err(), "unacknowledged view");
        let frame = bridge.recover_frame(epoch).unwrap();
        bridge.acknowledge(epoch, frame.revision).unwrap();
        let (prompt, revision) = wait_agent_prompt(&mut bridge, &owner);
        let line = "echo AETHER_EDITABLE";
        let mut stale = owner.clone();
        stale.generation += 1;
        assert!(bridge.agent_prompt(&stale).is_err());
        assert!(bridge
            .insert_agent_command(&stale, prompt, revision, line)
            .is_err());
        assert!(bridge
            .insert_agent_command(&owner, prompt, revision + 1, line)
            .is_err());
        for unsafe_line in [
            "",
            "  ",
            "one\ntwo",
            "one\rtwo",
            "one\ttwo",
            "a\x1b[201~",
            "a\u{202e}b",
            "a\u{2028}b",
            "a\u{200b}b",
            &"x".repeat(shell_markers::MAX_OSC133_COMMAND_BYTES + 1),
        ] {
            assert!(bridge
                .insert_agent_command(&owner, prompt, revision, unsafe_line)
                .is_err());
        }
        assert_eq!(bridge.agent_prompt(&owner).unwrap(), (prompt, revision));
        bridge.text(epoch, "partial").unwrap();
        assert!(bridge.agent_prompt(&owner).is_err());
        assert!(bridge
            .insert_agent_command(&owner, prompt, revision, line)
            .is_err());

        // Cancel the edit without executing it. Even the current edit revision
        // cannot make the previous prompt a valid insertion target.
        bridge.key(epoch, "c", false, false, true).unwrap();
        let (next, revision) = wait_agent_prompt(&mut bridge, &owner);
        assert_ne!(prompt, next);
        assert!(bridge
            .insert_agent_command(&owner, prompt, revision, line)
            .is_err());
        bridge
            .insert_agent_command(&owner, next, revision, line)
            .unwrap();
        assert!(bridge
            .insert_agent_command(&owner, next, revision, line)
            .is_err());
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        loop {
            bridge.pump_attached_io(epoch).unwrap();
            let text = bridge.session.as_ref().unwrap().terminal().visible_text();
            if text.contains(line) {
                assert_eq!(text.matches(line).count(), 1);
                break;
            }
            assert!(
                std::time::Instant::now() < until,
                "jsh did not paint the proposal"
            );
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        let activity = bridge.command_activity(epoch).unwrap();
        assert_eq!(activity.prompt, Some(next));
        assert!(!activity.running && activity.newest_completed.is_none());
        assert!(bridge.agent_prompt(&owner).is_err());
        bridge.close_guarded(&owner, true).unwrap();
    }

    #[test]
    fn chat_review_accepts_exact_live_success_and_empty_output_without_changing_the_prompt() {
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_shell(12, 72, true, None, "test")
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        // A live record after restore has a projected sequence distinct from
        // the raw sequence used to generate its execution identity.
        bridge
            .restore_completed_pane(
                epoch,
                "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into(),
                Some(CompletedPaneHistory {
                    next_sequence: 2,
                    records: vec![checkpoint_record(1)],
                    visibility_revision: 0,
                }),
            )
            .unwrap();
        wait_prompt(&mut bridge, epoch, 0);
        for (index, command) in ["printf chat-review", "/bin/true"].iter().enumerate() {
            bridge.text(epoch, command).unwrap();
            bridge.key(epoch, "Enter", false, false, false).unwrap();
            wait_prompt(&mut bridge, epoch, index as u64 + 1);
        }
        let prompt = bridge.command_activity(epoch).unwrap().prompt;
        let snapshot = bridge.command_blocks(epoch).unwrap();
        let select = |index: usize| BlockSelection {
            sequence: snapshot.blocks[index].sequence.clone(),
            revision: snapshot.blocks[index].revision.clone(),
        };
        assert_eq!(snapshot.blocks.len(), 3);
        for (index, expected) in [(0, ""), (1, "chat-review")] {
            let choice = select(index);
            let review = bridge.review_chat_block(&owner, &choice, true).unwrap();
            assert!(choice.matches(&review));
            assert_eq!(review.exit, Some(0));
            assert_eq!(review.captured_output(), Some(expected));
            assert!(bridge
                .capture_selected_failed_command(&owner, &choice, true, |_| panic!(
                    "success must not enter failure review"
                ))
                .is_err());
        }
        assert!(bridge.review_chat_block(&owner, &select(2), true).is_err());
        assert!(bridge.live_command_line(epoch, &select(2)).is_err());
        assert_eq!(
            bridge.live_command_line(epoch, &select(1)).unwrap(),
            "printf chat-review"
        );
        assert!(bridge.review_chat_block(&owner, &select(0), false).is_err());
        let mut stale = owner.clone();
        stale.generation += 1;
        assert!(bridge.review_chat_block(&stale, &select(0), true).is_err());
        let mut changed = select(1);
        changed.revision = select(0).revision;
        assert!(bridge.review_chat_block(&owner, &changed, true).is_err());
        assert_eq!(bridge.command_activity(epoch).unwrap().prompt, prompt);
        bridge
            .edit_completed_history(&owner, CompletedEdit::Clear, |_| Ok(()))
            .unwrap();
        assert!(bridge.live_command_line(epoch, &select(1)).is_err());
        assert!(bridge.review_chat_block(&owner, &select(0), true).is_err());
        bridge.close_guarded(&owner, true).unwrap();
    }

    #[test]
    fn remove_is_atomic_across_mixed_records_checkpoints_and_undo() {
        if !jsh_available() {
            return;
        }
        fn revisions(records: &[RetainedBlock]) -> Vec<&str> {
            records
                .iter()
                .map(|record| record.revision.as_str())
                .collect()
        }
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_shell(12, 72, true, None, "test")
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        bridge
            .restore_completed_pane(
                epoch,
                "c".repeat(32),
                Some(CompletedPaneHistory {
                    next_sequence: 9,
                    records: (1..=8).rev().map(checkpoint_record).collect(),
                    visibility_revision: 0,
                }),
            )
            .unwrap();
        wait_prompt(&mut bridge, epoch, 0);
        bridge.text(epoch, "echo keep; false").unwrap();
        bridge.key(epoch, "Enter", false, false, false).unwrap();
        wait_prompt(&mut bridge, epoch, 1);
        let original = bridge.command_blocks(epoch).unwrap();
        let choose = |index: usize| BlockSelection {
            sequence: original.blocks[index].sequence.clone(),
            revision: original.blocks[index].revision.clone(),
        };
        assert_eq!(choose(0).sequence, "9");
        let prompt = bridge.command_activity(epoch).unwrap().prompt;
        let mut stale = choose(0);
        stale.revision = choose(1).revision;
        for invalid in [vec![], vec![choose(3), choose(3)], vec![choose(1), stale]] {
            assert!(bridge
                .edit_completed_history(&owner, CompletedEdit::Remove(&invalid), |_| panic!(
                    "invalid persist"
                ))
                .is_err());
        }
        let selected = [choose(2), choose(0)];
        assert!(bridge
            .edit_completed_history(&owner, CompletedEdit::Remove(&selected), |_| Err(
                "disk full".into()
            ))
            .is_err());
        assert_eq!(
            revisions(&bridge.command_blocks(epoch).unwrap().blocks),
            revisions(&original.blocks)
        );
        assert!(!bridge.command_blocks(epoch).unwrap().can_undo_clear);
        let removed = bridge
            .edit_completed_history(&owner, CompletedEdit::Remove(&selected), |history| {
                history.validate()?;
                assert_eq!(history.cursor(), 9);
                assert_eq!(
                    history
                        .records
                        .iter()
                        .map(|b| b.sequence.as_str())
                        .collect::<Vec<_>>(),
                    ["8", "6", "5", "4", "3", "2", "1"]
                );
                Ok(())
            })
            .unwrap();
        assert_eq!(removed.blocks.len(), 7);
        assert!(bridge.failed_command_output(epoch, 1).is_err());
        assert_eq!(bridge.command_activity(epoch).unwrap().prompt, prompt);
        bridge
            .edit_completed_history(&owner, CompletedEdit::Remove(&[choose(1)]), |_| Ok(()))
            .unwrap();
        let undone = bridge
            .edit_completed_history(&owner, CompletedEdit::Undo, |_| Ok(()))
            .unwrap();
        assert_eq!(revisions(&undone.blocks), revisions(&removed.blocks));
        assert!(!undone.can_undo_clear);
        bridge.text(epoch, "echo next").unwrap();
        bridge.key(epoch, "Enter", false, false, false).unwrap();
        wait_prompt(&mut bridge, epoch, 2);
        let final_view = bridge.command_blocks(epoch).unwrap();
        assert_eq!(final_view.blocks[0].sequence, "10");
        assert_eq!(
            revisions(&final_view.blocks[1..]),
            revisions(&removed.blocks)
        );
        bridge.close_guarded(&owner, true).unwrap();
    }

    #[test]
    fn completed_clear_undo_preserves_live_pty_cursor_and_metadata_and_commits_visibility() {
        if !std::env::var_os("PATH")
            .is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join("jsh").is_file()))
        {
            return;
        }
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_shell(12, 60, true, None, "test")
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        let history = CompletedPaneHistory {
            next_sequence: 9,
            records: (1..=8).rev().map(checkpoint_record).collect(),
            visibility_revision: 0,
        };
        bridge
            .restore_completed_pane(
                epoch,
                "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into(),
                Some(history),
            )
            .unwrap();
        wait_prompt(&mut bridge, epoch, 0);
        let pid = bridge.session.as_ref().unwrap().child_pid();
        let prompt = bridge.command_activity(epoch).unwrap().prompt;
        let cursor = bridge.completed_pane_cursor(epoch).unwrap();
        let original = bridge.command_blocks(epoch).unwrap();
        let revision8 = original.blocks[0].revision.clone();
        assert_eq!(original.blocks.len(), 8);
        // An in-memory checkpoint has never crossed serde. Treat its output
        // exactly like a record reloaded from disk, including after Undo.
        assert!(original
            .blocks
            .iter()
            .all(|block| block.selectable_output().is_none()));
        let mut saved = None;
        let cleared = bridge
            .edit_completed_history(&owner, CompletedEdit::Clear, |history| {
                assert_eq!(history.cursor(), 8);
                saved = Some(history);
                Ok(())
            })
            .unwrap();
        assert!(cleared.blocks.is_empty());
        assert!(cleared.can_undo_clear);
        assert_eq!(cleared.visibility_revision, "2");
        assert_eq!(bridge.completed_pane_cursor(epoch).unwrap(), cursor);
        assert_eq!(bridge.command_activity(epoch).unwrap().prompt, prompt);
        assert_eq!(bridge.session.as_ref().unwrap().child_pid(), pid);
        let repeated = bridge
            .edit_completed_history(&owner, CompletedEdit::Clear, |_| {
                panic!("empty clear must not replace undo")
            })
            .unwrap();
        assert!(repeated.can_undo_clear);
        bridge.text(epoch, "printf newer-output").unwrap();
        bridge.key(epoch, "Enter", false, false, false).unwrap();
        wait_prompt(&mut bridge, epoch, 1);
        let activity = bridge.command_activity(epoch).unwrap().newest_completed;
        let metadata = bridge
            .command_history_completions(epoch, 0)
            .unwrap()
            .into_iter()
            .map(|row| (row.sequence, row.command, row.exit))
            .collect::<Vec<_>>();
        assert_eq!(bridge.command_blocks(epoch).unwrap().blocks.len(), 1);
        let restored = bridge
            .edit_completed_history(&owner, CompletedEdit::Undo, |history| {
                assert_eq!(history.cursor(), 9);
                assert_eq!(history.visibility_revision(), 2);
                Ok(())
            })
            .unwrap();
        assert_eq!(restored.blocks.len(), 9);
        assert_eq!(
            bridge.completed_pane_history(epoch).unwrap().records.len(),
            CHECKPOINT_BLOCKS
        );
        assert_eq!(restored.blocks[0].sequence, "9");
        assert!(restored.blocks[0].selectable_output().is_some());
        assert!(restored.blocks[1..]
            .iter()
            .all(|block| block.selectable_output().is_none()));
        assert!(!restored.can_undo_clear);
        assert_eq!(restored.blocks[1].revision, revision8);
        assert!(restored.restored.contains(&"8".into()));
        assert_eq!(
            bridge.command_activity(epoch).unwrap().newest_completed,
            activity
        );
        assert_eq!(
            bridge
                .command_history_completions(epoch, 0)
                .unwrap()
                .into_iter()
                .map(|row| (row.sequence, row.command, row.exit))
                .collect::<Vec<_>>(),
            metadata
        );
        let before = serde_json::to_value(bridge.command_blocks(epoch).unwrap()).unwrap();
        assert!(bridge
            .edit_completed_history(&owner, CompletedEdit::Clear, |_| Err("disk full".into()))
            .is_err());
        assert_eq!(
            serde_json::to_value(bridge.command_blocks(epoch).unwrap()).unwrap(),
            before
        );
        let stale = Attachment {
            generation: owner.generation + 1,
            ..owner.clone()
        };
        assert!(bridge
            .edit_completed_history(&stale, CompletedEdit::Clear, |_| panic!("stale persist"))
            .is_err());
        bridge.text(epoch, "printf '\\033[?1049h'").unwrap();
        bridge.key(epoch, "Enter", false, false, false).unwrap();
        let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
        while !bridge
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .alternate_screen_active()
        {
            bridge.pump_attached_io(epoch).unwrap();
            assert!(std::time::Instant::now() < until);
            std::thread::sleep(std::time::Duration::from_millis(5));
        }
        assert!(bridge
            .edit_completed_history(&owner, CompletedEdit::Clear, |_| panic!(
                "alternate persist"
            ))
            .err()
            .unwrap()
            .contains("alternate screen"));
        bridge.close_guarded(&owner, true).unwrap();
        let mut reopened = LiveBridge::local_desktop();
        let next = reopened
            .open_desktop_shell(12, 60, true, None, "test")
            .unwrap();
        reopened
            .restore_completed_pane(next, "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb".into(), saved)
            .unwrap();
        let snapshot = reopened.command_blocks(next).unwrap();
        assert!(snapshot.blocks.is_empty());
        assert_eq!(snapshot.visibility_revision, "2");
        assert!(!snapshot.can_undo_clear);
        let target = reopened.attachment(next).unwrap();
        reopened.close_guarded(&target, true).unwrap();
    }

    fn capture_packets(packets: &[&str]) -> CommandBlock {
        let mut terminal = jterm_engine::terminal::Terminal::new(24, 80).unwrap();
        terminal.enable_hyperlinks(|_, target| target.starts_with("https://"));
        terminal.observe_command_blocks();
        terminal
            .feed(b"\x1b]133;A\x07$ \x1b]133;B\x07\x1b]133;C;id=run;command=fixture\x07")
            .unwrap();
        for packet in packets {
            terminal.feed(packet.as_bytes()).unwrap();
        }
        terminal.feed(b"\x1b]133;D;0;id=run\x1b\\").unwrap();
        terminal.completed_command_blocks().unwrap()[0].clone()
    }

    fn capture_with_concealment() -> CommandBlock {
        capture_packets(&[
            "before ./visible.txt\r\n",
            "left \x1b]8;;https://concealed.test/link\x1b\\\x1b[8m./隐藏.txt\x1b[28m\x1b]8;;\x1b\\ right\r\n",
            "\x1b[1m./after.rs:42\x1b[0m\r\n",
        ])
    }

    #[test]
    fn concealed_capture_redacts_the_wire_without_moving_visible_styles() {
        let raw = capture_with_concealment();
        assert!(raw
            .output_annotations
            .as_ref()
            .unwrap()
            .spans
            .iter()
            .any(|span| span.style.flags.concealed()));
        let block = RetainedBlock::from(&raw);
        let wire = serde_json::to_string(&block).unwrap();
        assert!(!wire.contains("隐藏.txt"));
        assert!(!wire.contains("concealed.test"));
        let text = block.captured_output().unwrap();
        assert!(text.starts_with("before ./visible.txt\nleft "));
        assert!(text.ends_with(" right\n./after.rs:42\n"));
        assert_eq!(text.len(), raw.output.as_ref().unwrap().len());
        let styles = block
            .output_annotations
            .clone()
            .unwrap()
            .restore(text)
            .unwrap();
        assert_eq!(styles.spans.len(), 1);
        assert!(styles.spans[0].style.flags.bold());
        assert_eq!(&text[styles.spans[0].bytes.clone()], "./after.rs:42");
        assert!(styles.links.is_empty());
        let restored: RetainedBlock = serde_json::from_str(&wire).unwrap();
        assert!(restored.valid_revision());
        assert_eq!(restored.captured_output(), Some(text));
        let (_, hidden) = block.selectable_output().unwrap();
        assert_eq!(hidden.len(), 1);
        assert_eq!(&text[hidden[0].clone()], " ".repeat("./隐藏.txt".len()));
        assert!(restored.selectable_output().is_none());
        assert!(!wire.contains("live_hidden"));
    }

    #[test]
    fn live_concealment_ranges_count_against_the_cache_and_keep_unrelated_links() {
        let count = jterm_engine::archived_text::MAX_ARCHIVE_SPANS;
        let dense = "\x1b[8m秘\x1b[28m.".repeat(count);
        let raw = capture_packets(&[
            &dense,
            "\r\n\x1b]8;;https://visible.test/path\x1b\\open\x1b]8;;\x1b\\",
        ]);
        let (block, bytes) = RetainedBlock::project_sized(&raw, 1, None);
        let (text, hidden) = block.selectable_output().unwrap();
        assert_eq!(hidden.len(), count);
        assert_eq!(text, format!("{}\nopen", "   .".repeat(count)));
        assert!(block.valid_revision());
        assert_eq!(
            bytes,
            serde_json::to_vec(&block).unwrap().len() + std::mem::size_of_val(hidden)
        );
        let annotations = block
            .output_annotations
            .clone()
            .unwrap()
            .restore(text)
            .unwrap();
        assert!(annotations.spans.is_empty());
        assert_eq!(annotations.links.len(), 1);
        assert_eq!(annotations.links[0].target, "https://visible.test/path");
        assert_eq!(&text[annotations.links[0].bytes.clone()], "open");
    }

    #[test]
    fn picker_requires_complete_live_text_and_valid_concealment_ranges() {
        let mut raw = raw_record(1, Ok("visible\n"));
        let block = RetainedBlock::from(&raw);
        assert_eq!(block.selectable_output(), Some(("visible\n", &[][..])));
        raw.output_omitted_bytes = 3;
        let truncated = RetainedBlock::from(&raw);
        assert!(truncated.selectable_output().is_none());
        assert_eq!(truncated.captured_output(), Some("visible\n"));
        let mut raw = capture_with_concealment();
        raw.output_annotations.as_mut().unwrap().spans[0].bytes.end = usize::MAX;
        let invalid = RetainedBlock::from(&raw);
        assert!(invalid.captured_output().is_none());
        assert!(invalid.selectable_output().is_none());
    }

    #[test]
    fn captured_sources_preserve_64_bit_identity_in_the_wire_projection() {
        let mut terminal = jterm_engine::terminal::Terminal::new(24, 80).unwrap();
        terminal.observe_command_blocks();
        let start = b"\x1b]133;A\x07$ \x1b]133;B\x07\x1b]133;C;id=run;command=printf%20fixture\x07";
        let output = b"\x1b[38;2;31;171;193mcaptured\x1b[0m\r\n";
        let end = b"\x1b]133;D;0;id=run\x1b\\";
        for bytes in [start.as_slice(), output, end] {
            terminal.feed(bytes).unwrap();
        }
        let mut record = terminal.completed_command_blocks().unwrap()[0].clone();
        let wire =
            |record: &CommandBlock| serde_json::to_value(RetainedBlock::from(record)).unwrap();
        let first = wire(&record);
        assert_eq!(first["execution_id"], "run");
        assert_eq!(first["output"]["text"], "captured\n");
        assert_eq!(
            first["output_annotations"]["spans"][0]["bytes"],
            serde_json::json!({"start": 0, "end": 8})
        );
        assert_eq!(
            first["output_annotations"]["spans"][0]["colors"][0],
            0x02_1f_ab_c1
        );
        assert_eq!(
            first["output_source"]["byte_start"],
            start.len().to_string()
        );
        assert_eq!(
            first["output_source"]["byte_end"],
            (start.len() + output.len()).to_string()
        );
        assert_eq!(first["output_source"]["start_event"], "3");
        assert_eq!(
            first["output_source"]["start_size"],
            serde_json::json!([80, 24])
        );

        let source = record.output_source.as_mut().unwrap();
        source.bytes = u64::MAX - 9..u64::MAX - 1;
        let second = wire(&record);
        assert_eq!(
            second["output_source"]["byte_start"],
            (u64::MAX - 9).to_string()
        );
        assert_ne!(first["revision"], second["revision"]);

        let stream = "3625146840963580e7df3e478ad06731";
        let identified = RetainedBlock::project(&record, record.sequence, Some(stream));
        let repeated = RetainedBlock::project(&record, record.sequence, Some(stream));
        assert_eq!(identified.revision, repeated.revision);
        let wire = serde_json::to_value(&identified).unwrap();
        assert_eq!(wire["output_source"]["stream_id"], stream);
        assert_eq!(
            wire["output_source"]["execution_id"]
                .as_str()
                .unwrap()
                .len(),
            64
        );
        assert_eq!(wire["execution_id"], "run");
        let other_stream = RetainedBlock::project(
            &record,
            record.sequence,
            Some("18ebf80f2977a1f4c5f36ba4812e5d63"),
        );
        assert_ne!(other_stream.revision, identified.revision);
        record.sequence += 1;
        let same_stream = RetainedBlock::project(&record, record.sequence, Some(stream));
        assert_ne!(
            identified
                .output_source
                .as_ref()
                .unwrap()
                .identity
                .as_ref()
                .unwrap()
                .execution_id,
            same_stream
                .output_source
                .unwrap()
                .identity
                .unwrap()
                .execution_id,
        );
        let checkpoint = CompletedPaneHistory {
            next_sequence: 2,
            records: vec![identified],
            visibility_revision: 0,
        };
        let bytes = serde_json::to_vec(&checkpoint).unwrap();
        let mut recovered: CompletedPaneHistory = serde_json::from_slice(&bytes).unwrap();
        recovered.validate().unwrap();
        assert_eq!(recovered.cursor(), 1);
        assert_eq!(serde_json::to_value(&recovered.records[0]).unwrap(), wire);
        recovered.records[0].command.push('x');
        assert!(recovered.validate().is_err());
    }

    #[test]
    fn selects_distinct_exact_revisions_and_rejects_unavailable_output() {
        let snapshot = || CommandBlockSnapshot {
            owner: Attachment {
                session: "fixture".into(),
                epoch: 1,
                generation: 1,
            },
            enabled: true,
            blocks: vec![
                record(3, Err(OutputUnavailable::ByteLimit)),
                record(2, Ok("")),
                record(1, Ok("before\n")),
            ],
            bookmarked: Vec::new(),
            durations_ms: BTreeMap::new(),
            restored: Vec::new(),
            can_undo_clear: false,
            visibility_revision: "1".into(),
        };
        let selection = |record: RetainedBlock| BlockSelection {
            sequence: record.sequence,
            revision: record.revision,
        };
        let before = selection(record(1, Ok("before\n")));
        let after = selection(record(2, Ok("")));
        let (first, second) = snapshot().select_pair(&before, &after).unwrap();
        assert_eq!(first.captured_output(), Some("before\n"));
        assert_eq!(second.captured_output(), Some(""));
        assert!(snapshot().select_pair(&before, &before).is_err());
        assert!(snapshot()
            .select_pair(&selection(record(1, Ok("changed"))), &after)
            .is_err());
        let selected = snapshot()
            .select_records(&[
                selection(record(3, Err(OutputUnavailable::ByteLimit))),
                selection(record(1, Ok("before\n"))),
            ])
            .unwrap();
        assert_eq!(selected[0].sequence, "1");
        assert_eq!(
            selected[1].unavailable_output_reason(),
            Some("Output exceeded the capture limit.")
        );
        assert!(snapshot()
            .select_records(&[selection(record(2, Ok(""))), after])
            .is_err());
        assert!(snapshot()
            .select_records(&[selection(record(2, Ok("changed")))])
            .is_err());
        assert!(snapshot()
            .select_pair(
                &before,
                &selection(record(3, Err(OutputUnavailable::ByteLimit)))
            )
            .is_err());
    }
    #[test]
    fn selected_batch_payload_is_exact_chronological_and_rejects_partial_or_duplicate_choices() {
        let make = |sequence, command: &str| {
            let mut record = record(sequence, Ok("output"));
            record.command = command.into();
            record.revision.clear();
            record.revision = record.digest_without_revision();
            record
        };
        let records = vec![
            make(3, "echo third"),
            make(2, "printf 'two'\nprintf 'line2'"),
            make(1, "echo first # comment"),
        ];
        let selection = |index: usize| BlockSelection {
            sequence: records[index].sequence.clone(),
            revision: records[index].revision.clone(),
        };
        let snapshot = || CommandBlockSnapshot {
            owner: Attachment {
                session: "a".repeat(32),
                epoch: 1,
                generation: 1,
            },
            enabled: true,
            blocks: records.clone(),
            bookmarked: vec![],
            durations_ms: BTreeMap::new(),
            can_undo_clear: false,
            visibility_revision: "1".into(),
            restored: vec![],
        };
        let (choices, commands, text) =
            command_batch_payload(snapshot(), &[selection(0), selection(2), selection(1)]).unwrap();
        assert_eq!(
            choices
                .iter()
                .map(|choice| choice.sequence.as_str())
                .collect::<Vec<_>>(),
            ["1", "2", "3"]
        );
        assert_eq!(
            commands,
            [
                "echo first # comment",
                "printf 'two'\nprintf 'line2'",
                "echo third"
            ]
        );
        assert_eq!(text, commands.join("\n"));
        assert!(command_batch_payload(snapshot(), &[selection(0), selection(0)]).is_err());
        let stale = BlockSelection {
            sequence: "2".into(),
            revision: "f".repeat(64),
        };
        assert!(command_batch_payload(snapshot(), &[selection(0), stale]).is_err());
        assert!(command_batch_payload(snapshot(), &[]).is_err());
    }
    #[test]
    fn batch_edit_lease_changes_before_echo_and_does_not_reset_with_the_same_prompt() {
        let mut bridge = LiveBridge::local_desktop();
        bridge.command_batch_edits = Some(5);
        bridge.note_command_batch_input(true);
        assert_eq!(bridge.command_batch_edits, Some(6));
        bridge.note_command_batch_input(false);
        assert_eq!(bridge.command_batch_edits, Some(6));
        bridge.command_batch_edits = Some(u64::MAX);
        bridge.note_command_batch_input(true);
        assert_eq!(
            bridge.command_batch_edits, None,
            "exhaustion never aliases a prior edit stamp"
        );
    }
}
