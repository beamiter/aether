//! Edit one remote host while retaining the rest of the user's TOML document.
use super::Profile;
use serde::{de::IntoDeserializer, Deserialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File, OpenOptions},
    io::{self, Read, Write},
    os::unix::{
        fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt},
        io::AsRawFd,
    },
    path::{Path, PathBuf},
};
use toml_edit::{ArrayOfTables, DocumentMut, Item, Table, Value};

const KEY: &str = "remote_hosts";
const MAX_BYTES: usize = 2 * 1024 * 1024;
pub(super) const MAX_HOSTS: usize = 128;
const MAX_VISIBLE: usize = 256;
const TOO_LARGE: &str = "Remote hosts configuration exceeds 2 MiB.";
const STALE: &str = "Remote hosts changed. Reload the list before saving.";
const BAD_LIST: &str = "Expected an array of [[remote_hosts]] tables.";
const BAD_INDEX: &str = "Choose a listed remote host.";
const STORAGE_ERROR: &str = "Cannot update the remote hosts configuration.";

#[derive(Debug)]
pub(super) struct Snapshot {
    pub revision: String,
    pub total: usize,
    pub entries: Vec<Option<Profile>>,
}

pub(super) fn path() -> Result<PathBuf, String> {
    let base = std::env::var_os("XDG_CONFIG_HOME")
        .map(PathBuf::from)
        .filter(|base| base.is_absolute())
        .or_else(|| {
            std::env::var_os("HOME")
                .map(PathBuf::from)
                .filter(|home| home.is_absolute())
                .map(|home| home.join(".config"))
        })
        .ok_or("Cannot locate the user configuration directory.")?;
    Ok(base.join("aether/remote-hosts.toml"))
}

fn directory(path: &Path) -> io::Result<File> {
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
        .open(path)?;
    verify_owner(&file.metadata()?)?;
    Ok(file)
}

fn verify_owner(info: &fs::Metadata) -> io::Result<()> {
    // SAFETY: geteuid has no preconditions and only reads process credentials.
    if info.uid() != unsafe { libc::geteuid() } || info.mode() & 0o002 != 0 {
        return Err(io::ErrorKind::PermissionDenied.into());
    }
    Ok(())
}

// Keep the lock, temp file and rename anchored to the same directory inode.
fn anchored(dir: &File, path: &Path) -> Result<PathBuf, String> {
    let root = PathBuf::from(format!("/proc/self/fd/{}", dir.as_raw_fd()));
    Ok(root.join(path.file_name().ok_or(STORAGE_ERROR)?))
}

fn contents(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let file = match OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC | libc::O_NOCTTY)
        .open(path)
    {
        Ok(file) => file,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(error) => return Err(format!("Cannot open the remote hosts file: {error}")),
    };
    let info = file
        .metadata()
        .map_err(|_| "Cannot inspect the remote hosts file.")?;
    if !info.is_file() || info.nlink() != 1 || verify_owner(&info).is_err() {
        return Err("Remote hosts must be a regular file owned by the current user without other links or public write permission.".into());
    }
    if info.len() > MAX_BYTES as u64 {
        return Err(TOO_LARGE.into());
    }
    let mut bytes = Vec::new();
    file.take(MAX_BYTES as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "Cannot read the remote hosts file.")?;
    if bytes.len() > MAX_BYTES {
        return Err(TOO_LARGE.into());
    }
    Ok(Some(bytes))
}

fn revision(bytes: Option<&[u8]>) -> String {
    // A missing file and a newly created empty file must have different
    // revisions. 0xff alone can never be a valid UTF-8 TOML document.
    format!("{:x}", Sha256::digest(bytes.unwrap_or(&[0xff])))
}

fn parse(bytes: Option<&[u8]>) -> Result<DocumentMut, String> {
    let text = std::str::from_utf8(bytes.unwrap_or_default())
        .map_err(|_| "Remote hosts configuration must be UTF-8.")?;
    text.parse().map_err(|_: toml_edit::TomlError| {
        "Cannot parse remote-hosts.toml. Fix the TOML before editing hosts.".into()
    })
}

