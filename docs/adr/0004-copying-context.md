# ADR-0004: Copying a conversation's context

- Status: accepted, 2026-11-20
- Requirements: PRD FR-18 (a conversation or a project as context), FR-30 (today's conversations), NFR-08
  (secrets)

## Context

Users carry what an agent did into another agent by pasting text. Catch calls no model, so the
text can only hold what was said and what can be counted (AGENTS.md). Session content can hold
API keys and tokens, and pasting it into another agent sends it to that agent's provider.

## Decisions

### 1. What the text holds

One conversation becomes Markdown with its agent, its project, the last three turns of its main
thread (each prompt and what followed it), the user's first message when those turns do not
begin with it, and the files it created or modified. Messages are quoted verbatim; an agent's
reply is cut after 800 characters with a visible mark, because its opening says what it did and
the receiving agent can ask for more. Sub-agents' threads stay out: the user did not say them.

Today's conversations are the ones with activity since the start of the user's day, grouped by
project, each with its first message on one line, its agent and the names of up to ten changed
files. The UI passes the start of the day, since only it knows the user's time zone.

A project becomes Markdown with its name and directory, what it is for as the project page says it
(what the user wrote, else its README's first paragraph, else the first thing the user said in it;
the heading says which), the first message of each of its ten latest conversations on one line with
its agent, and the paths of the ten artifacts written most recently that are still on disk. The
rest of each list is counted, not named: the receiving agent can open the project for more.

The headings follow the UI's language (`zh` or `en`); the conversation itself is never translated.
The text is built in `catch-engine` (`context`), so the desktop app and `catch context` give the
same result.

### 2. Masking secrets

`catch-redact` masks every part of the text that comes from a session as it goes in: each
message before it is shortened, since a cut through a secret leaves a part no pattern
recognises, and the project and file paths around it. The finished text is not read again: a cut
makes no new secret, while a cut call (`api_key=os.ge…`) would pass for a literal value. The
result says how many were masked. It matches credential formats distinctive enough not to hit
ordinary words (private key blocks, AWS key ids, GitHub, OpenAI/Anthropic `sk-`, Stripe, Slack
and Google keys, JSON Web Tokens), what carries a credential whatever its format (the
credentials of an `Authorization` header after `Bearer`, `Basic` or `token`, and the password in
a URL, `scheme://user:password@host`, keeping the scheme, user, host and path; a variable or
placeholder there, such as `$TOKEN`, `${…}`, `{…}`, `<…>` or `%s`, stays) and the value assigned
to the name of an API key, secret, token or password. Such a name ends at the keyword or goes on
after `_` or `-` (`AWS_SECRET_ACCESS_KEY`, not `max_tokens`). A quoted value is masked whole, up
to the first quote no backslash escapes. An unquoted one is masked always in a shell,
`.env` or command-line assignment: `name=value` without spaces that is not an argument of a call
(the innermost open parenthesis before it, in its paragraph, follows a name), or that stands in
a quoted string; the value runs to the next space or to the quote, backtick or parenthesis
around the assignment. A URL whose password the carrier masked (`postgres://app:[REDACTED]@db`)
is left as it is, keeping its scheme, user and host. Any other mask spares nothing: a value that
holds one is masked by these rules all the same, since the rest of it may be secret too.
Elsewhere it is masked when it is one word of six or more characters with a digit or a symbol
other than `_`. Code that reads or computes the value (a call such as `os.getenv("KEY")`, a
keyword argument such as `password=pwd`, a member path such as `process.env.KEY`, `$VAR`) is
left as it is, since masking it would change the code the user copies. It does not
guess from entropy: a masked path or hash would make the text wrong, and a missed secret of an
unknown format is the trade-off. Only engine use cases call it
(`cargo deny` wrapper), so redaction is not scattered across apps.

### 3. How far masking goes

The credential formats are the reliable part: each names a credential by its shape. Masking a
value by the name it is assigned to is a best-effort heuristic. It reads the common shapes of
shells, `.env` files, command lines and configuration, not every language, so it can miss a
secret or mask code, and Catch does not promise it finds every secret.

Its rules change only for:

- a crash or a performance problem;
- a common real leak: `.env` lines, command-line arguments, JSON or YAML configuration,
  `Authorization` headers, passwords in URLs and the like;
- masking that breaks common code so badly the copied text is no longer usable.

Any other edge case is answered in review with this trade-off and closed; the rules do not grow
for it.

### 4. Telling the user

Since masking can miss, every copy tells the user how many secrets were masked and asks them to
check the text before pasting: 「已打码 N 处，粘贴前请检查」, in English "N secrets masked. Check
before pasting." N is `ContextText.masked`. `catch context` prints it on stderr, so stdout stays
the Markdown alone; the copy buttons come with the conversation and project pages, which carry
this message.
