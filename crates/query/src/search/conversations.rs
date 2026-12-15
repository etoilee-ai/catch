use std::collections::{HashMap, HashSet};

use catch_domain::ConversationMatches;
use catch_source::SourceAdapter;
use catch_store::{Reader, StoreError};

/// Project search uses exactly the files history can open, without projecting any transcript.
pub fn conversations(
    adapters: &[SourceAdapter],
    reader: &Reader,
    query: &str,
) -> Result<Vec<ConversationMatches>, StoreError> {
    reader.with_snapshot(|reader| find(adapters, reader, query))
}

fn find(
    adapters: &[SourceAdapter],
    reader: &Reader,
    query: &str,
) -> Result<Vec<ConversationMatches>, StoreError> {
    let candidates = reader.matching_sessions(query)?;
    let children: HashSet<_> = reader.matching_child_sessions(query)?.into_iter().collect();
    if children.is_empty() {
        return Ok(candidates);
    }
    let mut files = Vec::new();
    let mut branches = HashMap::new();
    for hit in &candidates {
        let session = &hit.session;
        if !children.contains(&(session.agent.clone(), session.session_id.clone())) {
            continue;
        }
        if let Some(adapter) = adapters.iter().find(|adapter| adapter.id == session.agent) {
            let scope = crate::history::search_scope(reader, adapter, &session.session_id)?;
            files.extend(scope.files);
            branches.extend(scope.branches);
        } else {
            files.extend(
                reader
                    .session_files(session.agent.as_str(), &session.session_id)?
                    .into_iter()
                    .map(|file| file.id),
            );
        }
    }
    let mut verified: HashMap<_, _> = reader
        .matching_prompt_sessions_in_files(query, &files)?
        .into_iter()
        .map(|hit| ((hit.session.agent.clone(), hit.session.session_id.clone()), hit))
        .collect();
    let mut found: Vec<_> = candidates
        .into_iter()
        .filter_map(|mut hit| {
            let key = (hit.session.agent.clone(), hit.session.session_id.clone());
            if !children.contains(&key) {
                return Some(hit);
            }
            let title = !hit.title_highlights.is_empty();
            if let Some(mut reachable) = verified.remove(&key) {
                reachable.title_highlights = hit.title_highlights;
                Some(reachable)
            } else if title {
                hit.matches = 0;
                hit.source = None;
                hit.preview = None;
                Some(hit)
            } else {
                None
            }
        })
        .collect();
    for hit in &mut found {
        if let Some(source) = &mut hit.source
            && let Some((file, _)) = source.record_id.split_once('/')
        {
            source.branch = branches.get(file).cloned();
        }
    }
    Ok(found)
}
