//! Owned OSC52 side effects for the headless terminal host. Native clipboard
//! access stays in the desktop; the helper holds only bounded, scoped replies.
use super::{valid_identity, LiveBridge};
use crate::semantic::{session_id, Attachment};
use base64::{engine::general_purpose::STANDARD, Engine};
use jterm_engine::clipboard::{ReadQuery, MAX_CLIPBOARD_BYTES};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant},
};

pub const VERSION: u8 = 1;
pub const CHUNK_BYTES: usize = 64 * 1024;
pub const REPLY_LIMIT: usize = MAX_CLIPBOARD_BYTES * 6 + 4096;
const LEASE: Duration = Duration::from_secs(5);

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum Command {
    Configure {
        scope: String,
        sequence: u32,
        expected: Option<String>,
        read: bool,
        write: bool,
        refresh: bool,
    },
    Poll {
        scope: String,
        policy: String,
    },
    ReadChunk {
        scope: String,
        policy: String,
        ticket: String,
        offset: u32,
        base64: String,
    },
    FinishRead {
        scope: String,
        policy: String,
        ticket: String,
    },
    DenyRead {
        scope: String,
        policy: String,
        ticket: String,
    },
    Retire {
        scope: String,
        policy: String,
    },
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ReadTicket {
    pub id: String,
    pub max_bytes: u32,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Reply {
    Policy {
        policy: String,
        applied: bool,
    },
    Effects {
        policy: String,
        write: Option<String>,
        read: Option<ReadTicket>,
    },
    Progress {
        ticket: String,
        next_offset: u32,
    },
    Completed {
        ticket: String,
        accepted: bool,
    },
    Retired,
}

// The bridge deliberately has no GUI/core application dependency. Keep this
// host presentation predicate equal to jterm_core's terminal surface policy;
// the native desktop validates remote writes independently before publication.
pub fn is_spoofing(ch: char) -> bool {
    (ch.is_whitespace() && ch != ' ')
        || matches!(ch,
        '\u{00ad}' | '\u{034f}' | '\u{061c}' | '\u{115f}'..='\u{1160}' | '\u{17b4}'..='\u{17b5}' |
        '\u{180b}'..='\u{180f}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' |
        '\u{3164}' | '\u{fe00}'..='\u{fe0f}' | '\u{feff}' | '\u{ffa0}' | '\u{fff0}'..='\u{fffb}' |
        '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}' | '\u{e0000}'..='\u{e0fff}')
}
pub fn valid_write(text: &str) -> bool {
    text.len() <= MAX_CLIPBOARD_BYTES
        && !text.chars().any(|ch| {
            !matches!(ch, '\r' | '\n' | '\t')
                && (ch.is_control() || ch == '\u{fffd}' || is_spoofing(ch))
        })
}

struct Pending {
    ticket: ReadTicket,
    query: ReadQuery,
    bytes: Vec<u8>,
}
struct Channel {
    owner: Attachment,
    scope: Option<String>,
    sequence: u32,
    policy: String,
    read: bool,
    write: bool,
    guard: Option<Arc<AtomicBool>>,
    pending: Option<Pending>,
    expires: Option<Instant>,
}
impl Drop for Channel {
    fn drop(&mut self) {
        if let Some(guard) = &self.guard {
            guard.store(false, Ordering::Release);
        }
    }
}
impl Channel {
    fn new(owner: Attachment) -> Result<Self, String> {
        Ok(Self {
            owner,
            scope: None,
            sequence: 0,
            policy: session_id()?,
            read: false,
            write: false,
            guard: None,
            pending: None,
            expires: None,
        })
    }
    fn retire(&mut self, bridge: &mut LiveBridge) {
        if let Some(guard) = self.guard.take() {
            guard.store(false, Ordering::Release);
        }
        self.pending = None;
        self.read = false;
        self.write = false;
        self.expires = None;
        bridge.configure_clipboard_access(false, None, is_spoofing);
    }
    fn rotate_policy(&mut self) -> Result<(), String> {
        self.policy.clear();
        self.policy = session_id()?;
        Ok(())
    }
    fn expire(&mut self, bridge: &mut LiveBridge, now: Instant) -> Result<bool, String> {
        if !self.expires.is_some_and(|expires| now >= expires) {
            return Ok(false);
        }
        self.retire(bridge);
        self.rotate_policy()?;
        Ok(true)
    }
    fn context(&self, scope: &str, policy: &str, now: Instant) -> Result<(), String> {
        if self.scope.as_deref() != Some(scope)
            || self.policy != policy
            || self.expires.is_none_or(|expires| now >= expires)
        {
            return Err("SSH clipboard policy expired. Refresh authorization.".into());
        }
        Ok(())
    }
    fn renew(&mut self, now: Instant) {
        self.expires = Some(now + LEASE);
    }
    fn finish(
        &mut self,
        bridge: &mut LiveBridge,
        owner: &Attachment,
        ticket: &str,
        deny: bool,
    ) -> Result<Reply, String> {
        if self
            .pending
            .as_ref()
            .is_none_or(|pending| pending.ticket.id != ticket)
        {
            return Err("SSH clipboard query expired.".into());
        }
        let pending = self.pending.take().unwrap();
        let text = if deny {
            None
        } else {
            Some(String::from_utf8(pending.bytes).map_err(|_| {
                let _ = bridge.reply_clipboard_read(owner, &pending.query, None);
                "SSH clipboard response must be UTF-8.".to_owned()
            })?)
        };
        let accepted = bridge.reply_clipboard_read(owner, &pending.query, text.as_deref())?;
        Ok(Reply::Completed {
            ticket: ticket.into(),
            accepted,
        })
    }
}

#[derive(Default)]
pub(super) struct Channels {
    channels: HashMap<String, Channel>,
}
impl Channels {
    pub(super) fn remove(&mut self, session: &str) {
        self.channels.remove(session);
    }
    pub(super) fn retire(&mut self, session: &str, bridge: &mut LiveBridge) {
        if let Some(channel) = self.channels.get_mut(session) {
            channel.retire(bridge);
            let _ = channel.rotate_policy();
        }
    }
    pub(super) fn next_deadline(&self) -> Option<Instant> {
        self.channels
            .values()
            .filter_map(|channel| channel.expires)
            .min()
    }
    pub(super) fn retain(&mut self, mut live: impl FnMut(&str) -> bool) {
        self.channels.retain(|session, _| live(session));
    }
    pub(super) fn expire(&mut self, session: &str, bridge: &mut LiveBridge, now: Instant) -> bool {
        self.channels.get_mut(session).is_some_and(|channel| {
            if bridge.validate_input(&channel.owner).is_err()
                && (channel.read || channel.write || channel.pending.is_some())
            {
                channel.retire(bridge);
                let _ = channel.rotate_policy();
                return true;
            }
            channel.expire(bridge, now).unwrap_or_else(|_| {
                channel.retire(bridge);
                true
            })
        })
    }
    pub(super) fn execute(
        &mut self,
        bridge: &mut LiveBridge,
        owner: Attachment,
        command: Command,
        now: Instant,
    ) -> Result<Reply, String> {
        bridge.validate_attachment(&owner)?;
        if !self.channels.contains_key(&owner.session) {
            self.channels
                .insert(owner.session.clone(), Channel::new(owner.clone())?);
        }
        let channel = self.channels.get_mut(&owner.session).unwrap();
        if channel.owner != owner {
            channel.retire(bridge);
            *channel = Channel::new(owner.clone())?;
        }
        channel.expire(bridge, now)?;
        let writable = bridge.validate_input(&owner).is_ok();
        if !writable {
            if channel.read || channel.write || channel.pending.is_some() {
                channel.retire(bridge);
                channel.rotate_policy()?;
            }
            return match command {
                Command::Retire { .. }
                | Command::Configure {
                    read: false,
                    write: false,
                    ..
                } => Ok(Reply::Retired),
                _ => Err("SSH clipboard requires the current writable terminal owner.".into()),
            };
        }
        if !valid_identity(&channel.policy) {
            return Err(
                "SSH clipboard authorization is unavailable. Recover the terminal before retrying."
                    .into(),
            );
        }
        match command {
            Command::Configure {
                scope,
                sequence,
                expected,
                read,
                write,
                refresh,
            } => {
                if !valid_identity(&scope) || sequence == 0 {
                    return Err("Invalid SSH clipboard scope.".into());
                }
                // The initial probe and every stale CAS only disclose a fresh
                // challenge. They never install a permission or consume data.
                if expected.as_deref() != Some(&channel.policy) {
                    return Ok(Reply::Policy {
                        policy: channel.policy.clone(),
                        applied: false,
                    });
                }
                if channel.scope.as_ref() == Some(&scope) && sequence <= channel.sequence {
                    return Err("Stale SSH clipboard authorization.".into());
                }
                if refresh
                    || channel.scope.as_ref() != Some(&scope)
                    || channel.read != read
                    || channel.write != write
                {
                    channel.retire(bridge);
                    channel.rotate_policy()?;
                    channel.guard = read.then(|| Arc::new(AtomicBool::new(true)));
                    bridge.configure_clipboard_access(write, channel.guard.clone(), is_spoofing);
                }
                channel.scope = Some(scope);
                channel.sequence = sequence;
                channel.read = read;
                channel.write = write;
                if read || write {
                    channel.renew(now);
                } else {
                    channel.expires = None;
                }
                Ok(Reply::Policy {
                    policy: channel.policy.clone(),
                    applied: true,
                })
            }
            Command::Retire { scope, policy } => {
                if channel.scope.as_deref() != Some(&scope) || channel.policy != policy {
                    return Err("SSH clipboard scope changed.".into());
                }
                channel.retire(bridge);
                channel.rotate_policy()?;
                Ok(Reply::Retired)
            }
            Command::Poll { scope, policy } => {
                channel.context(&scope, &policy, now)?;
                channel.renew(now);
                let write = bridge
                    .take_clipboard_write(&owner)?
                    .filter(|text| channel.write && valid_write(text));
                let read = if channel.read && channel.pending.is_none() {
                    if let Some(query) = bridge.take_clipboard_read(&owner)? {
                        let id = match session_id() {
                            Ok(id) => id,
                            Err(error) => {
                                let _ = bridge.reply_clipboard_read(&owner, &query, None);
                                return Err(error);
                            }
                        };
                        let ticket = ReadTicket {
                            id,
                            max_bytes: jterm_engine::clipboard::max_read_text_bytes(
                                query.terminator(),
                            ) as u32,
                        };
                        channel.pending = Some(Pending {
                            ticket: ticket.clone(),
                            query,
                            bytes: Vec::new(),
                        });
                        Some(ticket)
                    } else {
                        None
                    }
                } else {
                    None
                };
                Ok(Reply::Effects {
                    policy: channel.policy.clone(),
                    write,
                    read,
                })
            }
            Command::ReadChunk {
                scope,
                policy,
                ticket,
                offset,
                base64,
            } => {
                channel.context(&scope, &policy, now)?;
                let pending = channel
                    .pending
                    .as_mut()
                    .filter(|pending| pending.ticket.id == ticket)
                    .ok_or("SSH clipboard query expired.")?;
                // Reject even a no-content probe after RIS or another core
                // read-generation boundary, before accepting clipboard bytes.
                if !bridge.clipboard_read_is_current(&owner, &pending.query) {
                    let _ = channel.finish(bridge, &owner, &ticket, true);
                    return Err("SSH clipboard query expired.".into());
                }
                let decoded = if base64.len() <= CHUNK_BYTES.div_ceil(3) * 4 {
                    STANDARD
                        .decode(base64)
                        .ok()
                        .filter(|bytes| bytes.len() <= CHUNK_BYTES)
                } else {
                    None
                };
                let result = (|| {
                    let decoded = decoded.ok_or("Invalid SSH clipboard chunk.")?;
                    if offset as usize != pending.bytes.len()
                        || pending
                            .bytes
                            .len()
                            .checked_add(decoded.len())
                            .is_none_or(|size| size > pending.ticket.max_bytes as usize)
                    {
                        return Err("SSH clipboard response offset or limit changed.");
                    }
                    pending.bytes.extend(decoded);
                    Ok(pending.bytes.len() as u32)
                })();
                match result {
                    Ok(next_offset) => {
                        channel.renew(now);
                        Ok(Reply::Progress {
                            ticket,
                            next_offset,
                        })
                    }
                    Err(error) => {
                        let _ = channel.finish(bridge, &owner, &ticket, true);
                        Err(error.into())
                    }
                }
            }
            Command::FinishRead {
                scope,
                policy,
                ticket,
            } => {
                channel.context(&scope, &policy, now)?;
                channel.renew(now);
                channel.finish(bridge, &owner, &ticket, false)
            }
            Command::DenyRead {
                scope,
                policy,
                ticket,
            } => {
                channel.context(&scope, &policy, now)?;
                channel.finish(bridge, &owner, &ticket, true)
            }
        }
    }
}
