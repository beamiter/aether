//! A cross-project copy is two independently owned helper streams. The target
//! stays staged until the exact source digest has been checked at EOF.
use super::{transfer, Clipboard, ClipboardEntry, Connection, MAX_FILE_SELECTION};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashSet, VecDeque},
    time::Instant,
};
use tauri_terminal_frame_bridge::{
    file_reference::{EntryKind, FileVersion, SshProject},
    remote_files::{
        self, child_path, decode_transfer, ManageEntry, SelectedEntry, SelectedFolder,
        TransferCommand, TransferReply, MAX_DIRECTORY_BYTES, MAX_STREAM_BYTES, STREAM_CHUNK_BYTES,
    },
};
use uuid::Uuid;

#[derive(Clone, Serialize)]
pub(crate) struct Progress {
    pub view: String,
    pub id: Uuid,
    pub direction: &'static str,
    pub name: String,
    pub bytes: u64,
    pub total: u64,
    pub state: &'static str,
    pub changed: usize,
    pub failures: Vec<String>,
}

#[derive(Clone, Copy)]
enum Phase {
    Next,
    Copy,
    Commit,
    Delete,
}

struct Current {
    entry: ClipboardEntry,
    target: String,
    source_id: Option<String>,
    target_id: Option<String>,
    total: u64,
    raw_bytes: u64,
    offset: u64,
    digest: Sha256,
    version: Option<FileVersion>,
    commit_started: bool,
}

pub(super) struct Job {
    origin: SshProject,
    destination: SshProject,
    destination_page: Uuid,
    folder: SelectedFolder,
    queue: VecDeque<ClipboardEntry>,
    current: Option<Current>,
    phase: Phase,
    cut: bool,
    started: Instant,
    raw_total: u64,
    progress: Progress,
}

// This boundary also lets native tests exercise the stream protocol ordering
// without launching SSH or replacing the application registry.
trait Peer {
    fn project(&self) -> &SshProject;
    fn page(&self) -> Uuid;
    fn connected(&self) -> bool;
    fn request(&mut self, command: TransferCommand) -> Result<TransferReply, String>;
    fn delete_exact(&mut self, source: SelectedEntry) -> Result<(), String>;
    fn discard_clipboard(&mut self, _source: &SelectedEntry) {}
    fn disconnect(&mut self);
}
impl Peer for Connection {
    fn project(&self) -> &SshProject {
        &self.current.project
    }
    fn page(&self) -> Uuid {
        self.current.page_id
    }
    fn connected(&self) -> bool {
        self.relay.is_some()
    }
    fn request(&mut self, command: TransferCommand) -> Result<TransferReply, String> {
        self.call_transport(|relay| remote_files::transfer(relay, command))
    }
    fn delete_exact(&mut self, source: SelectedEntry) -> Result<(), String> {
        let path = source.path.clone();
        self.change_exact(ManageEntry::DeleteEntry { source }, Some(&path), None)
    }
    fn discard_clipboard(&mut self, source: &SelectedEntry) {
        if let Some(clipboard) = &mut self.clipboard {
            clipboard.sources.retain(|entry| {
                entry.source.path != source.path || entry.source.stamp != source.stamp
            });
        }
    }
    fn disconnect(&mut self) {
        self.relay = None;
    }
}

fn name(entry: &SelectedEntry) -> Result<&str, String> {
    let (parent, name) = entry.path.rsplit_once('/').unwrap_or(("", &entry.path));
    if child_path(parent, name)? != entry.path || !remote_files::valid_stamp(&entry.stamp) {
        return Err("The copied entry has expired. Select it again.".into());
    }
    Ok(name)
}
fn cancel_peer(peer: &mut impl Peer, id: Option<String>) {
    if let Some(id) = id {
        let result = peer.request(TransferCommand::CancelTransfer { id: id.clone() });
        if !transfer::cancellation_confirms_cleanup(&result, &id) {
            peer.disconnect();
        }
    }
}

impl Job {
    pub(super) fn begin(
        source: &mut Connection,
        destination: &mut Connection,
        clipboard: Clipboard,
    ) -> Result<Self, String> {
        source.require_idle()?;
        destination.require_idle()?;
        if !source.streaming() || !destination.streaming() {
            return Err(
                "Update both file helpers to copy between projects using streamed transfers."
                    .into(),
            );
        }
        if clipboard
            .sources
            .iter()
            .any(|entry| entry.kind == EntryKind::Directory)
            && (!source.directory_transfers || !destination.directory_transfers)
        {
            return Err("Update both file helpers to copy directories between projects.".into());
        }
        Self::from_snapshot(
            source.current.project.clone(),
            destination.current.project.clone(),
            destination.current.page_id,
            SelectedFolder {
                path: destination.current.directory.path.clone(),
                stamp: destination
                    .current
                    .directory
                    .folder_stamp
                    .clone()
                    .ok_or("Refresh the target folder before pasting.")?,
            },
            clipboard,
        )
    }

