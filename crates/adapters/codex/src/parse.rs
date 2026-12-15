//! Turns an archived Codex record into events.
//!
//! The user's words come from Codex's own events (`user_message`, or `item_completed` of a
//! `UserMessage` in versions that report thread items): those carry only what the user typed,
//! while the `message` items Codex sends the model as the user also hold injected context. The
//! agent's replies come from assistant `message` items, which every version writes; the event
//! copies of them are skipped so nothing counts twice. Files written come only from what Codex
//! reports after applying a patch, so a patch that failed counts for nothing.

use catch_domain::{ChatReplyStage, Event, ParsedRecord, WriteAction};
use catch_source::text_or_cut_head;
use serde_json::{Map, Value};
use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

use crate::{format, input, patch, thread};

use crate::format::SILENT_ITEMS;

pub fn parse_record(record: &str) -> ParsedRecord {
    let Ok(value) = serde_json::from_str::<Value>(record) else {
        return unknown("$unreadable");
    };
    parse_value(&value)
}

pub(super) fn parse_value(value: &Value) -> ParsedRecord {
    let Some(r) = value.as_object() else {
        return unknown("$unreadable");
    };
    let mut parsed = ParsedRecord {
        at: r.get("timestamp").and_then(Value::as_str).and_then(millis),
        ..Default::default()
    };
    let payload = r.get("payload").and_then(Value::as_object);
    let events = &mut parsed.events;
    match (r.get("type").and_then(Value::as_str), payload) {
        (Some("session_meta"), Some(meta)) => {
            let meta = Value::Object(meta.clone());
            parsed.session_id = thread::conversation_id(&meta);
            parsed.requires_message = thread::started_by_user(&meta) && meta["attached_thread"] == true;
            parsed.cwd = text(meta.get("cwd"));
            parsed.git_branch = text(meta.pointer("/git/branch"));
            parsed.repository_url =
                text(meta.pointer("/git/repository_url")).map(|url| catch_domain::without_credentials(&url));
            parsed.forked_from = text(meta.get("forked_from_id"));
            parsed.agent_version = text(meta.get("cli_version"));
        }
        (Some("turn_context"), Some(context)) => parsed.cwd = text(context.get("cwd")),
        (Some("response_item"), Some(item)) => {
            response_item(item, events);
            if events.iter().any(|event| matches!(event, Event::Reply { .. })) {
                parsed.reply_stage = match (
                    item.get("phase").and_then(Value::as_str),
                    item.get("status").and_then(Value::as_str),
                ) {
                    (Some("commentary" | "partial_answer"), _) => Some(ChatReplyStage::Interim),
                    (Some("final_answer"), None | Some("completed")) => Some(ChatReplyStage::Final),
                    _ => None,
                };
            }
        }
        (Some("event_msg"), Some(event)) => event_msg(event, &mut parsed),
        (
            Some("compacted" | "world_state" | "token_usage_record" | "inter_agent_communication_metadata"),
            _,
        ) => {}
        (Some(other), _) => events.push(format::unknown(other.to_owned())),
        (None, _) => events.push(format::unknown("$untyped".to_owned())),
    }
    format::inspect(r, &mut parsed.events);
    catch_source::relay::extract(&mut parsed);
    parsed
}

fn unknown(record_type: &str) -> ParsedRecord {
    ParsedRecord { events: vec![format::unknown(record_type.to_owned())], ..Default::default() }
}

fn text(value: Option<&Value>) -> Option<String> {
    value.and_then(Value::as_str).map(str::to_owned)
}

fn millis(timestamp: &str) -> Option<i64> {
    let at = OffsetDateTime::parse(timestamp, &Rfc3339).ok()?;
    i64::try_from(at.unix_timestamp_nanos() / 1_000_000).ok()
}

