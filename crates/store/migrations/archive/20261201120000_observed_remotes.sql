-- Observations now record the origin remote of the repository they found (ADR-0001 §7).
-- Repositories confirmed before are listed here to be read once more, only to learn their
-- remote: their confirmed identity, and so the user's decisions about it, never change.
-- Saving a confirmed repository observation without a remote lists it again (ADR-0001 §7).
CREATE TABLE remote_pending (cwd TEXT PRIMARY KEY, failures INTEGER NOT NULL DEFAULT 0);
INSERT INTO remote_pending (cwd)
SELECT cwd FROM observation
WHERE status = 'resolved'
  AND EXISTS (SELECT 1 FROM json_each(data, '$.levels') l WHERE json_extract(l.value, '$.git') IS NOT NULL)
  AND NOT EXISTS (SELECT 1 FROM json_each(data, '$.levels') l WHERE json_extract(l.value, '$.remote') IS NOT NULL);
