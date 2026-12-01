//! A bounded, deterministic directory bundle. Paths and link targets are raw
//! Unix bytes encoded in JSON metadata, followed by uncompressed file bodies.
//! Extraction never traverses links and publishes through a private staging root.
use super::{descriptor_path, managed, private_staging};
use crate::file_reference::FileVersion;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet},
    ffi::{CString, OsStr},
    fs::{self, File, Metadata, OpenOptions},
    io::{Read, Write},
    os::{
        fd::AsRawFd,
        unix::{
            ffi::{OsStrExt, OsStringExt},
            fs::{symlink, DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
        },
    },
    path::Path,
    time::Instant,
};

pub const DIRECTORY_STREAM_VERSION: u8 = 4;
pub const MAX_DIRECTORY_BYTES: u64 = 544 * 1024 * 1024;
pub const MAX_DIRECTORY_FILE_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_DIRECTORY_ENTRIES: usize = 65_536;
pub const MAX_DIRECTORY_DEPTH: usize = 128;
pub const MAX_DIRECTORY_METADATA_BYTES: usize = 16 * 1024 * 1024;
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAGIC: &[u8] = b"AETHER-TREE\0\x01";

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct DirectoryCapability {
    pub version: u8,
    pub format: String,
    pub max_bytes: u64,
    pub max_file_bytes: u64,
    pub max_entries: u32,
    pub max_depth: u32,
    pub max_metadata_bytes: u32,
    pub chunk_bytes: u32,
}
impl Default for DirectoryCapability {
    fn default() -> Self {
        Self {
            version: DIRECTORY_STREAM_VERSION,
            format: "aether-tree-v1".into(),
            max_bytes: MAX_DIRECTORY_BYTES,
            max_file_bytes: MAX_DIRECTORY_FILE_BYTES,
            max_entries: MAX_DIRECTORY_ENTRIES as u32,
            max_depth: MAX_DIRECTORY_DEPTH as u32,
            max_metadata_bytes: MAX_DIRECTORY_METADATA_BYTES as u32,
            chunk_bytes: super::transfer::STREAM_CHUNK_BYTES as u32,
        }
    }
}
#[derive(Clone, Debug)]
pub struct DirectorySummary {
    pub version: FileVersion,
    pub file_bytes: u64,
    pub entries: u32,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum Kind {
    Directory,
    File,
    Symlink,
    Hardlink,
    DirectoryMetadata,
}
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Attributes {
    mode: u32,
    modified_seconds: i64,
    modified_nanos: u32,
}
impl Attributes {
    fn from(metadata: &Metadata) -> Self {
        Self {
            mode: metadata.mode() & 0o777,
            modified_seconds: metadata.mtime(),
            modified_nanos: metadata.mtime_nsec() as u32,
        }
    }
    fn validate(&self) -> Result<(), String> {
        if self.mode & !0o777 != 0 || self.modified_nanos >= 1_000_000_000 {
            return Err("Invalid directory entry attributes.".into());
        }
        Ok(())
    }
}
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Header {
    path_b64: String,
    kind: Kind,
    bytes: u64,
    attributes: Attributes,
    target_b64: Option<String>,
}
struct Entry {
    path: Vec<u8>,
    kind: Kind,
    reported_bytes: u64,
    bytes: u64,
    attributes: Attributes,
    target: Option<Vec<u8>>,
    stamp: String,
    snapshot: Option<(String, String)>,
}
struct Record {
    entry: usize,
    header: Vec<u8>,
    final_directory: bool,
}
struct Body {
    file: File,
    left: u64,
    stamp: String,
}
struct SnapshotStore {
    _temporary: tempfile::TempDir,
    directory: File,
    _parent: File,
}

fn deadline(deadline: Instant) -> Result<(), String> {
    if Instant::now() >= deadline {
        Err("Directory transfer exceeded its time budget.".into())
    } else {
        Ok(())
    }
}
fn component(name: &[u8]) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name != b"."
        && name != b".."
        && !name.contains(&0)
        && !name.contains(&b'/')
}
fn checked_path(path: &[u8], root_allowed: bool) -> Result<(), String> {
    if path.len() > 4096
        || path.starts_with(b"/")
        || (!root_allowed && path.is_empty())
        || (!path.is_empty()
            && (!path.split(|byte| *byte == b'/').all(component)
                || path.split(|byte| *byte == b'/').count() > MAX_DIRECTORY_DEPTH))
    {
        return Err("Directory bundle contains an absolute, escaping or oversized path.".into());
    }
    Ok(())
}
fn decode_path(encoded: &str, root_allowed: bool) -> Result<Vec<u8>, String> {
    if encoded.len() > 4096_usize.div_ceil(3) * 4 {
        return Err("Directory bundle path is too long.".into());
    }
    let path = STANDARD
        .decode(encoded)
        .map_err(|_| "Invalid directory bundle path encoding.")?;
    checked_path(&path, root_allowed)?;
    Ok(path)
}
fn parent_bytes(path: &[u8]) -> (&[u8], &[u8]) {
    match path.iter().rposition(|byte| *byte == b'/') {
        Some(index) => (&path[..index], &path[index + 1..]),
        None => (b"", path),
    }
}
fn open_directory(root: &File, path: &[u8]) -> Result<File, String> {
    checked_path(path, true)?;
    let mut directory = root.try_clone().map_err(|error| error.to_string())?;
    for name in path
        .split(|byte| *byte == b'/')
        .filter(|name| !name.is_empty())
    {
        directory = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(descriptor_path(&directory).join(OsStr::from_bytes(name)))
            .map_err(|error| format!("Could not open directory entry: {error}"))?;
    }
    Ok(directory)
}
fn open_file(root: &File, path: &[u8]) -> Result<File, String> {
    let (parent, name) = parent_bytes(path);
    let directory = open_directory(root, parent)?;
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC)
        .open(descriptor_path(&directory).join(OsStr::from_bytes(name)))
        .map_err(|error| error.to_string())
}
fn metadata_at(root: &File, path: &[u8]) -> Result<Metadata, String> {
    if path.is_empty() {
        return root.metadata().map_err(|error| error.to_string());
    }
    let (parent, name) = parent_bytes(path);
    let directory = open_directory(root, parent)?;
    fs::symlink_metadata(descriptor_path(&directory).join(OsStr::from_bytes(name)))
        .map_err(|error| error.to_string())
}
fn safe_link(path: &[u8], target: &[u8]) -> Result<(), String> {
    if target.is_empty() || target.len() > 4096 || target.starts_with(b"/") || target.contains(&0) {
        return Err("Directory symbolic links must stay inside the transferred root.".into());
    }
    let (parent, _) = parent_bytes(path);
    let mut depth = if parent.is_empty() {
        0
    } else {
        parent.split(|byte| *byte == b'/').count()
    };
    for part in target.split(|byte| *byte == b'/') {
        match part {
            b"" | b"." => {}
            b".." => {
                depth = depth
                    .checked_sub(1)
                    .ok_or("Directory symbolic link escapes its root.")?;
            }
            name => {
                if name.len() > 255 {
                    return Err("Directory link component is too long.".into());
                }
                depth += 1;
            }
        }
    }
    Ok(())
}
fn header(entry: &Entry, final_directory: bool) -> Result<Vec<u8>, String> {
    let header = Header {
        path_b64: STANDARD.encode(&entry.path),
        kind: if final_directory {
            Kind::DirectoryMetadata
        } else {
            entry.kind
        },
        bytes: entry.bytes,
        attributes: entry.attributes,
        target_b64: entry.target.as_ref().map(|target| STANDARD.encode(target)),
    };
    let json = serde_json::to_vec(&header).map_err(|error| error.to_string())?;
    if json.len() > MAX_HEADER_BYTES {
        return Err("Directory metadata record is too large.".into());
    }
    let mut record = Vec::with_capacity(json.len() + 4);
    record.extend_from_slice(&(json.len() as u32).to_le_bytes());
    record.extend_from_slice(&json);
    Ok(record)
}

