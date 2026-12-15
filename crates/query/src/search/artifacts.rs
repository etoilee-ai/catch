use std::collections::HashSet;
use std::path::Path;

use super::Search;
use crate::artifact::Classifier;
use catch_domain::{ArtifactBody, ArtifactHit, HostEnv};
use catch_store::{NameQuery, Reader, StoreError};

impl Search {
    /// The library filters and counts all matching artifacts, including body-only matches.
    pub fn all_artifacts(
        &self,
        reader: &Reader,
        host: &HostEnv,
        query: &str,
        may_read: &impl Fn(&Path) -> bool,
    ) -> Result<Vec<ArtifactHit>, StoreError> {
        Ok(self.artifacts(reader, host, query, true, may_read, usize::MAX)?.0)
    }

    pub(super) fn artifacts(
        &self,
        reader: &Reader,
        host: &HostEnv,
        query: &str,
        bodies: bool,
        may_read: &impl Fn(&Path) -> bool,
        limit: usize,
    ) -> Result<(Vec<ArtifactHit>, u32, bool), StoreError> {
        let Some(names) = NameQuery::new(query) else { return Ok((Vec::new(), 0, false)) };
        let body_paths: HashSet<_> =
            if bodies { reader.document_body_matches(query)?.into_iter().collect() } else { HashSet::new() };
        let excluded = reader.excluded_dirs()?;
        let mut classifier = Classifier::new(reader, host, &self.instructions);
        let mut files = Vec::new();
        for file in reader.searchable_files()? {
            let path = Path::new(&file.path);
            if let Some((kind, _)) = classifier.kind(path, file.cwd.as_deref(), &file.project_id)? {
                files.push((file, kind));
            }
        }
        self.titles.retain_indexed(files.iter().map(|(file, _)| Path::new(&file.path)));
        let (mut named, mut body_only) = (Vec::new(), Vec::new());
        let mut hidden = 0u32;
        let mut truncated = false;
        for (file, kind) in files {
            if !file.hidden && truncated {
                continue;
            }
            let path = Path::new(&file.path);
            let filename = file.path.rsplit(['/', '\\']).next().unwrap_or_default();
            let matched =
                names.highlights(filename).map(|ranges| (filename.to_owned(), ranges)).or_else(|| {
                    let title = may_read(path).then(|| self.titles.read(path, file.at)).flatten()?;
                    Some((title.to_string(), names.highlights(&title)?))
                });
            if file.hidden {
                if matched.is_some() {
                    hidden = hidden.saturating_add(1);
                }
                continue;
            }
            let is_body = matched.is_none();
            if is_body
                && (!body_paths.contains(&file.path)
                    || !may_read(path)
                    || excluded.iter().any(|dir| catch_store::is_under(&file.path, dir)))
            {
                continue;
            }
            let (name, highlights) = matched.unwrap_or_else(|| (filename.to_owned(), Vec::new()));
            let hits = if is_body { &mut body_only } else { &mut named };
            if hits.len() > limit {
                continue;
            }
            let hit = ArtifactHit {
                source: file.source,
                missing: may_read(path) && !path.exists(),
                path: file.path,
                name,
                highlights,
                body: None,
                kind,
                agent: file.agent,
                session_id: file.session_id,
                project_id: file.project_id,
                written_at: file.at,
            };
            // A removed file keeps its name match but must not surface stale body text.
            if is_body && hit.missing {
                continue;
            }
            hits.push(hit);
            truncated = named.len() > limit;
        }
        truncated |= named.len() + body_only.len() > limit;
        named.truncate(limit);
        for mut hit in body_only.into_iter().take(limit.saturating_sub(named.len())) {
            if let Some((snippet, highlights)) = reader.document_body_excerpt(&hit.path, query)? {
                hit.body = Some(ArtifactBody { snippet, highlights });
                named.push(hit);
            }
        }
        Ok((named, hidden, truncated))
    }
}
