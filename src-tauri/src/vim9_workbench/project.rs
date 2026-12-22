//! Project tools use the shared immutable file index and Vim's authenticated metadata.
use jterm_core::vim9::{
    vim9_palette_matches, vim9_palette_query, Vim9Build, Vim9Command, Vim9Diagnostic,
    Vim9PaletteCommand, Vim9ProjectIndex, Vim9ProjectSnapshot, Vim9Quickfix, Vim9Search,
    Vim9SearchCase, Vim9SearchOptions, Vim9SimpleQuery, Vim9Snapshot, Vim9WorkbenchAction,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, mem, path::Path, sync::Arc};
use uuid::Uuid;

const MENU_LIMIT: usize = 64;
// Reserve room for Vim's built-ins alongside every shared Simple action.
const PALETTE_LIMIT: usize = Vim9WorkbenchAction::ALL.len() + 32;
const SIMPLE_LIMIT: usize = 9; // Eight snapshot matches and the Vim picker.
const QUERY_KEY: &str = "simple-query";

#[derive(Default)]
pub(super) struct Tools {
    index: Option<Vim9ProjectIndex>,
    menu: Option<Menu>,
    activity: Option<ActivityUpdate>,
    source: Option<(Cursor, Uuid)>,
}

#[derive(PartialEq, Eq)]
struct Cursor {
    // A delayed extended query must never become a filename when the
    // provider drops support while Vim stays on the same line.
    extended_query: bool,
    file_picker: bool,
    debug_epoch: u64,
    window: i64,
    buffer: i64,
    changedtick: u64,
    line: u64,
    column: u64,
}
impl From<&Vim9Snapshot> for Cursor {
    fn from(s: &Vim9Snapshot) -> Self {
        Self {
            extended_query: Vim9SimpleQuery::extended(s),
            file_picker: Vim9SimpleQuery::parse("[", s).is_some(),
            debug_epoch: s.workbench.debug_epoch,
            window: s.window,
            buffer: s.buffer,
            changedtick: s.changedtick,
            line: s.line,
            column: s.column,
        }
    }
}

struct Menu {
    id: Uuid,
    source: Cursor,
    actions: BTreeMap<String, Target>,
    expired: Vec<String>,
}

// Project activity can stay unchanged while a target capability disappears.
// Send only the affected keys, scoped to this specific menu.
#[derive(Serialize)]
pub(super) struct ExpiredChoices {
    menu: Uuid,
    keys: Vec<String>,
}

enum Target {
    Palette(Vim9PaletteCommand),
    Query(Vim9SimpleQuery),
    Navigation(Vim9Command),
}

#[derive(Serialize)]
pub(crate) struct Choices {
    id: Uuid,
    scanning: bool,
    truncated: bool,
    quick_query: bool,
    entries: Vec<Choice>,
}

#[derive(Serialize)]
struct Choice {
    key: String,
    title: String,
    directory: bool,
    direct: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    preview: Option<String>,
    actions: Vec<FileActionChoice>,
    unavailable: Option<&'static str>,
}

