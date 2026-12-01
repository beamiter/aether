use crate::local_sessions::LocalSessions;
use std::sync::{Arc, Mutex};

#[tauri::command(rename_all = "snake_case")]
pub(crate) async fn configure_terminal_notifications<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    enabled: bool,
    threshold_ms: u64,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
) -> Result<(), String> {
    crate::require_terminal_window(&window)?;
    crate::run_bridge(sessions.inner().clone(), move |sessions| {
        sessions.configure_notifications(enabled, threshold_ms)
    })
    .await
}
