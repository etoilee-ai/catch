-- A locally decided interruption can be translated. Retain the diagnostic as the fallback for older records.
ALTER TABLE chat_run ADD COLUMN reason_issue TEXT;
