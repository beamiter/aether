//! Native launch and headless utilities run before the Tauri runtime starts.
mod recovery;
mod safe_mode;
mod shell;
use jterm_core::{
    helper::{TrustedHelper, NOTIFY_SEND},
    review_input::safe_inline_display,
    workflows::{DirSources, XdgEnvDirs},
};
use serde::Serialize;
use std::{
    ffi::OsString,
    fs::OpenOptions,
    io::Write,
    os::unix::fs::{DirBuilderExt, OpenOptionsExt},
    path::{Path, PathBuf},
    sync::OnceLock,
};

pub(crate) const HELP: &str = "aether — terminal and Agent workspace\n\nUsage\n  aether [OPTIONS] [DIRECTORY]\n  aether --ide [--] [PROJECT_OR_FILE]\n  aether --terminal [--] [DIRECTORY]\n\nLaunch options\n  -d, --working-directory PATH  Select startup project / command directory\n  -e, --execute COMMAND ...    Run a command in the initial terminal\n      --ide [PATH]              Start Vim9 in a project or file (default current directory)\n      --terminal [DIRECTORY]    Fresh plain shell, keep interactive Vim in the terminal\n      --mode shell|block|unified|chat\n                                Choose the initial terminal presentation\n      --no-restore              Start without offering the saved layout\n      --safe-mode               Use isolated defaults and a fresh plain shell\n      --title TEXT              Set the native window title\n      --fullscreen              Start in fullscreen\n      --maximized               Start maximized\n  -c, --config PATH             Use an alternate keybindings TOML file\n\nHeadless utilities\n      --doctor [--json]         Inspect configuration and local runtime helpers\n      --check-config [PATH] [--json]\n                                Check shortcut syntax, chords and actions\n      --config-path             Print the effective keybindings file path\n      --print-config-path       Alias for --config-path\n      --init-config             Create a keybindings file without overwriting\n      --print-default-config    Print example keybindings TOML\n      --restore-config-backup   Validate and restore keybindings.toml.bak\n      --shell-integration SHELL Print bash/zsh/fish/pwsh integration\n      --generate-completion SHELL\n                                Print shell completion (--completion alias)\n  -h, --help                    Print this help\n  -V, --version                 Print version\n\nAETHER_CONFIG supplies the same keybindings-path override as --config.\nAppearance, notifications and correction preferences use their existing settings.\n";

const DEFAULT_CONFIG: &str = "# Aether shortcut overrides, merged with the built-in shortcuts.\n# Keep entries commented to use defaults.\n# Set an action to 'none' to unbind a shortcut.\n# \"ctrl+shift+t\" = \"session:new\"\n# \"ctrl+shift+p\" = \"ui:command_palette\"\n";

#[derive(Default, Debug)]
pub(crate) struct LaunchOptions {
    pub execute: Option<Vec<OsString>>,
    pub ide: Option<PathBuf>,
    pub terminal_only: bool,
    pub mode: Option<LaunchMode>,
    pub no_restore: bool,
    pub safe_mode: bool,
    pub config: Option<PathBuf>,
    pub working_directory: Option<PathBuf>,
    pub title: Option<String>,
    pub fullscreen: bool,
    pub maximized: bool,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum LaunchMode {
    // The WebView and saved layouts use "terminal" for the plain Shell view.
    #[serde(rename = "terminal")]
    Shell,
    Block,
    Unified,
    Chat,
}

#[derive(Debug, PartialEq)]
enum Utility {
    Help,
    Version,
    Doctor,
    CheckConfig(Option<PathBuf>),
    ConfigPath,
    InitConfig,
    DefaultConfig,
    RestoreConfigBackup,
    ShellIntegration(shell::Shell),
    Completion(shell::Shell),
}

#[derive(Default, Debug)]
struct Parsed {
    launch: LaunchOptions,
    utility: Option<Utility>,
    json: bool,
}
static LAUNCH: OnceLock<LaunchOptions> = OnceLock::new();
pub(crate) fn launch_options() -> &'static LaunchOptions {
    LAUNCH.get_or_init(LaunchOptions::default)
}

