//! Keep the four terminal preferences understood by prior versions in
//! appearance.json. Their strict reader rejects an entire file on any extra
//! field, including the user's shell path. Workbench preferences are independent.
use super::{default_opacity, Saved, DEFAULT};
use crate::{organism, terminal_preferences::Preferences};
use jterm_core::{
    atomic_file::AtomicWriteOutcome,
    snapshot_file::{
        ensure_private_directory, read_bounded_private, write_atomic_private_detailed,
    },
};
use serde::{Deserialize, Serialize, Serializer};
use std::{fs::File, io, path::Path};

const WORKBENCH: &str = "workbench.json";
const INVALID: &str =
    "Cannot read private workbench.json. Saved Vim and companion settings are unavailable.";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
struct Options {
    vim_workbench: bool,
    shared_eva: bool,
    organism: organism::Settings,
}

impl Default for Options {
    fn default() -> Self {
        Self::from(&Preferences::default())
    }
}

// The old writer always stored both of these fields and omitted shared_eva
// to encode false. Honor that choice when upgrading an existing profile.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct LegacyOptions {
    vim_workbench: bool,
    organism: organism::Settings,
}

fn read_options(raw: &str) -> Option<Options> {
    if let Ok(old) = serde_json::from_str::<LegacyOptions>(raw) {
        return Some(Options {
            vim_workbench: old.vim_workbench,
            shared_eva: false,
            organism: old.organism,
        });
    }
    serde_json::from_str(raw).ok()
}

impl From<&Preferences> for Options {
    fn from(value: &Preferences) -> Self {
        Self {
            vim_workbench: value.vim_workbench,
            shared_eva: value.shared_eva,
            organism: value.organism,
        }
    }
}

pub(super) fn compatible<S: Serializer>(
    prefs: &Preferences,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    use serde::ser::SerializeStruct;
    let mut fields = serializer.serialize_struct("Preferences", 4)?;
    fields.serialize_field("font_family", &prefs.font_family)?;
    fields.serialize_field("font_size", &prefs.font_size)?;
    fields.serialize_field("local_shell", &prefs.local_shell)?;
    fields.serialize_field("scrollback_rows", &prefs.scrollback_rows)?;
    fields.end()
}

