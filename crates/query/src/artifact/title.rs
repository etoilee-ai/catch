//! The title a document gives itself, which the artifacts list shows in place of its file name
//! (FR-29). Only Markdown and HTML say it in a way read without parsing the whole format; other
//! kinds keep their file name.

use std::cmp::Reverse;
use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs::{File, Metadata};
use std::io::{self, Read};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

use catch_domain::Millis;

/// A title comes first in a document, so a large file is not read whole for it.
const HEAD: u64 = 64 << 10;

const CACHE_FILES: usize = 16_384;
const CACHE_TITLE_BYTES: usize = 1024;

/// Keep title text across keystrokes, without storing it in the index. A file whose metadata
/// changed has its title read again; an unreadable file can be retried next time.
pub(crate) struct TitleCache {
    entries: Mutex<Entries>,
    capacity: usize,
}

impl Default for TitleCache {
    fn default() -> Self {
        Self { entries: Mutex::default(), capacity: CACHE_FILES }
    }
}

type WriteOrder = (Option<Millis>, Reverse<Arc<Path>>);

#[derive(Default)]
struct Entries {
    titles: HashMap<Arc<Path>, CachedTitle>,
    /// The newest writes are most useful. Even a full search of older files cannot evict them.
    by_write: BTreeSet<WriteOrder>,
}

struct CachedTitle {
    version: FileVersion,
    title: Option<Arc<str>>,
    order: WriteOrder,
}

impl Entries {
    fn remove(&mut self, path: &Path) {
        if let Some(entry) = self.titles.remove(path) {
            self.by_write.remove(&entry.order);
        }
    }

