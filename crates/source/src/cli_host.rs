//! Normalize Catch's compatibility overrides before selecting or launching a CLI.
use std::ffi::OsStr;

use catch_cli_maintenance::{Requirements, Version};
use catch_domain::HostEnv;

use crate::{AgentSetup, SourceAdapter};

/// One native environment snapshot for maintenance and the normal chat launcher.
pub fn cli_host(host: &HostEnv, adapters: &[SourceAdapter]) -> HostEnv {
    let mut normalized = host.clone();
    for adapter in adapters {
        adapter.setup.normalize_cli_override(&mut normalized);
    }
    normalized
}

impl AgentSetup {
    /// Explicitly supplying even an empty new key suppresses the old Catch override.
    pub fn normalize_cli_override(&self, host: &mut HostEnv) {
        let new = OsStr::new(self.cli.override_variable);
        if host.vars.contains_key(new) {
            return;
        }
        if let Some(value) = self.legacy_cli_override.and_then(|name| host.vars.get(OsStr::new(name))) {
            host.vars.insert(new.to_owned(), value.clone());
        }
    }
}

impl SourceAdapter {
    /// The app's compatibility floor belongs to its adapter, independently of install policy.
    pub fn cli_requirements(&self) -> Requirements {
        Requirements {
            minimum: self.setup.chat.and_then(|launch| launch.min_cli_version).map(|version| {
                let [major, minor, patch] = version.minimum;
                Version::new(major.into(), minor.into(), patch.into())
            }),
            channel_version: None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SETUP: AgentSetup = AgentSetup {
        config_variable: "AGENT_HOME",
        default_config_directory: ".agent",
        session_folders: &[],
        skills_folder: "skills",
        instruction_files: &[],
        project_marker_dirs: &[],
        cli: crate::cli::AgentCli {
            program: "agent",
            override_variable: "AGENT_CLI_PATH",
            cmd_shim: false,
            native_npm_package: None,
        },
        legacy_cli_override: Some("CATCH_AGENT_PATH"),
        install_url: "",
        sign_in_url: "",
        chat: None,
    };

    #[test]
    fn legacy_cli_override_is_mapped_only_when_the_new_key_is_absent() {
        let mut host = HostEnv {
            home: "/home/user".into(),
            vars: [("CATCH_AGENT_PATH".into(), "/chosen/agent".into())].into(),
        };
        SETUP.normalize_cli_override(&mut host);
        assert_eq!(host.var_os("AGENT_CLI_PATH"), Some(OsStr::new("/chosen/agent")));

        for value in ["", "/new/agent", "/missing/agent"] {
            host.vars.insert("AGENT_CLI_PATH".into(), value.into());
            SETUP.normalize_cli_override(&mut host);
            assert_eq!(host.vars.get(OsStr::new("AGENT_CLI_PATH")), Some(&value.into()));
        }
    }

    #[cfg(unix)]
    #[test]
    fn compatibility_mapping_preserves_native_paths_and_unrelated_environment_values() {
        use std::{ffi::OsString, os::unix::ffi::OsStringExt};
        let path = OsString::from_vec(b"/agent-\xff".to_vec());
        let unrelated = OsString::from_vec(b"native-\xfe".to_vec());
        let mut host = HostEnv {
            home: "/home/user".into(),
            vars: [("CATCH_AGENT_PATH".into(), path.clone()), ("UNRELATED".into(), unrelated.clone())].into(),
        };
        SETUP.normalize_cli_override(&mut host);
        assert_eq!(host.var_os("AGENT_CLI_PATH"), Some(path.as_os_str()));
        assert_eq!(host.var_os("UNRELATED"), Some(unrelated.as_os_str()));
    }
}
