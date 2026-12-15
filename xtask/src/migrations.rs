//! Store migrations only move forward (ADR-0001 §8): against `--base`, existing migration files
//! stay unchanged and new ones sort after every migration of the same database on the base.

use std::collections::BTreeMap;

use crate::{Ctx, process};

const DIR: &str = "crates/store/migrations/";

pub fn check(ctx: &Ctx) -> Result<(), String> {
    compare(ctx, false)
}

/// CI checks the preceding and last verified tips strictly before comparing intermediate history.
pub fn pending(ctx: &Ctx) -> Result<(), String> {
    compare(ctx, true)
}

fn compare(ctx: &Ctx, pending: bool) -> Result<(), String> {
    let Some(base) = &ctx.base else {
        return Ok(());
    };
    let root = ctx.root.to_str().ok_or("repository path is not UTF-8")?;
    let before = sql_at(root, base)?;
    let mut now = BTreeMap::new();
    for path in
        process::repo_files(&ctx.root)?.into_iter().filter(|p| p.starts_with(DIR) && p.ends_with(".sql"))
    {
        if let Ok(text) = std::fs::read_to_string(ctx.root.join(&path)) {
            now.insert(path, text);
        }
    }
    let problems = evaluate(&before, &now);
    if pending && !problems.is_empty() && only_sql_changed(&before, &now) {
        return replay(root, base, "HEAD").map_err(|reason| format!("{}\n{reason}", problems.join("\n")));
    }
    if problems.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "{}\nAdd a new migration instead; see docs/adr/0001-core-architecture-and-storage.md §8.",
            problems.join("\n")
        ))
    }
}

// Ignore text differences only while checking that no other rule would be waived.
fn only_sql_changed(before: &BTreeMap<String, String>, now: &BTreeMap<String, String>) -> bool {
    let mut original = now.clone();
    for (path, sql) in before {
        if let Some(current) = original.get_mut(path) {
            current.clone_from(sql);
        }
    }
    original != *now && evaluate(before, &original).is_empty()
}

fn sql_at(root: &str, base: &str) -> Result<BTreeMap<String, String>, String> {
    let mut before = BTreeMap::new();
    let listing =
        process::output("git", &["-C", root, "ls-tree", "-r", "-z", "--name-only", base, "--", DIR])?;
    for path in listing.split('\0').filter(|p| p.ends_with(".sql")) {
        before.insert(
            path.to_owned(),
            process::file_at(std::path::Path::new(root), base, path)?.unwrap_or_default(),
        );
    }
    Ok(before)
}

/// An explicit repair target must enter replay. Identical SQL, including a mode-only
/// change, is fine in an ordinary main comparison but cannot prove a repair.
pub fn verify_repair(root: &std::path::Path, pending: &str, repaired: &str) -> Result<(), String> {
    let root = root.to_str().ok_or("repository path is not UTF-8")?;
    if !only_sql_changed(&sql_at(root, pending)?, &sql_at(root, repaired)?) {
        return Err(
            "Expected conflicting SQL at existing IDs. See docs/testing.md#conflicting-migrations.".into()
        );
    }
    replay(root, pending, repaired)
}

fn replay(root: &str, base: &str, repaired: &str) -> Result<(), String> {
    let tree = |revision: &str| {
        let spec = format!("{revision}:{}", DIR.trim_end_matches('/'));
        process::output("git", &["-C", root, "rev-parse", "--verify", &spec]).map(|id| id.trim().to_owned())
    };
    let target = format!("repair_{}_{}", tree(base)?, tree(repaired)?);
    let path = format!("crates/store/tests/{target}.rs");
    if !std::path::Path::new(root).join(&path).is_file() {
        return Err(format!(
            "Missing compatibility tests in {path}. See docs/testing.md#conflicting-migrations."
        ));
    }
    verify_histories(&target, |args| process::run("cargo", args))
}

fn verify_histories(target: &str, mut run: impl FnMut(&[&str]) -> Result<(), String>) -> Result<(), String> {
    for profile in ["dev", "release"] {
        for history in ["test(=from_pending)", "test(=from_current)"] {
            run(&[
                "nextest",
                "run",
                "--locked",
                "--cargo-profile",
                profile,
                "-p",
                "catch-store",
                "--test",
                target,
                "--no-tests=fail",
                "-E",
                history,
            ])?;
        }
    }
    Ok(())
}

