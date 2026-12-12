//! Agent Workspace shell catalog and views backed by the shared native host.
use jterm_core::agent_workspace::{
    ConversationId, WorkspaceClient, WorkspaceCommand, WorkspaceEvent, WorkspaceReply,
};
use std::{
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};

#[cfg(all(target_os = "linux", feature = "eva-handoff-recovery"))]
mod attention_wake;
mod catalog;
mod chat;
#[cfg(target_os = "linux")]
pub(crate) mod eva_attention;
#[cfg(target_os = "linux")]
pub(crate) mod eva_projects;
mod missions;
mod native_tasks;
mod navigation;
mod queue;
mod remote;
mod terminal;
mod tools;
mod working_set;

#[cfg(target_os = "linux")]
pub(crate) use native_tasks::{eva_packet, Identity as EvaMaterialIdentity};

#[cfg(target_os = "linux")]
#[derive(PartialEq, Eq)]
pub(crate) struct EvaMaterialProof {
    pub identity: EvaMaterialIdentity,
    pub mission_revision: u64,
    pub packet: companion_host::WorkspaceContextPacket,
}

#[derive(Default)]
pub(crate) struct Workspace {
    catalog: Arc<Mutex<catalog::Catalog>>,
    navigation: Arc<Mutex<navigation::Navigator>>,
    terminal: Arc<Mutex<terminal::Views>>,
    chat: Arc<Mutex<chat::Chats>>,
    chat_renderer: AtomicU64,
    #[cfg(target_os = "linux")]
    eva_attention: Arc<Mutex<eva_attention::Attention>>,
    #[cfg(all(target_os = "linux", feature = "eva-handoff-recovery"))]
    attention_wake: attention_wake::AttentionWake,
    #[cfg(target_os = "linux")]
    eva_projects: Arc<Mutex<eva_projects::Projects>>,
    native: Arc<Mutex<native_tasks::Tasks>>,
    missions: Arc<Mutex<missions::Missions>>,
    tools: Arc<Mutex<tools::Tools>>,
    queue: Arc<Mutex<queue::Queue>>,
    remote: Arc<Mutex<remote::Viewer>>,
}

impl Workspace {
    pub(crate) fn retire_chat_renderer(&self) {
        let renderer = self.chat_renderer.fetch_add(1, Ordering::SeqCst) + 1;
        if renderer > 1 {
            // Releasing API control can wait on the host. Never wait for its
            // reply on the WebKit thread or while holding the terminal lock.
            let chat = self.chat.clone();
            tauri::async_runtime::spawn_blocking(move || {
                if let Ok(mut chat) = chat.lock() {
                    let _ = chat.enter_renderer(renderer);
                }
            });
        }
    }
}

#[cfg(target_os = "linux")]
impl Workspace {
    pub(crate) async fn reviewed_eva_materials(
        &self,
        identity: EvaMaterialIdentity,
        revision: u64,
        project: String,
        mission_revision: Option<u64>,
    ) -> Result<EvaMaterialProof, String> {
        super::run_bridge(self.native.clone(), move |tasks| {
            tasks.reviewed_eva_materials(identity, revision, project, mission_revision)
        })
        .await
    }

    pub(crate) fn with_eva_material_owner<T>(
        &self,
        identity: &EvaMaterialIdentity,
        run: impl FnOnce() -> Result<T, String>,
    ) -> Result<T, String> {
        let tasks = self
            .native
            .try_lock()
            .map_err(|_| "The native task view is busy.")?;
        tasks.check_material_selection(identity)?;
        run()
    }
}

#[cfg(all(target_os = "linux", feature = "eva-handoff-recovery"))]
impl Workspace {
    pub(crate) fn monitor_attention(&self, window: &gtk::ApplicationWindow) {
        self.attention_wake.install(window);
    }

    pub(crate) fn reset_attention_subscriber(&self) {
        self.attention_wake.clear();
    }
}

