use crate::local_sessions::LocalSessions;
use jterm_core::{
    theme::Theme,
    workflows::{DirSources, XdgEnvDirs},
};
use jterm_engine::colors::{Rgb, TerminalDefaultColors};
use serde::{Deserialize, Serialize};
use std::{
    path::PathBuf,
    sync::{Arc, Mutex},
};

pub(crate) mod editor;
mod storage;
use storage::{read_saved_at, update_at};

const DEFAULT: &str = "aether-default";

#[derive(Serialize)]
pub(crate) struct Appearance {
    selected: String,
    themes: Vec<String>,
    previews: Vec<Preview>,
    editable_colors: Vec<&'static str>,
    theme: Option<Theme>,
    diagnostics: Vec<String>,
    preferences: crate::terminal_preferences::Preferences,
    organism_available: bool,
    #[cfg(target_os = "linux")]
    eva_startup: crate::companion::Startup,
    opacity: f64,
    opacity_status: Option<crate::window_opacity::Status>,
}

// Keep previews separate from live sessions. Browsing a theme must not
// change the terminal's dynamic color queries or a running TUI's palette.
#[derive(Serialize)]
struct Preview {
    foreground: Rgb,
    background: Rgb,
    cursor: Rgb,
    ansi: [Rgb; 16],
}

impl From<TerminalDefaultColors> for Preview {
    fn from(colors: TerminalDefaultColors) -> Self {
        Self {
            foreground: colors.foreground,
            background: colors.background,
            cursor: colors.cursor,
            ansi: colors.ansi,
        }
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Saved {
    theme: String,
    #[serde(default, serialize_with = "storage::compatible")]
    preferences: crate::terminal_preferences::Preferences,
    #[serde(default = "default_opacity")]
    opacity: f64,
    #[serde(skip)]
    warning: Option<&'static str>,
}
fn default_opacity() -> f64 {
    crate::window_opacity::DEFAULT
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
pub(crate) fn saved_preferences() -> crate::terminal_preferences::Preferences {
    read_saved()
        .map(|saved| saved.preferences)
        .unwrap_or_else(|_| {
            crate::terminal_preferences::Preferences::default().without_companions()
        })
}
pub(crate) fn saved_opacity() -> f64 {
    read_saved()
        .map(|saved| saved.opacity)
        .unwrap_or(default_opacity())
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
    opacity: f64,
) -> Appearance {
    let mut themes = vec![DEFAULT.to_owned()];
    let mut previews = vec![tauri_terminal_frame_bridge::WIRE_COLOR_DEFAULTS.into()];
    let builtin = Theme::available_themes()
        .into_iter()
        .filter_map(Theme::get_builtin);
    for candidate in builtin.chain(Theme::load_custom_themes()) {
        if !themes.contains(&candidate.name) {
            previews.push(colors(&candidate).into());
            themes.push(candidate.name);
        }
    }
    Appearance {
        selected,
        theme,
        themes,
        previews,
        editable_colors: if crate::cli::launch_options().safe_mode {
            Vec::new()
        } else {
            Theme::editable_color_labels()
        },
        diagnostics,
        preferences: if crate::cli::launch_options().safe_mode {
            preferences.without_companions()
        } else {
            preferences
        },
        organism_available: crate::organism::available(),
        #[cfg(target_os = "linux")]
        eva_startup: crate::companion::startup(),
        opacity,
        opacity_status: None,
    }
}

#[tauri::command]
pub(crate) async fn read_appearance<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
) -> Result<Appearance, String> {
    crate::require_terminal_window(&window)?;
    let mut settings = tauri::async_runtime::spawn_blocking(|| match read_saved() {
        Ok(saved) => match resolve(&saved.theme) {
            Ok(theme) => appearance(
                saved.theme,
                theme,
                saved.warning.into_iter().map(str::to_owned).collect(),
                saved.preferences,
                saved.opacity,
            ),
            Err(error) => appearance(
                DEFAULT.into(),
                None,
                std::iter::once(error)
                    .chain(saved.warning.map(str::to_owned))
                    .collect(),
                saved.preferences,
                saved.opacity,
            ),
        },
        Err(error) => appearance(
            DEFAULT.into(),
            None,
            vec![error],
            crate::terminal_preferences::Preferences::default().without_companions(),
            default_opacity(),
        ),
    })
    .await
    .map_err(|_| "Appearance worker is unavailable.".to_string())?;
    settings.opacity_status = Some(crate::window_opacity::inspect(window, settings.opacity).await?);
    Ok(settings)
}

#[tauri::command]
pub(crate) async fn set_appearance<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    theme: String,
) -> Result<Appearance, String> {
    crate::require_terminal_window(&window)?;
    let sessions = sessions.inner().clone();
    let mut settings = tauri::async_runtime::spawn_blocking(move || {
        let selected = resolve(&theme)?;
        let mut sessions = sessions.lock().map_err(|_| "Local sessions unavailable.")?;
        let (saved, ()) = update_at(&path()?, |saved| {
            saved.theme = theme.clone();
            Ok(())
        })?;
        sessions.set_terminal_colors(selected.as_ref().map(colors));
        drop(sessions);
        Ok::<_, String>(appearance(
            theme,
            selected,
            Vec::new(),
            saved.preferences,
            saved.opacity,
        ))
    })
    .await
    .map_err(|_| "Appearance worker is unavailable.".to_string())??;
    settings.opacity_status = Some(crate::window_opacity::inspect(window, settings.opacity).await?);
    Ok(settings)
}

#[tauri::command]
pub(crate) async fn set_terminal_preferences<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    preferences: crate::terminal_preferences::Preferences,
) -> Result<Appearance, String> {
    crate::require_terminal_window(&window)?;
    let sessions = sessions.inner().clone();
    let mut settings = tauri::async_runtime::spawn_blocking(move || {
        preferences.validate()?;
        let _sessions = sessions.lock().map_err(|_| "Local sessions unavailable.")?;
        let (saved, theme) = update_at(&path()?, |saved| {
            saved.preferences = preferences;
            resolve(&saved.theme)
        })?;
        Ok::<_, String>(appearance(
            saved.theme,
            theme,
            Vec::new(),
            saved.preferences,
            saved.opacity,
        ))
    })
    .await
    .map_err(|_| "Appearance worker is unavailable.".to_string())??;
    settings.opacity_status = Some(crate::window_opacity::inspect(window, settings.opacity).await?);
    Ok(settings)
}

