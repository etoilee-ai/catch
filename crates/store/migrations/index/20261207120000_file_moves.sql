-- Files a write tool moved, so a file's history shows where it came from and where it went
-- (issue #443). Agents' parsers raise their version to fill it from the archive.
CREATE TABLE file_move (
    file_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    at INTEGER,
    from_path TEXT NOT NULL,
    to_path TEXT NOT NULL
);
CREATE INDEX file_move_by_file ON file_move (file_id, seq);
CREATE INDEX file_move_by_from ON file_move (from_path, at);