pub struct DirectoryEncoder {
    root: File,
    root_metadata: Metadata,
    entries: Vec<Entry>,
    records: Vec<Record>,
    snapshots: Option<SnapshotStore>,
    total: u64,
    metadata_reserved: usize,
    file_bytes: u64,
    control: Vec<u8>,
    control_offset: usize,
    next_record: usize,
    body: Option<Body>,
    terminated: bool,
    position: u64,
    deadline: Instant,
}
impl DirectoryEncoder {
    pub fn open(path: &Path, deadline: Instant) -> Result<Self, String> {
        let directory = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
            .open(path)
            .map_err(|error| error.to_string())?;
        Self::from_directory(directory, deadline)
    }
    pub fn from_directory(root: File, expires: Instant) -> Result<Self, String> {
        deadline(expires)?;
        let root_metadata = root.metadata().map_err(|error| error.to_string())?;
        if !root_metadata.is_dir() {
            return Err("Choose a real directory for transfer.".into());
        }
        let mut encoder = Self {
            root,
            root_metadata,
            entries: Vec::new(),
            records: Vec::new(),
            snapshots: None,
            total: MAGIC.len() as u64 + 4,
            metadata_reserved: 0,
            file_bytes: 0,
            control: MAGIC.to_vec(),
            control_offset: 0,
            next_record: 0,
            body: None,
            terminated: false,
            position: 0,
            deadline: expires,
        };
        let mut hardlinks = BTreeMap::new();
        let mut directories = BTreeSet::new();
        let mut seen = 1;
        let root = encoder
            .root
            .try_clone()
            .map_err(|error| error.to_string())?;
        encoder.walk(
            &root,
            Vec::new(),
            0,
            &mut seen,
            &mut hardlinks,
            &mut directories,
        )?;
        let mut metadata_bytes = 0;
        for index in 0..encoder.entries.len() {
            encoder.add_record(index, false, &mut metadata_bytes)?;
        }
        for index in (0..encoder.entries.len()).rev() {
            if encoder.entries[index].kind == Kind::Directory {
                encoder.add_record(index, true, &mut metadata_bytes)?;
            }
        }
        if encoder.total > MAX_DIRECTORY_BYTES {
            return Err("Directory bundle exceeds 544 MiB.".into());
        }
        encoder.verify()?;
        Ok(encoder)
    }
    fn push_entry(&mut self, entry: Entry) -> Result<(), String> {
        let mut size = header(&entry, false)?.len();
        if entry.kind == Kind::Directory {
            size += header(&entry, true)?.len();
        }
        self.metadata_reserved = self
            .metadata_reserved
            .checked_add(size)
            .ok_or("Directory metadata overflow.")?;
        if self.metadata_reserved > MAX_DIRECTORY_METADATA_BYTES {
            return Err("Directory metadata exceeds 16 MiB.".into());
        }
        self.entries.push(entry);
        Ok(())
    }
    fn add_record(
        &mut self,
        index: usize,
        final_directory: bool,
        metadata_bytes: &mut usize,
    ) -> Result<(), String> {
        let encoded = header(&self.entries[index], final_directory)?;
        *metadata_bytes = metadata_bytes
            .checked_add(encoded.len())
            .ok_or("Directory metadata limit exceeded.")?;
        if *metadata_bytes > MAX_DIRECTORY_METADATA_BYTES {
            return Err("Directory metadata exceeds 16 MiB.".into());
        }
        self.total = self
            .total
            .checked_add(encoded.len() as u64)
            .ok_or("Directory bundle size overflow.")?;
        if !final_directory && self.entries[index].kind == Kind::File {
            self.total += self.entries[index].bytes;
        }
        self.records.push(Record {
            entry: index,
            header: encoded,
            final_directory,
        });
        Ok(())
    }
    fn walk(
        &mut self,
        directory: &File,
        path: Vec<u8>,
        depth: usize,
        seen: &mut usize,
        hardlinks: &mut BTreeMap<(u64, u64), Vec<u8>>,
        directories: &mut BTreeSet<(u64, u64)>,
    ) -> Result<(), String> {
        deadline(self.deadline)?;
        if depth > MAX_DIRECTORY_DEPTH {
            return Err("Directory depth exceeds 128.".into());
        }
        checked_path(&path, true)?;
        let metadata = directory.metadata().map_err(|error| error.to_string())?;
        if !directories.insert((metadata.dev(), metadata.ino())) {
            return Err("Directory tree contains a repeated directory or mount cycle.".into());
        }
        self.push_entry(Entry {
            path: path.clone(),
            kind: Kind::Directory,
            reported_bytes: metadata.len(),
            bytes: 0,
            attributes: Attributes::from(&metadata),
            target: None,
            stamp: managed::entry_stamp(&metadata),
            snapshot: None,
        })?;
        let mut names = Vec::new();
        for entry in fs::read_dir(descriptor_path(directory)).map_err(|error| error.to_string())? {
            deadline(self.deadline)?;
            *seen += 1;
            if *seen > MAX_DIRECTORY_ENTRIES {
                return Err("Directory tree exceeds 65,536 entries.".into());
            }
            let name = entry
                .map_err(|error| error.to_string())?
                .file_name()
                .into_vec();
            if !component(&name) {
                return Err("Invalid directory entry name.".into());
            }
            names.push(name);
        }
        names.sort();
        for name in names {
            deadline(self.deadline)?;
            let mut child = path.clone();
            if !child.is_empty() {
                child.push(b'/');
            }
            child.extend_from_slice(&name);
            checked_path(&child, false)?;
            let selected =
                fs::symlink_metadata(descriptor_path(directory).join(OsStr::from_bytes(&name)))
                    .map_err(|error| error.to_string())?;
            if selected.is_dir() {
                let opened = OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
                    .open(descriptor_path(directory).join(OsStr::from_bytes(&name)))
                    .map_err(|error| error.to_string())?;
                if managed::entry_stamp(&opened.metadata().map_err(|error| error.to_string())?)
                    != managed::entry_stamp(&selected)
                {
                    return Err("Directory source changed during capture.".into());
                }
                self.walk(&opened, child, depth + 1, seen, hardlinks, directories)?;
            } else if selected.is_file() {
                let mut input = open_file(&self.root, &child)?;
                let current = input.metadata().map_err(|error| error.to_string())?;
                if managed::entry_stamp(&current) != managed::entry_stamp(&selected) {
                    return Err("Directory source changed during capture.".into());
                }
                let key = (selected.dev(), selected.ino());
                if let Some(target) = hardlinks.get(&key) {
                    self.push_entry(Entry {
                        path: child,
                        kind: Kind::Hardlink,
                        reported_bytes: selected.len(),
                        bytes: 0,
                        attributes: Attributes::from(&selected),
                        target: Some(target.clone()),
                        stamp: managed::entry_stamp(&selected),
                        snapshot: None,
                    })?;
                    continue;
                }
                let snapshot = if selected.len() == 0 {
                    super::transfer::zero_length_snapshot(&mut input)?
                } else {
                    None
                };
                let bytes = snapshot
                    .as_ref()
                    .map_or(selected.len(), |bytes| bytes.len() as u64);
                self.file_bytes = self
                    .file_bytes
                    .checked_add(bytes)
                    .ok_or("Directory file size overflow.")?;
                if self.file_bytes > MAX_DIRECTORY_FILE_BYTES {
                    return Err("Directory contents exceed 512 MiB.".into());
                }
                let stored = if let Some(bytes) = snapshot {
                    Some(self.store_snapshot(&bytes)?)
                } else {
                    None
                };
                hardlinks.insert(key, child.clone());
                self.push_entry(Entry {
                    path: child,
                    kind: Kind::File,
                    reported_bytes: selected.len(),
                    bytes,
                    attributes: Attributes::from(&selected),
                    target: None,
                    stamp: managed::entry_stamp(&selected),
                    snapshot: stored,
                })?;
            } else if selected.file_type().is_symlink() {
                let target =
                    fs::read_link(descriptor_path(directory).join(OsStr::from_bytes(&name)))
                        .map_err(|error| error.to_string())?
                        .into_os_string()
                        .into_vec();
                safe_link(&child, &target)?;
                self.push_entry(Entry {
                    path: child,
                    kind: Kind::Symlink,
                    reported_bytes: selected.len(),
                    bytes: 0,
                    attributes: Attributes::from(&selected),
                    target: Some(target),
                    stamp: managed::entry_stamp(&selected),
                    snapshot: None,
                })?;
            } else {
                return Err("Directory tree contains a device, FIFO or socket.".into());
            }
        }
        Ok(())
    }
    fn store_snapshot(&mut self, bytes: &[u8]) -> Result<(String, String), String> {
        if self.snapshots.is_none() {
            let parent = File::open(std::env::temp_dir()).map_err(|error| error.to_string())?;
            let (temporary, directory) = private_staging(&parent, ".aether-directory-read-")
                .map_err(|error| error.to_string())?;
            self.snapshots = Some(SnapshotStore {
                _temporary: temporary,
                directory,
                _parent: parent,
            });
        }
        let store = self.snapshots.as_ref().unwrap();
        let name = format!("snapshot-{}", self.entries.len());
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(descriptor_path(&store.directory).join(&name))
            .map_err(|error| error.to_string())?;
        file.write_all(bytes).map_err(|error| error.to_string())?;
        let stamp = managed::entry_stamp(&file.metadata().map_err(|error| error.to_string())?);
        Ok((name, stamp))
    }
    pub fn total_bytes(&self) -> u64 {
        self.total
    }
    pub fn file_bytes(&self) -> u64 {
        self.file_bytes
    }
    pub fn entries(&self) -> u32 {
        self.entries.len() as u32
    }
    pub fn read_chunk(&mut self, maximum: usize) -> Result<Vec<u8>, String> {
        if maximum == 0 || maximum > super::transfer::STREAM_CHUNK_BYTES {
            return Err("Directory chunk exceeds the 64 KiB bound.".into());
        }
        let mut output = Vec::with_capacity(maximum);
        while output.len() < maximum {
            deadline(self.deadline)?;
            if self.control_offset < self.control.len() {
                let length = (self.control.len() - self.control_offset).min(maximum - output.len());
                output.extend_from_slice(
                    &self.control[self.control_offset..self.control_offset + length],
                );
                self.control_offset += length;
                continue;
            }
            if let Some(body) = &mut self.body {
                let length = body.left.min((maximum - output.len()) as u64) as usize;
                let start = output.len();
                output.resize(start + length, 0);
                body.file
                    .read_exact(&mut output[start..])
                    .map_err(|error| error.to_string())?;
                body.left -= length as u64;
                if body.left == 0 {
                    if managed::entry_stamp(
                        &body.file.metadata().map_err(|error| error.to_string())?,
                    ) != body.stamp
                    {
                        return Err("Directory source changed during transfer.".into());
                    }
                    self.body = None;
                }
                continue;
            }
            if let Some(record) = self.records.get(self.next_record) {
                self.next_record += 1;
                self.control = record.header.clone();
                self.control_offset = 0;
                let entry = &self.entries[record.entry];
                if !record.final_directory && entry.kind == Kind::File && entry.bytes > 0 {
                    let (file, stamp) = if let Some((name, stamp)) = &entry.snapshot {
                        let store = self.snapshots.as_ref().unwrap();
                        let file = OpenOptions::new()
                            .read(true)
                            .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
                            .open(descriptor_path(&store.directory).join(name))
                            .map_err(|error| error.to_string())?;
                        (file, stamp.clone())
                    } else {
                        (open_file(&self.root, &entry.path)?, entry.stamp.clone())
                    };
                    let metadata = file.metadata().map_err(|error| error.to_string())?;
                    if !metadata.is_file()
                        || metadata.len() != entry.bytes
                        || managed::entry_stamp(&metadata) != stamp
                    {
                        return Err("Directory source changed during transfer.".into());
                    }
                    self.body = Some(Body {
                        file,
                        left: entry.bytes,
                        stamp,
                    });
                }
                continue;
            }
            if !self.terminated {
                self.control = vec![0; 4];
                self.control_offset = 0;
                self.terminated = true;
                continue;
            }
            break;
        }
        self.position += output.len() as u64;
        if self.position > self.total {
            return Err("Directory encoder size mismatch.".into());
        }
        Ok(output)
    }
    pub fn verify(&self) -> Result<(), String> {
        self.verify_inner(false)
    }
    pub(super) fn verify_after_root_move(&self) -> Result<(), String> {
        self.verify_inner(true)
    }
    fn verify_inner(&self, moved: bool) -> Result<(), String> {
        for entry in &self.entries {
            deadline(self.deadline)?;
            let current = metadata_at(&self.root, &entry.path)?;
            let root_identity = moved
                && entry.path.is_empty()
                && current.dev() == self.root_metadata.dev()
                && current.ino() == self.root_metadata.ino()
                && current.mode() == self.root_metadata.mode()
                && current.uid() == self.root_metadata.uid()
                && current.gid() == self.root_metadata.gid()
                && Attributes::from(&current) == entry.attributes;
            if (!root_identity && managed::entry_stamp(&current) != entry.stamp)
                || current.len() != entry.reported_bytes
            {
                return Err("Directory source changed during transfer.".into());
            }
        }
        Ok(())
    }
}

