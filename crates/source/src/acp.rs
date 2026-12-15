//! How native chat starts an agent (ADR-0006): through the ACP adapter Catch bundles for it, which
//! runs the user's own CLI with the user's login, settings and billing.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AcpLaunch {
    pub protocol: AcpProtocol,
    /// The bundled ACP adapter's name, which its file in the app's `agents` resources and error
    /// messages use.
    pub adapter: &'static str,
    pub bundle: AcpBundle,
    /// A variable holding the path of an adapter executable that replaces the bundled one.
    pub adapter_override: &'static str,
    /// The variable through which the adapter learns where the user's CLI is.
    pub cli_variable: &'static str,
    /// Fixed variables the adapter needs besides the CLI's location.
    pub env: &'static [(&'static str, &'static str)],
    /// Adapter-owned compatibility variables applied after `env` for a custom v1 executable.
    pub override_env: &'static [(&'static str, &'static str)],
    /// Interpreter options isolated only after bundled startup fails before initialization.
    /// NODE_OPTIONS keeps transport settings; other listed controls become empty on that retry.
    /// Normal launches and custom executables retain the original values.
    pub bundled_runtime_options: &'static [&'static str],
    /// The oldest CLI the bundled adapter was verified with; an older one is refused before it
    /// starts. An adapter replacing the bundled one brings its own compatibility.
    pub min_cli_version: Option<CliVersion>,
    /// Official package identities used to recognize and update this CLI's installation.
    pub cli_update: Option<CliUpdate>,
    pub native_releases: NativeReleases,
    /// The `reason` of the ACP invalid-request error with which the adapter refuses to load a
    /// conversation that another client is writing, which Catch shows as occupied, not failed.
    pub occupied_reason: Option<&'static str>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcpProtocol {
    V1,
    V2,
}

/// Fixed official metadata endpoints, independent of local executable paths.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NativeReleases {
    Tag { url: &'static str, prefix: &'static str },
    Channels { latest: &'static str, stable: &'static str, setting: &'static str },
}

/// How the bundled adapter runs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AcpBundle {
    /// An executable named after the adapter.
    Executable,
    /// `<adapter>.mjs`, run by the bundled Node executable `runtime`.
    NodeScript { runtime: &'static str },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CliVersion {
    /// What `<cli> --version` prints before the version, e.g. `tool-cli `.
    pub prefix: &'static str,
    pub minimum: [u32; 3],
}

pub use catch_cli_maintenance::recipe::*;
