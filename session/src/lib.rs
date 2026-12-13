//! Aether's session API for the shared engine and Linux PTY runtime.
pub use jterm_engine::terminal::{HistoryPage, Terminal};
#[cfg(target_os = "linux")]
pub use jterm_runtime::pty_session::Session;
#[cfg(target_os = "linux")]
pub use jterm_runtime::runtime_wake::WakeSink;
#[cfg(target_os = "linux")]
pub use jterm_runtime::terminal_profile;

/// Shell conventions shared by block navigation, failure review and search.
#[cfg(target_os = "linux")]
pub fn is_command_failure(code: i32) -> bool {
    use jterm_runtime::exit_status::{interrupt_signal, is_job_stop};
    code != 0 && interrupt_signal(code).is_none() && !is_job_stop(code)
}
