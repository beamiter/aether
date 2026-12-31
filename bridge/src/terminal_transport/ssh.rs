//! One authenticated OpenSSH relay, with an absolute deadline per RPC.
use super::{
    read_record, reply_forward::read_validated_reply, valid_identity, write_record, Command, Reply,
    Request, HOST_CHANGED, IDENTIFY_CAPABILITIES_REQUEST, MAX_REPLY, MAX_REQUEST, VERSION,
};
use crate::{semantic::Attachment, SSH_DENSE_FRAME_VERSION};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::Value;
use std::{
    io::{self, BufReader, Read, Write},
    os::{fd::OwnedFd, unix::net::UnixStream},
    path::Path,
    process::{Child, Command as ProcessCommand, Stdio},
    time::{Duration, Instant},
};

mod docker;
mod local;
pub use docker::serve_ephemeral_files;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(8);

#[derive(Clone)]
pub struct Endpoint {
    destination: String,
    remote_command: String,
}

// Keep the full address in saved shells, so changing a host profile cannot
// retarget an existing tab. Pass the port to ssh as a separate argument.
fn address(destination: &str) -> Result<(std::borrow::Cow<'_, str>, Option<u16>), String> {
    let Some(uri) = destination.strip_prefix("ssh://") else {
        return Ok((destination.into(), None));
    };
    let invalid = || "Use ssh://[user@]host:port with a port from 1 to 65535.".to_owned();
    let (authority, raw) = uri.rsplit_once(':').ok_or_else(invalid)?;
    let port = raw
        .parse::<u16>()
        .ok()
        .filter(|n| *n != 0 && raw.bytes().all(|b| b.is_ascii_digit()))
        .ok_or_else(invalid)?;
    let (user, host) = authority
        .split_once('@')
        .map_or((None, authority), |(u, h)| (Some(u), h));
    if user.is_some_and(|u| u.contains([':', '[', ']'])) {
        return Err(invalid());
    }
    if let Some(ip) = host.strip_prefix('[').and_then(|h| h.strip_suffix(']')) {
        ip.parse::<std::net::Ipv6Addr>().map_err(|_| invalid())?;
        return Ok((
            user.map_or_else(|| ip.to_owned(), |u| format!("{u}@{ip}"))
                .into(),
            Some(port),
        ));
    }
    if host.contains([':', '[', ']']) {
        return Err(invalid());
    }
    Ok((authority.into(), Some(port)))
}

impl Endpoint {
    /// `destination` is an OpenSSH host alias or [user@]host. The remote
    /// service paths come from the trusted native application's settings.
    pub fn new(
        destination: &str,
        helper: Option<&Path>,
        socket: Option<&Path>,
    ) -> Result<Self, String> {
        Self::helper(destination, helper, "stdio", socket)
    }

    pub fn files(destination: &str, helper: Option<&Path>) -> Result<Self, String> {
        Self::helper(destination, helper, "files", None)
    }

    pub fn ssh_address(&self) -> Result<(String, Option<u16>), String> {
        let (host, port) = address(&self.destination)?;
        Ok((host.into_owned(), port))
    }

    pub fn destination(&self) -> &str {
        &self.destination
    }

    fn helper(
        destination: &str,
        helper: Option<&Path>,
        mode: &str,
        socket: Option<&Path>,
    ) -> Result<Self, String> {
        let destination = destination.trim();
        if destination.len() > 255 {
            return Err("The SSH address exceeds 255 bytes.".into());
        }
        let (target, _) = address(destination)?;
        if target.is_empty()
            || !target.bytes().all(|c| {
                c.is_ascii_alphanumeric()
                    || matches!(c, b'.' | b'-' | b'_' | b'@' | b':' | b'[' | b']')
            })
            || target.split('@').count() > 2
            || target
                .split('@')
                .any(|part| part.is_empty() || part.starts_with('-'))
        {
            return Err("Enter an SSH host alias or user@host.".into());
        }
        let mut remote_command = match helper {
            Some(path) => format!("exec {} {mode}", quote_absolute_path(path)?),
            None => format!("exec aether-terminal-host {mode}"),
        };
        if let Some(socket) = socket {
            remote_command.push(' ');
            remote_command.push_str(&quote_absolute_path(socket)?);
        }
        Ok(Self {
            destination: destination.into(),
            remote_command,
        })
    }

