# ADR-0018: The local Markdown conversation library

- Status: implemented, documented 2026-12-13
- Decisions: [generation and moves](../design/v1/decisions/markdown-library-prototype.md),
  [registration](../design/v1/decisions/markdown-library-registered-files.md),
  [names](../design/v1/decisions/markdown-readable-names.md)

## Ownership

Users can read their conversations outside Catch and annotate the files. The archive and
settings remain authoritative for recorded conversations and project decisions (ADR-0001).
The library is a local export. Changes to Markdown never update the archive or the index.

`catch-engine::markdown_library` owns the per-profile `markdown-library.json` manifest.
It records the chosen root, generation state, entries, pending move and cleanup work. The
manifest is authoritative for membership and the pause preference. The actual file is
authoritative for its current text, including annotations. A file name or a message marker
alone never registers a document.

The desktop initializes a missing manifest under the writer lock, creating a fresh
`Catch Sessions` directory inside the data directory, with a numbered suffix if occupied.
An existing manifest keeps its own root. A CLI sync maintains a configured library. The
scheduled macOS collector skips this work (ADR-0017). Browsing does not create a library.

## Reading guidance

An enabled export supplies a static `AGENTS.md` directly under the library root, including for
existing profiles. Until onboarding is complete or if the user declines export, the root stays empty.
The guide contains search and evidence guidance, with no conversation data. This file is
outside the registered project documents, browser, conversation counts and conversation cleanup.
The optional manifest field `guide` records the digest only when Catch creates the file. Publish
without replacement and preserve edits and existing files. When a move commits, create a fresh
guide in the new root even if a paused library had a user-supplied guide. Retire only an
unchanged guide Catch owned at the old root after publishing the replacement. A blocked
guide disables prompt copying and installation independently of conversation generation.
The optional manifest flag `guide_pending` preserves a failed publication for the next
normal sync even across restarts and paused moves. A declined export never requests a guide.
A guide-only publication notifies settings through the sync checkpoint. Managed Markdown
Skills follow the saved path even when its volume is offline. A missing suffix is allowed
only if the existing path is not redirected. Reject links at the guide as well and retry
after the obstruction clears even when generation is paused. Both the Skill and standalone
prompt ask the agent to check for redirection before reading. The desktop writer refreshes
them after acquiring the lock, after source changes and at the manifest commit of every
move, including recovery during sync. Guide retries use the writer's pending path until
publication succeeds. Edits affecting that path invalidate the cached state.
The optional Skill and copyable prompts use this profile's current root (ADR-0015 §6).
Before copying, settings recheck the selected project's name and registered directories.

## Publication

On a completed foreground sync the engine reconciles a stale library or changed inputs.
A new engine starts stale. A project rename, regrouping, exclusion, move or generation
toggle can invalidate the export. Read markers and project purpose alone do not. If a
sync yields after a partial write or fails, even a later sync with no changes must
reconcile the library. This avoids scanning every document on unrelated edits.

A full pass enumerates indexed conversations, including archived conversations and hidden
projects. An entry is keyed by agent and session. Its input fingerprint covers the render
version, parser version, source progress including applied receipts, project ID and name,
source title, first prompt and start time. Change the render version when rendering or
redaction semantics change. An unchanged fingerprint and a present file skip rendering.

The exporter writes redacted main-thread messages and preserves reply stages. Project
labels and titles are redacted too. It checks the existing content digest before replacing
a generated file. When both the file and generated text change, the edited copy stays on
disk and the new export gets an available name. The manifest tracks the new copy.
When only the file changes, it remains the registered copy. Reassigning a conversation
to another project or changing its title can change the registered path.

The writer checks for waiting edits and shutdown between conversations. It checkpoints the
manifest after the first rendered file and periodically during generation. A document and
the manifest are separate atomic publications. Before writing a temporary document, the writer
flushes a newline-terminated intent to the profile's `markdown-publications.jsonl`. It records
the root, temporary name, file identity and proposed manifest entry, never the body. The
writer holds a private hard link to the staged file until it saves the manifest, so a
deleted file's identity cannot be reused. On Unix it also syncs the journal directory
before publication, document directories before the manifest and the manifest directory
before removing the links. It flushes the document directories again before retiring
the journal. Windows uses file flushes without directory sync.
A torn final line cannot have published a file. Before another pass or move the writer
removes even incomplete private writes and recovers completed publications by matching
the link, file identity and digest. If the volume cannot create links or the link is
lost, an interrupted write can leave an unregistered copy. Keep it rather than risk
claiming an unrelated file. Recovery uses the same retirement rules as normal publication,
even when generation is paused.
Cleanup previews wait for recovery. No directory scan claims pre-existing orphans. Generation errors can be
retried independently of the archive.

## Visibility, moves and recovery

- Pausing persists across restart. It stops rendering and preserves reading. Membership
  cleanup still runs. After an exclusion removes a session from the index, reconciliation
  retires its entry. Cleanup removes a retired file only when its digest still matches.
  Exclusion cannot erase annotations or other copies outside Catch's control.
- The listing cache holds one parsed manifest and its bytes. A list may reuse it by
  file metadata and checks each document's presence. Reading a body or launching a file
  checks the current manifest bytes before reusing a parse and validates the registered
  path under the library root again. An edit from another application can appear on refresh.
- A move records its intent and per-file digests, stages and verifies registered files
  including annotations, then renames the staging directory. Recovery discards matching
  staged files if the stage remains. After publication it switches the manifest to the
  destination and queues only unchanged generated originals for cleanup. A sync service can
  replace the new copy at any time, so edited originals stay in place alongside unrelated files.
- Database backups cover the archive and settings (ADR-0008). They do not restore the
  manifest, export directory or annotations. Retain those separately to preserve edits
  and the selected location. A malformed manifest is a read failure. A missing one
  initializes a fresh library on desktop startup without claiming any prior directory.

## Verification

Engine tests cover pause, migration interruption, hand edits, exclusions, registration
and linked or missing files. The [scale job](../testing.md#sync-at-scale) measures listing,
a short document read and unchanged reconciliation separately from CLI import.

### Explicit cleanup

Count only registered regular files. Preview verifies their original digests, then the writer
rechecks the selection and retires registered files through the existing cleanup journal.
Edited or unrelated files stay on disk. Markdown-only cleanup pauses generation. Clearing all
conversation data pauses collection for this profile, retaining the generation preference.
