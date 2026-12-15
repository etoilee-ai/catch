//! The scripted agent the live chats start instead of the adapters and CLIs Catch bundles: copies
//! of `catch-fake-acp-agent` in the server's directory, one adapter and one CLI per agent, and the
//! file beside them that tells each connection how to answer until the next reset (ADR-0013), and
//! the updates a test hands a stepped turn, one step at a time (`fake-agent-steps.jsonl`).

#[cfg(unix)]
pub mod maintenance;

use std::path::{Path, PathBuf};

use serde::Deserialize;
use serde_json::json;

/// Each request replaces the opening state: omitting `open` lets conversations open again.
/// Named CLIs are removed until reset; omitting `missingCli` or sending an empty list restores none.
#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Request {
    /// `occupied` (another app is writing the conversation) or `login_required`.
    open: Option<Open>,
    #[serde(default)]
    missing_cli: Vec<Agent>,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Open {
    Occupied,
    LoginRequired,
    ProtocolError,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "kebab-case")]
enum Agent {
    ClaudeCode,
    Codex,
}

impl Agent {
    const ALL: [Self; 2] = [Self::ClaudeCode, Self::Codex];

    /// The adapter and CLI variables, and the names of their copies; only the Codex adapter's
    /// name turns steering on.
    fn copies(self) -> [(&'static str, &'static str); 2] {
        match self {
            Self::ClaudeCode => [
                ("CATCH_CLAUDE_AGENT_ACP_PATH", "catch-fake-claude-acp-agent"),
                ("CATCH_CLAUDE_PATH", "catch-fake-claude"),
            ],
            Self::Codex => [
                ("CATCH_CODEX_ACP_PATH", "catch-fake-codex-acp-agent"),
                ("CATCH_CODEX_PATH", "catch-fake-codex"),
            ],
        }
    }
}

fn copy_path(root: &Path, name: &str) -> PathBuf {
    root.join(format!("{name}{}", std::env::consts::EXE_SUFFIX))
}

/// Copies the scripted agent into `root`; the host variables that point Catch's chats at it.
pub fn install(root: &Path) -> std::io::Result<Vec<(std::ffi::OsString, std::ffi::OsString)>> {
    let agent = fake_agent();
    let mut vars = Vec::new();
    for (variable, name) in Agent::ALL.into_iter().flat_map(Agent::copies) {
        let copy = copy_path(root, name);
        // A link keeps its own name, which the agent reads; across file systems it is a copy.
        if std::fs::hard_link(&agent, &copy).is_err() {
            std::fs::copy(&agent, &copy)?;
        }
        vars.push((variable.into(), copy.into_os_string()));
    }
    Ok(vars)
}

/// Tells the copies in `root` how to answer until the next reset.
pub fn control(root: &Path, request: Request) -> std::io::Result<()> {
    let open = request.open.map(|open| match open {
        Open::Occupied => "occupied",
        Open::LoginRequired => "login_required",
        Open::ProtocolError => "protocol_error",
    });
    std::fs::write(root.join("fake-agent.json"), json!({ "open": open }).to_string())?;
    for agent in request.missing_cli {
        let [_, (_, cli)] = agent.copies();
        match std::fs::remove_file(copy_path(root, cli)) {
            Err(err) if err.kind() != std::io::ErrorKind::NotFound => return Err(err),
            _ => {}
        }
    }
    Ok(())
}

/// The next step of the scripted agent's stepped turn: ACP session updates, as an adapter sends
/// them, and whether the turn then ends. A turn that says to step waits for each in order.
#[derive(Deserialize, serde::Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Step {
    #[serde(default)]
    updates: Vec<serde_json::Value>,
    /// `end_turn` or `cancelled`; the turn goes on waiting without one.
    end: Option<End>,
}

#[derive(Deserialize, serde::Serialize)]
#[serde(rename_all = "snake_case")]
enum End {
    EndTurn,
    Cancelled,
}

/// Hands the copies in `root` the next step; the next reset drops the steps not taken. The steps go
/// to whichever stepped turn takes them first, so a test runs one stepped turn at a time.
pub fn step(root: &Path, step: &Step) -> std::io::Result<()> {
    use std::io::Write;
    let mut steps =
        std::fs::OpenOptions::new().create(true).append(true).open(root.join("fake-agent-steps.jsonl"))?;
    // One write of the whole line: the agent takes only lines that end.
    steps.write_all(format!("{}\n", serde_json::to_string(step)?).as_bytes())
}

/// `catch-fake-acp-agent`, built beside this server; a test binary finds it one directory up.
fn fake_agent() -> PathBuf {
    let name = format!("catch-fake-acp-agent{}", std::env::consts::EXE_SUFFIX);
    let exe = std::env::current_exe().unwrap_or_default();
    let dir = exe.parent().unwrap_or(Path::new("."));
    let beside = dir.join(&name);
    if beside.is_file() { beside } else { dir.parent().unwrap_or(dir).join(name) }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    #[test]
    fn a_control_tells_the_next_connection_and_removes_the_cli_it_names() {
        let root = tempfile::tempdir().unwrap();
        for name in ["catch-fake-claude", "catch-fake-codex"] {
            std::fs::write(copy_path(root.path(), name), "").unwrap();
        }
        let request = json!({ "open": "occupied", "missingCli": ["codex"] });
        control(root.path(), serde_json::from_value(request).unwrap()).unwrap();
        let written: Value =
            serde_json::from_slice(&std::fs::read(root.path().join("fake-agent.json")).unwrap()).unwrap();
        assert_eq!(written, json!({ "open": "occupied" }));
        assert!(copy_path(root.path(), "catch-fake-claude").is_file());
        assert!(!copy_path(root.path(), "catch-fake-codex").exists());
        // Removing it again is not an error.
        control(root.path(), serde_json::from_value(json!({ "missingCli": ["codex"] })).unwrap()).unwrap();
    }
}
