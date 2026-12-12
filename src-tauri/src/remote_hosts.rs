//! Saved targets are independent of live tabs and their recovery catalog.
//! Only the native process constructs argv, from the exact reviewed revision.
mod store;

use jterm_core::{
    jsh_remote::{publish_launcher, RemoteHostConfig},
    review_input::safe_inline_display,
};
use serde::{Deserialize, Serialize};
use std::{ffi::OsString, path::Path};
use tauri_terminal_frame_bridge::terminal_transport::ssh::Endpoint;

const SAFE_MODE: &str = "Remote hosts are disabled in safe mode.";
const STALE: &str = "Remote hosts changed. Reload the list and choose the host again.";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Profile {
    name: String,
    host: String,
    user: Option<String>,
    docker: bool,
    remote_shell: String,
    session: Option<String>,
    ssh_args: Vec<String>,
    deploy: String,
    deploy_artifact: Option<String>,
    connection: String,
}

impl Default for Profile {
    fn default() -> Self {
        Self {
            name: String::new(),
            host: String::new(),
            user: None,
            docker: false,
            remote_shell: "jsh".into(),
            session: None,
            ssh_args: Vec::new(),
            deploy: "off".into(),
            deploy_artifact: None,
            // A table copied from a sibling terminal means plain ssh / docker.
            connection: "jsh".into(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Selection {
    pub(crate) index: usize,
    pub(crate) revision: String,
}

#[derive(Deserialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Action {
    List,
    Save {
        revision: String,
        index: Option<usize>,
        profile: Box<Profile>,
    },
    Delete {
        revision: String,
        index: usize,
    },
    Resolve {
        selection: Selection,
    },
}

#[derive(Serialize)]
pub(crate) struct Row {
    index: usize,
    profile: Option<Profile>,
    issue: Option<String>,
    // Files must not silently drop SSH options or a Docker user override.
    files: Option<String>,
}

#[derive(Serialize)]
#[serde(untagged)]
pub(crate) enum Response {
    Library {
        path: String,
        revision: String,
        total: usize,
        limit: usize,
        entries: Vec<Row>,
    },
    Resolved(Box<Row>),
}

fn printable(s: &str, limit: usize) -> bool {
    s.len() <= limit && safe_inline_display(s, limit) == s
}

fn token(s: &str) -> bool {
    !s.is_empty()
        && !s.starts_with('-')
        && s.bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

fn port_number(s: &str) -> Result<u16, String> {
    s.parse::<u16>()
        .ok()
        .filter(|n| *n > 0 && s.bytes().all(|c| c.is_ascii_digit()))
        .ok_or_else(|| "Enter a port from 1 to 65535.".into())
}

// A permissive pass-through would let an option consume the destination,
// replace it, start a local command or silently weaken host verification.
fn ssh_options(args: &[String]) -> Result<(Option<u16>, bool), String> {
    let mut args = args.iter().map(String::as_str);
    let mut port = None;
    let mut extra = false;
    while let Some(arg) = args.next() {
        if let Some(raw) = arg.strip_prefix("-p") {
            if port.is_some() {
                return Err("Supply the SSH port only once.".into());
            }
            port = Some(port_number(if raw.is_empty() {
                args.next().unwrap_or("")
            } else {
                raw
            })?);
            continue;
        }
        extra = true;
        match arg {
            "-4" | "-6" | "-C" => (),
            "-i" if args
                .next()
                .is_some_and(|p| Path::new(p).is_absolute() && !p.contains(['%', '$'])) => {}
            "-o" if args.next().is_some_and(|p| {
                matches!(
                    p,
                    "IdentitiesOnly=yes"
                        | "StrictHostKeyChecking=yes"
                        | "BatchMode=yes"
                        | "ForwardAgent=no"
                )
            }) => {}
            _ => return Err(
                "Unsupported SSH option. Use the Port field or configure an OpenSSH host alias."
                    .into(),
            ),
        }
    }
    Ok((port, extra))
}

impl Profile {
    fn config(&self) -> RemoteHostConfig {
        RemoteHostConfig {
            name: self.name.clone(),
            host: self.host.clone(),
            user: self.user.clone(),
            docker: self.docker,
            remote_shell: self.remote_shell.clone(),
            session: self.session.clone(),
            ssh_args: self.ssh_args.clone(),
            deploy: self.deploy.clone(),
            deploy_artifact: self.deploy_artifact.clone(),
        }
    }

    fn readable(&self) -> bool {
        printable(&self.name, 256)
            && printable(&self.host, 512)
            && printable(&self.connection, 32)
            && printable(&self.deploy, 32)
            && printable(&self.remote_shell, 512)
            && self.ssh_args.len() <= 64
            && self.ssh_args.iter().all(|s| printable(s, 512))
            && self
                .user
                .iter()
                .chain(self.session.iter())
                .all(|s| printable(s, 512))
            && self.deploy_artifact.iter().all(|s| printable(s, 4096))
    }

    /// Validate both file imports and editor submissions. Return the exact
    /// address shared by Files and the native SSH helper when representable.
    fn validate(&self) -> Result<Option<String>, String> {
        if !self.readable() {
            return Err("Host fields are too long or contain hidden formatting characters.".into());
        }
        self.config().validate()?;
        if self.host.len() > 255
            || (!token(&self.host)
                && (self.docker || self.host.parse::<std::net::Ipv6Addr>().is_err()))
        {
            return Err(
                "Enter only a host alias, IP or container. Use the separate User and Port fields."
                    .into(),
            );
        }
        if self.user.as_deref().is_some_and(|u| {
            if self.docker {
                let (user, group) = u.split_once(':').unwrap_or((u, u));
                !token(user) || !token(group)
            } else {
                !token(u)
            }
        }) {
            return Err("Enter a login name without the host.".into());
        }
        // ssh asks a login shell to reparse the command, even when passed a
        // single argv element. Permit executable names and paths, never code.
        if self.remote_shell.starts_with('-')
            || !self
                .remote_shell
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._+-/".contains(&c))
        {
            return Err("Use a shell name or path without arguments or shell syntax.".into());
        }
        if self.session.is_some() && !Path::new(&self.remote_shell).ends_with("jsh") {
            return Err("Session IDs require the jsh shell.".into());
        }
        match self.deploy.as_str() {
            "off" if self.deploy_artifact.is_none() => (),
            "off" => return Err("Remove the artifact or enable jsh deployment.".into()),
            "persist" | "incognito" if self.remote_shell == "jsh" => (),
            "persist" | "incognito" => return Err("Deployment requires the jsh shell.".into()),
            _ => return Err("Use off, persist or incognito for deployment.".into()),
        }
        let (port, extra) = ssh_options(&self.ssh_args)?;
        // jsh-remote joins then word-splits these arguments in /bin/sh.
        // Plain ssh accepts a space in an identity path, the launcher cannot.
        if self.deploy != "off"
            && self.ssh_args.iter().any(|arg| {
                arg.chars().any(char::is_whitespace) || arg.contains(['*', '?', '[', ']'])
            })
        {
            return Err("Use an SSH host alias for paths containing spaces or wildcards when deploying jsh.".into());
        }
        match self.connection.as_str() {
            "aether" if self.docker || self.deploy != "off" || self.remote_shell != "jsh" || self.session.is_some() || extra =>
                return Err("Aether SSH supports a host, user and port. Use Remote shell for custom options.".into()),
            "aether" | "jsh" => (),
            _ => return Err("Choose a supported connection type.".into()),
        }
        if self.docker {
            if !self.host.as_bytes()[0].is_ascii_alphanumeric() || !self.ssh_args.is_empty() {
                return Err("Use a container name or ID starting with a letter or digit and remove SSH options.".into());
            }
            return Ok(self.user.is_none().then(|| self.host.clone()));
        }
        let user = self
            .user
            .as_ref()
            .map(|u| format!("{u}@"))
            .unwrap_or_default();
        let host = &self.host;
        let destination = match port {
            Some(n) if host.contains(':') => format!("ssh://{user}[{host}]:{n}"),
            Some(n) => format!("ssh://{user}{host}:{n}"),
            None => format!("{user}{host}"),
        };
        Endpoint::new(&destination, None, None)?;
        Ok((!extra).then_some(destination))
    }
}

fn describe(index: usize, profile: Option<Profile>) -> Row {
    let profile = profile.filter(Profile::readable);
    let result = if index >= store::MAX_HOSTS {
        Err("Only the first 128 hosts can connect. Edit or remove earlier entries.".into())
    } else if let Some(p) = &profile {
        p.validate()
    } else {
        Err("Invalid or oversized entry. Repair the configuration or replace this entry.".into())
    };
    let (files, issue) = match result {
        Ok(address) => (address, None),
        Err(error) => (None, Some(error)),
    };
    Row {
        index,
        profile,
        issue,
        files,
    }
}

fn resolve(path: &Path, selection: &Selection) -> Result<Row, String> {
    let snapshot = store::read(path)?;
    if snapshot.revision != selection.revision {
        return Err(STALE.into());
    }
    let index = selection.index;
    let row = describe(
        index,
        snapshot
            .entries
            .into_iter()
            .nth(index)
            .ok_or("Choose a listed remote host.")?,
    );
    if let Some(error) = row.issue {
        return Err(error);
    }
    Ok(row)
}

// The shared launcher normally sends ~/.jshrc to an incognito session
// and can fall back to another login shell on deployment failure. Approval
// covers only the selected deployment. Do not copy a local startup file.
fn deployment_command(config: &RemoteHostConfig, script: &Path) -> Vec<String> {
    let mut command = config.deployed_argv_with_script(script);
    let mut flags = vec!["--fallback".to_owned(), "fail".to_owned()];
    if config.deploy == "incognito" {
        flags.push("--no-rc".into());
    }
    // /bin/sh, launcher, options, transport and finally the SSH arguments.
    command.splice(2..2, flags);
    command
}

// A profile can be imported from TOML. Reject non-program files before
// the uploader reads their contents or tries to hash a device or FIFO.
fn check_artifact(path: &Path) -> Result<(), String> {
    use std::{
        fs::OpenOptions,
        io::Read,
        os::unix::fs::{OpenOptionsExt, PermissionsExt},
    };
    const INVALID: &str = "Select a regular executable Linux jsh binary for deployment.";
    let mut file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NONBLOCK | libc::O_NOCTTY | libc::O_NOFOLLOW)
        .open(path)
        .map_err(|_| INVALID)?;
    let info = file.metadata().map_err(|_| INVALID)?;
    let mut magic = [0; 4];
    if !info.is_file()
        || info.permissions().mode() & 0o111 == 0
        || file.read_exact(&mut magic).is_err()
        || &magic != b"\x7fELF"
    {
        return Err(INVALID.into());
    }
    Ok(())
}

fn argv(path: &Path, selection: &Selection) -> Result<Vec<OsString>, String> {
    let profile = resolve(path, selection)?.profile.ok_or("Invalid host.")?;
    if profile.connection != "jsh" {
        return Err("Use the SSH helper for this host.".into());
    }
    let config = profile.config();
    let command = if profile.deploy == "off" {
        config.plain_argv()
    } else {
        if let Some(path) = config.deploy_artifact.as_deref() {
            check_artifact(Path::new(path))?;
        }
        let script = publish_launcher()
            .map_err(|error| format!("Cannot prepare jsh deployment: {error}"))?;
        deployment_command(&config, &script)
    };
    Ok(command.into_iter().map(OsString::from).collect())
}

pub(crate) fn launch_argv(selection: &Selection) -> Result<Vec<OsString>, String> {
    if crate::cli::launch_options().safe_mode {
        return Err(SAFE_MODE.into());
    }
    argv(&store::path()?, selection)
}

fn execute(path: &Path, action: Action) -> Result<Response, String> {
    let snapshot = match action {
        Action::List => store::read(path)?,
        Action::Save {
            revision,
            index,
            profile,
        } => {
            profile.validate()?;
            store::save(path, &revision, index, &profile)?
        }
        Action::Delete { revision, index } => store::delete(path, &revision, index)?,
        Action::Resolve { selection } => {
            return resolve(path, &selection)
                .map(Box::new)
                .map(Response::Resolved)
        }
    };
    Ok(Response::Library {
        path: safe_inline_display(&path.to_string_lossy(), 4096),
        revision: snapshot.revision,
        total: snapshot.total,
        limit: store::MAX_HOSTS,
        entries: snapshot
            .entries
            .into_iter()
            .enumerate()
            .map(|(i, p)| describe(i, p))
            .collect(),
    })
}

#[tauri::command]
pub(crate) async fn remote_hosts<R: tauri::Runtime>(
    window: tauri::WebviewWindow<R>,
    action: Action,
) -> Result<Response, String> {
    crate::require_terminal_window(&window)?;
    if crate::cli::launch_options().safe_mode {
        return Err(SAFE_MODE.into());
    }
    tauri::async_runtime::spawn_blocking(move || execute(&store::path()?, action))
        .await
        .map_err(|_| "Remote hosts worker is unavailable.".to_owned())?
}

#[cfg(test)]
mod tests;
