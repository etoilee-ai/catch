//! A bounded, single-request HTTP/1.1 transport for the loopback development server, plus the
//! server-sent events stream at `GET /events`, `POST /reset` (`/reset?first-run` for a store the
//! user has not entered, `/reset?folders-unasked` for one with no protected folder asked about),
//! which starts the store over from the fixture for the next browser test,
//! `POST /control`, which holds, delays or fails one method (`crate::controls`),
//! `POST /control/agent`, which tells the scripted agent how to answer (`crate::agent`),
//! `POST /control/agent/step`, which hands the scripted agent's stepped turn its next updates, and
//! `POST /control/faults`, which makes agent files unreadable or isolated and names a failure the
//! engine reports (`crate::faults`).

mod access;
mod connections;
mod rejections;

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::mpsc::RecvTimeoutError;
use std::time::{Duration, Instant};

use catch_domain::SyncState;
use serde_json::{Value, json};

use crate::events::Announcement;
use crate::reads::{self, Engine};
use crate::server::Server;
use crate::writes;

const MAX_BODY: usize = 1 << 20;
const MAX_HEADERS: usize = 16 << 10;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(5);
/// A comment line this often keeps an idle events stream open through proxies.
const KEEPALIVE: Duration = Duration::from_secs(15);

enum Reply {
    Json(u16, Value),
    Events,
    /// Start over from the fixture.
    Reset(crate::server::Start),
    /// Answer `method` with `args`, as its control says.
    Call(String, Value),
    Control(crate::controls::Request),
    AgentControl(crate::agent::Request),
    AgentStep(crate::agent::Step),
    Faults(crate::faults::Request),
}

pub fn serve(listener: &TcpListener, server: &Arc<Server>) -> io::Result<()> {
    let rejections = rejections::Rejections::start()?;
    let connections = connections::Connections::default();
    for stream in listener.incoming().flatten() {
        let Some(permit) = connections.take() else {
            rejections.enqueue(stream);
            continue;
        };
        let server = Arc::clone(server);
        let spawned = std::thread::Builder::new().name("dev-http".into()).spawn(move || {
            let _permit = permit;
            if let Err(err) = respond(stream, &server, REQUEST_TIMEOUT) {
                eprintln!("catch-dev-server: {err}");
            }
        });
        if let Err(err) = spawned {
            eprintln!("catch-dev-server: could not start connection: {err}");
        }
    }
    Ok(())
}

// Refresh the remaining timeout on every socket read so trickling input cannot extend the deadline.
struct RequestStream {
    stream: TcpStream,
    deadline: Instant,
}

impl Read for RequestStream {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let remaining = self
            .deadline
            .checked_duration_since(Instant::now())
            .filter(|remaining| !remaining.is_zero())
            .ok_or_else(|| io::Error::from(io::ErrorKind::TimedOut))?;
        self.stream.set_read_timeout(Some(remaining))?;
        self.stream.read(buf)
    }
}

fn line(reader: &mut impl BufRead, remaining: &mut usize) -> Result<String, u16> {
    let mut text = String::new();
    let count = reader.take(*remaining as u64).read_line(&mut text).map_err(|_| 400u16)?;
    *remaining -= count;
    if !text.ends_with("\r\n") {
        return Err(if *remaining == 0 { 431 } else { 400 });
    }
    Ok(text)
}

fn request(reader: &mut impl BufRead, engine: &Engine, port: u16) -> Result<Reply, u16> {
    let mut remaining = MAX_HEADERS;
    let request_line = line(reader, &mut remaining)?;
    let parts: Vec<_> = request_line.split_whitespace().collect();
    let [verb, path, "HTTP/1.1"] = parts.as_slice() else { return Err(400) };
    let mut length = None;
    let mut access = access::Access::default();
    loop {
        let header = line(reader, &mut remaining)?;
        if header == "\r\n" {
            break;
        }
        let (name, value) = header.trim_end().split_once(':').ok_or(400u16)?;
        access.header(name, value)?;
        if name.eq_ignore_ascii_case("transfer-encoding") {
            return Err(400);
        }
        if name.eq_ignore_ascii_case("content-length") {
            let value = value.trim();
            if length.is_some() || value.is_empty() || !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(400);
            }
            let parsed = value.parse::<u64>().map_err(|_| 413u16)?;
            if parsed > MAX_BODY as u64 {
                return Err(413);
            }
            length = Some(parsed as usize);
        }
    }
    access.validate(port)?;
    if *verb == "GET" && *path == "/ready" {
        return Ok(match engine.writer.state() {
            SyncState::Synced { .. } | SyncState::SyncedWithErrors { .. } => Reply::Json(200, json!("ready")),
            state @ SyncState::Failed { .. } => Reply::Json(500, json!(state)),
            _ => Reply::Json(503, json!("syncing")),
        });
    }
    if *verb == "GET" && *path == "/events" {
        return Ok(Reply::Events);
    }
    if *verb == "POST" {
        use crate::server::Start;
        let start = match *path {
            "/reset?markdown-library" => Some(Start::MarkdownLibrary),
            "/reset?cli-maintenance" => Some(Start::CliMaintenance),
            "/reset" => Some(Start::Entered),
            "/reset?first-run" => Some(Start::FirstRun),
            "/reset?folders-unasked" => Some(Start::FoldersUnasked),
            _ => None,
        };
        if let Some(start) = start {
            return Ok(Reply::Reset(start));
        }
    }
    let method = match *path {
        "/control" | "/control/agent" | "/control/agent/step" | "/control/faults" => None,
        path => Some(path.strip_prefix("/api/").ok_or(404u16)?),
    };
    if *verb != "POST" {
        return Err(404);
    }
    let mut body = vec![0; length.ok_or(400u16)?];
    reader.read_exact(&mut body).map_err(|_| 400u16)?;
    let args: Value = serde_json::from_slice(&body).map_err(|_| 400u16)?;
    if !args.is_object() {
        return Err(400);
    }
    Ok(match method {
        Some(method) => Reply::Call(method.to_owned(), args),
        None if *path == "/control" => Reply::Control(control(args)?),
        None if *path == "/control/faults" => Reply::Faults(control(args)?),
        None if *path == "/control/agent/step" => Reply::AgentStep(control(args)?),
        None => Reply::AgentControl(control(args)?),
    })
}

