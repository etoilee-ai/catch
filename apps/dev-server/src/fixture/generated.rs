//! Text files the server writes into the home, for previews larger than the repository should
//! hold or at paths longer than a Windows checkout takes.

use std::path::{Path, PathBuf};

use serde::Deserialize;

/// The most a fixture's generated files may hold together.
const LIMIT: usize = 8 << 20;

/// `line` written `count` times at `to` under the home, each time ending in a newline.
#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Generated {
    pub to: PathBuf,
    pub line: String,
    pub count: usize,
}

impl Generated {
    fn bytes(&self) -> Option<usize> {
        self.line.len().checked_add(1)?.checked_mul(self.count)
    }
}

/// Refuses a destination outside the home and files larger than [`LIMIT`] together.
pub fn check(generated: &[Generated]) -> std::io::Result<()> {
    let mut total = 0usize;
    for file in generated {
        super::paths::destination(&file.to)?;
        total = file.bytes().and_then(|bytes| total.checked_add(bytes)).unwrap_or(usize::MAX);
    }
    if total > LIMIT {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            format!("generated fixture files hold {total} bytes, more than {LIMIT}"),
        ));
    }
    Ok(())
}

/// Writes the files [`check`] allowed when the fixture was read.
pub fn write(home: &Path, generated: &[Generated]) -> std::io::Result<()> {
    for file in generated {
        let path = home.join(&file.to);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(path, format!("{}\n", file.line).repeat(file.count))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn generated_files_are_written_under_the_home_within_the_limit() {
        let home = tempfile::tempdir().unwrap();
        let file: Generated =
            serde_json::from_value(json!({ "to": "work/big.txt", "line": "方案", "count": 3 })).unwrap();
        check(std::slice::from_ref(&file)).unwrap();
        write(home.path(), std::slice::from_ref(&file)).unwrap();
        assert_eq!(std::fs::read_to_string(home.path().join("work/big.txt")).unwrap(), "方案\n方案\n方案\n");

        let outside: Generated =
            serde_json::from_value(json!({ "to": "../out", "line": "x", "count": 1 })).unwrap();
        assert!(check(&[outside]).is_err());
        let huge: Generated =
            serde_json::from_value(json!({ "to": "a", "line": "x", "count": LIMIT })).unwrap();
        assert!(check(&[huge]).is_err());
    }
}
