//! A preview is immutable and single-use; rendering it never launches an agent.
use std::path::Path;

use super::state::{State, entry};
use super::{ChatError, Chats, check_working_directory, recover};
use catch_domain::{ChatHandoff, ChatHandoffText, ChatKind, ChatSnapshot};
use catch_source::SourceAdapter;
use catch_store::Reader;

impl State {
    /// A user message that is not the user's words shows apart once it is complete: a prompt
    /// Catch sends, or a replayed one that the next update or the end of loading completes, as
    /// the history read from the agent's file shows it. A handoff keeps the user's instruction.
    pub(super) fn settle_prompt(&mut self) -> Result<(), ChatError> {
        let Some(index) = self.view.entries.len().checked_sub(1) else { return Ok(()) };
        let last = &mut self.view.entries[index];
        // Streamed replies grow with every chunk; only a user message can be someone else's.
        if last.kind != ChatKind::User {
            return Ok(());
        }
        let Some(relay) = catch_source::relay::parse(&last.text) else { return Ok(()) };
        let said =
            relay.instruction.map(|text| entry(format!("{}-said", last.id), ChatKind::User, text.into()));
        (last.kind, last.text) = (ChatKind::Context, relay.context.to_owned());
        self.changes.record(index, None);
        if let Some(said) = said {
            self.reserve(256)?;
            self.view.entries.push(said);
            self.changes.record(index + 1, None);
        }
        Ok(())
    }
}

