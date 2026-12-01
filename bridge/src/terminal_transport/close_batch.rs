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
    let work = bridge.close_work(owner)?;
    let process = bridge.close_work_identity(owner)?;
    let after = bridge.close_work(owner)?;
    if work.reason != after.reason || work.requires_confirmation != after.requires_confirmation {
        return Err("Terminal work changed during grouped close inspection.".into());
    }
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
    if !valid_identity(identity) || observe(bridge, owner)?.identity != identity {
        return Err("Terminal work changed. No SSH terminal closed; prepare again.".into());
    }
    bridge.close_guarded(owner, confirmed)
}
