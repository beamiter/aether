//! Passive frame observation leaves the writer's delivery and input state alone.
use crate::{semantic::Attachment, WireFrame};
use serde::{Deserialize, Serialize};
pub const VERSION: u8 = 1;
#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Observation<F = WireFrame> {
    pub owner: Attachment,
    pub frame: Option<F>,
}
