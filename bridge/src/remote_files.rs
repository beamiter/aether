//! Bounded file operations on a separate OpenSSH channel. The helper pins the
//! chosen directory for this connection. No operation consults a PTY or local preview.
use crate::{
    file_reference::*,
    terminal_transport::{read_record, ssh::Relay, write_record, Reply, Request, VERSION},
};
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions, ReadDir},
    io::{self, BufRead, Read, Write},
    iter::Peekable,
    os::{
        fd::AsRawFd,
        unix::fs::{MetadataExt, OpenOptionsExt, PermissionsExt},
    },
    path::{Path, PathBuf},
};

pub mod directory;
mod managed;
pub use directory::{
    DirectoryCapability, DIRECTORY_STREAM_VERSION, MAX_DIRECTORY_BYTES, MAX_DIRECTORY_FILE_BYTES,
};
pub mod transfer;
pub use managed::{
    valid_stamp, ChangeOutcome, ManageEntry, ManagedPage, SelectedEntry, SelectedFolder,
};
use managed::{ManagedReply, Request as FilesRequest, Response as FilesResponse};
pub use transfer::{
    StreamCapability, TransferCommand, TransferReply, MAX_STREAM_BYTES, STREAM_CHUNK_BYTES,
};

// Base64 file body plus bounded path, cursor and JSON framing. A full directory
// of escaped names also fits (Linux directory entries are at most 255 bytes).
const RECORD_LIMIT: usize = MAX_FILE_TRANSFER_BYTES.div_ceil(3) * 4 + 32 * 1024;

pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && !matches!(name, "." | "..")
        && !name.contains('/')
        && !name.chars().any(char::is_control)
}

pub fn child_path(directory: &str, name: &str) -> Result<String, String> {
    if !valid_name(name) {
        return Err("Choose a single file or directory name.".into());
    }
    let path = if directory.is_empty() {
        name.to_owned()
    } else {
        format!("{directory}/{name}")
    };
    validate_relative(&path)?;
    Ok(path)
}

fn validate_relative(path: &str) -> Result<(), String> {
    if path.len() > MAX_FILE_REFERENCE_PATH_BYTES
        || (!path.is_empty() && !path.split('/').all(valid_name))
    {
        return Err("Choose a path inside the selected SSH project.".into());
    }
    Ok(())
}

pub fn file_version(bytes: &[u8]) -> FileVersion {
    FileVersion {
        bytes: bytes.len() as u32,
        sha256: format!("{:x}", Sha256::digest(bytes)),
    }
}

pub fn encode_transfer(bytes: &[u8]) -> String {
    STANDARD.encode(bytes)
}

pub fn decode_transfer(encoded: &str, limit: usize) -> Result<Vec<u8>, String> {
    if encoded.len() <= limit.div_ceil(3) * 4 {
        let bytes = STANDARD
            .decode(encoded)
            .map_err(|_| "Invalid encoded file contents.")?;
        if bytes.len() <= limit {
            return Ok(bytes);
        }
    }
    Err("File exceeds the transfer limit.".into())
}

pub fn exchange(relay: &mut Relay, command: FileCommand) -> io::Result<Result<FileReply, String>> {
    relay.exchange(command, RECORD_LIMIT, RECORD_LIMIT)
}

pub fn open_project(relay: &mut Relay, root: String) -> io::Result<Result<ManagedPage, String>> {
    for version in [
        directory::DIRECTORY_STREAM_VERSION,
        transfer::STREAM_VERSION,
        managed::MANAGED_VERSION,
    ] {
        match relay.exchange_files(
            version,
            FilesRequest::Base(FileCommand::Open { root: root.clone() }),
            RECORD_LIMIT,
        )? {
            Err(error) if error == managed::UNSUPPORTED_VERSION => continue,
            result => return Ok(result.and_then(managed_page)),
        }
    }
    list_page(relay, false, FileCommand::Open { root })
}

