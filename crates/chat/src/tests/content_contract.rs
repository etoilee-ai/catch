//! Shared expected views keep the SDK replay and the UI's output actions on the same contract.

use std::path::Path;

use super::*;

const CONTRACT: &str = "docs/conversation-content.md";

#[test]
fn typed_protocol_replays_preserve_declared_content_and_complete_details() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/conversation-content");
    let manifest = read_json(&root.join("manifest.json"));
    assert_eq!(manifest["schemaVersion"], 1);
    for case in manifest["replayCases"].as_array().unwrap() {
        replay(&root, case);
    }
}

#[test]
fn recorded_source_output_policy_survives_loading_and_a_fresh_connection() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/conversation-content");
    let manifest = read_json(&root.join("manifest.json"));
    let case = manifest["replayCases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|case| case["id"] == "native-codex-continuation")
        .unwrap();
    let expected = read_json(&root.join(case["expected"].as_str().unwrap()));
    for _ in 0..2 {
        let (_, live, _, _) = setup(Some(case["sessionId"].as_str().unwrap()));
        live.edit(|state| {
            seed_recorded_history(state, &root, case, expected["source"].as_array().unwrap().len());
            state.view.phase = ChatPhase::Ready;
            state.finish_loading().expect(CONTRACT);
        });
        let snapshot = live.snapshot();
        let mut actual = serde_json::to_value(&snapshot.entries[4]).unwrap();
        actual.as_object_mut().unwrap().remove("id");
        assert_eq!(actual, expected["source"][4]["entry"], "recorded source facts survive ({CONTRACT})");
        assert_eq!(actual["detail_format"], "source_text_blocks");
        assert_eq!(actual["text"], expected["source"][4]["copy_text"]);
    }
}