fn response_item(item: &Map<String, Value>, events: &mut Vec<Event>) {
    let name = || text(item.get("name")).unwrap_or_default();
    match item.get("type").and_then(Value::as_str).unwrap_or_default() {
        "message" => {
            if item.get("role").and_then(Value::as_str) == Some("assistant")
                && let Some(reply) = joined_text(item.get("content"))
            {
                events.push(Event::Reply { text: reply });
            }
        }
        "function_call" => {
            let arguments = text(item.get("arguments")).and_then(|a| serde_json::from_str::<Value>(&a).ok());
            events.push(Event::ToolCall {
                name: name(),
                target: arguments.as_ref().and_then(command_target),
                writes: None,
            });
        }
        // Code mode's JavaScript is not a call of its own; the commands and patches it ran are
        // reported as `item_completed` events.
        "custom_tool_call" if name() == "exec" => {}
        "custom_tool_call" => {
            let target = text(item.get("input")).and_then(|input| patch::first_path(&input));
            events.push(Event::ToolCall { name: name(), target, writes: None });
        }
        "local_shell_call" => events.push(Event::ToolCall {
            name: "local_shell".to_owned(),
            target: item.get("action").and_then(command_target),
            writes: None,
        }),
        t if SILENT_ITEMS.contains(&t) => {}
        other => events.push(format::unknown(format!("response_item:{other}"))),
    }
}

fn event_msg(event: &Map<String, Value>, parsed: &mut ParsedRecord) {
    if let Some(input) = input::canonical(event) {
        input.facts(parsed);
        return;
    }
    let events = &mut parsed.events;
    match event.get("type").and_then(Value::as_str).unwrap_or_default() {
        "item_completed" => {
            let Some(item) = event.get("item").and_then(Value::as_object) else { return };
            match item.get("type").and_then(Value::as_str) {
                Some("CommandExecution") => events.push(Event::ToolCall {
                    name: "exec_command".to_owned(),
                    target: command_target(&Value::Object(item.clone())),
                    writes: None,
                }),
                Some("FileChange") => written(applied_changes(event), events),
                _ => {}
            }
        }
        "patch_apply_end" => written(applied_changes(event), events),
        "turn_aborted" if event.get("reason").and_then(Value::as_str) == Some("interrupted") => {
            events.push(Event::Interrupted);
        }
        // Reviewed metadata stays silent; format::inspect reports unrecognized subtypes.
        _ => {}
    }
}

/// Text parts of a `content` list, joined; `None` when there are none or they are blank.
fn joined_text(content: Option<&Value>) -> Option<String> {
    let parts = content?.as_array()?;
    let texts: Vec<&str> = parts
        .iter()
        .filter(|part| {
            matches!(
                part.get("type").and_then(Value::as_str),
                Some("text" | "Text" | "output_text" | "input_text")
            )
        })
        .filter_map(|part| part.get("text").and_then(Value::as_str))
        .collect();
    let joined = texts.join("\n");
    (!joined.trim().is_empty()).then_some(joined)
}

/// The command a call ran: `cmd` or `command`, given as one string or as a program and its
/// arguments. For `<shell> -lc <script>` the script is the command the agent wrote. A part the
/// archive cut keeps its first bytes. The target only names a call for people to recognise and
/// search, so it follows the shapes Codex writes and nothing more.
fn command_target(value: &Value) -> Option<String> {
    match value.get("cmd").or_else(|| value.get("command"))? {
        Value::Array(parts) => {
            let parts: Vec<String> = parts.iter().filter_map(text_or_cut_head).collect();
            match parts.as_slice() {
                [shell, flags @ .., script] if runs_script(shell, flags) => Some(script.clone()),
                _ => (!parts.is_empty()).then(|| parts.join(" ")),
            }
        }
        command => text_or_cut_head(command),
    }
}

