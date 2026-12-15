-- Project-list search includes sub-agent inputs. Rebuild their FTS tokens from the archive;
-- global search and My Prompts continue to filter to the main thread (ADR-0001 §9).
CREATE VIRTUAL TABLE child_prompt_fts USING fts5 (
    pairs, chars, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2'
);
UPDATE file_progress SET version = -1
WHERE file_id IN (SELECT file_id FROM message WHERE sidechain = 1 AND sender = 'user');