    fn from_snapshot(
        origin: SshProject,
        destination: SshProject,
        destination_page: Uuid,
        folder: SelectedFolder,
        clipboard: Clipboard,
    ) -> Result<Self, String> {
        if origin.view == destination.view
            || clipboard.sources.is_empty()
            || clipboard.sources.len() > MAX_FILE_SELECTION
            || !remote_files::valid_stamp(&folder.stamp)
        {
            return Err(
                "Select a different open project and between 1 and 64 copied entries.".into(),
            );
        }
        let mut seen = HashSet::new();
        for entry in &clipboard.sources {
            name(&entry.source)?;
            if !seen.insert(entry.source.path.clone()) {
                return Err("The copied entry selection contains duplicates.".into());
            }
        }
        let first = name(&clipboard.sources[0].source)?.to_owned();
        Ok(Self {
            origin,
            progress: Progress {
                view: destination.view.clone(),
                id: Uuid::new_v4(),
                direction: if clipboard.cut { "move" } else { "copy" },
                name: first,
                bytes: 0,
                total: 0,
                state: "running",
                changed: 0,
                failures: vec![],
            },
            destination,
            destination_page,
            folder,
            queue: clipboard.sources.into(),
            current: None,
            phase: Phase::Next,
            cut: clipboard.cut,
            started: Instant::now(),
            raw_total: 0,
        })
    }
    pub(super) fn id(&self) -> Uuid {
        self.progress.id
    }
    pub(super) fn progress(&self) -> Progress {
        self.progress.clone()
    }
    pub(super) fn step(
        &mut self,
        source: &mut Connection,
        destination: &mut Connection,
    ) -> Result<(), String> {
        self.step_peers(source, destination)
    }
    pub(super) fn cancel(
        &mut self,
        source: &mut Connection,
        destination: &mut Connection,
    ) -> Result<(), String> {
        self.cancel_peers(source, destination);
        Ok(())
    }
    fn cleanup(&mut self, source: &mut impl Peer, destination: &mut impl Peer) {
        if let Some(current) = &mut self.current {
            cancel_peer(source, current.source_id.take());
            cancel_peer(destination, current.target_id.take());
        }
    }
    fn cancel_peers(&mut self, source: &mut impl Peer, destination: &mut impl Peer) {
        if self.progress.state != "running" {
            return;
        }
        if let Some(current) = &self.current {
            if current.commit_started && current.target_id.is_none() {
                self.progress.failures.push(format!(
                    "{} was copied before cancellation; the original source was preserved.",
                    current.target
                ));
            }
        }
        self.cleanup(source, destination);
        self.current = None;
        self.queue.clear();
        self.progress.state = "cancelled";
    }
    fn guard(&self, source: &impl Peer, destination: &impl Peer) -> Result<(), String> {
        if source.project() != &self.origin
            || destination.project() != &self.destination
            || destination.page() != self.destination_page
        {
            return Err(
                "A copied source or target project was retired. Select the entries again.".into(),
            );
        }
        if self.started.elapsed() >= transfer::TRANSFER_TIMEOUT {
            return Err(transfer::TRANSFER_TIMEOUT_MESSAGE.into());
        }
        Ok(())
    }
    fn step_peers(
        &mut self,
        source: &mut impl Peer,
        destination: &mut impl Peer,
    ) -> Result<(), String> {
        if self.progress.state != "running" {
            return Ok(());
        }
        if let Err(error) = self.guard(source, destination) {
            let error = if let Some(current) = &self.current {
                if current.commit_started && current.target_id.is_none() {
                    format!(
                        "{error} {} was already copied; the original source was preserved.",
                        current.target
                    )
                } else {
                    error
                }
            } else {
                error
            };
            self.cleanup(source, destination);
            self.progress.failures.push(error);
            self.progress.total = self.progress.bytes;
            self.progress.state = "complete";
            self.queue.clear();
            self.current = None;
            return Ok(());
        }
        let result = match self.phase {
            Phase::Next => self.start_file(source, destination),
            Phase::Copy => self.copy_chunk(source, destination),
            Phase::Commit => self.commit(source, destination),
            Phase::Delete => self.delete_source(source),
        };
        if let Err(error) = result {
            let path = self
                .current
                .as_ref()
                .map(|current| current.entry.source.path.as_str())
                .unwrap_or("copied entry");
            self.progress.failures.push(format!(
                "{path}: {}",
                jterm_core::review_input::safe_inline_display(&error, 500)
            ));
            self.cleanup(source, destination);
            if let Some(current) = &self.current {
                self.progress.total = self
                    .progress
                    .total
                    .saturating_sub(current.total - current.offset);
                if !current.commit_started {
                    self.raw_total = self.raw_total.saturating_sub(current.raw_bytes);
                }
            }
            self.current = None;
            self.phase = Phase::Next;
            if !source.connected() || !destination.connected() {
                if !self.queue.is_empty() {
                    self.progress.failures.push(format!(
                        "Connection closed; {} remaining entries were not copied.",
                        self.queue.len()
                    ));
                }
                self.queue.clear();
            }
        }
        if self.current.is_none() && self.queue.is_empty() {
            self.progress.state = "complete";
        }
        Ok(())
    }
    fn start_file(
        &mut self,
        source: &mut impl Peer,
        destination: &mut impl Peer,
    ) -> Result<(), String> {
        let Some(entry) = self.queue.pop_front() else {
            return Ok(());
        };
        let file_name = name(&entry.source)?.to_owned();
        self.progress.name = file_name.clone();
        let target = child_path(&self.folder.path, &file_name)?;
        self.current = Some(Current {
            entry,
            target,
            source_id: None,
            target_id: None,
            total: 0,
            raw_bytes: 0,
            offset: 0,
            digest: Sha256::new(),
            version: None,
            commit_started: false,
        });
        let current = self.current.as_mut().unwrap();
        let directory = current.entry.kind == EntryKind::Directory;
        let command = if directory {
            TransferCommand::BeginDirectoryDownload {
                source: current.entry.source.clone(),
            }
        } else {
            TransferCommand::BeginDownload {
                source: current.entry.source.clone(),
                expected: None,
            }
        };
        let reply = source.request(command)?;
        let (id, bytes, file_bytes, chunk_bytes) = match reply {
            TransferReply::DownloadReady {
                id,
                bytes,
                chunk_bytes,
            } if !directory => (id, bytes, bytes, chunk_bytes),
            TransferReply::DirectoryDownloadReady {
                id,
                bytes,
                file_bytes,
                chunk_bytes,
            } if directory => (id, bytes, file_bytes, chunk_bytes),
            _ => {
                source.disconnect();
                return Err("Invalid source download initialization.".into());
            }
        };
        if !transfer::valid_remote_id(&id) {
            source.disconnect();
            return Err("Invalid source transfer identity.".into());
        }
        current.source_id = Some(id);
        if bytes > MAX_DIRECTORY_BYTES
            || file_bytes > MAX_STREAM_BYTES
            || chunk_bytes as usize != STREAM_CHUNK_BYTES
            || self
                .raw_total
                .checked_add(file_bytes)
                .is_none_or(|total| total > MAX_STREAM_BYTES)
            || self
                .progress
                .total
                .checked_add(bytes)
                .is_none_or(|total| total > MAX_DIRECTORY_BYTES)
        {
            return Err("The copied selection exceeds the bounded 512 MiB content or archive overhead budget.".into());
        }
        current.total = bytes;
        current.raw_bytes = file_bytes;
        self.raw_total += file_bytes;
        self.progress.total += bytes;
        let command = if directory {
            TransferCommand::BeginDirectoryUpload {
                folder: self.folder.clone(),
                name: file_name,
                bytes,
            }
        } else {
            TransferCommand::BeginUpload {
                folder: self.folder.clone(),
                name: file_name,
                bytes,
            }
        };
        let reply = destination.request(command)?;
        let TransferReply::UploadReady {
            id,
            bytes: confirmed,
            chunk_bytes,
        } = reply
        else {
            destination.disconnect();
            return Err("Invalid target upload initialization.".into());
        };
        if !transfer::valid_remote_id(&id) {
            destination.disconnect();
            return Err("Invalid target transfer identity.".into());
        }
        current.target_id = Some(id);
        if confirmed != bytes || chunk_bytes as usize != STREAM_CHUNK_BYTES {
            return Err("The target transfer size or chunk limit changed.".into());
        }
        self.phase = Phase::Copy;
        Ok(())
    }
    fn copy_chunk(
        &mut self,
        source: &mut impl Peer,
        destination: &mut impl Peer,
    ) -> Result<(), String> {
        let current = self.current.as_mut().unwrap();
        let source_id = current
            .source_id
            .as_ref()
            .ok_or("The source transfer expired.")?
            .clone();
        let reply = source.request(TransferCommand::DownloadChunk {
            id: source_id.clone(),
            offset: current.offset,
        })?;
        let TransferReply::DownloadChunk {
            id,
            offset,
            next_offset,
            bytes: total,
            base64,
            version,
        } = reply
        else {
            return Err("Invalid source chunk reply.".into());
        };
        let bytes = decode_transfer(&base64, STREAM_CHUNK_BYTES)?;
        if id != source_id
            || offset != current.offset
            || total != current.total
            || next_offset
                != offset
                    .checked_add(bytes.len() as u64)
                    .ok_or("Copied byte offset overflow.")?
            || next_offset > total
            || (bytes.is_empty() && total != 0)
            || version.is_some() != (next_offset == total)
        {
            return Err("The source chunk identity, byte count or offset changed.".into());
        }
        if self.started.elapsed() >= transfer::TRANSFER_TIMEOUT {
            return Err(transfer::TRANSFER_TIMEOUT_MESSAGE.into());
        }
        current.digest.update(&bytes);
        if let Some(version) = version {
            let expected = FileVersion {
                bytes: next_offset as u32,
                sha256: format!("{:x}", current.digest.clone().finalize()),
            };
            if version != expected {
                return Err("The source checksum did not match the copied bytes.".into());
            }
            if current.entry.kind == EntryKind::File {
                current.source_id = None;
            }
            current.version = Some(version);
        }
        if !bytes.is_empty() {
            let target_id = current
                .target_id
                .as_ref()
                .ok_or("The target transfer expired.")?
                .clone();
            let reply = destination.request(TransferCommand::UploadChunk {
                id: target_id.clone(),
                offset,
                base64,
            })?;
            if !matches!(reply, TransferReply::UploadProgress { id, next_offset: confirmed } if id == target_id && confirmed == next_offset)
            {
                return Err("The target chunk was not confirmed.".into());
            }
        }
        if self.started.elapsed() >= transfer::TRANSFER_TIMEOUT {
            return Err(transfer::TRANSFER_TIMEOUT_MESSAGE.into());
        }
        current.offset = next_offset;
        self.progress.bytes = self
            .progress
            .bytes
            .checked_add(bytes.len() as u64)
            .ok_or("Copied byte total overflow.")?;
        if current.version.is_some() {
            self.phase = Phase::Commit;
        }
        Ok(())
    }
    fn commit(
        &mut self,
        source: &mut impl Peer,
        destination: &mut impl Peer,
    ) -> Result<(), String> {
        let current = self.current.as_mut().unwrap();
        let version = current
            .version
            .as_ref()
            .ok_or("The complete source checksum has not been verified.")?;
        let id = current
            .target_id
            .as_ref()
            .ok_or("The target transfer expired.")?
            .clone();
        current.commit_started = true;
        let reply = destination.request(TransferCommand::FinishUpload {
            id: id.clone(),
            sha256: version.sha256.clone(),
        })?;
        if !matches!(reply, TransferReply::Uploaded { id: confirmed, path, version: actual } if confirmed == id && path == current.target && actual == *version)
        {
            return Err("Target publication was not confirmed. Check the target before retrying; the source was preserved.".into());
        }
        current.target_id = None;
        if self.cut {
            self.phase = Phase::Delete;
        } else {
            self.progress.changed += 1;
            cancel_peer(source, current.source_id.take());
            if !source.connected() {
                return Err("The target was copied, but source receipt cleanup was not confirmed. Reopen the source project.".into());
            }
            self.current = None;
            self.phase = Phase::Next;
        }
        Ok(())
    }
    fn delete_source(&mut self, source: &mut impl Peer) -> Result<(), String> {
        let current = self.current.as_mut().unwrap();
        let result = if current.entry.kind == EntryKind::Directory {
            let version = current
                .version
                .as_ref()
                .ok_or("The directory checksum has not been verified.")?;
            let id = current
                .source_id
                .as_ref()
                .ok_or("The source directory receipt expired.")?
                .clone();
            match source.request(TransferCommand::DeleteTransferredDirectory {
                id: id.clone(),
                sha256: version.sha256.clone(),
            }) {
                Ok(TransferReply::DirectoryDeleted {
                    id: confirmed,
                    path,
                    version: actual,
                }) if confirmed == id
                    && path == current.entry.source.path
                    && actual == *version =>
                {
                    current.source_id = None;
                    source.discard_clipboard(&current.entry.source);
                    Ok(())
                }
                Ok(_) => {
                    Err("The directory deletion receipt did not match the copied source.".into())
                }
                Err(error) => Err(error),
            }
        } else {
            source.delete_exact(current.entry.source.clone())
        };
        result.map_err(|error| format!("The target was copied, but the original source was not deleted ({error}). Select it again before moving."))?;
        self.progress.changed += 1;
        self.current = None;
        self.phase = Phase::Next;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        fs,
        io::{BufRead, BufReader, Write},
        net::Shutdown,
        os::unix::net::UnixStream,
        path::{Path, PathBuf},
        thread,
    };
    use tauri_terminal_frame_bridge::{
        file_reference::FileCommand,
        remote_files::ManagedPage,
        terminal_transport::{Reply, Request},
    };