pub fn list_page(
    relay: &mut Relay,
    extended: bool,
    command: FileCommand,
) -> io::Result<Result<ManagedPage, String>> {
    if extended {
        let retry = serde_json::to_vec(&command).map_err(io::Error::other)?;
        let mut command = command;
        for version in [
            directory::DIRECTORY_STREAM_VERSION,
            transfer::STREAM_VERSION,
        ] {
            match relay.exchange_files(version, FilesRequest::Base(command), RECORD_LIMIT)? {
                Err(error) if error == managed::UNSUPPORTED_VERSION => {
                    command = serde_json::from_slice(&retry).map_err(io::Error::other)?;
                }
                result => return Ok(result.and_then(managed_page)),
            }
        }
        return Ok(exchange_managed(relay, FilesRequest::Base(command))?.and_then(managed_page));
    }
    Ok(exchange(relay, command)?.and_then(|reply| match reply {
        FileReply::Directory { page } => Ok(page.into()),
        _ => Err("Expected an SSH directory.".into()),
    }))
}

fn managed_page(reply: FilesResponse) -> Result<ManagedPage, String> {
    match reply {
        FilesResponse::Managed(ManagedReply::ManagedDirectory { page }) => Ok(page),
        _ => Err("Expected a managed SSH directory.".into()),
    }
}

pub fn change(
    relay: &mut Relay,
    command: ManageEntry,
) -> io::Result<Result<ChangeOutcome, String>> {
    Ok(
        exchange_managed(relay, FilesRequest::Managed(command))?.and_then(|reply| match reply {
            FilesResponse::Managed(ManagedReply::Changed { change }) => {
                Ok(ChangeOutcome::Changed(change))
            }
            FilesResponse::Managed(ManagedReply::ChangeRejected { failure }) => {
                Ok(ChangeOutcome::Rejected(failure))
            }
            _ => Err("The SSH file change was not confirmed. Refresh the folder.".into()),
        }),
    )
}

pub fn transfer(
    relay: &mut Relay,
    command: TransferCommand,
) -> io::Result<Result<TransferReply, String>> {
    let protocol = if matches!(
        command,
        TransferCommand::BeginDirectoryUpload { .. }
            | TransferCommand::BeginDirectoryDownload { .. }
            | TransferCommand::DeleteTransferredDirectory { .. }
    ) {
        directory::DIRECTORY_STREAM_VERSION
    } else {
        transfer::STREAM_VERSION
    };
    Ok(relay
        .exchange_files(protocol, FilesRequest::Stream(command), RECORD_LIMIT)?
        .and_then(|reply| match reply {
            FilesResponse::Stream(reply) => Ok(reply),
            _ => Err("Unexpected SSH transfer reply.".into()),
        }))
}

fn exchange_managed(
    relay: &mut Relay,
    command: FilesRequest,
) -> io::Result<Result<FilesResponse, String>> {
    relay.exchange_files(managed::MANAGED_VERSION, command, RECORD_LIMIT)
}

fn descriptor_path(directory: &File) -> PathBuf {
    PathBuf::from(format!("/proc/self/fd/{}", directory.as_raw_fd()))
}

pub fn private_staging(parent: &File, prefix: &str) -> io::Result<(tempfile::TempDir, File)> {
    let directory = tempfile::Builder::new()
        .prefix(prefix)
        .permissions(fs::Permissions::from_mode(0o700))
        .tempdir_in(descriptor_path(parent))?;
    let pin = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(directory.path())?;
    let metadata = pin.metadata()?;
    // SAFETY: geteuid only reads this process's effective identity.
    if metadata.uid() != unsafe { libc::geteuid() } || metadata.mode() & 0o777 != 0o700 {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "SSH staging directory changed",
        ));
    }
    Ok((directory, pin))
}

fn directory_at(root: &File, path: &str) -> Result<File, String> {
    validate_relative(path)?;
    let mut directory = root.try_clone().map_err(|e| e.to_string())?;
    if !path.is_empty() {
        for name in path.split('/') {
            directory = OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
                .open(descriptor_path(&directory).join(name))
                .map_err(|e| format!("Could not open SSH directory: {e}"))?;
        }
    }
    Ok(directory)
}

