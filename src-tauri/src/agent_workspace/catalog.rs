use jterm_core::{
    agent_sessions::{AgentSession, SessionCatalog, SessionLibrarySnapshot},
    agent_workspace::{
        ConversationId, ConversationKind, RuntimeState, WorkspaceCliCatalogIndex, WorkspaceClient,
        WorkspaceCommand, WorkspaceReply, WorkspaceRow,
    },
};
use std::collections::{HashMap, HashSet};

const PAGE_ROWS: usize = 32;

#[derive(Default)]
pub(super) struct Catalog {
    client: Option<WorkspaceClient>,
    sources: HashMap<ConversationId, AgentSession>,
    shown: HashMap<ConversationId, Availability>,
    generation: u32,
    next: Option<u64>,
}

#[derive(serde::Serialize)]
pub(crate) struct Page {
    generation: u32,
    rows: Vec<Row>,
    next_before: Option<String>,
}

#[derive(serde::Serialize)]
struct Row {
    id: ConversationId,
    title: String,
    provider: String,
    directory: String,
    status: &'static str,
    #[serde(flatten)]
    availability: Availability,
}

#[derive(Clone, Copy, serde::Serialize)]
struct Availability {
    reopenable: bool,
    removable: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    live_epoch: Option<uuid::Uuid>,
}

impl Catalog {
    pub(super) fn page(&mut self, cursor: Option<(u32, String)>) -> Result<Page, String> {
        let before = if let Some((generation, before)) = cursor {
            let before = before
                .parse::<u64>()
                .map_err(|_| "Invalid Workspace page cursor")?;
            if generation != self.generation || self.next != Some(before) {
                return Err("Workspace page changed; refresh the catalog".into());
            }
            Some(before)
        } else {
            self.discover()?;
            None
        };
        let WorkspaceReply::CatalogPage {
            rows, next_before, ..
        } = self.request(WorkspaceCommand::CatalogPage {
            before,
            limit: PAGE_ROWS,
        })?
        else {
            return Err("Unexpected Workspace catalog receipt".into());
        };
        let live = self.live(&rows)?;
        let rows = rows
            .into_iter()
            .filter(|row| row.kind == ConversationKind::Cli)
            .map(|row| {
                let availability = self.admit_cli(&row, &live);
                Row {
                    availability,
                    id: row.id,
                    title: row.title,
                    provider: row.provider,
                    directory: row.cwd,
                    status: row.runtime.label(),
                }
            })
            .collect();
        self.next = next_before;
        Ok(Page {
            generation: self.generation,
            rows,
            next_before: next_before.map(|before| before.to_string()),
        })
    }

    pub(super) fn generation(&self) -> u32 {
        self.generation
    }

    pub(super) fn discover(&mut self) -> Result<(), String> {
        let generation = self
            .generation
            .checked_add(1)
            .ok_or("Workspace catalog exhausted")?;
        let catalog = SessionCatalog::discover();
        let (index, rows) =
            WorkspaceCliCatalogIndex::prepare(&catalog, &SessionLibrarySnapshot::default());
        let admitted = rows.iter().map(|row| &row.id).collect::<HashSet<_>>();
        let sources = catalog
            .sessions
            .iter()
            .filter_map(|session| {
                let id = index.identity(session)?;
                admitted.contains(id).then(|| (id.clone(), session.clone()))
            })
            .collect();
        if !rows.is_empty() {
            match self.request(WorkspaceCommand::IndexSessions { sessions: rows })? {
                WorkspaceReply::Ack => {}
                _ => return Err("Unexpected Workspace index receipt".into()),
            }
        }
        self.sources = sources;
        self.shown.clear();
        self.generation = generation;
        self.next = None;
        Ok(())
    }

