//! Live chat through the development server's HTTP routes: the server's catch-chat starts
//! catch-fake-acp-agent, reopens a recorded conversation and hands the turn's end to the writer,
//! and a reset with a chat open starts over.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

use serde_json::{Value, json};

const SESSION: &str = "00000000-0000-4000-8000-000000000003";

struct Server {
    child: Child,
    port: u16,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn start() -> Server {
    let fixture = concat!(env!("CARGO_MANIFEST_DIR"), "/../../fixtures/engine-preview/agent-home.json");
    let mut child = Command::new(env!("CARGO_BIN_EXE_catch-dev-server"))
        .args(["--fixture", fixture, "--port", "0"])
        .env("CODEX_PATH", "/inherited/codex")
        .stderr(Stdio::piped())
        .spawn()
        .expect("the server starts");
    let mut line = String::new();
    BufReader::new(child.stderr.take().expect("piped stderr"))
        .read_line(&mut line)
        .expect("the server says where it listens");
    let port =
        line.trim().rsplit(':').next().and_then(|port| port.parse().ok()).expect("the server says its port");
    Server { child, port }
}

fn http(port: u16, method: &str, path: &str, body: &str) -> Value {
    let mut stream = TcpStream::connect(("127.0.0.1", port)).expect("the server listens");
    // A reset can await both shutdowns and the next fixture sync.
    stream.set_read_timeout(Some(Duration::from_secs(60))).expect("set reply timeout");
    stream.set_write_timeout(Some(Duration::from_secs(5))).expect("set request timeout");
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\nHost: localhost:{port}\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
    .expect("the request is sent");
    read_reply(BufReader::new(stream), path)
}

fn read_reply(mut stream: impl BufRead, path: &str) -> Value {
    // A live agent can outlast the request. The server frames JSON by byte count.
    let mut length = None;
    for line in stream.by_ref().lines() {
        let line = line.unwrap_or_else(|err| panic!("{path} headers: {err}"));
        if line.is_empty() {
            break;
        }
        if let Some((name, value)) = line.split_once(':')
            && name.eq_ignore_ascii_case("content-length")
        {
            length = Some(value.trim().parse::<usize>().expect("numeric Content-Length"));
        }
    }
    let mut body = vec![0; length.expect("the server sends Content-Length")];
    stream.read_exact(&mut body).unwrap_or_else(|err| panic!("{path} body: {err}"));
    serde_json::from_slice(&body).expect("a JSON answer")
}

#[test]
fn a_complete_reply_does_not_wait_for_the_socket_to_close() {
    let listener = std::net::TcpListener::bind(("127.0.0.1", 0)).unwrap();
    let client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
    client.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    let (mut server, _) = listener.accept().unwrap();
    server.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\n\"ready\"").unwrap();
    assert_eq!(read_reply(BufReader::new(client), "/ready"), json!("ready"));
    drop(server);
}

fn call(server: &Server, method: &str, args: &Value) -> Value {
    let reply = http(server.port, "POST", &format!("/api/{method}"), &args.to_string());
    assert!(reply.get("error").is_none(), "{method}: {reply}");
    reply["ok"].clone()
}

