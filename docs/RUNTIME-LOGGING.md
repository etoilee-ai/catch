# Local runtime logs

Desktop builds, including release builds, write diagnostics to `logs/` inside the selected Catch
data directory. The log files stay on this machine. In a build that reports (ADR-0009), each
`ERROR` line the log writes is also queued as an anonymous diagnostic with its code and details,
unless the user turned 「上传错误诊断」 off; see [TELEMETRY.md](TELEMETRY.md). The source-health
diagnostics text includes up to the latest observation of each error code across launches, up to
20 codes from the last 10 UTC days; the user can inspect it before copying.

Each line has a Unix timestamp in milliseconds, `INFO` or `ERROR`, one of these fixed codes and,
for some errors, details as `key=value` (below):

| Code | Meaning |
| --- | --- |
| `runtime.started` | Logging was initialized, before starting the window and sync thread. |
| `sync.synced` | An import completed without source read failures. |
| `sync.timed` | A sync that took ten seconds or more finished; `timing` says how many milliseconds it spent in each stage, from the start of its pass (a pass that gave way to edits included) and with time asleep. |
| `ui.ready` | The renderer committed a visible, nonempty view and reached two animation frames. |
| `ui.responsive` | Five seconds after a successful sync, the renderer reached another two frames with a usable view. |
| `ui.render_failed` | A caught or uncaught renderer error or unhandled rejection occurred; no error text is recorded. The browser's standard ResizeObserver delivery-deferral event is excluded only without an exception or script coordinates, and with an empty source or the document URL. |
| `ui.process_ended` | The WebView's content process ended (WKWebView's web content process, WebView2's main-frame renderer). The shell reloads the page up to three times a minute, then asks the user to reload or quit. |
| `store.open_failed` | The writer could not open the data; a later attempt may succeed. |
| `store.newer_schema` | This build cannot read the schema; an update is required. |
| `store.migration_changed` | A released migration differs from the one recorded in the database. |
| `store.backup_failed` | A daily backup of the archive and settings could not be written; the next try waits an hour (ADR-0008). |
| `store.backup_skipped` | A daily backup was due, but the data's volume had less free space than the copy and its margin need, so nothing was copied; the next try waits an hour (ADR-0008). |
| `store.backup_unreadable_block` | A backup was written, but the archive holds a block that cannot be decoded; the newest backup without one is kept (ADR-0008). |
| `store.restore_failed` | Recovering the archive or settings from the backups (a repair or going back to one) failed; the app presents the reason. |
| `sync.failed` | A sync or its settings read failed; the app presents the reason. |
| `sync.stalled` | One step of the background writer has run for two minutes, not counting the time the computer slept; recorded once per step. The step goes on, and the app says sync is stuck there until it ends. |
| `chat.run_write_failed` | Saving a native chat turn's start or end for 要处理, or ending earlier launches' turns, failed; a start or end stays queued and is written again the next time the writer takes changes. |
| `source.read_failed` | A sync finished with one or more unreadable sources. |
| `watch.failed` | Watching failed or its failure changed; periodic sync continues. |
| `grouping.read_timed_out` | A working directory did not answer within a second while it was read for its project identity (a disconnected share, a sleeping drive). It shows as temporarily unreadable, keeps an earlier identity, and is not read again for ten minutes; the stalled read's answer is used when it arrives. |
| `runtime.panic` | A thread panicked; no payload or backtrace is written, and the site only when it is in this repository. |
| `runtime.unclean_exit` | The writer found a breadcrumb: the last process ended while it read a source file or extracted a document's text. It counts a strike against that file version. |
| `runtime.crash_isolated` | A file version took part in two unclean exits and is isolated until the user retries or it changes; a source file must be rewritten, not appended to (`crashed`). |
| `sync.restarted` | The sync thread panicked outside the adapters; it drops what that run held and starts again after a wait of 1, 4 and then 16 seconds. |
| `sync.stopped` | The sync thread panicked again after three restarts with no sync finished between them; it waits for the user to retry. |

`runtime.started`, `sync.synced`, `sync.timed`, `ui.ready` and `ui.responsive` use `INFO`; all other codes use
`ERROR`. The copied recent-errors section excludes every `INFO` event. UI observations are made
once per page load and stop after a render failure; a caught ErrorBoundary fallback cannot report a
healthy start. A page the shell reloads after `ui.process_ended` observes its start again. These are
startup observations, not a continuous uptime monitor.

