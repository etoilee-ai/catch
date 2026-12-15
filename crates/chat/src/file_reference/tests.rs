mod direct_lookup;
mod home_scope;
mod regressions;
mod temporary;

use super::*;
use catch_domain::{ChatFileIssue, ChatFileLocation, ChatHistory, ChatKind, HostEnv};
use std::path::Path;

fn history(cwd: &Path, text: &str) -> ChatHistory {
    ChatHistory {
        agent: "claude-code".into(),
        session_id: "session".into(),
        cwd: Some(cwd.to_string_lossy().into()),
        git_branch: None,
        branches: Vec::new(),
        archived: None,
        source_available: true,
        entries: vec![catch_source::history::item("reply", ChatKind::Assistant, text.into()).entry],
        notice: None,
    }
}
fn scope(cwd: &Path) -> ChatFileScope {
    ChatFileScope {
        agent: "claude-code".into(),
        session_id: "session".into(),
        runtime_id: None,
        branch_id: None,
        cwd: cwd.to_string_lossy().into(),
    }
}
fn setup(dir: &Path) -> (catch_store::Writer, Chats, std::path::PathBuf) {
    let cwd = dir.join("project");
    std::fs::create_dir(&cwd).unwrap();
    let mut writer = catch_store::Writer::open(&dir.join("data")).unwrap();
    crate::test_support::add(&mut writer, "session", &cwd);
    let chats = Chats::new(HostEnv { home: dir.join("home"), ..Default::default() }, dir.into(), || {});
    (writer, chats, cwd)
}

#[test]
fn a_real_message_reference_opens_the_unique_shortened_path_at_its_exact_line() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    let file = cwd.join("apps/desktop/ui/src/features/RequestCard.tsx");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(&file, "one\r\n界😀x\rthree\n").unwrap();
    let target = "features/RequestCard.tsx:2:4";
    let preview = chats
        .preview_reference_with_history(
            ReferenceSources { reader: writer.reader(), adapters: &[] },
            &scope(&cwd),
            "reply",
            target,
            catch_domain::ChatFileReferenceKind::InlineCode,
            || Ok(history(&cwd, &format!("位置：`{target}`"))),
        )
        .unwrap();
    assert_eq!(preview.path, file.canonicalize().unwrap().to_string_lossy());
    assert_eq!(preview.text, "one\r\n界😀x\rthree\n");
    assert_eq!(preview.requested.line, Some(2));
    assert_eq!(preview.requested.column, Some(4));
    assert_eq!(preview.location, ChatFileLocation::Visible);
    assert_eq!(preview.last_line, 4);
    drop(chats);
    drop(writer);
}

fn preview(
    chats: &Chats,
    reader: &Reader,
    scope: &ChatFileScope,
    entry: &str,
    target: &str,
    history: impl FnOnce() -> Result<ChatHistory, ChatError>,
) -> Result<ChatFilePreview, ChatError> {
    chats.preview_reference_with_history(
        ReferenceSources { reader, adapters: &[] },
        scope,
        entry,
        target,
        catch_domain::ChatFileReferenceKind::InlineCode,
        history,
    )
}

fn issue(result: Result<ChatFilePreview, ChatError>) -> ChatFileIssue {
    match result.unwrap_err() {
        ChatError::FileReference(issue) => issue,
        error => panic!("expected typed reference error, got {error:?}"),
    }
}

