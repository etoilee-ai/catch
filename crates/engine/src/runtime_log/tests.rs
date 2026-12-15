use super::*;

const TODAY: Millis = 20_000 * DAY_MILLIS;

#[test]
fn healthy_startup_codes_never_become_recent_errors() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = DiskLog::new(dir.path());
    for event in [
        Event::Started,
        Event::Synced,
        Event::UiReady,
        Event::UiResponsive,
        Event::UiRenderFailed,
        Event::UiProcessEnded,
    ] {
        log.write(event, &Details::default(), TODAY).unwrap();
    }
    let saved = contents(dir.path(), TODAY / DAY_MILLIS);
    assert_eq!(saved.lines().filter(|line| line.contains(" INFO ")).count(), 4);
    assert!(saved.lines().all(|line| parse(line).is_some()));
    let mut diagnostics = String::new();
    append_diagnostics(&mut diagnostics, dir.path(), TODAY);
    assert_eq!(diagnostics.matches(" ERROR ").count(), 2);
    assert!(diagnostics.contains("ui.render_failed") && diagnostics.contains("ui.process_ended"));
    assert!(!diagnostics.contains("ui.ready") && !diagnostics.contains("ui.responsive"));
}

fn all_contents(dir: &Path) -> String {
    let mut paths: Vec<_> =
        fs::read_dir(dir.join("logs")).unwrap().map(|entry| entry.unwrap().path()).collect();
    paths.sort();
    paths.into_iter().map(|path| fs::read_to_string(path).unwrap()).collect()
}

fn contents(dir: &Path, day: Millis) -> String {
    fs::read_to_string(dir.join("logs").join(filename(day))).unwrap()
}

#[test]
fn tracing_keeps_only_known_codes_never_fields_or_foreign_events() {
    let dir = tempfile::tempdir().unwrap();
    let layer = LogLayer { log: Mutex::new(DiskLog::new(dir.path())), clock: || TODAY, sink: None };
    let subscriber = tracing_subscriber::registry().with(layer);
    tracing::subscriber::with_default(subscriber, || {
        record(Event::Started);
        tracing::error!(target: TARGET, event = "sync.failed", path = "/private/secret", message = "secret prompt");
        tracing::error!(target: TARGET, event = "unknown /private/secret");
        tracing::error!(target: "third_party", event = "sync.failed", "secret response");
    });
    let saved = all_contents(dir.path());
    let events: Vec<_> = saved.lines().map(|line| parse(line).unwrap().1).collect();
    assert_eq!(events, [Event::Started, Event::SyncFailed]);
    assert!(saved.lines().all(|line| parse(line).unwrap().0 == TODAY));
    assert!(!saved.contains("secret"));
    assert!(!saved.contains("private"));
}

#[test]
fn only_logged_errors_reach_the_diagnostic_sink() {
    let dir = tempfile::tempdir().unwrap();
    let (send, received) = std::sync::mpsc::channel();
    let sink = Some(Box::new(move |code, _: &[(&str, &str)]| send.send(code).unwrap()) as DiagnosticSink);
    let layer = LogLayer { log: Mutex::new(DiskLog::new(dir.path())), clock: || TODAY, sink };
    tracing::subscriber::with_default(tracing_subscriber::registry().with(layer), || {
        record(Event::Started);
        record(Event::BackgroundSetupFailed);
        record(Event::SyncFailed);
        // Within the log's once-a-minute limit: neither logged nor reported again.
        record(Event::SyncFailed);
        tracing::error!(target: TARGET, event = "unknown /private/secret");
    });
    assert!(contents(dir.path(), TODAY / DAY_MILLIS).contains("ERROR background.setup_failed"));
    assert_eq!(received.try_iter().collect::<Vec<_>>(), ["sync.failed"]);
    dir.close().unwrap();
}

#[test]
fn diagnostics_tell_a_failed_chat_turn_write_from_a_failed_sync() {
    let dir = tempfile::tempdir().unwrap();
    let subscriber = tracing_subscriber::registry().with(LogLayer {
        log: Mutex::new(DiskLog::new(dir.path())),
        clock: || TODAY,
        sink: None,
    });
    tracing::subscriber::with_default(subscriber, || {
        record(Event::SyncFailed);
        record(Event::ChatRunWriteFailed);
    });
    let mut out = String::new();
    append_diagnostics(&mut out, dir.path(), TODAY);
    assert!(out.contains(" ERROR sync.failed\n"));
    assert!(out.contains(" ERROR chat.run_write_failed\n"));
}

