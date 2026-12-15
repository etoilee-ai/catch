use super::*;

const PNG: &[u8] = &[
    137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, 0, 1, 0, 0, 0, 1, 8, 2, 0, 0, 0, 144,
    119, 83, 222, 0, 0, 0, 12, 73, 68, 65, 84, 120, 156, 99, 80, 138, 156, 2, 0, 1, 176, 1, 16, 45, 96, 16,
    146, 0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130,
];

fn fixture(dir: &Path) -> (catch_store::Writer, Chats, PathBuf, Vec<SourceAdapter>, PathBuf) {
    fixture_with_base(dir, false)
}

fn fixture_with_base(
    dir: &Path,
    inside_cwd: bool,
) -> (catch_store::Writer, Chats, PathBuf, Vec<SourceAdapter>, PathBuf) {
    let (writer, _, cwd) = setup(dir);
    let home = dir.join("home");
    std::fs::create_dir(&home).unwrap();
    let temporary_base = if inside_cwd { cwd.join(".tmp") } else { dir.join("temp") };
    let host = HostEnv {
        home,
        vars: [("CLAUDE_CODE_TMPDIR".into(), temporary_base.to_str().unwrap().into())].into(),
    };
    let adapter = catch_adapter_claude_code::adapter(&host);
    let temporary = adapter.reader.temporary_image_scope(&cwd, "session").unwrap();
    let root = temporary.base.join(temporary.relative);
    std::fs::create_dir_all(&root).unwrap();
    let image = root.join("before-after.png");
    std::fs::write(&image, PNG).unwrap();
    let chats = Chats::new(host, dir.into(), || {});
    (writer, chats, cwd, vec![adapter], image)
}

#[test]
fn a_selected_sessions_referenced_temporary_screenshot_can_be_previewed() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd, adapters, image) = fixture(dir.path());
    let target = image.to_str().unwrap();
    let result = chats.preview_reference_with_history(
        ReferenceSources { reader: writer.reader(), adapters: &adapters },
        &scope(&cwd),
        "reply",
        target,
        ChatFileReferenceKind::InlineCode,
        || Ok(history(&cwd, &format!("`{target}`"))),
    );
    assert!(result.is_ok(), "session screenshot preview failed: {result:?}");
    drop(chats);
    drop(writer);
}

fn attempt(
    writer: &catch_store::Writer,
    chats: &Chats,
    cwd: &Path,
    adapters: &[SourceAdapter],
    target: &str,
) -> Result<ChatFilePreview, ChatError> {
    chats.preview_reference_with_history(
        ReferenceSources { reader: writer.reader(), adapters },
        &scope(cwd),
        "reply",
        target,
        ChatFileReferenceKind::InlineCode,
        || Ok(history(cwd, &format!("`{target}`"))),
    )
}

#[test]
fn temporary_scope_never_authorizes_other_sessions_traversal_text_or_an_unknown_agent() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd, adapters, image) = fixture(dir.path());
    let root = image.parent().unwrap();
    let other = root.parent().unwrap().parent().unwrap().join("other/scratchpad/other.png");
    std::fs::create_dir_all(other.parent().unwrap()).unwrap();
    std::fs::write(&other, PNG).unwrap();
    let text = root.join("notes.md");
    std::fs::write(&text, "private text").unwrap();
    for target in [other, text, root.join("../scratchpad/before-after.png"), dir.path().join("unrelated.png")]
    {
        assert_eq!(
            issue(attempt(&writer, &chats, &cwd, &adapters, target.to_str().unwrap())),
            ChatFileIssue::OutsideScope
        );
    }
    assert_eq!(
        issue(attempt(&writer, &chats, &cwd, &[], image.to_str().unwrap())),
        ChatFileIssue::OutsideScope
    );
    assert_eq!(
        issue(attempt(&writer, &chats, &cwd, &adapters, &format!("{}:1", image.display()))),
        ChatFileIssue::OutsideScope
    );
    drop(chats);
    drop(writer);
}