fn argument(args: &mut impl Iterator<Item = OsString>, option: &str) -> Result<OsString, String> {
    args.next()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| format!("{option} requires a value"))
}
fn utility(parsed: &mut Parsed, next: Utility) -> Result<(), String> {
    if parsed.utility.is_some() {
        return Err("Choose one headless utility per invocation.".into());
    }
    parsed.utility = Some(next);
    Ok(())
}
fn set_path(target: &mut Option<PathBuf>, value: OsString, label: &str) -> Result<(), String> {
    if target.is_some() {
        return Err(format!("{label} was supplied more than once"));
    }
    if value.is_empty() {
        return Err(format!("{label} requires a path"));
    }
    *target = Some(value.into());
    Ok(())
}
fn parse(args: impl IntoIterator<Item = OsString>) -> Result<Parsed, String> {
    let args: Vec<_> = args.into_iter().collect();
    let mut parsed = Parsed::default();
    // Both standalone forms must be first. After --execute or -- these
    // strings belong to the child or the directory, never to the host.
    if args.first().is_some_and(|flag| flag == "--terminal") {
        // The default PTY otherwise starts in HOME. Pin the caller's
        // directory through the same descriptor path as an explicit target.
        let directory = match &args[1..] {
            [] => OsString::from("."),
            [path] if !path.as_encoded_bytes().starts_with(b"-") => path.clone(),
            [separator, path] if separator == "--" => path.clone(),
            _ => return Err("Use --terminal [--] [DIRECTORY] without other options.".into()),
        };
        set_path(
            &mut parsed.launch.working_directory,
            directory,
            "working directory",
        )?;
        parsed.launch.terminal_only = true;
        parsed.launch.mode = Some(LaunchMode::Shell);
        parsed.launch.no_restore = true;
        return Ok(parsed);
    }
    if let Some(target) = jterm_core::vim9::explicit_ide_target(&args)? {
        parsed.launch.ide = Some(target);
        parsed.launch.no_restore = true;
        return Ok(parsed);
    }
    let mut args = args.into_iter().peekable();
    while let Some(value) = args.next() {
        match value.to_str() {
            Some("-h" | "--help") => utility(&mut parsed, Utility::Help)?,
            Some("-V" | "--version") => utility(&mut parsed, Utility::Version)?,
            Some("--doctor") => utility(&mut parsed, Utility::Doctor)?,
            Some("--check-config") => {
                let path = args
                    .peek()
                    .filter(|next| !next.as_encoded_bytes().starts_with(b"-"))
                    .map(|_| ())
                    .and_then(|_| args.next())
                    .map(PathBuf::from);
                utility(&mut parsed, Utility::CheckConfig(path))?;
            }
            Some("--config-path" | "--print-config-path") => {
                utility(&mut parsed, Utility::ConfigPath)?
            }
            Some("--init-config") => utility(&mut parsed, Utility::InitConfig)?,
            Some("--print-default-config") => utility(&mut parsed, Utility::DefaultConfig)?,
            Some("--restore-config-backup") => utility(&mut parsed, Utility::RestoreConfigBackup)?,
            Some("--shell-integration" | "--generate-completion" | "--completion") => {
                let name = argument(&mut args, "shell")?;
                let shell = shell::Shell::parse(name.to_str().ok_or("Shell name must be UTF-8.")?)?;
                utility(
                    &mut parsed,
                    if value == "--shell-integration" {
                        Utility::ShellIntegration(shell)
                    } else {
                        Utility::Completion(shell)
                    },
                )?;
            }
            Some("--safe-mode") => {
                parsed.launch.safe_mode = true;
                parsed.launch.no_restore = true;
            }
            Some("--json") => parsed.json = true,
            Some("-c" | "--config") => set_path(
                &mut parsed.launch.config,
                argument(&mut args, "--config")?,
                "--config",
            )?,
            Some("-d" | "--working-directory") => set_path(
                &mut parsed.launch.working_directory,
                argument(&mut args, "--working-directory")?,
                "working directory",
            )?,
            Some("--title") => {
                if parsed.launch.title.is_some() {
                    return Err("--title was supplied more than once".into());
                }
                parsed.launch.title = Some(
                    argument(&mut args, "--title")?
                        .into_string()
                        .map_err(|_| "The window title must be UTF-8.")?,
                );
            }
            Some("-e" | "--execute") => {
                let command: Vec<_> = args.by_ref().collect();
                if command.first().is_none_or(|program| program.is_empty()) {
                    return Err("--execute requires a command and optional arguments.".into());
                }
                parsed.launch.execute = Some(command);
                parsed.launch.no_restore = true;
            }
            Some(flag) if flag == "--mode" || flag.starts_with("--mode=") => {
                if parsed.launch.mode.is_some() {
                    return Err("Specify --mode only once.".into());
                }
                let value = match flag.strip_prefix("--mode=") {
                    Some(name) => OsString::from(name),
                    None => argument(&mut args, "--mode")?,
                };
                parsed.launch.mode = Some(
                    match value.to_str().map(str::to_ascii_lowercase).as_deref() {
                        Some("shell" | "terminal" | "vte") => LaunchMode::Shell,
                        Some("block") => LaunchMode::Block,
                        Some("unified") => LaunchMode::Unified,
                        Some("chat") => LaunchMode::Chat,
                        _ => return Err("--mode accepts shell, block, unified or chat.".into()),
                    },
                );
            }
            Some("--no-restore") => parsed.launch.no_restore = true,
            Some("--fullscreen") => parsed.launch.fullscreen = true,
            Some("--maximized") => parsed.launch.maximized = true,
            Some("--") => {
                for directory in args.by_ref() {
                    set_path(
                        &mut parsed.launch.working_directory,
                        directory,
                        "working directory",
                    )?;
                }
            }
            Some(option) if option.starts_with("--shell-integration=") => utility(
                &mut parsed,
                Utility::ShellIntegration(shell::Shell::parse(&option[20..])?),
            )?,
            Some(option) if option.starts_with("--generate-completion=") => utility(
                &mut parsed,
                Utility::Completion(shell::Shell::parse(&option[22..])?),
            )?,
            Some(option) if option.starts_with("--completion=") => utility(
                &mut parsed,
                Utility::Completion(shell::Shell::parse(&option[13..])?),
            )?,
            Some(option) if option.starts_with("--config=") => {
                set_path(&mut parsed.launch.config, option[9..].into(), "--config")?
            }
            Some(option) if option.starts_with("--working-directory=") => set_path(
                &mut parsed.launch.working_directory,
                option[20..].into(),
                "working directory",
            )?,
            Some(option) if option.starts_with('-') => {
                return Err(format!(
                    "Unknown option {}",
                    safe_inline_display(option, 120)
                ))
            }
            _ => set_path(
                &mut parsed.launch.working_directory,
                value,
                "working directory",
            )?,
        }
    }
    if parsed.json
        && !matches!(
            parsed.utility,
            Some(Utility::Doctor | Utility::CheckConfig(_))
        )
    {
        return Err("--json accompanies --doctor or --check-config.".into());
    }
    if parsed.utility.is_some()
        && (parsed.launch.working_directory.is_some()
            || parsed.launch.title.is_some()
            || parsed.launch.fullscreen
            || parsed.launch.maximized
            || parsed.launch.execute.is_some()
            || parsed.launch.mode.is_some()
            || parsed.launch.no_restore)
    {
        return Err("Launch options accompany a GUI invocation.".into());
    }
    if parsed.launch.safe_mode
        && (parsed.launch.execute.is_some()
            || parsed.launch.mode.is_some()
            || parsed.launch.config.is_some())
    {
        return Err("--safe-mode cannot combine with --execute, --mode or --config.".into());
    }
    if parsed.launch.execute.is_some() && parsed.launch.mode.is_some() {
        return Err("Choose --mode for a terminal view or --execute for a command.".into());
    }
    if parsed.launch.title.as_ref().is_some_and(|title| {
        title.trim().is_empty()
            || title.chars().count() > 160
            || title.chars().any(char::is_control)
    }) {
        return Err("The window title must contain 1–160 printable characters.".into());
    }
    Ok(parsed)
}

