//! The one list of every agent adapter built into Catch. Each adapter sits behind a cargo
//! feature; apps get adapters only from here and hand them to the engine.

use std::collections::BTreeMap;

use catch_domain::HostEnv;
use catch_source::SourceAdapter;

pub fn adapters(host: &HostEnv) -> Vec<SourceAdapter> {
    vec![
        #[cfg(feature = "claude-code")]
        catch_adapter_claude_code::adapter(host),
        #[cfg(feature = "codex")]
        catch_adapter_codex::adapter(host),
    ]
}

/// Resolves the user's explicit locations over the environment the app inherited.
/// A directory saved for an agent this build does not include is left out.
pub fn configured_host(host: &HostEnv, directories: &BTreeMap<String, String>) -> HostEnv {
    let mut configured = host.clone();
    for adapter in adapters(host) {
        if let Some(directory) = directories.get(adapter.id.as_str()) {
            configured.vars.insert(adapter.setup.config_variable.into(), directory.into());
        }
    }
    catch_source::cli_host(&configured, &adapters(&configured))
}

/// Resolves the saved locations and constructs adapters from the same environment.
pub fn configured_adapters(
    host: &HostEnv,
    directories: &BTreeMap<String, String>,
) -> (HostEnv, Vec<SourceAdapter>) {
    let host = configured_host(host, directories);
    let configured = adapters(&host);
    (host, configured)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn configured_host_and_requirements_follow_adapter_owned_cli_policy() {
        let home = tempfile::tempdir().unwrap();
        let mut host = HostEnv { home: home.path().into(), vars: Default::default() };
        host.vars.insert("CATCH_CODEX_PATH".into(), "/chosen/codex".into());
        host.vars.insert("CATCH_CLAUDE_PATH".into(), "/chosen/claude".into());
        let (configured, adapters) = configured_adapters(&host, &BTreeMap::new());
        for adapter in adapters {
            match adapter.id.as_str() {
                "codex" => {
                    assert_eq!(configured.var(adapter.setup.cli.override_variable), Some("/chosen/codex"));
                    assert_eq!(
                        adapter.cli_requirements().minimum.map(|version| version.to_string()),
                        Some("0.173.0".into())
                    );
                }
                "claude-code" => {
                    assert_eq!(configured.var(adapter.setup.cli.override_variable), Some("/chosen/claude"));
                    assert!(adapter.cli_requirements().minimum.is_none());
                }
                _ => unreachable!(),
            }
        }
        assert!(host.var("AGENT_CLI_CODEX_PATH").is_none(), "normalization must not mutate its input");
    }
}
