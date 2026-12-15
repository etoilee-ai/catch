//! Reference syntax and actual Markdown provenance, without filesystem access.
use catch_domain::{ChatFileIssue, ChatFileReference, ChatFileReferenceKind};
use pulldown_cmark::{Event, Parser, Tag};

/// Only actual inline code and link destinations establish a reference. In particular, a command
/// inside a fenced block and an image destination do not authorize reading local files.
pub(super) fn in_markdown(markdown: &str, target: &str, kind: ChatFileReferenceKind) -> bool {
    Parser::new(markdown).any(|event| match event {
        Event::Code(code) => {
            kind == ChatFileReferenceKind::InlineCode && code.as_ref() == target && looks_like_path(target)
        }
        Event::Start(Tag::Link { dest_url, .. }) => {
            kind == ChatFileReferenceKind::Link && dest_url.as_ref() == target
        }
        _ => false,
    })
}

fn looks_like_path(target: &str) -> bool {
    target.contains(['/', '\\', '.', ':', '#'])
}

pub(super) fn parse_markdown(
    target: &str,
    kind: ChatFileReferenceKind,
) -> Result<ChatFileReference, ChatFileIssue> {
    let mut reference = parse(target)?;
    if kind == ChatFileReferenceKind::Link && !target.starts_with("file://") {
        reference.path = decode_path(&reference.path)?;
        if reference.path.chars().any(char::is_control) || reference.path.starts_with('~') {
            return Err(ChatFileIssue::InvalidReference);
        }
    }
    Ok(reference)
}

fn parse(target: &str) -> Result<ChatFileReference, ChatFileIssue> {
    if target.is_empty() || target.len() > 8192 || target.chars().any(char::is_control) {
        return Err(ChatFileIssue::InvalidReference);
    }
    let (path, line, column) = position(target)?;
    let path = if let Some(uri) = path.strip_prefix("file://") {
        let local = uri.strip_prefix("localhost/").map(|rest| format!("/{rest}"));
        let local = local.as_deref().unwrap_or(uri);
        if !local.starts_with('/') {
            return Err(ChatFileIssue::InvalidReference);
        }
        let decoded = decode_path(local)?;
        // Windows recognizes a mixed slash/backslash prefix as UNC too.
        if decoded.starts_with("//") || decoded.starts_with(r"/\") {
            return Err(ChatFileIssue::InvalidReference);
        }
        if decoded.as_bytes().get(2) == Some(&b':') && decoded.starts_with('/') {
            decoded[1..].to_owned()
        } else {
            decoded
        }
    } else {
        // Schemes are not paths. A drive letter is the only colon allowed in the path itself.
        if path.contains(':') && !(windows_drive(path) && path.matches(':').count() == 1) {
            return Err(ChatFileIssue::InvalidReference);
        }
        path.to_owned()
    };
    if path.is_empty() || path.chars().any(char::is_control) || path.starts_with('~') {
        return Err(ChatFileIssue::InvalidReference);
    }
    Ok(ChatFileReference { path, line, column })
}

fn windows_drive(path: &str) -> bool {
    let path = path.strip_prefix(r"\\?\").unwrap_or(path);
    path.as_bytes().get(1) == Some(&b':') && path.as_bytes()[0].is_ascii_alphabetic()
}

fn position(target: &str) -> Result<(&str, Option<u32>, Option<u32>), ChatFileIssue> {
    if let Some((path, line)) = target.rsplit_once("#L") {
        return Ok((path, Some(number(line)?), None));
    }
    if target.contains('#') || target.strip_prefix(r"\\?\").unwrap_or(target).contains('?') {
        return Err(ChatFileIssue::InvalidReference);
    }
    if windows_drive(target) && target.matches(':').count() == 1 {
        return Ok((target, None, None));
    }
    let Some((head, last)) = target.rsplit_once(':') else { return Ok((target, None, None)) };
    if !last.is_empty() && last.bytes().all(|b| b.is_ascii_digit()) {
        let last = number(last)?;
        if let Some((path, line)) = head.rsplit_once(':')
            && !line.is_empty()
            && line.bytes().all(|b| b.is_ascii_digit())
            && !(windows_drive(head) && head.matches(':').count() == 1)
        {
            return Ok((path, Some(number(line)?), Some(last)));
        }
        return Ok((head, Some(last), None));
    }
    Ok((target, None, None))
}

fn number(value: &str) -> Result<u32, ChatFileIssue> {
    value.parse::<u32>().ok().filter(|n| *n > 0).ok_or(ChatFileIssue::InvalidReference)
}

fn decode_path(path: &str) -> Result<String, ChatFileIssue> {
    let mut bytes = path.bytes();
    let mut decoded = Vec::new();
    while let Some(byte) = bytes.next() {
        decoded.push(if byte == b'%' {
            let high = bytes.next().and_then(|b| char::from(b).to_digit(16));
            let low = bytes.next().and_then(|b| char::from(b).to_digit(16));
            let (Some(high), Some(low)) = (high, low) else { return Err(ChatFileIssue::InvalidReference) };
            (high * 16 + low) as u8
        } else {
            byte
        });
    }
    String::from_utf8(decoded).map_err(|_| ChatFileIssue::InvalidReference)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn syntax_keeps_windows_drives_separate_from_one_based_positions() {
        for (raw, path, line, column) in [
            ("features/RequestCard.tsx:69", "features/RequestCard.tsx", Some(69), None),
            ("a b/界面.ts:3:5", "a b/界面.ts", Some(3), Some(5)),
            (r"C:\repo\a.ts:3:5", r"C:\repo\a.ts", Some(3), Some(5)),
            (r"\\server\share\a.ts#L4", r"\\server\share\a.ts", Some(4), None),
            ("file:///tmp/a%20b.ts:3", "/tmp/a b.ts", Some(3), None),
            ("file:///C:/a.ts#L2", "C:/a.ts", Some(2), None),
            ("./a.ts", "./a.ts", None, None),
            (r"\\?\C:\repo\a.ts:3", r"\\?\C:\repo\a.ts", Some(3), None),
            ("C:123", "C:123", None, None),
            ("C:123:5", "C:123", Some(5), None),
        ] {
            assert_eq!(parse(raw).unwrap(), ChatFileReference { path: path.into(), line, column });
        }
        for bad in [
            "",
            "a.ts:0",
            "a.ts:1:0",
            "a.ts:99999999999999",
            "a.ts#L",
            "https://x/a.ts",
            "file://server/a.ts",
            "file:///%5Cserver/share/a.ts",
            "file://localhost/%5cserver/share/a.ts",
            "file:///a%00.ts",
            "file:///a%Q1",
            "a.ts\n",
            "~/a.ts",
        ] {
            assert!(parse(bad).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn markdown_provenance_excludes_fences_images_and_plain_printed_paths() {
        let text = "`a.ts:3` [file](b.ts:4)\n\n```txt\nc.ts:5\n```\n![image](d.ts) e.ts:6 `Button`";
        assert!(in_markdown(text, "a.ts:3", ChatFileReferenceKind::InlineCode));
        assert!(in_markdown(text, "b.ts:4", ChatFileReferenceKind::Link));
        for target in ["c.ts:5", "d.ts", "e.ts:6", "Button", "a.ts:4"] {
            assert!(!in_markdown(text, target, ChatFileReferenceKind::InlineCode), "{target}");
        }
    }
}