Details locate an error without saying anything about the user
(`catch_engine::runtime_log::Details`):

| Key | Value | On |
| --- | --- | --- |
| `cause` | A label made from the typed error: a store error (`damaged`, `locked`, `newer_schema`…), `sqlite_` and SQLite's result code, `io_` and the IO error kind (`io_permission_denied`), an engine error (`source_directory`…); for unreadable sources `quarantined`, `permission_denied` or `unreadable`; for a skipped backup `low_disk_space`; for an unclean exit what was under way: `source` (reading a file), `archive` (parsing its archived records) or `document` | `store.open_failed`, `store.newer_schema`, `store.migration_changed`, `store.backup_failed`, `store.backup_skipped`, `sync.failed`, `source.read_failed`, `runtime.unclean_exit`, `runtime.crash_isolated` |
| `agent` | The agent id whose sources could not be read, or `several`; for an unclean exit, the agent whose file was read; the agent whose files the stuck step works on | `source.read_failed`, `runtime.unclean_exit`, `runtime.crash_isolated`, `sync.stalled` |
| `stage` | The stuck step: `open`, `discover`, `read`, `index`, `group`, `documents`, `backup` or `edits` | `sync.stalled` |
| `page` | The page the window showed: `home`, `projects`, `artifacts`, `prompts`, `search`, `settings` | `ui.render_failed` |
| `panic_at` | `file:line` of the panic when the file is in this repository (`crates/`, `apps/`, `xtask/`), else `external` | `runtime.panic` |
| `timing` | Milliseconds per stage of the writer, `stage:millis` joined by commas in the order the stages first ran, as `discover:3400,read:61000,index:900000,group:2000,documents:1200`; the stages are those of `stage`, and only lowercase labels and whole numbers are accepted | `sync.timed` |

The tracing subscriber accepts only this vocabulary, keeps a detail only when its value has the
shape its key allows, and does not format other fields, messages, spans or third-party events. Error details remain in the existing UI. To add an event, extend
`catch_engine::runtime_log::Event` and its parser; a detail is made from a typed value by
`Details`, never from error strings, paths, prompts, agent responses, identifiers or credentials.
The diagnostics reader validates the same vocabulary and details, never copies unrecognized lines
from a log file, and lists codes only.

Each process records a given event code with the same Details at most once per minute, with a fresh
allowance on a new UTC day. Other event codes, including panic after a source failure, and the same
code with other Details (another agent, cause or panic site) keep their own allowance. Only a
successful append consumes it, so a busy lock or failed write can be retried immediately. This state
contains only codes, their closed Details and timestamps. Diagnostics retain the latest timestamp
for each code and show them chronologically, so persistent failures do not crowd out distinct errors.

Files are named `catch-YYYY-MM-DD.log`. On startup and the first event of each UTC day, logs outside
that day and its previous nine days are removed, including files dated in the future after a clock
change. Only names matching that format are removed. Failure to enumerate or remove old entries
never blocks current writes. Cleanup continues after an individual entry fails and tries again on
the next launch or UTC day. Each day accepts at most 1 MiB; later events
that day are dropped, so at most 10 MiB is retained when cleanup succeeds. A new day resumes logging.
Reads are bounded to the same limit. These are best-effort diagnostics: an unwritable directory,
full disk, busy log lock, poisoned logging mutex or full daily file never changes a business result.
No background queue needs draining on panic. Logs are not a crash-recovery journal and cannot
capture process kills, power loss or failures before the data directory is known. The next launch
records `runtime.unclean_exit` only for a process that ended while it read a source file or
extracted a document, which the breadcrumbs in the data directory tell (`catch_engine` `breadcrumb`).

The isolated dev-package smoke runner can explicitly request `--debug-backtrace`. Only debug
binaries recognize its `CATCH_SMOKE_BACKTRACE=1` environment flag: a panic then prints a stack
backtrace to stderr, without the panic payload. The harness keeps at most 256 KiB of test process
output and prints it on failure. This branch is compiled out of release builds; ordinary launches
and persisted runtime logs keep the fixed vocabulary above.
