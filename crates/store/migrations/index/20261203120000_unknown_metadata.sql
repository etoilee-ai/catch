-- Unreviewed metadata: an unknown record whose structure keeps it out of the conversation. Source
-- health lists it in the diagnostics without asking the user to report it (ADR-0014). Rows written
-- before this column count as records the user is asked about until the adapter's raised parser
-- version replays its archive.
ALTER TABLE unknown_record ADD COLUMN metadata INTEGER NOT NULL DEFAULT 0 CHECK (metadata IN (0, 1));
