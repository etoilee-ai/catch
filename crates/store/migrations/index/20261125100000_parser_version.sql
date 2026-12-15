-- The parser version that built each agent's index rows. When an adapter raises it, the engine
-- resets that agent's file progress so the archive is parsed again (ADR-0001 §3). An agent without
-- a row was indexed by version 1, the version every adapter had when this table was added.
CREATE TABLE parser_version (
    agent TEXT PRIMARY KEY,
    version INTEGER NOT NULL
) WITHOUT ROWID;