#[cfg(all(target_os = "linux", feature = "eva-handoff-recovery"))]
#[tauri::command]
pub(crate) fn workspace_attention_watch<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    stream: tauri::ipc::Channel<()>,
    workspace: tauri::State<'_, Workspace>,
) -> Result<(), String> {
    super::require_terminal_window(&window)?;
    workspace.attention_wake.subscribe(stream)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Cursor {
    generation: u32,
    before: String,
}

#[derive(serde::Serialize)]
pub(crate) struct Receipt<T> {
    request: u32,
    value: T,
}

fn admit(request: u32) -> Result<(), String> {
    if request == 0 {
        return Err("Invalid Workspace request identity".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn workspace_remote<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    action: remote::Action,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<remote::Response>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let disconnected = match &action {
        remote::Action::Disconnect { view } => Some(*view),
        _ => None,
    };
    let value = super::run_bridge(workspace.remote.clone(), move |viewer| {
        viewer.execute(action)
    })
    .await?;
    if let Some(view) = disconnected {
        super::run_bridge(workspace.terminal.clone(), move |views| {
            views.close_remote(view);
            Ok(())
        })
        .await?;
    }
    Ok(Receipt { request, value })
}

#[tauri::command]
pub(crate) async fn workspace_project_working_set<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    source: working_set::Source,
    root: String,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<working_set::View>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let remote = match &source {
        working_set::Source::Local => None,
        working_set::Source::Remote { view, host_id } => {
            let (view, host_id) = (*view, host_id.clone());
            Some(
                super::run_bridge(workspace.remote.clone(), move |viewer| {
                    viewer.working_set_host(view, &host_id)
                })
                .await?,
            )
        }
    };
    let selected = source.clone();
    let value =
        tauri::async_runtime::spawn_blocking(move || working_set::read(source, root, remote))
            .await
            .map_err(|error| error.to_string())??;
    // A disconnected or replaced host cannot publish a late snapshot into the
    // current selection. The query never holds the remote viewer's lock.
    if let working_set::Source::Remote { view, host_id } = selected {
        super::run_bridge(workspace.remote.clone(), move |viewer| {
            viewer.working_set_host(view, &host_id).map(|_| ())
        })
        .await?;
    }
    Ok(Receipt { request, value })
}

#[tauri::command]
#[allow(clippy::too_many_arguments)] // Tauri binds the reviewed scope as separate IPC fields.
pub(crate) async fn workspace_project_terminal<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    source: working_set::Source,
    root: String,
    revision: String,
    conversation: jterm_core::agent_workspace::ConversationId,
    epoch: String,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<working_set::TerminalView>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let remote = match &source {
        working_set::Source::Local => None,
        working_set::Source::Remote { view, host_id } => {
            let (view, host_id) = (*view, host_id.clone());
            Some(
                super::run_bridge(workspace.remote.clone(), move |viewer| {
                    viewer.working_set_host(view, &host_id)
                })
                .await?,
            )
        }
    };
    let selected = source.clone();
    let value = tauri::async_runtime::spawn_blocking(move || {
        working_set::read_terminal(source, root, revision, conversation, epoch, remote)
    })
    .await
    .map_err(|error| error.to_string())??;
    // A disconnected or replaced host cannot publish a late snapshot into the
    // current selection. The query never holds the remote viewer's lock.
    if let working_set::Source::Remote { view, host_id } = selected {
        super::run_bridge(workspace.remote.clone(), move |viewer| {
            viewer.working_set_host(view, &host_id).map(|_| ())
        })
        .await?;
    }
    Ok(Receipt { request, value })
}

fn request_host(
    client: &mut Option<WorkspaceClient>,
    command: WorkspaceCommand,
) -> Result<WorkspaceReply, String> {
    let client = client.get_or_insert_with(WorkspaceClient::new);
    let timeout = if matches!(&command, WorkspaceCommand::InspectNativeRepair { .. })
        || matches!(
            &command,
            WorkspaceCommand::ControlNative { action, .. }
                if matches!(action.as_ref(), jterm_core::agent_workspace::NativeAction::ApplyReviewedRepair { .. })
        ) {
        65
    } else {
        18
    };
    let request = client.send(command)?;
    let deadline = Instant::now() + Duration::from_secs(timeout);
    while Instant::now() < deadline {
        for WorkspaceEvent::Reply { request_id, result } in client.poll() {
            if request_id == request {
                return result;
            }
        }
        std::thread::sleep(Duration::from_millis(8));
    }
    Err("Workspace host did not confirm the request. Refresh to observe its state.".into())
}

#[tauri::command]
pub(crate) async fn workspace_native<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    action: native_tasks::Action,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<native_tasks::Reply>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    #[cfg(target_os = "linux")]
    if let native_tasks::Action::OpenEvaAttention { ticket } = &action {
        use crate::companion::work_card;
        let ticket = *ticket;
        let scope = work_card::attention_scope(&window).await?;
        let original = scope.clone();
        let snapshot = super::run_bridge(workspace.eva_attention.clone(), move |attention| {
            attention.verify(ticket, &original)
        })
        .await?;
        let tasks = workspace.native.clone();
        let value = work_card::with_attention_scope(&window, move |current| {
            if current != &scope {
                return Err("The terminal scope changed while opening the native task.".into());
            }
            tasks
                .try_lock()
                .map_err(|_| "The native task view is busy. Try again.")?
                .open_attention(snapshot)
        })
        .await?;
        return Ok(Receipt { request, value });
    }
    #[cfg(target_os = "linux")]
    let reserved = if let native_tasks::Action::SaveEvaDraft { operation_id, .. } = &action {
        let origin =
            crate::companion::work_card::reserve_handoff(&window, operation_id.clone()).await?;
        Some((operation_id.clone(), origin))
    } else {
        None
    };
    #[cfg(target_os = "linux")]
    let operation = reserved.as_ref().map(|(operation, _)| operation.clone());
    #[cfg(all(target_os = "linux", feature = "eva-handoff-recovery"))]
    let binding = reserved.map(
        |(operation_id, origin)| jterm_core::agent_task::EvaTaskBinding {
            operation_id,
            origin_host_id: origin.host_id,
            project_id: origin.project_id,
            origin_revision: origin.revision,
        },
    );
    let result = super::run_bridge(workspace.native.clone(), move |tasks| {
        #[cfg(all(target_os = "linux", feature = "eva-handoff-recovery"))]
        if let Some(binding) = binding {
            return tasks.execute_with_eva_binding(action, Some(binding));
        }
        tasks.execute(action)
    })
    .await;
    #[cfg(target_os = "linux")]
    {
        let report = match &result {
            Ok(native_tasks::Reply::Task { task }) => task.eva_report.clone(),
            _ => None,
        };
        crate::companion::work_card::report_task(&window, operation, report);
    }
    Ok(Receipt {
        request,
        value: result?,
    })
}

