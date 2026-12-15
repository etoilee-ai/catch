use super::*;

struct ToolParser(serde_json::Value, String);
impl SourceParser for ToolParser {
    fn parse_version(&self) -> u32 {
        1
    }
    fn parse(&self, _: &str) -> ParsedRecord {
        ParsedRecord { session_id: Some("s".into()), cwd: Some("/work".into()), ..Default::default() }
    }
    fn history(&self, record: &str, _: &str) -> Vec<HistoryItem> {
        let mut row = catch_source::history::item("tool/one", ChatKind::Tool, String::new());
        if record == "call" {
            row.entry.title = "Bash".into();
            row.entry.tool = Some(catch_source::history::tool_metadata("Bash", None, &self.0, &[]));
        } else {
            row.entry.status = "completed".into();
        }
        let text = if record == "call" { record } else { &self.1 };
        catch_source::history::detail(&mut row, &serde_json::json!(text));
        vec![row]
    }
}

#[test]
fn a_tool_result_keeps_call_metadata_and_its_source_detail_route() {
    for (input, expected) in [
        (serde_json::json!({"command":"echo source"}), "echo source"),
        (serde_json::json!({"cmd":"echo source"}), "echo source"),
        (
            serde_json::json!({"command":["/usr/bin/zsh", "-lc", "echo source"]}),
            r#"["/usr/bin/zsh","-lc","echo source"]"#,
        ),
    ] {
        assert_tool_result_metadata(input, expected, "result");
    }
}

#[test]
fn source_strings_keep_their_format_and_locator_after_tool_result_merge() {
    let stdout = r#"[{"type":"diff","path":"/qa/not-written","oldText":"old","newText":"new"}]"#;
    assert_tool_result_metadata(serde_json::json!({"command":"echo source"}), "echo source", stdout);
}

fn assert_tool_result_metadata(input: serde_json::Value, expected: &str, output: &str) {
    let parser = ToolParser(input, output.to_owned());
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.jsonl");
    std::fs::write(&path, "call\nresult\n").unwrap();
    let mut writer = catch_store::Writer::open(&dir.path().join("store")).unwrap();
    let cursor = Cursor {
        offset: 12,
        size: 12,
        modified: 1,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(
            catch_store::FileKey { agent: "test", path: path.to_str().unwrap() },
            FileRole::Main,
            &cursor,
            &["call".into(), "result".into()],
            1,
        )
        .unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    writer.apply_index(&work, &[(0, parser.parse("call")), (1, parser.parse("result"))], 2).unwrap();
    let adapters = [SourceAdapter {
        id: AgentId("test".into()),
        name: "Test".into(),
        reader: Box::new(ReaderStub),
        parser: Box::new(parser),
        resume: None,
        setup: SETUP,
    }];
    let history = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert_eq!(history.entries.len(), 1);
    let source = &history.entries[0];
    assert_eq!(source.title, "Bash");
    assert_eq!(source.tool.as_ref().unwrap().kind, catch_domain::ChatToolKind::Execute);
    assert_eq!(source.tool.as_ref().unwrap().command.as_deref(), Some(expected));
    assert_eq!(source.detail_format, Some(catch_domain::ChatDetailFormat::Text));
    assert_eq!(source.has_file_diff, Some(false));
    let id = source.id.clone();
    assert!(id.starts_with("source/"));
    for seq in [0, 1] {
        let location = format!("{}/{seq}", work.file_id);
        assert!(source.source_aliases.iter().any(|alias| alias == &location));
    }
    let detail = detail(&adapters, writer.reader(), "test", "s", &id).unwrap();
    assert_eq!(detail.raw, output);
    assert_eq!(detail.copy, catch_domain::ChatDetailText::Raw);
    assert_eq!(
        detail.view,
        catch_domain::ChatDetailView::Text { text: catch_domain::ChatDetailText::Raw, terminal: None }
    );
    drop(writer);
    dir.close().unwrap();
}

#[test]
fn listing_defers_image_body_until_its_verified_locator_is_expanded() {
    use catch_source::history::{ListDetail, image, image_for};
    const PNG: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC";
    struct Images(Arc<AtomicUsize>);
    impl SourceParser for Images {
        fn parse_version(&self) -> u32 {
            1
        }
        fn parse(&self, _: &str) -> ParsedRecord {
            ParsedRecord { session_id: Some("s".into()), cwd: Some("/work".into()), ..Default::default() }
        }
        fn history_record(
            &self,
            _: &str,
            id: &str,
            _: &str,
            _: catch_source::HistoryNeighbors<'_>,
        ) -> catch_source::HistoryRecord {
            catch_source::HistoryRecord {
                session_id: Some("s".into()),
                at: None,
                items: vec![image_for::<ListDetail>(
                    id.into(),
                    catch_domain::ChatImageSender::User,
                    None,
                    Some(("image/png", PNG)),
                    0,
                )],
            }
        }
        fn history(&self, _: &str, id: &str) -> Vec<HistoryItem> {
            self.0.fetch_add(1, Ordering::Relaxed);
            vec![image(id.into(), catch_domain::ChatImageSender::User, None, Some(("image/png", PNG)), 0)]
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("images.jsonl");
    std::fs::write(&path, "original\n").unwrap();
    let reads = Arc::new(AtomicUsize::new(0));
    let (writer, adapters) = large::indexed(dir.path(), &path, Images(reads.clone()));
    let view = read(&adapters, writer.reader(), "test", "s").unwrap();
    assert_eq!(reads.load(Ordering::Relaxed), 0, "listing must not invoke full image history");
    let entry = &view.entries[0];
    assert!(entry.id.starts_with("source/"));
    let expanded = detail(&adapters, writer.reader(), "test", "s", &entry.id).unwrap();
    assert_eq!(reads.load(Ordering::Relaxed), 1);
    assert_eq!(expanded.raw.len(), entry.detail_bytes as usize);
    assert_eq!(serde_json::from_str::<serde_json::Value>(&expanded.raw).unwrap()["data"], PNG);
    let preview =
        crate::history::image_preview_scoped(&adapters, writer.reader(), "test", "s", &entry.id, None)
            .unwrap();
    let catch_domain::ChatDetailView::Image { mime_type, data: catch_domain::ChatDetailText::Owned { text } } =
        preview.view
    else {
        panic!("a thumbnail of the verified image");
    };
    assert_eq!((mime_type.as_str(), preview.raw.as_str()), ("image/png", ""));
    assert!(text.starts_with("iVBORw0KGgo"), "a re-encoded PNG");
    assert_eq!(reads.load(Ordering::Relaxed), 2, "a thumbnail is a fresh verified read");
    std::fs::write(&path, "modified\n").unwrap();
    assert!(detail(&adapters, writer.reader(), "test", "s", &entry.id).is_err());
    assert!(
        crate::history::image_preview_scoped(&adapters, writer.reader(), "test", "s", &entry.id, None)
            .is_err()
    );
    assert_eq!(reads.load(Ordering::Relaxed), 2, "stale locators cannot construct a body");
    drop(writer);
    dir.close().unwrap();
}
