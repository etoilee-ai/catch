//! The usage events of docs/TELEMETRY.md: catalogue, buckets and what goes out.

use serde_json::json;

use super::*;

#[test]
fn every_usage_event_is_in_the_catalog_with_only_closed_values() {
    let catalog = crate::catalog();
    for usage in crate::usage::every() {
        assert!(
            catalog.contains(&format!("| `{}` |", usage.name())),
            "{} is not in the catalog",
            usage.name()
        );
        for (key, value) in usage.properties() {
            let text = value.as_str().unwrap_or_else(|| panic!("{key} is not a label"));
            assert!(text.len() <= 16 && !text.contains('/'), "{key}={text}");
        }
    }
}

#[test]
fn counts_and_durations_leave_only_as_buckets() {
    use crate::usage::{count, duration, rank};
    assert_eq!(
        [count(0), count(1), count(5), count(6), count(100), count(501)],
        ["0", "1", "2-5", "6-20", "21-100", "501+"]
    );
    assert_eq!(
        [duration(999), duration(1_000), duration(119_999), duration(120_000)],
        ["<1s", "1-3s", "30s-2m", "2m+"]
    );
    assert_eq!([rank(1), rank(3), rank(10), rank(11)], ["1", "2-3", "4-10", "11+"]);
}

#[test]
fn usage_goes_out_under_its_own_identifier_with_the_ui_language() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = with_usage(telemetry(dir.path()));
    telemetry.record_usage(&Usage::SearchPerformed { results: 37 });
    telemetry.set_ui_language(catch_domain::Language::Zh);
    telemetry.record_usage(&Usage::SourceLocationChosen { agent: "Codex /Users/me".into(), reset: true });
    let recorder = Recorder::answering(vec![]);
    telemetry.upload_once(Kind::Usage, &recorder, Pacing::default());
    let sent = recorder.sent();
    assert_eq!(sent.len(), 1);
    assert_eq!(
        sent[0].1["batch"].as_array().unwrap().len(),
        1,
        "the language change starts a batch of its own"
    );
    let anon_id = std::fs::read_to_string(dir.path().join("telemetry/anon_id")).unwrap();
    let first = &sent[0].1["batch"][0];
    assert_eq!(first["distinct_id"], json!(anon_id));
    assert_eq!(first["event"], "search_performed");
    assert_eq!(first["properties"]["results"], "21-100");
    assert!(first["properties"].get("ui_language").is_none());
    assert!(!dir.path().join("telemetry/install_id").exists());
    telemetry.upload_once(Kind::Usage, &recorder, Pacing::default());
    let second = &recorder.sent()[1].1["batch"][0]["properties"];
    assert_eq!(second["ui_language"], "zh");
    assert_eq!(second["agent"], "other", "an id that is not an agent's is never sent");
    assert_eq!(second["how"], "reset");
}

#[test]
fn a_native_turn_reports_its_duration_only_when_its_start_was_seen() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = with_usage(telemetry(dir.path()));
    telemetry.turn_started("codex", "s1", 1_000);
    let completed = telemetry.finish_turn("codex", "s1", 46_000, &catch_domain::ChatRunEnd::Completed);
    let quit = telemetry.finish_turn("codex", "s2", 46_000, &catch_domain::ChatRunEnd::Quit);
    // Finishing only counts: the chat calls it under its own state lock, where no file is written.
    assert_eq!(pending(&telemetry, Kind::Usage), 0);
    telemetry.record_usage(&completed);
    telemetry.record_usage(&quit);
    let recorder = Recorder::answering(vec![]);
    telemetry.upload_once(Kind::Usage, &recorder, Pacing::default());
    let batch = &recorder.sent()[0].1["batch"];
    assert_eq!(batch[0]["properties"]["duration"], "30s-2m");
    assert_eq!(batch[0]["properties"]["outcome"], "completed");
    assert!(batch[1]["properties"].get("duration").is_none());
    assert_eq!(batch[1]["properties"]["outcome"], "quit");
}

#[test]
fn only_an_in_app_update_is_counted_and_by_how_it_ended() {
    let dir = tempfile::tempdir().unwrap();
    let launch = |version: &str| {
        let telemetry = with_usage(Telemetry::new(dir.path(), config(), common(version), at_now));
        telemetry.launched();
        telemetry
    };
    let outcomes = |telemetry: &Telemetry| {
        let recorder = Recorder::answering(vec![]);
        telemetry.upload_once(Kind::Usage, &recorder, Pacing::default());
        let sent = recorder.sent();
        let batch = sent.first().map(|(_, body)| body["batch"].clone()).unwrap_or_default();
        let events = batch.as_array().cloned().unwrap_or_default();
        events
            .iter()
            .filter(|event| event["event"] == "update_installed")
            .map(|event| event["properties"]["outcome"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    // Installing another version by hand, or going back to an older one, is not an update.
    let first = launch("0.4.0");
    assert!(outcomes(&first).is_empty());
    let by_hand = launch("0.3.0");
    assert!(outcomes(&by_hand).is_empty());
    // The installer may exit Catch, so the next launch tells how an update ended.
    by_hand.update_starting();
    let updated = launch("0.5.0");
    assert_eq!(outcomes(&updated), ["installed"]);
    updated.update_starting();
    let unchanged = launch("0.5.0");
    assert_eq!(outcomes(&unchanged), ["failed"]);
    // A failure the UI saw is counted then, and not again at the next launch.
    unchanged.update_starting();
    unchanged.update_failed();
    assert_eq!(outcomes(&unchanged), ["failed"]);
    assert!(outcomes(&launch("0.5.0")).is_empty());
}
