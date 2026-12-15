-- When the user entered Catch from the first-run screen (the design's 首次启动). Until then Catch
-- opens on that screen; afterwards it opens on the home page.
CREATE TABLE first_run (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    entered_at INTEGER NOT NULL
);

-- Whether a workspace that existed before this table was used, and so is past the first-run
-- screen, needs the index, which this migration cannot see; the writer decides it when it opens
-- and removes the row in the same transaction (Writer::settle_first_run).
CREATE TABLE first_run_undecided (id INTEGER PRIMARY KEY CHECK (id = 1));
INSERT INTO first_run_undecided (id) VALUES (1);
