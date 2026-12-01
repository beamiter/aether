use super::{descriptor_path, directory_at, private_staging, valid_name, validate_relative};
use crate::file_reference::{DirectoryPage, EntryKind, FileCommand, FileReply};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    ffi::{CString, OsStr, OsString},
    fs::{self, File, Metadata, OpenOptions},
    io::{self, Read, Write},
    os::{
        fd::AsRawFd,
        unix::{
            ffi::{OsStrExt, OsStringExt},
            fs::{symlink, MetadataExt, OpenOptionsExt, PermissionsExt},
        },
    },
    path::Path,
};

pub(super) const MANAGED_VERSION: u8 = 2;
pub(super) const UNSUPPORTED_VERSION: &str = "Unsupported SSH Files request.";
const MAX_COPY_BYTES: u64 = 512 * 1024 * 1024;
const MAX_TREE_ENTRIES: usize = 65_536;
const MAX_TREE_DEPTH: usize = 128;

#[derive(Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub(super) enum Request {
    Stream(super::transfer::TransferCommand),
    Base(FileCommand),
    Managed(ManageEntry),
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(untagged)]
pub(super) enum Response {
    Stream(super::transfer::TransferReply),
    Base(FileReply),
    Managed(ManagedReply),
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum ManagedReply {
    ManagedDirectory { page: ManagedPage },
    Changed { change: FileChange },
    ChangeRejected { failure: ChangeFailure },
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ManagedEntry {
    pub name: String,
    pub kind: EntryKind,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub stamp: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ManagedPage {
    pub path: String,
    pub entries: Vec<ManagedEntry>,
    pub next: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub folder_stamp: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub stream: Option<super::transfer::StreamCapability>,
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub directory_stream: Option<super::directory::DirectoryCapability>,
}

impl From<DirectoryPage> for ManagedPage {
    fn from(page: DirectoryPage) -> Self {
        Self {
            path: page.path,
            entries: page
                .entries
                .into_iter()
                .map(|entry| ManagedEntry {
                    name: entry.name,
                    kind: entry.kind,
                    stamp: None,
                })
                .collect(),
            next: page.next,
            folder_stamp: None,
            stream: None,
            directory_stream: None,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SelectedEntry {
    pub path: String,
    pub stamp: String,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct SelectedFolder {
    pub path: String,
    pub stamp: String,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(tag = "operation", rename_all = "snake_case", deny_unknown_fields)]
pub enum ManageEntry {
    NewFile {
        folder: SelectedFolder,
        name: String,
    },
    CopyEntry {
        source: SelectedEntry,
        folder: SelectedFolder,
    },
    MoveEntry {
        source: SelectedEntry,
        folder: SelectedFolder,
        name: String,
    },
    DeleteEntry {
        source: SelectedEntry,
    },
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct FileChange {
    pub old_path: Option<String>,
    pub new_path: Option<String>,
}

pub enum ChangeOutcome {
    Changed(FileChange),
    Rejected(ChangeFailure),
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct ChangeFailure {
    pub message: String,
    pub restored: Option<SelectedEntry>,
}

impl From<String> for ChangeFailure {
    fn from(message: String) -> Self {
        Self {
            message,
            restored: None,
        }
    }
}

impl From<&str> for ChangeFailure {
    fn from(message: &str) -> Self {
        message.to_owned().into()
    }
}

pub fn valid_stamp(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

pub(super) fn folder_stamp(metadata: &Metadata) -> String {
    let mut digest = Sha256::new();
    digest.update(b"Aether SSH folder v2");
    digest.update(metadata.dev().to_ne_bytes());
    digest.update(metadata.ino().to_ne_bytes());
    format!("{:x}", digest.finalize())
}

pub(super) fn entry_stamp(metadata: &Metadata) -> String {
    let mut digest = Sha256::new();
    digest.update(b"Aether SSH entry v2");
    digest.update(metadata.dev().to_ne_bytes());
    digest.update(metadata.ino().to_ne_bytes());
    digest.update(metadata.mode().to_ne_bytes());
    digest.update(metadata.ctime().to_ne_bytes());
    digest.update(metadata.ctime_nsec().to_ne_bytes());
    format!("{:x}", digest.finalize())
}

fn same_entry(before: &Metadata, after: &Metadata) -> bool {
    before.dev() == after.dev()
        && before.ino() == after.ino()
        && before.is_dir() == after.is_dir()
        && before.is_file() == after.is_file()
}

fn open_folder(root: &File, selected: &SelectedFolder) -> Result<File, String> {
    let folder = directory_at(root, &selected.path)?;
    let metadata = folder.metadata().map_err(|error| error.to_string())?;
    if folder_stamp(&metadata) != selected.stamp {
        return Err("SSH folder changed. Refresh the folder.".into());
    }
    Ok(folder)
}

struct Entry<'a> {
    parent: File,
    parent_path: &'a str,
    name: &'a str,
    owned: File,
    metadata: Metadata,
}

impl<'a> Entry<'a> {
    fn open(root: &File, selected: &'a SelectedEntry) -> Result<Self, String> {
        validate_relative(&selected.path)?;
        let (parent_path, name) = selected
            .path
            .rsplit_once('/')
            .unwrap_or(("", &selected.path));
        if !valid_name(name) {
            return Err("Choose a file or subdirectory of the SSH project.".into());
        }
        let parent = directory_at(root, parent_path)?;
        let owned = open_entry(&descriptor_path(&parent).join(name))?;
        let metadata = owned.metadata().map_err(|error| error.to_string())?;
        if !(metadata.is_dir() || metadata.is_file()) || entry_stamp(&metadata) != selected.stamp {
            return Err("SSH entry changed. Refresh the folder and select it again.".into());
        }
        Ok(Self {
            parent,
            parent_path,
            name,
            owned,
            metadata,
        })
    }

    fn stage(
        &self,
        operation: impl FnOnce(&File, &Path, &Metadata) -> io::Result<()>,
    ) -> Result<(), ChangeFailure> {
        let (temporary, staging) = private_staging(&self.parent, ".aether-files-")
            .map_err(|error| format!("Could not stage SSH entry: {error}"))?;
        rename_noreplace(&self.parent, self.name, &staging, "entry")
            .map_err(|error| format!("Could not stage SSH entry: {error}"))?;
        let staged_path = descriptor_path(&staging).join("entry");
        // The source inode stays pinned across the move. ctime changes on
        // rename, so compare identity only after the atomic name operation.
        let staged = fs::symlink_metadata(&staged_path)
            .ok()
            .filter(|metadata| same_entry(&self.metadata, metadata));
        let changed = staged.as_ref().map_or_else(
            || Err(io::Error::other("SSH entry changed during the operation")),
            |metadata| operation(&staging, &staged_path, metadata),
        );
        if let Err(error) = changed {
            if rename_noreplace(&staging, "entry", &self.parent, self.name).is_err() {
                let preserved = temporary.keep();
                let recovery_name = preserved.file_name().unwrap_or_default().to_string_lossy();
                let recovery = super::child_path(self.parent_path, &recovery_name)
                    .unwrap_or_else(|_| recovery_name.into_owned());
                return Err(format!(
                    "{error}. The staged entry remains at {recovery}/entry in the SSH project."
                )
                .into());
            }
            let restored = staged
                .and_then(|_| {
                    fs::symlink_metadata(descriptor_path(&self.parent).join(self.name)).ok()
                })
                .filter(|metadata| same_entry(&self.metadata, metadata))
                .and_then(|metadata| {
                    Some(SelectedEntry {
                        path: super::child_path(self.parent_path, self.name).ok()?,
                        stamp: entry_stamp(&metadata),
                    })
                });
            return Err(ChangeFailure {
                message: format!("Could not change SSH entry: {error}"),
                restored,
            });
        }
        Ok(())
    }
}

fn open_entry(path: &Path) -> Result<File, String> {
    open_entry_raw(path).map_err(|error| format!("Could not open SSH entry: {error}"))
}

fn open_entry_raw(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_PATH | libc::O_NOFOLLOW)
        .open(path)
}

fn rename_noreplace(from: &File, name: &str, to: &File, new_name: &str) -> io::Result<()> {
    let name = CString::new(name)?;
    let new_name = CString::new(new_name)?;
    // Both paths are single components relative to pinned directories.
    // SAFETY: The descriptors and NUL-terminated arguments live across the call.
    let code = unsafe {
        libc::renameat2(
            from.as_raw_fd(),
            name.as_ptr(),
            to.as_raw_fd(),
            new_name.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    };
    if code == 0 {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

struct TreeBudget {
    entries: usize,
    mount: u64,
}

impl TreeBudget {
    fn new(root: &File) -> io::Result<Self> {
        Ok(Self {
            entries: MAX_TREE_ENTRIES,
            mount: mount_id(root)?,
        })
    }

    fn check(&mut self, file: &File, depth: usize) -> io::Result<()> {
        if self.entries == 0 || depth > MAX_TREE_DEPTH || mount_id(file)? != self.mount {
            return Err(io::Error::other(
                "SSH tree exceeds its entry, depth or filesystem limit",
            ));
        }
        self.entries -= 1;
        Ok(())
    }

    fn preflight(&mut self, file: &File, depth: usize) -> io::Result<()> {
        self.check(file, depth)?;
        if file.metadata()?.is_dir() {
            let directory = descriptor_path(file);
            for entry in fs::read_dir(&directory)? {
                let child = open_entry_raw(&directory.join(entry?.file_name()))?;
                self.preflight(&child, depth + 1)?;
            }
        }
        Ok(())
    }

    fn remove(&mut self, parent: &File, name: &OsStr, file: &File, depth: usize) -> io::Result<()> {
        self.check(file, depth)?;
        let directory = file.metadata()?.is_dir();
        if directory {
            let path = descriptor_path(file);
            for entry in fs::read_dir(&path)? {
                let name = entry?.file_name();
                let child = open_entry_raw(&path.join(&name))?;
                self.remove(file, &name, &child, depth + 1)?;
            }
        }
        let name = CString::new(name.as_bytes())?;
        // SAFETY: The descriptor and single NUL-terminated name remain valid.
        let code = unsafe {
            libc::unlinkat(
                parent.as_raw_fd(),
                name.as_ptr(),
                if directory { libc::AT_REMOVEDIR } else { 0 },
            )
        };
        if code == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    fn make_staging_removable(&mut self, file: &File, depth: usize) -> io::Result<()> {
        self.check(file, depth)?;
        if file.metadata()?.is_dir() {
            let path = descriptor_path(file);
            fs::set_permissions(&path, fs::Permissions::from_mode(0o700))?;
            for entry in fs::read_dir(&path)? {
                let child = open_entry_raw(&path.join(entry?.file_name()))?;
                self.make_staging_removable(&child, depth + 1)?;
            }
        }
        Ok(())
    }
}

fn mount_id(file: &File) -> io::Result<u64> {
    fs::read_to_string(format!("/proc/self/fdinfo/{}", file.as_raw_fd()))?
        .lines()
        .find_map(|line| line.strip_prefix("mnt_id:")?.trim().parse().ok())
        .ok_or_else(|| io::Error::other("SSH filesystem identity is unavailable"))
}

fn link_target(file: &File) -> io::Result<OsString> {
    let mut bytes = [0; 4096];
    // SAFETY: Linux readlinkat with an empty path reads the symlink held by
    // the O_PATH descriptor. The buffer's capacity is passed unchanged.
    let size = unsafe {
        libc::readlinkat(
            file.as_raw_fd(),
            c"".as_ptr(),
            bytes.as_mut_ptr().cast(),
            bytes.len(),
        )
    };
    if size < 0 {
        return Err(io::Error::last_os_error());
    }
    if size as usize >= bytes.len() {
        return Err(io::Error::other("SSH symbolic link target is too long"));
    }
    Ok(OsString::from_vec(bytes[..size as usize].to_vec()))
}

struct CopyBudget {
    bytes: u64,
    tree: TreeBudget,
}

impl CopyBudget {
    fn copy(&mut self, source: &File, destination: &Path, depth: usize) -> Result<(), String> {
        self.tree
            .check(source, depth)
            .map_err(|error| error.to_string())?;
        let metadata = source.metadata().map_err(|error| error.to_string())?;
        if metadata.is_dir() {
            fs::create_dir(destination).map_err(|error| error.to_string())?;
            for entry in fs::read_dir(descriptor_path(source)).map_err(|error| error.to_string())? {
                let name = entry.map_err(|error| error.to_string())?.file_name();
                let child = open_entry(&descriptor_path(source).join(&name))?;
                self.copy(&child, &destination.join(name), depth + 1)?;
            }
        } else if metadata.is_file() {
            if metadata.len() > self.bytes {
                return Err("SSH copy exceeds 512 MiB.".into());
            }
            let mut input = File::open(descriptor_path(source))
                .map_err(|error| error.to_string())?
                .take(self.bytes + 1);
            let mut output = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(destination)
                .map_err(|error| error.to_string())?;
            let copied = io::copy(&mut input, &mut output).map_err(|error| error.to_string())?;
            if copied > self.bytes {
                return Err("SSH copy exceeds 512 MiB.".into());
            }
            self.bytes -= copied;
            output
                .flush()
                .and_then(|()| output.sync_all())
                .map_err(|error| error.to_string())?;
        } else if metadata.is_symlink() {
            let target = link_target(source).map_err(|error| error.to_string())?;
            symlink(target, destination).map_err(|error| error.to_string())?;
        } else {
            return Err("SSH copy contains a special file.".into());
        }
        let after = source.metadata().map_err(|error| error.to_string())?;
        if entry_stamp(&after) != entry_stamp(&metadata) {
            return Err("SSH source changed during copy.".into());
        }
        if !metadata.is_symlink() {
            fs::set_permissions(
                destination,
                fs::Permissions::from_mode(metadata.mode() & 0o777),
            )
            .map_err(|error| error.to_string())?;
        }
        Ok(())
    }
}

fn no_recursive_destination(
    source: &Entry<'_>,
    folder: &SelectedFolder,
    path: &str,
) -> Result<(), String> {
    if source.metadata.is_dir()
        && (folder.path == path
            || folder
                .path
                .strip_prefix(path)
                .is_some_and(|rest| rest.starts_with('/')))
    {
        return Err("Choose a destination outside the source directory.".into());
    }
    Ok(())
}

fn require_new_destination(directory: &File, name: &str) -> Result<(), ChangeFailure> {
    match fs::symlink_metadata(descriptor_path(directory).join(name)) {
        Ok(_) => Err("SSH destination already exists.".into()),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(format!("Could not inspect SSH destination: {error}").into()),
    }
}

pub(super) fn change(root: &File, command: ManageEntry) -> Result<FileChange, ChangeFailure> {
    let (old_path, new_path) = match command {
        ManageEntry::NewFile { folder, name } => {
            let path = super::child_path(&folder.path, &name)?;
            let directory = open_folder(root, &folder)?;
            OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(descriptor_path(&directory).join(name))
                .map_err(|error| format!("Could not create SSH file: {error}"))?;
            (None, Some(path))
        }
        ManageEntry::CopyEntry { source, folder } => {
            let selected = Entry::open(root, &source)?;
            no_recursive_destination(&selected, &folder, &source.path)?;
            let path = super::child_path(&folder.path, selected.name)?;
            let directory = open_folder(root, &folder)?;
            require_new_destination(&directory, selected.name)?;
            let (_temporary, staging) =
                private_staging(&directory, ".aether-files-").map_err(|error| error.to_string())?;
            let mut budget = CopyBudget {
                bytes: MAX_COPY_BYTES,
                tree: TreeBudget::new(&selected.owned).map_err(|error| error.to_string())?,
            };
            let staged_path = descriptor_path(&staging).join("entry");
            let result = budget
                .copy(&selected.owned, &staged_path, 0)
                .and_then(|()| {
                    rename_noreplace(&staging, "entry", &directory, selected.name)
                        .map_err(|error| format!("Could not publish SSH copy: {error}"))
                });
            if let Err(error) = result {
                if let Ok(staged) = open_entry_raw(&staged_path) {
                    TreeBudget::new(&staging)
                        .and_then(|mut budget| budget.make_staging_removable(&staged, 0))
                        .map_err(|cleanup| {
                            format!("{error}. Could not clean the staged copy: {cleanup}")
                        })?;
                }
                return Err(error.into());
            }
            (None, Some(path))
        }
        ManageEntry::MoveEntry {
            source,
            folder,
            name,
        } => {
            let selected = Entry::open(root, &source)?;
            let path = super::child_path(&folder.path, &name)?;
            if source.path == path {
                return Err("Choose a different destination for the SSH entry.".into());
            }
            no_recursive_destination(&selected, &folder, &source.path)?;
            let directory = open_folder(root, &folder)?;
            require_new_destination(&directory, &name)?;
            selected
                .stage(|staging, _, _| rename_noreplace(staging, "entry", &directory, &name))?;
            (Some(source.path), Some(path))
        }
        ManageEntry::DeleteEntry { source } => {
            let selected = Entry::open(root, &source)?;
            selected.stage(|staging, path, _| {
                let staged = open_entry_raw(path)?;
                let mut budget = TreeBudget::new(staging)?;
                budget.preflight(&staged, 0)?;
                budget.entries = MAX_TREE_ENTRIES;
                budget
                    .remove(staging, OsStr::new("entry"), &staged, 0)
                    .map_err(|error| {
                        io::Error::other(format!("{error}. Some contents may have been removed"))
                    })
            })?;
            (Some(source.path), None)
        }
    };
    Ok(FileChange { old_path, new_path })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_late_collision_returns_the_rolled_back_inode_stamp_for_retry() {
        let folder = tempfile::tempdir().unwrap();
        let source_path = folder.path().join("source");
        let target_path = folder.path().join("target");
        fs::write(&source_path, b"original").unwrap();
        let directory = File::open(folder.path()).unwrap();
        let selected = SelectedEntry {
            path: "source".into(),
            stamp: entry_stamp(&fs::metadata(&source_path).unwrap()),
        };
        let source = Entry::open(&directory, &selected).unwrap();
        let failure = source
            .stage(|staging, _, _| {
                fs::write(&target_path, b"racer")?;
                rename_noreplace(staging, "entry", &directory, "target")
            })
            .unwrap_err();
        let restored = failure.restored.unwrap();
        assert_eq!(restored.path, selected.path);
        assert!(same_entry(
            &source.metadata,
            &Entry::open(&directory, &restored).unwrap().metadata
        ));
        assert_eq!(fs::read(&target_path).unwrap(), b"racer");
        fs::remove_file(&target_path).unwrap();
        let target = SelectedFolder {
            path: String::new(),
            stamp: folder_stamp(&directory.metadata().unwrap()),
        };
        change(
            &directory,
            ManageEntry::MoveEntry {
                source: restored,
                folder: target,
                name: "target".into(),
            },
        )
        .unwrap();
        assert_eq!(fs::read(&target_path).unwrap(), b"original");
        assert!(!source_path.exists());
    }
}
