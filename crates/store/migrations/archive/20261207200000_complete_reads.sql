-- When a sync last read every file of an agent. The writer that ran it, the app's or `catch sync`,
-- stores it beside what it read, so a search, which never asks the app, can say how far to trust
-- an empty result (ADR-0015 §5).
CREATE TABLE complete_read (agent TEXT PRIMARY KEY, at INTEGER NOT NULL);
