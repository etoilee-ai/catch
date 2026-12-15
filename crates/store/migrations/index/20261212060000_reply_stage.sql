-- Adapter parse-version bumps replay archived records. Absence of evidence stays NULL.
ALTER TABLE message ADD COLUMN reply_stage TEXT CHECK (reply_stage IN ('interim', 'final'));