#[derive(Clone, Copy)]
struct Node {
    kind: Kind,
    attributes: Attributes,
    finalized: bool,
}
struct WritingFile {
    file: File,
    left: u64,
    attributes: Attributes,
}
enum DecodePhase {
    Magic,
    Length,
    Header(usize),
    File(WritingFile),
    Done,
}
pub struct DirectoryDecoder {
    root: File,
    declared: u64,
    received: u64,
    file_bytes: u64,
    metadata_bytes: usize,
    nodes: BTreeMap<Vec<u8>, Node>,
    metadata_started: bool,
    phase: DecodePhase,
    control: Vec<u8>,
    digest: Sha256,
    deadline: Instant,
    preserve: bool,
}
fn attributes(file: &File, attributes: Attributes) -> Result<(), String> {
    let times = [
        libc::timespec {
            tv_sec: 0,
            tv_nsec: libc::UTIME_OMIT,
        },
        libc::timespec {
            tv_sec: attributes.modified_seconds,
            tv_nsec: attributes.modified_nanos as _,
        },
    ];
    // SAFETY: descriptor is live and times points to two valid timespec values.
    if unsafe { libc::futimens(file.as_raw_fd(), times.as_ptr()) } != 0 {
        return Err(std::io::Error::last_os_error().to_string());
    }
    file.set_permissions(fs::Permissions::from_mode(attributes.mode))
        .map_err(|error| error.to_string())?;
    if Attributes::from(&file.metadata().map_err(|error| error.to_string())?) != attributes {
        return Err("Destination filesystem cannot preserve directory entry attributes.".into());
    }
    Ok(())
}
impl DirectoryDecoder {
    pub fn new(root: &File, declared: u64, expires: Instant) -> Result<Self, String> {
        let metadata = root.metadata().map_err(|error| error.to_string())?;
        // SAFETY: geteuid only reads this process identity.
        if !metadata.is_dir()
            || metadata.uid() != unsafe { libc::geteuid() }
            || metadata.mode() & 0o777 != 0o700
            || fs::read_dir(descriptor_path(root))
                .map_err(|error| error.to_string())?
                .next()
                .is_some()
        {
            return Err("Directory extraction needs an empty private 0700 directory.".into());
        }
        if declared > MAX_DIRECTORY_BYTES {
            return Err("Directory bundle exceeds 544 MiB.".into());
        }
        Ok(Self {
            root: root.try_clone().map_err(|error| error.to_string())?,
            declared,
            received: 0,
            file_bytes: 0,
            metadata_bytes: 0,
            nodes: BTreeMap::new(),
            metadata_started: false,
            phase: DecodePhase::Magic,
            control: Vec::new(),
            digest: Sha256::new(),
            deadline: expires,
            preserve: false,
        })
    }
    pub fn feed(&mut self, mut bytes: &[u8]) -> Result<(), String> {
        deadline(self.deadline)?;
        self.received = self
            .received
            .checked_add(bytes.len() as u64)
            .ok_or("Directory bundle size overflow.")?;
        if self.received > self.declared {
            return Err("Directory bundle exceeds its declared size.".into());
        }
        self.digest.update(bytes);
        while !bytes.is_empty() {
            deadline(self.deadline)?;
            match &mut self.phase {
                DecodePhase::File(body) => {
                    let length = body.left.min(bytes.len() as u64) as usize;
                    body.file
                        .write_all(&bytes[..length])
                        .map_err(|error| error.to_string())?;
                    body.left -= length as u64;
                    bytes = &bytes[length..];
                    if body.left == 0 {
                        body.file.sync_all().map_err(|error| error.to_string())?;
                        attributes(&body.file, body.attributes)?;
                        self.phase = DecodePhase::Length;
                    }
                    continue;
                }
                DecodePhase::Done => {
                    return Err("Trailing bytes after directory bundle terminator.".into())
                }
                _ => {}
            }
            let need = match self.phase {
                DecodePhase::Magic => MAGIC.len(),
                DecodePhase::Length => 4,
                DecodePhase::Header(length) => length,
                _ => unreachable!(),
            };
            let length = (need - self.control.len()).min(bytes.len());
            self.control.extend_from_slice(&bytes[..length]);
            bytes = &bytes[length..];
            if self.control.len() < need {
                continue;
            }
            match self.phase {
                DecodePhase::Magic => {
                    if self.control != MAGIC {
                        return Err("Unsupported directory bundle format.".into());
                    }
                    self.phase = DecodePhase::Length;
                    self.control.clear();
                }
                DecodePhase::Length => {
                    let length = u32::from_le_bytes(self.control[..].try_into().unwrap()) as usize;
                    self.control.clear();
                    if length == 0 {
                        if self.nodes.is_empty()
                            || self
                                .nodes
                                .values()
                                .any(|node| node.kind == Kind::Directory && !node.finalized)
                        {
                            return Err("Incomplete directory metadata.".into());
                        }
                        self.phase = DecodePhase::Done;
                    } else {
                        if length > MAX_HEADER_BYTES {
                            return Err("Directory metadata record exceeds its bounds.".into());
                        }
                        self.metadata_bytes = self
                            .metadata_bytes
                            .checked_add(length + 4)
                            .ok_or("Directory metadata overflow.")?;
                        if self.metadata_bytes > MAX_DIRECTORY_METADATA_BYTES {
                            return Err("Directory metadata exceeds its bounds.".into());
                        }
                        self.phase = DecodePhase::Header(length);
                    }
                }
                DecodePhase::Header(_) => {
                    let header: Header = serde_json::from_slice(&self.control)
                        .map_err(|error| format!("Invalid directory metadata: {error}"))?;
                    self.control.clear();
                    self.entry(header)?;
                }
                _ => unreachable!(),
            }
        }
        Ok(())
    }
    fn entry(&mut self, header: Header) -> Result<(), String> {
        let path = decode_path(&header.path_b64, true)?;
        header.attributes.validate()?;
        let final_directory = header.kind == Kind::DirectoryMetadata;
        if self.metadata_started && !final_directory {
            return Err("Directory contents follow final metadata.".into());
        }
        if self.nodes.is_empty() && (!path.is_empty() || header.kind != Kind::Directory) {
            return Err("Directory bundle must start with its root.".into());
        }
        if !path.is_empty() {
            let (parent, _) = parent_bytes(&path);
            if !self
                .nodes
                .get(parent)
                .is_some_and(|node| node.kind == Kind::Directory && !node.finalized)
            {
                return Err(
                    "Directory entry traverses a link, missing or finalized parent.".into(),
                );
            }
        }
        if final_directory {
            self.metadata_started = true;
            if header.bytes != 0 || header.target_b64.is_some() {
                return Err("Invalid directory metadata payload.".into());
            }
            let node = self
                .nodes
                .get_mut(&path)
                .filter(|node| {
                    node.kind == Kind::Directory
                        && !node.finalized
                        && node.attributes == header.attributes
                })
                .ok_or("Invalid or duplicate directory finalization.")?;
            let directory = open_directory(&self.root, &path)?;
            attributes(&directory, header.attributes)?;
            node.finalized = true;
            self.phase = DecodePhase::Length;
            return Ok(());
        }
        if self.nodes.len() >= MAX_DIRECTORY_ENTRIES || self.nodes.contains_key(&path) {
            return Err("Duplicate or excessive directory entries.".into());
        }
        let (parent, name) = parent_bytes(&path);
        let parent = open_directory(&self.root, parent)?;
        let target = descriptor_path(&parent).join(OsStr::from_bytes(name));
        self.phase = DecodePhase::Length;
        match header.kind {
            Kind::Directory => {
                if header.bytes != 0 || header.target_b64.is_some() {
                    return Err("Invalid directory record.".into());
                }
                if !path.is_empty() {
                    fs::DirBuilder::new()
                        .mode(0o700)
                        .create(&target)
                        .map_err(|error| error.to_string())?;
                }
            }
            Kind::File => {
                if path.is_empty() || header.target_b64.is_some() {
                    return Err("Invalid regular file record.".into());
                }
                self.file_bytes = self
                    .file_bytes
                    .checked_add(header.bytes)
                    .ok_or("Directory file size overflow.")?;
                if self.file_bytes > MAX_DIRECTORY_FILE_BYTES {
                    return Err("Directory contents exceed 512 MiB.".into());
                }
                let file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .custom_flags(libc::O_NOFOLLOW | libc::O_CLOEXEC)
                    .open(target)
                    .map_err(|error| error.to_string())?;
                if header.bytes == 0 {
                    file.sync_all().map_err(|error| error.to_string())?;
                    attributes(&file, header.attributes)?;
                } else {
                    self.phase = DecodePhase::File(WritingFile {
                        file,
                        left: header.bytes,
                        attributes: header.attributes,
                    });
                }
            }
            Kind::Symlink | Kind::Hardlink => {
                if path.is_empty() || header.bytes != 0 {
                    return Err("Invalid directory link record.".into());
                }
                let encoded = header.target_b64.ok_or("Directory link target missing.")?;
                if encoded.len() > 4096_usize.div_ceil(3) * 4 {
                    return Err("Directory link target too long.".into());
                }
                let link = STANDARD
                    .decode(encoded)
                    .map_err(|_| "Invalid directory link encoding.")?;
                if header.kind == Kind::Symlink {
                    if header.attributes.mode != 0o777 {
                        return Err("Unsupported symbolic link permissions.".into());
                    }
                    safe_link(&path, &link)?;
                    symlink(OsStr::from_bytes(&link), &target)
                        .map_err(|error| error.to_string())?;
                    let name = CString::new(name).map_err(|error| error.to_string())?;
                    let times = [
                        libc::timespec {
                            tv_sec: 0,
                            tv_nsec: libc::UTIME_OMIT,
                        },
                        libc::timespec {
                            tv_sec: header.attributes.modified_seconds,
                            tv_nsec: header.attributes.modified_nanos as _,
                        },
                    ];
                    // SAFETY: parent/name/times are live; the final symlink is not followed.
                    if unsafe {
                        libc::utimensat(
                            parent.as_raw_fd(),
                            name.as_ptr(),
                            times.as_ptr(),
                            libc::AT_SYMLINK_NOFOLLOW,
                        )
                    } != 0
                    {
                        return Err(std::io::Error::last_os_error().to_string());
                    }
                    if Attributes::from(
                        &fs::symlink_metadata(&target).map_err(|error| error.to_string())?,
                    ) != header.attributes
                    {
                        return Err("Destination cannot preserve symbolic link attributes.".into());
                    }
                } else {
                    checked_path(&link, false)?;
                    if !self.nodes.get(&link).is_some_and(|node| {
                        matches!(node.kind, Kind::File | Kind::Hardlink)
                            && node.attributes == header.attributes
                    }) {
                        return Err(
                            "Directory hardlink target is unavailable or not a regular file."
                                .into(),
                        );
                    }
                    let (source_parent, source_name) = parent_bytes(&link);
                    let source_parent = open_directory(&self.root, source_parent)?;
                    fs::hard_link(
                        descriptor_path(&source_parent).join(OsStr::from_bytes(source_name)),
                        target,
                    )
                    .map_err(|error| error.to_string())?;
                }
            }
            Kind::DirectoryMetadata => unreachable!(),
        }
        self.nodes.insert(
            path,
            Node {
                kind: header.kind,
                attributes: header.attributes,
                finalized: false,
            },
        );
        Ok(())
    }
    pub fn finish(&self) -> Result<DirectorySummary, String> {
        deadline(self.deadline)?;
        if self.received != self.declared || !matches!(self.phase, DecodePhase::Done) {
            return Err("Directory bundle is incomplete.".into());
        }
        Ok(DirectorySummary {
            version: FileVersion {
                bytes: self.received as u32,
                sha256: format!("{:x}", self.digest.clone().finalize()),
            },
            file_bytes: self.file_bytes,
            entries: self.nodes.len() as u32,
        })
    }
    /// Keep original modes only after the private tree has been published.
    pub fn preserve_permissions(&mut self) {
        self.preserve = true;
    }
}
impl Drop for DirectoryDecoder {
    fn drop(&mut self) {
        if !self.preserve {
            let _ = prepare_directory_cleanup(&self.root);
        }
    }
}

