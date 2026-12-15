//! `catch messages` for the CLI: a conversation's prompts and replies whole, numbered as `catch
//! search` names the message it matched, so an agent can read what a snippet was cut from and the
//! turns around it. Secrets are masked as in a search's snippets (ADR-0015 §5, ADR-0004 §4).

use catch_domain::{Message, Sender, SessionSummary};
use catch_store::Reader;

use crate::EngineError;

/// The messages read of one conversation, with secrets masked.
#[derive(Debug)]
pub struct ConversationMessages {
    pub session: SessionSummary,
    /// How many main-thread messages the conversation has.
    pub total: u32,
    /// The messages read, each after its number in the conversation, from 1.
    pub messages: Vec<(u32, Message)>,
    /// Secrets masked in them.
    pub masked: u32,
}

/// The main-thread messages of a conversation, every one or, with `around`, those of the turn
/// holding that message and of the turns before and after it. A turn is a prompt of the user and
/// the replies that follow it. None are read when the conversation has no message `around`.
pub fn conversation_messages(
    reader: &Reader,
    agent: &str,
    session_id: &str,
    around: Option<u32>,
) -> Result<ConversationMessages, EngineError> {
    let session = reader.session(agent, session_id)?.ok_or_else(|| EngineError::UnknownSession {
        agent: agent.to_owned(),
        session_id: session_id.to_owned(),
    })?;
    let thread = reader.main_thread_messages(agent, session_id)?;
    let total = u32::try_from(thread.len()).unwrap_or(u32::MAX);
    let read = match around {
        None => 0..thread.len(),
        Some(number) => turns_around(&thread, number),
    };
    // Only the messages read are masked, so the count is of secrets in what the caller prints.
    let mut masked = 0u32;
    let messages = (1u32..)
        .zip(thread)
        .take(read.end)
        .skip(read.start)
        .map(|(number, message)| {
            let redacted = catch_redact::redact(&message.text);
            masked = masked.saturating_add(redacted.masked);
            (number, Message { text: redacted.text, ..message })
        })
        .collect();
    Ok(ConversationMessages { session, total, messages, masked })
}

/// The indexes of the messages in the turn holding message `number`, and in the turns before and
/// after it; an empty range when there is no such message. Messages before the first prompt make
/// a turn of their own.
fn turns_around(thread: &[Message], number: u32) -> std::ops::Range<usize> {
    let turns: Vec<usize> = thread
        .iter()
        .scan(0, |turn, message| {
            *turn += usize::from(message.sender == Sender::User);
            Some(*turn)
        })
        .collect();
    let Some(&turn) = number.checked_sub(1).and_then(|index| turns.get(usize::try_from(index).ok()?)) else {
        return 0..0;
    };
    // Turns only grow along the thread.
    turns.partition_point(|&t| t + 1 < turn)..turns.partition_point(|&t| t <= turn + 1)
}

#[cfg(test)]
mod tests {
    use catch_domain::{Event, ParsedRecord};
    use catch_store::Writer;

    use super::conversation_messages;
    use crate::EngineError;
    use crate::test_support::add_records;

    fn said(event: Event) -> ParsedRecord {
        ParsedRecord { session_id: Some("s1".into()), events: vec![event], ..Default::default() }
    }

    fn prompt(text: &str) -> ParsedRecord {
        said(Event::Prompt { text: text.into() })
    }

    fn reply(text: &str) -> ParsedRecord {
        said(Event::Reply { text: text.into() })
    }

    /// The numbers of the messages read around `number`.
    fn around(writer: &Writer, number: u32) -> Vec<u32> {
        let read = conversation_messages(writer.reader(), "claude-code", "s1", Some(number)).unwrap();
        assert_eq!(read.total, 8);
        read.messages.iter().map(|(number, _)| *number).collect()
    }

    #[test]
    fn around_a_message_are_its_turn_and_the_turns_before_and_after_it() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let thread = [
            reply("an automated greeting"),
            prompt("one"),
            reply("one, first part"),
            reply("one, second part"),
            prompt("two"),
            reply("two done"),
            prompt("three"),
            prompt("four"),
        ];
        add_records(&mut writer, "s1", &thread);

        assert_eq!(around(&writer, 6), [2, 3, 4, 5, 6, 7]);
        assert_eq!(around(&writer, 3), [1, 2, 3, 4, 5, 6]);
        // What came before the first prompt is a turn of its own.
        assert_eq!(around(&writer, 1), [1, 2, 3, 4]);
        assert_eq!(around(&writer, 8), [7, 8]);
        assert!(around(&writer, 0).is_empty());
        assert!(around(&writer, 9).is_empty());
        let all = conversation_messages(writer.reader(), "claude-code", "s1", None).unwrap();
        assert_eq!(all.messages.len(), 8);
        assert_eq!(all.messages[2].1.text, "one, first part");
    }

    #[test]
    fn only_the_messages_read_are_masked_and_counted() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let token = format!("ghp_{}", "a".repeat(36));
        let thread = [
            prompt(&format!("use {token}")),
            reply("done"),
            prompt("next"),
            reply("ok"),
            prompt("and then"),
            reply("finished"),
        ];
        add_records(&mut writer, "s1", &thread);
        let read = |around| conversation_messages(writer.reader(), "claude-code", "s1", around).unwrap();

        let all = read(None);
        assert_eq!(all.messages[0].1.text, "use [REDACTED]");
        assert_eq!(all.masked, 1);
        assert_eq!(read(Some(6)).masked, 0);
        assert!(matches!(
            conversation_messages(writer.reader(), "claude-code", "s2", None),
            Err(EngineError::UnknownSession { .. })
        ));
    }
}
