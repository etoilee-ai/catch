-- Derived from the archive; deleting this file and syncing rebuilds it (ADR-0001 §3).

-- How far each archived file has been indexed. A different version means start over.
CREATE TABLE file_progress (
    file_id INTEGER PRIMARY KEY,
    version INTEGER NOT NULL,
    next_seq INTEGER NOT NULL,
    session_id TEXT
);

CREATE TABLE session (
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    cwd TEXT,
    git_branch TEXT,
    agent_version TEXT,
    -- NULL until grouped; '' for unclassified sessions.
    project_id TEXT,
    first_prompt TEXT,
    last_message TEXT,
    last_sender TEXT,
    turn_count INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER,
    updated_at INTEGER,
    PRIMARY KEY (agent, session_id)
);
CREATE INDEX session_by_project ON session (project_id, updated_at);

CREATE TABLE message (
    id INTEGER PRIMARY KEY,
    file_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    sidechain INTEGER NOT NULL,
    sender TEXT NOT NULL CHECK (sender IN ('user', 'agent')),
    at INTEGER,
    text TEXT NOT NULL
);
CREATE INDEX message_by_session ON message (agent, session_id, sidechain, file_id, seq);
CREATE INDEX message_by_file ON message (file_id);

CREATE TABLE tool_call (
    file_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    sidechain INTEGER NOT NULL,
    at INTEGER,
    name TEXT NOT NULL,
    target TEXT,
    writes TEXT
);
CREATE INDEX tool_call_by_file ON tool_call (file_id);

CREATE TABLE file_write (
    file_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    at INTEGER,
    path TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('created', 'modified'))
);
CREATE INDEX file_write_by_file ON file_write (file_id);

-- Record types an adapter did not know, for source health (PRD FR-08).
CREATE TABLE unknown_record (
    file_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    record_type TEXT NOT NULL
);
CREATE INDEX unknown_record_by_file ON unknown_record (file_id);

-- The user's prompts, CJK text as overlapping pairs and as single characters (see fts.rs). Row
-- ids are message ids.
CREATE VIRTUAL TABLE prompt_fts USING fts5 (
    pairs,
    chars,
    content = '',
    contentless_delete = 1,
    tokenize = 'unicode61 remove_diacritics 2'
);
