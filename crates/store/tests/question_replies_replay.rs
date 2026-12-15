mod index_replay;

use catch_store::{FileKey, PromptChoice, Writer};

use index_replay::{index, previous_index, prompt};

#[test]
fn question_reply_upgrade_replays_only_affected_codex_files_without_changing_settings() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let wrapped = "<send_user_message_question_reply>\n[]\n</send_user_message_question_reply>";
    for (agent, path, text) in [
        ("codex", "/affected.jsonl", wrapped),
        ("codex", "/healthy.jsonl", "keep this prompt"),
        ("claude-code", "/other-agent.jsonl", wrapped),
    ] {
        index(&mut writer, FileKey { agent, path }, prompt(text));
    }
    writer.set_prompt_choice(&["marked".into()], PromptChoice::Marked).unwrap();
    writer.set_prompt_choice(&["removed".into()], PromptChoice::Removed).unwrap();
    let choices = writer.reader().prompt_choices().unwrap();
    drop(writer);
    drop(previous_index(dir.path(), "20261124150000_question_replies"));

    let writer = Writer::open(dir.path()).unwrap();
    let pending = writer.reader().pending_index_work().unwrap();
    assert_eq!(pending.len(), 1, "old question replies must be replayed; see docs/agent-format-drift.md");
    let work = &pending[0];
    assert_eq!(work.path, "/affected.jsonl");
    assert!(work.reset);
    assert_eq!(work.from_seq, 0);
    assert_eq!(writer.reader().records(work.file_id, work.version, 0).unwrap(), [(0, "{}".into())]);
    assert_eq!(writer.reader().prompt_choices().unwrap(), choices);
    assert_eq!(writer.reader().search("keep this prompt", 10).unwrap().len(), 1);
    drop(writer);
    dir.close().unwrap();
}
