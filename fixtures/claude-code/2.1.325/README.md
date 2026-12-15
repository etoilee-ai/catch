# Claude Code session metadata

Seven records from a local Claude Code 2.1.325 session, recorded on 2026-11-22 through
the SDK/ACP integration. `cargo xtask fixture` selected the custom title, agent name,
session ownership and two user/reply pairs. Paths, identifiers, names and prompt/reply
text were replaced with neutral examples. The metadata is not a conversation turn;
the first user prompt remains the conversation's title.

`projects/example-local-commands/local-commands.jsonl` contains original lines 9–10
of a local 2.1.325 SDK CLI session inspected on 2026-12-02: the local-command caveat
and a `/usage` invocation. Copied with `cargo xtask fixture --lines 9,10`, replacing
paths, source identifiers and timestamps. The caveat body became a length marker;
the command's complete envelope is unchanged. Every remaining string/key was reviewed.
This metadata-only excerpt does not claim a model request or a complete conversation.

The `projects/example-content` file adds eight selected records from a new disposable session
on 2026-11-25: a normal CLI seed followed by one real direct ACP resume. Source and wire IDs/paths
share the capture's replacement map; the standard fixture sanitizer keeps the 160-byte limit.
Paired requests/updates/responses, exact versions, selection and hashes live in
[`conversation-content/paired`](../../conversation-content/paired/capture/README.md).
Native App GUI acceptance is a separate check.

`projects/-Users-user-work-demo/format-metadata.jsonl` contains one example of each of 17
hook, deferred-tool, instruction, agent-listing and reminder attachment subtypes observed in
local 2.1.325 records on 2026-11-25. Selected records were passed through `cargo xtask fixture`
with explicit replacements for string payloads, identifiers, paths and timestamps. Structural
keys and type discriminators remain unchanged; every remaining string/key was reviewed.
These are metadata excerpts from several sessions, not a complete conversation chain.

On 2026-12-01 the same file gained one `permission-mode` record and one `budget_usd` attachment
from local 2.1.325 scripted `sdk-cli` sessions. They were copied with `cargo xtask fixture` and
explicit replacements for session/message identifiers, the project path, timestamp, entrypoint,
user type and branch. Every remaining string was reviewed; the budget figures are the run's own
test limit, not account data.

`projects/example-controls/compact.jsonl` is one native user record observed on 2026-12-07:
a complete `/compact` envelope with empty arguments. `cargo xtask fixture` replaced paths,
identifiers, branch, slug and timestamp; all remaining strings/keys were reviewed. The command
remains a history notice rather than a personal prompt. It is a record excerpt, not a full session.
