//! How much of a tool's output the history list carries. The list arrives in one piece, and a long
//! session holds thousands of tool outputs that stay folded until opened; the full output is one
//! detail read away. A failed tool opens on its own and its error is usually at the end, so it
//! keeps the source's longer tail.

use catch_domain::{ChatEntry, ChatKind};

const LINES: usize = 10;
const CHARS: usize = 800;

/// Shorten a listed tool output with a source locator to its last lines.
pub(super) fn list_tail(entry: &mut ChatEntry) {
    if entry.kind != ChatKind::Tool || entry.status == "failed" {
        return;
    }
    let text = &entry.text;
    // A final line break does not start another line.
    let body = text.strip_suffix('\n').unwrap_or(text);
    let mut start = body.rmatch_indices('\n').nth(LINES - 1).map_or(0, |(index, _)| index + 1);
    if let Some((index, _)) = text[start..].char_indices().rev().nth(CHARS - 1) {
        start += index;
    }
    if start > 0 {
        entry.text.drain(..start);
        entry.text.shrink_to_fit();
        entry.preview_truncated = Some(true);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool(text: &str, status: &str) -> ChatEntry {
        let mut entry = catch_source::history::item("tool", ChatKind::Tool, text.into()).entry;
        entry.status = status.into();
        entry.preview_truncated = Some(false);
        entry
    }

    #[test]
    fn listed_tool_output_keeps_its_last_ten_lines_within_eight_hundred_characters() {
        let lines: String = (1..=30).map(|line| format!("line {line}\n")).collect();
        let mut entry = tool(&lines, "completed");
        list_tail(&mut entry);
        assert_eq!(entry.text, (21..=30).map(|line| format!("line {line}\n")).collect::<String>());
        assert_eq!(entry.preview_truncated, Some(true));

        let mut long = tool(&"界".repeat(2000), "completed");
        let allocated = long.allocated_bytes();
        list_tail(&mut long);
        assert_eq!(long.text, "界".repeat(800));
        assert_eq!(long.preview_truncated, Some(true));
        assert!(long.allocated_bytes() <= allocated - 1200 * "界".len());

        for short in ["", "one line", "a\nb\nc\n", &"x".repeat(800)] {
            let mut entry = tool(short, "running");
            list_tail(&mut entry);
            assert_eq!((entry.text.as_str(), entry.preview_truncated), (short, Some(false)));
        }
    }

    #[test]
    fn failed_tools_and_other_entries_keep_their_text() {
        let text = "x\n".repeat(50);
        let mut failed = tool(&text, "failed");
        list_tail(&mut failed);
        assert_eq!(failed.text, text);
        let mut message = catch_source::history::item("m", ChatKind::Assistant, text.clone()).entry;
        list_tail(&mut message);
        assert_eq!(message.text, text);
    }
}