fn absolute(path: PathBuf) -> Result<PathBuf, String> {
    if path.is_absolute() {
        Ok(path)
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .map_err(|error| error.to_string())
    }
}
fn ide_path(path: PathBuf) -> Result<PathBuf, String> {
    let path = absolute(path)?;
    if path
        .to_str()
        .is_none_or(|value| value.chars().any(char::is_control))
    {
        return Err("Vim9 needs a printable UTF-8 project or file path.".into());
    }
    if path.is_file() || path.is_dir() {
        return path.canonicalize().map_err(|error| error.to_string());
    }
    // Vim can create an unsaved file inside an existing directory.
    if matches!(path.symlink_metadata(),Err(error) if error.kind()==std::io::ErrorKind::NotFound) {
        if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
            if parent.is_dir() {
                return parent
                    .canonicalize()
                    .map(|directory| directory.join(name))
                    .map_err(|error| error.to_string());
            }
        }
    }
    Err("Choose a local project directory or a file in an existing directory.".into())
}
fn config_path(override_path: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(path) = override_path {
        return absolute(path.to_owned());
    }
    if let Some(path) = std::env::var_os("AETHER_CONFIG").filter(|path| !path.is_empty()) {
        return absolute(path.into());
    }
    XdgEnvDirs
        .user_config_dir()
        .map(|directory| directory.join("aether/keybindings.toml"))
        .ok_or_else(|| "Cannot locate the user configuration directory.".into())
}
pub(crate) fn keybindings_path() -> Result<PathBuf, String> {
    config_path(launch_options().config.as_deref())
}