    pub fn connect(&self) -> io::Result<Relay> {
        let (channel, peer) = UnixStream::pair()?;
        let stdin: OwnedFd = peer.try_clone()?.into();
        let stdout: OwnedFd = peer.into();
        let (host, port) = address(&self.destination).map_err(io::Error::other)?;
        let mut ssh = ProcessCommand::new("ssh");
        if let Some(port) = port {
            ssh.arg("-p").arg(port.to_string());
        }
        let child = ssh
            .args([
                "-T",
                "-o",
                "BatchMode=yes",
                "-o",
                "StrictHostKeyChecking=yes",
                "-o",
                "ConnectTimeout=5",
                "-o",
                "ServerAliveInterval=5",
                "-o",
                "ServerAliveCountMax=1",
                "-o",
                "ControlMaster=no",
                "-o",
                "ControlPath=none",
                "-o",
                "ClearAllForwardings=yes",
                "-o",
                "ForwardAgent=no",
                "-o",
                "ForwardX11=no",
                "-o",
                "PermitLocalCommand=no",
                "--",
            ])
            .arg(host.as_ref())
            .arg(&self.remote_command)
            .stdin(Stdio::from(stdin))
            .stdout(Stdio::from(stdout))
            .stderr(Stdio::null())
            .spawn()?;
        Ok(Relay {
            child: Some(child),
            channel: BufReader::new(DeadlineStream {
                channel,
                deadline: Instant::now(),
                label: "SSH terminal",
                last_read_timeout: None,
                last_write_timeout: None,
            }),
            next_request: 1,
            host: None,
            packed_snapshots: false,
            clipboard_supported: false,
            observation_supported: false,
            close_work_supported: false,
            close_batch_supported: false,
            projected_history_supported: false,
            history_navigation_supported: false,
            directory_supported: false,
            files_broker_supported: false,
            files_scope: None,
            docker_container: None,
            local_files: None,
        })
    }
}

fn quote_absolute_path(path: &Path) -> Result<String, String> {
    let value = path
        .to_str()
        .filter(|value| {
            path.is_absolute() && value.len() <= 4096 && !value.chars().any(char::is_control)
        })
        .ok_or("SSH terminal service paths must be absolute UTF-8 paths.")?;
    Ok(format!("'{}'", value.replace('\'', "'\\''")))
}

const TIMEOUT_REFRESH_GRANULARITY: Duration = Duration::from_millis(25);

struct DeadlineStream {
    channel: UnixStream,
    deadline: Instant,
    label: &'static str,
    last_read_timeout: Option<(Instant, Duration)>,
    last_write_timeout: Option<(Instant, Duration)>,
}

impl DeadlineStream {
    fn remaining(&self) -> io::Result<(Instant, Duration)> {
        let now = Instant::now();
        let remaining = self
            .deadline
            .checked_duration_since(now)
            .filter(|time| !time.is_zero())
            .ok_or_else(|| {
                io::Error::new(
                    io::ErrorKind::TimedOut,
                    format!("{} request timed out", self.label),
                )
            })?;
        Ok((now, remaining))
    }

    fn needs_timeout_update(
        cached: Option<(Instant, Duration)>,
        now: Instant,
        remaining: Duration,
    ) -> bool {
        match cached {
            Some((set_at, set_duration)) => {
                // Update if deadline moved further out or elapsed past granularity.
                remaining > set_duration
                    || now.saturating_duration_since(set_at) >= TIMEOUT_REFRESH_GRANULARITY
            }
            None => true,
        }
    }
}

