ALTER TABLE file_progress ADD COLUMN first_record_at INTEGER;
ALTER TABLE file_progress ADD COLUMN last_record_at INTEGER;
-- Replay archived records, including records that produce no message or tool event.
UPDATE file_progress SET version = -1;
