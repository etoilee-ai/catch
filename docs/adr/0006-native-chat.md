# ADR-0006: Native chat through ACP

- Status: accepted for implementation, 2026-11-21; real-device acceptance follows development

## Runtime and identity

Catch uses the Rust ACP SDK, pinned to 5.4.0. Reviewed bundled adapters use its pinned draft v2
protocol: prompt insertion acknowledges a message ID, while foreground state updates report work
completion independently. Native Codex chat requires the reviewed CLI 0.173.0 or later;
older versions retain import support and get an upgrade instruction before chat starts.
Adapter overrides retain the v1 contract; a v1 turn result never
becomes an insertion receipt. A process lives in the
engine, independently of any page and of the synchronous import/writer thread. Source identity
is `(agent, session_id)`; runtime, turn and pending-request identities are separate. Duplicate
open actions attach to the existing runtime. Only one prompt can be in flight per runtime.

Initialize identifies the client as `catch`. Continuing uses v2 `session/resume` (v1 `session/load`)
to restore the agent;
before starting it, Catch reads the recorded history into the connection's visible baseline.
The desktop composes `catch_engine::history` with `catch_chat::Chats` through a deferred reader:
history stays synchronous, and an existing runtime returns without reading a second baseline.
If that reader reports history unavailable, or the baseline exceeds the runtime's display budget,
the connection keeps the reason visible and uses the agent's load replay instead. Store errors
still refuse opening; a successfully read empty baseline still suppresses replay.
Loading replay never replaces or duplicates that baseline. Fallback history requires a completed
replay boundary: a same-session
`replay_complete` must precede the resume response. Missing completion leaves the runtime failed
with a retry instruction, and replayed state snapshots never start live runs.
V2 live updates append after the history boundary even before the resume response: seeding the
recorded baseline or receiving `replay_complete` fixes that boundary, and setup completion does
not move it over live output. Source IDs keep their existing versioned detail locators,
and source read warnings stay visible. Reconnecting captures a new baseline; it never resends
an uncertain prompt. A connection without a recorded baseline can still display its load replay.
Creating uses `session/new`. If load is unavailable, the pane explains why and offers a new
conversation with reviewed context.
Catch advertises form elicitation but not filesystem or terminal capabilities: adapters execute
their own tools and request the user's permission. Permission option ids are checked against the
exact pending request. Cancellation, process exit and closing retire every pending request.
Cancellation has a deadline, after which the process is terminated. Uncertain delivery never
causes an automatic resend or a replacement session.

The desktop UI can hold user-queued follow-ups for a connected conversation in memory. The queue
uses the existing prompt command after an explicit successful end-of-turn from ACP. It pauses on
cancellation, connection loss and unconfirmed delivery, so the user can recover a draft. The
queue remains available across pages while the application is open.
An adapter that advertises the Codex steering extension can receive an explicit follow-up in
the active turn. Catch asks the adapter to return the text to host control if the turn ends
before it can accept the message. Only acknowledged injections enter the conversation.
The reviewed steering extension acknowledges injection without a native input ID; its receipt
therefore remains unconfirmed. Catch never associates it by matching words, timestamps or echoes.
V2 prompt sends use a host UUID as the idempotency key and retain the returned message ID only
after an insertion acknowledgement. The key does not authorize automatic retries. Receipt hooks
carry origin, delivery and scoped identities, never prompt bodies or hashes. Interactive and
automation entrypoints fix the origin in Rust; the UI cannot choose it.
The engine's single background writer journals those metadata-only receipts in the archive.
Only a confirmed `(agent, session_id, native input ID)` can override the source's normalized
provenance. Unconfirmed/rejected sends never bind, and ordinary v1 or steering success never
supplies an ID. Late bindings invalidate only the exact affected files and use normal archive
reparse to update all derived prompt consumers. A crash between archive and index commits is
reconciled by the journal's monotonic revision; rebuilding the index preserves the same decisions.
Receipt delivery does not block chat or cancellation while storage is busy or recovering.

V2 message snapshots replace their message's live chunks, with cursor resets when row positions
change. Tool patches follow the pinned schema's omitted/null/metadata rules; terminal snapshots
and chunks are decoded as Base64 bytes, including chunks split within UTF-8 characters. The live
budget includes retained patches and terminal associations. Recorded history remains immutable.
V2 terminal chunks append only new bytes and their decoded UTF-8 prefix. Partial UTF-8 waits for
the next chunk. Versioned detail reads materialize the complete Base64 diagnostic on demand;
streaming never rebuilds that growing footer. Cache and visible owners pass one budget admission
before either changes, so a refused append preserves the previous version's raw detail too.
Known single-file Git patch hunks reuse the existing diff presentation; unrecognized, binary,
multi-file or unsupported patch encodings remain available as raw diagnostics.

