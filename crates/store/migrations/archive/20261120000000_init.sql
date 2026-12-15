-- What was read from agents' session files, reduced by each adapter's whitelist. Once an agent
-- deletes a file this is the only copy (ADR-0001 §3).

CREATE TABLE source_file (
    id INTEGER PRIMARY KEY,
    agent TEXT NOT NULL,
    path TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('main', 'sidechain')),
    -- Raised when the agent rewrote the file; only the current version's blocks are kept.
    version INTEGER NOT NULL,
    record_count INTEGER NOT NULL,
    cursor TEXT NOT NULL,
    strip_version INTEGER NOT NULL,
    UNIQUE (agent, path)
);

-- Consecutive records of one file version, newline separated. A sealed block is zstd
-- compressed; the open tail block (sealed = 0) is plain and grows until it is sealed.
CREATE TABLE block (
    file_id INTEGER NOT NULL,
    version INTEGER NOT NULL,
    first_seq INTEGER NOT NULL,
    record_count INTEGER NOT NULL,
    raw_bytes INTEGER NOT NULL,
    sealed INTEGER NOT NULL,
    data BLOB NOT NULL,
    PRIMARY KEY (file_id, version, first_seq)
) WITHOUT ROWID;

-- What was seen on disk for a working directory (ADR-0001 §7), as JSON of
-- catch_domain::Observation. Only 'resolved' rows are final.
CREATE TABLE observation (
    cwd TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('resolved', 'missing', 'permission_denied')),
    observed_at INTEGER NOT NULL,
    data TEXT NOT NULL
);
