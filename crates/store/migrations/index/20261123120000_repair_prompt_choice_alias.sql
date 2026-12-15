-- Some indexes have recorded the history-inputs migration without its prompt alias table.
-- Replay the archive only for those indexes so earlier prompt choices can follow their corrected text.
UPDATE file_progress SET version = -1
WHERE NOT EXISTS (SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'prompt_choice_alias');

CREATE TABLE IF NOT EXISTS prompt_choice_alias (
    file_id INTEGER NOT NULL,
    previous_key TEXT NOT NULL,
    corrected_key TEXT NOT NULL,
    PRIMARY KEY (file_id, previous_key, corrected_key)
) WITHOUT ROWID;
