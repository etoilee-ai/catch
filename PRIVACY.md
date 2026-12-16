# Privacy and local data

[简体中文](PRIVACY.zh-CN.md) · [Back to Catch](README.md)

Catch reads local Claude Code and Codex sessions. Browsing and indexing run on your computer. You can use them without a Catch account. The [sample preview](CONTRIBUTING.md#try-the-sample) uses an isolated home if you'd like to explore before importing anything.

## What is on disk?

| Data | What to expect |
| --- | --- |
| Session archive | A reduced record of conversations, project paths, times and evidence of file changes. It can retain content after the agent removes the original. Some tool output and large payloads are omitted. |
| Search index | Searchable text and metadata, including a local cache of readable document text. A file reference or a cache entry is no substitute for a backup of the file. |
| Markdown library | Ordinary readable files generated after entering Catch unless disabled under Manage data at first launch. Other applications, agents and sync services with access to the folder can read or copy them. |
| Recovery and settings | Preferences, local backups and recovery files may remain on disk. [Runtime logs](docs/RUNTIME-LOGGING.md) record event codes. |

The default stable data directory is `~/Library/Application Support/Catch` on macOS and `%LOCALAPPDATA%\ai.etoilee.catch` on Windows. Other channels use [separate directories](docs/adr/0001-core-architecture-and-storage.md). Treat the entire directory as private. The library can be moved outside it.

When a conversation’s project is unclear, Catch can read project information from another local Catch channel’s archive. The source file and working directory must match. It does not import conversation text or settings. A custom data directory disables this lookup.

## Control collection and retention

- **Settings → My data** measures the archive, index, registered Markdown copies and backups. Clear unedited Markdown copies to pause updates, or clear conversations and stop collection across the app, CLI sync and scheduled task until you resume it. Original files, edited notes and settings remain. Copies synced to other devices depend on your sync provider. Excluding a directory also removes backups for all projects and saved damaged copies.
- **Settings → Sources and projects** shows where Catch looks. Hiding a project or archiving a conversation keeps its data. Excluding a directory removes matching conversations from Catch and prevents further collection for that directory. Read the confirmation before proceeding. Your agent's original files remain in place.
- **Settings → Reuse conversations** shows where the Markdown files live. Turn off automatic updates to pause generation. Existing files remain readable. Pausing Markdown does not stop session indexing.
- **Settings → General** controls background archiving on supported macOS installations. On macOS 13 or later, you can opt in to a local task at login and roughly every six hours, including while the window is closed. Turn it off to stop scheduled collection. [Background behavior](docs/adr/0017-scheduled-macos-archiving.md)
- Before uninstalling, remove any optional Skill from Settings, check any PATH integration you previously enabled, disable background collection and check the library location. Keep copies of anything you want to retain. Ordinary uninstall can leave data behind. On Windows, selecting **Delete app data** can remove a library inside the data directory. Review moved libraries, modified files, backups and external sync copies separately. [Uninstall details](docs/release.md)

## When can data leave the computer?

**Chat and agent access.** The Markdown library includes archived conversations and hidden projects. Updating a legacy Skill to use this library is optional. Sending a prompt or a reviewed handoff uses your selected agent's login, permissions and billing. An agent can share what it reads with its provider, including old conversation text available via the optional Skill, CLI or Markdown files. Check its permissions before granting access. Automated masking cannot guarantee that free text is safe to share.

**Downloads and updates.** Checking for and downloading releases, installing or updating an agent CLI, and the first development build can contact distribution services. They receive ordinary network request information such as an IP address.

**Diagnostics and statistics.** In builds with a reporting destination, error diagnostics and usage statistics both default **off**. Enable each separately under **Settings → General**. Turning either off deletes its unsent records. This does not recall reports already delivered. Launching with `CATCH_TELEMETRY=0` disables both. Development builds and the Catch CLI do not upload telemetry.

Reports use fixed event codes, categories and counts, with version, platform and language information. Errors use an installation identifier and usage events use a separate random identifier. Reports exclude conversations, prompts, file names, paths, project names and search terms.

If you enable either option, Catch sends those reports directly over HTTPS to PostHog in the United States (`us.i.posthog.com`). PostHog sees your IP address during the connection. We configure the Catch project to discard the address before storing events and to skip location lookup. See the [event catalog](docs/TELEMETRY.md) and [data flow](docs/adr/0009-anonymous-diagnostics-and-usage-statistics.md) for fields, identifiers and IP handling.

If you think private content has been exposed, follow [SECURITY.md](SECURITY.md). Keep transcripts and databases out of public reports.
