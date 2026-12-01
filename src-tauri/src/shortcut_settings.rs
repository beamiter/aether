use jterm_core::{
    keybindings::{is_unbind_token, parse},
    review_input::safe_inline_display,
};
use serde::Serialize;
use std::{
    collections::{btree_map::Entry, BTreeMap},
    fs::OpenOptions,
    io::{self, Read},
    os::unix::fs::OpenOptionsExt,
    path::Path,
};

const MAX_CONFIG_BYTES: u64 = 256 * 1024;

#[derive(Debug, PartialEq, Serialize)]
pub(crate) struct Binding {
    pub key: String,
    pub display: String,
    pub action: Option<String>,
}

#[derive(Default, Serialize)]
pub(crate) struct ShortcutSettings {
    path: String,
    // An unreadable or malformed file keeps the previous live bindings.
    bindings: Option<Vec<Binding>>,
    diagnostics: Vec<String>,
}

#[tauri::command]
pub(crate) async fn read_shortcut_settings<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
) -> Result<ShortcutSettings, String> {
    crate::require_terminal_window(&window)?;
    tauri::async_runtime::spawn_blocking(|| match crate::cli::keybindings_path() {
        Ok(path) => load(&path),
        Err(error) => ShortcutSettings {
            diagnostics: vec![error],
            ..ShortcutSettings::default()
        },
    })
    .await
    .map_err(|_| "Shortcut settings worker is unavailable.".into())
}

fn load(path: &Path) -> ShortcutSettings {
    let mut settings = ShortcutSettings {
        path: path.to_string_lossy().into_owned(),
        ..ShortcutSettings::default()
    };
    match read(path) {
        Ok(contents) => match parse_config(&contents) {
            Ok((bindings, diagnostics)) => {
                settings.bindings = Some(bindings);
                settings.diagnostics = diagnostics;
            }
            Err(error) => {
                let offset = error.span().map_or(0, |span| span.start);
                let preceding = &contents.as_bytes()[..offset.min(contents.len())];
                let line = 1 + preceding.iter().filter(|&&byte| byte == b'\n').count();
                settings.diagnostics.push(format!(
                    "Cannot parse shortcuts at line {line}. Use one quoted shortcut and action per entry."
                ));
            }
        },
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            settings.bindings = Some(Vec::new());
        }
        Err(error) => settings
            .diagnostics
            .push(format!("Cannot read shortcuts ({error}).")),
    }
    settings
}

pub(crate) fn check_path(path: &Path, require_file: bool) -> Vec<String> {
    if require_file && !path.exists() {
        return vec!["The keybindings file does not exist.".into()];
    }
    load(path).diagnostics
}

fn read(path: &Path) -> io::Result<String> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK)
        .open(path)?;
    if !file.metadata()?.is_file() {
        return Err(io::Error::other("expected a regular file"));
    }
    let mut contents = Vec::new();
    file.take(MAX_CONFIG_BYTES + 1).read_to_end(&mut contents)?;
    if contents.len() as u64 > MAX_CONFIG_BYTES {
        return Err(io::Error::other("file exceeds 256 KiB"));
    }
    String::from_utf8(contents).map_err(|_| io::Error::other("file is not valid UTF-8"))
}

fn parse_config(contents: &str) -> Result<(Vec<Binding>, Vec<String>), toml::de::Error> {
    let saved: BTreeMap<String, String> = toml::from_str(contents)?;
    let mut bindings = BTreeMap::new();
    let mut diagnostics = Vec::new();
    for (key, action) in saved {
        let Ok(chord) = parse(&key) else {
            diagnostics.push(format!(
                "Invalid shortcut {}.",
                safe_inline_display(&key, 80)
            ));
            continue;
        };
        let key = chord.canonical();
        let display = chord.display();
        let action = (!is_unbind_token(&action)).then_some(action);
        match bindings.entry(key.clone()) {
            Entry::Vacant(entry) => {
                entry.insert(Some(Binding {
                    key,
                    display,
                    action,
                }));
            }
            Entry::Occupied(mut entry) => {
                if entry
                    .get()
                    .as_ref()
                    .is_some_and(|binding| binding.action != action)
                {
                    diagnostics.push(format!("Conflicting entries for {display}."));
                    entry.insert(None);
                }
            }
        }
    }
    Ok((bindings.into_values().flatten().collect(), diagnostics))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn overrides_share_family_aliases_and_unbind_semantics() {
        let (bindings, diagnostics) = parse_config(
            r#""option+arrowleft" = "session:prev"
               "Ctrl+Shift+T" = "none"
               "control+shift+t" = "UNBIND"
               "super+plus" = "search:open""#,
        )
        .unwrap();
        assert!(diagnostics.is_empty());
        assert_eq!(bindings[0].key, "alt+left");
        assert_eq!(bindings[0].display, "Alt+Left");
        assert_eq!(bindings[1].action, None);
        assert_eq!(bindings[2].key, "super++");
    }

    #[test]
    fn bad_entries_do_not_pick_a_winner_and_bad_files_preserve_the_live_table() {
        let (bindings, diagnostics) = parse_config(
            r#""ctrl+t" = "session:new"
               "control+t" = "session:next"
               "F5" = "search:open""#,
        )
        .unwrap();
        assert_eq!(bindings.len(), 1);
        assert_eq!(bindings[0].key, "f5");
        assert_eq!(diagnostics.len(), 1);

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("keybindings.toml");
        assert_eq!(load(&path).bindings, Some(Vec::new()));
        std::fs::write(&path, "# test\n\"ctrl+\" = \"").unwrap();
        let invalid = load(&path);
        assert_eq!(invalid.bindings, None);
        assert!(invalid.diagnostics[0].contains("line 2"));
    }
}
