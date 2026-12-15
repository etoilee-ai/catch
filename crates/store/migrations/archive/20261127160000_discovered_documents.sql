-- Files observed on disk, not claims that a write tool produced them. Keep the evidence when
-- the file disappears; current existence is a read-model concern.
CREATE TABLE discovered_document (
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    cwd TEXT NOT NULL,
    path TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (agent, session_id, path)
);
CREATE INDEX discovered_document_by_path ON discovered_document(path, at DESC);
