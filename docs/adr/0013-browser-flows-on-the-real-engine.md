# ADR-0013: Run browser flows on the real engine

- Status: accepted, 2026-11-27, after the browser pilot

## Context

The UI reads through one `Api` (ADR-0002 §4). Outside the desktop window nothing answers it, so
Vitest, Playwright and the browser previews use the in-memory API in `src/api/mock.ts`. `Api`
answers with read models that the engine computes, such as grouping, search, activity and 要处理.
To answer alike, the mock rewrites those rules in TypeScript. The UI contract (`ui_contract`)
catches the differences after the fact. The pilot found two: the set and order of `projectActivity`,
and the activity of excluded conversations.

tauri-driver does not support macOS, so there are no WebDriver tests of the packaged app
(ADR-0002 §6). A browser can still read from the real engine when something serves the engine
over a transport other than Tauri IPC.

The desktop commands are not plain forwards. An empty project, artifact or search answer depends
on the writer's sync state: no data yet, sync failed, sources unread, or truly empty. A second
transport must keep those meanings.

## Decision

Pilot one development-only transport and decide from its results whether to widen it.

1. **Shared answers.** `catch_engine::answers` holds the rules for what a read answers while the
   writer syncs (`list_after_sync`, `search_after_sync`). The desktop commands and the development
   server both apply them, with shared read use cases and typed failures in `catch_engine::reads`.
2. **`catch-dev-server`** (`apps/dev-server`, apps layer). It loads a fixture of parsed
   conversations into a new store and runs the engine's `BackgroundWriter` on it with no adapters.
   The store lives in `catch-dev-server-<port>` under the system's temporary directory, named by
   the port the server bound, and each start replaces it, since the server runs until it is killed. It answers at
   `POST /api/<method>` on 127.0.0.1, using the `Api` method names and the error shapes of
   `CommandError`. It takes the reads `engine.ts` lists and the project and prompt edits
   (`changeProject`, `mergeProject`, `unmergeProject`, `placeSession`, `excludeDir`, `includeDir`,
   `setPromptCommon`) and the 要处理 and first-run edits (`viewChat`, `ignoreChat`,
   `finishFirstRun`), each through the writer as the desktop command does. `POST /reset` stops
   the writer and starts it over on the fixture's store, so each browser flow starts from the same
   data even after one that excluded a directory; `POST /reset?first-run` starts a store the user
   has not entered. Each start moves the fixture's times so its latest record is a minute old, so
   today, the activity spans and 要处理's seven days hold whenever the server runs. The fixture also
   records the turns Catch ran (`catch-fixture` runs) and the files the conversations wrote. `GET /events` streams what the writer
   announces as server-sent events, each a `DataChanged` with the edits' receipts. It does not link
   Tauri. Catch never ships it.
   A fixture can instead name recorded agent files (`agent_home`, from `fixtures/claude-code` and
   `fixtures/codex`). The server copies them into a home beside its store and runs the writer with
   the registry's adapters on that home, configured by the saved source directories as the
   desktop's are, so discovery, parsing, grouping and the sources' health are the engine's own.
   Their times stay as the agents wrote them; only the turns Catch ran move. On such a server the
   conversation history and a tool's full output (`chatHistory`, `chatHistoryDetail`), the sources
   (`sourceHealth`, `sourceLocations`, `sourceDirectories`) and `rescanSources` answer as the
   desktop commands do, through the same engine functions. On the parsed fixture no file backs a
   conversation, so its history answers `adapter_unavailable`.
   Such a server also runs live chat on the real catch-chat. Its host points the ACP adapters and
   CLIs of Claude Code and Codex (`CATCH_CLAUDE_AGENT_ACP_PATH`, `CATCH_CLAUDE_PATH`,
   `CATCH_CODEX_ACP_PATH`, `CATCH_CODEX_PATH`) at `catch-fake-acp-agent`, a second binary of the
   server that speaks ACP on stdio and answers by script: it reopens any conversation, streams a
   reply, asks permission before running tests with one-time and lasting choices, works until
   cancelled when told to wait, and exits a moment after being told to crash. Codex's adapter is a
   copy named `catch-fake-codex-acp-agent` in the server's temporary root; only under that name
   does it take text sent into the running turn (`_session/steering`), so variables inherited from
   the shell cannot make Claude Code's take it. No CLI runs and nothing leaves the machine. The
   chat calls (`chatOpen`, `chatPrompt`, `chatCancel`, `chatRespond`, `chatSteer`, `chatClose`,
   `chatList`, `chatSnapshot`, `chatChanges`, `chatDetail`, `chatCapabilities`) answer as the
   desktop commands do, with their error shapes; each change goes out as a `chat` event on the
   same stream, as the desktop emits `ChatChanged`; each turn's start and end goes to the writer
   for 要处理; and `attentionList` passes the live snapshots, as the desktop does. A fixture names
   the directories to make and the recorded paths to rewrite into its home (`directories`,
   `replace`), since a reopened conversation needs its working directory. A reset stops the chats
   before the writer.
   The scripted agent also edits a file (a diff), runs a failing command (its output streamed in
   the shape `crates/chat/src/tests/data/codex-terminal-2.8.0.json` recorded from Codex's adapter)
   and replies with an image. Each agent has its own adapter and CLI copies in the server's
   directory; `POST /control/agent` writes `fake-agent.json` beside them, so connections find the
   conversation occupied or the user logged out until the next reset, or removes an agent's CLI
   copy.
   `POST /control` holds a method until released, answers it late, or fails it with a given
   `CommandError`, so the waits and failures the UI shows run on the engine too; a reset clears
   both. `POST /control/faults` makes paths in the home unreadable (permissions taken, so the
   system refuses them; refused with 409 when it would not), stops the adapters' parser on records
   holding a text (the engine isolates the file and reads it again once cleared and retried), holds
   the store's writer from the next reset's first sync as `catch sync` does (the engine reopens and
   waits on what it synced until cleared), and names a sync or watch failure, or a reindex in progress, the server reports in the engine's own types, with the archive's
   reads failing under a failed store. Faults hold across resets until replaced.
   A flow injects each fault at the layer that owns it: a real condition when the engine's own
   classification is what the UI shows, a server control when the fault is in an answer, a native
   stand-in for what only Tauri answers, and the browser's interception only for what breaks
   between the server and the renderer. `--now` starts the engine's clock at a given time (`catch_domain::clock`, which the app
   never moves); with the browser's clock pinned to the same time, as the design's screens pin it,
   the screens and a fixture's turns share one moment.
   `fixtures/engine-preview/content.json` is a second agent home for what a conversation holds
   (references, previews, pictures, documents, same-named project folders, an archive, many search hits, a long
   conversation); a fixture may write generated files too large for the repository and say when
   copied files changed. The scripted agent also answers a review (three files at once and a failed
   test run) and the renderer's edge cases.
   `fixtures/engine-preview/design.json` is the design's sample as an agent home: Claude Code and
   Codex files that `design/generate.py` writes in the shapes of the recorded fixtures, with the
   sample's words and times, and a fixture's `edits` that make what the user set in Catch (project
   colors, an excluded folder) through the edits the UI sends.
