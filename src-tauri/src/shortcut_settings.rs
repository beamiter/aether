use jterm_core::{
    keybindings::{is_unbind_token, parse},
    review_input::safe_inline_display,
};
use serde::Serialize;
use std::{
    collections::{btree_map::Entry, BTreeMap},
    fs::OpenOptions,
    io::{self, Read},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex},
};

const MAX_CONFIG_BYTES: u64 = 256 * 1024;
// Each line starts with a public palette ID, followed by any family aliases.
// The native workbench smoke compares all canonical IDs to the rendered
// Shortcuts dialog, including actions unavailable in the current pane.
const ACTIONS: &str = include_str!("shortcut_actions.txt");
static ACTION_IDS: LazyLock<BTreeMap<&str, &str>> = LazyLock::new(|| {
    let mut ids = BTreeMap::new();
    for line in ACTIONS.lines() {
        let mut words = line.split_ascii_whitespace();
        if let Some(id) = words.next() {
            ids.insert(id, id);
            ids.extend(words.map(|alias| (alias, id)));
        }
    }
    ids
});

#[derive(Clone, Debug, PartialEq, Serialize)]
pub(crate) struct Binding {
    pub key: String,
    pub display: String,
    pub action: Option<String>,
}

#[derive(Clone, Default, Serialize)]
pub(crate) struct ShortcutSettings {
    path: String,
    // An unreadable or malformed file keeps the previous live bindings.
    bindings: Option<Vec<Binding>>,
    diagnostics: Vec<String>,
}

#[derive(Clone, PartialEq, Eq)]
enum FileStamp {
    Missing,
    Regular {
        dev: u64,
        ino: u64,
        len: u64,
        mtime: i64,
        mtime_nsec: i64,
        // In-place copies can restore mtime. Permission changes also only
        // update the inode's change time.
        ctime: i64,
        ctime_nsec: i64,
    },
}

fn file_stamp(path: &Path) -> Option<FileStamp> {
    match std::fs::metadata(path) {
        Ok(meta) if meta.is_file() => Some(FileStamp::Regular {
            dev: meta.dev(),
            ino: meta.ino(),
            len: meta.len(),
            mtime: meta.mtime(),
            mtime_nsec: meta.mtime_nsec(),
            ctime: meta.ctime(),
            ctime_nsec: meta.ctime_nsec(),
        }),
        Ok(_) => None,
        Err(error) if error.kind() == io::ErrorKind::NotFound => Some(FileStamp::Missing),
        Err(_) => None,
    }
}

type ShortcutCache = Mutex<Option<(PathBuf, FileStamp, ShortcutSettings)>>;
static CACHED_SETTINGS: ShortcutCache = Mutex::new(None);

fn load_cached(path: &Path) -> ShortcutSettings {
    load_cached_with(path, &CACHED_SETTINGS, read)
}

fn load_cached_with(
    path: &Path,
    cache: &ShortcutCache,
    reader: impl FnOnce(&Path) -> io::Result<String>,
) -> ShortcutSettings {
    let stamp = file_stamp(path);
    if let (Some(stamp), Ok(guard)) = (&stamp, cache.lock()) {
        if let Some((cached_path, cached_stamp, settings)) = guard.as_ref() {
            if cached_path == path && cached_stamp == stamp {
                return settings.clone();
            }
        }
    }
    let contents = reader(path);
    // A temporary open/read failure can clear without touching the file.
    // Keep deterministic size, encoding and parse errors until it changes.
    let cacheable = match (&stamp, &contents) {
        (Some(FileStamp::Missing), Err(error)) => error.kind() == io::ErrorKind::NotFound,
        (Some(FileStamp::Regular { .. }), Err(error)) => error.kind() == io::ErrorKind::InvalidData,
        (Some(FileStamp::Regular { .. }), Ok(_)) => true,
        _ => false,
    };
    let settings = from_contents(path, contents);
    if let Ok(mut guard) = cache.lock() {
        *guard = stamp
            .filter(|_| cacheable)
            .map(|stamp| (path.to_path_buf(), stamp, settings.clone()));
    }
    settings
}