fn count(list: &Item) -> Result<usize, String> {
    match list {
        Item::ArrayOfTables(rows) => Ok(rows.len()),
        Item::Value(Value::Array(rows)) => Ok(rows.len()),
        _ => Err(BAD_LIST.into()),
    }
}

fn decode(row: &Item) -> Option<Profile> {
    row.as_table_like()?;
    Profile::deserialize(row.clone().into_value().ok()?.into_deserializer()).ok()
}

fn snapshot(document: &DocumentMut, bytes: Option<&[u8]>) -> Result<Snapshot, String> {
    let total = document.get(KEY).map(count).transpose()?.unwrap_or(0);
    let entries = (0..total.min(MAX_VISIBLE))
        .map(|index| decode(&document[KEY][index]))
        .collect();
    Ok(Snapshot {
        revision: revision(bytes),
        total,
        entries,
    })
}

pub(super) fn read(path: &Path) -> Result<Snapshot, String> {
    let parent = path.parent().ok_or(STORAGE_ERROR)?;
    let bytes = match directory(parent) {
        Ok(dir) => contents(&anchored(&dir, path)?)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(format!("Cannot open the remote hosts directory: {error}")),
    };
    let document = parse(bytes.as_deref())?;
    snapshot(&document, bytes.as_deref())
}

fn encoded(profile: &Profile) -> Result<Table, String> {
    toml_edit::ser::to_document(profile)
        .map(DocumentMut::into_table)
        .map_err(|_| "Cannot encode the remote host.".into())
}

fn update(row: &mut Item, replacement: Table) -> Result<(), String> {
    let previous = decode(row).as_ref().map(encoded).transpose()?;
    let Some(table) = row.as_table_like_mut() else {
        // Repair a scalar in a hand-authored inline array in place.
        let old = row.as_value_mut().ok_or(BAD_LIST)?;
        let mut next = Value::InlineTable(replacement.into_inline_table());
        *next.decor_mut() = old.decor().clone();
        *old = next;
        return Ok(());
    };
    // These are the only optional Profile fields. An omitted value explicitly
    // clears the field, while unknown fields are never removed.
    for key in ["user", "session", "deploy_artifact"] {
        if !replacement.contains_key(key) {
            table.remove(key);
        }
    }
    for (key, mut next) in replacement {
        if previous
            .as_ref()
            .and_then(|old| old.get(&key))
            .is_some_and(|old| old.to_string() == next.to_string())
        {
            continue;
        }
        if let Some(slot) = table.get_mut(&key) {
            // Keep the existing key, whitespace and end-of-line comment.
            if let (Some(old), Some(new)) = (slot.as_value(), next.as_value_mut()) {
                *new.decor_mut() = old.decor().clone();
            }
            *slot = next;
        } else {
            table.insert(&key, next);
        }
    }
    Ok(())
}

pub(super) fn save(
    path: &Path,
    revision: &str,
    index: Option<usize>,
    profile: &Profile,
) -> Result<Snapshot, String> {
    edit(path, revision, index, Some(profile))
}

pub(super) fn delete(path: &Path, revision: &str, index: usize) -> Result<Snapshot, String> {
    edit(path, revision, Some(index), None)
}

fn change(list: &mut Item, index: Option<usize>, profile: Option<&Profile>) -> Result<(), String> {
    let total = count(list)?;
    if index.is_some_and(|i| i >= total.min(MAX_VISIBLE)) {
        return Err(BAD_INDEX.into());
    }
    match (index, profile) {
        (Some(i), Some(profile)) => update(&mut list[i], encoded(profile)?)?,
        (Some(i), None) => match list {
            Item::ArrayOfTables(rows) => {
                rows.remove(i);
            }
            Item::Value(Value::Array(rows)) => {
                rows.remove(i);
            }
            _ => return Err(BAD_LIST.into()),
        },
        (None, Some(profile)) => {
            if total >= MAX_HOSTS {
                return Err("Remove hosts before adding more. The limit is 128.".into());
            }
            let row = encoded(profile)?;
            match list {
                Item::ArrayOfTables(rows) => rows.push(row),
                Item::Value(Value::Array(rows)) => rows.push(row.into_inline_table()),
                _ => return Err(BAD_LIST.into()),
            }
        }
        (None, None) => return Err(BAD_INDEX.into()),
    }
    Ok(())
}

