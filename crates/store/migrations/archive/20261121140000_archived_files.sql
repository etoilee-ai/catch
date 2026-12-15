-- The agent keeps the file with the conversations the user archived (for Codex,
-- archived_sessions/). Moving a file there or back renames its row instead of adding one, so its
-- records and reading position stay; this says where it is now.
ALTER TABLE source_file ADD COLUMN archived INTEGER NOT NULL DEFAULT 0;
