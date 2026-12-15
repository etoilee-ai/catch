# ADR-0001: Core architecture, storage and source reading

- Status: accepted, 2026-11-20

## Context

Catch v1 gathers Claude Code and Codex sessions by project on macOS and Windows. Agent
session formats carry no stability promise, agents rewrite or delete their files (Claude Code
removes sessions older than 30 days by default), and the app must stay light while it runs in the
background. The desktop app uses Tauri 2 with a Rust core and a React UI. This record defines how
the core is built and how data is kept.

## Decisions

### 1. Layers and ownership

The Rust workspace is layered (L0 domain, L1 foundation, L2 one adapter per agent, L3 shared read
models, L4 engine/chat/registry, L5 apps). A crate depends only on lower layers; adapters depend only on
`catch-domain` and `catch-source`. `layers.toml` holds the rule and `cargo xtask check` enforces it;
`deny.toml` limits each library with architectural weight to one crate. See
[ARCHITECTURE.md](../ARCHITECTURE.md).

Adding an agent means adding `crates/adapters/<agent>/`, its fixtures and one line in the registry.
Agents are therefore identified by string ids, not an enum, in Rust and TypeScript alike; display
names and icons come from the adapter.

### 2. A synchronous core

`catch-engine` and `catch-store` do not use an async runtime. Tauri commands may be `async` and call
the core through `spawn_blocking`. This keeps `rusqlite`'s `!Sync` connection from forcing
`Send + Sync` bounds through every trait.

ADR-0006 adds an independent async ACP runtime for explicit native-chat actions. Importing,
grouping and SQLite remain synchronous; a running prompt never occupies the writer queue.

### 3. Three SQLite files

- `archive.db` — what was read from agent files, after the whitelist below. Once an agent deletes a
  session file, this is the only copy, so it is the authority. It also keeps when a sync last read
  every file of each agent, which describes what it holds: rebuilding the index keeps that time,
  and a backup restores it with the archive (ADR-0015 §5).
- `index.db` — events, sessions, search. It can be deleted at any time; rebuilding means parsing
  the archive again.
- `settings.db` — what the user decided: project names, colors, purposes, hidden projects,
  merges, conversations put into a project by hand, excluded directories. Never rebuilt; the
  index applies it again whenever it groups sessions.

All use WAL. Transactions do not span files atomically, so the archive write is the commit point and
the index catches up idempotently. The index records its progress per archived file as
(file, version, next record sequence), not as a block id, because the archive's open tail block is
rewritten while it fills. It also records, per agent, the adapter's parser version that built its
rows (an agent without one was indexed by version 1, which every adapter had when versions were
introduced); when an adapter raises `PARSE_VERSION`, that agent's file progress is reset in the
same transaction and the archive is parsed again, files whose source is gone included. Index migrations
are for changes to the index itself, not for replaying an adapter's parser change.

Before a writer migrates or changes any database, it reads each existing database's migration IDs
and runs SQLite `quick_check`. Unknown migrations (and changed migration SQL in debug builds) are
never corruption recovery triggers. A damaged archive or settings file stops opening the writer
with a restore-from-backup message; it is never deleted or replaced. A missing archive in an
existing profile is also refused. A missing settings file is only created for archives predating
`20261120140000_excluded_files`, the archive migration shipped when settings.db was introduced.

Only a positively corrupted index (SQLite CORRUPT/NOTADB or a failed quick check) is reset, after
those checks pass. The writer uses a dedicated connection to index.db with exclusive locking and
SQLite's `RESET_DATABASE` plus `VACUUM`; SQLite owns the transaction, reader locks and WAL files.
If a reader prevents exclusive access, recovery fails without resetting and can be retried once
that reader closes. Catch never renames or deletes a live database or its WAL sidecars. A restart
between reset and schema creation resumes creation, and a restart before catch-up resumes parsing
the archive. Archived blocks are decoded only when needed; a bad zstd frame or invalid UTF-8
is an archive damage error too. The engine remembers that terminal error, and the desktop drops its
writer and watcher instead of retrying more writes. Project overrides and exclusions are reapplied from settings.db. The original agent
files may already be gone. No copies of the rebuildable index are retained, avoiding extra copies
of excluded content and unbounded backup files. Automatic archive backups need a separate policy
for retention, disk space and exclusions; this recovery does not claim to repair archive damage.

#### Local document body cache

`index.db.document_body` records path, size, nanosecond modification time and extractor version;
`document_body_fts` retains prepared `pairs`/`chars` and unindexed original text with the prompt
index's tokenizer. Unlike session-derived indexes, these rows rebuild from currently readable
artifact files, never from the archive. Original text stays local and outside backups, logs and
telemetry. Secure FTS deletion removes obsolete tokens when a body is replaced or removed.

