//! Native folder selection, streaming, and atomic download publication.
use super::{transfer, Connection, ResultView};
use sha2::{Digest, Sha256};
use std::{
    ffi::CString,
    fs::{self, File, OpenOptions},
    io::{self, Seek, SeekFrom, Write},
    os::{
        fd::AsRawFd,
        unix::fs::{DirBuilderExt, OpenOptionsExt},
    },
    path::{Path, PathBuf},
    time::Instant,
};
use tauri_terminal_frame_bridge::{
    file_reference::{EntryKind, FileVersion},
    remote_files::{
        self, child_path, decode_transfer,
        directory::{self, DirectoryCapability, DirectoryEncoder},
        SelectedFolder, TransferCommand, TransferReply, STREAM_CHUNK_BYTES,
    },
};
use uuid::Uuid;

pub(super) fn supported(capability: &DirectoryCapability) -> bool {
    capability.version == 4
        && capability.format == "aether-tree-v1"
        && capability.max_bytes == directory::MAX_DIRECTORY_BYTES
        && capability.max_file_bytes == remote_files::MAX_STREAM_BYTES
        && capability.chunk_bytes == STREAM_CHUNK_BYTES as u32
}

#[cfg(target_os = "linux")]
pub(super) async fn choose_folder<R: tauri::Runtime>(
    window: &tauri::WebviewWindow<R>,
    title: &'static str,
    accept: &'static str,
) -> Result<Option<PathBuf>, String> {
    use gtk::prelude::*;
    let (sender, mut receiver) = tauri::async_runtime::channel(1);
    let owner = window.clone();
    window
        .run_on_main_thread(move || {
            let parent = match owner.gtk_window() {
                Ok(parent) => parent,
                Err(error) => {
                    let _ = sender.try_send(Err(error.to_string()));
                    return;
                }
            };
            let chooser = gtk::FileChooserNative::new(
                Some(title),
                Some(&parent),
                gtk::FileChooserAction::SelectFolder,
                Some(accept),
                Some("Cancel"),
            );
            chooser.set_local_only(true);
            chooser.set_modal(true);
            let lifetime = std::rc::Rc::new(std::cell::RefCell::new(Some(chooser.clone())));
            chooser.connect_response(move |chooser, response| {
                let selection = if response == gtk::ResponseType::Accept {
                    chooser
                        .file()
                        .and_then(|file| file.path())
                        .map(Some)
                        .ok_or_else(|| "Select an existing local folder.".to_owned())
                } else {
                    Ok(None)
                };
                let _ = sender.try_send(selection);
                lifetime.borrow_mut().take();
                chooser.hide();
            });
            chooser.show();
        })
        .map_err(|error| error.to_string())?;
    receiver
        .recv()
        .await
        .ok_or_else(|| "The local folder chooser closed.".to_owned())?
}

#[cfg(not(target_os = "linux"))]
pub(super) async fn choose_folder<R: tauri::Runtime>(
    _: &tauri::WebviewWindow<R>,
    _: &'static str,
    _: &'static str,
) -> Result<Option<PathBuf>, String> {
    Err("The native folder chooser is unavailable on this platform.".into())
}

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
}

pub(super) struct Transfer {
    progress: Progress,
    remote: Option<String>,
    payload: Option<Payload>,
    hasher: Sha256,
    deadline: Instant,
}

enum Payload {
    Upload {
        encoder: Box<DirectoryEncoder>,
        target: String,
    },
    Download {
        sink: DirectorySink,
        verified: Option<FileVersion>,
    },
}

struct DirectorySink {
    archive: File,
    downloads: File,
    initial_path: PathBuf,
    name: String,
}

