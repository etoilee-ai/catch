//! The stored evidence behind an artifact, reusing file-history visibility and rename rules.

use std::cmp::Reverse;

use catch_domain::{ArtifactHistory, ArtifactWrite, ArtifactWriteAction, FileChange, WriteRecord};
use catch_store::{FileKey, Reader, StoreError};

const LIMIT: usize = 50;

#[cfg(test)]
mod tests;

pub fn artifact_history(reader: &Reader, path: &str) -> Result<ArtifactHistory, StoreError> {
    let RecentWrites { writes, left_out, more } = recent_writes(reader, path)?;
    Ok(ArtifactHistory { writes: writes.into_iter().map(|(write, _)| write).collect(), left_out, more })
}

/// Keep source coordinates inside the core. Only these visible records may supply a preview.
pub struct RecentWrites {
    pub writes: Vec<(ArtifactWrite, WriteRecord)>,
    left_out: u32,
    more: u32,
}

pub fn recent_writes(reader: &Reader, path: &str) -> Result<RecentWrites, StoreError> {
    let history = reader.file_history(path)?.file;
    let mut writes = Vec::new();
    for conversation in history.conversations {
        let mut prompt = None;
        for write in conversation.writes {
            if write.prompt.is_some() {
                prompt = write.prompt;
            }
            let key = FileKey { agent: conversation.agent.as_str(), path: &write.record.source };
            let Some(file) = reader.file(key)? else { continue };
            writes.push((
                ArtifactWrite {
                    agent: conversation.agent.clone(),
                    session_id: conversation.session_id.clone(),
                    project_id: conversation.project_id.clone(),
                    title: conversation.title.clone(),
                    at: write.at,
                    action: match write.change {
                        FileChange::Created => ArtifactWriteAction::Created,
                        FileChange::Modified => ArtifactWriteAction::Modified,
                        FileChange::MovedFrom(_) | FileChange::MovedTo(_) => ArtifactWriteAction::Moved,
                    },
                    path: write.record.path.clone(),
                    record_id: format!("{}/{}", file.id, write.record.seq),
                    prompt: write.at.and(prompt.clone()),
                },
                write.record,
            ));
        }
    }
    // Reverse the recorded order first to break equal-time ties by the later indexed write.
    writes.reverse();
    writes.sort_by_key(|(write, _)| Reverse(write.at));
    let more = u32::try_from(writes.len().saturating_sub(LIMIT)).unwrap_or(u32::MAX);
    writes.truncate(LIMIT);
    Ok(RecentWrites { writes, left_out: history.left_out, more })
}