#[test]
fn rotation_keeps_ten_days_and_never_removes_unrelated_files() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = DiskLog::new(dir.path());
    for day in 0..12 {
        log.write(Event::SyncFailed, &Details::default(), TODAY + day * DAY_MILLIS).unwrap();
    }
    assert_eq!(fs::read_dir(&log.dir).unwrap().count(), 10);
    assert!(!log.dir.join(filename(TODAY / DAY_MILLIS)).exists());
    assert!(log.dir.join(filename(TODAY / DAY_MILLIS + 2)).exists());
    fs::write(log.dir.join("keep-me.log"), "user data").unwrap();
    fs::write(log.dir.join("catch-not-a-date.log"), "user data").unwrap();
    // Starting after a long absence also removes old logs without waiting until tomorrow.
    DiskLog::new(dir.path()).write(Event::Started, &Details::default(), TODAY + 30 * DAY_MILLIS).unwrap();
    assert_eq!(fs::read_dir(&log.dir).unwrap().count(), 3);
    assert_eq!(fs::read_to_string(log.dir.join("keep-me.log")).unwrap(), "user data");
    assert_eq!(fs::read_to_string(log.dir.join("catch-not-a-date.log")).unwrap(), "user data");
}

#[test]
fn a_full_day_stops_at_the_size_limit_and_the_next_day_accepts_errors() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = DiskLog::new(dir.path());
    log.write(Event::Started, &Details::default(), TODAY).unwrap();
    let file = OpenOptions::new().write(true).open(log.dir.join(filename(TODAY / DAY_MILLIS))).unwrap();
    file.set_len(DAILY_BYTES - 1).unwrap();
    drop(file);
    log.write(Event::SyncFailed, &Details::default(), TODAY).unwrap();
    assert_eq!(fs::metadata(log.dir.join(filename(TODAY / DAY_MILLIS))).unwrap().len(), DAILY_BYTES - 1);
    log.write(Event::Panic, &Details::default(), TODAY + DAY_MILLIS).unwrap();
    assert!(contents(dir.path(), TODAY / DAY_MILLIS + 1).contains("runtime.panic"));
}

#[test]
fn diagnostics_reads_previous_runs_but_never_copies_untrusted_text() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = DiskLog::new(dir.path());
    log.write(Event::SyncFailed, &Details::default(), TODAY - DAY_MILLIS).unwrap();
    let mut previous = String::new();
    append_diagnostics(&mut previous, dir.path(), TODAY);
    assert!(previous.contains(&super::super::health::utc(TODAY - DAY_MILLIS)));
    for offset in 0..25 {
        log.write(Event::SyncFailed, &Details::default(), TODAY + offset * 60_000).unwrap();
    }
    log.write(Event::Panic, &Details::default(), TODAY + 26 * 60_000).unwrap();
    let mut file = OpenOptions::new().append(true).open(log.dir.join(filename(TODAY / DAY_MILLIS))).unwrap();
    writeln!(file, "{TODAY} ERROR /private/secret").unwrap();
    writeln!(file, "{TODAY} ERROR sync.failed secret prompt").unwrap();
    writeln!(file, "{} ERROR runtime.panic", TODAY - 30 * DAY_MILLIS).unwrap();
    writeln!(file, "{} ERROR sync.failed", TODAY + 3 * 60_000).unwrap();
    drop(file);
    drop(log);
    let mut out = String::new();
    append_diagnostics(&mut out, dir.path(), TODAY + 30 * 60_000);
    assert_eq!(out.matches(" ERROR ").count(), 2);
    assert!(out.contains(&super::super::health::utc(TODAY + 24 * 60_000)));
    assert!(out.ends_with(" ERROR runtime.panic\n"));
    assert!(!out.contains("secret"));
    assert!(!out.contains(&super::super::health::utc(TODAY - DAY_MILLIS)));
}

#[test]
fn an_unwritable_destination_does_not_affect_the_callers_result() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("logs"), "not a directory").unwrap();
    let subscriber = tracing_subscriber::registry().with(LogLayer {
        log: Mutex::new(DiskLog::new(dir.path())),
        clock: || TODAY,
        sink: None,
    });
    let result = tracing::subscriber::with_default(subscriber, || {
        record(Event::SyncFailed);
        42
    });
    assert_eq!(result, 42);
    let mut out = String::new();
    append_diagnostics(&mut out, dir.path(), TODAY);
    assert!(out.contains("none recorded"));
}