/// Whether `<shell> <flags> <script>` runs a script Codex wrote: a POSIX shell with `-c` (`-lc`
/// for a login shell), PowerShell with `-Command` (after `-NoProfile` unless it is a login shell),
/// or `cmd /c`. Any other program keeps its whole command line.
fn runs_script(shell: &str, flags: &[String]) -> bool {
    let name = shell.rsplit(['/', '\\']).next().unwrap_or(shell).to_ascii_lowercase();
    let name = name.strip_suffix(".exe").unwrap_or(&name);
    let command = |flag: &str| flag.eq_ignore_ascii_case("-command") || flag.eq_ignore_ascii_case("-c");
    match (name, flags) {
        ("sh" | "bash" | "zsh" | "dash" | "ksh" | "fish", [flag]) => {
            matches!(flag.as_str(), "-c" | "-lc" | "-ic" | "-lic")
        }
        ("pwsh" | "powershell", [flag]) => command(flag),
        ("pwsh" | "powershell", [no_profile, flag]) => {
            no_profile.eq_ignore_ascii_case("-noprofile") && command(flag)
        }
        ("cmd", [flag]) => flag.eq_ignore_ascii_case("/c"),
        _ => false,
    }
}

/// The changes of a patch Codex reports it applied, keyed by the path each changed; none for a
/// patch that failed or another event.
pub(crate) fn applied_changes(event: &Map<String, Value>) -> Option<&Value> {
    match event.get("type").and_then(Value::as_str)? {
        "item_completed" => {
            let item = event.get("item")?;
            let completed = item.get("type").and_then(Value::as_str) == Some("FileChange")
                && item.get("status").and_then(Value::as_str) == Some("completed");
            item.get("changes").filter(|_| completed)
        }
        "patch_apply_end" => {
            let applied = match event.get("success").and_then(Value::as_bool) {
                Some(success) => success,
                None => event.get("status").and_then(Value::as_str) == Some("completed"),
            };
            event.get("changes").filter(|_| applied)
        }
        _ => None,
    }
}

