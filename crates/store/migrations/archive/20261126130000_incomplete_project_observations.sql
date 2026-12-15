-- A failed linked-Git read was recorded as resolved, indistinguishable from a submodule. Retry
-- these observations; preserve successful directory-only identities while checking emptiness.
UPDATE observation SET status = 'missing', data = json_set(data, '$.status', 'missing')
WHERE status = 'resolved' AND
  EXISTS (SELECT 1 FROM json_each(data, '$.levels') l
          WHERE json_extract(l.value, '$.git.kind') = 'linked'
            AND json_extract(l.value, '$.git.common_dir') IS NULL
            AND l.key = (SELECT min(g.key) FROM json_each(data, '$.levels') g
                         WHERE json_extract(g.value, '$.git') IS NOT NULL));

UPDATE observation SET data = json_set(data, '$.needs_recheck', json('true'))
WHERE status = 'resolved' AND NOT EXISTS (SELECT 1 FROM json_each(data, '$.levels') l
                 WHERE json_extract(l.value, '$.git') IS NOT NULL
                    OR json_array_length(l.value, '$.markers') > 0);
