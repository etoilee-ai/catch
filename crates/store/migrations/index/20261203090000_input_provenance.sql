-- Derived evidence only. The source archive remains authoritative; adapters replay it when
-- their parser version changes. No text-based attribution or guessed send association is made.
CREATE TABLE input_provenance (
    file_id INTEGER NOT NULL,
    seq INTEGER NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data)),
    PRIMARY KEY (file_id, seq)
);