fn optional(path: &Path) -> io::Result<Option<String>> {
    match read_bounded_private(path, 16_384) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

fn decode(path: &Path, text: Option<&str>) -> Result<(Saved, Options), String> {
    let mut saved = match text {
        Some(text) => serde_json::from_str::<Saved>(text)
            .map_err(|_| "Cannot parse saved appearance settings.")?,
        None => Saved {
            theme: DEFAULT.into(),
            preferences: Default::default(),
            opacity: default_opacity(),
            warning: None,
        },
    };
    saved.preferences.validate_stored()?;
    crate::window_opacity::validate(saved.opacity)?;
    let options = match optional(&path.with_file_name(WORKBENCH)) {
        Ok(None) => return Ok((saved, Options::default())),
        Ok(Some(raw)) => read_options(&raw),
        Err(_) => None,
    };
    let options = options.unwrap_or_else(|| {
        saved.warning = Some(INVALID);
        Options::from(&Preferences::default().without_companions())
    });
    saved.preferences.vim_workbench = options.vim_workbench;
    saved.preferences.shared_eva = options.shared_eva;
    saved.preferences.organism = options.organism;
    Ok((saved, options))
}

fn read_base(path: &Path) -> Result<Option<String>, String> {
    optional(path).map_err(|error| format!("Cannot read saved appearance settings: {error}"))
}

pub(super) fn read_saved_at(path: &Path) -> Result<Saved, String> {
    decode(path, read_base(path)?.as_deref()).map(|(saved, _)| saved)
}

fn publish(path: &Path, bytes: &[u8]) -> Result<(), String> {
    match write_atomic_private_detailed(path, bytes) {
        AtomicWriteOutcome::Durable => Ok(()),
        AtomicWriteOutcome::PublishedDurabilityPending { receipt, .. } => {
            receipt.sync().map_err(|_| {
                "Settings changed, but disk synchronization could not be confirmed.".into()
            })
        }
        AtomicWriteOutcome::NotPublished(error) => Err(format!("Cannot save appearance: {error}")),
    }
}

pub(super) fn update_at<T>(
    path: &Path,
    edit: impl FnOnce(&mut Saved) -> Result<T, String>,
) -> Result<(Saved, T), String> {
    let dir = path.parent().ok_or("Missing configuration directory.")?;
    ensure_private_directory(dir).map_err(|e| e.to_string())?;
    let dir_handle = File::open(dir).map_err(|e| e.to_string())?;
    let _lock = crate::directory_lock::DirectoryLock::try_acquire(dir_handle)
        .map_err(|_| "Settings are being saved. Try again.")?;
    let previous = read_base(path)?;
    let (mut saved, current) = decode(path, previous.as_deref())?;
    let value = edit(&mut saved)?;
    saved.preferences.validate_stored()?;
    crate::window_opacity::validate(saved.opacity)?;
    let options = Options::from(&saved.preferences);
    let separate = path.with_file_name(WORKBENCH);
    let changed = if let Some(warning) = saved.warning {
        if options != current {
            return Err(warning.into());
        }
        false // Preserve an unreadable optional file on an unrelated edit.
    } else {
        options != current
    };
    let base = serde_json::to_string(&saved).map_err(|e| e.to_string())?;
    let extra = serde_json::to_vec(&options).map_err(|e| e.to_string())?;
    let replace_base = previous.as_deref() != Some(&base);
    if replace_base {
        publish(path, base.as_bytes())?;
    }
    if changed {
        match write_atomic_private_detailed(&separate, &extra) {
            AtomicWriteOutcome::Durable => {}
            AtomicWriteOutcome::PublishedDurabilityPending { receipt, .. } => {
                receipt.sync().map_err(|_| {
                    "Workbench settings changed, but disk synchronization could not be confirmed."
                })?
            }
            AtomicWriteOutcome::NotPublished(error) => {
                // Only undo our own published bytes. A prior version can
                // write the primary file without acquiring this lock.
                if replace_base && read_base(path)?.as_deref() == Some(&base) {
                    if let Some(previous) = previous {
                        publish(path, previous.as_bytes())?;
                    } else {
                        std::fs::remove_file(path).map_err(|e| e.to_string())?;
                    }
                }
                return Err(format!("Cannot save workbench settings: {error}"));
            }
        }
    }
    Ok((saved, value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use jterm_core::snapshot_file::write_atomic_private;
    use std::os::unix::fs::{symlink, PermissionsExt};

    fn example(path: &Path) {
        update_at(path, |saved| {
            saved.theme = "Dracula".into();
            saved.preferences.font_size = 23;
            saved.preferences.scrollback_rows = 5_000;
            saved.preferences.local_shell = Some("/bin/bash".into());
            saved.preferences.vim_workbench = true;
            saved.preferences.shared_eva = true;
            saved.preferences.organism =
                serde_json::from_str(r#"{"enabled":true,"care":true}"#).unwrap();
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn new_profiles_use_shared_then_local_and_old_profiles_keep_their_choice() {
        let dir = tempfile::tempdir().unwrap();
        ensure_private_directory(dir.path()).unwrap();
        let path = dir.path().join("appearance.json");
        let extra = dir.path().join(WORKBENCH);
        let read = || read_saved_at(&path).unwrap().preferences;
        assert_eq!(read(), Preferences::default());
        write_atomic_private(&extra, b"{}").unwrap();
        assert_eq!(read(), Preferences::default());
        write_atomic_private(&extra, br#"{"shared_eva":false}"#).unwrap();
        assert!(!read().shared_eva);
        assert_eq!(read().organism, organism::Settings::default());
        write_atomic_private(
            &extra,
            br#"{"vim_workbench":true,"organism":{"enabled":false,"expanded":true,"motion":"automatic","care":false}}"#,
        )
        .unwrap();
        let legacy = read();
        assert!(legacy.vim_workbench && !legacy.shared_eva);
        assert_eq!(legacy.organism, organism::Settings::disabled());
        update_at(&path, |saved| {
            saved.preferences.vim_workbench = false;
            Ok(())
        })
        .unwrap();
        assert_eq!(read(), Preferences::default().without_companions());
    }

    #[test]
    fn strict_previous_reader_keeps_the_shell_after_a_workbench_opt_in() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("appearance.json");
        let extra = dir.path().join(WORKBENCH);
        example(&path);
        let primary = read_base(&path).unwrap().unwrap();
        let prior: serde_json::Value = serde_json::from_str(&primary).unwrap();
        assert_eq!(
            prior["preferences"],
            serde_json::json!({
                "font_family":"monospace", "font_size":23,"scrollback_rows":5000,"local_shell":"/bin/bash"
            })
        );
        let bytes = read_base(&extra).unwrap().unwrap();
        assert!(!bytes.contains("/bin/bash"));
        assert_eq!(
            extra.metadata().unwrap().permissions().mode() & 0o777,
            0o600
        );
        // The old application can edit its own file without losing opt-ins.
        write_atomic_private(&path, primary.replace("Dracula", "Nord").as_bytes()).unwrap();
        let reloaded = read_saved_at(&path).unwrap();
        assert_eq!(reloaded.theme, "Nord");
        assert!(reloaded.preferences.vim_workbench);
        assert!(reloaded.preferences.shared_eva);
        assert_ne!(reloaded.preferences.organism, organism::Settings::default());
        update_at(&path, |saved| {
            saved.preferences.vim_workbench = false;
            saved.preferences.shared_eva = false;
            saved.preferences.organism = Default::default();
            Ok(())
        })
        .unwrap();
        let disabled = read_saved_at(&path).unwrap();
        assert!(!disabled.preferences.shared_eva);
        assert_eq!(disabled.preferences.organism, organism::Settings::default());
        let raw = read_base(&extra).unwrap().unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&raw).unwrap()["shared_eva"],
            false
        );
        assert_eq!(disabled.preferences.font_size, 23);
    }

    #[test]
    fn damaged_or_redirected_opt_ins_preserve_primary_preferences_and_are_never_overwritten() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("appearance.json");
        let extra = dir.path().join(WORKBENCH);
        example(&path);
        let primary = read_base(&path).unwrap();
        write_atomic_private(&extra, br#"{"unknown":true}"#).unwrap();
        let saved = read_saved_at(&path).unwrap();
        assert!(saved.warning.is_some());
        assert_eq!(saved.preferences.font_size, 23);
        assert!(!saved.preferences.shared_eva);
        assert_eq!(saved.preferences.organism, organism::Settings::disabled());
        std::fs::remove_file(&extra).unwrap();
        symlink(&path, &extra).unwrap();
        assert!(update_at(&path, |s| {
            s.preferences.vim_workbench = true;
            s.preferences.font_size = 30;
            Ok(())
        })
        .is_err());
        assert_eq!(read_base(&path).unwrap(), primary);
        assert!(extra.is_symlink());
    }

    #[test]
    fn an_active_writer_blocks_an_entire_edit_before_either_record_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("appearance.json");
        let lock = File::open(dir.path()).unwrap();
        lock.try_lock().unwrap();
        assert!(update_at(&path, |_| -> Result<(), String> {
            panic!("busy writer admitted")
        })
        .is_err());
        assert!(!path.exists() && !dir.path().join(WORKBENCH).exists());
    }
}
