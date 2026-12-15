use std::ffi::OsStr;
use std::path::{Path, PathBuf};

use agent_client_protocol::AcpAgentConfig;
use catch_domain::{ChatCliLaunchProblem, ChatSetupFailure, ChatSetupPath, HostEnv};
use catch_source::SourceAdapter;
use catch_source::acp::{AcpBundle, AcpLaunch, CliVersion};
use catch_source::cli::{self, executable_name};

use super::ChatError;

#[derive(Debug)]
pub(super) struct Config {
    pub primary: AcpAgentConfig,
    pub fallback: Option<AcpAgentConfig>,
}

#[cfg(test)]
impl From<AcpAgentConfig> for Config {
    fn from(primary: AcpAgentConfig) -> Self {
        Self { primary, fallback: None }
    }
}

/// The agent's adapter and how native chat starts it, when this build offers chat with it.
pub(super) fn launch<'a>(
    adapters: &'a [SourceAdapter],
    agent: &str,
) -> Result<(&'a SourceAdapter, AcpLaunch), ChatError> {
    adapters
        .iter()
        .find(|adapter| adapter.id.as_str() == agent)
        .and_then(|adapter| Some((adapter, adapter.setup.chat?)))
        .ok_or_else(|| {
            ChatError::Issue(catch_domain::ChatIssue::UnsupportedAgent { agent: agent.to_owned() })
        })
}

/// The ACP adapters delegate to the user's installed CLIs and inherit their agent configuration.
pub(super) fn config(
    snapshot: &crate::cli_maintenance::Snapshot,
    resources: &Path,
    agent: &SourceAdapter,
    launch: &AcpLaunch,
) -> Result<Config, ChatError> {
    let host = &snapshot.host;
    let AcpLaunch { adapter, adapter_override, .. } = *launch;
    let adapters = resources.join("agents");
    let overridden = host.var_os(adapter_override);
    let bundled = match launch.bundle {
        AcpBundle::Executable => executable_name(adapter),
        AcpBundle::NodeScript { .. } => format!("{adapter}.mjs"),
    };
    let adapter_path = overridden.map_or_else(|| adapters.join(bundled), PathBuf::from);
    if !adapter_path.is_file() {
        let failure = match overridden {
            Some(path) => ChatSetupFailure::MissingAdapterOverride {
                override_variable: adapter_override.into(),
                path: path.to_string_lossy().into_owned(),
            },
            None => ChatSetupFailure::MissingAdapter { adapter: adapter.into() },
        };
        return Err(failure.into());
    }
    let cli = &agent.setup.cli;
    let mut paths = cli::search_dirs(host);
    // Provider scripts and maintenance probes must select the same Node runtime.
    let resolved = snapshot.client.resolve(agent.into(), &Default::default(), None)?;
    let executable = resolved.executable.ok_or_else(|| {
        let (program, cli_override) = (cli.program, cli.override_variable);
        ChatSetupFailure::MissingCli { program: program.into(), override_variable: cli_override.into() }
    })?;
    if let Some(problem) = resolved.problem {
        return Err(cli_launch_failure(problem, &executable, cli).into());
    }
    paths.splice(0..0, resolved.path_prepend);
    let path = std::env::join_paths(paths)?;
    let selected = path_text(executable.as_os_str(), ChatSetupPath::Cli)?;
    let search_path = path_text(&path, ChatSetupPath::SearchPath)?;
    let configuration = host
        .var_os(agent.setup.config_variable)
        .map(|directory| path_text(directory, ChatSetupPath::Configuration))
        .transpose()?;
    let config = match (overridden, launch.bundle) {
        (None, AcpBundle::NodeScript { runtime }) => {
            let node = adapters.join(executable_name(runtime));
            if !node.is_file() {
                return Err(ChatSetupFailure::MissingRuntime { agent: agent.name.clone() }.into());
            }
            AcpAgentConfig::new(node).arg(path_text(adapter_path.as_os_str(), ChatSetupPath::AdapterScript)?)
        }
        _ => AcpAgentConfig::new(adapter_path),
    };
    let filtered = if overridden.is_none() {
        runtime_environment(host, launch.bundled_runtime_options)
    } else {
        Vec::new()
    };
    let inherited: Vec<_> =
        filtered.iter().map(|(name, _)| (*name, host.var(name).unwrap_or_default().to_owned())).collect();
    let fallback = (filtered != inherited).then_some(filtered.as_slice());
    let isolated = if overridden.is_none()
        && let Some(minimum) = launch.min_cli_version
    {
        check_cli(agent, minimum, snapshot, &executable, &path, &inherited, fallback)?
    } else {
        false
    };
    let override_env = if overridden.is_some() { launch.override_env } else { &[] };
    let config = launch
        .env
        .iter()
        .chain(override_env)
        .fold(config.env(launch.cli_variable, selected), |config, (key, value)| config.env(*key, *value));
    let config = match configuration {
        Some(directory) => config.env(agent.setup.config_variable, directory),
        None => config,
    };
    let config = config.env("PATH", search_path);
    if isolated {
        return Ok(Config { primary: config.envs(filtered), fallback: None });
    }
    Ok(Config {
        primary: config.clone().envs(inherited),
        fallback: fallback.map(|environment| config.envs(environment.iter().cloned())),
    })
}

