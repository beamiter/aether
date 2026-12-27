//! One explicit destination for API chat, Shell Agent and command correction.
//! The webview gets a display name and a generation, never a URL, key, or path.
//! Credentials are resolved on the worker for a user request, not when listing
//! conversations or loading settings. Only the native editor can change them.
mod editor;
#[cfg(test)]
mod tests;

use jterm_core::{
    ai::{AiClient, Provider},
    snapshot_file::{ensure_private_directory, read_bounded_private, write_atomic_private},
    workflows::{DirSources, XdgEnvDirs},
};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    path::{Path, PathBuf},
    sync::{OnceLock, RwLock},
};
use uuid::Uuid;

const STORAGE: &str = "Check permissions on the private Aether AI settings file.";
const INVALID: &str = "Check the selected AI provider, model, token limit and temperature.";
const KEY: &str = "Choose an owner-only file containing one API key for this provider.";
const OFF: &str = "Choose an AI provider in Settings or set AETHER_AI_PROVIDER before launch.";
const STALE: &str = "AI settings changed. Review the selected provider before sending again.";
const MAX_FILE: u64 = 32_768;

#[derive(Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Backend {
    #[default]
    Disabled,
    Ollama,
    LocalOpenai,
    Openai,
    Anthropic,
}

impl Backend {
    fn provider(self) -> Option<Provider> {
        match self {
            Self::Disabled => None,
            Self::Ollama => Some(Provider::Ollama),
            Self::LocalOpenai | Self::Openai => Some(Provider::OpenAiCompatible),
            Self::Anthropic => Some(Provider::Anthropic),
        }
    }

    fn name(self) -> &'static str {
        match self {
            Self::Disabled => "Disabled",
            Self::Ollama => "Ollama (local)",
            Self::LocalOpenai => "OpenAI-compatible (local)",
            Self::Openai => "OpenAI",
            Self::Anthropic => "Anthropic",
        }
    }

    fn port(self) -> Option<u16> {
        match self {
            Self::Ollama => Some(11434),
            Self::LocalOpenai => Some(8080),
            _ => None,
        }
    }
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Desktop {
    backend: Backend,
    model: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    port: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    key_file: Option<PathBuf>,
    max_tokens: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    temperature: Option<f32>,
}

impl Default for Desktop {
    fn default() -> Self {
        Self {
            backend: Backend::Disabled,
            model: String::new(),
            port: None,
            key_file: None,
            max_tokens: 1024,
            temperature: None,
        }
    }
}

impl Desktop {
    fn validate(&self) -> Result<(), &'static str> {
        if self.backend == Backend::Disabled {
            return (self == &Self::default()).then_some(()).ok_or(INVALID);
        }
        if self.backend.port().is_some() {
            if self.key_file.is_some() || !matches!(self.port, Some(1..)) {
                return Err("Choose a local port between 1 and 65535.");
            }
        } else {
            let path = self.key_file.as_deref().ok_or(KEY)?;
            let raw = path.to_str().ok_or(KEY)?;
            if self.port.is_some()
                || !path.is_absolute()
                || raw.len() > 4096
                || raw.chars().any(char::is_control)
                || jterm_core::review_input::contains_visual_spoofing(raw)
            {
                return Err(KEY);
            }
        }
        // Validate non-secret fields with the same core checks as a real
        // request. No file is read and this client never leaves this method.
        self.build(self.key_file.as_ref().map(|_| "validation".into()))
            .map(drop)
    }

    fn build(&self, key: Option<String>) -> Result<AiClient, &'static str> {
        let provider = self.backend.provider().ok_or(OFF)?;
        let endpoint = match self.backend {
            Backend::Ollama => format!("http://127.0.0.1:{}", self.port.ok_or(INVALID)?),
            Backend::LocalOpenai => format!("http://127.0.0.1:{}/v1", self.port.ok_or(INVALID)?),
            _ => provider.default_base_url().to_owned(),
        };
        let model = if self.model.is_empty() {
            provider.default_model()
        } else {
            &self.model
        };
        AiClient::new(
            provider,
            key,
            model,
            endpoint,
            self.max_tokens,
            self.temperature,
            true,
        )
        .map_err(|_| INVALID)
    }

    fn client(&self) -> Result<AiClient, &'static str> {
        self.validate()?;
        let key = self
            .key_file
            .as_ref()
            .map(|path| {
                let mut key = read_bounded_private(path, 16 * 1024).map_err(|_| KEY)?;
                if key.ends_with('\n') {
                    key.pop();
                    if key.ends_with('\r') {
                        key.pop();
                    }
                }
                if key.is_empty()
                    || key.len() >= 16 * 1024
                    || !key.bytes().all(|b| b.is_ascii_graphic())
                {
                    return Err(KEY);
                }
                Ok(key)
            })
            .transpose()?;
        self.build(key)
    }
}

fn path() -> Result<PathBuf, &'static str> {
    XdgEnvDirs
        .user_config_dir()
        .map(|dir| dir.join("aether/ai.json"))
        .ok_or(STORAGE)
}