pub(crate) fn pin_absolute_directory(root: &str) -> Result<File, String> {
    let relative = root
        .strip_prefix('/')
        .ok_or("Choose an absolute file project directory.")?;
    directory_at(
        &File::open("/").map_err(|error| error.to_string())?,
        relative,
    )
}

/// Shared directory identity used by native cwd observations and Files scopes.
pub fn local_folder_stamp(directory: &File) -> Result<String, String> {
    let metadata = directory.metadata().map_err(|error| error.to_string())?;
    if !metadata.is_dir() {
        return Err("Choose a real local directory.".into());
    }
    Ok(managed::folder_stamp(&metadata))
}

/// Pin the same local folder inode that the Files helper selected. Native
/// terminal launches keep this descriptor rather than trusting a later path.
pub fn pin_local_project_folder(root: &str, selected: &SelectedFolder) -> Result<File, String> {
    let relative = root
        .strip_prefix('/')
        .ok_or("Choose an absolute local project directory.")?;
    let project = directory_at(
        &File::open("/").map_err(|error| error.to_string())?,
        relative,
    )?;
    let directory = directory_at(&project, &selected.path)?;
    if managed::folder_stamp(&directory.metadata().map_err(|error| error.to_string())?)
        != selected.stamp
    {
        return Err(
            "The selected local folder changed. Refresh Files before opening a terminal.".into(),
        );
    }
    Ok(directory)
}

fn parent_at(root: &File, path: &str) -> Result<(File, PathBuf), String> {
    let (parent, name) = path.rsplit_once('/').unwrap_or(("", path));
    validate_relative(path)?;
    if !valid_name(name) {
        return Err("Choose a file or subdirectory of the SSH project.".into());
    }
    let directory = directory_at(root, parent)?;
    let target = descriptor_path(&directory).join(name);
    Ok((directory, target))
}

pub fn read_regular_file(path: &Path, limit: usize) -> Result<Vec<u8>, String> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(path)
        .map_err(|e| format!("Could not open file: {e}"))?;
    let metadata = file.metadata().map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() > limit as u64 {
        return Err("Select a regular file within the byte limit.".into());
    }
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() > limit {
        return Err("File exceeds the byte limit.".into());
    }
    Ok(bytes)
}

struct Listing {
    path: String,
    directory: File,
    entries: Peekable<ReadDir>,
    cursor: Option<String>,
}

impl Listing {
    fn open(root: &File, path: String) -> Result<Self, String> {
        let directory = directory_at(root, &path)?;
        let entries = fs::read_dir(descriptor_path(&directory))
            .map_err(|e| e.to_string())?
            .peekable();
        Ok(Self {
            path,
            directory,
            entries,
            cursor: None,
        })
    }

    fn page(&mut self) -> Result<FileReply, String> {
        let mut entries = Vec::new();
        for entry in self.entries.by_ref().take(MAX_DIRECTORY_ENTRIES) {
            let entry = entry.map_err(|e| e.to_string())?;
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if !valid_name(&name) {
                continue;
            }
            let kind = entry.file_type().map_err(|e| e.to_string())?;
            let kind = if kind.is_dir() {
                EntryKind::Directory
            } else if kind.is_file() {
                EntryKind::File
            } else {
                continue;
            };
            entries.push(DirectoryEntry { name, kind });
        }
        entries.sort_by(|a, b| {
            (a.kind == EntryKind::File, &a.name).cmp(&(b.kind == EntryKind::File, &b.name))
        });
        self.cursor = self
            .entries
            .peek()
            .map(|_| crate::semantic::session_id())
            .transpose()?;
        Ok(FileReply::Directory {
            page: DirectoryPage {
                path: self.path.clone(),
                entries,
                next: self.cursor.clone(),
            },
        })
    }
}

