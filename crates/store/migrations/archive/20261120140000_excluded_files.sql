-- A file whose conversation ran in an excluded directory (ADR-0001 §11): its records were
-- deleted and later ones are not stored, while its cursor keeps following the file. Holds the
-- excluded directory, so including it again lets the file be read anew.
ALTER TABLE source_file ADD COLUMN excluded_by TEXT;

-- A conversation deleted because it ran in an excluded directory, kept by identity only: a file
-- the agent adds to it later, such as a sub-agent's thread, has no working directory of its own
-- and is recognised by its conversation instead.
CREATE TABLE excluded_session (
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    excluded_by TEXT NOT NULL,
    PRIMARY KEY (agent, session_id)
);

-- Present from a purge's commit until both write-ahead logs were emptied after it, so no earlier
-- copy of a deleted page stays in one.
CREATE TABLE pending_log_cleanup (id INTEGER PRIMARY KEY CHECK (id = 1));
