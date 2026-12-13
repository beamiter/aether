//! Project tools use the shared immutable file index and Vim's authenticated metadata.
use jterm_core::vim9::{
    vim9_palette_matches, vim9_palette_query, Vim9Build, Vim9Command, Vim9Diagnostic,
    Vim9PaletteCommand, Vim9ProjectIndex, Vim9ProjectSnapshot, Vim9Quickfix, Vim9Search,
    Vim9SearchCase, Vim9SearchOptions, Vim9Session, Vim9Snapshot,
};
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, mem, path::Path, sync::Arc};
use uuid::Uuid;

const MENU_LIMIT: usize = 64;

#[derive(Default)]
pub(super) struct Tools {
    index: Option<Vim9ProjectIndex>,
    menu: Option<Menu>,
    activity: Option<ActivityUpdate>,
}

#[derive(PartialEq, Eq)]
struct Cursor {
    window: i64,
    buffer: i64,
    changedtick: u64,
    line: u64,
    column: u64,
}
impl From<&Vim9Snapshot> for Cursor {
    fn from(s: &Vim9Snapshot) -> Self {
        Self {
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
}

enum Target {
    Palette(Vim9PaletteCommand),
    Navigation(Vim9Command),
}

#[derive(Serialize)]
pub(crate) struct Choices {
    id: Uuid,
    scanning: bool,
    truncated: bool,
    entries: Vec<Choice>,
}

#[derive(Serialize)]
struct Choice {
    key: String,
    title: String,
    directory: bool,
    unavailable: Option<&'static str>,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
pub(super) struct Activity {
    root: String,
    buffers: Vec<Buffer>,
    buffers_truncated: bool,
    build: Vim9Build,
    search: Vim9Search,
    quickfix: Vim9Quickfix,
    diagnostics: Vec<Vim9Diagnostic>,
    diagnostics_truncated: bool,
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
    fn seen(&self, revision: u32) -> Result<&Activity, String> {
        self.activity
            .as_ref()
            .filter(|snapshot| snapshot.revision == revision)
            .map(|snapshot| snapshot.value.as_ref())
            .ok_or_else(|| "Vim's project view changed. Select the result again.".into())
    }

    pub(super) fn lookup(
        &mut self,
        vim: &Vim9Session,
        query: &str,
        folder: &str,
        refresh: bool,
    ) -> Result<Choices, String> {
        self.menu = None;
        if query.chars().count() > 256 || query.contains(['\r', '\n', '\0']) || folder.len() > 4096
        {
            return Err("Invalid project query.".into());
        }
        let state = vim.snapshot();
        if !state.connected {
            return Err("Vim's project bridge is disconnected.".into());
        }
        let mut menu = Menu {
            id: Uuid::new_v4(),
            source: Cursor::from(&state),
            actions: BTreeMap::new(),
        };
        let mut result = Choices {
            id: menu.id,
            scanning: false,
            truncated: false,
            entries: Vec::new(),
        };
        if let Some(filter) = vim9_palette_query(query) {
            for command in vim9_palette_matches(filter, MENU_LIMIT) {
                let title = command.title().to_owned();
                result.entries.push(Choice {
                    key: title.clone(),
                    title: title.clone(),
                    directory: false,
                    unavailable: command.unavailable_reason(&state),
                });
                menu.actions.insert(title, Target::Palette(command));
            }
        } else {
            if refresh {
                self.index = None;
            }
            let index = self
                .index
                .get_or_insert_with(|| Vim9ProjectIndex::start(vim.root()))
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
        vim: &Vim9Session,
        id: Uuid,
        key: &str,
    ) -> Result<Vim9Command, String> {
        let menu = self
            .menu
            .as_mut()
            .filter(|menu| menu.id == id)
            .ok_or("The project choices changed. Find again.")?;
        let state = vim.snapshot();
        if !state.connected || menu.source != Cursor::from(&state) {
            return Err("Vim's source position changed. Find again.".into());
        }
        let target = menu
            .actions
            .remove(key)
            .ok_or("Choose an available result from the current project list.")?;
        self.menu = None;
        match target {
            Target::Palette(command) => command.command(&state).map_err(String::from),
            Target::Navigation(command) => {
                if let Vim9Command::Open { path, .. } = &command {
                    let resolved = Path::new(path).canonicalize().map_err(|e| e.to_string())?;
                    if !resolved.starts_with(vim.root()) || !resolved.is_file() {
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
    fn navigation(&mut self, result: &mut Choices, title: &str, command: Vim9Command) {
        self.actions
            .insert(title.into(), Target::Navigation(command));
        result.entries.push(Choice {
            key: title.into(),
            title: title.into(),
            directory: false,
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
