use std::io;

use catch_domain::{AgentId, Cursor, Event, FileRole, Fingerprint, HostEnv, ParsedRecord};
use catch_source::{
    DiscoveredFile, Discovery, ReadBatch, RecordStream, SourceAdapter, SourceParser, SourceReader,
};

use super::*;

struct Files(Vec<DiscoveredFile>);

impl SourceReader for Files {
    fn discover(&self) -> Discovery {
        Discovery {
            files: self.0.iter().filter(|file| file.path.is_file()).cloned().collect(),
            failures: Vec::new(),
        }
    }

    fn open(
        &self,
        file: &DiscoveredFile,
        cursor: Option<&Cursor>,
    ) -> io::Result<Option<Box<dyn RecordStream + '_>>> {
        if cursor.is_some() {
            return Ok(None);
        }
        Ok(Some(
            ReadBatch {
                records: vec![std::fs::read_to_string(&file.path)?],
                cursor: Cursor {
                    offset: 1,
                    fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
                    size: 1,
                    modified: 0,
                    compressed: false,
                },
                rewritten: false,
            }
            .into_stream(),
        ))
    }

    fn strip_version(&self) -> u32 {
        1
    }

    fn watch_roots(&self) -> Vec<PathBuf> {
        Vec::new()
    }
}

struct Records;

impl SourceParser for Records {
    fn parse_version(&self) -> u32 {
        1
    }

    fn parse(&self, record: &str) -> ParsedRecord {
        serde_json::from_str(record).expect("a fixture record")
    }
}

fn source(data: &Path, workspace: &Path, sessions: &[&str]) -> SourceAdapter {
    let mut files = Vec::new();
    for id in sessions {
        let path = data.join(format!("{id}.jsonl"));
        let record = ParsedRecord {
            session_id: Some((*id).into()),
            cwd: Some(workspace.to_string_lossy().into_owned()),
            at: Some(100),
            events: vec![Event::Prompt { text: format!("prompt from {id}") }],
            ..Default::default()
        };
        std::fs::write(&path, serde_json::to_string(&record).unwrap()).unwrap();
        files.push(DiscoveredFile {
            path,
            role: FileRole::Main,
            modified: None,
            size: None,
            archived: false,
        });
    }
    SourceAdapter {
        id: AgentId("test".into()),
        name: "Contract".into(),
        reader: Box::new(Files(files)),
        parser: Box::new(Records),
        resume: None,
        setup: crate::test_support::SETUP,
    }
}

#[test]
fn ui_contract_directory_inclusion() {
    let temp = tempfile::tempdir().unwrap();
    let home = temp.path().join("home");
    let workspace = home.join("work");
    std::fs::create_dir_all(&workspace).unwrap();
    let host = HostEnv { home, vars: Default::default() };
    let sessions = ["deleted-source", "kept-source"];
    let adapter = source(temp.path(), &workspace, &sessions);
    let writer = Writer::open(&temp.path().join("store")).unwrap();
    let mut engine = Engine::new(writer, vec![adapter], host);
    let reads = |engine: &Engine| {
        let reader = engine.reader();
        let listed = reader.sessions(None, None, true, 20).unwrap().sessions;
        json!({
            "excluded": !reader.excluded_dirs().unwrap().is_empty(),
            "sessions": listed.iter().map(|session| &session.session_id).collect::<Vec<_>>(),
        })
    };

    engine.sync().unwrap();
    let initial = reads(&engine);
    let excluded = engine.edit(|edit| edit.exclude_dir(&workspace)).unwrap();
    let after_exclude = reads(&engine);
    engine.sync().unwrap();
    assert_eq!(reads(&engine), after_exclude);
    std::fs::remove_file(temp.path().join("deleted-source.jsonl")).unwrap();
    engine.edit(|edit| edit.include_dir(&workspace)).unwrap();
    let after_include = reads(&engine);
    let available_sources: Vec<_> =
        sessions.into_iter().filter(|id| temp.path().join(format!("{id}.jsonl")).is_file()).collect();
    engine.sync().unwrap();
    let after_rescan = reads(&engine);

    drop(engine);
    temp.close().unwrap();
    check_snapshot(
        "directory-inclusion.json",
        &json!({
            "initial": initial,
            "excludedCount": excluded.deleted,
            "availableSources": available_sources,
            "afterExclude": after_exclude,
            "afterInclude": after_include,
            "afterRescan": after_rescan,
        }),
    );
}
