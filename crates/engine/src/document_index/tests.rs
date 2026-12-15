use std::fs::{self, File, FileTimes};
use std::path::Path;
use std::time::{Duration, Instant, UNIX_EPOCH};

use super::*;
use crate::{Engine, test_support};
use catch_domain::{Event, ParsedRecord, ProjectEdit, WriteAction};

fn observe(
    path: &str,
    previous: Option<DocumentVersion>,
    policy: &impl Fn(&Path) -> bool,
    excluded: &[String],
) -> Outcome {
    let crumbs = tempfile::tempdir().unwrap();
    let job = Job { path: path.into(), previous, retry: None, admission: 0, isolated: None };
    extract(&job, Instant::now(), policy, excluded, &DocumentLanes::in_dir(crumbs.path()))
}

fn add(engine: &mut Engine, cwd: &Path, files: &[&Path]) {
    test_support::add_records(
        &mut engine.store,
        "body",
        &[ParsedRecord {
            session_id: Some("body".into()),
            cwd: Some(cwd.to_string_lossy().into()),
            at: Some(1_000),
            events: files
                .iter()
                .map(|path| Event::FileWritten {
                    path: path.to_string_lossy().into(),
                    action: WriteAction::Created,
                })
                .collect(),
            ..Default::default()
        }],
    );
    engine.sync().unwrap();
}

fn finish(engine: &mut Engine) {
    let deadline = Instant::now() + Duration::from_secs(15);
    while engine.index_documents(Arc::new(|| {})).unwrap() {
        assert!(Instant::now() < deadline, "body worker did not finish");
        std::thread::sleep(Duration::from_millis(5));
    }
}

fn hits(engine: &Engine, query: &str) -> Vec<catch_domain::ArtifactHit> {
    crate::search::Search::new(vec![])
        .find_with_bodies(engine.reader(), &engine.host, query, true)
        .unwrap()
        .artifacts
}

#[test]
fn receipt_metadata_preserves_paused_import_and_document_admission() {
    use catch_domain::{InputDelivery, InputOrigin, InputReceipt};
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let mut engine = test_support::engine(data.path(), home.path());
    engine.sync().unwrap();
    let generation = engine.document_index.generation;
    engine
        .store
        .append(
            catch_store::FileKey { agent: "test-agent", path: "/pending.jsonl" },
            catch_domain::FileRole::Main,
            &catch_domain::Cursor {
                offset: 1,
                size: 1,
                modified: 0,
                compressed: false,
                fingerprint: catch_domain::Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            },
            &["{}".into()],
            1,
        )
        .unwrap();
    let pass = engine.sync_until(|_| {}, || crate::Waiting::Shutdown).unwrap();
    assert!(matches!(pass, crate::SyncPass::Interrupted { .. }));
    let receipt = InputReceipt {
        submission_id: "host".into(),
        agent: "test-agent".into(),
        session_id: "s".into(),
        cwd: home.path().to_string_lossy().into_owned(),
        origin: InputOrigin::Automated,
        delivery: InputDelivery::Unconfirmed,
        source_input_id: None,
    };
    for expected in [true, false] {
        assert_eq!(engine.edit_input_receipt(&receipt).unwrap(), expected);
        assert!(engine.paused.is_some(), "receipt metadata cannot discard resumable import progress");
        assert_eq!(
            engine.document_index.generation, generation,
            "receipt metadata does not change document admission"
        );
    }
    engine.store.exclude_dir(&receipt.cwd, 0).unwrap();
    assert!(!engine.edit_input_receipt(&receipt).unwrap());
    assert!(engine.paused.is_some());
    assert_eq!(engine.document_index.generation, generation);
    drop(engine);
    data.close().unwrap();
    home.close().unwrap();
}

