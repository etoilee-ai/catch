use catch_domain::{ChatImageSender, ChatKind, HistoryItem};
use catch_source::history::{
    ListDetail, detail, detail_for, image, image_for, item, source_text_blocks, source_text_blocks_for,
};
use serde_json::{Value, json};

fn same_metadata(full: &HistoryItem, list: &HistoryItem<()>) {
    assert_eq!(
        serde_json::to_value(&full.entry).expect("serializable full entry"),
        serde_json::to_value(&list.entry).expect("serializable list entry")
    );
    assert_eq!(full.detail.is_some(), list.detail.is_some());
    if let Some(body) = &full.detail {
        assert_eq!(full.entry.detail_bytes as usize, body.len());
    }
}

#[test]
fn image_listing_keeps_exact_lengths_and_the_same_validation_as_detail() {
    let valid =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC";
    let oversized = "A".repeat(16 * 1024 * 1024 + 1);
    for (mime, data) in [
        ("image/png", valid),
        ("image/jpeg", valid),
        ("image/svg+xml", valid),
        ("image/png", "AA=="),
        ("image/png", "broken\\\""),
        ("image/png", &oversized),
        // A tiny compressed image claiming an oversized canvas.
        (
            "image/png",
            "iVBORw0KGgoAAAANSUhEUgAAYagAAGGoCAIAAABHsjxKAAAADElEQVR4nGNQilwCAAHAASCTVdflAAAAAElFTkSuQmCC",
        ),
    ] {
        let full = image("image".into(), ChatImageSender::User, Some("owner".into()), Some((mime, data)), 0);
        let list = image_for::<ListDetail>(
            "image".into(),
            ChatImageSender::User,
            Some("owner".into()),
            Some((mime, data)),
            0,
        );
        same_metadata(&full, &list);
        if mime == "image/png" && data == valid {
            let body: Value = serde_json::from_str(full.detail.as_ref().unwrap()).unwrap();
            assert_eq!(body, json!({"type":"image", "mimeType":mime, "data":data}));
        } else {
            assert!(list.detail.is_none());
        }
    }
    let full = image("archive".into(), ChatImageSender::Assistant, None, None, 1234);
    let list = image_for::<ListDetail>("archive".into(), ChatImageSender::Assistant, None, None, 1234);
    same_metadata(&full, &list);
}

#[test]
fn tool_listing_keeps_unicode_previews_formats_and_removed_body_presence() {
    for value in [
        json!(""),
        json!("first\r\n界😀".repeat(1000)),
        json!([{"type":"input_text", "text":"界".repeat(2100)},{"type":"text","text":"\r\nlast 😀"}]),
        json!([{"type":"diff", "path":"/qa/example", "oldText":"old", "newText":"new"}]),
        json!([{"type":"future", "data":"\\\"😀\n"}]),
        catch_source::stripped(&json!("removed output")),
        json!(null),
    ] {
        for native_blocks in [false, true] {
            let mut full = item("tool", ChatKind::Tool, String::new());
            let mut list = item("tool", ChatKind::Tool, String::new()).map_detail(|_| ());
            if native_blocks {
                source_text_blocks(&mut full, &value);
                source_text_blocks_for::<ListDetail>(&mut list, &value);
            } else {
                detail(&mut full, &value);
                detail_for::<ListDetail>(&mut list, &value);
            }
            same_metadata(&full, &list);
        }
    }
}