fn no_destination(downloads: &File, name: &str) -> Result<(), String> {
    match fs::symlink_metadata(transfer::descriptor_path(downloads).join(name)) {
        Ok(_) => Err("A file or folder with this name already exists in Downloads.".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Cannot check the download destination ({error}).")),
    }
}

impl DirectorySink {
    fn new(downloads: &Path, name: String) -> Result<Self, String> {
        let (directory, initial_path) = transfer::pin_downloads(downloads)?;
        no_destination(&directory, &name)?;
        let archive = tempfile::tempfile_in(transfer::descriptor_path(&directory))
            .map_err(|error| format!("Could not stage the folder archive ({error})."))?;
        Ok(Self {
            archive,
            downloads: directory,
            initial_path,
            name,
        })
    }

    fn publish(&mut self, version: &FileVersion, deadline: Instant) -> Result<String, String> {
        no_destination(&self.downloads, &self.name)?;
        self.archive
            .seek(SeekFrom::Start(0))
            .map_err(|error| error.to_string())?;
        let (_temporary, staging) =
            remote_files::private_staging(&self.downloads, ".aether-folder-")
                .map_err(|error| format!("Could not stage the downloaded folder ({error})."))?;
        let tree_path = transfer::descriptor_path(&staging).join("tree");
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&tree_path)
            .map_err(|error| error.to_string())?;
        let tree = open_directory(&tree_path)?;
        let result = (|| {
            let summary = directory::decode_directory(
                &mut self.archive,
                u64::from(version.bytes),
                &tree,
                deadline,
            )?;
            if summary.version != *version {
                return Err("The extracted folder digest did not match the transfer.".into());
            }
            if Instant::now() >= deadline {
                return Err(transfer::TRANSFER_TIMEOUT_MESSAGE.into());
            }
            let name = CString::new(self.name.as_bytes()).map_err(|error| error.to_string())?;
            // SAFETY: Both directories are pinned and both basenames are NUL terminated.
            if unsafe {
                libc::renameat2(
                    staging.as_raw_fd(),
                    c"tree".as_ptr(),
                    self.downloads.as_raw_fd(),
                    name.as_ptr(),
                    libc::RENAME_NOREPLACE,
                )
            } != 0
            {
                return Err(format!(
                    "Could not save the folder without replacing a target ({}).",
                    io::Error::last_os_error()
                ));
            }
            Ok(())
        })();
        if result.is_err() {
            // An archive may have restored non-writable directory modes.
            // Restore owner cleanup permissions inside this private tree.
            let _ = directory::prepare_directory_cleanup(&tree);
        }
        result?;
        let _ = self.downloads.sync_all();
        let parent = fs::read_link(transfer::descriptor_path(&self.downloads))
            .unwrap_or_else(|_| self.initial_path.clone());
        Ok(parent.join(&self.name).to_string_lossy().into_owned())
    }
}

fn open_directory(path: &Path) -> Result<File, String> {
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)
        .map_err(|error| error.to_string())
}

impl Transfer {
    fn new(
        view: String,
        name: String,
        direction: &'static str,
        total: u64,
        remote: String,
        payload: Payload,
        deadline: Instant,
    ) -> Self {
        Self {
            progress: Progress {
                view,
                id: Uuid::new_v4(),
                name,
                direction,
                total,
                bytes: 0,
                state: "running",
                saved_path: None,
            },
            remote: Some(remote),
            payload: Some(payload),
            hasher: Sha256::new(),
            deadline,
        }
    }

    fn reply(&self) -> ResultView {
        ResultView::DirectoryTransfer {
            progress: self.progress.clone(),
        }
    }

    fn version(&self) -> FileVersion {
        FileVersion {
            bytes: self.progress.bytes as u32,
            sha256: format!("{:x}", self.hasher.clone().finalize()),
        }
    }

    fn check_time(&self) -> Result<(), String> {
        if Instant::now() >= self.deadline {
            Err(transfer::TRANSFER_TIMEOUT_MESSAGE.into())
        } else {
            Ok(())
        }
    }

    fn running(&self) -> bool {
        self.progress.state == "running"
    }
}

impl Connection {
    pub(super) fn directory_streaming(&self) -> bool {
        self.directory_transfers
    }

    pub(super) fn require_directory_streaming(&self) -> Result<(), String> {
        self.require_idle()?;
        if !self.directory_streaming() {
            return Err("This file helper needs an update before transferring folders.".into());
        }
        Ok(())
    }

    pub(super) fn directory_transfer_running(&self) -> bool {
        self.directory_transfer
            .as_ref()
            .is_some_and(Transfer::running)
    }

    fn directory_rpc(&mut self, command: TransferCommand) -> Result<TransferReply, String> {
        self.call_transport(|relay| remote_files::transfer(relay, command))
    }

    fn release_directory(&mut self, job: &mut Transfer) {
        if let Some(id) = job.remote.take() {
            let reply = self.directory_rpc(TransferCommand::CancelTransfer { id: id.clone() });
            if !transfer::cancellation_confirms_cleanup(&reply, &id) {
                self.relay = None;
            }
        }
        job.payload = None;
    }

    pub(super) fn retire_directory_transfer(&mut self) {
        if let Some(mut job) = self.directory_transfer.take() {
            if job.running() {
                self.release_directory(&mut job);
            }
        }
    }

