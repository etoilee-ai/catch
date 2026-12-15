-- What the user decided (ADR-0001 §3). Never rebuilt: nothing else holds it.

-- Directories whose conversations Catch does not keep (PRD NFR-09). This list is the authority:
-- what the archive and the index hold under these directories is deleted at every sync.
CREATE TABLE excluded_dir (
    path TEXT PRIMARY KEY,
    added_at INTEGER NOT NULL
);

-- What the user changed about a project (PRD FR-20), by the project's root directory.
CREATE TABLE project_edit (
    project_id TEXT PRIMARY KEY,
    name TEXT,
    color TEXT,
    purpose TEXT,
    hidden INTEGER NOT NULL DEFAULT 0
);

-- A project shown as part of another. A target never appears as a merged project itself.
CREATE TABLE project_merge (
    project_id TEXT PRIMARY KEY,
    into_id TEXT NOT NULL
);

-- Conversations the user put into a project by hand; this wins over grouping.
CREATE TABLE session_project (
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    PRIMARY KEY (agent, session_id)
);

-- Present from a change to merges or hand placements until every conversation was grouped again,
-- so a sync finishes a regrouping that a crash or an error interrupted.
CREATE TABLE pending_regroup (id INTEGER PRIMARY KEY CHECK (id = 1));
