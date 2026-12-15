use std::io::{self, Write};

use catch_domain::{ChatHistory, ChatHistoryResponse};

/// Hash the complete response, including fresh database metadata, without allocating its JSON.
/// A revision is a transport optimization, never permission to skip the current authorized read.
pub fn conditional_response(history: ChatHistory, known_revision: Option<&str>) -> ChatHistoryResponse {
    let mut writer = Revision(xxhash_rust::xxh3::Xxh3::new());
    serde_json::to_writer(&mut writer, &history).expect("history contains serializable domain values");
    let revision = format!("{:016x}", writer.0.digest());
    if known_revision == Some(&revision) {
        ChatHistoryResponse::Unchanged
    } else {
        ChatHistoryResponse::Changed { revision, history: Box::new(history) }
    }
}

struct Revision(xxhash_rust::xxh3::Xxh3);
impl Write for Revision {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        self.0.update(bytes);
        Ok(bytes.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unchanged_is_small_and_metadata_changes_invalidate_it() {
        let mut history = ChatHistory {
            agent: "test".into(),
            session_id: "s".into(),
            cwd: None,
            git_branch: None,
            branches: vec![],
            archived: Some(false),
            source_available: true,
            entries: vec![],
            notice: None,
        };
        let ChatHistoryResponse::Changed { revision, .. } = conditional_response(history.clone(), None)
        else {
            panic!()
        };
        assert_eq!(
            serde_json::to_string(&conditional_response(history.clone(), Some(&revision))).unwrap(),
            r#"{"kind":"unchanged"}"#
        );
        history.git_branch = Some("new-branch".into());
        assert!(matches!(
            conditional_response(history, Some(&revision)),
            ChatHistoryResponse::Changed { .. }
        ));
    }
}
