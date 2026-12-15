# ADR-0015: The `catch` command ships inside the desktop app

- Status: proposed, 2026-12-03; amended 2026-12-07 for `--json`, 2026-12-08 for `catch messages` and 2026-12-15 for the Markdown Skill
- Evaluation: [retrieval tasks and scoring](../../fixtures/retrieval-eval/README.md)

## Context

`catch` (`apps/cli`) syncs, searches, prints a conversation's context and lists artifacts from the
same crates as the desktop app, but only someone who builds it from source has it. To let Claude Code, Codex and
terminal users search the archive through the CLI, the installer needs to provide the
command on every user's machine, reading the same data as their app. What constrains how it gets
there:

- **Channels.** The channel is compiled in (`CATCH_RELEASE_CHANNEL`) and chooses the data directory
  and writer lock (ADR-0001 §11). Stable, nightly and dev install side by side, each with
  its own data. A CLI built for another channel, or from source, reads another directory.
- **Schema.** Both programs check the schema on open and refuse a database newer than they know; a
  reader cannot upgrade an older one (ADR-0001 §8). A CLI newer than the app could migrate the
  database so the app refuses it; an older one fails until it is updated.
- **Installation.** macOS installs by dragging the app out of a DMG: nothing runs at install time.
  Windows installs per user with NSIS into `%LOCALAPPDATA%\<product name>`. The updater replaces
  the whole `.app` on macOS and runs the new installer on Windows (ADR-0010).
- **Signing.** macOS signs and notarizes; executables Tauri does not sign on its own, the bundled
  agents in `resources/agents/`, are signed by `scripts/sign-macos-release.sh` before
  `tauri build`. Windows executables are not Authenticode-signed until Catch has a certificate.
- **The name.** `catch` is a PowerShell keyword. PowerShell 7.7 runs it as a command except right
  after `try {}`; Windows PowerShell 5.1, the shell every Windows has, is untested (ADR-0001, open
  items).
- **Agent files.** Browsing and indexing never write an agent's files (AGENTS.md); a Skill is a
  file in the agent's configuration directory.

## Decision

### 1. The app carries its own CLI, built with it