#[derive(Default)]
struct Project {
    root: Option<File>,
    pinned_open: Option<String>,
    listing: Option<Listing>,
    transfers: transfer::Transfers,
}

impl Project {
    fn list(&mut self, root: &File, path: String) -> Result<FileReply, String> {
        let mut listing = Listing::open(root, path)?;
        let result = listing.page()?;
        self.listing = Some(listing);
        Ok(result)
    }

    fn execute(&mut self, command: FileCommand) -> Result<FileReply, String> {
        if self.transfers.is_active() {
            return Err("Finish or cancel the active SSH transfer first.".into());
        }
        if let FileCommand::Open { root } = command {
            if let Some(expected) = self.pinned_open.as_ref() {
                if root != *expected {
                    return Err("The granted file project root changed.".into());
                }
                self.pinned_open = None;
                let directory = self
                    .root
                    .as_ref()
                    .unwrap()
                    .try_clone()
                    .map_err(|error| error.to_string())?;
                return self.list(&directory, String::new());
            }
            if self.root.is_some() {
                return Err("An SSH project is already open.".into());
            }
            let relative = root
                .strip_prefix('/')
                .ok_or("Choose an absolute SSH project directory.")?;
            let directory = directory_at(&File::open("/").map_err(|e| e.to_string())?, relative)?;
            let result = self.list(&directory, String::new())?;
            self.root = Some(directory);
            return Ok(result);
        }
        let root = self.root.as_ref().ok_or("Open an SSH project first.")?;
        match command {
            FileCommand::Open { .. } => unreachable!(),
            FileCommand::List { path } => {
                let root = root.try_clone().map_err(|e| e.to_string())?;
                self.list(&root, path)
            }
            FileCommand::More { path, cursor } => {
                let listing = self
                    .listing
                    .as_mut()
                    .filter(|l| l.path == path && l.cursor.as_ref() == Some(&cursor))
                    .ok_or("SSH directory page changed. Refresh the folder.")?;
                listing.cursor = None;
                listing.page()
            }
            FileCommand::Read { path, preview } => {
                let (_parent, target) = parent_at(root, &path)?;
                let limit = if preview {
                    MAX_TEXT_PREVIEW_BYTES
                } else {
                    MAX_FILE_TRANSFER_BYTES
                };
                let bytes = read_regular_file(&target, limit)?;
                Ok(FileReply::Contents {
                    path,
                    version: file_version(&bytes),
                    base64: STANDARD.encode(bytes),
                })
            }
            FileCommand::Upload { path, base64 } => {
                let bytes = decode_transfer(&base64, MAX_FILE_TRANSFER_BYTES)?;
                let (parent, target) = parent_at(root, &path)?;
                // Stage on the same filesystem. Publication is no-replace even
                // when another SSH client creates the destination concurrently.
                let (_temporary, staging) = private_staging(&parent, ".aether-upload-")
                    .map_err(|e| format!("Could not stage SSH upload: {e}"))?;
                let mut temp = tempfile::NamedTempFile::new_in(descriptor_path(&staging))
                    .map_err(|e| e.to_string())?;
                temp.write_all(&bytes)
                    .and_then(|()| temp.as_file().sync_all())
                    .map_err(|e| e.to_string())?;
                temp.persist_noclobber(target)
                    .map_err(|e| format!("Could not create new SSH file: {}", e.error))?;
                Ok(FileReply::Uploaded {
                    path,
                    version: file_version(&bytes),
                })
            }
            FileCommand::CreateDirectory { path } => {
                let (_parent, target) = parent_at(root, &path)?;
                fs::create_dir(target)
                    .map_err(|e| format!("Could not create SSH directory: {e}"))?;
                Ok(FileReply::CreatedDirectory { path })
            }
        }
    }

