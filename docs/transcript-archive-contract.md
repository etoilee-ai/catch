# Transcript archive structural contract

The archive is durable evidence, not an upstream agent's resumable model context. Reduction keeps
record order and multiplicity. Record UUIDs, input identities and delivery identities have different
meanings: never replace one with another or infer identity from equal text. Historical Catch prompt
counts remain record based; an official projection may collapse repeated deliveries of one input.

## Default and explicit exceptions

Both adapters preserve every object key, container, array position, number, boolean and null.
Every string is replaced with a $stripped object containing its UTF-8 byte length and xxh3 hash
unless its field is explicitly allowed **in its record context**. Unknown records, nested fields,
attachment subtypes, tool output and diagnostics use the same default. There is no short-string,
identifier-looking-string or recursive key-name heuristic. An allowed scalar field that becomes an
object does not grant permission to strings inside that object.

The allowlists live beside the reductions in each adapter's archive.rs:

| Context | Strings retained |
| --- | --- |
| Claude envelope | Record/session/parent/tool/turn/delivery IDs, timestamps, cwd, branch, version, and explicitly named protocol discriminators and attribution fields in KEEP; forkedFrom sessionId/messageUuid |
| Claude message | Message ID/type/role/stop reason/model; assistant replies and classified human input, including local control invocations retained for operation history |
| Claude content block | Block type/id/tool-use ID; tool name and direct input file/notebook paths, pattern, path and URL; command up to 2,048 bytes; accepted text only |
| Claude toolUseResult | Direct type and filePath; all other string leaves are stripped |
| Claude attachment | Type, source/delivery identity, timestamp, command mode, run/reminder IDs; human queued text only |
| Claude origin / forwarded intent | Explicit origin kind and identity fields; forwarded lineage and source; body/report text is stripped |
| Claude compaction metadata | Trigger; preserved segment head/tail/anchor UUID and preserved message UUID arrays; other strings are stripped |
| Claude title records | customTitle / aiTitle only on their respective record types |
| Codex envelope | Type and timestamp |
| Codex session/turn | IDs, cwd, timestamp, CLI version, thread source, nickname, model, forked_from_id, history_mode, history_base thread_id, git branch/commit/repository URL; explicit spawn-parent link and nickname |
| Codex response/thread item | Explicit type/id/call/turn/role/name/status/phase/server/tool fields; assistant response text or canonical thread UserMessage text |
| Codex events | Explicit type/id/call/turn/status/reason; canonical user message and local-image paths; command/patch facts |
| Codex tool arguments | Direct command/cmd (including argv, each string up to 2,048 bytes), workdir/cwd/path/file_path/type; unknown nested arguments are stripped |
| Codex compacted replacement history | Each item's direct type/role/id/call_id; bodies and summaries are stripped |
| Codex patch changes | Path keys and direct type/move_path; file contents and diffs are stripped |

These permissions apply to fields, not whole objects. Protocol type strings remain readable at
the discriminators inspected by the parser, including unknown discriminators needed for format
diagnostics. Unknown identities are hashed: equality evidence survives without guessing their
meaning. Hash equality is not proof of identity, and 64-bit hash collisions remain possible.

Two string encodings need special treatment:

- A scalar nonhuman Claude queued prompt stays a string containing the serialized length/hash
  marker. SDK 0.3.332 requires a string or array to recognize that delivered notification. Arrays
  keep their original shape and reduce their blocks. Neither form becomes a Catch prompt.
- Codex function-call arguments remain JSON text: decode, reduce, then encode. Commands containing
  an apply_patch retain patch headers rather than file contents. There is no aggregate argument
  cap that removes their structure.
- A Claude or Codex command string (each argv element separately) longer than 2,048 bytes becomes
  a $cut marker with its length, hash and first 256 bytes, as on earlier strip versions. Long
  commands are usually heredocs or inline scripts that carry file contents (ADR-0001 §4).

There are no whole-array exceptions in this increment. In particular, skill_listing,
deferred_tools_delta, toolUseResult, Codex metadata and replacement histories keep their
skeletons; replacement-history items keep only their identities and roles, enough to count what a
rollback removed without storing pre-compaction bodies twice. Retaining Codex metadata/replacement
structure does **not** establish rollback semantics
or make reduced archives acceptable to the official reader.

