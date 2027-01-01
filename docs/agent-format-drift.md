# Agent session format drift

## CLI maintenance compatibility

The pinned `agent-cli-maintenance` library owns official installer trust anchors, package/channel
compatibility and native process cleanup. Review its versioned recipes and compatibility evidence
when changing the dependency; Catch does not copy the installer matrix or run a second native
installation workflow. The [0.5 Rust contract](https://github.com/etoilee-ai/agent-cli-maintenance/blob/v0.5.0/docs/rust.md)
and [published release validation](https://github.com/etoilee-ai/agent-cli-maintenance/actions/runs/49435411221)
record that boundary. This does not change the ACP/schema pins below.

Catch's workspace tests cover its adapter requirements, environment selection, session admission,
plan confirmation and recovery. The tester-driven official-login/session restoration [acceptance](../apps/cli-maintenance/README.md#verification-ownership) remains separate from the library's CI.

## Session recordings

The `Agent session format drift (nightly)` workflow (`agent-format-nightly.yml`) records with the
official `@anthropic-ai/claude-code` and `@openai/codex` npm packages every night and on manual
dispatch. Independent matrix jobs use `latest` for both and `preview` (Claude `next`, Codex `alpha`).
The tags may point to the same version. Each job keeps its own recording artifact. When either
scheduled job fails, the reporter opens an issue (optionally assigned via the repository variable
`CATCH_DRIFT_ASSIGNEE`) with the run,
the failed step and the recording artifact, or comments on that issue while it is still open
(`.github/scripts/report-format-drift.sh`); a maintainer classifies the failure by its stage below
and closes the issue once Catch reads the new release. Required CI calls the same recording
workflow (`agent-format-drift.yml`) when adapters, source contracts, fixtures, compatibility pins or
this harness change, using the explicitly reviewed CLI versions in `contract.json` (`pins.cli`);
that result is part of the required `CI ok` gate. This keeps upstream drift visible without
allowing a new upstream release to block unrelated merges. The recording workflow defaults to
`reviewed`, and required CI passes that mode explicitly.

Main selects the reviewed check by changed paths, including shared install inputs and the scripts
type-checked by the recording job. A squash into main can reuse a successful reviewed recording
from a same-repository PR when the tested tree, base and head match exactly. The PR's `CI ok`
records a separate marker for this check. Missing proof, workflow changes and Rust dependency
changes trigger a fresh run when selected. Merge groups and pushes without a reliable comparison
run it in full.
The separate `daily-regression.yml` workflow checks the reviewed pins and the website every day at
03:47 UTC or on manual dispatch. Its failures appear in Actions and do not trigger upstream drift reports.

Each CLI writes one session and resumes it for every later CLI turn. Claude Code takes eight:

- a text turn;
- a `Write` call under `--permission-mode acceptEdits` and `--max-budget-usd`, then a `Write`
  beneath that file, which fails with `is_error`;
- a turn through the SDK's stream-json entry (`CLAUDE_CODE_ENTRYPOINT=sdk-ts`) from a host that
  does not say who wrote the message;
- two stream-json messages marked `origin: {kind: "human"}`, as the SDK requires of a host
  relaying what a person typed. Claude Code runs one message per turn, so the second waits while
  the first turn calls `Read` and joins that turn after the tool result: the queued input, written
  as a `queued_command` attachment;
- a stream-json prompt of an image alone, answered by a `Read` of another image, so a tool result
  carries an image too;
- an `Agent` call under `bypassPermissions` whose sub-agent writes its own file. The sub-agent runs
  in the foreground, because a background one answers in a notification turn whose order is not
  fixed;
- `/compact` with instructions, and a turn after the compaction.

Codex takes a text turn; a turn whose `exec_command` calls run a shell command, a command that
exits with code 3 and an `apply_patch`; and `codex exec resume --image` with an empty prompt, which
sends the image alone. A separate Codex home records a text turn through the
[app-server](https://developers.openai.com/codex/app-server/) used by Desktop. It requires a
paginated thread, matches the completion to the thread and turn and checks the saved rollout
against its own manifest entry. This covers the paginated writer without launching the GUI.
Desktop-only interactions and Guardian reviews may produce additional types outside this probe.

A small localhost server returns scripted responses using Anthropic
Messages SSE and OpenAI Responses SSE. It performs no model inference: it gives each request the
next step of the turn whose marker, or whose tool call it answers, was written last in the
request's history, and fails a request without a step and a step never requested. A turn without
words is marked by its image's data. Catch's real adapters then discover and read the generated
files, apply their archive stripping rules, and parse them. Against `manifest.json`, the verifier
requires the main files' prompts and replies verbatim and in order (`null` is a prompt of images
alone), the written files, the number of sub-agent files, one unchanged session ID, the observed
CLI version, complete JSONL and unchanged source bytes. So queued input must be read as the
user's prompt in its place, and neither a failed tool call nor a tool's image may become the
user's words or a written file. It does not write Catch databases or exercise ACP or every session
encoding.

The same container also installs the reviewed ACP release artifacts from the desktop manifests,
verifies their SHA-256 checksums, and runs each adapter through draft v2 with the shipped Node
version. Isolated ACP sessions must acknowledge a nonempty insertion ID, stream a reply, report
foreground running/idle independently, and return the same ID when the probe repeats the same
idempotency key without a second model completion. The ID must occur exactly once in the native
session's user record. The conversation's own session must never report `unknown` foreground
activity, which native chat cannot show yet;
the pinned adapters report it only for subagent sessions. `acp-receipts.json` retains those protocol/native facts for review; the
test never infers identity from text or time. This is separate from the CLI-format manifest.
The Claude probe sets an explicit local title before sending its prompt, so the adapter's
independent title generator cannot consume the response scripted for the conversation.
Claude's native insertion identity is `user.uuid`. Codex 0.173.0's app-server submission identity
is `event_msg/user_message.client_id` (and `item_completed/UserMessage.client_id` in that encoding),
distinct from its item ID. Codex parser version 6 prefers that explicit client ID and strip version
4 retains it. Existing readable sources refresh once; older archives whose identifier was already
removed keep their unknown origin without guessing. This matches the pinned upstream
`codex-rs/protocol/src/items.rs` and `protocol.rs` contracts at `rust-v0.173.0`; required ACP
recordings independently verify the actual persisted identifier.

## Isolation and failure stages

Installation has network access only while building the Docker image. Recording runs as an
unprivileged user with `--network=none`, a read-only image, no capabilities and a temporary `/tmp`.
Only an empty recording output directory is mounted. Home, project, agent configuration and XDG
directories are created inside that temporary filesystem. The subprocess environment is an
explicit allowlist: it inherits no credentials, proxies or agent/provider configuration. Both
providers point to loopback and Codex does not require OpenAI authentication. External fallback
cannot connect, even if a CLI adds traffic that the existing disable-telemetry flags do not cover.
The local server refuses unexpected routes and absolute URLs; bodies, requests, replies and
subprocess runtimes are bounded. The scripted tool calls run for real inside the container, which
is their boundary: they write only to the temporary project, Codex runs with `danger-full-access`
because its own sandbox needs user namespaces the container denies, and the Claude turn that
starts a sub-agent enables no tool but `Agent`. Run the recorder through Docker, never directly
on a real home.

Workflow steps distinguish installation failures, recording/protocol failures and adapter format
failures. Version/session metadata and generated test-only sessions are retained for seven days
as an artifact. Installation or recording failure is not evidence of a Catch parser regression;
inspect its stage before changing an adapter or accepting a new baseline.

To reproduce with Docker, Node 22.18+ and the repository's Rust toolchain:

```sh
cargo build --locked -p catch-registry --example check_agent_format
node --test scripts/agent-format/*.test.ts
# Use the same validated, reviewed pins as required CI:
reviewed_versions=$(node scripts/agent-format/versions.ts reviewed)
docker build --pull --no-cache -t catch-format-drift \
  --build-arg "ACP_ASSETS=$(node scripts/agent-format/acp-assets.ts)" \
  --build-arg "CLAUDE_VERSION=$(printf '%s\n' "$reviewed_versions" | sed -n 's/^claude=//p')" \
  --build-arg "CODEX_VERSION=$(printf '%s\n' "$reviewed_versions" | sed -n 's/^codex=//p')" \
  scripts/agent-format
recordings=$(mktemp -d)
docker run --rm --user "$(id -u):$(id -g)" --network=none --read-only --cap-drop=ALL \
  --security-opt=no-new-privileges --tmpfs /tmp:rw,exec,nosuid,size=512m \
  --mount "type=bind,src=$recordings,dst=/recordings" catch-format-drift
target/debug/examples/check_agent_format "$recordings"
node scripts/agent-format/claude-reference.ts "$recordings"
```

To reproduce either scheduled job, replace `reviewed` in the version command with `latest` or
`preview`. Keep the ACP assets argument and use a fresh recording directory for each run.

## Reviewing a format change

Each adapter's `format.rs` owns its reviewed nested record types. The production parser reports
unreviewed subtypes and unsupported human-input shapes as `Event::Unknown`, including progress
that contributes no indexed facts. The offline verifier checks raw records through that same
parser before stripping. There is no separate CI vocabulary to drift from runtime behavior.
`scripts/agent-format/contract.json` holds reviewed dependency and CLI pins only.
The adapters count unknown records and unreviewed metadata separately in local diagnostics.
Neither group triggers a settings warning. Actual read failures still offer recovery. The verifier
rejects both groups, and only reviewed types can leave the diagnostics
([ADR-0014](adr/0014-transcript-compatibility.md)).

The 2026-11-23 offline run used Claude Code 2.1.330 and Codex 0.171.0. It exposed Claude
`api-request-shape`, `api-request-blob`, `api-request`, `cost-state` and `mode`: request context/
configuration and runtime metadata, not new conversation turns. The adapter now recognizes them
as silent metadata. Strip version 3 removes `shape`, `message` and `params` from the respective
API diagnostic records with length/hash markers; earlier stripped records remain parseable.
The sanitized fixture and snapshot cover these additions. No new Codex subtype was needed.
These versions are the initial required-CI pins. After a latest-version drift run passes and its
format changes are reviewed, update `pins.cli` deliberately to advance the CI baseline. Version
pins for required CI accept only exact `major.minor.patch` values. Docker also accepts
`latest` for both CLIs, `next` for Claude and `alpha` for Codex. Arbitrary npm packages, URLs,
ranges and other tags are refused before installation.

The 2026-11-24 local corpus review found Claude Code 2.1.325 `custom-title`, `agent-name`
and `session-owner`, and Codex 0.171.0-alpha.13 `inter_agent_communication_metadata`
(`payload.trigger_turn`). Agent names, ownership and delivery remain silent metadata. Claude Code's `custom-title` and
`ai-title` carry source titles separately from turns. Strip version 6 keeps automatic titles in
new archives and refreshes older main files that still exist. Sanitized fixtures cover both titles. An index migration
replays files with these stale unknown-type entries, including the five Claude diagnostic
types reviewed above, so updating an existing profile clears the old warnings too.

Local Codex 0.177.1 rollouts include `event_msg/raw_response_completed`.
The [upstream event](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/protocol.rs#L2094)
reports per-response usage and optional Guardian metadata. Catch intentionally emits no
conversation, tool or file events for it. The archive already retains the event type and
strips the nested string values. Codex parser 8 replays existing archives to clear the warning
even when the rollout is gone. A [sanitized sample](../fixtures/codex/0.177.1/README.md)
covers the recorded shape.

Inspect the synthetic recording and official upstream format change. Decide whether indexing,
history, stripping or source discovery needs a change, and cover that behavior with a regression
test. Add a new type to the vocabulary only after that review; record its observed CLI version
and whether Catch intentionally ignores it in this document. Never add guessed types or loosen
the check to accept every unknown progress record. If a committed session sample is needed,
follow `.agents/skills/session-fixture/SKILL.md` and its sanitization workflow.

When recognition changes previously indexed events, including unknown-type counts, raise the
adapter's `PARSE_VERSION` to replay its archived files and test the upgrade of an existing profile
(ADR-0001 §3). Replay must work from the archive even when the agent has deleted the original
session file.

The same review found queued human prompts represented as content-block arrays. Claude parser
version 3 reads their text and image-only turns; strip version 5 reduces image/document sources
inside the queued blocks. During replay, the targeted archive redactor repairs earlier queued
image payloads even when the original is gone, without changing source cursors or user words.
Older backup snapshots remain under the existing retention policy. Reviewed Claude 2.1.325/
2.1.330 hook and attachment metadata and Codex Desktop 0.171.0-alpha.13 completed-item metadata
have sanitized fixtures. Codex parser version 2 makes unreviewed event/item subtypes visible.

The official SDK `getSessionMessages` reader is an exact-pinned development-only reference.
`node --test scripts/agent-format/*.test.ts` checks its branch/metadata contract; after generating
complete offline recordings, run `node scripts/agent-format/claude-reference.ts <recordings>`.
The reader follows the chain the CLI resumes, which starts again at a compaction: it must return
every scripted turn from the records before the `compact_boundary`, and the last scripted turn
from the whole main transcript. It shows queued input as a user message, and the manifest's
`null` prompt as a user message of images alone. Both use an in-memory `SessionStore` and never start an agent or
read the user's session home.
Selected fixture excerpts may have missing parent links and cannot stand in for complete reference
transcripts. See [ADR-0014](adr/0014-transcript-compatibility.md) for scope, alternatives and the
longer-term lineage/recording plan.

The 2026-11-25 local corpus review found Claude Code 2.1.330 `pr-link` and
`file-history-delta`. The former associates a session with a PR number, URL and repository;
the latter records a tracking path and backup metadata, including nullable backup filenames.
They are silent metadata: neither contributes prompts, replies or successful file-write events.
Sanitized real fixtures cover both types. Archive reduction is unchanged and keeps their capped
structure; parser version 2 replays existing Claude archives to remove stale unknown-type warnings.

A 2026-12-01 local corpus review found Claude Code 2.1.325 `permission-mode` and the
`budget_usd` attachment in scripted runs (2.1.332 writes `permission-mode` too). The first records
the session's permission mode, rewritten on each start and resume beside `mode`; the second is the
system reminder of a `--max-budget-usd` budget in SDK/print runs. Both are silent metadata: no
prompts, replies or file writes. Archive reduction is unchanged; parser version 6 replays existing
Claude archives to clear their unknown-type warnings. Sanitized records are in the 2.1.325
`format-metadata.jsonl` fixture.

On 2026-12-04 `pins.cli` moved to Claude Code 2.1.336 and Codex 0.173.0, the npm `latest`
releases, after offline recordings of every scenario above passed with them. What follows compares
those recordings with recordings of the same scenarios under the previous pins (2.1.330 and
0.171.0); it does not say in which version a field first or last appeared. The new recordings hold
no record, attachment, content-block, event or item type the previous ones lacked. The 2.1.336
user records in these scenarios also contain `rowSource` (`local`, `harness` or `recorded`),
`turnPromptId` and `sentAtMs`, its tool results `toolResultScreened` and
`toolUseResult.adviceNotes`, and its `api-request` records `echoWireToolInputs` and `thread`;
the 2.1.330 and 2.1.332 fixtures already have some of them. The 0.173.0 recording did not contain
`turn_context.collaboration_mode` or the response items' `metadata.model_search_state` and
`metadata.mcp_attribution`. Catch reads none of these fields: every `harness` row in the recording
also carries `isMeta`, and the prompts, replies and writes Catch takes from both recordings are
the same.

The 2026-12-05 nightly recording used Claude Code 2.1.337 and Codex 0.174.0. Claude
added `api-request-route`: the recorded provider is `customEndpoint` and the credential category
is `token`, not a token value. The official 2.1.337 Linux npm binary writes it as route metadata
with enumerated provider/credential categories, outside the message chain. Catch intentionally
ignores it for indexing and history; existing archive reduction still strips both strings, so no
strip-version change is needed. The sanitized fixture covers raw and archived behavior, and
parser version 13 replays existing archives to clear the previously unreviewed metadata even
when the original session is gone. No new Codex vocabulary was required. The complete nightly
recording and official SDK reader passed after this review; `pins.cli` moved to these versions.

The 2027-01-01 review of #14 reproduced the `call-started` failure with Claude Code
2.1.358 and Codex 0.180.0. The Claude record precedes a `Write` and repeats its tool
ID, name and input alongside `promptUuid` and `lastRowUuid`; it has no `uuid`,
`parentUuid` or `message`. The subsequent assistant tool call and user tool result
already carry the call and successful write. Treat this off-chain start record as
silent metadata, not a prompt, pending history entry or completed write. The
unchanged archive reducer strips its tool input and auxiliary IDs. A
[sanitized recording](../fixtures/claude-code/2.1.358/README.md) covers the raw and
archived shape; Claude parser 17 replays parser-16 archives to clear its diagnostic
even after the original session has disappeared.

The complete offline recordings and official SDK comparison passed with the stable
pair above and with preview Claude 2.1.358 / Codex 0.181.0-alpha.34, including Codex
app-server and the pinned ACP probes. No additional Codex vocabulary was needed.
`pins.cli` advances to the verified stable pair; the SDK, ACP and bundled runtime
pins are unchanged. The nightly workflow was manually disabled while #14 was open;
restore its schedule after the fix reaches the default branch and verify both channels.

Codex Desktop 0.171.0-alpha.13 also delivers asynchronous question replies as
`send_user_message_question_reply` envelopes in canonical user items. Only the `answer` strings
are user words; the question and identifiers belong to the desktop protocol. Recognize complete
reply objects with their nested `request_user_input_async` question identifiers, preserve answer
whitespace and order, and keep unrecognized shapes verbatim. The original archived envelope stays
intact so replay can map earlier common-prompt choices to the corrected text. The question-reply
index migration replays affected Codex files, including ones whose source has disappeared.

A Catch handoff's first message carries a `catch-relay` marker (`crates/source/src/relay.rs`). The
text it carries is `Event::Context`, never the user's words: v1 marks the whole body as context
the user reviewed, and v2 records the context's length in UTF-8 bytes so only the instruction after
the blank line that follows it is a prompt. A marker whose boundary does not hold exactly stays
text. The message-origin index migration replays every file with an indexed relay, or with an
indexed prompt that opens with a `catch-relay` marker (a build that did not know v2 indexed it whole
and recorded no relay), so earlier
handoffs drop out of prompts, titles, search and counts while their context stays readable in the
conversation. The index keeps carried context apart (`carried_context`) so a later handoff carries
it on; common-prompt decisions stay in settings and no longer name a prompt.

Only a recognized protocol or explicit source metadata identifies generated context. Free-form
text and working directory names alone do not establish authorship.

## Where each agent reads the user's skills

`AgentSetup::skills_folder` names the folder in the agent's configuration directory where it reads
the user's own skills; Catch installs its Skill there only when the user asks
([ADR-0015 §6](adr/0015-the-cli-ships-inside-the-app.md)). The recording runs every Claude Code
turn with `--setting-sources ""`, which keeps personal skills from loading, so it does not cover
this folder. When `pins.cli` moves, check the folder with the official npm packages of the new
pins and record the result here.

On 2026-12-08, with Claude Code 2.1.337 and Codex 0.174.0, both read the user's skills from
`skills` in their configuration directory:

- Claude Code's [skills page](https://code.claude.com/docs/en/skills) puts personal skills in
  `~/.claude/skills/<skill-name>/SKILL.md`. Neither it nor the environment variable page says
  whether `CLAUDE_CONFIG_DIR` moves them; the latter names only settings, session history and
  plugins. The 2.1.337 binary lists a skill in `$CLAUDE_CONFIG_DIR/skills` and not one in
  `~/.claude/skills` when the variable is set, and the one in `~/.claude/skills` when it is not.
- Codex's [skills page](https://developers.openai.com/codex/skills), now served from
  learn.chatgpt.com, names `$HOME/.agents/skills` as the user's folder, and its environment
  variable page says `CODEX_HOME` holds skills among Codex's state. The 0.174.0 app-server's
  `skills/list` reports both `$HOME/.agents/skills` and `$CODEX_HOME/skills` (by default
  `~/.codex/skills`) with scope `user`, and the `skill-installer` and `skill-creator` skills Codex
  bundles install the user's skills into `$CODEX_HOME/skills`. Catch uses that folder: it moves
  with the directory the user chose for Codex, as Claude Code's does, while `~/.agents/skills` is
  named for agents in general rather than for Codex.

On 2027-01-01, the same isolated-home probes with Claude Code 2.1.358 and Codex 0.180.0
confirmed these folders again, both with and without the configuration overrides. Claude's
init event listed only the marker in the selected configuration directory. Codex's
`skills/list` listed the marker in the selected configuration directory and the marker in
`~/.agents/skills`, both with scope `user`.

To check, put a probe skill (`<name>/SKILL.md` with `name` and `description`) in each candidate
folder of an empty temporary home and configuration directory, then list what each CLI loaded.
Neither command reaches a model:

```sh
# Claude Code reports the skills it loaded in its init event; nothing listens at the base URL.
HOME="$tmp/home" CLAUDE_CONFIG_DIR="$tmp/claude" ANTHROPIC_API_KEY=unused \
  ANTHROPIC_BASE_URL=http://127.0.0.1:9 timeout 25 claude -p hi --output-format stream-json \
  --verbose --max-turns 1 </dev/null | grep -o '"skills":\[[^]]*\]'
# Codex's app-server lists each skill with its path and scope.
{ printf '%s\n' '{"id":1,"method":"initialize","params":{"clientInfo":{"name":"probe","version":"0"}}}' \
    '{"method":"initialized"}' "{\"id\":2,\"method\":\"skills/list\",\"params\":{\"cwds\":[\"$PWD\"]}}"
  sleep 8; } | HOME="$tmp/home" CODEX_HOME="$tmp/codex" timeout 20 codex app-server | grep '"id":2'
```

Run each again without `CLAUDE_CONFIG_DIR` or `CODEX_HOME` to see the default folder.

## Reviewing an ACP or bundled runtime update

`cargo xtask check --only agent-pins` compares Cargo.lock's ACP SDK, derive and schema versions,
native chat's exact SDK requirement (`crates/chat/Cargo.toml`) and the Claude ACP/Codex ACP/Node
release manifest versions against explicit compatibility pins. A dependency update must
deliberately update these pins after reviewing:

1. ACP initialization/version negotiation and required capabilities.
2. Session load/replay and prompt completion/cancellation behavior.
3. Whether the conversation's own session can report `unknown` foreground activity. Native chat
   keeps its last confirmed state and logs a warning until the UI can show that activity.
4. Permission requests, replies and cancellation; no implicit authorization.
5. The adapters' minimum supported real CLI versions and bundled runtime compatibility.
6. Adapter fixtures plus a fresh offline CLI recording run from this workflow.

State the review and relevant tests in the update PR. These pins require an explicit review;
the text/resume format smoke alone does not certify ACP compatibility.

### Terminal output display contract

The pinned `codex-acp` 2.8.0 standard-client renderer emits a terminal reference in a tool call's
`content`; this is an identity, not the command output. The same tool's top-level `_meta` carries
`terminal_info`, `terminal_output_delta` (or the consumer's `terminal_output` variant) and
`terminal_exit`, all keyed by `terminal_id`. The adapter uses the tool-call ID for that terminal.
Output `data` is an incremental combined stdout/stderr string, including equal consecutive chunks.
Completion adds the aggregated output only when no output was streamed; its `exit_code` and
`signal` may be null. Tool status comes from the reported status, never a guessed exit code.
Resuming may first report an update without the original start.

`crates/chat/src/tests/data/codex-terminal-2.8.0.json` captures the pinned renderer/reporter's streamed
and unstreamed notifications from controlled unit facts, executed offline without a model or
credentials. It is not a native CLI transcript or a replacement for native acceptance. Its
package URL and pinned SHA-256 are recorded in `terminal_tests.rs`. Tests pass those notifications
through the pinned SDK's typed deserialization and serialization boundary before the chat reducer.
The reducer retains output once, counts terminal associations against the runtime budget, exposes a
bounded stdout/stderr tail, and serves the complete unchanged raw diagnostic body on demand.
Typed `terminal` facts bind its actual output prefix (UTF-16 units) and any known exit code/signal
to that same detail revision. Default full/copy project only output; a collapsed raw-diagnostics
viewer and separate copy preserve the footer, including unknown exit-extension data. Printed JSON
never establishes this boundary. A projection/outcome change advances the version even if raw bytes
match; equivalent first terminal ownership preserves the existing version. Budget preflight admits retained detail and displayed metadata together, before either changes.
A rejected terminal or generic raw-output notification preserves the previous raw body, format,
facts, revision, visible entry, memory accounting and Changes cursor, so its current-version full
and copy remain readable after the runtime fails. Terminal
references or status-only updates cannot erase that text. This consumes output from the agent;
Catch still advertises no client terminal execution capability.
Terminal entries explicitly mark their detail format as text, so JSON printed by a command stays
stdout even when it resembles ACP content or diff blocks. These entries explicitly report no file
diff; ordinary structured ACP details keep the existing format when this optional marker is absent.
The shared source-history detail reader applies that distinction to Claude tool results, Codex
function outputs and recorded command executions too. Strings remain verbatim text even when their
contents resemble ACP blocks; only an actual array can establish a structured file diff. Archive
stripping still removes output and leaves its length, without retaining or reconstructing its text.

The fixed Claude ACP adapter can report failed output as
`content: [{type: "content", content: {type: "text", text: "..."}}]`. Its readable preview is the
text body, decoded before the 2,000-character tail limit; cutting serialized JSON first can leave
an unreadable wrapper. The shared preview reader also supports native `type: "text"` blocks,
observed in the Claude Code 2.1.328 fixture's tool result. It separates multiple text blocks without
joining an unbounded temporary body. Literal string output is never parsed as protocol; mixed,
diff and unknown blocks retain a bounded serialized fallback. Structured full details keep their
serialized representation; live string details retain verbatim UTF-8 text with the explicit text
format and raw byte count, matching recorded strings. New array or object details clear a previous
text marker; status-only updates preserve the format, full detail and preview. The typed SDK
regressions in `crates/chat/src/tests/preview.rs` cover the native failure shape, long Unicode
output, block boundaries and literal JSON, while the shared source reader uses the same rule.