impl Read for DeadlineStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let (now, remaining) = self.remaining()?;
        if Self::needs_timeout_update(self.last_read_timeout, now, remaining) {
            self.channel.set_read_timeout(Some(remaining))?;
            self.last_read_timeout = Some((now, remaining));
        }
        self.channel.read(buf)
    }
}

impl Write for DeadlineStream {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        let (now, remaining) = self.remaining()?;
        if Self::needs_timeout_update(self.last_write_timeout, now, remaining) {
            self.channel.set_write_timeout(Some(remaining))?;
            self.last_write_timeout = Some((now, remaining));
        }
        self.channel.write(buf)
    }

    fn flush(&mut self) -> io::Result<()> {
        self.channel.flush()
    }
}

pub struct Relay {
    child: Option<Child>,
    channel: BufReader<DeadlineStream>,
    next_request: u32,
    host: Option<String>,
    packed_snapshots: bool,
    clipboard_supported: bool,
    observation_supported: bool,
    close_work_supported: bool,
    close_batch_supported: bool,
    projected_history_supported: bool,
    history_navigation_supported: bool,
    directory_supported: bool,
    files_broker_supported: bool,
    files_scope: Option<super::files_broker::Claim>,
    docker_container: Option<String>,
    local_files: Option<local::LocalLease>,
}

impl Relay {
    /// Discover the owner before sending any saved session identity. Bind
    /// subsequent requests as stdio can reach a replacement Unix socket even
    /// on the same authenticated SSH connection.
    pub fn bind_host(&mut self, expected: Option<&str>) -> Result<String, String> {
        let reply: Value = self
            .exchange_with_id(
                IDENTIFY_CAPABILITIES_REQUEST,
                VERSION,
                Command::Identify,
                MAX_REQUEST,
                MAX_REPLY,
                read_record,
            )
            .map_err(|_| "SSH terminal owner identity is unavailable.")??;
        let identity = reply
            .as_str()
            .or_else(|| reply.get("instance").and_then(Value::as_str))
            .filter(|identity| valid_identity(identity))
            .ok_or("Invalid SSH terminal owner identity.")?;
        if expected.is_some_and(|expected| expected != identity) {
            return Err(HOST_CHANGED.into());
        }
        self.host = Some(identity.to_owned());
        self.projected_history_supported = super::history::negotiated(&reply);
        self.history_navigation_supported = super::history::navigation_negotiated(&reply);
        self.close_batch_supported = reply.get("close_batch_version").and_then(Value::as_u64)
            == Some(u64::from(super::close_batch::VERSION))
            && reply
                .get("close_batch_relay_version")
                .and_then(Value::as_u64)
                == Some(u64::from(super::close_batch::VERSION));
        self.close_work_supported = reply.get("close_work_version").and_then(Value::as_u64)
            == Some(1)
            && reply
                .get("close_work_relay_version")
                .and_then(Value::as_u64)
                == Some(1);
        self.observation_supported = reply
            .get("frame_observation_version")
            .and_then(Value::as_u64)
            == Some(u64::from(super::observe::VERSION))
            && reply
                .get("frame_observation_relay_version")
                .and_then(Value::as_u64)
                == Some(u64::from(super::observe::VERSION));
        self.clipboard_supported = reply.get("osc52_clipboard_version").and_then(Value::as_u64)
            == Some(u64::from(super::clipboard::VERSION))
            && reply
                .get("osc52_clipboard_relay_version")
                .and_then(Value::as_u64)
                == Some(u64::from(super::clipboard::VERSION));
        self.files_broker_supported = reply.get("files_broker_version").and_then(Value::as_u64)
            == Some(u64::from(super::files_broker::BROKER_VERSION))
            && reply
                .get("files_broker_relay_version")
                .and_then(Value::as_u64)
                == Some(u64::from(super::files_broker::BROKER_VERSION));
        self.directory_supported = reply
            .get("directory_observation_version")
            .and_then(Value::as_u64)
            == Some(u64::from(super::directory::VERSION))
            && reply
                .get("directory_observation_relay_version")
                .and_then(Value::as_u64)
                == Some(u64::from(super::directory::VERSION));
        let version = Some(u64::from(SSH_DENSE_FRAME_VERSION));
        self.packed_snapshots = reply.get("packed_snapshot_version").and_then(Value::as_u64)
            == version
            && reply
                .get("packed_snapshot_relay_version")
                .and_then(Value::as_u64)
                == version;
        Ok(identity.to_owned())
    }