#[derive(Serialize)]
struct Diagnostic {
    name: &'static str,
    available: bool,
    required: bool,
    detail: String,
}
#[derive(Serialize)]
struct Doctor {
    application: &'static str,
    version: &'static str,
    config_path: String,
    valid: bool,
    diagnostics: Vec<Diagnostic>,
}
fn doctor(path: &Path) -> Doctor {
    let issues = crate::shortcut_settings::check_path(path, false);
    let shell = TrustedHelper::new("sh", &["/bin/sh", "/usr/bin/sh"]).resolve();
    let git = TrustedHelper::new("git", &["/usr/bin/git", "/bin/git"]).resolve();
    let mut diagnostics = vec![Diagnostic {
        name: "keybindings",
        available: issues.is_empty(),
        required: true,
        detail: if issues.is_empty() {
            "Shortcut syntax, chords and actions are valid.".into()
        } else {
            issues.join(" ")
        },
    }];
    for (name, path, required) in [
        ("shell", shell, true),
        ("git", git, false),
        ("desktop_notifications", NOTIFY_SEND.resolve(), false),
    ] {
        diagnostics.push(Diagnostic {
            name,
            available: path.is_some(),
            required,
            detail: path.map_or_else(
                || "Helper unavailable.".into(),
                |path| path.to_string_lossy().into_owned(),
            ),
        });
    }
    let jsh =
        jterm_core::host::resolve_configured_program("jsh", std::env::var_os("PATH").as_deref());
    diagnostics.push(Diagnostic {
        name: "jsh",
        available: jsh.is_some(),
        required: false,
        detail: jsh.map_or_else(
            || "Install jsh to enable integrated command blocks.".into(),
            |path| path.to_string_lossy().into_owned(),
        ),
    });
    let display = std::env::var_os("DISPLAY")
        .filter(|value| !value.is_empty())
        .is_some()
        || std::env::var_os("WAYLAND_DISPLAY")
            .filter(|value| !value.is_empty())
            .is_some();
    diagnostics.push(Diagnostic {
        name: "display",
        available: display,
        required: false,
        detail: if display {
            "A display environment is configured. GUI connectivity is checked on launch."
        } else {
            "No X11 or Wayland display is configured."
        }
        .into(),
    });
    Doctor {
        application: "aether",
        version: env!("CARGO_PKG_VERSION"),
        config_path: path.to_string_lossy().into_owned(),
        valid: diagnostics
            .iter()
            .all(|item| !item.required || item.available),
        diagnostics,
    }
}

