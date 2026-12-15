//! A parser change reaches conversations already archived only when its adapter raises
//! `PARSE_VERSION` (crates/adapters/AGENTS.md): the engine then parses that agent's archive again.
//! Against `--base`, a fixture snapshot whose parsed record (events, session, time, working
//! directory, branch or agent version) changed for an archived record that did not change requires
//! a higher version. A changed archived record is a change of the reduction (`STRIP_VERSION`),
//! which leaves records already archived as they are.

use std::collections::{BTreeMap, VecDeque};

use serde_json::Value;

use crate::{Ctx, process};

const ADAPTERS: &str = "crates/adapters/";
/// What the fixture summaries record of each parsed record: what the index keeps of it.
const PARSED: [&str; 7] = ["events", "session", "at", "cwd", "git_branch", "agent_version", "input"];

pub fn check(ctx: &Ctx) -> Result<(), String> {
    let Some(base) = &ctx.base else {
        return Ok(());
    };
    let mut snapshots: BTreeMap<String, Vec<String>> = BTreeMap::new();
    for path in process::repo_files(&ctx.root)? {
        if let Some(adapter) = snapshot_adapter(&path) {
            snapshots.entry(adapter.to_owned()).or_default().push(path);
        }
    }
    let mut problems = Vec::new();
    for (adapter, paths) in snapshots {
        let lib = format!("{ADAPTERS}{adapter}/src/lib.rs");
        let now = std::fs::read_to_string(ctx.root.join(&lib)).map_err(|err| format!("{lib}: {err}"))?;
        // An adapter new on this branch has no archive to parse again.
        let Some(before) = process::file_at(&ctx.root, base, &lib)? else {
            continue;
        };
        let before = version(&before).map_err(|error| format!("{base}:{lib}: {error}"))?;
        let now = version(&now).map_err(|error| format!("{lib}: {error}"))?;
        if now > before {
            continue;
        }
        for path in paths {
            let Some(old) = process::file_at(&ctx.root, base, &path)? else { continue };
            let new =
                std::fs::read_to_string(ctx.root.join(&path)).map_err(|err| format!("{path}: {err}"))?;
            if let Some(record) = parse_changed(&old, &new).map_err(|err| format!("{path}: {err}"))? {
                problems.push(format!(
                    "{path}: the parser output changed for an unchanged archived record ({record}); \
                     raise PARSE_VERSION in {lib} above {before}"
                ));
            }
        }
    }
    if problems.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{}\nArchived conversations are parsed again only when PARSE_VERSION rises; see crates/adapters/AGENTS.md.",
            problems.join("\n")
        ))
    }
}

/// The adapter a fixture snapshot belongs to: `crates/adapters/<adapter>/tests/snapshots/*.snap`.
fn snapshot_adapter(path: &str) -> Option<&str> {
    let rest = path.strip_prefix(ADAPTERS)?;
    let (adapter, file) = rest.split_once("/tests/snapshots/")?;
    (file.ends_with(".snap") && !adapter.contains('/') && !file.contains('/')).then_some(adapter)
}

fn version(source: &str) -> Result<u32, String> {
    let parsed = syn::parse_file(source).map_err(|error| error.to_string())?;
    let mut versions = parsed.items.iter().filter_map(|item| match item {
        syn::Item::Const(item) if item.ident == "PARSE_VERSION" => Some(item),
        _ => None,
    });
    if let (Some(item), None) = (versions.next(), versions.next())
        && matches!(item.vis, syn::Visibility::Public(_))
        && matches!(item.ty.as_ref(), syn::Type::Path(ty) if ty.path.is_ident("u32"))
        && let syn::Expr::Lit(syn::ExprLit { lit: syn::Lit::Int(number), .. }) = item.expr.as_ref()
    {
        return number.base10_parse().map_err(|error| error.to_string());
    }
    Err("declare a single `pub const PARSE_VERSION: u32` initialized by an integer literal".into())
}

/// The first record, as `file #index`, whose archived form is the same in both snapshots and whose
/// parsed record differs.
fn parse_changed(before: &str, now: &str) -> Result<Option<String>, String> {
    let (before, now) = (records(before)?, records(now)?);
    for (file, old) in &before {
        let Some(new) = now.get(file) else { continue };
        let mut by_record: BTreeMap<String, VecDeque<&Value>> = BTreeMap::new();
        for record in old {
            by_record.entry(archived_key(record)?).or_default().push_back(record);
        }
        for (index, record) in new.iter().enumerate() {
            let matched = by_record.get_mut(&archived_key(record)?).and_then(VecDeque::pop_front);
            if matched.is_some_and(|old| PARSED.iter().any(|key| old[key] != record[key])) {
                return Ok(Some(format!("{file} #{index}")));
            }
        }
    }
    Ok(None)
}

