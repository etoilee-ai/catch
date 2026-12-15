//! Repository checks and generators.
//!
//! `cargo xtask check [--base <git-ref>] [--only <name>]...` runs every rule the repository
//! enforces; `cargo xtask gen` rewrites the generated docs section and the UI bindings. `--base`
//! names the commit the change is measured against (CI passes the pull request's base) for the
//! rules that may only move in one direction. `cargo xtask corpus` and `cargo xtask scale` write a
//! synthetic session corpus and measure `catch sync` over it (docs/testing.md).

mod adr;
mod agent_ids;
mod agent_pins;
mod architecture;
mod bindings;
mod candidate_deps;
mod cjk_literals;
mod corpus;
mod fixture;
mod fixture_deps;
mod guidance;
mod layers;
mod lines;
mod migrations;
mod npm_pins;
mod parse_versions;
mod process;
mod query_reader;
mod rust_literals;
mod scale;
mod telemetry_catalog;
mod test_hygiene;

use std::path::{Path, PathBuf};
use std::process::ExitCode;

pub struct Ctx {
    pub root: PathBuf,
    pub base: Option<String>,
}

struct Check {
    name: &'static str,
    run: fn(&Ctx) -> Result<(), String>,
}

const CHECKS: &[Check] = &[
    Check { name: "fmt", run: |_| process::run("cargo", &["fmt", "--all", "--check"]) },
    Check { name: "agent-pins", run: |ctx| agent_pins::check(&ctx.root) },
    Check { name: "agent-ids", run: |ctx| agent_ids::check(&ctx.root) },
    Check { name: "layers", run: |ctx| layers::check(&ctx.root) },
    Check { name: "query-reader", run: |ctx| query_reader::check(&ctx.root) },
    Check { name: "deny", run: |_| deny() },
    Check { name: "cli-deps", run: |_| cli_deps() },
    Check { name: "fixture-deps", run: |_| fixture_deps::check() },
    Check { name: "candidate-deps", run: |_| candidate_deps::check() },
    Check { name: "unused-deps", run: |_| unused_deps() },
    Check { name: "npm-pins", run: |ctx| npm_pins::check(&ctx.root) },
    Check { name: "clippy", run: |_| clippy() },
    Check { name: "test", run: |_| test() },
    Check { name: "lines", run: lines::check },
    Check { name: "migrations", run: migrations::check },
    Check { name: "parse-versions", run: parse_versions::check },
    Check { name: "guidance", run: |ctx| guidance::check(&ctx.root) },
    Check { name: "adr", run: |ctx| adr::check(&ctx.root) },
    Check { name: "cjk-literals", run: |ctx| cjk_literals::check(&ctx.root) },
    Check { name: "test-hygiene", run: |ctx| test_hygiene::check(&ctx.root) },
    Check { name: "generated", run: |ctx| generated(&ctx.root) },
];

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let built_in = Path::new(env!("CARGO_MANIFEST_DIR"));
    let root = built_in.parent().expect("xtask lives one level below the repository root").to_path_buf();
    let invoked_in = std::env::var_os("CARGO_MANIFEST_DIR").map(PathBuf::from);
    let result = built_here(built_in, invoked_in.as_deref()).and_then(|()| run(&args, root));
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

/// Refuses a binary built in another checkout. Cargo can reuse an xtask built in another worktree
/// when the two share a target directory, and that binary checks and writes the checkout it was
/// built in, with that checkout's code, while seeming to check this one.
fn built_here(built_in: &Path, invoked_in: Option<&Path>) -> Result<(), String> {
    match invoked_in {
        Some(invoked_in) if invoked_in != built_in => Err(format!(
            "this xtask was built in {} but run from {}: it would check and write the other checkout.\n\
             Give each worktree its own target directory (CARGO_TARGET_DIR) and run it again.",
            built_in.display(),
            invoked_in.display()
        )),
        _ => Ok(()),
    }
}

fn run(args: &[String], root: PathBuf) -> Result<(), String> {
    match args.first().map(String::as_str) {
        Some("check") => parse_check_args(&args[1..]).and_then(|(base, only)| {
            let ctx = Ctx { root, base };
            run_checks(&ctx, &only)
        }),
        Some("verify-repair") if args.len() == 3 => migrations::verify_repair(&root, &args[1], &args[2]),
        Some("pending-migrations") if args.len() == 2 => {
            migrations::pending(&Ctx { root, base: Some(args[1].clone()) })
        }
        Some("gen") => architecture::generate(&root)
            .and_then(|()| bindings::generate(&root))
            .and_then(|()| telemetry_catalog::generate(&root)),
        Some("fixture") => fixture::run(&args[1..]),
        Some("corpus") => corpus::run(&args[1..]),
        Some("scale") => scale::run(&args[1..], &root),
        _ => Err(USAGE.to_owned()),
    }
}

