-- What an agent recorded about where a session came from: its repository's remote URL and the
-- conversation it was forked from. They place a conversation whose working directory is gone
-- (ADR-0001 §7). Raising the Codex parser version fills them from the archive.
ALTER TABLE session ADD COLUMN repository_url TEXT;
ALTER TABLE session ADD COLUMN forked_from TEXT;
