//! User-requested release checks only. No chat identity or local versions leave the machine.
use std::io::Read;
use std::path::Path;
use std::time::Duration;

use catch_cli_maintenance::{OperationOptions, Version};
use catch_domain::{CliUpdateMethod, CliUpdateView, CliVersionCheck};
use catch_source::{SourceAdapter, acp::NativeReleases};

use crate::{ChatError, Chats, launch};

impl Chats {
    pub fn check_cli_update(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
    ) -> Result<CliUpdateView, ChatError> {
        self.check_release(adapters, agent, download)
    }

    pub(super) fn check_release(
        &self,
        adapters: &[SourceAdapter],
        agent: &str,
        fetch: impl FnOnce(&str) -> Option<String>,
    ) -> Result<CliUpdateView, ChatError> {
        let (adapter, launch) = launch::launch(adapters, agent)?;
        let snapshot = self.maintenance_snapshot(adapters)?;
        let mut options = OperationOptions { requirements: adapter.cli_requirements(), ..Default::default() };
        let initial = snapshot.client.prepare_update(adapter.into(), &options)?;
        let installation = &initial.plan().installation;
        let view = self.with_update_blockers(adapters, agent, installation.plan.clone().into())?;
        if view.blocked.is_some() || !view.plan.automatic || initial.plan().target_key.is_none() {
            return Ok(view);
        }
        let config = adapter.setup.config_path(&snapshot.host);
        let Some(feed) = feed(launch, installation.execution_method(), &installation.args, &config) else {
            return Ok(view);
        };
        let body = fetch(&feed.url);
        self.same_maintenance_context(&snapshot)?;
        let Some(latest) = body.and_then(|body| feed.parse(&body)) else {
            return Ok(view);
        };
        // Probe after the network wait. Bind the confirmed target and the advertised version to
        // the same single-use plan; the SDK verifies that channel floor after installation.
        options.requirements.channel_version = Some(latest.clone());
        let current = snapshot.client.inspect(adapter.into(), &options)?.version;
        let prepared = snapshot.client.prepare_update(adapter.into(), &options)?;
        self.same_maintenance_context(&snapshot)?;
        if initial.plan().target_key != prepared.plan().target_key {
            return Err(catch_cli_maintenance::Error::TargetChanged.into());
        }
        let available = current.cmp_precedence(&latest).is_lt();
        let mut view = if available { self.cache_cli_update(&snapshot, agent, prepared)? } else { view };
        view.check =
            Some(CliVersionCheck { current: current.to_string(), latest: latest.to_string(), available });
        self.with_update_blockers(adapters, agent, view)
    }
}

struct Feed {
    url: String,
    format: Format,
}

enum Format {
    Tag(&'static str),
    Version,
    Plain,
}

impl Feed {
    fn parse(&self, body: &str) -> Option<Version> {
        let json = || serde_json::from_str::<serde_json::Value>(body).ok();
        let result = match self.format {
            Format::Tag(prefix) => Version::parse(json()?["tag_name"].as_str()?.strip_prefix(prefix)?),
            Format::Version => Version::parse(json()?["version"].as_str()?),
            Format::Plain => Version::parse(body.trim()),
        };
        result.ok().filter(|v| v.pre.is_empty())
    }
}

fn feed(
    launch: catch_source::acp::AcpLaunch,
    method: Option<CliUpdateMethod>,
    args: &[String],
    config: &Path,
) -> Option<Feed> {
    let recipe = launch.cli_update?;
    Some(match method? {
        CliUpdateMethod::Npm => Feed {
            url: format!("https://registry.npmjs.org/{}/latest", recipe.npm_package.replace('/', "%2f")),
            format: Format::Version,
        },
        CliUpdateMethod::Homebrew => {
            let cask = args.last()?;
            if !recipe.brew_casks.contains(&cask.as_str()) {
                return None;
            }
            Feed { url: format!("https://formulae.brew.sh/api/cask/{cask}.json"), format: Format::Version }
        }
        CliUpdateMethod::Native => match launch.native_releases {
            NativeReleases::Tag { url, prefix } => Feed { url: url.into(), format: Format::Tag(prefix) },
            NativeReleases::Channels { latest, stable, setting } => {
                let url = if stable_channel(config, setting)? { stable } else { latest };
                Feed { url: url.into(), format: Format::Plain }
            }
        },
        // The public package repository need not match the user's WinGet source.
        CliUpdateMethod::Winget => return None,
    })
}

fn stable_channel(config: &Path, setting: &str) -> Option<bool> {
    let file = match std::fs::File::open(config.join("settings.json")) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Some(false),
        result => result.ok()?,
    };
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let settings: serde_json::Value = serde_json::from_reader(file.take(1024 * 1024)).ok()?;
    match settings.as_object()?.get(setting) {
        Some(s) if s == "stable" => Some(true),
        Some(s) if s != "latest" => None,
        _ => Some(false),
    }
}

fn download(url: &str) -> Option<String> {
    const LIMIT: u64 = 1024 * 1024;
    let tls = native_tls::TlsConnector::new().ok()?;
    let agent = ureq::AgentBuilder::new()
        .tls_connector(std::sync::Arc::new(tls))
        .try_proxy_from_env(true)
        .redirects(0)
        .timeout(Duration::from_secs(10))
        .build();
    let response = agent.get(url).call().ok()?;
    if response.status() != 200 {
        return None;
    }
    let mut body = String::new();
    let size = response.into_reader().take(LIMIT + 1).read_to_string(&mut body).ok()?;
    (size <= LIMIT as usize).then_some(body)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_the_selected_channel_and_never_interpolates_untrusted_paths() {
        use CliUpdateMethod::{Homebrew, Native, Npm, Winget};
        let temp = tempfile::tempdir().unwrap();
        let config = temp.path();
        let adapter = catch_adapter_claude_code::adapter(&catch_domain::HostEnv::default());
        let launch = adapter.setup.chat.unwrap();
        let source = |method, args: &[String]| feed(launch, Some(method), args, config);
        assert!(source(Native, &[]).unwrap().url.ends_with("/latest"));
        std::fs::write(config.join("settings.json"), r#"{"autoUpdatesChannel":"stable"}"#).unwrap();
        let stable = source(Native, &[]).unwrap();
        assert!(stable.url.ends_with("/stable"));
        assert_eq!(stable.parse("2.1.332\n"), Some(Version::new(2, 1, 332)));
        std::fs::write(config.join("settings.json"), "invalid").unwrap();
        assert!(source(Native, &[]).is_none());
        assert!(source(Winget, &[]).is_none());
        assert!(source(Homebrew, &["../../path".into()]).is_none());
        for cask in ["claude-code", "claude-code@latest"] {
            let brew = source(Homebrew, &[cask.into()]).unwrap();
            assert_eq!(brew.url, format!("https://formulae.brew.sh/api/cask/{cask}.json"));
        }
        let npm = source(Npm, &[]).unwrap();
        assert_eq!(npm.url, "https://registry.npmjs.org/@anthropic-ai%2fclaude-code/latest");
        assert_eq!(npm.parse(r#"{"version":"2.1.332"}"#), Some(Version::new(2, 1, 332)));
    }
}
