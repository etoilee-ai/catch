CREATE TABLE input_receipt_progress (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    revision INTEGER NOT NULL
);
INSERT INTO input_receipt_progress VALUES (1, 0);
CREATE INDEX input_provenance_native ON input_provenance (json_extract(data, '$.source_input_id'));
