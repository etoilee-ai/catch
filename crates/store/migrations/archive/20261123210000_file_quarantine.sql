-- Processing failures are observations about a source version, independent of the index.
-- Reasons are fixed codes, never panic payloads or record contents. One row per file/stage.
CREATE TABLE source_quarantine (
    agent TEXT NOT NULL,
    path TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('source', 'archive')),
    generation TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('reader_panic', 'parser_panic', 'invalid_data', 'unexpected_eof')),
    PRIMARY KEY (agent, path, stage)
) WITHOUT ROWID;
