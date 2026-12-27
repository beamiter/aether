//! Nonblocking, scoped lock for an already validated state directory.
use std::fs::{File, TryLockError};

pub(crate) struct DirectoryLock(File);

impl DirectoryLock {
    pub(crate) fn try_acquire(directory: File) -> Result<Self, TryLockError> {
        directory.try_lock()?;
        Ok(Self(directory))
    }

    pub(crate) fn sync_all(&self) -> std::io::Result<()> {
        self.0.sync_all()
    }
}

impl Drop for DirectoryLock {
    fn drop(&mut self) {
        // A concurrently launched PTY can inherit a duplicate between fork
        // and exec. Closing only our descriptor would leave the next editor
        // locked out after this transaction has already finished.
        let _ = self.0.unlock();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finishing_a_save_releases_the_lock_even_with_a_duplicated_descriptor() {
        let dir = tempfile::tempdir().unwrap();
        let acquire = || DirectoryLock::try_acquire(File::open(dir.path()).unwrap());
        let writer = acquire().unwrap();
        let inherited = writer.0.try_clone().unwrap();
        assert!(acquire().is_err());
        drop(writer);
        let next = acquire().unwrap();
        drop(inherited);
        assert!(acquire().is_err());
        drop(next);
        assert!(acquire().is_ok());
    }
}