#[test]
fn the_panic_hook_records_a_safe_event_before_the_process_exits() {
    for backtrace in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "runtime_log::tests::panic_child", "--nocapture"])
            .env("CATCH_LOG_PANIC_TEST_DIR", dir.path())
            .env("CATCH_SMOKE_BACKTRACE", if backtrace { "1" } else { "0" })
            .output()
            .unwrap();
        assert!(!output.status.success());
        let saved = all_contents(dir.path());
        assert!(saved.contains("ERROR runtime.panic"), "{saved}");
        assert!(!saved.contains("secret") && !saved.contains("backtrace"));
        let stderr = String::from_utf8_lossy(&output.stderr);
        assert!(!stderr.contains("secret"));
        assert!(!String::from_utf8_lossy(&output.stdout).contains("secret"));
        assert_eq!(stderr.contains("Catch smoke panic backtrace:"), backtrace && cfg!(debug_assertions));
    }
}

#[test]
fn panic_child() {
    let Some(dir) = std::env::var_os("CATCH_LOG_PANIC_TEST_DIR") else { return };
    init(Path::new(&dir), None);
    panic!("secret prompt from /private/secret.jsonl");
}

#[cfg(unix)]
#[test]
fn logging_does_not_follow_a_symlink_into_user_files() {
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("agent.jsonl");
    fs::write(&source, "original session content").unwrap();
    let mut log = DiskLog::new(dir.path());
    fs::create_dir(&log.dir).unwrap();
    std::os::unix::fs::symlink(&source, log.dir.join(filename(TODAY / DAY_MILLIS))).unwrap();
    assert!(log.write(Event::Panic, &Details::default(), TODAY).is_err());
    assert_eq!(fs::read_to_string(&source).unwrap(), "original session content");
}

#[test]
fn repeated_failures_leave_room_for_distinct_errors_and_panics() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = DiskLog::new(dir.path());
    log.write(Event::StoreNewerSchema, &Details::default(), TODAY).unwrap();
    // Two persistent failures alternate once a second for over eight hours.
    for second in 0..30_000 {
        log.write(Event::SourceReadFailed, &Details::default(), TODAY + second * 1_000).unwrap();
        log.write(Event::WatchFailed, &Details::default(), TODAY + second * 1_000).unwrap();
    }
    let end = TODAY + 30_000_000;
    log.write(Event::Panic, &Details::default(), end).unwrap();
    let saved = contents(dir.path(), TODAY / DAY_MILLIS);
    assert!(saved.len() < DAILY_BYTES as usize / 10);
    assert!(saved.ends_with("ERROR runtime.panic\n"));
    let mut diagnostics = String::new();
    append_diagnostics(&mut diagnostics, dir.path(), end);
    let codes: Vec<_> =
        diagnostics.lines().filter_map(|line| line.split_once(" ERROR ").map(|(_, code)| code)).collect();
    assert_eq!(codes, ["store.newer_schema", "source.read_failed", "watch.failed", "runtime.panic"]);
}

#[test]
fn repetition_is_bounded_per_code_and_resumes_after_a_minute() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = DiskLog::new(dir.path());
    log.write(Event::SourceReadFailed, &Details::default(), TODAY).unwrap();
    log.write(Event::SourceReadFailed, &Details::default(), TODAY + 1).unwrap();
    log.write(Event::WatchFailed, &Details::default(), TODAY + 1).unwrap();
    log.write(Event::SourceReadFailed, &Details::default(), TODAY + 60_000).unwrap();
    let saved = contents(dir.path(), TODAY / DAY_MILLIS);
    let events: Vec<_> = saved.lines().map(|line| parse(line).unwrap().1).collect();
    assert_eq!(events, [Event::SourceReadFailed, Event::WatchFailed, Event::SourceReadFailed]);
}

#[test]
fn a_repeat_with_other_details_is_still_written() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = DiskLog::new(dir.path());
    let agent = |id: &str| {
        let mut details = Details::default();
        assert!(details.set("agent", id));
        details
    };
    log.write(Event::SourceReadFailed, &agent("codex"), TODAY).unwrap();
    log.write(Event::SourceReadFailed, &agent("codex"), TODAY + 1).unwrap();
    log.write(Event::SourceReadFailed, &agent("claude-code"), TODAY + 2).unwrap();
    let saved = contents(dir.path(), TODAY / DAY_MILLIS);
    let agents: Vec<_> =
        saved.lines().filter_map(|line| line.split_once("agent=").map(|(_, id)| id)).collect();
    assert_eq!(agents, ["codex", "claude-code"]);
}

#[test]
fn smoke_can_record_each_page_ready_while_errors_remain_deduplicated() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = DiskLog { log_each_ui_ready: true, ..DiskLog::new(dir.path()) };
    let details = Details::default();
    assert!(log.write(Event::UiReady, &details, TODAY).unwrap());
    assert!(log.write(Event::UiProcessEnded, &details, TODAY + 1).unwrap());
    assert!(log.write(Event::UiReady, &details, TODAY + 2).unwrap());
    assert!(!log.write(Event::UiProcessEnded, &details, TODAY + 3).unwrap());
    assert!(log.write(Event::UiReady, &details, TODAY + 4).unwrap());
}