After sync, one extraction worker stats and reads candidates off the writer thread. It handles at
most one changed body per batch, with no database handle; unchanged metadata skips extraction.
Text is capped at 512 KiB, input at 8 MiB; Office/PDF reuse the preview converter's inflation,
admission and five-second wait limits. Foreground previews and background indexing each have one
conversion slot; background work cannot refuse a foreground preview. Each conversion retains its
slot after a timeout until it actually exits. A process-wide extraction slot also remains occupied by stalled filesystem IO, including
across engine recovery; shutdown does not join it. This bounds resources at the cost of delaying
indexing while a filesystem call remains stalled. Busy, timed-out and failed conversions retry on
a later sync with per-version backoff (30 seconds, doubling to five minutes). This retry state is
in-memory and is cleared by removal/recovery; changed file metadata bypasses it immediately.
Unchanged encrypted, OCR-only, empty or oversized documents are cached as skips.

The writer prunes eligibility after sync and successful edits. Per-path admission tokens retain
in-flight work across unrelated syncs but reject completions after removal, readmission or exclusion
policy changes. Body updates invalidate only search results. Excluded output directories, hidden projects and non-artifacts lose cached bodies. Missing
or unreadable files are cleared by worker observations; later syncs retry them. Results retain the
metadata observed around extraction so the next sync detects replacement. Search checks visibility
and read policy again and obtains snippets only for accepted hits. The existing FTS origin mapping
produces original-text snippets: `snippet()` on prepared CJK columns would display duplicated pairs.
Name/title hits precede body-only hits, with the existing 50-result cap. Body matching is opt-in for
the Artifacts category; All keeps its existing semantics. Hidden body text is deleted, so hidden-hit
counts still cover name/title matches only.

### 4. What the archive keeps

#### Input provenance

Adapters normalize input origin separately from user role and transport as interactive, automated
or unknown, with source-metadata, recognized-protocol or legacy-record evidence and an optional
native input identifier. Interactive means the source declares interaction; it cannot prove a
person physically typed the message. SDK transport, QA wording, project names and repetition do
not establish automation. Missing evidence keeps an ordinary request.

One parsed record's provenance applies to its prompt/image events. The store owns admission:
explicit automated input never enters personal messages or image-prompt counts, so title fallback,
search, turns and common prompts agree. Replies and file facts remain indexable; history still
reads the source record. Injected context, tool output and local controls retain their own event
classification regardless of provenance. `index.db.input_provenance` stores derived evidence by
archive locator without a second message body; file reset and exclusion remove it with the other
derived rows. Parser versions rebuild it from the archive, including deleted source files.

A native source input identifier is not a Catch send receipt. Attribution across that boundary
requires a verified transport contract preserving the same identifier. Text/time matching and
unverified ACP `_meta` never establish a relationship.

Catch records metadata-only input receipts in `archive.db`: a host submission ID, agent/session,
declared origin, delivery status and the native input ID only when the transport confirms it.
No text, text hash or timestamp establishes a binding. An unconfirmed send stays unconfirmed
after restart and is never resent automatically. The single writer admits receipts; unavailable
storage cannot turn a live-chat action into a guessed association.

Confirmed bindings override source declarations only for the exact agent, session and retained
native input ID. An append-only receipt revision lets the index catch up after partial failure.
A late binding resets the affected file's derived rows for archive replay; rebuilding the index
applies receipts again. Exclusion deletes the session's receipts with its archived records.
When a session directory is missing from the index, pending archive work for that agent must be
parsed before an older receipt directory can establish exclusion. Sync retries receipt-only
cleanup after replay; interrupted or quarantined work preserves bindings until the directory
can be established. With no pending archive work, receipt-only sessions use their recorded cwd.

#### Retention

All record types preserve their structure and use contextual string-field allowlists
([the structural contract](../transcript-archive-contract.md)):

- Kept: source conversation titles, user words, agent replies, tool names, paths and commands, error and interruption flags,
  whether a write created or modified a file (Claude's `toolUseResult.type`, the headers of Codex's
  `apply_patch`), and identifiers and timestamps.
- Removed, leaving the original length and a hash in their place: tool output (Claude stores it both
  in `tool_result` and in `toolUseResult`), what Claude writes into user records that the user did
  not type (command output, `isMeta` context, compaction summaries, other agents' messages,
  known SDK background-helper requests identified by provenance and their complete template), file
  contents (`toolUseResult.originalFile`, the `content` of Write, `old_string`/`new_string` of Edit,
  the edits of MultiEdit, the body of an `apply_patch`), system-injected attachments and
  `queue-operation` text, thinking text and signatures, Codex `encrypted_content`, image data.