    fn live(
        &mut self,
        rows: &[WorkspaceRow],
    ) -> Result<HashMap<ConversationId, uuid::Uuid>, String> {
        let live = if rows.iter().any(|row| {
            row.kind == ConversationKind::Cli
                && matches!(row.runtime, RuntimeState::Running | RuntimeState::Attached)
        }) {
            match self.request(WorkspaceCommand::ListLiveTerminals)? {
                WorkspaceReply::LiveTerminals { sessions } => sessions
                    .into_iter()
                    .map(|session| {
                        uuid::Uuid::parse_str(&session.epoch)
                            .map(|epoch| (session.id, epoch))
                            .map_err(|_| "Workspace host returned an invalid live terminal epoch")
                    })
                    .collect::<Result<HashMap<_, _>, _>>()?,
                _ => return Err("Unexpected live Workspace terminal receipt".into()),
            }
        } else {
            HashMap::new()
        };
        Ok(live)
    }

    fn admit_cli(
        &mut self,
        row: &WorkspaceRow,
        live: &HashMap<ConversationId, uuid::Uuid>,
    ) -> Availability {
        let local = self.sources.contains_key(&row.id);
        let live_epoch = live.get(&row.id).copied();
        let availability = Availability {
            reopenable: !row.archived
                && row.runtime != RuntimeState::Conflict
                && (live_epoch.is_some() || (local && !row.runtime.is_live())),
            removable: local
                && live_epoch.is_none()
                && !row.runtime.is_live()
                && row.runtime != RuntimeState::Conflict,
            live_epoch,
        };
        if local || live_epoch.is_some() {
            self.shown.insert(row.id.clone(), availability);
        }
        availability
    }

    pub(super) fn index_cli(&mut self, rows: &[WorkspaceRow]) -> Result<(), String> {
        let live = self.live(rows)?;
        self.shown.clear();
        for row in rows.iter().filter(|row| row.kind == ConversationKind::Cli) {
            self.admit_cli(row, &live);
        }
        Ok(())
    }

    pub(super) fn can_resume(&self, id: &ConversationId) -> bool {
        self.shown.get(id).is_some_and(|entry| entry.reopenable)
    }

    pub(super) fn live_epoch(&self, id: &ConversationId) -> Option<uuid::Uuid> {
        self.shown.get(id)?.live_epoch
    }

    pub(super) fn source(
        &self,
        generation: u32,
        id: &ConversationId,
    ) -> Result<super::terminal::Source, String> {
        let availability = self.selected(generation, id)?;
        if !availability.reopenable {
            return Err("This Workspace conversation is unavailable to resume".into());
        }
        if let Some(epoch) = availability.live_epoch {
            return Ok(super::terminal::Source::Running(epoch));
        }
        Ok(super::terminal::Source::Recorded(
            self.recorded_source(id)?.clone(),
        ))
    }

    pub(super) fn remove(
        &mut self,
        generation: u32,
        id: ConversationId,
    ) -> Result<ConversationId, String> {
        let availability = self.selected(generation, &id)?;
        if !availability.removable {
            return Err("This Workspace conversation is unavailable to remove".into());
        }
        let source = self.recorded_source(&id)?.clone();
        let result = self.request(WorkspaceCommand::DeleteCliSession {
            id: id.clone(),
            session: Box::new(source),
        });
        // Refresh after a lost receipt too. The host may already have committed it.
        self.shown.clear();
        self.next = None;
        match result? {
            WorkspaceReply::Ack => Ok(id),
            _ => Err("Unexpected Workspace removal receipt".into()),
        }
    }

    fn selected(&self, generation: u32, id: &ConversationId) -> Result<Availability, String> {
        self.shown
            .get(id)
            .filter(|_| generation == self.generation)
            .copied()
            .ok_or_else(|| {
                "Workspace selection changed; refresh and select the conversation".into()
            })
    }

    fn recorded_source(&self, id: &ConversationId) -> Result<&AgentSession, String> {
        self.sources
            .get(id)
            .ok_or_else(|| "Workspace conversation no longer resolves to a local CLI source".into())
    }

    pub(super) fn request(&mut self, command: WorkspaceCommand) -> Result<WorkspaceReply, String> {
        super::request_host(&mut self.client, command)
    }
}
