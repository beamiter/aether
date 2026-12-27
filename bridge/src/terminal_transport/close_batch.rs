//! Exact kernel work evidence for a grouped close. Legacy single-close wire
//! remains unchanged; peers must negotiate both owner and relay capability.
use crate::{
    live::{CloseOutcome, CloseWork, LiveBridge},
    semantic::Attachment,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
pub const VERSION: u8 = 1;
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct WorkProof {
    pub work: CloseWork,
    pub identity: String,
}
pub fn valid_identity(identity: &str) -> bool {
    identity.len() == 64
        && identity
            .bytes()
            .all(|byte| byte.is_ascii_digit() || (b'a'..=b'f').contains(&byte))
}
pub(super) fn observe(bridge: &LiveBridge, owner: &Attachment) -> Result<WorkProof, String> {
    let (work, process) = LiveBridge::inspect_close_batch(&[(bridge, owner)])?.remove(0);
    let mut digest = Sha256::new();
    digest.update(b"Aether grouped close proof v1");
    digest.update(process.as_bytes());
    digest.update(work.reason.as_bytes());
    digest.update([u8::from(work.requires_confirmation)]);
    Ok(WorkProof {
        work,
        identity: format!("{:x}", digest.finalize()),
    })
}
pub(super) fn guard(
    bridge: &mut LiveBridge,
    owner: &Attachment,
    identity: &str,
    confirmed: bool,
) -> Result<CloseOutcome, String> {
    const CHANGED: &str = "Terminal work changed. No SSH terminal closed; prepare again.";
    if !valid_identity(identity) {
        return Err(CHANGED.into());
    }
    let proof = observe(bridge, owner)?;
    if proof.identity != identity {
        return Err(CHANGED.into());
    }
    bridge.close_guarded_for_batch(&proof.work, confirmed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn grouped_proof_keeps_the_v1_digest_and_requires_exact_confirmation() {
        let mut bridge = LiveBridge::local_desktop();
        let epoch = bridge
            .open_desktop_command(
                4,
                40,
                &["/bin/sleep".into(), "60".into()],
                std::path::Path::new("/"),
                None,
                "test",
            )
            .unwrap();
        let owner = bridge.attachment(epoch).unwrap();
        let proof = observe(&bridge, &owner).unwrap();
        let mut digest = Sha256::new();
        digest.update(b"Aether grouped close proof v1");
        digest.update(bridge.close_work_identity(&owner).unwrap().as_bytes());
        digest.update(b"explicit_command");
        digest.update([1]);
        assert_eq!(VERSION, 1);
        assert_eq!(proof.identity, format!("{:x}", digest.finalize()));
        let encoded = serde_json::to_vec(&proof).unwrap();
        let decoded: WorkProof = serde_json::from_slice(&encoded).unwrap();
        assert_eq!(decoded.work.owner, owner);
        assert!(guard(&mut bridge, &owner, &"0".repeat(64), true).is_err());
        assert!(
            !guard(&mut bridge, &owner, &decoded.identity, false)
                .unwrap()
                .closed
        );
        assert!(
            guard(&mut bridge, &owner, &decoded.identity, true)
                .unwrap()
                .closed
        );
    }
}