    pub(super) struct WirePeer {
        project: SshProject,
        page: Uuid,
        listing: ManagedPage,
        channel: BufReader<UnixStream>,
        server: Option<thread::JoinHandle<()>>,
        sequence: u32,
        connected: bool,
        corrupt_digest: bool,
        corrupt_publication: bool,
        deletion_requires_target: Option<PathBuf>,
        largest_chunk: usize,
    }
    impl WirePeer {
        pub(super) fn open(root: &Path, host: &str) -> Self {
            let (client, server) = UnixStream::pair().unwrap();
            client
                .set_read_timeout(Some(std::time::Duration::from_secs(3)))
                .unwrap();
            let task = thread::spawn(move || {
                let _ = remote_files::serve(BufReader::new(server.try_clone().unwrap()), server);
            });
            let mut peer = Self {
                project: SshProject {
                    host: host.into(),
                    root: root.to_string_lossy().into_owned(),
                    view: Uuid::new_v4().to_string(),
                },
                page: Uuid::new_v4(),
                listing: ManagedPage {
                    path: String::new(),
                    entries: vec![],
                    next: None,
                    folder_stamp: None,
                    stream: None,
                    directory_stream: None,
                },
                channel: BufReader::new(client),
                server: Some(task),
                sequence: 0,
                connected: true,
                corrupt_digest: false,
                corrupt_publication: false,
                deletion_requires_target: None,
                largest_chunk: 0,
            };
            let response = peer
                .call(
                    4,
                    FileCommand::Open {
                        root: root.to_string_lossy().into_owned(),
                    },
                )
                .unwrap();
            peer.listing = serde_json::from_value(response["page"].clone()).unwrap();
            peer
        }
        fn call(
            &mut self,
            protocol: u8,
            command: impl serde::Serialize,
        ) -> Result<serde_json::Value, String> {
            self.sequence += 1;
            let request = Request {
                protocol,
                request: self.sequence,
                host: None,
                command,
            };
            serde_json::to_writer(self.channel.get_mut(), &request)
                .map_err(|error| error.to_string())?;
            self.channel
                .get_mut()
                .write_all(b"\n")
                .map_err(|error| error.to_string())?;
            self.channel
                .get_mut()
                .flush()
                .map_err(|error| error.to_string())?;
            let mut line = String::new();
            self.channel
                .read_line(&mut line)
                .map_err(|error| error.to_string())?;
            let response: Reply<serde_json::Value> =
                serde_json::from_str(&line).map_err(|error| error.to_string())?;
            assert_eq!(response.request, self.sequence);
            response.result
        }
        fn clipboard(&self, names: &[&str], cut: bool) -> Clipboard {
            Clipboard {
                cut,
                sources: names
                    .iter()
                    .map(|name| {
                        let entry = self
                            .listing
                            .entries
                            .iter()
                            .find(|entry| &entry.name == name)
                            .unwrap();
                        ClipboardEntry {
                            source: SelectedEntry {
                                path: entry.name.clone(),
                                stamp: entry.stamp.clone().unwrap(),
                            },
                            kind: entry.kind,
                        }
                    })
                    .collect(),
            }
        }
        pub(super) fn job(&self, destination: &Self, names: &[&str], cut: bool) -> Job {
            Job::from_snapshot(
                self.project.clone(),
                destination.project.clone(),
                destination.page,
                SelectedFolder {
                    path: String::new(),
                    stamp: destination.listing.folder_stamp.clone().unwrap(),
                },
                self.clipboard(names, cut),
            )
            .unwrap()
        }
    }
    impl Drop for WirePeer {
        fn drop(&mut self) {
            let _ = self.channel.get_mut().shutdown(Shutdown::Both);
            if let Some(server) = self.server.take() {
                server.join().unwrap();
            }
        }
    }
    impl Peer for WirePeer {
        fn project(&self) -> &SshProject {
            &self.project
        }
        fn page(&self) -> Uuid {
            self.page
        }
        fn connected(&self) -> bool {
            self.connected
        }
        fn request(&mut self, command: TransferCommand) -> Result<TransferReply, String> {
            if let TransferCommand::UploadChunk { base64, .. } = &command {
                self.largest_chunk = self
                    .largest_chunk
                    .max(decode_transfer(base64, STREAM_CHUNK_BYTES).unwrap().len());
            }
            let protocol = if matches!(
                &command,
                TransferCommand::BeginDirectoryUpload { .. }
                    | TransferCommand::BeginDirectoryDownload { .. }
                    | TransferCommand::DeleteTransferredDirectory { .. }
            ) {
                4
            } else {
                3
            };
            let value = self.call(protocol, command)?;
            let mut reply: TransferReply =
                serde_json::from_value(value).map_err(|error| error.to_string())?;
            if self.corrupt_digest {
                if let TransferReply::DownloadChunk {
                    version: Some(version),
                    ..
                } = &mut reply
                {
                    version.sha256 = "0".repeat(64);
                }
            }
            if self.corrupt_publication {
                if let TransferReply::Uploaded { version, .. } = &mut reply {
                    version.sha256 = "0".repeat(64);
                }
            }
            Ok(reply)
        }
        fn delete_exact(&mut self, source: SelectedEntry) -> Result<(), String> {
            if let Some(target) = &self.deletion_requires_target {
                assert!(
                    target.is_file(),
                    "source deletion preceded target publication"
                );
            }
            let old = source.path.clone();
            let result = self.call(2, ManageEntry::DeleteEntry { source })?;
            if result["kind"] == "changed"
                && result["change"]["old_path"] == old
                && result["change"]["new_path"].is_null()
            {
                Ok(())
            } else {
                Err(result["failure"]["message"]
                    .as_str()
                    .unwrap_or("source deletion rejected")
                    .into())
            }
        }
        fn disconnect(&mut self) {
            self.connected = false;
            let _ = self.channel.get_mut().shutdown(Shutdown::Both);
        }
    }
    pub(super) fn finish(job: &mut Job, source: &mut WirePeer, destination: &mut WirePeer) {
        for _ in 0..200 {
            if job.progress.state != "running" {
                return;
            }
            job.step_peers(source, destination).unwrap();
        }
        panic!("cross-project job did not terminate");
    }
    pub(super) fn names(path: &Path) -> Vec<String> {
        fs::read_dir(path)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect()
    }

