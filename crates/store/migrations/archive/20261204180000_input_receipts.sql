-- An append-only metadata journal. AUTOINCREMENT keeps catch-up positions monotonic after purge.
CREATE TABLE input_receipt (
    revision INTEGER PRIMARY KEY AUTOINCREMENT,
    submission_id TEXT NOT NULL,
    agent TEXT NOT NULL,
    session_id TEXT NOT NULL,
    cwd TEXT NOT NULL,
    delivery TEXT NOT NULL CHECK (delivery IN ('unconfirmed', 'inserted', 'rejected')),
    source_input_id TEXT,
    data TEXT NOT NULL CHECK (json_valid(data)),
    CHECK ((delivery = 'inserted') = (source_input_id IS NOT NULL))
);
CREATE INDEX input_receipt_submission ON input_receipt (submission_id, revision DESC);
CREATE UNIQUE INDEX input_receipt_native ON input_receipt (agent, session_id, source_input_id)
    WHERE delivery = 'inserted';
