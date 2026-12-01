//! Read-only kernel cwd observation for an exact remote terminal attachment.
use crate::{live::LiveBridge, remote_files, semantic::Attachment};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    os::{fd::AsRawFd, unix::fs::MetadataExt},
};

pub const VERSION: u8 = 1;
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct Observation {
    pub owner: Attachment,
    pub path: String,
    pub stamp: String,
}
impl Observation {
    pub fn validate(&self, owner: &Attachment) -> Result<(), String> {
        if &self.owner != owner
            || !self.path.starts_with('/')
            || self.path.len() > crate::file_reference::MAX_FILE_REFERENCE_PATH_BYTES
            || self
                .path
                .split('/')
                .filter(|part| !part.is_empty())
                .any(|part| !remote_files::valid_name(part))
            || !remote_files::valid_stamp(&self.stamp)
        {
            return Err("Invalid SSH terminal directory observation.".into());
        }
        Ok(())
    }
}
pub(super) fn observe(bridge: &LiveBridge, owner: &Attachment) -> Result<Observation, String> {
    let directory = bridge.pin_shell_directory(owner)?;
    from_pin(owner, &directory)
}
pub(super) fn from_pin(
    owner: &Attachment,
    directory: &std::fs::File,
) -> Result<Observation, String> {
    if directory
        .metadata()
        .map_err(|error| error.to_string())?
        .nlink()
        == 0
    {
        return Err("SSH terminal directory is no longer linked.".into());
    }
    let path = fs::read_link(format!("/proc/self/fd/{}", directory.as_raw_fd()))
        .map_err(|error| error.to_string())?
        .into_os_string()
        .into_string()
        .map_err(|_| "SSH terminal directory cannot be represented by Files.")?;
    let result = Observation {
        owner: owner.clone(),
        path,
        stamp: remote_files::local_folder_stamp(directory)?,
    };
    result.validate(owner)?;
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{
        ffi::OsString,
        time::{Duration, Instant},
    };
    #[test]
    fn kernel_directory_ignores_output_claims_and_requires_exact_attachment() {
        let root = tempfile::tempdir().unwrap();
        let decoy = tempfile::tempdir().unwrap();
        let program = format!(
            "import os,time; os.write(1,b'\\x1b]7;file://wrong{}\\x07READY'); time.sleep(30)",
            decoy.path().display()
        );
        let argv = [
            OsString::from("/usr/bin/python3"),
            OsString::from("-c"),
            OsString::from(program),
        ];
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_command(8, 80, &argv, root.path(), None, "test")
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        let limit = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(frame) = bridge.poll(epoch).unwrap() {
                let text = frame
                    .rows
                    .iter()
                    .flat_map(|row| row.iter())
                    .map(|cell| cell.text.as_str())
                    .collect::<String>();
                bridge.acknowledge(epoch, frame.revision).unwrap();
                if text.contains("READY") {
                    break;
                }
            }
            assert!(Instant::now() < limit);
            std::thread::sleep(Duration::from_millis(1));
        }
        let observed = observe(&bridge, &owner).unwrap();
        assert_eq!(observed.path, root.path().to_str().unwrap());
        assert_eq!(
            observed.stamp,
            remote_files::local_folder_stamp(&fs::File::open(root.path()).unwrap()).unwrap()
        );
        let mut stale = owner.clone();
        stale.generation += 1;
        assert!(observe(&bridge, &stale).is_err());
        bridge.close(epoch).unwrap();
        assert!(observe(&bridge, &owner).is_err());
    }
}