#[derive(Serialize)]
struct FileActionChoice {
    key: String,
    label: String,
    shortcut: char,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
pub(super) struct Activity {
    root: String,
    workbench: Option<Workbench>,
    buffers: Vec<Buffer>,
    buffers_truncated: bool,
    build: Vim9Build,
    search: Vim9Search,
    quickfix: Vim9Quickfix,
    diagnostics: Vec<Vim9Diagnostic>,
    diagnostics_truncated: bool,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
struct Workbench {
    status: String,
    quick_query: bool,
    extended_query: bool,
    file_picker: bool,
    quickfix_results: bool,
    tests: bool,
    terminal_toggle: bool,
    terminal_new: bool,
    quick: Vec<QuickAction>,
    sections: Vec<Section>,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
struct QuickAction {
    #[serde(skip)]
    command: Vim9PaletteCommand,
    label: &'static str,
    unavailable: Option<&'static str>,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
struct Section {
    title: &'static str,
    query: &'static str,
    summary: String,
}

fn simple_active(state: &Vim9Snapshot) -> bool {
    let provider = &state.workbench;
    state.connected
        && provider.native
        && provider.provider == "simple"
        && state.window > 0
        && state.buffer > 0
        && provider.window == state.window
        && provider.buffer == state.buffer
        && provider.changedtick == state.changedtick
}

impl Workbench {
    fn read(state: &Vim9Snapshot) -> Option<Self> {
        if !simple_active(state) {
            return None;
        }
        let advertised = |action: Vim9WorkbenchAction| {
            state.capabilities.iter().any(|c| c == action.capability())
        };
        let quick = Vim9WorkbenchAction::QUICK_ACTIONS
            .into_iter()
            .filter(|(action, _)| advertised(*action))
            .map(|(action, label)| {
                let command = Vim9PaletteCommand::Workbench(action);
                QuickAction {
                    command,
                    label,
                    unavailable: command.unavailable_reason(state),
                }
            })
            .collect();
        Some(Self {
            status: state.workbench.status_text(),
            quick_query: Vim9SimpleQuery::supported(state),
            extended_query: Vim9SimpleQuery::extended(state),
            file_picker: Vim9SimpleQuery::parse("[", state).is_some(),
            quickfix_results: Vim9SimpleQuery::quickfix_results(state)
                && !state.quickfix.items.is_empty(),
            tests: Vim9WorkbenchAction::ALL.iter().any(|&action| {
                action.capability().starts_with("simple_test_") && advertised(action)
            }),
            terminal_toggle: advertised(Vim9WorkbenchAction::SimpleTerminalToggle),
            terminal_new: advertised(Vim9WorkbenchAction::SimpleTerminalNew),
            quick,
            sections: state
                .workbench
                .sections()
                .into_iter()
                .map(|s| Section {
                    title: s.title,
                    query: s.query,
                    summary: s.summary,
                })
                .collect(),
        })
    }
}

#[derive(Clone, PartialEq, Eq, Serialize)]
struct Buffer {
    #[serde(skip)]
    id: i64,
    name: String,
    current: bool,
    modified: bool,
}

#[derive(Clone, Serialize)]
pub(crate) struct ActivityUpdate {
    revision: u32,
    value: Arc<Activity>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Job {
    Workbench {
        revision: u32,
        source: Uuid,
        index: usize,
    },
    Search {
        query: String,
        #[serde(default)]
        case: Vim9SearchCase,
        #[serde(default)]
        regex: bool,
        #[serde(default)]
        whole_word: bool,
        #[serde(default)]
        glob: String,
    },
    Build {
        command: String,
    },
    SaveAndBuild {
        command: String,
    },
    CancelBuild,
    CancelSearch,
    NextProblem,
    PreviousProblem,
    Problem {
        revision: u32,
        index: usize,
    },
    Buffer {
        revision: u32,
        index: usize,
    },
    SaveAll,
    NextBuffer,
    PreviousBuffer,
    CloseBuffer,
    ReopenBuffer,
    Back,
    Forward,
}

impl Job {
    pub(super) fn command(
        self,
        state: &Vim9Snapshot,
        tools: &Tools,
        root: &Path,
    ) -> Result<Vim9Command, String> {
        let palette = match self {
            Self::Workbench {
                revision,
                source,
                index,
            } => {
                let action = tools
                    .seen(revision)?
                    .workbench
                    .as_ref()
                    .and_then(|wb| wb.quick.get(index))
                    .ok_or("Choose a current Simple action.")?;
                if !simple_active(state)
                    || !tools.source.as_ref().is_some_and(|(cursor, token)| {
                        *token == source && *cursor == Cursor::from(state)
                    })
                {
                    return Err("Vim's source position changed. Choose the action again.".into());
                }
                if let Some(reason) = action.unavailable {
                    return Err(reason.into());
                }
                action.command
            }
            Self::Search {
                query,
                case,
                regex,
                whole_word,
                glob,
            } => {
                valid_input(&query)?;
                if glob.len() > 4096 || glob.contains(['\0', '\r', '\n']) {
                    return Err("Enter a single file glob up to 4096 bytes.".into());
                }
                if state.search.running {
                    return Err("A project search is already running.".into());
                }
                return Ok(Vim9Command::SearchWithOptions {
                    query,
                    options: Vim9SearchOptions {
                        case,
                        regex,
                        whole_word,
                        glob,
                    },
                });
            }
            Self::Build { ref command } | Self::SaveAndBuild { ref command } => {
                valid_input(command)?;
                if state.build.running {
                    return Err("A Vim build is already running.".into());
                }
                return Ok(if matches!(self, Self::SaveAndBuild { .. }) {
                    Vim9Command::SaveAndBuild {
                        command: command.clone(),
                    }
                } else {
                    Vim9Command::Build {
                        command: command.clone(),
                    }
                });
            }
            Self::Problem { revision, index } => {
                let old = tools.seen(revision)?;
                if old.diagnostics != state.diagnostics || old.quickfix != state.quickfix {
                    return Err("Vim's diagnostic list changed. Select the result again.".into());
                }
                let row = old
                    .diagnostics
                    .get(index)
                    .ok_or("Choose a current diagnostic.")?;
                let file = root
                    .join(&row.filename)
                    .canonicalize()
                    .map_err(|e| e.to_string())?;
                if !file.starts_with(root) || !file.is_file() || row.line == 0 {
                    return Err("Use Vim to open diagnostics outside this project.".into());
                }
                return Ok(Vim9Command::Open {
                    path: file
                        .to_str()
                        .ok_or("The diagnostic path is not UTF-8.")?
                        .into(),
                    line: Some(row.line),
                    column: (row.column > 0).then_some(row.column),
                });
            }
            Self::Buffer { revision, index } => {
                let old = tools
                    .seen(revision)?
                    .buffers
                    .get(index)
                    .ok_or("Choose a listed buffer.")?;
                if old.id <= 0
                    || !state
                        .buffers
                        .iter()
                        .any(|b| b.id == old.id && b.name == old.name)
                {
                    return Err("Vim's buffer list changed. Select the buffer again.".into());
                }
                return Ok(Vim9Command::Buffer { buffer: old.id });
            }
            Self::SaveAll => Vim9PaletteCommand::SaveAll,
            Self::PreviousBuffer => Vim9PaletteCommand::PreviousBuffer,
            Self::NextBuffer => Vim9PaletteCommand::NextBuffer,
            Self::CloseBuffer => Vim9PaletteCommand::CloseCurrentBuffer,
            Self::ReopenBuffer => Vim9PaletteCommand::ReopenBuffer,
            Self::Back => Vim9PaletteCommand::NavigateBack,
            Self::Forward => Vim9PaletteCommand::NavigateForward,
            Self::CancelBuild => Vim9PaletteCommand::CancelBuild,
            Self::CancelSearch => Vim9PaletteCommand::CancelSearch,
            Self::NextProblem => Vim9PaletteCommand::NextDiagnostic,
            Self::PreviousProblem => Vim9PaletteCommand::PreviousDiagnostic,
        };
        palette.command(state).map_err(String::from)
    }
}

fn valid_input(value: &str) -> Result<(), String> {
    if value.trim().is_empty() || value.len() > 4096 || value.contains(['\0', '\r', '\n']) {
        Err("Enter a non-empty single line up to 4096 bytes.".into())
    } else {
        Ok(())
    }
}

impl Tools {
    // Keep cursor changes out of Activity so scrolling does not retransmit
    // diagnostics, job output and buffer lists on every frame.
    pub(super) fn source(&mut self, state: &Vim9Snapshot) -> Option<Uuid> {
        let current = simple_active(state).then(|| Cursor::from(state));
        // Retire the query even when a mode or capability change leaves
        // the source coordinates alone. Returning to Normal can't revive it.
        if let Some(menu) = &mut self.menu {
            if let Some(Target::Query(query)) = menu.actions.get(QUERY_KEY) {
                if current.is_none() || query.unavailable_reason(state).is_some() {
                    self.menu = None;
                    self.source = None;
                } else {
                    // Never rebuild the visible list on a poll. Expire only
                    // invalid targets, even if their old identity returns.
                    menu.actions.retain(|key, target| {
                        let expired = matches!(target, Target::Query(q)
                            if q.is_direct() && q.unavailable_reason(state).is_some());
                        if expired {
                            menu.expired.push(key.clone());
                        }
                        !expired
                    });
                }
            }
        }
        if self.source.as_ref().map(|(cursor, _)| cursor) != current.as_ref() {
            // A round trip back to the same cursor must not revive an old menu.
            if self.source.is_some()
                && self.menu.as_ref().is_some_and(|m| {
                    m.actions.values().any(|target| {
                        matches!(target, Target::Palette(Vim9PaletteCommand::Workbench(_)))
                    })
                })
            {
                self.menu = None;
            }
            self.source = current.map(|cursor| (cursor, Uuid::new_v4()));
        }
        self.source.as_ref().map(|(_, token)| *token)
    }

    pub(super) fn expired_choices(&self) -> Option<ExpiredChoices> {
        let menu = self.menu.as_ref()?;
        (!menu.expired.is_empty()).then(|| ExpiredChoices {
            menu: menu.id,
            keys: menu.expired.clone(),
        })
    }

