CREATE TABLE document_body (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    size INTEGER NOT NULL,
    modified_secs INTEGER NOT NULL,
    modified_nanos INTEGER NOT NULL,
    index_version INTEGER NOT NULL
);

-- Keep the original alongside prepared tokens; this cache never enters the archive.
CREATE VIRTUAL TABLE document_body_fts USING fts5 (
    pairs, chars, original UNINDEXED,
    tokenize = 'unicode61 remove_diacritics 2'
);
INSERT INTO document_body_fts(document_body_fts, rank) VALUES('secure-delete', 1);
CREATE TRIGGER document_body_deleted AFTER DELETE ON document_body BEGIN
    DELETE FROM document_body_fts WHERE rowid = old.id;
END;
