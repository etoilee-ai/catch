# Conversation content contract

This is the contract for the temporary conversation read model, not another transcript store.
ADR-0001 owns archive retention; ADR-0006 owns native chat and its memory budget. History and live
readers may use different temporary entry IDs, but must preserve authored words, native message
identity when available, source-record write times, ordering, explicit format and the limits of the
available source.

Recorded Claude history merges repeated native record UUIDs only within the requested session or
verified child branch. Each emitted item keeps its own suffix, so text, images and tool-result
images cannot replace one another. Images use their owning tool, MIME/data length and hash, and
occurrence among identical images, so caption insertion cannot duplicate them. When text first
appears in a replay, its caption owner stays at the first image's position. Image
association uses the scoped native record even when its text slot is not emitted yet, so a
text-only replay or a changed image cannot detach the original images. The image detail
revision carries the same body evidence in original and reduced records. When an archived
copy has no image bytes, an identical readable copy supplies its verified source locator; changed
payloads remain distinct.
Only verified archive reads recognize the exact length/hash marker of the explicit `image` type;
they retain image presence and ownership without retaining image bytes or interpreting stdout.
Claude tool inputs and outputs also carry this archive provenance into detail decoding, so
marker-shaped objects in original records remain readable data beside ordinary text blocks.
The first occurrence sets the display position; a later copy
supplies the latest content and source-detail locator. Across files, recorded write times select
content, with file order as the deterministic fallback for equal or missing times.
Missing or blank UUIDs and UUID strings longer than 36 bytes retain physical
record identity, and identical words with different UUIDs remain separate messages. Tool calls
and results keep their tool-use identity. This projection preserves the complete recorded history:
`parentUuid` does not filter earlier messages, and `forkedFrom` does not merge parent and child
conversations. Source files and archived records remain unchanged.

Merged prompts retain their other physical entry IDs as temporary source-navigation aliases.
Search and My Prompts may resolve an indexed record through those aliases only while its exact
text still matches. Aliases never authorize detail reads; the surviving entry keeps its verified
physical locator. Alias strings and tree storage count toward history and cache memory limits.

## Content and actions

| Content | Preview and full view | Copy through core redaction |
|---|---|---|
| User or assistant message | Markdown; user-authored source stays available without rewriting its words | Complete original message text, including authored Markdown |
| Explicit text tool detail | Literal UTF-8 text, even if it resembles JSON or a diff | Complete literal text, never a serialized JSON string |
| Nonempty array of explicit text blocks | Readable text bodies in order; separate blocks with a blank line | Complete bodies with the same boundaries, preserving whitespace, line endings and Markdown fences |
| Structured file diff | Structured old/new file view only when the source supplies the actual diff | Complete structured payload; do not manufacture a patch from stdout |
| Mixed or unknown structure | Known blocks can be rendered; unrecognized content remains inspectable | Complete original payload, including unknown fields |
| Unavailable archived output | Actual unavailable byte count and the reason it cannot be loaded | No pretend output or reconstruction |
| Image | Its source-declared sender and message association | Not a text copy action |

An explicit ACP text block is either `type: content` with `content.type: text` and a string
`content.text`, or a native `type: text` block with a string `text`. Fields that merely happen to
be called `text` do not establish that type. An explicit literal-text detail is not parsed again
to discover ACP blocks inside printed JSON.

The `source_text_blocks` detail policy additionally accepts `type: input_text` with a string `text`.
Only an actual array in the verified native source tool-output channel establishes that policy;
identical generic source values or live ACP raw output do not. Explicit source output strings
remain literal `text`, including JSON-looking strings. Decode typed outer bodies once: a body
that contains JSON remains literal text, never another protocol, a diff or a nested command.
Unknown or mixed blocks keep their complete original payload when copied. The retained diagnostic
detail bytes stay unchanged; this policy affects only the temporary preview, full view and copy.

The pinned SDK's formal `tool_call_update.content` accepts ACP tool-content wrappers; a native
`type: text` object belongs to source/raw-output data, not that collection. Its schema skips invalid
formal collection items before the reducer callback. Therefore unknown-detail preservation means
the complete value delivered by the reader/SDK, not a claim that the SDK preserves arbitrary wire
extensions. A new formal wire type needs an explicit compatibility review and capture at that
boundary; tests must not silently replace an invalid packet with a fabricated supported one.

