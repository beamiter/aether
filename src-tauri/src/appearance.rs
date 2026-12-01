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
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    theme: String,
}

fn path() -> Result<PathBuf, String> {
    XdgEnvDirs
        .user_config_dir()
        .map(|dir| dir.join("aether/appearance.json"))
        .ok_or_else(|| "Cannot locate the user configuration directory.".into())
}

fn read_saved() -> Result<String, String> {
    let path = path()?;
    match read_bounded_private(&path, 4096) {
        Ok(bytes) => serde_json::from_str::<Saved>(&bytes)
            .map(|saved| saved.theme)
            .map_err(|_| "Cannot parse saved appearance settings.".into()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(DEFAULT.into()),
        Err(error) => Err(format!("Cannot read saved appearance settings: {error}")),
    }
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
        .and_then(|name| resolve(&name).ok().flatten())
        .as_ref()
        .map(colors)
}

fn appearance(selected: String, theme: Option<Theme>, diagnostics: Vec<String>) -> Appearance {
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
    }
}

#[tauri::command]
pub(crate) async fn read_appearance<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
) -> Result<Appearance, String> {
    crate::require_terminal_window(&window)?;
    tauri::async_runtime::spawn_blocking(|| {
        match read_saved().and_then(|name| resolve(&name).map(|theme| (name, theme))) {
            Ok((name, theme)) => appearance(name, theme, Vec::new()),
            Err(error) => appearance(DEFAULT.into(), None, vec![error]),
        }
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
        let path = path()?;
        ensure_private_directory(path.parent().unwrap()).map_err(|error| error.to_string())?;
        let bytes = serde_json::to_vec(&Saved {
            theme: theme.clone(),
        })
        .map_err(|error| error.to_string())?;
        let mut sessions = sessions.lock().map_err(|_| "Local sessions unavailable.")?;
        write_atomic_private(&path, &bytes)
            .map_err(|error| format!("Cannot save appearance: {error}"))?;
        sessions.set_terminal_colors(selected.as_ref().map(colors));
        drop(sessions);
        Ok(appearance(theme, selected, Vec::new()))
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
}
