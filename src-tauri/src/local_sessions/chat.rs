use jterm_core::chat_mode::{resolve_surface, ChatSessionState, ChatSurface};
use serde::Serialize;
use tauri_terminal_frame_bridge::{
    live::{close_work::RunningCommand, AlternateScrollView, LiveBridge, MouseView, SessionStatus},
    protocol_v4::Counter,
};

#[derive(Clone, PartialEq, Eq, Serialize)]
pub(crate) struct LocalShellStatus {
    #[serde(flatten)]
    shell: SessionStatus,
    chat: TerminalChatStatus,
    title_revision: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    mouse: Option<MouseView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    alternate_scroll: Option<AlternateScrollView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    history_oldest_row: Option<Counter>,
    inline_codex_history: bool,
    inline_agy_history: bool,
    fullscreen_codex: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    codex_image_generation: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pane_history_id: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Serialize)]
struct TerminalChatStatus {
    surface: &'static str,
    prompt: Option<Counter>,
    newest_completed: Option<Counter>,
    #[serde(skip_serializing_if = "Option::is_none")]
    offer_git_review: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    running: Option<RunningCommand>,
}

impl LocalShellStatus {
    pub(super) fn awaiting_foreground(&self) -> bool {
        self.chat.surface == "running" && self.chat.running.is_none()
    }

    pub(super) fn drained(&self) -> bool {
        self.shell.drained
    }

    pub(crate) fn read(bridge: &LiveBridge, epoch: u32) -> Result<Self, String> {
        let shell = bridge.status(epoch)?;
        let activity = bridge.command_activity(epoch)?;
        let surface = resolve_surface(ChatSessionState {
            shell_integration: shell.command_blocks_enabled,
            prompt_ready: activity.prompt.is_some() && !shell.exited,
            command_running: activity.running && !shell.exited,
            alternate_screen: activity.alternate_screen,
        });
        let prompt = activity
            .prompt
            .filter(|_| surface.allows_submit_affordance());
        let running = if matches!(surface, ChatSurface::Running) {
            bridge.running_command(epoch)
        } else {
            None
        };
        let surface = match surface {
            ChatSurface::Prompt => "prompt",
            ChatSurface::Running => "running",
            ChatSurface::Passthrough => "passthrough",
            ChatSurface::Fullscreen => "fullscreen",
        };
        Ok(Self {
            shell,
            title_revision: bridge.title_revision(epoch)?,
            mouse: bridge.mouse_view(epoch)?,
            alternate_scroll: bridge.alternate_scroll_view(epoch)?,
            history_oldest_row: bridge.history_oldest_row(epoch)?,
            inline_codex_history: bridge.inline_codex_history(epoch)?,
            inline_agy_history: matches!(surface, "running" | "passthrough")
                && bridge.inline_agy_history(epoch)?,
            fullscreen_codex: activity.alternate_screen && bridge.fullscreen_codex(epoch)?,
            // A shell running ssh has no local Codex process. Publish the
            // same alternate-screen marker as the managed SSH host, without
            // granting any of the local foreground-process capabilities.
            codex_image_generation: bridge
                .codex_image_context(epoch)?
                .map(|(_, generation)| generation.to_string()),
            pane_history_id: bridge.completed_pane_id().map(str::to_owned),
            chat: TerminalChatStatus {
                surface,
                prompt,
                newest_completed: bridge.completed_pane_cursor(epoch)?,
                offer_git_review: (surface == "prompt" && bridge.offer_git_review())
                    .then_some(true),
                running,
            },
        })
    }
}
