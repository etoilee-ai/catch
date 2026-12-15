//! When a sync last read every file of each agent. Every search says it, so that an agent trusts
//! an empty result for a source only as far as that time (ADR-0015 §5).

use catch_domain::{HostEnv, Millis};
use catch_store::Reader;
use serde::Serialize;

/// Each agent this build reads, in the registry's order, with when a sync last read every file of
/// it; none when no sync stored that time.
pub(crate) struct CompleteReads(Vec<(String, Option<Millis>)>);

/// `--json`: an agent, and when a sync last read every file of it, `null` when that is unknown.
#[derive(Serialize)]
pub(crate) struct CompleteRead<'a> {
    agent: &'a str,
    last_complete_sync: Option<String>,
}

impl CompleteReads {
    pub(crate) fn read(reader: &Reader, host: &HostEnv) -> anyhow::Result<Self> {
        let mut stored = reader.complete_reads()?;
        let agents = catch_registry::adapters(host).into_iter().map(|adapter| {
            let at = stored.remove(adapter.id.as_str());
            (adapter.id.0, at)
        });
        Ok(Self(agents.collect()))
    }

    /// `last complete sync: claude-code 2026-12-07 16:20Z, codex unknown`.
    pub(crate) fn notice(&self) -> String {
        let each: Vec<String> = self
            .0
            .iter()
            .map(|(agent, at)| match at {
                Some(_) => format!("{agent} {}", crate::format_time(*at)),
                None => format!("{agent} unknown"),
            })
            .collect();
        format!("last complete sync: {}", each.join(", "))
    }

    pub(crate) fn json(&self) -> Vec<CompleteRead<'_>> {
        let each = self
            .0
            .iter()
            .map(|(agent, at)| CompleteRead { agent, last_complete_sync: crate::json::time(*at) });
        each.collect()
    }
}

#[cfg(test)]
mod tests {
    use super::CompleteReads;

    #[test]
    fn an_agent_no_sync_read_in_full_is_unknown() {
        let reads =
            CompleteReads(vec![("claude-code".into(), Some(1_796_660_000_000)), ("codex".into(), None)]);
        assert_eq!(reads.notice(), "last complete sync: claude-code 2026-12-07 16:13Z, codex unknown");
        let json = serde_json::to_string(&reads.json()).unwrap();
        assert_eq!(
            json,
            r#"[{"agent":"claude-code","last_complete_sync":"2026-12-07T16:13:20.000Z"},{"agent":"codex","last_complete_sync":null}]"#
        );
    }
}