fn cli_launch_failure(
    problem: catch_cli_maintenance::LaunchProblem,
    executable: &Path,
    cli: &cli::AgentCli,
) -> ChatSetupFailure {
    use catch_cli_maintenance::LaunchProblem;
    let problem = match problem {
        LaunchProblem::MissingCli | LaunchProblem::InvalidOverride => {
            return ChatSetupFailure::MissingCli {
                program: cli.program.into(),
                override_variable: cli.override_variable.into(),
            };
        }
        LaunchProblem::NotExecutable => ChatCliLaunchProblem::NotExecutable,
        LaunchProblem::BrokenLauncher => ChatCliLaunchProblem::BrokenLauncher,
        LaunchProblem::MissingRuntime => ChatCliLaunchProblem::MissingRuntime,
    };
    ChatSetupFailure::CliLaunch { path: executable.to_string_lossy().into_owned(), problem }
}

fn path_text(value: &OsStr, field: ChatSetupPath) -> Result<&str, ChatError> {
    // AcpAgentConfig retains native command paths, but requires String arguments and env values.
    value.to_str().ok_or_else(|| ChatSetupFailure::PathEncoding { field }.into())
}

fn runtime_environment(host: &HostEnv, options: &'static [&'static str]) -> Vec<(&'static str, String)> {
    options
        .iter()
        .map(|name| {
            (
                *name,
                if *name == "NODE_OPTIONS" {
                    crate::runtime_options::transport_options(host.var("NODE_OPTIONS").unwrap_or_default())
                } else {
                    String::new()
                },
            )
        })
        .collect()
}

fn check_cli(
    agent: &SourceAdapter,
    minimum: CliVersion,
    snapshot: &crate::cli_maintenance::Snapshot,
    executable: &Path,
    path: &OsStr,
    environment: &[(&str, String)],
    fallback: Option<&[(&str, String)]>,
) -> Result<bool, ChatError> {
    let probe = |environment: &[(&str, String)]| {
        // The probe and its isolation retry differ only in the controlled runtime variables.
        // Native environment values (including HOME, config paths and Windows controls) survive.
        let mut effective = (*snapshot.host).clone();
        effective.vars.insert("PATH".into(), path.to_owned());
        effective.vars.insert(agent.setup.cli.override_variable.into(), executable.as_os_str().to_owned());
        for (key, value) in environment {
            effective.vars.insert((*key).into(), value.clone().into());
        }
        let client = snapshot.client.with_environment(effective);
        let version = match client.inspect(agent.into(), &Default::default()) {
            Ok(inspection) => inspection.version,
            Err(error)
                if matches!(
                    error.root(),
                    catch_cli_maintenance::Error::Probe(
                        catch_cli_maintenance::CliProbeError::VersionInvalid { .. }
                            | catch_cli_maintenance::CliProbeError::VersionOutputTooLarge { .. }
                    )
                ) =>
            {
                let [major, minor, patch] = minimum.minimum;
                return Err(ChatSetupFailure::VersionUnknown {
                    agent: agent.name.clone(),
                    minimum: format!("{major}.{minor}.{patch}"),
                }
                .into());
            }
            Err(error) => return Err(error.into()),
        };
        check_cli_version(&agent.name, minimum, &version)
    };
    match (probe(environment), fallback) {
        (
            Err(ChatError::Setup(
                ChatSetupFailure::VersionExited { .. }
                | ChatSetupFailure::VersionTimeout { .. }
                | ChatSetupFailure::VersionUnknown { .. },
            )),
            Some(fallback),
        ) => {
            probe(fallback)?;
            Ok(true)
        }
        (result, _) => {
            result?;
            Ok(false)
        }
    }
}