/// The archived content identifies a record independently of its position or object key order.
fn archived_key(record: &Value) -> Result<String, String> {
    let mut archived = record.get("archived").ok_or("snapshot record has no archived content")?.clone();
    archived.sort_all_objects();
    Ok(archived.to_string())
}

/// The records of an insta snapshot of the fixture summary, by file.
fn records(snapshot: &str) -> Result<BTreeMap<String, Vec<Value>>, String> {
    let body = snapshot.splitn(3, "---\n").nth(2).ok_or("not an insta snapshot")?;
    let summary: Vec<Value> = serde_json::from_str(body).map_err(|err| err.to_string())?;
    Ok(summary
        .into_iter()
        .filter_map(|file| {
            let name = file["file"].as_str()?.to_owned();
            Some((name, file["records"].as_array()?.clone()))
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot(records: &str) -> String {
        format!(
            "---\nsource: tests/fixtures.rs\nexpression: summary\n---\n[{{\"file\": \"a.jsonl\", \"records\": {records}}}]"
        )
    }

    #[test]
    fn a_new_parse_of_the_same_archived_record_is_a_parser_change() {
        let before = snapshot(r#"[{"archived": {"t": 1}, "events": [], "session": "s"}]"#);
        let parsed = snapshot(r#"[{"archived": {"t": 1}, "events": [{"Prompt": "hi"}], "session": "s"}]"#);
        let session = snapshot(r#"[{"archived": {"t": 1}, "events": [], "session": "t"}]"#);
        let cwd = snapshot(r#"[{"archived": {"t": 1}, "events": [], "session": "s", "cwd": "/work/b"}]"#);
        let stripped = snapshot(r#"[{"archived": {"t": 2}, "events": [{"Prompt": "hi"}], "session": "s"}]"#);
        let added = snapshot(
            r#"[{"archived": {"t": 1}, "events": [], "session": "s"}, {"archived": {}, "events": [], "session": "s"}]"#,
        );
        assert_eq!(parse_changed(&before, &parsed).unwrap().as_deref(), Some("a.jsonl #0"));
        assert_eq!(parse_changed(&before, &session).unwrap().as_deref(), Some("a.jsonl #0"));
        assert_eq!(parse_changed(&before, &cwd).unwrap().as_deref(), Some("a.jsonl #0"));
        assert_eq!(parse_changed(&before, &stripped).unwrap(), None);
        assert_eq!(parse_changed(&before, &added).unwrap(), None);
        assert_eq!(parse_changed(&before, &before).unwrap(), None);
    }

    #[test]
    fn an_inserted_record_does_not_hide_a_changed_parse() {
        let before =
            snapshot(r#"[{"archived": {"t": 1}, "events": []}, {"archived": {"t": 2}, "events": []}]"#);
        let shifted = snapshot(
            r#"[{"archived": {"t": 1}, "events": []}, {"archived": {"t": 3}, "events": []}, {"archived": {"t": 2}, "events": ["changed"]}]"#,
        );
        assert_eq!(parse_changed(&before, &shifted).unwrap().as_deref(), Some("a.jsonl #2"));
    }

    #[test]
    fn duplicate_archived_records_keep_their_occurrences() {
        let before = snapshot(
            r#"[{"archived": {"t": 1}, "events": []}, {"archived": {"t": 1}, "events": ["changed"]}]"#,
        );
        let after = snapshot(
            r#"[{"archived": {"t": 1}, "events": []}, {"archived": {"t": 2}, "events": []}, {"archived": {"t": 1}, "events": []}]"#,
        );
        assert_eq!(parse_changed(&before, &after).unwrap().as_deref(), Some("a.jsonl #2"));
    }

    #[test]
    fn a_provenance_change_requires_replay_even_when_the_words_and_events_are_unchanged() {
        let before = snapshot(r#"[{"archived":{"type":"user"},"events":[],"input":{"origin":"unknown"}}]"#);
        let after = snapshot(r#"[{"archived":{"type":"user"},"events":[],"input":{"origin":"automated"}}]"#);
        assert_eq!(parse_changed(&before, &after).unwrap().as_deref(), Some("a.jsonl #0"));
    }

    #[test]
    fn versions_and_snapshot_owners_are_read_from_their_conventional_places() {
        assert_eq!(version("/// doc\npub const PARSE_VERSION: u32 = 3;\n").unwrap(), 3);
        assert_eq!(version("pub const PARSE_VERSION:\n u32 = 1_234;").unwrap(), 1234);
        assert!(version("const STRIP_VERSION: u32 = 2;").is_err());
        assert_eq!(
            snapshot_adapter("crates/adapters/codex/tests/snapshots/fixtures__codex-1.snap"),
            Some("codex")
        );
        assert_eq!(snapshot_adapter("crates/adapters/codex/tests/fixtures.rs"), None);
        assert_eq!(snapshot_adapter("crates/store/tests/snapshots/x.snap"), None);
    }
}
