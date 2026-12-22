//! An independent snapshot for the persistent sidebar. Searching and changing
//! pages must not invalidate an open CLI removal review or a terminal lease.
use super::{catalog::Catalog, terminal::Source};
use jterm_core::{
    agent_workspace::{
        ConversationId, ConversationKind, RuntimeState, WorkspaceCommand, WorkspaceQuery,
        WorkspaceReply, WorkspaceRow, WorkspaceSearchIndex, WorkspaceSort,
    },
    review_input::{contains_visual_spoofing, safe_inline_display},
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashSet};

const PAGE: usize = 32;
const MAX_ROWS: usize = 4096;
const MAX_PROJECTS: usize = 256;

#[derive(Default)]
pub(super) struct Navigator {
    catalog: Catalog,
    generation: u32,
    snapshot: Option<Snapshot>,
}

// Projects span the full catalog, so filtering or paging never changes them.
// Retire them together with the search index on refresh or mutation.
struct Snapshot {
    index: WorkspaceSearchIndex,
    projects: Vec<String>,
}

impl Snapshot {
    fn new(rows: &[WorkspaceRow]) -> Self {
        let projects = rows
            .iter()
            .map(|row| row.cwd.as_str())
            .filter(|cwd| {
                !cwd.is_empty()
                    && cwd.len() <= 8192
                    && !contains_visual_spoofing(cwd)
                    && !cwd.chars().any(char::is_control)
            })
            .collect::<BTreeSet<_>>()
            .into_iter()
            .take(MAX_PROJECTS)
            .map(String::from)
            .collect();
        Self {
            index: WorkspaceSearchIndex::new(rows),
            projects,
        }
    }
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Action {
    Refresh,
    Sync,
    Filter {
        generation: u32,
    },
    Organize {
        generation: u32,
        id: ConversationId,
        change: Change,
    },
}

#[derive(Deserialize)]
#[serde(
    tag = "field",
    content = "value",
    rename_all = "snake_case",
    deny_unknown_fields
)]
pub(crate) enum Change {
    Pin(bool),
    Archive(bool),
    Rename(String),
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Activity {
    All,
    Running,
    Attention,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Library {
    Active,
    Archived,
    All,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Filters {
    query: String,
    project: Option<String>,
    kind: Option<ConversationKind>,
    // Keep this separate from query so toggling it never changes the user's
    // search terms, escaping or input limits.
    #[serde(default)]
    codex_cli: bool,
    library: Library,
    pinned: bool,
    activity: Activity,
    offset: usize,
}

#[derive(Serialize)]
pub(crate) struct Page {
    generation: u32,
    projects: Vec<String>,
    total: usize,
    attention: usize,
    running: usize,
    offset: usize,
    rows: Vec<Entry>,
}

#[derive(Serialize)]
struct Entry {
    id: ConversationId,
    #[serde(skip_serializing_if = "Option::is_none")]
    live_epoch: Option<uuid::Uuid>,
    kind: ConversationKind,
    title: String,
    provider: String,
    directory: String,
    status: String,
    attention: bool,
    running: bool,
    pinned: bool,
    archived: bool,
    available: bool,
}

impl Navigator {
    pub(super) fn execute(&mut self, action: Action, filters: Filters) -> Result<Page, String> {
        if filters.offset > MAX_ROWS
            || !filters.offset.is_multiple_of(PAGE)
            || filters.project.as_ref().is_some_and(|s| s.len() > 8192)
        {
            return Err("Invalid Workspace filters.".into());
        }
        let query = WorkspaceQuery::parse(&filters.query)?;
        match action {
            Action::Refresh => self.refresh(true)?,
            Action::Sync => self.refresh(self.snapshot.is_none())?,
            Action::Filter { generation } => {
                self.current(generation)?;
            }
            Action::Organize {
                generation,
                id,
                change,
            } => {
                let row = self.row(generation, &id)?;
                let command = match change {
                    Change::Pin(pinned) => WorkspaceCommand::Pin { id, pinned },
                    Change::Archive(archived) => {
                        if row.runtime.is_live() {
                            return Err("Stop the running session before archiving it.".into());
                        }
                        WorkspaceCommand::Archive { id, archived }
                    }
                    Change::Rename(title) => {
                        let title = title.trim();
                        if title.is_empty()
                            || title.len() > 256
                            || contains_visual_spoofing(title)
                            || title.chars().any(char::is_control)
                        {
                            return Err("Choose a visible name of up to 256 bytes.".into());
                        }
                        WorkspaceCommand::Rename {
                            id,
                            title: title.into(),
                        }
                    }
                };
                // A failed receipt can still mean the host committed the change.
                // Only a new snapshot can authorize another change in this case.
                self.snapshot = None;
                if !matches!(self.catalog.request(command)?, WorkspaceReply::Ack) {
                    return Err(
                        "Unexpected Workspace organization receipt. Refresh the list.".into(),
                    );
                }
                self.refresh(false)?;
            }
        }
        self.project(filters, &query)
    }

    fn refresh(&mut self, discover: bool) -> Result<(), String> {
        let generation = self
            .generation
            .checked_add(1)
            .ok_or("Workspace catalog exhausted")?;
        self.snapshot = None;
        if discover {
            self.catalog.discover()?;
        }
        let WorkspaceReply::Catalog { rows } = self.catalog.request(WorkspaceCommand::Refresh)?
        else {
            return Err("Unexpected Workspace catalog receipt.".into());
        };
        let mut ids = HashSet::new();
        if rows.len() > MAX_ROWS || rows.iter().any(|row| !ids.insert(&row.id)) {
            return Err("Invalid Workspace catalog snapshot.".into());
        }
        self.catalog.index_cli(&rows)?;
        self.snapshot = Some(Snapshot::new(&rows));
        self.generation = generation;
        Ok(())
    }

    fn current(&self, generation: u32) -> Result<&Snapshot, String> {
        self.snapshot
            .as_ref()
            .filter(|_| generation == self.generation)
            .ok_or_else(|| "The Workspace catalog changed. Refresh the list.".into())
    }

    fn row(&self, generation: u32, id: &ConversationId) -> Result<&WorkspaceRow, String> {
        self.current(generation)?
            .index
            .rows()
            .iter()
            .find(|row| row.id == *id)
            .ok_or_else(|| "The Workspace conversation is no longer available.".into())
    }

    pub(super) fn source(&self, generation: u32, id: &ConversationId) -> Result<Source, String> {
        let row = self.row(generation, id)?;
        if row.kind != ConversationKind::Cli || !self.available(row) {
            return Err("This Workspace terminal is unavailable.".into());
        }
        self.catalog.source(self.catalog.generation(), id)
    }

    fn available(&self, row: &WorkspaceRow) -> bool {
        !row.archived
            && match row.kind {
                ConversationKind::Cli => {
                    row.runtime != RuntimeState::Conflict && self.catalog.can_resume(&row.id)
                }
                ConversationKind::Api => row.id.0.starts_with("jterm:api:"),
                ConversationKind::Task => {
                    row.id.0.starts_with("jterm:task:") && row.facts.source_sequence.is_some()
                }
            }
    }

    fn project(&self, filters: Filters, query: &WorkspaceQuery) -> Result<Page, String> {
        let Snapshot { index, projects } = self.current(self.generation)?;
        let rows = index.rows();
        let mut attention = 0;
        let mut running = 0;
        let matches: Vec<_> = index
            .query(query, WorkspaceSort::PinnedFirst)
            .into_iter()
            .map(|i| &rows[i])
            .filter(|row| match filters.library {
                Library::Active => !row.archived || query.includes_archived(),
                Library::Archived => row.archived,
                Library::All => true,
            })
            .filter(|row| {
                filters.kind.is_none_or(|kind| kind == row.kind)
                    && (!filters.codex_cli
                        || (row.kind == ConversationKind::Cli
                            && row.provider.eq_ignore_ascii_case("Codex")))
                    && (!filters.pinned || row.pinned)
                    && filters
                        .project
                        .as_ref()
                        .is_none_or(|project| row.cwd == *project)
            })
            .filter(|row| {
                let needs = row.attention().is_some();
                let live = row.runtime.is_live();
                attention += usize::from(needs);
                running += usize::from(live);
                match filters.activity {
                    Activity::All => true,
                    Activity::Attention => needs,
                    Activity::Running => live,
                }
            })
            .collect();
        let total = matches.len();
        let offset = filters.offset.min(total.saturating_sub(1) / PAGE * PAGE);
        let rows = matches
            .into_iter()
            .skip(offset)
            .take(PAGE)
            .map(|row| Entry {
                id: row.id.clone(),
                live_epoch: self.catalog.live_epoch(&row.id),
                kind: row.kind,
                title: safe_inline_display(&row.title, 512),
                provider: safe_inline_display(&row.provider, 128),
                directory: safe_inline_display(&row.cwd, 512),
                status: safe_inline_display(&row.presentation().status_label, 160),
                attention: row.attention().is_some(),
                running: row.runtime.is_live(),
                pinned: row.pinned,
                archived: row.archived,
                available: self.available(row),
            })
            .collect();
        Ok(Page {
            generation: self.generation,
            projects: projects.clone(),
            total,
            attention,
            running,
            offset,
            rows,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_core::agent_workspace::WorkspaceFacts;

    fn row(index: u64) -> WorkspaceRow {
        WorkspaceRow {
            id: ConversationId(format!("jterm:api:{index}")),
            kind: ConversationKind::Api,
            title: "Same name".into(),
            provider: "API".into(),
            cwd: "/projects/alpha".into(),
            preview: "private message text".into(),
            updated_at_ms: index,
            archived: false,
            pinned: false,
            tags: vec!["feature".into()],
            runtime: RuntimeState::Idle,
            facts: WorkspaceFacts::default(),
        }
    }

    fn navigator(rows: &[WorkspaceRow]) -> Navigator {
        Navigator {
            snapshot: Some(Snapshot::new(rows)),
            generation: 7,
            ..Default::default()
        }
    }

    fn filters() -> Filters {
        Filters {
            query: String::new(),
            project: None,
            kind: None,
            codex_cli: false,
            library: Library::Active,
            activity: Activity::All,
            pinned: false,
            offset: 0,
        }
    }

    fn page(nav: &mut Navigator, filters: Filters) -> Page {
        nav.execute(Action::Filter { generation: 7 }, filters)
            .unwrap()
    }

    #[test]
    fn stable_pages_pin_first_and_clamp_the_last_page_after_a_filter_change() {
        let mut rows: Vec<_> = (0..70).map(row).collect();
        rows[0].pinned = true;
        rows[0].facts.interrupted = true;
        rows[1].runtime = RuntimeState::Running;
        rows[2].archived = true;
        let mut nav = navigator(&rows);
        let first = page(&mut nav, filters());
        assert_eq!((first.total, first.running, first.attention), (69, 1, 1));
        assert_eq!(first.rows.len(), PAGE);
        assert_eq!(first.rows[0].id, rows[0].id);
        assert_eq!(first.rows[1].id, rows[69].id);
        assert!(first.rows[0].attention);
        let last = page(
            &mut nav,
            Filters {
                offset: MAX_ROWS,
                ..filters()
            },
        );
        assert_eq!(last.offset, 64);
        assert_eq!(last.rows.len(), 5);
        assert_eq!(last.rows.last().unwrap().id, rows[1].id);
        let pinned = page(
            &mut nav,
            Filters {
                pinned: true,
                offset: PAGE,
                ..filters()
            },
        );
        assert_eq!((pinned.total, pinned.offset), (1, 0));
        assert_eq!(pinned.rows[0].id, rows[0].id);
        let archived = page(
            &mut nav,
            Filters {
                library: Library::Archived,
                ..filters()
            },
        );
        assert_eq!(archived.total, 1);
        assert!(!archived.rows[0].available);
        let all = page(
            &mut nav,
            Filters {
                library: Library::All,
                ..filters()
            },
        );
        assert_eq!(all.total, 70);
    }

    #[test]
    fn search_projects_kind_and_runtime_counts_use_the_same_snapshot() {
        let mut rows: Vec<_> = (0..5).map(row).collect();
        rows[0].cwd.push_str("-other");
        rows[1].kind = ConversationKind::Cli;
        rows[1].id = ConversationId("jterm:cli:v1:old".into());
        rows[2].runtime = RuntimeState::Attached;
        rows[3].facts.interrupted = true;
        rows[4].tags.clear();
        let mut nav = navigator(&rows);
        for (activity, expected) in [(Activity::Running, 2), (Activity::Attention, 3)] {
            let page = page(
                &mut nav,
                Filters {
                    query: "tag:feature title:\"same name\"".into(),
                    kind: Some(ConversationKind::Api),
                    project: Some("/projects/alpha".into()),
                    activity,
                    ..filters()
                },
            );
            assert_eq!(page.projects, ["/projects/alpha", "/projects/alpha-other"]);
            assert_eq!((page.total, page.running, page.attention), (1, 1, 1));
            assert_eq!(page.rows[0].id, rows[expected].id);
        }
        let page = page(
            &mut nav,
            Filters {
                query: "kind:cli".into(),
                ..filters()
            },
        );
        assert_eq!(page.total, 1);
        assert!(!page.rows[0].available);
        assert!(nav.source(7, &rows[1].id).is_err());
    }

    #[test]
    fn codex_scope_counts_only_exact_cli_matches_before_activity_and_paging() {
        let mut rows: Vec<_> = (0..40).map(row).collect();
        for (index, row) in rows.iter_mut().enumerate() {
            row.provider = "Codex".into();
            row.runtime = RuntimeState::Running;
            if index != 3 {
                row.kind = ConversationKind::Cli;
                row.id = ConversationId(format!("jterm:cli:v1:{index}"));
            }
        }
        rows[0].provider = "codex".into();
        rows[1].runtime = RuntimeState::Idle;
        rows[1].facts.interrupted = true;
        rows[2].tags.clear();
        rows[4].cwd.push_str("-other");
        rows[5].provider = "Codex Beta".into();
        rows[6].provider = "Claude".into();
        rows[7].kind = ConversationKind::Task;
        let mut nav = navigator(&rows);
        let result = page(
            &mut nav,
            Filters {
                query: "tag:feature".into(),
                project: Some("/projects/alpha".into()),
                codex_cli: true,
                activity: Activity::Running,
                offset: PAGE,
                ..filters()
            },
        );
        assert_eq!(
            (result.total, result.running, result.attention),
            (33, 33, 1)
        );
        assert_eq!(result.rows.len(), 1);
        assert_eq!(result.rows[0].id, rows[0].id);
    }

    #[test]
    fn display_does_not_send_previews_or_accept_spoofed_project_names() {
        let mut value = row(0);
        value.cwd = "/project/\u{202e}unsafe".into();
        value.title = format!("\n{}\u{0007}", "字".repeat(300));
        value.provider = "API\u{202e}".into();
        let mut nav = navigator(&[value]);
        let result = page(&mut nav, filters());
        assert!(result.projects.is_empty());
        let shown = &result.rows[0];
        assert!(shown.title.len() <= 512 && shown.title.ends_with('…'));
        assert!(!shown.title.contains('\n'));
        assert!(!contains_visual_spoofing(&shown.directory));
        assert!(!contains_visual_spoofing(&shown.provider));
        let json = serde_json::to_string(&result).unwrap();
        assert!(!json.contains("private message text"));
        assert!(!json.contains("preview"));
    }

    #[test]
    fn invalid_or_outdated_selections_are_rejected_before_talking_to_the_host() {
        let mut live = row(2);
        live.runtime = RuntimeState::Attached;
        let mut nav = navigator(&[row(1), live]);
        assert!(nav.row(6, &row(1).id).is_err());
        assert!(nav.row(7, &row(3).id).is_err());
        assert!(nav.source(7, &row(1).id).is_err());
        for (generation, id, change) in [
            (8, 1, Change::Pin(true)),
            (7, 3, Change::Pin(false)),
            (7, 1, Change::Rename(" \t".into())),
            (7, 1, Change::Rename("a\u{202e}b".into())),
            (7, 1, Change::Rename("字".repeat(86))),
            (7, 2, Change::Archive(true)),
        ] {
            let action = Action::Organize {
                generation,
                id: row(id).id,
                change,
            };
            assert!(nav.execute(action, filters()).is_err());
        }
        for invalid in [
            Filters {
                offset: 1,
                ..filters()
            },
            Filters {
                offset: MAX_ROWS + PAGE,
                ..filters()
            },
            Filters {
                project: Some("x".repeat(8193)),
                ..filters()
            },
            Filters {
                query: "provider:".into(),
                ..filters()
            },
        ] {
            assert!(nav
                .execute(Action::Filter { generation: 7 }, invalid)
                .is_err());
        }
        assert_eq!(page(&mut nav, filters()).total, 2);
    }
}