The release job builds `catch-cli` for the same target, profile and channel as the app, and the
bundle carries it as a resource in a directory of its own, `bin/`
(`<App>.app/Contents/Resources/bin/` on macOS, `<install directory>\bin\` on Windows). Local
packages and `pnpm tauri dev` stage the CLI of their channel there, the way they stage the agents.

- **Same version, same updates.** The updater replaces the CLI with the app, so the two always know
  the same schema and the CLI reads the directory of its app's channel without configuration
  (`CATCH_DATA_DIR` still overrides it). `catch --version` prints the app's version and channel.
  There is no separately installed or updated CLI (Homebrew, `cargo install`, npm): it would be a
  second version to keep compatible with every app and, being newer, could upgrade a database the
  app then refuses.
- **A resource, not a Tauri sidecar.** Tauri puts a sidecar (`externalBin`) next to the main
  executable. On Windows that directory goes on `PATH` (§3), where it would also expose
  `catch-desktop.exe` and the uninstaller; `bin/` holds only the command. A resource is also staged
  and signed the way the bundled agents already are.
- **Signing.** On macOS the release signs the CLI with the Developer ID, hardened runtime and a
  timestamp before `tauri build`, like the agents, and notarization covers it with the app. On
  Windows it is unsigned like the rest of the installation until a certificate exists; updates are
  verified by the updater's signature (ADR-0010).

### 2. The command's name follows the channel

Stable's command is `catch`; the others are `catch-nightly` and `catch-dev`. The
file in `bin/` has that name (with `.exe` on Windows) and its help uses it. Channels keep separate
data, so one shared name would let whichever channel was linked last answer for the others; the
name says whose data a command reads.

Every name must run as typed in zsh, bash, cmd, Windows PowerShell 5.1 and PowerShell 7. The
hyphenated names do: PowerShell reads `catch-nightly` as one command name, as it reads
`ForEach-Object` beside the `foreach` keyword. `catch` is checked on Windows before the first
release that carries the CLI. If Windows PowerShell 5.1 does not run it, stable's command gets
another name on both platforms, so command names match across platforms.

### 3. PATH management (hidden in settings)

The hidden settings control puts the channel's command on `PATH` on both platforms,
shows whether it is there (missing, installed, or the name taken by something else) and removes
it. The engine does the work; Tauri commands only forward (AGENTS.md).

- **macOS:** a symbolic link named after the command in `/usr/local/bin`, pointing into the app
  bundle. That directory is on the default `PATH` of every macOS shell (`/etc/paths`); the app asks
  for an administrator only when the user cannot write there (it may not exist on Apple silicon).
  The link follows the app through updates, which replace the bundle in place. Moving the app
  breaks it, and settings then offer to repair it. `~/.local/bin` is not on macOS's default `PATH`,
  and a GUI app cannot see the user's shell configuration to know otherwise; editing shell profiles
  would write the user's dotfiles, in a different file per shell.
- **Windows:** the `bin\` directory is added to the user's `Path` (`HKCU\Environment`, no
  administrator) and the change is broadcast, so terminals and agents started afterwards find the
  command; ones already running must be restarted, which settings say. Removing deletes that entry,
  and so does the uninstaller, when Catch added it: before deleting the files, its hook runs the
  command's hidden `remove-from-path`, so the engine that added the entry removes it (NSIS strings
  are cut at 1024 characters, shorter than a `Path` can be). An update installs over the app and
  keeps the entry; the installer's choice to uninstall first, when installing by hand, removes it
  as an uninstall does.
- **Only what Catch added.** An existing `catch` that is not Catch's link is reported, not
  replaced. A link or `Path` entry the user made before that already leads to this channel's
  command counts as installed and stays theirs. Catch records each link or entry it adds (on
  Windows under the app's own key in the user's registry, where the uninstaller reads it), and
  removing it, like uninstalling, deletes only one it recorded. `Path` entries are added or
  removed whole; the others are kept exactly, and a `Path` that cannot be read whole is left
  unchanged with an error.

It is not done at install or first launch: it puts a command where every program finds it and lets
agents read the archive (Consequences), which the user should decide; on macOS it can need an
administrator, and there is no install step to ask in.

### 4. The CLI reads beside the app and writes only alone

The CLI reads through `Reader` while the app runs (ADR-0001 §8). `catch sync` writes only when no
app or other sync of its channel holds the writer lock. The CLI never asks the app to do anything,
and the app adds no way in for it: the loopback port that brings a running app forward on a second
launch (ADR-0002 §7) stays its only listener. Shipping the CLI does not change ADR-0009: it records
and sends nothing (`cargo xtask check`, cli-deps).

### 5. Output is a contract agents can rely on

- Results go to stdout; notices, warnings and errors to stderr, so stdout can be piped.
- Exit status 0 means the command found something or did what was asked, 1 that it found nothing,
  2 an error, whose message names the cause and the next step. A command that lists, `search`,
  `messages`, `file`, `artifacts` or `writes`, exits with 1 when its list is empty, even when it
  counts matches it left out.
- Output never holds what the app hides (archived conversations, hidden projects, excluded
  directories), and every search says what it did not search, so an agent that finds nothing
  does not conclude the user never discussed it. It counts the matches it left out because their
  conversation is archived or their project hidden: `catch search` counts conversations, as it
  lists them (`Reader::left_out_conversations`). Matches in excluded directories cannot be
  counted, since Catch deletes what those held and stores nothing new from them (ADR-0001 §11),
  so when the user has excluded any, the search says separately that they were not searched, and
  never reports their matches as zero.
- Every search also says, for each source, when a sync last read all of it, or that this is
  unknown. A sync that reads Claude Code's files but is refused Codex's moves only Claude Code's
  time, so Codex's older time, or none, tells an agent how far to trust an empty Codex result.
  The running app keeps these times in memory (`SyncRuns` in `catch-engine`), where the CLI
  cannot read them, so the writer that ran a sync, the app's or `catch sync`, stores them with
  what it read, in the archive (`complete_read`), and the CLI reads them through `Reader`, never
  by asking the app. The time is when the sync began listing files: it reads only the files it
  listed, so it holds nothing agents wrote while it ran. `search`, `file` and `writes` end with
  them, `sources` in JSON. The app's source settings and diagnostics show the stored time too
  (`SourceHealth::last_complete_sync`); only the rail's 「已同步」 keeps to the times of this run
  (`last_synced`), since a read before Catch started says nothing about the files since. That partial failure is the case `catch-engine`'s tests check
  (`a_sync_stores_when_it_last_read_every_file_of_each_agent`).
- Snippets are masked as `catch context` is (ADR-0004 §4).
- A snippet is cut from its message, and `catch context` carries only a conversation's latest
  turns with long replies cut, so an agent that answers from a hit needs the rest of its message.
  Each hit names its best message by number (`#N` in text, `message` in JSON): the conversation's
  main-thread prompts and replies, which the search covers, counted from 1 in the order they were
  recorded (`Reader::main_thread_messages`). `catch messages <agent> <session_id>` prints those
  messages whole, masked, and `--around N` only the turn holding message N with the turn before
  and after it, a turn being a prompt and the replies that follow it. Masking runs on the messages
  printed and the count is theirs. A session file the agent rewrites is indexed again from its new
  version, which can renumber the messages from it on, so a number is read soon after the search
  that gave it, as the hit itself is.
- Text stays the default, since the user reads the same command's output. `--json`, on every
  command, prints the same result as JSON instead. It was added before the retrieval evaluation, which
  now compares the two formats rather than deciding whether JSON exists. `catch file` nests
  conversations, writes and changes, which an agent should not have to parse out of text.
  - stdout holds one JSON object per run. It has the facts the text prints, and the counts the
    notices give of what the result leaves out: left-out conversations, excluded directories and
    masked secrets, so a program that reads only stdout cannot take part of a result for all of
    it. Notices and errors stay on stderr as text in both formats, and an error leaves stdout
    empty.
  - Keys are snake_case and always present, `null` when a value is unknown. Times are RFC 3339
    UTC with milliseconds. A conversation's project is its root directory, `null` when the
    conversation is in none, with `project_pending` telling whether grouping is still pending.
  - `catch resume` prints nothing in either format.
- The output, text and any structured format, is covered by a snapshot over fixtures, as
  `ui_contract` covers the UI's commands, and changes only on purpose.

Dev and nightly packages carry the CLI as soon as it is built into them, so the evaluation can
run on installed apps. The first stable release that carries it waits for these rules and for the retrieval evaluation’s
development-set baseline, which decides the interface (search over replies, filters, paging).

### 6. The optional Skill reads Markdown independently of CLI packaging

Every desktop channel offers a Skill for finding past decisions in the local Markdown library
(ADR-0018). It names the current library directory and points to AGENTS.md. It contains no
commands and requires no PATH changes. The CLI evaluation keeps its own template in
`scripts/retrieval-eval/cli-skill.md` for reproducible comparisons.

Installing it writes into an agent's configuration directory, which Catch otherwise only reads, so:

- only the user's explicit action for one agent, in the same settings, installs it;
- Catch writes only its own folder, named after the command, in the folder where that agent reads
  the user's skills. That folder is an adapter fact like its session folders (agent facts,
  `docs/ARCHITECTURE.md`), checked against the agent's documentation and its reviewed CLI with the
  [format drift review](../agent-format-drift.md). It lies in the configuration directory the
  user chose for the agent, so the Skill reaches the agent Catch reads. Installing creates the
  skills folder only inside an existing configuration directory, so it never sets up an agent the
  user has not run;
