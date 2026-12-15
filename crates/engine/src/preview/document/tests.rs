use super::*;
use std::io::Write;

fn sample(name: &str) -> Vec<u8> {
    std::fs::read(
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/document-preview").join(name),
    )
    .unwrap()
}
use std::path::PathBuf;

fn archive(parts: &[(&str, &[u8])]) -> Vec<u8> {
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, content) in parts {
        zip.start_file(
            *name,
            zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated),
        )
        .unwrap();
        zip.write_all(content).unwrap();
    }
    zip.finish().unwrap().into_inner()
}

#[test]
fn chinese_documents_slides_and_pdf_pages_are_read_offline() {
    for (name, format, second) in [
        ("sample.docx", Format::Docx, "只读预览"),
        ("sample.pptx", Format::Pptx, "第二张幻灯片中文正文"),
        ("sample.pdf", Format::Pdf, "第 2 页"),
    ] {
        let (text, truncated) = convert(&sample(name), format).unwrap();
        assert!(text.contains("中文资料预览"), "{name}: {text}");
        assert!(text.contains(second), "{name}: {text}");
        assert!(!truncated);
    }
}

#[test]
fn sheets_keep_merge_origins_and_multiple_sheets_without_inventing_formula_values() {
    let (text, truncated) = convert(&sample("sample.xlsx"), Format::Excel).unwrap();
    assert!(text.contains("## 销售汇总"));
    assert!(text.contains("## 第二张表"));
    assert!(text.contains("| 合并标题 |  | 备注 |"));
    assert!(text.contains("| 中文商品 | 12 |  |"), "{text}");
    assert!(!text.contains("SUM"));
    assert!(!truncated);
}

#[test]
fn failed_encrypted_and_scanned_documents_have_typed_reasons() {
    assert_eq!(convert(b"broken", Format::Docx), Err(DocumentPreviewFailure::ConversionFailed));
    assert_eq!(convert(&sample("encrypted.pdf"), Format::Pdf), Err(DocumentPreviewFailure::Encrypted));
    assert_eq!(convert(&sample("scanned.pdf"), Format::Pdf), Err(DocumentPreviewFailure::NeedsOcr));
}

#[test]
fn zip_budgets_cover_actual_expansion_and_entry_count() {
    let oversized = vec![b'x'; ENTRY_LIMIT as usize + 1];
    assert_eq!(
        check_archive(&archive(&[("word/document.xml", &oversized)])),
        Err(DocumentPreviewFailure::TooLarge)
    );
    let names: Vec<_> = (0..=ENTRY_COUNT).map(|i| format!("{i}.xml")).collect();
    let parts: Vec<_> = names.iter().map(|name| (name.as_str(), &b""[..])).collect();
    assert_eq!(check_archive(&archive(&parts)), Err(DocumentPreviewFailure::TooLarge));
    let entry = vec![b'x'; ENTRY_LIMIT as usize];
    let parts = [("1", entry.as_slice()), ("2", &entry), ("3", &entry), ("4", &entry), ("5", b"x")];
    assert_eq!(check_archive(&archive(&parts)), Err(DocumentPreviewFailure::TooLarge));
}

#[test]
fn large_unicode_markdown_is_clipped_at_a_character_boundary() {
    let body = format!(
        r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>{}</w:t></w:r></w:p></w:body></w:document>"#,
        "中文".repeat(TEXT_LIMIT / 3)
    );
    let (text, truncated) =
        convert(&archive(&[("word/document.xml", body.as_bytes())]), Format::Docx).unwrap();
    assert!(truncated);
    assert!(text.len() <= TEXT_LIMIT);
    assert!(text.ends_with('中') || text.ends_with('文'));
    assert!(!text.contains('\u{fffd}'));
}

#[test]
fn oversized_input_returns_metadata_without_reading_or_converting() {
    let file = tempfile::tempfile().unwrap();
    file.set_len(INPUT_LIMIT as u64 + 1).unwrap();
    match preview(file, Format::Pdf).unwrap() {
        ArtifactPreview::DocumentUnavailable { reason, size_bytes, modified_at } => {
            assert_eq!(reason, DocumentPreviewFailure::TooLarge);
            assert_eq!(size_bytes, INPUT_LIMIT as u64 + 1);
            assert!(modified_at.is_some());
        }
        other => panic!("unexpected: {other:?}"),
    }
}

#[test]
fn timeout_does_not_release_the_worker_slot_or_accumulate_more_threads() {
    let active = Box::leak(Box::new(AtomicBool::new(false)));
    let (finish, wait) = mpsc::sync_channel::<()>(0);
    assert_eq!(
        run(active, Duration::ZERO, move || wait.recv().unwrap()),
        Err(DocumentPreviewFailure::TimedOut)
    );
    assert_eq!(run(active, WAIT, || ()), Err(DocumentPreviewFailure::Busy));
    finish.send(()).unwrap();
    let deadline = std::time::Instant::now() + WAIT;
    while active.load(Ordering::Acquire) && std::time::Instant::now() < deadline {
        std::thread::yield_now();
    }
    assert_eq!(run(active, WAIT, || 42), Ok(42));
}

#[test]
fn a_panicking_converter_releases_its_slot() {
    let active = Box::leak(Box::new(AtomicBool::new(false)));
    assert_eq!(run(active, WAIT, || panic!("parser failure")), Err(DocumentPreviewFailure::ConversionFailed));
    assert_eq!(run(active, WAIT, || 42), Ok(42));
}

#[test]
fn stalled_background_conversion_does_not_refuse_a_foreground_preview() {
    let _serial = crate::preview::TEST_PREVIEWS.lock().unwrap();
    let (finish, wait) = mpsc::sync_channel::<()>(0);
    assert_eq!(
        run(&BACKGROUND, Duration::ZERO, move || wait.recv().unwrap()),
        Err(DocumentPreviewFailure::TimedOut)
    );
    let file = || {
        File::open(
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/document-preview/sample.docx"),
        )
        .unwrap()
    };
    let foreground = preview(file(), Format::Docx).unwrap();
    let background = background_preview(file(), Format::Docx, ()).unwrap();
    finish.send(()).unwrap();
    let deadline = std::time::Instant::now() + WAIT;
    while BACKGROUND.load(Ordering::Acquire) && std::time::Instant::now() < deadline {
        std::thread::yield_now();
    }
    assert!(matches!(foreground, ArtifactPreview::Document { text, .. } if text.contains("中文资料预览")));
    assert!(matches!(
        background,
        ArtifactPreview::DocumentUnavailable { reason: DocumentPreviewFailure::Busy, .. }
    ));
    assert!(!BACKGROUND.load(Ordering::Acquire));
}