`ChatEntry.text` is the complete message text, or the last 2,000 Unicode scalar values of a tool's
preview. `detail_bytes` describes retained full detail in UTF-8 bytes, not the preview's JavaScript
string length. `preview_truncated` is set by the reader when it applies that bound; only explicit `true`
means text was cut. Missing metadata and UTF-8 wrapper bytes never establish truncation. An
archive input already exposed in full resets this fact to `false`; stripped output stays unavailable.
The full-detail command is authoritative for output copy before or after expansion.
Both `chat_detail` and `chat_history_detail` return `{ raw, view, copy }`. `raw` is the unchanged
full diagnostic string; `copy` is the complete readable output selected by the core. `view` is
`Text` (literal output with same-version terminal facts), `Blocks` (ordered `Text`, `FileDiff`
or `Unknown` blocks), `Image` (validated raster MIME and base64 data), `InvalidImage` (an
`invalid` or `too_large` reason), or `Raw` (uninterpreted content). Unknown blocks carry their
source JSON text;
file diffs carry `path`, `old_text` and `new_text`. The UI only renders these types and sends `copy`
or `raw` to the existing redacted clipboard action. Both readers explicitly identify image entries;
the core never infers an image from the JSON shape. Image projection accepts png, jpeg, webp and gif,
with the existing base64 alphabet and at most two trailing padding characters, within the 64 MiB
detail limit (UTF-16 code units at this presentation boundary). Pixel decoding remains the browser's
responsibility. Image display, preview and copy actions are unchanged; image detail keeps a `Raw` copy reference.

On the IPC wire, text shared with `raw` is represented by `Raw` or `Prefix { utf16 }` references;
`Slice { start_utf16, end_utf16 }` references an unescaped image data string inside `raw`;
escaped JSON strings use `Owned { text }`. `TextBlocks` copies a `Blocks` view made only of text
blocks by joining them with blank lines;
other newly computed text uses `Owned { text }`. A `Raw` view has no duplicate text field. The core chooses
these references and the exact Unicode boundary. The API layer resolves them into the string-valued
`{ raw, view, copy }` consumed by components, without inspecting JSON or choosing copy rules. Thus
literal output, terminal output and image payloads cross IPC once instead of in three copies, and
declared text blocks cross as the raw body plus their decoded text.

Projection happens after source-locator validation or live revision validation, using the format
and terminal facts belonging to that exact body. Explicit text bypasses JSON decoding. Text output
uses the terminal UTF-16 prefix when present; raw diagnostics keep the footer. Structured arrays
retain block order. `Blocks.render_raw` preserves the whole-array display when a primitive or
null member is present, while keeping valid diff blocks available to turn review. Copy joins only a nonempty array
made entirely of declared text blocks with blank lines; mixed or unknown content copies the full
payload. Archive data, previews and the internally retained full payload do not change.

`detail_format: text` is an explicit literal-text fact. Its absence selects the core
structured-detail projection; it is not permission to guess that terminal stdout contains a file diff.
`terminal` is an optional typed read projection belonging to the same raw-detail revision:
`output_utf16` counts the actual stdout/stderr prefix in JavaScript UTF-16 code units, and optional
`exit_code`/`signal` record only explicit source/provider facts. An absent boundary means unknown or
unavailable output; it does not imply an empty string or success. Live boundaries accumulate from
actual chunks before Catch's diagnostic footer, never from JSON/Markdown matching. Canonical source
string output establishes its own exact boundary; structured source text-block policy is unchanged.
The default preview/full/copy use that output prefix. A separate collapsed raw-diagnostics viewer
and copy action use the unchanged full diagnostic string, with the same current-version checks,
route retirement, shared cached payload and error handling as readable output. Printed JSON,
emoji, CRLF and provider Markdown fences remain output. Readers without terminal facts retain
their previous literal/structured policy.
Every new detail establishes its format; a status-only update preserves format, full detail and
preview. Live retained-detail replacements carry a temporary string `detail_revision`, changed when
the body or its interpretation changes, including terminal output and exit facts. A pure status
frame preserves it. First terminal ownership also preserves it when literal body, format and
readable interpretation remain identical. Any boundary or outcome change that changes interpretation
advances the retained revision even if raw bytes are identical; readers use that revision rather
than the allocation identity of an equivalent metadata object. This version is scoped to its runtime, never persisted or inferred from payload
size, tail or hash. Original source IDs already identify the source file/version/record/checksum.
Tool updates admit retained detail, interpretation, published entry and bookkeeping together under
one combined memory budget. A rejected update preserves the previous body, format, revision,
preview, entry and accounting/change positions. The failed runtime can therefore still read its
last admitted output, while an old revision never grants access to replacement bytes.
Full and copy caches include the actual agent/session/branch/runtime reader route, entry ID and
version. Expanded output retains its last full body together with that body's format and terminal facts, and labels it
outdated when a newer version is delivered. During an ongoing turn, metadata updates trigger no
automatic full-body reads, including after a tool's status becomes completed. Explicit refresh and
copy read the currently delivered version and share its pending/resolved payload; successful copy
also updates an already expanded display. Copy follows at most one newer delivered revision, then
reports changed rather than chasing a continuously growing body. A new reader route retires the
previous body's display and pending actions. After the turn ends, a trailing 250 ms delay coalesces
late frames; automatic reads are separated by at least the latest `detail_bytes` divided by an
8 MiB/s IO budget. This allows one initial read plus the budget over elapsed time, instead of
retransferring every version of a large body. A single pending timer follows the newest delivered
version, so late output/footer frames still converge even when phase arrived first. This scheduling
never establishes provider finality. A failed read remains explicitly retryable, without a timer
retry loop. Explicit user actions do not wait for the automatic IO budget. An explicit read keeps scope-owned
pending feedback while newer revisions arrive; only duplicate requests for the current version
are disabled. If its response or failure is superseded, the user gets a persistent changed reason
and an explicit retry, without an automatic full-body chase. A later load or copy owns that action's
feedback; older completions cannot replace the new action's pending, success or failure state.
Automatic scheduling waits while such an action is pending or its failure remains unresolved,
then resumes after an explicit retry succeeds. Changing reader routes retires the old feedback.

