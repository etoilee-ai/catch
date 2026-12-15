-- Written files are listed by their last write and counted per conversation (FR-28, FR-11).
CREATE INDEX file_write_by_path ON file_write (path, at);
-- `file_write_by_session` is (agent, session_id, path) in every migration that needs it, so it is
-- created only when missing: whichever of them runs first creates it, and the others keep it.
CREATE INDEX IF NOT EXISTS file_write_by_session ON file_write (agent, session_id, path);
