//! A private standalone layout for browser acceptance of the shared maintenance core.
use std::ffi::OsStr;
use std::fs;
use std::io;
use std::os::unix::fs::{PermissionsExt, symlink};

use catch_domain::HostEnv;

pub fn install(mut host: HostEnv) -> io::Result<HostEnv> {
    let config = host.home.join(".codex");
    let root = config.join("packages/standalone");
    let launcher = host.home.join(".local/bin/codex");
    let bin = launcher.parent().expect("fixture bin directory");
    let name = launcher.file_name().expect("fixture CLI name");
    fs::create_dir_all(bin)?;
    for version in ["0.169.0", "0.174.0"] {
        let dir = root.join("releases").join(version);
        fs::create_dir_all(&dir)?;
        let program = dir.join(name);
        let script = format!(
            r#"#!/bin/sh
set -eu
case "$1" in
    --version) echo 'codex-cli {version}';;
    update)
        cd "$CODEX_HOME/packages/standalone"
        echo update >> attempts
        if [ ! -f keep-old ]; then /bin/ln -sfn releases/0.174.0 current; fi;;
    *) exit 2;;
esac
"#
        );
        fs::write(&program, script)?;
        fs::set_permissions(program, fs::Permissions::from_mode(0o755))?;
    }
    symlink("releases/0.174.0", root.join("current"))?;
    symlink(root.join("current").join(name), &launcher)?;
    // Use normal bundled-adapter admission and the discoverable entry under this private home.
    host.vars.remove(OsStr::new("CATCH_CODEX_PATH"));
    host.vars.remove(OsStr::new("AGENT_CLI_CODEX_PATH"));
    host.vars.remove(OsStr::new("CATCH_CODEX_ACP_PATH"));
    host.vars.insert("PATH".into(), bin.as_os_str().to_owned());
    host.vars.insert("CODEX_HOME".into(), config.into_os_string());
    Ok(host)
}