impl Chats {
    #[expect(
        clippy::too_many_arguments,
        reason = "the sources, the store and each thing the user chose to hand off"
    )]
    pub fn prepare_handoff(
        &self,
        adapters: &[SourceAdapter],
        reader: &Reader,
        agent: &str,
        session_id: &str,
        target: &str,
        text: &ChatHandoffText,
        working_directory: Option<&str>,
    ) -> Result<ChatHandoff, ChatError> {
        let ChatHandoffText { context: edited, instruction } = text;
        if edited.trim().is_empty() || edited.len() + instruction.len() > 1024 * 1024 {
            return Err(ChatError::Issue(catch_domain::ChatIssue::InvalidHandoffContext));
        }
        self.config(adapters, target)?;
        let source = reader
            .session(agent, session_id)?
            .ok_or(ChatError::History(catch_domain::HistoryIssue::ConversationRemoved))?;
        let cwd = match working_directory {
            Some(path) if Path::new(path).is_absolute() => path.to_owned(),
            Some(_) => return Err(ChatError::Issue(catch_domain::ChatIssue::WorkingDirectoryNotAbsolute)),
            None => source.cwd.ok_or(ChatError::NoDirectory)?,
        };
        check_working_directory(&cwd)?;
        // The marker records where the generated context ends, so the user's instruction alone
        // counts as what they said in the new conversation.
        let context = super::redact_text(edited);
        let said = super::redact_text(instruction);
        let markdown = catch_source::relay::wrap(agent, session_id, &context.markdown, &said.markdown)
            .ok_or_else(|| ChatError::Issue(catch_domain::ChatIssue::RelayIdentityNotEncodable))?;
        let id = format!("preview-{}", self.sequence.fetch_add(1, std::sync::atomic::Ordering::Relaxed));
        let masked = context.masked + said.masked;
        let preview = ChatHandoff { id: id.clone(), target: target.into(), cwd, markdown, masked };
        let mut prepared = recover(&self.prepared);
        if prepared.len() >= 8 {
            return Err(ChatError::Issue(catch_domain::ChatIssue::TooManyHandoffs));
        }
        prepared.insert(id, preview.clone());
        Ok(preview)
    }

    pub fn discard_handoff(&self, id: &str) {
        recover(&self.prepared).remove(id);
    }

    /// The agent a prepared hand-off goes to, while it is still prepared.
    pub fn handoff_target(&self, id: &str) -> Option<String> {
        recover(&self.prepared).get(id).map(|preview| preview.target.clone())
    }

    pub fn start_handoff(&self, adapters: &[SourceAdapter], id: &str) -> Result<ChatSnapshot, ChatError> {
        let preview = recover(&self.prepared)
            .remove(id)
            .ok_or_else(|| ChatError::Issue(catch_domain::ChatIssue::HandoffUsed))?;
        self.start(adapters, &preview.target, &preview.cwd, None, Some(preview.markdown), None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use catch_domain::HostEnv;
    #[test]
    fn preview_keeps_redacted_context_when_the_worktree_moves() {
        let dir = tempfile::tempdir().unwrap();
        let work = dir.path().join("worktree");
        std::fs::create_dir(&work).unwrap();
        let cli = dir.path().join("cli");
        std::fs::write(&cli, "test path, never executed").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let host = HostEnv {
            home: dir.path().into(),
            vars: [
                ("CATCH_CODEX_ACP_PATH".into(), cli.as_os_str().to_owned()),
                ("CATCH_CODEX_PATH".into(), cli.as_os_str().to_owned()),
            ]
            .into(),
        };
        let (chats, adapters) = crate::test_support::chats(host, dir.path());
        let text = &ChatHandoffText {
            context: "继续 API_TOKEN=secretvalue123".into(),
            instruction: "再用 OTHER_TOKEN=secretvalue456 测试".into(),
        };
        let mut writer = catch_store::Writer::open(&dir.path().join("data")).unwrap();
        crate::test_support::add(&mut writer, "source-1", &work);
        let preview = chats
            .prepare_handoff(&adapters, writer.reader(), "claude-code", "source-1", "codex", text, None)
            .unwrap();
        assert_eq!(preview.cwd, work.to_string_lossy());
        assert_eq!(preview.masked, 2);
        assert!(!preview.markdown.contains("secretvalue"));
        let relay = catch_source::relay::parse(&preview.markdown).unwrap();
        assert_eq!(relay.session_id, "source-1");
        assert_eq!(relay.context, "继续 API_TOKEN=[REDACTED]");
        assert_eq!(relay.instruction, Some("再用 OTHER_TOKEN=[REDACTED] 测试"));
        assert_eq!(chats.handoff_target(&preview.id).as_deref(), Some("codex"));
        chats.discard_handoff(&preview.id);
        assert_eq!(chats.handoff_target(&preview.id), None);
        assert!(chats.start_handoff(&adapters, &preview.id).is_err());
        assert!(chats.list().is_empty());
        assert!(
            chats
                .open_with_history(&[], writer.reader(), "claude-code", "source-1", || {
                    panic!("archived-only conversations never request a live baseline")
                })
                .unwrap_err()
                .to_string()
                .contains("read-only")
        );

        let moved = dir.path().join("worktree moved");
        std::fs::rename(&work, &moved).unwrap();
        let prepare = |path| {
            chats.prepare_handoff(&adapters, writer.reader(), "claude-code", "source-1", "codex", text, path)
        };
        assert!(prepare(None).unwrap_err().to_string().contains("Working directory is missing"));
        assert!(prepare(Some("worktree moved")).unwrap_err().to_string().contains("absolute"));
        let replacement = prepare(moved.to_str()).unwrap();
        assert_eq!(replacement.cwd, moved.to_string_lossy());
        assert_eq!(replacement.markdown, preview.markdown);
        assert!(chats.list().is_empty());

        // A directory can disappear after the user reviewed the preview.
        std::fs::rename(moved, work).unwrap();
        assert!(
            chats
                .start_handoff(&adapters, &replacement.id)
                .unwrap_err()
                .to_string()
                .contains("Working directory is missing")
        );
        assert!(chats.list().is_empty());
    }
}

#[cfg(test)]
mod rebuild_tests {
    use catch_domain::{Cursor, Event, FileRole, Fingerprint, ParsedRecord};
    use catch_store::{FileKey, Writer};
    #[test]
    fn relay_is_reconstructed_from_the_archive_after_the_index_is_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Writer::open(dir.path()).unwrap();
        let text = catch_source::relay::wrap("codex", "source", "上下文", "继续修复").unwrap();
        let cursor = Cursor {
            offset: 1,
            fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
            size: 1,
            modified: 0,
            compressed: false,
        };
        writer
            .append(
                FileKey { agent: "claude-code", path: "/gone/session.jsonl" },
                FileRole::Main,
                &cursor,
                &[serde_json::to_string(&text).unwrap()],
                1,
            )
            .unwrap();
        let index = |writer: &mut Writer| {
            for work in writer.reader().pending_index_work().unwrap() {
                let records = writer.reader().records(work.file_id, work.version, 0).unwrap();
                let parsed: Vec<_> = records
                    .into_iter()
                    .map(|(seq, record)| {
                        let mut parsed = ParsedRecord {
                            session_id: Some("target".into()),
                            events: vec![Event::Prompt { text: serde_json::from_str(&record).unwrap() }],
                            ..Default::default()
                        };
                        catch_source::relay::extract(&mut parsed);
                        (seq, parsed)
                    })
                    .collect();
                writer.apply_index(&work, &parsed, 1).unwrap();
            }
        };
        index(&mut writer);
        let before = writer.reader().chat_relays().unwrap();
        assert_eq!(before.len(), 1);
        assert_eq!(before[0].source_session_id, "source");
        assert_eq!(
            writer.reader().session("claude-code", "target").unwrap().unwrap().first_prompt.as_deref(),
            Some("继续修复")
        );
        drop(writer);
        std::fs::remove_file(dir.path().join("index.db")).unwrap();
        let mut rebuilt = Writer::open(dir.path()).unwrap();
        index(&mut rebuilt);
        assert_eq!(rebuilt.reader().chat_relays().unwrap(), before);
    }
}

