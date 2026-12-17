//! Typed persisted terminal preferences. Shell and retention changes take effect
//! when a new local PTY is created; font metrics belong to the renderer.
use serde::{Deserialize, Serialize};
use std::{os::unix::fs::PermissionsExt, path::Path};

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(default, deny_unknown_fields)]
pub(crate) struct Preferences {
    pub font_family: String,
    pub font_size: u8,
    pub local_shell: Option<String>,
    pub scrollback_rows: usize,
    pub vim_workbench: bool,
    pub shared_eva: bool,
    pub organism: crate::organism::Settings,
}
impl Default for Preferences {
    fn default() -> Self {
        Self {
            font_family: "monospace".into(),
            font_size: 18,
            local_shell: None,
            scrollback_rows: 1024,
            vim_workbench: false,
            shared_eva: cfg!(target_os = "linux"),
            organism: Default::default(),
        }
    }
}
impl Preferences {
    pub(crate) fn without_companions(mut self) -> Self {
        self.shared_eva = false;
        self.organism = crate::organism::Settings::disabled();
        self
    }

    pub(crate) fn validate_stored(&self) -> Result<(), String> {
        if self.font_family.trim() != self.font_family
            || self.font_family.is_empty()
            || self.font_family.len() > 128
            || self
                .font_family
                .chars()
                .any(|c| c.is_control() || matches!(c, ';' | '{' | '}' | '\\' | '"' | '\''))
        {
            return Err("Choose a font family name of at most 128 characters.".into());
        }
        if !(8..=48).contains(&self.font_size) {
            return Err("Font size must be between 8 and 48 pixels.".into());
        }
        if self.scrollback_rows > 65_536 {
            return Err("Scrollback capacity must be between 0 and 65536 rows.".into());
        }
        if let Some(shell) = &self.local_shell {
            if !Path::new(shell).is_absolute()
                || shell.len() > 4096
                || shell.chars().any(char::is_control)
            {
                return Err("Choose an absolute local shell executable path.".into());
            }
        }
        Ok(())
    }
    pub(crate) fn validate(&self) -> Result<(), String> {
        self.validate_stored()?;
        if let Some(shell) = &self.local_shell {
            let metadata = std::fs::metadata(shell)
                .map_err(|error| format!("Cannot open selected local shell: {error}"))?;
            if !metadata.is_file() || metadata.permissions().mode() & 0o111 == 0 {
                return Err("Choose an executable regular file for the local shell.".into());
            }
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn defaults_preserve_existing_metrics_and_retention() {
        let old: Preferences = serde_json::from_str("{}").unwrap();
        assert_eq!(old, Preferences::default());
        old.validate().unwrap();
        let encoded = serde_json::to_vec(&old).unwrap();
        assert_eq!(
            serde_json::from_slice::<Preferences>(&encoded).unwrap(),
            old
        );
    }
    #[test]
    #[allow(clippy::field_reassign_with_default)]
    fn rejects_invalid_metrics_shell_and_unbounded_retention() {
        let mut value = Preferences::default();
        value.font_family = "monospace; color:red".into();
        assert!(value.validate().is_err());
        value = Preferences::default();
        value.font_size = 0;
        assert!(value.validate().is_err());
        value = Preferences::default();
        value.scrollback_rows = 65537;
        assert!(value.validate().is_err());
        value = Preferences::default();
        value.local_shell = Some("sh -c command".into());
        assert!(value.validate().is_err());
        value.local_shell = Some("/dev/null".into());
        assert!(value.validate().is_err());
        value.local_shell = Some("/bin/sh".into());
        value.validate().unwrap();
    }
}
