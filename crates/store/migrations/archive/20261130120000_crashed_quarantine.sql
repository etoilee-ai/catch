-- A file version Catch ended on twice while reading it is isolated as `crashed`. SQLite cannot
-- change a CHECK constraint in place, so the table is made again with the rows it held.
CREATE TABLE source_quarantine_crashed (
    agent TEXT NOT NULL,
    path TEXT NOT NULL,
    stage TEXT NOT NULL CHECK (stage IN ('source', 'archive')),
    generation TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (
        reason IN ('reader_panic', 'parser_panic', 'invalid_data', 'unexpected_eof', 'crashed')
    ),
    PRIMARY KEY (agent, path, stage)
) WITHOUT ROWID;
INSERT INTO source_quarantine_crashed SELECT agent, path, stage, generation, reason FROM source_quarantine;
DROP TABLE source_quarantine;
ALTER TABLE source_quarantine_crashed RENAME TO source_quarantine;

-- The version of a document whose text extraction Catch ended on twice. It is not extracted
-- again until the file changes or the user retries; the version is the document body's.
CREATE TABLE document_quarantine (
    path TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    modified_secs INTEGER NOT NULL,
    modified_nanos INTEGER NOT NULL,
    index_version INTEGER NOT NULL
) WITHOUT ROWID;
