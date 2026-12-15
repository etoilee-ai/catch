//! Credentials recognised by their format, or by what carries them: an `Authorization` header or
//! a URL's userinfo.

use std::sync::LazyLock;

use regex::Regex;

use crate::{MASK, Redacted};

/// Credential formats matched whole.
static FORMATS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        // A private key block, from its BEGIN line to its END line.
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----",
        // AWS access key ids.
        r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
        // GitHub tokens, classic and fine-grained.
        r"\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})\b",
        // Anthropic, OpenAI and other `sk-` keys.
        r"\bsk-[A-Za-z0-9_-]{20,}",
        // Stripe secret and restricted keys.
        r"\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}\b",
        // Slack tokens.
        r"\bxox[abposr]-[A-Za-z0-9-]{10,}",
        // Google API keys.
        r"\bAIza[0-9A-Za-z_-]{35}",
        // JSON Web Tokens: a header, a payload and a signature.
        r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}",
    ]
    .iter()
    .map(|pattern| Regex::new(pattern).expect("a valid built-in pattern"))
    .collect()
});

/// Where a credential sits whatever its format: the `secret` group of each pattern is masked and
/// what is around it stays readable.
static CARRIERS: LazyLock<Vec<Regex>> = LazyLock::new(|| {
    [
        // An `Authorization` header's credentials: `Authorization: Bearer …`, `"Authorization":
        // "Basic …"`, `-H 'Authorization: token …'`. Its value is a token of RFC 6750's alphabet,
        // so `$TOKEN`, `${token}`, `{token}` and `<token>` never match.
        r#"(?i)\bauthorization["']?\s*[:=]\s*["'`]?(?:bearer|basic|token)[ \t]+(?P<secret>[A-Za-z0-9._~+/-]{8,}=*)"#,
        // The password in a URL: `postgres://user:password@host`.
        r#"(?i)\b[a-z][a-z0-9+.-]*://[^\s:/?#@"'`]*:(?P<secret>[^\s/?#@"'`]+)@"#,
    ]
    .iter()
    .map(|pattern| Regex::new(pattern).expect("a valid built-in pattern"))
    .collect()
});

pub(crate) fn mask(text: &str) -> Redacted {
    let mut masked = 0;
    let mut out = text.to_owned();
    for format in FORMATS.iter() {
        let replaced = format.replace_all(&out, |_: &regex::Captures<'_>| {
            masked += 1;
            MASK
        });
        out = replaced.into_owned();
    }
    for carrier in CARRIERS.iter() {
        let replaced = carrier.replace_all(&out, |captures: &regex::Captures<'_>| {
            let whole = captures.get(0).expect("the whole match");
            let secret = captures.name("secret").expect("every carrier names its secret");
            if stands_for_a_secret(secret.as_str()) {
                return whole.as_str().to_owned();
            }
            masked += 1;
            let (start, end) = (secret.start() - whole.start(), secret.end() - whole.start());
            format!("{}{MASK}{}", &whole.as_str()[..start], &whole.as_str()[end..])
        });
        out = replaced.into_owned();
    }
    Redacted { text: out, masked }
}

/// A variable or placeholder in a URL's password (`${DB_PASSWORD}`, `{password}`, `<password>`,
/// `%s`, as opposed to `%40`, an escaped character), or a credential a format masked already.
fn stands_for_a_secret(value: &str) -> bool {
    let format_spec = value.starts_with('%') && !value[1..].starts_with(|c: char| c.is_ascii_hexdigit());
    value.starts_with(['$', '{', '<']) || format_spec || value.contains(MASK)
}
