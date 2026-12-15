use super::*;

#[test]
fn opt_in_retries_failed_startup_cleanup_before_enabling() {
    for file in ["error.jsonl", "install_id"] {
        let dir = tempfile::tempdir().unwrap();
        let blocked = dir.path().join("telemetry").join(file);
        std::fs::create_dir_all(&blocked).unwrap();
        let t = telemetry(dir.path());
        assert!(t.set(TelemetryStream::Diagnostics, true).is_err());
        assert!(!t.settings().unwrap().diagnostics);
        std::fs::remove_dir(&blocked).unwrap();
        assert!(t.set(TelemetryStream::Diagnostics, true).unwrap().diagnostics);
        let id = t.settings().unwrap().diagnostic_id;
        t.record_error("sync.failed", &[]);
        assert_eq!(t.set(TelemetryStream::Diagnostics, true).unwrap().diagnostic_id, id);
        assert_eq!(pending(&t, Kind::Error), 1);
    }
}

#[test]
fn transient_preference_read_failure_preserves_identifiers_and_unsent_reports() {
    let dir = tempfile::tempdir().unwrap();
    let t = reporting(dir.path());
    let id = t.settings().unwrap().diagnostic_id.unwrap();
    t.record_error("sync.failed", &[]);
    let path = dir.path().join("telemetry/switches.json");
    let saved = path.with_extension("saved");
    std::fs::rename(&path, &saved).unwrap();
    std::fs::create_dir(&path).unwrap();
    assert!(t.set(TelemetryStream::Diagnostics, true).is_err());
    assert_eq!(pending(&t, Kind::Error), 1);
    let t = telemetry(dir.path());
    assert!(t.settings().is_err());
    std::fs::remove_dir(&path).unwrap();
    std::fs::rename(&saved, &path).unwrap();
    assert_eq!(t.settings().unwrap().diagnostic_id, Some(id));
    assert_eq!(pending(&t, Kind::Error), 1);
}