    fn remember(
        &mut self,
        path: &Path,
        at: Option<Millis>,
        version: FileVersion,
        title: Option<Arc<str>>,
        capacity: usize,
    ) {
        self.remove(path);
        let path = Arc::<Path>::from(path);
        let order = (at, Reverse(Arc::clone(&path)));
        if self.titles.len() >= capacity {
            let Some(oldest) = self.by_write.first() else { return };
            if oldest >= &order {
                return;
            }
            if let Some((_, Reverse(oldest))) = self.by_write.pop_first() {
                self.titles.remove(oldest.as_ref());
            }
        }
        self.by_write.insert(order.clone());
        self.titles.insert(path, CachedTitle { version, title, order });
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
struct FileVersion {
    len: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
    #[cfg(unix)]
    changed: (i64, i64),
}

impl FileVersion {
    fn of(metadata: &Metadata) -> Option<Self> {
        Some(Self {
            len: metadata.len(),
            modified: metadata.modified().ok()?,
            created: metadata.created().ok(),
            #[cfg(unix)]
            changed: (metadata.ctime(), metadata.ctime_nsec()),
        })
    }
}

impl TitleCache {
    pub(crate) fn retain_indexed<'a>(&self, paths: impl Iterator<Item = &'a Path>) {
        if let Ok(mut entries) = self.entries.lock() {
            let Entries { titles, by_write } = &mut *entries;
            if titles.is_empty() {
                return;
            }
            let indexed: HashSet<_> = paths.collect();
            titles.retain(|path, entry| {
                if indexed.contains(path.as_ref()) {
                    return true;
                }
                by_write.remove(&entry.order);
                false
            });
        }
    }

    pub(crate) fn read(&self, path: &Path, at: Option<Millis>) -> Option<Arc<str>> {
        let parse = parser(path)?;
        let metadata = match path.metadata() {
            Ok(metadata) if metadata.is_file() => metadata,
            _ => {
                if let Ok(mut entries) = self.entries.lock() {
                    entries.remove(path);
                }
                return None;
            }
        };
        let version = FileVersion::of(&metadata);
        if let Ok(mut entries) = self.entries.lock() {
            if let Some(version) = version
                && let Some(cached) = entries.titles.get(path).filter(|entry| entry.version == version)
            {
                let title = cached.title.clone();
                if cached.order.0 != at {
                    entries.remember(path, at, version, title.clone(), self.capacity);
                }
                return title;
            }
            entries.remove(path);
        }
        // Disk reads stay outside the cache lock, including on slow or removable volumes.
        let title = read_title(path, parse).ok()?.map(Arc::<str>::from);
        if let Some(version) = version
            && title.as_ref().is_none_or(|text| text.len() <= CACHE_TITLE_BYTES)
            && let Ok(mut entries) = self.entries.lock()
        {
            entries.remember(path, at, version, title.clone(), self.capacity);
        }
        title
    }
}

/// The document's own title, or `None` when it gives none or cannot be read.
pub(super) fn title(path: &Path) -> Option<String> {
    let parse = parser(path)?;
    if !path.is_file() {
        return None;
    }
    read_title(path, parse).ok().flatten()
}

fn parser(path: &Path) -> Option<fn(&str) -> Option<String>> {
    let extension = path.extension()?;
    match extension.to_str()? {
        ext if ext.eq_ignore_ascii_case("md") || ext.eq_ignore_ascii_case("markdown") => Some(markdown_title),
        ext if ext.eq_ignore_ascii_case("htm") || ext.eq_ignore_ascii_case("html") => Some(html_title),
        _ => None,
    }
}

fn read_title(path: &Path, parse: fn(&str) -> Option<String>) -> io::Result<Option<String>> {
    let mut head = Vec::new();
    File::open(path)?.take(HEAD).read_to_end(&mut head)?;
    Ok(parse(&String::from_utf8_lossy(&head))
        .map(|title| title.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|title| !title.is_empty()))
}

/// The first level-one ATX heading outside code blocks: `# Title`, without a closing `#` run.
fn markdown_title(text: &str) -> Option<String> {
    let mut fence: Option<&str> = None;
    for line in text.lines() {
        let trimmed = line.trim_start();
        if let Some(open) = fence {
            if trimmed.starts_with(open) {
                fence = None;
            }
            continue;
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            fence = Some(&trimmed[..3]);
            continue;
        }
        // Four spaces of indentation make a code block, not a heading.
        if line.len() - trimmed.len() > 3 {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix('#')
            && (rest.is_empty() || rest.starts_with([' ', '\t']))
        {
            return Some(rest.trim().trim_end_matches('#').trim_end().to_owned());
        }
    }
    None
}

/// The page's `<title>`, or else its first `<h1>`, without markup and with common entities read.
fn html_title(text: &str) -> Option<String> {
    let lower = text.to_ascii_lowercase();
    let inner = |tag: &str| -> Option<String> {
        let start = lower.find(&format!("<{tag}"))?;
        let open_end = start + lower[start..].find('>')? + 1;
        let close = open_end + lower[open_end..].find(&format!("</{tag}"))?;
        Some(text[open_end..close].to_owned())
    };
    let title = inner("title").filter(|t| !t.trim().is_empty()).or_else(|| inner("h1"))?;
    Some(decode(&strip_tags(&title)))
}

fn strip_tags(html: &str) -> String {
    let mut out = String::with_capacity(html.len());
    let mut in_tag = false;
    for c in html.chars() {
        match c {
            '<' => in_tag = true,
            '>' => in_tag = false,
            c if !in_tag => out.push(c),
            _ => {}
        }
    }
    out
}

fn decode(text: &str) -> String {
    text.replace("&nbsp;", " ")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_takes_the_first_level_one_heading_outside_code() {
        let text = "---\ntitle: front matter is not read\n---\n```\n# not this\n```\n    # nor this\n## Section\n# 发布说明 v1 ##\n# Later\n";
        assert_eq!(markdown_title(text).as_deref(), Some("发布说明 v1"));
        assert_eq!(markdown_title("#hashtag\nplain text\n"), None);
    }

    #[test]
    fn html_takes_the_title_then_the_first_heading() {
        assert_eq!(
            html_title("<html><head><TITLE> Q3 &amp; Q4\n report </TITLE></head>").as_deref(),
            Some(" Q3 & Q4\n report ")
        );
        assert_eq!(
            html_title("<title></title><body><h1 class=\"x\">设计稿 <em>v2</em></h1>").as_deref(),
            Some("设计稿 v2")
        );
        assert_eq!(html_title("<p>no heading</p>"), None);
    }

    #[test]
    fn only_documents_that_say_their_title_have_one() {
        let dir = tempfile::tempdir().unwrap();
        let notes = dir.path().join("notes.md");
        std::fs::write(&notes, "# 竞品调研\n\n正文").unwrap();
        let sheet = dir.path().join("data.csv");
        std::fs::write(&sheet, "# not a title,1\n").unwrap();
        let page = dir.path().join("index.html");
        std::fs::write(&page, "<title>  </title>").unwrap();
        assert_eq!(title(&notes).as_deref(), Some("竞品调研"));
        assert_eq!(title(&sheet), None);
        assert_eq!(title(&page), None, "an empty title is no title");
        assert_eq!(title(&dir.path().join("gone.md")), None);
    }

    #[test]
    fn repeated_reads_share_the_title_until_the_document_changes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes.md");
        let cache = TitleCache::default();
        let read = || cache.read(&path, Some(1));

        std::fs::write(&path, "# 第一份资料").unwrap();
        let first = read().unwrap();
        assert_eq!(&*first, "第一份资料");
        assert!(Arc::ptr_eq(&first, &read().unwrap()));

        std::fs::write(&path, "# 改过的资料标题").unwrap();
        assert_eq!(read().as_deref(), Some("改过的资料标题"));
        std::fs::remove_file(&path).unwrap();
        assert!(read().is_none());
        assert!(cache.entries.lock().unwrap().titles.is_empty());
    }

    #[test]
    fn new_writes_get_cached_without_old_documents_displacing_them() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("old.md");
        let new = dir.path().join("new.md");
        let missing = dir.path().join("gone.md");
        std::fs::write(&old, "# Earlier").unwrap();
        std::fs::write(&new, "# Latest").unwrap();
        let cache = TitleCache { capacity: 1, ..Default::default() };
        cache.read(&old, Some(1)).unwrap();
        let newest = cache.read(&new, Some(2)).unwrap();
        assert_eq!(cache.read(&old, Some(1)).as_deref(), Some("Earlier"));
        assert!(cache.read(&missing, Some(3)).is_none());
        let read_again = cache.read(&new, Some(2)).unwrap();
        assert!(Arc::ptr_eq(&newest, &read_again));
        assert!(!cache.entries.lock().unwrap().titles.contains_key(old.as_path()));
        cache.retain_indexed(std::iter::once(old.as_path()));
        assert!(cache.entries.lock().unwrap().titles.is_empty());
    }
}
