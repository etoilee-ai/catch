//! The UI's TypeScript bindings are generated from the desktop crate's commands and events; a
//! stale copy would let Rust and TypeScript disagree (docs/adr/0002-desktop-shell-and-ipc.md).

use std::path::Path;

use crate::process;

const BINDINGS: &str = "packages/bindings/src/index.ts";

pub fn check(root: &Path) -> Result<(), String> {
    let fresh = std::env::temp_dir().join(format!("catch-bindings-{}.ts", std::process::id()));
    export(&fresh)?;
    let expected = std::fs::read_to_string(&fresh).map_err(|err| format!("{}: {err}", fresh.display()));
    let _ = std::fs::remove_file(&fresh);
    let current = std::fs::read_to_string(root.join(BINDINGS)).unwrap_or_default();
    if expected? == current {
        Ok(())
    } else {
        Err(format!(
            "{BINDINGS} is out of date with the desktop commands; run `cargo xtask gen` and commit it"
        ))
    }
}

pub fn generate(root: &Path) -> Result<(), String> {
    export(&root.join(BINDINGS))
}

fn export(path: &Path) -> Result<(), String> {
    let path = path.to_str().ok_or("bindings path is not UTF-8")?;
    process::run(
        "cargo",
        &["run", "--quiet", "--locked", "-p", "catch-desktop", "--example", "export-bindings", "--", path],
    )
}
