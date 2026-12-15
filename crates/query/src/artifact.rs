//! Which written files are artifacts, and what a web page brings with it (FR-28). The index knows
//! what the agents wrote; whether a file still exists and what a page references are read from
//! disk when asked, as the index holds only what the archive can rebuild (ADR-0001 §3).

mod pages;
pub(crate) mod title;

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};

use catch_domain::{Artifact, ArtifactKind, HostEnv, Observation, ReferencedFile, WrittenFile};
use catch_store::{Reader, StoreError};

use self::pages::{is_web_page, page_references};

/// Directories that contain configuration or tests rather than outputs.
pub fn excluded_directory(name: &std::ffi::OsStr) -> bool {
    let name = name.to_string_lossy();
    (name.starts_with('.') && name.len() > 1 && name != "..")
        || ["test", "tests", "__tests__", "testdata", "fixtures"].contains(&name.as_ref())
}

/// What kind of artifact a written file is; `None` for code, configuration and test samples.
/// Directories count only below `within` ([`classification_root`]): a project kept under
/// `~/tests` or a hidden directory still has artifacts.
pub fn artifact_kind(path: &Path, within: &Path, instructions: &[&str]) -> Option<ArtifactKind> {
    let inside = path.strip_prefix(within).unwrap_or(path);
    let in_excluded_dir =
        inside.parent().is_some_and(|dir| dir.components().any(|c| excluded_directory(c.as_os_str())));
    let name = path.file_name()?.to_string_lossy().to_lowercase();
    if in_excluded_dir || instructions.iter().any(|instruction| name.eq_ignore_ascii_case(instruction)) {
        return None;
    }
    if matches!(name.as_str(), "requirements.txt" | "constraints.txt" | "cmakelists.txt" | "cmakecache.txt") {
        return None;
    }
    match path.extension()?.to_string_lossy().to_lowercase().as_str() {
        "md" | "markdown" | "txt" | "docx" | "pptx" | "pdf" => Some(ArtifactKind::Document),
        "html" | "htm" => Some(ArtifactKind::WebPage),
        "csv" | "xlsx" => Some(ArtifactKind::Spreadsheet),
        "png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" => Some(ArtifactKind::Image),
        _ => None,
    }
}

/// The artifacts of `project_id` (all projects when `None`), newest first. A file a web page uses
/// is listed under that page rather than on its own row.
pub fn artifacts(
    reader: &Reader,
    host: &HostEnv,
    project_id: Option<&str>,
    instructions: &[&str],
    may_read: &impl Fn(&Path) -> bool,
) -> Result<Vec<Artifact>, StoreError> {
    let mut classifier = Classifier::new(reader, host, instructions);
    let mut written: Vec<(WrittenFile, ArtifactKind, PathBuf)> = Vec::new();
    for file in reader.written_files(project_id)? {
        if let Some((kind, within)) =
            classifier.kind(Path::new(&file.path), file.cwd.as_deref(), &file.project_id)?
        {
            written.push((file, kind, within));
        }
    }
    let pages = page_references(
        written
            .iter()
            .filter(|(file, kind, _)| *kind == ArtifactKind::WebPage && may_read(Path::new(&file.path)))
            .map(|(file, _, within)| {
                let page = PathBuf::from(&file.path);
                let boundary = link_boundary(&page, within);
                (page, boundary)
            }),
    );
    let order: Vec<PathBuf> = written.iter().map(|(file, _, _)| PathBuf::from(&file.path)).collect();
    let shown = entry_pages(&order, &pages.references);
    Ok(written
        .into_iter()
        .filter(|(file, _, _)| shown.contains(Path::new(&file.path)))
        .map(|(file, kind, _)| {
            let path = PathBuf::from(&file.path);
            let used = reachable(&path, &pages.references);
            let readable = may_read(&path);
            let missing = readable && !path.exists();
            Artifact {
                source: file.source,
                title: if readable && !missing { title::title(&path) } else { None },
                missing,
                references_cut: std::iter::once(&path).chain(&used).any(|page| pages.unread.contains(page)),
                references: used
                    .into_iter()
                    .map(|used| ReferencedFile {
                        missing: !used.exists(),
                        path: used.to_string_lossy().into_owned(),
                    })
                    .collect(),
                path: file.path,
                kind,
                agent: file.agent,
                session_id: file.session_id,
                project_id: file.project_id,
                written_at: file.at,
                created: file.created,
                prompt: file.prompt,
            }
        })
        .collect())
}

