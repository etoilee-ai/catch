# ADR-0005: Import order and source health

- Status: accepted, 2026-11-20
- Requirements: PRD FR-04 (usable while importing), FR-07 and FR-08 (source health, diagnostics)

## Context

A first sync reads every session file an agent kept, which can take minutes. Until it finished,
nothing was indexed, so the app had nothing to show. When a source cannot be read, or an agent
writes record types Catch does not know, the user needs to see it and be able to report it
without sending what they said to anyone.

## Decisions

### 1. Newest files first, in batches

Discovery reports each file's modification time, and a sync reads files newest first. Once it has
archived 2,000 records and files remain, it indexes what it read, deletes what ran in excluded
directories (ADR-0001 §11), groups the rest, then reports progress (files done of files found) before reading on. The desktop app shows that as an
`importing` state and reloads its lists, so recent conversations appear first. While it imports, an empty
list means "not read yet", not "nothing there". A sync with less to read, such as every
sync after the first, is one batch and reports no progress.

### 2. Source health and diagnostics

For each agent built in, health shows:

- the files and conversations archived;
- the agent versions that wrote them;
- record types its adapter does not know, with counts (the archive keeps those records, so a
  later Catch can read them);
- what the latest sync could not read, and why;
- when a sync last read all of that agent's files.

The last two come from the syncs since the app started and are not stored.

The diagnostics text is built in `catch-engine` from the same health, with Catch's version and
platform. The preview and clipboard contain the same report.
Include only built-in agent names and IDs, platform and app version, times, counts and
fixed error labels. Paths and system details stay in the local source list. Never include
transcript-supplied versions or record type strings, even for an unreadable store.
