mod index_replay;

use catch_domain::{Event, ParsedRecord};
use catch_store::{FileKey, PromptChoice, Writer};

use index_replay::{index, previous_index, prompt};

const V2: &str = "<!-- catch-relay:v2 {\"agent\":\"codex\",\"session_id\":\"source\",\"context\":7} -->\ncontext\n\ninstruction";

#[test]
fn message_origin_upgrade_replays_only_relays_without_changing_settings() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let relay = Event::Relay { agent: "codex".into(), session_id: "source".into() };
    for (path, events) in [
        ("/relayed.jsonl", vec![relay, Event::Prompt { text: "carried context".into() }]),
        // A build without this migration did not know the v2 marker: it indexed the whole message
        // as the user's prompt and recorded no relay.
        ("/relayed-v2.jsonl", vec![Event::Prompt { text: V2.into() }]),
        ("/ordinary.jsonl", vec![Event::Prompt { text: "Task: Review the patch".into() }]),
        ("/healthy.jsonl", vec![Event::Prompt { text: "keep this prompt".into() }]),
    ] {
        let key = FileKey { agent: "claude-code", path };
        let parsed = ParsedRecord { session_id: Some(path.into()), events, ..prompt("") };
        index(&mut writer, key, parsed);
    }
    writer.set_prompt_choice(&["carried context".into()], PromptChoice::Marked).unwrap();
    let choices = writer.reader().prompt_choices().unwrap();
    drop(writer);
    previous_index(dir.path(), "20261124200000_message_origin")
        .execute_batch("DROP TABLE carried_context")
        .unwrap();

    let writer = Writer::open(dir.path()).unwrap();
    let pending = writer.reader().pending_index_work().unwrap();
    let replayed: Vec<_> = pending.iter().map(|work| work.path.as_str()).collect();
    assert_eq!(
        replayed,
        ["/relayed.jsonl", "/relayed-v2.jsonl"],
        "only relays should be replayed; see docs/agent-format-drift.md"
    );
    for work in &pending {
        assert!(work.reset);
        assert_eq!(work.from_seq, 0);
        assert_eq!(writer.reader().records(work.file_id, work.version, 0).unwrap(), [(0, "{}".into())]);
    }
    assert_eq!(writer.reader().prompt_choices().unwrap(), choices);
    assert_eq!(writer.reader().search("keep this prompt", 10).unwrap().len(), 1);
    drop(writer);
    dir.close().unwrap();
}