Automatic reads keep their pending transfer singular while metadata advances. An obsolete automatic response or failure
retires without a persistent explicit-action Changed notice, then the existing byte quota schedules
the newest known version. A real automatic failure for the current version remains retryable
without a timer loop; its version-scoped error retires when newer metadata arrives. Clipboard write
failures are independent from full-detail reads: they do not evict a successfully read version or
block automatic final convergence. An automatic read keeps a clipboard failure visible while
advancing the full display. Read failures retain their own retry gate even while a clipboard
failure is present. An explicit new action or successful copy clears the clipboard feedback;
copy retry can reuse the current version's successful pending/resolved payload.
This is snapshot consistency: a cached A may still be copied while the UI displays A and has not
received B's metadata. It does not promise knowledge of a provider update not yet delivered to the
UI. A first/pending live detail read carries the expected revision; the core validates it while
holding the same lock used to read the body. A newer body is rejected with a typed changed result,
never cached or decoded under the old revision/format. The UI explains that messages must refresh
before retrying. Live tool reads without an expected version are rejected; immutable images need
no version, and source locators retain their immutable checksum validation. Turn review carries the
same tool versions and refreshes its open query when a version changes. Tool notifications prepare
the retained body, format, terminal facts and bounded preview together with visible metadata, and
admit their combined budget before changing any of them. Rejection preserves the previous readable
body, version, entry, accounting and change cursor; it cannot expose an empty tool or retire the
preceding reply. Current-version full/copy remain available after the runtime reports its memory
limit. A successful replacement still rejects a stale revision before returning the newer body.
The runtime's memory-limit reason explains stopping and reopening from source.
Original-invocation copy is separate and retains the provider's name/title/command.

For structure-preserving archives, unavailable bytes sum the removed string leaves; retained JSON
keys, containers, numbers and flags are not missing bytes. Earlier whole-value markers include the
serialized container size. The two archive versions can therefore report different unavailable
byte totals for the same source output while retaining identical messages and tool outcomes.

## Identity, progress and reading modes

- Native message IDs separate adjacent messages when the provider supplies them. Temporary runtime
  IDs and versioned source locators are different identities and are not compared as authored data.
- Loading replay restores the agent. A successfully read recorded baseline is displayed once;
  subsequent live events append without an import catch-up duplicating those messages.
- Selected runtime snapshots and deltas identify the current unconfirmed provider-text tail with
  `streaming_entry_id`. The reducer derives it from its live boundary, phase and message facts;
  unknown-stage recorded history is never assumed to be streaming. Every response includes an
  explicit null when the tail is no longer active, even if only metadata changed. Runtime lists
  always return null and contain no transcript entries. This fact does not establish reply finality.
- Final/interim stages come from explicit source fields or protocol event boundaries. Words that
  sound conclusive do not establish a final answer.
- Complete mode can inspect all retained entries. Compact mode may fold completed work but must
  preserve its order and actual counts, failures, pending requests, artifacts and opened content.
  The user-only mode retains only actual user input and its source-owned attachments.
- A missing original source intentionally differs from the original-full view: stripped output is
  unavailable, while retained commands, messages and byte-count facts remain readable. Archive
  fallback never restores removed text from another message or another conversation.

