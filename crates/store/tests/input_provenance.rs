mod index_replay;

use catch_domain::{Event, InputOrigin, InputProvenance, OriginEvidence};
use catch_store::{FileKey, Writer};
use index_replay::{index, previous_index, prompt};

#[test]
fn only_explicit_automation_is_excluded_from_personal_prompts() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let text = "Controlled subscription metering trial output a sequence of numbers";
    for (i, origin) in
        [InputOrigin::Automated, InputOrigin::Interactive, InputOrigin::Unknown].into_iter().enumerate()
    {
        let mut record = prompt(text);
        record.session_id = Some(format!("session-{i}"));
        record.input = InputProvenance {
            origin,
            evidence: OriginEvidence::SourceMetadata,
            source_input_id: Some(format!("native-{i}")),
        };
        index(&mut writer, FileKey { agent: "test-agent", path: &format!("/{i}.jsonl") }, record);
    }
    let prompts = writer.reader().user_prompts().unwrap();
    assert_eq!(prompts.len(), 2, "source evidence, not identical QA wording, decides admission");
    assert!(prompts.iter().all(|p| p.session_id != "session-0"));
    assert_eq!(writer.reader().search("metering", 10).unwrap().len(), 2);
    let automated = writer.reader().session("test-agent", "session-0").unwrap().unwrap();
    assert_eq!(automated.turn_count, 0);
    assert_eq!(automated.first_prompt, None);
    let file = writer.reader().file(FileKey { agent: "test-agent", path: "/0.jsonl" }).unwrap().unwrap();
    let evidence = writer.reader().input_provenance(file.id, 0).unwrap().unwrap();
    assert_eq!(evidence.origin, InputOrigin::Automated);
    assert_eq!(evidence.source_input_id.as_deref(), Some("native-0"));
    drop(writer);
    let mut writer = Writer::open(dir.path()).unwrap();
    assert_eq!(writer.reader().input_provenance(file.id, 0).unwrap(), Some(evidence));
    assert_eq!(writer.reader().user_prompts().unwrap().len(), 2);
    assert_eq!(writer.purge_under("/work/app").unwrap(), 3);
    assert_eq!(writer.reader().input_provenance(file.id, 0).unwrap(), None);
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn migration_adds_only_structure_and_archive_replay_replaces_derived_evidence() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let key = FileKey { agent: "test-agent", path: "/gone.jsonl" };
    let record = prompt("ordinary request");
    index(&mut writer, key, record.clone());
    writer.reparse_on_parser_change(key.agent, 1).unwrap();
    let file = writer.reader().file(key).unwrap().unwrap();
    drop(writer);
    let old = previous_index(dir.path(), "20261203090000_input_provenance");
    old.execute_batch("DROP TABLE input_provenance").unwrap();
    drop(old);

    let mut writer = Writer::open(dir.path()).unwrap();
    assert!(writer.reader().pending_index_work().unwrap().is_empty());
    assert_eq!(writer.reader().input_provenance(file.id, 0).unwrap(), None);
    assert_eq!(writer.reader().user_prompts().unwrap().len(), 1);
    writer.reparse_on_parser_change(key.agent, 2).unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    let mut updated = record;
    updated.input.origin = InputOrigin::Automated;
    updated.input.evidence = OriginEvidence::SourceMetadata;
    let mut facts = catch_store::IndexFacts::new(&work);
    facts.learn(0, &updated);
    writer.index_archive(&work, &facts, |_| Ok::<_, catch_store::StoreError>(updated.clone())).unwrap();
    assert!(writer.reader().user_prompts().unwrap().is_empty());
    assert_eq!(writer.reader().input_provenance(file.id, 0).unwrap(), Some(updated.input));
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn automated_images_and_prompts_do_not_hide_replies_or_file_facts() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let mut record = prompt("automated words");
    record.input.origin = InputOrigin::Automated;
    record.input.evidence = OriginEvidence::SourceMetadata;
    record.events.extend([
        Event::ImagePrompt,
        Event::Reply { text: "agent reply".into() },
        Event::FileWritten { path: "/work/app/report.md".into(), action: catch_domain::WriteAction::Created },
    ]);
    index(&mut writer, FileKey { agent: "test-agent", path: "/automated.jsonl" }, record);
    let session = writer.reader().session("test-agent", "s1").unwrap().unwrap();
    assert_eq!(session.turn_count, 0);
    assert_eq!(session.first_prompt, None);
    assert!(writer.reader().user_prompts().unwrap().is_empty());
    assert_eq!(writer.reader().files_written_in("test-agent", "s1").unwrap().len(), 1);
    let messages = writer.reader().recent_turns("test-agent", "s1", 1).unwrap();
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0].sender, catch_domain::Sender::Agent);
    assert_eq!(messages[0].text, "agent reply");
    drop(writer);
    dir.close().unwrap();
}