- Attachments are judged by subtype: a `queued_command` carries a prompt delivered while the agent
  was busy; it is kept when its `origin` is the user and removed otherwise.
- Added beside the markers ([ADR-0016](0016-line-fingerprints-of-agent-writes.md)): a record that
  holds a write's change keeps its fingerprint in the Catch-owned `$fingerprint` member, so that
  `catch file --lines` can tell which lines the write added once the agent deletes its session
  file. For each path written it holds each hunk's ranges, how many lines it added and removed,
  and for each line of its new side whether the hunk added it and the unsalted xxh3 of the line
  without any whitespace. It holds no text and no removed line. Files that usually hold secrets
  (`.env`, private keys, `.npmrc` and the like) keep none.

Every object key, array position, number, boolean and null stays. Every unlisted string becomes a
length/xxh3 marker, including short strings and strings in unknown types. Only explicitly listed
fields in their record context keep original text; a whitelisted field never grants permission to
an unexpected object beneath it. Unknown types remain reported in source health (PRD FR-08).
This retains structural and equality evidence for future parsers without retaining unknown bodies.
Hashes are not encryption: lengths remain visible and low-entropy strings can be guessed.
Codex encoded tool arguments are decoded, reduced and re-encoded; patch text keeps only headers.
Nonhuman Claude queued scalar prompts use serialized markers to preserve the reader's string shape.
Commands longer than 2,048 bytes keep only their first 256 bytes, with length and hash.

Hashing unknown types trades recoverability for privacy. Earlier strip versions kept strings up to
2,048 bytes in unknown types because the source file may be gone by the time an adapter learns
them; a new record type or attachment subtype carrying the user's words can now lose those words
for good. A body that reaches the archive and its daily backups cannot be taken back, while a
hashed field can be read again from a source that still exists. Mitigations: unknown types show in
source health, the daily format-drift check reports new shapes, and once an adapter learns a type
a named refresh threshold re-reads every source still on disk. Remaining risk: a user who does not
update Catch for longer than the agent keeps its sessions, or who shortens Claude Code's
`cleanupPeriodDays`, loses the text of types Catch learns after those sources are deleted.

The whitelist carries a version; parsers read every version they ever produced. Cost: once an agent
has deleted a session, tool output for it can never be recovered.

### 5. Compression

The archive stores each file version as consecutive blocks of about 64 KB of records, compressed
with zstd. New records go to an open tail block, compressed when full. Replacing or deleting is
always per file, which blocks allow. A rough measurement on 7.6 MB of real records gave 24% for
whole-file compression, 31% for 64 KB blocks, 41% per line and 30% per line with a trained
dictionary; it is to be measured again on a real corpus.

### 6. Files, cursors and versions

Progress, versions and replacement are kept per (source, file), not per session: Claude Code
writes sub-agent transcripts to `<session>/subagents/agent-<id>.jsonl` with the parent's
`sessionId` and `isSidechain: true`. Those files belong to the parent session as side branches;
they are not conversations of their own and their prompts are not the user's.

A cursor holds the read offset and a fingerprint: hashes of the file's first bytes and of the 4 KB
before the offset, over decompressed content. When the fingerprint no longer matches, the file was
rewritten: the archive reads it again as a new version and replaces the old version of that file in
one transaction. Record-level deduplication is not used: several Claude record types have no
`uuid` (`queue-operation`, `last-prompt`, `atis-latch`; `last-prompt` repeats), and Codex's legacy
to paginated migration rewrites every line. Line hashes are always over the original line. Codex's
compression (`.jsonl` to `.jsonl.zst` and back) and migration rename files and change inodes; both
are off by default today. Catch uses the same `.jsonl` archive path for both encodings, preferring
the plain file if both exist. Cursors compare the decoded fingerprint when the encoding changes.

