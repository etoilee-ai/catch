ALTER TABLE session ADD COLUMN source_title TEXT;

CREATE TABLE session_title (
    file_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    manual INTEGER NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (file_id, seq)
) WITHOUT ROWID;

CREATE INDEX session_titles_by_session ON session_title (agent, session_id, manual, file_id, seq);
CREATE INDEX sessions_with_source_titles ON session (updated_at DESC, agent, session_id)
    WHERE source_title IS NOT NULL;
