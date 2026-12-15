//! The development server's fixture envelope: conversations, the turns Catch ran in them and
//! whether the user already entered Catch. Its times are moved so the latest timestamp is a minute
//! before the store opens: what is today, recent or 要处理 then holds whenever the server starts.
//!
//! Instead of parsed conversations, a fixture can name recorded agent files (`agent_home`): they
//! are copied into a home of the server's own, which the registry's adapters read and sync as on
//! the user's machine. Their times are as the agents wrote them; only the turns Catch ran move.

mod generated;
mod paths;
mod temporary;

pub use generated::Generated;
pub use paths::destination;
pub use temporary::{TemporaryImage, directories as temporary_directories};

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use catch_domain::Millis;
use catch_fixture::{Conversation, Run};
use catch_store::{StoreError, Writer};
use serde::Deserialize;

/// How long before the store opens the fixture's latest timestamp lands.
const LATEST_AGO: Millis = 60_000;

#[derive(Clone, Deserialize)]
pub struct Fixture {
    #[serde(skip)]
    pub cli_maintenance: bool,
    #[serde(skip)]
    pub markdown_library: bool,
    /// The home the parsed conversations name; an agent home is the server's own.
    #[serde(default)]
    pub home: String,
    #[serde(default)]
    pub conversations: Vec<Conversation>,
    /// Recorded agent files to read, each copied to its place under the home.
    #[serde(default)]
    pub agent_home: Vec<Copy>,
    /// Directories made under the home, such as the working directory a live chat reopens in.
    #[serde(default)]
    pub directories: Vec<PathBuf>,
    /// Text files written into the home, too large for the repository to hold.
    #[serde(default)]
    pub generated: Vec<Generated>,
    /// Images in the temporary directories agents give their sessions.
    #[serde(default)]
    pub temporary_images: Vec<TemporaryImage>,
    #[serde(default)]
    pub runs: Vec<Run>,
    #[serde(default)]
    pub first_run_done: bool,
    #[serde(default)]
    pub script_documents: Option<String>,
    /// What the user set in Catch, such as a project's color, made with the edits the UI sends
    /// once the first sync finished; `{home}` in a string stands for the home.
    #[serde(default)]
    pub edits: Vec<Edit>,
    /// The protected macOS folders the user let Catch into, as a project in the Downloads needs.
    #[serde(default)]
    pub folders_allowed: Vec<catch_domain::ProtectedFolder>,
    /// Generated files share the injected clock even when there are no dated input records.
    #[serde(skip)]
    pub document_at: Option<Millis>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Edit {
    pub method: String,
    #[serde(default)]
    pub args: serde_json::Value,
}

/// A recorded file or directory, `from` relative to the fixture file, copied to `to` under the home.
/// Each text `replace` names is written as its value instead, `{home}` standing for the home: the
/// recorded paths of a conversation Catch reopens must exist on this machine. `modified`, an
/// RFC 3339 time, is when each copied file last changed, as files a conversation's command wrote
/// say they changed while it ran.
#[derive(Clone, Deserialize)]
pub struct Copy {
    pub from: PathBuf,
    pub to: PathBuf,
    #[serde(default)]
    pub replace: BTreeMap<String, String>,
    #[serde(default, deserialize_with = "modified_at")]
    pub modified: Option<std::time::SystemTime>,
}

/// An RFC 3339 time, such as `2026-11-17T15:20:00+08:00`, as a file's modification time.
fn modified_at<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<std::time::SystemTime>, D::Error> {
    let Some(text) = Option::<String>::deserialize(deserializer)? else { return Ok(None) };
    let millis = crate::moment(&text).map_err(serde::de::Error::custom)?;
    let millis = u64::try_from(millis).map_err(serde::de::Error::custom)?;
    Ok(Some(std::time::UNIX_EPOCH + std::time::Duration::from_millis(millis)))
}

impl Fixture {
    /// The fixture at `path`, with its recorded files found from there.
    pub fn read(path: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        Self::read_in(path, &paths::root())
    }

    fn read_in(path: &Path, fixtures: &Path) -> Result<Self, Box<dyn std::error::Error>> {
        let fixtures = fixtures.canonicalize()?;
        let mut fixture: Self = serde_json::from_str(&std::fs::read_to_string(path)?)?;
        let dir = path.parent().unwrap_or(Path::new("."));
        for copy in &mut fixture.agent_home {
            if copy.from.is_absolute() {
                return Err("fixture source must be relative to its manifest".into());
            }
            paths::destination(&copy.to)?;
            copy.from = paths::source(&dir.join(&copy.from), &fixtures)?;
        }
        if !fixture.agent_home.is_empty() && !fixture.conversations.is_empty() {
            return Err("a fixture holds parsed conversations or an agent home, not both".into());
        }
        for directory in &fixture.directories {
            paths::destination(directory)?;
        }
        for image in &mut fixture.temporary_images {
            paths::destination(&image.cwd)?;
            paths::destination(&image.name)?;
            image.from = paths::source(&dir.join(&image.from), &fixtures)?;
        }
        generated::check(&fixture.generated)?;
        Ok(fixture)
    }