// toml_edit attaches a file header to the first table, or to the trailing
// trivia of a comment-only file. Keep that header when the table goes away
// or when a user adds their first host.
fn header(document: &mut DocumentMut, before: &[u8], deleting_first: bool) -> String {
    if document.is_empty() {
        let mut comments = document.trailing().as_str().unwrap_or_default().to_owned();
        document.set_trailing("");
        if !comments.is_empty() && !comments.ends_with('\n') {
            comments.push('\n');
        }
        return comments;
    }
    if !deleting_first {
        return String::new();
    }
    document
        .get(KEY)
        .and_then(|list| list.get(0))
        .and_then(Item::as_table)
        .and_then(|table| table.decor().prefix())
        .and_then(|prefix| prefix.as_str())
        .filter(|prefix| before.starts_with(prefix.as_bytes()))
        .unwrap_or_default()
        .to_owned()
}

fn publish(
    dir: &File,
    parent: &Path,
    target: &Path,
    before: Option<&[u8]>,
    next: &[u8],
) -> Result<(), String> {
    let mut stage = tempfile::NamedTempFile::new_in(target.parent().ok_or(STORAGE_ERROR)?)
        .map_err(|_| STORAGE_ERROR)?;
    stage
        .as_file()
        .set_permissions(fs::Permissions::from_mode(0o600))
        .map_err(|_| STORAGE_ERROR)?;
    stage.write_all(next).map_err(|_| STORAGE_ERROR)?;
    stage.as_file().sync_all().map_err(|_| STORAGE_ERROR)?;
    // An external text editor may not cooperate with our advisory lock.
    // Check both the destination directory and the complete original bytes.
    let opened = dir.metadata().map_err(|_| STORAGE_ERROR)?;
    let live = fs::symlink_metadata(parent).map_err(|_| STALE)?;
    if (opened.dev(), opened.ino()) != (live.dev(), live.ino())
        || contents(target)?.as_deref() != before
    {
        return Err(STALE.into());
    }
    if before.is_none() {
        stage.persist_noclobber(target).map_err(|error| {
            if error.error.kind() == io::ErrorKind::AlreadyExists {
                STALE
            } else {
                STORAGE_ERROR
            }
        })?;
    } else {
        stage.persist(target).map_err(|_| STORAGE_ERROR)?;
    }
    dir.sync_all().map_err(|_| {
        "Remote hosts were replaced but directory sync failed. Reload the list.".into()
    })
}