#[test]
fn a_failed_write_does_not_suppress_the_retry() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = DiskLog::new(dir.path());
    fs::write(&log.dir, "not a directory").unwrap();
    assert!(log.write(Event::SourceReadFailed, &Details::default(), TODAY).is_err());
    fs::remove_file(&log.dir).unwrap();
    log.write(Event::SourceReadFailed, &Details::default(), TODAY + 1).unwrap();
    assert!(contents(dir.path(), TODAY / DAY_MILLIS).ends_with("ERROR source.read_failed\n"));
}

#[test]
fn an_unremovable_stale_entry_does_not_block_cleanup_or_current_errors() {
    let dir = tempfile::tempdir().unwrap();
    let mut log = DiskLog::new(dir.path());
    fs::create_dir(&log.dir).unwrap();
    let stale_directory = log.dir.join(filename(TODAY / DAY_MILLIS - DAYS));
    fs::create_dir(&stale_directory).unwrap();
    fs::write(stale_directory.join("keep-me"), "user data").unwrap();
    let stale_file = log.dir.join(filename(TODAY / DAY_MILLIS - DAYS - 1));
    fs::write(&stale_file, "expired log").unwrap();
    // remove_file cannot delete a directory, regardless of the test runner's permissions.
    log.write(Event::Panic, &Details::default(), TODAY).unwrap();
    assert!(contents(dir.path(), TODAY / DAY_MILLIS).ends_with("ERROR runtime.panic\n"));
    assert!(!stale_file.exists());
    assert_eq!(fs::read_to_string(stale_directory.join("keep-me")).unwrap(), "user data");
}

#[test]
fn details_reach_the_log_line_and_the_report_but_free_text_never_does() {
    let dir = tempfile::tempdir().unwrap();
    let (send, received) = std::sync::mpsc::channel();
    let sink = Some(Box::new(move |code, details: &[(&'static str, &str)]| {
        let owned = details.iter().map(|&(key, value)| (key, value.to_owned())).collect::<Vec<_>>();
        send.send((code, owned)).unwrap();
    }) as DiagnosticSink);
    let layer = LogLayer { log: Mutex::new(DiskLog::new(dir.path())), clock: || TODAY, sink };
    tracing::subscriber::with_default(tracing_subscriber::registry().with(layer), || {
        report_ui_health(catch_domain::UiHealth::RenderFailed, Some(catch_domain::UiPage::Search));
        tracing::error!(target: TARGET, event = "sync.failed", cause = "/home/u/secret prompt");
    });
    let saved = all_contents(dir.path());
    let lines: Vec<_> = saved.lines().map(|line| line.split_once(' ').unwrap().1).collect();
    assert_eq!(lines, ["ERROR ui.render_failed page=search", "ERROR sync.failed"]);
    assert!(saved.lines().all(|line| parse(line).is_some()), "the reader accepts what the log writes");
    assert!(parse(&format!("{TODAY} ERROR sync.failed cause=/home/u/secret")).is_none());
    assert_eq!(
        received.try_iter().collect::<Vec<_>>(),
        [("ui.render_failed", vec![("page", "search".into())]), ("sync.failed", vec![])]
    );
    dir.close().unwrap();
}

#[test]
fn a_long_sync_logs_where_its_time_went_and_nothing_else() {
    use catch_domain::SyncStage;
    use std::time::Duration;
    let dir = tempfile::tempdir().unwrap();
    let layer = LogLayer { log: Mutex::new(DiskLog::new(dir.path())), clock: || TODAY, sink: None };
    let subscriber = tracing_subscriber::registry().with(layer);
    let spent =
        [(SyncStage::Read, Duration::from_millis(61_000)), (SyncStage::Index, Duration::from_secs(900))];
    tracing::subscriber::with_default(subscriber, || {
        record_with(Event::SyncTimed, &Details::timing(&spent));
        tracing::info!(target: TARGET, event = "sync.timed", timing = "read:1,/private/secret:2");
        tracing::info!(target: TARGET, event = "sync.timed", timing = "read:1,index:two");
    });
    let saved = all_contents(dir.path());
    let lines: Vec<_> = saved.lines().collect();
    assert_eq!(lines.len(), 2, "an identical line within a minute is not written again");
    assert!(lines[0].ends_with(" INFO sync.timed timing=read:61000,index:900000"), "{}", lines[0]);
    assert!(lines[1].ends_with(" INFO sync.timed"), "a timing of another shape is dropped: {}", lines[1]);
    assert!(lines.iter().all(|line| parse(line).is_some()));
    assert!(!saved.contains("secret"));
}
