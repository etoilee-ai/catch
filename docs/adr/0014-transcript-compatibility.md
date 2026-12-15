# ADR-0014: Transcript compatibility and upstream reference readers

- Status: accepted, 2026-11-25; amended 2026-12-03 and 2026-12-04 for unreviewed metadata
  and 2026-12-05 for the recorded paths, updated 2026-12-12 for local diagnostics
- Context: compatibility testing found missed queued content blocks and silent nested drift.

## Decisions

### Keep ownership of the archive and product semantics

The Rust adapters remain the production readers. They must work without an agent process,
credentials or networking, and must parse archived records after upstream deletes the source.
Catch keeps the user's words rather than replacing them with titles or compacted summaries.
An upstream reader's output is evidence about its protocol, not an automatic definition of
Catch's prompts, counts or privacy policy.

### Normalize human input before interpreting individual blocks

Claude busy-turn input is a `queued_command` attachment with an explicit human origin. Its
`prompt` accepts both a string and a list of content blocks. Text keeps its whitespace/order;
an image without text counts as an image prompt. Rich history reads images from the original
file, while the reducer replaces image/document string leaves with length/hash markers.
An absent origin does not establish a human author: real task and CI notifications omit it.
Unknown prompt shapes are retained and diagnosed, never stringified into invented user words.

Parser-version replay recovers earlier queued arrays without needing the source. A targeted,
idempotent archive redactor removes image/document sources accidentally retained by older
reducers, before indexing. The store replaces record bodies transactionally per file, preserving
file identity, source cursor, sequence numbers and unchanged records. It does not re-run all old
reduction rules, which could hash stripped markers instead of their original payloads.
Existing backup snapshots retain their original content until the normal retention policy removes
them. Recovery removes the derived index before restoring any backup blocks, so even an
interrupted repair cannot skip current redaction during replay. This repair does not claim
secure erasure of SQLite pages, WAL frames or older backups.

### Archive structural identity before projecting a conversation

[The archive contract](../transcript-archive-contract.md) specifies record, input and delivery
identity, source/injection markers and compaction reconnection metadata. Claude strip version 8
and Codex strip version 3 keep all structure and strip every string unless its contextual field is
explicitly allowed. No short-string heuristic grants plaintext retention. Shared skeleton checks,
complete parsed-record comparisons and the independent SDK chain tests guard these boundaries.

Available main and sidechain sources below each named structure threshold refresh through the
existing hook. Source-less older archives retain their previous evidence and limitations; they
never acquire inferred identities. This does not introduce a batch projection or change title/count
classification. Codex metadata and replacement histories keep their skeletons, but their rollback
semantics remain a separately confirmed follow-up. Official readers stay development references,
not production workers.

### Production and CI share the reviewed vocabulary

Each adapter owns its nested-type vocabulary. The product reports unrecognized nested kinds
and unsupported human-input shapes as `Event::Unknown`; known metadata stays silent. One
record produces at most one unknown diagnostic, so source-health counts remain record counts.
The raw offline verifier runs the same parser checks before reduction. A second allowlist in
`scripts/agent-format/contract.json` would let production and CI disagree, so that file holds
version pins only. Review and sanitized real fixtures are still required for vocabulary additions.

### Unknown types stay in local diagnostics

A new type by itself establishes neither a read failure nor a missing message. Settings shows
conversation counts, sync status and actionable read failures. Both agents keep unknown types
and counts in the local source health read model. Settings omits these transcript-supplied
strings from both preview and clipboard (ADR-0005). The source rows
never ask the user to report a format. The app sends no report automatically.

The offline verifier rejects both groups of unknowns. Scheduled checks exercise stable and
preview releases and open or update a maintainer issue on failure. Coverage is limited to the
paths those synthetic recordings take. A new input shape outside them can still cost a message,
especially if the original disappears before a reviewed parser and archive refresh ship
(ADR-0001 §4). The two diagnostic groups distinguish possible conversation content from metadata
for investigation.

Catch takes every Claude Code turn, prompt, reply, attachment and file write from records on the
message chain, which carry `uuid` or `parentUuid`, and the turns among them carry `message`. An
unreviewed top-level type with none of these three fields is unreviewed metadata
(`Event::Unknown { metadata: true }`).

Attachments are on the chain, but Catch reads only one thing from them: input with an explicit
human origin, which `queued_command` carries. An absent origin does not establish a human author
(above), so an unreviewed attachment kind whose `origin.kind` is not `human` is unreviewed metadata
too. `renderedRole` does not decide it: injected context such as `nested_memory` and `file` is
rendered as `user`, queued input as `system`, and many attachments have no role at all.

