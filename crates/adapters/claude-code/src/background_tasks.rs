//! Claude-mem's SDK helper condenses tool output with user-role records. Its provenance and
//! complete request template together distinguish it from genuine SDK input.

use serde_json::{Map, Value};

use crate::user_text::content_text;

const START: &str = "Condense the tool payload below to under ";
const TEMPLATE: &str = "It is going into an observation record, so preserve everything that carries
signal: file paths, identifiers, commands, counts, error text, status codes, and
any concrete values a later reader would need. Drop repetition, boilerplate and
filler. Keep the original ordering.

Reply with the condensed payload only — no preamble, no commentary, no code
fences.

<payload>
";

pub(super) fn is_task(record: &Map<String, Value>) -> bool {
    let field = |key: &str| record.get(key).and_then(Value::as_str);
    if field("type") != Some("user")
        || field("entrypoint") != Some("sdk-cli")
        || field("promptSource") != Some("sdk")
        || field("turnOrigin") != Some("sdk")
        || record.get("origin").is_some_and(|origin| !origin.is_null())
        || !field("cwd").is_some_and(observer_directory)
    {
        return false;
    }
    record
        .get("message")
        .and_then(|message| message.get("content"))
        .and_then(|content| content_text(content, false))
        .is_some_and(|text| summarizer_request(&text))
}

fn observer_directory(cwd: &str) -> bool {
    let mut parts = cwd.split(['/', '\\']).filter(|part| !part.is_empty()).rev();
    parts.next().is_some_and(|id| id.parse::<i64>().is_ok())
        && parts.next().is_some_and(|name| name.eq_ignore_ascii_case("observer-sessions"))
        && parts.next().is_some_and(|name| name.eq_ignore_ascii_case(".claude-mem"))
}

fn summarizer_request(text: &str) -> bool {
    let Some((limit, body)) =
        text.trim().strip_prefix(START).and_then(|text| text.split_once(" characters.\n\n"))
    else {
        return false;
    };
    limit.parse::<usize>().is_ok_and(|limit| limit > 0)
        && body
            .strip_prefix(TEMPLATE)
            .and_then(|payload| payload.strip_suffix("\n</payload>"))
            .is_some_and(|payload| !payload.trim().is_empty())
}
