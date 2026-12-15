# ADR-0012: Share synchronous read models below the engine and native chat

- Status: accepted, 2026-11-25

## Context

Recorded conversation history and entry details are used by browsing, by native chat when it
reopens a conversation, and by conversation-scoped file preview. The history reader currently
lives in `catch-engine`. The desktop builds closures to pass it into `catch-chat`, since the two
crates are peers and cannot depend on each other. History parsing itself needs the archived
records and the adapters, independent of which caller presents the result.

## Decision

Put shared synchronous read models in `catch-query`, in a layer above source, store and domain and
below `catch-engine` and `catch-chat`. This layer sits above the concrete adapters but may depend
only on `catch-domain`, `catch-source` and `catch-store`. Its first use cases are recorded history
and entry detail. They take `&catch_store::Reader`, a slice of `catch_source::SourceAdapter` and the
selected session or branch. The apps still obtain concrete adapters from the registry.
The query crate owns the projection and its typed results. The store owns SQLite and the typed
queries over its tables. Adapters own interpretation of their own source records.

The desktop keeps opening stored reads through `BackgroundWriter::read` so a read that discovers
damage can request recovery. The engine owns sync, edit admission, recovery and backup. Native chat
owns connection state, memory limits and the choice to use ACP replay when recorded history is
unavailable. The renderer continues to get the same history, detail and error semantics through
IPC. Neither core crate depends on the other.

File actions keep the authorization appropriate to their caller. Artifact preview requires an
artifact the app listed (ADR-0001 §12). Conversation previews prove the current session, directory
and authored reference before reading under the [file reference contract](../conversation-file-references.md).
A later preview extraction may reuse bounded reading without combining their permission checks,
decoding rules or result types. Reads in protected macOS folders continue to follow ADR-0011.

Artifact listings, search and project overviews share one projection boundary. The engine
supplies its protected-folder policy before these projections read paths. The query layer retains
artifact classification, cached titles, README purpose and the ordering and limits of the results.
The engine owns file-opening authorization, project grouping, and redacted Markdown context.

## Process-owned history cache

`catch-query::history::HistoryCache` is mutable process-lifetime state owned by the desktop and
shared with native chat. Browsing, connection baselines and file-reference proofs use that same
instance while continuing to obtain each read model through `BackgroundWriter::read`. A cache
never substitutes for the current database session, file list, exclusions or branch metadata.

Cache only original-source projections, merged within one file; rebuild the cross-file merge and
history metadata on every request. Keys include file identity/version, adapter, session and branch
scope. Raw size, modification time and the existing first/last 4 KiB fingerprints validate each
source, including compressed files without decompression. These sampled fingerprints detect
same-size/time changes at either boundary; they cannot prove that a middle-only rewrite preserving
both boundaries did not happen. Detail expansion still verifies the selected record checksum.

Each file has one read lock, including parsing and cache replacement. Different files can read
concurrently. A bounded LRU holds at most 128 MiB of retained projections (including merge keys)
and 4096 files/scopes; active readers may retain evicted values until their request finishes.
Cache admission counts inline row storage and owned string/vector/map capacities separately from
the logical history-response budget. Allocator bookkeeping and the bounded registry are not a
process RSS limit.
Archive fallbacks are never cached. Plain-file append resumes at the last complete record with
its preceding record as context; the final record's projection stays separate from the settled
prefix so a newly appended neighbor can replace it without retaining stale fields or images.
Compressed files are immutable snapshots and are fully reread when their raw identity changes.

A conditional desktop response hashes the freshly assembled history, including its database
metadata, and sends an unchanged marker when it matches the renderer's revision. Hashing streams
through the serializer without allocating JSON. The renderer keeps one prior response by reference
and returns that same object on an unchanged result; query keys and invalidation rules stay intact.
An old IPC completion cannot replace a newer request's baseline. The revision is only a transport
optimization: every refresh still checks the database scope and opens each current source.

## Verification and migration

1. Move history and detail with their fixture and branch coverage. Preserve recorded-history
   fallback, the limits of a history read, scoped file references and storage damage reporting.
2. Add `catch-query` to `layers.toml` with only its lower-layer dependencies. Check that its
   production code uses the read side of the store. Keep writer-backed fixture setup in tests.
3. Move other projections when their ownership and dependencies fit this boundary. Apply the same
   test at each normal caller and keep storage schema changes independent of the move.
