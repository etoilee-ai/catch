-- A user's textless image participates in conversation activity without indexing any words.
CREATE TABLE image_prompt (
    file_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    at INTEGER
);
CREATE INDEX image_prompt_by_session ON image_prompt (agent, session_id);
CREATE INDEX image_prompt_by_file ON image_prompt (file_id);

-- The archive also has the wording that earlier parsers indexed for some prompts. Record only the
-- keys of proven replacements, so settings decisions survive even a rebuild of the index.
CREATE TABLE prompt_choice_alias (
    file_id INTEGER NOT NULL,
    previous_key TEXT NOT NULL,
    corrected_key TEXT NOT NULL,
    PRIMARY KEY (file_id, previous_key, corrected_key)
) WITHOUT ROWID;

-- Reapply the current adapters to each archived file once. Resetting a file and advancing its
-- derived cursor are transactional, so interrupted syncs resume without duplicating prompts.
UPDATE file_progress SET version = -1;