const USAGE: &str = "usage: cargo xtask check [--base <git-ref>] [--only <name>]...\n       cargo xtask pending-migrations <commit>\n       cargo xtask verify-repair <pending> <repaired>\n       cargo xtask gen\n       cargo xtask fixture <in.jsonl> <out.jsonl> [--lines 1,4,7-9] [--replace <from>=<to>]...\n       cargo xtask corpus <dir> --preset small|large\n       cargo xtask scale <dir>";

fn parse_check_args(args: &[String]) -> Result<(Option<String>, Vec<String>), String> {
    let mut base = None;
    let mut only = Vec::new();
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        let value = iter.next().ok_or_else(|| USAGE.to_owned());
        match arg.as_str() {
            "--base" => base = Some(value?.clone()),
            "--only" => only.push(value?.clone()),
            _ => return Err(USAGE.to_owned()),
        }
    }
    if let Some(unknown) = only.iter().find(|name| !CHECKS.iter().any(|c| c.name == name.as_str())) {
        let names: Vec<&str> = CHECKS.iter().map(|c| c.name).collect();
        return Err(format!("unknown check `{unknown}`; checks: {}", names.join(", ")));
    }
    Ok((base, only))
}

/// Runs every selected check, even after a failure, so one run reports all problems.
fn run_checks(ctx: &Ctx, only: &[String]) -> Result<(), String> {
    let mut failed = Vec::new();
    for check in CHECKS.iter().filter(|c| only.is_empty() || only.iter().any(|o| o == c.name)) {
        eprintln!("── {} ──", check.name);
        match (check.run)(ctx) {
            Ok(()) => eprintln!("ok: {}", check.name),
            Err(message) => {
                eprintln!("FAILED: {}\n{message}", check.name);
                failed.push(check.name);
            }
        }
    }
    if failed.is_empty() { Ok(()) } else { Err(format!("failed checks: {}", failed.join(", "))) }
}

/// Generated files match their sources: the layer table and the UI bindings.
fn generated(root: &Path) -> Result<(), String> {
    let errors: Vec<String> =
        [architecture::check(root), bindings::check(root), telemetry_catalog::check(root)]
            .into_iter()
            .filter_map(Result::err)
            .collect();
    if errors.is_empty() { Ok(()) } else { Err(errors.join("\n")) }
}

fn deny() -> Result<(), String> {
    process::require_cargo_tool("deny", "cargo install --locked cargo-deny")?;
    process::run("cargo", &["deny", "--workspace", "check", "bans", "licenses", "sources"])
}

/// The CLI shares the core without pulling in desktop telemetry or its network stack (ADR-0009).
fn cli_deps() -> Result<(), String> {
    let tree = process::output(
        "cargo",
        &[
            "tree",
            "--locked",
            "-p",
            "catch-cli",
            "--target",
            "all",
            "--edges",
            "normal,build",
            "--prefix",
            "none",
            "--format",
            "{p}",
        ],
    )?;
    let forbidden = ["catch-telemetry", "ureq", "native-tls"];
    let present: std::collections::BTreeSet<_> = tree
        .lines()
        .filter_map(|line| line.split_whitespace().next())
        .filter(|name| forbidden.contains(name))
        .collect();
    if present.is_empty() {
        return Ok(());
    }
    Err(format!("catch-cli pulls in {present:?}; keep diagnostic delivery in the desktop app (ADR-0009)"))
}

/// A dependency no code uses still compiles, ships and widens what `cargo deny` must clear.
fn unused_deps() -> Result<(), String> {
    process::require_cargo_tool("shear", "cargo install --locked cargo-shear@1.11.0")?;
    process::run("cargo", &["shear", "--locked"])
}

fn clippy() -> Result<(), String> {
    process::run("cargo", &["clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings"])
}

fn test() -> Result<(), String> {
    process::require_cargo_tool("nextest", "cargo install --locked cargo-nextest")?;
    process::run("cargo", &["nextest", "run", "--workspace", "--locked"])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_binary_built_in_another_checkout_is_refused() {
        let here = Path::new("/w/catch/xtask");
        let message = built_here(Path::new("/w/other/xtask"), Some(here)).unwrap_err();
        assert!(message.contains("CARGO_TARGET_DIR"), "{message}");
        assert_eq!(built_here(here, Some(here)), Ok(()));
        assert_eq!(built_here(here, None), Ok(()));
    }
}