fn replay(root: &Path, case: &serde_json::Value) {
    let session = case["sessionId"].as_str().unwrap();
    let (chats, live, _, _) = setup(Some(session));
    let loading = case["loadingCount"].as_u64().map(|count| count as usize);
    live.edit(|state| {
        state.view.agent = case["agent"].as_str().unwrap().into();
        if let Some(count) = case["recordedHistoryRows"].as_u64() {
            seed_recorded_history(state, root, case, count as usize);
        }
        if loading.is_none() {
            start_prompt(state, root, case);
        }
    });
    for (index, wire) in
        read_json(&root.join(case["updates"].as_str().unwrap())).as_array().unwrap().iter().enumerate()
    {
        if loading == Some(index) {
            live.edit(|state| {
                state.view.phase = ChatPhase::Ready;
                state.finish_loading().expect(CONTRACT);
                start_prompt(state, root, case);
            });
        }
        let envelope = if wire["method"] == "session/update" {
            wire["params"].clone()
        } else if wire.get("update").is_some() {
            wire.clone()
        } else {
            json!({"sessionId":session,"update":wire})
        };
        // This is the same typed SDK boundary used before State::update in runtime.rs.
        let notification: SessionNotification = serde_json::from_value(envelope.clone()).expect(CONTRACT);
        assert_eq!(
            notification.session_id.to_string(),
            session,
            "captured notification belongs to this session"
        );
        let update = serde_json::to_value(notification.update).unwrap();
        assert_sdk_delivery(&envelope["update"], &update);
        live.edit(|state| state.update(&update)).expect(CONTRACT);
    }
    if ended_turn(root, case) {
        live.edit(|state| {
            state.mark_final_reply();
            state.view.phase = ChatPhase::Ready;
        });
    }
    let rows: Vec<_> = live
        .snapshot()
        .entries
        .iter()
        .map(|entry| {
            let mut value = serde_json::to_value(entry).unwrap();
            value.as_object_mut().unwrap().remove("id");
            let detail = (entry.detail_bytes > 0 && entry.unavailable_bytes == 0).then(|| {
                chats
                    .detail_versioned("runtime-1", &entry.id, entry.detail_revision.as_deref())
                    .expect(CONTRACT)
            });
            json!({"entry":value,"detail":detail})
        })
        .collect();
    let expected_path = root.join(case["expected"].as_str().unwrap());
    let mut expected = read_json(&expected_path);
    if std::env::var_os("UPDATE_CONTENT_CONTRACT").is_some() {
        let previous = expected["rows"].as_array_mut().unwrap();
        assert_eq!(previous.len(), rows.len(), "review row identities before updating ({CONTRACT})");
        for (expected, actual) in previous.iter_mut().zip(&rows) {
            expected["entry"] = actual["entry"].clone();
            expected["detail"] = actual["detail"].clone();
        }
        std::fs::write(&expected_path, serde_json::to_string_pretty(&expected).unwrap() + "\n").unwrap();
    }
    let semantic: Vec<_> = expected["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| json!({"entry":row["entry"],"detail":row["detail"]}))
        .collect();
    assert_eq!(rows, semantic, "{}: source review required ({CONTRACT})", case["id"]);
}

fn ended_turn(root: &Path, case: &serde_json::Value) -> bool {
    let Some(path) = case["responses"].as_str() else { return case["endTurn"] == true };
    let requests = read_json(&root.join(case["requests"].as_str().expect(CONTRACT)));
    let request = requests
        .as_array()
        .expect(CONTRACT)
        .iter()
        .find(|request| request["method"] == "session/prompt")
        .expect(CONTRACT);
    let responses = read_json(&root.join(path));
    let response = responses
        .as_array()
        .expect(CONTRACT)
        .iter()
        .find(|response| response["id"] == request["id"])
        .expect(CONTRACT);
    assert_eq!(response["result"]["stopReason"], "end_turn", "actual capture must finish its turn");
    true
}

fn start_prompt(state: &mut State, root: &Path, case: &serde_json::Value) {
    let requests = case["requests"].as_str().map(|path| read_json(&root.join(path)));
    let actual = requests.as_ref().map(|requests| {
        let request = requests
            .as_array()
            .expect(CONTRACT)
            .iter()
            .find(|request| request["method"] == "session/prompt")
            .expect(CONTRACT);
        assert_eq!(
            request["params"]["sessionId"], case["sessionId"],
            "actual prompt belongs to this session"
        );
        let blocks = request["params"]["prompt"].as_array().expect(CONTRACT);
        assert_eq!(blocks.len(), 1, "this captured prompt has one actual text block");
        blocks[0]["text"].as_str().expect(CONTRACT)
    });
    if let Some(prompt) = actual.or_else(|| case["prompt"].as_str()) {
        state.prompt(prompt).expect(CONTRACT);
    }
    state.view.phase = ChatPhase::Running;
}

fn seed_recorded_history(state: &mut State, root: &Path, case: &serde_json::Value, count: usize) {
    let expected = read_json(&root.join(case["expected"].as_str().expect(CONTRACT)));
    let entries: Vec<_> = expected["source"]
        .as_array()
        .expect(CONTRACT)
        .iter()
        .take(count)
        .enumerate()
        .map(|(index, row)| {
            let mut entry = row["entry"].clone();
            entry["id"] = json!(format!("recorded-{index}"));
            serde_json::from_value(entry).expect(CONTRACT)
        })
        .collect();
    assert_eq!(entries.len(), count, "recorded baseline must be complete ({CONTRACT})");
    state
        .seed_history(catch_domain::ChatHistory {
            agent: case["agent"].as_str().expect(CONTRACT).into(),
            session_id: case["sessionId"].as_str().expect(CONTRACT).into(),
            cwd: Some("/example/content".into()),
            git_branch: None,
            branches: Vec::new(),
            archived: Some(false),
            source_available: true,
            entries,
            notice: None,
        })
        .expect(CONTRACT);
}

fn assert_sdk_delivery(wire: &serde_json::Value, delivered: &serde_json::Value) {
    if let Some(content) = wire["content"].as_array().filter(|content| !content.is_empty()) {
        assert_eq!(
            Some(content.len()),
            delivered["content"].as_array().map(Vec::len),
            "SDK skipped formal content: review compatibility, not the expected snapshot ({CONTRACT})"
        );
    }
    for field in ["rawInput", "rawOutput"] {
        if let Some(original) = wire.get(field).filter(|value| !value.is_null()) {
            assert_eq!(
                Some(original),
                delivered.get(field),
                "SDK changed {field}: review compatibility before updating expectations ({CONTRACT})"
            );
        }
    }
}

fn read_json(path: &Path) -> serde_json::Value {
    serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
}