fn edit(
    path: &Path,
    expected: &str,
    index: Option<usize>,
    profile: Option<&Profile>,
) -> Result<Snapshot, String> {
    let parent = path.parent().ok_or(STORAGE_ERROR)?;
    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(parent)
        .map_err(|_| STORAGE_ERROR)?;
    let dir = directory(parent).map_err(|_| STORAGE_ERROR)?;
    // flock on the directory survives file replacement and needs no lock
    // file that could be unlinked by a concurrent editor.
    dir.try_lock()
        .map_err(|_| "Remote hosts are being updated. Reload and try again.")?;
    let result = (|| {
        let target = anchored(&dir, path)?;
        let before = contents(&target)?;
        if revision(before.as_deref()) != expected {
            return Err(STALE.into());
        }
        let mut document = parse(before.as_deref())?;
        let mut next = header(
            &mut document,
            before.as_deref().unwrap_or_default(),
            index == Some(0) && profile.is_none(),
        );
        let list = document
            .entry(KEY)
            .or_insert(Item::ArrayOfTables(ArrayOfTables::new()));
        change(list, index, profile)?;
        next.push_str(&document.to_string());
        if next.len() > MAX_BYTES {
            return Err(TOO_LARGE.into());
        }
        drop(document);
        let snapshot = snapshot(&parse(Some(next.as_bytes()))?, Some(next.as_bytes()))?;
        publish(&dir, parent, &target, before.as_deref(), next.as_bytes())?;
        Ok(snapshot)
    })();
    // A child forked by the terminal may briefly inherit this descriptor.
    let _ = dir.unlock();
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{os::unix::fs::symlink, sync::Barrier};

    fn fixture() -> (tempfile::TempDir, PathBuf) {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("remote-hosts.toml");
        (temp, path)
    }

    fn host(name: &str) -> Profile {
        Profile {
            name: name.into(),
            host: "example.test".into(),
            user: Some("user".into()),
            docker: false,
            remote_shell: "jsh".into(),
            session: Some("shared".into()),
            ssh_args: vec!["-p".into(), "2222".into()],
            deploy: "persist".into(),
            deploy_artifact: Some("/opt/jsh".into()),
            connection: "jsh".into(),
        }
    }

    #[test]
    fn missing_read_creates_nothing_and_first_save_is_private() {
        let (temp, _) = fixture();
        let path = temp.path().join("aether/remote-hosts.toml");
        let empty = read(&path).unwrap();
        assert_eq!(empty.total, 0);
        assert!(empty.entries.is_empty());
        assert!(!path.parent().unwrap().exists());
        let profile = host("测试");
        let saved = save(&path, &empty.revision, None, &profile).unwrap();
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("[[remote_hosts]]"));
        assert_eq!(
            saved.revision,
            format!("{:x}", Sha256::digest(text.as_bytes()))
        );
        assert_eq!(fs::metadata(&path).unwrap().mode() & 0o777, 0o600);
        assert_eq!(saved.entries, vec![Some(profile)]);
        assert_eq!(read(&path).unwrap().entries, saved.entries);
        let cleared = delete(&path, &saved.revision, 0).unwrap();
        assert_eq!(cleared.total, 0);
        assert_eq!(read(&path).unwrap().revision, cleared.revision);
    }

    #[test]
    fn file_header_survives_adding_and_removing_the_only_host() {
        let (_temp, path) = fixture();
        fs::write(&path, "# shared notes").unwrap();
        let empty = read(&path).unwrap();
        let saved = save(&path, &empty.revision, None, &host("First")).unwrap();
        assert!(fs::read_to_string(&path)
            .unwrap()
            .starts_with("# shared notes\n[[remote_hosts]]"));
        delete(&path, &saved.revision, 0).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "# shared notes\n");
    }

    #[test]
    fn replacing_the_parent_directory_cancels_publication() {
        let (temp, _) = fixture();
        let parent = temp.path().join("aether");
        let path = parent.join("remote-hosts.toml");
        fs::create_dir(&parent).unwrap();
        let dir = directory(&parent).unwrap();
        let target = anchored(&dir, &path).unwrap();
        let moved = temp.path().join("old");
        fs::rename(&parent, &moved).unwrap();
        fs::create_dir(&parent).unwrap();
        assert_eq!(
            publish(&dir, &parent, &target, None, b"# stale").unwrap_err(),
            STALE
        );
        assert!(!path.exists());
        assert_eq!(fs::read_dir(moved).unwrap().count(), 0);
    }

    #[test]
    fn edit_preserves_comments_unknown_fields_order_and_invalid_siblings() {
        let (_temp, path) = fixture();
        let text = r#"# user's notes
unrelated = 7 # keep
[[remote_hosts]] # first host
name = 'Old' # rename
host = 'example.test'
user = 'old'
session = 'old'
deploy_artifact = '/old'
ssh_args = ['-p', '2222'] # custom spacing
future = { mode = 'test' }
[remote_hosts.extra]
keep = 1

[[remote_hosts]] # malformed sibling
name = 'Bad'
host = 42 # edit later
hint = 'preserve'

[editor]
width = 13
"#;
        fs::write(&path, text).unwrap();
        let before = read(&path).unwrap();
        assert_eq!(before.entries.len(), 2);
        assert!(before.entries[1].is_none());
        let mut edited = before.entries[0].clone().unwrap();
        edited.name = "New".into();
        edited.user = None;
        edited.session = None;
        edited.deploy_artifact = None;
        let saved = save(&path, &before.revision, Some(0), &edited).unwrap();
        let persisted = fs::read_to_string(&path).unwrap();
        for keep in [
            "# user's notes",
            "unrelated = 7 # keep",
            "[[remote_hosts]] # first host",
            "name = \"New\" # rename",
            "host = 'example.test'",
            "ssh_args = ['-p', '2222'] # custom spacing",
            "future = { mode = 'test' }",
            "[remote_hosts.extra]\nkeep = 1",
            "[[remote_hosts]] # malformed sibling\nname = 'Bad'\nhost = 42 # edit later",
            "[editor]\nwidth = 13",
        ] {
            assert!(persisted.contains(keep), "missing {keep:?} in {persisted}");
        }
        assert_eq!(
            read(&path).unwrap().entries,
            vec![Some(edited.clone()), None]
        );
        let repaired = host("Repaired");
        let fixed = save(&path, &saved.revision, Some(1), &repaired).unwrap();
        assert_eq!(
            read(&path).unwrap().entries,
            vec![Some(edited), Some(repaired.clone())]
        );
        assert!(fs::read_to_string(&path)
            .unwrap()
            .contains("hint = 'preserve'"));
        delete(&path, &fixed.revision, 0).unwrap();
        assert_eq!(read(&path).unwrap().entries, vec![Some(repaired)]);
    }

    #[test]
    fn inline_arrays_allow_repair_or_removal_of_invalid_entries() {
        let (_temp, path) = fixture();
        let original = "remote_hosts = [ { name = 'One', host = 'one', custom = 'tag' }, 7, { ssh_args = [1] } ] # end\n";
        fs::write(&path, original).unwrap();
        let before = read(&path).unwrap();
        assert!(before.entries[0].is_some());
        assert_eq!(before.entries[1..], [None, None]);
        let fixed = save(&path, &before.revision, Some(1), &host("Two")).unwrap();
        let deleted = delete(&path, &fixed.revision, 2).unwrap();
        let changed = save(&path, &deleted.revision, Some(0), &host("Updated")).unwrap();
        assert_eq!(
            changed.entries,
            vec![Some(host("Updated")), Some(host("Two"))]
        );
        assert_eq!(read(&path).unwrap().entries, changed.entries);
        let text = fs::read_to_string(&path).unwrap();
        assert!(text.contains("custom = 'tag'"));
        assert!(text.contains("# end"));
    }

    #[test]
    fn add_cap_does_not_prevent_edit_delete_or_recovery_of_an_oversized_list() {
        let (_temp, path) = fixture();
        let library = |count: usize| {
            (0..count)
                .map(|i| format!("[[remote_hosts]]\nname = 'Entry {i}'\nhost = 'server'\n"))
                .collect::<String>()
        };
        fs::write(&path, library(127)).unwrap();
        let before = read(&path).unwrap();
        let full = save(&path, &before.revision, None, &host("Last")).unwrap();
        assert_eq!(full.total, 128);
        assert!(save(&path, &full.revision, None, &host("Extra")).is_err());
        let text = library(257);
        fs::write(&path, &text).unwrap();
        let over = read(&path).unwrap();
        assert_eq!(over.total, 257);
        assert_eq!(over.entries.len(), 256);
        assert!(save(&path, &over.revision, None, &host("Extra")).is_err());
        assert!(save(&path, &over.revision, Some(256), &host("Hidden")).is_err());
        assert!(delete(&path, &over.revision, 256).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), text);
        let edited = save(&path, &over.revision, Some(255), &host("Updated")).unwrap();
        assert_eq!(edited.total, 257);
        let removed = delete(&path, &edited.revision, 0).unwrap();
        assert_eq!(removed.total, 256);
        assert_eq!(removed.entries[254], Some(host("Updated")));
        assert_eq!(removed.entries[255].as_ref().unwrap().name, "Entry 256");
        assert_eq!(read(&path).unwrap().entries, removed.entries);
    }

    #[test]
    fn stale_revisions_cannot_replace_external_edits_even_when_only_comments_changed() {
        let (_temp, path) = fixture();
        let missing = read(&path).unwrap();
        fs::write(&path, "").unwrap();
        assert_eq!(
            save(&path, &missing.revision, None, &host("New")).unwrap_err(),
            STALE
        );
        let empty = read(&path).unwrap();
        let saved = save(&path, &empty.revision, None, &host("One")).unwrap();
        let manual = format!("# local edit\n{}", fs::read_to_string(&path).unwrap());
        fs::write(&path, &manual).unwrap();
        assert_eq!(delete(&path, &saved.revision, 0).unwrap_err(), STALE);
        assert_eq!(
            save(&path, &saved.revision, Some(0), &host("Two")).unwrap_err(),
            STALE
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), manual);
    }

    #[test]
    fn concurrent_writers_cannot_publish_the_same_revision_twice() {
        let (temp, path) = fixture();
        let revision = read(&path).unwrap().revision;
        let lease = File::open(temp.path()).unwrap();
        lease.try_lock().unwrap();
        assert!(save(&path, &revision, None, &host("Busy")).is_err());
        lease.unlock().unwrap();
        assert!(!path.exists());
        let barrier = Barrier::new(2);
        let publish = |name| {
            barrier.wait();
            save(&path, &revision, None, &host(name))
        };
        std::thread::scope(|scope| {
            let one = scope.spawn(|| publish("One"));
            let two = scope.spawn(|| publish("Two"));
            assert_ne!(one.join().unwrap().is_ok(), two.join().unwrap().is_ok());
        });
        assert_eq!(read(&path).unwrap().total, 1);
        assert_eq!(fs::read_dir(temp.path()).unwrap().count(), 1);
    }

    #[test]
    fn links_special_files_and_linked_parents_are_never_followed() {
        let (temp, path) = fixture();
        let missing = read(&path).unwrap();
        let target = temp.path().join("other");
        fs::write(&target, "# unrelated").unwrap();
        let refuse = |path: &Path| {
            assert!(read(path).is_err());
            assert!(save(path, &missing.revision, None, &host("New")).is_err());
        };
        symlink(&target, &path).unwrap();
        refuse(&path);
        fs::remove_file(&path).unwrap();
        fs::hard_link(&target, &path).unwrap();
        refuse(&path);
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        refuse(&path);
        let alias = temp.path().join("alias");
        symlink(temp.path(), &alias).unwrap();
        refuse(&alias.join("other"));
        let socket = temp.path().join("socket");
        let _listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        refuse(&socket);
        assert_eq!(fs::read_to_string(target).unwrap(), "# unrelated");
    }

    #[test]
    fn malformed_or_oversized_documents_and_oversized_edits_leave_disk_unchanged() {
        let (_temp, path) = fixture();
        for invalid in [
            b"remote_hosts = 42".as_slice(),
            b"remote_hosts = [",
            b"\xff",
        ] {
            fs::write(&path, invalid).unwrap();
            assert!(read(&path).is_err());
            assert!(save(&path, &revision(Some(invalid)), None, &host("Replace")).is_err());
            assert_eq!(fs::read(&path).unwrap(), invalid);
        }
        let limit = "#".repeat(MAX_BYTES);
        fs::write(&path, &limit).unwrap();
        let full = read(&path).unwrap();
        assert_eq!(
            save(&path, &full.revision, None, &host("Extra")).unwrap_err(),
            TOO_LARGE
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), limit);
        fs::write(&path, "#".repeat(MAX_BYTES + 1)).unwrap();
        assert_eq!(read(&path).unwrap_err(), TOO_LARGE);
    }
}