    pub fn supports_files_broker(&self) -> bool {
        self.files_broker_supported
    }
    pub fn prepare_files_grant(
        &mut self,
        owner: Attachment,
        root: Option<String>,
    ) -> io::Result<Result<super::files_broker::Grant, String>> {
        if !self.files_broker_supported || self.host.is_none() {
            return Ok(Err(
                "Update the SSH terminal owner and relay for pinned Files scopes.".into(),
            ));
        }
        let result = self.exchange(
            Command::PrepareFilesGrant {
                owner: owner.clone(),
                root,
            },
            MAX_REQUEST,
            MAX_REPLY,
        )?;
        Ok(result.and_then(|grant: super::files_broker::Grant| {
            grant.directory.validate(&owner)?;
            if grant.owner != owner
                || self.host.as_deref() != Some(&grant.instance)
                || !valid_identity(&grant.token)
                || !crate::remote_files::valid_stamp(&grant.stamp)
                || !grant.root.starts_with('/')
            {
                return Err("Invalid pinned Files grant.".into());
            }
            Ok(grant)
        }))
    }
    pub fn claim_files_grant(
        &mut self,
        token: &str,
    ) -> io::Result<Result<super::files_broker::Claim, String>> {
        if !self.files_broker_supported || self.host.is_none() || self.files_scope.is_some() {
            return Ok(Err("Pinned Files owner is unavailable.".into()));
        }
        let result = self.exchange(
            Command::ClaimFilesGrant {
                token: token.into(),
            },
            MAX_REQUEST,
            MAX_REPLY,
        )?;
        Ok(result.and_then(|claim: super::files_broker::Claim| {
            if claim.token != token
                || self.host.as_deref() != Some(&claim.instance)
                || !claim.root.starts_with('/')
                || !crate::remote_files::valid_stamp(&claim.stamp)
            {
                return Err("The Files claim changed owner or scope.".into());
            }
            self.files_scope = Some(claim.clone());
            self.channel.get_mut().label = "SSH Files";
            Ok(claim)
        }))
    }
    pub fn files_scope(&self) -> Option<&super::files_broker::Claim> {
        self.files_scope.as_ref()
    }

    pub fn supports_directory_observation(&self) -> bool {
        self.directory_supported
    }
    pub fn call_directory(
        &mut self,
        owner: Attachment,
    ) -> io::Result<Result<super::directory::Observation, String>> {
        if !self.directory_supported || self.host.is_none() {
            return Ok(Err(
                "Update the SSH terminal owner and relay to observe its directory.".into(),
            ));
        }
        let result = self.exchange(
            Command::ObserveDirectory {
                owner: owner.clone(),
            },
            MAX_REQUEST,
            MAX_REPLY,
        )?;
        Ok(
            result.and_then(|observation: super::directory::Observation| {
                observation.validate(&owner)?;
                Ok(observation)
            }),
        )
    }