fn database(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(dir, _)| dir)
}

fn evaluate(before: &BTreeMap<String, String>, now: &BTreeMap<String, String>) -> Vec<String> {
    let mut problems = Vec::new();
    for (path, text) in before {
        match now.get(path) {
            None => problems.push(format!("{path}: a released migration was removed")),
            Some(current) if current != text => {
                problems.push(format!("{path}: a released migration was changed"));
            }
            Some(_) => {}
        }
    }
    for path in now.keys().filter(|path| !before.contains_key(*path)) {
        let latest = before.keys().filter(|old| database(old) == database(path)).max();
        if let Some(latest) = latest.filter(|latest| path.as_str() <= latest.as_str()) {
            problems.push(format!("{path}: must sort after {latest}; rename it with a later timestamp"));
        }
    }
    problems
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(entries: &[(&str, &str)]) -> BTreeMap<String, String> {
        entries.iter().map(|(p, t)| ((*p).to_owned(), (*t).to_owned())).collect()
    }

    #[test]
    fn released_migrations_are_frozen_and_new_ones_come_last() {
        let before = files(&[
            ("m/index/20261120_a.sql", "A"),
            ("m/index/20261201_b.sql", "B"),
            ("m/archive/20261120_c.sql", "C"),
        ]);
        let now = files(&[
            ("m/index/20261120_a.sql", "A changed"),
            ("m/index/20261125_late.sql", "D"),
            ("m/index/20261202_ok.sql", "E"),
            ("m/archive/20261121_ok.sql", "F"),
        ]);
        let problems = evaluate(&before, &now);
        assert_eq!(problems.len(), 4, "{problems:#?}");
        assert!(problems[0].contains("20261120_c.sql: a released migration was removed"));
        assert!(problems[1].contains("20261120_a.sql: a released migration was changed"));
        assert!(problems[2].contains("20261201_b.sql: a released migration was removed"));
        assert!(problems[3].starts_with("m/index/20261125_late.sql: must sort after m/index/20261201_b.sql"));
    }

    #[test]
    fn historical_sql_preserves_git_quoted_paths() {
        let repo = tempfile::tempdir().unwrap();
        let root = repo.path().to_str().unwrap();
        let path = "crates/store/migrations/index/20261212120000_ø.sql";
        std::fs::create_dir_all(repo.path().join(DIR).join("index")).unwrap();
        std::fs::write(repo.path().join(path), "SELECT 1;").unwrap();
        process::run("git", &["-C", root, "init", "-q"]).unwrap();
        process::run("git", &["-C", root, "config", "core.quotePath", "true"]).unwrap();
        process::run("git", &["-C", root, "add", "-f", "--", path]).unwrap();
        let tree = process::output("git", &["-C", root, "write-tree"]).unwrap();
        assert_eq!(sql_at(root, tree.trim()).unwrap(), files(&[(path, "SELECT 1;")]));
    }

    #[test]
    fn only_conflicting_sql_can_enter_replay() {
        let old = files(&[("db/2.sql", "A")]);
        assert!(only_sql_changed(&old, &files(&[("db/2.sql", "B"), ("db/3.sql", "C")])));
        assert!(!only_sql_changed(&old, &old));
        assert!(!only_sql_changed(&old, &files(&[("db/2.sql", "A"), ("db/3.sql", "C")])));
        assert!(!only_sql_changed(&old, &files(&[("db/3.sql", "C")])));
        assert!(!only_sql_changed(&old, &files(&[("db/2.sql", "B"), ("db/1.sql", "C")])));
    }

    #[test]
    fn both_histories_must_run_in_both_profiles() {
        let mut runs = Vec::new();
        verify_histories("repair_old_new", |args| {
            assert!(args.contains(&"--no-tests=fail") && args.contains(&"repair_old_new"));
            runs.push((args[4].to_owned(), args.last().unwrap().to_string()));
            Ok(())
        })
        .unwrap();
        assert_eq!(runs.len(), 4);
        for profile in ["dev", "release"] {
            for history in ["test(=from_pending)", "test(=from_current)"] {
                assert!(runs.contains(&(profile.to_owned(), history.to_owned())));
                assert!(
                    verify_histories("repair_old_new", |args| {
                        if args.contains(&profile) && args.contains(&history) {
                            Err("failed".into())
                        } else {
                            Ok(())
                        }
                    })
                    .is_err()
                );
            }
        }
    }
}
