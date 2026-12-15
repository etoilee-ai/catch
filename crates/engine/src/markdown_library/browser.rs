//! Browse registered conversation documents, reading their current text from disk.
mod listing;

use super::{Library, Result, directory, file, invalid, load};
use catch_store::Reader;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Component, Path},
};

/// The owning project and portable library path recorded for this exact conversation.
pub(crate) fn conversation(data: &Path, agent: &str, session: &str) -> Result<(String, String)> {
    let lib = load(data)?.ok_or_else(|| invalid("library unavailable"))?;
    let entry =
        lib.entries.get(&super::key(agent, session)).ok_or_else(|| invalid("conversation unavailable"))?;
    let path = file(&lib.root, &entry.relative, false)?;
    if !path.is_file() {
        return Err(invalid("conversation file missing").into());
    }
    let relative = entry.relative.iter().map(|part| part.to_string_lossy()).collect::<Vec<_>>().join("/");
    Ok((entry.project.clone(), relative))
}

pub(crate) fn folders(
    reader: &Reader,
    data: &Path,
    project: Option<&str>,
) -> Result<catch_domain::LibraryFolders> {
    use catch_domain::{LibraryFolder, LibraryFolders};
    let listing = listing::read(data)?;
    let lib = &listing.library;
    directory(&lib.root)?;
    let projects = reader.library_projects()?;
    let ranks: BTreeMap<_, _> =
        projects.iter().enumerate().map(|(i, p)| (p.summary.id.as_str(), i)).collect();
    let mut paths = BTreeMap::new();
    let mut presence = Presence::new(lib);
    // A paused writer leaves both legacy filenames and stale headings on disk. Read
    // live labels in one batch in that case, without opening any conversation body.
    let mut titles = BTreeMap::new();
    if lib.generation != catch_domain::MarkdownGeneration::Current
        || lib.entries.values().any(|e| e.title.is_empty())
    {
        for session in reader.markdown_sessions()? {
            let id = super::key(&session.agent, &session.session_id);
            if lib.entries.get(&id).is_some_and(|e| project.is_none_or(|p| p == e.project)) {
                titles.insert(id, super::naming::name(&session).title);
            }
        }
    }
    let mut files = BTreeMap::new();
    for (id, entry) in lib.entries.iter().filter(|(_, e)| project.is_none_or(|id| e.project == id)) {
        if presence.has(&entry.relative) {
            let folder = entry.relative.parent().and_then(Path::to_str).expect("validated Markdown path");
            paths.insert(folder.to_owned(), entry.project.clone());
            let filename = entry.relative.file_name().and_then(|n| n.to_str()).expect("validated name");
            files.insert(
                format!("{folder}/{filename}"),
                (id.clone(), titles.remove(id).unwrap_or_else(|| entry.title.clone())),
            );
        }
    }
    let mut folders: Vec<_> =
        paths.into_iter().map(|(path, project_id)| LibraryFolder { path, project_id }).collect();
    folders.sort_by(|a, b| {
        ranks
            .get(a.project_id.as_str())
            .unwrap_or(&usize::MAX)
            .cmp(ranks.get(b.project_id.as_str()).unwrap_or(&usize::MAX))
            .then_with(|| a.path.cmp(&b.path))
    });
    let initial = project.and_then(|_| folders.first().map(|folder| folder.path.clone()));
    Ok(LibraryFolders { folders, projects, initial, files })
}

/// Registered, present Markdown for the same active conversations as the daily context list.
/// The caller supplies the start of its local calendar day; file names and mtimes are not dates.
pub(crate) fn today(
    reader: &Reader,
    data: &Path,
    since: catch_domain::Millis,
) -> Result<Vec<(String, Vec<String>)>> {
    let listing = listing::read(data)?;
    let lib = &listing.library;
    directory(&lib.root)?;
    let mut folders = BTreeMap::<String, Vec<String>>::new();
    let mut presence = Presence::new(lib);
    for session in reader.sessions_since(since)? {
        let Some(entry) = lib.entries.get(&super::key(session.agent.as_str(), &session.session_id)) else {
            continue;
        };
        if presence.has(&entry.relative) {
            let folder = entry.relative.parent().and_then(Path::to_str).expect("validated Markdown path");
            let name =
                entry.relative.file_name().and_then(|name| name.to_str()).expect("validated Markdown path");
            folders.entry(folder.to_owned()).or_default().push(name.to_owned());
        }
    }
    Ok(folders.into_iter().collect())
}