Files are known by path, and a file a sync no longer finds is left in the archive, never taken for
deleted. Some agents move a file the user archives: Codex moves
`sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl` to `archived_sessions/` under the same name, and
unarchiving moves it back to its day. Both directories are read and watched. An adapter names
where a file it finds might have been before (`SourceReader::moved_from`); when the archive does
not know the new path, knows one of those, and no file is there any more, the archive moves that
file's row to the new path in place. The disk is asked at that moment, not the discovery, which
can list a file the agent moved while it was walking; a file listed but gone by the time it is
read is not reported as unreadable. Its records, cursor and session stay, so nothing
is read twice and the project the user put the conversation in is kept; the cursor's fingerprint
still decides whether the content changed. A file the agent keeps with archived conversations is
marked archived in the archive (`source_file.archived`, set from where the file was found), and a
session is archived when all its main files are, derived in the index so that a rebuilt index
agrees.
Project lists, their counts and last activity, the default conversation lists, search over the
user's words, the first words that say what a project is for and context written for another
agent leave archived sessions out; conversation lists show them when asked, a project's start
counts them, the list of hidden projects counts them so that a hidden project whose
conversations are all archived can still be shown again, and files written in them stay listed
and searchable by name.

Codex attached chats (`attached_thread: true`) enter user-facing lists, counts and search only
after a message of their own is recorded: a canonical user prompt, an image-only prompt or an
assistant reply. Source metadata, injected context and sub-agent activity do not qualify. This
source fact is parsed into an agent-independent index constraint; every session read uses the
shared `visible_session` view. The underlying session, title and archive remain available to the
writer, so appended messages make the chat visible without rereading or deleting source data.
Writer-side grouping includes these hidden chats so project merges and placements still apply
before the first message makes them visible.
Ordinary forks without the attached marker remain listed even without new messages; their
inherited history must not be mistaken for an empty conversation.

### 7. Project grouping

The archive records what was observed, not the conclusion: for a session's working directory, each
directory from it upwards (stopping before the home directory and the container folders Desktop,
Documents, Downloads and iCloud Drive) with its git entry (`.git` directory or file, the worktree's
`commondir`) and the project markers present. Each observation has a status: resolved, directory
missing, or permission denied. An incomplete Git read retains its failing path and reason; only complete resolved observations are fixed, and the others are observed again later. Resolved observations from before this distinction with an unresolved linked Git directory are retried once by an archive migration. Legacy directory-only observations instead retain their resolved status with a `needs_recheck` flag: an existing empty directory is placed as below, but a directory that has disappeared keeps its confirmed identity and settings. Access failures keep that flag for a later retry. Grouping is a pure function over observations and user overrides, applied again on rebuild:

1. the user's manual assignment; after every rule, a project the user merged into another is
   replaced by that one (merges never point at a merged project). A change to merges or
   placements is saved with a pending mark that only a complete regrouping clears, so a sync
   finishes a regrouping that a crash interrupted;
2. the git repository (a worktree belongs to its main repository); a repository at the home
   directory (dotfiles) does not count;
3. the nearest directory with a project marker (`package.json`, `Cargo.toml`, `pyproject.toml`,
   `go.mod` and the like); `CLAUDE.md`, `AGENTS.md` and `.claude/` count only in the working
   directory itself, since both agents read these from parent directories and people put them in
   folders that hold many projects;
4. the working directory, if it exists and is nonempty; an empty directory without Git or project markers provides no project identity;
5. unclassified, when the working directory is the home directory, a container folder or a root,
   or is not known yet (a sub-agent's thread read before its conversation's own file). Learning
   the working directory groups the conversation again.

An unreadable or missing working directory, or incomplete Git metadata, leaves the conversation in **pending project grouping**. The reserved id `?` identifies this list/filter group; project roots are absolute paths and cannot collide with it. It is never a project and does not count towards project totals. Session reads carry the recorded grouping issue; this remains derived from the archive and rebuilds with the index. A reliable resolved observation remains authoritative when a worktree disappears, and manual placements always win. Failed retries retain historical directory facts solely to apply existing merge/hide decisions to their original source, rather than to the projected merge target. A successful retry moves any decisions made on the former working-directory project to the confirmed root.