Claude uses the user's CLI via `CLAUDE_CODE_EXECUTABLE`. The maintained Codex ACP adapter uses
`CODEX_PATH` to run the user's installed Codex app server. That app server reads and writes the
same history format and uses the same models and account as the local CLI. Catch bundles the
pinned Codex adapter and Node.js runtime so launching it from Finder does not require a shell's
Node.js installation. Both agents inherit the user's existing agent login and configuration.
`CLAUDE_CODE_ENTRYPOINT=catch` is truthful. Catch never reads or forwards credential files,
patches the CLI, or selects a replacement model for a failed request.

### Bundled runtime environment

The adapter descriptor names the startup-option variables for its bundled runtime. Normal launches
keep the original values from the injected `HostEnv`, including options required by the installed
CLI and its project commands. Custom adapter-path overrides never use the isolation fallback.

If the bundled CLI compatibility probe exits unsuccessfully, times out or returns unparseable output,
it retries once with
isolated options when those differ from the original values. A successful retry selects the isolated
environment for that launch, after the isolated output also meets the minimum version. A recognized
old CLI version, a spawn failure or an unconfirmed exit does not trigger this retry. Explicit CLI maintenance retains the installed CLI's normal environment.

Otherwise the ACP process starts with the original environment. A lost incoming transport, local transport IO error or timeout
before the initialize response permits one isolated restart, after the entire first process group or
Job Object has been killed and its exit confirmed. The same shutdown registration stays pending
across both attempts. Closing, quitting, panic, authentication or other peer errors, protocol mismatch,
and any failure after the initialize response do not restart the process. No session is opened or
prompt resent by the fallback itself; v1 and v2 apply the same boundary. The first attempt's error
and stderr are retained as a bounded, redacted diagnostic until the retry initializes. If both
startup attempts fail, the final owned failure includes both attempts; successful initialization
discards the earlier diagnostic from later conversation failures. Late protocol failures cannot
replace a closed conversation; process-owner failures still remain visible after close, and an
unconfirmed process exit continues to block quit or installation.

The fallback sets `NODE_PATH` to empty and retains only TLS/CA and proxy-selection options from a
well-formed `NODE_OPTIONS` list: CA-source selectors, `--use-env-proxy`, OpenSSL configuration/provider
selectors, TLS version selectors, `--openssl-config` and `--tls-cipher-list`. Quoted values and option
order are preserved semantically, using Node's double-quote and in-quote backslash rules; malformed
lists supply no options. Preloads, loaders, debugger and unrelated interpreter controls are omitted.
The Bun executable also neutralizes `BUN_OPTIONS` and `BUN_BE_BUN` on fallback so it runs its embedded
adapter rather than the Bun CLI. Proxy, certificate, provider and agent-directory variables remain
available; Catch does not read credential files. CA-selection flags are retained for configurations
such as `SSL_CERT_FILE` with `--use-openssl-ca`.

The isolated environment applies to the restarted adapter's descendants too. It is a recovery path
for an environment in which startup already failed, never the default environment for working
project commands. The descriptor lists controlled names; process spawning and the single retry stay
owned by `catch-chat`.

## Update shutdown

### User-requested CLI updates

The foundation crate `catch-source` depends on the pinned library to expose launcher discovery
and provider metadata to source adapters. Session-file reading uses source traits; explicit chat
and maintenance actions own subprocess execution and user interaction.