Hashing is not encryption. xxh3 is unsalted, short low-entropy values can be recovered by exhaustive
guessing, and lengths and key names remain visible. Whitelisted user words, replies, commands and
paths can themselves contain sensitive text. The contract prevents unlisted string values from
entering newly reduced records or subsequent ADR-0008 backups in plaintext; it is not a guarantee
that an archive contains no secrets.

## The fingerprint member

A record whose change `file_patches` reads also gains one member Catch owns, `$fingerprint`
(ADR-0016): for each path written, a list of hunks, each
`{"old": [start, lines], "new": [start, lines], "added": n, "removed": n, "lines": [..]}`, where
each line of the hunk's new side is `+` (added) or a space (kept), followed by the 16-digit hex
xxh3 of the line without any whitespace unless the line is blank. It holds no text. A member of
that name in the source is dropped, so every fingerprint is one Catch computed;
assert_archive_structure accepts the member only when it reads as a fingerprint. Files that usually
hold secrets keep none.

A Claude record archived before fingerprints, or one to a file that usually holds secrets, has
none, but the marker of each line of its `structuredPatch` serves as a fingerprint of the exact
text (ADR-0016 §5): each is the xxh3 of the line with its leading space, `+` or `-`, so
`catch file --lines` tells a line from it by hashing the selected text the same way. A reduction that changed those markers would lose that history.

## Versions and existing archives

Claude strip version 11 and Codex strip version 5 are explicit REFRESH_STRIP_VERSION thresholds.
Existing main and sidechain sources below them are read again from the start, replacing their
archive and replaying the index once through the normal source-rewrite path, so that their records
keep their structure and their writes gain fingerprints. Raising a future strip version alone does
not change those thresholds.

Absent sources retain their previous archive version and any previously lost fields. No text
matching recovers identity, and no new reducer is run wholesale on old archives. Old versions may
still contain short unlisted strings or $cut prefixes retained under their earlier contract.
The targeted legacy queued-media redactor remains in place and preserves already stripped markers.
Existing backup snapshots retain their content until normal retention removes them; this change
does not claim secure erasure of SQLite pages, WAL frames or backups.

The current parser still reads earlier archive representations. No parser-version bump is needed:
this increment changes reduction, not the interpretation of an unchanged archived record.

## Reproducible evidence and limits

- Shared catch-source::archive_contract::assert_archive_structure checks that only string leaves
  change, with markers matching the original string's length/hash. Both adapter fixture suites
  run it and compare complete parsed records before and after reduction.
- Constructed tests cover every reviewed top-level kind, all 29 Claude attachment subtypes,
  Codex event/item kinds, nested unlisted strings (including short tokens under names such as
  id), tool results, and JSON-encoded arguments. These are not private real recordings.
- scripts/agent-format/archive-cases.ts supplies 20 constructed counterexamples and 1,000
  deterministic identity/delivery/branch combinations. The archive contract test removes its
  source file before replay and compares official SDK-selected identities separately from
  Catch's historical prompts/counts. Reader-required strings are asserted explicitly.
- CLI integration tests use actual engine/store refresh and archive-only replay in isolated homes.
  The SDK uses an in-memory store that refuses writes; it never reads a live agent home or starts
  a model. The SDK is dev-only and does not enter production.
- cargo xtask corpus with the small preset supplies reproducible synthetic size measurements.
  Marker-heavy short strings can grow; corpus results are not a real-user compression estimate.

The following changes require separate review: adapter-owned current-branch handoff with an
incomplete-chain fallback, Codex metadata/replacement semantics, and measured fork/history_base/
source-rewrite behavior. Visible history classification and prompt-count policy do not change here.

Encoded Codex arguments remain JSON strings in the archive. History receives explicit source/archive
provenance: only archived arguments are decoded to detect removed leaves, including zero-length
markers. Live argument text remains literal, even when it resembles a marker. Removed input does
not become a full-detail body. Length accounting accepts only complete emitted marker shapes,
including legacy cut markers; marker-like source objects are traversed instead of trusted.
