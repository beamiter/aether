mod failed_capture;
pub use failed_capture::{FailedCommandCapture, MAX_FAILED_COMMAND_REVIEW_BYTES};

use super::LiveBridge;
use crate::{protocol_v4::Counter, semantic::Attachment};
use jterm_engine::{
    command_blocks::{CommandBlock, CommandOutputSource, OutputUnavailable},
    shell_markers,
};
use jterm_protocol::finished_output::OutputAnnotations;
use sha2::{Digest, Sha256};

const MAX_BLOCKS: usize = 8;
const MAX_OUTPUT_BYTES: usize = 16 * 1024;

#[derive(serde::Serialize)]
pub struct CommandBlockSnapshot {
    owner: Attachment,
    enabled: bool,
    blocks: Vec<RetainedBlock>,
    bookmarked: Vec<String>,
    can_undo_clear: bool,
    visibility_revision: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    restored: Vec<String>,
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
    if text.len() > MAX_BLOCKS * shell_markers::MAX_OSC133_COMMAND_BYTES + MAX_BLOCKS - 1 {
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
    Text { text: String },
    ScreenOperation,
    ByteLimit,
}

impl From<&CommandBlock> for RetainedBlock {
    fn from(record: &CommandBlock) -> Self {
        Self::project(record, record.sequence, None)
    }
}

impl RetainedBlock {
    fn project(record: &CommandBlock, sequence: u64, stream: Option<&str>) -> Self {
        let output = match &record.output {
            Ok(text) => Output::Text { text: text.clone() },
            Err(OutputUnavailable::ScreenOperation) => Output::ScreenOperation,
            Err(OutputUnavailable::ByteLimit) => Output::ByteLimit,
        };
        let output_source = record.output_source.as_ref().map(|source| {
            let mut source = RetainedOutputSource::from(source);
            source.identity =
                stream.map(|stream| OutputSourceIdentity::new(stream, record.sequence));
            source
        });
        let output_annotations = record
            .output
            .as_ref()
            .ok()
            .and_then(|text| OutputAnnotations::new(text, record.output_annotations.as_ref()?));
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
        block.revision = block.digest_without_revision();
        block
    }

    fn digest_without_revision(&self) -> String {
        debug_assert!(self.revision.is_empty());
        let wire = serde_json::to_vec(self).expect("command block projection is JSON");
        format!("{:x}", Sha256::digest(wire))
    }

    fn valid_revision(&self) -> bool {
        let mut record = self.clone();
        let revision = std::mem::take(&mut record.revision);
        revision == record.digest_without_revision()
    }

    pub fn captured_output(&self) -> Option<&str> {
        match &self.output {
            Output::Text { text } => Some(text),
            Output::ScreenOperation | Output::ByteLimit => None,
        }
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

    pub fn has_output_annotations(&self) -> bool {
        self.records
            .iter()
            .any(|record| record.output_annotations.is_some())
    }

    pub fn validate(&self) -> Result<(), String> {
        let mut previous = self.next_sequence;
        let mut executions = std::collections::HashSet::new();
        if previous == 0 || self.records.len() > MAX_BLOCKS || self.visibility_revision == u64::MAX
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
                self.captured_output()
                    .is_some_and(|text| annotations.clone().restore(text).is_some())
            })
            && self.valid_revision()
    }
}

#[derive(Clone, Default)]
pub(super) struct CompletedVisibility {
    revision: u64,
    hidden_through: u64,
    recovered: Vec<RetainedBlock>,
    undo: Option<ClearUndo>,
}
#[derive(Clone)]
struct ClearUndo {
    hidden_through: u64,
    records: Vec<RetainedBlock>,
}

#[derive(Default)]
pub(super) struct RestoredCommands {
    pane: Option<String>,
    offset: u64,
    records: Vec<RetainedBlock>,
}

impl CommandBlockSnapshot {
    pub fn retained_blocks(&self) -> &[RetainedBlock] {
        &self.blocks
    }