A temporary working directory is the exception. A directory in a folder the system keeps for temporary files (the folders `TMPDIR`, `TEMP` or `TMP` name, and `/tmp`, `/var/tmp` and `/var/folders` with their `/private` spellings outside the home directory) is where tools and agents run once and clean up after themselves; once it is gone or empty, no retry can confirm a project there. Such a conversation is placed from what its agent recorded instead: the project of the conversation it was forked from, or the project whose repository has the remote the agent recorded for it. An observation records the `origin` URL from the repository's Git config without any user or password in it, read as text and admitted at its target like the rest of the `.git` entries. A worktree completed from a sibling takes the sibling's remote with its Git facts. A confirmed repository observation recorded without a remote and not read from disk just then (confirmed before remotes were recorded, or recovered from another channel's history) is listed in `remote_pending` and read once more, only to add the remote to it: its identity, and so the user's decisions about it, never changes. So is one read from disk whose config was there but could not be read, as its remote is unknown rather than absent. The repository itself is read, not a working directory in it (a worktree's main repository, or the directory with the `.git` entry): one read answers for all its working directories, including when they are all gone, and a repository that is gone ends all of them at once. A worktree of a bare repository, or of one whose Git directory lies apart, has no such working tree; the config in that Git directory is read directly, on the same workers and under the same folder policy. The config is read as bytes, so a path in another encoding does not hide the origin. These reads run after grouping on what grouping left of the sync's wait, at most eight at a time and not while any read is blocked, so they can neither delay grouping nor fill the workers behind a stalled share; a remote learned this way places conversations in the same sync. A refused folder, the config's included, is not read or counted until it is allowed; a read the file system refuses or that is too slow, config included, is given up after three tries, and one that finds the directory or its Git metadata gone, empty or broken at once (a volume that is not mounted counts as gone). Excluding a directory drops its listing with the rest of what it purges. Remotes are compared by host and path, so SSH and HTTPS spellings match; the host ignores case and the path keeps it. A remote whose roots belong to more than one project, after the user's merges, places nothing. On Windows a temporary folder the environment names by its short 8.3 form also matches its long form. Without either, the conversation is unclassified rather than pending. A confirmed historical identity and manual placements still win, and a temporary directory that still exists is grouped like any other.

An empty working directory with no Git entry or project marker up to the stop folders is placed the same way wherever it is, not only in a temporary folder: the read answered, and what it found is no project, so waiting cannot confirm one. Tools also keep their own run folders in the home directory (a memory plugin, for one, leaves an empty folder for each background run), and pending would promise a grouping that never comes. The directory is still read on every sync, so one that comes to hold a project is grouped by it from then on.

Working directories are read on worker threads, at most eight reads at once and 32 threads in all, since a read blocked past the deadline leaves its place to other directories but keeps its thread; a sync or an edit waits for them at most one second in all, over every grouping pass it runs, so a disconnected share, a sleeping drive or a stopped WSL never holds the writer. A read that does not answer in time records the directory as unreadable for now, which keeps a resolved observation it had; the directory gets no second read while the first is blocked and is read again after ten minutes, and an answer that comes after a pass gave up on the read wakes the writer, whose next sync applies it. A directory not read yet records nothing: its conversations wait in pending grouping until its read answers.

A complete read of a linked worktree's metadata also completes archived facts about that exact same ancestor in sibling observations, including a sibling working directory that has disappeared. It cannot complete an unrelated path or a different kind of Git entry. Confirmed facts and an explicit former-root → confirmed-root migration intent commit together in `archive.db` (`pending_project_identity`). Grouping idempotently applies each outstanding intent in `settings.db`, then acknowledges it in the archive. A restart between these commits replays the intent. Historical observations alone never authorize moving current decisions, so a directory that later becomes an independent project keeps its own decisions.

Without the stop at the home directory every session outside a repository would land in one
"home" project: every Claude Code user has `~/.claude/`. Git data is read from `.git` files; `git`
is never run, because `git status` writes `.git/index` and repository config such as
`core.fsmonitor` runs commands. On macOS, reading in Desktop, Documents, Downloads and iCloud Drive
prompts the user, so working directories there are observed only once the user asks ([ADR-0011](0011-folders-macos-protects.md)).

### 8. One writer

Writing requires an OS file lock (`flock` on Unix, `LockFileEx` on Windows, via `File::try_lock`),
released automatically when the process exits; a lock file's mere existence never counts. The
desktop app holds the lock while it runs; then the CLI only reads. `catch sync` writes when the
desktop app is not running; a desktop app that starts while the CLI holds the lock waits and says
so. The MCP server only reads. Both sides check the schema on open and a program refuses a database
newer than it knows.

User edits and recorded chat turns are submitted to the background writer. It checks the recovery
fence before lending an `Edit` for the call. `Edit` exposes the permitted edit operations for that
call, while the engine keeps ownership of the writer and its sync and recovery operations.

A sync gives way to that work between files and between the index's per-file batches: when the app
is closing it stops there, and when edits are queued it stops there once it has written something,
so a stream of edits cannot hold an import in place. Each file's archive and index writes commit on
their own, so what was read stays. A pass that stopped skips what needs every file seen (the final
grouping and cleanup, finding documents, recording which agents were read in full). The engine keeps
the files it found and where it stopped, and the next sync, which runs after the edits, goes on from
there and does those steps, so however often a pass gives way its files are listed and checked once.
A change of the sources, an excluded or included directory, an explicit retry and a repaired index
start the pass over. The backup after a sync waits while the app closes or edits wait. Reading one file, the
steps after the last file and a backup that started still run to the end.

Migrations are named by timestamp, only appended, and must sort after every migration on the base
branch. Two PRs that add migrations can each pass against the same base. Before merging a PR that
adds a migration, update it to the latest base and wait for CI, or use a merge queue to run the check
against the latest base. The check also runs on `main`.

### 9. Search

The store owns full-text search: CJK text is indexed as overlapping character pairs so two-character
words match without word segmentation (PRD NFR-12); query preparation happens in the store too, so
the engine never builds tokenized query strings. FTS5 finds the highlights too, so they show exactly
what the search matched: the hits' prompts are prepared again into a temporary FTS5 table with the
same tokenizer, and the marks `highlight()` puts in the prepared text map back to the original.

`catch search` finds conversations, as measured by the retrieval evaluation (`fixtures/retrieval-eval`).
`message_fts`, prepared the same way, holds every main-thread message, the user's prompts and the
agent's replies; `message_fts` excludes sub-agent threads. `child_prompt_fts` indexes sub-agent
inputs for project-list search alongside the main-thread `prompt_fts`. Global prompt search,
My Prompts and retrieval baselines keep their main-thread corpus and relevance statistics.
Project-list and global prompt hits carry the original text and file/record identity so opening
a result can locate exactly that input. A history branch exposes its record prefix, derived
from its linked archive file. Project search verifies candidate files through the same archived
branch-origin rules as history, then counts and selects only reachable inputs. Its source carries
the verified branch identity, independently of projecting the main transcript or its history budget.
Project search holds one read snapshot of the archive, index and settings through association
checks and final input selection, so concurrent replacement cannot mix a branch's old identity
with newly indexed words. The existing per-database write commit boundaries still apply.
A message matches when it holds any word of the query. FTS5's bm25 orders the
messages, then the newest first, and each conversation is listed once, at its best message
(`Reader::find_conversations`). Since one shared word is enough, a question nothing answers still
lists conversations, so each says whether one of its messages holds every word of the query. The
migration that added `message_fts` fills it as a parser change would, by marking the files that
hold main-thread messages to be indexed again from the archive.

### 10. Watching

File watching only triggers `sync`; periodic polling runs from the start because Windows drops
`ReadDirectoryChangesW` events under load and macOS coalesces FSEvents. Debouncing lives in the
watcher (`catch-engine`, the only crate that uses `notify`).

Each adapter names the directories its agent writes sessions under (`SourceReader::watch_roots`),
watched recursively. A root that does not exist yet is watched through its nearest existing
ancestor, and the watch moves onto the root after the sync that its creation wakes. Reads and
metadata-only changes are not changes, so the sync's own reads never wake it again. A burst of
writes wakes the sync once it has been quiet for 0.5 s, and an agent that keeps writing is synced
at least every 2 s, inside FR-05's 5 seconds. The desktop app still polls every 30 s. A sync the
watcher starts changes nothing the app shows unless it imports more than one batch; then it shows
its progress like any import (ADR-0005 §1), so a list still filling is not taken for a list that
is complete.

A watch stays on the directory it was given, and Windows drops it without an event when that
directory goes, so a root's parent is watched too. When a root or an ancestor is removed or
renamed, or the platform reports lost events, every watch is installed again at the next sync, so
a root replaced at the same path is watched again.

When the system gives Catch no watcher, or a directory cannot be watched, polling finds those
changes alone and the app says why new content arrives late; each sync tries watching again, and
the notice goes once watching works.

### 11. Data directory and exclusions

Data lives in `~/Library/Application Support/Catch` on macOS and
`%LOCALAPPDATA%\ai.etoilee.catch` on Windows (not Roaming: the archive is hundreds of megabytes
and would follow domain profiles). Catch has one brand, the same in every market (NFR-18), so the
macOS directory keeps the product name rather than the bundle identifier (ADR-0002); the PRD's
section 6.1 is to be updated to match.

Windows uses the bundle identifier instead (amended 2026-11-25): the per-user installer puts
the program in `%LOCALAPPDATA%\<product name>`, and the archive must not sit among files an
installer replaces. `%LOCALAPPDATA%\<bundle identifier>` is the app's local data folder by Windows
and Tauri convention; the uninstaller removes it only when the user ticks "Delete app data", which
starts unticked, and an update never runs the old uninstaller. Changing the Windows identifier
selects a new directory. Catch does not move an archive, settings or exclusions from a different
identifier.

The macOS path belongs to stable and remains unchanged. Dev and nightly builds use
`Catch Dev` and `Catch Nightly` alongside it. Windows uses their bundle identifiers. Linux uses
`catch-dev`, `catch-nightly` and `catch`. The legacy `Catch Internal` profile retains its own paths
for read-only project identity recovery. It cannot be selected for a new build. The channel is compiled in through
`CATCH_RELEASE_CHANNEL`; an unset channel means dev for debug builds and stable for release builds.
The CLI follows the same rule, so a CLI and desktop built for the same channel share a writer lock.
`CATCH_DATA_DIR` remains an explicit override for tests or deliberately selected profiles. Catch does not copy
or migrate databases between channels. On macOS, reinstalling with the same product name can
reuse an existing profile even when the identifier changes.

A default channel profile may consult sibling channel archives read only to recover a pending
conversation's project identity. The same main source file and exact working directory must exist
in the donor archive; only complete recorded Git or project-marker evidence qualifies. All usable
historical evidence must agree on one project that already exists in the current profile. Current
manual placement, hiding, merging and exclusions take precedence. Only the confirmed observation
is retained in the current archive, so recovery survives removing the donor. Conversation bodies
and settings are never imported, donor databases are never migrated, and an explicit
`CATCH_DATA_DIR` or custom profile never consults sibling channels. Invalid or unavailable donors
provide no evidence. This narrowly scoped identity recovery does not combine channel profiles.

Each observation write also records its working directory in archive's
`pending_observation_grouping` in the same transaction. A complete grouping pass acknowledges it
only after the index assignments commit. Partial import batches do not acknowledge these marks.
This closes the restart boundary between restoring historical facts and updating project lists;
exclusion purges the mark together with the observation.

When the user excludes a directory (NFR-09), its content is deleted from the archive and the index
with `secure_delete` on. The list in `settings.db` is the authority and is reconciled with both
files at every sync, so a crash between the two deletions cannot leave excluded content behind.

A conversation belongs to an excluded directory when its working directory is that directory or
lies below it; a worktree elsewhere is excluded on its own. Paths are compared as the platform's
default file systems compare them, since an agent and the user can spell one directory
differently: repeated or trailing separators do not count, on Windows `\` separates as well as
`/` (on macOS it is an ordinary character in a name) and a `\\?\` prefix is ignored, on
Windows and macOS case does not matter either, and on macOS, whose APFS does not tell Unicode
normalization forms apart, names are compared in NFC. Its records, index rows and the
observation of its working directory are deleted; then the search index is merged, because
deleting from FTS5 only marks terms, and both write-ahead logs are checkpointed and truncated, so
no earlier copy of a page stays in them. The purge records this cleanup as pending in its own
transaction, each part beside what it waits for: the merge in the index, where the merge and
the removal of its record commit together, and the emptying of the logs in the archive. Every
sync finishes what is left (the search index is merged once, the logs are emptied once no reader
holds them), so neither a crash, a power loss nor a reader leaves deleted content behind, and a
sync with nothing pending does no such work. Its files stay in the archive with no records, marked
with the directory: their cursors keep following the agent's files, so later records are not
stored, and a file's path is all that remains. A conversation that starts there later is
refused before anything of it is archived: a sync reads the session id and working directory
from the first records of each batch before storing it. Records the archive took before their
conversation was known to be excluded, such as a batch that does not name its working directory,
are refused when they are indexed instead, so no list or search shows them, and the search index
is merged only when prompts of it had been indexed. The deleted conversations are remembered by
agent and session id, so a file the agent adds to one later, such as a sub-agent's thread that
carries no working directory, is refused as well. Including the directory again forgets the
marked files, so the next sync reads them anew.

### 12. Artifacts

The index records every file a write tool reported as created or modified; that is the "files
changed" count (FR-28). Which of them are artifacts is a rule in `catch-engine` over the path
(documents, web pages, sheets and images; not code, configuration, or what sits in hidden or test
directories inside the project, below home for unclassified conversations). A conversation in a
linked worktree is judged inside that worktree, which may itself sit under `tests/` or
`.claude/worktrees/`; the worktree is read from the observation of the conversation's working
directory (section 7). Whether a file still exists and which local files a web page uses are read from disk
when artifacts are listed, never stored: the index holds only what the archive can rebuild
(section 3), and the user's files change outside Catch. A file a page uses is listed under the
page; pages that only link to each other get one row, under their `index.html` or else the page
written first. Links are followed only to pages inside the directory the page was judged in, or
inside the page's own directory when an agent wrote it outside that one, and one listing reads at
most 500 pages and about 64 MiB; a page whose links lead further says so.

Script-produced PDF, DOCX, XLSX and PPTX documents are also discovered below a conversation's cwd,
using creation/modification times within its first and last main-record timestamps plus two seconds.
The archive keeps `(agent, session, cwd, path, observed file time)` in `discovered_document`; these
are filesystem observations, never synthetic write-tool events or changes to conversation counters.
Read models combine them with direct writes. The latest direct-writing session retains attribution
while its record window covers the observed file time (including the two-second margin); later script
regeneration after that window may replace it. Otherwise the newest evidence wins. Inferred ties
use the nearest current session end, then agent/session identity. Current record windows are derived
from the index, so continuing or rewritten sessions cannot retain stale ownership. Inferred files
carry `session_window` provenance, no inferred prompt and no created-by-agent flag. Exclusions purge
observations too, including excluded child output directories. Rebuilding the index needs no files
still on disk. A new index migration replays records to derive per-file record time boundaries.

Discovery shares one cwd scan among its sessions. It skips hidden/test directories, prunes dependency
directories only for discovery (direct writes keep their classifier), does not follow directory
symlinks or descend into another Unix volume, and stops at depth six and 10,000 entries per root.
On macOS it skips `~/Library` except the existing, explicitly governed iCloud Drive subtree. Protected-folder probes are lazy and run only in a worker that reaches them.

At most two roots have path queues or outstanding workers. A batch snapshots one bounded directory
at a time, consumes at least one queued path after successful admission even when admission is slow,
then checks its 50 ms target between paths and returns at most 256 observations. A
single directory enumeration or OS call may exceed that target; sync only waits on newly launched
workers within one 50 ms deadline and merely polls older ones. Paused queues contain paths, never
open directory handles. Current exclusion/cwd/window admission is checked before up to 512 results
are persisted together. Completed or capped roots yield to other roots. One blocked root leaves a
slot for another; two blocked roots exhaust the fixed capacity until one returns. No replacement
workers accumulate. Dropping an engine disconnects its workers, which own no database handles or
writer lock. Discovery remains best effort: files deleted before observation or beyond these bounds
cannot be recovered. Application-specific iCloud containers and user projects in
`~/Library/CloudStorage` are not scanned. File-provider reads can themselves prompt for permission
([Apple documentation](https://developer.apple.com/documentation/bundleresources/information-property-list/nsfileproviderdomainusagedescription));
an agent's cwd is not Catch's access grant. Supporting other providers requires an explicit access
flow beyond the existing four protected-folder choices; this increment does not add that flow.

### 13. Session names stored outside conversation files

An adapter may read a separate title index through `SourceReader::session_titles`. It returns the
latest usable name per conversation and read failures, independently of conversation discovery.
A multi-conversation title index is never a main or sidechain file. The adapter follows its source's
record order, without guessing whether a name was manual or automatic, and watches the title file
itself through `watch_files`, separately from the session directories used by source locations
and configuration-directory validation.

The engine reads this metadata once per foreground sync (scheduled archive-only passes defer external
name refresh per ADR-0017) and imports the names after each batch of conversation
files is indexed, before publishing partial-import results. The store admits only sessions
with an indexed, non-excluded main file and checks directory exclusions before saving each name.
`archive.db.source_session_title` keeps the last observed name per (agent, session id); absence from
a later snapshot does not erase an archived name. An authoritative external title takes precedence
over titles embedded in conversation records. The index derives `source_title` from that archive
row without changing message counts, timestamps or archived status. Sync reconciles committed names
even when no metadata is available, so a failure between archive and index writes is retried, and an
index rebuild needs no original title file. Directory exclusion purges these names with the rest
of the conversation. Adapters without an external title source return an empty result.

## Open items

- Tauri measured on real Macs and Windows PCs (memory after the window closes, window open times,
  input methods and previews on both WebViews) before the desktop shell is built on.
- `catch` as a command name in Windows PowerShell 5.1 (PowerShell 7.7 accepts it except right after
  `try {}`), before the CLI name is final.
- Whether input the user types while the agent is busy reaches the file as a `queued_command`
  attachment: look for `remove` operations in `queue-operation` records of a real corpus.
- A Windows code signing certificate (purchase).

### Explicit local cleanup

Only a confirmed request through the profile writer can clear conversations. Store the pause in
settings.collection_paused before erasing content. All sync paths and backup creation respect
the pause until explicit resume. Preserve source exclusions and configuration. Remove conversation
rows and their derived caches, chat-run history and prompt choices. Reclaim pages, then checkpoint.
A failed step reports an error and the operation can be retried, including after restart.
