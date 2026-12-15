//! Each ADR has its own number: `docs/adr/NNNN-title.md` is headed `# ADR-NNNN`, and no two
//! files share a number, so a reference to "ADR-NNNN" names one decision.

use std::collections::BTreeMap;
use std::path::Path;

use crate::process;

const DIR: &str = "docs/adr/";

pub fn check(root: &Path) -> Result<(), String> {
    let mut adrs = Vec::new();
    for path in process::repo_files(root)?.into_iter().filter(|path| path.starts_with(DIR)) {
        if !root.join(&path).is_file() {
            continue;
        }
        let content = std::fs::read_to_string(root.join(&path)).map_err(|err| format!("{path}: {err}"))?;
        adrs.push((path, content));
    }
    let problems = evaluate(&adrs);
    if problems.is_empty() { Ok(()) } else { Err(problems.join("\n")) }
}

/// `adrs` holds (path, content) pairs relative to the repository root.
fn evaluate(adrs: &[(String, String)]) -> Vec<String> {
    let mut problems = Vec::new();
    let mut by_number: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for (path, content) in adrs {
        let name = path.strip_prefix(DIR).unwrap_or(path);
        let number = name
            .split_once('-')
            .map(|(number, _)| number)
            .filter(|number| number.len() == 4 && number.bytes().all(|byte| byte.is_ascii_digit()));
        let Some(number) = number.filter(|_| name.ends_with(".md") && !name.contains('/')) else {
            problems.push(format!("{path}: name an ADR `NNNN-title.md`"));
            continue;
        };
        if !content.starts_with(&format!("# ADR-{number}:")) {
            problems.push(format!("{path}: start with `# ADR-{number}: …`, the number in its name"));
        }
        by_number.entry(number).or_default().push(path);
    }
    for (number, paths) in by_number.into_iter().filter(|(_, paths)| paths.len() > 1) {
        problems.push(format!(
            "ADR-{number} is used by {}; give each decision its own number and update references to it",
            paths.join(", ")
        ));
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    fn adrs(entries: &[(&str, &str)]) -> Vec<(String, String)> {
        entries.iter().map(|(path, content)| ((*path).to_owned(), (*content).to_owned())).collect()
    }

    #[test]
    fn each_number_names_one_decision() {
        let ok = adrs(&[
            ("docs/adr/0001-core.md", "# ADR-0001: Core\n"),
            ("docs/adr/0002-shell.md", "# ADR-0002: Shell\n"),
        ]);
        assert!(evaluate(&ok).is_empty());

        let shared = adrs(&[
            ("docs/adr/0011-folders.md", "# ADR-0011: Folders\n"),
            ("docs/adr/0011-transcripts.md", "# ADR-0011: Transcripts\n"),
        ]);
        let problems = evaluate(&shared);
        assert_eq!(problems.len(), 1);
        assert!(problems[0].contains("docs/adr/0011-folders.md, docs/adr/0011-transcripts.md"));
    }

    #[test]
    fn the_heading_matches_the_file_name() {
        let problems = evaluate(&adrs(&[
            ("docs/adr/0014-transcripts.md", "# ADR-0011: Transcripts\n"),
            ("docs/adr/notes.md", "# Notes\n"),
        ]));
        assert_eq!(problems.len(), 2);
        assert!(problems[0].contains("# ADR-0014:"));
        assert!(problems[1].contains("NNNN-title.md"));
    }
}