#[tauri::command]
pub(crate) async fn workspace_mission<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    choice: missions::Choice,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<missions::Reply>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let source = if let Some(identity) = choice.source().cloned() {
        Some(
            super::run_bridge(workspace.native.clone(), move |tasks| {
                tasks.inspect_selected(&identity)
            })
            .await?,
        )
    } else {
        None
    };
    let value = super::run_bridge(workspace.missions.clone(), move |missions| {
        missions.execute(choice, source)
    })
    .await?;
    Ok(Receipt { request, value })
}

#[tauri::command]
pub(crate) async fn workspace_tools<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    choice: tools::Choice,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<tools::Reply>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let conversation = if let Some(identity) = choice.scope().cloned() {
        Some(
            super::run_bridge(workspace.native.clone(), move |tasks| {
                tasks
                    .inspect_selected(&identity)
                    .map(|snapshot| snapshot.id)
            })
            .await?,
        )
    } else {
        None
    };
    let value = super::run_bridge(workspace.tools.clone(), move |tools| {
        tools.execute(choice, conversation)
    })
    .await?;
    Ok(Receipt { request, value })
}

#[tauri::command]
pub(crate) async fn workspace_queue<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    choice: queue::Choice,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<queue::View>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let source = if let Some(identity) = choice.source().cloned() {
        Some(
            super::run_bridge(workspace.native.clone(), move |tasks| {
                tasks
                    .inspect_selected(&identity)
                    .map(|snapshot| snapshot.id)
            })
            .await?,
        )
    } else {
        None
    };
    let value = super::run_bridge(workspace.queue.clone(), move |queue| {
        queue.execute(choice, source)
    })
    .await?;
    Ok(Receipt { request, value })
}

