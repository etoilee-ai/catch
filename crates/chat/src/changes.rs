//! Bounded change positions, not copies of transcript bodies. Broadcast events remain data-free.
use std::collections::{BTreeMap, VecDeque};

use catch_domain::{ChatDelta, ChatEntryChange, ChatSnapshot};

const RETAINED_CHANGES: usize = 512;

struct Position {
    revision: u32,
    index: usize,
    /// A byte boundary in the retained entry text; None means replace the whole entry.
    append_from: Option<usize>,
}

#[derive(Default)]
pub(super) struct Changes {
    revision: u32,
    positions: VecDeque<Position>,
    reset_floor: u32,
}

impl Changes {
    pub fn latest_index(&self) -> Option<usize> {
        self.positions.back().map(|position| position.index)
    }

    pub fn record(&mut self, index: usize, append_from: Option<usize>) {
        self.revision = self.revision.wrapping_add(1);
        if self.revision == 0 {
            self.positions.clear();
            self.reset_floor = 0;
        }
        self.positions.push_back(Position { revision: self.revision, index, append_from });
        if self.positions.len() > RETAINED_CHANGES {
            self.positions.pop_front();
        }
    }

    pub fn invalidate(&mut self) {
        self.revision = self.revision.wrapping_add(1);
        self.positions.clear();
        self.reset_floor = self.revision;
    }

