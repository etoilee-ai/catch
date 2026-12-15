-- Every main-thread message, the user's prompts and the agent's replies, for `catch search`
-- (ADR-0001 §9); `prompt_fts` stays the app's search of the user's own words. Files holding such
-- messages are indexed from the archive again to fill it.
CREATE VIRTUAL TABLE message_fts USING fts5 (
    pairs, chars, content = '', contentless_delete = 1, tokenize = 'unicode61 remove_diacritics 2'
);
UPDATE file_progress SET version = -1
WHERE file_id IN (SELECT file_id FROM message WHERE sidechain = 0);
