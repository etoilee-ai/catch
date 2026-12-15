//! npm dependencies are pinned to exact versions, like the Rust toolchain and the agent pins: an
//! install never picks a newer release on its own, and code that reaches into a package's
//! internals (the transcript virtualizer calls `@tanstack/react-virtual`'s `_didMount`) breaks only
//! in the pull request that raises the version.

use std::path::Path;

use serde_json::Value;

use crate::process;

const SECTIONS: [&str; 3] = ["dependencies", "devDependencies", "optionalDependencies"];

pub fn check(root: &Path) -> Result<(), String> {
    let mut problems = Vec::new();
    for file in process::repo_files(root)?.iter().filter(|file| is_manifest(file)) {
        let text = std::fs::read_to_string(root.join(file)).map_err(|err| format!("{file}: {err}"))?;
        let manifest: Value = serde_json::from_str(&text).map_err(|err| format!("{file}: {err}"))?;
        problems.extend(ranges(&manifest).into_iter().map(|problem| format!("{file}: {problem}")));
    }
    if problems.is_empty() {
        return Ok(());
    }
    Err(format!(
        "{}\nPin npm dependencies to an exact version (pnpm adds them so: `saveExact` in pnpm-workspace.yaml).",
        problems.join("\n")
    ))
}

fn is_manifest(file: &str) -> bool {
    (file == "package.json" || file.ends_with("/package.json")) && !file.starts_with("fixtures/")
}

fn ranges(manifest: &Value) -> Vec<String> {
    SECTIONS
        .iter()
        .filter_map(|section| Some((section, manifest.get(section)?.as_object()?)))
        .flat_map(|(section, deps)| {
            deps.iter().filter_map(move |(name, version)| {
                let version = version.as_str().unwrap_or_default();
                (!is_exact(version))
                    .then(|| format!("{section} {name} is \"{version}\", not an exact version"))
            })
        })
        .collect()
}

fn is_exact(version: &str) -> bool {
    if version.starts_with("workspace:") {
        return true;
    }
    let release = version.split(['-', '+']).next().unwrap_or_default();
    let parts: Vec<&str> = release.split('.').collect();
    parts.len() == 3 && parts.iter().all(|part| !part.is_empty() && part.bytes().all(|b| b.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ranges_are_rejected_and_exact_versions_pass() {
        let manifest = serde_json::json!({
            "dependencies": { "a": "1.2.3", "b": "^3.14.26", "c": "workspace:*", "d": "2.0.0-rc.1" },
            "devDependencies": { "e": "~1.0.0", "f": "1.x", "g": "latest" },
            "peerDependencies": { "react": ">=19" },
        });
        assert_eq!(
            ranges(&manifest),
            [
                "dependencies b is \"^3.14.26\", not an exact version",
                "devDependencies e is \"~1.0.0\", not an exact version",
                "devDependencies f is \"1.x\", not an exact version",
                "devDependencies g is \"latest\", not an exact version",
            ]
        );
    }
}