fn run_utility(command: Utility, path: &Path, json_output: bool) -> Result<i32, String> {
    match command {
        Utility::Help => print!("{HELP}"),
        Utility::Version => println!("aether {}", env!("CARGO_PKG_VERSION")),
        Utility::ConfigPath => println!("{}", path.display()),
        Utility::DefaultConfig => print!("{DEFAULT_CONFIG}"),
        Utility::ShellIntegration(shell) => print!("{}", shell.integration()),
        Utility::Completion(shell) => print!("{}", shell.completion()),
        Utility::RestoreConfigBackup => println!(
            "Restored validated keybindings from {}",
            recovery::restore(path)?.display()
        ),
        Utility::InitConfig => {
            let parent = path
                .parent()
                .ok_or("The configuration file has no parent directory.")?;
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(parent)
                .map_err(|error| error.to_string())?;
            let temporary =
                parent.join(format!(".aether-keybindings-{}.tmp", uuid::Uuid::new_v4()));
            let result = (|| -> std::io::Result<()> {
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .open(&temporary)?;
                file.write_all(DEFAULT_CONFIG.as_bytes())?;
                file.sync_all()?;
                // Publishing with a hard link is atomic and cannot replace
                // an existing file, including a concurrent initializer.
                std::fs::hard_link(&temporary, path)?;
                std::fs::File::open(parent)?.sync_all()
            })();
            let _ = std::fs::remove_file(&temporary);
            result.map_err(|error| {
                format!(
                    "Cannot create config {} ({error}).",
                    safe_inline_display(&path.to_string_lossy(), 240)
                )
            })?;
            println!("Created {}", path.display());
        }
        Utility::CheckConfig(selected) => {
            let path = selected
                .map(absolute)
                .transpose()?
                .unwrap_or_else(|| path.to_owned());
            let issues = crate::shortcut_settings::check_path(&path, true);
            if json_output {
                println!(
                    "{}",
                    serde_json::json!({"path":path.to_string_lossy(),"valid":issues.is_empty(),"diagnostics":issues})
                );
            } else if issues.is_empty() {
                println!("Valid keybindings {}", path.display());
            } else {
                for issue in &issues {
                    eprintln!("{issue}");
                }
            }
            return Ok(i32::from(!issues.is_empty()));
        }
        Utility::Doctor => {
            let report = doctor(path);
            if json_output {
                println!(
                    "{}",
                    serde_json::to_string(&report).map_err(|error| error.to_string())?
                );
            } else {
                println!("aether {}", report.version);
                println!("Keybindings {}", report.config_path);
                for item in &report.diagnostics {
                    println!(
                        "{} {} — {}",
                        if item.available {
                            "OK"
                        } else if item.required {
                            "ERROR"
                        } else {
                            "OPTIONAL"
                        },
                        item.name,
                        safe_inline_display(&item.detail, 500)
                    );
                }
            }
            return Ok(i32::from(!report.valid));
        }
    }
    Ok(0)
}

