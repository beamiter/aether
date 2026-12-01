//! Per-connection streaming transfers. Ordinary payload memory is one chunk.
//! Zero-length virtual regular files retain the legacy bounded snapshot limit.
use super::{
    child_path, decode_transfer, descriptor_path,
    directory::{self, DirectoryDecoder, DirectoryEncoder},
    directory_at, managed, parent_at, private_staging, SelectedEntry, SelectedFolder,
};
use crate::file_reference::{FileVersion, MAX_FILE_TRANSFER_BYTES};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::fs::OpenOptionsExt,
    time::{Duration, Instant},
};

pub const MAX_STREAM_BYTES: u64 = 512 * 1024 * 1024;
pub const STREAM_CHUNK_BYTES: usize = 64 * 1024;
pub const STREAM_VERSION: u8 = 3;
const TRANSFER_BUDGET: Duration = Duration::from_secs(15 * 60);
const TRANSFER_EXPIRED: &str =
    "SSH transfer exceeded its 15-minute time budget. Start a new transfer.";

fn check_deadline(deadline: Instant) -> Result<(), String> {
    if Instant::now() >= deadline {
        return Err(TRANSFER_EXPIRED.into());
    }
    Ok(())
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct StreamCapability {
    pub version: u8,
    pub max_bytes: u64,
    pub chunk_bytes: u32,
}
impl Default for StreamCapability {
    fn default() -> Self {
        Self {
            version: STREAM_VERSION,
            max_bytes: MAX_STREAM_BYTES,
            chunk_bytes: STREAM_CHUNK_BYTES as u32,
        }
    }
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum TransferCommand {
    BeginDirectoryUpload {
        folder: SelectedFolder,
        name: String,
        bytes: u64,
    },
    BeginDirectoryDownload {
        source: SelectedEntry,
    },
    DeleteTransferredDirectory {
        id: String,
        sha256: String,
    },
    BeginUpload {
        folder: SelectedFolder,
        name: String,
        bytes: u64,
    },
    UploadChunk {
        id: String,
        offset: u64,
        base64: String,
    },
    FinishUpload {
        id: String,
        sha256: String,
    },
    BeginDownload {
        source: SelectedEntry,
        expected: Option<FileVersion>,
    },
    DownloadChunk {
        id: String,
        offset: u64,
    },
    CancelTransfer {
        id: String,
    },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum TransferReply {
    DirectoryDownloadReady {
        id: String,
        bytes: u64,
        chunk_bytes: u32,
        file_bytes: u64,
    },
    DirectoryDeleted {
        id: String,
        path: String,
        version: FileVersion,
    },
    UploadReady {
        id: String,
        bytes: u64,
        chunk_bytes: u32,
    },
    UploadProgress {
        id: String,
        next_offset: u64,
    },
    Uploaded {
        id: String,
        path: String,
        version: FileVersion,
    },
    DownloadReady {
        id: String,
        bytes: u64,
        chunk_bytes: u32,
    },
    DownloadChunk {
        id: String,
        offset: u64,
        next_offset: u64,
        bytes: u64,
        base64: String,
        version: Option<FileVersion>,
    },
    TransferCancelled {
        id: String,
    },
}

struct Upload {
    // Temp paths use /proc/self/fd/<parent>. Drop the temp before its parent fd.
    temporary: tempfile::NamedTempFile,
    _staging: tempfile::TempDir,
    _staging_pin: File,
    parent: File,
    folder: SelectedFolder,
    name: String,
    path: String,
    bytes: u64,
    offset: u64,
    digest: Sha256,
}
struct Download {
    input: File,
    parent: File,
    source: SelectedEntry,
    expected: Option<FileVersion>,
    snapshot: Option<Vec<u8>>,
    reported_bytes: u64,
    bytes: u64,
    offset: u64,
    digest: Sha256,
}
struct DirectoryUpload {
    decoder: DirectoryDecoder,
    _staging: tempfile::TempDir,
    staging_pin: File,
    parent: File,
    folder: SelectedFolder,
    name: String,
    path: String,
    bytes: u64,
    offset: u64,
    digest: Sha256,
}
struct DirectoryDownload {
    encoder: DirectoryEncoder,
    source: SelectedEntry,
    offset: u64,
    digest: Sha256,
}
struct DirectoryReceipt {
    encoder: DirectoryEncoder,
    source: SelectedEntry,
    version: FileVersion,
}
enum Active {
    DirectoryUpload(DirectoryUpload),
    DirectoryDownload(DirectoryDownload),
    DirectoryReceipt(DirectoryReceipt),
    Upload(Upload),
    Download(Download),
}
#[derive(Default)]
pub(super) struct Transfers {
    active: Option<(String, Active, Instant)>,
}

fn version(bytes: u64, digest: Sha256) -> FileVersion {
    FileVersion {
        bytes: bytes as u32,
        sha256: format!("{:x}", digest.finalize()),
    }
}
fn folder(root: &File, selected: &SelectedFolder) -> Result<File, String> {
    let parent = directory_at(root, &selected.path)?;
    if managed::folder_stamp(&parent.metadata().map_err(|error| error.to_string())?)
        != selected.stamp
    {
        return Err("SSH folder changed. Refresh the folder.".into());
    }
    Ok(parent)
}
fn check_source(download: &Download) -> Result<(), String> {
    let metadata = download
        .input
        .metadata()
        .map_err(|error| error.to_string())?;
    let name = download.source.path.rsplit('/').next().unwrap();
    let selected = fs::symlink_metadata(descriptor_path(&download.parent).join(name))
        .map_err(|error| error.to_string())?;
    if !metadata.is_file()
        || metadata.len() != download.reported_bytes
        || !selected.is_file()
        || managed::entry_stamp(&metadata) != download.source.stamp
        || managed::entry_stamp(&selected) != download.source.stamp
    {
        return Err(
            "SSH file changed since preview or selection. Refresh and select it again.".into(),
        );
    }
    Ok(())
}

pub(super) fn zero_length_snapshot(input: &mut impl Read) -> Result<Option<Vec<u8>>, String> {
    let mut first = [0_u8; 1];
    match input.read_exact(&mut first) {
        Ok(()) => {}
        Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => return Ok(None),
        Err(error) => return Err(format!("Could not read SSH file: {error}")),
    }
    let mut snapshot = Vec::from(first);
    // The peek already consumed one byte. Read at most the legacy cap again
    // so one excess byte reliably distinguishes oversized virtual files.
    input
        .take(MAX_FILE_TRANSFER_BYTES as u64)
        .read_to_end(&mut snapshot)
        .map_err(|error| format!("Could not read SSH file: {error}"))?;
    if snapshot.len() > MAX_FILE_TRANSFER_BYTES {
        return Err("Virtual SSH file exceeds the 1 MiB snapshot limit.".into());
    }
    Ok(Some(snapshot))
}

impl Transfers {
    pub(super) fn is_active(&self) -> bool {
        self.active.is_some()
    }

    pub(super) fn execute(
        &mut self,
        root: &File,
        command: TransferCommand,
    ) -> Result<TransferReply, String> {
        let started = Instant::now();
        if !matches!(command, TransferCommand::CancelTransfer { .. })
            && self
                .active
                .as_ref()
                .is_some_and(|(_, _, deadline)| started >= *deadline)
        {
            self.active = None;
            if !matches!(
                command,
                TransferCommand::BeginUpload { .. }
                    | TransferCommand::BeginDownload { .. }
                    | TransferCommand::BeginDirectoryUpload { .. }
                    | TransferCommand::BeginDirectoryDownload { .. }
            ) {
                return Err(TRANSFER_EXPIRED.into());
            }
        }
        match command {
            TransferCommand::BeginDirectoryUpload {
                folder: selected,
                name,
                bytes,
            } => {
                if self.is_active() {
                    return Err("Finish or cancel the active SSH transfer first.".into());
                }
                if bytes > directory::MAX_DIRECTORY_BYTES {
                    return Err("Directory bundle exceeds 544 MiB.".into());
                }
                let path = child_path(&selected.path, &name)?;
                let parent = folder(root, &selected)?;
                match fs::symlink_metadata(descriptor_path(&parent).join(&name)) {
                    Ok(_) => {
                        return Err(
                            "Could not create new SSH directory: destination already exists."
                                .into(),
                        )
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => return Err(error.to_string()),
                }
                let (staging, staging_pin) = private_staging(&parent, ".aether-directory-upload-")
                    .map_err(|error| error.to_string())?;
                use std::os::unix::fs::DirBuilderExt;
                fs::DirBuilder::new()
                    .mode(0o700)
                    .create(descriptor_path(&staging_pin).join("entry"))
                    .map_err(|error| error.to_string())?;
                let tree = OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
                    .open(descriptor_path(&staging_pin).join("entry"))
                    .map_err(|error| error.to_string())?;
                let expires = started + TRANSFER_BUDGET;
                let decoder = DirectoryDecoder::new(&tree, bytes, expires)?;
                let id = crate::semantic::session_id()?;
                self.active = Some((
                    id.clone(),
                    Active::DirectoryUpload(DirectoryUpload {
                        decoder,
                        _staging: staging,
                        staging_pin,
                        parent,
                        folder: selected,
                        name,
                        path,
                        bytes,
                        offset: 0,
                        digest: Sha256::new(),
                    }),
                    expires,
                ));
                Ok(TransferReply::UploadReady {
                    id,
                    bytes,
                    chunk_bytes: STREAM_CHUNK_BYTES as u32,
                })
            }
            TransferCommand::BeginDirectoryDownload { source } => {
                if self.is_active() {
                    return Err("Finish or cancel the active SSH transfer first.".into());
                }
                let (_parent, target) = parent_at(root, &source.path)?;
                let selected = OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
                    .open(target)
                    .map_err(|error| error.to_string())?;
                if managed::entry_stamp(&selected.metadata().map_err(|error| error.to_string())?)
                    != source.stamp
                {
                    return Err("Directory source changed. Refresh and select it again.".into());
                }
                let encoder =
                    DirectoryEncoder::from_directory(selected, started + TRANSFER_BUDGET)?;
                let bytes = encoder.total_bytes();
                let file_bytes = encoder.file_bytes();
                let id = crate::semantic::session_id()?;
                self.active = Some((
                    id.clone(),
                    Active::DirectoryDownload(DirectoryDownload {
                        encoder,
                        source,
                        offset: 0,
                        digest: Sha256::new(),
                    }),
                    started + TRANSFER_BUDGET,
                ));
                Ok(TransferReply::DirectoryDownloadReady {
                    id,
                    bytes,
                    chunk_bytes: STREAM_CHUNK_BYTES as u32,
                    file_bytes,
                })
            }
            TransferCommand::BeginUpload {
                folder: selected,
                name,
                bytes,
            } => {
                if self.is_active() {
                    return Err("Finish or cancel the active SSH transfer first.".into());
                }
                if bytes > MAX_STREAM_BYTES {
                    return Err("SSH transfer exceeds 512 MiB.".into());
                }
                let path = child_path(&selected.path, &name)?;
                let parent = folder(root, &selected)?;
                match fs::symlink_metadata(descriptor_path(&parent).join(&name)) {
                    Ok(_) => {
                        return Err(
                            "Could not create new SSH file: destination already exists.".into()
                        )
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                    Err(error) => return Err(format!("Could not create new SSH file: {error}")),
                }
                // A private directory prevents other directory writers from
                // substituting the staged filename before atomic publication.
                let (staging, staging_pin) = private_staging(&parent, ".aether-upload-")
                    .map_err(|error| format!("Could not stage SSH upload: {error}"))?;
                let temporary = tempfile::NamedTempFile::new_in(descriptor_path(&staging_pin))
                    .map_err(|error| error.to_string())?;
                let id = crate::semantic::session_id()?;
                let deadline = started + TRANSFER_BUDGET;
                check_deadline(deadline)?;
                self.active = Some((
                    id.clone(),
                    Active::Upload(Upload {
                        temporary,
                        _staging: staging,
                        _staging_pin: staging_pin,
                        parent,
                        folder: selected,
                        name,
                        path,
                        bytes,
                        offset: 0,
                        digest: Sha256::new(),
                    }),
                    deadline,
                ));
                Ok(TransferReply::UploadReady {
                    id,
                    bytes,
                    chunk_bytes: STREAM_CHUNK_BYTES as u32,
                })
            }
            TransferCommand::BeginDownload {
                mut source,
                expected,
            } => {
                if self.is_active() {
                    return Err("Finish or cancel the active SSH transfer first.".into());
                }
                let (parent, target) = parent_at(root, &source.path)?;
                let mut input = OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC)
                    .open(&target)
                    .map_err(|error| error.to_string())?;
                let metadata = input.metadata().map_err(|error| error.to_string())?;
                if !metadata.is_file()
                    || (expected.is_none() && managed::entry_stamp(&metadata) != source.stamp)
                {
                    return Err(
                        "SSH file changed since preview or selection. Refresh and select it again."
                            .into(),
                    );
                }
                let reported_bytes = metadata.len();
                let snapshot = if reported_bytes == 0 {
                    zero_length_snapshot(&mut input)?
                } else {
                    None
                };
                let bytes = snapshot
                    .as_ref()
                    .map_or(reported_bytes, |bytes| bytes.len() as u64);
                if bytes > MAX_STREAM_BYTES {
                    return Err("SSH transfer exceeds 512 MiB.".into());
                }
                if expected.as_ref().is_some_and(|expected| {
                    expected.bytes as u64 != bytes || !managed::valid_stamp(&expected.sha256)
                }) {
                    return Err("SSH file changed since preview.".into());
                }
                // A newly requested preview proves content independently of an
                // older folder listing. Pin the current descriptor identity and
                // verify the supplied exact bytes/digest before completing.
                source.stamp = managed::entry_stamp(&metadata);
                let id = crate::semantic::session_id()?;
                let deadline = started + TRANSFER_BUDGET;
                check_deadline(deadline)?;
                self.active = Some((
                    id.clone(),
                    Active::Download(Download {
                        input,
                        parent,
                        source,
                        expected,
                        snapshot,
                        reported_bytes,
                        bytes,
                        offset: 0,
                        digest: Sha256::new(),
                    }),
                    deadline,
                ));
                Ok(TransferReply::DownloadReady {
                    id,
                    bytes,
                    chunk_bytes: STREAM_CHUNK_BYTES as u32,
                })
            }
            TransferCommand::CancelTransfer { id } => {
                if self
                    .active
                    .as_ref()
                    .is_none_or(|(active, _, _)| *active != id)
                {
                    return Err("SSH transfer is no longer active.".into());
                }
                self.active = None;
                Ok(TransferReply::TransferCancelled { id })
            }
            command => self.advance(root, command),
        }
    }

    fn advance(&mut self, root: &File, command: TransferCommand) -> Result<TransferReply, String> {
        let id = match &command {
            TransferCommand::UploadChunk { id, .. }
            | TransferCommand::FinishUpload { id, .. }
            | TransferCommand::DownloadChunk { id, .. }
            | TransferCommand::DeleteTransferredDirectory { id, .. } => id,
            _ => unreachable!(),
        };
        if self
            .active
            .as_ref()
            .is_none_or(|(active, _, _)| active != id)
        {
            return Err("SSH transfer is no longer active.".into());
        }
        // On any rejected operation for this transfer, owned staging is dropped.
        let (id, active, deadline) = self.active.take().unwrap();
        match (active, command) {
            (
                Active::DirectoryUpload(mut upload),
                TransferCommand::UploadChunk { offset, base64, .. },
            ) => {
                if offset != upload.offset {
                    return Err("Directory upload chunk offset changed.".into());
                }
                let bytes = decode_transfer(&base64, STREAM_CHUNK_BYTES)?;
                if bytes.is_empty() || bytes.len() as u64 > upload.bytes - upload.offset {
                    return Err("Directory upload chunk exceeds its declared size.".into());
                }
                upload.decoder.feed(&bytes)?;
                upload.digest.update(&bytes);
                upload.offset += bytes.len() as u64;
                let next_offset = upload.offset;
                self.active = Some((id.clone(), Active::DirectoryUpload(upload), deadline));
                Ok(TransferReply::UploadProgress { id, next_offset })
            }
            (Active::DirectoryUpload(mut upload), TransferCommand::FinishUpload { sha256, .. }) => {
                if upload.offset != upload.bytes {
                    return Err("Directory upload is incomplete.".into());
                }
                let version = version(upload.bytes, upload.digest);
                if !managed::valid_stamp(&sha256) || version.sha256 != sha256 {
                    return Err("Directory upload digest mismatch.".into());
                }
                if upload.decoder.finish()?.version != version {
                    return Err("Directory archive verification failed.".into());
                }
                let current = folder(root, &upload.folder)?;
                if managed::folder_stamp(&current.metadata().map_err(|error| error.to_string())?)
                    != managed::folder_stamp(
                        &upload
                            .parent
                            .metadata()
                            .map_err(|error| error.to_string())?,
                    )
                {
                    return Err("Directory destination changed.".into());
                }
                check_deadline(deadline)?;
                directory::publish(&upload.staging_pin, "entry", &upload.parent, &upload.name)?;
                upload.decoder.preserve_permissions();
                Ok(TransferReply::Uploaded {
                    id,
                    path: upload.path,
                    version,
                })
            }
            (
                Active::DirectoryDownload(mut download),
                TransferCommand::DownloadChunk { offset, .. },
            ) => {
                if offset != download.offset {
                    return Err("Directory download chunk offset changed.".into());
                }
                let bytes = download.encoder.read_chunk(STREAM_CHUNK_BYTES)?;
                let total = download.encoder.total_bytes();
                let next_offset = offset + bytes.len() as u64;
                if next_offset > total || bytes.is_empty() && next_offset != total {
                    return Err("Directory download did not make bounded progress.".into());
                }
                download.offset = next_offset;
                download.digest.update(&bytes);
                let finished = next_offset == total;
                let version = if finished {
                    download.encoder.verify()?;
                    let (_parent, path) = parent_at(root, &download.source.path)?;
                    let current = fs::symlink_metadata(path).map_err(|error| error.to_string())?;
                    if !current.is_dir() || managed::entry_stamp(&current) != download.source.stamp
                    {
                        return Err("Directory source changed during download.".into());
                    }
                    Some(version(total, download.digest.clone()))
                } else {
                    None
                };
                if let Some(version) = &version {
                    self.active = Some((
                        id.clone(),
                        Active::DirectoryReceipt(DirectoryReceipt {
                            encoder: download.encoder,
                            source: download.source,
                            version: version.clone(),
                        }),
                        deadline,
                    ));
                } else {
                    self.active = Some((id.clone(), Active::DirectoryDownload(download), deadline));
                }
                Ok(TransferReply::DownloadChunk {
                    id,
                    offset,
                    next_offset,
                    bytes: total,
                    base64: STANDARD.encode(bytes),
                    version,
                })
            }
            (
                Active::DirectoryReceipt(receipt),
                TransferCommand::DeleteTransferredDirectory { sha256, .. },
            ) => {
                if sha256 != receipt.version.sha256 {
                    return Err("Directory cut digest does not match the completed copy.".into());
                }
                retire_directory(root, &receipt, deadline)?;
                Ok(TransferReply::DirectoryDeleted {
                    id,
                    path: receipt.source.path,
                    version: receipt.version,
                })
            }
            (Active::Upload(mut upload), TransferCommand::UploadChunk { offset, base64, .. }) => {
                if offset != upload.offset {
                    return Err("SSH upload chunk offset changed.".into());
                }
                let bytes = decode_transfer(&base64, STREAM_CHUNK_BYTES)?;
                if bytes.is_empty() || bytes.len() as u64 > upload.bytes - upload.offset {
                    return Err("SSH upload chunk size exceeds the declared transfer.".into());
                }
                upload
                    .temporary
                    .write_all(&bytes)
                    .map_err(|error| error.to_string())?;
                check_deadline(deadline)?;
                upload.digest.update(&bytes);
                upload.offset += bytes.len() as u64;
                let next_offset = upload.offset;
                self.active = Some((id.clone(), Active::Upload(upload), deadline));
                Ok(TransferReply::UploadProgress { id, next_offset })
            }
            (Active::Upload(upload), TransferCommand::FinishUpload { sha256, .. }) => {
                if upload.offset != upload.bytes {
                    return Err("SSH upload is incomplete.".into());
                }
                let version = version(upload.bytes, upload.digest);
                if !managed::valid_stamp(&sha256) || sha256 != version.sha256 {
                    return Err("SSH upload digest did not match the selected local file.".into());
                }
                // Re-resolve the original project path before publication, keeping
                // the stage's original parent descriptor alive through cleanup.
                let current = folder(root, &upload.folder)?;
                if managed::folder_stamp(&current.metadata().map_err(|error| error.to_string())?)
                    != managed::folder_stamp(
                        &upload
                            .parent
                            .metadata()
                            .map_err(|error| error.to_string())?,
                    )
                {
                    return Err("SSH destination folder changed.".into());
                }
                upload
                    .temporary
                    .as_file()
                    .sync_all()
                    .map_err(|error| error.to_string())?;
                check_deadline(deadline)?;
                upload
                    .temporary
                    .persist_noclobber(descriptor_path(&upload.parent).join(&upload.name))
                    .map_err(|error| format!("Could not create new SSH file: {}", error.error))?;
                Ok(TransferReply::Uploaded {
                    id,
                    path: upload.path,
                    version,
                })
            }
            (Active::Download(mut download), TransferCommand::DownloadChunk { offset, .. }) => {
                if offset != download.offset {
                    return Err("SSH download chunk offset changed.".into());
                }
                check_source(&download)?;
                let length = (download.bytes - offset).min(STREAM_CHUNK_BYTES as u64) as usize;
                let mut bytes = vec![0; length];
                if let Some(snapshot) = &download.snapshot {
                    bytes.copy_from_slice(&snapshot[offset as usize..offset as usize + length]);
                } else {
                    download
                        .input
                        .read_exact(&mut bytes)
                        .map_err(|error| format!("SSH file changed during download: {error}"))?;
                }
                download.digest.update(&bytes);
                download.offset += bytes.len() as u64;
                let next_offset = download.offset;
                let total = download.bytes;
                let finished = next_offset == total;
                let version = if finished {
                    check_source(&download)?;
                    let (_parent, current_path) = parent_at(root, &download.source.path)?;
                    let current =
                        fs::symlink_metadata(current_path).map_err(|error| error.to_string())?;
                    if !current.is_file() || managed::entry_stamp(&current) != download.source.stamp
                    {
                        return Err("SSH file changed since preview or selection. Refresh and select it again.".into());
                    }
                    let version = version(total, download.digest.clone());
                    if download
                        .expected
                        .as_ref()
                        .is_some_and(|expected| expected != &version)
                    {
                        return Err("SSH file changed since preview.".into());
                    }
                    Some(version)
                } else {
                    None
                };
                check_deadline(deadline)?;
                if !finished {
                    self.active = Some((id.clone(), Active::Download(download), deadline));
                }
                Ok(TransferReply::DownloadChunk {
                    id,
                    offset,
                    next_offset,
                    bytes: total,
                    base64: STANDARD.encode(bytes),
                    version,
                })
            }
            _ => Err("SSH transfer operation does not match the active direction.".into()),
        }
    }
}

fn retire_directory(
    root: &File,
    receipt: &DirectoryReceipt,
    expires: Instant,
) -> Result<(), String> {
    check_deadline(expires)?;
    receipt.encoder.verify()?;
    let (parent_path, name) = receipt
        .source
        .path
        .rsplit_once('/')
        .unwrap_or(("", receipt.source.path.as_str()));
    let parent = directory_at(root, parent_path)?;
    let (temporary, staging) =
        private_staging(&parent, ".aether-directory-cut-").map_err(|error| error.to_string())?;
    let stage_name = temporary
        .path()
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or("Invalid private directory stage.")?;
    let stage_path = child_path(parent_path, stage_name)?;
    let stage_folder = SelectedFolder {
        path: stage_path.clone(),
        stamp: managed::folder_stamp(&staging.metadata().map_err(|error| error.to_string())?),
    };
    managed::change(
        root,
        super::ManageEntry::MoveEntry {
            source: receipt.source.clone(),
            folder: stage_folder,
            name: "entry".into(),
        },
    )
    .map_err(|failure| failure.message)?;
    let entry_path = child_path(&stage_path, "entry")?;
    let verify: Result<(), String> = (|| {
        receipt.encoder.verify_after_root_move()?;
        let selected = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(descriptor_path(&staging).join("entry"))
            .map_err(|error| error.to_string())?;
        let mut fresh = DirectoryEncoder::from_directory(selected, expires)?;
        let mut digest = Sha256::new();
        let mut bytes = 0;
        loop {
            let chunk = fresh.read_chunk(STREAM_CHUNK_BYTES)?;
            if chunk.is_empty() {
                break;
            }
            digest.update(&chunk);
            bytes += chunk.len() as u64;
        }
        fresh.verify()?;
        if version(bytes, digest) != receipt.version {
            return Err("Directory source changed after copying. The source was preserved.".into());
        }
        receipt.encoder.verify_after_root_move()?;
        check_deadline(expires)?;
        let stamp = managed::entry_stamp(
            &fs::symlink_metadata(descriptor_path(&staging).join("entry"))
                .map_err(|error| error.to_string())?,
        );
        managed::change(
            root,
            super::ManageEntry::DeleteEntry {
                source: SelectedEntry {
                    path: entry_path.clone(),
                    stamp,
                },
            },
        )
        .map_err(|failure| failure.message)?;
        Ok(())
    })();
    if let Err(error) = verify {
        let restored = (|| {
            let stamp = managed::entry_stamp(
                &fs::symlink_metadata(descriptor_path(&staging).join("entry"))
                    .map_err(|error| error.to_string())?,
            );
            let folder = SelectedFolder {
                path: parent_path.into(),
                stamp: managed::folder_stamp(
                    &parent.metadata().map_err(|error| error.to_string())?,
                ),
            };
            managed::change(
                root,
                super::ManageEntry::MoveEntry {
                    source: SelectedEntry {
                        path: entry_path.clone(),
                        stamp,
                    },
                    folder,
                    name: name.into(),
                },
            )
            .map_err(|failure| failure.message)?;
            Ok::<(), String>(())
        })();
        if restored.is_err() {
            let _ = temporary.keep();
            return Err(format!(
                "{error}. Source recovery directory remains at {entry_path}."
            ));
        }
        return Err(format!(
            "{error}. Source restored; refresh the folder before retrying."
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote_files::{
        managed::{Request as FilesRequest, Response as FilesResponse},
        serve,
    };
    use crate::terminal_transport::{read_record, write_record, Reply, Request, VERSION};
    use std::io::Cursor;

    fn selected_folder(root: &File, path: &str) -> SelectedFolder {
        let directory = directory_at(root, path).unwrap();
        SelectedFolder {
            path: path.into(),
            stamp: managed::folder_stamp(&directory.metadata().unwrap()),
        }
    }
    fn selected_file(root: &File, path: &str) -> SelectedEntry {
        let (_parent, target) = parent_at(root, path).unwrap();
        SelectedEntry {
            path: path.into(),
            stamp: managed::entry_stamp(&fs::symlink_metadata(target).unwrap()),
        }
    }
    fn begin_upload(transfers: &mut Transfers, root: &File, name: &str, bytes: u64) -> String {
        let reply = transfers
            .execute(
                root,
                TransferCommand::BeginUpload {
                    folder: selected_folder(root, ""),
                    name: name.into(),
                    bytes,
                },
            )
            .unwrap();
        let TransferReply::UploadReady {
            id, chunk_bytes, ..
        } = reply
        else {
            panic!("upload readiness missing")
        };
        assert_eq!(chunk_bytes as usize, STREAM_CHUNK_BYTES);
        id
    }
    fn entries(path: &std::path::Path) -> Vec<String> {
        fs::read_dir(path)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect()
    }

    fn export_tree(
        transfers: &mut Transfers,
        root: &File,
        path: &str,
    ) -> (String, FileVersion, Vec<u8>) {
        let reply = transfers
            .execute(
                root,
                TransferCommand::BeginDirectoryDownload {
                    source: selected_file(root, path),
                },
            )
            .unwrap();
        let TransferReply::DirectoryDownloadReady {
            id,
            bytes,
            file_bytes,
            ..
        } = reply
        else {
            panic!()
        };
        assert!(file_bytes <= directory::MAX_DIRECTORY_FILE_BYTES);
        let mut received = Vec::new();
        loop {
            let reply = transfers
                .execute(
                    root,
                    TransferCommand::DownloadChunk {
                        id: id.clone(),
                        offset: received.len() as u64,
                    },
                )
                .unwrap();
            let TransferReply::DownloadChunk {
                base64,
                version: done,
                ..
            } = reply
            else {
                panic!()
            };
            received.extend(STANDARD.decode(base64).unwrap());
            if let Some(version) = done {
                assert_eq!(received.len() as u64, bytes);
                return (id, version, received);
            }
        }
    }
    fn import_tree(
        transfers: &mut Transfers,
        root: &File,
        name: &str,
        bytes: &[u8],
        version: &FileVersion,
    ) -> Result<TransferReply, String> {
        let TransferReply::UploadReady { id, .. } = transfers.execute(
            root,
            TransferCommand::BeginDirectoryUpload {
                folder: selected_folder(root, ""),
                name: name.into(),
                bytes: bytes.len() as u64,
            },
        )?
        else {
            panic!()
        };
        let mut offset = 0;
        for chunk in bytes.chunks(STREAM_CHUNK_BYTES) {
            transfers.execute(
                root,
                TransferCommand::UploadChunk {
                    id: id.clone(),
                    offset,
                    base64: STANDARD.encode(chunk),
                },
            )?;
            offset += chunk.len() as u64;
        }
        transfers.execute(
            root,
            TransferCommand::FinishUpload {
                id,
                sha256: version.sha256.clone(),
            },
        )
    }
    #[test]
    fn directory_stream_roundtrip_retains_receipt_and_cuts_only_verified_source() {
        let fixture = tempfile::tempdir().unwrap();
        let root = File::open(fixture.path()).unwrap();
        fs::create_dir_all(fixture.path().join("source/nested/empty")).unwrap();
        fs::write(fixture.path().join("source/nested/data"), b"original").unwrap();
        let mut source = Transfers::default();
        let mut destination = Transfers::default();
        let (id, version, bytes) = export_tree(&mut source, &root, "source");
        assert!(source.is_active());
        import_tree(&mut destination, &root, "copy", &bytes, &version).unwrap();
        assert_eq!(
            fs::read(fixture.path().join("copy/nested/data")).unwrap(),
            b"original"
        );
        assert!(fixture.path().join("copy/nested/empty").is_dir());
        source
            .execute(&root, TransferCommand::CancelTransfer { id })
            .unwrap();
        assert!(fixture.path().join("source").exists());
        let (id, version, bytes) = export_tree(&mut source, &root, "source");
        import_tree(&mut destination, &root, "moved", &bytes, &version).unwrap();
        let reply = source
            .execute(
                &root,
                TransferCommand::DeleteTransferredDirectory {
                    id,
                    sha256: version.sha256.clone(),
                },
            )
            .unwrap();
        assert!(
            matches!(reply,TransferReply::DirectoryDeleted {path,version:deleted,..} if path=="source"&&deleted==version)
        );
        assert!(!fixture.path().join("source").exists());
        fs::create_dir_all(fixture.path().join("late/nested")).unwrap();
        fs::write(fixture.path().join("late/nested/data"), b"old").unwrap();
        let (id, version, bytes) = export_tree(&mut source, &root, "late");
        import_tree(&mut destination, &root, "late-copy", &bytes, &version).unwrap();
        fs::write(fixture.path().join("late/nested/data"), b"new").unwrap();
        assert!(source
            .execute(
                &root,
                TransferCommand::DeleteTransferredDirectory {
                    id,
                    sha256: version.sha256
                }
            )
            .is_err());
        assert_eq!(
            fs::read(fixture.path().join("late/nested/data")).unwrap(),
            b"new"
        );
        assert_eq!(
            fs::read(fixture.path().join("late-copy/nested/data")).unwrap(),
            b"old"
        );
    }
    #[test]
    fn cancelled_bad_digest_and_nonoverwriting_directory_uploads_remove_staging() {
        let fixture = tempfile::tempdir().unwrap();
        let root = File::open(fixture.path()).unwrap();
        fs::create_dir(fixture.path().join("source")).unwrap();
        fs::write(
            fixture.path().join("source/data"),
            vec![3; STREAM_CHUNK_BYTES * 2],
        )
        .unwrap();
        let mut source = Transfers::default();
        let (_, version, bytes) = export_tree(&mut source, &root, "source");
        let mut target = Transfers::default();
        let TransferReply::UploadReady { id, .. } = target
            .execute(
                &root,
                TransferCommand::BeginDirectoryUpload {
                    folder: selected_folder(&root, ""),
                    name: "cancel".into(),
                    bytes: bytes.len() as u64,
                },
            )
            .unwrap()
        else {
            panic!()
        };
        target
            .execute(
                &root,
                TransferCommand::UploadChunk {
                    id: id.clone(),
                    offset: 0,
                    base64: STANDARD.encode(&bytes[..STREAM_CHUNK_BYTES]),
                },
            )
            .unwrap();
        target
            .execute(&root, TransferCommand::CancelTransfer { id })
            .unwrap();
        assert!(!fixture.path().join("cancel").exists());
        assert_eq!(entries(fixture.path()), vec!["source"]);
        let wrong = FileVersion {
            bytes: version.bytes,
            sha256: "0".repeat(64),
        };
        assert!(import_tree(&mut target, &root, "bad-digest", &bytes, &wrong).is_err());
        assert_eq!(entries(fixture.path()), vec!["source"]);
        let TransferReply::UploadReady { id, .. } = target
            .execute(
                &root,
                TransferCommand::BeginDirectoryUpload {
                    folder: selected_folder(&root, ""),
                    name: "collision".into(),
                    bytes: bytes.len() as u64,
                },
            )
            .unwrap()
        else {
            panic!()
        };
        let mut offset = 0;
        for chunk in bytes.chunks(STREAM_CHUNK_BYTES) {
            target
                .execute(
                    &root,
                    TransferCommand::UploadChunk {
                        id: id.clone(),
                        offset,
                        base64: STANDARD.encode(chunk),
                    },
                )
                .unwrap();
            offset += chunk.len() as u64;
        }
        fs::create_dir(fixture.path().join("collision")).unwrap();
        fs::write(fixture.path().join("collision/keep"), b"keep").unwrap();
        assert!(target
            .execute(
                &root,
                TransferCommand::FinishUpload {
                    id,
                    sha256: version.sha256
                }
            )
            .is_err());
        assert_eq!(
            fs::read(fixture.path().join("collision/keep")).unwrap(),
            b"keep"
        );
        assert_eq!(fs::read_dir(fixture.path()).unwrap().count(), 2);
    }
    #[test]
    fn multi_megabyte_upload_and_download_use_bounded_numbered_chunks_and_exact_digest() {
        let fixture = tempfile::tempdir().unwrap();
        let root = File::open(fixture.path()).unwrap();
        let mut transfers = Transfers::default();
        let total = 3 * 1024 * 1024 + 19;
        let id = begin_upload(&mut transfers, &root, "large.bin", total);
        let mut digest = Sha256::new();
        let mut offset = 0;
        while offset < total {
            let bytes = vec![
                (offset / STREAM_CHUNK_BYTES as u64 % 251) as u8;
                (total - offset).min(STREAM_CHUNK_BYTES as u64) as usize
            ];
            digest.update(&bytes);
            let reply = transfers
                .execute(
                    &root,
                    TransferCommand::UploadChunk {
                        id: id.clone(),
                        offset,
                        base64: STANDARD.encode(&bytes),
                    },
                )
                .unwrap();
            offset += bytes.len() as u64;
            assert!(
                matches!(reply, TransferReply::UploadProgress { next_offset, .. } if next_offset == offset)
            );
            assert!(!fixture.path().join("large.bin").exists());
        }
        let expected = version(total, digest);
        let reply = transfers
            .execute(
                &root,
                TransferCommand::FinishUpload {
                    id,
                    sha256: expected.sha256.clone(),
                },
            )
            .unwrap();
        assert!(matches!(reply, TransferReply::Uploaded { version, .. } if version == expected));
        assert_eq!(
            fs::metadata(fixture.path().join("large.bin"))
                .unwrap()
                .len(),
            total
        );
        let reply = transfers
            .execute(
                &root,
                TransferCommand::BeginDownload {
                    source: selected_file(&root, "large.bin"),
                    expected: Some(expected.clone()),
                },
            )
            .unwrap();
        let TransferReply::DownloadReady { id, bytes, .. } = reply else {
            panic!("download readiness missing")
        };
        assert_eq!(bytes, total);
        offset = 0;
        let mut received = Sha256::new();
        loop {
            let reply = transfers
                .execute(
                    &root,
                    TransferCommand::DownloadChunk {
                        id: id.clone(),
                        offset,
                    },
                )
                .unwrap();
            let TransferReply::DownloadChunk {
                offset: start,
                next_offset,
                bytes,
                base64,
                version: finished,
                ..
            } = reply
            else {
                panic!("download chunk missing")
            };
            let decoded = STANDARD.decode(base64).unwrap();
            assert!(decoded.len() <= STREAM_CHUNK_BYTES);
            assert_eq!(start, offset);
            assert_eq!(bytes, total);
            assert_eq!(next_offset - offset, decoded.len() as u64);
            received.update(decoded);
            offset = next_offset;
            if let Some(finished) = finished {
                assert_eq!(finished, expected);
                break;
            }
        }
        assert_eq!(version(offset, received), expected);
        assert!(!transfers.is_active());
        assert_eq!(entries(fixture.path()), vec!["large.bin"]);
    }

    #[test]
    fn rejected_offsets_sizes_and_digest_cancel_and_remove_staging() {
        let fixture = tempfile::tempdir().unwrap();
        let root = File::open(fixture.path()).unwrap();
        let mut transfers = Transfers::default();
        let id = begin_upload(&mut transfers, &root, "offset", 4);
        assert!(transfers
            .execute(
                &root,
                TransferCommand::UploadChunk {
                    id,
                    offset: 1,
                    base64: STANDARD.encode(b"x")
                }
            )
            .is_err());
        assert!(!transfers.is_active());
        assert!(entries(fixture.path()).is_empty());
        let id = begin_upload(&mut transfers, &root, "size", 4);
        assert!(transfers
            .execute(
                &root,
                TransferCommand::UploadChunk {
                    id,
                    offset: 0,
                    base64: STANDARD.encode(b"oversized")
                }
            )
            .is_err());
        assert!(!transfers.is_active());
        assert!(entries(fixture.path()).is_empty());
        let id = begin_upload(
            &mut transfers,
            &root,
            "chunk-limit",
            STREAM_CHUNK_BYTES as u64 + 1,
        );
        assert!(transfers
            .execute(
                &root,
                TransferCommand::UploadChunk {
                    id,
                    offset: 0,
                    base64: STANDARD.encode(vec![0; STREAM_CHUNK_BYTES + 1])
                }
            )
            .is_err());
        assert!(entries(fixture.path()).is_empty());
        let id = begin_upload(&mut transfers, &root, "digest", 0);
        assert!(transfers
            .execute(
                &root,
                TransferCommand::FinishUpload {
                    id,
                    sha256: "0".repeat(64)
                }
            )
            .is_err());
        assert!(entries(fixture.path()).is_empty());
        let id = begin_upload(&mut transfers, &root, "cancel", 4);
        transfers
            .execute(&root, TransferCommand::CancelTransfer { id })
            .unwrap();
        assert!(entries(fixture.path()).is_empty());
    }

    #[test]
    fn publication_never_replaces_and_parent_relocation_cleans_original_stage() {
        let fixture = tempfile::tempdir().unwrap();
        let root = File::open(fixture.path()).unwrap();
        let mut transfers = Transfers::default();
        let empty = version(0, Sha256::new());
        let id = begin_upload(&mut transfers, &root, "collision", 0);
        fs::write(fixture.path().join("collision"), b"preserve").unwrap();
        assert!(transfers
            .execute(
                &root,
                TransferCommand::FinishUpload {
                    id,
                    sha256: empty.sha256.clone()
                }
            )
            .is_err());
        assert_eq!(
            fs::read(fixture.path().join("collision")).unwrap(),
            b"preserve"
        );
        assert_eq!(entries(fixture.path()), vec!["collision"]);
        fs::create_dir(fixture.path().join("parent")).unwrap();
        let reply = transfers
            .execute(
                &root,
                TransferCommand::BeginUpload {
                    folder: selected_folder(&root, "parent"),
                    name: "file".into(),
                    bytes: 0,
                },
            )
            .unwrap();
        let TransferReply::UploadReady { id, .. } = reply else {
            panic!()
        };
        fs::rename(
            fixture.path().join("parent"),
            fixture.path().join("relocated"),
        )
        .unwrap();
        assert!(transfers
            .execute(
                &root,
                TransferCommand::FinishUpload {
                    id,
                    sha256: empty.sha256
                }
            )
            .is_err());
        assert!(entries(&fixture.path().join("relocated")).is_empty());
    }

    #[test]
    fn download_zero_bytes_hash_mismatch_and_source_change_are_checked() {
        let fixture = tempfile::tempdir().unwrap();
        let root = File::open(fixture.path()).unwrap();
        let mut transfers = Transfers::default();
        let empty_id = begin_upload(&mut transfers, &root, "empty", 0);
        transfers
            .execute(
                &root,
                TransferCommand::FinishUpload {
                    id: empty_id,
                    sha256: version(0, Sha256::new()).sha256,
                },
            )
            .unwrap();
        let TransferReply::DownloadReady { id, bytes: 0, .. } = transfers
            .execute(
                &root,
                TransferCommand::BeginDownload {
                    source: selected_file(&root, "empty"),
                    expected: None,
                },
            )
            .unwrap()
        else {
            panic!()
        };
        assert!(
            matches!(transfers.execute(&root, TransferCommand::DownloadChunk { id, offset: 0 }).unwrap(), TransferReply::DownloadChunk { version: Some(_), offset: 0, next_offset: 0, base64, .. } if base64.is_empty())
        );
        fs::write(fixture.path().join("changed"), b"abc").unwrap();
        let TransferReply::DownloadReady { id, .. } = transfers
            .execute(
                &root,
                TransferCommand::BeginDownload {
                    source: selected_file(&root, "changed"),
                    expected: Some(FileVersion {
                        bytes: 3,
                        sha256: "0".repeat(64),
                    }),
                },
            )
            .unwrap()
        else {
            panic!()
        };
        assert!(transfers
            .execute(&root, TransferCommand::DownloadChunk { id, offset: 0 })
            .unwrap_err()
            .contains("changed since preview"));
        assert!(!transfers.is_active());
        let TransferReply::DownloadReady { id, .. } = transfers
            .execute(
                &root,
                TransferCommand::BeginDownload {
                    source: selected_file(&root, "changed"),
                    expected: None,
                },
            )
            .unwrap()
        else {
            panic!()
        };
        fs::write(fixture.path().join("changed"), b"longer change").unwrap();
        assert!(transfers
            .execute(&root, TransferCommand::DownloadChunk { id, offset: 0 })
            .is_err());
        assert!(!transfers.is_active());
    }

    #[test]
    fn virtual_zero_length_regular_file_keeps_its_real_bounded_contents() {
        let root = File::open("/proc").unwrap();
        let source = selected_file(&root, "version");
        assert_eq!(fs::metadata("/proc/version").unwrap().len(), 0);
        let expected_bytes = fs::read("/proc/version").unwrap();
        assert!(!expected_bytes.is_empty());
        let expected = super::super::file_version(&expected_bytes);
        let mut transfers = Transfers::default();
        let reply = transfers
            .execute(
                &root,
                TransferCommand::BeginDownload {
                    source: source.clone(),
                    expected: Some(expected.clone()),
                },
            )
            .unwrap();
        let TransferReply::DownloadReady { id, bytes, .. } = reply else {
            panic!()
        };
        assert_eq!(bytes, expected_bytes.len() as u64);
        let reply = transfers
            .execute(&root, TransferCommand::DownloadChunk { id, offset: 0 })
            .unwrap();
        let TransferReply::DownloadChunk {
            base64,
            version: Some(version),
            ..
        } = reply
        else {
            panic!()
        };
        assert_eq!(STANDARD.decode(base64).unwrap(), expected_bytes);
        assert_eq!(version, expected);
        let wrong = FileVersion {
            bytes: expected.bytes,
            sha256: "0".repeat(64),
        };
        let TransferReply::DownloadReady { id, .. } = transfers
            .execute(
                &root,
                TransferCommand::BeginDownload {
                    source,
                    expected: Some(wrong),
                },
            )
            .unwrap()
        else {
            panic!()
        };
        assert!(transfers
            .execute(&root, TransferCommand::DownloadChunk { id, offset: 0 })
            .unwrap_err()
            .contains("changed since preview"));
    }

    #[test]
    fn zero_length_fallback_rejects_symlinks_fifos_and_devices() {
        let fixture = tempfile::tempdir().unwrap();
        let root = File::open(fixture.path()).unwrap();
        std::os::unix::fs::symlink("/proc/version", fixture.path().join("link")).unwrap();
        let fifo =
            std::ffi::CString::new(fixture.path().join("fifo").as_os_str().as_encoded_bytes())
                .unwrap();
        // SAFETY: fifo is a live NUL-terminated owned fixture pathname.
        assert_eq!(unsafe { libc::mkfifo(fifo.as_ptr(), 0o600) }, 0);
        let mut transfers = Transfers::default();
        for name in ["link", "fifo"] {
            assert!(transfers
                .execute(
                    &root,
                    TransferCommand::BeginDownload {
                        source: selected_file(&root, name),
                        expected: None
                    }
                )
                .is_err());
            assert!(!transfers.is_active());
        }
        let devices = File::open("/dev").unwrap();
        assert!(transfers
            .execute(
                &devices,
                TransferCommand::BeginDownload {
                    source: selected_file(&devices, "null"),
                    expected: None
                }
            )
            .is_err());
        assert!(!transfers.is_active());
    }

    #[test]
    fn virtual_snapshot_peek_keeps_empty_fast_path_and_exact_legacy_limit() {
        let mut empty = Cursor::new(Vec::<u8>::new());
        assert!(zero_length_snapshot(&mut empty).unwrap().is_none());
        let mut exact = Cursor::new(vec![7_u8; MAX_FILE_TRANSFER_BYTES]);
        assert_eq!(
            zero_length_snapshot(&mut exact).unwrap().unwrap().len(),
            MAX_FILE_TRANSFER_BYTES
        );
        let mut oversized = Cursor::new(vec![7_u8; MAX_FILE_TRANSFER_BYTES + 2]);
        assert!(zero_length_snapshot(&mut oversized).is_err());
        assert_eq!(oversized.position(), MAX_FILE_TRANSFER_BYTES as u64 + 1);
    }

    #[test]
    fn explicit_repreview_digest_supersedes_a_stale_listing_stamp() {
        let fixture = tempfile::tempdir().unwrap();
        let root = File::open(fixture.path()).unwrap();
        let mut transfers = Transfers::default();
        fs::write(fixture.path().join("preview"), b"old").unwrap();
        let listed = selected_file(&root, "preview");
        fs::write(fixture.path().join("preview"), b"new revision").unwrap();
        let old = super::super::file_version(b"old");
        assert!(transfers
            .execute(
                &root,
                TransferCommand::BeginDownload {
                    source: listed.clone(),
                    expected: Some(old)
                }
            )
            .unwrap_err()
            .contains("changed since preview"));
        let current = super::super::file_version(b"new revision");
        let TransferReply::DownloadReady { id, .. } = transfers
            .execute(
                &root,
                TransferCommand::BeginDownload {
                    source: listed,
                    expected: Some(current.clone()),
                },
            )
            .unwrap()
        else {
            panic!()
        };
        let reply = transfers
            .execute(&root, TransferCommand::DownloadChunk { id, offset: 0 })
            .unwrap();
        assert!(
            matches!(reply, TransferReply::DownloadChunk { version: Some(version), .. } if version == current)
        );
    }

    #[test]
    fn limits_and_stale_ids_do_not_replace_an_active_transfer() {
        let fixture = tempfile::tempdir().unwrap();
        let root = File::open(fixture.path()).unwrap();
        let mut transfers = Transfers::default();
        assert!(transfers
            .execute(
                &root,
                TransferCommand::BeginUpload {
                    folder: selected_folder(&root, ""),
                    name: "too-large".into(),
                    bytes: MAX_STREAM_BYTES + 1
                }
            )
            .is_err());
        let id = begin_upload(&mut transfers, &root, "first", 0);
        assert!(transfers
            .execute(
                &root,
                TransferCommand::BeginUpload {
                    folder: selected_folder(&root, ""),
                    name: "second".into(),
                    bytes: 0
                }
            )
            .is_err());
        assert!(transfers
            .execute(
                &root,
                TransferCommand::CancelTransfer { id: "stale".into() }
            )
            .is_err());
        assert!(transfers.is_active());
        transfers
            .execute(&root, TransferCommand::CancelTransfer { id })
            .unwrap();
        assert!(entries(fixture.path()).is_empty());
        let sparse = File::create(fixture.path().join("sparse")).unwrap();
        sparse.set_len(MAX_STREAM_BYTES + 1).unwrap();
        assert!(transfers
            .execute(
                &root,
                TransferCommand::BeginDownload {
                    source: selected_file(&root, "sparse"),
                    expected: None
                }
            )
            .is_err());
    }

    fn wire_upload_input(root: &std::path::Path) -> Vec<u8> {
        let file = File::open(root).unwrap();
        let mut input = Vec::new();
        write_record(
            &mut input,
            &Request {
                protocol: STREAM_VERSION,
                request: 1,
                host: None,
                command: FilesRequest::Base(crate::file_reference::FileCommand::Open {
                    root: root.to_str().unwrap().into(),
                }),
            },
            2_000_000,
        )
        .unwrap();
        write_record(
            &mut input,
            &Request {
                protocol: STREAM_VERSION,
                request: 2,
                host: None,
                command: FilesRequest::Stream(TransferCommand::BeginUpload {
                    folder: selected_folder(&file, ""),
                    name: "unpublished".into(),
                    bytes: 4,
                }),
            },
            2_000_000,
        )
        .unwrap();
        input
    }
    #[test]
    fn helper_eof_or_broken_reply_drops_active_upload_stage() {
        let fixture = tempfile::tempdir().unwrap();
        let input = wire_upload_input(fixture.path());
        let mut output = Vec::new();
        serve(Cursor::new(input.clone()), &mut output).unwrap();
        assert!(entries(fixture.path()).is_empty());
        let mut replies = Cursor::new(output);
        let first: Reply<FilesResponse> = read_record(&mut replies, 2_000_000).unwrap().unwrap();
        let FilesResponse::Managed(managed::ManagedReply::ManagedDirectory { page }) =
            first.result.unwrap()
        else {
            panic!()
        };
        assert!(page.directory_stream.is_none());
        assert_eq!(page.stream.unwrap().chunk_bytes, STREAM_CHUNK_BYTES as u32);
        let second: Reply<FilesResponse> = read_record(&mut replies, 2_000_000).unwrap().unwrap();
        assert!(matches!(
            second.result.unwrap(),
            FilesResponse::Stream(TransferReply::UploadReady { .. })
        ));
        struct FailSecondReply {
            completed: bool,
        }
        impl Write for FailSecondReply {
            fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
                if self.completed {
                    return Err(io::ErrorKind::BrokenPipe.into());
                }
                self.completed |= bytes.contains(&b'\n');
                Ok(bytes.len())
            }
            fn flush(&mut self) -> io::Result<()> {
                Ok(())
            }
        }
        assert!(serve(Cursor::new(input), FailSecondReply { completed: false }).is_err());
        assert!(entries(fixture.path()).is_empty());
    }

    #[test]
    fn overall_deadline_cleans_stage_and_does_not_reset_per_chunk() {
        let fixture = tempfile::tempdir().unwrap();
        let root = File::open(fixture.path()).unwrap();
        let mut transfers = Transfers::default();
        let id = begin_upload(&mut transfers, &root, "expired", 4);
        let deadline = transfers.active.as_ref().unwrap().2;
        transfers
            .execute(
                &root,
                TransferCommand::UploadChunk {
                    id: id.clone(),
                    offset: 0,
                    base64: STANDARD.encode(b"x"),
                },
            )
            .unwrap();
        assert_eq!(transfers.active.as_ref().unwrap().2, deadline);
        transfers.active.as_mut().unwrap().2 = Instant::now() - Duration::from_secs(1);
        assert!(transfers
            .execute(
                &root,
                TransferCommand::UploadChunk {
                    id,
                    offset: 1,
                    base64: STANDARD.encode(b"x")
                }
            )
            .unwrap_err()
            .contains("15-minute"));
        assert!(entries(fixture.path()).is_empty());
        let id = begin_upload(&mut transfers, &root, "next", 0);
        transfers.active.as_mut().unwrap().2 = Instant::now() - Duration::from_secs(1);
        assert!(matches!(
            transfers.execute(&root, TransferCommand::CancelTransfer { id }),
            Ok(TransferReply::TransferCancelled { .. })
        ));
        assert!(entries(fixture.path()).is_empty());
    }

    #[test]
    fn direct_helper_wire_rejects_offsets_and_sizes_and_cleans_before_reply() {
        use std::io::BufReader;
        use std::os::unix::net::UnixStream;
        for wrong_offset in [true, false] {
            let fixture = tempfile::tempdir().unwrap();
            let root = File::open(fixture.path()).unwrap();
            let (mut client, server) = UnixStream::pair().unwrap();
            let server_input = BufReader::new(server.try_clone().unwrap());
            let worker = std::thread::spawn(move || serve(server_input, server));
            let mut input = BufReader::new(client.try_clone().unwrap());
            {
                let mut exchange = |request, command| {
                    write_record(
                        &mut client,
                        &Request {
                            protocol: STREAM_VERSION,
                            request,
                            host: None,
                            command,
                        },
                        2_000_000,
                    )
                    .unwrap();
                    let reply: Reply<FilesResponse> =
                        read_record(&mut input, 2_000_000).unwrap().unwrap();
                    assert_eq!(reply.request, request);
                    reply.result
                };
                exchange(
                    1,
                    FilesRequest::Base(crate::file_reference::FileCommand::Open {
                        root: fixture.path().to_str().unwrap().into(),
                    }),
                )
                .unwrap();
                let FilesResponse::Stream(TransferReply::UploadReady { id, .. }) = exchange(
                    2,
                    FilesRequest::Stream(TransferCommand::BeginUpload {
                        folder: selected_folder(&root, ""),
                        name: "wire".into(),
                        bytes: STREAM_CHUNK_BYTES as u64 + 1,
                    }),
                )
                .unwrap() else {
                    panic!()
                };
                let bytes = vec![
                    1;
                    if wrong_offset {
                        1
                    } else {
                        STREAM_CHUNK_BYTES + 1
                    }
                ];
                assert!(exchange(
                    3,
                    FilesRequest::Stream(TransferCommand::UploadChunk {
                        id,
                        offset: if wrong_offset { 1 } else { 0 },
                        base64: STANDARD.encode(bytes)
                    })
                )
                .is_err());
                assert!(entries(fixture.path()).is_empty());
            }
            client.shutdown(std::net::Shutdown::Write).unwrap();
            worker.join().unwrap().unwrap();
        }
    }

    #[test]
    fn uploaded_stream_receipt_cannot_decode_as_legacy_upload() {
        let streamed = FilesResponse::Stream(TransferReply::Uploaded {
            id: "stream".into(),
            path: "file".into(),
            version: version(0, Sha256::new()),
        });
        let decoded: FilesResponse =
            serde_json::from_slice(&serde_json::to_vec(&streamed).unwrap()).unwrap();
        assert!(matches!(
            decoded,
            FilesResponse::Stream(TransferReply::Uploaded { .. })
        ));
        let legacy = FilesResponse::Base(crate::file_reference::FileReply::Uploaded {
            path: "file".into(),
            version: version(0, Sha256::new()),
        });
        let decoded: FilesResponse =
            serde_json::from_slice(&serde_json::to_vec(&legacy).unwrap()).unwrap();
        assert!(matches!(
            decoded,
            FilesResponse::Base(crate::file_reference::FileReply::Uploaded { .. })
        ));
    }

    #[test]
    fn v4_directory_capability_is_explicit_and_v3_directory_requests_are_rejected() {
        let fixture = tempfile::tempdir().unwrap();
        let mut input = Vec::new();
        write_record(
            &mut input,
            &Request {
                protocol: directory::DIRECTORY_STREAM_VERSION,
                request: 1,
                host: None,
                command: FilesRequest::Base(crate::file_reference::FileCommand::Open {
                    root: fixture.path().to_str().unwrap().into(),
                }),
            },
            2_000_000,
        )
        .unwrap();
        let mut output = Vec::new();
        serve(Cursor::new(input), &mut output).unwrap();
        let reply: Reply<FilesResponse> = read_record(&mut Cursor::new(output), 2_000_000)
            .unwrap()
            .unwrap();
        let FilesResponse::Managed(managed::ManagedReply::ManagedDirectory { page }) =
            reply.result.unwrap()
        else {
            panic!()
        };
        assert_eq!(page.stream.unwrap().version, STREAM_VERSION);
        let capability = page.directory_stream.unwrap();
        assert_eq!(capability.version, directory::DIRECTORY_STREAM_VERSION);
        assert_eq!(capability.max_bytes, directory::MAX_DIRECTORY_BYTES);
        assert_eq!(capability.max_file_bytes, MAX_STREAM_BYTES);
        let root = File::open(fixture.path()).unwrap();
        let mut input = Vec::new();
        // v3 directory requests fail before filesystem staging even though
        // the new server knows the enum.
        write_record(
            &mut input,
            &Request {
                protocol: STREAM_VERSION,
                request: 1,
                host: None,
                command: FilesRequest::Base(crate::file_reference::FileCommand::Open {
                    root: fixture.path().to_str().unwrap().into(),
                }),
            },
            2_000_000,
        )
        .unwrap();
        write_record(
            &mut input,
            &Request {
                protocol: STREAM_VERSION,
                request: 2,
                host: None,
                command: FilesRequest::Stream(TransferCommand::BeginDirectoryUpload {
                    folder: selected_folder(&root, ""),
                    name: "blocked".into(),
                    bytes: 0,
                }),
            },
            2_000_000,
        )
        .unwrap();
        let mut output = Vec::new();
        serve(Cursor::new(input), &mut output).unwrap();
        let mut output = Cursor::new(output);
        let _: Reply<FilesResponse> = read_record(&mut output, 2_000_000).unwrap().unwrap();
        let reply: Reply<FilesResponse> = read_record(&mut output, 2_000_000).unwrap().unwrap();
        assert!(reply.result.is_err());
        assert!(entries(fixture.path()).is_empty());
    }

    #[test]
    fn legacy_v2_directory_reply_omits_stream_capability() {
        let fixture = tempfile::tempdir().unwrap();
        let mut input = Vec::new();
        write_record(
            &mut input,
            &Request {
                protocol: managed::MANAGED_VERSION,
                request: 1,
                host: None,
                command: FilesRequest::Base(crate::file_reference::FileCommand::Open {
                    root: fixture.path().to_str().unwrap().into(),
                }),
            },
            2_000_000,
        )
        .unwrap();
        let mut output = Vec::new();
        serve(Cursor::new(input), &mut output).unwrap();
        let value: serde_json::Value = serde_json::from_slice(&output).unwrap();
        assert_eq!(value["protocol"], VERSION);
        assert!(value.to_string().contains("managed_directory"));
        assert!(!value.to_string().contains("stream"));
    }
}