    pub fn supports_projected_history(&self) -> bool {
        self.projected_history_supported && self.host.is_some()
    }
    pub fn supports_history_navigation(&self) -> bool {
        self.supports_projected_history() && self.history_navigation_supported
    }
    fn require_projected_history(&self) -> io::Result<()> {
        if self.supports_projected_history() {
            Ok(())
        } else {
            Err(io::Error::new(
                io::ErrorKind::Unsupported,
                "Update the SSH terminal owner and helper to use projected history and find.",
            ))
        }
    }
    pub fn history_projected(
        &mut self,
        owner: Attachment,
        offset: usize,
        frame_version: u8,
        compact_offsets: bool,
        anchor: Option<crate::protocol_v4::HistorySource>,
        shift: i32,
    ) -> io::Result<Result<String, String>> {
        self.require_projected_history()?;
        self.exchange(
            Command::HistoryProjected {
                owner,
                offset,
                frame_version,
                compact_offsets,
                anchor,
                shift,
            },
            MAX_REQUEST,
            MAX_REPLY,
        )
    }
    pub fn search_history(
        &mut self,
        owner: Attachment,
        mut search: crate::history_search::HistorySearchRequest,
        frame_version: u8,
        compact_offsets: bool,
    ) -> io::Result<Result<crate::history_search::HistorySearchResponse, String>> {
        self.require_projected_history()?;
        // The helper relaying stdio and the process retaining the archive
        // may upgrade separately. An older one rejects unknown request fields.
        if !self.supports_history_navigation() {
            if search.whole_word {
                return Ok(Err(
                    "Update the SSH helper and owner or turn off Whole word.".into(),
                ));
            }
            if search.direction.seeks_edge() {
                return Ok(Err(
                    "Update the SSH helper and owner to jump between history matches.".into(),
                ));
            }
            search.reuse_page = None;
        }
        let reuse_page = search.reuse_page;
        let id = search.id;
        let result = self.exchange(
            Command::SearchHistory {
                owner: owner.clone(),
                search,
                frame_version,
                compact_offsets,
            },
            MAX_REQUEST,
            MAX_REPLY,
        )?;
        use crate::history_search::HistorySearchResponse;
        Ok(result.and_then(|mut reply| {
            match &mut reply {
                HistorySearchResponse::Match {
                    page_id, can_seek, ..
                } if !self.supports_history_navigation() => {
                    *page_id = None;
                    *can_seek = false;
                }
                HistorySearchResponse::PageMatch {
                    owner: source,
                    id: search_id,
                    page_id,
                    ..
                } if *source != owner || *search_id != id || Some(*page_id) != reuse_page => {
                    return Err("SSH history page changed. Search again.".into());
                }
                _ => {}
            }
            Ok(reply)
        }))
    }
    pub fn history_copy(
        &mut self,
        owner: Attachment,
        selection: super::history::Selection,
    ) -> io::Result<Result<super::history::CopyReceipt, String>> {
        self.require_projected_history()?;
        self.exchange(
            Command::HistoryCopy { owner, selection },
            MAX_REQUEST,
            MAX_REPLY,
        )
    }

    pub fn supports_close_batch(&self) -> bool {
        self.close_batch_supported && self.host.is_some()
    }
    pub fn close_batch_work(
        &mut self,
        owner: Attachment,
    ) -> io::Result<Result<super::close_batch::WorkProof, String>> {
        if !self.supports_close_batch() {
            return Ok(Err(
                "Update the SSH helper and relay for exact grouped close.".into(),
            ));
        }
        self.exchange(Command::CloseBatchWork { owner }, MAX_REQUEST, MAX_REQUEST)
    }
    pub fn close_batch_guarded(
        &mut self,
        owner: Attachment,
        identity: String,
        confirmed: bool,
    ) -> io::Result<Result<crate::live::CloseOutcome, String>> {
        if !self.supports_close_batch() {
            return Ok(Err(
                "Update the SSH helper and relay for exact grouped close.".into(),
            ));
        }
        self.exchange(
            Command::CloseBatchGuarded {
                owner,
                identity,
                confirmed,
            },
            MAX_REQUEST,
            MAX_REQUEST,
        )
    }
    pub fn supports_close_work(&self) -> bool {
        self.close_work_supported && self.host.is_some()
    }
    pub fn close_work(
        &mut self,
        owner: Attachment,
    ) -> io::Result<Result<crate::live::CloseWork, String>> {
        if !self.supports_close_work() {
            return Ok(Err("SSH close work observation unavailable.".into()));
        }
        self.exchange(Command::CloseWork { owner }, MAX_REQUEST, MAX_REQUEST)
    }
    pub fn close_guarded(
        &mut self,
        owner: Attachment,
        confirmed: bool,
    ) -> io::Result<Result<crate::live::CloseOutcome, String>> {
        if !self.supports_close_work() {
            return Ok(Err("SSH close work observation unavailable.".into()));
        }
        self.exchange(
            Command::CloseGuarded { owner, confirmed },
            MAX_REQUEST,
            MAX_REQUEST,
        )
    }
    pub fn call_observation(
        &mut self,
        owner: Attachment,
        revision: Option<u32>,
    ) -> io::Result<Result<super::observe::Observation, String>> {
        if !self.observation_supported || self.host.is_none() {
            return Ok(Err(
                "Update the SSH terminal owner and helper to show passive split panes.".into(),
            ));
        }
        self.call_frame(Command::ObserveFrame { owner, revision })
    }