#[tauri::command]
pub(crate) async fn set_window_opacity<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    sessions: tauri::State<'_, Arc<Mutex<LocalSessions>>>,
    opacity: f64,
) -> Result<Appearance, String> {
    crate::require_terminal_window(&window)?;
    crate::window_opacity::validate(opacity)?;
    let support = crate::window_opacity::inspect(window.clone(), opacity).await?;
    if !support.supported && opacity < 1.0 {
        return Err(support.message);
    }
    let sessions = sessions.inner().clone();
    let mut settings = tauri::async_runtime::spawn_blocking(move || {
        let _sessions = sessions.lock().map_err(|_| "Local sessions unavailable.")?;
        let (saved, theme) = update_at(&path()?, |saved| {
            saved.opacity = opacity;
            resolve(&saved.theme)
        })?;
        Ok::<_, String>(appearance(
            saved.theme,
            theme,
            Vec::new(),
            saved.preferences,
            saved.opacity,
        ))
    })
    .await
    .map_err(|_| "Appearance worker is unavailable.".to_string())??;
    settings.opacity_status = Some(crate::window_opacity::apply(window, opacity).await?);
    Ok(settings)
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_core::snapshot_file::write_atomic_private;
    #[test]
    fn preview_palette_follows_the_real_local_terminal_including_default_and_light() {
        let view = appearance(DEFAULT.into(), None, vec![], Default::default(), 1.0);
        assert_eq!(view.themes.len(), view.previews.len());
        assert_eq!(view.themes[0], DEFAULT);
        assert_eq!(view.previews[0].background, (0x11, 0x18, 0x20));
        for name in Theme::available_themes() {
            let index = view.themes.iter().position(|key| key == name).unwrap();
            let expected = colors(&resolve(name).unwrap().unwrap());
            let actual = &view.previews[index];
            assert_eq!(actual.ansi, expected.ansi);
            assert_eq!(actual.foreground, expected.foreground);
            assert_eq!(actual.background, expected.background);
            assert_eq!(actual.cursor, expected.cursor);
        }
    }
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
        assert_eq!(saved.opacity, 1.0);
        saved.opacity = 0.525;
        saved.preferences.font_size = 22;
        saved.preferences.local_shell = Some("/bin/sh".into());
        saved.preferences.scrollback_rows = 65536;
        update_at(&path, |current| {
            current.preferences = saved.preferences.clone();
            current.opacity = saved.opacity;
            Ok(())
        })
        .unwrap();
        let restarted = read_saved_at(&path).unwrap();
        assert_eq!(restarted.theme, DEFAULT);
        assert_eq!(restarted.preferences, saved.preferences);
        assert_eq!(restarted.opacity, 0.525);
        update_at(&path, |current| {
            current.theme = "Dracula".into();
            Ok(())
        })
        .unwrap();
        assert_eq!(read_saved_at(&path).unwrap().preferences, saved.preferences);
        assert_eq!(read_saved_at(&path).unwrap().opacity, 0.525);
        let invalid = serde_json::json!({"theme":DEFAULT,"opacity":0.01});
        write_atomic_private(&path, &serde_json::to_vec(&invalid).unwrap()).unwrap();
        assert!(read_saved_at(&path).is_err());
    }
}