3. **Engine preview.** `vite --mode engine` aliases `#api-impl` to `src/api/engine.ts`.
   The reads and the edits the server takes go there through the preview server's `/__engine`
   proxy, and `onDataChanged` listens to its events with an `EventSource`. An edit waits until the
   stream is open, so its announcement cannot go out before anyone listens; both the initial wait
   and waits after a drop last at most ten seconds. Permanently closed streams are recreated every
   three seconds while subscribed. Each subscription owns its connection and receipt state. The server
   does not replay announcements, so a reconnect reads everything again and lets go of the receipts
   of edits written before the drop
   whose announcement did not come. An edit written while the stream was away reads everything
   again once the server answers it, including edits sent after the wait timed out. Live chat goes
   to the server too, and `onChatChanged` listens to the `chat` events on a stream of its own,
   reading again whenever it opens. Only native shell calls use the explicitly named `preview-native.ts` stand-in. Handoffs,
   file references, file history and redaction go to catch-chat; source settings, retry and recovery
   go to the engine. The engine build rejects every in-memory mock module, and a release build
   rejects both the transport and its native stand-in.
4. **Pilot flows.** `playwright.engine.config.ts` runs `e2e-engine/` in Chromium on Linux and WebKit on macOS against
   `fixtures/engine-preview`. The flows browse projects and their conversations, and find a
   conversation by its title and by words of a later prompt. The in-memory API searches only the
   first prompt, so it cannot pass the second flow. The settings flows edit through the writer. Renaming a project (with its color and purpose)
   closes its form only when the save resolves, and the save waits for the announcement carrying
   its receipt (`writeAndWaitForReads`): without receipts the form stays open, while the rows
   still refresh from the changes alone. The other flows stop showing a project and show it
   again, exclude a directory after seeing how many conversations it deletes, merge a project in
   and undo it, place an unclassified conversation and move it back, and mark a prompt as frequent.
   Another flow copies a project's and a conversation's context: the fixture's billing prompt holds
   a test key, the Markdown the engine answers never contains it, and the UI reports the count the
   engine masked (FR-18). On the home page, a project's activity reads today's span and the weekly
   view; 要处理 lists the failed turn before the finished one, leaves out the turn the user stopped,
   and keeps an ignored one out after a reload; the first-run screen counts the projects and
   entering Catch opens the home page. Search leads from a file's name and a conversation's title to
   the conversation, and the artifacts list shows what the user said when a file was written.
   A second server reads the agent home of `fixtures/engine-preview/agent-home.json`, with its own
   preview build, for the flows in `e2e-engine/agent-home`: opening a finished turn from 要处理
   shows the Claude Code transcript the adapter parsed, with the file the agent wrote and its
   sub-agent, and marks the turn seen; a Codex conversation found by words the user said shows the
   command that failed and loads its full output from the file; settings show where each agent
   keeps its sessions, a place that is missing, and how many sessions were read. Live chat
   continues a Claude Code conversation and the reply streams in; an agent that asks to run tests
   waits in 要处理 as 等你批准 until the user allows it, then finishes and leaves 要处理; and an
   agent told to wait shows as 进行中 until the user stops it. The turn flows run there too: input
   method composition does not send, a working Codex conversation's draft stays with it while
   another is open, a request waiting in another conversation opens from 要处理, the permission menu
   offers the lasting choices by keyboard and cancels the request, an agent that died while the user
   was elsewhere is listed in 要处理 and reconnects into a focused composer, a queued follow-up stays unsent when the turn stops and goes back to
   the composer, and text sent into a Codex turn reaches it while the queue waits.
   The flows run one after another and each starts with `POST /reset`. The `e2e-engine` CI job builds the server and
   runs the Chromium smoke project for ordinary UI and Rust PRs. Higher-risk changes run the full
   Chromium suite and platform-sensitive paths also select WebKit. Main requires both suites for
   desktop changes. Only complete suites qualify for reuse. `CI ok` requires the selected coverage.
   The job runs beside the other
   jobs: on main it took one to two minutes, mostly installing Chromium (36 to 89 s) and building
   the server (24 s), with the flows themselves about 2 s, so the two setup steps run at once.