/// Restore traversal permissions in an owned private extraction tree before
/// removing it. Links are left inert and never traversed.
pub fn prepare_directory_cleanup(root: &File) -> Result<(), String> {
    fn walk(root: &File, depth: usize, remaining: &mut usize) -> Result<(), String> {
        if depth > MAX_DIRECTORY_DEPTH || *remaining == 0 {
            return Err("Directory cleanup exceeds its bounds.".into());
        }
        *remaining -= 1;
        root.set_permissions(fs::Permissions::from_mode(0o700))
            .map_err(|error| error.to_string())?;
        for entry in fs::read_dir(descriptor_path(root)).map_err(|error| error.to_string())? {
            let entry = entry.map_err(|error| error.to_string())?;
            if entry
                .file_type()
                .map_err(|error| error.to_string())?
                .is_dir()
            {
                let path = descriptor_path(root).join(entry.file_name());
                fs::set_permissions(&path, fs::Permissions::from_mode(0o700))
                    .map_err(|error| error.to_string())?;
                let child = OpenOptions::new()
                    .read(true)
                    .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
                    .open(path)
                    .map_err(|error| error.to_string())?;
                walk(&child, depth + 1, remaining)?;
            }
        }
        Ok(())
    }
    let mut remaining = MAX_DIRECTORY_ENTRIES;
    walk(root, 0, &mut remaining)
}

