//! What the project page says about a project beyond its list entry (PRD FR-14).

use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;

use catch_domain::{HostEnv, ProjectOverview, ProjectPurpose, PurposeSource};
use catch_store::{Reader, StoreError};
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};

use crate::artifact;

/// README names in the order one is preferred over another when a project has several.
const README_NAMES: [&str; 4] = ["readme.md", "readme.markdown", "readme.txt", "readme"];
/// A README's first paragraph comes early; reading more of a large file would only cost time.
const README_BYTES: u64 = 64 * 1024;

/// What `project_id` (`""` for unclassified conversations) is for, when it started and how many
/// artifacts its conversations wrote. The project's README is read, never written.
pub fn project_overview<F: Fn(&Path) -> bool>(
    reader: &Reader,
    host: &HostEnv,
    project_id: &str,
    instructions: &[&str],
    read_policy: impl FnOnce() -> Result<F, StoreError>,
) -> Result<ProjectOverview, StoreError> {
    let (started_at, first_prompt) = reader.project_beginning(project_id)?;
    let may_read = read_policy()?;
    let artifacts = artifact::artifacts(reader, host, Some(project_id), instructions, &may_read)?;
    Ok(ProjectOverview {
        purpose: purpose(reader, &may_read, project_id, first_prompt)?,
        started_at,
        artifact_count: u32::try_from(artifacts.len()).unwrap_or(u32::MAX),
    })
}

/// What each of `project_ids` is for, in order, as `project_overview` says it, for a list that
/// shows many projects at once: the project list is read once and no artifacts are gathered.
pub fn project_purposes(
    reader: &Reader,
    project_ids: &[String],
    may_read: &impl Fn(&Path) -> bool,
) -> Result<Vec<Option<ProjectPurpose>>, StoreError> {
    let edited: HashMap<String, String> =
        reader.projects()?.into_iter().filter_map(|p| Some((p.id, p.purpose?))).collect();
    project_ids
        .iter()
        .map(|id| {
            let (_, first_prompt) = reader.project_beginning(id)?;
            Ok(purpose_of(may_read, id, edited.get(id).cloned(), first_prompt))
        })
        .collect()
}

/// What `project_id` is for: what the user wrote, else its README's first paragraph, else
/// `first_prompt`, the first thing the user said there.
pub fn purpose(
    reader: &Reader,
    may_read: &impl Fn(&Path) -> bool,
    project_id: &str,
    first_prompt: Option<String>,
) -> Result<Option<ProjectPurpose>, StoreError> {
    let edited =
        reader.projects()?.into_iter().find(|project| project.id == project_id).and_then(|p| p.purpose);
    Ok(purpose_of(may_read, project_id, edited, first_prompt))
}

/// A README in a folder macOS has not let Catch into is not read (ADR-0011).
fn purpose_of(
    may_read: &impl Fn(&Path) -> bool,
    project_id: &str,
    edited: Option<String>,
    first_prompt: Option<String>,
) -> Option<ProjectPurpose> {
    // Unclassified conversations ran in unrelated directories: no README or first words speak for
    // all of them.
    if project_id.is_empty() || project_id == catch_domain::PENDING_PROJECT_ID {
        return None;
    }
    if let Some(text) = edited {
        Some(ProjectPurpose { text, source: PurposeSource::Edited })
    } else if let Some(text) = may_read(Path::new(project_id))
        .then(|| readme(Path::new(project_id)))
        .flatten()
        .and_then(|readme| readme.first_paragraph())
    {
        Some(ProjectPurpose { text, source: PurposeSource::Readme })
    } else {
        first_prompt.map(|text| ProjectPurpose { text, source: PurposeSource::FirstPrompt })
    }
}

/// A README's text. `README.txt` and an extension-less `README` are plain text, where indenting
/// is layout: read as Markdown, their indented description would be a code block and passed over.
#[derive(Debug, PartialEq)]
enum Readme {
    Markdown(String),
    Plain(String),
}

impl Readme {
    fn first_paragraph(&self) -> Option<String> {
        match self {
            Readme::Markdown(text) => first_markdown_paragraph(text),
            Readme::Plain(text) => first_plain_paragraph(text),
        }
    }
}