#[test]
fn changed_message_scope_and_non_message_text_never_authorize_file_reads() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::write(cwd.join("a.ts"), "source").unwrap();
    let selected = scope(&cwd);
    let attempt = |text: &str| {
        preview(&chats, writer.reader(), &selected, "reply", "a.ts:1", || Ok(history(&cwd, text)))
    };
    for text in ["a.ts:1", "```\na.ts:1\n```", "![image](a.ts:1)", "`a.ts:2`"] {
        assert_eq!(issue(attempt(text)), ChatFileIssue::ReferenceChanged);
    }
    let mut wrong = selected.clone();
    wrong.cwd.push_str("/other");
    assert_eq!(
        issue(preview(&chats, writer.reader(), &wrong, "reply", "a.ts:1", || Ok(history(&cwd, "`a.ts:1`")))),
        ChatFileIssue::ScopeChanged
    );
    let mut tool = history(&cwd, "`a.ts:1`");
    tool.entries[0].kind = ChatKind::Tool;
    assert_eq!(
        issue(preview(&chats, writer.reader(), &selected, "reply", "a.ts:1", || Ok(tool))),
        ChatFileIssue::ReferenceChanged
    );
    let mut other = history(&cwd, "`a.ts:1`");
    other.session_id = "other".into();
    assert_eq!(
        issue(preview(&chats, writer.reader(), &selected, "reply", "a.ts:1", || Ok(other))),
        ChatFileIssue::ScopeChanged
    );
    drop(chats);
    drop(writer);
}

#[test]
fn paths_do_not_escape_the_directory_or_guess_ambiguous_suffixes() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::write(dir.path().join("private.ts"), "private").unwrap();
    for parent in ["a", "b"] {
        std::fs::create_dir(cwd.join(parent)).unwrap();
        std::fs::write(cwd.join(parent).join("same.ts"), parent).unwrap();
    }
    let attempt = |target: &str| {
        preview(&chats, writer.reader(), &scope(&cwd), "reply", target, || {
            Ok(history(&cwd, &format!("`{target}`")))
        })
    };
    assert_eq!(issue(attempt("../private.ts:1")), ChatFileIssue::OutsideScope);
    assert_eq!(issue(attempt("same.ts:1")), ChatFileIssue::Ambiguous);
    assert_eq!(issue(attempt("absent.ts:1")), ChatFileIssue::NotFoundInSearch);
    assert_eq!(issue(attempt("a")), ChatFileIssue::ReferenceChanged);
    assert_eq!(issue(attempt("./a")), ChatFileIssue::NotFile);
    assert_eq!(attempt("a/same.ts:9").unwrap().location, ChatFileLocation::OutsideFile);
    drop(chats);
    drop(writer);
}

#[test]
fn source_owned_observations_select_a_unique_suffix_without_scanning_unrelated_files() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    for parent in ["a", "b"] {
        std::fs::create_dir(cwd.join(parent)).unwrap();
        std::fs::write(cwd.join(parent).join("same.ts"), parent).unwrap();
    }
    let mut source = history(&cwd, "`same.ts:1`");
    source.entries.push(catch_source::history::item("read", ChatKind::Tool, String::new()).entry);
    source.entries[1].paths.push("a/same.ts".into());
    let preview =
        preview(&chats, writer.reader(), &scope(&cwd), "reply", "same.ts:1", || Ok(source)).unwrap();
    assert_eq!(preview.text, "a");
    drop(chats);
    drop(writer);
}