Each test keeps the data source that suits its purpose. Key business flows in Playwright read the
real engine. Vitest component tests keep fixed answers and send events explicitly. Design screens
keep states they can set directly. `exempt.json` is not a list of system calls that need a
stand-in: it also names live chat calls and fixture-only previews.

## Fixture ownership

`catch-fixture` is a development-only loader shared by the engine's UI contract test
(dev-dependency) and `catch-dev-server`. It owns the parsed-conversation format, placeholder
archive/index writes and resolved directory observations. Callers own the store lifecycle and
first-run settings. Its layer permits only `catch-domain` and `catch-store`, so it cannot call
the engine or adapters. `xtask fixture-deps` checks Cargo metadata (including renamed and
target-specific dependencies): only dev-dependencies and `catch-dev-server` may use it.
No shipping application depends on it.

## Local transport boundary

Fixture `agent_home.from` paths are relative to the manifest and resolve under the repository
`fixtures/` corpus. Absolute inputs, escaping resolved paths, and symlinks inside copied trees
are rejected. Destinations and created directories contain only normal relative path components,
so they stay under the new temporary home.

Every route requires `Host: 127.0.0.1:<bound-port>` or `localhost:<bound-port>`. If `Origin` is
present it must be the corresponding HTTP origin; duplicate Host/Origin headers are refused.
The Vite engine proxy changes Host to the backend and translates Origin only when the incoming
request has a matching loopback Host/Origin pair; hostile origins remain intact and are refused.
At most 32 request connections run, including SSE streams. One rejection worker and eight queued
sockets allow excess clients to receive 503 followed by a write-side shutdown and bounded input
drain (100 ms total), without blocking admission. If that queue is also full, the socket closes
without a response.
Permits are released on completion, failure and panic. Existing request size and timeout limits
still apply. `deny.toml` bans common server crates and Hyper server features without allowed
wrappers: adopting a server library requires an explicit dependency-boundary change.

## Next steps

- The in-memory API no longer works out exclusions, merges and placements: it lists what was
  written, answers the counts its data gives and moves no conversation. `ExcludedDirs`,
  `ProjectMerges` and `SettingsRaces` state the engine's answers after a write
  (`tests/support/engine-answers.ts`), the TypeScript contract replay stops before the first such
  step, and `exempt.json` names these edits in the one group allowed to grow, each a method
  `engine.ts` sends to catch-dev-server. The engine's own `ui_contract` steps stay. The rename
  flow on the engine now also checks the color and purpose, and the mock copies of browsing
  projects, finding a conversation and the settings edits are gone.
- 要处理 and 我的提示词 no longer use the mock's rules either: `MockData.attention` gives the rows
  in the engine's order, live ones included, and viewing or ignoring one takes it out. What live
  connections add, and when an ignored conversation comes back, are catch-chat's and the
  engine's, which the live chat flows run. Prompts come as the data gives them, with the user's
  常用 choices; which conversations' prompts are listed is the engine's. The contract replay
  compares only the scenario as synced, without what needs the user.