/// Only a single listing shares directory checks. Each call still stats every listed file.
/// Reading or launching a document validates the entire path independently.
struct Presence<'a> {
    root: &'a Path,
    folders: BTreeMap<&'a Path, bool>,
}

impl<'a> Presence<'a> {
    fn new(lib: &'a Library) -> Self {
        Self { root: &lib.root, folders: BTreeMap::new() }
    }

    fn has(&mut self, relative: &'a Path) -> bool {
        if !super::valid_relative(relative) {
            return false;
        }
        let folder = relative.parent().expect("validated project directory");
        let valid = self.folders.entry(folder).or_insert_with(|| directory(&self.root.join(folder)).is_ok());
        *valid && fs::symlink_metadata(self.root.join(relative)).is_ok_and(|meta| meta.is_file())
    }
}

pub(crate) fn documents(reader: &Reader, data: &Path, folder: &str) -> Result<Vec<String>> {
    let listing = listing::read(data)?;
    let lib = &listing.library;
    let mut parts = Path::new(folder).components();
    if !matches!(parts.next(), Some(Component::Normal(_))) || parts.next().is_some() {
        return Err(invalid("invalid folder").into());
    }
    directory(&lib.root)?;
    let path = lib.root.join(folder);
    directory(&path)?;
    let mut presence = Presence::new(lib);
    let mut names = BTreeSet::new();
    let mut files = BTreeMap::new();
    for id in listing.by_folder.get(Path::new(folder)).into_iter().flatten() {
        let entry = &lib.entries[id];
        if presence.has(&entry.relative) {
            let name = entry.relative.file_name().and_then(|n| n.to_str()).expect("validated Markdown path");
            names.insert(name.to_owned());
            files.insert(id.clone(), name.to_owned());
        }
    }
    if names.is_empty() {
        return Ok(Vec::new());
    }
    let mut ordered = Vec::new();
    for (agent, session) in reader.session_keys_by_activity()? {
        if let Some(name) = files.get(&super::key(&agent.0, &session))
            && let Some(name) = names.take(name)
        {
            ordered.push(name);
        }
    }
    // A retained document can outlive its indexed session. Keep it readable after known sessions.
    ordered.extend(names);
    Ok(ordered)
}

fn document(data: &Path, relative: &str) -> Result<std::path::PathBuf> {
    let listing = listing::verified(data)?;
    let lib = &listing.library;
    let path = Path::new(relative);
    let registered = path
        .parent()
        .and_then(|folder| listing.by_folder.get(folder))
        .is_some_and(|ids| ids.iter().any(|id| lib.entries[id].relative == path));
    if !registered {
        return Err(invalid("conversation unavailable").into());
    }
    file(&lib.root, path, false).map_err(Into::into)
}

pub(crate) fn body(data: &Path, relative: &str) -> Result<String> {
    Ok(fs::read_to_string(document(data, relative)?)?)
}

pub fn launch_document(data: &Path, relative: &str, reveal: bool) -> Result<()> {
    use crate::open::{Action, Os, displayed_by_default_app, launch, run};
    let path = document(data, relative)?;
    if !path.is_file() || (!reveal && !displayed_by_default_app(&path)?) {
        return Err(invalid("file unavailable").into());
    }
    run(&launch(&path, if reveal { Action::Reveal } else { Action::Open }, Os::current()))
        .map_err(std::io::Error::other)?;
    Ok(())
}

#[cfg(test)]
mod project_tests;
#[cfg(test)]
mod tests;
