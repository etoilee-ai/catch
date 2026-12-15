//! The changes write tools record, as unified diff hunks. A record whose change does
//! not read as one gives none: a change is shown as the agent recorded it, never reconstructed.

use catch_domain::PatchHunk;

/// A hunk from its header numbers and its lines as unified diffs write them, when the lines add up
/// to the numbers. A `\ No newline at end of file` line belongs to the line before it.
pub fn hunk<'a>(
    (old_start, old_lines): (u32, u32),
    (new_start, new_lines): (u32, u32),
    lines: impl IntoIterator<Item = &'a str>,
) -> Option<PatchHunk> {
    let lines: Vec<String> =
        lines.into_iter().filter(|line| !line.starts_with('\\')).map(str::to_owned).collect();
    let (mut old, mut new) = (0, 0);
    for line in &lines {
        match line.chars().next() {
            Some(' ') => (old, new) = (old + 1, new + 1),
            Some('-') => old += 1,
            Some('+') => new += 1,
            _ => return None,
        }
    }
    (old == old_lines && new == new_lines).then_some(PatchHunk {
        old_start,
        old_lines,
        new_start,
        new_lines,
        lines,
    })
}

/// The hunks of a unified diff that starts at its first `@@` header, as Codex records an update;
/// none for an empty one, as a move that changes no line records.
pub fn unified_hunks(text: &str) -> Option<Vec<PatchHunk>> {
    let mut hunks = Vec::new();
    let mut lines = text.split_terminator('\n').peekable();
    while let Some(header) = lines.next() {
        let range = header.strip_prefix("@@ -")?.split_once(" @@")?.0;
        let (old, new) = range.split_once(" +")?;
        let mut body = Vec::new();
        while let Some(line) = lines.next_if(|line| !line.starts_with("@@ ")) {
            body.push(line);
        }
        hunks.push(hunk(span(old)?, span(new)?, body)?);
    }
    Some(hunks)
}

/// `start,count`, where a count left out is one.
fn span(range: &str) -> Option<(u32, u32)> {
    match range.split_once(',') {
        Some((start, count)) => Some((start.parse().ok()?, count.parse().ok()?)),
        None => Some((range.parse().ok()?, 1)),
    }
}

/// A file created with `content`: one hunk adding each of its lines, none for an empty file.
pub fn created(content: &str) -> Vec<PatchHunk> {
    let lines: Vec<String> = content.split_terminator('\n').map(|line| format!("+{line}")).collect();
    if lines.is_empty() {
        return Vec::new();
    }
    let added = u32::try_from(lines.len()).unwrap_or(u32::MAX);
    vec![PatchHunk { old_start: 0, old_lines: 0, new_start: 1, new_lines: added, lines }]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_unified_diff_reads_as_its_hunks() {
        let diff = "@@ -6 +6,3 @@\n     return a - b\n+\n+def f():\n@@ -20,2 +22,1 @@\n-old\n x\n\\ No newline at end of file\n";
        let hunks = unified_hunks(diff).unwrap();
        assert_eq!(hunks.len(), 2);
        assert_eq!(
            (hunks[0].old_start, hunks[0].old_lines, hunks[0].new_start, hunks[0].new_lines),
            (6, 1, 6, 3)
        );
        assert_eq!(hunks[0].lines, ["     return a - b", "+", "+def f():"]);
        assert_eq!(hunks[1].lines, ["-old", " x"]);
        assert_eq!(unified_hunks("").unwrap(), []);
    }

    #[test]
    fn a_diff_whose_lines_do_not_add_up_is_no_change() {
        assert_eq!(unified_hunks("@@ -1,2 +1,2 @@\n-a\n+b\n"), None);
        assert_eq!(unified_hunks("--- a/x\n+++ b/x\n@@ -1 +1 @@\n-a\n+b\n"), None);
        assert_eq!(unified_hunks("@@ -1 +1 @@\n*a\n+b\n"), None);
    }

    #[test]
    fn a_created_file_adds_each_of_its_lines() {
        let hunks = created("NOTE = 1\n\nEND");
        assert_eq!(hunks[0].lines, ["+NOTE = 1", "+", "+END"]);
        assert_eq!(
            (hunks[0].old_start, hunks[0].old_lines, hunks[0].new_start, hunks[0].new_lines),
            (0, 0, 1, 3)
        );
        assert!(created("").is_empty());
    }
}