    /// Whether the adapters read recorded agent files rather than the store holding parsed ones.
    pub fn reads_agent_files(&self) -> bool {
        !self.agent_home.is_empty()
    }

    /// Copies the recorded agent files into `home`, a new directory, and makes its directories; the
    /// temporary images go into `scratchpads`, each session's directory.
    pub fn make_home(&self, home: &Path, scratchpads: &[(String, PathBuf)]) -> std::io::Result<()> {
        self.make_home_in(home, &paths::root(), scratchpads)?;
        temporary::write(&self.temporary_images, scratchpads)
    }

    fn make_home_in(
        &self,
        home: &Path,
        fixtures: &Path,
        scratchpads: &[(String, PathBuf)],
    ) -> std::io::Result<()> {
        let fixtures = fixtures.canonicalize()?;
        for copy in &self.agent_home {
            paths::destination(&copy.to)?;
            paths::source(&copy.from, &fixtures)?;
        }
        for directory in &self.directories {
            paths::destination(directory)?;
        }
        std::fs::create_dir(home)?;
        // Recorded files are JSON lines, so a path goes in as a JSON string's text would.
        let written = |path: &Path| {
            let text = serde_json::to_string(&path.to_string_lossy()).unwrap_or_default();
            text.trim_matches('"').to_owned()
        };
        let mut places = vec![("{home}".to_owned(), written(home))];
        places.extend(
            scratchpads.iter().map(|(session, dir)| (format!("{{scratchpad:{session}}}"), written(dir))),
        );
        for copy in &self.agent_home {
            let replace = copy
                .replace
                .iter()
                .map(|(from, to)| {
                    let to = places.iter().fold(to.clone(), |to, (place, path)| to.replace(place, path));
                    if to.contains("{scratchpad:") {
                        return Err(std::io::Error::new(
                            std::io::ErrorKind::InvalidInput,
                            format!("{to}: no temporary image names that session"),
                        ));
                    }
                    Ok((from.as_str(), to))
                })
                .collect::<std::io::Result<Vec<_>>>()?;
            copy_all(&copy.from, &home.join(&copy.to), &replace, &fixtures, copy.modified)?;
        }
        for directory in &self.directories {
            std::fs::create_dir_all(home.join(directory))?;
        }
        generated::write(home, &self.generated)
    }

    /// The fixture with every time moved so its latest timestamp is [`LATEST_AGO`] before `now`.
    pub fn rebased(&self, now: Millis) -> Self {
        let mut fixture = self.clone();
        fixture.document_at = Some(now - LATEST_AGO);
        let Some(latest) = fixture.latest() else {
            return fixture;
        };
        let by = now - LATEST_AGO - latest;
        fixture.conversations.iter_mut().for_each(|conversation| conversation.shift(by));
        fixture.runs.iter_mut().for_each(|run| run.shift(by));
        fixture
    }

    fn latest(&self) -> Option<Millis> {
        self.conversations
            .iter()
            .filter_map(Conversation::latest)
            .chain(self.runs.iter().map(Run::latest))
            .max()
    }
}

fn copy_all(
    from: &Path,
    to: &Path,
    replace: &[(&str, String)],
    fixtures: &Path,
    modified: Option<std::time::SystemTime>,
) -> std::io::Result<()> {
    let kind = std::fs::symlink_metadata(from)?.file_type();
    if kind.is_symlink() || (!kind.is_file() && !kind.is_dir()) {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "fixture sources must be regular files or directories",
        ));
    }
    paths::source(from, fixtures)?;
    if kind.is_dir() {
        std::fs::create_dir_all(to)?;
        for entry in std::fs::read_dir(from)? {
            let entry = entry?;
            copy_all(&entry.path(), &to.join(entry.file_name()), replace, fixtures, modified)?;
        }
        return Ok(());
    }
    if let Some(parent) = to.parent() {
        std::fs::create_dir_all(parent)?;
    }
    if replace.is_empty() {
        std::fs::copy(from, to)?;
    } else {
        let text = std::fs::read_to_string(from)?;
        let text = replace.iter().fold(text, |text, (recorded, here)| text.replace(recorded, here));
        std::fs::write(to, text)?;
    }
    match modified {
        Some(at) => std::fs::File::options().write(true).open(to)?.set_modified(at),
        None => Ok(()),
    }
}