#[test]
fn temporary_images_keep_missing_invalid_oversized_and_excluded_outcomes_distinct() {
    let dir = tempfile::tempdir().unwrap();
    let (mut writer, chats, cwd, adapters, image) = fixture(dir.path());
    let target = image.to_str().unwrap();
    std::fs::remove_file(&image).unwrap();
    assert_eq!(issue(attempt(&writer, &chats, &cwd, &adapters, target)), ChatFileIssue::MissingFile);
    for (bytes, expected) in [
        (b"<svg><script>bad()</script></svg>".to_vec(), ChatFileIssue::UnsupportedImage),
        (PNG[..40].to_vec(), ChatFileIssue::MalformedImage),
        (vec![0; catch_source::raster::IMAGE_LIMIT + 1], ChatFileIssue::ImageTooLarge),
    ] {
        std::fs::write(&image, bytes).unwrap();
        assert_eq!(issue(attempt(&writer, &chats, &cwd, &adapters, target)), expected);
    }
    std::fs::write(&image, PNG).unwrap();
    writer.exclude_dir(image.parent().unwrap().to_str().unwrap(), 0).unwrap();
    assert_eq!(issue(attempt(&writer, &chats, &cwd, &adapters, target)), ChatFileIssue::ExcludedConversation);
    drop(chats);
    drop(writer);
}

#[cfg(unix)]
#[test]
fn temporary_file_directory_and_scope_symlinks_cannot_borrow_external_authority() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd, adapters, image) = fixture(dir.path());
    let root = image.parent().unwrap();
    let external = dir.path().join("outside");
    std::fs::create_dir(&external).unwrap();
    std::fs::write(external.join("other.png"), PNG).unwrap();
    symlink(external.join("other.png"), root.join("link.png")).unwrap();
    symlink(&external, root.join("nested")).unwrap();
    for target in [root.join("link.png"), root.join("nested/other.png")] {
        assert_eq!(
            issue(attempt(&writer, &chats, &cwd, &adapters, target.to_str().unwrap())),
            ChatFileIssue::OutsideScope
        );
    }
    let moved = root.with_file_name("moved");
    std::fs::rename(root, &moved).unwrap();
    symlink(&moved, root).unwrap();
    assert_eq!(
        issue(attempt(&writer, &chats, &cwd, &adapters, image.to_str().unwrap())),
        ChatFileIssue::OutsideScope
    );
    drop(chats);
    drop(writer);
}

#[test]
fn branch_and_changed_message_identity_do_not_gain_parent_scratchpad_access() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd, adapters, image) = fixture(dir.path());
    let target = image.to_str().unwrap();
    let mut selected = scope(&cwd);
    selected.branch_id = Some("child".into());
    assert_eq!(
        issue(chats.preview_reference_with_history(
            ReferenceSources { reader: writer.reader(), adapters: &adapters },
            &selected,
            "reply",
            target,
            ChatFileReferenceKind::InlineCode,
            || Ok(history(&cwd, &format!("`{target}`"))),
        )),
        ChatFileIssue::OutsideScope
    );
    assert_eq!(
        issue(chats.preview_reference_with_history(
            ReferenceSources { reader: writer.reader(), adapters: &adapters },
            &scope(&cwd),
            "reply",
            target,
            ChatFileReferenceKind::InlineCode,
            || Ok(history(&cwd, "No screenshot reference")),
        )),
        ChatFileIssue::ReferenceChanged
    );
    drop(chats);
    drop(writer);
}

