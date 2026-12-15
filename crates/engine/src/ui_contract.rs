//! What the commands the UI calls answer, held to one scenario: this test loads
//! `fixtures/ui-contract/scenario.json` into a real store, applies each step's actions and records
//! the answers, in the types the IPC sends, in `snapshot.json`, so a change to what the UI is told
//! shows in review. The UI's component tests state such answers themselves (ADR-0013). Regenerate
//! after a deliberate change with
//! `UPDATE_UI_CONTRACT=1 cargo test -p catch-engine -p catch-chat ui_contract`.

use std::path::{Path, PathBuf};

use catch_domain::{ChatRunEnd, ChatSnapshot, CommonPrompt, HostEnv, Millis, ProjectChange};
use catch_fixture::Conversation;
use catch_store::Writer;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::Engine;
use crate::search::Search;
use catch_query::attention::attention_at;

mod directory_inclusion;

#[derive(Deserialize)]
struct Scenario {
    home: String,
    conversations: Vec<Conversation>,
    /// The open connections, through every step.
    #[serde(default)]
    live: Vec<ChatSnapshot>,
    searches: Vec<String>,
    project_read: String,
    agent_read: String,
    exclude_dir: String,
    activity: ActivityRead,
    steps: Vec<Step>,
}

/// The spans the home chart and the projects page's timeline ask about.
#[derive(Deserialize)]
struct ActivityRead {
    since: Millis,
    starts: Vec<Millis>,
    end: Millis,
}

#[derive(Deserialize)]
struct Step {
    name: String,
    /// When the step's reads happen.
    now: Millis,
    #[serde(default)]
    actions: Vec<Action>,
}

/// What the user does, or what Catch's writer records of a turn it ran, between two reads.
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
enum Action {
    /// Catch ran a turn: its start and, once it ended, how.
    Run {
        agent: String,
        session_id: String,
        started_at: Millis,
        ended_at: Option<Millis>,
        end: Option<End>,
    },
    View {
        agent: String,
        session_id: String,
        at: Millis,
    },
    Ignore {
        agent: String,
        session_id: String,
        at: Millis,
    },
    Change {
        project: String,
        changes: Vec<ProjectChange>,
    },
    Merge {
        project: String,
        into: String,
    },
    Unmerge {
        project: String,
    },
    Place {
        agent: String,
        session_id: String,
        project: Option<String>,
    },
    Exclude {
        dir: String,
    },
    /// Puts the sentence of the prompt the user sent as `text` in 常用, or takes it out.
    Common {
        text: String,
        common: bool,
    },
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
enum End {
    Completed,
    Failed { reason: Option<catch_domain::ChatIssue> },
    Stopped,
    Lost { reason: String },
    Quit,
}

impl From<End> for ChatRunEnd {
    fn from(end: End) -> Self {
        match end {
            End::Completed => Self::Completed,
            End::Failed { reason } => Self::Failed { reason },
            End::Stopped => Self::Stopped,
            End::Lost { reason } => {
                Self::Lost { reason: catch_domain::ChatFailure::Diagnostic { message: reason } }
            }
            End::Quit => Self::Quit,
        }
    }
}

fn contract_dir() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/ui-contract")
}

fn apply(engine: &mut Engine, action: Action) -> Option<Value> {
    match action {
        Action::Run { agent, session_id, started_at, ended_at, end } => {
            engine.store.start_chat_run(&agent, &session_id, started_at).unwrap();
            if let (Some(at), Some(end)) = (ended_at, end) {
                engine.store.end_chat_run(&agent, &session_id, at, &end.into()).unwrap();
            }
        }
        Action::View { agent, session_id, at } => engine.store.view_chat(&agent, &session_id, at).unwrap(),
        Action::Ignore { agent, session_id, at } => {
            engine.store.ignore_chat(&agent, &session_id, at).unwrap();
        }
        Action::Change { project, changes } => {
            engine.edit(|edit| edit.change_project(&project, changes)).unwrap();
        }
        Action::Merge { project, into } => engine.edit(|edit| edit.merge_project(&project, &into)).unwrap(),
        Action::Unmerge { project } => engine.edit(|edit| edit.unmerge_project(&project)).unwrap(),
        Action::Place { agent, session_id, project } => {
            engine.edit(|edit| edit.assign_session(&agent, &session_id, project.as_deref())).unwrap();
        }
        Action::Exclude { dir } => {
            return Some(json!(engine.edit(|edit| edit.exclude_dir(Path::new(&dir))).unwrap()));
        }
        Action::Common { text, common } => {
            let listed = crate::prompts::my_prompts(engine.reader()).unwrap();
            let sentence = listed
                .prompts
                .iter()
                .find(|prompt| prompt.text == text)
                .map(|prompt| prompt.sentence.clone())
                .or_else(|| {
                    listed.common.iter().find_map(|entry| match entry {
                        CommonPrompt::Repeated { sentence, text: said, .. } if *said == text => {
                            Some(sentence.clone())
                        }
                        _ => None,
                    })
                })
                .unwrap_or_else(|| panic!("no prompt said {text:?}"));
            engine.edit(|edit| edit.set_prompt_common(&sentence, common)).unwrap();
        }
    }
    None
}