    fn seen(&self, revision: u32) -> Result<&Activity, String> {
        self.activity
            .as_ref()
            .filter(|snapshot| snapshot.revision == revision)
            .map(|snapshot| snapshot.value.as_ref())
            .ok_or_else(|| "Vim's project view changed. Select the result again.".into())
    }

    pub(super) fn lookup(
        &mut self,
        root: &Path,
        state: &Vim9Snapshot,
        query: &str,
        folder: &str,
        refresh: bool,
        quick_source: Option<Uuid>,
    ) -> Result<Choices, String> {
        self.menu = None;
        if query.chars().nth(256).is_some()
            || query.contains(['\r', '\n', '\0'])
            || folder.len() > 4096
        {
            return Err("Invalid project query.".into());
        }
        if !state.connected {
            return Err("Vim's project bridge is disconnected.".into());
        }
        // A delayed lookup from a Simple picker must never turn into a
        // filename search because Vim switched sources or lost its provider.
        if quick_source.is_some()
            && (!Vim9SimpleQuery::supported(state) || self.source(state) != quick_source)
        {
            return Err("Vim's source changed. Find again.".into());
        }
        let mut menu = Menu {
            id: Uuid::new_v4(),
            source: Cursor::from(state),
            actions: BTreeMap::new(),
            expired: Vec::new(),
        };
        let mut result = Choices {
            id: menu.id,
            scanning: false,
            truncated: false,
            quick_query: false,
            entries: Vec::new(),
        };
        if let Some(filter) = vim9_palette_query(query) {
            menu.palette(&mut result, filter, state);
        } else if let Some(typed) = Vim9SimpleQuery::parse(query, state) {
            if quick_source.is_none() {
                return Err("Refresh the Simple picker before searching.".into());
            }
            result.quick_query = true;
            for row in typed.rows(state, SIMPLE_LIMIT) {
                let direct = row.is_direct();
                let key = if direct {
                    format!("simple-match-{}", result.entries.len())
                } else {
                    QUERY_KEY.into()
                };
                let unavailable = row.unavailable_reason(state);
                // Keep the preview and jump as separate one-shot actions. The
                // WebView receives only menu keys, never a source selector.
                let preview = row.peek(state).map(|peek| {
                    let key = format!("simple-preview-{}", result.entries.len());
                    menu.actions.insert(key.clone(), Target::Query(peek));
                    key
                });
                let actions = row
                    .file_actions(state)
                    .into_iter()
                    .filter_map(|action| {
                        let target = row.file_action(action, state)?;
                        let key =
                            format!("simple-action-{}-{}", result.entries.len(), action.key());
                        menu.actions.insert(key.clone(), Target::Query(target));
                        Some(FileActionChoice {
                            key,
                            label: action.label().into(),
                            shortcut: action.key(),
                        })
                    })
                    .collect();
                result.entries.push(Choice {
                    actions,
                    key: key.clone(),
                    title: row.title(),
                    directory: false,
                    direct,
                    preview,
                    unavailable,
                });
                if unavailable.is_none() {
                    menu.actions.insert(key, Target::Query(row));
                }
            }
        } else {
            if refresh {
                self.index = None;
            }
            let index = self
                .index
                .get_or_insert_with(|| Vim9ProjectIndex::start(root))
                .snapshot();
            if let Some(error) = &index.error {
                return Err(error.clone());
            }
            result.scanning = index.scanning;
            result.truncated = index.truncated;
            if query.trim().is_empty() {
                menu.directory(&mut result, &index, folder);
            } else {
                let parsed = index.quick_open_query(query)?;
                if parsed.current_buffer {
                    menu.navigation(&mut result, query, parsed.command(None)?);
                } else {
                    let files = index.matches(&parsed.file_query, MENU_LIMIT + 1);
                    result.truncated |= files.len() > MENU_LIMIT;
                    for file in files.iter().take(MENU_LIMIT) {
                        menu.navigation(&mut result, &file.relative, parsed.command(Some(file))?);
                    }
                }
            }
        }
        self.menu = Some(menu);
        Ok(result)
    }

    pub(super) fn choose(
        &mut self,
        root: &Path,
        state: &Vim9Snapshot,
        id: Uuid,
        key: &str,
    ) -> Result<Vim9Command, String> {
        let menu = self
            .menu
            .as_mut()
            .filter(|menu| menu.id == id)
            .ok_or("The project choices changed. Find again.")?;
        if !state.connected || menu.source != Cursor::from(state) {
            self.menu = None;
            return Err("Vim's source position changed. Find again.".into());
        }
        let target = menu
            .actions
            .remove(key)
            .ok_or("Choose an available result from the current project list.")?;
        self.menu = None;
        match target {
            Target::Palette(Vim9PaletteCommand::Workbench(_)) | Target::Query(_)
                if !simple_active(state) =>
            {
                Err("The Simple workbench changed. Find again.".into())
            }
            Target::Palette(command) => command.command(state).map_err(String::from),
            Target::Query(query) => query.command(state).map_err(String::from),
            Target::Navigation(command) => {
                if let Vim9Command::Open { path, .. } = &command {
                    let resolved = Path::new(path).canonicalize().map_err(|e| e.to_string())?;
                    if !resolved.starts_with(root) || !resolved.is_file() {
                        return Err(
                            "The selected file no longer belongs to the open Vim project.".into(),
                        );
                    }
                }
                Ok(command)
            }
        }
    }

    pub(super) fn activity(
        &mut self,
        root: &Path,
        state: &mut Vim9Snapshot,
        seen: u32,
    ) -> Result<Option<ActivityUpdate>, String> {
        let value = Activity {
            root: root.to_string_lossy().into_owned(),
            workbench: Workbench::read(state),
            buffers: mem::take(&mut state.buffers)
                .into_iter()
                .map(|b| Buffer {
                    id: b.id,
                    name: b.name,
                    current: b.current,
                    modified: b.modified,
                })
                .collect(),
            buffers_truncated: state.buffers_truncated,
            build: mem::take(&mut state.build),
            search: mem::take(&mut state.search),
            quickfix: mem::take(&mut state.quickfix),
            diagnostics: mem::take(&mut state.diagnostics),
            diagnostics_truncated: state.diagnostics_truncated,
        };
        if self.activity.as_ref().is_none_or(|a| *a.value != value) {
            let revision = self
                .activity
                .as_ref()
                .map_or(0, |a| a.revision)
                .checked_add(1)
                .ok_or("Vim project revision exhausted")?;
            self.activity = Some(ActivityUpdate {
                revision,
                value: Arc::new(value),
            });
        }
        Ok(self
            .activity
            .as_ref()
            .filter(|a| a.revision != seen)
            .cloned())
    }
}

impl Menu {
    fn palette(&mut self, result: &mut Choices, filter: &str, state: &Vim9Snapshot) {
        // Keep the shared ranking and disabled hints. File-menu limits would
        // otherwise hide the tail of the finite Simple catalog.
        let simple = simple_active(state);
        for command in vim9_palette_matches(filter, PALETTE_LIMIT + 1) {
            if !simple && matches!(command, Vim9PaletteCommand::Workbench(_)) {
                continue;
            }
            if result.entries.len() == PALETTE_LIMIT {
                result.truncated = true;
                break;
            }
            let title = command.title().to_owned();
            let unavailable = command.unavailable_reason(state);
            if unavailable.is_none() {
                self.actions.insert(title.clone(), Target::Palette(command));
            }
            result.entries.push(Choice {
                key: title.clone(),
                title,
                directory: false,
                direct: false,
                preview: None,
                actions: Vec::new(),
                unavailable,
            });
        }
    }