#[tauri::command]
pub(crate) async fn workspace_chat<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    action: chat::Action,
    workspace: tauri::State<'_, Workspace>,
    sessions: tauri::State<'_, Arc<Mutex<crate::LocalSessions>>>,
) -> Result<Receipt<chat::Reply>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let sessions = sessions.inner().clone();
    let renderer = workspace.chat_renderer.load(Ordering::SeqCst);
    let value = super::run_bridge(workspace.chat.clone(), move |chat| {
        chat.enter_renderer(renderer)?;
        chat.execute(action, &sessions)
    })
    .await?;
    Ok(Receipt { request, value })
}

#[tauri::command]
pub(crate) async fn workspace_navigation<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    action: navigation::Action,
    filters: navigation::Filters,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<navigation::Page>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    if crate::cli::launch_options().safe_mode {
        return Err("Workspace navigation is off in safe mode.".into());
    }
    let value = super::run_bridge(workspace.navigation.clone(), move |navigation| {
        navigation.execute(action, filters)
    })
    .await?;
    Ok(Receipt { request, value })
}

#[tauri::command]
pub(crate) async fn workspace_catalog<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    cursor: Option<Cursor>,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<catalog::Page>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let value = super::run_bridge(workspace.catalog.clone(), move |catalog| {
        catalog.page(cursor.map(|cursor| (cursor.generation, cursor.before)))
    })
    .await?;
    Ok(Receipt { request, value })
}

#[tauri::command]
pub(crate) async fn workspace_remove_cli<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    conversation: ConversationId,
    catalog_generation: u32,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<ConversationId>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let value = super::run_bridge(workspace.catalog.clone(), move |catalog| {
        catalog.remove(catalog_generation, conversation)
    })
    .await?;
    Ok(Receipt { request, value })
}

#[tauri::command]
pub(crate) async fn workspace_attach<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    conversation: ConversationId,
    catalog_generation: u32,
    from_navigation: Option<bool>,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<terminal::Attached>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let selection = conversation.clone();
    let source = if from_navigation == Some(true) {
        super::run_bridge(workspace.navigation.clone(), move |navigation| {
            navigation.source(catalog_generation, &selection)
        })
        .await?
    } else {
        super::run_bridge(workspace.catalog.clone(), move |catalog| {
            catalog.source(catalog_generation, &selection)
        })
        .await?
    };
    let value = super::run_bridge(workspace.terminal.clone(), move |views| {
        views.attach(request, conversation, &source)
    })
    .await?;
    Ok(Receipt { request, value })
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct ProjectTerminalSelection {
    source: working_set::Source,
    root: String,
    revision: String,
    conversation: ConversationId,
    epoch: String,
}

#[tauri::command]
pub(crate) async fn workspace_project_attach<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    selection: ProjectTerminalSelection,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<terminal::Attached>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let target = jterm_core::agent_workspace::ProjectTerminalTarget::new(
        &selection.root,
        &selection.revision,
        &selection.conversation,
        &selection.epoch,
    )?;
    let viewer = workspace.remote.clone();
    let value = super::run_bridge(workspace.terminal.clone(), move |views| {
        let remote = match &selection.source {
            working_set::Source::Local => None,
            working_set::Source::Remote { view, host_id } => {
                let host = viewer
                    .lock()
                    .map_err(|_| "Remote Workspace unavailable")?
                    .working_set_host(*view, host_id)?;
                Some((*view, host))
            }
        };
        let attached = views.attach(
            request,
            selection.conversation,
            &terminal::Source::Project { target, remote },
        )?;
        if let working_set::Source::Remote { view, host_id } = selection.source {
            let selected = viewer
                .lock()
                .map_err(|_| "Remote Workspace unavailable".to_string())
                .and_then(|viewer| viewer.working_set_host(view, &host_id));
            if let Err(error) = selected {
                views.close_remote(view);
                return Err(error);
            }
        }
        Ok(attached)
    })
    .await?;
    Ok(Receipt { request, value })
}

#[tauri::command]
pub(crate) async fn workspace_terminal<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    request: u32,
    identity: terminal::Identity,
    operation: terminal::Operation,
    workspace: tauri::State<'_, Workspace>,
) -> Result<Receipt<terminal::Reply>, String> {
    super::require_terminal_window(&window)?;
    admit(request)?;
    let value = super::run_bridge(workspace.terminal.clone(), move |views| {
        views.execute(request, &identity, operation)
    })
    .await?;
    Ok(Receipt { request, value })
}