    fn execute_managed(
        &mut self,
        command: FilesRequest,
        streaming: bool,
        directories: bool,
    ) -> Result<FilesResponse, String> {
        match command {
            FilesRequest::Stream(command) if streaming => {
                if !directories
                    && matches!(
                        command,
                        TransferCommand::BeginDirectoryUpload { .. }
                            | TransferCommand::BeginDirectoryDownload { .. }
                            | TransferCommand::DeleteTransferredDirectory { .. }
                    )
                {
                    return Err(managed::UNSUPPORTED_VERSION.into());
                }
                let root = self.root.as_ref().ok_or("Open an SSH project first.")?;
                let reply = self.transfers.execute(root, command)?;
                if matches!(
                    reply,
                    TransferReply::Uploaded { .. } | TransferReply::DirectoryDeleted { .. }
                ) {
                    self.listing = None;
                }
                Ok(FilesResponse::Stream(reply))
            }
            FilesRequest::Stream(_) => Err(managed::UNSUPPORTED_VERSION.into()),
            FilesRequest::Managed(command) => {
                if self.transfers.is_active() {
                    return Err("Finish or cancel the active SSH transfer first.".into());
                }
                let root = self.root.as_ref().ok_or("Open an SSH project first.")?;
                let reply = match managed::change(root, command) {
                    Ok(change) => {
                        self.listing = None;
                        ManagedReply::Changed { change }
                    }
                    Err(failure) => ManagedReply::ChangeRejected { failure },
                };
                Ok(FilesResponse::Managed(reply))
            }
            FilesRequest::Base(command) => match self.execute(command)? {
                FileReply::Directory { page } => {
                    let listing = self
                        .listing
                        .as_ref()
                        .filter(|listing| listing.path == page.path)
                        .ok_or("SSH directory page changed. Refresh the folder.")?;
                    let directory = &listing.directory;
                    let metadata = directory.metadata().map_err(|error| error.to_string())?;
                    let mut page = ManagedPage::from(page);
                    page.folder_stamp = Some(managed::folder_stamp(&metadata));
                    page.stream = streaming.then(StreamCapability::default);
                    page.directory_stream =
                        directories.then(directory::DirectoryCapability::default);
                    page.entries.retain_mut(|entry| {
                        let Ok(metadata) =
                            fs::symlink_metadata(descriptor_path(directory).join(&entry.name))
                        else {
                            return false;
                        };
                        if (entry.kind == EntryKind::Directory && metadata.is_dir())
                            || (entry.kind == EntryKind::File && metadata.is_file())
                        {
                            entry.stamp = Some(managed::entry_stamp(&metadata));
                            true
                        } else {
                            false
                        }
                    });
                    Ok(FilesResponse::Managed(ManagedReply::ManagedDirectory {
                        page,
                    }))
                }
                other => Ok(FilesResponse::Base(other)),
            },
        }
    }
}