fn check_cli_version(
    name: &str,
    minimum: CliVersion,
    version: &catch_cli_maintenance::Version,
) -> Result<(), ChatError> {
    let [major, minor, patch] = minimum.minimum;
    let required = catch_cli_maintenance::Version::new(major.into(), minor.into(), patch.into());
    if version.cmp_precedence(&required).is_lt() {
        return Err(ChatSetupFailure::OldCli {
            agent: name.into(),
            version: version.to_string(),
            minimum: required.to_string(),
        }
        .into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_custom_claude_adapter_keeps_the_v1_protocol_environment() {
        let dir = tempfile::tempdir().unwrap();
        let adapters = dir.path().join("agents");
        std::fs::create_dir(&adapters).unwrap();
        let bundled = adapters.join(executable_name("claude-agent-acp"));
        let custom = dir.path().join(executable_name("custom-acp"));
        let cli = dir.path().join(executable_name("chosen-cli"));
        for file in [&bundled, &custom, &cli] {
            std::fs::write(file, "not executed").unwrap();
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let mut host = HostEnv {
            home: dir.path().into(),
            vars: [("CATCH_CLAUDE_PATH".into(), cli.to_string_lossy().into_owned().into())].into(),
        };
        for (overridden, expected) in [(false, "auto"), (true, "v1")] {
            if overridden {
                host.vars.insert(
                    "CATCH_CLAUDE_AGENT_ACP_PATH".into(),
                    custom.to_string_lossy().into_owned().into(),
                );
            }
            let agent = catch_adapter_claude_code::adapter(&host);
            let started =
                crate::test_support::cli_config(&host, dir.path(), &agent, &agent.setup.chat.unwrap())
                    .unwrap()
                    .primary;
            assert_eq!(started.environment()["CLAUDE_AGENT_ACP_PROTOCOL"], expected);
            assert_eq!(started.command(), if overridden { &custom } else { &bundled });
        }
    }
    #[test]
    fn bundled_codex_adapter_runs_the_local_cli_without_a_model_override() {
        let dir = tempfile::tempdir().unwrap();
        let adapters = dir.path().join("agents");
        std::fs::create_dir(&adapters).unwrap();
        let adapter = adapters.join("codex-acp.mjs");
        let node = adapters.join(executable_name("codex-node"));
        for file in [&adapter, &node] {
            std::fs::write(file, "not executed").unwrap();
        }
        let (filename, script) = if cfg!(windows) {
            ("chosen codex.cmd", "@echo off\r\necho codex-cli 0.173.0\r\n")
        } else {
            ("chosen codex", "#!/bin/sh\nprintf 'codex-cli 0.173.0\\n'\n")
        };
        let cli = dir.path().join(filename);
        std::fs::write(&cli, script).unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let mut host = HostEnv {
            home: dir.path().to_path_buf(),
            vars: [("CATCH_CODEX_PATH".into(), cli.to_string_lossy().into_owned().into())].into(),
        };
        let codex = [catch_adapter_codex::adapter(&host)];
        let config = |host: &HostEnv| {
            let (agent, launch) = launch(&codex, "codex")?;
            crate::test_support::cli_config(host, dir.path(), agent, &launch)
        };
        let started = config(&host).unwrap().primary;
        assert_eq!(started.command(), node);
        assert_eq!(started.arguments(), [adapter.to_string_lossy()]);
        assert!(!started.environment().contains_key("CODEX_CONFIG"));
        assert_eq!(started.environment()["CODEX_PATH"], cli.to_string_lossy());

        host.vars.insert("CATCH_CODEX_PATH".into(), dir.path().join("missing").into_os_string());
        assert!(config(&host).unwrap_err().to_string().contains("AGENT_CLI_CODEX_PATH"));
    }
    #[test]
    fn a_missing_override_is_not_reported_as_a_missing_bundled_adapter() {
        let dir = tempfile::tempdir().unwrap();
        let codex = [catch_adapter_codex::adapter(&HostEnv::default())];
        let failure = |host: &HostEnv| {
            let (agent, launch) = launch(&codex, "codex").unwrap();
            match crate::test_support::cli_config(host, dir.path(), agent, &launch) {
                Err(ChatError::Setup(failure)) => failure,
                other => panic!("expected a setup failure, got {other:?}"),
            }
        };
        let bundled = failure(&HostEnv::default());
        assert!(matches!(bundled, ChatSetupFailure::MissingAdapter { adapter } if adapter == "codex-acp"));
        let missing = dir.path().join("moved codex-acp");
        let host = HostEnv {
            home: dir.path().to_path_buf(),
            vars: [("CATCH_CODEX_ACP_PATH".into(), missing.to_string_lossy().into_owned().into())].into(),
        };
        // Reinstalling would not help: the override still wins over the bundled adapter.
        assert!(matches!(
            failure(&host),
            ChatSetupFailure::MissingAdapterOverride { override_variable, path }
                if override_variable == "CATCH_CODEX_ACP_PATH" && path == missing.to_string_lossy()
        ));
        let folder = HostEnv {
            home: dir.path().to_path_buf(),
            vars: [("CATCH_CODEX_ACP_PATH".into(), dir.path().to_string_lossy().into_owned().into())].into(),
        };
        assert!(matches!(failure(&folder), ChatSetupFailure::MissingAdapterOverride { .. }));
    }
    #[test]
    fn chat_offers_only_the_agents_this_build_includes() {
        let dir = tempfile::tempdir().unwrap();
        let (chats, both) = crate::test_support::chats(HostEnv::default(), dir.path());
        let offered = |adapters: &[SourceAdapter]| -> Vec<String> {
            chats.capabilities(adapters).into_iter().map(|capability| capability.agent).collect()
        };
        assert_eq!(offered(&both), ["claude-code", "codex"]);
        // A build without the Codex adapter offers no Codex chat and refuses to start one.
        let claude_only = [catch_adapter_claude_code::adapter(&HostEnv::default())];
        assert_eq!(offered(&claude_only), ["claude-code"]);
        let error = chats.config(&claude_only, "codex").unwrap_err().to_string();
        assert_eq!(error, "Native chat is not supported for codex.");
    }
    #[test]
    fn reports_older_and_unidentifiable_codex_versions() {
        let codex = catch_adapter_codex::adapter(&HostEnv::default()).setup.chat.unwrap();
        let check = |stdout: &[u8]| {
            let minimum = codex.min_cli_version.unwrap();
            let version = catch_cli_maintenance::parse_version(
                stdout,
                catch_source::acp::CliVersionFormat { prefix: minimum.prefix, suffix: "" },
            )
            .ok_or_else(|| {
                ChatError::Setup(ChatSetupFailure::VersionUnknown {
                    agent: "Codex".into(),
                    minimum: "0.173.0".into(),
                })
            })?;
            check_cli_version("Codex", minimum, &version)
        };
        let old = check(b"codex-cli 0.118.0\r\n").unwrap_err().to_string();
        assert!(old.contains("0.118.0") && old.contains("0.173.0"));
        assert!(check(b"codex-cli 0.172.0").is_err());
        assert!(check(b"codex-cli 0.173.0-alpha.1").is_err());
        assert!(check(b"codex-cli 0.173.0+local").is_ok());
        assert!(check(b"codex-cli 0.174.0").is_ok());
        assert!(check(b"unidentified version").is_err());
    }
}

#[cfg(test)]
#[path = "launch_encoding_tests.rs"]
mod launch_encoding_tests;
