# Conversation file-reference preview contract

`chat_reference_preview` is a read-only capability, separate from artifact preview and the existing
observed-file reveal/history commands. The first interface PR adds no clickable product UI. Its
consumer must retain the exact authored label and pass the selected entry, raw destination and
explicit inline-code/link kind. Plain text, fenced commands and image destinations are not proof.
The core verifies the corresponding actual Markdown node with the pinned parser before reading.
Inline-code paths are literal; link paths decode percent escapes once. File URIs accept only local
absolute destinations, never a server authority. The webview does not navigate a local URL.

The UI's optional file-shaped inline-code hints are conservative; the core remains authoritative.
A complete bare JSON object or array in inline code stays ordinary code, even when a key's colon or
a string's slash resembles a file location. Recognition uses JSON syntax within the existing
8,192-code-unit candidate bound, rather than rejecting filenames for brackets/braces or guessing
from a partial expression. `src/[slug].tsx`, `src/{x}.ts` and JSON-looking basenames with an extension
retain their literal path behavior. An explicit `./` prefix or actual Markdown destination can
still express a rare filename whose complete basename is itself JSON. Existing lexical operator
guards still apply to inline code with a path prefix. Markdown destinations do not run this
optional inline-code inference. The displayed code and original-message copy remain
unchanged; this does not interpret tool output or change core file authorization.

A control or redirection character (`;`, `&`, `|`, `<`, `>`) touching whitespace on either side,
or a word starting with an optional decimal descriptor and `<` / `>`, suppresses the hint.
Redirection destinations need no separating space: `cargo test 2>/dev/null` and `cmd >out.txt`
are expressions for this purpose. A `$(` opener or paired backticks anywhere, and leading variable
paths such as `$HOME/` or `${HOME}/`, also suppress the hint. No expression is evaluated or expanded.
Explicit `./`, `../`, absolute, drive, UNC and file-URI prefixes do not override these lexical cues.

Bare identifier calls such as `console.log()` (including optional member/call syntax) and numeric
dotted versions such as `1.2.3`, `v1.2.3-beta+4` or `1.2.3-beta.1+build.7` also suppress optional
inline-code hints. Prerelease/build suffixes may have a first alphanumeric/hyphen component followed
by numeric dotted components. Textual or mixed dotted suffixes remain possible filenames, including
`v1.2-notes.md`, `1.2.3-linux.tar.gz` and `1.2.3-release.7z`. The ambiguous `1.2.3-alpha.beta` also
remains a file candidate: this bounded hint does not decide every version/filename ambiguity. Ordinary
short filenames such as `a.b`, `.env` and `archive.7z`, and extensionless locations such as `foo:2`,
remain candidates. A literal filename identical to a call or version can be expressed with a path
component (`./console.log()`, `./1.2.3`), an explicit line location or an actual Markdown destination.
This distinction changes only the optional UI hint, never the authored value or read authorization.

Punctuation inside a filename remains literal: `src/a;b.ts:3`, `src/a|b.ts:3`, `src/a<b>.ts:3`,
`src/$HOME.ts:3` and `./$HOME/view.tsx:3` remain candidates. A filename containing a spaced operator
or substitution construct is ambiguous, even with an explicit path prefix: `src/a ;b.ts:3`,
`./src/a ; b.ts:3` and `src/a$(b).ts:3` need an actual Markdown destination to express the literal
path, for example `[file](<./src/a ; b.ts:3>)`. Actual Markdown destinations bypass this inference.
This is not a shell parser and does not recognize every command; operators without adjacent
whitespace, such as `./scripts/check.sh|tee`, can still resemble a literal filename.
The whole authored target and original-message copy remain unchanged in every case.

The scope contains agent, source session, an optional runtime or optional child branch, and the
expected directory currently displayed. Runtime and child branch cannot be combined. The expected
directory is only a stale-selection check against the authoritative reader, not read authorization.
Chat loads scoped recorded history through catch-query; a live preview reads only its selected
runtime. Every action rechecks both persisted session exclusion and the selected
runtime/branch directory exclusion. An unavailable history cannot be replaced with another session.

