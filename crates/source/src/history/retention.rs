//! Listing retains presence, never the image or tool body. Only explicit detail reads own it.

mod sealed {
    pub trait Sealed {}
}

pub trait DetailMode: sealed::Sealed {
    type Body: Default;
    fn capture(body: impl FnOnce() -> String) -> Self::Body;
}

pub struct FullDetail;
pub struct ListDetail;
impl sealed::Sealed for FullDetail {}
impl sealed::Sealed for ListDetail {}
impl DetailMode for FullDetail {
    type Body = String;
    fn capture(body: impl FnOnce() -> String) -> String {
        body()
    }
}
impl DetailMode for ListDetail {
    type Body = ();
    fn capture(_body: impl FnOnce() -> String) {}
}

// An archive has no locator to read later. Preserve its retained inline content before dropping
// the rich body; original records keep only presence and receive a checksum-bound locator.
pub fn list_items(
    items: Vec<catch_domain::HistoryItem>,
    archived: bool,
) -> Vec<catch_domain::HistoryItem<()>> {
    items
        .into_iter()
        .map(|mut row| {
            if archived && let Some(detail) = row.detail.take() {
                if row.entry.kind != catch_domain::ChatKind::Image {
                    row.entry.text = detail;
                }
                row.entry.detail_bytes = 0;
                row.entry.preview_truncated = Some(false);
            }
            row.map_detail(|_| ())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn listing_never_constructs_a_rich_body() {
        ListDetail::capture(|| panic!("list reads must not construct detail bodies"));
        assert_eq!(FullDetail::capture(|| "explicit detail".into()), "explicit detail");
    }
}