    pub fn supports_clipboard(&self) -> bool {
        self.clipboard_supported
    }

    pub fn call_clipboard(
        &mut self,
        owner: Attachment,
        command: super::clipboard::Command,
    ) -> io::Result<Result<super::clipboard::Reply, String>> {
        if !self.clipboard_supported || self.host.is_none() {
            return Ok(Err(
                "Update the SSH terminal owner and helper to use clipboard effects.".into(),
            ));
        }
        self.exchange(
            Command::Clipboard { owner, command },
            MAX_REQUEST,
            super::clipboard::REPLY_LIMIT,
        )
    }

    pub fn supports_packed_snapshots(&self) -> bool {
        self.packed_snapshots
    }

    /// An I/O error ends the relay. The caller can recover the known session
    /// on a new relay without retransmitting the interrupted operation.
    pub fn call(&mut self, command: Command) -> io::Result<Result<Value, String>> {
        self.exchange(command, MAX_REQUEST, MAX_REPLY)
    }

    /// Receive a frame response with full JSON validation and a raw payload.
    pub fn call_frame<T: DeserializeOwned>(
        &mut self,
        command: Command,
    ) -> io::Result<Result<T, String>> {
        self.exchange_with(command, MAX_REQUEST, MAX_REPLY, read_validated_reply)
    }

    pub(crate) fn exchange<C: Serialize, T: DeserializeOwned>(
        &mut self,
        command: C,
        request_limit: usize,
        response_limit: usize,
    ) -> io::Result<Result<T, String>> {
        self.exchange_with(command, request_limit, response_limit, read_record)
    }

    // Files negotiates extensions independently of the terminal protocol.
    // A legacy helper can reject the request version in a base-version reply.
    pub(crate) fn exchange_files<C: Serialize, T: DeserializeOwned>(
        &mut self,
        version: u8,
        command: C,
        limit: usize,
    ) -> io::Result<Result<T, String>> {
        let request = self.allocate_request()?;
        self.exchange_with_id(request, version, command, limit, limit, read_record)
    }

    fn exchange_with<C: Serialize, T>(
        &mut self,
        command: C,
        request_limit: usize,
        response_limit: usize,
        read_reply: impl FnOnce(&mut BufReader<DeadlineStream>, usize) -> io::Result<Option<Reply<T>>>,
    ) -> io::Result<Result<T, String>> {
        let request = self.allocate_request()?;
        self.exchange_with_id(
            request,
            VERSION,
            command,
            request_limit,
            response_limit,
            read_reply,
        )
    }

