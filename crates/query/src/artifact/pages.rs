//! Reading web pages for the files they use, and following their links to other pages, within
//! a budget (FR-28).

use std::collections::{HashMap, HashSet, VecDeque};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

/// A page is read this far for its references; what lies beyond is inline data, not markup.
const PAGE_READ_LIMIT: u64 = 4 << 20;
/// How many pages, and about how many bytes, one listing reads to follow links: a page can lead
/// into a large site no agent wrote, and the list is read again whenever the user looks at it.
const PAGES_READ: usize = 500;
const BYTES_READ: u64 = 64 << 20;

/// What web pages use, as far as Catch read them.
pub(super) struct Pages {
    pub(super) references: HashMap<PathBuf, Vec<PathBuf>>,
    /// Pages left unread once the listing's budget ran out.
    pub(super) unread: HashSet<PathBuf>,
}

/// What each written page uses, and every page it leads to in turn, whether or not an agent wrote
/// it, each read once. Links are followed only below each written page's boundary
/// ([`super::link_boundary`]), as a page outside it belongs to something else; reading stops at
/// [`PAGES_READ`] pages or once [`BYTES_READ`] were read.
pub(super) fn page_references(written_pages: impl Iterator<Item = (PathBuf, PathBuf)>) -> Pages {
    let mut pages = Pages { references: HashMap::new(), unread: HashSet::new() };
    let mut queue: VecDeque<(PathBuf, PathBuf)> = written_pages.collect();
    // The boundary each read page's links were followed below. Every boundary of a page contains
    // the page, so of two boundaries one contains the other.
    let mut followed: HashMap<PathBuf, PathBuf> = HashMap::new();
    let mut bytes_read = 0;
    while let Some((page, within)) = queue.pop_front() {
        if let Some(used) = pages.references.get(&page) {
            // Reached again from a site around a subdirectory read first: its links are followed
            // again, from what was read, as far as the wider boundary allows.
            if followed.get(&page).is_some_and(|earlier| *earlier != within && earlier.starts_with(&within)) {
                let links: Vec<_> = links_below(used, &within).collect();
                queue.extend(links.into_iter().map(|path| (path, within.clone())));
                followed.insert(page, within);
            }
            continue;
        }
        if pages.unread.contains(&page) {
            continue;
        }
        if pages.references.len() == PAGES_READ || bytes_read >= BYTES_READ {
            pages.unread.insert(page);
            continue;
        }
        let html = read_page(&page);
        bytes_read += html.as_ref().map_or(0, |html| html.len() as u64);
        let used = html.map(|html| local_references(&html, &page)).unwrap_or_default();
        queue.extend(links_below(&used, &within).map(|path| (path, within.clone())));
        followed.insert(page.clone(), within);
        pages.references.insert(page, used);
    }
    pages
}

/// The pages among `used` that lie below `within`, which a listing reads in turn.
fn links_below<'a>(used: &'a [PathBuf], within: &'a Path) -> impl Iterator<Item = PathBuf> + 'a {
    used.iter().filter(move |path| is_web_page(path) && path.starts_with(within)).cloned()
}

pub(super) fn is_web_page(path: &Path) -> bool {
    path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm"))
}