/// The project's README, when its root has one Catch can read.
fn readme(root: &Path) -> Option<Readme> {
    let (rank, path) = std::fs::read_dir(root)
        .ok()?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().to_lowercase();
            README_NAMES.iter().position(|readme| *readme == name).map(|rank| (rank, entry.path()))
        })
        .min()?;
    let mut bytes = Vec::new();
    File::open(path).ok()?.take(README_BYTES).read_to_end(&mut bytes).ok()?;
    let text = String::from_utf8_lossy(&bytes).into_owned();
    let name = README_NAMES[rank];
    Some(if name.ends_with(".md") || name.ends_with(".markdown") {
        Readme::Markdown(text)
    } else {
        Readme::Plain(text)
    })
}

/// The first paragraph of prose in a Markdown README, on one line. Titles, badges, images, HTML,
/// code, tables and lists come before what a project is for in many READMEs, so they are passed
/// over. The words are what a reader of the rendered README sees: links keep their text, emphasis
/// marks go and code keeps its text as written.
fn first_markdown_paragraph(markdown: &str) -> Option<String> {
    let options = Options::ENABLE_TABLES | Options::ENABLE_YAML_STYLE_METADATA_BLOCKS;
    // Lists and tables are not prose, even where their items hold paragraphs.
    let mut not_prose = 0usize;
    let mut in_image = 0usize;
    let mut paragraph: Option<String> = None;
    for event in Parser::new_ext(markdown, options) {
        match event {
            Event::Start(Tag::List(_) | Tag::Table(_)) => not_prose += 1,
            Event::End(TagEnd::List(_) | TagEnd::Table) => not_prose -= 1,
            Event::Start(Tag::Image { .. }) => in_image += 1,
            Event::End(TagEnd::Image) => in_image -= 1,
            Event::Start(Tag::Paragraph) if not_prose == 0 => paragraph = Some(String::new()),
            Event::End(TagEnd::Paragraph) => {
                // A paragraph of badges or images alone has no words of its own.
                let words =
                    paragraph.take().map(|text| text.split_whitespace().collect::<Vec<_>>().join(" "));
                if let Some(words) = words.filter(|words| !words.is_empty()) {
                    return Some(words);
                }
            }
            Event::Text(text) | Event::Code(text) if in_image == 0 => {
                if let Some(paragraph) = paragraph.as_mut() {
                    paragraph.push_str(&text);
                }
            }
            Event::SoftBreak | Event::HardBreak => {
                if let Some(paragraph) = paragraph.as_mut() {
                    paragraph.push(' ');
                }
            }
            // A `<br>` separates the words on either side, like a line break; other inline HTML
            // is dropped.
            Event::InlineHtml(html) if is_line_break(&html) => {
                if let Some(paragraph) = paragraph.as_mut() {
                    paragraph.push(' ');
                }
            }
            _ => {}
        }
    }
    None
}

/// The first paragraph of a plain-text README, its lines trimmed and joined. A title with the
/// line of `=` or `-` under it, and a line of decoration alone, separate paragraphs like a blank
/// line.
fn first_plain_paragraph(text: &str) -> Option<String> {
    let mut lines: Vec<&str> = Vec::new();
    for line in text.lines().map(str::trim) {
        let underline =
            !line.is_empty() && (line.chars().all(|c| c == '=') || line.chars().all(|c| c == '-'));
        if underline && let Some(title) = lines.last_mut().filter(|above| !above.is_empty()) {
            *title = "";
        } else if line.chars().all(|c| c.is_whitespace() || "=-*_#~".contains(c)) {
            lines.push("");
        } else {
            lines.push(line);
        }
    }
    lines
        .split(|line| line.is_empty())
        .find(|paragraph| !paragraph.is_empty())
        .map(|paragraph| paragraph.join(" "))
}

/// `<br>`, `<br/>` or `<br />`, in any case.
fn is_line_break(html: &str) -> bool {
    let tag: String = html.chars().filter(|c| !c.is_whitespace() && *c != '/').collect();
    tag.eq_ignore_ascii_case("<br>")
}

#[cfg(test)]
mod tests {
    use super::{Readme, first_markdown_paragraph, readme};