#[cfg(test)]
mod replay_tests {
    use super::State;
    use catch_domain::{ChatKind, ChatPhase, ChatSnapshot};
    use serde_json::json;

    fn connecting() -> State {
        State::new(ChatSnapshot {
            runtime_id: "runtime-1".into(),
            agent: "claude-code".into(),
            session_id: Some("handoff".into()),
            cwd: "/worktree".into(),
            phase: ChatPhase::Connecting,
            turn: 0,
            can_steer: false,
            streaming_entry_id: None,
            entries: Vec::new(),
            history_notice: None,
            requests: Vec::new(),
            error: None,
            auth_required: false,
            stop_reason: None,
        })
    }

    fn said(state: &mut State, kind: &str, text: &str) {
        let update = json!({"sessionUpdate": kind, "content": {"type": "text", "text": text}});
        state.update(&update).unwrap();
    }

    fn shown(state: &State) -> Vec<(ChatKind, &str)> {
        state.view.entries.iter().map(|entry| (entry.kind.clone(), entry.text.as_str())).collect()
    }

    #[test]
    fn a_replayed_handoff_shows_its_context_apart_once_the_message_is_complete() {
        let text = catch_source::relay::wrap("codex", "source-1", "上下文", "补测试").unwrap();
        let (head, tail) = text.split_at(text.find("\n\n").unwrap());
        let mut state = connecting();
        said(&mut state, "user_message_chunk", head);
        said(&mut state, "user_message_chunk", tail);
        assert_eq!(shown(&state), [(ChatKind::User, text.as_str())]);
        said(&mut state, "agent_message_chunk", "好的");
        assert_eq!(
            shown(&state),
            [(ChatKind::Context, "上下文"), (ChatKind::User, "补测试"), (ChatKind::Assistant, "好的")]
        );

        // A replay that ends on the handoff is completed when loading ends.
        let mut state = connecting();
        said(
            &mut state,
            "user_message_chunk",
            &catch_source::relay::wrap("codex", "s", "上下文", "").unwrap(),
        );
        state.settle_prompt().unwrap();
        assert_eq!(shown(&state), [(ChatKind::Context, "上下文")]);
    }

    #[test]
    fn replayed_free_form_task_text_remains_a_user_message() {
        let task = "Task: 修复白屏\n\n请检查登录页，保留以下记录。\n\n测试环境：Safari";
        let mut state = connecting();
        said(&mut state, "user_message_chunk", task);
        said(&mut state, "agent_message_chunk", "好的");
        said(&mut state, "user_message_chunk", "接着检查 Safari");
        state.settle_prompt().unwrap();
        assert_eq!(
            shown(&state),
            [(ChatKind::User, task), (ChatKind::Assistant, "好的"), (ChatKind::User, "接着检查 Safari")]
        );
    }
}
