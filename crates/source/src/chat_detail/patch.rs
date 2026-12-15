//! Render only explicit, validated patch hunks; never reconstruct unrecorded file contents.
use catch_domain::ChatDetailBlock;
use serde_json::Value;

pub(crate) fn hunks(block: &Value) -> Option<Vec<ChatDetailBlock>> {
    if block["type"] != "diff" || block["patch"]["format"] != "git_patch" {
        return None;
    }
    let changes = block["changes"].as_array()?;
    let text = block["patch"]["text"].as_str()?;
    let boundaries: Vec<_> = std::iter::once(0)
        .chain(text.match_indices("\ndiff --git ").map(|(i, _)| i + 1))
        .chain(std::iter::once(text.len()))
        .collect();
    if changes.len() + 1 != boundaries.len() || changes.is_empty() {
        return None;
    }
    changes.iter().zip(boundaries.windows(2)).try_fold(Vec::new(), |mut result, (change, range)| {
        result.extend(file_hunks(change, &text[range[0]..range[1]])?);
        Some(result)
    })
}

fn file_hunks(change: &Value, text: &str) -> Option<Vec<ChatDetailBlock>> {
    let path = change["path"].as_str()?;
    let (old, new) = match change["operation"].as_str()? {
        "modify" => (path, path),
        "add" => ("/dev/null", path),
        "delete" => (path, "/dev/null"),
        "move" | "copy" => (change["oldPath"].as_str()?, path),
        _ => return None,
    };
    let mut lines = text.split_inclusive('\n').peekable();
    let header_old = change["oldPath"].as_str().unwrap_or(path);
    if lines.next()?.trim_end_matches('\n') != format!("diff --git {header_old} {path}") {
        return None;
    }
    // Unquoted absolute paths cover the reviewed adapters. Unrecognized quoting stays raw.
    while lines.peek().is_some_and(|line| !line.starts_with("--- ")) {
        let line = lines.next()?;
        if line.starts_with("diff --git ") || line.starts_with("@@") {
            return None;
        }
    }
    if lines.next()?.trim_end_matches('\n') != format!("--- {old}")
        || lines.next()?.trim_end_matches('\n') != format!("+++ {new}")
    {
        return None;
    }
    let mut result = Vec::new();
    while let Some(header) = lines.next() {
        let range = header.strip_prefix("@@ -")?.split_once(" @@")?.0;
        let (before, after) = range.split_once(" +")?;
        let before = count(before)?;
        let after = count(after)?;
        let (mut old_text, mut new_text) = (String::new(), String::new());
        let (mut seen_old, mut seen_new) = (0, 0);
        let mut previous = None;
        while lines.peek().is_some_and(|line| !line.starts_with("@@ ")) {
            let line = lines.next()?;
            if line.trim_end_matches('\n') == "\\ No newline at end of file" {
                let prefix = previous.take()?;
                if matches!(prefix, " " | "-") && old_text.pop() != Some('\n') {
                    return None;
                }
                if matches!(prefix, " " | "+") && new_text.pop() != Some('\n') {
                    return None;
                }
                continue;
            }
            let (prefix, body) = line.split_at_checked(1)?;
            match prefix {
                " " => {
                    old_text.push_str(body);
                    new_text.push_str(body);
                    seen_old += 1;
                    seen_new += 1;
                }
                "-" => {
                    old_text.push_str(body);
                    seen_old += 1;
                }
                "+" => {
                    new_text.push_str(body);
                    seen_new += 1;
                }
                _ => return None,
            }
            previous = Some(prefix);
            if seen_old > before || seen_new > after {
                return None;
            }
        }
        if (seen_old, seen_new) != (before, after) {
            return None;
        }
        result.push(ChatDetailBlock::FileDiff { path: path.into(), old_text: Some(old_text), new_text });
    }
    (!result.is_empty()).then_some(result)
}

fn count(range: &str) -> Option<usize> {
    let (start, count) = range.split_once(',').map_or((range, "1"), |parts| parts);
    start.parse::<usize>().ok()?;
    count.parse().ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn patches_keep_per_side_missing_newlines_and_each_declared_file() {
        let block = json!({"type":"diff","changes":[{"operation":"modify","path":"/a"},{"operation":"add","path":"/b"}],
            "patch":{"format":"git_patch","text":"diff --git /a /a\n--- /a\n+++ /a\n@@ -1 +1 @@\n-old\n\\ No newline at end of file\n+new\n\\ No newline at end of file\ndiff --git /b /b\n--- /dev/null\n+++ /b\n@@ -0,0 +1 @@\n+added\n"}});
        assert_eq!(
            hunks(&block),
            Some(vec![
                ChatDetailBlock::FileDiff {
                    path: "/a".into(),
                    old_text: Some("old".into()),
                    new_text: "new".into()
                },
                ChatDetailBlock::FileDiff {
                    path: "/b".into(),
                    old_text: Some(String::new()),
                    new_text: "added\n".into()
                },
            ])
        );
    }

    #[test]
    fn patches_project_only_the_recorded_hunks_and_preserve_raw_for_unsupported_shapes() {
        let mut block = json!({"type":"diff","changes":[{"operation":"modify","path":"/repo/a"}],
            "patch":{"format":"git_patch","text":"diff --git /repo/a /repo/a\n--- /repo/a\n+++ /repo/a\n@@ -4 +4 @@\n-old\n+new\n@@ -20 +20 @@\n-tail\n+end\n"}});
        assert_eq!(
            hunks(&block),
            Some(vec![
                ChatDetailBlock::FileDiff {
                    path: "/repo/a".into(),
                    old_text: Some("old\n".into()),
                    new_text: "new\n".into()
                },
                ChatDetailBlock::FileDiff {
                    path: "/repo/a".into(),
                    old_text: Some("tail\n".into()),
                    new_text: "end\n".into()
                },
            ])
        );
        for patch in [
            "diff --git /repo/a /repo/a\n--- /repo/a\n+++ /repo/a\n@@ -4,9 +4 @@\n-old\n+new\n",
            "diff --git /repo/a /repo/a\n--- /other\n+++ /repo/a\n@@ -4 +4 @@\n-old\n+new\n",
            "diff --git /repo/a /repo/a\n--- /repo/a\n+++ /repo/a\n@@ -4 +4 @@\n\\ No newline at end of file\n-old\n+new\n",
        ] {
            block["patch"]["text"] = json!(patch);
            assert!(hunks(&block).is_none());
        }
    }
}
