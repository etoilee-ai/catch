# ADR-0016: Line fingerprints of agent writes

- Status: accepted for implementation, 2026-12-07, without measurement (see "Why it is decided
  without measuring")
- Amends: ADR-0001 §4 (what the archive keeps) and the
  [archive contract](../transcript-archive-contract.md)

## Context

`catch file --diff` shows the change a write made, and `catch file --lines` finds the writes that
added selected lines. Both read the change from the agent's session file, because the archive keeps
no file contents (ADR-0001 §4). Claude Code deletes sessions older than 30 days by default
(`cleanupPeriodDays`). After that, `catch file` still lists the write, with its time, its
conversation and the user's words before it, but nothing can tell what it changed or whether it
added the lines in question. That loss is permanent. It hits a common use case: asking months
later why some code is there.

The archive already keeps part of some writes' changes:

| Write | What the archive keeps of the change |
|---|---|
| Claude Code Edit, MultiEdit, or Write over an existing file | Each hunk's ranges (the numbers of `structuredPatch`). For every line of the hunk, the default string marker: its byte length and an unsalted xxh3 of the line with its `+`, `-` or space prefix |
| Claude Code Write that creates a file | One marker for the whole content |
| Codex patch | Which files it adds, updates, deletes or moves. One marker for each diff or file content |

So Claude's edits already keep exact per-line evidence. Created files and every Codex write keep
none. No write keeps evidence that survives a whitespace change, such as a formatter's run after
the write.

`catch writes` counts the archived writes whose session file is gone or cannot be opened, by agent
and month. On a machine that has run Catch for longer than its agents keep their sessions, the
counts show how much history has already lost its changes.

## Decision

### 1. What a write keeps

The adapter reduces each record that holds a write's change: the records `catch file --diff` reads
through each adapter's `file_patches`. When it does, it adds a fingerprint of the change beside the
markers. For each path the record wrote, the fingerprint holds:

- each hunk's ranges: the old start and line count, and the new start and line count;
- how many lines each hunk added and how many it removed. The ranges count kept lines too, so
  they do not give these;
- each line of the hunk's new side, kept or added, in order, with:
  - whether the hunk added it;
  - the xxh3-64 of the line without its line ending and without any whitespace. This is the form
    `--lines` compares when it ignores whitespace. A blank line keeps its place without a hash.

The kept lines are there so that `--lines` can align a selection as it does on a change it reads
(§5). Without them, a line the write kept could be taken for an identical one it added further on.

It holds nothing else: no removed line, no hash of the exact text, no length. It has no cap, so a
fingerprint always holds every line of the change and a match is never partial. The lines it
hashes are those of the change itself, and the archive already keeps a larger marker for each line
of Claude's patches.

The fingerprint is a member that Catch owns in the reduced record (`$fingerprint`), like the
markers. It therefore goes wherever the record goes: into blocks, file replacement, exclusion and
backups (ADR-0001 §5 and §11, ADR-0008). It needs no table or lifecycle of its own. The index
stores none of it. Queries read the fingerprint from the write's archived record, whose place
`file_write` already holds, so no parser version changes.

### 2. Files that usually hold secrets keep none

The following files keep no fingerprint:

- `.env`, or a name starting with `.env.`;
- `.npmrc`, `.pypirc`, `.netrc` or `credentials`;
- an SSH private key: `id_rsa`, `id_ecdsa`, `id_ed25519` or `id_dsa`;
- a name ending in `.pem`, `.key`, `.p12`, `.pfx`, `.jks` or `.keystore`.

Names are compared without regard to case, and the list lives in `catch-domain` beside the
fingerprint. These files are mostly short assignments, and a hash does not stop someone from
guessing the values, so Catch adds no hash of their lines.

The markers the archive already keeps of such a file stay as they are. Folding only the per-line
markers of Claude's `structuredPatch` into one marker for each hunk was rejected.
The same record keeps a marker of the edit's `oldString` and `newString`, the
assistant's tool call keeps one of its `new_string` or `content`, and for a one-line edit each is a
hash of that line alone. Reading such a file or a command that writes it can leave its text in the
archive too. Keeping secrets out of the archive's markers is a decision for the whole archive, not
for fingerprints.

### 3. Unsalted, like every other marker

The hash is the unsalted xxh3 the archive contract already uses, and the contract's caveat applies:
it is evidence that two lines are equal, not encryption. A short or common line can be recovered by
guessing. A key for each installation was considered and rejected:

- The archive already keeps an unsalted hash of every line of Claude's edits. A key on the new
  hashes would leave most of the same lines as easy to guess as they are now.
- A key kept in the data directory protects nothing from someone who can read that directory, and
  that person can already read the conversations word for word.
- A key in the macOS Keychain or under Windows DPAPI would protect copies of the directory. It
  needs code for each platform, and losing the key loses every fingerprint.

### 4. Versions and existing archives

Both adapters raise `STRIP_VERSION` and make it their refresh threshold, as the structure refresh
did (archive contract, "Versions and existing archives"). Every main and sidechain source still on
disk is read again from the start once. That gives fingerprints to the writes of Claude Code's last
30 days and of every Codex session still on disk. The cost is one full read of every session file
on disk, as the structure refresh took.

A source that is gone keeps its archive as it is. Writes recorded only there get no fingerprint.
The exception is Claude's edits, whose per-line markers already serve as fingerprints of the exact
text.

### 5. What Catch shows with them

- `catch file --lines` also matches the selection against the fingerprints of writes whose change
  cannot be read from their session file: it is gone, cannot be opened or has changed. It aligns
  the selection with each hunk's kept and added lines as it does on a change it can read, so it
  attributes the same lines to the same writes. The one difference is that it cannot tell a line
  added exactly as it is now from one that differs only in whitespace. Such a write is listed as
  having added the lines "by fingerprint", with no hunk to show.
- Claude's edits archived before this version match on their per-line markers instead: exactly,
  kept lines included.
- `catch file --diff` shows such a write's ranges and counts, for example "lines 80–95: 12 added,
  3 removed".

### 6. Cost

Each line of a hunk's new side costs 8 bytes of hash, which compression cannot shrink, and each
hunk a few bytes more. The new side holds the lines a write added and a few kept lines around
them. `catch writes` gives the number of writes on each machine. The implementing pull request
measures the bytes on a real archive and states them.

## Why it is decided without measuring

The first `catch writes` counts cover two weeks of one machine, less than Claude Code keeps
sessions, so they cannot show a deletion yet. The record is decided on what is already known:

- Claude Code deletes sessions after 30 days unless its user changes `cleanupPeriodDays`. Measuring
  would only tell how many users changed it.
- For a user who did not, a Claude Code write keeps after 30 days nothing that tells which lines it
  added, unless it edited a file and the lines are unchanged since. A created file comes with all
  its lines in one write, while an edit changes a few, so counted by lines, created files can hold
  much of what Claude Code wrote.
- For a user who did, the fingerprints go unused and cost what §6 counts.
- The two mistakes are not alike. Fingerprints stored and never needed cost bytes, one read of
  every session file and the code that matches them, and a later version can drop them.
  Fingerprints not stored and then needed are lost with every session deleted meanwhile, for good.

`catch writes` keeps counting on more machines and over longer periods. With the bytes the
implementation measures, its counts show whether the cost stays in proportion to the loss it
prevents.

## Alternatives

- **Keep each change's text.** It answers every question, but it puts the user's code into the
  archive and its backups, where it cannot be taken back (ADR-0001 §4). Rejected.
- **Hash whole hunks.** Smaller, but a selection inside a hunk matches nothing.
- **Hash only the added lines.** Smaller, but `--lines` could then attribute lines differently than
  on a change it reads: a line the write kept could be taken for an identical one it added.
- **Also hash the exact text,** to tell exact matches from ones that differ only in whitespace. It
  doubles the cost for a distinction that matters little once the change itself is gone.
- **Rely on Git (`git blame`).** It covers committed code only, and it names a commit rather than a
  conversation. It stays an optional complement.
- **Use only Claude's existing markers.** They cover Claude's edits only, and only lines whose text
  is unchanged.
- **Fingerprint only what the archive lacks,** Claude's created files and Codex's patches. It
  needs a rule for each agent where one serves both, and Claude's edits would still match only
  lines whose text is unchanged.

## Consequences

- From this version, a write keeps what `--lines` needs after the agent deletes its session file.
  Showing the change itself still needs the session file.
- History deleted before the upgrade keeps no fingerprint, except Claude's edits. Each day before
  this ships loses another day of changes.
- Only storing fingerprints is bound in time, so it ships first, with `--lines` reading them.
  Matching Claude's existing per-line markers and the ranges in `--diff` follow.
- The archive grows by the cost above. Fingerprints in an excluded directory are deleted with their
  records.
- When this is implemented, ADR-0001 §4's "Kept" list and the archive contract gain the
  fingerprint and the secret-file rule.
