//! `catch search` for the CLI, which the user may pipe to an agent: the snippets are masked as
//! copied context is (ADR-0015 §5, ADR-0004 §4).

use catch_store::{ConversationHit, Reader};

use crate::EngineError;

/// The conversations a search lists, with secrets masked in their snippets, and how many were.
#[derive(Debug)]
pub struct MaskedConversations {
    pub found: Vec<ConversationHit>,
    /// Secrets masked in the messages the snippets are taken from.
    pub masked: u32,
}

/// The conversations `Reader::find_conversations` lists for `query`, each message masked whole
/// before its snippet is cut from it.
pub fn find_conversations(
    reader: &Reader,
    query: &str,
    limit: u32,
) -> Result<MaskedConversations, EngineError> {
    let mut masked = 0u32;
    let found = reader.find_conversations(query, limit, |text| {
        let redacted = catch_redact::redact(text);
        masked = masked.saturating_add(redacted.masked);
        redacted.text
    })?;
    Ok(MaskedConversations { found, masked })
}

#[cfg(test)]
mod tests {
    use catch_domain::{Event, ParsedRecord};
    use catch_store::Writer;

    use super::find_conversations;
    use crate::test_support::add_records;

    #[test]
    fn a_secret_is_masked_before_the_snippet_could_cut_through_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let token = format!("ghp_{}", "a".repeat(36));
        // Cut from the unmasked reply, the snippet would start inside the token, past the prefix
        // that names it as one.
        let reply = ParsedRecord {
            session_id: Some("s1".into()),
            at: Some(10),
            events: vec![Event::Reply { text: format!("retry with {token} then deploy") }],
            ..Default::default()
        };
        add_records(&mut writer, "s1", &[reply]);

        let found = find_conversations(writer.reader(), "deploy", 10).unwrap();
        let hit = &found.found[0].hit;
        assert_eq!(hit.snippet, "retry with [REDACTED] then deploy");
        assert_eq!(hit.highlights, [(27, 33)]);
        assert_eq!(found.masked, 1);
        assert_eq!(find_conversations(writer.reader(), "retry", 10).unwrap().masked, 1);
        assert_eq!(find_conversations(writer.reader(), "missing", 10).unwrap().masked, 0);
    }
}
