-- The latest turn Catch ran in a conversation through native chat (ADR-0007), and what the user did
-- about it in 要处理. Only what Catch saw: times, how the turn ended and a short reason, never the
-- conversation's words. Conversations run anywhere else have no row.
CREATE TABLE chat_run (
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    -- NULL while the turn runs or until Catch learns how it ended.
    ended_at INTEGER,
    ending TEXT CHECK (ending IN ('completed', 'failed', 'stopped', 'lost', 'quit')),
    reason TEXT,
    viewed_at INTEGER,
    ignored_at INTEGER,
    PRIMARY KEY (agent, session_id)
);
