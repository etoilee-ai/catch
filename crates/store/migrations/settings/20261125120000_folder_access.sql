-- The folders macOS protects that the user chose to let Catch into (ADR-0011): macOS asked them
-- then, so Catch may open the folder to read its answer. Nothing else records that: an
-- observation of the same path can come from the command line, whose reads macOS answers for the
-- terminal, or from a version of Catch that read there without asking.
CREATE TABLE folder_access (
    path TEXT PRIMARY KEY,
    requested_at INTEGER NOT NULL
);
