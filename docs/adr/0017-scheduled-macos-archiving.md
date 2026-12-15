# ADR-0017: Scheduled macOS archiving after the desktop exits

- Status: accepted scope, implementation awaiting macOS acceptance, 2026-12-09
- Scope: scheduled archiving on macOS.

On macOS 13 and later, Catch registers one user LaunchAgent per installed channel. It invokes the bundled private
`Contents/Resources/background/catch-background-sync` at login/load and every 21,600 seconds,
then exits. It has no window, tray, resident watcher, agent process or network client. An interval
is not a real-time guarantee while the computer is asleep or the user is logged out.
`AssociatedBundleIdentifiers` names the signed app. System Settings background-item denial is
never overridden with `launchctl enable`.

## Desired state and reconciliation

`background-archive.json` in the channel's data directory records the user's desired boolean and a
versioned `source_snapshot`: unchanged adapter-declared source directory strings plus the captured
absolute desktop cwd when available. Logical discovery paths remain identical to foreground archive
keys, including existing relative keys. Only restricted source IO joins a relative path to that base;
it never changes process cwd, canonicalizes links or collapses parent traversal. A relative effective
source without a usable base fails closed. Missing cwd prevents enabling unresolved relative defaults,
but explicit opt-out remains possible. No archive rows are migrated or merged by guessed aliases.
Only this resolution context is stored, never the rest of the environment. The helper overlays current
saved source choices on the baseline. Missing, legacy-only or unsupported snapshots fail closed until
the desktop reconstructs them while preserving opt-out. The old `sources` field is not written, so an
old helper stops rather than continuing with an absolute alias. Any snapshot change, including only
cwd, stops the current invocation. Toggles retain the current context.
The desktop leaves it off until explicitly enabled, serializes changes in the engine manager and atomically replaces the
file before changing launchd. This small lifecycle preference is independent of SQLite, like
runtime configuration: the user must be able to disable a helper while it owns `writer.lock`.
Only the desktop holding `app.lock` mutates it; an unclaimed startup cannot register or change it.
An explicit settings choice can rebuild malformed preferences from current source paths, while
unattended reads remain fail-closed. A failed source refresh retains the saved enabled state in
settings rather than claiming that a still-enabled job is off. The helper reads it and treats absence as disabled;
unreadable or malformed preferences fail closed. This file must be retained with the data directory
across upgrades; database backup/restore does not reset it.

Startup and explicit changes reconcile the desired state with the channel's plist and loaded job.
On normal quit after sync stops, the desktop may load a missing job once while holding the app lock.
This requires a saved opt-in, matching source snapshot and plist, a valid installation and explicit
system authorization. This check never changes preferences, replaces a plist or unloads a task.
It skips a busy manager. Failures at startup or quit use a local diagnostic code only.
Settings reads refresh preference, source snapshot consistency, registration and
`SMAppService::statusForLegacyURL` authorization without modifying them. Reopening settings or
regaining focus re-reads the status. Denial is checked before replacing an existing registration;
loaded alone does not mean eligible to run. Preference read errors propagate as read failures:
retry only re-reads, while separate explicit enable/disable actions can rebuild the preference.
An identical loaded registration is left alone. A changed bundle path unloads the prior job before
atomically replacing the plist and loading it. Disable saves false first, then unloads and removes
the plist; failures remain visible with a retry in General settings, without undoing the opt-out.
Development checkouts, macOS before 13, non-macOS builds, custom `CATCH_DATA_DIR` profiles and bundles missing the
helper offer no switch and register nothing. Mounted disk images and AppTranslocation bundles
fail registration with advice to move Catch to Applications and reopen it.

The executable stays in the app. An absolute path prevents new execution once the app is removed;
the helper checks the bundle, existing profile and desired state before and after taking the writer,
and between source files/index batches. SIGTERM/SIGINT/SIGHUP latch cancellation and clear active
crash breadcrumbs on a dedicated signal thread, even while the sync thread is reading. Previous
crash strikes remain; a forced kill before cleanup can still count as an abnormal exit.
Removal/disable can let the current transaction or backup
finish; the next boundary stops collection. There is no copied helper or alternate PATH lookup.

## Process and filesystem boundaries

The helper uses only `writer.lock`, never `app.lock`. A held writer is a normal successful skip.
A desktop opened during collection still claims `app.lock`, shows its window and uses the existing
`WaitingForWriter` retry path; a second desktop continues to forward to that window. Collection
uses the engine's sync/recovery/backup rules and leaves quarantined files quarantined.

Background mode archives and indexes session records but defers project observation/grouping,
Git remote discovery, separate external title-index refresh and document discovery/extraction until
the desktop opens. Names embedded in session records and previously archived external names remain
available, including after index rebuild. A new external-only name removed before the next
foreground sync cannot be recovered by this background collector. It never reads
foreground protected-folder consent or probes those folders. Existing grouping and user choices
remain untouched; the desktop groups new sessions on its next sync.

Each supported adapter opts into `SourceFiles` restricted reads. Every directory listing, metadata
read, first-record read, separate title index, compressed fallback and source open uses that policy.
It admits paths below the user's home, rejects protected/media folders, Library, Trash, outside-home
locations and symlinks in every component, and refuses crossing devices below home. Traversal and
opens use descriptor-relative `O_NOFOLLOW`; no preflight canonicalization authorizes a later read.
A shared revocation check gates each source open, including discovery and title reads; once
revoked it remains stopped for that invocation. Policy refusals are read failures and cannot
remove already archived content. Archive-only passes never advance the shared foreground
complete-read timestamp, even when the allowed sources were collected successfully.
The foreground's normal source access is unchanged.

This deliberately omits some custom source locations. Supporting cloud/network homes, benign
source links or additional protected locations requires a separate access design and real macOS
permission evidence; this implementation is not a claim about all future macOS TCC categories.

## Distribution and acceptance

The helper is a separate binary in `catch-cli`, built with the app's version and channel and staged
for every macOS channel independently of `shipsCli`. Stable's public CLI release gate stays intact.
macOS signing and installed-package smoke checks include the private helper. No command installation
or PATH modification is required. Windows scheduling/uninstall work is outside this PR.

Linux tests cover policy rejection, archive retention/freshness, lock composition and reconciliation.
Signed installed macOS acceptance remains required: fresh-user background-item notification, TCC
attribution, foreground grant followed by background execution, login/interval collection, disable,
System Settings denial, moves/upgrades/removal and profile isolation. Do not call this
accepted on a real Mac or released without those results; see `docs/background-archive-acceptance.md`.