    #[test]
    fn two_helper_roots_copy_binary_and_empty_files_with_bounded_chunks() {
        let source_root = tempfile::tempdir().unwrap();
        let target_root = tempfile::tempdir().unwrap();
        let bytes: Vec<_> = (0..(2 * STREAM_CHUNK_BYTES + 19))
            .map(|index| (index % 251) as u8)
            .collect();
        fs::write(source_root.path().join("payload.bin"), &bytes).unwrap();
        fs::write(source_root.path().join("empty.bin"), b"").unwrap();
        let mut source = WirePeer::open(source_root.path(), "host-a");
        let mut target = WirePeer::open(target_root.path(), "host-b");
        let mut job = source.job(&target, &["payload.bin", "empty.bin"], false);
        finish(&mut job, &mut source, &mut target);
        assert_eq!(job.progress.changed, 2);
        assert!(
            job.progress.failures.is_empty(),
            "{:?}",
            job.progress.failures
        );
        assert_eq!(job.progress.bytes, bytes.len() as u64);
        assert_eq!(job.progress.bytes, job.progress.total);
        assert_eq!(
            fs::read(target_root.path().join("payload.bin")).unwrap(),
            bytes
        );
        assert_eq!(fs::read(target_root.path().join("empty.bin")).unwrap(), b"");
        assert_eq!(target.largest_chunk, STREAM_CHUNK_BYTES);
        assert_eq!(names(source_root.path()).len(), 2);
        assert_eq!(names(target_root.path()).len(), 2);
    }
    #[test]
    fn cut_deletes_only_the_exact_original_after_confirmed_target_publication() {
        let source_root = tempfile::tempdir().unwrap();
        let target_root = tempfile::tempdir().unwrap();
        fs::write(source_root.path().join("file.bin"), b"original payload").unwrap();
        let mut source = WirePeer::open(source_root.path(), "host-a");
        let mut target = WirePeer::open(target_root.path(), "host-b");
        source.deletion_requires_target = Some(target_root.path().join("file.bin"));
        let mut job = source.job(&target, &["file.bin"], true);
        finish(&mut job, &mut source, &mut target);
        assert_eq!(job.progress.changed, 1);
        assert!(
            job.progress.failures.is_empty(),
            "{:?}",
            job.progress.failures
        );
        assert!(!source_root.path().join("file.bin").exists());
        assert_eq!(
            fs::read(target_root.path().join("file.bin")).unwrap(),
            b"original payload"
        );
    }
    #[test]
    fn source_digest_or_target_receipt_failure_never_deletes_the_cut_source() {
        for corrupt_source in [true, false] {
            let source_root = tempfile::tempdir().unwrap();
            let target_root = tempfile::tempdir().unwrap();
            fs::write(source_root.path().join("file.bin"), b"keep source").unwrap();
            let mut source = WirePeer::open(source_root.path(), "host-a");
            let mut target = WirePeer::open(target_root.path(), "host-b");
            source.corrupt_digest = corrupt_source;
            target.corrupt_publication = !corrupt_source;
            let mut job = source.job(&target, &["file.bin"], true);
            finish(&mut job, &mut source, &mut target);
            assert_eq!(
                fs::read(source_root.path().join("file.bin")).unwrap(),
                b"keep source"
            );
            assert_eq!(job.progress.changed, 0);
            assert_eq!(job.progress.failures.len(), 1);
            if corrupt_source {
                assert!(names(target_root.path()).is_empty());
            } else {
                assert_eq!(
                    fs::read(target_root.path().join("file.bin")).unwrap(),
                    b"keep source"
                );
            }
        }
    }
    #[test]
    fn cancellation_and_retired_source_cleanup_target_staging_without_publication() {
        for retired in [false, true] {
            let source_root = tempfile::tempdir().unwrap();
            let target_root = tempfile::tempdir().unwrap();
            fs::write(
                source_root.path().join("file.bin"),
                vec![7; 2 * STREAM_CHUNK_BYTES],
            )
            .unwrap();
            let mut source = WirePeer::open(source_root.path(), "host-a");
            let mut target = WirePeer::open(target_root.path(), "host-b");
            let mut job = source.job(&target, &["file.bin"], true);
            job.step_peers(&mut source, &mut target).unwrap();
            job.step_peers(&mut source, &mut target).unwrap();
            if retired {
                source.project.view = Uuid::new_v4().to_string();
                job.step_peers(&mut source, &mut target).unwrap();
            } else {
                job.cancel_peers(&mut source, &mut target);
            }
            assert_eq!(job.progress.changed, 0);
            assert!(names(target_root.path()).is_empty());
            assert!(source_root.path().join("file.bin").exists());
            assert_eq!(
                job.progress.state,
                if retired { "complete" } else { "cancelled" }
            );
        }
    }
    #[test]
    fn changed_source_after_copy_and_destination_collision_preserve_both_owners() {
        let source_root = tempfile::tempdir().unwrap();
        let target_root = tempfile::tempdir().unwrap();
        fs::write(source_root.path().join("file.bin"), b"original payload").unwrap();
        let mut source = WirePeer::open(source_root.path(), "host-a");
        let mut target = WirePeer::open(target_root.path(), "host-b");
        let mut job = source.job(&target, &["file.bin"], true);
        while !matches!(job.phase, Phase::Delete) {
            job.step_peers(&mut source, &mut target).unwrap();
        }
        fs::write(source_root.path().join("file.bin"), b"new owner payload").unwrap();
        finish(&mut job, &mut source, &mut target);
        assert_eq!(job.progress.changed, 0);
        assert!(job.progress.failures[0].contains("not deleted"));
        assert_eq!(
            fs::read(source_root.path().join("file.bin")).unwrap(),
            b"new owner payload"
        );
        assert_eq!(
            fs::read(target_root.path().join("file.bin")).unwrap(),
            b"original payload"
        );
        let mut next_source = WirePeer::open(source_root.path(), "host-a");
        let mut next_target = WirePeer::open(target_root.path(), "host-b");
        let mut collision = next_source.job(&next_target, &["file.bin"], true);
        finish(&mut collision, &mut next_source, &mut next_target);
        assert_eq!(collision.progress.changed, 0);
        assert_eq!(names(target_root.path()).len(), 1);
        assert_eq!(
            fs::read(target_root.path().join("file.bin")).unwrap(),
            b"original payload"
        );
    }
}

