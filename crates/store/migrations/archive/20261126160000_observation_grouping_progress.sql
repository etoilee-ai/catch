-- Archive facts commit before their derived index assignment. Acknowledgment follows the
-- index commit, so a restart can finish grouping without reading a deleted directory again.
CREATE TABLE pending_observation_grouping (cwd TEXT PRIMARY KEY) STRICT;
