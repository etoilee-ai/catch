# ADR-0008: Backups of the authoritative databases

- Status: accepted for implementation, 2026-11-24
- Related decision: ADR-0001 §3 and §8

## Why

`archive.db` holds what agents wrote, including what they have since deleted: Claude Code removes
sessions older than 30 days by default (ADR-0001), so for older history the archive is the only
copy. `settings.db` holds what the user decided. ADR-0001 and the recovery that rebuilds a damaged
`index.db` can repair the index from the archive, but nothing repairs the archive or the settings:
damage to either stops sync for good. Catch keeps its own copies so the user can get back to work.

## Rule

- After a sync that succeeded, the writer copies `archive.db` and `settings.db` into
  `backups/<millis>/` inside the data directory when the newest backup is a day old or more. The
  index is not copied: it is rebuilt from the archive.
- A copy is written with `VACUUM … INTO` into `backups/.partial-<millis>/`, checked with
  `PRAGMA quick_check`, and renamed into place only when both databases pass. A partial directory
  is never a backup and is removed before the next one. `VACUUM INTO` reads one consistent snapshot
  and fails on a page SQLite cannot read, so physical damage is not copied into a backup; a copy
  that fails its own check is a failed backup, not damage to the live database.
- `VACUUM INTO` does copy an archive block Catch cannot decode as it is, and no sync reads the
  blocks of conversations already indexed, so such a block stays in every later backup until the
  archive is repaired. The backup is still written, so every other conversation keeps a current
  one, but it is marked (`unreadable-blocks`) and the runtime log records
  `store.backup_unreadable_block`.
- The newest two backups are kept, and so is the newest backup without the mark, whatever its age:
  it may hold the only readable copy of that block. The damage surfaces when that conversation is
  read, and the repair copies the block back from that backup.
- Before copying, the writer reads the free space of the data directory's volume. A copy takes at
  most each database with its write-ahead log; when the volume has less than that plus a margin of
  a tenth of it, and 1 GiB at the least, the backup is skipped: a full volume would also stop the
  agents writing their own session files. A skipped backup copies and removes nothing, records
  `store.backup_skipped` (cause `low_disk_space`) and waits an hour before the next try.
- A backup that fails, for example on a full disk, does not fail the sync; it records
  `store.backup_failed` with its cause in the runtime log and waits an hour before the next try. A
  fenced (damaged) store is never backed up.
- The diagnostics text shows when the newest backup was written and, while none was written since,
  when the last one due failed or was skipped and why, as a label (ADR-0005 §2).
- A backup dated in the future, which a clock set back leaves, is removed before the next one, so
  it neither blocks new backups nor outlives them.
- Changing the exclusion list (excluding or including a directory) first removes every backup: a
  backup could restore an exclusion list the user changed, and after an exclusion it would keep the
  excluded content, which NFR-09 deletes with `secure_delete`. Removal comes before the change, so
  a crash between them leaves no backup rather than a stale one; the next sync writes a new one.
- Excluding a directory also removes the damaged databases a restore kept in `damaged/`: they hold
  the excluded conversations and cannot be purged, since they are damaged. They may hold other
  projects' conversations too, so when any are kept the exclusion's confirmation says they will be
  deleted before the user proceeds. Including a directory deletes no conversation and keeps them.
  A copy that cannot be removed fails the change. Removed copies are ordinary file deletions.

## Recovering

When the archive or settings is damaged, the sync stops as before (the engine fences the store).
The failure the UI shows then offers a recovery, worked out before it is offered, and says what it
will do: repair the archive in place, or go back to a backup of a given time, and which
conversations it drops. The recovery keeps to what the user was shown; when that is no longer what
it would do, it changes nothing and the user is asked again. Recovering happens only when the user
chooses it, on the sync thread after it dropped the writer, under the writer lock:

1. A database goes back to a backup when it is missing or SQLite cannot read it (`quick_check`),
   and so does the database whose damage stopped the writer even when those checks pass, unless it
   is the archive and blocks that cannot be decoded explain the damage. Settings has no blocks, so
   reported settings always go back. An archive whose damage is such blocks is repaired in place
   (step 4) and keeps everything newer than any backup.
2. Going back uses the newest backup whose two databases pass `quick_check` and are not newer than
   this program's schema; failing that, there is nothing to recover and the failure says so. That
   backup may hold unreadable blocks itself; they are repaired after it is in place.
3. The files go back in an order that a crash at any point can repeat: copy each replacement beside
   its target (`<file>.restoring`, synced); move the backups newer than the one used into
   `damaged/<millis>/backups/`, since they failed their check and belong to the history the
   recovery abandons, in which file ids come to name other files; delete the index and its logs; move each damaged
   database, then its `-wal`, `-shm` and `-journal`, into `damaged/<millis>/`; rename the copy into
   place; sync the directory. The index goes before the damaged files, so it never meets the
   restored archive. The database moves before its logs, so neither a stale log can be replayed
   into the copy nor a database left without its log pass a later check.
4. Each block of the archive (the live one, or the copy just restored) that cannot be decoded is
   replaced by the copy in the newest backup that holds a block with the same `(file_id, version,
   first_seq)` and the same record count, readable as that many records, in what the backup shows
   to be the same file: the same agent, and either the same path or, for a file the agent moved
   since, another block of that version both hold byte for byte. A file id can name another file
   in a backup written before an earlier recovery went back further. A sealed block never
   changes and the open tail block only grows under the same key, so the same key and count mean
   the same records. A block that no backup holds readable takes its file version with it, the
   unit the archive replaces or deletes (ADR-0001): its blocks are deleted, its version raised, its
   record count set to zero and its cursor reset to nothing read, so the next sync reads the agent's
   file again from its start while the agent keeps it, and the index forgets the old version when
   it sees the new one. The offer names those conversations before the user agrees. Replacements
   and drops are one transaction, so a crash leaves the archive as it was; a crash between steps 3
   and 4 leaves the restored copy with its unreadable blocks, which the next writer meets, and the
   user is offered their repair.
5. Nothing a recovery replaces or sets aside is deleted; the damaged files stay in `damaged/` for the user until
   the user next excludes a directory, whose confirmation says so (see above).

The sync thread then opens the writer again. Damage that readers reported before the recovery,
such as the page reading the damaged conversation while the offer waited, is discarded with it: it
describes data the recovery replaced or repaired, and would otherwise stop the new writer at once.
After going back to a backup it rebuilds the index
from the archive; records archived after the backup are read again from the agents' files while
those still exist, and what an agent deleted since the backup is lost, which the offer says. A
repair in place also rebuilds the index before restored blocks are used, so current archive
redaction runs again ([ADR-0014](0014-transcript-compatibility.md)). The exclusion list in `settings.db` remains the authority: the
first sync after a recovery purges excluded directories again.
