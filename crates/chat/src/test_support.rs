//! Stores with conversations in them, and chats over the real adapters, for this crate's tests.

use std::path::Path;

use catch_domain::{Cursor, Event, FileRole, Fingerprint, HostEnv, ParsedRecord};
use catch_source::SourceAdapter;
use catch_store::{FileKey, Writer};

use crate::Chats;

/// Archives and indexes a conversation of `records`, one archived line each, in a file of its own.
pub fn add_records(writer: &mut Writer, session_id: &str, records: &[ParsedRecord]) {
    let path = format!("/{session_id}.jsonl");
    let key = FileKey { agent: "claude-code", path: &path };
    let cursor = Cursor {
        offset: 1,
        fingerprint: Fingerprint { head_len: 0, head: 0, tail_len: 0, tail: 0 },
        size: 1,
        modified: 0,
        compressed: false,
    };
    writer.append(key, FileRole::Main, &cursor, &vec!["{}".to_owned(); records.len()], 1).unwrap();
    for work in writer.reader().pending_index_work().unwrap() {
        let parsed: Vec<_> = (work.from_seq..).zip(records.iter().cloned()).collect();
        let next = work.from_seq + parsed.len() as u64;
        writer.apply_index(&work, &parsed, next).unwrap();
    }
}

/// Archives and indexes a conversation with one prompt that ran in `cwd`.
pub fn add(writer: &mut Writer, session_id: &str, cwd: &Path) {
    let record = ParsedRecord {
        session_id: Some(session_id.to_owned()),
        at: Some(1),
        cwd: Some(cwd.to_string_lossy().into_owned()),
        events: vec![Event::Prompt { text: format!("prompt of {session_id}") }],
        ..Default::default()
    };
    add_records(writer, session_id, &[record]);
}

/// Chats that start agents the way their own adapters describe, with the adapters to pass it.
pub fn chats(host: HostEnv, resources: &Path) -> (Chats, [SourceAdapter; 2]) {
    let adapters = [catch_adapter_claude_code::adapter(&host), catch_adapter_codex::adapter(&host)];
    (Chats::new(host, resources.to_path_buf(), || {}), adapters)
}

/// Exercise the same normalized context as capabilities and maintenance before configuring ACP.
pub fn cli_config(
    host: &HostEnv,
    resources: &Path,
    adapter: &SourceAdapter,
    launch: &catch_source::acp::AcpLaunch,
) -> Result<crate::launch::Config, crate::ChatError> {
    let chats = Chats::new(host.clone(), resources.into(), || {});
    let snapshot = chats.maintenance_snapshot(std::slice::from_ref(adapter))?;
    crate::launch::config(&snapshot, resources, adapter, launch)
}