pub fn encode_directory(
    source: &Path,
    output: &mut impl Write,
    deadline: Instant,
) -> Result<DirectorySummary, String> {
    let mut encoder = DirectoryEncoder::open(source, deadline)?;
    let mut digest = Sha256::new();
    let mut bytes = 0;
    loop {
        let chunk = encoder.read_chunk(super::transfer::STREAM_CHUNK_BYTES)?;
        if chunk.is_empty() {
            break;
        }
        output
            .write_all(&chunk)
            .map_err(|error| error.to_string())?;
        digest.update(&chunk);
        bytes += chunk.len() as u64;
    }
    encoder.verify()?;
    Ok(DirectorySummary {
        version: FileVersion {
            bytes: bytes as u32,
            sha256: format!("{:x}", digest.finalize()),
        },
        file_bytes: encoder.file_bytes(),
        entries: encoder.entries(),
    })
}
pub fn decode_directory(
    input: &mut impl Read,
    bytes: u64,
    root: &File,
    deadline: Instant,
) -> Result<DirectorySummary, String> {
    let mut decoder = DirectoryDecoder::new(root, bytes, deadline)?;
    let mut remaining = bytes;
    let mut chunk = vec![0; super::transfer::STREAM_CHUNK_BYTES];
    while remaining > 0 {
        let length = remaining.min(chunk.len() as u64) as usize;
        input
            .read_exact(&mut chunk[..length])
            .map_err(|error| error.to_string())?;
        decoder.feed(&chunk[..length])?;
        remaining -= length as u64;
    }
    let summary = decoder.finish()?;
    decoder.preserve_permissions();
    Ok(summary)
}