- Search and activity (`mock-search.ts`, `mock-activity.ts`) keep their TypeScript rules for the
  design previews and the Vitest suites, and the contract replay still holds them to the engine's
  answers: about a dozen preview variants change the conversations they count and search, and
  fixed answers for each would cost more than the rules. Their flows run on the engine.
- The mock chat (`mock-chat*`) stays for the conversation page's states a scripted agent does not
  show yet: hand-offs, file diffs, terminal output and images. The turn flows (sending,
  stopping, queued and steered messages, permission requests, reconnecting) run on catch-chat;
  the mock's prompt, cancel, steer and answer rules stay because the design previews offer those
  actions and the Vitest component tests drive a turn with them.
- File diffs, terminal output, images, references and previews run on the engine, and so do the
  live transcript states (navigation, work batches, scrolling, detail and background refresh): the
  scripted agent steps a turn through the updates a test hands it.
- Every design screen is taken on the engine (`pnpm screens`, each module exporting its `server`).
- Each time a flow moves, delete the TypeScript rules and contract steps that only served it.
- The mock is retired in three steps. First the server's controls, the scripted agent's states
  and a design-sample agent home. Then every browser flow and the design screens move to the
  engine, and the mock's rules, scenarios and contract replay go. Last, Vitest gets a fake in
  `tests/support` that returns what each test gives and computes nothing, and `src/api/mock*.ts`
  goes. What remains are stand-ins for what only Tauri answers (window, updates, quitting, folder
  permission).

## Not covered

Native window behaviour, Tauri IPC, quitting, updates, protected folders and real agent CLIs
behind the ACP adapters still need the desktop tests and the packaged app.

The engine preview forwards the reads and writes in `engine.ts`, `folderAccess` and
`requestFolderAccess` included; only macOS builds of the engine protect folders, so the grouping
flow runs in the macOS WebKit job, which runs for protected-folder changes, on desktop changes to main and daily. `homeDir` comes from the fixture through the server. Choosing a directory in the native picker remains a stand-in; saving its source setting,
handoffs and file-reference previews call the shared Rust services. `rescanSources` is served, but
with every source readable the UI offers no button for it, so only the server's test covers it.

## Shared read use cases

`catch_engine::reads` owns the stored-data reads both transports serve and their `ReadError`
classification. A `Reads` captures the writer state before a desktop blocking task is scheduled;
only a sync completed before that capture can establish that an empty list is truly empty. All
queries still go through `BackgroundWriter::read`, preserving damage reporting and recovery.
The engine remains synchronous and has no transport dependency.

The desktop keeps its typed command signatures and `CommandError` wire contract, translating
shared errors without reclassifying them. Its artifact-list callback records open authorization
inside the read, before empty-result handling; search telemetry stays after a successful answer.
Live attention snapshots come from the chat owner: the desktop's, or the development server's
when it reads an agent home, and none otherwise. The server only decodes HTTP arguments and
serializes shared results; its route table
selects the supported subset, without implementing the queries or sync rules again.

History and source reads also live in `Reads`; its `ReadContext` shares the `HistoryCache` with
live chat. `ReadError` classifies write admission and history failures as well as stored reads.
`catch-chat` classifies its own call failures, returning store errors to the shared read owner;
apps compose these serialized types without repeating their variants. `catch-domain::DataChanged`
is the shared event payload; only the desktop's transparent event wrapper depends on Tauri.

The development method tables generate a strict argument struct for each method. Tests compare
the forwarded methods with those tables and the generated desktop bindings, including argument
names. `homeDir` is the sole exception: the desktop uses Tauri's built-in path API, which the
test checks separately. Unknown fields fail before a use case runs. Engine previews read `listAgents` from the
server's registry.

## Browser retirement delivery

The second retirement step is split to keep fixture expansion reviewable. The first part removes
all in-memory API imports from the engine preview, adds the missing core forwards, and runs the
engine suite in Chromium and WebKit. A third server parses `design.json` at the fixed design time.
It owns keyboard, language, CSV table and pane layout flows; explicitly named native tests cover
appearance, quit and updates. Handoff confirmation and terminal output/copying use real catch-chat.

The second part moves every remaining browser flow, so the in-memory browser suite and its CI job
are gone. The third part takes every design screen on the engine and removes `--mode mock` and its
preview scenarios; `dev:engine` is the browser preview. The last part moves Vitest onto a fake in
`tests/support` that answers from each test's data by key and computes nothing, and removes
`src/api/mock*.ts`, `src/api/dev.ts`, the mock-only contract replay and its line budget. The
in-memory API this record started from no longer exists; `ui_contract` keeps recording what the
engine answers the UI's commands.
