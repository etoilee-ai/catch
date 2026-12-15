//! Masks secrets in text the user is about to copy into another agent (NFR-08). Only formats that
//! are distinctive enough to name a credential are matched, so ordinary words and paths survive;
//! a value assigned to a name for a key, token, secret or password is masked, while code that
//! computes such a value is left as it is.

mod assigned;
mod formats;
#[cfg(test)]
mod tests;

/// What replaces a secret: plain enough for any agent to read as "something was removed here".
pub const MASK: &str = "[REDACTED]";

/// Text with its secrets masked, and how many were.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Redacted {
    pub text: String,
    pub masked: u32,
}

/// `text` with credential formats masked first, then the values given to secrets' names.
pub fn redact(text: &str) -> Redacted {
    let formats = formats::mask(text);
    let assigned = assigned::mask(&formats.text);
    Redacted { text: assigned.text, masked: formats.masked + assigned.masked }
}