    pub(super) fn begin_directory_upload(&mut self, local: PathBuf) -> Result<ResultView, String> {
        self.require_directory_streaming()?;
        let deadline = Instant::now() + transfer::TRANSFER_TIMEOUT;
        let name = local
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| remote_files::valid_name(name))
            .ok_or("Choose a folder with a supported name.")?
            .to_owned();
        let folder = SelectedFolder {
            path: self.current.directory.path.clone(),
            stamp: self
                .current
                .directory
                .folder_stamp
                .clone()
                .ok_or("Refresh the project folder.")?,
        };
        let target = child_path(&folder.path, &name)?;
        let encoder = DirectoryEncoder::open(&local, deadline)?;
        let total = encoder.total_bytes();
        let reply = self.directory_rpc(TransferCommand::BeginDirectoryUpload {
            folder,
            name: name.clone(),
            bytes: total,
        })?;
        let TransferReply::UploadReady {
            id,
            bytes,
            chunk_bytes,
        } = reply
        else {
            self.relay = None;
            return Err("The helper did not initialize the folder upload.".into());
        };
        if !transfer::valid_remote_id(&id)
            || bytes != total
            || chunk_bytes as usize != STREAM_CHUNK_BYTES
        {
            self.relay = None;
            return Err("The folder upload identity or size did not match.".into());
        }
        let job = Transfer::new(
            self.current.project.view.clone(),
            name,
            "upload",
            total,
            id,
            Payload::Upload {
                encoder: Box::new(encoder),
                target,
            },
            deadline,
        );
        let result = job.reply();
        self.directory_transfer = Some(job);
        Ok(result)
    }

    pub(super) fn begin_directory_download(
        &mut self,
        name: String,
        downloads: &Path,
    ) -> Result<ResultView, String> {
        self.require_directory_streaming()?;
        let deadline = Instant::now() + transfer::TRANSFER_TIMEOUT;
        self.entry(&name, EntryKind::Directory)?;
        let source = self
            .selected_entries(std::slice::from_ref(&name))?
            .pop()
            .unwrap();
        let sink = DirectorySink::new(downloads, name.clone())?;
        let reply = self.directory_rpc(TransferCommand::BeginDirectoryDownload { source })?;
        let TransferReply::DirectoryDownloadReady {
            id,
            bytes,
            file_bytes,
            chunk_bytes,
        } = reply
        else {
            self.relay = None;
            return Err("The helper did not initialize the folder download.".into());
        };
        if !transfer::valid_remote_id(&id)
            || bytes > directory::MAX_DIRECTORY_BYTES
            || file_bytes > remote_files::MAX_STREAM_BYTES
            || file_bytes > bytes
            || chunk_bytes as usize != STREAM_CHUNK_BYTES
        {
            self.relay = None;
            return Err("The folder download identity or size did not match.".into());
        }
        let job = Transfer::new(
            self.current.project.view.clone(),
            name,
            "download",
            bytes,
            id,
            Payload::Download {
                sink,
                verified: None,
            },
            deadline,
        );
        let result = job.reply();
        self.directory_transfer = Some(job);
        Ok(result)
    }

    fn take_directory_job(&mut self, id: Uuid) -> Result<Transfer, String> {
        if self
            .directory_transfer
            .as_ref()
            .is_none_or(|job| job.progress.id != id)
        {
            return Err("The folder transfer changed.".into());
        }
        Ok(self.directory_transfer.take().unwrap())
    }

    fn settle_directory_job(
        &mut self,
        mut job: Transfer,
        result: Result<(), String>,
    ) -> Result<ResultView, String> {
        if let Err(error) = result {
            self.release_directory(&mut job);
            return Err(error);
        }
        let reply = job.reply();
        self.directory_transfer = Some(job);
        Ok(reply)
    }

    pub(super) fn directory_step(&mut self, id: Uuid) -> Result<ResultView, String> {
        let mut job = self.take_directory_job(id)?;
        let result = if job.running() {
            self.pump_directory(&mut job)
        } else {
            Ok(())
        };
        self.settle_directory_job(job, result)
    }

    fn pump_directory(&mut self, job: &mut Transfer) -> Result<(), String> {
        job.check_time()?;
        let remote = job
            .remote
            .clone()
            .ok_or("The folder transfer no longer has a helper owner.")?;
        let offset = job.progress.bytes;
        let total = job.progress.total;
        if offset == total {
            return Ok(());
        }
        match job
            .payload
            .as_mut()
            .ok_or("The folder transfer is not active.")?
        {
            Payload::Upload { encoder, .. } => {
                let bytes = encoder.read_chunk(STREAM_CHUNK_BYTES)?;
                if bytes.is_empty()
                    || bytes.len() > STREAM_CHUNK_BYTES
                    || bytes.len() as u64 > total - offset
                {
                    return Err("The local folder archive changed.".into());
                }
                let next = offset + bytes.len() as u64;
                match self.directory_rpc(TransferCommand::UploadChunk {
                    id: remote.clone(),
                    offset,
                    base64: remote_files::encode_transfer(&bytes),
                })? {
                    TransferReply::UploadProgress { id, next_offset }
                        if id == remote && next_offset == next => {}
                    _ => return Err("The helper did not confirm folder upload progress.".into()),
                }
                job.hasher.update(bytes);
                job.progress.bytes = next;
            }
            Payload::Download { sink, verified } => {
                let reply = self.directory_rpc(TransferCommand::DownloadChunk {
                    id: remote.clone(),
                    offset,
                })?;
                let TransferReply::DownloadChunk {
                    id,
                    offset: confirmed,
                    next_offset,
                    bytes: reported,
                    base64,
                    version,
                } = reply
                else {
                    return Err("The helper did not confirm a folder download chunk.".into());
                };
                let bytes = decode_transfer(&base64, STREAM_CHUNK_BYTES)?;
                if id != remote
                    || confirmed != offset
                    || reported != total
                    || bytes.is_empty()
                    || bytes.len() as u64 > total - offset
                    || next_offset != offset + bytes.len() as u64
                    || version.is_some() != (next_offset == total)
                {
                    return Err("The folder download chunk identity or size changed.".into());
                }
                sink.archive
                    .write_all(&bytes)
                    .map_err(|error| error.to_string())?;
                job.hasher.update(bytes);
                job.progress.bytes = next_offset;
                if let Some(expected) = version {
                    let actual = FileVersion {
                        bytes: next_offset as u32,
                        sha256: format!("{:x}", job.hasher.clone().finalize()),
                    };
                    if expected != actual {
                        return Err("The folder download checksum changed.".into());
                    }
                    *verified = Some(actual);
                }
            }
        }
        job.check_time()
    }

    pub(super) fn directory_finish(&mut self, id: Uuid) -> Result<ResultView, String> {
        let mut job = self.take_directory_job(id)?;
        let result = if job.running() {
            self.commit_directory(&mut job)
        } else {
            Ok(())
        };
        self.settle_directory_job(job, result)
    }

    fn commit_directory(&mut self, job: &mut Transfer) -> Result<(), String> {
        job.check_time()?;
        if job.progress.bytes != job.progress.total {
            return Err("The folder transfer is incomplete.".into());
        }
        let expected = job.version();
        match job
            .payload
            .as_mut()
            .ok_or("The folder transfer is not active.")?
        {
            Payload::Upload { encoder, target } => {
                encoder.verify()?;
                let id = job.remote.as_ref().unwrap().clone();
                match self.directory_rpc(TransferCommand::FinishUpload {
                    id: id.clone(),
                    sha256: expected.sha256.clone(),
                })? {
                    TransferReply::Uploaded {
                        id: actual,
                        path,
                        version,
                    } if actual == id && &path == target && version == expected => {}
                    _ => return Err("The helper did not confirm the published folder.".into()),
                }
                job.remote = None;
            }
            Payload::Download { sink, verified } => {
                if verified.as_ref() != Some(&expected) {
                    return Err("The folder download checksum has not been verified.".into());
                }
                job.progress.saved_path = Some(sink.publish(&expected, job.deadline)?);
            }
        }
        self.release_directory(job);
        job.progress.state = "complete";
        Ok(())
    }

    pub(super) fn directory_cancel(&mut self, id: Uuid) -> Result<ResultView, String> {
        let mut job = self.take_directory_job(id)?;
        if job.running() {
            self.release_directory(&mut job);
            job.progress.state = "cancelled";
        }
        self.settle_directory_job(job, Ok(()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn directory_download_checks_digest_and_publishes_the_tree_only_once() {
        let source = tempfile::tempdir().unwrap();
        fs::create_dir(source.path().join("empty")).unwrap();
        fs::write(source.path().join("data.bin"), b"binary\0\xff").unwrap();
        let downloads = tempfile::tempdir().unwrap();
        let deadline = Instant::now() + transfer::TRANSFER_TIMEOUT;
        let mut sink = DirectorySink::new(downloads.path(), "tree".into()).unwrap();
        let summary =
            directory::encode_directory(source.path(), &mut sink.archive, deadline).unwrap();

        let mut wrong = summary.version.clone();
        wrong.sha256 = "0".repeat(64);
        assert!(sink.publish(&wrong, deadline).is_err());
        assert_eq!(fs::read_dir(downloads.path()).unwrap().count(), 0);

        sink.publish(&summary.version, deadline).unwrap();
        assert_eq!(
            fs::read(downloads.path().join("tree/data.bin")).unwrap(),
            b"binary\0\xff"
        );
        assert!(downloads.path().join("tree/empty").is_dir());
        assert!(sink.publish(&summary.version, deadline).is_err());
        assert_eq!(fs::read_dir(downloads.path()).unwrap().count(), 1);
    }
}