/// The beginning of a page, or `None` when it cannot be read (moved, deleted, no permission).
fn read_page(path: &Path) -> Option<String> {
    let mut bytes = Vec::new();
    std::fs::File::open(path).ok()?.take(PAGE_READ_LIMIT).read_to_end(&mut bytes).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

/// Local files a page uses through `src` and `href` attributes, resolved against its directory.
/// Links to other sites, data and fragments are not files; site-root paths (`/logo.png`) depend
/// on a server the page does not name, so they are left out too.
fn local_references(html: &str, page: &Path) -> Vec<PathBuf> {
    let Some(dir) = page.parent() else { return Vec::new() };
    // ASCII lower-casing keeps byte offsets, so positions found in `lower` index `html`.
    let lower = html.to_ascii_lowercase();
    let mut found = Vec::new();
    for attribute in ["src", "href"] {
        let mut from = 0;
        while let Some(at) = lower[from..].find(attribute) {
            let start = from + at;
            from = start + attribute.len();
            if !lower[..start].ends_with(|c: char| c.is_ascii_whitespace()) {
                continue;
            }
            let Some(value) = attribute_value(&html[from..]) else { continue };
            if let Some(path) = local_path(dir, value)
                && !found.contains(&path)
            {
                found.push(path);
            }
        }
    }
    found
}

/// The value after `=` at the start of `rest` (spaces allowed around it), quoted or bare.
fn attribute_value(rest: &str) -> Option<&str> {
    let rest = rest.trim_start().strip_prefix('=')?.trim_start();
    match rest.chars().next()? {
        quote @ ('"' | '\'') => rest[1..].split(quote).next(),
        _ => rest.split(|c: char| c.is_ascii_whitespace() || c == '>').next(),
    }
}

fn local_path(dir: &Path, value: &str) -> Option<PathBuf> {
    let value = value.split(['?', '#']).next()?.trim();
    let scheme = value.find(':').is_some_and(|colon| !value[..colon].contains('/'));
    if value.is_empty() || scheme || value.starts_with('/') || value.starts_with('\\') {
        return None;
    }
    Some(normalize(&dir.join(percent_decoded(value))))
}

fn percent_decoded(value: &str) -> String {
    let bytes = value.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = bytes
            .get(i + 1..i + 3)
            .and_then(|h| std::str::from_utf8(h).ok())
            .and_then(|h| u8::from_str_radix(h, 16).ok());
        match (bytes[i], hex) {
            (b'%', Some(byte)) => {
                out.push(byte);
                i += 3;
            }
            (byte, _) => {
                out.push(byte);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// `path` with `.` and `..` resolved by name, so two spellings of one file compare equal. Links
/// are not followed: the written paths they are compared with are not resolved either.
fn normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for component in path.components() {
        match component {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::super::reachable;
    use super::*;

    #[test]
    fn a_page_uses_its_local_files_but_not_other_sites() {
        let html = r##"<link rel="stylesheet" href="css/site.css"><img SRC='img/a%20b.png'>
            <a href="../about.html#team">About</a><a href="https://example.com/x.html">x</a>
            <img src="data:image/png;base64,AAAA"><a href="#top">top</a><img src=/logo.png>
            <img data-src="lazy.png"><a href = "./notes.md?v=2">notes</a>"##;
        let used = local_references(html, Path::new("/w/app/site/index.html"));
        // Paths compare by component, so this holds with Windows separators too.
        let expected = [
            "/w/app/site/img/a b.png",
            "/w/app/site/css/site.css",
            "/w/app/about.html",
            "/w/app/site/notes.md",
        ];
        assert_eq!(used, expected.map(PathBuf::from));
    }

    #[test]
    fn a_page_brings_what_its_linked_pages_use_even_ones_no_agent_wrote() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let page = |name: &str, html: &str| {
            std::fs::write(dir.path().join(name), html).expect("a page is written");
            dir.path().join(name)
        };
        let index = page("index.html", r#"<a href="about.html">about</a>"#);
        page("about.html", r#"<img src="photo.png"><a href="index.html">home</a>"#);
        let pages = page_references(std::iter::once((index.clone(), dir.path().to_path_buf())));
        assert_eq!(
            reachable(&index, &pages.references),
            [dir.path().join("about.html"), dir.path().join("photo.png")]
        );
        assert!(pages.unread.is_empty());
    }

    #[test]
    fn links_are_followed_only_inside_the_project_and_within_a_budget() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let project = dir.path().join("project");
        std::fs::create_dir_all(&project).expect("a project directory");
        std::fs::write(dir.path().join("elsewhere.html"), r#"<img src="far.png">"#).expect("a page");
        let index = project.join("index.html");
        std::fs::write(&index, r#"<a href="../elsewhere.html">x</a><a href="p1.html">1</a>"#)
            .expect("a page");
        // A chain of pages longer than one listing reads.
        for n in 1..=PAGES_READ {
            let next = n + 1;
            std::fs::write(project.join(format!("p{n}.html")), format!(r#"<a href="p{next}.html">next</a>"#))
                .expect("a page");
        }
        let pages = page_references(std::iter::once((index.clone(), project.clone())));
        let used = reachable(&index, &pages.references);
        // The page outside the project is listed as used, but not read.
        assert!(used.contains(&dir.path().join("elsewhere.html")));
        assert!(!used.contains(&dir.path().join("far.png")));
        assert_eq!(pages.references.len(), PAGES_READ);
        assert!(used.iter().any(|page| pages.unread.contains(page)), "the cut is visible");
    }

    #[test]
    fn a_page_reached_again_under_a_wider_boundary_follows_its_links_further() {
        let dir = tempfile::tempdir().expect("a temporary directory");
        let (site, docs) = (dir.path().join("site"), dir.path().join("site/docs"));
        std::fs::create_dir_all(&docs).expect("a site directory");
        let (index, guide) = (site.join("index.html"), docs.join("guide.html"));
        std::fs::write(&index, r#"<a href="docs/guide.html">guide</a>"#).expect("a page");
        std::fs::write(&guide, r#"<a href="../about.html">about</a>"#).expect("a page");
        std::fs::write(site.join("about.html"), r#"<img src="photo.png">"#).expect("a page");
        // The guide was written last, so it is listed, and read, first.
        let pages = page_references([(guide, docs), (index.clone(), site.clone())].into_iter());
        let used = reachable(&index, &pages.references);
        assert!(used.contains(&site.join("photo.png")), "{used:?}");
        assert!(pages.unread.is_empty());
        assert_eq!(pages.references.len(), 3, "each page is read once");
    }
}