#[test]
fn the_public_recorded_reader_authorizes_only_the_selected_source_message() {
    use catch_domain::{Cursor, FileRole, Fingerprint};
    let dir = tempfile::tempdir().unwrap();
    let (mut writer, chats, cwd, adapters, image) = fixture(dir.path());
    let target = image.to_str().unwrap();
    // Markdown consumes backslashes before punctuation in native Windows temporary paths.
    let destination = target.replace('\\', r"\\");
    let record = serde_json::json!({
        "type": "assistant", "uuid": "recorded-reply", "sessionId": "session", "cwd": cwd,
        "message": {"role": "assistant", "content": [{"type":"text", "text":format!("[Screenshot]({destination})")}]}
    }).to_string();
    let path = dir.path().join("recorded-session.jsonl");
    std::fs::write(&path, format!("{record}\n")).unwrap();
    let cursor = Cursor {
        offset: record.len() as u64 + 1,
        size: record.len() as u64 + 1,
        modified: 1,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(
            catch_store::FileKey { agent: "claude-code", path: path.to_str().unwrap() },
            FileRole::Main,
            &cursor,
            std::slice::from_ref(&record),
            1,
        )
        .unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    writer.apply_index(&work, &[(0, adapters[0].parser.parse(&record))], 1).unwrap();
    let history = catch_query::history::read(&adapters, writer.reader(), "claude-code", "session").unwrap();
    let entry = history.entries.iter().find(|entry| entry.text.contains(&destination)).unwrap();
    let result = chats
        .preview_reference(
            &adapters,
            writer.reader(),
            &scope(&cwd),
            &entry.id,
            target,
            ChatFileReferenceKind::Link,
        )
        .unwrap();
    assert!(result.image_data_url.as_ref().unwrap().starts_with("data:image/png;base64,"));
    assert!(result.text.is_empty());
    assert_eq!(
        issue(chats.preview_reference(
            &adapters,
            writer.reader(),
            &scope(&cwd),
            "another-message",
            target,
            ChatFileReferenceKind::Link
        )),
        ChatFileIssue::ReferenceChanged
    );
    drop(chats);
    drop(writer);
}

#[test]
fn the_public_live_reader_uses_its_own_runtime_identity_and_rechecks_exclusion() {
    use catch_domain::{ChatPhase, ChatSnapshot};
    use std::sync::Arc;
    let dir = tempfile::tempdir().unwrap();
    let (mut writer, chats, cwd, adapters, image) = fixture(dir.path());
    let target = image.to_str().unwrap();
    let (control, _receiver) = tokio::sync::mpsc::unbounded_channel();
    let snapshot = ChatSnapshot {
        runtime_id: "live".into(),
        agent: "claude-code".into(),
        session_id: Some("session".into()),
        cwd: cwd.to_str().unwrap().into(),
        phase: ChatPhase::Ready,
        turn: 0,
        can_steer: false,
        streaming_entry_id: None,
        entries: history(&cwd, &format!("`{target}`")).entries,
        history_notice: None,
        requests: Vec::new(),
        error: None,
        auth_required: false,
        stop_reason: None,
    };
    chats.slots.lock().unwrap().insert(
        "live".into(),
        crate::Slot { live: Arc::new(chats.live(crate::state::State::new(snapshot))), control },
    );
    let mut selected = scope(&cwd);
    selected.runtime_id = Some("live".into());
    assert!(
        chats
            .preview_reference(
                &adapters,
                writer.reader(),
                &selected,
                "reply",
                target,
                ChatFileReferenceKind::InlineCode
            )
            .unwrap()
            .image_data_url
            .is_some()
    );
    selected.session_id = "other".into();
    assert_eq!(
        issue(chats.preview_reference(
            &adapters,
            writer.reader(),
            &selected,
            "reply",
            target,
            ChatFileReferenceKind::InlineCode
        )),
        ChatFileIssue::ScopeChanged
    );
    selected.session_id = "session".into();
    writer.exclude_dir(cwd.to_str().unwrap(), 0).unwrap();
    assert_eq!(
        issue(chats.preview_reference(
            &adapters,
            writer.reader(),
            &selected,
            "reply",
            target,
            ChatFileReferenceKind::InlineCode
        )),
        ChatFileIssue::ExcludedConversation
    );
    drop(chats);
    drop(writer);
}

#[test]
fn an_in_project_scratchpad_still_uses_the_image_capability() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd, adapters, image) = fixture_with_base(dir.path(), true);
    let result = attempt(&writer, &chats, &cwd, &adapters, image.to_str().unwrap());
    assert!(result.is_ok(), "in-project session screenshot failed: {result:?}");
    assert!(result.unwrap().image_data_url.is_some());
    let text = cwd.join("source.png");
    std::fs::write(&text, "ordinary project text").unwrap();
    assert_eq!(
        attempt(&writer, &chats, &cwd, &adapters, text.to_str().unwrap()).unwrap().text,
        "ordinary project text"
    );
    drop(chats);
    drop(writer);
}
