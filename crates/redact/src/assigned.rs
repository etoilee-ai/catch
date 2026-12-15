//! Values assigned to the name of an API key, secret, token or password: masked where they are
//! literal, left as they are where they are code.

use std::ops::Range;
use std::sync::LazyLock;

use regex::Regex;

use crate::{MASK, Redacted};

/// A name for a key, token, secret or password (`OPENAI_API_KEY`, `AWS_SECRET_ACCESS_KEY`,
/// `accessToken`, `"password"`) and the `=` or `:` that assigns to it. The word must end at the
/// keyword or continue after `_` or `-`, so `max_tokens` and `TOKENIZERS_PARALLELISM` are not
/// names of secrets.
static ASSIGNED: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r#"(?i)\b(?P<name>[a-z0-9_-]*(?:api[_-]?key|secret|token|passw(?:or)?d)(?:[_-][a-z0-9_-]*)?)\b(?P<quote>["']?)(?P<before>\s*)(?P<delimiter>[:=])(?P<after>\s*)"#,
    )
    .expect("a valid built-in pattern")
});

/// A value that starts with a URL whose password the URL carrier masked
/// (`postgres://app:[REDACTED]@db`, `redis://:[REDACTED]@cache`).
static MASKED_URL: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(&format!(r#"^[A-Za-z][A-Za-z0-9+.-]*://[^\s:/?#@"'`]*:{}@"#, regex::escape(MASK)))
        .expect("a valid built-in pattern")
});

/// Masks the values given to secrets' names in `text`, whose credential formats are masked already.
pub(crate) fn mask(text: &str) -> Redacted {
    let mut masked = 0;
    let mut assigned = String::with_capacity(text.len());
    let mut last = 0;
    let mut enclosures = Enclosures::default();
    for captures in ASSIGNED.captures_iter(text) {
        let whole = captures.get(0).expect("the whole match");
        // A match inside a value masked just before is part of that value.
        if whole.start() < last {
            continue;
        }
        let rest = &text[whole.end()..];
        let around = enclosures.at(text, whole.start(), !captures["quote"].is_empty());
        // A shell, `.env` or command-line assignment (`DB_PASSWORD=…`, `--password=…`) is `=`
        // with no spaces, unless it is an argument of a call (`login(password=pwd)`); inside a
        // string it is literal again (`run(["-e", "DB_PASSWORD=…"])`).
        let shell = captures["before"].is_empty()
            && &captures["delimiter"] == "="
            && captures["after"].is_empty()
            && (around.in_string || !around.in_call);
        let quantity = names_a_quantity(&captures["name"]);
        let Some((value, counted)) = assigned_value(rest, shell, around.closer, quantity) else { continue };
        assigned.push_str(&text[last..whole.end() + value.start]);
        assigned.push_str(MASK);
        last = whole.end() + value.end;
        masked += u32::from(counted);
    }
    assigned.push_str(&text[last..]);
    Redacted { text: assigned, masked }
}

/// What surrounds an assignment.
struct Enclosure {
    /// It is an argument of a call: the innermost open parenthesis follows a name (`f(`), on
    /// this line or an earlier one of the same paragraph.
    in_call: bool,
    /// It stands inside a quoted string or code span opened on its line.
    in_string: bool,
    /// What closes the innermost quote, backtick or parenthesis around it, which ends its value.
    closer: Option<char>,
}

/// Reads the text from left to right as far as each assignment and keeps what is open there:
/// the parentheses of the paragraph and the string of the line. Each character is read once,
/// however many assignments a message holds.
#[derive(Default)]
struct Enclosures {
    pos: usize,
    prev: Option<char>,
    /// The line read so far holds only spaces; a newline then ends a paragraph.
    blank_line: bool,
    /// Open parentheses of the paragraph: where each opened and whether it follows a name.
    parens: Vec<(usize, bool)>,
    /// The quoted string or code span open on the line: where it opened and its quote. An
    /// apostrophe after a letter or digit (`it's`) opens none.
    string: Option<(usize, char)>,
}

