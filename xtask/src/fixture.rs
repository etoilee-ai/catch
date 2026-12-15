//! `cargo xtask fixture <in.jsonl> <out.jsonl> [--lines 1,4,7-9] [--replace <from>=<to>]...`: copies
//! chosen records of a real session file with personal data replaced. It keeps every record's structure, which is what the
//! adapter tests need, and replaces content a reviewer cannot check line by line. The result must
//! still be read before it is committed (see the session-fixture skill).

use serde_json::Value;

/// Strings longer than this are replaced by their length; they are prompts, tool output, file
/// contents or injected context, never structure.
const MAX_KEPT: usize = 160;
const HOME: &str = "/Users/user";

pub fn run(args: &[String]) -> Result<(), String> {
    let usage =
        "usage: cargo xtask fixture <in.jsonl> <out.jsonl> [--lines 1,4,7-9] [--replace <from>=<to>]...";
    let [input, output, ..] = args else {
        return Err(usage.to_owned());
    };
    let mut selection = None;
    let mut replacements = Vec::new();
    for pair in args[2..].chunks(2) {
        match pair {
            [flag, spec] if flag == "--lines" => selection = Some(parse_lines(spec)?),
            [flag, spec] if flag == "--replace" => {
                let (from, to) = spec.split_once('=').ok_or_else(|| usage.to_owned())?;
                replacements.push((from.to_owned(), to.to_owned()));
            }
            _ => return Err(usage.to_owned()),
        }
    }
    let text = std::fs::read_to_string(input).map_err(|err| format!("{input}: {err}"))?;
    let home = std::env::home_dir().map(|h| h.to_string_lossy().into_owned()).unwrap_or_default();
    let mut out = String::new();
    for (index, line) in text.lines().enumerate() {
        if selection.as_ref().is_some_and(|wanted| !wanted.contains(&(index + 1))) {
            continue;
        }
        let mut value: Value =
            serde_json::from_str(line).map_err(|err| format!("line {}: {err}", index + 1))?;
        replace(&mut value, &replacements).map_err(|err| format!("line {}: {err}", index + 1))?;
        sanitize(&mut value, &home).map_err(|err| format!("line {}: {err}", index + 1))?;
        out.push_str(&value.to_string());
        out.push('\n');
    }
    std::fs::write(output, out).map_err(|err| format!("{output}: {err}"))?;
    eprintln!("wrote {output}; read it before committing: short strings are kept as they are");
    Ok(())
}

fn parse_lines(spec: &str) -> Result<Vec<usize>, String> {
    let mut lines = Vec::new();
    for part in spec.split(',') {
        let bad = || format!("bad line selection `{part}`");
        match part.split_once('-') {
            Some((a, b)) => {
                let (a, b) = (a.parse::<usize>().map_err(|_| bad())?, b.parse::<usize>().map_err(|_| bad())?);
                lines.extend(a..=b);
            }
            None => lines.push(part.parse().map_err(|_| bad())?),
        }
    }
    Ok(lines)
}

/// Applies `--replace` pairs to every string and object key, before sanitizing, so a replacement
/// can rewrite a long prompt into a short one that survives, or tell two colliding keys apart.
/// Two keys that a replacement turns into one are an error, not a silently dropped field.
fn replace(value: &mut Value, replacements: &[(String, String)]) -> Result<(), String> {
    let apply =
        |text: &str| replacements.iter().fold(text.to_owned(), |text, (from, to)| text.replace(from, to));
    match value {
        Value::String(text) => *text = apply(text),
        Value::Array(items) => {
            for item in items {
                replace(item, replacements)?;
            }
        }
        Value::Object(map) => {
            for (key, mut item) in std::mem::take(map) {
                replace(&mut item, replacements)?;
                let key = apply(&key);
                if map.insert(key.clone(), item).is_some() {
                    return Err(format!(
                        "--replace turns two keys into `{key}`; change the replacement pairs so the keys stay distinct"
                    ));
                }
            }
        }
        _ => {}
    }
    Ok(())
}

