//! Explicit, bounded keybindings recovery. No launch path rewrites user config.
use std::{
    fs::{self, File, OpenOptions},
    io::{Read, Write},
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::{Path, PathBuf},
};

const LIMIT: u64 = 256 * 1024;
fn read(path: &Path) -> Result<Vec<u8>, String> {
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|e| e.to_string())?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.uid() != unsafe { libc::geteuid() } || metadata.len() > LIMIT
    {
        return Err("Recovery requires a bounded regular file owned by this user.".into());
    }
    let mut bytes = Vec::new();
    Read::by_ref(&mut file)
        .take(LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > LIMIT {
        return Err("Configuration is too large.".into());
    }
    Ok(bytes)
}
fn stage(parent: &Path, bytes: &[u8]) -> Result<PathBuf, String> {
    let path = parent.join(format!(".aether-recovery-{}", uuid::Uuid::new_v4()));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&path)
        .map_err(|e| e.to_string())?;
    if let Err(error) = file.write_all(bytes).and_then(|()| file.sync_all()) {
        let _ = fs::remove_file(&path);
        return Err(error.to_string());
    }
    Ok(path)
}
pub(super) fn restore(path: &Path) -> Result<PathBuf, String> {
    let backup = path.with_extension("toml.bak");
    let bytes = read(&backup)?;
    let parent = path.parent().ok_or("Configuration has no parent.")?;
    let staged = stage(parent, &bytes)?;
    let result = (|| {
        let issues = crate::shortcut_settings::check_path(&staged, true);
        if !issues.is_empty() {
            return Err(format!("Backup is invalid: {}", issues.join(" ")));
        }
        // Cooperative recovery attempts serialize. No existing lock is removed.
        let lock_path = path.with_extension("toml.recovery-lock");
        let lock = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&lock_path)
            .map_err(|e| format!("Cannot lock recovery ({e})."))?;
        let result = (|| {
            let before = match fs::symlink_metadata(path) {
                Ok(_) => Some(read(path)?),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(e) => return Err(e.to_string()),
            };
            let preserved = if let Some(ref current) = before {
                let staged_previous = stage(parent, current)?;
                let destination = parent.join(format!(
                    "{}.before-restore-{}",
                    path.file_name()
                        .ok_or("Invalid config path")?
                        .to_string_lossy(),
                    uuid::Uuid::new_v4()
                ));
                if let Err(e) = fs::hard_link(&staged_previous, &destination) {
                    let _ = fs::remove_file(&staged_previous);
                    return Err(e.to_string());
                }
                let _ = fs::remove_file(&staged_previous);
                Some(destination)
            } else {
                None
            };
            let current = match fs::symlink_metadata(path) {
                Ok(_) => Some(read(path)?),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(e) => return Err(e.to_string()),
            };
            if current != before {
                return Err("Configuration changed during recovery; nothing was replaced.".into());
            }
            fs::rename(&staged, path).map_err(|e| e.to_string())?;
            File::open(parent)
                .and_then(|f| f.sync_all())
                .map_err(|e| e.to_string())?;
            Ok(preserved)
        })();
        drop(lock);
        let _ = fs::remove_file(lock_path);
        result
    })();
    let _ = fs::remove_file(staged);
    result.map(|_| backup)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn recovery_validates_before_replacing_and_preserves_original() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("keybindings.toml");
        let backup = path.with_extension("toml.bak");
        fs::write(&path, "broken = [").unwrap();
        fs::write(&backup, "also = [").unwrap();
        assert!(restore(&path).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "broken = [");
        fs::write(&backup, "# defaults\n").unwrap();
        assert_eq!(restore(&path).unwrap(), backup);
        assert_eq!(fs::read_to_string(&path).unwrap(), "# defaults\n");
        assert!(fs::read_dir(temp.path())
            .unwrap()
            .filter_map(Result::ok)
            .any(|e| e.file_name().to_string_lossy().contains("before-restore-")));
    }

    fn assert_invalid_binding_preserves_files(binding: &str) {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("keybindings.toml");
        let backup = path.with_extension("toml.bak");
        let original = "\"Ctrl+Shift+T\" = \"session:new\"\n";
        let candidate = format!("\"Ctrl+Shift+F\" = \"search:open\"\n{binding}\n");
        fs::write(&path, original).unwrap();
        fs::write(&backup, &candidate).unwrap();

        let error = restore(&path).unwrap_err();
        assert!(error.starts_with("Backup is invalid:"), "{error}");
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        assert_eq!(fs::read_to_string(&backup).unwrap(), candidate);
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 2);
    }

    #[test]
    fn recovery_refuses_misspelled_action_and_preserves_config() {
        assert_invalid_binding_preserves_files(r#""Ctrl+Shift+T" = "session:nwe""#);
    }

    #[test]
    fn recovery_refuses_reserved_clipboard_shortcut_and_preserves_config() {
        assert_invalid_binding_preserves_files(r#""Ctrl+V" = "session:new""#);
    }

    #[test]
    fn recovery_refuses_symlink_backup_and_preserves_target() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("keybindings.toml");
        let other = temp.path().join("other");
        fs::write(&other, "# defaults").unwrap();
        std::os::unix::fs::symlink(&other, path.with_extension("toml.bak")).unwrap();
        assert!(restore(&path).is_err());
        assert!(!path.exists());
    }
}
