-- Derived only from versioned markers in archived first prompts.
CREATE TABLE relay (
    file_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    source_agent TEXT NOT NULL,
    source_session_id TEXT NOT NULL,
    PRIMARY KEY (file_id, seq)
);
CREATE INDEX relay_session ON relay (agent, session_id);