impl Enclosures {
    /// What surrounds the assignment whose name starts at `start`. `name_quoted` says the name
    /// has quotes of its own (`"token": …`), which open no string around the assignment.
    fn at(&mut self, text: &str, start: usize, name_quoted: bool) -> Enclosure {
        for (offset, c) in text[self.pos..start].char_indices() {
            let i = self.pos + offset;
            match (self.string, c) {
                (_, '\n') => {
                    if self.blank_line {
                        self.parens.clear();
                    }
                    self.blank_line = true;
                    self.string = None;
                }
                (Some((_, quote)), c) if c == quote => self.string = None,
                (None, '"' | '`') => self.string = Some((i, c)),
                (None, '\'')
                    if !self.prev.is_some_and(char::is_alphanumeric) || string_prefix(&text[..i]) =>
                {
                    self.string = Some((i, c));
                }
                (None, '(') => {
                    let call = self.prev.is_some_and(|p| p.is_alphanumeric() || p == '_');
                    self.parens.push((i, call));
                }
                (None, ')') => {
                    self.parens.pop();
                }
                _ => {}
            }
            if !c.is_whitespace() {
                self.blank_line = false;
            }
            self.prev = Some(c);
        }
        self.pos = start;
        let in_call = self.parens.last().is_some_and(|&(_, call)| call);
        let string = self.string.filter(|_| !name_quoted);
        let paren = self.parens.last().filter(|&&(_, call)| !call).map(|&(i, _)| (i, ')'));
        Enclosure { in_call, in_string: string.is_some(), closer: string.max(paren).map(|(_, c)| c) }
    }
}

/// The name's last part says it holds an amount (`TOKEN_LIMIT`, `token_budget`,
/// `password_min_length`) rather than a secret.
fn names_a_quantity(name: &str) -> bool {
    let last = name.rsplit(['_', '-']).next().unwrap_or(name).to_ascii_lowercase();
    matches!(
        last.as_str(),
        "limit"
            | "budget"
            | "count"
            | "length"
            | "len"
            | "size"
            | "max"
            | "min"
            | "ttl"
            | "expiry"
            | "expires"
            | "timeout"
            | "version"
            | "age"
            | "lifetime"
            | "seconds"
            | "days"
            | "bytes"
    )
}

/// An amount as settings write it: digits with `_`, `,` or `.` between them and at most a short
/// unit (`4096`, `128_000`, `15m`, `30s`, `10MB`).
fn is_amount(value: &str) -> bool {
    let digits = value.find(|c: char| !(c.is_ascii_digit() || "_,.".contains(c))).unwrap_or(value.len());
    let unit = &value[digits..];
    value.starts_with(|c: char| c.is_ascii_digit())
        && unit.len() <= 3
        && unit.chars().all(|c| c.is_ascii_alphabetic())
}

/// The letters right before an apostrophe are a string prefix (`f'…'`, `rb'…'`), so it opens a
/// string rather than ending a word as in `it's`.
fn string_prefix(before: &str) -> bool {
    let start = before
        .char_indices()
        .rev()
        .find(|&(_, c)| !(c.is_alphanumeric() || c == '_'))
        .map_or(0, |(i, c)| i + c.len_utf8());
    matches!(before[start..].to_ascii_lowercase().as_str(), "f" | "r" | "b" | "u" | "rb" | "br" | "fr" | "rf")
}