    pub fn bookmarked(&self, sequence: &str) -> bool {
        self.bookmarked.iter().any(|entry| entry == sequence)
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
            .command_blocks(epoch)?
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
                    && block.exit.is_some_and(|exit| exit != 0)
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
        Ok(self
            .session
            .as_ref()
            .unwrap()
            .terminal()
            .completed_command_blocks()
            .into_iter()
            .flatten()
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
        if command.len() > shell_markers::MAX_OSC133_COMMAND_BYTES
            || command.trim().is_empty()
            || ambiguous_editor_text(command)
        {
            return Err("Use a single visible command line of at most 16 KiB.".into());
        }
        if self.agent_prompt(owner)? != (prompt, input_revision) {
            return Err("The original prompt or input changed. Review the proposal again.".into());
        }
        self.insert_prompt_workflow(owner.epoch, prompt, command)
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
        undo: bool,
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
        if undo {
            let saved = self
                .completed_visibility
                .undo
                .take()
                .ok_or("No completed-output clear is available to undo.")?;
            self.completed_visibility.hidden_through = saved.hidden_through;
            self.completed_visibility.recovered = saved.records;
        } else {
            let visible = self.command_blocks(epoch)?.blocks;
            if visible.is_empty() {
                return self.command_blocks(epoch);
            }
            let through = self
                .completed_pane_cursor(epoch)?
                .map_or(0, Counter::get)
                .max(
                    visible
                        .iter()
                        .filter_map(|record| canonical_number(&record.sequence))
                        .max()
                        .unwrap_or(0),
                );
            self.completed_visibility.undo = Some(ClearUndo {
                hidden_through: self.completed_visibility.hidden_through,
                records: visible,
            });
            self.completed_visibility.hidden_through = through;
            self.completed_visibility.recovered.clear();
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
        let mut entries: Vec<(RetainedBlock, bool)> = records
            .into_iter()
            .flat_map(|blocks| {
                blocks.iter().rev().filter_map(|record| {
                    offset
                        .checked_add(record.sequence)
                        .filter(|sequence| *sequence > hidden)
                        .map(|sequence| (RetainedBlock::project(record, sequence, stream), false))
                })
            })
            .take(MAX_BLOCKS)
            .collect();
        let mut seen: std::collections::HashSet<_> = entries
            .iter()
            .map(|(record, _)| record.sequence.clone())
            .collect();
        for record in self
            .completed_visibility
            .recovered
            .iter()
            .chain(self.restored_commands.records.iter())
        {
            if canonical_number(&record.sequence).is_some_and(|sequence| sequence > hidden)
                && seen.insert(record.sequence.clone())
            {
                entries.push((record.clone(), true));
            }
        }
        entries.sort_by_key(|(record, _)| {
            std::cmp::Reverse(canonical_number(&record.sequence).unwrap_or(0))
        });
        entries.truncate(MAX_BLOCKS);
        let restored = entries
            .iter()
            .filter(|(_, restored)| *restored)
            .map(|(record, _)| record.sequence.clone())
            .collect();
        let blocks: Vec<_> = entries.into_iter().map(|(record, _)| record).collect();
        let bookmarked = blocks
            .iter()
            .filter(|block| self.command_bookmarks.get(&block.sequence) == Some(&block.revision))
            .map(|block| block.sequence.clone())
            .collect();
        Ok(CommandBlockSnapshot {
            owner,
            enabled: records.is_some(),
            blocks,
            bookmarked,
            restored,
            can_undo_clear: self.completed_visibility.undo.is_some(),
            visibility_revision: (self.completed_visibility.revision + 1).to_string(),
        })
    }

    /// Captured output of the currently observed failure, excluding restored records.
    pub fn failed_command_output(&self, epoch: u32, sequence: u64) -> Result<&str, String> {
        let activity = self.command_activity(epoch)?;
        if activity.running
            || activity.alternate_screen
            || activity.newest_completed.map(Counter::get) != Some(sequence)
            || !activity.newest_exit.is_some_and(|exit| exit != 0)
        {
            return Err("The failed command changed. Choose a new source.".into());
        }
        let record = self
            .session
            .as_ref()
            .and_then(|session| session.terminal().completed_command_blocks())
            .and_then(|records| records.back())
            .filter(|record| record.sequence == sequence);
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
        RetainedBlock::from(&CommandBlock {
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
            output_annotations: None,
            output_source: None,
        })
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
        let ready = |bridge: &mut LiveBridge| {
            let until = std::time::Instant::now() + std::time::Duration::from_secs(5);
            loop {
                match bridge.agent_prompt(&owner) {
                    Ok(lease) => return lease,
                    Err(reason) => assert!(std::time::Instant::now() < until, "{reason}"),
                }
                std::thread::sleep(std::time::Duration::from_millis(5));
            }
        };
        let (prompt, revision) = ready(&mut bridge);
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
        let (next, revision) = ready(&mut bridge);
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
        assert!(bridge.review_chat_block(&owner, &select(0), false).is_err());
        let mut stale = owner.clone();
        stale.generation += 1;
        assert!(bridge.review_chat_block(&stale, &select(0), true).is_err());
        let mut changed = select(1);
        changed.revision = select(0).revision;
        assert!(bridge.review_chat_block(&owner, &changed, true).is_err());
        assert_eq!(bridge.command_activity(epoch).unwrap().prompt, prompt);
        bridge
            .edit_completed_history(&owner, false, |_| Ok(()))
            .unwrap();
        assert!(bridge.review_chat_block(&owner, &select(0), true).is_err());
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
        let mut saved = None;
        let cleared = bridge
            .edit_completed_history(&owner, false, |history| {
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
            .edit_completed_history(&owner, false, |_| {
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
            .edit_completed_history(&owner, true, |history| {
                assert_eq!(history.cursor(), 9);
                assert_eq!(history.visibility_revision(), 2);
                Ok(())
            })
            .unwrap();
        assert_eq!(restored.blocks.len(), 8);
        assert_eq!(restored.blocks[0].sequence, "9");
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
            .edit_completed_history(&owner, false, |_| Err("disk full".into()))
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
            .edit_completed_history(&stale, false, |_| panic!("stale persist"))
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
            .edit_completed_history(&owner, false, |_| panic!("alternate persist"))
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
