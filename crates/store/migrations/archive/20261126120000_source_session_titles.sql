CREATE TABLE source_session_title (
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (agent, session_id)
) WITHOUT ROWID;