#[test]
fn sync_indexes_incrementally_and_edits_and_deletion_remove_bodies() {
    let _serial = crate::preview::TEST_PREVIEWS.lock().unwrap();
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    let path = work.join("notes.txt");
    fs::write(&path, "正文里有中文检索和 sapphire").unwrap();
    let mut engine = test_support::engine(data.path(), home.path());
    add(&mut engine, &work, &[&path]);
    assert!(hits(&engine, "sapphire").is_empty(), "sync itself never extracts bodies");
    finish(&mut engine);
    assert_eq!(hits(&engine, "中文检索")[0].body.as_ref().unwrap().highlights, [(4, 8)]);
    assert_eq!(hits(&engine, "sapphire").len(), 1);
    assert!(
        crate::search::Search::new(vec![])
            .find(engine.reader(), &engine.host, "sapphire")
            .unwrap()
            .artifacts
            .is_empty()
    );
    let changes = engine.store.total_changes();
    engine.sync().unwrap();
    finish(&mut engine);
    assert_eq!(engine.store.total_changes(), changes, "unchanged sync does not rewrite bodies");
    fs::write(&path, "updated emerald body").unwrap();
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_secs(2_000)))
        .unwrap();
    engine.sync().unwrap();
    finish(&mut engine);
    assert!(hits(&engine, "sapphire").is_empty());
    assert_eq!(hits(&engine, "emerald").len(), 1);
    engine
        .edit(|edit| {
            edit.edit_project(work.to_str().unwrap(), &ProjectEdit { hidden: true, ..Default::default() })
        })
        .unwrap();
    assert!(engine.reader().document_versions().unwrap().is_empty());
    engine.edit(|edit| edit.edit_project(work.to_str().unwrap(), &ProjectEdit::default())).unwrap();
    finish(&mut engine);
    assert_eq!(hits(&engine, "emerald").len(), 1);
    fs::remove_file(&path).unwrap();
    engine.sync().unwrap();
    finish(&mut engine);
    assert!(engine.reader().document_versions().unwrap().is_empty());
}

#[test]
fn stale_completion_cannot_restore_excluded_text() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    let output = work.join("output");
    fs::create_dir(&output).unwrap();
    let path = output.join("notes.md");
    fs::write(&path, "sapphire").unwrap();
    let mut engine = test_support::engine(data.path(), home.path());
    add(&mut engine, &work, &[&path]);
    // Hold an already extracted observation until the exclusion has committed.
    let result = observe(path.to_str().unwrap(), None, &|_| true, &[]);
    let job = engine.document_index.queue.pop_front().unwrap();
    let reserved = HashMap::from([(job.path.clone(), job.admission)]);
    let (send, receive) = mpsc::sync_channel(1);
    engine.document_index.pending = Some(Pending { jobs: reserved, receive });
    engine.edit(|edit| edit.exclude_dir(&output)).unwrap();
    send.send(Some(Batch { results: vec![(job, result)], remaining: VecDeque::new() })).ok().unwrap();
    engine.collect_document_bodies().unwrap();
    assert!(engine.reader().document_body_matches("sapphire").unwrap().is_empty());
    assert!(engine.reader().document_versions().unwrap().is_empty());
}

/// Hands the collector `outcome` for the next queued job, as a worker would, with the job planned
/// as `isolated`.
fn collect(engine: &mut Engine, isolated: DocumentVersion, outcome: Outcome) {
    let mut job = engine.document_index.queue.pop_front().unwrap();
    job.isolated = Some(isolated);
    let (send, receive) = mpsc::sync_channel(1);
    let jobs = HashMap::from([(job.path.clone(), job.admission)]);
    engine.document_index.pending = Some(Pending { jobs, receive });
    send.send(Some(Batch { results: vec![(job, outcome)], remaining: VecDeque::new() })).ok().unwrap();
    engine.collect_document_bodies().unwrap();
}

#[test]
fn an_isolated_version_stays_isolated_while_its_file_cannot_be_looked_at() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    let path = work.join("notes.txt");
    fs::write(&path, "sapphire").unwrap();
    let mut engine = test_support::engine(data.path(), home.path());
    add(&mut engine, &work, &[&path]);
    let version = DocumentVersion { size: 8, modified_secs: 1, modified_nanos: 0, index_version: 1 };
    let key = path.to_string_lossy().into_owned();
    engine.store.quarantine_document(&key, &version).unwrap();
    // A refused folder probe, or a path that cannot be resolved or opened for now, says nothing of
    // the file's version.
    collect(&mut engine, version, Outcome::Remove);
    assert!(engine.reader().quarantined_documents().unwrap().contains_key(&key));
    fs::remove_file(&path).unwrap();
    let gone = observe(&key, None, &|_| true, &[]);
    assert!(matches!(gone, Outcome::Gone), "a file that is not there any more is gone");
    engine.plan_document_index().unwrap();
    collect(&mut engine, version, gone);
    assert!(engine.reader().quarantined_documents().unwrap().is_empty(), "its isolation goes with it");
}