fn until(what: &str, mut test: impl FnMut() -> Option<Value>) -> Value {
    let deadline = Instant::now() + Duration::from_secs(20);
    loop {
        if let Some(found) = test() {
            return found;
        }
        assert!(Instant::now() < deadline, "{what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

#[test]
fn a_reopened_conversation_answers_by_script_and_its_turn_reaches_what_needs_the_user() {
    let server = start();
    until("the first sync", || {
        (http(server.port, "GET", "/ready", "") == json!("ready")).then_some(Value::Null)
    });
    let agents = call(&server, "chatCapabilities", &json!({}));
    assert_eq!(agents[0]["agent"], json!("claude-code"));
    assert_eq!(agents[0]["available"], json!(true), "{agents}");

    let opened = call(&server, "chatOpen", &json!({ "agent": "claude-code", "sessionId": SESSION }));
    let runtime = opened["runtime_id"].clone();
    let snapshot = || call(&server, "chatSnapshot", &json!({ "runtimeId": runtime }));
    until("the conversation reopens", || (snapshot()["phase"] == json!("ready")).then_some(Value::Null));
    assert_eq!(snapshot()["can_steer"], json!(false));
    call(&server, "chatPrompt", &json!({ "runtimeId": runtime, "text": "hello" }));
    until("the scripted reply", || {
        let entries = snapshot()["entries"].as_array().cloned().unwrap_or_default();
        entries
            .iter()
            .any(|entry| entry["text"] == json!("Received. This is the scripted reply to: hello"))
            .then_some(Value::Null)
    });
    // The writer records how the turn ended, so 要处理 lists it once it is over.
    until("the ended turn in 要处理", || {
        let listed = call(&server, "attentionList", &json!({}));
        listed
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["session_id"] == json!(SESSION))
            .and_then(|item| (item["state"]["kind"] == json!("finished")).then(|| item.clone()))
    });

    // A cancel ends the turn it arrives in, and no later one.
    let phase = || snapshot()["phase"].clone();
    call(&server, "chatPrompt", &json!({ "runtimeId": runtime, "text": "hello again" }));
    call(&server, "chatCancel", &json!({ "runtimeId": runtime }));
    until("the cancelled reply ends", || (phase() == json!("ready")).then_some(Value::Null));
    call(&server, "chatPrompt", &json!({ "runtimeId": runtime, "text": "wait for me" }));
    until("the agent works", || (phase() == json!("running")).then_some(Value::Null));
    std::thread::sleep(Duration::from_millis(500));
    assert_eq!(phase(), json!("running"), "the earlier cancel does not end this turn");
    call(&server, "chatCancel", &json!({ "runtimeId": runtime }));
    until("the waiting turn ends", || (phase() == json!("ready")).then_some(Value::Null));

    assert_eq!(http(server.port, "POST", "/reset", ""), json!("reset"), "a reset stops the open chat");
    assert_eq!(call(&server, "chatList", &json!({})), json!([]));
}

#[test]
fn idle_event_streams_share_the_connection_limit() {
    let server = start();
    let mut streams = Vec::new();
    for _ in 0..32 {
        let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
        stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        write!(stream, "GET /events HTTP/1.1\r\nHost: localhost:{}\r\n\r\n", server.port).unwrap();
        let mut reader = BufReader::new(stream);
        let mut status = String::new();
        reader.read_line(&mut status).unwrap();
        assert!(status.starts_with("HTTP/1.1 200"), "{status}");
        streams.push(reader);
    }
    let mut stream = TcpStream::connect(("127.0.0.1", server.port)).unwrap();
    stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    write!(
        stream,
        "POST /reset HTTP/1.1\r\nHost: localhost:{}\r\nContent-Length: 2\r\n\r\n{{}}",
        server.port
    )
    .unwrap();
    let mut rejected = String::new();
    stream.read_to_string(&mut rejected).unwrap();
    assert!(rejected.starts_with("HTTP/1.1 503"), "{rejected}");
}

#[test]
fn shared_chat_services_redact_handoffs_and_refuse_unobserved_files() {
    let server = start();
    until("the first sync", || {
        (http(server.port, "GET", "/ready", "") == json!("ready")).then_some(Value::Null)
    });
    let text = "API_TOKEN=secretvalue123";
    let redacted = call(&server, "chatRedact", &json!({ "text": text }));
    assert!(!redacted["markdown"].as_str().unwrap().contains("secretvalue123"));
    assert_eq!(redacted["masked"], 1);
    let prepared = call(
        &server,
        "chatPrepareHandoff",
        &json!({
            "agent": "claude-code", "sessionId": SESSION, "target": "codex",
            "text": { "context": text, "instruction": "continue" }, "workingDirectory": null,
        }),
    );
    assert!(!prepared["markdown"].as_str().unwrap().contains("secretvalue123"));
    call(&server, "chatDiscardHandoff", &json!({ "id": prepared["id"] }));
    let discarded =
        http(server.port, "POST", "/api/chatStartHandoff", &json!({ "id": prepared["id"] }).to_string());
    assert!(discarded.get("error").is_some(), "a discarded preview cannot start: {discarded}");
    assert_eq!(call(&server, "chatRelays", &json!({})), json!([]));

    let history = call(&server, "chatHistory", &json!({ "agent": "claude-code", "sessionId": SESSION }));
    let reference = http(
        server.port,
        "POST",
        "/api/chatReferencePreview",
        &json!({
            "scope": { "agent": "claude-code", "session_id": SESSION, "cwd": history["history"]["cwd"] },
            "entryId": history["history"]["entries"][0]["id"], "target": "unobserved.txt", "kind": "link",
        })
        .to_string(),
    );
    assert_eq!(
        reference["error"],
        json!({"kind":"chat_reference", "reason":{"code":"reference_changed"}}),
        "{reference}"
    );
    assert_eq!(call(&server, "damagedCopiesKept", &json!({})), false);
    let recovery = http(server.port, "POST", "/api/recoverFromBackups", "{}");
    assert_eq!(recovery["error"]["kind"], "no_recovery");
}