- the folder is Catch's only while it holds the marker file Catch writes into it and, besides
  that marker, exactly the entries the marker lists, each with the digest it records. The marker
  lists every other entry Catch wrote, not itself. Removing deletes that folder alone, and an
  update of the app or a library move refreshes only managed Markdown copies. The marker records
  Markdown consent on explicit install or update. Legacy markers leave the command-based Skill
  unchanged until the user elects to update after seeing that the export includes archived
  conversations and hidden projects. Skill writes and moves run through the same writer.
  Offline libraries still permit removal, but installation and prompt copying require a readable guide.
  A folder of that name without the marker, or
  with a listed entry edited or deleted or another entry added since, is reported in settings and
  left as it is, as §3 leaves another program's command.

### 7. Release checks

For channels that bundle the CLI, the release smoke tests run it on both platforms. `--version` prints the package's
version and channel, and a search over the smoke fixture lists the conversation the app imported.
On macOS `codesign --verify --strict` covers the CLI. On Windows the smoke test installs and
uninstalls with a `Path` longer than NSIS's default 1,024-character strings and checks it is kept
whole. Uninstalling must preserve any entry the user added for the channel's `bin\` directory.
The engine's `PATH` changes are unit-tested on macOS and Windows.

## Consequences

- The optional Skill helps an agent locate the library. An agent can send the contents it
  reads to its model. Installing the Skill does not alter the agent's permissions.
- Hiding the PATH control preserves existing links and command installations.
- Deleting the app on macOS leaves the link pointing at nothing; Catch has no uninstaller there to
  remove it.
- A Windows update cannot replace `catch.exe` while it runs, and the installer then asks to retry.

The private macOS archive helper ships independently of the stable public CLI gate above;
see [ADR-0017](0017-scheduled-macos-archiving.md). It is never installed on PATH.