pub fn load(data_dir: &Path, fixture: &Fixture, home: &Path) -> Result<(), StoreError> {
    let mut writer = Writer::open(data_dir)?;
    for folder in &fixture.folders_allowed {
        writer.request_folder(&folder.path(home).to_string_lossy(), 0)?;
    }
    catch_fixture::load(&mut writer, &fixture.home, &fixture.conversations)?;
    if let Some(agent) = &fixture.script_documents {
        script_documents(
            data_dir,
            &mut writer,
            agent,
            fixture.document_at.or_else(|| fixture.latest()).unwrap_or(0),
        )?;
    }
    catch_fixture::load_runs(&mut writer, &fixture.runs)?;
    if fixture.first_run_done {
        writer.finish_first_run(0)?;
    }
    Ok(())
}

/// Real binary files with only a prompt and a trailing timestamp in their conversation.
fn script_documents(data_dir: &Path, writer: &mut Writer, agent: &str, at: Millis) -> Result<(), StoreError> {
    use std::fs::{File, FileTimes};
    use std::time::{Duration, UNIX_EPOCH};
    let work = data_dir.join("script-output");
    std::fs::create_dir_all(work.join(".git"))?;
    let samples = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/document-preview");
    for extension in ["pdf", "docx", "xlsx", "pptx"] {
        let path = work.join(format!("script-report.{extension}"));
        std::fs::copy(samples.join(format!("sample.{extension}")), &path)?;
        File::options()
            .write(true)
            .open(&path)?
            .set_times(FileTimes::new().set_modified(UNIX_EPOCH + Duration::from_millis(at.max(0) as u64)))?;
    }
    let conversations: Vec<Conversation> = serde_json::from_value(serde_json::json!([{
        "agent": agent, "session_id": "script-documents", "records": [
            {"cwd": work, "at": at - 60_000, "events": [{"kind": "prompt", "text": "Generate the quarterly reports with a script"}]},
            {"at": at, "events": []}
        ]
    }])).map_err(|e| StoreError::Corrupt(e.to_string()))?;
    catch_fixture::load(writer, "", &conversations)
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn generated_documents_follow_the_injected_fixture_clock() {
        use std::time::UNIX_EPOCH;
        for conversations in [
            json!([]),
            json!([{
                "agent": "codex", "session_id": "old", "records": [{ "at": 1_000, "events": [] }]
            }]),
        ] {
            let fixture: Fixture = serde_json::from_value(json!({
                "home": "/h", "conversations": conversations, "script_documents": "codex"
            }))
            .unwrap();
            let now = 10_000_000;
            let moved = fixture.rebased(now);
            let dir = tempfile::tempdir().unwrap();
            load(dir.path(), &moved, Path::new("/fixture")).unwrap();
            let reader = catch_store::Reader::open(dir.path()).unwrap();
            let session = reader
                .document_sessions()
                .unwrap()
                .into_iter()
                .find(|s| s.session_id == "script-documents")
                .unwrap();
            assert_eq!(session.last, now - LATEST_AGO);
            for ext in ["pdf", "docx", "xlsx", "pptx"] {
                let meta =
                    std::fs::metadata(dir.path().join(format!("script-output/script-report.{ext}"))).unwrap();
                assert_eq!(
                    meta.modified().unwrap().duration_since(UNIX_EPOCH).unwrap().as_millis(),
                    session.last as u128
                );
            }
        }
    }

    #[test]
    fn the_latest_record_lands_a_minute_before_now_and_runs_move_with_it() {
        let fixture: Fixture = serde_json::from_value(json!({
            "home": "/h",
            "conversations": [
                { "agent": "a", "session_id": "old", "records": [{ "at": 1_000, "events": [] }] },
                { "agent": "a", "session_id": "new", "records": [{ "at": 5_000, "events": [] }, { "events": [] }] },
            ],
            "runs": [{ "agent": "a", "session_id": "new", "started_at": 4_000, "ended_at": 5_000,
                       "end": { "kind": "completed" } }],
        }))
        .unwrap();
        let now = 10_000_000;
        let moved = fixture.rebased(now);
        let latest: Vec<_> = moved.conversations.iter().map(Conversation::latest).collect();
        assert_eq!(latest, [Some(now - LATEST_AGO - 4_000), Some(now - LATEST_AGO)]);
        assert_eq!(fixture.conversations[0].latest(), Some(1_000), "the fixture itself stays as written");
        let dir = tempfile::tempdir().unwrap();
        load(dir.path(), &moved, Path::new("/fixture")).unwrap();
        let reader = catch_store::Reader::open(dir.path()).unwrap();
        let runs = reader.chat_runs().unwrap();
        assert_eq!(runs[0].started_at, now - LATEST_AGO - 1_000);
        assert_eq!(runs[0].ended_at, Some(now - LATEST_AGO));
    }

    #[test]
    fn later_runs_anchor_the_rebase_even_without_dated_records() {
        for records in [json!([{ "at": 5_000, "events": [] }]), json!([{ "events": [] }])] {
            for ended_at in [Some(185_000), None] {
                let fixture: Fixture = serde_json::from_value(json!({
                    "home": "/h",
                    "conversations": [{ "agent": "a", "session_id": "new", "records": records }],
                    "runs": [{ "agent": "a", "session_id": "new", "started_at": 125_000,
                               "ended_at": ended_at,
                               "end": ended_at.map(|_| json!({ "kind": "completed" })) }],
                }))
                .unwrap();
                let now = 10_000_000;
                let by = now - LATEST_AGO - ended_at.unwrap_or(125_000);
                let moved = fixture.rebased(now);
                let dir = tempfile::tempdir().unwrap();
                load(dir.path(), &moved, Path::new("/fixture")).unwrap();
                let reader = catch_store::Reader::open(dir.path()).unwrap();
                let runs = reader.chat_runs().unwrap();
                assert_eq!(runs[0].started_at, 125_000 + by);
                assert_eq!(runs[0].ended_at, ended_at.map(|at| at + by));
                assert_eq!(
                    moved.conversations[0].latest(),
                    fixture.conversations[0].latest().map(|at| at + by)
                );
            }
        }
    }

    #[test]
    fn a_copied_file_says_when_it_changed() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("report.pdf"), "%PDF").unwrap();
        let path = dir.path().join("fixture.json");
        let fixture = json!({ "agent_home": [{ "from": "report.pdf", "to": "work/report.pdf",
                                               "modified": "2026-11-17T15:20:00+08:00" }] });
        std::fs::write(&path, fixture.to_string()).unwrap();
        let home = dir.path().join("home");
        Fixture::read_in(&path, dir.path()).unwrap().make_home_in(&home, dir.path(), &[]).unwrap();
        let modified = std::fs::metadata(home.join("work/report.pdf")).unwrap().modified().unwrap();
        assert_eq!(modified.duration_since(std::time::UNIX_EPOCH).unwrap().as_millis(), 1_794_900_000_000);
    }

    #[test]
    fn a_home_written_into_recorded_json_stays_valid_json() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("record.jsonl"), "{\"cwd\":\"/recorded/demo\"}\n").unwrap();
        let path = dir.path().join("fixture.json");
        let fixture = json!({
            "agent_home": [{ "from": "record.jsonl", "to": "record.jsonl",
                             "replace": { "/recorded/demo": "{home}/demo" } }],
            "directories": ["demo"],
        });
        std::fs::write(&path, fixture.to_string()).unwrap();
        // A home whose path a JSON string has to escape: on Windows its separators are backslashes;
        // elsewhere its name holds a quote and a backslash.
        let home = dir.path().join(if cfg!(windows) { "home" } else { "a \"quoted\" \\ home" });
        Fixture::read_in(&path, dir.path()).unwrap().make_home_in(&home, dir.path(), &[]).unwrap();
        let copied: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(home.join("record.jsonl")).unwrap()).unwrap();
        let cwd = copied["cwd"].as_str().unwrap();
        assert_eq!(cwd, format!("{}/demo", home.display()));
        assert!(Path::new(cwd).is_dir(), "the directory the record names is made");
    }

    #[test]
    fn recorded_files_are_found_from_the_fixture_and_copied_into_the_home() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("recorded/projects/demo")).unwrap();
        std::fs::write(dir.path().join("recorded/projects/demo/a.jsonl"), "{}\n").unwrap();
        let path = dir.path().join("fixture.json");
        let home = json!({ "agent_home": [{ "from": "recorded/projects", "to": ".claude/projects" }] });
        std::fs::write(&path, home.to_string()).unwrap();
        let fixture = Fixture::read_in(&path, dir.path()).unwrap();
        assert!(fixture.reads_agent_files());
        fixture.make_home_in(&dir.path().join("home"), dir.path(), &[]).unwrap();
        let copied = std::fs::read_to_string(dir.path().join("home/.claude/projects/demo/a.jsonl")).unwrap();
        assert_eq!(copied, "{}\n");

        let both = json!({
            "conversations": [{ "agent": "a", "session_id": "s", "records": [] }],
            "agent_home": [{ "from": "recorded", "to": ".claude" }],
        });
        std::fs::write(&path, both.to_string()).unwrap();
        let refused = Fixture::read_in(&path, dir.path()).err().unwrap().to_string();
        assert!(refused.contains("not both"), "{refused}");
    }
}

#[cfg(test)]
mod boundary_tests;
