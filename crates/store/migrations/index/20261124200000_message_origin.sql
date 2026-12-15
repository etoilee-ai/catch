-- Keep context supplied by a handoff separate from user prompts, titles, search and counts.
CREATE TABLE carried_context (
    file_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    origin TEXT NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (file_id, seq)
);
CREATE INDEX carried_context_session ON carried_context (agent, session_id);

-- Reparse recorded handoffs and any prompt that may contain a relay marker.
-- The parser checks the complete marker and leaves ordinary messages intact.
UPDATE file_progress SET version = -1
WHERE file_id IN (SELECT file_id FROM relay)
   OR file_id IN (
       SELECT file_id FROM message
       WHERE sender = 'user' AND substr(text, 1, 17) = '<!-- catch-relay:'
   );
