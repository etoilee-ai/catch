use catch_store::{DocumentVersion, Writer};

fn version(size: i64) -> DocumentVersion {
    DocumentVersion { size, modified_secs: 10, modified_nanos: 1, index_version: 1 }
}

#[test]
fn bodies_match_both_languages_with_original_character_ranges_and_replace_atomically() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    writer.put_document_body("/notes.md", &version(10), Some("请修复登录页\n在 Safari 上的白屏")).unwrap();
    let found = writer.reader().document_body_matches("登录 safari").unwrap();
    assert_eq!(found, vec!["/notes.md"]);
    let (text, highlights) =
        writer.reader().document_body_excerpt("/notes.md", "登录 safari").unwrap().unwrap();
    assert_eq!(text, "请修复登录页 在 Safari 上的白屏");
    assert_eq!(highlights, [(3, 5), (9, 15)]);
    assert!(writer.reader().document_body_matches("不存在").unwrap().is_empty());
    writer.put_document_body("/notes.md", &version(20), Some("new replacement content")).unwrap();
    assert!(writer.reader().document_body_matches("登录").unwrap().is_empty());
    assert_eq!(writer.reader().document_body_matches("replacement").unwrap(), ["/notes.md"]);
    assert_eq!(writer.reader().document_versions().unwrap()["/notes.md"], version(20));
    writer.retain_document_bodies(&Default::default()).unwrap();
    assert!(writer.reader().document_versions().unwrap().is_empty());
    assert!(writer.reader().document_body_matches("replacement").unwrap().is_empty());
}

#[test]
fn skipped_versions_are_cached_without_searchable_content_and_unicode_snippets_stay_bounded() {
    let dir = tempfile::tempdir().unwrap();
    let mut writer = Writer::open(dir.path()).unwrap();
    let text = format!("{}请修复登录页面 Café", "前文 ".repeat(100));
    writer.put_document_body("/notes.md", &version(10), Some(&text)).unwrap();
    let (snippet, ranges) = writer.reader().document_body_excerpt("/notes.md", "登录 cafe").unwrap().unwrap();
    let characters: Vec<_> = snippet.chars().collect();
    assert!(characters.len() <= 122);
    let marked: Vec<String> =
        ranges.iter().map(|&(s, e)| characters[s as usize..e as usize].iter().collect()).collect();
    assert_eq!(marked, ["登录", "Café"]);
    writer.put_document_body("/notes.md", &version(20), None).unwrap();
    assert!(writer.reader().document_body_matches("登录").unwrap().is_empty());
    assert_eq!(writer.reader().document_versions().unwrap()["/notes.md"], version(20));
}