#[tauri::command]
pub(crate) async fn read_shortcut_settings<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
) -> Result<ShortcutSettings, String> {
    crate::require_terminal_window(&window)?;
    tauri::async_runtime::spawn_blocking(|| match crate::cli::keybindings_path() {
        Ok(path) => load_cached(&path),
        Err(error) => ShortcutSettings {
            diagnostics: vec![error],
            ..ShortcutSettings::default()
        },
    })
    .await
    .map_err(|_| "Shortcut settings worker is unavailable.".into())
}

fn load(path: &Path) -> ShortcutSettings {
    from_contents(path, read(path))
}

fn from_contents(path: &Path, contents: io::Result<String>) -> ShortcutSettings {
    let mut settings = ShortcutSettings {
        path: path.to_string_lossy().into_owned(),
        ..ShortcutSettings::default()
    };
    match contents {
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
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(io::Error::other("expected a regular file"));
    }
    let too_large = || io::Error::new(io::ErrorKind::InvalidData, "file exceeds 256 KiB");
    if meta.len() > MAX_CONFIG_BYTES {
        return Err(too_large());
    }
    // The file can grow after the metadata check.
    let mut contents = Vec::new();
    file.take(MAX_CONFIG_BYTES + 1).read_to_end(&mut contents)?;
    if contents.len() as u64 > MAX_CONFIG_BYTES {
        return Err(too_large());
    }
    String::from_utf8(contents)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "file is not valid UTF-8"))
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
        // Resolve aliases before comparing equivalent spellings of a chord.
        // Validate after resolving collisions so an invalid second entry
        // cannot accidentally enable the first one.
        let action = (!is_unbind_token(&action)).then(|| {
            ACTION_IDS
                .get(action.as_str())
                .map_or(action, |id| (*id).to_owned())
        });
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
    let bindings = bindings.into_values().flatten().filter(|binding| {
        let Some(action) = &binding.action else {
            return true;
        };
        if matches!(
            binding.key.as_str(),
            "ctrl+v" | "ctrl+shift+v" | "super+v" | "shift+insert"
        ) {
            diagnostics.push(format!(
                "{} belongs to the terminal clipboard.",
                binding.display
            ));
        } else if !ACTION_IDS.contains_key(action.as_str()) {
            diagnostics.push(format!(
                "{} has an unknown action. See Shortcuts for supported actions.",
                binding.display
            ));
        } else {
            return true;
        }
        false
    });
    Ok((bindings.collect(), diagnostics))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn same_size_edit_with_preserved_mtime_refreshes_the_live_binding() {
        use std::time::{Duration, Instant, UNIX_EPOCH};

        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("keybindings.toml");
        let file = std::fs::File::create(&path).unwrap();
        std::fs::write(&path, r#""F5" = "session:new""#).unwrap();
        file.set_modified(UNIX_EPOCH).unwrap();
        let change_time = || {
            let meta = file.metadata().unwrap();
            (meta.ctime(), meta.ctime_nsec())
        };
        let original = change_time();
        assert_eq!(load_cached(&path).bindings.unwrap()[0].key, "f5");

        std::fs::write(&path, r#""F6" = "session:new""#).unwrap();
        // Two writes can share one filesystem clock tick. Observe an actual
        // ctime change while restoring precisely the same mtime each time.
        let start = Instant::now();
        loop {
            file.set_modified(UNIX_EPOCH).unwrap();
            if change_time() != original {
                break;
            }
            assert!(start.elapsed() < Duration::from_secs(3));
            std::thread::sleep(Duration::from_millis(10));
        }
        assert_eq!(load_cached(&path).bindings.unwrap()[0].key, "f6");
    }

    #[test]
    fn transient_read_errors_retry_without_a_file_change() {
        let cache = Mutex::new(None);
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("keybindings.toml");
        std::fs::write(&path, r#""F5" = "session:new""#).unwrap();
        // A simulated open failure also works when tests run as root.
        let failed = load_cached_with(&path, &cache, |_| {
            Err(io::ErrorKind::PermissionDenied.into())
        });
        assert_eq!(failed.bindings, None);
        assert!(!failed.diagnostics.is_empty());
        let retry = load_cached_with(&path, &cache, read);
        assert_eq!(retry.bindings.unwrap()[0].key, "f5");
        assert!(retry.diagnostics.is_empty());
    }

    #[test]
    fn unchanged_bad_files_keep_the_diagnostic_without_repeated_reads() {
        let cache = Mutex::new(None);
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("keybindings.toml");
        let check_cached_error = |expected: &str| {
            let failed = load_cached_with(&path, &cache, read);
            assert_eq!(failed.bindings, None);
            assert!(failed.diagnostics[0].contains(expected));
            let hit = load_cached_with(&path, &cache, |_| panic!("unchanged file read again"));
            assert_eq!(hit.diagnostics, failed.diagnostics);
        };
        std::fs::File::create(&path)
            .unwrap()
            .set_len(MAX_CONFIG_BYTES + 1)
            .unwrap();
        check_cached_error("256 KiB");
        std::fs::write(&path, [0xff]).unwrap();
        check_cached_error("UTF-8");
        std::fs::write(&path, "F5 =").unwrap();
        check_cached_error("line 1");
        std::fs::write(&path, r#""F5" = "session:new""#).unwrap();
        let repaired = load_cached_with(&path, &cache, read);
        assert_eq!(repaired.bindings.unwrap()[0].key, "f5");
    }

    #[test]
    fn public_actions_and_compatibility_names_are_unambiguous() {
        assert_eq!(ACTIONS.split_ascii_whitespace().count(), ACTION_IDS.len());
        for (&name, &canonical) in ACTION_IDS.iter() {
            let config = format!(r#""F5" = "{name}""#);
            let (bindings, issues) = parse_config(&config).unwrap();
            assert!(issues.is_empty(), "{name}");
            assert_eq!(bindings[0].action.as_deref(), Some(canonical));
        }
        let (bindings, issues) = parse_config(
            r#""ctrl+a" = "open_ai_panel"
               "control+a" = "toggle_ai_panel"
               "F8" = "history_palette"
               "F9" = "open_workflows""#,
        )
        .unwrap();
        assert!(issues.is_empty());
        assert_eq!(bindings.len(), 3);
        assert_eq!(bindings[0].action.as_deref(), Some("workspace:api"));
        assert_eq!(bindings[1].action.as_deref(), Some("history:open"));
        assert_eq!(bindings[2].action.as_deref(), Some("workflow:open"));
    }

    #[test]
    fn invalid_actions_and_reserved_paste_chords_do_not_replace_live_bindings() {
        let (bindings, issues) = parse_config(
            r#""ctrl+t" = "session:typo"
               "ctrl+v" = "session:new"
               "Super+V" = "workspace:api"
               "shift+insert" = "session:ssh"
               "control+x" = "session:new"
               "ctrl+x" = "session:missing"
               "F5" = "none"
               "F8" = "ui:settings""#,
        )
        .unwrap();
        assert_eq!(bindings.len(), 2);
        assert_eq!(bindings[0].action, None);
        assert_eq!(bindings[1].action.as_deref(), Some("ui:settings"));
        assert_eq!(issues.len(), 5);
        assert_eq!(issues.iter().filter(|s| s.contains("clipboard")).count(), 3);
        assert!(issues.iter().any(|s| s.contains("unknown action")));
        assert!(issues.iter().any(|s| s.contains("Conflicting")));
        assert!(!issues.join(" ").contains("typo"));
    }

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