    pub fn read(&self, cursor: Option<u32>, source: &ChatSnapshot, mut snapshot: ChatSnapshot) -> ChatDelta {
        let reset = cursor.is_none_or(|cursor| {
            cursor > self.revision
                || cursor < self.reset_floor
                || self.positions.front().is_some_and(|first| cursor < first.revision.saturating_sub(1))
        });
        let mut changes = Vec::new();
        if reset {
            snapshot.entries.clone_from(&source.entries);
        } else {
            let mut positions: BTreeMap<usize, Option<usize>> = BTreeMap::new();
            for position in self.positions.iter().filter(|p| p.revision > cursor.unwrap_or(0)) {
                positions
                    .entry(position.index)
                    .and_modify(|from| {
                        if position.append_from.is_none() {
                            *from = None;
                        }
                    })
                    .or_insert(position.append_from);
            }
            for (index, from) in positions {
                let entry = &source.entries[index];
                changes.push(if let Some(from) = from {
                    ChatEntryChange::Append {
                        index: index as u32,
                        text: entry.text[from..].into(),
                        reply_stage: entry.reply_stage,
                    }
                } else {
                    ChatEntryChange::Replace { index: index as u32, entry: Box::new(entry.clone()) }
                });
            }
        }
        ChatDelta { cursor: self.revision, reset, snapshot, changes }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::state::{Live, State};
    use catch_domain::{ChatKind, ChatPhase, ChatReplyStage};
    use std::sync::{Arc, Mutex};

    fn live() -> Live {
        Live {
            changed: Arc::new(|| {}),
            runs: Arc::new(|_| {}),
            ended: Default::default(),
            inputs: std::sync::Arc::new(|_| {}),
            state: Mutex::new(State::new(ChatSnapshot {
                runtime_id: "r".into(),
                agent: "codex".into(),
                session_id: Some("s".into()),
                cwd: "/work".into(),
                phase: ChatPhase::Running,
                turn: 1,
                can_steer: false,
                streaming_entry_id: None,
                entries: Vec::new(),
                history_notice: None,
                requests: Vec::new(),
                error: None,
                auth_required: false,
                stop_reason: None,
            })),
        }
    }

    #[test]
    fn streaming_large_history_transfers_only_new_utf8_text_and_metadata() {
        let live = live();
        live.edit(|s| s.text(ChatKind::Assistant, &"a".repeat(10 * 1024 * 1024))).unwrap();
        let first = live.changes(None);
        assert!(first.reset);
        assert!(live.summary().entries.is_empty());
        live.edit(|s| s.text(ChatKind::Assistant, "世界")).unwrap();
        live.edit(|s| s.text(ChatKind::Assistant, "！")).unwrap();
        let delta = live.changes(Some(first.cursor));
        assert!(!delta.reset);
        assert!(delta.snapshot.entries.is_empty());
        assert!(
            matches!(&delta.changes[..], [ChatEntryChange::Append { index: 0, text, reply_stage: None }] if text == "世界！")
        );
        assert!(serde_json::to_vec(&delta).unwrap().len() < 1024);
        assert!(live.changes(Some(delta.cursor)).changes.is_empty());
        live.edit(State::mark_final_reply);
        let finality = live.changes(Some(delta.cursor));
        assert!(matches!(&finality.changes[..], [ChatEntryChange::Append {
            index: 0, text, reply_stage: Some(ChatReplyStage::Final)
        }] if text.is_empty()));
        assert!(serde_json::to_vec(&finality).unwrap().len() < 1024);
    }

    #[test]
    fn text_followed_by_a_tool_result_or_image_is_not_the_terminal_reply() {
        let live = live();
        live.edit(|s| {
            s.prompt("Make an illustration").unwrap();
            s.update(&serde_json::json!({"sessionUpdate":"tool_call", "toolCallId":"a"})).unwrap();
            s.text(ChatKind::Assistant, "I will make the illustration").unwrap();
            s.update(&serde_json::json!({"sessionUpdate":"tool_call_update", "toolCallId":"a"})).unwrap();
            s.mark_final_reply();
            assert_eq!(s.view.entries.last().unwrap().reply_stage, None);
            s.prompt("Send the image only").unwrap();
            s.update(&serde_json::json!({"sessionUpdate":"agent_message_chunk", "content":{"type":"image"}}))
                .unwrap();
            s.mark_final_reply();
        });
        assert!(live.snapshot().entries.iter().all(|entry| entry.reply_stage.is_none()));
    }

    #[test]
    fn rejected_tool_insertions_keep_the_cursor_and_published_entries_unchanged() {
        let live = live();
        let first = live.changes(None);
        let error = live.edit(|s| {
            s.bytes = crate::state::MEMORY_LIMIT - 256;
            s.update(&serde_json::json!({"sessionUpdate":"tool_call", "toolCallId":"limit", "title":"write file"}))
        }).unwrap_err();
        let _ = live.end_with_error(ChatPhase::Failed, error);
        let delta = live.changes(Some(first.cursor));
        assert_eq!(delta.snapshot.phase, ChatPhase::Failed);
        assert_eq!(
            delta.snapshot.error,
            Some(catch_domain::ChatFailure::ChatIssue { reason: catch_domain::ChatIssue::MemoryLimit })
        );
        // Failure metadata still reaches the reader without publishing an unadmitted row.
        assert!(live.snapshot().entries.is_empty());
        assert!(delta.changes.is_empty());
        assert_eq!(delta.cursor, first.cursor);
        assert!(!delta.reset);
        assert_eq!(live.state.lock().unwrap().bytes, crate::state::MEMORY_LIMIT - 256);
    }

    #[test]
    fn chat_changes_ui_contract() {
        let live = live();
        live.edit(|s| s.text(ChatKind::Assistant, "Hello")).unwrap();
        let initial = live.changes(None);
        live.edit(|s| s.text(ChatKind::Assistant, " 世界")).unwrap();
        let append = live.changes(Some(initial.cursor));
        live.edit(|s| {
            s.update(&serde_json::json!({
                "sessionUpdate":"tool_call", "toolCallId":"t", "title":"Check notes", "status":"in_progress",
            }))
            .unwrap();
            s.update(&serde_json::json!({
                "sessionUpdate":"tool_call_update", "toolCallId":"t", "status":"completed",
            }))
            .unwrap();
        });
        let tool = live.changes(Some(append.cursor));

        // Advance beyond the retained cursor window with short updates to the same entry.
        for _ in 0..=RETAINED_CHANGES {
            live.edit(|s| s.text(ChatKind::Assistant, ".")).unwrap();
        }
        let reset = live.changes(Some(tool.cursor));
        assert!(reset.reset);
        let idle = live.changes(Some(reset.cursor));
        let mut actual = serde_json::json!([
            { "cursor": null, "delta": initial },
            { "cursor": initial.cursor, "delta": append },
            { "cursor": append.cursor, "delta": tool },
            { "cursor": tool.cursor, "delta": reset },
            { "cursor": reset.cursor, "delta": idle },
        ]);
        actual.sort_all_objects();
        let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../fixtures/ui-contract/chat-changes.json");
        if std::env::var_os("UPDATE_UI_CONTRACT").is_some() {
            let json = serde_json::to_string_pretty(&actual).unwrap();
            std::fs::write(&path, json + "\n").unwrap();
        }
        let expected: serde_json::Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            actual, expected,
            "regenerate with UPDATE_UI_CONTRACT=1 cargo test -p catch-chat chat_changes_ui_contract"
        );
    }

    #[test]
    fn expired_cursors_reset_and_repeated_tool_updates_return_only_the_latest_entry() {
        let live = live();
        let first = live.changes(None);
        for _ in 0..=RETAINED_CHANGES {
            live.edit(|s| s.text(ChatKind::Assistant, "x")).unwrap();
        }
        let reset = live.changes(Some(first.cursor));
        assert!(reset.reset);
        assert_eq!(reset.snapshot.entries[0].text.len(), RETAINED_CHANGES + 1);
        for status in ["in_progress", "completed"] {
            live.edit(|s| s.update(&serde_json::json!({"sessionUpdate":"tool_call_update", "toolCallId":"t", "status":status}))).unwrap();
        }
        let delta = live.changes(Some(reset.cursor));
        assert!(
            matches!(&delta.changes[..], [ChatEntryChange::Replace { index: 1, entry }] if entry.status == "completed")
        );
    }
}
