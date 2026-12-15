-- A conversation whose main file the user archived in the agent. Lists leave it out unless asked
-- to show archived conversations; derived from source_file.archived in the archive.
ALTER TABLE session ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;

-- Finding a conversation's files by the conversation, to tell whether its main file is archived.
CREATE INDEX file_progress_by_session ON file_progress (session_id);
