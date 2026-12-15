use super::*;
use serde_json::json;

#[test]
fn fixture_destinations_cannot_escape_the_isolated_home() {
    let root = tempfile::tempdir().unwrap();
    let from = root.path().join("record.jsonl");
    std::fs::write(&from, "{}\n").unwrap();
    for key in ["agent_home", "directories"] {
        let value = if key == "agent_home" {
            json!({"agent_home": [{"from": from, "to": "../escaped.jsonl"}]})
        } else {
            json!({"directories": ["../escaped.jsonl"]})
        };
        let fixture: Fixture = serde_json::from_value(value).unwrap();
        assert!(fixture.make_home_in(&root.path().join("home"), root.path(), &[]).is_err());
        assert!(!root.path().join("home").exists());
        assert!(!root.path().join("escaped.jsonl").exists());
    }
}

#[test]
fn sources_are_relative_and_confined_to_the_corpus() {
    let root = tempfile::tempdir().unwrap();
    let corpus = root.path().join("fixtures");
    std::fs::create_dir_all(corpus.join("preview")).unwrap();
    std::fs::write(root.path().join("private.jsonl"), "private").unwrap();
    std::fs::write(corpus.join("record.jsonl"), "recorded").unwrap();
    let manifest = corpus.join("preview/scenario.json");
    for source in
        [root.path().join("private.jsonl"), corpus.join("record.jsonl"), "../../private.jsonl".into()]
    {
        std::fs::write(&manifest, json!({"agent_home": [{"from": source, "to": "record"}]}).to_string())
            .unwrap();
        assert!(Fixture::read_in(&manifest, &corpus).is_err(), "{}", source.display());
    }
    std::fs::write(
        &manifest,
        json!({"agent_home": [{"from": "../record.jsonl", "to": ".agent/record"}]}).to_string(),
    )
    .unwrap();
    let fixture = Fixture::read_in(&manifest, &corpus).unwrap();
    let home = root.path().join("home");
    fixture.make_home_in(&home, &corpus, &[]).unwrap();
    assert_eq!(std::fs::read_to_string(home.join(".agent/record")).unwrap(), "recorded");
}

#[cfg(unix)]
#[test]
fn neither_a_source_link_nor_a_nested_link_can_read_outside_the_corpus() {
    let root = tempfile::tempdir().unwrap();
    let corpus = root.path().join("fixtures");
    std::fs::create_dir_all(corpus.join("records")).unwrap();
    std::fs::write(root.path().join("private.jsonl"), "private").unwrap();
    std::os::unix::fs::symlink(root.path().join("private.jsonl"), corpus.join("records/link")).unwrap();
    let manifest = corpus.join("scenario.json");
    std::fs::write(&manifest, json!({"agent_home": [{"from": "records/link", "to": "record"}]}).to_string())
        .unwrap();
    assert!(Fixture::read_in(&manifest, &corpus).is_err());
    std::fs::write(&manifest, json!({"agent_home": [{"from": "records", "to": "records"}]}).to_string())
        .unwrap();
    let fixture = Fixture::read_in(&manifest, &corpus).unwrap();
    let home = root.path().join("home");
    assert!(fixture.make_home_in(&home, &corpus, &[]).is_err());
    assert!(!home.join("records/link").exists());
}