#[test]
fn encrypted_and_oversized_documents_are_skipped_and_html_has_visible_text() {
    let _serial = crate::preview::TEST_PREVIEWS.lock().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let encrypted = temp.path().join("encrypted.pdf");
    fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/document-preview/encrypted.pdf"),
        &encrypted,
    )
    .unwrap();
    let oversized = temp.path().join("large.docx");
    File::create(&oversized).unwrap().set_len(crate::preview::document::INPUT_LIMIT as u64 + 1).unwrap();
    for path in [&encrypted, &oversized] {
        let Outcome::Indexed(version, text) = observe(path.to_str().unwrap(), None, &|_| true, &[]) else {
            panic!("skip is cached")
        };
        assert!(text.is_none());
        assert!(matches!(observe(path.to_str().unwrap(), Some(version), &|_| true, &[]), Outcome::Unchanged));
    }
    let html = temp.path().join("page.html");
    fs::write(&html, "<script>secret</script><style>hidden</style><p>中文 &amp; English</p><p>next</p>")
        .unwrap();
    let Outcome::Indexed(_, Some(text)) = observe(html.to_str().unwrap(), None, &|_| true, &[]) else {
        panic!("visible HTML text")
    };
    assert!(text.contains("中文 & English"));
    assert!(!text.contains("secret") && !text.contains("hidden") && !text.contains("<p>"));
    let large = temp.path().join("large.txt");
    fs::write(&large, "中文".repeat(catch_query::preview::TEXT_LIMIT)).unwrap();
    let Outcome::Indexed(_, Some(text)) = observe(large.to_str().unwrap(), None, &|_| true, &[]) else {
        panic!("bounded text")
    };
    assert!(text.len() <= catch_query::preview::TEXT_LIMIT);
}

#[test]
fn protected_paths_are_not_read_without_access() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "Documents");
    let path = work.join("notes.md");
    fs::write(&path, "private body").unwrap();
    let engine = test_support::engine(data.path(), home.path());
    let policy = Folders::discovery_policy(engine.reader(), &engine.host).unwrap();
    assert!(matches!(observe(path.to_str().unwrap(), None, &policy, &[]), Outcome::Remove));
}

#[test]
fn names_rank_before_bodies_and_the_fifty_hit_limit_counts_both() {
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    let named = work.join("sapphire.md");
    let mut files = vec![named.clone()];
    files.extend((0..51).map(|n| work.join(format!("body-{n:02}.md"))));
    for path in &files {
        fs::write(path, "# Notes\nThe sapphire is blue.").unwrap();
    }
    let mut engine = test_support::engine(data.path(), home.path());
    add(&mut engine, &work, &files.iter().map(std::path::PathBuf::as_path).collect::<Vec<_>>());
    finish(&mut engine);
    let search = crate::search::Search::new(vec![]);
    let found = search.find_with_bodies(engine.reader(), &engine.host, "sapphire", true).unwrap();
    let all = search.all_artifacts(engine.reader(), &engine.host, "sapphire").unwrap();
    assert_eq!(all.len(), files.len());
    assert!(all[0].body.is_none());
    assert!(all[1..].iter().all(|hit| hit.body.is_some()));
    assert_eq!(found.artifacts.len(), 50);
    assert!(found.truncated.artifacts);
    assert_eq!(found.artifacts[0].path, named.to_string_lossy());
    assert!(found.artifacts[0].body.is_none());
    assert!(found.artifacts[1..].iter().all(|h| h.body.is_some()));
    assert_eq!(search.find(engine.reader(), &engine.host, "sapphire").unwrap().artifacts.len(), 1);
    engine
        .edit(|edit| {
            edit.edit_project(work.to_str().unwrap(), &ProjectEdit { hidden: true, ..Default::default() })
        })
        .unwrap();
    let hidden = search.find_with_bodies(engine.reader(), &engine.host, "sapphire", true).unwrap();
    assert_eq!(hidden.left_out.artifacts, 1);
    assert!(!hidden.truncated.artifacts);
    assert!(hidden.artifacts.is_empty());
    assert!(search.all_artifacts(engine.reader(), &engine.host, "sapphire").unwrap().is_empty());
    assert!(engine.reader().document_versions().unwrap().is_empty());
}

#[test]
fn unrelated_sync_keeps_pending_results_but_readmission_rejects_them() {
    for readmit in [false, true] {
        let data = tempfile::tempdir().unwrap();
        let home = tempfile::tempdir().unwrap();
        let work = test_support::dir(home.path(), "work");
        let path = work.join("notes.txt");
        fs::write(&path, "sapphire").unwrap();
        let mut engine = test_support::engine(data.path(), home.path());
        add(&mut engine, &work, &[&path]);
        let job = engine.document_index.queue.pop_front().unwrap();
        let result = observe(&job.path, None, &|_| true, &[]);
        let (send, receive) = mpsc::sync_channel(1);
        engine.document_index.pending =
            Some(Pending { jobs: HashMap::from([(job.path.clone(), job.admission)]), receive });
        if readmit {
            engine
                .edit(|edit| {
                    edit.edit_project(
                        work.to_str().unwrap(),
                        &ProjectEdit { hidden: true, ..Default::default() },
                    )
                })
                .unwrap();
            engine.edit(|edit| edit.edit_project(work.to_str().unwrap(), &ProjectEdit::default())).unwrap();
        } else {
            let added = work.join("another.txt");
            fs::write(&added, "emerald").unwrap();
            add(&mut engine, &work, &[&path, &added]);
            engine.sync().unwrap();
        }
        send.send(Some(Batch { results: vec![(job, result)], remaining: VecDeque::new() })).ok().unwrap();
        engine.collect_document_bodies().unwrap();
        assert_eq!(engine.reader().document_body_matches("sapphire").unwrap().is_empty(), readmit);
        finish(&mut engine);
        assert_eq!(hits(&engine, "sapphire").len(), 1);
    }
}