Only current files lexically and canonically inside that directory can be previewed. Home, its
ancestor directories and filesystem roots do not enable this body capability. The ancestry check
uses canonical directory components, including symlink aliases, while project directories below
home remain eligible. Existing observed actions retain
their existing permissions, including their distinct behavior for observed paths outside cwd.
The interface does not authorize arbitrary external files, credential browsing or historical file
versions. A directory symlink cannot make discovery leave the scope; a selected file symlink must
still resolve inside it, and a changed target is rejected before any preview is returned. Lexical
normalization proves scope only: actual IO preserves the authored path and cwd, including filesystem
semantics of `symlink/../file`. Missing intermediate components follow the host filesystem's lookup
semantics; Catch does not remove them itself or turn a reference containing `..` into a suffix guess.
On Windows, ordinary and verbatim local disk prefixes compare as the same volume. Relative paths
appended to a verbatim cwd use native backslash separators while preserving `.` / `..` components,
native filename units and directory-name case. The authored reference target stays unchanged;
this platform separator conversion does not extend local-only URI handling to UNC authorities.

Resolution checks a direct path first, then unique tool-observed component suffixes, then a bounded
search for shortened references such as `features/RequestCard.tsx:69`. An absolute missing path and
a traversing relative path never become suffix searches. Discovery uses ADR-0006's fixed Git builtin
with a 512 KiB output / five-second bound. Git's tracked and non-ignored untracked paths are current
file candidates, not evidence that a tool wrote them. Without Git, the fallback visits at most 8,192
directory entries, depth 32 and one second, never following directory symlinks or entering `.git`.
Matched Git paths are checked against current regular files before deciding uniqueness: deleted
tracked paths and directories do not count. That check has a one-second / 8,192-candidate bound within
the overall Git discovery deadline and does not follow directory symlinks. Any unreadable or
incomplete search fails explicitly; finding one early candidate does not prove it is unique.
Multiple matches, confirmed missing direct paths and search limits are separate typed outcomes.
An empty result in this bounded search returns `not_found_in_search`, not a claim that the file does
not exist: Git intentionally omits ignored files and submodule contents, and directory discovery
also respects its stated scope. An explicit in-scope direct path can still preview such a current
file; Catch does not expand this search to ignored files, submodules or other directories.

A preview reads at most a 512 KiB prefix of a regular UTF-8 file. Binary/control content is refused;
only an incomplete UTF-8 suffix at the truncation boundary is removed. Text and its line endings
otherwise remain exact. The resolved full path is returned without lossy filename substitution.
Lines and UTF-16 columns are one-based. LF and CR each end a line; CRLF is one boundary. Empty text
has line one and a final boundary creates a trailing empty line. `location` is `visible`,
`outside_preview`, `outside_file` or `outside_line`: the requested position is never clamped to a
plausible line, and a truncated prefix cannot establish that a later line is absent from the file.
Consumers must label this as the current file and display a location limit instead of pretending a
jump succeeded. Full-path copy uses the returned actual path; original message copy stays unchanged.

## Temporary raster screenshots

The project-only text rule has one additional, image-only capability: an absolute reference in the
selected message can name a file in the selected adapter's private user/project/session scratchpad.
The exact Markdown provenance, runtime/session identity, expected cwd, shutdown and exclusion checks
above run first. A child branch does not borrow its parent's scratchpad authority. Adapter absence
or an unrecognized layout fails closed. No suffix lookup or directory search runs outside cwd.

The adapter returns a trusted base and a component-only relative session root. Chat canonicalizes
only the base, then opens every root component, nested directory and final file without following
symlinks using held directory capabilities. `/tmp` and `/private/tmp` may spell the same OS base;
symlinks or Windows reparse points below it do not grant access to another session or external file.
Temporary-directory exclusion is checked before opening the image. Reads are bounded to 8 MiB;
only PNG, JPEG, WebP and GIF detected from the actual bytes are accepted, at most 8,192 pixels per
side, 16 million pixels total and 64 MiB decoder allocation. SVG, text, malformed images and images
with line/column positions are refused. The decoded first frame is re-encoded to a static PNG with
an 8 MiB output limit; animation frames, metadata and trailing bytes never reach the WebView. Missing temporary files keep the missing-file outcome.
The UI renders only the returned data URL in the existing current-file dialog, with full-path copy,
close/Escape and focus restoration. Browser decode failure is explicit and offers retry.

The reviewed Claude Code 2.1.325 layout is `<base>/claude-<uid>/<encoded-cwd>/<session>/scratchpad/`;
`CLAUDE_CODE_TMPDIR` overrides the base, otherwise the CLI uses `/tmp` (the current drive on Windows,
where its uid fallback is zero). Working directories encoded to more than 200 characters use an
unreviewed upstream hash and remain outside this capability. Other adapters default to no temporary
scope until their layout has a compatibility contract. The source parser and archive are unchanged.