/// Return an exit code for a utility. GUI invocations retain typed launch
/// options, and inherit the explicit working directory before threads start.
pub(crate) fn prepare() -> Result<Option<i32>, String> {
    let mut parsed = parse(std::env::args_os().skip(1))?;
    if let Some(command) = parsed.utility {
        let path = if matches!(
            command,
            Utility::Help
                | Utility::Version
                | Utility::DefaultConfig
                | Utility::ShellIntegration(_)
                | Utility::Completion(_)
        ) {
            PathBuf::new()
        } else {
            config_path(parsed.launch.config.as_deref())?
        };
        return Ok(Some(match run_utility(command, &path, parsed.json) {
            Ok(code) => code,
            Err(error) => {
                eprintln!("aether: {error}");
                1
            }
        }));
    }
    if parsed.launch.safe_mode {
        safe_mode::isolate()?;
    }
    parsed.launch.ide = parsed.launch.ide.take().map(ide_path).transpose()?;
    let path = config_path(parsed.launch.config.as_deref())?;
    parsed.launch.config = Some(path);
    if let Some(directory) = parsed.launch.working_directory.take() {
        let directory = std::fs::canonicalize(directory)
            .map_err(|error| format!("Cannot open working directory ({error})."))?;
        if !directory.is_dir() {
            return Err("The working directory must name a directory.".into());
        }
        std::env::set_current_dir(&directory).map_err(|error| error.to_string())?;
        parsed.launch.working_directory = Some(directory);
    }
    LAUNCH
        .set(parsed.launch)
        .map_err(|_| "Launch options are already initialized.".to_owned())?;
    Ok(None)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StartupOptions {
    apply: bool,
    ide: bool,
    terminal_only: bool,
    start: bool,
    no_restore: bool,
    execute: bool,
    mode: Option<LaunchMode>,
    default_view: &'static str,
    jsh_available: bool,
    startup_override: Option<String>,
    workspace_enabled: bool,
    safe_mode: bool,
}
static STARTUP_CLAIMED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

#[tauri::command]
pub(crate) fn claim_startup_options<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
) -> Result<StartupOptions, String> {
    crate::require_terminal_window(&window)?;
    let launch = launch_options();
    let apply = !STARTUP_CLAIMED.swap(true, std::sync::atomic::Ordering::AcqRel);
    let jsh_available = !launch.safe_mode
        && jterm_core::host::resolve_configured_program("jsh", std::env::var_os("PATH").as_deref())
            .is_some();
    let use_jsh = jsh_available && crate::appearance::saved_preferences().local_shell.is_none();
    let startup_override = if launch.safe_mode {
        Some("terminal".to_owned())
    } else {
        std::env::var("AETHER_STARTUP")
            .ok()
            .map(|value| match value.as_str() {
                "shell" | "vte" => "terminal".to_owned(),
                _ => value,
            })
            .filter(|value| {
                matches!(
                    value.as_str(),
                    "welcome" | "terminal" | "block" | "unified" | "chat"
                )
            })
    };
    Ok(StartupOptions {
        ide: launch.ide.is_some(),
        terminal_only: launch.terminal_only,
        default_view: if use_jsh { "unified" } else { "terminal" },
        jsh_available,
        startup_override,
        safe_mode: launch.safe_mode,
        workspace_enabled: !launch.safe_mode
            && !launch.terminal_only
            && std::env::var("AETHER_AGENT_WORKSPACE").as_deref() != Ok("0"),
        apply,
        start: launch.safe_mode
            || launch.execute.is_some()
            || launch.working_directory.is_some()
            || launch.mode.is_some(),
        no_restore: launch.no_restore,
        execute: launch.execute.is_some(),
        mode: launch.mode,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn args(values: &[&str]) -> Result<Parsed, String> {
        parse(values.iter().map(OsString::from))
    }
    #[test]
    fn ide_is_explicit_and_never_steals_shell_arguments() {
        assert_eq!(args(&["--ide"]).unwrap().launch.ide, Some(".".into()));
        assert_eq!(
            args(&["--ide", "--", "-file with spaces"])
                .unwrap()
                .launch
                .ide,
            Some("-file with spaces".into())
        );
        assert!(args(&["--ide", "--safe-mode"]).is_err());
        assert!(args(&["--safe-mode", "--ide", "."]).is_err());
        assert!(args(&["--ide", "one", "two"]).is_err());
        assert_eq!(
            args(&["-e", "echo", "--ide"])
                .unwrap()
                .launch
                .execute
                .unwrap(),
            ["echo", "--ide"].map(OsString::from)
        );
        assert_eq!(
            ide_path(PathBuf::from(".")).unwrap(),
            std::env::current_dir().unwrap().canonicalize().unwrap()
        );
        assert!(ide_path(PathBuf::from("new-file-文.rs"))
            .unwrap()
            .ends_with("new-file-文.rs"));
        assert!(ide_path(PathBuf::from("not\na-name")).is_err());
        assert!(ide_path(PathBuf::from("/dev/null")).is_err());
    }
    #[test]
    fn terminal_is_standalone_and_preserves_child_arguments() {
        let launch = args(&["--terminal"]).unwrap().launch;
        assert!(launch.terminal_only && launch.no_restore && !launch.safe_mode);
        assert!(launch.ide.is_none());
        assert_eq!(launch.working_directory, Some(".".into()));
        assert_eq!(launch.mode, Some(LaunchMode::Shell));
        for options in [
            &["--terminal", "项目 one"][..],
            &["--terminal", "--", "-project"],
        ] {
            let launch = args(options).unwrap().launch;
            assert_eq!(
                launch.working_directory.unwrap(),
                Path::new(options.last().unwrap())
            );
        }
        for options in [
            &["--terminal", "--ide"][..],
            &["--ide", "--terminal"],
            &["--terminal", "--mode", "shell"],
            &["--terminal", "-e", "vim"],
            &["--terminal", "--terminal"],
            &["--terminal", "--"],
            &["--terminal", "--safe-mode"],
            &["--terminal", "one", "two"],
            &["--terminal", ""],
        ] {
            assert!(args(options).is_err(), "{options:?}");
        }
        let child = args(&["-e", "echo", "--terminal"]).unwrap().launch;
        assert_eq!(
            child.execute.unwrap(),
            ["echo", "--terminal"].map(OsString::from)
        );
        assert!(!child.terminal_only);
        let literal = args(&["--", "--terminal"]).unwrap().launch;
        assert_eq!(literal.working_directory, Some("--terminal".into()));
        assert!(!literal.terminal_only);
        assert!(!args(&["--mode", "shell"]).unwrap().launch.terminal_only);
    }
    #[test]
    fn shell_launch_preserves_the_plain_terminal_profile() {
        for name in ["shell", "Shell", "terminal", "vte"] {
            let parsed = args(&["--mode", name]).unwrap();
            assert_eq!(parsed.launch.mode, Some(LaunchMode::Shell));
            assert_eq!(
                serde_json::to_value(parsed.launch.mode).unwrap(),
                "terminal"
            );
        }
        assert!(args(&["--safe-mode", "--mode", "shell"]).is_err());
        assert_eq!(
            args(&["--mode=shell"]).unwrap().launch.mode,
            Some(LaunchMode::Shell)
        );
        assert!(args(&["--mode=shell", "--mode", "chat"]).is_err());
        assert!(args(&["--mode", "shell", "-e", "true"]).is_err());
    }
    #[test]
    fn unified_launch_is_an_explicit_integrated_shell() {
        let parsed = args(&["--mode", "unified"]).unwrap();
        assert_eq!(parsed.launch.mode, Some(LaunchMode::Unified));
        assert_eq!(serde_json::to_value(parsed.launch.mode).unwrap(), "unified");
        for (name, expected) in [
            ("Block", LaunchMode::Block),
            ("UniFied", LaunchMode::Unified),
            ("CHAT", LaunchMode::Chat),
        ] {
            assert_eq!(args(&["--mode", name]).unwrap().launch.mode, Some(expected));
            assert_eq!(
                args(&[&format!("--mode={name}")]).unwrap().launch.mode,
                Some(expected)
            );
        }
        assert!(args(&["--safe-mode", "--mode", "unified"]).is_err());
    }
    #[test]
    fn execute_preserves_command_arguments_including_flags_and_spaces() {
        let parsed = args(&["-d", "/tmp", "-e", "printf", "%s", "a b", "--help"]).unwrap();
        assert_eq!(
            parsed.launch.execute.unwrap(),
            ["printf", "%s", "a b", "--help"].map(OsString::from)
        );
        assert!(parsed.launch.no_restore);
        assert!(args(&["--execute"]).is_err());
        assert!(args(&["--doctor", "-e", "true"]).is_err());
        assert!(args(&["--mode", "chat", "-e", "true"]).is_err());
    }
    #[test]
    fn utilities_and_native_launch_paths_have_unambiguous_grammar() {
        assert_eq!(
            args(&["--check-config", "other.toml", "--json"])
                .unwrap()
                .utility,
            Some(Utility::CheckConfig(Some("other.toml".into())))
        );
        assert_eq!(
            args(&["--config=--config=custom.toml", "--config-path"])
                .unwrap()
                .launch
                .config,
            Some("--config=custom.toml".into())
        );
        assert_eq!(
            args(&["--working-directory=/tmp"])
                .unwrap()
                .launch
                .working_directory,
            Some("/tmp".into())
        );
        assert_eq!(
            args(&["--", "-project"]).unwrap().launch.working_directory,
            Some("-project".into())
        );
        assert!(args(&["--doctor", "--version"]).is_err());
        assert!(args(&["--json"]).is_err());
        assert!(args(&["--mode", "unknown"]).is_err());
        assert!(args(&["one", "two"]).is_err());
        assert!(args(&["--title", "bad\nname"]).is_err());
        assert!(args(&["--config="]).is_err());
    }
    #[test]
    fn init_config_publishes_complete_defaults_and_preserves_existing_files_and_parent_mode() {
        use std::os::unix::fs::PermissionsExt;
        let directory = tempfile::tempdir().unwrap();
        std::fs::set_permissions(directory.path(), std::fs::Permissions::from_mode(0o755)).unwrap();
        let path = directory.path().join("keybindings.toml");
        assert_eq!(run_utility(Utility::InitConfig, &path, false).unwrap(), 0);
        let before = std::fs::read(&path).unwrap();
        assert!(crate::shortcut_settings::check_path(&path, true).is_empty());
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        assert_eq!(
            std::fs::metadata(directory.path())
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o755
        );
        assert!(run_utility(Utility::InitConfig, &path, false).is_err());
        assert_eq!(std::fs::read(&path).unwrap(), before);
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    }
}

#[cfg(test)]
mod parity_tests {
    use super::*;

    #[test]
    fn doctor_and_config_checker_accept_the_same_action_names_as_the_ui() {
        let directory = tempfile::tempdir().unwrap();
        let path = directory.path().join("keybindings.toml");
        for (binding, valid) in [
            (r#""Ctrl+T" = "session:typo""#, false),
            (r#""Ctrl+V" = "session:new""#, false),
            (r#""F8" = "open_palette""#, true),
            (r#""Ctrl+T" = "session:new""#, true),
        ] {
            std::fs::write(&path, binding).unwrap();
            let report = doctor(&path);
            assert_eq!(report.diagnostics[0].name, "keybindings");
            assert_eq!(report.diagnostics[0].available, valid, "{binding}");
            assert_eq!(
                run_utility(Utility::CheckConfig(None), &path, true).unwrap(),
                i32::from(!valid),
                "{binding}"
            );
        }
    }
    #[test]
    fn safe_launch_is_plain_fresh_and_rejects_config_or_command_overrides() {
        let parsed = parse([OsString::from("--safe-mode")]).unwrap();
        assert!(parsed.launch.safe_mode && parsed.launch.no_restore);
        for options in [
            ["--safe-mode", "--mode", "chat"],
            ["--safe-mode", "-e", "true"],
            ["--safe-mode", "-c", "other.toml"],
        ] {
            assert!(parse(options.map(OsString::from)).is_err());
        }
    }
    #[test]
    fn shell_utility_equals_forms_preserve_single_prefix_and_reject_unknown_shells() {
        assert_eq!(
            parse([OsString::from("--shell-integration=bash")])
                .unwrap()
                .utility,
            Some(Utility::ShellIntegration(shell::Shell::Bash))
        );
        assert_eq!(
            parse([OsString::from("--completion=powershell")])
                .unwrap()
                .utility,
            Some(Utility::Completion(shell::Shell::Pwsh))
        );
        assert!(parse([OsString::from(
            "--shell-integration=--shell-integration=bash"
        )])
        .is_err());
        assert!(parse([OsString::from("--generate-completion=unknown")]).is_err());
    }
}
