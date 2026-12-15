-- Keep the source's constraint even while an attached chat has no messages of its own.
CREATE TABLE session_content_requirement (
    file_id INTEGER PRIMARY KEY,
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL
);
CREATE INDEX session_content_requirement_by_session
    ON session_content_requirement (agent, session_id);

-- All user-facing session reads share this rule. Main-thread messages include replies and
-- image-only prompts; injected context, source titles and sub-agent activity do not qualify.
CREATE VIEW visible_session AS
SELECT s.* FROM session s
WHERE NOT EXISTS (
    SELECT 1 FROM session_content_requirement r
    WHERE r.agent = s.agent AND r.session_id = s.session_id
) OR EXISTS (
    SELECT 1 FROM message m
    WHERE m.agent = s.agent AND m.session_id = s.session_id AND m.sidechain = 0
) OR EXISTS (
    SELECT 1 FROM image_prompt i
    WHERE i.agent = s.agent AND i.session_id = s.session_id
);
