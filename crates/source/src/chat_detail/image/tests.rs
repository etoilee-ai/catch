use super::*;
use serde_json::json;

fn image(raw: &str) -> (String, ChatDetailText) {
    let ChatDetailView::Image { mime_type, data } = project(raw) else { panic!("expected image") };
    (mime_type, data)
}

#[test]
fn supported_rasters_reference_raw_and_keep_copy_and_diagnostics_unchanged() {
    for mime in ["image/png", "image/jpeg", "image/webp", "image/gif"] {
        let raw = format!(r#"{{"label":"🌿中","mimeType":"{mime}","data":"aGVsbG8="}}"#);
        let (mime_type, data) = image(&raw);
        assert_eq!(mime_type, mime);
        assert!(matches!(data, ChatDetailText::Slice { .. }));
        assert_eq!(super::super::tests::resolved(&raw, &data), "aGVsbG8=");
        let detail = super::super::project(raw.clone(), None, None, true);
        assert_eq!(detail.raw, raw);
        assert_eq!(detail.copy, ChatDetailText::Raw);
        assert_eq!(super::super::project(raw, None, None, false).view, ChatDetailView::Raw);
    }
}

#[test]
fn escaped_strings_are_owned_and_duplicate_fields_use_the_last_value() {
    let raw = r#"{"mimeType":"image\/png","data":"aGVsbG8\u003d"}"#;
    assert_eq!(image(raw), ("image/png".into(), ChatDetailText::Owned { text: "aGVsbG8=".into() }));
    let raw = r#"{"mimeType":0,"mime\u0054ype":"image/png","data":null,"d\u0061ta":"YWJj"}"#;
    assert!(matches!(image(raw).1, ChatDetailText::Slice { .. }));
    for raw in [
        r#"{"mimeType":"image/png","data":"YWJj","data":null}"#,
        r#"{"mimeType":"image/png","mimeType":"image/svg+xml","data":"YWJj"}"#,
    ] {
        assert_eq!(project(raw), ChatDetailView::InvalidImage { reason: ChatImageProblem::Invalid });
    }
}

#[test]
fn image_validation_keeps_the_existing_alphabet_and_padding_gate() {
    for data in ["A", "AA", "AAA", "AAAA", "A=", "AA==", "AB==", "aGVsbG8=", "+/=="] {
        assert!(
            matches!(
                project(&json!({"mimeType":"image/png","data":data}).to_string()),
                ChatDetailView::Image { .. }
            ),
            "{data}"
        );
    }
    for data in
        ["", "=", "==", "YWJj===", "Y=Q=", " YQ==", "YQ==\n", "YQ-_", "https://example.test/image", "中"]
    {
        assert_eq!(
            project(&json!({"mimeType":"image/png","data":data}).to_string()),
            ChatDetailView::InvalidImage { reason: ChatImageProblem::Invalid },
            "{data}"
        );
    }
    for raw in [
        "bad",
        "null",
        "[]",
        "{}",
        r#"{"mimeType":"image/png","data":12}"#,
        r#"{"mimeType":"image/png","data":"YQ==","x":}"#,
    ] {
        assert_eq!(project(raw), ChatDetailView::InvalidImage { reason: ChatImageProblem::Invalid });
    }
    for mime in ["image/svg+xml", "image/avif", "IMAGE/PNG", "image/jpg", "image/png;foo"] {
        assert_eq!(
            project(&json!({"mimeType":mime,"data":"YWJj"}).to_string()),
            ChatDetailView::InvalidImage { reason: ChatImageProblem::Invalid }
        );
    }
}

#[test]
fn image_ipc_does_not_duplicate_unescaped_base64() {
    let raw = json!({"mimeType":"image/png","data":"a".repeat(64 * 1024)}).to_string();
    let baseline = serde_json::to_string(&raw).unwrap().len();
    let wire = serde_json::to_string(&super::super::project(raw, None, None, true)).unwrap();
    assert!(wire.len() <= baseline + 256);
}

#[test]
fn image_limit_is_inclusive_and_precedes_json_validation() {
    let mut raw = r#"{"label":"🌿","mimeType":"image/png","data":"A"}"#.to_owned();
    raw.extend(std::iter::repeat_n(' ', MAX_DETAIL - raw.encode_utf16().count()));
    assert!(matches!(project(&raw), ChatDetailView::Image { .. }));
    raw.push(' ');
    assert_eq!(project(&raw), ChatDetailView::InvalidImage { reason: ChatImageProblem::TooLarge });
    assert_eq!(
        project(&"x".repeat(MAX_DETAIL + 1)),
        ChatDetailView::InvalidImage { reason: ChatImageProblem::TooLarge }
    );
}

#[test]
fn image_content_contract_matches_the_ui_wire_fixture() {
    let cases = [
        r#"{"label":"🌿中","mimeType":"image/png","data":"YWJj"}"#,
        r#"{"mimeType":"image/jpeg","data":"YWJj"}"#,
        r#"{"mimeType":"image/webp","data":"YWJj"}"#,
        r#"{"mimeType":"image/gif","data":"YWJj"}"#,
        r#"{"mimeType":"image\/png","data":"YWJ\u006a"}"#,
        r#"{"mimeType":"image/svg+xml","data":"YWJj"}"#,
        r#"{"mimeType":"image/png","data":"file:///image.png"}"#,
        "damaged",
    ];
    let details: Vec<_> =
        cases.iter().map(|raw| super::super::project((*raw).into(), None, None, true)).collect();
    let json = serde_json::to_string_pretty(&details).unwrap() + "\n";
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures/conversation-content/image-details.json");
    if std::env::var_os("UPDATE_CONTENT_CONTRACT").is_some() {
        std::fs::write(&path, &json).unwrap();
    }
    assert_eq!(
        std::fs::read_to_string(path).unwrap(),
        json,
        "regenerate the image wire fixture with UPDATE_CONTENT_CONTRACT=1 (docs/conversation-content.md)"
    );
}
