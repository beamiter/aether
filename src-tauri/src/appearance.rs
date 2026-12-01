use crate::local_sessions::LocalSessions;
use jterm_core::{
    snapshot_file::{ensure_private_directory, read_bounded_private, write_atomic_private},
    theme::Theme,
    workflows::{DirSources, XdgEnvDirs},
};
use jterm_engine::colors::TerminalDefaultColors;
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

const DEFAULT: &str = "aether-default";

#[derive(Serialize)]
pub(crate) struct Appearance {
    selected: String,
    themes: Vec<String>,
    theme: Option<Theme>,
    diagnostics: Vec<String>,
    preferences: crate::terminal_preferences::Preferences,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    theme: String,
    #[serde(default)]
    preferences: crate::terminal_preferences::Preferences,
}

fn path() -> Result<PathBuf, String> {
    XdgEnvDirs
        .user_config_dir()
        .map(|dir| dir.join("aether/appearance.json"))
        .ok_or_else(|| "Cannot locate the user configuration directory.".into())
}

fn read_saved() -> Result<Saved, String> {
    read_saved_at(&path()?)
}
fn read_saved_at(path: &std::path::Path) -> Result<Saved, String> {
    match read_bounded_private(path, 16_384) {
        Ok(bytes) => {
            let saved: Saved = serde_json::from_str(&bytes)
                .map_err(|_| "Cannot parse saved appearance settings.")?;
            saved.preferences.validate_stored()?;
            Ok(saved)
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Saved {
            theme: DEFAULT.into(),
            preferences: Default::default(),
        }),
        Err(error) => Err(format!("Cannot read saved appearance settings: {error}")),
    }
}
pub(crate) fn saved_preferences() -> crate::terminal_preferences::Preferences {
    read_saved()
        .map(|saved| saved.preferences)
        .unwrap_or_default()
}
fn save(saved: &Saved) -> Result<(), String> {
    save_at(&path()?, saved)
}
fn save_at(path: &std::path::Path, saved: &Saved) -> Result<(), String> {
    ensure_private_directory(path.parent().unwrap()).map_err(|error| error.to_string())?;
    let bytes = serde_json::to_vec(saved).map_err(|error| error.to_string())?;
    write_atomic_private(path, &bytes).map_err(|error| format!("Cannot save appearance: {error}"))
}

fn resolve(name: &str) -> Result<Option<Theme>, String> {
    if name == DEFAULT {
        return Ok(None);
    }
    if name.len() > 160 {
        return Err("Theme name is too long.".into());
    }
    Theme::get_theme(name)
        .map(Some)
        .ok_or_else(|| "Selected theme is unavailable. Refresh the theme list.".into())
}

pub(crate) fn colors(theme: &Theme) -> TerminalDefaultColors {
    let rgb = |value: [u8; 3]| (value[0], value[1], value[2]);
    TerminalDefaultColors {
        foreground: rgb(theme.terminal.foreground),
        background: rgb(theme.terminal.background),
        cursor: rgb(theme.terminal.cursor),
        ansi: theme.terminal.ansi_colors.map(rgb),
    }
}

pub(crate) fn saved_colors() -> Option<TerminalDefaultColors> {
    read_saved()
        .ok()
        .and_then(|saved| resolve(&saved.theme).ok().flatten())
        .as_ref()
        .map(colors)
}

fn appearance(
    selected: String,
    theme: Option<Theme>,
    diagnostics: Vec<String>,
    preferences: crate::terminal_preferences::Preferences,
) -> Appearance {
    let mut themes = vec![DEFAULT.into()];
    themes.extend(Theme::available_themes().into_iter().map(str::to_owned));
    for theme in Theme::load_custom_themes() {
        if !themes.contains(&theme.name) {
            themes.push(theme.name);
        }
    }
    Appearance {
        selected,
        theme,
        themes,
        diagnostics,
        preferences,
    }
}

#[tauri::command]
pub(crate) async fn read_appearance<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
) -> Result<Appearance, String> {
    crate::require_terminal_window(&window)?;
    tauri::async_runtime::spawn_blocking(|| match read_saved() {
        Ok(saved) => match resolve(&saved.theme) {
            Ok(theme) => appearance(saved.theme, theme, Vec::new(), saved.preferences),
            Err(error) => appearance(DEFAULT.into(), None, vec![error], saved.preferences),
        },
        Err(error) => appearance(DEFAULT.into(), None, vec![error], Default::default()),
    })
    .await
    .map_err(|_| "Appearance worker is unavailable.".into())
}

#[tauri::command]
pub(crate) async fn set_appearance<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    theme: String,
) -> Result<Appearance, String> {
    crate::require_terminal_window(&window)?;
    let sessions = sessions.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        let selected = resolve(&theme)?;
        let mut sessions = sessions.lock().map_err(|_| "Local sessions unavailable.")?;
        let saved = Saved {
            theme: theme.clone(),
            preferences: read_saved()?.preferences,
        };
        save(&saved)?;
        sessions.set_terminal_colors(selected.as_ref().map(colors));
        drop(sessions);
        Ok(appearance(theme, selected, Vec::new(), saved.preferences))
    })
    .await
    .map_err(|_| "Appearance worker is unavailable.".to_string())?
}

#[tauri::command]
pub(crate) async fn set_terminal_preferences<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    preferences: crate::terminal_preferences::Preferences,
) -> Result<Appearance, String> {
    crate::require_terminal_window(&window)?;
    let sessions = sessions.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        preferences.validate()?;
        let _sessions = sessions.lock().map_err(|_| "Local sessions unavailable.")?;
        let mut saved = read_saved()?;
        saved.preferences = preferences;
        let theme = resolve(&saved.theme)?;
        save(&saved)?;
        Ok(appearance(
            saved.theme,
            theme,
            Vec::new(),
            saved.preferences,
        ))
    })
    .await
    .map_err(|_| "Appearance worker is unavailable.".to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn shared_palette_conversion_preserves_all_channels() {
        let theme = Theme::builtin_dracula();
        let defaults = colors(&theme);
        assert_eq!(defaults.background, (40, 42, 54));
        assert_eq!(defaults.foreground, (248, 248, 242));
        assert_eq!(
            defaults.ansi[1],
            (
                theme.terminal.ansi_colors[1][0],
                theme.terminal.ansi_colors[1][1],
                theme.terminal.ansi_colors[1][2]
            )
        );
        assert!(resolve(DEFAULT).unwrap().is_none());
    }
    #[test]
    fn old_theme_files_migrate_and_preferences_persist_without_clobbering_theme() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir_in("/tmp").unwrap();
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let path = directory.path().join("appearance.json");
        write_atomic_private(&path, br#"{"theme":"aether-default"}"#).unwrap();
        let mut saved = read_saved_at(&path).unwrap();
        assert_eq!(saved.preferences, Default::default());
        saved.preferences.font_size = 22;
        saved.preferences.local_shell = Some("/bin/sh".into());
        saved.preferences.scrollback_rows = 65536;
        save_at(&path, &saved).unwrap();
        let mut restarted = read_saved_at(&path).unwrap();
        assert_eq!(restarted.theme, DEFAULT);
        assert_eq!(restarted.preferences, saved.preferences);
        restarted.theme = "Dracula".into();
        save_at(&path, &restarted).unwrap();
        assert_eq!(read_saved_at(&path).unwrap().preferences, saved.preferences);
    }
}