    fn allocate_request(&mut self) -> io::Result<u32> {
        let request = self.next_request;
        self.next_request = request.checked_add(1).ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                format!("{} request IDs exhausted", self.channel.get_ref().label),
            )
        })?;
        Ok(request)
    }

    fn exchange_with_id<C: Serialize, T>(
        &mut self,
        request: u32,
        version: u8,
        command: C,
        request_limit: usize,
        response_limit: usize,
        read_reply: impl FnOnce(&mut BufReader<DeadlineStream>, usize) -> io::Result<Option<Reply<T>>>,
    ) -> io::Result<Result<T, String>> {
        self.channel.get_mut().deadline = Instant::now() + REQUEST_TIMEOUT;
        write_record(
            self.channel.get_mut(),
            &Request {
                protocol: version,
                request,
                host: self.host.clone(),
                command,
            },
            request_limit,
        )?;
        let reply = read_reply(&mut self.channel, response_limit)?.ok_or_else(|| {
            io::Error::new(
                io::ErrorKind::UnexpectedEof,
                format!("{} relay closed", self.channel.get_ref().label),
            )
        })?;
        if reply.protocol != VERSION || reply.request != request {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                format!(
                    "{} reply does not match the request",
                    self.channel.get_ref().label
                ),
            ));
        }
        Ok(reply.result)
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        let _ = self
            .channel
            .get_ref()
            .channel
            .shutdown(std::net::Shutdown::Both);
        if let Some(mut child) = self.child.take() {
            if let Some(lease) = self.local_files.take() {
                local::retire(child, lease);
            } else {
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profile_port_is_retained_and_parsed_without_ssh_option_or_command_syntax() {
        for (destination, host) in [
            ("ssh://ops@lab:2200", "ops@lab"),
            ("ssh://[::1]:2200", "::1"),
            ("ssh://ops@[2001:db8::1]:2200", "ops@2001:db8::1"),
        ] {
            let endpoint = Endpoint::new(destination, None, None).unwrap();
            assert_eq!(endpoint.destination(), destination);
            assert_eq!(
                Endpoint::files(destination, None).unwrap().destination(),
                destination
            );
            let (target, port) = address(destination).unwrap();
            assert_eq!(target, host);
            assert_eq!(port, Some(2200));
        }
        for bad in [
            "-v:22",
            "foo:-1",
            "a@-x:22",
            "alice:password@foo:22",
            "foo:0",
            "host:65536",
            "foo:22/x",
            "::1:22",
            "[abc]:22",
            "user@a@b:22",
            "x :33",
            "x:+22",
            "@host:22",
        ] {
            assert!(
                Endpoint::new(&format!("ssh://{bad}"), None, None).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn endpoint_uses_a_single_quoted_remote_command_and_refuses_option_like_hosts() {
        let endpoint = Endpoint::new(
            "ubuntu@192.0.2.10",
            Some(Path::new("/opt/aether's tools/host")),
            Some(Path::new("/run/user/1000/term.sock")),
        )
        .unwrap();
        assert_eq!(
            endpoint.remote_command,
            "exec '/opt/aether'\\''s tools/host' stdio '/run/user/1000/term.sock'"
        );
        for host in ["-F", "user@", "u@a@b", "a;sh", "u@h\n-q", "ssh://u@h"] {
            assert!(Endpoint::new(host, None, None).is_err(), "accepted {host}");
        }
        for host in ["::1", "_operator@2001:db8::10", "lab-terminal"] {
            assert!(Endpoint::new(host, None, None).is_ok(), "refused {host}");
        }
        assert!(Endpoint::new("machine", Some(Path::new("aether-terminal-host")), None).is_err());
    }

    #[test]
    fn an_expired_operation_cannot_read_or_write() {
        let (channel, _peer) = UnixStream::pair().unwrap();
        let mut stream = DeadlineStream {
            channel,
            deadline: Instant::now(),
            label: "SSH terminal",
            last_read_timeout: None,
            last_write_timeout: None,
        };
        assert_eq!(
            stream.read(&mut [0; 1]).unwrap_err().kind(),
            io::ErrorKind::TimedOut
        );
        assert_eq!(
            stream.write(&[0; 1]).unwrap_err().kind(),
            io::ErrorKind::TimedOut
        );
    }
}
