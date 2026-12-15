//! `catch-fake-acp-agent`: an ACP agent on stdin and stdout that answers by script, for the browser
//! tests that run live chat on the real catch-chat (ADR-0013). catch-dev-server points Catch's
//! Claude Code and Codex adapters at copies of it, so no CLI runs and nothing leaves the machine. It
//! reopens any conversation it is asked to, unless `fake-agent.json` beside it says the
//! conversation is occupied or the user must log in, and what it does with a prompt depends on the
//! prompt:
//!
//! - one that mentions tests asks to run them first: allowed (once or from now on), it runs them
//!   and says they passed; refused, it says it will not;
//! - one that says to crash works for a moment, then ends the agent's process as an agent that
//!   dies does;
//! - one that says to wait starts working and stops only when the turn is cancelled;
//! - one that says to fail works for a moment, then stops at the model's token limit, which ends
//!   the turn as failed;
//! - one that says to edit changes a file and shows the change; one that asks for a review
//!   changes three files at once, one of them created empty and one left as it was, then a test
//!   run fails; one that names the renderer changes files in the shapes a diff renderer has
//!   to hold: a large context, a large addition, a complete rewrite, a new file without a final
//!   newline, a deletion, two changes to one file, literal markup and a long line;
//! - one that says to run runs a command that fails, its output streamed as Codex's adapter streams
//!   it (`crates/chat/src/tests/data/codex-terminal-2.8.0.json`);
//! - one that asks for an image replies with one;
//! - one that says to step sends the updates a test hands it through catch-dev-server
//!   (`POST /control/agent/step`), each step as it comes, until a step ends the turn;
//! - any other is answered in a few streamed pieces.
//!
//! A cancel ends the turn it arrives in, whatever it was doing, and no later one. It takes steering
//! (`_session/steering`) only when the executable file stem is `catch-fake-codex-acp-agent`, the
//! copy catch-dev-server makes for Codex; text sent into the running turn is acknowledged in it.

use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use agent_client_protocol::schema::ProtocolVersion;
use agent_client_protocol::v1::schema::{
    AgentCapabilities, CancelNotification, ContentBlock, ContentChunk, InitializeRequest, InitializeResponse,
    LoadSessionRequest, LoadSessionResponse, NewSessionRequest, NewSessionResponse, PromptRequest,
    PromptResponse, RequestPermissionOutcome, RequestPermissionRequest, SessionId, SessionNotification,
    SessionUpdate, StopReason, TextContent,
};
use agent_client_protocol::{Agent, Stdio, UntypedMessage};
use serde_json::json;
use tokio::sync::Notify;

/// How long apart the pieces of a reply arrive, so a browser sees it stream.
const PIECE: Duration = Duration::from_millis(150);
/// How long a prompt that says to crash works before the agent's process ends.
const CRASH_AFTER: Duration = Duration::from_secs(2);
/// How often a stepped turn looks for its next step.
const STEP_POLL: Duration = Duration::from_millis(25);

