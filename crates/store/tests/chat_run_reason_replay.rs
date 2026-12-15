use catch_domain::{ChatFailure, ChatIssue, ChatRunEnd, SystemText};
use catch_store::Writer;
use rusqlite::Connection;

#[test]
fn older_interruption_text_and_new_issue_both_survive_reopening() {
    let dir = tempfile::tempdir().unwrap();
    let legacy =
        ChatRunEnd::Lost { reason: ChatFailure::Diagnostic { message: "Agent adapter vanished".into() } };
    {
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.start_chat_run("test", "legacy", 1).unwrap();
        writer.end_chat_run("test", "legacy", 2, &legacy).unwrap();
    }
    {
        let settings = Connection::open(dir.path().join("settings.db")).unwrap();
        settings
            .execute_batch(
                "ALTER TABLE chat_run DROP COLUMN reason_issue;
             DELETE FROM schema_migration WHERE id = '20261125133200_chat_run_reason';",
            )
            .unwrap();
    }

    let coded = ChatRunEnd::Lost { reason: ChatFailure::ChatIssue { reason: ChatIssue::ConnectionClosed } };
    {
        let mut writer = Writer::open(dir.path()).unwrap();
        assert_eq!(writer.reader().chat_runs().unwrap()[0].end.as_ref(), Some(&legacy));
        writer.start_chat_run("test", "coded", 3).unwrap();
        writer.end_chat_run("test", "coded", 4, &coded).unwrap();
    }
    let writer = Writer::open(dir.path()).unwrap();
    let mut runs = writer.reader().chat_runs().unwrap();
    runs.sort_by_key(|run| run.started_at);
    assert_eq!(runs.into_iter().map(|run| run.end).collect::<Vec<_>>(), [Some(legacy), Some(coded)]);
}

#[test]
fn a_failed_turn_keeps_its_code_and_older_failure_text_reads_as_unknown() {
    let dir = tempfile::tempdir().unwrap();
    let coded = ChatRunEnd::Failed {
        reason: Some(ChatIssue::RequestFailed { detail: SystemText::verbatim("rate limit") }),
    };
    {
        let mut writer = Writer::open(dir.path()).unwrap();
        writer.start_chat_run("test", "legacy", 1).unwrap();
        writer.start_chat_run("test", "coded", 3).unwrap();
        writer.end_chat_run("test", "coded", 4, &coded).unwrap();
    }
    {
        // How a failed turn was stored before it had a code: the stop reason's Debug text only.
        let settings = Connection::open(dir.path().join("settings.db")).unwrap();
        settings
            .execute(
                "UPDATE chat_run SET ended_at = 2, ending = 'failed', reason = 'MaxTokens'
                 WHERE session_id = 'legacy'",
                [],
            )
            .unwrap();
    }
    let writer = Writer::open(dir.path()).unwrap();
    let mut runs = writer.reader().chat_runs().unwrap();
    runs.sort_by_key(|run| run.started_at);
    assert_eq!(
        runs.into_iter().map(|run| run.end).collect::<Vec<_>>(),
        [Some(ChatRunEnd::Failed { reason: None }), Some(coded)]
    );
}
