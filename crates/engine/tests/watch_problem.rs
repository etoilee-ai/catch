use catch_domain::WatchProblem;
use catch_engine::WatchError;

#[test]
fn watch_errors_keep_codes_and_system_diagnostics_separate() {
    let source = || notify::Error::io(std::io::Error::other("watch unavailable"));
    let detail = catch_domain::SystemText::of(&source());
    assert_eq!(
        WatchProblem::from(&WatchError::Start(source())),
        WatchProblem::Start { detail: detail.clone() }
    );
    let path = std::path::PathBuf::from("/test/sessions");
    let problem = WatchProblem::from(&WatchError::Path { path: path.clone(), source: source() });
    assert_eq!(problem, WatchProblem::Path { path: path.to_string_lossy().into_owned(), detail });
    assert_eq!(serde_json::to_value(problem).unwrap()["code"], "path");
}