/// A patch's `changes`: an added file is created; an updated one modified, or moved and created at
/// its new path. Deleted files are not written files.
fn written(changes: Option<&Value>, events: &mut Vec<Event>) {
    let Some(changes) = changes.and_then(Value::as_object) else { return };
    for (path, change) in changes {
        let moved = change.get("move_path").and_then(Value::as_str);
        match (change.get("type").and_then(Value::as_str), moved) {
            (Some("add"), _) => {
                events.push(Event::FileWritten { path: path.clone(), action: WriteAction::Created });
            }
            (Some("update"), Some(to)) => {
                events.push(Event::FileWritten { path: to.to_owned(), action: WriteAction::Created });
                events.push(Event::FileMoved { from: path.clone(), to: to.to_owned() });
            }
            (Some("update"), None) => {
                events.push(Event::FileWritten { path: path.clone(), action: WriteAction::Modified });
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;
    use crate::archive_record;

    fn events(record: &Value) -> Vec<Event> {
        parse_record(&archive_record(&record.to_string())).events
    }

    #[test]
    fn prompts_are_what_the_user_typed_and_not_the_context_codex_sends_as_the_user() {
        let typed =
            json!({ "type": "event_msg", "payload": { "type": "user_message", "message": "改一下登录页" } });
        assert_eq!(events(&typed), [Event::Prompt { text: "改一下登录页".into() }]);
        let injected = json!({ "type": "response_item", "payload": { "type": "message", "role": "user",
            "content": [{ "type": "input_text", "text": "<environment_context>…</environment_context>" }] } });
        assert!(events(&injected).is_empty());
    }

    #[test]
    fn the_archived_session_keeps_its_repository_and_fork_origin() {
        let meta = json!({ "type": "session_meta", "payload": { "id": "t2", "forked_from_id": "t1", "cwd": "/tmp/run",
            "git": { "branch": "main", "repository_url": "git@github.com:org/app.git" } } });
        let parsed = parse_record(&archive_record(&meta.to_string()));
        assert_eq!(parsed.repository_url.as_deref(), Some("git@github.com:org/app.git"));
        assert_eq!(parsed.forked_from.as_deref(), Some("t1"));
    }

    #[test]
    fn a_moved_file_is_created_at_its_new_path_and_the_move_is_kept() {
        let end = json!({ "type": "event_msg", "payload": { "type": "patch_apply_end", "success": true,
            "changes": { "/w/old.rs": { "type": "update", "unified_diff": "@@", "move_path": "/w/new.rs" } } } });
        assert_eq!(
            events(&end),
            [
                Event::FileWritten { path: "/w/new.rs".into(), action: WriteAction::Created },
                Event::FileMoved { from: "/w/old.rs".into(), to: "/w/new.rs".into() },
            ]
        );
    }

    #[test]
    fn a_failed_patch_writes_nothing() {
        let end = |success: bool| {
            json!({ "type": "event_msg", "payload": { "type": "patch_apply_end",
            "success": success, "changes": { "/w/a.md": { "type": "add", "content": "x" } } } })
        };
        assert_eq!(
            events(&end(true)),
            [Event::FileWritten { path: "/w/a.md".into(), action: WriteAction::Created }]
        );
        assert!(events(&end(false)).is_empty());
    }

    #[test]
    fn a_long_command_keeps_its_beginning() {
        let script = format!("echo {}", "x".repeat(3000));
        let call = json!({ "type": "response_item", "payload": { "type": "function_call", "name": "exec_command",
            "arguments": json!({ "cmd": script, "workdir": "/w" }).to_string() } });
        let events = events(&call);
        let [Event::ToolCall { target: Some(target), .. }] = events.as_slice() else {
            panic!("one tool call")
        };
        assert!(target.starts_with("echo xxx") && target.ends_with('…'), "{target}");
    }

    #[test]
    fn a_long_shell_script_keeps_its_beginning() {
        let script = format!("echo {}", "x".repeat(3000));
        let call = json!({ "type": "response_item", "payload": { "type": "function_call", "name": "shell",
            "arguments": json!({ "command": ["bash", "-lc", script] }).to_string() } });
        let events = events(&call);
        let [Event::ToolCall { target: Some(target), .. }] = events.as_slice() else {
            panic!("one tool call")
        };
        assert!(target.starts_with("echo xxx") && target.ends_with('…'), "{target}");
    }

    #[test]
    fn a_command_of_many_arguments_stays_verbatim() {
        let mut command = vec!["rm".to_owned()];
        command.extend((0..1000).map(|n| format!("build/file-{n:04}.o")));
        let call = json!({ "type": "response_item", "payload": { "type": "function_call", "name": "shell",
            "arguments": json!({ "command": command, "workdir": "/w" }).to_string() } });
        let events = events(&call);
        let [Event::ToolCall { target: Some(target), .. }] = events.as_slice() else {
            panic!("one tool call")
        };
        assert_eq!(target, &command.join(" "));
    }

    #[test]
    fn a_shell_runs_its_script_and_other_programs_keep_their_arguments() {
        let target = |command: Value| command_target(&json!({ "command": command }));
        assert_eq!(target(json!(["/usr/bin/zsh", "-lc", "ls src"])).as_deref(), Some("ls src"));
        assert_eq!(
            target(json!(["C:\\Program Files\\PowerShell\\7\\pwsh.exe", "-Command", "dir"])).as_deref(),
            Some("dir")
        );
        assert_eq!(target(json!(["pwsh.exe", "-NoProfile", "-Command", "dir"])).as_deref(), Some("dir"));
        assert_eq!(target(json!(["wc", "-c", "file"])).as_deref(), Some("wc -c file"));
        assert_eq!(target(json!(["grep", "-c", "TODO"])).as_deref(), Some("grep -c TODO"));
    }

    #[test]
    fn an_interrupted_turn_is_reported() {
        let aborted =
            json!({ "type": "event_msg", "payload": { "type": "turn_aborted", "reason": "interrupted" } });
        assert_eq!(events(&aborted), [Event::Interrupted]);
    }
}