    fn navigation(&mut self, result: &mut Choices, title: &str, command: Vim9Command) {
        self.actions
            .insert(title.into(), Target::Navigation(command));
        result.entries.push(Choice {
            key: title.into(),
            title: title.into(),
            directory: false,
            direct: false,
            preview: None,
            actions: Vec::new(),
            unavailable: None,
        });
    }

    fn directory(&mut self, result: &mut Choices, index: &Vim9ProjectSnapshot, folder: &str) {
        let prefix = if folder.is_empty() {
            String::new()
        } else {
            format!("{folder}/")
        };
        // The bounded index is rooted in the file chosen by the user. Folder
        // names from the WebView only filter it and never initiate filesystem reads.
        let mut children = BTreeMap::new();
        for file in index.files.iter() {
            let Some(tail) = file.relative.strip_prefix(&prefix) else {
                continue;
            };
            match tail.split_once('/') {
                Some((name, _)) => {
                    children.insert((false, name), None);
                }
                None => {
                    children.insert((true, tail), Some(file));
                }
            }
        }
        result.truncated |= children.len() > MENU_LIMIT;
        for ((_, name), file) in children.into_iter().take(MENU_LIMIT) {
            if let Some(file) = file {
                if let Some(path) = file.path.to_str() {
                    self.navigation(
                        result,
                        name,
                        Vim9Command::Open {
                            path: path.into(),
                            line: None,
                            column: None,
                        },
                    );
                }
            } else {
                result.entries.push(Choice {
                    key: format!("{prefix}{name}"),
                    title: format!("{name}/"),
                    directory: true,
                    direct: false,
                    preview: None,
                    actions: Vec::new(),
                    unavailable: None,
                });
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_core::vim9::Vim9Buffer;

    fn simple() -> Vim9Snapshot {
        let mut state = Vim9Snapshot {
            connected: true,
            mode: "n".into(),
            buffer: 3,
            window: 1002,
            line: 8,
            column: 4,
            changedtick: 12,
            capabilities: vec![
                "simple_changes".into(),
                "unknown".into(),
                "simple_quick_open".into(),
            ],
            ..Default::default()
        };
        state.workbench.provider = "simple".into();
        state.workbench.native = true;
        state.workbench.window = state.window;
        state.workbench.buffer = state.buffer;
        state.workbench.changedtick = state.changedtick;
        state.workbench.git.head = "feature".into();
        state
    }

    #[test]
    fn simple_query_uses_one_bound_row_and_preserves_literal_unicode() {
        let mut state = simple();
        assert!(!Workbench::read(&state).unwrap().quick_query);
        state.capabilities.push("simple_quick_query".into());
        assert!(Workbench::read(&state).unwrap().quick_query);
        let root = Path::new(".");
        let mut tools = Tools::default();
        let source = tools.source(&state);
        for prefix in "@#!=~%^,;*".chars() {
            let input = format!(r#"{prefix}  你好 🐈 | "quoted" \:42:8 "#);
            let page = tools
                .lookup(root, &state, &input, "", false, source)
                .unwrap();
            assert!(page.quick_query && !page.scanning && !page.truncated);
            assert_eq!(page.entries.len(), 1);
            let choice = &page.entries[0];
            assert!(choice.title.contains("你好 🐈"));
            assert!(choice.unavailable.is_none());
            assert!(tools.choose(root, &state, page.id, &input).is_err());
            assert!(matches!(
                tools.choose(root, &state, page.id, &choice.key).unwrap(),
                Vim9Command::WorkbenchQuery {
                    query, window: 1002, buffer: 3, changedtick: 12, line: 8, column: 4
                } if query == input
            ));
            assert!(tools.choose(root, &state, page.id, &choice.key).is_err());
        }
        let palette = tools
            .lookup(root, &state, ">save", "", false, source)
            .unwrap();
        assert!(!palette.quick_query && !palette.entries.is_empty());
        assert!(tools.index.is_none());
    }

    #[test]
    fn extended_queries_follow_provider_capabilities_and_retire_inflight_lookups() {
        let root = Path::new(".");
        let mut tools = Tools::default();
        let mut state = simple();
        state.capabilities.push("simple_quick_query".into());
        assert!(!Workbench::read(&state).unwrap().extended_query);
        let legacy = tools.source(&state);
        state.capabilities.push("simple_quick_query_v2".into());
        assert!(Workbench::read(&state).unwrap().extended_query);
        let current = tools.source(&state);
        assert_ne!(current, legacy);
        for input in ["]main", "$fix", "+TODO", "&warning", "'config", "?format"] {
            let page = tools
                .lookup(root, &state, input, "", false, current)
                .unwrap();
            assert!(page.quick_query);
            assert!(matches!(
                tools.choose(root, &state, page.id, QUERY_KEY).unwrap(),
                Vim9Command::WorkbenchQuery { query, .. } if query == input
            ));
        }
        state.capabilities.pop();
        assert!(tools
            .lookup(root, &state, "$fix", "", false, current)
            .is_err());
        assert!(tools.index.is_none());
    }

    #[test]
    fn source_preview_is_bound_to_the_displayed_item_and_optional_protocol() {
        let mut state: Vim9Snapshot = serde_json::from_value(serde_json::json!({
            "connected": true, "mode":"n", "file":"/src/test.py", "root":"/src",
            "window":1001, "buffer":4, "line":1, "column":2, "changedtick":5, "line_count":24,
            "capabilities":["simple_quick_query","simple_quick_query_v3","simple_inspector",
                "simple_file_results","simple_file_items","simple_file_peek"],
            "file_items":[{"label":"test_login","detail":"test failed","kind":"test",
                "line":14,"column":5,"fingerprint":"a".repeat(64)}]
        }))
        .unwrap();
        let query = Vim9SimpleQuery::parse("[test", &state).unwrap();
        let rows = query.rows(&state, 9);
        assert_eq!(rows.len(), 2);
        assert!(rows[1].peek(&state).is_none());
        let preview = rows[0].peek(&state).unwrap();
        state.workbench.provider = "simple".into();
        state.workbench.native = true;
        state.workbench.window = state.window;
        state.workbench.buffer = state.buffer;
        state.workbench.changedtick = state.changedtick;
        let mut tools = Tools::default();
        let root = Path::new("/src");
        let source = tools.source(&state);
        let menu = tools
            .lookup(root, &state, "[test", "", false, source)
            .unwrap();
        let key = menu.entries[0].preview.as_ref().unwrap();
        assert_ne!(key, &menu.entries[0].key);
        assert!(menu.entries[1].preview.is_none());
        assert!(!serde_json::to_string(&menu)
            .unwrap()
            .contains("fingerprint"));
        let command = tools.choose(root, &state, menu.id, key).unwrap();
        assert_eq!(
            serde_json::to_value(command).unwrap()["action"],
            "workbench_peek"
        );
        assert!(tools.choose(root, &state, menu.id, key).is_err());
        let again = tools
            .lookup(root, &state, "[test", "", false, source)
            .unwrap();
        let mut no_peek = state.clone();
        no_peek.capabilities.retain(|id| id != "simple_file_peek");
        tools.source(&no_peek);
        assert_eq!(
            tools.expired_choices().unwrap().keys.as_slice(),
            std::slice::from_ref(key)
        );
        assert!(tools.choose(root, &state, again.id, key).is_err());
        assert!(matches!(
            tools.choose(root, &state, again.id, &again.entries[0].key),
            Ok(Vim9Command::WorkbenchPick { .. })
        ));
        let wire = serde_json::to_value(preview.command(&state).unwrap()).unwrap();
        assert_eq!(wire["action"], "workbench_peek");
        assert_eq!(wire["file_item"]["fingerprint"], "a".repeat(64));
        state.capabilities.retain(|id| id != "simple_file_peek");
        assert!(preview.command(&state).is_err());
        assert!(rows[0].peek(&state).is_none());
        assert!(rows[0].command(&state).is_ok());
    }

    #[test]
    fn file_action_menu_expires_old_handles_and_checks_live_capabilities() {
        let mut state: Vim9Snapshot = serde_json::from_value(serde_json::json!({
            "connected":true,"mode":"n","file":"/src/test.py","root":"/src",
            "window":1001,"buffer":4,"line":1,"column":2,"changedtick":5,"line_count":24,
            "capabilities":["simple_quick_query","simple_quick_query_v3","simple_inspector",
                "simple_file_results","simple_file_items","simple_file_peek","simple_file_actions",
                "simple_test_nearest","simple_debug_test"],
            "file_items":[{"label":"test_login","detail":"test failed","kind":"test",
                "line":14,"column":5,"fingerprint":"a".repeat(64),"actions":["run","debug"]}]
        }))
        .unwrap();
        state.workbench.provider = "simple".into();
        state.workbench.native = true;
        state.workbench.window = state.window;
        state.workbench.buffer = state.buffer;
        state.workbench.changedtick = state.changedtick;
        let root = Path::new("/src");
        let mut tools = Tools::default();
        let source = tools.source(&state);
        let old = tools
            .lookup(root, &state, "[test", "", false, source)
            .unwrap();
        assert_eq!(old.entries[0].actions.len(), 2);
        assert!(old.entries[1].actions.is_empty());
        let old_key = old.entries[0].actions[0].key.clone();
        let current = tools
            .lookup(root, &state, "[test", "", false, source)
            .unwrap();
        assert!(tools.choose(root, &state, old.id, &old_key).is_err());
        let key = &current.entries[0].actions[0].key;
        let command = tools.choose(root, &state, current.id, key).unwrap();
        let wire = serde_json::to_value(command).unwrap();
        assert_eq!(wire["action"], "workbench_file_action");
        assert_eq!(wire["operation"], "run");
        assert_eq!(wire["file_item"]["fingerprint"], "a".repeat(64));
        assert!(tools.choose(root, &state, current.id, key).is_err());
        let again = tools
            .lookup(root, &state, "[test", "", false, source)
            .unwrap();
        state.capabilities.retain(|id| id != "simple_file_actions");
        tools.source(&state);
        assert!(tools
            .choose(root, &state, again.id, &again.entries[0].actions[0].key)
            .is_err());
    }

    #[test]
    fn debug_menu_does_not_retarget_a_new_stop_on_the_same_source_line() {
        let root = Path::new("/project");
        let mut source = simple();
        let mut tools = Tools::default();
        source.capabilities.push("simple_debug_next".into());
        source.workbench.debug_phase = "paused".into();
        source.workbench.debug_epoch = 17;
        let first = tools.source(&source).unwrap();
        let menu = tools
            .lookup(root, &source, ">debug next", "", false, None)
            .unwrap();
        let step = menu
            .entries
            .iter()
            .find(|entry| entry.unavailable.is_none())
            .unwrap();
        source.workbench.debug_epoch += 1;
        assert_ne!(tools.source(&source), Some(first));
        assert!(tools.choose(root, &source, menu.id, &step.key).is_err());
    }

    #[test]
    fn tests_menu_binds_each_advertised_action_and_rechecks_on_activation() {
        let root = Path::new("/project");
        let mut state = simple();
        let mut tools = Tools::default();
        state.capabilities.push("simple_test_unknown".into());
        assert!(!Workbench::read(&state).unwrap().tests);
        assert!(tools.source(&state).is_some());
        let actions = Vim9WorkbenchAction::ALL
            .into_iter()
            .filter(|action| action.capability().starts_with("simple_test_"))
            .collect::<Vec<_>>();
        let count = if actions
            .iter()
            .any(|action| action.capability() == "simple_test_setup")
        {
            8
        } else {
            7
        };
        assert_eq!(actions.len(), count);
        for action in actions {
            state.capabilities.push(action.capability().into());
            assert!(Workbench::read(&state).unwrap().tests);
            let menu = tools
                .lookup(root, &state, ">tests ", "", false, None)
                .unwrap();
            assert_eq!(menu.entries.len(), count);
            let enabled: Vec<_> = menu
                .entries
                .iter()
                .filter(|row| row.unavailable.is_none())
                .collect();
            assert_eq!(enabled.len(), 1);
            assert_eq!(enabled[0].title, action.title());
            assert!(matches!(
                tools.choose(root, &state, menu.id, &enabled[0].key).unwrap(),
                Vim9Command::Workbench { command, window: 1002, buffer: 3, changedtick: 12, line: 8, column: 4 }
                    if command == action
            ));
            let select = |tools: &mut Tools| {
                tools
                    .lookup(root, &state, ">tests", "", false, None)
                    .unwrap()
                    .id
            };
            // A newer, equally capable Simple snapshot must never retarget
            // an action from the original menu to a different test.
            let edits: [fn(&mut Vim9Snapshot); 5] = [
                |s| s.window += 1,
                |s| s.buffer += 1,
                |s| s.changedtick += 1,
                |s| s.line += 1,
                |s| s.column += 1,
            ];
            for edit in edits {
                let mut newer = state.clone();
                edit(&mut newer);
                newer.workbench.window = newer.window;
                newer.workbench.buffer = newer.buffer;
                newer.workbench.changedtick = newer.changedtick;
                assert!(Workbench::read(&newer).unwrap().tests);
                let id = select(&mut tools);
                assert!(tools.choose(root, &newer, id, &enabled[0].key).is_err());
            }
            let id = select(&mut tools);
            let source = tools.source(&state);
            tools.source(&Vim9Snapshot {
                line: 9,
                ..state.clone()
            });
            assert_ne!(tools.source(&state), source);
            assert!(tools.choose(root, &state, id, &enabled[0].key).is_err());
            let id = select(&mut tools);
            state.capabilities.pop();
            assert!(tools.choose(root, &state, id, &enabled[0].key).is_err());
        }
        assert!(tools.index.is_none());
    }

    #[test]
    fn quickfix_choices_keep_list_identity_native_and_expire_in_place() {
        let root = Path::new("/project");
        let mut state = simple();
        state.root = "/project".into();
        state.file = "/project/main.rs".into();
        state.capabilities.extend([
            "simple_quick_query".into(),
            "simple_quick_query_v2".into(),
            "simple_finder_quickfix".into(),
        ]);
        let fingerprint = "a".repeat(64);
        state.quickfix = Vim9Quickfix {
            list_id: 24,
            changedtick: 7,
            count: 3,
            index: 1,
            items: vec![jterm_core::vim9::Vim9QuickfixItem {
                index: 3,
                file: "/project/tests/例.rs".into(),
                line: 8,
                column: 2,
                kind: "E".into(),
                text: "failed assertion".into(),
                fingerprint: fingerprint.clone(),
            }],
            ..Default::default()
        };
        let mut tools = Tools::default();
        let source = tools.source(&state);
        let lookup = |tools: &mut Tools, state: &Vim9Snapshot| {
            tools
                .lookup(root, state, "&failed", "", false, source)
                .unwrap()
        };
        assert!(!Workbench::read(&state).unwrap().quickfix_results);
        assert_eq!(lookup(&mut tools, &state).entries.len(), 1);
        state.capabilities.push("simple_quickfix_results".into());
        assert!(Workbench::read(&state).unwrap().quickfix_results);
        let activity = tools
            .activity(root, &mut state.clone(), 0)
            .unwrap()
            .unwrap();
        let summary = serde_json::to_value(activity).unwrap();
        assert_eq!(
            summary["value"]["quickfix"],
            serde_json::json!({
                "title":"", "source":"", "index":1, "count":3
            })
        );
        let page = lookup(&mut tools, &state);
        assert_eq!(page.entries.len(), 2);
        assert!(page.entries[0].direct);
        assert!(!serde_json::to_string(&page).unwrap().contains(&fingerprint));
        let command = tools
            .choose(root, &state, page.id, &page.entries[0].key)
            .unwrap();
        let wire = serde_json::to_value(command).unwrap();
        assert_eq!(wire["action"], "workbench_pick");
        assert_eq!(
            wire["quickfix"],
            serde_json::json!({
                "list_id":24, "changedtick":7, "index":3, "fingerprint":fingerprint
            })
        );
        let page = lookup(&mut tools, &state);
        state.quickfix.changedtick += 1;
        assert_eq!(tools.source(&state), source);
        assert_eq!(
            tools.expired_choices().unwrap().keys,
            [page.entries[0].key.clone()]
        );
        assert!(tools
            .choose(root, &state, page.id, &page.entries[0].key)
            .is_err());
        assert!(matches!(
            tools.choose(root, &state, page.id, QUERY_KEY).unwrap(),
            Vim9Command::WorkbenchQuery { query, .. } if query == "&failed"
        ));
        state.workbench.remote.connected = true;
        assert!(!Workbench::read(&state).unwrap().quickfix_results);
        assert_eq!(lookup(&mut tools, &state).entries.len(), 1);
        assert!(tools.index.is_none());
    }

    #[test]
    fn native_buffer_matches_keep_their_bound_target_and_an_explicit_picker() {
        let root = Path::new("/project");
        let mut state = simple();
        state.file = "/project/main.rs".into();
        state
            .capabilities
            .extend(["simple_quick_query".into(), "simple_buffers".into()]);
        state.buffers = (10..21)
            .map(|id| Vim9Buffer {
                id,
                name: format!("/project/lib{id}.rs"),
                modified: true,
                current: false,
            })
            .collect();
        let mut tools = Tools::default();
        let source = tools.source(&state);
        let lookup = |tools: &mut Tools, state: &Vim9Snapshot, text: &str| {
            tools.lookup(root, state, text, "", false, source).unwrap()
        };
        for query in ["%", "%missing"] {
            let page = lookup(&mut tools, &state, query);
            assert_eq!(page.entries.len(), 1);
            assert_eq!(page.entries[0].key, QUERY_KEY);
        }
        let page = lookup(&mut tools, &state, "%lib");
        assert_eq!(page.entries.len(), 9);
        assert!(page.entries[..8].iter().all(|row| row.direct));
        assert_eq!(page.entries[8].key, QUERY_KEY);
        let selected = &page.entries[1];
        let expected = state
            .buffers
            .iter()
            .find(|b| {
                selected
                    .title
                    .contains(Path::new(&b.name).file_name().unwrap().to_str().unwrap())
            })
            .unwrap()
            .clone();
        state.buffers.reverse();
        assert_eq!(tools.source(&state), source);
        assert!(tools.expired_choices().is_none());
        let command = tools.choose(root, &state, page.id, &selected.key).unwrap();
        let wire = serde_json::to_value(command).unwrap();
        assert_eq!(wire["action"], "workbench_pick");
        assert_eq!(wire["target_buffer"], expected.id);
        assert_eq!(wire["target_name"], expected.name);
        assert_eq!(wire["target_modified"], true);
        assert!(tools.choose(root, &state, page.id, QUERY_KEY).is_err());

        // A changed target cannot be revived by restoring its old metadata.
        let page = lookup(&mut tools, &state, "%lib10");
        state.buffers.last_mut().unwrap().modified = false;
        assert_eq!(tools.source(&state), source);
        state.buffers.last_mut().unwrap().modified = true;
        assert_eq!(tools.source(&state), source);
        let expired = tools.expired_choices().unwrap();
        assert_eq!(expired.menu, page.id);
        assert_eq!(expired.keys, [page.entries[0].key.clone()]);
        assert!(tools
            .choose(root, &state, page.id, &page.entries[0].key)
            .is_err());
        let page = lookup(&mut tools, &state, "%lib");
        assert!(tools.expired_choices().is_none());
        state.capabilities.retain(|s| s != "simple_buffers");
        assert_eq!(tools.source(&state), source);
        assert_eq!(tools.expired_choices().unwrap().keys.len(), 8);
        assert!(matches!(
            tools.choose(root, &state, page.id, QUERY_KEY).unwrap(),
            Vim9Command::WorkbenchQuery {query,..} if query == "%lib"
        ));
        assert!(tools.index.is_none());
    }

    #[test]
    fn native_problem_choice_revalidates_the_original_current_file_diagnostic() {
        let root = Path::new("/project");
        let mut state = simple();
        state.file = "/project/main.rs".into();
        state
            .capabilities
            .extend(["simple_quick_query".into(), "simple_problems".into()]);
        let diagnostic = Vim9Diagnostic {
            filename: state.file.clone(),
            line: 5,
            column: 3,
            kind: "W".into(),
            text: "unused 变量".into(),
        };
        state.diagnostics = vec![
            Vim9Diagnostic {
                filename: "/project/lib.rs".into(),
                ..diagnostic.clone()
            },
            diagnostic.clone(),
        ];
        let mut tools = Tools::default();
        let source = tools.source(&state);
        let lookup = |tools: &mut Tools, state: &Vim9Snapshot| {
            tools
                .lookup(root, state, "=unused", "", false, source)
                .unwrap()
        };
        let page = lookup(&mut tools, &state);
        assert_eq!(page.entries.len(), 2);
        assert!(page.entries[0].direct && page.entries[0].title.contains("变量"));
        state.diagnostics.reverse();
        let command = tools
            .choose(root, &state, page.id, &page.entries[0].key)
            .unwrap();
        let wire = serde_json::to_value(command).unwrap();
        assert_eq!(wire["action"], "workbench_pick");
        assert_eq!(
            wire["diagnostic"],
            serde_json::to_value(diagnostic).unwrap()
        );
        let page = lookup(&mut tools, &state);
        state.diagnostics[0].text = "unused replacement".into();
        assert!(tools
            .choose(root, &state, page.id, &page.entries[0].key)
            .is_err());
        assert!(tools.choose(root, &state, page.id, QUERY_KEY).is_err());
        assert!(tools.index.is_none());
    }

    #[test]
    fn stale_and_disabled_queries_never_fall_back_to_a_project_file() {
        let mut state = simple();
        state.capabilities.push("simple_quick_query".into());
        let root = Path::new(".");
        let mut tools = Tools::default();
        let source = tools.source(&state);
        let lookup = |tools: &mut Tools, state: &Vim9Snapshot, query: &str| {
            tools.lookup(root, state, query, "", false, source)
        };
        let page = lookup(&mut tools, &state, "@main").unwrap();
        state.line += 1;
        assert!(tools.choose(root, &state, page.id, QUERY_KEY).is_err());
        state.line -= 1;
        assert!(tools.choose(root, &state, page.id, QUERY_KEY).is_err());
        let invalid = lookup(&mut tools, &state, "@invalid\ttext").unwrap();
        assert!(invalid.quick_query && invalid.entries[0].unavailable.is_some());
        assert!(tools.choose(root, &state, invalid.id, QUERY_KEY).is_err());
        let full = format!("@{}", "🐈".repeat(255));
        assert!(lookup(&mut tools, &state, &full).unwrap().quick_query);
        assert!(lookup(&mut tools, &state, &(full + "x")).is_err());
        let page = lookup(&mut tools, &state, "!main").unwrap();
        state.capabilities.clear();
        assert!(tools.choose(root, &state, page.id, QUERY_KEY).is_err());
        assert!(lookup(&mut tools, &state, "@main").is_err());
        state.capabilities.push("simple_quick_query".into());
        state.column += 1;
        assert!(lookup(&mut tools, &state, "@main").is_err());
        state.column -= 1;
        assert!(lookup(&mut tools, &state, "@main").is_err());
        let fresh = tools.source(&state);
        let page = tools
            .lookup(root, &state, "@main", "", false, fresh)
            .unwrap();
        state.mode = "i".into();
        assert_ne!(tools.source(&state), fresh);
        state.mode = "n".into();
        assert!(tools.choose(root, &state, page.id, QUERY_KEY).is_err());
        assert!(tools.index.is_none());
    }

    #[test]
    fn terminal_key_ownership_tracks_each_published_action_on_the_current_source() {
        let mut state = simple();
        let wb = Workbench::read(&state).unwrap();
        assert!(!wb.terminal_toggle && !wb.terminal_new);
        state.capabilities = vec!["simple_terminal_toggle".into()];
        let wb = Workbench::read(&state).unwrap();
        assert!(wb.terminal_toggle && !wb.terminal_new);
        state.capabilities = vec!["simple_terminal_new".into()];
        let wb = Workbench::read(&state).unwrap();
        assert!(!wb.terminal_toggle && wb.terminal_new);
        state.workbench.changedtick += 1;
        assert!(Workbench::read(&state).is_none());
    }

    #[test]
    fn native_quick_actions_require_visible_capability_and_current_source() {
        let mut state = simple();
        let root = Path::new(".");
        let mut tools = Tools::default();
        let source = tools.source(&state).unwrap();
        assert_eq!(tools.source(&state), Some(source));
        let update = tools
            .activity(root, &mut state.clone(), 0)
            .unwrap()
            .unwrap();
        let wb = update.value.workbench.as_ref().unwrap();
        assert!(wb.status.contains("feature"));
        assert!(wb
            .sections
            .iter()
            .any(|s| s.query == ">simplegit" && s.summary.contains("feature")));
        assert_eq!(
            wb.quick.iter().map(|a| a.label).collect::<Vec<_>>(),
            ["Quick Open", "Changes"]
        );
        let revision = update.revision;
        let action = |index| Job::Workbench {
            revision,
            source,
            index,
        };
        assert!(matches!(
            action(1).command(&state, &tools, root).unwrap(),
            Vim9Command::Workbench {
                command: Vim9WorkbenchAction::SimpleChanges,
                window: 1002,
                buffer: 3,
                changedtick: 12,
                line: 8,
                column: 4
            }
        ));
        assert!(action(2).command(&state, &tools, root).is_err());
        assert!(Job::Workbench {
            revision,
            source: Uuid::new_v4(),
            index: 1
        }
        .command(&state, &tools, root)
        .is_err());
        assert!(serde_json::from_value::<Job>(serde_json::json!({
            "kind":"workbench","revision":revision,"source":source,"index":1,"command":"arbitrary"
        }))
        .is_err());
        for change in [
            Vim9Snapshot {
                mode: "c".into(),
                ..state.clone()
            },
            Vim9Snapshot {
                capabilities: vec![],
                ..state.clone()
            },
            Vim9Snapshot {
                connected: false,
                ..state.clone()
            },
            Vim9Snapshot {
                line: 9,
                ..state.clone()
            },
            Vim9Snapshot {
                column: 5,
                ..state.clone()
            },
            Vim9Snapshot {
                window: 1003,
                ..state.clone()
            },
            Vim9Snapshot {
                buffer: 4,
                ..state.clone()
            },
            Vim9Snapshot {
                changedtick: 13,
                ..state.clone()
            },
        ] {
            assert!(action(1).command(&change, &tools, root).is_err());
        }
        state.line += 1;
        assert_ne!(tools.source(&state), Some(source));
        assert!(tools
            .activity(root, &mut state.clone(), revision)
            .unwrap()
            .is_none());
        state.line -= 1;
        tools.source(&state);
        assert!(action(1).command(&state, &tools, root).is_err());
        state.workbench.native = false;
        assert!(tools.source(&state).is_none());
        assert!(tools
            .activity(root, &mut state, revision)
            .unwrap()
            .unwrap()
            .value
            .workbench
            .is_none());
    }

    #[test]
    fn command_menu_keeps_the_full_catalog_and_only_registers_enabled_targets() {
        let mut state = simple();
        for active in [true, false] {
            state.workbench.native = active;
            let id = Uuid::new_v4();
            let mut menu = Menu {
                id,
                source: Cursor::from(&state),
                actions: BTreeMap::new(),
                expired: Vec::new(),
            };
            let mut result = Choices {
                id,
                scanning: false,
                truncated: false,
                quick_query: false,
                entries: Vec::new(),
            };
            menu.palette(&mut result, "", &state);
            assert!(!result.truncated);
            assert!(result.entries.len() <= PALETTE_LIMIT);
            let enabled = menu
                .actions
                .values()
                .filter(|entry| matches!(entry, Target::Palette(Vim9PaletteCommand::Workbench(_))))
                .count();
            assert_eq!(enabled, if active { 2 } else { 0 });
            for command in Vim9WorkbenchAction::ALL {
                assert_eq!(
                    result
                        .entries
                        .iter()
                        .any(|row| row.title == command.title()),
                    active
                );
            }
            for row in result.entries {
                assert_eq!(
                    menu.actions.contains_key(&row.key),
                    row.unavailable.is_none()
                );
            }
            if active {
                let mut tools = Tools::default();
                tools.source(&state);
                tools.menu = Some(menu);
                state.column += 1;
                tools.source(&state);
                assert!(tools.menu.is_none());
            }
        }
    }

    #[test]
    fn search_settings_and_build_intent_are_passed_literally() {
        let tools = Tools::default();
        let state = Vim9Snapshot::default();
        let root = Path::new(".");
        let job=serde_json::from_value::<Job>(serde_json::json!({
            "kind":"search","query":"Vim.*", "case":"sensitive","regex":true,"whole_word":true,"glob":"src/**/*.rs"
        })).unwrap();
        assert!(matches!(job.command(&state,&tools,root).unwrap(),
            Vim9Command::SearchWithOptions{query,options} if query=="Vim.*"&&
            options.case==Vim9SearchCase::Sensitive&&options.regex&&options.whole_word&&options.glob=="src/**/*.rs"));
        let invalid = serde_json::from_value::<Job>(serde_json::json!({
            "kind":"search","query":"ok","glob":"**\n*.rs"
        }))
        .unwrap();
        assert!(invalid.command(&state, &tools, root).is_err());
        let build = Job::SaveAndBuild {
            command: "cargo check".into(),
        };
        assert!(
            matches!(build.command(&state,&tools,root).unwrap(),Vim9Command::SaveAndBuild{command} if command=="cargo check")
        );
    }

    #[test]
    fn stale_buffer_list_and_diagnostic_coordinates_cannot_retarget_a_click() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path();
        std::fs::write(root.join("note.txt"), "中x\n").unwrap();
        let mut state = Vim9Snapshot::default();
        state.buffers.push(Vim9Buffer {
            id: 44,
            name: "note.txt".into(),
            ..Default::default()
        });
        state.diagnostics.push(Vim9Diagnostic {
            filename: "note.txt".into(),
            line: 1,
            column: 4,
            ..Default::default()
        });
        let mut tools = Tools::default();
        let revision = tools
            .activity(root, &mut state.clone(), 0)
            .unwrap()
            .unwrap()
            .revision;
        let problem = || Job::Problem { index: 0, revision };
        let buffer = || Job::Buffer { index: 0, revision };
        assert!(matches!(
            problem().command(&state, &tools, root).unwrap(),
            Vim9Command::Open {
                line: Some(1),
                column: Some(4),
                ..
            }
        ));
        assert!(matches!(
            buffer().command(&state, &tools, root).unwrap(),
            Vim9Command::Buffer { buffer: 44 }
        ));
        state.diagnostics[0].column = 1;
        state.buffers[0].name = "elsewhere.txt".into();
        assert!(problem().command(&state, &tools, root).is_err());
        assert!(buffer().command(&state, &tools, root).is_err());
        let changed = tools
            .activity(root, &mut state.clone(), revision)
            .unwrap()
            .unwrap();
        assert_ne!(revision, changed.revision);
        assert!(problem().command(&state, &tools, root).is_err());
        assert!(buffer().command(&state, &tools, root).is_err());
    }

    #[test]
    fn diagnostic_click_never_opens_a_file_outside_the_selected_project() {
        let directory = tempfile::tempdir().unwrap();
        let root = directory.path().join("project");
        std::fs::create_dir(&root).unwrap();
        std::fs::write(directory.path().join("other"), "outside").unwrap();
        let mut state = Vim9Snapshot::default();
        state.diagnostics.push(Vim9Diagnostic {
            filename: "../other".into(),
            line: 1,
            column: 1,
            ..Default::default()
        });
        let mut tools = Tools::default();
        let revision = tools
            .activity(&root, &mut state.clone(), 0)
            .unwrap()
            .unwrap()
            .revision;
        assert!(Job::Problem { index: 0, revision }
            .command(&state, &tools, &root)
            .is_err());
    }
}
