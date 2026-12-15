//! The task file format and the checks that each annotation holds in the snapshot.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use catch_domain::Sender;
use catch_store::Reader;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::README;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TaskSet {
    pub home: Vec<Copy>,
    /// The downloaded sessions the home holds, relative to the task file: the repository lists
    /// them rather than holding them (README).
    pub corpus: Option<PathBuf>,
    pub tasks: Vec<Task>,
}

/// A corpus's list; only its sessions matter here.
#[derive(Deserialize)]
struct Corpus {
    sessions: Vec<Listed>,
}

#[derive(Deserialize)]
struct Listed {
    agent: String,
}

/// Files or a directory copied into the snapshot's home, `from` relative to the task file.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Copy {
    pub from: PathBuf,
    pub to: PathBuf,
    #[serde(default)]
    pub replace: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Task {
    pub id: String,
    pub split: Split,
    pub kind: Kind,
    pub language: Language,
    pub question: String,
    pub queries: Vec<String>,
    pub evidence: Vec<Vec<Evidence>>,
    pub answer: String,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Split {
    Dev,
    Holdout,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Exact,
    Fuzzy,
    Decision,
    CrossSession,
    Artifact,
    Cut,
    NoAnswer,
}

#[derive(Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Language {
    Zh,
    En,
    Mixed,
}

/// The name a split, kind or language has in the task file.
pub fn name(value: &impl Serialize) -> String {
    serde_json::to_value(value).expect("a name serializes").as_str().expect("a name is a string").to_owned()
}

/// One record that supports a fact of the answer.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Evidence {
    pub agent: String,
    pub session: String,
    #[serde(rename = "in")]
    pub place: Place,
    pub quote: String,
    /// The file a `file` record names, from the home.
    pub path: Option<String>,
}

#[derive(Deserialize, Clone, Copy, PartialEq, Eq, Debug)]
#[serde(rename_all = "snake_case")]
pub enum Place {
    Prompt,
    Reply,
    Title,
    ToolOutput,
    File,
}

impl Place {
    /// The archive strips what tools returned (docs/transcript-archive-contract.md), so Catch
    /// cannot show it once the agent's own file is gone.
    pub fn kept(self) -> bool {
        self != Self::ToolOutput
    }
}

/// Fails unless the snapshot read exactly the session files `list` names: the home was laid out
/// from this list, completely, where each agent keeps its files. Files, not conversations: a
/// sub-agent's file joins its parent's conversation.
pub fn check_corpus(reader: &Reader, list: &Path) {
    let text = std::fs::read_to_string(list).unwrap_or_else(|err| panic!("{}: {err}", list.display()));
    let corpus: Corpus =
        serde_json::from_str(&text).unwrap_or_else(|err| panic!("{}: {err}", list.display()));
    let mut listed: BTreeMap<String, u32> = BTreeMap::new();
    for session in &corpus.sessions {
        *listed.entry(session.agent.clone()).or_default() += 1;
    }
    let read: BTreeMap<String, u32> = reader
        .source_counts()
        .expect("source counts read")
        .into_iter()
        .map(|counts| (counts.agent.0, counts.files))
        .collect();
    assert_eq!(read, listed, "session files read and listed, per agent: lay the corpus out again ({README})");
}

/// Fails when a task is malformed or its evidence is not where it says.
pub fn check_task(reader: &Reader, home: &Path, task: &Task) {
    let id = &task.id;
    assert!(
        !task.question.trim().is_empty() && !task.answer.trim().is_empty(),
        "{id}: question and answer ({README})"
    );
    assert!((1..=3).contains(&task.queries.len()), "{id}: one to three queries ({README})");
    assert_eq!(
        task.evidence.is_empty(),
        task.kind == Kind::NoAnswer,
        "{id}: only no_answer has no evidence ({README})"
    );
    for evidence in task.evidence.iter().flatten() {
        check_evidence(reader, home, id, evidence);
    }
}

/// Fails unless the conversation `evidence` names holds its quote where it says.
pub fn check_evidence(reader: &Reader, home: &Path, id: &str, evidence: &Evidence) {
    let session = reader.session(&evidence.agent, &evidence.session).expect("session read");
    let session =
        session.unwrap_or_else(|| panic!("{id}: no conversation {}/{}", evidence.agent, evidence.session));
    let messages = reader.recent_turns(&evidence.agent, &evidence.session, u32::MAX).expect("messages read");
    let said_by =
        |sender: Sender| messages.iter().any(|m| m.sender == sender && m.text.contains(&evidence.quote));
    let found = match evidence.place {
        Place::Prompt => said_by(Sender::User),
        Place::Reply => said_by(Sender::Agent),
        Place::Title => session.source_title.is_some_and(|title| title.contains(&evidence.quote)),
        Place::ToolOutput => only_returned_by_a_tool(reader, evidence),
        Place::File => written_file_holds(reader, home, evidence),
    };
    assert!(
        found,
        "{id}: {:?} of {} does not hold {:?} ({README})",
        evidence.place, evidence.session, evidence.quote
    );
}

