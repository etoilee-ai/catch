//! Size-bounded reads of files the caller has already authorized for preview.

use std::io::{self, Read};

/// The byte budget for text shown in a preview.
pub const TEXT_LIMIT: usize = 512 * 1024;

pub struct ReadPrefix {
    pub bytes: Vec<u8>,
    pub truncated: bool,
}

/// Reads at most one byte beyond the budget to tell a complete file from a clipped prefix.
pub fn read_prefix(source: impl Read, limit: usize) -> io::Result<ReadPrefix> {
    let mut bytes = Vec::new();
    let probe = u64::try_from(limit).unwrap_or(u64::MAX).saturating_add(1);
    source.take(probe).read_to_end(&mut bytes)?;
    let truncated = bytes.len() > limit;
    bytes.truncate(limit);
    Ok(ReadPrefix { bytes, truncated })
}
