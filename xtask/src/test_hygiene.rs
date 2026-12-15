//! Tests of source consumers must enable the real-home tripwire even when run one package at a time.

use std::path::Path;
use toml::Value;

fn document(path: &Path) -> Result<Value, String> {
    toml::from_str(&std::fs::read_to_string(path).map_err(|error| error.to_string())?)
        .map_err(|error| error.to_string())
}

fn has_guard(value: Option<&Value>) -> bool {
    value
        .and_then(|v| v.get("features"))
        .and_then(Value::as_array)
        .is_some_and(|features| features.iter().any(|f| f.as_str() == Some("test-isolation")))
}

pub fn check(root: &Path) -> Result<(), String> {
    let workspace = document(&root.join("Cargo.toml"))?;
    if has_guard(
        workspace.get("workspace").and_then(|v| v.get("dependencies")).and_then(|v| v.get("catch-source")),
    ) {
        return Err("test-isolation belongs in dev-dependencies, not production; see docs/testing.md".into());
    }
    let members = workspace["workspace"]["members"].as_array().ok_or("missing workspace members")?;
    for member in members {
        let member = member.as_str().ok_or("workspace member is not a path")?;
        validate(member, &document(&root.join(member).join("Cargo.toml"))?)?;
    }
    Ok(())
}

fn validate(member: &str, manifest: &Value) -> Result<(), String> {
    let dependency = manifest.get("dependencies").and_then(|v| v.get("catch-source"));
    if dependency.is_none() {
        return Ok(());
    }
    let dev = manifest.get("dev-dependencies").and_then(|v| v.get("catch-source"));
    if has_guard(dependency) || !has_guard(dev) {
        return Err(format!(
            "{member}: enable catch-source's test-isolation feature only in dev-dependencies; see docs/testing.md"
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn removing_the_per_package_guard_is_a_failing_repository_check() {
        let correct: Value = toml::from_str(
            r#"
            [dependencies]
            catch-source.workspace = true
            [dev-dependencies]
            catch-source = { workspace = true, features = ["test-isolation"] }
        "#,
        )
        .unwrap();
        validate("test-consumer", &correct).unwrap();
        let mut missing = correct.clone();
        missing.as_table_mut().unwrap().remove("dev-dependencies");
        assert!(validate("test-consumer", &missing).unwrap_err().contains("docs/testing.md"));
        let mut production = correct.clone();
        production["dependencies"]["catch-source"] = correct["dev-dependencies"]["catch-source"].clone();
        assert!(validate("test-consumer", &production).is_err());
    }
}