/// What the UI reads at `now`, keyed by the `Api` method that reads it.
fn reads(engine: &Engine, scenario: &Scenario, host: &HostEnv, now: Millis) -> Value {
    let reader = engine.reader();
    let instructions = crate::test_support::INSTRUCTION_FILES;
    let search = Search::new(instructions.to_vec());
    let searches: serde_json::Map<String, Value> = scenario
        .searches
        .iter()
        .map(|query| (query.clone(), json!(search.find(reader, host, query).unwrap())))
        .collect();
    let conversations: serde_json::Map<String, Value> = scenario
        .searches
        .iter()
        .map(|query| (query.clone(), json!(reader.matching_sessions(query).unwrap())))
        .collect();
    let artifact_history: serde_json::Map<String, Value> =
        crate::artifact::artifacts(reader, host, None, instructions)
            .unwrap()
            .iter()
            .map(|artifact| {
                (
                    artifact.path.clone(),
                    json!(catch_query::artifact_history::artifact_history(reader, &artifact.path).unwrap()),
                )
            })
            .collect();
    let artifact_changes: serde_json::Map<String, Value> = artifact_history
        .keys()
        .map(|path| {
            let recent = catch_query::artifact_history::recent_writes(reader, path).unwrap();
            (path.clone(), json!(crate::reads::artifact_changes::previews(&engine.adapters, recent)))
        })
        .collect();
    let activity = &scenario.activity;
    json!({
        "listProjects": reader.projects().unwrap(),
        "hiddenProjects": reader.hidden_projects().unwrap(),
        "listSessions": [
            reader.sessions(None, None, false, 2).unwrap(),
            reader.sessions(Some(&scenario.project_read), Some(&scenario.agent_read), true, 20).unwrap(),
        ],
        "projectOverview": crate::overview::project_overview(reader, host, &scenario.project_read, instructions).unwrap(),
        "projectPurposes": crate::overview::project_purposes(
            reader, host, &[scenario.project_read.clone(), scenario.exclude_dir.clone(), String::new()],
        ).unwrap(),
        "projectChanges": reader.project_changes().unwrap(),
        "placedSessions": reader.placed_by_hand(&scenario.project_read).unwrap(),
        "listArtifacts": crate::artifact::artifacts(reader, host, None, instructions).unwrap(),
        "artifactHistory": artifact_history,
        "artifactChanges": artifact_changes,
        "conversationsUnder": crate::conversations_under(reader, Path::new(&scenario.exclude_dir)).unwrap(),
        "excludedDirs": reader.excluded_dirs().unwrap(),
        "attentionList": attention_at(reader, &scenario.live, &[], now).unwrap(),
        "myPrompts": crate::prompts::my_prompts(reader).unwrap(),
        "search": searches,
        "searchConversations": conversations,
        "projectActivity": reader.project_activity(&activity.starts, activity.end).unwrap(),
        "sessionActivity": reader.activity_window(activity.since, activity.end, None).unwrap(),
    })
}

#[test]
fn ui_contract() {
    let dir = contract_dir();
    let text = std::fs::read_to_string(dir.join("scenario.json")).unwrap();
    let mut scenario: Scenario = serde_json::from_str(&text).unwrap();
    let data = tempfile::tempdir().unwrap();
    let host = HostEnv { home: PathBuf::from(&scenario.home), vars: Default::default() };
    let mut writer = Writer::open(data.path()).unwrap();
    catch_fixture::load(&mut writer, &scenario.home, &scenario.conversations).unwrap();
    let mut engine = Engine::new(writer, Vec::new(), host.clone());
    // Grouping reuses archived identities without reading fixture paths on the real machine.
    engine.sync().unwrap();

    // Everything Catch lists before the user decides anything.
    let reader = engine.reader();
    let base = json!({
        "projects": reader.projects().unwrap(),
        "sessions": reader.sessions(None, None, true, u32::MAX).unwrap().sessions,
        "artifacts": crate::artifact::artifacts(reader, &host, None, crate::test_support::INSTRUCTION_FILES).unwrap(),
        "myPrompts": crate::prompts::my_prompts(reader).unwrap(),
        "sessionSpans": reader.activity(0).unwrap(),
    });
    let mut steps = Vec::new();
    for step in std::mem::take(&mut scenario.steps) {
        let writes: Vec<_> =
            step.actions.into_iter().filter_map(|action| apply(&mut engine, action)).collect();
        steps.push(json!({
            "name": step.name,
            "reads": reads(&engine, &scenario, &host, step.now),
            "writes": writes,
        }));
    }
    drop(engine);
    data.close().unwrap();

    check_snapshot("snapshot.json", &json!({ "base": base, "steps": steps }));
}

pub(crate) fn check_snapshot(filename: &str, snapshot: &Value) {
    let path = contract_dir().join(filename);
    if std::env::var_os("UPDATE_UI_CONTRACT").is_some() {
        let mut sorted = snapshot.clone();
        sorted.sort_all_objects();
        let written = format!("{}\n", serde_json::to_string_pretty(&sorted).unwrap());
        std::fs::write(&path, written).unwrap();
        return;
    }
    let committed: Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap_or_default()).unwrap_or(Value::Null);
    assert!(
        &committed == snapshot,
        "{} no longer matches what the engine answers. If the change is meant, run \
         `UPDATE_UI_CONTRACT=1 cargo test -p catch-engine -p catch-chat ui_contract` and commit the snapshot.",
        path.display()
    );
}