/// Files that can contribute local body text, using the same classification as search.
pub fn body_candidates(
    reader: &Reader,
    host: &HostEnv,
    instructions: &[&str],
) -> Result<Vec<String>, StoreError> {
    let mut classifier = Classifier::new(reader, host, instructions);
    let excluded = reader.excluded_dirs()?;
    let mut paths = Vec::new();
    for file in reader.searchable_files()? {
        let path = Path::new(&file.path);
        if !file.hidden
            && !excluded.iter().any(|dir| catch_store::is_under(&file.path, dir))
            && classifier.kind(path, file.cwd.as_deref(), &file.project_id)?.is_some()
        {
            paths.push(file.path);
        }
    }
    Ok(paths)
}

/// Decides which written files are artifacts, reading each working directory's observation once.
pub(crate) struct Classifier<'a> {
    reader: &'a Reader,
    host: &'a HostEnv,
    instructions: &'a [&'a str],
    working_trees: HashMap<String, Option<PathBuf>>,
}

impl<'a> Classifier<'a> {
    pub(crate) fn new(reader: &'a Reader, host: &'a HostEnv, instructions: &'a [&'a str]) -> Self {
        Self { reader, host, instructions, working_trees: HashMap::new() }
    }

    /// The kind of artifact `file` is and the directory it was classified below; `None` when it
    /// is not an artifact.
    pub(crate) fn kind(
        &mut self,
        path: &Path,
        cwd: Option<&str>,
        project_id: &str,
    ) -> Result<Option<(ArtifactKind, PathBuf)>, StoreError> {
        let working_tree = match cwd {
            Some(cwd) => match self.working_trees.get(cwd) {
                Some(tree) => tree.clone(),
                None => {
                    let observation = self.reader.observation(cwd)?;
                    let tree = observation.as_ref().and_then(Observation::working_tree).map(PathBuf::from);
                    self.working_trees.insert(cwd.to_owned(), tree.clone());
                    tree
                }
            },
            None => None,
        };
        let pending_tree =
            (project_id == catch_domain::PENDING_PROJECT_ID).then_some(cwd).flatten().map(Path::new);
        let within =
            classification_root(path, working_tree.as_deref().or(pending_tree), project_id, &self.host.home);
        Ok(artifact_kind(path, within, self.instructions).map(|kind| (kind, within.to_path_buf())))
    }
}

/// The directory below which directories decide whether `path` is an artifact: the working tree
/// its conversation ran in when `path` is inside it, as a linked worktree may sit under `tests/`
/// or `.claude/worktrees/`; else the project's root; else, for an unclassified conversation, home,
/// below which hidden directories are still configuration (`~/.claude`).
fn classification_root<'a>(
    path: &Path,
    working_tree: Option<&'a Path>,
    project_id: &'a str,
    home: &'a Path,
) -> &'a Path {
    match working_tree {
        Some(tree) if path.starts_with(tree) => tree,
        _ if project_id.is_empty() || project_id == catch_domain::PENDING_PROJECT_ID => home,
        _ => Path::new(project_id),
    }
}

/// The directory below which a written page's links are followed: its classification root, or
/// the page's own directory when an agent wrote it outside that root (a site built in `/tmp`),
/// so its sibling pages are still read.
fn link_boundary(page: &Path, within: &Path) -> PathBuf {
    match page.parent() {
        Some(dir) if !page.starts_with(within) => dir.to_path_buf(),
        _ => within.to_path_buf(),
    }
}