    #[test]
    fn the_first_prose_paragraph_is_what_the_project_is_for() {
        let readme = "---\ntitle: demo\n---\n# Catch\n\n[![CI](https://ci/badge.svg)](https://ci)\n\
            <p align=\"center\"><img src=\"logo.png\"></p>\n\n\
            Gathers the **Claude Code** and `Codex` sessions\nof a user by [project](docs/projects.md).\n\n\
            ## Install\n\nRun the installer.";
        assert_eq!(
            first_markdown_paragraph(readme).as_deref(),
            Some("Gathers the Claude Code and Codex sessions of a user by project.")
        );
    }

    #[test]
    fn only_markdown_syntax_is_dropped_from_the_words() {
        let readme = "See [1] and [the docs](d.md), `__init__`, my__var, 2**8 and __bold__ **text**.";
        assert_eq!(
            first_markdown_paragraph(readme).as_deref(),
            Some("See [1] and the docs, __init__, my__var, 2**8 and bold text.")
        );
        let code_link = "Install [`catch`](https://example.com) today.";
        assert_eq!(first_markdown_paragraph(code_link).as_deref(), Some("Install catch today."));
        assert_eq!(first_markdown_paragraph("这是一个**本地**工具。").as_deref(), Some("这是一个本地工具。"));
        let breaks = "First line<br>second<BR/>third <span>fourth</span>.";
        assert_eq!(first_markdown_paragraph(breaks).as_deref(), Some("First line second third fourth."));
    }

    #[test]
    fn titles_lists_code_and_comments_are_passed_over() {
        let readme = "Catch\n=====\n\n<!-- generated\n-->\n```sh\nnpm i\n```\n\n- fast\n- local\n\n\
            1. one\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n> 把 Claude Code 和 Codex 的会话收在一起\n\nMore text.";
        assert_eq!(
            first_markdown_paragraph(readme).as_deref(),
            Some("把 Claude Code 和 Codex 的会话收在一起")
        );
        assert_eq!(first_markdown_paragraph("# Title only\n\n![shot](a.png)\n"), None);
        let commented = "<!--\n```sh\nold command\n-->\nWhat this project does.";
        assert_eq!(first_markdown_paragraph(commented).as_deref(), Some("What this project does."));
    }

    #[test]
    fn a_markdown_readme_wins_over_others_and_the_name_s_case_does_not_matter() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("README"), "plain").unwrap();
        std::fs::write(dir.path().join("Readme.md"), "markdown").unwrap();
        assert_eq!(readme(dir.path()), Some(Readme::Markdown("markdown".into())));
        assert_eq!(readme(&dir.path().join("missing")), None);
    }

    #[test]
    fn indented_lines_are_prose_in_a_plain_text_readme_and_code_in_markdown() {
        let text = "\n    Gathers local sessions\n      by project.\n\nMore text.";
        for name in ["README.txt", "README"] {
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join(name), text).unwrap();
            let paragraph = readme(dir.path()).and_then(|readme| readme.first_paragraph());
            assert_eq!(paragraph.as_deref(), Some("Gathers local sessions by project."), "{name}");
        }
        assert_eq!(Readme::Markdown(text.into()).first_paragraph().as_deref(), Some("More text."));
    }

    #[test]
    fn a_plain_text_readme_s_title_and_decoration_are_passed_over() {
        let text = "Catch\n=====\n\n~~~~~~~~\n* * *\n\nLocal sessions\n--------------\n\n\
            Gathers local sessions\nby project.\n";
        let paragraph = Readme::Plain(text.into()).first_paragraph();
        assert_eq!(paragraph.as_deref(), Some("Gathers local sessions by project."));
        // A title goes line by line, with or without a blank line between it and the text.
        let first_paragraph = |text: &str| Readme::Plain(text.into()).first_paragraph();
        let body_under_title = "Catch\n=====\nGathers local sessions by project.";
        assert_eq!(first_paragraph(body_under_title).as_deref(), Some("Gathers local sessions by project."));
        let title_under_body = "Gathers local sessions\nby project.\nUsage\n-----\n\nRun it.";
        assert_eq!(first_paragraph(title_under_body).as_deref(), Some("Gathers local sessions by project."));
        // What was taken out still ends the paragraph above it.
        let title_between = "Gathers local sessions.\nUsage\n-----\nRun catch sync.";
        assert_eq!(first_paragraph(title_between).as_deref(), Some("Gathers local sessions."));
        let rule_between = "Gathers local sessions.\n* * *\nRun catch sync.";
        assert_eq!(first_paragraph(rule_between).as_deref(), Some("Gathers local sessions."));
    }
}