The pinned `agent-cli-maintenance` library owns provider installation recipes, integrity checks,
channel detection, update execution, version probes and process-tree cleanup. Its supported
platforms, package formats and compatibility matrix are verified in the library's CI; Catch does
not maintain a second native installation workflow or consume its npm executable. See the
[0.5 Rust integration contract](https://github.com/etoilee-ai/agent-cli-maintenance/blob/v0.5.0/docs/rust.md).
The small `catch-maintain` terminal composition and its policy/registry consumer tests remain in
the normal Rust workspace checks.

Native chat binds `MaintenanceClient::with_shutdown` to its existing parent shutdown gate.
Derived probe environments use `with_environment`, sharing cancellation and cleanup evidence.
A separately cancellable configuration generation uses a replacement client with the same parent;
retiring the old client cancels it without waiting on the synchronous configuration callback.
The library makes unconfirmed cleanup sticky and refuses new admission at both client and parent,
including after a panic. Neither a replacement environment/client nor an expired wait deadline
certifies exit; a timeout waiting on still-pending work can later succeed when that work confirms.
Catch retains the parent for its full host scope and uses this evidence to govern its sessions and UI.

`PlannedUpdate` owns the selected provider, environment and requirements across confirmation.
Catch holds it in Rust and lends the UI a single-use plan ID; equal reads preserve that ID.
Execution consumes the matching plan and the library rechecks target identity under its lock.
A changed target or configured environment requires a fresh plan and another explicit user action.
The webview supplies the agent and reviewed plan ID, never executable paths, commands or version
policy. Minimum versions come from the adapters; an adapter without a minimum still requires a
successful version probe. Structured cause/stage fields determine recovery, never diagnostic text.

Maintenance and new chat starts exclude each other through Catch's admission. Existing connections
prevent binary maintenance, and process completions remain tracked after a UI slot closes until
exit is confirmed. Catch owns host progress and operation IDs, rejects stale cancellation and
retains session/draft identity through recovery. The library's lock cannot exclude active chats or
external package managers. Application replacement confirms old owned maintenance has stopped;
Catch never assumes different library versions' lock directories serialize each other.

Only a user's explicit action starts installation, update or login. These actions may change the
selected CLI's installation outside Catch, but never edit project/session files, read credentials
or submit model prompts. Unknown installations, fixed versions and operations requiring elevation
follow the library's manual recovery plan. Catch never bypasses integrity checks or automatically
elevates. The installed CLI's own status command distinguishes authenticated, required and unknown.
After a recovery update, Catch rechecks the actual startup capability and only then reconnects
the same conversation with its unsent draft.

The disconnected conversation menu independently requests a release check. Only that request
allows catch-chat to GET public metadata via ureq over native TLS, without redirects, credentials,
local versions, paths or conversation data. The adapter selects the native endpoint, including the
user's release channel when configured. npm and Homebrew use the recipe package and selected
allow-listed cask respectively. Unavailable metadata, including WinGet without a verified feed,
leaves manual steps and retry. A newer release binds its version as a requirement to the
single-use plan. An update requires a second, explicit action. Menu checks and updates never
reconnect a conversation.

Official-login/session restoration acceptance remains a human
[Catch check](../../apps/cli-maintenance/README.md#verification-ownership), independently of library CI.

### Catch application updates

The updater downloads in the background but installs only on an explicit user action. Before
closing chat admission, `Chats::request_update_shutdown` checks whether running turns, submitted first prompts, observed foreground work or requests
for the user would be interrupted. Without consent it returns their count and leaves chat and
writer admission open. The interruption check and closing chat admission hold the same slot lock
as prompt submission and connection registration, so no new turn can enter between them.

Before installation or restart, the desktop closes admission for chat work and writer edits, wakes
sync, and waits up to 15 seconds for completion. Queued edits are rejected. The current sync returns
before its watcher/debouncer and Writer are dropped, releasing the writer lock. Runtime registrations
outlive removed UI slots. Closing interrupts the protocol even during initialization, a prompt or a
permission request; after a short stdin EOF grace, Catch kills and waits for its owned process group
(Unix) or Job Object (Windows). It also confirms that the Unix group no longer exists. Catch never
kills unrelated processes by name. Processes that explicitly detach into a new Unix session are
outside this process-group boundary; arbitrary agent tools are not an OS sandbox.

Protocol failure is reported independently of process cleanup, so an ended connection takes no new
input while exit is unconfirmed. A panic in Catch's protocol code is such a failure: the
conversation fails as `runtime_panicked` and its agent is still killed and waited for. A panic that
loses the process handle leaves exit unconfirmed rather than blocking quit. Persistent Unix
group-probe permission denial is reported after a brief teardown grace while its worker keeps
waiting; only observed group absence confirms exit.

A timeout or unconfirmed exit returns `BACKEND_EXIT_UNCONFIRMED` and the updater must not install or
restart. Catch records the OS spawn result before converting pipes or applying process wrappers.
A failed OS spawn with no child does not block updates; setup errors after creation leave exit
unconfirmed because they can discard the handle without completing a wait. Retrying waits for the
same workers; it never converts a timeout into success. Admission
stays closed after preparation, including if installation fails. The UI explains that conversations
and sync stopped and offers retry or quitting and reopening Catch.

## Quitting

Closing the window and the menu's Quit (⌘Q replaces the platform's Quit item on macOS, whose own
item ends the process before Catch hears of it) both stop chat work and sync as an update does, then
exit. When that would interrupt a running turn or an agent waiting for the user's approval or answer,
the window asks first and says how many conversations are affected; staying changes nothing. A window
that has not read the question within three seconds cannot ask, so Catch stops and quits anyway. If
the stop cannot be confirmed, the window says so and offers retry or quitting anyway; conversations
and sync stay stopped. The Dock's Quit on macOS and a system logout or shutdown end the process
without asking; the next launch marks the interrupted turns as quit (ADR-0007).

## Data and presentation

Only explicit send or continue actions start a chat session. Catch checks the bundled Codex
adapter's CLI requirement with a time-limited `codex --version` probe. Browsing reads the original
source through a separate history interface. Live messages, tool output, diffs and images are memory
only, with a 64 MiB per-runtime limit and eight open runtimes. The source agent writes its normal
session files; Catch's importer observes them. Catch does not persist a second transcript.

The archive whitelist remains authoritative for retention. If a source file disappears, browsing
uses the archived facts and reports the original byte count of stripped output; it cannot invent
or restore that output. Read-only archive views offer file reveal and scoped git history.
Successful tools are folded, failures expanded. Output tails are sent in the normal snapshot;
full output and diffs are requested on expansion. Copy always uses core redaction.
The selected-runtime view identifies its unconfirmed live text tail separately from turn status.
That identity is computed from the reducer's loading/prompt boundary and current message; unknown
recorded stages never make history live. Snapshots and incremental metadata explicitly clear the
identity with null, while metadata-only runtime lists never include a transcript entry identity.
Turn review assembles only the structured file diffs already present in those tool details.
Tool category, name, command and target are separate facts shared by source history and live
updates; the provider's original title is retained as detail rather than being the compact label.
Full tool input can be read before output arrives; this first view does not promise a second
retained copy of the complete input once output replaces it. Native message IDs, when provided,
separate same-role messages. Within a running turn, a new tool call or message boundary confirms
the preceding reply is interim; only the explicit turn end confirms a final reply. Recorded
baselines and tool metadata count toward the same 64 MiB runtime limit.
Terminal references are resolved only to the output the adapter emits for that tool. Incremental
output remains literal text. The retained raw diagnostic body keeps its exit-code/signal JSON
footer, while typed entry facts identify the exact output prefix and any known outcome. Readable
preview/full/copy show only emitted stdout/stderr; exit code and signal appear as separate status.
A collapsed raw-diagnostics disclosure and its own copy action preserve the complete retained body,
including metadata; they share the same revision-checked payload as readable output. Unknown exit
shapes remain diagnostic data and never imply success. Associations, output and tails share the runtime budget. This does
not add client terminal execution capabilities; see the pinned contract in `agent-format-drift.md`.
The detail format is an explicit optional entry fact. Terminal output is text, never structured
ACP content inferred from stdout; entries without that marker retain the structured detail reader.
Recorded string details follow the same text contract: the source value's type establishes the
format, and JSON printed inside a string never creates a file diff. Actual structured arrays retain
their diff semantics; stripped output remains unavailable rather than being reconstructed.
Tool previews decode explicitly typed text blocks before retaining their last 2,000 characters.
Multiple text blocks keep readable boundaries; strings remain literal, and mixed or non-text
structures keep a bounded serialized preview. Live and recorded string details retain their raw
UTF-8 text; structured details retain their serialized representation internally for diagnostics.
Full-detail commands return `{ raw, view, copy }`: the unchanged diagnostic string, a typed view
projected by the core, and the complete output-copy text. Both source and live readers use the same
projection; the UI renders that view without decoding tool or image JSON or deciding copy semantics.
Readers explicitly select image projection from the entry kind. The core validates raster MIME,
the existing base64 alphabet/padding policy and the 64 MiB detail bound, returning `Image` or
`InvalidImage` with an `invalid`/`too_large` reason; the browser still decodes pixels.
On the wire, references to the raw body, its core-selected UTF-16 prefix or the view's text blocks
avoid duplicate payloads; the UI API layer resolves those references into strings before exposing
the detail to components. Image data references an unescaped raw string with UTF-16 slice offsets;
JSON escapes require owned decoded text. Diagnostic bytes and image copy behavior stay unchanged.
For a nonempty array consisting entirely of explicitly typed text blocks, the core's output copy
joins the complete text bodies with blank-line boundaries, using the same block rules as the
detail view. It retains literal newlines, whitespace and Markdown fences, and never
copies the bounded preview in place of available detail. Explicit text details are always literal;
diffs, mixed blocks and unknown structures copy the complete serialized payload. The archive and
retained diagnostic detail remain unchanged, as does the separate original-invocation copy action.
Each new detail establishes its format, while status-only updates preserve the full detail, format
and preview.

React uses assistant-ui's external-store runtime, Streamdown and TanStack Virtual. The chat core
owns process state; navigating or a temporary UI unsubscribe does not cancel a prompt. Shell
events only announce chat changes; typed commands read snapshots and send actions. No polling
and no conversation data in broadcast events.

Runtime lists contain metadata only. The selected runtime is read with a change cursor: text chunks
are appended, changed tool/plan entries replaced, and unchanged history is not transferred again.
The chat core retains only 512 change positions referencing its existing in-memory entries. An initial
or expired cursor resets that selected transcript; it never transfers other runtimes' transcripts.

## Handoff and recovery

Switching agents previews editable ADR-0004 context. A second preview shows the final redacted
text after edits; that exact text is sent once. The new session uses the source conversation's
cwd by default. If continuing fails, the recovery flow can preview and use a directory the user
selects. The project's grouped root is never used implicitly. A versioned structured relay marker
is carried in the first prompt outside its user-facing title. The user writes their instruction
apart from the generated context; the marker records where the context ends, so the context is
shown as carried context and only the instruction counts as what the user said (prompts, title,
search, counts). Index rebuild derives the
relationship from the agent's own persisted records, including the retained archive; no new
authority database exists.

## Read-only git history

Indexing still never runs git. An explicit history request may run only `git log` and `git show`
for a path listed in the selected conversation, with `--no-ext-diff`, `--no-textconv`,
`GIT_OPTIONAL_LOCKS=0`, paging disabled and an isolated configuration. Catch does not run status,
checkout, commit, hooks or repository aliases. Agent execution has the agent's usual permission
boundary and may edit files only after the user explicitly starts a turn.

An explicit conversation-body file reference can also run the fixed read-only builtin
`git ls-files -z --cached --others --exclude-standard -- .` in that conversation's directory, with
the same isolated configuration, hooks/fsmonitor disabled, paging and optional writes disabled.
Neither a command string nor a webview-supplied pathspec is executed. Discovery is bounded by time
and output, and partial results never establish uniqueness. Without Git, a bounded directory walk
never follows directory symlinks. This capability previews only a current regular UTF-8 file inside
the conversation directory, with lexical and canonical containment; it does not widen existing
observed-file reveal/history actions. Root and home-directory conversations do not enable body
previews. The exact selected message's inline-code or link target must be verified again, and both
conversation and branch/runtime directory exclusions are checked on every action. Missing,
ambiguous, changed or limited results remain explicit failures. The preview preserves line endings;
line and UTF-16 column positions are one-based, including empty and trailing empty lines. A bounded
prefix never claims a later line is absent from the complete file.

## Verification

Automated protocol and UI tests cover replay, streaming, permissions, questions, cancellation,
stale responses, process failure, navigation, redaction and archive-only history. This is
implementation testing, not a pre-development feasibility spike. Actual Claude/Codex login and
quota, session visibility in their CLIs, macOS packaging and IME behavior are user acceptance
items after the implementation is delivered.

## Temporary screenshot references

A selected message's verified body reference may also preview a raster image in an adapter-declared
private user/project/session scratchpad. `catch-source::SourceReader` describes a trusted temporary
base plus the session-relative scope; only the adapter owns the agent's naming and environment
rules. Chat owns authorization, exclusions and read admission. It opens each component relative to
an already-open directory with no symlink following, including the final file, using `cap-std` and
`cap-fs-ext` for the same confinement on macOS and Windows. The temporary base's normal OS alias
(such as `/tmp` to `/private/tmp`) is resolved once; session directories cannot alias another root.
The image is a current regular file, bounded by encoded size and decoded dimensions, and validated
as a supported raster format. Only its decoded first frame is returned as a bounded static PNG data
URL. Text, SVG, arbitrary external paths,
shortened temporary references and cross-session scratchpads gain no authority. Child branches
without an independently established scratchpad identity retain project-only body previews.
No new durable data, source writes, directory discovery or external-open permission is added.
