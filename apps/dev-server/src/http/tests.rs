use super::*;

fn engine() -> (tempfile::TempDir, Arc<Engine>) {
    let data = tempfile::tempdir().unwrap();
    let fixture = serde_json::from_value(json!({ "home": "/fixture", "conversations": [] })).unwrap();
    let engine = crate::open(&fixture, data.path()).unwrap();
    crate::wait_for_sync(&engine).unwrap();
    (data, engine)
}

fn server() -> (tempfile::TempDir, Arc<Server>) {
    let data = tempfile::tempdir().unwrap();
    let fixture = serde_json::from_value(json!({ "home": "/fixture", "conversations": [] })).unwrap();
    let server = Server::start(fixture, data.path().join("store")).unwrap();
    (data, Arc::new(server))
}

fn status_of(reply: &Reply) -> u16 {
    match reply {
        Reply::Json(status, _) => *status,
        Reply::Events
        | Reply::Reset(_)
        | Reply::Call(..)
        | Reply::Control(_)
        | Reply::AgentControl(_)
        | Reply::AgentStep(_)
        | Reply::Faults(_) => 200,
    }
}

#[test]
fn opens_the_events_stream_only_for_get() {
    let (_data, engine) = engine();
    let events =
        request(&mut io::Cursor::new("GET /events HTTP/1.1\r\nHost: 127.0.0.1:4180\r\n\r\n"), &engine, 4180);
    assert!(matches!(events, Ok(Reply::Events)));
    let reset = request(
        &mut io::Cursor::new("POST /reset HTTP/1.1\r\nHost: 127.0.0.1:4180\r\nContent-Length: 0\r\n\r\n"),
        &engine,
        4180,
    );
    assert!(matches!(reset, Ok(Reply::Reset(crate::server::Start::Entered))));
    let posted = request(
        &mut io::Cursor::new("POST /events HTTP/1.1\r\nHost: 127.0.0.1:4180\r\nContent-Length: 2\r\n\r\n{}"),
        &engine,
        4180,
    );
    assert_eq!(posted.map(|reply| status_of(&reply)), Err(404));
    engine.writer.request_shutdown();
}

#[test]
fn rejects_bad_framing_and_only_accepts_object_arguments() {
    let (_data, engine) = engine();
    for (headers, body, status) in [
        ("Content-Length: bad", "", 400),
        ("Content-Length: -1", "", 400),
        ("Content-Length: 1048577", "", 413),
        ("Content-Length: 99999999999999999999999999999", "", 413),
        ("Content-Length: 2\r\nContent-Length: 2", "{}", 400),
        ("Transfer-Encoding: chunked", "", 400),
        ("Content-Length: 1", "{", 400),
        ("Content-Length: 4", "null", 400),
        ("Content-Length: 2", "[]", 400),
        ("Content-Length: 2", "{}", 200),
    ] {
        let wire = format!("POST /api/homeDir HTTP/1.1\r\nHost: 127.0.0.1:4180\r\n{headers}\r\n\r\n{body}");
        let mut input = io::Cursor::new(wire);
        let actual =
            request(&mut input, &engine, 4180).map_or_else(|status| status, |reply| status_of(&reply));
        assert_eq!(actual, status, "{headers} {body}");
    }
    let huge = format!("GET /ready HTTP/1.1\r\nHost: 127.0.0.1:4180\r\nX-Large: {}", "x".repeat(MAX_HEADERS));
    assert_eq!(request(&mut io::Cursor::new(huge), &engine, 4180).map(|reply| status_of(&reply)), Err(431));
    engine.writer.request_shutdown();
}

#[test]
fn silent_and_trickling_clients_release_their_connections() {
    let (_data, server) = server();
    for trickle in [false, true] {
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (stream, _) = listener.accept().unwrap();
        let serving = Arc::clone(&server);
        let (done, received) = std::sync::mpsc::channel();
        let worker = std::thread::spawn(move || {
            let result = respond(stream, &serving, Duration::from_millis(100));
            done.send(result).unwrap();
        });
        let started = Instant::now();
        loop {
            if let Ok(result) = received.try_recv() {
                result.unwrap();
                break;
            }
            assert!(started.elapsed() < Duration::from_secs(2), "request deadline releases the worker");
            if trickle {
                let _ = client.write_all(b"G");
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        worker.join().unwrap();
        // Closing with unread trickled bytes may reset TCP on macOS. The joined worker is the
        // invariant: neither an idle connection nor continuous input keeps it alive.
    }
    server.engine().writer.request_shutdown();
}

#[test]
fn browser_requests_require_a_loopback_host_and_matching_origin() {
    let (_data, engine) = engine();
    for headers in [
        "",
        "Host: attacker.example:4180",
        "Host: 127.0.0.1:4181",
        "Host: localhost",
        "Host: localhost:4180.evil.test",
        "Host: localhost:4180\r\nHost: localhost:4180",
        "Host: 127.0.0.1:4180\r\nOrigin: https://attacker.example",
        "Host: 127.0.0.1:4180\r\nOrigin: null",
        "Host: localhost:4180\r\nOrigin: http://localhost:4180\r\nOrigin: http://localhost:4180",
    ] {
        for (verb, path) in [("POST", "/reset"), ("GET", "/events"), ("POST", "/api/listProjects")] {
            let wire = format!("{verb} {path} HTTP/1.1\r\n{headers}\r\nContent-Length: 2\r\n\r\n{{}}");
            assert_eq!(
                request(&mut io::Cursor::new(wire), &engine, 4180).map(|reply| status_of(&reply)),
                Err(403),
                "{headers}"
            );
        }
    }
    for host in ["127.0.0.1:4180", "localhost:4180"] {
        for origin in [String::new(), format!("Origin: http://{host}\r\n")] {
            let wire = format!(
                "POST /api/listProjects HTTP/1.1\r\nhOsT: {host}\r\n{origin}Content-Length: 2\r\n\r\n{{}}"
            );
            assert_eq!(
                request(&mut io::Cursor::new(wire), &engine, 4180).map(|reply| status_of(&reply)),
                Ok(200)
            );
        }
    }
    engine.writer.request_shutdown();
}