/// The quote is in what a tool returned, in the agent's own files, and in nothing the archive keeps
/// of the conversation: `tool_output` evidence counts as not retained, so text the archive keeps
/// elsewhere, such as a command's arguments or a written file's path, is annotated where it is.
fn only_returned_by_a_tool(reader: &Reader, evidence: &Evidence) -> bool {
    let files = reader.session_files(&evidence.agent, &evidence.session).expect("session files read");
    let quote = evidence.quote.as_str();
    let returned = files.iter().any(|file| {
        let text = std::fs::read_to_string(&file.path).unwrap_or_default();
        text.lines().filter_map(record).any(|record| text_holds(&record, quote, false))
    });
    let kept = files.iter().any(|file| {
        let archived = reader.records(file.id, file.version, 0).expect("archived records read");
        archived.iter().filter_map(|(_, text)| record(text)).any(|record| text_holds(&record, quote, true))
    });
    returned && !kept
}

fn record(line: &str) -> Option<Value> {
    serde_json::from_str(line).ok()
}

/// Fields that hold what a tool returned: Claude Code's `toolUseResult`, and the output of a
/// command on Codex's exec events and items.
const OUTPUT_FIELDS: &[&str] =
    &["toolUseResult", "aggregated_output", "formatted_output", "stdout", "stderr"];

/// Whether a string in `value` contains `quote`: any string when `in_output`, otherwise only one
/// within what a tool returned. Claude Code returns results in `tool_result` content blocks and
/// `toolUseResult`; Codex in `*_call_output` items and its exec output fields.
fn text_holds(value: &Value, quote: &str, in_output: bool) -> bool {
    match value {
        Value::String(text) => in_output && text.contains(quote),
        Value::Array(items) => items.iter().any(|item| text_holds(item, quote, in_output)),
        Value::Object(fields) => {
            let kind = fields.get("type").and_then(Value::as_str).unwrap_or_default();
            let result = in_output || kind == "tool_result" || kind.ends_with("_call_output");
            fields
                .iter()
                .any(|(key, field)| text_holds(field, quote, result || OUTPUT_FIELDS.contains(&key.as_str())))
        }
        _ => false,
    }
}

fn written_file_holds(reader: &Reader, home: &Path, evidence: &Evidence) -> bool {
    let Some(path) = &evidence.path else { return false };
    // Agent files record the path as the home `replace` wrote it, then the rest with `/`.
    let recorded = format!("{}/{path}", home.to_string_lossy());
    let written = reader.files_written_in(&evidence.agent, &evidence.session).expect("written files read");
    written.contains(&recorded)
        && std::fs::read_to_string(home.join(path)).is_ok_and(|text| text.contains(&evidence.quote))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::text_holds;

    #[test]
    fn a_command_is_not_what_its_tool_returned() {
        let codex_call = json!({"type": "response_item", "payload": {"type": "custom_tool_call",
            "input": "text(await tools.exec_command({ cmd: \"npm test\" }));"}});
        let codex_output = json!({"type": "response_item", "payload": {"type": "custom_tool_call_output",
            "output": [{"type": "input_text", "text": "# pass 44\n"}]}});
        let codex_item = json!({"type": "event_msg", "payload": {"type": "item_completed",
            "item": {"command": ["bash", "-lc", "npm test"], "aggregated_output": "# pass 44\n"}}});
        let claude_call = json!({"type": "assistant", "message": {"content": [
            {"type": "tool_use", "name": "Bash", "input": {"command": "npm test"}}]}});
        let claude_result = json!({"type": "user",
            "message": {"content": [{"type": "tool_result", "content": "# pass 44"}]},
            "toolUseResult": {"stdout": "# pass 44"}});
        for call in [&codex_call, &codex_item, &claude_call] {
            assert!(!text_holds(call, "npm test", false), "{call}");
            assert!(text_holds(call, "npm test", true), "{call}");
        }
        for result in [&codex_output, &codex_item, &claude_result] {
            assert!(text_holds(result, "# pass 44", false), "{result}");
        }
    }
}