fn control<T: serde::de::DeserializeOwned>(args: Value) -> Result<T, u16> {
    serde_json::from_value(args).map_err(|_| 400)
}

/// What the engine answers `method` with `args`, or the error its control fails it with.
fn call(server: &Server, method: &str, args: &Value) -> Value {
    if let Some(error) = server.controls().before(method) {
        return json!({ "error": error });
    }
    let engine = server.engine();
    if let Some(answer) = server.faults().answer(&engine, method) {
        return answer;
    }
    let answer = crate::chats::answer(&engine, method, args)
        .or_else(|| writes::answer(&engine, method, args))
        .or_else(|| crate::skills::answer(&engine, method, args))
        .or_else(|| crate::terminal_command::answer(&engine, method, args))
        .unwrap_or_else(|| reads::answer(&engine, method, args));
    match answer {
        Ok(value) => json!({ "ok": value }),
        Err(error) => json!({ "error": error }),
    }
}

fn respond(mut stream: TcpStream, server: &Server, timeout: Duration) -> io::Result<()> {
    stream.set_write_timeout(Some(timeout))?;
    let mut reader =
        BufReader::new(RequestStream { stream: stream.try_clone()?, deadline: Instant::now() + timeout });
    let (status, body) = match request(&mut reader, &server.engine(), stream.local_addr()?.port()) {
        Ok(Reply::Events) => return stream_events(stream, server),
        Ok(Reply::Reset(start)) => match server.reset(start) {
            Ok(()) => (200, json!("reset")),
            Err(err) => (500, json!(err.to_string())),
        },
        Ok(Reply::Json(status, body)) => (status, body),
        Ok(Reply::Call(method, args)) => (200, call(server, &method, &args)),
        Ok(Reply::Control(control)) => match server.controls().set(control) {
            Ok(()) => (200, json!("set")),
            Err(err) => (400, json!(err)),
        },
        Ok(Reply::AgentControl(control)) => match server.control_agent(control) {
            Ok(()) => (200, json!("set")),
            Err(err) => (500, json!(err.to_string())),
        },
        Ok(Reply::AgentStep(step)) => match server.step_agent(&step) {
            Ok(()) => (200, json!("set")),
            Err(err) => (500, json!(err.to_string())),
        },
        Ok(Reply::Faults(faults)) => match server.set_faults(faults) {
            Ok(()) => (200, json!("set")),
            Err(err) => (409, json!(err)),
        },
        Err(status) => (status, json!("invalid request")),
    };
    let body = body.to_string();
    write!(
        stream,
        "HTTP/1.1 {status} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        if status == 200 { "OK" } else { "Error" },
        body.len(),
    )?;
    stream.flush()
}

/// Writes each change the writer announces as a `data:` event, and each change to a live chat as
/// a `chat` event, until the browser goes away.
fn stream_events(mut stream: TcpStream, server: &Server) -> io::Result<()> {
    // Listening before the headers go out, so no announcement falls between the two. The first
    // comment goes out at once: a proxy may hold the headers until body bytes arrive, and the
    // browser opens the stream, which edits wait for, only when it sees them.
    let announcements = server.events().subscribe();
    write!(
        stream,
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: keep-alive\r\n\r\n: listening\n\n"
    )?;
    stream.flush()?;
    loop {
        let sent = match announcements.recv_timeout(KEEPALIVE) {
            Ok(Announcement::Data(data)) => write!(stream, "data: {data}\n\n"),
            Ok(Announcement::Chat) => write!(stream, "event: chat\ndata: {{}}\n\n"),
            Err(RecvTimeoutError::Timeout) => write!(stream, ": keepalive\n\n"),
            Err(RecvTimeoutError::Disconnected) => return Ok(()),
        };
        match sent.and_then(|()| stream.flush()) {
            // The browser closed the page or reconnected; the stream ends with it.
            Err(err) if matches!(err.kind(), io::ErrorKind::BrokenPipe | io::ErrorKind::ConnectionReset) => {
                return Ok(());
            }
            result => result?,
        }
    }
}

#[cfg(test)]
mod tests;
