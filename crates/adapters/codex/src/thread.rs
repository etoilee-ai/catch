//! What a rollout's `session_meta` says about its thread. Codex writes one rollout per thread: the
//! user's conversations, but also threads it starts itself (sub-agents it spawns, reviews,
//! compaction, memory consolidation, guardian checks). Discovery and the parser both decide from
//! the same record, so a file's role and the session its records belong to always agree.

use catch_source::HistoryBranchOrigin;
use serde_json::Value;

/// Whether the user started the thread. `source` is a plain string (`cli`, `exec`, `vscode`,
/// `mcp`, a custom client) for the user's own threads and an object for `subagent` and `internal`
/// ones; newer versions also say so in `thread_source`.
pub fn started_by_user(meta: &Value) -> bool {
    let by_source = match meta.get("source") {
        Some(Value::Object(source)) => !source.contains_key("subagent") && !source.contains_key("internal"),
        _ => true,
    };
    let by_thread_source =
        meta.get("thread_source").and_then(Value::as_str).is_none_or(|source| source == "user");
    by_source && by_thread_source
}

/// The conversation the thread's records belong to. A sub-agent's thread belongs to the
/// conversation that spawned it: newer versions name the root thread in `session_id`, older ones
/// name the parent in `parent_thread_id` or in the spawn source. Threads Codex starts on its own
/// (reviews, compaction) name none and are not conversations of the user.
pub fn conversation_id(meta: &Value) -> Option<String> {
    let text = |value: Option<&Value>| value.and_then(Value::as_str).map(str::to_owned);
    let id = text(meta.get("id"));
    if started_by_user(meta) {
        return id;
    }
    text(meta.get("session_id"))
        .filter(|root| Some(root) != id.as_ref())
        .or_else(|| text(meta.get("parent_thread_id")))
        .or_else(|| text(meta.pointer("/source/subagent/thread_spawn/parent_thread_id")))
}

pub fn history_branch_origin(record: &str) -> Option<HistoryBranchOrigin> {
    let record: Value = serde_json::from_str(record).ok()?;
    if record["type"] != "session_meta" {
        return None;
    }
    let meta = &record["payload"];
    let spawn = meta.pointer("/source/subagent/thread_spawn");
    let explicit_parent = meta["parent_thread_id"].as_str().filter(|_| meta["thread_source"] == "subagent");
    let parent = spawn.and_then(|spawn| spawn["parent_thread_id"].as_str()).or(explicit_parent)?;
    let id = meta["id"].as_str()?;
    if started_by_user(meta) || id.trim().is_empty() || parent.trim().is_empty() || id == parent {
        return None;
    }
    let session_id = conversation_id(meta)?;
    if session_id.trim().is_empty() || session_id == id {
        return None;
    }
    let label = meta["agent_nickname"]
        .as_str()
        .or_else(|| spawn.and_then(|spawn| spawn["agent_nickname"].as_str()))
        .filter(|name| !name.trim().is_empty())
        .map(str::to_owned);
    Some(HistoryBranchOrigin { id: id.to_owned(), session_id, label })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn the_users_threads_are_their_own_conversations() {
        for meta in [
            json!({ "id": "t1", "source": "cli" }),
            json!({ "id": "t1", "session_id": "t1", "source": "exec", "thread_source": "user" }),
            json!({ "id": "t1", "source": { "custom": "my-client" } }),
        ] {
            assert!(started_by_user(&meta), "{meta}");
            assert_eq!(conversation_id(&meta).as_deref(), Some("t1"));
        }
    }

    #[test]
    fn a_spawned_sub_agent_belongs_to_the_conversation_that_spawned_it() {
        let spawn = |parent: &str| json!({ "subagent": { "thread_spawn": { "parent_thread_id": parent, "depth": 1 } } });
        for meta in [
            json!({ "id": "t2", "session_id": "root", "source": spawn("t1"), "thread_source": "subagent" }),
            json!({ "id": "t2", "source": spawn("root") }),
            json!({ "id": "t2", "parent_thread_id": "root", "thread_source": "subagent" }),
        ] {
            assert!(!started_by_user(&meta), "{meta}");
            assert_eq!(conversation_id(&meta).as_deref(), Some("root"), "{meta}");
        }
        for meta in [
            json!({ "id": "t3", "session_id": "t3", "source": { "subagent": "review" } }),
            json!({ "id": "t3", "source": { "internal": "memory_consolidation" } }),
        ] {
            assert!(!started_by_user(&meta), "{meta}");
            assert_eq!(conversation_id(&meta), None, "{meta}");
        }
    }

    #[test]
    fn only_an_explicit_spawn_exposes_a_linked_history_branch() {
        let record = |meta| json!({"type":"session_meta", "payload":meta}).to_string();
        let spawned = record(json!({"id":"worker-1", "session_id":"root", "thread_source":"subagent",
            "source":{"subagent":{"thread_spawn":{"parent_thread_id":"nested", "agent_nickname":"Reader"}}}
        }));
        let retained = crate::archive_record(&spawned);
        for wire in [&spawned, &retained] {
            let origin = history_branch_origin(wire).unwrap();
            assert_eq!(
                (origin.id.as_str(), origin.session_id.as_str(), origin.label.as_deref()),
                ("worker-1", "root", Some("Reader"))
            );
        }
        let review = record(json!({"id":"worker-2", "session_id":"root", "source":{"subagent":"review"}}));
        assert!(history_branch_origin(&review).is_none());
        let unrelated =
            json!({"type":"response_item", "payload":{"text":"worker-1 belongs to root"}}).to_string();
        assert!(history_branch_origin(&unrelated).is_none());
    }
}
