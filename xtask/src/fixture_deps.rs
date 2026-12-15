//! The fixture loader can create invented data, so only development dependencies may reach it.

use serde::Deserialize;

use crate::process;

#[derive(Deserialize)]
struct Metadata {
    packages: Vec<Package>,
}

#[derive(Deserialize)]
struct Package {
    name: String,
    dependencies: Vec<Dependency>,
}

#[derive(Deserialize)]
struct Dependency {
    name: String,
    kind: Option<String>,
}

pub fn check() -> Result<(), String> {
    // Cargo resolves aliases, workspace inheritance and target-specific dependencies for us.
    let json = process::output("cargo", &["metadata", "--locked", "--no-deps", "--format-version", "1"])?;
    evaluate(serde_json::from_str(&json).map_err(|err| format!("cargo metadata: {err}"))?)
}

fn evaluate(metadata: Metadata) -> Result<(), String> {
    let mut problems = Vec::new();
    for package in metadata.packages {
        for dep in package.dependencies {
            if dep.name == "catch-fixture"
                && dep.kind.as_deref() != Some("dev")
                && package.name != "catch-dev-server"
            {
                problems.push(format!("{} uses catch-fixture as a {} dependency; only dev-dependencies and catch-dev-server may use it (ADR-0013)", package.name, dep.kind.as_deref().unwrap_or("normal")));
            }
        }
    }
    if problems.is_empty() { Ok(()) } else { Err(problems.join("\n")) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renamed_target_specific_and_build_dependencies_cannot_ship_fixtures() {
        for package in ["catch-engine", "catch-cli", "catch-desktop", "catch-dev-server"] {
            for kind in [None, Some("build"), Some("dev")] {
                let json = serde_json::json!({"packages": [{"name": package, "dependencies": [{
                    "name": "catch-fixture", "rename": "test_data", "kind": kind, "target": "cfg(windows)"
                }]}]});
                assert_eq!(
                    evaluate(serde_json::from_value(json).unwrap()).is_ok(),
                    package == "catch-dev-server" || kind == Some("dev")
                );
            }
        }
    }
}