fn read(path: &Path) -> Result<Desktop, &'static str> {
    let bytes = match read_bounded_private(path, MAX_FILE) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Desktop::default()),
        Err(_) => return Err(STORAGE),
    };
    let saved: Desktop = serde_json::from_str(&bytes).map_err(|_| INVALID)?;
    saved.validate()?;
    Ok(saved)
}

fn write(path: &Path, previous: &Desktop, settings: &Desktop) -> Result<(), &'static str> {
    settings.validate()?;
    if settings.key_file.is_some() {
        settings.client()?;
    }
    let parent = path.parent().ok_or(STORAGE)?;
    ensure_private_directory(parent).map_err(|_| STORAGE)?;
    let directory = File::open(parent).map_err(|_| STORAGE)?;
    let _lock = crate::directory_lock::DirectoryLock::try_acquire(directory).map_err(|_| STALE)?;
    if &read(path)? != previous {
        return Err(STALE);
    }
    let encoded = serde_json::to_vec_pretty(settings).map_err(|_| INVALID)?;
    if encoded.len() as u64 > MAX_FILE {
        return Err(INVALID);
    }
    write_atomic_private(path, &encoded).map_err(|_| STORAGE)
}

#[derive(Clone)]
enum Source {
    Environment(Provider),
    Saved(Desktop),
}

#[derive(Clone)]
struct Active {
    source: Result<Source, &'static str>,
    version: Uuid,
}

#[derive(Serialize)]
pub(crate) struct Target {
    pub(crate) provider: Option<&'static str>,
    pub(crate) provider_version: Uuid,
}

impl Active {
    fn target(&self) -> Target {
        let provider = match &self.source {
            Ok(Source::Saved(settings)) => {
                settings.backend.provider().map(|_| settings.backend.name())
            }
            Ok(Source::Environment(provider)) => Some(provider.display_name()),
            Err(_) => None,
        };
        Target {
            provider,
            provider_version: self.version,
        }
    }

    fn client(self, version: Uuid) -> Result<AiClient, &'static str> {
        if version != self.version {
            return Err(STALE);
        }
        match self.source? {
            Source::Environment(expected) => {
                let client = AiClient::from_env().map_err(|_| INVALID)?;
                if client.provider != expected {
                    return Err(STALE);
                }
                Ok(client)
            }
            Source::Saved(settings) => settings.client(),
        }
    }
}

fn initial(
    safe: bool,
    variable: Option<std::ffi::OsString>,
    load: impl FnOnce() -> Result<Desktop, &'static str>,
) -> Result<Source, &'static str> {
    if safe {
        return Err(OFF);
    }
    if let Some(raw) = variable.filter(|value| !value.is_empty()) {
        return raw
            .to_str()
            .and_then(|name| name.trim().parse::<Provider>().ok())
            .map(Source::Environment)
            .ok_or("Check AETHER_AI_PROVIDER before launching Aether.");
    }
    load().map(Source::Saved)
}

fn active() -> &'static RwLock<Active> {
    static LIVE: OnceLock<RwLock<Active>> = OnceLock::new();
    LIVE.get_or_init(|| {
        RwLock::new(Active {
            source: Err(OFF),
            version: Uuid::new_v4(),
        })
    })
}

pub(crate) fn initialize() {
    let source = initial(
        crate::cli::launch_options().safe_mode,
        std::env::var_os("AETHER_AI_PROVIDER"),
        || read(&path()?),
    );
    active().write().unwrap().source = source;
}

pub(crate) fn target() -> Target {
    active().read().unwrap().target()
}

pub(crate) fn client(version: Uuid) -> Result<AiClient, &'static str> {
    // Drop the lock before touching any credential file.
    let snapshot = active().read().unwrap().clone();
    snapshot.client(version)
}

#[tauri::command]
pub(crate) async fn edit_ai_settings<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
) -> Result<Option<Target>, String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Err("AI is disabled in safe mode.".into());
    }
    let _guard = crate::command_confirmation::Guard::claim()?;
    let source = active().read().unwrap().source.clone()?;
    let (path, previous) = match source {
        Source::Environment(provider) => {
            return Err(format!("{} is selected by AETHER_AI_PROVIDER. Unset the variable and restart to edit desktop settings.",provider.display_name()));
        }
        Source::Saved(_) => tauri::async_runtime::spawn_blocking(|| {
            let path = path()?;
            let previous = read(&path)?;
            Ok::<_, &'static str>((path, previous))
        })
        .await
        .map_err(|_| STORAGE)??,
    };
    let Some(settings) = editor::choose(window, previous.clone()).await? else {
        return Ok(None);
    };
    tauri::async_runtime::spawn_blocking(move || {
        write(&path, &previous, &settings)?;
        let mut current = active().write().unwrap();
        *current = Active {
            source: Ok(Source::Saved(settings)),
            version: Uuid::new_v4(),
        };
        Ok(Some(current.target()))
    })
    .await
    .map_err(|_| STORAGE)?
}