/// Where the value assigned to a secret's name lies in `rest`, the text after the delimiter, or
/// `None` when what follows is code or a reference rather than the secret itself, and whether it
/// is a secret not counted yet. A quoted value
/// is masked whole, spaces included. An unquoted one is masked in a shell assignment
/// (`NAME=value`, which is always literal: digits, dots and brackets too); elsewhere only when it
/// is a single word of six or more
/// characters with a digit or a symbol other than `_`, since `password: string`,
/// `api_key=api_key` or `token = getToken()` are code.
/// `quantity` says the name ends in a word for an amount (`token_limit`, `password_min_length`),
/// so a number given to it is a setting, not a secret.
fn assigned_value(
    rest: &str,
    shell: bool,
    closer: Option<char>,
    quantity: bool,
) -> Option<(Range<usize>, bool)> {
    if let Some(quote) = rest.chars().next().filter(|c| matches!(c, '"' | '\'' | '`')) {
        let len = string_len(&rest[1..], quote)?;
        let content = &rest[1..1 + len];
        if quantity && is_amount(content) {
            return None;
        }
        // A value holding a mask (`"Bearer [REDACTED] fallback"`) is masked whole, since the rest
        // of it may be secret too, but its credential was counted already.
        return (len > 0 && content != MASK).then_some((1..1 + len, !content.contains(MASK)));
    }
    // A URL whose password the URL carrier masked and counted keeps its scheme, user and host.
    // Any other mask in a value spares nothing: what it holds besides the mask may be secret.
    if MASKED_URL.is_match(rest) {
        return None;
    }
    // A shell value runs to the next space or to the character closing around the assignment,
    // taking quoted parts in it (`prefix"suffix"`); in code, punctuation ends a word. That
    // character closes only where an ASCII word ends, so an apostrophe inside `it'sTheKey` does
    // not, while a backtick right before Chinese prose does.
    let closes = |i: usize, c: char| {
        Some(c) == closer && !rest[i + c.len_utf8()..].starts_with(|n: char| n.is_ascii_alphanumeric())
    };
    let end = rest
        .char_indices()
        .find(|&(i, c)| c.is_whitespace() || closes(i, c) || (!shell && "\"'`,;(){}<>[]".contains(c)))
        .map_or(rest.len(), |(i, _)| i);
    // Punctuation that ends a sentence or a command is not part of the value.
    let word = rest[..end].trim_end_matches(['.', '!', '?', ':', ',', ';']);
    // A format masked this very value and counted it.
    if word == MASK || quantity && is_amount(word) {
        return None;
    }
    // What follows a name or member path: a call, a generic type or an index (`os.getenv("KEY")`,
    // `Option<String>`) makes it code.
    let path_end = rest.find(|c: char| !(c.is_alphanumeric() || "_$.".contains(c))).unwrap_or(rest.len());
    let after_path = (path_end > 0 && rest.starts_with(|c: char| c.is_alphabetic() || c == '_'))
        .then(|| rest[path_end..].chars().next())
        .flatten();
    if shell {
        // Only a variable set from another (`$OTHER`, `%OTHER%`), a call or a lookup by a quoted
        // key (`os.environ["KEY"]`) is not the secret itself; other brackets are part of a
        // literal value (`Summer[2024]`).
        let keyed = after_path == Some('[') && rest[path_end + 1..].starts_with(['"', '\'']);
        let reference = word.starts_with(['$', '%']) || after_path == Some('(') || keyed;
        // A value that starts with a mask had its own credential masked and counted by a format;
        // a mask further on belongs to a later assignment and takes nothing off this count.
        return (!word.is_empty() && !reference).then_some((0..word.len(), !word.starts_with(MASK)));
    }
    let code = matches!(after_path, Some('(' | '<' | '['));
    let reference = word.starts_with(['$', '%']) || is_member_path(word);
    let identifier = word.chars().all(|c| c.is_alphabetic() || c == '_');
    // Six characters keep small settings (`token_limit: 4096`) while numeric secrets go.
    let literal = word.chars().count() >= 6 && !identifier;
    (!word.is_empty() && !code && !reference && literal).then_some((0..word.len(), true))
}

/// The length of a string's content in `body`, the text after its opening `quote`, or `None`
/// when its line ends first. A quote after a backslash is part of the string (`"abc\"def"`),
/// unless no other quote on the line closes it, as in a shell's `'C:\dir\'`, whose backslashes
/// escape nothing.
fn string_len(body: &str, quote: char) -> Option<usize> {
    let line = &body[..body.find('\n').unwrap_or(body.len())];
    let mut escaped = false;
    let unescaped = line.char_indices().find(|&(_, c)| {
        let closes = c == quote && !escaped;
        escaped = c == '\\' && !escaped;
        closes
    });
    unescaped.or_else(|| line.char_indices().find(|&(_, c)| c == quote)).map(|(i, _)| i)
}

/// `process.env.OPENAI_API_KEY`, `config.token`: a value read from elsewhere, not the value.
fn is_member_path(word: &str) -> bool {
    word.contains('.')
        && word.split('.').all(|part| {
            part.starts_with(|c: char| c.is_alphabetic() || c == '_')
                && part.chars().all(|c| c.is_alphanumeric() || c == '_' || c == '$')
        })
}
