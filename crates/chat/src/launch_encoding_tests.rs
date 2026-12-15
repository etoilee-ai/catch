//! ACP keeps command paths native, but its argument and environment values are Unicode strings.
use std::ffi::OsString;
use std::path::Path;

use crate::ChatError;
use catch_domain::{ChatSetupFailure, ChatSetupPath, HostEnv};
use catch_source::cli::executable_name;

#[cfg(unix)]
fn native_component() -> OsString {
    use std::os::unix::ffi::OsStringExt;
    OsString::from_vec(b"native-\xff".to_vec())
}

#[cfg(windows)]
fn native_component() -> OsString {
    use std::os::windows::ffi::OsStringExt;
    OsString::from_wide(&[b'n'.into(), b'a'.into(), b't'.into(), 0xd800])
}

fn agents(root: &Path) {
    std::fs::create_dir(root.join("agents")).unwrap();
    for name in ["claude-agent-acp", "codex-node"] {
        std::fs::write(root.join("agents").join(executable_name(name)), "not executed").unwrap();
    }
    std::fs::write(root.join("agents/codex-acp.mjs"), "not executed").unwrap();
}

fn host(root: &Path, cli: &Path) -> HostEnv {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    HostEnv { home: root.into(), vars: [("AGENT_CLI_CLAUDE_PATH".into(), cli.as_os_str().to_owned())].into() }
}

#[cfg(not(target_os = "macos"))]
#[test]
fn a_native_cli_path_cannot_be_reported_usable_then_replaced_for_the_adapter() {
    let root = tempfile::tempdir().unwrap();
    agents(root.path());
    let cli = root.path().join(native_component());
    std::fs::write(&cli, "selected native CLI").unwrap();
    let host = host(root.path(), &cli);
    let adapter = catch_adapter_claude_code::adapter(&host);
    let result = crate::test_support::cli_config(&host, root.path(), &adapter, &adapter.setup.chat.unwrap());
    assert!(matches!(
        result,
        Err(ChatError::Setup(ChatSetupFailure::PathEncoding { field: ChatSetupPath::Cli }))
    ));
    let chats = crate::Chats::new(host, root.path().into(), || {});
    let capabilities = chats.capabilities(&[adapter]);
    assert!(!capabilities[0].available, "capabilities must agree with the real adapter boundary");
}

#[test]
fn a_native_path_entry_is_rejected_instead_of_replaced_in_the_forwarded_search_path() {
    let root = tempfile::tempdir().unwrap();
    agents(root.path());
    let cli = root.path().join("claude");
    std::fs::write(&cli, "selected CLI").unwrap();
    let mut host = host(root.path(), &cli);
    host.vars.insert("PATH".into(), std::env::join_paths([root.path().join(native_component())]).unwrap());
    let adapter = catch_adapter_claude_code::adapter(&host);
    let result = crate::test_support::cli_config(&host, root.path(), &adapter, &adapter.setup.chat.unwrap());
    assert!(matches!(
        result,
        Err(ChatError::Setup(ChatSetupFailure::PathEncoding { field: ChatSetupPath::SearchPath }))
    ));
}

#[test]
fn a_native_config_directory_is_not_silently_dropped_from_the_adapter_environment() {
    let root = tempfile::tempdir().unwrap();
    agents(root.path());
    let cli = root.path().join("claude");
    std::fs::write(&cli, "selected CLI").unwrap();
    let mut host = host(root.path(), &cli);
    host.vars.insert("CLAUDE_CONFIG_DIR".into(), root.path().join(native_component()).into_os_string());
    let adapter = catch_adapter_claude_code::adapter(&host);
    let result = crate::test_support::cli_config(&host, root.path(), &adapter, &adapter.setup.chat.unwrap());
    assert!(matches!(
        result,
        Err(ChatError::Setup(ChatSetupFailure::PathEncoding { field: ChatSetupPath::Configuration }))
    ));
}

#[cfg(not(target_os = "macos"))]
#[test]
fn a_node_adapter_script_path_is_checked_before_converting_it_to_an_argument() {
    let root = tempfile::tempdir().unwrap();
    let resources = root.path().join(native_component());
    std::fs::create_dir(&resources).unwrap();
    agents(&resources);
    let cli = root.path().join("codex");
    std::fs::write(&cli, "selected CLI").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&cli, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    let host = HostEnv {
        home: root.path().into(),
        vars: [("AGENT_CLI_CODEX_PATH".into(), cli.into_os_string())].into(),
    };
    let mut adapter = catch_adapter_codex::adapter(&host);
    adapter.setup.chat.as_mut().unwrap().min_cli_version = None;
    let result = crate::test_support::cli_config(&host, &resources, &adapter, &adapter.setup.chat.unwrap());
    assert!(matches!(
        result,
        Err(ChatError::Setup(ChatSetupFailure::PathEncoding { field: ChatSetupPath::AdapterScript }))
    ));
}

#[test]
fn native_cli_text_is_rejected_even_on_filesystems_that_cannot_store_its_name() {
    let native = native_component();
    assert!(matches!(
        super::path_text(&native, ChatSetupPath::Cli),
        Err(ChatError::Setup(ChatSetupFailure::PathEncoding { field: ChatSetupPath::Cli }))
    ));
}

#[cfg(not(target_os = "macos"))]
#[test]
fn a_native_adapter_command_stays_native_when_it_is_not_a_string_argument() {
    let root = tempfile::tempdir().unwrap();
    agents(root.path());
    let cli = root.path().join("claude");
    std::fs::write(&cli, "selected CLI").unwrap();
    let command = root.path().join(native_component());
    std::fs::write(&command, "selected ACP executable").unwrap();
    let mut host = host(root.path(), &cli);
    host.vars.insert("CATCH_CLAUDE_AGENT_ACP_PATH".into(), command.as_os_str().to_owned());
    let adapter = catch_adapter_claude_code::adapter(&host);
    let config =
        crate::test_support::cli_config(&host, root.path(), &adapter, &adapter.setup.chat.unwrap()).unwrap();
    assert_eq!(config.primary.command(), command);
}
