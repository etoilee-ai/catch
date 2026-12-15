-- An observation and the intent to move its former project decisions commit in the same file.
-- Settings changes are idempotent and acknowledged here only after settings.db commits them.
CREATE TABLE pending_project_identity (
    from_root TEXT PRIMARY KEY,
    to_root TEXT NOT NULL,
    CHECK (from_root != to_root)
) STRICT;