#[cfg(test)]
mod directory_tests {
    use super::{
        tests::{finish, names, WirePeer},
        *,
    };
    use std::{
        fs,
        os::unix::fs::{symlink, MetadataExt, PermissionsExt},
    };

    #[test]
    fn two_helper_directory_copy_preserves_nested_bytes_empty_folders_and_links() {
        let source_root = tempfile::tempdir().unwrap();
        let target_root = tempfile::tempdir().unwrap();
        let tree = source_root.path().join("tree");
        fs::create_dir_all(tree.join("nested/empty")).unwrap();
        let bytes: Vec<_> = (0..(STREAM_CHUNK_BYTES + 17))
            .map(|index| (index % 251) as u8)
            .collect();
        fs::write(tree.join("nested/payload.bin"), &bytes).unwrap();
        fs::set_permissions(
            tree.join("nested/payload.bin"),
            fs::Permissions::from_mode(0o640),
        )
        .unwrap();
        fs::hard_link(tree.join("nested/payload.bin"), tree.join("hardlink.bin")).unwrap();
        symlink("nested/payload.bin", tree.join("link.bin")).unwrap();
        fs::write(tree.join(".hidden-中文"), b"hidden").unwrap();
        let mut source = WirePeer::open(source_root.path(), "host-a");
        let mut target = WirePeer::open(target_root.path(), "host-b");
        let mut job = source.job(&target, &["tree"], false);
        finish(&mut job, &mut source, &mut target);
        assert_eq!(job.progress.changed, 1);
        assert!(
            job.progress.failures.is_empty(),
            "{:?}",
            job.progress.failures
        );
        let copied = target_root.path().join("tree");
        assert_eq!(fs::read(copied.join("nested/payload.bin")).unwrap(), bytes);
        assert!(copied.join("nested/empty").is_dir());
        assert_eq!(fs::read(copied.join(".hidden-中文")).unwrap(), b"hidden");
        assert_eq!(
            fs::read_link(copied.join("link.bin"))
                .unwrap()
                .to_str()
                .unwrap(),
            "nested/payload.bin"
        );
        assert_eq!(
            fs::metadata(copied.join("nested/payload.bin"))
                .unwrap()
                .permissions()
                .mode()
                & 0o777,
            0o640
        );
        assert_eq!(
            fs::metadata(copied.join("nested/payload.bin"))
                .unwrap()
                .ino(),
            fs::metadata(copied.join("hardlink.bin")).unwrap().ino()
        );
        assert_eq!(job.progress.bytes, job.progress.total);
        assert!(job.progress.bytes > job.raw_total);
        assert_eq!(names(source_root.path()), ["tree"]);
        assert_eq!(names(target_root.path()), ["tree"]);
    }
    #[test]
    fn directory_cut_rechecks_nested_content_after_target_commit() {
        for mutate in [false, true] {
            let source_root = tempfile::tempdir().unwrap();
            let target_root = tempfile::tempdir().unwrap();
            let tree = source_root.path().join("tree");
            fs::create_dir_all(tree.join("nested")).unwrap();
            fs::write(tree.join("nested/file"), b"original").unwrap();
            let mut source = WirePeer::open(source_root.path(), "host-a");
            let mut target = WirePeer::open(target_root.path(), "host-b");
            let mut job = source.job(&target, &["tree"], true);
            for _ in 0..50 {
                if matches!(job.phase, Phase::Delete) {
                    break;
                }
                job.step_peers(&mut source, &mut target).unwrap();
            }
            assert!(
                matches!(job.phase, Phase::Delete),
                "{:?}",
                job.progress.failures
            );
            if mutate {
                fs::write(tree.join("nested/file"), b"modified").unwrap();
            }
            finish(&mut job, &mut source, &mut target);
            assert_eq!(
                fs::read(target_root.path().join("tree/nested/file")).unwrap(),
                b"original"
            );
            if mutate {
                assert_eq!(job.progress.changed, 0);
                assert!(job.progress.failures[0].contains("not deleted"));
                assert_eq!(fs::read(tree.join("nested/file")).unwrap(), b"modified");
                assert_eq!(names(source_root.path()), ["tree"]);
            } else {
                assert_eq!(job.progress.changed, 1);
                assert!(
                    job.progress.failures.is_empty(),
                    "{:?}",
                    job.progress.failures
                );
                assert!(!tree.exists());
                assert!(names(source_root.path()).is_empty());
            }
        }
    }
    #[test]
    fn directory_cancel_removes_only_staging_and_preserves_an_already_copied_cut_source() {
        for after_commit in [false, true] {
            let source_root = tempfile::tempdir().unwrap();
            let target_root = tempfile::tempdir().unwrap();
            let tree = source_root.path().join("tree");
            fs::create_dir(&tree).unwrap();
            fs::write(tree.join("file"), vec![7; 2 * STREAM_CHUNK_BYTES]).unwrap();
            let mut source = WirePeer::open(source_root.path(), "host-a");
            let mut target = WirePeer::open(target_root.path(), "host-b");
            let mut job = source.job(&target, &["tree"], true);
            job.step_peers(&mut source, &mut target).unwrap();
            if after_commit {
                for _ in 0..50 {
                    if matches!(job.phase, Phase::Delete) {
                        break;
                    }
                    job.step_peers(&mut source, &mut target).unwrap();
                }
                assert!(
                    matches!(job.phase, Phase::Delete),
                    "{:?}",
                    job.progress.failures
                );
            } else {
                job.step_peers(&mut source, &mut target).unwrap();
            }
            job.cancel_peers(&mut source, &mut target);
            assert_eq!(job.progress.state, "cancelled");
            assert_eq!(job.progress.changed, 0);
            assert_eq!(
                fs::read(tree.join("file")).unwrap(),
                vec![7; 2 * STREAM_CHUNK_BYTES]
            );
            assert_eq!(names(source_root.path()), ["tree"]);
            if after_commit {
                assert_eq!(names(target_root.path()), ["tree"]);
                assert!(job.progress.failures[0].contains("original source was preserved"));
            } else {
                assert!(names(target_root.path()).is_empty());
            }
        }
    }
}
