//! The external name index is append-only between source-owned rewrites. Names are resolved in
//! file order, as Codex does, rather than by wall-clock timestamps.
use std::collections::{BTreeMap, BTreeSet};
use std::io;
use std::path::PathBuf;
use std::sync::Mutex;

use catch_domain::{Cursor, SourceSessionTitle};
use catch_source::TitleDiscovery;
use serde_json::Value;

pub(crate) struct Index {
    pub(crate) files: catch_source::files::SourceFiles,
    pub path: PathBuf,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    cursor: Option<Cursor>,
    names: BTreeMap<String, String>,
    invalid_sessions: BTreeSet<String>,
    unidentified_invalid: bool,
}

impl Index {
    pub fn new(path: PathBuf) -> Self {
        Self { files: Default::default(), path, state: Mutex::default() }
    }

    pub fn read(&self) -> TitleDiscovery {
        let mut state = self.state.lock().unwrap_or_else(std::sync::PoisonError::into_inner);
        match self.files.read_appended(&self.path, state.cursor.as_ref()) {
            Ok(Some(batch)) => {
                if batch.rewritten {
                    *state = State::default();
                }
                for line in batch.lines {
                    match entry(&line) {
                        Ok(title) if !title.text.trim().is_empty() => {
                            state.invalid_sessions.remove(&title.session_id);
                            state.names.insert(title.session_id, title.text);
                        }
                        Ok(_) => {}
                        Err(Some(id)) => {
                            state.invalid_sessions.insert(id);
                        }
                        Err(None) => state.unidentified_invalid = true,
                    }
                }
                state.cursor = Some(batch.cursor);
            }
            Ok(None) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                *state = State::default();
                return TitleDiscovery::default();
            }
            Err(error) => {
                return TitleDiscovery { titles: vec![], failures: vec![(self.path.clone(), error)] };
            }
        }
        let failures = if state.unidentified_invalid || !state.invalid_sessions.is_empty() {
            vec![(
                self.path.clone(),
                io::Error::new(
                    io::ErrorKind::InvalidData,
                    "some conversation names could not be read; update Catch or retry after the source updates its title index",
                ),
            )]
        } else {
            vec![]
        };
        TitleDiscovery {
            titles: state
                .names
                .iter()
                .map(|(id, name)| SourceSessionTitle { session_id: id.clone(), text: name.clone() })
                .collect(),
            failures,
        }
    }
}