#[tokio::main(flavor = "current_thread")]
async fn main() -> agent_client_protocol::Result<()> {
    if let Some(code) = cli_auth() {
        std::process::exit(code);
    }
    // The running turn's cancellation, so a cancel ends that turn and never a later one.
    trace(json!({"event":"started"}));
    let turn = Arc::new(Mutex::new(Arc::new(Notify::new())));
    let cancel = turn.clone();
    let result = Agent
        .v1()
        .name("catch-fake-acp-agent")
        .on_receive_request(
            async |request: InitializeRequest, responder, _cx| {
                trace(json!({"event":"initialize"}));
                // The dev server chooses the executable name; shell variables can be inherited.
                let supported = std::env::current_exe()
                    .map_err(|_| agent_client_protocol::Error::internal_error())?
                    .file_stem()
                    .is_some_and(|name| name == "catch-fake-codex-acp-agent");
                let steering = serde_json::from_value(json!({ "steering": { "supported": supported } }))?;
                responder.respond(
                    InitializeResponse::new(request.protocol_version.min(ProtocolVersion::V1))
                        .agent_capabilities(AgentCapabilities::new().load_session(true))
                        .meta(Some(steering)),
                )
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |request: LoadSessionRequest, responder, _cx| {
                trace(json!({"event":"resume", "session":request.session_id.to_string()}));
                match opening() {
                Ok(()) => responder.respond(LoadSessionResponse::new()),
                Err(error) => responder.respond_with_error(error),
                }
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_request(
            async |_request: NewSessionRequest, responder, _cx| {
                trace(json!({"event":"new_session"}));
                match opening() {
                    Ok(()) => responder.respond(NewSessionResponse::new(SessionId::new("fake-session"))),
                    Err(error) => responder.respond_with_error(error),
                }
            },
            agent_client_protocol::on_receive_request!(),
        )
        .on_receive_notification(
            async move |_cancel: CancelNotification, _cx| {
                // Kept until the turn waits, so a cancel that comes first is not lost.
                cancel.lock().unwrap_or_else(PoisonError::into_inner).notify_one();
                Ok(())
            },
            agent_client_protocol::on_receive_notification!(),
        )
        .on_receive_request(
            async move |request: PromptRequest, responder, cx| {
                let work = cx.clone();
                let cancelled = Arc::new(Notify::new());
                *turn.lock().unwrap_or_else(PoisonError::into_inner) = cancelled.clone();
                cx.spawn(async move {
                    let session = request.session_id.clone();
                    let say = |text: &str| work.send_notification(said(&session, text));
                    let send = |update: serde_json::Value| -> agent_client_protocol::Result<()> {
                        work.send_notification(serde_json::from_value::<SessionNotification>(
                            json!({ "sessionId": session, "update": update }),
                        )?)
                    };
                    let prompt = text_of(&request);
                    trace(json!({"event":"prompt", "session":session.to_string(), "text":prompt}));
                    let stop = if says(&prompt, "test") {
                        let update = |status: &str| {
                            serde_json::from_value::<SessionNotification>(json!({
                                "sessionId": session, "update": {
                                    "sessionUpdate": "tool_call_update", "toolCallId": "run-tests",
                                    "status": status,
                                }
                            }))
                        };
                        work.send_notification(serde_json::from_value::<SessionNotification>(json!({
                            "sessionId": session, "update": {
                                "sessionUpdate": "tool_call", "toolCallId": "run-tests",
                                "title": "Run npm test", "kind": "execute", "status": "pending",
                            }
                        }))?)?;
                        let permission: RequestPermissionRequest = serde_json::from_value(json!({
                            "sessionId": session,
                            "toolCall": { "toolCallId": "run-tests", "title": "Run npm test" },
                            "options": [
                                { "optionId": "allow", "name": "Allow once", "kind": "allow_once" },
                                { "optionId": "always", "name": "Always allow npm test", "kind": "allow_always" },
                                { "optionId": "reject", "name": "Reject", "kind": "reject_once" },
                                { "optionId": "never", "name": "Never allow npm test", "kind": "reject_always" },
                            ],
                        }))?;
                        let answer = tokio::select! {
                            answer = work.send_request(permission).block_task() => answer?,
                            () = cancelled.notified() => {
                                return responder.respond(PromptResponse::new(StopReason::Cancelled));
                            }
                        };
                        match answer.outcome {
                            RequestPermissionOutcome::Selected(selected)
                                if ["allow", "always"].contains(&selected.option_id.to_string().as_str()) =>
                            {
                                work.send_notification(update("completed")?)?;
                                say("All tests passed.")?;
                                StopReason::EndTurn
                            }
                            RequestPermissionOutcome::Cancelled => StopReason::Cancelled,
                            _ => {
                                work.send_notification(update("failed")?)?;
                                say("OK, not running the tests.")?;
                                StopReason::EndTurn
                            }
                        }
                    } else if says(&prompt, "crash") {
                        // Late enough for the user to be in another conversation when it dies.
                        say("Working on it…")?;
                        tokio::time::sleep(CRASH_AFTER).await;
                        std::process::exit(1)
                    } else if says(&prompt, "fail") {
                        // As late as a crash, so the user has moved on when the turn fails.
                        say("Working on it…")?;
                        tokio::time::sleep(CRASH_AFTER).await;
                        StopReason::MaxTokens
                    } else if says(&prompt, "wait") {
                        say("Working on it…")?;
                        cancelled.notified().await;
                        StopReason::Cancelled
                    } else if says(&prompt, "step") {
                        stepped(send, &cancelled).await?
                    } else if let Some(updates) = scripted(&prompt) {
                        for update in updates {
                            send(update)?;
                        }
                        StopReason::EndTurn
                    } else {
                        let mut stop = StopReason::EndTurn;
                        for piece in ["Received. ", "This is the scripted reply ", &format!("to: {prompt}")] {
                            tokio::select! {
                                () = tokio::time::sleep(PIECE) => say(piece)?,
                                () = cancelled.notified() => {
                                    stop = StopReason::Cancelled;
                                    break;
                                }
                            }
                        }
                        stop
                    };
                    trace(json!({"event":"completed", "session":session.to_string()}));
                    responder.respond(PromptResponse::new(stop))
                })
            },
            agent_client_protocol::on_receive_request!(),
        )
        // Registered last, it takes the requests no typed handler above does.
        .on_receive_request(
            async |request: UntypedMessage, responder, cx| {
                if request.method() != "_session/steering" {
                    return responder.respond_with_error(agent_client_protocol::Error::method_not_found());
                }
                // Steering sends its text as a prompt does.
                let steer: PromptRequest = serde_json::from_value(request.params().clone())?;
                cx.send_notification(said(&steer.session_id, &format!("Noted, in this turn: {}", text_of(&steer))))?;
                responder.respond(json!({ "outcome": "injected" }))
            },
            agent_client_protocol::on_receive_request!(),
        )
        .connect_to(Stdio::new())
        .await;
    trace(json!({"event":"exited"}));
    result
}

/// Simulate a browser grant for the two CLI copies used by the real-engine login tests.
fn cli_auth() -> Option<i32> {
    let executable = std::env::current_exe().ok()?;
    let claude = match executable.file_stem()?.to_str()? {
        "catch-fake-claude" => true,
        "catch-fake-codex" => false,
        _ => return None,
    };
    let args = std::env::args().skip(1).collect::<Vec<_>>().join(" ");
    let control = executable.with_file_name("fake-agent.json");
    if args == if claude { "auth status" } else { "login status" } {
        let logged_in = opening().is_ok();
        if claude {
            println!("{}", json!({"loggedIn": logged_in}));
        } else if logged_in {
            println!("Logged in using ChatGPT");
        } else {
            eprintln!("Not logged in");
        }
        return Some(i32::from(!logged_in));
    }
    if args == if claude { "auth login" } else { "login" } {
        std::fs::write(control, "{}").expect("fixture authorization");
        return Some(0);
    }
    None
}

/// Refuses to open a conversation when `fake-agent.json` beside this program says so: another
/// app is writing it, as Codex reports, or the user must log in.
fn opening() -> Result<(), agent_client_protocol::Error> {
    let control = std::env::current_exe()
        .ok()
        .and_then(|exe| std::fs::read(exe.with_file_name("fake-agent.json")).ok())
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
        .unwrap_or_default();
    match control["open"].as_str() {
        Some("occupied") => {
            Err(agent_client_protocol::Error::invalid_request()
                .data(json!({ "reason": "thread_active_writer" })))
        }
        Some("login_required") => Err(agent_client_protocol::Error::auth_required()),
        Some("protocol_error") => Err(agent_client_protocol::Error::invalid_params()),
        _ => Ok(()),
    }
}

/// Sends each step a test hands this turn as it comes, until one ends the turn or the turn is
/// cancelled.
async fn stepped(
    send: impl Fn(serde_json::Value) -> agent_client_protocol::Result<()>,
    cancelled: &Notify,
) -> agent_client_protocol::Result<StopReason> {
    loop {
        for step in take_steps() {
            for update in step["updates"].as_array().into_iter().flatten() {
                send(update.clone())?;
            }
            match step["end"].as_str() {
                Some("cancelled") => return Ok(StopReason::Cancelled),
                Some(_) => return Ok(StopReason::EndTurn),
                None => {}
            }
        }
        tokio::select! {
            () = tokio::time::sleep(STEP_POLL) => {}
            () = cancelled.notified() => return Ok(StopReason::Cancelled),
        }
    }
}

/// The steps in `fake-agent-steps.jsonl` beside this program not taken yet, through the first
/// that ends a turn; the count taken is kept beside it, so an agent started again goes on there.
fn take_steps() -> Vec<serde_json::Value> {
    let Ok(exe) = std::env::current_exe() else { return Vec::new() };
    let (steps, taken) =
        (exe.with_file_name("fake-agent-steps.jsonl"), exe.with_file_name("fake-agent-steps.taken"));
    let text = std::fs::read_to_string(steps).unwrap_or_default();
    let count: usize =
        std::fs::read_to_string(&taken).ok().and_then(|count| count.trim().parse().ok()).unwrap_or(0);
    let mut next = Vec::new();
    // Only whole lines: the server may be writing the last one.
    for line in text.split_inclusive('\n').filter(|line| line.ends_with('\n')).skip(count) {
        let step: serde_json::Value = serde_json::from_str(line).unwrap_or_default();
        let ends = !step["end"].is_null();
        next.push(step);
        if ends {
            break;
        }
    }
    if !next.is_empty() {
        let _ = std::fs::write(taken, (count + next.len()).to_string());
    }
    next
}

/// The updates of a turn that edits a file, runs a failing command or replies with an image.
fn scripted(prompt: &str) -> Option<Vec<serde_json::Value>> {
    if says(prompt, "review") {
        return Some(vec![
            edited("review", &review()),
            json!({ "sessionUpdate": "tool_call", "toolCallId": "review-tests", "title": "Run npm test",
                "kind": "execute", "status": "failed",
                "content": [{ "type": "content", "content": { "type": "text", "text": "2 old-format cases failed." } }] }),
            json!({ "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "Switched codex.mjs to streaming reads." } }),
        ]);
    }
    if says(prompt, "renderer") {
        return Some(vec![
            edited("cases", &cases()),
            json!({ "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "Changed the files." } }),
        ]);
    }
    if says(prompt, "edit") {
        return Some(vec![
            json!({ "sessionUpdate": "tool_call", "toolCallId": "edit-notes", "title": "Edit notes.md",
                "kind": "edit", "status": "completed", "locations": [{ "path": "notes.md" }],
                "content": [{ "type": "diff", "path": "notes.md",
                    "oldText": "# Notes\n\nFirst draft.\n", "newText": "# Notes\n\nSecond draft.\nChecked.\n" }] }),
            json!({ "sessionUpdate": "agent_message_chunk",
                "content": { "type": "text", "text": "Updated notes.md." } }),
        ]);
    }
    if says(prompt, "run") {
        let recorded: serde_json::Value = serde_json::from_str(include_str!(
            "../../../../crates/chat/src/tests/data/codex-terminal-2.8.0.json"
        ))
        .expect("the recorded Codex terminal turn is JSON");
        return recorded["streamed"].as_array().cloned();
    }
    says(prompt, "image").then(|| {
        vec![json!({ "sessionUpdate": "agent_message_chunk", "content": {
            "type": "image", "mimeType": "image/png", "data": PIXEL } })]
    })
}

/// A change to one file; no old text is a new file.
struct Diff {
    path: String,
    old: Option<String>,
    new: String,
}

impl Diff {
    fn new(path: impl Into<String>, old: Option<String>, new: impl Into<String>) -> Self {
        Self { path: path.into(), old, new: new.into() }
    }
}

/// A completed edit that shows `diffs`.
fn edited(id: &str, diffs: &[Diff]) -> serde_json::Value {
    let content: Vec<_> = diffs
        .iter()
        .map(|diff| json!({ "type": "diff", "path": diff.path, "oldText": diff.old, "newText": diff.new }))
        .collect();
    let locations: Vec<_> = diffs.iter().map(|diff| json!({ "path": diff.path })).collect();
    json!({ "sessionUpdate": "tool_call", "toolCallId": id, "title": format!("Edit {}", diffs[0].path),
        "kind": "edit", "status": "completed", "locations": locations, "content": content })
}

/// The streaming change to codex.mjs, with a file left as it was and one created empty.
fn review() -> Vec<Diff> {
    let old = "const records = readFileSync(path, \"utf8\").split(\"\\n\");\nfor (const line of records) {\n  parseLine(line);\n}\n";
    let new = "const stream = createReadStream(path);\nconst lines = createInterface({ input: stream });\nfor await (const line of lines) {\n  parseLine(line);\n}\n";
    vec![
        Diff::new("codex.mjs", Some(old.into()), new),
        Diff::new("unchanged.txt", Some("unchanged\n".into()), "unchanged\n"),
        Diff::new("created-empty.txt", None, ""),
    ]
}

/// Changes at the edges of what a diff shows: sizes past its limits (the UI draws at most 2,000
/// changed lines), Unicode, deletion, two fragments of one file, markup that must stay text and a
/// line too long for the pane.
fn cases() -> Vec<Diff> {
    let lines = |count: usize, line: &dyn Fn(usize) -> String| {
        (0..count).map(|n| format!("{}\n", line(n))).collect::<String>()
    };
    let context = |n: usize| format!("{n}: {}", "context ".repeat(20));
    vec![
        Diff::new(
            "large-context.txt",
            Some(lines(1100, &context)),
            lines(1100, &|n| if n == 550 { "updated".into() } else { context(n) }),
        ),
        Diff::new("large-addition.txt", None, lines(2_500, &|n| format!("line-{n}"))),
        Diff::new(
            "complex.txt",
            Some(lines(2_100, &|n| format!("before-{n}"))),
            lines(2_100, &|n| format!("after-{n}")),
        ),
        Diff::new("\u{65b0}\u{589e}.txt", None, "\u{4f60}\u{597d} \u{1f33f}\n\u{7b2c}\u{4e8c}\u{884c}"),
        Diff::new("deleted.txt", Some("removed\n".into()), ""),
        Diff::new("fragments.txt", Some("first old\n".into()), "first new\n"),
        Diff::new("fragments.txt", Some("second old\n".into()), "second new\n"),
        Diff::new(
            "literal.html",
            Some("<script>window.diffExecuted = true</script>\n".into()),
            "<img src=\"https://invalid.example/diff\" onerror=\"window.diffExecuted = true\">\n",
        ),
        Diff::new(
            "long.txt",
            Some(format!("old\n{}end\n", "context\n".repeat(30))),
            format!("{}\n{}new end\n", "\u{65b0}".repeat(300), "context\n".repeat(30)),
        ),
    ]
}

/// Whether `prompt` has `word`, or its plural, as a word of its own: "run" and not "truncate".
fn says(prompt: &str, word: &str) -> bool {
    prompt
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .any(|said| said == word || said.strip_suffix('s') == Some(word))
}

/// A one-pixel PNG.
const PIXEL: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

/// A piece of the agent's reply.
fn said(session: &SessionId, text: &str) -> SessionNotification {
    SessionNotification::new(
        session.clone(),
        SessionUpdate::AgentMessageChunk(ContentChunk::new(ContentBlock::Text(TextContent::new(text)))),
    )
}

/// The text the user sent.
fn text_of(request: &PromptRequest) -> String {
    request
        .prompt
        .iter()
        .filter_map(|block| match block {
            ContentBlock::Text(text) => Some(text.text.as_str()),
            _ => None,
        })
        .collect()
}

/// Test-only audit evidence outside source homes; ordinary browser flows keep no trace.
fn trace(mut record: serde_json::Value) {
    use std::io::Write;
    let Some(path) = std::env::var_os("CATCH_SMOKE_ACP_TRACE") else { return };
    record["pid"] = json!(std::process::id());
    let mut file = std::fs::OpenOptions::new().create(true).append(true).open(path).expect("smoke trace");
    writeln!(file, "{record}").expect("smoke trace append");
}
