-- Present from a purge's commit until the search index is merged: deleting from FTS5 only marks
-- the deleted prompts' terms. It lives beside the search index, so that it and the merge commit
-- or roll back together.
CREATE TABLE search_cleanup (id INTEGER PRIMARY KEY CHECK (id = 1));