## File references

Authored paths and line numbers remain words even before the app can activate them. They are not
file-write facts. The existing `paths` field records tool-observed paths, not a parsed Markdown
reference. Conversation file actions use [scoped, read-only resolution](conversation-file-references.md) and
preserve the authored label and full target; missing or ambiguous files must not be guessed.

## Regression corpus

`fixtures/conversation-content/manifest.json` declares the source and scope of every case. CLI tests
compose the real registry adapters with history and the store; chat tests replay actual typed SDK
notifications; UI tests consume the same entry/detail expectations and check real copy-action
arguments. The comparison omits only temporary entry IDs. `ChatEntry.at` is the source record's
write time and is retained as a fact in original history, archive fallback and a recorded runtime
baseline. A live provider that supplies no time leaves it `null`; it is not assigned the historical
or observation time. The history corpus independently parses the declared raw `timestampLines`
from RFC3339 to milliseconds, in logical entry order, and checks both source and archive times.

Three provenance categories are deliberately different:

1. **Sanitized real CLI records:** source shapes and selected words from an identified real session,
   with their existing fixture README and transformations. These alone do not prove an ACP replay.
2. **Paired native source/ACP capture:** both sides from one explicitly requested isolated native
   session, with versions and selection/replacement mappings. Only such a capture may claim pairing.
3. **Controlled boundary data:** deliberately specified Unicode, block, JSON or streaming cases.
   They verify an invariant and are not evidence that a real CLI emitted that exact record.

Paired inputs each retain their strict source-specific expectations. A provider may add Markdown
fences to ACP output or omit a message identity that exists in its source file; an archive removes
output by policy. Such differences must be declared for the pair rather than hidden by a generic
normalizer. Shared assertions compare the declared message/tool mapping, authored body information,
order and outcome. They do not equate temporary IDs or pretend two different raw payloads are equal.
The replay harness also rejects SDK delivery that silently loses formal collection items or changes
the raw input/output value, even when regenerating expected entry snapshots. Empty formal content
arrays may be omitted by SDK serialization; that omission carries no content and is allowed.

The paired corpus pins both agents' actual outgoing initialize/load/prompt requests, load replay
updates and actual prompt responses. Tests seed the recorded CLI baseline, replay load updates
while connecting, call `finish_loading`, ingest the actual outgoing prompt once and process its
updates while running. Only the captured `stopReason: end_turn` marks its final reply. Pair mappings
assert exact shared message bodies and logical tool outcomes without requiring the outer Codex
orchestration to be counted as an inner command. Per-origin complete detail and copy remain strict:
Claude's fenced display output remains provider-authored text. Codex's retained live terminal
exit footer remains part of raw diagnostics, while the typed output boundary makes its readable
preview/full/copy equal to canonical CommandExecution stdout. Raw detail and raw-diagnostic copy
keep their strict per-origin representations; no footer is guessed from printed text.

The fixture sanitizer replaces strings over 160 bytes. A sanitized length marker cannot prove
complete long-output fidelity. Keep controlled full-length regressions and a separately recorded
native full-output/clipboard comparison for that behavior. Images with replacement pixels are
identified as such; offline official-CLI/fake-model recordings are not native-model acceptance.

`image-details.json` is a synthetic presentation contract generated by `catch-source`'s
`image_content_contract_matches_the_ui_wire_fixture` test with `UPDATE_CONTENT_CONTRACT=1`.
It exercises the shared Rust/TypeScript image references and error codes, not captured agent wire.

Update shared expectations only after inspecting the source and the semantic change. Run
`UPDATE_CONTENT_CONTRACT=1 cargo test -p catch-core-tests --test content_contract` to regenerate history
entry/detail projections; review that diff, including archive unavailability, before committing.
Replay entry/detail projections use the same flag with
`cargo test -p catch-chat tests::content_contract --lib`.
The `copy_text` and `full_texts` expectations are authored independently and must not be regenerated
from the production copy helper or from the serialized payload of a known text-block array.

Native acceptance is a separate requirement: record the exact tested head, CLI and adapter versions,
normal login through those CLIs, isolated App/profile/project, actual clipboard and file actions,
and normal process shutdown. A passing SDK replay or mock screenshot is not that acceptance.

Expanded compact work processes mark maximal adjacent `kind=tool` sequences with static batch
headings, using typed tool facts for their counts. Non-tool entries interrupt batches and retain
their original words and order. Batch headings do not alter outer rows, raw entry identity, full
output, copy text or file-reference ownership. An unknown orchestration tool remains unknown even
when its title or body resembles a command.