/// Of `order` (newest first), the artifacts that get a row: those no other artifact uses, plus one
/// entry for each group of pages that only link to each other (a site whose pages link to one
/// another), which is its `index.html` when it has one, else the page written first.
fn entry_pages(order: &[PathBuf], references: &HashMap<PathBuf, Vec<PathBuf>>) -> HashSet<PathBuf> {
    let used_by_other: HashSet<&PathBuf> =
        references.iter().flat_map(|(page, used)| used.iter().filter(move |file| *file != page)).collect();
    let mut shown: HashSet<PathBuf> =
        order.iter().filter(|path| !used_by_other.contains(path)).cloned().collect();
    let mut covered: HashSet<PathBuf> = shown.iter().flat_map(|entry| reachable(entry, references)).collect();
    covered.extend(shown.iter().cloned());
    // `order` is newest first, so the last uncovered file is the one written first.
    while let Some(next) = order
        .iter()
        .filter(|path| !covered.contains(*path))
        .find(|path| is_index_page(path))
        .or_else(|| order.iter().rev().find(|path| !covered.contains(*path)))
        .cloned()
    {
        covered.extend(reachable(&next, references));
        covered.insert(next.clone());
        shown.insert(next);
    }
    shown
}

fn is_index_page(path: &Path) -> bool {
    path.file_stem().is_some_and(|stem| stem.eq_ignore_ascii_case("index")) && is_web_page(path)
}

/// Every file `entry` uses, directly or through the pages it links, in the order found; never
/// `entry` itself.
fn reachable(entry: &Path, references: &HashMap<PathBuf, Vec<PathBuf>>) -> Vec<PathBuf> {
    let mut seen: HashSet<&Path> = HashSet::from([entry]);
    let mut found = Vec::new();
    let mut queue = VecDeque::from([entry]);
    while let Some(page) = queue.pop_front() {
        for used in references.get(page).into_iter().flatten() {
            if seen.insert(used) {
                found.push(used.clone());
                queue.push_back(used);
            }
        }
    }
    found
}

#[cfg(test)]
mod tests {
    use catch_domain::AgentId;

    use super::*;

    #[test]
    fn documents_pages_sheets_and_images_are_artifacts_code_and_samples_are_not() {
        let kind = |path: &str| {
            artifact_kind(Path::new(path), Path::new("/w/app"), &["CLAUDE.md", "AGENTS.md", "GUIDE.md"])
        };
        assert_eq!(kind("/w/app/docs/Report.MD"), Some(ArtifactKind::Document));
        assert_eq!(kind("/w/app/slides.pptx"), Some(ArtifactKind::Document));
        assert_eq!(kind("/w/app/notes.txt"), Some(ArtifactKind::Document));
        assert_eq!(kind("/w/app/site/index.html"), Some(ArtifactKind::WebPage));
        assert_eq!(kind("/w/app/out/sales.xlsx"), Some(ArtifactKind::Spreadsheet));
        assert_eq!(kind("/w/app/img/chart.png"), Some(ArtifactKind::Image));
        for not_artifact in [
            "/w/app/src/main.rs",
            "/w/app/package.json",
            "/w/app/tests/data.csv",
            "/w/app/fixtures/page.html",
            "/w/app/.github/pull_request_template.md",
            "/w/app/CLAUDE.md",
            "/w/app/guide.md",
            "/w/app/Makefile",
            "/w/app/requirements.txt",
            "/w/app/constraints.txt",
            "/w/app/CMakeLists.txt",
            "/w/app/CMakeCache.txt",
        ] {
            assert_eq!(kind(not_artifact), None, "{not_artifact}");
        }
        // Only directories inside the project decide.
        let root = Path::new("/home/u/tests/.hidden/budget");
        assert_eq!(artifact_kind(&root.join("report.md"), root, &[]), Some(ArtifactKind::Document));
        assert_eq!(artifact_kind(&root.join("tests/report.md"), root, &[]), None);
    }

