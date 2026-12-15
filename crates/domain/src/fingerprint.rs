//! What the archive keeps of a write's change so that `catch file --lines` can still tell which
//! lines it added once the agent has deleted its session file (ADR-0016).

/// One hunk of a write's change as its fingerprint keeps it: the ranges, how many lines it added
/// and removed, and each line of its new side without its text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FingerprintHunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub added: u32,
    pub removed: u32,
    /// The lines the hunk left in the file, kept or added, in order.
    pub lines: Vec<FingerprintLine>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FingerprintLine {
    /// Whether the hunk added the line rather than kept it.
    pub added: bool,
    /// The unsalted xxh3-64 of the line without any whitespace; none for a blank line.
    pub hash: Option<u64>,
}

/// One hunk of a write's change as an agent's archive keeps it beside or without a fingerprint:
/// its ranges, and the xxh3 of each line exactly as the change recorded it, its leading `' '`,
/// `'+'` or `'-'` included (ADR-0016 §5). A line can be told from it only by someone who knows its exact text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkedHunk {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub lines: Vec<u64>,
}

/// Where one hunk of a write's change was and how many lines it added and removed, as the archive
/// keeps them when the change itself cannot be read (ADR-0016 §5).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HunkRange {
    pub old_start: u32,
    pub old_lines: u32,
    pub new_start: u32,
    pub new_lines: u32,
    pub added: u32,
    pub removed: u32,
}

/// Whether `path` names a file that usually holds secrets, whose changes keep no fingerprint: such
/// files are mostly short assignments, and a hash of each line would not stop someone from guessing
/// their values (ADR-0016 §2).
pub fn holds_secrets(path: &str) -> bool {
    let name = path.rsplit(['/', '\\']).next().unwrap_or(path).to_lowercase();
    name == ".env"
        || name.starts_with(".env.")
        || [".npmrc", ".pypirc", ".netrc", "credentials", "id_rsa", "id_ecdsa", "id_ed25519", "id_dsa"]
            .contains(&name.as_str())
        || [".pem", ".key", ".p12", ".pfx", ".jks", ".keystore"].iter().any(|end| name.ends_with(end))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_that_usually_hold_secrets_are_named_by_their_name_alone_in_any_case() {
        for secret in [
            "/w/.env",
            "/w/.env.local",
            "C:\\w\\.ENV.production",
            "/home/u/.npmrc",
            "/home/u/.aws/credentials",
            "/home/u/.ssh/id_ed25519",
            "/w/certs/server.PEM",
            "/w/release.keystore",
        ] {
            assert!(holds_secrets(secret), "{secret}");
        }
        for other in ["/w/.envrc", "/w/env.ts", "/w/.ssh/id_ed25519.pub", "/w/keys.rs", "/w/credentials.md"] {
            assert!(!holds_secrets(other), "{other}");
        }
    }
}