/// Sanitizes string values and object keys; keys are only rewritten for homes and emails, never
/// replaced by their length, and two keys that would become one are an error.
fn sanitize(value: &mut Value, home: &str) -> Result<(), String> {
    match value {
        Value::String(text) => *text = sanitize_text(text, home),
        Value::Array(items) => {
            for item in items {
                sanitize(item, home)?;
            }
        }
        Value::Object(map) => {
            let mut clean = serde_json::Map::new();
            for (key, mut item) in std::mem::take(map) {
                sanitize(&mut item, home)?;
                let key = replace_personal(&key, home);
                if clean.insert(key.clone(), item).is_some() {
                    return Err(format!("two keys sanitize to `{key}`; rename one with --replace"));
                }
            }
            *map = clean;
        }
        _ => {}
    }
    Ok(())
}

fn sanitize_text(text: &str, home: &str) -> String {
    if text.len() > MAX_KEPT {
        return format!("[sanitized: {} bytes]", text.len());
    }
    replace_personal(text, home)
}

/// Home directories and email addresses.
fn replace_personal(text: &str, home: &str) -> String {
    let mut text = if home.len() > 1 { text.replace(home, HOME) } else { text.to_owned() };
    for prefix in ["/Users/", "/home/", "C:\\Users\\"] {
        text = replace_user_dirs(&text, prefix);
    }
    replace_emails(&text)
}

/// `/Users/alice/x` becomes `/Users/user/x`.
fn replace_user_dirs(text: &str, prefix: &str) -> String {
    let mut out = String::new();
    let mut rest = text;
    while let Some(at) = rest.find(prefix) {
        out.push_str(&rest[..at + prefix.len()]);
        rest = &rest[at + prefix.len()..];
        let end = rest.find(['/', '\\', '"', ' ']).unwrap_or(rest.len());
        out.push_str("user");
        rest = &rest[end..];
    }
    out.push_str(rest);
    out
}

fn replace_emails(text: &str) -> String {
    let is_part = |c: char| c.is_ascii_alphanumeric() || "._%+-".contains(c);
    let words: Vec<String> = text
        .split(' ')
        .map(|word| {
            let trimmed = word.trim_matches(|c: char| !is_part(c) && c != '@');
            match trimmed.split_once('@') {
                Some((user, domain))
                    if !user.is_empty()
                        && domain.contains('.')
                        && trimmed.chars().all(|c| is_part(c) || c == '@') =>
                {
                    word.replace(trimmed, "user@example.com")
                }
                _ => word.to_owned(),
            }
        })
        .collect();
    words.join(" ")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replaces_homes_emails_and_long_text() {
        assert_eq!(sanitize_text("/root/.claude/x", "/root"), "/Users/user/.claude/x");
        assert_eq!(sanitize_text("cd /Users/alice/code && ls", ""), "cd /Users/user/code && ls");
        assert_eq!(sanitize_text("mail bob.smith@corp.io now", ""), "mail user@example.com now");
        assert_eq!(sanitize_text(&"x".repeat(200), ""), "[sanitized: 200 bytes]");
    }

    #[test]
    fn object_keys_are_sanitized_too() {
        let mut value = serde_json::json!({ "/Users/alice/a.rs": 1, "type": "edit" });
        sanitize(&mut value, "").unwrap();
        assert_eq!(value, serde_json::json!({ "/Users/user/a.rs": 1, "type": "edit" }));
        let mut clash = serde_json::json!({ "/Users/alice/a.rs": 1, "/Users/bob/a.rs": 2 });
        assert!(sanitize(&mut clash.clone(), "").is_err());
        replace(&mut clash, &[("/Users/bob/".to_owned(), "/Users/user/other/".to_owned())]).unwrap();
        sanitize(&mut clash, "").unwrap();
        assert_eq!(clash, serde_json::json!({ "/Users/user/a.rs": 1, "/Users/user/other/a.rs": 2 }));
        let mut merged = serde_json::json!({ "/Users/alice/a.rs": 1, "/Users/bob/a.rs": 2 });
        assert!(replace(&mut merged, &[("/Users/bob/".to_owned(), "/Users/alice/".to_owned())]).is_err());
    }
}
