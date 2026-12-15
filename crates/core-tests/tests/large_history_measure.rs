//! Opt-in generated corpora; no user records are retained in fixtures.
use std::io::Write;
use std::time::Instant;

use catch_domain::{Cursor, FileRole, Fingerprint, HostEnv};
use catch_engine::history;
use serde_json::json;

#[test]
#[ignore = "generates a 300 MiB source; run explicitly for history measurements"]
fn measure_large_history() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("rollout.jsonl");
    let adapters = catch_registry::adapters(&HostEnv { home: dir.path().join("home"), ..Default::default() });
    let adapter = adapters.iter().find(|adapter| adapter.id.as_str() == "codex").unwrap();
    let header = json!({"type":"session_meta", "payload":{"id":"large", "cwd":dir.path()}}).to_string();
    let mut file = std::io::BufWriter::new(std::fs::File::create(&path).unwrap());
    writeln!(file, "{header}").unwrap();
    let worst = std::env::var_os("CATCH_HISTORY_WORST").is_some();
    if worst {
        let payload = "x".repeat(63 * 1024 * 1024);
        for i in 0..5 {
            writeln!(
                file,
                "{}",
                json!({"type":"response_item", "payload":{
                "type":"function_call_output", "call_id":format!("t{i}"), "output":payload}})
            )
            .unwrap();
        }
    } else {
        let image = format!("data:image/png;base64,{}", "A".repeat(8 * 1024 * 1024));
        for i in 0..30 {
            writeln!(
                file,
                "{}",
                json!({"type":"event_msg", "payload":{
                "type":"user_message", "message":format!("image {i}"), "images":[image]}})
            )
            .unwrap();
        }
        let output = "x".repeat(7864);
        for i in 0..8000 {
            writeln!(
                file,
                "{}",
                json!({"type":"response_item", "payload":{
                "type":"function_call_output", "call_id":format!("t{i}"), "output":output}})
            )
            .unwrap();
        }
    }
    file.flush().unwrap();
    drop(file);
    let mut writer = catch_store::Writer::open(&dir.path().join("data")).unwrap();
    let cursor = Cursor {
        offset: 0,
        size: 0,
        modified: 0,
        compressed: false,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
    };
    writer
        .append(
            catch_store::FileKey { agent: "codex", path: path.to_str().unwrap() },
            FileRole::Main,
            &cursor,
            std::slice::from_ref(&header),
            1,
        )
        .unwrap();
    let work = writer.reader().pending_index_work().unwrap().remove(0);
    writer.apply_index(&work, &[(0, adapter.parser.parse(&header))], 1).unwrap();
    let cache = history::HistoryCache::default();
    let start = Instant::now();
    let view = cache.read_scoped(&adapters, writer.reader(), "codex", "large", None).unwrap();
    let read_ms = start.elapsed().as_secs_f64() * 1000.;
    assert!(view.source_available && view.notice.is_none());
    let start = Instant::now();
    let ipc = serde_json::to_vec(&view).unwrap();
    println!(
        "worst={worst} source_bytes={} entries={} entry_bytes={} read_ms={read_ms:.2} ipc_bytes={} serialize_ms={:.2}",
        std::fs::metadata(&path).unwrap().len(),
        view.entries.len(),
        view.entries.iter().map(catch_domain::ChatEntry::memory_bytes).sum::<usize>(),
        ipc.len(),
        start.elapsed().as_secs_f64() * 1000.
    );
    let start = Instant::now();
    let refreshed = cache.read_scoped(&adapters, writer.reader(), "codex", "large", None).unwrap();
    let cached_ms = start.elapsed().as_secs_f64() * 1000.;
    let start = Instant::now();
    let refresh_ipc = serde_json::to_vec(&refreshed).unwrap();
    println!(
        "cached_read_ms={cached_ms:.2} cached_serialize_ms={:.2}",
        start.elapsed().as_secs_f64() * 1000.
    );
    let catch_domain::ChatHistoryResponse::Changed { revision, .. } =
        history::conditional_response(refreshed, None)
    else {
        panic!()
    };
    let start = Instant::now();
    let refreshed = cache.read_scoped(&adapters, writer.reader(), "codex", "large", None).unwrap();
    let response = history::conditional_response(refreshed, Some(&revision));
    let response_ipc = serde_json::to_vec(&response).unwrap();
    println!(
        "conditional_refresh_ms={:.2} conditional_ipc_bytes={}",
        start.elapsed().as_secs_f64() * 1000.,
        response_ipc.len()
    );
    if let Some(output) = std::env::var_os("CATCH_HISTORY_MEASUREMENT_JSON") {
        std::fs::write(output, &refresh_ipc).unwrap();
    }
    if let Ok(status) = std::fs::read_to_string("/proc/self/status") {
        println!("{}", status.lines().find(|line| line.starts_with("VmHWM:")).unwrap_or(""));
    }
    drop(writer);
    dir.close().unwrap();
}