    #[test]
    fn a_worktree_decides_for_its_own_files() {
        let home = Path::new("/home/u");
        let kind = |path: &str, tree: &str| {
            let path = Path::new(path);
            artifact_kind(path, classification_root(path, Some(Path::new(tree)), "/work/app", home), &[])
        };
        // Worktrees of /work/app kept under a test directory and inside the repository's `.claude`.
        assert_eq!(
            kind("/home/u/tests/app-fix/report.md", "/home/u/tests/app-fix"),
            Some(ArtifactKind::Document)
        );
        let inside = "/work/app/.claude/worktrees/feat";
        assert_eq!(
            kind("/work/app/.claude/worktrees/feat/docs/plan.md", inside),
            Some(ArtifactKind::Document)
        );
        assert_eq!(kind("/work/app/.claude/worktrees/feat/.github/notes.md", inside), None);
        // Outside its worktree, a conversation's file is judged by its project.
        assert_eq!(kind("/work/app/.claude/notes.md", inside), None);
        assert_eq!(kind("/work/app/notes.md", inside), Some(ArtifactKind::Document));
        let unclassified = classification_root(Path::new("/home/u/.claude/a.md"), None, "", home);
        assert_eq!(unclassified, home);
    }

    #[test]
    fn a_page_written_outside_the_project_still_brings_its_sibling_pages() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let (project, site) = (dir.path().join("work/app"), dir.path().join("tmp/site"));
        std::fs::create_dir_all(&project).expect("a project directory");
        std::fs::create_dir_all(&site).expect("a site directory");
        let index = site.join("index.html");
        std::fs::write(&index, r#"<a href="about.html">about</a><a href="../../elsewhere.html">x</a>"#)
            .expect("a page");
        std::fs::write(site.join("about.html"), r#"<img src="photo.png">"#).expect("a page");
        std::fs::write(dir.path().join("elsewhere.html"), r#"<img src="far.png">"#).expect("a page");
        let boundary = link_boundary(&index, &project);
        assert_eq!(boundary, site);
        let pages = page_references(std::iter::once((index.clone(), boundary)));
        let used = reachable(&index, &pages.references);
        assert!(used.contains(&site.join("photo.png")), "{used:?}");
        assert!(!used.contains(&dir.path().join("far.png")), "{used:?}");
        assert_eq!(link_boundary(&project.join("index.html"), &project), project);
    }

    #[test]
    fn directly_written_documents_in_dependency_named_directories_remain_artifacts() {
        assert_eq!(
            artifact_kind(Path::new("/work/docs/vendor/report.pdf"), Path::new("/work"), &[]),
            Some(ArtifactKind::Document)
        );
    }

    fn written(path: &str, at: i64) -> (WrittenFile, ArtifactKind) {
        let file = WrittenFile {
            source: catch_domain::ArtifactSource::AgentWrite,
            path: path.into(),
            agent: AgentId("claude-code".into()),
            session_id: "s".into(),
            project_id: "/w".into(),
            cwd: Some("/w".into()),
            at: Some(at),
            created: true,
            prompt: None,
        };
        let kind = artifact_kind(Path::new(path), Path::new("/w"), &[]).expect("an artifact");
        (file, kind)
    }

    #[test]
    fn a_site_is_one_row_under_its_index_page() {
        // Newest first, as the store lists them.
        let files = [
            written("/w/about.html", 30),
            written("/w/index.html", 20),
            written("/w/logo.png", 10),
            written("/w/report.md", 5),
        ];
        let references = HashMap::from([
            (
                PathBuf::from("/w/index.html"),
                vec![PathBuf::from("/w/about.html"), PathBuf::from("/w/logo.png")],
            ),
            (
                PathBuf::from("/w/about.html"),
                vec![PathBuf::from("/w/index.html"), PathBuf::from("/w/style.css")],
            ),
        ]);
        let order: Vec<PathBuf> = files.iter().map(|(f, _)| PathBuf::from(&f.path)).collect();
        let shown = entry_pages(&order, &references);
        assert_eq!(shown, HashSet::from([PathBuf::from("/w/index.html"), PathBuf::from("/w/report.md")]));
        let under_index: Vec<_> = reachable(Path::new("/w/index.html"), &references);
        assert_eq!(
            under_index,
            [PathBuf::from("/w/about.html"), PathBuf::from("/w/logo.png"), PathBuf::from("/w/style.css")]
        );
    }
}
