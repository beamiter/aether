//! Save a copy of the selected theme. Creating the file never applies it.
use super::{colors, resolve, Preview, Theme, DEFAULT};
use jterm_core::snapshot_file::ensure_private_directory;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, OpenOptions},
    io::Write,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::Path,
};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Draft {
    name: String,
    base: String,
    colors: [String; 19],
}

#[derive(Serialize)]
pub(crate) struct Created {
    name: String,
    preview: Preview,
}

fn build(draft: Draft) -> Result<Theme, String> {
    Theme::validate_custom_theme_name(&draft.name)?;
    if draft.name == DEFAULT || Theme::is_builtin(&draft.name) {
        return Err("Choose a name different from a built-in theme.".into());
    }
    let mut theme = resolve(&draft.base)?.unwrap_or_else(|| {
        // The default interface uses CSS instead of a built-in jterm theme.
        // Keep its UI colors when copying its terminal palette.
        let mut theme = Theme::builtin_dark();
        theme.ui.window_bg = [11, 16, 23];
        theme.ui.panel_bg = [22, 33, 51];
        theme.ui.text = [230, 237, 247];
        theme.ui.text_disabled = [164, 181, 205];
        theme.ui.border = [43, 60, 85];
        theme.tabbar.active_border = [133, 175, 255];
        theme
    });
    for (index, color) in draft.colors.iter().enumerate() {
        if color.len() != 7 || !color.starts_with('#') || !theme.set_editable_color(index, color) {
            return Err("Each color must use the form #RRGGBB.".into());
        }
    }
    theme.name = draft.name;
    Ok(theme)
}

fn open_directory(directory: &Path) -> Result<crate::directory_lock::DirectoryLock, String> {
    const ACCESS: &str = "The themes directory must be owned by you and writable only by you.";
    if !directory.try_exists().map_err(|_| ACCESS)? {
        ensure_private_directory(directory).map_err(|_| ACCESS)?;
    }
    let dir = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(directory)
        .map_err(|_| ACCESS)?;
    let metadata = dir.metadata().map_err(|_| ACCESS)?;
    // SAFETY: geteuid has no preconditions and only reads process credentials.
    if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o022 != 0 {
        return Err(ACCESS.into());
    }
    crate::directory_lock::DirectoryLock::try_acquire(dir)
        .map_err(|_| "Themes are being updated in another window. Try again.".into())
}

fn create(directory: &Path, draft: Draft) -> Result<Created, String> {
    let theme = build(draft)?;
    let dir = open_directory(directory)?;
    // The shared loader inspects the first 256 directory entries, including
    // unrelated files. Refuse a save that might not appear after a restart.
    if fs::read_dir(directory)
        .map_err(|_| "Cannot read the themes directory.")?
        .take(256)
        .count()
        >= 256
    {
        return Err("The themes directory has reached its limit of 256 entries.".into());
    }
    let toml = toml::to_string_pretty(&theme).map_err(|_| "Cannot encode this theme.")?;
    let mut temp = tempfile::NamedTempFile::new_in(directory)
        .map_err(|_| "Cannot create a file in the themes directory.")?;
    temp.write_all(toml.as_bytes())
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|_| "Cannot write this theme.")?;
    // Theme::save_custom_theme allows overwrites. The editor only offers
    // Save copy, so install the validated single component without replacing
    // a file or symlink that may have appeared after the dialog opened.
    let path = directory.join(format!("{}.toml", theme.name));
    temp.persist_noclobber(path)
        .map_err(|e| match e.error.kind() {
            std::io::ErrorKind::AlreadyExists => {
                "A file with this name already exists. Choose a new name."
            }
            _ => "Cannot save the new theme.",
        })?;
    dir.sync_all()
        .map_err(|_| "Theme created, but directory sync failed. Refresh themes.")?;
    Ok(Created {
        preview: colors(&theme).into(),
        name: theme.name,
    })
}

#[tauri::command]
pub(crate) async fn create_terminal_theme<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    draft: Draft,
) -> Result<Created, String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Err("Theme creation is disabled in safe mode.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let directory = Theme::custom_themes_dir().ok_or("Cannot locate the themes directory.")?;
        create(&directory, draft)
    })
    .await
    .map_err(|_| "The theme editor is unavailable.")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn draft(name: &str) -> Draft {
        let mut colors: [String; 19] = Theme::builtin_light()
            .editable_color_hexes()
            .try_into()
            .unwrap();
        colors[1] = "#f4e3d2".into();
        colors[18] = "#123ABC".into();
        Draft {
            name: name.into(),
            base: "light".into(),
            colors,
        }
    }

    #[test]
    fn private_copy_is_a_shared_theme_with_the_original_interface_and_all_edited_colors() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("themes");
        let receipt = create(&dir, draft("Paper 雪")).unwrap();
        let path = dir.join("Paper 雪.toml");
        assert_eq!(path.metadata().unwrap().mode() & 0o777, 0o600);
        assert_eq!(receipt.preview.background, (244, 227, 210));
        assert_eq!(receipt.preview.ansi[15], (18, 58, 188));
        let parsed = Theme::from_file(&path).unwrap();
        assert_eq!(parsed.name, receipt.name);
        assert_eq!(parsed.ui.text, Theme::builtin_light().ui.text);
        assert_eq!(
            parsed.editable_color_hexes(),
            draft("Paper 雪")
                .colors
                .map(|value| value.to_ascii_uppercase())
        );
        assert!(!tmp.path().join("appearance.json").exists());
    }

    #[test]
    fn invalid_names_bases_and_palettes_never_create_files() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("themes");
        for name in [
            "",
            "../escaped",
            "dark",
            DEFAULT,
            "unsafe\u{202e}name",
            " leading",
        ] {
            assert!(create(&dir, draft(name)).is_err());
        }
        let mut invalid = draft("copy");
        invalid.colors[7] = "#12345g".into();
        assert!(create(&dir, invalid).is_err());
        let mut missing = draft("copy");
        missing.base = "x".repeat(161);
        assert!(create(&dir, missing).is_err());
        assert!(!dir.exists());
        assert!(!tmp.path().join("escaped.toml").exists());
    }

    #[test]
    fn a_new_copy_never_overwrites_a_file_or_follows_a_symlink() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path();
        let saved = dir.join("old.toml");
        fs::write(&saved, b"keep original").unwrap();
        symlink(&saved, dir.join("link.toml")).unwrap();
        symlink(dir, dir.join("redirect")).unwrap();
        for name in ["old", "link"] {
            assert!(create(dir, draft(name)).is_err());
        }
        assert!(create(&dir.join("redirect"), draft("new")).is_err());
        assert_eq!(fs::read(saved).unwrap(), b"keep original");
        assert!(dir.join("link.toml").is_symlink());
        assert_eq!(fs::read_dir(dir).unwrap().count(), 3);
    }
}
