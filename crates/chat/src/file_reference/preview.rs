use super::discovery::io;
use catch_domain::{ChatFileIssue, ChatFileLocation, ChatFilePreview, ChatFileReference};
use catch_query::preview::{ReadPrefix, TEXT_LIMIT, read_prefix};
use std::path::Path;

pub(super) fn read(path: &Path, requested: ChatFileReference) -> Result<ChatFilePreview, ChatFileIssue> {
    let metadata = std::fs::metadata(path).map_err(|error| file_error(&error))?;
    if !metadata.is_file() {
        return Err(ChatFileIssue::NotFile);
    }
    let file = std::fs::File::open(path).map_err(|error| file_error(&error))?;
    if !file.metadata().map_err(|error| io(&error))?.is_file() {
        return Err(ChatFileIssue::NotFile);
    }
    let ReadPrefix { bytes, truncated } = read_prefix(file, TEXT_LIMIT).map_err(|error| io(&error))?;
    let text = match String::from_utf8(bytes) {
        Ok(text) => text,
        Err(error) if truncated && error.utf8_error().error_len().is_none() => {
            let valid = error.utf8_error().valid_up_to();
            let mut bytes = error.into_bytes();
            bytes.truncate(valid);
            String::from_utf8(bytes).expect("validated UTF-8 prefix")
        }
        Err(_) => return Err(ChatFileIssue::NonText),
    };
    if text.chars().any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t')) {
        return Err(ChatFileIssue::NonText);
    }
    let lines = lines(&text);
    let location = location(&lines, truncated, &requested);
    let last_line = lines.len() as u32;
    Ok(ChatFilePreview {
        path: path.to_str().ok_or(ChatFileIssue::InvalidReference)?.to_owned(),
        image_data_url: None,
        text,
        first_line: 1,
        last_line,
        truncated,
        requested,
        location,
    })
}

fn file_error(error: &std::io::Error) -> ChatFileIssue {
    if error.kind() == std::io::ErrorKind::NotFound { ChatFileIssue::MissingFile } else { io(error) }
}

fn location(lines: &[&str], truncated: bool, requested: &ChatFileReference) -> ChatFileLocation {
    let line = requested.line.unwrap_or(1) as usize;
    let Some(text) = lines.get(line - 1) else {
        return if truncated { ChatFileLocation::OutsidePreview } else { ChatFileLocation::OutsideFile };
    };
    if let Some(column) = requested.column
        && column as usize > text.encode_utf16().count() + 1
    {
        return if truncated && line == lines.len() {
            ChatFileLocation::OutsidePreview
        } else {
            ChatFileLocation::OutsideLine
        };
    }
    ChatFileLocation::Visible
}

/// CRLF is one boundary; LF and CR are boundaries too. Empty text has line 1, and a trailing
/// boundary creates a final empty line. Preview text itself is never normalized.
fn lines(text: &str) -> Vec<&str> {
    let mut lines = Vec::new();
    let mut start = 0;
    let mut previous_cr = false;
    for (index, character) in text.char_indices() {
        if character == '\n' && previous_cr {
            start = index + 1;
        } else if matches!(character, '\n' | '\r') {
            lines.push(&text[start..index]);
            start = index + 1;
        }
        previous_cr = character == '\r';
    }
    lines.push(&text[start..]);
    lines
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn locations_preserve_line_endings_empty_lines_and_utf16_columns() {
        assert_eq!(lines(""), [""]);
        assert_eq!(lines("a\r\nb\rc\n"), ["a", "b", "c", ""]);
        let lines = lines("界😀x");
        let request =
            |line, column| ChatFileReference { path: "a.ts".into(), line: Some(line), column: Some(column) };
        assert_eq!(location(&lines, false, &request(1, 5)), ChatFileLocation::Visible);
        assert_eq!(location(&lines, false, &request(1, 6)), ChatFileLocation::OutsideLine);
        assert_eq!(location(&lines, true, &request(1, 6)), ChatFileLocation::OutsidePreview);
        assert_eq!(location(&lines, false, &request(2, 1)), ChatFileLocation::OutsideFile);
        assert_eq!(location(&lines, true, &request(2, 1)), ChatFileLocation::OutsidePreview);
    }

    #[test]
    fn bounded_preview_drops_only_an_incomplete_utf8_suffix_and_never_calls_it_a_full_file() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("large.ts");
        std::fs::write(&file, format!("{}界", "x".repeat(TEXT_LIMIT - 1))).unwrap();
        let result =
            read(&file, ChatFileReference { path: "large.ts".into(), line: Some(2), column: None }).unwrap();
        assert_eq!(result.text.len(), TEXT_LIMIT - 1);
        assert!(result.truncated);
        assert_eq!(result.location, ChatFileLocation::OutsidePreview);
        std::fs::write(&file, b"\xffbad").unwrap();
        assert_eq!(read(&file, result.requested).unwrap_err(), ChatFileIssue::NonText);
    }
}