Unknown types on the chain, unknown attachments with human origin or missing types, unknown
content blocks and unreadable or untyped lines stay in the potentially conversational group.

The rule does not claim that such records hold no words. Records off the chain carry text:
`queue-operation` and `last-prompt` repeat what the user typed, and `custom-title` and `ai-title`
carry the titles Catch shows; attachments carry injected context. What one cannot do is add a turn,
a prompt, a reply or a file write, because Catch reads those from the chain and takes no attachment
as the user's words without a human origin. Missing it costs an auxiliary fact at most (a new title
type would leave the first-sentence fallback in place). If Claude Code moved queued input to a new
attachment without that origin, Catch would miss those prompts as it would a known attachment that
lost its origin; the drift check, not the user, is what catches either, so the recordings must take
the paths that write human input. `uuid`, `parentUuid`, an attachment's type and its `origin.kind`
survive reduction and every other key keeps its structure, so the archived record decides the same
as the original, and replay after a `PARSE_VERSION` change reclassifies records already indexed.

Codex records have no chain, and the user's words come from Codex's own events (`user_message` and
`item_completed` of a `UserMessage`), where a new kind would also appear. All unknown Codex
records therefore stay in the potentially conversational diagnostic group.

### Reuse an official reader as an independent development dependency

`@anthropic-ai/claude-agent-sdk` 0.3.332 is pinned in root dev dependencies and compatibility pins.
Only `getSessionMessages` is called, with an in-memory `SessionStore` whose write method rejects
every call. It reads neither the user's home nor a live agent store and starts no agent/model.
The drift workflow compares the complete generated Claude transcript with its scripted turns
through both the official SDK and Catch. Unit scenarios pin the reference reader's branch and
structural-entry behavior. The existing sanitized session fixture is a selected subset with
missing parent links, so it is not passed off as a complete main-chain reference transcript.

The SDK is not imported by the UI or bundled with the desktop. Updating it requires an explicit
compatibility-pin change and passing reference tests. Its opaque `SessionStoreEntry` contract
also confirms that the CLI-internal transcript union is not a stable public SDK schema.

### Alternatives and longer-term direction

| Option | Decision |
| --- | --- |
| Official SDK as the runtime parser | Use its reader in tests only. A JS/Python runtime boundary and different summary/title policies would remain, as would Catch's archive and privacy reducer. |
| Port the whole open-source transcript viewer | Borrow proven cases and algorithms, not its renderer or product policy. This would otherwise introduce another parser to update alongside Catch. |
| Validate disk records with Codex App Server JSON Schema | The generated schema describes JSON-RPC, not the rollout format. Use it for a future App Server integration, not as a disk validator. |
| Copy an upstream internal Rust protocol crate | Avoid coupling indexing to the full evolving runtime. Small reviewed projections and upstream reference tests keep the dependency boundary narrower. |
| Treat unknown records as supported | Keep them diagnosable and fail the offline check until reviewed. Only confirmed read failures warrant recovery actions in settings. |

The next useful expansion is an explicit distinction between the full historical archive and the
currently selected conversation lineage. A future batch projection can follow Claude parent
links and Codex rollback/revert history when constructing handoff context, while retaining all
historical user words. That needs real rewind fixtures and a product decision about historical
branch presentation/counts; this change does not silently redefine those semantics. The SDK
branch tests provide a reference for that work, not a claim that Catch already implements it.

Complete offline recordings take the paths where new record types have appeared: permission
modes, a budget, the SDK's stream-json entry, tool calls that write files, a sub-agent and a
compaction, besides text turns and resume. They also take the paths that write human input or
could pass for it: input queued while a turn runs, prompts of an image alone, an image a tool read,
and tool calls that fail ([drift harness](../agent-format-drift.md)). Static real fixtures already cover the reviewed nested metadata. New shapes must fail a
check before entering the reviewed vocabulary. Diagnostics contain type/shape identifiers only,
never sample content.

## Sources reviewed

- [Official session-browser guide](https://platform.claude.com/cookbook/claude-agent-sdk-05-building-a-session-browser)
- [Official Python session chain implementation](https://github.com/anthropics/claude-agent-sdk-python/blob/main/src/claude_agent_sdk/_internal/sessions.py)
- [Queued text-block sample](https://github.com/anthropics/claude-code/issues/86438)
- [claude-code-log attachment normalization](https://github.com/daaain/claude-code-log/blob/main/claude_code_log/factories/attachment_factory.py)
- [Codex App Server schema generation](https://developers.openai.com/codex/app-server)
