use std::sync::{Mutex, OnceLock};
static DIRECTORY: OnceLock<Mutex<Option<tempfile::TempDir>>> = OnceLock::new();

pub(super) fn isolate() -> Result<std::path::PathBuf, String> {
    let directory = tempfile::Builder::new()
        .prefix("aether-safe-")
        .tempdir()
        .map_err(|e| e.to_string())?;
    for (name, leaf) in [
        ("HOME", "home"),
        ("XDG_CONFIG_HOME", "config"),
        ("XDG_CACHE_HOME", "cache"),
        ("XDG_DATA_HOME", "data"),
        ("XDG_STATE_HOME", "state"),
        ("XDG_CONFIG_DIRS", "system-config"),
    ] {
        let path = directory.path().join(leaf);
        std::fs::create_dir(&path).map_err(|e| e.to_string())?;
        std::env::set_var(name, path);
    }
    // Mesa workers can write shaders after WebKit exits and recreate the
    // temporary cache. Keep those shaders in memory for this safe-mode run.
    std::env::set_var("MESA_SHADER_CACHE_DISABLE", "true");
    for name in [
        "AETHER_CONFIG",
        "ENV",
        "BASH_ENV",
        "ZDOTDIR",
        "EVA_COMPANION_MODE",
        "EVA_COMPANION_SOCKET",
    ] {
        std::env::remove_var(name);
    }
    let root = directory.path().to_owned();
    DIRECTORY
        .set(Mutex::new(Some(directory)))
        .map_err(|_| "Safe mode already initialized.")?;
    // Wry can exit without returning from its event loop. Register before GTK
    // installs exit handlers so private storage is removed after toolkit teardown.
    if unsafe { libc::atexit(cleanup_at_exit) } != 0 {
        cleanup();
        return Err("Cannot register safe-mode cleanup.".into());
    }
    Ok(root)
}
extern "C" fn cleanup_at_exit() {
    cleanup();
}
pub(crate) fn cleanup() {
    if let Some(directory) = DIRECTORY.get() {
        if let Ok(mut slot) = directory.lock() {
            drop(slot.take());
        }
    }
}