#[test]
fn branch_cwd_and_runtime_identity_are_authoritative_and_exclusion_is_rechecked() {
    use catch_domain::{ChatPhase, ChatSnapshot};
    use std::sync::Arc;
    let dir = tempfile::tempdir().unwrap();
    let (mut writer, chats, cwd) = setup(dir.path());
    let branch = dir.path().join("child");
    std::fs::create_dir(&branch).unwrap();
    std::fs::write(branch.join("a.ts"), "child").unwrap();
    let source = history(&branch, "`a.ts:1`");
    let mut child_scope = scope(&branch);
    child_scope.branch_id = Some("child".into());
    assert_eq!(
        chats
            .preview_reference_with_history(
                ReferenceSources { reader: writer.reader(), adapters: &[] },
                &child_scope,
                "reply",
                "a.ts:1",
                catch_domain::ChatFileReferenceKind::InlineCode,
                || Ok(source.clone())
            )
            .unwrap()
            .text,
        "child"
    );
    let (control, _receiver) = tokio::sync::mpsc::unbounded_channel();
    let snapshot = ChatSnapshot {
        runtime_id: "runtime".into(),
        agent: source.agent.clone(),
        session_id: Some(source.session_id.clone()),
        cwd: branch.to_string_lossy().into(),
        phase: ChatPhase::Ready,
        turn: 0,
        can_steer: false,
        streaming_entry_id: None,
        entries: source.entries.clone(),
        history_notice: None,
        requests: Vec::new(),
        error: None,
        auth_required: false,
        stop_reason: None,
    };
    chats.slots.lock().unwrap().insert(
        "runtime".into(),
        crate::Slot { live: Arc::new(chats.live(crate::state::State::new(snapshot))), control },
    );
    let mut live_scope = scope(&branch);
    live_scope.runtime_id = Some("runtime".into());
    assert_eq!(
        chats
            .preview_reference_with_history(
                ReferenceSources { reader: writer.reader(), adapters: &[] },
                &live_scope,
                "reply",
                "a.ts:1",
                catch_domain::ChatFileReferenceKind::InlineCode,
                || panic!("live reference must not load unrelated source history")
            )
            .unwrap()
            .text,
        "child"
    );
    let mut mixed = live_scope.clone();
    mixed.branch_id = Some("child".into());
    assert_eq!(
        issue(preview(&chats, writer.reader(), &mixed, "reply", "a.ts:1", || panic!())),
        ChatFileIssue::ScopeChanged
    );
    let mut wrong = live_scope.clone();
    wrong.session_id = "other".into();
    assert_eq!(
        issue(preview(&chats, writer.reader(), &wrong, "reply", "a.ts:1", || panic!())),
        ChatFileIssue::ScopeChanged
    );
    writer.exclude_dir(branch.to_str().unwrap(), 0).unwrap();
    writer.purge_under(branch.to_str().unwrap()).unwrap();
    assert_eq!(
        issue(preview(&chats, writer.reader(), &live_scope, "reply", "a.ts:1", || panic!())),
        ChatFileIssue::ExcludedConversation
    );
    assert_eq!(
        issue(preview(&chats, writer.reader(), &child_scope, "reply", "a.ts:1", || Ok(source))),
        ChatFileIssue::ExcludedConversation
    );
    writer.purge_under(cwd.to_str().unwrap()).unwrap();
    drop(chats);
    drop(writer);
}

#[test]
fn home_and_root_body_targets_are_refused_even_when_the_direct_file_exists() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, _chats, cwd) = setup(dir.path());
    std::fs::write(cwd.join("a.ts"), "home private").unwrap();
    let chats = Chats::new(HostEnv { home: cwd.clone(), ..Default::default() }, dir.path().into(), || {});
    assert_eq!(
        issue(preview(&chats, writer.reader(), &scope(&cwd), "reply", "a.ts:1", || Ok(history(
            &cwd, "`a.ts:1`"
        )))),
        ChatFileIssue::OutsideScope
    );
    let root = cwd.ancestors().last().unwrap();
    assert_eq!(
        issue(preview(&chats, writer.reader(), &scope(root), "reply", "a.ts:1", || Ok(history(
            root, "`a.ts:1`"
        )))),
        ChatFileIssue::OutsideScope
    );
    drop(chats);
    drop(writer);
}

#[cfg(unix)]
#[test]
fn symlinks_cannot_escape_and_directory_symlinks_do_not_create_suffix_candidates() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    let outside = dir.path().join("outside");
    std::fs::create_dir(&outside).unwrap();
    std::fs::write(outside.join("private.ts"), "private").unwrap();
    symlink(&outside, cwd.join("linked-dir")).unwrap();
    symlink(outside.join("private.ts"), cwd.join("linked.ts")).unwrap();
    let attempt = |target: &str| {
        preview(&chats, writer.reader(), &scope(&cwd), "reply", target, || {
            Ok(history(&cwd, &format!("`{target}`")))
        })
    };
    assert_eq!(issue(attempt("linked.ts:1")), ChatFileIssue::OutsideScope);
    assert_eq!(issue(attempt("private.ts:1")), ChatFileIssue::NotFoundInSearch);
    drop(chats);
    drop(writer);
}

