//! The design sample (`fixtures/engine-preview/design.json`) as the real engine reads it: the
//! design's screens run on it, so what the adapters make of its files is checked here.

use std::path::Path;

use serde_json::json;

use crate::{fixture, reads, server};

#[test]
fn the_design_sample_syncs_into_its_projects_with_the_colors_the_user_set() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/engine-preview/design.json");
    let fixture = fixture::Fixture::read(&path).unwrap();
    let data = tempfile::tempdir().unwrap();
    let server = server::Server::start(fixture, data.path().join("server")).unwrap();
    let engine = server.engine();

    let projects = reads::answer(&engine, "listProjects", &json!({})).unwrap();
    let mut named: Vec<_> = projects
        .as_array()
        .unwrap()
        .iter()
        .filter(|project| project["name"] != "")
        .map(|project| (project["name"].as_str().unwrap().to_owned(), project["color"].clone()))
        .collect();
    named.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        named,
        [
            ("catch".to_owned(), json!("blue")),
            ("catch-playground".to_owned(), json!("purple")),
            ("research".to_owned(), json!("pink")),
        ]
    );
    let all = json!({ "projectId": null, "agent": null, "archived": false, "limit": 100 });
    let sessions = reads::answer(&engine, "listSessions", &all).unwrap();
    assert_eq!(sessions["total"], 15, "{sessions}");
    // On macOS the project in the Downloads waits for the user to let Catch in there.
    let downloads = engine.host.home.join("Downloads").to_string_lossy().into_owned();
    assert!(engine.writer.read(|reader| reader.folder_requested(&downloads)).unwrap());
    let excluded = reads::answer(&engine, "excludedDirs", &json!({})).unwrap();
    assert!(excluded.to_string().contains("client-confidential"), "{excluded}");

    // Started over before the user let Catch in, as the grouping flow on macOS needs.
    server.reset(server::Start::FoldersUnasked).unwrap();
    let engine = server.engine();
    assert!(!engine.writer.read(|reader| reader.folder_requested(&downloads)).unwrap());
    server.reset(server::Start::Entered).unwrap();
    assert!(server.engine().writer.read(|reader| reader.folder_requested(&downloads)).unwrap());
    server.engine().writer.request_shutdown();
}
