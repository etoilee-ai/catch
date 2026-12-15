-- The user's choice survives restarting the desktop, the CLI and the scheduled helper.
CREATE TABLE collection_paused (id INTEGER PRIMARY KEY CHECK (id = 1));