#[test]
fn a_partial_directory_search_never_claims_the_first_matching_file_is_unique() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::create_dir(cwd.join("a")).unwrap();
    std::fs::write(cwd.join("a/match.ts"), "match").unwrap();
    let mut path = cwd.join("deep");
    for _ in 0..34 {
        std::fs::create_dir(&path).unwrap();
        path = path.join("deep");
    }
    assert_eq!(
        issue(preview(&chats, writer.reader(), &scope(&cwd), "reply", "match.ts:1", || Ok(history(
            &cwd,
            "`match.ts:1`"
        )))),
        ChatFileIssue::SearchLimit
    );
    drop(chats);
    drop(writer);
}

#[test]
fn inline_literals_and_link_percent_escapes_resolve_different_files_exactly_once() {
    use catch_domain::ChatFileReferenceKind::{InlineCode, Link};
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    std::fs::write(cwd.join("a b.ts"), "decoded").unwrap();
    std::fs::write(cwd.join("a%20b.ts"), "literal").unwrap();
    let source = history(&cwd, "`a%20b.ts:1` [space](a%20b.ts:1) [literal](a%2520b.ts:1)");
    for (target, kind, expected) in [
        ("a%20b.ts:1", InlineCode, "literal"),
        ("a%20b.ts:1", Link, "decoded"),
        ("a%2520b.ts:1", Link, "literal"),
    ] {
        assert_eq!(
            chats
                .preview_reference_with_history(
                    ReferenceSources { reader: writer.reader(), adapters: &[] },
                    &scope(&cwd),
                    "reply",
                    target,
                    kind,
                    || Ok(source.clone())
                )
                .unwrap()
                .text,
            expected
        );
    }
    assert_eq!(
        issue(chats.preview_reference_with_history(
            ReferenceSources { reader: writer.reader(), adapters: &[] },
            &scope(&cwd),
            "reply",
            "a%2520b.ts:1",
            InlineCode,
            || Ok(source)
        )),
        ChatFileIssue::ReferenceChanged
    );
    drop(chats);
    drop(writer);
}

#[test]
fn git_discovery_uses_current_cwd_and_nonignored_untracked_files() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    assert!(
        crate::files::git_without_user_config()
            .arg("-C")
            .arg(&cwd)
            .arg("init")
            .output()
            .unwrap()
            .status
            .success()
    );
    let path = cwd.join("src/含 空格.ts");
    std::fs::create_dir(path.parent().unwrap()).unwrap();
    std::fs::write(&path, "untracked source").unwrap();
    std::fs::write(cwd.join(".gitignore"), "ignored/\n").unwrap();
    std::fs::create_dir(cwd.join("ignored")).unwrap();
    std::fs::write(cwd.join("ignored/含 空格.ts"), "ignored source").unwrap();
    let result = preview(&chats, writer.reader(), &scope(&cwd), "reply", "含 空格.ts:1", || {
        Ok(history(&cwd, "`含 空格.ts:1`"))
    })
    .unwrap();
    assert_eq!(result.text, "untracked source");
    assert_eq!(result.path, path.canonicalize().unwrap().to_string_lossy());
    drop(chats);
    drop(writer);
}

#[test]
fn preview_obeys_shutdown_admission_without_reading_history() {
    let dir = tempfile::tempdir().unwrap();
    let (writer, chats, cwd) = setup(dir.path());
    chats.request_shutdown();
    assert!(matches!(
        preview(&chats, writer.reader(), &scope(&cwd), "reply", "a.ts", || panic!()),
        Err(ChatError::Shutdown(catch_domain::shutdown::ShutdownError::Stopping))
    ));
    drop(chats);
    drop(writer);
}

#[test]
fn an_excluded_recorded_conversation_is_refused_before_loading_its_source() {
    let dir = tempfile::tempdir().unwrap();
    let (mut writer, chats, cwd) = setup(dir.path());
    writer.exclude_dir(cwd.to_str().unwrap(), 0).unwrap();
    writer.purge_under(cwd.to_str().unwrap()).unwrap();
    assert_eq!(
        issue(preview(&chats, writer.reader(), &scope(&cwd), "reply", "a.ts:1", || panic!(
            "excluded source must not be read"
        ))),
        ChatFileIssue::ExcludedConversation
    );
    drop(chats);
    drop(writer);
}