#[test]
fn failed_conversion_retries_even_when_the_file_version_is_unchanged() {
    let _serial = crate::preview::TEST_PREVIEWS.lock().unwrap();
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    let path = work.join("report.docx");
    let sample =
        fs::read(Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/document-preview/sample.docx"))
            .unwrap();
    fs::write(&path, vec![b'x'; sample.len()]).unwrap();
    let modified = path.metadata().unwrap().modified().unwrap();
    let mut engine = test_support::engine(data.path(), home.path());
    add(&mut engine, &work, &[&path]);
    finish(&mut engine);
    assert!(engine.reader().document_versions().unwrap().is_empty(), "conversion failure remains retryable");
    // Make the retry due without a real-time sleep.
    engine.document_index.retries.get_mut(path.to_str().unwrap()).unwrap().after = Instant::now();
    fs::write(&path, sample).unwrap();
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_times(FileTimes::new().set_modified(modified))
        .unwrap();
    engine.sync().unwrap();
    finish(&mut engine);
    assert_eq!(hits(&engine, "中文资料预览").len(), 1);
}

#[test]
fn a_conversion_left_running_holds_back_only_other_conversions() {
    let _serial = crate::preview::TEST_PREVIEWS.lock().unwrap();
    let data = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let work = test_support::dir(home.path(), "work");
    let notes = work.join("notes.txt");
    fs::write(&notes, "sapphire notes").unwrap();
    let report = work.join("report.docx");
    fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/document-preview/sample.docx"),
        &report,
    )
    .unwrap();
    let mut engine = test_support::engine(data.path(), home.path());
    let version = DocumentVersion { size: 1, modified_secs: 1, modified_nanos: 0, index_version: 1 };
    let held = engine
        .breadcrumbs
        .documents
        .conversion
        .begin(crate::breadcrumb::Work::document("/held.pdf", version));
    let release = crate::preview::document::stall_background(held);
    add(&mut engine, &work, &[&notes, &report]);
    finish(&mut engine);
    assert_eq!(hits(&engine, "sapphire").len(), 1, "text needs no conversion");
    assert!(hits(&engine, "中文资料预览").is_empty(), "a conversion waits for the one running");
    let crumb = fs::read_to_string(engine.breadcrumbs.documents.conversion.file()).unwrap();
    assert!(crumb.contains("/held.pdf"), "the running conversion keeps its breadcrumb: {crumb}");
    release.send(()).unwrap();
}

#[test]
fn failed_versions_back_off_but_changed_files_are_read_immediately() {
    let _serial = crate::preview::TEST_PREVIEWS.lock().unwrap();
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("report.docx");
    fs::write(&path, b"broken").unwrap();
    let mut job = Job {
        path: path.to_string_lossy().into(),
        previous: None,
        retry: None,
        admission: 0,
        isolated: None,
    };
    let lanes = DocumentLanes::in_dir(temp.path());
    let mut now = Instant::now();
    for seconds in [30, 60, 120, 240, 300, 300] {
        let Outcome::Retry(retry) = extract(&job, now, &|_| true, &[], &lanes) else {
            panic!("conversion is retryable")
        };
        assert_eq!(retry.after.duration_since(now), Duration::from_secs(seconds));
        job.retry = Some(retry);
        assert!(matches!(
            extract(&job, retry.after - Duration::from_millis(1), &|_| true, &[], &lanes),
            Outcome::Unchanged
        ));
        now = retry.after;
    }
    fs::copy(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/document-preview/sample.docx"),
        &path,
    )
    .unwrap();
    let Outcome::Indexed(_, Some(text)) = extract(&job, now - Duration::from_secs(1), &|_| true, &[], &lanes)
    else {
        panic!("changed metadata bypasses backoff")
    };
    assert!(text.contains("中文资料预览"));
}
