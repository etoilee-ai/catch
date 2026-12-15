//! Versioned provenance in the first user message of a handoff. The archive already retains that
//! message, so the index can tell from it alone which part Catch generated and which part the user
//! wrote, after a rebuild and after the agent's file is gone.
use catch_domain::{ContextOrigin, Event, ParsedRecord};
use serde::{Deserialize, Serialize};

/// The whole body is context the user reviewed and edited; it names no instruction of theirs.
const V1: &str = "<!-- catch-relay:v1 ";
/// The body opens with `context` bytes of generated context; anything after them is the user's
/// own instruction, separated by a blank line.
const V2: &str = "<!-- catch-relay:v2 ";
const SEPARATOR: &str = "\n\n";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Origin {
    agent: String,
    session_id: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct OriginV2 {
    agent: String,
    session_id: String,
    context: usize,
}

/// A handoff's first message, split by the provenance its marker records.
#[derive(Debug, PartialEq, Eq)]
pub struct Relay<'a> {
    pub agent: String,
    pub session_id: String,
    pub context: &'a str,
    pub instruction: Option<&'a str>,
}

fn valid(value: &str) -> bool {
    !value.is_empty()
        && value.len() <= 200
        && value.bytes().all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
}

/// The message that carries `context` and the user's `instruction` to another agent. Surrounding
/// blank space is dropped so an agent that trims the message cannot move the recorded boundary.
pub fn wrap(agent: &str, session_id: &str, context: &str, instruction: &str) -> Option<String> {
    let context = context.trim_end();
    let instruction = instruction.trim();
    if !valid(agent) || !valid(session_id) || context.is_empty() {
        return None;
    }
    let origin = OriginV2 { agent: agent.into(), session_id: session_id.into(), context: context.len() };
    let marker = serde_json::to_string(&origin).ok()?;
    Some(if instruction.is_empty() {
        format!("{V2}{marker} -->\n{context}")
    } else {
        format!("{V2}{marker} -->\n{context}{SEPARATOR}{instruction}")
    })
}

/// Only an exact first-line marker is metadata, and a v2 boundary must fall exactly where the
/// marker says. Unknown versions and malformed markers stay text.
pub fn parse(text: &str) -> Option<Relay<'_>> {
    // Most messages are not relays; decide that before scanning a long first line.
    if !text.starts_with(V1) && !text.starts_with(V2) {
        return None;
    }
    let (line, body) = text.split_once('\n')?;
    let (agent, session_id, context, instruction) = if let Some(json) = line.strip_prefix(V1) {
        let origin: Origin = serde_json::from_str(json.strip_suffix(" -->")?).ok()?;
        (origin.agent, origin.session_id, body, None)
    } else {
        let json = line.strip_prefix(V2)?.strip_suffix(" -->")?;
        let origin: OriginV2 = serde_json::from_str(json).ok()?;
        let context = body.get(..origin.context).filter(|context| !context.trim().is_empty())?;
        let rest = &body[origin.context..];
        let instruction = if rest.is_empty() { None } else { Some(rest.strip_prefix(SEPARATOR)?) };
        (origin.agent, origin.session_id, context, instruction.filter(|text| !text.trim().is_empty()))
    };
    (valid(&agent) && valid(&session_id)).then_some(Relay { agent, session_id, context, instruction })
}

pub fn extract(record: &mut ParsedRecord) {
    record.events = std::mem::take(&mut record.events)
        .into_iter()
        .flat_map(|event| {
            if let Event::Prompt { text } = &event
                && let Some(relay) = parse(text)
            {
                let mut events = vec![
                    Event::Relay { agent: relay.agent, session_id: relay.session_id },
                    Event::Context { text: relay.context.into(), origin: ContextOrigin::Relay },
                ];
                events.extend(relay.instruction.map(|text| Event::Prompt { text: text.into() }));
                return events;
            }
            vec![event]
        })
        .collect();
}

#[cfg(test)]
mod tests {
    use super::*;

    fn events(text: &str) -> Vec<Event> {
        let mut record =
            ParsedRecord { events: vec![Event::Prompt { text: text.into() }], ..Default::default() };
        extract(&mut record);
        record.events
    }

    fn relay() -> Event {
        Event::Relay { agent: "codex".into(), session_id: "source-1".into() }
    }

    #[test]
    fn only_the_users_instruction_after_the_recorded_context_is_a_prompt() {
        let context = "# 接着这个对话继续\n\n用户：修复登录页\n\nAgent：已修复\n\n";
        let text = wrap("codex", "source-1", context, "  再补一个测试\n").unwrap();
        assert_eq!(
            events(&text),
            vec![
                relay(),
                Event::Context { text: context.trim_end().into(), origin: ContextOrigin::Relay },
                Event::Prompt { text: "再补一个测试".into() }
            ]
        );
        let alone = wrap("codex", "source-1", context, " \n").unwrap();
        assert_eq!(
            events(&alone),
            vec![relay(), Event::Context { text: context.trim_end().into(), origin: ContextOrigin::Relay }]
        );
    }

    #[test]
    fn a_first_version_relay_carries_context_and_no_words_of_the_user() {
        let text = format!("{V1}{{\"agent\":\"codex\",\"session_id\":\"source-1\"}} -->\n继续修复\n正文");
        assert_eq!(
            events(&text),
            vec![relay(), Event::Context { text: "继续修复\n正文".into(), origin: ContextOrigin::Relay }]
        );
    }

    #[test]
    fn markers_that_do_not_hold_exactly_stay_the_users_text() {
        let text = wrap("codex", "source-1", "上下文", "指令").unwrap();
        let shifted = text.replace("上下文", "上下文。");
        let cut = text.replace("\"context\":9", "\"context\":4");
        let joined = text.replace("\n\n指令", "\n指令");
        for text in [
            text.replace("v2", "v3"),
            format!("quoted\n{text}"),
            shifted,
            cut,
            joined,
            text.replace("\"context\":9", "\"context\":9,\"extra\":1"),
        ] {
            assert_eq!(events(&text), vec![Event::Prompt { text: text.clone() }], "{text}");
        }
        assert!(wrap("codex", "bad\nidentifier", "context", "").is_none());
        assert!(wrap("codex", "source-1", " \n", "instruction").is_none());
    }
}