/// Atomically publish one staged tree without following or replacing a target.
pub fn publish(staging: &File, staged_name: &str, parent: &File, name: &str) -> Result<(), String> {
    if !super::valid_name(staged_name) || !super::valid_name(name) {
        return Err("Choose a single directory name.".into());
    }
    let from = CString::new(staged_name).map_err(|error| error.to_string())?;
    let to = CString::new(name).map_err(|error| error.to_string())?;
    // SAFETY: directory descriptors and both NUL-terminated names remain live.
    if unsafe {
        libc::renameat2(
            staging.as_raw_fd(),
            from.as_ptr(),
            parent.as_raw_fd(),
            to.as_ptr(),
            libc::RENAME_NOREPLACE,
        )
    } != 0
    {
        return Err(format!(
            "Could not create new SSH directory: {}",
            std::io::Error::last_os_error()
        ));
    }
    Ok(())
}

/// Local desktop convenience: extract privately and atomically publish a tree.
pub fn publish_directory_archive(
    input: &mut impl Read,
    bytes: u64,
    parent: &File,
    name: &str,
    expires: Instant,
) -> Result<DirectorySummary, String> {
    if !super::valid_name(name) {
        return Err("Choose a single directory name.".into());
    }
    let (_temporary, staging) = private_staging(parent, ".aether-directory-download-")
        .map_err(|error| error.to_string())?;
    fs::DirBuilder::new()
        .mode(0o700)
        .create(descriptor_path(&staging).join("entry"))
        .map_err(|error| error.to_string())?;
    let root = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(descriptor_path(&staging).join("entry"))
        .map_err(|error| error.to_string())?;
    let mut decoder = DirectoryDecoder::new(&root, bytes, expires)?;
    let mut remaining = bytes;
    let mut chunk = vec![0; super::transfer::STREAM_CHUNK_BYTES];
    while remaining > 0 {
        let length = remaining.min(chunk.len() as u64) as usize;
        input
            .read_exact(&mut chunk[..length])
            .map_err(|error| error.to_string())?;
        decoder.feed(&chunk[..length])?;
        remaining -= length as u64;
    }
    let summary = decoder.finish()?;
    deadline(expires)?;
    publish(&staging, "entry", parent, name)?;
    decoder.preserve_permissions();
    Ok(summary)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{io::Cursor, time::Duration};
    fn expires() -> Instant {
        Instant::now() + Duration::from_secs(60)
    }
    fn private() -> tempfile::TempDir {
        tempfile::Builder::new()
            .permissions(fs::Permissions::from_mode(0o700))
            .tempdir()
            .unwrap()
    }
    fn root_header(kind: Kind, mode: u32) -> Header {
        Header {
            path_b64: String::new(),
            kind,
            bytes: 0,
            attributes: Attributes {
                mode,
                modified_seconds: 1_700_000_000,
                modified_nanos: 123,
            },
            target_b64: None,
        }
    }
    fn child(path: &[u8], kind: Kind, bytes: u64, target: Option<&[u8]>) -> Header {
        Header {
            path_b64: STANDARD.encode(path),
            kind,
            bytes,
            attributes: Attributes {
                mode: if kind == Kind::Symlink { 0o777 } else { 0o600 },
                modified_seconds: 1_700_000_000,
                modified_nanos: 123,
            },
            target_b64: target.map(|target| STANDARD.encode(target)),
        }
    }
    fn bundle(headers: &[Header]) -> Vec<u8> {
        let mut bytes = MAGIC.to_vec();
        for header in headers {
            let json = serde_json::to_vec(header).unwrap();
            bytes.extend_from_slice(&(json.len() as u32).to_le_bytes());
            bytes.extend_from_slice(&json);
        }
        bytes.extend_from_slice(&[0; 4]);
        bytes
    }
    #[test]
    fn tree_roundtrip_preserves_binary_empty_dirs_raw_names_modes_times_and_links() {
        let source = private();
        fs::create_dir_all(source.path().join("nested/empty")).unwrap();
        fs::write(source.path().join("nested/run"), b"#!/bin/sh\nexit 0\n").unwrap();
        fs::set_permissions(
            source.path().join("nested/run"),
            fs::Permissions::from_mode(0o751),
        )
        .unwrap();
        fs::hard_link(
            source.path().join("nested/run"),
            source.path().join("hardlink"),
        )
        .unwrap();
        symlink("../hardlink", source.path().join("nested/link")).unwrap();
        let raw = OsStr::from_bytes(b"hidden-\xff.bin");
        fs::write(source.path().join(raw), vec![0xff; 2 * 1024 * 1024 + 17]).unwrap();
        fs::write(source.path().join(".hidden"), b"hidden data").unwrap();
        let mut archive = Vec::new();
        let first = encode_directory(source.path(), &mut archive, expires()).unwrap();
        assert_eq!(
            first.file_bytes,
            2 * 1024 * 1024 + 17 + b"#!/bin/sh\nexit 0\n".len() as u64 + 11
        );
        let destination = private();
        let root = File::open(destination.path()).unwrap();
        let decoded = decode_directory(
            &mut Cursor::new(&archive),
            archive.len() as u64,
            &root,
            expires(),
        )
        .unwrap();
        assert_eq!(decoded.version, first.version);
        assert_eq!(decoded.file_bytes, first.file_bytes);
        assert_eq!(decoded.entries, first.entries);
        assert!(destination.path().join("nested/empty").is_dir());
        assert_eq!(
            fs::read(destination.path().join(raw)).unwrap(),
            vec![0xff; 2 * 1024 * 1024 + 17]
        );
        assert_eq!(
            fs::metadata(destination.path().join("nested/run"))
                .unwrap()
                .mode()
                & 0o777,
            0o751
        );
        assert_eq!(
            fs::metadata(destination.path().join("nested/run"))
                .unwrap()
                .ino(),
            fs::metadata(destination.path().join("hardlink"))
                .unwrap()
                .ino()
        );
        assert_eq!(
            fs::read_link(destination.path().join("nested/link")).unwrap(),
            Path::new("../hardlink")
        );
        let mut replay = Vec::new();
        let second = encode_directory(destination.path(), &mut replay, expires()).unwrap();
        assert_eq!(archive, replay);
        assert_eq!(first.version, second.version);
    }
    #[test]
    fn malformed_bundles_never_traverse_outside_or_through_links() {
        let parent = private();
        let sentinel = parent.path().join("sentinel");
        fs::write(&sentinel, b"preserve").unwrap();
        let cases = vec![
            vec![
                root_header(Kind::Directory, 0o700),
                child(b"../sentinel", Kind::File, 0, None),
            ],
            vec![
                root_header(Kind::Directory, 0o700),
                child(b"/absolute", Kind::File, 0, None),
            ],
            vec![
                root_header(Kind::Directory, 0o700),
                child(b"link", Kind::Symlink, 0, Some(b"../sentinel")),
            ],
            vec![
                root_header(Kind::Directory, 0o700),
                child(b"link", Kind::Symlink, 0, Some(b"safe")),
                child(b"link/payload", Kind::File, 0, None),
            ],
            vec![
                root_header(Kind::Directory, 0o700),
                child(b"dup", Kind::File, 0, None),
                child(b"dup", Kind::File, 0, None),
            ],
            vec![
                root_header(Kind::Directory, 0o700),
                child(b"too-large", Kind::File, MAX_DIRECTORY_FILE_BYTES + 1, None),
            ],
        ];
        for headers in cases {
            let destination = private();
            let root = File::open(destination.path()).unwrap();
            let bytes = bundle(&headers);
            assert!(decode_directory(
                &mut Cursor::new(&bytes),
                bytes.len() as u64,
                &root,
                expires()
            )
            .is_err());
            assert_eq!(fs::read(&sentinel).unwrap(), b"preserve");
        }
        let destination = private();
        let root = File::open(destination.path()).unwrap();
        let mut bytes = MAGIC.to_vec();
        bytes.extend_from_slice(&u32::MAX.to_le_bytes());
        assert!(decode_directory(
            &mut Cursor::new(&bytes),
            bytes.len() as u64,
            &root,
            expires()
        )
        .is_err());
    }
    #[test]
    fn atomic_publication_collision_cleans_restrictive_private_tree() {
        let parent = private();
        let root = File::open(parent.path()).unwrap();
        fs::create_dir(parent.path().join("existing")).unwrap();
        fs::write(parent.path().join("existing/keep"), b"keep").unwrap();
        let bytes = bundle(&[
            root_header(Kind::Directory, 0),
            root_header(Kind::DirectoryMetadata, 0),
        ]);
        assert!(publish_directory_archive(
            &mut Cursor::new(&bytes),
            bytes.len() as u64,
            &root,
            "existing",
            expires()
        )
        .is_err());
        assert_eq!(
            fs::read(parent.path().join("existing/keep")).unwrap(),
            b"keep"
        );
        assert_eq!(fs::read_dir(parent.path()).unwrap().count(), 1);
    }
    #[test]
    fn source_changes_and_escaping_source_links_are_refused() {
        let source = private();
        fs::write(source.path().join("file"), b"before").unwrap();
        let encoder = DirectoryEncoder::open(source.path(), expires()).unwrap();
        fs::write(source.path().join("file"), b"after changed").unwrap();
        assert!(encoder.verify().is_err());
        symlink("/etc/passwd", source.path().join("external")).unwrap();
        assert!(DirectoryEncoder::open(source.path(), expires()).is_err());
    }
    #[test]
    fn decoder_can_split_every_framing_byte_and_detects_missing_tail() {
        let source = private();
        fs::write(source.path().join("f"), b"abc\0def").unwrap();
        let mut bytes = Vec::new();
        let expected = encode_directory(source.path(), &mut bytes, expires()).unwrap();
        let destination = private();
        let root = File::open(destination.path()).unwrap();
        let mut decoder = DirectoryDecoder::new(&root, bytes.len() as u64, expires()).unwrap();
        for byte in &bytes[..bytes.len() - 1] {
            decoder.feed(&[*byte]).unwrap();
        }
        assert!(decoder.finish().is_err());
        decoder.feed(&bytes[bytes.len() - 1..]).unwrap();
        assert_eq!(decoder.finish().unwrap().version, expected.version);
        decoder.preserve_permissions();
    }
}