pub fn serve(input: impl BufRead, output: impl Write) -> io::Result<()> {
    serve_project(input, output, Project::default())
}
pub(crate) fn serve_pinned(
    input: impl BufRead,
    output: impl Write,
    root: File,
    label: String,
) -> io::Result<()> {
    serve_project(
        input,
        output,
        Project {
            root: Some(root),
            pinned_open: Some(label),
            ..Project::default()
        },
    )
}
fn serve_project(
    mut input: impl BufRead,
    mut output: impl Write,
    mut project: Project,
) -> io::Result<()> {
    while let Some(request) = read_record::<Request<FilesRequest>>(&mut input, RECORD_LIMIT)? {
        let result = match (request.request != 0, request.protocol, request.command) {
            (true, VERSION, FilesRequest::Base(command)) => {
                project.execute(command).map(FilesResponse::Base)
            }
            (true, managed::MANAGED_VERSION, command) => {
                project.execute_managed(command, false, false)
            }
            (true, transfer::STREAM_VERSION, command) => {
                project.execute_managed(command, true, false)
            }
            (true, directory::DIRECTORY_STREAM_VERSION, command) => {
                project.execute_managed(command, true, true)
            }
            _ => Err(managed::UNSUPPORTED_VERSION.into()),
        };
        write_record(
            &mut output,
            &Reply {
                protocol: VERSION,
                request: request.request,
                result,
            },
            RECORD_LIMIT,
        )?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::symlink;

    fn open(root: &Path) -> Project {
        let mut project = Project::default();
        project
            .execute(FileCommand::Open {
                root: root.to_str().unwrap().to_owned(),
            })
            .unwrap();
        project
    }

    fn read(project: &mut Project, path: &str, preview: bool) -> Result<FileReply, String> {
        project.execute(FileCommand::Read {
            path: path.into(),
            preview,
        })
    }

    #[test]
    fn local_terminal_folder_pin_rejects_replaced_paths_and_preserves_owned_inode() {
        let fixture = tempfile::tempdir().unwrap();
        let project = fixture.path().join("project");
        fs::create_dir_all(project.join("nested")).unwrap();
        let metadata = fs::metadata(project.join("nested")).unwrap();
        let selected = SelectedFolder {
            path: "nested".into(),
            stamp: managed::folder_stamp(&metadata),
        };
        let pinned = pin_local_project_folder(project.to_str().unwrap(), &selected).unwrap();
        fs::rename(project.join("nested"), project.join("moved")).unwrap();
        fs::create_dir(project.join("nested")).unwrap();
        assert!(pin_local_project_folder(project.to_str().unwrap(), &selected).is_err());
        fs::write(descriptor_path(&pinned).join("owned"), b"original").unwrap();
        assert_eq!(fs::read(project.join("moved/owned")).unwrap(), b"original");
        assert!(!project.join("nested/owned").exists());
        fs::remove_dir(project.join("nested")).unwrap();
        std::os::unix::fs::symlink("moved", project.join("nested")).unwrap();
        assert!(pin_local_project_folder(project.to_str().unwrap(), &selected).is_err());
        assert!(pin_local_project_folder("relative", &selected).is_err());
        assert!(pin_local_project_folder(
            project.to_str().unwrap(),
            &SelectedFolder {
                path: "../project".into(),
                stamp: selected.stamp
            }
        )
        .is_err());
    }

    #[test]
    fn pinned_root_confines_navigation_and_refuses_replaced_entries() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("project");
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("dir")).unwrap();
        fs::write(root.join("dir/note"), b"SSH version").unwrap();
        let outside = temp.path().join("elsewhere");
        fs::create_dir(&outside).unwrap();
        fs::write(outside.join("note"), b"different source").unwrap();
        let mut project = open(&root);
        let Opened { version, bytes } = contents(read(&mut project, "dir/note", true).unwrap());
        assert_eq!(bytes, b"SSH version");
        assert_eq!(version, file_version(&bytes));
        for path in ["/note", "../elsewhere/note", "dir//note", "dir/../dir/note"] {
            assert!(read(&mut project, path, true).is_err());
        }
        fs::rename(root.join("dir"), root.join("original")).unwrap();
        symlink(&outside, root.join("dir")).unwrap();
        symlink(outside.join("note"), root.join("link")).unwrap();
        assert!(read(&mut project, "dir/note", true).is_err());
        assert!(read(&mut project, "link", true).is_err());
        fs::rename(&root, temp.path().join("moved")).unwrap();
        symlink(&outside, &root).unwrap();
        assert!(read(&mut project, "note", true).is_err());
        assert_eq!(
            contents(read(&mut project, "original/note", true).unwrap()).bytes,
            bytes
        );
    }

    struct Opened {
        version: FileVersion,
        bytes: Vec<u8>,
    }
    fn contents(reply: FileReply) -> Opened {
        let FileReply::Contents {
            version, base64, ..
        } = reply
        else {
            panic!("expected file contents")
        };
        Opened {
            version,
            bytes: STANDARD.decode(base64).unwrap(),
        }
    }

    #[test]
    fn bounded_binary_upload_is_no_replace_and_preview_has_a_separate_limit() {
        let temp = tempfile::tempdir().unwrap();
        let mut project = open(temp.path());
        let bytes = vec![0xff; MAX_FILE_TRANSFER_BYTES];
        let write = || FileCommand::Upload {
            path: "image.bin".into(),
            base64: STANDARD.encode(&bytes),
        };
        assert!(matches!(
            project.execute(write()),
            Ok(FileReply::Uploaded { .. })
        ));
        assert!(project
            .execute(FileCommand::Upload {
                path: "image.bin".into(),
                base64: "ZXZpbA==".into()
            })
            .is_err());
        assert_eq!(
            contents(read(&mut project, "image.bin", false).unwrap()).bytes,
            bytes
        );
        assert!(read(&mut project, "image.bin", true).is_err());
        assert!(project
            .execute(FileCommand::Upload {
                path: "too-large".into(),
                base64: STANDARD.encode(vec![0; MAX_FILE_TRANSFER_BYTES + 1])
            })
            .is_err());
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
    }

    #[test]
    fn paging_cursor_belongs_to_one_directory_read() {
        let temp = tempfile::tempdir().unwrap();
        for i in 0..MAX_DIRECTORY_ENTRIES + 2 {
            File::create(temp.path().join(format!("file-{i}"))).unwrap();
        }
        let mut project = open(temp.path());
        let page = |result: FileReply| match result {
            FileReply::Directory { page } => page,
            _ => panic!("expected directory"),
        };
        let first = page(
            project
                .execute(FileCommand::List {
                    path: String::new(),
                })
                .unwrap(),
        );
        let next = first.next.unwrap();
        let more = || FileCommand::More {
            path: String::new(),
            cursor: next.clone(),
        };
        assert_eq!(first.entries.len(), MAX_DIRECTORY_ENTRIES);
        let second = page(project.execute(more()).unwrap());
        assert_eq!(second.entries.len(), 2);
        assert!(second.next.is_none());
        assert!(second
            .entries
            .iter()
            .all(|entry| !first.entries.iter().any(|old| old.name == entry.name)));
        assert!(project.execute(more()).is_err());
        project
            .execute(FileCommand::List {
                path: String::new(),
            })
            .unwrap();
        assert!(project.execute(more()).is_err());
    }

    fn page(project: &mut Project, path: &str) -> ManagedPage {
        let request = FilesRequest::Base(FileCommand::List { path: path.into() });
        managed_page(project.execute_managed(request, false, false).unwrap()).unwrap()
    }

    fn item(page: &ManagedPage, name: &str) -> SelectedEntry {
        let entry = page
            .entries
            .iter()
            .find(|entry| entry.name == name)
            .unwrap();
        SelectedEntry {
            path: child_path(&page.path, name).unwrap(),
            stamp: entry.stamp.clone().unwrap(),
        }
    }

    fn folder(page: &ManagedPage) -> SelectedFolder {
        SelectedFolder {
            path: page.path.clone(),
            stamp: page.folder_stamp.clone().unwrap(),
        }
    }

    fn apply(project: &mut Project, change: ManageEntry) -> Result<(), String> {
        match project.execute_managed(FilesRequest::Managed(change), false, false)? {
            FilesResponse::Managed(ManagedReply::Changed { .. }) => Ok(()),
            FilesResponse::Managed(ManagedReply::ChangeRejected { failure }) => {
                Err(failure.message)
            }
            _ => panic!("expected an SSH file change receipt"),
        }
    }

    #[test]
    fn managed_copy_move_and_delete_use_exact_entries_without_overwriting() {
        use std::os::unix::fs::PermissionsExt;

        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir_all(root.join("source/sub")).unwrap();
        fs::create_dir(root.join("target")).unwrap();
        fs::write(root.join("outside"), b"unrelated").unwrap();
        fs::write(root.join("source/sub/file"), b"copy these bytes").unwrap();
        symlink(root.join("outside"), root.join("source/link")).unwrap();
        let mut project = open(root);
        let original = page(&mut project, "");
        let target = folder(&page(&mut project, "target"));
        let source = item(&original, "source");
        let copy = || ManageEntry::CopyEntry {
            source: source.clone(),
            folder: target.clone(),
        };
        apply(&mut project, copy()).unwrap();
        assert_eq!(
            fs::read(root.join("target/source/sub/file")).unwrap(),
            b"copy these bytes"
        );
        assert_eq!(
            fs::read_link(root.join("target/source/link")).unwrap(),
            root.join("outside")
        );

        // A read-only staged tree must be cleaned when no-replace publication loses.
        fs::set_permissions(root.join("source"), fs::Permissions::from_mode(0o500)).unwrap();
        let original = page(&mut project, "");
        let fresh = item(&original, "source");
        assert!(apply(
            &mut project,
            ManageEntry::CopyEntry {
                source: fresh,
                folder: target.clone()
            }
        )
        .unwrap_err()
        .contains("destination already exists"));
        assert_eq!(fs::read_dir(root.join("target")).unwrap().count(), 1);
        fs::set_permissions(root.join("source"), fs::Permissions::from_mode(0o700)).unwrap();

        let original = page(&mut project, "");
        let mutating = item(&original, "source");
        assert!(apply(
            &mut project,
            ManageEntry::MoveEntry {
                source: mutating,
                folder: target,
                name: "source".into()
            }
        )
        .is_err());
        assert!(root.join("source/sub/file").is_file());
        let target_page = page(&mut project, "target");
        let copied = item(&target_page, "source");
        apply(&mut project, ManageEntry::DeleteEntry { source: copied }).unwrap();
        assert!(!root.join("target/source").exists());
        assert_eq!(fs::read(root.join("outside")).unwrap(), b"unrelated");
    }

    #[test]
    fn managed_entries_refuse_replaced_names_and_destination_directories() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        fs::create_dir(root.join("target")).unwrap();
        fs::write(root.join("source"), b"old source").unwrap();
        let mut project = open(root);
        let source = item(&page(&mut project, ""), "source");
        let target = folder(&page(&mut project, "target"));
        fs::rename(root.join("source"), root.join("previous")).unwrap();
        fs::write(root.join("source"), b"replacement").unwrap();
        assert!(apply(&mut project, ManageEntry::DeleteEntry { source })
            .unwrap_err()
            .contains("entry changed"));
        assert_eq!(fs::read(root.join("source")).unwrap(), b"replacement");
        fs::rename(root.join("target"), root.join("previous-target")).unwrap();
        fs::create_dir(root.join("target")).unwrap();
        assert!(apply(
            &mut project,
            ManageEntry::NewFile {
                folder: target,
                name: "new".into()
            }
        )
        .unwrap_err()
        .contains("folder changed"));
        assert!(!root.join("target/new").exists());
        assert!(!root.join("previous-target/new").exists());
    }

    #[test]
    fn files_wire_keeps_the_original_directory_shape_for_old_desktops() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().to_str().unwrap();
        for version in [VERSION, managed::MANAGED_VERSION] {
            let command = Request {
                protocol: version,
                request: 11,
                host: None,
                command: FileCommand::Open { root: root.into() },
            };
            let mut input = Vec::new();
            let mut output = Vec::new();
            write_record(&mut input, &command, RECORD_LIMIT).unwrap();
            serve(&input[..], &mut output).unwrap();
            if version == VERSION {
                let reply = read_record::<Reply<FileReply>>(&mut &output[..], RECORD_LIMIT)
                    .unwrap()
                    .unwrap();
                assert!(matches!(reply.result.unwrap(), FileReply::Directory { .. }));
            } else {
                let reply = read_record::<Reply<FilesResponse>>(&mut &output[..], RECORD_LIMIT)
                    .unwrap()
                    .unwrap();
                assert!(managed_page(reply.result.unwrap())
                    .unwrap()
                    .folder_stamp
                    .is_some());
            }
        }
    }
}
