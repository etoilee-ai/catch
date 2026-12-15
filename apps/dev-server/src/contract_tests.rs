//! The browser transport rejects misspelled arguments before running any use case.

use serde_json::json;

use crate::{fixture, reads};

#[test]
fn optional_argument_typos_are_not_silently_treated_as_absent() {
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/engine-preview/projects.json");
    let fixture = fixture::Fixture::read(&path).unwrap();
    let data = tempfile::tempdir().unwrap();
    let engine = crate::open(&fixture, data.path()).unwrap();
    crate::wait_for_sync(&engine).unwrap();
    let answer = reads::answer(&engine, "listArtifacts", &json!({ "projectID": "wrong" }));
    engine.writer.request_shutdown();
    assert!(answer.is_err(), "a misspelled project filter must not list all artifacts");
}

fn methods() -> impl Iterator<Item = &'static crate::methods::Method> {
    reads::METHODS
        .iter()
        .chain(crate::writes::METHODS)
        .chain(crate::chats::METHODS)
        .chain(crate::skills::METHODS)
        .chain(crate::terminal_command::METHODS)
}

fn camel(name: &str) -> String {
    let mut parts = name.split('_');
    let mut result = parts.next().unwrap_or_default().to_owned();
    for part in parts {
        let mut chars = part.chars();
        result.extend(chars.next().unwrap().to_uppercase());
        result.extend(chars);
    }
    result
}

#[test]
fn forwarded_methods_and_arguments_match_the_server_and_desktop_bindings() {
    use std::collections::{BTreeMap, BTreeSet};
    let transport = include_str!("../../desktop/ui/src/api/engine.ts");
    let bindings = include_str!("../../../packages/bindings/src/index.ts");
    let calls = regex::Regex::new(r#"\b(?:read|edit)(?:<[^>]*>)?\(\s*"([a-zA-Z]+)""#).unwrap();
    let forwarded: BTreeSet<_> = calls.captures_iter(transport).map(|c| c[1].to_owned()).collect();
    let served: BTreeSet<_> = methods().map(|m| m.name.to_owned()).collect();
    assert_eq!(forwarded, served, "engine.ts and the runtime method table must agree");
    assert_eq!(served.len(), methods().count(), "duplicate method registration");
    let command = regex::Regex::new(
        r#"(?m)^\s*(\w+):.*__TAURI_INVOKE.*\("[a-z_]+", (undefined|\{([^}]*)\}), options\)"#,
    )
    .unwrap();
    let desktop: BTreeMap<_, BTreeSet<_>> = command
        .captures_iter(bindings)
        .map(|c| {
            let fields = c
                .get(3)
                .map_or("", |m| m.as_str())
                .split(',')
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_owned)
                .collect();
            (c[1].to_owned(), fields)
        })
        .collect();
    // homeDir is Tauri's built-in path API rather than a generated application command.
    let shell = include_str!("../../desktop/ui/src/api/shell-tauri.ts");
    assert!(shell.contains("import { homeDir } from \"@tauri-apps/api/path\";"));
    assert!(shell.contains("homeDir: () => homeDir()"));
    assert!(!desktop.contains_key("homeDir"));
    for method in methods() {
        if method.name == "homeDir" {
            assert!(method.fields.is_empty());
            continue;
        }
        let fields: BTreeSet<_> = method.fields.iter().map(|field| camel(field)).collect();
        assert_eq!(
            Some(&fields),
            desktop.get(method.name),
            "{} must be a desktop command with the same arguments",
            method.name
        );
    }
}

#[test]
fn every_method_rejects_unknown_fields_before_reading_or_writing() {
    let path =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/engine-preview/projects.json");
    let fixture = fixture::Fixture::read(&path).unwrap();
    let data = tempfile::tempdir().unwrap();
    let engine = crate::open(&fixture, data.path()).unwrap();
    crate::wait_for_sync(&engine).unwrap();
    for method in methods() {
        let error = (method.call)(&engine, &json!({ "__typo": null })).unwrap_err();
        let wire = serde_json::to_value(error).unwrap();
        assert_eq!(wire["kind"], "failed", "{}", method.name);
        assert!(wire["message"].as_str().unwrap().contains("unknown field"), "{}: {wire}", method.name);
    }
    // Optional arguments accept both omission and explicit null, but never an unknown spelling.
    for args in [json!({}), json!({ "projectId": null })] {
        assert!(reads::answer(&engine, "listArtifacts", &args).is_ok());
    }
    assert!(reads::answer(&engine, "listSessions", &json!({ "archived": "false", "limit": 10 })).is_err());
    assert!(
        crate::writes::answer(&engine, "finishFirstRun", &json!({ "editReceipt": null })).unwrap().is_err()
    );
    let agents = reads::answer(&engine, "listAgents", &json!({})).unwrap();
    assert_eq!(agents, serde_json::to_value(&engine.agents).unwrap());
    engine.writer.request_shutdown();
}

#[test]
fn event_payload_is_the_domain_contract() {
    let events = crate::events::Events::default();
    let listener = events.subscribe();
    events.publish(catch_domain::Changes::EDITS, &["receipt".to_owned()]);
    let json = listener.recv().unwrap().data().unwrap();
    let data: catch_domain::DataChanged = serde_json::from_str(&json).unwrap();
    assert_eq!(data.changes, catch_domain::Changes::EDITS);
    assert_eq!(data.receipts, ["receipt"]);
}
