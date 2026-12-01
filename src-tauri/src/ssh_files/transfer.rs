//! Chunked SSH transfers keep only one bounded chunk and one owned native stage.
use super::{Connection, ResultView};
use sha2::{Digest, Sha256};
use std::{
    fs::{File, OpenOptions},
    io::Write,
    os::{
        fd::AsRawFd,
        unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri_terminal_frame_bridge::{
    file_reference::FileVersion,
    remote_files::{
        self, child_path, decode_transfer, SelectedFolder, TransferCommand, TransferReply,
        MAX_STREAM_BYTES, STREAM_CHUNK_BYTES,
    },
};
use uuid::Uuid;

pub(super) const TRANSFER_TIMEOUT: Duration = Duration::from_secs(15 * 60);
pub(super) const TRANSFER_TIMEOUT_MESSAGE: &str =
    "The SSH file transfer exceeded 15 minutes. Start a fresh transfer.";

#[derive(Clone, serde::Serialize)]
pub(crate) struct Progress {
    view: String,
    id: Uuid,
    direction: &'static str,
    name: String,
    bytes: u64,
    total: u64,
    state: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    saved_path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

pub(super) struct Transfer {
    progress: Progress,
    remote_id: String,
    remote_active: bool,
    data: Option<Data>,
    digest: Sha256,
    started: Instant,
}

enum Data {
    Upload {
        path: String,
    },
    Download {
        sink: DownloadSink,
        expected: Option<FileVersion>,
        verified: Option<FileVersion>,
    },
}

struct DownloadSink {
    // The stage must drop before its pinned parent descriptor.
    stage: Option<tempfile::NamedTempFile>,
    directory: File,
    name: String,
    initial_directory: PathBuf,
}

impl DownloadSink {
    fn new(downloads: &Path, name: &str) -> Result<Self, String> {
        if !remote_files::valid_name(name) {
            return Err("Choose one regular remote file to download.".into());
        }
        let (directory, resolved) = pin_downloads(downloads)?;
        let parent = descriptor_path(&directory);
        match std::fs::symlink_metadata(parent.join(name)) {
            Ok(_) => return Err(
                "A file with this name already exists in Downloads. Rename it before downloading."
                    .into(),
            ),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("Cannot check the download destination ({error}).")),
        }
        let stage = tempfile::Builder::new()
            .prefix(".aether-download-")
            .tempfile_in(parent)
            .map_err(|error| format!("Cannot stage the download ({error})."))?;
        Ok(Self {
            stage: Some(stage),
            directory,
            name: name.into(),
            initial_directory: resolved,
        })
    }

    fn write(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.stage
            .as_mut()
            .ok_or("The download stage has expired.")?
            .write_all(bytes)
            .map_err(|error| format!("Could not write the download ({error})."))
    }

    fn publish(&mut self, started: Instant) -> Result<String, String> {
        let stage = self.stage.take().ok_or("The download stage has expired.")?;
        stage
            .as_file()
            .sync_all()
            .map_err(|error| format!("Could not flush the download ({error})."))?;
        if started.elapsed() >= TRANSFER_TIMEOUT {
            return Err(TRANSFER_TIMEOUT_MESSAGE.into());
        }
        let identity = stage
            .as_file()
            .metadata()
            .map_err(|error| error.to_string())?;
        let target = descriptor_path(&self.directory).join(&self.name);
        match stage.persist_noclobber(&target) {
            Ok(_) => {}
            Err(error) => {
                // A fallback hard-link publication can succeed before its
                // temporary-name cleanup fails. Only our exact inode proves it.
                let owned = std::fs::symlink_metadata(&target).is_ok_and(|metadata| {
                    metadata.is_file()
                        && metadata.dev() == identity.dev()
                        && metadata.ino() == identity.ino()
                });
                if !owned {
                    return Err(format!(
                        "Could not save the download without replacing a file ({}).",
                        error.error
                    ));
                }
            }
        }
        let _ = self.directory.sync_all();
        let directory = std::fs::read_link(descriptor_path(&self.directory))
            .unwrap_or_else(|_| self.initial_directory.clone());
        Ok(directory.join(&self.name).to_string_lossy().into_owned())
    }
}

pub(super) fn pin_downloads(downloads: &Path) -> Result<(File, PathBuf), String> {
    std::fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(downloads)
        .map_err(|error| format!("Cannot open Downloads ({error})."))?;
    let resolved = std::fs::canonicalize(downloads)
        .map_err(|error| format!("Cannot resolve Downloads ({error})."))?;
    let directory = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(&resolved)
        .map_err(|error| format!("Cannot pin Downloads ({error})."))?;
    Ok((directory, resolved))
}

pub(super) fn descriptor_path(directory: &File) -> PathBuf {
    PathBuf::from(format!("/proc/self/fd/{}", directory.as_raw_fd()))
}
pub(super) fn valid_remote_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 128
        && id
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
}

pub(super) fn cancellation_confirms_cleanup(
    reply: &Result<TransferReply, String>,
    expected: &str,
) -> bool {
    match reply {
        Ok(TransferReply::TransferCancelled { id }) => id == expected,
        // The helper has already destroyed its active stage before returning
        // an operation failure. Its exact no-active reply is authoritative.
        Err(error) => error == "SSH transfer is no longer active.",
        _ => false,
    }
}

impl Transfer {
    fn new(
        view: String,
        name: String,
        total: u64,
        direction: &'static str,
        remote_id: String,
        data: Data,
        started: Instant,
    ) -> Self {
        Self {
            progress: Progress {
                view,
                id: Uuid::new_v4(),
                direction,
                name,
                bytes: 0,
                total,
                state: "running",
                saved_path: None,
                error: None,
            },
            remote_id,
            remote_active: true,
            data: Some(data),
            digest: Sha256::new(),
            started,
        }
    }
    fn running(&self) -> bool {
        self.progress.state == "running"
    }
    fn reply(&self) -> ResultView {
        ResultView::Transfer {
            progress: self.progress.clone(),
        }
    }
    fn version(&self) -> FileVersion {
        FileVersion {
            bytes: self.progress.bytes as u32,
            sha256: format!("{:x}", self.digest.clone().finalize()),
        }
    }
}

impl Connection {
    pub(super) fn streaming(&self) -> bool {
        self.streamed_transfers
    }
    pub(super) fn transfer_running(&self) -> bool {
        self.transfer.as_ref().is_some_and(Transfer::running) || self.directory_transfer_running()
    }
    pub(super) fn require_idle(&self) -> Result<(), String> {
        if self.transfer_running() {
            return Err(
                "Finish or cancel the active file transfer before changing this SSH project."
                    .into(),
            );
        }
        Ok(())
    }
    fn require_streaming(&self) -> Result<(), String> {
        self.require_idle()?;
        if !self.streaming() {
            return Err("This SSH helper does not support streamed transfers. Update it or use a file within the legacy limit.".into());
        }
        Ok(())
    }
    fn exchange_transfer(&mut self, command: TransferCommand) -> Result<TransferReply, String> {
        self.call_transport(|relay| remote_files::transfer(relay, command))
    }
    fn take_transfer(&mut self, id: Uuid) -> Result<Transfer, String> {
        if self
            .transfer
            .as_ref()
            .is_none_or(|transfer| transfer.progress.id != id)
        {
            return Err("The SSH transfer changed. Start a fresh transfer.".into());
        }
        Ok(self.transfer.take().unwrap())
    }
    fn take_step_transfer(&mut self, id: Uuid) -> Result<Transfer, String> {
        let transfer = self.take_transfer(id)?;
        if transfer.running() && transfer.started.elapsed() >= TRANSFER_TIMEOUT {
            return self.fail_transfer(transfer, TRANSFER_TIMEOUT_MESSAGE.into());
        }
        Ok(transfer)
    }

    fn fail_transfer<T>(&mut self, mut transfer: Transfer, error: String) -> Result<T, String> {
        self.retire_remote(&mut transfer);
        transfer.data = None;
        transfer.progress.state = "failed";
        transfer.progress.error = Some(error.clone());
        self.transfer = Some(transfer);
        Err(error)
    }
    fn retire_remote(&mut self, transfer: &mut Transfer) {
        if transfer.remote_active {
            let cancelled = self.exchange_transfer(TransferCommand::CancelTransfer {
                id: transfer.remote_id.clone(),
            });
            if !cancellation_confirms_cleanup(&cancelled, &transfer.remote_id) {
                // Closing the dedicated relay retires helper-owned staging
                // even if cancellation lost its receipt.
                self.relay = None;
                transfer.progress.error.get_or_insert_with(|| "The connection closed before remote cleanup was confirmed. Reopen the project to check its files.".into());
            }
            transfer.remote_active = false;
        }
    }
    pub(super) fn retire_transfer(&mut self) {
        if let Some(mut transfer) = self.transfer.take() {
            if transfer.running() {
                self.retire_remote(&mut transfer);
                transfer.data = None;
                transfer.progress.state = "cancelled";
            }
            self.transfer = Some(transfer);
        }
    }
    pub(super) fn begin_upload(&mut self, name: String, bytes: u64) -> Result<ResultView, String> {
        let started = Instant::now();
        self.require_streaming()?;
        if bytes > MAX_STREAM_BYTES {
            return Err("The file exceeds the 512 MiB streamed transfer limit.".into());
        }
        let path = child_path(&self.current.directory.path, &name)?;
        if self
            .current
            .directory
            .entries
            .iter()
            .any(|entry| entry.name == name)
        {
            return Err(
                "Could not create new SSH file. A target with that name already exists.".into(),
            );
        }
        let folder = SelectedFolder {
            path: self.current.directory.path.clone(),
            stamp: self
                .current
                .directory
                .folder_stamp
                .clone()
                .ok_or("Refresh the SSH folder before uploading.")?,
        };
        let reply = self.exchange_transfer(TransferCommand::BeginUpload {
            folder,
            name: name.clone(),
            bytes,
        })?;
        let TransferReply::UploadReady {
            id,
            bytes: total,
            chunk_bytes,
        } = reply
        else {
            self.relay = None;
            return Err("Invalid SSH upload initialization reply.".into());
        };
        if !valid_remote_id(&id) || total != bytes || chunk_bytes != STREAM_CHUNK_BYTES as u32 {
            self.relay = None;
            return Err("SSH upload limits or identity did not match.".into());
        }
        let transfer = Transfer::new(
            self.current.project.view.clone(),
            name,
            total,
            "upload",
            id,
            Data::Upload { path },
            started,
        );
        if started.elapsed() >= TRANSFER_TIMEOUT {
            return self.fail_transfer(transfer, TRANSFER_TIMEOUT_MESSAGE.into());
        }
        let result = transfer.reply();
        self.transfer = Some(transfer);
        Ok(result)
    }
    pub(super) fn upload_chunk(
        &mut self,
        id: Uuid,
        offset: u64,
        base64: String,
    ) -> Result<ResultView, String> {
        let mut transfer = self.take_step_transfer(id)?;
        if !transfer.running() || !matches!(transfer.data, Some(Data::Upload { .. })) {
            self.transfer = Some(transfer);
            return Err("The upload is no longer active.".into());
        }
        let result = (|| {
            let bytes = decode_transfer(&base64, STREAM_CHUNK_BYTES)?;
            let next = offset
                .checked_add(bytes.len() as u64)
                .ok_or("Upload offset overflow.")?;
            if offset != transfer.progress.bytes
                || bytes.is_empty()
                || next > transfer.progress.total
            {
                return Err("The upload chunk offset or size changed.".into());
            }
            match self.exchange_transfer(TransferCommand::UploadChunk {
                id: transfer.remote_id.clone(),
                offset,
                base64,
            })? {
                TransferReply::UploadProgress { id, next_offset }
                    if id == transfer.remote_id && next_offset == next => {}
                _ => return Err("SSH upload progress was not confirmed.".into()),
            }
            if transfer.started.elapsed() >= TRANSFER_TIMEOUT {
                return Err(TRANSFER_TIMEOUT_MESSAGE.into());
            }
            transfer.digest.update(&bytes);
            transfer.progress.bytes = next;
            Ok(())
        })();
        if let Err(error) = result {
            return self.fail_transfer(transfer, error);
        }
        let result = transfer.reply();
        self.transfer = Some(transfer);
        Ok(result)
    }
    pub(super) fn finish_upload(&mut self, id: Uuid) -> Result<ResultView, String> {
        let mut transfer = self.take_step_transfer(id)?;
        if !transfer.running() {
            let result = transfer.reply();
            self.transfer = Some(transfer);
            return Ok(result);
        }
        if !transfer.running() || !matches!(transfer.data, Some(Data::Upload { .. })) {
            self.transfer = Some(transfer);
            return Err("The upload is no longer active.".into());
        }
        let result = (|| {
            if transfer.progress.bytes != transfer.progress.total {
                return Err("The upload has not received all declared bytes.".into());
            }
            let version = transfer.version();
            let path = match transfer.data.as_ref().unwrap() {
                Data::Upload { path } => path,
                _ => unreachable!(),
            };
            match self.exchange_transfer(TransferCommand::FinishUpload { id: transfer.remote_id.clone(), sha256: version.sha256.clone() })? {
                TransferReply::Uploaded { id, path: confirmed, version: actual } if id == transfer.remote_id && &confirmed == path && actual == version => Ok(()),
                _ => Err("SSH upload checksum or destination was not confirmed. Refresh the folder to check the result.".into()),
            }
        })();
        if let Err(error) = result {
            return self.fail_transfer(transfer, error);
        }
        transfer.remote_active = false;
        transfer.data = None;
        transfer.progress.state = "complete";
        let result = transfer.reply();
        self.transfer = Some(transfer);
        Ok(result)
    }
    pub(super) fn begin_download(
        &mut self,
        name: String,
        expected: Option<FileVersion>,
        downloads: &Path,
    ) -> Result<ResultView, String> {
        let started = Instant::now();
        self.require_streaming()?;
        if expected.as_ref().is_some_and(|version| {
            u64::from(version.bytes) > MAX_STREAM_BYTES
                || version.sha256.len() != 64
                || !version
                    .sha256
                    .bytes()
                    .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
        }) {
            return Err("The preview version is invalid. Preview the SSH file again.".into());
        }
        let source = self
            .selected_entries(std::slice::from_ref(&name))?
            .pop()
            .unwrap();
        self.entry(
            &name,
            tauri_terminal_frame_bridge::file_reference::EntryKind::File,
        )?;
        let sink = DownloadSink::new(downloads, &name)?;
        let reply = self.exchange_transfer(TransferCommand::BeginDownload {
            source,
            expected: expected.clone(),
        })?;
        let TransferReply::DownloadReady {
            id,
            bytes,
            chunk_bytes,
        } = reply
        else {
            self.relay = None;
            return Err("Invalid SSH download initialization reply.".into());
        };
        if !valid_remote_id(&id)
            || bytes > MAX_STREAM_BYTES
            || chunk_bytes != STREAM_CHUNK_BYTES as u32
        {
            self.relay = None;
            return Err("SSH download limits or identity did not match.".into());
        }
        let transfer = Transfer::new(
            self.current.project.view.clone(),
            name,
            bytes,
            "download",
            id,
            Data::Download {
                sink,
                expected,
                verified: None,
            },
            started,
        );
        if started.elapsed() >= TRANSFER_TIMEOUT {
            return self.fail_transfer(transfer, TRANSFER_TIMEOUT_MESSAGE.into());
        }
        let result = transfer.reply();
        self.transfer = Some(transfer);
        Ok(result)
    }
    pub(super) fn download_chunk(&mut self, id: Uuid) -> Result<ResultView, String> {
        let mut transfer = self.take_step_transfer(id)?;
        if !transfer.running() || !matches!(transfer.data, Some(Data::Download { .. })) {
            self.transfer = Some(transfer);
            return Err("The download is no longer active.".into());
        }
        if matches!(
            &transfer.data,
            Some(Data::Download {
                verified: Some(_),
                ..
            })
        ) {
            let result = transfer.reply();
            self.transfer = Some(transfer);
            return Ok(result);
        }
        let result = (|| {
            let offset = transfer.progress.bytes;
            let reply = self.exchange_transfer(TransferCommand::DownloadChunk {
                id: transfer.remote_id.clone(),
                offset,
            })?;
            let TransferReply::DownloadChunk {
                id,
                offset: confirmed,
                next_offset,
                bytes: total,
                base64,
                version,
            } = reply
            else {
                return Err("Invalid SSH download chunk reply.".into());
            };
            let bytes = decode_transfer(&base64, STREAM_CHUNK_BYTES)?;
            if id != transfer.remote_id
                || confirmed != offset
                || total != transfer.progress.total
                || next_offset
                    != offset
                        .checked_add(bytes.len() as u64)
                        .ok_or("Download offset overflow.")?
                || next_offset > total
                || (bytes.is_empty() && total != 0)
                || (version.is_some() != (next_offset == total))
            {
                return Err("SSH download chunk identity, offset or size changed.".into());
            }
            if next_offset == total {
                transfer.remote_active = false;
            }
            if transfer.started.elapsed() >= TRANSFER_TIMEOUT {
                return Err(TRANSFER_TIMEOUT_MESSAGE.into());
            }
            transfer.digest.update(&bytes);
            transfer.progress.bytes = next_offset;
            let actual = transfer.version();
            let Some(Data::Download {
                sink,
                expected,
                verified,
            }) = transfer.data.as_mut()
            else {
                unreachable!()
            };
            sink.write(&bytes)?;
            if let Some(version) = version {
                if version != actual {
                    return Err("SSH download checksum did not match the streamed bytes.".into());
                }
                if expected
                    .as_ref()
                    .is_some_and(|expected| *expected != version)
                {
                    return Err(
                        "SSH file changed since preview. Preview it again before downloading."
                            .into(),
                    );
                }
                *verified = Some(version);
            }
            Ok(())
        })();
        if let Err(error) = result {
            return self.fail_transfer(transfer, error);
        }
        let result = transfer.reply();
        self.transfer = Some(transfer);
        Ok(result)
    }
    pub(super) fn finish_download(&mut self, id: Uuid) -> Result<ResultView, String> {
        if self.transfer.as_ref().is_some_and(|transfer| {
            transfer.progress.id == id
                && transfer.running()
                && transfer.progress.total == 0
                && transfer.progress.bytes == 0
                && matches!(&transfer.data, Some(Data::Download { verified: None, .. }))
        }) {
            self.download_chunk(id)?;
        }
        let mut transfer = self.take_step_transfer(id)?;
        if !transfer.running() {
            let result = transfer.reply();
            self.transfer = Some(transfer);
            return Ok(result);
        }
        let result = (|| {
            if !transfer.running() || transfer.progress.bytes != transfer.progress.total {
                return Err("The download has not received all declared bytes.".into());
            }
            let Some(Data::Download {
                sink,
                verified: Some(_),
                ..
            }) = transfer.data.as_mut()
            else {
                return Err("The download checksum has not been verified.".into());
            };
            sink.publish(transfer.started)
        })();
        let path = match result {
            Ok(path) => path,
            Err(error) => return self.fail_transfer(transfer, error),
        };
        transfer.data = None;
        transfer.progress.state = "complete";
        transfer.progress.saved_path = Some(path);
        let result = transfer.reply();
        self.transfer = Some(transfer);
        Ok(result)
    }
    pub(super) fn cancel_transfer(&mut self, id: Uuid) -> Result<ResultView, String> {
        let mut transfer = self.take_transfer(id)?;
        if transfer.running() {
            self.retire_remote(&mut transfer);
            transfer.data = None;
            transfer.progress.state = "cancelled";
        }
        let result = transfer.reply();
        self.transfer = Some(transfer);
        Ok(result)
    }
    pub(super) fn transfer_status(&mut self, id: Uuid) -> Result<ResultView, String> {
        let transfer = self.take_step_transfer(id)?;
        let result = transfer.reply();
        self.transfer = Some(transfer);
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn authoritative_no_active_reply_keeps_the_connection_recoverable() {
        assert!(cancellation_confirms_cleanup(
            &Err("SSH transfer is no longer active.".into()),
            "active"
        ));
        assert!(cancellation_confirms_cleanup(
            &Ok(TransferReply::TransferCancelled {
                id: "active".into()
            }),
            "active"
        ));
        assert!(!cancellation_confirms_cleanup(
            &Ok(TransferReply::TransferCancelled {
                id: "different".into()
            }),
            "active"
        ));
        assert!(!cancellation_confirms_cleanup(
            &Err("SSH Files disconnected.".into()),
            "active"
        ));
        assert!(!cancellation_confirms_cleanup(
            &Err("Unsupported SSH Files request.".into()),
            "active"
        ));
    }

    #[test]
    fn publication_rechecks_the_deadline_after_flushing_the_owned_stage() {
        let downloads = tempfile::tempdir().unwrap();
        let mut sink = DownloadSink::new(downloads.path(), "late.bin").unwrap();
        sink.write(b"verified bytes").unwrap();
        let error = sink.publish(Instant::now() - TRANSFER_TIMEOUT).unwrap_err();
        assert_eq!(error, TRANSFER_TIMEOUT_MESSAGE);
        assert!(!downloads.path().join("late.bin").exists());
        assert_eq!(std::fs::read_dir(downloads.path()).unwrap().count(), 0);
    }

    #[test]
    fn download_is_staged_until_publish_and_cancel_drops_its_private_bytes() {
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("file.bin");
        let mut sink = DownloadSink::new(directory.path(), "file.bin").unwrap();
        sink.write(b"private bytes").unwrap();
        assert!(!target.exists());
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
        drop(sink);
        assert!(!target.exists());
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 0);
        let mut sink = DownloadSink::new(directory.path(), "file.bin").unwrap();
        sink.write(b"published bytes").unwrap();
        assert_eq!(
            sink.publish(Instant::now()).unwrap(),
            target.to_string_lossy()
        );
        assert_eq!(std::fs::read(target).unwrap(), b"published bytes");
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
    }
    #[test]
    fn download_never_replaces_existing_or_concurrently_created_destinations() {
        let directory = tempfile::tempdir().unwrap();
        let target = directory.path().join("file.bin");
        let mut sink = DownloadSink::new(directory.path(), "file.bin").unwrap();
        sink.write(b"staged").unwrap();
        std::fs::write(&target, b"other owner").unwrap();
        assert!(sink.publish(Instant::now()).is_err());
        drop(sink);
        assert_eq!(std::fs::read(&target).unwrap(), b"other owner");
        assert_eq!(std::fs::read_dir(directory.path()).unwrap().count(), 1);
        assert!(DownloadSink::new(directory.path(), "file.bin").is_err());
        std::fs::remove_file(&target).unwrap();
        std::os::unix::fs::symlink("missing", &target).unwrap();
        assert!(DownloadSink::new(directory.path(), "file.bin").is_err());
    }
    #[test]
    fn download_publication_remains_bound_to_the_pinned_directory_after_rename() {
        let directory = tempfile::tempdir().unwrap();
        let original = directory.path().join("Downloads");
        let moved = directory.path().join("Renamed Downloads");
        std::fs::create_dir(&original).unwrap();
        let mut sink = DownloadSink::new(&original, "file.bin").unwrap();
        sink.write(b"original folder").unwrap();
        std::fs::rename(&original, &moved).unwrap();
        std::fs::create_dir(&original).unwrap();
        assert_eq!(
            sink.publish(Instant::now()).unwrap(),
            moved.join("file.bin").to_string_lossy()
        );
        assert_eq!(
            std::fs::read(moved.join("file.bin")).unwrap(),
            b"original folder"
        );
        assert!(std::fs::read_dir(original).unwrap().next().is_none());
    }
}

#[cfg(test)]
mod ownership_tests {
    use super::*;
    use crate::ssh_files::{Action, Files, Folder, LocationKind, Navigation, Selection};
    use tauri_terminal_frame_bridge::{
        file_reference::SshProject,
        remote_files::{ManagedPage, StreamCapability},
    };

    fn connection(downloads: &Path, bytes: &[u8], verified: bool) -> Connection {
        let view = Uuid::new_v4().to_string();
        let mut sink = DownloadSink::new(downloads, "file.bin").unwrap();
        sink.write(bytes).unwrap();
        let version = FileVersion {
            bytes: bytes.len() as u32,
            sha256: format!("{:x}", Sha256::digest(bytes)),
        };
        let mut transfer = Transfer::new(
            view.clone(),
            "file.bin".into(),
            bytes.len() as u64,
            "download",
            "remote".into(),
            Data::Download {
                sink,
                expected: None,
                verified: verified.then_some(version),
            },
            Instant::now(),
        );
        transfer.progress.bytes = bytes.len() as u64;
        transfer.digest.update(bytes);
        transfer.remote_active = false;
        Connection {
            pinned_route: None,
            transfer: Some(transfer),
            streamed_transfers: true,
            directory_transfer: None,
            directory_transfers: false,
            relay: None,
            clipboard: None,
            root_stamp: Some("a".repeat(64)),
            current: Folder {
                terminal_follow: false,
                location: LocationKind::Ssh,
                projects: Vec::new(),
                project: SshProject {
                    host: "fixture".into(),
                    root: "/project".into(),
                    view,
                },
                page_id: Uuid::new_v4(),
                directory: ManagedPage {
                    path: String::new(),
                    entries: vec![],
                    next: None,
                    folder_stamp: Some("a".repeat(64)),
                    stream: Some(StreamCapability::default()),
                    directory_stream: None,
                },
                clipboard_count: 0,
                streamed_transfers: true,
                directory_transfers: false,
            },
        }
    }

    #[test]
    fn expired_download_steps_retire_staging_and_keep_cancellation_available() {
        type DownloadStep = fn(&mut Connection, Uuid) -> Result<ResultView, String>;
        let steps: [DownloadStep; 3] = [
            Connection::download_chunk,
            Connection::finish_download,
            Connection::transfer_status,
        ];
        for step in steps {
            let downloads = tempfile::tempdir().unwrap();
            let mut connection = connection(downloads.path(), b"verified payload", true);
            let transfer = connection.transfer.as_mut().unwrap();
            transfer.started = Instant::now() - TRANSFER_TIMEOUT;
            let id = transfer.progress.id;
            assert_eq!(
                step(&mut connection, id).err().unwrap(),
                TRANSFER_TIMEOUT_MESSAGE
            );
            assert_eq!(
                connection.transfer.as_ref().unwrap().progress.state,
                "failed"
            );
            assert_eq!(std::fs::read_dir(downloads.path()).unwrap().count(), 0);
            connection.cancel_transfer(id).unwrap();
            assert_eq!(
                connection.transfer.as_ref().unwrap().progress.state,
                "failed"
            );
            assert!(connection.require_idle().is_ok());
        }
        let downloads = tempfile::tempdir().unwrap();
        let mut connection = connection(downloads.path(), b"payload", true);
        let transfer = connection.transfer.as_mut().unwrap();
        transfer.started = Instant::now() - TRANSFER_TIMEOUT;
        let id = transfer.progress.id;
        connection.cancel_transfer(id).unwrap();
        assert_eq!(
            connection.transfer.as_ref().unwrap().progress.state,
            "cancelled"
        );
        assert_eq!(std::fs::read_dir(downloads.path()).unwrap().count(), 0);
    }

    #[test]
    fn expired_upload_steps_cannot_append_or_commit() {
        for finish in [false, true] {
            let downloads = tempfile::tempdir().unwrap();
            let mut connection = connection(downloads.path(), b"", false);
            let transfer = connection.transfer.as_mut().unwrap();
            transfer.data = Some(Data::Upload {
                path: "late.bin".into(),
            });
            transfer.progress.direction = "upload";
            transfer.started = Instant::now() - TRANSFER_TIMEOUT;
            let id = transfer.progress.id;
            let result = if finish {
                connection.finish_upload(id)
            } else {
                connection.upload_chunk(id, 0, "AQ==".into())
            };
            assert_eq!(result.err().unwrap(), TRANSFER_TIMEOUT_MESSAGE);
            assert_eq!(
                connection.transfer.as_ref().unwrap().progress.state,
                "failed"
            );
            assert!(connection.require_idle().is_ok());
        }
    }

    #[test]
    fn stale_view_and_transfer_ids_cannot_cancel_another_live_download() {
        let downloads = tempfile::tempdir().unwrap();
        let connection = connection(downloads.path(), b"payload", true);
        let view = connection.current.project.view.clone();
        let id = connection.transfer.as_ref().unwrap().progress.id;
        let selection = Selection {
            view: view.clone(),
            page_id: connection.current.page_id,
        };
        let mut files = Files {
            download_directory: Some(downloads.path().into()),
            ..Files::default()
        };
        files.install_connection(connection);
        assert!(files
            .execute(Action::TransferCancel {
                view: Uuid::new_v4().to_string(),
                id
            })
            .is_err());
        assert!(files
            .execute(Action::TransferCancel {
                view: view.clone(),
                id: Uuid::new_v4()
            })
            .is_err());
        assert!(files
            .execute(Action::Browse {
                selection,
                navigation: Navigation::Refresh
            })
            .is_err());
        assert!(files.active_connection().unwrap().transfer_running());
        assert_eq!(std::fs::read_dir(downloads.path()).unwrap().count(), 1);
        files.execute(Action::TransferCancel { view, id }).unwrap();
        assert_eq!(std::fs::read_dir(downloads.path()).unwrap().count(), 0);
        assert!(!downloads.path().join("file.bin").exists());
    }

    #[test]
    fn renderer_inspection_retires_verified_but_unpublished_native_staging() {
        let downloads = tempfile::tempdir().unwrap();
        let connection = connection(downloads.path(), b"complete but not published", true);
        let old_view = connection.current.project.view.clone();
        let old_page = connection.current.page_id;
        let mut files = Files::default();
        files.install_connection(connection);
        assert!(matches!(
            files.execute(Action::Inspect).unwrap(),
            ResultView::Folder { .. }
        ));
        assert!(!files.active_connection().unwrap().transfer_running());
        assert_ne!(
            files.active_connection().unwrap().current.project.view,
            old_view
        );
        assert!(files
            .execute(Action::TransferBeginUpload {
                selection: Selection {
                    view: old_view.clone(),
                    page_id: old_page
                },
                name: "late.bin".into(),
                bytes: 1
            })
            .is_err());
        assert!(files.execute(Action::Close { view: old_view }).is_err());
        assert_eq!(
            files
                .active_connection()
                .unwrap()
                .transfer
                .as_ref()
                .unwrap()
                .progress
                .state,
            "cancelled"
        );
        assert_eq!(std::fs::read_dir(downloads.path()).unwrap().count(), 0);
    }

    #[test]
    fn empty_download_requires_verified_eof_and_publication_receipts_are_idempotent() {
        let downloads = tempfile::tempdir().unwrap();
        let mut unverified = connection(downloads.path(), b"", false);
        let id = unverified.transfer.as_ref().unwrap().progress.id;
        assert!(unverified.finish_download(id).is_err());
        assert!(!downloads.path().join("file.bin").exists());
        assert_eq!(std::fs::read_dir(downloads.path()).unwrap().count(), 0);
        let mut verified = connection(downloads.path(), b"", true);
        let id = verified.transfer.as_ref().unwrap().progress.id;
        assert!(matches!(
            verified.finish_download(id).unwrap(),
            ResultView::Transfer { .. }
        ));
        assert_eq!(
            std::fs::read(downloads.path().join("file.bin")).unwrap(),
            b""
        );
        assert!(verified.finish_download(id).is_ok());
        assert_eq!(
            verified.transfer.as_ref().unwrap().progress.state,
            "complete"
        );
        verified.cancel_transfer(id).unwrap();
        assert_eq!(
            verified.transfer.as_ref().unwrap().progress.state,
            "complete"
        );
        assert_eq!(std::fs::read_dir(downloads.path()).unwrap().count(), 1);
    }

    #[test]
    fn closing_a_project_discards_only_its_owned_stage() {
        let downloads = tempfile::tempdir().unwrap();
        std::fs::write(downloads.path().join("other-owner.bin"), b"preserve").unwrap();
        let connection = connection(downloads.path(), b"payload", true);
        let view = connection.current.project.view.clone();
        let mut files = Files::default();
        files.install_connection(connection);
        assert!(files
            .execute(Action::Close {
                view: "stale".into()
            })
            .is_err());
        assert_eq!(std::fs::read_dir(downloads.path()).unwrap().count(), 2);
        files.execute(Action::Close { view }).unwrap();
        assert_eq!(std::fs::read_dir(downloads.path()).unwrap().count(), 1);
        assert_eq!(
            std::fs::read(downloads.path().join("other-owner.bin")).unwrap(),
            b"preserve"
        );
    }
}