// An attributable malformed name can be superseded by a later usable name for the same
// session. Unidentified corruption remains visible until the source replaces the file.
fn entry(line: &str) -> Result<SourceSessionTitle, Option<String>> {
    let value: Value = serde_json::from_str(line).map_err(|_| None)?;
    let id = value.get("id").and_then(Value::as_str).filter(|id| !id.is_empty()).ok_or(None)?;
    let text = value.get("thread_name").and_then(Value::as_str).ok_or_else(|| Some(id.to_owned()))?;
    Ok(SourceSessionTitle { session_id: id.to_owned(), text: text.to_owned() })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn append(index: &Index, text: &str) {
        std::fs::OpenOptions::new()
            .create(true)
            .append(true)
            .open(&index.path)
            .unwrap()
            .write_all(text.as_bytes())
            .unwrap();
    }

    #[test]
    fn latest_complete_nonempty_name_wins_in_file_order_and_rewrites_reset_the_cache() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::new(dir.path().join("session_index.jsonl"));
        assert!(index.read().titles.is_empty());
        append(&index, "{\"id\":\"a\",\"thread_name\":\"first\",\"updated_at\":\"2099\"}\n");
        append(&index, "{\"id\":\"b\",\"thread_name\":\"other\"}\n");
        append(&index, "{\"id\":\"a\",\"thread_name\":\"latest\",\"updated_at\":\"2000\"}\n");
        append(&index, "{\"id\":\"a\",\"thread_name\":\"  \"}\n{\"id\":\"a\",\"thread_name\":\"partial");
        let names = index.read();
        assert!(names.failures.is_empty());
        assert_eq!(names.titles.iter().map(|t| t.text.as_str()).collect::<Vec<_>>(), ["latest", "other"]);
        append(&index, "\"}\n");
        assert_eq!(index.read().titles[0].text, "partial");
        assert_eq!(index.read().titles[0].text, "partial");
        std::fs::write(&index.path, "{\"id\":\"b\",\"thread_name\":\"replacement\"}\n").unwrap();
        assert_eq!(
            index.read().titles,
            [SourceSessionTitle { session_id: "b".into(), text: "replacement".into() }]
        );
        std::fs::remove_file(&index.path).unwrap();
        assert!(index.read().titles.is_empty());
        append(&index, "{\"id\":\"c\",\"thread_name\":\"recreated\"}\n");
        assert_eq!(index.read().titles[0].session_id, "c");
    }

    #[test]
    fn malformed_records_report_a_failure_without_hiding_readable_titles() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::new(dir.path().join("session_index.jsonl"));
        append(&index, "{\"id\":\"a\"}\n{\"id\":\"b\",\"thread_name\":\"readable\"}\n");
        let names = index.read();
        assert_eq!(names.titles[0].text, "readable");
        assert_eq!(names.failures.len(), 1);
        assert_eq!(names.failures[0].0, index.path);
        assert_eq!(index.read().failures.len(), 1);
        append(&index, "{\"id\":\"a\",\"thread_name\":\"recovered\"}\n");
        let recovered = index.read();
        assert!(recovered.failures.is_empty(), "a readable appended update restores source health");
        assert_eq!(recovered.titles[0].text, "recovered");
        append(&index, "{\"id\":\"a\"}\n");
        assert_eq!(index.read().failures.len(), 1, "new malformed metadata remains visible");
        append(&index, "{\"id\":\"a\",\"thread_name\":\"partial");
        assert_eq!(index.read().failures.len(), 1, "an incomplete tail cannot clear a failure");
        append(&index, "\"}\n");
        assert!(index.read().failures.is_empty());
        std::fs::write(&index.path, "{\"id\":\"b\",\"thread_name\":\"fixed\"}\n").unwrap();
        assert!(index.read().failures.is_empty());
    }

    #[test]
    fn recovery_is_identical_across_incremental_reads_and_restart() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::new(dir.path().join("session_index.jsonl"));
        append(&index, "{\"id\":\"a\"}\n");
        assert_eq!(index.read().failures.len(), 1);
        append(&index, "{\"id\":\"b\",\"thread_name\":\"other\"}\n");
        assert_eq!(index.read().failures.len(), 1, "an unrelated session cannot recover a missing name");
        assert_eq!(Index::new(index.path.clone()).read().failures.len(), 1);
        append(&index, "{\"id\":\"a\",\"thread_name\":\"recovered\"}\n");
        let incremental = index.read();
        let restarted = Index::new(index.path.clone()).read();
        assert!(incremental.failures.is_empty());
        assert!(restarted.failures.is_empty());
        assert_eq!(incremental.titles, restarted.titles);
    }

    #[test]
    fn unidentified_corruption_remains_visible_until_a_source_rewrite() {
        let dir = tempfile::tempdir().unwrap();
        let index = Index::new(dir.path().join("session_index.jsonl"));
        append(&index, "not json\n");
        assert_eq!(index.read().failures.len(), 1);
        append(&index, "{\"id\":\"a\",\"thread_name\":\"readable\"}\n");
        assert_eq!(index.read().failures.len(), 1);
        assert_eq!(Index::new(index.path.clone()).read().failures.len(), 1);
        std::fs::write(&index.path, "{\"id\":\"a\",\"thread_name\":\"rewritten\"}\n").unwrap();
        assert!(index.read().failures.is_empty());
    }
}
